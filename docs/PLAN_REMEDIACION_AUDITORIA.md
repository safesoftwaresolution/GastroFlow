# Plan de remediación — Auditoría de Seguridad y Calidad

Base: `docs/AUDITORIA_SEGURIDAD_Y_CALIDAD.md`. Cada hallazgo fue contrastado con el código (2026-11-14).
Convención: una rama `fix/<tema>` por bloque, TDD cuando haya test ejecutable, commit convencional por bloque.

## 1. Resultado de la verificación

| ID | Veredicto | Notas contra el código |
| :-- | :-- | :-- |
| VULN-01 | Confirmada | `app.js:50-51` monta idempotencia global antes de auth; clave `idemp:${key}` sin tenant/usuario/método/ruta (`idempotency.js:21`); cachea también `res.send`. Explotarla exige conocer/colisionar la clave, por eso en la práctica es **Alta**, pero el arreglo es barato. |
| VULN-02 | Confirmada (parcial) | `SECRETS/gastroflow-wallet-….json` existe; **nunca fue commiteado** (`git log --all` vacío). `build.files` no lo excluye y `.dockerignore` tampoco → viaja en el instalador y la imagen. `.local-desktop` ya está excluido del build y no existe en este equipo. Es la **prioridad 1 real**. |
| VULN-03 | Confirmada | `FacturaService.create` usa `p.precio`/`total` del body; `AgregarServicioService` toma `precio` del cliente y permite cantidad negativa (`!cantidad` no la bloquea); `AgregarItemService` no valida `cantidad > 0`. Requiere usuario autenticado del tenant (fraude interno). |
| VULN-04 | Confirmada | `productos.js:12` multer sin `fileFilter`; `perfil.js` acepta `image/*` (incluye SVG). `proveedores.js` y `fidelizacion.js` sí filtran por mimetype (declarado, no real). |
| VULN-05 | Confirmada | `utils/colorAcento.js` devuelve `config.colores.primary` sin validar. |
| VULN-06 | Confirmada | `loginLimiter`, `registroLimiter`, `qr*Limiter`, `hubLimiter` sin `keyGenerator`. `CF_ORIGIN_SECRET` opcional por diseño (para desplegar antes de configurar Cloudflare). |
| VULN-07 | Confirmada, con cautela | `mesas.js:25` sin permiso. `web.js:158` monta `/productos` sin `productos.ver`: **ojo**, mesas/POS leen productos desde ahí; exigir `productos.ver` puede romper al mesero. Verificar qué rutas usan antes. |
| VULN-08 | Confirmada | `PedidoQRService.js:40` y `:314` aceptan sesión si `qr_session_id` es NULL. |
| VULN-09 | Confirmada | `middleware/auth.js:23`. Hay un test que fija ese comportamiento (`tests/unit/middleware/auth.test.js:81`) y no encontré consumidores en frontend/Electron; hay que actualizar ese test. |
| VULN-10 | Confirmada | `electron/main.js:26,35` y `server.js:34` (`0.0.0.0`). El comentario en `main.js:14` dice que sin `disable-gpu-sandbox` el crash persiste: **probar antes de quitar**. |
| VULN-11–14 | No re-verificadas una a una | Baja prioridad; se verifican al implementarlas. |

## 2. Plan por fases

### Fase 0 — Hoy (sin código)
1. **Rotar la clave de Google Wallet** (`gastroflow-wallet-61b6f64d52c9`) en Google Cloud, aunque no esté en git: si hubo algún release/imagen construido desde esta carpeta, ya salió. Acción tuya (consola GCP).
2. Revisar si algún instalador publicado en GitHub Releases o imagen Docker se construyó con `SECRETS/` presente; si sí, retirar ese release.

