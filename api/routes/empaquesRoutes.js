// routes/empaquesRoutes.js
// 📦 /api/empaques — Pedidos por alistar (página /empaque). Ver models/Empaque.js y utils/empaques.js.
// Las camisetas entran solas al registrar la venta (PUT /api/products/:id con `empaque`) o desde /history.
// No tocan stock. Todo con sesión; borrar un empaque: súper usuario.
import express from 'express';
import mongoose from 'mongoose';
import Empaque, { normCliente } from '../models/Empaque.js';
import History from '../models/History.js';
import Product from '../models/Product.js';
import { emitProductUpdate } from '../utils/realtime.js';
import { cambiarProducto } from '../utils/stockAtomico.js';
import { crearHistorial } from '../utils/historialSeguro.js';
import EmpaqueGuiaPdf from '../models/EmpaqueGuiaPdf.js';
import EmpaqueConfig, { cierreAntes, corteDeDia, empacadoresEmpaque, horaValida, leerConfigEmpaque, ymdCR } from '../models/EmpaqueConfig.js';
import { ADMIN_ROOM } from '../utils/realtime.js';
import { requireAuth, requireSuper } from '../middleware/auth.js';
import { alistadoEmpaqueAOrden } from '../utils/empaqueWeb.js';
import { asignarGuia, guiaAsignadaA, soltarGuia } from '../utils/guiaAsignada.js';
import { esMismaImpresion, rebajarEnOpciones, rebajarEnHermanos, devolverImpresiones } from '../utils/dorsales.js';
import {
  itemsDeVenta, siguienteEmpacador, aceptaVentas, entregarMayoristasListos, hayQueSacar, porSacar, empaqueVacio, agregarVentasAEmpaque, conResumen, datosEmpaque, emitirEmpaque, emitirEmpaqueEliminado,
} from '../utils/empaques.js';

const router = express.Router();
router.use(requireAuth);

const enviarError = (res, err, msg) => {
  if (err?.status) return res.status(err.status).json({ error: err.message });
  console.error(`📦 ${msg}:`, err);
  return res.status(500).json({ error: msg });
};

async function cargar(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) { res.status(404).json({ error: 'Empaque no encontrado' }); return null; }
  const e = await Empaque.findById(req.params.id);
  if (!e) { res.status(404).json({ error: 'Empaque no encontrado' }); return null; }
  return e;
}

const evento = (e, texto, por) => {
  e.eventos.push({ texto, por, at: new Date() });
  if (e.eventos.length > 80) e.eventos = e.eventos.slice(-80);
};

async function guardarYResponder(req, res, e) {
  await e.save();
  emitirEmpaque(req.app.get('io'), e);
  res.json(conResumen(e));
}

/* ================= ⏰ HORA DE CIERRE =================
   GET: { hoy, horaCierre (la de hoy), horaNormal, cambiadaHoy, corte, cerrado }
   PUT { horaCierre: 'HH:MM', soloHoy: true|false } (súper usuario o EMPAQUE_HORA_USUARIOS, por defecto Johan): soloHoy cambia solo el día de hoy; si no, la de siempre
   (y quita el cambio de hoy). Avisa por socket 'empaqueConfig'. */
// 🔑 La hora la cambian el súper usuario o los de EMPAQUE_HORA_USUARIOS (por defecto Johan)
const sinTildes = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
function puedeCambiarHora(user) {
  if (!user?.id) return false;
  if (user.isSuperUser) return true;
  const lista = (process.env.EMPAQUE_HORA_USUARIOS || 'johan').split(',').map(sinTildes).filter(Boolean);
  return lista.includes(sinTildes(user.name));
}

// ✏️ /empaque lo VEN todos los logueados, pero solo EDITAN (checks, traída, empacador, sacar, entregado, mayorista,
// guía PDF) el súper usuario y los de EMPAQUE_USUARIOS (por defecto Ulises, Johan, Jairo y Dylan).
// Mandar a empaque desde la venta, las sugerencias y pegar la guía desde /guias siguen para todos.
export function puedeEditarEmpaque(user) {
  if (!user?.id) return false;
  if (user.isSuperUser) return true;
  const lista = (process.env.EMPAQUE_USUARIOS || 'ulises,johan,jairo,dylan').split(',').map(sinTildes).filter(Boolean);
  return lista.includes(sinTildes(user.name));
}
// 🏬 El check "ya se trajo" de las burbujas (Bodega 1 / Bodega 2 / Tienda) lo pueden tocar además los de
// EMPAQUE_TRAIDA_USUARIOS (por defecto Jairo, Dylan y el usuario Tienda, que es el que usa Jairo), aunque EMPAQUE_USUARIOS no los traiga.
export function puedeTraerEmpaque(user) {
  if (puedeEditarEmpaque(user)) return true;
  if (!user?.id) return false;
  const lista = (process.env.EMPAQUE_TRAIDA_USUARIOS || 'jairo,dylan,tienda').split(',').map(sinTildes).filter(Boolean);
  const nombre = sinTildes(user.name);
  return lista.includes(nombre) || lista.includes(nombre.split(/\s+/)[0]);
}
const requireTraida = (req, res, next) => (puedeTraerEmpaque(req.user)
  ? next()
  : res.status(403).json({ error: 'Solo Ulises, Johan, Jairo, Dylan o el súper usuario pueden marcar lo que se trajo.' }));
const requireEmpaque = (req, res, next) => (puedeEditarEmpaque(req.user)
  ? next()
  : res.status(403).json({ error: 'Solo Ulises, Johan, Jairo, Dylan o el súper usuario pueden cambiar cosas en Empaque.' }));

router.get('/config', async (req, res) => {
  try {
    res.json({ ...(await leerConfigEmpaque()), puedeEditar: puedeCambiarHora(req.user), puedeEditarEmpaque: puedeEditarEmpaque(req.user), puedeTraer: puedeTraerEmpaque(req.user) });
  } catch (err) {
    enviarError(res, err, 'Error al leer la hora de cierre');
  }
});

