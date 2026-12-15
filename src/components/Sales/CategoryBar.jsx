import { memo, useState, useEffect, useRef, useMemo } from 'react';
import { Package, Calculator, ChevronDown, Gift, Sparkles, SlidersHorizontal, Eye, EyeOff } from 'lucide-react';
import { BODEGA_CATEGORIES, getCategoryIcon, CATEGORY_COLORS } from '../../config/categories';
import { formatBs, getUsd } from '../../utils/calculatorUtils';
import { calculatePricing, resolveBsRoundingStep } from '../../utils/productProcessor';
import ProductImage from '../common/ProductImage';

const PAGE_SIZE = 30;

function CategoryBar({
    selectedCategory,
    setSelectedCategory,
    filteredByCategory,
    addToCart,
    triggerHaptic,
    searchTerm = '',
    onOpenCustomAmount,
    products = [],
    copEnabled,
    copPrimary,
    tasaCop,
    effectiveRate,
    bsRoundingStep,
    hideOutOfStock = false,
    onToggleHideOutOfStock,
    outOfStockCount = 0,
    categories = [],
}) {
    const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
    const categoryScrollRef = useRef(null);

    // Reset pagination when category changes
    useEffect(() => {
        setVisibleCount(PAGE_SIZE);
    }, [selectedCategory]);

    // Wheel → scroll horizontal sin advertencia de evento pasivo
    useEffect(() => {
        const el = categoryScrollRef.current;
        if (!el) return;
        const handler = (e) => {
            if (e.deltaY !== 0) {
                e.preventDefault();
                el.scrollLeft += e.deltaY;
            }
        };
        el.addEventListener('wheel', handler, { passive: false });
        return () => el.removeEventListener('wheel', handler);
    }, []);

    const visibleProducts = useMemo(
        () => filteredByCategory.slice(0, visibleCount),
        [filteredByCategory, visibleCount],
    );
    const hasMore = filteredByCategory.length > visibleCount;
    const allowNegativeStock = useMemo(() => {
        try {
            return localStorage.getItem('allow_negative_stock') === 'true';
        } catch {
            return false;
        }
    }, []);
    const activeBsRoundingStep = useMemo(
        () => resolveBsRoundingStep(bsRoundingStep),
        [bsRoundingStep],
    );

    // Pre-cálculo O(N) único de conteos y categorías activas (en vez de 2 bucles O(C×N) por render)
    const { activeCategories, categoryCounts } = useMemo(() => {
        const counts = new Map();
        for (let i = 0; i < products.length; i++) {
            const catId = products[i]?.category;
            if (catId) counts.set(catId, (counts.get(catId) || 0) + 1);
        }
        counts.set('todos', products.length);
        const list = categories && categories.length > 0 ? categories : BODEGA_CATEGORIES;
        const active = list.filter((cat) => cat.id === 'todos' || (counts.get(cat.id) || 0) > 0);
        return { activeCategories: active, categoryCounts: counts };
    }, [products, categories]);

    return (
        <div className={`relative ${searchTerm.length === 0 ? 'lg:flex-1 lg:overflow-hidden lg:flex lg:flex-col lg:min-h-0' : ''}`}>
            
            {/* Category Chips Container with Mask + Filtro Existencia */}
            <div className="flex items-center gap-2 mb-2 shrink-0">
                <div className="relative horizontal-scroll-mask flex-1 min-w-0">
                    <div
                        ref={categoryScrollRef}
                        className="shrink-0 flex items-center gap-1.5 overflow-x-auto py-1 pl-0.5 pr-10 scrollbar-hide"
                    >
                        {/* Monto Libre Button */}
                        <button
                            type="button"
                            onClick={() => { triggerHaptic && triggerHaptic(); onOpenCustomAmount && onOpenCustomAmount(); }}
                            className="shrink-0 min-h-[44px] flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-black transition-all active:scale-95 bg-brand-light dark:bg-surface-800/30 text-brand-dark dark:text-brand border border-surface-300 dark:border-surface-700 hover:bg-brand-light shadow-sm"
                        >
                            <Calculator size={14} />
                            Monto Libre
                        </button>

                        {/* Divider */}
                        <div className="w-px h-6 bg-slate-200 dark:bg-slate-700 my-auto mx-0.5 rounded-full shrink-0" />

                        {/* Show categories with products */}
                        {activeCategories.map(cat => {
                            const isActive = selectedCategory === cat.id;
                            const count = categoryCounts.get(cat.id) || 0;
                            const catColorClass = CATEGORY_COLORS[cat.color] || 'bg-emerald-500 text-white';

                            return (
                                <button
                                    type="button"
                                    key={cat.id}
                                    onClick={() => { triggerHaptic && triggerHaptic(); setSelectedCategory(isActive && cat.id !== 'todos' ? 'todos' : cat.id); }}
                                    className={`shrink-0 min-h-[44px] flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-all active:scale-95 border ${
                                        isActive
                                            ? `${catColorClass} shadow-sm border-transparent`
                                            : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-brand'
                                    }`}
                                >
                                    {(() => {
                                        const CatIcon = getCategoryIcon(cat.id, cat.label);
                                        return CatIcon ? <CatIcon size={13} /> : null;
                                    })()}
                                    <span>{cat.label}</span>
                                    <span className={`text-[10px] ${isActive ? 'opacity-90' : 'text-slate-400 dark:text-slate-500'}`}>
                                        · {count}
                                    </span>
                                </button>
                            );
                        })}
                        {/* Spacer to prevent clipping on scroll */}
                        <div className="shrink-0 w-8 h-px" />
                    </div>
                </div>

                {/* Toggle Solo con existencia (44px táctil) */}
                {onToggleHideOutOfStock && outOfStockCount > 0 && (
                    <button
                        type="button"
                        onClick={() => { triggerHaptic && triggerHaptic(); onToggleHideOutOfStock(); }}
                        title={hideOutOfStock ? `Mostrar ${outOfStockCount} productos agotados` : 'Ocultar productos agotados'}
                        className={`shrink-0 min-h-[44px] flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border transition-all active:scale-95 ${
                            hideOutOfStock
                                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                                : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:border-slate-300'
                        }`}
                    >
                        {hideOutOfStock ? <EyeOff size={14} /> : <Eye size={14} />}
                        <span className="hidden sm:inline">{hideOutOfStock ? 'Solo disp.' : 'Ver agotados'}</span>
                        <span className="text-[10px] opacity-80">({outOfStockCount})</span>
                    </button>
                )}
            </div>

            {/* Product Grid — oculta con CSS al buscar para no desmontar y reconstruir las 30 tarjetas */}
            <div className={searchTerm.length > 0 ? 'hidden' : 'flex-1 overflow-y-auto min-h-0 pb-2'}>
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-5 gap-2.5">
                        {visibleProducts.map(p => {
                            const isOut = (p.stock ?? 0) <= 0;
                            const isDisallowed = isOut && !allowNegativeStock;
                            const CatIcon = getCategoryIcon(p.category) || Package;
                            const isModularCombo = p.isCombo && (p.isModular || (p.modularGroups && p.modularGroups.length > 0));
                            const unitPricing = calculatePricing(p, effectiveRate, null, 'unit', activeBsRoundingStep);
                            const isBsFijo = unitPricing.mode === 'bs_fijo';
                            const displayUsd = isBsFijo ? unitPricing.unitPriceUsd : getUsd(p, tasaCop);
                            const boxPricing = p.sellByBox ? calculatePricing(p, effectiveRate, null, 'box', activeBsRoundingStep) : null;
                            const halfBoxPricing = p.sellByHalfBox ? calculatePricing(p, effectiveRate, null, 'halfBox', activeBsRoundingStep) : null;

                            const comboBorderClass = p.isCombo
                                ? isModularCombo
                                    ? 'border-purple-300 dark:border-purple-900/60 bg-purple-50/20 dark:bg-purple-950/10 shadow-sm shadow-purple-500/10 hover:border-purple-500 hover:shadow-purple-500/20'
                                    : 'border-violet-200 dark:border-violet-900/40 bg-violet-50/20 dark:bg-violet-950/10 hover:border-violet-400'
                                : isOut
                                    ? 'border-red-200/80 dark:border-red-900/40 bg-red-50/10 dark:bg-red-950/10 hover:border-red-300'
                                    : 'border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-brand/40 hover:shadow-md';

                            return (
                                <button
                                    key={p.id}
                                    type="button"
                                    onClick={() => addToCart(p)}
                                    className={`relative border rounded-2xl p-2.5 flex flex-col text-left transition-colors transition-transform active:scale-95 cursor-pointer ${comboBorderClass} ${isDisallowed ? 'opacity-70' : ''}`}
                                >
                                    {/* Badge identificador de combo o Bs Fijo — esquina superior izquierda */}
                                    {p.isCombo ? (
                                        isModularCombo ? (
                                            <span className="absolute top-1.5 left-1.5 z-10 bg-gradient-to-r from-purple-600 to-indigo-600 text-white rounded-md px-1.5 py-0.5 text-[9px] font-black tracking-wider flex items-center gap-1 shadow-md shadow-purple-500/20">
                                                <Sparkles size={10} /> MODULAR
                                            </span>
                                        ) : (
                                            <span className="absolute top-1.5 left-1.5 z-10 bg-violet-100 dark:bg-violet-950/80 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800/60 rounded-md px-1.5 py-0.5 text-[9px] font-black tracking-wider flex items-center gap-1">
                                                <Gift size={10} /> COMBO
                                            </span>
                                        )
                                    ) : isBsFijo ? (
                                        <span className="absolute top-1.5 left-1.5 z-10 bg-emerald-100 dark:bg-emerald-950/80 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 rounded-md px-1.5 py-0.5 text-[9px] font-black tracking-wide">
                                            Bs Fijo
                                        </span>
                                    ) : null}

                                    {/* Badge de stock — esquina superior derecha */}
                                    <span className={`absolute top-1.5 right-1.5 z-10 border rounded px-1.5 py-0.5 text-[9px] font-black leading-none shadow-sm
                                        ${isOut
                                            ? 'bg-red-50 text-red-700 border-red-100 dark:bg-red-950/20 dark:text-red-400 dark:border-red-900/50'
                                            : p.isCombo
                                                ? 'bg-purple-100 text-purple-700 border-purple-200 dark:bg-purple-950 text-purple-700 dark:text-purple-300 dark:border-purple-800'
                                                : 'bg-emerald-50 text-emerald-700 border-emerald-100 dark:bg-emerald-900/20 dark:text-emerald-400 dark:border-emerald-800'
                                        }`}
                                    >
                                        {isOut ? 'Agotado' : `${p.stock ?? 0} disp.`}
                                    </span>

                                    {/* Imagen centrada */}
                                    <div className="w-full aspect-square rounded-lg bg-slate-50 dark:bg-slate-950 flex items-center justify-center mb-2 overflow-hidden relative">
                                        <ProductImage
                                            src={p.image}
                                            alt={p.name}
                                            className="w-full h-full object-contain"
                                            fallback={<CatIcon size={24} className="text-slate-300" />}
                                        />
                                    </div>

                                    {/* Nombre: izquierda, 2 líneas */}
                                    <p className="text-xs font-bold text-slate-800 dark:text-slate-100 leading-tight line-clamp-2 mb-1 min-h-[2.4em]">{p.name}</p>

                                    {/* Pie identificador de contenido de Combo */}
                                    {p.isCombo && (
                                        <div className="mb-1">
                                            {isModularCombo ? (
                                                <span className="text-[10px] font-black text-purple-600 dark:text-purple-400 flex items-center gap-1">
                                                    <SlidersHorizontal size={11} className="text-purple-500 shrink-0" /> Armable libre
                                                </span>
                                            ) : (
                                                <span className="text-[10px] font-bold text-violet-600 dark:text-violet-400 flex items-center gap-1">
                                                    <Package size={11} className="text-violet-500 shrink-0" /> {p.comboItems?.length || 0} ítems fijos
                                                </span>
                                            )}
                                        </div>
                                    )}

                                    {/* Precio principal: sincronizado con el motor de precios */}
                                    {isBsFijo ? (
                                        <>
                                            <p className="text-sm font-extrabold text-brand dark:text-brand leading-none mt-auto">
                                                Bs {formatBs(unitPricing.unitPriceBs)}
                                            </p>
                                            <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 mt-0.5 leading-none">
                                                Ref. ${displayUsd.toFixed(2)}
                                            </p>
                                        </>
                                    ) : (
                                        <>
                                            <p className="text-sm font-extrabold text-slate-900 dark:text-white leading-none mt-auto">
                                                ${displayUsd.toFixed(2)}
                                            </p>
                                            <p className="text-[11px] font-bold text-brand dark:text-brand mt-0.5 leading-none">
                                                Bs {formatBs(unitPricing.unitPriceBs)}
                                            </p>
                                        </>
                                    )}

                                    {/* Formatos Caja / ½ Caja */}
                                    {(p.sellByBox || p.sellByHalfBox) && (
                                        <div className="w-full mt-1.5 pt-1 border-t border-slate-100 dark:border-slate-800/60 space-y-0.5 text-left">
                                            {p.sellByBox && boxPricing && (
                                                <p className="text-[10px] font-black text-[#193275] dark:text-brand flex items-center justify-between gap-1 leading-tight">
                                                    <span className="flex items-center gap-1 shrink-0"><Package size={10} /> Caja</span>
                                                    <span className="truncate">
                                                        ${boxPricing.unitPriceUsd.toFixed(2)} · {formatBs(boxPricing.unitPriceBs)} Bs
                                                    </span>
                                                </p>
                                            )}
                                            {p.sellByHalfBox && halfBoxPricing && (
                                                <p className="text-[10px] font-black text-purple-600 dark:text-purple-400 flex items-center justify-between gap-1 leading-tight">
                                                    <span className="flex items-center gap-1 shrink-0"><Package size={10} /> ½ Caja</span>
                                                    <span className="truncate">
                                                        ${halfBoxPricing.unitPriceUsd.toFixed(2)} · {formatBs(halfBoxPricing.unitPriceBs)} Bs
                                                    </span>
                                                </p>
                                            )}
                                        </div>
                                    )}
                                </button>
                            );
                        })}
                    </div>

                    {/* Load More button */}
                    {hasMore && (
                        <div className="flex justify-center mt-3">
                            <button
                                type="button"
                                onClick={() => { triggerHaptic && triggerHaptic(); setVisibleCount(prev => prev + PAGE_SIZE); }}
                                className="min-h-[44px] flex items-center gap-1.5 px-5 py-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:border-brand hover:text-brand-dark transition-all active:scale-95 shadow-sm"
                            >
                                <ChevronDown size={14} />
                                Ver más ({filteredByCategory.length - visibleCount} restantes)
                            </button>
                        </div>
                    )}

                    {filteredByCategory.length === 0 && (
                        <div className="text-center py-10 space-y-2">
                            <Package size={32} className="mx-auto text-slate-300 dark:text-slate-700" />
                            <p className="text-xs text-slate-400 font-medium">
                                {hideOutOfStock && outOfStockCount > 0
                                    ? `No hay productos con existencia en esta categoría (${outOfStockCount} agotados ocultos)`
                                    : 'Sin productos en esta categoría'}
                            </p>
                            {hideOutOfStock && outOfStockCount > 0 && onToggleHideOutOfStock && (
                                <button
                                    type="button"
                                    onClick={onToggleHideOutOfStock}
                                    className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-600 dark:text-slate-300 hover:border-brand transition-all active:scale-95"
                                >
                                    Mostrar {outOfStockCount} agotados
                                </button>
                            )}
                        </div>
                    )}
                </div>
        </div>
    );
}

export default memo(CategoryBar);
