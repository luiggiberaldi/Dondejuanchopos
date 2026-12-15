import { beforeEach, describe, expect, it } from 'vitest';
import {
    checkoutStart,
    checkoutStage,
    checkoutTxBegin,
    checkoutTxEnd,
    checkoutEnd,
    clearCheckoutTimings,
    uiPerfStart,
    uiPerfEnd,
    getUiTimings,
    clearUiTimings,
} from '../src/utils/checkoutTelemetry';

describe('checkoutTelemetry — sub-etapas y marcas UI opt-in (T0)', () => {
    beforeEach(() => {
        clearCheckoutTimings();
        clearUiTimings();
        localStorage.removeItem('dj_perf_debug');
    });

    it('registra sub-etapas dentro de entry.subStages sin romper alloc/tx', () => {
        checkoutStart('op-substage-1');
        checkoutStage('readSales', 14.8);
        checkoutStage('alloc', 120.4);
        checkoutTxBegin();
        checkoutStage('readProducts', 9.2);
        checkoutStage('inventory', 22.9);
        checkoutStage('writeSales', 35.1);
        checkoutStage('writeJournal', 8.7);
        checkoutStage('writeCustomers', 11.4);
        checkoutTxEnd();

        const entry = checkoutEnd({ ok: true });
        expect(entry.allocMs).toBe(120);
        expect(entry.subStages).toEqual({
            readSales: 14,
            readProducts: 9,
            inventory: 22,
            writeSales: 35,
            writeJournal: 8,
            writeCustomers: 11,
        });
    });

    it('uiPerfStart/uiPerfEnd es no-op cuando dj_perf_debug !== "1"', () => {
        uiPerfStart('ui.addToCart');
        const ms = uiPerfEnd('ui.addToCart');
        expect(ms).toBeNull();
        expect(getUiTimings()).toEqual([]);
    });

    it('uiPerfStart/uiPerfEnd mide y guarda en buffer circular (máx. 200) cuando dj_perf_debug === "1"', () => {
        localStorage.setItem('dj_perf_debug', '1');
        for (let i = 0; i < 205; i++) {
            uiPerfStart('ui.addToCart');
            const ms = uiPerfEnd('ui.addToCart', { seq: i });
            expect(typeof ms).toBe('number');
            expect(ms).toBeGreaterThanOrEqual(0);
        }
        const list = getUiTimings(300);
        expect(list.length).toBe(200);
        expect(list[0].seq).toBe(204);
        expect(list[0].name).toBe('ui.addToCart');
    });
});