router.put('/config', async (req, res) => {
  try {
    if (!puedeCambiarHora(req.user)) return res.status(403).json({ error: 'Solo Johan o el súper usuario cambian la hora de cierre.' });
    const horaCierre = String(req.body?.horaCierre || '').trim();
    if (!horaValida(horaCierre)) return res.status(400).json({ error: 'Hora inválida (HH:MM).' });
    const hoy = ymdCR();
    const doc = (await EmpaqueConfig.findById('config')) || new EmpaqueConfig({ _id: 'config' });
    // ⏪ El cierre anterior (ayer, o el viernes si hoy es lunes/fin de semana): arranca lo de hoy
    const ayer = cierreAntes(hoy, Object.fromEntries(doc.dias), horaValida(doc.horaCierre) ? doc.horaCierre : '15:00').dia;
    const limite = ymdCR(new Date(Date.now() - 14 * 24 * 3600000));
    // 🧹 Se guardan los últimos 14 días (el cierre de ayer es el inicio de hoy)
    for (const k of [...doc.dias.keys()]) if (k < limite) doc.dias.delete(k);
    if (req.body?.soloHoy) doc.dias.set(hoy, horaCierre);
    else {
      // ⏪ El cierre anterior fue con la hora de siempre de antes: se anota para que el inicio de hoy no cambie
      if (!doc.dias.has(ayer)) doc.dias.set(ayer, horaValida(doc.horaCierre) ? doc.horaCierre : '15:00');
      doc.horaCierre = horaCierre;
      doc.dias.delete(hoy);
    }
    doc.por = req.user.name;
    doc.at = new Date();
    await doc.save();
    const config = await leerConfigEmpaque();
    req.app.get('io')?.to(ADMIN_ROOM).emit('empaqueConfig', config);
    res.json({ ...config, puedeEditar: true, puedeEditarEmpaque: puedeEditarEmpaque(req.user), puedeTraer: puedeTraerEmpaque(req.user) });
  } catch (err) {
    enviarError(res, err, 'Error al guardar la hora de cierre');
  }
});

/* ================= LISTA =================
   vista=abiertos (todos) | entregados (últimos 150). q = cliente, número, camiseta, guía, observación, empacador o vendedor.
   ⚡ desde=ISO (dic-2026, para que /empaque cargue rápido): solo los abiertos que la página puede mostrar desde esa fecha
   (el inicio de la tanda del día que se ve). Es un "por si acaso de más": la página sigue filtrando igual que antes.
     - mayoristas / apartados / sin fecha (entregaEl): todos
     - alguna camiseta entró desde esa fecha (lo del día y lo que sale mañana)
     - alguna camiseta por sacar del paquete (anulada + alistada sin "ya la saqué"), aunque sea vieja
     - alguna camiseta con "no se encontró" sin alistar ni anular (aviso rojo de quien creó el empaque)
   Con q se busca en TODOS los abiertos (sin desde). Sin desde (frontend viejo) trae todos, como antes.
   La lista no trae guia.datos (pesa ~1/4): solo guia.conDatos: true; el PDF pide el empaque completo con GET /:id. */
router.get('/', async (req, res) => {
  try {
    if (req.query.vista !== 'entregados') await entregarMayoristasListos(req.app.get('io'));
    const vista = req.query.vista === 'entregados' ? 'Entregado' : 'Abierto';
    const filtro = { estado: vista };
    const q = normCliente(req.query.q || '');
    const desde = req.query.desde ? new Date(String(req.query.desde)) : null;
    if (vista === 'Abierto' && !q && desde && !Number.isNaN(desde.getTime())) {
      filtro.$or = [
        { entregaEl: { $nin: ['', null] } },
        { 'items.agregadoAt': { $gte: desde } },
        { items: { $elemMatch: { 'anulada.at': { $ne: null }, 'alistado.at': { $ne: null }, 'quitada.at': null } } },
        { items: { $elemMatch: { 'noEncontrada.at': { $ne: null }, 'alistado.at': null, 'anulada.at': null } } },
      ];
    }
    let lista = await Empaque.find(filtro, { eventos: 0, 'guia.datos': 0 })
      .sort(vista === 'Entregado' ? { 'entregado.at': -1 } : { cambioAt: -1 })
      .limit(vista === 'Entregado' ? 150 : 1500)
      .lean();
    if (q) {
      const palabras = q.split(' ');
      lista = lista.filter((e) => {
        const texto = normCliente([
          `#${e.numero}`, e.numero, e.cliente, e.telefono, e.guia?.numero, e.creadoPor, e.nota, e.empacador, e.apartado && `apartado ${e.apartado}`,
          ...e.items.flatMap((i) => [i.camiseta, i.talla, i.dorsal, i.vendedor]),
        ].join(' '));
        return palabras.every((p) => texto.includes(p));
      });
    }
    // 🖨️ ¿Cuáles tienen datos para reimprimir? (para mostrar el botón PDF sin mandar los datos)
    const conGuia = lista.filter((e) => e.guia?.numero).map((e) => e._id);
    const conDatos = new Set(conGuia.length
      ? (await Empaque.find({ _id: { $in: conGuia }, 'guia.datos': { $ne: null } }, { _id: 1 }).lean()).map((e) => String(e._id))
      : []);
    res.json(lista.map((e) => conResumen(e.guia && conDatos.has(String(e._id)) ? { ...e, guia: { ...e.guia, conDatos: true } } : e)));
  } catch (err) {
    enviarError(res, err, 'Error al cargar los empaques');
  }
});

/* ================= ⚠️ MIS CAMISETAS QUE NO SE ENCONTRARON (burbuja de la izquierda, App.jsx) =================
   Las camisetas con la alerta "no se encontró" (sin alistar ni anular) de los empaques abiertos que creó este usuario. */
router.get('/mis-no-encontradas', async (req, res) => {
  try {
    const yo = sinTildes(req.user?.name);
    const empaques = await Empaque.find({ estado: 'Abierto', 'items.noEncontrada.at': { $exists: true } }, { eventos: 0 }).lean();
    const lista = empaques
      // 🌐 Las de ventas web (creadoPor "Tienda Online", que no es nadie) le salen al súper usuario (dic-2026)
      .filter((e) => (e.creadoPor && sinTildes(e.creadoPor) === yo) || (e.web?.ordenId && req.user?.isSuperUser))
      .flatMap((e) => (e.items || [])
        .filter((it) => it.noEncontrada?.at && !it.alistado?.at && !it.anulada?.at && !it.sacada)
        .map((it) => ({ empaqueId: String(e._id), numero: e.numero, cliente: e.cliente, item: it })))
      .sort((a, b) => new Date(b.item.noEncontrada.at) - new Date(a.item.noEncontrada.at));
    res.json(lista);
  } catch (err) {
    enviarError(res, err, 'Error al cargar las camisetas no encontradas');
  }
});

