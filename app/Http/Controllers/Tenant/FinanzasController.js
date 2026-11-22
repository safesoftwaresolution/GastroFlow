const FinanzasService = require('../../../../services/Tenant/FinanzasService');
const TemaRepository = require('../../../../repositories/Shared/TemaRepository');
const { toFechaISOUtc, hoyColombia } = require('../../../../utils/dateHelpers');
const ParametroService = require('../../../../services/Shared/ParametroService');
const { facturasConfigurado } = require('../../../../services/Tenant/Asistente/llm');

class FinanzasController {
    /**
     * Vista principal del Dashboard Financiero
     */
    static async index(req, res) {
        try {
            const tenantId = req.tenant?.id;
            if (!tenantId) {
                return res
                    .status(403)
                    .render('errors/internal', { error: { message: 'Contexto de tenant no disponible' } });
            }

            const dias = Number.parseInt(req.query.dias, 10) || 30;
            const data = await FinanzasService.getDashboardData(tenantId, dias);

            // Obtener categorías para el modal de nuevo gasto
            const temaFin = await TemaRepository.findByName('CATEGORIAS DE FINANZAS', tenantId);
            let categorias = [];
            if (temaFin) {
                categorias = await ParametroService.getByTemaId(temaFin.id, tenantId);
            }

            res.render('finanzas/index', {
                user: req.user,
                tenant: req.tenant,
                resumen: data,
                categorias,
                dias,
                hoy: hoyColombia(),
                toFechaISOUtc,
                allowedByPlan: res.locals.allowedByPlan || {},
                // Sin clave de Groq no se ofrece «Escanear factura» (fallaría siempre).
                facturasScanDisponible: facturasConfigurado()
            });
        } catch (e) {
            console.error('Error finanzas:', e);
            res.status(500).render('errors/internal', { error: e });
        }
    }

    /**
     * Descarga el estado financiero del periodo en PDF
     */
    static async exportarPdf(req, res) {
        try {
            const dias = Number.parseInt(req.query.dias, 10) || 30;
            const buffer = await FinanzasService.generarPdfMensual(req.tenant, dias);
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', `attachment; filename="estado-financiero-${dias}dias.pdf"`);
            res.send(buffer);
        } catch (e) {
            console.error('Error exportando PDF de finanzas:', e);
            res.status(500).json({ error: 'No se pudo generar el PDF' });
        }
    }

    /**
     * API para obtener datos de gráficos
     */
    static async getChartData(req, res) {
        try {
            const tenantId = req.tenant?.id;
            const dias = Number.parseInt(req.query.dias, 10) || 30;
            const data = await FinanzasService.getDashboardData(tenantId, dias);
            res.json(data);
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    }

    /**
     * Registra un movimiento manual (ingreso/egreso) desde el modal "Nueva Operación Financiera"
     */
    static async registrarMovimiento(req, res) {
        try {
            const tenantId = req.tenant?.id;
            const { monto, motivo, categoria, tipo, metodo_pago, fecha } = req.body;
            const id = await FinanzasService.registrarMovimientoManual(tenantId, {
                monto,
                motivo,
                categoria,
                tipo,
                metodo_pago,
                fecha,
                usuario_id: req.user?.id
            });
            res.status(201).json({ id });
        } catch (e) {
            res.status(400).json({ error: e.message });
        }
    }
}

module.exports = FinanzasController;
