import { describe, test, expect, vi, beforeEach } from 'vitest';

// El allocator importa la config real de Supabase y fetchCloudSalesReference;
// ambos se mockean para que la prueba sea 100% offline y determinista.
vi.mock('../src/config/supabaseCloud', () => ({ supabaseCloud: {} }));
vi.mock('../src/utils/salesPushMerge', () => ({
    fetchCloudSalesReference: vi.fn(),
    resolveMonitorDeviceId: vi.fn(),
}));

import { fetchCloudSalesReference, resolveMonitorDeviceId } from '../src/utils/salesPushMerge';
import {
    maxSaleNumberOf,
    resolveClaims,
    withProvisionalMark,
    allocateSaleNumber,
} from '../src/utils/saleNumberAllocator';

const venta = (saleNumber, extra = {}) => ({ tipo: 'VENTA', saleNumber, ...extra });

/** Cliente Supabase falso con encadenamiento select/eq/maybeSingle/insert/contains/...
 *  La relectura de supervisor_commands devuelve los INSERTS capturados (como la
 *  ronda real) más reclamos externos inyectables para simular colisiones. */
function mkClient({ pairings = [{ monitor_device_id: 'MON-1' }], insertError = null, extraClaims = [] } = {}) {
    const inserted = [];
    const updates = [];
    const client = {
        _inserted: inserted,
        _updates: updates,
        from(table) {
            if (table === 'device_pairings') {
                return {
                    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: pairings[0] || null, error: null }) }) }),
                };
            }
            // supervisor_commands
            return {
                insert: (row) => {
                    inserted.push(row);
                    return { error: insertError ? { message: insertError } : null };
                },
                update: (patch) => {
                    // Self-confirmación del reclamo (pending → applied).
                    updates.push({ patch, at: Date.now() + updates.length });
                    const chain = {
                        eq: () => chain,
                        contains: () => chain,
                        then: (resolve) => resolve({ data: [], error: null }),
                        catch: (reject) => Promise.resolve({ data: [], error: null }).catch(reject),
                    };
                    return chain;
                },
                select: () => {
                    // Objeto thenable encadenable: await chain → reclamos "persistidos".
                    const chain = {
                        eq: () => chain,
                        in: () => chain,
                        contains: () => chain,
                        gte: () => chain,
                        order: () => chain,
                        limit: () => chain,
                        then: (resolve, reject) => {
                            const data = [
                                ...extraClaims,
                                ...inserted.map((row) => ({ payload: row.payload })),
                            ];
                            resolve({ data, error: null });
                        },
                        catch: (reject) => Promise.resolve({ data: [], error: null }).catch(reject),
                    };
                    return chain;
                },
            };
        },
    };
    return client;
}

beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem('dj_instance_id', 'test-instance');
    // El caché del monitor vinculado persiste entre tests (jsdom) — limpiar AMBAS
    // claves (con y sin sufijo) para que ninguna prueba lea un vínculo viejo.
    localStorage.removeItem('dj_cloud_merge_monitor_id');
    localStorage.removeItem('dj_cloud_merge_monitor_id_DEV-1');
    // FASE 2: el resolver unificado vive en salesPushMerge (mockeado arriba).
    // Por defecto hay monitor ('MON-1', antes venía de device_pairings en
    // mkClient); el test de fallback lo anula con mockResolvedValueOnce(null).
    resolveMonitorDeviceId.mockReset();
    resolveMonitorDeviceId.mockResolvedValue('MON-1');
});

describe('maxSaleNumberOf', () => {
    test('array vacío o null → 0', () => {
        expect(maxSaleNumberOf([])).toBe(0);
        expect(maxSaleNumberOf(null)).toBe(0);
        expect(maxSaleNumberOf(undefined)).toBe(0);
    });
    test('solo cuenta saleNumber numéricos y de cualquier tipo (los abonos también consumen numeración)', () => {
        expect(maxSaleNumberOf([
            venta(5),
            { tipo: 'COBRO_DEUDA', saleNumber: 11 }, // abono: consume número
            { tipo: 'REGISTRO_CIERRE', saleNumber: 999 }, // cierre con basura numérica: cuenta
            venta('x'),
            venta(12),
            { tipo: 'REGISTRO_CIERRE' }, // sin saleNumber: no afecta
        ])).toBe(999);
        expect(maxSaleNumberOf([venta(5), { tipo: 'COBRO_DEUDA', saleNumber: 11 }])).toBe(11);
    });
});

