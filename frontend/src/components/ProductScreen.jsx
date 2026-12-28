import React, { useEffect, useMemo, useState } from "react";
import { toast } from "react-toastify";
import { toast as toastHOT } from "react-hot-toast";
import { FaChevronLeft, FaChevronRight, FaWhatsapp, FaRulerCombined, FaInfoCircle, FaTshirt, FaTruck, FaCreditCard, FaComments, FaEdit, FaTrashAlt } from "react-icons/fa";
import { useCart } from "../cart/useCart";
import { ShoppingCart } from "lucide-react";
import { io } from "socket.io-client";
import { getToken } from "../authFetch";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion"; 
import ProductAdminEditor from "./ProductAdminEditor"; 
import Medidas from "./Medidas";
import { esDorsalImagen, glifoDorsal } from "../utils/dorsalImagenes";

const API_BASE = "https://chemas-sport-er-backend.onrender.com";

const TALLAS_ADULTO = ["S", "M", "L", "XL", "XXL", "3XL", "4XL"];
const TALLAS_NINO = ["16", "18", "20", "22", "24", "26", "28"];
const TALLAS_BALON = ["3", "4", "5"];
const MODAL_IMG_MAX_W = 1000; // fijo: nítido en pantallas retina sin descargar 2000px+

/* =====================================================================
   🖼️ DORSAL CON IMÁGENES (Saprissa): mismas coordenadas que el de fuente (viewBox 300x340).
   Nombre: cada letra sobre la misma curva (Q) que usa el textPath, girada según la curva.
   Número: centrado en x=150 con la base en numberY. Letras que no tenemos se saltan.
   ===================================================================== */
function DorsalImagenes({ teamFont, layout, nombre, numero, reduceMotion }) {
  const cp = 2 * layout.nameCurve - layout.nameY; // punto de control (igual que controlPointY)
  const altoLetra = (nombre.length > 9 ? layout.nameSize - 5 : layout.nameSize) * 0.78;
  const separacion = altoLetra * (layout.nameGap ?? 0.08); // Boca visita: letras más separadas
  const altoNumero = layout.numberSize * 0.78;
  const solapeNumero = altoNumero * 0.03;

  // Curva M -120,nameY Q 150,cp 420,nameY → x es lineal en t (el control está en el centro)
  const enCurva = (x) => {
    const t = (x + 120) / 540;
    const y = (1 - t) * (1 - t) * layout.nameY + 2 * t * (1 - t) * cp + t * t * layout.nameY;
    const dy = 2 * (1 - t) * (cp - layout.nameY) + 2 * t * (layout.nameY - cp);
    return { y, ang: (Math.atan2(dy, 540) * 180) / Math.PI };
  };

  const fila = (texto, alto, sep) => {
    const piezas = [...texto].map((ch) => (ch === " " ? { espacio: alto * 0.3 } : glifoDorsal(teamFont, ch))).filter(Boolean);
    const anchos = piezas.map((p) => (p.espacio ? p.espacio : p.ratio * alto));
    const total = anchos.reduce((a, b) => a + b, 0) + sep * Math.max(0, piezas.length - 1);
    let x = 150 - total / 2;
    return piezas.map((p, i) => {
      const w = anchos[i];
      const pieza = { ...p, x, w };
      x += w + sep;
      return pieza;
    }).filter((p) => !p.espacio);
  };

  const letras = nombre ? fila(nombre, altoLetra, separacion) : [];
  const digitos = numero ? fila(numero, altoNumero, -solapeNumero) : [];

  return (
    <>
      {letras.map((p, i) => {
        const cx = p.x + p.w / 2;
        const { y, ang } = enCurva(cx);
        return (
          <motion.image
            key={`l-${i}`}
            href={p.src}
            x={p.x}
            y={y - altoLetra}
            width={p.w}
            height={altoLetra}
            preserveAspectRatio="none"
            transform={`rotate(${ang.toFixed(2)} ${cx.toFixed(2)} ${y.toFixed(2)})`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: reduceMotion ? 0 : 0.2 + i * 0.045, duration: 0.18 }}
          />
        );
      })}
      {digitos.length > 0 && (
        <motion.g
          style={{ transformBox: "fill-box", transformOrigin: "50% 50%" }}
          initial={reduceMotion ? false : { opacity: 0, scale: 1.7 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ type: "spring", stiffness: 420, damping: 20, delay: 0.12 }}
        >
          {digitos.map((p, i) => (
            <image key={`n-${i}`} href={p.src} x={p.x} y={layout.numberY - altoNumero} width={p.w} height={altoNumero} preserveAspectRatio="none" />
          ))}
        </motion.g>
      )}
    </>
  );
}

/* =====================================================================
   🎯 PANEL DE CALIBRACIÓN INDEPENDIENTE (PLAYER VS FAN)
   ===================================================================== */
