jest.mock('../../../config/database', () => ({ query: jest.fn() }));

const db = require('../../../config/database');
const MenuQRRepository = require('../../../repositories/Public/MenuQRRepository');

const haceHoras = horas => new Date(Date.now() - horas * 60 * 60 * 1000);
const mesa = horas => ({ id: 5, qr_session_id: 'sesion-anterior', last_qr_activity: haceHoras(horas) });

describe('MenuQRRepository.getMesaByQRToken: sesión QR al escanear', () => {
    beforeEach(() => {
        db.query.mockReset();
    });

    test('renueva una sesión vencida para que volver a escanear sí permita pedir', async () => {
        db.query.mockResolvedValueOnce([[mesa(3)]]).mockResolvedValueOnce([{ affectedRows: 1 }]);

        const resultado = await MenuQRRepository.getMesaByQRToken('tok', 1);

        expect(resultado.qr_session_id).not.toBe('sesion-anterior');
        expect(db.query.mock.calls[1][0]).toMatch(/SET qr_session_id = \?, last_qr_activity = NOW\(\)/);
        expect(db.query.mock.calls[1][1]).toEqual([resultado.qr_session_id, 5, 'sesion-anterior']);
    });

    test('conserva la sesión vigente: otros celulares de la mesa no la pierden', async () => {
        db.query.mockResolvedValueOnce([[mesa(1)]]);

        const resultado = await MenuQRRepository.getMesaByQRToken('tok', 1);

        expect(resultado.qr_session_id).toBe('sesion-anterior');
        expect(db.query).toHaveBeenCalledTimes(1);
    });

    test('si otro celular renovó primero, usa esa sesión en vez de reemplazarla', async () => {
        db.query
            .mockResolvedValueOnce([[mesa(3)]])
            .mockResolvedValueOnce([{ affectedRows: 0 }])
            .mockResolvedValueOnce([[{ qr_session_id: 'sesion-del-otro-celular' }]]);

        const resultado = await MenuQRRepository.getMesaByQRToken('tok', 1);

        expect(db.query.mock.calls[1][0]).toMatch(/WHERE id = \? AND qr_session_id <=> \?/);
        expect(resultado.qr_session_id).toBe('sesion-del-otro-celular');
    });
});
