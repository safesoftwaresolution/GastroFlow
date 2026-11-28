/**
 * Cuadre de una venta (FacturaService.create): cada línea debe valer cantidad x precio y el total debe ser la
 * suma de las líneas, ya resueltos toppings y combos en el servidor. Aplica con o sin permiso de descuento.
 */

jest.mock('../../../services/Tenant/TenantOwnership', () => ({
    clientes: jest.fn().mockResolvedValue(),
    productos: jest.fn().mockResolvedValue(),
    servicios: jest.fn().mockResolvedValue(),
    eventos: jest.fn().mockResolvedValue(),
    insumos: jest.fn().mockResolvedValue()
}));
jest.mock('../../../repositories/Tenant/FacturaRepository', () => ({ createWithDetails: jest.fn() }));
jest.mock('../../../services/Tenant/PrecioCatalogoService', () => ({ exigirSinDescuentoNoAutorizado: jest.fn() }));
jest.mock('../../../services/Tenant/InventarioService', () => ({
    checkStockParaProducto: jest.fn().mockResolvedValue({ ok: true }),
    checkStockParaSelecciones: jest.fn().mockResolvedValue({ ok: true })
}));
jest.mock('../../../services/Tenant/ModificadorService', () => ({ validarYCalcularSeleccion: jest.fn() }));
jest.mock('../../../services/Tenant/Facturacion/PostVentaService', () => ({
    registrarEfectosEnTransaccion: jest.fn(),
    ejecutarEfectosPostCommit: jest.fn()
}));

const FacturaService = require('../../../services/Tenant/FacturaService');
const FacturaRepository = require('../../../repositories/Tenant/FacturaRepository');
const PrecioCatalogoService = require('../../../services/Tenant/PrecioCatalogoService');
const ModificadorService = require('../../../services/Tenant/ModificadorService');
const ComboArmableService = require('../../../services/Tenant/ComboArmableService');

const sinToppings = { precioAdicionalTotal: 0, lineasSnapshot: [] };
const conTopping = precio => ({ precioAdicionalTotal: precio, lineasSnapshot: [] });

/** Línea como la arman el POS y la pantalla de facturación: `precio` es el neto por unidad, sin toppings. */
function linea({ cantidad = 1, base = 10000, descuento = 0, topping = 0, producto_id = 1 } = {}) {
    const neto = cantidad * base - descuento;
    return { producto_id, cantidad, precio: neto / cantidad, subtotal: neto + cantidad * topping };
}

const vender = (productos, total, extra = {}) =>
    FacturaService.create(1, {
        cliente_id: 10,
        forma_pago: 'efectivo',
        productos,
        total,
        puedeAplicarDescuento: true,
        ...extra
    });

const descuadrada = { status: 400, codigo: 'VENTA_DESCUADRADA' };

beforeEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    PrecioCatalogoService.exigirSinDescuentoNoAutorizado.mockResolvedValue();
    ModificadorService.validarYCalcularSeleccion.mockResolvedValue(sinToppings);
    FacturaRepository.createWithDetails.mockResolvedValue({ insertId: 1, numero: 1 });
});

describe('ventas que no cuadran', () => {
    it.each([
        ['el total supera la suma de las líneas', [linea()], 15000],
        ['el total es menor que la suma de las líneas', [linea()], 100],
        ['una línea no vale cantidad x precio', [{ producto_id: 1, cantidad: 3, precio: 10000, subtotal: 100 }], 100],
        ['una línea no trae subtotal', [{ producto_id: 1, cantidad: 1, precio: 10000 }], 10000],
        ['una línea no trae precio', [{ producto_id: 1, cantidad: 1, subtotal: 10000 }], 10000]
    ])('rechaza y no crea la factura cuando %s', async (_caso, productos, total) => {
        await expect(vender(productos, total)).rejects.toMatchObject(descuadrada);
        expect(FacturaRepository.createWithDetails).not.toHaveBeenCalled();
    });

    it('rechaza un total calculado con el precio anterior de un topping', async () => {
        ModificadorService.validarYCalcularSeleccion.mockResolvedValue(conTopping(3000));

        await expect(vender([linea({ cantidad: 2, topping: 2000 })], 24000)).rejects.toMatchObject(descuadrada);
        expect(FacturaRepository.createWithDetails).not.toHaveBeenCalled();
    });

    it('sin permiso de descuento, el rechazo por descuento (403) conserva la prioridad', async () => {
        PrecioCatalogoService.exigirSinDescuentoNoAutorizado.mockRejectedValue(
            Object.assign(new Error('sin permiso'), { status: 403 })
        );

        await expect(vender([linea()], 100, { puedeAplicarDescuento: false })).rejects.toMatchObject({
            status: 403
        });
    });
});

describe('ventas válidas', () => {
    const aceptada = async (productos, total, extra) => {
        await expect(vender(productos, total, extra)).resolves.toBeDefined();
        expect(FacturaRepository.createWithDetails).toHaveBeenCalledTimes(1);
    };

    it('con toppings: el precio llega sin ellos y el subtotal con ellos', async () => {
        ModificadorService.validarYCalcularSeleccion.mockResolvedValue(conTopping(2000));
        await aceptada([linea({ cantidad: 2, topping: 2000, descuento: 1500 })], 22500);
    });

    it('con un descuento que deja un precio por unidad periódico', async () => {
        const una = linea({ cantidad: 3, descuento: 10000 });
        await aceptada([una, una, una], una.subtotal * 3);
    });

    it('con cantidades decimales y descuento porcentual', async () => {
        const subtotal = 0.35 * 18900 * (1 - 7 / 100);
        await aceptada([{ producto_id: 1, cantidad: 0.35, precio: subtotal / 0.35, subtotal }], subtotal);
    });

    it('con redondeos de pesos dentro de la tolerancia', async () => {
        await aceptada([{ producto_id: 1, cantidad: 3, precio: 3333.33, subtotal: 10000 }], 10001);
    });

    it('con un servicio junto a un producto', async () => {
        await aceptada(
            [linea(), { es_servicio: true, servicio_id: 4, cantidad: 2, precio: 2500, subtotal: 5000 }],
            15000
        );
    });

    it('con un combo descontado, resuelto contra el catálogo', async () => {
        jest.spyOn(ComboArmableService, 'resolverSeleccion').mockResolvedValue({
            combo_id: 8,
            nombre: 'Combo',
            precio_final: 20000,
            selecciones: []
        });
        await aceptada([{ combo_id: 8, cantidad: 3, precio: 50000 / 3, subtotal: 50000 }], 50000);
    });

    it('con bono y abonos: el total sigue siendo la venta completa', async () => {
        await aceptada([linea()], 10000, { codigo_bono: 'BONO1', pedido_abono_id: 5 });
    });
});