const getDorsalLayout = (teamFont, productType = "") => {
  const isPlayer = productType.toLowerCase().includes("player");

  // 🎨 Variantes de color (solo color/borde; las medidas están en MEDIDAS_NUEVAS)
  const VARIANTES_COLOR = {
    // Real Madrid tercera rosada: beige casi blanco (offsetX: centrado en la espalda)
    madrid_rosa: { colorTop: "#FDFAF1", colorMid: "#F8F2E2", colorBottom: "#EFE6CF", stroke: "rgba(0,0,0,0.12)" },
    // Real Madrid visitante verde: letras blancas
    madrid_verde: { colorTop: "#FFFFFF", colorMid: "#F6F5EF", colorBottom: "#E9E7DE", stroke: "rgba(0,0,0,0.12)" },
    // Barcelona visita (negra/morada): dorado, letra más pequeña que la local
    barca_visita: { colorTop: "#F6CF7A", colorMid: "#E9B65A", colorBottom: "#D49C3E", stroke: "#B9852F" },
    // Barcelona tercera (aqua): azul marino con borde rojo
    barca_tercera: { colorTop: "#2E3478", colorMid: "#262B66", colorBottom: "#1D2152", stroke: "#E0313B", strokeName: 1.4, strokeNumber: 4 },
  };
  // 📐 Medidas separadas PLAYER / FAN de las tipografías nuevas (como Boca y River).
  // ⚠️ De momento Player y Fan tienen los MISMOS valores (los que ya tenían): retocar cuando lleguen las camisetas.
  const MEDIDAS_NUEVAS = {
    madrid_rosa: {
      boxWidth: isPlayer ? "50%" : "60%",
      offsetY: isPlayer ? "-23%" : "-23%",
      offsetX: isPlayer ? "1%" : "1%",
      nameY: isPlayer ? 120 : 123,
      nameCurve: isPlayer ? 120 : 120,
      nameSize: isPlayer ? 38 : 38,
      numberY: isPlayer ? 235 : 285,
      numberSize: isPlayer ? 180 : 180,
    },
    madrid_verde: {
      boxWidth: isPlayer ? "60%" : "60%",
      offsetY: isPlayer ? "-28%" : "-18%",
      offsetX: isPlayer ? "-1%" : "-5%",
      nameY: isPlayer ? 123 : 123,
      nameCurve: isPlayer ? 120 : 120,
      nameSize: isPlayer ? 38 : 38,
      numberY: isPlayer ? 285 : 285,
      numberSize: isPlayer ? 180 : 180,
    },
    barca_visita: {
      boxWidth: isPlayer ? "65%" : "70%",
      offsetY: isPlayer ? "10%" : "10%",
      offsetX: isPlayer ? "-2%" : "-3%",
      nameY: isPlayer ? 50 : 50,
      nameCurve: isPlayer ? 30 : 30,
      nameSize: isPlayer ? 43 : 43,
      numberY: isPlayer ? 150 : 150,
      numberSize: isPlayer ? 190 : 165,
    },
    barca_tercera: {
      boxWidth: isPlayer ? "60%" : "60%",
      offsetY: isPlayer ? "-5%" : "-5%",
      offsetX: isPlayer ? "-3%" : "-3%",
      nameY: isPlayer ? 50 : 50,
      nameCurve: isPlayer ? 40 : 40,
      nameSize: isPlayer ? 50 : 50,
      numberY: isPlayer ? 173 : 173,
      numberSize: isPlayer ? 210 : 210,
    },
  };
  const variante = { ...(VARIANTES_COLOR[teamFont] || {}), ...(MEDIDAS_NUEVAS[teamFont] || {}) };

  if (teamFont === 'madrid' || teamFont === 'madrid_rosa' || teamFont === 'madrid_verde') {
    return {
      boxWidth: "60%",      
      offsetY: "-15%",       
      offsetX: "-1%",       
      nameY: 123,           
      nameCurve: 120,       
      nameSize: 38,         
      numberY: 285,         
      numberSize: 180,      
      colorTop: "#1A362D",    
      colorMid: "#122A21",    
      colorBottom: "#0A1712", 
      stroke: "rgba(255, 255, 255, 0.15)",
      ...variante
    };
  }
  
  if (teamFont === 'boca') {
    return {
      // 🔥 CONFIGURACIÓN SEPARADA PARA BOCA (PLAYER / FAN) 🔥
      boxWidth: isPlayer ? "56%": "54%",       
      offsetY: isPlayer ? "-25%": "-26%",       
      offsetX: isPlayer ? "-6%": "2%",       
      nameY: 125,           
      nameCurve: 120,       
      nameSize: 38,         
      numberY: 270,         
      numberSize: 190,      
      colorTop: "#FFFFFF",  
      colorMid: "#F3F4F6",  
      colorBottom: "#E5E7EB", 
      stroke: "rgba(0,0,0,0.1)" 
    };
  }

  if (teamFont === 'saprissa' || teamFont === 'saprissa_visita') {
    const visita = teamFont === 'saprissa_visita';
    return {
     
      boxWidth: visita ? "40%" : "40%",
      offsetY: visita ? "-20%" : "-4%",
      offsetX: visita ? "-1%" : "-1%",
      nameY: visita ? 120 : 120,
      nameCurve: visita ? 128 : 126, // visita: nombre recto como la camiseta real
      nameSize: visita ? 70 : 60,
      numberY: 290,
      numberSize: visita ? 210 : 200,
    };
  }

  // 🔵 Boca visita 26/27 (rayada): imágenes de la lámina, nombre recto y separado (PAREDES 5)
  if (teamFont === 'boca_visita') {
    // 🔥 PLAYER : FAN (cada una con su foto, se calibran aparte) 🔥
    return {
      boxWidth: isPlayer ? "45%" : "45%",
      offsetY: isPlayer ? "-30%" : "-30%",
      offsetX: isPlayer ? "-3%" : "-0%",
      nameY: isPlayer ? 112 : 112,
      nameCurve: isPlayer ? 112 : 112, // igual que nameY = recto, como la camiseta real
      nameSize: isPlayer ? 46 : 46,
      nameGap: isPlayer ? 0.3 : 0.3,
      numberY: isPlayer ? 300 : 300,
      numberSize: isPlayer ? 210 : 210,
    };
  }

  if (teamFont === 'river') {
    return {
      // 🔥 CONFIGURACIÓN SEPARADA PARA RIVER (PLAYER / FAN) 🔥
      boxWidth: isPlayer ? "56%": "56%",      
      offsetY: isPlayer ? "-25%": "-22%",       
      offsetX: isPlayer ? "-3%": "-5%",       
      nameY: 120,           
      nameCurve: 128,       
      nameSize: 38,         
      numberY: 280,         
      numberSize: 188,      
      colorTop: "#333333",  
      colorMid: "#111111",  
      colorBottom: "#000000", 
      stroke: "#FFFFFF"     
    };
  }

  // Por defecto (Barcelona)
  return {
    boxWidth: "55%",      
    offsetY: "-0%",       
    offsetX: "-4%",       
    nameY: 160,           
    nameCurve: 30,       
    nameSize: 50,         
    numberY: 190,         
    numberSize: 210,      
    colorTop: "#FFE600",
    colorMid: "#F5C400",
    colorBottom: "#D4A000",
    stroke: "#C79200",
    ...variante
  };
};

/* 🔥 VARIANTES DE ANIMACIÓN PREMIUM DE TERMOSELLADO 🔥 */
// Fase 1: la plancha baja (escala grande + brillo) y "prensa" con un rebote corto.
// Fase 2 (en el JSX): letras del nombre que se imprimen una a una, número estampado,
// destello de calor, vapor y un brillo que barre el vinil al final.
const heatPressVariants = {
  hidden: {
    opacity: 0,
    scale: 1.28,
    y: -22,
    filter: "brightness(2.2) blur(6px)"
  },
  visible: {
    opacity: 0.95,
    scale: [1.28, 0.97, 1.01, 1],
    y: [-22, 2, 0, 0],
    filter: ["brightness(2.2) blur(6px)", "brightness(1.35) blur(0px)", "brightness(1.1) blur(0px)", "brightness(1) blur(0px)"],
    transition: {
      duration: 0.75,
      times: [0, 0.45, 0.72, 1],
      ease: [0.16, 1, 0.3, 1],
      opacity: { duration: 0.25 }
    }
  },
  exit: {
    opacity: 0,
    scale: 0.94,
    y: 8,
    filter: "brightness(0.6) blur(3px)",
    transition: { duration: 0.22, ease: "easeIn" }
  }
};

