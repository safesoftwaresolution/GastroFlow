const { normalizarItems, normalizarUnidad, parsearCantidad, sumaItems } = require('../../../utils/itemsFactura');

describe('normalizarUnidad', () => {
    it.each([
        ['Kilos', 'kg'],
        ['KG', 'kg'],
        ['libras', 'lb'],
        ['Lt.', 'l'],
        ['unidades', 'und'],
        ['bulto', 'bulto'],
        ['arroba', 'arroba']
    ])('%s -> %s', (entrada, esperado) => {
        expect(normalizarUnidad(entrada)).toBe(esperado);
    });

    it('sin unidad es null', () => {
        expect(normalizarUnidad('  ')).toBeNull();
        expect(normalizarUnidad(undefined)).toBeNull();
    });
});

describe('parsearCantidad', () => {
    it('acepta decimales con coma o punto, con hasta 3 decimales', () => {
        expect(parsearCantidad('2,5')).toBe(2.5);
        expect(parsearCantidad('1.2504')).toBe(1.25);
        expect(parsearCantidad(3)).toBe(3);
    });

    it.each([0, -1, '', 'abc', null, 99999999999])('rechaza %p', valor => {
        expect(parsearCantidad(valor)).toBeNull();
    });
});

describe('normalizarItems', () => {
    it('calcula el total si solo hay valor unitario y el unitario si solo hay total', () => {
        const [a, b] = normalizarItems([
            { descripcion: 'Arroz', cantidad: 10, unidad: 'kg', valor_unitario: 3300 },
            { descripcion: 'Aceite', cantidad: 3, valor_total: '30.000' }
        ]);
        expect(a).toMatchObject({ valor_unitario: 3300, valor_total: 33000, linea: 1 });
        expect(b).toMatchObject({ valor_unitario: 10000, valor_total: 30000, linea: 2, unidad: null });
    });

    it('la clave ignora tildes, mayúsculas y signos: así se reconoce el mismo ítem entre facturas', () => {
        const [a, b] = normalizarItems([
            { descripcion: 'Fríjol  Cargamanto', cantidad: 1, valor_unitario: 1 },
            { descripcion: 'frijol cargamanto!', cantidad: 1, valor_unitario: 1 }
        ]);
        expect(a.descripcion_clave).toBe('frijolcargamanto');
        expect(b.descripcion_clave).toBe(a.descripcion_clave);
    });

    it('descarta en silencio las filas completamente vacías', () => {
        expect(normalizarItems([{ descripcion: '', cantidad: '', valor_unitario: '', valor_total: '' }])).toEqual([]);
    });

    it('sin ítems (undefined, null, "" o []) devuelve una lista vacía', () => {
        expect(normalizarItems(undefined)).toEqual([]);
        expect(normalizarItems(null)).toEqual([]);
        expect(normalizarItems('')).toEqual([]);
        expect(normalizarItems([])).toEqual([]);
    });

    it.each([
        ['sin descripción', [{ descripcion: '', cantidad: 1, valor_unitario: 5 }], /Ítem 1: escribe qué se compró/],
        [
            'solo signos en la descripción',
            [{ descripcion: '???', cantidad: 1, valor_unitario: 5 }],
            /escribe qué se compró/
        ],
        ['cantidad cero', [{ descripcion: 'Sal', cantidad: 0, valor_unitario: 5 }], /cantidad debe ser/],
        ['cantidad negativa', [{ descripcion: 'Sal', cantidad: -2, valor_unitario: 5 }], /cantidad debe ser/],
        ['sin valores', [{ descripcion: 'Sal', cantidad: 1 }], /valor unitario o el valor total/],
        ['valor no numérico', [{ descripcion: 'Sal', cantidad: 1, valor_unitario: 'caro' }], /monto válido/],
        [
            'la segunda línea falla',
            [
                { descripcion: 'Sal', cantidad: 1, valor_unitario: 5 },
                { descripcion: 'Azúcar', cantidad: 'x', valor_unitario: 5 }
            ],
            /Ítem 2:/
        ]
    ])('rechaza: %s', (_, entrada, mensaje) => {
        expect(() => normalizarItems(entrada)).toThrow(mensaje);
        try {
            normalizarItems(entrada);
        } catch (e) {
            expect(e.code).toBe('FACTURA_ITEM_INVALIDO');
            expect(e.statusCode).toBe(400);
        }
    });

    it('rechaza un JSON roto o algo que no es una lista', () => {
        expect(() => normalizarItems('{no es json')).toThrow(/no es válido/);
        expect(() => normalizarItems({ descripcion: 'Sal' })).toThrow(/no es válido/);
    });

    it('rechaza más de 300 ítems', () => {
        const muchos = Array.from({ length: 301 }, (_, i) => ({
            descripcion: `Item ${i}`,
            cantidad: 1,
            valor_unitario: 1
        }));
        expect(() => normalizarItems(muchos)).toThrow(/hasta 300/);
    });
});

describe('sumaItems', () => {
    it('suma los valores totales', () => {
        expect(sumaItems([{ valor_total: 100.5 }, { valor_total: '200' }])).toBe(300.5);
        expect(sumaItems([])).toBe(0);
    });
});
