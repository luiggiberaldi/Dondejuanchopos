import { describe, it, expect, beforeEach } from 'vitest';
import {
    enqueueAndSendDiscountAlert,
    flushPendingDiscountAlerts,
    PENDING_DISCOUNT_ALERTS_KEY,
} from '../src/utils/discountAlertPush';

function createMockCloud({ failFirst = false, errorCode = null } = {}) {
    const inserts = [];
    let calls = 0;
    return {
        inserts,
        from(table) {
            expect(table).toBe('device_messages');
            return {
                insert: async (row) => {
                    calls++;
                    if (failFirst && calls === 1) {
                        return { error: { message: 'network timeout', code: errorCode || 'ECONNRESET' } };
                    }
                    inserts.push(row);
                    return { error: null };
                },
            };
        },
    };
}

describe('discountAlertPush', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it('skips sales without discount', async () => {
        const client = createMockCloud();
        const res = await enqueueAndSendDiscountAlert(
            { id: 's1', discountAmountUsd: 0 },
            { primaryDeviceId: 'PDA-1', client }
        );
        expect(res.sent).toBe(false);
        expect(res.skipped).toBe('no_discount');
        expect(client.inserts).toHaveLength(0);
    });

    it('sends immediate device_messages alert for any discount', async () => {
        const client = createMockCloud();
        const res = await enqueueAndSendDiscountAlert(
            {
                id: 's2',
                saleNumber: 855,
                discountAmountUsd: 0.25,
                totalUsd: 4.75,
                cartSubtotalUsd: 5.0,
                discountAppliedBy: 'Chailin',
                discountReasonLabel: 'Redondeo / sencillo',
            },
            { primaryDeviceId: 'PDA-1', client }
        );
        expect(res.sent).toBe(true);
        expect(client.inserts).toHaveLength(1);
        expect(client.inserts[0].sender_role).toBe('pos');
        expect(client.inserts[0].sender_name).toContain('Descuento');
        expect(client.inserts[0].message).toContain('-$0.25');
        expect(client.inserts[0].message).toContain('#855');
    });

    it('queues alert on failure and flushes it when connection returns', async () => {
        const client = createMockCloud({ failFirst: true });
        const sale = {
            id: 's3',
            saleNumber: 856,
            discountAmountUsd: 1.0,
            totalUsd: 9.0,
            cartSubtotalUsd: 10.0,
            discountAppliedBy: 'Chailin',
            discountReasonLabel: 'Cliente frecuente',
            timestamp: '2026-12-15T18:22:00.000Z',
        };

        const first = await enqueueAndSendDiscountAlert(sale, { primaryDeviceId: 'PDA-1', client });
        expect(first.sent).toBe(false);
        expect(first.queued).toBe(true);
        expect(JSON.parse(localStorage.getItem(PENDING_DISCOUNT_ALERTS_KEY))).toHaveLength(1);

        const flush = await flushPendingDiscountAlerts({ client });
        expect(flush.flushed).toBe(1);
        expect(flush.remaining).toBe(0);
        expect(client.inserts).toHaveLength(1);
        expect(client.inserts[0].message).toContain('#856');
    });
});
