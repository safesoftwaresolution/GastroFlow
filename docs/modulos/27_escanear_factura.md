# 27. Escanear factura de proveedor

En **Finanzas → Escanear factura** el dueño fotografía una factura de proveedor y GastroFlow llena los datos (proveedor,
NIT, número, fechas y total). Se revisa y, al confirmar, se crea una **factura de proveedor** con la foto adjunta. La
factura entra sola a los egresos y a «Cuentas por pagar» de Finanzas (módulo de proveedores, `proveedor_facturas`).

## 1. Flujo (dos pasos: nada se guarda sin revisión, es dinero)

1. **Leer** — `POST /proveedores/facturas/escanear` (multipart, campo `imagen`, máx. 5 MB). El navegador reduce antes la
   foto (lado mayor 2.000 px, JPEG, que quepa en 2 MB). Un modelo de visión devuelve un **borrador**; no toca la base de datos.
2. **Revisar** — la foto queda al lado del formulario para comparar. Los campos dudosos se marcan con el motivo.
3. **Confirmar** — `POST /proveedores/facturas/escaneada` (multipart: `archivo` + campos revisados) crea la factura con
   `ProveedorFacturaService.create` (el mismo almacén que las facturas subidas a mano) y, si se marcó «Ya la pagué»,
   la marca como pagada con el método elegido (`metodo_pago`: efectivo, transferencia, tarjeta u otro).

**Método de pago.** Se guarda en `proveedor_facturas.metodo_pago` (migración 140, opcional). Lo valida
`ProveedorFacturaService.normalizarMetodoPago` (lista cerrada; un valor distinto es `FACTURA_METODO_PAGO_INVALIDO`) y en
el escaneo se comprueba antes de crear la factura. El botón de pagar de Proveedores → Facturas
(`PATCH /proveedores/facturas/:id/pagar`, cuerpo `{ metodo_pago }`) pregunta «¿Con qué se pagó?» y el listado muestra
«Pagada · Efectivo». Las facturas pagadas antes de este cambio quedan sin método. El método es solo informativo: Finanzas ya cuenta cada factura como costo por su fecha de emisión (pagada o no), así que marcarla como pagada no crea ningún egreso nuevo ni hay que registrarla otra vez como gasto manual.

## 2. Qué lee y qué avisa (`services/Tenant/FacturaScanService.js`)

- Lee proveedor (nombre y NIT), número, fecha de emisión y vencimiento, subtotal, IVA y total. Si un dato no se ve, la IA
  devuelve `null` y la pantalla pide escribirlo: **nunca inventa**. Las fechas colombianas `DD/MM/AAAA` se convierten.
- **Alertas** (campo resaltado + motivo): total ilegible, inusual (< $ 1.000 o > $ 100.000.000) o que no cuadra con
  subtotal + IVA; fecha ilegible, futura o de hace más de un año; vencimiento anterior a la emisión (se descarta);
  número o proveedor no encontrados.
- **Proveedor:** se reconoce por NIT (tolera el dígito de verificación) o por nombre igual. Si no existe se ofrece crearlo ya
  rellenado; si el «nuevo» coincide con uno existente se reutiliza, no se duplica. Solo se ofrecen proveedores activos.

### Facturas largas (varias fotos y fotos muy altas)

Un tiquete angosto de metro y medio, reducido a 2000 px de alto, quedaba con letra ilegible. Ahora:

- **Hasta 4 fotos por factura** («Tomar foto» y «Elegir de la galería», que admite varias). Se envían juntas en una sola
  lectura (`POST /proveedores/facturas/escanear`, campo `imagen` repetido) y el modelo las trata como partes de la misma
  factura, de arriba hacia abajo, sin repetir las líneas que caen en el borde (`FacturaScanService.analizar` acepta un
  `Buffer` o una lista de ellos; `GroqVision.leer` acepta `imagenes: [{imagen, mime}]`, hasta 5).
- **Una foto muy alta se corta en el navegador** en trozos de hasta 2000 px de alto que conservan el ancho (hasta 1600 px)
  y se solapan 160 px (`public/js/core/cortar-factura.js`, la geometría se prueba sin navegador). Los trozos totales nunca
  pasan de 4: si hay varias fotos, cada una admite menos trozos y, si aun así no caben, se reduce lo justo.
- **Respaldo:** lo que se guarda como archivo de la factura es UNA sola imagen con todas las fotos una debajo de otra
  (ancho de hasta 1200 px, tope de 2 MB), no los trozos.
