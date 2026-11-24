const { calcularTrozos, ALTO_TROZO, SOLAPE, LADO_MAX } = require('../../../public/js/core/cortar-factura');

describe('calcularTrozos: partir la foto de una factura larga', () => {
    it('una foto normal (horizontal) es una sola pieza reducida a 2000 px, como siempre', () => {
        const r = calcularTrozos({ ancho: 4000, alto: 3000 });
        expect(r.trozos).toHaveLength(1);
        expect(r.escala).toBe(LADO_MAX / 4000);
        expect(r.anchoSalida).toBe(2000);
        expect(r.trozos[0]).toMatchObject({ sy: 0, sh: 3000, alto: 1500 });
    });

    it('una foto vertical que cabe en un trozo tampoco se corta', () => {
        const r = calcularTrozos({ ancho: 900, alto: 1800, maxTrozos: 4 });
        expect(r.trozos).toHaveLength(1);
        expect(r.escala).toBe(1);
    });

    it('un tiquete largo conserva el ancho y se corta en trozos que se solapan', () => {
        const r = calcularTrozos({ ancho: 900, alto: 4500, maxTrozos: 4 });
        expect(r.escala).toBe(1); // el ancho (900) ya es menor que 1600: sin reducir
        expect(r.anchoSalida).toBe(900);
        expect(r.trozos.length).toBeGreaterThan(1);
        expect(r.trozos.length).toBeLessThanOrEqual(4);
        r.trozos.forEach(t => expect(t.alto).toBeLessThanOrEqual(ALTO_TROZO));

        // Cubren toda la foto, de arriba a abajo, y cada trozo repite el borde del anterior.
        expect(r.trozos[0].sy).toBe(0);
        const ultimo = r.trozos.at(-1);
        expect(ultimo.sy + ultimo.sh).toBeCloseTo(4500, 5);
        for (let i = 1; i < r.trozos.length; i++) {
            const anterior = r.trozos[i - 1];
            expect(r.trozos[i].sy).toBeLessThan(anterior.sy + anterior.sh); // solapan
            expect(anterior.sy + anterior.sh - r.trozos[i].sy).toBeGreaterThanOrEqual(SOLAPE - 1);
        }
    });

    it('una foto ancha y muy alta primero se reduce a 1600 px de ancho', () => {
        const r = calcularTrozos({ ancho: 3200, alto: 9000, maxTrozos: 4 });
        expect(r.anchoSalida).toBeLessThanOrEqual(1600);
        expect(r.trozos.length).toBeLessThanOrEqual(4);
    });

    it('nunca pasa del máximo de trozos: si no caben, reduce toda la foto lo justo', () => {
        const r = calcularTrozos({ ancho: 900, alto: 30000, maxTrozos: 2 });
        expect(r.trozos).toHaveLength(2);
        expect(r.escala).toBeLessThan(1);
        r.trozos.forEach(t => expect(t.alto).toBeLessThanOrEqual(ALTO_TROZO));
        const ultimo = r.trozos.at(-1);
        expect(ultimo.sy + ultimo.sh).toBeCloseTo(30000, 3);
    });

    it('con un solo trozo permitido se comporta como la reducción de antes (2000 px de alto)', () => {
        const r = calcularTrozos({ ancho: 900, alto: 4500, maxTrozos: 1 });
        expect(r.trozos).toHaveLength(1);
        expect(r.trozos[0].alto).toBeLessThanOrEqual(ALTO_TROZO);
        expect(r.trozos[0]).toMatchObject({ sy: 0, sh: 4500 });
    });

    it('tolera medidas inválidas sin lanzar', () => {
        const r = calcularTrozos({ ancho: 0, alto: 0 });
        expect(r.trozos).toHaveLength(1);
    });
});
