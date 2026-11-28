/**
 * RedisBus - Adaptador ligero de Redis (Pub/Sub + Distributed Locks) sin dependencias
 * externas (implementa protocolo RESP2 directo sobre node:net / node:tls).
 *
 * Propósito arquitectónico:
 *  1. Permitir escalar GastroFlow horizontalmente (N réplicas en Railway) manteniendo:
 *     - Notificaciones SSE en tiempo real entre todas las instancias (RealtimeEvents).
 *     - Invalidación instantánea de la caché L1 en memoria (CacheService) entre nodos.
 *     - Ejecución única de tareas programadas / cron jobs mediante candados distribuidos.
 *  2. Degradación elegante (Graceful Fallback):
 *     - Si REDIS_URL no está definido (desarrollo local, tests o modo Electron Desktop
 *       offline), o si Redis cae temporalmente, el sistema sigue operando en memoria
 *       local sin tumbar peticiones.
 */

const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');
const EventEmitter = require('node:events');
const logger = require('../../utils/logger');

const DEFAULT_CHANNEL = 'gf:bus';
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30000;
const COMMAND_TIMEOUT_MS = 3000;

const UNLOCK_LUA_SCRIPT =
    "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
const RENEW_LUA_SCRIPT =
    "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";

/**
 * Codifica un arreglo de argumentos al protocolo RESP2 de Redis.
 * @param {Array<string|number>} args
 * @returns {Buffer}
 */
function encodeRespCommand(args) {
    const parts = [`*${args.length}\r\n`];
    for (const arg of args) {
        const str = String(arg);
        const byteLen = Buffer.byteLength(str, 'utf8');
        parts.push(`$${byteLen}\r\n${str}\r\n`);
    }
    return Buffer.from(parts.join(''), 'utf8');
}

/**
 * Parsea un frame RESP2 completo desde un Buffer a partir de `offset`.
 * Si el buffer aún está incompleto (fragmentación TCP), retorna `null`.
 * @param {Buffer} buffer
 * @param {number} [offset=0]
 * @returns {{ value: any, isError?: boolean, nextOffset: number } | null}
 */
function parseRespFrame(buffer, offset = 0) {
    if (offset >= buffer.length) {
        return null;
    }

    const lineEnd = buffer.indexOf('\r\n', offset);
    if (lineEnd === -1) {
        return null;
    }

    const type = String.fromCharCode(buffer[offset]);
    const header = buffer.toString('utf8', offset + 1, lineEnd);
    const bodyStart = lineEnd + 2;

    if (type === '+') {
        return { value: header, nextOffset: bodyStart };
    }
    if (type === '-') {
        return { value: new Error(header), isError: true, nextOffset: bodyStart };
    }
    if (type === ':') {
        return { value: Number.parseInt(header, 10), nextOffset: bodyStart };
    }
    if (type === '$') {
        const len = Number.parseInt(header, 10);
        if (len === -1) {
            return { value: null, nextOffset: bodyStart };
        }
        const totalEnd = bodyStart + len + 2;
        if (buffer.length < totalEnd) {
            return null;
        }
        const value = buffer.toString('utf8', bodyStart, bodyStart + len);
        return { value, nextOffset: totalEnd };
    }
    if (type === '*') {
        const count = Number.parseInt(header, 10);
        if (count === -1) {
            return { value: null, nextOffset: bodyStart };
        }
        const items = [];
        let cursor = bodyStart;
        for (let i = 0; i < count; i += 1) {
            const parsed = parseRespFrame(buffer, cursor);
            if (!parsed) {
                return null;
            }
            items.push(parsed.value);
            cursor = parsed.nextOffset;
        }
        return { value: items, nextOffset: cursor };
    }

    throw new Error(`Protocolo RESP inválido: byte inicial "${type}"`);
}

/**
 * Parsea una URL de Redis (`redis://` o `rediss://`).
 * @param {string} rawUrl
 */
function parseRedisUrl(rawUrl) {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
        throw new Error(`Esquema de REDIS_URL no soportado: ${parsed.protocol}`);
    }
    const isTls = parsed.protocol === 'rediss:';
    const host = parsed.hostname || '127.0.0.1';
    const port = parsed.port ? Number.parseInt(parsed.port, 10) : 6379;
    const username = parsed.username ? decodeURIComponent(parsed.username) : '';
    const password = parsed.password ? decodeURIComponent(parsed.password) : '';
    const dbPath = (parsed.pathname || '').replace(/^\//, '');
    const db = dbPath ? Number.parseInt(dbPath, 10) : 0;

    return {
        isTls,
        host,
        port,
        username,
        password,
        db: Number.isNaN(db) ? 0 : db
    };
}

