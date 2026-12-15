import React, { useState } from 'react';
import { Clock, Send, Ban, ChevronDown, ChevronUp, Trash2, Shuffle, Recycle, Receipt, Printer, LockIcon, CornerDownLeft, Smartphone, HandCoins, Ticket, HeartHandshake } from 'lucide-react';
import { formatBs, formatCop } from '../../utils/calculatorUtils';
import { getChangeLedger, getChangeDisplayParts } from '../../utils/changeLedger';
import { getPaymentLabel, getPaymentMethod, PAYMENT_ICONS, toTitleCase, getPaymentIcon } from '../../config/paymentMethods';
import EmptyState from '../EmptyState';
import { printerSerial } from '../../services/PrinterSerial';
import { showToast } from '../Toast';
import CasheaIcon from '../CasheaIcon';
import { usePagination } from '../../hooks/usePagination';
import PaginationBar from '../PaginationBar';
import { isRecyclableSale } from '../../utils/voidSaleProcessor';

export default function SalesHistory({
    recentSales,
    bcvRate,
    totalSalesCount,
    onVoidSale,
    onShareWhatsApp,
    onDownloadPDF,
    onOpenDeleteModal,
    onRequestClientForTicket,
    onRecycleSale,
    onPrintTicket,
    isAdmin,
    copEnabled,
    copPrimary,
    tasaCop,
    selectedChartDate,
    onClearDateFilter,
}) {
    const [expandedSaleId, setExpandedSaleId] = useState(null);
    const [printingId, setPrintingId] = useState(null);

    const {
        currentPage,
        totalPages,
        paginatedItems: paginatedSales,
        goNext,
        goPrev,
        hasNext,
        hasPrev,
        startIndex,
        endIndex,
        totalItems,
    } = usePagination(recentSales, 10);

    const handleThermalPrint = async (e, sale) => {
        e.stopPropagation();
        if (!printerSerial.isSupported()) {
            showToast('Tu navegador no soporta impresoras seriales. Usa Chrome o Edge.', 'error');
            return;
        }
        try {
            if (!printerSerial.isConnected()) {
                const connected = await printerSerial.connect();
                if (!connected) return;
            }
            setPrintingId(sale.id);
            await printerSerial.printTicket(sale, bcvRate);
            showToast('Ticket impreso correctamente', 'success');
        } catch (err) {
            showToast('Error al imprimir: ' + (err.message || 'desconocido'), 'error');
        } finally {
            setPrintingId(null);
        }
    };

    if (recentSales.length === 0) {
        return (
            <div className="mb-20 mt-4">
                <EmptyState
                    icon={Receipt}
                    title="Aún no hay ventas"
                    description="Las ventas recientes aparecerán aquí una vez que comiences a facturar."
                />
            </div>
        );
    }

    return (
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-100 dark:border-slate-800 shadow-sm mb-20">
            <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-bold text-slate-400 uppercase flex items-center gap-1">
                    <Clock size={12} /> Historial de Ventas
                </h3>
                <div className="flex items-center gap-2">
                    {selectedChartDate && (
                        <button
                            onClick={onClearDateFilter}
                            className="text-[10px] text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded-full font-bold flex items-center gap-1 border border-amber-200/50 hover:bg-amber-100 transition-colors cursor-pointer"
                            title="Quitar filtro de fecha"
                        >
                            <span>Día: {new Date(selectedChartDate + 'T00:00:00').toLocaleDateString('es-ES', {day: 'numeric', month: 'short'})}</span>
                            <span className="font-extrabold text-amber-800 dark:text-amber-500">×</span>
                        </button>
                    )}
                    <span className="text-[10px] text-slate-400 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-full">{totalSalesCount} histórico</span>
                    {isAdmin && (
                        <button
                            onClick={onOpenDeleteModal}
                            className="text-slate-300 hover:text-red-500 transition-colors bg-slate-50 hover:bg-red-50 p-1.5 rounded-lg"
                            title="Borrar historial"
                        >
                            <Trash2 size={14} />
                        </button>
                    )}
                </div>
            </div>
            <div className="space-y-3">
                {paginatedSales.map(s => {
                    const d = new Date(s.timestamp);
                    const hasCashea = (s.payments && s.payments.some(p => 
                        (p.methodId && p.methodId.toLowerCase().includes('cashea')) || 
                        (p.methodLabel && p.methodLabel.toLowerCase().includes('cashea')) || 
                        p.isCashea
                    )) || (s.casheaUsd > 0) || (s.tipo === 'VENTA_CASHEA');

                    let methodLabel = 'Efectivo';
                    let PayMethodIcon = PAYMENT_ICONS['efectivo_bs'];

                    if (s.tipo === 'VENTA_FIADA') {
                        methodLabel = 'Por Cobrar';
                        PayMethodIcon = Clock;
                    } else if (s.payments && s.payments.length > 1) {
                        methodLabel = hasCashea ? 'Mixto (Cashea)' : 'Pago Mixto';
                        PayMethodIcon = Shuffle;
                    } else if (s.tipo === 'VENTA_CASHEA' || hasCashea) {
                        methodLabel = 'Cashea';
                        PayMethodIcon = Smartphone;
                    } else if (s.payments && s.payments.length === 1) {
                        methodLabel = toTitleCase(s.payments[0].methodLabel);
                        const m = getPaymentMethod(s.payments[0].methodId);
                        if (m) PayMethodIcon = getPaymentIcon(m.id) || m.Icon || null;
                    } else if (s.paymentMethod) {
                        const m = getPaymentMethod(s.paymentMethod);
                        if (m) {
                            methodLabel = toTitleCase(m.label);
                            PayMethodIcon = getPaymentIcon(m.id) || m.Icon || null;
                        }
                    }

                    const isCanceled = s.status === 'ANULADA';
                    const isExpanded = expandedSaleId === s.id;
                    const changeLedger = getChangeLedger(s, bcvRate);
                    const formatChangePart = (part) => getChangeDisplayParts(
                        part,
                        { physical: part.kind === 'delivered' },
                    ).map(({ currency, amount }) => currency === 'BS'
                        ? `Bs ${formatBs(amount)}`
                        : currency === 'COP'
                            ? `COP ${formatCop(amount)}`
                            : `$${amount.toFixed(2)}`
                    ).join(' · ') || '—';

                    const isExpense = s.tipo === 'GASTO_INTERNO' || s.tipo === 'PAGO_PROVEEDOR' || (s.totalBs < 0 || s.totalUsd < 0 || s.totalCop < 0);
                    const effectiveRate = s.rate || bcvRate || 1;
                    const isBsMovement = s.currency === 'BS' || (!s.currency && (s.totalUsd === 0 || !s.totalUsd) && s.totalBs !== 0);
                    const isCopMovement = s.currency === 'COP' || (!s.currency && (s.totalUsd === 0 || !s.totalUsd) && s.totalCop !== 0);
                    const amountColorClass = isCanceled
                        ? 'text-slate-400'
                        : isExpense
                            ? 'text-red-500 dark:text-red-400'
                            : copEnabled && copPrimary
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-slate-800 dark:text-white';

                    return (
                        <div key={s.id} className={`rounded-xl border transition-all ${isCanceled ? 'bg-red-50/50 border-red-100/50 dark:bg-red-900/10 dark:border-red-900/20' : 'bg-slate-50 dark:bg-slate-800/50 border-slate-200/60 dark:border-slate-700/60'} overflow-hidden`}>
                            <div
                                className="flex items-center gap-3 p-3 cursor-pointer select-none active:bg-slate-100 dark:active:bg-slate-800"
                                onClick={() => setExpandedSaleId(isExpanded ? null : s.id)}
                            >
                                <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                                    isCanceled 
                                        ? 'bg-red-100 opacity-50' 
                                        : hasCashea
                                            ? 'bg-purple-150 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-800'
                                            : 'bg-white dark:bg-slate-700 shadow-sm'
                                }`}>
                                    {isCanceled ? (
                                        <Ban size={20} className="text-red-400" />
                                    ) : (s.tipo === 'VENTA_CASHEA' || (hasCashea && !(s.payments && s.payments.length > 1))) ? (
                                        <CasheaIcon size={24} />
                                    ) : PayMethodIcon ? (
                                        <PayMethodIcon size={20} className="text-slate-500 dark:text-slate-400" />
                                    ) : (
                                        <span className="text-xl">💵</span>
                                    )}
                                </div>
                                <div className="flex-1 min-w-0">
                                    <p className={`text-sm font-bold flex items-center gap-1.5 truncate ${isCanceled ? 'line-through text-slate-400' : 'text-slate-800 dark:text-slate-200'}`}>
                                        {s.customerName || 'Consumidor Final'} 
                                        {s.tipo === 'VENTA_FIADA' && <span className="text-[9px] bg-amber-100 text-amber-600 px-1 rounded uppercase font-black">Fiado</span>}
                                        {hasCashea && <span className="text-[9px] bg-purple-100 dark:bg-purple-900/40 text-purple-600 dark:text-purple-400 px-1.5 py-0.5 rounded uppercase font-black flex items-center gap-0.5"><CasheaIcon size={10} /> Cashea</span>}
                                        {Number(s.discountAmountUsd || 0) > 0 && (
                                            <span className="text-[9px] bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 px-1.5 py-0.5 rounded uppercase font-black">
                                                Desc -${Number(s.discountAmountUsd).toFixed(2)}
                                            </span>
                                        )}
                                        {(changeLedger.owed.usd > 0.009 || changeLedger.owed.bs > 0.009) && <span className="text-[9px] bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 px-1.5 py-0.5 rounded uppercase font-black">Vuelto Fuera</span>}
                                        {(changeLedger.wallet.usd > 0.009 || changeLedger.wallet.bs > 0.009) && <span className="text-[9px] bg-sky-100 dark:bg-sky-900/40 text-sky-700 dark:text-sky-300 px-1.5 py-0.5 rounded uppercase font-black">Abono</span>}
                                        {(changeLedger.voucher.usd > 0.009 || changeLedger.voucher.bs > 0.009) && <span className="text-[9px] bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 px-1.5 py-0.5 rounded uppercase font-black">Voucher</span>}
                                    </p>
                                    <p className="text-[11px] text-slate-500 flex items-center gap-1">
                                        {s.saleNumber && <span className="font-black text-slate-400">#{String(s.saleNumber).padStart(7, '0')}</span>}
                                        {s.saleNumber && <span>·</span>}
                                        <span>{d.toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' })}</span> ·
                                        <span>{methodLabel}</span>
                                    </p>
                                </div>
                                <div className="text-right shrink-0">
                                    {isBsMovement ? (
                                        <>
                                            <p className={`text-sm font-black ${amountColorClass}`}>
                                                Bs {formatBs(s.totalBs)}
                                            </p>
                                            {effectiveRate > 0 && (
                                                <p className="text-[10px] font-medium text-slate-400">
                                                    ≈ {s.totalBs < 0 ? '-' : ''}${Math.abs(s.totalBs / effectiveRate).toFixed(2)}
                                                </p>
                                            )}
                                        </>
                                    ) : isCopMovement ? (
                                        <>
                                            <p className={`text-sm font-black ${amountColorClass}`}>
                                                {formatCop(s.totalCop)} COP
                                            </p>
                                            {tasaCop > 0 && (
                                                <p className="text-[10px] font-medium text-slate-400">
                                                    ≈ {s.totalCop < 0 ? '-' : ''}${Math.abs(s.totalCop / tasaCop).toFixed(2)}
                                                </p>
                                            )}
                                        </>
                                    ) : (
                                        <>
                                            <p className={`text-sm font-black ${amountColorClass}`}>
                                                {copEnabled && copPrimary
                                                    ? `${formatCop((s.totalUsd || 0) * tasaCop)} COP`
                                                    : `$${(s.totalUsd || 0).toFixed(2)}`}
                                            </p>
                                            {copEnabled && tasaCop > 0 && (
                                                <p className="text-[10px] font-medium">
                                                    {copPrimary
                                                        ? <><span className="text-slate-500 dark:text-slate-400">${(s.totalUsd || 0).toFixed(2)}</span><span className="text-slate-300 mx-0.5">|</span></>
                                                        : <><span className="text-amber-600 dark:text-amber-400">{formatCop((s.totalUsd || 0) * tasaCop)} COP</span><span className="text-slate-300 mx-0.5">|</span></>}
                                                    <span className="text-brand dark:text-brand">{formatBs((s.totalBs || (s.totalUsd || 0) * (s.rate || bcvRate)))} Bs</span>
                                                </p>
                                            )}
                                        </>
                                    )}
                                    <div className="flex justify-end mt-0.5">
                                        {isExpanded ? <ChevronUp size={14} className="text-slate-400" /> : <ChevronDown size={14} className="text-slate-400" />}
                                    </div>
                                </div>
                            </div>

                            {/* Expanded details */}
                            {isExpanded && (
                                <div className="px-3 pb-3 pt-1 border-t border-slate-200 dark:border-slate-700/50 text-sm animate-in fade-in slide-in-from-top-1">
                                    {s.items && s.items.length > 0 ? (
                                        <div className="space-y-1 mb-3 pt-2">
                                            <p className="text-[10px] font-bold uppercase text-slate-400 tracking-wider mb-1">Productos ({s.items.length})</p>
                                            {s.items.map((item, i) => {
                                                const isBsItem = ((!item.priceUsd || item.priceUsd === 0) && item.costBs != null && item.costBs !== 0) || (isBsMovement && (!item.priceUsd || item.priceUsd === 0));
                                                const itemBsVal = (item.costBs != null && item.costBs !== 0) ? item.costBs : ((s.totalBs || 0) / (item.qty || 1));

                                                return (
                                                <div key={i} className="mb-1.5 last:mb-0">
                                                    <div className={`flex justify-between items-center text-xs ${isCanceled ? 'text-slate-400 line-through' : 'text-slate-600 dark:text-slate-300'}`}>
                                                        <span className="truncate pr-2">
                                                            {item.isWeight ? `${item.qty.toFixed(3)}kg` : `${item.qty}u`} {item.name}
                                                            {(item.isWeight || item.qty !== 1) && (
                                                                <span className="text-[10px] text-slate-400 font-normal ml-1">
                                                                    ({item.isWeight ? '' : 'c/u '}
                                                                    {isBsItem
                                                                        ? `Bs ${formatBs(itemBsVal)}`
                                                                        : copEnabled && copPrimary && tasaCop > 0 
                                                                            ? `${formatCop(item.priceCop || Math.round(item.priceUsd * tasaCop))} COP` 
                                                                            : `$${item.priceUsd.toFixed(2)}`})
                                                                </span>
                                                            )}
                                                        </span>
                                                        <span className="font-medium text-right shrink-0">
                                                            {isBsItem ? (
                                                                <>
                                                                    <span className={isExpense ? 'text-red-500 dark:text-red-400' : ''}>
                                                                        Bs {formatBs(itemBsVal * item.qty)}
                                                                    </span>
                                                                    {effectiveRate > 0 && (
                                                                        <span className="text-slate-400 font-normal ml-1">
                                                                            · {itemBsVal < 0 ? '-' : ''}${Math.abs((itemBsVal * item.qty) / effectiveRate).toFixed(2)}
                                                                        </span>
                                                                    )}
                                                                </>
                                                            ) : (
                                                                <>
                                                                    {copEnabled && copPrimary
                                                                        ? <span className="text-amber-600 dark:text-amber-400">{formatCop((item.priceCop || Math.round(item.priceUsd * tasaCop)) * item.qty)} COP</span>
                                                                        : <span>${(item.priceUsd * item.qty).toFixed(2)}</span>}
                                                                    {copEnabled && tasaCop > 0
                                                                        ? <span className="text-slate-400 font-normal ml-1">
                                                                            {copPrimary
                                                                                ? <>${(item.priceUsd * item.qty).toFixed(2)} · <span className="text-brand dark:text-brand">{formatBs(item.priceUsd * item.qty * (s.rate || bcvRate))} Bs</span></>
                                                                                : <>{formatCop((item.priceCop || Math.round(item.priceUsd * tasaCop)) * item.qty)} COP · <span className="text-brand dark:text-brand">{formatBs(item.priceUsd * item.qty * (s.rate || bcvRate))} Bs</span></>}
                                                                          </span>
                                                                        : <span className="text-slate-400 font-normal ml-1">· {formatBs(item.priceUsd * item.qty * (s.rate || bcvRate))} Bs</span>}
                                                                </>
                                                            )}
                                                        </span>
                                                    </div>

                                                    {/* Desglose de artículos específicos del combo */}
                                                    {((item.isModular && item.modularSelections?.length > 0) || (item.isCombo && item.comboItems?.length > 0) || (item.selectedModularItems?.length > 0)) && (
                                                        <div className="pl-3 mt-0.5 border-l-2 border-purple-400 dark:border-purple-600 space-y-0.5 ml-1">
                                                            {(item.modularSelections || item.selectedModularItems || item.comboItems || []).map((sub, sIdx) => {
                                                                const subName = sub.productName || sub.name || sub.productId;
                                                                const subQty = sub.qty || sub.quantity || 1;
                                                                return (
                                                                    <div key={sIdx} className="text-[10px] font-semibold text-purple-700 dark:text-purple-300 leading-tight">
                                                                        ↳ {subQty}x {subName}
                                                                    </div>
                                                                );
                                                            })}
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                    ) : (
                                        <p className="text-xs text-slate-400 mb-3 pt-2">Pago de Deudas (Sin productos)</p>
                                    )}

                                    {s.payments && s.payments.length > 0 && (
                                        <div className="space-y-1 mb-3 pt-2 border-t border-dashed border-slate-200 dark:border-slate-700/50">
                                            <p className="text-[10px] font-bold uppercase text-slate-400 tracking-wider mb-1">Detalle de Pago</p>
                                            {s.payments.map((p, i) => {
                                                const pIsCop = p.currency === 'COP';
                                                const isBs = !pIsCop && (p.currency ? p.currency !== 'USD' : (p.methodId?.includes('_bs') || p.methodId === 'pago_movil'));
                                                const val = pIsCop
                                                    ? 'COP ' + (p.amountInput || (p.amountUsd * (s.tasaCop || tasaCop || 1))).toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                                                    : isBs
                                                    ? 'Bs ' + formatBs(p.amountBs || (p.amountUsd * (s.rate || bcvRate)))
                                                    : `$${(p.amountUsd || 0).toFixed(2)}`;
                                                
                                                const isCashea = p.methodId === 'cashea';
                                                
                                                return (
                                                    <div key={i} className={`flex justify-between items-center text-xs ${isCanceled ? 'text-slate-400 line-through' : isCashea ? 'text-purple-650 dark:text-purple-400 font-bold' : 'text-slate-600 dark:text-slate-350'}`}>
                                                        <span className="flex items-center gap-1.5">
                                                            {isCashea && <CasheaIcon size={12} />}
                                                            {p.methodLabel || 'Pago'}
                                                        </span>
                                                        <span className="font-semibold">{val} {p.methodId !== 'cashea' && p.amountUsd > 0 && <span className="text-[10px] font-normal text-slate-450">(${(p.amountUsd || 0).toFixed(2)})</span>}</span>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}

                                    {Number(s.discountAmountUsd || 0) > 0 && (
                                        <div className="mb-2 px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-800/50 flex flex-wrap items-center justify-between gap-1 text-[11px]">
                                            <span className="font-bold text-amber-800 dark:text-amber-300">
                                                Descuento{s.discountReasonLabel ? ` · ${s.discountReasonLabel}` : ''}
                                                {s.discountApprovedBy ? ` (PIN: ${s.discountApprovedBy})` : ''}
                                            </span>
                                            <span className="font-black text-amber-700 dark:text-amber-300">
                                                -${Number(s.discountAmountUsd).toFixed(2)}
                                                {Number(s.discountAmountBs || 0) > 0 ? ` (-Bs ${formatBs(s.discountAmountBs)})` : ''}
                                            </span>
                                        </div>
                                    )}

                                    <div className="flex justify-between text-[10px] font-medium text-slate-400 bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-lg p-2 mb-3">
                                        <div className="flex flex-col gap-0.5">
                                            <span>Ref: {formatBs(s.totalBs)} Bs @ {formatBs(s.rate || bcvRate)}</span>
                                            {s.tasaCop > 0 && <span>COP: {(s.totalCop || (s.totalUsd * s.tasaCop)).toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} @ {s.tasaCop}</span>}
                                        </div>
                                        {s.casheaUsd > 0 && (
                                            <div className="flex flex-col gap-0.5 self-start mt-0.5">
                                                <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-bold px-1.5 py-0.5 rounded-md border border-slate-200 dark:border-slate-700 text-[10px]">
                                                    <span>💵 Inicial: ${((s.totalUsd || 0) - (s.casheaUsd || 0)).toFixed(2)}</span>
                                                </div>
                                                <div className="flex items-center gap-1 bg-purple-50 dark:bg-purple-900/20 text-purple-700 dark:text-purple-300 font-bold px-1.5 py-0.5 rounded-md border border-purple-200 dark:border-purple-800/40 text-[10px]">
                                                    <span className="flex items-center gap-1"><CasheaIcon size={10} /> Financia Cashea: ${s.casheaUsd.toFixed(2)}</span>
                                                </div>
                                            </div>
                                        )}
                                        {(changeLedger.donated.usd > 0.009 || changeLedger.donated.bs > 0.009) && (
                                            <div className="flex items-center gap-1.5 self-start mt-0.5 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-extrabold px-2 py-1 rounded-md border border-emerald-300 dark:border-emerald-700 text-[11px]">
                                                <HeartHandshake size={14} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                                                <span>Vuelto Cedido/Donado: {formatChangePart(changeLedger.donated)}</span>
                                            </div>
                                        )}
                                        {(changeLedger.owed.usd > 0.009 || changeLedger.owed.bs > 0.009) && (
                                            <div className="flex items-center gap-1.5 self-start mt-0.5 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 font-extrabold px-2 py-1 rounded-md border border-amber-300 dark:border-amber-700 text-[11px]">
                                                <Smartphone size={14} className="text-amber-600 dark:text-amber-400 shrink-0" />
                                                <span>
                                                    Vuelto por Fuera ({changeLedger.owed.method === 'pago_movil' ? 'Pago Móvil' : changeLedger.owed.method === 'zelle' ? 'Zelle' : changeLedger.owed.method === 'transferencia' ? 'Transferencia' : changeLedger.owed.method === 'efectivo_externo' ? 'Efectivo Externo' : 'Otro'}): {formatChangePart(changeLedger.owed)}
                                                    {changeLedger.owed.reference && <span className="font-normal text-amber-700 dark:text-amber-300 ml-1">({changeLedger.owed.reference})</span>}
                                                </span>
                                            </div>
                                        )}
                                        {(changeLedger.voucher.usd > 0.009 || changeLedger.voucher.bs > 0.009) && (
                                            <div className="flex items-center gap-1.5 self-start mt-0.5 bg-purple-50 dark:bg-purple-950/40 text-purple-900 dark:text-purple-200 font-extrabold px-2 py-1 rounded-md border border-purple-300 dark:border-purple-700 text-[11px]">
                                                <Ticket size={14} className="text-purple-600 dark:text-purple-400 shrink-0" />
                                                <span>Voucher Emitido: {formatChangePart(changeLedger.voucher)} (#{changeLedger.voucher.code || 'sin código'})</span>
                                            </div>
                                        )}
                                        {(changeLedger.delivered.usd > 0.009 || changeLedger.delivered.bs > 0.009) && (
                                            <div className="flex items-center gap-1 self-start mt-0.5 bg-orange-50 dark:bg-orange-900/20 text-orange-500 dark:text-orange-400 font-bold px-1.5 py-0.5 rounded-md border border-orange-100 dark:border-orange-800/40">
                                                <CornerDownLeft size={10} />
                                                <span>Vuelto entregado: {formatChangePart(changeLedger.delivered)}</span>
                                            </div>
                                        )}
                                        {(changeLedger.wallet.usd > 0.009 || changeLedger.wallet.bs > 0.009) && (
                                            <div className="flex items-center gap-1 self-start mt-0.5 bg-sky-50 dark:bg-sky-900/20 text-sky-700 dark:text-sky-300 font-bold px-1.5 py-0.5 rounded-md border border-sky-100 dark:border-sky-800/40">
                                                <span>Abono a cuenta: {formatChangePart(changeLedger.wallet)}</span>
                                            </div>
                                        )}
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2 mt-2">
                                        <button
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                if (!s.customerName || s.customerName === 'Consumidor Final') {
                                                    onRequestClientForTicket(s);
                                                } else {
                                                    onShareWhatsApp(s);
                                                }
                                            }}
                                            className="flex-1 min-w-[120px] whitespace-nowrap py-2 font-bold rounded-lg transition-colors flex justify-center items-center gap-1.5 text-xs shadow-sm bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-200 hover:dark:bg-emerald-900/50 active:scale-95">
                                            <Send size={14} /> Enviar Ticket
                                        </button>
                                        {onDownloadPDF && (
                                            <button
                                                onClick={(e) => { e.stopPropagation(); onDownloadPDF(s); }}
                                                className="py-2 px-3 bg-brand-light dark:bg-surface-800/30 text-brand-dark dark:text-brand hover:bg-brand-light hover:dark:bg-surface-800/50 font-bold rounded-lg transition-colors flex justify-center items-center gap-1.5 text-xs shadow-sm">
                                                PDF
                                            </button>
                                        )}
                                        {onPrintTicket && (
                                            <button
                                                onClick={(e) => { e.stopPropagation(); onPrintTicket(s); }}
                                                className="py-2 px-3 bg-slate-800 dark:bg-slate-700 text-white hover:bg-slate-700 dark:hover:bg-slate-600 font-bold rounded-lg transition-colors flex justify-center items-center gap-1.5 text-xs shadow-sm active:scale-95"
                                                title="Imprimir ticket"
                                            >
                                                <Printer size={14} />
                                                <span>Imprimir</span>
                                            </button>
                                        )}

                                        {!isCanceled && !s.cajaCerrada && (
                                            <button
                                                onClick={(e) => { e.stopPropagation(); onVoidSale(s); }}
                                                className="py-2 px-3 bg-slate-100 dark:bg-slate-900 text-red-600 dark:text-red-400 hover:bg-red-50 hover:dark:bg-red-900/30 font-bold rounded-lg transition-colors flex justify-center items-center gap-1.5 text-xs border border-slate-200 dark:border-slate-800 shadow-sm active:scale-95">
                                                <Ban size={14} /> Anular
                                            </button>
                                        )}
                                        {!isCanceled && s.cajaCerrada && (
                                            <div title="Venta protegida por Cierre de Caja" className="py-2 px-3 bg-slate-50 dark:bg-slate-900 text-slate-400 font-bold rounded-lg flex justify-center items-center gap-1.5 text-[10px] uppercase border border-slate-100 dark:border-slate-800 tracking-wider cursor-not-allowed">
                                                <LockIcon size={12} /> Cerrada
                                            </div>
                                        )}
                                        {onRecycleSale && isRecyclableSale(s) && (
                                            <button
                                                onClick={(e) => { e.stopPropagation(); onRecycleSale(s); }}
                                                title="Reciclar productos a la caja"
                                                className="py-2 px-3 bg-brand-light dark:bg-surface-800/30 text-brand-dark dark:text-brand hover:bg-brand-light hover:dark:bg-surface-800/50 font-bold rounded-lg transition-colors flex justify-center items-center gap-1.5 text-xs shadow-sm active:scale-95">
                                                <Recycle size={14} />
                                            </button>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
            <PaginationBar
                currentPage={currentPage}
                totalPages={totalPages}
                totalItems={totalItems}
                startIndex={startIndex}
                endIndex={endIndex}
                onNext={goNext}
                onPrev={goPrev}
                hasNext={hasNext}
                hasPrev={hasPrev}
                label="ventas"
            />
        </div>
    );
}
