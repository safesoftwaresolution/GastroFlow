const db = require('../../../config/database');
const NucleoFacturaRepository = require('../NucleoFacturaRepository');
const { mediodiaUtcDeDia } = require('../../../utils/dateHelpers');
const { desglosarPago } = require('../../../utils/desglosePago');
const PedidoAbonoRepository = require('../PedidoAbonoRepository');
const BonoService = require('../../../services/Tenant/BonoService');
const RealtimeEvents = require('../../../services/Shared/RealtimeEvents');
const ComboVentaRepository = require('../ComboVentaRepository');

class FacturaEmisionRepository {
    static async acomodarNumeracionSiFalta(connection, tenantId) {
        try {
            const [rows] = await connection.query(
                'SELECT COUNT(*) AS total FROM facturas WHERE tenant_id = ? AND numero IS NULL',
                [tenantId]
            );
            const totalNulos = (rows && rows[0] && rows[0].total) || 0;

            const [minRows] = await connection.query(
                'SELECT MIN(numero) AS min_num FROM facturas WHERE tenant_id = ?',
                [tenantId]
            );
            const minNum =
                minRows && minRows[0] && minRows[0].min_num !== null && minRows[0].min_num !== undefined
                    ? Number(minRows[0].min_num)
                    : null;

            if (totalNulos === 0 && (minNum === null || minNum === 1)) {
                return;
            }

            const [facturas] = await connection.query('SELECT id FROM facturas WHERE tenant_id = ? ORDER BY id ASC', [
                tenantId
            ]);
            let n = 1;
            for (const f of facturas || []) {
                await connection.query('UPDATE facturas SET numero = ? WHERE id = ?', [n, f.id]);
                n++;
            }
        } catch (err) {
            if (err.code === 'ER_BAD_FIELD_ERROR' || (err.message && err.message.includes('numero'))) {
                return;
            }
            throw err;
        }
    }

    static async _calcularServiciosExternos(connection, tenantId, productos) {
        const servicioIds = [
            ...new Set((productos || []).filter(p => p.es_servicio && p.servicio_id).map(p => Number(p.servicio_id)))
        ];
        if (servicioIds.length === 0) {
            return 0;
        }
        const [rows] = await connection.query(
            'SELECT id FROM servicios WHERE tenant_id = ? AND id IN (?) AND es_externo = 1',
            [tenantId, servicioIds]
        );
        const externos = new Set(rows.map(r => Number(r.id)));
        if (externos.size === 0) {
            return 0;
        }
        const monto = (productos || [])
            .filter(p => p.es_servicio && p.servicio_id && externos.has(Number(p.servicio_id)))
            .reduce((sum, p) => sum + (Number.parseFloat(p.subtotal) || 0), 0);
        return Math.round(monto * 100) / 100;
    }

