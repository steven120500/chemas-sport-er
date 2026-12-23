// utils/empaques.js
// 📦 Lógica compartida del Empaque (ver models/Empaque.js):
//   - armar las camisetas de una venta (registro de History) → una fila por camiseta
//   - agregar ventas a un empaque (nuevo o abierto) y marcar las anuladas
//   - estado de la tarjeta (Por alistar / Alistando / Listo / Entregado) y aviso de guía desactualizada
//   - aviso en vivo (socket, solo sala admins) y limpieza de los entregados viejos
import Empaque, { siguienteNumeroEmpaque } from '../models/Empaque.js';
import Product from '../models/Product.js';
import EmpaqueGuiaPdf from '../models/EmpaqueGuiaPdf.js';
import { ADMIN_ROOM } from './realtime.js';
import { anotarGuiasUsadas, soltarGuia } from './guiaAsignada.js';
import { cierreDesde, empacadoresEmpaque, leerConfigEmpaque, ymdMas } from '../models/EmpaqueConfig.js';
import { Contador } from '../models/Pedido.js';

/** 🧑‍🔧 Empacador del próximo empaque: por turnos (uno para Ulises, uno para Johan, …). Atómico con el contador 'empacador'. */
export async function siguienteEmpacador() {
  const lista = empacadoresEmpaque();
  if (!lista.length) return '';
  const c = await Contador.findOneAndUpdate({ _id: 'empacador' }, { $inc: { seq: 1 } }, { new: true, upsert: true });
  return lista[(c.seq - 1) % lista.length];
}

const RETENCION_DIAS = Math.max(1, parseInt(process.env.EMPAQUES_RETENCION_DIAS, 10) || 5); // 🧹 5 días (dic-2026, pedido del dueño: /empaque cargaba lento)

const textoDetalles = (log) => {
  const d = log?.details;
  const s = typeof d === 'string' ? d : d ? JSON.stringify(d) : '';
  return s.replace(/\[ID:[^\]]+\]\s*\|\s*/g, '');
};

/** Cliente escrito en la venta ("👤 Cliente: Antony Corrales | ...") */
export const clienteDeVenta = (log) => {
  const m = textoDetalles(log).match(/Cliente:\s*([^|]+)/i);
  return m ? m[1].trim() : '';
};

/** Impresiones de la venta, en orden (una por camiseta que llevaba dorsal) */
function impresionesDeVenta(log) {
  const imps = log?.dorsalRefundData?.impresiones;
  if (Array.isArray(imps) && imps.length) return imps.map((i) => `${String(i.name || '').toUpperCase()} #${i.number}`.trim());
  const m = textoDetalles(log).match(/Dorsal Impreso:\s*([^|]+)/i);
  return m ? m[1].split(',').map((x) => x.trim()).filter(Boolean) : [];
}

/**
 * 👕 Una fila por camiseta vendida, leyendo "Bodega 1 [L]: 3 -> 2" del detalle de la venta
 * (mismo formato que usa el botón "Copiar" de /history).
 */
