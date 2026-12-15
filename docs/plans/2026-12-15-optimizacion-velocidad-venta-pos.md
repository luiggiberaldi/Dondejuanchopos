# Optimización de Velocidad de Venta POS y UI (`v1.2.5`) — Plan Corregido

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
>
> **Revisión 3 (15/12/2026):** incorporadas las 5 correcciones de la re-auditoría contra código real:
> (1) T0 extiende `checkoutTelemetry.js` (sin duplicar ni usar `Math.round` en `src/utils/`),
> (2) T1 contempla dispositivo recién emparejado sin Doc 60 en la nube (`v_cloud_base > 0`),
> (3) T2 actualiza `tests/perfV121.test.js` al fallback `PGRST202`,
> (4) T3 elimina las 7 props muertas de `<CategoryBar>` en `SalesView.jsx` (incluyendo `onOpenEmployeeConsumption`, `onHoldCart`, `onRestoreHold`) y estabiliza `triggerHaptic`,
> (5) T4 usa clase Tailwind responsive pura con `safe-area-inset-bottom` + `lg:bottom-6` en `IntercomTrigger` (sin `style` inline).

**Goal:** Reducir el tiempo real de una venta completa (agregar → abrir cobro → confirmar → recibo) en la caja Sunmi V2, **midiendo primero** dónde se va el tiempo y atacando las causas comprobadas, sin arriesgar la numeración ni el dinero.

**Architecture:**
1. **Medición (T0):** marcas `performance.mark/measure` opt-in (cero costo si están apagadas) en cada fase del checkout y en "agregar al carrito → siguiente pintado", benchmark en build de producción con CPU ralentizada.
2. **SQL (T1):** RPC `allocate_sale_number` atómico (1 viaje) que **replica `resolveClaims`** para calcular el máximo ya asignado, con candado por dispositivo, tope de `p_local_max` y límite de ráfaga.
3. **Checkout (T2):** el asignador usa el RPC dentro del **mismo presupuesto de 2,5 s**, con salidas por tipo de error (timeout/no registrado → provisional; RPC inexistente → flujo actual).
4. **UI (T3):** memo de `CategoryBar` (barato y seguro) + optimizaciones **dictadas por el Profiler/T0**.
5. **Imágenes y layout (T4):** `<ProductImage>` reutilizable con host muerto bloqueado + Intercom que nunca tape la cesta.

**Tech Stack:** PostgreSQL/Supabase RPC (`SECURITY DEFINER`, `pg_advisory_xact_lock`), React (`memo`, `useMemo`, `useCallback`, Profiler), Vitest + jsdom + Testing Library, Vite PWA.

**Reglas que aplican (AGENTS.md):** nada de ventas de prueba contra `PDA-V2-ED46F23C375734BF8DF4CC7DC4A4D39F`; dinero solo con `dinero.js`; escrituras bajo `withLock('pos_write_lock')`; **no `git push`** sin aprobación del dueño.

---

## Hechos verificados que motivan esta revisión

| Hecho | Evidencia |
|---|---|
| En el benchmark, al confirmar solo hubo `get_sales_max_number` + `GET device_pairings` (vacío); **0** llamadas a `supervisor_commands` → número provisional. | `browser_sandbox/outputs/step_47.json` |
| El asignador ya tiene tope total de **2,5 s** (`ALLOC_TIMEOUT_MS`). | `src/utils/saleNumberAllocator.js:49` |
| Mediciones con reloj de Playwright y alta variación (abrir cesta: 1.843 ms vs 4.044 ms), en modo dev. | transcript del subagente, pasos 41–43 |
| `CategoryBar` O(C×N) ≈ 100k comparaciones ≈ 1–3 ms: no explica 3,17 s. | `CategoryBar.jsx:64,90` |
| El checkout lee/escribe arrays completos en IndexedDB dentro del cerrojo (ventas, productos ×2–3, diario, clientes, espejo). | `checkoutProcessor.js:379-659` |
| Host muerto también usado en `SearchBar`, `CartPanel`, `ProductCard`, `ProductsView`, `DashboardView`, `EmployeeConsumptionModal`, `ComboFormModal`. | grep `<img src={…image}` |

---

### Task 0: Instrumentar y Medir la Línea Base Real (bloqueante)