/* ================= SUGERENCIAS AL VENDER =================
   Empaques ABIERTOS cuyo cliente se parece a lo que se está escribiendo en el modal de venta.
   🔒 Solo los que todavía aceptan ventas: un empaque normal de una tanda ya cerrada (pasó la hora de cierre) no sale;
   un mayorista sí, hasta el cierre de su día.
   paraGuia=1 (desde /guias, para pegarle una guía hecha a mano): todos los abiertos, aunque ya hayan cerrado;
   sin nombre trae los más recientes sin guía. */
/** 📌 ¿Sale hoy en /empaque? (para pegar una guía: solo los que se ven hoy, no los viejos que quedaron abiertos)
 *  Mayorista: su día es hoy, futuro o sin fecha; si ya pasó, solo si le queda algo sin alistar (o por sacar).
 *  Normal: tiene camisetas que entraron desde el cierre anterior y no se alistaron antes de hoy (o por sacar). */
function saleHoyEnEmpaque(e, config) {
  const { hoy, diaAnterior, horaAyer } = config;
  const medianoche = corteDeDia(hoy, '00:00');
  const items = (e.items || []).filter((i) => !i.anulada?.at || porSacar(i));
  const alistadaAntes = (i) => i.alistado?.at && new Date(i.alistado.at) < medianoche && !porSacar(i);
  if (e.entregaEl) return e.entregaEl >= hoy || items.some((i) => porSacar(i) || !alistadaAntes(i));
  const desde = corteDeDia(diaAnterior, horaAyer);
  return items.some((i) => porSacar(i) || (new Date(i.agregadoAt || 0) >= desde && !alistadaAntes(i)));
}

// 🔒 ¿Esta guía ya está asignada a un empaque? ?tipo=Mensajero|Correos&numero= → { asignada: null | { empaque, cliente, empaqueId } }
router.get('/guia-asignada', async (req, res) => {
  try {
    const numero = String(req.query.numero || '').trim();
    const tipo = String(req.query.tipo || '');
    res.json({ asignada: numero && tipo ? await guiaAsignadaA(tipo, numero) : null });
  } catch (err) {
    enviarError(res, err, 'Error al revisar la guía');
  }
});

router.get('/sugerencias', async (req, res) => {
  try {
    const paraGuia = req.query.paraGuia === '1';
    const q = normCliente(req.query.q || '');
    const palabras = q.split(' ').filter((p) => p.length >= 2);
    if (!palabras.length && !paraGuia) return res.json([]);
    await entregarMayoristasListos(req.app.get('io')); // ✅ un mayorista que ya salió no se ofrece
    // ⚡ Dos pasos (dic-2026, antes cargaba TODOS los abiertos con camisetas y guías, ~1,2 MB, en cada búsqueda):
    //    1) liviano (sin camisetas): los que coinciden con el nombre (sin nombre, para guía: los que no tienen guía);
    //    2) completo (sin guia.datos) solo de esos. Mismo resultado: el filtro de abajo es igual que antes.
    const coincidenCon = (clienteNorm) => {
      const suyas = (clienteNorm || '').split(' ');
      return palabras.filter((p) => suyas.some((s) => s.startsWith(p) || p.startsWith(s))).length;
    };
    const livianos = await Empaque.find({ estado: 'Abierto' }, { clienteNorm: 1, 'guia.numero': 1 }).lean();
    const ids = livianos.filter((e) => (palabras.length ? coincidenCon(e.clienteNorm) > 0 : !e.guia?.numero)).map((e) => e._id);
    const todos = ids.length
      ? await Empaque.find({ _id: { $in: ids } }, { numero: 1, cliente: 1, clienteNorm: 1, entrega: 1, pago: 1, monto: 1, entregaEl: 1, apartado: 1, items: 1, 'guia.tipo': 1, 'guia.numero': 1, cambioAt: 1, createdAt: 1, empacador: 1 }).lean()
      : [];
    const config = await leerConfigEmpaque();
    const abiertos = todos.filter((e) => (paraGuia ? saleHoyEnEmpaque(e, config) : aceptaVentas(e, config)));
    const puntuados = abiertos
      .map((e) => {
        const coinciden = coincidenCon(e.clienteNorm);
        // 🧩 También es completo si TODO el nombre del empaque (2+ palabras) está en lo escrito:
        //    guía "Pablo Daniel Chinchilla Gonzalez" → empaque "Pablo Daniel Chinchilla" (antes lo escondía el de 4 palabras)
        const suyas = (e.clienteNorm || '').split(' ').filter((s) => s.length >= 2);
        const cubierto = suyas.length >= 2 && suyas.every((s) => palabras.some((p) => s.startsWith(p) || p.startsWith(s)));
        const completo = palabras.length > 0 && (coinciden === palabras.length || cubierto);
        return { e, coinciden, completo, puntos: e.clienteNorm === q && q ? 100 : coinciden };
      });
    // 🔎 Si alguno trae TODAS las palabras ("jose brice" → José … Briceño), solo esos; si no, los que traen alguna
    const conTodas = puntuados.some((x) => x.completo);
    const lista = puntuados
      .filter((x) => (palabras.length ? (conTodas ? x.completo : x.puntos > 0) : !x.e.guia?.numero))
      .sort((a, b) => b.puntos - a.puntos || new Date(b.e.cambioAt) - new Date(a.e.cambioAt))
      .slice(0, paraGuia ? 10 : 5);
    res.json(lista.map(({ e }) => {
      const { items, ...resto } = conResumen(e);
      return { ...resto, items: undefined, guia: e.guia ? { tipo: e.guia.tipo, numero: e.guia.numero } : undefined };
    }));
  } catch (err) {
    enviarError(res, err, 'Error al buscar empaques');
  }
});

/* ================= DESDE EL HISTORIAL =================
   { historyIds: [], empaqueId? , nuevo?: { cliente, telefono, entrega, pago, monto, nota } } */
router.post('/desde-historial', requireEmpaque, async (req, res) => {
  try {
    const ids = (Array.isArray(req.body?.historyIds) ? req.body.historyIds : []).filter((id) => mongoose.isValidObjectId(id)).slice(0, 60);
    if (!ids.length) return res.status(400).json({ error: 'Escogé al menos una venta.' });
    const logs = await History.find({ _id: { $in: ids } }).sort({ date: 1 }).lean();
    const ventas = logs.filter((l) => /vendi|rebaj/i.test(l.action || ''));
    if (!ventas.length) return res.status(400).json({ error: 'Esos registros no son ventas.' });
    const empaqueId = mongoose.isValidObjectId(req.body?.empaqueId) ? req.body.empaqueId : null;
    const r = await agregarVentasAEmpaque({
      destino: empaqueId ? { empaqueId, nuevo: req.body?.nuevo || {} } : { nuevo: req.body?.nuevo || {} },
      logs: ventas,
      por: req.user.name,
      io: req.app.get('io'),
    });
    res.json({ empaque: conResumen(r.empaque), agregadas: r.agregadas, repetidas: r.repetidas, noVentas: logs.length - ventas.length, cerradoEn: r.cerradoEn });
  } catch (err) {
    enviarError(res, err, 'Error al mandar al empaque');
  }
});

