import { mandarCopiaFacturaTienda } from '../utils/copiaFactura.js';
import express from 'express';
import TiendaFactura from '../models/TiendaFactura.js';
import Product from '../models/Product.js';
import History from '../models/History.js';

import { requireAuth, requireSuper, escapeRegex } from '../middleware/auth.js';
import { emitProductUpdate } from '../utils/realtime.js';
import { cambiarProducto } from '../utils/stockAtomico.js';
import { crearHistorial as guardarHistorial } from '../utils/historialSeguro.js';
import EmisionTienda from '../models/EmisionTienda.js';
import { apartarEmision, marcarEmision, soltarEmision } from '../utils/emisionTienda.js';
import { anularFacturaInterna } from '../utils/alegraAnular.js';
import { leerImpresiones, rebajarEnOpciones, rebajarEnHermanos, devolverImpresiones } from '../utils/dorsales.js';

const router = express.Router();

// Todas las rutas requieren sesión (facturación, datos de clientes, guías con costo)
router.use(requireAuth);

const ALEGRA_EMAIL = process.env.ALEGRA_EMAIL || "";
const ALEGRA_TOKEN = process.env.ALEGRA_TOKEN || "";
if (!ALEGRA_EMAIL || !ALEGRA_TOKEN) console.error("⚠️  Faltan ALEGRA_EMAIL / ALEGRA_TOKEN en las variables de entorno: la facturación con Alegra no va a funcionar.");

// 📧 Correo de relleno que manda la Tienda cuando el cliente no da uno
const CORREO_RELLENO = "cliente@chemasporter.com";
const ID_NUMERACION_INTERNA = 1;
const ID_ITEM_FALLBACK = 8;

let cacheItemsAlegra = null;
let cacheImpuestoExentoId = null;

function limpiarTexto(str = "") {
  return String(str)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// 📅 Día de hoy en hora de Costa Rica (Render corre en UTC: después de las 6 pm ya sería "mañana")
function getHoyYMD() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Costa_Rica' }).format(new Date());
}

/* ========================================================
   📦 FUNCIÓN OFICIAL PARA REBAJAR O DEVOLVER STOCK EN PRODUCT
- "Tienda"   -> product.tienda
- "Bodega 1" -> product.stock
- "Bodega 2" -> product.bodega
   delta = -1 (rebajar al vender) | +1 (devolver al anular)
   👕 impresiones: dorsales vendidos (uno por camiseta) → se rebajan aquí y en el hermano Player/Fan
   👕 dorsalesDevolver: lo que se rebajó al vender (venta.dorsalesDescontados) → se devuelve al anular
   ======================================================== */
// 👈 ¿Es un abono / saldo / ingreso extra de la Tienda? (no es una chema de inventario)
function esAbonoTienda(v) {
  if (!v) return false;
  if (v.esIngresoExtra) return true;
  const ubi = v.ubicacion || (Array.isArray(v.items) && v.items[0]?.tienda) || "";
  return ubi === "Ingreso / Abono";
}

