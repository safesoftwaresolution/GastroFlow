jest.mock('../../../config/database', () => ({ query: jest.fn() }));
jest.mock('../../../repositories/Admin/TenantRepository');

const { PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const TenantRepository = require('../../../repositories/Admin/TenantRepository');
const { FacturaArchivoStorage, slugSeguro, CLAVE_RE } = require('../../../services/Tenant/FacturaArchivoStorage');

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 7)]);
const PDF = Buffer.from('%PDF-1.4 contenido de un pdf de prueba');
const HTML = Buffer.from('<html><script>alert(1)</script></html>');
const ENV = {
    R2_ACCOUNT_ID: 'cuenta',
    R2_BUCKET_FACTURAS: 'bucket-facturas',
    R2_FACTURAS_ACCESS_KEY_ID: 'id',
    R2_FACTURAS_SECRET_ACCESS_KEY: 'secreto'
};

/** Cliente S3 falso: guarda lo enviado y responde según la orden. */
function clienteFalso(respuestas = {}) {
    const enviados = [];
    return {
        enviados,
        send: jest.fn(async comando => {
            enviados.push(comando);
            const manejador = respuestas[comando.constructor.name];
            if (manejador instanceof Error) {
                throw manejador;
            }
            return manejador ? manejador(comando) : {};
        })
    };
}

describe('FacturaArchivoStorage: configuración', () => {
    it('solo está configurado con bucket y las tres credenciales', () => {
        expect(new FacturaArchivoStorage(ENV).configurado).toBe(true);
        for (const falta of Object.keys(ENV)) {
            const parcial = { ...ENV, [falta]: '' };
            expect(new FacturaArchivoStorage(parcial).configurado).toBe(false);
        }
        expect(new FacturaArchivoStorage({}).configurado).toBe(false);
    });
});

describe('FacturaArchivoStorage: ruta', () => {
    const storage = new FacturaArchivoStorage(ENV, { cliente: clienteFalso() });

    it('arma facturas/<id>-<slug>/<año>/<mes>/<uuid>.<ext>', () => {
        const key = storage.clave({ tenantId: 7, slug: 'principal', fecha: '2026-11-18', ext: '.jpg' });
        expect(key).toMatch(/^facturas\/7-principal\/2026\/11\/[0-9a-f-]{36}\.jpg$/);
        expect(CLAVE_RE.test(key)).toBe(true);
    });

    it('sin fecha válida usa el mes de hoy', () => {
        const key = storage.clave({ tenantId: 7, slug: 'principal', fecha: 'ayer', ext: '.pdf' });
        expect(key).toMatch(/^facturas\/7-principal\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.pdf$/);
    });

    it.each([
        ['Sucursal Norte!', 'sucursal-norte'],
        ['  Ñandú / Café  ', 'and-caf'],
        ['../../etc', 'etc'],
        ['', 'local'],
        [undefined, 'local']
    ])('slugSeguro(%j) = %j', (entrada, esperado) => {
        expect(slugSeguro(entrada)).toBe(esperado);
    });

    it('una ruta con ../ o de otra forma no cumple el formato válido', () => {
        for (const mala of [
            'facturas/7-x/../../otro/2026/11/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg',
            'logos/7-x/2026/11/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg',
            'facturas/7-x/2026/11/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.html',
            'https://publico.example.com/facturas/7-x/2026/11/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg'
        ]) {
            expect(CLAVE_RE.test(mala)).toBe(false);
        }
    });
});

