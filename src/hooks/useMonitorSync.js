import { useEffect, useState, useRef, useCallback } from 'react';
import { supabaseCloud } from '../config/supabaseCloud';
import { runWithoutEco } from '../utils/syncFlags';
import { localStore } from '../utils/localStore';
import { shouldApplySyncVersion } from '../utils/syncVersionGuard';
import { mergeCloudProductImages } from '../utils/productImageRecovery';
import { normalizeHistoricalSale } from '../utils/salesMerge';
import { fetchRemoteDocuments, REMOTE_MONITOR_DOC_IDS } from '../services/remoteAuditService';
import { SUPERVISOR_RATE_PENDING_KEY } from '../utils/supervisorCommandModel';

// localStore configura BodegaApp una vez y comparte cola con los writers POS.

// Documentos que el Monitor consume activamente para renderizar métricas, inventario, ventas y usuarios
const RATE_CONFIG_DOC_IDS = Object.freeze([
    'bodega_rate_mode',
    'bodega_use_auto_rate',
    'bodega_custom_rate',
]);

// EGRESS (5-nov): una lectura incremental SIN cambios cuesta ~0 KB, pero CON
// cambios trae el documento completo (bodega_sales_v1 ≈ 4 MB). Con 30 s cada
// venta se descargaba casi por separado; 3 min agrupa varias en una descarga.
// Realtime sigue entregando al instante los documentos pequeños.
const MONITOR_HEALTHY_PULL_INTERVAL_MS = 3 * 60 * 1000;
// Con el canal caído no hay Realtime: recuperar, pero no cada 10 s.
const MONITOR_UNHEALTHY_PULL_INTERVAL_MS = 30 * 1000;
// Documentos pesados que una confirmación del Supervisor no necesita releer:
// sus cambios reales siempre suben `updated_at`, así que el incremental los trae.
const RECOVERY_SKIPPED_DOC_IDS = Object.freeze(['bodega_sales_v1']);
// EGRESS (10-nov): un pull fallido ya no se repite en cada tick de 10 s. La
// espera crece 30 s → 60 s → 120 s; antes un fallo persistente re-descargaba
// los documentos pesados (ventas ≈ 4,6 MB) seis veces por minuto.
const MONITOR_RETRY_BASE_MS = 30 * 1000;
const MONITOR_RETRY_MAX_MS = 2 * 60 * 1000;
// Relectura de la tasa diferida (solo los 3 documentos de tasa, unos bytes).
const MONITOR_RATE_RETRY_INTERVAL_MS = 60 * 1000;
// Enfriamiento mínimo entre pulls disparados por la señal liviana de cierre (Fase 2B).
const CLOSE_SIGNAL_COOLDOWN_MS = 30 * 1000;
// Enfriamiento mínimo + jitter entre pulls disparados por truncado 413 de Realtime
// (evita estampidas simultáneas de múltiples monitores descargando >7 MB por cada venta).
const OVERSIZE_PULL_COOLDOWN_MS = 25 * 1000;
const OVERSIZE_PULL_JITTER_MS = 5 * 1000;

const MONITOR_DOC_IDS = [
    'bodega_products_v1',
    'bodega_sales_v1',
    'bodega_customers_v1',
    'bodega_suppliers_v1',
    'bodega_supplier_invoices_v1',
    'bodega_accounts_v2',
    'bodega_payment_methods_v1',
    'bodega_pending_cart_v1',
    'my_categories_v1',
    'bodega_rate_mode',
    'bodega_users_catalog_v1',
    'bodega_employee_payroll_projection_v1',
    'business_name',
    'business_rif',
    'bodega_custom_rate',
    'street_rate_bs',
    'monitor_rates_v12',
    'tasa_cop',
    'cop_enabled',
    'cop_primary',
    'auto_cop_enabled',
    'bodega_use_auto_rate'
];

// Timers and recovery cursors belong to a mounted monitor, never to the module.

