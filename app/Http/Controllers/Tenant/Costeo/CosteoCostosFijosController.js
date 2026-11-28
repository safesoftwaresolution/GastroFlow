const CostosFijosRepository = require('../../../../../repositories/Tenant/CostosFijosRepository');
const { responderError } = require('./responderErrorCosteo');

class CosteoCostosFijosController {
    static async listCostosFijos(req, res) {
        try {
            const items = await CostosFijosRepository.getAll(req.tenant.id);
            res.json(items);
        } catch (error) {
            responderError(res, error, 'Error al listar los costos fijos', 'Error listCostosFijos');
        }
    }

    static async storeCostoFijo(req, res) {
        try {
            const { nombre, monto_mensual, activo } = req.body;
            if (!nombre || !nombre.trim()) {
                return res.status(400).json({ error: 'El nombre es requerido' });
            }
            const monto = Number.parseFloat(monto_mensual);
            if (!Number.isFinite(monto) || monto < 0) {
                return res.status(400).json({ error: 'El monto mensual debe ser un número mayor o igual a 0' });
            }
            const id = await CostosFijosRepository.create(req.tenant.id, {
                nombre: nombre.trim(),
                monto_mensual: monto,
                activo: activo !== false
            });
            res.status(201).json({ id, message: 'Costo fijo creado' });
        } catch (error) {
            responderError(res, error, 'Error al crear el costo fijo', 'Error storeCostoFijo');
        }
    }

    static async updateCostoFijo(req, res) {
        try {
            const { nombre, monto_mensual, activo } = req.body;
            if (!nombre || !nombre.trim()) {
                return res.status(400).json({ error: 'El nombre es requerido' });
            }
            const monto = Number.parseFloat(monto_mensual);
            if (!Number.isFinite(monto) || monto < 0) {
                return res.status(400).json({ error: 'El monto mensual debe ser un número mayor o igual a 0' });
            }
            const ok = await CostosFijosRepository.update(req.tenant.id, req.params.id, {
                nombre: nombre.trim(),
                monto_mensual: monto,
                activo: Boolean(activo)
            });
            if (!ok) {
                return res.status(404).json({ error: 'Costo fijo no encontrado' });
            }
            res.json({ message: 'Costo fijo actualizado' });
        } catch (error) {
            responderError(res, error, 'Error al actualizar el costo fijo', 'Error updateCostoFijo');
        }
    }

    static async destroyCostoFijo(req, res) {
        try {
            const ok = await CostosFijosRepository.delete(req.tenant.id, req.params.id);
            if (!ok) {
                return res.status(404).json({ error: 'Costo fijo no encontrado' });
            }
            res.json({ message: 'Costo fijo eliminado' });
        } catch (error) {
            responderError(res, error, 'Error al eliminar el costo fijo', 'Error destroyCostoFijo');
        }
    }
}

module.exports = CosteoCostosFijosController;