### Fase 1 — Crítico/Alto (rama `fix/seguridad-fase1`, un commit por ítem)
| # | Tarea | Archivos | Verificación |
| :-- | :-- | :-- | :-- |
| 1.1 | Excluir `SECRETS`, `.atl`, `.codegraph`, `_*.tmp.js`, `_undef.config.mjs`, `.env*` en `build.files`, `.dockerignore`; añadir `SECRETS/`, `_*.tmp.js` a `.gitignore`; borrar los 10 `_*.tmp.js` | `package.json`, `.dockerignore`, `.gitignore` | `npx electron-builder --dir` y listar `app.asar`; `docker build` + `ls` |
| 1.2 | Idempotencia: clave con `tenant/usuario/método/ruta`, excluir `/auth/*` y `/webhooks/*`; idealmente montar tras auth | `middleware/idempotency.js`, `app.js` | Tests: mismo key en 2 tenants → no comparten respuesta; login no se cachea |
| 1.3 | Precios/cantidades desde servidor: `FacturaService`, `POSService._resolverItems`, `AgregarServicioService` (precio desde `servicios`), `AgregarItemService` (`cantidad` finita y > 0; no actualizar `precio_unidad` del espejo con dato del cliente). Total = suma server-side | los 4 servicios + `FacturaRepository` | Tests RED: cantidad negativa/0/NaN rechazada; precio del body ignorado; total del body ignorado |
| 1.4 | `utils/validadorArchivos.js` (magic bytes, extraído de `BrochureService`); aplicar en productos, perfil, configuración, proveedores, fidelización; rechazar SVG/HTML; claves R2 con `randomUUID` + extensión del MIME real; `verFactura` con nombre saneado y cabeceras `nosniff`/CSP sandbox | rutas y controladores citados | Tests: SVG y HTML rechazados; PNG real aceptado |
| 1.5 | Validar color `^#[0-9a-fA-F]{6}$` al guardar (`PerfilController`) y al resolver (`colorAcento.js`) | 2 archivos | Test: `red;background:url(x)` → fallback |

Riesgo: 1.3 toca facturación (item 3 de alto riesgo) → revisión independiente antes de merge.

### Fase 2 — Media (rama `fix/seguridad-fase2`)
| # | Tarea | Nota |
| :-- | :-- | :-- |
| 2.1 | `keyGenerator: ipKeyGenerator(getClientIp(req))` en los 6 limitadores; `PedidoQRController` usa `getClientIp`; en producción exigir `CF_ORIGIN_SECRET` (configurar primero en Cloudflare y en el entorno, **luego** hacerlo obligatorio) | Orden de despliegue importa |
| 2.2 | `requirePermission('mesas.gestionar')` en `/crear-masivas` | Trivial |
| 2.3 | `productos.ver` en rutas de lectura de `/productos` | Primero mapear quién las consume (mesas, POS, QR) para no romper al mesero/cajero; si lo consumen sin `productos.ver`, usar un permiso/alcance distinto |
| 2.4 | QR: exigir `qr_session_id` activo en `procesarPedido` y `crearSolicitud`; límite 50 ítems, cantidad entera 1–99 | Confirmar que `GET /qr/:token` siempre crea la sesión |
| 2.5 | Quitar `req.query.token` de `requireAuth` y actualizar el test | Sin consumidores detectados |
| 2.6 | Electron: `server.js` en `127.0.0.1` si `GASTROFLOW_DESKTOP=1`; quitar `no-sandbox` **solo si** la app arranca en las máquinas objetivo | Probar el instalador en Windows limpio |

### Fase 3 — Baja (una rama `fix/seguridad-baja`)
VULN-11 (`APP_URL` canónica), VULN-12 (escapar `nombre_completo` en correo), VULN-13 (`timingSafeEqual` + ventana de timestamp en Wompi), VULN-14 (quitar `error.stack`, eliminar `GET /auth/logout` revisando antes que ningún frontend lo use, rate limit a `/perfil/test-report`).

### Fase 4 — Deuda técnica (planificar aparte, no mezclar con seguridad)
| Orden | Tema | Esfuerzo | Nota |
| :-- | :-- | :-- | :-- |
| 4.1 | Efectos post-`commit` dentro de la transacción (finanzas, bono, inventario) | M | Mayor valor operativo: evita descuadres silenciosos |
| 4.2 | `CacheService` con tope LRU (p. ej. 10 000) | S | Cierra el riesgo de OOM |
| 4.3 | Jerarquía `AppError` + `logger` en vez de `console.*`, y luego `no-console: error` | M | Incremental por módulo |
| 4.4 | Eliminar el `1000000` de cerámica con `insumo_id` en `productos` (migración) | M-L | Alto riesgo (datos) |
| 4.5 | Unificar `FacturaService` + `FacturarPedidoService` | L | Después de 1.3 y 4.1; sin tests de caracterización antes, no tocar |
| 4.6 | Arranque: un único paso de release + `GET_LOCK` en migraciones | S-M | Importante si hay >1 réplica |
| 4.7 | `exceljs@4` y quitar `patchExcelJS` | S-M | Probar exportes |

## 3. Orden recomendado de ejecución
`0 → 1.1 → 1.2 → 1.5 → 1.4 → 1.3 → 2.2 → 2.1 → 2.4 → 2.5 → 2.3 → 2.6 → 3 → 4.x`
(lo más barato y de mayor exposición primero; 1.3 y 2.3 al final de su fase por su riesgo de regresión).

## 4. Criterio de cierre por ítem
Test que falla antes y pasa después (o excepción documentada), `npm test` y `npm run lint` verdes, commit convencional, y marcar el ítem aquí.
