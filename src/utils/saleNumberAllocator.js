/**
 * saleNumberAllocator.js — FASE 3B del plan maestro.
 *
 * Termina con el "tobogán" de saleNumber duplicados: el número de venta se
 * asigna desde la NUBE al facturar, no con max(local)+1 (que colisionaba
 * siempre que el historial local se truncaba — incidentes 08-09, 11-09, 12-09;
 * docenas de duplicados renumerados quirúrgicamente el 12-09).
 *
 * Diseño (dos capas, SIN DDL nuevo):
 *
 *  1. LÍNEA BASE — el Doc 60 canónico (bodega_sales_v1) ya está en la lista
 *     blanca de read_paired_audit_documents: candidato = max(saleNumber)+1.
 *     No requiere contador inicial: el bootstrap ES el estado de la nube.
 *     La lectura consume la caché TTL (15s) de fetchCloudSalesReference, NO
 *     una descarga fresca por venta: un cache tibio solo produce un candidato
 *     BAJO, y ese caso lo corrigen la guardia monótona (max con localMax), la
 *     relectura de reclamos de 24h y la compactación de la capa 2.
 *
 *  2. RECLAMO ATÓMICO — el candidato se reclama insertando una fila en
 *     supervisor_commands: {action:'sale_number_claim', candidate, instanceId}.
 *     Los INSERT de Postgres serializan; el reclamo es la unidad de carrera.
 *     Tras insertar, el reclamador lee TODOS los reclamos recientes y corre una
 *     COMPACTACIÓN SECUENCIAL determinista (ver resolveClaims): el reclamador
 *     con el candidato más bajo gana su número; los colisionados se corren
 *     hacia arriba de forma predecible para todos los que vean el mismo estado.
 *     Las filas de reclamo NO se borran (son el estado de coordinación; se
 *     filtran por edad y el Monitor puede ocultarlas).
 *
 *  3. FALLBACK OFFLINE — sin nube (timeout 4s o error): max(local)+1 marcado
 *     PROVISIONAL (saleNumberProvisional) con guardia monótona: nunca devolver
 *     un número ≤ max local conocido. El push de FASE 1 (unión) y la regla
 *     "la nube gana empates" absorben estos pocos provisionales; el renumber
 *     idempotente limpia cualquier colisión residual.
 *
 * Realidad operativa: un solo cajero factura; las carreras reales son ~cero.
 * La compactación existe para que NI SIQUIERA esas ráfagas generen duplicados.
 */

import { supabaseCloud } from '../config/supabaseCloud';
import { fetchCloudSalesReference, resolveMonitorDeviceId } from './salesPushMerge';

const CLAIM_ACTION = 'sale_number_claim';
const CLAIM_MAX_AGE_MS = 24 * 60 * 60 * 1000; // los reclamos coordinan por 24h
// Presupuesto TOTAL (no por paso) para toda la asignación cloud.
// Antes se aplicaban 4000ms a cada una de las 4-5 llamadas secuenciales (hasta 20s
// congelado en "Procesando..." cuando el WiFi/datos parpadeaba). Con un deadline
// compartido de 2.5s, el camino sano (~1-1.4s) pasa normal y una red lenta cae
// rápido al número local provisional sin trancar la fila de caja.
const ALLOC_TIMEOUT_MS = 2500;
const NETWORK_COOLDOWN_MS = 45_000;
let _networkCooldownUntil = 0;

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', () => {
        _networkCooldownUntil = 0;
    });
}

export function resetSaleNumberAllocatorStateForTests() {
    _networkCooldownUntil = 0;
}

