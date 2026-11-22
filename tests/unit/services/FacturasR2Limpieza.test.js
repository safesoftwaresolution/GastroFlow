/**
 * Limpieza de los archivos de facturas en R2 cuando se borra un proveedor o un restaurante entero
 * (hallazgos de la revisión independiente: ON DELETE CASCADE borra las filas y dejaría los archivos huérfanos).
 */
jest.mock('../../../config/database', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('../../../repositories/Tenant/ProveedorRepository');
jest.mock('../../../repositories/Tenant/ProveedorFacturaRepository');
jest.mock('../../../services/Tenant/FacturaArchivoStorage', () => ({
    configurado: true,
    borrar: jest.fn(),
    borrarTodoDelRestaurante: jest.fn()
}));
jest.mock('../../../services/Admin/Tenant/TenantSeederService', () => ({}));
jest.mock('../../../services/Shared/CacheService', () => ({ delete: jest.fn(), get: jest.fn(), set: jest.fn() }));

const db = require('../../../config/database');
const ProveedorRepository = require('../../../repositories/Tenant/ProveedorRepository');
const ProveedorFacturaRepository = require('../../../repositories/Tenant/ProveedorFacturaRepository');
const FacturaArchivoStorage = require('../../../services/Tenant/FacturaArchivoStorage');
const ProveedorService = require('../../../services/Tenant/ProveedorService');
const TenantCRUDService = require('../../../services/Admin/Tenant/TenantCRUDService');

const K1 = 'facturas/7-principal/2026/11/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg';
const K2 = 'facturas/7-principal/2026/10/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb.pdf';

describe('ProveedorService.delete: archivos de sus facturas en R2', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        ProveedorRepository.hasInsumos.mockResolvedValue(false);
        ProveedorRepository.hasMovimientos.mockResolvedValue(false);
        ProveedorRepository.delete.mockResolvedValue(1);
        ProveedorFacturaRepository.findArchivoKeysPorProveedor.mockResolvedValue([K1, K2]);
        FacturaArchivoStorage.borrar.mockResolvedValue(true);
    });

    it('localiza las rutas ANTES de borrar el proveedor y luego borra cada archivo', async () => {
        const orden = [];
        ProveedorFacturaRepository.findArchivoKeysPorProveedor.mockImplementation(
            async () => (orden.push('keys'), [K1, K2])
        );
        ProveedorRepository.delete.mockImplementation(async () => (orden.push('delete'), 1));
        FacturaArchivoStorage.borrar.mockImplementation(async k => (orden.push(`borrar:${k.slice(-8)}`), true));

        await ProveedorService.delete(3, 7);

        expect(ProveedorFacturaRepository.findArchivoKeysPorProveedor).toHaveBeenCalledWith(3, 7);
        expect(orden).toEqual(['keys', 'delete', 'borrar:aaaa.jpg', 'borrar:bbbb.pdf']);
        expect(FacturaArchivoStorage.borrar).toHaveBeenCalledWith(K1, 7);
        expect(FacturaArchivoStorage.borrar).toHaveBeenCalledWith(K2, 7);
    });

    it('si el proveedor no se pudo borrar (insumos, movimientos o no existe) no se toca ningún archivo', async () => {
        ProveedorRepository.hasInsumos.mockResolvedValue(true);
        await expect(ProveedorService.delete(3, 7)).rejects.toThrow(/insumos/);
        ProveedorRepository.hasInsumos.mockResolvedValue(false);
        ProveedorRepository.delete.mockResolvedValue(0);
        await expect(ProveedorService.delete(3, 7)).rejects.toThrow(/no encontrado/);
        expect(FacturaArchivoStorage.borrar).not.toHaveBeenCalled();
    });

    it('un proveedor sin facturas en R2 no llama a R2', async () => {
        ProveedorFacturaRepository.findArchivoKeysPorProveedor.mockResolvedValue([]);
        await ProveedorService.delete(3, 7);
        expect(FacturaArchivoStorage.borrar).not.toHaveBeenCalled();
    });
});

describe('TenantCRUDService.deleteTenant: facturas del restaurante', () => {
    let conexion;
    let consultas;

    beforeEach(() => {
        jest.clearAllMocks();
        consultas = [];
        conexion = {
            beginTransaction: jest.fn(),
            commit: jest.fn(),
            rollback: jest.fn(),
            release: jest.fn(),
            query: jest.fn(async sql => (consultas.push(String(sql)), [{ affectedRows: 1 }]))
        };
        db.getConnection.mockResolvedValue(conexion);
        db.query.mockResolvedValue([[{ c: 0 }]]);
        FacturaArchivoStorage.borrarTodoDelRestaurante.mockResolvedValue(3);
    });

    it('borra las filas de proveedor_facturas y, ya confirmado el borrado, sus archivos de R2', async () => {
        await TenantCRUDService.deleteTenant(7);

        expect(consultas).toContain('DELETE FROM proveedor_facturas WHERE tenant_id = ?');
        expect(conexion.commit).toHaveBeenCalled();
        expect(FacturaArchivoStorage.borrarTodoDelRestaurante).toHaveBeenCalledWith(7);
        // R2 se limpia DESPUÉS del commit: si la transacción fallara no se perdería ningún archivo.
        expect(conexion.commit.mock.invocationCallOrder[0]).toBeLessThan(
            FacturaArchivoStorage.borrarTodoDelRestaurante.mock.invocationCallOrder[0]
        );
    });

    it('si la transacción falla, no se borra ningún archivo de R2', async () => {
        conexion.query.mockImplementation(async sql => {
            if (String(sql).includes('DELETE FROM tenants')) {
                throw new Error('fallo en la base');
            }
            return [{ affectedRows: 1 }];
        });
        await expect(TenantCRUDService.deleteTenant(7)).rejects.toThrow('fallo en la base');
        expect(conexion.rollback).toHaveBeenCalled();
        expect(FacturaArchivoStorage.borrarTodoDelRestaurante).not.toHaveBeenCalled();
    });

    it('un restaurante con sucursales no se borra ni toca R2', async () => {
        db.query.mockResolvedValue([[{ c: 2 }]]);
        await expect(TenantCRUDService.deleteTenant(7)).rejects.toThrow(/sucursal/);
        expect(FacturaArchivoStorage.borrarTodoDelRestaurante).not.toHaveBeenCalled();
    });
});
