/**
 * Ítems (líneas) de una factura de proveedor: limpieza y validación de lo que llega del formulario o de la IA.
 * Es solo historial de compras: no se enlaza con insumos ni con el inventario.
 */
const { limpiarTexto, claveNombre, parsearPrecio } = require('./lecturaImagen');
const { ValidationError } = require('./errors');

const MAX_ITEMS = 300;
const MAX_CANTIDAD = 10000000;
const MAX_VALOR = 2000000000;

/** Cómo se escriben las unidades a mano → la forma que se guarda. Una unidad desconocida se conserva en minúsculas. */
const ALIAS_UNIDAD = {
    kg: 'kg',
    kilo: 'kg',
    kilos: 'kg',
    kilogramo: 'kg',
    kilogramos: 'kg',
    g: 'g',
    gr: 'g',
    gramo: 'g',
    gramos: 'g',
    lb: 'lb',
    lbs: 'lb',
    libra: 'lb',
    libras: 'lb',
    l: 'l',
    lt: 'l',
    lts: 'l',
    litro: 'l',
    litros: 'l',
    ml: 'ml',
    und: 'und',
    un: 'und',
    u: 'und',
    unidad: 'und',
    unidades: 'und',
    caja: 'caja',
    cajas: 'caja',
    bulto: 'bulto',
    bultos: 'bulto',
    paquete: 'paquete',
    paquetes: 'paquete',
    bolsa: 'bolsa',
    bolsas: 'bolsa',
    docena: 'docena',
    docenas: 'docena'
};

/** Unidad en su forma estándar, o null si no se indicó. */
function normalizarUnidad(valor) {
    const t = limpiarTexto(valor, 20).toLowerCase().replace(/\.$/, '');
    if (!t) {
        return null;
    }
    return ALIAS_UNIDAD[t] || t;
}

/** Cantidad decimal (acepta "1,5"): número > 0 con hasta 3 decimales, o null si no es válida. */
function parsearCantidad(valor) {
    const n =
        typeof valor === 'number'
            ? valor
            : Number(
                  String(valor ?? '')
                      .trim()
                      .replace(',', '.')
              );
    if (!Number.isFinite(n) || n <= 0 || n > MAX_CANTIDAD) {
        return null;
    }
    return Math.round(n * 1000) / 1000;
}

const redondear2 = n => Math.round(n * 100) / 100;

/** Una fila sin nada escrito (la fila vacía que deja el formulario) se descarta sin avisar. */
function estaVacia(it) {
    return (
        !limpiarTexto(it?.descripcion, 200) &&
        [it?.cantidad, it?.valor_unitario, it?.valor_total].every(v => !String(v ?? '').trim())
    );
}

/**
 * Ítems limpios y listos para guardar. Acepta un arreglo o su JSON (así llegan en un formulario multipart).
 * Lanza ValidationError (FACTURA_ITEM_INVALIDO) con el número de la línea si alguna no es válida.
 * @returns {Array<{linea:number, descripcion:string, descripcion_clave:string, cantidad:number, unidad:string|null, valor_unitario:number, valor_total:number}>}
 */
function normalizarItems(entrada) {
    let lista = entrada;
    if (typeof lista === 'string') {
        if (!lista.trim()) {
            return [];
        }
        try {
            lista = JSON.parse(lista);
        } catch {
            throw new ValidationError('El detalle de ítems no es válido', 'FACTURA_ITEMS_INVALIDOS');
        }
    }
    if (lista === undefined || lista === null) {
        return [];
    }
    if (!Array.isArray(lista)) {
        throw new ValidationError('El detalle de ítems no es válido', 'FACTURA_ITEMS_INVALIDOS');
    }
    const filas = lista.filter(it => !estaVacia(it));
    if (filas.length > MAX_ITEMS) {
        throw new ValidationError(`Una factura admite hasta ${MAX_ITEMS} ítems`, 'FACTURA_ITEMS_DEMASIADOS');
    }

    return filas.map((it, i) => {
        const linea = i + 1;
        const falla = motivo => new ValidationError(`Ítem ${linea}: ${motivo}`, 'FACTURA_ITEM_INVALIDO');

        const descripcion = limpiarTexto(it.descripcion, 200);
        const clave = claveNombre(descripcion);
        if (descripcion.length < 2 || !clave) {
            throw falla('escribe qué se compró');
        }
        const cantidad = parsearCantidad(it.cantidad);
        if (cantidad === null) {
            throw falla('la cantidad debe ser un número mayor que cero');
        }

        const tieneUnitario = String(it.valor_unitario ?? '').trim() !== '';
        const tieneTotal = String(it.valor_total ?? '').trim() !== '';
        let unitario = tieneUnitario ? parsearPrecio(it.valor_unitario) : null;
        let total = tieneTotal ? parsearPrecio(it.valor_total) : null;
        if ((tieneUnitario && unitario === null) || (tieneTotal && total === null)) {
            throw falla('el valor no es un monto válido');
        }
        if (unitario === null && total === null) {
            throw falla('indica el valor unitario o el valor total');
        }
        if (unitario === null) {
            unitario = redondear2(total / cantidad);
        } else if (total === null) {
            total = redondear2(unitario * cantidad);
        }
        if (unitario > MAX_VALOR || total > MAX_VALOR) {
            throw falla('el valor es demasiado grande');
        }

        return {
            linea,
            descripcion,
            descripcion_clave: clave.slice(0, 200),
            cantidad,
            unidad: normalizarUnidad(it.unidad),
            valor_unitario: unitario,
            valor_total: total
        };
    });
}

/** Suma de los valores totales de los ítems (para avisar si no cuadra con el total de la factura). */
function sumaItems(items) {
    return redondear2((items || []).reduce((s, it) => s + (Number(it.valor_total) || 0), 0));
}

module.exports = { normalizarItems, normalizarUnidad, parsearCantidad, sumaItems, MAX_ITEMS };
