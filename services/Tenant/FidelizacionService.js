/**
 * Tarjeta de sellos (fidelización) — Fachada que unifica los 4 subdominios:
 *  - FidelizacionProgramaService: configuración del programa, diseño, logos y vista previa SVG
 *  - FidelizacionInscripcionService: inscripción en caja y autoinscripción pública por QR
 *  - FidelizacionSellosService: sellado idempotente por factura y canje transaccional de premios
 *  - FidelizacionWalletService: generación de imágenes en R2 y sincronización con Google Wallet
 */
const FidelizacionProgramaService = require('./Fidelizacion/FidelizacionProgramaService');
const FidelizacionInscripcionService = require('./Fidelizacion/FidelizacionInscripcionService');
const FidelizacionSellosService = require('./Fidelizacion/FidelizacionSellosService');
const FidelizacionWalletService = require('./Fidelizacion/FidelizacionWalletService');

class FidelizacionService {}

Object.assign(
    FidelizacionService,
    {
        obtenerPrograma: FidelizacionProgramaService.obtenerPrograma,
        guardarPrograma: FidelizacionProgramaService.guardarPrograma,
        subirLogo: FidelizacionProgramaService.subirLogo,
        _contextoDiseno: FidelizacionProgramaService._contextoDiseno,
        _datosTarjeta: FidelizacionProgramaService._datosTarjeta,
        listarDisenos: FidelizacionProgramaService.listarDisenos,
        vistaPreviaDiseno: FidelizacionProgramaService.vistaPreviaDiseno,
        listarProductos: FidelizacionProgramaService.listarProductos
    },
    {
        inscribir: FidelizacionInscripcionService.inscribir,
        _crearTarjetaNueva: FidelizacionInscripcionService._crearTarjetaNueva,
        urlInscripcion: FidelizacionInscripcionService.urlInscripcion,
        obtenerInscripcionQR: FidelizacionInscripcionService.obtenerInscripcionQR,
        textoRegla: FidelizacionInscripcionService.textoRegla,
        tarjetaQrPdf: FidelizacionInscripcionService.tarjetaQrPdf,
        vistaInscripcion: FidelizacionInscripcionService.vistaInscripcion,
        inscribirPorQR: FidelizacionInscripcionService.inscribirPorQR,
        _normalizarTelefono: FidelizacionInscripcionService._normalizarTelefono,
        listar: FidelizacionInscripcionService.listar,
        obtenerPorCliente: FidelizacionInscripcionService.obtenerPorCliente,
        detalle: FidelizacionInscripcionService.detalle,
        vistaPublica: FidelizacionInscripcionService.vistaPublica,
        _nombreRestaurante: FidelizacionInscripcionService._nombreRestaurante,
        _publica: FidelizacionInscripcionService._publica
    },
    {
        sellarPorFactura: FidelizacionSellosService.sellarPorFactura,
        _aplicarSello: FidelizacionSellosService._aplicarSello,
        canjear: FidelizacionSellosService.canjear
    },
    {
        _imagenWallet: FidelizacionWalletService._imagenWallet,
        _asegurarClaseWallet: FidelizacionWalletService._asegurarClaseWallet,
        prepararWallet: FidelizacionWalletService.prepararWallet,
        sincronizarWallet: FidelizacionWalletService.sincronizarWallet,
        enlaceWallet: FidelizacionWalletService.enlaceWallet,
        enlaceWalletPublico: FidelizacionWalletService.enlaceWalletPublico
    }
);

module.exports = FidelizacionService;
