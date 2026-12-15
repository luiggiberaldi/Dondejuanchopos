# Auditoría UX y Operativa — Pestaña «Vender» (1366×768 Táctil)

- **Fecha:** 15-12-2026
- **Dispositivo evaluado:** Laptop táctil `1366×768` (y compatibilidad móvil `360×800`)
- **Calificación inicial:** 6.8 / 10 (primera auditoría registrada de la pestaña)
- **Estado:** Los **12 puntos completos (1 al 12)** + 2 bugs de Caja/doble precio detectados en pruebas reales quedaron **aplicados** el 15-12-2026.

---

## Puntos aplicados hoy (1 al 9)

### Urgentes (Integridad de dinero, bloqueo y uso táctil)
1. **Precio exacto en tarjetas con Bolívar fijo (`bs_fijo`):** `CategoryBar.jsx` y `SearchBar.jsx` ahora muestran el mismo precio USD y Bs que entra a la cesta (usando `calculatePricing`) y un sello visible **"Bs Fijo"** para evitar saltos sorpresa.
2. **Botón `✕` de borrar producto siempre visible en pantalla táctil:** `CartPanel.jsx` dejó el botón de eliminar visible de forma permanente (`36×36px`) sin depender de pasar el mouse.
3. **Freno contra doble toque y motor único de dinero (`dinero.js`):**
   - Agregado bloqueo `isSubmitting` + estado `"Procesando..."` / `"Agregando..."` en `useCheckoutCalculations.js`, `CheckoutModal.jsx`, `CustomAmountModal.jsx` y `AperturaCajaModal.jsx`.
   - Reemplazados redondeos y multiplicaciones directas fuera de `dinero.js` en `usePaymentState.js`, `PaymentInputs.jsx`, `CustomAmountModal.jsx`, `CheckoutModal.jsx`, `CartPanel.jsx`, `ReceiptModal.jsx` y `ModularComboPickerModal.jsx`.
4. **Pie fijo en modales altos para `768px` de altura:** Aplicado pie fijo (`sticky bottom-0` / `shrink-0`) con cuerpo desplazable en `ModularComboPickerModal.jsx`, `DeferredConsumptionModal.jsx`, `EmployeeConsumptionModal.jsx`, `AperturaCajaModal.jsx` y `DiscountModal.jsx`.

### Victorias rápidas (Ergonomía táctil y rendimiento)
5. **Agotados al fondo + filtro "Solo disp.":** `SalesView.jsx` ordena productos con existencia primero y oculta agotados por defecto (preferencia guardada en `pos_hide_out_of_stock`), con botón táctil en `CategoryBar.jsx` para alternar en 1 toque.
6. **Cuadrícula de 4 columnas cómodas en `1366×768`:** `CategoryBar.jsx` pasó de 5 columnas angostas (`~168px`) a 4 columnas (`~212px`) y retiró códigos internos largos de las tarjetas visuales (el escáner y el buscador siguen funcionando igual).
7. **Controles táctiles ≥ 44px:** Ampliados chips de categoría, `Monto Libre`, toggle de agotados, botones `− / +` y `%` en `CartPanel.jsx`, `ModularComboPickerModal.jsx`, `DeferredConsumptionModal.jsx`, `EmployeeConsumptionModal.jsx` y botones `"Todo"` de vuelto en `PaymentLeftColumn.jsx`.
8. **"Vaciar" dentro de la Cesta:** Movido a la cabecera de `CartPanel.jsx` y visible solo con artículos; ocultado `"Añadir Descuento General"` con la cesta vacía y eliminada la fila redundante de `AYUDA (?)` / `VACIAR CESTA F4` en `CategoryBar.jsx`.
9. **Rendimiento en catálogo y cobro:** `CategoryBar.jsx` resuelve `bsRoundingStep` y `allow_negative_stock` una sola vez en vez de consultar `localStorage` por cada tarjeta; `CheckoutModalPOS/index.jsx` memoiza las listas normalizadas de métodos de pago.

---

## Mejoras de fondo aplicadas (10, 11 y 12) + bugs de Caja/doble precio
- **10. Pantalla completa en laptop (`+96px` de altura):** `App.jsx` oculta la barra inferior fija en escritorio (`lg:hidden`) cuando `activeTab === 'ventas'` y pasa `pb-24 lg:pb-3`; `SalesView.jsx` incorpora un botón compacto `☰` en la esquina superior izquierda con todas las pestañas y el acceso al Chat (con contador de no leídos).
- **11. Selector centrado de Unidad / Caja / ½ Caja y Pesaje:** `SearchBar.jsx` muestra `hierarchyPending` y `weightPending` en modales centrados táctiles con precios calculados desde `calculatePricing` (sin `$` vacío) y alerta visible cuando `boxUnits <= 1` o `halfBoxUnits <= 1`.
- **12. Español de mostrador, íconos vectoriales y PIN en reversión:** `PaymentFooter.jsx` (`COBRAR` y `SELECCIONA UN CLIENTE`), `SalesView.jsx` (`MESAS / Sin cuotas`, `Manual`), `App.jsx` (`Sin internet (guardando en caja)`), `CategoryBar.jsx` (`Agotado`, `disp.`), reemplazo de emojis sueltos por íconos `lucide-react` (`CartPanel`, `CheckoutPaymentBars`, `ModularComboPickerModal`, `WalletSection`, `PaymentWarningModal`, `AperturaCajaModal`), y PIN de administrador requerido para "Deshacer ronda" en `DeferredConsumptionModal.jsx`.
- **Corrección de salto de precio en Cesta (`SalesView.jsx`):** el `useEffect` que sincroniza la cesta al cambiar el catálogo ahora usa `calculatePricing(..., mode, bsRoundingStep)` igual que `addToCart`, eliminando el cambio de monto al agregar cajas, medias cajas o productos de doble precio / `bs_fijo`.
