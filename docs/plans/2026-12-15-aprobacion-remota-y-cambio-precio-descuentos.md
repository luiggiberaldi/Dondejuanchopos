# Plan de Implementación — Aprobación Remota de Descuentos, Solo `$ / Bs` y Cambio de Precio en Caja

**Fecha:** 2026-12-15  
**Proyecto:** Donde Juancho POS (Precios al Día)  
**Enfoque:** Cero DDL (sin nuevas tablas ni migraciones en Supabase), 100% compatible con RLS existente, `dinero.js` obligatorio, offline-resilient con respaldo por PIN de Admin en caja.

---

## 1. Decisiones Acordadas con el Dueño
1. **Bloqueo total por defecto para `CAJERO`:** Todo descuento aplicado por un cajero (sin límite de monto para solicitarlo) requiere aprobación explícita antes de liberar el cobro. Un usuario con rol **`ADMIN`** en caja cobra directo sin pedirse aprobación a sí mismo.
2. **Momento de la aprobación:** Se dispara **al pulsar "Cobrar"** (1 sola solicitud consolidada por venta con todo el carrito, evitando spam y bloqueos mientras el cajero escanea).
3. **Doble vía de aprobación en la pantalla de espera:**
   - **Vía principal (Remota):** Solicitud en tiempo real + notificación push al Monitor del Supervisor con botones **Aprobar / Rechazar**.
   - **Vía de respaldo (Presencial / Offline):** Enlace/botón **"Aprobar con PIN de Admin aquí"** en el mismo modal de espera para cuando el dueño está en el local o falla el internet.
4. **Solo `$` y `Bs` (sin `%`):** Se elimina el porcentaje (`%`) de la UI de descuentos tanto por artículo como general.
5. **Cambio de precio directo en artículo (como descuento):** En cada producto del carrito se puede escribir el **Precio final** (en `$` o `Bs`, por defecto) o **Restar monto** (en `$` o `Bs`).
   - **No modifica el catálogo/inventario.**
   - **Solo permite bajar el precio** (bloquea precios mayores al original).
   - **Doble precio (`dual_usd` / `bs_fijo`):** El cajero elige la moneda en la que acordó el precio (`$` o `Bs`); `FinancialEngine` ajusta la otra moneda proporcionalmente al doble precio real del producto y muestra en vivo ambos valores antes de confirmar.

---

## 2. Arquitectura Técnica (Cero DDL, 100% RLS-Safe)

### Protocolo en Tiempo Real POS ↔ Monitor
Reutiliza `supervisor_commands` (tabla ya probada con RLS + Realtime) + `device_messages` (dispara la Edge Function `intercom-push` para Web Push de alta prioridad):

1. **POS crea solicitud (`discount_approval_request`):**
   - Calcula `approvalHash` determinista del carrito + descuentos (IDs, cantidades, precios unitarios, descuentos por ítem, descuento global, totales USD y Bs).
   - Inserta en `supervisor_commands` (`command_type: 'inventory_update'`, `status: 'pending'`, `payload: { action: 'discount_approval_request', requestId, approvalHash, expiresAt (+5 min), cashierName, subtotalUsd, subtotalBs, totalUsd, totalBs, discountUsd, discountBs, reasonLabel, note, items: [...] }`).
   - Inserta alerta corta en `device_messages` (`sender_role: 'pos'`, `sender_name: '🔐 Aprobación Descuento'`) → dispara Web Push al celular del Supervisor y evento `dj_discount_approval_requested` en el Monitor abierto.
   - `useSupervisorCommands.js` ignora `discount_approval_request` y `discount_approval_decision` en el router general de comandos (los maneja el módulo dedicado de aprobaciones).

