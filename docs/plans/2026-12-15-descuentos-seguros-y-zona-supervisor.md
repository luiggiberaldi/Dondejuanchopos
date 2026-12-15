# Plan de Implementación: Descuentos Seguros para Cajero + Zona de Descuentos y Alertas Push en Supervisor

**Objetivo:** Permitir que el cajero (`CAJERO`) aplique descuentos en caja de forma segura mediante topes configurables desde PC (perfil `ADMIN`) y desde el Monitor Supervisor, motivo obligatorio, autorización por PIN de Admin al exceder topes, una **Zona de Descuentos** dedicada en el Monitor, y **notificación Web Push inmediata al Supervisor por cada descuento otorgado** (con cola offline-first).

**Arquitectura:**
- **Cero DDL en Supabase:** La política de descuentos (`dj_discount_policy_v1`) se sincroniza bidireccionalmente entre PC Admin y Monitor usando `supervisor_commands` (mismo patrón probado de `instance_gate` / `sale_number_claim`: `INSERT` con `status='pending'` y confirmación `'applied'` para respetar RLS).
- **Web Push real inmediato:** Se reutiliza la infraestructura productiva existente (`device_messages` → trigger `intercom_enqueue_push` → Edge Function `intercom-push` → `device_push_subscriptions`), con cola local persistente en IndexedDB/localStorage para despachar alertas pendientes si la caja facturó sin internet.
- **Finanzas estrictas:** Todos los cálculos de topes, porcentajes, acumulados del turno y piso de costo usan exclusivamente `src/utils/dinero.js` (`round2`, `mulR`, `subR`, `sumR`, `divR`).

**Stack:** React + Vite, Vitest, IndexedDB (`storageService`), `dinero.js`, `crypto.js` (PBKDF2 `verifyPin`), Supabase (`supervisor_commands`, `device_messages`), Web Push (`intercom-push`).

---

## Política de Descuentos (`dj_discount_policy_v1`)

Estructura del objeto de configuración (editable desde PC `ADMIN` y desde Monitor Supervisor):

```js
export const DEFAULT_DISCOUNT_POLICY = Object.freeze({
    enabledForCashier: true,       // Habilita o deshabilita descuentos para CAJERO
    maxPercentPerSale: 5,          // % máximo autónomo por venta (0 = siempre pide PIN Admin)
    maxUsdPerSale: 1.00,           // Tope fijo en USD por venta (se aplica el menor entre % y USD)
    maxUsdPerShift: 5.00,          // Tope acumulado en USD por turno activo del cajero
    blockBelowCost: true,          // Bloquea si el descuento deja la venta por debajo del costo
    requireReason: true,           // Obliga a elegir motivo rápido
    notifySupervisorPush: true,    // Envía push al supervisor por TODOS los descuentos
    updatedAt: null,
    updatedBy: null,               // 'ADMIN (PC)' | 'SUPERVISOR (Monitor)'
});
```

Motivos rápidos predefinidos (1 toque en la Sunmi V2):
1. `redondeo` — Redondeo / sencillo
2. `cliente_frecuente` — Cliente frecuente
3. `producto_detalle` — Producto con detalle / próx. a vencer
4. `promo` — Promoción del día
5. `otro` — Otro (requiere nota corta de mín. 3 caracteres)

---

## Fase 1 — Motor de Reglas de Descuento (Lógica Pura + TDD)

**Archivos:**
- Crear: `src/utils/discountPolicy.js`
- Test: `tests/discountPolicy.test.js`

