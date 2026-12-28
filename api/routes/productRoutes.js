import express from 'express';
import Product from '../models/Product.js';
import cloudinary, { UPLOAD_LIMIT } from '../config/cloudinary.js';
import { productImageIds, destroyIfUnused } from '../utils/cloudinaryCleanup.js';
import multer from 'multer';

import { requireAuth, requireRole, canSeeHidden, escapeRegex } from '../middleware/auth.js';
import { emitProductUpdate } from '../utils/realtime.js';
import { agregarVentasAEmpaque } from '../utils/empaques.js'; // 📦 Empaque (pedidos por alistar)
import { crearHistorial, resumenStock } from '../utils/historialSeguro.js'; // 📜
import { rutaAnular } from '../utils/anularVenta.js';
import { catalogoCacheado } from '../utils/catalogoCache.js'; // ⚡ caché del catálogo público
import { leerImpresiones, rebajarEnOpciones, rebajarEnHermanos, cambiosManuales, sincronizarManualEnHermanos, emparejarImpresiones } from '../utils/dorsales.js';

const router = express.Router();

// 🏬 ¿Es el usuario Tienda? (lo usa Jairo). EDITOR_SOLO_AJUSTE_USUARIOS para cambiarlo; copia en ProductAdminEditor.jsx
const SOLO_AJUSTE = (process.env.EDITOR_SOLO_AJUSTE_USUARIOS || 'tienda').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
const esUsuarioTienda = (nombre) => SOLO_AJUSTE.includes(String(nombre || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase());

/* ======================= Multer (Memoria) ======================= */
const storage = multer.memoryStorage();
// Límites: evita que una subida gigante o con cientos de archivos tumbe el servidor
const upload = multer({ storage, limits: { fileSize: 15 * 1024 * 1024, files: 6 } });

/* =========================== Helpers ============================ */

const ADULT_SIZES = ['S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL'];
const KID_SIZES   = ['16', '18', '20', '22', '24', '26', '28'];
const BALL_SIZES  = ['3', '4', '5']; 
const KEYCHAIN_SIZES = ['U'];
const ALL_SIZES   = new Set([...ADULT_SIZES, ...KID_SIZES, ...BALL_SIZES, ...KEYCHAIN_SIZES]);

function whoDidIt(req) {
  return req.user?.name ||
         req.user?.email ||
         req.headers['x-user'] ||
         req.body.user ||
         'Sistema';
}

// 🔒 Dueño del candado: SIEMPRE el usuario de la sesión (JWT). Lock, unlock y PUT usan esta misma función
// (antes el PUT comparaba contra sellerName y el lock contra req.user → si no coincidían daba 409 al guardar).
function lockOwner(req) {
  return String(req.user?.name || req.headers['x-user'] || req.body?.user || 'Sistema').trim();
}
const mismoDueno = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const LOCK_MS = 10 * 60 * 1000;

function diffInv(label, prev = {}, next = {}) {
  const sizes = new Set([...Object.keys(prev || {}), ...Object.keys(next || {})]);
  const out = [];
  for (const size of sizes) {
    const a = Number(prev?.[size] ?? 0);
    const b = Number(next?.[size] ?? 0);
    if (a !== b) out.push(`${label}[${size}]: ${a} → ${b}`);
  }
  return out;
}

function diffProduct(prev, next) {
  const changes = [];
  if (prev.name !== next.name) changes.push(`nombre: "${prev.name}" → "${next.name}"`);
  if (prev.price !== next.price) changes.push(`precio: ${prev.price} → ${next.price}`);
  if (prev.discountPrice !== next.discountPrice)
    changes.push(`descuento: ${prev.discountPrice} → ${next.discountPrice}`);
  if (prev.type !== next.type) changes.push(`tipo: "${prev.type}" → "${next.type}"`);

  const prevMundial = Boolean(prev.isMundial2026);
  const nextMundial = Boolean(next.isMundial2026);

  if (prevMundial !== nextMundial) {
    changes.push(`Mundial 2026: ${prevMundial ? 'Sí' : 'No'} → ${nextMundial ? 'Sí' : 'No'}`);
  }

  const prevTemp = Boolean(prev.isTemporada2627);
  const nextTemp = Boolean(next.isTemporada2627);

  if (prevTemp !== nextTemp) {
    changes.push(`Temporada 26-27: ${prevTemp ? 'Sí' : 'No'} → ${nextTemp ? 'Sí' : 'No'}`);
  }

  const prevNum = Boolean(prev.isNumerable);
  const nextNum = Boolean(next.isNumerable);

  if (prevNum !== nextNum) {
    changes.push(`Numerable: ${prevNum ? 'Sí' : 'No'} → ${nextNum ? 'Sí' : 'No'}`);
  }

  if (prev.teamFont !== next.teamFont) {
    changes.push(`Tipografía: ${prev.teamFont} → ${next.teamFont}`);
  }

  changes.push(...diffInv('Tienda', prev.tienda, next.tienda));
  changes.push(...diffInv('Bodega 1', prev.stock, next.stock));
  changes.push(...diffInv('Bodega 2', prev.bodega, next.bodega));

  return changes;
}

function uploadToCloudinary(buffer) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: 'products', resource_type: 'image', ...UPLOAD_LIMIT },
      (err, result) => (err ? reject(err) : resolve(result))
    );
    stream.end(buffer);
  });
}

