-- 139_proveedor_facturas_r2.sql
-- Las facturas de proveedor pasan a guardarse en un bucket PRIVADO de Cloudflare R2 en lugar de dentro de la base.
-- archivo_key guarda solo la ruta del archivo en R2 (por ejemplo facturas/1-principal/2026/11/uuid.jpg), nunca un enlace.
-- archivo_contenido queda opcional: las facturas viejas conservan su copia en la base hasta que se migren con
-- scripts/migrar-facturas-a-r2.js, y si R2 no está configurado (versión de escritorio sin internet) se sigue usando.
-- No se borra ni se cambia ningún dato existente.

ALTER TABLE proveedor_facturas
    ADD COLUMN archivo_key VARCHAR(400) NULL AFTER archivo_contenido;

ALTER TABLE proveedor_facturas
    MODIFY COLUMN archivo_contenido LONGBLOB NULL;