2. **Monitor responde (`discount_approval_decision`):**
   - El Monitor muestra un **banner/tarjeta de aprobación en vivo** visible desde cualquier pestaña (y también en `Caja → Descuentos`) con:
     - Cajero, motivo, detalle de artículos (`$25.00 → $20.00`), total descuento en `$` y `Bs`, contador regresivo.
     - Botones **✅ Aprobar** y **❌ Rechazar** (con motivo breve opcional).
   - Al tocar Aprobar/Rechazar, el Monitor **inserta** en `supervisor_commands` (`status: 'pending'`, `command_type: 'inventory_update'`, `payload: { action: 'discount_approval_decision', requestId, approvalHash, decision: 'approved' | 'rejected', decidedBy, decidedAt, rejectReason }`). *(Usa INSERT `pending`, el mismo camino RLS probado de todos los comandos del Monitor).*

3. **POS recibe respuesta en vivo:**
   - El modal de espera escucha Realtime (`supervisor_commands` INSERT) + polling rápido de respaldo cada 2s.
   - Al recibir `decision` para su `requestId`:
     - Marca tanto la `decision` como la `request` original como `applied` en Supabase.
     - Si **`approved`** y `approvalHash` coincide con el carrito actual y no expiró → guarda aprobación en memoria (`approvedHash`, `approvedBy`, `authMode: 'supervisor_remote'`), cierra el modal de espera y abre `CheckoutModal` al instante.
     - Si **`rejected`** → muestra toast/aviso claro con el motivo y vuelve al carrito sin perder productos.
   - **Cancelación por el cajero:** Si pulsa *"Cancelar solicitud"*, marca la `request` como `applied` (con cancelación) para que desaparezca del Monitor y vuelve al carrito.
   - **Invalidación anti-trampa:** Si después de aprobar el cajero cierra `CheckoutModal` y modifica cualquier producto, cantidad o descuento del carrito, el `approvalHash` cambia y la aprobación queda invalidada automáticamente.

---

## 3. Fases de Implementación

### Fase 1 — Política y Motor de Aprobación (`src/utils/`)
- **`src/utils/discountPolicy.js`**:
  - Agregar flag `requireSupervisorApproval: true` a `DEFAULT_DISCOUNT_POLICY` y `normalizeDiscountPolicy` (por defecto `true`: bloqueo total para `CAJERO` hasta aprobación).
  - Agregar helper puro `computeCartApprovalHash(cart, discountData, totals)` (determinista, usando `round2`).
  - Agregar helper puro `computePriceOverrideDiscount({ baseUsd, baseBs, currency, newPrice })` que valida `newPrice >= 0 && newPrice < base` y devuelve el descuento exacto (`type: 'fixed' | 'fixed_bs'`, `value: subR(base, newPrice)`).
  - Actualizar `evaluateDiscountAuthorization` para que:
    - Si `userRole === 'ADMIN'` → siempre autorizado directo (`authMode: 'admin'`).
    - Si `policy.requireSupervisorApproval === true` → cualquier descuento de `CAJERO` no tiene límite de monto pero requiere aprobación al cobrar (`requiresApprovalAtCheckout: true`).
- **`src/utils/discountApprovalService.js`** *(nuevo)*:
  - `createDiscountApprovalRequest({ primaryDeviceId, payload })`: inserta `discount_approval_request` en `supervisor_commands` + alerta `🔐 Aprobación Descuento` en `device_messages`.
  - `cancelDiscountApprovalRequest({ requestId })`: marca la solicitud como cerrada/cancelada para limpiar la cola del Monitor.
  - `fetchPendingDiscountApprovals({ primaryDeviceId })`: obtiene solicitudes pendientes no expiradas (y no resueltas por una `decision` posterior) para el Monitor.
  - `submitDiscountApprovalDecision({ primaryDeviceId, monitorDeviceId, requestId, approvalHash, decision, decidedBy, rejectReason })`: inserta la decisión desde el Monitor.
  - `pollDiscountApprovalDecision({ primaryDeviceId, requestId })`: consulta si ya llegó decisión (respaldo de Realtime).
  - `acknowledgeApprovalRows({ requestRowId, decisionRowId })`: marca ambas filas como `applied` desde el POS.
- **`src/hooks/useSupervisorCommands.js`**:
  - Ignorar `action === 'discount_approval_request'` y `action === 'discount_approval_decision'` para no procesarlos como comandos de inventario.