export async function ajustarStockPorUbicacion({
  productId,
  itemNombre = "",
  talla,
  ubicacion = "Tienda",
  cantidad = 1,
  delta = -1,
  vendedor = "Tienda",
  nombreCliente = "Cliente Tienda",
  crearHistorial = false,
  impresiones = [],
  dorsalesDevolver = null,
  io = null
}) {
  try {
    if (!talla) return { product: null, historyId: null, dorsalesDescontados: [] };

    let product = null;
    const conId = /^[a-f\d]{24}$/i.test(String(productId || ''));
    if (conId) product = await Product.findById(productId);

    if (!product && itemNombre) {
      let nameQuery = String(itemNombre).trim();
      let typeQuery = null;
      const lastParen = nameQuery.lastIndexOf("(");
      if (lastParen !== -1) {
        typeQuery = nameQuery.substring(lastParen + 1, nameQuery.length - 1).trim();
        nameQuery = nameQuery.substring(0, lastParen).trim();
      }
      const escapedName = nameQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const queryExact = { name: new RegExp(`^${escapedName}$`, "i") };
      if (typeQuery) queryExact.type = new RegExp(`^${typeQuery}$`, "i");
      product = await Product.findOne(queryExact);
      if (!product && !conId) { // 👈 con ID nunca se le mueve el stock a una "parecida"
        product = await Product.findOne({ name: new RegExp(escapedName, "i") });
      }
    }

    if (!product) return { product: null, historyId: null, dorsalesDescontados: [] };

    // ⚠️ Quita la cantidad ("2x L" → "L"). El espacio es obligatorio: sin él "3XL" y "4XL" quedaban en "L" y rebajaban la talla que no era
    const tallaLimpia = String(talla).replace(/^\d+\s*x\s+/i, "").trim().toUpperCase();
    const ubiNorm = limpiarTexto(ubicacion);

    let campoDB = "tienda";
    let etiquetaHistorial = "Tienda";

    if (ubiNorm.includes("bodega 1") || ubiNorm.includes("bodega1") || ubiNorm === "stock") {
      campoDB = "stock";
      etiquetaHistorial = "Bodega 1";
    } else if (ubiNorm.includes("bodega 2") || ubiNorm.includes("bodega2") || ubiNorm === "bodega") {
      campoDB = "bodega";
      etiquetaHistorial = "Bodega 2";
    } else {
      campoDB = "tienda";
      etiquetaHistorial = "Tienda";
    }

    const cambio = Number(cantidad) * Number(delta);
    // 🔒 Atómico (utils/stockAtomico.js): dos ventas de la misma camiseta a la vez rebajan las dos
    const hecho = await cambiarProducto(product._id, (doc) => {
      const objUbicacion = { ...(doc[campoDB] || {}) };
      const claveReal = Object.keys(objUbicacion).find((k) => k.trim().toUpperCase() === tallaLimpia) || tallaLimpia;
      const antes = Number(objUbicacion[claveReal] ?? 0) || 0;
      const despues = Math.max(0, Math.trunc(antes + cambio));
      objUbicacion[claveReal] = despues;
      const r = { vigilar: [campoDB], set: { [campoDB]: objUbicacion }, claveReal, antes, despues, imps: [], descontadosAqui: [] };

      if (delta < 0 && antes > despues) {
        const movimiento = { date: new Date().toISOString(), quantity: antes - despues };
        const historial = Array.isArray(doc.popularCountHistory) ? doc.popularCountHistory : [];
        if (Array.isArray(doc.popularCountHistory)) r.push = { popularCountHistory: movimiento };
        else r.set.popularCountHistory = [movimiento];
        const now = new Date();
        const totalMonth = [...historial, movimiento]
          .filter((entry) => {
            const d = new Date(entry.date);
            return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
          })
          .reduce((sum, e) => sum + Number(e.quantity || 0), 0);
        r.set.isPopular = totalMonth >= 10;

        // 👕 Impresiones: una por camiseta rebajada (solo si la camiseta tiene dorsales y queda > 0)
        if (doc.isNumerable) r.imps = (Array.isArray(impresiones) ? impresiones : []).slice(0, antes - despues);
        if (r.imps.length) {
          const opciones = (doc.dorsalOptions || []).map((o) => ({ ...o }));
          r.descontadosAqui = rebajarEnOpciones(opciones, r.imps);
          if (r.descontadosAqui.length) {
            r.vigilar.push('dorsalOptions');
            r.set.dorsalOptions = opciones;
          }
        }
      }
      return r;
    });
    if (!hecho) return { product: null, historyId: null, dorsalesDescontados: [] };
    const { claveReal, antes, despues, imps, descontadosAqui } = hecho;
    product = (await Product.findById(product._id)) || product;

    const dorsalesDescontados = descontadosAqui.map((h) => ({ productId: String(product._id), ...h }));
    if (imps.length) {
      const enHermanos = await rebajarEnHermanos(product, imps, io)
        .catch((e) => { console.error("⚠️ No se rebajó la impresión en la hermana:", e.message); return []; });
      dorsalesDescontados.push(...enHermanos);
    }

    // ↩️ Al anular: devolver exactamente las impresiones que se rebajaron en esa venta
    if (delta > 0 && Array.isArray(dorsalesDevolver) && dorsalesDevolver.length) {
      await devolverImpresiones({ dorsalRefundData: { descontados: dorsalesDevolver } }, product, io)
        .catch((e) => console.error("⚠️ No se pudieron devolver las impresiones:", e.message)); // el stock ya volvió: no se corta
    }

    let historyDoc = null;
    if (delta > 0 && despues > antes) {
      // 📜 La venta se borra del historial, pero queda escrito qué volvió y quién la anuló ("ajustó": no comisiona)
      await guardarHistorial({
        productId: String(product._id),
        user: vendedor || "Tienda",
        action: "ajustó stock (anuló venta)",
        item: `${product.name} (${product.type})`,
        details: `👤 Cliente: ${nombreCliente || "Cliente Tienda"} | [ID:${product._id}] | ${etiquetaHistorial}[${claveReal}]: ${antes} → ${despues} | ↩️ Se anuló la venta`,
      });
    }
    if (crearHistorial && delta < 0) {
      const dorsalText = imps.length
        ? ` | 👕 Dorsal Impreso: ${imps.map((d) => `${d.name.toUpperCase()} #${d.number}`).join(', ')}`
        : '';
      const detalleText = `👤 Cliente: ${nombreCliente || "Cliente Tienda"} | [ID:${product._id}] | ${etiquetaHistorial}[${claveReal}]: ${antes} → ${despues}${dorsalText}`;
      historyDoc = await guardarHistorial({
        productId: product._id,
        user: vendedor || "Tienda",
        action: "vendió / rebajó stock",
        item: `${product.name} (${product.type})`,
        date: new Date(),
        dorsalRefundData: imps.length
          ? {
              name: imps[0].name.toUpperCase(),
              number: imps[0].number,
              teamFont: product.teamFont,
              impresiones: imps,
              descontados: dorsalesDescontados,
            }
          : undefined,
        details: detalleText
      });
    }

    const updatedObj = product.toObject();
    if (io) {
      emitProductUpdate(io, updatedObj);
    }

    return {
      product: updatedObj,
      historyId: historyDoc ? String(historyDoc._id) : null,
      dorsalesDescontados,
      rebajadas: Math.max(0, antes - despues) // cuántas salieron de verdad (0 si no había)
    };
  } catch (err) {
    console.error("⚠️ Error ajustando stock en Tienda:", err);
    return { product: null, historyId: null, dorsalesDescontados: [] };
  }
}