function sanitizeInv(obj) {
  const clean = {};
  for (const [size, qty] of Object.entries(obj || {})) {
    if (!size) continue;
    const n = Math.max(0, Math.trunc(Number(qty) || 0));
    clean[String(size).trim()] = n;
  }
  return clean;
}

/* 📦 STOCK POR DIFERENCIA: el editor manda lo que escribió y cómo estaba al abrirlo (inventarioBase). Solo se aplica la
   diferencia sobre lo que hay AHORA en la BD ($inc), así un editor con datos viejos no pisa las ventas de otros. */
const UBICACIONES = [['tienda', 'Tienda'], ['stock', 'Bodega 1'], ['bodega', 'Bodega 2']];
function leerObjeto(v) {
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } }
  return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
}
/** → [{ campo, etiqueta, talla, antes, delta }] o null si el frontend es viejo (no manda inventarioBase) */
function leerDiferencias(body) {
  const base = leerObjeto(body.inventarioBase);
  if (!base) return null;
  const out = [];
  for (const [campo, etiqueta] of UBICACIONES) {
    const enviado = leerObjeto(body[campo]);
    if (!enviado) continue;
    const nuevo = sanitizeInv(enviado);
    const antes = sanitizeInv(leerObjeto(base[campo]));
    for (const talla of new Set([...Object.keys(antes), ...Object.keys(nuevo)])) {
      const delta = (nuevo[talla] ?? 0) - (antes[talla] ?? 0);
      if (delta && !/[.$]/.test(talla)) out.push({ campo, etiqueta, talla, antes: antes[talla] ?? 0, delta });
    }
  }
  return out;
}
/** Inventario de una ubicación con las diferencias sumadas (signo -1 = deshacerlas) */
function conDiferencias(inv, diferencias, campo, signo = 1) {
  const out = { ...(inv || {}) };
  for (const d of diferencias) if (d.campo === campo) out[d.talla] = (Number(out[d.talla]) || 0) + signo * d.delta;
  return out;
}

async function processDorsalOptions(rawOptions) {
  let list = rawOptions;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { list = []; }
  }
  if (!Array.isArray(list)) return [];

  const processed = await Promise.all(
    list.map(async (item) => {
      if (!item || typeof item !== 'object') return null;
      const name = String(item.name || '').trim();
      const number = String(item.number || '').trim();
      
      const quantity = Math.max(0, parseInt(item.quantity, 10) || 0);
      
      let imageUrl = String(item.imageUrl || '').trim();

      if (!name && !number) return null;

      if (imageUrl && imageUrl.startsWith('data:')) {
        try {
          const up = await cloudinary.uploader.upload(imageUrl, { folder: 'products/dorsales', resource_type: 'image', ...UPLOAD_LIMIT });
          imageUrl = up.secure_url;
        } catch (err) {
          console.error("Error subiendo imagen de dorsal a Cloudinary:", err);
        }
      }

      return { name, number, quantity, imageUrl };
    })
  );

  return processed.filter(Boolean);
}

// 🛟 Pasos que van DESPUÉS de mover el stock: si uno falla, se anota y se sigue (el historial siempre queda)
async function intentar(que, fn, porDefecto) {
  try { return await fn(); } catch (e) { console.error(`⚠️ [PRODUCTO] Falló ${que}:`, e.message); return porDefecto; }
}

