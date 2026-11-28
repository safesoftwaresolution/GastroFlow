const db = require('../../../config/database');
const InsumoRepository = require('../../../repositories/Tenant/InsumoRepository');
const RecetaRepository = require('../../../repositories/Tenant/RecetaRepository');
const ComboRepository = require('../../../repositories/Tenant/ComboRepository');
const ComboVentaRepository = require('../../../repositories/Tenant/ComboVentaRepository');
const { convertirABase } = require('../../../utils/unidadesCosteo');

function cantidadABase(cantidad, unidad) {
    return convertirABase(cantidad, unidad || 'g').cantidadBase;
}

class InventarioRecetasService {
    static async checkStockParaProducto(tenantId, productoId, cantidad = 1) {
        const componentes = await ComboRepository.getComponentes(productoId, tenantId);
        if (componentes.length > 0) {
            const faltantes = [];
            for (const c of componentes) {
                const r = await this._checkStockReceta(
                    tenantId,
                    c.producto_id,
                    (Number.parseFloat(cantidad) || 1) * Number(c.cantidad)
                );
                faltantes.push(...(r.faltantes || []));
            }
            return { ok: faltantes.length === 0, faltantes };
        }
        return this._checkStockReceta(tenantId, productoId, cantidad);
    }

    static async _checkStockReceta(tenantId, productoId, cantidad = 1) {
        const receta = await RecetaRepository.findByProductoId(productoId, tenantId);
        if (!receta) {
            return { ok: true };
        }
        const ingredientes = await RecetaRepository.getIngredientes(receta.id);
        const porciones = Number.parseFloat(receta.porciones) || 1;
        const factor = (Number.parseFloat(cantidad) || 1) / porciones;

        const insumosPorId = await InsumoRepository.findByIds(
            (ingredientes || []).map(ing => ing.insumo_id),
            tenantId
        );

        const faltantes = (ingredientes || [])
            .map(ing => {
                const insumo = insumosPorId.get(ing.insumo_id);
                if (!insumo) {
                    return null;
                }
                const unidadBase = (insumo.unidad_base || 'g').toString().trim();
                const cantidadRequerida = (Number.parseFloat(ing.cantidad) || 0) * factor;
                const requerido = cantidadABase(cantidadRequerida, ing.unidad || unidadBase);
                const disponible = Number.parseFloat(insumo.stock_actual) || 0;

                if (disponible < requerido) {
                    return {
                        insumo_nombre: insumo.nombre,
                        requerido,
                        disponible,
                        unidad_base: unidadBase
                    };
                }
                return null;
            })
            .filter(Boolean);

        return { ok: faltantes.length === 0, faltantes };
    }

    static async checkStockParaSelecciones(tenantId, selecciones, cantidadCombos = 1) {
        const faltantes = [];
        for (const s of selecciones) {
            const check = await this.checkStockParaProducto(
                tenantId,
                s.producto_id,
                Number(s.cantidad) * Number(cantidadCombos)
            );
            if (!check.ok) {
                faltantes.push(...(check.faltantes || []));
            }
        }
        return { ok: faltantes.length === 0, faltantes };
    }

    static async descontarPorCombosFactura(tenantId, facturaId, conn = null) {
        try {
            const selecciones = await ComboVentaRepository.getSeleccionesPorFactura(facturaId, conn || undefined);
            for (const s of selecciones) {
                await this.descontarPorReceta(
                    tenantId,
                    s.producto_id,
                    Number(s.cantidad_por_combo) * Number(s.cantidad_combo),
                    'factura_' + facturaId,
                    ...(conn ? [conn] : [])
                );
            }
        } catch (error) {
            if (conn) {
                throw error;
            }
            // eslint-disable-next-line no-console
            console.error('Error al descontar inventario de combos:', error);
        }
    }

    static async descontarPorReceta(tenantId, productoId, cantidad, referencia, conn = null) {
        const componentes = await ComboRepository.getComponentes(productoId, tenantId, conn);
        if (componentes.length > 0) {
            for (const c of componentes) {
                await this._descontarRecetaProducto(
                    tenantId,
                    c.producto_id,
                    (Number.parseFloat(cantidad) || 1) * Number(c.cantidad),
                    referencia,
                    ...(conn ? [conn] : [])
                );
            }
            return;
        }
        await this._descontarRecetaProducto(tenantId, productoId, cantidad, referencia, ...(conn ? [conn] : []));
    }

