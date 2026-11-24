const db = require('../../config/database');
const { toFechaDia } = require('../../utils/dateHelpers');

/**
 * Ítems (líneas) de las facturas de proveedor. Solo historial de compras: sin relación con insumos ni inventario.
 */
class ProveedorFacturaItemRepository {
    /**
     * Inserta los ítems de una factura. Recibe la conexión de la transacción de la factura para que se guarden juntos.
     * @param {{query: Function}} executor - conexión de la transacción (o el pool)
     */
    static async insertarLote(executor, tenantId, facturaId, proveedorId, items) {
        if (!items || items.length === 0) {
            return;
        }
        const valores = items.map(it => [
            tenantId,
            facturaId,
            proveedorId,
            it.linea,
            it.descripcion,
            it.descripcion_clave,
            it.cantidad,
            it.unidad,
            it.valor_unitario,
            it.valor_total
        ]);
        await executor.query(
            `INSERT INTO proveedor_factura_items
                (tenant_id, factura_id, proveedor_id, linea, descripcion, descripcion_clave, cantidad, unidad,
                 valor_unitario, valor_total)
             VALUES ?`,
            [valores]
        );
    }

    /** Ítems de una factura, en el orden en que se escribieron. */
    static async findByFactura(facturaId, tenantId) {
        const [rows] = await db.query(
            `SELECT id, linea, descripcion, descripcion_clave, cantidad, unidad, valor_unitario, valor_total
             FROM proveedor_factura_items
             WHERE factura_id = ? AND tenant_id = ?
             ORDER BY linea ASC, id ASC`,
            [facturaId, tenantId]
        );
        return rows;
    }

    /**
     * Todas las compras de un proveedor, de la más reciente a la más antigua (la fecha es la de emisión de la factura;
     * si no tiene, la de registro). El servicio las agrupa por ítem. `limite` acota proveedores con mucho histórico.
     */
    static async findByProveedor(tenantId, proveedorId, limite = 5000) {
        const [rows] = await db.query(
            `SELECT i.id, i.factura_id, i.descripcion, i.descripcion_clave, i.cantidad, i.unidad,
                    i.valor_unitario, i.valor_total,
                    f.numero_factura, f.fecha_emision, f.created_at
             FROM proveedor_factura_items i
             JOIN proveedor_facturas f ON f.id = i.factura_id AND f.tenant_id = i.tenant_id
             WHERE i.tenant_id = ? AND i.proveedor_id = ?
             ORDER BY COALESCE(f.fecha_emision, DATE(f.created_at)) DESC, i.factura_id DESC, i.linea ASC
             LIMIT ?`,
            [tenantId, proveedorId, limite]
        );
        return rows.map(r => ({
            ...r,
            fecha: r.fecha_emision ? toFechaDia(r.fecha_emision) : toFechaDia(r.created_at)
        }));
    }
}

module.exports = ProveedorFacturaItemRepository;
