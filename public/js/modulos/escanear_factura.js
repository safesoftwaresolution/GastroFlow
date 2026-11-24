/**
 * escanear_factura.js — Escanear una factura de proveedor desde Finanzas.
 * 1) La foto (o hasta 4 fotos de una factura larga) se reduce en el navegador, se corta en trozos si es muy larga y se
 *    envía a /proveedores/facturas/escanear (devuelve un borrador).
 * 2) El dueño revisa y corrige. 3) /proveedores/facturas/escaneada crea la factura con la foto adjunta.
 * Usa GF.api (public/js/core/gf.js). Todo texto que viene de la IA se inserta con textContent, nunca como HTML.
 */
(function () {
    'use strict';

    const MAX_FOTOS = 4; // fotos que se pueden juntar para una factura larga (el servidor admite hasta 4 imágenes)
    const MAX_BYTES = 1900 * 1024; // el archivo adjunto de una factura admite hasta 2 MB; cada trozo cabe en 5 MB
    const ANCHO_ARCHIVO = 1200; // px: ancho de la copia que se guarda como respaldo
    const ALTO_ARCHIVO = 9000; // px: alto máximo de esa copia (los lienzos del navegador tienen un tope)

    const $ = id => document.getElementById(id);
    const modalEl = $('escanearFacturaModal');
    if (!modalEl) {
        return;
    }

    let fotos = []; // fotos elegidas: { file, url }
    let trozos = []; // Blob JPEG que se envían a leer (una factura larga se corta en varios)
    let archivo = null; // Blob JPEG con TODA la factura, que se guarda como respaldo
    let urlFoto = null; // vista de la factura completa para comparar al revisar
    let preparando = Promise.resolve();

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
        items.vaciar();
        items.setPrecios([]);
        liberarFotos();
        $('efArchivo').value = '';
        $('efGaleria').value = '';
        pintarMiniaturas();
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

    async function abrirBitmap(file) {
        try {
            return await createImageBitmap(file);
        } catch {
            throw new Error('No pudimos abrir esa foto. Usa una imagen JPG, PNG o WebP.');
        }
    }

    /** Dibuja una franja de la foto en un lienzo con fondo blanco (los PNG transparentes quedarían negros en JPEG). */
    function dibujar(bitmap, sy, sh, ancho, alto) {
        const lienzo = document.createElement('canvas');
        lienzo.width = Math.max(1, Math.round(ancho));
        lienzo.height = Math.max(1, Math.round(alto));
        const ctx = lienzo.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, lienzo.width, lienzo.height);
        ctx.drawImage(bitmap, 0, sy, bitmap.width, sh, 0, 0, lienzo.width, lienzo.height);
        return lienzo;
    }

    /** JPEG del lienzo; baja la calidad hasta que quepa en MAX_BYTES. Null si ni así cabe. */
    async function aJpeg(lienzo) {
        for (const calidad of [0.85, 0.75, 0.65, 0.55]) {
            const blob = await new Promise(resolve => lienzo.toBlob(resolve, 'image/jpeg', calidad));
            if (blob && blob.size <= MAX_BYTES) {
                return blob;
            }
        }
        return null;
    }

    /** Los trozos de UNA foto (uno solo si no es larga), cada uno en JPEG que cabe en el límite. */
    async function trocear(bitmap, maxTrozos) {
        const plan = CortarFactura.calcularTrozos({ ancho: bitmap.width, alto: bitmap.height, maxTrozos });
        const piezas = [];
        for (const t of plan.trozos) {
            let blob = null;
            let factor = 1;
            for (let intento = 0; intento < 4 && !blob; intento++) {
                blob = await aJpeg(dibujar(bitmap, t.sy, t.sh, plan.anchoSalida * factor, t.alto * factor));
                factor *= 0.85;
            }
            if (!blob) {
                throw new Error('La foto es demasiado pesada. Intenta con otra.');
            }
            piezas.push(blob);
        }
        return piezas;
    }

    /** Una sola imagen con TODAS las fotos una debajo de otra: es la copia que se guarda como respaldo. */
    async function construirArchivo(bitmaps) {
        const anchoMax = Math.max(...bitmaps.map(b => b.width));
        let ancho = Math.min(ANCHO_ARCHIVO, anchoMax);
        const alturas = bitmaps.map(b => (b.height * ancho) / b.width);
        const total = alturas.reduce((s, a) => s + a, 0);
        if (total > ALTO_ARCHIVO) {
            ancho *= ALTO_ARCHIVO / total;
        }
        for (let intento = 0; intento < 6; intento++) {
            const altos = bitmaps.map(b => (b.height * ancho) / b.width);
            const lienzo = document.createElement('canvas');
            lienzo.width = Math.max(1, Math.round(ancho));
            lienzo.height = Math.max(1, Math.round(altos.reduce((s, a) => s + a, 0)));
            const ctx = lienzo.getContext('2d');
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, lienzo.width, lienzo.height);
            let y = 0;
            bitmaps.forEach((b, i) => {
                ctx.drawImage(b, 0, y, lienzo.width, altos[i]);
                y += altos[i];
            });
            const blob = await aJpeg(lienzo);
            if (blob) {
                return blob;
            }
            ancho *= 0.85;
        }
        throw new Error('Las fotos son demasiado pesadas. Intenta con menos o con otra.');
    }

    function liberarFotos() {
        fotos.forEach(f => URL.revokeObjectURL(f.url));
        fotos = [];
        trozos = [];
        archivo = null;
        if (urlFoto) {
            URL.revokeObjectURL(urlFoto);
            urlFoto = null;
        }
    }

    function pintarMiniaturas() {
        const caja = $('efMiniaturas');
        caja.replaceChildren();
        caja.classList.toggle('d-none', fotos.length === 0);
        fotos.forEach((f, i) => {
            const item = document.createElement('div');
            item.className = 'ef-mini';
            const img = document.createElement('img');
            img.src = f.url;
            img.alt = `Parte ${i + 1} de la factura`;
            const quitar = document.createElement('button');
            quitar.type = 'button';
            quitar.className = 'ef-mini-quitar';
            quitar.setAttribute('aria-label', `Quitar la foto ${i + 1}`);
            quitar.textContent = '×';
            quitar.addEventListener('click', () => quitarFoto(i));
            item.append(img, quitar);
            caja.appendChild(item);
        });
        $('efArchivoTexto').textContent = fotos.length === 0 ? 'Tomar foto' : 'Agregar otra foto';
        $('efGaleriaTexto').textContent = fotos.length === 0 ? 'Elegir de la galería' : 'Agregar de la galería';
        const lleno = fotos.length >= MAX_FOTOS;
        $('efArchivo').disabled = lleno;
        $('efGaleria').disabled = lleno;
        $('efLeer').disabled = trozos.length === 0;
    }

    /** Vuelve a preparar todo lo que se enviará: depende de cuántas fotos hay (cada una admite menos trozos si son varias). */
    function prepararFotos() {
        preparando = preparando.then(async () => {
            $('efLeer').disabled = true;
            mostrarError('efError', '');
            if (urlFoto) {
                URL.revokeObjectURL(urlFoto);
                urlFoto = null;
            }
            if (fotos.length === 0) {
                trozos = [];
                archivo = null;
                pintarMiniaturas();
                return;
            }
            const bitmaps = [];
            try {
                for (const f of fotos) {
                    bitmaps.push(await abrirBitmap(f.file));
                }
                const maxTrozos = Math.max(1, Math.floor(MAX_FOTOS / bitmaps.length));
                const nuevos = [];
                for (const b of bitmaps) {
                    nuevos.push(...(await trocear(b, maxTrozos)));
                }
                trozos = nuevos;
                archivo = await construirArchivo(bitmaps);
                urlFoto = URL.createObjectURL(archivo);
            } catch (e) {
                trozos = [];
                archivo = null;
                mostrarError('efError', e.message);
            } finally {
                bitmaps.forEach(b => b.close?.());
                pintarMiniaturas();
            }
        });
        return preparando;
    }

    function agregarFotos(archivos) {
        const lugar = MAX_FOTOS - fotos.length;
        archivos.slice(0, Math.max(0, lugar)).forEach(file => fotos.push({ file, url: URL.createObjectURL(file) }));
        pintarMiniaturas();
        const lista = prepararFotos();
        if (archivos.length > lugar) {
            // Se muestra al terminar de preparar: al empezar, prepararFotos limpia los avisos anteriores.
            lista.then(() => mostrarError('efError', `Una factura admite hasta ${MAX_FOTOS} fotos: se usaron las primeras.`));
        }
    }

    function quitarFoto(indice) {
        const [quitada] = fotos.splice(indice, 1);
        URL.revokeObjectURL(quitada.url);
        pintarMiniaturas();
        prepararFotos();
    }

    ['efArchivo', 'efGaleria'].forEach(id =>
        $(id).addEventListener('change', () => {
            const elegidas = Array.from($(id).files || []);
            $(id).value = '';
            if (elegidas.length > 0) {
                agregarFotos(elegidas);
            }
        })
    );

    // ------------------------------------------------------------------ leer

    $('efLeer').addEventListener('click', async () => {
        if (trozos.length === 0) {
            return;
        }
        mostrarError('efError', '');
        mostrar('efCargando');
        botones({});
        try {
            const datos = new FormData();
            trozos.forEach((blob, i) => datos.append('imagen', blob, `factura-${i + 1}.jpg`));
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
