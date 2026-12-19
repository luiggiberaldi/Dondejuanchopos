import React, { useState, useEffect } from 'react';
import { RefreshCw, X, Sparkles } from 'lucide-react';

/**
 * PwaUpdateBanner — Aviso no intrusivo cuando el Service Worker descargó una
 * nueva versión de la app. Permite que el cajero o supervisor pulse "Actualizar"
 * al terminar su cobro actual sin interrumpir ventas en curso.
 */
export default function PwaUpdateBanner() {
    const [updateReady, setUpdateReady] = useState(
        () => typeof window !== 'undefined' && window.__djPwaUpdateAvailable === true
    );
    const [dismissed, setDismissed] = useState(false);
    const [reloading, setReloading] = useState(false);

    useEffect(() => {
        const onUpdateAvailable = () => {
            setUpdateReady(true);
            setDismissed(false);
        };
        window.addEventListener('pwa_update_available', onUpdateAvailable);

        // Si ya había un SW esperando antes de montar el componente, mostrarlo.
        if (typeof navigator !== 'undefined' && navigator.serviceWorker?.getRegistrations) {
            navigator.serviceWorker.getRegistrations().then((regs) => {
                if (regs.some((r) => Boolean(r.waiting))) {
                    setUpdateReady(true);
                }
            }).catch(() => {});
        }

        return () => window.removeEventListener('pwa_update_available', onUpdateAvailable);
    }, []);

    if (!updateReady || dismissed) return null;

    const handleUpdateNow = async () => {
        if (reloading) return;
        setReloading(true);
        try {
            // Vaciar sincronización pendiente antes de recargar
            const { flushCloudProductsSync } = await import('../hooks/useSupervisorCommands');
            await flushCloudProductsSync().catch(() => {});
        } catch { /* best-effort */ }

        try {
            if (navigator.serviceWorker?.getRegistrations) {
                const regs = await navigator.serviceWorker.getRegistrations();
                for (const reg of regs) {
                    if (reg.waiting) {
                        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
                    }
                }
            }
        } catch { /* best-effort */ }

        window.location.reload();
    };

    return (
        <div
            role="status"
            aria-live="polite"
            className="fixed top-3 left-1/2 -translate-x-1/2 z-[200] w-[calc(100%-1.5rem)] max-w-md bg-slate-900 dark:bg-slate-800 text-white border border-emerald-500/40 rounded-2xl shadow-2xl px-3.5 py-2.5 flex items-center gap-2.5 animate-in fade-in slide-in-from-top-3 duration-200"
        >
            <div className="w-8 h-8 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                <Sparkles className="w-4 h-4" />
            </div>
            <div className="flex-1 min-w-0">
                <p className="text-xs font-extrabold leading-tight">Nueva versión disponible</p>
                <p className="text-[11px] text-slate-300 leading-tight mt-0.5">
                    Pulsa para actualizar sin perder tus datos
                </p>
            </div>
            <button
                type="button"
                onClick={handleUpdateNow}
                disabled={reloading}
                className="px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-95 text-slate-950 font-black text-xs flex items-center gap-1.5 shrink-0 transition-all cursor-pointer disabled:opacity-60"
            >
                <RefreshCw className={`w-3.5 h-3.5 ${reloading ? 'animate-spin' : ''}`} />
                {reloading ? 'Actualizando...' : 'Actualizar'}
            </button>
            <button
                type="button"
                onClick={() => setDismissed(true)}
                aria-label="Posponer actualización"
                className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
            >
                <X className="w-4 h-4" />
            </button>
        </div>
    );
}