/* ========================= Crear Producto ========================= */
router.post('/', requireRole('add'), upload.any(), async (req, res) => {
  try {
    const files = (req.files || []).filter(f =>
      f.fieldname === 'images' || f.fieldname === 'image'
    );

    if (!files.length) {
      return res.status(400).json({ error: 'No se enviaron imágenes' });
    }

    let tienda = {};
    try {
      if (typeof req.body.tienda === 'string') tienda = JSON.parse(req.body.tienda);
      else if (typeof req.body.tienda === 'object') tienda = req.body.tienda;
    } catch { tienda = {}; }
    const cleanTienda = sanitizeInv(tienda);

    let stock = {};
    try {
      if (typeof req.body.stock === 'string') stock = JSON.parse(req.body.stock);
      else if (typeof req.body.sizes === 'string') stock = JSON.parse(req.body.sizes);
      else if (typeof req.body.stock === 'object') stock = req.body.stock;
    } catch { stock = {}; }
    const cleanStock = sanitizeInv(stock);

    let bodega = {};
    try {
      if (typeof req.body.bodega === 'string') bodega = JSON.parse(req.body.bodega);
      else if (typeof req.body.bodega === 'object') bodega = req.body.bodega;
    } catch { bodega = {}; }
    const cleanBodega = sanitizeInv(bodega);

    // 👯 Se cayó el internet al guardar y le dieron otra vez: sin esto quedaba el producto repetido (y el inventario doble).
    // Solo si es idéntico (precio y cantidades): la misma camiseta con y sin parches son dos productos con el mismo nombre.
    const nombreNuevo = String(req.body.name || '').trim();
    const tipoNuevo = String(req.body.type || '').trim();
    const huella = (p) => JSON.stringify([Number(p.price) || 0, ...['tienda', 'stock', 'bodega'].map((c) => Object.entries(p[c] || {}).filter(([, q]) => Number(q) > 0).sort())]);
    const recientes = nombreNuevo ? await Product.find({
      name: { $regex: `^${escapeRegex(nombreNuevo)}$`, $options: 'i' }, type: tipoNuevo, createdAt: { $gte: new Date(Date.now() - 10 * 60 * 1000) },
    }).select('price tienda stock bodega').lean() : [];
    const esta = huella({ price: req.body.price, tienda: cleanTienda, stock: cleanStock, bodega: cleanBodega });
    if (recientes.some((p) => huella(p) === esta)) {
      return res.status(409).json({ code: 'YA_CREADO', error: `“${nombreNuevo}” (${tipoNuevo}) ya se creó hace un momento con las mismas cantidades. Buscalo en el catálogo; si es otra versión (ej. con parches), ponele algo distinto en el nombre.` });
    }

    const uploaded = await Promise.all(files.map(f => uploadToCloudinary(f.buffer)));
    const images = uploaded.map(u => ({ public_id: u.public_id, url: u.secure_url }));
    const imageSrc = images[0]?.url || '';
    const imageSrc2 = images[1]?.url || ''; 

    const isNumerable = req.body.isNumerable === 'true' || req.body.isNumerable === true;
    const dorsalOptions = isNumerable ? await processDorsalOptions(req.body.dorsalOptions) : [];

    const teamFont = req.body.teamFont || 'barca';

    const product = await Product.create({
      name: String(req.body.name || '').trim(),
      price: Number(req.body.price),
      discountPrice: Number(req.body.discountPrice) || 0,
      type: String(req.body.type || '').trim(),
      tienda: cleanTienda, 
      stock: cleanStock,
      bodega: cleanBodega,
      images,
      imageSrc,
      imageSrc2,
      hidden: req.body.hidden === 'true' || req.body.hidden === true,
      isMundial2026: req.body.isMundial2026 === 'true' || req.body.isMundial2026 === true,
      isTemporada2627: req.body.isTemporada2627 === 'true' || req.body.isTemporada2627 === true,
      isNumerable,
      dorsalOptions,
      teamFont 
    });

    // 👯 Player ↔ Fan iguales: si ya existe la hermana (mismo nombre), comparten impresiones (en las dos direcciones)
    const emparejados = await intentar('emparejar impresiones', () => emparejarImpresiones(product, req.app.get('io')), { adoptaron: [], adoptado: null });

    await crearHistorial({
      productId: String(product._id),
      user: whoDidIt(req),
      action: 'creó producto',
      item: `${product.name} (${product.type})`,
      date: new Date(),
      details: `📦 Stock inicial: ${resumenStock(product)} | imagen: ${imageSrc} | descuento: ${product.discountPrice}`
        + (emparejados.adoptado ? ' | 👯 Impresiones copiadas de su hermana Player/Fan' : '')
        + (emparejados.adoptaron.length ? ` | 👯 Impresiones activadas en: ${emparejados.adoptaron.map((p) => `${p.name} (${p.type})`).join(', ')}` : ''),
    });

    res.status(201).json(product);

  } catch (err) {
    console.error('POST /api/products error:', err);
    res.status(500).json({ error: 'Error al crear producto' });
  }
});

/* ==================== RUTAS DE BLOQUEO (CANDADO) ================== */

router.post('/:id/lock', requireRole('edit'), async (req, res) => {
  try {
      const product = await Product.findById(req.params.id).select('lockedBy lockedAt').lean();
      if (!product) return res.status(404).json({ error: "Producto no encontrado" });

      const user = lockOwner(req);
      const now = new Date();

      if (product.lockedBy && !mismoDueno(product.lockedBy, user)) {
          const lockAge = now - new Date(product.lockedAt || 0);
          if (lockAge < LOCK_MS) { 
              return res.status(409).json({ 
                  error: "Bloqueado", 
                  lockedBy: product.lockedBy 
              });
          }
      }

      // updateOne (no save) → un producto con datos viejos que no pasan validación igual se puede bloquear.
      // Llamarlo otra vez estando bloqueado por uno mismo renueva el candado (el editor lo hace cada pocos minutos).
      // 🔒 Solo si el candado sigue como se leyó: dos personas tocando "Editar" a la vez no entran las dos.
      const tomado = await Product.updateOne(
        { _id: req.params.id, lockedBy: product.lockedBy ?? null, lockedAt: product.lockedAt ?? null },
        { $set: { lockedBy: user, lockedAt: now } }
      );
      if (!tomado.matchedCount) {
          const otro = await Product.findById(req.params.id).select('lockedBy').lean();
          if (!otro) return res.status(404).json({ error: "Producto no encontrado" });
          if (!mismoDueno(otro.lockedBy, user)) return res.status(409).json({ error: "Bloqueado", lockedBy: otro.lockedBy || 'otro usuario' });
      }

      const freshProduct = await Product.findById(req.params.id).lean();
      res.json({ success: true, lockedBy: user, product: freshProduct });
  } catch (err) {
      console.error("Error en /lock:", err);
      res.status(500).json({ error: "Error al bloquear producto" });
  }
});

