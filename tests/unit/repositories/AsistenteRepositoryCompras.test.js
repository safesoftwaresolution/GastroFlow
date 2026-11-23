const db = require('../../../config/database');
const AsistenteRepository = require('../../../repositories/Tenant/AsistenteRepository');

jest.mock('../../../config/database', () => ({ query: jest.fn() }));

describe('AsistenteRepository.comprasPorProveedor', () => {
    beforeEach(() => {
        jest.resetAllMocks();
        db.query.mockResolvedValue([[{ nombre: 'Distri', total: '800000', facturas: 4 }]]);
    });

    it('agrupa las facturas de proveedor del tenant por proveedor, de mayor a menor, dentro del rango', async () => {
        const filas = await AsistenteRepository.comprasPorProveedor(7, '2026-11-01', '2026-11-12', 5);

        const [sql, params] = db.query.mock.calls[0];
        const plano = sql.replace(/\s+/g, ' ');
        expect(plano).toMatch(/FROM proveedor_facturas pf/);
        expect(plano).toMatch(/pf\.tenant_id = \?/);
        expect(plano).toMatch(/p\.tenant_id = pf\.tenant_id/);
        expect(plano).toMatch(/pf\.fecha_emision BETWEEN \? AND \?/);
        expect(plano).toMatch(/ORDER BY total DESC/);
        expect(params).toEqual([7, '2026-11-01', '2026-11-12', 5]);
        expect(filas).toEqual([{ nombre: 'Distri', total: '800000', facturas: 4 }]);
    });
});
