const crypto = require('node:crypto');
const FidelizacionRepository = require('../../../repositories/Tenant/FidelizacionRepository');
const GoogleWalletService = require('../../Shared/GoogleWalletService');
const FidelizacionDisenos = require('../FidelizacionDisenos');
const R2StorageService = require('../R2StorageService');

function walletConfigurado() {
    try {
        GoogleWalletService.config();
        return true;
    } catch {
        return false;
    }
}

function leerImagenesWallet(programa, firma) {
    try {
        const d =
            typeof programa?.wallet_imagenes === 'string'
                ? JSON.parse(programa.wallet_imagenes)
                : programa?.wallet_imagenes;
        return d && d.firma === firma && d.urls ? d.urls : {};
    } catch {
        return {};
    }
}

// Clases ya aseguradas en este proceso (tenantId → firma del diseño): evita llamar a Google en cada sello.
const clasesAsegurables = new Map();
// Subidas de imagen en curso (clave → Promise): dos sellos al mismo tiempo no suben el mismo PNG dos veces.
const imagenesEnCurso = new Map();

class FidelizacionWalletService {
    static async _imagenWallet(tenantId, programa, ctx, sellos) {
        const FidelizacionProgramaService = require('./FidelizacionProgramaService');
        const total = programa.sellos_requeridos;
        const n = Math.max(0, Math.min(Number(sellos) || 0, total));
        const firma = crypto
            .createHash('sha1')
            .update(
                JSON.stringify([ctx.diseno, ctx.color, ctx.restaurante, ctx.lema, ctx.premio, total, ctx.logoFuente])
            )
            .digest('hex')
            .slice(0, 16);
        const urlsGuardadas = leerImagenesWallet(programa, firma);
        if (urlsGuardadas[n]) {
            return urlsGuardadas[n];
        }
        const clave = `${tenantId}|${firma}|${n}`;
        if (!imagenesEnCurso.has(clave)) {
            imagenesEnCurso.set(
                clave,
                (async () => {
                    const png = await FidelizacionDisenos.aPng(
                        await FidelizacionProgramaService._datosTarjeta(ctx, { sellos: n })
                    );
                    const url = await R2StorageService.uploadFile(png, `sellos-${n}.png`, 'image/png', 'fidelizacion');
                    const actual = await FidelizacionRepository.obtenerPrograma(tenantId);
                    await FidelizacionRepository.guardarImagenesWallet(tenantId, {
                        firma,
                        urls: { ...leerImagenesWallet(actual, firma), [n]: url }
                    });
                    return url;
                })().finally(() => imagenesEnCurso.delete(clave))
            );
        }
        try {
            return await imagenesEnCurso.get(clave);
        } catch (error) {
            // eslint-disable-next-line no-console
            console.error('Fidelización: no se pudo generar la imagen del pase:', error.message);
            return null;
        }
    }

    static async _asegurarClaseWallet(tenantId, programa, ctx) {
        const cfg = GoogleWalletService.config();
        const classId = GoogleWalletService.classIdPara(cfg, tenantId);
        const heroUrl = await FidelizacionWalletService._imagenWallet(tenantId, programa, ctx, 0);
        const firma = [ctx.fondoWallet, ctx.restaurante, programa.nombre, ctx.logoPublico, heroUrl].join('|');
        if (clasesAsegurables.get(tenantId) !== firma) {
            await GoogleWalletService.asegurarClase({
                classId,
                restaurante: ctx.restaurante,
                programa: programa.nombre,
                color: ctx.fondoWallet,
                logoUrl: ctx.logoPublico,
                heroUrl
            });
            clasesAsegurables.set(tenantId, firma);
        }
        return classId;
    }

    static async prepararWallet(tenantId) {
        if (!walletConfigurado()) {
            return;
        }
        try {
            const FidelizacionProgramaService = require('./FidelizacionProgramaService');
            const programa = await FidelizacionRepository.obtenerPrograma(tenantId);
            if (!programa) {
                return;
            }
            const ctx = await FidelizacionProgramaService._contextoDiseno(tenantId, programa);
            await FidelizacionWalletService._asegurarClaseWallet(tenantId, programa, ctx);
        } catch (error) {
            // eslint-disable-next-line no-console
            console.error('Fidelización: no se pudo preparar Wallet:', error.message);
        }
    }