export function itemsDeVenta(log, product) {
  const texto = textoDetalles(log);
  const imagen = product?.imageSrc || product?.images?.[0]?.url || '';
  const base = {
    historyId: String(log._id),
    productId: String(log.productId || product?._id || ''),
    camiseta: log.item || product?.name || 'Camiseta',
    imagen,
    vendedor: log.user || '',
  };
  const filas = [];
  const re = /(Tienda|Bodega 1|Bodega 2|Tienda #1|Tienda #2)\s*\[([^\]]+)\]\s*:\s*(\d+)\s*(?:->|→)\s*(\d+)/gi;
  let m;
  while ((m = re.exec(texto)) !== null) {
    const antes = parseInt(m[3], 10) || 0;
    const ahora = parseInt(m[4], 10) || 0;
    const ubic = /2/.test(m[1]) ? 'Bodega 2' : /1/.test(m[1]) ? 'Bodega 1' : 'Tienda';
    for (let i = 0; i < antes - ahora; i++) filas.push({ ...base, talla: m[2].trim(), ubicacion: ubic });
  }
  if (!filas.length) filas.push({ ...base, talla: '', ubicacion: '' }); // venta sin tallas legibles: igual entra
  impresionesDeVenta(log).forEach((d, i) => { if (filas[i]) filas[i].dorsal = d; });
  return filas;
}

/** ❌ Camiseta que salió del empaque (venta anulada o ✕) pero ya estaba alistada: falta sacarla del paquete físico */
export const porSacar = (i) => Boolean(i.anulada?.at && i.alistado?.at && !i.quitada?.at);

/**
 * ¿Hay que avisar que saquen esta camiseta del paquete? Solo si ya estaba alistada en la tanda que todavía no sale
 * (alistada desde el último cierre) o en un mayorista abierto. Si se alistó antes del cierre, ese paquete ya salió.
 */
export function hayQueSacar(e, it, config) {
  if (!it?.alistado?.at || e?.estado !== 'Abierto') return false;
  if (e.entregaEl) return true;
  return !config?.inicio || new Date(it.alistado.at) >= new Date(config.inicio);
}

/** 🗑️ El empaque ya no tiene nada que mandar ni nada que sacar */
export const empaqueVacio = (e) => !(e.items || []).some((i) => !i.anulada?.at || porSacar(i));

/** 📊 Cómo va la tarjeta */
export function resumenEmpaque(e) {
  const items = e?.items || [];
  const activos = items.filter((i) => !i.anulada?.at);
  const alistadas = activos.filter((i) => i.alistado?.at).length;
  const porQuitar = items.filter(porSacar).length; // ❌ ya estaban alistadas: hay que sacarlas del paquete
  const nuevas = activos.filter((i) => i.nueva && !i.alistado?.at).length;
  let estado = 'por_alistar';
  if (e?.estado === 'Entregado') estado = 'entregado';
  else if (activos.length && alistadas === activos.length && !porQuitar) estado = 'listo';
  else if (alistadas > 0 || porQuitar) estado = 'alistando';
  const guiaDesactualizada = false; // 🧾 la guía ya no se maneja en /empaque
  return { total: activos.length, alistadas, porQuitar, nuevas, estado, guiaDesactualizada };
}

export const conResumen = (e) => {
  const o = typeof e?.toObject === 'function' ? e.toObject() : e;
  return { ...o, resumen: resumenEmpaque(o) };
};

export function emitirEmpaque(io, e) {
  if (!io || !e) return;
  io.to(ADMIN_ROOM).emit('empaqueActualizado', conResumen(e));
}
export function emitirEmpaqueEliminado(io, id) {
  if (io && id) io.to(ADMIN_ROOM).emit('empaqueEliminado', { _id: String(id) });
}

const ENTREGAS = ['', 'tienda', 'mensajero', 'correos'];
// 🔖 Apartados de mayorista (etiqueta "Apartado Angie"); copia en frontend/src/utils/empaque.js
export const APARTADOS = (process.env.EMPAQUE_APARTADOS || 'Angie,Johanna').split(',').map((s) => s.trim()).filter(Boolean);
const PAGOS = ['', 'cancelado', 'debe'];
const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);

// 🏷️ Casilla "Cliente mayorista" de la venta: solo se anota al inicio de la observación (una vez)
const MARCA_MAYORISTA = '🏷️ MAYORISTA';
const conMayorista = (nota = '') => (nota.includes(MARCA_MAYORISTA) ? nota : str(nota ? `${MARCA_MAYORISTA} · ${nota}` : MARCA_MAYORISTA, 500));

/** Datos editables del empaque (cliente, teléfono, entrega, pago, monto, nota) limpios */
export function datosEmpaque(body = {}) {
  const out = {};
  if (body.cliente !== undefined) out.cliente = str(body.cliente, 120);
  if (body.telefono !== undefined) out.telefono = str(body.telefono, 20).replace(/[^\d+ -]/g, '');
  if (body.entrega !== undefined && ENTREGAS.includes(body.entrega)) out.entrega = body.entrega;
  if (body.pago !== undefined && PAGOS.includes(body.pago)) out.pago = body.pago;
  if (body.monto !== undefined) out.monto = Math.max(0, parseInt(String(body.monto).replace(/\D/g, ''), 10) || 0);
  if (body.nota !== undefined) out.nota = str(body.nota, 500);
  if (body.apartado !== undefined) out.apartado = APARTADOS.find((a) => a.toLowerCase() === String(body.apartado || '').trim().toLowerCase()) || '';
  if (body.entregaEl !== undefined) out.entregaEl = /^\d{4}-\d{2}-\d{2}$/.test(String(body.entregaEl || '')) ? body.entregaEl : ''; // 🗓️ mayorista
  // (mayorista SIN FECHA = '9999-12-31': junta ventas y sale solo en Mayoristas hasta que en /empaque le ponen el día; ver SIN_FECHA en frontend/src/utils/empaque.js)
  if (out.pago && out.pago !== 'debe') out.monto = 0;
  return out;
}

