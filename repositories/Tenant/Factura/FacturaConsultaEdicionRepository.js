const db = require('../../../config/database');
const { SQL_COLOMBIA, toFechaISOUtc } = require('../../../utils/dateHelpers');
const PedidoAbonoRepository = require('../PedidoAbonoRepository');
const BonoRepository = require('../BonoRepository');
const PedidoItemPagoRepository = require('../PedidoItemPagoRepository');

class FacturaConsultaEdicionRepository {
    static async findByIdWithClient(id, tenantId) {
        const [facturas] = await db.query(
            `
            SELECT f.id, f.tenant_id, f.numero, f.cliente_id, f.total, f.forma_pago, f.propina, f.evento_id,
                   f.subtotal, f.descuento, f.total_impuestos, f.monto_efectivo, f.monto_transferencia, f.efectivo_recibido, f.monto_bono,
                   DATE_FORMAT(f.fecha, '%Y-%m-%d %H:%i:%s') AS fecha,
                   c.nombre AS cliente_nombre, c.direccion, c.telefono,
                   e.nombre AS evento_nombre
            FROM facturas f
            JOIN clientes c ON f.cliente_id = c.id AND c.tenant_id = f.tenant_id
            LEFT JOIN eventos e ON f.evento_id = e.id AND e.tenant_id = f.tenant_id
            WHERE f.id = ? AND f.tenant_id = ?
        `,
            [id, tenantId]
        );
        return facturas[0] || null;
    }

    static async getDetailsByFacturaId(facturaId) {
        const [detalles] = await db.query(
            `
            SELECT d.*,
                   COALESCE(p.nombre, s.nombre, cb.nombre) as producto_nombre
            FROM detalle_factura d
            JOIN facturas fx ON fx.id = d.factura_id
            LEFT JOIN productos p ON d.producto_id = p.id AND p.tenant_id = fx.tenant_id
            LEFT JOIN servicios s ON d.servicio_id = s.id AND s.tenant_id = fx.tenant_id
            LEFT JOIN combos cb ON d.combo_id = cb.id AND cb.tenant_id = fx.tenant_id
            WHERE d.factura_id = ?
        `,
            [facturaId]
        );
        if (detalles.length === 0) {
            return detalles;
        }
        const detalleIds = detalles.map(d => d.id);
        const [combosSel] = await db.query(
            `SELECT detalle_factura_id, grupo_nombre, producto_nombre, cantidad
             FROM detalle_factura_combo_selecciones WHERE detalle_factura_id IN (?) ORDER BY id`,
            [detalleIds]
        );
        const [modificadores] = await db.query(
            'SELECT detalle_factura_id, opcion_nombre, precio_adicional, cantidad FROM detalle_factura_modificadores WHERE detalle_factura_id IN (?)',
            [detalleIds]
        );
        detalles.forEach(d => {
            d.modificadores = modificadores.filter(m => m.detalle_factura_id === d.id);
            if (d.combo_id || d.producto_id === null) {
                d.combo_selecciones = combosSel.filter(c => c.detalle_factura_id === d.id);
            }
        });
        return detalles;
    }

