import mongoose from 'mongoose';

// ⏰ Configuración de /empaque (un solo documento, _id 'config'): la hora de cierre del día.
// `horaCierre` = la de siempre; `dias` = { 'YYYY-MM-DD': 'HH:MM' } para un día con otra hora (se editan por día; se guardan 14 días
// porque el cierre de ayer es el inicio de hoy: lo de hoy va del cierre de ayer al cierre de hoy).
// Desde esa hora ya no se cambia nada de lo que entró antes y la página solo muestra lo que entró antes del cierre;
// lo que entra después sale al día siguiente. Hora de Costa Rica, "HH:MM".
const empaqueConfigSchema = new mongoose.Schema(
  {
    _id:        { type: String, default: 'config' },
    horaCierre: { type: String, default: '15:00' },
    dias:       { type: Map, of: String, default: {} },
    por:        { type: String, default: '' },
    at:         { type: Date },
  },
  { versionKey: false }
);

const EmpaqueConfig = mongoose.models.EmpaqueConfig || mongoose.model('EmpaqueConfig', empaqueConfigSchema);
export default EmpaqueConfig;

export const HORA_CIERRE_DEFAULT = '15:00';
export const horaValida = (h) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(h || ''));

/** 'YYYY-MM-DD' de Costa Rica */
export const ymdCR = (d = new Date()) => new Date(d.getTime() - 6 * 3600000).toISOString().slice(0, 10);

/** Fecha del cierre de HOY (Costa Rica, UTC-6 sin horario de verano) y si ya pasó */
export function corteEmpaque(hora = HORA_CIERRE_DEFAULT, ahora = new Date()) {
  const [h, m] = (horaValida(hora) ? hora : HORA_CIERRE_DEFAULT).split(':').map(Number);
  const cr = new Date(ahora.getTime() - 6 * 3600000); // reloj de CR en campos UTC
  const corte = new Date(Date.UTC(cr.getUTCFullYear(), cr.getUTCMonth(), cr.getUTCDate(), h + 6, m));
  return { corte, cerrado: ahora >= corte };
}

/* 📅 FIN DE SEMANA: los días de EMPAQUE_DIAS_SIN_CIERRE (por defecto sábado y domingo: "6,0"; 0 = domingo) no tienen cierre.
   El viernes cierra a su hora y la tanda que abre sigue hasta el cierre del lunes (el sábado se empaca lo que haya).
   Si a un día sin cierre le ponen una hora "Solo hoy", ese día sí cierra. */
export const DIAS_SIN_CIERRE = (process.env.EMPAQUE_DIAS_SIN_CIERRE ?? '6,0')
  .split(',').map((n) => parseInt(n, 10)).filter((n) => n >= 0 && n <= 6);
export const diaSemana = (ymd) => new Date(`${ymd}T12:00:00Z`).getUTCDay();
export const ymdMas = (ymd, n) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
/** Fecha del cierre de un día ('YYYY-MM-DD') a la hora dada (Costa Rica, UTC-6) */
export const corteDeDia = (ymd, hora) => {
  const [y, mo, d] = ymd.split('-').map(Number);
  const [h, m] = (horaValida(hora) ? hora : HORA_CIERRE_DEFAULT).split(':').map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h + 6, m));
};
export const tieneCierre = (ymd, dias = {}) => horaValida(dias[ymd]) || !DIAS_SIN_CIERRE.includes(diaSemana(ymd));
const horaDe = (ymd, dias, normal) => (horaValida(dias[ymd]) ? dias[ymd] : normal);
/** ⏪ Último día con cierre ANTES de ymd */
export function cierreAntes(ymd, dias, normal) {
  let d = ymdMas(ymd, -1);
  for (let i = 0; i < 7 && !tieneCierre(d, dias); i++) d = ymdMas(d, -1);
  return { dia: d, hora: horaDe(d, dias, normal) };
}
/** ⏩ Primer día con cierre DESDE ymd (ese mismo si cierra) */
export function cierreDesde(ymd, dias, normal) {
  let d = ymd;
  for (let i = 0; i < 7 && !tieneCierre(d, dias); i++) d = ymdMas(d, 1);
  return { dia: d, hora: horaDe(d, dias, normal) };
}

export async function leerConfigEmpaque() {
  const c = await EmpaqueConfig.findById('config').lean();
  const horaNormal = horaValida(c?.horaCierre) ? c.horaCierre : HORA_CIERRE_DEFAULT;
  const hoy = ymdCR();
  const dias = c?.dias || {};
  const horaHoy = horaValida(dias[hoy]) ? dias[hoy] : null;
  const horaCierre = horaHoy || horaNormal; // la que manda hoy (si hoy cierra)
  const hoyCierra = tieneCierre(hoy, dias);
  // ⏪ Cierre anterior (ayer, o el viernes si hoy es sábado/domingo/lunes) = desde dónde arranca lo de hoy
  const anterior = cierreAntes(hoy, dias, horaNormal);
  // ⏩ Próximo cierre (hoy, o el lunes si hoy no cierra)
  const proximo = cierreDesde(hoy, dias, horaNormal);
  const corte = corteDeDia(proximo.dia, proximo.hora);
  const cerrado = hoyCierra && new Date() >= corte;
  // 🪟 Inicio de la tanda que está abierta ahora: antes del cierre = cierre anterior; pasado el cierre = cierre de hoy
  const inicio = cerrado ? corte : corteDeDia(anterior.dia, anterior.hora);
  const diasLimpios = Object.fromEntries(Object.entries(dias).filter(([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && horaValida(v)));
  return {
    hoy, horaCierre, horaNormal, horaAyer: anterior.hora, diaAnterior: anterior.dia, cambiadaHoy: Boolean(horaHoy), por: c?.por || '', at: c?.at || null,
    corte, cerrado, inicio, hoyCierra, proximoCierre: proximo.dia, horaProximo: proximo.hora, diasSinCierre: DIAS_SIN_CIERRE,
    dias: diasLimpios, empacadores: empacadoresEmpaque(),
  };
}

/** 🧑‍🔧 Empacadores (EMPAQUE_EMPACADORES, separados por coma; por defecto Ulises y Johan) */
export function empacadoresEmpaque() {
  return (process.env.EMPAQUE_EMPACADORES || 'Ulises,Johan').split(',').map((x) => x.trim()).filter(Boolean);
}