class RedisBus extends EventEmitter {
    /**
     * @param {{ url?: string, channel?: string, instanceId?: string, autoConnect?: boolean }} [options]
     */
    constructor(options = {}) {
        super();
        this.url = options.url !== undefined ? options.url : process.env.REDIS_URL || '';
        this.channel = options.channel || DEFAULT_CHANNEL;
        this.instanceId = options.instanceId || crypto.randomUUID();
        this.topicHandlers = new Map();

        this.cmdSocket = null;
        this.subSocket = null;
        this.cmdReady = false;
        this.subReady = false;
        this.closed = false;
        this.pendingQueue = [];
        this.reconnectTimers = { cmd: null, sub: null };
        this.reconnectAttempts = { cmd: 0, sub: 0 };

        const shouldConnect =
            options.autoConnect !== undefined
                ? options.autoConnect
                : Boolean(this.url) && process.env.NODE_ENV !== 'test';

        if (shouldConnect && this.url) {
            this.connect();
        }
    }

    /** Indica si hay una URL de Redis configurada para este bus. */
    isEnabled() {
        return Boolean(this.url);
    }

    /** Indica si la conexión de comandos está lista para publicar o tomar locks. */
    isReady() {
        return Boolean(this.cmdReady && this.cmdSocket && !this.cmdSocket.destroyed);
    }

    /** Inicia las conexiones de comandos y suscripción a Redis. */
    connect() {
        if (!this.url) {
            return;
        }
        this.closed = false;
        let config;
        try {
            config = parseRedisUrl(this.url);
        } catch (err) {
            logger.error('RedisBus: REDIS_URL inválida, operando en modo memoria local', {
                error: err.message
            });
            return;
        }
        this._connectCommandSocket(config);
        this._connectSubscriberSocket(config);
    }

    _createRawSocket(config) {
        const socket = config.isTls
            ? tls.connect({
                  host: config.host,
                  port: config.port,
                  servername: config.host
              })
            : net.createConnection({
                  host: config.host,
                  port: config.port
              });

        socket.setNoDelay(true);
        socket.setKeepAlive(true, 15000);
        if (typeof socket.unref === 'function') {
            socket.unref();
        }
        return socket;
    }

    _connectCommandSocket(config) {
        if (this.closed) {
            return;
        }
        const socket = this._createRawSocket(config);
        this.cmdSocket = socket;
        this.cmdReady = false;
        let rxBuffer = Buffer.alloc(0);

        const connectEvent = config.isTls ? 'secureConnect' : 'connect';
        socket.once(connectEvent, async () => {
            try {
                if (config.password) {
                    const authArgs =
                        config.username && config.username !== 'default'
                            ? ['AUTH', config.username, config.password]
                            : ['AUTH', config.password];
                    await this._sendOnCommandSocket(authArgs);
                }
                if (config.db > 0) {
                    await this._sendOnCommandSocket(['SELECT', config.db]);
                }
                this.cmdReady = true;
                this.reconnectAttempts.cmd = 0;
                logger.info('RedisBus: canal de comandos conectado', {
                    host: config.host,
                    port: config.port
                });
            } catch (err) {
                logger.error('RedisBus: fallo en handshake de comandos', { error: err.message });
                socket.destroy();
            }
        });

        socket.on('data', chunk => {
            if (this.cmdSocket !== socket || socket.destroyed) {
                return;
            }
            rxBuffer = Buffer.concat([rxBuffer, chunk]);
            try {
                let parsed = parseRespFrame(rxBuffer, 0);
                while (parsed) {
                    rxBuffer = rxBuffer.subarray(parsed.nextOffset);
                    const pending = this.pendingQueue.shift();
                    if (pending) {
                        clearTimeout(pending.timer);
                        if (parsed.isError) {
                            pending.reject(parsed.value);
                        } else {
                            pending.resolve(parsed.value);
                        }
                    }
                    parsed = parseRespFrame(rxBuffer, 0);
                }
            } catch (err) {
                logger.error('RedisBus: error parseando respuesta RESP', { error: err.message });
                socket.destroy();
            }
        });

        socket.on('error', err => {
            logger.warn('RedisBus: error en socket de comandos (fallback local activo)', {
                error: err.message
            });
        });

        socket.on('close', () => {
            if (this.cmdSocket === socket) {
                this.cmdReady = false;
            }
            while (this.pendingQueue.length > 0) {
                const pending = this.pendingQueue.shift();
                clearTimeout(pending.timer);
                pending.reject(new Error('Conexión Redis cerrada'));
            }
            if (this.cmdSocket === socket) {
                this._scheduleReconnect('cmd', () => this._connectCommandSocket(config));
            }
        });
    }

