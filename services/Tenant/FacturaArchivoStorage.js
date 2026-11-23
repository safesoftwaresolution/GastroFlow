/**
 * FacturaArchivoStorage - Archivos de facturas de proveedor en un bucket PRIVADO de Cloudflare R2.
 *
 * Es aparte de R2StorageService a propósito: aquel sube a un bucket público (logos, fotos de productos) y devuelve
 * enlaces. Una factura trae NIT y montos, así que aquí NUNCA hay enlace público: la base de datos guarda solo la
 * ruta (key) y el archivo se lee a través del servidor, con la sesión y el restaurante ya verificados.
 *
 * Ruta:  facturas/<id>-<slug>/<año>/<mes>/<uuid>.<ext>   (por ejemplo facturas/1-principal/2026/11/…jpg)
 * El id del restaurante no cambia nunca (aunque renombren el local) y el slug solo ayuda a reconocerlo en Cloudflare.
 * Las «carpetas» de R2 son prefijos del nombre. La ruta la arma SIEMPRE el servidor con el restaurante de la sesión.
 *
 * Credenciales propias (acotadas a este bucket): R2_FACTURAS_ACCESS_KEY_ID y R2_FACTURAS_SECRET_ACCESS_KEY, más
 * R2_BUCKET_FACTURAS y la R2_ACCOUNT_ID de siempre. Sin ellas `configurado` es false y las facturas siguen en la base.
 */
const {
    S3Client,
    PutObjectCommand,
    GetObjectCommand,
    DeleteObjectCommand,
    ListObjectsV2Command
} = require('@aws-sdk/client-s3');
const crypto = require('node:crypto');
const { exigirMimeReal } = require('../../utils/validadorArchivos');
const { hoyColombia } = require('../../utils/dateHelpers');
const { NotFoundError } = require('../../utils/errors');
const TenantRepository = require('../../repositories/Admin/TenantRepository');

const RAIZ = 'facturas';
// Forma exacta de una ruta válida: cualquier otra cosa se rechaza antes de hablar con R2.
const CLAVE_RE = /^facturas\/(\d+)-[a-z0-9-]{1,60}\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.(?:jpg|png|webp|pdf)$/;

/** Slug apto para una ruta: minúsculas, números y guiones. */
function slugSeguro(slug) {
    return (
        String(slug ?? '')
            .toLowerCase()
            .replace(/[^a-z0-9-]+/g, '-')
            .replace(/-{2,}/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 50) || 'local'
    );
}

class FacturaArchivoStorage {
    /**
     * @param {NodeJS.ProcessEnv} [env]
     * @param {{cliente?: {send: Function}}} [opciones] - solo para tests
     */
    constructor(env = process.env, { cliente } = {}) {
        this.bucket = (env.R2_BUCKET_FACTURAS || '').trim();
        const accountId = (env.R2_ACCOUNT_ID || '').trim();
        const accessKeyId = (env.R2_FACTURAS_ACCESS_KEY_ID || '').trim();
        const secretAccessKey = (env.R2_FACTURAS_SECRET_ACCESS_KEY || '').trim();
        this.s3 = cliente || null;
        if (!this.s3 && this.bucket && accountId && accessKeyId && secretAccessKey) {
            this.s3 = new S3Client({
                region: 'auto',
                endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
                credentials: { accessKeyId, secretAccessKey },
                // Sin límite, un R2 colgado dejaría abierta la petición de subir o ver una factura.
                requestHandler: { connectionTimeout: 5000, requestTimeout: 20000 }
            });
        }
    }

    /** ¿Hay bucket y credenciales? Si no, las facturas se guardan en la base de datos como antes. */
    get configurado() {
        return Boolean(this.s3 && this.bucket);
    }

    /** Ruta de un archivo nuevo. `fecha` ('AAAA-MM-DD') decide el año y el mes; sin fecha válida se usa hoy. */
    clave({ tenantId, slug, fecha, ext }) {
        const dia = /^\d{4}-\d{2}-\d{2}$/.test(String(fecha || '')) ? fecha : hoyColombia();
        const [anio, mes] = dia.split('-');
        return `${RAIZ}/${Number(tenantId)}-${slugSeguro(slug)}/${anio}/${mes}/${crypto.randomUUID()}${ext}`;
    }