### Fase 2 — Modal de Descuento y Cambio de Precio en Caja (Solo `$` y `Bs`)
- **`src/components/Sales/DiscountModal.jsx`**:
  - Eliminar `%` completamente; dejar selector de moneda **`$` | `Bs`**.
  - En modo **Artículo (`targetItem`)**:
    - Selector de modo: **`Cambiar precio`** *(por defecto)* vs **`Restar monto`**.
    - En **`Cambiar precio`**, el cajero escribe el precio final deseado (ej. `20` en `$` o `25000` en `Bs`); valida que sea estrictamente menor al precio actual (`< base`) y calcula automáticamente el descuento equivalente (`fixed` o `fixed_bs`) con `dinero.js`.
    - Muestra vista previa en vivo en ambas monedas: *"Queda en: \$20,00 / Bs 22.400,00 (Desc: -\$5,00 / -Bs 5.600,00)"*.
    - Si el producto es doble precio (`dual_usd` / `bs_fijo`), muestra nota breve orientativa: *"Doble precio — elige la moneda en que acordaste el precio."*
    - Guarda metadatos opcionales `mode: 'price_override'` para que al supervisor le aparezca explícito `"Precio cambiado: $25.00 → $20.00"`.
  - En modo **Descuento general (carrito)**:
    - Solo **`$` | `Bs`** (sin `%`), restando monto al total del carrito.
  - Motivo obligatorio (1 toque) sigue igual.
  - Quitar el bloqueo por PIN dentro de `DiscountModal` cuando `requireSupervisorApproval === true` (porque el cajero puede aplicar/ajustar descuentos en el carrito libremente y la aprobación —remota o por PIN— ocurre consolidada al pulsar **Cobrar**).
- **`src/components/Sales/CartPanel.jsx`**:
  - Cambiar el icono `%` del botón por artículo a un icono de etiqueta/precio (`Tag` o texto corto `Precio / Desc`) y reflejar claramente cuando un artículo tiene precio ajustado (`$25.00 → $20.00`) o un aviso suave *"Requiere aprobación al cobrar"* para `CAJERO`.

### Fase 3 — Modal de Espera de Aprobación al Pulsar "Cobrar" (`SalesView.jsx`)
- **`src/components/Sales/DiscountApprovalWaitModal.jsx`** *(nuevo)*:
  - Se abre automáticamente al pulsar **Cobrar** si `userRole !== 'ADMIN'`, hay descuentos en el carrito (`discountAmountUsd > 0 || discountAmountBs > 0`) y el `approvalHash` actual no ha sido aprobado todavía.
  - Muestra:
    - Resumen de la solicitud (artículos ajustados `orig → final`, descuento total `$` / `Bs`, motivo).
    - Estado en vivo: *"Esperando aprobación del Supervisor..."* con contador regresivo (5 min) y spinner suave.
    - Botón secundario: **"Aprobar con PIN de Admin aquí"** → despliega input de PIN (verificado con `verifyPin` contra usuarios `ADMIN` activos, sin cambiar de sesión). Si el PIN es válido, cancela la solicitud remota pendiente y libera el cobro inmediatamente (`authMode: 'admin_pin'`).
    - Botón **"Cancelar y volver al carrito"**.
    - Si el supervisor **rechaza**, muestra mensaje claro (con motivo si lo escribió) y botón para volver al carrito.
    - Si no hay internet al pulsar Cobrar, muestra aviso *"Sin conexión para aprobación remota — usa PIN de Admin en caja para autorizar"*.
- **`src/views/SalesView.jsx`**:
  - Interceptar `onCheckout` (tanto en desktop `CartPanel` como en mobile `CartPanel`) mediante `handleRequestCheckout()`:
    - Si es `ADMIN` o no hay descuento o `approvedDiscount?.hash === currentApprovalHash` (y no expiró) → abre `CheckoutModal` directo.
    - Si es `CAJERO` con descuento pendiente de aprobar → abre `DiscountApprovalWaitModal`.
  - Mantener `approvedDiscount` en estado; si cambia `currentApprovalHash` (el cajero toca el carrito), invalidarlo automáticamente.
  - Pasar `approvedBy` y `authMode` (`'supervisor_remote'` | `'admin_pin'` | `'admin'`) a `checkoutProcessor` para que quede trazabilidad exacta en la venta y en `MonitorDescuentosTab`.

