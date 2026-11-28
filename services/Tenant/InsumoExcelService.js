const ExcelJS = require('exceljs');
const InsumoService = require('./InsumoService');
const { UNIDADES_COMPRA } = require('../../utils/unidadesCosteo');

const EJEMPLOS_PLANTILLA = [
    ['PECH-001', 'Pechuga de pollo', 'kg', 18000, 'Carnes', 5, 'Deshuesada'],
    ['QUES-002', 'Queso mozzarella', 'lb', 11500, 'Lácteos', 4, ''],
    ['ACEI-003', 'Aceite vegetal', 'l', 9800, 'Abarrotes', 3, 'Bidón'],
    ['PAN-004', 'Pan hamburguesa', 'und', 900, 'Panadería', 30, 'Paquete x 6'],
    [' SALSA-005', 'Salsa de la casa', 'gal', 38000, 'Salsas', 1, 'Galón 3.785 L']
];

const UNIDADES_REFERENCIA = [
    ['kg', 'Kilogramo', 'Peso', '1 kg = 1.000 g'],
    ['lb', 'Libra', 'Peso', '1 lb = 500 g'],
    ['g', 'Gramo', 'Peso', '1 g'],
    ['l', 'Litro', 'Volumen', '1 l = 1.000 ml'],
    ['gal', 'Galón', 'Volumen', '1 gal = 3.785 ml'],
    ['ml', 'Mililitro', 'Volumen', '1 ml'],
    ['und', 'Unidad', 'Conteo', 'Por pieza (pan, huevo, lata, sobre)']
];

function textoCelda(val) {
    if (val === null || val === undefined) {
        return '';
    }
    if (typeof val === 'object') {
        if (Array.isArray(val.richText)) {
            return val.richText
                .map(t => t.text)
                .join('')
                .trim();
        }
        if (val.result !== undefined) {
            return String(val.result).trim();
        }
        if (val.text !== undefined) {
            return String(val.text).trim();
        }
    }
    return String(val).trim();
}

function filaInsumoDesdeExcel(row) {
    const codigo = textoCelda(row.getCell(1).value);
    const nombre = textoCelda(row.getCell(2).value);
    const unidad = textoCelda(row.getCell(3).value).toLowerCase();
    const precioRaw = textoCelda(row.getCell(4).value);
    const categoria = textoCelda(row.getCell(5).value);
    const minimoRaw = textoCelda(row.getCell(6).value);
    const notas = textoCelda(row.getCell(7).value);

    const vacia = !codigo && !nombre && !unidad && !precioRaw;
    return {
        vacia,
        datos: {
            codigo,
            nombre,
            unidad_compra: unidad || 'kg',
            precio_compra: precioRaw === '' ? Number.NaN : Number(precioRaw),
            categoria: categoria || null,
            stock_minimo: minimoRaw === '' ? 0 : Number(minimoRaw),
            notas: notas || null
        }
    };
}

class InsumoExcelService {
    static async generarPlantillaBuffer() {
        const workbook = new ExcelJS.Workbook();
        const ws = workbook.addWorksheet('Insumos');

        ws.columns = [
            { header: 'codigo', key: 'codigo', width: 16 },
            { header: 'nombre', key: 'nombre', width: 32 },
            { header: 'unidad_compra', key: 'unidad_compra', width: 16 },
            { header: 'precio_compra', key: 'precio_compra', width: 16 },
            { header: 'categoria', key: 'categoria', width: 18 },
            { header: 'stock_minimo', key: 'stock_minimo', width: 15 },
            { header: 'notas', key: 'notas', width: 28 }
        ];

        const headerRow = ws.getRow(1);
        headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0D6EFD' } };
        headerRow.alignment = { vertical: 'middle' };

        EJEMPLOS_PLANTILLA.forEach(r => {
            const fila = ws.addRow(r);
            fila.getCell(1).value = String(r[0]).trim();
        });

        const listaUnidades = `"${UNIDADES_COMPRA.join(',')}"`;
        for (let fila = 2; fila <= 500; fila++) {
            ws.getCell(`C${fila}`).dataValidation = {
                type: 'list',
                allowBlank: false,
                formulae: [listaUnidades],
                showErrorMessage: true,
                errorTitle: 'Unidad no válida',
                error: `Usa una de: ${UNIDADES_COMPRA.join(', ')}`
            };
        }

        const wsRef = workbook.addWorksheet('Unidades permitidas');
        wsRef.columns = [
            { header: 'Código (escribe esto en unidad_compra)', key: 'cod', width: 36 },
            { header: 'Nombre', key: 'nom', width: 18 },
            { header: 'Tipo', key: 'tipo', width: 14 },
            { header: 'Equivalencia para recetas', key: 'eq', width: 26 }
        ];
        wsRef.getRow(1).font = { bold: true };
        UNIDADES_REFERENCIA.forEach(r => wsRef.addRow(r));

        return workbook.xlsx.writeBuffer();
    }

    static async importarDesdeBuffer(tenantId, buffer) {
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(buffer);

        const ws = workbook.getWorksheet('Insumos') || workbook.worksheets[0];
        if (!ws) {
            const err = new Error('El archivo no contiene hojas válidas');
            err.statusCode = 400;
            throw err;
        }

        const filas = [];
        ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
            if (rowNumber === 1) {
                return;
            }
            const { vacia, datos } = filaInsumoDesdeExcel(row);
            if (!vacia) {
                filas.push({ fila: rowNumber, datos });
            }
        });

        if (filas.length === 0) {
            const err = new Error('La plantilla no tiene filas con datos para importar');
            err.statusCode = 400;
            throw err;
        }

        return InsumoService.importarLote(tenantId, filas);
    }
}

module.exports = InsumoExcelService;