    static async createWithDetails(tenantId, facturaData) {
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();

            await FacturaEmisionRepository.acomodarNumeracionSiFalta(connection, tenantId);

            const evento_id = facturaData.evento_id || null;
            const diaVenta = facturaData.fecha_venta || null;
            const fechaEmisionUtc = diaVenta
                ? mediodiaUtcDeDia(diaVenta)
                : new Date().toISOString().slice(0, 19).replace('T', ' ');

            const { numero, cajaSesionId, cajaSesionUsuarioId } = await NucleoFacturaRepository.obtenerNumeroYTurno(
                connection,
                tenantId,
                { sinTurno: Boolean(diaVenta) }
            );

            const bono = await BonoService.validarParaRedimir(tenantId, facturaData.codigo_bono, connection);
            const totalNum = Number.parseFloat(facturaData.total) || 0;

            const pedidoAbonoId = Number.parseInt(facturaData.pedido_abono_id, 10) || null;
            let abonos = { efectivo: 0, transferencia: 0 };
            if (pedidoAbonoId) {
                const [esOrdenPOS] = await connection.query(
                    'SELECT 1 FROM pos_borradores WHERE pedido_cocina_id = ? AND tenant_id = ? LIMIT 1',
                    [pedidoAbonoId, tenantId]
                );
                if (esOrdenPOS.length > 0) {
                    abonos = await PedidoAbonoRepository.sumByPedido(pedidoAbonoId, tenantId, connection);
                }
            }
            const totalAbonos = Math.round((abonos.efectivo + abonos.transferencia) * 100) / 100;
            if (totalAbonos - totalNum > 0.01) {
                const err = new Error(
                    `Los abonos registrados (${totalAbonos}) superan el total de la venta (${totalNum}). Elimina o ajusta los abonos.`
                );
                err.status = 400;
                throw err;
            }
            const restante = Math.round((totalNum - totalAbonos) * 100) / 100;

            const montoBono = bono ? Math.round(Math.min(Number(bono.saldo_actual), restante) * 100) / 100 : 0;
            const pendiente = Math.round((restante - montoBono) * 100) / 100;
            const cobro = desglosarPago({
                formaPago: facturaData.forma_pago,
                pendiente,
                montoBono,
                efectivo: facturaData.monto_efectivo,
                transferencia: facturaData.monto_transferencia
            });

            const efectivoRecibidoNum = Number.parseFloat(facturaData.efectivo_recibido) || 0;
            const efectivoRecibido =
                cobro.montoEfectivo > 0 && efectivoRecibidoNum >= cobro.montoEfectivo ? efectivoRecibidoNum : null;

            const montoEfectivo = Math.round((cobro.montoEfectivo + abonos.efectivo) * 100) / 100;
            const montoTransferencia = Math.round((cobro.montoTransferencia + abonos.transferencia) * 100) / 100;
            let formaPagoFinal = cobro.formaPago;
            if (totalAbonos > 0) {
                const vias = [montoEfectivo > 0, montoTransferencia > 0, montoBono > 0].filter(Boolean).length;
                if (vias > 1) {
                    formaPagoFinal = 'mixto';
                } else if (montoBono > 0) {
                    formaPagoFinal = 'bono';
                } else if (montoEfectivo > 0) {
                    formaPagoFinal = 'efectivo';
                } else if (montoTransferencia > 0) {
                    formaPagoFinal = 'transferencia';
                }
            }

            const [result] = await connection.query(
                'INSERT INTO facturas (tenant_id, numero, cliente_id, total, forma_pago, evento_id, evento_aparte, fecha, caja_sesion_id, monto_efectivo, monto_transferencia, efectivo_recibido, monto_bono) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [
                    tenantId,
                    numero,
                    facturaData.cliente_id,
                    facturaData.total,
                    formaPagoFinal,
                    evento_id,
                    evento_id && facturaData.evento_aparte !== false ? 1 : 0,
                    fechaEmisionUtc,
                    cajaSesionId,
                    montoEfectivo,
                    montoTransferencia,
                    efectivoRecibido,
                    montoBono
                ]
            );

            const factura_id = result.insertId;

            if (totalAbonos > 0) {
                await PedidoAbonoRepository.marcarFacturados(pedidoAbonoId, factura_id, connection);
            }

            await NucleoFacturaRepository.redimirBono(connection, {
                bono,
                montoBono,
                tenantId,
                facturaId: factura_id,
                usuarioId: facturaData.usuario_id
            });

            const contextoTasas = await NucleoFacturaRepository.cargarTasas(
                connection,
                tenantId,
                facturaData.productos
            );

            let subtotalFactura = 0;
            let impuestosFactura = 0;
            let descuentoFactura = 0;

