import { describe, it, expect } from 'vitest';
import { normalizeProductName, findPotentialDuplicateProducts } from '../src/utils/productDuplicateDetector';

const CATALOG = [
    { id: '1', name: 'Kesitos 25gr', priceUsd: 0.75, stock: 12 },
    { id: '2', name: 'Kesitos 85gr', priceUsd: 1.69, stock: 5 },
    { id: '3', name: 'Tosinetikas original 40gr', priceUsd: 1.66, stock: 6 },
    { id: '4', name: 'Chiskesitos 145gr', priceUsd: 2.57, stock: 20 },
    { id: '5', name: 'Chicharronson criollo 25gr', priceUsd: 1.68, stock: 12 },
    { id: '6', name: 'Snachos 42gr', priceUsd: 1.25, stock: 12 },
    { id: '7', name: 'Pepsi 2 Litros', priceUsd: 1.92, stock: 40 },
];

describe('productDuplicateDetector', () => {
    it('normaliza tildes, mayúsculas y unidades comunes de bodega', () => {
        expect(normalizeProductName('  Kesitos 25 grs ')).toBe('kesitos 25g');
        expect(normalizeProductName('Pepsi 2 Litros')).toBe('pepsi 2l');
        expect(normalizeProductName('Chicharrón 25 gramos')).toBe('chicharron 25g');
    });

    it('detecta duplicado exacto aunque cambie formato de unidad o mayúsculas', () => {
        const res = findPotentialDuplicateProducts('kesitos 25 grs', CATALOG);
        expect(res.hasWarning).toBe(true);
        expect(res.exact?.id).toBe('1');
        expect(res.matches[0].level).toBe('exact');
    });

    it('NO marca falso positivo entre presentaciones de distinto tamaño', () => {
        const res = findPotentialDuplicateProducts('Kesitos 145gr', [CATALOG[0], CATALOG[1]]);
        expect(res.hasWarning).toBe(false);

        const pepsi = findPotentialDuplicateProducts('Pepsi 1.5L', [CATALOG[6]]);
        expect(pepsi.hasWarning).toBe(false);
    });

    it('detecta errores de tipeo reales de la bodega como productos similares', () => {
        expect(findPotentialDuplicateProducts('Tocineta original 40gr', CATALOG).matches[0]?.product.id).toBe('3');
        expect(findPotentialDuplicateProducts('Chia kesitos 145gr', CATALOG).matches[0]?.product.id).toBe('4');
        expect(findPotentialDuplicateProducts('Chicharrón son criollo', CATALOG).matches[0]?.product.id).toBe('5');
        expect(findPotentialDuplicateProducts('Nachos 42 grs', CATALOG).matches[0]?.product.id).toBe('6');
    });

    it('respeta excludeId al editar el mismo producto', () => {
        const res = findPotentialDuplicateProducts('Kesitos 25gr', CATALOG, { excludeId: '1' });
        expect(res.hasWarning).toBe(false);
    });
});