**Qué incluye `src/utils/discountPolicy.js`:**
1. `DEFAULT_DISCOUNT_POLICY` y `DISCOUNT_REASONS`.
2. `normalizeDiscountPolicy(raw)`: sanitiza valores (números ≥ 0, porcentajes 0..100, booleanos).
3. `loadDiscountPolicy()` / `saveDiscountPolicyLocal(policy)`: lectura/escritura segura en `localStorage` (`dj_discount_policy_v1`) + evento `app_storage_update`.
4. `computeShiftCashierDiscountsUsd(sales, currentShiftStart, cashierName)`: suma con `sumR` los `discountAmountUsd` de ventas no anuladas del turno activo.
5. `evaluateDiscountAuthorization({ policy, userRole, cart, cartSubtotalUsd, discountType, discountValue, shiftUsedUsd })`:
   - Calcula `discountAmountUsd` con `mulR` / `round2` (sin punto flotante nativo).
   - Calcula costo total del carrito (si los ítems tienen `costUsd > 0`) y verifica si `newTotalUsd < cartCostUsd`.
   - Devuelve `{ allowed, requiresAdminPin, blockedReason, discountAmountUsd, effectivePercent, remainingShiftUsd, exceedsSalePercent, exceedsSaleUsd, exceedsShiftCap, belowCost }`.
   - Si `userRole === 'ADMIN'`, `allowed: true, requiresAdminPin: false` (con advertencia visual si está bajo costo).
   - Si `userRole === 'CAJERO'`:
     - Si `!policy.enabledForCashier` → `requiresAdminPin: true`.
     - Si `belowCost && policy.blockBelowCost` → `requiresAdminPin: true` (el cajero nunca puede vender bajo costo sin PIN Admin).
     - Si excede `maxPercentPerSale`, `maxUsdPerSale` o `shiftUsedUsd + discountAmountUsd > maxUsdPerShift` → `requiresAdminPin: true`.
6. `buildDiscountAlertMessage(sale)`: formatea el texto del push (≤ 160 chars, respetando `INTERCOM_MESSAGE_LIMIT`):
   - Ej: `🏷️ Desc -$1.50 (15%) · #852 · Chailin · Motivo: Cliente frecuente · Final $8.50`
   - Si fue offline diferido, incluye la hora real `(14:22)`.

**Verificación:**
- Ejecutar `npx vitest run tests/discountPolicy.test.js` → todos los casos de borde en verde (0%, empate en tope, exceso por %, exceso por USD, exceso acumulado de turno, piso de costo, ADMIN vs CAJERO, longitud ≤ 160 chars).

---

## Fase 2 — Sincronización Bidireccional de Política (PC Admin ↔ Supervisor Monitor)

**Archivos:**
- Crear: `src/utils/discountPolicySync.js`
- Modificar: `src/hooks/useSupervisorCommands.js` (manejar `action === 'update_discount_policy'` y excluir `action === 'discount_policy_sync'` del routing de comandos pendientes)
- Test: `tests/discountPolicySync.test.js`

**Flujo sin DDL:**
1. **PC Admin cambia la política:**
   - Guarda en `localStorage` (`dj_discount_policy_v1`).
   - Publica anuncio en `supervisor_commands` (`command_type: 'inventory_update'`, `payload: { action: 'discount_policy_sync', policy, updatedBy, updatedAt }`): inserta con `status: 'pending'` y hace self-confirm `UPDATE status='applied'` (idéntico al patrón RLS validado en FASE 3B de `saleNumberAllocator.js`).
2. **Supervisor Monitor cambia la política:**
   - Encola comando en `supervisor_commands` (`command_type: 'inventory_update'`, `payload: { action: 'update_discount_policy', policy, updatedBy: 'SUPERVISOR', updatedAt }`, `status: 'pending'`).
   - La caja primaria (`PDA-V2-ED46F23C375734BF8DF4CC7DC4A4D39F`) lo recibe en `useSupervisorCommands.js`, ejecuta `saveDiscountPolicyLocal(policy)`, registra en `auditService` y marca el comando `applied`.
3. **Lectura en Monitor (`fetchLatestDiscountPolicy(primaryDeviceId)`):**
   - Consulta la fila más reciente (`status='applied'`, `order by created_at desc limit 1`) cuyo `payload->>action` sea `'update_discount_policy'` o `'discount_policy_sync'`. Si no existe aún, muestra `DEFAULT_DISCOUNT_POLICY`.

**Verificación:**
- Tests unitarios con cliente Supabase mockeado verificando publicación desde PC, aplicación desde comando de Monitor y resolución de la versión más reciente.

---

## Fase 3 — Flujo de Descuento Seguro en Caja (`CartPanel` + `DiscountModal` + `checkoutProcessor`)

