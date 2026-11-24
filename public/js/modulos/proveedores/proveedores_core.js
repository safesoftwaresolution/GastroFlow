// Core states and methods for the Proveedores module

window.ProveedoresModule = {
  modalHistorial: null,
  modalFacturas: null,

  initModals() {
    this.modalHistorial = new bootstrap.Modal(document.getElementById('modalHistorialCostos'));
    this.modalFacturas = new bootstrap.Modal(document.getElementById('modalFacturasProveedor'));
  }
};

window.abrirHistorial = async function(id, nombre) {
  document.getElementById('historialProveedorNombre').innerText = nombre;
  await window.cargarHistorial(id);
  window.ProveedoresModule.modalHistorial.show();
};

window.cargarHistorial = async function(proveedorId) {
  const tbody = document.getElementById('listaHistorialCuerpo');
  const msgVacio = document.getElementById('sinHistorialMsg');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="5" class="text-center py-3"><div class="spinner-border spinner-border-sm text-primary"></div> Cargando historial...</td></tr>';

  try {
    const data = await GF.api(`/proveedores/${proveedorId}/historial-costos`);

    tbody.innerHTML = '';
    if (!data || data.length === 0) {
      msgVacio?.classList.remove('d-none');
      return;
    }

    msgVacio?.classList.add('d-none');
    data.forEach(h => {
      const fecha = new Date(h.fecha).toLocaleDateString();
      const monto = GF.dinero(h.costo_unitario, 2);
      const subtotal = GF.dinero(h.subtotal);

      const tr = `
        <tr>
          <td class="small">${fecha}</td>
          <td class="fw-medium">${GF.escapeHtml(h.insumo)}</td>
          <td class="text-end">${Number.parseFloat(h.cantidad).toFixed(2)}</td>
          <td class="text-end fw-bold">${monto}</td>
          <td class="text-end text-muted">${subtotal}</td>
        </tr>
      `;
      tbody.insertAdjacentHTML('beforeend', tr);
    });
  } catch (error) {
    GF.tableError(tbody, 5, 'Error al cargar historial', error);
  }
};

window.resetForm = function() {
  document.getElementById('modalTitle').innerText = 'Nuevo Proveedor';
  document.getElementById('p_id').value = '';
  document.getElementById('proveedorForm').reset();
  document.getElementById('p_activo').value = '1';
};

window.editProveedor = async function(id) {
  try {
    const p = await GF.api(`/proveedores/${id}`, {}, 'No se pudo cargar el proveedor');

    document.getElementById('modalTitle').innerText = 'Editar Proveedor';
    document.getElementById('p_id').value = p.id;
    document.getElementById('p_nombre').value = p.nombre;
    document.getElementById('p_nit').value = p.nit || '';
    document.getElementById('p_contacto').value = p.contacto || '';
    document.getElementById('p_telefono').value = p.telefono || '';
    document.getElementById('p_email').value = p.email || '';
    document.getElementById('p_direccion').value = p.direccion || '';
    document.getElementById('p_activo').value = p.activo ? '1' : '0';

    const modal = new bootstrap.Modal(document.getElementById('proveedorModal'));
    modal.show();
  } catch (error) {
    GF.handleError(error, 'No se pudo cargar el proveedor');
  }
};

window.deleteProveedor = async function(id) {
  const result = await Swal.fire({
    title: '¿Estás seguro?',
    text: "Esta acción no se puede deshacer.",
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#d33',
    cancelButtonColor: '#3085d6',
    confirmButtonText: 'Sí, eliminar',
    cancelButtonText: 'Cancelar'
  });

  if (result.isConfirmed) {
    try {
      await GF.api.delete(`/proveedores/${id}`, 'No se pudo eliminar');
      Swal.fire('Eliminado', 'Proveedor eliminado correctamente.', 'success')
        .then(() => location.reload());
    } catch (error) {
      GF.handleError(error, 'No se pudo eliminar el proveedor');
    }
  }
};