function isNetworkFailureMessage(msg) {
    return /alloc-timeout|failed to fetch|networkerror|network request failed|load failed|err_internet_disconnected/i.test(String(msg || ''));
}
const DIRECT_FALLBACK_CODES = [
    'POS_SYNC_DEVICE_NOT_REGISTERED',
    'POS_SALE_NUMBER_LOCAL_MAX_OUT_OF_RANGE',
    'POS_SALE_NUMBER_RATE_LIMIT',
];
// FASE 2: la caché de monitor ya NO se duplica aquí. Se consume la única
// implementación (salesPushMerge.resolveMonitorDeviceId), que cachea bajo la
// clave CON sufijo `dj_cloud_merge_monitor_id_${deviceId}`. La copia local
// cacheaba SIN sufijo: al re-emparejar, este módulo seguía llamando con el
// monitor viejo y la numeración caía en provisional.

/** Máximo saleNumber de un array de registros (0 si no hay).
 *  Cuenta CUALQUIER registro con saleNumber numérico (VENTA, COBRO_DEUDA,
 *  VENTA_FIADA, ...): los abonos también consumen numeración y vivir ciego a
 *  ellos reprodujera el bug de duplicados que esta fase elimina. */
export function maxSaleNumberOf(sales) {
    let max = 0;
    for (const s of sales || []) {
        const n = Number(s?.saleNumber);
        if (Number.isFinite(n) && n > max) max = n;
    }
    return max;
}

/**
 * Compacción secuencial determinista de reclamos.
 * Orden: candidate asc, luego createdAt asc, luego claimKey asc (desempate total).
 * Camina asignando: si candidate >= cursor → recibe candidate (cursor = candidate+1);
 * si candidate < cursor (colisión) → recibe cursor (cursor+1).
 * Devuelve un Map claimKey → número asignado.
 *
 * @param {Array<{claimKey:string, candidate:number, createdAt:string}>} claims
 * @returns {Map<string,number>}
 */
export function resolveClaims(claims) {
    const assigned = new Map();
    const sorted = [...(claims || [])].sort((a, b) =>
        (a.candidate - b.candidate)
        || String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
        || String(a.claimKey || '').localeCompare(String(b.claimKey || '')),
    );
    let cursor = sorted.length ? Math.max(1, sorted[0].candidate) : 1;
    for (const c of sorted) {
        const cand = Number(c.candidate);
        let num;
        if (Number.isFinite(cand) && cand >= cursor) {
            num = cand;
            cursor = cand + 1;
        } else {
            num = cursor;
            cursor += 1;
        }
        assigned.set(c.claimKey, num);
    }
    return assigned;
}

/** Marca una venta como numeración provisional (fallback offline). */
export function withProvisionalMark(sale, note) {
    return {
        ...sale,
        saleNumberProvisional: true,
        saleNumberNote: String(note || '').slice(0, 200),
    };
}

function withTimeout(promise, ms) {
    if (ms <= 0) return Promise.reject(new Error('alloc-timeout'));
    let timer = null;
    return Promise.race([
        Promise.resolve(promise),
        new Promise((_, rej) => {
            timer = setTimeout(() => rej(new Error('alloc-timeout')), ms);
        }),
    ]).finally(() => {
        if (timer !== null) clearTimeout(timer);
    });
}

function getInstanceIdSafe() {
    try {
        return localStorage.getItem('dj_instance_id') || 'sin-fingerprint';
    } catch {
        return 'sin-fingerprint';
    }
}

