/**
 * scripts/migrar-facturas-a-r2.js: mueve facturas de la base a R2. Es la pieza que puede dejar una factura sin
 * archivo, así que se prueba cada camino: verificación por huella, UPDATE condicional, --conservar y simulación.
 */
jest.mock('../../../config/database', () => ({ query: jest.fn(), end: jest.fn() }));
jest.mock('../../../services/Tenant/FacturaArchivoStorage', () => ({
    configurado: true,
    subir: jest.fn(),
    leer: jest.fn(),
    borrar: jest.fn()
}));

const db = require('../../../config/database');
const storage = require('../../../services/Tenant/FacturaArchivoStorage');
const { migrarFactura, main } = require('../../../scripts/migrar-facturas-a-r2');

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 5)]);
const OTRO = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 6)]);
const KEY = 'facturas/7-principal/2026/10/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg';
const FILA = {
    id: 12,
    tenant_id: 7,
    fecha_emision: '2026-10-05',
    created_at: '2026-11-01 10:00:00',
    archivo_size: JPEG.length
};

/** db.query: el SELECT del blob devuelve `blob`; el UPDATE devuelve `afectadas`. Registra los UPDATE. */
function dbConBlob(blob, afectadas = 1) {
    const updates = [];
    db.query.mockImplementation(async (sql, params) => {
        if (/SELECT archivo_contenido/.test(sql)) {
            return [[{ archivo_contenido: blob }]];
        }
        if (/^\s*UPDATE proveedor_facturas/.test(sql)) {
            updates.push({ sql, params });
            return [{ affectedRows: afectadas }];
        }
        return [[]];
    });
    return updates;
}

describe('migrarFactura', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        storage.subir.mockResolvedValue(KEY);
        storage.leer.mockResolvedValue({ contenido: JPEG, contentType: 'image/jpeg' });
        storage.borrar.mockResolvedValue(true);
    });

    it('sube, verifica la huella y recién entonces anula la copia de la base (UPDATE solo si aún no tenía ruta)', async () => {
        const updates = dbConBlob(JPEG);
        await expect(migrarFactura(FILA, { conservar: false })).resolves.toBe(KEY);

        expect(storage.subir).toHaveBeenCalledWith(JPEG, { tenantId: 7, fecha: '2026-10-05' });
        expect(storage.leer).toHaveBeenCalledWith(KEY, 7);
        expect(updates).toHaveLength(1);
        expect(updates[0].sql).toMatch(/archivo_contenido = NULL/);
        expect(updates[0].sql).toMatch(/archivo_key IS NULL/);
        expect(updates[0].params).toEqual([KEY, 12]);
        expect(storage.borrar).not.toHaveBeenCalled();
    });

    it('con --conservar guarda la ruta pero NO libera la copia de la base', async () => {
        const updates = dbConBlob(JPEG);
        await migrarFactura(FILA, { conservar: true });
        expect(updates[0].sql).toMatch(/archivo_contenido = archivo_contenido/);
        expect(updates[0].sql).not.toMatch(/archivo_contenido = NULL/);
    });

    it('si lo que quedó en R2 NO coincide con la original: no toca la base, borra lo subido y falla', async () => {
        const updates = dbConBlob(JPEG);
        storage.leer.mockResolvedValue({ contenido: OTRO, contentType: 'image/jpeg' });
        await expect(migrarFactura(FILA, { conservar: false })).rejects.toThrow(/no coincide/);
        expect(updates).toHaveLength(0);
        expect(storage.borrar).toHaveBeenCalledWith(KEY, 7);
    });

    it('si otro proceso ya migró la fila (UPDATE sin filas afectadas), borra el archivo que acaba de subir', async () => {
        dbConBlob(JPEG, 0);
        await expect(migrarFactura(FILA, { conservar: false })).rejects.toThrow(/ya había sido migrada/);
        expect(storage.borrar).toHaveBeenCalledWith(KEY, 7);
    });

    it('un archivo guardado que no es imagen ni PDF no se sube ni se toca', async () => {
        const updates = dbConBlob(Buffer.from('<html>no soy una factura</html>'));
        await expect(migrarFactura(FILA, { conservar: false })).rejects.toThrow(/no es JPG, PNG, WebP ni PDF/);
        expect(storage.subir).not.toHaveBeenCalled();
        expect(updates).toHaveLength(0);
    });

    it('si R2 falla al subir, no se toca la base', async () => {
        const updates = dbConBlob(JPEG);
        storage.subir.mockRejectedValue(new Error('R2 caído'));
        await expect(migrarFactura(FILA, { conservar: false })).rejects.toThrow('R2 caído');
        expect(updates).toHaveLength(0);
    });
});

describe('main (simulación por defecto)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
        storage.configurado = true;
    });
    afterEach(() => {
        console.log.mockRestore();
        console.error.mockRestore();
    });

    it('sin --ejecutar solo cuenta: no sube nada ni escribe en la base', async () => {
        db.query.mockResolvedValue([
            [
                { id: 1, archivo_size: 100 },
                { id: 2, archivo_size: 200 }
            ]
        ]);
        await expect(main()).resolves.toBe(0);
        expect(storage.subir).not.toHaveBeenCalled();
        expect(db.query).toHaveBeenCalledTimes(1);
        expect(db.query.mock.calls[0][0]).toMatch(/^\s*SELECT/);
        expect(console.log.mock.calls.flat().join(' ')).toMatch(/SIMULACI/);
    });

    it('sin R2 configurado se detiene con error y no consulta la base', async () => {
        storage.configurado = false;
        await expect(main()).resolves.toBe(1);
        expect(db.query).not.toHaveBeenCalled();
    });
});
