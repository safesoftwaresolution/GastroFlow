/**
 * Respuesta HTTP para un fallo del proveedor de IA (LlmError). Los mensajes de LlmError son seguros de mostrar:
 * nunca incluyen claves ni el cuerpo que devolvió el proveedor.
 */
const { LlmError } = require('../services/Tenant/Asistente/llm/errores');

const ESTADO_LLM = { no_configurado: 503, limite: 429, timeout: 504, proveedor: 502, respuesta_invalida: 502 };

/**
 * @returns {boolean} true si el error era de la IA y ya se respondió; false si el llamador debe manejarlo.
 */
function responderErrorLlm(res, error, prefijoCodigo = 'IA') {
    if (!(error instanceof LlmError)) {
        return false;
    }
    console.error(`Error del proveedor de IA (${prefijoCodigo}):`, error.codigo);
    const cuerpo = { error: error.message, codigo: `${prefijoCodigo}_${String(error.codigo).toUpperCase()}` };
    if (error.reintentarEnSegundos) {
        cuerpo.reintentar_en_segundos = error.reintentarEnSegundos;
    }
    res.status(ESTADO_LLM[error.codigo] || 502).json(cuerpo);
    return true;
}

module.exports = { responderErrorLlm, ESTADO_LLM };