const heatPressReduced = {
  hidden: { opacity: 0 },
  visible: { opacity: 0.95, transition: { duration: 0.25 } },
  exit: { opacity: 0, transition: { duration: 0.15 } }
};

/* 💨 Vapor de la plancha al prensar el dorsal (posiciones fijas, sin random) */
const STEAM_PUFFS = [
  { x: "18%", size: 26, rise: 46, delay: 0 },
  { x: "40%", size: 34, rise: 60, delay: 0.08 },
  { x: "62%", size: 28, rise: 52, delay: 0.04 },
  { x: "80%", size: 22, rise: 40, delay: 0.12 },
];

/* 🔥 TRANSICIÓN ENTRE FOTOS (direccional: desliza + escala + desenfoque) 🔥 */
const photoVariants = {
  enter: (dir) => ({ x: dir >= 0 ? 70 : -70, opacity: 0, scale: 1.04, filter: "blur(8px)" }),
  center: {
    x: 0,
    opacity: 1,
    scale: 1,
    filter: "blur(0px)",
    transition: { duration: 0.55, ease: [0.16, 1, 0.3, 1] }
  },
  exit: (dir) => ({
    x: dir >= 0 ? -70 : 70,
    opacity: 0,
    scale: 0.96,
    filter: "blur(8px)",
    transition: { duration: 0.32, ease: [0.4, 0, 1, 1] }
  })
};

const photoReduced = {
  enter: { opacity: 0 },
  center: { opacity: 1, transition: { duration: 0.25 } },
  exit: { opacity: 0, transition: { duration: 0.2 } }
};

function transformCloudinary(url, maxW) {
  try {
    const u = new URL(url);
    if (!u.hostname.includes("res.cloudinary.com")) return url;
    const parts = u.pathname.split("/upload/");
    if (parts.length < 2) return url;
    // 💸 Sin dpr_auto: generaba versiones de hasta 3x el ancho en celulares (mucho ancho de banda)
    const transforms = `f_auto,q_auto:eco,c_limit,w_${maxW}`;
    u.pathname = `${parts[0]}/upload/${transforms}/${parts[1]}`;
    return u.toString();
  } catch {
    return url;
  }
}

