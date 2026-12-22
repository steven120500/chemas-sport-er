// 🗑️ Anular en Alegra una factura interna que ya tiene su pago registrado.
// Alegra solo anula facturas "abiertas" y las de la Tienda quedan "cerradas" (llevan el pago puesto):
// primero se anula el pago y después la factura. Si la factura no se deja, el pago se vuelve a activar.
const API = 'https://api.alegra.com/api/v1';

async function alegra(path, method = 'GET', body) {
  const auth = Buffer.from(`${process.env.ALEGRA_EMAIL}:${process.env.ALEGRA_TOKEN}`).toString('base64');
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(12000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${data?.message || ''}`.trim());
  return data;
}

/** Lanza un error si no se pudo anular. */
export async function anularFacturaInterna(alegraId, causa = 'Venta anulada en la Tienda') {
  const id = encodeURIComponent(alegraId);
  const factura = await alegra(`/invoices/${id}`);
  if (factura.status === 'void') return;
  if (factura.numberTemplate?.isElectronic) throw new Error('es electrónica: lleva nota de crédito');

  const pagos = (factura.payments || []).filter((p) => p.status !== 'void');
  // Un pago que cubre varias facturas no se toca: dejaría sin pagar a las otras
  for (const p of pagos) {
    const pago = await alegra(`/payments/${p.id}`);
    if ((pago.invoices || []).some((f) => String(f.id) !== String(alegraId))) {
      throw new Error(`el pago ${p.id} también es de otra factura`);
    }
  }

  const anulados = [];
  try {
    for (const p of pagos) {
      anulados.push(p.id);
      await alegra(`/payments/${p.id}/void`, 'POST', {});
    }
    await alegra(`/invoices/${id}/void`, 'POST', { cause: causa });
  } catch (e) {
    // Si se perdió la respuesta pero sí quedó anulada, listo
    const ahora = await alegra(`/invoices/${id}`).catch(() => null);
    if (ahora?.status === 'void') return;
    for (const pid of anulados) {
      await alegra(`/payments/${pid}/open`, 'POST', {})
        .catch((x) => console.error(`⚠️ El pago ${pid} de Alegra no se pudo reactivar:`, x.message));
    }
    throw e;
  }
}
