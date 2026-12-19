import { localStore } from './localStore';
import { queueCloudSync } from '../hooks/useCloudSync';
import { mergeSalesArrays } from './salesMerge';
import { isSyncingFromCloud } from './syncFlags';
export { StorageWriteError, purgeBloatedLocalStorage, purgeBloatedFallbackSync } from './localStore';

// Caché compartida en memoria para lecturas UI de colecciones grandes (ventas,
// clientes, productos, kardex). Evita leer y deserializar varios MB de IndexedDB
// repetidamente al cambiar de pestaña. Se invalida en cada escritura local o
// evento externo, y se desactiva en entorno de pruebas unitarias.
const CACHEABLE_UI_KEYS = new Set([
    'bodega_sales_v1',
    'bodega_products_v1',
    'bodega_customers_v1',
    'bodega_kardex_v1',
    'bodega_inventory_operations_v1',
]);
const UI_READ_CACHE_TTL_MS = 4000;
const uiReadCache = new Map();     // key -> { value, ts }
const inFlightReads = new Map();   // key -> Promise

function isReadCacheEnabled() {
    if (typeof window === 'undefined') return false;
    if (typeof import.meta !== 'undefined' && import.meta.env?.MODE === 'test') return false;
    return true;
}

function invalidateReadCache(key) {
    if (key) {
        uiReadCache.delete(key);
        inFlightReads.delete(key);
    } else {
        uiReadCache.clear();
        inFlightReads.clear();
    }
}

function cloneShallowForCaller(value) {
    return Array.isArray(value) ? value.slice() : value;
}

let selfDispatchDepth = 0;
let crossTabChannel = null;

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', (e) => {
        invalidateReadCache(e?.key || null);
    });
    window.addEventListener('app_storage_update', (e) => {
        if (selfDispatchDepth > 0) return;
        invalidateReadCache(e?.detail?.key || null);
    });
    if (typeof BroadcastChannel === 'function') {
        try {
            crossTabChannel = new BroadcastChannel('bodega_storage_sync_v1');
            crossTabChannel.onmessage = (event) => {
                const key = event?.data?.key;
                if (!key) return;
                invalidateReadCache(key);
                try {
                    window.dispatchEvent(new CustomEvent('app_storage_update', {
                        detail: { key, source: 'cross-tab' },
                    }));
                } catch { /* ignore */ }
            };
        } catch {
            crossTabChannel = null;
        }
    }
}

function broadcastCrossTabUpdate(key) {
    if (!crossTabChannel || !CACHEABLE_UI_KEYS.has(key)) return;
    try {
        crossTabChannel.postMessage({ key, ts: Date.now() });
    } catch { /* ignore */ }
}

/**
 * Fachada de negocio: guardias, eventos y sync explícito después del commit.
 * localStore conserva el contrato físico común con monitor/import/recuperación.
 * Los callers read-modify-write deben seguir usando pos_write_lock: la cola
 * local NO aporta atomicidad multiclave ni coordinación entre pestañas.
 */
