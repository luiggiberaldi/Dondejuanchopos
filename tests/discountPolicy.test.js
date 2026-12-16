import { describe, it, expect, beforeEach } from 'vitest';
import { FinancialEngine } from '../src/core/FinancialEngine';
import {
    DEFAULT_DISCOUNT_POLICY,
    normalizeDiscountPolicy,
    loadDiscountPolicy,
    saveDiscountPolicyLocal,
    computeShiftDiscountsUsd,
    computePriceOverrideDiscount,
    computeCartApprovalHash,
    evaluateDiscountAuthorization,
    buildDiscountAlertMessage,
} from '../src/utils/discountPolicy';

describe('discountPolicy', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it('normalizes invalid values safely back to defaults or non-negative bounds', () => {
        const p = normalizeDiscountPolicy({
            enabledForCashier: 'yes',
            maxPercentPerSale: 250,
            maxUsdPerSale: -5,
            maxUsdPerShift: '12,50',
            blockBelowCost: false,
        });
        expect(p.enabledForCashier).toBe(true);
        expect(p.maxPercentPerSale).toBe(100);
        expect(p.maxUsdPerSale).toBe(DEFAULT_DISCOUNT_POLICY.maxUsdPerSale);
        expect(p.maxUsdPerShift).toBe(12.5);
        expect(p.blockBelowCost).toBe(false);
    });

    it('persists and loads policy from localStorage', () => {
        saveDiscountPolicyLocal({ ...DEFAULT_DISCOUNT_POLICY, maxUsdPerSale: 2.5, maxPercentPerSale: 8 });
        const loaded = loadDiscountPolicy();
        expect(loaded.maxUsdPerSale).toBe(2.5);
        expect(loaded.maxPercentPerSale).toBe(8);
    });

    it('computes active shift discounts ignoring closed, voided, and non-sale records', () => {
        const sales = [
            { id: '1', discountAmountUsd: 0.5, cajaCerrada: false },
            { id: '2', discountAmountUsd: 0.75, status: 'ANULADA', cajaCerrada: false },
            { id: '3', discountAmountUsd: 1.0, cajaCerrada: true, cierreId: 39 },
            { id: '4', tipo: 'REGISTRO_CIERRE', discountAmountUsd: 10 },
            { id: '5', discountAmountUsd: 0.25 },
        ];
        expect(computeShiftDiscountsUsd(sales)).toBe(0.75);
    });

    it('allows cashier discount within sale % cap, sale USD cap, shift cap, and above cost when requireSupervisorApproval is false', () => {
        const res = evaluateDiscountAuthorization({
            policy: { ...DEFAULT_DISCOUNT_POLICY, requireSupervisorApproval: false, maxPercentPerSale: 5, maxUsdPerSale: 1, maxUsdPerShift: 5 },
            userRole: 'CAJERO',
            cart: [{ priceUsd: 10, costUsd: 7, qty: 1 }],
            cartSubtotalUsd: 10,
            discountType: 'percentage',
            discountValue: 5,
            shiftUsedUsd: 1,
        });
        expect(res.allowed).toBe(true);
        expect(res.requiresAdminPin).toBe(false);
        expect(res.discountAmountUsd).toBe(0.5);
        expect(res.newTotalUsd).toBe(9.5);
        expect(res.belowCost).toBe(false);
    });

    it('requires Admin PIN when cashier exceeds maxUsdPerSale (autonomous mode)', () => {
        const res = evaluateDiscountAuthorization({
            policy: { ...DEFAULT_DISCOUNT_POLICY, requireSupervisorApproval: false, maxPercentPerSale: 10, maxUsdPerSale: 1, maxUsdPerShift: 10 },
            userRole: 'CAJERO',
            cart: [{ priceUsd: 30, costUsd: 15, qty: 1 }],
            cartSubtotalUsd: 30,
            discountType: 'percentage',
            discountValue: 5, // $1.50 > $1.00
            shiftUsedUsd: 0,
        });
        expect(res.allowed).toBe(false);
        expect(res.requiresAdminPin).toBe(true);
        expect(res.exceedsSaleUsd).toBe(true);
        expect(res.discountAmountUsd).toBe(1.5);
    });

    it('requires Admin PIN when cashier exceeds maxPercentPerSale (autonomous mode)', () => {
        const res = evaluateDiscountAuthorization({
            policy: { ...DEFAULT_DISCOUNT_POLICY, requireSupervisorApproval: false, maxPercentPerSale: 5, maxUsdPerSale: 5, maxUsdPerShift: 10 },
            userRole: 'CAJERO',
            cart: [{ priceUsd: 10, costUsd: 5, qty: 1 }],
            cartSubtotalUsd: 10,
            discountType: 'fixed',
            discountValue: 1, // 10% > 5%
            shiftUsedUsd: 0,
        });
        expect(res.allowed).toBe(false);
        expect(res.requiresAdminPin).toBe(true);
        expect(res.exceedsSalePercent).toBe(true);
    });

    it('requires Admin PIN when cashier exceeds accumulated shift cap (autonomous mode)', () => {
        const res = evaluateDiscountAuthorization({
            policy: { ...DEFAULT_DISCOUNT_POLICY, requireSupervisorApproval: false, maxPercentPerSale: 10, maxUsdPerSale: 2, maxUsdPerShift: 3 },
            userRole: 'CAJERO',
            cart: [{ priceUsd: 20, costUsd: 10, qty: 1 }],
            cartSubtotalUsd: 20,
            discountType: 'fixed',
            discountValue: 1,
            shiftUsedUsd: 2.5,
        });
        expect(res.allowed).toBe(false);
        expect(res.requiresAdminPin).toBe(true);
        expect(res.exceedsShiftCap).toBe(true);
        expect(res.remainingShiftUsd).toBe(0.5);
    });

    it('requires Admin PIN when discount drops below cost and blockBelowCost is true (autonomous mode)', () => {
        const res = evaluateDiscountAuthorization({
            policy: { ...DEFAULT_DISCOUNT_POLICY, requireSupervisorApproval: false, maxPercentPerSale: 20, maxUsdPerSale: 5, blockBelowCost: true },
            userRole: 'CAJERO',
            cart: [{ priceUsd: 10, costUsd: 9.5, qty: 1 }],
            cartSubtotalUsd: 10,
            discountType: 'fixed',
            discountValue: 1, // total 9.0 < cost 9.5
            shiftUsedUsd: 0,
        });
        expect(res.allowed).toBe(false);
        expect(res.requiresAdminPin).toBe(true);
        expect(res.belowCost).toBe(true);
    });

    it('always allows ADMIN directly without PIN even above caps', () => {
        const res = evaluateDiscountAuthorization({
            policy: { ...DEFAULT_DISCOUNT_POLICY, enabledForCashier: false, maxUsdPerSale: 0 },
            userRole: 'ADMIN',
            cart: [{ priceUsd: 10, costUsd: 9, qty: 1 }],
            cartSubtotalUsd: 10,
            discountType: 'fixed',
            discountValue: 3,
            shiftUsedUsd: 100,
        });
        expect(res.allowed).toBe(true);
        expect(res.requiresAdminPin).toBe(false);
        expect(res.belowCost).toBe(true);
    });

    it('builds push alert message within 160 code points', () => {
        const msg = buildDiscountAlertMessage({
            saleNumber: 852,
            discountAmountUsd: 1.5,
            totalUsd: 8.5,
            cartSubtotalUsd: 10,
            discountAppliedBy: 'Chailin',
            discountReasonLabel: 'Otro: Cliente trajo envase y además pidió ajuste por promoción especial de temporada muy larga',
            discountAuthMode: 'admin_pin',
            discountApprovedBy: 'Luiggi',
            timestamp: '2026-12-15T18:22:00.000Z',
        }, { deferred: true });
        expect(Array.from(msg).length).toBeLessThanOrEqual(160);
        expect(msg).toContain('-$1.50');
        expect(msg).toContain('#852');
        expect(msg).toContain('Chailin');
        expect(msg).toContain('PIN:Luiggi');
    });

    it('computes fixed_bs and 100% discounts proportionally on bs_fijo items without drift', () => {
        const cart = [
            {
                id: 'p1',
                name: 'Harina PAN',
                priceUsd: 1.0,
                qty: 2,
                pricingMode: 'bs_fijo',
                priceBsManual: 200, // 2x200 = 400 Bs (tasa efectiva 200 Bs/$, distinta de tasa día 100)
                discount: { type: 'fixed_bs', value: 100 }, // 25% de 400 Bs → $0.50 USD
            },
        ];
        const totals = FinancialEngine.buildCartTotals(cart, null, 100, 0, 100);
        expect(totals.subtotalUsd).toBe(2.0);
        expect(totals.subtotalBs).toBe(400);
        expect(totals.discountAmountBs).toBe(100);
        expect(totals.discountAmountUsd).toBe(0.5);
        expect(totals.totalBs).toBe(300);
        expect(totals.totalUsd).toBe(1.5);

        // 100% descuento en bs_fijo deja ambos exactamente en 0
        const fullDisc = FinancialEngine.buildCartTotals(
            [{ ...cart[0], discount: { type: 'percentage', value: 100 } }],
            null,
            100,
            0,
            100
        );
        expect(fullDisc.totalUsd).toBe(0);
        expect(fullDisc.totalBs).toBe(0);
    });

    it('enforces combined sale cap across item discounts + new discount (autonomous mode)', () => {
        const res = evaluateDiscountAuthorization({
            policy: { ...DEFAULT_DISCOUNT_POLICY, requireSupervisorApproval: false, maxPercentPerSale: 20, maxUsdPerSale: 1.0, maxUsdPerShift: 5 },
            userRole: 'CAJERO',
            cart: [{ priceUsd: 5, costUsd: 2, qty: 1 }],
            cartSubtotalUsd: 10,
            targetSubtotalUsd: 5,
            targetSubtotalBs: 500,
            effectiveRate: 100,
            otherSaleDiscountsUsd: 0.75, // ya hay $0.75 descontado en otro artículo
            discountType: 'fixed_bs',
            discountValue: 50, // $0.50 → combinado $1.25 > $1.00
            shiftUsedUsd: 0,
        });
        expect(res.requiresAdminPin).toBe(true);
        expect(res.exceedsSaleUsd).toBe(true);
        expect(res.combinedSaleDiscountUsd).toBe(1.25);
    });

    it('does not double-count item discount when global discountData has value 0', () => {
        const cart = [
            {
                id: 'beer-box',
                name: 'Caja Cerveza',
                priceUsd: 25,
                qty: 1,
                discount: { type: 'fixed', value: 5 },
            },
        ];
        const discountData = { active: true, type: null, value: 0, amountUsd: 5 };
        const totals = FinancialEngine.buildCartTotals(cart, discountData, 939.56, 0, 939.56, 0);
        expect(totals.subtotalUsd).toBe(25);
        expect(totals.discountAmountUsd).toBe(5);
        expect(totals.totalUsd).toBe(20);
        expect(totals.totalBs).toBe(18791.2);
    });

    it('stages unlimited cashier discount for Supervisor approval at checkout by default', () => {
        const res = evaluateDiscountAuthorization({
            policy: DEFAULT_DISCOUNT_POLICY,
            userRole: 'CAJERO',
            cart: [{ priceUsd: 25, costUsd: 18, qty: 1 }],
            cartSubtotalUsd: 25,
            discountType: 'fixed',
            discountValue: 10,
            shiftUsedUsd: 50,
        });
        expect(res.allowed).toBe(true);
        expect(res.requiresAdminPin).toBe(false);
        expect(res.requiresSupervisorApproval).toBe(true);
        expect(res.discountAmountUsd).toBe(10);
        expect(res.newTotalUsd).toBe(15);
    });

    it('computes price override discount proportionally on dual-price items in USD and Bs, and blocks price increases', () => {
        // Doble precio: $25 / Bs 28.000 → nuevo precio $20 (-20% → Bs 22.400)
        const usdOverride = computePriceOverrideDiscount({
            baseUsd: 25,
            baseBs: 28000,
            currency: 'usd',
            newPrice: 20,
        });
        expect(usdOverride.valid).toBe(true);
        expect(usdOverride.type).toBe('fixed');
        expect(usdOverride.value).toBe(5);
        expect(usdOverride.finalUsd).toBe(20);
        expect(usdOverride.finalBs).toBe(22400);

        // Nuevo precio en Bs: Bs 25.000 (descuento Bs 3.000)
        const bsOverride = computePriceOverrideDiscount({
            baseUsd: 25,
            baseBs: 28000,
            currency: 'bs',
            newPrice: 25000,
        });
        expect(bsOverride.valid).toBe(true);
        expect(bsOverride.type).toBe('fixed_bs');
        expect(bsOverride.value).toBe(3000);
        expect(bsOverride.finalBs).toBe(25000);
        expect(bsOverride.finalUsd).toBe(22.32);

        // Bloquea intento de subir precio
        const increaseAttempt = computePriceOverrideDiscount({
            baseUsd: 25,
            baseBs: 28000,
            currency: 'usd',
            newPrice: 30,
        });
        expect(increaseAttempt.valid).toBe(false);
        expect(increaseAttempt.error).toContain('menor');
    });

    it('generates deterministic cart approval hash that changes when cart or discount mutates', () => {
        const cart1 = [{ id: 'p1', qty: 1, priceUsd: 25, discount: { type: 'fixed', value: 5 } }];
        const totals1 = { subtotalUsd: 25, subtotalBs: 23489, discountAmountUsd: 5, discountAmountBs: 4697.8, totalUsd: 20, totalBs: 18791.2 };
        const h1 = computeCartApprovalHash(cart1, null, totals1);
        const h1Repeat = computeCartApprovalHash(cart1, null, totals1);
        expect(h1).toBe(h1Repeat);

        const cart2 = [{ id: 'p1', qty: 1, priceUsd: 25, discount: { type: 'fixed', value: 8 } }];
        const h2 = computeCartApprovalHash(cart2, null, { ...totals1, discountAmountUsd: 8, totalUsd: 17 });
        expect(h2).not.toBe(h1);
    });
});
