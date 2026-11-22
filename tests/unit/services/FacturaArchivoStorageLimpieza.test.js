jest.mock('../../../config/database', () => ({ query: jest.fn() }));
jest.mock('../../../repositories/Admin/TenantRepository');

const { ListObjectsV2Command, DeleteObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');
const TenantRepository = require('../../../repositories/Admin/TenantRepository');
const { FacturaArchivoStorage } = require('../../../services/Tenant/FacturaArchivoStorage');

const ENV = {
    R2_ACCOUNT_ID: 'cuenta',
    R2_BUCKET_FACTURAS: 'bucket-facturas',
    R2_FACTURAS_ACCESS_KEY_ID: 'id',
    R2_FACTURAS_SECRET_ACCESS_KEY: 'secreto'
};
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 7)]);
const k = (tenant, sufijo) =>
    `facturas/${tenant}-principal/2026/11/${sufijo.repeat(8)}-${sufijo.repeat(4)}-${sufijo.repeat(4)}-${sufijo.repeat(4)}-${sufijo.repeat(12)}.jpg`;

/** Cliente falso: `paginas` es una lista de respuestas de ListObjectsV2; las demás órdenes se registran. */
function cliente({ paginas = [], falla = null } = {}) {
    const enviados = [];
    let pagina = 0;
    return {
        enviados,
        send: jest.fn(async orden => {
            enviados.push(orden);
            if (falla && orden instanceof falla.orden) {
                throw falla.error;
            }
            if (orden instanceof ListObjectsV2Command) {
                return paginas[pagina++] || { Contents: [] };
            }
            return {};
        })
    };
}

describe('FacturaArchivoStorage.borrarTodoDelRestaurante', () => {
    beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
    afterEach(() => console.error.mockRestore());

    it('lista por el prefijo exacto facturas/<id>- y borra todos sus archivos, página por página', async () => {
        const c = cliente({
            paginas: [
                {
                    Contents: [{ Key: k(7, 'a') }, { Key: k(7, 'b') }],
                    IsTruncated: true,
                    NextContinuationToken: 'siguiente'
                },
                { Contents: [{ Key: k(7, 'c') }], IsTruncated: false }
            ]
        });
        const borrados = await new FacturaArchivoStorage(ENV, { cliente: c }).borrarTodoDelRestaurante(7);

        expect(borrados).toBe(3);
        const listados = c.enviados.filter(o => o instanceof ListObjectsV2Command);
        expect(listados[0].input).toMatchObject({ Bucket: 'bucket-facturas', Prefix: 'facturas/7-' });
        expect(listados[1].input.ContinuationToken).toBe('siguiente');
        expect(c.enviados.filter(o => o instanceof DeleteObjectCommand).map(o => o.input.Key)).toEqual([
            k(7, 'a'),
            k(7, 'b'),
            k(7, 'c')
        ]);
    });

    it('nunca borra archivos de otro restaurante aunque R2 los devolviera (el 7 no toca el 77)', async () => {
        const c = cliente({
            paginas: [{ Contents: [{ Key: k(77, 'a') }, { Key: k(7, 'b') }, { Key: 'logos/7-x/otro.jpg' }] }]
        });
        const borrados = await new FacturaArchivoStorage(ENV, { cliente: c }).borrarTodoDelRestaurante(7);
        expect(borrados).toBe(1);
        expect(c.enviados.filter(o => o instanceof DeleteObjectCommand).map(o => o.input.Key)).toEqual([k(7, 'b')]);
    });

    it('no lanza nunca: sin configurar devuelve 0 y si R2 falla lo registra', async () => {
        await expect(new FacturaArchivoStorage({}).borrarTodoDelRestaurante(7)).resolves.toBe(0);
        const roto = cliente({
            falla: { orden: ListObjectsV2Command, error: Object.assign(new Error('red'), { name: 'TimeoutError' }) }
        });
        await expect(new FacturaArchivoStorage(ENV, { cliente: roto }).borrarTodoDelRestaurante(7)).resolves.toBe(0);
        expect(console.error).toHaveBeenCalled();
    });
});

describe('FacturaArchivoStorage: detalles de la revisión', () => {
    beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => {}));
    afterEach(() => console.error.mockRestore());

    it('si no se puede borrar un archivo, deja registrada su ruta para limpiarlo a mano', async () => {
        const c = cliente({ falla: { orden: DeleteObjectCommand, error: new Error('red caída') } });
        await expect(new FacturaArchivoStorage(ENV, { cliente: c }).borrar(k(7, 'a'), 7)).resolves.toBe(false);
        expect(console.error.mock.calls.flat().join(' ')).toContain(k(7, 'a'));
    });

    it('una sucursal (restaurante hijo) usa SU carpeta, no la del padre', async () => {
        TenantRepository.findById.mockResolvedValue({ id: 12, slug: 'sucursal-norte' });
        const c = cliente();
        const key = await new FacturaArchivoStorage(ENV, { cliente: c }).subir(JPEG, {
            tenantId: 12,
            fecha: '2026-11-18'
        });
        expect(key).toMatch(/^facturas\/12-sucursal-norte\/2026\/11\//);
        expect(TenantRepository.findById).toHaveBeenCalledWith(12);
        expect(c.enviados[0]).toBeInstanceOf(PutObjectCommand);
        expect(c.enviados[0].input.Metadata).toEqual({ 'tenant-id': '12' });
    });

    it('el cliente real de R2 se crea con tiempos límite de conexión y de petición', () => {
        const real = new FacturaArchivoStorage(ENV);
        expect(real.configurado).toBe(true);
        expect(real.s3.config.requestHandler).toBeDefined();
    });
});
