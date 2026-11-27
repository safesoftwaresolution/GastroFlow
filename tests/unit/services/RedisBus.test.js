const EventEmitter = require('node:events');
const { RedisBus, encodeRespCommand, parseRespFrame, parseRedisUrl } = require('../../../services/Shared/RedisBus');
const { CacheService } = require('../../../services/Shared/CacheService');
const RealtimeEvents = require('../../../services/Shared/RealtimeEvents');
const defaultBus = require('../../../services/Shared/RedisBus');
const JobQueueRepository = require('../../../repositories/Shared/JobQueueRepository');
const JobWorkerService = require('../../../services/Shared/JobWorkerService');
const FacturaElectronicaRepository = require('../../../repositories/Tenant/FacturaElectronicaRepository');
const FacturacionElectronicaService = require('../../../services/Tenant/FacturacionElectronicaService');
const FactusClient = require('../../../services/Integrations/Factus/FactusClient');
const db = require('../../../config/database');

jest.mock('../../../services/Integrations/Factus/FactusClient');

function crearSocketFalso() {
    const socket = new EventEmitter();
    socket.destroyed = false;
    socket.writes = [];
    socket.setNoDelay = jest.fn();
    socket.setKeepAlive = jest.fn();
    socket.unref = jest.fn();
    socket.write = jest.fn(buf => {
        socket.writes.push(buf);
        return true;
    });
    socket.destroy = jest.fn(() => {
        if (!socket.destroyed) {
            socket.destroyed = true;
            socket.emit('close');
        }
    });
    return socket;
}