    static async _ingredientesEnBase(tenantId, productoId, cantidad, conn = null) {
        const receta = await RecetaRepository.findByProductoId(productoId, tenantId, conn);
        if (!receta) {
            return [];
        }
        const ingredientes = await RecetaRepository.getIngredientes(receta.id, conn);
        const porciones = Number.parseFloat(receta.porciones) || 1;
        const factor = (Number.parseFloat(cantidad) || 1) / porciones;

        const insumosPorId = await InsumoRepository.findByIds(
            (ingredientes || []).map(ing => ing.insumo_id),
            tenantId,
            conn
        );

        const salidas = [];
        for (const ing of ingredientes || []) {
            const insumo = insumosPorId.get(ing.insumo_id);
            if (!insumo) {
                continue;
            }
            const cantidadRequerida = (Number.parseFloat(ing.cantidad) || 0) * factor;
            const cantidadEnBase = cantidadABase(cantidadRequerida, ing.unidad || insumo.unidad_base || 'g');
            if (cantidadEnBase > 0) {
                salidas.push({ insumo_id: ing.insumo_id, cantidad: cantidadEnBase });
            }
        }
        return salidas;
    }

    static async _descontarRecetaProducto(tenantId, productoId, cantidad, referencia, conn = null) {
        const salidas = await this._ingredientesEnBase(tenantId, productoId, cantidad, conn);
        await this.registrarSalidasLote(tenantId, salidas, referencia || `Receta producto ${productoId}`, conn);
    }

    static async descontarProductosLote(tenantId, lineas, referencia, conn = null) {
        const acumulado = [];
        for (const l of lineas || []) {
            try {
                const cant = Number.parseFloat(l.cantidad) || 1;
                const componentes = await ComboRepository.getComponentes(l.producto_id, tenantId, conn);
                if (componentes.length > 0) {
                    for (const c of componentes) {
                        acumulado.push(
                            ...(await this._ingredientesEnBase(
                                tenantId,
                                c.producto_id,
                                cant * Number(c.cantidad),
                                conn
                            ))
                        );
                    }
                } else {
                    acumulado.push(...(await this._ingredientesEnBase(tenantId, l.producto_id, cant, conn)));
                }
            } catch (err) {
                // eslint-disable-next-line no-console
                console.error('Error al calcular el descuento de inventario por receta:', err);
            }
        }
        await this.registrarSalidasLote(tenantId, acumulado, referencia, conn);
    }

    static async descontarPorModificadoresFactura(tenantId, facturaId, conn = null) {
        const [filas] = await (conn || db).query(
            `SELECT dfm.insumo_id, dfm.cantidad_insumo, dfm.unidad_insumo, df.cantidad AS cantidad_linea
             FROM detalle_factura_modificadores dfm
             JOIN detalle_factura df ON df.id = dfm.detalle_factura_id
             WHERE df.factura_id = ? AND dfm.insumo_id IS NOT NULL AND dfm.cantidad_insumo > 0`,
            [facturaId]
        );
        if (filas.length === 0) {
            return;
        }

        const porInsumo = new Map();
        for (const f of filas) {
            const cantidadTotal =
                (Number.parseFloat(f.cantidad_insumo) || 0) * (Number.parseFloat(f.cantidad_linea) || 1);
            const enBase = cantidadABase(cantidadTotal, f.unidad_insumo || 'g');
            if (enBase > 0) {
                porInsumo.set(f.insumo_id, (porInsumo.get(f.insumo_id) || 0) + enBase);
            }
        }

        try {
            await this.registrarSalidasLote(
                tenantId,
                [...porInsumo.entries()].map(([insumo_id, cantidad]) => ({ insumo_id, cantidad })),
                `factura_${facturaId} (toppings)`,
                conn
            );
        } catch (err) {
            if (conn) {
                throw err;
            }
            // eslint-disable-next-line no-console
            console.error('Error al descontar insumo de topping:', err);
        }
    }
}

module.exports = InventarioRecetasService;