**Files:**
- Modify: `src/utils/checkoutTelemetry.js` (extender con sub-etapas de `tx` + `uiPerfStart`/`uiPerfEnd` opt-in con `parseInt(n, 10) || 0`, cero `Math.round`)
- Create: `tests/checkoutTelemetryPerf.test.js`
- Modify: `src/utils/checkoutProcessor.js` (sub-etapas: `readSales`, `readProducts`, `inventory`, `writeSales`, `writeJournal`, `writeCustomers`)
- Modify: `src/views/SalesView.jsx` (marcas opt-in `ui.addToCart` y `ui.openCheckout` → siguiente pintado)
- Create: `docs/perf/baseline-v1.2.5.md`

**Step 1: Tests de extensión en `tests/checkoutTelemetryPerf.test.js` (fallan primero)**
- `checkoutStage` registra sub-etapas (`readSales`, `readProducts`, `inventory`, `writeSales`, `writeJournal`, `writeCustomers`) dentro de `entry.subStages` en `window._checkoutTimings()`.
- `uiPerfStart/uiPerfEnd` son no-op cuando `localStorage.dj_perf_debug !== '1'`, y guardan en buffer circular `window._uiTimings` (máx. 200) cuando está activo, usando `parseInt(n, 10) || 0` (sin `Math.round`).

**Step 2: Implementar extensión en `src/utils/checkoutTelemetry.js` y marcas en `checkoutProcessor.js` + `SalesView.jsx`.**

**Step 3: Correr suites de telemetría y checkout** → PASS.

**Step 4: Benchmark de línea base**
- `npm run build` + `npm run preview` (NO modo dev), dispositivo local aislado (nunca el PDA de producción).
- Activar `dj_perf_debug=1`; 5 ventas repetidas; reportar **mediana y p90** desde `window._checkoutTimings()` y `window._uiTimings()`.
- **Opcional, solo lectura:** consultar logs de Supabase (Management API) de las últimas 24 h del PDA de producción para medir la duración real del ciclo `get_sales_max_number → INSERT → UPDATE → SELECT` por venta.
- Guardar resultados y puerta de decisión en `docs/perf/baseline-v1.2.5.md`.

**Step 5: Commit**
```bash
git add src/utils/checkoutTelemetry.js tests/checkoutTelemetryPerf.test.js src/utils/checkoutProcessor.js src/views/SalesView.jsx docs/perf/baseline-v1.2.5.md
git commit -m "perf(obs): extender checkoutTelemetry con sub-etapas y linea base v1.2.5"
```

---

### Task 1: RPC Atómico `allocate_sale_number` con Compactación en SQL

**Files:**
- Create: `supabase_allocate_sale_number_setup.sql`
- Create: `supabase_allocate_sale_number_rollback.sql`
- Create: `tests/allocateSaleNumberSqlContract.test.js`
- Create: `scripts/verify-allocate-sale-number.mjs` (prueba en vivo SOLO con un device de pruebas emparejado, nunca el PDA de producción)

**Step 1: Test de contrato SQL (falla primero).** Sobre el SQL sin comentarios (`--.*$`), verificar:
- `SECURITY DEFINER`, `SET search_path = public`, `SET statement_timeout = '10s'`.
- Validación de `device_pairings` → `POS_SYNC_DEVICE_NOT_REGISTERED` (mismo modelo de autorización que `upsert_paired_sales_delta`).
- `pg_advisory_xact_lock(hashtext('sale_num:' || v_device_id))`.
- **Compactación replicada:** bucle `FOR … LOOP` con `ORDER BY` por candidato y lógica cursor (`>= v_cursor`), y `LIMIT 200` sobre `created_at DESC` (igual que el cliente).
- Tope: `POS_SALE_NUMBER_LOCAL_MAX_OUT_OF_RANGE` y límite de ráfaga `POS_SALE_NUMBER_RATE_LIMIT`.
- INSERT con `status` `'applied'`, `applied_at` y `'source', 'atomic_rpc'`.
- `REVOKE ALL … FROM PUBLIC` + `GRANT EXECUTE … TO anon, authenticated`.
- El rollback contiene `DROP FUNCTION IF EXISTS public.allocate_sale_number(TEXT, INTEGER, TEXT)`.

