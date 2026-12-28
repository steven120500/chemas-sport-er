import React, { useState, useEffect, useRef } from "react";
import ConfirmarStock from "./ConfirmarStock";
import { analizarMovimiento, textoTraspaso } from "../utils/movimientoStock";
import { toast } from "react-toastify";
import { toast as toastHOT } from "react-hot-toast";
import { FaTimes, FaStore, FaWarehouse, FaBoxOpen, FaPlus, FaTshirt, FaUser, FaCheck } from "react-icons/fa";
import ModalShell from "./ModalShell";
import EmpaqueDestino from "./EmpaqueDestino";
import { noEsCamiseta } from "../utils/comisionable"; // 💰 llaveros y LEGO no comisionan
import { EMPAQUE_INICIAL, empaquePayload, faltaEmpaque } from "../utils/empaque"; // 📦 a qué empaque va la venta

const TALLAS_ADULTO = ["S", "M", "L", "XL", "XXL", "3XL", "4XL"];
const TALLAS_NINO = ["16", "18", "20", "22", "24", "26", "28"];
const TALLAS_BALON = ["3", "4", "5"];
const ACCEPTED_TYPES = ["image/png", "image/jpg", "image/jpeg", "image/heic"];
const THUMB_MAX_W = 240;

function transformCloudinary(url, maxW) {
  try {
    const u = new URL(url);
    if (!u.hostname.includes("res.cloudinary.com")) return url;
    const parts = u.pathname.split("/upload/");
    if (parts.length < 2) return url;
    const transforms = `f_auto,q_auto:eco,c_limit,w_${maxW}`;
    u.pathname = `${parts[0]}/upload/${transforms}/${parts[1]}`;
    return u.toString();
  } catch {
    return url;
  }
}

// 💸 Comprime la foto en el navegador antes de subirla (igual que AddProductModal):
// máx. 1000px de ancho, WebP calidad 0.75. Si el navegador no puede (ej. HEIC en Chrome),
// devuelve la original y el backend la limita igual al subirla a Cloudinary.
async function compressToDataUrl(file, maxWidth = 1000, quality = 0.75) {
  const original = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("No se pudo leer la imagen"));
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(file);
  });
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("Formato no soportado por el navegador"));
      i.src = original;
    });
    const ratio = img.width > maxWidth ? maxWidth / img.width : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * ratio);
    canvas.height = Math.round(img.height * ratio);
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    const webp = canvas.toDataURL("image/webp", quality);
    const out = webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/jpeg", quality);
    return out.length < original.length ? out : original;
  } catch {
    return original;
  }
}

function isLikelyObjectId(v) {
  return typeof v === "string" && /^[0-9a-fA-F]{24}$/.test(v);
}

const AVISO_GUARDAR = "confirmar-guardar"; // un solo aviso a la vez

