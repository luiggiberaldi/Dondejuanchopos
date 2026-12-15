import React from 'react';
import { CheckCircle, Wallet, Send, X, Printer, Clock } from 'lucide-react';
import { formatBs, formatCop } from '../../utils/calculatorUtils';
import { mulR, round0 } from '../../utils/dinero';
import { getChangeLedger, getChangeDisplayParts } from '../../utils/changeLedger';
import { calculatePricing } from '../../utils/productProcessor';
import { printThermalTicket } from '../../utils/ticketGenerator';
import CasheaIcon from '../CasheaIcon';

export default function ReceiptModal({ receipt, onClose, onShareWhatsApp, currentRate, copPrimary }) {
    if (!receipt) return null;

    const receiptCurrencyMode = localStorage.getItem('receipt_currency_mode') || 'bs';
    const isFiado = (receipt.fiadoUsd > 0) || (receipt.tipo === 'VENTA_FIADA');
    const changeLedger = getChangeLedger(receipt, currentRate || receipt.rate);
    const formatChangeDisplayPart = ({ currency, amount }) => {
        if (currency === 'BS') return `Bs ${formatBs(amount)}`;
        if (currency === 'COP') return `COP ${formatCop(amount)}`;
        return `$${amount.toFixed(2)} USD`;
    };
    const formatDeliveredChange = () => getChangeDisplayParts(changeLedger.delivered, { physical: true })
        .map(formatChangeDisplayPart)
        .join(' + ');
    const formatDestinationAmount = (part) => getChangeDisplayParts(part)
        .map(formatChangeDisplayPart)
        .join(' · ') || '$0.00';

    return (
        <div className="fixed inset-0 z-[60] bg-slate-900/80 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4">
            <div className="bg-white w-full sm:max-w-sm sm:rounded-[2rem] rounded-t-[2rem] shadow-2xl animate-in zoom-in-95 duration-300 overflow-hidden relative flex flex-col max-h-[95vh] sm:max-h-[90vh]">

                {/* Botón X cerrar — siempre visible */}
                <button
                    onClick={onClose}
                    className="absolute top-4 right-4 z-30 w-8 h-8 bg-slate-100 hover:bg-slate-200 text-slate-500 hover:text-slate-700 rounded-full flex items-center justify-center transition-all active:scale-90"
                    title="Cerrar"
                >
                    <X size={18} />
                </button>

                {/* Contenido scrollable */}
                <div className="flex-1 overflow-y-auto overscroll-contain">
                    {/* Bordes serrados efecto ticket */}
                    <div className="h-4 bg-white shrink-0" style={{ backgroundImage: 'radial-gradient(circle at 10px 0, transparent 10px, white 10px)', backgroundSize: '20px 20px' }}></div>

                    <div className="p-6 sm:p-8 pt-8 sm:pt-10 text-center bg-white border-b-2 border-dashed border-slate-200">
                        <div className="w-16 h-16 bg-emerald-100 rounded-full flex items-center justify-center mx-auto mb-4 relative">
                            <CheckCircle size={36} className="text-emerald-500 relative z-10" />
                            <div className="absolute inset-0 bg-emerald-400 rounded-full animate-ping opacity-20"></div>
                        </div>
                        <h3 className="text-2xl font-black text-slate-800 tracking-tight mb-1">Orden #{(receipt.id.substring(0, 6)).toUpperCase()}</h3>
                        {receipt.customerName && <p className="text-sm font-bold text-slate-500 mb-0 uppercase tracking-tight">{receipt.customerName}</p>}
                        {receipt.customerDocument && (
                            <p className="text-xs font-bold text-slate-400 mb-2 uppercase tracking-wide">
                                C.I/RIF: {receipt.customerDocument}
                            </p>
                        )}
                        {(() => {
                            const isCop = receipt.copEnabled && receipt.tasaCop > 0;
                            
                            if (receiptCurrencyMode === 'usd') {
                                return <p className="text-4xl font-black text-slate-900 mb-2 tracking-tighter">${receipt.totalUsd.toFixed(2)} USD</p>;
                            }
                            if (receiptCurrencyMode === 'bs') {
                                return <p className="text-4xl font-black text-brand mb-2 tracking-tighter">Bs {formatBs(receipt.totalBs)}</p>;
                            }
                            
                            // mixto
                            return isCop ? (
                                copPrimary ? (
                                    <>
                                        <p className="text-4xl font-black text-amber-600 dark:text-amber-400 mb-1 tracking-tighter">{formatCop(receipt.totalCop || (receipt.totalUsd * receipt.tasaCop))} COP</p>
                                        <p className="text-lg font-bold text-slate-500 mb-2">${receipt.totalUsd.toFixed(2)} USD · {formatBs(receipt.totalBs)} Bs</p>
                                    </>
                                ) : (
                                    <>
                                        <p className="text-4xl font-black text-slate-900 mb-1 tracking-tighter">${receipt.totalUsd.toFixed(2)}</p>
                                        <p className="text-lg font-bold text-slate-500 mb-2">{formatCop(receipt.totalCop || (receipt.totalUsd * receipt.tasaCop))} COP · {formatBs(receipt.totalBs)} Bs</p>
                                    </>
                                )
                            ) : (
                                <>
                                    <p className="text-4xl font-black text-slate-900 mb-1 tracking-tighter">${receipt.totalUsd.toFixed(2)}</p>
                                    <p className="text-lg font-bold text-slate-500 mb-2">{formatBs(receipt.totalBs)} Bs</p>
                                </>
                            );
                        })()}

                        <div className="inline-flex items-center flex-wrap justify-center gap-1.5 px-3 py-1 bg-slate-100 dark:bg-slate-800 rounded-full text-xs font-bold text-slate-600 dark:text-slate-350 mt-2">
                            {receipt.payments && receipt.payments.filter(p => p.methodId !== 'cashea' && !p.isCashea).map((p, i, arr) => (
                                <span key={p.id} className="flex items-center gap-1">
                                    <Wallet size={12} /> {p.methodLabel} {i < arr.length - 1 ? ' • ' : ''}
                                </span>
                            ))}
                            {isFiado && (
                                <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400 font-extrabold ml-1">
                                    <Clock size={12} /> Fiado
                                </span>
                            )}
                            {receipt.casheaUsd > 0 && (
                                <span className="flex items-center gap-1 text-purple-600 dark:text-purple-400 font-extrabold ml-1">
                                    <CasheaIcon size={12} /> Cashea
                                </span>
                            )}
                        </div>
                    </div>

                    <div className="bg-slate-50 px-6 sm:px-8 py-6">
                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-3">Detalle de Consumo</p>
                        <div className="space-y-3">
                            {receipt.items.map((item, i) => {
                                const isCop = receipt.copEnabled && receipt.tasaCop > 0;
                                const { unitPriceBs } = calculatePricing(item, receipt.rate || 0, receipt.bcvRate || receipt.rate || 0);
                                const priceBs = unitPriceBs;
                                const totalBs = mulR(unitPriceBs, item.qty);

                                const comboBreakdown = item.modularSelections || item.selectedModularItems || item.comboItems;

                                const renderComboSubItems = () => {
                                    if (!comboBreakdown || comboBreakdown.length === 0) return null;
                                    return (
                                        <div className="pl-2 border-l-2 border-purple-400 space-y-0.5 my-1">
                                            {comboBreakdown.map((sub, sIdx) => (
                                                <div key={sIdx} className="text-[10px] font-bold text-purple-700 leading-tight">
                                                    ↳ {(sub.qty || sub.quantity || 1)}x {sub.productName || sub.name || sub.productId}
                                                </div>
                                            ))}
                                        </div>
                                    );
                                };

                                if (receiptCurrencyMode === 'usd') {
                                    return (
                                        <div key={i} className="flex justify-between items-start text-sm border-b border-slate-200/50 pb-2 last:border-0 last:pb-0">
                                            <div className="flex-1 pr-4">
                                                <span className="font-bold text-slate-700 block leading-tight">{item.name}</span>
                                                {renderComboSubItems()}
                                                <span className="text-xs text-slate-400">{item.isWeight ? `${item.qty.toFixed(3)} Kg` : `${item.qty} u`} × ${item.priceUsd.toFixed(2)}</span>
                                                {Number(item.discountAmountUsd || 0) > 0 && (
                                                    <span className="block text-[11px] font-bold text-amber-600 mt-0.5">
                                                        Desc. artículo: -${Number(item.discountAmountUsd).toFixed(2)}
                                                    </span>
                                                )}
                                            </div>
                                            <div className="text-right">
                                                <span className="font-black text-slate-900">${(item.priceUsd * item.qty).toFixed(2)}</span>
                                            </div>
                                        </div>
                                    );
                                }

                                if (receiptCurrencyMode === 'bs') {
                                    const itemDiscBs = Number(item.discountAmountBs || 0) || (Number(item.discountAmountUsd || 0) > 0 ? mulR(item.discountAmountUsd, receipt.rate || 0) : 0);
                                    return (
                                        <div key={i} className="flex justify-between items-start text-sm border-b border-slate-200/50 pb-2 last:border-0 last:pb-0">
                                            <div className="flex-1 pr-4">
                                                <span className="font-bold text-slate-700 block leading-tight">{item.name}</span>
                                                {renderComboSubItems()}
                                                <span className="text-xs text-slate-400">{item.isWeight ? `${item.qty.toFixed(3)} Kg` : `${item.qty} u`} × Bs {formatBs(priceBs)}</span>
                                                {itemDiscBs > 0 && (
                                                    <span className="block text-[11px] font-bold text-amber-600 mt-0.5">
                                                        Desc. artículo: -Bs {formatBs(itemDiscBs)} (-${Number(item.discountAmountUsd || 0).toFixed(2)})
                                                    </span>
                                                )}
                                            </div>
                                            <div className="text-right">
                                                <span className="font-black text-brand">Bs {formatBs(totalBs)}</span>
                                            </div>
                                        </div>
                                    );
                                }

                                // mixto
                                return (
                                    <div key={i} className="flex justify-between items-start text-sm border-b border-slate-200/50 pb-2 last:border-0 last:pb-0">
                                        <div className="flex-1 pr-4">
                                            <span className="font-bold text-slate-700 block leading-tight">{item.name}</span>
                                            {renderComboSubItems()}
                                            {isCop ? (
                                                copPrimary ? (
                                                    <>
                                                        <span className="text-xs text-slate-400">{item.isWeight ? `${item.qty.toFixed(3)} Kg` : `${item.qty} u`} × {formatCop(item.priceCop || round0(mulR(item.priceUsd, receipt.tasaCop)))} COP</span>
                                                        <span className="text-xs text-slate-400 block">
                                                            <span className="text-emerald-600">${item.priceUsd.toFixed(2)} USD</span> · <span className="text-brand">{formatBs(priceBs)} Bs</span> c/u
                                                        </span>
                                                    </>
                                                ) : (
                                                    <>
                                                        <span className="text-xs text-slate-400">{item.isWeight ? `${item.qty.toFixed(3)} Kg` : `${item.qty} u`} × ${item.priceUsd.toFixed(2)}</span>
                                                        <span className="text-xs text-slate-400 block">
                                                            <span className="text-amber-600">{formatCop(item.priceCop || round0(mulR(item.priceUsd, receipt.tasaCop)))} COP</span> · <span className="text-brand">{formatBs(priceBs)} Bs</span> c/u
                                                        </span>
                                                    </>
                                                )
                                            ) : (
                                                <span className="text-xs text-slate-400">{item.isWeight ? `${item.qty.toFixed(3)} Kg` : `${item.qty} u`} × ${item.priceUsd.toFixed(2)}</span>
                                            )}
                                        </div>
                                        <div className="text-right">
                                            {isCop ? (
                                                copPrimary ? (
                                                    <>
                                                        <span className="font-black text-amber-600 dark:text-amber-400 block">{formatCop(mulR(item.priceCop || round0(mulR(item.priceUsd, receipt.tasaCop)), item.qty))} COP</span>
                                                        <span className="text-xs text-emerald-600">${mulR(item.priceUsd, item.qty).toFixed(2)}</span>
                                                        <span className="text-xs text-brand block">{formatBs(totalBs)} Bs</span>
                                                    </>
                                                ) : (
                                                    <>
                                                        <span className="font-black text-slate-900 block">${mulR(item.priceUsd, item.qty).toFixed(2)}</span>
                                                        <span className="text-xs text-amber-600">{formatCop(mulR(item.priceCop || round0(mulR(item.priceUsd, receipt.tasaCop)), item.qty))} COP</span>
                                                        <span className="text-xs text-brand block">{formatBs(totalBs)} Bs</span>
                                                    </>
                                                )
                                            ) : (
                                                <>
                                                    <span className="font-black text-slate-900 block">${mulR(item.priceUsd, item.qty).toFixed(2)}</span>
                                                    <span className="text-xs text-brand block">{formatBs(totalBs)} Bs</span>
                                                </>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>

                        {(Number(receipt.discountAmountUsd || 0) > 0 || Number(receipt.discountAmountBs || 0) > 0) && (() => {
                            const discUsd = Number(receipt.discountAmountUsd || 0);
                            const discBs = Number(receipt.discountAmountBs || 0) || mulR(discUsd, receipt.rate || 0);
                            const subUsd = Number(receipt.cartSubtotalUsd || ((receipt.totalUsd || 0) + discUsd));
                            const subBs = (receipt.totalBs || 0) + discBs;
                            return (
                                <div className="mt-4 pt-3 border-t border-dashed border-slate-300 space-y-1 text-xs">
                                    <div className="flex justify-between text-slate-500 font-semibold">
                                        <span>Subtotal:</span>
                                        <span>
                                            {receiptCurrencyMode === 'usd'
                                                ? `$${subUsd.toFixed(2)}`
                                                : receiptCurrencyMode === 'bs'
                                                    ? `Bs ${formatBs(subBs)}`
                                                    : `$${subUsd.toFixed(2)} · Bs ${formatBs(subBs)}`}
                                        </span>
                                    </div>
                                    <div className="flex justify-between text-amber-700 font-black bg-amber-50 border border-amber-200/80 rounded-lg px-2.5 py-1.5">
                                        <span>
                                            Descuento{receipt.discountReasonLabel ? ` (${receipt.discountReasonLabel})` : ''}:
                                        </span>
                                        <span>
                                            {receiptCurrencyMode === 'usd'
                                                ? `-$${discUsd.toFixed(2)}`
                                                : receiptCurrencyMode === 'bs'
                                                    ? `-Bs ${formatBs(discBs)} (-$${discUsd.toFixed(2)})`
                                                    : `-$${discUsd.toFixed(2)} · -Bs ${formatBs(discBs)}`}
                                        </span>
                                    </div>
                                </div>
                            );
                        })()}

                        {receipt.payments && receipt.payments.length > 0 && (
                            <div className="mt-4 pt-4 border-t border-slate-200 text-sm">
                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">Pagos Recibidos</p>
                                {receipt.payments.filter(p => p.methodId !== 'cashea' && !p.isCashea).map(p => (
                                    <div key={p.id} className="flex justify-between text-slate-600 mb-1">
                                        <span>{p.methodLabel}:</span>
                                        <span className="font-bold">{p.amountInputCurrency === 'USD' ? '$' : p.amountInputCurrency === 'COP' ? 'COP' : 'Bs'} {p.amountInput}</span>
                                    </div>
                                ))}

                                {receipt.casheaUsd > 0 && (
                                    <div className="flex justify-between text-purple-600 dark:text-purple-400 font-black mt-2 pt-2 border-t border-slate-200 bg-purple-50 dark:bg-purple-950/20 -mx-4 px-4 py-2 rounded-lg">
                                        <span className="flex items-center gap-1.5">
                                            <CasheaIcon size={12} /> Financiado (Cashea):
                                        </span>
                                        <span>
                                            {receiptCurrencyMode === 'usd'
                                                ? `$${receipt.casheaUsd.toFixed(2)} USD`
                                                : receiptCurrencyMode === 'bs'
                                                ? `Bs ${formatBs(receipt.casheaUsd * receipt.rate)}`
                                                : `$${receipt.casheaUsd.toFixed(2)} USD / Bs ${formatBs(receipt.casheaUsd * receipt.rate)}`
                                            }
                                        </span>
                                    </div>
                                )}

                                {(changeLedger.owed.usd > 0.009 || changeLedger.owed.bs > 0.009) && (
                                    <>
                                        <div className="flex justify-between text-amber-700 dark:text-amber-300 font-bold mt-2 pt-2 border-t border-slate-200">
                                            <span>Vuelto por Fuera ({changeLedger.owed.method === 'pago_movil' ? 'Pago Móvil' : changeLedger.owed.method === 'zelle' ? 'Zelle' : changeLedger.owed.method === 'transferencia' ? 'Transferencia' : changeLedger.owed.method === 'efectivo_externo' ? 'Efectivo Externo' : 'Otro'}):</span>
                                            <span className="font-extrabold text-amber-800 dark:text-amber-200">
                                                {formatDestinationAmount(changeLedger.owed)}
                                            </span>
                                        </div>
                                        {changeLedger.owed.reference && (
                                            <p className="text-right text-[10px] font-bold text-amber-600 dark:text-amber-300">Ref: {changeLedger.owed.reference} · {changeLedger.owed.status || 'PENDIENTE'}</p>
                                        )}
                                    </>
                                )}

                                {(changeLedger.voucher.usd > 0.009 || changeLedger.voucher.bs > 0.009) && (
                                    <div className="flex justify-between text-purple-700 dark:text-purple-300 font-bold mt-2 pt-2 border-t border-slate-200">
                                        <span>Voucher Emitido (#{changeLedger.voucher.code || 'sin código'}):</span>
                                        <span className="font-extrabold text-purple-800 dark:text-purple-200">
                                            {formatDestinationAmount(changeLedger.voucher)}
                                        </span>
                                    </div>
                                )}

                                {(changeLedger.donated.usd > 0.009 || changeLedger.donated.bs > 0.009) && (
                                    <div className="flex justify-between text-emerald-700 dark:text-emerald-300 font-bold mt-2 pt-2 border-t border-slate-200">
                                        <span>Cambio Cedido/Donado:</span>
                                        <span className="font-extrabold text-emerald-800 dark:text-emerald-200">
                                            {formatDestinationAmount(changeLedger.donated)}
                                        </span>
                                    </div>
                                )}

                                {changeLedger.delivered.usd > 0.009 || changeLedger.delivered.bs > 0.009 || changeLedger.delivered.cop > 0.009 ? (
                                    <div className="flex justify-between text-emerald-600 font-bold mt-2 pt-2 border-t border-slate-200">
                                        <span>Vuelto Entregado en Efectivo:</span>
                                        <span>{formatDeliveredChange()}</span>
                                    </div>
                                ) : null}

                                {(changeLedger.wallet.usd > 0.009 || changeLedger.wallet.bs > 0.009) && (
                                    <div className="flex justify-between text-sky-700 dark:text-sky-300 font-bold mt-2 pt-2 border-t border-slate-200">
                                        <span>Abono a cuenta:</span>
                                        <span>{formatDestinationAmount(changeLedger.wallet)}</span>
                                    </div>
                                )}

                                {receipt.fiadoUsd > 0 && (
                                    <div className="flex justify-between text-amber-600 font-bold mt-2 pt-2 border-t border-slate-200">
                                        <span>Pendiente (Fiado):</span>
                                        <span>
                                            {receiptCurrencyMode === 'usd'
                                                ? `$${receipt.fiadoUsd.toFixed(2)}`
                                                : receiptCurrencyMode === 'bs'
                                                ? `Bs ${formatBs(receipt.fiadoUsd * (currentRate || receipt.rate))}`
                                                : receipt.copEnabled && receipt.tasaCop > 0
                                                ? copPrimary
                                                    ? `${formatCop(receipt.fiadoUsd * receipt.tasaCop)} COP / $${receipt.fiadoUsd.toFixed(2)} / ${formatBs(receipt.fiadoUsd * (currentRate || receipt.rate))} Bs`
                                                    : `$${receipt.fiadoUsd.toFixed(2)} / ${formatCop(receipt.fiadoUsd * receipt.tasaCop)} COP / ${formatBs(receipt.fiadoUsd * (currentRate || receipt.rate))} Bs`
                                                : `$${receipt.fiadoUsd.toFixed(2)} / ${formatBs(receipt.fiadoUsd * (currentRate || receipt.rate))}`
                                            }
                                        </span>
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="mt-6 flex flex-col items-center gap-1">
                            <p className="text-center text-[10px] text-slate-400 uppercase tracking-wider font-bold">
                                Tasa BCV Aplicada: {formatBs(receipt.rate)} Bs/$
                            </p>
                            {receipt.tasaCop > 0 && (
                                <p className="text-center text-[10px] text-slate-400 uppercase tracking-wider font-bold">
                                    Tasa COP Aplicada: {receipt.tasaCop.toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} COP/$
                                </p>
                            )}
                            <p className="text-center text-[10px] text-slate-400 uppercase tracking-wider font-bold">
                                {new Date(receipt.timestamp).toLocaleString()}
                            </p>
                        </div>
                    </div>
                </div>

                {/* Botones de acción — diseño premium */}
                <div className="p-4 sm:p-5 bg-white dark:bg-slate-900 flex gap-2 relative z-20 shrink-0 border-t border-slate-100 dark:border-slate-800">
                    {/* Imprimir */}
                    <button 
                        onClick={() => printThermalTicket(receipt, currentRate || receipt.rate)}
                        className="flex-1 py-3.5 px-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 font-bold rounded-2xl transition-all text-xs sm:text-sm flex items-center justify-center gap-1.5 focus:outline-none active:scale-[0.97]"
                    >
                        <Printer size={15} strokeWidth={2.5} /> Imprimir
                    </button>

                    {/* WhatsApp */}
                    <button 
                        onClick={() => onShareWhatsApp(receipt)}
                        className="flex-1 py-3.5 px-2 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/20 dark:hover:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 font-bold rounded-2xl transition-all text-xs sm:text-sm flex items-center justify-center gap-1.5 focus:outline-none active:scale-[0.97]"
                    >
                        <Send size={15} strokeWidth={2.5} /> WhatsApp
                    </button>

                    {/* Nueva Venta — Primary CTA */}
                    <button 
                        onClick={onClose}
                        className="flex-[1.2] py-3.5 px-2 bg-brand text-white font-extrabold rounded-2xl hover:bg-brand-dark transition-all shadow-md shadow-brand/20 text-xs sm:text-sm flex items-center justify-center gap-1.5 focus:outline-none active:scale-[0.97]"
                    >
                        Nueva Venta
                    </button>
                </div>
            </div>
        </div>
    );
}
