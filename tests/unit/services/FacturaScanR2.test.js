/**
 * Escaneo con IA + R2 de punta a punta: FacturaScanService.confirmar real, ProveedorFacturaService real,
 * y solo el almacenamiento y los repositorios simulados.
 */
jest.mock('../../../config/database', () => ({ query: jest.fn() }));
jest.mock('../../../repositories/Tenant/ProveedorRepository');
jest.mock('../../../repositories/Tenant/ProveedorFacturaRepository');
jest.mock('../../../services/Tenant/FacturaArchivoStorage', () => ({
    configurado: true,
    subir: jest.fn(),
    leer: jest.fn(),
    borrar: jest.fn()
}));

const ProveedorRepository = require('../../../repositories/Tenant/ProveedorRepository');
const ProveedorFacturaRepository = require('../../../repositories/Tenant/ProveedorFacturaRepository');
const FacturaArchivoStorage = require('../../../services/Tenant/FacturaArchivoStorage');
const FacturaScanService = require('../../../services/Tenant/FacturaScanService');

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 3)]);
const KEY = 'facturas/7-principal/2026/11/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg';
const CAMPOS = { proveedor_id: '1', numero_factura: 'FE-1', fecha_emision: '2026-11-18', monto_total: '119000' };

describe('FacturaScanService.confirmar con R2 configurado', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        FacturaArchivoStorage.configurado = true;
        FacturaArchivoStorage.subir.mockResolvedValue(KEY);
        FacturaArchivoStorage.borrar.mockResolvedValue(true);
        ProveedorRepository.findById.mockResolvedValue({ id: 1, nombre: 'Proveedor' });
        ProveedorRepository.findAll.mockResolvedValue([{ id: 1, nombre: 'Proveedor', nit: null }]);
        ProveedorFacturaRepository.buscarDuplicada.mockResolvedValue(null);
        ProveedorFacturaRepository.create.mockResolvedValue(55);
        ProveedorFacturaRepository.marcarComoPagada.mockResolvedValue(true);
    });

    it('la foto va a R2 con el restaurante de la sesión y la fecha de emisión, y la base guarda solo la ruta', async () => {
        const r = await FacturaScanService.confirmar(7, { archivo: JPEG, campos: CAMPOS });

        expect(r).toMatchObject({ id: 55, estado: 'pendiente' });
        expect(FacturaArchivoStorage.subir).toHaveBeenCalledWith(JPEG, { tenantId: 7, fecha: '2026-11-18' });
        expect(ProveedorFacturaRepository.create).toHaveBeenCalledWith(
            7,
            expect.objectContaining({
                archivo_key: KEY,
                archivo_contenido: null,
                archivo_tipo: 'image/jpeg',
                monto_total: 119000
            })
        );
    });

    it('con «ya la pagué» la factura se crea primero y recién después se marca pagada', async () => {
        const campos = { ...CAMPOS, ya_pagada: '1', metodo_pago: 'efectivo' };
        const r = await FacturaScanService.confirmar(7, { archivo: JPEG, campos });
        expect(r.estado).toBe('pagada');
        expect(ProveedorFacturaRepository.marcarComoPagada).toHaveBeenCalledWith(55, 7, 'efectivo');
        expect(ProveedorFacturaRepository.create.mock.invocationCallOrder[0]).toBeLessThan(
            ProveedorFacturaRepository.marcarComoPagada.mock.invocationCallOrder[0]
        );
    });

    it('si la base falla después de subir la foto, el archivo se borra de R2 (no queda huérfano)', async () => {
        ProveedorFacturaRepository.create.mockRejectedValue(new Error('base caída'));
        await expect(FacturaScanService.confirmar(7, { archivo: JPEG, campos: CAMPOS })).rejects.toThrow('base caída');
        expect(FacturaArchivoStorage.borrar).toHaveBeenCalledWith(KEY, 7);
    });

    it('un duplicado se frena ANTES de subir nada a R2', async () => {
        ProveedorFacturaRepository.buscarDuplicada.mockResolvedValue({
            id: 9,
            numero_factura: 'FE-1',
            monto_total: '119000.00',
            estado: 'pendiente'
        });
        await expect(FacturaScanService.confirmar(7, { archivo: JPEG, campos: CAMPOS })).rejects.toMatchObject({
            code: 'FACTURA_DUPLICADA'
        });
        expect(FacturaArchivoStorage.subir).not.toHaveBeenCalled();
    });

    it('sin R2 configurado la foto se guarda en la base como antes', async () => {
        FacturaArchivoStorage.configurado = false;
        await FacturaScanService.confirmar(7, { archivo: JPEG, campos: CAMPOS });
        expect(FacturaArchivoStorage.subir).not.toHaveBeenCalled();
        expect(ProveedorFacturaRepository.create).toHaveBeenCalledWith(
            7,
            expect.objectContaining({ archivo_contenido: JPEG })
        );
        expect(ProveedorFacturaRepository.create.mock.calls[0][1].archivo_key).toBeUndefined();
    });
});
