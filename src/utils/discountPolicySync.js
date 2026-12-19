import { supabaseCloud as supabase } from '../config/supabaseCloud';
import {
    DEFAULT_DISCOUNT_POLICY,
    normalizeDiscountPolicy,
    saveDiscountPolicyLocal,
} from './discountPolicy';

export const DISCOUNT_POLICY_UPDATE_ACTION = 'update_discount_policy';
export const DISCOUNT_POLICY_SYNC_ACTION = 'discount_policy_sync';

async function resolvePairedMonitorId(primaryDeviceId, client = supabase) {
    if (!primaryDeviceId || !client) return null;
    const cacheKey = `dj_cached_monitor_id_${primaryDeviceId}`;
    try {
        const cached = localStorage.getItem(cacheKey);
        if (cached) return cached;
    } catch {
        // ignore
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

/**
 * Publica la política editada desde la PC (perfil ADMIN) a `supervisor_commands`
 * siguiendo el patrón RLS (INSERT pending + self-confirm applied con applied_at).
 */
export async function publishDiscountPolicyFromPc({
    primaryDeviceId,
    policy,
    updatedBy = 'ADMIN (PC)',
    client = supabase,
}) {
    const normalized = normalizeDiscountPolicy({
        ...policy,
        updatedAt: new Date().toISOString(),
        updatedBy,
    });
    saveDiscountPolicyLocal(normalized);

    if (!primaryDeviceId || !client) {
        return { ok: true, synced: false, policy: normalized, reason: 'local_only' };
    }

    const monitorDeviceId = await resolvePairedMonitorId(primaryDeviceId, client);
    if (!monitorDeviceId) {
        return { ok: true, synced: false, policy: normalized, reason: 'no_paired_monitor' };
    }

    const syncKey = `disc-policy-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const payload = {
        action: DISCOUNT_POLICY_SYNC_ACTION,
        syncKey,
        policy: normalized,
        updatedBy,
        updatedAt: normalized.updatedAt,
    };

    const { error: insertError } = await client.from('supervisor_commands').insert({
        primary_device_id: primaryDeviceId,
        monitor_device_id: monitorDeviceId,
        command_type: 'inventory_update',
        status: 'pending',
        payload,
    });
    if (insertError) {
        return { ok: false, synced: false, policy: normalized, error: insertError.message };
    }

    const { error: confirmError } = await client
        .from('supervisor_commands')
        .update({ status: 'applied', applied_at: new Date().toISOString() })
        .contains('payload', { syncKey })
        .eq('status', 'pending');

    if (confirmError) {
        return { ok: true, synced: false, policy: normalized, error: confirmError.message };
    }

    return { ok: true, synced: true, policy: normalized };
}

/**
 * Encola desde el Monitor Supervisor un comando `update_discount_policy` para
 * que la caja primaria lo aplique en su almacenamiento local.
 */
export async function enqueueDiscountPolicyFromMonitor({
    primaryDeviceId,
    monitorDeviceId,
    policy,
    updatedBy = 'SUPERVISOR (Monitor)',
    client = supabase,
}) {
    const normalized = normalizeDiscountPolicy({
        ...policy,
        updatedAt: new Date().toISOString(),
        updatedBy,
    });

    if (!primaryDeviceId || !monitorDeviceId || !client) {
        return { ok: false, error: 'Falta emparejamiento activo con la caja.' };
    }

    const { data, error } = await client
        .from('supervisor_commands')
        .insert({
            primary_device_id: primaryDeviceId,
            monitor_device_id: monitorDeviceId,
            command_type: 'inventory_update',
            status: 'pending',
            payload: {
                action: DISCOUNT_POLICY_UPDATE_ACTION,
                policy: normalized,
                updatedBy,
                updatedAt: normalized.updatedAt,
            },
        })
        .select('id, status, created_at')
        .single();

    if (error) {
        return { ok: false, error: error.message };
    }

    return { ok: true, command: data, policy: normalized };
}

/**
 * Lee la política de descuentos más reciente sincronizada en la nube para un dispositivo.
 * Considera tanto cambios publicados desde PC (`discount_policy_sync`) como comandos
 * del Monitor (`update_discount_policy`), priorizando el más reciente por `created_at`.
 */
export async function fetchLatestDiscountPolicy(primaryDeviceId, client = supabase) {
    if (!primaryDeviceId || !client) {
        return { policy: { ...DEFAULT_DISCOUNT_POLICY }, pending: false, source: 'default' };
    }

    try {
        let query = client
            .from('supervisor_commands')
            .select('id, status, payload, created_at, applied_at')
            .eq('primary_device_id', primaryDeviceId)
            .eq('command_type', 'inventory_update')
            .in('status', ['pending', 'applied']);
        if (typeof query.in === 'function') {
            query = query.in('payload->>action', [DISCOUNT_POLICY_UPDATE_ACTION, DISCOUNT_POLICY_SYNC_ACTION]);
        }
        const { data, error } = await query
            .order('created_at', { ascending: false })
            .limit(80);

        if (error || !Array.isArray(data)) {
            return { policy: { ...DEFAULT_DISCOUNT_POLICY }, pending: false, source: 'default' };
        }

        const latest = data.find(row => {
            const act = row?.payload?.action;
            return (act === DISCOUNT_POLICY_UPDATE_ACTION || act === DISCOUNT_POLICY_SYNC_ACTION)
                && row?.payload?.policy;
        });

        if (!latest) {
            return { policy: { ...DEFAULT_DISCOUNT_POLICY }, pending: false, source: 'default' };
        }

        return {
            policy: normalizeDiscountPolicy(latest.payload.policy),
            pending: latest.status === 'pending',
            commandId: latest.id,
            source: latest.payload.action,
        };
    } catch {
        return { policy: { ...DEFAULT_DISCOUNT_POLICY }, pending: false, source: 'default' };
    }
}
