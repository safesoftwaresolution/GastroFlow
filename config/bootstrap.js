const cron = require('node-cron');
const ReporteMensualService = require('../services/Tenant/ReporteMensualService');
const FacturacionElectronicaWorkerService = require('../services/Tenant/FacturacionElectronicaWorkerService');
const JobWorkerService = require('../services/Shared/JobWorkerService');
const DesktopSyncService = require('../services/Shared/DesktopSyncService');
const SuscripcionService = require('../services/Admin/SuscripcionService');
const AlertasService = require('../services/Tenant/AlertasService');
const TemporadaService = require('../services/Tenant/TemporadaService');
const redisBus = require('../services/Shared/RedisBus');
const { esUltimoDiaDelMes, ZONA_COLOMBIA } = require('../utils/dateHelpers');

const runBackgroundJobs = async () => {
    try {
        // Se evalúa todos los días a las 23:50 HORA DE COLOMBIA para ver si es el último día del mes. Sin la zona
        // explícita corría a las 23:50 UTC (6:50 p. m. en Bogotá) y las ventas de la noche quedaban fuera del reporte.
        // Con N réplicas en Railway, el lock distribuido asegura que el cierre mensual se ejecute una sola vez.
        cron.schedule(
            '50 23 * * *',
            async () => {
                if (esUltimoDiaDelMes()) {
                    await redisBus.withLock(
                        'cron:cierre_mensual',
                        300,
                        async () => {
                            // eslint-disable-next-line no-console
                            console.log(
                                '--- CRON: Último día del mes detectado. Iniciando envío de reportes mensuales ---'
                            );
                            try {
                                await ReporteMensualService.procesarCierreMensual({ finDeMes: true });
                            } catch (err) {
                                // eslint-disable-next-line no-console
                                console.error('Error en cron de cierre mensual:', err.message);
                            }
                        },
                        // fallbackSinLock: este cron no se repite, así que omitirlo con Redis caído perdería el reporte
                        // del mes. A cambio, con varias réplicas y Redis caído el correo podría llegar duplicado.
                        { holdForTtl: true, fallbackSinLock: true }
                    );
                }
            },
            { timezone: ZONA_COLOMBIA }
        );

        // Worker de emisión de facturación electrónica (Factus): procesa la cola cada minuto.
        // Cada fila se reserva atómicamente en BD antes de emitir, por lo que permite fallbackSinLock
        // y renueva su lock en Redis si un lote tarda más de 55s.
        cron.schedule('* * * * *', async () => {
            await redisBus.withLock(
                'cron:facturacion_electronica',
                55,
                async () => {
                    await FacturacionElectronicaWorkerService.procesarPendientes();
                },
                { fallbackSinLock: true, autoRenew: true }
            );
        });

        // Worker de job_queue genérico (PDF pesados, email): procesa cada 15s para que
        // el usuario no espere demasiado por algo que antes era síncrono en el request.
        // Cada job se reclama atómicamente en BD (WHERE estado = 'pendiente') y renueva el lock si tarda >14s.
        cron.schedule('*/15 * * * * *', async () => {
            await redisBus.withLock(
                'cron:job_queue',
                14,
                async () => {
                    await JobWorkerService.procesarPendientes();
                },
                { fallbackSinLock: true, autoRenew: true }
            );
        });

        // Ciclo de sync del prototipo de escritorio: no-op en producción normal
        // (DesktopSyncService.runCycle sale de inmediato si SYNC_API_URL no está
        // seteado). Solo hace algo cuando este proceso es el server.js local de
        // Electron.
        cron.schedule('*/15 * * * * *', () => {
            DesktopSyncService.runCycle();
        });

        // Cobro recurrente de suscripciones (Wompi): 8:00am hora Bogotá (13:00 UTC).
        // Nunca toca tenants sin tarjeta registrada (wompi_payment_source_id NULL) --
        // ver SuscripcionService.procesarCobrosDiarios para la regla de seguridad.
        cron.schedule('0 13 * * *', async () => {
            await redisBus.withLock(
                'cron:cobros_suscripciones',
                300,
                async () => {
                    try {
                        await SuscripcionService.reconciliarPendientes();
                        await SuscripcionService.procesarCobrosDiarios();
                    } catch (err) {
                        // eslint-disable-next-line no-console
                        console.error('Error en cron de cobro de suscripciones:', err.message);
                    }
                },
                { holdForTtl: true }
            );
        });

        // Alertas proactivas (stock bajo, caída de ventas, mesas sin facturar):
        // cada 30 min. Cada tenant tiene su propio cooldown (evita spam) y la
        // caída de ventas solo se evalúa después de cierta hora (ver AlertasService).
        cron.schedule('*/30 * * * *', async () => {
            await redisBus.withLock(
                'cron:alertas_proactivas',
                120,
                async () => {
                    try {
                        await AlertasService.evaluarTodosLosTenants();
                    } catch (err) {
                        // eslint-disable-next-line no-console
                        console.error('Error en cron de alertas proactivas:', err.message);
                    }
                },
                { holdForTtl: true }
            );
        });

        // Vigencia de productos/combos de temporada: a las 00:05 hora Colombia pone disponible/no disponible a los
        // que cambiaron de estado ese día. También al arrancar, por si el servidor estuvo apagado a medianoche.
        const aplicarVigencias = async () => {
            await redisBus.withLock(
                'cron:vigencias_temporada',
                60,
                async () => {
                    try {
                        const n = await TemporadaService.aplicarVigenciasTodos();
                        if (n > 0) {
                            // eslint-disable-next-line no-console
                            console.log(`--- CRON: vigencia de temporada aplicada a ${n} producto(s) ---`);
                        }
                    } catch (err) {
                        // eslint-disable-next-line no-console
                        console.error('Error aplicando vigencia de temporada:', err.message);
                    }
                },
                { holdForTtl: true, fallbackSinLock: true }
            );
        };
        cron.schedule('5 0 * * *', aplicarVigencias, { timezone: ZONA_COLOMBIA });
        aplicarVigencias();

        // eslint-disable-next-line no-console
        console.log('--- Cron jobs iniciados exitosamente ---');
    } catch (cronErr) {
        // eslint-disable-next-line no-console
        console.error('Error iniciando cron jobs:', cronErr.message);
    }
};

module.exports = { runBackgroundJobs };
