import { useEffect, useRef } from 'react';
import { localStore } from '../utils/localStore';
import { supabaseCloud } from '../config/supabaseCloud';
import { useAuthStore } from './store/useAuthStore';
import { useSupervisorCommands } from './useSupervisorCommands';
import { IDB_KEYS, LS_KEYS } from '../config/backupKeys';
import { registerCloudSyncSetter } from '../utils/syncFlags';
import { createAsyncKeyQueue } from '../utils/asyncKeyQueue';
import { mergeCloudProductImages } from '../utils/productImageRecovery';
import { compactSalesPayload } from '../utils/salesCompactor';
import { compactKardexPayload, compactInventoryOperationsPayload } from '../utils/kardexScope';
import { prepareSalesPushPayload, fetchCloudSalesReference } from '../utils/salesPushMerge';
import {
    SALES_SYNC_FINGERPRINTS_KEY,
    buildSyncedFingerprintsMap,
    mergeSyncedFingerprints,
    extractSalesDelta,
} from '../utils/salesDeltaSync';
import { validateCustomerSyncPayload, mergeCloudCustomers } from '../utils/customerSyncGuard';
import {
    clearCloudRetryFailure,
    getCloudRetryState,
    GLOBAL_LOCK_MAX_MS,
    isGlobalCloudFailure,
    isPermanentCloudError,
    readCloudRetrySnapshot,
    recordCloudRetryFailure,
    restoreCloudRetryState,
    shouldCapGlobalLock,
} from '../utils/cloudRetry';
import {
    flushPendingCloseSignals,
    hasAnyPendingCloseSignalRaw,
    markCloseSignalsUploaded,
} from '../services/shiftCloseSignalService';

// EGRESS: claves que se respaldan pero NO se sincronizan a la nube.
// Cada upsert a sync_documents se retransmite por Realtime a CADA monitor
// conectado, así que sincronizar algo que el monitor no lee es egress puro.
//   • bodega_sales_mirror_v1 → duplicado casi exacto de bodega_sales_v1
//     (blindaje anti-pérdida LOCAL, ver checkoutProcessor.js). El monitor
//     nunca lo lee; sigue incluido en los backups vía IDB_KEYS.
//   • abasto_audit_log_v1 → hasta 15.000 entradas (auditService MAX_ENTRIES),
//     reescrito en cada evento auditado. El monitor no lo renderiza.
const CLOUD_SYNC_EXCLUDE = ['bodega_sales_mirror_v1', 'abasto_audit_log_v1', 'bodega_pos_heartbeat', SALES_SYNC_FINGERPRINTS_KEY];

// Unión de catálogos canónicos más bodega_rate_mode y bodega_users_catalog_v1 (excluyendo claves no sincronizables)
const SYNC_KEYS = [...new Set([...IDB_KEYS, ...LS_KEYS, 'bodega_rate_mode', 'bodega_users_catalog_v1'])].filter(k => !CLOUD_SYNC_EXCLUDE.includes(k));

// LOCAL_KEYS determina qué se guarda como collection='local' en sync_documents
const LOCAL_KEYS = [...new Set([...LS_KEYS, 'bodega_rate_mode', 'bodega_users_catalog_v1'])].filter(k => !CLOUD_SYNC_EXCLUDE.includes(k));

/** Hash completo FNV-1a 32-bit para detectar cualquier cambio, incluso ediciones del mismo largo */
function quickHash(value) {
    const str = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
    const len = str.length;
    if (len === 0) return '0_0';
    let h = 0x811c9dc5;
    for (let i = 0; i < len; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return `${len}_${h >>> 0}`;
}

const LAST_PUSH_HASH_PREFIX = 'bodega_last_periodic_push_hash_';
const LAST_SOURCE_PUSH_HASH_PREFIX = 'bodega_last_source_push_hash_';
// Ventas: el transporte delta (`upsert_paired_sales_delta`) elimina el peso por operación;
// el archivado histórico de ventas sigue apagado hasta validar 48h en producción.
// Kardex: compactación cloud 30d habilitada (2.88 MB -> 0.93 MB) con soporte
// `APERTURA_PERIODO` validado en `reconcileRemoteInventory` (sin tocar IndexedDB local).
const SALES_ARCHIVE_ENABLED = false;
const KARDEX_EGRESS_COMPACTION_ENABLED = true;
const INVENTORY_OPS_EGRESS_COMPACTION_ENABLED = true;

const PAYLOAD_TRANSFORM_VERSIONS = {
    bodega_sales_v1: 'sales-archive-disabled-v1',
    bodega_kardex_v1: 'kardex-snapshot-30d-v1',
    bodega_inventory_operations_v1: 'inv-ops-30d-v1',
};

function sourcePushHash(key, value) {
    return quickHash({ version: PAYLOAD_TRANSFORM_VERSIONS[key], value });
}

function hasSuccessfulSourcePush(key, value) {
    const outboundHash = localStorage.getItem(LAST_PUSH_HASH_PREFIX + key);
    const valueHash = quickHash(value);
    if (PAYLOAD_TRANSFORM_VERSIONS[key] && Array.isArray(value)) {
        const sourceHash = localStorage.getItem(LAST_SOURCE_PUSH_HASH_PREFIX + key);
        return sourceHash === sourcePushHash(key, value) || outboundHash === valueHash;
    }
    return outboundHash === valueHash;
}

// ─── Estado Global del Motor ───────────────────────────────────────────────
let globalSubscription = null;
let isSyncingFromCloud = false; // true mientras aplicamos cambios de la nube → evita eco

// D7: conectar la bandera local del módulo con `runWithoutEco` de syncFlags.
// Sin este registro había DOS banderas anti-eco independientes: la de este
// módulo y la de syncFlags.js, y `runWithoutEco` no silenciaba a esta.
// La única llamada existente estaba en tests/hooks.test.js — nunca en producción.
registerCloudSyncSetter((v) => { isSyncingFromCloud = v; });

let pendingPush = {};           // Debounce: { [key]: timeoutId }
const periodicCleanKeys = new Set(); // Claves confirmadas sin cambios locales desde el último barrido
let periodicSweepCount = 0;
const serializedCloudPush = createAsyncKeyQueue();
const activeOrdinaryPushControllers = new Map(); // key -> Set<AbortController> de subidas ordinarias en cola/vuelo
let _currentDeviceId = '';      // Device ID activo para pushCloudSync
let isCloudSyncActive = false;   // Evita empujar a la nube si el dispositivo no está autenticado/emparejado
let gateRetryTimer = null;
let cloudSyncGeneration = 0;
let criticalPushCount = 0;      // Contador de subidas críticas en vuelo (ej. cierre de caja)
let _salesFingerprintsCache = { deviceId: null, loaded: false, map: null };
let _deltaRpcUnavailableUntil = 0;
const DELTA_RPC_FALLBACK_COOLDOWN_MS = 10 * 60 * 1000;

export function resetSalesDeltaCacheForTests() {
    _salesFingerprintsCache = { deviceId: null, loaded: false, map: null };
    _deltaRpcUnavailableUntil = 0;
}

async function loadSalesFingerprints(deviceId) {
    if (!deviceId) return null;
    if (_salesFingerprintsCache.loaded && _salesFingerprintsCache.deviceId === deviceId) {
        return _salesFingerprintsCache.map;
    }
    try {
        const stored = await localStore.getItem(SALES_SYNC_FINGERPRINTS_KEY);
        const valid = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : null;
        _salesFingerprintsCache = { deviceId, loaded: true, map: valid };
        return valid;
    } catch {
        return null;
    }
}

async function persistSalesFingerprints(deviceId, map) {
    if (!deviceId) return;
    _salesFingerprintsCache = { deviceId, loaded: true, map: map || null };
    try {
        if (map && typeof map === 'object') {
            await localStore.setItem(SALES_SYNC_FINGERPRINTS_KEY, map);
        } else {
            await localStore.removeItem(SALES_SYNC_FINGERPRINTS_KEY);
        }
    } catch {
        // Best-effort: sin caché persistida, el próximo ciclo hará fallback seguro.
    }
}

function isDeltaRpcMissingError(error) {
    if (!error) return false;
    const code = String(error.code || '').toUpperCase();
    const status = Number(error.status ?? error.statusCode);
    return code === 'PGRST202' || code === '42883' || status === 404;
}

function abortOrdinaryPushes(key) {
    const controllers = activeOrdinaryPushControllers.get(key);
    if (!controllers) return;
    for (const controller of controllers) {
        try { controller.abort(); } catch { /* ya abortado */ }
    }
    controllers.clear();
    activeOrdinaryPushControllers.delete(key);
}

/** Cancela cualquier push debounced pendiente para `key` (evita doble envío al cerrar caja). */
export function cancelPendingPush(key) {
    if (pendingPush[key]) {
        clearTimeout(pendingPush[key]);
        delete pendingPush[key];
    }
}

/** Indica si hay una subida crítica (cierre de caja) actualmente en tránsito. */
export function hasCriticalCloudPushInFlight() {
    return criticalPushCount > 0;
}

function extractUploadedCierreIds(salesArray) {
    if (!Array.isArray(salesArray)) return [];
    const ids = [];
    for (let i = 0; i < salesArray.length; i++) {
        const s = salesArray[i];
        if (s && s.tipo === 'REGISTRO_CIERRE' && s.cierreId != null) {
            ids.push(String(s.cierreId));
        }
    }
    return ids;
}

function notifySalesPushConfirmed(activeDeviceId, salesArray, { deferSignalFlush = false, collectCierreIds = false } = {}) {
    const hasPendingSignals = hasAnyPendingCloseSignalRaw();
    if (!collectCierreIds && !hasPendingSignals) return undefined;
    const uploadedCierreIds = extractUploadedCierreIds(salesArray);
    if (hasPendingSignals && uploadedCierreIds.length > 0) {
        markCloseSignalsUploaded(activeDeviceId, uploadedCierreIds);
        if (!deferSignalFlush) {
            flushPendingCloseSignals(activeDeviceId).catch(() => {});
        }
    }
    return uploadedCierreIds;
}

function abortableSleep(ms, signal) {
    if (ms <= 0) return Promise.resolve();
    if (signal?.aborted) return Promise.resolve();
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            signal?.removeEventListener?.('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            resolve();
        };
        signal?.addEventListener?.('abort', onAbort, { once: true });
    });
}

