import React from 'react';
import { ShoppingCart, Plus, Minus, X, CheckCircle, Package, Trash2, DollarSign, Percent, Tag, Gift, Sliders, Beer, Calculator, Receipt, Keyboard } from 'lucide-react';
import ProductImage from '../common/ProductImage';
import { formatBs, formatCop, getCop, formatUsd } from '../../utils/calculatorUtils';
import { mulR, subR, round2, sumR } from '../../utils/dinero';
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

const CartPanel = React.memo(function CartPanel({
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
    onClearDiscount,
    onOpenItemDiscount,
    onClearItemDiscount,
    itemDiscountBreakdown = [],
    updateQty,
    removeFromCart,
    onCheckout,
    onClearCart,
    onOpenCustomAmount,
    onOpenLastReceipt,
    triggerHaptic,
    cartSelectedIndex,
    copEnabled,
    copPrimary,
    tasaCop,
    onEditModularCombo
}) {
    const isCajero = useAuthStore(s => s.requireLogin && s.usuarioActivo?.rol === 'CAJERO');
    const [editingQtyId, setEditingQtyId] = React.useState(null);
    const [quickQtyId, setQuickQtyId] = React.useState(null);
    const [tempQty, setTempQty] = React.useState('');
    const inputRef = React.useRef(null);

    // Desglose visual por línea (descuento por artículo + reparto proporcional exacto del descuento general)
    const lineDisplays = React.useMemo(() => {
        const base = cart.map((item, idx) => {
            if (!item) return null;
            const grossUsd = mulR(item.priceUsd, item.qty);
            const grossBs = itemBsLine(item, effectiveRate, bcvRate);
            const lineDisc = itemDiscountBreakdown?.[idx];
            const itemDiscUsd = lineDisc?.discountUsd > 0 ? lineDisc.discountUsd : 0;
            const itemDiscBs = lineDisc?.discountBs > 0 ? lineDisc.discountBs : 0;
            const afterItemUsd = itemDiscUsd > 0 ? lineDisc.netUsd : grossUsd;
            const afterItemBs = itemDiscBs > 0 ? lineDisc.netBs : grossBs;
            return { grossUsd, grossBs, lineDisc, itemDiscUsd, itemDiscBs, afterItemUsd, afterItemBs };
        });

        const globalDiscUsd = discountData?.globalDiscountAmountUsd > 0 ? discountData.globalDiscountAmountUsd : 0;
        const totalAfterItemUsd = sumR(base.map(b => b?.afterItemUsd || 0));
        const totalAfterItemBs = sumR(base.map(b => b?.afterItemBs || 0));
        const globalDiscBs = globalDiscUsd > 0
            ? Math.max(0, subR(totalAfterItemBs, cartTotalBs))
            : 0;

        let lastPositiveIdx = -1;
        base.forEach((b, i) => { if (b && b.afterItemUsd > 0) lastPositiveIdx = i; });

        let assignedGlobalUsd = 0;
        let assignedGlobalBs = 0;

        return base.map((b, idx) => {
            if (!b) return null;
            let proRataUsd = 0;
            let proRataBs = 0;

            if (globalDiscUsd > 0 && b.afterItemUsd > 0 && totalAfterItemUsd > 0) {
                if (idx === lastPositiveIdx) {
                    proRataUsd = Math.max(0, subR(globalDiscUsd, assignedGlobalUsd));
                    proRataBs = Math.max(0, subR(globalDiscBs, assignedGlobalBs));
                } else {
                    const weight = b.afterItemUsd / totalAfterItemUsd;
                    proRataUsd = round2(globalDiscUsd * weight);
                    proRataBs = round2(globalDiscBs * weight);
                    assignedGlobalUsd = round2(assignedGlobalUsd + proRataUsd);
                    assignedGlobalBs = round2(assignedGlobalBs + proRataBs);
                }
            }

            const finalUsd = Math.max(0, subR(b.afterItemUsd, proRataUsd));
            const finalBs = Math.max(0, subR(b.afterItemBs, proRataBs));
            const totalDiscUsd = round2(b.itemDiscUsd + proRataUsd);
            const totalDiscBs = round2(b.itemDiscBs + proRataBs);

            return {
                ...b,
                proRataUsd,
                proRataBs,
                finalUsd,
                finalBs,
                totalDiscUsd,
                totalDiscBs,
                hasItemDisc: b.itemDiscUsd > 0,
                hasAnyDisc: totalDiscUsd > 0.004 || totalDiscBs > 0.004,
            };
        });
    }, [cart, effectiveRate, bcvRate, itemDiscountBreakdown, discountData, cartTotalBs]);

    const handleQtyClick = (item, fallbackId) => {
        if (!item) return;
        const id = item.id || fallbackId;
        if (item.isWeight) {
            setQuickQtyId(null);
            setEditingQtyId(id);
            setTempQty(String(item.qty ?? ''));
            setTimeout(() => inputRef.current?.focus(), 50);
            return;
        }
        setEditingQtyId(null);
        setQuickQtyId(prev => (prev === id ? null : id));
    };

    const openManualQtyInput = (item, fallbackId) => {
        if (!item) return;
        const id = item.id || fallbackId;
        setQuickQtyId(null);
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
            <div className="shrink-0 px-3.5 py-2.5 border-b border-slate-100 dark:border-slate-800 bg-brand dark:bg-brand rounded-t-2xl sm:rounded-t-3xl relative z-10">
                <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-black text-white flex items-center gap-2 shrink-0">
                        <ShoppingCart size={16} className="opacity-85" />
                        Cesta ({cartItemCount})
                    </span>
                    {cart.length > 0 && (
                        <div className="flex items-center gap-1.5">
                            {onOpenDiscount && (
                                discountData?.value > 0 ? (
                                    <div className="inline-flex items-center rounded-xl bg-amber-400 text-slate-900 shadow-xs overflow-hidden">
                                        <button
                                            type="button"
                                            onClick={() => { triggerHaptic && triggerHaptic(); onOpenDiscount(); }}
                                            aria-label="Editar descuento general"
                                            title="Editar descuento a toda la venta"
                                            className="min-h-[36px] pl-2.5 pr-1.5 py-1 text-xs font-black flex items-center gap-1 hover:bg-amber-300 transition-colors active:scale-95"
                                        >
                                            <Receipt size={13} strokeWidth={2.5} />
                                            <span>
                                                {discountData.type === 'percentage'
                                                    ? `Total -${discountData.value}%`
                                                    : `Total -$${(discountData.globalDiscountAmountUsd || discountData.amountUsd || 0).toFixed(2)}`}
                                            </span>
                                        </button>
                                        {onClearDiscount && (
                                            <button
                                                type="button"
                                                onClick={() => { triggerHaptic && triggerHaptic(); onClearDiscount(); }}
                                                aria-label="Quitar descuento general"
                                                title="Quitar descuento general"
                                                className="min-h-[36px] px-2 py-1 border-l border-amber-500/50 hover:bg-red-500 hover:text-white transition-colors active:scale-95 flex items-center justify-center"
                                            >
                                                <X size={13} strokeWidth={3} />
                                            </button>
                                        )}
                                    </div>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => { triggerHaptic && triggerHaptic(); onOpenDiscount(); }}
                                        aria-label="Descuento a toda la venta"
                                        title="Aplicar descuento general a toda la cesta"
                                        className="min-h-[36px] px-2.5 py-1 rounded-xl text-xs font-black flex items-center gap-1 transition-colors active:scale-95 bg-white/15 hover:bg-white/25 text-white"
                                    >
                                        <Receipt size={13} strokeWidth={2.5} />
                                        <span>Desc. total</span>
                                    </button>
                                )
                            )}
                            {onClearCart && (
                                <button
                                    type="button"
                                    onClick={() => { triggerHaptic && triggerHaptic(); onClearCart(); }}
                                    aria-label="Vaciar cesta"
                                    className="min-h-[36px] px-2.5 py-1 rounded-xl bg-white/15 hover:bg-red-500/90 text-white text-xs font-bold flex items-center gap-1 transition-colors active:scale-95"
                                >
                                    <Trash2 size={13} />
                                    <span>Vaciar</span>
                                </button>
                            )}
                        </div>
                    )}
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
                    <div className="relative z-10 flex-1 flex flex-col justify-end items-center pb-3 gap-3 text-center">
                        <p className="text-xs font-black text-slate-400 dark:text-slate-500 uppercase tracking-widest">
                            Tu cesta está vacía
                        </p>
                        {(onOpenCustomAmount || onOpenLastReceipt) && (
                            <div className="w-full flex items-center justify-center gap-2 pt-1">
                                {onOpenCustomAmount && (
                                    <button
                                        type="button"
                                        onClick={() => { triggerHaptic && triggerHaptic(); onOpenCustomAmount(); }}
                                        className="flex-1 min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/90 dark:bg-slate-800/80 hover:border-brand text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors active:scale-95 shadow-xs"
                                    >
                                        <Calculator size={14} className="text-brand shrink-0" />
                                        <span>Monto Libre</span>
                                    </button>
                                )}
                                {onOpenLastReceipt && (
                                    <button
                                        type="button"
                                        onClick={onOpenLastReceipt}
                                        className="flex-1 min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/90 dark:bg-slate-800/80 hover:border-emerald-400 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors active:scale-95 shadow-xs"
                                    >
                                        <Receipt size={14} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                                        <span>Último ticket</span>
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="relative z-10 space-y-1.5">
                        {cart.map((item, idx) => {
                            if (!item) return null;
                            const itemId = item.id || `cart_item_${idx}`;
                            const qtyDisplay = item.isWeight ? `${(item.qty || 0).toFixed(3)} Kg` : (item.qty ?? 0);
                            const isCustomProduct = String(item.id ?? '').startsWith('custom_') || item.name === 'Venta Libre';
                            const isEditing = editingQtyId === itemId;
                            const isQuickOpen = quickQtyId === itemId;
                            const isSelected = cartSelectedIndex === idx;
                            const ld = lineDisplays[idx];
                            const hasItemDisc = ld?.hasItemDisc || false;
                            const hasAnyDisc = ld?.hasAnyDisc || false;
                            const grossUsd = ld?.grossUsd ?? mulR(item.priceUsd, item.qty);
                            const grossBs = ld?.grossBs ?? itemBsLine(item, effectiveRate, bcvRate);
                            const finalUsd = ld?.finalUsd ?? grossUsd;
                            const finalBs = ld?.finalBs ?? grossBs;
                            const totalDiscUsd = ld?.totalDiscUsd ?? 0;
                            const totalDiscBs = ld?.totalDiscBs ?? 0;
                            const isProRataOnly = !hasItemDisc && (ld?.proRataUsd || 0) > 0;
                            const isMultiCart = cart.length > 1;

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
                                <div key={itemId} className={`rounded-xl sm:rounded-2xl p-2 border flex flex-col gap-1.5 transition-all ${cardBgClass}`}>
                                    {/* Fila 1: Mini foto + Nombre + Total de línea + botón ✕ limpio sin encimarse */}
                                    <div className="flex items-center gap-2 min-w-0">
                                        <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 overflow-hidden ${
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
                                                    <DollarSign size={18} />
                                                ) : item.isCombo ? (
                                                    <Gift size={18} className="text-amber-500" />
                                                ) : (
                                                    <Package size={15} className="text-slate-300" />
                                                )}
                                            />
                                        </div>

                                        <div className="flex-1 min-w-0">
                                            <p className="text-xs font-bold text-slate-800 dark:text-slate-100 leading-snug line-clamp-2 break-words">{item.name}</p>
                                            {(item._mode === 'box' || item._mode === 'halfBox' || item.isCombo) && (
                                                <div className="flex items-center gap-1 mt-0.5">
                                                    {item._mode === 'box' && (
                                                        <span className="shrink-0 text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-600 dark:bg-blue-400/10 dark:text-blue-400">
                                                            Caja {item.boxUnits || ''}
                                                        </span>
                                                    )}
                                                    {item._mode === 'halfBox' && (
                                                        <span className="shrink-0 text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-600 dark:bg-purple-400/10 dark:text-purple-400">
                                                            ½ Caja {item.halfBoxUnits || ''}
                                                        </span>
                                                    )}
                                                    {item.isCombo && (
                                                        <span className="shrink-0 text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-600 dark:bg-amber-400/10 dark:text-amber-400">
                                                            Combo
                                                        </span>
                                                    )}
                                                </div>
                                            )}
                                        </div>

                                        {/* Total de línea (con precio tachado y ahorro visible si tiene descuento propio o general) */}
                                        <div className="text-right shrink-0">
                                            {copEnabled && tasaCop > 0 && copPrimary ? (
                                                <p className="text-xs sm:text-sm font-black text-amber-600 dark:text-amber-400 leading-none">
                                                    {formatCop(mulR(getCop(item, tasaCop), item.qty))} COP
                                                </p>
                                            ) : (
                                                <>
                                                    {hasAnyDisc && (
                                                        <div className="flex items-center justify-end gap-1 mb-0.5">
                                                            <span className="text-[10px] font-bold text-slate-400 line-through leading-none">
                                                                ${formatUsd(grossUsd)}
                                                            </span>
                                                            {hasItemDisc && onClearItemDiscount ? (
                                                                <button
                                                                    type="button"
                                                                    onClick={(e) => {
                                                                        e.stopPropagation();
                                                                        onClearItemDiscount(idx);
                                                                    }}
                                                                    title="Quitar descuento de este artículo"
                                                                    aria-label="Quitar descuento de este artículo"
                                                                    className="text-[9px] font-black px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/50 hover:bg-red-100 hover:text-red-600 text-amber-700 dark:text-amber-300 leading-none inline-flex items-center gap-0.5 transition-colors active:scale-95"
                                                                >
                                                                    <span>
                                                                        {!(ld?.proRataUsd > 0) && item.discount?.type === 'percentage'
                                                                            ? `-${item.discount.value}%`
                                                                            : !(ld?.proRataUsd > 0) && item.discount?.type === 'fixed_bs'
                                                                                ? `-${formatBs(totalDiscBs)} Bs`
                                                                                : `-$${formatUsd(totalDiscUsd)}`}
                                                                    </span>
                                                                    <X size={9} strokeWidth={3} />
                                                                </button>
                                                            ) : (
                                                                <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300 leading-none">
                                                                    {isProRataOnly && isMultiCart
                                                                        ? `Desc. -$${formatUsd(totalDiscUsd)}`
                                                                        : `-$${formatUsd(totalDiscUsd)}`}
                                                                </span>
                                                            )}
                                                        </div>
                                                    )}
                                                    <p className={`text-sm font-black leading-none ${hasAnyDisc ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-white'}`}>
                                                        ${formatUsd(finalUsd)}
                                                    </p>
                                                    <p className="text-[10px] font-bold text-brand dark:text-brand leading-tight mt-0.5">
                                                        {formatBs(finalBs)} Bs
                                                    </p>
                                                </>
                                            )}
                                        </div>

                                        {/* Botón ✕ siempre visible, alineado sin tapar el precio */}
                                        <button
                                            type="button"
                                            aria-label="Eliminar del carrito"
                                            onClick={() => removeFromCart(itemId)}
                                            className="w-9 h-9 shrink-0 flex items-center justify-center bg-red-50 dark:bg-red-950/50 text-red-500 hover:bg-red-100 dark:hover:bg-red-900/60 border border-red-100 dark:border-red-900/40 rounded-xl transition-colors active:scale-95"
                                        >
                                            <X size={15} strokeWidth={2.5} />
                                        </button>
                                    </div>

                                    {/* Detalles de combo modular / consumo en sitio si aplican */}
                                    {item.isModular && item.modularSelections?.length > 0 && (
                                        <div className="space-y-0.5 border-l-2 border-purple-400 pl-2 py-0.5">
                                            {item.modularSelections.map((sel, sIdx) => (
                                                <div key={sIdx} className="text-[10px] font-semibold text-purple-700 dark:text-purple-300 leading-tight">
                                                    ↳ {sel.qty}x {sel.productName}
                                                </div>
                                            ))}
                                            {onEditModularCombo && (
                                                <button
                                                    type="button"
                                                    onClick={() => onEditModularCombo(item)}
                                                    className="mt-1 text-[10px] font-black text-purple-600 dark:text-purple-300 bg-purple-100 dark:bg-purple-900/40 hover:bg-purple-200 px-2 py-1 rounded-lg inline-flex items-center gap-1 transition-colors cursor-pointer"
                                                >
                                                    <Sliders size={10} /> Cambiar opciones
                                                </button>
                                            )}
                                        </div>
                                    )}

                                    {item.isDeferredConsumption && (
                                        <div className="border-l-2 border-amber-500 pl-2 py-0.5 bg-amber-50/50 dark:bg-amber-950/20 rounded-r-lg flex items-center justify-between gap-2">
                                            <span className="text-[10px] font-black text-amber-700 dark:text-amber-300 inline-flex items-center gap-1">
                                                <Beer size={12} className="shrink-0" /> Consumo en sitio
                                            </span>
                                            <span className="text-[10px] font-bold text-amber-900/70 dark:text-amber-400 truncate">
                                                {item.deferredCustomerRef || 'Cliente'}
                                            </span>
                                        </div>
                                    )}

                                    {/* Fila 2: Precio unitario + Controles táctiles (% y - / qty / +) */}
                                    <div className="flex items-center justify-between gap-2 pt-0.5">
                                        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                                            <span className="text-[10px] font-black text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-900/30 px-1.5 py-0.5 rounded">
                                                ${formatUsd(item.priceUsd)} c/u
                                            </span>
                                            <span className="text-[10px] font-semibold text-slate-400 truncate">
                                                {formatBs(itemBsUnit(item, effectiveRate, bcvRate))} Bs
                                            </span>
                                        </div>

                                        <div className="flex items-center gap-1 shrink-0">
                                            {onOpenItemDiscount && (
                                                <button
                                                    type="button"
                                                    aria-label="Descuento solo a este producto"
                                                    title={hasItemDisc ? 'Editar descuento de este producto' : 'Descuento solo a este producto'}
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        triggerHaptic && triggerHaptic();
                                                        onOpenItemDiscount(item, idx, grossUsd, grossBs);
                                                    }}
                                                    className={`h-10 px-2.5 rounded-xl flex items-center justify-center gap-1 text-[11px] font-black transition-colors border active:scale-95 ${hasItemDisc
                                                        ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-700'
                                                        : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:text-amber-600 dark:hover:text-amber-400 border-slate-200 dark:border-slate-700 hover:border-amber-300'}`}
                                                >
                                                    <Tag size={12} strokeWidth={2.5} />
                                                    <span>
                                                        {hasItemDisc
                                                            ? (item.discount?.type === 'fixed_bs'
                                                                ? `-${formatBs(ld?.itemDiscBs || 0)} Bs`
                                                                : `-$${(ld?.itemDiscUsd || 0).toFixed(2)}`)
                                                            : 'Precio'}
                                                    </span>
                                                </button>
                                            )}
                                            <div className="flex items-center bg-slate-50 dark:bg-slate-800 rounded-xl p-0.5 border border-slate-200 dark:border-slate-700">
                                                <button type="button" aria-label="Quitar uno" onClick={() => updateQty(itemId, item.isWeight ? -0.1 : -1)} className="w-10 h-10 flex items-center justify-center text-slate-500 hover:text-red-500 transition-colors rounded-lg active:bg-slate-200 dark:active:bg-slate-700"><Minus size={16} strokeWidth={3} /></button>

                                                {isEditing ? (
                                                    <input
                                                        ref={inputRef}
                                                        type="number"
                                                        value={tempQty}
                                                        onChange={e => setTempQty(e.target.value)}
                                                        onBlur={() => submitCustomQty(item, itemId)}
                                                        onKeyDown={e => { if (e.key === 'Enter') submitCustomQty(item, itemId); }}
                                                        className="w-12 h-10 text-center font-black text-slate-700 bg-white dark:bg-slate-900 dark:text-white border border-emerald-500 rounded-lg text-xs outline-none"
                                                        step={item.isWeight ? '0.01' : '1'}
                                                    />
                                                ) : (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleQtyClick(item, itemId)}
                                                        title="Toca para sumar +2, +6, +12 o escribir cantidad"
                                                        className={`min-w-[38px] h-10 px-1 flex items-center justify-center text-center font-black text-xs rounded-lg transition-colors ${
                                                            isQuickOpen
                                                                ? 'bg-brand text-white'
                                                                : 'text-slate-700 dark:text-white hover:text-brand'
                                                        }`}
                                                    >
                                                        {qtyDisplay}
                                                    </button>
                                                )}

                                                <button type="button" aria-label="Agregar uno" onClick={() => updateQty(itemId, item.isWeight ? 0.1 : 1)} className="w-10 h-10 flex items-center justify-center text-slate-500 hover:text-emerald-500 transition-colors rounded-lg active:bg-slate-200 dark:active:bg-slate-700"><Plus size={16} strokeWidth={3} /></button>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Mini barra táctil de multiplicación rápida (+2, +6, +12, Teclado) */}
                                    {isQuickOpen && !item.isWeight && (
                                        <div className="flex items-center gap-1.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                                            {[2, 6, 12].map(delta => (
                                                <button
                                                    key={delta}
                                                    type="button"
                                                    onClick={() => {
                                                        triggerHaptic && triggerHaptic();
                                                        updateQty(itemId, delta);
                                                        setQuickQtyId(null);
                                                    }}
                                                    className="flex-1 min-h-[38px] rounded-xl bg-brand-light dark:bg-brand/20 text-brand-dark dark:text-brand font-black text-xs hover:bg-brand hover:text-white transition-colors active:scale-95"
                                                >
                                                    +{delta}
                                                </button>
                                            ))}
                                            <button
                                                type="button"
                                                onClick={() => openManualQtyInput(item, itemId)}
                                                className="min-h-[38px] px-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-bold text-xs inline-flex items-center gap-1 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors active:scale-95"
                                                title="Escribir cantidad exacta"
                                            >
                                                <Keyboard size={13} />
                                                <span>Otro</span>
                                            </button>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>

            {/* Footer — compacto en 1366×768, siempre visible abajo */}
            <div className="shrink-0 p-3 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 rounded-b-2xl sm:rounded-b-3xl space-y-2">
                {/* Subtotal + Descuento: solo visible cuando SÍ hay descuento aplicado */}
                {discountData?.active && (
                    <div className="flex justify-between items-center text-xs font-bold px-1">
                        <span className="text-slate-400">
                            Subtotal ${cartSubtotalUsd.toFixed(2)}
                        </span>
                        <span className="text-amber-600 dark:text-amber-400 font-black">
                            {copEnabled && tasaCop > 0 && copPrimary
                                ? `-${formatCop(mulR(discountData.amountUsd, tasaCop))} COP`
                                : `-$${discountData.amountUsd.toFixed(2)}`}
                        </span>
                    </div>
                )}

                {/* Caja de totales doble columna compacta */}
                <div className="flex rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-slate-50/50 dark:bg-slate-950/20">
                    <div className="flex-1 px-3 py-2 flex flex-col items-start">
                        <span className="text-[9px] font-black uppercase tracking-wider text-slate-400">TOTAL $</span>
                        <span className="text-xl font-black text-slate-900 dark:text-white leading-tight tabular-nums">
                            ${cartTotalUsd.toFixed(2)}
                        </span>
                    </div>
                    <div className="w-px bg-slate-200 dark:bg-slate-800" />
                    <div className="flex-1 px-3 py-2 flex flex-col items-end">
                        <span className="text-[9px] font-black uppercase tracking-wider text-slate-400">BOLÍVARES</span>
                        <span className="text-xl font-black text-brand dark:text-brand leading-tight tabular-nums">
                            {formatBs(cartTotalBs)}
                        </span>
                    </div>
                </div>

                {/* Botón principal COBRAR con el monto integrado */}
                <button
                    type="button"
                    disabled={cart.length === 0}
                    onClick={onCheckout}
                    className="w-full min-h-[48px] py-3 bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed text-white font-black text-sm rounded-xl flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 active:scale-[0.98] transition-all"
                >
                    <CheckCircle size={18} className="opacity-85" />
                    <span>
                        {cart.length > 0 ? `COBRAR · $${cartTotalUsd.toFixed(2)}` : 'COBRAR'}
                    </span>
                </button>
            </div>
        </div>
    );
});

export default CartPanel;
