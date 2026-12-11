// src/components/EmpaquePage.jsx
// 📦 /empaque — Pedidos por alistar. Cada tarjeta = un cliente con sus camisetas (salen de ventas reales del historial),
// check "ya la alisté" por camiseta, guía (Mensajero o Correos) y estado. Se actualiza en vivo (socket empaqueActualizado).
// Si agregan una camiseta a un empaque que ya se estaba alistando, entra como NUEVA y la tarjeta vuelve a "Alistando";
// si anulan la venta, queda tachada con QUITAR. Si la guía se hizo con otra cantidad de camisetas, avisa para revisar el monto.
// ⚠️ Estilos en index.css (sección "EMPAQUE", clases em-*). Datos: /api/empaques (routes/empaquesRoutes.js).
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Navigate, useNavigate } from "react-router-dom";
import { io } from "socket.io-client";
import { toast as toastHOT } from "react-hot-toast";
import {
  FaBoxOpen, FaSearch, FaSyncAlt, FaCheck, FaRegCopy,
  FaExclamationTriangle, FaPen, FaTrashAlt, FaUndo, FaTimes, FaChevronLeft, FaClock, FaLock, FaWarehouse, FaCalendarAlt,
} from "react-icons/fa";
import { API_BASE, getToken } from "../authFetch";
import { cldThumb } from "../cart/useCart";
import ModalShell from "./ModalShell";
import { diaBonito } from "../utils/empaque";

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
const enTab = (e, tab, hoy) => {
  if (tab === "mayoristas") return Boolean(e.entregaEl);
  if (e.entregaEl && e.entregaEl > hoy) return false; // todavía no es su día
  if (tab === "cambios") return tieneCambios(e);
  const est = e.resumen?.estado;
  if (tab === "por_alistar") return est === "por_alistar" || est === "alistando";
  return est === tab;
};

