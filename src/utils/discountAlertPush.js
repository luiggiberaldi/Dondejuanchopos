import { supabaseCloud } from '../config/supabaseCloud';
import { buildDiscountAlertMessage, loadDiscountPolicy } from './discountPolicy';

export const PENDING_DISCOUNT_ALERTS_KEY = 'dj_pending_discount_alerts_v1';
const MAX_PENDING_ALERTS = 50;

function readPendingAlerts() {
    try {
        const raw = localStorage.getItem(PENDING_DISCOUNT_ALERTS_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function writePendingAlerts(list) {
    try {
        localStorage.setItem(
            PENDING_DISCOUNT_ALERTS_KEY,
            JSON.stringify((list || []).slice(-MAX_PENDING_ALERTS))
        );
    } catch {
        // Ignore storage quota errors
    }
}

function newAlertId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `00000000-0000-4000-8000-${String(Date.now()).padStart(12, '0').slice(-12)}`;
}

function getPrimaryDeviceId() {
    try {
        return localStorage.getItem('dj_device_id') || '';
    } catch {
        return '';
    }
}

async function sendSingleAlertRow(row, client = supabaseCloud) {
    if (!client || !row?.primary_device_id || !row?.sender_device_id || !row?.message) {
        return { ok: false, retryable: false, error: 'missing_fields' };
    }
    try {
        const { error } = await client.from('device_messages').insert({
            id: row.id,
            primary_device_id: row.primary_device_id,
            sender_device_id: row.sender_device_id,
            sender_role: 'pos',
            sender_name: '🏷️ Alerta Descuento',
            message: row.message,
        });
        if (!error) return { ok: true };
        // Código 23505 = ya insertado antes (idempotente)
        if (error.code === '23505') return { ok: true, duplicate: true };
        // Errores RLS/permisos (no vinculado) no se reintentan infinitamente
        if (error.code === '42501' || error.status === 401 || error.status === 403) {
            return { ok: false, retryable: false, error: error.message };
        }
        return { ok: false, retryable: true, error: error.message };
    } catch (err) {
        return { ok: false, retryable: true, error: err?.message || 'network_error' };
    }
}

/**
 * Envía alerta push inmediata al Supervisor cuando se factura una venta con descuento.
 * Si no hay internet o falla el envío, la encola en localStorage para despacharla al reconectar.
 */
export async function enqueueAndSendDiscountAlert(sale, {
    primaryDeviceId = getPrimaryDeviceId(),
    policy = loadDiscountPolicy(),
    client = supabaseCloud,
} = {}) {
    if (!sale || (Number(sale.discountAmountUsd || 0) <= 0 && Number(sale.discountAmountBs || 0) <= 0)) {
        return { sent: false, skipped: 'no_discount' };
    }
    if (policy?.notifySupervisorPush === false) {
        return { sent: false, skipped: 'disabled_by_policy' };
    }
    if (!primaryDeviceId) {
        return { sent: false, skipped: 'no_device_id' };
    }

    const row = {
        id: newAlertId(),
        saleId: sale.id || null,
        primary_device_id: primaryDeviceId,
        sender_device_id: primaryDeviceId,
        message: buildDiscountAlertMessage(sale, { deferred: false }),
        deferredMessage: buildDiscountAlertMessage(sale, { deferred: true }),
        createdAt: sale.timestamp || new Date().toISOString(),
    };

    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (!isOffline) {
        const res = await sendSingleAlertRow(row, client);
        if (res.ok) return { sent: true, id: row.id };
        if (!res.retryable) return { sent: false, error: res.error };
    }

    // Guardar en cola offline para reintentar al reconectar
    const pending = readPendingAlerts();
    if (!pending.some(item => item.saleId && item.saleId === row.saleId)) {
        pending.push(row);
        writePendingAlerts(pending);
    }
    return { sent: false, queued: true, id: row.id };
}

/**
 * Reintenta enviar todas las alertas de descuento encoladas durante cortes de internet.
 */
export async function flushPendingDiscountAlerts({ client = supabaseCloud } = {}) {
    const pending = readPendingAlerts();
    if (pending.length === 0) return { flushed: 0, remaining: 0 };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { flushed: 0, remaining: pending.length };
    }

    const remaining = [];
    let flushed = 0;

    for (const item of pending) {
        const res = await sendSingleAlertRow({
            ...item,
            message: item.deferredMessage || item.message,
        }, client);
        if (res.ok) {
            flushed++;
        } else if (res.retryable) {
            remaining.push(item);
        }
    }

    writePendingAlerts(remaining);
    return { flushed, remaining: remaining.length };
}
