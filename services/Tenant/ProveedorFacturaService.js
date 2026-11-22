const ProveedorFacturaRepository = require('../../repositories/Tenant/ProveedorFacturaRepository');
const ProveedorRepository = require('../../repositories/Tenant/ProveedorRepository');
const FacturaArchivoStorage = require('./FacturaArchivoStorage');

class ProveedorFacturaService {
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

    static async marcarComoPagada(id, tenantId) {
        const ok = await ProveedorFacturaRepository.marcarComoPagada(id, tenantId);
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
