/**
 * RealtimeEvents - Bus de eventos en proceso para las notificaciones en tiempo
 * real (SSE) del panel: cocina, mesas, POS y dashboard.
 *
 * Antes este EventEmitter vivía dentro de WhatsAppService (`WhatsAppService.events`)
 * por razones históricas. Al quitar la integración de WhatsApp se movió acá, que
 * es donde corresponde: no tiene nada que ver con WhatsApp y no arrastra ninguna
 * dependencia pesada.
 *
 * Eventos que circulan:
 *  - 'orderCreated'  { tenantId, pedidoId, mesaId, origen?, action? }
 *  - 'mesaSolicitud' { tenantId, mesaId, mesaNumero, pedidoId, tipo }
 *  - 'mesasChanged'  { tenantId } -- cambió el estado/lista de mesas (abrir, mover,
 *    crear/editar/eliminar mesa). Solo lo consume la pantalla de Mesas para
 *    refrescar la grilla sin polling agresivo; no dispara recargas en otras pantallas.
 *  - 'ventaRegistrada' { tenantId } -- se creó una factura. Invalida la caché de
 *    estadísticas del tenant (StatsService) y refresca el dashboard del tenant y
 *    las estadísticas en vivo del superadmin.
 *
 * Consumidores: app/Http/Controllers/Tenant/NotificationController.js (SSE).
 */
const EventEmitter = require('events');
const redisBus = require('./RedisBus');

const REALTIME_TOPIC = 'realtime:event';
const EVENTOS_SINCRONIZADOS = new Set(['orderCreated', 'mesaSolicitud', 'mesasChanged', 'ventaRegistrada']);

const events = new EventEmitter();
const originalEmit = events.emit.bind(events);

// Cada pantalla conectada (cocina, mesas, POS, dashboard) de cualquier tenant
// engancha un listener aquí; con varios tenants y pantallas se pasa fácil el
// límite por defecto de Node (10) sin que sea una fuga real.
events.setMaxListeners(100);

/**
 * Emite en esta instancia y, si el evento no viene ya de Redis (`localOnly: false`),
 * lo difunde por Redis Pub/Sub para que las pantallas SSE conectadas a otras
 * réplicas también reciban la notificación en tiempo real.
 */
function emitirSeguro(evento, datos, { localOnly = false } = {}) {
    try {
        originalEmit(evento, datos);
    } catch (err) {
        // eslint-disable-next-line no-console
        console.error(`Error al emitir ${evento}:`, err);
    }
    if (!localOnly && EVENTOS_SINCRONIZADOS.has(evento)) {
        redisBus.publish(REALTIME_TOPIC, { evento, datos });
    }
}

// Intercepta también llamadas directas a `RealtimeEvents.emit('mesaSolicitud', ...)`
// para que se propaguen entre réplicas sin obligar a cambiar los servicios existentes.
events.emit = function (evento, datos, ...rest) {
    if (EVENTOS_SINCRONIZADOS.has(evento)) {
        const result = originalEmit(evento, datos, ...rest);
        redisBus.publish(REALTIME_TOPIC, { evento, datos });
        return result;
    }
    return originalEmit(evento, datos, ...rest);
};

redisBus.subscribeTopic(REALTIME_TOPIC, payload => {
    if (payload && typeof payload.evento === 'string') {
        emitirSeguro(payload.evento, payload.datos, { localOnly: true });
    }
});

/** Cambio en un pedido: { tenantId, pedidoId, mesaId, action?, origen? } (evento 'orderCreated'). */
events.emitPedido = datos => emitirSeguro('orderCreated', datos);

/** Solicitud desde menú QR (llamar mesero / pedir cuenta). */
events.emitMesaSolicitud = datos => emitirSeguro('mesaSolicitud', datos);

/** Las pantallas de Mesas del tenant deben refrescar la grilla. */
events.emitMesasChanged = tenantId => emitirSeguro('mesasChanged', { tenantId });

/** Se creó una factura (invalida caché de estadísticas y refresca dashboards). */
events.emitVentaRegistrada = tenantId => emitirSeguro('ventaRegistrada', { tenantId });

module.exports = events;