/* ================= 🧑‍🔧 REPARTIR LOS SIN EMPACADOR (empaques de antes del reparto por turnos) =================
   Los abiertos sin empacador se reparten por turnos en orden de número. Cualquiera con sesión. */
router.post('/repartir', requireEmpaque, async (req, res) => {
  try {
    const sin = await Empaque.find({ estado: 'Abierto', $or: [{ empacador: '' }, { empacador: { $exists: false } }] }).sort({ numero: 1 });
    const io = req.app.get('io');
    for (const e of sin) {
      e.empacador = await siguienteEmpacador();
      evento(e, `Repartido a ${e.empacador}`, req.user.name);
      await e.save();
      emitirEmpaque(io, e);
    }
    res.json({ repartidos: sin.length });
  } catch (err) {
    enviarError(res, err, 'Error al repartir los empaques');
  }
});

/* ================= UNO (para hacerle la guía justo después de la venta) ================= */
router.get('/:id', async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    const o = conResumen(e);
    delete o.eventos;
    res.json(o);
  } catch (err) {
    enviarError(res, err, 'Error al cargar el empaque');
  }
});

/* ================= 🧑‍🔧 EMPACADOR =================
   { empacador: 'Ulises' | 'Johan' | '' } (uno de EMPAQUE_EMPACADORES; '' = sin asignar). Cualquiera con sesión. */
router.put('/:id/empacador', requireEmpaque, async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    const pedido = String(req.body?.empacador || '').trim();
    const empacador = pedido ? empacadoresEmpaque().find((x) => sinTildes(x) === sinTildes(pedido)) : '';
    if (pedido && !empacador) return res.status(400).json({ error: 'Ese empacador no está en la lista.' });
    if ((e.empacador || '') === empacador) return res.json(conResumen(e));
    e.empacador = empacador;
    evento(e, empacador ? `Se lo asignó a ${empacador}` : 'Quitó el empacador', req.user.name);
    await guardarYResponder(req, res, e);
  } catch (err) {
    enviarError(res, err, 'Error al asignar el empacador');
  }
});

/* ================= EDITAR DATOS ================= */
router.put('/:id', requireEmpaque, async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    const datos = datosEmpaque(req.body);
    if (datos.cliente === '') return res.status(400).json({ error: 'El cliente no puede quedar vacío.' });
    Object.assign(e, datos);
    if (datos.entregaEl !== undefined) e.entregaAntes = ''; // 🗓️ le pusieron el día a mano: "Ya no se entrega hoy" lo deja sin fecha
    evento(e, 'Editó los datos del empaque', req.user.name);
    await guardarYResponder(req, res, e);
  } catch (err) {
    enviarError(res, err, 'Error al guardar el empaque');
  }
});

// 📝 Observación después de la venta: quien mandó el empaque (creadoPor) o el súper usuario.
// { nota, notaAntes }: notaAntes = la que se veía al abrir; si ya no es la misma (otra venta le sumó algo), 409 para no pisarla.
router.put('/:id/nota', async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    const esDueno = sinTildes(e.creadoPor) && sinTildes(e.creadoPor) === sinTildes(req.user.name);
    if (!req.user.isSuperUser && !esDueno) return res.status(403).json({ error: `Solo ${e.creadoPor || 'quien mandó este empaque'} o el súper usuario pueden cambiar la observación.` });
    if (e.estado !== 'Abierto') return res.status(409).json({ error: 'Este empaque ya se entregó.' });
    if (typeof req.body?.nota !== 'string') return res.status(400).json({ error: 'Falta la observación.' });
    const { nota } = datosEmpaque({ nota: req.body.nota });
    const antes = e.nota || '';
    if (typeof req.body.notaAntes === 'string' && req.body.notaAntes !== antes) {
      return res.status(409).json({ error: `La observación cambió mientras escribías. Ahora dice: "${antes || '(vacía)'}". Cerrá y abrila de nuevo.` });
    }
    if (nota === antes) return res.json(conResumen(e));
    e.nota = nota;
    evento(e, nota ? `${antes ? 'Cambió' : 'Agregó'} la observación: ${nota}` : 'Quitó la observación', req.user.name);
    await guardarYResponder(req, res, e);
  } catch (err) {
    enviarError(res, err, 'Error al guardar la observación');
  }
});

// 📦 Mayorista de otro día (o sin fecha) → a alistar hoy. Lo puede hacer un editor de empaque o quien lo mandó (creadoPor).
router.post('/:id/empacar-hoy', async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    const esDueno = sinTildes(e.creadoPor) && sinTildes(e.creadoPor) === sinTildes(req.user.name);
    if (!puedeEditarEmpaque(req.user) && !esDueno) return res.status(403).json({ error: 'Solo quien mandó este mayorista o los de Empaque lo pueden mandar a alistar.' });
    const hoy = ymdCR(new Date());
    if (e.estado !== 'Abierto' || !e.entregaEl || e.entregaEl <= hoy) return res.status(409).json({ error: 'Este empaque ya está para hoy.' });
    e.entregaAntes = e.entregaEl; // 👈 para poder devolverlo con "Ya no se entrega hoy"
    e.entregaEl = hoy;
    evento(e, 'Se entrega hoy (lo mandó a alistar hoy)', req.user.name);
    await guardarYResponder(req, res, e);
  } catch (err) {
    enviarError(res, err, 'Error al mandar a alistar');
  }
});

// ↩️ "Ya no se entrega hoy": el mayorista vuelve al día que tenía antes de "Se entrega hoy" (si ese día ya pasó o no tenía, queda sin fecha)
// y sale de Por alistar de hoy; sigue en Mayoristas. Mismos permisos que empacar-hoy. Los checks de alistado se quedan como estaban.
router.post('/:id/no-empacar-hoy', async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    const esDueno = sinTildes(e.creadoPor) && sinTildes(e.creadoPor) === sinTildes(req.user.name);
    if (!puedeEditarEmpaque(req.user) && !esDueno) return res.status(403).json({ error: 'Solo quien mandó este mayorista o los de Empaque lo pueden cambiar.' });
    const hoy = ymdCR(new Date());
    if (e.estado !== 'Abierto' || !e.entregaEl || e.entregaEl > hoy) return res.status(409).json({ error: 'Este mayorista no está para hoy.' });
    e.entregaEl = e.entregaAntes && e.entregaAntes > hoy ? e.entregaAntes : '9999-12-31';
    e.entregaAntes = '';
    evento(e, `Ya no se entrega hoy (${e.entregaEl === '9999-12-31' ? 'queda sin fecha' : `vuelve al ${e.entregaEl}`})`, req.user.name);
    await guardarYResponder(req, res, e);
  } catch (err) {
    enviarError(res, err, 'Error al cambiar el día');
  }
});

