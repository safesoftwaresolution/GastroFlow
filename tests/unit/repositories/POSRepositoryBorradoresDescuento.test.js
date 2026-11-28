jest.mock('../../../config/database', () => ({
    query: jest.fn()
}));
jest.mock('../../../repositories/Tenant/ComboVentaRepository', () => ({
    getSeleccionesPorItems: jest.fn().mockResolvedValue(new Map())
}));

const db = require('../../../config/database');
const POSRepository = require('../../../repositories/Tenant/POSRepository');

describe('POSRepository.getBorradores: conservación de descuentos y servicios al reconstruir desde cocina', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('conserva descuento_porcentaje, descuento_valor, descuento_manual y servicios al reconstruir desde pedido_items', async () => {
        const snapshotCarrito = [
            {
                producto_id: 10,
                nombre: 'Hamburguesa Clásica',
                precio: 20000,
                precio_original: 20000,
                cantidad: 2,
                descuento_porcentaje: 15,
                descuento_valor: 0,
                descuento_manual: true,
                promocion_regla: null,
                modificadores_seleccion: [{ grupo_id: 1, opciones: [5] }],
                modificadores_total: 3000,
                modificadores_hash: '5'
            },
            {
                producto_id: 11,
                nombre: 'Limonada',
                precio: 8000,
                precio_original: 8000,
                cantidad: 2,
                descuento_porcentaje: 0,
                descuento_valor: 3000, // $1.500 por unidad (total línea = $3.000 para 2 unidades)
                descuento_manual: true,
                promocion_regla: null,
                modificadores_seleccion: [],
                modificadores_total: 0,
                modificadores_hash: null
            },
            {
                producto_id: null,
                servicio_id: 99,
                es_servicio: true,
                nombre: 'Domicilio',
                precio: 5000,
                precio_original: 5000,
                cantidad: 1,
                descuento_porcentaje: 0,
                descuento_valor: 0,
                modificadores_total: 0
            }
        ];

        // 1. Consulta de pos_borradores
        db.query.mockResolvedValueOnce([
            [
                {
                    id: 1,
                    cliente_id: 4,
                    nombre_cliente: 'Carlos',
                    items: JSON.stringify(snapshotCarrito),
                    total: 58000,
                    notas: null,
                    pedido_cocina_id: 50,
                    mesa_cocina_id: 8
                }
            ]
        ]);

        // 2. Consulta de pedido_items vivos (sin descuento ni servicios, y con Limonada subida a 4 unidades en Mesas)
        db.query.mockResolvedValueOnce([
            [
                {
                    id: 501,
                    pedido_id: 50,
                    producto_id: 10,
                    combo_id: null,
                    servicio_id: null,
                    es_servicio: 0,
                    cantidad: 2,
                    unidad_medida: 'UND',
                    precio_unitario: 23000, // 20000 base + 3000 topping
                    nota: null,
                    nombre: 'Hamburguesa Clásica',
                    categoria_id: 2
                },
                {
                    id: 502,
                    pedido_id: 50,
                    producto_id: 11,
                    combo_id: null,
                    servicio_id: null,
                    es_servicio: 0,
                    cantidad: 4, // subió de 2 a 4 unidades
                    unidad_medida: 'UND',
                    precio_unitario: 8000,
                    nota: null,
                    nombre: 'Limonada',
                    categoria_id: 3
                }
            ]
        ]);

        // 3. Consulta de pedido_item_modificadores
        db.query.mockResolvedValueOnce([
            [
                {
                    pedido_item_id: 501,
                    opcion_modificador_id: 5,
                    grupo_nombre: 'Adiciones',
                    opcion_nombre: 'Tocineta',
                    precio_adicional: 3000,
                    cantidad: 1,
                    grupo_id: 1
                }
            ]
        ]);

        const borradores = await POSRepository.getBorradores(1, 7);
        expect(borradores).toHaveLength(1);

        const [orden] = borradores;
        expect(orden.items).toHaveLength(3);

        // Línea 1: conserva 15% de descuento sobre el precio base (20000), sin descontar el topping (3000)
        expect(orden.items[0]).toMatchObject({
            producto_id: 10,
            precio: 20000,
            modificadores_total: 3000,
            cantidad: 2,
            descuento_porcentaje: 15,
            descuento_valor: 0,
            descuento_manual: true
        });

        // Línea 2: el descuento manual cubre solo las 2 unidades que descontó el cajero, no las 4 actuales
        expect(orden.items[1]).toMatchObject({
            producto_id: 11,
            precio: 8000,
            cantidad: 4,
            descuento_porcentaje: 0,
            descuento_valor: 3000,
            descuento_manual: true
        });

        // Línea 3: conserva el servicio de domicilio que no viaja a cocina
        expect(orden.items[2]).toMatchObject({
            es_servicio: true,
            servicio_id: 99,
            precio: 5000,
            cantidad: 1
        });

        // Total esperado:
        // Hamburguesa: (2 * 20000 * 0.85) + (2 * 3000) = 34000 + 6000 = 40000
        // Limonada: (4 * 8000) - 3000 = 29000
        // Domicilio: 5000
        // Total = 74000
        expect(orden.total).toBe(74000);
    });

    const linea = (extra = {}) => ({
        producto_id: 10,
        nombre: 'Jugo',
        precio: 10000,
        precio_original: 10000,
        cantidad: 2,
        descuento_porcentaje: 10,
        descuento_valor: 0,
        descuento_manual: false,
        promocion_regla: null,
        modificadores_total: 0,
        modificadores_hash: null,
        ...extra
    });

    const filaViva = (extra = {}) => ({
        id: 601,
        pedido_id: 50,
        producto_id: 10,
        es_servicio: 0,
        cantidad: 2,
        precio_unitario: 10000,
        nombre: 'Jugo',
        ...extra
    });

    async function cargar(snapshot, filas) {
        db.query.mockResolvedValueOnce([[{ id: 1, items: JSON.stringify(snapshot), total: 0, pedido_cocina_id: 50 }]]);
        db.query.mockResolvedValueOnce([filas]);
        if (filas.length > 0) {
            db.query.mockResolvedValueOnce([[]]);
        }
        const [orden] = await POSRepository.getBorradores(1, 7);
        return orden;
    }

    test('no vuelve a aplicar una promoción que Mesas ya dejó dentro del precio', async () => {
        const regla = { cantidad_minima: 2, valor_tipo: 'porcentaje', valor: 10 };
        const orden = await cargar([linea({ promocion_regla: regla })], [filaViva({ precio_unitario: 9000 })]);

        expect(orden.items[0]).toMatchObject({ precio: 9000, descuento_porcentaje: 0, promocion_regla: null });
        expect(orden.total).toBe(18000);
    });

    test('quita el descuento por cantidad si el pedido quedó por debajo del mínimo', async () => {
        const regla = { cantidad_minima: 2, valor_tipo: 'porcentaje', valor: 10 };
        const orden = await cargar([linea({ promocion_regla: regla })], [filaViva({ cantidad: 1 })]);

        expect(orden.items[0]).toMatchObject({ descuento_porcentaje: 0, promocion_regla: regla });
        expect(orden.total).toBe(10000);
    });

    test('no extiende un descuento manual a una fila agregada desde Mesas', async () => {
        const orden = await cargar(
            [linea({ descuento_manual: true })],
            [filaViva(), filaViva({ id: 602, nota: 'sin hielo' })]
        );

        expect(orden.items[0]).toMatchObject({ descuento_porcentaje: 10, descuento_manual: true });
        expect(orden.items[1]).toMatchObject({ descuento_porcentaje: 0, descuento_valor: 0, descuento_manual: false });
        expect(orden.total).toBe(38000);
    });

    test('convierte un porcentaje manual a valor cuando la misma fila sube de cantidad', async () => {
        const orden = await cargar([linea({ descuento_manual: true })], [filaViva({ cantidad: 4 })]);

        expect(orden.items[0]).toMatchObject({ descuento_porcentaje: 0, descuento_valor: 2000 });
        expect(orden.total).toBe(38000);
    });

    test('no revive los servicios guardados cuando el pedido ya no tiene ítems por cobrar', async () => {
        const domicilio = { es_servicio: true, servicio_id: 99, nombre: 'Domicilio', precio: 5000, cantidad: 1 };
        const orden = await cargar([linea(), domicilio], []);

        expect(orden.items).toEqual([]);
        expect(orden.total).toBe(0);
    });
});
