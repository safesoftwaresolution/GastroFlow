jest.mock('../../../config/database', () => ({
    query: jest.fn()
}));

const db = require('../../../config/database');
const FinanzasRepository = require('../../../repositories/Tenant/FinanzasRepository');

describe('FinanzasRepository: consultas sargables sobre fecha_movimiento', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        db.query.mockResolvedValue([[]]);
    });

    test('getResumenPeriodo, getPorCategoria, getHistoricoDiario y getMovimientosPeriodo filtran directo por fecha_movimiento (sin COALESCE que desactive idx_caja_mov_fecha)', async () => {
        await FinanzasRepository.getResumenPeriodo(1, '2026-11-01', '2026-11-30');
        await FinanzasRepository.getPorCategoria(1, 'salida', '2026-11-01', '2026-11-30');
        await FinanzasRepository.getHistoricoDiario(1, '2026-11-01', '2026-11-30');
        await FinanzasRepository.getMovimientosPeriodo(1, '2026-11-01', '2026-11-30');

        expect(db.query).toHaveBeenCalledTimes(4);
        for (const [sql] of db.query.mock.calls) {
            expect(sql).toMatch(/fecha_movimiento BETWEEN \? AND \?/);
            expect(sql).not.toMatch(/COALESCE\(fecha_movimiento/i);
        }
    });
});
