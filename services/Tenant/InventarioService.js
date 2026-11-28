/**
 * InventarioService — Fachada que unifica:
 *  - InventarioMovimientosService: entradas, salidas, ajustes, kardex, valorización y alertas de stock
 *  - InventarioRecetasService: verificación y descuento automático de stock por recetas, combos y toppings
 */
const InventarioMovimientosService = require('./Inventario/InventarioMovimientosService');
const InventarioRecetasService = require('./Inventario/InventarioRecetasService');

class InventarioService {}

Object.assign(
    InventarioService,
    {
        listInsumos: InventarioMovimientosService.listInsumos,
        getInsumo: InventarioMovimientosService.getInsumo,
        registrarEntrada: InventarioMovimientosService.registrarEntrada,
        registrarSalida: InventarioMovimientosService.registrarSalida,
        registrarSalidasLote: InventarioMovimientosService.registrarSalidasLote,
        registrarAjuste: InventarioMovimientosService.registrarAjuste,
        getMovimientos: InventarioMovimientosService.getMovimientos,
        getResumenValorizacion: InventarioMovimientosService.getResumenValorizacion,
        getResumenBajoStock: InventarioMovimientosService.getResumenBajoStock,
        getListaMercado: InventarioMovimientosService.getListaMercado
    },
    {
        checkStockParaProducto: InventarioRecetasService.checkStockParaProducto,
        _checkStockReceta: InventarioRecetasService._checkStockReceta,
        checkStockParaSelecciones: InventarioRecetasService.checkStockParaSelecciones,
        descontarPorCombosFactura: InventarioRecetasService.descontarPorCombosFactura,
        descontarPorReceta: InventarioRecetasService.descontarPorReceta,
        _ingredientesEnBase: InventarioRecetasService._ingredientesEnBase,
        _descontarRecetaProducto: InventarioRecetasService._descontarRecetaProducto,
        descontarProductosLote: InventarioRecetasService.descontarProductosLote,
        descontarPorModificadoresFactura: InventarioRecetasService.descontarPorModificadoresFactura
    }
);

module.exports = InventarioService;
