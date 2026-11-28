require('dotenv').config();
require('dns').setDefaultResultOrder('ipv4first'); // FUERZA IPv4 A NIVEL GLOBAL

const { validateEnv } = require('./config/env');
validateEnv();

// Sentry — debe inicializarse antes que cualquier otro require de la app
if (process.env.SENTRY_DSN) {
    const Sentry = require('@sentry/node');
    Sentry.init({
        dsn: process.env.SENTRY_DSN,
        environment: process.env.NODE_ENV || 'development',
        tracesSampleRate: process.env.NODE_ENV === 'production' ? 0.1 : 0
    });
}

const app = require('./app');
const db = require('./config/database');
const { createRequiredDirectories } = require('./config/setup');
const { runBackgroundJobs } = require('./config/bootstrap');
const RealtimeEvents = require('./services/Shared/RealtimeEvents');
const redisBus = require('./services/Shared/RedisBus');
const logger = require('./utils/logger');

const PORT = process.env.PORT || 3000;
// En modo escritorio (Electron) el servidor solo debe ser visible desde este equipo, no desde la LAN.
const HOST = process.env.HOST || '0.0.0.0';
const SHUTDOWN_TIMEOUT_MS = Number.parseInt(process.env.SHUTDOWN_TIMEOUT_MS, 10) || 10000;

let activeServer = null;
let shuttingDown = false;

async function startServer() {
    try {
        createRequiredDirectories();

        logger.info('Intentando conectar a la base de datos...');
        const connection = await db.getConnection();
        connection.release();
        logger.info('Conexión exitosa a la base de datos');

        const server = app.listen(PORT, HOST, async () => {
            logger.info(`Servidor iniciado`, { port: PORT, env: process.env.NODE_ENV || 'development' });
            await runBackgroundJobs();
        });
        activeServer = server;

        server.on('error', error => {
            const message =
                error.code === 'EADDRINUSE'
                    ? `Puerto ${PORT} en uso`
                    : `Error al iniciar el servidor: ${error.message}`;
            fatalExit(message, { port: PORT, error: error.message });
        });

        return server;
    } catch (err) {
        fatalExit('Error fatal al iniciar el sistema', { error: err.message, stack: err.stack });
    }
}

/**
 * Apagado controlado (Graceful Shutdown) ante SIGTERM / SIGINT (p. ej. deploy en Railway).
 * 1. Cierra conexiones SSE abiertas para que no retengan `server.close` indefinidamente.
 * 2. Deja de aceptar conexiones nuevas y espera a que terminen las peticiones HTTP en vuelo.
 * 3. Cierra RedisBus y el pool de MySQL antes de terminar el proceso.
 */
async function gracefulShutdown(signal, { exitProcess = true, timeoutMs = SHUTDOWN_TIMEOUT_MS } = {}) {
    if (shuttingDown) {
        return;
    }
    shuttingDown = true;
    logger.info(`Recibida señal ${signal}. Iniciando apagado controlado...`);

    const forceTimer = setTimeout(() => {
        logger.warn('Tiempo de espera de apagado agotado; forzando salida');
        if (exitProcess) {
            process.exit(1);
        }
    }, timeoutMs);
    if (typeof forceTimer.unref === 'function') {
        forceTimer.unref();
    }

    try {
        // Notificar a NotificationController para cerrar streams SSE activos
        RealtimeEvents.emit('serverShutdown');

        if (activeServer) {
            if (typeof activeServer.closeIdleConnections === 'function') {
                activeServer.closeIdleConnections();
            }
            await new Promise(resolve => {
                activeServer.close(() => resolve());
            });
            activeServer = null;
        }

        if (redisBus && typeof redisBus.close === 'function') {
            redisBus.close();
        }

        if (db && typeof db.end === 'function') {
            await db.end().catch(err => {
                logger.warn('Error cerrando pool de base de datos', { error: err.message });
            });
        }

        logger.info('Apagado controlado completado');
    } finally {
        clearTimeout(forceTimer);
        if (!exitProcess) {
            shuttingDown = false;
        }
    }

    if (exitProcess) {
        setTimeout(() => process.exit(0), 50).unref?.();
    }
}

// El transport de archivo de Winston escribe de forma asíncrona; llamar a
// process.exit() justo después de logger.error() puede matar el proceso antes
// de que la escritura llegue a disco (visto en el prototipo de escritorio,
// donde además no hay consola: el fallo de arranque quedaba completamente
// silencioso, sin log y sin salida visible). console.error queda como
// respaldo síncrono para estos casos fatales de arranque.
function fatalExit(message, meta) {
    // eslint-disable-next-line no-console
    console.error(message, meta);
    logger.error(message, meta);
    setTimeout(() => process.exit(1), 100);
}

process.on('uncaughtException', err => {
    fatalExit('Excepción no capturada', { error: err.message, stack: err.stack });
});

process.on('unhandledRejection', reason => {
    logger.error('Promesa rechazada sin manejar', { reason: String(reason) });
});

process.on('SIGTERM', () => {
    gracefulShutdown('SIGTERM');
});

process.on('SIGINT', () => {
    gracefulShutdown('SIGINT');
});

// Arrancar en entorno común o exportar app para tests
if (require.main === module && process.env.NODE_ENV !== 'test') {
    startServer();
}

module.exports = {
    app,
    startServer,
    gracefulShutdown,
    _setActiveServer: s => {
        activeServer = s;
    }
};