describe('resolveClaims (compactación secuencial determinista)', () => {
    test('sin reclamos → mapa vacío', () => {
        expect(resolveClaims([]).size).toBe(0);
        expect(resolveClaims(null).size).toBe(0);
    });
    test('un reclamo recibe su candidato', () => {
        expect(resolveClaims([{ claimKey: 'a', candidate: 830, createdAt: 't1' }]).get('a')).toBe(830);
    });
    test('sin colisiones conserva los candidatos', () => {
        const r = resolveClaims([
            { claimKey: 'a', candidate: 830, createdAt: 't1' },
            { claimKey: 'b', candidate: 831, createdAt: 't2' },
        ]);
        expect(r.get('a')).toBe(830);
        expect(r.get('b')).toBe(831);
    });
    test('colisión: el más antiguo gana su candidato, el otro corre hacia arriba', () => {
        const r = resolveClaims([
            { claimKey: 'b', candidate: 830, createdAt: 't2' },
            { claimKey: 'a', candidate: 830, createdAt: 't1' },
        ]);
        expect(r.get('a')).toBe(830); // más antiguo
        expect(r.get('b')).toBe(831); // corrido
    });
    test('candidato menor que el cursor avanza al cursor (sin huecos)', () => {
        const r = resolveClaims([
            { claimKey: 'a', candidate: 5, createdAt: 't1' },
            { claimKey: 'b', candidate: 5, createdAt: 't2' },
            { claimKey: 'c', candidate: 5, createdAt: 't3' },
        ]);
        expect([...r.values()]).toEqual([5, 6, 7]);
    });
    test('empate total (candidate+createdAt) lo resuelve claimKey de forma estable', () => {
        const r1 = resolveClaims([
            { claimKey: 'x', candidate: 9, createdAt: 't' },
            { claimKey: 'y', candidate: 9, createdAt: 't' },
        ]);
        const r2 = resolveClaims([
            { claimKey: 'y', candidate: 9, createdAt: 't' },
            { claimKey: 'x', candidate: 9, createdAt: 't' },
        ]);
        expect(r1.get('x')).toBe(r2.get('x'));
        expect(r1.get('y')).toBe(r2.get('y'));
        expect(new Set(r1.values()).size).toBe(2); // sin duplicados
    });
});

describe('withProvisionalMark', () => {
    test('marca la venta sin alterar el resto', () => {
        const marked = withProvisionalMark({ id: 'v1', saleNumber: 824 }, 'sin nube');
        expect(marked.saleNumberProvisional).toBe(true);
        expect(marked.saleNumberNote).toBe('sin nube');
        expect(marked.id).toBe('v1');
    });
});

describe('allocateSaleNumber — camino NUBE', () => {
    const T1 = '2026-09-12T18:00:00.000Z';

    test('candidato = max(cloud, local)+1; reclamo insertado como applied (nunca se procesa como comando)', async () => {
        fetchCloudSalesReference.mockResolvedValue([venta(829)]);
        const client = mkClient();

        const res = await allocateSaleNumber('DEV-1', {
            localSales: [venta(823)],
            client,
            now: T1,
        });

        expect(res).toEqual({ saleNumber: 830, provisional: false, source: 'cloud' });
        expect(client._inserted).toHaveLength(1);
        expect(client._inserted[0].status).toBe('pending'); // RLS exige pending en el INSERT
        expect(client._updates).toHaveLength(1); // y el emisor se autoconfirma
        // Fix «31/12/1969»: la autoconfirmación del reclamo debe sellar applied_at
        // (antes quedaba NULL y el historial del monitor mostraba new Date(null) →
        // epoch). La aserción previa fijaba el payload buggy { status: 'applied' }.
        expect(client._updates[0].patch.status).toBe('applied');
        expect(Number.isFinite(Date.parse(client._updates[0].patch.applied_at))).toBe(true);
        expect(client._inserted[0].payload.action).toBe('sale_number_claim');
        expect(client._inserted[0].payload.candidate).toBe(830);
    });

    test('colisión en vivo: la compactación asigna el siguiente número', async () => {
        fetchCloudSalesReference.mockResolvedValue([venta(829)]);
        const client = mkClient({
            extraClaims: [{ payload: { claimKey: 'otro', candidate: 830, requestedAt: '2026-09-12T17:59:00.000Z' } }],
        });
        const res = await allocateSaleNumber('DEV-1', { localSales: [], client, now: T1 });
        expect(res.saleNumber).toBe(831); // el reclamo externo (más antiguo) gana 830
        expect(res.provisional).toBe(false);
    });

    test('dos allocations concurrentes obtienen números distintos (el posterior cede al reclamo previo que ve)', async () => {
        fetchCloudSalesReference.mockResolvedValue([venta(829)]);
        // Simulación secuencial de dos rondas: B ve el reclamo de A con timestamp ANTERIOR
        // (como ocurre en la realidad: B se emite después). La compactación garantiza
        // que B ceda el número más bajo a A aunque los candidatos colisionen.
        const clientA = mkClient();
        const resA = await allocateSaleNumber('DEV-1', { localSales: [], client: clientA, now: T1 });
        const clientB = mkClient({
            extraClaims: clientA._inserted.map((r) => ({ payload: { ...r.payload, requestedAt: '2026-09-12T17:59:00.000Z' } })),
        });
        const resB = await allocateSaleNumber('DEV-1', { localSales: [], client: clientB, now: T1 });
        expect(resA.saleNumber).toBe(830);
        expect(resB.saleNumber).toBe(831); // candidato colisionado → corrido por la compactación
    });

    test('guardia monótona: local no empujado más alto que la nube no se pisa', async () => {
        fetchCloudSalesReference.mockResolvedValue([venta(829)]);
        // Local tiene 840 → candidato 841; la compactación respeta >= cursor.
        const res = await allocateSaleNumber('DEV-1', { localSales: [venta(840)], client: mkClient(), now: T1 });
        expect(res.saleNumber).toBe(841);
    });

    test('un COBRO_DEUDA local sin empujar eleva el candidato (no se numera dos veces un abono)', async () => {
        fetchCloudSalesReference.mockResolvedValue([venta(829)]);
        const res = await allocateSaleNumber('DEV-1', {
            localSales: [{ tipo: 'COBRO_DEUDA', saleNumber: 830 }],
            client: mkClient(),
            now: T1,
        });
        expect(res.saleNumber).toBe(831);
    });
});