/**
 * 🔒 ¿Todavía se le pueden meter camisetas a este empaque?
 * Normal: solo si es de la tanda abierta (creado desde el último cierre). Mayorista: hasta el cierre de su día.
 */
const esSinFechaYMD = (ymd) => ymd === '9999-12-31'; // 🗓️ mayorista sin fecha (SIN_FECHA del frontend)

export function aceptaVentas(e, config) {
  if (!e || e.estado === 'Entregado') return false;
  // 🌐 Un empaque web también recibe ventas (p. ej. un cambio de talla del mismo cliente), con la misma hora de cierre
  const { hoy, cerrado, inicio } = config || {};
  if (e.entregaEl) return e.entregaEl > hoy || (e.entregaEl === hoy && !cerrado);
  if (!inicio) return true;
  return new Date(e.createdAt || 0) >= new Date(inicio);
}

/**
 * ➕ Agrega ventas (registros de History) a un empaque.
 * destino: { empaqueId } para uno abierto, o { nuevo: { cliente, telefono, entrega, pago, monto, nota } }.
 * Las ventas que ya están en algún empaque no se repiten.
 */
export async function agregarVentasAEmpaque({ destino = {}, logs = [], por = '', io }) {
  const ventas = logs.filter(Boolean);
  if (!ventas.length) throw Object.assign(new Error('No hay ventas para agregar.'), { status: 400 });

  // No repetir: una venta solo puede estar en un empaque
  const ids = ventas.map((l) => String(l._id));
  const yaEstan = await Empaque.find({ 'items.historyId': { $in: ids } }, { numero: 1, cliente: 1, 'items.historyId': 1 }).lean();
  const repetidas = new Set(yaEstan.flatMap((e) => e.items.map((i) => i.historyId)).filter((id) => ids.includes(id)));
  const nuevas = ventas.filter((l) => !repetidas.has(String(l._id)));
  if (!nuevas.length) {
    const e = yaEstan[0];
    throw Object.assign(new Error(`Esa venta ya está en el empaque #${e?.numero} (${e?.cliente}).`), { status: 409 });
  }

  const productos = await Product.find({ _id: { $in: nuevas.map((l) => l.productId).filter((id) => /^[a-f\d]{24}$/i.test(String(id || ''))) } }, { name: 1, imageSrc: 1, images: 1 }).lean();
  const porId = new Map(productos.map((p) => [String(p._id), p]));
  const filas = nuevas.flatMap((l) => itemsDeVenta(l, porId.get(String(l.productId))));

  let empaque;
  let cerradoEn = null; // 🔒 número del empaque que ya había cerrado (lo nuevo se fue a otro)
  if (destino.empaqueId) {
    empaque = await Empaque.findById(destino.empaqueId);
    if (!empaque) throw Object.assign(new Error('Ese empaque ya no existe.'), { status: 404 });
    if (empaque.estado === 'Entregado') throw Object.assign(new Error(`El empaque #${empaque.numero} ya se entregó. Hacé uno nuevo.`), { status: 409 });
    // 🔒 Ya pasó la hora de cierre de ese empaque: no se le mete nada, va a uno nuevo (mismo cliente)
    if (!aceptaVentas(empaque, await leerConfigEmpaque())) {
      cerradoEn = empaque.numero;
      const viejo = empaque;
      const datos = datosEmpaque(destino.nuevo || {});
      empaque = new Empaque({
        ...datos, cliente: viejo.cliente, telefono: viejo.telefono, entrega: datos.entrega !== undefined ? datos.entrega : viejo.entrega, // '' = sin definir (no hereda la del viejo)
        entregaEl: datos.entregaEl || '', numero: await siguienteNumeroEmpaque(), empacador: await siguienteEmpacador(), creadoPor: por, items: [],
      });
    }
  }
  if (destino.empaqueId && !empaque.isNew) {
    // 📝 Lo que escribieron en la venta: la nota se suma (sin repetir) y el teléfono solo si no tenía
    const extra = datosEmpaque({ telefono: destino.nuevo?.telefono, nota: destino.nuevo?.nota });
    if (extra.telefono && !empaque.telefono) empaque.telefono = extra.telefono;
    if (extra.nota && !(empaque.nota || '').includes(extra.nota)) empaque.nota = str(empaque.nota ? `${empaque.nota} · ${extra.nota}` : extra.nota, 500);
    // 🗓️ Si al agregar la marcan como mayorista y el empaque no tenía día, se le pone
    const dia = datosEmpaque({ entregaEl: destino.nuevo?.entregaEl }).entregaEl;
    if (dia && !empaque.entregaEl) empaque.entregaEl = dia;
    // 🚚 Cómo se entrega (si todavía no tiene guía). '' = sin definir: queda así hasta que le peguen la guía
    const { entrega } = datosEmpaque({ entrega: destino.nuevo?.entrega });
    if (entrega !== undefined && !empaque.guia?.numero) empaque.entrega = entrega;
    // 💰 Recoge en tienda: si debe y cuánto (es el total, reemplaza lo que decía)
    const { pago, monto } = datosEmpaque({ pago: destino.nuevo?.pago, monto: destino.nuevo?.monto });
    if (pago) { empaque.pago = pago; empaque.monto = monto || 0; }
  } else if (!empaque) {
    const datos = datosEmpaque(destino.nuevo || {});
    const cliente = datos.cliente || clienteDeVenta(nuevas[0]) || 'Cliente';
    empaque = new Empaque({ ...datos, cliente, numero: await siguienteNumeroEmpaque(), empacador: await siguienteEmpacador(), creadoPor: por, items: [] });
  }

  if (destino.nuevo?.esMayorista === true) empaque.nota = conMayorista(empaque.nota);

  // 🔖 Apartado nuevo (Angie / Johanna): a alistar hoy; si ya pasó el cierre, el próximo día que cierra (como una venta normal)
  if (empaque.isNew && empaque.apartado && !esSinFechaYMD(empaque.entregaEl)) {
    const cfg = await leerConfigEmpaque();
    empaque.entregaEl = cfg.cerrado ? cierreDesde(ymdMas(cfg.hoy, 1), cfg.dias, cfg.horaNormal).dia : cfg.hoy;
  }

  // 🔴 Todo lo que entra a un empaque que ya existía va marcado como NUEVA (rojo, "Con cambios"), sea lo que sea
  //    (pedido del dueño, dic-2026: un cambio del cliente entraba sin avisar si no había nada alistado ni guía).
  const marcarNueva = !empaque.isNew;
  const ahora = new Date();
  filas.forEach((f) => empaque.items.push({ ...f, agregadoAt: ahora, nueva: marcarNueva }));
  empaque.cambioAt = ahora;
  empaque.eventos.push({
    texto: empaque.isNew
      ? `Empaque creado con ${filas.length} ${filas.length === 1 ? 'camiseta' : 'camisetas'}`
      : `Agregó ${filas.map((f) => `${f.camiseta}${f.talla ? ` ${f.talla}` : ''}`).join(', ')}`,
    por,
    at: ahora,
  });
  if (empaque.eventos.length > 80) empaque.eventos = empaque.eventos.slice(-80);
  await empaque.save();
  emitirEmpaque(io, empaque);
  return { empaque, agregadas: filas.length, repetidas: repetidas.size, cerradoEn };
}

