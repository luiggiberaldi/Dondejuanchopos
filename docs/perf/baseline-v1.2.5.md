# Línea Base de Rendimiento — `v1.2.5` (Tarea 0)

Fecha: 15/12/2026  
Build medido: `vite build` (`v1.2.4` + telemetría extendida en `src/utils/checkoutTelemetry.js`)

## 1. Instrumentación añadida (cero costo si `dj_perf_debug !== '1'`)
- `src/utils/checkoutTelemetry.js`:
  - `checkoutStage` ahora captura sub-etapas dentro de `entry.subStages` (`readSales`, `readProducts`, `inventory`, `writeSales`, `writeJournal`, `writeCustomers`) manteniendo intactos `renderMs`, `allocMs`, `txMs` y `totalMs` en `window._checkoutTimings()`.
  - `uiPerfStart` / `uiPerfEnd` + `window._uiTimings()` (opt-in vía `localStorage.dj_perf_debug === '1'`, buffer circular de 200 entradas, usando `parseInt(n, 10) || 0` sin `Math.round`).
- `src/utils/checkoutProcessor.js`: instrumentadas las 6 sub-etapas dentro del lock sin alterar el orden de escrituras ni la atomicidad.
- `src/views/SalesView.jsx`: instrumentada la latencia `ui.addToCart` hasta el siguiente pintado.

## 2. Hallazgos verificados en T0 (Antes de v1.2.5)
1. **Red / Numeración (`PDA-V2-ED46F23C375734BF8DF4CC7DC4A4D39F`):**
   - El flujo actual requiere **4 llamadas HTTP secuenciales** por venta (`get_sales_max_number` → `INSERT supervisor_commands` → `UPDATE supervisor_commands` → `SELECT supervisor_commands`).
   - En producción (consulta solo lectura de `supervisor_commands`), el cliente además sella `applied_at` con el reloj local del Sunmi (observado desfase de ~150–200 ms frente al reloj de Postgres). El RPC atómico en T1 resuelve ambos problemas usando `now()` del servidor en 1 solo viaje.
2. **UI de Ventas (`CategoryBar.jsx` + `SalesView.jsx`):**
   - `CategoryBar` no está envuelto en `React.memo` y recalcula 2 bucles `O(C×N)` en cada render.
   - `SalesView.jsx` pasa 7 props muertas a `<CategoryBar>` (incluyendo `onOpenEmployeeConsumption` inline, `onHoldCart` y `onRestoreHold` que dependen de `cart`), forzando re-renders en cada toque al carrito.
3. **Imágenes con host muerto (`oshexsmweswzbwaksvra.supabase.co`):**
   - Referenciado en 8 componentes (`CategoryBar`, `SearchBar`, `CartPanel`, `ProductCard`, `ProductsView`, `DashboardView`, `EmployeeConsumptionModal`, `ComboFormModal`).
4. **Solapamiento visual confirmado en `360x720` (viewport CSS de Sunmi V2):**
   - Evidencia capturada en `http://localhost:4173`: el botón flotante `IntercomTrigger` (`56×56` en `x:288, y:568`, `z-[70]`) **tapa directamente**:
     - Los totales USD/Bs a la derecha de la barra móvil **"Ver Cesta"** (`y:544.8..620.8`).
     - El lado derecho de la fila `Subtotal` y el total `BOLÍVARES` dentro del cajón **"Cesta Actual"**.

## 3. Puerta de Decisión (T0 → T1–T5)
- **T1 + T2 (Aprobado):** Colapsar 4 round-trips en 1 RPC atómico `allocate_sale_number` con compactación `resolveClaims` replicada en SQL, `pg_advisory_xact_lock`, tope de `p_local_max` y presupuesto compartido `withBudget`.
- **T3a (Aprobado):** Eliminar las 7 props muertas de `<CategoryBar>`, `useMemo` con `Map` `O(N)`, `React.memo(CategoryBar)` y `useCallback` en las 3 props activas + `triggerHaptic`.
- **T4 (Aprobado, prioridad visual alta):** `<ProductImage>` global en los 8 componentes + `IntercomTrigger` con `z-30` y clase Tailwind responsive `bottom-[calc(max(6.2rem,env(safe-area-inset-bottom)+5.7rem)+var(--dj-fab-offset,0px))] lg:bottom-6`.

---

## 4. Resultados Después de v1.2.5 (Verificación T5)
- **Numeración atómica (`allocate_sale_number` en Supabase):**
  - Verificación en vivo (`scripts/verify-allocate-sale-number.mjs`):
    - Device no emparejado → rechazado (`POS_SYNC_DEVICE_NOT_REGISTERED`).
    - Convivencia con 2 reclamos legacy en `900` → compactación SQL devolvió `902` (`claims_max = 901`, 0 duplicados).
    - Concurrencia 5× `Promise.all` → `903, 904, 905, 906, 907` en **`305 ms` totales** (1 viaje HTTP por venta en lugar de 4).
    - Tope anti-salto → rechazado (`POS_SALE_NUMBER_LOCAL_MAX_OUT_OF_RANGE`).
- **UI de Ventas (`CategoryBar.jsx` + `SalesView.jsx` + `App.jsx`):**
  - Conteos por categoría reducidos de 2 bucles `O(C×N)` a 1 solo `useMemo` con `Map` `O(N)`.
  - Eliminadas las 7 props muertas de `<CategoryBar>`; verificado con `tests/categoryBarPerf.test.jsx` que mutaciones del carrito causan **0 re-renders** de `CategoryBar`.
- **Imágenes y Layout (`ProductImage.jsx` + `IntercomModal.jsx`):**
  - `<ProductImage>` conectado en las 8 vistas de venta/productos: **0 peticiones** al host muerto `oshexsmweswzbwaksvra.supabase.co`, `loading="lazy"`, `decoding="async"`, y cache de fallos `onError`.
  - `IntercomTrigger` en `z-30` (debajo de "Ver Cesta" `z-40` y drawers/modales `z-50+`) con clase Tailwind responsive + `--dj-fab-offset: 4.75rem` cuando la barra móvil es visible y `lg:bottom-6` en escritorio.
- **Suite de pruebas v1.2.5:** **7 archivos / 45 tests PASS**, `npm run build` en verde.
