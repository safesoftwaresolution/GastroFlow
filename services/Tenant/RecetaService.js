/**
 * RecetaService - Business logic for recipes
 * Related to: RecetaRepository, CosteoService, routes/costeo.js
 */

const RecetaRepository = require('../../repositories/Tenant/RecetaRepository');
const ProductRepository = require('../../repositories/Tenant/ProductRepository');
const TenantOwnership = require('./TenantOwnership');
const { ConflictError, NotFoundError, ValidationError } = require('../../utils/errors');

class RecetaService {
    static async list(tenantId, filters = {}) {
        return RecetaRepository.findAll(tenantId, filters);
    }

    static async getById(id, tenantId) {
        const receta = await RecetaRepository.findById(id, tenantId);
        if (!receta) {
            return null;
        }
        receta.ingredientes = await RecetaRepository.getIngredientes(id);
        return receta;
    }

    static async getByProductoId(productoId, tenantId) {
        const receta = await RecetaRepository.findByProductoId(productoId, tenantId);
        if (!receta) {
            return null;
        }
        receta.ingredientes = await RecetaRepository.getIngredientes(receta.id);
        return receta;
    }

    static async create(tenantId, data) {
        if (!data.producto_id || !data.nombre_receta) {
            throw new ValidationError('Producto y nombre de receta son requeridos', 'RECETA_DATOS_INVALIDOS');
        }
        const product = await ProductRepository.findById(data.producto_id, tenantId);
        if (!product) {
            throw new NotFoundError('Producto no encontrado', 'RECETA_NO_ENCONTRADO');
        }
        const exists = await RecetaRepository.findByProductoId(data.producto_id, tenantId);
        if (exists) {
            throw new ConflictError('Este producto ya tiene una receta', 'RECETA_DUPLICADO');
        }
        const recetaId = await RecetaRepository.create(tenantId, {
            producto_id: data.producto_id,
            nombre_receta: data.nombre_receta.trim(),
            porciones: data.porciones || 1,
            costos_adicionales: data.costos_adicionales
        });
        if (data.ingredientes && data.ingredientes.length > 0) {
            await TenantOwnership.insumos(
                tenantId,
                data.ingredientes.map(i => i.insumo_id)
            );
            await RecetaRepository.setIngredientes(recetaId, data.ingredientes);
        }
        return recetaId;
    }

    static async update(id, tenantId, data) {
        const receta = await RecetaRepository.findById(id, tenantId);
        if (!receta) {
            throw new NotFoundError('Receta no encontrada', 'RECETA_NO_ENCONTRADO');
        }
        if (data.ingredientes !== undefined) {
            await TenantOwnership.insumos(
                tenantId,
                (data.ingredientes || []).map(i => i.insumo_id)
            );
        }
        await RecetaRepository.update(id, tenantId, {
            nombre_receta: data.nombre_receta !== undefined ? data.nombre_receta.trim() : receta.nombre_receta,
            porciones: data.porciones !== undefined ? parseFloat(data.porciones) : receta.porciones,
            costos_adicionales: data.costos_adicionales
        });
        if (data.ingredientes !== undefined) {
            await RecetaRepository.setIngredientes(id, data.ingredientes);
        }
        return { message: 'Receta actualizada' };
    }

    static async delete(id, tenantId) {
        const receta = await RecetaRepository.findById(id, tenantId);
        if (!receta) {
            throw new NotFoundError('Receta no encontrada', 'RECETA_NO_ENCONTRADO');
        }
        await RecetaRepository.delete(id, tenantId);
        return { message: 'Receta eliminada' };
    }
}

module.exports = RecetaService;
