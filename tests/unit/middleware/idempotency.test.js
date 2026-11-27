const idempotency = require('../../../middleware/idempotency');
const cacheService = require('../../../services/Shared/CacheService');

function crearReq({ method = 'POST', url = '/api/facturas', token, key = 'k1', cookies } = {}) {
    const headers = { 'idempotency-key': key };
    if (token) {
        headers.authorization = `Bearer ${token}`;
    }
    return { method, originalUrl: url, path: url, headers, cookies: cookies || {}, ip: '1.1.1.1' };
}

function crearRes() {
    const listeners = {};
    const res = { statusCode: 200, headers: {} };
    res.status = jest.fn(c => {
        res.statusCode = c;
        return res;
    });
    res.setHeader = jest.fn((k, v) => {
        res.headers[String(k).toLowerCase()] = v;
    });
    res.getHeader = jest.fn(k => res.headers[String(k).toLowerCase()]);
    res.on = jest.fn((evt, fn) => {
        listeners[evt] = listeners[evt] || [];
        listeners[evt].push(fn);
        return res;
    });
    res.emit = evt => {
        (listeners[evt] || []).forEach(fn => fn());
    };
    res.end = jest.fn(() => res);
    res.json = jest.fn(() => res);
    res.send = jest.fn(() => res);
    return res;
}

function ejecutar(req) {
    const res = crearRes();
    const next = jest.fn();
    idempotency(req, res, next);
    return { res, next };
}

describe('idempotency middleware', () => {
    beforeEach(() => {
        cacheService.cache.clear();
    });

    it('repite la respuesta para la misma identidad, método y ruta', () => {
        const a = ejecutar(crearReq({ token: 'tokA' }));
        a.res.json({ ok: 1 });
        const b = ejecutar(crearReq({ token: 'tokA' }));
        expect(b.next).not.toHaveBeenCalled();
        expect(b.res.json).toHaveBeenCalledWith({ ok: 1 });
    });

    it('no reutiliza la respuesta entre usuarios distintos con la misma llave', () => {
        const a = ejecutar(crearReq({ token: 'tokA' }));
        a.res.json({ secreto: 'tenantA' });
        const b = ejecutar(crearReq({ token: 'tokB' }));
        expect(b.next).toHaveBeenCalled();
    });

    it('no reutiliza la respuesta de una petición autenticada para una anónima', () => {
        const a = ejecutar(crearReq({ token: 'tokA' }));
        a.res.json({ secreto: 1 });
        const b = ejecutar(crearReq());
        expect(b.next).toHaveBeenCalled();
    });

    it('no reutiliza la respuesta entre rutas distintas', () => {
        const a = ejecutar(crearReq({ token: 'tokA', url: '/api/facturas' }));
        a.res.json({ ok: 1 });
        const b = ejecutar(crearReq({ token: 'tokA', url: '/api/pedidos' }));
        expect(b.next).toHaveBeenCalled();
    });

    it('ignora /auth/* y webhooks (nunca cachea ni intercepta)', () => {
        const a = ejecutar(crearReq({ url: '/auth/login' }));
        expect(a.next).toHaveBeenCalled();
        a.res.json({ token: 'x' });
        const b = ejecutar(crearReq({ url: '/auth/login' }));
        expect(b.next).toHaveBeenCalled();
        const w = ejecutar(crearReq({ url: '/webhooks/wompi' }));
        expect(w.next).toHaveBeenCalled();
    });

    it('rechaza con 400 claves Idempotency-Key de más de 128 caracteres', () => {
        const claveLarga = 'k'.repeat(129);
        const { res, next } = ejecutar(crearReq({ token: 'tokA', key: claveLarga }));
        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(
            expect.objectContaining({ error: expect.stringMatching(/128 caracteres/) })
        );
    });

    it('conserva el bloqueo si el cliente se desconecta mientras la petición sigue en curso', () => {
        const a = ejecutar(crearReq({ token: 'tokA', key: 'k-abort' }));
        a.res.emit('close');

        const reintento = ejecutar(crearReq({ token: 'tokA', key: 'k-abort' }));
        expect(reintento.next).not.toHaveBeenCalled();
        expect(reintento.res.status).toHaveBeenCalledWith(409);

        // Cuando el handler original termina, el reintento recibe la respuesta ya guardada
        a.res.json({ id: 1 });
        const posterior = ejecutar(crearReq({ token: 'tokA', key: 'k-abort' }));
        expect(posterior.next).not.toHaveBeenCalled();
        expect(posterior.res.json).toHaveBeenCalledWith({ id: 1 });
    });

    it('libera el bloqueo si la respuesta termina con res.end() (ej. res.redirect)', () => {
        const a = ejecutar(crearReq({ token: 'tokA', key: 'k-end' }));
        a.res.end();

        const b = ejecutar(crearReq({ token: 'tokA', key: 'k-end' }));
        expect(b.next).toHaveBeenCalled();
    });

    it('nunca cachea respuestas HTML enviadas con res.send (ej. res.render)', () => {
        const a = ejecutar(crearReq({ token: 'tokA', key: 'k-html' }));
        a.res.setHeader('Content-Type', 'text/html; charset=utf-8');
        a.res.send('<!DOCTYPE html><html><body>Error en formulario</body></html>');

        const b = ejecutar(crearReq({ token: 'tokA', key: 'k-html' }));
        expect(b.next).toHaveBeenCalledTimes(1);
    });
});
