/**
 * cortar-factura.js — Cómo partir la foto de una factura LARGA (un tiquete angosto y de metro y medio) para que la IA
 * pueda leerla. Reducir toda la foto a 2000 px de alto la deja con letra ilegible: en vez de eso se conserva el ancho y se
 * corta en trozos que se solapan un poco (así una línea que cae en el borde aparece completa en uno de los dos).
 * Solo calcula medidas (sin canvas), por eso se puede probar sin navegador.
 */
(function (raiz) {
    'use strict';

    const ANCHO_MAX = 1600; // px: ancho al que se lee una factura larga (letra pequeña)
    const ALTO_TROZO = 2000; // px: alto máximo de cada trozo
    const SOLAPE = 160; // px que se repiten entre un trozo y el siguiente
    const LADO_MAX = 2000; // px: foto normal (no larga) → se reduce a este lado mayor

    /**
     * @param {{ancho:number, alto:number, maxTrozos?:number}} foto - medidas originales y cuántos trozos admite como máximo
     * @returns {{escala:number, anchoSalida:number, trozos:Array<{sy:number, sh:number, alto:number}>}}
     *   sy/sh = franja de la foto original (px originales); alto = alto del trozo ya reducido (px de salida)
     */
    function calcularTrozos({ ancho, alto, maxTrozos = 1 }) {
        const w = Math.max(1, Number(ancho) || 1);
        const h = Math.max(1, Number(alto) || 1);
        const limite = Math.max(1, Math.floor(maxTrozos));
        const escalaAncho = Math.min(1, ANCHO_MAX / w);
        const altoEscalado = h * escalaAncho;

        // Foto normal (horizontal o que cabe en un trozo): una sola pieza, como siempre.
        if (h <= w || altoEscalado <= ALTO_TROZO) {
            const escala = Math.min(1, LADO_MAX / Math.max(w, h));
            return {
                escala,
                anchoSalida: Math.round(w * escala),
                trozos: [{ sy: 0, sh: h, alto: Math.round(h * escala) }]
            };
        }

        const paso = ALTO_TROZO - SOLAPE;
        let escala = escalaAncho;
        let n = Math.ceil((altoEscalado - SOLAPE) / paso);
        if (n > limite) {
            // No caben más trozos: se reduce la foto entera lo justo para que quepa en `limite` trozos.
            n = limite;
            escala = (limite * ALTO_TROZO - (limite - 1) * SOLAPE) / h;
        }
        const altoTotal = h * escala;
        const trozos = [];
        for (let i = 0; i < n; i++) {
            // El último trozo se apoya en el final de la foto para no quedar con una franja diminuta.
            const arriba = i === n - 1 ? Math.max(0, altoTotal - ALTO_TROZO) : i * paso;
            const abajo = Math.min(arriba + ALTO_TROZO, altoTotal);
            trozos.push({ sy: arriba / escala, sh: (abajo - arriba) / escala, alto: Math.max(1, Math.round(abajo - arriba)) });
        }
        return { escala, anchoSalida: Math.max(1, Math.round(w * escala)), trozos };
    }

    const api = { calcularTrozos, ANCHO_MAX, ALTO_TROZO, SOLAPE, LADO_MAX };
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    } else {
        raiz.CortarFactura = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