**Archivos:**
- Modificar: `src/components/Sales/CartPanel.jsx` (habilitar botón de descuento para `CAJERO` cuando `policy.enabledForCashier` o permitir abrirlo para solicitar PIN de Admin)
- Modificar: `src/components/Sales/DiscountModal.jsx`
- Modificar: `src/utils/checkoutProcessor.js`
- Modificar: `src/views/SalesView.jsx` / `src/hooks/useCheckoutFlow.js` (pasar `user`, `sales` del turno y `discountPolicy` al modal y al checkout)

**Cambios clave en `DiscountModal.jsx`:**
1. Mostrar barra discreta para el cajero con su **tope disponible** (ej. *"Tu límite: máx 5% / \$1.00 por venta · Disponible en turno: \$3.50"*).
2. Selector de **motivo obligatorio** (botones táctiles de 1 toque + input de nota corta si elige *"Otro"*).
3. Evaluación en vivo con `evaluateDiscountAuthorization(...)`:
   - Dentro del tope → botón **"Aplicar Descuento"** habilitado.
   - Excede el tope o deja margen bajo costo → banner ámbar claro explicando el motivo exacto (*"Supera el tope de \$1.00 por venta"*) y campo integrado de **PIN de Administrador** verificado contra usuarios `ADMIN` activos con `verifyPin()` de `src/utils/crypto.js` (sin cerrar ni cambiar la sesión del cajero).
4. Al confirmar, devuelve `discountData` enriquecido:
   ```js
   {
     type, value, amountUsd,
     reason, reasonLabel, note,
     appliedBy: currentUser.nombre,
     approvedBy: adminUser ? adminUser.nombre : null,
     authMode: isAdmin ? 'admin_direct' : (adminUser ? 'admin_pin' : 'auto_cap'),
   }
   ```

**Cambios en `checkoutProcessor.js`:**
- Persistir en el objeto `sale` los nuevos campos de trazabilidad:
  - `discountReason`, `discountReasonLabel`, `discountNote`, `discountAppliedBy`, `discountApprovedBy`, `discountAuthMode`.