    _connectSubscriberSocket(config) {
        if (this.closed) {
            return;
        }
        const socket = this._createRawSocket(config);
        this.subSocket = socket;
        this.subReady = false;
        let rxBuffer = Buffer.alloc(0);

        const expectedHandshake = [];
        if (config.password) {
            expectedHandshake.push('auth');
        }
        if (config.db > 0) {
            expectedHandshake.push('select');
        }
        expectedHandshake.push('subscribe');

        const connectEvent = config.isTls ? 'secureConnect' : 'connect';
        socket.once(connectEvent, () => {
            try {
                if (config.password) {
                    const authArgs =
                        config.username && config.username !== 'default'
                            ? ['AUTH', config.username, config.password]
                            : ['AUTH', config.password];
                    socket.write(encodeRespCommand(authArgs));
                }
                if (config.db > 0) {
                    socket.write(encodeRespCommand(['SELECT', config.db]));
                }
                socket.write(encodeRespCommand(['SUBSCRIBE', this.channel]));
            } catch (err) {
                logger.error('RedisBus: fallo en suscripción Pub/Sub', { error: err.message });
                socket.destroy();
            }
        });

        socket.on('data', chunk => {
            if (this.subSocket !== socket || socket.destroyed) {
                return;
            }
            rxBuffer = Buffer.concat([rxBuffer, chunk]);
            try {
                let parsed = parseRespFrame(rxBuffer, 0);
                while (parsed) {
                    rxBuffer = rxBuffer.subarray(parsed.nextOffset);

                    if (parsed.isError) {
                        logger.error('RedisBus: respuesta de error en socket Pub/Sub', {
                            error: parsed.value?.message || String(parsed.value)
                        });
                        this.subReady = false;
                        socket.destroy();
                        return;
                    }

                    if (expectedHandshake.length > 0) {
                        const step = expectedHandshake.shift();
                        const ok =
                            (step === 'auth' && parsed.value === 'OK') ||
                            (step === 'select' && parsed.value === 'OK') ||
                            (step === 'subscribe' &&
                                Array.isArray(parsed.value) &&
                                parsed.value[0] === 'subscribe' &&
                                parsed.value[1] === this.channel);

                        if (!ok) {
                            logger.error(`RedisBus: respuesta inesperada en handshake Pub/Sub (${step})`, {
                                reply: String(parsed.value)
                            });
                            this.subReady = false;
                            socket.destroy();
                            return;
                        }

                        if (expectedHandshake.length === 0) {
                            this.subReady = true;
                            this.reconnectAttempts.sub = 0;
                        }
                    } else if (
                        Array.isArray(parsed.value) &&
                        parsed.value[0] === 'message' &&
                        parsed.value[1] === this.channel
                    ) {
                        this._handleIncomingRawMessage(parsed.value[2]);
                    }
                    parsed = parseRespFrame(rxBuffer, 0);
                }
            } catch (err) {
                logger.error('RedisBus: error en frame Pub/Sub', { error: err.message });
                socket.destroy();
            }
        });

        socket.on('error', err => {
            logger.warn('RedisBus: error en socket Pub/Sub', { error: err.message });
        });

        socket.on('close', () => {
            if (this.subSocket === socket) {
                this.subReady = false;
                this._scheduleReconnect('sub', () => this._connectSubscriberSocket(config));
            }
        });
    }