    static async sincronizarWallet(tenantId, tarjetaId, { avisar = false } = {}) {
        if (!walletConfigurado()) {
            return { sincronizada: false, motivo: 'wallet_no_configurado' };
        }
        try {
            const FidelizacionProgramaService = require('./FidelizacionProgramaService');
            const tarjeta = await FidelizacionRepository.obtenerTarjetaPorId(tenantId, tarjetaId);
            if (!tarjeta) {
                throw new Error('Tarjeta no encontrada');
            }
            const programa = await FidelizacionRepository.obtenerPrograma(tenantId);
            const ctx = await FidelizacionProgramaService._contextoDiseno(tenantId, programa);
            const restaurante = ctx.restaurante;
            const sellosVisibles = tarjeta.premios_disponibles > 0 ? programa.sellos_requeridos : tarjeta.sellos;
            const heroUrl = await FidelizacionWalletService._imagenWallet(tenantId, programa, ctx, sellosVisibles);
            const datos = {
                numeroTarjeta: tarjeta.numero,
                nombre: tarjeta.cliente_nombre,
                token: tarjeta.token_publico,
                sellos: tarjeta.sellos,
                total: programa.sellos_requeridos,
                premio: programa.premio,
                premiosDisponibles: tarjeta.premios_disponibles,
                restaurante,
                heroUrl
            };
            let enlace;
            if (tarjeta.wallet_sincronizada_at) {
                try {
                    await GoogleWalletService.actualizarTarjeta(tarjeta.numero, {
                        sellos: datos.sellos,
                        total: datos.total,
                        premio: datos.premio,
                        premiosDisponibles: datos.premiosDisponibles,
                        restaurante: datos.restaurante,
                        heroUrl
                    });
                    enlace = GoogleWalletService.enlaceDeTarjeta(tarjeta.numero);
                } catch {
                    datos.classId = await FidelizacionWalletService._asegurarClaseWallet(tenantId, programa, ctx);
                    enlace = (await GoogleWalletService.crearTarjeta(datos)).enlace;
                }
            } else {
                datos.classId = await FidelizacionWalletService._asegurarClaseWallet(tenantId, programa, ctx);
                enlace = (await GoogleWalletService.crearTarjeta(datos)).enlace;
            }
            if (avisar) {
                await GoogleWalletService.enviarMensaje(
                    tarjeta.numero,
                    '¡Ganaste un premio!',
                    `Completaste tu tarjeta en ${restaurante}. Pide tu premio: ${programa.premio}.`,
                    true
                    // eslint-disable-next-line no-console
                ).catch(error => console.error('Fidelización: aviso de premio falló:', error.message));
            }
            await FidelizacionRepository.marcarSincronizada(tarjeta.id);
            return { sincronizada: true, enlace };
        } catch (error) {
            // eslint-disable-next-line no-console
            console.error('Fidelización: no se pudo sincronizar con Wallet:', error.message);
            return { sincronizada: false, motivo: 'error_wallet', error: error.message };
        }
    }

    static async enlaceWallet(tenantId, tarjetaId) {
        const r = await FidelizacionWalletService.sincronizarWallet(tenantId, tarjetaId);
        if (!r.sincronizada) {
            throw new Error(
                r.motivo === 'wallet_no_configurado'
                    ? 'Google Wallet no está configurado en el servidor'
                    : 'No se pudo preparar la tarjeta en Google Wallet'
            );
        }
        return r.enlace;
    }

    static async enlaceWalletPublico(token) {
        if (!/^[a-f0-9]{36}$/.test(String(token))) {
            return null;
        }
        const t = await FidelizacionRepository.obtenerTarjetaPorToken(token);
        if (!t) {
            return null;
        }
        return FidelizacionWalletService.enlaceWallet(t.tenant_id, t.id);
    }
}

module.exports = FidelizacionWalletService;