- Revalidar la matemática con `FinancialEngine.buildCartTotals` (`dinero.js`).
- Los tickets ([ticketGenerator.js](file:///c:/Users/luigg/Desktop/sistemas%20personalizados/donde%20juancho/sistema%20pos/projects/donde%20juancho/src/utils/ticketGenerator.js) y [ticketHtmlTemplate.js](file:///c:/Users/luigg/Desktop/sistemas%20personalizados/donde%20juancho/sistema%20pos/projects/donde%20juancho/src/utils/ticketHtmlTemplate.js)) ya imprimen `SUBTOTAL` y `DESCUENTO` al cliente.

---

## Fase 4 — Alerta Web Push Automática por Cada Descuento (con Cola Offline-First)

**Archivos:**
- Crear: `src/utils/discountAlertPush.js`
- Modificar: `src/hooks/useCheckoutFlow.js` (disparar `enqueueAndSendDiscountAlert(sale)` tras confirmar una venta con `discountAmountUsd > 0`)
- Modificar: `src/App.jsx` (reintentar flush de cola pendiente al evento `online` y al iniciar la app)
- Test: `tests/discountAlertPush.test.js`

**Cómo funciona:**
1. Cuando se guarda una venta con `discountAmountUsd > 0` y `policy.notifySupervisorPush === true`:
   - Construye el mensaje con `buildDiscountAlertMessage(sale)` y genera un `id` determinista/UUID ligado al `sale.id` (evita duplicados si se reintenta).
   - Inserta en `device_messages` con `primary_device_id`, `sender_device_id`, `sender_role: 'pos'`, `sender_name: '🏷️ Alerta Descuento'`, `message`.
   - El trigger existente `intercom_enqueue_push` invoca automáticamente la Edge Function `intercom-push` y entrega el **Web Push de alta prioridad** a todos los teléfonos/navegadores supervisores vinculados (incluso bloqueados).
2. **Resiliencia Offline:**
   - Si no hay conexión o falla el `INSERT`, guarda la alerta en `localStorage` (`dj_pending_discount_alerts_v1`, máx 50 pendientes) y la envía automáticamente al reconectar, preservando la hora real de la venta en el texto.

---

## Fase 5 — Configuración en PC (Perfil `ADMIN`)

**Archivos:**
- Crear: `src/components/Settings/DiscountPolicySettings.jsx`
- Modificar: `src/views/SettingsView.jsx` (montar `DiscountPolicySettings` dentro de la pestaña `'ventas'`, visible únicamente para rol `ADMIN`)

**Controles incluidos:**
- Switch: **Permitir descuentos a Cajeros**.
- Tope máximo por venta: **Porcentaje (%)** y **Monto máximo (USD)** (se aplica el menor; `0` = siempre pide PIN Admin).
- Tope acumulado por turno: **Máximo total por turno (USD)**.
- Switch: **Bloquear descuentos por debajo del costo** (pide PIN Admin).
- Switch: **Motivo obligatorio**.
- Switch: **Alerta Push al Supervisor por cada descuento** (activado por defecto).
- Botón **Guardar y sincronizar** → guarda local + publica anuncio a Supabase para que el Monitor refleje el cambio al instante.

---

## Fase 6 — Zona de Descuentos en el Monitor Supervisor + Configuración Remota

**Archivos:**
- Crear: `src/components/Monitor/MonitorDescuentosTab.jsx`
- Modificar: `src/views/OwnerMonitorView.jsx` (agregar sub-tab `'descuentos'` dentro del grupo `'caja'` — junto a `Turno Activo` y `Historial de Cierres` — con badge numérico de descuentos sin revisar)
- Modificar: `src/components/Monitor/SaleDetailModal.jsx` (mostrar bloque destacado con subtotal, descuento, %, motivo, cajero y modo de autorización/aprobador)
- Modificar: `src/components/Monitor/MonitorCierresTab.jsx` y `src/components/Dashboard/CierreCajaSummaryModal.jsx` (mostrar línea resumen *"Descuentos otorgados: N ventas · -\$X.XX"* en cada cierre)

**Qué contiene `MonitorDescuentosTab.jsx`:**
1. **KPIs del turno activo:**
   - Total descontado (USD y Bs).
   - Cantidad de ventas con descuento.
   - `%` del volumen de ventas del turno cedido en descuentos.
   - Barra de progreso vs. tope acumulado del turno (`\$usado / \$tope`).
2. **Filtro rápido:** `Turno Activo` | `Historial (últimos cierres)` | `Solo sin revisar`.
3. **Lista cronológica de descuentos:**
   - Hora, `#venta`, cajero, `Subtotal → -\$Descuento (%) → Total Final`.
   - Etiqueta de motivo + badge de autorización (`Autónomo` | `PIN Admin: <nombre>` | `Admin directo`).
   - Botón **Ver factura** (abre `SaleDetailModal`) y botón **Marcar revisado** (guardado en `localStorage` del Monitor por `sale.id` para llevar el conteo de pendientes).
4. **Panel desplegable "Configurar Reglas de Descuento":**
   - Mismos controles que PC Admin.
   - Al guardar, encola `update_discount_policy` a la caja primaria (`PDA-V2-ED46F23C375734BF8DF4CC7DC4A4D39F`) mostrando estado (`Enviado` → `Aplicado en caja`).

---

## Plan de Verificación Final

1. **Tests automatizados:**
   - `npx vitest run tests/discountPolicy.test.js tests/discountPolicySync.test.js tests/discountAlertPush.test.js`
   - Correr suite existente de checkout (`npx vitest run tests/checkout*.test.js`) para garantizar cero regresiones financieras.
2. **Build de producción:**
   - `npm run build` sin errores ni warnings nuevos.
3. **Pruebas manuales de extremo a extremo:**
   - Como `CAJERO`: aplicar descuento dentro del tope con motivo → factura sin PIN, imprime descuento en ticket, dispara alerta push al Monitor y aparece en `Caja → Descuentos`.
   - Como `CAJERO`: intentar descuento mayor al tope → pide PIN de Admin → con PIN inválido rechaza; con PIN válido aprueba y registra `approvedBy` + `authMode: 'admin_pin'`.
   - Como `ADMIN` en PC (`Configuración → Ventas`): cambiar tope → verificar que se refleja en Monitor.
   - Desde Monitor (`Caja → Descuentos → Configurar`): cambiar tope → verificar que la caja aplica el comando y actualiza el límite en vivo.
   - Desconectar internet en caja, aplicar un descuento, reconectar → verificar que el push se dispara automáticamente al reconectar con la hora original de la venta.
