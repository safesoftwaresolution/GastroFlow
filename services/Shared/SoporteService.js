const SoporteRepository = require('../../repositories/Shared/SoporteRepository');
const JobQueueRepository = require('../../repositories/Shared/JobQueueRepository');
const logger = require('../../utils/logger');

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#x27;');
}

class SoporteService {
    static escapeHtml(str) {
        return escapeHtml(str);
    }

    static async listarTodosAdmin() {
        return SoporteRepository.listAllWithDetails();
    }

    static async listarPorUsuario(tenantId, usuarioId) {
        return SoporteRepository.listByTenantAndUser(tenantId, usuarioId);
    }

    static async cambiarEstado(id, estado) {
        return SoporteRepository.updateEstado(id, estado);
    }

    static async crearTicket({ tenant, user, tipo, descripcion }) {
        const tenantId = tenant.id;
        const usuarioId = user.id;

        const ticketId = await SoporteRepository.create({
            tenantId,
            usuarioId,
            tipo,
            descripcion
        });

        const adminEmail = process.env.ADMIN_EMAIL || process.env.SMTP_USER || 'admin@sistema-restaurante.com';
        const htmlEmail = `
            <h2>Nuevo Ticket de Soporte</h2>
            <p><strong>Tenant:</strong> ${escapeHtml(tenant.nombre)} (ID: ${tenantId})</p>
            <p><strong>Usuario:</strong> ${escapeHtml(user.nombre_completo || user.username)} (ID: ${usuarioId})</p>
            <p><strong>Tipo:</strong> ${escapeHtml(tipo)}</p>
            <p><strong>Descripción:</strong></p>
            <blockquote style="background: #f9f9f9; padding: 15px; border-left: 5px solid #007bff;">${escapeHtml(descripcion)}</blockquote>
            <p>Inicia sesión en el panel SuperAdmin para responder.</p>
        `;

        try {
            await JobQueueRepository.encolar(
                'email_soporte',
                {
                    to: adminEmail,
                    subject: `Nuevo Ticket: [${String(tipo || '').toUpperCase()}] de ${tenant.nombre}`,
                    html: htmlEmail
                },
                tenantId
            );
        } catch (mailError) {
            logger.warn('Error encolando email de soporte (el ticket se guardó)', { error: mailError.message });
        }

        return ticketId;
    }

    static async responderTicket(id, respuesta) {
        await SoporteRepository.saveRespuestaAdmin(id, respuesta);

        const ticket = await SoporteRepository.findWithUserById(id);
        if (ticket && ticket.email) {
            const htmlEmail = `
                <h2>Actualización en tu caso de Soporte #${escapeHtml(id)}</h2>
                <p>Hola ${escapeHtml(ticket.nombre_completo)},</p>
                <p>El administrador ha respondido a tu ticket de soporte.</p>
                <hr>
                <p><strong>Tu Ticket:</strong> ${escapeHtml(ticket.descripcion)}</p>
                <blockquote style="background: #e8f4f8; padding: 15px; border-left: 5px solid #17a2b8;">
                    <p><strong>Respuesta de Soporte:</strong></p>
                    ${escapeHtml(respuesta)}
                </blockquote>
                <p>El ticket ha sido marcado como "Resuelto". Si tienes más dudas puedes abrir otro ticket desde el panel.</p>
            `;

            try {
                await JobQueueRepository.encolar('email_soporte', {
                    to: ticket.email,
                    subject: `Respuesta de Soporte - Ticket #${id}`,
                    html: htmlEmail
                });
            } catch (mailError) {
                logger.warn('Error encolando email al usuario:', { error: mailError.message });
            }
        }
    }
}

module.exports = SoporteService;