// El rol procede del modo explícito, no del prefijo del identificador.
// Una respuesta de una sesión anterior nunca puede reactivar otro POS.
function isCurrentPosIdentity(deviceId, generation) {
    return generation === cloudSyncGeneration
        && Boolean(deviceId)
        && localStorage.getItem('dj_device_id') === deviceId
        && localStorage.getItem('dj_pairing_mode') !== 'monitor';
}

// SEC-009 / HOOK-011: ELIMINADO el monkeypatch global de `localStorage.setItem`.
// Antes se reemplazaba `localStorage.setItem` a nivel módulo, interceptando TODAS
// las escrituras (incluyendo extensiones y devtools) y empujando a sync_documents.
// Eso causaba:
//   1. Recursión si el módulo se importa dos veces (HMR, tests).
//   2. Filtrado de hashes de PIN a una tabla pública (SEC-002).
//
// Ahora, los puntos de escritura explícitos llaman a `storageService.setItem` (que
// invoca `pushCloudSync` internamente). Para localStorage writes directos, los
// callers deben usar `pushLocalSync(key, value)` explícitamente.
//
// Mantenemos `originalSetItem` como referencia interna solo para aplicar cambios
// venidos de la nube sin disparar re-eco.

const originalSetItem = localStorage.setItem.bind(localStorage);

// Keys pesadas (arrays grandes con imágenes) usan debounce más largo para agrupar ediciones
const HEAVY_KEYS = ['bodega_products_v1', 'bodega_customers_v1', 'abasto_audit_log_v1'];
// Documentos multi-MB en Postgres (TOAST JSONB): agrupar ráfagas ordinarias de
// ventas/kardex (6 s) reduce drásticamente el Disk IO y CPU; el cierre de caja
// usa `pushCriticalCloudSync` y sigue siendo inmediato.
const HEAVY_IO_KEYS = ['bodega_sales_v1', 'bodega_kardex_v1', 'bodega_inventory_operations_v1'];
const DEBOUNCE_LIGHT_MS = 300;
const DEBOUNCE_HEAVY_MS = 2000;
const DEBOUNCE_HEAVY_IO_MS = 6000;

function _debouncePush(key, value) {
    periodicCleanKeys.delete(key);
    if (pendingPush[key]) clearTimeout(pendingPush[key]);
    const deviceId = _currentDeviceId || localStorage.getItem('dj_device_id');
    const generation = cloudSyncGeneration;
    const delay = HEAVY_IO_KEYS.includes(key)
        ? DEBOUNCE_HEAVY_IO_MS
        : HEAVY_KEYS.includes(key)
            ? DEBOUNCE_HEAVY_MS
            : DEBOUNCE_LIGHT_MS;
    pendingPush[key] = setTimeout(async () => {
        delete pendingPush[key];
        if (!isCurrentPosIdentity(deviceId, generation)) return;
        // Releer el valor fresco de IndexedDB para evitar empujar un snapshot stale
        // si ocurrió otra escritura directa (ej. localStore/comando remoto) durante el debounce.
        let payloadToPush = value;
        if (!LOCAL_KEYS.includes(key)) {
            try {
                const fresh = await localStore.getItem(key);
                if (fresh !== null && fresh !== undefined) payloadToPush = fresh;
            } catch { /* fallback al valor capturado */ }
        }
        if (isCurrentPosIdentity(deviceId, generation)) pushCloudSync(key, payloadToPush).catch(() => {});
    }, delay);
}

function sanitizePayloadForSync(key, value) {
    if (key === 'bodega_products_v1' && Array.isArray(value)) {
        return value.map(p => {
            if (p && typeof p.image === 'string' && p.image.startsWith('data:')) {
                const { image, ...rest } = p;
                return rest;
            }
            return p;
        });
    }
    if (key === 'bodega_sales_v1' && Array.isArray(value)) {
        return compactSalesPayload(value);
    }
    if (key === 'bodega_kardex_v1' && Array.isArray(value) && KARDEX_EGRESS_COMPACTION_ENABLED) {
        return compactKardexPayload(value);
    }
    if (key === 'bodega_inventory_operations_v1' && Array.isArray(value) && INVENTORY_OPS_EGRESS_COMPACTION_ENABLED) {
        return compactInventoryOperationsPayload(value);
    }
    return value;
}

async function getCloudSession() {
    if (!supabaseCloud?.auth?.getSession) return null;
    try {
        const { data, error } = await supabaseCloud.auth.getSession();
        const session = data?.session;
        if (error || !session) return null;
        if (session.expires_at && session.expires_at * 1000 < Date.now()) return null;
        return session;
    } catch {
        return null;
    }
}

