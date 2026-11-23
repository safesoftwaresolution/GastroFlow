const ProveedorFacturaRepository = require('../../repositories/Tenant/ProveedorFacturaRepository');
const ProveedorRepository = require('../../repositories/Tenant/ProveedorRepository');
const FacturaArchivoStorage = require('./FacturaArchivoStorage');
const { ValidationError } = require('../../utils/errors');

/** Con qué se puede pagar una factura de proveedor (clave guardada en la base → etiqueta que ve la persona). */
const METODOS_PAGO = { efectivo: 'Efectivo', transferencia: 'Transferencia', tarjeta: 'Tarjeta', otro: 'Otro' };

class ProveedorFacturaService {
    /**
     * Método de pago válido o null si no se indicó. Lo que llega del cliente nunca se guarda sin comprobar.
     * @returns {string|null}
     */
    static normalizarMetodoPago(valor) {
        const clave = String(valor ?? '')
            .trim()
            .toLowerCase();
        if (!clave) {
            return null;
        }
        if (!Object.hasOwn(METODOS_PAGO, clave)) {
            throw new ValidationError('El método de pago no es válido', 'FACTURA_METODO_PAGO_INVALIDO');
        }
        return clave;
    }

    static async listByProveedor(tenantId, proveedorId) {
        return ProveedorFacturaRepository.findAllByProveedor(tenantId, proveedorId);
    }

    static async getById(id, tenantId) {
        const factura = await ProveedorFacturaRepository.findById(id, tenantId);
        if (!factura) {
            throw new Error('Factura no encontrada');
        }
        return factura;
    }

    static async create(tenantId, data) {
        // Validar que el proveedor existe y pertenece al tenant
        const proveedor = await ProveedorRepository.findById(data.proveedor_id, tenantId);
        if (!proveedor) {
            throw new Error('Proveedor no válido');
        }

        // El size limit ya debe venir validado desde el middleware (multer)
        // pero podemos ser precavidos.
        const MAX_SIZE = 2 * 1024 * 1024; // 2MB
        if (data.archivo_size > MAX_SIZE) {
            throw new Error('El archivo supera los 2MB permitidos.');
        }

        // Con R2 configurado el archivo va al bucket privado y la base guarda solo su ruta. Sin R2 (por ejemplo la
        // versión de escritorio sin internet) se guarda dentro de la base, como antes.
        if (FacturaArchivoStorage.configurado && Buffer.isBuffer(data.archivo_contenido)) {
            const archivoKey = await FacturaArchivoStorage.subir(data.archivo_contenido, {
                tenantId,
                fecha: data.fecha_emision
            });
            try {
                return await ProveedorFacturaRepository.create(tenantId, {
                    ...data,
                    archivo_contenido: null,
                    archivo_key: archivoKey
                });
            } catch (error) {
                // Si la base falla, el archivo recién subido quedaría huérfano: se limpia.
                await FacturaArchivoStorage.borrar(archivoKey, tenantId);
                throw error;
            }
        }
        return ProveedorFacturaRepository.create(tenantId, data);
    }

    static async marcarComoPagada(id, tenantId, metodoPago = null) {
        const metodo = ProveedorFacturaService.normalizarMetodoPago(metodoPago);
        const ok = await ProveedorFacturaRepository.marcarComoPagada(id, tenantId, metodo);
        if (!ok) {
            throw new Error('Factura no encontrada o ya estaba pagada');
        }
        return true;
    }

    static async delete(id, tenantId) {
        const archivoKey = await ProveedorFacturaRepository.findArchivoKey(id, tenantId);
        const result = await ProveedorFacturaRepository.delete(id, tenantId);
        // Solo si la factura de este restaurante sí se borró: después se elimina su archivo de R2 (best-effort).
        if (archivoKey && result?.affectedRows > 0) {
            await FacturaArchivoStorage.borrar(archivoKey, tenantId);
        }
        return result;
    }
}

module.exports = ProveedorFacturaService;
module.exports.METODOS_PAGO = METODOS_PAGO;
