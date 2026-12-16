import { describe, it, expect, beforeEach } from 'vitest';
import {
    evaluateRateDropGuard,
    applyRateDropDecisionLocal,
    saveRateDropGuardState,
    loadRateDropGuardState,
    buildRateDropPushMessage,
} from '../src/utils/rateDropGuard';

describe('rateDropGuard — Escudo contra bajada de tasa del día', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    it('inicializa sincronizado al primer arranque en modo automático', () => {
        const res = evaluateRateDropGuard(null, { rateMode: 'bcv', liveRate: 1013.59 });
        expect(res.effectiveRate).toBe(1013.59);
        expect(res.isHolding).toBe(false);
        expect(res.shouldNotify).toBe(false);
        expect(res.nextState.floorRate).toBe(1013.59);
        expect(res.nextState.status).toBe('synced');
    });

    it('sube automáticamente si la tasa del mercado sube', () => {
        const init = evaluateRateDropGuard(null, { rateMode: 'bcv', liveRate: 1000 }).nextState;
        const up = evaluateRateDropGuard(init, { rateMode: 'bcv', liveRate: 1020 });
        expect(up.effectiveRate).toBe(1020);
        expect(up.isHolding).toBe(false);
        expect(up.shouldNotify).toBe(false);
        expect(up.nextState.floorRate).toBe(1020);
    });

    it('no dispara alerta si la bajada es menor a 0.50 Bs y menor a 0.5%', () => {
        const init = evaluateRateDropGuard(null, { rateMode: 'bcv', liveRate: 1000 }).nextState;
        const tiny = evaluateRateDropGuard(init, { rateMode: 'bcv', liveRate: 999.7 });
        expect(tiny.isHolding).toBe(false);
        expect(tiny.shouldNotify).toBe(false);
        expect(tiny.effectiveRate).toBe(999.7);
    });

    it('mantiene el piso protegido y notifica al Supervisor al bajar >= 0.50 Bs', () => {
        const init = evaluateRateDropGuard(null, { rateMode: 'bcv', liveRate: 1013.59 }).nextState;
        const drop = evaluateRateDropGuard(init, { rateMode: 'bcv', liveRate: 990.0 });
        expect(drop.isHolding).toBe(true);
        expect(drop.shouldNotify).toBe(true);
        expect(drop.effectiveRate).toBe(1013.59);
        expect(drop.nextState.floorRate).toBe(1013.59);
        expect(drop.nextState.liveRate).toBe(990.0);
        expect(drop.nextState.dropBs).toBe(23.59);
        expect(drop.nextState.status).toBe('holding');
        expect(drop.nextState.decision).toBe('pending');
    });

    it('no repite alertas si el mercado sigue en la misma tasa baja', () => {
        const init = evaluateRateDropGuard(null, { rateMode: 'bcv', liveRate: 1013.59 }).nextState;
        const drop1 = evaluateRateDropGuard(init, { rateMode: 'bcv', liveRate: 990.0 });
        const drop2 = evaluateRateDropGuard(drop1.nextState, { rateMode: 'bcv', liveRate: 990.0 });
        expect(drop2.isHolding).toBe(true);
        expect(drop2.shouldNotify).toBe(false);
        expect(drop2.effectiveRate).toBe(1013.59);
    });

    it('al elegir Mantener conserva el piso sin volver a molestar y retoma sola al volver a subir', () => {
        const init = evaluateRateDropGuard(null, { rateMode: 'bcv', liveRate: 1013.59 }).nextState;
        const drop = evaluateRateDropGuard(init, { rateMode: 'bcv', liveRate: 990.0 });
        saveRateDropGuardState(drop.nextState);

        const kept = applyRateDropDecisionLocal({ decision: 'keep', targetRate: 1013.59, decidedBy: 'Supervisor' });
        expect(kept.decision).toBe('kept');
        expect(kept.floorRate).toBe(1013.59);

        // Baja aún más: sigue protegida en 1013.59 sin volver a molestar porque eligió Mantener
        const lowerStill = evaluateRateDropGuard(kept, { rateMode: 'bcv', liveRate: 980.0 });
        expect(lowerStill.effectiveRate).toBe(1013.59);
        expect(lowerStill.shouldNotify).toBe(false);

        // Vuelve a subir por encima del piso: retoma sincronización automáticamente
        const resumed = evaluateRateDropGuard(lowerStill.nextState, { rateMode: 'bcv', liveRate: 1015.0 });
        expect(resumed.resumedSync).toBe(true);
        expect(resumed.isHolding).toBe(false);
        expect(resumed.effectiveRate).toBe(1015.0);
        expect(resumed.nextState.status).toBe('synced');
        expect(resumed.nextState.floorRate).toBe(1015.0);
    });

    it('al elegir Bajar actualiza el piso a la nueva tasa y vuelve a sincronizado', () => {
        const init = evaluateRateDropGuard(null, { rateMode: 'bcv', liveRate: 1013.59 }).nextState;
        const drop = evaluateRateDropGuard(init, { rateMode: 'bcv', liveRate: 990.0 });
        saveRateDropGuardState(drop.nextState);

        const lowered = applyRateDropDecisionLocal({ decision: 'lower', targetRate: 990.0, decidedBy: 'Supervisor' });
        expect(lowered.status).toBe('synced');
        expect(lowered.floorRate).toBe(990.0);
        expect(loadRateDropGuardState().floorRate).toBe(990.0);

        const nextEval = evaluateRateDropGuard(lowered, { rateMode: 'bcv', liveRate: 990.0 });
        expect(nextEval.effectiveRate).toBe(990.0);
        expect(nextEval.isHolding).toBe(false);
    });

    it('no interfiere en modo manual y resetea el escudo al cambiar de modo', () => {
        const init = evaluateRateDropGuard(null, { rateMode: 'bcv', liveRate: 1013.59 }).nextState;
        const manual = evaluateRateDropGuard(init, { rateMode: 'manual', liveRate: 950.0 });
        expect(manual.effectiveRate).toBe(950.0);
        expect(manual.nextState).toBeNull();

        const switched = evaluateRateDropGuard(init, { rateMode: 'usdt', liveRate: 980.0 });
        expect(switched.effectiveRate).toBe(980.0);
        expect(switched.isHolding).toBe(false);
        expect(switched.nextState.rateMode).toBe('usdt');
    });

    it('construye mensaje push <= 160 caracteres', () => {
        const msg = buildRateDropPushMessage({ rateMode: 'bcv', floorRate: 1013.59, liveRate: 990, dropBs: 23.59 });
        expect(msg.length).toBeLessThanOrEqual(160);
        expect(msg).toContain('1013.59');
        expect(msg).toContain('990.00');
    });
});
