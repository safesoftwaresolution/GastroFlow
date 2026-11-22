jest.mock('../../../config/database', () => ({ query: jest.fn() }));
jest.mock('../../../services/Tenant/ProveedorService');
jest.mock('../../../services/Tenant/ProveedorFacturaService');
jest.mock('../../../repositories/Tenant/ProveedorReporteRepository');
jest.mock('../../../services/Tenant/FacturaArchivoStorage', () => ({ leer: jest.fn() }));

const ProveedorFacturaService = require('../../../services/Tenant/ProveedorFacturaService');
const FacturaArchivoStorage = require('../../../services/Tenant/FacturaArchivoStorage');
const { NotFoundError } = require('../../../utils/errors');
const ProveedoresController = require('../../../app/Http/Controllers/Tenant/ProveedoresController');

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 9)]);
const KEY = 'facturas/7-principal/2026/11/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg';

function respuestaFalsa() {
    const res = { cabeceras: {}, estado: 200, cuerpo: undefined };
    res.setHeader = (k, v) => (res.cabeceras[k] = v);
    res.status = n => ((res.estado = n), res);
    res.json = c => ((res.cuerpo = c), res);
    res.send = c => ((res.cuerpo = c), res);
    return res;
}
const pedir = async () => {
    const res = respuestaFalsa();
    await ProveedoresController.showFactura({ tenant: { id: 7 }, params: { facturaId: '55' } }, res);
    return res;
};

describe('ProveedoresController.showFactura', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => console.error.mockRestore());

    it('una factura nueva se lee del bucket privado de R2, con el restaurante de la sesión', async () => {
        ProveedorFacturaService.getById.mockResolvedValue({
            archivo_key: KEY,
            archivo_contenido: null,
            archivo_nombre: 'f.jpg'
        });
        FacturaArchivoStorage.leer.mockResolvedValue({ contenido: JPEG, contentType: 'image/jpeg' });

        const res = await pedir();

        expect(FacturaArchivoStorage.leer).toHaveBeenCalledWith(KEY, 7);
        expect(res.estado).toBe(200);
        expect(res.cuerpo).toBe(JPEG);
        expect(res.cabeceras['Content-Type']).toBe('image/jpeg');
        expect(res.cabeceras['X-Content-Type-Options']).toBe('nosniff');
        expect(res.cabeceras['Content-Security-Policy']).toMatch(/sandbox/);
    });

    it('una factura vieja se sigue sirviendo desde la base', async () => {
        ProveedorFacturaService.getById.mockResolvedValue({
            archivo_key: null,
            archivo_contenido: JPEG,
            archivo_nombre: 'f.jpg'
        });
        const res = await pedir();
        expect(FacturaArchivoStorage.leer).not.toHaveBeenCalled();
        expect(res.cuerpo).toBe(JPEG);
    });

    it('si el archivo ya no existe en R2 responde 404', async () => {
        ProveedorFacturaService.getById.mockResolvedValue({ archivo_key: KEY, archivo_contenido: null });
        FacturaArchivoStorage.leer.mockRejectedValue(
            new NotFoundError('El archivo de la factura ya no está disponible')
        );
        const res = await pedir();
        expect(res.estado).toBe(404);
    });

    it('un fallo de R2 es 502 con mensaje genérico, no un 404 ni un detalle interno', async () => {
        ProveedorFacturaService.getById.mockResolvedValue({ archivo_key: KEY, archivo_contenido: null });
        FacturaArchivoStorage.leer.mockRejectedValue(new Error('SignatureDoesNotMatch: clave-secreta'));
        const res = await pedir();
        expect(res.estado).toBe(502);
        expect(res.cuerpo.error).toMatch(/No se pudo leer/);
        expect(JSON.stringify(res.cuerpo)).not.toMatch(/Signature|secreta/);
    });

    it('una factura que no existe sigue siendo 404', async () => {
        ProveedorFacturaService.getById.mockRejectedValue(new Error('Factura no encontrada'));
        expect((await pedir()).estado).toBe(404);
    });

    it('un archivo que no es PDF ni imagen no se sirve (415)', async () => {
        ProveedorFacturaService.getById.mockResolvedValue({ archivo_key: KEY, archivo_contenido: null });
        FacturaArchivoStorage.leer.mockResolvedValue({
            contenido: Buffer.from('<html><script>alert(1)</script></html>'),
            contentType: 'text/html'
        });
        expect((await pedir()).estado).toBe(415);
    });
});
