/**
 * Utilidades compartidas por las funciones que leen una imagen con IA (carta desde foto, factura de proveedor).
 * Lo que devuelve el modelo es texto no confiable: aquí se limpia, se acota y se interpreta con cuidado.
 */

/** Tipo real de la imagen según sus primeros bytes (no se confía en lo que declare el navegador). */
function detectarMime(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
        return null;
    }
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        return 'image/jpeg';
    }
    if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
        return 'image/png';
    }
    if (buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP') {
        return 'image/webp';
    }
    return null;
}

/** Texto de una sola línea, sin caracteres de control ni invisibles, acotado. */
function limpiarTexto(valor, max) {
    return (
        String(valor ?? '')
            .normalize('NFC')
            // Quitar caracteres de control e invisibles es justo el objetivo: la regla no-control-regex no aplica.
            // eslint-disable-next-line no-control-regex
            .replace(new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028\\u2029\\ufeff]', 'g'), ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, max)
    );
}

/** Clave para comparar nombres: sin tildes, mayúsculas ni signos. */
function claveNombre(nombre) {
    return String(nombre ?? '')
        .normalize('NFD')
        .replace(new RegExp('[\\u0300-\\u036f]', 'g'), '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '');
}

/** Monto en pesos enteros o null. Entiende "12.500", "$ 12,500", "12k" y números ya limpios. */
function parsearPrecio(valor) {
    if (typeof valor === 'number') {
        return Number.isFinite(valor) && valor >= 0 ? Math.round(valor) : null;
    }
    let t = String(valor ?? '')
        .toLowerCase()
        .replace(/[$\s]|cop|pesos/g, '');
    if (!t) {
        return null;
    }
    let multiplicador = 1;
    if (t.endsWith('k')) {
        multiplicador = 1000;
        t = t.slice(0, -1);
    }
    if (/^\d{1,3}([.,]\d{3})+$/.test(t)) {
        t = t.replace(/[.,]/g, ''); // separador de miles
    } else if (/^\d+[.,]\d{1,2}$/.test(t)) {
        t = t.replace(',', '.');
    } else if (!/^\d+$/.test(t)) {
        return null;
    }
    const n = Number(t) * multiplicador;
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

/** Extrae el objeto JSON de la respuesta aunque venga rodeado de texto o de un bloque de razonamiento. */
function extraerJson(texto) {
    const sinPensar = String(texto ?? '').replace(/<think>[\s\S]*?<\/think>/gi, '');
    const inicio = sinPensar.indexOf('{');
    const fin = sinPensar.lastIndexOf('}');
    if (inicio === -1 || fin <= inicio) {
        return null;
    }
    try {
        return JSON.parse(sinPensar.slice(inicio, fin + 1));
    } catch {
        return null;
    }
}

module.exports = { detectarMime, limpiarTexto, claveNombre, parsearPrecio, extraerJson };
