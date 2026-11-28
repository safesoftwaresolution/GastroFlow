const crypto = require('node:crypto');
const QRCode = require('qrcode');
const db = require('../../../config/database');
const FidelizacionRepository = require('../../../repositories/Tenant/FidelizacionRepository');
const ClienteRepository = require('../../../repositories/Tenant/ClienteRepository');
const TenantOwnership = require('../TenantOwnership');
const FidelizacionDisenos = require('../FidelizacionDisenos');
const FidelizacionTarjetaPdf = require('../FidelizacionTarjetaPdf');
const FidelizacionProgramaService = require('./FidelizacionProgramaService');
const { formatMoney } = require('../../../utils/money');

const TOKEN_RE = /^[a-f0-9]{36}$/;

class FidelizacionInscripcionService {
    static _publica(t) {
        return {
            id: t.id,
            cliente_id: t.cliente_id,
            cliente_nombre: t.cliente_nombre,
            cliente_telefono: t.cliente_telefono,
            numero: t.numero,
            token_publico: t.token_publico,
            sellos: t.sellos,
            sellos_historicos: t.sellos_historicos,
            premios_disponibles: t.premios_disponibles,
            premios_canjeados: t.premios_canjeados,
            estado: t.estado,
            wallet_sincronizada_at: t.wallet_sincronizada_at
        };
    }

    static async _nombreRestaurante(tenantId) {
        try {
            const [rows] = await db.query('SELECT nombre FROM tenants WHERE id = ?', [tenantId]);
            return rows[0]?.nombre || 'Restaurante';
        } catch {
            return 'Restaurante';
        }
    }

    static async inscribir(tenantId, { clienteId, consentimiento }) {
        if (!consentimiento) {
            throw new Error('El cliente debe autorizar el tratamiento de sus datos para tener la tarjeta');
        }
        await TenantOwnership.clientes(tenantId, clienteId);
        const programa = await FidelizacionRepository.obtenerPrograma(tenantId);
        if (!programa || !programa.activo) {
            throw new Error('Primero configura y activa el programa de sellos');
        }
        const existente = await FidelizacionRepository.obtenerTarjetaPorCliente(tenantId, clienteId);
        if (existente) {
            return { tarjeta: FidelizacionInscripcionService._publica(existente), nueva: false };
        }

        return FidelizacionInscripcionService._crearTarjetaNueva(tenantId, clienteId, { origen: 'caja' });
    }

    static async _crearTarjetaNueva(tenantId, clienteId, { origen, ip = null }) {
        for (let intento = 0; intento < 5; intento++) {
            const numero = `GF${crypto.randomInt(10000000, 99999999)}`;
            const tokenPublico = crypto.randomBytes(18).toString('hex');
            try {
                const id = await FidelizacionRepository.crearTarjeta({
                    tenantId,
                    clienteId,
                    numero,
                    tokenPublico,
                    origen,
                    ip
                });
                const tarjeta = await FidelizacionRepository.obtenerTarjetaPorId(tenantId, id);
                return { tarjeta: FidelizacionInscripcionService._publica(tarjeta), nueva: true };
            } catch (error) {
                if (error.code !== 'ER_DUP_ENTRY') {
                    throw error;
                }
                const yaCreada = await FidelizacionRepository.obtenerTarjetaPorCliente(tenantId, clienteId);
                if (yaCreada) {
                    return { tarjeta: FidelizacionInscripcionService._publica(yaCreada), nueva: false };
                }
            }
        }
        throw new Error('No se pudo generar la tarjeta, intenta de nuevo');
    }

    static urlInscripcion(token) {
        const base = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
        return `${base}/tarjeta/unirse/${token}`;
    }

    static async obtenerInscripcionQR(tenantId, { regenerar = false } = {}) {
        const programa = await FidelizacionRepository.obtenerPrograma(tenantId);
        if (!programa) {
            throw new Error('Primero configura el programa de sellos');
        }
        let token = programa.token_inscripcion;
        if (!token || regenerar) {
            token = crypto.randomBytes(18).toString('hex');
            await FidelizacionRepository.guardarTokenInscripcion(tenantId, token);
        }
        const url = FidelizacionInscripcionService.urlInscripcion(token);
        const qr = await QRCode.toDataURL(url, { margin: 2, width: 600 });
        return { url, qr, activo: Boolean(programa.activo) };
    }

    static textoRegla(programa) {
        if (programa.modo_sello === 'producto' && programa.producto_nombre) {
            return `Cada compra que incluya ${programa.producto_nombre} suma un sello.`;
        }
        return Number(programa.monto_minimo) > 0
            ? `Cada compra desde ${formatMoney(programa.monto_minimo)} suma un sello.`
            : 'Cada compra suma un sello.';
    }

