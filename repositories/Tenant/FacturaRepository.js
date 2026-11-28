/**
 * FacturaRepository — Fachada de acceso a datos de facturas que unifica:
 *  - FacturaEmisionRepository: creación transaccional, numeración, abonos POS, bonos y servicios externos
 *  - FacturaConsultaEdicionRepository: consultas detalladas, edición de pago/cliente y operaciones de superadmin
 */
const FacturaEmisionRepository = require('./Factura/FacturaEmisionRepository');
const FacturaConsultaEdicionRepository = require('./Factura/FacturaConsultaEdicionRepository');

class FacturaRepository {}

Object.assign(
    FacturaRepository,
    {
        acomodarNumeracionSiFalta: FacturaEmisionRepository.acomodarNumeracionSiFalta,
        createWithDetails: FacturaEmisionRepository.createWithDetails,
        _calcularServiciosExternos: FacturaEmisionRepository._calcularServiciosExternos
    },
    {
        findByIdWithClient: FacturaConsultaEdicionRepository.findByIdWithClient,
        getDetailsByFacturaId: FacturaConsultaEdicionRepository.getDetailsByFacturaId,
        getDetailsForAPI: FacturaConsultaEdicionRepository.getDetailsForAPI,
        deleteById: FacturaConsultaEdicionRepository.deleteById,
        getEditableById: FacturaConsultaEdicionRepository.getEditableById,
        updateAdmin: FacturaConsultaEdicionRepository.updateAdmin,
        findParaEditar: FacturaConsultaEdicionRepository.findParaEditar,
        updatePago: FacturaConsultaEdicionRepository.updatePago,
        updateCliente: FacturaConsultaEdicionRepository.updateCliente
    }
);

module.exports = FacturaRepository;
