const TenantService = require('../../../../services/Admin/TenantService');
const RealtimeEvents = require('../../../../services/Shared/RealtimeEvents');
const logger = require('../../../../utils/logger');

class DashboardController {
    // GET /admin/dashboard
    static async index(req, res) {
        try {
            const stats = await TenantService.getDashboardStats();
            res.render('admin/dashboard', {
                user: req.user,
                stats
            });
        } catch (error) {
            logger.error('Error al cargar dashboard superadmin:', { error: error.message });
            res.status(500).render('errors/internal', { error });
        }
    }

    // GET /admin/dashboard/live-stats
    static async getLiveStats(req, res) {
        try {
            const stats = await TenantService.getLiveStats();
            res.json({
                ok: true,
                ...stats
            });
        } catch (error) {
            logger.error('Error en live-stats:', { error: error.message });
            res.status(500).json({ ok: false, error: 'Error al obtener estadísticas en vivo' });
        }
    }

    // GET /admin/dashboard/live-stream (SSE)
    static liveStream(req, res) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();

        const send = payload => {
            res.write(`data: ${JSON.stringify(payload)}\n\n`);
            if (typeof res.flush === 'function') {
                res.flush();
            }
        };

        const onVenta = () => send({ event: 'ventaRegistrada' });
        RealtimeEvents.on('ventaRegistrada', onVenta);

        const keepAlive = setInterval(() => {
            res.write(': keepalive\n\n');
            if (typeof res.flush === 'function') {
                res.flush();
            }
        }, 30000);

        let cleaned = false;
        const cleanup = () => {
            if (cleaned) {
                return;
            }
            cleaned = true;
            RealtimeEvents.removeListener('ventaRegistrada', onVenta);
            clearInterval(keepAlive);
        };
        req.on('close', cleanup);
        res.on('close', cleanup);

        send({ event: 'connected' });
    }
}

module.exports = DashboardController;
