// utils/sinpesOutlook.js
// 💸 Lee los correos "SINPEMOVIL - Notificación de transacción" (BCR Mensajero) de la carpeta
// "SINPES BCR" de Outlook (chemasport__er@outlook.com) con Microsoft Graph y los guarda en Sinpe.
//
// Conexión: Outlook.com ya no deja entrar por IMAP con contraseña, así que se usa OAuth de Microsoft:
//  1. App registrada en portal.azure.com (cuentas personales de Microsoft, "Allow public client flows" = Sí,
//     permiso delegado Mail.Read). Su "Application (client) ID" va en MS_CLIENT_ID.
//  2. El súper usuario toca "Conectar Outlook" en /sinpes → sale un código → lo pone en microsoft.com/link
//     entrando con la cuenta de la tienda. El refresh token queda en la BD (OutlookCuenta) y se renueva solo.
import axios from 'axios';
import Sinpe, { OutlookCuenta } from '../models/Sinpe.js';

const AUTH = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const SCOPE = 'offline_access Mail.Read User.Read';
const CARPETA = () => process.env.SINPES_CARPETA || 'SINPES BCR';
const MIN_SYNC = 3; // cada cuántos minutos se revisa la carpeta

export const outlookConfigurado = () => Boolean(process.env.MS_CLIENT_ID);

const form = (obj) => new URLSearchParams(obj).toString();
const postForm = (url, data) =>
  axios.post(url, form(data), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 20000 });

/* ===================== 🔑 Conexión (device code) ===================== */
// Estado en memoria del intento de conexión en curso (uno a la vez)
let conexion = null; // { userCode, verificationUri, expiraAt, estado: 'esperando'|'listo'|'error', error }

export function estadoConexion() {
  if (!conexion) return null;
  const { userCode, verificationUri, expiraAt, estado, error } = conexion;
  return { userCode, verificationUri, expiraAt, estado, error };
}

export async function iniciarConexion(porUsuario) {
  if (!outlookConfigurado()) throw new Error('Falta MS_CLIENT_ID en el servidor.');
  const { data } = await postForm(`${AUTH}/devicecode`, { client_id: process.env.MS_CLIENT_ID, scope: SCOPE });
  const intento = {
    userCode: data.user_code,
    verificationUri: data.verification_uri || 'https://microsoft.com/link',
    expiraAt: new Date(Date.now() + (data.expires_in || 900) * 1000),
    estado: 'esperando',
    error: '',
  };
  conexion = intento;
  esperarToken(intento, data.device_code, Math.max(5, data.interval || 5), porUsuario); // 👈 en segundo plano
  return estadoConexion();
}

async function esperarToken(intento, deviceCode, intervalo, porUsuario) {
  while (conexion === intento && intento.estado === 'esperando') {
    await new Promise((r) => setTimeout(r, intervalo * 1000));
    if (Date.now() > intento.expiraAt.getTime()) {
      intento.estado = 'error';
      intento.error = 'El código venció. Tocá "Conectar Outlook" otra vez.';
      return;
    }
    try {
      const { data } = await postForm(`${AUTH}/token`, {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        client_id: process.env.MS_CLIENT_ID,
        device_code: deviceCode,
      });
      let cuenta = '';
      try {
        const me = await axios.get(`${GRAPH}/me`, { headers: { Authorization: `Bearer ${data.access_token}` }, timeout: 15000 });
        cuenta = me.data?.mail || me.data?.userPrincipalName || '';
      } catch { /* no importa */ }
      await OutlookCuenta.findOneAndUpdate(
        { clave: 'sinpes' },
        { refreshToken: data.refresh_token, cuenta, conectadoPor: porUsuario || '', conectadoAt: new Date(), ultimoError: '' },
        { upsert: true }
      );
      tokenCache = { token: data.access_token, vence: Date.now() + (data.expires_in - 120) * 1000 };
      intento.estado = 'listo';
      console.log(`💸 SINPEs: Outlook conectado (${cuenta || 'cuenta sin nombre'})`);
      sincronizarSinpes().catch(() => {});
      return;
    } catch (err) {
      const code = err?.response?.data?.error;
      if (code === 'authorization_pending') continue;
      if (code === 'slow_down') { intervalo += 5; continue; }
      intento.estado = 'error';
      intento.error = code === 'authorization_declined' ? 'Se canceló el inicio de sesión.'
        : code === 'expired_token' ? 'El código venció. Tocá "Conectar Outlook" otra vez.'
          : (err?.response?.data?.error_description || err.message || 'No se pudo conectar.');
      return;
    }
  }
}

export async function desconectar() {
  conexion = null;
  tokenCache = null;
  await OutlookCuenta.deleteOne({ clave: 'sinpes' });
}

/* ===================== 🎫 Access token ===================== */
let tokenCache = null; // { token, vence }

