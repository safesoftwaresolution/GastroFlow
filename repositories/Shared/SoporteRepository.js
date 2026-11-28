const db = require('../../config/database');

class SoporteRepository {
    static async listAllWithDetails() {
        const [tickets] = await db.query(`
            SELECT t.*, u.nombre_completo as usuario_nombre, u.email as usuario_email, te.nombre as tenant_nombre
            FROM soporte_tickets t
            LEFT JOIN usuarios u ON t.usuario_id = u.id
            LEFT JOIN tenants te ON t.tenant_id = te.id
            ORDER BY t.estado ASC, t.created_at DESC
        `);
        return tickets;
    }

    static async listByTenantAndUser(tenantId, usuarioId) {
        const [tickets] = await db.query(
            `
            SELECT * FROM soporte_tickets
            WHERE tenant_id = ? AND usuario_id = ?
            ORDER BY created_at DESC
        `,
            [tenantId, usuarioId]
        );
        return tickets;
    }

    static async create({ tenantId, usuarioId, tipo, descripcion }) {
        const [result] = await db.query(
            `
            INSERT INTO soporte_tickets (tenant_id, usuario_id, tipo, descripcion, estado)
            VALUES (?, ?, ?, ?, 'abierto')
        `,
            [tenantId, usuarioId, tipo, descripcion]
        );
        return result.insertId;
    }

    static async updateEstado(id, estado) {
        const [result] = await db.query(
            `
            UPDATE soporte_tickets SET estado = ? WHERE id = ?
        `,
            [estado, id]
        );
        return result.affectedRows > 0;
    }

    static async saveRespuestaAdmin(id, respuesta) {
        const [result] = await db.query(
            `
            UPDATE soporte_tickets
            SET respuesta_admin = ?, estado = 'resuelto'
            WHERE id = ?
        `,
            [respuesta, id]
        );
        return result.affectedRows > 0;
    }

    static async findWithUserById(id) {
        const [rows] = await db.query(
            `
            SELECT t.*, u.email, u.nombre_completo
            FROM soporte_tickets t
            JOIN usuarios u ON t.usuario_id = u.id
            WHERE t.id = ?
        `,
            [id]
        );
        return rows[0] || null;
    }
}

module.exports = SoporteRepository;
