/**
 * Determina si una petición HTTP es una llamada de datos/API (JSON, XHR, SSE, webhook o método
 * exclusivo de API) que NO renderiza una página HTML con el shell de navegación (navbar/sidebar/tema).
 *
 * Nota sobre POST: un `<form method="post">` tradicional del navegador (como `/auth/cambiar-password`
 * o `/desktop/link`) envía `application/x-www-form-urlencoded` o `multipart/form-data` y espera HTML
 * (`Accept: text/html`), pudiendo hacer `res.render(...)` si hay error de validación. Esos POST NO
 * son API (`esPeticionApi === false`), por lo que conservan `optionalAuth`, `plans` y `navbarLocals`.
 * En cambio, un POST con `Content-Type: application/json`, `Accept: application/json`, `req.xhr`
 * o ruta `/api/*` sí se clasifica como API.
 *
 * @param {import('express').Request} req
 * @returns {boolean}
 */
function esPeticionApi(req) {
    const method = String(req.method || 'GET').toUpperCase();
    // Los formularios HTML solo soportan GET y POST; PUT, PATCH, DELETE y OPTIONS son siempre llamadas de API.
    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') {
        return true;
    }

    const rawUrl = String(req.originalUrl || req.url || req.path || '');
    const ruta = rawUrl.split('?')[0];
    if (
        ruta === '/api' ||
        ruta.startsWith('/api/') ||
        ruta.includes('/api/') ||
        ruta === '/webhooks' ||
        ruta.startsWith('/webhooks/')
    ) {
        return true;
    }

    if (req.xhr) {
        return true;
    }

    const contentType = String(req.headers?.['content-type'] || '').toLowerCase();
    if (contentType.includes('application/json')) {
        return true;
    }

    const accept = String(req.headers?.accept || '').toLowerCase();
    if (
        accept &&
        !accept.includes('text/html') &&
        (accept.includes('application/json') || accept.includes('text/event-stream'))
    ) {
        return true;
    }

    // En POST, solo es navegación SSR si proviene de un formulario HTML del navegador
    // (Accept: text/html o Content-Type de formulario). Cualquier otro POST es llamada de API.
    if (method === 'POST') {
        const esFormularioHtml =
            accept.includes('text/html') ||
            contentType.includes('application/x-www-form-urlencoded') ||
            contentType.includes('multipart/form-data');
        return !esFormularioHtml;
    }

    return false;
}

module.exports = { esPeticionApi };
