// utils/empaqueWeb.js
// 🌐 Ventas de la tienda online → /empaque (pedido del dueño, dic-2026)
//   - Al pagar y rebajar el stock, la orden web entra SOLA a un empaque propio (Empaque.web = { ordenId, orderNumber }):
//     una fila por camiseta, con su bodega (sale de stock.movimientos), impresión y foto.
//   - El check "ya la alisté" va en las dos direcciones: /empaque ↔ panel /ventas-web (OrdenWeb.items[].alistado).
//     Una camiseta de la orden con cantidad 2 son 2 filas en el empaque: la orden queda alistada cuando estén las 2.
//   - La guía automática (o la que se pega en el panel) se copia al empaque. Borrar la orden borra su empaque.
//   - Un empaque web también recibe ventas de WhatsApp del mismo cliente (cambios), con la hora de cierre normal;
//     esas filas no traen webIndex, así que no tocan el alistado de la orden.
import Empaque, { siguienteNumeroEmpaque } from '../models/Empaque.js';
import OrdenWeb from '../models/OrdenWeb.js';
import Product from '../models/Product.js';
import { ADMIN_ROOM } from './realtime.js';
import { emitirEmpaque, emitirEmpaqueEliminado, siguienteEmpacador } from './empaques.js';

const VENDEDOR_WEB = 'Tienda Online';
const ENTREGA = { mensajero: 'mensajero', correos: 'correos', retiro: 'tienda' };
const nombreDe = (o) => `${o.cliente?.nombre || ''} ${o.cliente?.apellidos || ''}`.trim() || 'Cliente Web';
const textoDorsal = (d) => (d?.name || d?.number ? `${String(d.name || '').toUpperCase()} #${d.number || ''}`.trim() : '');
const guiaDeOrden = (o, camisetas) => (o.guia?.numero
  ? { tipo: o.guia.tipo, numero: o.guia.numero, datos: o.guia.datos, at: o.guia.fecha || new Date(), por: o.guia.por || 'Automática', camisetas }
  : undefined);

/** 📣 Avisa al panel /ventas-web que cambió el alistado de una orden (sin recargar) */
function avisarPanel(io, orden) {
  if (io && orden) io.to(ADMIN_ROOM).emit('ordenWebAlistado', { _id: String(orden._id), items: orden.items });
}

/** ➕ Crea el empaque de una orden pagada (una sola vez: candado con OrdenWeb.empaqueId) */
export async function empaqueDeOrdenWeb(ordenId, io) {
  const orden = await OrdenWeb.findOneAndUpdate(
    { _id: ordenId, estado: 'pagada', 'stock.estado': 'listo', empaqueId: { $exists: false } },
    { empaqueId: 'creando' },
    { new: true }
  ).lean();
  if (!orden) return null;
  try {
    const items = orden.items || [];
    const productos = await Product.find({ _id: { $in: items.map((i) => i.productId) } }, { imageSrc: 1, images: 1 }).lean();
    const fotoDe = new Map(productos.map((p) => [String(p._id), p.imageSrc || p.images?.[0]?.url || '']));
    const usados = new Map(); // camisetas ya repartidas de cada item (para movimientos viejos sin itemIndex)
    const ahora = new Date();
    const filas = [];
    for (const m of orden.stock?.movimientos || []) {
      let k = Number.isInteger(m.itemIndex) ? m.itemIndex : -1;
      if (k < 0) k = items.findIndex((it, j) => String(it.productId) === String(m.productId) && it.talla === m.talla && (usados.get(j) || 0) < it.cantidad);
      const it = items[k];
      if (!it) continue;
      for (let n = 0; n < (m.cantidad || 0); n++) {
        usados.set(k, (usados.get(k) || 0) + 1);
        filas.push({
          historyId: m.historyId || '',
          productId: String(it.productId),
          camiseta: `${it.name}${it.type ? ` (${it.type})` : ''}`,
          talla: it.talla,
          ubicacion: m.ubicacion || '',
          dorsal: textoDorsal(it.dorsal),
          imagen: fotoDe.get(String(it.productId)) || it.imageSrc || '',
          vendedor: VENDEDOR_WEB,
          agregadoAt: orden.pagadaAt || ahora,
          webIndex: k,
          alistado: it.alistado?.at ? it.alistado : undefined, // si ya la alistaron en el panel, entra con el check
        });
      }
    }
    if (!filas.length) {
      await OrdenWeb.updateOne({ _id: orden._id }, { $unset: { empaqueId: 1 } });
      return null;
    }
    const e = orden.entrega || {};
    const nota = [
      `Venta web ${orden.orderNumber}`,
      e.tipo === 'mensajero' && e.fechaEntrega ? `entrega ${e.fechaEntrega}` : '',
      orden.notas ? `📝 Cliente: ${String(orden.notas).trim().slice(0, 300)}` : '', // observaciones que escribió en la página
    ].filter(Boolean).join(' · ');
    const empaque = new Empaque({
      numero: await siguienteNumeroEmpaque(),
      cliente: nombreDe(orden),
      telefono: String(orden.cliente?.telefono || '').replace(/[^\d+ -]/g, '').slice(0, 20),
      entrega: ENTREGA[e.tipo] || '',
      pago: 'cancelado',
      nota,
      empacador: await siguienteEmpacador(),
      web: { ordenId: String(orden._id), orderNumber: orden.orderNumber },
      items: filas,
      guia: guiaDeOrden(orden, filas.length),
      creadoPor: VENDEDOR_WEB,
      cambioAt: orden.pagadaAt || ahora,
      eventos: [{ texto: `Venta web ${orden.orderNumber}: ${filas.length} ${filas.length === 1 ? 'camiseta' : 'camisetas'}`, por: VENDEDOR_WEB, at: ahora }],
    });
    await empaque.save();
    await OrdenWeb.updateOne({ _id: orden._id }, { empaqueId: String(empaque._id) });
    emitirEmpaque(io, empaque);
    console.log(`📦 Orden web ${orden.orderNumber} → empaque #${empaque.numero} (${empaque.empacador || 'sin empacador'})`);
    return empaque;
  } catch (err) {
    console.error(`📦 No se pudo armar el empaque de ${orden.orderNumber}:`, err.message);
    await OrdenWeb.updateOne({ _id: orden._id }, { $unset: { empaqueId: 1 } }).catch(() => {});
    return null;
  }
}

