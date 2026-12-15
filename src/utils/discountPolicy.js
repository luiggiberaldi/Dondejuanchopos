import { round2, mulR, subR, sumR, divR } from './dinero';

export const DISCOUNT_POLICY_STORAGE_KEY = 'dj_discount_policy_v1';

export const DEFAULT_DISCOUNT_POLICY = Object.freeze({
    enabledForCashier: true,
    maxPercentPerSale: 5,
    maxUsdPerSale: 1.0,
    maxUsdPerShift: 5.0,
    blockBelowCost: true,
    requireReason: true,
    notifySupervisorPush: true,
    updatedAt: null,
    updatedBy: null,
});

export const DISCOUNT_REASONS = Object.freeze([
    { id: 'redondeo', label: 'Redondeo / sencillo' },
    { id: 'cliente_frecuente', label: 'Cliente frecuente' },
    { id: 'producto_detalle', label: 'Producto con detalle' },
    { id: 'promo', label: 'Promoción del día' },
    { id: 'otro', label: 'Otro' },
]);

export function getDiscountReasonLabel(reasonId, note = '') {
    const found = DISCOUNT_REASONS.find(r => r.id === reasonId);
    if (!found) return note ? String(note).trim() : 'Sin motivo';
    if (reasonId === 'otro' && note && String(note).trim()) {
        return `Otro: ${String(note).trim()}`;
    }
    return found.label;
}

/**
 * Sanitiza un objeto de política de descuentos garantizando tipos y rangos válidos.
 */
export function normalizeDiscountPolicy(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};

    const toNonNegNumber = (val, fallback) => {
        const parsed = typeof val === 'string' ? parseFloat(val.replace(',', '.')) : Number(val);
        if (!Number.isFinite(parsed) || parsed < 0) return fallback;
        return round2(parsed);
    };

    const maxPercentRaw = toNonNegNumber(src.maxPercentPerSale, DEFAULT_DISCOUNT_POLICY.maxPercentPerSale);

    return {
        enabledForCashier: typeof src.enabledForCashier === 'boolean'
            ? src.enabledForCashier
            : DEFAULT_DISCOUNT_POLICY.enabledForCashier,
        maxPercentPerSale: Math.min(100, maxPercentRaw),
        maxUsdPerSale: toNonNegNumber(src.maxUsdPerSale, DEFAULT_DISCOUNT_POLICY.maxUsdPerSale),
        maxUsdPerShift: toNonNegNumber(src.maxUsdPerShift, DEFAULT_DISCOUNT_POLICY.maxUsdPerShift),
        blockBelowCost: typeof src.blockBelowCost === 'boolean'
            ? src.blockBelowCost
            : DEFAULT_DISCOUNT_POLICY.blockBelowCost,
        requireReason: typeof src.requireReason === 'boolean'
            ? src.requireReason
            : DEFAULT_DISCOUNT_POLICY.requireReason,
        notifySupervisorPush: typeof src.notifySupervisorPush === 'boolean'
            ? src.notifySupervisorPush
            : DEFAULT_DISCOUNT_POLICY.notifySupervisorPush,
        updatedAt: typeof src.updatedAt === 'string' && src.updatedAt ? src.updatedAt : null,
        updatedBy: typeof src.updatedBy === 'string' && src.updatedBy ? src.updatedBy : null,
    };
}

export function loadDiscountPolicy() {
    try {
        const raw = localStorage.getItem(DISCOUNT_POLICY_STORAGE_KEY);
        if (!raw) return { ...DEFAULT_DISCOUNT_POLICY };
        return normalizeDiscountPolicy(JSON.parse(raw));
    } catch {
        return { ...DEFAULT_DISCOUNT_POLICY };
    }
}

export function saveDiscountPolicyLocal(policy) {
    const normalized = normalizeDiscountPolicy(policy);
    try {
        localStorage.setItem(DISCOUNT_POLICY_STORAGE_KEY, JSON.stringify(normalized));
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            window.dispatchEvent(new CustomEvent('app_storage_update', {
                detail: { key: DISCOUNT_POLICY_STORAGE_KEY, value: normalized },
            }));
        }
    } catch {
        // Storage unavailable
    }
    return normalized;
}

