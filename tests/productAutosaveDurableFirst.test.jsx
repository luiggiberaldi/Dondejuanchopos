import { act, createElement, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { it, expect, vi, beforeEach, afterEach } from 'vitest';

// Regresión Causa #2 (CASO-SYNC-PRECIOS-CERVEZAS-SUPERVISOR-23102026):
// el autoguardado de ProductContext escribía con clausuras stale capturadas
// antes del heal del comando del supervisor y revertía precios/auditoría.
// Fix B: merge durable-first cuando durable.updatedAt es estrictamente más
// nuevo, y lastOperationId siempre desde durable (recibo de comando).
const m = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(), toast: vi.fn(), context: null }));
vi.mock('../src/utils/storageService', () => ({ storageService: { getItem: m.read, setItem: m.write, removeItem: vi.fn() } }));
vi.mock('../src/hooks/useCloudSync', () => ({ pushLocalSync: vi.fn(), queueCloudSync: vi.fn() }));
vi.mock('../src/services/inventoryOperationService', () => ({ recoverPendingInventoryOperations: vi.fn() }));
vi.mock('../src/services/employeeService', () => ({ recoverPendingEmployeeOperations: vi.fn() }));
vi.mock('../src/components/Toast', () => ({ showToast: m.toast }));
import { ProductProvider, useProductContext } from '../src/context/ProductContext';

// Huella forense real del caso (producto Zulia): precios y updatedAt viejos
// (2026-10-10) junto a stockUpdatedAt fresco = firma del autoguardado.
const STALE = {
    id: 'p1', name: 'Zulia', stock: 5,
    priceUsd: 3.5, priceUsdt: 3.5, boxPriceBs: 25480, boxPriceBsManual: 25480,
    updatedAt: '2026-10-10T00:34:13.091Z',
    updatedByName: 'cliente', updatedByRole: 'CAJA',
    lastOperationId: 'cmd-1',
    stockUpdatedAt: '2026-10-24T01:51:16.000Z',
};
// Estado reparado por el comando del supervisor (heal escrito en IndexedDB).
const HEALED = {
    ...STALE,
    stock: 4,
    priceUsd: 3.8, priceUsdt: 3.8, boxPriceBs: 27230, boxPriceBsManual: 27230,
    updatedAt: '2026-10-24T22:33:28.805Z',
    updatedByName: 'mon_o7v9vj2u8v_mxiv7cky', updatedByRole: 'SUPERVISOR',
    lastOperationId: 'cmd-2',
    stockUpdatedAt: '2026-10-24T22:33:28.805Z',
};

function Probe() { const context = useProductContext(); useEffect(() => { m.context = context; }); return null; }
let root, host, durable;

beforeEach(() => {
    localStorage.clear(); vi.clearAllMocks(); vi.useFakeTimers(); globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    durable = [];
    m.read.mockImplementation(async (key, fallback) => (key === 'bodega_products_v1' ? durable : fallback));
    m.write.mockResolvedValue(undefined);
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); delete globalThis.IS_REACT_ACT_ENVIRONMENT; });

async function mount() {
    await act(async () => root.render(createElement(ProductProvider, { rates: { bcv: { price: 100 } } }, createElement(Probe))));
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(m.context.isLoadingProducts).toBe(false);
}
function lastProductsWrite() {
    const calls = m.write.mock.calls.filter(([key]) => key === 'bodega_products_v1');
    expect(calls.length).toBeGreaterThan(0);
    return calls[calls.length - 1][1];
}

it('la clausura stale no revierte el heal: durable más nuevo manda completo (Fix B, Causa #2)', async () => {
    durable = [structuredClone(STALE)];
    await mount();
    // El heal del comando ya escribió IndexedDB, pero la memoria React quedó
    // stale (gap persistProductsSnapshot → dispatch). Se dispara el autoguardado
    // con la clausura vieja — exactamente la escritura culpable del caso.
    durable = [structuredClone(HEALED)];
    await act(async () => { m.context.setProducts([structuredClone(STALE)]); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });

    const written = lastProductsWrite()[0];
    expect(written).toMatchObject({
        priceUsd: 3.8, priceUsdt: 3.8, boxPriceBs: 27230, boxPriceBsManual: 27230,
        updatedAt: '2026-10-24T22:33:28.805Z',
        updatedByName: 'mon_o7v9vj2u8v_mxiv7cky', updatedByRole: 'SUPERVISOR',
        lastOperationId: 'cmd-2', stock: 4,
    });
    expect(written.priceUsd).not.toBe(3.5);
    expect(written.updatedAt).not.toBe('2026-10-10T00:34:13.091Z');
});