describe('RedisBus: protocolo RESP2, Pub/Sub multi-réplica y candados distribuidos', () => {
    afterEach(() => {
        jest.restoreAllMocks();
        jest.useRealTimers();
    });

    describe('RESP2 codec y parser de URL', () => {
        test('codifica y decodifica comandos RESP2 (strings, enteros, bulk strings, arrays y errores)', () => {
            const cmdBuf = encodeRespCommand(['SET', 'gf:lock:test', 'tok-123', 'NX', 'PX', 5000]);
            const parsedCmd = parseRespFrame(cmdBuf);
            expect(parsedCmd).not.toBeNull();
            expect(parsedCmd.value).toEqual(['SET', 'gf:lock:test', 'tok-123', 'NX', 'PX', '5000']);

            expect(parseRespFrame(Buffer.from('+OK\r\n')).value).toBe('OK');
            expect(parseRespFrame(Buffer.from(':42\r\n')).value).toBe(42);
            expect(parseRespFrame(Buffer.from('$-1\r\n')).value).toBeNull();

            const errFrame = parseRespFrame(Buffer.from('-ERR invalid password\r\n'));
            expect(errFrame.isError).toBe(true);
            expect(errFrame.value).toBeInstanceOf(Error);
        });

        test('tolera fragmentación TCP (retorna null hasta que llega el frame completo)', () => {
            const full = Buffer.from('*3\r\n$7\r\nmessage\r\n$6\r\ngf:bus\r\n$11\r\n{"ok":true}\r\n');
            const half = full.subarray(0, 18);
            expect(parseRespFrame(half)).toBeNull();

            const complete = parseRespFrame(full);
            expect(complete.value).toEqual(['message', 'gf:bus', '{"ok":true}']);
        });

        test('parseRedisUrl soporta redis:// y rediss:// con credenciales y base de datos', () => {
            const cfg = parseRedisUrl('rediss://default:s3cr3t@redis.railway.internal:6380/2');
            expect(cfg).toEqual({
                isTls: true,
                host: 'redis.railway.internal',
                port: 6380,
                username: 'default',
                password: 's3cr3t',
                db: 2
            });
        });
    });

    describe('Framing de socket tras timeout (prevención de respuestas cruzadas)', () => {
        test('cierra y reconecta el socket al ocurrir un timeout para que la respuesta tardía nunca llegue al siguiente comando', async () => {
            const sockets = [];
            const bus = new RedisBus({ url: 'redis://127.0.0.1:6379', autoConnect: false });
            jest.spyOn(bus, '_createRawSocket').mockImplementation(() => {
                const s = crearSocketFalso();
                sockets.push(s);
                return s;
            });

            bus._connectCommandSocket({
                isTls: false,
                host: '127.0.0.1',
                port: 6379,
                username: '',
                password: '',
                db: 0
            });
            const socket1 = sockets[0];
            socket1.emit('connect');
            expect(bus.isReady()).toBe(true);

            // 1. Enviamos el primer comando con timeout corto (20 ms) y simulamos que Redis tarda demasiado
            await expect(bus._sendOnCommandSocket(['GET', 'clave_lenta'], 20)).rejects.toThrow(
                'Timeout ejecutando comando Redis (GET)'
            );

            // El socket original DEBE haberse destruido al expirar el timeout
            expect(socket1.destroyed).toBe(true);
            expect(bus.isReady()).toBe(false);

            // 2. Reconectamos un segundo socket limpio
            bus._connectCommandSocket({
                isTls: false,
                host: '127.0.0.1',
                port: 6379,
                username: '',
                password: '',
                db: 0
            });
            const socket2 = sockets[1];
            socket2.emit('connect');
            expect(bus.isReady()).toBe(true);

            // 3. Si llega un paquete fantasma tardío en el socket viejo, se ignora por completo
            const promesaCmd2 = bus._sendOnCommandSocket(['GET', 'clave_nueva'], 500);
            socket1.emit('data', Buffer.from('$15\r\nRESPUESTA_VIEJA\r\n'));

            // 4. Cuando llega la respuesta real en el socket nuevo, el comando 2 recibe SU respuesta exacta
            socket2.emit('data', Buffer.from('$15\r\nRESPUESTA_NUEVA\r\n'));
            await expect(promesaCmd2).resolves.toBe('RESPUESTA_NUEVA');

            bus.close();
        });

        test('valida respuestas de AUTH, SELECT y SUBSCRIBE en el socket Pub/Sub antes de marcar subReady = true', () => {
            const sockets = [];
            const bus = new RedisBus({ url: 'redis://default:clave@127.0.0.1:6379/1', autoConnect: false });
            jest.spyOn(bus, '_createRawSocket').mockImplementation(() => {
                const s = crearSocketFalso();
                sockets.push(s);
                return s;
            });

            // 1. Si AUTH devuelve error (-WRONGPASS), destruye el socket y subReady sigue false
            bus._connectSubscriberSocket({
                isTls: false,
                host: '127.0.0.1',
                port: 6379,
                username: 'default',
                password: 'mal',
                db: 1
            });
            const sub1 = sockets[0];
            sub1.emit('connect');
            expect(bus.subReady).toBe(false);

            sub1.emit('data', Buffer.from('-WRONGPASS invalid password\r\n'));
            expect(sub1.destroyed).toBe(true);
            expect(bus.subReady).toBe(false);

            // 2. Handshake exitoso: AUTH (+OK) -> SELECT (+OK) -> SUBSCRIBE (*3 subscribe gf:bus 1)
            bus._connectSubscriberSocket({
                isTls: false,
                host: '127.0.0.1',
                port: 6379,
                username: 'default',
                password: 'ok',
                db: 1
            });
            const sub2 = sockets[1];
            sub2.emit('connect');
            expect(bus.subReady).toBe(false);

            sub2.emit('data', Buffer.from('+OK\r\n+OK\r\n'));
            expect(bus.subReady).toBe(false); // Aún falta la confirmación de SUBSCRIBE

            sub2.emit('data', Buffer.from('*3\r\n$9\r\nsubscribe\r\n$6\r\ngf:bus\r\n:1\r\n'));
            expect(bus.subReady).toBe(true);

            bus.close();
        });
    });

    describe('Pub/Sub con protección anti-loopback', () => {
        test('ignora mensajes originados por la misma instancia y despacha los de otras réplicas', () => {
            const bus = new RedisBus({ url: '', instanceId: 'replica-A', autoConnect: false });
            const handler = jest.fn();
            bus.subscribeTopic('cache:invalidate', handler);

            bus._handleIncomingRawMessage(
                JSON.stringify({
                    origin: 'replica-A',
                    topic: 'cache:invalidate',
                    payload: { op: 'delete', key: 'tenant:1' }
                })
            );
            expect(handler).not.toHaveBeenCalled();

            bus._handleIncomingRawMessage(
                JSON.stringify({
                    origin: 'replica-B',
                    topic: 'cache:invalidate',
                    payload: { op: 'delete', key: 'tenant:1' }
                })
            );
            expect(handler).toHaveBeenCalledWith({ op: 'delete', key: 'tenant:1' });
        });
    });

    describe('CacheService L1 + invalidación cruzada entre réplicas', () => {
        test('al borrar en Réplica A se invalida la caché L1 de Réplica B sin bucle infinito', () => {
            const busA = new RedisBus({ url: '', instanceId: 'replica-A', autoConnect: false });
            const busB = new RedisBus({ url: '', instanceId: 'replica-B', autoConnect: false });

            jest.spyOn(busA, 'publish').mockImplementation(async (topic, payload) => {
                const raw = JSON.stringify({ origin: busA.instanceId, topic, payload });
                busA._handleIncomingRawMessage(raw);
                busB._handleIncomingRawMessage(raw);
                return true;
            });
            const publishSpyB = jest.spyOn(busB, 'publish');

            const cacheA = new CacheService({ intervaloBarridoMs: 0, bus: busA });
            const cacheB = new CacheService({ intervaloBarridoMs: 0, bus: busB });

            cacheA.set('tenant:10', { nombre: 'La Brasa' });
            cacheB.set('tenant:10', { nombre: 'La Brasa' });
            cacheB.set('user:ctx:5', { id: 5 });
            cacheB.set('user:ctx:6', { id: 6 });

            cacheA.delete('tenant:10');
            expect(cacheA.get('tenant:10')).toBeNull();
            expect(cacheB.get('tenant:10')).toBeNull();
            expect(publishSpyB).not.toHaveBeenCalled();

            cacheA.deleteByPrefix('user:ctx:');
            expect(cacheB.get('user:ctx:5')).toBeNull();
            expect(cacheB.get('user:ctx:6')).toBeNull();
            expect(publishSpyB).not.toHaveBeenCalled();

            cacheB.set('otra', 123);
            cacheA.clear();
            expect(cacheB.size).toBe(0);
            expect(publishSpyB).not.toHaveBeenCalled();
        });
    });

    describe('RealtimeEvents (SSE) entre réplicas', () => {
        test('propaga eventos locales a Redis y reemite eventos remotos sin re-publicar', () => {
            const publishSpy = jest.spyOn(defaultBus, 'publish').mockResolvedValue(true);
            const listener = jest.fn();
            RealtimeEvents.on('orderCreated', listener);
            RealtimeEvents.on('mesaSolicitud', listener);

            try {
                RealtimeEvents.emitPedido({ tenantId: 7, pedidoId: 99 });
                expect(listener).toHaveBeenCalledWith({ tenantId: 7, pedidoId: 99 });
                expect(publishSpy).toHaveBeenCalledWith('realtime:event', {
                    evento: 'orderCreated',
                    datos: { tenantId: 7, pedidoId: 99 }
                });

                publishSpy.mockClear();
                listener.mockClear();

                RealtimeEvents.emit('mesaSolicitud', { tenantId: 7, mesaId: 3, tipo: 'cuenta' });
                expect(listener).toHaveBeenCalledWith({ tenantId: 7, mesaId: 3, tipo: 'cuenta' });
                expect(publishSpy).toHaveBeenCalledWith('realtime:event', {
                    evento: 'mesaSolicitud',
                    datos: { tenantId: 7, mesaId: 3, tipo: 'cuenta' }
                });

                publishSpy.mockClear();
                listener.mockClear();

                defaultBus._handleIncomingRawMessage(
                    JSON.stringify({
                        origin: 'otra-replica-distinta',
                        topic: 'realtime:event',
                        payload: {
                            evento: 'orderCreated',
                            datos: { tenantId: 7, pedidoId: 100 }
                        }
                    })
                );
                expect(listener).toHaveBeenCalledWith({ tenantId: 7, pedidoId: 100 });
                expect(publishSpy).not.toHaveBeenCalled();
            } finally {
                RealtimeEvents.removeListener('orderCreated', listener);
                RealtimeEvents.removeListener('mesaSolicitud', listener);
            }
        });
    });

    describe('Candados distribuidos (withLock) y política ante caída de Redis', () => {
        test('sin REDIS_URL configurado (entorno local / Electron de 1 instancia) ejecuta la tarea directamente', async () => {
            const bus = new RedisBus({ url: '', autoConnect: false });
            const tarea = jest.fn().mockResolvedValue('listo');

            const res = await bus.withLock('cron:test', 60, tarea);
            expect(res).toEqual({ executed: true, result: 'listo' });
            expect(tarea).toHaveBeenCalledTimes(1);
        });

        test('con REDIS_URL configurado pero Redis caído, aborta por defecto (fallbackSinLock: false) para proteger cobros/cierres', async () => {
            const bus = new RedisBus({ url: 'redis://localhost:6379', autoConnect: false });
            // isEnabled() === true, isReady() === false
            const tareaCritica = jest.fn();

            const res = await bus.withLock('cron:cobros_suscripciones', 300, tareaCritica);
            expect(res).toEqual({ executed: false, reason: 'redis_unavailable' });
            expect(tareaCritica).not.toHaveBeenCalled();
        });

        test('con REDIS_URL configurado y error de red en SET NX, solo ejecuta si fallbackSinLock es true', async () => {
            const bus = new RedisBus({ url: 'redis://localhost:6379', autoConnect: false });
            jest.spyOn(bus, 'isReady').mockReturnValue(true);
            jest.spyOn(bus, 'sendCommand').mockRejectedValue(new Error('ECONNRESET'));

            const tareaCobros = jest.fn();
            const resCobros = await bus.withLock('cron:cobros_suscripciones', 300, tareaCobros, {
                fallbackSinLock: false
            });
            expect(resCobros).toEqual({ executed: false, reason: 'redis_unavailable' });
            expect(tareaCobros).not.toHaveBeenCalled();

            const tareaColaConReservaBd = jest.fn().mockResolvedValue('procesado');
            const resCola = await bus.withLock('cron:job_queue', 14, tareaColaConReservaBd, {
                fallbackSinLock: true
            });
            expect(resCola).toEqual({ executed: true, result: 'procesado' });
            expect(tareaColaConReservaBd).toHaveBeenCalledTimes(1);
        });

        test('cuando Redis está activo, adquiere SET NX, renueva con autoRenew y libera al terminar', async () => {
            jest.useFakeTimers();
            const bus = new RedisBus({ url: 'redis://localhost:6379', autoConnect: false });
            jest.spyOn(bus, 'isReady').mockReturnValue(true);
            const sendSpy = jest.spyOn(bus, 'sendCommand').mockResolvedValue('OK');

            let resolverTarea;
            const tareaLarga = jest.fn(
                () =>
                    new Promise(resolve => {
                        resolverTarea = resolve;
                    })
            );

            const lockPromise = bus.withLock('cron:job_queue', 14, tareaLarga, { autoRenew: true });
            await Promise.resolve();

            // Avanza 8 segundos (> mitad del TTL de 14s) -> debe disparar renovación PEXPIRE vía Lua
            jest.advanceTimersByTime(8000);
            expect(sendSpy).toHaveBeenCalledWith([
                'EVAL',
                expect.stringContaining("redis.call('pexpire'"),
                1,
                'gf:lock:cron:job_queue',
                expect.any(String),
                14000
            ]);

            resolverTarea('hecho');
            const res = await lockPromise;
            expect(res).toEqual({ executed: true, result: 'hecho' });
            // Al terminar libera con DEL vía Lua
            expect(sendSpy).toHaveBeenLastCalledWith([
                'EVAL',
                expect.stringContaining("redis.call('del'"),
                1,
                'gf:lock:cron:job_queue',
                expect.any(String)
            ]);
        });

        test('si otra réplica ya tiene el candado (SET NX devuelve null), no ejecuta la tarea', async () => {
            const bus = new RedisBus({ url: 'redis://localhost:6379', autoConnect: false });
            jest.spyOn(bus, 'isReady').mockReturnValue(true);
            jest.spyOn(bus, 'sendCommand').mockResolvedValueOnce(null);

            const tarea = jest.fn();
            const res = await bus.withLock('cron:cobros', 300, tarea, { holdForTtl: true });

            expect(res).toEqual({ executed: false, reason: 'lock_held' });
            expect(tarea).not.toHaveBeenCalled();
        });

        test('con holdForTtl: true mantiene el candado tras éxito para evitar doble disparo por desfase de reloj', async () => {
            const bus = new RedisBus({ url: 'redis://localhost:6379', autoConnect: false });
            jest.spyOn(bus, 'isReady').mockReturnValue(true);
            const sendSpy = jest.spyOn(bus, 'sendCommand').mockResolvedValueOnce('OK');

            const tarea = jest.fn().mockResolvedValue('ok');
            await bus.withLock('cron:cierre_mensual', 300, tarea, { holdForTtl: true });

            expect(sendSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe('Reserva atómica en BD para job_queue y facturas_electronicas', () => {
        test('JobQueueRepository.marcarProcesando exige estado = pendiente y JobWorkerService salta un job ya reclamado', async () => {
            const querySpy = jest.spyOn(db, 'query').mockResolvedValueOnce([{ affectedRows: 0 }]);

            const ganado = await JobQueueRepository.marcarProcesando(44);
            expect(ganado).toBe(false);
            expect(querySpy.mock.calls[0][0]).toMatch(/WHERE id = \?\s+AND estado = 'pendiente'/);

            const completarSpy = jest.spyOn(JobQueueRepository, 'marcarCompletado').mockResolvedValue();
            jest.spyOn(JobQueueRepository, 'marcarProcesando').mockResolvedValueOnce(false);

            await JobWorkerService._procesarJob({ id: 44, tipo: 'email_soporte', payload: {}, intentos: 0 });
            expect(completarSpy).not.toHaveBeenCalled();
        });

        test('FacturaElectronicaRepository.reclamarParaEmision evita emitir ante Factus si otra réplica ya tomó la fila', async () => {
            const querySpy = jest.spyOn(db, 'query').mockResolvedValueOnce([{ affectedRows: 0 }]);

            const ganado = await FacturaElectronicaRepository.reclamarParaEmision(77);
            expect(ganado).toBe(false);
            expect(querySpy.mock.calls[0][0]).toMatch(/SET proximo_intento = DATE_ADD\(NOW\(\), INTERVAL \? MINUTE\)/);
            expect(querySpy.mock.calls[0][0]).toMatch(/AND estado = 'pendiente'/);

            jest.spyOn(FacturaElectronicaRepository, 'reclamarParaEmision').mockResolvedValueOnce(false);
            const emitida = await FacturacionElectronicaService.emitir({
                id: 77,
                factura_id: 10,
                tenant_id: 1,
                intentos: 0
            });
            expect(emitida).toBe(false);
            expect(FactusClient).not.toHaveBeenCalled();
        });

        test('las reservas de colas fallan en cerrado (false) si falta el id o si el resultado de BD no trae affectedRows === 1', async () => {
            expect(await JobQueueRepository.marcarProcesando(null)).toBe(false);
            expect(await FacturaElectronicaRepository.reclamarParaEmision(undefined)).toBe(false);

            jest.spyOn(db, 'query').mockResolvedValue([{}]);
            expect(await JobQueueRepository.marcarProcesando(15)).toBe(false);
            expect(await FacturaElectronicaRepository.reclamarParaEmision(15)).toBe(false);

            expect(await FacturacionElectronicaService.emitir({ id: null, factura_id: 10, tenant_id: 1 })).toBe(false);
            expect(FactusClient).not.toHaveBeenCalled();
        });
    });
});