export async function obtenerMapaProductosAlegra(credentials) {
  if (cacheItemsAlegra && Object.keys(cacheItemsAlegra).length > 0) {
    return cacheItemsAlegra;
  }
  try {
    const res = await fetch("https://api.alegra.com/api/v1/items?start=0&limit=30", {
      headers: { "Authorization": `Basic ${credentials}`, "Accept": "application/json" }
    });
    const data = await res.json();
    const lista = Array.isArray(data) ? data : (Array.isArray(data?.data) ? data.data : []);
    if (lista.length > 0) {
      const mapa = {};
      lista.forEach((item) => {
        if (item && item.name && item.id) {
          mapa[limpiarTexto(item.name)] = Number(item.id);
        }
      });
      cacheItemsAlegra = mapa;
      return mapa;
    }
  } catch (err) {
    console.error("⚠️ Error consultando ítems de Alegra en Tienda:", err);
  }
  return cacheItemsAlegra || {};
}

export function resolverProductoYPrecioBase(nombreVenta = "", mapaAlegra = {}) {
  const txt = limpiarTexto(nombreVenta);
  const parentesisMatches = [...txt.matchAll(/\(([^)]+)\)/g)].map(m => m[1].trim());
  const categoria = parentesisMatches.join(" ");

  let nombreProductoAlegra = "Camiseta Deportiva Versión Fan"; // 👈 nombre exacto en Alegra (id 3); "Camisa Version Fan" caía en "Fan Mujer"
  let precioBase = 20000;

  if (categoria.includes("envio") || txt.includes("envio gam") || txt === "envio" || txt.startsWith("envio ")) {
    nombreProductoAlegra = "Envio GAM";
    precioBase = 2500;
  } else if (categoria.includes("llavero") || txt.includes("llavero")) {
    nombreProductoAlegra = "Llavero Deportivo";
    precioBase = 2500;
  } else if (categoria.includes("lego")) {
    // 🧱 LEGO: usa el producto "LEGO" de Alegra si existe (si no, cae al de siempre)
    nombreProductoAlegra = "LEGO";
    precioBase = 20000;
  } else if (categoria.includes("mujer") || txt.includes("(mujer)") || txt.includes("dama") || txt.includes("crop top")) {
    nombreProductoAlegra = "Camisa Version Fan Mujer";
    precioBase = 20000;
  } else if (categoria.includes("nino") || txt.includes("(nino)") || txt.includes("uniforme de nino")) {
    nombreProductoAlegra = "Uniforme de Niño";
    precioBase = 20000;
  } else if (categoria.includes("nacional") || txt.includes("(nacional)")) {
    nombreProductoAlegra = "Camisa Nacional";
    precioBase = 22000;
  } else if (categoria.includes("player") || categoria.includes("jugador") || txt.includes("(player)")) {
    nombreProductoAlegra = "Camiseta Versión Jugador";
    precioBase = 22000;
  } else if (categoria.includes("retro") || txt.includes("(retro)")) {
    nombreProductoAlegra = "Camiseta Deportiva Versión Retro";
    precioBase = 22000;
  }

  const claveBusqueda = limpiarTexto(nombreProductoAlegra);
  let idEnAlegra = mapaAlegra[claveBusqueda];

  if (!idEnAlegra) {
    const entradaParcial = Object.entries(mapaAlegra).find(
      ([k]) => k.includes(claveBusqueda) || claveBusqueda.includes(k)
    );
    if (entradaParcial) idEnAlegra = entradaParcial[1];
  }

  if (!idEnAlegra) {
    idEnAlegra =
      mapaAlegra["camiseta deportiva version fan"] ||
      mapaAlegra["camisa version fan"] ||
      ID_ITEM_FALLBACK;
  }

  return { idAlegra: idEnAlegra, nombreProductoAlegra, precioBase };
}

router.get('/resumen', async (req, res) => {
  try {
    const { fecha, mes } = req.query;
    let queryFiltro = {};

    if (mes) {
      const mesLimpio = String(mes).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      queryFiltro = { fechaYMD: new RegExp(`^${mesLimpio}`) };
    } else {
      const fechaLimpia = String(fecha || getHoyYMD()).trim();
      queryFiltro = { fechaYMD: fechaLimpia };
    }

    const facturas = await TiendaFactura.find(queryFiltro).sort({ createdAt: -1 });

    let totalEfectivo = 0;
    let totalDatafono = 0;
    let totalSinpe = 0;
    let totalGeneral = 0;

    facturas.forEach((f) => {
      totalEfectivo += Number(f.montoEfectivo || 0);
      totalDatafono += Number(f.montoDatafono || 0);
      totalSinpe += Number(f.montoSinpe || 0);
      totalGeneral += Number(f.totalCobrado || 0);
    });

    return res.status(200).json({
      fecha: mes || fecha || getHoyYMD(),
      resumen: {
        efectivo: totalEfectivo,
        datafono: totalDatafono,
        sinpe: totalSinpe,
        total: totalGeneral,
        cantidadFacturas: facturas.length
      },
      facturas
    });
  } catch (error) {
    console.error("❌ Error obteniendo resumen de tienda:", error);
    return res.status(500).json({ error: "Error obteniendo datos de la tienda." });
  }
});

