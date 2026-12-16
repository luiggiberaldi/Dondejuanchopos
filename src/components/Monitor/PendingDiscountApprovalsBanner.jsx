import React, { useEffect, useState, useCallback } from 'react';
import { ShieldAlert, CheckCircle2, XCircle, Clock, Loader2 } from 'lucide-react';
import { supabaseCloud } from '../../config/supabaseCloud';
import { formatBs } from '../../utils/calculatorUtils';
import {
    DISCOUNT_APPROVAL_DECISION_ACTION,
    DISCOUNT_APPROVAL_REQUEST_ACTION,
    fetchPendingDiscountApprovals,
    submitDiscountApprovalDecision,
} from '../../utils/discountApprovalService';

export default function PendingDiscountApprovalsBanner({
    primaryDeviceId,
    monitorDeviceId,
    decidedBy = 'Supervisor',
    showToast,
    triggerHaptic,
}) {
    const [pending, setPending] = useState([]);
    const [busyId, setBusyId] = useState(null);
    const [rejectingId, setRejectingId] = useState(null);
    const [rejectReason, setRejectReason] = useState('');
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [minimized, setMinimized] = useState(false);

    const loadPending = useCallback(async () => {
        if (!primaryDeviceId) return;
        const list = await fetchPendingDiscountApprovals({ primaryDeviceId });
        setPending(list);
    }, [primaryDeviceId]);

    useEffect(() => {
        loadPending();
    }, [loadPending]);

    // Tick cada segundo para actualizar el contador regresivo
    useEffect(() => {
        if (pending.length === 0) return;
        const t = setInterval(() => {
            setNowMs(Date.now());
        }, 1000);
        return () => clearInterval(t);
    }, [pending.length]);

    // Realtime en supervisor_commands + evento inmediato de intercom
    useEffect(() => {
        if (!primaryDeviceId) return;

        const onApprovalEvent = () => {
            setMinimized(false);
            // Solo consultar si aún no llegó por Realtime (ahorra egress y evita sobrescribir estado)
            setPending(prev => {
                if (prev.length === 0) loadPending();
                return prev;
            });
        };
        window.addEventListener('dj_discount_approval_requested', onApprovalEvent);

        let channel = null;
        if (supabaseCloud) {
            channel = supabaseCloud
                .channel(`monitor_discount_approvals_${primaryDeviceId}`)
                .on(
                    'postgres_changes',
                    {
                        event: '*',
                        schema: 'public',
                        table: 'supervisor_commands',
                        filter: `primary_device_id=eq.${primaryDeviceId}`,
                    },
                    (payload) => {
                        const row = payload?.new || payload?.old;
                        const action = row?.payload?.action;
                        if (action === DISCOUNT_APPROVAL_REQUEST_ACTION) {
                            if (payload.eventType === 'INSERT' && row.status === 'pending' && row.payload?.requestId) {
                                // Render instantáneo en 0ms sin esperar round-trip HTTP y traer al frente
                                setMinimized(false);
                                setPending(prev => {
                                    const hashKey = row.payload.approvalHash || row.payload.requestId;
                                    const filtered = prev.filter(item =>
                                        item.requestId !== row.payload.requestId &&
                                        (item.approvalHash || item.requestId) !== hashKey
                                    );
                                    return [{ rowId: row.id, createdAt: row.created_at, ...row.payload }, ...filtered];
                                });
                            } else if (row.status === 'applied' && row.payload?.requestId) {
                                // Solo quitar cuando fue explícitamente cerrada ('applied': aprobada, rechazada, PIN o cancelada).
                                // Nunca quitar si una pestaña vieja la marcó 'failed'.
                                setPending(prev => prev.filter(item => item.requestId !== row.payload.requestId));
                            }
                        } else if (action === DISCOUNT_APPROVAL_DECISION_ACTION && row?.payload?.requestId) {
                            setPending(prev => prev.filter(item => item.requestId !== row.payload.requestId));
                        }
                    }
                )
                .subscribe();
        }

        // Sin polling periódico para ahorrar egress: solo catch-up al volver a primer plano
        const onVisible = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
                loadPending();
            }
        };
        document.addEventListener('visibilitychange', onVisible);

        return () => {
            window.removeEventListener('dj_discount_approval_requested', onApprovalEvent);
            document.removeEventListener('visibilitychange', onVisible);
            if (channel && supabaseCloud) {
                supabaseCloud.removeChannel(channel);
            }
        };
    }, [primaryDeviceId, loadPending]);

    const handleDecision = async (req, decision, reason = '') => {
        if (!req || busyId) return;
        setBusyId(req.requestId);
        try {
            const res = await submitDiscountApprovalDecision({
                primaryDeviceId,
                monitorDeviceId,
                requestId: req.requestId,
                approvalHash: req.approvalHash,
                decision,
                decidedBy,
                rejectReason: reason,
            });
            if (!res.ok) {
                showToast?.(res.error || 'No se pudo enviar la respuesta.', 'error');
                return;
            }
            triggerHaptic?.();
            setPending(prev => prev.filter(item => item.requestId !== req.requestId));
            setRejectingId(null);
            setRejectReason('');
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('dj_discount_decision_submitted', {
                    detail: {
                        ...req,
                        decisionStatus: decision,
                        decidedBy,
                        rejectReason: reason,
                        decidedAt: new Date().toISOString(),
                    },
                }));
            }
            showToast?.(
                decision === 'approved'
                    ? `Descuento de ${req.cashierName || 'Cajero'} aprobado. Venta liberada.`
                    : `Descuento de ${req.cashierName || 'Cajero'} rechazado.`,
                decision === 'approved' ? 'success' : 'info'
            );
        } finally {
            setBusyId(null);
        }
    };

    if (pending.length === 0) return null;

    if (minimized) {
        return (
            <div className="mb-3 animate-in fade-in duration-200">
                <button
                    type="button"
                    onClick={() => setMinimized(false)}
                    className="w-full rounded-2xl border-2 border-amber-400 bg-amber-50 dark:bg-amber-950/60 px-4 py-3 flex items-center justify-between gap-3 shadow-md hover:bg-amber-100/80 transition-colors active:scale-[0.99]"
                >
                    <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-8 h-8 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 animate-pulse">
                            <ShieldAlert size={17} />
                        </span>
                        <div className="text-left min-w-0">
                            <p className="text-xs sm:text-sm font-black text-amber-950 dark:text-amber-100 truncate">
                                {pending.length === 1
                                    ? `1 solicitud de descuento esperando aprobación (${pending[0].cashierName || 'Cajero'})`
                                    : `${pending.length} solicitudes de descuento esperando aprobación`}
                            </p>
                            <p className="text-[11px] font-bold text-amber-700 dark:text-amber-300">
                                Toca aquí para aprobar o rechazar ahora
                            </p>
                        </div>
                    </div>
                    <span className="px-3 py-1.5 rounded-xl bg-amber-500 text-white text-xs font-black shrink-0">
                        Revisar
                    </span>
                </button>
            </div>
        );
    }

    return (
        <div className="fixed inset-0 z-[260] flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-3 sm:p-4 animate-in fade-in duration-200">
            <div className="w-full max-w-lg max-h-[92vh] overflow-y-auto space-y-3 animate-in zoom-in-95 duration-200">
                <div className="flex items-center justify-between px-1">
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500 text-white text-xs font-black shadow-sm">
                        <ShieldAlert size={14} />
                        {pending.length === 1 ? 'Solicitud pendiente en caja' : `${pending.length} solicitudes pendientes en caja`}
                    </span>
                    <button
                        type="button"
                        onClick={() => setMinimized(true)}
                        className="px-3 py-1 rounded-full bg-white/90 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold shadow-sm hover:bg-white transition-colors"
                    >
                        Minimizar
                    </button>
                </div>
                {pending.map(req => {
                const expMs = req.expiresAt ? new Date(req.expiresAt).getTime() : nowMs;
                const secsLeft = Math.max(0, Math.ceil((expMs - nowMs) / 1000));
                const mins = Math.floor(secsLeft / 60);
                const secs = String(secsLeft % 60).padStart(2, '0');
                const isBusy = busyId === req.requestId;
                const isRejecting = rejectingId === req.requestId;

                return (
                    <div
                        key={req.requestId}
                        className="rounded-2xl border-2 border-amber-400 dark:border-amber-500 bg-amber-50/95 dark:bg-amber-950/50 shadow-lg shadow-amber-500/10 p-3.5 sm:p-4 space-y-3"
                    >
                        <div className="flex items-start justify-between gap-2">
                            <div className="flex items-start gap-2.5 min-w-0">
                                <div className="w-9 h-9 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-sm">
                                    <ShieldAlert size={19} />
                                </div>
                                <div className="min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <span className="text-xs sm:text-sm font-black text-amber-950 dark:text-amber-100">
                                            Solicitud de Descuento en Vivo
                                        </span>
                                        <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-200 dark:bg-amber-800/80 text-amber-900 dark:text-amber-100">
                                            {req.cashierName || 'Cajero'}
                                        </span>
                                    </div>
                                    <p className="text-xs font-bold text-amber-800 dark:text-amber-300 mt-0.5">
                                        Motivo: {req.reasonLabel || 'Sin motivo'}
                                    </p>
                                </div>
                            </div>
                            <span className="inline-flex items-center gap-1 text-xs font-black px-2 py-1 rounded-lg bg-white/80 dark:bg-slate-900/70 text-amber-800 dark:text-amber-200 shrink-0 tabular-nums">
                                <Clock size={12} /> {mins}:{secs}
                            </span>
                        </div>

                        {/* Detalle completo de artículos y montos */}
                        <div className="bg-white/95 dark:bg-slate-900/80 rounded-xl p-3.5 border border-amber-200/80 dark:border-amber-800/50 space-y-2.5">
                            {Array.isArray(req.items) && req.items.length > 0 && (
                                <div className="space-y-2 pb-2.5 border-b border-amber-100 dark:border-slate-800">
                                    <p className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                                        Detalle de artículos ({req.items.length})
                                    </p>
                                    {req.items.map((it, idx) => {
                                        const hasDisc = Boolean(it.hasItemDiscount || Number(it.discountUsd || 0) > 0 || Number(it.discountBs || 0) > 0);
                                        const belowCost = Number(it.costUsd || 0) > 0 && Number(it.finalUsd || 0) < Number(it.costUsd || 0);
                                        return (
                                            <div
                                                key={idx}
                                                className={`rounded-lg p-2 space-y-1 ${hasDisc
                                                    ? 'bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-800/50'
                                                    : 'bg-slate-50/70 dark:bg-slate-800/40'}`}
                                            >
                                                <div className="flex items-start justify-between gap-2 text-xs">
                                                    <div className="min-w-0">
                                                        <span className="font-black text-slate-800 dark:text-slate-100 block leading-snug">
                                                            {it.qty}x {it.name}
                                                        </span>
                                                        <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                                                            {it.priceChanged && (
                                                                <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300">
                                                                    Cambio de precio
                                                                </span>
                                                            )}
                                                            {hasDisc && !it.priceChanged && (
                                                                <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-amber-200/80 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300">
                                                                    Descuento
                                                                </span>
                                                            )}
                                                            {belowCost && (
                                                                <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-900/50 text-red-700 dark:text-red-300">
                                                                    ⚠ Bajo costo (Costo: ${Number(it.costUsd).toFixed(2)})
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>
                                                    <div className="text-right shrink-0">
                                                        {hasDisc ? (
                                                            <>
                                                                <div className="text-[11px] font-bold text-slate-400 line-through">
                                                                    ${Number(it.origUsd || 0).toFixed(2)} · {formatBs(it.origBs || 0)} Bs
                                                                </div>
                                                                <div className="text-xs font-black text-slate-900 dark:text-white">
                                                                    ${Number(it.finalUsd || 0).toFixed(2)} · {formatBs(it.finalBs || 0)} Bs
                                                                </div>
                                                                <div className="text-[10px] font-black text-red-600 dark:text-red-400">
                                                                    -${Number(it.discountUsd || 0).toFixed(2)} / -{formatBs(it.discountBs || 0)} Bs
                                                                </div>
                                                            </>
                                                        ) : (
                                                            <>
                                                                <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
                                                                    ${Number(it.origUsd || 0).toFixed(2)}
                                                                </div>
                                                                <div className="text-[10px] font-semibold text-slate-400">
                                                                    {formatBs(it.origBs || 0)} Bs
                                                                </div>
                                                            </>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}

                            {/* Totales */}
                            <div className="space-y-1 text-xs">
                                <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                                    <span className="font-semibold">Subtotal original</span>
                                    <span className="font-bold">
                                        ${Number(req.subtotalUsd || 0).toFixed(2)} · {formatBs(req.subtotalBs || 0)} Bs
                                    </span>
                                </div>
                                <div className="flex items-center justify-between text-red-600 dark:text-red-400">
                                    <span className="font-black">Descuento total</span>
                                    <span className="font-black">
                                        -${Number(req.discountUsd || 0).toFixed(2)} · -{formatBs(req.discountBs || 0)} Bs
                                    </span>
                                </div>
                                {(() => {
                                    const totalReqCostUsd = Array.isArray(req.items)
                                        ? req.items.reduce((acc, it) => acc + (Number(it?.costUsd || 0) > 0 ? Number(it.costUsd) : 0), 0)
                                        : 0;
                                    const isSaleBelowCost = totalReqCostUsd > 0 && Number(req.totalUsd || 0) < totalReqCostUsd;
                                    if (!isSaleBelowCost) return null;
                                    return (
                                        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-red-100 dark:bg-red-950/60 border border-red-300 dark:border-red-800/70 text-[11px] font-black text-red-700 dark:text-red-300">
                                            <span>Venta por debajo del costo</span>
                                            <span>Costo total: ${totalReqCostUsd.toFixed(2)}</span>
                                        </div>
                                    );
                                })()}
                                <div className="flex items-center justify-between pt-1.5 border-t border-slate-200 dark:border-slate-700 text-sm">
                                    <span className="font-black text-slate-800 dark:text-white">Total a cobrar</span>
                                    <div className="text-right">
                                        <span className="font-black text-emerald-700 dark:text-emerald-400 block leading-none">
                                            ${Number(req.totalUsd || 0).toFixed(2)}
                                        </span>
                                        <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                                            {formatBs(req.totalBs || 0)} Bs
                                        </span>
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Motivo opcional de rechazo */}
                        {isRejecting ? (
                            <div className="flex flex-col sm:flex-row gap-2">
                                <input
                                    type="text"
                                    maxLength={80}
                                    value={rejectReason}
                                    onChange={e => setRejectReason(e.target.value)}
                                    placeholder="Motivo del rechazo (opcional)..."
                                    className="flex-1 px-3 py-2 text-xs font-semibold rounded-xl border border-red-300 dark:border-red-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-400"
                                    autoFocus
                                />
                                <div className="flex gap-2">
                                    <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => handleDecision(req, 'rejected', rejectReason)}
                                        className="flex-1 sm:flex-none px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-black transition-colors active:scale-95"
                                    >
                                        {isBusy ? 'Enviando...' : 'Confirmar rechazo'}
                                    </button>
                                    <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => { setRejectingId(null); setRejectReason(''); }}
                                        className="px-3 py-2 rounded-xl bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-bold border border-slate-200 dark:border-slate-700"
                                    >
                                        Cancelar
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <div className="flex gap-2">
                                <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleDecision(req, 'approved')}
                                    className="flex-1 py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs sm:text-sm font-black flex items-center justify-center gap-1.5 shadow-sm transition-colors active:scale-95"
                                >
                                    {isBusy ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />}
                                    Aprobar venta
                                </button>
                                <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => setRejectingId(req.requestId)}
                                    className="px-4 py-2.5 rounded-xl bg-red-100 dark:bg-red-950/60 hover:bg-red-200 dark:hover:bg-red-900/60 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800 text-xs sm:text-sm font-black flex items-center justify-center gap-1.5 transition-colors active:scale-95"
                                >
                                    <XCircle size={15} /> Rechazar
                                </button>
                            </div>
                        )}
                    </div>
                );
            })}
            </div>
        </div>
    );
}
