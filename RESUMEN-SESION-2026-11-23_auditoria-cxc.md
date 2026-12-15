# Resumen de sesión — 23 de noviembre de 2026: auditoría de Cuentas por Cobrar

**Para qué sirve:** pasarle a otra sesión de Claude todo lo que se habló y se descubrió en esta. El archivo se basta solo: al final van completos los tres informes (OP-2026-037, 038 y 039), porque **todavía no están en GitHub**.

**Cómo usarlo en otra sesión:** adjunta este archivo y escribe, por ejemplo: *"Lee este resumen y continuemos con el caso por caso en staging"*.

---

## En resumen

- **Las deudas de los clientes están bien sumadas.** La cartera de producción era de **$73.688,22 en 22 clientes** el 23-nov-2026 y cuadra al centavo con los movimientos.
- **El problema está en cómo se registran y se borran los pagos.** Se encontraron **4 fallas graves en el código**, que pueden esconder dinero o contar un pago dos veces.
- **Hay casos concretos de clientes para corregir:** pagos que nunca se registraron, uno posiblemente duplicado, una devolución contada dos veces y **$4.969,71 en pagos de más que no se ven**.
- **No se modificó nada** en producción ni en el código. Todo fue de solo lectura.
- **Quedó pendiente** copiar los clientes a staging (la copia de pruebas) para estudiarlos uno por uno. Se dejó preparada una sesión **local** para hacerlo, porque esta sesión no tiene acceso a staging.

---

## Lo que se pidió y lo que salió, en orden

