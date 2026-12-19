// src/components/EmpaquePage.jsx
// 📦 /empaque — Pedidos por alistar. Cada tarjeta = un cliente con sus camisetas (salen de ventas reales del historial),
// check "ya la alisté" por camiseta, guía (Mensajero o Correos) y estado. Se actualiza en vivo (socket empaqueActualizado).
// Si agregan una camiseta a un empaque que ya se estaba alistando, entra como NUEVA y la tarjeta vuelve a "Alistando";
// si anulan la venta, queda tachada con QUITAR. Si la guía se hizo con otra cantidad de camisetas, avisa para revisar el monto.
// 🗓️ Selector de día: cada día va del cierre del día anterior al cierre de ese día (lo de antes del cierre anterior ya no sale).
// 🧑‍🔧 Cada empaque nuevo se reparte solo por turnos (uno para Ulises, uno para Johan: EMPAQUE_EMPACADORES); todos ven todo
//    y arriba se filtra Todos / Ulises / Johan. En la tarjeta se puede pasar al otro.
// 📋 Las tarjetas van en orden de número, del más nuevo al más viejo (no saltan cuando algo cambia).
// 🏬 Burbujas Bodega 1 / Bodega 2 / Tienda: lo que hay que traer de cada lugar (sin alistar) en la tanda del día que se ve.
//    Cada camiseta trae un check "ya se trajo" (`item.traida`, solo se ve en las burbujas); el número cuenta las que faltan traer.
// ⚠️ Estilos en index.css (sección "EMPAQUE", clases em-*). Datos: /api/empaques (routes/empaquesRoutes.js).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Navigate, useNavigate } from "react-router-dom";
import { io } from "socket.io-client";
import { toast as toastHOT } from "react-hot-toast";
import {
  FaBoxOpen, FaSearch, FaSyncAlt, FaCheck, FaRegCopy,
  FaExclamationTriangle, FaPen, FaTrashAlt, FaTimes, FaChevronLeft, FaChevronRight, FaClock, FaLock, FaWarehouse, FaCalendarAlt,
  FaUserCheck, FaTruck, FaStore, FaPrint, FaEnvelope, FaFilePdf, FaEye, FaUndo,
} from "react-icons/fa";
import { API_BASE, getToken } from "../authFetch";
import { cldThumb } from "../cart/useCart";
import ModalShell from "./ModalShell";
import LogoLoader from "./LogoLoader";
import { diaBonito, esSinFecha, puedeEditarEmpaque, puedeTraerEmpaque, SIN_FECHA } from "../utils/empaque";
import { generarPdfMensajero, generarPdfOficialCorreos } from "../utils/guiasPdf";

const ESTADO = {
  por_alistar: { t: "Por alistar", c: "is-por" },
  alistando: { t: "Alistando", c: "is-alistando" },
  listo: { t: "Listo", c: "is-listo" },
  entregado: { t: "Entregado", c: "is-entregado" },
};
// 👈 "Por alistar" junta los que no se han empezado y los que van a medias.
// 🗓️ "Mayoristas": empaques con día de entrega; solo entran a las otras pestañas cuando ya es su día.
const TABS = [
  { v: "cambios", t: "Con cambios", corto: "Cambios", icon: FaExclamationTriangle, c: "#dc2626" },
  { v: "por_alistar", t: "Por alistar", corto: "Por alistar", icon: FaBoxOpen, c: "#2563eb" },
  { v: "listo", t: "Alistados", corto: "Alistados", icon: FaCheck, c: "#16a34a" },
  { v: "mayoristas", t: "Mayoristas", corto: "Mayoristas", icon: FaCalendarAlt, c: "#7c3aed" },
];
// 🗓️ ¿El empaque sale en el día que se está viendo? Normal: sí (ya viene recortado a la tanda del día).
//    Mayorista: hoy, si su día ya llegó; otro día, solo si es su día de entrega.
const delDia = (e, dia, hoy) => !e.entregaEl || (dia === hoy ? e.entregaEl <= hoy : e.entregaEl === dia);
const enTab = (e, tab, dia, hoy) => {
  if (tab === "mayoristas") return Boolean(e.entregaEl);
  if (!delDia(e, dia, hoy)) return false; // todavía no es su día
  if (tab === "cambios") return tieneCambios(e);
  const est = e.resumen?.estado;
  if (tab === "por_alistar") return est === "por_alistar" || est === "alistando";
  return est === tab;
};

const fechaHora = (d) => (d ? new Date(d).toLocaleString("es-CR", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : "");
// 🕒 Hora en que la camiseta entró al empaque: "2:15 p. m." si fue hoy, "15 dic 2:15 p. m." si no
const horaAgregada = (d, hoy) => {
  const f = new Date(d);
  const ymd = f.toLocaleDateString("en-CA", { timeZone: "America/Costa_Rica" });
  const hora = f.toLocaleTimeString("es-CR", { hour: "numeric", minute: "2-digit", timeZone: "America/Costa_Rica" });
  return ymd === hoy ? hora : `${f.toLocaleDateString("es-CR", { day: "numeric", month: "short", timeZone: "America/Costa_Rica" })} ${hora}`;
};
// 🔍 Foto grande (Cloudinary con ancho fijo, nunca la original)
const cldGrande = (url) => (url && url.includes("res.cloudinary.com") ? url.replace(/\/upload\/(?!.*(f_auto|q_auto|w_|h_))/, "/upload/f_auto,q_auto:eco,c_limit,w_1000/") : url);
const tieneCambios = (e) => e.resumen?.nuevas > 0 || e.resumen?.porQuitar > 0;
// ❌ Salió del empaque (venta anulada o ✕) pero ya estaba alistada: sale como "QUITAR DEL PAQUETE" hasta "Ya la saqué"
const porSacar = (i) => Boolean(i.anulada?.at && i.alistado?.at && !i.quitada?.at);
// 👕 Lo que se ve: lo que se va a mandar + lo que hay que sacar del paquete (las demás anuladas no se muestran)
const activos = (e) => (e.items || []).filter((i) => !i.anulada?.at || porSacar(i));

// ⏰ HORA DE CIERRE (Costa Rica, UTC-6). Pasada la hora: solo se ve lo que entró antes y ya no se cambia nada.
const HORA_DEFAULT = "15:00";
const ymdCR = (d = new Date()) => new Date(d.getTime() - 6 * 3600000).toISOString().slice(0, 10);
function corteDe(hora, ahora = new Date()) {
  const [h, m] = (/^\d{2}:\d{2}$/.test(hora || "") ? hora : HORA_DEFAULT).split(":").map(Number);
  const cr = new Date(ahora.getTime() - 6 * 3600000);
  const corte = new Date(Date.UTC(cr.getUTCFullYear(), cr.getUTCMonth(), cr.getUTCDate(), h + 6, m));
  return { corte, cerrado: ahora >= corte };
}
const ymdMas = (ymd, n) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
/** Fecha del cierre de un día ('YYYY-MM-DD') a cierta hora (Costa Rica) */
const corteDelDia = (ymd, hora) => {
  const [y, mo, d] = ymd.split("-").map(Number);
  const [h, m] = (/^\d{2}:\d{2}$/.test(hora || "") ? hora : HORA_DEFAULT).split(":").map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h + 6, m));
};
/** 🚚 Cómo sale el empaque: la guía manda; si no tiene, la entrega escogida al vender */
const viaDe = (e) => {
  const t = sinTildes(e?.guia?.numero ? e.guia.tipo : e?.entrega);
  return t === "mensajero" ? "mensajero" : t === "correos" ? "correos" : t === "tienda" ? "tienda" : "sin";
};
const VIAS = [
  { v: "todas", t: "Todas" },
  { v: "mensajero", t: "Mensajero", icon: <FaTruck /> },
  { v: "correos", t: "Correos", icon: <FaEnvelope /> },
  { v: "tienda", t: "Tienda", icon: <FaStore /> },
  { v: "sin", t: "Sin definir" },
];

/** 🖨️ PDF de la guía del empaque (los mismos de /guias) */
async function imprimirGuia(visto) {
  try {
    // 🔄 Siempre la versión del servidor: si editaron la guía en /guias (monto), no se imprime la vieja
    const e = await api(`/${visto._id}`).catch(() => visto);
    if (!e?.guia?.datos) throw new Error("Ese empaque ya no tiene la guía.");
    if (e.guia.tipo === "Correos") generarPdfOficialCorreos(e.guia.datos); // descarga sola
    else {
      const { doc, fileName } = await generarPdfMensajero(e.guia.datos);
      doc.save(fileName);
    }
    return true;
  } catch (err) {
    toastHOT.error(err?.message || "No se pudo armar el PDF de la guía.");
    return false;
  }
}

/** 📄 Abre la guía externa en PDF (se baja con la sesión y se abre en otra pestaña; si el navegador la bloquea, se descarga) */
async function abrirGuiaPdf(e) {
  const w = window.open("", "_blank"); // se abre ya (en iPhone, abrirla después del fetch la bloquea)
  try {
    const res = await fetch(`${API_BASE}/api/empaques/${e._id}/guia-pdf`);
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "No se pudo abrir el PDF.");
    const url = URL.createObjectURL(await res.blob());
    if (w) w.location.href = url;
    else {
      const a = document.createElement("a");
      a.href = url;
      a.download = e.guia?.pdf?.nombre || `guia-${e.numero}.pdf`;
      a.click();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return true;
  } catch (err) {
    w?.close();
    toastHOT.error(err?.message || "No se pudo abrir el PDF.");
    return false;
  }
}

/** 🖨️ "Impresa · Ulises 14-dic 9:30 a. m." */
const impresaTxt = (imp) => {
  if (!imp?.at) return "";
  const d = new Date(imp.at);
  const fecha = d.toLocaleDateString("es-CR", { day: "numeric", month: "short", timeZone: "America/Costa_Rica" });
  const hora = d.toLocaleTimeString("es-CR", { hour: "numeric", minute: "2-digit", timeZone: "America/Costa_Rica" });
  return `${imp.por || "alguien"} · ${fecha}, ${hora}`;
};

const PDF_MAX = 8 * 1024 * 1024;
const leerComoDataUrl = (file) => new Promise((ok, mal) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result || ""));
  r.onerror = () => mal(new Error("No se pudo leer el archivo."));
  r.readAsDataURL(file);
});

