// utils/historialSeguro.js
// 📜 El stock ya cambió: el registro del historial no se puede perder por un corte de un segundo con la base.
import mongoose from 'mongoose';
import History from '../models/History.js';

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

/** Como History.create, pero reintenta (mismo _id: nunca queda repetido). Si no hay forma, lo deja completo en el log y devuelve null */
export async function crearHistorial(datos) {
  const doc = { _id: new mongoose.Types.ObjectId(), date: new Date(), ...datos };
  for (let i = 0; i < 4; i++) {
    try {
      return await History.create(doc);
    } catch (e) {
      if (e?.code === 11000) return History.findById(doc._id); // sí había quedado
      if (i === 3) console.error('🚨 [HISTORIAL] No se pudo guardar este movimiento:', e.message, JSON.stringify(doc));
      else await esperar(300 * (i + 1));
    }
  }
  return null;
}

const LUGARES = [['tienda', 'Tienda'], ['stock', 'Bodega 1'], ['bodega', 'Bodega 2']];
/** "Tienda: L 3, M 2 · Bodega 1: L 4 (total 9)" — para dejar escrito con cuánto se creó o se eliminó un producto */
export function resumenStock(p) {
  let total = 0;
  const partes = LUGARES.map(([campo, lugar]) => {
    const tallas = Object.entries(p?.[campo] || {}).filter(([, q]) => Number(q) > 0);
    tallas.forEach(([, q]) => { total += Number(q); });
    return tallas.length ? `${lugar}: ${tallas.map(([t, q]) => `${t} ${q}`).join(', ')}` : '';
  }).filter(Boolean);
  return partes.length ? `${partes.join(' · ')} (total ${total})` : 'sin unidades';
}
