# Auditoría de Seguridad, Arquitectura y Calidad de Código — Gastroflow

**Fecha de evaluación:** Noviembre 2026  
**Alcance:** Backend Node.js/Express (`app.js`, `server.js`, `routes/`, `app/Http/Controllers/`, `services/`, `repositories/`, `middleware/`, `utils/`), vistas EJS (`views/`), cliente de escritorio (`electron/`) y configuración de despliegue (`Dockerfile`, `.dockerignore`, `package.json`).

---

## 1. Resumen Ejecutivo

Gastroflow cuenta con una base funcional amplia y aciertos de seguridad importantes que deben reconocerse:

- **Consultas SQL parametrizadas:** En la capa de repositorios (`repositories/`) se emplean marcadores posicionales (`?`) con `mysql2/promise`, evitando la inyección SQL clásica en las consultas de negocio.
- **Verificación de pertenencia por tenant (`TenantOwnership`):** El middleware [tenant.js](file:///c:/laragon/www/Gastroflow/middleware/tenant.js) valida activamente que recursos críticos (mesas, pedidos, facturas, clientes, productos) pertenezcan al `tenant_id` autenticado antes de operar sobre ellos.
- **Serialización segura en vistas (`jsonSeguro`):** El helper [jsonSeguro.js](file:///c:/laragon/www/Gastroflow/utils/jsonSeguro.js) escapa `<`, `>`, `&`, `\u2028` y `\u2029` al inyectar estado del servidor en bloques `<script>`, previniendo XSS por cierre prematuro de etiquetas `</script>`.
- **Confirmación explícita en acciones del asistente de IA:** [AsistenteService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Asistente/AsistenteService.js) separa las herramientas de lectura de las de escritura y exige confirmación explícita mediante `ConfirmacionStore` antes de mutar datos.
- **Validación de firmas binarias (Magic Bytes) en Brochures:** [BrochureService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/BrochureService.js#L12-L29) verifica los primeros bytes reales del archivo (`%PDF`, PNG, JPEG, WebP) en lugar de confiar únicamente en `mimetype`.

Sin embargo, el análisis exhaustivo del código fuente reveló **vulnerabilidades críticas y de alta severidad** —principalmente en el middleware global de idempotencia, el empaquetado de secretos en Electron/Docker, la confianza en precios/cantidades enviados por el cliente y la validación de archivos subidos a Cloudflare R2— así como deuda técnica estructural en el motor de facturación y la gestión de transacciones.

---

## 2. Vulnerabilidades de Seguridad Identificadas

### Resumen por Severidad

| ID | Severidad | Vulnerabilidad | Ubicación Principal |
| :--- | :--- | :--- | :--- |
| **VULN-01** | **Crítica** | Reproducción de respuestas entre tenants y sin autenticación en middleware de idempotencia | [idempotency.js](file:///c:/laragon/www/Gastroflow/middleware/idempotency.js#L8-L105), [app.js](file:///c:/laragon/www/Gastroflow/app.js#L50-L51) |
| **VULN-02** | **Crítica** | Fuga de credenciales y sesiones locales en instalador Electron y contenedor Docker | [package.json](file:///c:/laragon/www/Gastroflow/package.json#L63-L94), [.dockerignore](file:///c:/laragon/www/Gastroflow/.dockerignore#L1-L19), [.gitignore](file:///c:/laragon/www/Gastroflow/.gitignore#L61) |
| **VULN-03** | **Alta** | Manipulación de precios, subtotales y cantidades negativas desde el cliente | [FacturaService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FacturaService.js#L72-L171), [POSService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/POSService.js#L174-L201), [AgregarServicioService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Mesas/AgregarServicioService.js#L6-L27), [AgregarItemService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Mesas/AgregarItemService.js#L20-L108) |
| **VULN-04** | **Alta** | Subida irrestricta de archivos al bucket público R2 y XSS almacenado en visualización inline | [productos.js](file:///c:/laragon/www/Gastroflow/routes/tenant/productos.js#L12), [ProductosController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/ProductosController.js#L372-L384), [ProveedoresController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/ProveedoresController.js#L92-L129) |
| **VULN-05** | **Alta** | Inyección de CSS / ruptura de contexto `<style>` mediante color de acento no validado | [PerfilController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/PerfilController.js#L36-L38), [accent-vars.ejs](file:///c:/laragon/www/Gastroflow/views/partials/layout/accent-vars.ejs#L10-L19) |
| **VULN-06** | **Media** | Rate Limiters detrás de Cloudflare sin `getClientIp` y `CF_ORIGIN_SECRET` opcional | [auth.js](file:///c:/laragon/www/Gastroflow/routes/auth.js#L14-L29), [qr_api.js](file:///c:/laragon/www/Gastroflow/routes/qr_api.js#L7-L32), [clientIp.js](file:///c:/laragon/www/Gastroflow/utils/clientIp.js#L16-L28) |
| **VULN-07** | **Media** | Omisión de permisos en creación masiva de mesas y rutas de consulta de productos | [mesas.js](file:///c:/laragon/www/Gastroflow/routes/tenant/mesas.js#L25), [web.js](file:///c:/laragon/www/Gastroflow/routes/web.js#L158) |
| **VULN-08** | **Media** | Omisión de validación de sesión QR cuando la mesa está libre y cantidades sin límite | [PedidoQRService.js](file:///c:/laragon/www/Gastroflow/services/Public/PedidoQRService.js#L37-L42) |
| **VULN-09** | **Media** | Aceptación de JWT por Query String en todas las rutas protegidas | [auth.js](file:///c:/laragon/www/Gastroflow/middleware/auth.js#L22-L25) |
| **VULN-10** | **Media** | Desactivación del sandbox en Electron y exposición del servidor local en `0.0.0.0` | [main.js](file:///c:/laragon/www/Gastroflow/electron/main.js#L25-L36), [server.js](file:///c:/laragon/www/Gastroflow/server.js#L34) |
| **VULN-11** | **Baja** | Inyección de cabecera `Host` en `/sitemap.xml` e impresión de QR | [app.js](file:///c:/laragon/www/Gastroflow/app.js#L54-L88), [MesaQRController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/Mesas/MesaQRController.js#L27-L30) |
| **VULN-12** | **Baja** | Inyección HTML en correos transaccionales de registro | [RegistroService.js](file:///c:/laragon/www/Gastroflow/services/Shared/RegistroService.js#L67-L84) |
| **VULN-13** | **Baja** | Comparación no constante de firma en webhook de Wompi y ausencia de ventana temporal | [WompiService.js](file:///c:/laragon/www/Gastroflow/services/Shared/WompiService.js#L177-L179) |
| **VULN-14** | **Baja** | Exposición de `error.stack` en respuestas HTTP, `GET /auth/logout` y reporte pesado sin límite | [TenantsController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Admin/TenantsController.js#L151), [ProductosController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/ProductosController.js#L35), [PerfilController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/PerfilController.js#L100) |

---

### Detalle Técnico y Remediación por Vulnerabilidad

#### VULN-01 (Crítica): Reproducción de respuestas entre tenants y sin autenticación en middleware de idempotencia

- **Ubicación:** [middleware/idempotency.js](file:///c:/laragon/www/Gastroflow/middleware/idempotency.js#L8-L105) y [app.js](file:///c:/laragon/www/Gastroflow/app.js#L50-L51).
- **Causa raíz:**
  1. `idempotencyMiddleware` se registra globalmente en `app.js` en la línea 51, **antes** de `requireAuth` y `attachTenantContext`.
  2. La clave de caché se construye únicamente con el valor enviado por el cliente: `const cacheKey = \`idemp:${key}\`;` (línea 24), sin vincularla al `tenant_id`, al `user.id`, al método HTTP ni a la ruta (`req.originalUrl`).
  3. El middleware intercepta `res.json` en todas las peticiones `POST`, `PUT`, `PATCH` y `DELETE` (incluyendo `POST /auth/login`, que devuelve `{ user, token }` en [AuthController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/AuthController.js#L76-L80)) y almacena en memoria cualquier respuesta `2xx` durante 30 minutos (`1800` segundos).
- **Impacto:** Si dos clientes o tenants utilizan claves de idempotencia predecibles o colisionantes, o si una petición no autenticada envía un `Idempotency-Key` ya procesado, el servidor devuelve el cuerpo JSON en caché de otro tenant o usuario sin ejecutar los middlewares de autenticación ni autorización.
- **Remediación:**
  1. Montar el middleware de idempotencia **después** de `requireAuth` y `attachTenantContext` (o incluir el contexto autenticado en la clave).
  2. Excluir explícitamente rutas de autenticación (`/auth/*`) y webhooks públicos.
  3. Construir la clave de caché incluyendo identidad, método y ruta:

```javascript
// middleware/idempotency.js
const userScope = req.user ? `${req.user.tenant_id || 'admin'}:${req.user.id}` : 'anon';
const cacheKey = `idemp:${userScope}:${req.method}:${req.baseUrl}${req.path}:${key}`;
```

---

#### VULN-02 (Crítica): Fuga de credenciales y sesiones locales en instalador Electron y contenedor Docker

- **Ubicación:** [package.json](file:///c:/laragon/www/Gastroflow/package.json#L63-L94), [.dockerignore](file:///c:/laragon/www/Gastroflow/.dockerignore#L1-L19), [.gitignore](file:///c:/laragon/www/Gastroflow/.gitignore#L61).
- **Causa raíz:**
  1. En el directorio raíz existe `SECRETS/gastroflow-wallet-61b6f64d52c9.json` (credencial de cuenta de servicio de Google Cloud/Wallet), `.local-desktop/` (que contiene `jwt.secret`, `production-session.json` con un JWT de producción activo y `mysql-data/`) y archivos temporales `_*.tmp.js`.
  2. En [package.json](file:///c:/laragon/www/Gastroflow/package.json#L69-L77), `build.files` incluye `"**/*"` y solo excluye `.env`, `docs`, `tests` y `.git`. Al compilar el instalador (`npm run electron:build`), `electron-builder` empaqueta `SECRETS/` dentro de `app.asar`, el cual se distribuye públicamente en GitHub Releases.
  3. En [.dockerignore](file:///c:/laragon/www/Gastroflow/.dockerignore#L1-L19) no se excluyen `SECRETS/`, `.local-desktop/`, `dist-electron/`, `resources/mysql-portable/` ni `_*.tmp.js`. La instrucción `COPY . .` en [Dockerfile](file:///c:/laragon/www/Gastroflow/Dockerfile#L22) incorpora todos estos archivos dentro de la imagen del contenedor.
  4. En [.gitignore](file:///c:/laragon/www/Gastroflow/.gitignore#L61) figura `secrets/` en minúsculas; en sistemas de archivos sensibles a mayúsculas (Linux CI/CD), `SECRETS/` no queda ignorado.
- **Impacto:** Exposición de claves privadas de cuentas de servicio y secretos locales a cualquier usuario que descargue el instalador de escritorio o tenga acceso a la imagen Docker.
- **Remediación:**
  1. **Rotar de inmediato** la clave de cuenta de servicio de Google Cloud (`gastroflow-wallet-61b6f64d52c9.json`) y cualquier token almacenado en `.local-desktop/production-session.json`.
  2. Actualizar `build.files` en `package.json`, `.dockerignore` y `.gitignore`:

```json
// package.json -> build.files
"files": [
  "**/*",
  "!.env*",
  "!SECRETS{,/**/*}",
  "!.local-desktop{,/**/*}",
  "!.atl{,/**/*}",
  "!.codegraph{,/**/*}",
  "!_*.tmp.js",
  "!_undef.config.mjs",
  "!docs{,/**/*}",
  "!tests{,/**/*}"
]
```

---

#### VULN-03 (Alta): Manipulación de precios, subtotales y cantidades desde el cliente

- **Ubicación:**
  - [services/Tenant/FacturaService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FacturaService.js#L72-L171) y [repositories/Tenant/FacturaRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/FacturaRepository.js#L115-L275)
  - [services/Tenant/POSService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/POSService.js#L174-L201)
  - [services/Tenant/Mesas/AgregarServicioService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Mesas/AgregarServicioService.js#L6-L27)
  - [services/Tenant/Mesas/AgregarItemService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Mesas/AgregarItemService.js#L20-L108)
- **Causa raíz:**
  1. **Facturación directa (`POST /facturas`):** Aunque `ComboArmableService` y `ModificadorService` recalculan sus precios desde la base de datos, para los productos estándar y servicios `FacturaService.create()` toma `p.precio`, `p.subtotal` y `facturaData.total` directamente del cuerpo de la petición (`req.body`) y los inserta en `factura_detalles` y `facturas` sin consultar `productos.precio_unidad` ni recalcular el total en el servidor.
  2. **Borradores POS (`POSService._resolverItems`):** Toma `parseFloat(p.precio)` directamente del cliente en lugar de consultar el precio del catálogo en base de datos.
  3. **Servicios en mesas (`AgregarServicioService.execute`):** Inserta `precio` y `cantidad` directamente desde `req.body` sin consultar la tabla `servicios` y sin validar que `cantidad > 0` y `precio >= 0`.
  4. **Ítems en mesas (`AgregarItemService.execute`):** Valida `cantidad === null || cantidad === undefined` pero no verifica que `Number(cantidad) > 0` ni `Number.isFinite(Number(cantidad))`, permitiendo cantidades negativas que restan del total del pedido. Además, en `_getOrCreateMirrorProduct` (líneas 162-189), si un insumo de cerámica tiene `precio_venta` en `0`, el servicio actualiza `productos.precio_unidad` en la base de datos usando `precioSugerido` enviado por el cliente.
- **Impacto:** Alteración de totales de facturación, descuentos no autorizados mediante cantidades negativas en pedidos o servicios, y modificación persistente del precio de productos espejo.
- **Remediación:**
  - En todos los flujos de creación de pedidos y facturas, **nunca confiar en precios o subtotales enviados por el cliente**. Consultar siempre `productos.precio_unidad` y `servicios.precio` filtrando por `tenant_id` en el servidor, validar estrictamente `Number.isFinite(cantidad) && cantidad > 0`, y calcular `subtotal = cantidad * precioServidor` y `total = sum(subtotales)` en el backend.

---

#### VULN-04 (Alta): Subida irrestricta de archivos a R2 y XSS almacenado en visualización inline

- **Ubicación:**
  - [routes/tenant/productos.js](file:///c:/laragon/www/Gastroflow/routes/tenant/productos.js#L12) y [app/Http/Controllers/Tenant/ProductosController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/ProductosController.js#L372-L384)
  - [routes/tenant/perfil.js](file:///c:/laragon/www/Gastroflow/routes/tenant/perfil.js#L11-L17) y [routes/tenant/configuracion.js](file:///c:/laragon/www/Gastroflow/routes/tenant/configuracion.js#L13-L18)
  - [app/Http/Controllers/Tenant/ProveedoresController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/ProveedoresController.js#L92-L129)
- **Causa raíz:**
  1. En `routes/tenant/productos.js`, `multer` se configura sin `fileFilter`. `ProductosController.uploadImage` sube cualquier archivo (`req.file.buffer`, `req.file.originalname`, `req.file.mimetype`) directamente a Cloudflare R2. Dado que `R2_PUBLIC_URL` está permitido en la directiva `frame-src` de la Content Security Policy ([app.js](file:///c:/laragon/www/Gastroflow/app.js#L189)), un archivo `.html` o `.svg` subido se sirve con su `Content-Type` original desde un origen confiado.
  2. En `routes/tenant/perfil.js`, el filtro `file.mimetype.startsWith('image/')` permite `image/svg+xml` (formato XML capaz de ejecutar bloques `<script>` al abrirse directamente).
  3. En `ProveedoresController.verFactura`, el archivo almacenado en base de datos se sirve con `Content-Disposition: inline; filename="${factura.archivo_nombre}"` usando el `mimetype` declarado por el cliente sin verificar firmas binarias ni interpolar de forma segura las comillas en `archivo_nombre`.
- **Impacto:** Almacenamiento y ejecución de HTML/JavaScript arbitrario (Stored XSS) en el dominio público de activos o al visualizar facturas de proveedores.
- **Remediación:**
  1. Extraer la función `detectarMimeReal(buffer)` de [BrochureService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/BrochureService.js#L12-L29) a un utilitario compartido (`utils/validadorArchivos.js`) y aplicarla en **todas** las subidas (productos, perfil, configuración, proveedores), permitiendo únicamente `image/jpeg`, `image/png`, `image/webp` (y `application/pdf` donde corresponda), rechazando `image/svg+xml` y `text/html`.
  2. Generar claves en R2 usando `crypto.randomUUID()` y una extensión derivada del MIME real detectado, nunca de `file.originalname`.
  3. En `ProveedoresController.verFactura`, sanitizar el nombre del archivo y añadir cabeceras de aislamiento:

```javascript
const safeName = String(factura.archivo_nombre || 'factura').replace(/["\\\r\n]/g, '_');
res.setHeader('Content-Type', mimeReal);
res.setHeader('X-Content-Type-Options', 'nosniff');
res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
```

---

#### VULN-05 (Alta): Inyección de CSS / Ruptura de contexto `<style>` mediante color de acento

- **Ubicación:** [app/Http/Controllers/Tenant/PerfilController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/PerfilController.js#L36-L38), [utils/colorAcento.js](file:///c:/laragon/www/Gastroflow/utils/colorAcento.js#L17-L21), [views/partials/layout/accent-vars.ejs](file:///c:/laragon/www/Gastroflow/views/partials/layout/accent-vars.ejs#L10-L19).
- **Causa raíz:** `PerfilController.update` guarda `JSON.parse(colores).primary` en `tenants.config` sin validar que sea un color hexadecimal válido. Posteriormente, `accent-vars.ejs` inyecta `<%= color %>` dentro de una etiqueta `<style>`. La codificación HTML de EJS (`<%= %>`) no impide inyecciones de propiedades CSS (`; background-image: url(...)`) porque los caracteres `;`, `:`, `(`, `)` y `/` no son escapados por HTML.
- **Impacto:** Inyección de reglas CSS arbitrarias en todas las vistas del tenant y en su menú público QR.
- **Remediación:** Validar el formato hexadecimal tanto al guardar en `PerfilController.js` como al resolver el color en [utils/colorAcento.js](file:///c:/laragon/www/Gastroflow/utils/colorAcento.js#L17-L21):

```javascript
// utils/colorAcento.js
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function obtenerColorPrimarioTenant(config, fallback = COLOR_ACENTO_DEFAULT) {
    const obj = parsearConfigTenant(config);
    const candidate = obj?.colores?.primary ? String(obj.colores.primary).trim() : '';
    return HEX_COLOR_RE.test(candidate) ? candidate : fallback;
}
```

---

#### VULN-06 (Media): Rate Limiters detrás de Cloudflare sin `getClientIp` y `CF_ORIGIN_SECRET` opcional

- **Ubicación:** [routes/auth.js](file:///c:/laragon/www/Gastroflow/routes/auth.js#L14-L29), [routes/qr_api.js](file:///c:/laragon/www/Gastroflow/routes/qr_api.js#L7-L32), [routes/hub.js](file:///c:/laragon/www/Gastroflow/routes/hub.js#L9-L15), [utils/clientIp.js](file:///c:/laragon/www/Gastroflow/utils/clientIp.js#L16-L28), [app/Http/Controllers/Public/PedidoQRController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Public/PedidoQRController.js#L9).
- **Causa raíz:**
  1. Mientras que el limitador global en `app.js` usa `keyGenerator: req => ipKeyGenerator(getClientIp(req))`, los limitadores críticos (`loginLimiter`, `registroLimiter`, `qrOrderLimiter`, `qrReadLimiter`, `qrSolicitudLimiter`, `hubLimiter`) omiten `keyGenerator`. Con `trust proxy = 1` detrás de Cloudflare, `req.ip` corresponde a la IP del nodo de borde (POP) de Cloudflare, haciendo que 5 intentos fallidos de login o 3 pedidos QR bloqueen a todos los usuarios que compartan ese nodo de Cloudflare.
  2. En [utils/clientIp.js](file:///c:/laragon/www/Gastroflow/utils/clientIp.js#L17-L20), si `CF_ORIGIN_SECRET` no está definido, `viniendoDeCloudflare(req)` devuelve `true`, confiando ciegamente en cualquier cabecera `CF-Connecting-IP` enviada por el cliente si el puerto de origen es accesible directamente.
  3. En `PedidoQRController.js`, se lee `req.headers['x-forwarded-for']` directamente en lugar de usar `getClientIp(req)`.
- **Remediación:**
  - Configurar `keyGenerator: req => ipKeyGenerator(getClientIp(req))` en todos los instancias de `rateLimit`.
  - En producción (`NODE_ENV === 'production'`), exigir `CF_ORIGIN_SECRET` o validar que la IP de conexión pertenezca a los rangos de Cloudflare antes de confiar en `CF-Connecting-IP`.
  - Reemplazar `req.headers['x-forwarded-for']` por `getClientIp(req)` en `PedidoQRController.js`.

---

#### VULN-07 (Media): Omisión de permisos en creación masiva de mesas y rutas de consulta de productos

- **Ubicación:** [routes/tenant/mesas.js](file:///c:/laragon/www/Gastroflow/routes/tenant/mesas.js#L25) y [routes/web.js](file:///c:/laragon/www/Gastroflow/routes/web.js#L158).
- **Causa raíz:**
  1. En `routes/tenant/mesas.js`, la ruta `router.post('/crear-masivas', Management.storeMasivas)` no incluye `requirePermission('mesas.gestionar')`, a diferencia de `POST /crear` (línea 24). Cualquier usuario con el permiso básico `mesas.ver` (por ejemplo, un mesero) puede crear hasta 50 mesas por petición.
  2. En `routes/web.js`, `/productos` se monta sin `requirePermission('productos.ver')` a nivel de router (a diferencia de `/api/productos` en la línea 168), dejando `GET /productos/categorias`, `GET /productos/buscar` y `GET /productos/:id` accesibles para cualquier usuario autenticado del tenant sin ese permiso.
- **Remediación:** Añadir `requirePermission('mesas.gestionar')` en `POST /crear-masivas` y `requirePermission('productos.ver')` en las rutas de lectura de `routes/tenant/productos.js`.

---

#### VULN-08 (Media): Omisión de validación de sesión QR cuando la mesa está libre y cantidades sin límite

- **Ubicación:** [services/Public/PedidoQRService.js](file:///c:/laragon/www/Gastroflow/services/Public/PedidoQRService.js#L37-L42) y líneas `162-164`.
- **Causa raíz:**
  1. La validación `if (mesa.qr_session_id && clientSession !== mesa.qr_session_id)` solo se ejecuta si `mesa.qr_session_id` no es nulo. Cuando una mesa se libera al facturar o expira tras 2 horas, `qr_session_id` queda en `NULL`. En ese estado, un cliente externo que conozca el `qr_token` estático de la mesa puede invocar directamente `POST /api/qr/pedidos` sin haber pasado por `GET /qr/:qrToken` ni poseer la cookie `gf_qr_sess`.
  2. No existe un límite superior para `itemsInput.length` ni para `item.cantidad` (ni validación de entero positivo), permitiendo enviar pedidos con cantidades desproporcionadas que distorsionan el tablero de cocina.
- **Remediación:**
  - Exigir siempre que `mesa.qr_session_id` exista y coincida con `clientSession` en `procesarPedido` y `crearSolicitud` (`if (!mesa.qr_session_id || clientSession !== mesa.qr_session_id)`), obligando a que toda sesión se inicie escaneando el menú.
  - Validar que `itemsInput.length <= 50` y que cada `cantidad` sea un entero entre `1` y `99`.

---

#### VULN-09 (Media): Aceptación de JWT por Query String en todas las rutas protegidas

- **Ubicación:** [middleware/auth.js](file:///c:/laragon/www/Gastroflow/middleware/auth.js#L22-L25).
- **Causa raíz:** `if (!token && req.query.token) { token = req.query.token; }` acepta tokens de sesión en la URL en cualquier endpoint del sistema. Los parámetros de URL quedan registrados en logs de acceso, en el historial del navegador, en cabeceras `Referer` y en el propio `errorHandler.js` (`url: req.originalUrl`).
- **Remediación:** Eliminar la lectura de `req.query.token` del middleware general `requireAuth`, o restringirla exclusivamente a un endpoint puntual de vinculación inicial que intercambie un código de un solo uso (one-time code) de corta duración por una cookie `httpOnly`.

---

#### VULN-10 (Media): Desactivación del sandbox en Electron y exposición del servidor local en `0.0.0.0`

- **Ubicación:** [electron/main.js](file:///c:/laragon/www/Gastroflow/electron/main.js#L25-L36), [server.js](file:///c:/laragon/www/Gastroflow/server.js#L34).
- **Causa raíz:**
  1. En `electron/main.js` se invoca `app.commandLine.appendSwitch('no-sandbox')` y `disable-gpu-sandbox`, deshabilitando el aislamiento de procesos de Chromium para todas las ventanas (incluida la ventana que carga URLs remotas o contenido de tenants).
  2. En `server.js`, Express escucha en `0.0.0.0:3000` incluso cuando se ejecuta embebido dentro de Electron (`GASTROFLOW_DESKTOP=1`), exponiendo el servidor local (y endpoints como `/desktop/link`) a todos los dispositivos conectados a la misma red Wi-Fi/LAN.
- **Remediación:**
  - Eliminar `no-sandbox` y `disable-gpu-sandbox` en `electron/main.js`.
  - En `server.js`, enlazar a `127.0.0.1` cuando `process.env.GASTROFLOW_DESKTOP === '1'` (`const HOST = process.env.GASTROFLOW_DESKTOP === '1' ? '127.0.0.1' : (process.env.HOST || '0.0.0.0');`).

---

#### VULN-11 a VULN-14 (Baja): Otros hallazgos puntuales

- **VULN-11 (`Host` Header Injection):** En [app.js](file:///c:/laragon/www/Gastroflow/app.js#L57) (`/sitemap.xml`) y [MesaQRController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/Mesas/MesaQRController.js#L28) se construye la URL base a partir de `req.headers['x-forwarded-host'] || req.headers.host`. Usar siempre `process.env.APP_URL` como fuente canónica de dominio.
- **VULN-12 (Inyección HTML en correos):** En [RegistroService.js](file:///c:/laragon/www/Gastroflow/services/Shared/RegistroService.js#L71), `nombre_completo` se interpola sin escapar en la plantilla HTML del correo de verificación. Escapar caracteres HTML (`&`, `<`, `>`, `"`, `'`) antes de construir el cuerpo del correo.
- **VULN-13 (Firma de Webhook Wompi):** En [WompiService.js](file:///c:/laragon/www/Gastroflow/services/Shared/WompiService.js#L179), reemplazar `computed === signature.checksum` por `crypto.timingSafeEqual` (tal como ya se hace en `hubToken.js`) y verificar que el `timestamp` del evento no tenga una antigüedad mayor a 5-10 minutos.
- **VULN-14 (Exposición de Stack Traces, Logout por GET y Endpoint de Reporte Pesado):**
  - Eliminar `stack: error.stack` en las respuestas de [TenantsController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Admin/TenantsController.js#L151) y [ProductosController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/ProductosController.js#L35).
  - Deshabilitar `GET /auth/logout` en [routes/auth.js](file:///c:/laragon/www/Gastroflow/routes/auth.js#L50) para evitar cierres de sesión forzados mediante etiquetas `<img>` (mantener únicamente `POST /auth/logout`).
  - Añadir un `rateLimit` estricto a `POST /perfil/test-report` ([PerfilController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/PerfilController.js#L100)), ya que genera múltiples PDFs y envía correos de forma síncrona.

---

## 3. Arquitectura, Calidad de Código y Aspectos a Mejorar

Más allá de las vulnerabilidades de seguridad, el proyecto presenta patrones estructurales que dificultan el mantenimiento y aumentan el riesgo de regresiones a medida que crece.

### 3.1. Duplicación del Motor de Facturación ("God Services")

Actualmente existen **dos motores de facturación independientes** que replican la misma lógica de negocio con ligeras divergencias:
1. **Facturación Directa / POS:** [FacturaService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FacturaService.js) (337 líneas) + [FacturaRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/FacturaRepository.js) (365 líneas).
2. **Facturación de Mesas:** [FacturarPedidoService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Mesas/FacturarPedidoService.js) (641 líneas).

Ambos flujos calculan impuestos, redimen bonos de regalo (`BonoService`), procesan abonos parciales, descuentan inventario de recetas/insumos, registran ingresos en finanzas (`FinanzasService`), acumulan sellos de fidelización (`FidelizacionService`) y encolan facturación electrónica.
- **Problema:** Cualquier cambio en reglas fiscales, medios de pago mixtos o inventario debe programarse dos veces. De hecho, ya existen inconsistencias: `FacturaService` valida el stock *antes* de crear la factura y bloquea la venta si falta insumo, mientras que `FacturarPedidoService` descuenta el inventario *después* del `commit` en modo *best-effort*.
- **Recomendación:** Extraer un único caso de uso de dominio (`EmitirFacturaUseCase` o `FacturacionCoreService`) que reciba una estructura normalizada de líneas (previamente validadas contra el catálogo en BD) y pagos, y que sea invocado tanto por el cierre de mesa como por el POS directo.

### 3.2. Heurísticas de Dominio Acopladas ("Magic Numbers" de Cerámica)

En [AgregarItemService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Mesas/AgregarItemService.js#L28), [FacturaService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FacturaService.js#L84), [POSService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/POSService.js#L180) y [FacturarPedidoService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Mesas/FacturarPedidoService.js#L621) se utiliza una convención de sumar `1000000` al ID de un insumo (`producto_id >= 1000000`) y buscar la subcadena `'cerámica'` o `'ceramica'` en el nombre de la categoría para crear "productos espejo" al vuelo.
- **Problema:** Acopla la necesidad particular de un tipo de comercio (café de cerámica) en el núcleo de pedidos y facturación mediante números mágicos y comparación de textos. Si la tabla `productos` supera el ID `1.000.000` o si un restaurante nombra una categoría de otra forma, la lógica colisiona.
- **Recomendación:** Modelar la relación explícitamente en la base de datos (por ejemplo, una columna `insumo_id` opcional en `productos` o una bandera `es_vendible_pos` en `insumos` que sincronice su producto espejo al momento de crear/editar el insumo, no durante el cobro de una factura).

### 3.3. Efectos Secundarios Post-Venta Fuera de Transacción y sin Outbox

En [FacturaService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FacturaService.js#L182-L263) y [FacturarPedidoService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Mesas/FacturarPedidoService.js#L254-L420), una vez que se confirma la factura en base de datos (`conn.commit()`), las operaciones críticas posteriores —registro del ingreso en `FinanzasService`, descuento de inventario, redención de bonos y sellos de fidelización— se ejecutan fuera de la transacción envueltas en bloques `try / catch` que solo hacen `console.error(...)`.
- **Problema:** Si ocurre un corte de conexión o reinicio del contenedor inmediatamente después del `commit()`, la factura queda emitida pero el dinero no entra al módulo de finanzas, el bono no se descuenta o el inventario no se rebaja, generando descuadres de caja e inventario silenciosos.
- **Recomendación:**
  - Incluir los movimientos contables (`FinanzasService`), la redención del bono y los movimientos de kardex/inventario **dentro de la misma transacción SQL** de la factura.
  - Para integraciones externas o tareas asíncronas (facturación electrónica, envío de correos, webhooks), utilizar una tabla transaccional de eventos (`domain_outbox`) procesada por un worker con reintentos.

### 3.4. Almacenamiento en Memoria sin Límite (`CacheService`, `IpBanService`, `ConfirmacionStore`)

- **Ubicación:** [services/Shared/CacheService.js](file:///c:/laragon/www/Gastroflow/services/Shared/CacheService.js), [services/Shared/IpBanService.js](file:///c:/laragon/www/Gastroflow/services/Shared/IpBanService.js).
- **Problema:**
  1. `CacheService` utiliza un `new Map()` en memoria sin límite máximo de entradas (`maxSize`) ni política de desalojo (LRU), y solo limpia entradas expiradas cada 5 minutos. Ante un pico de peticiones con claves dinámicas (como `notfound_paths_${ip}` o `idemp:${key}`), el consumo de RAM del proceso Node.js puede crecer hasta provocar un fallo por `Out Of Memory (OOM)`.
  2. Si el despliegue en producción escala a 2 o más réplicas, las confirmaciones del asistente de IA (`ConfirmacionStore`), los bloqueos de IP y las cachés dejan de ser consistentes entre instancias.
- **Recomendación:** Imponer un límite máximo de claves (por ejemplo, `maxEntries = 10000`) con desalojo LRU en `CacheService`, o migrar a Redis cuando se requiera escalado horizontal.

### 3.5. Manejo de Errores Basado en Strings y Uso de `console.error`

- **Problema:**
  - Muchos servicios lanzan `new Error('Mensaje...')` genéricos y los controladores determinan el código HTTP inspeccionando subcadenas del mensaje (`error.message.includes('no encontrada')`, `error.message.includes('insuficiente')`), lo cual es frágil ante cualquier cambio de redacción.
  - A pesar de contar con un logger estructurado en [utils/logger.js](file:///c:/laragon/www/Gastroflow/utils/logger.js), gran parte de los servicios y controladores usan `console.error` y `console.log` directamente.
- **Recomendación:**
  - Estandarizar clases de error de dominio (`ValidationError` -> 400, `UnauthorizedError` -> 401, `ForbiddenError` -> 403, `NotFoundError` -> 404, `ConflictError` -> 409) que hereden de una clase base `AppError(message, statusCode, code)` y delegar su formateo al middleware central [errorHandler.js](file:///c:/laragon/www/Gastroflow/middleware/errorHandler.js).
  - Reemplazar `console.log`/`console.error` por `logger.info`/`logger.error` y elevar la regla `'no-console'` en [eslint.config.js](file:///c:/laragon/www/Gastroflow/eslint.config.js#L16) de `'warn'` a `'error'` en el backend.

### 3.6. Cadena de Scripts en el Arranque de Producción (`npm start`)

- **Ubicación:** [package.json](file:///c:/laragon/www/Gastroflow/package.json#L20).
- **Problema:** El comando `"start"` encadena 6 procesos independientes de Node.js antes de levantar `server.js`:
  `node scripts/run-migrations.js && node scripts/sincronizar-permisos.js && node scripts/normalizar-permisos-admins.js && node scripts/create-admin.js && node scripts/seed-doc-types.js && node scripts/seed-temas-parametros.js && node server.js`.
  Esto penaliza el tiempo de arranque en frío (cold start) en cada reinicio del contenedor y, si se inician dos contenedores en paralelo, puede causar condiciones de carrera en las migraciones.
- **Recomendación:** Unificar las tareas de inicialización idempotentes en un único paso de *release/pre-deploy* o un único proceso con bloqueo en base de datos (`GET_LOCK('gastroflow_migrations', 30)` en MySQL).

### 3.7. Higiene del Repositorio y Dependencias Heredadas

- **Archivos temporales en la raíz:** Existen 10 archivos de depuración en la raíz del proyecto (`_dbg.tmp.js`, `_flujo.tmp.js`, `_gf.tmp.js`, `_login.tmp.js`, `_mesas.tmp.js`, `_mod.tmp.js`, `_pg.tmp.js`, `_pos.tmp.js`, `_undef.config.mjs`, `_xss.tmp.js`). Deben eliminarse del árbol de trabajo y bloquearse mediante `.gitignore` (`_*.tmp.js`).
- **Monkey-patch de ExcelJS:** El proyecto utiliza `exceljs@^3.4.0` (versión antigua que requiere el parche de prototipos de 132 líneas en [utils/patchExcelJS.js](file:///c:/laragon/www/Gastroflow/utils/patchExcelJS.js)). Actualizar a `exceljs@^4.4.0` permite eliminar ese parche global en el arranque de la aplicación.

---

## 4. Plan de Acción Priorizado

### Fase 1 — Inmediata (24 - 48 horas)
1. **Excluir y rotar secretos (VULN-02):** Excluir `SECRETS/` y `.local-desktop/` en `package.json`, `.dockerignore` y `.gitignore`. Rotar la clave de Google Wallet y eliminar los archivos `_*.tmp.js` de la raíz.
2. **Aislar el middleware de idempotencia (VULN-01):** Mover `idempotencyMiddleware` detrás de la autenticación o incluir `tenant_id`, `user.id`, `req.method` y `req.path` en `cacheKey`, excluyendo `/auth/*`.
3. **Bloquear precios y cantidades manipulables (VULN-03):** En `FacturaService`, `POSService`, `AgregarItemService` y `AgregarServicioService`, obtener los precios exclusivamente desde la base de datos y rechazar cualquier `cantidad <= 0`.
4. **Restringir subidas de archivos (VULN-04) y validar color hex (VULN-05):** Aplicar validación de magic bytes en todas las rutas de `multer` (rechazando SVG y HTML) y validar `/^#[0-9a-fA-F]{6}$/` en `colorAcento.js`.

### Fase 2 — Corto Plazo (1 - 2 semanas)
1. **Unificar `keyGenerator` en Rate Limiters (VULN-06):** Aplicar `getClientIp(req)` en todos los limitadores de `routes/auth.js`, `routes/qr_api.js` y `routes/hub.js`, y hacer obligatorio `CF_ORIGIN_SECRET` en producción.
2. **Corregir permisos y sesiones QR (VULN-07, VULN-08, VULN-09):** Añadir `requirePermission('mesas.gestionar')` en `/crear-masivas`, exigir siempre `qr_session_id` activo en pedidos QR públicos, y eliminar `req.query.token` del middleware global `requireAuth`.
3. **Endurecer Electron (VULN-10):** Enlazar el servidor embebido a `127.0.0.1` en modo escritorio y habilitar el sandbox de Chromium.

### Fase 3 — Mediano Plazo (Refactorización Arquitectónica)
1. **Unificar el motor de facturación:** Consolidar `FacturaService` y `FacturarPedidoService` en un único servicio transaccional que incluya inventario, finanzas y bonos dentro de la misma unidad de trabajo (`COMMIT`/`ROLLBACK`).
2. **Eliminar el número mágico `1000000` de Cerámica:** Reemplazar la heurística por una relación explícita `insumo_id` en la tabla `productos`.
3. **Introducir jerarquía de errores (`AppError`) y límite LRU en `CacheService`:** Eliminar comparaciones de `error.message.includes(...)` en controladores y acotar el tamaño en memoria de `CacheService`.

