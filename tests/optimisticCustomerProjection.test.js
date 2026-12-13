import { describe, it, expect } from 'vitest';
import {
    buildOptimisticCustomerOperation,
    projectCustomerWithOptimisticOp,
    reconcileOptimisticCustomerOps,
    OPTIMISTIC_APPLIED_GRACE_MS,
} from '../src/utils/optimisticCustomerProjection';
import { buildSupervisorCustomerTransaction } from '../src/utils/supervisorCustomerTransaction';

describe('Optimistic Customer Projection & Rollback (MonitorDeudasTab)', () => {
    const baseCustomer = { id: 'cli-26', code: 'CLI-00026', name: 'Mono', deuda: 7.51, favor: 0 };

    it('proyecta abono completo en Bs a deuda $0 al instante y espera snapshot canónico sin parpadeo', () => {
        const payload = buildSupervisorCustomerTransaction({
            customer: baseCustomer,
            type: 'ABONO',
            amount: '7615.44',
            currency: 'BS',
            bcvRate: 1014.04,
            paymentMethod: 'transferencia_bs',
            commandId: 'cmd-abono-1',
            recordId: 'rec-abono-1',
        });

        const op = buildOptimisticCustomerOperation({
            commandId: payload.commandId,
            customer: baseCustomer,
            kind: 'ABONO',
            payload,
            createdAt: 1000,
        });

        const projected = projectCustomerWithOptimisticOp(baseCustomer, op);
        expect(projected.deuda).toBe(0);
        expect(projected.favor).toBe(0);
        expect(projected._optimisticOp.label).toBe('Confirmando abono...');

        // Mientras el comando está pending, mantiene proyección
        const stepPending = reconcileOptimisticCustomerOps({
            pendingOps: { 'cli-26': op },
            allCloudCmds: [{ id: 'cmd-abono-1', status: 'pending' }],
            customers: [baseCustomer],
            now: 2000,
        });
        expect(stepPending.nextOps['cli-26']).toBeDefined();

        // Si el comando pasa a applied pero el snapshot aún trae 7.51, mantiene proyección (evita parpadeo)
        const stepAppliedStaleSnapshot = reconcileOptimisticCustomerOps({
            pendingOps: { 'cli-26': op },
            allCloudCmds: [{ id: 'cmd-abono-1', status: 'applied' }],
            customers: [baseCustomer],
            now: 3000,
        });
        expect(stepAppliedStaleSnapshot.nextOps['cli-26']).toBeDefined();
        expect(stepAppliedStaleSnapshot.nextOps['cli-26'].appliedAt).toBe(3000);

        // Cuando llega el snapshot canónico en $0, limpia y emite confirmación
        const stepConfirmed = reconcileOptimisticCustomerOps({
            pendingOps: stepAppliedStaleSnapshot.nextOps,
            allCloudCmds: [{ id: 'cmd-abono-1', status: 'applied' }],
            customers: [{ ...baseCustomer, deuda: 0, favor: 0 }],
            now: 4000,
        });
        expect(stepConfirmed.nextOps['cli-26']).toBeUndefined();
        expect(stepConfirmed.events).toHaveLength(1);
        expect(stepConfirmed.events[0].type).toBe('confirmed');
    });

    it('proyecta agregar deuda y revierte al estado anterior si la caja rechaza el comando', () => {
        const payload = buildSupervisorCustomerTransaction({
            customer: baseCustomer,
            type: 'CREDITO',
            amount: '2.49',
            currency: 'USD',
            bcvRate: 1000,
            commandId: 'cmd-cred-1',
            recordId: 'rec-cred-1',
        });

        const op = buildOptimisticCustomerOperation({
            commandId: payload.commandId,
            customer: baseCustomer,
            kind: 'CREDITO',
            payload,
            createdAt: 1000,
        });

        const projected = projectCustomerWithOptimisticOp(baseCustomer, op);
        expect(projected.deuda).toBe(10);

        const stepFailed = reconcileOptimisticCustomerOps({
            pendingOps: { 'cli-26': op },
            allCloudCmds: [{ id: 'cmd-cred-1', status: 'failed', error_reason: 'Caja cerrada' }],
            customers: [baseCustomer],
            now: 2500,
        });
        expect(stepFailed.nextOps['cli-26']).toBeUndefined();
        expect(stepFailed.events).toHaveLength(1);
        expect(stepFailed.events[0].type).toBe('reverted');
        expect(stepFailed.events[0].message).toContain('Caja cerrada');
    });

    it('proyecta reinicio a $0 y revierte si es cancelado', () => {
        const op = buildOptimisticCustomerOperation({
            commandId: 'cmd-reset-1',
            customer: baseCustomer,
            kind: 'RESET_ZERO',
            createdAt: 1000,
        });

        const projected = projectCustomerWithOptimisticOp(baseCustomer, op);
        expect(projected.deuda).toBe(0);
        expect(projected.favor).toBe(0);

        const stepCancelled = reconcileOptimisticCustomerOps({
            pendingOps: { 'cli-26': op },
            allCloudCmds: [{ id: 'cmd-reset-1', status: 'cancelled' }],
            customers: [baseCustomer],
            now: 2000,
        });
        expect(stepCancelled.nextOps['cli-26']).toBeUndefined();
        expect(stepCancelled.events[0].type).toBe('reverted');
    });

    it('Opción B en eliminar: mantiene cliente visible atenuado hasta que desaparece del snapshot o vence gracia, y revierte si falla', () => {
        const op = buildOptimisticCustomerOperation({
            commandId: 'cmd-del-1',
            customer: baseCustomer,
            kind: 'DELETE',
            createdAt: 1000,
        });

        const projected = projectCustomerWithOptimisticOp(baseCustomer, op);
        expect(projected.id).toBe('cli-26');
        expect(projected.deuda).toBe(7.51);
        expect(projected._optimisticOp.kind).toBe('DELETE');
        expect(projected._optimisticOp.label).toBe('Eliminando en caja...');

        // Si la caja falla, se limpia y el cliente queda normal otra vez
        const stepFailed = reconcileOptimisticCustomerOps({
            pendingOps: { 'cli-26': op },
            allCloudCmds: [{ id: 'cmd-del-1', status: 'failed', error_reason: 'Tiene venta activa' }],
            customers: [baseCustomer],
            now: 2000,
        });
        expect(stepFailed.nextOps['cli-26']).toBeUndefined();
        expect(stepFailed.events[0].type).toBe('reverted');

        // Si el cliente desaparece del snapshot canónico, se confirma inmediatamente
        const stepDeletedFromSnapshot = reconcileOptimisticCustomerOps({
            pendingOps: { 'cli-26': op },
            allCloudCmds: [{ id: 'cmd-del-1', status: 'applied' }],
            customers: [],
            now: 3000,
        });
        expect(stepDeletedFromSnapshot.nextOps['cli-26']).toBeUndefined();
        expect(stepDeletedFromSnapshot.events[0].type).toBe('confirmed');

        // Si applied pero snapshot tarda más que la ventana de gracia, no queda pegado
        const stepGrace = reconcileOptimisticCustomerOps({
            pendingOps: { 'cli-26': { ...op, appliedAt: 3000 } },
            allCloudCmds: [{ id: 'cmd-del-1', status: 'applied' }],
            customers: [baseCustomer],
            now: 3000 + OPTIMISTIC_APPLIED_GRACE_MS,
        });
        expect(stepGrace.nextOps['cli-26']).toBeUndefined();
        expect(stepGrace.events[0].type).toBe('confirmed');
    });
});
