import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
    Percent, CheckCircle2, Eye, SlidersHorizontal, ChevronDown, ChevronUp,
    ShieldCheck, ShieldAlert, Clock, RefreshCw, Tag, CheckCheck,
} from 'lucide-react';
import { round2, sumR, mulR, divR } from '../../utils/dinero';
import { formatBs } from '../../utils/calculatorUtils';
import {
    DEFAULT_DISCOUNT_POLICY,
    getDiscountReasonLabel,
} from '../../utils/discountPolicy';
import {
    enqueueDiscountPolicyFromMonitor,
    fetchLatestDiscountPolicy,
} from '../../utils/discountPolicySync';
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
    const [scope, setScope] = useState('turno'); // 'turno' | 'historial' | 'pendientes'
    const [showConfig, setShowConfig] = useState(false);
    const [policy, setPolicy] = useState(DEFAULT_DISCOUNT_POLICY);
    const [policyPending, setPolicyPending] = useState(false);
    const [loadingPolicy, setLoadingPolicy] = useState(false);
    const [reviewedIds, setReviewedIds] = useState(() => loadReviewedIds());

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

    useEffect(() => {
        refreshPolicy();
    }, [refreshPolicy]);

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

    // Todas las ventas reales con descuento > 0 (excluyendo anuladas y cierres)
    const allDiscountedSales = useMemo(() => {
        return (sales || [])
            .filter(s => {
                if (!s) return false;
                if (s.tipo === 'REGISTRO_CIERRE' || s.tipo === 'GASTO_INTERNO' || s.tipo === 'COBRO_DEUDA' || s.tipo === 'APERTURA_CAJA') return false;
                if (s.status === 'ANULADA' || s.anulada === true) return false;
                return Number(s.discountAmountUsd || 0) > 0;
            })
            .sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
    }, [sales]);

    const activeShiftDiscounted = useMemo(
        () => allDiscountedSales.filter(s => !s.cajaCerrada && !s.cierreId),
        [allDiscountedSales]
    );

    const unreviewedActive = useMemo(
        () => activeShiftDiscounted.filter(s => !reviewedIds.has(s.id)),
        [activeShiftDiscounted, reviewedIds]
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
        if (scope === 'pendientes') return allDiscountedSales.filter(s => !reviewedIds.has(s.id));
        return allDiscountedSales.slice(0, 100);
    }, [scope, activeShiftDiscounted, allDiscountedSales, reviewedIds]);

    // KPIs del turno activo
    const shiftTotalDiscountUsd = useMemo(
        () => sumR(activeShiftDiscounted.map(s => Number(s.discountAmountUsd || 0))),
        [activeShiftDiscounted]
    );
    const shiftTotalDiscountBs = useMemo(
        () => mulR(shiftTotalDiscountUsd, effectiveRate || 1),
        [shiftTotalDiscountUsd, effectiveRate]
    );
    const shiftGrossSalesUsd = round2(Number(activeShiftMetrics?.totalUsd || 0));
    const shiftGrossBaseUsd = sumR(shiftGrossSalesUsd, shiftTotalDiscountUsd);
    const shiftDiscountPct = shiftGrossBaseUsd > 0
        ? round2(mulR(divR(shiftTotalDiscountUsd, shiftGrossBaseUsd), 100))
        : 0;
    const capPct = policy.maxUsdPerShift > 0
        ? Math.min(100, round2(mulR(divR(shiftTotalDiscountUsd, policy.maxUsdPerShift), 100)))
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
                        <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">Tope Turno Cajero</span>
                        <span className="text-[10px] font-black text-amber-600 dark:text-amber-400">{capPct}%</span>
                    </div>
                    <div className="mt-1 text-sm font-black text-slate-800 dark:text-white font-outfit">
                        ${shiftTotalDiscountUsd.toFixed(2)} / ${Number(policy.maxUsdPerShift || 0).toFixed(2)}
                    </div>
                    <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden mt-2">
                        <div
                            className={`h-full rounded-full transition-all ${capPct >= 90 ? 'bg-rose-500' : 'bg-amber-500'}`}
                            style={{ width: `${capPct}%` }}
                        />
                    </div>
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
                                Configurar Reglas y Topes de Descuento
                            </p>
                            <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 truncate">
                                {policy.enabledForCashier
                                    ? `Cajero: máx ${policy.maxPercentPerSale}% / $${Number(policy.maxUsdPerSale).toFixed(2)} venta · $${Number(policy.maxUsdPerShift).toFixed(2)} turno`
                                    : 'Descuentos autónomos desactivados (todo con PIN Admin)'}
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
                <div className="flex items-center gap-1.5">
                    {[
                        { id: 'turno', label: `Turno Activo (${activeShiftDiscounted.length})` },
                        { id: 'pendientes', label: `Sin Revisar (${allDiscountedSales.filter(s => !reviewedIds.has(s.id)).length})` },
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

            {/* Lista de descuentos otorgados */}
            {visibleSales.length === 0 ? (
                <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/70 dark:border-slate-800 p-8 text-center">
                    <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mx-auto mb-3">
                        <Percent size={22} />
                    </div>
                    <p className="text-sm font-black text-slate-700 dark:text-slate-200">
                        {scope === 'turno'
                            ? 'Sin descuentos en el turno activo'
                            : scope === 'pendientes'
                                ? 'Todos los descuentos han sido revisados'
                                : 'Aún no hay descuentos registrados'}
                    </p>
                    <p className="text-xs text-slate-400 mt-1">
                        Cada vez que caja aplique un descuento recibirás una alerta push y aparecerá aquí al instante.
                    </p>
                </div>
            ) : (
                <div className="space-y-2.5">
                    {visibleSales.map(sale => {
                        const discUsd = round2(Number(sale.discountAmountUsd || 0));
                        const totalUsd = round2(Number(sale.totalUsd || 0));
                        const subtotalUsd = round2(Number(sale.cartSubtotalUsd || sumR(totalUsd, discUsd)));
                        const pct = subtotalUsd > 0 ? round2(mulR(divR(discUsd, subtotalUsd), 100)) : 0;
                        const isReviewed = reviewedIds.has(sale.id);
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
            )}
        </div>
    );
}