const pushCloudSyncNow = async (
    key,
    value,
    forceUnconditional = false,
    {
        signal = null,
        deferSignalFlush = false,
        collectCierreIds = false,
        expectedCierreId = null,
        sharedCloudRef = null,
        isolateCloudRef = false,
    } = {},
) => {
    if (!supabaseCloud) return { ok: false, reason: 'not_active', retryable: false };
    if (isSyncingFromCloud) return { ok: false, reason: 'syncing_from_cloud', retryable: false }; // Nunca re-emitir lo que llegó de la nube
    const isMonitor = localStorage.getItem('dj_pairing_mode') === 'monitor';
    if (isMonitor) return { ok: false, reason: 'monitor', retryable: false }; // Omitir si este dispositivo es un Monitor visor
    if (!isCloudSyncActive) return { ok: false, reason: 'not_active', retryable: false }; // Omitir si el dispositivo no está autenticado o emparejado en la nube

    if (!SYNC_KEYS.includes(key)) return { ok: false, reason: 'not_active', retryable: false };
    const activeDeviceId = _currentDeviceId || localStorage.getItem('dj_device_id');
    const generation = cloudSyncGeneration;
    if (!isCurrentPosIdentity(activeDeviceId, generation)) return { ok: false, reason: 'not_active', retryable: false };
    if (signal?.aborted) return { ok: false, reason: 'aborted', retryable: false };

    const globalRetry = getCloudRetryState(`sync:${activeDeviceId}`);
    if (globalRetry.coolingDown) return { ok: false, reason: 'cooldown', retryable: false };
    const documentRetryOperation = `sync:${activeDeviceId}:${key}`;
    if (getCloudRetryState(documentRetryOperation).coolingDown) return { ok: false, reason: 'cooldown', retryable: false };

    // El POS funciona sin una sesión Auth de Supabase. La autorización de
    // escritura la aplica el RPC por pairing y whitelist; si existe una sesión,
    // nunca permitimos que una identidad distinta escriba documentos de la caja.
    const session = await getCloudSession();
    if (signal?.aborted) return { ok: false, reason: 'aborted', retryable: false };
    if (!isCurrentPosIdentity(activeDeviceId, generation)) return { ok: false, reason: 'not_active', retryable: false };
    if (session && session.user?.id !== activeDeviceId) {
        isCloudSyncActive = false;
        return { ok: false, reason: 'not_active', retryable: false };
    }

    // SEC-002: jamás empujar `abasto-auth-storage` aunque accidentalmente lo pidan.
    if (key === 'abasto-auth-storage') return { ok: false, reason: 'not_active', retryable: false };

    // FASE 3A (extensión a CloudSync): si existe un `instance_gate` registrado para
    // este device_id, solo la instancia primaria autorizada puede escribir en
    // `sync_documents`. Evita que un navegador/dispositivo fantasma con el mismo
    // device_id pise `bodega_products_v1` u otros documentos en la nube.
    // Fail-open si no hay gate o si la consulta falla (caché de 60s).
    if (typeof supabaseCloud?.from === 'function') {
        try {
            const { getInstanceId, readGate, canProcessCommands } = await import('../utils/instanceFingerprint');
            const gate = await readGate(activeDeviceId, supabaseCloud);
            const decision = canProcessCommands(gate, getInstanceId());
            if (!decision.allowed) {
                console.warn(`[CloudSync] Push bloqueado (${key}): ${decision.reason}`);
                return { ok: false, reason: 'not_primary_instance', retryable: false };
            }
        } catch { /* fail-open: no bloquear sync si el gate no está disponible */ }
    }

    if (PAYLOAD_TRANSFORM_VERSIONS[key] && !forceUnconditional && Array.isArray(value) && hasSuccessfulSourcePush(key, value)) {
        const uploadedCierreIds = key === 'bodega_sales_v1'
            ? notifySalesPushConfirmed(activeDeviceId, value, { deferSignalFlush, collectCierreIds })
            : undefined;
        return {
            ok: true,
            reason: 'unchanged',
            retryable: false,
            ...(uploadedCierreIds !== undefined ? { uploadedCierreIds } : {}),
        };
    }

    let payloadToUpload = sanitizePayloadForSync(key, value);

    // ── BLINDAJE DE INTEGRIDAD DE SALDOS DE CLIENTES (ANTI-ANOMALÍAS Y ANTI-REVERSIÓN) ──
    if (key === 'bodega_customers_v1') {
        const { valid, anomalies } = validateCustomerSyncPayload(payloadToUpload);
        if (!valid) {
            console.warn(`[CIRCUIT BREAKER CLOUD SYNC] Customer push quarantined: ${anomalies.length} anomaly/anomalies. Original balances preserved.`, anomalies);
            return { ok: false, reason: 'circuit_breaker', retryable: false };
        }
    }

    const sourceSalesPayload = key === 'bodega_sales_v1' && Array.isArray(value) ? value : null;
    const allowSalesPurgeEarly = localStorage.getItem('confirm_sales_purge_flag') === 'true';

    // ── FAST-PATH DELTA DE VENTAS Y CIERRES (v1.2.0) ──
    // En lugar de descargar 5.3 MB + subir 4.9 MB en cada venta o cierre, envía
    // solo los registros modificados/nuevos (2–60 KB) a `upsert_paired_sales_delta`,
    // que fusiona atómicamente en Postgres bajo FOR UPDATE respetando las 5 Reglas de Oro.
    // Fallback automático a `write_paired_sync_document` si el RPC no existe aún o
    // falta el documento base en sync_documents.
    let deltaSucceeded = false;
    let deltaUploadedRecords = null;
    let deltaConfirmedCierreIds = null;
    let loadedSalesFingerprints = null;
    let salesMergeVetoed = false;

    if (
        key === 'bodega_sales_v1'
        && Array.isArray(sourceSalesPayload)
        && !forceUnconditional
        && !allowSalesPurgeEarly
        && Date.now() >= _deltaRpcUnavailableUntil
    ) {
        loadedSalesFingerprints = await loadSalesFingerprints(activeDeviceId);
        if (signal?.aborted) return { ok: false, reason: 'aborted', retryable: false };
        if (!isCurrentPosIdentity(activeDeviceId, generation)) return { ok: false, reason: 'not_active', retryable: false };

        const deltaPlan = extractSalesDelta(sourceSalesPayload, loadedSalesFingerprints, {
            expectedCierreId,
        });

        if (deltaPlan.mode === 'unchanged') {
            const uploadedCierreIds = notifySalesPushConfirmed(activeDeviceId, sourceSalesPayload, {
                deferSignalFlush,
                collectCierreIds,
            });
            return {
                ok: true,
                reason: 'unchanged',
                retryable: false,
                ...(uploadedCierreIds !== undefined ? { uploadedCierreIds } : {}),
            };
        }

        if (deltaPlan.mode === 'delta' && Array.isArray(deltaPlan.records) && deltaPlan.records.length > 0) {
            try {
                if (signal?.aborted) return { ok: false, reason: 'aborted', retryable: false };
                if (!isCurrentPosIdentity(activeDeviceId, generation) || !isCloudSyncActive) {
                    return { ok: false, reason: 'not_active', retryable: false };
                }
                let deltaCall = supabaseCloud.rpc('upsert_paired_sales_delta', {
                    p_device_id: activeDeviceId,
                    p_records: deltaPlan.records,
                });
                if (signal && typeof deltaCall?.abortSignal === 'function') {
                    deltaCall = deltaCall.abortSignal(signal);
                }
                const { data: deltaData, error: deltaError } = await deltaCall;
                if (signal?.aborted) return { ok: false, reason: 'aborted', retryable: false };
                if (!isCurrentPosIdentity(activeDeviceId, generation)) {
                    return { ok: false, reason: 'not_active', retryable: false };
                }

                if (deltaError) {
                    if (isDeltaRpcMissingError(deltaError)) {
                        _deltaRpcUnavailableUntil = Date.now() + DELTA_RPC_FALLBACK_COOLDOWN_MS;
                        console.info('[CloudSync] RPC upsert_paired_sales_delta no disponible; usando fallback completo.');
                    } else {
                        const failure = recordCloudRetryFailure(documentRetryOperation, deltaError);
                        if (isGlobalCloudFailure(deltaError)) {
                            recordCloudRetryFailure(
                                `sync:${activeDeviceId}`,
                                deltaError,
                                shouldCapGlobalLock(deltaError) ? { maxDelayMs: GLOBAL_LOCK_MAX_MS } : {},
                            );
                        }
                        console.warn(`[CloudSync] Error ${deltaError.code || deltaError.status} en delta de ventas; reintento en ${Math.ceil(failure.delayMs / 1000)}s:`, deltaError.message);
                        return {
                            ok: false,
                            reason: 'rpc_error',
                            retryable: !isPermanentCloudError(deltaError),
                        };
                    }
                } else if (
                    deltaData?.success === true
                    && Number.isFinite(Number(deltaData?.total_records))
                ) {
                    deltaSucceeded = true;
                    deltaUploadedRecords = deltaPlan.records;
                    deltaConfirmedCierreIds = Array.isArray(deltaData.confirmed_cierre_ids)
                        ? deltaData.confirmed_cierre_ids.map((id) => String(id))
                        : [];
                } else {
                    // `base_doc_missing` o respuesta sin contrato delta completo → fallback seguro al flujo completo.
                    console.info('[CloudSync] Delta de ventas requiere documento base completo; usando fallback.');
                }
            } catch (deltaEx) {
                if (signal?.aborted || deltaEx?.name === 'AbortError') {
                    return { ok: false, reason: 'aborted', retryable: false };
                }
                const failure = recordCloudRetryFailure(documentRetryOperation, deltaEx);
                if (isGlobalCloudFailure(deltaEx)) {
                    recordCloudRetryFailure(
                        `sync:${activeDeviceId}`,
                        deltaEx,
                        shouldCapGlobalLock(deltaEx) ? { maxDelayMs: GLOBAL_LOCK_MAX_MS } : {},
                    );
                }
                console.warn(`[CloudSync] Fallo de transporte en delta de ventas; reintento en ${Math.ceil(failure.delayMs / 1000)}s.`);
                return { ok: false, reason: 'transport', retryable: true };
            }
        }
    }

    // ── BLINDAJE INMUTABLE DE HISTORIAL DE VENTAS Y CIERRES (ANTI-REGRESIÓN) ──
    // FASE 1 (merge-on-push): si el flag está activo, el payload se FUSIONA con el
    // Doc 60 canónico (leído por RPC) antes del breaker. La unión por id añade las
    // ventas nuevas del dispositivo y el breaker clásico queda como SEGUNDA línea:
    // el resultado fusionado siempre contiene los cierres de la nube, así que un
    // push legítimo pasa sin tocar el breaker; uno destructivo sigue bloqueado.
    //
    // Triple compuerta deliberada:
    //  a) flag local `dj_sales_push_merge_v1` (kill-switch sin redeploy),
    //  b) SOLO el device_id de la caja de producción — la instancia fantasma
    //     (mismo device_id, dataset viejo) queda en passthrough y el breaker
    //     sigue bloqueándola (FASE 3A la eliminará),
    //  c) se respeta el flujo deliberado de purga (`confirm_sales_purge_flag`).
    const salesMergeEnabled =
        !allowSalesPurgeEarly &&
        localStorage.getItem('dj_sales_push_merge_v1') === 'true' &&
        activeDeviceId === 'PDA-V2-ED46F23C375734BF8DF4CC7DC4A4D39F';
    if (!deltaSucceeded && key === 'bodega_sales_v1' && Array.isArray(payloadToUpload) && salesMergeEnabled) {
        const archiveCandidate = compactSalesPayload(sourceSalesPayload, undefined, {
            allowArchiving: SALES_ARCHIVE_ENABLED,
        });
        const needsArchiveAuthorization = archiveCandidate.some(sale => sale?.isArchived === true && sale.archiveVersion === 1);
        const cachedSharedRef = (!needsArchiveAuthorization
            && sharedCloudRef?.deviceId === activeDeviceId
            && Array.isArray(sharedCloudRef.payload))
            ? sharedCloudRef.payload
            : null;
        const cloudReference = cachedSharedRef || await fetchCloudSalesReference(activeDeviceId, undefined, {
            fresh: needsArchiveAuthorization,
            // Solo la subida crítica usa una lectura aislada y abortable. Las subidas
            // ordinarias comparten la lectura en curso (single-flight) para no repetir
            // descargas de ~4.6 MB en ráfagas de ventas.
            signal: isolateCloudRef ? signal : null,
        });
        if (signal?.aborted) return { ok: false, reason: 'aborted', retryable: false };
        if (!isCurrentPosIdentity(activeDeviceId, generation)) return { ok: false, reason: 'not_active', retryable: false };
        if (!Array.isArray(cloudReference)) {
            console.warn('[SALES PUSH MERGE] Referencia cloud no disponible; se pospone el push para no sobrescribir historial no verificado.');
            return { ok: false, reason: 'merge_reference_unavailable', retryable: false };
        }
        if (sharedCloudRef && !cachedSharedRef) {
            sharedCloudRef.deviceId = activeDeviceId;
            sharedCloudRef.payload = cloudReference;
        }

        const { payload: mergedSales, strategy, vetoed, reason } = prepareSalesPushPayload(
            archiveCandidate,
            cloudReference,
            { sourceSales: sourceSalesPayload, archiveBaselineSales: sourceSalesPayload },
        );
        if (strategy === 'union-merge') {
            if (vetoed) {
                salesMergeVetoed = true;
                console.warn(`[SALES PUSH MERGE] Vetado: ${reason}. Se sube la referencia cloud intacta.`);
            }
            payloadToUpload = mergedSales;
        } else if (vetoed) {
            console.warn(`[SALES PUSH MERGE] Referencia no válida para fusión (${reason}); se pospone la escritura.`);
            return { ok: false, reason: 'merge_reference_unavailable', retryable: false };
        }
    }

    if (!deltaSucceeded && key === 'bodega_sales_v1' && Array.isArray(payloadToUpload)) {
        const allowSalesPurge = localStorage.getItem('confirm_sales_purge_flag') === 'true';
        if (!allowSalesPurge) {
            const cierresInPayload = payloadToUpload.filter(s => s && s.tipo === 'REGISTRO_CIERRE').length;
            const maxKnownCierres = parseInt(localStorage.getItem('bodega_sales_max_cierres') || '0', 10);
            const isProductionDevice = activeDeviceId === 'PDA-V2-ED46F23C375734BF8DF4CC7DC4A4D39F';
            const minAllowedCierres = isProductionDevice ? 39 : maxKnownCierres;

            if (cierresInPayload < minAllowedCierres) {
                console.error(
                    `[CIRCUIT BREAKER CLOUD SYNC] Bloqueado intento de subir ventas incompletas a la nube. ` +
                    `Cierres detectados: ${cierresInPayload}, mínimo requerido: ${minAllowedCierres}. ` +
                    `Protegiendo base de datos remota contra sobreescritura accidental.`
                );
                return { ok: false, reason: 'circuit_breaker', retryable: false };
            }

            if (cierresInPayload > maxKnownCierres) {
                localStorage.setItem('bodega_sales_max_cierres', String(cierresInPayload));
            }
        }
    }

    // E2: tope duro por documento alineado con el techo de emergencia del servidor
    // (16 MB en `write_paired_sync_document` y `upsert_paired_sales_delta`, v1.2.0).
    // Con el tope anterior de 8 MB en el cliente, al pasar de 8 MB solo funcionaba el
    // delta y la subida completa de respaldo (y por tanto el cierre) fallaba con
    // `too_large`. Por encima de 8 MB se avisa: el documento debe compactarse.
    const MAX_DOC_BYTES = 16 * 1024 * 1024;
    const DOC_SIZE_WARN_BYTES = 8 * 1024 * 1024;
    if (!deltaSucceeded) {
        try {
            const serializedPayload = JSON.stringify(payloadToUpload) ?? '';

            const approxBytes = typeof TextEncoder !== 'undefined'
                ? new TextEncoder().encode(serializedPayload).length
                : serializedPayload.length * 2;

            if (approxBytes > MAX_DOC_BYTES) {
                console.error(
                    `[CloudSync] E2: documento '${key}' de ${(approxBytes / 1048576).toFixed(2)} MB ` +
                    `supera el tope de ${MAX_DOC_BYTES / 1048576} MB. NO se sube. ` +
                    `Revisa por qué creció (¿histórico sin podar?).`
                );
                return { ok: false, reason: 'too_large', retryable: false };
            }
            if (approxBytes > DOC_SIZE_WARN_BYTES) {
                console.warn(
                    `[CloudSync] E2: documento '${key}' de ${(approxBytes / 1048576).toFixed(2)} MB ` +
                    `supera ${DOC_SIZE_WARN_BYTES / 1048576} MB; se sube, pero conviene compactar el histórico.`
                );
            }
        } catch {
            // Si no es serializable, que falle el upsert y lo reporte por el camino normal.
        }
    }

    // EGRESS & REQUEST SAVER:
    // Si el valor a enviar es idéntico al último enviado con éxito a la nube, abortar antes del POST HTTP.
    const hashKey = LAST_PUSH_HASH_PREFIX + key;
    const currentHash = quickHash(deltaSucceeded ? value : payloadToUpload);
    if (!deltaSucceeded && !forceUnconditional && localStorage.getItem(hashKey) === currentHash) {
        const uploadedCierreIds = key === 'bodega_sales_v1'
            ? notifySalesPushConfirmed(activeDeviceId, payloadToUpload, { deferSignalFlush, collectCierreIds })
            : undefined;
        return {
            ok: true,
            reason: 'unchanged',
            retryable: false,
            ...(uploadedCierreIds !== undefined ? { uploadedCierreIds } : {}),
        };
    }

    try {
        if (!deltaSucceeded) {
            const collectionType = LOCAL_KEYS.includes(key) ? 'local' : 'store';

            // La tabla sync_documents permanece cerrada para anon. El RPC valida
            // pairing, whitelist y tamaño, y el trigger del servidor escribe
            // `updated_at` sin mezclar relojes del cliente y del lector.
            if (signal?.aborted) return { ok: false, reason: 'aborted', retryable: false };
            if (!isCurrentPosIdentity(activeDeviceId, generation) || !isCloudSyncActive) {
                return { ok: false, reason: 'not_active', retryable: false };
            }
            let rpcCall = supabaseCloud.rpc('write_paired_sync_document', {
                p_device_id: activeDeviceId,
                p_collection: collectionType,
                p_doc_id: key,
                p_data: { payload: payloadToUpload },
            });
            if (signal && typeof rpcCall?.abortSignal === 'function') {
                rpcCall = rpcCall.abortSignal(signal);
            }
            const { error } = await rpcCall;
            if (signal?.aborted) return { ok: false, reason: 'aborted', retryable: false };
            if (!isCurrentPosIdentity(activeDeviceId, generation)) {
                return { ok: false, reason: 'not_active', retryable: false };
            }

            if (error) {
                const failure = recordCloudRetryFailure(documentRetryOperation, error);
                if (isGlobalCloudFailure(error)) {
                    // FASE 1: el candado global de la caja se acota a un tick (60 s) salvo
                    // errores fatales (401/403/404/esquema): un 400 de vínculo desactualizado
                    // ya no congela TODAS las subidas 5 minutos.
                    recordCloudRetryFailure(
                        `sync:${activeDeviceId}`,
                        error,
                        shouldCapGlobalLock(error) ? { maxDelayMs: GLOBAL_LOCK_MAX_MS } : {},
                    );
                }
                console.warn(`[CloudSync] Error ${error.code || error.status} al subir ${key}; reintento en ${Math.ceil(failure.delayMs / 1000)}s:`, error.message);
                return {
                    ok: false,
                    reason: 'rpc_error',
                    retryable: !isPermanentCloudError(error),
                }; // Sin hash: el documento queda pendiente para el reintento autorizado
            }
        }

        clearCloudRetryFailure(documentRetryOperation);
        if (!getCloudRetryState(`sync:${activeDeviceId}`).coolingDown) {
            clearCloudRetryFailure(`sync:${activeDeviceId}`);
        }

        // Actualizar mapa de huellas delta solo tras confirmación real del servidor
        // Si el merge fue vetado, NO marcar el snapshot local como sincronizado.
        if (key === 'bodega_sales_v1' && Array.isArray(sourceSalesPayload) && !salesMergeVetoed) {
            if (deltaSucceeded && Array.isArray(deltaUploadedRecords)) {
                const updatedMap = mergeSyncedFingerprints(loadedSalesFingerprints, deltaUploadedRecords);
                await persistSalesFingerprints(activeDeviceId, updatedMap);
            } else if (allowSalesPurgeEarly) {
                await persistSalesFingerprints(activeDeviceId, null);
            } else {
                await persistSalesFingerprints(activeDeviceId, buildSyncedFingerprintsMap(sourceSalesPayload));
            }
        }

        // D1: `pushCloudSync` es el ÚNICO punto que escribe el hash de egress.
        // Los llamadores NO deben escribirlo: si lo hacen, una subida fallida
        // queda marcada como completada y esa clave no se reintenta nunca más.
        // Si el merge de ventas fue vetado, no envenenar el hash del snapshot local
        // para permitir reintentos reales en vez de confirmar falsamente `unchanged`.
        if (!salesMergeVetoed) {
            localStorage.setItem(hashKey, currentHash);
            if (PAYLOAD_TRANSFORM_VERSIONS[key] && Array.isArray(value)) {
                localStorage.setItem(LAST_SOURCE_PUSH_HASH_PREFIX + key, sourcePushHash(key, value));
            }
        }

        let uploadedCierreIds;
        if (key === 'bodega_sales_v1') {
            if (deltaSucceeded) {
                // Confirmar señales usando estrictamente los cierreId confirmados por el servidor
                if (hasAnyPendingCloseSignalRaw() && deltaConfirmedCierreIds.length > 0) {
                    markCloseSignalsUploaded(activeDeviceId, deltaConfirmedCierreIds);
                    if (!deferSignalFlush) {
                        flushPendingCloseSignals(activeDeviceId).catch(() => {});
                    }
                }
                uploadedCierreIds = collectCierreIds ? deltaConfirmedCierreIds : undefined;
            } else {
                uploadedCierreIds = notifySalesPushConfirmed(activeDeviceId, payloadToUpload, { deferSignalFlush, collectCierreIds });
            }
        }
        return {
            ok: true,
            reason: 'ok',
            retryable: false,
            ...(uploadedCierreIds !== undefined ? { uploadedCierreIds } : {}),
        };

    } catch (e) {
        if (signal?.aborted || e?.name === 'AbortError') {
            return { ok: false, reason: 'aborted', retryable: false };
        }
        const failure = recordCloudRetryFailure(documentRetryOperation, e);
        if (isGlobalCloudFailure(e)) {
            // FASE 1: fallo de transporte (red) — candado global acotado a un tick.
            recordCloudRetryFailure(
                `sync:${activeDeviceId}`,
                e,
                shouldCapGlobalLock(e) ? { maxDelayMs: GLOBAL_LOCK_MAX_MS } : {},
            );
        }
        console.warn(`[CloudSync] Fallo de transporte al subir ${key}; reintento en ${Math.ceil(failure.delayMs / 1000)}s.`);
        return { ok: false, reason: 'transport', retryable: true };
    }
};

