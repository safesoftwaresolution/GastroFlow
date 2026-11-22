jest.mock('../../../config/database', () => ({ query: jest.fn() }));

const db = require('../../../config/database');
const ProveedorFacturaRepository = require('../../../repositories/Tenant/ProveedorFacturaRepository');

describe('ProveedorFacturaRepository: SQL del archivo en R2', () => {
    beforeEach(() => jest.clearAllMocks());

    it('el INSERT tiene tantas columnas como valores y en el orden correcto (archivo_key incluida)', async () => {
        db.query.mockResolvedValue([{ insertId: 55 }]);
        const buffer = Buffer.from('contenido');
        const id = await ProveedorFacturaRepository.create(7, {
            proveedor_id: 1,
            numero_factura: 'FE-1',
            fecha_emision: '2026-11-18',
            fecha_vencimiento: '2026-12-18',
            monto_total: '119000',
            archivo_nombre: 'f.jpg',
            archivo_contenido: null,
            archivo_key: 'facturas/7-x/2026/11/u.jpg',
            archivo_tipo: 'image/jpeg',
            archivo_size: 1234,
            notas: 'n'
        });

        expect(id).toBe(55);
        const [sql, valores] = db.query.mock.calls[0];
        const columnas = /\(([^)]*)\)\s*VALUES/
            .exec(sql)[1]
            .split(',')
            .map(c => c.trim());
        expect(columnas).toHaveLength(valores.length);
        expect((sql.match(/\?/g) || []).length).toBe(valores.length);
        const dato = Object.fromEntries(columnas.map((c, i) => [c, valores[i]]));
        expect(dato).toMatchObject({
            tenant_id: 7,
            proveedor_id: 1,
            numero_factura: 'FE-1',
            monto_total: 119000,
            archivo_nombre: 'f.jpg',
            archivo_contenido: null,
            archivo_key: 'facturas/7-x/2026/11/u.jpg',
            archivo_tipo: 'image/jpeg',
            archivo_size: 1234
        });

        // Sin R2 (modo escritorio) el contenido va a la base y la ruta queda vacía.
        db.query.mockClear();
        await ProveedorFacturaRepository.create(7, {
            proveedor_id: 1,
            archivo_nombre: 'f.pdf',
            archivo_contenido: buffer,
            archivo_tipo: 'application/pdf',
            archivo_size: 9
        });
        const [, v2] = db.query.mock.calls[0];
        const c2 = /\(([^)]*)\)\s*VALUES/
            .exec(db.query.mock.calls[0][0])[1]
            .split(',')
            .map(c => c.trim());
        expect(v2[c2.indexOf('archivo_contenido')]).toBe(buffer);
        expect(v2[c2.indexOf('archivo_key')]).toBeNull();
    });

    it('findArchivoKey y findArchivoKeysPorProveedor siempre filtran por el restaurante', async () => {
        db.query.mockResolvedValueOnce([[{ archivo_key: 'k1' }]]);
        await expect(ProveedorFacturaRepository.findArchivoKey(55, 7)).resolves.toBe('k1');
        expect(db.query.mock.calls[0][0]).toMatch(/tenant_id = \?/);
        expect(db.query.mock.calls[0][1]).toEqual([55, 7]);

        db.query.mockResolvedValueOnce([[]]);
        await expect(ProveedorFacturaRepository.findArchivoKey(56, 7)).resolves.toBeNull();

        db.query.mockResolvedValueOnce([[{ archivo_key: 'a' }, { archivo_key: 'b' }]]);
        await expect(ProveedorFacturaRepository.findArchivoKeysPorProveedor(3, 7)).resolves.toEqual(['a', 'b']);
        expect(db.query.mock.calls[2][0]).toMatch(/tenant_id = \?/);
        expect(db.query.mock.calls[2][0]).toMatch(/archivo_key IS NOT NULL/);
        expect(db.query.mock.calls[2][1]).toEqual([3, 7]);
    });
});
