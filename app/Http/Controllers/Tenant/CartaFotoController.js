const CartaFotoService = require('../../../../services/Tenant/CartaFotoService');
const { responderErrorLlm } = require('../../../../utils/responderErrorLlm');
const { asistenteConfigurado } = require('../../../../services/Tenant/Asistente/llm');
const { responderError } = require('../../../../utils/errors');

class CartaFotoController {
    // POST /productos/importar-carta/analizar   (multipart, campo "imagen")
    static async analizar(req, res) {
        res.set('Cache-Control', 'no-store');
        try {
            if (!asistenteConfigurado()) {
                return res
                    .status(503)
                    .json({ error: 'La lectura de cartas no está disponible todavía en este servidor.' });
            }
            const resultado = await CartaFotoService.analizar(req.file?.buffer);
            res.json(resultado);
        } catch (error) {
            if (responderErrorLlm(res, error, 'CARTA_IA')) {
                return;
            }
            console.error('Error al analizar la carta:', error.message);
            responderError(res, error, 'No se pudo leer la carta. Intenta de nuevo.');
        }
    }

    // POST /productos/importar-carta/confirmar   { items: [{nombre, categoria, descripcion, precio}] }
    static async confirmar(req, res) {
        try {
            const resultado = await CartaFotoService.confirmar(req.tenant.id, req.body?.items, req.user?.id);
            res.json(resultado);
        } catch (error) {
            console.error('Error al importar la carta:', error.message);
            responderError(res, error, 'No se pudo importar la carta. Intenta de nuevo.');
        }
    }
}

module.exports = CartaFotoController;
