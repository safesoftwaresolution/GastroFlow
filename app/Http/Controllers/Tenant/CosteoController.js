const InsumoService = require('../../../../services/Tenant/InsumoService');
const RecetaService = require('../../../../services/Tenant/RecetaService');
const CosteoService = require('../../../../services/Tenant/CosteoService');
const ProductService = require('../../../../services/Tenant/ProductService');
const TenantService = require('../../../../services/Admin/TenantService');
const logger = require('../../../../utils/logger');
const { responderError } = require('./Costeo/responderErrorCosteo');
const CosteoInsumosController = require('./Costeo/CosteoInsumosController');
const CosteoRecetasController = require('./Costeo/CosteoRecetasController');
const CosteoCostosFijosController = require('./Costeo/CosteoCostosFijosController');
const CosteoParametrosController = require('./Costeo/CosteoParametrosController');

class CosteoController {
    /**
     * Render main costing view
     */
    static async index(req, res) {
        try {
            const tenantId = req.tenant.id;
            const [insumos, recetas, alertas, config, productosData] = await Promise.all([
                InsumoService.list(tenantId),
                RecetaService.list(tenantId),
                CosteoService.getAlertas(tenantId),
                CosteoService.getConfig(tenantId),
                ProductService.getList(tenantId, { limit: 1000 })
            ]);

            res.render('costeo/index', {
                title: 'Costeo y Recetas',
                insumos,
                recetas,
                alertas,
                config,
                productos: productosData.products || [],
                user: req.user,
                tenant: req.tenant
            });
        } catch (error) {
            logger.error('Error loading costeo index:', error);
            res.status(500).render('errors/500', { error: 'Error al cargar el módulo de costeo' });
        }
    }

    static async getCosteoProducto(req, res) {
        try {
            const data = await CosteoService.calcularCostoProducto(req.tenant.id, req.params.productoId);
            if (!data) {
                return res.status(404).json({ error: 'No se pudo calcular el costo (posiblemente falta receta)' });
            }
            res.json(data);
        } catch (error) {
            responderError(res, error, 'Error al calcular el costo del producto', 'Error calculating product cost');
        }
    }

    static async getCosteoReceta(req, res) {
        try {
            const data = await CosteoService.calcularCostoReceta(req.tenant.id, req.params.recetaId);
            if (!data) {
                return res.status(404).json({ error: 'Receta no encontrada' });
            }
            res.json(data);
        } catch (error) {
            responderError(res, error, 'Error al calcular el costo de la receta', 'Error calculating recipe cost');
        }
    }

    static async getAlertas(req, res) {
        try {
            const alertas = await CosteoService.getAlertas(req.tenant.id);
            res.json(alertas);
        } catch (error) {
            responderError(res, error, 'Error al obtener las alertas de costeo', 'Error getting costing alerts');
        }
    }

    static async getConfig(req, res) {
        try {
            const config = await CosteoService.getConfig(req.tenant.id);
            res.json(config);
        } catch (error) {
            responderError(res, error, 'Error al obtener la configuración de costeo', 'Error getting costing config');
        }
    }

    static async saveConfig(req, res) {
        try {
            const tenantData = await TenantService.getById(req.tenant.id);
            const currentConfig =
                typeof tenantData.config === 'string' ? JSON.parse(tenantData.config || '{}') : tenantData.config || {};

            const metodo = ['fijo', 'ventas', 'margen_objetivo'].includes(req.body.metodo_indirectos)
                ? req.body.metodo_indirectos
                : 'fijo';
            const clampPct = (val, def) => {
                const n = Number.parseFloat(val);
                if (!Number.isFinite(n)) {
                    return def;
                }
                return Math.min(95, Math.max(0, n));
            };

            currentConfig.costeo = {
                metodo_indirectos: metodo,
                porcentaje_indirectos: clampPct(req.body.porcentaje_indirectos, 15),
                margen_objetivo_default: clampPct(req.body.margen_objetivo_default, 65),
                alerta_margen_minimo: clampPct(req.body.alerta_margen_minimo, 40),
                alerta_variacion_costo: clampPct(req.body.alerta_variacion_costo, 10)
            };

            await TenantService.updateConfig(req.tenant.id, currentConfig);
            res.json({ message: 'Configuración de costeo actualizada', config: currentConfig.costeo });
        } catch (error) {
            responderError(res, error, 'Error al guardar la configuración de costeo', 'Error saving costing config');
        }
    }

    static async getResumenFinanciero(req, res) {
        try {
            const resumen = await CosteoService.getResumenFinanciero(req.tenant.id);
            res.json(resumen);
        } catch (error) {
            responderError(res, error, 'Error al obtener el resumen financiero', 'Error getResumenFinanciero');
        }
    }
}

Object.assign(
    CosteoController,
    {
        listInsumos: CosteoInsumosController.listInsumos,
        storeInsumo: CosteoInsumosController.storeInsumo,
        downloadPlantillaInsumos: CosteoInsumosController.downloadPlantillaInsumos,
        importInsumos: CosteoInsumosController.importInsumos,
        showInsumo: CosteoInsumosController.showInsumo,
        updateInsumo: CosteoInsumosController.updateInsumo,
        destroyInsumo: CosteoInsumosController.destroyInsumo
    },
    {
        listRecetas: CosteoRecetasController.listRecetas,
        showReceta: CosteoRecetasController.showReceta,
        storeReceta: CosteoRecetasController.storeReceta,
        updateReceta: CosteoRecetasController.updateReceta,
        destroyReceta: CosteoRecetasController.destroyReceta
    },
    {
        listCostosFijos: CosteoCostosFijosController.listCostosFijos,
        storeCostoFijo: CosteoCostosFijosController.storeCostoFijo,
        updateCostoFijo: CosteoCostosFijosController.updateCostoFijo,
        destroyCostoFijo: CosteoCostosFijosController.destroyCostoFijo
    },
    {
        listTemas: CosteoParametrosController.listTemas,
        showTema: CosteoParametrosController.showTema,
        storeTema: CosteoParametrosController.storeTema,
        updateTema: CosteoParametrosController.updateTema,
        destroyTema: CosteoParametrosController.destroyTema,
        listParametrosTema: CosteoParametrosController.listParametrosTema,
        setParametrosTema: CosteoParametrosController.setParametrosTema,
        listParametros: CosteoParametrosController.listParametros,
        showParametro: CosteoParametrosController.showParametro,
        storeParametro: CosteoParametrosController.storeParametro,
        updateParametro: CosteoParametrosController.updateParametro,
        destroyParametro: CosteoParametrosController.destroyParametro,
        listParametrosProducto: CosteoParametrosController.listParametrosProducto,
        setParametrosProducto: CosteoParametrosController.setParametrosProducto
    }
);

module.exports = CosteoController;