| # | Pedido del usuario | Resultado | Documento |
|---|---|---|---|
| 1 | Auditar el PDF "Carteras de clientes — simulación con los abonos COD" (#2185 Angel Pineda, #3879 Punto Amarillo) | El reporte es correcto en lo importante: esos pagos **ya están registrados** y **no hay que agregarlos de nuevo**. Corrección: la pantalla de CxC **no** muestra esos despachos como pendientes. Detalles menores: método Zelle o USDT en el #3879, y la cifra de $153.661,10 no se pudo reproducir | OP-2026-037 |
| 2 | Video con un reporte impreso: "¿todos los abonos se reflejaron bien?" | El papel es del 31-oct. **Ali Rafael Vargas está correcto** ($1.800 + $292,92 = $2.092,92). Aparecieron: posible abono de $1.000 **duplicado en REYKAR**, abono **doble de $2.144 en Decoraciones Encendo** y **$4.969,71 en pagos de más escondidos** en 16 clientes | OP-2026-037 (2.ª revisión) |
| 3 | Auditar el código de todo el flujo de Cuentas por Cobrar | 4 fallas graves, 4 importantes y 7 menores, con un plan de 9 pasos | OP-2026-038 |
| 4 | Revisar 4 clientes que administración da por pagados | **El sistema suma bien: los 4 pagos nunca se registraron**, o se registraron por un monto menor | OP-2026-039 |
| 5 | Copiar los clientes a staging con su historial y deuda | **No hecho todavía:** falta acceso a staging. Quedó propuesta una sesión local (tarjeta `task_4c97a31f`) | (será OP-2026-040) |

---

## Los casos de clientes, uno por uno

| Cliente | Qué pasa | Qué hay que hacer |
|---|---|---|
| **Constructora Ew 2010** | Debe $850 (despacho #3347, 21-sep). Administración dice que se pagó con un **cruce** que nunca se registró | Registrar el cruce y anotar **contra qué** se cruzó |
| **Inversiones y Suministro Yahveh** | Debe $313,43 (resto del #4804). El pago no está registrado | Confirmar con el banco si el pago de **$311,57 del 16-nov** era en realidad de $313,43; si no, registrar el pago que falta |
| **KIA 241** | Debe $64,50: la diferencia de un cambio de cabillas (despacho #3596, 02-oct). No se marcó "cobrada en el momento" y quedó como deuda | Si pagó, registrar el pago con su método y referencia |
| **Albert Omar Ruiz** | Debe $60,59. El comprobante **261114** se repartió entre Carlos Pacheco ($698,50) y Albert ($259,41 cuando le faltaban $320). La administradora lo registró hoy como "Cruce" y lo revirtió a los 26 minutos | Ver el monto del comprobante. Si fue $1.018,50, registrar $60,59 como "Transf. / Pago Móvil", referencia 261114 |
| **REYKAR** | Dos abonos de $1.000 el 05-oct con 32 segundos de diferencia, misma nota "ENZO CONFIRMO" y misma factura 3576 | Preguntar a Enzo o a caja si fue uno o dos pagos. Si fue uno, debe $1.748,46 y no $748,46 |
| **Decoraciones Encendo Alfa & Omega** | El despacho #1863 ($2.144) se canceló **dos veces** (un "Cruce – NO PROCEDE" y una devolución). Eso esconde $195 de deuda real (#1954) y deja $1.949 ocultos | Confirmar y anular uno de los dos abonos |
| **14 clientes más con pagos de más** | Adalberto Rojas $1.051, Ferrechuros $810 (sin impacto), A_40 $600, Carlos Escalona $356, y otros menores. Varios son abonos de mayo sin ninguna compra cargada | Revisar caso por caso |
| Angel Pineda / Punto Amarillo | Correctos; los cobros COD ya estaban | Opcional: enlazar los 4 abonos a sus despachos |
| Ali Rafael Vargas / Carlos Pacheco | Correctos | Nada |

---

## Las fallas del código (resumen de OP-2026-038)

**Graves:**
1. **Las devoluciones no ven los pagos sueltos** (pagos sin despacho enlazado) y vuelven a descontar una factura que ya estaba pagada. Ver `api/handlers/despachos.js` ~2916.
2. **Anular un despacho borra su deuda aunque ya se haya pagado** con un pago suelto; además, el camino viejo borra pagos reales sin ninguna protección. Ver `api/handlers/despachos.js` ~1120 y la función de base de datos `revertir_entrega_finanzas_atomica`.
3. **Los pagos de más se esconden:** el saldo nunca baja de 0 y el sobrante no pasa a saldo a favor. Ver `trg_recalcular_saldo_pendiente` y `api/lib/cxcUtils.js`.
4. **Un pago manual se puede registrar dos veces** sin aviso. Ver `FichaClienteModal.jsx` y `api/handlers/cxc.js`.

**Importantes:** los pagos manuales no se pueden enlazar a un despacho (482 de 624 están sueltos); no hay protección si dos personas registran pagos a la vez; "revertir pago" borra el movimiento para siempre; un vendedor podría leer la cartera completa consultando la base de datos directamente.

**Menores:** saldos viejos en el historial (59 líneas de 25 clientes), historial cortado en 100 movimientos, deudas dobles (crédito + COD) en 7 despachos, el mismo cálculo copiado en 3 lugares, errores de recálculo que pasan en silencio, una "auto-sanación" que inventa cargos (nunca se ha usado) y lecturas sin paginar.

**Plan propuesto, en orden:**
1. Mostrar los pagos de más.
2. Corregir las devoluciones.
3. Proteger las anulaciones.
4. Evitar duplicados.
5. Selector de despacho al registrar un pago.
6. Registro de pagos atómico (todo en una sola operación).
7. Revertir sin borrar.
8. Regla de lectura por vendedor.
9. Los menores.

Todo primero en staging.

---

## Estado técnico y pendientes

- **GitHub:** 4 cambios guardados en la rama `claude/vibrant-cori-x9l74v` **no se pudieron subir** porque falta el permiso de la Claude GitHub App. Solución: conectar GitHub en https://claude.ai/connect-github. Si se pierde la sesión, este archivo trae su contenido completo.
- **Staging:** la llave de esta sesión no tiene acceso al proyecto `spupqgkdsgohxxfoxydl`, y el token no estaba en `construacero-staging/.env`. Quedó una **tarjeta para una sesión local** en `C:\Users\luigg\Desktop\construacero`, que buscará las credenciales, respaldará staging, copiará los clientes y verificará los saldos (OP-2026-040).
- **Seguridad:** la llave de producción (`sbp_…`) se pegó en el chat. **Hay que borrarla** en supabase.com → foto → Access Tokens. Se agregó `api.supabase.com` a la red permitida del entorno en la nube "Default".
- **Hoy (23-nov) la administradora ya registró ajustes:** centavos en 6 clientes, descuentos de nómina en varios empleados-clientes, un pago de Antoplast y el cruce de Albert, este último revertido. Por eso la cartera actual puede no coincidir con los $73.688,22.
- **Número siguiente libre en el registro:** OP-2026-040.

---
---

# ANEXO 1 — OP-2026-037 (texto completo)

# OP-2026-037 — Auditoría del reporte "Carteras de clientes — simulación con los abonos COD"

**Fecha:** 23 de noviembre de 2026
**Tipo:** revisión (auditoría), solo lectura
**Base de datos revisada:** producción, proyecto Supabase "listopos cotización"
**Cambios hechos:** ninguno. No se modificó ningún dato ni código.

## En resumen

- **El reporte es correcto en lo importante.** Los cobros de los despachos #2185 (Angel Pineda) y #3879 (Punto Amarillo) **ya están registrados** en Cuentas por Cobrar. **No hay que agregarlos otra vez**: sería contar dos veces el mismo dinero.
- **La cartera total cuadra al centavo:** $73.688,22 en 22 clientes. Revisé los 22 saldos uno por uno contra los movimientos y no hay ninguna diferencia.
- **Hay una conclusión que corregir:** el reporte dice que la pantalla de la aplicación muestra esos dos despachos como "pendientes". **No es así.** La aplicación reparte los abonos sin enlace al despacho más viejo primero, y con eso #2185 y #3879 salen pagados. Lo que salía "pendiente" era un cruce hecho a mano en un informe anterior, no la pantalla. Enlazar los 4 abonos a su despacho sirve para tener un historial más ordenado, pero **no es urgente**: ni la deuda ni la pantalla cambian.

## Qué se comprobó y qué salió

| # | Lo que dice el reporte | Resultado | Comentario |
|---|---|---|---|
| 1 | Angel Pineda: cargos $13.388,74 − abonos $9.386,64 = $4.002,10 | ✅ Correcto | Igual al saldo guardado. |
| 2 | Punto Amarillo: cargos $51.349,57 − abonos $51.349,57 = $0,00 | ✅ Correcto | Igual al saldo guardado. |
| 3 | Los 4 abonos (Zelle $1.000 ref. 9FTIZR, Zelle $2.000 ref. UDQOB, Efectivo $135, $490 "pago el 13 sistema no lo tomo") existen, con esas fechas, y ninguno tiene el despacho enlazado | ✅ Correcto | Todos con fecha y monto exactos. |
| 4 | #2185: cargo COD $3.135,96; abonos atribuibles $3.450 ($3.135 + $315 de devolución); pagado de más por $314,04 | ✅ Correcto | El despacho incluso tiene una marca interna de "conciliado sin abono", o sea que alguien ya había visto este caso. Esos $314,04 de más se usan solos para pagar el despacho siguiente (#3064). |
| 5 | Cartera: 22 clientes, $73.688,22, con los vendedores indicados | ✅ Correcto | Los 22 nombres, montos y vendedores coinciden. 0 diferencias entre saldo guardado y saldo recalculado. |
| 6 | Si se agregaran de nuevo: cartera $70.867,26 | ✅ Correcto | $73.688,22 − $2.820,96 = $70.867,26. |
| 7 | "Los $3.310,96 de los dos COD sí están registrados" | ⚠️ Mal expresado | $3.310,96 es lo que el informe anterior creía que **faltaba**. Lo que realmente se pagó y está registrado es **$3.625** ($3.135 + $490). La conclusión no cambia. |
| 8 | #3879 "marcado pagado con Zelle $490" | ⚠️ Detalle no señalado | El despacho dice **Zelle**, pero el abono en Cuentas por Cobrar dice **USDT**. El monto es el mismo; el método no. Para cuadrar caja conviene confirmar cuál fue (el informe de octubre dice USDT). |
| 9 | Punto Amarillo quedaría con "$490 de saldo a favor (falso)" | ⚠️ Matiz | En el sistema **no aparecería** como saldo a favor visible: el saldo se queda en $0 y el "saldo a favor" se calcula de otra forma. Los $490 quedarían **escondidos** y se comerían en silencio la siguiente factura del cliente. Es todavía peor que un saldo a favor visible, así que la recomendación de no agregarlos se refuerza. |
| 10 | "Por eso el detalle por despacho muestra #2185 con $2.820,96 y #3879 con $490 pendientes" | ❌ Incorrecto para la aplicación | Reproduje el mismo cálculo que hace la pantalla de Cuentas por Cobrar (primero los abonos enlazados, luego el resto por orden de fecha, del más viejo al más nuevo). Resultado: a Angel Pineda solo le quedan pendientes **#4841 ($3.552,50) y #4844 ($449,60)**, que suman los $4.002,10. Punto Amarillo no tiene nada pendiente. #2185 y #3879 salen pagados. |
| 11 | "143 abonos mencionan un número de despacho pero no tienen enlace, por $153.661,10" | ⚠️ Solo coincide la cantidad | Con un cruce parecido me salen 143 abonos, pero por **$157.932,04**. La diferencia depende de cómo se cuente; no se pudo reproducir la cifra exacta. Para tener contexto: en total hay **482 abonos sin enlace por $540.939,41**. Registrar abonos sin enlazar es lo normal en la operación diaria, no una falla aislada. |

## Qué significa para ti

- **No hay que hacer nada urgente.** La deuda de cada cliente está bien y la pantalla también.
- **No agregues esos abonos de nuevo.** Esto ya lo decía el reporte y se confirma.
- **Opcional (orden y trazabilidad):** enlazar los 4 abonos a sus despachos. Es como engrapar el recibo a su factura: no cambia cuánto se debe, pero ayuda si algún día alguien revisa despacho por despacho. Lo decide luigi.
- **Para revisar con caja:** confirmar si el cobro de $490 del #3879 fue por Zelle o por USDT.

## Cómo se hizo (detalle técnico)

- Consultas **solo lectura** a la base de datos de producción (por la vía de consultas de solo lectura de Supabase).
- Tablas revisadas: `clientes` (saldo guardado), `cuentas_por_cobrar` (cargos y abonos), `notas_despacho` (forma de pago de #2185 y #3879).
- Fórmula del saldo: la misma que usa la base de datos (`trg_recalcular_saldo_pendiente`): cargos menos abonos, sin bajar de 0.
- Cálculo por despacho: se copió la lógica de `src/hooks/useCuentasCobrar.js` (fase 1: abonos con despacho; fase 2: abonos restantes del más viejo al más nuevo) y se aplicó a los movimientos reales.
- Se confirmó que las funciones de conciliación COD del plan de octubre (`supabase/release/main/19_*`) **no están instaladas en producción**, así que no hay ningún proceso automático que pueda volver a crear esos abonos.
- La función de comisiones `comision_238b_cod_pendiente` da "no pendiente" para #2185 y #3879: las comisiones tampoco quedan trabadas por este tema.

## Antecedentes

- [Informe COD de octubre](2026-10-20-informe-cod-bloqueo-pago-mixto.md): ya explicaba que el cobro del #3879 se anotó a mano el 16 de octubre.
- [Plan de conciliación COD](../plans/2026-10-18-solucion-definitiva-conciliacion-cod-corregido.md): de ahí salen los montos "$2.820,96" y "$490" como "sin abono".

## Segunda revisión (mismo día): ¿todos los abonos se reflejaron bien?

El usuario envió un video. Muestra un **reporte de CxC impreso** con un total de **$95.819,76**, donde Ali Rafael Vargas aparece debiendo **$2.092,92 "VENCIDO (4d)"**, y luego la pantalla del sistema, donde ese mismo cliente tiene dos abonos ($1.800 y $292,92) y queda en **$0**.

### En resumen

- **Ali Rafael Vargas está bien.** Debía $2.092,92 (despacho #4068, venció el 27-oct). Pagó $1.800 en efectivo el 02-nov y $292,92 en efectivo el 09-nov. $1.800 + $292,92 = $2.092,92, así que queda en $0. Correcto.
- **El papel es del 31 de octubre.** Reconstruí la cartera de ese día con los movimientos y coinciden los clientes y montos que se ven en el video (Sofía's Foods $9.700, Antoplast $8.443,48, Ferrecostruciones $2.945, Rosinda Simoes $941,40, Quinco 22 $80,20, centavos sueltos, etc.). Reconstruido sale **$95.820,24**: hay 48 centavos de diferencia con el papel que no se pueden explicar sin verlo completo. No importan para el negocio.
- **Todos los abonos registrados están sumados en los saldos** (0 diferencias en todos los clientes).
- **Pero encontré 3 cosas que no son errores de suma, sino posibles errores al registrar:**

| # | Cliente | Qué pasa | Efecto | Qué hacer |
|---|---|---|---|---|
| 1 | **REYKAR A.S.E, C.A** | El 05-oct se registraron **dos abonos de $1.000 con 32 segundos de diferencia**, con la misma referencia ("ENZO CONFIRMO") y la misma descripción ("PAGO FACT 3576"). Los demás pagos de ese momento tienen referencias distintas. | Si fue un doble registro, REYKAR debe **$1.748,46**, no $748,46. | Preguntar a Enzo o a caja si ese día entraron uno o dos pagos de $1.000. |
| 2 | **Decoraciones Encendo Alfa & Omega** | El despacho #1863 ($2.144) se canceló **dos veces**: un abono "Cruce – NO PROCEDE" por $2.144 y además un abono por devolución por $2.144. | Sobran $2.144 en pagos. Eso esconde una deuda real de **$195** (despacho #1954, sin pagos) y deja $1.949 escondidos que se van a comer en silencio las próximas compras a crédito del cliente. | Confirmar y anular uno de los dos abonos de $2.144. |
| 3 | **14 clientes más con pagos de más escondidos** | Sus abonos suman más que sus cargos. Los más grandes: Adalberto Rojas ($1.051), Ferrechuros ($810), A_40 ($600), Carlos Escalona ($356). Varios son abonos de mayo (el primer mes del sistema) sin ningún cargo, seguramente deudas del sistema anterior. Ferrechuros es un pago con saldo a favor y no tiene impacto. | En total, contando Decoraciones Encendo, hay **$4.969,71 en pagos que el sistema no muestra en ningún lado**: el saldo marca $0 y el saldo a favor tampoco los cuenta. Si uno de estos clientes vuelve a comprar a crédito, su deuda nueva aparecerá más baja de lo real. | Revisar caso por caso. Si son deudas viejas, cargar la deuda vieja o anular el abono. |

Detalle técnico: el saldo se calcula como cargos − abonos y nunca baja de 0 (`trg_recalcular_saldo_pendiente`), así que un exceso de abonos queda oculto. El "saldo a favor" se calcula aparte, solo con movimientos de tipo crédito.

## Pendiente / sin verificar

- REYKAR: confirmar con caja si fueron uno o dos pagos de $1.000 el 05-oct-2026.
- Decoraciones Encendo: confirmar cuál de los dos abonos de $2.144 sobra.
- Los 14 clientes con pagos de más escondidos: revisión caso por caso.

- La cifra exacta de $153.661,10 del reporte no se pudo reproducir (ver fila 11).
- El método real del cobro de #3879 (Zelle o USDT) depende de caja, no de la base de datos.
- Seguridad: la llave de acceso a Supabase se compartió por el chat. Se recomienda cambiarla (ver la conversación).


---
---

# ANEXO 2 — OP-2026-038 (texto completo)

# OP-2026-038 — Auditoría de código del flujo completo de Cuentas por Cobrar

**Fecha:** 23 de noviembre de 2026
**Tipo:** revisión (auditoría de código), solo lectura
**Alcance:** crear deuda al despachar, registrar pagos (abonos), saldo a favor, cruces, devoluciones, anulaciones, reversión de pagos, cálculo del saldo, pantallas e informes de CxC y aviso diario de cobranza.
**Cambios hechos:** ninguno. Cada hallazgo se comprobó contra el código y, cuando fue posible, contra los datos reales de producción (solo lectura).
**Sigue de:** [OP-2026-037](OP-2026-037_auditoria-reporte-carteras-abonos-cod.md) (los casos de REYKAR, Decoraciones Encendo y los $4.969,71 escondidos).

## En resumen

- **La suma de las deudas está bien hecha:** cargos menos pagos, y cuadra al centavo en todos los clientes.
- **El problema está en cómo se registran y borran los movimientos.** Hay **4 fallas graves** que pueden **esconder dinero** o **contar dos veces un pago**. Las de los casos reales de OP-2026-037 salen de aquí:
  1. **Las devoluciones no ven los pagos manuales** y vuelven a descontar una factura que ya estaba pagada (Decoraciones Encendo, $2.144).
  2. **Anular un despacho borra su deuda aunque ya se haya pagado** con un pago manual. El pago queda huérfano y escondido.
  3. **Cuando un cliente paga de más, el sistema lo esconde:** el saldo se queda en $0 y el excedente no pasa a "saldo a favor". Hoy son $4.969,71 en 16 clientes.
  4. **Un pago manual se puede registrar dos veces** sin ninguna advertencia (posible caso de REYKAR, $1.000).
- También hay fallas medianas: historiales con saldos viejos, historial cortado en 100 movimientos, y que **cualquier vendedor podría leer las deudas de todos los clientes** si accede a la base de datos por fuera de la pantalla.
- **Recomendación:** arreglar primero 1, 2 y 3 (son las que pierden dinero de vista), luego 4. Ninguna requiere borrar datos. Plan sugerido al final.

## Cómo funciona hoy (en una frase)

Cada despacho a crédito o con cobro a destino crea un **cargo** (deuda). Cada pago crea un **abono**. La deuda del cliente es "cargos menos abonos". Los pagos que se cargan a mano desde la ficha del cliente **nunca quedan enlazados a un despacho**: hoy son 482 de 624 pagos. Para saber qué despacho está pagado, la pantalla reparte esos pagos del despacho más viejo al más nuevo.

## Hallazgos

### 🔴 Graves (esconden dinero o lo cuentan dos veces)

**G1. Las devoluciones ignoran los pagos manuales y descuentan dos veces.**
- Dónde: `api/handlers/despachos.js` líneas 2916–2929.
- Qué pasa: para saber cuánto debe todavía el despacho, la devolución solo mira los pagos **enlazados** a ese despacho. Si el cliente lo pagó con un pago manual (lo normal), el sistema cree que el despacho sigue debiéndose completo. Entonces aplica la devolución como **otro pago** contra esa deuda, en lugar de darle **saldo a favor** al cliente.
- Efecto: el dinero de la devolución desaparece de la vista. Si el cliente no tiene otras deudas, queda escondido; si las tiene, se las baja sin que nadie lo note.
- Caso real: Decoraciones Encendo, despacho #1863. Se pagó con un "Cruce – NO PROCEDE" manual de $2.144 y luego la devolución descontó otros $2.144. Eso esconde una deuda real de $195 y deja $1.949 ocultos.

**G2. Anular o devolver un despacho borra su deuda aunque ya se haya pagado.**
- Dónde: la función de la base de datos `revertir_entrega_finanzas_atomica` (la protección de las líneas 44–63 solo revisa pagos enlazados) y `api/handlers/despachos.js` líneas 1120–1135.
- Qué pasa:
  - Al anular un despacho **entregado**, el sistema revisa si tiene pagos antes de borrar la deuda, pero solo mira los enlazados. Un pago manual no lo ve: borra la deuda y el pago queda **huérfano**, como si el cliente hubiera pagado de más.
  - Al anular un despacho **despachado** (todavía no entregado), el camino viejo borra **todo** lo enlazado al despacho, incluso pagos reales, **sin ninguna protección**. Ese dinero cobrado desaparece del historial.
- Efecto: pagos que quedan escondidos, o que desaparecen del registro.

**G3. Cuando un cliente paga de más, el excedente se esconde.**
- Dónde: el cálculo del saldo en la base de datos (`trg_recalcular_saldo_pendiente`, el `GREATEST(0, …)`) y su copia en `api/lib/cxcUtils.js` línea 46.
- Qué pasa: si los pagos superan las deudas, el saldo se queda en $0 y el sobrante **no se muestra en ningún lado**: el "saldo a favor" se calcula aparte y no lo incluye. La próxima compra a crédito del cliente aparecerá más baja de lo real sin explicación.
- Efecto hoy: **$4.969,71 escondidos en 16 clientes**. Es la consecuencia visible de G1 y G2.

**G4. Un pago manual se puede registrar dos veces sin aviso.**
- Dónde: `src/components/clientes/FichaClienteModal.jsx` líneas 66–72 y `api/handlers/cxc.js` líneas 28–51.
- Qué pasa: la protección contra duplicados solo se activa si la pantalla manda una "clave única de operación". La ficha del cliente **no la manda**. Si la conexión falla después de guardar y el operador vuelve a pulsar, o si carga dos veces el mismo pago, el sistema acepta ambos sin preguntar.
- Caso posible: REYKAR, dos pagos de $1.000 con 32 segundos de diferencia y la misma nota ("ENZO CONFIRMO").

### 🟠 Importantes

**I1. Los pagos manuales no se pueden enlazar a un despacho.** El formulario de la ficha del cliente no tiene dónde elegir el despacho. Por eso 482 de 624 pagos están sin enlace, y G1 y G2 los pasan por alto. Es la raíz común de los graves.

**I2. Registrar un pago no está protegido contra dos operadores al mismo tiempo.** `api/handlers/cxc.js` líneas 57–125: primero lee la deuda, luego valida y al final guarda, en pasos separados. Si dos personas registran un pago del mismo cliente al mismo tiempo, las dos validaciones pasan con la deuda vieja y el cliente puede quedar pagado de más. Lo mismo pasa al cruzar saldo a favor (líneas 380–450).

**I3. "Revertir pago" borra el movimiento para siempre.** `api/handlers/cxc.js` (`handleRevertirAbono`) borra la fila; solo queda una nota en la auditoría. Además permite revertir un pago de tipo "Devolución": la mercancía queda devuelta en inventario, pero la deuda revive.

**I4. Cualquier vendedor puede leer la cartera de todos los clientes.** En la base de datos, la regla de acceso `isolation_cuentas_por_cobrar` deja leer todo a cualquier sesión de la cuenta. Esa regla se suma a la de "vendedor solo ve sus clientes" y la anula. La pantalla filtra por vendedor, pero alguien que consulte la base de datos directamente con su sesión ve todo. No pueden **modificar** nada: eso está bien bloqueado.

### 🟡 Medianos y menores

**M1. El historial del cliente muestra saldos viejos.** La línea "Saldo: $…" de cada movimiento es una foto del momento en que se guardó. Si después se revierte o se edita un movimiento anterior, esa foto no se corrige. Hoy hay **59 movimientos de 25 clientes** con un saldo mostrado que no coincide con el real. (`FichaClienteModal.jsx` línea 1087).

**M2. El historial se corta en 100 movimientos.** `src/hooks/useCuentasCobrar.js` línea 28. REYKAR ya tiene 124: sus 24 movimientos más viejos no se ven en la ficha.

**M3. Despachos con dos deudas (crédito + cobro a destino).** Si un pago está enlazado al despacho, se aplica a la primera deuda que encuentra, que puede no ser la correcta. Eso puede marcar como "vencida" la parte equivocada. Pasa en 7 despachos. (`useCuentasCobrar.js` línea 114, `src/utils/cobranza.js` línea 44).

**M4. El mismo cálculo está copiado en varios lugares.**
- El reparto "del despacho más viejo al más nuevo" existe 3 veces: dos en `useCuentasCobrar.js` y una en `src/utils/cobranza.js`.
- El saldo se calcula 2 veces: en la base de datos y en `api/lib/cxcUtils.js`.
- Si alguien corrige una copia y olvida las otras, la pantalla, el reporte y el aviso diario van a dar números distintos.

**M5. Si falla el recálculo del saldo, nadie se entera.** `api/lib/cxcUtils.js` captura el error y sigue. Hoy no hace daño, porque la base de datos vuelve a calcular el saldo por su cuenta.

**M6. "Auto-sanación" de cobros a destino viejos.** `api/handlers/cxc.js` líneas 62–110: si un pago enlazado no encuentra deuda, **inventa** una deuda con el monto del cobro a destino, o con el del propio pago si no lo encuentra. Nunca se ha activado en producción (0 casos), pero es una puerta peligrosa. Conviene quitarla.

**M7. Lecturas sin paginar.** El reporte de cartera trae los movimientos en lotes de 50 clientes, sin paginar. Con el tamaño actual (353 movimientos) no hay problema, pero si un lote pasa de 1.000 filas, el reporte se cortaría sin avisar.

## Plan sugerido (en orden)

| Paso | Qué | Arregla | Riesgo |
|---|---|---|---|
| 1 | Hacer **visible** el pago de más: mostrar "pagado de más: $X" en la ficha y en el reporte, y una lista de clientes afectados para que administración decida caso por caso. | G3 | Bajo: solo muestra, no cambia datos. |
| 2 | Que las devoluciones calculen lo pendiente del despacho con el **mismo reparto que usa la pantalla** (incluyendo pagos manuales). Si ya estaba pagado, la devolución va a saldo a favor. | G1 | Medio |
| 3 | Antes de anular o devolver un despacho, revisar también los pagos manuales que lo cubren según ese reparto. Si existen, avisar y convertir ese dinero en saldo a favor en lugar de dejarlo huérfano. Quitar el camino viejo que borra todo sin protección. | G2 | Medio |
| 4 | Ficha del cliente: mandar la clave única de operación y avisar "ya hay un pago igual hace X minutos, ¿seguro?". | G4 | Bajo |
| 5 | Agregar al formulario de pago un selector opcional de despacho. | I1 | Bajo |
| 6 | Pasar el registro de pagos y cruces a una sola operación dentro de la base de datos. | I2 | Medio |
| 7 | Revertir = anular con marca, no borrar; y no permitir revertir pagos de tipo "Devolución". | I3 | Bajo |
| 8 | Ajustar la regla de lectura para que cada vendedor vea solo a sus clientes. | I4 | Medio: hay que probar todas las pantallas. |
| 9 | Menores: calcular el saldo de cada línea al mostrarla, paginar el historial, unificar el reparto en una sola función, quitar la auto-sanación. | M1–M7 | Bajo |

Todo se haría primero en **staging** (la copia de pruebas) y después en producción, como siempre.

## Cómo se comprobó

- Lectura del código: `api/handlers/cxc.js`, `api/handlers/despachos.js` (anulación, devolución, entrega), `api/lib/cxcUtils.js`, `api/lib/cobranza.js`, `src/hooks/useCuentasCobrar.js`, `src/utils/cobranza.js`, `src/components/clientes/FichaClienteModal.jsx` y `src/services/pdf/cxcPDF.js`.
- Funciones y reglas de acceso **instaladas en producción** (no solo las del repositorio): `trg_recalcular_saldo_pendiente`, `revertir_entrega_finanzas_atomica`, `current_operator_context` y las reglas de acceso de la tabla `cuentas_por_cobrar`. También se comprobó que los usuarios de la aplicación no pueden escribir directamente en esa tabla.
- Cifras sacadas de producción en modo solo lectura: 482 pagos sin enlace, 16 clientes y $4.969,71 en pagos de más, 59 saldos de historial desfasados, 7 despachos con dos deudas, 0 casos de auto-sanación.

## Pendiente / sin verificar

- No se probó ningún arreglo: este documento solo diagnostica.
- No se pudo confirmar desde la base de datos qué despacho anulado dejó huérfano cada pago de mayo (Adalberto Rojas, A_40, Carlos Escalona). Puede ser G2 o deudas del sistema anterior que nunca se cargaron.
- Guardado en GitHub: pendiente (ver el registro).


---
---

# ANEXO 3 — OP-2026-039 (texto completo)

# OP-2026-039 — Revisión de 4 clientes que administración reporta como pagados

**Fecha:** 23 de noviembre de 2026
**Tipo:** revisión, solo lectura (producción)
**Pedido:** la administradora indica que estos clientes ya pagaron, pero el sistema los sigue mostrando con deuda:

| Cliente | Lo que dice administración | Deuda en el sistema |
|---|---|---|
| Constructora Ew 2010, C.A. | Pagó con un **cruce** de $850 | $850,00 |
| Inversiones y Suministro Yahveh, C.A. | Pagó $313,43 | $313,43 |
| KIA 241, C.A. | Pagó $64,50 | $64,50 |
| Albert Omar Ruiz Ávila | Pagó $60,59 | $60,59 |

**Cambios hechos:** ninguno.

## En resumen

- **El sistema no está sumando mal.** En los 4 casos la deuda es exactamente lo que se compró menos lo que se **registró** como pagado.
- **El problema es que esos 4 pagos nunca se registraron**, o se registraron por un monto menor. **No existen en el sistema**: no están en el cliente correcto, ni en otro cliente, ni en el historial de cambios.
- **Albert tiene la explicación más clara:** un mismo comprobante (261114) pagó a **dos clientes**, Carlos Pacheco y Albert. A Albert se le anotaron $259,41 cuando le faltaban **$320**. Esa diferencia es justo **$60,59**.
- **Solución:** registrar los 4 pagos que faltan desde la ficha de cada cliente, con el comprobante en mano. Abajo están los pasos.

## Detalle por cliente

### 1. Constructora Ew 2010 — debe $850 (despacho #3347)
- El despacho #3347 se hizo el **21-sep-2026** a crédito por $850 y venció el 29-sep.
- Ese mismo día, **dos horas antes**, el cliente había pagado "PAGO TOTAL DEUDA" ($1.316,20). Ese pago cubrió todo lo anterior, pero no el #3347, que se creó después.
- **No hay ningún cruce registrado**, ni pagos posteriores. Tampoco aparece en el historial de cambios un cruce que se haya cargado y luego borrado.
- **Qué falta:** registrar el cruce de $850. Antes, conviene que administración anote **contra qué** se cruzó (una deuda nuestra con ellos, mercancía, servicio), porque el sistema no tiene cómo comprobarlo.

### 2. Inversiones y Suministro Yahveh — debe $313,43 (resto del despacho #4804)
- Despachos desde el 27-oct: #4352 ($2.604), #4551 ($2.640), #4632 ($2.300), #4745 ($354,60) y #4804 ($3.037,02 − $7,40 de devolución). Total: **$10.928,22**.
- Pagos registrados en noviembre: 12 pagos que suman **$10.614,79** (el último, $235 el 20-nov).
- Diferencia: **$313,43**. Todos los despachos coinciden con su deuda en el sistema; no hay ningún monto inflado.
- **Qué falta:** el pago de $313,43 no está registrado. Si el cliente lo hizo, hay que buscar el comprobante y cargarlo. Ojo: el 16-nov hay un pago de **$311,57** (referencia 59rfy). Conviene confirmar con el banco que ese pago no era en realidad de $313,43; si fue así, faltarían solo $1,86 y no $313,43.

### 3. KIA 241 — debe $64,50 (diferencia de intercambio en el despacho #3596)
- El 02-oct-2026 el cliente cambió 10 cabillas de 12 mm × 6 m ($64,50) por 10 cabillas de 12 mm × 12 m ($129). La diferencia a pagar era **$64,50**.
- La pantalla de devoluciones tiene una opción para **cobrar la diferencia en el momento**. Si no se llena, el sistema la deja como deuda. En este caso **no se llenó**, así que quedó como deuda de $64,50.
- **Qué falta:** si el cliente pagó esa diferencia, registrar el pago de $64,50 con su método y referencia.

### 4. Albert Omar Ruiz Ávila — debe $60,59 (resto del despacho #3262)
- El despacho #3262 fue a crédito por **$734,50**.
- El 29-sep se registraron dos pagos: **$414,50** en USDT ("PAGO DEL VIERNES"). Con eso le faltaban exactamente **$320**.
- Cinco minutos después se registró un pago móvil de **$259,41** con referencia **"261114 COMPROBANTE PAGO 2 DEUDAS"**.
- **Ese mismo comprobante 261114** se usó un minuto antes para pagar **$698,50** a **Carlos Pacheco**, que quedó en $0.
- **Conclusión probable:** el comprobante 261114 era por **$1.018,50** ($698,50 de Carlos + $320 de Albert), y al repartirlo a Albert se le anotaron $259,41 en lugar de $320. La diferencia es **$60,59**. Para confirmarlo hay que ver el monto del comprobante en el banco.
- **Hoy (23-nov)** la administradora registró un "Cruce" de $60,59 a las 8:59 a. m. (hora de Venezuela) con la nota "LO ACTUALIZO Y SE VUELVE A COLOCAR", y lo revirtió a las 9:25 a. m. Por eso vuelve a aparecer la deuda.
- **Qué falta:** si el comprobante dice $1.018,50, registrar $60,59 como **"Transf. / Pago Móvil"** con referencia "261114 (diferencia)", no como "Cruce", para que el método coincida con el dinero que realmente entró.

## Pasos para la administradora (por cada cliente)

1. Tener a mano el comprobante (o la nota del cruce).
2. Abrir **Clientes**, buscar el cliente y abrir su **ficha**.
3. En **"Registrar abono"**, poner el monto exacto, el **método** real (Zelle, USDT, Pago Móvil, Cruce…) y la **referencia** del comprobante.
4. En la descripción, escribir el despacho que paga, por ejemplo "PAGO FACT 3347".
5. Pulsar **"Confirmar abono" una sola vez** y esperar. El sistema todavía no protege contra registros duplicados (ver OP-2026-038, falla G4). Si da error, **revisar el historial antes de volver a intentarlo**.

## Relación con la auditoría de código (OP-2026-038)

- Ninguno de los 4 casos es causado por un error de cálculo. Son pagos que no se cargaron.
- KIA muestra una mejora útil: al registrar un intercambio con diferencia a pagar, la pantalla debería **preguntar** "¿el cliente pagó la diferencia ahora?" en lugar de dejarla como deuda sin avisar.
- Albert muestra otra: cuando **un comprobante paga a varios clientes**, sería útil que el sistema avisara si la referencia ya se usó y mostrara cuánto queda por repartir.

## Pendiente / sin verificar

- Confirmar en el banco el monto del comprobante 261114 (Albert / Carlos Pacheco).
- Confirmar si el pago de $311,57 del 16-nov de Yahveh fue en realidad de $313,43.
- Confirmar contra qué se hizo el cruce de $850 de Constructora Ew 2010.
- Confirmar el pago de la diferencia de KIA 241 (método y referencia).
- Los 4 pagos los debe registrar administración. Este caso solo diagnostica.
