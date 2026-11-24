const GroqVision = require('../../../services/Tenant/Asistente/llm/GroqVision');
const {
    crearLectorImagenes,
    crearLectorFacturas,
    facturasConfigurado,
    MODELO_VISION_DEFECTO
} = require('../../../services/Tenant/Asistente/llm');

const IMAGEN = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);
const ENTRADA = { imagen: IMAGEN, mime: 'image/jpeg', sistema: 'SIS', instruccion: 'INS' };

const respuesta = (cuerpo, { ok = true, status = 200, headers = {} } = {}) => ({
    ok,
    status,
    headers: { get: nombre => headers[nombre.toLowerCase()] ?? null },
    json: async () => cuerpo
});

describe('GroqVision.leer', () => {
    it('envía la imagen como data URL con modelo, JSON mode y la clave en el encabezado', async () => {
        const fetchImpl = jest
            .fn()
            .mockResolvedValue(respuesta({ choices: [{ message: { content: '{"productos":[]}' } }] }));
        const visor = new GroqVision({ apiKey: 'CLAVE', model: 'modelo-x', fetchImpl });

        await expect(visor.leer(ENTRADA)).resolves.toBe('{"productos":[]}');

        const [url, opciones] = fetchImpl.mock.calls[0];
        expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
        expect(opciones.headers.Authorization).toBe('Bearer CLAVE');
        const cuerpo = JSON.parse(opciones.body);
        expect(cuerpo).toMatchObject({
            model: 'modelo-x',
            temperature: 0,
            stream: false,
            response_format: { type: 'json_object' }
        });
        expect(cuerpo.messages[0]).toEqual({ role: 'system', content: 'SIS' });
        expect(cuerpo.messages[1].content[0]).toEqual({ type: 'text', text: 'INS' });
        expect(cuerpo.messages[1].content[1].image_url.url).toBe(`data:image/jpeg;base64,${IMAGEN.toString('base64')}`);
    });

    it('sin clave no llama a la red', async () => {
        const fetchImpl = jest.fn();
        const visor = new GroqVision({ apiKey: '', model: 'm', fetchImpl });
        await expect(visor.leer(ENTRADA)).rejects.toMatchObject({ codigo: 'no_configurado' });
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it.each([
        [{ imagen: Buffer.alloc(0), mime: 'image/jpeg' }],
        [{ imagen: IMAGEN, mime: 'application/pdf' }],
        [{ imagen: 'no es un buffer', mime: 'image/jpeg' }]
    ])('rechaza entradas inválidas sin llamar a la red', async entrada => {
        const fetchImpl = jest.fn();
        const visor = new GroqVision({ apiKey: 'K', model: 'm', fetchImpl });
        await expect(visor.leer({ ...ENTRADA, ...entrada })).rejects.toMatchObject({ codigo: 'respuesta_invalida' });
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('traduce el 429 con el tiempo de espera', async () => {
        const fetchImpl = jest
            .fn()
            .mockResolvedValue(respuesta({}, { ok: false, status: 429, headers: { 'retry-after': '12' } }));
        const visor = new GroqVision({ apiKey: 'K', model: 'm', fetchImpl });
        await expect(visor.leer(ENTRADA)).rejects.toMatchObject({ codigo: 'limite', reintentarEnSegundos: 12 });
    });

    it('un error del proveedor no filtra su cuerpo ni la clave', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const fetchImpl = jest
            .fn()
            .mockResolvedValue(respuesta({ error: 'secreto-del-proveedor' }, { ok: false, status: 500 }));
        const visor = new GroqVision({ apiKey: 'CLAVE-SECRETA', model: 'm', fetchImpl });
        const error = await visor.leer(ENTRADA).catch(e => e);
        expect(error.codigo).toBe('proveedor');
        expect(error.message).not.toMatch(/secreto|CLAVE/);
        console.error.mockRestore();
    });

    it('una respuesta sin contenido es inválida', async () => {
        const fetchImpl = jest.fn().mockResolvedValue(respuesta({ choices: [{ message: { content: '  ' } }] }));
        const visor = new GroqVision({ apiKey: 'K', model: 'm', fetchImpl });
        await expect(visor.leer(ENTRADA)).rejects.toMatchObject({ codigo: 'respuesta_invalida' });
    });

    it('vence el tiempo máximo', async () => {
        const fetchImpl = jest.fn(
            (_url, { signal }) =>
                new Promise((_resolve, reject) =>
                    signal.addEventListener('abort', () =>
                        reject(Object.assign(new Error('x'), { name: 'AbortError' }))
                    )
                )
        );
        const visor = new GroqVision({ apiKey: 'K', model: 'm', timeoutMs: 20, fetchImpl });
        await expect(visor.leer(ENTRADA)).rejects.toMatchObject({ codigo: 'timeout' });
    });
});

describe('crearLectorImagenes', () => {
    it('usa el modelo por defecto y permite fijarlo por entorno', () => {
        expect(crearLectorImagenes({ GROQ_API_KEY: ' k ' }).model).toBe(MODELO_VISION_DEFECTO);
        expect(crearLectorImagenes({ GROQ_API_KEY: 'k', GROQ_VISION_MODEL: 'otro/modelo' }).model).toBe('otro/modelo');
        expect(crearLectorImagenes({ GROQ_API_KEY: ' k ' }).apiKey).toBe('k');
    });
});

describe('lector de facturas (FACTURAS_GROQ)', () => {
    it('usa FACTURAS_GROQ y, si no existe, la clave general GROQ_API_KEY', () => {
        expect(crearLectorFacturas({ FACTURAS_GROQ: ' propia ', GROQ_API_KEY: 'general' }).apiKey).toBe('propia');
        expect(crearLectorFacturas({ GROQ_API_KEY: 'general' }).apiKey).toBe('general');
        expect(crearLectorFacturas({}).apiKey).toBe('');
    });

    it('el modelo sale de GROQ_FACTURAS_MODEL, luego de GROQ_VISION_MODEL y luego del defecto', () => {
        const base = { FACTURAS_GROQ: 'k' };
        expect(
            crearLectorFacturas({ ...base, GROQ_FACTURAS_MODEL: 'a/facturas', GROQ_VISION_MODEL: 'b/vision' }).model
        ).toBe('a/facturas');
        expect(crearLectorFacturas({ ...base, GROQ_VISION_MODEL: 'b/vision' }).model).toBe('b/vision');
        expect(crearLectorFacturas(base).model).toBe(MODELO_VISION_DEFECTO);
    });

    it('facturasConfigurado es true solo si hay alguna de las dos claves', () => {
        expect(facturasConfigurado({ FACTURAS_GROQ: 'k' })).toBe(true);
        expect(facturasConfigurado({ GROQ_API_KEY: 'k' })).toBe(true);
        expect(facturasConfigurado({ FACTURAS_GROQ: '   ', GROQ_API_KEY: '' })).toBe(false);
        expect(facturasConfigurado({})).toBe(false);
    });
});

describe('GroqVision.leer con varias imágenes (factura larga)', () => {
    const OTRA = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8]);
    const lector = () =>
        new GroqVision({
            apiKey: 'CLAVE',
            model: 'm',
            fetchImpl: jest.fn().mockResolvedValue(respuesta({ choices: [{ message: { content: '{}' } }] }))
        });

    it('manda todas las imágenes en el mismo mensaje y en el orden recibido', async () => {
        const visor = lector();
        await visor.leer({
            imagenes: [
                { imagen: IMAGEN, mime: 'image/jpeg' },
                { imagen: OTRA, mime: 'image/png' }
            ],
            sistema: 'SIS',
            instruccion: 'INS'
        });
        const contenido = JSON.parse(visor.fetchImpl.mock.calls[0][1].body).messages[1].content;
        expect(contenido).toHaveLength(3);
        expect(contenido[0]).toEqual({ type: 'text', text: 'INS' });
        expect(contenido[1].image_url.url).toBe(`data:image/jpeg;base64,${IMAGEN.toString('base64')}`);
        expect(contenido[2].image_url.url).toBe(`data:image/png;base64,${OTRA.toString('base64')}`);
    });

    it('rechaza sin llamar a la red: lista vacía, más de 5, o una imagen inválida', async () => {
        const visor = lector();
        const ok = { imagen: IMAGEN, mime: 'image/jpeg' };
        const casos = [
            [],
            Array(6).fill(ok),
            [ok, { imagen: Buffer.alloc(0), mime: 'image/jpeg' }],
            [ok, { imagen: IMAGEN, mime: 'image/gif' }]
        ];
        for (const imagenes of casos) {
            await expect(visor.leer({ imagenes, sistema: 'S', instruccion: 'I' })).rejects.toMatchObject({
                codigo: 'respuesta_invalida'
            });
        }
        expect(visor.fetchImpl).not.toHaveBeenCalled();
    });
});
