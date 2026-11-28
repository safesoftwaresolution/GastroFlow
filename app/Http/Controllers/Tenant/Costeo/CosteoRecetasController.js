const RecetaService = require('../../../../../services/Tenant/RecetaService');
const { responderError } = require('./responderErrorCosteo');

class CosteoRecetasController {
    static async listRecetas(req, res) {
        try {
            const recetas = await RecetaService.list(req.tenant.id);
            res.json(recetas);
        } catch (error) {
            responderError(res, error, 'Error al listar las recetas', 'Error listing recetas');
        }
    }

    static async showReceta(req, res) {
        try {
            const receta = await RecetaService.getByProductId(req.tenant.id, req.params.productoId);
            if (!receta) {
                return res.status(404).json({ error: 'Receta no encontrada para este producto' });
            }
            res.json(receta);
        } catch (error) {
            responderError(res, error, 'Error al obtener la receta', 'Error getting receta');
        }
    }

    static async storeReceta(req, res) {
        try {
            const id = await RecetaService.save(req.tenant.id, req.body);
            res.status(201).json({ id, message: 'Receta guardada correctamente' });
        } catch (error) {
            responderError(res, error, 'Error al guardar la receta', 'Error saving receta');
        }
    }

    static async updateReceta(req, res) {
        try {
            const id = await RecetaService.update(req.tenant.id, req.params.id, req.body);
            res.json({ id, message: 'Receta actualizada correctamente' });
        } catch (error) {
            responderError(res, error, 'Error al actualizar la receta', 'Error updating receta');
        }
    }

    static async destroyReceta(req, res) {
        try {
            await RecetaService.delete(req.tenant.id, req.params.id);
            res.json({ message: 'Receta eliminada correctamente' });
        } catch (error) {
            responderError(res, error, 'Error al eliminar la receta', 'Error deleting receta');
        }
    }
}

module.exports = CosteoRecetasController;