describe('FacturaArchivoStorage.subir', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        TenantRepository.findById.mockResolvedValue({ id: 7, slug: 'principal' });
    });

    it('sube al bucket de facturas con el tipo REAL, en la carpeta del restaurante, y devuelve la ruta', async () => {
        const cliente = clienteFalso();
        const storage = new FacturaArchivoStorage(ENV, { cliente });

        const key = await storage.subir(JPEG, { tenantId: 7, fecha: '2026-11-18' });

        expect(key).toMatch(/^facturas\/7-principal\/2026\/11\/[0-9a-f-]{36}\.jpg$/);
        expect(cliente.enviados).toHaveLength(1);
        const orden = cliente.enviados[0];
        expect(orden).toBeInstanceOf(PutObjectCommand);
        expect(orden.input).toMatchObject({
            Bucket: 'bucket-facturas',
            Key: key,
            Body: JPEG,
            ContentType: 'image/jpeg',
            Metadata: { 'tenant-id': '7' }
        });
        expect(orden.input.ACL).toBeUndefined(); // nunca se pide acceso público
        expect(TenantRepository.findById).toHaveBeenCalledWith(7);
    });

    it('acepta PDF y rechaza HTML sin tocar R2', async () => {
        const cliente = clienteFalso();
        const storage = new FacturaArchivoStorage(ENV, { cliente });
        await expect(storage.subir(PDF, { tenantId: 7 })).resolves.toMatch(/\.pdf$/);
        cliente.send.mockClear();
        await expect(storage.subir(HTML, { tenantId: 7 })).rejects.toThrow(/no válido/);
        expect(cliente.send).not.toHaveBeenCalled();
    });

    it('sin configurar no intenta subir', async () => {
        await expect(new FacturaArchivoStorage({}).subir(JPEG, { tenantId: 7 })).rejects.toThrow(/no está configurado/);
    });

    it('un fallo de R2 da un error claro sin filtrar detalles', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const cliente = clienteFalso({
            PutObjectCommand: Object.assign(new Error('credencial-secreta-x'), { name: 'AccessDenied' })
        });
        const error = await new FacturaArchivoStorage(ENV, { cliente }).subir(JPEG, { tenantId: 7 }).catch(e => e);
        expect(error.message).toMatch(/No se pudo guardar el archivo/);
        expect(error.message).not.toMatch(/secreta/);
        console.error.mockRestore();
    });
});

describe('FacturaArchivoStorage.leer', () => {
    const KEY = 'facturas/7-principal/2026/11/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg';

    it('lee el archivo del bucket privado', async () => {
        const cliente = clienteFalso({
            GetObjectCommand: () => ({
                Body: { transformToByteArray: async () => new Uint8Array(JPEG) },
                ContentType: 'image/jpeg'
            })
        });
        const r = await new FacturaArchivoStorage(ENV, { cliente }).leer(KEY, 7);
        expect(r.contenido.equals(JPEG)).toBe(true);
        expect(cliente.enviados[0]).toBeInstanceOf(GetObjectCommand);
        expect(cliente.enviados[0].input).toEqual({ Bucket: 'bucket-facturas', Key: KEY });
    });

    it('NO lee un archivo de otro restaurante ni una ruta inválida, ni siquiera consulta a R2', async () => {
        const cliente = clienteFalso();
        const storage = new FacturaArchivoStorage(ENV, { cliente });
        await expect(storage.leer(KEY, 8)).rejects.toMatchObject({
            statusCode: 404,
            code: 'FACTURA_ARCHIVO_NO_ENCONTRADO'
        });
        await expect(
            storage.leer('logos/7-x/2026/11/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg', 7)
        ).rejects.toMatchObject({ statusCode: 404 });
        await expect(storage.leer(undefined, 7)).rejects.toMatchObject({ statusCode: 404 });
        expect(cliente.send).not.toHaveBeenCalled();
    });

    it('un archivo que ya no existe en R2 es un 404; otro fallo no se hace pasar por 404', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const noExiste = Object.assign(new Error('x'), { name: 'NoSuchKey' });
        await expect(
            new FacturaArchivoStorage(ENV, { cliente: clienteFalso({ GetObjectCommand: noExiste }) }).leer(KEY, 7)
        ).rejects.toMatchObject({ statusCode: 404 });
        const caido = Object.assign(new Error('timeout'), { name: 'TimeoutError' });
        const error = await new FacturaArchivoStorage(ENV, { cliente: clienteFalso({ GetObjectCommand: caido }) })
            .leer(KEY, 7)
            .catch(e => e);
        expect(error.statusCode).toBeUndefined();
        expect(error.message).toMatch(/No se pudo leer/);
        console.error.mockRestore();
    });
});

describe('FacturaArchivoStorage.borrar', () => {
    const KEY = 'facturas/7-principal/2026/11/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg';

    it('borra el archivo del restaurante', async () => {
        const cliente = clienteFalso();
        await expect(new FacturaArchivoStorage(ENV, { cliente }).borrar(KEY, 7)).resolves.toBe(true);
        expect(cliente.enviados[0]).toBeInstanceOf(DeleteObjectCommand);
        expect(cliente.enviados[0].input).toEqual({ Bucket: 'bucket-facturas', Key: KEY });
    });

    it('no borra archivos de otro restaurante y nunca lanza', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const cliente = clienteFalso();
        const storage = new FacturaArchivoStorage(ENV, { cliente });
        await expect(storage.borrar(KEY, 8)).resolves.toBe(false);
        expect(cliente.send).not.toHaveBeenCalled();

        const roto = clienteFalso({ DeleteObjectCommand: new Error('red caída') });
        await expect(new FacturaArchivoStorage(ENV, { cliente: roto }).borrar(KEY, 7)).resolves.toBe(false);
        console.error.mockRestore();
    });
});
