/**
 * escanear_factura.js — Escanear una factura de proveedor desde Finanzas.
 * 1) La foto se reduce en el navegador y se envía a /proveedores/facturas/escanear (devuelve un borrador).
 * 2) El dueño revisa y corrige. 3) /proveedores/facturas/escaneada crea la factura con la foto adjunta.
 * Usa GF.api (public/js/core/gf.js). Todo texto que viene de la IA se inserta con textContent, nunca como HTML.
 */
(function () {
    'use strict';

    const MAX_LADO = 2000; // px: una factura tiene letra pequeña, necesita más resolución que una carta
    const MAX_BYTES = 1900 * 1024; // el archivo adjunto de una factura admite hasta 2 MB

    const $ = id => document.getElementById(id);
    const modalEl = $('escanearFacturaModal');
    if (!modalEl) {
        return;
    }

    let archivo = null; // Blob JPEG listo para enviar
    let urlFoto = null;

    const mostrar = id => {
        ['efPaso1', 'efCargando', 'efPaso2', 'efPaso3'].forEach(p => $(p).classList.toggle('d-none', p !== id));
    };
    const botones = estado => {
        $('efLeer').classList.toggle('d-none', !estado.leer);
        $('efGuardar').classList.toggle('d-none', !estado.guardar);
        $('efOtra').classList.toggle('d-none', !estado.otra);
        $('efListo').classList.toggle('d-none', !estado.listo);
        $('efCerrar').classList.toggle('d-none', !!estado.listo);
    };
    const mostrarError = (id, mensaje) => {
        const caja = $(id);
        caja.textContent = mensaje || '';
        caja.classList.toggle('d-none', !mensaje);
    };
    const pesos = n => (n === '' || n == null ? '' : Number(n).toLocaleString('es-CO'));
    const soloDigitos = v => String(v).replace(/\D/g, '');
    const opcion = (valor, texto) => {
        const o = document.createElement('option');
        o.value = valor;
        o.textContent = texto;
        return o;
    };

    const items = ItemsFactura.crear($('efItems'), { totalFactura: () => Number(soloDigitos($('efTotal').value)) || 0 });

    /** Lo que ya se le ha comprado al proveedor elegido: sirve para mostrar el último precio de cada ítem. */
    async function cargarPrecios() {
        const id = $('efProveedor').value;
        if (!id || id === '__nuevo') {
            items.setPrecios([]);
            return;
        }
        items.setPrecios(await GF.api.getOr(`/proveedores/${id}/items`, []));
    }

    function reiniciar() {
        archivo = null;
        items.vaciar();
        items.setPrecios([]);
        if (urlFoto) {
            URL.revokeObjectURL(urlFoto);
            urlFoto = null;
        }
        $('efArchivo').value = '';
        $('efPrevia').classList.add('d-none');
        $('efArchivoTexto').textContent = 'Elegir o tomar una foto';
        mostrarError('efError', '');
        mostrarError('efErrorGuardar', '');
        $('efDuplicado').classList.add('d-none');
        $('efForzar').checked = false;
        $('efPagada').checked = false;
        $('efMetodoPago').value = 'efectivo';
        $('efMetodoPagoGrupo').classList.add('d-none');
        mostrar('efPaso1');
        botones({ leer: true });
        $('efLeer').disabled = true;
    }

    // ------------------------------------------------------------------ foto

    /** Reduce la foto a MAX_LADO y la convierte a JPEG; baja calidad o tamaño hasta que quepa en el adjunto de 2 MB. */
    async function reducir(file) {
        let bitmap;
        try {
            bitmap = await createImageBitmap(file);
        } catch {
            throw new Error('No pudimos abrir esa foto. Usa una imagen JPG, PNG o WebP.');
        }
        let escala = Math.min(1, MAX_LADO / Math.max(bitmap.width, bitmap.height));
        let blob = null;
        for (const calidad of [0.85, 0.75, 0.65, 0.55]) {
            const lienzo = document.createElement('canvas');
            lienzo.width = Math.round(bitmap.width * escala);
            lienzo.height = Math.round(bitmap.height * escala);
            const ctx = lienzo.getContext('2d');
            ctx.fillStyle = '#fff'; // los PNG con fondo transparente quedarían negros en JPEG
            ctx.fillRect(0, 0, lienzo.width, lienzo.height);
            ctx.drawImage(bitmap, 0, 0, lienzo.width, lienzo.height);
            blob = await new Promise(resolve => lienzo.toBlob(resolve, 'image/jpeg', calidad));
            if (blob && blob.size <= MAX_BYTES) {
                break;
            }
            escala *= 0.85;
        }
        bitmap.close?.();
        if (!blob || blob.size > MAX_BYTES) {
            throw new Error('La foto es demasiado pesada. Intenta con otra.');
        }
        return blob;
    }

    $('efArchivo').addEventListener('change', async () => {
        const file = $('efArchivo').files[0];
        mostrarError('efError', '');
        if (!file) {
            return;
        }
        $('efLeer').disabled = true;
        try {
            archivo = await reducir(file);
            if (urlFoto) {
                URL.revokeObjectURL(urlFoto);
            }
            urlFoto = URL.createObjectURL(archivo);
            $('efPrevia').src = urlFoto;
            $('efPrevia').classList.remove('d-none');
            $('efArchivoTexto').textContent = 'Cambiar foto';
            $('efLeer').disabled = false;
        } catch (e) {
            archivo = null;
            mostrarError('efError', e.message);
        }
    });

    // ------------------------------------------------------------------ leer

    $('efLeer').addEventListener('click', async () => {
        if (!archivo) {
            return;
        }
        mostrarError('efError', '');
        mostrar('efCargando');
        botones({});
        try {
            const datos = new FormData();
            datos.append('imagen', archivo, 'factura.jpg');
            const r = await GF.api('/proveedores/facturas/escanear', { method: 'POST', body: datos }, 'No se pudo leer la factura');
            pintarBorrador(r);
        } catch (e) {
            mostrar('efPaso1');
            botones({ leer: true });
            mostrarError('efError', e.message);
        }
    });

    // ------------------------------------------------------------------ revisión

    const CAMPO_INPUT = {
        total: 'efTotal',
        fecha_emision: 'efEmision',
        fecha_vencimiento: 'efVence',
        numero_factura: 'efNumero',
        proveedor: 'efProveedor'
    };

    function pintarBorrador(r) {
        const d = r.datos;
        $('efFoto').src = urlFoto;
        $('efFotoEnlace').href = urlFoto;

        // Proveedor: el que se reconoció, o «nuevo» ya rellenado con lo que se leyó.
        const sel = $('efProveedor');
        sel.replaceChildren(opcion('', 'Elige un proveedor…'));
        r.proveedores.forEach(p => sel.appendChild(opcion(String(p.id), p.nit ? `${p.nombre} (NIT ${p.nit})` : p.nombre)));
        sel.appendChild(opcion('__nuevo', '➕ Crear proveedor nuevo'));
        $('efProvNombre').value = d.proveedor_nombre || '';
        $('efProvNit').value = d.proveedor_nit || '';
        if (r.proveedor_sugerido) {
            sel.value = String(r.proveedor_sugerido.id);
            $('efProveedorAyuda').textContent = `Coincide con «${r.proveedor_sugerido.nombre}» de tus proveedores.`;
        } else if (d.proveedor_nombre || d.proveedor_nit) {
            sel.value = '__nuevo';
            $('efProveedorAyuda').textContent = 'No lo encontramos entre tus proveedores: se creará uno nuevo con estos datos.';
        } else {
            sel.value = '';
            $('efProveedorAyuda').textContent = '';
        }
        alternarProveedorNuevo();

        $('efNumero').value = d.numero_factura || '';
        $('efTotal').value = d.total != null ? pesos(d.total) : '';
        $('efEmision').value = d.fecha_emision || '';
        $('efVence').value = d.fecha_vencimiento || '';
        items.setItems(d.items || []);
        cargarPrecios();

        // Alertas: se marcan los campos dudosos y se listan los motivos.
        Object.values(CAMPO_INPUT).forEach(id => $(id).classList.remove('ef-dudoso'));
        const lista = $('efAlertas');
        lista.replaceChildren();
        d.alertas.forEach(a => {
            const input = $(CAMPO_INPUT[a.campo] || '');
            if (input) {
                input.classList.add('ef-dudoso');
            }
            const li = document.createElement('li');
            const icono = document.createElement('i');
            icono.className = 'bi bi-exclamation-circle';
            icono.setAttribute('aria-hidden', 'true');
            li.append(icono, document.createTextNode(a.mensaje));
            lista.appendChild(li);
        });

        mostrarDuplicado(r.duplicado);
        mostrarError('efErrorGuardar', '');
        mostrar('efPaso2');
        botones({ guardar: true, otra: true });
    }

    function alternarProveedorNuevo() {
        $('efNuevoProveedor').classList.toggle('d-none', $('efProveedor').value !== '__nuevo');
    }

    function mostrarDuplicado(dup) {
        const caja = $('efDuplicado');
        $('efForzar').checked = false;
        if (!dup) {
            caja.classList.add('d-none');
            return;
        }
        const detalle = [dup.numero_factura ? `N° ${dup.numero_factura}` : 'sin número'];
        if (dup.fecha_emision) {
            detalle.push(`emitida el ${dup.fecha_emision.split('-').reverse().join('/')}`);
        }
        detalle.push(`por $ ${pesos(dup.monto_total)}`, dup.estado === 'pagada' ? 'pagada' : 'pendiente');
        $('efDuplicadoTexto').textContent = `Ya hay una factura de este proveedor (${detalle.join(', ')}).`;
        caja.classList.remove('d-none');
    }

    $('efPagada').addEventListener('change', () => {
        $('efMetodoPagoGrupo').classList.toggle('d-none', !$('efPagada').checked);
    });

    $('efProveedor').addEventListener('change', () => {
        alternarProveedorNuevo();
        $('efDuplicado').classList.add('d-none');
        cargarPrecios();
    });
    ['efNumero', 'efTotal', 'efEmision'].forEach(id =>
        $(id).addEventListener('input', () => {
            $(id).classList.remove('ef-dudoso');
            $('efDuplicado').classList.add('d-none');
        })
    );
    $('efTotal').addEventListener('input', () => {
        $('efTotal').value = pesos(soloDigitos($('efTotal').value));
        items.refrescar();
    });

    // ------------------------------------------------------------------ guardar

    $('efGuardar').addEventListener('click', async () => {
        mostrarError('efErrorGuardar', '');
        const proveedor = $('efProveedor').value;
        const total = soloDigitos($('efTotal').value);
        if (!proveedor) {
            return mostrarError('efErrorGuardar', 'Elige el proveedor.');
        }
        if (proveedor === '__nuevo' && $('efProvNombre').value.trim().length < 2) {
            return mostrarError('efErrorGuardar', 'Escribe el nombre del proveedor nuevo.');
        }
        if (!total || Number(total) < 1) {
            return mostrarError('efErrorGuardar', 'Escribe el total de la factura.');
        }
        if (!$('efEmision').value) {
            return mostrarError('efErrorGuardar', 'Elige la fecha de emisión.');
        }

        const datos = new FormData();
        datos.append('archivo', archivo, 'factura.jpg');
        if (proveedor === '__nuevo') {
            datos.append('proveedor_nuevo_nombre', $('efProvNombre').value.trim());
            datos.append('proveedor_nuevo_nit', $('efProvNit').value.trim());
        } else {
            datos.append('proveedor_id', proveedor);
        }
        datos.append('numero_factura', $('efNumero').value.trim());
        datos.append('fecha_emision', $('efEmision').value);
        datos.append('fecha_vencimiento', $('efVence').value);
        datos.append('monto_total', total);
        datos.append('ya_pagada', $('efPagada').checked ? '1' : '');
        if ($('efPagada').checked) {
            datos.append('metodo_pago', $('efMetodoPago').value);
        }
        datos.append('forzar_duplicado', $('efForzar').checked ? '1' : '');
        const detalle = items.getItems();
        if (detalle.length > 0) {
            datos.append('items', JSON.stringify(detalle));
        }

        const btn = $('efGuardar');
        GF.cargando(btn, true);
        try {
            const r = await GF.api('/proveedores/facturas/escaneada', { method: 'POST', body: datos }, 'No se pudo guardar la factura');
            $('efListoTitulo').textContent = 'Factura guardada';
            $('efListoTexto').textContent =
                (r.estado === 'pagada'
                    ? 'Quedó registrada como pagada.'
                    : 'Quedó pendiente de pago: la verás en «Cuentas por pagar».') +
                (r.proveedor_creado ? ' Se creó el proveedor nuevo.' : '');
            mostrar('efPaso3');
            botones({ listo: true });
        } catch (e) {
            if (e.status === 409 && e.data?.duplicada) {
                mostrarDuplicado(e.data.duplicada);
                mostrarError('efErrorGuardar', 'Revisa el aviso de arriba. Si es otra factura, marca «guardar de todos modos».');
            } else {
                mostrarError('efErrorGuardar', e.message);
            }
        } finally {
            GF.cargando(btn, false);
        }
    });

    $('efListo').addEventListener('click', () => window.location.reload());
    $('efOtra').addEventListener('click', reiniciar);
    modalEl.addEventListener('hidden.bs.modal', () => {
        // Si ya se guardó, el dashboard de la página está desactualizado.
        if (!$('efPaso3').classList.contains('d-none')) {
            window.location.reload();
            return;
        }
        reiniciar();
    });

    reiniciar();
})();