/**
 * Versión detallada sobre la misma cola serializada (`serializedCloudPush`).
 * Devuelve `{ ok, reason, retryable, uploadedCierreIds? }`.
 */
export const pushCloudSyncDetailed = (key, value, forceUnconditional = false, options = {}) => {
    const deviceId = _currentDeviceId || localStorage.getItem('dj_device_id');
    const generation = cloudSyncGeneration;
    return serializedCloudPush(key, () => (
        isCurrentPosIdentity(deviceId, generation)
            ? pushCloudSyncNow(key, value, forceUnconditional, options)
            : { ok: false, reason: 'not_active', retryable: false }
    ));
};

/**
 * Las publicaciones de una misma clave deben terminar en el mismo orden en
 * que fueron solicitadas. Supabase no conoce la intención temporal del
 * cliente; sin esta cola, una petición vieja en vuelo podía completar después
 * de una nueva y devolver el catálogo anterior al monitor.
 */
export const pushCloudSync = async (key, value, forceUnconditional = false) => {
    // Cancelar cualquier push debounced previo de esta misma clave para evitar que
    // un snapshot viejo dispare después de este push más reciente y pise la nube.
    cancelPendingPush(key);
    const ownController = new AbortController();
    let bucket = activeOrdinaryPushControllers.get(key);
    if (!bucket) {
        bucket = new Set();
        activeOrdinaryPushControllers.set(key, bucket);
    }
    bucket.add(ownController);
    try {
        const result = await pushCloudSyncDetailed(key, value, forceUnconditional, {
            signal: ownController.signal,
        });
        return result.ok === true;
    } finally {
        bucket.delete(ownController);
        if (bucket.size === 0 && activeOrdinaryPushControllers.get(key) === bucket) {
            activeOrdinaryPushControllers.delete(key);
        }
    }
};

