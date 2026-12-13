import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import MonitorCierresTab from '../src/components/Monitor/MonitorCierresTab';

const DummyIcon = () => null;

function buildProps(overrides = {}) {
    const latest = {
        cierreId: 1797134352205,
        cierreNumber: 119,
        timestamp: new Date().toISOString(),
        totalUsd: 10,
        totalBs: 10000,
        cashier: { nombre: 'Luis Medina' },
        reconData: { expectedUsd: 10, declaredUsd: 10, expectedBs: 1000, declaredBs: 1000 },
        paymentBreakdown: [
            ['punto_venta', { totalUsd: 10, totalBs: 10000, count: 2, label: 'Punto de Venta' }],
            ['custom_transfer', { totalUsd: 10, totalBs: 10000, count: 1, label: 'Transferencia' }],
        ],
        sales: [],
    };
    const olderWithDiff = {
        cierreId: 1797049741709,
        cierreNumber: 118,
        timestamp: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
        totalUsd: 50,
        totalBs: 50000,
        cashier: { nombre: 'Chailin' },
        reconData: { expectedUsd: 50, declaredUsd: 40, expectedBs: 1000, declaredBs: 1000 },
        paymentBreakdown: [],
        sales: [],
    };

    return {
        AlertTriangle: DummyIcon,
        ChevronRight: DummyIcon,
        Download: DummyIcon,
        RotateCcw: DummyIcon,
        ShieldCheck: DummyIcon,
        Unlock: DummyIcon,
        exportingCierreId: null,
        formatBs: v => String(v),
        formatTime: () => '10:00',
        getFormattedPaymentMethod: () => 'Efectivo',
        getFormattedSaleCode: () => '#1',
        getMethodIcon: () => DummyIcon,
        getPaymentBadgeStyle: () => '',
        getSaleChangeDetails: () => ({ changeUsd: 0, changeBs: 0, hasChange: false }),
        handleDownloadCierrePDF: vi.fn(),
        handleReopenRemoteShift: vi.fn(),
        registerCloses: [latest, olderWithDiff],
        selectedCierreId: latest.cierreId,
        setSelectedCierreId: vi.fn(),
        setSelectedSaleDetail: vi.fn(),
        shiftStatusInfo: { isOpen: false },
        triggerHaptic: vi.fn(),
        ...overrides,
    };
}

describe('MonitorCierresTab UX quick wins', () => {
    it('muestra estado Cuadrado/Diferencia en la lista y filtra por Con diferencia', () => {
        const props = buildProps();
        render(<MonitorCierresTab {...props} />);

        expect(screen.getAllByText('Cuadrado').length).toBeGreaterThan(0);
        expect(screen.getAllByText('Diferencia').length).toBeGreaterThan(0);
        expect(screen.getAllByText(/Luis Medina/).length).toBeGreaterThan(0);
        expect(screen.getByText(/Chailin/)).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: /Con diferencia/i }));
        expect(screen.getByText('Cierre #118')).toBeTruthy();
        expect(screen.getByText(/Historial de Cierres \(1\)/)).toBeTruthy();
    });

    it('protege Reabrir Turno con confirmación explícita y lo oculta en cierres viejos', () => {
        const props = buildProps();
        const { rerender } = render(<MonitorCierresTab {...props} />);

        // En el último cierre (#119) aparece Reabrir Turno, pero NO llama directo al handler
        fireEvent.click(screen.getByRole('button', { name: /Reabrir Turno/i }));
        expect(props.handleReopenRemoteShift).not.toHaveBeenCalled();
        expect(screen.getByText(/¿Reabrir Cierre #119\?/i)).toBeTruthy();

        // Al confirmar explícitamente sí envía la orden
        fireEvent.click(screen.getByRole('button', { name: /Sí, reabrir turno/i }));
        expect(props.handleReopenRemoteShift).toHaveBeenCalledWith(1797134352205);

        // En un cierre viejo (#118) NO debe mostrarse Reabrir Turno
        rerender(<MonitorCierresTab {...props} selectedCierreId={1797049741709} />);
        expect(screen.queryByRole('button', { name: /Reabrir Turno/i })).toBeNull();
    });

    it('calcula porcentajes del desglose sobre total bruto (50% cada uno) y usa "cobro/cobros"', () => {
        const props = buildProps();
        render(<MonitorCierresTab {...props} />);

        expect(screen.getByText('2 cobros • 50%')).toBeTruthy();
        expect(screen.getByText('1 cobro • 50%')).toBeTruthy();
    });
});
