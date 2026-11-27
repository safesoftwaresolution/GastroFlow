const crypto = require('crypto');
const cacheService = require('../services/Shared/CacheService');
const { getClientIp } = require('../utils/clientIp');

// Rutas donde nunca se interceptan ni cachean respuestas (login devuelve el token; los webhooks
// los firma un tercero y se deduplican por su propio id de evento).
const RUTAS_EXCLUIDAS = [/^\/auth(\/|$)/, /^\/webhooks?(\/|$)/];
const MAX_KEY_LENGTH = 128;

/**
 * Determina si una carga útil enviada por `res.send` es realmente JSON cacheable
 * (y no HTML renderizado por `res.render()`).
 */
function extraerJsonCacheable(res, body) {
    const contentType = String(
        (typeof res.getHeader === 'function' && (res.getHeader('Content-Type') || res.getHeader('content-type'))) || ''
    ).toLowerCase();

    if (contentType.includes('text/html')) {
        return null;
    }

    if (typeof body === 'object' && body !== null && !Buffer.isBuffer(body)) {
        return { parsedBody: body, contentType: contentType || 'application/json' };
    }

    if (typeof body === 'string') {
        const trimmed = body.trim();
        if (!trimmed || trimmed.startsWith('<')) {
            return null;
        }
        try {
            const parsed = JSON.parse(trimmed);
            if (typeof parsed === 'object' && parsed !== null) {
                return { parsedBody: parsed, contentType: contentType || 'application/json' };
            }
        } catch (_) {
            return null;
        }
    }

    return null;
}

/**
 * Identidad con la que se aísla la clave: este middleware corre antes de requireAuth, así que no hay
 * req.user; se usa un hash del token de sesión (cookie o Bearer). Sin sesión, la IP del cliente.
 * Así la misma llave enviada por otro usuario/tenant o sin autenticar nunca recibe la respuesta ajena.
 */
function alcanceDeIdentidad(req) {
    const auth = req.headers.authorization;
    const bearer = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : null;
    const token = (req.cookies && req.cookies.auth_token) || bearer;
    if (token) {
        return `u:${crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 32)}`;
    }
    return `anon:${getClientIp(req)}`;
}

/**
 * Middleware de Idempotencia para Express
 * Protege contra peticiones duplicadas y dobles clics en operaciones mutativas (POST, PUT, DELETE).
 * Utiliza CacheService para el bloqueo por clave de idempotencia y prevención de colisiones.
 */
module.exports = function (req, res, next) {
    const mutatingMethods = ['POST', 'PUT', 'PATCH', 'DELETE'];

    // Solo interceptar peticiones mutativas
    if (!mutatingMethods.includes(req.method)) {
        return next();
    }

    const rawKey = req.headers['idempotency-key'] || req.headers['Idempotency-Key'];
    if (!rawKey) {
        return next(); // Si no hay llave, continuar de manera estándar (no-idempotente)
    }

    const key = String(rawKey).trim();
    if (!key) {
        return next();
    }
    if (key.length > MAX_KEY_LENGTH) {
        return res.status(400).json({
            error: `La cabecera Idempotency-Key no puede superar ${MAX_KEY_LENGTH} caracteres.`
        });
    }

    const ruta = String(req.originalUrl || req.url || '').split('?')[0];
    if (RUTAS_EXCLUIDAS.some(re => re.test(ruta))) {
        return next();
    }

    const huella = `${alcanceDeIdentidad(req)}:${req.method}:${ruta}:${key}`;
    const cacheKey = `idemp:${huella}`;
    const processingKey = `idemp_processing:${huella}`;

    // 1. Verificar si la respuesta ya está cacheada
    const cachedResponse = cacheService.get(cacheKey);
    if (cachedResponse) {
        // eslint-disable-next-line no-console
        console.log(`[Idempotencia] Bloqueada petición duplicada para la llave: ${key}`);
        res.status(cachedResponse.status);

        if (cachedResponse.headers) {
            Object.keys(cachedResponse.headers).forEach(h => {
                res.setHeader(h, cachedResponse.headers[h]);
            });
        }

        return res.json(cachedResponse.body);
    }

    // 2. Controlar colisión de peticiones concurrentes simultáneas (doble clic rápido)
    const isProcessing = cacheService.get(processingKey);
    if (isProcessing) {
        return res.status(409).json({
            error: 'Esta petición ya se está procesando actualmente. Por favor, espere un momento.'
        });
    }

    // Marcar como "procesando" con un bloqueo de seguridad de 30 segundos
    cacheService.set(processingKey, true, 30);

    const liberarProcesando = () => {
        cacheService.delete(processingKey);
    };

    // res.redirect() y res.end() no pasan por res.json/res.send: se libera al terminar la respuesta.
    // Que el cliente se desconecte ('close') NO libera: el handler sigue ejecutándose y un reintento
    // duplicaría la operación. Si nunca responde, el bloqueo vence solo a los 30 segundos.
    if (typeof res.on === 'function') {
        res.on('finish', liberarProcesando);
    }
    if (typeof res.end === 'function') {
        const originalEnd = res.end;
        res.end = function (...args) {
            liberarProcesando();
            return originalEnd.apply(this, args);
        };
    }

    // 3. Interceptar res.json para guardar de manera transparente la respuesta exitosa
    const originalJson = res.json;
    res.json = function (body) {
        liberarProcesando(); // Liberar bloqueo de procesamiento

        // Solo cachear respuestas exitosas (status 2xx)
        if (res.statusCode >= 200 && res.statusCode < 300) {
            cacheService.set(
                cacheKey,
                {
                    status: res.statusCode,
                    body: body,
                    headers: {
                        'Content-Type': 'application/json'
                    }
                },
                1800
            ); // Mantener en caché por 30 minutos (1800 segundos)
        }

        return originalJson.call(this, body);
    };

    // 4. Interceptar res.send: libera siempre el bloqueo, pero NUNCA cachea HTML (res.render)
    const originalSend = res.send;
    res.send = function (body) {
        const alreadyHandled = cacheService.get(cacheKey);
        liberarProcesando();

        if (!alreadyHandled && res.statusCode >= 200 && res.statusCode < 300) {
            const jsonCacheable = extraerJsonCacheable(res, body);
            if (jsonCacheable) {
                cacheService.set(
                    cacheKey,
                    {
                        status: res.statusCode,
                        body: jsonCacheable.parsedBody,
                        headers: {
                            'Content-Type': jsonCacheable.contentType
                        }
                    },
                    1800
                );
            }
        }
        return originalSend.call(this, body);
    };

    next();
};