export const storageService = {
    transaction(callback) {
        const suppressSync = isSyncingFromCloud();
        return localStore.transaction(callback, {
            prepare: prepareWrite,
            onCommitted: (key, value) => notifyPersisted(key, value, !suppressSync),
        });
    },
    recoverTransactions: () => localStore.recoverTransactions(),
    getItem(key, defaultValue = null) {
        // Compatibilidad de UI; los lectores de sync usan el núcleo estricto.
        if (!isReadCacheEnabled() || !CACHEABLE_UI_KEYS.has(key)) {
            return localStore.getItem(key, defaultValue, { tolerant: true });
        }
        const cached = uiReadCache.get(key);
        if (cached && Date.now() - cached.ts < UI_READ_CACHE_TTL_MS) {
            return Promise.resolve(cached.value === null || cached.value === undefined
                ? defaultValue
                : cloneShallowForCaller(cached.value));
        }
        if (inFlightReads.has(key)) {
            return inFlightReads.get(key).then((val) =>
                val === null || val === undefined ? defaultValue : cloneShallowForCaller(val));
        }
        let pending;
        pending = localStore.getItem(key, null, { tolerant: true })
            .then((val) => {
                // Solo poblar uiReadCache si no hubo una escritura/invalidación
                // concurrente mientras esta lectura IDB estaba en vuelo.
                if (inFlightReads.get(key) === pending) {
                    inFlightReads.delete(key);
                    if (val !== null && val !== undefined) {
                        uiReadCache.set(key, { value: val, ts: Date.now() });
                    }
                }
                return val;
            })
            .catch((err) => {
                if (inFlightReads.get(key) === pending) {
                    inFlightReads.delete(key);
                }
                throw err;
            });
        inFlightReads.set(key, pending);
        return pending.then((val) =>
            val === null || val === undefined ? defaultValue : cloneShallowForCaller(val));
    },

    setItem(key, value, options = {}) {
        // El origen silencioso pertenece a la operación, también si su fallback
        // se migra después de que runWithoutEco haya terminado.
        // `skipCloudSync: true` permite a flujos críticos (ej. cierre de caja)
        // tomar el control exclusivo de la subida vía `pushCriticalCloudSync`.
        const suppressSync = isSyncingFromCloud() || options?.skipCloudSync === true;
        return localStore.setItem(key, value, {
            allowFallback: true,
            prepare: (incoming, io) => prepareWrite(key, incoming, io),
            onPersisted: (savedKey, savedValue, primary) => notifyPersisted(savedKey, savedValue, primary && !suppressSync),
            onFallback: (failedKey, error, primaryError) => {
                if (isQuotaError(error) || isQuotaError(primaryError)) dispatchQuotaExceeded(failedKey, error);
            },
        });
    },

    removeItem(key) {
        invalidateReadCache(key);
        // No ocultar una eliminación parcial a importadores/recuperación.
        return localStore.removeItem(key).then((res) => {
            broadcastCrossTabUpdate(key);
            return res;
        });
    },

    clearAllData() {
        invalidateReadCache(null);
        // Mantiene la sesión sb-*; el núcleo incluye fallbacks de IDB_KEYS y
        // los de la sesión actual. No se ejecuta desde una simple lectura.
        return localStore.clear({ localKeys: [
            'street_rate_bs', 'catalog_use_auto_usdt', 'catalog_custom_usdt_price',
            'catalog_show_cash_price', 'monitor_rates_v12', 'business_name', 'business_rif',
            'printer_paper_width', 'allow_negative_stock', 'cop_enabled', 'auto_cop_enabled',
            'tasa_cop', 'bodega_use_auto_rate', 'bodega_custom_rate', 'bodega_inventory_view',
            'premium_token', 'abasto-auth-storage',
        ] });
    },
    getPendingRetries: () => localStore.getPendingRetries(),
    flushRetries: () => localStore.flushRetries(),
    purgeBloatedLocalStorage: () => localStore.purgeBloatedLocalStorage(),
    purgeBloatedFallbackSync: () => localStore.purgeBloatedFallbackSync(),
};

function markShadowSaved(io, key) {
    const timestamp = new Date().toISOString();
    const persist = () => localStorage.setItem(key, timestamp);
    // Preparar un snapshot no significa guardarlo: no adelantar su reloj si
    // la operación de negocio se aborta antes del commit durable.
    if (io.afterCommit) io.afterCommit(persist);
    else persist();
}

async function persistShadowSnapshot(io, shadowKey, tsKey, snapshot) {
    // Dentro de una transacción de cobro, NO inflar el commit atómico con copias
    // sombra de varios MB (duplicaba el peso en IndexedDB cada 15/30 min).
    // Se programa en segundo plano tras confirmar la transacción; si la
    // transacción se aborta, afterCommit nunca se ejecuta.
    if (io.afterCommit) {
        io.afterCommit(() => {
            setTimeout(() => {
                localStore.setItem(shadowKey, snapshot)
                    .then(() => {
                        try { localStorage.setItem(tsKey, new Date().toISOString()); } catch { /* best-effort */ }
                    })
                    .catch(err => console.warn(`[StorageGuard] Error diferido guardando ${shadowKey}:`, err));
            }, 0);
        });
        return;
    }
    await io.setPrimaryItem(shadowKey, snapshot);
    markShadowSaved(io, tsKey);
}

