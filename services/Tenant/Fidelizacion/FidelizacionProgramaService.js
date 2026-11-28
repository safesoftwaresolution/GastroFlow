const sharp = require('sharp');
const FidelizacionRepository = require('../../../repositories/Tenant/FidelizacionRepository');
const TenantRepository = require('../../../repositories/Admin/TenantRepository');
const TenantOwnership = require('../TenantOwnership');
const FidelizacionDisenos = require('../FidelizacionDisenos');
const R2StorageService = require('../R2StorageService');
const FidelizacionWalletService = require('./FidelizacionWalletService');

const CARPETA_LOGOS = 'fidelizacion/logos';

/** Solo se aceptan logos que subimos nosotros a R2 (evita que nos hagan descargar URLs ajenas). */
const esLogoPropio = url => {
    const base = R2StorageService.publicUrl;
    if (!url || !base || typeof url !== 'string' || url.length > 500 || /[\s"'<>]/.test(url)) {
        return false;
    }
    return url.startsWith(`${base.endsWith('/') ? base : `${base}/`}${CARPETA_LOGOS}/`);
};

const PROGRAMA_POR_DEFECTO = {
    nombre: 'Tarjeta de sellos',
    sellos_requeridos: 8,
    monto_minimo: 0,
    modo_sello: 'monto',
    producto_id: null,
    premio: 'Premio de la casa',
    activo: 0,
    diseno: 'cafe',
    color: null,
    lema: null,
    logo_url: null,
    mostrar_logo: 1
};

class FidelizacionProgramaService {
    static async obtenerPrograma(tenantId) {
        const programa = await FidelizacionRepository.obtenerPrograma(tenantId);
        return programa || { ...PROGRAMA_POR_DEFECTO, tenant_id: tenantId, configurado: false };
    }

    static async guardarPrograma(tenantId, datos = {}) {
        const sellosRequeridos = Number.parseInt(datos.sellos_requeridos, 10);
        const montoMinimo = Number.parseFloat(datos.monto_minimo || 0);
        const nombre = String(datos.nombre || PROGRAMA_POR_DEFECTO.nombre)
            .trim()
            .slice(0, 80);
        const premio = String(datos.premio || '')
            .trim()
            .slice(0, 120);
        if (!Number.isInteger(sellosRequeridos) || sellosRequeridos < 2 || sellosRequeridos > 20) {
            throw new Error('Los sellos requeridos deben ser un número entre 2 y 20');
        }
        if (!Number.isFinite(montoMinimo) || montoMinimo < 0) {
            throw new Error('El monto mínimo no puede ser negativo');
        }
        const modoSello = datos.modo_sello === 'producto' ? 'producto' : 'monto';
        let productoId = null;
        if (modoSello === 'producto') {
            productoId = Number.parseInt(datos.producto_id, 10);
            if (!Number.isInteger(productoId) || productoId < 1) {
                throw new Error('Elige el producto de la carta que da el sello');
            }
            // El id viene del navegador: debe ser un producto de este restaurante.
            await TenantOwnership.productos(tenantId, [productoId]);
        }
        if (!premio) {
            throw new Error('Indica cuál es el premio');
        }
        if (!nombre) {
            throw new Error('Indica el nombre del programa');
        }
        const color = datos.color ? String(datos.color).trim() : null;
        if (color && !FidelizacionDisenos.colorValido(color)) {
            throw new Error('El color debe tener el formato #RRGGBB');
        }
        const logoUrl = datos.logo_url ? String(datos.logo_url).trim() : null;
        if (logoUrl && !esLogoPropio(logoUrl)) {
            throw new Error('El logo no es válido: súbelo de nuevo desde esta pantalla');
        }
        const anterior = await FidelizacionRepository.obtenerPrograma(tenantId);
        const guardado = await FidelizacionRepository.guardarPrograma(tenantId, {
            nombre,
            sellosRequeridos,
            // En modo producto el monto no aplica: se guarda en 0 para no dejar una regla fantasma.
            montoMinimo: modoSello === 'producto' ? 0 : montoMinimo,
            modoSello,
            productoId,
            premio,
            activo: datos.activo === undefined ? true : Boolean(datos.activo),
            diseno: FidelizacionDisenos.disenoValido(datos.diseno),
            color,
            lema:
                String(datos.lema || '')
                    .trim()
                    .slice(0, 60) || null,
            logoUrl,
            mostrarLogo: datos.mostrar_logo === undefined ? true : Boolean(datos.mostrar_logo)
        });
        // Si cambió o quitó el logo propio, el archivo anterior ya no se usa.
        if (anterior?.logo_url && anterior.logo_url !== logoUrl) {
            R2StorageService.deleteFile(anterior.logo_url).catch(() => {});
        }
        // Deja lista la clase y las imágenes del pase sin hacer esperar al usuario.
        FidelizacionWalletService.prepararWallet(tenantId).catch(() => {});
        return guardado;
    }

    static async subirLogo(archivo) {
        if (!archivo?.buffer) {
            throw new Error('Selecciona una imagen');
        }
        let png;
        try {
            png = await sharp(archivo.buffer)
                .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
                .png()
                .toBuffer();
        } catch {
            throw new Error('El archivo no es una imagen válida');
        }
        try {
            return { url: await R2StorageService.uploadFile(png, 'logo.png', 'image/png', CARPETA_LOGOS) };
        } catch {
            throw new Error('No se pudo guardar el logo: revisa que el almacenamiento de imágenes esté configurado');
        }
    }

    static async _contextoDiseno(tenantId, programa) {
        const tenant = await TenantRepository.findById(tenantId);
        const diseno = FidelizacionDisenos.disenoValido(programa?.diseno);
        const color = FidelizacionDisenos.colorAcento(diseno, programa?.color);
        const mostrarLogo = !['0', 'false', 'no'].includes(String(programa?.mostrar_logo ?? 1));
        const logoFuente = mostrarLogo ? programa?.logo_url || tenant?.logo_src || null : null;
        return {
            tenant,
            diseno,
            color,
            fondoWallet: FidelizacionDisenos.fondoWallet(diseno, color),
            restaurante: tenant?.nombre || 'Restaurante',
            lema: programa?.lema || '',
            premio: programa?.premio || PROGRAMA_POR_DEFECTO.premio,
            total: programa?.sellos_requeridos || PROGRAMA_POR_DEFECTO.sellos_requeridos,
            logoFuente,
            logoPublico: /^https:\/\//.test(logoFuente || '') ? logoFuente : null
        };
    }

    static async _datosTarjeta(ctx, extra = {}) {
        return {
            diseno: ctx.diseno,
            color: ctx.color,
            restaurante: ctx.restaurante,
            lema: ctx.lema,
            premio: ctx.premio,
            total: ctx.total,
            logo: await FidelizacionDisenos.cargarLogo(ctx.logoFuente),
            ...extra
        };
    }

    static async listarDisenos(tenantId) {
        const programa = await FidelizacionRepository.obtenerPrograma(tenantId);
        const ctx = await FidelizacionProgramaService._contextoDiseno(tenantId, programa);
        const datos = await FidelizacionProgramaService._datosTarjeta(ctx);
        return {
            disenos: FidelizacionDisenos.listarParaUI(datos),
            logoNegocio: Boolean(ctx.tenant?.logo_src)
        };
    }

    static async vistaPreviaDiseno(tenantId, q = {}) {
        const base = (await FidelizacionRepository.obtenerPrograma(tenantId)) || PROGRAMA_POR_DEFECTO;
        const borrador = {
            ...base,
            diseno: q.diseno,
            color: FidelizacionDisenos.colorValido(q.color) ? q.color : null,
            lema: String(q.lema ?? '').slice(0, 60),
            premio: String(q.premio || base.premio).slice(0, 120),
            sellos_requeridos: Number.parseInt(q.total, 10) || base.sellos_requeridos,
            logo_url: esLogoPropio(q.logo) ? q.logo : null,
            mostrar_logo: q.sinlogo === '1' ? 0 : 1
        };
        const ctx = await FidelizacionProgramaService._contextoDiseno(tenantId, borrador);
        const datos = await FidelizacionProgramaService._datosTarjeta(ctx, {
            sellos: Number.parseInt(q.sellos, 10) || 0
        });
        return FidelizacionDisenos.componer(datos);
    }

    static listarProductos(tenantId) {
        return FidelizacionRepository.listarProductos(tenantId);
    }
}

FidelizacionProgramaService.PROGRAMA_POR_DEFECTO = PROGRAMA_POR_DEFECTO;

module.exports = FidelizacionProgramaService;
