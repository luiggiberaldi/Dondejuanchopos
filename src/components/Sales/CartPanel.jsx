import React from 'react';
import { ShoppingCart, Plus, Minus, X, CheckCircle, Package, Trash2, DollarSign, Percent, Search, Pause, Gift, Sliders } from 'lucide-react';
import ProductImage from '../common/ProductImage';
import { formatBs, formatCop, getCop, formatUsd } from '../../utils/calculatorUtils';
import { mulR } from '../../utils/dinero';
import { useAuthStore } from '../../hooks/store/useAuthStore';
import { calculatePricing } from '../../utils/productProcessor';

// Bs de un ítem: usa calculatePricing para sincronía 100% con FinancialEngine y Supervisor Zone
const itemBsUnit = (item, rate, bcvRate) => {
    const { unitPriceBs } = calculatePricing(item, rate, bcvRate);
    return unitPriceBs;
};
const itemBsLine = (item, rate, bcvRate) => {
    const { unitPriceBs } = calculatePricing(item, rate, bcvRate);
    return mulR(unitPriceBs, item.qty);
};

export default function CartPanel({
    cart,
    effectiveRate,
    bcvRate,
    cartSubtotalUsd,
    cartSubtotalBs,
    cartTotalUsd,
    cartTotalBs,
    cartTotalCop,
    cartItemCount,
    discountData,
    onOpenDiscount,
    updateQty,
    removeFromCart,
    onCheckout,
    onClearCart,
    triggerHaptic,
    cartSelectedIndex,
    copEnabled,
    copPrimary,
    tasaCop,
    onEditModularCombo
}) {
    const isCajero = useAuthStore(s => s.requireLogin && s.usuarioActivo?.rol === 'CAJERO');
    const [editingQtyId, setEditingQtyId] = React.useState(null);
    const [tempQty, setTempQty] = React.useState('');
    const inputRef = React.useRef(null);

    const handleQtyClick = (item, fallbackId) => {
        if (!item) return;
        const id = item.id || fallbackId;
        setEditingQtyId(id);
        setTempQty(String(item.qty ?? ''));
        setTimeout(() => inputRef.current?.focus(), 50);
    };

    const submitCustomQty = (item, fallbackId) => {
        if (!item) return;
        setEditingQtyId(null);
        let parsed = parseFloat(String(tempQty).replace(',', '.'));
        if (isNaN(parsed) || parsed <= 0) return;
        const diff = parsed - (item.qty || 0);
        if (diff !== 0) {
            updateQty(item.id || fallbackId, diff);
        }
    };

    return (
        <div className="lg:flex-1 lg:min-h-0 flex flex-col bg-white dark:bg-slate-900 rounded-2xl sm:rounded-3xl border border-slate-100 dark:border-slate-800 shadow-sm relative overflow-hidden">

            {/* Header */}
            <div className="shrink-0 px-4 py-4 border-b border-slate-100 dark:border-slate-800 bg-brand dark:bg-brand rounded-t-2xl sm:rounded-t-3xl relative z-10">
                <div className="flex items-center justify-between">
                    <span className="text-sm font-black text-white flex items-center gap-2">
                        <ShoppingCart size={16} className="opacity-80" />
                        Cesta ({cartItemCount})
                    </span>
                </div>
            </div>

            {/* Cart Items — scrollable area with touch support */}
            <div
                className="relative lg:flex-1 lg:min-h-0 lg:overflow-y-auto overscroll-contain p-2 sm:p-3 flex flex-col"
                style={{ WebkitOverflowScrolling: 'touch' }}
            >
                {/* Marca de agua del logo principal en el centro de la cesta */}
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none select-none p-6 z-0">
                    <img 
                        src="/logo.png" 
                        alt="Donde Juancho Marca de Agua" 
                        className="w-48 sm:w-60 max-h-48 object-contain opacity-[0.08] dark:opacity-[0.14] transition-opacity duration-300" 
                    />
                </div>

                {cart.length === 0 ? (
                    <div className="relative z-10 flex-1 flex flex-col justify-end items-center pb-4 text-center">
                        <p className="text-xs font-black text-slate-400 dark:text-slate-500 uppercase tracking-widest">
                            Tu cesta está vacía
                        </p>
                    </div>
                ) : (
                    <div className="relative z-10 space-y-2">
                        {cart.map((item, idx) => {
                            if (!item) return null;
                            const itemId = item.id || `cart_item_${idx}`;
                            const qtyDisplay = item.isWeight ? `${(item.qty || 0).toFixed(3)} Kg` : (item.qty ?? 0);
                            const isCustomProduct = String(item.id ?? '').startsWith('custom_') || item.name === 'Venta Libre';
                            const isEditing = editingQtyId === itemId;
                            const isSelected = cartSelectedIndex === idx;

                            const cardBgClass = isSelected
                                ? item._mode === 'box'
                                    ? 'bg-blue-500/10 dark:bg-blue-500/20 border-blue-500 ring-2 ring-blue-500/20'
                                    : item._mode === 'halfBox'
                                        ? 'bg-purple-500/10 dark:bg-purple-500/20 border-purple-500 ring-2 ring-purple-500/20'
                                        : item.isCombo
                                            ? 'bg-amber-500/10 dark:bg-amber-500/20 border-amber-500 ring-2 ring-amber-500/20'
                                            : 'bg-emerald-500/5 dark:bg-emerald-400/5 border-emerald-500 ring-2 ring-emerald-500/20 dark:border-emerald-400 dark:ring-emerald-400/20'
                                : item._mode === 'box'
                                    ? 'bg-blue-500/5 dark:bg-blue-500/10 border-blue-250 dark:border-blue-800/60 hover:border-blue-400 dark:hover:border-blue-600'
                                    : item._mode === 'halfBox'
                                        ? 'bg-purple-500/5 dark:bg-purple-500/10 border-purple-250 dark:border-purple-800/60 hover:border-purple-400 dark:hover:border-purple-600'
                                        : item.isCombo
                                            ? 'bg-amber-500/5 dark:bg-amber-500/10 border-amber-250 dark:border-amber-800/60 hover:border-amber-400 dark:hover:border-amber-600'
                                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-emerald-300 dark:hover:border-emerald-700';

                            return (
                                <div key={itemId} className={`group rounded-xl sm:rounded-2xl p-2 pr-7 sm:p-2.5 sm:pr-9 border flex items-center justify-between gap-2 transition-all relative ${cardBgClass}`}>
                                    <div className="flex items-center gap-2 sm:gap-3 flex-1 min-w-0">
                                        <div className={`w-10 h-10 sm:w-11 sm:h-11 rounded-lg sm:rounded-xl flex items-center justify-center shrink-0 overflow-hidden ${
                                             isCustomProduct
                                                 ? 'bg-emerald-50 dark:bg-emerald-900/40 text-emerald-600'
                                                 : item.isCombo
                                                     ? 'bg-amber-50 dark:bg-amber-900/40 text-amber-600'
                                                     : 'bg-slate-50 dark:bg-slate-950'
                                         }`}>
                                            <ProductImage
                                                src={item.image}
                                                alt={item.name}
                                                className="w-full h-full object-contain mix-blend-multiply dark:mix-blend-normal"
                                                fallback={isCustomProduct ? (
                                                    <DollarSign size={20} className="sm:w-[22px] sm:h-[22px]" />
                                                ) : item.isCombo ? (
                                                    <Gift size={20} className="text-amber-500 sm:w-[22px] sm:h-[22px]" />
                                                ) : (
                                                    <Package size={16} className="text-slate-300 sm:w-[18px] sm:h-[18px]" />
                                                )}
                                            />
                                        </div>
                                        <div className="flex-1 min-w-0 pr-1">
                                            <div className="mb-0.5">
                                                <p className="text-xs sm:text-[13px] font-bold text-slate-800 dark:text-slate-100 leading-tight break-words">{item.name}</p>
                                            </div>

                                            {(item._mode === 'box' || item._mode === 'halfBox' || item.isCombo) && (
                                                <div className="flex items-center gap-1.5 mb-1">
                                                    {item._mode === 'box' && (
                                                        <span className="shrink-0 text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-600 dark:bg-blue-400/10 dark:text-blue-400 border border-blue-200/50 dark:border-blue-900/40">
                                                            Caja {item.boxUnits || ''}
                                                        </span>
                                                    )}
                                                    {item._mode === 'halfBox' && (
                                                        <span className="shrink-0 text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-600 dark:bg-purple-400/10 dark:text-purple-400 border border-purple-200/50 dark:border-purple-900/40">
                                                            ½ Caja {item.halfBoxUnits || ''}
                                                        </span>
                                                    )}
                                                    {item.isCombo && (
                                                        <span className="shrink-0 text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-600 dark:bg-amber-400/10 dark:text-amber-400 border border-amber-200/50 dark:border-amber-900/40">
                                                            Combo
                                                        </span>
                                                    )}
                                                </div>
                                            )}

                                            {item.isModular && item.modularSelections?.length > 0 && (
                                                <div className="mb-1 space-y-0.5 border-l-2 border-purple-400 pl-1.5 py-0.5">
                                                    {item.modularSelections.map((sel, idx) => (
                                                        <div key={idx} className="text-[10px] font-semibold text-purple-700 dark:text-purple-300 leading-tight">
                                                            ↳ {sel.qty}x {sel.productName}
                                                        </div>
                                                    ))}
                                                    {onEditModularCombo && (
                                                        <button
                                                            type="button"
                                                            onClick={() => onEditModularCombo(item)}
                                                            className="mt-1 text-[9px] font-black text-purple-600 dark:text-purple-300 bg-purple-100 dark:bg-purple-900/40 hover:bg-purple-200 px-2 py-0.5 rounded-lg flex items-center gap-1 transition-colors cursor-pointer"
                                                            title="Cambiar opciones de este combo"
                                                        >
                                                            <Sliders size={10} /> Cambiar opciones
                                                        </button>
                                                    )}
                                                </div>
                                            )}

                                            {item.isDeferredConsumption && (
                                                <div className="mb-1 border-l-2 border-amber-500 pl-1.5 py-0.5 bg-amber-50/50 dark:bg-amber-950/20 rounded-r-lg">
                                                    <div className="text-[10px] font-black text-amber-700 dark:text-amber-300 flex items-center gap-1">
                                                        <span>🍺 Consumo Diferido en Sitio</span>
                                                    </div>
                                                    <div className="text-[9px] font-bold text-amber-900/70 dark:text-amber-400">
                                                        Ref: {item.deferredCustomerRef || 'Cliente'}
                                                    </div>
                                                </div>
                                            )}

                                            <div className="flex items-center gap-1 sm:gap-2 flex-wrap">
                                                {copEnabled && tasaCop > 0 ? (
                                                    copPrimary ? (
                                                        <>
                                                            <p className="text-[10px] sm:text-[11px] font-black text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/30 px-1 sm:px-1.5 rounded">{formatCop(getCop(item, tasaCop))} COP</p>
                                                            <p className="text-[10px] sm:text-[11px] font-bold text-emerald-600">${formatUsd(item.priceUsd)}</p>
                                                            <p className="text-[10px] sm:text-[11px] font-bold text-brand dark:text-brand">{formatBs(itemBsUnit(item, effectiveRate, bcvRate))} Bs</p>
                                                        </>
                                                    ) : (
                                                        <>
                                                            <p className="text-[10px] sm:text-[11px] font-black text-emerald-600 bg-emerald-50 dark:bg-emerald-900/30 px-1 sm:px-1.5 rounded">${formatUsd(item.priceUsd)}</p>
                                                            <p className="text-[10px] sm:text-[11px] font-bold text-amber-600 dark:text-amber-400">{formatCop(getCop(item, tasaCop))} COP</p>
                                                            <p className="text-[10px] sm:text-[11px] font-bold text-brand dark:text-brand">{formatBs(itemBsUnit(item, effectiveRate, bcvRate))} Bs</p>
                                                        </>
                                                    )
                                                ) : (
                                                    <>
                                                        <p className="text-[10px] sm:text-[11px] font-black text-emerald-600 bg-emerald-50 dark:bg-emerald-900/30 px-1 sm:px-1.5 rounded">${formatUsd(item.priceUsd)}</p>
                                                        <p className="text-[10px] sm:text-[11px] font-medium text-slate-400">
                                                            {formatBs(itemBsUnit(item, effectiveRate, bcvRate))} Bs
                                                        </p>
                                                    </>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                    <div className="flex flex-col items-end shrink-0 gap-1.5 sm:gap-2">
                                        {copEnabled && tasaCop > 0 && copPrimary ? (
                                            <>
                                                <p className="text-sm sm:text-base font-black text-amber-600 dark:text-amber-400">
                                                    {formatCop(mulR(getCop(item, tasaCop), item.qty))} COP
                                                </p>
                                                <p className="text-[10px] font-medium text-right leading-tight">
                                                    <span className="text-emerald-600 dark:text-emerald-400 font-bold">${formatUsd(mulR(item.priceUsd, item.qty))}</span>
                                                    <span className="text-slate-300 mx-0.5">|</span>
                                                    <span className="text-brand dark:text-brand font-bold">{formatBs(itemBsLine(item, effectiveRate, bcvRate))} Bs</span>
                                                </p>
                                            </>
                                        ) : (
                                            <>
                                                <p className="text-sm sm:text-base font-black text-slate-800 dark:text-white">
                                                    ${formatUsd(mulR(item.priceUsd, item.qty))}
                                                </p>
                                                {copEnabled && tasaCop > 0 && (
                                                    <p className="text-[10px] font-medium text-right leading-tight">
                                                        <span className="text-amber-600 dark:text-amber-400 font-bold">{formatCop(mulR(getCop(item, tasaCop), item.qty))} COP</span>
                                                        <span className="text-slate-300 mx-0.5">|</span>
                                                        <span className="text-brand dark:text-brand font-bold">{formatBs(itemBsLine(item, effectiveRate, bcvRate))} Bs</span>
                                                    </p>
                                                )}
                                            </>
                                        )}
                                        <div className="flex items-center bg-slate-50 dark:bg-slate-800 rounded-lg p-0.5 border border-slate-100 dark:border-slate-700">
                                            <button aria-label="Quitar uno" onClick={() => updateQty(itemId, item.isWeight ? -0.1 : -1)} className="w-7 sm:w-8 h-7 sm:h-8 flex items-center justify-center text-slate-400 hover:text-red-500 transition-colors rounded-l-md active:bg-slate-200 dark:active:bg-slate-700"><Minus size={14} strokeWidth={3} /></button>
                                            
                                            {isEditing ? (
                                                <input
                                                    ref={inputRef}
                                                    type="number"
                                                    value={tempQty}
                                                    onChange={e => setTempQty(e.target.value)}
                                                    onBlur={() => submitCustomQty(item, itemId)}
                                                    onKeyDown={e => { if (e.key === 'Enter') submitCustomQty(item, itemId) }}
                                                    className="w-12 sm:w-16 h-7 sm:h-8 text-center font-black text-slate-700 bg-white dark:bg-slate-900 dark:text-white border border-emerald-500 rounded text-xs outline-none"
                                                    step={item.isWeight ? "0.01" : "1"}
                                                />
                                            ) : (
                                                <span 
                                                    onClick={() => handleQtyClick(item, itemId)} 
                                                    className="w-10 sm:w-12 text-center font-black text-slate-700 dark:text-white text-[11px] sm:text-xs cursor-pointer hover:text-emerald-500 transition-colors"
                                                >
                                                    {qtyDisplay}
                                                </span>
                                            )}

                                            <button aria-label="Agregar uno" onClick={() => updateQty(itemId, item.isWeight ? 0.1 : 1)} className="w-7 sm:w-8 h-7 sm:h-8 flex items-center justify-center text-slate-400 hover:text-emerald-500 transition-colors rounded-r-md active:bg-slate-200 dark:active:bg-slate-700"><Plus size={14} strokeWidth={3} /></button>
                                        </div>
                                    </div>
                                    <button aria-label="Eliminar del carrito" onClick={() => removeFromCart(itemId)} className="absolute -top-1 -right-1 sm:top-2 sm:right-2 p-1.5 bg-red-50 dark:bg-red-900/40 text-red-500 sm:bg-transparent sm:text-slate-300 sm:hover:text-red-500 opacity-80 sm:opacity-0 group-hover:opacity-100 transition-opacity rounded-full sm:rounded-lg">
                                        <X size={12} className="sm:w-[14px] sm:h-[14px]" />
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>

            {/* Footer — shrink-0, always visible at bottom of flex container */}
            <div className="shrink-0 p-3 sm:p-4 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 rounded-b-2xl sm:rounded-b-3xl space-y-2.5">
                
                {/* Botón de Descuento (controlado por política y PIN de Admin en DiscountModal) */}
                <button
                    onClick={() => { triggerHaptic && triggerHaptic(); onOpenDiscount(); }}
                    disabled={cart.length === 0}
                    className={`w-full py-2 sm:py-2.5 px-3 sm:px-4 rounded-xl flex items-center justify-between transition-all outline-none focus:ring-2 focus:ring-brand/50 ${discountData?.active ? 'bg-amber-100/80 dark:bg-amber-900/40 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-800/60' : 'bg-slate-50 dark:bg-slate-800/50 text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 border border-slate-200 dark:border-slate-700 disabled:opacity-50 disabled:cursor-not-allowed'}`}
                >
                    <div className="flex items-center gap-2 min-w-0">
                        <Percent size={15} className={discountData?.active ? 'text-amber-600 dark:text-amber-500 shrink-0' : 'shrink-0'} />
                        <span className="text-xs font-bold truncate">
                            {discountData?.active
                                ? (discountData.reasonLabel ? `Descuento · ${discountData.reasonLabel}` : 'Descuento Aplicado')
                                : 'Añadir Descuento'}
                        </span>
                    </div>
                    {discountData?.active && (
                        <div className="flex items-center gap-2 shrink-0">
                            <span className="text-[10px] sm:text-xs font-bold bg-amber-200 dark:bg-amber-800/80 px-2 py-0.5 rounded-md">
                                {discountData.type === 'percentage' ? `${discountData.value}%` : 'Fijo'}
                            </span>
                            {copEnabled && tasaCop > 0 && copPrimary ? (
                                <>
                                    <span className="font-black text-amber-600 dark:text-amber-400">{`-${formatCop(discountData.amountUsd * tasaCop)} COP`}</span>
                                    <span className="text-[9px] font-medium text-amber-600/70 dark:text-amber-400/70 ml-1">-${discountData.amountUsd.toFixed(2)}</span>
                                </>
                            ) : (
                                <>
                                    <span className="font-black text-xs">{`-$${discountData.amountUsd.toFixed(2)}`}</span>
                                    {copEnabled && tasaCop > 0 && (
                                        <span className="text-[9px] font-medium text-amber-600/70 dark:text-amber-400/70 ml-1">-{formatCop(discountData.amountUsd * tasaCop)} COP</span>
                                    )}
                                </>
                            )}
                        </div>
                    )}
                </button>

                {/* Subtotal simple */}
                <div className="flex justify-between items-center text-xs font-bold text-slate-500 px-1 pt-1">
                    <span>Subtotal</span>
                    <span>
                        {copEnabled && tasaCop > 0
                            ? (copPrimary
                                ? `${formatCop(cartSubtotalUsd * tasaCop)} COP · $${cartSubtotalUsd.toFixed(2)}`
                                : `$${cartSubtotalUsd.toFixed(2)} · ${formatCop(cartSubtotalUsd * tasaCop)} COP`)
                            : `$${cartSubtotalUsd.toFixed(2)}`}
                    </span>
                </div>

                {/* Caja de totales doble columna */}
                <div className="flex rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-slate-50/50 dark:bg-slate-950/20">
                    <div className="flex-1 p-3 flex flex-col items-start">
                        <span className="text-[9px] font-black uppercase tracking-wider text-slate-400 mb-0.5">TOTAL $</span>
                        <span className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white leading-none">
                            ${cartTotalUsd.toFixed(2)}
                        </span>
                    </div>
                    <div className="w-px bg-slate-200 dark:bg-slate-850" />
                    <div className="flex-1 p-3 flex flex-col items-end">
                        <span className="text-[9px] font-black uppercase tracking-wider text-slate-400 mb-0.5">BOLÍVARES</span>
                        <span className="text-xl sm:text-2xl font-black text-brand dark:text-brand leading-none">
                            {formatBs(cartTotalBs)}
                        </span>
                    </div>
                </div>

                {/* Botones de acción */}
                <div className="flex gap-2">
                    <button
                        disabled={cart.length === 0}
                        onClick={onCheckout}
                        className="w-full py-3 bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed text-white font-black text-sm rounded-xl flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 active:scale-[0.98] transition-all"
                    >
                        <CheckCircle size={18} className="opacity-80" />
                        COBRAR
                        <kbd className="bg-white/20 px-1.5 py-0.5 rounded text-[9px] font-mono leading-none">F9</kbd>
                    </button>
                </div>
            </div>
        </div>
    );
}