Run: `npx vitest run tests/allocateSaleNumberSqlContract.test.js` → FAIL.

**Step 2: Crear `supabase_allocate_sale_number_setup.sql`**

```sql
-- =============================================================================
-- v1.2.5 — RPC atómico allocate_sale_number (hasta 4 viajes → 1)
-- Proyecto: kcananrtcmckovdstvao. Idempotente. Rollback: supabase_allocate_sale_number_rollback.sql
--
-- COMPATIBILIDAD: los clientes v1.2.x NO guardan su número final; lo deducen con la
-- compactación resolveClaims (saleNumberAllocator.js). Por eso el máximo de reclamos
-- se calcula REPLICANDO esa compactación (no con MAX(candidate)): dos reclamos viejos
-- con candidate=900 ocupan 900 y 901. El máximo resuelto depende solo del multiconjunto
-- de candidatos (los empates solo intercambian quién recibe cuál), así que la colación
-- del desempate no altera el resultado.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.allocate_sale_number(
    p_device_id TEXT,
    p_local_max INTEGER DEFAULT 0,
    p_instance_id TEXT DEFAULT 'sin-fingerprint'
)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '10s'
AS $$
DECLARE
    v_device_id  TEXT := btrim(COALESCE(p_device_id, ''));
    v_monitor_id TEXT;
    v_payload    JSONB;
    v_doc_max    INTEGER := 0;
    v_claims_max INTEGER := 0;
    v_local_max  INTEGER := GREATEST(0, COALESCE(p_local_max, 0));
    v_cursor     INTEGER := NULL;
    v_assigned   INTEGER;
    v_recent     INTEGER;
    v_next       INTEGER;
    v_now        TIMESTAMPTZ := now();
    r            RECORD;
BEGIN
    IF v_device_id = '' THEN
        RAISE EXCEPTION 'POS_SYNC_SCOPE_REQUIRED';
    END IF;

    SELECT pairing.monitor_device_id INTO v_monitor_id
      FROM public.device_pairings pairing
     WHERE pairing.primary_device_id = v_device_id
     LIMIT 1;
    IF v_monitor_id IS NULL THEN
        RAISE EXCEPTION 'POS_SYNC_DEVICE_NOT_REGISTERED';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('sale_num:' || v_device_id));

    -- Límite de ráfaga (un solo cajero real: 120 ventas en 10 min es imposible)
    SELECT count(*) INTO v_recent
      FROM public.supervisor_commands c
     WHERE c.primary_device_id = v_device_id
       AND c.command_type = 'inventory_update'
       AND c.payload @> '{"action":"sale_number_claim"}'::jsonb
       AND c.created_at >= v_now - interval '10 minutes';
    IF v_recent > 120 THEN
        RAISE EXCEPTION 'POS_SALE_NUMBER_RATE_LIMIT';
    END IF;

    -- 1. Máximo del Doc 60 (mismo lector que get_sales_max_number)
    SELECT d.data->'payload' INTO v_payload
      FROM public.sync_documents d
     WHERE d.device_id = v_device_id
       AND d.collection = 'store'
       AND d.doc_id = 'bodega_sales_v1'
     LIMIT 1;
    IF v_payload IS NOT NULL AND jsonb_typeof(v_payload) = 'array' THEN
        SELECT COALESCE(MAX((elem->>'saleNumber')::integer), 0) INTO v_doc_max
          FROM jsonb_array_elements(v_payload) AS elem
         WHERE jsonb_typeof(elem) = 'object'
           AND COALESCE(elem->>'saleNumber', '') ~ '^[0-9]+$';
    END IF;

    -- 2. Máximo RESUELTO de reclamos (réplica exacta de resolveClaims, mismas 200 filas)
    FOR r IN
        SELECT s.cand
          FROM (
              SELECT (c.payload->>'candidate')::integer AS cand,
                     COALESCE(c.payload->>'requestedAt', '') AS req,
                     c.payload->>'claimKey' AS ck
                FROM public.supervisor_commands c
               WHERE c.primary_device_id = v_device_id
                 AND c.command_type = 'inventory_update'
                 AND c.status IN ('pending', 'applied')
                 AND c.payload @> '{"action":"sale_number_claim"}'::jsonb
                 AND c.created_at >= v_now - interval '24 hours'
                 AND COALESCE(c.payload->>'candidate', '') ~ '^[0-9]+$'
                 AND COALESCE(c.payload->>'claimKey', '') <> ''
               ORDER BY c.created_at DESC
               LIMIT 200
          ) s
         ORDER BY s.cand ASC, s.req ASC, s.ck ASC
    LOOP
        IF v_cursor IS NULL THEN
            v_cursor := GREATEST(1, r.cand);
        END IF;
        IF r.cand >= v_cursor THEN
            v_assigned := r.cand;
            v_cursor := r.cand + 1;
        ELSE
            v_assigned := v_cursor;
            v_cursor := v_cursor + 1;
        END IF;
        v_claims_max := GREATEST(v_claims_max, v_assigned);
    END LOOP;

    -- 3. Tope anti-salto: un local_max absurdo no puede inflar la numeración para siempre.
    --    Si la nube aún está en 0 (dispositivo recién emparejado antes del primer push),
    --    se permite hasta un techo absoluto seguro (100000); con historial en nube, +500.
    IF (GREATEST(v_doc_max, v_claims_max) > 0 AND v_local_max > GREATEST(v_doc_max, v_claims_max) + 500)
       OR (GREATEST(v_doc_max, v_claims_max) = 0 AND v_local_max > 100000) THEN
        RAISE EXCEPTION 'POS_SALE_NUMBER_LOCAL_MAX_OUT_OF_RANGE';
    END IF;

    v_next := GREATEST(v_doc_max, v_claims_max, v_local_max) + 1;

    -- 4. Reclamo en la misma transacción. candidate = v_next > todo lo resuelto,
    --    así la compactación de clientes viejos le asigna exactamente v_next.
    INSERT INTO public.supervisor_commands (
        primary_device_id, monitor_device_id, command_type, status, applied_at, payload
    ) VALUES (
        v_device_id, v_monitor_id, 'inventory_update', 'applied', v_now,
        jsonb_build_object(
            'action', 'sale_number_claim',
            'candidate', v_next,
            'assignedNumber', v_next,
            'claimKey', v_device_id || ':' || to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') || ':' || gen_random_uuid()::text,
            'instanceId', COALESCE(NULLIF(btrim(p_instance_id), ''), 'sin-fingerprint'),
            'requestedAt', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'source', 'atomic_rpc'
        )
    );

    RETURN json_build_object(
        'success', true,
        'sale_number', v_next,
        'doc_max', v_doc_max,
        'claims_max', v_claims_max
    );
END;
$$;

REVOKE ALL ON FUNCTION public.allocate_sale_number(TEXT, INTEGER, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.allocate_sale_number(TEXT, INTEGER, TEXT) TO anon, authenticated;
```