/** UUID por llamada (fallback determinista si crypto no está disponible). */
function newCallUuid() {
    try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return crypto.randomUUID();
        }
    } catch { /* cae al fallback */ }
    return `u${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Asigna el próximo saleNumber desde la nube.
 *
 * @param {string} deviceId - device_id del dispositivo (dueño del Doc 60).
 * @param {object} [opts]
 * @param {Array}  [opts.localSales] - bodega_sales_v1 local (para fallback).
 * @param {object} [opts.client]     - cliente Supabase inyectable (tests).
 * @param {string} [opts.now]        - timestamp inyectable (tests).
 * @returns {Promise<{saleNumber:number, provisional:boolean, source:'cloud'|'fallback', note?:string}>}
 */
export async function allocateSaleNumber(deviceId, { localSales = null, client = supabaseCloud, now = new Date().toISOString(), timeoutMs = ALLOC_TIMEOUT_MS } = {}) {
    const localMax = maxSaleNumberOf(localSales);
    const deadline = Date.now() + (Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : ALLOC_TIMEOUT_MS);
    const withBudget = (promise) => withTimeout(promise, deadline - Date.now());
    const usesDefaultClient = client === supabaseCloud;
    try {
        if (!client || !deviceId) throw new Error('alloc-sin-cliente');
        if (usesDefaultClient) {
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                throw new Error('alloc-offline');
            }
            if (_networkCooldownUntil > Date.now()) {
                throw new Error('alloc-network-cooldown');
            }
        }

        // ── Vía rápida v1.2.5: 1 solo RPC atómico con lock + compactación en servidor ──
        if (typeof client.rpc === 'function') {
            // Un timeout aquí lanza 'alloc-timeout' → catch externo → provisional directo.
            const atomicRes = await withBudget(client.rpc('allocate_sale_number', {
                p_device_id: deviceId,
                p_local_max: localMax,
                p_instance_id: getInstanceIdSafe(),
            }));
            const err = atomicRes?.error;
            if (!err) {
                const assigned = Number(atomicRes?.data?.sale_number);
                if (atomicRes?.data?.success === true && Number.isFinite(assigned) && assigned > localMax) {
                    return { saleNumber: assigned, provisional: false, source: 'cloud' };
                }
                throw new Error('alloc-atomic-respuesta-invalida');
            }
            const msg = String(err.message || '');
            if (DIRECT_FALLBACK_CODES.some((c) => msg.includes(c))) {
                throw new Error('alloc-atomic: ' + msg.slice(0, 100));
            }
            // PGRST202 (RPC no desplegado) u otro error no clasificado → continúa con
            // Capa 1 + Capa 2 existentes (sin cambios), usando el presupuesto restante.
        }

        // ── Capa 1: línea base liviana vía get_sales_max_number (~119 bytes) ──
        // Evita descargar 5+ MB de Doc 60 en cada venta (~1 GB/día de egress).
        // Si el RPC no existe o no devuelve datos válidos, cae limpiamente a
        // fetchCloudSalesReference (TTL 15s). Si falla por timeout de red, aborta
        // directo a fallback local en lugar de esperar otro timeout descargando Doc 60.
        let cloudMax = null;
        if (typeof client.rpc === 'function') {
            try {
                const maxRes = await withBudget(
                    client.rpc('get_sales_max_number', { p_device_id: deviceId }),
                );
                if (
                    !maxRes?.error
                    && maxRes?.data?.success === true
                    && Number(maxRes?.data?.total_records) > 0
                    && Number.isFinite(Number(maxRes?.data?.max_sale_number))
                ) {
                    cloudMax = Number(maxRes.data.max_sale_number);
                }
            } catch (rpcErr) {
                if (rpcErr?.message === 'alloc-timeout' || deadline - Date.now() <= 0) {
                    throw rpcErr;
                }
                // Fallback transparente a fetchCloudSalesReference (solo si el RPC no está disponible)
            }
        }

        if (cloudMax === null) {
            const cloudRef = await withBudget(
                fetchCloudSalesReference(deviceId, client),
            );
            if (!Array.isArray(cloudRef) || cloudRef.length === 0) throw new Error('alloc-sin-referencia-cloud');
            cloudMax = maxSaleNumberOf(cloudRef);
        }

        // Guardia monótona: nunca proponer por debajo de lo que ya existe localmente
        // (evita re-asignar un número local aún no empujado).
        const candidate = Math.max(cloudMax, localMax) + 1;

        // ── Capa 2: reclamo atómico ──
        const monitor = await withBudget(resolveMonitorDeviceId(deviceId, client));
        if (!monitor) throw new Error('alloc-sin-monitor');
        // claimKey ÚNICO por llamada: dos allocations en el mismo milisegondo (doble
        // submit, ráfaga) con la misma instancia NO deben colapsar en el Map de
        // compactación — la unicidad la aporta el UUID, no el timestamp.
        const claimKey = `${deviceId}:${now}:${newCallUuid()}`;
        const claimPayload = {
            action: CLAIM_ACTION,
            candidate,
            claimKey,
            instanceId: getInstanceIdSafe(),
            requestedAt: now,
        };
        const ins = await withBudget(
            client.from('supervisor_commands').insert({
                primary_device_id: deviceId,
                monitor_device_id: monitor,
                command_type: 'inventory_update',
                // RLS (supervisor_commands_monitor_insert) exige status='pending' en
                // el INSERT; el emisor SE CONFIRMA con un UPDATE a 'applied' justo
                // después (la política de UPDATE del par lo permite). Nadie procesa
                // esta fila como comando: es solo estado de coordinación legible por
                // todas las instancias del par.
                status: 'pending',
                payload: claimPayload,
            }),
        );
        if (ins.error) throw new Error('alloc-claim-falló: ' + ins.error.message);
        const sel1 = await withBudget(
            client.from('supervisor_commands')
                // FIX «31/12/1969» (CASO-SYNC 23-10-2026): sellar applied_at en la
                // autoconfirmación del reclamo. Antes quedaba NULL y el historial del
                // monitor renderizaba new Date(null) → epoch → 31/12/1969.
                .update({ status: 'applied', applied_at: new Date().toISOString() })
                .contains('payload', { claimKey })
                .eq('status', 'pending'),
        );
        if (sel1.error) throw new Error('alloc-confirm-falló: ' + sel1.error.message);

        // Releer reclamos recientes y correr la compactación determinista.
        // AGNÓSTICO de status: cuenta 'pending' (aún no confirmados) Y 'applied',
        // así el número ya se coordina aunque la confirmación de otro emisor tarde.
        // (Robusto: un `now` inválido no debe tumbar la vía cloud — se usa el reloj local.)
        const nowMs = new Date(now).getTime();
        const baseMs = Number.isFinite(nowMs) ? nowMs : Date.now();
        const cutoff = new Date(baseMs - CLAIM_MAX_AGE_MS).toISOString();
        const sel = await withBudget(
            client.from('supervisor_commands')
                .select('payload,created_at')
                .eq('primary_device_id', deviceId)
                .eq('command_type', 'inventory_update')
                .in('status', ['pending', 'applied'])
                .contains('payload', { action: CLAIM_ACTION })
                .gte('created_at', cutoff)
                .order('created_at', { ascending: false })
                .limit(200),
        );
        if (sel.error) throw new Error('alloc-relectura-falló: ' + sel.error.message);

        const claims = (sel.data || [])
            .map((r) => r.payload)
            .filter((p) => p && p.claimKey && Number.isFinite(Number(p.candidate)))
            .map((p) => ({ claimKey: p.claimKey, candidate: Number(p.candidate), createdAt: p.requestedAt || '' }));
        const assigned = resolveClaims(claims);
        const myNumber = assigned.get(claimKey);
        if (!Number.isFinite(myNumber)) throw new Error('alloc-sin-asignación');

        if (usesDefaultClient) _networkCooldownUntil = 0;
        return { saleNumber: myNumber, provisional: false, source: 'cloud' };
    } catch (err) {
        if (usesDefaultClient && isNetworkFailureMessage(err?.message || err)) {
            _networkCooldownUntil = Date.now() + NETWORK_COOLDOWN_MS;
        }
        // ── Capa 3: fallback offline con guardia monótona ──
        const fallback = localMax + 1;
        return {
            saleNumber: fallback,
            provisional: true,
            source: 'fallback',
            note: `sin nube al facturar (${String(err?.message || err).slice(0, 120)}); numeración provisional — conciliar en el push`,
        };
    }
}
