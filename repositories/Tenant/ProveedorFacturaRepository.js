const db = require('../../config/database');
const { toFechaDia } = require('../../utils/dateHelpers');
const ProveedorFacturaItemRepository = require('./ProveedorFacturaItemRepository');

class ProveedorFacturaRepository {
    /**
     * Listar facturas de un proveedor (sin el contenido del archivo por rendimiento)
     */
    static async findAllByProveedor(tenantId, proveedorId) {
        const sql = `SELECT id, tenant_id, proveedor_id, numero_factura, fecha_emision, fecha_vencimiento,
                           monto_total, estado, fecha_pago, metodo_pago, archivo_nombre, archivo_tipo, archivo_size, notas, created_at
                    FROM proveedor_facturas
                    WHERE tenant_id = ? AND proveedor_id = ?
                    ORDER BY created_at DESC`;
        const [rows] = await db.query(sql, [tenantId, proveedorId]);
        return rows;
    }

    /**
     * Obtener una factura específica con su contenido (para descarga/visualización)
     */
    static async findById(id, tenantId) {
        const sql = `SELECT * FROM proveedor_facturas WHERE id = ? AND tenant_id = ?`;
        const [rows] = await db.query(sql, [id, tenantId]);
        return rows[0] || null;
    }

    static async create(tenantId, data) {
        const {
            proveedor_id,
            numero_factura,
            fecha_emision,
            fecha_vencimiento,
            monto_total,
            archivo_nombre,
            archivo_contenido,
            archivo_key,
            archivo_tipo,
            archivo_size,
            notas,
            items
        } = data;

        // El archivo vive en R2 (archivo_key) o, si R2 no está configurado, dentro de la base (archivo_contenido).
        const sql = `INSERT INTO proveedor_facturas
                    (tenant_id, proveedor_id, numero_factura, fecha_emision, fecha_vencimiento, monto_total,
                     archivo_nombre, archivo_contenido, archivo_key, archivo_tipo, archivo_size, notas)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

        const parametros = [
            tenantId,
            proveedor_id,
            numero_factura || null,
            fecha_emision || null,
            fecha_vencimiento || null,
            Number.parseFloat(monto_total) || 0,
            archivo_nombre,
            archivo_contenido || null,
            archivo_key || null,
            archivo_tipo,
            archivo_size,
            notas || null
        ];

        if (!items || items.length === 0) {
            const [result] = await db.query(sql, parametros);
            return result.insertId;
        }

        // Con ítems, la factura y su detalle se guardan juntos: si falla uno, no queda ninguno.
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            const [result] = await conn.query(sql, parametros);
            await ProveedorFacturaItemRepository.insertarLote(conn, tenantId, result.insertId, proveedor_id, items);
            await conn.commit();
            return result.insertId;
        } catch (error) {
            await conn.rollback();
            throw error;
        } finally {
            conn.release();
        }
    }

    /** Solo la ruta del archivo en R2 (sin cargar la copia de la base, que puede pesar hasta 2 MB). */
    static async findArchivoKey(id, tenantId) {
        const [rows] = await db.query('SELECT archivo_key FROM proveedor_facturas WHERE id = ? AND tenant_id = ?', [
            id,
            tenantId
        ]);
        return rows[0]?.archivo_key || null;
    }

    /** Rutas en R2 de TODAS las facturas de un proveedor (para limpiar los archivos al borrarlo). */
    static async findArchivoKeysPorProveedor(proveedorId, tenantId) {
        const [rows] = await db.query(
            'SELECT archivo_key FROM proveedor_facturas WHERE proveedor_id = ? AND tenant_id = ? AND archivo_key IS NOT NULL',
            [proveedorId, tenantId]
        );
        return rows.map(r => r.archivo_key);
    }

    /** @param {string|null} metodoPago - ya validado por el servicio; null si no se indicó */
    static async marcarComoPagada(id, tenantId, metodoPago = null) {
        const sql = `UPDATE proveedor_facturas SET estado = 'pagada', fecha_pago = CURDATE(), metodo_pago = ?
                    WHERE id = ? AND tenant_id = ? AND estado = 'pendiente'`;
        const [result] = await db.query(sql, [metodoPago, id, tenantId]);
        return result.affectedRows > 0;
    }

    /** Facturas pendientes de pago de todo el tenant, para el panel de Finanzas. */
    static async findPendientes(tenantId) {
        const sql = `SELECT pf.id, pf.numero_factura, pf.fecha_vencimiento, pf.monto_total, pf.proveedor_id,
                           p.nombre AS proveedor_nombre
                    FROM proveedor_facturas pf
                    JOIN proveedores p ON p.id = pf.proveedor_id
                    WHERE pf.tenant_id = ? AND pf.estado = 'pendiente'
                    ORDER BY (pf.fecha_vencimiento IS NULL), pf.fecha_vencimiento ASC`;
        const [rows] = await db.query(sql, [tenantId]);
        return rows;
    }

    /** Suma de facturas de proveedor emitidas dentro de un rango de días (fecha_emision), para Finanzas. */
    static async sumaPorPeriodo(tenantId, desdeDia, hastaDia) {
        const sql = `SELECT COALESCE(SUM(monto_total), 0) AS total
                    FROM proveedor_facturas
                    WHERE tenant_id = ? AND fecha_emision BETWEEN ? AND ?`;
        const [[row]] = await db.query(sql, [tenantId, desdeDia, hastaDia]);
        return Number.parseFloat(row.total) || 0;
    }

    /** Facturas de proveedor por día de emisión (fecha real de la factura), para la gráfica de Finanzas. */
    static async sumaPorDia(tenantId, desdeDia, hastaDia) {
        const sql = `SELECT fecha_emision AS dia, COALESCE(SUM(monto_total), 0) AS total
                    FROM proveedor_facturas
                    WHERE tenant_id = ? AND fecha_emision BETWEEN ? AND ?
                    GROUP BY fecha_emision`;
        const [rows] = await db.query(sql, [tenantId, desdeDia, hastaDia]);
        return rows.map(r => ({ dia: toFechaDia(r.dia), total: Number.parseFloat(r.total) || 0 }));
    }

    /**
     * Factura ya registrada que podría ser la misma. Con número: mismo proveedor y mismo número (sin espacios ni
     * mayúsculas). Sin número: mismo proveedor, fecha de emisión y monto. Devuelve la más antigua o null.
     */
    static async buscarDuplicada(tenantId, { proveedorId, numeroNormalizado, fechaEmision, montoTotal }) {
        let sql;
        let params;
        if (numeroNormalizado) {
            sql = `SELECT id, numero_factura, fecha_emision, monto_total, estado, created_at
                   FROM proveedor_facturas
                   WHERE tenant_id = ? AND proveedor_id = ?
                     AND UPPER(REPLACE(numero_factura, ' ', '')) = ?
                   ORDER BY id ASC LIMIT 1`;
            params = [tenantId, proveedorId, numeroNormalizado];
        } else {
            sql = `SELECT id, numero_factura, fecha_emision, monto_total, estado, created_at
                   FROM proveedor_facturas
                   WHERE tenant_id = ? AND proveedor_id = ? AND fecha_emision = ? AND monto_total = ?
                   ORDER BY id ASC LIMIT 1`;
            params = [tenantId, proveedorId, fechaEmision, montoTotal];
        }
        const [rows] = await db.query(sql, params);
        const f = rows[0];
        return f ? { ...f, fecha_emision: f.fecha_emision ? toFechaDia(f.fecha_emision) : null } : null;
    }

    static async delete(id, tenantId) {
        const sql = `DELETE FROM proveedor_facturas WHERE id = ? AND tenant_id = ?`;
        const [result] = await db.query(sql, [id, tenantId]);
        return result;
    }
}

module.exports = ProveedorFacturaRepository;
