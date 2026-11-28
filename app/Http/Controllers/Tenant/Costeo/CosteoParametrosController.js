const TemaService = require('../../../../../services/Shared/TemaService');
const ParametroService = require('../../../../../services/Shared/ParametroService');
const ProductoParametroRepository = require('../../../../../repositories/Tenant/ProductoParametroRepository');
const { responderError } = require('./responderErrorCosteo');

class CosteoParametrosController {
    static async listTemas(req, res) {
        try {
            const soloActivos = req.query.activos === '1';
            const items = await TemaService.list(req.tenant.id, soloActivos);
            res.json(items);
        } catch (error) {
            responderError(res, error, 'Error al listar los temas', 'Error listing temas');
        }
    }

    static async showTema(req, res) {
        try {
            const item = await TemaService.getById(req.tenant.id, req.params.id);
            if (!item) {
                return res.status(404).json({ error: 'Tema no encontrado' });
            }
            res.json(item);
        } catch (error) {
            responderError(res, error, 'Error al obtener el tema', 'Error getting tema');
        }
    }

    static async storeTema(req, res) {
        try {
            const id = await TemaService.create(req.tenant.id, {
                name: req.body.name || req.body.nombre,
                status: req.body.status !== undefined ? Boolean(req.body.status) : true
            });
            res.status(201).json({ id, message: 'Tema creado correctamente' });
        } catch (error) {
            responderError(res, error, 'Error al crear el tema', 'Error creating tema');
        }
    }

    static async updateTema(req, res) {
        try {
            const updated = await TemaService.update(req.tenant.id, req.params.id, {
                name: req.body.name || req.body.nombre,
                status: req.body.status !== undefined ? Boolean(req.body.status) : true
            });
            if (!updated) {
                return res.status(404).json({ error: 'Tema no encontrado' });
            }
            res.json({ message: 'Tema actualizado correctamente' });
        } catch (error) {
            responderError(res, error, 'Error al actualizar el tema', 'Error updating tema');
        }
    }

    static async destroyTema(req, res) {
        try {
            const deleted = await TemaService.delete(req.tenant.id, req.params.id);
            if (!deleted) {
                return res.status(404).json({ error: 'Tema no encontrado' });
            }
            res.json({ message: 'Tema eliminado correctamente' });
        } catch (error) {
            responderError(res, error, 'Error al eliminar el tema', 'Error deleting tema');
        }
    }

    static async listParametrosTema(req, res) {
        try {
            const items = await TemaService.getParametros(req.tenant.id, req.params.id);
            res.json(items);
        } catch (error) {
            responderError(res, error, 'Error al listar los parámetros del tema', 'Error getting parametros de tema');
        }
    }

    static async setParametrosTema(req, res) {
        try {
            const ids = Array.isArray(req.body.parametro_ids) ? req.body.parametro_ids : [];
            const ok = await TemaService.setParametros(req.tenant.id, req.params.id, ids);
            if (!ok) {
                return res.status(404).json({ error: 'Tema no encontrado' });
            }
            res.json({ message: 'Parámetros del tema actualizados' });
        } catch (error) {
            responderError(
                res,
                error,
                'Error al actualizar los parámetros del tema',
                'Error setting parametros de tema'
            );
        }
    }

    static async listParametros(req, res) {
        try {
            const soloActivos = req.query.activos === '1';
            const items = await ParametroService.list(req.tenant.id, soloActivos);
            res.json(items);
        } catch (error) {
            responderError(res, error, 'Error al listar los parámetros', 'Error listing parametros');
        }
    }

    static async showParametro(req, res) {
        try {
            const item = await ParametroService.getById(req.tenant.id, req.params.id);
            if (!item) {
                return res.status(404).json({ error: 'Parámetro no encontrado' });
            }
            res.json(item);
        } catch (error) {
            responderError(res, error, 'Error al obtener el parámetro', 'Error getting parametro');
        }
    }

    static async storeParametro(req, res) {
        try {
            const id = await ParametroService.create(req.tenant.id, {
                name: req.body.name || req.body.nombre,
                status: req.body.status !== undefined ? Boolean(req.body.status) : true,
                tema_ids: Array.isArray(req.body.tema_ids) ? req.body.tema_ids : []
            });
            res.status(201).json({ id, message: 'Parámetro creado correctamente' });
        } catch (error) {
            responderError(res, error, 'Error al crear el parámetro', 'Error creating parametro');
        }
    }

    static async updateParametro(req, res) {
        try {
            const updated = await ParametroService.update(req.tenant.id, req.params.id, {
                name: req.body.name || req.body.nombre,
                status: req.body.status !== undefined ? Boolean(req.body.status) : true,
                tema_ids: Array.isArray(req.body.tema_ids) ? req.body.tema_ids : undefined
            });
            if (!updated) {
                return res.status(404).json({ error: 'Parámetro no encontrado' });
            }
            res.json({ message: 'Parámetro actualizado correctamente' });
        } catch (error) {
            responderError(res, error, 'Error al actualizar el parámetro', 'Error updating parametro');
        }
    }

    static async destroyParametro(req, res) {
        try {
            const deleted = await ParametroService.delete(req.tenant.id, req.params.id);
            if (!deleted) {
                return res.status(404).json({ error: 'Parámetro no encontrado' });
            }
            res.json({ message: 'Parámetro eliminado correctamente' });
        } catch (error) {
            responderError(res, error, 'Error al eliminar el parámetro', 'Error deleting parametro');
        }
    }

    static async listParametrosProducto(req, res) {
        try {
            const items = await ProductoParametroRepository.getByProducto(req.tenant.id, req.params.productoId);
            res.json(items);
        } catch (error) {
            responderError(
                res,
                error,
                'Error al obtener los parámetros del producto',
                'Error getting parametros producto'
            );
        }
    }

    static async setParametrosProducto(req, res) {
        try {
            const ids = Array.isArray(req.body.parametro_ids) ? req.body.parametro_ids : [];
            await ProductoParametroRepository.setForProducto(req.tenant.id, req.params.productoId, ids);
            res.json({ message: 'Parámetros del producto actualizados' });
        } catch (error) {
            responderError(
                res,
                error,
                'Error al actualizar los parámetros del producto',
                'Error setting parametros producto'
            );
        }
    }
}

module.exports = CosteoParametrosController;
