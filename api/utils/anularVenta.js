// utils/anularVenta.js
// 🗑️ Anular una venta del historial (o devolver un "Solo actualizar"): devuelve el stock, las impresiones, la saca
// de comisiones y de su empaque. La usan POST /api/sales/anular/:id y el respaldo /api/products/anular/:id.
import mongoose from 'mongoose';
import History from '../models/History.js';
import Product from '../models/Product.js';
import { emitProductUpdate } from './realtime.js';
import { devolverImpresiones } from './dorsales.js';
import { marcarVentaAnulada } from './empaques.js';
import { cambiarProducto } from './stockAtomico.js';
import { crearHistorial } from './historialSeguro.js';

const fallo = (status, error) => Object.assign(new Error(error), { status });
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const palabras = (s) => norm(s).replace(/[^a-z0-9 ]/g, ' ').trim();

/** Ubicación escrita en el historial → campo del producto ("Tienda #1"/"#2" son los nombres viejos de las bodegas) */
const campoDe = (txt = '') => (/Bodega 2|Tienda #2/i.test(txt) ? 'bodega' : /Bodega 1|Tienda #1/i.test(txt) ? 'stock' : 'tienda');

const LUGAR = { tienda: 'Tienda', stock: 'Bodega 1', bodega: 'Bodega 2' };

/** Movimientos del texto: "Bodega 1 [M]: 3 -> 2 | Tienda[U]: 1 → 0" → [{ campo, talla, antes, despues }] */
function movimientosDe(detalles) {
  return String(detalles || '')
    .replace(/\[ID:[^\]]+\]\s*\|?\s*/gi, '')
    .split('|')
    .map((parte) => parte.match(/^(.*?)\[([^\]]+)\]\s*:\s*(\d+)\s*(?:->|→|-|to)\s*(\d+)/i))
    .filter((m) => m && m[2].trim().length <= 5)
    .map(([, ubi, talla, antes, despues]) => ({ campo: campoDe(ubi), talla: talla.trim().toUpperCase(), antes: Number(antes), despues: Number(despues) }));
}

/** Ventas muy viejas sin ID: se busca por el nombre (exacto o el más parecido) */
async function productoPorNombre(item) {
  const nombre = palabras(String(item || '').replace(/\s*\([^)]*\)$/, ''));
  const buscadas = nombre.split(/\s+/).filter((w) => w.length > 1);
  let mejor = null;
  let max = 1;
  for (const p of await Product.find({}, '_id name').lean()) {
    const suyo = palabras(p.name);
    if (suyo === nombre) return p;
    const n = buscadas.filter((w) => suyo.includes(w)).length;
    if (n > max) { max = n; mejor = p; }
  }
  return mejor;
}

