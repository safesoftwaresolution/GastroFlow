const db = require('../../../config/database');
const InsumoRepository = require('../../../repositories/Tenant/InsumoRepository');
const MovimientoInventarioRepository = require('../../../repositories/Tenant/MovimientoInventarioRepository');

function calcularCostoEntrada(costoUnitario, insumo) {
    if (costoUnitario !== null && costoUnitario !== undefined) {
        return Number.parseFloat(costoUnitario);
    }
    if (insumo.costo_promedio !== null && insumo.costo_promedio !== undefined) {
        return Number.parseFloat(insumo.costo_promedio);
    }
    if (insumo.precio_compra && insumo.cantidad_compra) {
        return insumo.precio_compra / insumo.cantidad_compra;
    }
    return null;
}

function calcularNuevoCostoPromedio(cant, costo, stockActual, costoActual, nuevoStock) {
    const tieneCosto = costo !== null && costo !== undefined;
    const tieneStockOCostoActual = stockActual > 0 || (costoActual !== null && costoActual !== undefined);

    if (tieneCosto && tieneStockOCostoActual) {
        return (stockActual * (costoActual || costo) + cant * costo) / nuevoStock;
    }
    return costo;
}

async function registrarGastoFinanzasSiAplica(tenantId, insumo, insumoId, cant, costo, { usuario_id, conn } = {}) {
    if (!costo || costo <= 0 || cant <= 0) {
        return;
    }

    const FinanzasService = require('../FinanzasService');
    try {
        await FinanzasService.registrarGastoInventario(tenantId, {
            monto: costo * cant,
            insumo_nombre: insumo.nombre,
            mov_id: insumoId,
            categoria_nombre: insumo.categoria_nombre,
            usuario_id,
            conn
        });
    } catch (finErr) {
        // eslint-disable-next-line no-console
        console.error('Error al registrar gasto en finanzas:', finErr);
    }
}

class InventarioMovimientosService {
    static async listInsumos(tenantId, filters = {}) {
        const rows = await InsumoRepository.findAll(tenantId, filters);
        return (rows || []).map(r => ({
            ...r,
            stock_actual: Number.parseFloat(r.stock_actual) || 0,
            stock_minimo: Number.parseFloat(r.stock_minimo) || 0,
            costo_promedio:
                r.costo_promedio !== null && r.costo_promedio !== undefined
                    ? Number.parseFloat(r.costo_promedio)
                    : null,
            unidad_base: r.unidad_base || 'g'
        }));
    }

    static async getInsumo(id, tenantId) {
        return InsumoRepository.findById(id, tenantId);
    }

    static async registrarEntrada(
        tenantId,
        { insumo_id, cantidad, costo_unitario, referencia, proveedor_id, documento_referencia, usuario_id },
        externa = null
    ) {
        const insumo = await InsumoRepository.findById(insumo_id, tenantId, externa);
        if (!insumo) {
            throw new Error('Insumo no encontrado');
        }
        const cant = Number.parseFloat(cantidad);
        if (cant <= 0) {
            throw new Error('La cantidad debe ser mayor a 0');
        }

        const costo = calcularCostoEntrada(costo_unitario, insumo);
        const conn = externa || (await db.getConnection());
        try {
            if (!externa) {
                await conn.beginTransaction();
            }
            await conn.query(
                `INSERT INTO movimientos_inventario (tenant_id, insumo_id, proveedor_id, tipo, cantidad, costo_unitario, referencia, documento_referencia) VALUES (?, ?, ?, 'entrada', ?, ?, ?, ?)`,
                [
                    tenantId,
                    insumo_id,
                    proveedor_id || null,
                    cant,
                    costo,
                    referencia || null,
                    documento_referencia || null
                ]
            );

            const stockActual = Number.parseFloat(insumo.stock_actual) || 0;
            const costoActual =
                insumo.costo_promedio !== null && insumo.costo_promedio !== undefined
                    ? Number.parseFloat(insumo.costo_promedio)
                    : null;
            const nuevoStock = stockActual + cant;
            const nuevoCosto = calcularNuevoCostoPromedio(cant, costo, stockActual, costoActual, nuevoStock);

            const stockValorizadoActual = Number.parseFloat(insumo.stock_valorizado) || 0;
            const nuevoStockValorizado = stockValorizadoActual + cant;

            await conn.query(
                'UPDATE insumos SET stock_actual = ?, stock_valorizado = ?, costo_promedio = ? WHERE id = ? AND tenant_id = ?',
                [nuevoStock, nuevoStockValorizado, nuevoCosto, insumo_id, tenantId]
            );

            await registrarGastoFinanzasSiAplica(tenantId, insumo, insumo_id, cant, costo, { usuario_id, conn });

            if (!externa) {
                await conn.commit();
            }
            return { nuevoStock, nuevoCosto };
        } catch (e) {
            if (!externa) {
                await conn.rollback();
            }
            throw e;
        } finally {
            if (!externa) {
                conn.release();
            }
        }
    }

