import { describe, it, expect, vi } from 'vitest';
import {
    DISCOUNT_APPROVAL_DECISION_ACTION,
    DISCOUNT_APPROVAL_REQUEST_ACTION,
    buildApprovalPushMessage,
    createDiscountApprovalRequest,
    fetchPendingDiscountApprovals,
    submitDiscountApprovalDecision,
} from '../src/utils/discountApprovalService';

function createMockSupabase({ pairings = [], commands = [], insertError = null } = {}) {
    const insertedCommands = [];
    const insertedMessages = [];

    const client = {
        from: (table) => {
            if (table === 'device_pairings') {
                return {
                    select: () => ({
                        eq: () => ({
                            limit: async () => ({ data: pairings, error: null }),
                        }),
                    }),
                };
            }
            if (table === 'supervisor_commands') {
                return {
                    insert: (row) => {
                        insertedCommands.push(row);
                        return {
                            select: () => ({
                                single: async () => ({
                                    data: insertError ? null : { id: `cmd_${insertedCommands.length}`, created_at: new Date().toISOString() },
                                    error: insertError,
                                }),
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
            if (table === 'device_messages') {
                return {
                    insert: async (row) => {
                        insertedMessages.push(row);
                        return { error: null };
                    },
                };
            }
            return {};
        },
        _insertedCommands: insertedCommands,
        _insertedMessages: insertedMessages,
    };

    return client;
}

describe('discountApprovalService', () => {
    it('builds push message within 160 chars including cashier, amount, item and final total', () => {
        const msg = buildApprovalPushMessage({
            discountUsd: 5,
            totalUsd: 20,
            cashierName: 'Chailin',
            reasonLabel: 'Otro: Caja golpeada y cliente frecuente de hace años en la zona',
            items: [{ name: 'Cerveza Solera Retornable (Caja)' }],
        });
        expect(Array.from(msg).length).toBeLessThanOrEqual(160);
        expect(msg).toContain('-$5.00');
        expect(msg).toContain('Chailin');
        expect(msg).toContain('$20.00');
    });

    it('creates approval request in supervisor_commands (pending) and dispatches push via device_messages', async () => {
        const client = createMockSupabase({
            pairings: [{ monitor_device_id: 'MON-1' }],
        });
        const res = await createDiscountApprovalRequest({
            primaryDeviceId: 'POS-1',
            approvalHash: 'cart_abc123_1',
            cashierName: 'Chailin',
            subtotalUsd: 25,
            subtotalBs: 23489,
            totalUsd: 20,
            totalBs: 18791.2,
            discountUsd: 5,
            discountBs: 4697.8,
            reasonLabel: 'Producto con detalle',
            items: [{ name: 'Cerveza Solera', qty: 1, origUsd: 25, finalUsd: 20, priceChanged: true }],
            client,
        });
        expect(res.ok).toBe(true);
        expect(client._insertedCommands).toHaveLength(1);
        expect(client._insertedCommands[0].status).toBe('pending');
        expect(client._insertedCommands[0].payload.action).toBe(DISCOUNT_APPROVAL_REQUEST_ACTION);
        expect(client._insertedMessages).toHaveLength(1);
        expect(client._insertedMessages[0].sender_name).toBe('🔐 Aprobación Descuento');
    });

    it('keeps active and failed-by-old-tab requests visible, filtering out applied and already-decided ones', async () => {
        const now = Date.now();
        const client = createMockSupabase({
            commands: [
                {
                    id: 'row-active',
                    status: 'pending',
                    created_at: new Date(now - 5000).toISOString(),
                    payload: {
                        action: DISCOUNT_APPROVAL_REQUEST_ACTION,
                        requestId: 'req-active',
                        approvalHash: 'hash-1',
                        cashierName: 'Chailin',
                    },
                },
                {
                    id: 'row-failed-old-tab',
                    status: 'failed',
                    created_at: new Date(now - 6000).toISOString(),
                    payload: {
                        action: DISCOUNT_APPROVAL_REQUEST_ACTION,
                        requestId: 'req-old-tab',
                        approvalHash: 'hash-2',
                        cashierName: 'Chailin',
                    },
                },
                {
                    id: 'row-decided',
                    status: 'pending',
                    created_at: new Date(now - 10000).toISOString(),
                    payload: {
                        action: DISCOUNT_APPROVAL_REQUEST_ACTION,
                        requestId: 'req-decided',
                        approvalHash: 'hash-3',
                    },
                },
                {
                    id: 'row-decision',
                    status: 'pending',
                    created_at: new Date(now - 8000).toISOString(),
                    payload: {
                        action: DISCOUNT_APPROVAL_DECISION_ACTION,
                        requestId: 'req-decided',
                        decision: 'approved',
                    },
                },
                {
                    id: 'row-applied',
                    status: 'applied',
                    created_at: new Date(now - 400000).toISOString(),
                    payload: {
                        action: DISCOUNT_APPROVAL_REQUEST_ACTION,
                        requestId: 'req-applied',
                        approvalHash: 'hash-4',
                    },
                },
            ],
        });

        const list = await fetchPendingDiscountApprovals({
            primaryDeviceId: 'POS-1',
            client,
        });
        expect(list.map(i => i.requestId)).toEqual(['req-active', 'req-old-tab']);
    });

    it('submits supervisor decision as pending supervisor_command', async () => {
        const client = createMockSupabase();
        const res = await submitDiscountApprovalDecision({
            primaryDeviceId: 'POS-1',
            monitorDeviceId: 'MON-1',
            requestId: 'req-1',
            approvalHash: 'cart_abc',
            decision: 'approved',
            decidedBy: 'Luiggi',
            client,
        });
        expect(res.ok).toBe(true);
        expect(client._insertedCommands).toHaveLength(1);
        expect(client._insertedCommands[0].status).toBe('pending');
        expect(client._insertedCommands[0].payload.action).toBe(DISCOUNT_APPROVAL_DECISION_ACTION);
        expect(client._insertedCommands[0].payload.decision).toBe('approved');
    });
});