it('con marcas iguales la memoria gana: solo durable ESTRICTAMENTE más nuevo invierte la prioridad', async () => {
    durable = [{ ...structuredClone(STALE), name: 'DURABLE' }];
    await mount();
    await act(async () => { m.context.setProducts([{ ...structuredClone(STALE), name: 'MEM' }]); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(lastProductsWrite()[0].name).toBe('MEM');
});

it('lastOperationId se preserva desde durable aunque la memoria sea más nueva (Fix B3)', async () => {
    durable = [structuredClone(HEALED)];
    await mount();
    // Edición local posterior (updatedAt más nuevo) que arrastra un recibo viejo:
    // sin protección, el autoguardado destruía el recibo del comando aplicado y
    // el Monitor dejaba el cambio «en confirmación» para siempre.
    const memoryRow = { ...structuredClone(HEALED), name: 'Zulia Editada', lastOperationId: 'cmd-1', updatedAt: '2026-10-24T22:50:00.000Z' };
    await act(async () => { m.context.setProducts([memoryRow]); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });

    const written = lastProductsWrite()[0];
    expect(written.name).toBe('Zulia Editada');
    expect(written.priceUsd).toBe(3.8);
    expect(written.lastOperationId).toBe('cmd-2');
});

it('producto legado sin updatedAt en memoria NO revierte un edit remoto con updatedAt (caso Doritos Pequeño)', async () => {
    const LEGACY = { id: 'p58', name: 'Doritos Pequeño', stock: 0, priceUsd: 1.7, priceUsdt: 1.7 };
    const REMOTE_EDITED = {
        ...LEGACY,
        name: 'Doritos flamengo Pequeño 42 gr',
        priceUsd: 1.700413,
        priceUsdt: 1.700413,
        updatedAt: '2026-12-08T19:43:45.199Z',
        updatedByRole: 'SUPERVISOR',
        lastOperationId: 'a35e4e78',
    };
    durable = [structuredClone(LEGACY)];
    await mount();

    durable = [structuredClone(REMOTE_EDITED)];
    await act(async () => { m.context.setProducts([structuredClone(LEGACY)]); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });

    const written = lastProductsWrite()[0];
    expect(written.name).toBe('Doritos flamengo Pequeño 42 gr');
    expect(written.priceUsd).toBe(1.700413);
    expect(written.updatedAt).toBe('2026-12-08T19:43:45.199Z');
    expect(written.lastOperationId).toBe('a35e4e78');
});

it('CASO 22-12-2026 (Lata solera grande): un setProducts con lista vieja tras el alta remota NO borra el producto de IndexedDB', async () => {
    const P1 = { ...structuredClone(STALE), id: 'p1', name: 'Zulia' };
    const ADDED = {
        id: 'solera-grande', name: 'Lata solera grande', stock: 48, priceUsd: 1.67453,
        createdAt: '2026-12-22T18:08:41.000Z', updatedAt: '2026-12-22T18:08:41.000Z',
        createdBy: 'SUPERVISOR_REMOTO', lastOperationId: 'b1705072',
    };
    durable = [structuredClone(P1)];
    await mount();
    m.write.mockClear();

    // 1) El comando `add` del Supervisor persiste en IndexedDB y la caja hidrata la memoria.
    durable = [structuredClone(P1), structuredClone(ADDED)];
    await act(async () => {
        window.dispatchEvent(new CustomEvent('supervisor_inventory_applied', {
            detail: { action: 'add', productName: ADDED.name, updatedProducts: structuredClone(durable) },
        }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });

    // 2) Una recarga de pantalla (useSalesData/checkout) entrega una lectura tomada ANTES del alta.
    await act(async () => { m.context.setProducts([structuredClone(P1)]); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });

    const writes = m.write.mock.calls.filter(([key]) => key === 'bodega_products_v1');
    for (const [, value] of writes) {
        expect(value.map(p => p.id)).toContain('solera-grande');
    }
    // La memoria vuelve a mostrar el producto (la caja lo puede vender sin recargar).
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(m.context.products.map(p => p.id)).toContain('solera-grande');
});

it('autoguardado con clausura stale NO borra un producto recién agregado remotamente, y un borrado local (ya escrito en IndexedDB) se respeta', async () => {
    const EXISTING = { ...structuredClone(STALE), id: 'p1', name: 'Zulia' };
    const SECOND = { ...structuredClone(STALE), id: 'p2', name: 'Polar' };
    const REMOTE_ADDED = {
        id: 'belvita-1',
        name: 'Galleta belvita hony',
        stock: 18,
        priceUsd: 0.688028,
        createdAt: '2026-12-08T19:27:27.000Z',
        updatedAt: '2026-12-08T19:27:27.000Z',
        createdBy: 'SUPERVISOR_REMOTO',
        lastOperationId: 'cmd-add-belvita',
    };

    durable = [structuredClone(EXISTING), structuredClone(SECOND)];
    await mount();

    // Un comando remoto `add` inserta `belvita-1` en IndexedDB mientras la PC borra `p2` localmente.
    // Todo borrado local real (ProductsView.confirmDelete) escribe IndexedDB bajo pos_write_lock,
    // por eso `p2` ya no está en durable; el autoguardado jamás infiere borrados desde la memoria.
    durable = [structuredClone(EXISTING), structuredClone(REMOTE_ADDED)];
    await act(async () => { m.context.setProducts([structuredClone(EXISTING)]); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });

    const written = lastProductsWrite();
    const ids = written.map(p => p.id);
    expect(ids).toContain('p1');
    expect(ids).toContain('belvita-1'); // Preservado (nunca estuvo en memoria React)
    expect(ids).not.toContain('p2');    // Borrado local respetado (sí estuvo en memoria React)
});

it('autoguardado NO resucita un producto eliminado remotamente en IndexedDB (caso Chiskesitos/Tostón Tom)', async () => {
    const P1 = { ...structuredClone(STALE), id: 'p1', name: 'Zulia' };
    const DELETED_REMOTELY = { ...structuredClone(STALE), id: 'p2', name: 'Chiskesitos 145gr' };

    durable = [structuredClone(P1), structuredClone(DELETED_REMOTELY)];
    await mount();

    // El Supervisor elimina p2 en IndexedDB mientras ProductContext programa un autoguardado
    // con una clausura que todavía incluye p2 en memoria React.
    durable = [structuredClone(P1)];
    await act(async () => {
        m.context.setProducts([
            { ...structuredClone(P1), name: 'Zulia Editada' },
            structuredClone(DELETED_REMOTELY),
        ]);
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });

    const written = lastProductsWrite();
    expect(written.map(p => p.id)).toEqual(['p1']);
    expect(written[0].name).toBe('Zulia Editada');
});

it('autoguardado NO entra en bucle infinito cuando storageService emite app_storage_update', async () => {
    const P1 = { ...structuredClone(STALE), id: 'p1', name: 'Zulia' };
    durable = [structuredClone(P1)];
    m.write.mockImplementation(async (key, value) => {
        if (key === 'bodega_products_v1') {
            durable = structuredClone(value);
            window.dispatchEvent(new CustomEvent('app_storage_update', { detail: { key } }));
        }
    });
    await mount();
    m.write.mockClear();

    await act(async () => {
        m.context.setProducts([{ ...structuredClone(P1), name: 'Zulia Editada' }]);
    });
    // Avanzar varios ciclos de 1s: solo debe haberse guardado UNA vez, sin bucle infinito.
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });

    const productWrites = m.write.mock.calls.filter(([key]) => key === 'bodega_products_v1');
    expect(productWrites.length).toBe(1);
});

it('hidratación por supervisor_inventory_applied o app_storage_update NO dispara re-escritura redundante', async () => {
    const P1 = { ...structuredClone(STALE), id: 'p1', name: 'Zulia' };
    const ADDED = { id: 'p3', name: 'Tocineta picante 40gr', stock: 6, priceUsd: 1.68 };
    durable = [structuredClone(P1)];
    await mount();
    m.write.mockClear();

    durable = [structuredClone(P1), structuredClone(ADDED)];
    await act(async () => {
        window.dispatchEvent(new CustomEvent('supervisor_inventory_applied', {
            detail: { action: 'add', productName: ADDED.name, updatedProducts: durable },
        }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

    expect(m.context.products.map(p => p.id)).toEqual(['p1', 'p3']);
    const productWrites = m.write.mock.calls.filter(([key]) => key === 'bodega_products_v1');
    expect(productWrites.length).toBe(0);
});

it('cancelar un debounce de setProducts con hydrateProducts (<1s) NO deja savingRef bloqueado permanentemente', async () => {
    const P1 = { ...structuredClone(STALE), id: 'p1', name: 'Zulia' };
    const P2 = { id: 'p2', name: 'Polar', stock: 12, priceUsd: 1.0 };
    const P3 = { id: 'p3', name: 'Lata solera grande', stock: 48, priceUsd: 1.67453 };
    durable = [structuredClone(P1)];
    await mount();
    m.write.mockClear();

    // 1) setProducts agenda un autoguardado (savingRef = true), pero antes de 1s llega hydrateProducts.
    await act(async () => { m.context.setProducts([{ ...structuredClone(P1), name: 'Cambio Cancelado' }]); });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    durable = [structuredClone(P1), structuredClone(P2)];
    await act(async () => {
        window.dispatchEvent(new CustomEvent('supervisor_inventory_applied', {
            detail: { action: 'add', productName: P2.name, updatedProducts: structuredClone(durable) },
        }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });

    // 2) Más tarde llega un app_storage_update (ej. BroadcastChannel cross-tab): debe procesarse sin quedar bloqueado.
    durable = [structuredClone(P1), structuredClone(P2), structuredClone(P3)];
    await act(async () => {
        window.dispatchEvent(new CustomEvent('app_storage_update', {
            detail: { key: 'bodega_products_v1', source: 'cross-tab' },
        }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });

    expect(m.context.products.map(p => p.id)).toEqual(['p1', 'p2', 'p3']);
});