/**
 * Subida crítica (cierre de caja):
 * - Cancela debounce pendiente y aborta subidas ordinarias obsoletas en cola/vuelo de la misma clave.
 * - Limpia cooldowns transitorios (sin tocar fallos permanentes).
 * - Usa AbortController con timeout total (90 s) propagado al RPC y al merge.
 * - Reintenta solo ante fallos `retryable: true` (`[2000, 5000]` ms).
 * - Verifica que `expectedCierreId` viajó realmente en el payload subido (`merge_vetoed`).
 * - Emite `cloud_critical_sync_state` para UI (`SyncStatus` / modal).
 */
export const pushCriticalCloudSync = async (
    key,
    value,
    { maxRetries = null, retryDelaysMs = [2000, 5000, 10000], timeoutMs = 120000, expectedCierreId = null } = {},
) => {
    cancelPendingPush(key);
    abortOrdinaryPushes(key);

    const effectiveMaxRetries = maxRetries ?? (Array.isArray(retryDelaysMs) ? retryDelaysMs.length : 0);
    const sharedCloudRef = { deviceId: null, payload: null };

    const activeDeviceId = _currentDeviceId || localStorage.getItem('dj_device_id');
    const globalRetryOp = activeDeviceId ? `sync:${activeDeviceId}` : null;
    const docRetryOp = activeDeviceId ? `sync:${activeDeviceId}:${key}` : null;

    const previousGlobalRetry = globalRetryOp ? readCloudRetrySnapshot(globalRetryOp) : null;
    const clearTransientCooldowns = () => {
        if (docRetryOp) {
            const docState = getCloudRetryState(docRetryOp);
            if (docState.coolingDown && !docState.permanent) clearCloudRetryFailure(docRetryOp);
        }
        if (globalRetryOp) {
            const globalState = getCloudRetryState(globalRetryOp);
            if (globalState.coolingDown && !globalState.permanent) clearCloudRetryFailure(globalRetryOp);
        }
    };
    clearTransientCooldowns();

    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, timeoutMs);

    const dispatchState = (status) => {
        try {
            window.dispatchEvent(new CustomEvent('cloud_critical_sync_state', {
                detail: { busy: criticalPushCount > 0, key, status },
            }));
        } catch {
            // Entorno sin DOM
        }
    };

    criticalPushCount += 1;
    dispatchState('syncing');

    let finalResult = { ok: false, reason: 'transport' };
    try {
        const totalAttempts = 1 + Math.max(0, effectiveMaxRetries);
        for (let attempt = 0; attempt < totalAttempts; attempt++) {
            if (attempt > 0) {
                clearTransientCooldowns();
                const delay = retryDelaysMs[attempt - 1] ?? 0;
                if (delay > 0) await abortableSleep(delay, controller.signal);
                if (controller.signal.aborted) {
                    finalResult = { ok: false, reason: timedOut ? 'timeout' : 'aborted' };
                    break;
                }
            }

            const result = await pushCloudSyncDetailed(key, value, false, {
                signal: controller.signal,
                deferSignalFlush: true,
                collectCierreIds: expectedCierreId != null,
                expectedCierreId,
                sharedCloudRef,
                isolateCloudRef: true,
            });

            if (result.ok) {
                if (expectedCierreId != null && key === 'bodega_sales_v1') {
                    const included = Array.isArray(result.uploadedCierreIds)
                        && result.uploadedCierreIds.includes(String(expectedCierreId));
                    if (!included) {
                        finalResult = { ok: false, reason: 'merge_vetoed' };
                        break;
                    }
                }
                finalResult = { ok: true, reason: result.reason };
                break;
            }

            const normalizedReason = (timedOut && result.reason === 'aborted') ? 'timeout' : result.reason;
            finalResult = { ok: false, reason: normalizedReason };
            if (!result.retryable || controller.signal.aborted) break;
        }

        if (!finalResult.ok && globalRetryOp && previousGlobalRetry) {
            const currentGlobalRetry = readCloudRetrySnapshot(globalRetryOp);
            const prevNext = Number(previousGlobalRetry.nextRetryAt) || 0;
            const currNext = Number(currentGlobalRetry?.nextRetryAt) || 0;
            if (prevNext > currNext) {
                restoreCloudRetryState(globalRetryOp, previousGlobalRetry);
            }
        }
    } finally {
        clearTimeout(timeoutId);
        criticalPushCount = Math.max(0, criticalPushCount - 1);
        dispatchState(finalResult.ok ? 'synced' : 'failed');
    }

    return finalResult;
};

/**
 * Empuja de forma forzada TODOS los datos del punto de venta a la nube Supabase.
 * Se invoca al iniciar la app o al generar un nuevo código de vinculación.
 */
