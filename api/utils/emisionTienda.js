import { randomUUID } from 'crypto';
import EmisionTienda from '../models/EmisionTienda.js';
import TiendaFactura from '../models/TiendaFactura.js';

const VIEJA_MS = 3 * 60 * 1000;          // un "enviando" más viejo que esto se quedó a medias (se cayó el servidor)
const CLAVE_MS = 23 * 60 * 60 * 1000;    // Alegra recuerda la clave 24 h
// 📅 Día de hoy en Costa Rica (el servidor corre en UTC: después de las 6 pm ya sería "mañana")
const hoyCR = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Costa_Rica' }).format(new Date());
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Aparta la venta antes de facturarla.
 * → { candado }  se puede emitir (candado null si el frontend es viejo y no manda ventaId: todo como antes)
 * → { factura }  ya se había emitido: devolver esa misma
 * → { error }    no se puede emitir ahora (409)
 */
export async function apartarEmision(ventaId, { esperaMs = 45000, pasoMs = 1000 } = {}) {
  const id = typeof ventaId === 'string' ? ventaId.trim().slice(0, 100) : '';
  if (!id) return { candado: null };

  const limite = Date.now() + esperaMs;
  for (;;) {
    try {
      const nuevo = await EmisionTienda.create({
        _id: id, clave: randomUUID(), fecha: hoyCR(),
      });
      return { candado: nuevo.toObject() };
    } catch (e) {
      if (e?.code !== 11000) throw e;
    }

    const previo = await EmisionTienda.findById(id).lean();
    if (!previo) continue; // se soltó en este instante: se intenta de nuevo

    if (previo.estado === 'lista') {
      const factura = await TiendaFactura.findById(previo.facturaId).lean();
      if (factura) return { factura };
      return { error: `Esta venta ya se había emitido (#${previo.consecutivo}) y después se anuló. Quitala de la lista; si hay que cobrarla otra vez, registrala de nuevo.` };
    }

    const edad = Date.now() - new Date(previo.at).getTime();
    if (previo.estado === 'facturada' && edad > VIEJA_MS) {
      return { error: `Esta venta ya tiene factura en Alegra (#${previo.consecutivo}) pero no se terminó de guardar. No la emitas de nuevo: revisá el stock y avisale al administrador.` };
    }

    if (previo.estado === 'reintentar' || (previo.estado === 'enviando' && edad > VIEJA_MS)) {
      if (Date.now() - new Date(previo.creadaAt).getTime() > CLAVE_MS) {
        return { error: 'Esta venta quedó a medias hace más de un día. Revisá en Alegra si la factura salió antes de registrarla de nuevo.' };
      }
      // Misma clave y misma fecha: si la factura sí había salido, Alegra devuelve esa en vez de hacer otra
      const tomado = await EmisionTienda.findOneAndUpdate(
        { _id: id, estado: previo.estado, at: previo.at },
        { estado: 'enviando', at: new Date() },
        { new: true }
      ).lean();
      if (tomado) return { candado: tomado };
      continue;
    }

    // La otra petición todavía va en camino: se espera y se devuelve la misma factura
    if (Date.now() > limite) return { error: 'Esta venta ya se está emitiendo. Esperá unos segundos y revisá la tabla.' };
    await esperar(pasoMs);
  }
}

export const marcarEmision = (candado, datos) =>
  candado ? EmisionTienda.updateOne({ _id: candado._id }, datos) : null;

// Alegra la rechazó (no hay factura): se suelta para poder corregir y emitir de nuevo
export const soltarEmision = (candado) =>
  candado ? EmisionTienda.deleteOne({ _id: candado._id }) : null;