// 🔎 Buscador general: busca en TODAS las ventas de la tienda (no solo el día/mes que se está viendo)
// GET /api/tienda/buscar?q=texto → cliente, cédula, teléfono, consecutivo, artículo, vendedor, método o fecha
router.get('/buscar', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 80);
    if (q.length < 2) return res.status(200).json({ facturas: [], total: 0 });

    // Cada palabra tiene que aparecer en algún campo (Y entre palabras, O entre campos)
    const palabras = q.split(/\s+/).filter(Boolean).slice(0, 6);
    const campos = [
      'cliente.nombre', 'cliente.cedula', 'cliente.telefono', 'cliente.correo',
      'consecutivoOficial', 'ventas.item', 'ventas.tallasTexto', 'vendedor', 'metodoPago', 'fechaYMD', 'fechaHora'
    ];
    const filtro = {
      $and: palabras.map((p) => {
        const rx = new RegExp(escapeRegex(p), 'i');
        return { $or: campos.map((c) => ({ [c]: rx })) };
      })
    };

    const LIMITE = 300;
    const [facturas, total] = await Promise.all([
      TiendaFactura.find(filtro).sort({ createdAt: -1 }).limit(LIMITE),
      TiendaFactura.countDocuments(filtro)
    ]);
    return res.status(200).json({ facturas, total, limite: LIMITE });
  } catch (error) {
    console.error("❌ Error buscando ventas de tienda:", error);
    return res.status(500).json({ error: "Error buscando ventas." });
  }
});

// Obtener el link oficial del PDF de Alegra para cualquier factura (útil al compartir por WhatsApp)
router.get('/pdf/:alegraId', async (req, res) => {
  try {
    const { alegraId } = req.params;
    if (!alegraId) return res.status(400).json({ error: "Falta el ID de Alegra." });

    const credentials = Buffer.from(`${ALEGRA_EMAIL}:${ALEGRA_TOKEN}`).toString('base64');
    const alegraRes = await fetch(`https://api.alegra.com/api/v1/invoices/${encodeURIComponent(alegraId)}?fields=pdf`, {
      headers: { "Authorization": `Basic ${credentials}`, "Accept": "application/json" }
    });
    const data = await alegraRes.json();
    const pdfUrl = data?.pdf || data?.pdfUrl || "";

    return res.status(200).json({ pdfUrl });
  } catch (error) {
    console.error("❌ Error obteniendo PDF de Alegra:", error);
    return res.status(500).json({ error: "No se pudo obtener el PDF de Alegra." });
  }
});

// 🧾 Crea la factura en Alegra. Con clave, si la petición se repite Alegra devuelve la misma factura (303) en vez de otra
async function crearFacturaAlegra(credentials, payload, clave) {
  const r = await fetch("https://api.alegra.com/api/v1/invoices?fields=pdf", {
    method: "POST",
    redirect: "manual",
    headers: {
      "Authorization": `Basic ${credentials}`,
      "Content-Type": "application/json",
      ...(clave ? { "Idempotency-Key": clave } : {})
    },
    body: JSON.stringify(payload)
  });
  const data = await r.json();
  if (r.status === 303 && data?.resource?.id) return { ok: true, status: 200, data: data.resource };
  return { ok: r.ok, status: r.status, data };
}

// 🗑️ Anula en Alegra la factura INTERNA de una venta borrada (las de Hacienda llevan nota de crédito: se hacen a mano)
async function anularEnAlegra(factura) {
  if (!factura.alegraId) return { alegraAnulada: false, alegraAviso: "" };
  if (factura.tipoEmision !== "interno") {
    return { alegraAnulada: false, alegraAviso: `La factura ${factura.consecutivoOficial} es de Hacienda: hay que anularla en Alegra con nota de crédito.` };
  }
  try {
    await anularFacturaInterna(factura.alegraId);
    return { alegraAnulada: true, alegraAviso: "" };
  } catch (e) {
    console.error(`🗑️ Error anulando en Alegra la factura ${factura.alegraId}:`, e.message);
  }
  return { alegraAnulada: false, alegraAviso: `La factura ${factura.consecutivoOficial} no se pudo anular en Alegra: anulala allá a mano.` };
}

/** Camisetas de la venta que ya no alcanzan en su ubicación: ["Saprissa (Nacional) talla M en Tienda (quedan 0)"] */
async function faltantesDeStock(ventas) {
  const pedidas = new Map();
  for (const v of ventas) {
    if (!v || esAbonoTienda(v) || !/^[a-f\d]{24}$/i.test(String(v.productId || ''))) continue;
    const talla = String(v.talla || v.items?.[0]?.talla || '').replace(/^\d+\s*x\s+/i, '').trim().toUpperCase();
    if (!talla) continue;
    const ubicacion = v.ubicacion || v.items?.[0]?.tienda || 'Tienda';
    const k = `${v.productId}|${ubicacion}|${talla}`;
    const p = pedidas.get(k) || { ...v, talla, ubicacion, cant: 0 };
    p.cant += Number(v.totalUnidades) || 1;
    pedidas.set(k, p);
  }
  if (!pedidas.size) return [];
  const productos = await Product.find({ _id: { $in: [...pedidas.values()].map((p) => p.productId) } }, 'tienda stock bodega').lean();
  const porId = new Map(productos.map((p) => [String(p._id), p]));
  const faltan = [];
  for (const p of pedidas.values()) {
    const ubi = limpiarTexto(p.ubicacion);
    const campo = /bodega ?1|^stock$/.test(ubi) ? 'stock' : /bodega ?2|^bodega$/.test(ubi) ? 'bodega' : 'tienda';
    const mapa = porId.get(String(p.productId))?.[campo] || {};
    const clave = Object.keys(mapa).find((t) => t.trim().toUpperCase() === p.talla);
    const hay = Number(mapa[clave]) || 0;
    if (hay < p.cant) faltan.push(`${p.item} talla ${p.talla} en ${p.ubicacion} (${hay === 1 ? 'queda 1' : `quedan ${hay}`})`);
  }
  return faltan;
}

