import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/config/supabaseCloud', () => ({ supabaseCloud: {} }));
vi.mock('../src/utils/salesPushMerge', () => ({
    fetchCloudSalesReference: vi.fn(),
    resolveMonitorDeviceId: vi.fn(),
}));

import { resolveMonitorDeviceId } from '../src/utils/salesPushMerge';
import { allocateSaleNumber } from '../src/utils/saleNumberAllocator';

describe('v1.2.5 — allocateSaleNumber vía RPC atómico con presupuesto compartido', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.setItem('dj_instance_id', 'inst-atomic-test');
        resolveMonitorDeviceId.mockResolvedValue('MON-TEST');
    });

    it('1. Camino feliz: usa únicamente allocate_sale_number en 1 viaje y no toca supervisor_commands', async () => {
        const rpc = vi.fn(async () => ({
            data: { success: true, sale_number: 2051, doc_max: 2050, claims_max: 0 },
            error: null,
        }));
        const from = vi.fn(() => { throw new Error('NO debe consultar tablas en vía atómica'); });

        const res = await allocateSaleNumber('PDA-1', {
            localSales: [{ saleNumber: 2040 }],
            client: { rpc, from },
        });

        expect(res).toEqual({ saleNumber: 2051, provisional: false, source: 'cloud' });
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(rpc).toHaveBeenCalledWith('allocate_sale_number', {
            p_device_id: 'PDA-1',
            p_local_max: 2040,
            p_instance_id: 'inst-atomic-test',
        });
        expect(from).not.toHaveBeenCalled();
    });

    it('2. Guardia monótona: si el servidor devolviera sale_number <= localMax, cae a provisional localMax + 1', async () => {
        const rpc = vi.fn(async () => ({
            data: { success: true, sale_number: 2040 },
            error: null,
        }));
        const res = await allocateSaleNumber('PDA-1', {
            localSales: [{ saleNumber: 2040 }],
            client: { rpc, from: vi.fn() },
        });

        expect(res.provisional).toBe(true);
        expect(res.source).toBe('fallback');
        expect(res.saleNumber).toBe(2041);
    });

    it('3. RPC inexistente (PGRST202): cae limpiamente al flujo get_sales_max_number + reclamos', async () => {
        const inserted = [];
        const rpc = vi.fn(async (name) => {
            if (name === 'allocate_sale_number') {
                return { data: null, error: { code: 'PGRST202', message: 'not found' } };
            }
            if (name === 'get_sales_max_number') {
                return { data: { success: true, max_sale_number: 2100, total_records: 500 }, error: null };
            }
            throw new Error('Unexpected RPC ' + name);
        });
        const from = vi.fn(() => ({
            insert: async (row) => {
                inserted.push({ payload: row.payload });
                return { error: null };
            },
            update: () => ({ contains: () => ({ eq: async () => ({ error: null }) }) }),
            select: () => ({
                eq: () => ({ eq: () => ({ in: () => ({ contains: () => ({ gte: () => ({ order: () => ({ limit: async () => ({ data: inserted, error: null }) }) }) }) }) }) }),
            }),
        }));

        const res = await allocateSaleNumber('PDA-1', {
            localSales: [{ saleNumber: 2095 }],
            client: { rpc, from },
        });

        expect(res).toEqual({ saleNumber: 2101, provisional: false, source: 'cloud' });
        expect(rpc.mock.calls.map((c) => c[0])).toEqual(['allocate_sale_number', 'get_sales_max_number']);
    });

    it('4. Timeout: va directo a provisional dentro del presupuesto sin intentar el flujo viejo', async () => {
        const rpc = vi.fn(() => new Promise(() => {})); // nunca resuelve
        const from = vi.fn(() => { throw new Error('NO debe correr flujo viejo tras timeout'); });

        const t0 = Date.now();
        const res = await allocateSaleNumber('PDA-1', {
            localSales: [{ saleNumber: 100 }],
            client: { rpc, from },
            timeoutMs: 60,
        });
        const elapsed = Date.now() - t0;

        expect(res.provisional).toBe(true);
        expect(res.saleNumber).toBe(101);
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(from).not.toHaveBeenCalled();
        expect(elapsed).toBeLessThan(300);
    });

    it.each([
        'POS_SYNC_DEVICE_NOT_REGISTERED',
        'POS_SALE_NUMBER_LOCAL_MAX_OUT_OF_RANGE',
        'POS_SALE_NUMBER_RATE_LIMIT',
    ])('5. Error determinista %s: corta directo a provisional sin reintentar flujo viejo', async (code) => {
        const rpc = vi.fn(async () => ({ data: null, error: { message: code } }));
        const from = vi.fn(() => { throw new Error('NO debe llamar from() ante ' + code); });

        const res = await allocateSaleNumber('PDA-1', {
            localSales: [{ saleNumber: 50 }],
            client: { rpc, from },
        });

        expect(res.provisional).toBe(true);
        expect(res.saleNumber).toBe(51);
        expect(res.note).toContain(code);
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(from).not.toHaveBeenCalled();
    });
});
