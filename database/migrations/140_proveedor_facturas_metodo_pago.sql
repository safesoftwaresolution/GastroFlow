-- 140_proveedor_facturas_metodo_pago.sql
-- Con qué se pagó una factura de proveedor (efectivo, transferencia, tarjeta u otro). Es opcional: las facturas
-- que ya estaban pagadas antes de este cambio quedan sin método (NULL) y no se toca ningún dato existente.

ALTER TABLE proveedor_facturas
    ADD COLUMN metodo_pago VARCHAR(20) NULL AFTER fecha_pago;
