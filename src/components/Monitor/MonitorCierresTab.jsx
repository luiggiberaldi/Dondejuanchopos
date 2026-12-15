import React, { useMemo, useState, useEffect } from 'react';
import { ArrowLeft, ChevronLeft, X } from 'lucide-react';
import { sumR } from '../../utils/dinero';

const CLOSES_PER_PAGE = 15;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function getCierreReconMeta(cierre) {
    const expectedUsd = cierre?.reconData?.expectedUsd ?? cierre?.reconData?.expectedCashUsd ?? cierre?.totalUsd ?? 0;
    const expectedBs = cierre?.reconData?.expectedBs ?? cierre?.reconData?.expectedCashBs ?? 0;
    const expectedCop = cierre?.reconData?.expectedCop ?? 0;

    const declaredUsd = cierre?.reconData?.declaredUsd ?? cierre?.reconData?.cashUsd ?? null;
    const declaredBs = cierre?.reconData?.declaredBs ?? cierre?.reconData?.cashBs ?? null;
    const declaredCop = cierre?.reconData?.declaredCop ?? cierre?.reconData?.cashCop ?? null;

    const diffUsd = cierre?.reconData?.diffUsd ?? (declaredUsd !== null ? declaredUsd - expectedUsd : null);
    const diffBs = cierre?.reconData?.diffBs ?? (declaredBs !== null ? declaredBs - expectedBs : null);
    const diffCop = cierre?.reconData?.diffCop ?? (declaredCop !== null ? declaredCop - expectedCop : null);

    const isCuadrado = declaredUsd === null || (
        Math.abs(diffUsd ?? 0) <= 0.50 &&
        Math.abs(diffBs ?? 0) <= Math.max(expectedBs * 0.02, 5) &&
        (expectedCop === 0 || Math.abs(diffCop ?? 0) <= Math.max(expectedCop * 0.02, 500))
    );

    const status = declaredUsd === null ? 'sin_declarar' : (isCuadrado ? 'cuadrado' : 'diferencia');
    return {
        expectedUsd,
        expectedBs,
        expectedCop,
        declaredUsd,
        declaredBs,
        declaredCop,
        diffUsd,
        diffBs,
        diffCop,
        isCuadrado,
        status,
    };
}

