const express = require('express');
const router = express.Router();
const multer = require('multer');
const ProveedoresController = require('../../app/Http/Controllers/Tenant/ProveedoresController');
const { requirePermission } = require('../../middleware/auth');
const FacturaScanController = require('../../app/Http/Controllers/Tenant/FacturaScanController');
const rateLimit = require('express-rate-limit');

// Leer una factura con IA cuesta dinero y tarda: se limita por persona (no por IP: un restaurante comparte red).
const limitarLecturaFactura = rateLimit({
    keyGenerator: req => `factura:${req.tenant?.id}:${req.user?.id}`,
    windowMs: 60 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { keyGeneratorIpFallback: false },
    message: { error: 'Ya leíste varias facturas seguidas. Intenta de nuevo en un rato.' }
});
// Una factura larga puede venir en hasta 4 partes (fotos o trozos de una foto muy larga).
const subirFotoFactura = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 4 } });

// multer devuelve su propio error si la foto es muy grande: se convierte en un 400 claro en vez de un 500.
const recibirFotoFactura = (req, res, next) =>
    subirFotoFactura.array('imagen', 4)(req, res, err => {
        if (!err) {
            return next();
        }
        const mensajes = {
            LIMIT_FILE_SIZE: 'La foto pesa más de 5 MB.',
            LIMIT_FILE_COUNT: 'Una factura admite hasta 4 fotos.',
            LIMIT_UNEXPECTED_FILE: 'Una factura admite hasta 4 fotos.'
        };
        const mensaje = mensajes[err.code] || 'No se pudo recibir la foto.';
        return res.status(400).json({ error: mensaje, codigo: 'FACTURA_IMAGEN_INVALIDA' });
    });

// Configuración de Multer para facturas de proveedores
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 2 * 1024 * 1024 }, // Máx 2 MB
    fileFilter: (req, file, cb) => {
        const allowedTypes = ['application/pdf', 'image/jpeg', 'image/png', 'image/jpg'];
        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error('Formato no permitido. Solo PDF, JPG o PNG.'));
        }
    }
});

// El fileFilter/límite de Multer llama a next(err) en vez de lanzar, así que
// sin este handler el error salía sin capturar hacia el 500 genérico global.
function manejarErrorUploadFactura(err, req, res, next) {
    if (!err) {
        return next();
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'El archivo supera el tamaño máximo permitido (2MB)' });
    }
    return res.status(400).json({ error: err.message || 'No se pudo procesar el archivo' });
}

// --- Rutas de Proveedores ---

router.get('/', requirePermission('proveedores.ver'), ProveedoresController.index);
router.get('/:id', requirePermission('proveedores.ver'), ProveedoresController.show);
router.post('/', requirePermission('proveedores.editar'), ProveedoresController.store);
router.put('/:id', requirePermission('proveedores.editar'), ProveedoresController.update);
router.get('/:id/historial-costos', requirePermission('proveedores.ver'), ProveedoresController.getHistorialCostos);
router.delete('/:id', requirePermission('proveedores.editar'), ProveedoresController.destroy);

// --- Rutas de Facturas de Proveedores ---

// Leer una foto de factura con IA y devolver un borrador (no guarda nada)
router.post(
    '/facturas/escanear',
    requirePermission('proveedores.facturas'),
    limitarLecturaFactura,
    recibirFotoFactura,
    FacturaScanController.analizar
);

// Registrar la factura ya revisada, con la foto adjunta como respaldo
router.post(
    '/facturas/escaneada',
    requirePermission('proveedores.facturas'),
    upload.single('archivo'),
    manejarErrorUploadFactura,
    FacturaScanController.confirmar
);

// Listar facturas de un proveedor
router.get('/:id/facturas', requirePermission('proveedores.facturas'), ProveedoresController.listFacturas);

// Cargar nueva factura
router.post(
    '/:id/facturas',
    requirePermission('proveedores.facturas'),
    upload.single('archivo'),
    manejarErrorUploadFactura,
    ProveedoresController.storeFactura
);

// Lo comprado a un proveedor (historial de precios) y el detalle de una factura
router.get('/:id/items', requirePermission('proveedores.facturas'), ProveedoresController.resumenItems);
router.get('/:id/items/historial', requirePermission('proveedores.facturas'), ProveedoresController.historialItem);
router.get('/facturas/:facturaId/items', requirePermission('proveedores.facturas'), ProveedoresController.itemsFactura);

// Ver/Descargar factura
router.get('/facturas/:facturaId/ver', requirePermission('proveedores.facturas'), ProveedoresController.showFactura);

// Marcar factura como pagada
router.patch(
    '/facturas/:facturaId/pagar',
    requirePermission('proveedores.facturas'),
    ProveedoresController.pagarFactura
);

// Eliminar factura
router.delete('/facturas/:facturaId', requirePermission('proveedores.facturas'), ProveedoresController.destroyFactura);

module.exports = router;
