// Reusa las MISMAS cifras de la pantalla Finanzas (FinanzasService.getDashboardData): ingresos de ventas cobradas,
// egresos de caja + costos fijos prorrateados + facturas de proveedor, y utilidad = ingresos - egresos.
const FinanzasService = require('../../FinanzasService');
const { resolverPeriodo, PERIODOS, diasEntre } = require('../../../Admin/AsistenteSistema/periodos');
const { textoSeguro, num } = require('../../../Admin/AsistenteSistema/seguro');
const { PROPIEDADES_PERIODO, periodoDe } = require('../../../Admin/AsistenteSistema/herramientas/ventasComunes');
const { AclaracionError } = require('./errores');
const { pesosTexto, MONEDA } = require('../../../../utils/pesosTexto');

// Más de un año devuelve una serie diaria enorme y no responde a ninguna pregunta de gestión corriente.
const MAX_DIAS = 366;
const TOP_CATEGORIAS = 5;
const PERIODOS_FINANZAS = PERIODOS.filter(p => p !== 'historico');

const ACLARACION_PERIODO =
    'Para finanzas elige un periodo de hasta un año: hoy, ayer, los últimos 7 días, este mes, el mes pasado, este año, o dos fechas.';

module.exports = {
    tipo: 'lectura',
    permiso: 'finanzas.ver',
    modulo: null, // Finanzas no es un módulo del plan: basta el permiso, como en la ruta /finanzas.
    descripcion:
        'Finanzas del restaurante en un periodo: ingresos, gastos totales, utilidad (ingresos menos gastos), gastos de caja, costos fijos, facturas de proveedores, gastos por categoría, cuentas por pagar y comparación con el periodo anterior. Úsala para "cuánto hemos gastado", "cuál es la utilidad" o "cómo vamos de gastos".',
    parametros: {
        type: 'object',
        properties: {
            ...PROPIEDADES_PERIODO,
            periodo: { ...PROPIEDADES_PERIODO.periodo, enum: PERIODOS_FINANZAS }
        }
    },

    async preparar(ctx, args) {
        if (args?.periodo === 'historico') {
            throw new AclaracionError(ACLARACION_PERIODO);
        }
        const periodo = resolverPeriodo(args);
        const dias = diasEntre(periodo.desde, periodo.hasta);
        if (dias > MAX_DIAS) {
            throw new AclaracionError(ACLARACION_PERIODO);
        }

        const d = await FinanzasService.getDashboardData(ctx.tenantId, dias, periodo.hasta);
        const porPagar = Array.isArray(d.cuentasPorPagar) ? d.cuentasPorPagar : [];

        return {
            tipo: 'resultado',
            datos: {
                moneda: MONEDA,
                periodo: periodoDe(periodo),
                ingresos_texto: pesosTexto(d.ingresos),
                gastos_totales_texto: pesosTexto(d.egresos),
                utilidad_texto: pesosTexto(d.utilidad),
                gastos_de_caja_texto: pesosTexto(d.egresosCaja),
                costos_fijos_texto: pesosTexto(d.costosFijosPeriodo),
                facturas_de_proveedores_texto: pesosTexto(d.proveedoresPeriodo),
                variacion_ingresos_pct: d.variacionIngresos,
                variacion_gastos_pct: d.variacionEgresos,
                variacion_utilidad_pct: d.variacionUtilidad,
                gastos_por_categoria: (d.gastosPorCategoria || []).slice(0, TOP_CATEGORIAS).map(c => ({
                    categoria: textoSeguro(c.categoria_gasto),
                    total_texto: pesosTexto(c.total)
                })),
                cuentas_por_pagar: {
                    cantidad: porPagar.length,
                    total_texto: pesosTexto(porPagar.reduce((suma, f) => suma + num(f.monto_total), 0))
                }
            }
        };
    }
};
