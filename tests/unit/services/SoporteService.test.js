jest.mock('../../../repositories/Shared/SoporteRepository');
jest.mock('../../../repositories/Shared/JobQueueRepository');
jest.mock('../../../utils/logger', () => ({ warn: jest.fn(), error: jest.fn(), info: jest.fn() }));

const SoporteRepository = require('../../../repositories/Shared/SoporteRepository');
const JobQueueRepository = require('../../../repositories/Shared/JobQueueRepository');
const SoporteService = require('../../../services/Shared/SoporteService');

describe('SoporteService', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('escapa HTML en la creación de tickets y en la respuesta del admin (previene XSS en correo)', async () => {
        SoporteRepository.create.mockResolvedValue(42);
        JobQueueRepository.encolar.mockResolvedValue(1);

        await SoporteService.crearTicket({
            tenant: { id: 7, nombre: 'Restaurante <script>alert(1)</script>' },
            user: { id: 3, nombre_completo: 'Juan "Admin"' },
            tipo: 'bug',
            descripcion: '<img src=x onerror=alert(1)>'
        });

        expect(SoporteRepository.create).toHaveBeenCalledWith({
            tenantId: 7,
            usuarioId: 3,
            tipo: 'bug',
            descripcion: '<img src=x onerror=alert(1)>'
        });
        const payloadCreacion = JobQueueRepository.encolar.mock.calls[0][1];
        expect(payloadCreacion.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
        expect(payloadCreacion.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
        expect(payloadCreacion.html).not.toContain('<script>');

        SoporteRepository.saveRespuestaAdmin.mockResolvedValue(true);
        SoporteRepository.findWithUserById.mockResolvedValue({
            id: 42,
            email: 'cliente@test.com',
            nombre_completo: 'Ana <b>Test</b>',
            descripcion: 'Mi pregunta <script>malicioso()</script>'
        });

        await SoporteService.responderTicket(42, 'Respuesta con <a href="javascript:evil()">link</a>');

        expect(SoporteRepository.saveRespuestaAdmin).toHaveBeenCalledWith(
            42,
            'Respuesta con <a href="javascript:evil()">link</a>'
        );
        const payloadRespuesta = JobQueueRepository.encolar.mock.calls[1][1];
        expect(payloadRespuesta.to).toBe('cliente@test.com');
        expect(payloadRespuesta.html).toContain('&lt;script&gt;malicioso()&lt;/script&gt;');
        expect(payloadRespuesta.html).toContain('&lt;a href=&quot;javascript:evil()&quot;&gt;link&lt;/a&gt;');
        expect(payloadRespuesta.html).not.toContain('<script>');
    });
});
