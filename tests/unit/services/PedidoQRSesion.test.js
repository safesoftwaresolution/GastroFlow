jest.mock('../../../config/database', () => ({ getConnection: jest.fn(), query: jest.fn() }));
jest.mock('../../../repositories/Tenant/NumeracionRepository', () => ({
    siguienteNumeroPedidoDelDia: jest.fn().mockResolvedValue(1)
}));
jest.mock('../../../repositories/Public/MenuQRRepository', () => ({}));
jest.mock('../../../services/Shared/RealtimeEvents', () => ({
    emitPedido: jest.fn(),
    emitMesasChanged: jest.fn()
}));
jest.mock('../../../services/Tenant/TenantOwnership', () => ({
    clientes: jest.fn().mockResolvedValue()
}));
jest.mock('../../../services/Tenant/InventarioService', () => ({
    checkStockParaProducto: jest.fn().mockResolvedValue({ ok: true })
}));
jest.mock('../../../services/Tenant/ModificadorService', () => ({
    validarYCalcularSeleccion: jest.fn().mockResolvedValue({
        precioAdicionalTotal: 0,
        lineasSnapshot: [],
        modificadoresHash: null
    })
}));
jest.mock('../../../services/Tenant/PromocionService', () => ({
    getDescuentoPorProductos: jest.fn().mockResolvedValue(new Map()),
    calcularDescuento: jest.fn().mockReturnValue(0)
}));
jest.mock('../../../services/Tenant/ComboArmableService', () => ({}));
jest.mock('../../../repositories/Tenant/ComboVentaRepository', () => ({}));

const db = require('../../../config/database');
const PedidoQRService = require('../../../services/Public/PedidoQRService');
const AbrirPedidoService = require('../../../services/Tenant/Mesas/AbrirPedidoService');

const item = { producto_id: 1, cantidad: 1 };