const diaSemana = (ymd) => new Date(`${ymd}T12:00:00Z`).getUTCDay();
const sinTildes = (v) => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const ENTREGA_TXT = { tienda: "Recoge en tienda", mensajero: "Mensajero", correos: "Correos" };
const SOLO_VER = "Solo Ulises, Johan, Jairo, Dylan o el súper usuario pueden cambiar cosas en Empaque.";
const horaBonita = (hora) => {
  const [h, m] = (hora || HORA_DEFAULT).split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "a. m." : "p. m."}`;
};
// 📊 Resumen con solo las camisetas que se ven (mismo cálculo que resumenEmpaque del backend)
function resumenDe(todos) {
  const items = todos.filter((i) => !i.anulada?.at);
  const porQuitar = todos.filter(porSacar).length;
  const alistadas = items.filter((i) => i.alistado?.at).length;
  const nuevas = items.filter((i) => i.nueva && !i.alistado?.at).length;
  const estado = items.length && alistadas === items.length && !porQuitar ? "listo" : alistadas > 0 || porQuitar ? "alistando" : "por_alistar";
  return { total: items.length, alistadas, nuevas, porQuitar, estado };
}

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(`${API_BASE}/api/empaques${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "No se pudo guardar");
  return data;
}

// ⚡ CARGA RÁPIDA (dic-2026): la lista de hoy se guarda en el dispositivo y al abrir /empaque sale de una vez
//    mientras llega la del servidor (que la reemplaza). Por usuario; se ignora si tiene más de 24 h.
const CACHE_KEY = (u) => `chemasport_empaque_cache_v1:${sinTildes(u?.username || "")}`;
function leerCache(u) {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY(u)) || "null");
    return c && Date.now() - (c.at || 0) < 24 * 3600000 && Array.isArray(c.lista) ? c : null;
  } catch { return null; }
}
function guardarCache(u, lista, config) {
  try { localStorage.setItem(CACHE_KEY(u), JSON.stringify({ at: Date.now(), lista, config })); } catch { /* sin espacio: no pasa nada */ }
}