// 🚚 Cambiar cómo se entrega (si se escogió mal al vender): quien mandó el empaque (creadoPor) o el súper usuario.
// { entrega: mensajero|correos|tienda|'' }. Si ya tenía una guía de otro tipo, la guía se quita (sigue en /guias).
router.put('/:id/entrega', async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    const esDueno = sinTildes(e.creadoPor) && sinTildes(e.creadoPor) === sinTildes(req.user.name);
    if (!req.user.isSuperUser && !esDueno) return res.status(403).json({ error: `Solo ${e.creadoPor || 'quien mandó este empaque'} o el súper usuario pueden cambiar la entrega.` });
    const entrega = ['', 'mensajero', 'correos', 'tienda'].includes(req.body?.entrega) ? req.body.entrega : null;
    if (entrega === null) return res.status(400).json({ error: 'Entrega no válida.' });
    const TXT = { '': 'Sin definir', mensajero: 'Mensajero', correos: 'Correos', tienda: 'Recoge en tienda' };
    const antes = e.entrega || '';
    let quitada = null; // 🔓 guía que se quita por el cambio
    e.entrega = entrega;
    if (e.guia?.numero) {
      const tipoGuia = String(e.guia.tipo || '').toLowerCase();
      if (tipoGuia === 'pdf' && (entrega === 'mensajero' || entrega === 'correos')) {
        e.set('guia.tipo', TXT[entrega]); // 📄 guía PDF: solo cambia el tipo
      } else if (entrega && tipoGuia !== entrega) { // '' (sin definir) no quita la guía
        const pdfId = e.guia.pdf?.id;
        evento(e, `Quitó la guía ${e.guia.numero} (cambió la entrega)`, req.user.name);
        quitada = { tipo: e.guia.tipo, numero: e.guia.numero, pdf: pdfId ? { id: pdfId } : undefined };
        e.guia = undefined;
        if (pdfId) await EmpaqueGuiaPdf.deleteOne({ _id: pdfId }).catch(() => {});
      }
    }
    evento(e, `Cambió la entrega: ${TXT[antes]} → ${TXT[entrega]}`, req.user.name);
    await e.save();
    await soltarGuia(quitada, e._id);
    emitirEmpaque(req.app.get('io'), e);
    res.json(conResumen(e));
  } catch (err) {
    enviarError(res, err, 'Error al cambiar la entrega');
  }
});

/* ================= CHECK "YA LA ALISTÉ" ================= */
router.post('/:id/alistar', requireEmpaque, async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    const it = e.items.id(req.body?.itemId);
    if (!it) return res.status(404).json({ error: 'Esa camiseta ya no está en el empaque.' });
    if (it.anulada?.at) return res.status(409).json({ error: 'Esa venta se anuló.' });
    const listo = req.body?.listo !== false;
    it.alistado = listo ? { por: req.user.name, at: new Date() } : undefined;
    if (listo) it.noEncontrada = undefined; // ⚠️ ya apareció
    await guardarYResponder(req, res, e);
    if (e.web?.ordenId) await alistadoEmpaqueAOrden(e, it.webIndex, req.app.get('io')); // 🌐 el mismo check en /ventas-web
  } catch (err) {
    enviarError(res, err, 'Error al guardar el check');
  }
});

/* ================= CHECK "YA SE TRAJO" (burbujas Bodega 1 / Bodega 2 / Tienda) ================= */
router.post('/:id/traida', requireTraida, async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    const it = e.items.id(req.body?.itemId);
    if (!it) return res.status(404).json({ error: 'Esa camiseta ya no está en el empaque.' });
    const lista = req.body?.lista !== false;
    it.traida = lista ? { por: req.user.name, at: new Date() } : undefined;
    if (lista) it.noEncontrada = undefined; // ⚠️ ya apareció
    await guardarYResponder(req, res, e);
  } catch (err) {
    enviarError(res, err, 'Error al guardar el check');
  }
});

/* ================= ⚠️ ALERTA "NO SE ENCONTRÓ" (burbujas) =================
   POST { itemId, alerta: true|false }: fueron a traer la camiseta y no estaba. La tarjeta y la burbuja la muestran en rojo
   y a quien creó el empaque le sale el aviso arriba en /empaque. La ponen los de las burbujas (requireTraida); la quitan ellos
   o quien creó el empaque (ya lo resolvió). Marcar "ya se trajo" o alistarla también la quita. */
router.post('/:id/no-encontrada', async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    const it = e.items.id(req.body?.itemId);
    if (!it) return res.status(404).json({ error: 'Esa camiseta ya no está en el empaque.' });
    const alerta = req.body?.alerta !== false;
    const esCreador = Boolean(e.creadoPor) && sinTildes(e.creadoPor) === sinTildes(req.user?.name);
    if (!puedeTraerEmpaque(req.user) && !(esCreador && !alerta)) {
      return res.status(403).json({ error: 'Solo Ulises, Johan, Jairo, Dylan o el súper usuario pueden poner la alerta.' });
    }
    if (alerta) {
      it.noEncontrada = { por: req.user.name, at: new Date() };
      it.traida = undefined;
    } else it.noEncontrada = undefined;
    evento(e, `${alerta ? '⚠️ No se encontró' : 'Quitó la alerta de'} ${it.camiseta}${it.talla ? ` ${it.talla}` : ''}`, req.user.name);
    await guardarYResponder(req, res, e);
  } catch (err) {
    enviarError(res, err, 'Error al guardar la alerta');
  }
});