    static async tarjetaQrPdf(tenantId) {
        const { qr } = await FidelizacionInscripcionService.obtenerInscripcionQR(tenantId);
        const programa = await FidelizacionRepository.obtenerPrograma(tenantId);
        const ctx = await FidelizacionProgramaService._contextoDiseno(tenantId, programa);
        const regla = FidelizacionInscripcionService.textoRegla(programa);
        const datos = await FidelizacionProgramaService._datosTarjeta(ctx, {
            modo: 'impreso',
            programa: programa.nombre,
            regla,
            qr
        });
        return FidelizacionTarjetaPdf.render(await FidelizacionDisenos.aPng(datos, 2), ctx.restaurante);
    }

    static async vistaInscripcion(token) {
        if (!TOKEN_RE.test(String(token))) {
            return null;
        }
        const programa = await FidelizacionRepository.obtenerProgramaPorTokenInscripcion(token);
        if (!programa || !programa.activo) {
            return null;
        }
        return {
            restaurante: await FidelizacionInscripcionService._nombreRestaurante(programa.tenant_id),
            total: programa.sellos_requeridos,
            premio: programa.premio
        };
    }

    static async inscribirPorQR(token, { nombre, telefono, email, consentimiento, ip }) {
        const vista = await FidelizacionInscripcionService.vistaInscripcion(token);
        if (!vista) {
            throw new Error('Este enlace de inscripción no es válido o ya no está activo');
        }
        if (!consentimiento) {
            throw new Error('Debes autorizar el tratamiento de tus datos para recibir la tarjeta');
        }

        const nombreLimpio = String(nombre || '')
            .trim()
            .replace(/\s+/g, ' ');
        if (nombreLimpio.length < 2 || nombreLimpio.length > 80) {
            throw new Error('Escribe tu nombre');
        }
        const tel = FidelizacionInscripcionService._normalizarTelefono(telefono);
        if (!tel) {
            throw new Error('Escribe un celular colombiano válido (10 dígitos)');
        }
        const correo = String(email || '')
            .trim()
            .toLowerCase();
        if (correo && (correo.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo))) {
            throw new Error('El correo no es válido');
        }

        const programa = await FidelizacionRepository.obtenerProgramaPorTokenInscripcion(token);
        const tenantId = programa.tenant_id;

        let cliente = await FidelizacionRepository.buscarClientePorTelefono(tenantId, tel);
        if (cliente) {
            const existente = await FidelizacionRepository.obtenerTarjetaPorCliente(tenantId, cliente.id);
            if (existente) {
                return { yaInscrito: true };
            }
        } else {
            const r = await ClienteRepository.create(tenantId, {
                nombre: nombreLimpio,
                telefono: tel,
                email: correo || null
            });
            cliente = { id: r.insertId };
        }

        const { tarjeta } = await FidelizacionInscripcionService._crearTarjetaNueva(tenantId, cliente.id, {
            origen: 'qr',
            ip
        });
        return { yaInscrito: false, token: tarjeta.token_publico };
    }

    static _normalizarTelefono(valor) {
        const digitos = String(valor || '').replace(/\D/g, '');
        const sin57 = digitos.length === 12 && digitos.startsWith('57') ? digitos.slice(2) : digitos;
        return /^3\d{9}$/.test(sin57) ? sin57 : null;
    }

    static async listar(tenantId, filtros = {}) {
        const tarjetas = await FidelizacionRepository.listarTarjetas(tenantId, filtros);
        return tarjetas.map(FidelizacionInscripcionService._publica);
    }

    static async obtenerPorCliente(tenantId, clienteId) {
        const t = await FidelizacionRepository.obtenerTarjetaPorCliente(tenantId, clienteId);
        return t ? FidelizacionInscripcionService._publica(t) : null;
    }

    static async detalle(tenantId, tarjetaId) {
        const t = await FidelizacionRepository.obtenerTarjetaPorId(tenantId, tarjetaId);
        if (!t) {
            throw new Error('Tarjeta no encontrada');
        }
        const movimientos = await FidelizacionRepository.listarMovimientos(tenantId, tarjetaId);
        return { tarjeta: FidelizacionInscripcionService._publica(t), movimientos };
    }

    static async vistaPublica(token) {
        if (!TOKEN_RE.test(String(token))) {
            return null;
        }
        const t = await FidelizacionRepository.obtenerTarjetaPorToken(token);
        if (!t) {
            return null;
        }
        const programa = await FidelizacionRepository.obtenerPrograma(t.tenant_id);
        if (!programa) {
            return null;
        }
        return {
            numero: t.numero,
            cliente: t.cliente_nombre,
            restaurante: await FidelizacionInscripcionService._nombreRestaurante(t.tenant_id),
            sellos: t.sellos,
            total: programa.sellos_requeridos,
            premio: programa.premio,
            premiosDisponibles: t.premios_disponibles
        };
    }
}

module.exports = FidelizacionInscripcionService;