    static async getDetailsForAPI(id, tenantId) {
        const [facturas] = await db.query(
            `
            SELECT f.id, f.tenant_id, f.numero, f.cliente_id, f.total, f.forma_pago, f.propina, f.evento_id,
                   f.subtotal, f.descuento, f.total_impuestos,
                   f.monto_efectivo, f.monto_transferencia, f.efectivo_recibido, f.monto_bono,
                   DATE_FORMAT(f.fecha, '%Y-%m-%d %H:%i:%s') AS fecha,
                   c.nombre AS cliente_nombre, c.direccion, c.telefono
            FROM facturas f
            JOIN clientes c ON f.cliente_id = c.id AND c.tenant_id = f.tenant_id
            WHERE f.id = ? AND f.tenant_id = ?
        `,
            [id, tenantId]
        );

        if (facturas.length === 0) {
            return null;
        }

        const factura = facturas[0];
        const [productos] = await db.query(
            `
            SELECT d.id, d.combo_id, d.cantidad, d.precio_unitario, d.unidad_medida, d.subtotal,
                   d.base_gravable, d.tasa_impuesto, d.valor_impuesto,
                   COALESCE(p.nombre, s.nombre, cb.nombre) as nombre,
                   d.es_servicio
            FROM detalle_factura d
            JOIN facturas fx ON fx.id = d.factura_id
            LEFT JOIN productos p ON d.producto_id = p.id AND p.tenant_id = fx.tenant_id
            LEFT JOIN servicios s ON d.servicio_id = s.id AND s.tenant_id = fx.tenant_id
            LEFT JOIN combos cb ON d.combo_id = cb.id AND cb.tenant_id = fx.tenant_id
            WHERE d.factura_id = ?
        `,
            [id]
        );
        const idsCombo = productos.filter(p => p.combo_id).map(p => p.id);
        const [combosSel] =
            idsCombo.length > 0
                ? await db.query(
                      `SELECT detalle_factura_id, producto_nombre, cantidad
                       FROM detalle_factura_combo_selecciones WHERE detalle_factura_id IN (?) ORDER BY id`,
                      [idsCombo]
                  )
                : [[]];

        const abonos = await PedidoAbonoRepository.findByFactura(id);
        const bonosRedimidos = await BonoRepository.findRedencionesByFactura(id, tenantId);
        const pagosPorProducto = await PedidoItemPagoRepository.findByFactura(id, tenantId);

        return {
            factura: {
                id: factura.id,
                numero: factura.numero !== null && factura.numero !== undefined ? factura.numero : factura.id,
                fecha: factura.fecha,
                fechaISO: toFechaISOUtc(factura.fecha),
                total: Number.parseFloat(factura.total || 0),
                subtotal: Number.parseFloat(factura.subtotal || 0),
                descuento: Number.parseFloat(factura.descuento || 0),
                total_impuestos: Number.parseFloat(factura.total_impuestos || 0),
                forma_pago: factura.forma_pago,
                monto_efectivo: Number.parseFloat(factura.monto_efectivo || 0),
                monto_transferencia: Number.parseFloat(factura.monto_transferencia || 0),
                monto_bono: Number.parseFloat(factura.monto_bono || 0),
                efectivo_recibido:
                    factura.efectivo_recibido !== null ? Number.parseFloat(factura.efectivo_recibido) : null,
                propina: Number.parseFloat(factura.propina || 0)
            },
            abonos: abonos.map(a => ({
                monto: Number.parseFloat(a.monto || 0),
                forma_pago: a.forma_pago,
                nota: a.nota || null,
                usuario_nombre: a.usuario_nombre || null,
                created_at: a.created_at
            })),
            bonos_redimidos: bonosRedimidos.map(b => ({
                monto: Number.parseFloat(b.monto || 0),
                codigo: b.codigo,
                usuario_nombre: b.usuario_nombre || null,
                created_at: b.created_at
            })),
            pagos_por_producto: pagosPorProducto.map(p => ({
                monto: Number.parseFloat(p.monto || 0),
                cantidad: Number.parseFloat(p.cantidad || 0),
                forma_pago: p.forma_pago,
                producto_nombre: p.producto_nombre || 'Producto',
                usuario_nombre: p.usuario_nombre || null,
                created_at: p.created_at
            })),
            cliente: {
                nombre: factura.cliente_nombre || '',
                direccion: factura.direccion || '',
                telefono: factura.telefono || ''
            },
            productos: productos.map(p => ({
                nombre: p.nombre || '',
                cantidad: Number.parseFloat(p.cantidad || 0),
                unidad: p.unidad_medida || (p.es_servicio ? 'SVG' : ''),
                precio: Number.parseFloat(p.precio_unitario || 0),
                subtotal: Number.parseFloat(p.subtotal || 0),
                base_gravable: Number.parseFloat(p.base_gravable || 0),
                tasa_impuesto: Number.parseFloat(p.tasa_impuesto || 0),
                valor_impuesto: Number.parseFloat(p.valor_impuesto || 0),
                es_servicio: Boolean(p.es_servicio),
                incluye: combosSel
                    .filter(c => c.detalle_factura_id === p.id)
                    .map(c => ({ nombre: c.producto_nombre, cantidad: Number.parseFloat(c.cantidad || 0) }))
            }))
        };
    }

    static async deleteById(facturaId) {
        const connection = await db.getConnection();
        try {
            await connection.query('DELETE FROM detalle_factura WHERE factura_id = ?', [facturaId]);
            const [result] = await connection.query('DELETE FROM facturas WHERE id = ?', [facturaId]);
            return { deleted: result.affectedRows > 0 };
        } finally {
            connection.release();
        }
    }

    static async getEditableById(facturaId) {
        const [rows] = await db.query(
            `SELECT f.id, f.tenant_id, f.numero, f.cliente_id, f.forma_pago, f.total, f.propina,
                    f.monto_efectivo, f.monto_transferencia,
                    DATE_FORMAT(${SQL_COLOMBIA.aColombia('f.fecha')}, '%Y-%m-%dT%H:%i') AS fecha,
                    c.nombre AS cliente_nombre, t.nombre AS tenant_nombre
             FROM facturas f
             JOIN tenants t ON f.tenant_id = t.id
             LEFT JOIN clientes c ON f.cliente_id = c.id AND c.tenant_id = f.tenant_id
             WHERE f.id = ?`,
            [facturaId]
        );
        return rows[0] || null;
    }

