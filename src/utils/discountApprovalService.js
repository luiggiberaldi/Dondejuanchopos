import { supabaseCloud as supabase } from '../config/supabaseCloud';
import { round2 } from './dinero';

export const DISCOUNT_APPROVAL_REQUEST_ACTION = 'discount_approval_request';
export const DISCOUNT_APPROVAL_DECISION_ACTION = 'discount_approval_decision';
export const DISCOUNT_APPROVAL_TTL_MS = 5 * 60 * 1000; // 5 minutos

function newRequestId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

const MONITOR_ID_CACHE_PREFIX = 'dj_cached_monitor_id_';

function clearCachedMonitorId(primaryDeviceId) {
    if (!primaryDeviceId) return;
    try {
        localStorage.removeItem(`${MONITOR_ID_CACHE_PREFIX}${primaryDeviceId}`);
    } catch {
        // ignore storage errors
    }
}

function isRlsPolicyError(error) {
    if (!error) return false;
    return String(error.code || '') === '42501'
        || /row-level security/i.test(String(error.message || ''));
}

async function resolvePairedMonitorId(primaryDeviceId, client = supabase, { bypassCache = false } = {}) {
    if (!primaryDeviceId || !client) return null;
    const cacheKey = `${MONITOR_ID_CACHE_PREFIX}${primaryDeviceId}`;
    if (!bypassCache) {
        try {
            const cached = localStorage.getItem(cacheKey);
            if (cached) return cached;
        } catch {
            // ignore storage errors
        }
    }
    try {
        const { data, error } = await client
            .from('device_pairings')
            .select('monitor_device_id')
            .eq('primary_device_id', primaryDeviceId)
            .limit(1);
        if (error || !Array.isArray(data) || data.length === 0) return null;
        const monitorId = data[0]?.monitor_device_id || null;
        if (monitorId) {
            try { localStorage.setItem(cacheKey, monitorId); } catch { /* ignore */ }
        }
        return monitorId;
    } catch {
        return null;
    }
}

export function buildApprovalPushMessage(summary) {
    const discUsd = round2(Number(summary?.discountUsd || 0));
    const finalUsd = round2(Number(summary?.totalUsd || 0));
    const cashier = String(summary?.cashierName || 'Cajero').trim().slice(0, 16);
    const reason = String(summary?.reasonLabel || 'Sin motivo').trim();
    const items = Array.isArray(summary?.items) ? summary.items : [];
    const itemHint = items.length === 1
        ? ` · ${String(items[0].name || 'Art.').trim().slice(0, 18)}`
        : items.length > 1
            ? ` · ${items.length} arts.`
            : '';

    const prefix = `🔐 Aprobar desc -$${discUsd.toFixed(2)} · ${cashier}${itemHint} · `;
    const suffix = ` · Final $${finalUsd.toFixed(2)}`;
    const maxReason = Math.max(8, 160 - Array.from(prefix).length - Array.from(suffix).length);
    const clipped = Array.from(reason).length > maxReason
        ? `${Array.from(reason).slice(0, maxReason - 1).join('')}…`
        : reason;
    const full = `${prefix}${clipped}${suffix}`;
    const chars = Array.from(full);
    return chars.length > 160 ? `${chars.slice(0, 159).join('')}…` : full;
}

/**
 * Crea una solicitud de aprobación remota desde la caja (POS) al pulsar Cobrar.
 * Inserta en `supervisor_commands` (status='pending') + alerta push en `device_messages`.
 */
