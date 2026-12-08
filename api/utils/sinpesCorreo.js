// utils/sinpesCorreo.js
// 💸 Lee los SINPE de BCR ("SINPEMOVIL - Notificación de transacción realizada", BCR Mensajero) y los guarda en Sinpe.
// BCR manda las notificaciones DIRECTO a un Gmail (desde dic-2026: guiaschemasporter@gmail.com) y el
// backend las lee por IMAP con una contraseña de aplicación de Google.
//   SINPES_GMAIL_USER   → el Gmail que recibe los correos de BCR
//   SINPES_GMAIL_PASS   → contraseña de aplicación de ese Gmail (myaccount.google.com/apppasswords)
//   SINPES_GMAIL_CARPETA (opcional) → leer solo esa etiqueta. Sin ella se buscan los correos de
//     bancobcr.com en "Todos" (All Mail): funciona sin filtros ni etiquetas en Gmail.
//   SINPES_DOMINIOS (opcional, "bancobcr.com") → dominios de BCR aceptados como remitente, separados por coma.
// (Outlook.com no deja leer por IMAP con contraseña y Azure no deja registrar apps a cuentas personales.)
// 🔒 Solo se guardan los correos que de verdad mandó BCR: remitente exacto de bancobcr.com Y firma
//    DKIM/DMARC aprobada según la revisión que hace Gmail al recibirlo (ver verificarRemitenteBcr).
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

/* ===================== 🔒 ¿De verdad lo mandó BCR? ===================== */
const dominiosBcr = () => (process.env.SINPES_DOMINIOS || 'bancobcr.com')
  .split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
// "bancobcr.com" o un subdominio real ("x.bancobcr.com"); NO "bancobcr.com.estafa.net" ni "falsobancobcr.com"
const esDominioBcr = (d) => {
  const dom = String(d || '').toLowerCase().trim().replace(/^.*@/, '').replace(/[>.]+$/, '');
  return Boolean(dom) && dominiosBcr().some((b) => dom === b || dom.endsWith(`.${b}`));
};

/** Encabezados crudos del correo, en orden y "desdoblados" (las líneas que siguen con espacio se pegan). */
function encabezadosCrudos(source) {
  const raw = Buffer.isBuffer(source) ? source.toString('latin1') : String(source || '');
  const fin = raw.search(/\r?\n\r?\n/);
  return (fin === -1 ? raw : raw.slice(0, fin)).replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/);
}

/**
 * Revisa que el correo lo haya mandado BCR de verdad:
 *  1. El remitente (From) es exactamente de bancobcr.com (o subdominio).
 *  2. El PRIMER encabezado Authentication-Results es el de Gmail (mx.google.com). Gmail lo pone arriba de
 *     todo al recibir; cualquier otro que venga más abajo lo pudo escribir el que mandó el correo → se ignora.
 *  3. En esa revisión de Gmail: dmarc=pass con header.from de BCR, o dkim=pass firmado por un dominio de BCR.
 * Devuelve { ok, motivo }.
 */
export function verificarRemitenteBcr(source, from) {
  const correo = String(from?.value?.[0]?.address || '').toLowerCase().trim();
  if (!esDominioBcr(correo.split('@')[1])) return { ok: false, motivo: `remitente ${correo || 'desconocido'} no es de BCR` };

  const auth = encabezadosCrudos(source).find((l) => /^authentication-results:/i.test(l));
  if (!auth) return { ok: false, motivo: 'no trae la revisión de Gmail (Authentication-Results)' };
  const valor = auth.replace(/^authentication-results:\s*/i, '');
  if (!/^mx\.google\.com\s*;/i.test(valor)) return { ok: false, motivo: 'la revisión de firma no es de Gmail' };

  const firmado = valor.split(';').slice(1).map((p) => p.trim()).some((p) => {
    const dmarc = p.match(/^dmarc=pass\b.*?\bheader\.from=([^\s;]+)/i);
    if (dmarc) return esDominioBcr(dmarc[1]);
    const dkim = p.match(/^dkim=pass\b.*?\bheader\.[id]=([^\s;]+)/i);
    if (dkim) return esDominioBcr(dkim[1]);
    return false;
  });
  return firmado ? { ok: true, motivo: '' } : { ok: false, motivo: 'no viene firmado por BCR (DKIM/DMARC)' };
}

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
      // 🔒 SINPE guardados por código viejo (sin el campo verificado): se vuelven a leer los 8 días y se reemplazan.
      //    Los recuperados a mano llevan verificado: false explícito y NO se tocan (no están en este Gmail).
      const hayViejos = Boolean(await Sinpe.exists({ verificado: { $exists: false } }));
      const lock = await client.getMailboxLock(buzon);
      let nuevos = 0;
      let rechazo = null;
      try {
        // Solo lo reciente (con 2 días de colchón); la primera vez, toda la etiqueta
        // (nunca más atrás que la retención, para no revivir los que ya se borraron)
        const limite = limiteRetencion();
        const desde = !todo && !hayViejos && estado?.ultimoSync ? new Date(new Date(estado.ultimoSync).getTime() - 2 * 86400000) : limite;
        const busqueda = { since: desde > limite ? desde : limite };
        if (soloBcr) busqueda.from = 'bancobcr.com';
        const ops = [];
        for await (const msg of client.fetch(busqueda, { uid: true, source: true, internalDate: true }, { uid: true })) {
          try {
            const mail = await simpleParser(msg.source);
            const texto = mail.text || htmlATexto(mail.html);
            const s = leerCorreoSinpe(texto, msg.internalDate || mail.date);
            if (!s || s.fecha < limite) continue;
            // 🔒 Parece SINPE: ¿lo mandó BCR de verdad? (siempre, con o sin SINPES_GMAIL_CARPETA)
            const v = verificarRemitenteBcr(msg.source, mail.from);
            if (!v.ok) {
              const recibido = msg.internalDate || mail.date || new Date();
              const texto = `Ref. ${s.referencia} · ₡${Number(s.monto).toLocaleString('de-DE')} · ${s.nombre || 'sin nombre'} — ${v.motivo}`;
              console.warn(`🚨 SINPEs: correo descartado (no lo mandó BCR): ${texto} · From: ${mail.from?.text || '?'}`);
              if (!rechazo || recibido > rechazo.at) rechazo = { texto, at: new Date(recibido) };
              continue;
            }
            ops.push({
              updateOne: {
                filter: { referencia: s.referencia },
                update: { $setOnInsert: { ...s, verificado: true, correoId: String(mail.messageId || msg.uid) } }, // 👈 nunca pisa lo guardado
                upsert: true,
              },
            });
          } catch { /* correo raro: se salta */ }
        }
        // 🔒 Ya se leyó todo bien: ahora sí se borran los guardados sin verificar (antes de volver a meterlos)
        if (hayViejos) {
          const r = await Sinpe.deleteMany({ verificado: { $exists: false } });
          if (r.deletedCount) console.log(`🔒 SINPEs: ${r.deletedCount} SINPE(s) sin verificar reemplazado(s) por la lectura con revisión de firma`);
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
      const cambios = { ultimoSync: new Date(), ultimoError: '' };
      if (rechazo && (!estado?.ultimoRechazoAt || rechazo.at > new Date(estado.ultimoRechazoAt))) {
        cambios.ultimoRechazo = rechazo.texto;
        cambios.ultimoRechazoAt = rechazo.at; // 👈 fecha del correo, no de la lectura (se relee 2 días)
      }
      await SinpesEstado.updateOne({ clave: 'sinpes' }, cambios, { upsert: true });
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