- **Límites en el servidor:** 4 fotos, 5 MB cada una y 12 MB en total (`FACTURA_DEMASIADAS_FOTOS`, `FACTURA_IMAGEN_GRANDE`).
- Prueba con la IA real: un tiquete sintético de 900×4400 px con 110 líneas pequeñas, cortado en 3 trozos, se leyó completo
  (110 ítems, total correcto y ninguna línea repetida en los solapes).

### Detalle de lo comprado (ítems) e historial de precios

Cada factura (escaneada o cargada a mano desde Proveedores) puede llevar el detalle de lo comprado: **descripción,
cantidad, unidad, valor unitario y valor total**. Es una tabla hija, `proveedor_factura_items` (migración 141, FK a
`proveedor_facturas` con `ON DELETE CASCADE`), y es **solo historial de compras**: no se enlaza con insumos ni con
productos y **no mueve el inventario** ni la contabilidad (Finanzas sigue contando cada factura por su total, así que los
ítems no duplican ningún gasto). Las facturas anteriores a la migración quedan sin ítems.

- **Reconocer el mismo ítem entre facturas:** `descripcion_clave` es la descripción sin tildes, mayúsculas ni signos
  (`utils/lecturaImagen.claveNombre`; el front usa la misma regla en `ItemsFactura.clave`). «Fríjol Cargamanto» y
  «frijol cargamanto!» son el mismo ítem. Límite conocido: «Tilapia» y «Pescado tilapia» no empatan (una opción de unir
  nombres sería el siguiente paso).
- **Solo se compara en la misma unidad** (`kg` con `kg`, `lb` con `lb`): la unidad se normaliza (`Kilos` → `kg`).
- **Validación** (`utils/itemsFactura.js`, estricta en el servidor): hasta 300 ítems; descripción, cantidad > 0 y al menos
  un valor; si falta el total se calcula (cantidad × unitario) y si falta el unitario también. Las filas totalmente vacías
  se descartan; una inválida rechaza la factura entera con «Ítem N: …» (`FACTURA_ITEM_INVALIDO`) **antes** de subir el
  archivo a R2. La factura y sus ítems se guardan en **una sola transacción** (`ProveedorFacturaRepository.create`).
- **Escaneo:** la IA propone las líneas (`items` en el JSON); lo que no se lee queda en blanco para completarlo, y se avisa
  si la suma no cuadra con el total. La pantalla de revisión es una tabla editable (`public/js/core/items-factura.js`) que
  muestra, por línea, la última compra al proveedor y cuánto cambió (▲/▼ %).
- **Historial por proveedor:** `GET /proveedores/:id/items` (agrupado por ítem y unidad: última compra, variación frente
  a la anterior, mínimo, máximo y promedio), `GET /proveedores/:id/items/historial?clave=&unidad=` (todas las compras de un
  ítem) y `GET /proveedores/facturas/:id/items` (detalle de una factura). En Proveedores → Facturas hay un panel «Precios
  de lo comprado» con buscador, tendencia y el detalle de cada factura.

## 3. Duplicados

Antes de guardar (y de nuevo en el servidor al confirmar): con número, mismo proveedor y mismo número (sin espacios ni
mayúsculas: `fe 1234` = `FE1234`); sin número, mismo proveedor, fecha de emisión y total. Si existe, el servidor responde
409 `FACTURA_DUPLICADA` con la factura existente y la pantalla pide marcar «Es otra factura, guardar de todos modos»
(`forzar_duplicado`). Solo avisa: el dueño decide. No hay índice único en la base de datos, así que dos confirmaciones
simultáneas exactas podrían colarse (poco probable; documentado, no resuelto).

## 4. Foto de respaldo: dónde se guarda (bucket privado de R2)

La foto reducida se adjunta a la factura (tope 2 MB, tipo verificado por bytes) y **solo se guarda al confirmar**. Va a un
**bucket privado de Cloudflare R2**, no a la base de datos (`services/Tenant/FacturaArchivoStorage.js`):

- **Ruta:** `facturas/<id>-<slug>/<año>/<mes>/<uuid>.<ext>`, por ejemplo `facturas/1-principal/2026/11/…jpg`. El id del
  restaurante no cambia nunca aunque lo renombren; el slug solo ayuda a reconocer la carpeta en Cloudflare. Año y mes salen de
  la fecha de emisión. Cada sucursal es un restaurante más, así que tiene su propia carpeta. Las «carpetas» de R2 son prefijos.