export async function createDiscountApprovalRequest({
    primaryDeviceId,
    approvalHash,
    cashierName = 'Cajero',
    subtotalUsd = 0,
    subtotalBs = 0,
    totalUsd = 0,
    totalBs = 0,
    discountUsd = 0,
    discountBs = 0,
    reasonLabel = '',
    note = '',
    items = [],
    client = supabase,
}) {
    if (!primaryDeviceId || !client) {
        return { ok: false, error: 'Caja sin vinculación en la nube. Usa PIN de Admin en caja.' };
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { ok: false, offline: true, error: 'Sin conexión a internet. Usa PIN de Admin en caja.' };
    }

    const monitorDeviceId = await resolvePairedMonitorId(primaryDeviceId, client);
    if (!monitorDeviceId) {
        return { ok: false, error: 'No hay un Monitor Supervisor vinculado. Usa PIN de Admin en caja.' };
    }

    const requestId = newRequestId();
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + DISCOUNT_APPROVAL_TTL_MS).toISOString();

    const payload = {
        action: DISCOUNT_APPROVAL_REQUEST_ACTION,
        requestId,
        approvalHash,
        cashierName: String(cashierName || 'Cajero').trim(),
        subtotalUsd: round2(subtotalUsd),
        subtotalBs: round2(subtotalBs),
        totalUsd: round2(totalUsd),
        totalBs: round2(totalBs),
        discountUsd: round2(discountUsd),
        discountBs: round2(discountBs),
        reasonLabel: String(reasonLabel || '').trim(),
        note: String(note || '').trim(),
        items: Array.isArray(items) ? items : [],
        createdAt,
        expiresAt,
    };

    // 1) Insertar solicitud en supervisor_commands primero (evita race condition con device_messages).
    // Si la caché local tenía un monitor_device_id viejo tras re-emparejar el QR, RLS devuelve
    // 42501 ("row-level security"): limpiamos caché, releemos device_pairings y reintentamos 1 vez.
    const insertRequest = (targetMonitorId) => client
        .from('supervisor_commands')
        .insert({
            primary_device_id: primaryDeviceId,
            monitor_device_id: targetMonitorId,
            command_type: 'inventory_update',
            status: 'pending',
            payload,
        })
        .select('id, created_at')
        .single();

    let { data, error } = await insertRequest(monitorDeviceId);

    if (error && isRlsPolicyError(error)) {
        clearCachedMonitorId(primaryDeviceId);
        const freshMonitorId = await resolvePairedMonitorId(primaryDeviceId, client, { bypassCache: true });
        if (freshMonitorId && freshMonitorId !== monitorDeviceId) {
            const retryRes = await insertRequest(freshMonitorId);
            data = retryRes.data;
            error = retryRes.error;
        }
    }

    if (error) {
        if (isRlsPolicyError(error)) {
            return {
                ok: false,
                error: 'La vinculación con el celular del Supervisor cambió o expiró. Revincula el QR en Ajustes o aprueba con PIN de Admin abajo.',
            };
        }
        return { ok: false, error: error.message || 'No se pudo enviar la solicitud.' };
    }

    // 2) Disparar Web Push en segundo plano (sin bloquear respuesta del POS)
    client.from('device_messages').insert({
        id: requestId,
        primary_device_id: primaryDeviceId,
        sender_device_id: primaryDeviceId,
        sender_role: 'pos',
        sender_name: '🔐 Aprobación Descuento',
        message: buildApprovalPushMessage(payload),
    }).then(() => {}, () => {});

    return {
        ok: true,
        requestId,
        rowId: data?.id || null,
        expiresAt,
        payload,
    };
}

/**
 * Cancela o cierra una solicitud desde el POS (cuando el cajero cancela o aprueba con PIN local).
 */
export async function closeDiscountApprovalRequest({
    rowId = null,
    requestId = null,
    reason = 'cancelled_by_cashier',
    client = supabase,
}) {
    if (!client || (!rowId && !requestId)) return { ok: false };
    try {
        let query = client
            .from('supervisor_commands')
            .update({
                status: 'applied',
                applied_at: new Date().toISOString(),
                error_reason: reason || null,
            })
            .in('status', ['pending', 'failed']);
        if (rowId) {
            query = query.eq('id', rowId);
        } else {
            query = query.contains('payload', { action: DISCOUNT_APPROVAL_REQUEST_ACTION, requestId });
        }
        const { error } = await query;
        return { ok: !error, error: error?.message || null };
    } catch (err) {
        return { ok: false, error: err?.message || 'close_failed' };
    }
}

/**
 * Marca la fila de decisión y la de solicitud como 'applied' en Supabase tras recibir respuesta en el POS.
 */
