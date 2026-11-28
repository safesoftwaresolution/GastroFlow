const EventEmitter = require('node:events');

jest.mock('../../../config/database', () => ({
    getConnection: jest.fn(),
    end: jest.fn().mockResolvedValue()
}));
jest.mock('../../../services/Shared/RedisBus', () => {
    const mockBus = {
        close: jest.fn(),
        subscribeTopic: jest.fn(),
        publish: jest.fn()
    };
    return mockBus;
});

const db = require('../../../config/database');
const redisBus = require('../../../services/Shared/RedisBus');
const RealtimeEvents = require('../../../services/Shared/RealtimeEvents');
const NotificationController = require('../../../app/Http/Controllers/Tenant/NotificationController');
const { gracefulShutdown, _setActiveServer } = require('../../../server');

describe('Graceful Shutdown al desplegar (SIGTERM / SIGINT)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('cierra conexiones SSE activas, espera a que server.close termine las peticiones en vuelo y luego cierra Redis y el pool de MySQL', async () => {
        const ordenEventos = [];

        // 1. Simular un cliente SSE conectado a NotificationController
        const reqSse = new EventEmitter();
        reqSse.tenant = { id: 4 };
        const resSse = new EventEmitter();
        resSse.setHeader = jest.fn();
        resSse.flushHeaders = jest.fn();
        resSse.write = jest.fn();
        resSse.end = jest.fn(() => {
            ordenEventos.push('sse_closed');
        });

        await NotificationController.subscribe(reqSse, resSse);

        // 2. Simular un servidor HTTP con una petición en vuelo que tarda 20 ms en terminar
        const fakeServer = {
            closeIdleConnections: jest.fn(() => {
                ordenEventos.push('idle_closed');
            }),
            close: jest.fn(cb => {
                setTimeout(() => {
                    ordenEventos.push('http_server_closed');
                    cb();
                }, 20);
            })
        };
        _setActiveServer(fakeServer);

        redisBus.close.mockImplementation(() => {
            ordenEventos.push('redis_closed');
        });
        db.end.mockImplementation(async () => {
            ordenEventos.push('db_pool_closed');
        });

        await gracefulShutdown('SIGTERM', { exitProcess: false });

        expect(resSse.end).toHaveBeenCalledTimes(1);
        expect(fakeServer.closeIdleConnections).toHaveBeenCalledTimes(1);
        expect(fakeServer.close).toHaveBeenCalledTimes(1);
        expect(redisBus.close).toHaveBeenCalledTimes(1);
        expect(db.end).toHaveBeenCalledTimes(1);

        // El orden es crítico: primero se cierran SSE e idle sockets, luego termina el servidor HTTP,
        // y SOLO DESPUÉS se cierran Redis y el pool de MySQL (para no cortar transacciones en vuelo).
        expect(ordenEventos).toEqual([
            'sse_closed',
            'idle_closed',
            'http_server_closed',
            'redis_closed',
            'db_pool_closed'
        ]);

        // Los listeners SSE del cliente desconectado deben haberse limpiado
        expect(RealtimeEvents.listenerCount('serverShutdown')).toBe(0);
    });
});
