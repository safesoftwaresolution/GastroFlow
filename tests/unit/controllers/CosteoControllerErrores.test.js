/**
 * Los errores inesperados de Costeo no deben filtrar su detalle (SQL, rutas) al cliente; los errores de
 * dominio (AppError 4xx) sí llegan con su mensaje y estado.
 */
jest.mock('../../../services/Tenant/InsumoService', () => ({ list: jest.fn(), getById: jest.fn(), delete: jest.fn() }));
jest.mock('../../../services/Tenant/RecetaService', () => ({}));
jest.mock('../../../services/Tenant/CosteoService', () => ({ getCostoRealUnitario: jest.fn() }));
jest.mock('../../../services/Tenant/ProductService', () => ({}));
jest.mock('../../../services/Shared/TemaService', () => ({}));
jest.mock('../../../services/Shared/ParametroService', () => ({}));
jest.mock('../../../repositories/Tenant/ProductoParametroRepository', () => ({}));
jest.mock('../../../services/Admin/TenantService', () => ({}));
jest.mock('../../../repositories/Tenant/CostosFijosRepository', () => ({}));
jest.mock('../../../utils/logger', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }));

const CosteoController = require('../../../app/Http/Controllers/Tenant/CosteoController');
const InsumoService = require('../../../services/Tenant/InsumoService');
const { ConflictError } = require('../../../utils/errors');

function crearRes() {
    const res = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    return res;
}
const req = { tenant: { id: 1 }, params: { id: '9' }, query: {}, body: {} };

describe('CosteoController: manejo de errores', () => {
    beforeEach(() => jest.clearAllMocks());

    it('un error de base de datos responde 500 genérico sin su detalle', async () => {
        InsumoService.list.mockRejectedValue(new Error("ER_BAD_FIELD_ERROR: Unknown column 'x'"));
        const res = crearRes();
        await CosteoController.listInsumos(req, res);
        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith({ error: 'Error al listar los insumos' });
    });

    it('un ConflictError al borrar llega con 409 y su código', async () => {
        InsumoService.delete.mockRejectedValue(new ConflictError('Insumo en uso', 'INSUMO_EN_USO'));
        const res = crearRes();
        await CosteoController.destroyInsumo(req, res);
        expect(res.status).toHaveBeenCalledWith(409);
        expect(res.json).toHaveBeenCalledWith({ error: 'Insumo en uso', codigo: 'INSUMO_EN_USO' });
    });

    it('expone los 28 métodos del controlador de costeo a través de la fachada', () => {
        const metodosEsperados = [
            'index',
            'getCosteoProducto',
            'getCosteoReceta',
            'getAlertas',
            'getConfig',
            'saveConfig',
            'getResumenFinanciero',
            'listInsumos',
            'storeInsumo',
            'downloadPlantillaInsumos',
            'importInsumos',
            'showInsumo',
            'updateInsumo',
            'destroyInsumo',
            'listRecetas',
            'showReceta',
            'storeReceta',
            'updateReceta',
            'destroyReceta',
            'listCostosFijos',
            'storeCostoFijo',
            'updateCostoFijo',
            'destroyCostoFijo',
            'listTemas',
            'showTema',
            'storeTema',
            'updateTema',
            'destroyTema',
            'listParametrosTema',
            'setParametrosTema',
            'listParametros',
            'showParametro',
            'storeParametro',
            'updateParametro',
            'destroyParametro',
            'listParametrosProducto',
            'setParametrosProducto'
        ];
        for (const metodo of metodosEsperados) {
            expect(typeof CosteoController[metodo]).toBe('function');
        }
    });
});