### Fase 4 — Panel de Aprobación en Vivo en el Monitor del Supervisor
- **`src/hooks/useDeviceIntercom.js`**:
  - Emitir también evento `window` `'dj_discount_approval_requested'` cuando llegue un `device_messages` con `sender_name` conteniendo `'Aprobación Descuento'` o prefijo `'🔐'`.
- **`src/components/Monitor/PendingDiscountApprovalsBanner.jsx`** *(nuevo)*:
  - Tarjeta destacada que aparece arriba en `OwnerMonitorView.jsx` (visible desde **cualquier pestaña**) siempre que existan solicitudes de aprobación pendientes no expiradas.
  - Muestra:
    - Badge pulsante *"Solicitud de Descuento en Vivo"* + nombre del cajero + tiempo restante.
    - Lista de artículos con cambio de precio (`Cerveza Solera Caja: $25.00 → $20.00`) o descuento general.
    - Total original → Total final (`$ / Bs`) y monto descontado.
    - Motivo del cajero.
    - Botones grandes: **✅ Aprobar venta** y **❌ Rechazar**.
- **`src/views/OwnerMonitorView.jsx`** & **`src/components/Monitor/MonitorDescuentosTab.jsx`**:
  - Suscribirse a `dj_discount_approval_requested` + Realtime en `supervisor_commands` para cargar solicitudes al instante (con sonido/toast + `Notification` API del navegador).
  - Mostrar `PendingDiscountApprovalsBanner` en la cabecera del Monitor y reflejar las ventas aprobadas con badge diferenciado: **`Aprobado remoto`** / **`PIN Admin`** / **`Admin`**.
- **`src/components/Settings/DiscountPolicySettings.jsx`**:
  - Agregar el switch principal **"Exigir aprobación del Supervisor en todos los descuentos"** (activado por defecto) visible y configurable tanto desde PC (`ADMIN`) como desde Monitor. Cuando está activo, oculta/colapsa los topes autónomos para no confundir; si algún día el dueño decide desactivarlo, los topes autónomos vuelven a aparecer.

### Fase 5 — Trazabilidad y Verificación
- **Pruebas unitarias (`vitest`)**:
  - `tests/discountPolicy.test.js`: agregar pruebas de `computePriceOverrideDiscount` (USD, Bs, doble precio, bloqueo de aumento de precio), `computeCartApprovalHash` (inmutabilidad y cambio al alterar carrito), y modo `requireSupervisorApproval: true`.
  - `tests/discountApprovalService.test.js` *(nuevo)*: creación de solicitud, cancelación, envío de decisión, filtrado de expiradas/ya decididas.
- **Build de producción**: `npm run build` sin errores.
- **Prueba en vivo**: verificar flujo completo Cajero → Cambiar precio en `$` y `Bs` → Cobrar → Aprobación remota desde Monitor + respaldo por PIN de Admin.

---

## 4. Archivos a Crear / Modificar
- **Nuevos:**
  - `src/utils/discountApprovalService.js`
  - `src/components/Sales/DiscountApprovalWaitModal.jsx`
  - `src/components/Monitor/PendingDiscountApprovalsBanner.jsx`
  - `tests/discountApprovalService.test.js`
- **Modificados:**
  - `src/utils/discountPolicy.js`
  - `src/hooks/useSupervisorCommands.js`
  - `src/hooks/useDeviceIntercom.js`
  - `src/components/Sales/DiscountModal.jsx`
  - `src/components/Sales/CartPanel.jsx`
  - `src/views/SalesView.jsx`
  - `src/views/OwnerMonitorView.jsx`
  - `src/components/Monitor/MonitorDescuentosTab.jsx`
  - `src/components/Settings/DiscountPolicySettings.jsx`
  - `tests/discountPolicy.test.js`