/** Devuelve { devueltas, producto }. Lanza un error con .status si no se puede. */
export async function anularVenta({ id, body = {}, user, io }) {
  if (!mongoose.isValidObjectId(id)) throw fallo(404, 'Registro de venta no encontrado en el historial.');
  const log = await History.findById(id).lean();
  if (!log) throw fallo(404, 'Esa venta ya no está en el historial (puede que ya se haya anulado).');

  // 🔑 Cada quien anula solo lo suyo; el súper usuario, todo (igual que en la pantalla)
  if (!user?.isSuperUser && norm(log.user) !== norm(user?.name)) {
    throw fallo(403, `Solo podés anular tus propias ventas (esta es de ${log.user}).`);
  }

  const detalles = typeof log.details === 'string' ? log.details : JSON.stringify(log.details || '');
  const movs = movimientosDe(detalles);

  // 🔁 "Solo actualizar" (ajustó stock): solo si únicamente rebajó. Si algo subió fue un traspaso entre bodegas
  // (o una entrada) y devolverlo sumaría camisetas que nunca salieron.
  if (/ajust/i.test(String(log.action || '')) && (!movs.length || movs.some((m) => m.despues > m.antes))) {
    throw fallo(409, 'Ese ajuste movió camisetas entre bodegas: no se puede devolver solo. Corregilo editando el producto.');
  }

  // 📦 Se devuelve exactamente lo que dice el historial que salió ("0 → 0" = no salió nada; llaveros y LEGO, talla U, también)
  let devolver = movs.filter((m) => m.antes > m.despues).map((m) => ({ campo: m.campo, talla: m.talla, n: m.antes - m.despues }));
  if (!movs.length) {
    // Registros viejos sin "antes → después": lo que leyó la pantalla, o la talla suelta del texto
    const items = (Array.isArray(body.items) ? body.items : []).filter((i) => i?.talla && i.tienda !== 'General');
    devolver = items.slice(0, 50).map((i) => ({ campo: campoDe(i.tienda), talla: String(i.talla).trim().toUpperCase(), n: 1 }));
    if (!devolver.length) {
      const sinId = detalles.replace(/\[ID:[^\]]+\]\s*\|?\s*/gi, '');
      const suelta = sinId.match(/\[([A-Z0-9]{1,5})\]/i);
      if (suelta) devolver = [{ campo: campoDe(sinId), talla: suelta[1].toUpperCase(), n: 1 }];
    }
  }

  // 🎯 Con ID se usa ese producto y ningún otro (si ya no existe, no se le suma a uno parecido)
  const [productId] = `${log.productId || ''} ${detalles} ${body.productId || ''}`.match(/[a-f0-9]{24}/i) || [];
  const encontrado = productId ? await Product.findById(productId, '_id').lean() : await productoPorNombre(body.item || log.item);

  // 🔒 El que logra borrar el registro es el único que devuelve el stock (doble toque o dos personas a la vez)
  const mio = await History.findOneAndDelete({ _id: id }).lean();
  if (!mio) throw fallo(404, 'Esa venta ya se anuló.');

  let devueltas = 0;
  let producto = null;
  let movido = [];
  try {
    if (encontrado && devolver.length) {
      await cambiarProducto(encontrado._id, (doc) => {
        const set = {};
        movido = []; // puede correr varias veces
        for (const { campo, talla, n } of devolver) {
          set[campo] = set[campo] || { ...(doc[campo] || {}) };
          const clave = Object.keys(set[campo]).find((k) => k.trim().toUpperCase() === talla) || talla;
          const antes = Number(set[campo][clave]) || 0;
          set[campo][clave] = antes + n;
          movido.push(`${LUGAR[campo]}[${clave}]: ${antes} → ${antes + n}`);
        }
        return { vigilar: Object.keys(set), set };
      });
      devueltas = devolver.reduce((s, d) => s + d.n, 0);
    }
  } catch (err) {
    await History.collection.insertOne(mio).catch((e) => console.error('⚠️ [ANULAR] No se pudo reponer el registro:', id, e.message));
    throw err;
  }

  // 📜 La venta se borra del historial, pero queda escrito quién la anuló y qué volvió ("ajustó": no comisiona ni se puede "devolver")
  const cliente = (detalles.match(/Cliente:\s*([^|]+)/i)?.[1] || '').trim();
  await crearHistorial({
    user: user?.name || 'Sistema',
    action: 'ajustó stock (anuló venta)',
    item: log.item,
    productId: encontrado ? String(encontrado._id) : undefined,
    details: `${cliente ? `👤 Cliente: ${cliente} | ` : ''}${encontrado ? `[ID:${encontrado._id}] | ` : ''}${movido.length ? movido.join(' | ') : 'no se devolvió stock'} | ↩️ Se anuló lo de ${log.user}${log.date ? ` del ${new Date(log.date).toLocaleString('es-CR', { timeZone: 'America/Costa_Rica', dateStyle: 'short', timeStyle: 'short' })}` : ''}`,
  });

  producto = encontrado ? await Product.findById(encontrado._id) : null;
  if (producto) {
    emitProductUpdate(io, producto.toObject());
    await devolverImpresiones(mio, producto, io)
      .catch((e) => console.error('⚠️ [ANULAR] No se pudieron devolver las impresiones:', e.message));
  }
  await marcarVentaAnulada(id, user?.name, io); // 📦 sale de su empaque (o queda "QUITAR")
  return { devueltas, producto };
}

/** Ruta lista para montar: router.post('/anular/:id', requireAuth, rutaAnular) */
export async function rutaAnular(req, res) {
  try {
    const { devueltas, producto } = await anularVenta({ id: req.params.id, body: req.body || {}, user: req.user, io: req.app.get('io') });
    return res.json({
      success: true,
      devueltas,
      message: devueltas
        ? `Venta anulada. Volvieron al stock ${devueltas} de ${producto?.name || 'la camiseta'}.`
        : 'Venta anulada. No se devolvió stock (esa venta no había rebajado nada o el producto ya no existe).',
    });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    console.error('❌ [ANULAR] Error:', error);
    return res.status(500).json({ error: 'No se pudo anular la venta. Probá de nuevo.' });
  }
}