/* ================= 🔁 CAMBIAR UNA CAMISETA QUE NO SE ENCONTRÓ POR OTRA =================
   POST { itemId, productId, talla, ubicacion: 'Tienda'|'Bodega 1'|'Bodega 2', dorsal? } — quien creó el empaque o los de Empaque.
   dorsal (si la nueva es numerable): { name, number } = esa impresión (se rebaja aquí y en la hermana Player/Fan, queda en
   History.dorsalRefundData para que "Devolver al stock" la devuelva) · '' = lisa · sin el campo = conserva la impresión de antes.
   Rebaja 1 de la camiseta nueva (atómico, 409 si ya no hay), deja un 'ajustó stock' en el historial (no comisiona: la venta
   original sigue igual y no se devuelve, porque esa camiseta no está) y en el empaque la fila vieja se reemplaza por la nueva
   (misma hora de entrada, así sigue en la misma tanda; conserva la impresión y el webIndex). "Devolver al stock" en /history la deshace. */
const CAMPO_UBIC = { Tienda: 'tienda', 'Bodega 1': 'stock', 'Bodega 2': 'bodega' };
router.post('/:id/cambiar-camiseta', async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    const esCreador = Boolean(e.creadoPor) && sinTildes(e.creadoPor) === sinTildes(req.user?.name);
    if (!esCreador && !puedeEditarEmpaque(req.user)) return res.status(403).json({ error: 'Solo quien creó el empaque (o los de Empaque) puede cambiar la camiseta.' });
    if (e.estado !== 'Abierto') return res.status(409).json({ error: 'Ese empaque ya se entregó.' });
    const it = e.items.id(req.body?.itemId);
    if (!it || it.anulada?.at || it.sacada) return res.status(404).json({ error: 'Esa camiseta ya no está en el empaque.' });
    if (it.alistado?.at) return res.status(409).json({ error: 'Esa camiseta ya se alistó.' });

    const { productId, ubicacion } = req.body || {};
    const talla = String(req.body?.talla || '').trim();
    const campo = CAMPO_UBIC[ubicacion];
    if (!mongoose.isValidObjectId(productId) || !campo || !talla || /[.$]/.test(talla)) return res.status(400).json({ error: 'Escogé la camiseta, la talla y de dónde sale.' });

    // 👕 Impresión escogida para la nueva (solo si es numerable)
    const pideDorsal = req.body && Object.prototype.hasOwnProperty.call(req.body, 'dorsal');
    const d = req.body?.dorsal;
    const impresion = d && typeof d === 'object' && (String(d.name || '').trim() || String(d.number || '').trim())
      ? { name: String(d.name || '').trim().slice(0, 60), number: String(d.number || '').trim().slice(0, 10) } : null;
    if (impresion) {
      const p0 = await Product.findById(productId, { isNumerable: 1, dorsalOptions: 1 }).lean();
      if (!p0?.isNumerable) return res.status(400).json({ error: 'Esa camiseta no lleva impresiones.' });
      if (!(p0.dorsalOptions || []).some((o) => esMismaImpresion(o, impresion) && Number(o.quantity) > 0)) {
        return res.status(409).json({ error: `Ya no quedan impresiones de ${impresion.name.toUpperCase()} #${impresion.number}.` });
      }
    }

    // 📉 Rebajar 1 solo si todavía hay (atómico)
    const ruta = `${campo}.${talla}`;
    const prod = await Product.findOneAndUpdate({ _id: productId, [ruta]: { $gte: 1 } }, { $inc: { [ruta]: -1 } }, { new: true });
    if (!prod) return res.status(409).json({ error: `Ya no hay de esa talla en ${ubicacion}.` });
    const ahora = Number(prod[campo]?.[talla]) || 0;
    const io = req.app.get('io');

    // 👕 Rebajar la impresión aquí y en la hermana (Player ↔ Fan); si justo se acabó, se devuelve la camiseta
    let descontados = [];
    if (impresion) {
      const hecho = await cambiarProducto(prod._id, (doc) => {
        const opciones = (doc.dorsalOptions || []).map((o) => ({ ...o }));
        const bajadas = rebajarEnOpciones(opciones, [impresion]);
        return bajadas.length ? { vigilar: ['dorsalOptions'], set: { dorsalOptions: opciones }, bajadas } : null;
      });
      const aqui = hecho?.bajadas || [];
      if (!aqui.length) {
        await Product.updateOne({ _id: prod._id }, { $inc: { [ruta]: 1 } });
        return res.status(409).json({ error: `Ya no quedan impresiones de ${impresion.name.toUpperCase()} #${impresion.number}.` });
      }
      descontados = [...aqui.map((h) => ({ productId: String(prod._id), ...h })), ...(await rebajarEnHermanos(prod, [impresion], io))];
    }
    const textoDorsal = impresion ? ` | 👕 Dorsal Impreso: ${impresion.name.toUpperCase()} #${impresion.number}` : '';

    const vieja = `${it.camiseta}${it.talla ? ` (${it.talla})` : ''}${it.ubicacion ? ` · ${it.ubicacion}` : ''}`;
    const log = await crearHistorial({
      user: req.user.name,
      action: 'ajustó stock',
      item: `${prod.name} (${prod.type})`,
      date: new Date(),
      productId: String(prod._id),
      details: `👤 Cliente: ${e.cliente} | [ID:${prod._id}] | 🔁 Cambio en empaque #${e.numero} (no se encontró ${vieja}) | ${ubicacion}[${talla}]: ${ahora + 1} → ${ahora}${textoDorsal}`,
      dorsalRefundData: impresion
        ? { name: impresion.name.toUpperCase(), number: impresion.number, teamFont: prod.teamFont, impresiones: [impresion], descontados }
        : undefined,
    });
    if (!log) throw new Error('No se pudo guardar el historial del cambio');
    emitProductUpdate(io, (await Product.findById(prod._id))?.toObject());

    // 📦 La fila nueva toma el lugar de la vieja
    const [fila] = itemsDeVenta(log.toObject(), prod);
    const idx = e.items.findIndex((x) => String(x._id) === String(it._id));
    const nueva = {
      ...fila, dorsal: pideDorsal ? (fila.dorsal || '') : (it.dorsal || ''), agregadoAt: it.agregadoAt || new Date(), webIndex: it.webIndex,
      nueva: e.items.some((x) => x.alistado?.at), cambioDe: vieja,
    };
    e.items.splice(idx, 1, nueva);
    e.cambioAt = new Date();
    evento(e, `🔁 Cambió ${vieja} (no se encontró) por ${prod.name} (${talla})${impresion ? ` 👕 ${impresion.name.toUpperCase()} #${impresion.number}` : ''} · ${ubicacion}`, req.user.name);
    try {
      await e.save();
    } catch (err) {
      // ↩️ Otro tocó el empaque en ese instante: se deshace la rebaja (si no, al reintentar se rebajaba dos veces)
      await Product.updateOne({ _id: prod._id }, { $inc: { [ruta]: 1 } });
      if (descontados.length) await devolverImpresiones({ dorsalRefundData: { descontados } }, prod, io);
      await History.deleteOne({ _id: log._id });
      emitProductUpdate(io, (await Product.findById(prod._id))?.toObject());
      if (err?.name === 'VersionError') return res.status(409).json({ error: 'Alguien cambió ese empaque en este momento. Probá de nuevo.' });
      throw err;
    }
    await guardarYResponder(req, res, e);
  } catch (err) {
    enviarError(res, err, 'Error al cambiar la camiseta');
  }
});