export const forceSyncAllPOSData = async (overrideDeviceId, forceUnconditional = false) => {
    if (!supabaseCloud) return;
    const isMonitor = localStorage.getItem('dj_pairing_mode') === 'monitor';
    if (isMonitor) return;

    const activeDeviceId = overrideDeviceId || _currentDeviceId || localStorage.getItem('dj_device_id');
    const generation = cloudSyncGeneration;
    if (!isCurrentPosIdentity(activeDeviceId, generation)) return false;

    // El POS puede operar como anon; el RPC aplica la autorización por pairing.
    // Si existe una sesión Auth distinta, se mantiene el bloqueo de identidad.
    const session = await getCloudSession();
    if (!isCurrentPosIdentity(activeDeviceId, generation)) return false;
    if (session && session.user?.id !== activeDeviceId) {
        isCloudSyncActive = false;
        console.info('[CloudSync] Sincronización pausada: la sesión Auth no coincide con la caja.');
        return false;
    }

    // Habilitar sync activo cuando se fuerza la sincronización explícitamente (ej: al generar código QR de emparejamiento)
    isCloudSyncActive = true;

    try {
        let allSucceeded = true;
        const lf = localStore; // mismo almacén y cola, sin eventos ni eco implícito
        
        for (const key of IDB_KEYS) {
            if (CLOUD_SYNC_EXCLUDE.includes(key)) continue;
            const val = await lf.getItem(key);
            if (!isCurrentPosIdentity(activeDeviceId, generation)) return false;
            if (val !== null) {
                const hashKey = LAST_PUSH_HASH_PREFIX + key;
                if (!forceUnconditional && hasSuccessfulSourcePush(key, val)) continue;
                // D1: el hash lo escribe pushCloudSync solo si el upsert tuvo éxito.
                const pushed = await pushCloudSync(key, val, forceUnconditional);
                allSucceeded = pushed && allSucceeded;
            }
        }
        for (const key of LOCAL_KEYS) {
            if (!isCurrentPosIdentity(activeDeviceId, generation)) return false;
            if (CLOUD_SYNC_EXCLUDE.includes(key)) continue;
            const val = localStorage.getItem(key);
            if (val !== null) {
                let parsed = val;
                try { parsed = JSON.parse(val); } catch {}
                if (!forceUnconditional && hasSuccessfulSourcePush(key, parsed)) continue;
                // D1: el hash lo escribe pushCloudSync solo si el upsert tuvo éxito.
                const pushed = await pushCloudSync(key, parsed, forceUnconditional);
                allSucceeded = pushed && allSucceeded;
            }
        }
        if (!isCurrentPosIdentity(activeDeviceId, generation)) return false;
        if (allSucceeded) {
            console.log('[CloudSync] Sincronización POS verificada/completada para device_id:', activeDeviceId);
        } else {
            console.warn('[CloudSync] Sincronización POS incompleta; los documentos quedan pendientes hasta reactivar la autorización.');
        }
        return allSucceeded;
    } catch (e) {
        console.warn('[CloudSync] Error en sincronización forzada POS:', e);
        return false;
    }
};

/**
 * EGRESS-FIX (RC2 + RC5): encola un push de una key `store` a la nube a través
 * del debounce por-key (`_debouncePush`), en vez de empujar directo. Esto:
 *   • Agrupa ráfagas de ediciones en las keys pesadas (HEAVY_KEYS → 3000ms).
 *   • Colapsa el antiguo doble-push (storageService.setItem + listener de este
 *     hook) en un solo upsert, ya que ambos caían en la misma key del debounce.
 * `_debouncePush` → `pushCloudSync`, que respeta isSyncingFromCloud /
 * isCloudSyncActive / SYNC_KEYS, así que la seguridad anti-eco se preserva.
 *
 * @param {string} key
 * @param {any} value
 */
export const queueCloudSync = (key, value) => {
    if (!SYNC_KEYS.includes(key)) return;
    if (key === 'abasto-auth-storage') return; // SEC-002
    _debouncePush(key, value);
};

/**
 * SEC-009 / HOOK-011: Reemplazo EXPLÍCITO del antiguo monkeypatch.
 *
 * Los callers que escriban directamente en localStorage con una clave en LOCAL_KEYS
 * deben invocar esta función (o usar `storageService.setItem`) para que el cambio
 * se propague a la nube. Ya NO se intercepta automáticamente `localStorage.setItem`.
 *
 * @param {string} key
 * @param {any} value
 */
export const pushLocalSync = (key, value) => {
    if (!LOCAL_KEYS.includes(key) && !SYNC_KEYS.includes(key)) return;
    if (key === 'abasto-auth-storage') return; // SEC-002
    _debouncePush(key, value);
};

/**
 * Aplica un documento recibido de la nube al almacenamiento local.
 * Garantiza que isSyncingFromCloud esté activo durante toda la operación.
 */
async function _applyFromCloud(docId, collection, payload) {
    isSyncingFromCloud = true;
    try {
        if (collection === 'local') {
            // Ignorar payload nulo/undefined para no escribir "undefined" en localStorage
            if (payload == null) return;
            // SEC-002: nunca aplicar `abasto-auth-storage` desde la nube.
            if (docId === 'abasto-auth-storage') return;
            const stringPayload = typeof payload === 'string' ? payload : JSON.stringify(payload);
            originalSetItem(docId, stringPayload);   // Escribe sin pasar por interceptor (no existe ya)
            window.dispatchEvent(new StorageEvent('storage', {
                key: docId,
                newValue: stringPayload,
                storageArea: localStorage
            }));
            window.dispatchEvent(new CustomEvent('app_storage_update', { detail: { key: docId } }));
        } else {
            // Colección 'store' → IndexedDB directo, sin pasar por storageService.setItem
            const lf = localStore; // mismo almacén y cola, sin eventos ni eco implícito
            let payloadToApply = payload;
            if (docId === 'bodega_products_v1' && Array.isArray(payload)) {
                const localProducts = await lf.getItem(docId);
                payloadToApply = mergeCloudProductImages(payload, localProducts);
            } else if (docId === 'bodega_customers_v1' && Array.isArray(payload)) {
                const localCustomers = await lf.getItem(docId);
                payloadToApply = mergeCloudCustomers(payload, localCustomers);
            }
            await lf.setItem(docId, payloadToApply);

            // Notificar a los componentes React que lean este store
            window.dispatchEvent(new CustomEvent('app_storage_update', { detail: { key: docId } }));
        }

        // D1: no es un push. Sella el valor recién recibido de la
        // nube para que el ciclo periódico no lo re-suba en eco.
        localStorage.setItem(LAST_PUSH_HASH_PREFIX + docId, quickHash(payload));
    } finally {
        isSyncingFromCloud = false;
    }
}