describe('allocateSaleNumber — camino FALLBACK (offline)', () => {
    test('sin nube → max(local)+1 marcado provisional con nota', async () => {
        fetchCloudSalesReference.mockRejectedValue(new Error('alloc-timeout'));
        const res = await allocateSaleNumber('DEV-1', { localSales: [venta(829)], client: mkClient(), now: 't' });
        expect(res.saleNumber).toBe(830);
        expect(res.provisional).toBe(true);
        expect(res.source).toBe('fallback');
        expect(res.note).toContain('provisional');
    });

    test('sin monitor vinculado → fallback (no devuelve número sin reclamo)', async () => {
        resolveMonitorDeviceId.mockResolvedValueOnce(null);
        fetchCloudSalesReference.mockResolvedValue([venta(829)]);
        const res = await allocateSaleNumber('DEV-1', {
            localSales: [venta(100)],
            client: mkClient({ pairings: [] }),
            now: 't',
        });
        expect(res.provisional).toBe(true);
        expect(res.saleNumber).toBe(101);
    });

    test('error de insert del reclamo → fallback', async () => {
        fetchCloudSalesReference.mockResolvedValue([venta(829)]);
        const res = await allocateSaleNumber('DEV-1', {
            localSales: [venta(829)],
            client: mkClient({ insertError: 'fkey violation' }),
            now: 't',
        });
        expect(res.provisional).toBe(true);
        expect(res.saleNumber).toBe(830);
    });

    test('sin localSales → fallback al menos devuelve 1', async () => {
        fetchCloudSalesReference.mockRejectedValue(new Error('offline'));
        const res = await allocateSaleNumber('DEV-1', { localSales: null, client: mkClient(), now: 't' });
        expect(res.saleNumber).toBe(1);
        expect(res.provisional).toBe(true);
    });
});