/* ================= YA LA SAQUÉ (camiseta anulada que estaba alistada) ================= */
router.post('/:id/quitada', requireEmpaque, async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    const it = e.items.id(req.body?.itemId);
    if (!it || !it.anulada?.at) return res.status(404).json({ error: 'Esa camiseta no está anulada.' });
    it.quitada = { por: req.user.name, at: new Date() };
    evento(e, `Sacó del paquete ${it.camiseta}${it.talla ? ` ${it.talla}` : ''} (${it.sacada ? 'la sacaron del pedido' : 'venta anulada'})`, req.user.name);
    // 🗑️ Era lo último: el empaque ya no tiene nada que mandar
    if (empaqueVacio(e)) {
      await Empaque.deleteOne({ _id: e._id });
      await soltarGuia(e.guia, e._id);
      emitirEmpaqueEliminado(req.app.get('io'), e._id);
      return res.json({ _id: String(e._id), estado: 'Eliminado' });
    }
    await guardarYResponder(req, res, e);
  } catch (err) {
    enviarError(res, err, 'Error al guardar');
  }
});

/* ================= SACAR UNA CAMISETA DEL EMPAQUE (no toca la venta ni el stock) ================= */
router.delete('/:id/items/:itemId', requireEmpaque, async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    const it = e.items.id(req.params.itemId);
    if (!it) return res.status(404).json({ error: 'Esa camiseta ya no está en el empaque.' });
    // 🔒 Pasada la hora de cierre, lo que entró antes ya no se cambia
    const config = await leerConfigEmpaque();
    const { corte, cerrado, hoy } = config;
    const mayoristaFuturo = e.entregaEl && e.entregaEl > hoy; // 🗓️ todavía no es su día: se puede cambiar
    if (cerrado && !mayoristaFuturo && !req.user?.isSuperUser && new Date(it.agregadoAt) < corte) return res.status(409).json({ error: 'Ya pasó la hora de cierre: no se puede cambiar.' });
    const nombre = `${it.camiseta}${it.talla ? ` ${it.talla}` : ''}`;
    const webIndex = it.webIndex;
    // ❌ Ya estaba alistada: queda como "QUITAR DEL PAQUETE" (Con cambios) hasta que toquen "Ya la saqué".
    //    Se suelta la venta (historyId) para que se pueda mandar a otro empaque.
    if (hayQueSacar(e, it, config)) {
      it.anulada = { por: req.user.name, at: new Date() };
      it.sacada = true;
      it.historyId = '';
    } else it.deleteOne();
    e.cambioAt = new Date();
    evento(e, `Sacó ${nombre} del empaque (la venta sigue igual)`, req.user.name);
    await guardarYResponder(req, res, e);
    if (e.web?.ordenId) await alistadoEmpaqueAOrden(e, webIndex, req.app.get('io'));
  } catch (err) {
    enviarError(res, err, 'Error al sacar la camiseta');
  }
});

/* ================= GUÍA =================
   { tipo: Mensajero|Correos, numero, datos? } — la guía se genera con los mismos endpoints de /guias
   (GuiaPedidoModal) y aquí solo se anota. Se guarda cuántas camisetas había para avisar si después cambia. */
router.put('/:id/guia', async (req, res) => {
  let apartada = null; // 🔒 si algo falla después de apartarla, se suelta
  try {
    const e = await cargar(req, res);
    if (!e) return;
    const numero = String(req.body?.numero || '').trim().slice(0, 60);
    const tipo = ['Correos', 'Mensajero'].includes(req.body?.tipo) ? req.body.tipo : '';
    if (!numero || !tipo) return res.status(400).json({ error: 'Falta el número o el tipo de guía.' });
    const datos = req.body?.datos && typeof req.body.datos === 'object' ? req.body.datos : undefined;
    const camisetas = e.items.filter((i) => !i.anulada?.at).length;
    // 🔒 Una guía ya asignada a otro empaque no se vuelve a asignar (409)
    if (await asignarGuia(tipo, numero, e, req.user.name)) apartada = { guia: { tipo, numero }, id: e._id };
    const anterior = e.guia?.numero ? { tipo: e.guia.tipo, numero: e.guia.numero, pdf: e.guia.pdf?.id ? { id: e.guia.pdf.id } : undefined } : null;
    e.guia = { tipo, numero, datos, at: new Date(), por: req.user.name, camisetas };
    e.entrega = tipo === 'Correos' ? 'correos' : 'mensajero'; // 🚚 la guía define la entrega (sin definir → Correos o Mensajero)
    // Ya quedó todo en la guía: las "nuevas" dejan de serlo
    e.items.forEach((i) => { i.nueva = false; });
    evento(e, `Guía ${tipo} ${numero} (${camisetas} ${camisetas === 1 ? 'camiseta' : 'camisetas'})`, req.user.name);
    await e.save();
    apartada = null;
    if (anterior && (anterior.tipo !== tipo || anterior.numero !== numero)) await soltarGuia(anterior, e._id); // la que se reemplazó queda libre
    emitirEmpaque(req.app.get('io'), e);
    res.json(conResumen(e));
  } catch (err) {
    if (apartada) await soltarGuia(apartada.guia, apartada.id);
    enviarError(res, err, 'Error al guardar la guía');
  }
});

// ✔️ "La guía sigue bien así" (agregaron/anularon pero el monto no cambia): se quita el aviso
router.post('/:id/guia/revisada', requireEmpaque, async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    if (!e.guia?.numero) return res.status(409).json({ error: 'Este empaque no tiene guía.' });
    e.set('guia.camisetas', e.items.filter((i) => !i.anulada?.at).length);
    evento(e, `Revisó la guía ${e.guia.numero}: queda igual`, req.user.name);
    await guardarYResponder(req, res, e);
  } catch (err) {
    enviarError(res, err, 'Error al guardar');
  }
});

