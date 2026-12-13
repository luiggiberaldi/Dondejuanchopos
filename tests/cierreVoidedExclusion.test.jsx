import { describe, it, expect, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useMonitorShiftMetrics } from '../src/hooks/useMonitorShiftMetrics';
import { groupSalesByCierreId } from '../src/utils/reportsProcessor';

vi.mock('../src/config/supabaseCloud', () => ({ supabaseCloud: null }));
vi.mock('../src/config/paymentMethods', () => ({
    getPaymentLabel: (id, fallback) => fallback || (id === 'custom_1783878638542' ? 'Transferencia' : id),
    refreshPaymentMethodsCache: vi.fn().mockResolvedValue([]),
    toTitleCase: s => s,
}));

describe('Historical Cierre excludes ANULADA movements (Cierre #119 regression)', () => {
    const cierreId = 1797134352205;
    const sampleSales = [
        {
            id: 'cierre_1797134352205',
            tipo: 'REGISTRO_CIERRE',
            cierreId,
            cierreNumber: 119,
            timestamp: '2026-12-13T03:59:12.407Z',
            cajaCerrada: true,
            summary: { todayTotalUsd: 10, todayTotalBs: 10000, todayItemsSold: 1 },
        },
        {
            id: 'sale-ok',
            tipo: 'VENTA',
            status: 'COMPLETADA',
            cierreId,
            cajaCerrada: true,
            timestamp: '2026-12-13T01:00:00.000Z',
            totalUsd: 10,
            totalBs: 10000,
            items: [{ id: 'p1', name: 'Producto', qty: 1, priceUsd: 10 }],
            payments: [{ methodId: 'punto_venta', methodLabel: 'Punto de Venta', currency: 'BS', amountUsd: 10, amountBs: 10000 }],
        },
        {
            id: 'sale-voided',
            tipo: 'VENTA',
            status: 'ANULADA',
            cierreId,
            cajaCerrada: true,
            timestamp: '2026-12-13T01:10:00.000Z',
            totalUsd: 50,
            totalBs: 50000,
            items: [{ id: 'p1', name: 'Producto', qty: 5, priceUsd: 10 }],
            payments: [{ methodId: 'punto_venta', methodLabel: 'Punto de Venta', currency: 'BS', amountUsd: 50, amountBs: 50000 }],
        },
        {
            id: 'cobro-voided-810',
            tipo: 'COBRO_DEUDA',
            status: 'ANULADA',
            cierreId,
            cajaCerrada: true,
            timestamp: '2026-12-12T18:29:38.476Z',
            totalUsd: 810.74,
            totalBs: 761544,
            payments: [{ methodId: 'custom_1783878638542', methodLabel: 'Transferencia', currency: 'BS', amountUsd: 810.74, amountBs: 761544 }],
        },
        {
            id: 'cobro-ok-751',
            tipo: 'COBRO_DEUDA',
            status: 'COMPLETADA',
            cierreId,
            cajaCerrada: true,
            timestamp: '2026-12-13T03:18:51.934Z',
            totalUsd: 7.51,
            totalBs: 7054.29,
            payments: [{ methodId: 'custom_1783878638542', methodLabel: 'Transferencia', currency: 'BS', amountUsd: 7.51, amountBs: 7054.29 }],
        },
    ];

    it('useMonitorShiftMetrics excluye COBRO_DEUDA y VENTA ANULADA del desglose del cierre', async () => {
        const { result } = renderHook(() => useMonitorShiftMetrics({
            sales: sampleSales,
            products: [],
            effectiveRate: 1000,
            bcvRate: 1000,
            pairedDeviceId: null,
            supervisorUser: null,
            copEnabled: false,
            tasaCop: 0,
            activeCashier: null,
            triggerHaptic: () => {},
            setClosingRemote: () => {},
            setShowRemoteCloseModal: () => {},
        }));

        await waitFor(() => {
            expect(result.current.registerCloses).toHaveLength(1);
        });
        const cierre = result.current.registerCloses[0];
        expect(cierre.sales).toHaveLength(1);
        expect(cierre.sales[0].id).toBe('sale-ok');

        const breakdownMap = Object.fromEntries(cierre.paymentBreakdown);
        expect(breakdownMap['custom_1783878638542'].totalUsd).toBeCloseTo(7.51, 2);
        expect(breakdownMap['custom_1783878638542'].totalBs).toBeCloseTo(7054.29, 2);
        expect(breakdownMap['custom_1783878638542'].count).toBe(1);
        expect(breakdownMap['punto_venta'].totalUsd).toBeCloseTo(10, 2);
    });

    it('groupSalesByCierreId excluye ventas y abonos ANULADOS de salesForStats y paymentBreakdown', () => {
        const closes = groupSalesByCierreId(sampleSales);
        expect(closes).toHaveLength(1);
        expect(closes[0].salesForStats).toHaveLength(1);
        expect(closes[0].totalUsd).toBeCloseTo(10, 2);
        expect(closes[0].paymentBreakdown['custom_1783878638542'].total).toBeCloseTo(7054.29, 2);
        expect(closes[0].paymentBreakdown['punto_venta'].total).toBeCloseTo(10000, 2);
    });
});
