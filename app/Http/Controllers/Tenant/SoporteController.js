const SoporteService = require('../../../../services/Shared/SoporteService');
const logger = require('../../../../utils/logger');

class SoporteController {
    static async index(req, res) {
        try {
            const tickets = await SoporteService.listarPorUsuario(req.tenant.id, req.user.id);

            res.render('soporte/index', {
                tenant: req.tenant,
                user: req.user,
                tickets,
                path: '/soporte'
            });
        } catch (error) {
            logger.error('Error cargando soporte', { error: error.message });
            res.status(500).render('errors/internal', { error: { message: 'Error cargando soporte' } });
        }
    }

    static async enviar(req, res) {
        try {
            const { tipo, descripcion } = req.body;

            await SoporteService.crearTicket({
                tenant: req.tenant,
                user: req.user,
                tipo,
                descripcion
            });

            res.json({ success: true, message: 'Ticket de soporte enviado correctamente. Te contactaremos pronto.' });
        } catch (error) {
            logger.error('Error enviando ticket de soporte', { error: error.message });
            res.status(500).json({ success: false, message: 'Error al enviar el ticket' });
        }
    }
}

module.exports = SoporteController;
