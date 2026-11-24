/**
 * items-factura.js — Tabla editable con el detalle de una factura de proveedor (qué se compró, cantidad, unidad,
 * valor unitario y total). La usan el escaneo de facturas y la carga manual. Solo es historial de compras: no toca el
 * inventario. Muestra el último precio pagado por ese proveedor y cuánto cambió.
 *
 *   const items = ItemsFactura.crear(contenedor, { totalFactura: () => 119000 });
 *   items.setItems([{ descripcion: 'Arroz', cantidad: 10, unidad: 'kg', valor_unitario: 3300 }]);
 *   items.setPrecios(resumenDelProveedor);   // lo que devuelve GET /proveedores/:id/items
 *   items.getItems();                         // para enviarlo al servidor (que lo valida de nuevo)
 *
 * Todo texto que viene de la IA o de la base se inserta con textContent, nunca como HTML.
 */
(function () {
    'use strict';

    const UNIDADES = ['kg', 'g', 'lb', 'l', 'ml', 'und', 'caja', 'bulto', 'paquete', 'bolsa', 'docena'];
    let contador = 0;

    /** Misma regla que el servidor (utils/lecturaImagen.claveNombre): así se reconoce el mismo ítem. */
    const clave = texto =>
        String(texto ?? '')
            .normalize('NFD')
            .replace(/[̀-ͯ]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '');
    const pesos = n => (n === '' || n == null || Number.isNaN(Number(n)) ? '' : Math.round(Number(n)).toLocaleString('es-CO'));
    const soloDigitos = v => String(v ?? '').replace(/\D/g, '');
    const aNumero = v => Number(soloDigitos(v)) || 0;
    const cantidadNum = v => {
        const n = Number(String(v ?? '').trim().replace(',', '.'));
        return Number.isFinite(n) && n > 0 ? n : 0;
    };
    const fechaCorta = f => (f ? String(f).split('-').reverse().join('/') : '');

    function el(tag, clase, texto) {
        const e = document.createElement(tag);
        if (clase) {
            e.className = clase;
        }
        if (texto !== undefined) {
            e.textContent = texto;
        }
        return e;
    }

    function campo(clase, placeholder, extra = {}) {
        const i = el('input', `form-control form-control-sm ${clase}`);
        i.type = 'text';
        i.placeholder = placeholder;
        i.autocomplete = 'off';
        Object.entries(extra).forEach(([k, v]) => i.setAttribute(k, v));
        return i;
    }

    function crear(contenedor, opciones = {}) {
        const id = ++contador;
        let precios = new Map(); // clave|unidad -> resumen
        let nombres = [];

        const raiz = el('div', 'itf');
        const cab = el('div', 'itf-cab');
        const titulo = el('div', 'itf-titulo');
        titulo.append(el('strong', '', 'Detalle de lo comprado'), el('span', 'text-muted small ms-1', '(opcional)'));
        const btnAgregar = el('button', 'btn btn-outline-secondary btn-sm');
        btnAgregar.type = 'button';
        btnAgregar.append(el('i', 'bi bi-plus-lg me-1'), document.createTextNode('Agregar ítem'));
        cab.append(titulo, btnAgregar);

        const ayuda = el(
            'div',
            'form-text mb-2',
            'Anota cada producto con su cantidad y precio para ver después cuánto te costó y comparar con tus próximas compras.'
        );
        const filas = el('div', 'itf-filas');
        const pie = el('div', 'itf-pie');
        const suma = el('span', 'itf-suma');
        const aviso = el('span', 'itf-aviso');
        pie.append(suma, aviso);

        const listaNombres = el('datalist');
        listaNombres.id = `itfNombres${id}`;
        const listaUnidades = el('datalist');
        listaUnidades.id = `itfUnidades${id}`;
        UNIDADES.forEach(u => {
            const o = el('option');
            o.value = u;
            listaUnidades.appendChild(o);
        });
        raiz.append(cab, ayuda, filas, pie, listaNombres, listaUnidades);
        contenedor.replaceChildren(raiz);

        // ------------------------------------------------------------------ filas

        function agregarFila(datos = {}) {
            const fila = el('div', 'itf-fila');
            const desc = campo('itf-desc', 'Qué compraste (ej: Pescado tilapia)', { maxlength: 200, list: listaNombres.id });
            const cant = campo('itf-cant', 'Cantidad', { inputmode: 'decimal', 'aria-label': 'Cantidad' });
            const uni = campo('itf-uni', 'Unidad', { maxlength: 20, list: listaUnidades.id, 'aria-label': 'Unidad' });
            const unit = campo('itf-unit', 'Valor unitario', { inputmode: 'numeric', 'aria-label': 'Valor unitario' });
            const tot = campo('itf-tot', 'Valor total', { inputmode: 'numeric', 'aria-label': 'Valor total' });
            desc.setAttribute('aria-label', 'Qué se compró');
            const borrar = el('button', 'btn btn-outline-danger btn-sm itf-borrar');
            borrar.type = 'button';
            borrar.title = 'Quitar ítem';
            borrar.setAttribute('aria-label', 'Quitar ítem');
            borrar.appendChild(el('i', 'bi bi-x-lg'));
            const pista = el('div', 'itf-pista');

            desc.value = datos.descripcion || '';
            cant.value = datos.cantidad != null ? String(datos.cantidad).replace('.', ',') : '';
            uni.value = datos.unidad || '';
            unit.value = datos.valor_unitario != null ? pesos(datos.valor_unitario) : '';
            tot.value = datos.valor_total != null ? pesos(datos.valor_total) : '';
            fila.dataset.totalManual = '';

            const recalcular = () => {
                if (!fila.dataset.totalManual) {
                    const c = cantidadNum(cant.value);
                    const u = aNumero(unit.value);
                    tot.value = c && u ? pesos(c * u) : '';
                }
                actualizarPista(fila);
                actualizarPie();
                opciones.onCambio?.();
            };
            cant.addEventListener('input', () => {
                cant.value = cant.value.replace(/[^\d.,]/g, '');
                recalcular();
            });
            unit.addEventListener('input', () => {
                unit.value = pesos(soloDigitos(unit.value));
                fila.dataset.totalManual = '';
                recalcular();
            });
            tot.addEventListener('input', () => {
                tot.value = pesos(soloDigitos(tot.value));
                fila.dataset.totalManual = '1';
                const c = cantidadNum(cant.value);
                if (!soloDigitos(unit.value) && c && aNumero(tot.value)) {
                    unit.value = pesos(aNumero(tot.value) / c);
                }
                recalcular();
            });
            desc.addEventListener('input', recalcular);
            uni.addEventListener('input', recalcular);
            borrar.addEventListener('click', () => {
                fila.remove();
                actualizarPie();
                opciones.onCambio?.();
            });

            // Cada campo lleva su etiqueta pequeña: con la fila llena el placeholder ya no se ve.
            const celda = (input, etiqueta) => {
                const c = el('label', 'itf-celda');
                c.append(el('span', 'itf-et', etiqueta), input);
                return c;
            };
            fila.append(
                desc,
                celda(cant, 'Cantidad'),
                celda(uni, 'Unidad'),
                celda(unit, 'Valor unitario'),
                celda(tot, 'Valor total'),
                borrar,
                pista
            );
            filas.appendChild(fila);
            actualizarPista(fila);
            return fila;
        }

        /** Última compra de ese ítem al proveedor y cómo se compara con el valor que se está escribiendo. */
        function actualizarPista(fila) {
            const pista = fila.querySelector('.itf-pista');
            pista.replaceChildren();
            const k = clave(fila.querySelector('.itf-desc').value);
            if (!k || precios.size === 0) {
                return;
            }
            const u = fila.querySelector('.itf-uni').value.trim().toLowerCase();
            const previo = precios.get(`${k}|${u}`);
            if (!previo) {
                const otraUnidad = [...precios.values()].find(p => p.clave === k);
                if (otraUnidad) {
                    pista.append(
                        el(
                            'span',
                            'text-muted',
                            `Antes lo compraste en ${otraUnidad.unidad || 'otra unidad'}: no se compara con esta unidad.`
                        )
                    );
                }
                return;
            }
            const unidadTxt = previo.unidad ? `/${previo.unidad}` : '';
            pista.append(
                el(
                    'span',
                    'text-muted',
                    `Última compra: $ ${pesos(previo.ultimo_valor_unitario)}${unidadTxt} el ${fechaCorta(previo.ultima_fecha)} · ` +
                        `promedio $ ${pesos(previo.promedio)}`
                )
            );
            const nuevo = aNumero(fila.querySelector('.itf-unit').value);
            if (nuevo > 0 && previo.ultimo_valor_unitario > 0) {
                const pct = ((nuevo - previo.ultimo_valor_unitario) / previo.ultimo_valor_unitario) * 100;
                if (Math.abs(pct) >= 0.1) {
                    const sube = pct > 0;
                    const txt = `${sube ? '▲ +' : '▼ '}${pct.toFixed(1).replace('.', ',')} %`;
                    pista.append(el('span', `itf-var ${sube ? 'itf-sube' : 'itf-baja'}`, txt));
                }
            }
        }

        function actualizarPie() {
            const total = [...filas.querySelectorAll('.itf-tot')].reduce((s, i) => s + aNumero(i.value), 0);
            const hay = filas.children.length > 0;
            pie.classList.toggle('d-none', !hay);
            suma.textContent = `Suma de los ítems: $ ${pesos(total)}`;
            aviso.textContent = '';
            const totalFactura = opciones.totalFactura ? Number(opciones.totalFactura()) || 0 : 0;
            if (total > 0 && totalFactura > 0 && Math.abs(total - totalFactura) > Math.max(1000, totalFactura * 0.02)) {
                aviso.textContent = `No cuadra con el total de la factura ($ ${pesos(totalFactura)}): revisa las líneas.`;
            }
        }

        function refrescarSugerencias() {
            listaNombres.replaceChildren();
            nombres.forEach(n => {
                const o = el('option');
                o.value = n;
                listaNombres.appendChild(o);
            });
            filas.querySelectorAll('.itf-fila').forEach(actualizarPista);
        }

        // ------------------------------------------------------------------ API

        btnAgregar.addEventListener('click', () => {
            const f = agregarFila();
            actualizarPie();
            f.querySelector('.itf-desc').focus();
        });
        // Dentro de un <form>, Enter no debe enviarlo: pasa al siguiente campo.
        raiz.addEventListener('keydown', e => {
            if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
                e.preventDefault();
                const campos = [...raiz.querySelectorAll('input.form-control')];
                campos[campos.indexOf(e.target) + 1]?.focus();
            }
        });

        actualizarPie();

        return {
            setItems(lista) {
                filas.replaceChildren();
                (lista || []).forEach(it => agregarFila(it));
                actualizarPie();
            },
            getItems() {
                return [...filas.querySelectorAll('.itf-fila')]
                    .map(f => ({
                        descripcion: f.querySelector('.itf-desc').value.trim(),
                        cantidad: f.querySelector('.itf-cant').value.trim().replace(',', '.'),
                        unidad: f.querySelector('.itf-uni').value.trim(),
                        valor_unitario: soloDigitos(f.querySelector('.itf-unit').value),
                        valor_total: soloDigitos(f.querySelector('.itf-tot').value)
                    }))
                    .filter(it => it.descripcion || it.cantidad || it.valor_unitario || it.valor_total);
            },
            setPrecios(resumen) {
                precios = new Map((resumen || []).map(r => [`${r.clave}|${r.unidad || ''}`, r]));
                nombres = [...new Set((resumen || []).map(r => r.descripcion))];
                refrescarSugerencias();
            },
            vaciar() {
                filas.replaceChildren();
                actualizarPie();
            },
            refrescar: actualizarPie
        };
    }

    window.ItemsFactura = { crear, clave };
})();
