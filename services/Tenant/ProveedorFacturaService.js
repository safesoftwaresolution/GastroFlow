const ProveedorFacturaRepository = require('../../repositories/Tenant/ProveedorFacturaRepository');
const ProveedorRepository = require('../../repositories/Tenant/ProveedorRepository');
const ProveedorFacturaItemRepository = require('../../repositories/Tenant/ProveedorFacturaItemRepository');
const FacturaArchivoStorage = require('./FacturaArchivoStorage');
const { ValidationError } = require('../../utils/errors');
const { normalizarItems } = require('../../utils/itemsFactura');

/** Con qué se puede pagar una factura de proveedor (clave guardada en la base → etiqueta que ve la persona). */
const METODOS_PAGO = { efectivo: 'Efectivo', transferencia: 'Transferencia', tarjeta: 'Tarjeta', otro: 'Otro' };

const redondear = (n, d) => Math.round(n * 10 ** d) / 10 ** d;

/** Agrupa las compras (más reciente primero) por ítem y unidad con sus estadísticas de precio. */
function resumirItems(filas) {
    const grupos = new Map();
    for (const f of filas) {
        const clave = `${f.descripcion_clave}|${f.unidad || ''}`;
        if (!grupos.has(clave)) {
            grupos.set(clave, []);
        }
        grupos.get(clave).push(f);
    }
    const resumen = [];
    for (const compras of grupos.values()) {
        const [ultima, anterior] = compras;
        const precios = compras.map(c => Number(c.valor_unitario));
        const ultimo = Number(ultima.valor_unitario);
        const previo = anterior ? Number(anterior.valor_unitario) : null;
        resumen.push({
            clave: ultima.descripcion_clave,
            descripcion: ultima.descripcion,
            unidad: ultima.unidad || null,
            compras: compras.length,
            ultima_fecha: ultima.fecha,
            ultimo_valor_unitario: ultimo,
            ultima_cantidad: Number(ultima.cantidad),
            variacion_pct: previo > 0 ? redondear(((ultimo - previo) / previo) * 100, 1) : null,
            minimo: Math.min(...precios),
            maximo: Math.max(...precios),
            promedio: redondear(precios.reduce((s, p) => s + p, 0) / precios.length, 2)
        });
    }
    return resumen;
}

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

        // Los ítems (detalle de la compra) se validan antes de subir el archivo: si alguno está mal, no se guarda nada.
        const items = normalizarItems(data.items);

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
                    items,
                    archivo_contenido: null,
                    archivo_key: archivoKey
                });
            } catch (error) {
                // Si la base falla, el archivo recién subido quedaría huérfano: se limpia.
                await FacturaArchivoStorage.borrar(archivoKey, tenantId);
                throw error;
            }
        }
        return ProveedorFacturaRepository.create(tenantId, { ...data, items });
    }

    /** Detalle (ítems comprados) de una factura. */
    static async itemsDeFactura(facturaId, tenantId) {
        return ProveedorFacturaItemRepository.findByFactura(facturaId, tenantId);
    }

    /**
     * Lo que se le ha comprado a un proveedor, agrupado por ítem y unidad: última compra, variación frente a la
     * anterior y mínimo, máximo y promedio del valor unitario. Solo se comparan precios de la misma unidad.
     */
    static async resumenItems(tenantId, proveedorId) {
        const filas = await ProveedorFacturaItemRepository.findByProveedor(tenantId, proveedorId);
        return resumirItems(filas);
    }

    /** Todas las compras de un ítem (y unidad) a un proveedor, de la más reciente a la más antigua. */
    static async historialItem(tenantId, proveedorId, clave, unidad = null) {
        const claveLimpia = String(clave ?? '').trim();
        if (!claveLimpia) {
            throw new ValidationError('Indica el ítem a consultar', 'FACTURA_ITEM_SIN_CLAVE');
        }
        const filas = await ProveedorFacturaItemRepository.findByProveedor(tenantId, proveedorId);
        return filas.filter(f => f.descripcion_clave === claveLimpia && (f.unidad || null) === (unidad || null));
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
