/**
 * AsistenteRepository - Consultas de solo lectura que necesita el asistente Chef.
 * Todo va acotado por tenant_id: el asistente nunca lee filas de otro restaurante.
 */

const db = require('../../config/database');

class AsistenteRepository {
    /**
     * Mesas del tenant con el dato mínimo para resolver lo que dice el usuario.
     * @param {number} tenantId
     * @returns {Promise<Array<{id:number, numero:string, descripcion:string|null, tipo:string, estado:string}>>}
     */
    static async listarMesas(tenantId) {
        const [mesas] = await db.query(
            `SELECT id, numero, descripcion, tipo, estado
             FROM mesas
             WHERE tenant_id = ?
             ORDER BY CAST(numero AS UNSIGNED), numero`,
            [tenantId]
        );
        return mesas;
    }

    /**
     * Solo las mesas del salón (`tipo = 'fisica'`). Las filas `virtual` (POS-n del POS, WA-xxxx de WhatsApp) son
     * una por pedido, se reutilizan y nunca se borran: contarlas da un total inflado ("11 mesas" en un local de 4).
     * @param {number} tenantId
     * @returns {Promise<Array<{id:number, numero:string, descripcion:string|null, tipo:string, estado:string}>>}
     */
    static async listarMesasFisicas(tenantId) {
        const [mesas] = await db.query(
            `SELECT id, numero, descripcion, tipo, estado
             FROM mesas
             WHERE tenant_id = ? AND tipo = 'fisica'
             ORDER BY CAST(numero AS UNSIGNED), numero`,
            [tenantId]
        );
        return mesas;
    }

    /**
     * Mesas ocupadas cuyo pedido abierto no tiene ningún item activo ni abonos (nada que perder al liberarlas).
     * Es solo la propuesta: al liberar, LiberarMesaService vuelve a revisar los items bajo bloqueo.
     * @param {number} tenantId
     * @returns {Promise<Array<{id:number, numero:string, descripcion:string|null, tipo:string, estado:string}>>}
     */
    static async mesasOcupadasSinItems(tenantId) {
        const [mesas] = await db.query(
            `SELECT m.id, m.numero, m.descripcion, m.tipo, m.estado
             FROM mesas m
             WHERE m.tenant_id = ? AND m.tipo = 'fisica' AND m.estado = 'ocupada'
               AND NOT EXISTS (
                   SELECT 1 FROM pedidos p
                   WHERE p.mesa_id = m.id AND p.tenant_id = m.tenant_id
                     AND p.estado NOT IN ('cerrado','cancelado')
                     AND (
                         EXISTS (SELECT 1 FROM pedido_items pi WHERE pi.pedido_id = p.id AND pi.estado <> 'cancelado')
                         OR EXISTS (SELECT 1 FROM pedido_abonos pa WHERE pa.pedido_id = p.id)
                     )
               )
             ORDER BY CAST(m.numero AS UNSIGNED), m.numero`,
            [tenantId]
        );
        return mesas;
    }

    /**
     * Total facturado por cada proveedor del tenant en un rango de días (fecha de emisión de la factura de
     * proveedor, igual que Finanzas), de mayor a menor. Solo agregados: nunca notas ni archivos de la factura.
     * @param {number} tenantId
     * @param {string} desde 'YYYY-MM-DD'
     * @param {string} hasta 'YYYY-MM-DD'
     * @param {number} limite
     * @returns {Promise<Array<{nombre:string, total:string|number, facturas:number}>>}
     */
    static async comprasPorProveedor(tenantId, desde, hasta, limite) {
        const [filas] = await db.query(
            `SELECT p.nombre AS nombre, COALESCE(SUM(pf.monto_total), 0) AS total, COUNT(*) AS facturas
             FROM proveedor_facturas pf
             INNER JOIN proveedores p ON p.id = pf.proveedor_id AND p.tenant_id = pf.tenant_id
             WHERE pf.tenant_id = ? AND pf.fecha_emision BETWEEN ? AND ?
             GROUP BY p.id, p.nombre
             ORDER BY total DESC
             LIMIT ?`,
            [tenantId, desde, hasta, limite]
        );
        return filas;
    }

    /**
     * Nombre configurado del asistente para el tenant, o null si no se ha personalizado.
     * @param {number} tenantId
     * @returns {Promise<string|null>}
     */
    static async nombreAsistente(tenantId) {
        const [rows] = await db.query('SELECT nombre FROM asistente_config WHERE tenant_id = ?', [tenantId]);
        return rows[0]?.nombre ?? null;
    }

    /**
     * Pedido vivo (no cerrado ni cancelado) de una mesa del tenant, o null.
     * @param {number} tenantId
     * @param {number} mesaId
     * @returns {Promise<{id:number, mesa_id:number, estado:string}|null>}
     */
    static async pedidoAbiertoDeMesa(tenantId, mesaId) {
        const [rows] = await db.query(
            `SELECT id, mesa_id, estado
             FROM pedidos
             WHERE mesa_id = ? AND tenant_id = ? AND estado NOT IN ('cerrado','cancelado')
             ORDER BY id DESC
             LIMIT 1`,
            [mesaId, tenantId]
        );
        return rows[0] || null;
    }

    /**
     * Item de pedido SOLO si su pedido pertenece al tenant (si no, null).
     * @param {number} tenantId
     * @param {number} itemId
     * @returns {Promise<{id:number, estado:string, pedido_id:number}|null>}
     */
    static async itemDelTenant(tenantId, itemId) {
        const [rows] = await db.query(
            `SELECT pi.id, pi.estado, pi.pedido_id
             FROM pedido_items pi
             INNER JOIN pedidos p ON p.id = pi.pedido_id
             WHERE pi.id = ? AND p.tenant_id = ?`,
            [itemId, tenantId]
        );
        return rows[0] || null;
    }
}

module.exports = AsistenteRepository;
