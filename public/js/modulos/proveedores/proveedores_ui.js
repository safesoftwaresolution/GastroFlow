// Initializers, forms submit, and delegate events for Proveedores module

$(function () {
  const mod = window.ProveedoresModule;
  mod.initModals();

  const btnNuevo = document.getElementById('btnNuevoProveedor');
  if (btnNuevo) {
    btnNuevo.addEventListener('click', () => {
      window.resetForm();
    });
  }

  const form = document.getElementById('proveedorForm');
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();

      const id = document.getElementById('p_id').value;
      const data = {
        nombre: document.getElementById('p_nombre').value,
        nit: document.getElementById('p_nit').value,
        contacto: document.getElementById('p_contacto').value,
        telefono: document.getElementById('p_telefono').value,
        email: document.getElementById('p_email').value,
        direccion: document.getElementById('p_direccion').value,
        activo: document.getElementById('p_activo').value
      };

      try {
        const url = id ? `/proveedores/${id}` : '/proveedores';
        const method = id ? 'PUT' : 'POST';

        await GF.api(url, { method, body: data }, 'No se pudo guardar');
        Swal.fire({
          icon: 'success',
          title: id ? 'Actualizado' : 'Creado',
          text: 'El proveedor ha sido guardado correctamente.',
          timer: 2000,
          showConfirmButton: false
        }).then(() => location.reload());
      } catch (error) {
        GF.handleError(error, 'No se pudo guardar el proveedor');
      }
    });
  }

  const container = document.getElementById('proveedoresContainer');
  if (container) {
    container.addEventListener('click', (e) => {
      const btnFacturas = e.target.closest('.btn-facturas');
      const btnHistorial = e.target.closest('.btn-historial');
      const btnEditar = e.target.closest('.btn-editar');
      const btnEliminar = e.target.closest('.btn-eliminar');

      if (btnFacturas) {
        const id = btnFacturas.dataset.id;
        const nombre = btnFacturas.dataset.nombre;
        window.abrirFacturas(id, nombre);
      } else if (btnHistorial) {
        const id = btnHistorial.dataset.id;
        const nombre = btnHistorial.dataset.nombre;
        window.abrirHistorial(id, nombre);
      } else if (btnEditar) {
        const id = btnEditar.dataset.id;
        window.editProveedor(id);
      } else if (btnEliminar) {
        const id = btnEliminar.dataset.id;
        window.deleteProveedor(id);
      }
    });
  }

  // Detalle de lo comprado (opcional): historial de precios por proveedor, sin relación con el inventario.
  const contenedorItems = document.getElementById('facturaItems');
  const itemsFactura = contenedorItems
    ? ItemsFactura.crear(contenedorItems, { totalFactura: () => Number(document.getElementById('monto_total').value) || 0 })
    : null;
  window.itemsFacturaManual = itemsFactura;
  document.getElementById('monto_total')?.addEventListener('input', () => itemsFactura?.refrescar());

  document.getElementById('formCargarFactura')?.addEventListener('submit', async function (e) {
    e.preventDefault();
    const proveedorId = document.getElementById('facturaProveedorId').value;
    const archivoInput = this.querySelector('input[name="archivo"]');
    const archivo = archivoInput?.files?.[0];
    if (archivo && archivo.size > 2 * 1024 * 1024) {
      Swal.fire('Archivo muy pesado', 'El archivo supera el tamaño máximo permitido (2MB)', 'warning');
      return;
    }
    const formData = new FormData(this);
    const detalle = itemsFactura ? itemsFactura.getItems() : [];
    if (detalle.length > 0) {
      formData.append('items', JSON.stringify(detalle));
    }
    const btn = this.querySelector('button[type="submit"]');
    const originalHtml = btn.innerHTML;

    btn.disabled = true;
    btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Subiendo...';

    try {
      const data = await GF.api(`/proveedores/${proveedorId}/facturas`, { method: 'POST', body: formData }, 'No se pudo subir el archivo');
      Swal.fire({ icon: 'success', title: '¡Éxito!', text: data.message, timer: 1500, showConfirmButton: false });
      this.reset();
      itemsFactura?.vaciar();
      await window.cargarFacturas(proveedorId);
      itemsFactura?.setPrecios(await GF.api.getOr(`/proveedores/${proveedorId}/items`, []));
    } catch (error) {
      GF.handleError(error, 'Error de red o archivo demasiado grande');
    } finally {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  });
});