async function accessToken() {
  if (tokenCache && Date.now() < tokenCache.vence) return tokenCache.token;
  const cta = await OutlookCuenta.findOne({ clave: 'sinpes' });
  if (!cta?.refreshToken) throw new Error('Outlook no está conectado.');
  try {
    const { data } = await postForm(`${AUTH}/token`, {
      grant_type: 'refresh_token',
      client_id: process.env.MS_CLIENT_ID,
      refresh_token: cta.refreshToken,
      scope: SCOPE,
    });
    // 🔁 Microsoft rota el refresh token: guardar siempre el nuevo
    if (data.refresh_token && data.refresh_token !== cta.refreshToken) {
      cta.refreshToken = data.refresh_token;
      await cta.save();
    }
    tokenCache = { token: data.access_token, vence: Date.now() + (data.expires_in - 120) * 1000 };
    return tokenCache.token;
  } catch (err) {
    const code = err?.response?.data?.error;
    if (code === 'invalid_grant') {
      // Se venció o se revocó el permiso: hay que volver a conectar
      cta.refreshToken = '';
      cta.ultimoError = 'Se perdió la conexión con Outlook. Volvé a tocar "Conectar Outlook".';
      await cta.save();
    }
    throw new Error(err?.response?.data?.error_description || err.message);
  }
}

const graph = async (url, extra = {}) => {
  const token = await accessToken();
  const { data } = await axios.get(url.startsWith('http') ? url : `${GRAPH}${url}`, {
    headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.body-content-type="text"', ...extra },
    timeout: 30000,
  });
  return data;
};

/* ===================== 📂 Carpeta ===================== */
let carpetaId = null;

async function idCarpeta() {
  if (carpetaId) return carpetaId;
  const nombre = CARPETA();
  const filtro = encodeURIComponent(`displayName eq '${nombre.replace(/'/g, "''")}'`);
  // Primero entre las carpetas de primer nivel (donde está "SINPES BCR"), luego dentro de la bandeja de entrada
  for (const base of ['/me/mailFolders', '/me/mailFolders/inbox/childFolders']) {
    const r = await graph(`${base}?$filter=${filtro}&$select=id,displayName,totalItemCount&$top=10`);
    const exacta = (r.value || []).find((f) => f.displayName === nombre) || (r.value || [])[0];
    if (exacta) {
      carpetaId = exacta.id;
      return carpetaId;
    }
  }
  throw new Error(`No encontré la carpeta "${nombre}" en Outlook.`);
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

/* ===================== 🔄 Sincronizar ===================== */
let sincronizando = null;

/** Trae los correos nuevos de la carpeta y los guarda. Devuelve cuántos SINPE nuevos entraron. */
export function sincronizarSinpes({ todo = false } = {}) {
  if (sincronizando) return sincronizando;
  sincronizando = (async () => {
    const cta = await OutlookCuenta.findOne({ clave: 'sinpes' }).lean();
    if (!outlookConfigurado() || !cta?.refreshToken) return { nuevos: 0, conectado: false };
    try {
      const id = await idCarpeta();
      const params = new URLSearchParams({
        $select: 'id,subject,receivedDateTime,body',
        $orderby: 'receivedDateTime desc',
        $top: '50',
      });
      // Solo lo reciente (con 2 días de colchón); la primera vez, toda la carpeta
      if (!todo && cta.ultimoSync) {
        const desde = new Date(new Date(cta.ultimoSync).getTime() - 2 * 86400000).toISOString();
        params.set('$filter', `receivedDateTime ge ${desde}`);
      }
      let url = `/me/mailFolders/${id}/messages?${params}`;
      let nuevos = 0;
      let leidos = 0;
      while (url && leidos < 5000) {
        const r = await graph(url);
        const lote = r.value || [];
        leidos += lote.length;
        const ops = [];
        for (const m of lote) {
          const s = leerCorreoSinpe(m.body?.content, m.receivedDateTime);
          if (!s) continue;
          ops.push({
            updateOne: {
              filter: { referencia: s.referencia },
              update: { $setOnInsert: { ...s, graphId: m.id } }, // 👈 nunca pisa lo ya guardado (ni el "usado")
              upsert: true,
            },
          });
        }
        if (ops.length) {
          const res = await Sinpe.bulkWrite(ops, { ordered: false });
          nuevos += res.upsertedCount || 0;
        }
        url = r['@odata.nextLink'] || null;
      }
      await OutlookCuenta.updateOne({ clave: 'sinpes' }, { ultimoSync: new Date(), ultimoError: '' });
      if (nuevos) console.log(`💸 SINPEs: ${nuevos} nuevo(s) desde Outlook`);
      return { nuevos, conectado: true };
    } catch (err) {
      carpetaId = null;
      const msg = err?.response?.data?.error?.message || err.message || 'Error leyendo Outlook';
      await OutlookCuenta.updateOne({ clave: 'sinpes' }, { ultimoError: msg }).catch(() => {});
      console.error('💸 SINPEs: error sincronizando:', msg);
      throw new Error(msg);
    }
  })().finally(() => { sincronizando = null; });
  return sincronizando;
}

/** Al arrancar y cada MIN_SYNC minutos (si Outlook está conectado). */
export function programarSyncSinpes() {
  if (!outlookConfigurado()) {
    console.log('💸 SINPEs: sin MS_CLIENT_ID, no se leen los correos de Outlook');
    return;
  }
  const correr = () => sincronizarSinpes().catch(() => {});
  setTimeout(correr, 15000).unref?.();
  setInterval(correr, MIN_SYNC * 60 * 1000).unref?.();
}