/** ❌ La venta se anuló: sus camisetas salen del empaque. Si se queda sin camisetas, se borra el empaque. */
export async function marcarVentaAnulada(historyId, por = '', io) {
  try {
    const id = String(historyId || '');
    if (!id) return;
    const empaques = await Empaque.find({ 'items.historyId': id });
    const config = empaques.length ? await leerConfigEmpaque() : null;
    for (const e of empaques) {
      let n = 0;
      const ahora = new Date();
      // ❌ Si ya estaba alistada (antes del cierre) se queda como "QUITAR DEL PAQUETE" → la tarjeta sale en Con cambios
      e.items = e.items.filter((it) => {
        if (it.historyId !== id || it.anulada?.at) return true;
        n++;
        if (hayQueSacar(e, it, config)) { it.anulada = { por, at: ahora }; return true; }
        return false;
      });
      if (!n) continue;
      if (empaqueVacio(e)) {
        await Empaque.deleteOne({ _id: e._id });
        await soltarGuia(e.guia, e._id);
        emitirEmpaqueEliminado(io, e._id);
        continue;
      }
      e.cambioAt = new Date();
      e.eventos.push({ texto: `Venta anulada: ${n} ${n === 1 ? 'camiseta' : 'camisetas'} fuera del empaque`, por, at: new Date() });
      await e.save();
      emitirEmpaque(io, e);
    }
  } catch (err) {
    console.error('📦 No se pudo sacar la venta anulada del empaque:', err.message);
  }
}