router.post('/:id/unlock', requireRole('edit'), async (req, res) => {
  try {
      const product = await Product.findById(req.params.id).select('lockedBy').lean();
      const user = lockOwner(req);

      if (product && mismoDueno(product.lockedBy, user)) {
          await Product.updateOne({ _id: req.params.id }, { $set: { lockedBy: null, lockedAt: null } });
      }
      res.json({ success: true });
  } catch (err) {
      res.status(500).json({ error: "Error al desbloquear producto" });
  }
});

/* ======================== Actualizar Producto (CONTROL DE VENTAS) ====================== */
router.put('/:id', requireRole('edit'), async (req, res) => {
  try {
    const prev = await Product.findById(req.params.id).lean();
    if (!prev) return res.status(404).json({ error: 'Producto no encontrado' });

    const user = (req.body.sellerName || req.body.user || whoDidIt(req) || 'Sistema').trim();

    if (prev.lockedBy && !mismoDueno(prev.lockedBy, lockOwner(req))) {
      const lockAge = new Date() - new Date(prev.lockedAt || 0);
      if (lockAge < LOCK_MS) {
        return res.status(409).json({ error: "Producto bloqueado por otro usuario", lockedBy: prev.lockedBy });
      }
    }

    let diferencias = leerDiferencias(req.body);
    if (!diferencias) {
      // 🚫 Página vieja (sin inventarioBase): mandaba totales y pisaba lo que otros habían movido. Ya no se aceptan.
      const pisa = UBICACIONES.some(([campo]) => {
        const enviado = leerObjeto(req.body[campo]);
        return enviado && Object.entries(sanitizeInv(enviado)).some(([t, n]) => n !== (Number(prev[campo]?.[t]) || 0));
      });
      if (pisa) return res.status(409).json({ code: 'VERSION_VIEJA', error: 'No se guardó: esta página está desactualizada. Cerrala, volvé a abrirla y hacé el cambio de nuevo.' });
      diferencias = [];
    }
    const pideVenta = req.body.isSale === true || req.body.isSale === 'true';
    const restadas = diferencias.reduce((n, d) => n + Math.max(0, -d.delta), 0);
    const esVenta = pideVenta && restadas > 0;

    // 🧮 Conteo / ajuste a mano: si esa talla cambió mientras se editaba, no se adivina (dos personas contando lo mismo
    // rebajarían dos veces). Se avisa y se vuelve a entrar. Las ventas sí siguen: restan sobre lo que haya.
    const cambioMientras = (p) => {
      if (esVenta) return null;
      const hay = (d) => Number(p?.[d.campo]?.[d.talla]) || 0;
      const d = diferencias.find((x) => hay(x) !== x.antes);
      return d ? { code: 'CAMBIO_STOCK', error: `No se guardó: mientras editabas, ${d.etiqueta} talla ${d.talla} pasó de ${d.antes} a ${hay(d)}. Cancelá la edición, volvé a entrar y revisá la cantidad.` } : null;
    };
    // 🚫 Ya no alcanza (otro la vendió antes): se avisa antes de subir fotos o tocar nada
    const noAlcanza = (p) => {
      const d = diferencias.find((x) => x.delta < 0 && (Number(p?.[x.campo]?.[x.talla]) || 0) + x.delta < 0);
      if (!d) return null;
      const hay = Number(p?.[d.campo]?.[d.talla]) || 0;
      return { code: 'SIN_STOCK', error: `No se guardó: en ${d.etiqueta} talla ${d.talla} ${hay === 1 ? 'queda 1' : `quedan ${hay}`} y estás rebajando ${-d.delta}. Cancelá la edición y volvé a entrar.` };
    };
    const edicionId = String(req.body.edicionId || '').slice(0, 60);
    const YA_GUARDADA = { code: 'YA_GUARDADA', error: 'Ese cambio ya se había guardado. Cancelá la edición y volvé a entrar para ver cómo quedó.' };
    if (edicionId && await Product.exists({ _id: prev._id, edicionesAplicadas: edicionId })) return res.status(409).json(YA_GUARDADA);
    const falta = cambioMientras(prev) || noAlcanza(prev);
    if (falta) return res.status(409).json(falta);

    // 🏬 El usuario Tienda (Jairo) no registra ventas desde el editor: solo "Solo actualizar" (las ventas van por el POS)
    if (pideVenta && restadas > 0 && !req.user?.isSuperUser && esUsuarioTienda(req.user?.name)) {
      return res.status(403).json({ code: 'TIENDA_SIN_VENTA', error: 'El usuario Tienda no registra ventas aquí: usá “Solo actualizar” (con la justificación).' });
    }
    // 📝 "Solo actualizar" que rebaja stock: la justificación es obligatoria y queda en el historial (dic-2026, pedido del dueño)
    const justificacion = String(req.body.justificacion || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!pideVenta && restadas > 0 && !justificacion) {
      return res.status(400).json({ code: 'FALTA_JUSTIFICACION', error: 'Escribí la justificación del cambio (por qué se rebaja el stock).' });
    }

    const update = {
      name: req.body.name?.trim() || prev.name,
      type: req.body.type?.trim() || prev.type,
      price: Number.isFinite(Number(req.body.price)) ? Math.trunc(Number(req.body.price)) : prev.price,
      discountPrice: Number.isFinite(Number(req.body.discountPrice))
        ? Math.trunc(Number(req.body.discountPrice))
        : prev.discountPrice,
      lockedBy: null,
      lockedAt: null
    };

    if (req.body.hidden !== undefined) update.hidden = req.body.hidden === 'true' || req.body.hidden === true;
    if (req.body.isMundial2026 !== undefined) update.isMundial2026 = req.body.isMundial2026 === 'true' || req.body.isMundial2026 === true;
    if (req.body.isTemporada2627 !== undefined) update.isTemporada2627 = req.body.isTemporada2627 === 'true' || req.body.isTemporada2627 === true;

    if (req.body.isNumerable !== undefined) {
      update.isNumerable = req.body.isNumerable === 'true' || req.body.isNumerable === true;
    }
    // ✍️ Cambios a mano en las impresiones: solo lo que se tocó en el editor (se copia luego al hermano Player/Fan)
    const conBaseDorsal = req.body.dorsalOptionsBase !== undefined;
    const enviadas = req.body.dorsalOptions !== undefined ? await processDorsalOptions(req.body.dorsalOptions) : null;
    if (req.body.teamFont !== undefined) {
      update.teamFont = req.body.teamFont;
    }

    let incomingImages = req.body.images;
    if (typeof incomingImages === 'string') {
      try { incomingImages = JSON.parse(incomingImages); } catch { incomingImages = undefined; }
    }

    if (Array.isArray(incomingImages)) {
      const prevList = prev.images || [];
      const processedImages = await Promise.all(
        incomingImages.map(async (raw) => {
          if (!raw) return null;
          const strVal = typeof raw === 'string' ? raw : (raw.url || raw.src || '');
          if (!strVal) return null;

          if (strVal.startsWith('data:')) {
            const up = await cloudinary.uploader.upload(strVal, { folder: 'products', resource_type: 'image', ...UPLOAD_LIMIT });
            return { public_id: up.public_id, url: up.secure_url };
          } else {
            const found = prevList.find(i => i.url === strVal);
            return found || { public_id: null, url: strVal };
          }
        })
      );
      const finalImages = processedImages.filter(Boolean);
      update.images = finalImages;
      update.imageSrc = finalImages[0]?.url || '';
      update.imageSrc2 = finalImages[1]?.url || ''; 
    }

    const nombreCliente = (req.body.customerName || "").trim();
    const huboRebajaStock = restadas > 0;

    // 👕 1. IMPRESIONES: una por cada camiseta rebajada que lleva dorsal (ver utils/dorsales.js).
    // Se rebajan aquí (en este producto) y luego en su hermano Player/Fan. El frontend ya no las rebaja.
    const impresiones = huboRebajaStock ? leerImpresiones(req.body).slice(0, restadas) : [];
    // Se arma sobre las impresiones que haya en ese instante (en el editor o subiendo fotos pudo venderse alguna)
    const armarDorsales = (actuales) => {
      const lista = (actuales || []).map((o) => ({ ...o }));
      const r = enviadas ? cambiosManuales(enviadas, req.body.dorsalOptionsBase, lista) : null;
      const opciones = (r ? r.opciones : lista).map((o) => ({ ...o }));
      const descontadosAqui = impresiones.length ? rebajarEnOpciones(opciones, impresiones) : [];
      return { opciones, descontadosAqui, tocar: Boolean(r) || descontadosAqui.length > 0, cambiosDorsal: r && conBaseDorsal ? r.cambios : null };
    };
    const selectedDorsalText = impresiones.length
      ? ` | 👕 Dorsal Impreso: ${impresiones.map((d) => `${d.name.toUpperCase()} #${d.number}`).join(', ')}`
      : '';

    // Ahora sí guardamos el producto principal ya con su dorsal rebajado.
    // 👈 Atómico: suma/resta sobre lo que haya en ese instante, solo si alcanza y si nadie lo tocó desde que se leyó (updatedAt)
    let updated = null;
    let dorsales = null;
    for (let i = 0; i < 40 && !updated; i++) {
      const ahora = await Product.findById(req.params.id).select('+edicionesAplicadas').lean();
      if (!ahora) return res.status(404).json({ error: 'Producto no encontrado' });
      if (edicionId && ahora.edicionesAplicadas?.includes(edicionId)) return res.status(409).json(YA_GUARDADA);
      const problema = cambioMientras(ahora) || noAlcanza(ahora);
      if (problema) return res.status(409).json(problema);

      dorsales = armarDorsales(ahora.dorsalOptions);
      const filtro = { _id: req.params.id, updatedAt: ahora.updatedAt ?? null };
      const operacion = { $set: { ...update, ...(dorsales.tocar ? { dorsalOptions: dorsales.opciones } : {}) } };
      for (const { campo, talla, delta } of diferencias) {
        operacion.$inc = { ...operacion.$inc, [`${campo}.${talla}`]: delta };
        if (delta < 0) filtro[`${campo}.${talla}`] = { $gte: -delta };
      }
      if (edicionId) {
        filtro.edicionesAplicadas = { $ne: edicionId };
        operacion.$push = { edicionesAplicadas: { $each: [edicionId], $slice: -20 } };
      }
      updated = await Product.findOneAndUpdate(filtro, operacion, { new: true, runValidators: true });
      if (!updated) await new Promise((r) => setTimeout(r, 5 + Math.random() * 40));
    }
    if (!updated) return res.status(409).json({ code: 'OCUPADO', error: 'No se guardó: esa camiseta está cambiando mucho en este momento. Probá de nuevo.' });
    const { cambiosDorsal, descontadosAqui } = dorsales;

    if (esVenta) {
      const now = new Date();
      const movimiento = { date: now.toISOString(), quantity: restadas };
      const totalMonth = [...(updated.popularCountHistory || []), movimiento]
        .filter(entry => {
          const d = new Date(entry.date);
          return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
        }).reduce((sum, e) => sum + (Number(e.quantity) || 0), 0);
      updated.isPopular = totalMonth >= 10;
      await intentar('contar populares', () => Product.updateOne({ _id: updated._id }, { $push: { popularCountHistory: movimiento }, $set: { isPopular: updated.isPopular } }));
    }

    const io = req.app.get('io');

    // ✍️ Copiar al hermano Player <-> Fan lo cambiado a mano (antes de rebajar la venta, para que cuadren igual)
    const sincronizados = (updated.isNumerable && cambiosDorsal)
      ? await intentar('copiar impresiones a la hermana', () => sincronizarManualEnHermanos(updated, cambiosDorsal, io), [])
      : [];
    const sincronizadosText = sincronizados.length
      ? ` | 🔁 Impresiones copiadas a: ${sincronizados.map((p) => `${p.name} (${p.type})`).join(', ')}`
      : '';

    // 👕 2. Rebajar las mismas impresiones en el hermano Player <-> Fan (mismo nombre) y emitir en vivo
    const descontados = [
      ...descontadosAqui.map((d) => ({ productId: String(updated._id), ...d })),
      ...(await intentar('rebajar la impresión en la hermana', () => rebajarEnHermanos(updated, impresiones, io), [])),
    ];

    // 👯 Si el hermano Player/Fan no era numerable (o no tenía impresiones), adopta las de este
    const emparejados = await intentar('emparejar impresiones', () => emparejarImpresiones(updated, io, { soloDar: true }), { adoptaron: [], adoptado: null });
    const emparejadosText = emparejados.adoptaron.length
      ? ` | 👯 Impresiones activadas en: ${emparejados.adoptaron.map((p) => `${p.name} (${p.type})`).join(', ')}`
      : '';

    const updatedObj = updated.toObject();

    // 🧹 Imágenes que tenía antes y ya no usa (foto reemplazada / dorsal cambiado):
    // se borran de Cloudinary en segundo plano, solo si nadie más las referencia.
    {
      const keep = productImageIds(updatedObj);
      const removed = [...productImageIds(prev)].filter((id) => !keep.has(id));
      // Seguro: si el producto quedó SIN fotos (casi seguro un error del cliente), no borramos nada:
      // en Cloudinary el borrado no se puede deshacer.
      const quedanFotos = (updatedObj.images || []).length > 0;
      if (removed.length && quedanFotos) destroyIfUnused(removed, { excludeProductId: prev._id }).catch(() => {});
    }
    // 📜 Con diferencias, el "antes" del historial es el real (lo que había justo al guardar)
    const prevReal = { ...prev, ...Object.fromEntries(UBICACIONES.map(([campo]) => [campo, conDiferencias(updatedObj[campo], diferencias, campo, -1)])) };
    const changes = diffProduct(prevReal, updatedObj);
    // ✍️ Impresiones cambiadas a mano (antes no quedaban en el historial)
    if (cambiosDorsal && updated.isNumerable) {
      const et = (o) => `${String(o.name || '').toUpperCase()} #${o.number}`;
      cambiosDorsal.cantidad.forEach((c) => changes.push(`Impresión ${et(c)} → ${c.quantity}`));
      cambiosDorsal.nuevas.forEach((c) => changes.push(`Impresión nueva ${et(c)}: ${Math.max(0, parseInt(c.quantity, 10) || 0)}`));
      cambiosDorsal.quitadas.forEach((c) => changes.push(`Impresión quitada ${et(c)}`));
    }
    
    const clienteFinal = nombreCliente && nombreCliente !== "No especificado" && nombreCliente !== "Ajuste de inventario"
      ? nombreCliente
      : (esVenta ? "Cliente General / Tienda" : "");

    let detalleText = '';
    
    if (esVenta) {
      detalleText = `[ID:${prev._id}] | ${diferencias.map((d) => `${d.etiqueta} [${d.talla}]: ${prevReal[d.campo][d.talla]} -> ${Number(updatedObj[d.campo]?.[d.talla]) || 0}`).join(' | ')}`;
    } else if (changes.length) {
      detalleText = changes.join(' | ');
    }

    let historyDoc = null;
    if (detalleText || esVenta) {
      let accionTexto = esVenta ? 'vendió / rebajó stock' : (restadas > 0 ? 'ajustó stock' : 'actualizó producto');
      
      if (clienteFinal) {
        detalleText = `👤 Cliente: ${clienteFinal} | [ID:${prev._id}] | ${detalleText}`;
      } else {
        detalleText = `[ID:${prev._id}] | ${detalleText}`;
      }

      detalleText += selectedDorsalText + sincronizadosText + emparejadosText;
      if (!esVenta && justificacion) detalleText += ` | 📝 Justificación: ${justificacion}`;

      historyDoc = await crearHistorial({
        user: user,
        action: accionTexto,
        item: `${updated.name} (${updated.type})`,
        date: new Date(),
        productId: String(prev._id),
        dorsalRefundData: impresiones.length
          ? {
              name: impresiones[0].name.toUpperCase(),
              number: impresiones[0].number,
              teamFont: updated.teamFont,
              impresiones,
              descontados,
            }
          : undefined,
        details: detalleText
      });
    }

    updatedObj._lastEditMeta = {
      user: user,
      customer: clienteFinal || nombreCliente,
      action: esVenta ? "rebajó stock" : "editó"
    };

    if (io) {
      emitProductUpdate(io, updatedObj);
    }

    // 📦 EMPAQUE: la venta entra sola a un empaque nuevo o a uno abierto del mismo cliente (no toca stock).
    // body.empaque = { empaqueId?, nuevo: { cliente, telefono, nota } } (con empaqueId: suma la nota y pone el teléfono si no tenía). Si falla, la venta igual queda.
    const pedidoEmpaque = req.body.empaque;
    // 🔁 También con "Solo actualizar" (cambios): si se rebajó stock va al empaque, pero queda como 'ajustó stock' y no comisiona
    if (huboRebajaStock && historyDoc && pedidoEmpaque && typeof pedidoEmpaque === 'object') {
      try {
        const empaqueId = /^[a-f\d]{24}$/i.test(String(pedidoEmpaque.empaqueId || '')) ? pedidoEmpaque.empaqueId : null;
        const r = await agregarVentasAEmpaque({
          destino: empaqueId ? { empaqueId, nuevo: pedidoEmpaque.nuevo || {} } : { nuevo: { ...(pedidoEmpaque.nuevo || {}), cliente: pedidoEmpaque.nuevo?.cliente || clienteFinal } },
          logs: [historyDoc.toObject()],
          por: user,
          io,
        });
        updatedObj._empaque = {
          _id: String(r.empaque._id), numero: r.empaque.numero, cliente: r.empaque.cliente, agregadas: r.agregadas,
          nuevo: !empaqueId || Boolean(r.cerradoEn), cerradoEn: r.cerradoEn, entrega: r.empaque.entrega || '', tieneGuia: Boolean(r.empaque.guia?.numero),
        };
      } catch (e) {
        updatedObj._empaque = { error: e.message || 'No se pudo mandar al empaque' };
      }
    }

    // Enviamos al frontend el producto YA con el dorsal rebajado para que aparezca de inmediato sin F5
    res.status(200).json(updatedObj);

  } catch (err) {
    console.error('PUT /api/products/:id error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Error al actualizar producto' });
  }
});

