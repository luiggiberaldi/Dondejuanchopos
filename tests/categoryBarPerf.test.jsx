import React, { useCallback, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import CategoryBar from '../src/components/Sales/CategoryBar';
import * as categoriesConfig from '../src/config/categories';

const SAMPLE_PRODUCTS = [
    { id: 'p1', name: 'Harina PAN', category: 'viveres', priceUsd: 1.5, stock: 10 },
    { id: 'p2', name: 'Arroz Mary', category: 'viveres', priceUsd: 1.8, stock: 5 },
    { id: 'p3', name: 'Malta 250ml', category: 'bebidas', priceUsd: 0.9, stock: 24 },
];

const SAMPLE_CATEGORIES = [
    { id: 'todos', label: 'Todos', color: 'emerald' },
    { id: 'viveres', label: 'Víveres', color: 'amber' },
    { id: 'bebidas', label: 'Bebidas', color: 'blue' },
    { id: 'vacia', label: 'Categoría Vacía', color: 'slate' },
];

describe('v1.2.5 — CategoryBar O(N) y React.memo', () => {
    it('calcula conteos exactos por categoría y oculta categorías sin productos', () => {
        const { queryByText } = render(
            <CategoryBar
                selectedCategory="todos"
                setSelectedCategory={vi.fn()}
                filteredByCategory={SAMPLE_PRODUCTS}
                addToCart={vi.fn()}
                triggerHaptic={vi.fn()}
                searchTerm=""
                onOpenCustomAmount={vi.fn()}
                products={SAMPLE_PRODUCTS}
                copEnabled={false}
                copPrimary={false}
                tasaCop={0}
                effectiveRate={1000}
                categories={SAMPLE_CATEGORIES}
                onClearCart={vi.fn()}
                onOpenHelp={vi.fn()}
            />,
        );

        expect(queryByText('Todos')).toBeTruthy();
        expect(queryByText('· 3')).toBeTruthy();
        expect(queryByText('Víveres')).toBeTruthy();
        expect(queryByText('· 2')).toBeTruthy();
        expect(queryByText('Bebidas')).toBeTruthy();
        expect(queryByText('· 1')).toBeTruthy();
        expect(queryByText('Categoría Vacía')).toBeNull();
    });

    it('NO re-renderiza cuando el padre actualiza estado del carrito sin cambiar props de CategoryBar', () => {
        expect(CategoryBar.$$typeof).toBe(Symbol.for('react.memo'));
        const iconSpy = vi.spyOn(categoriesConfig, 'getCategoryIcon');

        function Harness() {
            const [cartClicks, setCartClicks] = useState(0);
            const setSelectedCategory = useCallback(() => {}, []);
            const addToCart = useCallback(() => setCartClicks((n) => n + 1), []);
            const triggerHaptic = useCallback(() => {}, []);
            const onOpenCustomAmount = useCallback(() => {}, []);
            const onClearCart = useCallback(() => {}, []);
            const onOpenHelp = useCallback(() => {}, []);

            return (
                <div>
                    <button type="button" data-testid="bump-cart" onClick={() => setCartClicks((n) => n + 1)}>
                        Cart: {cartClicks}
                    </button>
                    <CategoryBar
                        selectedCategory="todos"
                        setSelectedCategory={setSelectedCategory}
                        filteredByCategory={SAMPLE_PRODUCTS}
                        addToCart={addToCart}
                        triggerHaptic={triggerHaptic}
                        searchTerm=""
                        onOpenCustomAmount={onOpenCustomAmount}
                        products={SAMPLE_PRODUCTS}
                        copEnabled={false}
                        copPrimary={false}
                        tasaCop={0}
                        effectiveRate={1000}
                        categories={SAMPLE_CATEGORIES}
                        onClearCart={onClearCart}
                        onOpenHelp={onOpenHelp}
                    />
                </div>
            );
        }

        const { getByTestId } = render(<Harness />);
        const callsAfterMount = iconSpy.mock.calls.length;
        expect(callsAfterMount).toBeGreaterThan(0);

        fireEvent.click(getByTestId('bump-cart'));
        fireEvent.click(getByTestId('bump-cart'));
        fireEvent.click(getByTestId('bump-cart'));

        expect(iconSpy.mock.calls.length).toBe(callsAfterMount);
        iconSpy.mockRestore();
    });
});