    _scheduleReconnect(kind, fn) {
        if (this.closed) {
            return;
        }
        if (this.reconnectTimers[kind]) {
            clearTimeout(this.reconnectTimers[kind]);
        }
        const attempt = this.reconnectAttempts[kind];
        this.reconnectAttempts[kind] = attempt + 1;
        const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * Math.pow(2, Math.min(attempt, 5)));
        const timer = setTimeout(fn, delay);
        if (typeof timer.unref === 'function') {
            timer.unref();
        }
        this.reconnectTimers[kind] = timer;
    }

    _sendOnCommandSocket(args, timeoutMs = COMMAND_TIMEOUT_MS) {
        return new Promise((resolve, reject) => {
            const socket = this.cmdSocket;
            if (!socket || socket.destroyed) {
                return reject(new Error('Socket de comandos Redis no disponible'));
            }
            const timer = setTimeout(() => {
                const idx = this.pendingQueue.findIndex(p => p.timer === timer);
                if (idx !== -1) {
                    this.pendingQueue.splice(idx, 1);
                }
                // En RESP2 (FIFO sobre TCP), un timeout deja una respuesta tardía en tránsito que
                // desincronizaría al siguiente comando. Cerramos y reconectamos el socket de inmediato.
                if (this.cmdSocket === socket) {
                    this.cmdReady = false;
                }
                socket.destroy();
                reject(new Error(`Timeout ejecutando comando Redis (${args[0]})`));
            }, timeoutMs);
            if (typeof timer.unref === 'function') {
                timer.unref();
            }
            this.pendingQueue.push({ resolve, reject, timer });
            socket.write(encodeRespCommand(args));
        });
    }

    /**
     * Ejecuta un comando Redis arbitrario cuando el canal está listo.
     * @param {Array<string|number>} args
     * @returns {Promise<any>}
     */
    async sendCommand(args) {
        if (!this.isReady()) {
            throw new Error('RedisBus no está conectado');
        }
        return this._sendOnCommandSocket(args);
    }

    /**
     * Registra un listener para un tópico específico recibido desde OTRAS réplicas.
     * @param {string} topic
     * @param {(payload: any) => void} handler
     */
    subscribeTopic(topic, handler) {
        if (!this.topicHandlers.has(topic)) {
            this.topicHandlers.set(topic, new Set());
        }
        this.topicHandlers.get(topic).add(handler);
        return () => {
            this.topicHandlers.get(topic)?.delete(handler);
        };
    }

    /**
     * Procesa un mensaje JSON entrante desde el canal Pub/Sub.
     * Ignora los mensajes emitidos por esta misma instancia (`origin === this.instanceId`).
     * @param {string} rawMessage
     */
    _handleIncomingRawMessage(rawMessage) {
        if (typeof rawMessage !== 'string' || !rawMessage) {
            return;
        }
        let envelope;
        try {
            envelope = JSON.parse(rawMessage);
        } catch (_) {
            return;
        }
        if (!envelope || typeof envelope.topic !== 'string') {
            return;
        }
        // Filtro anti-loopback: la réplica que originó el evento ya lo aplicó en su memoria local.
        if (envelope.origin === this.instanceId) {
            return;
        }
        const handlers = this.topicHandlers.get(envelope.topic);
        if (!handlers || handlers.size === 0) {
            return;
        }
        for (const handler of handlers) {
            try {
                handler(envelope.payload);
            } catch (err) {
                logger.error(`RedisBus: error en handler del tópico ${envelope.topic}`, {
                    error: err.message
                });
            }
        }
    }

    /**
     * Publica un evento hacia las demás réplicas (fire-and-forget seguro, nunca lanza).
     * @param {string} topic
     * @param {any} payload
     * @returns {Promise<boolean>}
     */
    async publish(topic, payload) {
        if (!this.isReady()) {
            return false;
        }
        try {
            const message = JSON.stringify({
                origin: this.instanceId,
                topic,
                payload
            });
            await this.sendCommand(['PUBLISH', this.channel, message]);
            return true;
        } catch (err) {
            logger.warn(`RedisBus: no se pudo publicar tópico ${topic}`, { error: err.message });
            return false;
        }
    }

    /**
     * Ejecuta `taskFn` protegida por un candado distribuido en Redis (`SET key token NX PX ttl`).
     *
     * Política ante indisponibilidad de Redis:
     * - Si `REDIS_URL` NO está configurado (`!this.isEnabled()`): entorno de 1 sola instancia
     *   (local, tests o Electron Desktop) -> ejecuta `taskFn` directamente.
     * - Si `REDIS_URL` SÍ está configurado (`this.isEnabled()`) pero Redis está caído o da error:
     *   - Por defecto (`fallbackSinLock: false`), NO ejecuta la tarea (`{ executed: false, reason: 'redis_unavailable' }`)
     *     para evitar que N réplicas ejecuten tareas críticas a la vez cuando Redis parpadea.
     *   - Solo si la tarea declara `fallbackSinLock: true` (porque es 100% idempotente o reserva
     *     cada fila atómicamente en MySQL) se permite correr sin el lock de Redis.
     * - `autoRenew: true` renueva periódicamente el TTL del lock mientras `taskFn` siga en ejecución.
     *
     * @param {string} lockName
     * @param {number} ttlSeconds
     * @param {() => Promise<any>} taskFn
     * @param {{ holdForTtl?: boolean, fallbackSinLock?: boolean, autoRenew?: boolean }} [options]
     * @returns {Promise<{ executed: boolean, result?: any, reason?: string }>}
     */
    async withLock(
        lockName,
        ttlSeconds,
        taskFn,
        { holdForTtl = false, fallbackSinLock = false, autoRenew = false } = {}
    ) {
        if (!this.isEnabled()) {
            const result = await taskFn();
            return { executed: true, result };
        }

        if (!this.isReady()) {
            if (fallbackSinLock) {
                const result = await taskFn();
                return { executed: true, result };
            }
            logger.warn(`RedisBus: lock ${lockName} omitido porque Redis no está disponible`);
            return { executed: false, reason: 'redis_unavailable' };
        }

        const key = `gf:lock:${lockName}`;
        const token = `${this.instanceId}:${crypto.randomUUID()}`;
        const ttlMs = Math.max(1000, Math.floor(ttlSeconds * 1000));

        let acquired;
        try {
            const reply = await this.sendCommand(['SET', key, token, 'NX', 'PX', ttlMs]);
            acquired = reply === 'OK';
        } catch (err) {
            if (fallbackSinLock) {
                logger.warn(`RedisBus: fallo en lock ${lockName}, ejecutando con respaldo en BD`, {
                    error: err.message
                });
                const result = await taskFn();
                return { executed: true, result };
            }
            logger.warn(`RedisBus: fallo adquiriendo lock crítico ${lockName}, ejecución abortada`, {
                error: err.message
            });
            return { executed: false, reason: 'redis_unavailable' };
        }

        if (!acquired) {
            return { executed: false, reason: 'lock_held' };
        }

        let renewTimer = null;
        if (autoRenew) {
            const renewIntervalMs = Math.max(1000, Math.floor(ttlMs / 2));
            renewTimer = setInterval(() => {
                if (this.isReady()) {
                    this.sendCommand(['EVAL', RENEW_LUA_SCRIPT, 1, key, token, ttlMs]).catch(() => {});
                }
            }, renewIntervalMs);
            if (typeof renewTimer.unref === 'function') {
                renewTimer.unref();
            }
        }

        let failed = false;
        try {
            const result = await taskFn();
            return { executed: true, result };
        } catch (err) {
            failed = true;
            throw err;
        } finally {
            if (renewTimer) {
                clearInterval(renewTimer);
            }
            if (!holdForTtl || failed) {
                try {
                    await this.sendCommand(['EVAL', UNLOCK_LUA_SCRIPT, 1, key, token]);
                } catch (_) {
                    // El TTL liberará el candado de todos modos.
                }
            }
        }
    }

    /** Cierra limpiamente los sockets y timers (útil para tests y apagado controlado). */
    close() {
        this.closed = true;
        if (this.reconnectTimers.cmd) {
            clearTimeout(this.reconnectTimers.cmd);
            this.reconnectTimers.cmd = null;
        }
        if (this.reconnectTimers.sub) {
            clearTimeout(this.reconnectTimers.sub);
            this.reconnectTimers.sub = null;
        }
        if (this.cmdSocket) {
            this.cmdSocket.destroy();
            this.cmdSocket = null;
        }
        if (this.subSocket) {
            this.subSocket.destroy();
            this.subSocket = null;
        }
        this.cmdReady = false;
        this.subReady = false;
    }
}

const defaultBus = new RedisBus();

module.exports = defaultBus;
module.exports.RedisBus = RedisBus;
module.exports.encodeRespCommand = encodeRespCommand;
module.exports.parseRespFrame = parseRespFrame;
module.exports.parseRedisUrl = parseRedisUrl;