router.post('/emitir', async (req, res) => {
  let candado = null;      // 🔒 evita emitir dos veces la misma venta (utils/emisionTienda.js)
  let yaEnAlegra = false;
  try {
    const {
      ventas,
      tipo = "hacienda",
      precioManual,
      cedula,
      nombreCliente,
      email,
      telefono,
      tipoIdentificacion = "01",
      metodoPago = "Efectivo",
      montoEfectivo = 0,
      montoDatafono = 0,
      montoSinpe = 0,
      fechaYMD
    } = req.body;

    if (!ventas || !Array.isArray(ventas) || ventas.length === 0) {
      return res.status(400).json({ error: "No hay artículos seleccionados para facturar." });
    }

    // 🚫 ¿Hay stock de todo? Se avisa ANTES de cobrar; la Tienda decide si igual la vende (aceptarSinStock).
    // Solo si la pantalla lo sabe manejar (avisarSinStock) y si la venta no se había empezado a emitir.
    if (req.body.avisarSinStock && !req.body.aceptarSinStock && !(await EmisionTienda.exists({ _id: String(req.body.ventaId || '') }))) {
      const faltantes = await faltantesDeStock(ventas);
      if (faltantes.length) {
        return res.status(409).json({ code: 'SIN_STOCK', error: `No hay stock de: ${faltantes.join(', ')}.`, faltantes });
      }
    }

    // 🔒 Doble toque o reintento de la misma venta: se devuelve la factura que ya salió, sin tocar Alegra ni el stock
    const apartado = await apartarEmision(req.body.ventaId);
    if (apartado.error) return res.status(409).json({ error: apartado.error });
    if (apartado.factura) {
      const f = apartado.factura;
      return res.status(200).json({
        success: true, yaEmitida: true, consecutivoOficial: f.consecutivoOficial, totalCobrado: f.totalCobrado,
        correoEnviado: false, correoError: "", pdfUrl: f.pdfUrl || "", facturaTienda: f
      });
    }
    candado = apartado.candado;

    const credentials = Buffer.from(`${ALEGRA_EMAIL}:${ALEGRA_TOKEN}`).toString('base64');
    let clientId = 2;
    // 📧 "cliente@chemasporter.com" es el relleno de la Tienda cuando el cliente no da correo: no existe
    // (rebotaba en cada factura y Outlook terminó frenando las copias de Alegra), así que cuenta como "sin correo"
    const correoTmp = (email && email.includes("@")) ? email.trim() : "";
    const correoLimpio = correoTmp.toLowerCase() === CORREO_RELLENO ? "" : correoTmp;
    const cedulaLimpiada = cedula ? String(cedula).replace(/\D/g, "") : "";
    const telefonoLimpiado = telefono ? String(telefono).replace(/\D/g, "") : "";

    if (cedulaLimpiada !== "") {
      let tipoAlegra = "CF";
      if (tipoIdentificacion === "02") tipoAlegra = "CJ";
      else if (tipoIdentificacion === "03") tipoAlegra = "DIMEX";
      else if (tipoIdentificacion === "04") tipoAlegra = "NITE";

      const contactRes = await fetch(`https://api.alegra.com/api/v1/contacts?identification=${cedulaLimpiada}`, {
        headers: { "Authorization": `Basic ${credentials}`, "Accept": "application/json" }
      });
      const contactsData = await contactRes.json();

      if (Array.isArray(contactsData) && contactsData.length > 0) {
        clientId = contactsData[0].id;
        const datosActualizar = {};
        if (correoLimpio) datosActualizar.email = correoLimpio;
        if (telefonoLimpiado) datosActualizar.phonePrimary = telefonoLimpiado;

        if (Object.keys(datosActualizar).length > 0) {
          await fetch(`https://api.alegra.com/api/v1/contacts/${clientId}`, {
            method: "PUT",
            headers: { "Authorization": `Basic ${credentials}`, "Content-Type": "application/json" },
            body: JSON.stringify(datosActualizar)
          });
        }
      } else {
        const payloadNuevoContacto = {
          name: nombreCliente || "Cliente Electrónico",
          identificationObject: { type: tipoAlegra, number: cedulaLimpiada },
          email: correoLimpio,
          type: "client"
        };
        if (telefonoLimpiado) payloadNuevoContacto.phonePrimary = telefonoLimpiado;

        const newContactRes = await fetch(`https://api.alegra.com/api/v1/contacts`, {
          method: "POST",
          headers: {
            "Authorization": `Basic ${credentials}`,
            "Content-Type": "application/json",
            "Accept": "application/json"
          },
          body: JSON.stringify(payloadNuevoContacto)
        });
        const newContactData = await newContactRes.json();
        if (newContactRes.ok && newContactData.id) {
          clientId = newContactData.id;
        }
      }
    }

    let idImpuestoExento = cacheImpuestoExentoId || 2;
    if (!cacheImpuestoExentoId) {
      try {
        const taxesRes = await fetch("https://api.alegra.com/api/v1/taxes", {
          headers: { "Authorization": `Basic ${credentials}`, "Accept": "application/json" }
        });
        const taxesData = await taxesRes.json();
        if (Array.isArray(taxesData)) {
          const impuesto = taxesData.find(t => t.name.toLowerCase().includes("exento") || Number(t.percentage) === 0);
          if (impuesto) {
            idImpuestoExento = impuesto.id;
            cacheImpuestoExentoId = impuesto.id;
          }
        }
      } catch (e) {}
    }

    const mapaProductos = await obtenerMapaProductosAlegra(credentials);
    const lineasPreliminares = [];
    let sumaPreciosTabla = 0;

    ventas.forEach((venta) => {
      const cantidadUnidades = Number(venta.totalUnidades) || 1;
      const infoCat = resolverProductoYPrecioBase(venta.item, mapaProductos);
      const precioUnitarioDeEstaVenta = Number(venta.precioUnitarioCustom) > 0
        ? Number(venta.precioUnitarioCustom)
        : infoCat.precioBase;
      const esLineaEnvio = infoCat.nombreProductoAlegra === "Envio GAM";

      if (!esLineaEnvio && venta.items && Array.isArray(venta.items) && venta.items.length > 0) {
        venta.items.forEach((item) => {
          lineasPreliminares.push({
            id: infoCat.idAlegra,
            name: infoCat.nombreProductoAlegra,
            description: `${venta.item} (Talla: ${item.talla})`,
            precioBaseUnitario: precioUnitarioDeEstaVenta,
            quantity: 1,
            esEnvio: false
          });
          sumaPreciosTabla += precioUnitarioDeEstaVenta;
        });
      } else {
        lineasPreliminares.push({
          id: infoCat.idAlegra,
          name: infoCat.nombreProductoAlegra,
          description: esLineaEnvio ? "Servicio de Envío" : `${venta.item || "Camiseta Deportiva"}`,
          precioBaseUnitario: precioUnitarioDeEstaVenta,
          quantity: cantidadUnidades,
          esEnvio: esLineaEnvio
        });
        sumaPreciosTabla += (precioUnitarioDeEstaVenta * cantidadUnidades);
      }
    });

    const montoTotalDeseado = Number(precioManual) > 0 ? Number(precioManual) : sumaPreciosTabla;
    const diferencia = Math.abs(montoTotalDeseado - sumaPreciosTabla);

    const totalSoloEnvios = lineasPreliminares
      .filter((l) => l.esEnvio)
      .reduce((acc, l) => acc + (l.precioBaseUnitario * l.quantity), 0);
    const totalSoloPrendasBase = sumaPreciosTabla - totalSoloEnvios;
    const montoDeseadoParaPrendas = Math.max(0, montoTotalDeseado - totalSoloEnvios);
    const factorPrendas = totalSoloPrendasBase > 0 ? (montoDeseadoParaPrendas / totalSoloPrendasBase) : 1;

    let totalFactura = 0;
    const itemsAlegra = lineasPreliminares.map((linea) => {
      let precioFinalUnitario = linea.precioBaseUnitario;
      if (diferencia > 1 && !linea.esEnvio) {
        precioFinalUnitario = Number((linea.precioBaseUnitario * factorPrendas).toFixed(5));
      } else {
        precioFinalUnitario = Number(Number(linea.precioBaseUnitario).toFixed(5));
      }
      totalFactura += (precioFinalUnitario * linea.quantity);

      return {
        id: linea.id,
        name: linea.name,
        description: linea.description,
        price: precioFinalUnitario,
        quantity: linea.quantity,
        tax: [{ id: idImpuestoExento }]
      };
    });

    totalFactura = Number(totalFactura.toFixed(2));
    const fechaActual = candado?.fecha || getHoyYMD(); // 📅 hora de CR, no UTC

    let paymentMethodAlegra = "CASH";
    if (metodoPago === "Datáfono") paymentMethodAlegra = "CARD";
    else if (metodoPago === "SINPE" || metodoPago === "Mixto") paymentMethodAlegra = "TRANSFER";

    const construirPayloadAlegra = (metodo) => {
      const p = {
        date: fechaActual,
        dueDate: fechaActual,
        client: { id: clientId },
        items: itemsAlegra,
        saleCondition: "CASH",
        paymentMethod: metodo,
        status: "open",
        payments: [{ account: { id: 1 }, amount: totalFactura, date: fechaActual }], // 👈 Ponle la coma aquí al final
      economicActivity: "4771.1"
      };
      if (tipo === "hacienda") {
        p.documentType = "04";
        p.stamp = { generateStamp: true };
      } else {
        p.numberTemplate = { id: ID_NUMERACION_INTERNA };
      }
      return p;
    };

    // ?fields=pdf para que Alegra nos devuelva de una vez el enlace público al PDF de la factura
    let intento = await crearFacturaAlegra(credentials, construirPayloadAlegra(paymentMethodAlegra), candado?.clave);

    // Solo si Alegra RECHAZÓ la de tarjeta (4xx); con un 5xx o un 409 pudo haber salido y se haría doble
    const rechazada = (i) => !i.ok && i.status >= 400 && i.status < 500 && ![408, 409].includes(i.status);
    if (rechazada(intento) && metodoPago === "Datáfono") {
      intento = await crearFacturaAlegra(credentials, construirPayloadAlegra("TRANSFER"), candado ? `${candado.clave}-T` : "");
    }

    const alegraData = intento.data;
    if (!intento.ok) {
      if (rechazada(intento)) await soltarEmision(candado);
      else await marcarEmision(candado, { estado: 'reintentar' });
      return res.status(400).json({ error: alegraData?.message || "Error al generar factura en Alegra." });
    }
    yaEnAlegra = true;
    await marcarEmision(candado, {
      estado: 'facturada',
      consecutivo: alegraData.numberTemplate?.fullNumber || String(alegraData.id || "")
    });

    if (tipo === "hacienda" && alegraData.id && (!alegraData.stamp || alegraData.stamp.legalStatus === "NOT_SENT")) {
      try {
        await fetch(`https://api.alegra.com/api/v1/invoices/stamp`, {
          method: "POST",
          headers: { "Authorization": `Basic ${credentials}`, "Content-Type": "application/json" },
          body: JSON.stringify({ ids: [alegraData.id] })
        });
      } catch (e) {}
    }

    // Si por alguna razón Alegra no incluyó el pdf en el POST, lo consultamos rápido con GET ?fields=pdf
    let pdfUrl = alegraData.pdf || alegraData.pdfUrl || "";
    if (!pdfUrl && alegraData.id) {
      try {
        const pdfRes = await fetch(`https://api.alegra.com/api/v1/invoices/${alegraData.id}?fields=pdf`, {
          headers: { "Authorization": `Basic ${credentials}`, "Accept": "application/json" }
        });
        if (pdfRes.ok) {
          const pdfData = await pdfRes.json();
          pdfUrl = pdfData?.pdf || pdfData?.pdfUrl || "";
        }
      } catch (e) {}
    }

    let correoEnviado = false;
    let correoError = "";
    // 📧 Al cliente se la manda Alegra. La copia de la tienda va por nuestro SMTP (utils/copiaFactura.js):
    // lo que Alegra manda a chemasport__er@outlook.com, Outlook lo bota en silencio
    mandarCopiaFacturaTienda({
      alegraId: alegraData.id,
      consecutivo: alegraData.numberTemplate?.fullNumber || String(alegraData.id || ""),
      cliente: nombreCliente, correoCliente: correoLimpio, total: totalFactura, pdfUrl, origen: "Tienda física"
    });
    if (correoLimpio && alegraData.id) {
      try {
        const emailRes = await fetch(`https://api.alegra.com/api/v1/invoices/${alegraData.id}/email`, {
          method: "POST",
          headers: {
            "Authorization": `Basic ${credentials}`,
            "Content-Type": "application/json",
            "Accept": "application/json"
          },
          body: JSON.stringify({ emails: [correoLimpio], sendCopyToUser: false })
        });
        if (emailRes.ok) correoEnviado = true;
        else {
          // 👈 Antes el error se tragaba en silencio: ahora queda en el log de Render
          const detalle = await emailRes.text().catch(() => "");
          correoError = `Alegra ${emailRes.status}: ${detalle.slice(0, 300)}`;
          console.error(`📧 No se pudo mandar el correo de la factura ${alegraData.id}:`, correoError);
        }
      } catch (e) {
        correoError = e.message;
        console.error(`📧 Error mandando el correo de la factura ${alegraData.id}:`, e.message);
      }
    }

    const consecutivoOficial = alegraData.numberTemplate
      ? alegraData.numberTemplate.fullNumber
      : String(alegraData.id);

    // 🔥 REBAJAR STOCK
    const io = req.app.get('io');
    const historyIdsCreados = [];

    for (const v of ventas) {
      const ubicacionVenta = v.ubicacion || (v.items && v.items[0]?.tienda) || "Tienda";
      const tallaVenta = v.talla || (v.items && v.items[0]?.talla) || v.tallasTexto;
      const cantVenta = Number(v.totalUnidades) || 1;
      // 👕 Lo rebajado lo calcula siempre el backend (al re-emitir llega la copia vieja de la venta)
      const impresionesVenta = leerImpresiones({ purchasedDorsals: v.dorsales }).slice(0, cantVenta);
      delete v.dorsalesDescontados;
      delete v.unidadesRebajadas;

      // 👈 Abonos / saldos / ingresos extra: solo suman a caja, nunca tocan stock ni crean historial (no comisionan)
      if (tallaVenta && !esAbonoTienda(v) && !String(v.item || "").toLowerCase().includes("envio gam")) {
        const resultado = await ajustarStockPorUbicacion({
          productId: v.productId,
          itemNombre: v.item,
          talla: tallaVenta,
          ubicacion: ubicacionVenta,
          cantidad: cantVenta,
          delta: -1,
          vendedor: v.vendedor || "Tienda",
          nombreCliente: nombreCliente || "Cliente Tienda",
          crearHistorial: true,
          impresiones: impresionesVenta,
          io
        });

        // 📦 Lo que salió de verdad: al anular se devuelve eso (si no había stock, no se inventa una camiseta)
        if (resultado.product) v.unidadesRebajadas = resultado.rebajadas;

        if (resultado.dorsalesDescontados?.length) {
          v.dorsalesDescontados = resultado.dorsalesDescontados;
        }

        if (resultado.historyId) {
          historyIdsCreados.push(resultado.historyId);
        }
      }
    }

    let efec = 0, dataf = 0, sinp = 0;
    if (metodoPago === "Efectivo") efec = totalFactura;
    else if (metodoPago === "Datáfono") dataf = totalFactura;
    else if (metodoPago === "SINPE") sinp = totalFactura;
    else if (metodoPago === "Mixto") {
      efec = Number(montoEfectivo) || 0;
      dataf = Number(montoDatafono) || 0;
      sinp = Number(montoSinpe) || 0;
    }

    const ahora = new Date();
    const diaRegistro = fechaYMD || getHoyYMD();
   
    const fechaHoraStr = ahora.toLocaleString("es-CR", {
      timeZone: "America/Costa_Rica",
      day: "2-digit", 
      month: "2-digit", 
      year: "numeric", 
      hour: "2-digit", 
      minute: "2-digit",
      hour12: true
    });

    const nuevaFacturaTienda = await TiendaFactura.create({
      fechaYMD: diaRegistro,
      fechaHora: fechaHoraStr,
      consecutivoOficial,
      alegraId: String(alegraData.id || ""),
      pdfUrl,
      tipoEmision: tipo,
      cliente: {
        nombre: nombreCliente || "Cliente de Contado",
        cedula: cedulaLimpiada,
        tipoIdentificacion,
        telefono: telefonoLimpiado,
        correo: correoLimpio
      },
      metodoPago,
      montoEfectivo: efec,
      montoDatafono: dataf,
      montoSinpe: sinp,
      totalCobrado: totalFactura,
      ventas,
      vendedor: ventas[0]?.vendedor || "Tienda",
      historyIds: historyIdsCreados
    });

    await marcarEmision(candado, { estado: 'lista', facturaId: String(nuevaFacturaTienda._id), consecutivo: consecutivoOficial })
      ?.catch((e) => console.error('⚠️ Candado de emisión:', e.message));

    return res.status(200).json({
      success: true,
      consecutivoOficial,
      totalCobrado: totalFactura,
      correoEnviado,
      correoError,
      pdfUrl,
      facturaTienda: nuevaFacturaTienda
    });
  } catch (error) {
    console.error("❌ ERROR EN /api/tienda/emitir:", error);
    // 🔒 No se supo si la factura salió: el reintento va con la misma clave, así Alegra no la hace dos veces
    if (candado && !yaEnAlegra) await marcarEmision(candado, { estado: 'reintentar' }).catch(() => {});
    return res.status(500).json({ error: "Error del servidor al facturar en tienda." });
  }
});