/**
 * Calcula el total en USD descontado en el turno activo (ventas no cerradas y no anuladas).
 */
export function computeShiftDiscountsUsd(sales = []) {
    if (!Array.isArray(sales) || sales.length === 0) return 0;
    const amounts = [];
    for (const sale of sales) {
        if (!sale) continue;
        if (sale.tipo === 'REGISTRO_CIERRE' || sale.tipo === 'GASTO_INTERNO' || sale.tipo === 'COBRO_DEUDA') continue;
        if (sale.status === 'ANULADA' || sale.anulada === true) continue;
        if (sale.cajaCerrada === true || sale.cierreId) continue;
        const disc = Number(sale.discountAmountUsd || 0);
        if (Number.isFinite(disc) && disc > 0) {
            amounts.push(disc);
        }
    }
    return sumR(amounts);
}

/**
 * Calcula el costo total del carrito (solo suma ítems que tengan costo registrado > 0).
 */
export function computeCartCostUsd(cart = []) {
    if (!Array.isArray(cart) || cart.length === 0) return { hasCostData: false, totalCostUsd: 0 };
    let hasCostData = false;
    const itemCosts = [];
    for (const item of cart) {
        const cost = Number(item?.costUsd ?? item?.cost ?? 0);
        const qty = Number(item?.qty ?? 1);
        if (Number.isFinite(cost) && cost > 0 && Number.isFinite(qty) && qty > 0) {
            hasCostData = true;
            itemCosts.push(mulR(cost, qty));
        }
    }
    return {
        hasCostData,
        totalCostUsd: hasCostData ? sumR(itemCosts) : 0,
    };
}

/**
 * Evalúa si un descuento (global o sobre un artículo específico) puede aplicarse
 * autónomamente o si requiere PIN de Administrador.
 * Soporta tipos: 'percentage' | 'fixed' (USD) | 'fixed_bs' (Bs).
 */
