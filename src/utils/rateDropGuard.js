import { supabaseCloud as supabase } from '../config/supabaseCloud';
import { round2, subR } from './dinero';

export const RATE_DROP_GUARD_STORAGE_KEY = 'dj_rate_drop_guard_v1';
export const RATE_DROP_ALERT_ACTION = 'rate_drop_alert';
export const RATE_DROP_DECISION_ACTION = 'rate_drop_decision';

// Umbrales definidos por negocio: cualquier bajada >= 0.50 Bs o >= 0.5%
export const MIN_DROP_ABS_BS = 0.5;
export const MIN_DROP_PCT = 0.005;

const MONITOR_ID_CACHE_PREFIX = 'dj_cached_monitor_id_';

function newAlertId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `rate_drop_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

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
            // ignore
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

export function getRateModeLabel(mode) {
    if (mode === 'euro') return 'Euro BCV';
    if (mode === 'usdt') return 'USDT';
    if (mode === 'manual') return 'Manual';
    return 'BCV';
}

export function loadRateDropGuardState() {
    try {
        const raw = localStorage.getItem(RATE_DROP_GUARD_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return null;
        return parsed;
    } catch {
        return null;
    }
}

export function saveRateDropGuardState(state) {
    try {
        if (!state) {
            localStorage.removeItem(RATE_DROP_GUARD_STORAGE_KEY);
        } else {
            localStorage.setItem(RATE_DROP_GUARD_STORAGE_KEY, JSON.stringify(state));
        }
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            window.dispatchEvent(new CustomEvent('app_storage_update', {
                detail: { key: RATE_DROP_GUARD_STORAGE_KEY, value: state },
            }));
        }
    } catch {
        // Storage unavailable
    }
    return state;
}

/**
 * Función pura que evalúa la tasa automática viva frente al piso protegido.
 *
 * Reglas:
 * - Solo aplica a modos automáticos ('bcv' | 'euro' | 'usdt'). En 'manual' no interfiere.
 * - Si la tasa sube o vuelve a alcanzar el piso protegido → retoma sincronización automática
 *   y actualiza floorRate = liveRate.
 * - Si la tasa baja >= 0.50 Bs o >= 0.5% → mantiene effectiveRate = floorRate y solicita
 *   decisión al Supervisor ('Bajar' o 'Mantener'), sin repetir alertas por la misma bajada.
 */
export function evaluateRateDropGuard(prevState, { rateMode, liveRate, now = new Date().toISOString() }) {
    const cleanLive = round2(Number(liveRate) || 0);

    if (!rateMode || rateMode === 'manual' || !(cleanLive > 0)) {
        return {
            effectiveRate: cleanLive,
            nextState: null,
            changed: Boolean(prevState),
            shouldNotify: false,
            resumedSync: false,
            isHolding: false,
        };
    }

    const sameMode = prevState && prevState.rateMode === rateMode;
    const prevFloor = sameMode ? round2(Number(prevState.floorRate) || 0) : 0;

    // Primera vez en este modo (o cambio deliberado de modo): arrancar sincronizado
    if (!(prevFloor > 0)) {
        const nextState = {
            rateMode,
            floorRate: cleanLive,
            liveRate: cleanLive,
            status: 'synced',
            decision: null,
            alertId: null,
            alertRowId: null,
            lastNotifiedLiveRate: null,
            updatedAt: now,
        };
        return {
            effectiveRate: cleanLive,
            nextState,
            changed: true,
            shouldNotify: false,
            resumedSync: false,
            isHolding: false,
        };
    }

    // La tasa subió o volvió a alcanzar el piso protegido → retomar sincronización automática
    if (cleanLive >= subR(prevFloor, 0.01)) {
        const wasHolding = prevState?.status === 'holding';
        const floorChanged = Math.abs(subR(cleanLive, prevFloor)) > 0.009;
        const liveChanged = Math.abs(subR(cleanLive, round2(Number(prevState?.liveRate) || 0))) > 0.009;
        const nextState = {
            rateMode,
            floorRate: cleanLive,
            liveRate: cleanLive,
            status: 'synced',
            decision: wasHolding ? 'auto_resumed' : prevState?.decision || null,
            alertId: null,
            alertRowId: null,
            lastNotifiedLiveRate: null,
            updatedAt: (wasHolding || floorChanged) ? now : (prevState?.updatedAt || now),
        };
        return {
            effectiveRate: cleanLive,
            nextState,
            changed: wasHolding || floorChanged || liveChanged,
            shouldNotify: false,
            resumedSync: wasHolding,
            isHolding: false,
        };
    }

    // La tasa bajó por debajo del piso
    const dropBs = round2(subR(prevFloor, cleanLive));
    const dropPct = prevFloor > 0 ? dropBs / prevFloor : 0;
    const meetsThreshold = dropBs >= MIN_DROP_ABS_BS || dropPct >= MIN_DROP_PCT;

    // Si estaba sincronizado y la bajada es menor al umbral (< 0.50 Bs y < 0.5%), acompañar normal
    if (!meetsThreshold && prevState?.status !== 'holding') {
        const nextState = {
            ...prevState,
            rateMode,
            floorRate: cleanLive,
            liveRate: cleanLive,
            status: 'synced',
            updatedAt: now,
        };
        return {
            effectiveRate: cleanLive,
            nextState,
            changed: Math.abs(subR(cleanLive, prevFloor)) > 0.009,
            shouldNotify: false,
            resumedSync: false,
            isHolding: false,
        };
    }

    // Bajada real (o ya estaba protegiendo el piso): mantener precios en prevFloor
    const alreadyHolding = prevState?.status === 'holding';
    const alreadyKept = alreadyHolding && prevState?.decision === 'kept';
    const lastNotified = round2(Number(prevState?.lastNotifiedLiveRate) || 0);
    const liveDroppedFurther = lastNotified > 0 && Math.abs(subR(lastNotified, cleanLive)) >= MIN_DROP_ABS_BS;

    // Notificar si es la primera vez que entra en holding, o si estando pendiente bajó aún más (>= 0.50 Bs)
    const shouldNotify = !alreadyKept && (!alreadyHolding || liveDroppedFurther);
    const alertId = shouldNotify ? newAlertId() : (prevState?.alertId || newAlertId());
    const liveChanged = Math.abs(subR(cleanLive, round2(Number(prevState?.liveRate) || 0))) > 0.009;

    const nextState = {
        rateMode,
        floorRate: prevFloor,
        liveRate: cleanLive,
        dropBs,
        dropPct: round2(dropPct * 100),
        status: 'holding',
        decision: alreadyKept ? 'kept' : 'pending',
        alertId,
        alertRowId: shouldNotify ? null : (prevState?.alertRowId || null),
        lastNotifiedLiveRate: shouldNotify ? cleanLive : (prevState?.lastNotifiedLiveRate || cleanLive),
        updatedAt: (shouldNotify || liveChanged) ? now : (prevState?.updatedAt || now),
    };

    return {
        effectiveRate: prevFloor,
        nextState,
        changed: !alreadyHolding || shouldNotify || liveChanged,
        shouldNotify,
        resumedSync: false,
        isHolding: true,
    };
}

/**
 * Aplica localmente la decisión del Supervisor o Admin ('lower' | 'keep').
 */
export function applyRateDropDecisionLocal({ decision, targetRate, decidedBy = 'Supervisor' }) {
    const current = loadRateDropGuardState();
    const now = new Date().toISOString();

    if (decision === 'lower') {
        const nextFloor = round2(Number(targetRate) || Number(current?.liveRate) || 0);
        if (!(nextFloor > 0)) return current;
        const nextState = {
            rateMode: current?.rateMode || 'bcv',
            floorRate: nextFloor,
            liveRate: nextFloor,
            dropBs: 0,
            dropPct: 0,
            status: 'synced',
            decision: 'lowered',
            decidedBy,
            alertId: null,
            alertRowId: null,
            lastNotifiedLiveRate: null,
            updatedAt: now,
        };
        return saveRateDropGuardState(nextState);
    }

    if (decision === 'keep' && current) {
        const nextState = {
            ...current,
            status: 'holding',
            decision: 'kept',
            decidedBy,
            updatedAt: now,
        };
        return saveRateDropGuardState(nextState);
    }

    return current;
}

export function buildRateDropPushMessage({ rateMode, floorRate, liveRate, dropBs }) {
    const label = getRateModeLabel(rateMode);
    const f = round2(Number(floorRate) || 0).toFixed(2);
    const l = round2(Number(liveRate) || 0).toFixed(2);
    const d = round2(Number(dropBs) || 0).toFixed(2);
    const msg = `📉 Tasa ${label} bajó de ${f} a ${l} Bs (-${d} Bs). Precios protegidos en ${f} Bs. Abre el Monitor para Bajar o Mantener.`;
    return msg.length > 160 ? `${msg.slice(0, 159)}…` : msg;
}

/**
 * Publica una alerta de bajada de tasa desde la caja hacia el Monitor Supervisor
 * (fila pending en supervisor_commands + notificación push en device_messages).
 */
export async function publishRateDropAlert({
    primaryDeviceId,
    alertId,
    rateMode,
    floorRate,
    liveRate,
    dropBs,
    dropPct,
    client = supabase,
}) {
    if (!primaryDeviceId || !client) return { ok: false, skipped: 'no_client' };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { ok: false, offline: true };
    }

    const monitorDeviceId = await resolvePairedMonitorId(primaryDeviceId, client);
    if (!monitorDeviceId) return { ok: false, skipped: 'no_monitor' };

    const payload = {
        action: RATE_DROP_ALERT_ACTION,
        alertId: alertId || newAlertId(),
        rateMode: rateMode || 'bcv',
        rateModeLabel: getRateModeLabel(rateMode),
        floorRate: round2(Number(floorRate) || 0),
        liveRate: round2(Number(liveRate) || 0),
        dropBs: round2(Number(dropBs) || 0),
        dropPct: round2(Number(dropPct) || 0),
        createdAt: new Date().toISOString(),
    };

    const insertAlert = (targetMonitorId) => client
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

    let { data, error } = await insertAlert(monitorDeviceId);
    if (error && isRlsPolicyError(error)) {
        clearCachedMonitorId(primaryDeviceId);
        const freshMonitorId = await resolvePairedMonitorId(primaryDeviceId, client, { bypassCache: true });
        if (freshMonitorId && freshMonitorId !== monitorDeviceId) {
            const retryRes = await insertAlert(freshMonitorId);
            data = retryRes.data;
            error = retryRes.error;
        }
    }

    if (error) {
        return { ok: false, error: error.message || 'insert_failed' };
    }

    // Disparar push en segundo plano (best-effort)
    client.from('device_messages').insert({
        id: payload.alertId,
        primary_device_id: primaryDeviceId,
        sender_device_id: primaryDeviceId,
        sender_role: 'pos',
        sender_name: '📉 Alerta Bajada de Tasa',
        message: buildRateDropPushMessage(payload),
    }).then(() => {}, () => {});

    return { ok: true, rowId: data?.id || null, alertId: payload.alertId };
}

/**
 * Cierra alertas pendientes de bajada de tasa (cuando el mercado vuelve a subir o ya se decidió).
 */
export async function closePendingRateDropAlerts({
    primaryDeviceId,
    reason = 'auto_resumed',
    client = supabase,
}) {
    if (!primaryDeviceId || !client) return { ok: false };
    try {
        const { error } = await client
            .from('supervisor_commands')
            .update({
                status: 'applied',
                applied_at: new Date().toISOString(),
                error_reason: reason,
            })
            .eq('primary_device_id', primaryDeviceId)
            .eq('command_type', 'inventory_update')
            .in('status', ['pending', 'failed'])
            .contains('payload', { action: RATE_DROP_ALERT_ACTION });
        return { ok: !error };
    } catch {
        return { ok: false };
    }
}

/**
 * Lee desde el Monitor las alertas de bajada de tasa pendientes de decisión.
 */
export async function fetchPendingRateDropAlerts({
    primaryDeviceId,
    client = supabase,
}) {
    if (!primaryDeviceId || !client) return [];
    try {
        let query = client
            .from('supervisor_commands')
            .select('id, status, payload, created_at')
            .eq('primary_device_id', primaryDeviceId)
            .eq('command_type', 'inventory_update')
            .in('status', ['pending', 'failed']);
        if (typeof query.in === 'function') {
            query = query.in('payload->>action', [RATE_DROP_ALERT_ACTION, RATE_DROP_DECISION_ACTION]);
        }
        const { data, error } = await query
            .order('created_at', { ascending: false })
            .limit(30);

        if (error || !Array.isArray(data)) return [];

        const decidedAlertIds = new Set();
        for (const row of data) {
            if (row?.payload?.action === RATE_DROP_DECISION_ACTION && row?.payload?.alertId) {
                decidedAlertIds.add(row.payload.alertId);
            }
        }

        const alerts = [];
        const seenModes = new Set();
        for (const row of data) {
            if (row?.payload?.action !== RATE_DROP_ALERT_ACTION) continue;
            const alertId = row.payload.alertId;
            if (!alertId || decidedAlertIds.has(alertId)) continue;
            const modeKey = row.payload.rateMode || 'bcv';
            if (seenModes.has(modeKey)) continue;
            seenModes.add(modeKey);
            alerts.push({
                rowId: row.id,
                createdAt: row.created_at,
                ...row.payload,
            });
        }
        return alerts;
    } catch {
        return [];
    }
}

/**
 * Envía desde el Monitor la decisión del Supervisor ('lower' | 'keep') hacia la caja.
 */
export async function submitRateDropDecision({
    primaryDeviceId,
    monitorDeviceId,
    alertId,
    alertRowId = null,
    decision,
    targetRate,
    floorRate,
    rateMode = 'bcv',
    decidedBy = 'Supervisor',
    client = supabase,
}) {
    if (!client || !primaryDeviceId || !monitorDeviceId || !alertId) {
        return { ok: false, error: 'Falta emparejamiento activo con la caja.' };
    }
    if (decision !== 'lower' && decision !== 'keep') {
        return { ok: false, error: 'Decisión inválida.' };
    }

    const payload = {
        action: RATE_DROP_DECISION_ACTION,
        alertId,
        decision,
        targetRate: round2(Number(targetRate) || 0),
        floorRate: round2(Number(floorRate) || 0),
        rateMode,
        decidedBy: String(decidedBy || 'Supervisor').trim(),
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
        return { ok: false, error: error.message || 'No se pudo enviar la decisión.' };
    }

    // Cerrar la fila de alerta original (best-effort)
    if (alertRowId) {
        client
            .from('supervisor_commands')
            .update({
                status: 'applied',
                applied_at: new Date().toISOString(),
                error_reason: `decided_${decision}`,
            })
            .eq('id', alertRowId)
            .in('status', ['pending', 'failed'])
            .then(() => {}, () => {});
    }

    return { ok: true, id: data?.id || null, payload };
}
