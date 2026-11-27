# Auditoría Exhaustiva de Calidad de Código, Rendimiento, Costos Ocultos y Modularización — Gastroflow

**Fecha de evaluación:** Noviembre 2026  
**Documento complementario a:** [AUDITORIA_SEGURIDAD_Y_CALIDAD.md](file:///c:/laragon/www/Gastroflow/docs/AUDITORIA_SEGURIDAD_Y_CALIDAD.md)  
**Propósito:** Identificar con precisión quirúrgica todas las malas prácticas de código, archivos monolíticos ("God Files"), consultas ineficientes, fugas de almacenamiento/memoria y patrones arquitectónicos que incrementarán los costos operativos (base de datos, nube, RAM, ancho de banda) a medida que aumenten los restaurantes y el volumen de ventas.

---

## 1. Bombas de Tiempo de Costo y Rendimiento (Gasto Innecesario a Futuro)

En una arquitectura SaaS multi-tenant, un patrón que parece rápido con 3 restaurantes y 500 facturas puede colapsar el servidor o multiplicar por 10 la factura de base de datos y almacenamiento cuando existan 50 restaurantes y 500,000 facturas. Estos son los puntos críticos detectados en el código:

### 1.1. Saturación del Pool de Conexiones MySQL (`connectionLimit: 10`) por Tormentas `Promise.all`

En [config/database.js](file:///c:/laragon/www/Gastroflow/config/database.js#L26), el pool de MySQL está configurado con `connectionLimit: 10`. Sin embargo, varios servicios lanzan decenas o cientos de consultas en paralelo mediante `Promise.all`, acaparando las 10 conexiones simultáneamente y dejando en espera las ventas en vivo de caja y pedidos QR:

1. **Reporte Consolidado de Superadmin ([ReporteConsolidadoService.js](file:///c:/laragon/www/Gastroflow/services/Admin/ReporteConsolidadoService.js#L312-L404)):**
   - En las líneas `312-356`, ejecuta `Promise.all` sobre todos los `activeTenants`, y dentro de cada tenant dispara **7 consultas en paralelo**.
   - En las líneas `381-404`, para calcular `ventasPorMes`, anida un `Promise.all` por cada mes del rango y dentro otro `Promise.all` por cada tenant con **2 consultas más**.
   - **Cálculo de impacto:** Con 50 restaurantes activos y un reporte anual (12 meses), una sola descarga dispara **$50 \times 7 + 12 \times 50 \times 2 = 1,550$ consultas SQL simultáneas** contra un pool de 10 conexiones.
   - **Solución:** Reemplazar los bucles en JavaScript por **2 consultas SQL agregadas** con `GROUP BY tenant_id` y `GROUP BY YEAR(fecha), MONTH(fecha)`.

2. **Dashboard del Restaurante ([StatsService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/StatsService.js#L58-L106)):**
   - Cada vez que expira el caché de 2 minutos (o tras cada venta registrada, porque el evento `ventaRegistrada` en la línea `16` borra el caché de inmediato), `_calcularDashboardStats` lanza **18 consultas en paralelo** + `getResumenBajoStock` (**19 consultas por petición**).
   - **Consultas duplicadas en la misma llamada:**
     - `getVentasMes(tenantId)` (línea 79) ya calcula `SUM(total)` y `COUNT(*)` del mes actual. Cuando el usuario abre el dashboard con el filtro por defecto (mes actual), `getTotalSales(tenantId, filters)` (línea 80) y `getTotalInvoices(tenantId, filters)` (línea 81) vuelven a ejecutar exactamente el mismo filtro en 2 consultas separadas.
     - `getTotalSalesAllTime` (línea 90) y `getTotalInvoicesAllTime` (línea 91) escanean toda la historia de `facturas` del tenant en **2 consultas distintas** en lugar de un solo `SELECT SUM(total), COUNT(*)`.
   - **Subconsulta global no acotada repetida 4 veces:** En las líneas `92-95`, se invoca 4 veces seguidas `StatsRepository.getTotalsByPaymentMethod` (para el filtro, histórico total, mes actual y hoy). En [SalesStatsRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/Stats/SalesStatsRepository.js#L114-L129), esa función incluye esta tabla derivada:
     ```sql
     LEFT JOIN (
         SELECT df.factura_id, SUM(df.subtotal) AS ext_sum
         FROM detalle_factura df
         JOIN servicios s ON s.id = df.servicio_id
         WHERE df.es_servicio = 1 AND s.es_externo = 1
         GROUP BY df.factura_id
     ) t_ext ON t_ext.factura_id = f.id
     ```
     La subconsulta `t_ext` **no filtra por `s.tenant_id = ?` ni por fecha**, obligando a MySQL a agrupar servicios externos de todos los tenants y de todo el historial 4 veces en paralelo.

3. **Módulo de Costeo y Alertas ([CosteoService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/CosteoService.js#L269-L365)):**
   - Tanto `getAlertas(tenantId)` (línea 269) como `getResumenFinanciero(tenantId)` (línea 329) obtienen todas las recetas con `RecetaRepository.findAll(tenantId)` y luego hacen:
     ```javascript
     await Promise.all(recetas.map(receta => this.getCosteoReceta(receta.id, tenantId, { config, totalCostosFijos })));
     ```
   - Dentro de `getCosteoReceta` (línea 214), vuelve a ejecutar `RecetaRepository.findById(recetaId, tenantId)` (consulta redundante porque ya tenía la receta de `findAll`) más `RecetaRepository.getIngredientes(recetaId)`.
   - **Cálculo de impacto:** Para un restaurante con 80 recetas, abrir la pantalla de Costeo (que llama a `/alertas` y `/resumen-financiero`) ejecuta **$80 \times 2 \times 2 = 320$ consultas SQL**.
   - **Solución:** Crear `RecetaRepository.getIngredientesPorRecetas(recetaIds)` con `WHERE ri.receta_id IN (?)` para traer todos los ingredientes del tenant en **1 sola consulta** y calcular el costeo en memoria sin volver a tocar la base de datos.

4. **Descuento de Inventario al Facturar ([InventarioService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/InventarioService.js#L351-L385)):**
   - Cuando se factura un plato, `_descontarRecetaProducto` ejecuta `Promise.all(ingredientes.map(ing => this.registrarSalida(...)))`.
   - Cada llamada a `registrarSalida` (líneas `146-184`) hace un `findById`, toma su propia conexión del pool (`await db.getConnection()`), abre transacción (`beginTransaction`), hace `INSERT INTO movimientos_inventario`, `UPDATE insumos`, `SELECT stock_actual` y `commit()`.
   - **Cálculo de impacto:** Una factura de 5 platos con 6 ingredientes cada uno ejecuta **30 transacciones independientes y 150 consultas SQL**, saturando el pool de 10 conexiones durante el cobro.
   - **Solución:** Consolidar primero un `Map<insumoId, cantidadTotal>` con todos los ingredientes de todos los platos, combos y modificadores de la factura, y ejecutar **1 sola transacción batch**.

5. **Dashboard de Superadmin ([TenantStatsService.js](file:///c:/laragon/www/Gastroflow/services/Admin/Tenant/TenantStatsService.js#L10-L278)):**
   - Ejecuta **19 consultas SQL en serie** (`await` tras `await`), incluyendo 3 escaneos completos sobre toda la tabla `facturas` (`COUNT(*)` en línea 45, `SUM(total)` en línea 47 y `GROUP BY forma_pago` en línea 51) que pueden obtenerse en una sola consulta.

---

### 1.2. Consultas "No Sargables" (Índices Desactivados = Mayor Costo de CPU e IOPS)

Una consulta no es *sargable* cuando aplica una función sobre una columna en el `WHERE`, impidiendo que MySQL use el índice B-Tree y forzando un escaneo completo (*Full Table Scan*):

| Archivo y Línea | Consulta Actual (No Usa Índice) | Corrección para Usar Índice |
| :--- | :--- | :--- |
| [FinanzasRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/FinanzasRepository.js#L14) (usado en líneas 70, 86, 105, 125) | `WHERE tenant_id = ? AND COALESCE(fecha_movimiento, DATE(CONVERT_TZ(created_at, ...))) BETWEEN ? AND ?` | Poblar `fecha_movimiento` en las filas antiguas mediante migración (`UPDATE caja_movimientos SET fecha_movimiento = ... WHERE fecha_movimiento IS NULL`), definir `NOT NULL` y consultar `WHERE tenant_id = ? AND fecha_movimiento BETWEEN ? AND ?` con índice `(tenant_id, fecha_movimiento)`. |
| [FacturaRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/FacturaRepository.js#L639) y [POSRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/POSRepository.js#L285) | `SELECT id FROM clientes WHERE tenant_id = ? AND LOWER(nombre) = LOWER(?) LIMIT 1` | Las colaciones `utf8mb4_unicode_ci` / `general_ci` en MySQL ya son insensibles a mayúsculas. Usar `WHERE tenant_id = ? AND nombre = ?` con índice en `(tenant_id, nombre)`. |
| [MesaRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/MesaRepository.js#L138) | `AND TIMESTAMPDIFF(HOUR, p.created_at, NOW()) > ?` | Reemplazar por `AND p.created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? HOUR)` para aprovechar el índice en `(tenant_id, estado, created_at)`. |
| [CajaRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/CajaRepository.js#L208-L244) | 4 consultas separadas sobre `FROM facturas WHERE caja_sesion_id = ?` en `getEstadisticasSesion` | Unificar en 1 sola consulta: `SELECT SUM(monto_efectivo), SUM(monto_transferencia), SUM(total), SUM(efectivo_recibido), SUM(GREATEST(efectivo_recibido - total, 0)) FROM facturas WHERE caja_sesion_id = ?`. |

---

### 1.3. Fuga de Almacenamiento en Cloudflare R2 (Archivos Huérfanos Perpetuos)

El servicio [R2StorageService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/R2StorageService.js#L64) cuenta con el método `deleteFile(url)`, pero solo se utiliza en `BrochureService` y al cambiar el logo de `FidelizacionService`. En el resto de la aplicación los archivos reemplazados o descartados **nunca se borran de R2**, acumulando almacenamiento facturable mes a mes:

1. **Imágenes de productos ([ProductosController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/ProductosController.js#L372-L384) y [ProductService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/ProductService.js#L135-L234)):**
   - El frontend sube la imagen a `POST /productos/upload-imagen` **antes** de que el usuario guarde el formulario del producto. Si el usuario cierra el modal o sube otra foto, el archivo queda huérfano en R2.
   - En `ProductService.update`, cuando cambia `imagen_url`, no se llama a `R2StorageService.deleteFile(existingProduct.imagen_url)`.
   - En `ProductService.delete`, tampoco se elimina la imagen de R2.
2. **Logos y fondos QR del restaurante ([PerfilController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/PerfilController.js#L50-L72) y [ConfiguracionService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/ConfiguracionService.js#L150-L152)):**
   - Cada vez que el restaurante actualiza su `logo` o `qr_fondo`, se sube un nuevo objeto a R2 sin borrar el `tenant.logo_url` o `config.qr_fondo_url` anterior.
3. **Comprobantes PDF de Bonos ([BonoService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/BonoService.js#L179-L210)):**
   - `regenerarComprobante` genera y sube un nuevo PDF a R2 y sobrescribe `imagen_url` en la base de datos sin borrar el PDF anterior (`bono.imagen_url`).
4. **Imágenes de pases de Google Wallet ([FidelizacionService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FidelizacionService.js#L590-L630)):**
   - `_imagenWallet` genera y sube a R2 una imagen PNG por cada cantidad de sellos (`sellos-0.png` a `sellos-N.png`) asociada a una `firma` de diseño. Cuando el restaurante modifica cualquier detalle del diseño (color, lema, premio, logo), la `firma` cambia y se suben nuevas imágenes a R2, dejando las de la firma anterior abandonadas en el bucket.

---

### 1.4. Doble Tráfico de Red: SSE Activo + Polling `setInterval` Simultáneo

El proyecto implementó Server-Sent Events (SSE) en [NotificationController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/NotificationController.js) para evitar el polling constante, pero las pantallas del frontend dejaron activos `setInterval` cada 30 segundos **incluso cuando la conexión SSE está conectada y funcionando**:

- [public/js/modulos/mesas/mesas_ui.js](file:///c:/laragon/www/Gastroflow/public/js/modulos/mesas/mesas_ui.js#L392-L394): Consulta `/api/mesas/listar` cada 30 s sin verificar si `GF.tiempoReal` está conectado.
- [public/js/modulos/cocina.js](file:///c:/laragon/www/Gastroflow/public/js/modulos/cocina.js#L637-L639): Consulta `/api/cocina/cola` cada 30 s aunque el SSE esté activo.
- [public/js/modulos/dashboard/dashboard_ui.js](file:///c:/laragon/www/Gastroflow/public/js/modulos/dashboard/dashboard_ui.js#L471): Refresca todo el dashboard (disparando las 19 consultas de `StatsService`) periódicamente.
- [public/js/modulos/menu-qr.js](file:///c:/laragon/www/Gastroflow/public/js/modulos/menu-qr.js#L512-L514): Cada comensal con el menú QR abierto en su teléfono ejecuta `fetchEstado()` (`/api/qr/estado`) cada 30 segundos de forma indefinida, incluso si nunca realizó un pedido (`pedido === null`).
- **Solución:**
  1. En `GF.tiempoReal`, exponer una propiedad ` GF.tiempoReal.conectado` (`es.readyState === EventSource.OPEN`) y ejecutar el `setInterval` de respaldo **únicamente cuando el SSE esté desconectado**.
  2. En `menu-qr.js`, activar el polling de `/api/qr/estado` solo después de que el cliente haya enviado al menos un pedido o si la mesa ya tenía ítems activos en la primera carga, y detenerlo tras 90 minutos de inactividad.

---

### 1.5. Crecimiento de Memoria RAM (Riesgo de OOM en Contenedores)

1. **`CacheService` sin cota superior ([services/Shared/CacheService.js](file:///c:/laragon/www/Gastroflow/services/Shared/CacheService.js)):**
   Usa un `Map` en memoria sin límite máximo de entradas (`maxSize`). Claves dinámicas por IP (`notfound_paths_${ip}`), por filtro JSON (`tenant_dashboard_stats_${tenantId}_${JSON.stringify(filters)}`) y por `Idempotency-Key` (`idemp:${key}`) pueden hacer crecer el `Map` entre limpiezas de 5 minutos hasta agotar el heap de Node.js.
2. **Cachés estáticas dispersas fuera de `CacheService`:**
   - `clasesAsegurables` e `imagenesEnCurso` en [FidelizacionService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FidelizacionService.js#L51-L52).
   - `cacheLogos` en [FidelizacionDisenos.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FidelizacionDisenos.js#L559) (almacena strings Base64 de PNGs de hasta 256x256 en memoria).
   - `ConfirmacionStore` en el asistente de IA.

---

## 2. Archivos Monolíticos ("God Files") y Plan de División Modular

Un archivo que supera las 350–400 líneas suele violar el **Principio de Responsabilidad Única (SRP)**: mezcla validación HTTP, reglas de negocio, consultas SQL y formateo de documentos (Excel/PDF/HTML).

### 2.1. Backend — Archivos que Deben Dividirse

| Archivo Actual | Líneas | Problema Principal | Cómo Dividirlo (Arquitectura Propuesta) |
| :--- | :---: | :--- | :--- |
| [services/Tenant/FidelizacionService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FidelizacionService.js) | **814** | Mezcla 5 dominios distintos: configuración del programa, renderizado gráfico SVG/PNG/PDF, inscripción pública QR, motor transaccional de sellos/canjes y sincronización con la API de Google Wallet. | Dividir en `services/Tenant/Fidelizacion/`:<br>1. `FidelizacionProgramaService.js` (configuración y reglas)<br>2. `FidelizacionInscripcionService.js` (alta en caja, QR público y PDF imprimible)<br>3. `FidelizacionSellosService.js` (`sellarPorFactura`, `_aplicarSello`, `canjear`)<br>4. `FidelizacionWalletService.js` (`_imagenWallet`, `_asegurarClaseWallet`, `sincronizarWallet`) |
| [app/Http/Controllers/Tenant/CosteoController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/CosteoController.js) | **696** | Un solo controlador con **28 métodos** que gestiona 5 recursos distintos (Vista Costeo, Insumos + Excel, Recetas, Costos Fijos y Temas/Parámetros) e invoca repositorios y `ExcelJS` directamente sin pasar por servicios. | Dividir en `app/Http/Controllers/Tenant/Costeo/`:<br>1. `CosteoController.js` (`index`, `getCosteoProducto`, `getCosteoReceta`, `getAlertas`, `getConfig`, `saveConfig`, `getResumenFinanciero`)<br>2. `InsumosController.js` (CRUD + delegar Excel a un `InsumoExcelService.js`)<br>3. `RecetasController.js` (CRUD de recetas)<br>4. `CostosFijosController.js` (CRUD de costos fijos)<br>5. `TemasParametrosController.js` (CRUD de temas y parámetros) |
| [repositories/Tenant/FacturaRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/FacturaRepository.js) | **671** | Mezcla la transacción compleja de creación de facturas (`createWithDetails`, 270 líneas con lógica de negocio de bonos, servicios externos, clientes y combos) con consultas de lectura, impresión e historial. | Dividir en `repositories/Tenant/Facturas/`:<br>1. `FacturaCommandRepository.js` (escritura transaccional pura)<br>2. `FacturaQueryRepository.js` (búsqueda, detalle para impresión, listado paginado) |
| [services/Tenant/Mesas/FacturarPedidoService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Mesas/FacturarPedidoService.js) + [services/Tenant/FacturaService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FacturaService.js) | **641 + 337** | Dos motores de facturación paralelos que duplican cálculo de tributos, redención de bonos, servicios externos, descuento de inventario, finanzas, sellos de fidelización y facturación electrónica. | Extraer en `services/Tenant/Facturacion/`:<br>1. `EmitirFacturaUseCase.js` (núcleo único transaccional de emisión de factura, compartido por POS y Mesas)<br>2. `FacturarMesaService.js` (lógica exclusiva de mesa: abonos previos, pago parcial por ítem, liberación de mesa)<br>3. `PostVentaEffectsService.js` (fidelización, facturación electrónica, SSE) |
| [services/Tenant/FidelizacionDisenos.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FidelizacionDisenos.js) | **619** | Combina utilidades matemáticas de color, trazado geométrico de iconos SVG (`figura`, `taza`, `regalo`), catálogo de 6 temas, composición de tarjetas y descarga/redimensionado de logos con `sharp`. | Dividir en `services/Tenant/Fidelizacion/Disenos/`:<br>1. `paletasYTemas.js` (definición de los 6 diseños y funciones de color)<br>2. `iconosSelloSvg.js` (figuras vectoriales de sellos)<br>3. `compositorTarjetaSvg.js` (`componer`, `aPng`, `cargarLogo`) |
| [services/Tenant/InventarioService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/InventarioService.js) | **532** | Mezcla entradas/salidas/ajustes de kardex con explosión de recetas/combos/toppings y cálculos de valorización financiera. | Dividir en `services/Tenant/Inventario/`:<br>1. `KardexService.js` (`registrarEntrada`, `registrarSalida`, `registrarAjuste`, `getMovimientos`)<br>2. `ExplosionRecetaService.js` (`checkStockParaProducto`, `descontarPorReceta`, `descontarPorCombosFactura`, `descontarPorModificadoresFactura`)<br>3. `ValorizacionInventarioService.js` (`getResumenValorizacion`, `getResumenBajoStock`) |
| [utils/permisosCatalogo.js](file:///c:/laragon/www/Gastroflow/utils/permisosCatalogo.js) | **511** | Contiene una estructura estática gigante de metadatos de todos los permisos mezclada con lógica de agrupación y filtrado. | Mover los datos declarativos a `config/permisosCatalogo.json` (o módulos por área) y dejar en `utils/permisosCatalogo.js` únicamente las funciones de consulta (<80 líneas). |
| [services/Admin/ReporteConsolidadoService.js](file:///c:/laragon/www/Gastroflow/services/Admin/ReporteConsolidadoService.js) y [services/Tenant/ReporteMensualService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/ReporteMensualService.js) | **456 + 378** | Ambos mezclan consultas de agregación de datos con cientos de líneas de definición visual de tablas y tarjetas de `pdfmake`. | Separar en:<br>1. `ReporteVentasDataService.js` (obtención eficiente de métricas en SQL)<br>2. `ReporteVentasPdfBuilder.js` (construcción pura del `docDefinition` de `pdfmake`) |

---

### 2.2. Frontend y Vistas — Archivos que Deben Dividirse

| Archivo Actual | Líneas | Problema Principal y Propuesta de División |
| :--- | :---: | :--- |
| [public/js/modulos/mesas/mesas_facturacion.js](file:///c:/laragon/www/Gastroflow/public/js/modulos/mesas/mesas_facturacion.js) | **932** | Concentra 4 flujos de cobro complejos con cientos de líneas de HTML embebido en strings para SweetAlert2. Dividir en:<br>• `mesas_pago_completo.js` (cobro total de la mesa)<br>• `mesas_pago_items.js` (facturación parcial seleccionando productos)<br>• `mesas_division_cuenta.js` (dividir cuenta en partes iguales/desiguales)<br>• `mesas_abonos.js` (registro y consulta de abonos parciales) |
| [public/js/modulos/inventario.js](file:///c:/laragon/www/Gastroflow/public/js/modulos/inventario.js) | **695** | Mezcla listado/filtros de insumos, kardex de movimientos, órdenes de compra y modales de entrada/salida/ajuste. Dividir en `inventario/insumos_tab.js`, `inventario/kardex_tab.js` y `inventario/ordenes_compra_tab.js`. |
| [public/js/modulos/combos-armables.js](file:///c:/laragon/www/Gastroflow/public/js/modulos/combos-armables.js) | **686** | Mezcla el CRUD administrativo de combos armables con el selector interactivo de pasos/grupos. Separar en `combos/admin_editor.js` y `combos/selector_venta.js`. |
| [public/js/modulos/pos/pos_core.js](file:///c:/laragon/www/Gastroflow/public/js/modulos/pos/pos_core.js) | **650** | Maneja estado del carrito, cálculo de promociones por cantidad, borradores, envío a cocina y búsqueda de clientes. Extraer `pos/pos_borradores.js` y `pos/pos_promociones.js`. |
| [public/js/modulos/cocina.js](file:///c:/laragon/www/Gastroflow/public/js/modulos/cocina.js) | **644** | Mezcla renderizado de tarjetas de comandas, cronómetros, filtros por estación, sonidos de alerta y acciones de cambio de estado. Extraer `cocina/cocina_card_renderer.js` y `cocina/cocina_audio_timers.js`. |
| [public/js/modulos/menu-qr.js](file:///c:/laragon/www/Gastroflow/public/js/modulos/menu-qr.js) | **639** | Mezcla el carrito del comensal, el configurador de modificadores/combos, el scrollspy de categorías y el polling de estado de la mesa (`MESA_ESTADO`). Separar `qr/qr_carrito.js`, `qr/qr_modal_producto.js` y `qr/qr_estado_mesa.js`. |
| [views/admin/landing/editor.ejs](file:///c:/laragon/www/Gastroflow/views/admin/landing/editor.ejs), [views/inventario/_modales.ejs](file:///c:/laragon/www/Gastroflow/views/inventario/_modales.ejs), [views/mesas/_modales.ejs](file:///c:/laragon/www/Gastroflow/views/mesas/_modales.ejs) | **672 / 543 / 531** | Archivos EJS con múltiples modales gigantes en un solo archivo. Extraer cada modal en su propio parcial (`views/mesas/modales/_modal_abrir.ejs`, `_modal_facturar.ejs`, `_modal_propina.ejs`, etc.). |

---

## 3. Malas Prácticas y Anti-Patrones en el Código

### 3.1. Código Muerto Peligroso sin Filtro `tenant_id` (`MesaRepository.js`)

En [repositories/Tenant/MesaRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/MesaRepository.js#L14-L121), **7 de los 8 métodos del archivo son código heredado de cuando el sistema no era multi-tenant y NO tienen `WHERE tenant_id = ?`**:
- `findAllWithOrdersCount()` (línea 14): `SELECT m.* ... FROM mesas m` (devuelve todas las mesas de todos los restaurantes).
- `findById(id)` (línea 31): `SELECT * FROM mesas WHERE id = ?`.
- `findByNumber(numero)` (línea 41): `SELECT * FROM mesas WHERE numero = ?`.
- `getAllNumbers()` (línea 50): `SELECT numero FROM mesas`.
- `create(mesaData)` (línea 62), `bulkCreate(mesas)` (línea 77), `updateEstado(id, estado)` (línea 118).

Actualmente solo se usa `findAbiertasHace(tenantId, horas)` (línea 130) desde `AlertasService`. Mantener esos 7 métodos sin `tenant_id` en un repositorio dentro de `repositories/Tenant/` es una trampa grave: cualquier desarrollador que los invoque provocará una fuga de datos entre restaurantes. **Deben eliminarse de inmediato.**

---

### 3.2. Operaciones Destructivas Fuera de Transacciones SQL

1. **Borrado y reinserción sin transacción en Cocina/POS ([POSRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/POSRepository.js#L428-L447)):**
   En `resincronizarItemsPedido`:
   ```javascript
   await db.query('DELETE FROM pedido_items WHERE pedido_id = ?', [pedidoId]);
   const total = await POSRepository._insertarItemsPedido(db, tenantId, pedidoId, itemsValidos);
   await db.query('UPDATE pedidos SET total = ? WHERE id = ?', [Math.round(total * 100) / 100, pedidoId]);
   ```
   Se ejecuta `DELETE FROM pedido_items` directamente sobre el pool `db` sin `beginTransaction()`. Si `_insertarItemsPedido` lanza un error en el segundo ítem (por ejemplo, un error de clave foránea o desconexión), el pedido de cocina pierde sus ítems originales y queda corrupto a mitad de camino.

2. **Llamada a otra conexión del pool en medio de una transacción abierta ([InventarioService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/InventarioService.js#L97-L134)):**
   En `registrarEntrada`, después de `await conn.beginTransaction()` y `UPDATE insumos` (sobre `conn`), la línea `130` llama a `await registrarGastoFinanzasSiAplica(...)`, la cual llama a `FinanzasService.registrarGastoInventario` usando el pool general `db.query` (otra conexión distinta) **antes** de `await conn.commit()`.
   - Si `conn.commit()` falla o se hace `rollback()`, el egreso en `caja_movimientos` ya quedó guardado y no se revierte.
   - Bajo carga alta (cuando las 10 conexiones del pool están ocupadas por `registrarEntrada`), `registrarEntrada` retiene `conn` esperando que el pool le dé una segunda conexión para `FinanzasService`, pudiendo causar un **deadlock de conexiones del pool**.

3. **Cierre de caja sin transacción ni bloqueo de fila ([CajaRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/CajaRepository.js#L56-L117)):**
   `cerrarSesion` ejecuta 6 consultas `SELECT` separadas y luego un `UPDATE caja_sesiones ... WHERE id = ? AND tenant_id = ?` sin transacción y sin verificar `AND estado = 'abierta'`, permitiendo que dos clics concurrentes o una factura emitida en ese milisegundo descuadren el `monto_final_teorico`.

---

### 3.3. Hardcoding de `usuario_id: 1` en Movimientos Financieros Multi-Tenant

En [services/Tenant/FinanzasService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FinanzasService.js#L71) y línea `95`:
```javascript
// Línea 71 (registrarIngresoVenta):
const finalUsuarioId = usuario_id || (sesion ? sesion.usuario_id : 1);

// Línea 95 (registrarGastoInventario):
return await FinanzasRepository.createMovimiento(tenantId, {
    sesion_id: sesion ? sesion.id : null,
    usuario_id: 1, // <-- HARDCODED
```
En una base de datos multi-tenant, el usuario con `id = 1` pertenece al primer tenant creado o al superadmin. Asignar `usuario_id: 1` por defecto a todas las compras de inventario de todos los restaurantes contamina la trazabilidad de auditoría y vincula registros de un `tenant_id` con un `usuario_id` de otro tenant. Debe pasarse siempre el `req.user.id` real desde el controlador (o permitir `NULL` cuando sea un proceso automático del sistema).

---

### 3.4. `require()` Dinámicos Inline para Ocultar Dependencias Circulares

En múltiples archivos se hacen `require(...)` dentro de funciones o métodos en lugar del encabezado del módulo:
- [app/Http/Controllers/Tenant/CosteoController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/CosteoController.js#L41): `const TemaRepository = require('../../../../repositories/Shared/TemaRepository');`
- [services/Tenant/InventarioService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/InventarioService.js#L48): `const FinanzasService = require('./FinanzasService');`
- [services/Tenant/InsumoService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/InsumoService.js#L185): `const InventarioService = require('./InventarioService');`
- [services/Tenant/BonoService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/BonoService.js#L92) (y líneas `114`, `196`, `217`): `require('./BonoComprobanteService')` y `require('./FinanzasService')`.
- [app/Http/Controllers/Tenant/PerfilController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/PerfilController.js#L54) y [ProductosController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/ProductosController.js#L377): `require('./R2StorageService')`.

Esto oculta el grafo de dependencias reales del proyecto y dificulta los tests unitarios. La solución limpia es que el caso de uso de nivel superior (o un bus de eventos interno en proceso) coordine a `InventarioService` y `FinanzasService`, en vez de que los servicios de dominio se importen mutuamente.

---

### 3.5. Violación de la Arquitectura en Capas (Controller -> Service -> Repository)

Aunque el proyecto define las carpetas `app/Http/Controllers/`, `services/` y `repositories/`, la frontera entre capas se rompe con frecuencia:
1. **Controladores que saltan la capa de Servicios:**
   - [CosteoController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/CosteoController.js) importa y llama directamente a `CostosFijosRepository`, `ProductoParametroRepository` y `TemaRepository`.
   - [DashboardController.js](file:///c:/laragon/www/Gastroflow/app/Http/Controllers/Tenant/DashboardController.js) importa y llama directamente a `StatsRepository` y `EventoRepository`.
2. **Servicios que ejecutan SQL crudo saltando la capa de Repositorios:**
   - [InventarioService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/InventarioService.js#L100-L127), [ProductService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/ProductService.js#L271), [PermisosMasivosService.js](file:///c:/laragon/www/Gastroflow/services/Admin/PermisosMasivosService.js#L47-L148), [PermisosUsuarioService.js](file:///c:/laragon/www/Gastroflow/services/Shared/PermisosUsuarioService.js#L64-L138) y [FidelizacionService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FidelizacionService.js#L788) importan `config/database` y ejecutan `db.query(...)` directamente.
3. **Repositorios con lógica de negocio pesada:**
   - [FacturaRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/FacturaRepository.js) y [POSRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/POSRepository.js) contienen reglas de negocio (cálculo de subtotales, armado de estructuras de carrito para el frontend, creación automática de clientes).

---

### 3.6. Malas Prácticas en el Frontend (`public/js/`)

1. **Recargas completas de página (`location.reload()`) tras operaciones AJAX:**
   En [public/js/modulos/inventario.js](file:///c:/laragon/www/Gastroflow/public/js/modulos/inventario.js#L438) y línea `462`, después de hacer una petición `fetch` exitosa para registrar un movimiento o cambiar estado, se ejecuta `setTimeout(() => location.reload(), 1000);`. Esto obliga al navegador a descargar de nuevo todo el HTML, CSS, JS y ejecutar todas las consultas iniciales de la vista en el servidor, duplicando el tráfico y empeorando la experiencia de usuario.
2. **Construcción de interfaces complejas concatenando strings HTML dentro de `Swal.fire`:**
   En [mesas_facturacion.js](file:///c:/laragon/www/Gastroflow/public/js/modulos/mesas/mesas_facturacion.js#L185-L243), se construyen tablas interactivas completas con estilos inline (`style="padding: 10px 8px; width: 35px..."`) concatenando strings y atando eventos jQuery sobre `Swal.getPopup()`. Usar elementos `<template>` nativos en el archivo `.ejs` (o parciales modales de Bootstrap) reduce el archivo JS a la mitad y separa la estructura visual de la lógica de cobro.
3. **Estado compartido en `window` sin encapsulación clara:**
   Los módulos de Mesas (`window.MesasModule`, `window.refreshMesas`, `window.scheduleRefreshMesas`) y Dashboard (`window.applyFilters`) exponen funciones en el objeto global `window` para comunicarse entre archivos. Es preferible usar un único namespace (`window.GF.modulos.mesas`) o módulos ES (`<script type="module">`).

---

## 4. Hoja de Ruta Recomendada para Refactorización de Código y Costos

### Prioridad 1 — Ahorro Inmediato de Base de Datos y Nube (1 Semana)
1. **Corregir la tormenta de consultas en `StatsService`, `ReporteConsolidadoService` y `CosteoService`:**
   - Añadir `WHERE s.tenant_id = ?` y filtro de fechas a la subconsulta `t_ext` de `SalesStatsRepository.getTotalsByPaymentMethod`.
   - Unificar `getTotalSales` + `getTotalInvoices` en una sola consulta y reutilizar `getVentasMes` en `StatsService`.
   - Crear `RecetaRepository.getIngredientesPorRecetas(recetaIds)` para bajar las ~320 consultas de Costeo a **4 consultas**.
   - Reemplazar el doble `Promise.all` de `ReporteConsolidadoService` por consultas agrupadas (`GROUP BY tenant_id, YEAR(fecha), MONTH(fecha)`).
2. **Hacer *sargable* `FinanzasRepository`:**
   - Crear una migración que rellene `fecha_movimiento` donde sea `NULL`, añadir índice `(tenant_id, fecha_movimiento)` y eliminar `COALESCE(fecha_movimiento, ...)` del `WHERE`.
3. **Detener la fuga de archivos en Cloudflare R2:**
   - Llamar a `R2StorageService.deleteFile(urlAnterior)` al actualizar/eliminar productos (`ProductService`), logos/fondos (`PerfilController`, `ConfiguracionService`), comprobantes de bonos (`BonoService`) e imágenes de Wallet (`FidelizacionService`).
4. **Desactivar el polling `setInterval` cuando el SSE esté conectado:**
   - En `mesas_ui.js`, `cocina.js` y `dashboard_ui.js`, saltar el `setInterval` de 30 s si el `EventSource` de `GF.tiempoReal` está en `readyState === 1` (`OPEN`).

### Prioridad 2 — Integridad de Datos y Limpieza (1 - 2 Semanas)
1. **Eliminar los 7 métodos sin `tenant_id` de `MesaRepository.js`.**
2. **Envolver `POSRepository.resincronizarItemsPedido` y `CajaRepository.cerrarSesion` en transacciones SQL reales.**
3. **Sacar `FinanzasService.registrarGastoInventario` de adentro de la transacción de `InventarioService.registrarEntrada`** (o pasarle la misma conexión `conn`), y eliminar el fallback `usuario_id: 1` en `FinanzasService`.
4. **Agrupar los descuentos de inventario de una factura en un solo lote transaccional** en lugar de abrir una conexión y transacción por cada ingrediente de cada plato.

### Prioridad 3 — División Modular de "God Files" (2 - 4 Semanas)
1. Dividir `CosteoController.js` (696 líneas) en 5 controladores por recurso y mover la lógica de `ExcelJS` a `InsumoExcelService.js`.
2. Dividir `FidelizacionService.js` (814 líneas) en los 4 servicios de dominio propuestos en la Sección 2.1.
3. Unificar `FacturaService.js` y `FacturarPedidoService.js` en un único motor de emisión de facturas (`EmitirFacturaUseCase`).
4. Dividir `mesas_facturacion.js` (932 líneas) en 4 módulos pequeños y migrar sus plantillas HTML embebidas a `<template>` en EJS.


---

# Parte II — Verificación Post-Remediación y Sondeo Profundo (Segunda Pasada)

Tras revisar los ~30 commits recientes aplicados en el repositorio (`5c3fd07`..`76f2d96`), se validó qué hallazgos quedaron resueltos correctamente, qué regresiones o casos borde se introdujeron durante la refactorización y qué vulnerabilidades o bombas de tiempo adicionales existen en los módulos que no habían sido intervenidos.

---

## 5. Evaluación de los Cambios Recientes: Regresiones y Brechas Pendientes

### 5.1. [CRÍTICO] Riesgo de Deadlock Total del Pool MySQL en `PostVentaService.registrarEfectosEnTransaccion`

En la refactorización reciente se movió `PostVentaService.registrarEfectosEnTransaccion(connection, ...)` **dentro** de la transacción abierta de la venta, tanto en [FacturaRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/FacturaRepository.js#L244-L253) como en [FacturarPedidoService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Mesas/FacturarPedidoService.js#L241-L250). Mientras esa función se ejecuta, `connection` mantiene abierta la transacción y retiene bloqueos de fila (`FOR UPDATE` sobre `tenants` y `LOCK IN SHARE MODE` sobre `caja_sesiones`).

Sin embargo, varias funciones llamadas dentro de `registrarEfectosEnTransaccion` **no propagan `connection` y ejecutan consultas sobre `db.query` (pidiendo una segunda conexión al pool global de 10 conexiones)**:

1. **Detección de cerámica ([PostVentaService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Facturacion/PostVentaService.js#L32-L40)):**
   `detectarCeramica` llama a `InsumoRepository.findByIds` y `ProductRepository.findByIds` sin pasar `connection`.
2. **Ingreso en Finanzas ([FinanzasService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FinanzasService.js#L80-L83)):**
   `registrarIngresoVenta` recibe `conn`, pero antes de insertar llama a `CajaRepository.getSesionAbierta(tenantId)` y `FinanzasRepository.getUsuarioPorDefecto(tenantId)` usando `db.query` sin `conn` (además de ser consultas redundantes, porque `NucleoFacturaRepository.obtenerNumeroYTurno` ya obtuvo `cajaSesionId` y `cajaSesionUsuarioId` al inicio de la transacción).
3. **Explosión de recetas y combos ([InventarioService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/InventarioService.js#L476-L495) y línea `217`):**
   `descontarProductosLote` recibe `conn`, pero consulta `ComboRepository.getComponentes`, `RecetaRepository.findByProductoId`, `RecetaRepository.getIngredientes` e `InsumoRepository.findByIds` usando el pool global. Luego, `registrarSalidasLote` (línea `217`) vuelve a llamar a `InsumoRepository.findByIds(tenantId, ids)` sin pasar `externa`.

- **Por qué provoca un bloqueo permanente (Deadlock de Pool):**
  El pool tiene `connectionLimit: 10` ([config/database.js](file:///c:/laragon/www/Gastroflow/config/database.js#L26)). Si 10 ventas concurrentes entran a `createWithDetails` o `FacturarPedidoService`, las 10 conexiones del pool quedan tomadas por transacciones abiertas. Cuando cada una llega a `registrarEfectosEnTransaccion`, hace `await db.query(...)` esperando que se libere una conexión n.º 11 para ejecutar `detectarCeramica` o `getSesionAbierta`. Ninguna de las 10 transacciones puede avanzar a `commit()` ni liberar su conexión porque todas esperan en la cola del pool, congelando el servidor Node.js indefinidamente.
- **Solución:**
  1. Pasar `connection` a **todas** las lecturas dentro de `detectarCeramica`, `descontarProductosLote`, `registrarSalidasLote` y `FinanzasService.registrarIngresoVenta`.
  2. Pasar `cajaSesionId` y `cajaSesionUsuarioId` (ya leídos por `NucleoFacturaRepository.obtenerNumeroYTurno`) directamente a `PostVentaService.registrarEfectosEnTransaccion` y `FinanzasService.registrarIngresoVenta` para eliminar las consultas duplicadas a `caja_sesiones`.

---

### 5.2. [ALTO] Bypass de Validación de `total` y `precio_original` cuando `puedeAplicarDescuento === true`

En [PrecioCatalogoService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/PrecioCatalogoService.js#L31-L34):
```javascript
static async exigirSinDescuentoNoAutorizado(tenantId, lineas, total, { puedeAplicarDescuento = false } = {}) {
    if (puedeAplicarDescuento) {
        return;
    }
```
1. **Consecuencia para usuarios con permiso `ventas.aplicar_descuento` (administradores y cajeros autorizados):**
   Cuando `puedeAplicarDescuento` es `true`, la función retorna en la línea `32` sin ejecutar nada. Como resultado:
   - Nunca se asigna `p.precio_original = precioCatalogo` (línea `95`), por lo que en [FacturaRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/FacturaRepository.js#L173) `p.precio_original ?? p.precio` guarda el precio ya descontado como si fuera el precio original, perdiendo la trazabilidad del descuento otorgado.
   - En [FacturaService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FacturaService.js#L149-L198) **no se valida que `total` coincida con la suma de `p.subtotal`** ni que `p.subtotal === round(p.cantidad * p.precio)`. Una petición alterada o un bug en el frontend puede enviar una línea con `subtotal: 50000` y `total: 100`, guardando una factura descuadrada entre cabecera (`facturas.total`) y detalle (`detalle_factura.subtotal`).
2. **Consecuencia para usuarios sin permiso de descuento:**
   Incluso cuando `puedeAplicarDescuento` es `false`, `PrecioCatalogoService` solo verifica `Number(p.subtotal) + TOLERANCIA < minimoLinea` y `Number(total) + TOLERANCIA < totalMinimo`, pero no verifica coherencia hacia arriba ni igualdad entre `total` y `SUM(p.subtotal)`.
- **Solución:**
  1. Cargar siempre los precios de catálogo en `PrecioCatalogoService` para poblar `p.precio_original` sin importar si el usuario tiene permiso de descuento.
  2. Exigir siempre que cada línea cumpla `Math.abs(p.subtotal - round2(p.cantidad * p.precio)) <= 0.01` y que la cabecera cumpla `Math.abs(total - round2(sumSubtotales)) <= 0.01`.

---

### 5.3. [MEDIO] Pérdida del `usuarioId` Real al Facturar Mesas y Detalles en `middleware/idempotency.js`

1. **`usuarioId: null` en `FacturarPedidoService.js`:**
   En [FacturarPedidoService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Mesas/FacturarPedidoService.js#L248), aunque `execute` recibe el `usuarioId` del cajero autenticado en la línea `23`, al invocar `PostVentaService.registrarEfectosEnTransaccion` le pasa explícitamente `usuarioId: null`. Esto impide registrar el usuario real en el movimiento de finanzas y fuerza una consulta adicional si no hay sesión de caja. Debe pasarse `usuarioId`.
2. **Bloqueo de 30 s en respuestas no JSON y tamaño de clave en [middleware/idempotency.js](file:///c:/laragon/www/Gastroflow/middleware/idempotency.js#L23-L130):**
   - No se limita la longitud de `req.headers['idempotency-key']` (conviene rechazar claves mayores a 128 caracteres).
   - El candado `processingKey` solo se libera si el controlador llama a `res.json` o `res.send`. Si la ruta responde con `res.redirect()`, `res.end()` o el cliente corta la conexión antes de terminar, `processingKey` queda bloqueado 30 segundos. Además, si una vista responde HTML mediante `res.render()` (que internamente invoca `res.send(html)` con código 200), el middleware guarda el HTML en caché y en el reintento lo devuelve serializado como JSON (`res.json(cachedResponse.body)`).
   - **Solución:** Suscribirse a `res.on('close', ...)` para limpiar `processingKey` si la respuesta no llegó a cachearse, y cachear en `res.send` únicamente cuando `res.getHeader('content-type')` sea `application/json`.

---

## 6. Nuevos Hallazgos del Sondeo Profundo (Módulos No Intervenidos)

### 6.1. [CRÍTICO] Borrado Accidental del Producto y Corrupción en Pago por Ítem (`PagarItemIndividualService.js`)

En [PagarItemIndividualService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Mesas/PagarItemIndividualService.js#L15-L149) existen dos fallos graves de concurrencia y estado:

1. **Auto-fusión y `DELETE` del propio ítem cuando ya estaba pagado (`pagado = 1`):**
   - La consulta inicial (líneas `15-21`) selecciona el ítem por `WHERE pi.id = ? AND p.tenant_id = ?`, **sin verificar `AND pi.pagado = 0` ni `p.estado = 'abierto'`**.
   - Inmediatamente después (líneas `34-40`), busca si ya existe una fila pagada del mismo producto y método de pago para fusionarla:
     ```sql
     SELECT id, cantidad, subtotal
     FROM pedido_items
     WHERE pedido_id = ? AND producto_id = ? AND pagado = 1 AND forma_pago = ?
       AND precio_unitario = ? AND modificadores_hash <=> ? LIMIT 1
     ```
     *(Nota: falta `AND id <> ?`)*.
   - **Qué ocurre si el mesero/cajero hace doble clic en "Pagar ítem" o se reintenta pagar un ítem que ya tiene `pagado = 1`:**
     La consulta `existingPaidRows` **encuentra al mismo ítem (`existingPaid.id === itemId`)**. Al entrar en el bloque de fusión completa (líneas `67-81`), ejecuta `UPDATE pedido_items SET cantidad = ... WHERE id = existingPaid.id` y acto seguido ejecuta **`DELETE FROM pedido_items WHERE id = itemId`**, **eliminando por completo el producto pagado del pedido** mientras registra un segundo cobro en `pedido_item_pagos`.
2. **Ausencia total de transacción SQL (`beginTransaction`) y bloqueo (`FOR UPDATE`):**
   Partir un ítem pagado parcialmente ejecuta hasta **5 escrituras SQL independientes** (`UPDATE pedido_items`, `INSERT INTO pedido_items`, `INSERT INTO pedido_item_modificadores`, `guardarSeleccionesPedidoItem`, `PedidoItemPagoRepository.create`) directamente sobre `db.query`. Si cualquiera falla a mitad de camino, el pedido pierde unidades o se queda sin sus adiciones/combos.
- **Solución:**
  Envolver `PagarItemIndividualService.execute` (y el lote de `PagarMultiplesItemsService.execute`) en una transacción con `SELECT ... FOR UPDATE`, rechazar de inmediato si `item.pagado === 1` o el pedido está cerrado/cancelado, y añadir `AND id <> ?` en la búsqueda de `existingPaidRows`.

---

### 6.2. [CRÍTICO] Reconciliación de Pagos Wompi Inoperante (`wompi_transaction_id` Nunca se Guarda) y Condición de Carrera en Suscripciones

En [SuscripcionService.js](file:///c:/laragon/www/Gastroflow/services/Admin/SuscripcionService.js#L171-L263):

1. **`reconciliarPendientes()` nunca encuentra filas porque `_intentarCobro` descarta el `id` de la transacción de Wompi:**
   - En `_intentarCobro` (líneas `182-186`), se inserta la fila en `suscripcion_pagos` con `estado = 'pendiente'` y sin `wompi_transaction_id` (`NULL`).
   - En la línea `191`, se llama a `WompiService.cobrar(...)`, el cual retorna `{ id: data?.data?.id, status: data?.data?.status }` ([WompiService.js](file:///c:/laragon/www/Gastroflow/services/Shared/WompiService.js#L128)).
   - Sin embargo, `_intentarCobro` solo desestructura `const { status } = await WompiService.cobrar(...)` y **jamás guarda `id` en `suscripcion_pagos.wompi_transaction_id`** cuando el estado inicial es `'PENDING'`.
   - Luego, `reconciliarPendientes()` (líneas `219-227`) busca:
     ```sql
     SELECT id, wompi_transaction_id, wompi_reference
     FROM suscripcion_pagos
     WHERE estado = 'pendiente'
       AND wompi_transaction_id IS NOT NULL
       AND created_at <= DATE_SUB(NOW(), INTERVAL ? MINUTE)
     ```
     Como `wompi_transaction_id` siempre es `NULL` mientras el pago está `'pendiente'`, **`reconciliarPendientes()` devuelve siempre 0 filas**. Si un webhook de Wompi se pierde por un corte de red, el cobro queda en `'pendiente'` para siempre sin reconciliarse.
2. **Condición de carrera en `finalizarPago` y doble cobro en `cobrarAhora`:**
   - `finalizarPago` (líneas `254-271`) lee `SELECT * FROM suscripcion_pagos` sin bloqueo y luego hace `UPDATE`. Si Wompi responde `APPROVED` de forma síncrona y al mismo tiempo entrega el webhook `transaction.updated`, ambas ejecuciones leen `estado === 'pendiente'`, **suman dos meses a `proximo_cobro`** y envían dos correos de recibo.
   - `cobrarAhora` (línea `154`) no verifica si el tenant ya tiene un pago en `estado = 'pendiente'` en curso antes de disparar otro `POST /transactions` a Wompi.
- **Solución:**
  1. En `_intentarCobro`, desestructurar `const { id: transactionId, status } = await WompiService.cobrar(...)` y guardar `wompi_transaction_id = transactionId` inmediatamente en `suscripcion_pagos`.
  2. En `finalizarPago`, hacer una transición atómica:
     `UPDATE suscripcion_pagos SET estado = ?, ... WHERE wompi_reference = ? AND estado = 'pendiente'` y continuar **solo si `result.affectedRows === 1`**.

---

### 6.3. [ALTO] Duplicación de Stock y Egresos de Caja al Recibir Órdenes de Compra (`OrdenCompraService.js`)

En [OrdenCompraService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/OrdenCompraService.js#L71-L120):

1. **Lectura sin bloqueo antes de modificar inventario y finanzas:**
   - `recibir(id, tenantId, itemsRecibidos)` lee la orden con `OrdenCompraRepository.findById(id, tenantId)` fuera de cualquier transacción (línea `72`) y verifica `if (orden.estado !== 'pendiente')`.
   - A continuación (líneas `100-111`), recorre cada ítem ejecutando `await InventarioService.registrarEntrada(...)`, donde **cada línea abre y confirma su propia transacción independiente**, sumando stock en `insumos` y registrando un egreso en `caja_movimientos`.
   - Recién al terminar el bucle (línea `113`), llama a `OrdenCompraRepository.marcarRecibida`, que abre otra transacción con `FOR UPDATE` para cambiar el estado a `'recibida'`.
2. **Impacto:**
   - **Doble clic / Peticiones concurrentes:** Dos peticiones simultáneas a `POST /ordenes-compra/:id/recibir` pasan la validación de la línea `76` al mismo tiempo. Ambas ejecutan `registrarEntrada` para todos los insumos (duplicando el stock y duplicando los egresos de dinero en caja), y solo al final la segunda petición falla en `marcarRecibida`, cuando el daño en inventario y finanzas ya está confirmado (`commit`).
   - **Fallo parcial a mitad del bucle:** Si una orden tiene 8 líneas y la línea 5 falla, las líneas 1 a 4 ya quedaron ingresadas y cobradas en caja, pero la orden sigue en estado `'pendiente'`. Cuando el usuario reintenta recibir la orden, las líneas 1 a 4 se ingresan y cobran por segunda vez.
- **Solución:**
  Abrir **una única transacción** en `OrdenCompraService.recibir`, bloquear primero la orden con `SELECT ... FROM ordenes_compra WHERE id = ? AND tenant_id = ? FOR UPDATE`, verificar `estado === 'pendiente'`, pasar la misma conexión `conn` a `InventarioService.registrarEntrada` para cada ítem y actualizar `ordenes_compra` a `'recibida'` dentro de esa misma transacción antes del `commit()`.

---

### 6.4. [ALTO] Descuadre Fiscal ante la DIAN (Factus) en Facturas con Descuento y Fallos en `FacturaElectronicaRepository`

En [FacturacionElectronicaService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FacturacionElectronicaService.js#L36-L125) y [FacturaElectronicaRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/FacturaElectronicaRepository.js#L101-L147):

1. **Descuentos por ítem omitidos en el payload enviado a Factus (`discount_rate: 0`):**
   - Cuando se factura una mesa con descuento ([FacturarPedidoService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Mesas/FacturarPedidoService.js#L181-L216)), `detalle_factura` guarda el `precio_unitario` de lista (sin descuento), el `descuento_porcentaje` aplicado y el `subtotal` ya descontado.
   - Sin embargo, `FacturaElectronicaRepository.getFacturaCompletaParaEmision` (línea `119`) ni siquiera selecciona `d.descuento_porcentaje`, y `FacturacionElectronicaService.mapearPayload` (líneas `47-48`) envía a Factus `price: precioUnitario` con `discount_rate: 0`.
   - **Impacto fiscal:** Cualquier factura de mesa con descuento se reporta ante la DIAN por el valor bruto completo sin descuento, declarando ingresos e impuestos superiores a los realmente cobrados.
2. **Reintento manual (`reintentar`) no reinicia `intentos` ni filtra `estado`:**
   - En [FacturaElectronicaRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/FacturaElectronicaRepository.js#L139-L147):
     ```sql
     UPDATE facturas_electronicas
     SET estado = 'pendiente', proximo_intento = NULL
     WHERE factura_id = ? AND tenant_id = ?
     ```
   - No filtra `AND estado <> 'emitida'`, por lo que llamar a `reintentar` sobre una factura ya emitida vuelve a ponerla en cola para enviarla otra vez a Factus.
   - Tampoco reinicia `intentos = 0`. Como `registrarFallo` marca `estado = 'error'` definitivo cuando `intentos >= 5`, una fila que llegó a 5 intentos y se reintenta manualmente pasa a `intentos = 6` al primer fallo de red y queda bloqueada en `'error'` sin aplicar los reintentos con backoff.
3. **`INNER JOIN clientes` impide emitir facturas sin `cliente_id`:**
   - En la línea `109`, `getFacturaCompletaParaEmision` usa `JOIN clientes c ON f.cliente_id = c.id AND c.tenant_id = f.tenant_id`. Si una factura tiene `cliente_id = NULL`, la consulta retorna vacío y lanza `'Factura interna no encontrada'`, anulando el fallback a `DOCUMENTO_CONSUMIDOR_FINAL` (`222222222222`) previsto en `mapearPayload` (línea `71`). Debe cambiarse a `LEFT JOIN clientes c`.

---

### 6.5. [ALTO] Cierre Mensual Automático Ejecutado 5 Horas Antes de Medianoche en Colombia + Tormenta de Consultas

En [config/bootstrap.js](file:///c:/laragon/www/Gastroflow/config/bootstrap.js#L12-L19) y [ReporteMensualService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/ReporteMensualService.js#L43-L71):

1. **Desfase de zona horaria en el cron de fin de mes:**
   ```javascript
   cron.schedule('50 23 * * *', async () => {
       const tomorrow = new Date();
       tomorrow.setDate(tomorrow.getDate() + 1);
       if (tomorrow.getDate() === 1) {
           await ReporteMensualService.procesarCierreMensual({ finDeMes: true });
       }
   });
   ```
   En producción el servidor corre en **UTC**. Las `23:50 UTC` del último día del mes son las **18:50 (6:50 p. m.) hora Colombia**, justo antes del turno fuerte de cena/noche (7:00 p. m. a 11:59 p. m.). Todas las ventas registradas entre las 6:50 p. m. y las 11:59 p. m. del último día del mes quedan fuera del reporte mensual enviado por correo.
   - **Solución:** Pasar `{ timezone: 'America/Bogota' }` a `cron.schedule('50 23 * * *', ..., { timezone: 'America/Bogota' })` y usar `hoyColombia()` en lugar de `new Date()` tanto en el cron como en `ReporteMensualService.calcularRangoFechas`.
2. **Tormenta de consultas y generación simultánea de PDFs en `procesarCierreMensual`:**
   En [ReporteMensualService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/ReporteMensualService.js#L361-L372), `Promise.all(tenantsActivos.map(...))` ejecuta para todos los restaurantes al mismo tiempo `obtenerEstadisticas` (~15 consultas SQL en paralelo por tenant incluyendo `FinanzasService.getDashboardData`) + `PdfMaker.renderPdf`. Con 20 tenants activos, dispara **300 consultas SQL simultáneas** y 20 renderizados de PDF en memoria. Debe procesarse con concurrencia controlada (por ejemplo, de 2 en 2 tenants).

---

### 6.6. [MEDIO] Fuga de Ítems Pagados y Falta de Filtro `tenant_id` al Separar Cuentas (`MoverItemsService.js`)

En [MoverItemsService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Mesas/MoverItemsService.js#L34-L55):
1. **Búsqueda del pedido destino sin `tenant_id` ni `FOR UPDATE` (línea `35`):**
   `SELECT * FROM pedidos WHERE mesa_id = ? AND estado NOT IN ('cerrado','cancelado') LIMIT 1` debe incluir `AND tenant_id = ? FOR UPDATE` para evitar condiciones de carrera si otro mesero está abriendo o cerrando la mesa destino simultáneamente.
2. **Movimiento de ítems sin validar estado del pedido origen ni sincronizar el `total`:**
   - No se valida que `pedidoOrigen.estado` sea `'abierto'` (podría mover ítems de un pedido ya `'cerrado'`).
   - Al mover los ítems con `UPDATE pedido_items SET pedido_id = ? WHERE id IN (?) AND pedido_id = ?`, **no se recalcula `pedidos.total`** ni en `pedidoOrigenId` ni en `pedidoDestinoId`.

---

## 7. Resumen Priorizado de esta Segunda Pasada

| Prioridad | Hallazgo | Archivo Principal | Acción Correctiva |
| :---: | :--- | :--- | :--- |
| **P0 (Urgente)** | Deadlock del pool MySQL por consultas fuera de `connection` dentro de la transacción de venta | [PostVentaService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Facturacion/PostVentaService.js), [InventarioService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/InventarioService.js), [FinanzasService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FinanzasService.js) | Propagar `connection` a todas las lecturas internas y reutilizar `cajaSesionId` ya leído por `NucleoFacturaRepository`. |
| **P0 (Urgente)** | Auto-fusión y `DELETE` del ítem cuando ya está `pagado = 1` + falta de transacción en pago por ítem | [PagarItemIndividualService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Mesas/PagarItemIndividualService.js) | Envolver en transacción con `FOR UPDATE`, exigir `pi.pagado = 0` y añadir `AND id <> ?` en `existingPaidRows`. |
| **P0 (Urgente)** | `wompi_transaction_id` nunca se guarda en `_intentarCobro` (reconciliación muerta) + carrera en `finalizarPago` | [SuscripcionService.js](file:///c:/laragon/www/Gastroflow/services/Admin/SuscripcionService.js) | Guardar `id` de `WompiService.cobrar` en `suscripcion_pagos` y usar `UPDATE ... WHERE estado = 'pendiente'` atómico. |
| **P1 (Alta)** | Doble ingreso de stock y doble egreso en caja al recibir órdenes de compra | [OrdenCompraService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/OrdenCompraService.js) | Ejecutar bloqueo `FOR UPDATE` de la orden y todas las entradas de inventario en una sola transacción. |
| **P1 (Alta)** | Bypass de validación de `total` y `precio_original` cuando `puedeAplicarDescuento === true` | [PrecioCatalogoService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/PrecioCatalogoService.js), [FacturaService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FacturaService.js) | Poblar siempre `precio_original` y validar siempre que `total === round2(SUM(subtotal))`. |
| **P1 (Alta)** | Descuentos omitidos en Factus (`discount_rate: 0`), `INNER JOIN clientes` y `reintentar` sin resetear `intentos` | [FacturacionElectronicaService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/FacturacionElectronicaService.js), [FacturaElectronicaRepository.js](file:///c:/laragon/www/Gastroflow/repositories/Tenant/FacturaElectronicaRepository.js) | Mapear `descuento_porcentaje` a `discount_rate`, usar `LEFT JOIN clientes` y reiniciar `intentos = 0` solo si `estado <> 'emitida'`. |
| **P2 (Media)** | Cron de cierre mensual corre a las 6:50 p. m. Colombia (23:50 UTC) y lanza `Promise.all` masivo | [config/bootstrap.js](file:///c:/laragon/www/Gastroflow/config/bootstrap.js), [ReporteMensualService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/ReporteMensualService.js) | Configurar `{ timezone: 'America/Bogota' }`, usar `hoyColombia()` y limitar la concurrencia por lotes. |
| **P2 (Media)** | `usuarioId: null` al facturar mesa + candado de 30 s en respuestas no JSON de idempotencia | [FacturarPedidoService.js](file:///c:/laragon/www/Gastroflow/services/Tenant/Mesas/FacturarPedidoService.js), [middleware/idempotency.js](file:///c:/laragon/www/Gastroflow/middleware/idempotency.js) | Pasar `usuarioId` real a `PostVentaService` y limpiar `processingKey` en `res.on('close')`. |