export function evaluateDiscountAuthorization({
    policy: rawPolicy,
    userRole = 'CAJERO',
    cart = [],
    cartSubtotalUsd = 0,
    targetSubtotalUsd = null,
    targetSubtotalBs = null,
    effectiveRate = 0,
    otherSaleDiscountsUsd = 0,
    discountType = 'percentage',
    discountValue = 0,
    shiftUsedUsd = 0,
}) {
    const policy = normalizeDiscountPolicy(rawPolicy);
    const fullCartSubtotalUsd = round2(Math.max(0, Number(cartSubtotalUsd) || 0));
    const baseUsd = targetSubtotalUsd != null
        ? round2(Math.max(0, Number(targetSubtotalUsd) || 0))
        : fullCartSubtotalUsd;
    const baseBs = targetSubtotalBs != null
        ? round2(Math.max(0, Number(targetSubtotalBs) || 0))
        : (effectiveRate > 0 ? mulR(baseUsd, effectiveRate) : 0);
    const val = Math.max(0, Number(discountValue) || 0);
    const usedShift = round2(Math.max(0, Number(shiftUsedUsd) || 0));
    const otherDiscounts = round2(Math.max(0, Number(otherSaleDiscountsUsd) || 0));

    let discountAmountUsd = 0;
    let discountAmountBs = 0;

    if (discountType === 'percentage') {
        const clampedPct = Math.min(100, val);
        discountAmountUsd = clampedPct >= 100 ? baseUsd : Math.min(baseUsd, mulR(baseUsd, clampedPct / 100));
        discountAmountBs = clampedPct >= 100 ? baseBs : Math.min(baseBs, mulR(baseBs, clampedPct / 100));
    } else if (discountType === 'fixed_bs') {
        discountAmountBs = Math.min(baseBs, round2(val));
        if (baseBs > 0 && baseUsd > 0) {
            discountAmountUsd = discountAmountBs >= baseBs
                ? baseUsd
                : Math.min(baseUsd, round2((baseUsd * discountAmountBs) / baseBs));
        } else if (effectiveRate > 0) {
            discountAmountUsd = Math.min(baseUsd, divR(discountAmountBs, effectiveRate));
        }
    } else {
        discountAmountUsd = Math.min(baseUsd, round2(val));
        if (baseUsd > 0 && baseBs > 0) {
            discountAmountBs = discountAmountUsd >= baseUsd
                ? baseBs
                : Math.min(baseBs, round2((baseBs * discountAmountUsd) / baseUsd));
        } else if (effectiveRate > 0) {
            discountAmountBs = mulR(discountAmountUsd, effectiveRate);
        }
    }

    const newTotalUsd = round2(Math.max(0, subR(baseUsd, discountAmountUsd)));
    const newTotalBs = round2(Math.max(0, subR(baseBs, discountAmountBs)));
    const combinedSaleDiscountUsd = sumR(otherDiscounts, discountAmountUsd);
    const pctBaseUsd = fullCartSubtotalUsd > 0 ? fullCartSubtotalUsd : baseUsd;
    const effectivePercent = pctBaseUsd > 0 ? round2(mulR(divR(combinedSaleDiscountUsd, pctBaseUsd), 100)) : 0;
    const targetEffectivePercent = baseUsd > 0 ? round2(mulR(divR(discountAmountUsd, baseUsd), 100)) : 0;

    const { hasCostData, totalCostUsd } = computeCartCostUsd(cart);
    const belowCost = hasCostData && discountAmountUsd > 0 && newTotalUsd < totalCostUsd;

    const remainingShiftUsd = Math.max(0, subR(policy.maxUsdPerShift, usedShift));

    if (discountAmountUsd <= 0 && discountAmountBs <= 0) {
        return {
            allowed: true,
            requiresAdminPin: false,
            blockedReason: null,
            discountAmountUsd: 0,
            discountAmountBs: 0,
            newTotalUsd: baseUsd,
            newTotalBs: baseBs,
            effectivePercent: 0,
            targetEffectivePercent: 0,
            combinedSaleDiscountUsd: otherDiscounts,
            remainingShiftUsd,
            belowCost: false,
            totalCostUsd,
            exceedsSalePercent: false,
            exceedsSaleUsd: false,
            exceedsShiftCap: false,
        };
    }

    const isAdmin = String(userRole || '').toUpperCase() === 'ADMIN';
    if (isAdmin) {
        return {
            allowed: true,
            requiresAdminPin: false,
            blockedReason: belowCost ? 'Advertencia: el total queda por debajo del costo.' : null,
            discountAmountUsd,
            discountAmountBs,
            newTotalUsd,
            newTotalBs,
            effectivePercent,
            targetEffectivePercent,
            combinedSaleDiscountUsd,
            remainingShiftUsd,
            belowCost,
            totalCostUsd,
            exceedsSalePercent: false,
            exceedsSaleUsd: false,
            exceedsShiftCap: false,
        };
    }

    const exceedsSalePercent = effectivePercent > policy.maxPercentPerSale;
    const exceedsSaleUsd = combinedSaleDiscountUsd > policy.maxUsdPerSale;
    const projectedShiftUsd = sumR(usedShift, combinedSaleDiscountUsd);
    const exceedsShiftCap = projectedShiftUsd > policy.maxUsdPerShift;

    let blockedReason = null;
    if (!policy.enabledForCashier) {
        blockedReason = 'Los descuentos autónomos están desactivados. Requiere PIN de Admin.';
    } else if (belowCost && policy.blockBelowCost) {
        blockedReason = `El total ($${newTotalUsd.toFixed(2)}) queda por debajo del costo ($${totalCostUsd.toFixed(2)}). Requiere PIN de Admin.`;
    } else if (policy.maxPercentPerSale === 0 || policy.maxUsdPerSale === 0) {
        blockedReason = 'Todo descuento requiere autorización con PIN de Admin.';
    } else if (exceedsSaleUsd) {
        blockedReason = `Supera el tope de $${policy.maxUsdPerSale.toFixed(2)} por venta (total desc: $${combinedSaleDiscountUsd.toFixed(2)}). Requiere PIN de Admin.`;
    } else if (exceedsSalePercent) {
        blockedReason = `Supera el tope de ${policy.maxPercentPerSale}% por venta. Requiere PIN de Admin.`;
    } else if (exceedsShiftCap) {
        blockedReason = `Supera el tope acumulado del turno ($${policy.maxUsdPerShift.toFixed(2)}). Disponible: $${remainingShiftUsd.toFixed(2)}. Requiere PIN de Admin.`;
    }

    const requiresAdminPin = blockedReason !== null;

    return {
        allowed: !requiresAdminPin,
        requiresAdminPin,
        blockedReason,
        discountAmountUsd,
        discountAmountBs,
        newTotalUsd,
        newTotalBs,
        effectivePercent,
        targetEffectivePercent,
        combinedSaleDiscountUsd,
        remainingShiftUsd,
        belowCost,
        totalCostUsd,
        exceedsSalePercent,
        exceedsSaleUsd,
        exceedsShiftCap,
    };
}