            const detallesValues = facturaData.productos.map(p => {
                const { tasa, base_gravable, valor_impuesto } = NucleoFacturaRepository.desglosarLinea(
                    p,
                    p.subtotal,
                    contextoTasas
                );
                subtotalFactura += base_gravable;
                impuestosFactura += valor_impuesto;
                const precioOriginal = p.precio_original || p.precio;
                if (precioOriginal > p.precio) {
                    descuentoFactura += Math.round((precioOriginal - p.precio) * p.cantidad * 100) / 100;
                }

                const descuentoValorLinea =
                    p.descuento_valor !== null && p.descuento_valor !== undefined && p.descuento_valor > 0
                        ? p.descuento_valor
                        : null;
                const descuentoPorcentajeLinea =
                    descuentoValorLinea === null &&
                    p.descuento_porcentaje !== null &&
                    p.descuento_porcentaje !== undefined &&
                    p.descuento_porcentaje > 0
                        ? p.descuento_porcentaje
                        : null;

                return [
                    factura_id,
                    p.producto_id || null,
                    p.servicio_id || null,
                    p.es_servicio ? 1 : 0,
                    p.combo_id || null,
                    p.cantidad,
                    p.precio,
                    precioOriginal,
                    p.unidad || (p.es_servicio ? 'SERV' : 'UND'),
                    p.subtotal,
                    descuentoPorcentajeLinea,
                    descuentoValorLinea,
                    base_gravable,
                    tasa,
                    valor_impuesto
                ];
            });

            const [detalleResult] = await connection.query(
                'INSERT INTO detalle_factura (factura_id, producto_id, servicio_id, es_servicio, combo_id, cantidad, precio_unitario, precio_original, unidad_medida, subtotal, descuento_porcentaje, descuento_valor, base_gravable, tasa_impuesto, valor_impuesto) VALUES ?',
                [detallesValues]
            );

            const primerDetalleId = detalleResult.insertId;
            const modificadoresValues = [];
            facturaData.productos.forEach((p, i) => {
                (p._modificadoresSnapshot || []).forEach(m => {
                    modificadoresValues.push([
                        primerDetalleId + i,
                        m.opcion_modificador_id,
                        m.grupo_nombre,
                        m.opcion_nombre,
                        m.precio_adicional,
                        m.cantidad || 1,
                        m.insumo_id || null,
                        m.cantidad_insumo || null,
                        m.unidad_insumo || null
                    ]);
                });
            });

            for (const [i, p] of facturaData.productos.entries()) {
                if (p.combo_id) {
                    await ComboVentaRepository.guardarSeleccionesDetalle(
                        primerDetalleId + i,
                        p._comboSelecciones,
                        connection
                    );
                }
            }
            if (modificadoresValues.length > 0) {
                await connection.query(
                    'INSERT INTO detalle_factura_modificadores (detalle_factura_id, opcion_modificador_id, grupo_nombre, opcion_nombre, precio_adicional, cantidad, insumo_id, cantidad_insumo, unidad_insumo) VALUES ?',
                    [modificadoresValues]
                );
            }

            await connection.query(
                'UPDATE facturas SET subtotal = ?, descuento = ?, total_impuestos = ? WHERE id = ?',
                [
                    Math.round(subtotalFactura * 100) / 100,
                    Math.round(descuentoFactura * 100) / 100,
                    Math.round(impuestosFactura * 100) / 100,
                    factura_id
                ]
            );

            if (cajaSesionId) {
                await NucleoFacturaRepository.compensarServiciosExternos(connection, {
                    tenantId,
                    cajaSesionId,
                    usuarioId: facturaData.usuario_id,
                    cajaSesionUsuarioId,
                    facturaId: factura_id,
                    numeroFactura: numero,
                    monto: await FacturaEmisionRepository._calcularServiciosExternos(
                        connection,
                        tenantId,
                        facturaData.productos
                    )
                });
            }

            if (typeof facturaData.enTransaccion === 'function') {
                await facturaData.enTransaccion(connection, { facturaId: factura_id, numero });
            }

            await connection.commit();
            connection.release();
            RealtimeEvents.emitVentaRegistrada(tenantId);

            return { insertId: factura_id, numero };
        } catch (error) {
            await connection.rollback();
            connection.release();
            throw error;
        }
    }
}

module.exports = FacturaEmisionRepository;
