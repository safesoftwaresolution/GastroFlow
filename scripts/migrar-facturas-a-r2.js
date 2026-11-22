#!/usr/bin/env node
/**
 * Mueve las facturas de proveedor guardadas DENTRO de la base de datos (archivo_contenido) al bucket PRIVADO de R2.
 *
 *   node scripts/migrar-facturas-a-r2.js              Simulación (por defecto): cuenta y lista, no cambia nada.
 *   node scripts/migrar-facturas-a-r2.js --ejecutar   Sube a R2, verifica cada archivo y libera la copia de la base.
 *   node scripts/migrar-facturas-a-r2.js --ejecutar --conservar
 *                                                     Sube y verifica pero deja la copia en la base (se libera después).
 *   --limite=50                                       Procesa como máximo 50 facturas, las MÁS ANTIGUAS pendientes.
 *   --id=12                                           Procesa SOLO la factura 12 (para probar con una en concreto).
 *
 * Seguro de repetir: solo toca filas con archivo_contenido y SIN archivo_key. Antes de liberar la copia de la base
 * vuelve a leer el archivo desde R2 y compara su huella (SHA-256): si no coincide, no toca la fila.
 * HAZ UN RESPALDO DE LA BASE ANTES de ejecutarlo con --ejecutar sin --conservar.
 *
 * Necesita R2_BUCKET_FACTURAS, R2_FACTURAS_ACCESS_KEY_ID, R2_FACTURAS_SECRET_ACCESS_KEY y R2_ACCOUNT_ID.
 */
require('dotenv').config();
const crypto = require('node:crypto');
const db = require('../config/database');
const storage = require('../services/Tenant/FacturaArchivoStorage');
const { detectarMimeReal } = require('../utils/validadorArchivos');
const { toFechaDia } = require('../utils/dateHelpers');

const args = process.argv.slice(2);
const EJECUTAR = args.includes('--ejecutar');
const CONSERVAR = args.includes('--conservar');
const limiteArg = args.find(a => a.startsWith('--limite='));
const LIMITE = limiteArg ? Math.max(1, Number.parseInt(limiteArg.split('=')[1], 10) || 0) : null;
// --id=N migra SOLO esa factura. Sin él, --limite toma las más antiguas pendientes (no las que tú elijas).
const idArg = args.find(a => a.startsWith('--id='));
const SOLO_ID = idArg ? Number.parseInt(idArg.split('=')[1], 10) || 0 : null;

const huella = buffer => crypto.createHash('sha256').update(buffer).digest('hex');
const mb = bytes => (bytes / 1024 / 1024).toFixed(2);

async function migrarFactura(fila, { conservar = CONSERVAR } = {}) {
    const [[datos]] = await db.query('SELECT archivo_contenido FROM proveedor_facturas WHERE id = ?', [fila.id]);
    const original = Buffer.from(datos.archivo_contenido);
    if (!detectarMimeReal(original)) {
        throw new Error('el archivo guardado no es JPG, PNG, WebP ni PDF');
    }

    const key = await storage.subir(original, {
        tenantId: fila.tenant_id,
        fecha: fila.fecha_emision ? toFechaDia(fila.fecha_emision) : toFechaDia(fila.created_at)
    });

    // Verificación: lo que quedó en R2 debe ser idéntico, byte por byte, a lo que hay en la base.
    const { contenido } = await storage.leer(key, fila.tenant_id);
    if (huella(contenido) !== huella(original)) {
        await storage.borrar(key, fila.tenant_id);
        throw new Error('la copia en R2 no coincide con la original; no se tocó la base');
    }

    const [r] = await db.query(
        `UPDATE proveedor_facturas SET archivo_key = ?, archivo_contenido = ${conservar ? 'archivo_contenido' : 'NULL'}
         WHERE id = ? AND archivo_key IS NULL`,
        [key, fila.id]
    );
    if (r.affectedRows !== 1) {
        // Otra ejecución migró esta fila a la vez: se descarta el archivo que acabamos de subir.
        await storage.borrar(key, fila.tenant_id);
        throw new Error('la fila ya había sido migrada por otro proceso');
    }
    return key;
}

async function main() {
    if (!storage.configurado) {
        console.error(
            'R2 de facturas no está configurado. Define R2_BUCKET_FACTURAS, R2_FACTURAS_ACCESS_KEY_ID, R2_FACTURAS_SECRET_ACCESS_KEY y R2_ACCOUNT_ID.'
        );
        return 1;
    }

    const [pendientes] = await db.query(
        `SELECT id, tenant_id, fecha_emision, created_at, archivo_size
         FROM proveedor_facturas
         WHERE archivo_contenido IS NOT NULL AND archivo_key IS NULL ${SOLO_ID ? `AND id = ${SOLO_ID}` : ''}
         ORDER BY id ASC ${LIMITE ? `LIMIT ${LIMITE}` : ''}`
    );
    const totalBytes = pendientes.reduce((s, f) => s + Number(f.archivo_size || 0), 0);
    console.log(`Facturas por migrar: ${pendientes.length} (${mb(totalBytes)} MB).`);
    if (!EJECUTAR) {
        console.log('SIMULACIÓN: no se cambió nada. Usa --ejecutar para migrar (haz un respaldo de la base antes).');
        return 0;
    }

    let migradas = 0;
    const fallidas = [];
    for (const fila of pendientes) {
        try {
            const key = await migrarFactura(fila);
            migradas++;
            console.log(`  ✓ factura ${fila.id} -> ${key}`);
        } catch (error) {
            fallidas.push({ id: fila.id, motivo: error.message });
            console.error(`  ✗ factura ${fila.id}: ${error.message}`);
        }
    }
    console.log(`\nMigradas: ${migradas}. Fallidas: ${fallidas.length}.`);
    if (migradas > 0 && !CONSERVAR) {
        console.log(
            'Para recuperar el espacio en disco de la base puedes ejecutar: OPTIMIZE TABLE proveedor_facturas;'
        );
    }
    if (CONSERVAR) {
        console.log('Se conservó la copia en la base. Cuando hayas comprobado las facturas en pantalla, libérala con:');
        console.log('  UPDATE proveedor_facturas SET archivo_contenido = NULL WHERE archivo_key IS NOT NULL;');
    }
    return fallidas.length > 0 ? 2 : 0;
}

// Solo se ejecuta al lanzar el script (node scripts/migrar-facturas-a-r2.js), no al importarlo desde las pruebas.
if (require.main === module) {
    main()
        .then(async codigo => {
            await Promise.resolve(db.end?.()).catch(() => {});
            process.exit(codigo);
        })
        .catch(async error => {
            console.error('Error en la migración:', error.message);
            await Promise.resolve(db.end?.()).catch(() => {});
            process.exit(1);
        });
}

module.exports = { migrarFactura, main };
