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
   la marca como pagada.

## 2. Qué lee y qué avisa (`services/Tenant/FacturaScanService.js`)

- Lee proveedor (nombre y NIT), número, fecha de emisión y vencimiento, subtotal, IVA y total. Si un dato no se ve, la IA
  devuelve `null` y la pantalla pide escribirlo: **nunca inventa**. Las fechas colombianas `DD/MM/AAAA` se convierten.
- **Alertas** (campo resaltado + motivo): total ilegible, inusual (< $ 1.000 o > $ 100.000.000) o que no cuadra con
  subtotal + IVA; fecha ilegible, futura o de hace más de un año; vencimiento anterior a la emisión (se descarta);
  número o proveedor no encontrados.
- **Proveedor:** se reconoce por NIT (tolera el dígito de verificación) o por nombre igual. Si no existe se ofrece crearlo ya
  rellenado; si el «nuevo» coincide con uno existente se reutiliza, no se duplica. Solo se ofrecen proveedores activos.

## 3. Duplicados

Antes de guardar (y de nuevo en el servidor al confirmar): con número, mismo proveedor y mismo número (sin espacios ni
mayúsculas: `fe 1234` = `FE1234`); sin número, mismo proveedor, fecha de emisión y total. Si existe, el servidor responde
409 `FACTURA_DUPLICADA` con la factura existente y la pantalla pide marcar «Es otra factura, guardar de todos modos»
(`forzar_duplicado`). Solo avisa: el dueño decide. No hay índice único en la base de datos, así que dos confirmaciones
simultáneas exactas podrían colarse (poco probable; documentado, no resuelto).

## 4. Foto de respaldo

La foto reducida se guarda como archivo adjunto de la factura (`archivo_contenido`, tope 2 MB, tipo verificado por bytes).
Se sirve con el visor ya existente de facturas de proveedor. Solo se guarda al confirmar.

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

## 8. Archivos

- Servicio: `services/Tenant/FacturaScanService.js`; ayudantes comunes: `utils/lecturaImagen.js` (compartidos con la carta).
- Controlador: `app/Http/Controllers/Tenant/FacturaScanController.js`; rutas en `routes/tenant/proveedores.js`.
- Duplicados: `ProveedorFacturaRepository.buscarDuplicada`.
- Vista y front: `views/finanzas/_modal_escanear_factura.ejs`, `public/js/modulos/escanear_factura.js`,
  `public/css/modulos/escanear_factura.css`.
- Pruebas: `tests/unit/services/FacturaScanService.test.js`, `tests/unit/services/GroqVision.test.js`.

## 9. Pendiente

Recibos sin proveedor como gasto manual de caja, PDF (hoy solo foto), líneas de detalle para alimentar inventario/compras,
índice único contra duplicados concurrentes y avisar al contador de las facturas con IVA.
