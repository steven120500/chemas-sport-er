// utils/copiaFactura.js
// 📧 Copia de cada factura de Alegra para la tienda, mandada por NUESTRO SMTP (utils/correo.js), no por Alegra.
// ¿Por qué? Alegra manda los correos "a nombre" de la cuenta (chemasport__er@outlook.com) desde sus servidores, y
// Outlook bota en silencio todo lo que le llega así a esa misma cuenta (ni en No deseado). Alegra responde 200 y no llega.
// Al cliente se le sigue mandando desde Alegra (eso sí le llega).
import { enviarCorreo, correoConfigurado } from './correo.js';

export const CORREO_COPIA_TIENDA = process.env.ALEGRA_COPIA_CORREO || 'chemasport__er@outlook.com';
const CORREO_RELLENO = 'cliente@chemasporter.com'; // 👈 lo que pone la Tienda cuando el cliente no da correo

/** true si es un correo real del cliente (no vacío, no el relleno, no el de la tienda) */
export const esCorreoCliente = (c) => {
  const v = String(c || '').trim().toLowerCase();
  return v.includes('@') && v !== CORREO_RELLENO && v !== CORREO_COPIA_TIENDA.toLowerCase();
};

const colones = (n) => `₡${Number(n || 0).toLocaleString('de-DE')}`;
const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function pdfDeAlegra(alegraId, pdfUrl) {
  let url = pdfUrl;
  if (!url && alegraId && process.env.ALEGRA_EMAIL && process.env.ALEGRA_TOKEN) {
    const auth = Buffer.from(`${process.env.ALEGRA_EMAIL}:${process.env.ALEGRA_TOKEN}`).toString('base64');
    const r = await fetch(`https://api.alegra.com/api/v1/invoices/${alegraId}?fields=pdf`, { headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' } });
    const d = await r.json().catch(() => ({}));
    url = d?.pdf || d?.pdfUrl || '';
  }
  if (!url) return { url: '', buffer: null };
  try {
    const r = await fetch(url);
    if (!r.ok) return { url, buffer: null };
    return { url, buffer: Buffer.from(await r.arrayBuffer()) };
  } catch {
    return { url, buffer: null };
  }
}

/**
 * Manda la copia de la factura al correo de la tienda. Nunca tira error (solo lo deja en el log):
 * se llama sin await para no atrasar la emisión.
 */
export async function mandarCopiaFacturaTienda({ alegraId, consecutivo, cliente = '', correoCliente = '', total = 0, pdfUrl = '', origen = 'Tienda' }) {
  try {
    if (!correoConfigurado()) {
      console.warn('📧 Copia de factura a la tienda: falta SMTP_USER / SMTP_PASS');
      return false;
    }
    const num = consecutivo || alegraId || '';
    const { url, buffer } = await pdfDeAlegra(alegraId, pdfUrl);
    const asunto = `Factura ${num} · ${cliente || 'Cliente'} · ${colones(total)}`;
    const linea = (k, v) => `<tr><td style="padding:4px 12px 4px 0;color:#666">${k}</td><td style="padding:4px 0"><b>${esc(v)}</b></td></tr>`;
    const html = `
    <div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto;color:#111">
      <h2 style="margin:0 0 12px">🧾 Factura ${esc(num)}</h2>
      <table style="font-size:14px;border-collapse:collapse">
        ${linea('Origen', origen)}
        ${linea('Cliente', cliente || '—')}
        ${linea('Correo del cliente', esCorreoCliente(correoCliente) ? correoCliente : 'sin correo')}
        ${linea('Total', colones(total))}
      </table>
      ${url ? `<p style="margin:16px 0 0"><a href="${esc(url)}">Ver PDF en Alegra</a></p>` : ''}
      ${buffer ? '<p style="margin:8px 0 0;color:#555;font-size:13px">El PDF va adjunto.</p>' : ''}
    </div>`;
    const texto = `Factura ${num}\nOrigen: ${origen}\nCliente: ${cliente || '—'}\nTotal: ${colones(total)}${url ? `\nPDF: ${url}` : ''}`;
    await enviarCorreo({
      para: CORREO_COPIA_TIENDA,
      asunto,
      html,
      texto,
      adjuntos: buffer ? [{ filename: `Factura-${num}.pdf`, content: buffer, contentType: 'application/pdf' }] : [],
    });
    return true;
  } catch (e) {
    console.error(`📧 No se pudo mandar la copia de la factura ${alegraId} a la tienda:`, e.message);
    return false;
  }
}