`supabase_allocate_sale_number_rollback.sql`:
```sql
DROP FUNCTION IF EXISTS public.allocate_sale_number(TEXT, INTEGER, TEXT);
-- El cliente v1.2.5 detecta PGRST202 y vuelve solo al flujo get_sales_max_number + reclamos.
```

**Riesgo residual documentado:** un cliente viejo cuyo reclamo comparta candidato con el del RPC y tenga `requestedAt` (reloj del cliente) menor podría, en SU vista, desplazar al reclamo del RPC. Requiere dos facturaciones en el mismo instante en instancias distintas; con un solo cajero es ~0 y `scripts/daily-sync-audit.mjs` lo detecta. Desaparece cuando todas las instancias estén en v1.2.5.

**Step 3: Correr test de contrato** → PASS.

**Step 4: Aplicar en Supabase** vía Management API (`SUPABASE_ACCESS_TOKEN` del `.env`) y verificar con `scripts/verify-allocate-sale-number.mjs` contra un **device de pruebas emparejado** (crear el par de prueba y limpiarlo al final):
- Prueba de convivencia: insertar 2 reclamos "viejos" con `candidate = N` → el RPC debe devolver `N + 2`.
- Concurrencia: 5 llamadas `Promise.all` → 5 números distintos y consecutivos.
- Tope: `p_local_max = doc_max + 10000` → error `POS_SALE_NUMBER_LOCAL_MAX_OUT_OF_RANGE`.
- Device no emparejado → `POS_SYNC_DEVICE_NOT_REGISTERED`.
- Limpieza: borrar los reclamos y el par de prueba.