export default function MonitorCierresTab({ AlertTriangle, ChevronRight, Download, RotateCcw, ShieldCheck, Unlock, exportingCierreId, formatBs, formatTime, getFormattedPaymentMethod, getFormattedSaleCode, getMethodIcon, getPaymentBadgeStyle, getSaleChangeDetails, handleDownloadCierrePDF, handleReopenRemoteShift, registerCloses, selectedCierreId, setSelectedCierreId, setSelectedSaleDetail, shiftStatusInfo, triggerHaptic }) {
    const [mobileShowDetail, setMobileShowDetail] = useState(false);
    const [filterMode, setFilterMode] = useState('all'); // 'all' | 'diferencia' | 'week'
    const [currentPage, setCurrentPage] = useState(1);
    const [confirmReopenCierre, setConfirmReopenCierre] = useState(null);

    const closesWithMeta = useMemo(() => (
        (Array.isArray(registerCloses) ? registerCloses : []).map(c => ({
            cierre: c,
            recon: getCierreReconMeta(c),
        }))
    ), [registerCloses]);

    const diffCount = useMemo(
        () => closesWithMeta.filter(item => item.recon.status === 'diferencia').length,
        [closesWithMeta]
    );

    const filteredCloses = useMemo(() => {
        if (filterMode === 'diferencia') {
            return closesWithMeta.filter(item => item.recon.status === 'diferencia');
        }
        if (filterMode === 'week') {
            const cutoff = Date.now() - SEVEN_DAYS_MS;
            return closesWithMeta.filter(item => {
                const ts = new Date(item.cierre.timestamp || item.cierre.cierreId).getTime();
                return !isNaN(ts) && ts >= cutoff;
            });
        }
        return closesWithMeta;
    }, [closesWithMeta, filterMode]);

    const totalPages = Math.max(1, Math.ceil(filteredCloses.length / CLOSES_PER_PAGE));
    const safePage = Math.min(Math.max(1, currentPage), totalPages);
    const paginatedCloses = useMemo(() => {
        const start = (safePage - 1) * CLOSES_PER_PAGE;
        return filteredCloses.slice(start, start + CLOSES_PER_PAGE);
    }, [filteredCloses, safePage]);

    useEffect(() => {
        setCurrentPage(1);
    }, [filterMode]);

    useEffect(() => {
        if (!Array.isArray(registerCloses) || registerCloses.length === 0) {
            setMobileShowDetail(false);
        }
    }, [registerCloses]);

    const handleSelectCierre = (cierreId) => {
        triggerHaptic?.();
        setSelectedCierreId(cierreId);
        setMobileShowDetail(true);
        if (typeof window !== 'undefined' && window.innerWidth < 1024) {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }
    };

    const latestCierreId = registerCloses[0]?.cierreId ?? null;

    return (
        <div className="pb-20 lg:pb-0">
            {registerCloses.length === 0 ? (
                <div className="py-16 px-6 text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-sm space-y-4 max-w-lg mx-auto flex flex-col items-center">
                    <div className="p-4 bg-slate-50 dark:bg-slate-800/50 text-slate-400 rounded-full">
                        <ShieldCheck size={42} />
                    </div>
                    <div className="space-y-1">
                        <h4 className="text-sm font-black text-slate-800 dark:text-white">Sin cierres registrados</h4>
                        <p className="text-xs text-slate-400 leading-relaxed px-4">
                            Cuando el cajero complete un cierre de caja en el dispositivo principal, aparecerá el arqueo detallado, reporte contable y discrepancias aquí.
                        </p>
                    </div>
                </div>
            ) : (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                    {/* Selector / Lista de Cierres (en móvil se oculta al entrar al detalle) */}
                    <div className={`${mobileShowDetail ? 'hidden lg:block' : 'block'} bg-white dark:bg-slate-900 border border-slate-200/60 dark:border-slate-800 rounded-3xl p-4 sm:p-5 shadow-sm h-fit space-y-3.5`}>
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                                Historial de Cierres ({filteredCloses.length})
                            </span>
                        </div>

                        {/* Filtros rápidos */}
                        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtrar cierres">
                            <button
                                type="button"
                                onClick={() => { triggerHaptic?.(); setFilterMode('all'); }}
                                className={`px-3 py-1.5 rounded-xl text-[11px] font-bold transition-colors cursor-pointer ${
                                    filterMode === 'all'
                                        ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
                                }`}
                            >
                                Todos
                            </button>
                            <button
                                type="button"
                                onClick={() => { triggerHaptic?.(); setFilterMode('diferencia'); }}
                                className={`px-3 py-1.5 rounded-xl text-[11px] font-bold transition-colors flex items-center gap-1.5 cursor-pointer ${
                                    filterMode === 'diferencia'
                                        ? 'bg-amber-600 text-white'
                                        : 'bg-amber-50 text-amber-800 hover:bg-amber-100 dark:bg-amber-950/40 dark:text-amber-300'
                                }`}
                            >
                                <span>Con diferencia</span>
                                {diffCount > 0 && (
                                    <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-black ${
                                        filterMode === 'diferencia'
                                            ? 'bg-white/20 text-white'
                                            : 'bg-amber-200/80 text-amber-900 dark:bg-amber-900/70 dark:text-amber-200'
                                    }`}>
                                        {diffCount}
                                    </span>
                                )}
                            </button>
                            <button
                                type="button"
                                onClick={() => { triggerHaptic?.(); setFilterMode('week'); }}
                                className={`px-3 py-1.5 rounded-xl text-[11px] font-bold transition-colors cursor-pointer ${
                                    filterMode === 'week'
                                        ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
                                }`}
                            >
                                Últimos 7 días
                            </button>
                        </div>

                        {paginatedCloses.length === 0 ? (
                            <div className="py-10 px-4 text-center rounded-2xl bg-slate-50 dark:bg-slate-800/30 border border-slate-100 dark:border-slate-800">
                                <p className="text-xs font-bold text-slate-500 dark:text-slate-400">
                                    {filterMode === 'diferencia'
                                        ? 'No hay cierres con diferencia de caja.'
                                        : 'No hay cierres en los últimos 7 días.'}
                                </p>
                            </div>
                        ) : (
                            <div className="space-y-2 lg:max-h-[600px] lg:overflow-y-auto lg:pr-1">
                                {paginatedCloses.map(({ cierre: c, recon }) => {
                                    const dateObj = new Date(c.timestamp || c.cierreId);
                                    const isValidDate = !isNaN(dateObj.getTime());
                                    const isSelected = selectedCierreId === c.cierreId || (!selectedCierreId && registerCloses[0].cierreId === c.cierreId);
                                    const isExportingThis = exportingCierreId === c.cierreId;
                                    const cashierName = c.cashier?.nombre || 'Cajero';
                                    return (
                                        <div
                                            key={c.cierreId}
                                            role="button"
                                            tabIndex={0}
                                            onClick={() => handleSelectCierre(c.cierreId)}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter' || e.key === ' ') {
                                                    e.preventDefault();
                                                    handleSelectCierre(c.cierreId);
                                                }
                                            }}
                                            className={`w-full text-left p-3.5 rounded-2xl border transition-all flex items-center justify-between gap-2.5 cursor-pointer active:scale-[0.99] ${
                                                isSelected
                                                    ? 'bg-emerald-500/10 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-400'
                                                    : 'bg-slate-50 hover:bg-slate-100 dark:bg-slate-800/40 dark:hover:bg-slate-800/80 border-slate-200/65 dark:border-slate-800/60 text-slate-600 dark:text-slate-300'
                                            }`}
                                        >
                                            <div className="min-w-0 flex-1 space-y-1">
                                                <div className="flex items-center gap-1.5 flex-wrap">
                                                    <span className="text-xs font-black truncate">
                                                        Cierre #{c.cierreNumber || String(c.cierreId).slice(-4)}
                                                    </span>
                                                    <span className={`px-1.5 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wide shrink-0 ${
                                                        recon.status === 'sin_declarar'
                                                            ? 'bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
                                                            : recon.status === 'cuadrado'
                                                                ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400'
                                                                : 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                                                    }`}>
                                                        {recon.status === 'sin_declarar' ? 'Sin declarar' : recon.status === 'cuadrado' ? 'Cuadrado' : 'Diferencia'}
                                                    </span>
                                                </div>
                                                <span className="text-[10px] text-slate-500 dark:text-slate-400 font-semibold block truncate">
                                                    {isValidDate ? `${dateObj.toLocaleDateString()} • ${dateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Fecha no disponible'} · {cashierName}
                                                </span>
                                            </div>
                                            <div className="flex items-center gap-1.5 shrink-0">
                                                <span className="font-outfit text-xs font-black tabular-nums">${c.totalUsd.toFixed(2)}</span>
                                                <button
                                                    type="button"
                                                    onClick={(e) => handleDownloadCierrePDF(c, e)}
                                                    disabled={isExportingThis}
                                                    aria-label={`Descargar PDF de Cierre #${c.cierreNumber || ''}`}
                                                    className="h-11 w-11 flex items-center justify-center rounded-xl text-slate-400 hover:text-emerald-600 hover:bg-emerald-100/60 dark:hover:bg-emerald-950/50 transition-colors disabled:opacity-50 active:scale-95 cursor-pointer"
                                                    title="Descargar PDF de este Cierre"
                                                >
                                                    <Download size={16} className={isExportingThis ? "animate-spin text-emerald-500" : ""} />
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                        {/* Paginación ligera */}
                        {totalPages > 1 && (
                            <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
                                <button
                                    type="button"
                                    disabled={safePage <= 1}
                                    onClick={() => { triggerHaptic?.(); setCurrentPage(p => Math.max(1, p - 1)); }}
                                    className="min-h-[40px] px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                                >
                                    <ChevronLeft size={14} />
                                    <span>Anterior</span>
                                </button>
                                <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 tabular-nums">
                                    Página {safePage} de {totalPages}
                                </span>
                                <button
                                    type="button"
                                    disabled={safePage >= totalPages}
                                    onClick={() => { triggerHaptic?.(); setCurrentPage(p => Math.min(totalPages, p + 1)); }}
                                    className="min-h-[40px] px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                                >
                                    <span>Siguiente</span>
                                    <ChevronRight size={14} />
                                </button>
                            </div>
                        )}
                    </div>

                    {/* Zona de Resumen del Cierre Seleccionado */}
                    <div className={`${mobileShowDetail ? 'block' : 'hidden lg:block'} lg:col-span-2 space-y-6`}>
                        {/* Botón Volver solo en móvil */}
                        <button
                            type="button"
                            onClick={() => { triggerHaptic?.(); setMobileShowDetail(false); }}
                            className="lg:hidden min-h-[44px] px-4 py-2 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-black text-slate-700 dark:text-slate-200 inline-flex items-center gap-2 shadow-xs active:scale-95 cursor-pointer"
                        >
                            <ArrowLeft size={16} />
                            <span>Volver al historial de cierres</span>
                        </button>

                        {(() => {
                            const activeC = registerCloses.find(c => c.cierreId === selectedCierreId) || registerCloses[0];
                            if (!activeC) return null;

                            const {
                                expectedUsd,
                                expectedBs,
                                expectedCop,
                                declaredUsd,
                                declaredBs,
                                declaredCop,
                                diffUsd,
                                diffBs,
                                diffCop,
                                isCuadrado,
                            } = getCierreReconMeta(activeC);

                            const isExportingActive = exportingCierreId === activeC.cierreId;
                            const activeCloseDate = new Date(activeC.timestamp || activeC.cierreId);
                            const isValidActiveDate = !isNaN(activeCloseDate.getTime());
                            const isLatestClose = latestCierreId === activeC.cierreId;
                            const grossBreakdownUsd = activeC.paymentBreakdown.reduce(
                                (sum, [, d]) => sum + (Number(d.totalUsd) || 0),
                                0
                            );

                            return (
                                <div className="space-y-6 animate-fade-in">
                                    {/* Header & Botón de Descarga PDF */}
                                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200/60 dark:border-slate-800 p-4 rounded-3xl shadow-sm">
                                        <div>
                                            <h3 className="text-sm font-black text-slate-800 dark:text-white flex items-center gap-2 flex-wrap">
                                                <span>Cierre #{activeC.cierreNumber || String(activeC.cierreId).slice(-4)}</span>
                                                <span className="text-xs text-slate-400 font-medium">
                                                    ({isValidActiveDate ? `${activeCloseDate.toLocaleDateString()} • ${activeCloseDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Fecha no disponible'})
                                                </span>
                                            </h3>
                                            <p className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">Cajero: {activeC.cashier?.nombre || 'Cajero'}</p>
                                        </div>

                                        <button
                                            type="button"
                                            onClick={(e) => handleDownloadCierrePDF(activeC, e)}
                                            disabled={isExportingActive}
                                            className="min-h-[44px] px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white text-xs font-bold rounded-2xl shadow-sm transition-all flex items-center justify-center gap-2 shrink-0 cursor-pointer disabled:opacity-50"
                                        >
                                            <Download size={15} className={isExportingActive ? "animate-spin" : ""} />
                                            <span>{isExportingActive ? 'Generando PDF...' : 'Descargar PDF del Cierre'}</span>
                                        </button>
                                    </div>

                                    {/* Resumen Principal */}
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                                        <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200/60 dark:border-slate-800 shadow-sm">
                                            <span className="text-[9px] font-black uppercase text-slate-400">Total USD</span>
                                            <strong className="font-outfit text-base sm:text-lg font-black text-slate-800 dark:text-white block mt-1">${activeC.totalUsd.toFixed(2)}</strong>
                                        </div>
                                        <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200/60 dark:border-slate-800 shadow-sm">
                                            <span className="text-[9px] font-black uppercase text-slate-400">Total Bs</span>
                                            <strong className="font-outfit text-base sm:text-lg font-black text-emerald-600 dark:text-emerald-400 block mt-1">{formatBs(activeC.totalBs)} Bs</strong>
                                        </div>
                                        <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200/60 dark:border-slate-800 shadow-sm">
                                            <span className="text-[9px] font-black uppercase text-slate-400">Cajero</span>
                                            <strong className="text-xs font-black text-slate-700 dark:text-slate-200 block truncate mt-1">{activeC.cashier?.nombre || 'Cajero'}</strong>
                                        </div>
                                        <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200/60 dark:border-slate-800 shadow-sm">
                                            <span className="text-[9px] font-black uppercase text-slate-400">Arqueo Físico</span>
                                            <span className={`text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-md inline-block mt-1 ${
                                                declaredUsd === null
                                                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                                                    : isCuadrado
                                                        ? 'bg-emerald-100 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400'
                                                        : 'bg-amber-100 dark:bg-amber-950/30 text-amber-700 dark:text-amber-400 animate-pulse'
                                            }`}>
                                                {declaredUsd === null ? 'Sin Declarar' : isCuadrado ? 'Cuadrado' : 'Diferencia'}
                                            </span>
                                        </div>
                                    </div>

                                    {/* Resumen de Descuentos del Cierre */}
                                    {(() => {
                                        const cierreDiscSales = (activeC.sales || []).filter(
                                            s => s && s.status !== 'ANULADA' && !s.anulada && Number(s.discountAmountUsd || 0) > 0
                                        );
                                        if (cierreDiscSales.length === 0) return null;
                                        const totalDiscUsd = sumR(cierreDiscSales.map(s => Number(s.discountAmountUsd || 0)));
                                        return (
                                            <div className="flex items-center justify-between px-4 py-2.5 bg-amber-50 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-800/50 rounded-2xl text-xs">
                                                <span className="font-bold text-amber-800 dark:text-amber-300">
                                                    Descuentos otorgados en este cierre ({cierreDiscSales.length} {cierreDiscSales.length === 1 ? 'venta' : 'ventas'})
                                                </span>
                                                <strong className="font-outfit font-black text-amber-700 dark:text-amber-300">
                                                    -${totalDiscUsd.toFixed(2)}
                                                </strong>
                                            </div>
                                        );
                                    })()}

                                    {/* Botón de Acción Remota: Reabrir Turno (Solo en el cierre más reciente y si la caja está cerrada) */}
                                    {!shiftStatusInfo.isOpen && isLatestClose && (
                                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-amber-50 dark:bg-amber-950/20 border border-amber-200/60 dark:border-amber-900/40 p-4 rounded-2xl">
                                            <div>
                                                <h4 className="text-xs font-black text-amber-900 dark:text-amber-400">¿Cierre accidental o error de turno?</h4>
                                                <p className="text-[11px] text-amber-700 dark:text-amber-500 font-medium">Reabre este último turno en la caja para continuar registrando ventas en él.</p>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => { triggerHaptic?.(); setConfirmReopenCierre(activeC); }}
                                                className="min-h-[44px] px-4 py-2 bg-amber-600 hover:bg-amber-700 active:scale-95 text-white text-xs font-bold rounded-xl shadow-sm transition-all flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
                                            >
                                                <Unlock size={14} />
                                                Reabrir Turno
                                            </button>
                                        </div>
                                    )}

                                    {/* Arqueo Detallado de Efectivo */}
                                    <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/60 dark:border-slate-800 p-5 shadow-sm">
                                        <h3 className="text-xs font-black text-slate-800 dark:text-white mb-4 uppercase tracking-wider">Cuadre de Efectivo</h3>

                                        {declaredUsd === null ? (
                                            <div className="py-6 px-4 bg-amber-50/50 dark:bg-amber-950/10 border border-amber-100 dark:border-amber-900/30 rounded-2xl text-center">
                                                <AlertTriangle size={24} className="text-amber-500 mx-auto mb-1.5" />
                                                <p className="text-xs font-black text-amber-800 dark:text-amber-400">Cierre sin arqueo físico registrado</p>
                                                <p className="text-[10px] text-slate-500 mt-0.5">El cierre se completó sin declaración física de efectivo en gaveta.</p>
                                            </div>
                                        ) : (
                                            <div className="border border-slate-100 dark:border-slate-800 rounded-2xl overflow-hidden text-xs">
                                                <div className="grid grid-cols-4 gap-2 px-4 py-2 bg-slate-50 dark:bg-slate-850/50 text-[10px] font-black text-slate-400 uppercase border-b border-slate-150 dark:border-slate-800">
                                                    <span>Moneda</span>
                                                    <span className="text-center">Esperado</span>
                                                    <span className="text-center">Declarado</span>
                                                    <span className="text-right">Diferencia</span>
                                                </div>

                                                {/* USD Row */}
                                                <div className="grid grid-cols-4 gap-2 px-4 py-3 border-b border-slate-100 dark:border-slate-800 items-center">
                                                    <span className="font-bold text-slate-700 dark:text-slate-200">Dólares ($)</span>
                                                    <span className="font-outfit font-mono text-slate-400 text-center">${expectedUsd.toFixed(2)}</span>
                                                    <span className="font-outfit font-mono font-black text-slate-700 dark:text-white text-center">${(declaredUsd || 0).toFixed(2)}</span>
                                                    <span className={`font-outfit font-mono font-black text-right ${
                                                        Math.abs(diffUsd ?? 0) <= 0.01 ? 'text-slate-400' : (diffUsd ?? 0) > 0 ? 'text-emerald-600' : 'text-rose-600'
                                                    }`}>
                                                        {(diffUsd ?? 0) > 0.009 ? '+' : ''}{(diffUsd ?? 0) < -0.009 ? '-' : ''}${Math.abs(diffUsd ?? 0).toFixed(2)}
                                                    </span>
                                                </div>

                                                {/* Bs Row */}
                                                <div className="grid grid-cols-4 gap-2 px-4 py-3 border-b border-slate-100 dark:border-slate-800 items-center">
                                                    <span className="font-bold text-slate-700 dark:text-slate-200">Bolívares (Bs)</span>
                                                    <span className="font-outfit font-mono text-slate-400 text-center">{formatBs(expectedBs)} Bs</span>
                                                    <span className="font-outfit font-mono font-black text-slate-700 dark:text-white text-center">{formatBs(declaredBs || 0)} Bs</span>
                                                    <span className={`font-outfit font-mono font-black text-right ${
                                                        Math.abs(diffBs ?? 0) <= 0.05
                                                            ? 'text-slate-400'
                                                            : (diffBs ?? 0) > 0
                                                                ? 'text-emerald-600'
                                                                : 'text-rose-600'
                                                    }`}>
                                                        {(diffBs ?? 0) > 0.05 ? '+' : ''}
                                                        {formatBs(diffBs ?? 0)} Bs
                                                    </span>
                                                </div>

                                                {/* COP Row si aplica */}
                                                {(expectedCop > 0 || (declaredCop !== null && declaredCop > 0)) && (
                                                    <div className="grid grid-cols-4 gap-2 px-4 py-3 items-center">
                                                        <span className="font-bold text-slate-700 dark:text-slate-200">Pesos (COP)</span>
                                                        <span className="font-outfit font-mono text-slate-400 text-center">{Math.round(expectedCop).toLocaleString('es-CO')} COP</span>
                                                        <span className="font-outfit font-mono font-black text-slate-700 dark:text-white text-center">{Math.round(declaredCop || 0).toLocaleString('es-CO')} COP</span>
                                                        <span className={`font-outfit font-mono font-black text-right ${
                                                            Math.abs(diffCop ?? 0) <= 50
                                                                ? 'text-slate-400'
                                                                : (diffCop ?? 0) > 0
                                                                    ? 'text-emerald-600'
                                                                    : 'text-rose-600'
                                                        }`}>
                                                            {(diffCop ?? 0) > 50 ? '+' : ''}
                                                            {Math.round(diffCop ?? 0).toLocaleString('es-CO')} COP
                                                        </span>
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                    </div>

                                    {/* Desglose de Métodos de Pago */}
                                    <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/60 dark:border-slate-800 p-5 shadow-sm">
                                        <h3 className="text-xs font-black text-slate-800 dark:text-white mb-4 uppercase tracking-wider">Desglose de Ingresos</h3>
                                        <div className="space-y-2.5">
                                            {activeC.paymentBreakdown.length === 0 ? (
                                                <div className="py-5 px-4 text-center bg-slate-50 dark:bg-slate-800/20 border border-slate-100 dark:border-slate-800 rounded-2xl">
                                                    <p className="text-xs font-bold text-slate-400">Sin ingresos registrados en este turno.</p>
                                                </div>
                                            ) : (
                                                activeC.paymentBreakdown.map(([methodId, data]) => {
                                                    const IconComp = getMethodIcon(methodId);
                                                    const pct = grossBreakdownUsd > 0 ? Math.round(((Number(data.totalUsd) || 0) / grossBreakdownUsd) * 100) : 0;
                                                    return (
                                                        <div key={methodId} className="flex items-center gap-3 p-3 bg-slate-50 dark:bg-slate-800/30 border border-slate-100 dark:border-slate-800 rounded-2xl">
                                                            <div className="w-8 h-8 bg-white dark:bg-slate-800 border border-slate-150 dark:border-slate-700 rounded-lg flex items-center justify-center text-slate-500 dark:text-slate-400 shrink-0">
                                                                <IconComp size={14} />
                                                            </div>
                                                            <div className="flex-1 min-w-0">
                                                                <div className="flex items-center justify-between text-xs">
                                                                    <span className="font-black text-slate-700 dark:text-slate-200">{data.label}</span>
                                                                    <span className="font-outfit font-black text-slate-800 dark:text-white">${data.totalUsd.toFixed(2)}</span>
                                                                </div>
                                                                <div className="flex items-center justify-between text-[10px] text-slate-400 mt-0.5">
                                                                    <span>{data.count} {data.count === 1 ? 'cobro' : 'cobros'} • {pct}%</span>
                                                                    <span className="font-outfit">{formatBs(data.totalBs)} Bs</span>
                                                                </div>
                                                            </div>
                                                        </div>
                                                    );
                                                })
                                            )}
                                        </div>
                                    </div>

                                    {/* Ventas del Cierre */}
                                    <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/60 dark:border-slate-800 p-6 shadow-sm">
                                        <h3 className="text-xs font-black text-slate-800 dark:text-white mb-4 uppercase tracking-wider">Ventas Cerradas en este Turno</h3>
                                        <div className="space-y-3 lg:max-h-[380px] lg:overflow-y-auto lg:pr-1">
                                            {activeC.sales.length === 0 ? (
                                                <div className="py-8 px-4 text-center bg-slate-50 dark:bg-slate-800/20 border border-slate-100 dark:border-slate-800 rounded-2xl">
                                                    <p className="text-xs font-bold text-slate-400">Sin ventas registradas en este turno.</p>
                                                </div>
                                            ) : (
                                                activeC.sales.slice().sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()).map(sale => {
                                                    const isVoided = sale.status === 'ANULADA';
                                                    return (
                                                        <div
                                                            key={sale.id}
                                                            onClick={() => { triggerHaptic?.(); setSelectedSaleDetail(sale); }}
                                                            className={`p-3.5 border rounded-2xl flex flex-col sm:flex-row justify-between items-start gap-2.5 transition-all duration-200 cursor-pointer active:scale-[0.99] shadow-sm hover:shadow-md group ${
                                                                isVoided
                                                                    ? 'border-rose-200/80 dark:border-rose-900/50 bg-rose-50/40 dark:bg-rose-950/20 opacity-80 hover:bg-rose-50/80 dark:hover:bg-rose-950/40'
                                                                    : 'border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/20 hover:bg-white dark:hover:bg-slate-800/50'
                                                            }`}
                                                        >
                                                            <div className="min-w-0 flex-1 w-full space-y-1">
                                                                <div className="flex items-center justify-between sm:justify-start gap-2">
                                                                    {isVoided ? (
                                                                        <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-400 border border-rose-200 dark:border-rose-900/60 flex items-center gap-1">
                                                                            <AlertTriangle size={9} /> {getFormattedSaleCode(sale)} • ANULADA
                                                                        </span>
                                                                    ) : (
                                                                        <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-100 dark:border-emerald-800/40">
                                                                            {getFormattedSaleCode(sale)}
                                                                        </span>
                                                                    )}
                                                                    <span className="text-[9px] text-slate-400 font-bold">{formatTime(sale.timestamp)}</span>
                                                                    <div className="sm:hidden text-right">
                                                                        <span className={`font-outfit font-black ${isVoided ? 'text-rose-600 dark:text-rose-400 line-through' : 'text-slate-850 dark:text-white'}`}>
                                                                            ${(sale.totalUsd || 0).toFixed(2)}
                                                                        </span>
                                                                    </div>
                                                                </div>
                                                                <p className={`font-black leading-snug break-words pr-1 text-xs ${isVoided ? 'text-slate-600 dark:text-slate-400 line-through' : 'text-slate-850 dark:text-slate-100'}`}>
                                                                    {sale.items?.map(i => `${i.name} (x${i.qty})`).join(', ') || 'Venta de productos'}
                                                                </p>
                                                                <div className="flex items-center justify-between pt-1">
                                                                    <div className="flex gap-2 items-center flex-wrap">
                                                                        <span className={`text-[9px] font-black uppercase px-2 py-0.5 rounded-md ${isVoided ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-400 border border-rose-200/60' : getPaymentBadgeStyle(sale)}`}>
                                                                            {isVoided ? 'ANULADA' : getFormattedPaymentMethod(sale)}
                                                                        </span>
                                                                        {!isVoided && (() => {
                                                                            const { changeUsd, changeBs, hasChange } = getSaleChangeDetails(sale);
                                                                            if (!hasChange) return null;
                                                                            return (
                                                                                <span className="text-[9px] font-black uppercase px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800 flex items-center gap-1 shadow-xs">
                                                                                    <RotateCcw size={9} />
                                                                                    Vuelto: {changeUsd > 0 ? `$${changeUsd.toFixed(2)}` : `${formatBs(changeBs)} Bs`}
                                                                                </span>
                                                                            );
                                                                        })()}
                                                                        {sale.clientName && (
                                                                            <span className="text-[9px] text-slate-500 dark:text-slate-400 font-bold">• {sale.clientName}</span>
                                                                        )}
                                                                    </div>
                                                                    <span className={`text-[9px] font-black flex items-center gap-0.5 group-hover:translate-x-0.5 transition-transform ${isVoided ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                                                                        Ver detalle <ChevronRight size={11} />
                                                                    </span>
                                                                </div>
                                                            </div>
                                                            <div className="hidden sm:block text-right shrink-0 space-y-0.5">
                                                                <span className={`font-outfit font-black block ${isVoided ? 'text-rose-600 dark:text-rose-400 line-through' : 'text-slate-850 dark:text-white'}`}>
                                                                    ${(sale.totalUsd || 0).toFixed(2)}
                                                                </span>
                                                                <span className={`font-outfit text-[9px] block ${isVoided ? 'text-rose-400/80 line-through' : 'text-slate-400'}`}>
                                                                    {formatBs(sale.totalBs || 0)} Bs
                                                                </span>
                                                            </div>
                                                        </div>
                                                    );
                                                })
                                            )}
                                        </div>
                                    </div>
                                </div>
                            );
                        })()}
                    </div>
                </div>
            )}

            {/* Modal de Confirmación Explícita para Reabrir Turno */}
            {confirmReopenCierre && (
                <div
                    className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm animate-fade-in"
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="reopen-shift-title"
                    onClick={() => setConfirmReopenCierre(null)}
                >
                    <div
                        className="w-full max-w-sm rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-2xl space-y-4"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex items-start justify-between gap-3">
                            <div className="flex items-center gap-2.5">
                                <div className="w-10 h-10 rounded-2xl bg-amber-100 dark:bg-amber-950/50 text-amber-700 dark:text-amber-400 flex items-center justify-center shrink-0">
                                    <Unlock size={18} />
                                </div>
                                <h3 id="reopen-shift-title" className="text-sm font-black text-slate-900 dark:text-white">
                                    ¿Reabrir Cierre #{confirmReopenCierre.cierreNumber || String(confirmReopenCierre.cierreId).slice(-4)}?
                                </h3>
                            </div>
                            <button
                                type="button"
                                aria-label="Cerrar"
                                onClick={() => setConfirmReopenCierre(null)}
                                className="h-9 w-9 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 flex items-center justify-center cursor-pointer"
                            >
                                <X size={16} />
                            </button>
                        </div>

                        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                            La caja volverá a abrir este turno y las nuevas ventas se sumarán dentro de él. Úsalo solo si se cerró por error.
                        </p>

                        <div className="flex flex-col-reverse sm:flex-row gap-2 pt-1">
                            <button
                                type="button"
                                onClick={() => setConfirmReopenCierre(null)}
                                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-2xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                            >
                                Dejar cerrado
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    const targetId = confirmReopenCierre.cierreId;
                                    setConfirmReopenCierre(null);
                                    handleReopenRemoteShift(targetId);
                                }}
                                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-2xl bg-amber-600 hover:bg-amber-700 text-xs font-black text-white shadow-sm cursor-pointer"
                            >
                                Sí, reabrir turno
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