const montoTxt = (v) => {
  const n = parseInt(String(v ?? '').replace(/[^\d]/g, ''), 10) || 0;
  return `₡${n.toLocaleString('de-DE')}`;
};
/**
 * ✏️ Editaron una guía de mensajero en /guias (monto, deuda, dirección…): los empaques abiertos que la tienen pegada
 * guardaban una copia vieja (guia.datos) para imprimir el PDF. Se reemplaza por la nueva, se quita "Impresa" y queda
 * guia.editada para que en /empaque salga "Imprimila de nuevo". Avisa por socket.
 */
export async function sincronizarGuiaEnEmpaques(guia, por = '', io) {
  try {
    const numero = String(guia?.numeroGuia || '').trim();
    if (!numero) return 0;
    const nueva = typeof guia.toObject === 'function' ? guia.toObject() : guia;
    const empaques = await Empaque.find({ estado: 'Abierto', 'guia.tipo': 'Mensajero', 'guia.numero': numero });
    for (const e of empaques) {
      const vieja = e.guia?.datos || {};
      const cambios = [];
      if (montoTxt(vieja.monto) !== montoTxt(nueva.monto)) cambios.push(`monto ${montoTxt(vieja.monto)} → ${montoTxt(nueva.monto)}`);
      if ((vieja.debe || '') !== (nueva.debe || '')) cambios.push(`cobrar: ${vieja.debe || '—'} → ${nueva.debe || '—'}`);
      const texto = cambios.join(' · ') || 'datos de la guía';
      e.set('guia.datos', JSON.parse(JSON.stringify(nueva)));
      e.set('guia.impresa', undefined);
      e.set('guia.editada', { por, at: new Date(), texto });
      e.eventos.push({ texto: `✏️ Editaron la guía ${numero} en /guias (${texto}): hay que imprimirla de nuevo`, por, at: new Date() });
      if (e.eventos.length > 80) e.eventos = e.eventos.slice(-80);
      await e.save();
      emitirEmpaque(io, e);
    }
    return empaques.length;
  } catch (err) {
    console.error('📦 No se pudo actualizar la guía en los empaques:', err.message);
    return 0;
  }
}

/** 🧹 Limpieza (cada 12 h) — EMPAQUES_RETENCION_DIAS (10):
 *  - Entregados (mayoristas) de hace más de 10 días.
 *  - Empaques normales ya terminados (no mayorista ni apartado, todo alistado, nada por sacar ni "no se encontró")
 *    cuyo último movimiento (entró o se alistó una camiseta) fue hace más de 10 días. Nadie los marca "Entregado"
 *    desde que se quitó "Enviado", así que antes se quedaban abiertos para siempre y /empaque los cargaba todos.
 *  Lo que tiene algo pendiente no se borra. La venta sigue en /history, la guía en /guias y la orden en /ventas-web. */
export async function limpiarEmpaques(io) {
  await entregarMayoristasListos(io, null, { forzar: true });
  const limite = new Date(Date.now() - RETENCION_DIAS * 86400000);
  await anotarGuiasUsadas({ estado: 'Entregado', 'entregado.at': { $lt: limite } }); // 🔒 sus guías no se pueden reutilizar
  const r = await Empaque.deleteMany({ estado: 'Entregado', 'entregado.at': { $lt: limite } });
  if (r.deletedCount) console.log(`📦 Empaques entregados borrados (más de ${RETENCION_DIAS} días): ${r.deletedCount}`);

  const viejos = await Empaque.find(
    { estado: 'Abierto', entregaEl: { $in: ['', null] }, apartado: { $in: ['', null] }, cambioAt: { $lt: limite } },
    { items: 1, cambioAt: 1 }
  ).lean();
  const terminados = viejos.filter((e) => {
    const items = e.items || [];
    const activas = items.filter((i) => !i.anulada?.at);
    if (!activas.length || items.some(porSacar)) return false;
    if (!activas.every((i) => i.alistado?.at && !i.noEncontrada?.at)) return false;
    const ultimo = Math.max(new Date(e.cambioAt || 0).getTime(), ...items.flatMap((i) => [i.agregadoAt, i.alistado?.at].filter(Boolean).map((d) => new Date(d).getTime())));
    return ultimo < limite.getTime();
  }).map((e) => e._id);
  if (terminados.length) {
    await anotarGuiasUsadas({ _id: { $in: terminados } });
    const r2 = await Empaque.deleteMany({ _id: { $in: terminados } });
    console.log(`📦 Empaques terminados borrados (todo alistado, más de ${RETENCION_DIAS} días): ${r2.deletedCount}`);
  }
  await limpiarGuiasPdf();
}