export default function EmpaquePage({ user, isSuperUser }) {
  const navigate = useNavigate();
  const [cache] = useState(() => (user ? leerCache(user) : null));
  const [lista, setLista] = useState(() => cache?.lista || []);
  const [entregados, setEntregados] = useState([]);
  const [cargando, setCargando] = useState(() => !cache);
  const [actualizando, setActualizando] = useState(false); // ⏳ trayendo la lista del servidor (sale encima de la del dispositivo)
  const [encontrados, setEncontrados] = useState([]); // 🔎 resultados del servidor al buscar (todos los abiertos, de cualquier día)
  const [buscandoServidor, setBuscandoServidor] = useState(false);
  const desdeRef = useRef(""); // ⚡ inicio de la tanda del día que se ve: el servidor manda solo lo que se puede ver desde ahí
  const esHoyRef = useRef(true);
  const pedidoRef = useRef(0); // para quedarse solo con la última respuesta (si cambian de día rápido)
  const [cargaVisible, setCargaVisible] = useState(false); // ⏳ pantalla de carga (como Comisiones) al abrir / cambiar de día o pestaña
  // 🔒 Checks que se tocaron y el servidor todavía no confirmó (alistado, traída, no se encontró): se aplican encima de
  //    todo lo que llegue (respuesta de otro check, socket, recarga). Antes una respuesta vieja tapaba el check recién
  //    marcado y "volvía a aparecer" la camiseta en la burbuja (dic-2026).
  const pendRef = useRef(new Map());
  const pendN = useRef(0);
  const tocadosRef = useRef(new Map()); // _id → empaque visto (o null si se borró/entregó) desde que empezó la última recarga
  // 🔒 Aplica encima los checks pendientes de ese empaque
  const conPend = (e) => {
    if (!e?.items || !pendRef.current.size) return e;
    let items = e.items;
    for (const p of pendRef.current.values()) if (p.eid === e._id) items = items.map((x) => (x._id === p.itemId ? p.patch(x) : x));
    return items === e.items ? e : { ...e, items };
  };
  // ⏱️ De dos copias del mismo empaque, la más nueva (updatedAt del servidor): una respuesta o aviso viejo no tapa uno nuevo
  const masNuevo = (viejo, nuevo) => (viejo?.updatedAt && nuevo?.updatedAt && new Date(nuevo.updatedAt) < new Date(viejo.updatedAt) ? viejo : nuevo);
  const [tab, setTab] = useState("por_alistar");
  const [q, setQ] = useState("");
  const [editar, setEditar] = useState(null); // empaque en el modal de datos
  const [fotoGrande, setFotoGrande] = useState(null); // { src, titulo }
  const [sacando, setSacando] = useState(""); // itemId esperando confirmación para sacarlo
  const [config, setConfig] = useState(() => cache?.config || null); // ⏰ { hoy, horaCierre, horaNormal, cambiadaHoy }
  const [editHora, setEditHora] = useState(null); // { hora, soloHoy } modal de la hora
  const [cambiaEntrega, setCambiaEntrega] = useState(""); // 🚚 id del empaque al que se le está cambiando la entrega
  const [editDia, setEditDia] = useState(null); // 🗓️ { empaque, fecha } cambiar el día de entrega del mayorista
  const [verBodega, setVerBodega] = useState(""); // 🏬 "Bodega 1" | "Bodega 2": modal de lo que hay que traer
  const [dia, setDia] = useState(null); // 🗓️ día que se ve ('YYYY-MM-DD'; null = hoy, sigue al reloj)
  const [via, setVia] = useState("todas"); // 🚚 filtro de entrega: "todas" | "mensajero" | "correos" | "tienda" | "sin"
  const [creador, setCreador] = useState("todos"); // 🙋 filtro por empleado que creó el empaque (creadoPor)
  const [quien, setQuien] = useState("todos"); // 🧑‍🔧 filtro de empacador: "todos" | nombre | "sin" (empaques viejos sin asignar)
  const [ahora, setAhora] = useState(() => new Date());
  const inputPdf = useRef(null); // 📄 input escondido para subir la guía en PDF
  const pdfPara = useRef(null); // empaque al que se le está subiendo

  const cargar = useCallback(async ({ visible = false } = {}) => {
    const n = ++pedidoRef.current;
    const desde = desdeRef.current;
    setActualizando(true);
    if (visible) setCargaVisible(true);
    tocadosRef.current = new Map();
    try {
      const [abiertos, ent, cfg] = await Promise.all([
        api(`?vista=abiertos${desde ? `&desde=${encodeURIComponent(desde)}` : ""}`),
        tab === "entregados" ? api("?vista=entregados") : Promise.resolve(null),
        api("/config").catch(() => null),
      ]);
      if (n !== pedidoRef.current) return; // ya se pidió otra (cambiaron de día): esta se ignora
      // 🧩 Lo que cambió mientras cargaba (socket, checks) gana si es más nuevo; lo que se borró/entregó no vuelve
      const tocados = tocadosRef.current;
      setLista((prev) => {
        const porId = new Map(prev.map((x) => [x._id, x]));
        const out = (Array.isArray(abiertos) ? abiertos : [])
          .filter((e) => !(tocados.has(e._id) && tocados.get(e._id) === null))
          .map((e) => conPend(masNuevo(porId.get(e._id), e)));
        const ids = new Set(out.map((e) => e._id));
        for (const [id, e] of tocados) if (e && !ids.has(id) && e.estado === "Abierto") out.push(conPend(porId.get(id) || e));
        return out;
      });
      if (cfg) setConfig(cfg);
      if (ent) setEntregados(ent);
      if (esHoyRef.current) guardarCache(user, abiertos, cfg);
    } catch (e) {
      if (n === pedidoRef.current) toastHOT.error(e.message);
    } finally {
      if (n === pedidoRef.current) { setCargando(false); setActualizando(false); setCargaVisible(false); }
    }
  }, [tab, user]);

  // 🔔 En vivo: cualquier cambio de otro dispositivo (venta nueva, check, anulación)
  useEffect(() => {
    if (!user) return undefined;
    const socket = io(API_BASE, { transports: ["websocket", "polling"], auth: { token: getToken() } });
    socket.on("empaqueActualizado", (llega) => {
      if (!llega?._id) return;
      tocadosRef.current.set(llega._id, llega.estado === "Abierto" ? llega : null);
      setLista((prev) => {
        const sin = prev.filter((x) => x._id !== llega._id);
        if (llega.estado !== "Abierto") return sin;
        const antes = prev.find((x) => x._id === llega._id);
        const e = conPend(masNuevo(antes, llega)); // 👈 un aviso viejo que llega tarde no tapa lo más nuevo
        if (!antes) toastHOT(`📦 Empaque nuevo #${e.numero} · ${e.cliente}`, { icon: "📦" });
        else if ((e.resumen?.nuevas || 0) > (antes.resumen?.nuevas || 0)) toastHOT(`🔴 Agregaron camiseta al #${e.numero} · ${e.cliente}`, { duration: 6000 });
        else if (e.guia?.editada?.at && e.guia.editada.at !== antes.guia?.editada?.at) toastHOT(`✏️ Editaron la guía del #${e.numero} · ${e.cliente} (${e.guia.editada.texto}): imprimila de nuevo`, { duration: 9000 });
        else if ((e.resumen?.porQuitar || 0) > (antes.resumen?.porQuitar || 0)) toastHOT(`❌ Quitaron una camiseta alistada del #${e.numero} · ${e.cliente}: sacala del paquete`, { duration: 8000 });
        // 📝 Le pusieron o cambiaron la observación después de la venta (a quien la escribió no le sale)
        else if (e.nota && e.nota !== antes.nota && sinTildes(e.creadoPor) !== sinTildes(user?.username)) toastHOT(`📝 Observación del #${e.numero} · ${e.cliente}: ${e.nota}`, { duration: 8000 });
        return [e, ...sin].sort((a, b) => new Date(b.cambioAt) - new Date(a.cambioAt));
      });
      const e = llega;
      setEntregados((prev) => (e.estado === "Entregado" ? [e, ...prev.filter((x) => x._id !== e._id)] : prev.filter((x) => x._id !== e._id)));
      setEncontrados((prev) => (prev.some((x) => x._id === e._id) ? (e.estado === "Abierto" ? prev.map((x) => (x._id === e._id ? conPend(masNuevo(x, e)) : x)) : prev.filter((x) => x._id !== e._id)) : prev));
    });
    socket.on("empaqueEliminado", ({ _id }) => {
      tocadosRef.current.set(_id, null);
      setLista((prev) => prev.filter((x) => x._id !== _id));
      setEncontrados((prev) => prev.filter((x) => x._id !== _id));
      setEntregados((prev) => prev.filter((x) => x._id !== _id));
    });
    socket.on("empaqueConfig", (cfg) => cfg && setConfig((prev) => ({ ...cfg, puedeEditar: prev?.puedeEditar, puedeEditarEmpaque: prev?.puedeEditarEmpaque, puedeTraer: prev?.puedeTraer }))); // ⏰ cambiaron la hora en otro dispositivo
    socket.on("connect", () => cargar()); // al reconectar, por si se perdió algo
    // 📱 En celular, con la pantalla apagada o en otra app, el socket deja de recibir sin desconectarse:
    //    al volver a la página se recarga todo (si no, seguían viendo la guía vieja hasta refrescar)
    //    Si estuvo fuera más de 20 s, con la pantalla de carga (para no tocar una lista vieja mientras llega la nueva).
    let seFue = 0;
    const alVolver = () => {
      if (document.visibilityState !== "visible") { seFue = Date.now(); return; }
      const largo = seFue && Date.now() - seFue > 20000;
      seFue = 0;
      cargar({ visible: Boolean(largo) });
    };
    const alEnfocar = () => cargar();
    document.addEventListener("visibilitychange", alVolver);
    window.addEventListener("focus", alEnfocar);
    return () => { socket.disconnect(); document.removeEventListener("visibilitychange", alVolver); window.removeEventListener("focus", alEnfocar); };
  }, [user, cargar]);

  const reemplazar = (llega) => {
    if (!llega?._id) return;
    tocadosRef.current.set(llega._id, llega.estado === "Abierto" ? llega : null);
    const e = conPend(llega);
    const poner = (x) => conPend(masNuevo(x, e));
    setLista((prev) => (e.estado === "Abierto" ? prev.map((x) => (x._id === e._id ? poner(x) : x)).concat(prev.some((x) => x._id === e._id) ? [] : [e]) : prev.filter((x) => x._id !== e._id)));
    setEntregados((prev) => (e.estado === "Entregado" ? [e, ...prev.filter((x) => x._id !== e._id)] : prev.filter((x) => x._id !== e._id)));
    setEncontrados((prev) => (prev.some((x) => x._id === e._id) ? (e.estado === "Abierto" ? prev.map((x) => (x._id === e._id ? poner(x) : x)) : prev.filter((x) => x._id !== e._id)) : prev));
  };
  // 🔒 Check tocado: se marca al instante y se mantiene hasta que el servidor conteste (aunque lleguen otras respuestas)
  const conCheck = async (e, it, campo, patch, peticion) => {
    const pref = `${e._id}:${it._id}:${campo}:`;
    for (const k of [...pendRef.current.keys()]) if (k.startsWith(pref)) pendRef.current.delete(k); // el último toque manda
    const key = pref + ++pendN.current;
    pendRef.current.set(key, { eid: e._id, itemId: it._id, patch });
    reemplazar(e);
    try {
      const r = await peticion();
      pendRef.current.delete(key);
      reemplazar(r);
    } catch (err) {
      pendRef.current.delete(key);
      // ↩️ se devuelve solo ese check (los demás que estén pendientes siguen)
      const original = Object.fromEntries(Object.keys(patch({})).map((k) => [k, it[k]]));
      const devolver = (x) => (x._id === e._id ? conPend({ ...x, items: (x.items || []).map((y) => (y._id === it._id ? { ...y, ...original } : y)) }) : x);
      setLista((prev) => prev.map(devolver));
      setEncontrados((prev) => prev.map(devolver));
      toastHOT.error(err.message);
      throw err;
    }
  };
  // 📦 El empaque completo (la tarjeta trae solo lo que se ve): de la lista del día o de lo que trajo la búsqueda
  const completo = (visto) => lista.find((x) => x._id === visto._id) || encontrados.find((x) => x._id === visto._id) || visto;

  // 🖨️ Al abrir/descargar el PDF de la guía queda marcada como impresa (para saber cuáles faltan)
  const marcarImpresa = (e, impresa = true) =>
    accion(() => api(`/${e._id}/guia/impresa`, { method: "POST", body: { impresa } }), impresa ? "" : "Guía desmarcada");

  const accion = async (fn, ok) => {
    try {
      const e = await fn();
      reemplazar(e);
      if (ok) toastHOT.success(ok);
      return e;
    } catch (err) {
      toastHOT.error(err.message);
      return null;
    }
  };

  // 📄 Guía externa en PDF (alguien más la hizo): solo a empaques sin guía
  const pedirPdf = (e) => {
    pdfPara.current = e;
    inputPdf.current?.click();
  };
  const subirPdf = async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = "";
    const e = pdfPara.current;
    if (!file || !e) return;
    if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) return toastHOT.error("Tiene que ser un archivo PDF.");
    if (file.size > PDF_MAX) return toastHOT.error("El PDF pesa más de 8 MB.");
    const t = toastHOT.loading(`Subiendo la guía de #${e.numero}…`);
    try {
      const dataUrl = await leerComoDataUrl(file);
      const pdf = `data:application/pdf;base64,${dataUrl.split(",")[1] || ""}`; // algunos celulares no ponen el tipo
      reemplazar(await api(`/${e._id}/guia-pdf`, { method: "POST", body: { pdf, nombre: file.name } }));
      toastHOT.success(`Guía PDF puesta en #${e.numero}`, { id: t });
    } catch (err) {
      toastHOT.error(err.message, { id: t });
    }
  };

  // ✅ Check al instante (se devuelve si falla)
  const alistar = async (visto, it) => {
    if (!puedeEditar) return toastHOT.error(SOLO_VER);
    const e = completo(visto); // el completo (la tarjeta trae solo lo que se ve)
    const listo = !it.alistado?.at;
    const alistado = listo ? { por: user?.username, at: new Date().toISOString() } : undefined;
    await conCheck(e, it, "alistado", (x) => ({ ...x, alistado }), () => api(`/${e._id}/alistar`, { method: "POST", body: { itemId: it._id, listo } })).catch(() => {});
  };

  // 🏬 Check "ya se trajo" de las burbujas (al instante, se devuelve si falla)
  const traer = async (it) => {
    if (!puedeTraer) return toastHOT.error(SOLO_VER);
    const e = completo(it.empaque);
    const lista_ = !it.traida?.at;
    const traida = lista_ ? { por: user?.username, at: new Date().toISOString() } : undefined;
    // 👈 marcarla traída también quita "no se encontró" (igual que el backend)
    const patch = lista_ ? (x) => ({ ...x, traida, noEncontrada: undefined }) : (x) => ({ ...x, traida: undefined });
    await conCheck(e, it, "traida", patch, () => api(`/${e._id}/traida`, { method: "POST", body: { itemId: it._id, lista: lista_ } })).catch(() => {});
  };

  // ⚠️ Alerta "no se encontró" de las burbujas (al instante, se devuelve si falla); le avisa a quien creó el empaque
  const alertar = async (it, alerta) => {
    const e = completo(it.empaque);
    const noEncontrada = alerta ? { por: user?.username, at: new Date().toISOString() } : undefined;
    const patch = alerta ? (x) => ({ ...x, noEncontrada, traida: undefined }) : (x) => ({ ...x, noEncontrada: undefined });
    try {
      await conCheck(e, it, "traida", patch, () => api(`/${e._id}/no-encontrada`, { method: "POST", body: { itemId: it._id, alerta } }));
      if (alerta) toastHOT(`⚠️ Alerta puesta${e.web?.ordenId ? ": le sale al súper admin" : e.creadoPor ? `: le sale a ${e.creadoPor}` : ""}`);
    } catch { /* conCheck ya la devolvió y avisó */ }
  };

  // ⏱️ El reloj avanza cada 30 s (para que se cierre sola a la hora); si cambió el día, se vuelve a leer la hora
  useEffect(() => {
    const t = setInterval(() => setAhora(new Date()), 30000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (config?.hoy && config.hoy !== ymdCR(ahora)) api("/config").then(setConfig).catch(() => {});
  }, [ahora, config?.hoy]);
  const horaHoy = config?.hoy === ymdCR(ahora) ? config.horaCierre : config?.horaNormal || HORA_DEFAULT;
  const puedeHora = Boolean(isSuperUser || config?.puedeEditar); // 🔑 lo decide el backend (EMPAQUE_HORA_USUARIOS)
  // ✏️ Todos ven /empaque; cambiar cosas solo súper + EMPAQUE_USUARIOS (Ulises, Johan, Jairo, Dylan). Lo decide el backend.
  const puedeEditar = Boolean(isSuperUser || (config ? config.puedeEditarEmpaque : puedeEditarEmpaque(user)));
  // 🏬 Check "ya se trajo" de las burbujas: además Jairo y Dylan (EMPAQUE_TRAIDA_USUARIOS)
  const puedeTraer = Boolean(puedeEditar || (config && "puedeTraer" in config ? config.puedeTraer : puedeTraerEmpaque(user)));
  // 🙋 ¿Este empaque lo mandó el usuario? (puede mandar su mayorista a alistar cuando quiera)
  const esMio = (e) => {
    const n = (v) => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
    return Boolean(n(e?.creadoPor) && n(e.creadoPor) === n(user?.username));
  };
  // ⚠️ Camisetas de los empaques que creó este usuario con la alerta "no se encontró" (sin alistar ni anular)
  //    🌐 Las de ventas web le salen al súper usuario (el empaque lo creó "Tienda Online", que no es nadie)
  const misNoEncontradas = lista
    .filter((e) => e.estado !== "Entregado" && (esMio(e) || (isSuperUser && e.web?.ordenId)))
    .flatMap((e) => (e.items || []).filter((it) => it.noEncontrada?.at && !it.alistado?.at && !it.anulada?.at && !it.sacada).map((it) => ({ e, it })));
  const hoy = ymdCR(ahora);
  const diaVer = dia && dia !== hoy ? dia : hoy;
  const esHoy = diaVer === hoy;
  // 📅 Fin de semana: los días de diasSinCierre (sábado y domingo) no cierran, salvo que les pongan hora "Solo hoy".
  //    El viernes cierra a su hora y la tanda que abre sigue hasta el cierre del lunes.
  const sinCierre = useMemo(() => config?.diasSinCierre ?? [6, 0], [config?.diasSinCierre]);
  const tieneCierre = useCallback((ymd) => Boolean(config?.dias?.[ymd]) || !sinCierre.includes(diaSemana(ymd)), [config?.dias, sinCierre]);
  // ⏰ Hora de cierre de cualquier día (los cambios "solo ese día" se guardan 14 días; si no, la de siempre)
  const horaDe = useCallback((ymd) => (ymd === hoy ? horaHoy : config?.dias?.[ymd] || config?.horaNormal || HORA_DEFAULT), [hoy, horaHoy, config]);
  const cierreAntes = useCallback((ymd) => {
    let d = ymdMas(ymd, -1);
    for (let i = 0; i < 7 && !tieneCierre(d); i++) d = ymdMas(d, -1);
    return d;
  }, [tieneCierre]);
  const cierreDesde = useCallback((ymd) => {
    let d = ymd;
    for (let i = 0; i < 7 && !tieneCierre(d); i++) d = ymdMas(d, 1);
    return d;
  }, [tieneCierre]);
  const hoyCierra = tieneCierre(hoy);
  const corteHoy = useMemo(() => corteDe(horaHoy, ahora), [horaHoy, ahora]);
  const cerrado = hoyCierra && corteHoy.cerrado;
  const corte = corteHoy.corte;
  const proximo = cierreDesde(hoy); // hoy, o el lunes si hoy no cierra
  // ⏪ La tanda del día va del cierre anterior (ayer, o el viernes) al cierre de ese día (o el lunes, si ese día no cierra)
  const diaAnterior = cierreAntes(diaVer);
  const diaCierre = cierreDesde(diaVer);
  const horaAyer = horaDe(diaAnterior);
  const desde = useMemo(() => corteDelDia(diaAnterior, horaAyer), [diaAnterior, horaAyer]);
  const inicioHoy = useMemo(() => corteDelDia(hoy, "00:00"), [hoy]); // 🌅 medianoche de hoy (CR)
  const hasta = useMemo(() => (esHoy && hoyCierra ? corte : corteDelDia(diaCierre, horaDe(diaCierre))), [esHoy, hoyCierra, corte, diaCierre, horaDe]);
  const diaCerrado = ahora >= hasta;
  // ⚡ El servidor manda solo lo que se puede ver desde el inicio de la tanda de este día (se vuelve a pedir al cambiar de día)
  const desdeISO = desde.toISOString();
  desdeRef.current = desdeISO;
  esHoyRef.current = esHoy;
  useEffect(() => { if (user) cargar({ visible: true }); }, [user, cargar, desdeISO]);
  // 💾 La lista guardada en el dispositivo se mantiene al día (antes solo al recargar: al abrir salían checks viejos)
  useEffect(() => {
    if (cargando || !esHoy) return undefined;
    const t = setTimeout(() => guardarCache(user, lista, config), 1500);
    return () => clearTimeout(t);
  }, [lista, config, cargando, esHoy, user]);
  const nombreAnterior = diaAnterior === ymdMas(diaVer, -1) ? (esHoy ? "de ayer" : `del ${diaBonito(diaAnterior)}`) : `del ${diaBonito(diaAnterior)}`;

  // 📦 Lo del día va del cierre del día anterior al cierre de ese día (hoy antes del cierre, hasta ahora). Sin anuladas.
  //    Hoy, lo que entró antes del cierre anterior ya no se muestra (solo lo que hay que sacar del paquete).
  //    Otro día: solo lo que entró en esa tanda (alistado o no). Empaque sin nada que mostrar no sale.
  const { conCamisetas, despues } = useMemo(() => {
    let despues = 0;
    const out = [];
    lista.forEach((e) => {
      const items = [];
      // 🗓️ Mayorista: se ve todo lo que acumuló (sin atrasadas); el día de la entrega, pasado el cierre, solo lo de antes
      if (esSinFecha(e.entregaEl)) { // 🗓️ mayorista sin fecha: todo lo que lleva, hasta que lo manden a empacar
        const items = activos(e);
        if (items.length) out.push({ ...e, items, resumen: { ...e.resumen, ...resumenDe(items) } });
        return;
      }
      if (e.entregaEl) {
        const diaSuyo = cierreDesde(e.entregaEl);
        const corteSuyo = corteDelDia(diaSuyo, horaDe(diaSuyo));
        activos(e).forEach((i) => {
          if (ahora >= corteSuyo && new Date(i.agregadoAt) >= corteSuyo) { if (e.entregaEl === diaVer) despues++; return; }
          // 🚚 Su día ya pasó (p. ej. "Se entrega hoy" ayer): lo que se alistó antes de hoy ya se entregó y no vuelve
          //    a salir (salvo que haya que sacarlo del paquete). Lo que quedó sin alistar sí sigue saliendo.
          if (esHoy && e.entregaEl < hoy && i.alistado?.at && new Date(i.alistado.at) < inicioHoy && !porSacar(i)) return;
          items.push(i);
        });
        if (items.length) out.push({ ...e, items, resumen: { ...e.resumen, ...resumenDe(items) } });
        return;
      }
      activos(e).forEach((i) => {
        const at = new Date(i.agregadoAt);
        if (at >= hasta) { despues++; return; } // entró después del cierre: sale al día siguiente
        // 🧹 Viendo hoy: lo que ya se alistó en días anteriores (ayer después del cierre, etc.) ya no se muestra (salvo que haya que sacarlo)
        if (esHoy && i.alistado?.at && new Date(i.alistado.at) < inicioHoy && !porSacar(i)) return;
        if (at < desde) {
          // ✂️ Lo que entró antes del cierre anterior ya no sale (pedido del dueño: hoy solo lo de después del cierre de ayer),
          //    salvo que haya que sacarlo del paquete
          if (esHoy && porSacar(i)) items.push({ ...i, atrasada: true });
          return;
        }
        items.push(i);
      });
      if (items.length) out.push({ ...e, items, resumen: { ...e.resumen, ...resumenDe(items) } });
    });
    return { conCamisetas: out, despues };
  }, [lista, desde, hasta, esHoy, inicioHoy, hoy, diaVer, horaDe, cierreDesde, ahora]);

  // 🧑‍🔧 Empacadores (vienen de la config). Todos ven todo; arranca en "Todos".
  const empacadores = useMemo(() => config?.empacadores || ["Ulises", "Johan"], [config?.empacadores]);
  const filtroQuien = quien;
  const esDelEmpacador = useCallback((e, f = filtroQuien) => (f === "todos" ? true : f === "sin" ? !e.empacador : sinTildes(e.empacador) === sinTildes(f)), [filtroQuien]);
  // 🚚 Por entrega: la guía manda (Mensajero / Correos); si no tiene, lo que escogieron al vender
  const esDeVia = useCallback((e, f = via) => (f === "todas" ? true : viaDe(e) === f), [via]);
  // 🔎 Los dos filtros juntos (empacador × entrega): todas las vistas
  // 🙋 Por empleado que creó el empaque ("todos" | nombre | "sin" = sin creador)
  const esDelCreador = useCallback((e) => (creador === "todos" ? true : creador === "sin" ? !e.creadoPor : sinTildes(e.creadoPor) === sinTildes(creador)), [creador]);
  // 🔎 Los tres filtros juntos (empleado × empacador × entrega): todas las vistas
  const esDeQuien = useCallback((e) => esDelCreador(e) && esDelEmpacador(e) && esDeVia(e), [esDelCreador, esDelEmpacador, esDeVia]);
  const delDiaTodos = useMemo(() => conCamisetas.filter((e) => delDia(e, diaVer, hoy)), [conCamisetas, diaVer, hoy]);
  // 🙋 Empleados que crearon empaques del día (para el select), con cuántos (según empacador × entrega)
  const creadores = useMemo(() => {
    const c = new Map();
    let sin = 0;
    delDiaTodos.filter((e) => esDelEmpacador(e) && esDeVia(e)).forEach((e) => {
      if (!e.creadoPor) { sin++; return; }
      const k = sinTildes(e.creadoPor);
      const x = c.get(k) || { nombre: e.creadoPor, n: 0 };
      x.n++; c.set(k, x);
    });
    const out = [...c.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
    if (creador !== "todos" && creador !== "sin" && !c.has(sinTildes(creador))) out.push({ nombre: creador, n: 0 });
    return { lista: out, sin };
  }, [delDiaTodos, esDelEmpacador, esDeVia, creador]);
  const delDiaVer = useMemo(() => delDiaTodos.filter(esDelCreador), [delDiaTodos, esDelCreador]);
  const conteoVia = useMemo(() => {
    const c = { todas: 0, mensajero: 0, correos: 0, tienda: 0, sin: 0 };
    delDiaVer.filter((e) => esDelEmpacador(e)).forEach((e) => { c.todas++; c[viaDe(e)]++; });
    return c;
  }, [delDiaVer, esDelEmpacador]);
  const conteoQuien = useMemo(() => {
    const deVia = delDiaVer.filter((e) => esDeVia(e));
    const c = { todos: deVia.length, sin: 0 };
    empacadores.forEach((n) => { c[n] = 0; });
    deVia.forEach((e) => {
      const n = empacadores.find((x) => sinTildes(x) === sinTildes(e.empacador));
      if (n) c[n]++; else c.sin++;
    });
    return c;
  }, [delDiaVer, empacadores, esDeVia]);

  // 🏬 Camisetas que hay que traer de cada bodega (de lo que se ve del día y todavía no está alistado)
  const traerDe = useMemo(() => {
    const out = { "Bodega 1": [], "Bodega 2": [], Tienda: [] };
    // 🗓️ Viendo hoy, los mayoristas abiertos salen aunque su día sea otro (o sin fecha): así se van trayendo
    //    con tiempo y el check "ya se trajo" queda puesto hasta que se alisten / se entreguen.
    const ids = new Set(delDiaVer.map((e) => e._id));
    const mayoristas = esHoy ? conCamisetas.filter((e) => e.entregaEl && !ids.has(e._id)) : [];
    [...delDiaVer, ...mayoristas].filter((e) => esDeQuien(e)).forEach((e) => e.items.forEach((i) => {
      if (!i.alistado?.at && out[i.ubicacion]) out[i.ubicacion].push({ ...i, empaque: e });
    }));
    // las que ya se trajeron van al final (sin perder el orden)
    Object.values(out).forEach((l) => l.sort((a, b) => Number(!!a.traida?.at) - Number(!!b.traida?.at)));
    return out;
  }, [delDiaVer, conCamisetas, esHoy, esDeQuien]);
  const faltanTraer = (b) => traerDe[b].filter((i) => !i.traida?.at).length;

  // 🧑‍🔧 Pasar la tarjeta a otro empacador (se reparten solas por turnos; esto es para cambiarla a mano)
  const asignar = async (visto, nombre) => {
    if (!puedeEditar) return;
    const e = completo(visto);
    if (sinTildes(e.empacador) === sinTildes(nombre)) return;
    const empacador = nombre;
    reemplazar({ ...e, empacador });
    try {
      reemplazar(await api(`/${e._id}/empacador`, { method: "PUT", body: { empacador } }));
    } catch (err) {
      reemplazar(e);
      toastHOT.error(err.message);
    }
  };

  const guardarHora = async () => {
    if (!/^\d{2}:\d{2}$/.test(editHora?.hora || "")) return toastHOT.error("Poné una hora.");
    try {
      setConfig(await api("/config", { method: "PUT", body: { horaCierre: editHora.hora, soloHoy: editHora.soloHoy } }));
      toastHOT.success(editHora.soloHoy ? `Hoy cierra a las ${horaBonita(editHora.hora)}` : `Cierra todos los días a las ${horaBonita(editHora.hora)}`);
      setEditHora(null);
    } catch (err) {
      toastHOT.error(err.message);
    }
  };

  const conteos = useMemo(() => {
    const c = { cambios: 0, por_alistar: 0, listo: 0, mayoristas: 0 };
    conCamisetas.filter((e) => esDeQuien(e)).forEach((e) => {
      TABS.forEach((t) => { if (enTab(e, t.v, diaVer, hoy)) c[t.v] = (c[t.v] || 0) + 1; });
    });
    return c;
  }, [conCamisetas, diaVer, hoy, esDeQuien]);

  // 📋 Siempre en orden de número (el más nuevo primero); mayoristas por día de entrega
  const palabrasQ = useMemo(() => q.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/\s+/).filter(Boolean), [q]);
  const buscandoTodo = palabrasQ.length > 0;
  // 🔎 Buscando: además de lo cargado, se le pregunta al servidor por TODOS los abiertos (cualquier día), con una pausa
  useEffect(() => {
    const texto = q.trim();
    if (!texto || !user) { setEncontrados([]); setBuscandoServidor(false); return undefined; }
    let vivo = true;
    const t = setTimeout(async () => {
      setBuscandoServidor(true); // ⏳ pantalla de carga mientras busca en el servidor (después de la pausa, no en cada letra)
      try {
        const r = await api(`?vista=abiertos&q=${encodeURIComponent(texto)}`);
        if (vivo) setEncontrados(Array.isArray(r) ? r : []);
      } catch { /* sin red: queda lo cargado */ }
      finally { if (vivo) setBuscandoServidor(false); }
    }, 400);
    return () => { vivo = false; clearTimeout(t); };
  }, [q, user]);
  const visibles = useMemo(() => {
    const palabras = palabrasQ;
    // 🔎 Con algo escrito se busca en TODOS los empaques (cualquier día y cualquier pestaña, también los entregados que ya
    //    se cargaron), con todas sus camisetas; los filtros de arriba (empleado × empacador × entrega) sí se respetan.
    const todos = () => {
      const vistos = new Set();
      return [...lista, ...encontrados, ...entregados] // lista primero: es la que se actualiza en vivo
        .filter((e) => (vistos.has(e._id) ? false : vistos.add(e._id)))
        .map((e) => {
          const items = activos(e);
          return { ...e, items, resumen: { ...e.resumen, ...resumenDe(items) } };
        })
        .filter((e) => e.items.length && esDeQuien(e));
    };
    const base = palabras.length ? todos() : tab === "entregados" ? entregados : conCamisetas.filter((e) => enTab(e, tab, diaVer, hoy) && esDeQuien(e));
    const filtrados = !palabras.length ? base : base.filter((e) => {
      const t = [`#${e.numero}`, e.cliente, e.nota, e.empacador, e.apartado && `apartado ${e.apartado}`, ...(e.items || []).flatMap((i) => [i.camiseta, i.talla, i.dorsal, i.vendedor])]
        .join(" ").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
      return palabras.every((p) => t.includes(p));
    });
    // 🔎 Siempre del más nuevo al más viejo (el número es consecutivo; dic-2026, pedido del dueño). Mayoristas: por día de entrega y luego igual.
    if (palabras.length) return [...filtrados].sort((a, b) => (b.numero || 0) - (a.numero || 0));
    return [...filtrados].sort((a, b) => (tab === "mayoristas" ? String(a.entregaEl).localeCompare(String(b.entregaEl)) : 0) || (b.numero || 0) - (a.numero || 0));
  }, [tab, lista, encontrados, conCamisetas, entregados, palabrasQ, diaVer, hoy, esDeQuien]);

  // ⎋ Escape cierra la foto grande
  useEffect(() => {
    if (!fotoGrande) return undefined;
    const onKey = (ev) => { if (ev.key === "Escape") setFotoGrande(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fotoGrande]);

  if (!user) return <Navigate to="/" replace />;

  return (
    <div className="adm-page em-page">
      <div className="em-wrap">
        <button type="button" className="em-back" onClick={() => navigate("/")}><FaChevronLeft /> Volver</button>
        <input ref={inputPdf} type="file" accept="application/pdf,.pdf" hidden onChange={subirPdf} />
        <header className="em-head">
          <div>
            <span className="em-eyebrow"><FaBoxOpen /> Alistado de pedidos</span>
            <h1 className="em-title">Empaque</h1>
            <p className="em-sub">
              {esHoy
                ? <>Lo de hoy: lo que entró desde el cierre {nombreAnterior} ({horaBonita(horaAyer)}) {cerrado ? `hasta las ${horaBonita(horaHoy)}` : "hasta ahora"}. Marcá cada camiseta cuando ya esté en el paquete.</>
                : <>Lo del {diaBonito(diaVer)}: lo que entró del cierre {nombreAnterior} ({horaBonita(horaAyer)}) al cierre del {diaBonito(diaCierre)} ({horaBonita(horaDe(diaCierre))}).</>}
            </p>
          </div>
          <div className="em-head-btns">
            {/* ⏰ Hora de cierre de hoy (solo Johan o el súper usuario: solo hoy o la de siempre) */}
            <button type="button" className={`em-hora ${cerrado ? "is-cerrado" : ""}`}
              title={puedeHora ? "Cambiar la hora de cierre" : "Hora de cierre de hoy"}
              onClick={() => (puedeHora ? setEditHora({ hora: horaHoy, soloHoy: true })
                : toastHOT(hoyCierra ? `Hoy se cierra a las ${horaBonita(horaHoy)}. Solo Johan o el súper usuario la cambian.` : `Hoy no hay cierre: el próximo es el ${diaBonito(proximo)} a las ${horaBonita(horaDe(proximo))}.`, { icon: "⏰" }))}>
              {cerrado ? <FaLock /> : <FaClock />}
              {hoyCierra
                ? <span><small>{cerrado ? "Cerrado desde" : "Cierra hoy"}</small><b>{horaBonita(horaHoy)}</b></span>
                : <span><small>Hoy sin cierre · cierra</small><b>{diaBonito(proximo)} {horaBonita(horaDe(proximo))}</b></span>}
              {puedeHora && <FaPen className="em-hora-pen" aria-hidden="true" />}
            </button>
            <button type="button" className="em-icon-btn" onClick={cargar} title="Actualizar"><FaSyncAlt /></button>
          </div>
        </header>

        {/* 🗓️ DÍA QUE SE VE (de cierre a cierre) */}
        <div className="em-dia">
          <button type="button" className="em-dia-flecha" aria-label="Día anterior" onClick={() => setDia(ymdMas(diaVer, -1))}><FaChevronLeft /></button>
          <label className={`em-dia-txt ${esHoy ? "is-hoy" : ""}`}>
            <small>{esHoy ? "Hoy" : diaVer === ymdMas(hoy, -1) ? "Ayer" : diaVer === ymdMas(hoy, 1) ? "Mañana" : diaVer < hoy ? "Día pasado" : "Próximo"}</small>
            <b><FaCalendarAlt /> {diaBonito(diaVer)}</b>
            <input type="date" aria-label="Escoger día" value={diaVer} max={ymdMas(hoy, 14)}
              onChange={(ev) => ev.target.value && setDia(ev.target.value === hoy ? null : ev.target.value)} />
          </label>
          <button type="button" className="em-dia-flecha" aria-label="Día siguiente" disabled={diaVer >= ymdMas(hoy, 14)} onClick={() => { const d = ymdMas(diaVer, 1); setDia(d === hoy ? null : d); }}><FaChevronRight /></button>
          {!esHoy && <button type="button" className="em-dia-hoy" onClick={() => setDia(null)}>Volver a hoy</button>}
          {actualizando && !cargando && <span className="em-dia-cargando"><FaSyncAlt className="animate-spin" /> Actualizando…</span>}
        </div>

        {/* 🧑‍🔧 EMPACADOR */}
        <div className="em-quien" role="tablist" aria-label="Empacador">
          {[{ v: "todos", t: "Todos" }, ...empacadores.map((n) => ({ v: n, t: n })), ...(conteoQuien.sin || filtroQuien === "sin" ? [{ v: "sin", t: "Sin asignar" }] : [])].map((o) => (
            <button key={o.v} type="button" role="tab" aria-selected={filtroQuien === o.v}
              className={`em-quien-btn ${filtroQuien === o.v ? "is-on" : ""} ${o.v === "sin" && conteoQuien.sin ? "is-alerta" : ""}`}
              onClick={() => setQuien(o.v)}>
              {o.v !== "todos" && o.v !== "sin" && <FaUserCheck />} {o.t} <span>{conteoQuien[o.v] || 0}</span>
            </button>
          ))}
        </div>

        {/* 🙋 EMPLEADO que creó el empaque (se combina con empacador y entrega) */}
        <label className={`em-creador ${creador !== "todos" ? "is-on" : ""}`}>
          <FaUserCheck />
          <span>Creado por</span>
          <select value={creador} onChange={(ev) => setCreador(ev.target.value)} aria-label="Filtrar por empleado que creó el empaque">
            <option value="todos">Todos los empleados</option>
            {creadores.lista.map((c) => <option key={c.nombre} value={c.nombre}>{c.nombre} ({c.n})</option>)}
            {(creadores.sin > 0 || creador === "sin") && <option value="sin">Sin nombre ({creadores.sin})</option>}
          </select>
        </label>

        {/* 🚚 ENTREGA (se combina con el empacador) */}
        <div className="em-quien is-via" role="tablist" aria-label="Entrega">
          {VIAS.filter((o) => o.v !== "sin" || conteoVia.sin || via === "sin").map((o) => (
            <button key={o.v} type="button" role="tab" aria-selected={via === o.v}
              className={`em-quien-btn ${via === o.v ? "is-on" : ""}`}
              onClick={() => setVia(o.v)}>
              {o.icon} {o.t} <span>{conteoVia[o.v] || 0}</span>
            </button>
          ))}
        </div>

        {/* 🧑‍🔧 Empaques de antes del reparto por turnos: se reparten de una vez */}
        {conteoQuien.sin > 0 && puedeEditar && (
          <button type="button" className="em-alerta is-repartir" onClick={async () => {
            try {
              const r = await api("/repartir", { method: "POST" });
              toastHOT.success(`${r.repartidos} ${r.repartidos === 1 ? "empaque repartido" : "empaques repartidos"} entre ${empacadores.join(" y ")}`);
              cargar();
            } catch (err) { toastHOT.error(err.message); }
          }}>
            <FaUserCheck /> {conteoQuien.sin === 1 ? "Hay 1 empaque sin empacador" : `Hay ${conteoQuien.sin} empaques sin empacador`}. Tocá aquí para repartirlos entre {empacadores.join(" y ")}.
          </button>
        )}

        {!puedeEditar && (
          <div className="em-cerrado is-futuro">
            <FaEye />
            <span><b>Solo para ver.</b> Los checks y el empacador los cambian Ulises, Johan, Jairo, Dylan o el súper usuario. La guía en PDF sí la podés subir.</span>
          </div>
        )}

        {/* 📅 Fin de semana: hoy no cierra, se empaca lo que haya y la tanda sigue hasta el próximo cierre */}
        {esHoy && !hoyCierra && (
          <div className="em-cerrado is-futuro">
            <FaCalendarAlt />
            <span>
              <b>Hoy no hay cierre.</b> Se empaca lo que haya: la tanda que abrió el {diaBonito(diaAnterior)} a las {horaBonita(horaAyer)} sigue abierta hasta el {diaBonito(proximo)} a las {horaBonita(horaDe(proximo))}.
            </span>
          </div>
        )}

        {esHoy && cerrado && (
          <div className="em-cerrado">
            <FaLock />
            <span>
              <b>Cerrado a las {horaBonita(horaHoy)}.</b> Ya no se puede cambiar nada; solo se ve lo que entró antes del cierre.
              {despues > 0 && ` ${despues} ${despues === 1 ? "camiseta entró" : "camisetas entraron"} después: salen mañana.`}
            </span>
          </div>
        )}
        {!esHoy && (
          <div className={`em-cerrado ${diaCerrado ? "" : "is-futuro"}`}>
            {diaCerrado ? <FaLock /> : <FaCalendarAlt />}
            <span>
              {diaCerrado
                ? <><b>Viendo el {diaBonito(diaVer)}</b> (ya cerró): todo lo que entró en esa tanda, alistado o no.</>
                : <><b>Viendo el {diaBonito(diaVer)}</b>: lo que ya entró para ese día (después del cierre de hoy{diaVer > ymdMas(hoy, 1) ? " y mayoristas de ese día" : ""}).</>}
            </span>
          </div>
        )}

        {/* ⚠️ Camisetas de mis empaques que no se encontraron (alerta de las burbujas) */}
        {misNoEncontradas.length > 0 && (
          <div className="em-alerta is-noencontrada">
            <FaExclamationTriangle />
            <span>
              <b>{misNoEncontradas.length === 1 ? "1 camiseta de tus empaques no se encontró" : `${misNoEncontradas.length} camisetas de tus empaques no se encontraron`}:</b>
              {misNoEncontradas.map(({ e, it }) => (
                <span key={`${e._id}-${it._id}`} className="em-noenc-fila">
                  #{e.numero} · {e.cliente} — {it.camiseta}{it.talla ? ` (${it.talla})` : ""}{it.ubicacion ? ` · ${it.ubicacion}` : ""}{it.noEncontrada?.por ? ` · avisó ${it.noEncontrada.por}` : ""}
                  <button type="button" className="em-mini" onClick={() => alertar({ ...it, empaque: e }, false)}>Ya lo resolví</button>
                </span>
              ))}
            </span>
          </div>
        )}

        {conteos.cambios > 0 && tab !== "cambios" && (
          <button type="button" className="em-alerta" onClick={() => setTab("cambios")}>
            <FaExclamationTriangle /> {conteos.cambios === 1 ? "1 empaque cambió" : `${conteos.cambios} empaques cambiaron`} después de empezar a alistarlos (camisetas nuevas o que hay que sacar). Ver
          </button>
        )}

        <div className="em-tools">
          <div className="em-search">
            <FaSearch />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar cliente, #, camiseta…" />
            {q && <button type="button" onClick={() => setQ("")} aria-label="Limpiar"><FaTimes /></button>}
          </div>
          {/* 📱 En celular las pestañas son una barra flotante abajo (como en Pedidos) */}
          {buscandoTodo && (
            <p className="em-busca-todo">🔎 Buscando en <b>todos los días y todas las pestañas</b>{via !== "todas" || quien !== "todos" || creador !== "todos" ? " (con los filtros de arriba)" : ""}, del más nuevo al más viejo · {visibles.length} {visibles.length === 1 ? "empaque" : "empaques"}{buscandoServidor ? " · buscando en todos…" : ""}</p>
          )}
          <div className="em-tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.v} type="button" role="tab" aria-selected={tab === t.v} style={{ "--c": t.c }}
                className={`em-tab ${tab === t.v ? "is-on" : ""} ${t.v === "cambios" && conteos.cambios ? "is-red" : ""} ${conteos[t.v] ? "" : "is-zero"}`}
                onClick={() => { setTab(t.v); if (window.matchMedia("(max-width: 639px)").matches) window.scrollTo({ top: 0, behavior: "smooth" }); }}>
                <t.icon className="em-tab-icon" aria-hidden="true" />
                <em className="em-tab-label">{t.t}</em><em className="em-tab-short">{t.corto}</em>
                <span>{conteos[t.v] || 0}</span>
              </button>
            ))}
          </div>
        </div>

        {/* ⏳ Igual que Comisiones: tapa la pantalla mientras llega la lista (o la búsqueda) para no tocar algo viejo */}
        {(cargaVisible || cargando) && <LogoLoader mensaje="Cargando empaques…" detalle="Trayendo lo último. Un momento." />}
        {!cargaVisible && !cargando && buscandoServidor && <LogoLoader mensaje="Buscando…" detalle="Buscando en todos los empaques abiertos." />}
        {cargando ? (
          <div className="em-vacio"><span className="md-spinner is-dark" /> Cargando…</div>
        ) : !visibles.length ? (
          <div className="em-vacio">
            <FaBoxOpen />
            <b>{q ? "Nada con esa búsqueda" : tab === "entregados" ? "Sin entregados recientes" : "No hay nada por alistar"}</b>
            <small>Al registrar una venta, dejá prendido "Mandar a empaque" y aparece aquí.</small>
          </div>
        ) : (
          <div className="em-grid">
            {visibles.map((e) => {
              const r = e.resumen || {};
              const est = ESTADO[r.estado] || ESTADO.por_alistar;
              const abierto = e.estado === "Abierto";
              return (
                <article key={e._id} className={`em-card ${est.c} ${tieneCambios(e) && abierto ? "has-cambios" : ""}`}>
                  <div className="em-card-head">
                    <div className="em-card-main">
                      <span className="em-num">#{e.numero}</span>
                      <h2 className="em-cliente">{e.cliente}</h2>
                      {/* 🌐 Venta de la tienda online: el check también queda en /ventas-web */}
                      {e.web?.ordenId && (
                        <span className="em-web" title="Venta de la tienda online: lo que se aliste acá también sale alistado en Ventas web">
                          🌐 WEB · {e.web.orderNumber}
                        </span>
                      )}
                      {e.entregaEl && (
                        <button type="button" className={`em-mayorista ${e.entregaEl <= hoy ? "is-hoy" : ""}`} title="Cambiar el día de entrega" disabled={!puedeEditar}
                          onClick={() => setEditDia({ empaque: e, fecha: esSinFecha(e.entregaEl) ? "" : e.entregaEl, sinFecha: esSinFecha(e.entregaEl) })}>
                          <FaCalendarAlt /> Mayorista · {esSinFecha(e.entregaEl) ? "sin fecha" : e.entregaEl === hoy ? "se entrega hoy" : e.entregaEl < hoy ? `era el ${diaBonito(e.entregaEl)}` : `entrega ${diaBonito(e.entregaEl)}`}
                        </button>
                      )}
                      {/* 🔖 Apartado de una vendedora mayorista (camisetas guardadas hasta que llegue su pedido) */}
                      {e.apartado && <span className="em-apartado">🔖 Apartado {e.apartado}</span>}
                      {/* 🚚 Guía / entrega (la guía se hace en /guias y se pega con 📦, o se sube el PDF que hizo otra persona) */}
                      {e.guia?.numero ? (
                        <span className="em-guia-fila">
                          <span className="em-entrega is-guia"><FaTruck /> {e.guia.tipo} · {e.guia.numero}</span>
                          {e.guia.pdf?.id && (
                            <button type="button" className="em-guia-pdf" title={`Abrir la guía en PDF (${e.guia.pdf.nombre || "guia.pdf"})`} onClick={async () => { if (await abrirGuiaPdf(e)) marcarImpresa(e); }}>
                              <FaFilePdf /> PDF
                            </button>
                          )}
                          {/* ✕ Desasignar la guía (solo quien mandó el empaque o el súper): si se pegó la que no era. La guía sigue en /guias */}
                          {abierto && (isSuperUser || esMio(e)) && (
                            sacando === `guia-${e._id}` ? (
                              <span className="em-confirm">
                                <button type="button" className="em-mini is-red" onClick={() => { setSacando(""); accion(() => api(`/${e._id}/guia`, { method: "DELETE" }), `Guía ${e.guia.numero} quitada del #${e.numero}`); }}>Quitar guía</button>
                                <button type="button" className="em-mini" onClick={() => setSacando("")}>No</button>
                              </span>
                            ) : (
                              <button type="button" className="em-x" title={e.guia.pdf?.id ? "Quitar la guía PDF (si se subió la que no era)" : "Quitar esta guía del empaque (si se asignó la que no era). La guía sigue en /guias."} onClick={() => setSacando(`guia-${e._id}`)}><FaTimes /></button>
                            )
                          )}
                          {(e.guia.datos || e.guia.conDatos) && (
                            <button type="button" className="em-guia-pdf" title="Descargar el PDF de la guía para imprimirlo" onClick={async () => { if (await imprimirGuia(e)) marcarImpresa(e); }}>
                              <FaPrint /> PDF
                            </button>
                          )}
                          {/* ✏️ La editaron en /guias después de pegarla: el PDF ya trae lo nuevo, hay que imprimirla otra vez */}
                          {e.guia.editada?.at && !e.guia.impresa?.at && (
                            <span className="em-guia-editada" title={`Editada por ${e.guia.editada.por || "—"} · ${fechaHora(e.guia.editada.at)}`}>
                              ✏️ Guía editada ({e.guia.editada.texto}) · imprimila de nuevo
                            </span>
                          )}
                          {/* 🖨️ Ya se imprimió: quién y cuándo (tocarla para desmarcar) */}
                          {e.guia.impresa?.at && (
                            sacando === `imp-${e._id}` ? (
                              <span className="em-confirm">
                                <button type="button" className="em-mini is-red" onClick={() => { setSacando(""); marcarImpresa(e, false); }}>Desmarcar</button>
                                <button type="button" className="em-mini" onClick={() => setSacando("")}>No</button>
                              </span>
                            ) : (
                              <button type="button" className="em-impresa" title={`Impresa por ${impresaTxt(e.guia.impresa)} (tocá para desmarcar)`} onClick={() => setSacando(`imp-${e._id}`)}>
                                <FaCheck /> Impresa · {impresaTxt(e.guia.impresa)}
                              </button>
                            )
                          )}
                        </span>
                      ) :  e.entrega === "tienda" ? (
                        <span className="em-entrega is-tienda"><FaStore /> Recoge en tienda</span>
                      ) : e.entrega ? (
                        <span className="em-entrega is-falta"><FaTruck /> {ENTREGA_TXT[e.entrega]} · falta la guía</span>
                      ) : null}
                      {/* 🚚 Cambiar la entrega (si se escogió mal): quien mandó el empaque o el súper */}
                      {abierto && (isSuperUser || esMio(e)) && (
                        cambiaEntrega === e._id ? (
                          <div className="em-cambia-entrega">
                            {[["mensajero", "Mensajero"], ["correos", "Correos"], ["tienda", "Tienda"], ["", "Sin definir"]].map(([val, txt]) => (
                              <button key={val || "sin"} type="button" className={`em-mini ${(e.entrega || "") === val ? "is-on" : ""}`}
                                onClick={() => { setCambiaEntrega(""); if ((e.entrega || "") !== val) accion(() => api(`/${e._id}/entrega`, { method: "PUT", body: { entrega: val } }), `#${e.numero}: entrega cambiada a ${txt}`); }}>
                                {txt}
                              </button>
                            ))}
                            <button type="button" className="em-mini" onClick={() => setCambiaEntrega("")}>No</button>
                            {e.guia?.numero && <small className="em-cambia-aviso">Si cambiás a otro tipo, se quita la guía {e.guia.numero} (sigue en /guias).</small>}
                          </div>
                        ) : (
                          <button type="button" className="em-cambiar" onClick={() => setCambiaEntrega(e._id)}><FaPen /> Cambiar entrega</button>
                        )
                      )}
                      {/* 📄 Sin guía: subir el PDF que hizo otra persona */}
                      {!e.guia?.numero && e.entrega !== "tienda" && abierto && (
                        <button type="button" className="em-guia-pdf" title="Subir la guía en PDF que hizo otra persona" onClick={() => pedirPdf(e)}>
                          <FaFilePdf /> Subir guía PDF
                        </button>
                      )}
                    </div>
                    <span className={`em-pill ${est.c}`}>
                      {est.t}{r.estado !== "entregado" && r.total ? ` ${r.alistadas}/${r.total}` : ""}
                    </span>
                  </div>

                  {/* 🧑‍🔧 Quién lo empaca (se asigna solo por turnos; tocar el otro se la pasa) */}
                  {abierto && (
                    <div className="em-asignar" role="group" aria-label="Empacador">
                      <small>Empaca</small>
                      {empacadores.map((n) => {
                        const on = sinTildes(e.empacador) === sinTildes(n);
                        return (
                          <button key={n} type="button" aria-pressed={on} className={`em-asignar-btn ${on ? "is-on" : ""}`} disabled={!puedeEditar} onClick={() => asignar(e, n)}>
                            {on && <FaCheck />} {n}
                          </button>
                        );
                      })}
                      {!e.empacador && <em className="em-asignar-falta">sin asignar</em>}
                    </div>
                  )}

                  {r.total > 0 && abierto && (
                    <div className="em-bar" aria-hidden="true"><i style={{ width: `${Math.round((r.alistadas / r.total) * 100)}%` }} /></div>
                  )}

                  <ul className="em-items">
                    {e.items.map((it) => {
                      const anulada = Boolean(it.anulada?.at);
                      const quitar = anulada && it.alistado?.at && !it.quitada?.at;
                      return (
                        <li key={it._id} className={`${it.alistado?.at && !anulada ? "is-alistado" : ""} ${anulada ? "is-anulada" : ""} ${it.nueva && !it.alistado?.at && !anulada ? "is-nueva" : ""}`}>
                          {anulada ? (
                            <span className="em-tick is-x" title="Venta anulada"><FaTimes /></span>
                          ) : (
                            <button type="button" className={`em-tick ${it.alistado?.at ? "is-on" : ""}`} disabled={!abierto || !puedeEditar}
                              aria-pressed={Boolean(it.alistado?.at)} title={it.alistado?.at ? "Quitar check" : "Ya la alisté"} onClick={() => alistar(e, it)}>
                              <FaCheck />
                            </button>
                          )}
                          {it.imagen ? (
                            <button type="button" className="em-thumb is-zoom" title="Ver foto grande" onClick={() => setFotoGrande({ src: cldGrande(it.imagen), titulo: `${it.camiseta}${it.talla ? ` · Talla ${it.talla}` : ""}` })}>
                              <img src={cldThumb(it.imagen)} alt={it.camiseta} loading="lazy" />
                            </button>
                          ) : <span className="em-thumb" />}
                          <span className="em-item-info">
                            <strong>{it.camiseta}</strong>
                            <small>
                              {[it.talla && `Talla ${it.talla}`, it.ubicacion, it.dorsal && `👕 ${it.dorsal}`].filter(Boolean).join(" · ")}
                            </small>
                            {it.atrasada && <em className="em-tag is-atrasada">ATRASADA · entró {fechaHora(it.agregadoAt)}</em>}
                            {it.nueva && !it.alistado?.at && !anulada && <em className="em-tag is-nueva">NUEVA · {fechaHora(it.agregadoAt)}{it.vendedor ? ` · ${it.vendedor}` : ""}</em>}
                            {it.cambioDe && !anulada && <em className="em-tag is-cambio">🔁 CAMBIO · no estaba {it.cambioDe}</em>}
                            {it.noEncontrada?.at && !it.alistado?.at && !anulada && <em className="em-tag is-noenc">⚠️ NO SE ENCONTRÓ · {it.noEncontrada.por || ""} · {fechaHora(it.noEncontrada.at)}</em>}
                            {quitar && <em className="em-tag is-quitar">QUITAR DEL PAQUETE · {it.sacada ? "la sacaron del pedido" : "venta anulada"}</em>}
                            {anulada && !quitar && <em className="em-tag is-gris">Venta anulada{it.quitada?.at ? " · ya se sacó" : ""}</em>}
                            {it.alistado?.at && !anulada && <small className="em-ok">✓ {it.alistado.por || "Alistada"} · {fechaHora(it.alistado.at)}</small>}
                          </span>
                          {quitar && abierto && puedeEditar && (
                            <button type="button" className="em-mini is-red" onClick={() => accion(() => api(`/${e._id}/quitada`, { method: "POST", body: { itemId: it._id } }), "Listo, ya no está en el paquete")}>Ya la saqué</button>
                          )}
                          {!anulada && abierto && puedeEditar && (isSuperUser || !diaCerrado || (e.entregaEl && e.entregaEl > hoy)) && ( /* 👑 el súper saca aunque haya pasado el cierre */
                            sacando === it._id ? (
                              <span className="em-confirm">
                                <button type="button" className="em-mini is-red" onClick={() => { setSacando(""); accion(() => api(`/${e._id}/items/${it._id}`, { method: "DELETE" }), "Camiseta sacada del empaque (la venta sigue igual)"); }}>Sacar</button>
                                <button type="button" className="em-mini" onClick={() => setSacando("")}>No</button>
                              </span>
                            ) : (
                              <button type="button" className="em-x" title="Sacar del empaque (no anula la venta)" onClick={() => setSacando(it._id)}><FaTimes /></button>
                            )
                          )}
                        </li>
                      );
                    })}
                  </ul>

                  {/* 📝 Observación: se puede poner o cambiar después de la venta (quien mandó el empaque o el súper) */}
                  {(e.nota || (abierto && (isSuperUser || esMio(e)))) && (
                    <div className={`em-nota ${e.nota ? "" : "is-vacia"}`}>
                      {e.nota && <p><b>Observación:</b> {e.nota}</p>}
                      {abierto && (isSuperUser || esMio(e)) && (
                        <button type="button" className="em-cambiar" onClick={() => setEditar({ ...e, notaAntes: e.nota || "" })}>
                          <FaPen /> {e.nota ? "Editar observación" : "Agregar observación"}
                        </button>
                      )}
                    </div>
                  )}

                  {/* 👈 Sin Datos, Copiar ni Historial. "Entregado" solo en los mayoristas (los normales se van solos al día siguiente); borrar: súper usuario */}
                  {(isSuperUser || (e.entregaEl && (puedeEditar || esMio(e)))) && (
                    <div className="em-actions">
                      {/* 📦 Mayorista sin fecha (o de otro día): el día que lo pide se manda a empacar → entra a Por alistar de hoy.
                          También lo puede hacer quien lo mandó (creadoPor), aunque no edite empaques. */}
                      {e.entregaEl > hoy && abierto && (puedeEditar || esMio(e)) && (
                        <button type="button" className="em-btn is-empacar"
                          onClick={() => accion(() => api(`/${e._id}/empacar-hoy`, { method: "POST" }), `#${e.numero} se entrega hoy`)}>
                          <FaBoxOpen /> Se entrega hoy
                        </button>
                      )}
                      {/* ↩️ Se tocó "Se entrega hoy" por error (o al final no sale hoy): vuelve al día que tenía, o queda sin fecha */}
                      {e.entregaEl && e.entregaEl <= hoy && abierto && (puedeEditar || esMio(e)) && (
                        <button type="button" className="em-btn is-no-hoy"
                          onClick={() => accion(() => api(`/${e._id}/no-empacar-hoy`, { method: "POST" }), `#${e.numero} ya no se entrega hoy`)}>
                          <FaUndo /> Ya no se entrega hoy
                        </button>
                      )}
                      {e.entregaEl && abierto && puedeEditar && (
                        <button type="button" className="em-btn is-entregar"
                          onClick={() => accion(() => api(`/${e._id}/entregar`, { method: "POST", body: { entregado: true } }), `#${e.numero} entregado`)}>
                          <FaCheck /> Entregado
                        </button>
                      )}
                      {isSuperUser && <button type="button" className="em-btn is-ghost-red" title="Eliminar empaque" onClick={() => setEditar({ ...e, borrar: true })}><FaTrashAlt /></button>}
                    </div>
                  )}
                  <small className="em-foot">
                    {abierto ? `Último cambio ${fechaHora(e.cambioAt)}` : `Entregado por ${e.entregado?.por || "—"} · ${fechaHora(e.entregado?.at)}`}
                    {e.creadoPor ? ` · creado por ${e.creadoPor}` : ""}
                  </small>
                </article>
              );
            })}
          </div>
        )}
        <div className="em-nav-spacer" aria-hidden="true" />
      </div>


      {/* 📝 OBSERVACIÓN DEL EMPAQUE (o confirmar borrado) */}
      {editar && (
        <ModalShell
          size="sm"
          onClose={() => setEditar(null)}
          icon={editar.borrar ? FaTrashAlt : FaPen}
          eyebrow={`Empaque #${editar.numero}`}
          title={editar.borrar ? "Eliminar empaque" : "Observación"}
          subtitle={editar.borrar ? "Solo se borra la tarjeta. Las ventas, el stock y la guía quedan igual." : editar.cliente}
          footer={(close) => (
            <>
              <button type="button" className="md-btn is-ghost" onClick={close}>Cancelar</button>
              {editar.borrar ? (
                <button type="button" className="md-btn is-primary" style={{ background: "#dc2626" }}
                  onClick={async () => {
                    try {
                      await api(`/${editar._id}`, { method: "DELETE" });
                      setLista((p) => p.filter((x) => x._id !== editar._id));
                      setEntregados((p) => p.filter((x) => x._id !== editar._id));
                      toastHOT.success("Empaque eliminado");
                      close();
                    } catch (err) { toastHOT.error(err.message); }
                  }}>Eliminar</button>
              ) : (
                <button type="button" className="md-btn is-primary"
                  onClick={async () => {
                    const ok = await accion(() => api(`/${editar._id}/nota`, { method: "PUT", body: { nota: editar.nota || "", notaAntes: editar.notaAntes } }), `#${editar.numero}: observación guardada`);
                    if (ok) close();
                  }}><FaCheck /> Guardar</button>
              )}
            </>
          )}
        >
          {!editar.borrar && (
              <label className="md-field">
                <span className="md-label">Observación</span>
                <textarea className="md-input" rows={4} style={{ height: "auto", minHeight: 110, paddingTop: 12 }} maxLength={500} autoFocus value={editar.nota || ""} onChange={(ev) => setEditar((s) => ({ ...s, nota: ev.target.value }))} placeholder="Ej: envolver para regalo" />
              </label>
          )}
        </ModalShell>
      )}


      {/* 🏬 BURBUJAS: lo que hay que traer de Bodega 1, Bodega 2 y Tienda (tanda del día que se ve) */}
      {!cargando && (
        <div className="em-bodegas">
          {["Bodega 1", "Bodega 2", "Tienda"].map((b) => (
            <button key={b} type="button" className={`em-b2 ${b === "Bodega 1" ? "is-b1" : b === "Tienda" ? "is-tienda" : ""} ${faltanTraer(b) ? "" : "is-zero"}`} onClick={() => setVerBodega(b)} title={`Traer de ${b}`}>
              {b === "Tienda" ? <FaStore /> : <FaWarehouse />}
              <span className="em-b2-txt">{b}</span>
              <i className="em-b2-num" aria-hidden="true">{b === "Tienda" ? "T" : b.slice(-1)}</i>
              <b>{faltanTraer(b)}</b>
            </button>
          ))}
        </div>
      )}

      {verBodega && (
        <ModalShell size="sm" onClose={() => setVerBodega("")} icon={verBodega === "Tienda" ? FaStore : FaWarehouse} eyebrow={`Empaque · ${esHoy ? "hoy" : diaBonito(diaVer)}`} title={`Traer de ${verBodega}`}
          subtitle={traerDe[verBodega].length
            ? `${traerDe[verBodega].length} ${traerDe[verBodega].length === 1 ? "camiseta" : "camisetas"} sin alistar · ${faltanTraer(verBodega) ? `faltan traer ${faltanTraer(verBodega)}` : "ya se trajo todo"}${diaCerrado ? " (antes del cierre)" : ""}${filtroQuien !== "todos" ? ` · ${filtroQuien === "sin" ? "sin asignar" : filtroQuien}` : ""}${via !== "todas" ? ` · ${VIAS.find((o) => o.v === via)?.t}` : ""}${creador !== "todos" ? ` · creado por ${creador === "sin" ? "—" : creador}` : ""}`
            : `No hay nada pendiente de ${verBodega}.`}>
          <ul className="em-b2-lista">
            {traerDe[verBodega].map((it) => (
              <li key={`${it.empaque._id}-${it._id}`} className={it.noEncontrada?.at ? "is-noencontrada" : it.traida?.at ? "is-traida" : ""}>
                {it.imagen ? (
                  <button type="button" className="em-thumb is-zoom" title="Ver foto grande"
                    onClick={() => setFotoGrande({ src: cldGrande(it.imagen), titulo: `${it.camiseta}${it.talla ? ` · Talla ${it.talla}` : ""}` })}>
                    <img src={cldThumb(it.imagen)} alt={it.camiseta} loading="lazy" />
                  </button>
                ) : <span className="em-thumb" />}
                <span className="em-item-info">
                  <strong>{it.camiseta}</strong>
                  <small>{[it.talla && `Talla ${it.talla}`, it.dorsal && `👕 ${it.dorsal}`].filter(Boolean).join(" · ")}</small>
                  <small className="em-b2-cliente">#{it.empaque.numero} · {it.empaque.cliente}{it.empaque.empacador ? ` · ${it.empaque.empacador}` : ""}</small>
                  {(it.empaque.creadoPor || it.agregadoAt) && (
                    <small className="em-b2-creado">
                      {it.empaque.creadoPor ? `Creado por ${it.empaque.creadoPor}` : ""}
                      {it.agregadoAt && <span className="em-b2-hora">{it.empaque.creadoPor ? " · " : ""}🕒 {horaAgregada(it.agregadoAt, hoy)}</span>}
                    </small>
                  )}
                  {it.empaque.entregaEl && <small className="em-b2-mayorista">🗓️ Mayorista · {esSinFecha(it.empaque.entregaEl) ? "sin fecha" : it.empaque.entregaEl === hoy ? "se entrega hoy" : `entrega ${diaBonito(it.empaque.entregaEl)}`}</small>}
                  {it.traida?.at && <small className="em-b2-traida">✓ Ya se trajo{it.traida.por ? ` · ${it.traida.por}` : ""}</small>}
                  {it.noEncontrada?.at && <small className="em-b2-noenc">⚠️ No se encontró{it.noEncontrada.por ? ` · ${it.noEncontrada.por}` : ""}{it.empaque.web?.ordenId ? " · avisado al súper admin" : it.empaque.creadoPor ? ` · avisado a ${it.empaque.creadoPor}` : ""}</small>}
                </span>
                <button type="button" className={`em-b2-alerta ${it.noEncontrada?.at ? "is-on" : ""}`} onClick={() => alertar(it, !it.noEncontrada?.at)} disabled={!puedeTraer}
                  title={it.noEncontrada?.at ? "Quitar la alerta" : "No se encontró (avisar a quien creó el empaque)"} aria-pressed={!!it.noEncontrada?.at}>
                  <FaExclamationTriangle />
                </button>
                <button type="button" className={`em-b2-check ${it.traida?.at ? "is-on" : ""}`} onClick={() => traer(it)} disabled={!puedeTraer}
                  title={it.traida?.at ? "Quitar \"ya se trajo\"" : "Ya se trajo"} aria-pressed={!!it.traida?.at}>
                  <FaCheck />
                </button>
              </li>
            ))}
          </ul>
        </ModalShell>
      )}

      {/* 🗓️ DÍA DE ENTREGA DEL MAYORISTA */}
      {editDia && (
        <ModalShell size="sm" onClose={() => setEditDia(null)} icon={FaCalendarAlt} eyebrow={`Empaque #${editDia.empaque.numero}`} title="Día de entrega"
          subtitle={`${editDia.empaque.cliente} · mayorista`}
          footer={(close) => (
            <>
              <button type="button" className="md-btn is-ghost" onClick={async () => {
                const ok = await accion(() => api(`/${editDia.empaque._id}`, { method: "PUT", body: { entregaEl: "" } }), "Ya no es mayorista: entra al día normal");
                if (ok) close();
              }}>Quitar mayorista</button>
              <button type="button" className="md-btn is-primary" onClick={async () => {
                if (!editDia.sinFecha && !editDia.fecha) return toastHOT.error("Escogé un día (o “Sin fecha todavía”).");
                const fecha = editDia.sinFecha ? SIN_FECHA : editDia.fecha;
                const ok = await accion(() => api(`/${editDia.empaque._id}`, { method: "PUT", body: { entregaEl: fecha } }), editDia.sinFecha ? "Mayorista sin fecha" : `Se entrega el ${diaBonito(fecha)}`);
                if (ok) close();
              }}><FaCheck /> Guardar</button>
            </>
          )}>
          <div className="md-seg" style={{ "--seg": "#7c3aed" }} role="radiogroup" aria-label="Día de entrega">
            <button type="button" className={`md-seg-btn ${!editDia.sinFecha ? "is-active" : ""}`} onClick={() => setEditDia((d) => ({ ...d, sinFecha: false, fecha: d.fecha || hoy }))}>Con fecha</button>
            <button type="button" className={`md-seg-btn ${editDia.sinFecha ? "is-active" : ""}`} onClick={() => setEditDia((d) => ({ ...d, sinFecha: true }))}>Sin fecha todavía</button>
          </div>
          {!editDia.sinFecha && (
            <label className="md-field">
              <span className="md-label">Día de entrega · {diaBonito(editDia.fecha)}</span>
              <input type="date" className="md-input" value={editDia.fecha} onChange={(ev) => setEditDia((d) => ({ ...d, fecha: ev.target.value }))} />
            </label>
          )}
          <p className="md-hint">{editDia.sinFecha
            ? "Sigue juntando ventas y sale solo en “Mayoristas”. Cuando lo pida, tocá “Se entrega hoy” en la tarjeta."
            : "Hasta ese día sale solo en “Mayoristas”. Ese día entra también a “Por alistar” y le aplica la hora de cierre."}</p>
        </ModalShell>
      )}

      {/* ⏰ HORA DE CIERRE */}
      {editHora && (
        <ModalShell size="sm" onClose={() => setEditHora(null)} icon={FaClock} eyebrow="Empaque" title="Hora de cierre"
          subtitle="Desde esa hora ya no se cambia nada y solo se ve lo que entró antes. Lo que entra después sale al día siguiente."
          footer={(close) => (
            <>
              <button type="button" className="md-btn is-ghost" onClick={close}>Cancelar</button>
              <button type="button" className="md-btn is-primary" onClick={guardarHora}><FaCheck /> Guardar</button>
            </>
          )}>
          <label className="md-field">
            <span className="md-label">Hora</span>
            <input type="time" className="md-input" value={editHora.hora} onChange={(ev) => setEditHora((h) => ({ ...h, hora: ev.target.value }))} />
          </label>
          <div className="md-seg" role="group" aria-label="Para cuándo">
            <button type="button" className={`md-seg-btn ${editHora.soloHoy ? "is-active" : ""}`} onClick={() => setEditHora((h) => ({ ...h, soloHoy: true }))}>Solo hoy</button>
            <button type="button" className={`md-seg-btn ${!editHora.soloHoy ? "is-active" : ""}`} onClick={() => setEditHora((h) => ({ ...h, soloHoy: false }))}>Todos los días</button>
          </div>
          <p className="md-hint">
            Normalmente cierra a las {horaBonita(config?.horaNormal)}{config?.cambiadaHoy ? ` · hoy está cambiada a las ${horaBonita(config.horaCierre)}` : ""}.
            {!hoyCierra && " Hoy es fin de semana y no tiene cierre: si ponés una hora «Solo hoy», hoy sí cierra a esa hora."}
            {" Sábado y domingo no cierran: lo del viernes después del cierre sigue hasta el cierre del lunes."}
          </p>
        </ModalShell>
      )}

      {/* 🔍 FOTO GRANDE */}
      {fotoGrande && createPortal(
        <div className="em-zoom" role="dialog" aria-modal="true" aria-label={fotoGrande.titulo} onClick={() => setFotoGrande(null)}>
          <button type="button" className="em-zoom-x" aria-label="Cerrar" onClick={() => setFotoGrande(null)}><FaTimes /></button>
          <img src={fotoGrande.src} alt={fotoGrande.titulo} onClick={(ev) => ev.stopPropagation()} />
          <p>{fotoGrande.titulo}</p>
        </div>,
        document.body,
      )}
    </div>
  );
}