export default function ProductAdminEditor({
  product,
  viewProduct,
  API_BASE,
  displayName,
  onCancel,
  onSaveSuccess,
  onDeleteSuccess,
  canDelete,
  user,
}) {
  // 📸 El producto como estaba al abrir el editor (recién leído del servidor con el candado), congelado mientras se edita.
  // ⚠️ Antes las casillas salían de `product` (catálogo, a veces viejo) y al guardar le devolvían al stock lo que otros ya habían vendido.
  const [base] = useState(() => viewProduct || product || {});
  const [edicionId] = useState(() => `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`); // 👈 para que un reintento no rebaje dos veces
  const cortePrevio = useRef(false); // 📶 algún intento de guardar quedó sin respuesta
  const [invMode, setInvMode] = useState("stock"); 
  const [editedTienda, setEditedTienda] = useState(base?.tienda || {}); 
  const [editedStock, setEditedStock] = useState(base?.stock || {}); 
  const [editedBodega, setEditedBodega] = useState(base?.bodega || {}); 
  
  const [editedName, setEditedName] = useState(base?.name || "");
  const [editedPrice, setEditedPrice] = useState(base?.price ?? 0);
  const [editedDiscountPrice, setEditedDiscountPrice] = useState(base?.discountPrice ?? 0);
  const [editedType, setEditedType] = useState(base?.type || "Player");
  
  const [editedHidden, setEditedHidden] = useState(base?.hidden || false);
  const [editedIsMundial2026, setEditedIsMundial2026] = useState(base?.isMundial2026 || false);
  const [editedIsTemporada2627, setEditedIsTemporada2627] = useState(base?.isTemporada2627 || false);
  
  // 🔥 ESTADOS DE DORSALES DINÁMICOS 🔥
  const [editedIsNumerable, setEditedIsNumerable] = useState(base?.isNumerable || false);
  const [editedTeamFont, setEditedTeamFont] = useState(base?.teamFont || "barca");
  const [editedDorsalOptions, setEditedDorsalOptions] = useState(() => {
    if (Array.isArray(base?.dorsalOptions) && base.dorsalOptions.length > 0) {
      return base.dorsalOptions.map((opt) => ({
        name: opt?.name || "",
        number: opt?.number || "",
        quantity: opt?.quantity ?? "",
        imageUrl: opt?.imageUrl || "",
      }));
    }
    return [
      { name: "", number: "", quantity: "", imageUrl: "" },
      { name: "", number: "", quantity: "", imageUrl: "" },
      { name: "", number: "", quantity: "", imageUrl: "" },
    ];
  });

  // ✍️ Impresiones como estaban al abrir el editor: el backend compara contra esto para saber qué se cambió a mano
  // (y copiarlo a la hermana Player/Fan) sin pisar ventas que pasen mientras el editor está abierto.
  const [dorsalOptionsBase] = useState(() =>
    (Array.isArray(base?.dorsalOptions) ? base.dorsalOptions : [])
      .filter((o) => o && (o.name || o.number))
      .map((o) => ({ name: o.name || "", number: o.number || "", quantity: o.quantity ?? 0 }))
  );

  // 👕 IMPRESIÓN DE CADA CAMISETA REBAJADA: un índice de dorsalOptions por camiseta ("" = sin impresión)
  const [purchasedDorsalIdxs, setPurchasedDorsalIdxs] = useState([]);
  
  const [loading, setLoading] = useState(false);
  const [showBuyerModal, setShowBuyerModal] = useState(false);
  const [confirmCommission, setConfirmCommission] = useState(false); 
  const [buyerName, setBuyerName] = useState("");
  const [justificacion, setJustificacion] = useState(""); // 📝 obligatoria en "Solo actualizar" si se rebaja stock
  const [pideJustificacion, setPideJustificacion] = useState(false); // 📝 paso que sale DESPUÉS de tocar "Solo actualizar"
  // 🏬 El usuario Tienda (Jairo) solo puede "Solo actualizar" (copia de esUsuarioTienda en api/routes/productRoutes.js)
  const soloAjuste = !user?.isSuperUser && String(user?.username || displayName || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase() === "tienda";
  const [empaque, setEmpaque] = useState(EMPAQUE_INICIAL); // 📦 /empaque: nuevo o uno abierto del cliente

  const [localImages, setLocalImages] = useState([]);

  useEffect(() => {
    setLocalImages(
      base?.images?.length
        ? base.images.map((img) => ({ src: typeof img === "string" ? img : img.url, isNew: false }))
        : [
            ...(base?.imageSrc ? [{ src: base.imageSrc, isNew: false }] : []),
            ...(base?.imageSrc2 ? [{ src: base.imageSrc2, isNew: false }] : []),
          ]
    );
  }, [base]);

  const isNino = editedType === "Niño";
  const isBalon = editedType === "Balón" || editedType === "Balones";
  const isLlavero = editedType === "Llaveros" || editedType === "LEGO"; // por unidad (talla U)
  const tallasDelTipo = isLlavero ? ["U"] : (isBalon ? TALLAS_BALON : isNino ? TALLAS_NINO : TALLAS_ADULTO);
  // 👻 Unidades guardadas en una talla que no es de esta categoría (ej. una Retro con stock en la 28): antes no se veían
  // ni se podían corregir. Salen al final, en rojo.
  const tallasDeMas = [...new Set([base?.tienda, base?.stock, base?.bodega].flatMap((inv) => Object.entries(inv || {}).filter(([, q]) => Number(q) > 0).map(([t]) => t)))]
    .filter((t) => !tallasDelTipo.includes(t));
  const tallasVisibles = [...tallasDelTipo, ...tallasDeMas];

  const handleStockChange = (size, value) => {
    toastHOT.dismiss(AVISO_GUARDAR); // 👈 si el aviso quedó abierto, ya no vale (tenía las cantidades de antes)
    const val = Math.max(0, parseInt(value, 10) || 0); // 👈 nunca negativo
    if (invMode === "tienda") setEditedTienda(prev => ({ ...prev, [size]: val }));
    else if (invMode === "stock") setEditedStock(prev => ({ ...prev, [size]: val }));
    else setEditedBodega(prev => ({ ...prev, [size]: val }));
  };

  const handleImageChange = async (e, index) => {
    const file = e.target.files?.[0];
    if (!file || !ACCEPTED_TYPES.includes(file.type)) return;
    let src;
    try {
      src = await compressToDataUrl(file);
    } catch {
      return;
    }
    setLocalImages((prev) => {
      const copy = prev.slice();
      if (index >= copy.length) copy.push({ src, isNew: true });
      else copy[index] = { src, isNew: true };
      return copy;
    });
  };

  const handleImageRemove = (index) => {
    setLocalImages((prev) => {
      const copy = prev.slice();
      copy.splice(index, 1);
      return copy;
    });
  };

  const handleDorsalChange = (index, field, value) => {
    setEditedDorsalOptions(prev => {
      const newOpts = [...prev];
      newOpts[index] = { ...newOpts[index], [field]: value };
      return newOpts;
    });
  };

  const handleAddDorsalRow = () => {
    setEditedDorsalOptions(prev => [
      ...prev,
      { name: "", number: "", quantity: "", imageUrl: "" }
    ]);
  };

  const handleRemoveDorsalRow = (index) => {
    setEditedDorsalOptions(prev => {
      if (prev.length <= 1) {
        return [{ name: "", number: "", quantity: "", imageUrl: "" }];
      }
      return prev.filter((_, i) => i !== index);
    });
  };

  const getInventoryChanges = () => {
    const changes = [];
    const baseTienda = base?.tienda || {};
    const baseStock = base?.stock || {};
    const baseBodega = base?.bodega || {};

    tallasVisibles.forEach((size) => {
      const oldTienda = parseInt(baseTienda[size] ?? 0, 10);
      const newTienda = parseInt(editedTienda?.[size] ?? 0, 10);
      if (oldTienda !== newTienda) changes.push(`Tienda [${size}]: ${oldTienda} -> ${newTienda}`);

      const oldStock = parseInt(baseStock[size] ?? 0, 10);
      const newStock = parseInt(editedStock?.[size] ?? 0, 10);
      if (oldStock !== newStock) changes.push(`Bodega 1 [${size}]: ${oldStock} -> ${newStock}`);

      const oldBodega = parseInt(baseBodega[size] ?? 0, 10);
      const newBodega = parseInt(editedBodega?.[size] ?? 0, 10);
      if (oldBodega !== newBodega) changes.push(`Bodega 2 [${size}]: ${oldBodega} -> ${newBodega}`);
    });
    return changes;
  };

  // 🔑 Llaveros y LEGO también abren la venta (se registran y van a empaque); llaveros y LEGO no comisionan (utils/comisionable.js)
  // 🔁 Un traspaso (se resta en una bodega y se suma igual en otra) no es venta: no pide cliente ni impresión
  const movimiento = () =>
    analizarMovimiento(base, { tienda: editedTienda, stock: editedStock, bodega: editedBodega }, tallasVisibles);

  // Cuántas camisetas salen de verdad (por talla, sin contar las que solo cambiaron de bodega)
  const contarUnidadesRebajadas = () => movimiento().tallas.reduce((n, f) => n + Math.max(0, -f.neto), 0);

  // Filtramos las opciones válidas de dorsal para mostrarlas en el selector de venta
  const validDorsalsForSelect = editedDorsalOptions
    .map((opt, originalIdx) => ({ ...opt, originalIdx }))
    .filter((opt) => (opt.name && opt.name.trim() !== "") || (opt.number && opt.number.trim() !== ""));

  // ¿Alcanzan las impresiones escogidas? (ej. 2 camisetas con FERMÍN #7 y solo queda 1)
  const impresionFaltante = () => {
    const usadas = {};
    purchasedDorsalIdxs.forEach((v) => { if (v !== "") usadas[v] = (usadas[v] || 0) + 1; });
    for (const [idx, n] of Object.entries(usadas)) {
      const opt = editedDorsalOptions[Number(idx)];
      const quedan = Math.max(0, parseInt(opt?.quantity, 10) || 0);
      if (opt && n > quedan) return `Solo ${quedan === 1 ? "queda 1 impresión" : `quedan ${quedan} impresiones`} de ${(opt.name || "JUGADOR").toUpperCase()} #${opt.number}.`;
    }
    return "";
  };

  // conEmpaque: "Solo actualizar" del modal (cambios) también puede mandar a empaque, sin comisionar
  const handleSave = async (clientName = "", isSale = false, conEmpaque = false, motivo = "") => {
    if (loading) return;
    const id = product?._id || product?.id;
    if (!id || !isLikelyObjectId(id)) return toast.error("ID de producto inválido");

    try {
      setLoading(true);
      const clean = (obj) => Object.fromEntries(Object.entries(obj || {}).map(([k, v]) => [k, Math.max(0, parseInt(v, 10) || 0)]));
      const cleanTienda = clean(editedTienda);
      const cleanStock = clean(editedStock);
      const cleanBodega = clean(editedBodega);

      const finalCustomer = clientName || (isSale ? "Cliente General / Tienda" : "Ajuste de inventario");
      const clientTag = isSale && finalCustomer ? `👤 Cliente: ${finalCustomer} | ` : "";

      // 👕 Impresiones escogidas (una por camiseta). El backend las rebaja aquí y en el hermano Player/Fan.
      const finalDorsalOptions = editedDorsalOptions.map(opt => ({ ...opt }));
      const purchasedDorsals = editedIsNumerable && contarUnidadesRebajadas() > 0 // 👈 en un traspaso no se gasta ninguna impresión
        ? purchasedDorsalIdxs
            .filter((v) => v !== "" && finalDorsalOptions[Number(v)])
            .map((v) => ({ name: finalDorsalOptions[Number(v)].name, number: finalDorsalOptions[Number(v)].number }))
        : [];

      const payload = {
        productId: id,
        name: editedName.trim(), 
        price: Math.max(0, parseInt(editedPrice, 10) || 0),
        discountPrice: Math.max(0, parseInt(editedDiscountPrice, 10) || 0), 
        type: editedType.trim(),
        tienda: cleanTienda, 
        stock: cleanStock,   
        bodega: cleanBodega, 
        inventarioBase: { tienda: clean(base?.tienda), stock: clean(base?.stock), bodega: clean(base?.bodega) }, // 👈 el backend aplica solo la diferencia
        edicionId,
        images: localImages.map((i) => i?.src).filter(Boolean),
        imageSrc: typeof localImages[0]?.src === "string" ? localImages[0].src : null,
        imageSrc2: typeof localImages[1]?.src === "string" ? localImages[1].src : null,
        imageAlt: editedName.trim(), 
        hidden: Boolean(user?.isSuperUser) ? editedHidden : (base?.hidden || false), 
        isMundial2026: editedIsMundial2026,
        isTemporada2627: editedIsTemporada2627, 
        
        isNumerable: editedIsNumerable,
        teamFont: editedIsNumerable ? editedTeamFont : 'barca',
        dorsalOptions: editedIsNumerable ? finalDorsalOptions : [],
        dorsalOptionsBase,
        purchasedDorsals,

        customerName: finalCustomer,
        sellerName: displayName,
        user: displayName,
        isSale: Boolean(isSale),
        justificacion: isSale ? "" : motivo, // 📝 queda en el historial del "Solo actualizar"
        empaque: isSale || conEmpaque ? empaquePayload(empaque, finalCustomer) : null, // 📦 (también en cambios: va al empaque pero no comisiona)
        details: `${clientTag}[ID:${id}] | ${getInventoryChanges().join(" | ")}`, 
      };
      
      let tiendaModificada = [];
      const tiendaVieja = base?.tienda || {};
      const stockViejo = base?.stock || {};
      const bodegaVieja = base?.bodega || {};
      
      if (tallasVisibles.some((size) => parseInt(tiendaVieja[size] ?? 0, 10) !== parseInt(cleanTienda[size] ?? 0, 10))) tiendaModificada.push("Tienda");
      if (tallasVisibles.some((size) => parseInt(stockViejo[size] ?? 0, 10) !== parseInt(cleanStock[size] ?? 0, 10))) tiendaModificada.push("Bodega 1");
      if (tallasVisibles.some((size) => parseInt(bodegaVieja[size] ?? 0, 10) !== parseInt(cleanBodega[size] ?? 0, 10))) tiendaModificada.push("Bodega 2");
      const etiquetaTienda = tiendaModificada.length > 0 ? tiendaModificada.join(" y ") : "";

      // 📶 Si se corta el internet se reintenta solo: `edicionId` evita que el mismo cambio entre dos veces
      let res = null;
      let huboCorte = false;
      for (let intento = 0; !res; intento++) {
        try {
          res = await fetch(`${API_BASE}/api/products/${encodeURIComponent(id)}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json", "x-user": displayName },
            body: JSON.stringify(payload),
          });
        } catch {
          huboCorte = true;
          cortePrevio.current = true;
          if (intento >= 2) {
            throw Object.assign(new Error("Sin internet: no sabemos si se guardó. No cierres esta pantalla; cuando vuelva la señal tocá Guardar otra vez (no se duplica)."), { delServidor: true });
          }
          await new Promise((r) => setTimeout(r, 1500 * (intento + 1)));
        }
      }

      if (!res.ok) {
        if (res.status === 413) throw new Error("La foto es demasiado pesada.");
        if (res.status === 409) {
          const data = await res.json().catch(() => ({}));
          if (data.code === "YA_GUARDADA" && (huboCorte || cortePrevio.current)) {
            // ✅ El primer intento sí había entrado, solo se perdió la respuesta
            const fresco = await fetch(`${API_BASE}/api/products/${encodeURIComponent(id)}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
            if (fresco) {
              toast.success("El cambio sí había quedado guardado.");
              onSaveSuccess(fresco);
              return;
            }
          }
          if (data.code) throw Object.assign(new Error(data.error), { delServidor: true }); // ya no alcanza el stock / ya se había guardado
          const err = new Error("Bloqueado");
          err.lockedBy = data.lockedBy;
          throw err;
        }
        if (res.status === 400 || res.status === 403) {
          const data = await res.json().catch(() => ({}));
          if (data.code) throw Object.assign(new Error(data.error), { delServidor: true }); // falta justificación / Tienda no vende
        }
        throw new Error("Error en el servidor al guardar.");
      }

      const dbUpdatedProduct = await res.json();
      const infoEmpaque = dbUpdatedProduct._empaque; // 📦 resultado de mandarla al empaque
      delete dbUpdatedProduct._empaque;
      setPurchasedDorsalIdxs([]);
      setEmpaque(EMPAQUE_INICIAL);
      onSaveSuccess(dbUpdatedProduct);
      if (infoEmpaque) {
        if (infoEmpaque.error) toast.error(`${isSale ? "La venta" : "El cambio"} quedó, pero no entró al empaque: ${infoEmpaque.error} Mandala desde el historial.`, { autoClose: 9000 });
        else {
          if (infoEmpaque.cerradoEn) toast.warn(`🔒 El empaque #${infoEmpaque.cerradoEn} ya había cerrado: la camiseta fue a uno nuevo, #${infoEmpaque.numero}.`, { autoClose: 9000 });
          else toast.info(`📦 ${infoEmpaque.nuevo ? "Empaque nuevo" : "Agregada al empaque"} #${infoEmpaque.numero} · ${infoEmpaque.cliente}`);
        }
      }

      if (isSale) {
        toast.success(etiquetaTienda ? `Venta registrada en ${etiquetaTienda}.` : "Venta registrada correctamente.");
      } else {
        toast.success(etiquetaTienda ? `Cambio realizado en ${etiquetaTienda}.` : "Cambios guardados correctamente.");
      }

    } catch (err) {
      console.error("Error al guardar:", err);
      if (err.delServidor) {
        toast.error(err.message, { autoClose: 9000 });
      } else if (err.message === "Bloqueado") {
        toast.error(`No se guardó: ${err.lockedBy || "otro usuario"} tiene abierta esta camiseta. Cancelá la edición y volvé a entrar cuando termine.`);
      } else {
        toast.error(err.message === "La foto es demasiado pesada." ? "La foto pesa mucho. Intenta subir una más ligera." : "Error al procesar datos");
      }
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async () => {
    if (loading) return;
    const id = product?._id || product?.id;
    if (!id || !isLikelyObjectId(id)) return toast.error("ID inválido");

    try {
      setLoading(true);
      
      const res = await fetch(`${API_BASE}/api/products/${encodeURIComponent(id)}`, {
        method: "DELETE", 
        headers: { "Content-Type": "application/json", "x-user": displayName },
      });

      if (!res.ok) throw new Error("Error en el servidor al eliminar");

      onDeleteSuccess(id);
      toast.success("Producto eliminado correctamente.");

    } catch (err) {
      console.error("Error al eliminar:", err);
      toast.error("Error al eliminar el producto");
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-10 lg:gap-16 items-start w-full text-black">
        {/* LADO IZQUIERDO: IMÁGENES */}
        <div className="w-full">
          <div className="flex gap-4 justify-center flex-wrap p-8 rounded-3xl border border-gray-200 bg-gray-50 shadow-sm">
            {localImages.map((img, i) => {
              const thumbUrl = img?.src ? transformCloudinary(img.src, THUMB_MAX_W) : "";
              return (
                <div key={i} className="relative group">
                  <img src={thumbUrl || img.src} alt={`img-${i}`} className="h-40 w-40 object-cover rounded-2xl shadow-sm border border-gray-200 bg-white" />
                  <button onClick={() => handleImageRemove(i)} className="absolute -top-3 -right-3 bg-red-600 text-white rounded-full p-2.5 shadow-lg hover:bg-red-700 cursor-pointer transition-transform hover:scale-105">
                    <FaTimes size={12} />
                  </button>
                  <div className="absolute inset-x-0 bottom-0 bg-white opacity-0 group-hover:opacity-100 transition-opacity flex justify-center py-2.5 rounded-b-2xl border-t border-gray-200 backdrop-blur-sm">
                    <label className="text-black text-xs cursor-pointer font-bold tracking-wide uppercase">
                      Cambiar
                      <input type="file" className="hidden" accept="image/*" onChange={(e) => handleImageChange(e, i)} />
                    </label>
                  </div>
                </div>
              );
            })}
            {localImages.length < 2 && (
              <label className="h-40 w-40 flex flex-col items-center justify-center border-2 border-dashed border-gray-300 bg-white rounded-2xl cursor-pointer hover:border-black transition-colors group shadow-sm">
                <span className="text-3xl mb-1 text-gray-400 group-hover:text-black transition-colors">+</span>
                <span className="text-xs font-bold uppercase tracking-wider text-gray-400 group-hover:text-black transition-colors">Añadir Foto</span>
                <input type="file" className="hidden" accept="image/*" onChange={(e) => handleImageChange(e, localImages.length)} />
              </label>
            )}
          </div>
        </div>

        {/* LADO DERECHO: FORMULARIO */}
        <div className="w-full flex flex-col">
          <div className="mb-8">
            <label className="block text-xs text-gray-500 mb-1.5 font-bold uppercase tracking-widest ml-1">Tipo</label>
            <select 
              value={editedType} 
              onChange={(e) => setEditedType(e.target.value)} 
              className="w-full px-4 py-3 border border-gray-300 rounded-xl mb-4 font-semibold outline-none cursor-pointer focus:border-black bg-white text-black transition-colors shadow-sm"
            >
              {["Player", "Fan", "Mujer", "Nacional", "Abrigos", "Retro", "Niño", "F1", "NBA", "MLB", "NFL", "Balón", "Llaveros", "LEGO"].map((t) => <option key={t} value={t}>{t}</option>)}
            </select>

            <label className="block text-xs text-gray-500 mb-1.5 font-bold uppercase tracking-widest ml-1">Nombre</label>
            <input 
              type="text" 
              className="w-full border border-gray-300 rounded-xl px-4 py-3 text-lg font-black outline-none mb-4 focus:border-black bg-white text-black transition-colors shadow-sm placeholder-gray-400" 
              value={editedName} 
              onChange={(e) => setEditedName(e.target.value)} 
              placeholder="Nombre del producto"
            />

            <div className="flex gap-4">
              <div className="w-1/2">
                <label className="block text-xs text-gray-500 mb-1.5 font-bold uppercase tracking-widest ml-1">Precio</label>
                <input 
                  type="number" 
                  className="w-full border border-gray-300 rounded-xl px-4 py-3 text-lg font-bold outline-none focus:border-black bg-white text-black transition-colors shadow-sm" 
                  value={editedPrice} 
                  onChange={(e) => setEditedPrice(e.target.value)} 
                />
              </div>
              <div className="w-1/2">
                <label className="block text-xs text-gray-500 mb-1.5 font-bold uppercase tracking-widest ml-1">Descuento</label>
                <input 
                  type="number" 
                  className="w-full border border-gray-300 rounded-xl px-4 py-3 text-lg font-bold outline-none focus:border-black bg-white text-black transition-colors shadow-sm" 
                  value={editedDiscountPrice} 
                  onChange={(e) => setEditedDiscountPrice(e.target.value)} 
                />
              </div>
            </div>
          </div>

          {/* INVENTARIO */}
          <div className="mb-8">
            <div className="rounded-3xl p-6 border border-gray-200 bg-white shadow-sm">
              <p className="text-center font-bold text-black uppercase tracking-widest mb-5 text-xs">Modificando Inventario</p>
              
              <div className="flex gap-2 mb-6">
                <button 
                  className={`flex-1 flex flex-col items-center justify-center p-3 rounded-2xl border transition-all cursor-pointer ${invMode === "stock" ? "border-black bg-black text-white shadow-md" : "border-gray-200 bg-gray-50 text-gray-500 hover:border-black hover:text-black"}`} 
                  onClick={() => setInvMode("stock")}
                >
                  <FaBoxOpen size={20} className="mb-1" />
                  <span className="font-black text-[10px] uppercase tracking-wider">Bodega 1</span>
                </button>
                <button 
                  className={`flex-1 flex flex-col items-center justify-center p-3 rounded-2xl border transition-all cursor-pointer ${invMode === "bodega" ? "border-black bg-black text-white shadow-md" : "border-gray-200 bg-gray-50 text-gray-500 hover:border-black hover:text-black"}`} 
                  onClick={() => setInvMode("bodega")}
                >
                  <FaWarehouse size={20} className="mb-1" />
                  <span className="font-black text-[10px] uppercase tracking-wider">Bodega 2</span>
                </button>
                <button 
                  className={`flex-1 flex flex-col items-center justify-center p-3 rounded-2xl border transition-all cursor-pointer ${invMode === "tienda" ? "border-black bg-black text-white shadow-md" : "border-gray-200 bg-gray-50 text-gray-500 hover:border-black hover:text-black"}`} 
                  onClick={() => setInvMode("tienda")}
                >
                  <FaStore size={20} className="mb-1" />
                  <span className="font-black text-[10px] uppercase tracking-wider">Tienda</span>
                </button>
              </div>

              <div className="p-5 rounded-2xl border border-gray-200 bg-gray-50 transition-colors duration-300">
                <div className="grid grid-cols-4 gap-x-3 gap-y-5">
                  {tallasVisibles.map((size) => {
                    const currentVal = invMode === "tienda" ? editedTienda[size] : invMode === "stock" ? editedStock[size] : editedBodega[size];

                    return (
                      <div key={size} className="relative mt-2">
                        <div className="absolute -top-2.5 left-1/2 transform -translate-x-1/2 px-2 text-[10px] font-black tracking-widest uppercase z-10 text-white rounded-full" style={{ background: tallasDeMas.includes(size) ? "#dc2626" : "#000" }}>
                          {size}
                        </div>
                        <input 
                          type="number" 
                          min="0" 
                          className={`w-full h-12 pt-1 border border-gray-300 rounded-2xl text-center font-black text-lg bg-white text-black focus:outline-none focus:border-black transition-all ${!currentVal ? 'opacity-70 shadow-sm' : 'shadow-md border-black'}`} 
                          value={currentVal || ""} 
                          placeholder="0" 
                          onWheel={(e) => e.target.blur()} 
                          onChange={(e) => handleStockChange(size, e.target.value)} 
                        />
                      </div>
                    );
                  })}
                </div>
                {tallasDeMas.length > 0 && (
                  <p className="text-xs font-bold text-red-600 mt-4 text-center">
                    Talla {tallasDeMas.join(", ")}: hay unidades guardadas pero no es talla de {editedType}. Pasalas a la talla correcta o dejalas en 0.
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="mb-8 p-5 rounded-2xl border border-gray-200 bg-gray-50 shadow-sm">
            <p className="text-xs text-black font-bold uppercase tracking-widest mb-4">Opciones del Sistema</p>
            <div className="flex flex-col gap-4">
              
              {Boolean(user?.isSuperUser) && (
                <label className="flex items-center gap-4 cursor-pointer group">
                  <div className="relative flex items-center">
                    <input type="checkbox" checked={editedHidden} onChange={(e) => setEditedHidden(e.target.checked)} className="sr-only" />
                    <div className={`w-11 h-6 rounded-full transition-colors ${editedHidden ? 'bg-black' : 'bg-gray-300'}`}></div>
                    <div className={`absolute left-1 top-1 w-4 h-4 bg-white rounded-full transition-transform ${editedHidden ? 'transform translate-x-5' : ''}`}></div>
                  </div>
                  <div className="flex flex-col">
                    <span className="text-sm font-black text-black">Ocultar Producto</span>
                    <span className="text-xs text-gray-500 font-medium">Nadie podrá verlo en la tienda.</span>
                  </div>
                </label>
              )}

              <label className="flex items-center gap-4 cursor-pointer group">
                <div className="relative flex items-center">
                  <input type="checkbox" checked={editedIsMundial2026} onChange={(e) => setEditedIsMundial2026(e.target.checked)} className="sr-only" />
                  <div className={`w-11 h-6 rounded-full transition-colors ${editedIsMundial2026 ? 'bg-black' : 'bg-gray-300'}`}></div>
                  <div className={`absolute left-1 top-1 w-4 h-4 bg-white rounded-full transition-transform ${editedIsMundial2026 ? 'transform translate-x-5' : ''}`}></div>
                </div>
                <div className="flex flex-col">
                  <span className="text-sm font-black text-black">Torneo: Mundial 2026</span>
                  <span className="text-xs text-gray-500 font-medium">Aparecerá en el filtro especial.</span>
                </div>
              </label>

              <label className="flex items-center gap-4 cursor-pointer group">
                <div className="relative flex items-center">
                  <input type="checkbox" checked={editedIsTemporada2627} onChange={(e) => setEditedIsTemporada2627(e.target.checked)} className="sr-only" />
                  <div className={`w-11 h-6 rounded-full transition-colors ${editedIsTemporada2627 ? 'bg-black' : 'bg-gray-300'}`}></div>
                  <div className={`absolute left-1 top-1 w-4 h-4 bg-white rounded-full transition-transform ${editedIsTemporada2627 ? 'transform translate-x-5' : ''}`}></div>
                </div>
                <div className="flex flex-col">
                  <span className="text-sm font-black text-black">Temporada 26-27</span>
                  <span className="text-xs text-gray-500 font-medium">Muestra el sello circular vintage en la chema.</span>
                </div>
              </label>

              {Boolean(user?.isSuperUser) && (
                <label className="flex items-center gap-4 cursor-pointer group border-t border-gray-200 pt-4 mt-2">
                  <div className="relative flex items-center">
                    <input type="checkbox" checked={editedIsNumerable} onChange={(e) => setEditedIsNumerable(e.target.checked)} className="sr-only" />
                    <div className={`w-11 h-6 rounded-full transition-colors ${editedIsNumerable ? 'bg-blue-600' : 'bg-gray-300'}`}></div>
                    <div className={`absolute left-1 top-1 w-4 h-4 bg-white rounded-full transition-transform ${editedIsNumerable ? 'transform translate-x-5' : ''}`}></div>
                  </div>
                  <div className="flex flex-col">
                    <span className="text-sm font-black text-blue-700">Habilitar Dorsales</span>
                    <span className="text-xs text-gray-500 font-medium">Permite elegir nombres y números (Rodri 16).</span>
                  </div>
                </label>
              )}

              {Boolean(user?.isSuperUser) && editedIsNumerable && (
                <div className="animate-fade-in-up mt-2">
                  <label className="block text-xs font-bold text-blue-800 uppercase tracking-widest mb-1.5">Tipografía Oficial</label>
                  <select
                    value={editedTeamFont}
                    onChange={(e) => setEditedTeamFont(e.target.value)}
                    className="w-full bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 text-sm font-bold text-blue-900 focus:ring-2 focus:ring-blue-300 focus:border-blue-400 outline-none transition-all cursor-pointer"
                  >
                    <option value="barca">F.C. Barcelona (26/27)</option>
                    <option value="barca_visita">F.C. Barcelona Visita (dorado)</option>
                    <option value="barca_tercera">F.C. Barcelona Tercera (azul/rojo)</option>
                    <option value="madrid">Real Madrid</option>
                    <option value="madrid_rosa">Real Madrid Tercera Rosada (beige)</option>
                    <option value="madrid_verde">Real Madrid Visitante Verde (blanco)</option>
                    <option value="boca">Boca Juniors</option>
                    <option value="boca_visita">Boca Visita 26/27 (rayada)</option>
                    <option value="river">River Plate</option>
                    <option value="saprissa">Saprissa Local 26/27 (vino)</option>
                    <option value="saprissa_visita">Saprissa Visita 26/27 (blanca)</option>
                  </select>
                </div>
              )}
            </div>
          </div>

          {/* 🔥 CONTENEDOR DE DORSALES CON UN SOLO BOTÓN "+" Y SCROLL HORIZONTAL 🔥 */}
          {Boolean(user?.isSuperUser) && editedIsNumerable && (
            <div className="bg-white border-2 border-blue-100 p-5 rounded-3xl mb-8 shadow-sm">
               <div className="flex items-center justify-between mb-4">
                 <label className="text-xs font-bold text-blue-600 uppercase tracking-widest">
                   Dorsales Disponibles ({editedDorsalOptions.length})
                 </label>
                 <button
                   type="button"
                   onClick={handleAddDorsalRow}
                   className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-2 rounded-xl text-[11px] font-black uppercase tracking-wider shadow-sm transition-all cursor-pointer"
                 >
                   <FaPlus size={10} /> Agregar Nombre
                 </button>
               </div>

               {/* Contenedor con scroll horizontal (con teclado y mouse) */}
               <div className="max-h-80 overflow-y-auto overflow-x-auto pr-1 pb-2 scrollbar-thin scrollbar-thumb-blue-200" tabIndex={0}>
                 <div className="min-w-[340px] space-y-3">
                   {editedDorsalOptions.map((opt, i) => (
                      <div key={`dorsal-${i}`} className="flex items-center gap-2">
                         <input
                           type="text"
                           placeholder="Jugador (Ej. PEDRI)"
                           value={opt.name}
                           onChange={(e) => handleDorsalChange(i, 'name', e.target.value)}
                           className="w-[46%] min-w-[140px] bg-gray-50 border border-blue-100 rounded-xl px-3 py-3 text-sm font-black text-blue-900 uppercase focus:ring-2 focus:ring-blue-100 focus:border-blue-400 outline-none transition-all placeholder-blue-300"
                         />
                         <input
                           type="text"
                           placeholder="N°"
                           value={opt.number}
                           onChange={(e) => handleDorsalChange(i, 'number', e.target.value)}
                           className="w-[22%] min-w-[65px] bg-gray-50 border border-blue-100 rounded-xl px-2 py-3 text-sm font-black text-blue-900 text-center focus:ring-2 focus:ring-blue-100 focus:border-blue-400 outline-none transition-all placeholder-blue-300"
                         />
                         <input
                           type="number"
                           min="0"
                           placeholder="Cant."
                           value={opt.quantity}
                           onChange={(e) => handleDorsalChange(i, 'quantity', e.target.value)}
                           title="Cantidad de este dorsal disponible"
                           className="w-[22%] min-w-[65px] bg-gray-50 border border-blue-100 rounded-xl px-2 py-3 text-sm font-black text-blue-900 text-center focus:ring-2 focus:ring-blue-100 focus:border-blue-400 outline-none transition-all placeholder-blue-300"
                         />
                         <button
                           type="button"
                           onClick={() => handleRemoveDorsalRow(i)}
                           title="Quitar fila"
                           className="w-[10%] min-w-[36px] h-11 flex items-center justify-center rounded-xl bg-red-50 text-red-500 hover:bg-red-500 hover:text-white transition-colors cursor-pointer flex-shrink-0"
                         >
                           <FaTimes size={12} />
                         </button>
                      </div>
                   ))}
                 </div>
               </div>

               <p className="text-[10px] text-blue-400 font-medium leading-tight mt-3 text-center">
                 Controla el inventario de las impresiones. Si la cantidad llega a 0, dejará de ofrecerse a los clientes. Usa las flechas del teclado para desplazar si no cabe.
               </p>
            </div>
          )}

          <div className="mt-auto flex flex-col gap-3">
            <button
              className="w-full bg-black hover:bg-zinc-800 text-white py-4 sm:py-5 text-sm rounded-2xl font-black tracking-widest uppercase shadow-md transition-transform cursor-pointer"
              onClick={() => {
                const mov = movimiento();
                const salen = contarUnidadesRebajadas();
                const abrirVenta = () => {
                  setPurchasedDorsalIdxs(Array(salen).fill(""));
                  setConfirmCommission(false);
                  setPideJustificacion(false);
                  setShowBuyerModal(true);
                };

                // Si solo redujo stock y el producto es numerable, vamos directo a la venta: ahí se escoge
                // la impresión de CADA camiseta rebajada (ver purchasedDorsalIdxs)
                if (mov.tipo === "rebaja" && editedIsNumerable && validDorsalsForSelect.length > 0) {
                  abrirVenta();
                  return;
                }
                toastHOT(
                  (t) => (
                    <ConfirmarStock
                      mov={mov}
                      cambios={getInventoryChanges()}
                      onNo={() => toastHOT.dismiss(t.id)}
                      onSi={() => {
                        toastHOT.dismiss(t.id);
                        if (salen > 0) abrirVenta();
                        // 🔁 Traspaso: se guarda de una vez y el historial dice de dónde a dónde
                        else handleSave("", false, false, mov.salen > 0 ? `🔁 Traspaso: ${textoTraspaso(mov)}` : "");
                      }}
                    />
                  ),
                  { id: AVISO_GUARDAR, duration: 20000, style: { background: "transparent", boxShadow: "none", padding: 0, maxWidth: "none" } }
                );
              }}
              disabled={loading}
            >
              {loading ? "GUARDANDO..." : "GUARDAR CAMBIOS"}
            </button>
            <button 
              className="w-full bg-white border-2 border-gray-300 text-gray-500 hover:text-black hover:border-black hover:bg-gray-50 py-3 text-xs rounded-2xl font-bold tracking-widest uppercase cursor-pointer transition-colors" 
              onClick={onCancel} 
              disabled={loading}
            >
              CANCELAR EDICIÓN
            </button>
          </div>
        </div>
      </div>

      {/* 🔥 MODAL MULTI-PASO DE VENTA CON SELECTOR DE DORSAL 🔥 */}
      {showBuyerModal && (
        <ModalShell
          size="sm"
          dismissible={false}
          footer={
            pideJustificacion ? (
              <>
                <button type="button" onClick={() => setPideJustificacion(false)} disabled={loading} className="md-btn is-ghost">
                  Volver
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!justificacion.trim()) return toast.error("Escribí la justificación del cambio (por qué se rebaja el stock).");
                    setShowBuyerModal(false);
                    setPideJustificacion(false);
                    handleSave(buyerName.trim(), false, true, justificacion.trim());
                    setBuyerName("");
                    setJustificacion("");
                  }}
                  disabled={loading || !justificacion.trim()}
                  className="md-btn is-primary"
                >
                  Guardar cambio
                </button>
              </>
            ) : !confirmCommission ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    // 🔁 Cambio: no comisiona, pero si el switch de empaque está prendido igual va a empaque
                    if (empaque.mandar && !buyerName.trim()) return toast.error("Para mandarla a empaque ingresá el nombre del cliente (o apagá “Mandar a empaque”).");
                    const falta = impresionFaltante() || faltaEmpaque(empaque);
                    if (falta) return toast.error(falta);
                    setPideJustificacion(true); // 📝 la justificación se pide en el paso siguiente
                  }}
                  disabled={loading}
                  className={soloAjuste ? "md-btn is-primary" : "md-btn is-ghost"}
                >
                  Solo actualizar
                </button>
                {!soloAjuste && <button
                  type="button"
                  onClick={() => {
                    if (!buyerName.trim()) {
                      toast.error("Debes ingresar el nombre del cliente para registrar la venta.", { style: { background: '#fff', color: '#000' }});
                      return;
                    }
                    const falta = impresionFaltante() || faltaEmpaque(empaque); // 📦 empaque y entrega escogidos a mano
                    if (falta) return toast.error(falta);
                    setConfirmCommission(true);
                  }}
                  disabled={loading}
                  className="md-btn is-primary"
                >
                  Registrar venta
                </button>}
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setConfirmCommission(false)}
                  disabled={loading}
                  className="md-btn is-ghost"
                >
                  No, volver
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowBuyerModal(false);
                    setConfirmCommission(false);
                    handleSave(buyerName.trim(), true);
                    setBuyerName("");
                  }}
                  disabled={loading}
                  className="md-btn is-success"
                >
                  Sí, confirmar
                </button>
              </>
            )
          }
        >
          <div className="md-steps" aria-hidden="true">
            <i className="is-on" />
            <i className={confirmCommission || pideJustificacion ? "is-on" : ""} />
          </div>

          {pideJustificacion ? (
            <>
              <div className="md-center">
                <span className="md-big-icon"><FaUser /></span>
                <span className="md-eyebrow">Solo actualizar</span>
                <h3 className="md-title">¿Por qué se rebaja el stock?</h3>
                <p className="md-subtitle">Es obligatoria y sale en el historial junto al cambio.</p>
              </div>
              <label className="md-field">
                <span className="md-label">Justificación del cambio *</span>
                <textarea
                  className="md-input"
                  rows={3}
                  maxLength={300}
                  placeholder="Ej: cambio de talla, camiseta dañada, se contó mal…"
                  value={justificacion}
                  onChange={(e) => setJustificacion(e.target.value)}
                  autoFocus
                />
              </label>
            </>
          ) : !confirmCommission ? (
            <>
              <div className="md-center">
                <span className="md-big-icon"><FaUser /></span>
                <span className="md-eyebrow">{soloAjuste ? "Cambio de stock" : "Venta · Paso 1 de 2"}</span>
                <h3 className="md-title">{soloAjuste ? "¿Para quién es?" : "¿Quién compró?"}</h3>
                <p className="md-subtitle">Rebajaste existencias del inventario. Ingresá el nombre completo del cliente para dejarlo registrado.</p>
              </div>

              <label className="md-field">
                <span className="md-label">Nombre completo</span>
                <input
                  type="text"
                  placeholder="Ej: Emanuel Espinoza"
                  className="md-input"
                  value={buyerName}
                  onChange={(e) => setBuyerName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && buyerName.trim() && !soloAjuste) setConfirmCommission(true); }}
                  autoFocus
                />
              </label>

              {/* 👕 IMPRESIÓN POR CAMISETA (solo si el producto es numerable) */}
              {editedIsNumerable && validDorsalsForSelect.length > 0 && purchasedDorsalIdxs.length > 0 && (
                <div className="md-section is-blue">
                  <span className="md-section-title">
                    <FaTshirt /> {purchasedDorsalIdxs.length > 1 ? `Impresión de cada camiseta (${purchasedDorsalIdxs.length})` : "Dorsal vendido"}
                  </span>
                  {purchasedDorsalIdxs.map((valor, n) => (
                    <label key={`sale-dorsal-${n}`} className="md-field">
                      {purchasedDorsalIdxs.length > 1 && <span className="md-label">Camiseta {n + 1}</span>}
                      <select
                        value={valor}
                        onChange={(e) => setPurchasedDorsalIdxs((arr) => arr.map((v, k) => (k === n ? e.target.value : v)))}
                        className="md-input"
                      >
                        <option value="">Sin dorsal (camiseta lisa)</option>
                        {validDorsalsForSelect.map((opt) => (
                          <option key={`sale-dorsal-${n}-${opt.originalIdx}`} value={opt.originalIdx}>
                            {opt.name ? opt.name.toUpperCase() : "JUGADOR"} — #{opt.number} (Quedan: {opt.quantity || 0})
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                  <p className="md-hint">Se rebaja de las impresiones de la Player y la Fan a la vez. Si se anula la venta, se devuelven.</p>
                </div>
              )}

              {/* 📦 EMPAQUE: nuevo o agregar al que ya tiene abierto este cliente */}
              <EmpaqueDestino cliente={buyerName} value={empaque} onChange={setEmpaque} onCliente={setBuyerName} />
              {empaque.mandar && <p className="md-hint">🔁 “Solo actualizar” (cambios) también la manda a empaque, pero no cuenta como venta ni comisión.</p>}

            </>
          ) : (
            <div className="md-center">
              <span className="md-big-icon is-green"><FaCheck /></span>
              <span className="md-eyebrow">Venta · Paso 2 de 2</span>
              <h3 className="md-title">Confirmar comisión</h3>
              <p className="md-subtitle">
                ¿Seguro que hiciste una venta o un cambio{buyerName.trim() ? <> a <b style={{ color: "#000" }}>{buyerName.trim()}</b></> : null}?
              </p>
              <p className="md-hint" style={{ marginTop: 8 }}>
                {empaque.mandar ? (empaque.empaqueId ? "📦 Se agrega a su empaque abierto." : "📦 Va a un empaque nuevo.") : "Sin empaque (ya se entregó)."}
                {noEsCamiseta({ type: editedType }) && <><b>💰 No comisiona</b> (llaveros y LEGO no comisionan). </>}
                {empaque.mandar && !empaque.guiaYa && ({ mensajero: " 🛵 Mensajero: la guía se hace en /guias.", correos: " 📮 Correos: la guía se hace en /guias.", tienda: " 🏬 Recoge en tienda.", despues: " ⏳ Entrega sin definir." }[empaque.entrega] || "")}
              </p>
            </div>
          )}
        </ModalShell>
      )}
    </>
  );
}