/**
 * Construye el texto de alerta push (≤ 160 chars para cumplir INTERCOM_MESSAGE_LIMIT).
 */
export function buildDiscountAlertMessage(sale, { deferred = false } = {}) {
    const amount = round2(Number(sale?.discountAmountUsd || 0));
    const finalTotal = round2(Number(sale?.totalUsd || 0));
    const subtotal = round2(Number(sale?.cartSubtotalUsd || sumR(finalTotal, amount)));
    const pct = subtotal > 0 ? round2(mulR(divR(amount, subtotal), 100)) : 0;

    const saleNum = sale?.saleNumber ? `#${sale.saleNumber}` : 'Venta';
    const cashier = String(sale?.discountAppliedBy || sale?.usuario || 'Caja').trim().slice(0, 18);
    const reason = String(
        sale?.discountReasonLabel || getDiscountReasonLabel(sale?.discountReason, sale?.discountNote)
    ).trim();

    let timeTag = '';
    if (deferred && sale?.timestamp) {
        const d = new Date(sale.timestamp);
        if (!Number.isNaN(d.getTime())) {
            const hh = String(d.getHours()).padStart(2, '0');
            const mm = String(d.getMinutes()).padStart(2, '0');
            timeTag = ` (${hh}:${mm})`;
        }
    }

    const authTag = sale?.discountAuthMode === 'admin_pin' && sale?.discountApprovedBy
        ? ` [PIN:${String(sale.discountApprovedBy).trim().slice(0, 12)}]`
        : '';

    const discountedItems = Array.isArray(sale?.items)
        ? sale.items.filter(i => Number(i?.discountAmountUsd || 0) > 0)
        : [];
    const itemTag = discountedItems.length === 1
        ? ` · ${String(discountedItems[0].name || 'Art.').trim().slice(0, 18)}`
        : discountedItems.length > 1
            ? ` · ${discountedItems.length} arts.`
            : '';

    const prefix = `🏷️ Desc -$${amount.toFixed(2)} (${pct}%) · ${saleNum}${timeTag} · ${cashier}${authTag}${itemTag} · `;
    const suffix = ` · Final $${finalTotal.toFixed(2)}`;
    const maxReasonLen = Math.max(8, 160 - Array.from(prefix).length - Array.from(suffix).length);
    const clippedReason = Array.from(reason).length > maxReasonLen
        ? `${Array.from(reason).slice(0, maxReasonLen - 1).join('')}…`
        : reason;

    const full = `${prefix}${clippedReason}${suffix}`;
    const chars = Array.from(full);
    return chars.length > 160 ? `${chars.slice(0, 159).join('')}…` : full;
}