    static async registrarSalida(tenantId, { insumo_id, cantidad, referencia }) {
        const insumo = await InsumoRepository.findById(insumo_id, tenantId);
        if (!insumo) {
            throw new Error('Insumo no encontrado');
        }
        const cant = Number.parseFloat(cantidad);
        if (cant <= 0) {
            throw new Error('La cantidad debe ser mayor a 0');
        }
        const stockActual = Number.parseFloat(insumo.stock_actual) || 0;
        if (stockActual < cant) {
            // eslint-disable-next-line no-console
            console.warn(
                `[Inventario] Stock insuficiente para ${insumo.nombre}. Disponible: ${stockActual}, Requerido: ${cant}. Se permitirá stock negativo.`
            );
        }
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            await conn.query(
                `INSERT INTO movimientos_inventario (tenant_id, insumo_id, tipo, cantidad, costo_unitario, referencia) VALUES (?, ?, 'salida', ?, ?, ?)`,
                [tenantId, insumo_id, cant, insumo.costo_promedio, referencia || null]
            );
            await conn.query(
                'UPDATE insumos SET stock_actual = COALESCE(stock_actual, 0) - ?, stock_valorizado = COALESCE(stock_valorizado, 0) - ? WHERE id = ? AND tenant_id = ?',
                [cant, cant, insumo_id, tenantId]
            );
            const [[fila]] = await conn.query('SELECT stock_actual FROM insumos WHERE id = ?', [insumo_id]);
            await conn.commit();
            return { nuevoStock: Number.parseFloat(fila?.stock_actual) || 0 };
        } catch (e) {
            await conn.rollback();
            throw e;
        } finally {
            conn.release();
        }
    }

    static async registrarSalidasLote(tenantId, salidas, referencia, externa = null) {
        const porInsumo = new Map();
        for (const s of salidas || []) {
            const cant = Number.parseFloat(s.cantidad);
            if (s.insumo_id && cant > 0) {
                porInsumo.set(s.insumo_id, (porInsumo.get(s.insumo_id) || 0) + cant);
            }
        }
        if (porInsumo.size === 0) {
            return { insumos: 0 };
        }

        const insumos = await InsumoRepository.findByIds([...porInsumo.keys()], tenantId, externa);
        const ordenados = [...porInsumo.entries()].filter(([id]) => insumos.has(id)).sort((a, b) => a[0] - b[0]);
        if (ordenados.length === 0) {
            return { insumos: 0 };
        }

        const conn = externa || (await db.getConnection());
        try {
            if (!externa) {
                await conn.beginTransaction();
            }
            for (const [insumoId, cant] of ordenados) {
                const insumo = insumos.get(insumoId);
                if ((Number.parseFloat(insumo.stock_actual) || 0) < cant) {
                    // eslint-disable-next-line no-console
                    console.warn(
                        `[Inventario] Stock insuficiente para ${insumo.nombre}. Disponible: ${insumo.stock_actual}, Requerido: ${cant}. Se permitirá stock negativo.`
                    );
                }
                await conn.query(
                    `INSERT INTO movimientos_inventario (tenant_id, insumo_id, tipo, cantidad, costo_unitario, referencia) VALUES (?, ?, 'salida', ?, ?, ?)`,
                    [tenantId, insumoId, cant, insumo.costo_promedio, referencia || null]
                );
                await conn.query(
                    'UPDATE insumos SET stock_actual = COALESCE(stock_actual, 0) - ?, stock_valorizado = COALESCE(stock_valorizado, 0) - ? WHERE id = ? AND tenant_id = ?',
                    [cant, cant, insumoId, tenantId]
                );
            }
            if (!externa) {
                await conn.commit();
            }
            return { insumos: ordenados.length };
        } catch (e) {
            if (!externa) {
                await conn.rollback();
            }
            throw e;
        } finally {
            if (!externa) {
                conn.release();
            }
        }
    }

    static async registrarAjuste(tenantId, { insumo_id, cantidad, referencia }) {
        const insumo = await InsumoRepository.findById(insumo_id, tenantId);
        if (!insumo) {
            throw new Error('Insumo no encontrado');
        }
        const cant = Number.parseFloat(cantidad);
        const stockActual = Number.parseFloat(insumo.stock_actual) || 0;
        const nuevoStock = Math.max(0, stockActual + cant);
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            await conn.query(
                `INSERT INTO movimientos_inventario (tenant_id, insumo_id, tipo, cantidad, costo_unitario, referencia) VALUES (?, ?, 'ajuste', ?, NULL, ?)`,
                [tenantId, insumo_id, cant, referencia || 'Ajuste manual']
            );
            await conn.query('UPDATE insumos SET stock_actual = ? WHERE id = ? AND tenant_id = ?', [
                nuevoStock,
                insumo_id,
                tenantId
            ]);
            await conn.commit();
            return { nuevoStock };
        } catch (e) {
            await conn.rollback();
            throw e;
        } finally {
            conn.release();
        }
    }

    static async getMovimientos(tenantId, filters = {}) {
        return MovimientoInventarioRepository.findByTenant(tenantId, filters);
    }

    static async getResumenValorizacion(tenantId) {
        const insumos = await InsumoRepository.findAll(tenantId, {});

        const valorizacion = (insumos || []).reduce(
            (acc, i) => {
                const stock = Number.parseFloat(i.stock_actual) || 0;
                if (stock <= 0) {
                    return acc;
                }

                const stockValorizado = Number.parseFloat(i.stock_valorizado) || 0;
                const stockParaValorizar = Math.max(0, Math.min(stock, stockValorizado));

                let costo =
                    i.costo_promedio !== null && i.costo_promedio !== undefined
                        ? Number.parseFloat(i.costo_promedio)
                        : 0;
                if (costo === 0) {
                    if (i.categoria_nombre === 'Cerámicas' && Number.parseFloat(i.precio_venta) > 0) {
                        costo = Number.parseFloat(i.precio_venta);
                    } else if (Number.parseFloat(i.precio_compra) > 0 && Number.parseFloat(i.cantidad_compra) > 0) {
                        costo = Number.parseFloat(i.precio_compra) / Number.parseFloat(i.cantidad_compra);
                    }
                }

                return {
                    valorTotal: acc.valorTotal + stockParaValorizar * costo,
                    itemsContados: acc.itemsContados + 1
                };
            },
            { valorTotal: 0, itemsContados: 0 }
        );

        return {
            total_insumos: (insumos || []).length,
            con_stock: valorizacion.itemsContados,
            valor_total: Math.round(valorizacion.valorTotal * 100) / 100
        };
    }

    static async getResumenBajoStock(tenantId) {
        const insumos = await InsumoRepository.findAll(tenantId, {});
        const lista = (insumos || [])
            .filter(i => {
                const actual = Number.parseFloat(i.stock_actual) || 0;
                const min = Number.parseFloat(i.stock_minimo) || 0;
                return actual <= min;
            })
            .map(i => ({
                id: i.id,
                codigo: i.codigo,
                nombre: i.nombre,
                stock_actual: Number.parseFloat(i.stock_actual) || 0,
                stock_minimo: Number.parseFloat(i.stock_minimo) || 0,
                unidad_base: i.unidad_base || 'g'
            }));
        return { cantidad: lista.length, lista: lista.slice(0, 10) };
    }

    static async getListaMercado(tenantId, incluirCerca = false) {
        const insumos = await InsumoRepository.findAll(tenantId, {});
        const lista = (insumos || [])
            .filter(i => {
                const actual = Number.parseFloat(i.stock_actual) || 0;
                const min = Number.parseFloat(i.stock_minimo) || 0;
                if (actual <= min) {
                    return true;
                }
                if (incluirCerca && min > 0 && actual <= min * 1.2) {
                    return true;
                }
                return false;
            })
            .map(i => ({
                id: i.id,
                codigo: i.codigo,
                nombre: i.nombre,
                stock_actual: Number.parseFloat(i.stock_actual) || 0,
                stock_minimo: Number.parseFloat(i.stock_minimo) || 0,
                unidad_base: i.unidad_base || 'g',
                bajo: (Number.parseFloat(i.stock_actual) || 0) <= (Number.parseFloat(i.stock_minimo) || 0)
            }));
        return { lista };
    }
}

module.exports = InventarioMovimientosService;