    static async updateAdmin(facturaId, data) {
        const [facturas] = await db.query('SELECT tenant_id FROM facturas WHERE id = ?', [facturaId]);
        if (facturas.length === 0) {
            return { updated: false };
        }
        const tenantId = facturas[0].tenant_id;

        let clienteId = null;
        const nombreCliente = (data.cliente_nombre || '').trim();
        if (nombreCliente) {
            const [existing] = await db.query('SELECT id FROM clientes WHERE tenant_id = ? AND nombre = ? LIMIT 1', [
                tenantId,
                nombreCliente
            ]);
            clienteId =
                existing.length > 0
                    ? existing[0].id
                    : (
                          await db.query('INSERT INTO clientes (tenant_id, nombre) VALUES (?, ?)', [
                              tenantId,
                              nombreCliente
                          ])
                      )[0].insertId;
        }

        const [result] = await db.query(
            `UPDATE facturas SET cliente_id = COALESCE(?, cliente_id), forma_pago = ?, total = ?, propina = ?,
                    fecha = ${SQL_COLOMBIA.aUtc()}, monto_efectivo = ?, monto_transferencia = ? WHERE id = ?`,
            [
                clienteId,
                data.forma_pago,
                data.total,
                data.propina,
                data.fecha,
                data.montoEfectivo,
                data.montoTransferencia,
                facturaId
            ]
        );
        return { updated: result.affectedRows > 0 };
    }

    static async findParaEditar(facturaId, tenantId) {
        const [rows] = await db.query(
            `SELECT f.id, f.numero, f.cliente_id, c.nombre AS cliente_nombre,
                    f.total, f.forma_pago, f.monto_efectivo, f.monto_transferencia, f.monto_bono, f.efectivo_recibido,
                    f.caja_sesion_id, cs.estado AS estado_caja,
                    (SELECT COUNT(*) FROM facturas_electronicas fe WHERE fe.factura_id = f.id) AS tiene_fe
             FROM facturas f
             LEFT JOIN clientes c ON c.id = f.cliente_id AND c.tenant_id = f.tenant_id
             LEFT JOIN caja_sesiones cs ON cs.id = f.caja_sesion_id AND cs.tenant_id = f.tenant_id
             WHERE f.id = ? AND f.tenant_id = ?`,
            [facturaId, tenantId]
        );
        return rows[0] || null;
    }

    static async updatePago(facturaId, tenantId, { formaPago, montoEfectivo, montoTransferencia, efectivoRecibido }) {
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            const [rows] = await conn.query(
                `SELECT f.caja_sesion_id FROM facturas f WHERE f.id = ? AND f.tenant_id = ? FOR UPDATE`,
                [facturaId, tenantId]
            );
            if (rows.length === 0) {
                await conn.rollback();
                return { updated: false, motivo: 'NO_ENCONTRADA' };
            }
            if (rows[0].caja_sesion_id) {
                const [turno] = await conn.query(
                    `SELECT estado FROM caja_sesiones WHERE id = ? AND tenant_id = ? LOCK IN SHARE MODE`,
                    [rows[0].caja_sesion_id, tenantId]
                );
                if (turno.length === 0 || turno[0].estado !== 'abierta') {
                    await conn.rollback();
                    return { updated: false, motivo: 'TURNO_CERRADO' };
                }
            }
            const [result] = await conn.query(
                `UPDATE facturas SET forma_pago = ?, monto_efectivo = ?, monto_transferencia = ?, efectivo_recibido = ?
                 WHERE id = ? AND tenant_id = ?
                   AND NOT EXISTS (SELECT 1 FROM facturas_electronicas fe WHERE fe.factura_id = facturas.id)`,
                [formaPago, montoEfectivo, montoTransferencia, efectivoRecibido, facturaId, tenantId]
            );
            if (result.affectedRows === 0) {
                await conn.rollback();
                return { updated: false, motivo: 'FACTURA_ELECTRONICA' };
            }
            await conn.commit();
            return { updated: true };
        } catch (error) {
            await conn.rollback();
            throw error;
        } finally {
            conn.release();
        }
    }

    static async updateCliente(facturaId, tenantId, clienteId) {
        const [result] = await db.query(
            `UPDATE facturas SET cliente_id = ?
             WHERE id = ? AND tenant_id = ?
               AND NOT EXISTS (SELECT 1 FROM facturas_electronicas fe WHERE fe.factura_id = facturas.id)`,
            [clienteId, facturaId, tenantId]
        );
        return result.affectedRows > 0;
    }
}

module.exports = FacturaConsultaEdicionRepository;
