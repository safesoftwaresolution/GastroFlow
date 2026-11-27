jest.mock('../../../config/database', () => ({
    query: jest.fn()
}));
jest.mock('../../../services/Tenant/TemaTemporadaService', () => ({
    getActivoPanel: jest.fn(),
    getActivoPanelAdmin: jest.fn()
}));
jest.mock('../../../services/Tenant/Asistente/llm', () => ({
    asistenteConfigurado: jest.fn(() => true)
}));
jest.mock('../../../services/Admin/PlanService', () => ({
    getAll: jest.fn()
}));
jest.mock('../../../services/Shared/IpBanService', () => ({
    loadActiveBans: jest.fn(),
    isBanned: jest.fn(() => false)
}));

const httpMocks = require('node:http');
const { Duplex } = require('node:stream');
const db = require('../../../config/database');
const CacheService = require('../../../services/Shared/CacheService');
const TemaTemporadaService = require('../../../services/Tenant/TemaTemporadaService');
const PlanService = require('../../../services/Admin/PlanService');
const { esPeticionApi } = require('../../../utils/esPeticionApi');
const adminLocals = require('../../../middleware/adminLocals');
const temaPanel = require('../../../middleware/temaPanel');
const authService = require('../../../services/Shared/AuthService');
const { requireAuth } = require('../../../middleware/auth');
const app = require('../../../app');

/**
 * Ejecuta una petición real contra el pipeline de `app.js` en memoria (sin abrir sockets TCP).
 */
function runAppRequest({ method = 'GET', url = '/', headers = {} }) {
    return new Promise((resolve, reject) => {
        const socket = new Duplex({
            read() {},
            write(_chunk, _enc, cb) {
                cb();
            }
        });
        socket.remoteAddress = '127.0.0.1';

        const req = new httpMocks.IncomingMessage(socket);
        req.method = method;
        req.url = url;
        req.headers = { host: 'localhost:3001', ...headers };

        const res = new httpMocks.ServerResponse(req);
        res.assignSocket(socket);

        const chunks = [];
        const origWrite = res.write.bind(res);
        const origEnd = res.end.bind(res);
        res.write = (chunk, encoding, cb) => {
            if (chunk) {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
            }
            return origWrite(chunk, encoding, cb);
        };
        res.end = (chunk, encoding, cb) => {
            if (chunk) {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
            }
            origEnd(chunk, encoding, cb);
            resolve({
                statusCode: res.statusCode,
                headers: res.getHeaders(),
                locals: res.locals,
                body: Buffer.concat(chunks).toString('utf8'),
                user: req.user
            });
        };

        try {
            app.handle(req, res, err => {
                if (err) {
                    reject(err);
                }
            });
        } catch (err) {
            reject(err);
        }
    });
}