// 🔒 Anular / quitar artículos de una venta ya registrada: solo el súper usuario
router.delete('/:id', requireSuper, async (req, res) => {
  try {
    // 👈 Se borra de primero (atómico): con un doble toque el stock se devuelve una sola vez
    const factura = await TiendaFactura.findByIdAndDelete(req.params.id);
    if (!factura) return res.status(404).json({ error: "Registro no encontrado." });

    const io = req.app.get('io');
    const devoluciones = [];
    const sinDevolver = []; // ⚠️ lo que no se pudo: se avisa en pantalla para sumarlo a mano
    // 📦 ?devolverStock=0 → se anula sin tocar el stock (ej. venta repetida que no rebajó, o camiseta dañada)
    const devolverStock = req.query.devolverStock !== '0';

    if (devolverStock && Array.isArray(factura.ventas)) {
      for (const v of factura.ventas) {
        if (v && !esAbonoTienda(v) && (v.productId || v.item)) {
          const ubicacionOrigen = v.ubicacion || (v.items && v.items[0]?.tienda) || "Tienda";
          const tallaOrigen = v.talla || (v.items && v.items[0]?.talla) || v.tallasTexto;
          const cantOrigen = Number.isFinite(v.unidadesRebajadas) ? v.unidadesRebajadas : (Number(v.totalUnidades) || 1);

          if (tallaOrigen && cantOrigen > 0 && !String(v.item || "").toLowerCase().includes("envio gam")) {
            const hecho = await ajustarStockPorUbicacion({
              productId: v.productId,
              itemNombre: v.item,
              talla: tallaOrigen,
              ubicacion: ubicacionOrigen,
              cantidad: cantOrigen,
              delta: 1, // Devolver stock
              dorsalesDevolver: v.dorsalesDescontados, // 👕 y las impresiones que se rebajaron
              vendedor: req.user?.name,
              nombreCliente: factura.cliente?.nombre,
              io
            });
            if (!hecho.product) {
              sinDevolver.push(`${cantOrigen}x ${v.item} (Talla ${tallaOrigen}) en ${ubicacionOrigen}`);
              continue;
            }
            const dorsalTxt = Array.isArray(v.dorsales) && v.dorsales.length
              ? ` + impresión ${v.dorsales.map((d) => `${d.name} #${d.number}`).join(', ')}`
              : '';
            devoluciones.push(`${cantOrigen}x ${v.item} (Talla ${tallaOrigen})${dorsalTxt} → ${ubicacionOrigen}`);
          }
        }
      }
    }

    if (Array.isArray(factura.historyIds) && factura.historyIds.length > 0) {
      await History.deleteMany({ _id: { $in: factura.historyIds } }).catch(() => {});
    }

    const alegra = await anularEnAlegra(factura);
    if (sinDevolver.length) {
      console.error(`🚨 Venta ${factura.consecutivoOficial} anulada sin devolver:`, sinDevolver.join(' | '));
      alegra.alegraAviso = [`No se pudo devolver al stock (sumalo a mano): ${sinDevolver.join(', ')}.`, alegra.alegraAviso].filter(Boolean).join(' ');
    }

    return res.status(200).json({ success: true, stockDevuelto: devolverStock, devoluciones, ...alegra });
  } catch (error) {
    console.error("❌ Error al anular factura de tienda:", error);
    return res.status(500).json({ error: "No se pudo anular el registro." });
  }
});

export default router;