/** ✅ Mayoristas que ya salieron → Entregado solos (dic-2026, pedido del dueño: "ya se mandó a alistar, está listo y pasó ese día").
 *  Antes se quedaban abiertos hasta que alguien tocaba "Entregado" y seguían saliendo en "Mandar a empaque" al vender.
 *  Se marca si: mayorista abierto (no apartado: esos esperan a que llegue el pedido de la vendedora), todo alistado,
 *  nada por sacar ni "no se encontró", y
 *    - su día ya llegó (hoy o antes), o
 *    - es "sin fecha" pero ya tiene guía (ya se mandó),
 *  y el último movimiento (entró o se alistó una camiseta) fue antes del inicio de la tanda abierta (ya pasó el cierre de ese día). */
let ultimaRevision = 0;
export async function entregarMayoristasListos(io, config, { forzar = false } = {}) {
  if (!forzar && Date.now() - ultimaRevision < 60 * 1000) return 0; // ⏱️ máx. una vez por minuto (se llama en cada búsqueda)
  ultimaRevision = Date.now();
  try {
    const cfg = config || (await leerConfigEmpaque());
    if (!cfg?.inicio) return 0;
    const inicio = new Date(cfg.inicio).getTime();
    const candidatos = await Empaque.find({ estado: 'Abierto', entregaEl: { $nin: ['', null] }, apartado: { $in: ['', null] } });
    let n = 0;
    for (const e of candidatos) {
      const items = e.items || [];
      const activas = items.filter((i) => !i.anulada?.at);
      if (!activas.length || items.some(porSacar)) continue;
      if (!activas.every((i) => i.alistado?.at && !i.noEncontrada?.at)) continue;
      const yaSalio = esSinFechaYMD(e.entregaEl) ? Boolean(e.guia?.numero) : e.entregaEl <= cfg.hoy;
      if (!yaSalio) continue;
      const ultimo = Math.max(0, ...items.flatMap((i) => [i.agregadoAt, i.alistado?.at].filter(Boolean).map((d) => new Date(d).getTime())));
      if (ultimo >= inicio) continue;
      e.estado = 'Entregado';
      e.entregado = { por: 'Automático', at: new Date() };
      e.eventos.push({ texto: `Entregado solo (todo alistado y ya pasó su día${e.guia?.numero ? `, guía ${e.guia.numero}` : ''})`, por: 'Automático', at: new Date() });
      await e.save();
      emitirEmpaque(io, e);
      n++;
    }
    if (n) console.log(`📦 Mayoristas listos pasados a Entregado: ${n}`);
    return n;
  } catch (err) {
    console.error('📦 No se pudieron cerrar los mayoristas listos:', err.message);
    return 0;
  }
}

export async function limpiarGuiasPdf() {
  const pdfs = await EmpaqueGuiaPdf.find({ createdAt: { $lt: new Date(Date.now() - 3600000) } }, { _id: 1 }).lean();
  if (!pdfs.length) return;
  const ids = pdfs.map((p) => String(p._id));
  const usados = new Set((await Empaque.find({ 'guia.pdf.id': { $in: ids } }, { 'guia.pdf.id': 1 }).lean()).map((e) => e.guia.pdf.id));
  const sobran = ids.filter((id) => !usados.has(id));
  if (sobran.length) {
    await EmpaqueGuiaPdf.deleteMany({ _id: { $in: sobran } });
    console.log(`📄 Guías PDF de empaque sin uso borradas: ${sobran.length}`);
  }
}

export function programarLimpiezaEmpaques(io) {
  const correr = () => limpiarEmpaques(io).catch((e) => console.error('📦 Limpieza de empaques:', e.message));
  setTimeout(correr, 60 * 1000);
  setInterval(correr, 12 * 60 * 60 * 1000);
}
