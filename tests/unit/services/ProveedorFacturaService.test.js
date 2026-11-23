jest.mock('../../../config/database', () => ({ query: jest.fn() }));
jest.mock('../../../repositories/Tenant/ProveedorFacturaRepository');
jest.mock('../../../repositories/Tenant/ProveedorRepository');
jest.mock('../../../services/Tenant/FacturaArchivoStorage', () => ({
    configurado: true,
    subir: jest.fn(),
    leer: jest.fn(),
    borrar: jest.fn()
}));

const ProveedorFacturaRepository = require('../../../repositories/Tenant/ProveedorFacturaRepository');
const ProveedorRepository = require('../../../repositories/Tenant/ProveedorRepository');
const FacturaArchivoStorage = require('../../../services/Tenant/FacturaArchivoStorage');
const ProveedorFacturaService = require('../../../services/Tenant/ProveedorFacturaService');

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);
const KEY = 'facturas/7-principal/2026/11/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg';
const DATOS = {
    proveedor_id: 1,
    numero_factura: 'FE-1',
    fecha_emision: '2026-11-18',
    monto_total: 119000,
    archivo_nombre: 'f.jpg',
    archivo_contenido: JPEG,
    archivo_tipo: 'image/jpeg',
    archivo_size: JPEG.length
};

describe('ProveedorFacturaService.create', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        FacturaArchivoStorage.configurado = true;
        FacturaArchivoStorage.subir.mockResolvedValue(KEY);
        FacturaArchivoStorage.borrar.mockResolvedValue(true);
        ProveedorRepository.findById.mockResolvedValue({ id: 1 });
        ProveedorFacturaRepository.create.mockResolvedValue(55);
    });

    it('con R2 sube el archivo y la base guarda solo la ruta (sin la copia)', async () => {
        await expect(ProveedorFacturaService.create(7, DATOS)).resolves.toBe(55);

        expect(FacturaArchivoStorage.subir).toHaveBeenCalledWith(JPEG, { tenantId: 7, fecha: '2026-11-18' });
        const guardado = ProveedorFacturaRepository.create.mock.calls[0][1];
        expect(guardado).toMatchObject({ archivo_key: KEY, archivo_contenido: null, archivo_size: JPEG.length });
    });

    it('sin R2 configurado sigue guardando dentro de la base, como antes', async () => {
        FacturaArchivoStorage.configurado = false;
        await ProveedorFacturaService.create(7, DATOS);
        expect(FacturaArchivoStorage.subir).not.toHaveBeenCalled();
        expect(ProveedorFacturaRepository.create).toHaveBeenCalledWith(7, DATOS);
    });

    it('si la base falla después de subir, borra el archivo para no dejarlo huérfano y relanza el error', async () => {
        ProveedorFacturaRepository.create.mockRejectedValue(new Error('base caída'));
        await expect(ProveedorFacturaService.create(7, DATOS)).rejects.toThrow('base caída');
        expect(FacturaArchivoStorage.borrar).toHaveBeenCalledWith(KEY, 7);
    });

    it('si R2 falla no guarda nada en la base', async () => {
        FacturaArchivoStorage.subir.mockRejectedValue(new Error('R2 caído'));
        await expect(ProveedorFacturaService.create(7, DATOS)).rejects.toThrow('R2 caído');
        expect(ProveedorFacturaRepository.create).not.toHaveBeenCalled();
    });

    it('un proveedor de otro restaurante no sube nada', async () => {
        ProveedorRepository.findById.mockResolvedValue(null);
        await expect(ProveedorFacturaService.create(7, DATOS)).rejects.toThrow('Proveedor no válido');
        expect(FacturaArchivoStorage.subir).not.toHaveBeenCalled();
    });

    it('mantiene el tope de 2 MB antes de subir', async () => {
        await expect(ProveedorFacturaService.create(7, { ...DATOS, archivo_size: 3 * 1024 * 1024 })).rejects.toThrow(
            /2MB/
        );
        expect(FacturaArchivoStorage.subir).not.toHaveBeenCalled();
    });
});

describe('ProveedorFacturaService.marcarComoPagada y método de pago', () => {
    beforeEach(() => jest.clearAllMocks());

    it('guarda el método de pago normalizado (sin importar mayúsculas ni espacios)', async () => {
        ProveedorFacturaRepository.marcarComoPagada.mockResolvedValue(true);
        await ProveedorFacturaService.marcarComoPagada(55, 7, '  Transferencia ');
        expect(ProveedorFacturaRepository.marcarComoPagada).toHaveBeenCalledWith(55, 7, 'transferencia');
    });

    it.each([undefined, null, ''])('sin método (%p) se paga igual y queda en null', async valor => {
        ProveedorFacturaRepository.marcarComoPagada.mockResolvedValue(true);
        await ProveedorFacturaService.marcarComoPagada(55, 7, valor);
        expect(ProveedorFacturaRepository.marcarComoPagada).toHaveBeenCalledWith(55, 7, null);
    });

    it.each(['bitcoin', 'constructor', '__proto__', 5])('rechaza el método %p sin tocar la base', async valor => {
        await expect(ProveedorFacturaService.marcarComoPagada(55, 7, valor)).rejects.toMatchObject({
            code: 'FACTURA_METODO_PAGO_INVALIDO'
        });
        expect(ProveedorFacturaRepository.marcarComoPagada).not.toHaveBeenCalled();
    });

    it('sigue fallando si la factura no existe o ya estaba pagada', async () => {
        ProveedorFacturaRepository.marcarComoPagada.mockResolvedValue(false);
        await expect(ProveedorFacturaService.marcarComoPagada(55, 7, 'efectivo')).rejects.toThrow(
            'Factura no encontrada o ya estaba pagada'
        );
    });
});

describe('ProveedorFacturaService.delete', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        FacturaArchivoStorage.borrar.mockResolvedValue(true);
    });

    it('borra la fila y luego el archivo de R2', async () => {
        ProveedorFacturaRepository.findArchivoKey.mockResolvedValue(KEY);
        ProveedorFacturaRepository.delete.mockResolvedValue({ affectedRows: 1 });
        await ProveedorFacturaService.delete(55, 7);
        expect(ProveedorFacturaRepository.findArchivoKey).toHaveBeenCalledWith(55, 7);
        expect(ProveedorFacturaRepository.delete).toHaveBeenCalledWith(55, 7);
        expect(FacturaArchivoStorage.borrar).toHaveBeenCalledWith(KEY, 7);
    });

    it('una factura vieja (sin ruta) no toca R2', async () => {
        ProveedorFacturaRepository.findArchivoKey.mockResolvedValue(null);
        ProveedorFacturaRepository.delete.mockResolvedValue({ affectedRows: 1 });
        await ProveedorFacturaService.delete(55, 7);
        expect(FacturaArchivoStorage.borrar).not.toHaveBeenCalled();
    });

    it('si la fila no se borró (otro restaurante o no existe) no se borra ningún archivo', async () => {
        ProveedorFacturaRepository.findArchivoKey.mockResolvedValue(null);
        ProveedorFacturaRepository.delete.mockResolvedValue({ affectedRows: 0 });
        await ProveedorFacturaService.delete(55, 8);
        expect(FacturaArchivoStorage.borrar).not.toHaveBeenCalled();
    });
});
