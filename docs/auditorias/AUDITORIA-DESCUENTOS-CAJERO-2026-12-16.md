# Auditoría de Lógica y Seguridad — Descuentos del Cajero

- **Fecha:** 16-12-2026
- **Calificación inicial:** 6.2 / 10 (primera auditoría completa del lado del cajero; complementa `AUDITORIA-DESCUENTOS-MONITOR-2026-12-15.md`)
- **Estado:** Los **4 bloques urgentes y victorias rápidas (#6 al #9)** quedaron **aplicados** el 16-12-2026. Los **2 bloques de fondo (#10 y #11)** quedan opcionales para una segunda ronda.

---

## Puntos aplicados hoy (#6 al #9)

6. **Blindaje de `F9` + candado final en `checkoutProcessor.js` + `bsRoundingStep`:**
   - `useSalesKeyboard.js` y `SalesView.jsx`: eliminado el listener duplicado de `F9`; ahora `F9` siempre pasa por `handleRequestCheckout` y se bloquea cuando `showApprovalWaitModal` está abierto (cierra el bypass de aprobación por teclado).
   - `checkoutProcessor.js` y `useCheckoutFlow.js`: añadido `bsRoundingStep` al cálculo de totales en checkout y candado final para `rol === 'CAJERO'` que rechaza cualquier venta con descuento si no tiene aprobación válida (`supervisor_remote` / `admin_pin`) o no supera la política activa.
7. **Fin de la doble rebaja en "Desc. total", protección "Bajo costo" combinada y limpieza al cambiar cantidad:**
   - `SalesView.jsx`: en modo descuento global se pasa a `DiscountModal` el subtotal neto tras descuentos de artículos (`subR(cartSubtotalUsd, itemDiscountsTotalUsd)` y su equivalente en Bs), evitando descontar dos veces.
   - `discountPolicy.js`: `evaluateDiscountAuthorization` evalúa `belowCost` sobre el total neto real de la venta (restando también los descuentos previos de artículos).
   - `SalesView.jsx` (`addToCart` y `updateQty`): si cambia la cantidad de un producto con descuento aplicado, se retira su descuento con aviso toast para evitar productos en `$0.00` o desfases con "Precio final".
8. **Quitar descuento general sin borrar los individuales + alerta "Bajo costo" en el Monitor:**
   - `SalesView.jsx`: `handleClearGlobalDiscount` conectado a la `X` de la cabecera de `CartPanel` (solo quita el descuento global, respetando los descuentos de cada producto).
   - `PendingDiscountApprovalsBanner.jsx`: muestra alerta roja **"Venta por debajo del costo"** a nivel de totales cuando el descuento global deja la venta por debajo del costo total.
9. **Aviso de doble precio, pie fijo en `768px` y alertas/tickets en descuentos solo en Bs:**
   - `DiscountModal.jsx`: corregido `isDualPriceItem` usando `pricingMode` (`bs_fijo` / `dual_usd`), `priceBsManual` y `priceBsUsdRef`; separado el pie de acciones (`Quitar` / `Aplicar`) en un footer fijo (`shrink-0 border-t`) fuera del scroll del formulario.
   - `useCheckoutFlow.js`, `discountAlertPush.js`, `ticketGenerator.js` y `ticketHtmlTemplate.js`: activan alertas push y línea de descuento en tickets también cuando `discountAmountBs > 0` aunque `discountAmountUsd === 0`.

---

## Mejoras de fondo pendientes (opcionales — segunda ronda)

10. **Blindaje de `DiscountApprovalWaitModal`:** cancelar limpiamente solicitudes aún en `'sending'`, bloquear doble clic en Cancelar/Reenviar, detectar caída de internet en estado `'waiting'` para abrir el respaldo de PIN Admin automáticamente, congelar la aprobación al abrir `CheckoutModal` y propagar `approvedBy`/`authMode` a los ítems descontados.
11. **Topes editables en `DiscountPolicySettings.jsx` + limpieza de `dinero.js`:** mostrar y permitir editar `maxUsdPerSale`, `maxPercentPerSale`, `maxUsdPerShift` y `requireReason` cuando se desactive la aprobación remota; unificar `computeShiftDiscountsUsd` con `getOpenShiftMovements` y migrar las operaciones flotantes restantes a `dinero.js`.
