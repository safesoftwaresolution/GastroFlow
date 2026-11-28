/**
 * adminLocals.js
 * Middleware exclusivo del panel superadmin: expone en res.locals la
 * información que consume el sidebar (views/admin/_shell/_sidebar.ejs):
 *   - adminSections / adminQuickLinks: estructura del menú (utils/adminSections.js)
 *   - adminBadges: contadores tipo badge (ej. tickets de soporte abiertos)
 *
 * A diferencia de navbarLocals.js (getter lazy, todo síncrono), adminBadges
 * requiere una query a la base de datos, y EJS no puede esperar una promesa
 * dentro de un getter, así que la query se resuelve ANTES de next().
 */

const db = require('../config/database');
const CacheService = require('../services/Shared/CacheService');
const { asistenteConfigurado } = require('../services/Tenant/Asistente/llm');
const { ADMIN_SECTIONS, ADMIN_QUICK_LINKS } = require('../utils/adminSections');
const { esPeticionApi } = require('../utils/esPeticionApi');
const TemaTemporadaService = require('../services/Tenant/TemaTemporadaService');

const ADMIN_BADGES_CACHE_KEY = 'admin:sidebar:badges';
const ADMIN_BADGES_TTL_SECONDS = 15;

async function obtenerBadgesAdmin() {
    return CacheService.remember(ADMIN_BADGES_CACHE_KEY, ADMIN_BADGES_TTL_SECONDS, async () => {
        let soporteAbiertos = null;
        try {
            const [[row]] = await db.query("SELECT COUNT(*) AS c FROM soporte_tickets WHERE estado = 'abierto'");
            soporteAbiertos = row && row.c > 0 ? row.c : null;
        } catch (error) {
            // eslint-disable-next-line no-console
            console.error('Error obteniendo contador de tickets de soporte:', error);
        }

        let onboardingPendientes = null;
        try {
            const [[row]] = await db.query(
                `SELECT
                    (SELECT COUNT(*) FROM tenants WHERE estado_aprobacion = 'pendiente') +
                    (SELECT COUNT(*) FROM usuarios WHERE tenant_id IS NULL AND rol_id = (SELECT id FROM roles WHERE nombre = 'propietario_pendiente')) AS c`
            );
            onboardingPendientes = row && row.c > 0 ? row.c : null;
        } catch (error) {
            // eslint-disable-next-line no-console
            console.error('Error obteniendo contador de onboarding pendiente:', error);
        }

        return { soporteAbiertos, onboardingPendientes };
    });
}

module.exports = async function adminLocals(req, res, next) {
    // Las peticiones API/JSON o mutaciones bajo /admin/* no renderizan el sidebar HTML:
    // evitamos dos SELECT COUNT(*) y la consulta de tema en cada acción del superadmin.
    if (req.method !== 'GET' || esPeticionApi(req)) {
        return next();
    }

    res.locals.adminSections = ADMIN_SECTIONS;
    res.locals.adminQuickLinks = ADMIN_QUICK_LINKS;
    res.locals.adminBadges = await obtenerBadgesAdmin();
    // Look de temporada en el panel del superadmin (null si no aplica; nunca lanza).
    res.locals.temaPanel = await TemaTemporadaService.getActivoPanelAdmin();
    // El panel del asistente del sistema solo aparece si el servidor tiene la clave del proveedor de IA.
    res.locals.asistenteSistema = asistenteConfigurado();

    next();
};
module.exports.ADMIN_BADGES_CACHE_KEY = ADMIN_BADGES_CACHE_KEY;
