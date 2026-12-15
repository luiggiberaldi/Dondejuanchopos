import React from 'react';
import { Tag, Banknote, AlertTriangle, Box, Minus, Plus, Pencil, Trash2, Package, Layers, Clock, Printer, FileText, Gift, ChevronDown, Landmark, Zap, Sparkles } from 'lucide-react';
import ProductImage from '../common/ProductImage';
import { CATEGORY_COLORS, getCategoryIcon, UNITS } from '../../config/categories';
import { formatUsd, formatBs, formatCop, smartCashRounding, getCop, getUsd, getProductEffectiveRate } from '../../utils/calculatorUtils';
import { calculateComboStock, calculatePricing } from '../../utils/productProcessor';
import { showToast } from '../Toast';

const ProductCard = React.memo(function ProductCard({
    product: p,
    effectiveRate,
    bcvRate,
    streetRate,
    categories = [],
    onAdjustStock,
    copEnabled,
    copPrimary,
    tasaCop,
    daysRemaining,
    isSelected,
    onToggleSelect,
    onPrint,
    readOnly = false,
    allProducts = [],
    onEdit,
    onDelete,
    onChangeCategory
}) {
    const dropdownRef = React.useRef(null);
    const [isDropdownOpen, setIsDropdownOpen] = React.useState(false);

    React.useEffect(() => {
        function handleClickOutside(event) {
            if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
                setIsDropdownOpen(false);
            }
        }
        if (isDropdownOpen) {
            document.addEventListener('mousedown', handleClickOutside);
        }
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [isDropdownOpen]);

    const activeRate = getProductEffectiveRate(p, effectiveRate, bcvRate);
    const effectiveUsd = getUsd(p, tasaCop);
    const { unitPriceBs: valBs } = calculatePricing(p, effectiveRate, bcvRate);
    const valCop = getCop(p, tasaCop);
    const stock = p.stock ?? 0;
    const isNegativeStock = !p.isCombo && stock < 0;
    const isOutOfStock = !p.isCombo && stock === 0;
    const isLowStock = !p.isCombo && stock > 0 && stock <= (p.lowStockAlert ?? 5);
    const margin = p.costBs > 0 ? ((valBs - p.costBs) / p.costBs * 100) : null;
    const catInfo = categories.find(c => c.id === p.category);
    const unitInfo = UNITS.find(u => u.id === p.unit);
    const efectivoPrecio = streetRate > 0 ? `$${smartCashRounding(valBs / streetRate)}` : null;

    const copyTicketDebugLog = (e) => {
        e.stopPropagation();
        const paperWidth = localStorage.getItem('printer_paper_width') || '58';
        const mode = localStorage.getItem('label_currency_mode') || 'mixto';
        const isMixto = mode === 'mixto';

        let suffix, LABEL_W, labelH, marginX, marginY, centerX;
        let defNameX, defNameY, defPriceX, defPriceY, defSecPriceX, defSecPriceY, defFooterX, defFooterY;
        let defFontName, defFontPrice, defFontSecPrice, defFontFooter;

        const hasSecondaryPrice = copEnabled && tasaCop > 0;

        if (paperWidth === '80') {
            suffix = isMixto ? '_80_mixto' : '_80_unico';
            LABEL_W = 80;
            labelH = isMixto ? 80 : (hasSecondaryPrice ? 68 : 60);
            marginX = 6;
            marginY = 4.5;
            centerX = 40.0;

            defNameX = '0';
            defNameY = '0';
            defPriceX = '0';
            defPriceY = isMixto ? '-6' : '-2';
            defSecPriceX = '0';
            defSecPriceY = isMixto ? '-3' : '2';
            defFooterX = '0';
            defFooterY = '0';

            defFontName = '4';
            defFontPrice = '14';
            defFontSecPrice = isMixto ? '12' : '0';
            defFontFooter = '3';
        } else {
            suffix = isMixto ? '_mixto' : '_unico';
            LABEL_W = 58;
            labelH = isMixto ? 60 : (hasSecondaryPrice ? 50 : 44);
            marginX = 4.5;
            marginY = 3.5;
            centerX = isMixto ? (LABEL_W / 2 - 3) : (LABEL_W / 2 + 0.5);

            defNameX = isMixto ? '-1.5' : '1';
            defNameY = isMixto ? '2' : '0';
            defPriceX = isMixto ? '-1.5' : '1';
            defPriceY = isMixto ? '-7.5' : '-3';
            defSecPriceX = isMixto ? '-1.5' : '1';
            defSecPriceY = isMixto ? '-3' : '2';
            defFooterX = isMixto ? '-1.5' : '1';
            defFooterY = isMixto ? '-1' : '1';

            defFontName = isMixto ? '5' : '5';
            defFontPrice = isMixto ? '10' : '10';
            defFontSecPrice = isMixto ? '12.5' : '0';
            defFontFooter = isMixto ? '4' : '4';
        }

        const nameX = parseFloat(localStorage.getItem(`label_offset_name_x${suffix}`) || defNameX);
        const nameY = parseFloat(localStorage.getItem(`label_offset_name_y${suffix}`) || defNameY);
        const priceX = parseFloat(localStorage.getItem(`label_offset_price_x${suffix}`) || defPriceX);
        const priceYOffset = parseFloat(localStorage.getItem(`label_offset_price_y${suffix}`) || defPriceY);
        const secPriceX = parseFloat(localStorage.getItem(`label_offset_sec_price_x${suffix}`) || defSecPriceX);
        const secPriceYOffset = parseFloat(localStorage.getItem(`label_offset_sec_price_y${suffix}`) || defSecPriceY);
        const footerX = parseFloat(localStorage.getItem(`label_offset_footer_x${suffix}`) || defFooterX);
        const footerYOffset = parseFloat(localStorage.getItem(`label_offset_footer_y${suffix}`) || defFooterY);

        const fontName = parseFloat(localStorage.getItem(`label_offset_font_name${suffix}`) || defFontName);
        const fontPrice = parseFloat(localStorage.getItem(`label_offset_font_price${suffix}`) || defFontPrice);
        const fontSecPrice = parseFloat(localStorage.getItem(`label_offset_font_sec_price${suffix}`) || defFontSecPrice);
        const fontFooter = parseFloat(localStorage.getItem(`label_offset_font_footer${suffix}`) || defFontFooter);

        // --- CÁLCULO FÍSICO DE COORDENADAS REALES ---
        const maxHalfWidth = Math.min(centerX, LABEL_W - centerX);
        const printableWidth = (maxHalfWidth - marginX) * 2;

        // 1. TÍTULO
        const titleStartY = marginY + 2.5;
        const finalTitleY = titleStartY + nameY;
        let baseTitleFontSize = paperWidth === '80' ? (isMixto ? 14 : 17) : ((mode === 'bs' || mode === 'usd') ? 11.5 : 10);
        let calcTitleFontSize = baseTitleFontSize + fontName;
        if (calcTitleFontSize < 5) calcTitleFontSize = 5;
        // Altura del bloque de título
        const isLongName = p.name.length > (paperWidth === '80' ? 24 : 18);
        const linesCount = isLongName ? 2 : 1;
        const titleHeight = linesCount * (calcTitleFontSize * 0.3527 * 1.25);
        const titleEndY = titleStartY + titleHeight;

        // 2. FOOTER
        const footerY = labelH - marginY - 2;
        const finalFooterY = footerY + footerYOffset;
        const footerStartY = hasSecondaryPrice ? footerY - 5.5 : footerY - 1.5;

        // 3. PRECIOS
        const freeSpace = footerStartY - titleEndY;
        let basePriceFontSize = paperWidth === '80' ? (isMixto ? 32 : 42) : ((mode === 'bs' || mode === 'usd') ? 28 : 24);
        let finalPriceFontSize = basePriceFontSize + fontPrice;
        if (finalPriceFontSize < 5) finalPriceFontSize = 5;

        let baseSecPriceFontSize = paperWidth === '80' ? (isMixto ? 18 : 11) : 11;
        let finalSecondaryFontSize = baseSecPriceFontSize + fontSecPrice;
        if (finalSecondaryFontSize < 5) finalSecondaryFontSize = 5;

        let priceHeight = finalPriceFontSize * 0.3527 * 0.75;
        let secondaryHeight = finalSecondaryFontSize * 0.3527 * 0.75;
        const showSecondary = isMixto;
        let priceBlockHeight = showSecondary ? (priceHeight + secondaryHeight + 3.5) : priceHeight;

        // Proporcional
        const maxAllowedBlockHeight = freeSpace * 0.82;
        if (priceBlockHeight > maxAllowedBlockHeight && maxAllowedBlockHeight > 4) {
            const scaleFactor = maxAllowedBlockHeight / priceBlockHeight;
            finalPriceFontSize = Math.max(5, finalPriceFontSize * scaleFactor);
            finalSecondaryFontSize = Math.max(5, finalSecondaryFontSize * scaleFactor);
            priceHeight = finalPriceFontSize * 0.3527 * 0.75;
            secondaryHeight = finalSecondaryFontSize * 0.3527 * 0.75;
            priceBlockHeight = showSecondary ? (priceHeight + secondaryHeight + 3.5) : priceHeight;
        }

        const calculatedPriceY = titleEndY + ((freeSpace - priceBlockHeight) / 2) + priceHeight;
        const finalPriceY = calculatedPriceY + priceYOffset;

        const calculatedSecPriceY = calculatedPriceY + secondaryHeight + 3.5;
        const finalSecPriceY = calculatedSecPriceY + secPriceYOffset;

        const baseFooterFontSize = paperWidth === '80' ? 8.5 : 6.5;

        // Formatear texto del log con coordenadas reales en mm
        const logString = `=== COORDENADAS FÍSICAS DE ETIQUETA REAL (jsPDF) ===
Producto: ${p.name.toUpperCase()}
Modo Moneda: ${mode.toUpperCase()}
Dimensiones de Hoja: ${LABEL_W}mm ancho x ${labelH}mm alto
Tasa BCV: ${effectiveRate} Bs | Tasa COP: ${tasaCop || 'N/A'}
Margen Horizontal Central (Compensado): X = ${centerX.toFixed(2)} mm

--- ELEMENTOS Y COORDENADAS FÍSICAS EN PAPEL ---
[TÍTULO DEL PRODUCTO]
  * X Central (Base): ${centerX.toFixed(2)} mm  |  Con Desplazamiento X: ${(centerX + nameX).toFixed(2)} mm
  * Y Baseline (Base): ${titleStartY.toFixed(2)} mm  |  Con Calibración Y: ${finalTitleY.toFixed(2)} mm
  * Tamaño Fuente: ${calcTitleFontSize.toFixed(1)} pt  |  Líneas Estimadas: ${linesCount}

[PRECIO PRINCIPAL]
  * X Central (Base): ${centerX.toFixed(2)} mm  |  Con Desplazamiento X: ${(centerX + priceX).toFixed(2)} mm
  * Y Baseline (Base): ${calculatedPriceY.toFixed(2)} mm  |  Con Calibración Y: ${finalPriceY.toFixed(2)} mm
  * Tamaño Fuente: ${finalPriceFontSize.toFixed(1)} pt

${showSecondary ? `[PRECIO SECUNDARIO]
  * X Central (Base): ${centerX.toFixed(2)} mm  |  Con Desplazamiento X: ${(centerX + secPriceX).toFixed(2)} mm
  * Y Baseline (Base): ${calculatedSecPriceY.toFixed(2)} mm  |  Con Calibración Y: ${finalSecPriceY.toFixed(2)} mm
  * Tamaño Fuente: ${finalSecondaryFontSize.toFixed(1)} pt` : '[PRECIO SECUNDARIO]: Inactivo en este modo'}

[PIE DE PÁGINA (BARCODE/FECHA)]
  * X Central (Base): ${centerX.toFixed(2)} mm  |  Con Desplazamiento X: ${(centerX + footerX).toFixed(2)} mm
  * Y Baseline (Base): ${footerY.toFixed(2)} mm  |  Con Calibración Y: ${finalFooterY.toFixed(2)} mm
  * Tamaño Fuente: ${(baseFooterFontSize + fontFooter).toFixed(1)} pt`;

        navigator.clipboard.writeText(logString).then(() => {
            showToast('¡Coordenadas reales copiadas al portapapeles!', 'success');
        }).catch((err) => {
            console.error('Error al copiar log:', err);
            showToast('Error al copiar coordenadas reales', 'error');
        });
    };

    return (
        <div className={`bg-white dark:bg-slate-900 rounded-2xl shadow-sm border flex flex-col overflow-hidden group ${
            isNegativeStock
                ? 'border-rose-400 dark:border-rose-700 bg-rose-500/5'
                : isOutOfStock
                    ? 'border-slate-200 dark:border-slate-800'
                    : isLowStock
                        ? 'border-amber-300 dark:border-amber-700'
                        : 'border-slate-100 dark:border-slate-800'
        } ${isSelected ? 'ring-2 ring-brand border-brand shadow-brand/20 bg-brand/5 dark:bg-brand/10' : ''}`}>
            {/* Image */}
            <div className="w-full h-24 lg:h-20 bg-white dark:bg-slate-900 relative shrink-0">
                {/* Select Checkbox */}
                <div className="absolute top-1 left-1 z-10 w-6 h-6 flex items-center justify-center bg-white/80 dark:bg-slate-900/80 rounded backdrop-blur-sm">
                    <input type="checkbox" checked={isSelected} onChange={onToggleSelect} className="w-4 h-4 rounded border-slate-300 text-brand focus:ring-brand cursor-pointer shadow-sm" />
                </div>
                <ProductImage
                    src={p.image}
                    alt={p.name}
                    className="w-full h-full object-contain p-1"
                    fallback={(
                        <div className="w-full h-full flex items-center justify-center text-slate-300 dark:text-slate-600">
                            <Tag size={24} />
                        </div>
                    )}
                />
                {/* Category badge / selector */}
                {p.isCombo ? (
                    <div className={`absolute top-1 left-8 text-[9px] font-black px-1.5 py-0.5 rounded flex items-center gap-0.5 shadow-xs ${
                        p.isModular || (p.modularGroups && p.modularGroups.length > 0)
                            ? 'bg-purple-100 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800'
                            : 'bg-cyan-100 dark:bg-cyan-950/40 text-cyan-700 dark:text-cyan-300 border border-cyan-200 dark:border-cyan-800'
                    }`} title={p.isModular ? 'Combo con Opciones (Personalizable por el cliente)' : 'Combo Fijo (Productos fijos)'}>
                        {p.isModular ? <Sparkles size={9} /> : <Gift size={9} />}
                        <span>{p.isModular ? 'Con Opciones' : 'Combo Fijo'}</span>
                    </div>
                ) : (
                    readOnly ? (
                        catInfo && catInfo.id !== 'otros' && (
                            <div className={`absolute top-1 left-8 text-[9px] font-bold px-1.5 py-0.5 rounded flex items-center gap-0.5 ${CATEGORY_COLORS[catInfo.color] || ''}`}>
                                 {(() => { const CatIcon = getCategoryIcon(catInfo.id, catInfo.label); return CatIcon ? <CatIcon size={9} /> : catInfo.icon; })()} {catInfo.label}
                            </div>
                        )
                    ) : (
                        <div ref={dropdownRef} className="absolute top-1 left-8 z-20">
                            <button
                                type="button"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setIsDropdownOpen(prev => !prev);
                                }}
                                className={`text-[10px] font-black pl-2 pr-1.5 py-0.5 rounded-lg border-0 flex items-center gap-1 shadow-sm hover:scale-[1.02] active:scale-95 transition-all cursor-pointer ${
                                    catInfo && catInfo.id !== 'otros'
                                        ? CATEGORY_COLORS[catInfo.color] || 'bg-slate-100 dark:bg-slate-800 text-slate-650'
                                        : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                                }`}
                            >
                                {catInfo && catInfo.id !== 'otros' ? (
                                    <>
                                        {(() => { const CatIcon = getCategoryIcon(catInfo.id, catInfo.label); return CatIcon ? <CatIcon size={9} /> : catInfo.icon; })()}
                                        <span>{catInfo.label}</span>
                                    </>
                                ) : (
                                    <>
                                        <Package size={9} />
                                        <span>Otros</span>
                                    </>
                                )}
                                <ChevronDown size={8} strokeWidth={3} className={`transition-transform duration-200 ${isDropdownOpen ? 'rotate-180' : ''}`} />
                            </button>

                            {isDropdownOpen && (
                                <div className="absolute top-6 left-0 mt-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-lg py-1 min-w-[160px] max-h-56 overflow-y-auto z-30 divide-y divide-slate-50 dark:divide-slate-800/50 scrollbar-hide">
                                    {categories.filter(cat => cat.id !== 'todos' && cat.id !== 'all').map(cat => {
                                        const isSelectedCat = cat.id === (p.category || 'otros');
                                        const CatIcon = getCategoryIcon(cat.id, cat.label);
                                        return (
                                            <button
                                                key={cat.id}
                                                type="button"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    setIsDropdownOpen(false);
                                                    onChangeCategory && onChangeCategory(p.id, cat.id);
                                                }}
                                                className={`w-full text-left px-3 py-1.5 flex items-center gap-2 text-xs font-semibold transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/60 ${
                                                    isSelectedCat 
                                                        ? 'text-brand dark:text-brand bg-brand/5 dark:bg-brand/10' 
                                                        : 'text-slate-600 dark:text-slate-350'
                                                }`}
                                            >
                                                <span className={`p-1 rounded-md ${CATEGORY_COLORS[cat.color] || 'bg-slate-100 text-slate-500'}`}>
                                                    {CatIcon ? <CatIcon size={11} /> : <Tag size={11} />}
                                                </span>
                                                <span className="truncate">{cat.label}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    )
                )}
                {/* Stock status badge */}
                {isNegativeStock && (
                    <div className="absolute top-1 right-1 bg-rose-600 text-white text-[9px] font-black px-1.5 py-0.5 rounded shadow-xs flex items-center gap-0.5 animate-pulse" title={`Déficit: ${stock} unidades`}>
                        <AlertTriangle size={9} /> Negativo
                    </div>
                )}
                {isOutOfStock && (
                    <div className="absolute top-1 right-1 bg-rose-100 dark:bg-rose-950/80 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 text-[9px] font-black px-1.5 py-0.5 rounded flex items-center gap-0.5">
                        Agotado
                    </div>
                )}
                {isLowStock && (
                    <div className="absolute top-1 right-1 bg-amber-500/90 backdrop-blur-sm text-white text-[9px] font-black px-1.5 py-0.5 rounded flex items-center gap-0.5">
                        <AlertTriangle size={9} /> Bajo
                    </div>
                )}
            </div>
            {/* Info */}
            <div className="p-3 lg:p-2.5 flex flex-col flex-1">
                <h3 className="font-bold text-slate-700 dark:text-slate-200 text-[13px] lg:text-[12px] leading-tight line-clamp-2 mb-2 flex items-center gap-1.5 flex-wrap">
                    {p.forceBcv && (
                        <span className="shrink-0 inline-flex items-center gap-0.5 text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-600 dark:bg-blue-400/10 dark:text-blue-450 border border-blue-200/50 dark:border-blue-900/40">
                            <Landmark size={9} /> BCV
                        </span>
                    )}
                    <span>{p.name}</span>
                </h3>

                {/* Precios de la Unidad */}
                <div className="space-y-1 mb-2.5">
                    <div className="flex items-center justify-between gap-1 flex-wrap">
                        <p className="text-base font-black text-emerald-600 dark:text-emerald-400 leading-none">
                            ${formatUsd(p.priceUsd)} <span className="text-[9px] font-bold text-slate-400">USD</span>
                        </p>

                        {p.priceBsUsdRef && !p.forceBcv && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-black text-purple-700 dark:text-purple-300 bg-purple-100 dark:bg-purple-950/80 px-2 py-0.5 rounded-md border border-purple-300 dark:border-purple-800 shadow-xs">
                                <Zap size={11} className="fill-purple-600 text-purple-600 dark:fill-purple-400 dark:text-purple-400" />
                                Ref. ${Number(p.priceBsUsdRef).toFixed(2)}
                            </span>
                        )}
                    </div>

                    <p className="text-[11px] font-extrabold text-slate-500 dark:text-slate-450 leading-none flex items-center gap-1 flex-wrap">
                        <span>
                            {(() => {
                                const { unitPriceBs } = calculatePricing(p, effectiveRate, bcvRate);
                                return formatBs(unitPriceBs);
                            })()} Bs
                        </span>
                        {p.priceBsManual && !p.forceBcv && (
                            <span className="text-[7px] bg-[#193275]/10 dark:bg-brand/10 text-[#193275] dark:text-brand px-1.5 py-0.5 rounded font-black">MANUAL</span>
                        )}
                        {p.priceBsUsdRef && !p.forceBcv && (
                            <span className="text-[8.5px] font-bold text-purple-600 dark:text-purple-400">
                                (al cobro en Bs)
                            </span>
                        )}
                    </p>
                </div>

                {/* Formatos Disponibles (Caja / ½ Caja) */}
                {(p.sellByBox || p.sellByHalfBox) && (() => {
                    const rawBox = parseInt(p.boxUnits, 10);
                    const rawHalf = parseInt(p.halfBoxUnits, 10);
                    const displayBoxUnits = (!isNaN(rawBox) && rawBox > 1)
                        ? rawBox
                        : (!isNaN(rawHalf) && rawHalf > 1)
                            ? rawHalf * 2
                            : 36;
                    const displayHalfBoxUnits = (!isNaN(rawHalf) && rawHalf > 1)
                        ? rawHalf
                        : Math.max(1, Math.floor(displayBoxUnits / 2));

                    return (
                        <div className="space-y-1.5 mb-3 border-t border-slate-100/50 dark:border-slate-800/40 pt-2">
                            {p.sellByBox && (
                                <div className="flex items-center justify-between text-[10px] font-bold text-[#193275] dark:text-brand bg-[#193275]/5 dark:bg-brand/5 px-2 py-1 rounded-lg">
                                    <span className="flex items-center gap-1"><Package size={10} /> Caja ({displayBoxUnits} Uds)</span>
                                    <span className="font-black">
                                        ${(p.boxPriceUsd ? Number(p.boxPriceUsd) : 0).toFixed(2)} | {
                                            (() => {
                                                const { unitPriceBs: boxBs } = calculatePricing(p, effectiveRate, bcvRate, 'box');
                                                return `${boxBs > 0 ? boxBs.toFixed(0) : ((p.boxPriceUsd || 0) * effectiveRate).toFixed(0)} Bs`;
                                            })()
                                        }
                                    </span>
                                </div>
                            )}
                            {p.sellByHalfBox && (
                                <div className="flex items-center justify-between text-[10px] font-bold text-purple-600 dark:text-purple-400 bg-purple-50 dark:bg-purple-950/20 px-2 py-1 rounded-lg">
                                    <span className="flex items-center gap-1"><Package size={10} /> ½ Caja ({displayHalfBoxUnits} Uds)</span>
                                    <span className="font-black">
                                        ${(p.halfBoxPriceUsd ? Number(p.halfBoxPriceUsd) : 0).toFixed(2)} | {
                                            (() => {
                                                const { unitPriceBs: halfBs } = calculatePricing(p, effectiveRate, bcvRate, 'halfBox');
                                                return `${halfBs > 0 ? halfBs.toFixed(0) : ((p.halfBoxPriceUsd || 0) * effectiveRate).toFixed(0)} Bs`;
                                            })()
                                        }
                                    </span>
                                </div>
                            )}
                        </div>
                    );
                })()}

                {/* Margen */}
                {!readOnly && margin !== null && (
                    <div className="flex justify-between items-center text-[10px] text-slate-400 mb-2">
                        <span>Margen unidad:</span>
                        <span className={`font-black px-1.5 py-0.5 rounded ${margin >= 0 ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/30' : 'bg-red-50 text-red-650'}`}>
                            {margin >= 0 ? '+' : ''}{margin.toFixed(0)}%
                        </span>
                    </div>
                )}
            </div>

                {/* Stock Control Prominente */}
                <div className="mt-auto pt-2 border-t border-slate-100 dark:border-slate-800">
                    <div className={`flex items-center justify-between bg-slate-50 dark:bg-slate-800/50 rounded-xl p-1 ${p.isCombo ? 'justify-center py-2' : ''}`}>
                        {!readOnly && !p.isCombo && (
                        <button onClick={() => onAdjustStock(p.id, -1)} className="w-10 h-10 rounded-lg bg-white dark:bg-slate-700 flex items-center justify-center text-slate-500 hover:text-red-500 shadow-sm active:scale-95 transition-all">
                            <Minus size={18} strokeWidth={2.5} />
                        </button>
                        )}
                        {p.isCombo ? (
                            (() => {
                                const comboStock = calculateComboStock(p, allProducts);
                                return (
                                    <div className="flex flex-col items-center justify-center px-2 text-center py-0.5">
                                        <span className={`text-base font-black leading-none mb-0.5 ${comboStock > 0 ? 'text-purple-600 dark:text-purple-400' : 'text-rose-500'}`}>
                                            {comboStock}
                                        </span>
                                        <span className="text-[9px] font-black text-slate-400 uppercase tracking-wider leading-none">
                                            {comboStock === 1 ? 'COMBO DISP.' : 'COMBOS DISP.'}
                                        </span>
                                    </div>
                                );
                            })()
                        ) : (() => {
                            const rawBox = parseInt(p.boxUnits, 10);
                            const rawHalf = parseInt(p.halfBoxUnits, 10);
                            const displayBoxUnits = (!isNaN(rawBox) && rawBox > 1)
                                ? rawBox
                                : (!isNaN(rawHalf) && rawHalf > 1)
                                    ? rawHalf * 2
                                    : 36;

                            return (
                                <div className="flex flex-col items-center justify-center px-2 text-center min-w-[50px]">
                                    <span className={`text-base font-black leading-none mb-0.5 tabular-nums ${
                                        isNegativeStock 
                                            ? 'text-rose-600 dark:text-rose-400 font-extrabold' 
                                            : isOutOfStock
                                                ? 'text-slate-400 dark:text-slate-500'
                                                : isLowStock 
                                                    ? 'text-amber-500' 
                                                    : 'text-slate-700 dark:text-slate-200'
                                    }`}>
                                        {stock}
                                    </span>
                                    <span className={`text-[9px] font-bold uppercase tracking-wider leading-none ${
                                        isNegativeStock ? 'text-rose-600/90 dark:text-rose-400/90 font-black' : 'text-slate-400'
                                    }`}>
                                        {isNegativeStock ? 'DÉFICIT' : (p.unit === 'kg' || p.unit === 'litro') ? unitInfo?.short : 'UND'}
                                    </span>
                                    {p.unit === 'paquete' && p.unitsPerPackage > 0 && Math.floor(stock / p.unitsPerPackage) > 0 && (
                                        <span className="text-[8px] text-slate-400 leading-none">= {Math.floor(stock / p.unitsPerPackage)} bultos</span>
                                    )}
                                    {p.sellByBox && (p.stock ?? 0) > 0 && (
                                        <span className="text-[8px] text-slate-400 dark:text-slate-500 leading-none mt-0.5 font-bold">
                                            ≈ {((p.stock ?? 0) / displayBoxUnits).toFixed(1)} cajas
                                        </span>
                                    )}
                                    {!p.sellByBox && p.sellByHalfBox && (p.stock ?? 0) > 0 && (
                                        <span className="text-[8px] text-slate-400 dark:text-slate-500 leading-none mt-0.5 font-bold">
                                            ≈ {((p.stock ?? 0) / displayBoxUnits).toFixed(1)} cajas
                                        </span>
                                    )}
                                </div>
                            );
                        })()}
                        {!readOnly && !p.isCombo && (
                        <button onClick={() => onAdjustStock(p.id, 1)} className="w-10 h-10 rounded-lg bg-white dark:bg-slate-700 flex items-center justify-center text-slate-500 hover:text-emerald-500 shadow-sm active:scale-95 transition-all">
                            <Plus size={18} strokeWidth={2.5} />
                        </button>
                        )}
                    </div>

                    {/* Days Remaining Badge */}
                    {daysRemaining !== null && daysRemaining !== undefined && (
                        <div className={`flex items-center justify-center gap-1 mt-1.5 py-1 rounded-lg text-[10px] font-bold ${
                            daysRemaining <= 3
                                ? 'bg-red-50 dark:bg-red-900/20 text-red-500'
                                : daysRemaining <= 7
                                    ? 'bg-amber-50 dark:bg-amber-900/20 text-amber-500'
                                    : 'bg-brand-light dark:bg-surface-800/20 text-brand'
                        }`}>
                            <Clock size={10} />
                            {daysRemaining <= 3
                                ? `Agotado en ~${daysRemaining}d`
                                : `~${daysRemaining} dias de stock`
                            }
                        </div>
                    )}
                </div>

            {/* Actions */}
            <div className="flex border-t border-slate-100 dark:border-slate-800 bg-slate-50/30 dark:bg-slate-800/20">

                {!readOnly && (
                    <button 
                        onClick={() => onEdit(p)} 
                        className="flex-1 py-2 flex items-center justify-center text-slate-500 dark:text-slate-400 hover:text-amber-500 hover:bg-amber-50 dark:hover:bg-amber-950/30 transition-colors border-r border-slate-100 dark:border-slate-800"
                    >
                        <Pencil size={15} />
                    </button>
                )}
                {!readOnly && (
                    <button 
                        onClick={() => onDelete(p.id)} 
                        className="flex-1 py-2 flex items-center justify-center text-slate-500 dark:text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors"
                    >
                        <Trash2 size={15} />
                    </button>
                )}
            </div>
        </div >
    );
});

export default ProductCard;