    /** Valida que la ruta tenga la forma esperada y sea de ESTE restaurante (defensa extra ante una fila alterada). */
    _validarClave(key, tenantId) {
        const m = CLAVE_RE.exec(String(key || ''));
        if (!m || Number(m[1]) !== Number(tenantId) || key.includes('..')) {
            throw new NotFoundError('Archivo no encontrado', 'FACTURA_ARCHIVO_NO_ENCONTRADO');
        }
    }

    /**
     * Sube el archivo (JPG, PNG, WebP o PDF reales, por sus bytes) y devuelve su ruta.
     * @param {Buffer} buffer
     * @param {{tenantId: number, fecha?: string}} datos
     * @returns {Promise<string>} key para guardar en la base de datos
     */
    async subir(buffer, { tenantId, fecha }) {
        if (!this.configurado) {
            throw new Error('El almacenamiento de facturas no está configurado');
        }
        // Tipo y extensión salen del contenido real: nunca del nombre ni del tipo que declare el cliente.
        const tipo = exigirMimeReal(buffer);
        const restaurante = await TenantRepository.findById(tenantId);
        const key = this.clave({ tenantId, slug: restaurante?.slug, fecha, ext: tipo.ext });
        try {
            await this.s3.send(
                new PutObjectCommand({
                    Bucket: this.bucket,
                    Key: key,
                    Body: buffer,
                    ContentType: tipo.mime,
                    Metadata: { 'tenant-id': String(Number(tenantId)) }
                })
            );
        } catch (error) {
            console.error('Error al subir una factura a R2:', error.name);
            throw new Error('No se pudo guardar el archivo de la factura. Intenta de nuevo.', { cause: error });
        }
        return key;
    }

    /** Descarga el archivo. Lanza NotFoundError si la ruta es inválida, de otro restaurante o ya no existe. */
    async leer(key, tenantId) {
        this._validarClave(key, tenantId);
        if (!this.configurado) {
            throw new Error('El almacenamiento de facturas no está configurado');
        }
        try {
            const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
            return { contenido: Buffer.from(await r.Body.transformToByteArray()), contentType: r.ContentType || null };
        } catch (error) {
            if (error.name === 'NoSuchKey' || error.$metadata?.httpStatusCode === 404) {
                throw new NotFoundError(
                    'El archivo de la factura ya no está disponible',
                    'FACTURA_ARCHIVO_NO_ENCONTRADO'
                );
            }
            console.error('Error al leer una factura de R2:', error.name);
            throw new Error('No se pudo leer el archivo de la factura', { cause: error });
        }
    }

    /** Borra el archivo. Nunca lanza: es limpieza best-effort (un archivo huérfano cuesta centavos, un error rompe el borrado). */
    async borrar(key, tenantId) {
        try {
            this._validarClave(key, tenantId);
            if (!this.configurado) {
                return false;
            }
            await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
            return true;
        } catch (error) {
            // La ruta no es secreta: se registra para poder borrar el archivo a mano si quedó huérfano.
            console.error('No se pudo borrar una factura de R2:', error.name || error.message, 'ruta:', key);
            return false;
        }
    }

    /**
     * Borra TODOS los archivos de un restaurante (cuando se elimina el restaurante). Nunca lanza.
     * Solo toca claves con la forma exacta facturas/<id>-…, así que no alcanza a otro restaurante (el 1 no toca el 11).
     * @returns {Promise<number>} cuántos archivos se borraron
     */
    async borrarTodoDelRestaurante(tenantId) {
        let borrados = 0;
        try {
            if (!this.configurado) {
                return 0;
            }
            const prefijo = `${RAIZ}/${Number(tenantId)}-`;
            let token;
            do {
                const lista = await this.s3.send(
                    new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefijo, ContinuationToken: token })
                );
                for (const objeto of lista.Contents || []) {
                    if (await this.borrar(objeto.Key, tenantId)) {
                        borrados++;
                    }
                }
                token = lista.IsTruncated ? lista.NextContinuationToken : undefined;
            } while (token);
        } catch (error) {
            console.error(
                'No se pudieron borrar los archivos de facturas del restaurante',
                tenantId,
                ':',
                error.name || error.message
            );
        }
        return borrados;
    }
}

module.exports = new FacturaArchivoStorage();
module.exports.FacturaArchivoStorage = FacturaArchivoStorage;
module.exports.slugSeguro = slugSeguro;
module.exports.CLAVE_RE = CLAVE_RE;
