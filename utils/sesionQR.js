const MAX_HORAS_SIN_ACTIVIDAD = 2;

/** Regla única de expiración de la sesión QR de una mesa: la usan el escaneo y el envío del pedido. */
function sesionQRVencida(ultimaActividad) {
    if (!ultimaActividad) {
        return false;
    }
    return Date.now() - new Date(ultimaActividad).getTime() > MAX_HORAS_SIN_ACTIVIDAD * 60 * 60 * 1000;
}

module.exports = { sesionQRVencida };
