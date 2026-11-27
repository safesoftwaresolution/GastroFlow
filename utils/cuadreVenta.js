/**
 * Cuadre aritmético de una venta: cada línea vale cantidad x precio y el total es la suma de las líneas.
 * Solo comprueba que las cifras sean coherentes entre sí; qué precio es el permitido lo decide
 * PrecioCatalogoService.
 *
 * Debe aplicarse DESPUÉS de resolver toppings y combos en el servidor: el POS manda `precio` sin toppings
 * y `subtotal` con ellos, así que las líneas tal como llegan no cuadran.
 */

const TOLERANCIA_LINEA = 0.5; // redondeos de pesos
const TOLERANCIA_TOTAL = 1;

function errorDescuadre(detalle) {
    return Object.assign(
        new Error(
            `${detalle} Puede que un precio haya cambiado: quita esos productos del carrito, vuelve a agregarlos y cobra de nuevo.`
        ),
        { status: 400, codigo: 'VENTA_DESCUADRADA' }
    );
}

// Negado a propósito: un dato ausente da NaN y debe contar como descuadre.
const cuadra = (a, b, tolerancia) => Math.abs(a - b) <= tolerancia;

/**
 * @param {Array<{cantidad:number|string, precio:number|string, subtotal:number|string, nombre?:string}>} lineas
 * @param {number|string} total
 * @throws {Error} status 400, codigo 'VENTA_DESCUADRADA'
 */
function exigirCuadre(lineas, total) {
    let suma = 0;
    lineas.forEach((linea, i) => {
        const subtotal = Number(linea.subtotal ?? Number.NaN);
        const esperado = Number(linea.cantidad) * Number(linea.precio ?? Number.NaN);
        if (!cuadra(subtotal, esperado, TOLERANCIA_LINEA)) {
            throw errorDescuadre(`El valor de la línea ${i + 1} no coincide con su cantidad y precio.`);
        }
        suma += subtotal;
    });

    if (!cuadra(Number(total), suma, TOLERANCIA_TOTAL)) {
        throw errorDescuadre('El total de la venta no coincide con la suma de los productos.');
    }
}

module.exports = { exigirCuadre };