export default function ProductScreen({
  product,
  onClose,
  onUpdate,
  canEdit,
  canDelete,
  user,
  storeView = 'todos',
}) {
  const [viewProduct, setViewProduct] = useState(product);
  const [isEditing, setIsEditing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [idx, setIdx] = useState(0);
  const [photoDir, setPhotoDir] = useState(1); // 👈 1 = siguiente, -1 = anterior (para la transición)
  const reduceMotion = useReducedMotion();
  
  const [selectedSize, setSelectedSize] = useState("");
  const [openMedidas, setOpenMedidas] = useState(false);

  // 🔥 ESTADOS PARA LA PERSONALIZACIÓN DE DORSAL 🔥
  const [selectedDorsalIndex, setSelectedDorsalIndex] = useState("");
  const [dorsalAnimKey, setDorsalAnimKey] = useState(0);
  const [ctaShake, setCtaShake] = useState(0);
  const { agregar: agregarAlCarrito, abrir: abrirCarrito, otrasApartadas } = useCart(); // 🛒
  const [agregando, setAgregando] = useState(false); // apartando en el servidor

  const displayName = user?.username || user?.email || "ChemaSportER";

  const galleryFromProduct = useMemo(() => {
    if (Array.isArray(viewProduct?.images) && viewProduct.images.length > 0) {
      return viewProduct.images.map((i) => (typeof i === "string" ? i : i?.url)).filter(Boolean);
    }
    return [viewProduct?.imageSrc, viewProduct?.imageSrc2].filter(Boolean);
  }, [viewProduct]);

  // 🔥 FILTRAR SOLO DORSALES CON CANTIDAD DISPONIBLE (> 0) 🔥
  const availableDorsals = useMemo(() => {
    if (!viewProduct?.isNumerable || !Array.isArray(viewProduct?.dorsalOptions)) return [];
    return viewProduct.dorsalOptions.filter((opt) => {
      const hasInfo = (opt.name && opt.name.trim() !== "") || (opt.number && opt.number.trim() !== "");
      const qty = parseInt(opt.quantity, 10);
      return hasInfo && !isNaN(qty) && qty > 0;
    });
  }, [viewProduct]);

  const selectedDorsal = useMemo(() => {
    if (selectedDorsalIndex === "" || selectedDorsalIndex === null) return null;
    return availableDorsals[Number(selectedDorsalIndex)] || null;
  }, [selectedDorsalIndex, availableDorsals]);

  // 👇 Llega un producto nuevo de afuera (otra venta por socket, recarga del catálogo):
  // se actualiza lo que se ve, pero nunca se cierra ni se reinicia el editor abierto
  // (el editor arranca con su propia foto del stock y guarda solo la diferencia).
  const productId = product?._id || product?.id;
  useEffect(() => {
    if (!isEditing) setViewProduct(product);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product]);

  useEffect(() => {
    setIdx(0);
    setSelectedSize("");
    setSelectedDorsalIndex("");
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [productId]);

  useEffect(() => {
    const currentId = product?._id || product?.id;
    if (!currentId || isEditing) return;

    const hasAdminRole = user?.isSuperUser || user?.isAdmin || (Array.isArray(user?.roles) && user.roles.length > 0);
    if (!hasAdminRole) return;

    const socket = io(API_BASE, {
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 3,
      auth: { token: getToken() }, // necesario para recibir quién hizo el cambio (_lastEditMeta)
    });

    socket.on('productoActualizado', (productoFresco) => {
      const frescoId = productoFresco?._id || productoFresco?.id;
      if (frescoId === currentId && !isEditing) {
        setViewProduct(productoFresco);
        const meta = productoFresco._lastEditMeta || {};
        const txtTienda = meta.store ? ` en ${meta.store}` : "";
        const txtCliente = meta.customer && meta.customer !== "No especificado" ? ` (Cliente: ${meta.customer})` : "";
        toast.info(
          `¡${meta.user || "Alguien"} ${meta.action || "actualizó"}${txtTienda}!${txtCliente} Pantalla actualizada.`,
          { position: "top-center", autoClose: 4000 }
        );
      }
    });

    return () => { socket.disconnect(); };
    
  }, [product?._id, product?.id, isEditing, user?.email]); 

  useEffect(() => {
    // 🔓 Al cerrar la pestaña se suelta el candado. (sendBeacon no manda la sesión: el servidor lo rechazaba y la camiseta
    // quedaba bloqueada 10 min para los demás.) `pagehide` es el que sí avisa en iPhone.
    const handleUnload = () => {
      if (!isEditing) return;
      fetch(`${API_BASE}/api/products/${encodeURIComponent(product?._id || product?.id)}/unlock`, { method: "POST", keepalive: true, headers: { "x-user": displayName } }).catch(() => {});
    };
    window.addEventListener("pagehide", handleUnload);
    return () => {
      window.removeEventListener("pagehide", handleUnload);
      if (isEditing) unlockProduct(); 
    };
  }, [isEditing]);

  // 🔒 Mientras el editor está abierto se renueva el candado cada 3 min (vence a los 10).
  // Antes, si alguien tardaba más de 10 min editando, otro usuario podía tomar el candado y al guardar daba 409.
  useEffect(() => {
    if (!isEditing) return;
    const id = product?._id || product?.id;
    if (!id) return;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`${API_BASE}/api/products/${encodeURIComponent(id)}/lock`, {
          method: "POST", headers: { "Content-Type": "application/json", "x-user": displayName },
        });
        if (res.status === 409) {
          const data = await res.json().catch(() => ({}));
          toast.warn(`Ojo: ${data.lockedBy || "otro usuario"} está editando esta camiseta.`);
        }
      } catch { /* sin conexión: se reintenta en el próximo ciclo */ }
    }, 3 * 60 * 1000);
    return () => clearInterval(timer);
  }, [isEditing, product?._id, product?.id, displayName]);

  const unlockProduct = async () => {
    const id = product?._id || product?.id;
    if (!id) return;
    try {
      await fetch(`${API_BASE}/api/products/${encodeURIComponent(id)}/unlock`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-user": displayName },
      });
    } catch (error) { console.error("Error", error); }
  };

  const handleEditClick = async () => {
    const id = product?._id || product?.id;
    if (!id) return;
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/products/${encodeURIComponent(id)}/lock`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-user": displayName },
      });
      const data = await res.json();
      if (!res.ok) {
        setIsEditing(false);
        toast.error(`Producto bloqueado por ${data.lockedBy || 'otro usuario'}.`);
        setLoading(false);
        return;
      }
      if (data.product) setViewProduct(data.product); // 👈 antes de abrir: el editor arranca con este stock (el del servidor)
      setIsEditing(true);
    } catch (err) {
      // 👈 fetch solo falla así cuando el celular no llega al servidor (internet, VPN, bloqueador, Private Relay)
      console.error("Error al verificar bloqueo:", err);
      toast.error("No se pudo conectar con el servidor. Revisá el internet (probá con datos o con otra red).", { toastId: "lock-sin-conexion" });
    }
    setLoading(false);
  };

  const handleCancelEditClick = () => {
    setViewProduct(product); // 👈 lo más nuevo que llegó mientras se editaba
    setIsEditing(false);
    unlockProduct();
  };

  const handleSaveSuccess = (updatedProduct) => {
    setViewProduct(updatedProduct);
    setIsEditing(false);
    if (onUpdate) onUpdate(updatedProduct);
  };

  const handleDeleteSuccess = (id) => {
    if (onUpdate) onUpdate(null, id);
    onClose();
  };

  const handleDorsalSelectChange = (e) => {
    const val = String(e.target.value);
    setSelectedDorsalIndex(val);
    setDorsalAnimKey((prev) => prev + 1);

    if (val !== "" && galleryFromProduct.length > 1) {
      setPhotoDir(1);
      setIdx(1);
    }
  };

  const isNino = viewProduct?.type === "Niño";
  const isBalon = viewProduct?.type === "Balón" || viewProduct?.type === "Balones";
  const isLlavero = viewProduct?.type === "Llaveros" || viewProduct?.type === "LEGO"; // por unidad
  const tallasVisibles = isLlavero ? ["U"] : (isBalon ? TALLAS_BALON : isNino ? TALLAS_NINO : TALLAS_ADULTO);
  
  const isCorteAjustado = useMemo(() => {
    const tipo = (viewProduct?.type || "").toLowerCase();
    const nombre = (viewProduct?.name || "").toLowerCase();
    return (
      tipo === "player" ||
      tipo === "mujer" ||
      nombre.includes("player") ||
      nombre.includes("mujer") ||
      nombre.includes("dama") ||
      nombre.includes("femenin")
    );
  }, [viewProduct?.type, viewProduct?.name]);

  const displayUrl = galleryFromProduct[idx] ? transformCloudinary(galleryFromProduct[idx], MODAL_IMG_MAX_W) : "";
  const hasDiscount = viewProduct?.discountPrice !== undefined && viewProduct?.discountPrice !== null && Number(viewProduct?.discountPrice) > 0;
  const hasMany = galleryFromProduct.length > 1;

  const getTotalBySize = (size) => {
    const t = parseInt(viewProduct?.tienda?.[size] ?? 0, 10) || 0; 
    const a = parseInt(viewProduct?.stock?.[size] ?? 0, 10) || 0; 
    const b = parseInt(viewProduct?.bodega?.[size] ?? 0, 10) || 0; 
    
    if (storeView === 'tienda') return t;
    if (storeView === 'bodega1') return a;
    if (storeView === 'bodega2') return b;
    return t + a + b; 
  };
  // ⏳ Para el cliente: lo que otro cliente tiene apartado en su carrito (10 min) no se ofrece.
  // 👥 El personal (cualquier usuario logueado) ve el stock real: si lo venden, al cliente se le quita del carrito.
  const esPersonal = Boolean(canEdit || user?.token);
  const apartadasDeOtros = (size) => (esPersonal ? 0 : otrasApartadas(viewProduct?._id || viewProduct?.id || "", size));
  const getDisponibleBySize = (size) => Math.max(0, getTotalBySize(size) - apartadasDeOtros(size));

  const finalPrice = hasDiscount ? viewProduct?.discountPrice : viewProduct?.price;
  const formattedPrice = `₡${Number(finalPrice || 0).toLocaleString("de-DE")}`;
  
  const currentProductId = viewProduct?._id || viewProduct?.id || product?._id || product?.id || "";
  const productLink = currentProductId ? `https://chemasporter.com/producto/${currentProductId}` : "https://chemasporter.com";

  const dorsalTextForWhatsapp = selectedDorsal
    ? `\n*Dorsal:* ${selectedDorsal.name ? selectedDorsal.name.toUpperCase() : ""} #${selectedDorsal.number || ""}`
    : `\n*Dorsal:* Sin dorsal (Lisa)`;

  const whatsappMsg = `¡Hola! Me interesa realizar este pedido:\n\n*Artículo:* ${viewProduct?.name || 'Producto'}\n\n*Talla/Unidad:* ${selectedSize || ''}${viewProduct?.isNumerable ? dorsalTextForWhatsapp : ''}\n\n*Precio:* ${formattedPrice}\n\n*Enlace del producto:* ${productLink}`;

  const whatsappUrl = `https://wa.me/50660369857?text=${encodeURIComponent(whatsappMsg)}`;

  const numStr = String(selectedDorsal?.number || "").trim();
  const rawNameStr = String(selectedDorsal?.name || "").trim().toUpperCase();

  // 🔥 PASAMOS EL TIPO DE PRODUCTO (Player / Fan) PARA QUE SE CALIBRE AUTOMÁTICAMENTE 🔥
  const getActiveFontFamily = (fontType) => {
    if (fontType === 'madrid' || fontType === 'madrid_rosa' || fontType === 'madrid_verde') return "'FontMadrid', sans-serif";
    if (fontType === 'barca_visita') return "'FontBarcaVisita', sans-serif";
    if (fontType === 'barca_tercera') return "'FontBarcaTercera', sans-serif";
    if (fontType === 'boca') return "'FontBoca', sans-serif";
    if (fontType === 'river') return "'FontRiver', sans-serif";
    return "'FontBarca', sans-serif";
  };
  
  const activeFontFamily = getActiveFontFamily(viewProduct?.teamFont);
  const currentLayout = getDorsalLayout(viewProduct?.teamFont, viewProduct?.type);

  const fontClassMap = {
    madrid: 'font-madrid',
    madrid_rosa: 'font-madrid',
    madrid_verde: 'font-madrid',
    barca_visita: 'font-barca-visita',
    barca_tercera: 'font-barca-tercera',
    boca: 'font-boca',
    river: 'font-river',
    barca: 'font-barca'
  };
  const activeFontClass = fontClassMap[viewProduct?.teamFont] || 'font-barca';

  const controlPointY = 2 * currentLayout.nameCurve - currentLayout.nameY;

  // Estilos de texto del dorsal (compartidos por la capa de color y la de brillo)
  const nameTextStyle = {
    fontFamily: activeFontFamily,
    fontSize: `${rawNameStr.length > 9 ? currentLayout.nameSize - 5 : currentLayout.nameSize}px`,
    textTransform: "uppercase",
    overflow: "visible",
  };
  const numberTextStyle = {
    fontFamily: activeFontFamily,
    fontSize: `${currentLayout.numberSize}px`,
    letterSpacing: numStr.length > 1 ? "-5px" : "0px",
    overflow: "visible",
  };

  const savings = hasDiscount && Number(viewProduct?.price) > Number(viewProduct?.discountPrice)
    ? Number(viewProduct.price) - Number(viewProduct.discountPrice)
    : 0;
  const discountPct = savings > 0 ? Math.round((savings / Number(viewProduct.price)) * 100) : 0;

  const goPrev = () => { setPhotoDir(-1); setIdx((i) => (i - 1 + galleryFromProduct.length) % galleryFromProduct.length); };
  const goNext = () => { setPhotoDir(1); setIdx((i) => (i + 1) % galleryFromProduct.length); };
  const goTo = (i) => { if (i === idx) return; setPhotoDir(i > idx ? 1 : -1); setIdx(i); };

  const storeLabel = storeView === 'tienda' ? 'Tienda' : storeView === 'bodega1' ? 'Bodega 1' : storeView === 'bodega2' ? 'Bodega 2' : '';

  const confirmDelete = () => {
    toastHOT(
      (t) => (
        <div className="text-center p-2 bg-white rounded-xl">
          <p className="font-black text-black mb-4 text-base">¿Eliminar este producto?</p>
          <div className="flex gap-3 justify-center">
            <button
              onClick={async () => {
                toastHOT.dismiss(t.id);
                setLoading(true);
                try {
                  const res = await fetch(`${API_BASE}/api/products/${encodeURIComponent(product._id || product.id)}`, {
                    method: "DELETE",
                    headers: { "Content-Type": "application/json", "x-user": displayName }
                  });
                  if (!res.ok) throw new Error("Error en servidor al eliminar");

                  toastHOT.success("Producto eliminado correctamente.", {
                    style: { borderRadius: '12px', background: '#000', color: '#fff', border: '1px solid #333' }
                  });
                  onUpdate?.(null, product._id || product.id);
                  onClose?.();
                } catch (err) {
                  toastHOT.error("Error al intentar eliminar.");
                  console.error(err);
                  setLoading(false);
                }
              }}
              className="bg-red-600 text-white px-5 py-2.5 rounded-xl font-bold tracking-wider text-xs hover:bg-red-700 cursor-pointer border border-red-500 shadow-sm"
            >
              ELIMINAR
            </button>
            <button onClick={() => toastHOT.dismiss(t.id)} className="bg-gray-100 text-black px-5 py-2.5 rounded-xl font-bold tracking-wider text-xs hover:bg-gray-200 cursor-pointer border border-gray-200">CANCELAR</button>
          </div>
        </div>
      ), { duration: 6000, style: { background: '#fff', border: '1px solid #e5e7eb', boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1)', padding: '16px' } }
    );
  };

  return (
    <motion.div
      className="ps-root"
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
    >
      <style>{`
        @font-face {
          font-family: 'FontBarca';
          src: url('/fonts/Barcelona%20Tipografia%20.ttf?v=20261125') format('truetype'),
               url('/fonts/Barcelona Tipografia .ttf?v=20261125') format('truetype'),
               url('/fonts/Barcelona%20Tipografia.ttf?v=20261125') format('truetype');
          font-weight: normal;
          font-style: normal;
          font-display: block;
        }

        @font-face {
          font-family: 'FontBarcaVisita';
          src: url('/fonts/Barcelona%20Tipografia%20Visita.ttf?v=20261125') format('truetype');
          font-weight: normal;
          font-style: normal;
          font-display: block;
        }

        @font-face {
          font-family: 'FontBarcaTercera';
          src: url('/fonts/Barcelona%20Tipografia%20Tercera.ttf?v=20261125') format('truetype');
          font-weight: normal;
          font-style: normal;
          font-display: block;
        }

        @font-face {
          font-family: 'FontMadrid';
          src: url('/fonts/Real%20Madrid%20Tipografia.ttf?v=20261125') format('truetype'),
               url('/fonts/Real Madrid Tipografia.ttf?v=20261125') format('truetype');
          font-weight: normal;
          font-style: normal;
          font-display: block;
        }

        @font-face {
          font-family: 'FontBoca';
          src: url('/fonts/Boca%20Tipografia.ttf?v=20261125') format('truetype'),
               url('/fonts/Boca Tipografia.ttf?v=20261125') format('truetype');
          font-weight: normal;
          font-style: normal;
          font-display: block;
        }

        @font-face {
          font-family: 'FontRiver';
          src: url('/fonts/River%20Tipografia.ttf?v=20261125') format('truetype'),
               url('/fonts/River Tipografia.ttf?v=20261125') format('truetype');
          font-weight: normal;
          font-style: normal;
          font-display: block;
        }

        .font-barca { font-family: 'FontBarca', sans-serif !important; }
        .font-madrid { font-family: 'FontMadrid', sans-serif !important; }
        .font-barca-visita { font-family: 'FontBarcaVisita', sans-serif !important; }
        .font-barca-tercera { font-family: 'FontBarcaTercera', sans-serif !important; }
        .font-boca { font-family: 'FontBoca', sans-serif !important; }
        .font-river { font-family: 'FontRiver', sans-serif !important; }
      `}</style>

      <div aria-hidden="true" className="opacity-0 pointer-events-none fixed -top-96 -left-96 select-none">
        <span style={{ fontFamily: "'FontBarca'" }}>ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789</span>
        <span style={{ fontFamily: "'FontMadrid'" }}>ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789</span>
        <span style={{ fontFamily: "'FontBarcaVisita'" }}>ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789</span>
        <span style={{ fontFamily: "'FontBarcaTercera'" }}>ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789</span>
        <span style={{ fontFamily: "'FontBoca'" }}>ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789</span>
        <span style={{ fontFamily: "'FontRiver'" }}>ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789</span>
      </div>

      <div className="ps-container">
        <button
          type="button"
          onClick={() => { if (isEditing) unlockProduct(); onClose(); }}
          className="ps-back"
        >
          <FaChevronLeft /> Volver al catálogo
        </button>

        {isEditing ? (
          <ProductAdminEditor
            product={product}
            viewProduct={viewProduct}
            API_BASE={API_BASE}
            displayName={displayName}
            onCancel={handleCancelEditClick}
            onSaveSuccess={handleSaveSuccess}
            onDeleteSuccess={handleDeleteSuccess}
            canDelete={canDelete}
            user={user}
          />
        ) : (
          <div className="ps-grid">
            {/* ================= GALERÍA ================= */}
            <div className="ps-gallery">
              <div className="ps-stage">
                {displayUrl ? (
                  <motion.div
                    className="ps-swipe"
                    drag={hasMany ? "x" : false}
                    dragConstraints={{ left: 0, right: 0 }}
                    dragElastic={0.25}
                    dragSnapToOrigin
                    onDragEnd={(_, info) => {
                      if (info.offset.x < -60) goNext();
                      else if (info.offset.x > 60) goPrev();
                    }}
                  >
                    {/* ⚠️ No cambiar este contenedor ni el tamaño de la imagen: el dorsal está calibrado sobre él */}
                    <div className="relative inline-flex items-center justify-center w-full">
                      {/* popLayout: la foto que sale queda absoluta y la nueva mantiene el tamaño del contenedor */}
                      <AnimatePresence initial={false} custom={photoDir} mode="popLayout">
                        <motion.img
                          key={displayUrl}
                          src={displayUrl}
                          alt={viewProduct?.name || "Producto"}
                          className="w-full object-contain rounded-2xl select-none ps-img"
                          loading="lazy"
                          draggable={false}
                          custom={photoDir}
                          variants={reduceMotion ? photoReduced : photoVariants}
                          initial="enter"
                          animate="center"
                          exit="exit"
                        />
                      </AnimatePresence>

                      <AnimatePresence mode="wait">
                        {selectedDorsal && idx === 1 && (
                          <motion.div
                            key={dorsalAnimKey}
                            variants={reduceMotion ? heatPressReduced : heatPressVariants}
                            initial="hidden"
                            animate="visible"
                            exit="exit"
                            className="absolute inset-0 pointer-events-none flex items-center justify-center select-none overflow-visible"
                          >
                            <div
                              className="relative overflow-visible"
                              style={{
                                width: currentLayout.boxWidth,
                                transform: `translate(${currentLayout.offsetX}, ${currentLayout.offsetY})`,
                              }}
                            >
                              {/* 🔥 Destello de calor + vapor de la plancha 🔥 */}
                              {!reduceMotion && (
                                <>
                                  <motion.div
                                    className="ps-heat-glow"
                                    initial={{ opacity: 0, scale: 0.5 }}
                                    animate={{ opacity: [0, 0.8, 0], scale: [0.5, 1.12, 1.35] }}
                                    transition={{ duration: 1, times: [0, 0.3, 1], ease: "easeOut" }}
                                  />
                                  {STEAM_PUFFS.map((p, i) => (
                                    <motion.span
                                      key={`steam-${i}`}
                                      className="ps-steam"
                                      style={{ left: p.x, width: p.size, height: p.size }}
                                      initial={{ opacity: 0, y: 0, scale: 0.6 }}
                                      animate={{ opacity: [0, 0.6, 0], y: -p.rise, scale: 1.5 }}
                                      transition={{ duration: 1.3, delay: 0.3 + p.delay, ease: "easeOut" }}
                                    />
                                  ))}
                                </>
                              )}

                              <svg
                                viewBox="0 0 300 340"
                                className="relative w-full h-auto overflow-visible"
                                style={{
                                  overflow: "visible",
                                  filter: "drop-shadow(0px 1.5px 1.5px rgba(0,0,0,0.42))",
                                  WebkitFilter: "drop-shadow(0px 1.5px 1.5px rgba(0,0,0,0.42))",
                                }}
                              >
                                <defs>
                                  <path
                                    id="dorsalArcPath"
                                    d={`M -120,${currentLayout.nameY} Q 150,${controlPointY} 420,${currentLayout.nameY}`}
                                    fill="transparent"
                                  />

                                  <linearGradient id="dorsalColorGrad" x1="0%" y1="0%" x2="15%" y2="100%">
                                    <stop offset="0%" stopColor={currentLayout.colorTop} />
                                    <stop offset="55%" stopColor={currentLayout.colorMid} />
                                    <stop offset="100%" stopColor={currentLayout.colorBottom} />
                                  </linearGradient>

                                  {/* ✨ Brillo que barre el vinil al terminar de prensar (SMIL: arranca al montar este svg) */}
                                  <linearGradient id="dorsalShineGrad" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="300" y2="90">
                                    <stop offset="0.38" stopColor="#fff" stopOpacity="0" />
                                    <stop offset="0.5" stopColor="#fff" stopOpacity="0.9" />
                                    <stop offset="0.62" stopColor="#fff" stopOpacity="0" />
                                    {!reduceMotion && (
                                      <animateTransform
                                        attributeName="gradientTransform"
                                        type="translate"
                                        from="-340 0"
                                        to="340 0"
                                        dur="0.9s"
                                        begin="0.75s"
                                        fill="freeze"
                                      />
                                    )}
                                  </linearGradient>
                                </defs>

                                {esDorsalImagen(viewProduct?.teamFont) ? (
                                  <DorsalImagenes
                                    teamFont={viewProduct.teamFont}
                                    layout={currentLayout}
                                    nombre={rawNameStr}
                                    numero={numStr}
                                    reduceMotion={reduceMotion}
                                  />
                                ) : (<>
                                {rawNameStr && (
                                  <text
                                    fill="url(#dorsalColorGrad)"
                                    stroke={currentLayout.stroke}
                                    strokeWidth={currentLayout.strokeName || 0.5}
                                    paintOrder={currentLayout.strokeName ? "stroke" : undefined}
                                    className={activeFontClass}
                                    style={nameTextStyle}
                                  >
                                    <textPath href="#dorsalArcPath" startOffset="50%" textAnchor="middle">
                                      {"\u00A0\u00A0"}
                                      {[...rawNameStr].map((ch, i) => (
                                        <motion.tspan
                                          key={`${ch}-${i}`}
                                          initial={{ opacity: 0 }}
                                          animate={{ opacity: 1 }}
                                          transition={{ delay: reduceMotion ? 0 : 0.2 + i * 0.045, duration: 0.18 }}
                                        >
                                          {ch === " " ? "\u00A0" : ch}
                                        </motion.tspan>
                                      ))}
                                      {"\u00A0\u00A0"}
                                    </textPath>
                                  </text>
                                )}

                                {numStr && (
                                  <motion.text
                                    x="150"
                                    y={currentLayout.numberY}
                                    textAnchor="middle"
                                    fill="url(#dorsalColorGrad)"
                                    stroke={currentLayout.stroke}
                                    strokeWidth={currentLayout.strokeNumber || 0.8}
                                    paintOrder={currentLayout.strokeNumber ? "stroke" : undefined}
                                    className={activeFontClass}
                                    style={{ ...numberTextStyle, transformBox: "fill-box", transformOrigin: "50% 50%" }}
                                    initial={reduceMotion ? false : { opacity: 0, scale: 1.7 }}
                                    animate={{ opacity: 1, scale: 1 }}
                                    transition={{ type: "spring", stiffness: 420, damping: 20, delay: 0.12 }}
                                  >
                                    {`\u00A0${numStr}\u00A0`}
                                  </motion.text>
                                )}

                                {/* Capa de brillo encima (mismo texto, sin trazo) */}
                                {!reduceMotion && (
                                  <g fill="url(#dorsalShineGrad)" style={{ mixBlendMode: "screen" }}>
                                    {rawNameStr && (
                                      <text className={activeFontClass} style={nameTextStyle}>
                                        <textPath href="#dorsalArcPath" startOffset="50%" textAnchor="middle">
                                          {`\u00A0\u00A0${rawNameStr}\u00A0\u00A0`}
                                        </textPath>
                                      </text>
                                    )}
                                    {numStr && (
                                      <text x="150" y={currentLayout.numberY} textAnchor="middle" className={activeFontClass} style={numberTextStyle}>
                                        {`\u00A0${numStr}\u00A0`}
                                      </text>
                                    )}
                                  </g>
                                )}
                                </>)}
                              </svg>
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  </motion.div>
                ) : (
                  <div className="ps-noimg">Sin imagen</div>
                )}

                {hasMany && (
                  <>
                    <button type="button" onClick={goPrev} className="ps-nav ps-nav--prev" aria-label="Imagen anterior"><FaChevronLeft /></button>
                    <button type="button" onClick={goNext} className="ps-nav ps-nav--next" aria-label="Imagen siguiente"><FaChevronRight /></button>
                    <div className="ps-counter">{idx + 1} / {galleryFromProduct.length}</div>
                  </>
                )}
              </div>

              {hasMany && (
                <div className="ps-thumbs">
                  {galleryFromProduct.map((url, i) => (
                    <button
                      key={`${url}-${i}`}
                      type="button"
                      className={`ps-thumb ${i === idx ? "is-active" : ""}`}
                      onClick={() => goTo(i)}
                      aria-label={`Ver imagen ${i + 1}`}
                    >
                      <img src={transformCloudinary(url, 160)} alt="" loading="lazy" draggable={false} />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* ================= INFORMACIÓN ================= */}
            <div className="ps-info">
              <div className="ps-tags">
                {viewProduct?.type && <span className="ps-tag">{viewProduct.type}</span>}
                {discountPct > 0 && <span className="ps-tag ps-tag--sale">-{discountPct}%</span>}
                {viewProduct?.isTemporada2627 && <span className="ps-tag ps-tag--gold">Temporada 26/27</span>}
                {viewProduct?.isPopular && <span className="ps-tag ps-tag--light">Popular</span>}
              </div>

              <h1 className="ps-title">{viewProduct?.name}</h1>

              <div className="ps-price">
                <span className="ps-price-now">{formattedPrice}</span>
                {hasDiscount && (
                  <span className="ps-price-old">₡{Number(viewProduct.price).toLocaleString("de-DE")}</span>
                )}
                {savings > 0 && (
                  <span className="ps-price-save">Ahorrás ₡{savings.toLocaleString("de-DE")}</span>
                )}
              </div>

              {isCorteAjustado && (
                <div className="ps-fit">
                  <FaInfoCircle className="ps-fit-icon" />
                  <p>
                    <strong>Corte ajustado (slim fit).</strong> Esta prenda viene reducida: te recomendamos pedir al menos una talla más de la que usás habitualmente.
                  </p>
                </div>
              )}

              {/* Dorsal */}
              {availableDorsals.length > 0 && (
                <div className="ps-block">
                  <div className="ps-block-head">
                    <span className="ps-label"><FaTshirt /> Dorsal <em>(opcional)</em></span>
                  </div>
                  <div className="ps-dorsals">
                    <button
                      type="button"
                      className={`ps-chip ${selectedDorsalIndex === "" ? "is-active" : ""}`}
                      onClick={() => handleDorsalSelectChange({ target: { value: "" } })}
                    >
                      Lisa
                    </button>
                    {availableDorsals.map((opt, i) => (
                      <button
                        key={`dorsal-opt-${i}`}
                        type="button"
                        className={`ps-chip ${String(selectedDorsalIndex) === String(i) ? "is-active" : ""}`}
                        onClick={() => handleDorsalSelectChange({ target: { value: i } })}
                      >
                        {opt.name ? opt.name.toUpperCase() : "JUGADOR"} <b>#{opt.number}</b>
                        {canEdit && <small>{opt.quantity} disp.</small>}
                      </button>
                    ))}
                  </div>
                  {selectedDorsal && galleryFromProduct.length > 1 && (
                    <p className="ps-hint">Así se verá en la espalda 👆</p>
                  )}
                </div>
              )}

              {/* Tallas */}
              <div className="ps-block">
                <div className="ps-block-head">
                  <span className="ps-label">
                    {isLlavero ? 'Unidad' : 'Talla'}
                    {storeLabel && <em>({storeLabel})</em>}
                    {selectedSize && <b className="ps-selected">· {selectedSize}</b>}
                  </span>
                  {!isLlavero && !isBalon && (
                    <button type="button" onClick={() => setOpenMedidas(true)} className="ps-link">
                      <FaRulerCombined /> Guía de tallas
                    </button>
                  )}
                </div>

                <div className="ps-sizes">
                  {tallasVisibles.map((size) => {
                    const total = getTotalBySize(size);
                    const isAgotado = getDisponibleBySize(size) === 0;
                    const isApartada = isAgotado && total > 0; // hay, pero la tiene otro cliente en el carrito
                    const isSelected = selectedSize === size;
                    return (
                      <motion.button
                        key={size}
                        type="button"
                        disabled={isAgotado}
                        onClick={() => setSelectedSize(size)}
                        whileTap={isAgotado ? undefined : { scale: 0.94 }}
                        className={`ps-size ${isAgotado ? "is-out" : ""} ${isSelected ? "is-active" : ""}`}
                        aria-pressed={isSelected}
                        title={isApartada ? "Apartada por otro cliente: si no la compra, se libera en unos minutos" : isAgotado ? "Agotado" : undefined}
                      >
                        <span>{size === "U" ? "Única" : size}</span>
                        {isApartada && !canEdit && <small>Apartada</small>}
                        {canEdit && <small>{isAgotado ? 'Agotado' : `${total} disp.`}</small>}
                      </motion.button>
                    );
                  })}
                </div>
              </div>

              {/* 🛒 Agregar al carrito (misma validación de talla que WhatsApp) */}
              <motion.button
                key={`cart-${ctaShake}`}
                type="button"
                disabled={agregando}
                onClick={async () => {
                  if (!selectedSize) {
                    setCtaShake((n) => n + 1);
                    toastHOT.error(isLlavero ? "Debes seleccionar la unidad." : "Debes seleccionar una talla.", {
                      style: { borderRadius: '12px', background: '#000', color: '#fff' }
                    });
                    return;
                  }
                  if (agregando) return;
                  if (!esPersonal && getDisponibleBySize(selectedSize) <= 0) {
                    toastHOT.error("Se agotó esta talla.", { style: { borderRadius: '12px', background: '#000', color: '#fff' } });
                    return;
                  }
                  setAgregando(true);
                  // 🛒 Solo se agrega al carrito: se aparta (y se revisa el stock de todo) al entrar al checkout
                  const ok = await agregarAlCarrito({
                    productId: currentProductId,
                    name: viewProduct?.name || "Producto",
                    type: viewProduct?.type || "",
                    image: galleryFromProduct[0] || viewProduct?.imageSrc || "",
                    talla: selectedSize,
                    dorsal: viewProduct?.isNumerable && selectedDorsal
                      ? { name: selectedDorsal.name || "", number: selectedDorsal.number || "" }
                      : null,
                    precio: Number(finalPrice) || 0,
                    precioAntes: hasDiscount ? Number(viewProduct?.price) || 0 : 0,
                  });
                  setAgregando(false);
                  if (ok) abrirCarrito();
                }}
                className={`ps-cart ${selectedSize ? "is-ready" : ""}`}
                animate={ctaShake ? { x: [0, -10, 10, -6, 6, 0] } : undefined}
                transition={{ duration: 0.4 }}
              >
                <ShoppingCart strokeWidth={2.4} />
                <span>{agregando ? "Agregando…" : "Agregar al carrito"}</span>
              </motion.button>

              {/* Comprar */}
              <motion.a
                key={ctaShake}
                href={selectedSize ? whatsappUrl : '#'}
                onClick={(e) => {
                  if (!selectedSize) {
                    e.preventDefault();
                    setCtaShake((n) => n + 1);
                    toastHOT.error(isLlavero ? "Debes seleccionar la unidad antes de comprar." : "Debes seleccionar una talla antes de comprar.", {
                      style: { borderRadius: '12px', background: '#000', color: '#fff' }
                    });
                  }
                }}
                target={selectedSize ? "_blank" : "_self"}
                rel="noopener noreferrer"
                className={`ps-buy ${selectedSize ? "is-ready" : ""}`}
                animate={ctaShake ? { x: [0, -10, 10, -6, 6, 0] } : undefined}
                transition={{ duration: 0.4 }}
              >
                <FaWhatsapp />
                <span>{selectedSize ? `Comprar talla ${selectedSize === "U" ? "única" : selectedSize}` : "Comprar por WhatsApp"}</span>
              </motion.a>

              <ul className="ps-trust">
                <li><FaTruck /> Envíos a todo el país</li>
                <li><FaCreditCard /> SINPE, transferencia, efectivo o tarjeta</li>
                <li><FaComments /> Te atendemos por WhatsApp</li>
              </ul>

              {/* Admin */}
              {(canEdit || canDelete) && (
                <div className="ps-admin">
                  {canEdit && (
                    <button type="button" onClick={handleEditClick} disabled={loading} className="ps-admin-btn">
                      <FaEdit /> {loading ? "Procesando..." : "Modificar producto"}
                    </button>
                  )}
                  {canDelete && (
                    <button type="button" className="ps-admin-btn ps-admin-btn--danger" disabled={loading} onClick={confirmDelete}>
                      <FaTrashAlt /> Eliminar
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <Medidas
        open={openMedidas}
        onClose={() => setOpenMedidas(false)}
        currentType={viewProduct?.type || "Todos"}
      />
    </motion.div>
  );
}
