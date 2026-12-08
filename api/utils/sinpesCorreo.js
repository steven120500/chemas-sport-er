// utils/sinpesCorreo.js
// 💸 Lee los SINPE de BCR ("SINPEMOVIL - Notificación de transacción realizada", BCR Mensajero) y los guarda en Sinpe.
// BCR manda las notificaciones DIRECTO a un Gmail (desde dic-2026: guiaschemasporter@gmail.com) y el
// backend las lee por IMAP con una contraseña de aplicación de Google.
//   SINPES_GMAIL_USER   → el Gmail que recibe los correos de BCR
//   SINPES_GMAIL_PASS   → contraseña de aplicación de ese Gmail (myaccount.google.com/apppasswords)
//   SINPES_GMAIL_CARPETA (opcional) → leer solo esa etiqueta. Sin ella se buscan los correos de
//     bancobcr.com en "Todos" (All Mail): funciona sin filtros ni etiquetas en Gmail.
// (Outlook.com no deja leer por IMAP con contraseña y Azure no deja registrar apps a cuentas personales.)
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import Sinpe, { SinpesEstado } from '../models/Sinpe.js';

const MIN_SYNC = 3; // cada cuántos minutos se revisa el correo
// 🧹 Solo se guardan los SINPE de los últimos N días (por defecto 8): los viejos se borran solos y no se vuelven a leer
export const diasRetencion = () => {
  const n = parseInt(process.env.SINPES_RETENCION_DIAS || '8', 10);
  return Number.isFinite(n) && n >= 1 ? n : 8;
};
const limiteRetencion = () => new Date(Date.now() - diasRetencion() * 86400000);
const CARPETA = () => (process.env.SINPES_GMAIL_CARPETA || '').trim();

export const correoConfigurado = () => Boolean(process.env.SINPES_GMAIL_USER && process.env.SINPES_GMAIL_PASS);
export const cuentaCorreo = () => process.env.SINPES_GMAIL_USER || '';

const htmlATexto = (html) => String(html || '')
  .replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d)[^>]*>/gi, '\n')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
  .replace(/[ \t]+/g, ' ');

/* ===================== 🧾 Lectura del correo ===================== */
const limpiar = (s) => String(s || '').replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();

