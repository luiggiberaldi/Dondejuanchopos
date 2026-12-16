import React, { useEffect, useState, useCallback, useRef } from 'react';
import { TrendingDown, ShieldCheck, ArrowDownCircle, Loader2 } from 'lucide-react';
import { supabaseCloud as supabase } from '../../config/supabaseCloud';
import { formatBs } from '../../utils/calculatorUtils';
import {
    RATE_DROP_ALERT_ACTION,
    RATE_DROP_DECISION_ACTION,
    fetchPendingRateDropAlerts,
    submitRateDropDecision,
    getRateModeLabel,
} from '../../utils/rateDropGuard';

export default function PendingRateDropBanner({
    primaryDeviceId,
    monitorDeviceId,
    decidedBy = 'Supervisor',
    showToast,
    triggerHaptic,
}) {
    const [alerts, setAlerts] = useState([]);
    const [submittingId, setSubmittingId] = useState(null);
    const fetchingRef = useRef(false);

    const loadPending = useCallback(async () => {
        if (!primaryDeviceId || fetchingRef.current) return;
        fetchingRef.current = true;
        try {
            const list = await fetchPendingRateDropAlerts({ primaryDeviceId });
            setAlerts(list);
        } finally {
            fetchingRef.current = false;
        }
    }, [primaryDeviceId]);

    useEffect(() => {
        if (!primaryDeviceId) {
            setAlerts([]);
            return undefined;
        }

        loadPending();

        const onFocus = () => loadPending();
        const onVis = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
                loadPending();
            }
        };
        window.addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onVis);

        let channel = null;
        if (supabase && typeof supabase.channel === 'function') {
            channel = supabase
                .channel(`rate-drop-alerts-${primaryDeviceId}`)
                .on(
                    'postgres_changes',
                    {
                        event: '*',
                        schema: 'public',
                        table: 'supervisor_commands',
                        filter: `primary_device_id=eq.${primaryDeviceId}`,
                    },
                    (payload) => {
                        const action = payload?.new?.payload?.action || payload?.old?.payload?.action;
                        if (action === RATE_DROP_ALERT_ACTION || action === RATE_DROP_DECISION_ACTION) {
                            loadPending();
                        }
                    }
                )
                .subscribe();
        }

        return () => {
            window.removeEventListener('focus', onFocus);
            document.removeEventListener('visibilitychange', onVis);
            if (channel && supabase) {
                supabase.removeChannel(channel);
            }
        };
    }, [primaryDeviceId, loadPending]);

    const handleDecision = async (alert, decision) => {
        if (submittingId) return;
        triggerHaptic?.();
        setSubmittingId(`${alert.alertId}_${decision}`);
        try {
            const res = await submitRateDropDecision({
                primaryDeviceId,
                monitorDeviceId,
                alertId: alert.alertId,
                alertRowId: alert.rowId,
                decision,
                targetRate: decision === 'lower' ? alert.liveRate : alert.floorRate,
                floorRate: alert.floorRate,
                rateMode: alert.rateMode,
                decidedBy,
            });
            if (!res.ok) {
                showToast?.(res.error || 'No se pudo enviar la decisión a caja', 'error');
                return;
            }
            setAlerts(prev => prev.filter(a => a.alertId !== alert.alertId));
            showToast?.(
                decision === 'lower'
                    ? `Orden enviada: bajar tasa a ${formatBs(alert.liveRate)} Bs`
                    : `Orden enviada: mantener precios en ${formatBs(alert.floorRate)} Bs hasta que vuelva a subir`,
                'success'
            );
        } finally {
            setSubmittingId(null);
        }
    };

    if (!alerts.length) return null;

    return (
        <div className="mb-3 space-y-2.5 animate-in fade-in slide-in-from-top-2 duration-200">
            {alerts.map((alert) => {
                const isLowering = submittingId === `${alert.alertId}_lower`;
                const isKeeping = submittingId === `${alert.alertId}_keep`;
                const isBusy = Boolean(submittingId);
                const modeLabel = alert.rateModeLabel || getRateModeLabel(alert.rateMode);

                return (
                    <div
                        key={alert.alertId}
                        className="rounded-2xl border-2 border-amber-400 dark:border-amber-500/70 bg-gradient-to-br from-amber-50 to-orange-50/80 dark:from-amber-950/50 dark:to-slate-900 p-3.5 sm:p-4 shadow-md space-y-3"
                    >
                        <div className="flex items-start gap-2.5">
                            <div className="w-9 h-9 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-sm">
                                <TrendingDown size={19} />
                            </div>
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                    <span className="text-xs sm:text-sm font-black text-amber-950 dark:text-amber-100">
                                        La tasa {modeLabel} bajó — Precios protegidos
                                    </span>
                                    <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-200 dark:bg-amber-800/80 text-amber-900 dark:text-amber-100">
                                        -{formatBs(alert.dropBs)} Bs ({Number(alert.dropPct || 0).toFixed(1)}%)
                                    </span>
                                </div>
                                <p className="text-xs text-amber-900/80 dark:text-amber-200/80 mt-1 leading-snug">
                                    Bajó de <strong>{formatBs(alert.floorRate)} Bs</strong> a{' '}
                                    <strong>{formatBs(alert.liveRate)} Bs</strong>. Los productos a Tasa del Día siguen en{' '}
                                    <strong>{formatBs(alert.floorRate)} Bs</strong>. Si la tasa vuelve a subir, retomará sola.
                                </p>
                            </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDecision(alert, 'keep')}
                                className="min-h-[44px] px-3.5 py-2.5 rounded-xl bg-brand hover:bg-brand-dark text-white text-xs font-black flex items-center justify-center gap-1.5 shadow-sm transition-colors active:scale-95 disabled:opacity-60 cursor-pointer"
                            >
                                {isKeeping ? <Loader2 size={15} className="animate-spin" /> : <ShieldCheck size={15} />}
                                <span>Mantener en {formatBs(alert.floorRate)} Bs</span>
                            </button>
                            <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDecision(alert, 'lower')}
                                className="min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700 text-xs font-black flex items-center justify-center gap-1.5 shadow-xs transition-colors active:scale-95 disabled:opacity-60 cursor-pointer"
                            >
                                {isLowering ? <Loader2 size={15} className="animate-spin" /> : <ArrowDownCircle size={15} />}
                                <span>Bajar a {formatBs(alert.liveRate)} Bs</span>
                            </button>
                        </div>
                    </div>
                );
            })}
        </div>
    );
}
