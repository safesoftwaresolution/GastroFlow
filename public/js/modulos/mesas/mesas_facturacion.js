/* global bootstrap */
$(function () {
  const mod = globalThis.MesasModule;

  async function getOrCreateConsumidorFinal() {
    const q = 'Consumidor Final';
    const list = await GF.api.getOr(`/api/clientes/buscar?q=${encodeURIComponent(q)}`, []);
    const found = list.find(c => (c.nombre || '').toLowerCase() === 'consumidor final');
    if (found) return found;
    try {
      return await GF.api.post(
        '/api/clientes',
        { nombre: 'Consumidor Final', direccion: '', telefono: '' },
        'No se pudo crear Consumidor Final'
      );
    } catch {
      return null;
    }
  }

  async function facturarPedidoCompleto(clienteIdFacturar, keyIdemp, mensajeExito = 'generada correctamente') {
    GF.cargandoPantalla('Generando factura...');
    try {
      const data = await GF.api(
        `/api/mesas/pedidos/${mod.pedidoActual.id}/facturar`,
        {
          method: 'POST',
          headers: { 'Idempotency-Key': keyIdemp },
          body: {
            cliente_id: clienteIdFacturar,
            forma_pago: 'efectivo',
            descuentos: mod.descuentosPorItem,
            propina: mod.propinaPedido
          }
        },
        'Error al facturar'
      );

      GF.cerrarCargando();
      mod.canvas.hide();
      mod.pedidoActual = null;
      mod.items = [];
      mod.abonos = [];
      mod.propinaPedido = 0;
      mod.renderItems();

      Swal.fire({
        ...GF.marca.swalIcono('exito'),
        title: 'Listo',
        html: `<p><strong>Factura #${data.numero == null ? data.factura_id : data.numero}</strong> ${mensajeExito}.</p>`,
        confirmButtonText: 'Cerrar'
      });
    } catch (err) {
      GF.cerrarCargando();
      Swal.fire({ icon: 'error', title: err.message });
    }
  }

  async function pedidoYaFueFacturadoEnOtroLado() {
    try {
      const checkData = await GF.api.getOr(`/api/mesas/pedidos/${mod.pedidoActual.id}`, null);
      if (!checkData) return false;
      return checkData.pedido?.estado === 'cerrado' || checkData.pedido?.estado === 'cancelado';
    } catch (error_) {
      // eslint-disable-next-line no-console
      console.error('Error al verificar estado del pedido:', error_);
      return false;
    }
  }

  function limpiarMesaFacturadaPorOtroDispositivo() {
    $('.modal').each(function () {
      const modalInstance = bootstrap.Modal.getInstance(this);
      modalInstance?.hide();
    });
    if (typeof Swal !== 'undefined' && typeof Swal.close === 'function') {
      Swal.close();
    }
    mod.canvas?.hide();
    mod.pedidoActual = null;
    mod.items = [];
    mod.abonos = [];
    mod.propinaPedido = 0;
    mod.renderItems();

    Swal.fire({
      icon: 'info',
      title: 'Mesa Facturada',
      text: 'Esta mesa ya ha sido facturada por otro usuario o dispositivo.',
      confirmButtonText: 'Entendido'
    });
    if (typeof refreshMesas === 'function') refreshMesas();
  }

  async function resolverClienteAFacturar() {
    if (mod.clienteActual.id) return mod.clienteActual.id;
    const clienteDefault = await getOrCreateConsumidorFinal();
    return clienteDefault?.id || null;
  }

  $('#btnFacturarPedido').on('click', async function () {
    try {
      const keyIdemp = 'intent_' + Date.now() + '_' + crypto.randomUUID();

      if (!mod.pedidoActual?.id) {
        Swal.fire({ icon: 'error', title: 'No hay pedido activo' });
        return;
      }

      if (await pedidoYaFueFacturadoEnOtroLado()) {
        limpiarMesaFacturadaPorOtroDispositivo();
        return;
      }

      if (mod.items.length === 0) {
        Swal.fire({ icon: 'warning', title: 'El pedido no tiene items' });
        return;
      }

      const { totalPedido, checkPendientes } = mod.calcularTotalPendienteDelPedido();
      const totalConPropinaFacturar = totalPedido + mod.propinaPedido;

      const clienteIdFacturar = await resolverClienteAFacturar();
      if (!clienteIdFacturar) {
        Swal.fire({ icon: 'error', title: 'No se pudo obtener el cliente predeterminado' });
        return;
      }

      if (totalConPropinaFacturar <= 0) {
        const extraMsg = checkPendientes ? 'generada (sin costo)' : 'generada correctamente';
        await facturarPedidoCompleto(clienteIdFacturar, keyIdemp, extraMsg);
        return;
      }

      if (!checkPendientes) {
        await mostrarModalPago(totalConPropinaFacturar, clienteIdFacturar, keyIdemp);
        return;
      }

      const result = await Swal.fire({
        title: 'Opciones de Facturación',
        text: '¿Cómo desea facturar?',
        showDenyButton: true,
        showCancelButton: true,
        confirmButtonText: 'Mesa Completa',
        denyButtonText: 'Por Producto',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#198754',
        denyButtonColor: '#ff5a36'
      });

      if (result.isConfirmed) {
        await mostrarModalPago(totalConPropinaFacturar, clienteIdFacturar, keyIdemp);
      } else if (result.isDenied) {
        await mod.facturarPorProducto(keyIdemp);
      }
    } catch (err) {
      Swal.fire({ icon: 'error', title: err.message });
    }
  });

  async function mostrarModalPago(totalOriginal, clienteId, keyIdemp) {
    const modal = new bootstrap.Modal(document.getElementById('modalPago'));
    let formaPagoSeleccionada = null;
    let montoRecibido = null;
    let restante = totalOriginal;
    let bonoAplicado = null;

    function actualizarSegunRestante() {
      $('#modalTotalPago').text(mod.formatear(restante));
      if (bonoAplicado) {
        $('#modalTotalOriginal').text(mod.formatear(totalOriginal));
        $('#modalBonoAplicado').text('-' + mod.formatear(bonoAplicado.monto));
        $('#modalTotalOriginalWrap').show();
      } else {
        $('#modalTotalOriginalWrap').hide();
      }

      $('.payment-card').removeClass('selected');
      $('#panelEfectivo').hide();
      $('#panelTransferencia').hide();
      $('#montoManual').val('');
      $('#infoCambio').hide();
      $('#btnConfirmarPago').html('Confirmar Pago <i class="bi bi-check-circle"></i>');
      formaPagoSeleccionada = null;
      montoRecibido = null;

      if (restante <= 0) {
        $('#wrapMetodosPago').hide();
        $('#avisoCubiertoPorBono').show();
        $('#btnConfirmarPago').prop('disabled', false);
      } else {
        $('#wrapMetodosPago').show();
        $('#avisoCubiertoPorBono').hide();
        $('#btnConfirmarPago').prop('disabled', true);
        generarDenominaciones(restante);
      }
    }

    $('#codigoBonoInput').val('').prop('disabled', false);
    $('#btnValidarBono').prop('disabled', false).show();
    $('#btnQuitarBono').hide();
    $('#bonoValidacionInfo').text('').removeClass('text-success text-danger');
    actualizarSegunRestante();

    async function validarBono() {
      const entrada = $('#codigoBonoInput').val().trim();
      if (!entrada) {
        $('#bonoValidacionInfo').text('').removeClass('text-success text-danger');
        return;
      }
      $('#bonoValidacionInfo').text('Consultando...').removeClass('text-success text-danger');
      try {
        const d = await GF.api(`/api/bonos/validar/${encodeURIComponent(entrada)}`, {}, 'Código de bono inválido');
        const codigo = d.codigo;
        $('#codigoBonoInput').val(codigo);

        const montoBono = Math.min(Number(d.saldo_actual), totalOriginal);
        bonoAplicado = { codigo, monto: montoBono };
        restante = Math.round((totalOriginal - montoBono) * 100) / 100;

        $('#bonoValidacionInfo')
          .text(`Bono aplicado · saldo disponible: ${mod.formatear(d.saldo_actual)}`)
          .addClass('text-success')
          .removeClass('text-danger');
        $('#codigoBonoInput').prop('disabled', true);
        $('#btnValidarBono').hide();
        $('#btnQuitarBono').show();

        actualizarSegunRestante();
      } catch (err) {
        $('#bonoValidacionInfo').text(err.message).addClass('text-danger').removeClass('text-success');
      }
    }

    function quitarBono() {
      bonoAplicado = null;
      restante = totalOriginal;
      $('#codigoBonoInput').val('').prop('disabled', false);
      $('#btnValidarBono').show();
      $('#btnQuitarBono').hide();
      $('#bonoValidacionInfo').text('').removeClass('text-success text-danger');
      actualizarSegunRestante();
    }

    $('#btnValidarBono').off('click').on('click', validarBono);
    $('#btnQuitarBono').off('click').on('click', quitarBono);
    $('#codigoBonoInput')
      .off('keypress')
      .on('keypress', function (e) {
        if (e.which === 13) {
          e.preventDefault();
          validarBono();
        }
      });

    $('.payment-card')
      .off('click')
      .on('click', function () {
        $('.payment-card').removeClass('selected');
        $(this).addClass('selected');
        formaPagoSeleccionada = $(this).data('payment-type');

        if (formaPagoSeleccionada === 'efectivo') {
          $('#panelEfectivo').slideDown();
          $('#panelTransferencia').slideUp();
          $('#btnConfirmarPago').prop('disabled', true);
        } else {
          $('#panelTransferencia').slideDown();
          $('#panelEfectivo').slideUp();
          $('#btnConfirmarPago').prop('disabled', false);
          montoRecibido = restante;
        }
      });

    $('.denominacion-btn')
      .off('click')
      .on('click', function () {
        $('.denominacion-btn').removeClass('selected');
        $(this).addClass('selected');
        montoRecibido = Number.parseFloat($(this).data('valor'));
        $('#montoManual').val(MoneyInput.format(String(montoRecibido)));
        calcularCambio(restante, montoRecibido);
        $('#btnConfirmarPago').prop('disabled', false);
      });

    function usarMontoManual() {
      const valor = MoneyInput.parse($('#montoManual').val());
      if (valor < restante) {
        Swal.fire({ icon: 'warning', title: 'El monto debe ser mayor o igual al total' });
        return;
      }
      montoRecibido = valor;
      $('.denominacion-btn').removeClass('selected');
      calcularCambio(restante, valor);
      $('#btnConfirmarPago').prop('disabled', false);
    }

    $('#montoManual')
      .off('input keypress')
      .on('input', function () {
        const valor = MoneyInput.parse($(this).val());
        if (valor > 0) {
          $('.denominacion-btn').removeClass('selected');
          if (valor >= restante) {
            calcularCambio(restante, valor);
            montoRecibido = valor;
            $('#btnConfirmarPago').prop('disabled', false);
          } else {
            $('#infoCambio').hide();
            $('#btnConfirmarPago').prop('disabled', true);
          }
        } else {
          $('#infoCambio').hide();
          $('#btnConfirmarPago').prop('disabled', true);
        }
      })
      .on('keypress', function (e) {
        if (e.which === 13) {
          e.preventDefault();
          usarMontoManual();
        }
      });

    $('#btnUsarMontoManual').off('click').on('click', usarMontoManual);

    $('#btnConfirmarPago')
      .off('click')
      .on('click', async function () {
        if (restante > 0) {
          if (!formaPagoSeleccionada) {
            Swal.fire({ icon: 'warning', title: 'Seleccione una forma de pago' });
            return;
          }
          if (formaPagoSeleccionada === 'efectivo' && (!montoRecibido || montoRecibido < restante)) {
            Swal.fire({ icon: 'warning', title: 'El monto recibido debe ser mayor o igual al total' });
            return;
          }
        }

        const $btn = $(this);
        $btn.prop('disabled', true).html('<span class="spinner-border spinner-border-sm me-1"></span>Procesando...');

        modal.hide();
        GF.cargandoPantalla('Generando factura...');

        try {
          const data = await GF.api(
            `/api/mesas/pedidos/${mod.pedidoActual.id}/facturar`,
            {
              method: 'POST',
              headers: { 'Idempotency-Key': keyIdemp },
              body: {
                cliente_id: clienteId,
                forma_pago: formaPagoSeleccionada || 'efectivo',
                descuentos: mod.descuentosPorItem,
                propina: mod.propinaPedido,
                efectivo_recibido: formaPagoSeleccionada === 'efectivo' ? montoRecibido : null,
                codigo_bono: bonoAplicado ? bonoAplicado.codigo : null
              }
            },
            'Error al facturar'
          );

          GF.cerrarCargando();
          const modalPago = bootstrap.Modal.getInstance(document.getElementById('modalPago'));
          modalPago?.hide();
          mod.canvas.hide();

          const facturaCanvasEl = document.getElementById('canvasFactura');
          if (facturaCanvasEl?.classList.contains('show')) {
            const facturaCanvas = bootstrap.Offcanvas.getInstance(facturaCanvasEl);
            facturaCanvas?.hide();
          }

          mod.pedidoActual = null;
          mod.items = [];
          mod.abonos = [];
          mod.propinaPedido = 0;
          mod.renderItems();

          let html =
            '<p><strong>Factura #' +
            (data.numero != null ? data.numero : data.factura_id) +
            '</strong> generada correctamente.</p>';
          if (bonoAplicado) {
            html +=
              '<p class="text-success small mb-1">Bono ' +
              bonoAplicado.codigo +
              ' aplicado: -' +
              mod.formatear(bonoAplicado.monto) +
              '</p>';
          }
          if (formaPagoSeleccionada === 'efectivo' && montoRecibido > restante) {
            const cambio = montoRecibido - restante;
            html +=
              '<div class="text-start mt-2"><p><strong>Total cobrado:</strong> ' +
              mod.formatear(restante) +
              '</p><p><strong>Recibido:</strong> ' +
              mod.formatear(montoRecibido) +
              '</p><p class="text-success fw-bold">Cambio: ' +
              mod.formatear(cambio) +
              '</p></div>';
          }
          Swal.fire({
            ...GF.marca.swalIcono('exito'),
            title: 'Listo',
            html: html,
            confirmButtonText: 'Cerrar'
          });
        } catch (err) {
          GF.cerrarCargando();
          Swal.fire({ icon: 'error', title: err.message });
        }
      });

    modal.show();
  }

  function generarDenominaciones(total) {
    const denominaciones = [10000, 20000, 50000, 100000, 200000, 500000];
    const container = $('#denominacionesContainer');
    container.empty();

    const disponibles = denominaciones.filter(d => d >= total);
    if (disponibles.length === 0) {
      container.html(`
        <div class="col-12">
          <button class="btn denominacion-btn w-100" data-valor="${denominaciones.at(-1)}">
            $${denominaciones.at(-1).toLocaleString('es-CO')}
          </button>
        </div>
      `);
    } else {
      disponibles.forEach(denom => {
        container.append(`
          <div class="col-6 col-md-4">
            <button class="btn denominacion-btn w-100" data-valor="${denom}">
              $${denom.toLocaleString('es-CO')}
            </button>
          </div>
        `);
      });
    }
  }

  function calcularCambio(total, recibido) {
    if (recibido < total) {
      $('#infoCambio').hide();
      return;
    }
    const cambio = recibido - total;
    $('#montoCambio').text(mod.formatear(cambio));
    $('#montoRecibido').text(mod.formatear(recibido));
    $('#infoCambio').slideDown();
  }
});
