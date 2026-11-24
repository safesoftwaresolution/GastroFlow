const FacturaScanService = require('../../../../services/Tenant/FacturaScanService');
const { facturasConfigurado } = require('../../../../services/Tenant/Asistente/llm');
const { responderErrorLlm } = require('../../../../utils/responderErrorLlm');
const { responderError } = require('../../../../utils/errors');

class FacturaScanController {
    // POST /proveedores/facturas/escanear   (multipart, campo "imagen" repetido: hasta 4 partes) -> borrador, no guarda nada
    static async analizar(req, res) {
        res.set('Cache-Control', 'no-store');
        try {
            if (!facturasConfigurado()) {
                return res
                    .status(503)
                    .json({ error: 'La lectura de facturas no está disponible todavía en este servidor.' });
            }
            res.json(
                await FacturaScanService.analizar(
                    req.tenant.id,
                    (req.files || []).map(f => f.buffer)
                )
            );
        } catch (error) {
            if (responderErrorLlm(res, error, 'FACTURA_IA')) {
                return;
            }
            responderError(res, error, 'No se pudo leer la factura. Intenta de nuevo.');
        }
    }

    // POST /proveedores/facturas/escaneada   (multipart: "archivo" + campos revisados) -> crea la factura
    static async confirmar(req, res) {
        try {
            const resultado = await FacturaScanService.confirmar(req.tenant.id, {
                archivo: req.file?.buffer,
                campos: req.body || {}
            });
            res.status(201).json({ ok: true, ...resultado });
        } catch (error) {
            if (error instanceof FacturaScanService.FacturaDuplicadaError) {
                // Además del mensaje, la pantalla recibe la factura que ya existe para mostrarla.
                return res.status(409).json({ error: error.message, codigo: error.code, duplicada: error.duplicada });
            }
            responderError(res, error, 'No se pudo guardar la factura. Intenta de nuevo.');
        }
    }
}

module.exports = FacturaScanController;
