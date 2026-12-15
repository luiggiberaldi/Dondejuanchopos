import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    publishDiscountPolicyFromPc,
    enqueueDiscountPolicyFromMonitor,
    fetchLatestDiscountPolicy,
    DISCOUNT_POLICY_SYNC_ACTION,
    DISCOUNT_POLICY_UPDATE_ACTION,
} from '../src/utils/discountPolicySync';
import { loadDiscountPolicy } from '../src/utils/discountPolicy';

function createMockSupabase({ pairings = [], commands = [] } = {}) {
    const inserted = [];
    const updated = [];
    return {
        inserted,
        updated,
        from(table) {
            if (table === 'device_pairings') {
                return {
                    select: () => ({
                        eq: () => ({
                            is: () => ({
                                order: () => ({
                                    limit: async () => ({ data: pairings, error: null }),
                                }),
                            }),
                        }),
                    }),
                };
            }
            if (table === 'supervisor_commands') {
                return {
                    insert(row) {
                        inserted.push(row);
                        return {
                            select: () => ({
                                single: async () => ({
                                    data: { id: 'cmd-1', status: row.status, created_at: '2026-12-15T18:00:00Z' },
                                    error: null,
                                }),
                            }),
                            then: (resolve) => resolve({ data: null, error: null }),
                        };
                    },
                    update(patch) {
                        updated.push(patch);
                        return {
                            contains: () => ({
                                eq: async () => ({ error: null }),
                            }),
                        };
                    },
                    select: () => ({
                        eq: () => ({
                            eq: () => ({
                                in: () => ({
                                    order: () => ({
                                        limit: async () => ({ data: commands, error: null }),
                                    }),
                                }),
                            }),
                        }),
                    }),
                };
            }
            throw new Error(`Unexpected table ${table}`);
        },
    };
}

describe('discountPolicySync', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it('saves locally and publishes PC admin policy via pending+applied RLS pattern', async () => {
        const client = createMockSupabase({
            pairings: [{ monitor_device_id: 'MON-1' }],
        });
        const res = await publishDiscountPolicyFromPc({
            primaryDeviceId: 'PDA-1',
            policy: { maxPercentPerSale: 7, maxUsdPerSale: 2, maxUsdPerShift: 8 },
            updatedBy: 'ADMIN (PC)',
            client,
        });
        expect(res.ok).toBe(true);
        expect(res.synced).toBe(true);
        expect(loadDiscountPolicy().maxPercentPerSale).toBe(7);
        expect(client.inserted).toHaveLength(1);
        expect(client.inserted[0].status).toBe('pending');
        expect(client.inserted[0].payload.action).toBe(DISCOUNT_POLICY_SYNC_ACTION);
        expect(client.updated).toHaveLength(1);
        expect(client.updated[0].status).toBe('applied');
        expect(client.updated[0].applied_at).toBeTruthy();
    });

    it('enqueues update_discount_policy command from Monitor', async () => {
        const client = createMockSupabase();
        const res = await enqueueDiscountPolicyFromMonitor({
            primaryDeviceId: 'PDA-1',
            monitorDeviceId: 'MON-1',
            policy: { enabledForCashier: true, maxUsdPerSale: 1.5, maxPercentPerSale: 5, maxUsdPerShift: 6 },
            client,
        });
        expect(res.ok).toBe(true);
        expect(client.inserted[0].status).toBe('pending');
        expect(client.inserted[0].payload.action).toBe(DISCOUNT_POLICY_UPDATE_ACTION);
        expect(client.inserted[0].payload.policy.maxUsdPerSale).toBe(1.5);
    });

    it('fetches the most recent policy across PC syncs and Monitor updates', async () => {
        const client = createMockSupabase({
            commands: [
                { id: 'c1', status: 'applied', payload: { action: 'sale_number_claim' }, created_at: '2026-12-15T19:00:00Z' },
                {
                    id: 'c2',
                    status: 'pending',
                    payload: {
                        action: DISCOUNT_POLICY_UPDATE_ACTION,
                        policy: { maxPercentPerSale: 3, maxUsdPerSale: 0.75, maxUsdPerShift: 4 },
                    },
                    created_at: '2026-12-15T18:50:00Z',
                },
            ],
        });
        const res = await fetchLatestDiscountPolicy('PDA-1', client);
        expect(res.pending).toBe(true);
        expect(res.policy.maxPercentPerSale).toBe(3);
        expect(res.policy.maxUsdPerSale).toBe(0.75);
    });
});
