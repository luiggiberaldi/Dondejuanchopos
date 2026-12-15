# Auditoría de Rapidez y Fluidez General — Donde Juancho POS

- **Fecha:** 15-12-2026
- **Dispositivos objetivo:** Terminal táctil Sunmi V2 (PDA caja principal), laptop de caja `1366×768` y celular económico `360×800`
- **Calificación inicial:** 7.2 / 10 (primera auditoría global de rapidez del sistema)
- **Estado:** **Todos los puntos de la auditoría quedaron aplicados** el 15-12-2026: urgentes + victorias rápidas (**1 al 6**), cambio/recarga de pestañas (**A al D**) y mejoras de fondo (**7 al 9**).

---

## Cambio y recarga de pestañas aplicados hoy (A al D)

- **A. Precarga silenciosa de pestañas principales (`App.jsx`, `DesktopNavRail.jsx`):** al quedar libre el equipo tras abrir Inicio (vía `requestIdleCallback` / `setTimeout`) o al acercar el dedo/mouse a una pestaña (`onPointerEnter` / `onTouchStart`), se precargan `SalesView`, `ProductsView` y `CustomersView` para que la primera apertura sea instantánea.
- **B. Cambio de pestaña con prioridad al toque (`App.jsx`):** navegación envuelta en `startTransition` para que la barra responda de inmediato sin congelar el botón.
- **C. Recarga inteligente en `ReportsView.jsx` y `KardexView.jsx`:** solo releen IndexedDB si llegaron ventas o movimientos nuevos (`dirtyRef`) mientras la pestaña estaba oculta; volver a ellas sin cambios toma 0 ms.
- **D. Caché compartida en memoria y deduplicación de lecturas (`storageService.js`):** caché de lectura UI (TTL 4 s + deduplicación de lecturas simultáneas + invalidación automática ante cualquier escritura o evento externo) para las 5 colecciones grandes (`bodega_sales_v1`, `bodega_products_v1`, `bodega_customers_v1`, `bodega_kardex_v1`, `bodega_inventory_operations_v1`), evitando releer varios MB del disco al alternar pestañas cuando hay muchos datos.

---

## Puntos aplicados hoy (1 al 6)

1. **Arranque inicial más liviano (`-734 KB` diferidos bajo demanda):**
   - `App.jsx`: `PairingScanScreen` (`html5-qrcode`, **347.60 KB**) pasó a carga diferida (`React.lazy` + `Suspense`), reduciendo `NormalAppRoot` de **923.3 KB** a **596.33 KB**.
   - `ticketGenerator.js` y `dailyCloseGenerator.js`: `jsPDF` (**387.23 KB**) pasó a importación dinámica (`await import('jspdf')`) dentro de `generateTicketPDF` y `generateDailyClosePDF`, cargándose solo al generar un PDF.
2. **Cobro sin bloqueo cuando no hay internet o la señal falla:**
   - `saleNumberAllocator.js`: cortocircuito inmediato (`0 ms`) cuando `navigator.onLine === false`, más enfriamiento temporal de red de 45 segundos tras un timeout o fallo de red (limpiado automáticamente al volver el evento `online`) para no hacer esperar 2.5 s en cada venta consecutiva.
3. **Pestañas ocultas en pausa tras cada venta:**
   - `useDashboardData.js` y `CustomersView.jsx`: si la pestaña está oculta (`!isActive`) cuando llega `sales-updated` o `storage`, solo marca `dirtyRef.current = true` y recarga desde IndexedDB únicamente cuando el usuario entra a esa pestaña.
4. **Métricas de "Más vendidos" y ganancia de turno indexadas en `Map` (`O(P)`):**
   - `useDashboardMetrics.js` (`shiftTopProducts`, `topProducts`, `todayTopProducts`) y `useMonitorShiftMetrics.js` (`activeShiftMetrics`) reemplazaron las búsquedas anidadas `products.find(...)` por índices `Map` construidos una sola vez.
5. **Paginación y búsqueda fluida en Kardex y Clientes:**
   - `KardexView.jsx`: paginación de 50 en 50 movimientos con `usePagination` + `PaginationBar` y filtro diferido con `useDeferredValue(searchQuery)`.
   - `CustomersView.jsx`: `filteredCustomers` envuelto en `useMemo` con `useDeferredValue(searchTerm)`.
6. **Fuentes no bloqueantes y fin del polling cada 3 segundos:**
   - `index.html`: retirada `DM Mono` (redundante con `JetBrains Mono`) y carga no bloqueante de Google Fonts (`media="print" onload="this.media='all'"` + `<noscript>`).
   - `DashboardView.jsx`: reemplazado `setInterval(..., 3000)` de `Notification.permission` por verificación al enfocar la ventana (`focus` / `visibilitychange`).

---

## Mejoras de fondo aplicadas hoy (7, 8 y 9)

7. **Escritura más liviana en cobro y barrido inteligente cada 60 s:**
   - `checkoutProcessor.js`: `bodega_sales_journal_v1` acotado a los últimos **40 cobros** (en vez de 500 snapshots completos), reduciendo ~92% el peso clonado y escrito en cada cobro.
   - `useCloudSync.js`: `periodicCleanKeys` salta las claves ya confirmadas sin cambios locales en 4 de cada 5 ciclos de 60 s (manteniendo un barrido completo cada 5 min y al reconectar), evitando leer y serializar megabytes de IndexedDB cada minuto cuando la caja está quieta.
8. **Grilla persistente en Caja, tarjetas memoizadas y reloj del Monitor optimizado:**
   - `CategoryBar.jsx`: la cuadrícula de 30 tarjetas se oculta con CSS (`hidden`) al buscar en vez de desmontarse y recrearse desde cero.
   - `CartPanel.jsx` y `ProductCard.jsx` envueltos en `React.memo`, y `discountData` memoizado en `SalesView.jsx`.
   - `useMonitorShiftMetrics.js`: el reloj de tiempo transcurrido bajó de 30 s a 60 s y se pausa cuando la pestaña está oculta.
9. **Efectos gráficos livianos para hardware económico (Sunmi V2 / móvil):**
   - `App.jsx`: sustituido `backdrop-blur-xl` de la barra inferior fija por fondo oscuro sólido (`bg-slate-900 dark:bg-slate-950`).
   - `CategoryBar.jsx`: sustituido `transition-all` en tarjetas de producto por `transition-colors transition-transform`.