**Step 5: Commit**
```bash
git add supabase_allocate_sale_number_setup.sql supabase_allocate_sale_number_rollback.sql tests/allocateSaleNumberSqlContract.test.js scripts/verify-allocate-sale-number.mjs
git commit -m "feat(sql): RPC atomico allocate_sale_number con compactacion compatible v1.2.x"
```

---

### Task 2: Conectar el RPC en `saleNumberAllocator.js` con Presupuesto Compartido

**Files:**
- Modify: `src/utils/saleNumberAllocator.js` (dentro de `allocateSaleNumber`, después de crear `deadline`/`withBudget`, antes de la Capa 1)
- Modify: `tests/perfV121.test.js` (actualizar el mock para que `allocate_sale_number` devuelva `PGRST202` y verificar que `get_sales_max_number` actúa como fallback sin llamar `read_paired_audit_documents`)
- Create: `tests/allocateSaleNumberAtomic.test.js`

**Step 1: Tests (fallan primero)**
1. **Camino feliz:** solo `client.rpc('allocate_sale_number', { p_device_id, p_local_max, p_instance_id })`; devuelve `{ saleNumber, provisional:false, source:'cloud' }`; cero llamadas a `get_sales_max_number`, `from('supervisor_commands')` o `device_pairings`.
2. **Guardia monótona:** `sale_number <= localMax` → fallback provisional `localMax + 1` (nunca repite).
3. **RPC inexistente** (`error.code === 'PGRST202'`) → flujo actual completo, `provisional:false`.
4. **Timeout** (RPC no responde dentro de `timeoutMs`) → provisional directo, **sin** intentar el flujo viejo; tiempo total ≤ `timeoutMs` + margen (usar `timeoutMs` pequeño en el test).
5. **`POS_SYNC_DEVICE_NOT_REGISTERED`, `POS_SALE_NUMBER_LOCAL_MAX_OUT_OF_RANGE`, `POS_SALE_NUMBER_RATE_LIMIT`** → provisional directo con la nota del error.
6. Otro error de red no-timeout → flujo actual (respetando el presupuesto restante).

**Step 2: Implementación** (el presupuesto es el MISMO `deadline`)
```js
const DIRECT_FALLBACK_CODES = [
    'POS_SYNC_DEVICE_NOT_REGISTERED',
    'POS_SALE_NUMBER_LOCAL_MAX_OUT_OF_RANGE',
    'POS_SALE_NUMBER_RATE_LIMIT',
];

// … dentro del try, tras validar client/deviceId:
if (typeof client.rpc === 'function') {
    // Un timeout aquí lanza 'alloc-timeout' → catch externo → provisional directo.
    const atomicRes = await withBudget(client.rpc('allocate_sale_number', {
        p_device_id: deviceId,
        p_local_max: localMax,
        p_instance_id: getInstanceIdSafe(),
    }));
    const err = atomicRes?.error;
    if (!err) {
        const assigned = Number(atomicRes?.data?.sale_number);
        if (atomicRes?.data?.success === true && Number.isFinite(assigned) && assigned > localMax) {
            return { saleNumber: assigned, provisional: false, source: 'cloud' };
        }
        throw new Error('alloc-atomic-respuesta-invalida');
    }
    const msg = String(err.message || '');
    if (DIRECT_FALLBACK_CODES.some((c) => msg.includes(c))) {
        throw new Error('alloc-atomic: ' + msg.slice(0, 100));
    }
    // PGRST202 (RPC no desplegado) u otro error no clasificado → continúa con
    // Capa 1 + Capa 2 existentes (sin cambios), usando el presupuesto restante.
}
```
Si el RPC se ejecutó en el servidor pero la respuesta llegó tarde (timeout), el reclamo queda registrado: la próxima asignación lo cuenta y no hay duplicado (mismo comportamiento que hoy).

**Step 3:** `npx vitest run tests/allocateSaleNumberAtomic.test.js tests/saleNumberAllocator.test.js tests/perfV121.test.js` + suites de checkout/clientes (`customerTransactionProcessor` también usa el asignador) → 100 % PASS.

**Step 4: Commit**
```bash
git add src/utils/saleNumberAllocator.js tests/allocateSaleNumberAtomic.test.js
git commit -m "perf(checkout): numeracion en 1 viaje via allocate_sale_number con presupuesto compartido"
```

