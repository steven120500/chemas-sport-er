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

export async function leerConfigEmpaque() {
  const c = await EmpaqueConfig.findById('config').lean();
  const horaNormal = horaValida(c?.horaCierre) ? c.horaCierre : HORA_CIERRE_DEFAULT;
  const hoy = ymdCR();
  const dias = c?.dias || {};
  const horaHoy = horaValida(dias[hoy]) ? dias[hoy] : null;
  const horaCierre = horaHoy || horaNormal; // la que manda hoy
  // ⏪ Cierre de AYER = desde dónde arranca lo de hoy (si ayer tuvo otra hora, se usa esa)
  const ayer = ymdCR(new Date(Date.now() - 24 * 3600000));
  const horaAyer = horaValida(dias[ayer]) ? dias[ayer] : horaNormal;
  const { corte, cerrado } = corteEmpaque(horaCierre);
  // 🪟 Inicio de la tanda que está abierta ahora: antes del cierre = cierre de ayer; pasado el cierre = cierre de hoy
  const inicio = cerrado ? corte : corteEmpaque(horaAyer, new Date(Date.now() - 24 * 3600000)).corte;
  const diasLimpios = Object.fromEntries(Object.entries(dias).filter(([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && horaValida(v)));
  return {
    hoy, horaCierre, horaNormal, horaAyer, cambiadaHoy: Boolean(horaHoy), por: c?.por || '', at: c?.at || null,
    corte, cerrado, inicio, dias: diasLimpios, empacadores: empacadoresEmpaque(),
  };
}

/** 🧑‍🔧 Empacadores (EMPAQUE_EMPACADORES, separados por coma; por defecto Ulises y Johan) */
export function empacadoresEmpaque() {
  return (process.env.EMPAQUE_EMPACADORES || 'Ulises,Johan').split(',').map((x) => x.trim()).filter(Boolean);
}
