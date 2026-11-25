jest.mock('../../../services/Admin/LandingSettingsService', () => ({
    getAll: jest.fn(),
    update: jest.fn()
}));

const LandingSettingsService = require('../../../services/Admin/LandingSettingsService');
const LandingController = require('../../../app/Http/Controllers/Admin/LandingController');

const respuesta = () => ({ redirect: jest.fn(), render: jest.fn(), status: jest.fn().mockReturnThis() });

describe('LandingController.update (solo textos legales)', () => {
    beforeEach(() => jest.clearAllMocks());

    it('guarda solo las cuatro claves legales e ignora el resto del formulario', async () => {
        LandingSettingsService.update.mockResolvedValue(true);
        const res = respuesta();

        await LandingController.update(
            {
                body: {
                    _csrf: 'token',
                    privacy_policy: '<p>Privacidad</p>',
                    terms_conditions: '<p>Términos</p>',
                    cookies_policy: '<p>Cookies</p>',
                    refund_policy: '<p>Reembolsos</p>',
                    hero_title: 'Título inyectado',
                    whatsapp_number: '570000000000',
                    color_primary: '#000000'
                }
            },
            res
        );

        expect(LandingSettingsService.update).toHaveBeenCalledTimes(1);
        expect(LandingSettingsService.update).toHaveBeenCalledWith({
            privacy_policy: '<p>Privacidad</p>',
            terms_conditions: '<p>Términos</p>',
            cookies_policy: '<p>Cookies</p>',
            refund_policy: '<p>Reembolsos</p>'
        });
        expect(res.redirect).toHaveBeenCalledWith('/admin/landing?success=true');
    });

    it('no toca una clave legal que no llegó en el formulario', async () => {
        LandingSettingsService.update.mockResolvedValue(true);
        const res = respuesta();

        await LandingController.update({ body: { privacy_policy: '<p>Solo esta</p>', hero_title: 'x' } }, res);

        expect(LandingSettingsService.update).toHaveBeenCalledWith({ privacy_policy: '<p>Solo esta</p>' });
    });

    it('si el servicio falla redirige con el mensaje de error', async () => {
        LandingSettingsService.update.mockRejectedValue(new Error('db caída'));
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const res = respuesta();

        await LandingController.update({ body: { privacy_policy: '<p>x</p>' } }, res);

        expect(res.redirect).toHaveBeenCalledWith(
            `/admin/landing?error=${encodeURIComponent('Error al guardar la configuración')}`
        );
        console.error.mockRestore();
    });
});