// ─── Hook de React ─────────────────────────────────────────────────────────
export function useCloudSync(deviceId) {
    const isInitialized = useRef(false);
    
    // Defensa adicional al enrutamiento de App: un monitor nunca consume
    // comandos ni emite presencia como caja, incluso sin paired_device_id.
    const isMonitorMode = localStorage.getItem('dj_pairing_mode') === 'monitor';
    useSupervisorCommands(isMonitorMode ? null : deviceId);

    // Despacho offline-first de alertas de descuento pendientes al iniciar o reconectar
    useEffect(() => {
        if (isMonitorMode || !deviceId) return;
        const flush = () => {
            import('../utils/discountAlertPush')
                .then(({ flushPendingDiscountAlerts }) => flushPendingDiscountAlerts())
                .catch(() => {});
        };
        flush();
        window.addEventListener('online', flush);
        return () => window.removeEventListener('online', flush);
    }, [deviceId, isMonitorMode]);

    useEffect(() => {
        const generation = ++cloudSyncGeneration;
        let disposed = false;
        const isCurrent = () => !disposed && isCurrentPosIdentity(deviceId, generation);
        isCloudSyncActive = false;
        isInitialized.current = false;
        _currentDeviceId = '';
        if (globalSubscription) {
            try { supabaseCloud?.removeChannel(globalSubscription).catch(() => {}); } catch { /* canal anterior */ }
            globalSubscription = null;
        }
        if (!supabaseCloud || !isCurrent()) return;

        _currentDeviceId = deviceId;

        const initSync = async () => {
            try {
                if (!isCurrent()) return;

                // D1/E1: borrar una sola vez los hashes outbound heredados para
                // forzar reconciliación tras cambiar su propiedad/semántica.
                const HASH_PURGE_FLAG = 'dj_egress_hash_purge_v3';
                if (!localStorage.getItem(HASH_PURGE_FLAG)) {
                    try {
                        const stale = [];
                        for (let i = 0; i < localStorage.length; i++) {
                            const k = localStorage.key(i);
                            if (k && k.startsWith(LAST_PUSH_HASH_PREFIX)) stale.push(k);
                        }
                        stale.forEach(k => localStorage.removeItem(k));
                        localStorage.setItem(HASH_PURGE_FLAG, '1');
                        console.log(`[CloudSync] Purga única de ${stale.length} hashes de egress heredados para reconciliar (v3).`);
                    } catch (e) {
                        console.warn('[CloudSync] No se pudo purgar los hashes de egress:', e);
                    }
                }

                // Los hashes de fuente pertenecen a la optimización transformada.
                // Migrarlos invalida solo el guard de ventas/Kardex versionado; los
                // hashes outbound permanecen para no re-subir todas las demás claves.
                const SOURCE_HASH_PURGE_FLAG = 'dj_source_push_hash_purge_v2';
                if (!localStorage.getItem(SOURCE_HASH_PURGE_FLAG)) {
                    try {
                        const staleSourceHashes = [];
                        for (let i = 0; i < localStorage.length; i++) {
                            const k = localStorage.key(i);
                            if (k && k.startsWith(LAST_SOURCE_PUSH_HASH_PREFIX)) staleSourceHashes.push(k);
                        }
                        staleSourceHashes.forEach(k => localStorage.removeItem(k));
                        localStorage.setItem(SOURCE_HASH_PURGE_FLAG, '1');
                    } catch (e) {
                        console.warn('[CloudSync] No se pudieron migrar los hashes de fuente:', e);
                    }
                }

                // ── Verificar Permisos / Estado de Registro del Dispositivo antes de activar CloudSync ──
                const session = await getCloudSession();
                if (!isCurrent()) return;
                const sessionMatchesDevice = !session || session.user?.id === deviceId;

                if (!sessionMatchesDevice) {
                    isCloudSyncActive = false;
                    isInitialized.current = true;
                    console.info('[CloudSync] Sincronización pausada: la sesión Auth no coincide con la caja.');
                    return;
                }

                // ── Sincronización activa para el punto de venta (RPC por pairing) ──
                isCloudSyncActive = true;
                isInitialized.current = true;

                // Reconciliar al iniciar, pero respetar los hashes de payload ya enviados.
                forceSyncAllPOSData(deviceId, false).catch(() => {});
                // Fase 2B: reintentar señales de cierre ya promovidas (`ready_to_emit`) en arranque.
                flushPendingCloseSignals(deviceId).catch(() => {});

                // ── Pull Inicial / Sincronización de Importación ──
                const backupImported = localStorage.getItem('dj_backup_imported_flag') === 'true';
                
                if (backupImported) {
                    console.log('[CloudSync] Detectado backup importado localmente. Subiendo datos locales a la nube...');
                    const lf = localStore; // mismo almacén y cola, sin eventos ni eco implícito
                    
                    // Subir datos de IndexedDB con empuje incondicional
                    for (const key of IDB_KEYS) {
                        if (CLOUD_SYNC_EXCLUDE.includes(key)) continue;
                        const localValue = await lf.getItem(key);
                        if (!isCurrent()) return;
                        if (localValue !== null) {
                            // D1: el hash lo escribe pushCloudSync solo si el upsert tuvo éxito.
                            await pushCloudSync(key, localValue, true);
                        }
                    }
                    
                    // Subir datos de localStorage con empuje incondicional
                    for (const key of LOCAL_KEYS) {
                        if (!isCurrent()) return;
                        if (CLOUD_SYNC_EXCLUDE.includes(key)) continue;
                        const localVal = localStorage.getItem(key);
                        if (localVal !== null) {
                            let parsed = localVal;
                            try { parsed = JSON.parse(localVal); } catch {}
                            // D1: el hash lo escribe pushCloudSync solo si el upsert tuvo éxito.
                            await pushCloudSync(key, parsed, true);
                        }
                    }

                    if (!isCurrent()) return;
                    localStorage.removeItem('dj_backup_imported_flag');
                    localStorage.setItem('dj_cloud_sync_ts', new Date().toISOString());
                    console.log('[CloudSync] Sincronización de importación completada e incondicional de todas las llaves.');
                } else {
                    // Modo POS primario: los datos residen localmente y se empujan mediante RPC seguro.
                    localStorage.setItem('dj_cloud_sync_ts', new Date().toISOString());
                }

                // ── Auto-recuperación: Purgar/subir datos locales que no llegaron a enviarse debido al bug anterior ──
                // Solo si cambiaron desde el último push (mismo hash-guard que forcePushLocalData,
                // para no re-subir todo en cada arranque/reconexión sin necesidad).
                try {
                    const lf = localStore; // mismo almacén y cola, sin eventos ni eco implícito
                    
                    // Procesar IndexedDB
                    for (const key of IDB_KEYS) {
                        if (CLOUD_SYNC_EXCLUDE.includes(key)) continue;
                        const localValue = await lf.getItem(key);
                        if (!isCurrent()) return;
                        if (!localValue) continue;

                        if (hasSuccessfulSourcePush(key, localValue)) continue;

                        // D1: el hash lo escribe pushCloudSync solo si el upsert tuvo éxito.
                        await pushCloudSync(key, localValue);
                    }

                    // Procesar localStorage
                    for (const key of LOCAL_KEYS) {
                        if (!isCurrent()) return;
                        if (CLOUD_SYNC_EXCLUDE.includes(key)) continue;
                        const localVal = localStorage.getItem(key);
                        if (localVal === null) continue;

                        if (hasSuccessfulSourcePush(key, localVal)) continue;

                        let parsed = localVal;
                        try { parsed = JSON.parse(localVal); } catch {}
                        // D1: el hash lo escribe pushCloudSync solo si el upsert tuvo éxito.
                        await pushCloudSync(key, parsed);
                    }
                } catch (e) {
                    // Silencioso
                }

                // ── Suscripción WebSocket Realtime ─────────────────────────
                // EGRESS-FIX (RC3): ELIMINADA la auto-suscripción a `sync:${deviceId}`.
                // El dispositivo principal es el ÚNICO escritor de su propio device_id,
                // así que ese canal solo le devolvía el ECO de sus propias escrituras
                // (egress puro de Realtime, sin valor). El monitor del dueño mantiene su
                // propia suscripción independiente en useMonitorSync (canal
                // `monitor:${pairedDeviceId}`), por lo que sigue recibiendo cambios en
                // vivo. El estado inicial se obtiene con el pull por PostgREST de arriba.

            } catch (err) {
                if (!isCurrent()) return;
                console.error('[CloudSync] Fallo en inicialización:', err);
                isInitialized.current = false;
            }
        };

        initSync();

        // ── MECANISMOS DE SINCRONIZACIÓN AUTOMÁTICA Y CONTINUA ──
        
        // EGRESS-FIX (RC2): ELIMINADO el listener de `app_storage_update` que
        // re-empujaba a la nube. Era la segunda mitad del doble-push: cada escritura
        // por `storageService.setItem` ya encola el push (ahora vía queueCloudSync),
        // así que este listener solo duplicaba el upsert (y su broadcast de Realtime).
        // Ningún write local dependía SOLO de este listener.

        // Escuchar evento 'online' y temporizador periódico para sincronizar datos locales pendientes
        // HOOK: solo re-sube una key si cambió desde el último push (evita gastar cuota de
        // Supabase/Realtime subiendo el mismo dato sin cambios cada 20s — ver quickHash arriba).
        const forcePushLocalData = async () => {
            if (isSyncingFromCloud || !isCurrent() || !isCloudSyncActive || !navigator.onLine) return;
            try {
                const lf = localStore; // mismo almacén y cola, sin eventos ni eco implícito
                periodicSweepCount += 1;
                // Cada 5 minutos (5 ciclos) hacemos un barrido completo de verificación;
                // en los ciclos intermedios saltamos claves ya confirmadas sin cambios
                // para evitar leer y serializar megabytes de IndexedDB cada 60s.
                const isFullAuditCycle = periodicSweepCount % 5 === 1;
                if (isFullAuditCycle) periodicCleanKeys.clear();
                
                // Procesar IndexedDB
                for (const key of IDB_KEYS) {
                    if (CLOUD_SYNC_EXCLUDE.includes(key)) continue;
                    if (!isFullAuditCycle && periodicCleanKeys.has(key)) continue;
                    const localValue = await lf.getItem(key);
                    if (!isCurrent()) return;
                    if (!localValue) {
                        periodicCleanKeys.add(key);
                        continue;
                    }

                    if (hasSuccessfulSourcePush(key, localValue)) {
                        periodicCleanKeys.add(key);
                        continue;
                    }

                    // D1: el hash lo escribe pushCloudSync solo si el upsert tuvo éxito.
                    const pushed = await pushCloudSync(key, localValue);
                    if (pushed !== false && hasSuccessfulSourcePush(key, localValue)) {
                        periodicCleanKeys.add(key);
                    }
                }

                // Procesar localStorage
                for (const key of LOCAL_KEYS) {
                    if (!isCurrent()) return;
                    if (CLOUD_SYNC_EXCLUDE.includes(key)) continue;
                    if (!isFullAuditCycle && periodicCleanKeys.has(key)) continue;
                    const localVal = localStorage.getItem(key);
                    if (localVal === null) {
                        periodicCleanKeys.add(key);
                        continue;
                    }

                    let parsed = localVal;
                    try { parsed = JSON.parse(localVal); } catch {}
                    if (hasSuccessfulSourcePush(key, parsed)) {
                        periodicCleanKeys.add(key);
                        continue;
                    }

                    // D1: el hash lo escribe pushCloudSync solo si el upsert tuvo éxito.
                    const pushed = await pushCloudSync(key, parsed);
                    if (pushed !== false && hasSuccessfulSourcePush(key, parsed)) {
                        periodicCleanKeys.add(key);
                    }
                }

                // Fase 2B: emitir señales de cierre pendientes en `ready_to_emit` (fast-path O(1)).
                if (isCurrent()) {
                    await flushPendingCloseSignals(deviceId);
                }
            } catch (e) {
                // Silencioso
            }
        };

        // Fase 1: proteger contra cierre prematuro de pestaña/PWA mientras sube un cierre crítico.
        const handleBeforeUnload = (e) => {
            if (hasCriticalCloudPushInFlight()) {
                e.preventDefault();
                e.returnValue = '';
            }
        };
        window.addEventListener('beforeunload', handleBeforeUnload);

        const handleOnlineReconnect = () => {
            periodicCleanKeys.clear();
            forcePushLocalData();
        };
        window.addEventListener('online', handleOnlineReconnect);
        
        // Ejecución periódica cada 60 segundos para asegurar sincronización en tiempo real
        const intervalId = setInterval(forcePushLocalData, 60000);

        // Presencia y cobros son independientes. Un 504 (a veces expuesto por el
        // navegador como Failed to fetch/CORS) no revierte ni repite una venta.
        // Una petición a la vez; 20 s de plazo y reintentos 15/30/60/120 s.
        const PRESENCE_INTERVAL_MS = 60000;
        const PRESENCE_TIMEOUT_MS = 20000;
        let presenceTimer = null;
        let presenceDeadline = null;
        let presenceController = null;
        let nextPresenceAt = 0;
        let presenceFailures = 0;
        let lastPresenceReason = null;
        let lastConfirmedAt = null;
        let wasOffline = !navigator.onLine;
        let retryAfterAbort = false;

        const reportPresence = (status, reason, retryInMs, httpStatus = null) => {
            if (!isCurrent()) return;
            window.dispatchEvent(new CustomEvent('cloud_pos_presence', { detail: {
                deviceId, status, reason, retryInMs, httpStatus, lastConfirmedAt,
            } }));
        };
        const schedulePresence = delay => {
            if (presenceTimer !== null) clearTimeout(presenceTimer);
            presenceTimer = null;
            if (!isCurrent()) return;
            // FASE 4 (Sunmi Kiosk Guard): si !navigator.onLine NO se abandona la
            // cadena; se reprograma con piso de 30 s porque en estos terminales el
            // evento `online` no siempre dispara al restablecerse la salida a
            // internet y un kiosk a pantalla completa nunca pasa a segundo plano.
            const effectiveDelay = !navigator.onLine ? Math.max(delay, 30000) : delay;
            nextPresenceAt = Date.now() + effectiveDelay;
            presenceTimer = setTimeout(() => {
                presenceTimer = null;
                pingPosPresence(true);
            }, effectiveDelay);
        };
        const pingPosPresence = async (fromTimer = false) => {
            if (!deviceId) return;
            // FASE 4: estar offline ya no mata la cadena — se reprograma (piso 30 s)
            // y se espera al próximo tick SIN hacer fetch; `schedulePresence` ya
            // valida `isCurrent()`, así que sesiones destruidas no reviven.
            if (!navigator.onLine) {
                schedulePresence(30000);
                return;
            }
            if (!isCurrent() || presenceController) return;
            if (!fromTimer && Date.now() < nextPresenceAt) {
                if (presenceTimer === null) {
                    schedulePresence(Math.min(PRESENCE_INTERVAL_MS, Math.max(100, nextPresenceAt - Date.now())));
                }
                return;
            }
            if (presenceTimer !== null) clearTimeout(presenceTimer);
            presenceTimer = null;
            const controller = new AbortController();
            presenceController = controller;
            let timedOut = false;
            let retryInMs = PRESENCE_INTERVAL_MS;
            presenceDeadline = setTimeout(() => {
                timedOut = true;
                controller.abort();
            }, PRESENCE_TIMEOUT_MS);

            try {
                const result = await supabaseCloud.rpc('touch_pos_heartbeat', {
                    p_device_id: deviceId,
                }).abortSignal(controller.signal);
                if (!isCurrent() || !navigator.onLine) return;
                const { data: hb, error: heartbeatError, status } = result;
                if (heartbeatError || status >= 400) {
                    throw Object.assign(new Error(heartbeatError?.message || 'No se pudo verificar la presencia'), {
                        status: heartbeatError?.status || status,
                    });
                }
                if (controller.signal.aborted) throw new Error('La consulta de presencia agotó su plazo');

                // Se conserva el registro previo solo ante respuesta explícita
                // registered:false y CloudSync autorizado. NUNCA por 504/CORS.
                if (isCloudSyncActive && hb && hb.registered === false) {
                    const registration = await supabaseCloud.rpc('register_pos_device', {
                        p_device_id: deviceId,
                    }).abortSignal(controller.signal);
                    if (!isCurrent() || !navigator.onLine) return;
                    if (registration.error || registration.status >= 400) {
                        throw Object.assign(new Error(registration.error?.message || 'No se pudo registrar la caja'), {
                            status: registration.error?.status || registration.status,
                        });
                    }
                    reportPresence('unverified', 'registration_pending', retryInMs);
                } else if (hb?.success === true) {
                    presenceFailures = 0;
                    lastPresenceReason = null;
                    lastConfirmedAt = new Date().toISOString();
                    reportPresence('online', null, retryInMs);
                    // FASE 1.3: latido confirmado = vínculo con la nube activo y sano.
                    // Soltar de inmediato el candado global de subida para que el
                    // siguiente tick vuelva a intentar los documentos pendientes.
                    clearCloudRetryFailure(`sync:${deviceId}`);
                } else {
                    reportPresence('unverified', hb?.registered === false ? 'unregistered' : 'invalid_response', retryInMs);
                }
            } catch (error) {
                if (!isCurrent() || !navigator.onLine) return;
                presenceFailures += 1;
                retryInMs = Math.min(120000, 15000 * (2 ** Math.min(presenceFailures - 1, 3)));
                const httpStatus = Number(error?.status) || null;
                const reason = timedOut ? 'timeout'
                    : httpStatus === 504 ? 'gateway_timeout'
                        : httpStatus ? 'http_error' : 'network_error';
                if (lastPresenceReason !== reason) {
                    console.warn('[CloudSync] Presencia sin verificar; se reintentará sin repetir cobros.', {
                        reason, httpStatus, retryInMs,
                    });
                    lastPresenceReason = reason;
                }
                reportPresence('retrying', reason, retryInMs, httpStatus);
            } finally {
                clearTimeout(presenceDeadline);
                presenceDeadline = null;
                if (presenceController === controller) presenceController = null;
                const delay = retryAfterAbort ? 0 : retryInMs;
                retryAfterAbort = false;
                schedulePresence(delay);
            }
        };

        const handlePresenceOnline = () => {
            if (wasOffline) {
                wasOffline = false;
                nextPresenceAt = 0;
                retryAfterAbort = Boolean(presenceController);
            }
            pingPosPresence();
        };
        const handlePresenceOffline = () => {
            wasOffline = true;
            nextPresenceAt = 0;
            if (presenceTimer !== null) clearTimeout(presenceTimer);
            presenceTimer = null;
            presenceController?.abort();
            reportPresence('unverified', 'offline', 0);
            // FASE 4: mantener viva la cadena incluso si `offline` llega sin petición
            // en vuelo y luego Windows/Chrome no emite el evento `online` al reconectar.
            schedulePresence(30000);
        };
        const handlePresenceVisibility = () => {
            if (document.visibilityState === 'visible') pingPosPresence();
        };
        const handleIdentityChange = () => {
            if (isCurrent()) return;
            if (presenceTimer !== null) clearTimeout(presenceTimer);
            presenceTimer = null;
            presenceController?.abort();
            if (cloudSyncGeneration === generation) isCloudSyncActive = false;
        };

        pingPosPresence();
        window.addEventListener('online', handlePresenceOnline);
        window.addEventListener('offline', handlePresenceOffline);
        window.addEventListener('storage', handleIdentityChange);
        window.addEventListener('app_storage_update', handleIdentityChange);
        document.addEventListener('visibilitychange', handlePresenceVisibility);

        return () => {
            disposed = true;
            presenceController?.abort();
            clearTimeout(presenceTimer);
            clearTimeout(presenceDeadline);
            window.removeEventListener('beforeunload', handleBeforeUnload);
            window.removeEventListener('online', handleOnlineReconnect);
            window.removeEventListener('online', handlePresenceOnline);
            window.removeEventListener('offline', handlePresenceOffline);
            window.removeEventListener('storage', handleIdentityChange);
            window.removeEventListener('app_storage_update', handleIdentityChange);
            document.removeEventListener('visibilitychange', handlePresenceVisibility);
            clearInterval(intervalId);

            // Invalidar las continuaciones incluso cuando ya no hay WebSocket.
            // El cleanup de una generación vieja no apaga una sesión nueva.
            if (cloudSyncGeneration === generation) {
                cloudSyncGeneration++;
                isCloudSyncActive = false;
                isInitialized.current = false;
                _currentDeviceId = '';
                Object.values(pendingPush).forEach(clearTimeout);
                pendingPush = {};
                if (gateRetryTimer) {
                    clearTimeout(gateRetryTimer);
                    gateRetryTimer = null;
                }
                if (globalSubscription) {
                    try { supabaseCloud.removeChannel(globalSubscription).catch(() => {}); } catch { /* canal retirado */ }
                    globalSubscription = null;
                }
            }
        };
    }, [deviceId]);
}