/* ================== 🗑️ ANULAR VENTA Y DEVOLVER STOCK ================== */
router.post('/anular/:id', requireAuth, rutaAnular); // respaldo de /api/sales/anular (misma lógica)


/* ========================== Eliminar Producto ========================= */
router.delete('/:id', requireRole('delete'), async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ error: 'Producto no encontrado' });

    const imageIds = [...productImageIds(product.toObject())];
    await product.deleteOne();
    // 🧹 Fotos + imágenes de dorsales (solo las que ningún otro producto/factura use)
    await intentar('borrar fotos', () => destroyIfUnused(imageIds, { excludeProductId: product._id }));

    await crearHistorial({
      productId: String(product._id),
      user: whoDidIt(req),
      action: 'eliminó producto',
      item: `${product.name} (${product.type})`,
      date: new Date(),
      details: `📦 Tenía: ${resumenStock(product)} | imagenes borradas: ${(product.images || []).length}`,
    });

    res.json({ message: 'Producto eliminado' });
  } catch (err) {
    console.error('DELETE /api/products/:id error:', err);
    res.status(500).json({ error: 'Error al eliminar producto' });
  }
});

/* =============================== GET LIST ============================== */
router.get('/', async (req, res) => {
  try {
    const page  = Math.max(parseInt(req.query.page || '1', 10), 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit || '21', 10), 1), 100);
    const q     = (req.query.q || '').trim();
    const type  = (req.query.type || '').trim();
    const sizes = (req.query.sizes || '').trim();
    const storeView = (req.query.storeView || '').trim(); 
    const sortParam = req.query.sort; 

    const find = {};
    // Los ocultos solo los ve quien tiene sesión con permiso (antes bastaba el header x-admin)
    if (!canSeeHidden(req.user)) find.hidden = { $ne: true };

    if (q) find.name = { $regex: escapeRegex(q), $options: 'i' };

    if (type === 'Ofertas') {
      find.discountPrice = { $gt: 0 };
      find.$expr = { $lt: ['$discountPrice', '$price'] };
    } else if (type === 'Populares') {
      find.isPopular = true;
    } else if (type === 'Mundial 2026') {
      find.isMundial2026 = true;
    } else if (type === 'Temp 26-27' || type === 'Temporada 26-27') {
      find.$or = [{ isTemporada2627: true }, { type: { $regex: '26-27', $options: 'i' } }];
    } else if (type) {
      find.type = type;
    }

    const allSizesArray = Array.from(ALL_SIZES);
    const sizesArr = sizes ? sizes.split(',').map(s => s.trim()).filter(Boolean) : [];

    if (storeView === 'tienda') {
      const checkSizes = sizesArr.length > 0 ? sizesArr : allSizesArray;
      find.$or = checkSizes.map(size => ({ [`tienda.${size}`]: { $gt: 0 } }));
    } else if (storeView === 'bodega1' || storeView === 'tienda1') {
      const checkSizes = sizesArr.length > 0 ? sizesArr : allSizesArray;
      find.$or = checkSizes.map(size => ({ [`stock.${size}`]: { $gt: 0 } }));
    } else if (storeView === 'bodega2' || storeView === 'tienda2') {
      const checkSizes = sizesArr.length > 0 ? sizesArr : allSizesArray;
      find.$or = checkSizes.map(size => ({ [`bodega.${size}`]: { $gt: 0 } }));
    } else if (sizesArr.length > 0) {
      find.$or = sizesArr.flatMap(size => ([
        { [`tienda.${size}`]: { $gt: 0 } },
        { [`stock.${size}`]: { $gt: 0 } },
        { [`bodega.${size}`]: { $gt: 0 } },
      ]));
    }

    // ⚡ Sin popularCountHistory (dic-2026): es una fila por cada venta, era ~75% del peso del catálogo y la página no lo usa
    //    (el backend lo sigue guardando y usando para "Populares").
    const projection = 'name price discountPrice type imageSrc images tienda stock bodega createdAt isPopular hidden isMundial2026 isTemporada2627 isNumerable teamFont dorsalOptions lockedBy';
    const sortOptions = sortParam === 'desc' ? { _id: -1 } : { name: 1, _id: 1 }; // 👈 desempate: Player y Fan se llaman igual y al paginar una podía salir repetida y la otra perderse

    const consultar = () => Promise.all([
      Product.find(find).select(projection).sort(sortOptions).skip((page - 1) * limit).limit(limit).lean(),
      Product.countDocuments(find),
    ]);
    // ⚡ Público → caché en memoria (se borra sola al escribir cualquier producto). Personal → siempre en vivo.
    const clavePublica = JSON.stringify([page, limit, q, type, sizes, storeView, sortParam === 'desc']);
    const [items, total] = canSeeHidden(req.user) ? await consultar() : await catalogoCacheado(clavePublica, consultar);

    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.json({ items, total, page, pages: Math.ceil(total / limit), limit });

  } catch (err) {
    console.error('GET /api/products error:', err);
    res.status(500).json({ error: 'Error al obtener los productos' });
  }
});

/* ================= OBTENER UN PRODUCTO POR ID DIRECTO ================= */
router.get('/:id', async (req, res) => {
  try {
    const product = await Product.findById(req.params.id).lean();
    if (!product || (product.hidden && !canSeeHidden(req.user))) {
      return res.status(404).json({ error: 'Producto no encontrado' });
    }
    res.json(product);
  } catch (err) {
    res.status(500).json({ error: 'Error al obtener producto' });
  }
});

export default router;