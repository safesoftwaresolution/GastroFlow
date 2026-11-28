const { AppError } = require('../../../../../utils/errors');
const logger = require('../../../../../utils/logger');

/**
 * Si el servicio lanzó un AppError (4xx con mensaje pensado para el usuario), se respeta su código y
 * texto. Cualquier otro error (SQL, driver, referencia nula) se registra y se responde con 500 genérico
 * para no filtrar estructura interna al navegador.
 */
function responderError(res, error, mensajeGenerico, contexto) {
    if (error instanceof AppError && error.statusCode < 500) {
        const body = { error: error.message };
        if (error.code) {
            body.codigo = error.code;
        }
        return res.status(error.statusCode).json(body);
    }
    logger.error(contexto || mensajeGenerico, { message: error?.message, code: error?.code });
    return res.status(500).json({ error: mensajeGenerico });
}

module.exports = { responderError };