---

### Task 3: UI de Ventas — Memo Seguro + Optimizaciones Dictadas por T0

**Files:**
- Modify: `src/components/Sales/CategoryBar.jsx`
- Modify: `src/views/SalesView.jsx` (`<CategoryBar>` en ~`:996-1020`; `handleHoldCart` `:160`; `handleRestoreHold` `:172`)
- Create: `tests/categoryBarPerf.test.jsx`

#### 3a. CategoryBar (siempre)
**Step 1: Tests (fallan primero)**
- Conteos correctos por categoría (`todos` = total; categorías sin productos se ocultan).
- Con `React.Profiler`, re-renderizar el padre con un estado ajeno (simula cambio de carrito) manteniendo las mismas props → `CategoryBar` **no** vuelve a renderizar.

**Step 2: Implementar**
1. Un solo `useMemo` con `Map` de conteos y `activeCategories` (deps `[products, categories]`), reemplazando los bucles de las líneas 64 y 90.
2. `visibleProducts` con `useMemo([filteredByCategory, visibleCount])`.
3. `export default memo(CategoryBar)`.
4. En `SalesView.jsx` eliminar las **7 props muertas** que `<CategoryBar>` no usa (`onHoldCart`, `pendingCartsCount`, `onRestoreHold`, `pendingCarts`, `onOpenDeferredModal`, `onOpenEmployeeConsumption`, `activeSessionsCount`) tanto del JSX en `SalesView.jsx` como de la firma de `CategoryBar.jsx`, y estabilizar con `useCallback` las props activas (`onClearCart`, `onOpenCustomAmount`, `onOpenHelp`) + `triggerHaptic` en `App.jsx:213`. `addToCart` ya es estable.

**Step 3:** `npx vitest run tests/categoryBarPerf.test.jsx` → PASS.

#### 3b. Causa real del lag (solo según datos de T0 + React Profiler)
Antes de tocar código, añadir al final de este plan una **adenda 3b** con el hallazgo medido y el cambio propuesto. Candidatos a verificar (no implementar a ciegas):
- Re-render completo de `SalesView`/`CartPanel` en cada toque (extraer subárboles memoizados).
- `calculatePricing` por tarjeta en cada render (memoizar por `p.id` + tasa).
- Checkout: lecturas repetidas de `PRODUCTS_KEY` (`checkoutProcessor.js:403/423/488`) y escrituras completas de arrays grandes.

> [!IMPORTANT]
> Cualquier cambio en `checkoutProcessor.js` debe conservar el orden de escrituras, `withLock('pos_write_lock')`, los guarda-rieles de `storageService` (anti-encogimiento/cierres) y pasar todas las suites de checkout, clientes y cierres.

**Step 4: Commit(s)**
```bash
git add src/components/Sales/CategoryBar.jsx src/views/SalesView.jsx tests/categoryBarPerf.test.jsx
git commit -m "perf(sales-ui): memo de CategoryBar con conteos O(N) y callbacks estables"
```

---

### Task 4: `<ProductImage>` Global + Intercom que Nunca Tape la Cesta

**Files:**
- Create: `src/utils/productImageUrl.js`
- Create: `src/components/common/ProductImage.jsx`
- Modify (ruta de venta, obligatorio): `src/components/Sales/CategoryBar.jsx`, `src/components/Sales/SearchBar.jsx`, `src/components/Sales/CartPanel.jsx`
- Modify (resto): `src/components/Products/ProductCard.jsx`, `src/views/ProductsView.jsx`, `src/views/DashboardView.jsx`, `src/components/Employees/EmployeeConsumptionModal.jsx`, `src/components/Products/ComboFormModal.jsx` (solo miniaturas de productos existentes, no las vistas previas de formularios)
- Modify: `src/components/IntercomModal.jsx` (`IntercomTrigger`), `src/views/SalesView.jsx` (señal de barra inferior)
- Create: `tests/productImageAndIntercomLayout.test.jsx`