describe('allocateSaleNumber — integración con caché TTL del Doc 60 (PERF)', () => {
    const T1 = '2026-09-12T18:00:00.000Z';

    // PERF: la línea base consume la caché TTL (15s) de fetchCloudSalesReference.
    // Forzar `fresh: true` descargaba el historial completo en cada venta y era el
    // principal cuello de botella al confirmar. La corrección de duplicados NO
    // depende de la frescura: la unidad de carrera es el reclamo (capa 2).
    test('NO fuerza fresh:true: consume la caché TTL de fetchCloudSalesReference', async () => {
        fetchCloudSalesReference.mockResolvedValue([venta(829)]);
        const client = mkClient();

        await allocateSaleNumber('DEV-1', { localSales: [venta(823)], client, now: T1 });

        // Llamada exacta (deviceId, client) SIN tercer argumento { fresh: true }.
        expect(fetchCloudSalesReference).toHaveBeenCalledTimes(1);
        expect(fetchCloudSalesReference).toHaveBeenCalledWith('DEV-1', client);
    });

    test('caché tibia (línea base vieja): la guardia monótona eleva el candidato con lo local sin empujar', async () => {
        // La caché TTL puede traer una línea base desactualizada (max 100) mientras
        // lo local sin empujar llega a 840: el candidato debe ser 841, nunca 101.
        fetchCloudSalesReference.mockResolvedValue([venta(100)]);
        const client = mkClient();

        const res = await allocateSaleNumber('DEV-1', { localSales: [venta(840)], client, now: T1 });

        expect(res).toEqual({ saleNumber: 841, provisional: false, source: 'cloud' });
        expect(client._inserted[0].payload.candidate).toBe(841); // el reclamo lleva el candidato corregido
    });

    test('caché tibia: colisión con reclamo reciente → la compactación corre el número (sin duplicados)', async () => {
        // Escenario clave de la optimización: la caché tibia produce el MISMO
        // candidato (830) que un reclamo de otra venta reciente; la relectura de
        // reclamos de 24h lo ve y la compactación asigna el siguiente (831).
        fetchCloudSalesReference.mockResolvedValue([venta(829)]);
        const client = mkClient({
            extraClaims: [{ payload: { claimKey: 'venta-previa', candidate: 830, requestedAt: '2026-09-12T17:59:30.000Z' } }],
        });

        const res = await allocateSaleNumber('DEV-1', { localSales: [], client, now: T1 });

        expect(res.saleNumber).toBe(831);
        expect(res.provisional).toBe(false);
        expect(res.source).toBe('cloud');
    });

    test('dos ventas consecutivas dentro de la ventana TTL comparten línea base y obtienen números distintos', async () => {
        // Con caché tibia ambas ventas ven max(cloud)=829 → candidatan 830.
        // La segunda ve el reclamo de la primera en la relectura → cede y toma 831.
        fetchCloudSalesReference.mockResolvedValue([venta(829)]);

        const clientA = mkClient();
        const resA = await allocateSaleNumber('DEV-1', { localSales: [], client: clientA, now: T1 });

        const clientB = mkClient({
            // requestedAt ANTERIOR al de B: el reclamo de A es más viejo y la
            // compactación le asigna 830 de forma DETERMINISTA (sin este override,
            // el desempate cae a claimKey = UUID aleatorio → test lanzando moneda).
            extraClaims: clientA._inserted.map((r) => ({ payload: { ...r.payload, requestedAt: '2026-09-12T17:59:00.000Z' } })),
        });
        const resB = await allocateSaleNumber('DEV-1', { localSales: [], client: clientB, now: T1 });

        expect(resA.saleNumber).toBe(830);
        expect(resB.saleNumber).toBe(831);
        // Ninguna descarga fresca: ambas pasan por la caché TTL.
        expect(fetchCloudSalesReference).toHaveBeenCalledTimes(2);
        expect(fetchCloudSalesReference.mock.calls.every(([id, c]) => id === 'DEV-1' && (c === clientA || c === clientB))).toBe(true);
    });
});

describe('allocateSaleNumber — presupuesto único anti-congelamiento (PERF)', () => {
    test('timeout en get_sales_max_number cae directo a fallback sin intentar descargar Doc 60', async () => {
        const neverResolvingClient = {
            rpc: vi.fn(() => new Promise(() => {})),
            from: vi.fn(),
        };
        fetchCloudSalesReference.mockResolvedValue([venta(900)]);

        const t0 = Date.now();
        const res = await allocateSaleNumber('DEV-1', {
            localSales: [venta(829)],
            client: neverResolvingClient,
            timeoutMs: 60,
        });
        const elapsed = Date.now() - t0;

        expect(res.provisional).toBe(true);
        expect(res.source).toBe('fallback');
        expect(res.saleNumber).toBe(830);
        expect(fetchCloudSalesReference).not.toHaveBeenCalled();
        expect(elapsed).toBeLessThan(250);
    });

    test('presupuesto compartido corta si la suma de pasos excede timeoutMs', async () => {
        const slowClient = {
            rpc: vi.fn(async () => {
                await new Promise((r) => setTimeout(r, 45));
                return { data: { success: true, max_sale_number: 829, total_records: 10 }, error: null };
            }),
            from: vi.fn(() => ({
                insert: () => new Promise((r) => setTimeout(() => r({ error: null }), 45)),
                update: () => ({
                    contains: () => ({
                        eq: () => new Promise((r) => setTimeout(() => r({ error: null }), 45)),
                    }),
                }),
                select: () => ({
                    eq: () => ({
                        eq: () => ({
                            in: () => ({
                                contains: () => ({
                                    gte: () => ({
                                        order: () => ({
                                            limit: () => new Promise((r) => setTimeout(() => r({ data: [], error: null }), 45)),
                                        }),
                                    }),
                                }),
                            }),
                        }),
                    }),
                }),
            })),
        };

        const t0 = Date.now();
        const res = await allocateSaleNumber('DEV-1', {
            localSales: [venta(829)],
            client: slowClient,
            timeoutMs: 70,
        });
        const elapsed = Date.now() - t0;

        expect(res.provisional).toBe(true);
        expect(res.source).toBe('fallback');
        expect(res.saleNumber).toBe(830);
        expect(elapsed).toBeLessThan(250);
    });
});