describe('Pipeline HTTP: separación SSR vs API', () => {
    const planesMock = [
        { id: 1, nombre: 'Básico', slug: 'basico' },
        { id: 2, nombre: 'Premium', slug: 'premium' }
    ];

    beforeEach(() => {
        CacheService.clear();
        jest.clearAllMocks();
        PlanService.getAll.mockResolvedValue(planesMock);
    });

    describe('esPeticionApi', () => {
        test('identifica rutas /api/*, subrutas */api/* y /webhooks/*', () => {
            expect(esPeticionApi({ method: 'GET', originalUrl: '/api/mesas' })).toBe(true);
            expect(esPeticionApi({ method: 'GET', originalUrl: '/inventario/api/insumos?q=a' })).toBe(true);
            expect(esPeticionApi({ method: 'POST', originalUrl: '/webhooks/wompi' })).toBe(true);
        });

        test('identifica métodos exclusivos de API (PUT, PATCH, DELETE) y POST con JSON o XHR', () => {
            expect(esPeticionApi({ method: 'PUT', originalUrl: '/productos/15' })).toBe(true);
            expect(esPeticionApi({ method: 'PATCH', originalUrl: '/productos/15/disponible' })).toBe(true);
            expect(esPeticionApi({ method: 'DELETE', originalUrl: '/clientes/9' })).toBe(true);
            expect(
                esPeticionApi({
                    method: 'POST',
                    originalUrl: '/mesas/abrir',
                    headers: { 'content-type': 'application/json' }
                })
            ).toBe(true);
            expect(
                esPeticionApi({
                    method: 'POST',
                    originalUrl: '/productos',
                    headers: { accept: 'application/json' }
                })
            ).toBe(true);
            expect(
                esPeticionApi({
                    method: 'POST',
                    originalUrl: '/productos/importar',
                    xhr: true
                })
            ).toBe(true);
        });

        test('NO marca como API los POST de formularios HTML tradicionales que pueden hacer res.render', () => {
            expect(
                esPeticionApi({
                    method: 'POST',
                    originalUrl: '/auth/cambiar-password',
                    headers: {
                        'content-type': 'application/x-www-form-urlencoded',
                        accept: 'text/html,application/xhtml+xml'
                    }
                })
            ).toBe(false);
            expect(
                esPeticionApi({
                    method: 'POST',
                    originalUrl: '/desktop/link',
                    headers: {
                        'content-type': 'application/x-www-form-urlencoded',
                        accept: 'text/html'
                    }
                })
            ).toBe(false);
        });

        test('identifica llamadas AJAX/Fetch de GF.api (Accept: application/json) y SSE (text/event-stream)', () => {
            expect(
                esPeticionApi({
                    method: 'GET',
                    originalUrl: '/mesas/listar',
                    headers: { accept: 'application/json' }
                })
            ).toBe(true);
            expect(
                esPeticionApi({
                    method: 'GET',
                    originalUrl: '/productos/buscar?q=cafe',
                    xhr: true
                })
            ).toBe(true);
            expect(
                esPeticionApi({
                    method: 'GET',
                    originalUrl: '/notifications/subscribe',
                    headers: { accept: 'text/event-stream' }
                })
            ).toBe(true);
        });

        test('identifica navegación HTML normal como vista SSR (false)', () => {
            expect(
                esPeticionApi({
                    method: 'GET',
                    originalUrl: '/mesas',
                    headers: { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' }
                })
            ).toBe(false);
            expect(esPeticionApi({ method: 'GET', originalUrl: '/admin/dashboard' })).toBe(false);
        });
    });

    describe('Ejecución real del pipeline de app.js', () => {
        test('GET /api/health responde 200 JSON sin consultar PlanService ni crear locals de navbar', async () => {
            const res = await runAppRequest({
                method: 'GET',
                url: '/api/health',
                headers: { accept: 'application/json' }
            });
            expect(res.statusCode).toBe(200);
            expect(JSON.parse(res.body)).toHaveProperty('status', 'ok');
            expect(PlanService.getAll).not.toHaveBeenCalled();
            expect(res.locals.nav).toBeUndefined();
        });

        test('una petición API JSON (GET /api/no-existe) salta PlanService y navbarLocals en app.js', async () => {
            const token = authService.generateToken({
                id: 5,
                username: 'mesero1',
                rol: 'mesero',
                tenant_id: 2,
                permisos: ['mesas.ver']
            });

            const res = await runAppRequest({
                method: 'GET',
                url: '/api/no-existe',
                headers: {
                    accept: 'application/json',
                    cookie: `auth_token=${token}`
                }
            });

            expect(res.statusCode).toBe(404);
            expect(PlanService.getAll).not.toHaveBeenCalled();
            expect(res.locals.nav).toBeUndefined();
        });

        test('una vista HTML autenticada (incluyendo superadmin y POST de formulario HTML) sí recibe plans y navbarLocals', async () => {
            const superToken = authService.generateToken({
                id: 1,
                username: 'root',
                rol: 'superadmin',
                tenant_id: null,
                permisos: []
            });

            // 1. Navegación HTML de superadmin -> recibe plans completo (no []) y nav
            const resSuper = await runAppRequest({
                method: 'GET',
                url: '/auth/cambiar-password',
                headers: {
                    accept: 'text/html',
                    cookie: `auth_token=${superToken}`
                }
            });

            expect(resSuper.statusCode).toBe(200);
            expect(PlanService.getAll).toHaveBeenCalledTimes(1);
            expect(resSuper.locals.plans).toEqual(planesMock);
            expect(resSuper.locals.nav).toBeDefined();
            expect(resSuper.locals.nav.isSuperadmin).toBe(true);

            // 2. POST de formulario HTML (/auth/cambiar-password con error de validación) -> BaseRequest renderiza HTML 400 con nav y plans disponibles
            const resPostForm = await runAppRequest({
                method: 'POST',
                url: '/auth/cambiar-password',
                headers: {
                    'content-type': 'application/x-www-form-urlencoded',
                    accept: 'text/html',
                    cookie: `auth_token=${superToken}`
                }
            });

            expect(resPostForm.statusCode).toBe(400);
            expect(resPostForm.headers['content-type']).toMatch(/text\/html/);
            expect(resPostForm.locals.plans).toEqual(planesMock);
            expect(resPostForm.locals.nav).toBeDefined();
        });
    });

    describe('temaPanel: omite consultas de tema en llamadas JSON a rutas compartidas', () => {
        test('no consulta TemaTemporadaService en GET /mesas/listar cuando el cliente pide JSON', async () => {
            const req = {
                method: 'GET',
                originalUrl: '/mesas/listar',
                tenant: { id: 4 },
                headers: { accept: 'application/json' }
            };
            const res = { locals: {} };
            const next = jest.fn();

            await temaPanel(req, res, next);
            expect(TemaTemporadaService.getActivoPanel).not.toHaveBeenCalled();
            expect(next).toHaveBeenCalledTimes(1);
        });
    });

    describe('adminLocals: omite COUNT(*) en APIs/mutaciones JSON y cachea badges en navegación HTML', () => {
        test('en peticiones POST JSON o GET JSON bajo /admin/* no ejecuta consultas SQL de sidebar', async () => {
            const res = { locals: {} };
            const next = jest.fn();

            await adminLocals(
                {
                    method: 'POST',
                    originalUrl: '/admin/planes/1',
                    headers: { 'content-type': 'application/json' }
                },
                res,
                next
            );
            await adminLocals(
                {
                    method: 'GET',
                    originalUrl: '/admin/tenants/listar',
                    headers: { accept: 'application/json' }
                },
                res,
                next
            );

            expect(db.query).not.toHaveBeenCalled();
            expect(TemaTemporadaService.getActivoPanelAdmin).not.toHaveBeenCalled();
            expect(next).toHaveBeenCalledTimes(2);
        });

        test('en navegación HTML GET /admin/* carga los badges una sola vez y los sirve desde caché', async () => {
            db.query.mockResolvedValueOnce([[{ c: 3 }]]).mockResolvedValueOnce([[{ c: 2 }]]);
            TemaTemporadaService.getActivoPanelAdmin.mockResolvedValue(null);

            const res1 = { locals: {} };
            const res2 = { locals: {} };

            await adminLocals({ method: 'GET', originalUrl: '/admin/dashboard' }, res1, jest.fn());
            await adminLocals({ method: 'GET', originalUrl: '/admin/tenants' }, res2, jest.fn());

            expect(db.query).toHaveBeenCalledTimes(2);
            expect(res1.locals.adminBadges).toEqual({ soporteAbiertos: 3, onboardingPendientes: 2 });
            expect(res2.locals.adminBadges).toEqual({ soporteAbiertos: 3, onboardingPendientes: 2 });
        });
    });

    describe('requireAuth: evita verificar el mismo JWT dos veces en páginas SSR', () => {
        test('si optionalAuth ya adjuntó req.user, requireAuth no vuelve a invocar authService.verifyToken', () => {
            const verifySpy = jest.spyOn(authService, 'verifyToken');
            const req = { user: { id: 10, rol: 'admin', tenant_id: 2 } };
            const res = {};
            const next = jest.fn();

            requireAuth(req, res, next);
            expect(verifySpy).not.toHaveBeenCalled();
            expect(next).toHaveBeenCalledTimes(1);
        });
    });
});
