import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
    CheckCircle2, XCircle, Eye, SlidersHorizontal, ChevronDown, ChevronUp,
    ShieldCheck, ShieldAlert, Clock, RefreshCw, Tag, CheckCheck,
} from 'lucide-react';
import { round2, sumR, mulR, divR } from '../../utils/dinero';
import { formatBs } from '../../utils/calculatorUtils';
import { getOpenShiftMovements } from '../../utils/shiftScope';
import {
    DEFAULT_DISCOUNT_POLICY,
    getDiscountReasonLabel,
} from '../../utils/discountPolicy';
import {
    enqueueDiscountPolicyFromMonitor,
    fetchLatestDiscountPolicy,
} from '../../utils/discountPolicySync';
import { fetchRecentDiscountApprovals } from '../../utils/discountApprovalService';
import DiscountPolicySettings from '../Settings/DiscountPolicySettings';

const REVIEWED_STORAGE_KEY = 'dj_monitor_reviewed_discounts_v1';

function loadReviewedIds() {
    try {
        const raw = localStorage.getItem(REVIEWED_STORAGE_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        return new Set(Array.isArray(arr) ? arr : []);
    } catch {
        return new Set();
    }
}

function saveReviewedIds(setObj) {
    try {
        localStorage.setItem(REVIEWED_STORAGE_KEY, JSON.stringify([...setObj].slice(-500)));
    } catch {
        // Ignore storage errors
    }
}

export default function MonitorDescuentosTab({
    sales = [],
    pairedDeviceId,
    monitorDeviceId,
    effectiveRate = 1,
    activeShiftMetrics,
    setSelectedSaleDetail,
    showToast,
    triggerHaptic,
}) {
    const [scope, setScope] = useState('turno'); // 'turno' | 'decisiones' | 'pendientes' | 'historial'
    const [showConfig, setShowConfig] = useState(false);
    const [policy, setPolicy] = useState(DEFAULT_DISCOUNT_POLICY);
    const [policyPending, setPolicyPending] = useState(false);
    const [loadingPolicy, setLoadingPolicy] = useState(false);
    const [reviewedIds, setReviewedIds] = useState(() => loadReviewedIds());
    const [approvalLog, setApprovalLog] = useState([]);

    const refreshPolicy = useCallback(async () => {
        if (!pairedDeviceId) return;
        setLoadingPolicy(true);
        try {
            const res = await fetchLatestDiscountPolicy(pairedDeviceId);
            setPolicy(res.policy);
            setPolicyPending(Boolean(res.pending));
        } finally {
            setLoadingPolicy(false);
        }
    }, [pairedDeviceId]);

    const loadApprovalLog = useCallback(async () => {
        if (!pairedDeviceId) return;
        const list = await fetchRecentDiscountApprovals({ primaryDeviceId: pairedDeviceId });
        setApprovalLog(list);
    }, [pairedDeviceId]);

    useEffect(() => {
        refreshPolicy();
        loadApprovalLog();
    }, [refreshPolicy, loadApprovalLog]);

    // Actualización optimista en 0ms al aprobar o rechazar desde el modal (0 egress extra)
    useEffect(() => {
        const onDecisionSubmitted = (e) => {
            const entry = e?.detail;
            if (!entry?.requestId) return;
            setApprovalLog(prev => {
                const rest = prev.filter(item => item.requestId !== entry.requestId);
                return [entry, ...rest];
            });
        };
        window.addEventListener('dj_discount_decision_submitted', onDecisionSubmitted);
        return () => window.removeEventListener('dj_discount_decision_submitted', onDecisionSubmitted);
    }, []);

    const handleSaveMonitorPolicy = async (nextPolicy) => {
        const monId = monitorDeviceId || localStorage.getItem('dj_device_id') || '';
        const res = await enqueueDiscountPolicyFromMonitor({
            primaryDeviceId: pairedDeviceId,
            monitorDeviceId: monId,
            policy: nextPolicy,
            updatedBy: 'SUPERVISOR (Monitor)',
        });
        if (!res.ok) {
            showToast?.(res.error || 'No se pudo enviar la configuración a caja', 'error');
            return;
        }
        setPolicy(res.policy);
        setPolicyPending(true);
        showToast?.('Reglas enviadas a la caja. Se aplicarán en segundos.', 'success');
    };

    const toggleReviewed = (saleId) => {
        if (!saleId) return;
        setReviewedIds(prev => {
            const next = new Set(prev);
            if (next.has(saleId)) next.delete(saleId);
            else next.add(saleId);
            saveReviewedIds(next);
            return next;
        });
        triggerHaptic?.();
    };

    const isSaleReviewed = useCallback((sale) => {
        if (!sale) return true;
        if (reviewedIds.has(sale.id)) return true;
        // Lo que ya fue aprobado por Supervisor o Admin no requiere doble revisión manual
        return (
            sale.discountAuthMode === 'supervisor_remote' ||
            sale.discountAuthMode === 'admin_pin' ||
            sale.discountAuthMode === 'admin_direct'
        );
    }, [reviewedIds]);

    // Todas las ventas reales con descuento > 0 (en USD o Bs, excluyendo anuladas y cierres)
    const allDiscountedSales = useMemo(() => {
        return (sales || [])
            .filter(s => {
                if (!s) return false;
                if (s.tipo === 'REGISTRO_CIERRE' || s.tipo === 'GASTO_INTERNO' || s.tipo === 'COBRO_DEUDA' || s.tipo === 'APERTURA_CAJA') return false;
                if (s.status === 'ANULADA' || s.anulada === true) return false;
                return Number(s.discountAmountUsd || 0) > 0 || Number(s.discountAmountBs || 0) > 0;
            })
            .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
    }, [sales]);

    // Usar el alcance oficial de turno abierto (coincide 100% con Caja → Turno Activo)
    const activeShiftDiscounted = useMemo(() => {
        const { movements } = getOpenShiftMovements(sales || []);
        const openIds = new Set(movements.map(m => m?.id).filter(Boolean));
        if (openIds.size === 0) {
            return allDiscountedSales.filter(s => !s.cajaCerrada && !s.cierreId);
        }
        return allDiscountedSales.filter(s => openIds.has(s.id));
    }, [sales, allDiscountedSales]);

    // Decisiones aprobadas, rechazadas y canceladas recientes
    const recentDecisions = useMemo(
        () => approvalLog.filter(item =>
            item.decisionStatus === 'approved' ||
            item.decisionStatus === 'rejected' ||
            item.decisionStatus === 'cancelled'
        ),
        [approvalLog]
    );

    // Solo mostrar "Esperando cobro en caja" si fue aprobada hace ≤ 5 min (no cancelada ni vencida)
    // y todavía no aparece cobrada en activeShiftDiscounted.
    const pendingCheckoutApprovals = useMemo(() => {
        const now = Date.now();
        const FIVE_MIN_MS = 5 * 60 * 1000;
        return recentDecisions.filter(dec => {
            if (dec.decisionStatus !== 'approved') return false;
            // Si fue recién aprobada en esta sesión (evento optimista) o hace <= 5 min
            const decidedAtMs = dec.decidedAt ? new Date(dec.decidedAt).getTime() : 0;
            if (decidedAtMs > 0 && Math.abs(now - decidedAtMs) > FIVE_MIN_MS) return false;

            const decTotal = round2(Number(dec.totalUsd || 0));
            const decDisc = round2(Number(dec.discountUsd || 0));
            const alreadyBilled = activeShiftDiscounted.some(s =>
                Math.abs(round2(Number(s.totalUsd || 0)) - decTotal) <= 0.02 &&
                Math.abs(round2(Number(s.discountAmountUsd || 0)) - decDisc) <= 0.02
            );
            return !alreadyBilled;
        });
    }, [recentDecisions, activeShiftDiscounted]);

    const unreviewedActive = useMemo(
        () => activeShiftDiscounted.filter(s => !isSaleReviewed(s)),
        [activeShiftDiscounted, isSaleReviewed]
    );

    const markAllShiftReviewed = () => {
        setReviewedIds(prev => {
            const next = new Set(prev);
            activeShiftDiscounted.forEach(s => s?.id && next.add(s.id));
            saveReviewedIds(next);
            return next;
        });
        showToast?.('Todos los descuentos del turno marcados como revisados', 'success');
        triggerHaptic?.();
    };

    const visibleSales = useMemo(() => {
        if (scope === 'turno') return activeShiftDiscounted;
        if (scope === 'pendientes') return allDiscountedSales.filter(s => !isSaleReviewed(s));
        if (scope === 'historial') return allDiscountedSales.slice(0, 100);
        return [];
    }, [scope, activeShiftDiscounted, allDiscountedSales, isSaleReviewed]);

    // KPIs del turno activo (Bs exacto sumando discountAmountBs de cada venta)
    const shiftTotalDiscountUsd = useMemo(
        () => sumR(activeShiftDiscounted.map(s => Number(s.discountAmountUsd || 0))),
        [activeShiftDiscounted]
    );
    const shiftTotalDiscountBs = useMemo(
        () => sumR(activeShiftDiscounted.map(s => {
            const exactBs = Number(s.discountAmountBs || 0);
            if (exactBs > 0) return exactBs;
            return mulR(Number(s.discountAmountUsd || 0), Number(s.rate || effectiveRate || 1));
        })),
        [activeShiftDiscounted, effectiveRate]
    );
    const shiftGrossSalesUsd = round2(Number(activeShiftMetrics?.totalUsd || 0));
    const shiftGrossBaseUsd = sumR(shiftGrossSalesUsd, shiftTotalDiscountUsd);
    const shiftDiscountPct = shiftGrossBaseUsd > 0
        ? round2(mulR(divR(shiftTotalDiscountUsd, shiftGrossBaseUsd), 100))
        : 0;

    return (
        <div className="space-y-4">
            {/* KPIs del turno activo */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200/70 dark:border-slate-800 shadow-xs">
                    <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">Descontado (Turno)</span>
                    <div className="mt-1 flex items-baseline gap-1.5">
                        <span className="text-xl font-black text-amber-600 dark:text-amber-400 font-outfit">
                            -${shiftTotalDiscountUsd.toFixed(2)}
                        </span>
                    </div>
                    <span className="text-[11px] font-bold text-slate-400 block mt-0.5">
                        -{formatBs(shiftTotalDiscountBs)} Bs
                    </span>
                </div>

                <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200/70 dark:border-slate-800 shadow-xs">
                    <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">Ventas con Desc.</span>
                    <div className="mt-1 flex items-baseline gap-2">
                        <span className="text-xl font-black text-slate-800 dark:text-white font-outfit">
                            {activeShiftDiscounted.length}
                        </span>
                        {unreviewedActive.length > 0 && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
                                {unreviewedActive.length} sin revisar
                            </span>
                        )}
                    </div>
                    <span className="text-[11px] font-semibold text-slate-400 block mt-0.5">
                        En el turno abierto
                    </span>
                </div>

                <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200/70 dark:border-slate-800 shadow-xs">
                    <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">% Sobre Ventas</span>
                    <div className="mt-1">
                        <span className="text-xl font-black text-slate-800 dark:text-white font-outfit">
                            {shiftDiscountPct.toFixed(2)}%
                        </span>
                    </div>
                    <span className="text-[11px] font-semibold text-slate-400 block mt-0.5">
                        Del volumen del turno
                    </span>
                </div>

                <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200/70 dark:border-slate-800 shadow-xs">
                    <div className="flex items-center justify-between">
                        <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">Control en Caja</span>
                        <ShieldCheck size={14} className={policy.requireSupervisorApproval !== false ? 'text-emerald-500' : 'text-amber-500'} />
                    </div>
                    <div className={`mt-1 text-sm font-black font-outfit ${policy.requireSupervisorApproval !== false ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                        {policy.requireSupervisorApproval !== false ? 'Aprobación obligatoria' : 'Sin aprobación previa'}
                    </div>
                    <span className="text-[11px] font-semibold text-slate-400 block mt-0.5">
                        {policy.requireSupervisorApproval !== false ? 'Remoto o PIN Admin al cobrar' : 'Con motivo y alerta al teléfono'}
                    </span>
                </div>
            </div>

            {/* Panel desplegable de Configuración Remota */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 overflow-hidden shadow-xs">
                <button
                    type="button"
                    onClick={() => { setShowConfig(v => !v); triggerHaptic?.(); }}
                    className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
                >
                    <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-xl bg-amber-100 dark:bg-amber-900/40 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                            <SlidersHorizontal size={16} />
                        </div>
                        <div className="min-w-0">
                            <p className="text-xs sm:text-sm font-black text-slate-800 dark:text-white truncate">
                                Configurar Reglas de Descuento
                            </p>
                            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                                {policy.requireSupervisorApproval !== false
                                    ? 'Aprobación obligatoria del Supervisor (remoto o PIN Admin)'
                                    : 'Descuento libre con motivo y alerta al Supervisor'}
                                {policyPending ? ' · Pendiente en caja' : ''}
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                        {loadingPolicy && <RefreshCw size={14} className="animate-spin text-slate-400" />}
                        {showConfig ? <ChevronUp size={18} className="text-slate-400" /> : <ChevronDown size={18} className="text-slate-400" />}
                    </div>
                </button>
                {showConfig && (
                    <div className="px-4 pb-4 pt-2 border-t border-slate-100 dark:border-slate-800">
                        <DiscountPolicySettings
                            mode="monitor"
                            policy={policy}
                            pendingSync={policyPending}
                            onSaveMonitorPolicy={handleSaveMonitorPolicy}
                            showToast={showToast}
                            triggerHaptic={triggerHaptic}
                            primaryDeviceId={pairedDeviceId}
                        />
                    </div>
                )}
            </div>

            {/* Filtros y acción masiva */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 flex-wrap">
                    {[
                        { id: 'turno', label: `Turno Activo (${activeShiftDiscounted.length + pendingCheckoutApprovals.length})` },
                        { id: 'decisiones', label: `Aprob. / Rechazos (${recentDecisions.length})` },
                        { id: 'pendientes', label: `Sin Revisar (${allDiscountedSales.filter(s => !isSaleReviewed(s)).length})` },
                        { id: 'historial', label: `Historial (${allDiscountedSales.length})` },
                    ].map(opt => (
                        <button
                            key={opt.id}
                            type="button"
                            onClick={() => { setScope(opt.id); triggerHaptic?.(); }}
                            className={`px-3 py-1.5 rounded-xl text-xs font-black transition-all ${scope === opt.id
                                ? 'bg-amber-500 text-white shadow-xs'
                                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800'}`}
                        >
                            {opt.label}
                        </button>
                    ))}
                </div>

                {unreviewedActive.length > 0 && (
                    <button
                        type="button"
                        onClick={markAllShiftReviewed}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 hover:bg-emerald-100 transition-colors"
                    >
                        <CheckCheck size={14} /> Marcar turno revisado
                    </button>
                )}
            </div>

            {/* Aprobaciones recién autorizadas esperando que caja finalice el cobro (en Turno Activo) */}
            {scope === 'turno' && pendingCheckoutApprovals.length > 0 && (
                <div className="space-y-2">
                    {pendingCheckoutApprovals.map(dec => (
                        <div
                            key={dec.requestId}
                            className="bg-emerald-50/80 dark:bg-emerald-950/30 rounded-2xl p-3.5 border border-emerald-200 dark:border-emerald-800/60 space-y-1.5"
                        >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-black bg-emerald-600 text-white">
                                        <CheckCircle2 size={11} /> Aprobada · Esperando cobro en caja
                                    </span>
                                    <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-white/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                        {dec.cashierName || 'Cajero'}
                                    </span>
                                </div>
                                <span className="text-xs font-black text-red-600 dark:text-red-400">
                                    -${Number(dec.discountUsd || 0).toFixed(2)} / -{formatBs(dec.discountBs || 0)} Bs
                                </span>
                            </div>
                            {Array.isArray(dec.items) && dec.items.length > 0 && (
                                <div className="flex flex-wrap gap-1.5">
                                    {dec.items.map((it, idx) => (
                                        <span key={idx} className="text-[11px] font-bold px-2 py-0.5 rounded-lg bg-white/90 dark:bg-slate-900/70 text-slate-700 dark:text-slate-200 border border-emerald-200/70 dark:border-emerald-800/40">
                                            {it.qty}x {it.name} (${Number(it.origUsd || 0).toFixed(2)} → ${Number(it.finalUsd || 0).toFixed(2)})
                                        </span>
                                    ))}
                                </div>
                            )}
                            <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                                <span>Aprobado por: <strong className="text-slate-700 dark:text-slate-200">{dec.decidedBy || 'Supervisor'}</strong></span>
                                <span className="font-black text-slate-800 dark:text-white">Total: ${Number(dec.totalUsd || 0).toFixed(2)} · {formatBs(dec.totalBs || 0)} Bs</span>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* Pestaña dedicada: Decisiones (Aprobadas y Rechazadas) */}
            {scope === 'decisiones' ? (
                recentDecisions.length === 0 ? (
                    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/70 dark:border-slate-800 p-8 text-center">
                        <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mx-auto mb-3">
                            <Tag size={22} />
                        </div>
                        <p className="text-sm font-black text-slate-700 dark:text-slate-200">
                            Sin aprobaciones ni rechazos registrados todavía
                        </p>
                        <p className="text-xs text-slate-400 mt-1">
                            Aquí quedarán registradas al instante todas las solicitudes que apruebes o rechaces desde tu teléfono.
                        </p>
                    </div>
                ) : (
                    <div className="space-y-2.5">
                        {recentDecisions.map(dec => {
                            const isApproved = dec.decisionStatus === 'approved';
                            const isCancelled = dec.decisionStatus === 'cancelled';
                            const dt = dec.decidedAt || dec.createdAt;
                            const timeStr = dt ? new Date(dt).toLocaleString('es-VE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
                            return (
                                <div
                                    key={dec.requestId}
                                    className={`bg-white dark:bg-slate-900 rounded-2xl p-3.5 sm:p-4 border space-y-2 ${isApproved
                                        ? 'border-emerald-200 dark:border-emerald-800/60'
                                        : isCancelled
                                            ? 'border-slate-200 dark:border-slate-700 opacity-80'
                                            : 'border-red-200 dark:border-red-800/60'}`}
                                >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div className="flex items-center gap-1.5 flex-wrap">
                                            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-black ${isApproved
                                                ? 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300'
                                                : isCancelled
                                                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                                                    : 'bg-red-100 dark:bg-red-900/50 text-red-700 dark:text-red-300'}`}>
                                                {isApproved ? <CheckCircle2 size={11} /> : <XCircle size={11} />}
                                                {isApproved ? 'Aprobada' : isCancelled ? 'Cancelada por cajero' : 'Rechazada'}
                                            </span>
                                            <span className="text-[11px] font-semibold text-slate-400 inline-flex items-center gap-1">
                                                <Clock size={11} /> {timeStr}
                                            </span>
                                            <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                                {dec.cashierName || 'Cajero'}
                                            </span>
                                        </div>
                                        <div className="text-right">
                                            <span className="text-sm font-black text-red-600 dark:text-red-400 block leading-none">
                                                -${Number(dec.discountUsd || 0).toFixed(2)}
                                            </span>
                                            <span className="text-[10px] font-bold text-slate-400">
                                                -{formatBs(dec.discountBs || 0)} Bs · Total ${Number(dec.totalUsd || 0).toFixed(2)}
                                            </span>
                                        </div>
                                    </div>
                                    {Array.isArray(dec.items) && dec.items.length > 0 && (
                                        <div className="flex flex-wrap gap-1.5">
                                            {dec.items.map((it, idx) => (
                                                <span key={idx} className="text-[11px] font-bold px-2 py-0.5 rounded-lg bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200/70 dark:border-slate-700">
                                                    {it.qty}x {it.name} (${Number(it.origUsd || 0).toFixed(2)} → ${Number(it.finalUsd || 0).toFixed(2)})
                                                </span>
                                            ))}
                                        </div>
                                    )}
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                                        <span>
                                            {isCancelled
                                                ? 'El cajero canceló la solicitud antes de cobrar'
                                                : (
                                                    <>
                                                        {isApproved ? 'Aprobó:' : 'Rechazó:'} <strong className="text-slate-700 dark:text-slate-200">{dec.decidedBy || 'Supervisor'}</strong>
                                                        {!isApproved && dec.rejectReason ? ` · "${dec.rejectReason}"` : ''}
                                                    </>
                                                )}
                                        </span>
                                        {dec.reasonLabel && dec.reasonLabel !== 'Sin motivo' && (
                                            <span className="text-amber-700 dark:text-amber-300 font-semibold">Motivo: {dec.reasonLabel}</span>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )
            ) : visibleSales.length === 0 && pendingCheckoutApprovals.length === 0 ? (
                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/70 dark:border-slate-800 p-8 text-center">
                    <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mx-auto mb-3">
                        <Tag size={22} />
                    </div>
                    <p className="text-sm font-black text-slate-700 dark:text-slate-200">
                        {scope === 'turno'
                            ? 'Sin descuentos en el turno activo'
                            : scope === 'pendientes'
                                ? 'Todos los descuentos han sido revisados'
                                : 'Aún no hay descuentos registrados'}
                    </p>
                    <p className="text-xs text-slate-400 mt-1">
                        Cuando apruebes, rechaces o se cobre un descuento, aparecerá aquí al instante.
                    </p>
                </div>
            ) : visibleSales.length > 0 ? (
                <div className="space-y-2.5">
                    {visibleSales.map(sale => {
                        const discUsd = round2(Number(sale.discountAmountUsd || 0));
                        const totalUsd = round2(Number(sale.totalUsd || 0));
                        const subtotalUsd = round2(Number(sale.cartSubtotalUsd || sumR(totalUsd, discUsd)));
                        const pct = subtotalUsd > 0 ? round2(mulR(divR(discUsd, subtotalUsd), 100)) : 0;
                        const isReviewed = isSaleReviewed(sale);
                        const reasonText = sale.discountReasonLabel || getDiscountReasonLabel(sale.discountReason, sale.discountNote);
                        const cashierName = sale.discountAppliedBy || sale.cajero || sale.usuario || 'Caja';
                        const dateObj = sale.timestamp ? new Date(sale.timestamp) : null;
                        const timeLabel = dateObj && !Number.isNaN(dateObj.getTime())
                            ? dateObj.toLocaleString('es-VE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
                            : '—';

                        return (
                            <div
                                key={sale.id}
                                className={`bg-white dark:bg-slate-900 rounded-2xl p-3.5 sm:p-4 border transition-all ${isReviewed
                                    ? 'border-slate-200/70 dark:border-slate-800 opacity-85'
                                    : 'border-amber-300/80 dark:border-amber-700/60 ring-1 ring-amber-400/20 shadow-xs'}`}
                            >
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div className="space-y-1 min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <span className="text-xs font-black text-slate-800 dark:text-white">
                                                Venta #{sale.saleNumber || '—'}
                                            </span>
                                            <span className="text-[11px] font-semibold text-slate-400 flex items-center gap-1">
                                                <Clock size={11} /> {timeLabel}
                                            </span>
                                            <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                                {cashierName}
                                            </span>
                                            {sale.discountAuthMode === 'supervisor_remote' && (
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-black bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300">
                                                    <ShieldCheck size={11} /> Aprob. Supervisor ({sale.discountApprovedBy || 'Remoto'})
                                                </span>
                                            )}
                                            {sale.discountAuthMode === 'admin_pin' && (
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-black bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300">
                                                    <ShieldCheck size={11} /> PIN: {sale.discountApprovedBy || 'Admin'}
                                                </span>
                                            )}
                                            {sale.discountAuthMode === 'auto_cap' && (
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300">
                                                    <ShieldAlert size={11} /> Autónomo
                                                </span>
                                            )}
                                            {sale.discountAuthMode === 'admin_direct' && (
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300">
                                                    <ShieldCheck size={11} /> Admin
                                                </span>
                                            )}
                                        </div>

                                        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 flex-wrap">
                                            <Tag size={12} className="text-amber-500 shrink-0" />
                                            <span className="truncate">{reasonText}</span>
                                            {(() => {
                                                const discItems = (sale.items || []).filter(i => Number(i?.discountAmountUsd || 0) > 0);
                                                if (discItems.length === 0) return null;
                                                return (
                                                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                                        {discItems.length === 1
                                                            ? discItems[0].name
                                                            : `${discItems.length} artículos`}
                                                    </span>
                                                );
                                            })()}
                                        </div>
                                    </div>

                                    <div className="text-right shrink-0">
                                        <div className="text-sm font-black text-amber-600 dark:text-amber-400 font-outfit">
                                            -${discUsd.toFixed(2)} <span className="text-[11px] font-bold">({pct}%)</span>
                                        </div>
                                        <div className="text-[11px] font-semibold text-slate-400">
                                            ${subtotalUsd.toFixed(2)} → <strong className="text-slate-700 dark:text-slate-200">${totalUsd.toFixed(2)}</strong>
                                        </div>
                                    </div>
                                </div>

                                <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2">
                                    <button
                                        type="button"
                                        onClick={() => { setSelectedSaleDetail?.(sale); triggerHaptic?.(); }}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
                                    >
                                        <Eye size={13} /> Ver factura
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => toggleReviewed(sale.id)}
                                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${isReviewed
                                            ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                                            : 'bg-amber-500 text-white hover:bg-amber-600'}`}
                                    >
                                        <CheckCircle2 size={13} /> {isReviewed ? 'Revisado' : 'Marcar revisado'}
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            ) : null}
        </div>
    );
}