- **Privado de verdad:** el bucket no tiene `r2.dev` ni dominio público, y la base guarda solo la **ruta** (`archivo_key`),
  nunca un enlace. Para verla, `GET /proveedores/facturas/:id/ver` pide el archivo a R2 con la clave del servidor, tras
  comprobar permisos y restaurante. Sin credenciales, R2 niega el acceso (comprobado: HTTP 400).
- **Defensa extra:** la ruta se valida con un patrón exacto y debe pertenecer al restaurante de la sesión antes de hablar con
  R2; una fila alterada que apunte a otro restaurante responde 404 sin consultar R2. La ruta la arma siempre el servidor.
- **Credenciales propias:** `R2_BUCKET_FACTURAS`, `R2_FACTURAS_ACCESS_KEY_ID` y `R2_FACTURAS_SECRET_ACCESS_KEY` (clave acotada a
  ese bucket, permiso Object Read & Write) más la `R2_ACCOUNT_ID` de siempre. Separadas de la clave de los logos y fotos de
  productos: si esa se filtrara, las facturas no quedan expuestas.
- **Sin R2 configurado** (p. ej. la versión de escritorio sin internet) la factura se guarda dentro de la base
  (`archivo_contenido`) como antes. Las facturas viejas se siguen viendo desde la base hasta que se migren.
- **Consistencia:** si la base falla después de subir el archivo, se borra el archivo (no queda huérfano). Al eliminar una
  factura se elimina también su archivo de R2 (best-effort: un fallo se registra pero no impide borrar la factura).
- **Qué se limpia y cuándo** (la tabla `proveedor_facturas` tiene `ON DELETE CASCADE`, así que sin esto los archivos quedarían
  sin referencia para siempre):
  - **Eliminar una factura** → borra su archivo.
  - **Eliminar un proveedor** → antes de borrarlo se localizan las rutas de todas sus facturas y después se borran sus archivos
    (`ProveedorService.delete`).
  - **Eliminar un restaurante** → se borran sus filas de `proveedor_facturas` y, ya confirmado el borrado, **todos** sus archivos
    en R2 (`borrarTodoDelRestaurante`, solo claves `facturas/<id>-…`: el restaurante 7 nunca toca el 77). Si la base falla, no se
    borra nada de R2.
  - Todos son *best-effort*: un fallo de R2 no impide el borrado, y queda registrada **la ruta** en el log del servidor para
    poder eliminar el archivo a mano.
- **Tiempos límite:** el cliente de R2 corta la conexión a los 5 s y la petición a los 20 s, para que un R2 colgado no deje
  abierta la subida o la vista de una factura. Un fallo de R2 al ver una factura responde 502 (no 404).
- **Limitación conocida (carrera):** si alguien elimina una factura exactamente mientras el script la está migrando, puede
  quedar un archivo huérfano en R2 (no se pierde ningún dato). Conviene migrar en una hora de poco uso.

### Migrar las facturas que ya están en la base

`node scripts/migrar-facturas-a-r2.js` (migración `139` aplicada antes). **Haz un respaldo de la base antes.**

| Comando | Qué hace |
| --- | --- |
| *(sin opciones)* | Simulación: cuenta cuántas hay y cuánto pesan. No cambia nada. |
| `--ejecutar` | Sube a R2, **verifica byte a byte (SHA-256)** y libera la copia de la base. |
| `--ejecutar --conservar` | Igual, pero deja la copia en la base hasta que compruebes las facturas en pantalla. |
| `--id=12` | Solo esa factura. |
| `--limite=50` | Las 50 **más antiguas** pendientes (no las que tú elijas: para una concreta usa `--id`). |

Es seguro de repetir (solo toca filas con foto en la base y sin ruta). Si la verificación no coincide, no toca la fila y borra el
archivo subido. Para recuperar el espacio en disco después: `OPTIMIZE TABLE proveedor_facturas;`.

## 5. Doble conteo (importante)

Finanzas suma las facturas de proveedor (por fecha de emisión) **y** los gastos manuales de caja. Si una factura se marca
«Ya la pagué» y además se anota el pago como gasto manual, se cuenta dos veces. La pantalla lo advierte junto al interruptor.
Los recibos sin proveedor (plaza, tiquetes) encajan mejor como gasto manual; no los cubre esta versión.

## 6. Proveedor de IA, clave y límites

- Variable **`FACTURAS_GROQ`** (clave de Groq propia de esta función); si no existe se usa `GROQ_API_KEY`. Sin ninguna, el
  botón no aparece y el endpoint responde 503. Modelo: `GROQ_FACTURAS_MODEL`, luego `GROQ_VISION_MODEL`, luego el de
  visión por defecto (`qwen/qwen3.8-27b`, **en vista previa en Groq: puede retirarse con poco aviso**).
