// utils/guiaAsignada.js
// 🔒 Una guía ya asignada a un empaque no se vuelve a asignar (ver models/GuiaAsignada.js).
//    Si se quita del empaque (✕, cambio de entrega, guía reemplazada o empaque eliminado) queda libre otra vez.
import Empaque from '../models/Empaque.js';
import GuiaAsignada from '../models/GuiaAsignada.js';

const claveDe = (tipo, numero) => `${tipo}:${String(numero).trim()}`;
const conControl = (g) => Boolean(g?.numero && ['Mensajero', 'Correos'].includes(g.tipo) && !g.pdf?.id); // 📄 los PDF externos no llevan número propio

/** ¿A cuál empaque está asignada? { empaqueId, empaque, cliente } o null */
export async function guiaAsignadaA(tipo, numero) {
  const g = await GuiaAsignada.findById(claveDe(tipo, numero)).lean();
  if (g) return { empaqueId: g.empaqueId, empaque: g.empaque, cliente: g.cliente };
  // 👈 Las pegadas antes de este control y las de ventas web solo están en el empaque
  const e = await Empaque.findOne({ 'guia.numero': String(numero).trim(), 'guia.tipo': tipo, 'guia.pdf.id': { $exists: false } }, { numero: 1, cliente: 1 }).lean();
  return e ? { empaqueId: String(e._id), empaque: e.numero, cliente: e.cliente } : null;
}

export const textoYaAsignada = (numero, a) =>
  `La guía ${numero} ya se asignó al empaque #${a.empaque}${a.cliente ? ` · ${a.cliente}` : ''}. No se puede volver a usar.`;

/** Aparta la guía para este empaque. Devuelve true si quedó apartada ahora, false si ya era de él; 409 si es de otro. */
export async function asignarGuia(tipo, numero, e, por = '') {
  const deOtro = (a) => a && a.empaqueId !== String(e._id);
  const actual = await guiaAsignadaA(tipo, numero);
  if (deOtro(actual)) throw Object.assign(new Error(textoYaAsignada(numero, actual)), { status: 409 });
  try {
    await GuiaAsignada.create({ _id: claveDe(tipo, numero), empaqueId: String(e._id), empaque: e.numero, cliente: e.cliente, por });
    return true;
  } catch (err) {
    if (err?.code !== 11000) throw err;
    const a = await guiaAsignadaA(tipo, numero); // otra persona la asignó en el mismo instante
    if (deOtro(a)) throw Object.assign(new Error(textoYaAsignada(numero, a)), { status: 409 });
    return false;
  }
}

/** La guía se quitó de ese empaque: queda libre */
export async function soltarGuia(guia, empaqueId) {
  if (!conControl(guia)) return;
  await GuiaAsignada.deleteOne({ _id: claveDe(guia.tipo, guia.numero), empaqueId: String(empaqueId) })
    .catch((err) => console.warn('🔒 No se pudo soltar la guía:', err.message));
}

/** 🧹 Antes de borrar empaques viejos: sus guías ya se usaron, quedan anotadas para que no se reutilicen */
export async function anotarGuiasUsadas(filtro) {
  const lista = await Empaque.find({ ...filtro, 'guia.numero': { $exists: true } }, { numero: 1, cliente: 1, 'guia.tipo': 1, 'guia.numero': 1, 'guia.por': 1, 'guia.pdf': 1 }).lean();
  const ops = lista.filter((e) => conControl(e.guia)).map((e) => ({
    updateOne: {
      filter: { _id: claveDe(e.guia.tipo, e.guia.numero) },
      update: { $setOnInsert: { empaqueId: String(e._id), empaque: e.numero, cliente: e.cliente || '', por: e.guia.por || '' } },
      upsert: true,
    },
  }));
  if (ops.length) await GuiaAsignada.bulkWrite(ops, { ordered: false });
}
