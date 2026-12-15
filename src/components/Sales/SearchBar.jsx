import { forwardRef } from 'react';
import { Search, Mic, Package, X, Box, Tag } from 'lucide-react';
import ProductImage from '../common/ProductImage';
import { BODEGA_CATEGORIES, CATEGORY_ICONS, CATEGORY_COLORS } from '../../config/categories';
import { formatCop, getCop, getUsd } from '../../utils/calculatorUtils';
import { calculatePricing } from '../../utils/productProcessor';

const formatBs = (n) => new Intl.NumberFormat('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
const formatFormatBs = (product, effectiveRate, format) => {
    const pricing = calculatePricing(product, effectiveRate, null, format);
    return pricing.pricingError ? 'Precio Bs no configurado' : `${formatBs(pricing.unitPriceBs)} Bs`;
};

const SearchBar = forwardRef(function SearchBar({
    searchTerm,
    onSearchChange,
    onKeyDown,
    onPasteBarcode,
    searchResults,
    selectedIndex,
    setSelectedIndex,
    effectiveRate,
    addToCart,
    isRecording,
    isProcessingAudio,
    startRecording,
    stopRecording,
    // Popups
    hierarchyPending,
    setHierarchyPending,
    weightPending,
    setWeightPending,
    // COP
    copEnabled,
    copPrimary,
    tasaCop,
}, ref) {
    return (
        <div className="relative">
            <Search size={20} className="absolute left-3 sm:left-4 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
                ref={ref}
                type="text"
                value={searchTerm}
                onChange={e => onSearchChange(e.target.value)}
                onKeyDown={onKeyDown}
                onPaste={(e) => {
                    const pastedData = e.clipboardData.getData('Text').trim();
                    if (pastedData) {
                        onPasteBarcode?.(pastedData);
                    }
                }}
                placeholder="Buscar producto..."
                className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl sm:rounded-2xl py-3 pl-10 sm:pl-12 pr-14 sm:pr-20 text-slate-800 dark:text-white font-medium outline-none focus:ring-2 focus:ring-emerald-500/50 shadow-inner text-sm sm:text-base transition-all" />

            <div className="absolute right-2 sm:right-3 top-1/2 -translate-y-1/2 flex items-center pr-1 gap-0.5">
                {searchTerm && (
                    <button onClick={() => { onSearchChange(''); ref.current?.focus(); }} className="text-slate-400 hover:text-slate-600 p-1.5 transition-colors">
                        <X size={18} />
                    </button>
                )}
                <button
                    onPointerDown={(e) => { e.preventDefault(); startRecording(); }}
                    onPointerUp={(e) => { e.preventDefault(); stopRecording(); }}
                    onPointerLeave={(e) => { if (isRecording) stopRecording(); }}
                    // Prevenir el menú contextual en móvil al mantener presionado
                    onContextMenu={(e) => e.preventDefault()}
                    className={`p-1.5 rounded-full transition-all flex items-center justify-center select-none ${isRecording
                        ? 'bg-red-100 text-red-500 shadow-inner animate-pulse scale-110'
                        : isProcessingAudio
                            ? 'bg-amber-100 text-amber-500'
                            : 'text-slate-400 hover:text-emerald-500 hover:bg-emerald-50 dark:hover:bg-emerald-900/30'
                        }`}
                    title={isRecording ? "Mantén presionado y habla" : "Mantén presionado para hablar"}
                >
                    {isProcessingAudio ? (
                        <div className="w-[18px] h-[18px] border-2 border-amber-500 border-t-transparent rounded-full animate-spin" />
                    ) : (
                        <Mic size={18} className={isRecording ? 'animate-bounce' : ''} />
                    )}
                </button>
            </div>

            {/* Search Dropdown */}
            {searchResults.length > 0 && (
                <div className="absolute top-full mt-2 left-0 right-0 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl z-20 overflow-hidden">
                    {searchResults.map((p, index) => {
                        const stockVal = p.stock ?? 0;
                        const isNegativeStock = stockVal < 0;
                        const isOutOfStock = stockVal <= 0;
                        const isLowStock = stockVal > 0 && stockVal <= (p.lowStockAlert ?? 5);
                        const catInfo = BODEGA_CATEGORIES.find(c => c.id === p.category);
                        const catColor = catInfo ? CATEGORY_COLORS[catInfo.color] : null;
                        const CatIcon = catInfo ? CATEGORY_ICONS[catInfo.id] : null;
                        const isSelected = index === selectedIndex;
                        return (
                            <button
                                key={p.id}
                                onClick={() => addToCart(p)}
                                onMouseEnter={() => setSelectedIndex(index)}
                                className={`w-full flex items-center gap-3 px-3 py-2.5 border-b border-slate-50 dark:border-slate-800/50 last:border-0 transition-all active:scale-[0.98]
                                    ${isSelected
                                        ? 'bg-emerald-50 dark:bg-emerald-900/20 border-l-4 border-l-emerald-500'
                                        : 'bg-transparent border-l-4 border-l-transparent hover:bg-slate-50 dark:hover:bg-slate-800/50'
                                    }
                                    ${isOutOfStock ? 'opacity-50' : ''}`}
                            >
                                <div className="w-10 h-10 rounded-lg bg-slate-50 dark:bg-slate-800 flex items-center justify-center shrink-0 overflow-hidden">
                                    <ProductImage
                                        src={p.image}
                                        alt={p.name}
                                        className="w-full h-full object-contain"
                                        fallback={CatIcon
                                            ? <CatIcon size={20} className="text-slate-400" />
                                            : <Package size={16} className="text-slate-400" />}
                                    />
                                </div>
                                <div className="flex-1 min-w-0 text-left">
                                    <p className={`text-sm font-bold truncate leading-tight ${isSelected ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-800 dark:text-slate-100'}`}>
                                        {p.name}
                                    </p>
                                    <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                                        {catInfo && catInfo.id !== 'otros' && catInfo.id !== 'todos' && catColor && (
                                            <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${catColor}`}>
                                                {catInfo.label}
                                            </span>
                                        )}
                                        <span className={`text-[10px] font-medium flex items-center gap-1
                                            ${isNegativeStock ? 'text-rose-600 dark:text-rose-400 font-bold' : isOutOfStock ? 'text-red-500' : isLowStock ? 'text-amber-500' : 'text-slate-400'}`}>
                                            {isLowStock && <span className="w-1.5 h-1.5 rounded-full bg-amber-400 inline-block" />}
                                            {isNegativeStock ? `Déficit (${stockVal})` : isOutOfStock ? 'Sin stock' : `Stock: ${stockVal}`}
                                        </span>
                                    </div>
                                    {(p.barcode || (p.sellByBox && p.boxBarcode) || (p.sellByHalfBox && p.halfBoxBarcode)) && (
                                        <div className="flex gap-2 text-[9px] text-slate-400 dark:text-slate-500 font-bold mt-1 select-all">
                                            {p.barcode && <span>U: {p.barcode}</span>}
                                            {p.sellByBox && p.boxBarcode && <span>Cj: {p.boxBarcode}</span>}
                                            {p.sellByHalfBox && p.halfBoxBarcode && <span>½ Cj: {p.halfBoxBarcode}</span>}
                                        </div>
                                    )}
                                </div>
                                <div className="text-right shrink-0">
                                    {(() => {
                                        const unitPricing = calculatePricing(p, effectiveRate, null, 'unit');
                                        const isBsFijo = unitPricing.mode === 'bs_fijo';
                                        const displayUsd = isBsFijo ? unitPricing.unitPriceUsd : getUsd(p, tasaCop);
                                        if (copEnabled && copPrimary && tasaCop > 0) {
                                            return (
                                                <>
                                                    <p className="text-sm font-black text-amber-600 dark:text-amber-400">
                                                        {formatCop(getCop(p, tasaCop))} COP
                                                    </p>
                                                    <p className="text-[10px] font-medium text-slate-400">
                                                        ${displayUsd.toFixed(2)}
                                                    </p>
                                                </>
                                            );
                                        }
                                        return (
                                            <>
                                                <div className="flex items-center justify-end gap-1">
                                                    {isBsFijo && (
                                                        <span className="text-[8px] font-black uppercase px-1 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300">
                                                            Bs Fijo
                                                        </span>
                                                    )}
                                                    <p className="text-sm font-black text-emerald-600 dark:text-emerald-400">
                                                        ${displayUsd.toFixed(2)}
                                                    </p>
                                                </div>
                                                <p className="text-[10px] font-medium text-slate-400">
                                                    {copEnabled && tasaCop > 0
                                                        ? `${formatCop(getCop(p, tasaCop))} COP`
                                                        : `${formatBs(unitPricing.unitPriceBs)} Bs`}
                                                </p>
                                            </>
                                        );
                                    })()}
                                </div>
                            </button>
                        );
                    })}
                    <div className="bg-slate-50 dark:bg-slate-950 p-2 text-center border-t border-slate-100 dark:border-slate-800">
                        <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest flex items-center justify-center gap-2">
                            Navega con flechas <span className="px-1 bg-slate-200 dark:bg-slate-800 rounded">↓</span><span className="px-1 bg-slate-200 dark:bg-slate-800 rounded">↑</span> y presiona <span className="px-1 bg-slate-200 dark:bg-slate-800 rounded">ENTER ↵</span>
                        </span>
                    </div>
                </div>
            )}

            {/* ─── MODAL CENTRADO JERARQUÍA: Formatos de Venta ─── */}
            {hierarchyPending && (() => {
                const unitPricing = calculatePricing(hierarchyPending, effectiveRate, null, 'unit');
                const boxPricing = hierarchyPending.sellByBox
                    ? calculatePricing(hierarchyPending, effectiveRate, null, 'box')
                    : null;
                const halfBoxPricing = hierarchyPending.sellByHalfBox
                    ? calculatePricing(hierarchyPending, effectiveRate, null, 'halfBox')
                    : null;
                const parsedBoxUnits = parseInt(hierarchyPending.boxUnits, 10) || 0;
                const parsedHalfUnits = parseInt(hierarchyPending.halfBoxUnits, 10) || 0;
                const boxUnitsWarning = hierarchyPending.sellByBox && parsedBoxUnits <= 1;
                const halfUnitsWarning = hierarchyPending.sellByHalfBox && parsedHalfUnits <= 1;

                return (
                    <div
                        className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 animate-in fade-in duration-150"
                        onClick={() => setHierarchyPending(null)}
                    >
                        <div
                            className="w-full max-w-lg bg-white dark:bg-slate-900 border-2 border-surface-300 dark:border-surface-800 rounded-3xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150"
                            onClick={e => e.stopPropagation()}
                        >
                            <div className="px-5 py-4 bg-brand-light dark:bg-surface-800/30 border-b border-surface-200 dark:border-surface-800 flex items-center justify-between gap-3">
                                <div className="min-w-0">
                                    <p className="text-xs font-black text-brand-dark dark:text-brand uppercase tracking-wider">Selecciona Formato de Venta</p>
                                    <p className="text-sm text-slate-700 dark:text-slate-200 font-bold mt-0.5 truncate">{hierarchyPending.name}</p>
                                </div>
                                <button
                                    type="button"
                                    aria-label="Cerrar selector de formato"
                                    onClick={() => setHierarchyPending(null)}
                                    className="w-10 h-10 rounded-full bg-white/80 dark:bg-slate-800 text-slate-500 hover:text-red-500 flex items-center justify-center transition-colors active:scale-95 shrink-0"
                                >
                                    <X size={18} />
                                </button>
                            </div>

                            {(boxUnitsWarning || halfUnitsWarning) && (
                                <div className="mx-4 mt-3 px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-[11px] font-bold text-amber-800 dark:text-amber-300">
                                    Este producto tiene configurada 1 unidad por caja/½ caja en Inventario. Edítalo en Inventario para que descuente las unidades reales (ej. 36 / 18).
                                </div>
                            )}

                            <div className={`grid gap-3 p-4 ${
                                (hierarchyPending.sellByBox && hierarchyPending.sellByHalfBox) ? 'grid-cols-3' : (hierarchyPending.sellByBox || hierarchyPending.sellByHalfBox) ? 'grid-cols-2' : 'grid-cols-1'
                            }`}>
                                {/* 1. Unidad */}
                                <button
                                    type="button"
                                    onClick={() => addToCart(hierarchyPending, null, 'unit')}
                                    className="min-h-[124px] flex flex-col items-center justify-between gap-2 p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/20 border-2 border-emerald-250 dark:border-emerald-900/60 hover:border-emerald-500 hover:bg-emerald-100 dark:hover:bg-emerald-950/40 transition-all active:scale-95 text-center"
                                >
                                    <Tag size={22} className="text-emerald-600 dark:text-emerald-400" />
                                    <span className="text-xs font-black text-emerald-700 dark:text-emerald-300 uppercase">Unidad</span>
                                    <div className="flex flex-col">
                                        <span className="text-sm font-black text-emerald-600 dark:text-emerald-400">
                                            ${unitPricing.unitPriceUsd.toFixed(2)}
                                        </span>
                                        <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                                            {formatFormatBs(hierarchyPending, effectiveRate, 'unit')}
                                        </span>
                                    </div>
                                </button>

                                {/* 2. Caja */}
                                {hierarchyPending.sellByBox && boxPricing && (
                                    <button
                                        type="button"
                                        onClick={() => addToCart(hierarchyPending, null, 'box')}
                                        disabled={Boolean(boxPricing.pricingError)}
                                        aria-disabled={Boolean(boxPricing.pricingError)}
                                        className="min-h-[124px] flex flex-col items-center justify-between gap-2 p-4 rounded-2xl bg-[#193275]/5 dark:bg-[#193275]/20 border-2 border-[#193275]/20 hover:border-[#193275] hover:bg-[#193275]/10 disabled:opacity-45 disabled:cursor-not-allowed transition-all active:scale-95 text-center"
                                    >
                                        <Package size={22} className="text-[#193275] dark:text-brand" />
                                        <span className="text-xs font-black text-[#193275] dark:text-brand uppercase">
                                            Caja ({parsedBoxUnits || 1} uds)
                                        </span>
                                        <div className="flex flex-col">
                                            <span className="text-sm font-black text-[#193275] dark:text-brand">
                                                ${boxPricing.unitPriceUsd.toFixed(2)}
                                            </span>
                                            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                                                {formatFormatBs(hierarchyPending, effectiveRate, 'box')}
                                            </span>
                                        </div>
                                    </button>
                                )}

                                {/* 3. Media Caja */}
                                {hierarchyPending.sellByHalfBox && halfBoxPricing && (
                                    <button
                                        type="button"
                                        onClick={() => addToCart(hierarchyPending, null, 'halfBox')}
                                        disabled={Boolean(halfBoxPricing.pricingError)}
                                        aria-disabled={Boolean(halfBoxPricing.pricingError)}
                                        className="min-h-[124px] flex flex-col items-center justify-between gap-2 p-4 rounded-2xl bg-purple-50 dark:bg-purple-950/20 border-2 border-purple-250 dark:border-purple-900/60 hover:border-purple-500 hover:bg-purple-100 dark:hover:bg-purple-950/40 disabled:opacity-45 disabled:cursor-not-allowed transition-all active:scale-95 text-center"
                                    >
                                        <Package size={22} className="text-purple-600 dark:text-purple-400" />
                                        <span className="text-xs font-black text-purple-700 dark:text-purple-300 uppercase">
                                            ½ Caja ({parsedHalfUnits || 1} uds)
                                        </span>
                                        <div className="flex flex-col">
                                            <span className="text-sm font-black text-purple-600 dark:text-purple-400">
                                                ${halfBoxPricing.unitPriceUsd.toFixed(2)}
                                            </span>
                                            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                                                {formatFormatBs(hierarchyPending, effectiveRate, 'halfBox')}
                                            </span>
                                        </div>
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* ─── MODAL CENTRADO PESAJE: Kg / Litro ─── */}
            {weightPending && (
                <div
                    className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 animate-in fade-in duration-150"
                    onClick={() => setWeightPending(null)}
                >
                    <div
                        className="w-full max-w-md bg-white dark:bg-slate-900 border-2 border-amber-200 dark:border-amber-800 rounded-3xl shadow-2xl shadow-amber-500/10 overflow-hidden animate-in zoom-in-95 duration-150"
                        onClick={e => e.stopPropagation()}
                    >
                        <div className="px-5 py-4 bg-amber-50 dark:bg-amber-900/20 border-b border-amber-100 dark:border-amber-800 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                                <p className="text-xs font-black text-amber-700 dark:text-amber-300 uppercase tracking-wider">
                                    ¿Cuántos {weightPending.unit === 'kg' ? 'kilos' : 'litros'}?
                                </p>
                                <p className="text-sm text-amber-700/80 dark:text-amber-300/80 font-bold mt-0.5 truncate">{weightPending.name} · ${(weightPending.priceUsd ?? weightPending.priceUsdt ?? 0).toFixed(2)}/{weightPending.unit === 'kg' ? 'kg' : 'lt'}</p>
                            </div>
                            <button
                                type="button"
                                aria-label="Cerrar pesaje"
                                onClick={() => setWeightPending(null)}
                                className="w-10 h-10 rounded-full bg-white/80 dark:bg-slate-800 text-amber-500 hover:text-amber-700 flex items-center justify-center transition-colors shrink-0"
                            >
                                <X size={18} />
                            </button>
                        </div>
                        <div className="p-4 space-y-3">
                            {/* Botones rápidos */}
                            <div className="grid grid-cols-4 gap-2">
                                {[0.25, 0.5, 1, 2].map(q => (
                                    <button type="button" key={q} onClick={() => { addToCart(weightPending, q); setWeightPending(null); }}
                                        className="min-h-[48px] py-3 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-sm font-black text-amber-700 dark:text-amber-300 hover:bg-amber-100 active:scale-95 transition-all">
                                        {q} {weightPending.unit === 'kg' ? 'kg' : 'lt'}
                                    </button>
                                ))}
                            </div>
                            {/* Input manual */}
                            <div className="flex gap-2 items-center">
                                <div className="flex-1 flex items-center bg-amber-50 dark:bg-slate-800 border border-amber-200 dark:border-amber-700 rounded-xl overflow-hidden focus-within:ring-2 focus-within:ring-amber-500/50 transition-all">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const input = document.getElementById('weight-input');
                                            if (input) {
                                                const currentVal = parseFloat(input.value) || 0;
                                                const step = 0.1;
                                                input.value = Math.max(0.01, parseFloat((currentVal - step).toFixed(3))).toString();
                                            }
                                        }}
                                        className="min-w-[44px] min-h-[48px] px-4 py-3 text-amber-600 hover:bg-amber-100/30 active:bg-amber-200/30 transition-colors font-black text-base select-none"
                                    >
                                        -
                                    </button>
                                    <input
                                        type="number"
                                        step="0.01"
                                        min="0.01"
                                        placeholder="0.00"
                                        id="weight-input"
                                        defaultValue="1.00"
                                        className="flex-1 bg-transparent text-center py-3 font-bold text-slate-700 dark:text-white outline-none text-sm [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                                        onKeyDown={(e) => {
                                            if (e.key === 'Enter') {
                                                const val = parseFloat(e.target.value);
                                                if (val > 0) { addToCart(weightPending, val); setWeightPending(null); }
                                            }
                                        }}
                                    />
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const input = document.getElementById('weight-input');
                                            if (input) {
                                                const currentVal = parseFloat(input.value) || 0;
                                                const step = 0.1;
                                                input.value = parseFloat((currentVal + step).toFixed(3)).toString();
                                            }
                                        }}
                                        className="min-w-[44px] min-h-[48px] px-4 py-3 text-amber-600 hover:bg-amber-100/30 active:bg-amber-200/30 transition-colors font-black text-base select-none"
                                    >
                                        +
                                    </button>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => {
                                        const input = document.getElementById('weight-input');
                                        const val = parseFloat(input?.value);
                                        if (val > 0) { addToCart(weightPending, val); setWeightPending(null); }
                                    }}
                                    className="min-h-[48px] px-5 py-3 bg-amber-500 hover:bg-amber-600 text-white rounded-xl font-black text-sm active:scale-95 transition-all shrink-0"
                                >
                                    Agregar
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
});

export default SearchBar;
