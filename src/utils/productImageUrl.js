/**
 * productImageUrl.js — Filtro anti-DNS-error para imágenes de productos (v1.2.5).
 * Evita que <img> dispare peticiones a dominios de Supabase antiguos/caídos y
 * cachea en memoria cualquier URL que falle en tiempo de ejecución (onError).
 */

const DEAD_IMAGE_HOSTS = new Set([
    'oshexsmweswzbwaksvra.supabase.co',
]);

const failedUrls = new Set();

export function getSafeProductImageUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return null;
    const trimmed = rawUrl.trim();
    if (trimmed.length === 0) return null;
    if (failedUrls.has(trimmed)) return null;

    if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
        return trimmed;
    }

    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        try {
            const host = new URL(trimmed).hostname.toLowerCase();
            if (DEAD_IMAGE_HOSTS.has(host)) return null;
            return trimmed;
        } catch {
            return null;
        }
    }

    return trimmed;
}

export function markProductImageFailed(rawUrl) {
    if (typeof rawUrl === 'string' && rawUrl.trim().length > 0) {
        failedUrls.add(rawUrl.trim());
    }
}

export function resetFailedProductImagesForTests() {
    failedUrls.clear();
}
