const AsistenteRepository = require('../../../../repositories/Tenant/AsistenteRepository');
const { resolverPeriodo } = require('../../../Admin/AsistenteSistema/periodos');
const { textoSeguro, num } = require('../../../Admin/AsistenteSistema/seguro');
const { PROPIEDADES_PERIODO, periodoDe } = require('../../../Admin/AsistenteSistema/herramientas/ventasComunes');
const { pesosTexto, MONEDA } = require('../../../../utils/pesosTexto');

const TOP_PROVEEDORES = 5;

module.exports = {
    tipo: 'lectura',
    permiso: 'proveedores.ver',
    modulo: 'proveedores',
    descripcion:
        'Ranking de proveedores por lo comprado (facturas de proveedor registradas) en un periodo. Úsala para "a qué proveedor le he comprado más" o "con quién he gastado más".',
    parametros: { type: 'object', properties: { ...PROPIEDADES_PERIODO } },

    async preparar(ctx, args) {
        const periodo = resolverPeriodo(args);
        const filas = await AsistenteRepository.comprasPorProveedor(
            ctx.tenantId,
            periodo.desde,
            periodo.hasta,
            TOP_PROVEEDORES
        );
        const proveedores = filas.map(f => ({
            proveedor: textoSeguro(f.nombre),
            total: num(f.total),
            total_texto: pesosTexto(f.total),
            facturas: num(f.facturas)
        }));
        const datos = { moneda: MONEDA, periodo: periodoDe(periodo), proveedores };

        if (proveedores.length === 0) {
            return {
                tipo: 'resultado',
                datos: {
                    ...datos,
                    mas_comprado: null,
                    mensaje: 'No hay facturas de proveedores registradas en ese periodo.'
                }
            };
        }
        const [primero] = proveedores;
        return {
            tipo: 'resultado',
            datos: {
                ...datos,
                proveedores: proveedores.map(p => ({
                    proveedor: p.proveedor,
                    total_texto: p.total_texto,
                    facturas: p.facturas
                })),
                total_comprado_texto: pesosTexto(proveedores.reduce((suma, p) => suma + p.total, 0)),
                mas_comprado: {
                    proveedor: primero.proveedor,
                    total_texto: primero.total_texto,
                    facturas: primero.facturas
                }
            }
        };
    }
};
