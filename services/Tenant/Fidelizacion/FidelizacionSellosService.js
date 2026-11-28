const db = require('../../../config/database');
const FidelizacionRepository = require('../../../repositories/Tenant/FidelizacionRepository');
const FidelizacionInscripcionService = require('./FidelizacionInscripcionService');
const FidelizacionWalletService = require('./FidelizacionWalletService');

class FidelizacionSellosService {
    static async sellarPorFactura({ tenantId, facturaId, clienteId, total, usuarioId = null }) {
        try {
            if (!clienteId) {
                return { sellado: false, motivo: 'sin_cliente' };
            }
            const programa = await FidelizacionRepository.obtenerPrograma(tenantId);
            if (!programa || !programa.activo) {
                return { sellado: false, motivo: 'programa_inactivo' };
            }
            if (programa.modo_sello === 'producto') {
                if (!programa.producto_id) {
                    return { sellado: false, motivo: 'producto_no_configurado' };
                }
                const incluye = await FidelizacionRepository.facturaTieneProducto(
                    tenantId,
                    facturaId,
                    programa.producto_id
                );
                if (!incluye) {
                    return { sellado: false, motivo: 'sin_producto' };
                }
            } else if (Number(total) < Number(programa.monto_minimo)) {
                return { sellado: false, motivo: 'monto_insuficiente' };
            }

            const resultado = await FidelizacionSellosService._aplicarSello({
                tenantId,
                facturaId,
                clienteId,
                usuarioId,
                programa
            });
            if (resultado.sellado) {
                FidelizacionWalletService.sincronizarWallet(tenantId, resultado.tarjetaId, {
                    avisar: resultado.premioGanado
                }).catch(() => {});
            }
            return resultado;
        } catch (error) {
            // eslint-disable-next-line no-console
            console.error('Fidelización: no se pudo sellar la factura', facturaId, error.message);
            return { sellado: false, motivo: 'error' };
        }
    }

    static async _aplicarSello({ tenantId, facturaId, clienteId, usuarioId, programa }) {
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            const tarjeta = await FidelizacionRepository.obtenerTarjetaPorCliente(
                tenantId,
                clienteId,
                connection,
                true
            );
            if (!tarjeta || tarjeta.estado !== 'activa') {
                await connection.rollback();
                return { sellado: false, motivo: 'sin_tarjeta' };
            }
            const nuevo = await FidelizacionRepository.registrarMovimiento(connection, {
                tenantId,
                tarjetaId: tarjeta.id,
                tipo: 'sello',
                facturaId,
                usuarioId
            });
            if (!nuevo) {
                await connection.rollback();
                return { sellado: false, motivo: 'ya_sellada' };
            }

            let sellos = tarjeta.sellos + 1;
            let premiosDisponibles = tarjeta.premios_disponibles;
            let premioGanado = false;
            if (sellos >= programa.sellos_requeridos) {
                sellos = 0;
                premiosDisponibles += 1;
                premioGanado = true;
                await FidelizacionRepository.registrarMovimiento(connection, {
                    tenantId,
                    tarjetaId: tarjeta.id,
                    tipo: 'premio_ganado',
                    facturaId,
                    usuarioId
                });
            }
            await FidelizacionRepository.actualizarContadores(connection, tarjeta.id, {
                sellos,
                sellosHistoricos: tarjeta.sellos_historicos + 1,
                premiosDisponibles,
                premiosCanjeados: tarjeta.premios_canjeados
            });
            await connection.commit();
            return { sellado: true, tarjetaId: tarjeta.id, sellos, premiosDisponibles, premioGanado };
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    }

    static async canjear(tenantId, tarjetaId, usuarioId = null) {
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            const tarjeta = await FidelizacionRepository.obtenerTarjetaPorId(tenantId, tarjetaId, connection, true);
            if (!tarjeta) {
                throw new Error('Tarjeta no encontrada');
            }
            if (tarjeta.estado !== 'activa') {
                throw new Error('La tarjeta está anulada');
            }
            if (tarjeta.premios_disponibles < 1) {
                throw new Error('Esta tarjeta no tiene premios por canjear');
            }
            await FidelizacionRepository.registrarMovimiento(connection, {
                tenantId,
                tarjetaId,
                tipo: 'canje',
                usuarioId
            });
            await FidelizacionRepository.actualizarContadores(connection, tarjetaId, {
                sellos: tarjeta.sellos,
                sellosHistoricos: tarjeta.sellos_historicos,
                premiosDisponibles: tarjeta.premios_disponibles - 1,
                premiosCanjeados: tarjeta.premios_canjeados + 1
            });
            await connection.commit();
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
        FidelizacionWalletService.sincronizarWallet(tenantId, tarjetaId, { avisar: false }).catch(() => {});
        return FidelizacionInscripcionService.detalle(tenantId, tarjetaId);
    }
}

module.exports = FidelizacionSellosService;