// --- GESTIÓN DE FACTURAS ---

window.abrirFacturas = async function(id, nombre) {
  document.getElementById('facturaProveedorId').value = id;
  document.getElementById('facturaProveedorNombre').innerText = nombre;
  window.itemsFacturaManual?.vaciar();
  window.itemsFacturaManual?.setPrecios([]);
  document.getElementById('panelPrecios')?.classList.add('d-none');
  await window.cargarFacturas(id);
  window.ProveedoresModule.modalFacturas.show();
  window.itemsFacturaManual?.setPrecios(await GF.api.getOr(`/proveedores/${id}/items`, []));
};

window.cargarFacturas = async function(proveedorId) {
  const tbody = document.getElementById('listaFacturasCuerpo');
  const containerMovil = document.getElementById('listaFacturasMovil');
  const msgVacio = document.getElementById('sinFacturasMsg');
  if (!tbody) return;

  tbody.innerHTML = '<tr><td colspan="6" class="text-center py-3"><div class="spinner-border spinner-border-sm text-primary"></div> Cargando...</td></tr>';
  if (containerMovil) containerMovil.innerHTML = '<div class="text-center py-3"><div class="spinner-border spinner-border-sm text-primary"></div></div>';

  try {
    const facturas = await GF.api(`/proveedores/${proveedorId}/facturas`);

    tbody.innerHTML = '';
    if (containerMovil) containerMovil.innerHTML = '';

    if (!facturas || facturas.length === 0) {
      msgVacio?.classList.remove('d-none');
      return;
    }

    msgVacio?.classList.add('d-none');
    facturas.forEach(f => {
      const fecha = f.fecha_emision ? new Date(f.fecha_emision).toLocaleDateString() : 'N/A';
      const monto = GF.dinero(f.monto_total);
      const estadoHtml = estadoFacturaHtml(f);

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td class="small">${fecha}</td>
        <td class="fw-bold">${GF.escapeHtml(f.numero_factura || '-')}</td>
        <td>${estadoHtml}</td>
        <td class="text-end fw-bold text-dark">${monto}</td>
        <td class="text-center">
          <button class="btn btn-sm btn-light border me-1" onclick="verDetalleFactura(${f.id})" title="Ver lo que se compró">
            <i class="bi bi-list-ul text-primary"></i>
          </button>
          <a href="/proveedores/facturas/${f.id}/ver" target="_blank" class="btn btn-sm btn-light border" title="Ver archivo">
            <i class="bi bi-file-earmark-pdf text-danger"></i>
          </a>
        </td>
        <td class="text-end">
          ${f.estado === 'pendiente' ? `<button class="btn btn-sm btn-outline-success border-0" onclick="pagarFactura(${f.id}, ${proveedorId})" title="Marcar como pagada"><i class="bi bi-check-lg"></i></button>` : ''}
          <button class="btn btn-sm btn-outline-danger border-0" onclick="eliminarFactura(${f.id}, ${proveedorId})" title="Eliminar">
            <i class="bi bi-x-lg"></i>
          </button>
        </td>
      `;
      tbody.appendChild(tr);

      if (containerMovil) {
        const card = `
          <div class="card border-0 bg-light mb-2 rounded-3 shadow-sm">
            <div class="card-body p-2 px-3">
              <div class="d-flex justify-content-between align-items-center mb-1">
                <span class="small text-muted">${fecha}</span>
                <span class="fw-bold text-success">${monto}</span>
              </div>
              <div class="d-flex justify-content-between align-items-center mb-1">
                <div class="small fw-bold text-dark">
                  <i class="bi bi-file-earmark-text me-1"></i>${GF.escapeHtml(f.numero_factura || 'S/N')}
                </div>
                ${estadoHtml}
              </div>
              <div class="d-flex justify-content-end">
                <div class="btn-group">
                  <button class="btn btn-sm btn-white border shadow-sm px-3 me-1" onclick="verDetalleFactura(${f.id})" title="Ver lo que se compró">
                    <i class="bi bi-list-ul text-primary"></i>
                  </button>
                  <a href="/proveedores/facturas/${f.id}/ver" target="_blank" class="btn btn-sm btn-white border shadow-sm px-3">
                    <i class="bi bi-eye text-primary"></i>
                  </a>
                  ${f.estado === 'pendiente' ? `<button class="btn btn-sm btn-white border shadow-sm px-3 ms-1" onclick="pagarFactura(${f.id}, ${proveedorId})"><i class="bi bi-check-lg text-success"></i></button>` : ''}
                  <button class="btn btn-sm btn-white border shadow-sm px-3 ms-1" onclick="eliminarFactura(${f.id}, ${proveedorId})">
                    <i class="bi bi-trash text-danger"></i>
                  </button>
                </div>
              </div>
            </div>
          </div>
        `;
        containerMovil.insertAdjacentHTML('beforeend', card);
      }
    });
  } catch (error) {
    GF.tableError(tbody, 6, 'Error al cargar facturas', error);
    if (containerMovil) containerMovil.innerHTML = '<div class="text-center text-danger small">Error al cargar</div>';
  }
};

const METODOS_PAGO_FACTURA = { efectivo: 'Efectivo', transferencia: 'Transferencia', tarjeta: 'Tarjeta', otro: 'Otro' };

/** Badge de estado de pago + vencimiento (vencida en rojo si sigue pendiente). */
function estadoFacturaHtml(f) {
  if (f.estado === 'pagada') {
    const metodo = METODOS_PAGO_FACTURA[f.metodo_pago];
    const texto = metodo ? `Pagada · ${metodo}` : 'Pagada';
    return `<span class="badge bg-success-subtle text-success border border-success-subtle">${GF.escapeHtml(texto)}</span>`;
  }
  if (!f.fecha_vencimiento) {
    return '<span class="badge bg-secondary-subtle text-secondary border">Pendiente</span>';
  }
  const vencida = new Date(f.fecha_vencimiento) < new Date(new Date().toDateString());
  const fechaVence = new Date(f.fecha_vencimiento).toLocaleDateString();
  return vencida
    ? `<span class="badge bg-danger-subtle text-danger border border-danger-subtle">Vencida ${fechaVence}</span>`
    : `<span class="badge bg-warning-subtle text-warning-emphasis border border-warning-subtle">Vence ${fechaVence}</span>`;
}

window.pagarFactura = async function(facturaId, proveedorId) {
  const { isConfirmed, value: metodoPago } = await Swal.fire({
    title: 'Marcar como pagada',
    text: '¿Con qué se pagó?',
    input: 'select',
    inputOptions: METODOS_PAGO_FACTURA,
    inputValue: 'efectivo',
    showCancelButton: true,
    confirmButtonText: 'Marcar como pagada',
    cancelButtonText: 'Cancelar'
  });
  if (!isConfirmed) return;
  try {
    await GF.api.patch(`/proveedores/facturas/${facturaId}/pagar`, { metodo_pago: metodoPago }, 'No se pudo marcar como pagada');
    await window.cargarFacturas(proveedorId);
    GF.toast('Factura marcada como pagada');
  } catch (error) {
    GF.handleError(error, 'No se pudo marcar como pagada');
  }
};

window.eliminarFactura = async function(facturaId, proveedorId) {
  const result = await Swal.fire({
    title: '¿Eliminar factura?',
    text: "Se borrará el archivo de la base de datos.",
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#d33',
    confirmButtonText: 'Sí, eliminar'
  });

  if (result.isConfirmed) {
    try {
      await GF.api.delete(`/proveedores/facturas/${facturaId}`, 'No se pudo eliminar');
      await window.cargarFacturas(proveedorId);
      Swal.fire({ icon: 'success', title: 'Eliminada', timer: 1000, showConfirmButton: false });
    } catch (error) {
      GF.handleError(error, 'No se pudo eliminar la factura');
    }
  }
};

// --- LO COMPRADO Y SUS PRECIOS (historial por proveedor; no toca el inventario) ---

const fechaDMA = f => (f ? String(f).split('-').reverse().join('/') : '');
const cantidadTxt = n => Number(n).toLocaleString('es-CO', { maximumFractionDigits: 3 });
const varTxt = pct =>
  pct === null || pct === undefined
    ? '<span class="text-muted">—</span>'
    : `<span class="${pct > 0 ? 'itp-variacion-sube' : 'itp-variacion-baja'}">${pct > 0 ? '▲ +' : '▼ '}${String(pct).replace('.', ',')} %</span>`;
let preciosCache = [];

// Detalle de una factura: qué se compró, cantidad y precio.
window.verDetalleFactura = async function(facturaId) {
  try {
    const items = await GF.api.get(`/proveedores/facturas/${facturaId}/items`, 'No se pudo cargar el detalle');
    if (!items.length) {
      Swal.fire({ icon: 'info', title: 'Sin detalle', text: 'Esta factura no tiene anotado lo que se compró.' });
      return;
    }
    const filas = items
      .map(
        i => `<tr>
          <td class="text-start">${GF.escapeHtml(i.descripcion)}</td>
          <td class="text-end">${cantidadTxt(i.cantidad)} ${GF.escapeHtml(i.unidad || '')}</td>
          <td class="text-end">${GF.dinero(i.valor_unitario)}</td>
          <td class="text-end fw-bold">${GF.dinero(i.valor_total)}</td>
        </tr>`
      )
      .join('');
    const suma = items.reduce((s, i) => s + Number(i.valor_total), 0);
    Swal.fire({
      title: 'Lo que se compró',
      width: 720,
      confirmButtonText: 'Cerrar',
      html: `<div class="table-responsive"><table class="table table-sm align-middle mb-0">
        <thead><tr><th class="text-start">Ítem</th><th class="text-end">Cantidad</th><th class="text-end">Unitario</th><th class="text-end">Total</th></tr></thead>
        <tbody>${filas}</tbody></table></div>
        <div class="text-end fw-bold mt-2">Suma: ${GF.dinero(suma)}</div>`
    });
  } catch (error) {
    GF.handleError(error, 'No se pudo cargar el detalle de la factura');
  }
};

window.togglePrecios = async function() {
  const panel = document.getElementById('panelPrecios');
  const abrir = panel.classList.contains('d-none');
  panel.classList.toggle('d-none', !abrir);
  if (abrir) {
    await window.cargarPrecios(document.getElementById('facturaProveedorId').value);
  }
};

window.cargarPrecios = async function(proveedorId) {
  const cont = document.getElementById('listaPrecios');
  cont.innerHTML = '<div class="text-center text-muted small py-3">Cargando…</div>';
  try {
    preciosCache = await GF.api.get(`/proveedores/${proveedorId}/items`, 'No se pudo cargar el historial de precios');
    window.filtrarPrecios();
  } catch (error) {
    cont.innerHTML = '<div class="text-center text-danger small py-3">No se pudo cargar el historial de precios</div>';
  }
};

window.filtrarPrecios = function() {
  const cont = document.getElementById('listaPrecios');
  const q = ItemsFactura.clave(document.getElementById('buscarPrecios').value);
  const lista = preciosCache.filter(p => !q || p.clave.includes(q));
  if (!lista.length) {
    cont.innerHTML = `<div class="text-center text-muted small py-3">${
      preciosCache.length ? 'Ningún ítem coincide con la búsqueda.' : 'Aún no hay ítems anotados en las facturas de este proveedor. Anótalos al cargar una factura.'
    }</div>`;
    return;
  }
  const filas = lista
    .map(
      p => `<tr class="itp-fila" role="button" data-clave="${GF.escapeHtml(p.clave)}" data-unidad="${GF.escapeHtml(p.unidad || '')}">
        <td class="fw-bold">${GF.escapeHtml(p.descripcion)}</td>
        <td>${GF.escapeHtml(p.unidad || '—')}</td>
        <td class="text-end">${GF.dinero(p.ultimo_valor_unitario)}</td>
        <td class="text-end">${varTxt(p.variacion_pct)}</td>
        <td class="text-end small text-muted">${GF.dinero(p.minimo)} – ${GF.dinero(p.maximo)}</td>
        <td class="text-end small">${GF.dinero(p.promedio)}</td>
        <td class="text-end small">${p.compras}<span class="text-muted"> · ${fechaDMA(p.ultima_fecha)}</span></td>
      </tr>`
    )
    .join('');
  cont.innerHTML = `<div class="table-responsive" style="max-height: 320px;"><table class="table table-sm table-hover align-middle mb-0">
    <thead class="bg-light sticky-top"><tr>
      <th>Ítem</th><th>Unidad</th><th class="text-end">Último precio</th><th class="text-end">Cambio</th>
      <th class="text-end">Mín – Máx</th><th class="text-end">Promedio</th><th class="text-end">Compras</th>
    </tr></thead><tbody>${filas}</tbody></table></div>
    <div class="form-text">Toca un ítem para ver todas sus compras. Solo se comparan precios de la misma unidad.</div>`;
  cont.querySelectorAll('.itp-fila').forEach(tr =>
    tr.addEventListener('click', () => alternarHistorialItem(tr, document.getElementById('facturaProveedorId').value))
  );
};

// Línea de tendencia con los precios unitarios de la compra más antigua a la más reciente.
function sparkline(compras) {
  const precios = compras.map(c => Number(c.valor_unitario)).reverse();
  if (precios.length < 2) {
    return '';
  }
  const w = 260;
  const h = 44;
  const min = Math.min(...precios);
  const max = Math.max(...precios);
  const rango = max - min || 1;
  const puntos = precios
    .map((p, i) => `${((i / (precios.length - 1)) * (w - 8) + 4).toFixed(1)},${(h - 4 - ((p - min) / rango) * (h - 8)).toFixed(1)}`)
    .join(' ');
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Tendencia del precio unitario">
    <polyline points="${puntos}" fill="none" stroke="currentColor" stroke-width="2" class="text-primary"/></svg>`;
}

async function alternarHistorialItem(tr, proveedorId) {
  const siguiente = tr.nextElementSibling;
  if (siguiente?.classList.contains('itp-detalle')) {
    siguiente.remove();
    return;
  }
  try {
    const url = `/proveedores/${proveedorId}/items/historial?clave=${encodeURIComponent(tr.dataset.clave)}&unidad=${encodeURIComponent(tr.dataset.unidad)}`;
    const compras = await GF.api.get(url, 'No se pudo cargar el historial del ítem');
    const filas = compras
      .map(
        c => `<tr><td>${fechaDMA(c.fecha)}</td><td>${GF.escapeHtml(c.numero_factura || 'S/N')}</td>
          <td class="text-end">${cantidadTxt(c.cantidad)}</td>
          <td class="text-end">${GF.dinero(c.valor_unitario)}</td><td class="text-end">${GF.dinero(c.valor_total)}</td></tr>`
      )
      .join('');
    const detalle = document.createElement('tr');
    detalle.className = 'itp-detalle';
    detalle.innerHTML = `<td colspan="7" class="bg-light">${sparkline(compras)}
      <table class="table table-sm mb-0"><thead><tr><th>Fecha</th><th>Factura</th><th class="text-end">Cantidad</th>
      <th class="text-end">Unitario</th><th class="text-end">Total</th></tr></thead><tbody>${filas}</tbody></table></td>`;
    tr.after(detalle);
  } catch (error) {
    GF.handleError(error, 'No se pudo cargar el historial del ítem');
  }
}
