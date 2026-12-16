# Auditoría UX y Operativa — Pestaña `Caja → Descuentos` (Monitor Supervisor)

**Fecha:** 2026-12-15  
**Calificación inicial:** 7.0 / 10 → **Post-aplicación:** 8.8 / 10  
**Estado:** Todos los puntos (#1 al #7) aplicados y verificados el 2026-12-15.

## Cobertura del flujo auditado
- `src/components/Monitor/MonitorDescuentosTab.jsx` (Captura real + Código)
- `src/components/Monitor/PendingDiscountApprovalsBanner.jsx` (Captura real + Código)
- `src/components/Sales/DiscountApprovalWaitModal.jsx` (Captura real + Código)
- `src/components/Sales/DiscountModal.jsx` (Captura real + Código)
- `src/components/Monitor/SaleDetailModal.jsx` y `src/components/Settings/DiscountPolicySettings.jsx` (Solo en código)
- `src/hooks/useMonitorSync.js` y `src/views/OwnerMonitorView.jsx` (Solo en código)

## Hallazgos críticos y mejoras aplicadas (2026-12-15)
1. **Aprobaciones y rechazos visibles al instante (`#1` y `#7`):**
   - `fetchRecentDiscountApprovals` en `src/utils/discountApprovalService.js` + evento optimista `dj_discount_decision_submitted` desde `PendingDiscountApprovalsBanner.jsx`.
   - En `Turno Activo` aparecen al instante las aprobaciones recientes esperando cobro en caja (`✅ Aprobada · Esperando cobro en caja`).
   - Nuevo filtro `Aprob. / Rechazos` con bitácora de todas las aprobaciones y rechazos (artículos, montos `$` y `Bs`, quién decidió y motivo de rechazo).
2. **Exactitud del KPI "Descontado (Turno)" en Bolívares (`#2`):**
   - Ahora suma `sale.discountAmountBs` exacto con `sumR` (`dinero.js`), usando conversión por tasa solo como respaldo en ventas históricas sin `discountAmountBs`.
3. **Ahorro de egress en Supabase (`#3`):**
   - En `OwnerMonitorView.jsx` se redujo de 2 descargas completas de `bodega_sales_v1` (1.5s y 4.5s) a 1 sola descarga diferida (3s).
   - En `PendingDiscountApprovalsBanner.jsx` se eliminó el polling cada 6s (0 bytes en reposo; 100% Realtime + catch-up al volver a primer plano).
4. **Alcance oficial de turno abierto (`#4`):**
   - `MonitorDescuentosTab.jsx` ahora usa `getOpenShiftMovements(sales)` (`src/utils/shiftScope.js`) para coincidir 100% con `Caja → Turno Activo`.
5. **Auto-revisado para aprobaciones del Supervisor/Admin (`#5`):**
   - Ventas con `discountAuthMode` en `supervisor_remote`, `admin_pin` o `admin_direct` se consideran revisadas automáticamente sin duplicar clics en `Sin Revisar`.
6. **Coherencia visual sin `%` (`#6`):**
   - Ícono `Tag` en la sub-pestaña `Descuentos` y en el estado vacío, con lenguaje llano de mostrador.