const fechaHora = (d) => (d ? new Date(d).toLocaleString("es-CR", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : "");
// 🔍 Foto grande (Cloudinary con ancho fijo, nunca la original)
const cldGrande = (url) => (url && url.includes("res.cloudinary.com") ? url.replace(/\/upload\/(?!.*(f_auto|q_auto|w_|h_))/, "/upload/f_auto,q_auto:eco,c_limit,w_1000/") : url);
const tieneCambios = (e) => e.resumen?.nuevas > 0;
// 👕 Solo lo que se va a mandar: las camisetas de ventas anuladas no se muestran nunca
const activos = (e) => (e.items || []).filter((i) => !i.anulada?.at);

// ⏰ HORA DE CIERRE (Costa Rica, UTC-6). Pasada la hora: solo se ve lo que entró antes y ya no se cambia nada.
const HORA_DEFAULT = "15:00";
const ymdCR = (d = new Date()) => new Date(d.getTime() - 6 * 3600000).toISOString().slice(0, 10);
function corteDe(hora, ahora = new Date()) {
  const [h, m] = (/^\d{2}:\d{2}$/.test(hora || "") ? hora : HORA_DEFAULT).split(":").map(Number);
  const cr = new Date(ahora.getTime() - 6 * 3600000);
  const corte = new Date(Date.UTC(cr.getUTCFullYear(), cr.getUTCMonth(), cr.getUTCDate(), h + 6, m));
  return { corte, cerrado: ahora >= corte };
}
const horaBonita = (hora) => {
  const [h, m] = (hora || HORA_DEFAULT).split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "a. m." : "p. m."}`;
};
// 📊 Resumen con solo las camisetas que se ven (mismo cálculo que resumenEmpaque del backend)
function resumenDe(items) {
  const alistadas = items.filter((i) => i.alistado?.at).length;
  const nuevas = items.filter((i) => i.nueva && !i.alistado?.at).length;
  const estado = items.length && alistadas === items.length ? "listo" : alistadas > 0 ? "alistando" : "por_alistar";
  return { total: items.length, alistadas, nuevas, estado };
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

export default function EmpaquePage({ user, isSuperUser }) {
  const navigate = useNavigate();
  const [lista, setLista] = useState([]);
  const [entregados, setEntregados] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [tab, setTab] = useState("por_alistar");
  const [q, setQ] = useState("");
  const [editar, setEditar] = useState(null); // empaque en el modal de datos
  const [fotoGrande, setFotoGrande] = useState(null); // { src, titulo }
  const [sacando, setSacando] = useState(""); // itemId esperando confirmación para sacarlo
  const [config, setConfig] = useState(null); // ⏰ { hoy, horaCierre, horaNormal, cambiadaHoy }
  const [editHora, setEditHora] = useState(null); // { hora, soloHoy } modal de la hora
  const [editDia, setEditDia] = useState(null); // 🗓️ { empaque, fecha } cambiar el día de entrega del mayorista
  const [verBodega2, setVerBodega2] = useState(false); // 🏬 modal de lo que hay que traer de Bodega 2
  const [ahora, setAhora] = useState(() => new Date());

  const cargar = useCallback(async () => {
    try {
      const [abiertos, ent, cfg] = await Promise.all([
        api("?vista=abiertos"),
        tab === "entregados" ? api("?vista=entregados") : Promise.resolve(null),
        api("/config").catch(() => null),
      ]);
      setLista(abiertos);
      if (cfg) setConfig(cfg);
      if (ent) setEntregados(ent);
    } catch (e) {
      toastHOT.error(e.message);
    } finally {
      setCargando(false);
    }
  }, [tab]);

  useEffect(() => { if (user) cargar(); }, [user, cargar]);

  // 🔔 En vivo: cualquier cambio de otro dispositivo (venta nueva, check, anulación)
  useEffect(() => {
    if (!user) return undefined;
    const socket = io(API_BASE, { transports: ["websocket", "polling"], auth: { token: getToken() } });
    socket.on("empaqueActualizado", (e) => {
      if (!e?._id) return;
      setLista((prev) => {
        const sin = prev.filter((x) => x._id !== e._id);
        if (e.estado !== "Abierto") return sin;
        const antes = prev.find((x) => x._id === e._id);
        if (!antes) toastHOT(`📦 Empaque nuevo #${e.numero} · ${e.cliente}`, { icon: "📦" });
        else if ((e.resumen?.nuevas || 0) > (antes.resumen?.nuevas || 0)) toastHOT(`🔴 Agregaron camiseta al #${e.numero} · ${e.cliente}`, { duration: 6000 });
        return [e, ...sin].sort((a, b) => new Date(b.cambioAt) - new Date(a.cambioAt));
      });
      setEntregados((prev) => (e.estado === "Entregado" ? [e, ...prev.filter((x) => x._id !== e._id)] : prev.filter((x) => x._id !== e._id)));
    });
    socket.on("empaqueEliminado", ({ _id }) => {
      setLista((prev) => prev.filter((x) => x._id !== _id));
      setEntregados((prev) => prev.filter((x) => x._id !== _id));
    });
    socket.on("empaqueConfig", (cfg) => cfg && setConfig((prev) => ({ ...cfg, puedeEditar: prev?.puedeEditar }))); // ⏰ cambiaron la hora en otro dispositivo
    socket.on("connect", () => cargar()); // al reconectar, por si se perdió algo
    return () => socket.disconnect();
  }, [user, cargar]);

  const reemplazar = (e) => {
    if (!e?._id) return;
    setLista((prev) => (e.estado === "Abierto" ? prev.map((x) => (x._id === e._id ? e : x)).concat(prev.some((x) => x._id === e._id) ? [] : [e]) : prev.filter((x) => x._id !== e._id)));
    setEntregados((prev) => (e.estado === "Entregado" ? [e, ...prev.filter((x) => x._id !== e._id)] : prev.filter((x) => x._id !== e._id)));
  };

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

  // ✅ Check al instante (se devuelve si falla)
  const alistar = async (visto, it) => {
    const e = lista.find((x) => x._id === visto._id) || visto; // el completo (la tarjeta trae solo lo que se ve)
    const listo = !it.alistado?.at;
    reemplazar({ ...e, items: e.items.map((x) => (x._id === it._id ? { ...x, alistado: listo ? { por: user?.username, at: new Date().toISOString() } : undefined } : x)) });
    try {
      reemplazar(await api(`/${e._id}/alistar`, { method: "POST", body: { itemId: it._id, listo } }));
    } catch (err) {
      reemplazar(e);
      toastHOT.error(err.message);
    }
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
  const { corte, cerrado } = useMemo(() => corteDe(horaHoy, ahora), [horaHoy, ahora]);
  // ⏪ Inicio de hoy = cierre de ayer (con la hora que tuvo ayer, aunque haya sido una excepción)
  const horaAyer = config?.horaAyer || config?.horaNormal || HORA_DEFAULT;
  const desde = useMemo(() => corteDe(horaAyer, new Date(ahora.getTime() - 24 * 3600000)).corte, [horaAyer, ahora]);

  // 📦 Lo de hoy va del cierre de ayer al cierre de hoy (antes del cierre, hasta ahora). Sin anuladas.
  //    Lo de días anteriores: si no se alistó (o se alistó hoy) sale como ATRASADA; si se alistó antes, ya no se muestra.
  //    Empaque sin nada que mostrar no sale.
  const { conCamisetas, despues } = useMemo(() => {
    let despues = 0;
    const out = [];
    const hoy = ymdCR(ahora);
    lista.forEach((e) => {
      const items = [];
      // 🗓️ Mayorista: se ve todo lo que acumuló (sin atrasadas); el día de la entrega, pasado el cierre, solo lo de antes
      if (e.entregaEl) {
        activos(e).forEach((i) => {
          if (e.entregaEl === hoy && cerrado && new Date(i.agregadoAt) >= corte) { despues++; return; }
          items.push(i);
        });
        if (items.length) out.push({ ...e, items, resumen: { ...e.resumen, ...resumenDe(items) } });
        return;
      }
      activos(e).forEach((i) => {
        const at = new Date(i.agregadoAt);
        if (cerrado && at >= corte) { despues++; return; } // entró después del cierre: sale mañana
        // atrasada: sigue saliendo mientras no se aliste (y el resto del día si se alistó hoy)
        if (at < desde) { if (!i.alistado?.at || new Date(i.alistado.at) >= desde) items.push({ ...i, atrasada: true }); return; }
        items.push(i);
      });
      if (items.length) out.push({ ...e, items, resumen: { ...e.resumen, ...resumenDe(items) } });
    });
    return { conCamisetas: out, despues };
  }, [lista, cerrado, corte, desde, ahora]);

  // 🏬 Camisetas que hay que traer de Bodega 2 (de lo que se ve y todavía no está alistado)
  const deBodega2 = useMemo(() => conCamisetas.flatMap((e) => e.items
    .filter((i) => i.ubicacion === "Bodega 2" && !i.alistado?.at)
    .map((i) => ({ ...i, empaque: e }))), [conCamisetas]);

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
    const hoy = ymdCR(ahora);
    conCamisetas.forEach((e) => {
      TABS.forEach((t) => { if (enTab(e, t.v, hoy)) c[t.v] = (c[t.v] || 0) + 1; });
    });
    return c;
  }, [conCamisetas, ahora]);

  const visibles = useMemo(() => {
    const base = tab === "entregados" ? entregados : conCamisetas.filter((e) => enTab(e, tab, ymdCR(ahora)));
    const palabras = q.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!palabras.length) return base;
    return base.filter((e) => {
      const t = [`#${e.numero}`, e.cliente, e.nota, ...(e.items || []).flatMap((i) => [i.camiseta, i.talla, i.dorsal, i.vendedor])]
        .join(" ").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
      return palabras.every((p) => t.includes(p));
    });
  }, [tab, conCamisetas, entregados, q, ahora]);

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
        <header className="em-head">
          <div>
            <span className="em-eyebrow"><FaBoxOpen /> Alistado de pedidos</span>
            <h1 className="em-title">Empaque</h1>
            <p className="em-sub">
              Lo de hoy: lo que entró desde el cierre de ayer ({horaBonita(horaAyer)}) {cerrado ? `hasta las ${horaBonita(horaHoy)}` : "hasta ahora"}. Marcá cada camiseta cuando ya esté en el paquete.
            </p>
          </div>
          <div className="em-head-btns">
            {/* ⏰ Hora de cierre de hoy (solo Johan o el súper usuario: solo hoy o la de siempre) */}
            <button type="button" className={`em-hora ${cerrado ? "is-cerrado" : ""}`}
              title={puedeHora ? "Cambiar la hora de cierre" : "Hora de cierre de hoy"}
              onClick={() => (puedeHora ? setEditHora({ hora: horaHoy, soloHoy: true }) : toastHOT(`Hoy se cierra a las ${horaBonita(horaHoy)}. Solo Johan o el súper usuario la cambian.`, { icon: "⏰" }))}>
              {cerrado ? <FaLock /> : <FaClock />}
              <span><small>{cerrado ? "Cerrado desde" : "Cierra hoy"}</small><b>{horaBonita(horaHoy)}</b></span>
              {puedeHora && <FaPen className="em-hora-pen" aria-hidden="true" />}
            </button>
            <button type="button" className="em-icon-btn" onClick={cargar} title="Actualizar"><FaSyncAlt /></button>
          </div>
        </header>

        {cerrado && (
          <div className="em-cerrado">
            <FaLock />
            <span>
              <b>Cerrado a las {horaBonita(horaHoy)}.</b> Ya no se puede cambiar nada; solo se ve lo que entró antes del cierre.
              {despues > 0 && ` ${despues} ${despues === 1 ? "camiseta entró" : "camisetas entraron"} después: salen mañana.`}
            </span>
          </div>
        )}

        {conteos.cambios > 0 && tab !== "cambios" && (
          <button type="button" className="em-alerta" onClick={() => setTab("cambios")}>
            <FaExclamationTriangle /> {conteos.cambios === 1 ? "1 empaque cambió" : `${conteos.cambios} empaques cambiaron`} después de empezar a alistarlos (camisetas nuevas). Ver
          </button>
        )}

        <div className="em-tools">
          <div className="em-search">
            <FaSearch />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar cliente, #, camiseta…" />
            {q && <button type="button" onClick={() => setQ("")} aria-label="Limpiar"><FaTimes /></button>}
          </div>
          {/* 📱 En celular las pestañas son una barra flotante abajo (como en Pedidos) */}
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
                      {e.entregaEl && (
                        <button type="button" className={`em-mayorista ${e.entregaEl <= ymdCR(ahora) ? "is-hoy" : ""}`} title="Cambiar el día de entrega"
                          onClick={() => setEditDia({ empaque: e, fecha: e.entregaEl })}>
                          <FaCalendarAlt /> Mayorista · {e.entregaEl === ymdCR(ahora) ? "se entrega hoy" : e.entregaEl < ymdCR(ahora) ? `era el ${diaBonito(e.entregaEl)}` : `entrega ${diaBonito(e.entregaEl)}`}
                        </button>
                      )}
                    </div>
                    <span className={`em-pill ${est.c}`}>
                      {est.t}{r.estado !== "entregado" && r.total ? ` ${r.alistadas}/${r.total}` : ""}
                    </span>
                  </div>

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
                            <button type="button" className={`em-tick ${it.alistado?.at ? "is-on" : ""}`} disabled={!abierto}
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
                            {quitar && <em className="em-tag is-quitar">QUITAR DEL PAQUETE · venta anulada</em>}
                            {anulada && !quitar && <em className="em-tag is-gris">Venta anulada{it.quitada?.at ? " · ya se sacó" : ""}</em>}
                            {it.alistado?.at && !anulada && <small className="em-ok">✓ {it.alistado.por || "Alistada"} · {fechaHora(it.alistado.at)}</small>}
                          </span>
                          {quitar && abierto && (
                            <button type="button" className="em-mini is-red" onClick={() => accion(() => api(`/${e._id}/quitada`, { method: "POST", body: { itemId: it._id } }), "Listo, ya no está en el paquete")}>Ya la saqué</button>
                          )}
                          {!anulada && abierto && (!cerrado || (e.entregaEl && e.entregaEl > ymdCR(ahora))) && (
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

                  {e.nota && <p className="em-nota"><b>Observación:</b> {e.nota}</p>}

                  {/* 👈 Sin Datos, Copiar ni Historial. "Entregado" solo en los mayoristas (los normales se van solos al día siguiente); borrar: súper usuario */}
                  {(isSuperUser || e.entregaEl) && (
                    <div className="em-actions">
                      {e.entregaEl && abierto && (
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


      {/* ✏️ DATOS DEL EMPAQUE (o confirmar borrado) */}
      {editar && (
        <ModalShell
          size="sm"
          onClose={() => setEditar(null)}
          icon={editar.borrar ? FaTrashAlt : FaPen}
          eyebrow={`Empaque #${editar.numero}`}
          title={editar.borrar ? "Eliminar empaque" : "Datos del empaque"}
          subtitle={editar.borrar ? "Solo se borra la tarjeta. Las ventas, el stock y la guía quedan igual." : "Nombre y observación."}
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
                    const ok = await accion(() => api(`/${editar._id}`, { method: "PUT", body: {
                      cliente: editar.cliente, nota: editar.nota,
                    } }), "Datos guardados");
                    if (ok) close();
                  }}><FaCheck /> Guardar</button>
              )}
            </>
          )}
        >
          {!editar.borrar && (
            <>
              <label className="md-field">
                <span className="md-label">Nombre completo</span>
                <input className="md-input" value={editar.cliente || ""} onChange={(ev) => setEditar((s) => ({ ...s, cliente: ev.target.value }))} />
              </label>
              <label className="md-field">
                <span className="md-label">Observación</span>
                <textarea className="md-input" rows={2} value={editar.nota || ""} onChange={(ev) => setEditar((s) => ({ ...s, nota: ev.target.value }))} placeholder="Ej: envolver para regalo" />
              </label>
            </>
          )}
        </ModalShell>
      )}


      {/* 🏬 BURBUJA: lo que hay que traer de Bodega 2 */}
      {!cargando && (
        <button type="button" className={`em-b2 ${deBodega2.length ? "" : "is-zero"}`} onClick={() => setVerBodega2(true)} title="Traer de Bodega 2">
          <FaWarehouse />
          <span className="em-b2-txt">Bodega 2</span>
          <b>{deBodega2.length}</b>
        </button>
      )}

      {verBodega2 && (
        <ModalShell size="sm" onClose={() => setVerBodega2(false)} icon={FaWarehouse} eyebrow="Empaque" title="Traer de Bodega 2"
          subtitle={deBodega2.length ? `${deBodega2.length} ${deBodega2.length === 1 ? "camiseta" : "camisetas"} sin alistar${cerrado ? " (antes del cierre)" : ""}` : "No hay nada pendiente de Bodega 2."}>
          <ul className="em-b2-lista">
            {deBodega2.map((it) => (
              <li key={`${it.empaque._id}-${it._id}`}>
                {it.imagen ? (
                  <button type="button" className="em-thumb is-zoom" title="Ver foto grande"
                    onClick={() => setFotoGrande({ src: cldGrande(it.imagen), titulo: `${it.camiseta}${it.talla ? ` · Talla ${it.talla}` : ""}` })}>
                    <img src={cldThumb(it.imagen)} alt={it.camiseta} loading="lazy" />
                  </button>
                ) : <span className="em-thumb" />}
                <span className="em-item-info">
                  <strong>{it.camiseta}</strong>
                  <small>{[it.talla && `Talla ${it.talla}`, it.dorsal && `👕 ${it.dorsal}`].filter(Boolean).join(" · ")}</small>
                  <small className="em-b2-cliente">#{it.empaque.numero} · {it.empaque.cliente}</small>
                </span>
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
                if (!editDia.fecha) return toastHOT.error("Escogé un día.");
                const ok = await accion(() => api(`/${editDia.empaque._id}`, { method: "PUT", body: { entregaEl: editDia.fecha } }), `Se entrega el ${diaBonito(editDia.fecha)}`);
                if (ok) close();
              }}><FaCheck /> Guardar</button>
            </>
          )}>
          <label className="md-field">
            <span className="md-label">Día de entrega · {diaBonito(editDia.fecha)}</span>
            <input type="date" className="md-input" value={editDia.fecha} onChange={(ev) => setEditDia((d) => ({ ...d, fecha: ev.target.value }))} />
          </label>
          <p className="md-hint">Hasta ese día sale solo en “Mayoristas”. Ese día entra también a “Por alistar” y le aplica la hora de cierre.</p>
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