export function useMonitorSync(pairedDeviceId) {
    const [isConnected, setIsConnected] = useState(false);
    const [lastSync, setLastSync] = useState(() => {
        const stored = localStorage.getItem('monitor_last_sync');
        return stored && Number.isFinite(Date.parse(stored)) ? new Date(stored) : null;
    });
    const [loading, setLoading] = useState(true);
    const [posLastSeen, setPosLastSeen] = useState(null);
    const [isPosOnline, setIsPosOnline] = useState(false);
    // R1: distingue "la caja está apagada" de "no pudimos averiguarlo".
    const [presenceError, setPresenceError] = useState(null);
    const isSyncingRef = useRef(false);
    const lastSyncRef = useRef(lastSync);
    const initMonitorRef = useRef(null);
    // E3: cuando la pestaña está oculta, el supervisor no está mirando. Los
    // relojes se ralentizan x6 en vez de mantener el ritmo de primer plano.
    const hiddenRef = useRef(false);
    const tickRef = useRef(0);
    // FX-DJ: monitorSubscription como useRef para que cada instancia del hook
    // gestione su propio canal. Con `let` de módulo, si el componente se desmonta
    // y remonta, la ref queda !null apuntando a un canal muerto y nunca se crea
    // una nueva suscripción.
    const monitorSubscriptionRef = useRef(null);
    const appliedVersionsRef = useRef(new Map());
    const applyDocQueueRef = useRef(new Map());
    // Only a fully applied RPC batch may advance this cursor. Realtime events
    // are partial and must never hide missed documents from the next catch-up.
    const pullCursorRef = useRef(null);
    const lastHealthyPullAtRef = useRef(0);
    const oversizePullTimerRef = useRef(null);
    const lastOversizePullAtRef = useRef(0);
    const lifecycleRef = useRef(0);
    const fullPullRequestedRef = useRef(0);
    const fullPullCompletedRef = useRef(0);
    // Relectura tras una confirmación del Supervisor: todos los documentos
    // menos los pesados de RECOVERY_SKIPPED_DOC_IDS.
    const recoveryRequestedRef = useRef(0);
    const recoveryCompletedRef = useRef(0);
    const lastPullStartedAtRef = useRef(0);
    const consecutiveFailuresRef = useRef(0);
    // Una tasa optimista pendiente difiere el documento remoto. Se reintenta
    // aparte: no debe bloquear el cursor de los documentos pesados.
    const rateRetryRef = useRef(false);
    // Fase 2B: suscripción liviana a `shift_close_events` + guardas anti-egress.
    const closeSignalSubscriptionRef = useRef(null);
    const seenCloseKeysRef = useRef(new Set());
    const knownLocalCloseIdsRef = useRef(new Set());
    const pendingCloseSignalRef = useRef(false);
    const pendingCloseSignalRowRef = useRef(null);
    const pendingLiveCloseToastRowRef = useRef(null);
    const lastSignalPullAtRef = useRef(0);
    const signalCooldownTimerRef = useRef(null);
    const closeCatchupRequestedRef = useRef(0);
    const closeCatchupCompletedRef = useRef(0);

    const triggerLiveCloseCatchup = useCallback((row) => {
        if (row) pendingLiveCloseToastRowRef.current = row;
        lastSignalPullAtRef.current = Date.now();
        closeCatchupRequestedRef.current += 1;
        initMonitorRef.current?.(true);
    }, []);

    const getVersionKey = useCallback((docId) => {
        const deviceId = pairedDeviceId || localStorage.getItem('dj_paired_device_id') || 'unknown-device';
        return `${deviceId}:${docId}`;
    }, [pairedDeviceId]);

    const persistAppliedVersion = useCallback((versionKey, version) => {
        try {
            const raw = localStorage.getItem('dj_monitor_sync_versions_v1');
            const versions = raw ? JSON.parse(raw) : {};
            versions[versionKey] = version;
            localStorage.setItem('dj_monitor_sync_versions_v1', JSON.stringify(versions));
        } catch (error) {
            console.warn('[useMonitorSync] No se pudo persistir la versión de sync:', error);
        }
    }, []);

    useEffect(() => {
        appliedVersionsRef.current = new Map();
        pullCursorRef.current = null;
        seenCloseKeysRef.current = new Set();
        knownLocalCloseIdsRef.current = new Set();
        pendingCloseSignalRef.current = false;
        pendingCloseSignalRowRef.current = null;
        pendingLiveCloseToastRowRef.current = null;
        try {
            const raw = localStorage.getItem('dj_monitor_sync_versions_v1');
            const versions = raw ? JSON.parse(raw) : {};
            const prefix = `${pairedDeviceId || localStorage.getItem('dj_paired_device_id') || 'unknown-device'}:`;
            Object.entries(versions || {}).forEach(([key, value]) => {
                if (key.startsWith(prefix)) appliedVersionsRef.current.set(key, value);
            });
        } catch (error) {
            console.warn('[useMonitorSync] No se pudieron cargar versiones de sync:', error);
        }
    }, [pairedDeviceId]);

    useEffect(() => {
        lastSyncRef.current = lastSync;
    }, [lastSync]);

    const checkPosPresence = useCallback(async () => {
        if (!supabaseCloud || !pairedDeviceId) return;
        try {
            // R1: antes se descartaba `error`, así que un fallo de red o de RLS se
            // pintaba como "Caja fuera de línea" — indistinguible de un corte real.
            const { data: pairing, error } = await supabaseCloud
                .from('device_pairings')
                .select('last_seen_at, paired_at')
                .eq('primary_device_id', pairedDeviceId)
                .maybeSingle();

            if (error) {
                console.warn('[useMonitorSync] No se pudo consultar la presencia de la caja:', error.message);
                // No es "la caja está apagada": es "no lo sabemos". Se conserva el
                // último estado conocido y se marca el motivo para la UI.
                setPresenceError(error.message || 'Error consultando presencia');
                return;
            }
            setPresenceError(null);

            if (!pairing) {
                // R1: el emparejamiento no existe. Es un fallo de configuración,
                // no una caja apagada, y la UI debe poder distinguirlo.
                setPresenceError('Este monitor no está vinculado a ninguna caja.');
                setIsPosOnline(false);
                return;
            }

            const stamp = pairing.last_seen_at || pairing.paired_at || null;

            if (stamp) {
                const lastDate = new Date(stamp);
                setPosLastSeen(lastDate);
                const diffMs = Date.now() - lastDate.getTime();
                // Considerar la caja En Línea si reportó actividad en los últimos 3 minutos (180,000 ms)
                setIsPosOnline(diffMs <= 180000);
            } else {
                setIsPosOnline(false);
            }
        } catch (e) {
            console.warn('[useMonitorSync] checkPosPresence lanzó:', e?.message ?? e);
            setPresenceError(e?.message || 'Error de red');
        }
    }, [pairedDeviceId]);

    const persistDocToLocal = async (docId, collection, payload, syncVersion = null, source = 'unknown', assertCurrent = () => {}) => {
        assertCurrent();
        // `null` es un valor válido para bodega_custom_rate cuando se cambia
        // desde manual a BCV/USDT. Los demás documentos nulos siguen siendo
        // inválidos y no deben borrar datos locales.
        if (payload == null && !RATE_CONFIG_DOC_IDS.includes(docId)) return;

        let expectedRateValue = null;
        let pendingRateCommandId = null;
        const currentRateCommandId = () => {
            try { return JSON.parse(localStorage.getItem(SUPERVISOR_RATE_PENDING_KEY) || 'null')?.commandId || null; }
            catch { return null; }
        };
        // Un pull viejo de la tasa no debe pisar la proyección optimista del
        // Supervisor mientras la caja aún confirma el commandId. Sin este
        // guard, la vista cambiaba inmediatamente y volvía al valor anterior,
        // obligando a pulsar "Aplicar" dos veces.
        if (RATE_CONFIG_DOC_IDS.includes(docId)) {
            try {
                const rawPendingRate = localStorage.getItem(SUPERVISOR_RATE_PENDING_KEY);
                if (rawPendingRate) {
                    const pendingRate = JSON.parse(rawPendingRate);
                    pendingRateCommandId = pendingRate?.commandId || null;
                    const desired = pendingRate?.desired || {};
                    expectedRateValue = docId === 'bodega_rate_mode'
                        ? desired.rateMode
                        : docId === 'bodega_use_auto_rate'
                            ? desired.useAutoRate
                            : desired.customRate;
                    const normalize = value => {
                        if (value === null || value === undefined || value === '') return null;
                        if (docId === 'bodega_custom_rate') {
                            const num = Number(value);
                            if (Number.isFinite(num)) return String(num);
                        }
                        return String(value);
                    };
                    if (normalize(expectedRateValue) !== normalize(payload)) return false;
                }
            } catch {
                // Un registro corrupto no debe bloquear el pull; el monitor lo
                // limpiará al resolver el comando.
            }
        }
        // Bloqueo de seguridad: nunca guardar credenciales de autenticación del admin en el monitor
        if (docId === 'abasto-auth-storage') return;

        const versionKey = getVersionKey(docId);
        const currentVersion = appliedVersionsRef.current.get(versionKey) || null;
        if (!shouldApplySyncVersion(currentVersion, syncVersion)) {
            console.info('[useMonitorSync] Documento ignorado por versión anterior:', {
                source,
                currentVersion,
                syncVersion,
            });
            return false;
        }

        // Usamos runWithoutEco para estar seguros de que no se gatille ningún eco de sincronización
        let rateInterrupted = false;
        await runWithoutEco(async () => {
            if (collection === 'local' || docId === 'bodega_users_catalog_v1') {
                let stringPayload = typeof payload === 'string' ? payload : JSON.stringify(payload);
                if (docId === 'bodega_rate_mode' && payload != null) {
                    const { sanitizeRateMode } = await import('../context/ProductContext');
                    stringPayload = sanitizeRateMode(payload);
                }
                // La importación o el guard de sync pueden ceder el control.
                // Un eco de A no puede sobrescribir una solicitud B recién creada.
                if (RATE_CONFIG_DOC_IDS.includes(docId) && currentRateCommandId() !== pendingRateCommandId) {
                    rateInterrupted = true;
                    return;
                }
                assertCurrent();
                if (payload == null) {
                    localStorage.removeItem(docId);
                    stringPayload = null;
                } else {
                    localStorage.setItem(docId, stringPayload);
                }
                window.dispatchEvent(new StorageEvent('storage', {
                    key: docId,
                    newValue: stringPayload,
                    storageArea: localStorage
                }));
                window.dispatchEvent(new CustomEvent('app_storage_update', { detail: { key: docId } }));
                } else {
                    let payloadToApply = payload;
                    await localStore.setItem(docId, payload, {
                        assertCurrent,
                        prepare: async (incoming, io) => {
                            if (docId === 'bodega_products_v1' && Array.isArray(incoming)) {
                                payloadToApply = mergeCloudProductImages(incoming, await io.getItem(docId));
                            } else if (docId === 'bodega_sales_v1' && Array.isArray(incoming)) {
                                // Snapshot canónico, sin auto-merge ni guardias de caja.
                                payloadToApply = incoming.map(normalizeHistoricalSale);
                            }
                            return payloadToApply;
                        },
                    });
                    assertCurrent();
                    if (docId === 'bodega_sales_v1' && Array.isArray(payloadToApply)) {
                        const nextKnown = new Set();
                        for (let i = 0; i < payloadToApply.length; i++) {
                            const s = payloadToApply[i];
                            if (s && s.tipo === 'REGISTRO_CIERRE' && s.cierreId != null) {
                                nextKnown.add(String(s.cierreId));
                            }
                        }
                        knownLocalCloseIdsRef.current = nextKnown;
                    }
                    window.dispatchEvent(new CustomEvent('app_storage_update', {
                        detail: {
                            key: docId,
                            source: 'monitor-sync',
                            syncVersion,
                            ...(docId === 'bodega_products_v1' ? { payload: payloadToApply } : {}),
                        }
                    }));
            }
        });

        if (rateInterrupted) return false;
        assertCurrent();
        if (syncVersion) {
            appliedVersionsRef.current.set(versionKey, syncVersion);
            persistAppliedVersion(versionKey, syncVersion);
        }

        // El recibo de la tasa se conserva hasta observar todos los documentos
        // esperados. Esto evita que un UPDATE `applied` llegue antes que el push
        // de configuración y un pull viejo vuelva a pintar el valor anterior.
        if (RATE_CONFIG_DOC_IDS.includes(docId) && pendingRateCommandId) {
            try {
                const rawPendingRate = localStorage.getItem(SUPERVISOR_RATE_PENDING_KEY);
                if (rawPendingRate) {
                    const pendingRate = JSON.parse(rawPendingRate);
                    if (pendingRate.commandId !== pendingRateCommandId) return false;
                    const observed = {
                        ...(pendingRate.observed || {}),
                        [docId]: true,
                    };
                    const allObserved = RATE_CONFIG_DOC_IDS.every(key => observed[key]);
                    if (allObserved) {
                        localStorage.removeItem(SUPERVISOR_RATE_PENDING_KEY);
                    } else {
                        localStorage.setItem(SUPERVISOR_RATE_PENDING_KEY, JSON.stringify({ ...pendingRate, observed }));
                    }
                }
            } catch {
                // La barrera se resolverá en el siguiente pull válido.
            }
        }
        return true;
    };

    const applyDocToLocal = (docId, collection, payload, syncVersion = null, source = 'unknown') => {
        if (payload == null && !RATE_CONFIG_DOC_IDS.includes(docId)) return Promise.resolve();
        const versionKey = getVersionKey(docId);
        const previous = applyDocQueueRef.current.get(versionKey) || Promise.resolve();
        const lifecycle = lifecycleRef.current;
        const pairedAtEnqueue = localStorage.getItem('dj_paired_device_id');
        const assertCurrent = () => {
            if (lifecycle !== lifecycleRef.current || localStorage.getItem('dj_paired_device_id') !== pairedAtEnqueue) {
                throw new Error('La vinculación cambió antes de aplicar el documento.');
            }
        };
        const current = previous
            .catch(() => undefined)
            .then(() => persistDocToLocal(docId, collection, payload, syncVersion, source, assertCurrent));

        applyDocQueueRef.current.set(versionKey, current);
        current.then(
            () => {
                if (applyDocQueueRef.current.get(versionKey) === current) applyDocQueueRef.current.delete(versionKey);
            },
            () => {
                if (applyDocQueueRef.current.get(versionKey) === current) applyDocQueueRef.current.delete(versionKey);
            },
        );
        return current;
    };

    const initMonitor = useCallback(async (isSilent = false, { rateRetry = false } = {}) => {
        const lifecycle = lifecycleRef.current;
        const isCurrent = () => lifecycle === lifecycleRef.current;
        let activeDeviceId = pairedDeviceId || localStorage.getItem('dj_paired_device_id');
        
        // R3: eliminado el "francotirador" global. Consultaba sync_documents SIN
        // filtro de tienda y se quedaba con la caja más activa del sistema, que
        // puede pertenecer a OTRO comercio; después persistía esa elección en
        // `dj_paired_device_id` y le enviaba comandos. La pertenencia solo puede
        // venir del emparejamiento, nunca de una heurística.
        if (!activeDeviceId) {
            console.warn('[useMonitorSync] Monitor sin caja vinculada. Se requiere emparejar con un código.');
            setLoading(false);
            return;
        }

        if (!supabaseCloud) {
            setLoading(false);
            return;
        }

        // Una petición completa no se pierde por existir un pull en vuelo.
        // El contador conserva también el reintento si falla esa recuperación.
        if (!isSilent) fullPullRequestedRef.current++;
        if (isSyncingRef.current) return;
        isSyncingRef.current = true;
        lastPullStartedAtRef.current = Date.now();
        const fullPullRequest = fullPullRequestedRef.current;
        const needsFullPull = fullPullRequest > fullPullCompletedRef.current;
        const closeCatchupRequest = closeCatchupRequestedRef.current;
        const needsCloseCatchup = closeCatchupRequest > closeCatchupCompletedRef.current;
        const recoveryRequest = recoveryRequestedRef.current;
        // Un pull completo o un cierre en vivo incluyen ventas; la recuperación ligera
        // solo aplica si no hay ninguno de los dos pendiente.
        const isRecoveryPull = !needsFullPull && !needsCloseCatchup && recoveryRequest > recoveryCompletedRef.current;
        // Solo el temporizador pide esta relectura, y solo cuando no toca el
        // catch-up normal ni un cierre en vivo: nunca debe desplazar la lectura de ventas.
        const isRateRetryPull = rateRetry && !needsFullPull && !needsCloseCatchup && !isRecoveryPull && rateRetryRef.current;
        // Lecturas parciales sin cursor: nunca avanzan el cursor ni cuentan como catch-up.
        const isPartialPull = isRecoveryPull || isRateRetryPull;

        if (!isSilent) setLoading(true);
        let batchFailed = false;

        try {
            // Verificar presencia de la caja principal
            await checkPosPresence();

            // 1. Pull inicial o de recuperación incremental (catch-up)
            // Start every mounted session with a full snapshot. Persisted client
            // timestamps cannot prove that IndexedDB still contains that snapshot.
            // La recuperación relee sin cursor solo los documentos ligeros. Como
            // omite ventas, NO puede avanzar el cursor (ocultaría ventas nuevas).
            const updatedAfter = (needsFullPull || isPartialPull) ? null : pullCursorRef.current;
            const docIds = isRecoveryPull
                ? REMOTE_MONITOR_DOC_IDS.filter(docId => !RECOVERY_SKIPPED_DOC_IDS.includes(docId))
                : isRateRetryPull
                    ? REMOTE_MONITOR_DOC_IDS.filter(docId => RATE_CONFIG_DOC_IDS.includes(docId))
                    : REMOTE_MONITOR_DOC_IDS;
            let rateDeferred = false;

            // El monitor no puede consultar sync_documents directamente: el rol
            // anon no tiene SELECT por RLS. La lectura pasa por el RPC que valida
            // el pairing exacto y aplica la whitelist de documentos.
            //
            // Use the protected RPC for both initial reads and incremental recovery.
            // Keep the original server timestamp, including sub-millisecond precision.

            const remoteResult = await fetchRemoteDocuments(
                activeDeviceId,
                docIds,
                supabaseCloud,
                { updatedAfter },
            );

            if (!isCurrent()) return;
            if (!remoteResult.success) {
                throw new Error(remoteResult.error?.message || 'No se pudieron leer los datos remotos del monitor.');
            }

            const docs = remoteResult.documents
                .map(document => ({
                    collection: document.collection,
                    doc_id: document.doc_id,
                    data: { payload: document.payload },
                    updated_at: document.updated_at,
                }));

            if (docs && docs.length > 0) {
                // D2: try/catch por documento — igual que HOOK-023 en la caja.
                // Un solo documento malformado no puede abortar los otros 20, y
                // menos aún de forma permanente (el pull trae siempre el mismo lote).
                let appliedCount = 0;
                let failedCount = 0;
                for (const doc of docs) {
                    if (!isCurrent()) return;
                    try {
                        if (!doc || doc.data == null) {
                            failedCount++;
                            console.warn(`[useMonitorSync] Documento sin data, omitido: ${doc?.doc_id}`);
                            continue;
                        }
                        const applied = await applyDocToLocal(doc.doc_id, doc.collection, doc.data.payload, doc.updated_at, 'pull');
                        // Una tasa diferida se relee aparte (rateRetryRef). No es un
                        // fallo del lote: contarla como tal congelaba el cursor y
                        // re-descargaba las ventas completas en cada reintento.
                        if (applied === false && RATE_CONFIG_DOC_IDS.includes(doc.doc_id)) rateDeferred = true;
                        else appliedCount++;
                    } catch (e) {
                        failedCount++;
                        console.warn(`[useMonitorSync] Error aplicando doc ${doc?.doc_id}:`, e);
                    }
                }

                batchFailed = failedCount > 0;
                if (!batchFailed && !isPartialPull) lastHealthyPullAtRef.current = Date.now();
                if (batchFailed) {
                    console.warn(`[useMonitorSync] Pull parcial: ${appliedCount} aplicados, ${failedCount} fallidos.`);
                }

                // D5/D6: el cursor se deriva del `updated_at` MÁXIMO realmente
                // recibido, no del reloj local. El `updated_at` lo escribe el
                // servidor (ver FX10), así que ambos lados comparten referencia
                // temporal y un desfase de reloj ya no descarta ventanas.
                const latestDoc = docs.reduce((latest, doc) => (
                    Number.isFinite(Date.parse(doc.updated_at))
                    && (!latest || Date.parse(doc.updated_at) > Date.parse(latest.updated_at))
                        ? doc : latest
                ), null);
                if (!batchFailed && !isPartialPull && latestDoc && fullPullRequestedRef.current === fullPullRequest) {
                    const previousCursor = pullCursorRef.current;
                    if (!previousCursor || Date.parse(latestDoc.updated_at) > Date.parse(previousCursor)) {
                        pullCursorRef.current = latestDoc.updated_at;
                    }
                    const now = new Date(latestDoc.updated_at);
                    setLastSync(previous => previous && previous > now ? previous : now);
                    localStorage.setItem('monitor_last_sync', now.toISOString());
                }

                // `applyDocToLocal` ya notifica cada documento con su versión y
                // payload. No emitir aquí un segundo evento de productos sin
                // versión: esa lectura adicional podía reintroducir un payload
                // viejo mientras el evento Realtime nuevo aún se procesaba.
                window.dispatchEvent(new CustomEvent('app_storage_update', { detail: { key: 'bodega_sales_v1' } }));
            } else if (docs && !isPartialPull) {
                // D6: lote vacío = ya estamos al día. Marcar la sincronización como
                // exitosa evita que el health-check la interprete como "sin datos"
                // y dispare pulls completos repetidos.
                lastHealthyPullAtRef.current = Date.now();
                setLastSync(prev => prev || new Date());
            }

            if (!isCurrent()) return;
            if (rateDeferred) rateRetryRef.current = true;
            else if (!batchFailed && (needsFullPull || isPartialPull)) rateRetryRef.current = false;
            consecutiveFailuresRef.current = batchFailed ? consecutiveFailuresRef.current + 1 : 0;
            if (needsFullPull && !batchFailed) {
                fullPullCompletedRef.current = Math.max(fullPullCompletedRef.current, fullPullRequest);
                // El pull completo también cubre cualquier recuperación pedida antes.
                recoveryCompletedRef.current = Math.max(recoveryCompletedRef.current, recoveryRequest);
            }
            // Fase 2B: `closeCatchupCompletedRef` avanza solo cuando el pull incluyó
            // `bodega_sales_v1` (`!isPartialPull`) y no falló el lote. `rateDeferred`
            // solo aplica a RATE_CONFIG_DOC_IDS y NO bloquea este avance.
            if (!batchFailed && !isPartialPull && closeCatchupRequest > closeCatchupCompletedRef.current) {
                closeCatchupCompletedRef.current = Math.max(closeCatchupCompletedRef.current, closeCatchupRequest);
                if (pendingLiveCloseToastRowRef.current) {
                    const liveRow = pendingLiveCloseToastRowRef.current;
                    pendingLiveCloseToastRowRef.current = null;
                    window.dispatchEvent(new CustomEvent('supervisor_shift_closed_live', {
                        detail: {
                            cierreId: liveRow.cierre_id,
                            cierreNumber: liveRow.cierre_number ?? null,
                            emittedAt: liveRow.emitted_at || liveRow.created_at || null,
                        },
                    }));
                }
            }
            if (isRecoveryPull && !batchFailed) {
                recoveryCompletedRef.current = Math.max(recoveryCompletedRef.current, recoveryRequest);
            }
            setIsConnected(true);

            // 2. Suscripción en Tiempo Real vía WebSocket
            if (!monitorSubscriptionRef.current) {
                const channelName = `monitor:${activeDeviceId}:${Date.now()}`;
                monitorSubscriptionRef.current = supabaseCloud
                    .channel(channelName)
                    .on('postgres_changes', {
                        event: '*',
                        schema: 'public',
                        table: 'sync_documents',
                        filter: `device_id=eq.${activeDeviceId}`
                    }, async (payload) => {
                        if (!isCurrent() || payload?.eventType === 'DELETE') return;

                        const doc = payload?.new;

                        if (!doc || !doc.doc_id || !doc.data) {
                            console.warn('[useMonitorSync] Evento de Realtime sin cuerpo (posible 413). Programando pull con cooldown.', payload?.errors);
                            // En segundo plano nadie mira: no bajar el documento
                            // pesado ahora; al volver a primer plano se hace catch-up.
                            if (hiddenRef.current) return;
                            if (!oversizePullTimerRef.current) {
                                const elapsed = Date.now() - lastOversizePullAtRef.current;
                                const remainingCooldown = Math.max(0, OVERSIZE_PULL_COOLDOWN_MS - elapsed);
                                const jitter = Math.floor(Math.random() * OVERSIZE_PULL_JITTER_MS);
                                const delayMs = Math.max(3000, remainingCooldown) + jitter;
                                oversizePullTimerRef.current = setTimeout(() => {
                                    oversizePullTimerRef.current = null;
                                    if (!isCurrent() || hiddenRef.current) return;
                                    lastOversizePullAtRef.current = Date.now();
                                    initMonitorRef.current?.(true);
                                }, delayMs);
                            }
                            return;
                        }

                        if (!['store', 'local'].includes(doc.collection)) return;
                        if (!MONITOR_DOC_IDS.includes(doc.doc_id)) return;
                        try {
                            await applyDocToLocal(doc.doc_id, doc.collection, doc.data?.payload, doc.updated_at, 'realtime');
                        } catch (error) {
                            console.warn('[useMonitorSync] Realtime persistence failed; RPC recovery will retry:', error);
                            return;
                        }
                        if (!isCurrent()) return;
                        const now = doc.updated_at ? new Date(doc.updated_at) : new Date();
                        setLastSync(now);
                        setPosLastSeen(now);
                        setIsPosOnline(true);
                        setPresenceError(null); // R2: un evento Realtime prueba que la caja está viva — limpiar error de presencia obsoleto
                        localStorage.setItem('monitor_last_sync', now.toISOString());
                    })
                    .subscribe((status) => {
                        if (!isCurrent()) return;
                        if (status === 'SUBSCRIBED') {
                            setIsConnected(true);
                        } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
                            setIsConnected(false);
                            if (monitorSubscriptionRef.current) {
                                supabaseCloud.removeChannel(monitorSubscriptionRef.current).catch(() => {});
                                monitorSubscriptionRef.current = null;
                            }
                        }
                    });
            }

            // 2b. Suscripción liviana a `shift_close_events` (Fase 2B, ~500 bytes, sin datos financieros)
            if (!closeSignalSubscriptionRef.current) {
                const signalChannelName = `close-signal:${activeDeviceId}:${Date.now()}`;
                closeSignalSubscriptionRef.current = supabaseCloud
                    .channel(signalChannelName)
                    .on('postgres_changes', {
                        event: '*',
                        schema: 'public',
                        table: 'shift_close_events',
                        filter: `primary_device_id=eq.${activeDeviceId}`
                    }, (payload) => {
                        if (!isCurrent() || payload?.eventType === 'DELETE') return;
                        const row = payload?.new;
                        if (!row || row.cierre_id == null) return;

                        const dedupeKey = `${row.cierre_id}:${row.emitted_at || row.created_at || ''}`;
                        if (seenCloseKeysRef.current.has(dedupeKey)) return;
                        seenCloseKeysRef.current.add(dedupeKey);

                        // Guarda anti-egress #1 (INSERT y UPDATE): si este cierre ya existe
                        // en el `bodega_sales_v1` local, omitir el pull.
                        if (knownLocalCloseIdsRef.current.has(String(row.cierre_id))) return;

                        const nowDate = new Date();
                        setPosLastSeen(nowDate);
                        setIsPosOnline(true);
                        setPresenceError(null);

                        if (hiddenRef.current) {
                            pendingCloseSignalRowRef.current = row;
                            pendingCloseSignalRef.current = true;
                            return;
                        }

                        // Guarda anti-egress #2: enfriamiento mínimo de 30 s entre pulls por señal.
                        const elapsed = Date.now() - lastSignalPullAtRef.current;
                        if (elapsed < CLOSE_SIGNAL_COOLDOWN_MS) {
                            pendingCloseSignalRowRef.current = row;
                            if (!signalCooldownTimerRef.current) {
                                signalCooldownTimerRef.current = setTimeout(() => {
                                    signalCooldownTimerRef.current = null;
                                    if (!isCurrent()) return;
                                    if (hiddenRef.current) {
                                        pendingCloseSignalRef.current = true;
                                        return;
                                    }
                                    const deferredRow = pendingCloseSignalRowRef.current;
                                    pendingCloseSignalRowRef.current = null;
                                    if (deferredRow) triggerLiveCloseCatchup(deferredRow);
                                }, CLOSE_SIGNAL_COOLDOWN_MS - elapsed);
                            }
                            return;
                        }

                        pendingCloseSignalRowRef.current = null;
                        triggerLiveCloseCatchup(row);
                    })
                    .subscribe((status) => {
                        if (!isCurrent()) return;
                        if (status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
                            if (closeSignalSubscriptionRef.current) {
                                supabaseCloud.removeChannel(closeSignalSubscriptionRef.current).catch(() => {});
                                closeSignalSubscriptionRef.current = null;
                            }
                        }
                    });
            }
        } catch (err) {
            batchFailed = true;
            console.warn('[useMonitorSync] Error en sincronización o reconexión:', err);
            if (isCurrent()) {
                consecutiveFailuresRef.current++;
                setIsConnected(false);
            }
        } finally {
            if (isCurrent()) {
                isSyncingRef.current = false;
                setLoading(false);
                // Re-disparar ante solicitud más nueva o trabajo pendiente de mayor prioridad
                // que no haya podido ejecutarse durante un pull parcial previo.
                const hasNewerRequest = fullPullRequestedRef.current > fullPullRequest
                    || closeCatchupRequestedRef.current > closeCatchupRequest
                    || recoveryRequestedRef.current > recoveryRequest;
                const hasPendingWork = !batchFailed && (
                    closeCatchupRequestedRef.current > closeCatchupCompletedRef.current
                    || recoveryRequestedRef.current > recoveryCompletedRef.current
                );
                if (hasNewerRequest || hasPendingWork) {
                    queueMicrotask(() => {
                        if (isCurrent()) initMonitorRef.current?.(true);
                    });
                }
            }
        }
    }, [pairedDeviceId, checkPosPresence, triggerLiveCloseCatchup]);

    useEffect(() => {
        initMonitorRef.current = initMonitor;
    }, [initMonitor]);

    const triggerRefresh = async () => {
        if (monitorSubscriptionRef.current) {
            await supabaseCloud.removeChannel(monitorSubscriptionRef.current).catch(() => {});
            monitorSubscriptionRef.current = null;
        }
        if (closeSignalSubscriptionRef.current) {
            await supabaseCloud.removeChannel(closeSignalSubscriptionRef.current).catch(() => {});
            closeSignalSubscriptionRef.current = null;
        }
        if (signalCooldownTimerRef.current) {
            clearTimeout(signalCooldownTimerRef.current);
            signalCooldownTimerRef.current = null;
        }
        pendingCloseSignalRef.current = false;
        pendingCloseSignalRowRef.current = null;
        pendingLiveCloseToastRowRef.current = null;
        localStorage.removeItem('dj_monitor_last_full_pull_ts');
        pullCursorRef.current = null;
        lastSyncRef.current = null;
        setLastSync(null);
        await initMonitor(false);
    };

    // Heartbeat de presencia del monitor hacia la nube (cada 60s)
    const sendHeartbeat = useCallback(async () => {
        if (!supabaseCloud) return;
        const myDeviceId = localStorage.getItem('dj_device_id');
        if (!myDeviceId) return;

        try {
            const { data, error } = await supabaseCloud.rpc('touch_monitor_heartbeat', {
                p_monitor_device_id: myDeviceId
            });
            if (!error && data && data.is_revoked) {
                window.dispatchEvent(new CustomEvent('monitor_revoked'));
            }
        } catch {
            // Silencioso si falla la red o el RPC aún no existe en el servidor
        }
    }, []);

    const isConnectedRef = useRef(isConnected);
    useEffect(() => {
        isConnectedRef.current = isConnected;
    }, [isConnected]);

    useEffect(() => {
        if (!supabaseCloud || !pairedDeviceId) {
            setLoading(false);
            return;
        }

        // StrictMode and pairing changes invalidate outstanding requests before
        // a new subscription starts. A disposed pull must not recreate a channel.
        lifecycleRef.current++;
        isSyncingRef.current = false;
        // Inicializar sincronización y enviar heartbeat inicial
        initMonitor(false);
        sendHeartbeat();

        // 1. Escuchar reconexión de red del navegador (online / offline)
        const handleOnline = () => {
            console.log('[useMonitorSync] Conexión de red restablecida. Sincronizando al instante...');
            setIsConnected(true);
            sendHeartbeat();
            triggerRefresh();
        };

        const handleOffline = () => {
            console.warn('[useMonitorSync] Red desconectada. Operando en modo offline...');
            setIsConnected(false);
        };

        // 2. Escuchar cuando el usuario regresa a la app (desbloqueo de pantalla o cambio de pestaña)
        const handleVisibilityChange = () => {
            const wasHidden = hiddenRef.current;
            hiddenRef.current = document.visibilityState === 'hidden';
            if (wasHidden && !hiddenRef.current && navigator.onLine) {
                if (pendingCloseSignalRef.current) {
                    const row = pendingCloseSignalRowRef.current;
                    pendingCloseSignalRef.current = false;
                    pendingCloseSignalRowRef.current = null;
                    triggerLiveCloseCatchup(row);
                } else {
                    initMonitor(true);
                }
                sendHeartbeat();
            } else if (document.visibilityState === 'visible' && navigator.onLine) {
                if (pendingCloseSignalRef.current) {
                    const row = pendingCloseSignalRowRef.current;
                    pendingCloseSignalRef.current = false;
                    pendingCloseSignalRowRef.current = null;
                    triggerLiveCloseCatchup(row);
                    return;
                }
                const now = Date.now();
                const lastSyncMs = lastSyncRef.current ? lastSyncRef.current.getTime() : 0;
                const isFresh = monitorSubscriptionRef.current && (now - lastSyncMs < 60000);
                if (!isFresh) {
                    initMonitor(true);
                }
            }
        };

        const handleSupervisorRecovery = () => {
            // Una confirmación necesita reobservar datos que no necesariamente
            // cambiaron de versión (p. ej. una tasa rechazada o un ajuste sin delta).
            // Se releen sin cursor todos menos las ventas (≈4 MB): sus cambios
            // reales suben versión y los trae el incremental. Antes esto forzaba
            // un pull completo por cada comando y era el mayor gasto de egress.
            recoveryRequestedRef.current++;
            initMonitorRef.current?.(true);
        };
        window.addEventListener('supervisor_sync_requested', handleSupervisorRecovery);
        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        document.addEventListener('visibilitychange', handleVisibilityChange);

        const checkCounterRef = { current: 0 };
        // Health-check de presencia cada 30s; el catch-up sano es independiente y cada 3 min.
        const reconnectTimer = setInterval(() => {
            if (!navigator.onLine) return;
            tickRef.current++;
            // E3: en segundo plano, 1 de cada 6 ticks.
            if (hiddenRef.current && tickRef.current % 6 !== 0) return;

            const isHealthy = isConnectedRef.current && monitorSubscriptionRef.current;
            checkCounterRef.current += 1;

            if (!isHealthy || checkCounterRef.current % 3 === 0) {
                checkPosPresence();
            }

            // En segundo plano solo se vigila presencia; el catch-up de datos
            // ocurre al volver a primer plano (handleVisibilityChange).
            if (hiddenRef.current) return;

            // SUBSCRIBED no garantiza entrega de filas (RLS o eventos perdidos).
            // El catch-up incremental corre cada 3 min con canal sano, o cada 30 s
            // cuando la conexión está caída; al volver online se recupera antes.
            const now = Date.now();
            const healthyPullDue = now - lastHealthyPullAtRef.current >= MONITOR_HEALTHY_PULL_INTERVAL_MS;
            const sinceLastPull = now - lastPullStartedAtRef.current;
            const unhealthyPullDue = sinceLastPull >= MONITOR_UNHEALTHY_PULL_INTERVAL_MS;
            const failures = consecutiveFailuresRef.current;
            let pullDue;
            let rateRetryOnly = false;
            if (failures > 0) {
                // Tras un fallo, esperar cada vez más en lugar de repetir cada tick.
                pullDue = sinceLastPull >= Math.min(MONITOR_RETRY_BASE_MS * 2 ** (failures - 1), MONITOR_RETRY_MAX_MS);
            } else if (isHealthy) {
                rateRetryOnly = !healthyPullDue
                    && rateRetryRef.current && sinceLastPull >= MONITOR_RATE_RETRY_INTERVAL_MS;
                pullDue = healthyPullDue || rateRetryOnly;
            } else {
                pullDue = unhealthyPullDue;
            }
            if (pullDue) {
                initMonitor(true, { rateRetry: rateRetryOnly });
            }
        }, 10000);

        // 4. Heartbeat de presencia hacia Supabase (cada 60s)
        const heartbeatTimer = setInterval(() => {
            if (hiddenRef.current) return;
            if (navigator.onLine) {
                sendHeartbeat();
            }
        }, 60000);

        return () => {
            lifecycleRef.current++;
            isSyncingRef.current = false;
            window.removeEventListener('supervisor_sync_requested', handleSupervisorRecovery);
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            if (reconnectTimer) clearInterval(reconnectTimer);
            if (heartbeatTimer) clearInterval(heartbeatTimer);
            if (oversizePullTimerRef.current) {
                clearTimeout(oversizePullTimerRef.current);
                oversizePullTimerRef.current = null;
            }
            if (signalCooldownTimerRef.current) {
                clearTimeout(signalCooldownTimerRef.current);
                signalCooldownTimerRef.current = null;
            }
            pendingCloseSignalRef.current = false;
            pendingCloseSignalRowRef.current = null;
            pendingLiveCloseToastRowRef.current = null;
            if (monitorSubscriptionRef.current) {
                supabaseCloud.removeChannel(monitorSubscriptionRef.current).catch(() => {});
                monitorSubscriptionRef.current = null;
            }
            if (closeSignalSubscriptionRef.current) {
                supabaseCloud.removeChannel(closeSignalSubscriptionRef.current).catch(() => {});
                closeSignalSubscriptionRef.current = null;
            }
        };
    }, [pairedDeviceId, initMonitor, sendHeartbeat, checkPosPresence, triggerLiveCloseCatchup]);

    return { isConnected, lastSync, loading, triggerRefresh, posLastSeen, isPosOnline, presenceError };
}