/** 🚚 La orden ya tiene guía: se copia a su empaque */
export async function guiaWebAEmpaque(ordenId, io) {
  try {
    const orden = await OrdenWeb.findById(ordenId).lean();
    if (!orden?.guia?.numero) return;
    const e = await Empaque.findOne({ 'web.ordenId': String(orden._id) });
    if (!e || e.guia?.numero === orden.guia.numero) return;
    e.guia = guiaDeOrden(orden, e.items.filter((i) => !i.anulada?.at).length);
    if (orden.entrega?.tipo && ENTREGA[orden.entrega.tipo]) e.entrega = ENTREGA[orden.entrega.tipo];
    e.eventos.push({ texto: `Guía ${orden.guia.tipo} ${orden.guia.numero} (venta web)`, por: orden.guia.por || 'Automática', at: new Date() });
    await e.save();
    emitirEmpaque(io, e);
  } catch (err) {
    console.warn('📦 Guía web → empaque:', err.message);
  }
}

/** ✅ Se marcó una camiseta en /empaque → la orden web queda alistada si ya están todas las de ese item */
export async function alistadoEmpaqueAOrden(empaque, webIndex, io) {
  try {
    if (!empaque?.web?.ordenId || !Number.isInteger(webIndex)) return;
    const filas = empaque.items.filter((i) => i.webIndex === webIndex && !i.anulada?.at);
    const campo = `items.${webIndex}.alistado`;
    const todas = filas.length && filas.every((i) => i.alistado?.at);
    const ultimo = filas.map((i) => i.alistado).filter((a) => a?.at).sort((a, b) => new Date(b.at) - new Date(a.at))[0];
    const cambio = todas ? { $set: { [campo]: { por: ultimo?.por || '', at: ultimo?.at || new Date() } } } : { $unset: { [campo]: 1 } };
    const orden = await OrdenWeb.findOneAndUpdate({ _id: empaque.web.ordenId, estado: 'pagada' }, cambio, { new: true }).lean();
    avisarPanel(io, orden);
  } catch (err) {
    console.warn('📦 Alistado empaque → orden web:', err.message);
  }
}

/** ✅ Se marcó una camiseta en el panel /ventas-web → todas sus filas del empaque */
export async function alistadoOrdenAEmpaque(ordenId, index, listo, por, io) {
  try {
    const e = await Empaque.findOne({ 'web.ordenId': String(ordenId) });
    if (!e) return;
    let cambio = false;
    for (const it of e.items) {
      if (it.webIndex !== index || it.anulada?.at) continue;
      if (listo && !it.alistado?.at) { it.alistado = { por: por || '', at: new Date() }; cambio = true; }
      if (!listo && it.alistado?.at) { it.alistado = undefined; cambio = true; }
    }
    if (!cambio) return;
    await e.save();
    emitirEmpaque(io, e);
  } catch (err) {
    console.warn('📦 Alistado orden web → empaque:', err.message);
  }
}

/** 🗑️ Se borró la orden web: su empaque también */
export async function borrarEmpaqueDeOrden(ordenId, io) {
  try {
    const e = await Empaque.findOne({ 'web.ordenId': String(ordenId) });
    if (!e) return;
    // 🧾 Si le metieron ventas de WhatsApp (cambios), el empaque queda con esas y deja de ser web
    const otras = e.items.filter((i) => !Number.isInteger(i.webIndex));
    if (otras.length) {
      e.items = otras;
      e.web = undefined;
      e.eventos.push({ texto: 'Se borró la orden web: quedan las otras ventas', por: VENDEDOR_WEB, at: new Date() });
      await e.save();
      emitirEmpaque(io, e);
      return;
    }
    await Empaque.deleteOne({ _id: e._id });
    emitirEmpaqueEliminado(io, e._id);
  } catch (err) {
    console.warn('📦 Borrando empaque de orden web:', err.message);
  }
}

/** ⏱️ Respaldo: pagadas de las últimas 24 h con stock listo que todavía no tienen empaque */
export async function empaquesWebPendientes(io) {
  const desde = new Date(Date.now() - 24 * 3600000);
  const faltan = await OrdenWeb.find({ estado: 'pagada', pagadaAt: { $gte: desde }, 'stock.estado': 'listo', empaqueId: { $exists: false } }, { _id: 1 }).limit(30).lean();
  for (const o of faltan) await empaqueDeOrdenWeb(o._id, io);
}
