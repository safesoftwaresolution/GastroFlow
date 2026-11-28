/* global bootstrap */
$(function () {
  const mod = globalThis.MesasModule;

  // El input nativo de SweetAlert2 (.swal2-input) propaga keydown/keyup hasta el
  // documento, y cuando el offcanvas de Bootstrap está activo detrás su focus trap
  // reclama el foco y no deja escribir. Detener la propagación aísla el input.
  function evitarPropagacionEnInputSwal() {
    setTimeout(() => {
      const inputEl = document.querySelector('.swal2-input');
      if (inputEl) {
        inputEl.focus();
        inputEl.addEventListener('keydown', e => e.stopPropagation());
        inputEl.addEventListener('keyup', e => e.stopPropagation());
        inputEl.addEventListener('keypress', e => e.stopPropagation());
      }
    }, 100);
  }
  mod.evitarPropagacionEnInputSwal = evitarPropagacionEnInputSwal;

  // --- Pago de ítem individual (click en .btnPagarItem) ----------------------

  async function elegirCantidadAPagar(cantidadMax) {
    if (cantidadMax <= 1) return 1;
    const { value: cant } = await Swal.fire({
      title: '¿Cuántas unidades desea pagar?',
      text: `Total disponible: ${cantidadMax}`,
      input: 'number',
      inputValue: cantidadMax,
      didOpen: evitarPropagacionEnInputSwal,
      inputAttributes: { min: 1, max: cantidadMax, step: 1 },
      showCancelButton: true,
      confirmButtonText: 'Siguiente',
      cancelButtonText: 'Cancelar',
      inputValidator: value => {
        if (!value || value < 1 || value > cantidadMax) {
          return 'Cantidad inválida';
        }
      }
    });
    return cant ? Number(cant) : null;
  }

  async function elegirFormaPagoIndividual(subtotalPagar, cantidadPagar) {
    const { value: forma } = await Swal.fire({
      title: 'Pagar item',
      html: `<p class="mb-2">Monto a pagar: <strong>${mod.formatear(subtotalPagar)}</strong> (${cantidadPagar} und)</p>`,
      input: 'select',
      inputOptions: { efectivo: 'Efectivo', transferencia: 'Transferencia' },
      inputPlaceholder: 'Seleccione forma de pago',
      showCancelButton: true,
      confirmButtonText: 'Pagar',
      cancelButtonText: 'Cancelar',
      inputValidator: value => {
        if (!value) return 'Seleccione una forma de pago';
      }
    });
    return forma || null;
  }

  async function pagarItem(itemId, formaPago, cantidad) {
    try {
      await GF.api.post(
        `/api/mesas/items/${itemId}/pagar`,
        { forma_pago: formaPago, cantidad: cantidad },
        'Error al registrar pago'
      );
      await mod.cargarPedido(mod.pedidoActual.id);
      Swal.fire({ ...GF.marca.swalIcono('exito'), title: 'Item pagado', timer: 1200, showConfirmButton: false });
    } catch (err) {
      Swal.fire({ icon: 'error', title: err.message });
    }
  }

  $(document).on('click', '.btnPagarItem', async function () {
    const itemId = $(this).data('item-id');
    const item = mod.items.find(i => Number(i.id) === Number(itemId));
    if (!item) return;

    const cantidadMax = Number(item.cantidad || 1);
    const cantidadPagar = await elegirCantidadAPagar(cantidadMax);
    if (!cantidadPagar) return;

    const precioUnit = Number((item.precio_unitario == null ? item.precio : item.precio_unitario) || 0);
    const subtotalPagar = mod.subtotalConDescuento(cantidadPagar, precioUnit, item.id);

    const formaPago = await elegirFormaPagoIndividual(subtotalPagar, cantidadPagar);
    if (!formaPago) return;

    await pagarItem(itemId, formaPago, cantidadPagar);
  });

  // --- Facturar por Producto (selección masiva) ------------------------------

  function configurarTablaFacturarPorProducto(popup) {
    const table = $(popup).find('#tabla-pago-masivo');
    const checkTodos = $(popup).find('#check-todos-items');
    const totalValDisplay = $(popup).find('#total-seleccionado-val');

    const actualizarTotal = () => {
      let sum = 0;
      let allChecked = true;
      let countChecks = 0;
      table.find('.item-row').each(function () {
        const row = $(this);
        const isChecked = row.find('.check-item').is(':checked');
        const itemId = row.data('id');
        const precio = Number(row.data('precio'));
        const cant = Number(row.find('.input-cantidad-item').val()) || 1;
        const sub = mod.subtotalConDescuento(cant, precio, itemId);

        row.find('.item-subtotal-display').text(mod.formatear(sub));

        if (isChecked) {
          sum += sub;
          row.addClass('table-primary');
        } else {
          allChecked = false;
          row.removeClass('table-primary');
        }
        countChecks++;
      });
      totalValDisplay.text(mod.formatear(sum));
      checkTodos.prop('checked', countChecks > 0 && allChecked);
    };

    table.on('change', '.check-item', actualizarTotal);

    table.on('input change', '.input-cantidad-item', function () {
      const max = Number($(this).attr('max'));
      const min = Number($(this).attr('min'));
      let val = Number($(this).val());
      if (val > max) $(this).val(max);
      if (val < min && $(this).val() !== '') $(this).val(min);

      const row = $(this).closest('.item-row');
      row.find('.check-item').prop('checked', true);
      actualizarTotal();
    });

    checkTodos.on('change', function () {
      const checked = $(this).is(':checked');
      table.find('.check-item').each(function () {
        $(this).prop('checked', checked).trigger('change');
      });
    });

    table.find('.item-row').on('click', function (e) {
      if ($(e.target).is('input') || $(e.target).closest('input').length > 0) return;
      const chk = $(this).find('.check-item');
      chk.prop('checked', !chk.is(':checked')).trigger('change');
    });
  }

  function preConfirmFacturarPorProducto() {
    const popup = Swal.getPopup();
    const table = $(popup).find('#tabla-pago-masivo');
    const seleccion = [];
    let sumTotal = 0;

    table.find('.item-row').each(function () {
      const row = $(this);
      const isChecked = row.find('.check-item').is(':checked');
      if (isChecked) {
        const itemId = row.data('id');
        const precio = Number(row.data('precio'));
        const cant = Number(row.find('.input-cantidad-item').val()) || 1;
        const sub = mod.subtotalConDescuento(cant, precio, itemId);

        seleccion.push({ itemId, cantidad: cant });
        sumTotal += sub;
      }
    });

    if (seleccion.length === 0) {
      Swal.showValidationMessage('Debe seleccionar al menos un ítem para pagar');
      return false;
    }
    return { items: seleccion, totalAPagar: sumTotal };
  }

  function construirFilasFacturarPorProducto() {
    let rowsHtml = '';
    let hasPendingItems = false;
    mod.items.forEach(it => {
      if (!it.pagado) {
        hasPendingItems = true;
        const cantidad = Number(it.cantidad || 0);
        const precio = Number((it.precio_unitario != null ? it.precio_unitario : it.precio) || 0);
        const subtotal = mod.subtotalConDescuento(cantidad, precio, it.id);
        const nombre = it.producto_nombre || it.nombre || 'Producto sin nombre';

        rowsHtml += `
          <tr class="item-row" data-id="${it.id}" data-precio="${precio}" style="cursor: pointer; transition: background-color 0.2s;">
            <td style="padding: 10px 8px; width: 35px; min-width: 35px;">
              <input type="checkbox" class="form-check-input check-item" data-id="${it.id}" style="transform: scale(1.1);">
            </td>
            <td style="text-align: left; padding: 10px 8px; min-width: 140px;">
              <div class="fw-bold text-dark text-truncate" style="max-width: 160px;" title="${GF.escapeHtml(nombre)}">${GF.escapeHtml(nombre)}</div>
              <small class="text-muted fs-7" style="white-space: nowrap;">${mod.formatear(precio)} c/u</small>
            </td>
            <td class="text-center" style="padding: 10px 8px; width: 85px; min-width: 85px; white-space: nowrap;">
              ${
                cantidad > 1
                  ? `<input type="number" class="form-control form-control-sm input-cantidad-item text-center mx-auto px-1"
                     value="${cantidad}" min="1" max="${cantidad}" style="width: 70px; height: 32px; font-weight: 600;">`
                  : `<span class="badge bg-light text-secondary border border-secondary-subtle px-2 py-1" style="font-weight: 500;">1</span>
                   <input type="hidden" class="input-cantidad-item" value="1">`
              }
            </td>
            <td class="text-end fw-bold item-subtotal-display text-success" data-original-subtotal="${subtotal}" style="padding: 10px 8px; min-width: 100px; white-space: nowrap;">
              ${mod.formatear(subtotal)}
            </td>
          </tr>
        `;
      }
    });
    return { rowsHtml, hasPendingItems };
  }

  async function elegirProductosAFacturar() {
    const { rowsHtml, hasPendingItems } = construirFilasFacturarPorProducto();

    if (!hasPendingItems) {
      Swal.fire({ icon: 'warning', title: 'No hay ítems pendientes por pagar' });
      return null;
    }

    const tableHtml = `
      <div class="container-fluid p-0" style="font-family: inherit;">
        <p class="text-muted small mb-3 text-start"><i class="bi bi-info-circle me-1"></i> Seleccione los productos y ajuste la cantidad a facturar de cada uno (puede editar la cantidad directamente):</p>
        <div class="table-responsive rounded border shadow-sm mb-2" style="max-height: 320px;">
          <table class="table table-sm table-hover align-middle mb-0" id="tabla-pago-masivo" style="font-size: 0.9rem;">
             <thead class="table-light sticky-top border-bottom bg-white">
               <tr>
                 <th width="35" style="padding: 10px 8px; min-width: 35px;"><input type="checkbox" id="check-todos-items" class="form-check-input" style="transform: scale(1.1);"></th>
                 <th class="text-start" style="padding: 10px 8px; min-width: 140px; white-space: nowrap;">Producto</th>
                 <th width="85" class="text-center" style="padding: 10px 8px; min-width: 85px; white-space: nowrap;">Cant</th>
                 <th class="text-end" style="padding: 10px 8px; min-width: 100px; white-space: nowrap;">Subtotal</th>
               </tr>
             </thead>
             <tbody class="bg-white">
                ${rowsHtml}
             </tbody>
          </table>
        </div>
        <div class="d-flex justify-content-between align-items-center mt-3 p-3 bg-light rounded border border-primary-subtle shadow-xs">
          <span class="fw-bold text-secondary"><i class="bi bi-calculator-fill me-2 text-primary"></i>Total Seleccionado:</span>
          <span class="fw-bolder text-primary fs-4" id="total-seleccionado-val">$0</span>
        </div>
      </div>
    `;

    const { value: itemsSeleccionados } = await Swal.fire({
      title:
        '<h4 class="mb-0 fw-bold text-primary d-flex align-items-center"><i class="bi bi-cart-check-fill me-2 fs-3"></i> Facturar por Producto</h4>',
      html: tableHtml,
      width: '620px',
      showCancelButton: true,
      confirmButtonText: 'Siguiente <i class="bi bi-arrow-right-short"></i>',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#ff5a36',
      cancelButtonColor: '#5b6b7e',
      customClass: {
        popup: 'rounded-4 shadow',
        confirmButton: 'px-4 py-2 fw-semibold',
        cancelButton: 'px-4 py-2 fw-semibold'
      },
      didOpen: configurarTablaFacturarPorProducto,
      preConfirm: preConfirmFacturarPorProducto
    });

    return itemsSeleccionados || null;
  }

  async function elegirFormaPagoPorProducto(subtotalAPagar) {
    const inputPagoOptions = { efectivo: 'Efectivo', transferencia: 'Transferencia' };
    const { value: formaPago } = await Swal.fire({
      title: '<h4 class="mb-0 fw-bold text-primary"><i class="bi bi-cash-stack me-2"></i> Pagar Ítems Seleccionados</h4>',
      html: `<p class="mb-2 fs-5">Monto Total a Pagar: <strong class="text-success">${mod.formatear(subtotalAPagar)}</strong></p><p class="text-muted small">Seleccione el método de pago para los productos elegidos:</p>`,
      input: 'radio',
      inputOptions: inputPagoOptions,
      inputValidator: value => {
        if (!value) return 'Debe elegir un método';
      },
      showCancelButton: true,
      confirmButtonText: 'Siguiente <i class="bi bi-arrow-right-short"></i>',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#ff5a36',
      cancelButtonColor: '#5b6b7e',
      customClass: { popup: 'rounded-4 shadow' }
    });
    return formaPago;
  }

  async function pedirMontoEfectivoPorProducto(subtotalAPagar) {
    const { value: recibido } = await Swal.fire({
      title: '<h4 class="mb-0 fw-bold text-success"><i class="bi bi-wallet2 me-2"></i> Pago en Efectivo</h4>',
      html: `<p class="mb-1 fs-5">Total a pagar: <strong class="text-success fw-bold">${mod.formatear(subtotalAPagar)}</strong></p><p class="text-muted small">Ingrese el monto recibido:</p>`,
      input: 'text',
      inputAttributes: { inputmode: 'decimal', style: 'font-size: 1.25rem; text-align: center;' },
      didOpen: popup => {
        const inp = popup.querySelector('input');
        if (inp) MoneyInput.attach(inp);
      },
      inputValidator: value => {
        const monto = MoneyInput.parse(value);
        if (!monto || monto < subtotalAPagar)
          return `El monto recibido debe ser mayor o igual a ${mod.formatear(subtotalAPagar)}`;
      },
      showCancelButton: true,
      confirmButtonText: 'Confirmar Pago <i class="bi bi-check-circle"></i>',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#198754',
      cancelButtonColor: '#5b6b7e',
      customClass: { popup: 'rounded-4 shadow' }
    });
    return recibido ? MoneyInput.parse(recibido) : null;
  }

  async function procesarPagoMultiple({
    items,
    formaPago,
    keyIdemp,
    montoRecibido,
    cambioADevolver,
    subtotalAPagar
  }) {
    Swal.fire({
      title: 'Procesando pago masivo...',
      html: 'Espere un momento por favor.',
      allowOutsideClick: false,
      didOpen: () => Swal.showLoading()
    });

    try {
      await GF.api(
        '/api/mesas/items/pagar-multiples',
        {
          method: 'POST',
          headers: { 'Idempotency-Key': keyIdemp },
          body: { forma_pago: formaPago, items }
        },
        'Error al procesar el pago masivo'
      );

      await mod.cargarPedido(mod.pedidoActual.id);

      let htmlMsg = `<i class="bi bi-check-circle-fill text-success fs-1 d-block mb-3"></i> <span>Se procesaron los productos correctamente.</span>`;
      if (formaPago === 'efectivo' && montoRecibido > subtotalAPagar) {
        htmlMsg += `<div class="mt-3 p-2 bg-light border rounded text-center"><strong class="text-success fs-5">Cambio a devolver: ${mod.formatear(cambioADevolver)}</strong></div>`;
      }
      Swal.fire({
        icon: 'success',
        title: 'Pago Exitoso',
        html: htmlMsg,
        confirmButtonText: 'Aceptar',
        confirmButtonColor: '#198754',
        customClass: { popup: 'rounded-4 shadow' }
      });
    } catch (e) {
      Swal.fire({
        icon: 'error',
        title: 'Error en el pago',
        text: e.message,
        confirmButtonColor: '#dc3545',
        customClass: { popup: 'rounded-4 shadow' }
      });
    }
  }

  async function facturarPorProducto(keyIdemp) {
    await mod.runWithOffcanvasHidden(async () => {
      const itemsSeleccionados = await elegirProductosAFacturar();
      if (!itemsSeleccionados) return;

      const subtotalAPagar = itemsSeleccionados.totalAPagar;
      const formaPago = await elegirFormaPagoPorProducto(subtotalAPagar);
      if (!formaPago) return;

      let montoRecibido = 0;
      let cambioADevolver = 0;

      if (formaPago === 'efectivo') {
        const recibido = await pedirMontoEfectivoPorProducto(subtotalAPagar);
        if (!recibido) return;
        montoRecibido = recibido;
        cambioADevolver = montoRecibido - subtotalAPagar;
      }

      await procesarPagoMultiple({
        items: itemsSeleccionados.items,
        formaPago,
        keyIdemp,
        montoRecibido,
        cambioADevolver,
        subtotalAPagar
      });
    });
  }

  mod.facturarPorProducto = facturarPorProducto;
});