export async function acknowledgeApprovalRows({
    requestRowId = null,
    decisionRowId = null,
    client = supabase,
}) {
    if (!client) return;
    const ids = [requestRowId, decisionRowId].filter(Boolean);
    if (ids.length === 0) return;
    try {
        await client
            .from('supervisor_commands')
            .update({ status: 'applied', applied_at: new Date().toISOString() })
            .in('id', ids)
            .in('status', ['pending', 'failed']);
    } catch {
        // Best-effort
    }
}

/**
 * Consulta desde el POS si ya llegó una decisión del Supervisor para `requestId`.
 */
export async function pollDiscountApprovalDecision({
    primaryDeviceId,
    requestId,
    client = supabase,
}) {
    if (!client || !primaryDeviceId || !requestId) return null;
    try {
        const { data, error } = await client
            .from('supervisor_commands')
            .select('id, status, payload, created_at')
            .eq('primary_device_id', primaryDeviceId)
            .eq('command_type', 'inventory_update')
            .contains('payload', { action: DISCOUNT_APPROVAL_DECISION_ACTION, requestId })
            .order('created_at', { ascending: false })
            .limit(1);

        if (error || !Array.isArray(data) || data.length === 0) return null;
        return {
            rowId: data[0].id,
            ...data[0].payload,
        };
    } catch {
        return null;
    }
}

/**
 * Obtiene desde el Monitor todas las solicitudes de aprobación activas (pendientes
 * y que todavía no tengan una decisión enviada).
 * Inmune a desfase de reloj entre navegador cliente y servidor Supabase:
 * NO filtra `created_at` con reloj local y solo aplica `expiresAt` cuando el reloj
 * local coincide con `created_at` del servidor (±10 min).
 */
export async function fetchPendingDiscountApprovals({
    primaryDeviceId,
    client = supabase,
}) {
    if (!client || !primaryDeviceId) return [];
    try {
        let query = client
            .from('supervisor_commands')
            .select('id, status, payload, created_at')
            .eq('primary_device_id', primaryDeviceId)
            .eq('command_type', 'inventory_update')
            .in('status', ['pending', 'failed']);
        if (typeof query.in === 'function') {
            query = query.in('payload->>action', [DISCOUNT_APPROVAL_REQUEST_ACTION, DISCOUNT_APPROVAL_DECISION_ACTION]);
        }
        const { data, error } = await query
            .order('created_at', { ascending: false })
            .limit(30);

        if (error || !Array.isArray(data)) return [];

        const decidedRequestIds = new Set();
        for (const row of data) {
            if (row?.payload?.action === DISCOUNT_APPROVAL_DECISION_ACTION && row?.payload?.requestId) {
                decidedRequestIds.add(row.payload.requestId);
            }
        }

        const pending = [];
        const seenHashes = new Set();
        for (const row of data) {
            // No desaparecer si otra pestaña vieja marcó 'failed'; solo desaparece al ser 'applied' o tener decisión
            if (row?.status !== 'pending' && row?.status !== 'failed') continue;
            if (row?.payload?.action !== DISCOUNT_APPROVAL_REQUEST_ACTION) continue;
            const reqId = row.payload.requestId;
            if (!reqId || decidedRequestIds.has(reqId)) continue;

            // Deduplicar por approvalHash (conserva la solicitud más reciente)
            const hashKey = row.payload.approvalHash || reqId;
            if (seenHashes.has(hashKey)) continue;
            seenHashes.add(hashKey);

            pending.push({
                rowId: row.id,
                createdAt: row.created_at,
                ...row.payload,
            });
        }
        return pending;
    } catch {
        return [];
    }
}

/**
 * Envía desde el Monitor la decisión del Supervisor ('approved' | 'rejected').
 * Usa INSERT status='pending' (camino RLS 100% verificado para el Monitor).
 */
