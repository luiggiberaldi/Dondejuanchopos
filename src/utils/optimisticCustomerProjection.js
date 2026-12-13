import { applySupervisorCustomerTransaction } from './supervisorCustomerTransaction';

export const OPTIMISTIC_CUSTOMER_OP_TTL_MS = 20 * 60 * 1000;
export const OPTIMISTIC_APPLIED_GRACE_MS = 12 * 1000;

export function buildOptimisticCustomerOperation({
    commandId,
    customer,
    kind,
    payload = null,
    createdAt = Date.now(),
}) {
    if (!commandId || !customer?.id) return null;

    const baselineDeuda = Number(customer.deuda) || 0;
    const baselineFavor = Number(customer.favor) || 0;

    if (kind === 'DELETE') {
        return {
            commandId,
            customerId: customer.id,
            kind: 'DELETE',
            label: 'Eliminando en caja...',
            successMessage: 'La caja confirmó la eliminación del cliente.',
            failurePrefix: 'La caja no eliminó el cliente',
            baselineDeuda,
            baselineFavor,
            expectedDeuda: baselineDeuda,
            expectedFavor: baselineFavor,
            createdAt,
            appliedAt: null,
        };
    }

    if (kind === 'RESET_ZERO') {
        return {
            commandId,
            customerId: customer.id,
            kind: 'RESET_ZERO',
            label: 'Confirmando saldo en $0...',
            successMessage: 'La caja confirmó el reinicio de saldo a $0.',
            failurePrefix: 'La caja no reinició el saldo',
            baselineDeuda,
            baselineFavor,
            expectedDeuda: 0,
            expectedFavor: 0,
            createdAt,
            appliedAt: null,
        };
    }

    if (kind === 'ABONO' || kind === 'CREDITO') {
        const projected = applySupervisorCustomerTransaction(customer, payload);
        return {
            commandId,
            customerId: customer.id,
            kind,
            label: kind === 'ABONO' ? 'Confirmando abono...' : 'Confirmando deuda...',
            successMessage: kind === 'ABONO'
                ? 'La caja confirmó el abono.'
                : 'La caja confirmó la deuda agregada.',
            failurePrefix: kind === 'ABONO'
                ? 'La caja rechazó el abono'
                : 'La caja rechazó la deuda',
            baselineDeuda,
            baselineFavor,
            expectedDeuda: Number(projected.deuda) || 0,
            expectedFavor: Number(projected.favor) || 0,
            createdAt,
            appliedAt: null,
        };
    }

    return null;
}

export function projectCustomerWithOptimisticOp(customer, op) {
    if (!customer || !op) return customer;

    if (op.kind === 'DELETE') {
        return {
            ...customer,
            _optimisticOp: op,
        };
    }

    return {
        ...customer,
        deuda: op.expectedDeuda,
        favor: op.expectedFavor,
        _optimisticOp: op,
    };
}

export function reconcileOptimisticCustomerOps({
    pendingOps = {},
    allCloudCmds = [],
    customers = [],
    now = Date.now(),
}) {
    const nextOps = { ...pendingOps };
    const events = [];
    let changed = false;

    const commandsById = new Map(
        (Array.isArray(allCloudCmds) ? allCloudCmds : []).map(cmd => [cmd.id, cmd])
    );
    const customersById = new Map(
        (Array.isArray(customers) ? customers : []).map(c => [c.id, c])
    );

    for (const [customerId, op] of Object.entries(pendingOps)) {
        if (!op) {
            delete nextOps[customerId];
            changed = true;
            continue;
        }

        // TTL safety net so an orphaned pending entry can never stick forever
        if (Number.isFinite(op.createdAt) && (now - op.createdAt) > OPTIMISTIC_CUSTOMER_OP_TTL_MS) {
            delete nextOps[customerId];
            changed = true;
            continue;
        }

        const command = commandsById.get(op.commandId);
        const canonicalCustomer = customersById.get(customerId);

        // If a delete op was queued and the customer already vanished from canonical snapshot
        if (op.kind === 'DELETE' && !canonicalCustomer) {
            delete nextOps[customerId];
            changed = true;
            events.push({
                type: 'confirmed',
                commandId: op.commandId,
                message: op.successMessage,
            });
            continue;
        }

        if (!command || command.status === 'pending') {
            continue;
        }

        if (['failed', 'cancelled'].includes(command.status)) {
            delete nextOps[customerId];
            changed = true;
            events.push({
                type: 'reverted',
                commandId: op.commandId,
                message: `${op.failurePrefix}: ${command.error_reason || 'operación rechazada'}. Se restauró el estado anterior.`,
            });
            continue;
        }

        if (['applied', 'applied_with_warnings'].includes(command.status)) {
            if (op.kind === 'DELETE') {
                // Keep dimmed "Eliminando en caja..." until canonical list drops the customer
                // (or grace period expires so it never hangs forever).
                const appliedAt = op.appliedAt || now;
                if (!op.appliedAt) {
                    nextOps[customerId] = { ...op, appliedAt };
                    changed = true;
                }
                if ((now - appliedAt) >= OPTIMISTIC_APPLIED_GRACE_MS) {
                    delete nextOps[customerId];
                    changed = true;
                    events.push({
                        type: 'confirmed',
                        commandId: op.commandId,
                        message: op.successMessage,
                    });
                }
                continue;
            }

            // Balance operations (ABONO, CREDITO, RESET_ZERO):
            // Wait until the canonical customer snapshot reflects the new balance (prevents flicker back to old value).
            const canonicalDeuda = Number(canonicalCustomer?.deuda) || 0;
            const canonicalFavor = Number(canonicalCustomer?.favor) || 0;
            const matchesExpected =
                Math.abs(canonicalDeuda - op.expectedDeuda) <= 0.01 &&
                Math.abs(canonicalFavor - op.expectedFavor) <= 0.01;
            const divergedFromBaseline =
                Math.abs(canonicalDeuda - op.baselineDeuda) > 0.01 ||
                Math.abs(canonicalFavor - op.baselineFavor) > 0.01;
            const appliedAt = op.appliedAt || now;

            if (!canonicalCustomer || matchesExpected || divergedFromBaseline || (now - appliedAt) >= OPTIMISTIC_APPLIED_GRACE_MS) {
                delete nextOps[customerId];
                changed = true;
                events.push({
                    type: 'confirmed',
                    commandId: op.commandId,
                    message: op.successMessage,
                });
            } else if (!op.appliedAt) {
                nextOps[customerId] = { ...op, appliedAt };
                changed = true;
            }
        }
    }

    return { nextOps, events, changed };
}