async function prepareWrite(key, value, io) {
    // Lecturas internas no encoladas: la guardia ya posee la cola de la clave.
    if (key === 'bodega_products_v1' && Array.isArray(value)) {
        try {
            const existing = await io.getItem(key);
            if (Array.isArray(existing) && existing.length > 5) {
                const lastTs = Date.parse(localStorage.getItem('bodega_shadow_backup_ts') || '') || 0;
                const shrinks = value.length < existing.length;
                if (!shrinks && Date.now() - lastTs > 30 * 60 * 1000) {
                    await persistShadowSnapshot(io, 'bodega_products_shadow_backup_v1', 'bodega_shadow_backup_ts', existing);
                }
                const flagRaw = localStorage.getItem('confirm_bulk_delete_catalog_flag');
                const flagTs = parseInt(localStorage.getItem('confirm_bulk_delete_catalog_ts') || '0', 10);
                const isBulkDeleteAllowed = flagRaw === 'true' && (flagTs === 0 || Date.now() - flagTs < 60000);
                const floor = Math.max(existing.length * 0.3, 5);
                if (!isBulkDeleteAllowed && value.length < floor) {
                    throw new Error(`[CircuitBreaker] Sobrescritura anómala bloqueada: de ${existing.length} a ${value.length} productos.`);
                }
            }
        } catch (error) {
            if (error.message?.includes('[CircuitBreaker]') || error.code === 'STORAGE_READ_FAILED') throw error;
            console.warn('[StorageGuard] Advertencia al verificar shadow snapshot:', error);
        }
    }

    if (key === 'bodega_sales_v1' && Array.isArray(value)) {
        try {
            const existing = await io.getItem(key);
            if (Array.isArray(existing) && existing.length > 0) {
                const lastTs = Date.parse(localStorage.getItem('bodega_sales_shadow_backup_ts') || '') || 0;
                if (value.length >= existing.length && Date.now() - lastTs > 15 * 60 * 1000) {
                    await persistShadowSnapshot(io, 'bodega_sales_shadow_backup_v1', 'bodega_sales_shadow_backup_ts', existing);
                }
                const existingCierres = existing.filter(s => s && s.tipo === 'REGISTRO_CIERRE').length;
                const incomingCierres = value.filter(s => s && s.tipo === 'REGISTRO_CIERRE').length;
                if ((existingCierres > 0 && incomingCierres < existingCierres) || value.length < existing.length) {
                    const allow = localStorage.getItem('confirm_sales_purge_flag') === 'true';
                    const isMonitor = localStorage.getItem('dj_pairing_mode') === 'monitor';
                    if (!allow && !isMonitor) value = mergeSalesArrays(value, existing);
                }
            } else {
                const shadow = await io.getItem('bodega_sales_shadow_backup_v1');
                if (Array.isArray(shadow) && shadow.length > value.length
                    && localStorage.getItem('confirm_sales_purge_flag') !== 'true') {
                    value = mergeSalesArrays(value, shadow);
                }
            }
        } catch (error) {
            if (error.code === 'STORAGE_READ_FAILED') throw error;
            console.warn('[StorageGuard] Advertencia al verificar protección de ventas:', error);
        }
    }

    if (key === 'bodega_customers_v1' && Array.isArray(value)) {
        try {
            const existing = await io.getItem(key);
            if (Array.isArray(existing) && existing.length > 3) {
                const lastTs = Date.parse(localStorage.getItem('bodega_customers_shadow_backup_ts') || '') || 0;
                const shrinks = value.length < existing.length;
                if (!shrinks && Date.now() - lastTs > 30 * 60 * 1000) {
                    await persistShadowSnapshot(io, 'bodega_customers_shadow_backup_v1', 'bodega_customers_shadow_backup_ts', existing);
                }
                const allow = localStorage.getItem('confirm_customers_purge_flag') === 'true';
                // Conteo de clientes, no redondeo de dinero.
                // eslint-disable-next-line no-restricted-syntax
                const floor = Math.max(Math.floor(existing.length * 0.5), 1);
                if (!allow && value.length < floor) {
                    throw new Error(`[CircuitBreaker] Sobrescritura anómala bloqueada: de ${existing.length} a ${value.length} clientes.`);
                }
            }
        } catch (error) {
            if (error.message?.includes('[CircuitBreaker]') || error.code === 'STORAGE_READ_FAILED') throw error;
            console.warn('[StorageGuard] Advertencia al verificar protección de clientes:', error);
        }
    }
    return value;
}

function notifyPersisted(key, value, sync) {
    if (isReadCacheEnabled() && CACHEABLE_UI_KEYS.has(key)) {
        if (value === null || value === undefined) {
            invalidateReadCache(key);
        } else {
            uiReadCache.set(key, { value, ts: Date.now() });
            inFlightReads.delete(key);
        }
    }
    try {
        if (typeof window !== 'undefined') {
            selfDispatchDepth += 1;
            try {
                window.dispatchEvent(new CustomEvent('app_storage_update', { detail: { key } }));
            } finally {
                selfDispatchDepth -= 1;
            }
        }
    } catch (error) { console.warn('[Storage] Notificación posterior al guardado falló:', error); }
    broadcastCrossTabUpdate(key);
    if (sync) {
        try { queueCloudSync(key, value); } catch (error) {
            console.warn('[Storage] Guardado local confirmado; cola cloud no disponible:', error);
        }
    }
}
function isQuotaError(error) {
    return Boolean(error && (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED'
        || error.code === 22 || error.code === 1014 || /quota/i.test(error.message || '')));
}
function dispatchQuotaExceeded(key, error) {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('quota_exceeded', {
        detail: { key, queueLength: localStore.getPendingRetries().length, message: error?.message || 'QuotaExceededError' },
    }));
}

export default storageService;