- Cliente: `services/Tenant/Asistente/llm/GroqVision.js` (`crearLectorFacturas()` en `llm/index.js`). Los errores del
  proveedor se traducen con `utils/responderErrorLlm.js` (429/502/503/504, mensajes seguros).
- Límite de uso: 30 lecturas por hora por usuario. Groq mismo devolvió **429 al hacer dos lecturas casi seguidas** durante
  las pruebas: con el modelo de vista previa conviene no encadenar muchas lecturas.
- Permisos: botón visible con el módulo de plan `proveedores` y los permisos `proveedores.ver` y `proveedores.facturas`.

## 7. Lo que se probó

Con la clave real (`FACTURAS_GROQ`) se leyeron **dos facturas ficticias** (una limpia y otra girada 4°, con poco contraste y el
nombre del proveedor solapado con el título): proveedor, NIT, número, fechas, subtotal, IVA y total salieron correctos en
1,5 a 3 s. **No se ha probado con fotos reales** (arrugadas, térmicas, con sombras, manuscritas): hacerlo antes de ofrecerlo.
Contra la base local se probó crear proveedor nuevo + factura con foto, duplicado, forzado y pagada.

**Almacenamiento en R2 (prueba real con el bucket privado `gastroflow-facturas`):** subir una factura nueva (ruta
`facturas/1-principal/2026/11/…`, base sin copia), leerla idéntica, comprobar que sin credenciales R2 la niega y que no aparece
en el bucket público, que otro restaurante recibe 404 con la misma ruta, migrar una factura vieja (simulación y real, ruta por
mes de emisión, lectura idéntica) y que eliminar la factura borra su archivo. Todo con limpieza completa. Un primer intento de
la prueba usó `--limite=1` y migró una factura real de la base de desarrollo (verificada íntegra en R2): por eso existe `--id=`.

## 8. Archivos

- Servicio: `services/Tenant/FacturaScanService.js`; ayudantes comunes: `utils/lecturaImagen.js` (compartidos con la carta).
- Controlador: `app/Http/Controllers/Tenant/FacturaScanController.js`; rutas en `routes/tenant/proveedores.js`.
- Almacenamiento privado: `services/Tenant/FacturaArchivoStorage.js` (lo usa `ProveedorFacturaService`, así que también
  las facturas subidas a mano desde Proveedores), migración `database/migrations/139_proveedor_facturas_r2.sql` y
  `scripts/migrar-facturas-a-r2.js`.
- Duplicados: `ProveedorFacturaRepository.buscarDuplicada`.
- Ítems: `utils/itemsFactura.js` (validación), `repositories/Tenant/ProveedorFacturaItemRepository.js`,
  `public/js/core/items-factura.js` y `public/css/modulos/items_factura.css` (tabla editable), migración
  `database/migrations/141_proveedor_factura_items.sql`; pruebas en `tests/unit/utils/itemsFactura.test.js` y en los tests
  de `ProveedorFacturaService`, `FacturaScanService` y `ProveedorFacturaRepository`.
- Vista y front: `views/finanzas/_modal_escanear_factura.ejs`, `public/js/modulos/escanear_factura.js`, `public/js/core/cortar-factura.js`,
  `public/css/modulos/escanear_factura.css`.
- Pruebas: `tests/unit/services/FacturaScanService.test.js`, `tests/unit/services/GroqVision.test.js`,
  `tests/unit/services/FacturaArchivoStorage.test.js`, `FacturaArchivoStorageLimpieza.test.js`, `ProveedorFacturaService.test.js`,
  `FacturasR2Limpieza.test.js` (borrar proveedor y restaurante), `FacturaScanR2.test.js` (escaneo con R2 de punta a punta),
  `tests/unit/repositories/ProveedorFacturaRepository.test.js` (SQL), `tests/unit/scripts/migrarFacturasR2.test.js`
  (script de migración) y `tests/unit/controllers/ProveedoresFacturaVer.test.js`.
- La migración `139` lleva el `ADD COLUMN` y el `MODIFY … NULL` en sentencias **separadas** a propósito: el runner trata
  «columna duplicada» como «ya aplicada» y, si fueran una sola sentencia, descartaría también el `MODIFY`.

## 9. Pendiente

Recibos sin proveedor como gasto manual de caja, PDF (hoy solo foto), unir nombres de ítems equivalentes,
índice único contra duplicados concurrentes y avisar al contador de las facturas con IVA.