**Step 1: Tests (fallan primero)**
- `getSafeProductImageUrl`: `null` para `oshexsmweswzbwaksvra.supabase.co` y URLs marcadas fallidas; intacto para `kcananrtcmckovdstvao.supabase.co`, `data:` y `blob:`; `null` para URL malformada `http`.
- `<ProductImage src={dead} fallback={<Icon/>}/>` renderiza el fallback sin `<img>`; con URL válida renderiza `<img loading="lazy" decoding="async">`; al disparar `onError` cambia al fallback y la URL queda marcada.
- `IntercomTrigger`: usa `z-30` (bajo la barra `z-40` y hojas/modales `z-50+`), no `z-[70]`, y clase Tailwind responsive `bottom-[calc(max(6.2rem,env(safe-area-inset-bottom)+5.7rem)+var(--dj-fab-offset,0px))] lg:bottom-6` (sin `style` inline).

**Step 2: Implementar**
- `productImageUrl.js` (lista de hosts muertos + `Set` de fallidas, aceptando `data:`/`blob:`).
- `ProductImage.jsx`: `useState` con la URL segura; `onError` → `markProductImageFailed` + fallback.
- Intercom: clase Tailwind `bottom-[calc(max(6.2rem,env(safe-area-inset-bottom)+5.7rem)+var(--dj-fab-offset,0px))] lg:bottom-6` + `z-30` (sin `style` inline, para no pisar `lg:bottom-6`). `SalesView` fija `--dj-fab-offset: 4.75rem` en `document.documentElement` mientras la barra "Ver Cesta" es visible, y lo limpia al desmontar. Desktop queda inmune vía `lg:bottom-6` y el resto de vistas (`OwnerMonitorView`) no cambia de posición.

**Step 3:** `npx vitest run tests/productImageAndIntercomLayout.test.jsx` → PASS.
**Step 4: Validación visual** en viewport **360×720** (CSS de la Sunmi V2) y 1280×800: captura con carrito vacío, con "Ver Cesta" visible y con "Cesta Actual" abierta → el botón no tapa total, "Ver Cesta" ni "Procesar Pago".

**Step 5: Commit**
```bash
git add src/utils/productImageUrl.js src/components/common/ProductImage.jsx src/components/Sales src/components/Products/ProductCard.jsx src/views/ProductsView.jsx src/views/DashboardView.jsx src/components/Employees/EmployeeConsumptionModal.jsx src/components/Products/ComboFormModal.jsx src/components/IntercomModal.jsx src/views/SalesView.jsx tests/productImageAndIntercomLayout.test.jsx
git commit -m "fix(ui): ProductImage con host muerto bloqueado e Intercom sin tapar la cesta"
```

---

### Task 5: Release `v1.2.5` + Re-benchmark Comparable

**Files:** `package.json`, `package-lock.json` (`1.2.5`), `docs/perf/baseline-v1.2.5.md` (sección "Después")

**Step 1:** Suite completa `npx vitest run` + `npm run build` → verde.
**Step 2:** Re-benchmark con **exactamente** el método de T0 (preview, misma CPU ralentizada, 5 ventas, mediana/p90 desde `window.__djPerf`).

**Criterios de aceptación (relativos a T0):**
| Métrica | Criterio |
|---|---|
| `checkout.allocate` con device emparejado | ≤ 50 % de la mediana T0 y exactamente 1 llamada de red |
| `ui.addToCart` | ≥ 50 % de mejora o < 100 ms |
| `checkout.total` | mejora medible y documentada (meta fijada en la puerta de decisión de T0) |
| Peticiones a `oshexsmweswzbwaksvra` | 0 |
| Intercom tapando cesta / total | 0 casos en las 6 capturas |
| Números de venta duplicados en pruebas de convivencia/concurrencia | 0 |

**Step 3: Commit release** (sin push hasta aprobación)
```bash
git add package.json package-lock.json docs/perf/baseline-v1.2.5.md docs/plans/2026-12-15-optimizacion-velocidad-venta-pos.md
git commit -m "chore(release): v1.2.5 - velocidad de venta medida y optimizada"
```

**Step 4: Post-despliegue (tras aprobación de push):** vigilar 24 h con `scripts/daily-sync-audit.mjs` (duplicados = 0) y logs de Supabase (`allocate_sale_number` 200, sin `POS_SALE_NUMBER_*` inesperados). Ante cualquier duplicado: ejecutar `supabase_allocate_sale_number_rollback.sql` (el cliente vuelve solo al flujo anterior).