describe('PedidoQRService.procesarPedido: validación y sesión', () => {
    let conn;
    beforeEach(() => {
        jest.clearAllMocks();
        conn = {
            beginTransaction: jest.fn(),
            commit: jest.fn(),
            rollback: jest.fn(),
            release: jest.fn(),
            query: jest.fn()
        };
        db.getConnection.mockResolvedValue(conn);
    });

    test('más de 50 productos se rechaza antes de tocar la BD', async () => {
        const items = Array.from({ length: 51 }, () => item);
        await expect(PedidoQRService.procesarPedido('tok', items, null, '1.1.1.1', {})).rejects.toMatchObject({
            status: 400
        });
        expect(db.getConnection).not.toHaveBeenCalled();
    });

    test.each([0, -1, 100, 1.5, 'x', null])('cantidad %p se rechaza con 400', async cantidad => {
        await expect(
            PedidoQRService.procesarPedido('tok', [{ producto_id: 1, cantidad }], null, '1.1.1.1', {})
        ).rejects.toMatchObject({ status: 400 });
        expect(db.getConnection).not.toHaveBeenCalled();
    });

    test('mesa SIN sesión QR ya no acepta pedidos (antes pasaba con solo el qr_token)', async () => {
        conn.query.mockResolvedValueOnce([[{ id: 5, tenant_id: 1, qr_session_id: null, activo: 1 }]]);
        await expect(PedidoQRService.procesarPedido('tok', [item], null, '1.1.1.1', {})).rejects.toMatchObject({
            status: 403
        });
        expect(conn.rollback).toHaveBeenCalled();
    });

    test('cookie distinta a la sesión de la mesa se rechaza', async () => {
        conn.query.mockResolvedValueOnce([[{ id: 5, tenant_id: 1, qr_session_id: 'abc', activo: 1 }]]);
        await expect(
            PedidoQRService.procesarPedido('tok', [item], null, '1.1.1.1', { qr_session_5: 'otra' })
        ).rejects.toMatchObject({ status: 403 });
    });

    test('la sesión vencida se borra de forma definitiva: el rechazo no deshace la limpieza', async () => {
        const hace3Horas = new Date(Date.now() - 3 * 60 * 60 * 1000);
        conn.query
            .mockResolvedValueOnce([
                [{ id: 5, tenant_id: 1, qr_session_id: 'abc', last_qr_activity: hace3Horas, activo: 1 }]
            ])
            .mockResolvedValueOnce([{ affectedRows: 1 }]);

        await expect(
            PedidoQRService.procesarPedido('tok', [item], null, '1.1.1.1', { qr_session_5: 'abc' })
        ).rejects.toMatchObject({ status: 403 });

        expect(conn.query.mock.calls[1][0]).toMatch(/SET qr_session_id = NULL/);
        expect(conn.commit).toHaveBeenCalled();
        expect(conn.commit.mock.invocationCallOrder[0]).toBeGreaterThan(conn.query.mock.invocationCallOrder[1]);
    });

    test('dos clientes QR enviando pedido en la misma mesa simultáneamente se serializan (FOR UPDATE) sobre UN solo pedido y suman sus totales', async () => {
        let pedidoMesa = null;
        let pedidosCreados = 0;
        let mesaLock = Promise.resolve();

        const crearConexionQR = () => {
            let liberarMesa = null;
            return {
                beginTransaction: jest.fn(async () => {}),
                query: jest.fn(async (sql, params) => {
                    await new Promise(r => setImmediate(r));
                    if (/FROM mesas m[\s\S]*FOR UPDATE/.test(sql)) {
                        const previo = mesaLock;
                        mesaLock = new Promise(resolve => {
                            liberarMesa = resolve;
                        });
                        await previo;
                        return [
                            [
                                {
                                    id: 5,
                                    tenant_id: 1,
                                    numero: '5',
                                    qr_session_id: 'ses-ok',
                                    last_qr_activity: new Date(),
                                    activo: 1
                                }
                            ]
                        ];
                    }
                    if (/FROM productos WHERE id IN/.test(sql)) {
                        return [[{ id: 1, precio_unidad: 10000, nombre: 'Café', categoria_id: 2 }]];
                    }
                    if (/FROM pedidos WHERE mesa_id = \? AND tenant_id = \?[\s\S]*FOR UPDATE/.test(sql)) {
                        return [pedidoMesa ? [{ ...pedidoMesa }] : []];
                    }
                    if (/INSERT INTO pedidos/.test(sql)) {
                        pedidosCreados += 1;
                        pedidoMesa = { id: 800, total: 0, numero: 1 };
                        return [{ insertId: 800 }];
                    }
                    if (/SELECT producto_id, COALESCE\(SUM\(cantidad\)/.test(sql)) {
                        return [[]];
                    }
                    if (/INSERT INTO pedido_items/.test(sql)) {
                        return [{ insertId: 900 }];
                    }
                    if (/UPDATE pedidos SET total = \? WHERE id = \?/.test(sql)) {
                        pedidoMesa.total = params[0];
                        return [{ affectedRows: 1 }];
                    }
                    return [{ affectedRows: 1 }];
                }),
                commit: jest.fn(async () => {
                    if (liberarMesa) {
                        const release = liberarMesa;
                        liberarMesa = null;
                        release();
                    }
                }),
                rollback: jest.fn(async () => {
                    if (liberarMesa) {
                        const release = liberarMesa;
                        liberarMesa = null;
                        release();
                    }
                }),
                release: jest.fn()
            };
        };

        db.getConnection.mockImplementation(async () => crearConexionQR());

        const [r1, r2] = await Promise.all([
            PedidoQRService.procesarPedido('tok', [{ producto_id: 1, cantidad: 1 }], null, '1.1.1.1', {
                qr_session_5: 'ses-ok'
            }),
            PedidoQRService.procesarPedido('tok', [{ producto_id: 1, cantidad: 2 }], null, '1.1.1.2', {
                qr_session_5: 'ses-ok'
            })
        ]);

        // Solo se creó 1 pedido (id 800) y el total final acumula ambos envíos (10.000 + 20.000 = 30.000)
        expect(pedidosCreados).toBe(1);
        expect(r1.pedidoId).toBe(800);
        expect(r2.pedidoId).toBe(800);
        expect(pedidoMesa.total).toBe(30000);
    });

    test('dos meseros abriendo la misma mesa a la vez (AbrirPedidoService) se serializan con FOR UPDATE y crean UN solo pedido', async () => {
        let pedidoAbierto = null;
        let insertsEjecutados = 0;
        let mesaRowLock = Promise.resolve();

        const crearConexionMesa = () => {
            let liberarMesa = null;
            return {
                beginTransaction: jest.fn(async () => {}),
                query: jest.fn(async sql => {
                    await new Promise(r => setImmediate(r));
                    if (/FROM mesas WHERE id = \? AND tenant_id = \? FOR UPDATE/.test(sql)) {
                        const previo = mesaRowLock;
                        mesaRowLock = new Promise(resolve => {
                            liberarMesa = resolve;
                        });
                        await previo;
                        return [[{ id: 12 }]];
                    }
                    if (/FROM pedidos WHERE mesa_id = \? AND tenant_id = \? AND estado NOT IN/.test(sql)) {
                        return [pedidoAbierto ? [pedidoAbierto] : []];
                    }
                    if (/INSERT INTO pedidos/.test(sql)) {
                        insertsEjecutados += 1;
                        pedidoAbierto = {
                            id: 500 + insertsEjecutados,
                            numero: 1,
                            mesa_id: 12,
                            cliente_id: null,
                            estado: 'abierto',
                            total: 0,
                            notas: null
                        };
                        return [{ insertId: pedidoAbierto.id }];
                    }
                    return [{ affectedRows: 1 }];
                }),
                commit: jest.fn(async () => {
                    if (liberarMesa) {
                        const release = liberarMesa;
                        liberarMesa = null;
                        release();
                    }
                }),
                rollback: jest.fn(async () => {
                    if (liberarMesa) {
                        const release = liberarMesa;
                        liberarMesa = null;
                        release();
                    }
                }),
                release: jest.fn()
            };
        };

        db.getConnection.mockImplementation(async () => crearConexionMesa());

        const [p1, p2] = await Promise.all([
            AbrirPedidoService.execute({ tenantId: 1, mesa_id: 12, cliente_id: null, notas: null }),
            AbrirPedidoService.execute({ tenantId: 1, mesa_id: 12, cliente_id: null, notas: null })
        ]);

        expect(insertsEjecutados).toBe(1);
        expect(p1.id).toBe(501);
        expect(p2.id).toBe(501);
    });
});