function montoDe(txt) {
  let s = String(txt || '').trim();
  if (/,\d{2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.'); // 15.000,00
  else s = s.replace(/,/g, '');                                      // 15,000.00
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

/** Saca los datos del texto del correo de BCR. Devuelve null si no es una notificación de SINPE. */
export function leerCorreoSinpe(texto, recibido) {
  const t = String(texto || '').replace(/\r/g, '');
  const campo = (re) => (t.match(re)?.[1] || '').trim();
  const referencia = campo(/referencia:\s*([0-9]{6,})/i);
  if (!referencia) return null;
  const hasta = '(?=\\n|Tel[eé]fono origen|Nombre cliente|Entidad origen|Monto:|Motivo:|Esta transacci|$)';
  const telefono = campo(new RegExp(`Tel[eé]fono origen:\\s*(.*?)${hasta}`, 'i'));
  const nombre = campo(new RegExp(`Nombre cliente origen:\\s*(.*?)${hasta}`, 'i'));
  const banco = campo(new RegExp(`Entidad origen:\\s*(.*?)${hasta}`, 'i'));
  const monto = montoDe(campo(/Monto:\s*([\d.,]+)/i));
  const motivo = campo(new RegExp(`Motivo:\\s*(.*?)${hasta}`, 'i'));

  // "Esta transacción fue realizada el 08/12/2026 a las 12:33 PM" (hora de Costa Rica)
  let fecha = recibido ? new Date(recibido) : new Date();
  const f = t.match(/realizada el\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*a las\s*(\d{1,2}):(\d{2})\s*([AP])\.?\s*M/i);
  if (f) {
    let h = Number(f[4]) % 12;
    if (f[6].toUpperCase() === 'P') h += 12;
    const iso = `${f[3]}-${f[2].padStart(2, '0')}-${f[1].padStart(2, '0')}T${String(h).padStart(2, '0')}:${f[5]}:00-06:00`;
    const d = new Date(iso);
    if (!Number.isNaN(d.getTime())) fecha = d;
  }
  const fechaYMD = fecha.toLocaleDateString('en-CA', { timeZone: 'America/Costa_Rica' });

  return {
    referencia,
    telefono: telefono === '0' ? '' : limpiar(telefono),
    nombre: limpiar(nombre),
    banco: limpiar(banco),
    monto,
    motivo: limpiar(motivo),
    fecha,
    fechaYMD,
  };
}

/* ===================== 🧹 Borrado automático ===================== */
export async function borrarViejos() {
  try {
    const r = await Sinpe.deleteMany({ fecha: { $lt: limiteRetencion() } });
    if (r.deletedCount) console.log(`🧹 SINPEs: ${r.deletedCount} SINPE(s) de hace más de ${diasRetencion()} días borrado(s)`);
  } catch (err) {
    console.error('🧹 SINPEs: error borrando los viejos:', err?.message || err);
  }
}

/* ===================== 🔄 Sincronizar ===================== */
let sincronizando = null;

/** Trae los correos nuevos de la etiqueta y los guarda. Devuelve cuántos SINPE nuevos entraron. */
export function sincronizarSinpes({ todo = false } = {}) {
  if (sincronizando) return sincronizando;
  sincronizando = (async () => {
    if (!correoConfigurado()) return { nuevos: 0, conectado: false };
    const estado = await SinpesEstado.findOne({ clave: 'sinpes' }).lean();
    const client = new ImapFlow({
      host: 'imap.gmail.com',
      port: 993,
      secure: true,
      auth: { user: process.env.SINPES_GMAIL_USER, pass: String(process.env.SINPES_GMAIL_PASS).replace(/\s+/g, '') },
      logger: false,
    });
    client.on('error', () => {}); // 👈 que un corte de conexión no tumbe el servidor
    try {
      await client.connect();
      // 📂 "Todos" (All Mail) filtrando por remitente de BCR; o la etiqueta de SINPES_GMAIL_CARPETA si la pusieron
      const carpetas = await client.list();
      const etiqueta = CARPETA() && carpetas.find((m) => m.path.toLowerCase() === CARPETA().toLowerCase());
      const todos = carpetas.find((m) => m.specialUse === '\\All');
      const buzon = etiqueta?.path || todos?.path || 'INBOX';
      const soloBcr = !etiqueta;
      const lock = await client.getMailboxLock(buzon);
      let nuevos = 0;
      try {
        // Solo lo reciente (con 2 días de colchón); la primera vez, toda la etiqueta
        // (nunca más atrás que la retención, para no revivir los que ya se borraron)
        const limite = limiteRetencion();
        const desde = !todo && estado?.ultimoSync ? new Date(new Date(estado.ultimoSync).getTime() - 2 * 86400000) : limite;
        const busqueda = { since: desde > limite ? desde : limite };
        if (soloBcr) busqueda.from = 'bancobcr.com';
        const ops = [];
        for await (const msg of client.fetch(busqueda, { uid: true, source: true, internalDate: true }, { uid: true })) {
          try {
            const mail = await simpleParser(msg.source);
            const texto = mail.text || htmlATexto(mail.html);
            const s = leerCorreoSinpe(texto, msg.internalDate || mail.date);
            if (!s || s.fecha < limite) continue;
            ops.push({
              updateOne: {
                filter: { referencia: s.referencia },
                update: { $setOnInsert: { ...s, correoId: String(mail.messageId || msg.uid) } }, // 👈 nunca pisa lo guardado
                upsert: true,
              },
            });
          } catch { /* correo raro: se salta */ }
        }
        if (ops.length) {
          const res = await Sinpe.bulkWrite(ops, { ordered: false });
          nuevos = res.upsertedCount || 0;
        }
      } finally {
        lock.release();
      }
      await client.logout().catch(() => {});
      await borrarViejos();
      await SinpesEstado.updateOne({ clave: 'sinpes' }, { ultimoSync: new Date(), ultimoError: '' }, { upsert: true });
      if (nuevos) console.log(`💸 SINPEs: ${nuevos} nuevo(s) desde Gmail`);
      return { nuevos, conectado: true };
    } catch (err) {
      client.close?.();
      const msg = err?.authenticationFailed || /auth/i.test(err?.responseText || '')
        ? 'Gmail rechazó la contraseña de aplicación (SINPES_GMAIL_PASS).'
        : (err?.responseText || err?.message || 'Error leyendo Gmail');
      await SinpesEstado.updateOne({ clave: 'sinpes' }, { ultimoError: msg }, { upsert: true }).catch(() => {});
      console.error('💸 SINPEs: error sincronizando:', msg);
      throw new Error(msg);
    }
  })().finally(() => { sincronizando = null; });
  return sincronizando;
}

/** Al arrancar y cada MIN_SYNC minutos (si el Gmail está configurado). */
export function programarSyncSinpes() {
  if (!correoConfigurado()) {
    console.log('💸 SINPEs: sin SINPES_GMAIL_USER / SINPES_GMAIL_PASS, no se leen los correos');
    return;
  }
  const correr = () => sincronizarSinpes().catch(() => {});
  setTimeout(correr, 15000).unref?.();
  setInterval(correr, MIN_SYNC * 60 * 1000).unref?.();
}