router.delete('/:id/guia', async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    // ✕ Desasignar la guía (si se pegó la que no era; sigue en /guias): solo quien mandó el empaque (creadoPor) o el súper usuario
    const esDueno = sinTildes(e.creadoPor) && sinTildes(e.creadoPor) === sinTildes(req.user.name);
    if (!req.user.isSuperUser && !esDueno) return res.status(403).json({ error: `Solo ${e.creadoPor || 'quien mandó este empaque'} o el súper usuario pueden quitar esta guía.` });
    if (e.guia?.numero) evento(e, `Quitó la guía ${e.guia.tipo || ''} ${e.guia.numero} del empaque`.replace(/\s+/g, ' '), req.user.name);
    const pdfId = e.guia?.pdf?.id;
    const quitada = e.guia?.numero ? { tipo: e.guia.tipo, numero: e.guia.numero, pdf: pdfId ? { id: pdfId } : undefined } : null;
    e.guia = undefined;
    if (pdfId) await EmpaqueGuiaPdf.deleteOne({ _id: pdfId }).catch(() => {});
    await e.save();
    await soltarGuia(quitada, e._id); // 🔓 se puede asignar al empaque correcto
    emitirEmpaque(req.app.get('io'), e);
    res.json(conResumen(e));
  } catch (err) {
    enviarError(res, err, 'Error al quitar la guía');
  }
});

// 🖨️ Ya se imprimió la guía (se toca "PDF" en la tarjeta): cualquier usuario con sesión. { impresa: false } lo desmarca.
router.post('/:id/guia/impresa', async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    if (!e.guia?.numero) return res.status(409).json({ error: 'Este empaque no tiene guía.' });
    if (req.body?.impresa === false) {
      e.set('guia.impresa', undefined);
      evento(e, `Desmarcó la guía ${e.guia.numero} como impresa`, req.user.name);
    } else {
      e.set('guia.impresa', { por: req.user.name, at: new Date() });
      e.set('guia.editada', undefined); // ✏️ ya se imprimió la versión nueva
      evento(e, `Imprimió la guía ${e.guia.numero}`, req.user.name);
    }
    await guardarYResponder(req, res, e);
  } catch (err) {
    enviarError(res, err, 'Error al marcar la guía como impresa');
  }
});

/* ================= 📄 GUÍA EXTERNA EN PDF =================
   A veces otra persona hace la guía y nos pasa el PDF para mandarlo al cliente.
   POST { pdf: 'data:application/pdf;base64,…', nombre, numero? } — solo a empaques SIN guía (cualquier usuario con sesión).
   GET devuelve el PDF (todos los logueados, para abrirlo/imprimirlo). Quitar: DELETE /:id/guia. */
const PDF_MAX_BYTES = 8 * 1024 * 1024;
router.post('/:id/guia-pdf', async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    if (e.guia?.numero) return res.status(409).json({ error: `Este empaque ya tiene la guía ${e.guia.numero}.` });
    const m = /^data:application\/pdf;base64,([A-Za-z0-9+/=\s]+)$/.exec(String(req.body?.pdf || ''));
    if (!m) return res.status(400).json({ error: 'Tiene que ser un archivo PDF.' });
    const data = Buffer.from(m[1], 'base64');
    if (data.length > PDF_MAX_BYTES) return res.status(413).json({ error: 'El PDF pesa más de 8 MB.' });
    if (data.subarray(0, 5).toString('latin1') !== '%PDF-') return res.status(400).json({ error: 'Ese archivo no es un PDF válido.' });
    const nombre = String(req.body?.nombre || 'guia.pdf').replace(/[^\w.\- ()áéíóúñÁÉÍÓÚÑ]/g, '').slice(0, 120) || 'guia.pdf';
    const numero = String(req.body?.numero || '').trim().slice(0, 60) || 'PDF externo';
    const doc = await EmpaqueGuiaPdf.create({ empaqueId: String(e._id), nombre, data, por: req.user.name });
    const camisetas = e.items.filter((i) => !i.anulada?.at).length;
    // 🚚 El tipo sigue la entrega que ya tenía (así el filtro Mensajero/Correos lo sigue contando)
    const tipo = e.entrega === 'correos' ? 'Correos' : e.entrega === 'mensajero' ? 'Mensajero' : 'PDF';
    e.guia = { tipo, numero, at: new Date(), por: req.user.name, camisetas, pdf: { id: String(doc._id), nombre } };
    e.items.forEach((i) => { i.nueva = false; });
    evento(e, `Subió la guía en PDF (${nombre})`, req.user.name);
    await guardarYResponder(req, res, e);
  } catch (err) {
    enviarError(res, err, 'Error al subir la guía en PDF');
  }
});

router.get('/:id/guia-pdf', async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    const id = e.guia?.pdf?.id;
    const doc = id && mongoose.isValidObjectId(id) ? await EmpaqueGuiaPdf.findById(id) : null;
    if (!doc) return res.status(404).json({ error: 'Este empaque no tiene guía en PDF.' });
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `inline; filename="${encodeURIComponent(doc.nombre || 'guia.pdf')}"`);
    res.send(doc.data);
  } catch (err) {
    enviarError(res, err, 'Error al abrir la guía en PDF');
  }
});

/* ================= ENTREGADO / REABRIR ================= */
router.post('/:id/entregar', requireEmpaque, async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    if (req.body?.entregado === false) {
      e.estado = 'Abierto';
      e.entregado = undefined;
      evento(e, 'Reabrió el empaque', req.user.name);
    } else {
      e.estado = 'Entregado';
      e.entregado = { por: req.user.name, at: new Date() };
      evento(e, e.guia?.numero ? `Enviado con la guía ${e.guia.numero}` : 'Entregado', req.user.name);
    }
    await guardarYResponder(req, res, e);
  } catch (err) {
    enviarError(res, err, 'Error al cambiar el estado');
  }
});

/* ================= HISTORIAL DE LA TARJETA ================= */
router.get('/:id/eventos', async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    res.json(e.eventos.slice().reverse());
  } catch (err) {
    enviarError(res, err, 'Error al cargar el historial');
  }
});

/* ================= ELIMINAR (súper usuario) ================= */
router.delete('/:id', requireSuper, async (req, res) => {
  try {
    const e = await cargar(req, res);
    if (!e) return;
    await e.deleteOne();
    await soltarGuia(e.guia, e._id);
    if (e.guia?.pdf?.id) await EmpaqueGuiaPdf.deleteOne({ _id: e.guia.pdf.id }).catch(() => {});
    emitirEmpaqueEliminado(req.app.get('io'), e._id);
    res.json({ ok: true });
  } catch (err) {
    enviarError(res, err, 'Error al eliminar el empaque');
  }
});

export default router;
