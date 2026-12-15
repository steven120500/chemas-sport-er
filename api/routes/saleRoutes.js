import express from 'express';
import History from '../models/History.js';
import Product from '../models/Product.js';

import { requireAuth } from '../middleware/auth.js';
import { emitProductUpdate } from '../utils/realtime.js';
import { devolverImpresiones } from '../utils/dorsales.js';
import { marcarVentaAnulada } from '../utils/empaques.js'; // 📦 la camiseta queda tachada en su empaque

const router = express.Router();

/* ========================================================
   🗑️ ANULAR VENTA: Devuelve el stock y elimina de comisiones
   ======================================================== */
router.post('/anular/:id', requireAuth, async (req, res) => {
  try {
    const logId = req.params.id;
    console.log("➡️ [ANULAR] Solicitud para venta ID:", logId);

    // 1. Buscamos el registro en History
    const log = await History.findById(logId);
    if (!log) {
      return res.status(404).json({ error: "Registro de venta no encontrado en el historial." });
    }

    const detailsStr = typeof log.details === "string" ? log.details : JSON.stringify(log.details || "");

    // 🎯 2. Extraemos el ID limpio de 24 caracteres
    const rawIdSearch = `${req.body?.productId || ''} ${log?.productId || ''} ${detailsStr}`;
    const [, idLimpio] = rawIdSearch.match(/([a-f0-9]{24})/i) || [];
    const cleanProductId = idLimpio || null;

    let product = null;

    // Búsqueda directa por ID en MongoDB
    if (cleanProductId) {
      product = await Product.findById(cleanProductId);
      if (product) {
        console.log("🎯 [ANULAR] ¡Camiseta encontrada por ID directo!:", product.name);
      }
    }

    // Respaldo por nombre si era una venta vieja sin ID
    if (!product) {
      const rawItemName = String(req.body?.item || log.item || "").trim();
      const cleanItemName = rawItemName.replace(/\s*\([^)]*\)$/, "").trim();

      const normalize = (str) =>
        String(str || "")
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase()
          .replace(/[^a-z0-9 ]/g, " ")
          .trim();

      const targetWords = normalize(cleanItemName).split(/\s+/).filter(w => w.length > 1);
      const allProducts = await Product.find({}, '_id name tienda stock bodega'); // 🔥 Se agregó 'tienda'

      let maxMatches = 0;
      for (const p of allProducts) {
        const pNorm = normalize(p.name);
        if (pNorm === normalize(cleanItemName) || pNorm === normalize(rawItemName)) {
          product = p;
          break;
        }
        const matches = targetWords.filter(word => pNorm.includes(word)).length;
        if (matches > maxMatches && matches >= 2) {
          maxMatches = matches;
          product = p;
        }
      }
    }

    // 🔁 "Solo actualizar" (ajustó stock): solo se devuelve si únicamente rebajó. Si algo subió fue un traspaso
    // entre bodegas (o una entrada) y devolverlo sumaría camisetas que nunca salieron.
    if (/ajust/i.test(String(log.action || ''))) {
      const cambios = [...detailsStr.matchAll(/\[[^\]]*\]\s*:\s*(\d+)\s*(?:->|→)\s*(\d+)/g)];
      if (!cambios.length || cambios.some(([, a, b]) => Number(b) > Number(a))) {
        return res.status(409).json({ error: 'Ese ajuste movió camisetas entre bodegas: no se puede devolver solo. Corregilo editando el producto.' });
      }
    }

    // 3. Obtenemos las tallas válidas a devolver
    let prendas = [];
    if (Array.isArray(req.body?.items) && req.body.items.length > 0) {
      prendas = req.body.items.filter(it => it.talla && it.talla !== "U");
    }

    if (prendas.length === 0) {
      // Limpiamos [ID:...] del texto antes de buscar tallas
      const cleanDetails = detailsStr.replace(/\[ID:[^\]]+\]\s*\|?\s*/gi, "").trim();
      const regex = /\[(.*?)\]\s*:\s*(\d+)\s*(?:->|→|-|to)\s*(\d+)/gi;
      let m;

      while ((m = regex.exec(cleanDetails)) !== null) {
        const [matchCompleto, tallaCapturada, valorViejo, valorNuevo] = m;
        const talla = String(tallaCapturada || "").trim().toUpperCase();
        const oldV = Number(valorViejo) || 0;
        const newV = Number(valorNuevo) || 0;
        
        // 🔥 Corrección: Identificar correctamente Tienda, Bodega 1 y Bodega 2
        // 👈 Solo el pedazo de este cambio (desde el último "|"): antes leía todo lo de atrás y en
        // "Bodega 1[M]: 3 → 2 | Tienda[M]: 1 → 0" devolvía la de Tienda a Bodega 1
        const subStr = cleanDetails.substring(cleanDetails.lastIndexOf('|', m.index) + 1, m.index);
        let tienda = "Tienda";
        if (subStr.includes("Bodega 2") || subStr.includes("Tienda #2")) tienda = "Bodega 2";
        else if (subStr.includes("Bodega 1") || subStr.includes("Tienda #1")) tienda = "Bodega 1";

        if (talla.includes("ID") || talla.length > 5) continue;

        const cantidad = Math.abs(oldV - newV);
        if (cantidad > 0 && talla && talla !== "U") {
          for (let i = 0; i < cantidad; i++) {
            prendas.push({ tienda, talla });
          }
        }
      }

      // Respaldo seguro si solo tenía [talla]
      if (prendas.length === 0) {
        const [, fallbackTalla] = cleanDetails.match(/\[([A-Z0-9]+)\]/i) || [];
        if (fallbackTalla) {
          const t = String(fallbackTalla).toUpperCase();
          let tienda = "Tienda";
          if (cleanDetails.includes("Bodega 2") || cleanDetails.includes("Tienda #2")) tienda = "Bodega 2";
          else if (cleanDetails.includes("Bodega 1") || cleanDetails.includes("Tienda #1")) tienda = "Bodega 1";
          
          prendas.push({ tienda, talla: t });
        }
      }
    }

    // 4. Si encontramos el producto y tiene tallas válidas, devolvemos el stock
    if (product && prendas.length > 0) {
      // 🔥 Corrección: Ahora clonamos las TRES ubicaciones
      const updatedTienda = { ...(product.tienda || {}) };
      const updatedStock = { ...(product.stock || {}) };
      const updatedBodega = { ...(product.bodega || {}) };

      prendas.forEach(({ tienda, talla }) => {
        const tUpper = String(talla || "").trim().toUpperCase();
        if (tUpper && tUpper !== "U") {
          const t = String(tienda || "").trim();
          
          // 🔥 Lógica exacta para repartir a la ubicación correcta
          if (t === "Bodega 2" || t === "Tienda #2") {
            updatedBodega[tUpper] = (Number(updatedBodega[tUpper]) || 0) + 1;
          } else if (t === "Bodega 1" || t === "Tienda #1") {
            updatedStock[tUpper] = (Number(updatedStock[tUpper]) || 0) + 1;
          } else {
            // Por defecto, si dice "Tienda", cae aquí
            updatedTienda[tUpper] = (Number(updatedTienda[tUpper]) || 0) + 1;
          }
        }
      });

      // 🔥 Guardado forzado y directo en MongoDB para las TRES ubicaciones
      const updatedProduct = await Product.findByIdAndUpdate(
        product._id,
        { $set: { tienda: updatedTienda, stock: updatedStock, bodega: updatedBodega } },
        { new: true }
      );

      console.log("💾 [ANULAR] Stock devuelto con éxito a:", updatedProduct.name);

      // Notificar por WebSockets
      const io = req.app.get('io');
      if (io && updatedProduct) {
        emitProductUpdate(io, updatedProduct.toObject());
      }
    } else {
      console.log("ℹ️ [ANULAR] Registro sin tallas físicas registradas; procediendo a limpiar del historial.");
    }

    // 👕 4b. Devolvemos las impresiones (dorsales) que se rebajaron, en el producto y su hermano Player/Fan
    let impresionesDevueltas = 0;
    try {
      impresionesDevueltas = await devolverImpresiones(log, product, req.app.get('io'));
      if (impresionesDevueltas) console.log(`👕 [ANULAR] ${impresionesDevueltas} impresión(es) devuelta(s)`);
    } catch (err) {
      console.error("⚠️ [ANULAR] No se pudieron devolver las impresiones:", err.message);
    }

    // 5. Eliminamos la venta de History en todos los casos
    await History.findByIdAndDelete(logId);
    await marcarVentaAnulada(logId, req.user?.name, req.app.get('io')); // 📦 "QUITAR" en el empaque
    console.log("✅ [ANULAR] Venta eliminada de History exitosamente.");

    return res.status(200).json({ 
      success: true, 
      message: (product && prendas.length > 0)
        ? `Venta anulada. Se devolvieron las tallas a la ubicación correcta de ${product.name}.`
        : "Venta eliminada del historial correctamente."
    });

  } catch (error) {
    console.error("❌ [ANULAR] Error fatal:", error);
    return res.status(500).json({ error: "Error en el servidor al anular: " + error.message });
  }
});

export default router;