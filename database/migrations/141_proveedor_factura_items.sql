-- 141_proveedor_factura_items.sql
-- Detalle de cada factura de proveedor: que se compro, en que cantidad y a que precio. Es solo historial de compras
-- (para comparar precios entre facturas): NO se enlaza con insumos ni con productos y no mueve el inventario.
-- descripcion_clave es la descripcion sin tildes, mayusculas ni signos: con ella se reconoce el mismo item entre facturas.
-- Las facturas que ya existian quedan sin items y no se toca ningun dato existente.

CREATE TABLE IF NOT EXISTS proveedor_factura_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    tenant_id INT NOT NULL,
    factura_id INT NOT NULL,
    proveedor_id INT NOT NULL,
    linea SMALLINT NOT NULL DEFAULT 1,
    descripcion VARCHAR(200) NOT NULL,
    descripcion_clave VARCHAR(200) NOT NULL,
    cantidad DECIMAL(14, 3) NOT NULL,
    unidad VARCHAR(20) NULL,
    valor_unitario DECIMAL(15, 2) NOT NULL,
    valor_total DECIMAL(15, 2) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    KEY idx_pfi_factura (factura_id),
    KEY idx_pfi_historial (tenant_id, proveedor_id, descripcion_clave),
    CONSTRAINT fk_pfi_factura FOREIGN KEY (factura_id) REFERENCES proveedor_facturas(id) ON DELETE CASCADE
);
