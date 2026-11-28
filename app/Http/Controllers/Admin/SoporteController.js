const SoporteService = require('../../../../services/Shared/SoporteService');
const logger = require('../../../../utils/logger');

class SoporteAdminController {
    static async index(req, res) {
        try {
            const tickets = await SoporteService.listarTodosAdmin();

            res.render('admin/soporte/index', {
                user: req.user,
                tickets,
                title: 'Soporte Técnico',
                path: '/admin/soporte'
            });
        } catch (error) {
            logger.error('Error listando soporte admin:', { error: error.message });
            res.status(500).render('errors/internal', { error: { message: 'Error cargando tickets de soporte' } });
        }
    }

    static async cambiarEstado(req, res) {
        try {
            const { id } = req.params;
            const { estado } = req.body;

            await SoporteService.cambiarEstado(id, estado);

            res.json({ success: true, message: 'Estado actualizado correctamente' });
        } catch (error) {
            logger.error('Error cambiando estado de ticket:', { error: error.message });
            res.status(500).json({ success: false, message: 'Error al actualizar el estado del ticket' });
        }
    }

    static async responder(req, res) {
        try {
            const { id } = req.params;
            const { respuesta } = req.body;

            await SoporteService.responderTicket(id, respuesta);

            res.json({ success: true, message: 'Respuesta guardada y enviada correctamente' });
        } catch (error) {
            logger.error('Error respondiendo ticket:', { error: error.message });
            res.status(500).json({ success: false, message: 'Error al responder el ticket de soporte' });
        }
    }
}

module.exports = SoporteAdminController;