export async function submitDiscountApprovalDecision({
    primaryDeviceId,
    monitorDeviceId,
    requestId,
    approvalHash,
    decision,
    decidedBy = 'Supervisor',
    rejectReason = '',
    client = supabase,
}) {
    if (!client || !primaryDeviceId || !monitorDeviceId || !requestId) {
        return { ok: false, error: 'Falta emparejamiento activo con la caja.' };
    }
    if (decision !== 'approved' && decision !== 'rejected') {
        return { ok: false, error: 'Decisión inválida.' };
    }

    const payload = {
        action: DISCOUNT_APPROVAL_DECISION_ACTION,
        requestId,
        approvalHash: approvalHash || null,
        decision,
        decidedBy: String(decidedBy || 'Supervisor').trim(),
        rejectReason: String(rejectReason || '').trim(),
        decidedAt: new Date().toISOString(),
    };

    const { data, error } = await client
        .from('supervisor_commands')
        .insert({
            primary_device_id: primaryDeviceId,
            monitor_device_id: monitorDeviceId,
            command_type: 'inventory_update',
            status: 'pending',
            payload,
        })
        .select('id')
        .single();

    if (error) {
        return { ok: false, error: error.message || 'No se pudo enviar la respuesta.' };
    }
    return { ok: true, id: data?.id || null, payload };
}

/**
 * Obtiene el historial liviano de solicitudes y decisiones recientes (aprobadas,
 * rechazadas y pendientes) para la pestaña Caja → Descuentos sin bajar ventas completas.
 */
export async function fetchRecentDiscountApprovals({
    primaryDeviceId,
    limit = 40,
    client = supabase,
}) {
    if (!client || !primaryDeviceId) return [];
    try {
        let query = client
            .from('supervisor_commands')
            .select('id, status, payload, created_at, applied_at, error_reason')
            .eq('primary_device_id', primaryDeviceId)
            .eq('command_type', 'inventory_update');
        if (typeof query.in === 'function') {
            query = query.in('payload->>action', [DISCOUNT_APPROVAL_REQUEST_ACTION, DISCOUNT_APPROVAL_DECISION_ACTION]);
        }
        const { data, error } = await query
            .order('created_at', { ascending: false })
            .limit(limit);

        if (error || !Array.isArray(data)) return [];

        const decisionsByReq = new Map();
        for (const row of data) {
            if (row?.payload?.action === DISCOUNT_APPROVAL_DECISION_ACTION && row?.payload?.requestId) {
                if (!decisionsByReq.has(row.payload.requestId)) {
                    decisionsByReq.set(row.payload.requestId, {
                        decision: row.payload.decision,
                        decidedBy: row.payload.decidedBy || 'Supervisor',
                        rejectReason: row.payload.rejectReason || '',
                        decidedAt: row.payload.decidedAt || row.created_at,
                        serverCreatedAt: row.created_at,
                    });
                }
            }
        }

        const results = [];
        const seenReqIds = new Set();
        for (const row of data) {
            if (row?.payload?.action !== DISCOUNT_APPROVAL_REQUEST_ACTION) continue;
            const reqId = row.payload.requestId;
            if (!reqId || seenReqIds.has(reqId)) continue;
            seenReqIds.add(reqId);

            const dec = decisionsByReq.get(reqId);
            const wasCancelledByCashier =
                row.error_reason === 'cancelled_by_cashier' ||
                row.error_reason === 'expired_in_pos' ||
                (row.status === 'applied' && row.applied_at && dec?.serverCreatedAt && new Date(row.applied_at).getTime() < new Date(dec.serverCreatedAt).getTime());

            let decisionStatus = 'pending';
            if (wasCancelledByCashier) decisionStatus = 'cancelled';
            else if (row.error_reason === 'pin_approved_local') decisionStatus = 'approved';
            else if (dec?.decision === 'approved') decisionStatus = 'approved';
            else if (dec?.decision === 'rejected') decisionStatus = 'rejected';
            else if (row.status === 'applied') decisionStatus = 'cancelled';

            results.push({
                rowId: row.id,
                createdAt: row.created_at,
                decisionStatus,
                decidedBy: dec?.decidedBy || (row.error_reason === 'pin_approved_local' ? 'PIN Admin en caja' : null),
                rejectReason: dec?.rejectReason || '',
                decidedAt: dec?.decidedAt || row.applied_at || null,
                serverDecidedAt: dec?.serverCreatedAt || row.applied_at || row.created_at,
                ...row.payload,
            });
        }
        return results;
    } catch {
        return [];
    }
}
