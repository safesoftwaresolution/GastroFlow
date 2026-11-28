const InsumoService = require('../../../../../services/Tenant/InsumoService');
const InsumoExcelService = require('../../../../../services/Tenant/InsumoExcelService');
const { responderError } = require('./responderErrorCosteo');

class CosteoInsumosController {
    static async listInsumos(req, res) {
        try {
            const filters = {
                search: req.query.q || req.query.search,
                categoria: req.query.categoria
            };
            const insumos = await InsumoService.list(req.tenant.id, filters);
            res.json(insumos);
        } catch (error) {
            responderError(res, error, 'Error al listar los insumos', 'Error listing insumos');
        }
    }

    static async storeInsumo(req, res) {
        try {
            const id = await InsumoService.create(req.tenant.id, req.body);
            res.status(201).json({ id, message: 'Insumo creado correctamente' });
        } catch (error) {
            responderError(res, error, 'Error al crear el insumo', 'Error creating insumo');
        }
    }

    static async downloadPlantillaInsumos(req, res) {
        try {
            const buffer = await InsumoExcelService.generarPlantillaBuffer();
            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', 'attachment; filename="plantilla_insumos.xlsx"');
            res.send(Buffer.from(buffer));
        } catch (error) {
            responderError(res, error, 'Error al generar la plantilla', 'Error generando plantilla de insumos');
        }
    }

    static async importInsumos(req, res) {
        try {
            if (!req.file || !req.file.buffer) {
                return res.status(400).json({ error: 'Adjunta un archivo Excel (.xlsx)' });
            }
            const resultado = await InsumoExcelService.importarDesdeBuffer(req.tenant.id, req.file.buffer);
            res.json(resultado);
        } catch (error) {
            if (error?.statusCode === 400) {
                return res.status(400).json({ error: error.message });
            }
            responderError(
                res,
                error,
                'No se pudo leer el archivo Excel. Verifica que sea un .xlsx válido.',
                'Error importando insumos desde Excel'
            );
        }
    }

    static async showInsumo(req, res) {
        try {
            const insumo = await InsumoService.getById(req.tenant.id, req.params.id);
            if (!insumo) {
                return res.status(404).json({ error: 'Insumo no encontrado' });
            }
            res.json(insumo);
        } catch (error) {
            responderError(res, error, 'Error al obtener el insumo', 'Error getting insumo');
        }
    }

    static async updateInsumo(req, res) {
        try {
            await InsumoService.update(req.tenant.id, req.params.id, req.body);
            res.json({ message: 'Insumo actualizado correctamente' });
        } catch (error) {
            responderError(res, error, 'Error al actualizar el insumo', 'Error updating insumo');
        }
    }

    static async destroyInsumo(req, res) {
        try {
            await InsumoService.delete(req.tenant.id, req.params.id);
            res.json({ message: 'Insumo eliminado correctamente' });
        } catch (error) {
            responderError(res, error, 'Error al eliminar el insumo', 'Error deleting insumo');
        }
    }
}

module.exports = CosteoInsumosController;
