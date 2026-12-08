import { useCallback, useEffect, useRef, useState } from "react";
import { Navigate } from "react-router-dom";
import { toast as toastHOT } from "react-hot-toast";
import {
  FaSearch, FaSyncAlt, FaCheck, FaRegCopy, FaUniversity, FaEnvelope, FaExclamationTriangle, FaInbox,
} from "react-icons/fa";

// 💸 /sinpes — Validación de SINPEs: los correos de BCR ("SINPEMOVIL - Notificación de transacción")
// que Outlook reenvía a un Gmail (etiqueta "sinpes"), para saber si un pago llegó.
// ⚠️ Estilos en index.css (sección "SINPES", clases sp-*; reutiliza vw-* de Ventas web). Datos: /api/sinpes.

const API_BASE = "https://chemas-sport-er-backend.onrender.com";

const hoyCR = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Costa_Rica" });
const haceDias = (n) => new Date(Date.now() - n * 86400000).toLocaleDateString("en-CA", { timeZone: "America/Costa_Rica" });

const RANGOS = [
  { v: "hoy", t: "Hoy", desde: hoyCR, hasta: hoyCR },
  { v: "ayer", t: "Ayer", desde: () => haceDias(1), hasta: () => haceDias(1) },
  { v: "7d", t: "7 días", desde: () => haceDias(6), hasta: hoyCR },
  { v: "mes", t: "Este mes", desde: () => `${hoyCR().slice(0, 7)}-01`, hasta: hoyCR },
  { v: "todo", t: "Todo", desde: () => "", hasta: () => "" },
];
const USADOS = [
  { v: "", t: "Todos" },
  { v: "no", t: "Sin usar" },
  { v: "si", t: "Usados" },
];

const colones = (n) => `₡${Number(n || 0).toLocaleString("de-DE", { maximumFractionDigits: 2 })}`;
const hora = (d) => new Date(d).toLocaleTimeString("es-CR", { timeZone: "America/Costa_Rica", hour: "numeric", minute: "2-digit", hour12: true });
const dia = (d) => new Date(d).toLocaleDateString("es-CR", { timeZone: "America/Costa_Rica", day: "2-digit", month: "short" });
const haceRato = (d) => {
  if (!d) return "nunca";
  const min = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (min < 1) return "hace un momento";
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  return h < 24 ? `hace ${h} h` : dia(d);
};
const esNuevo = (d) => Date.now() - new Date(d).getTime() < 15 * 60 * 1000;

export default function SinpesPage({ isSuperUser, puedeVer = isSuperUser }) {
  const [rango, setRango] = useState("hoy");
  const [usado, setUsado] = useState("");
  const [busqueda, setBusqueda] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ sinpes: [], totales: null, total: 0, paginas: 1 });
  const [cargando, setCargando] = useState(true);
  const [revisando, setRevisando] = useState(false);
  const [estado, setEstado] = useState(null); // estado de la lectura del correo
  const [accion, setAccion] = useState("");
  const pidio = useRef(0);

  // Debounce del buscador
  useEffect(() => {
    const t = setTimeout(() => {
      const nuevo = busqueda.trim();
      setQ((prev) => { if (prev !== nuevo) setPage(1); return nuevo; });
    }, 350);
    return () => clearTimeout(t);
  }, [busqueda]);

  // 🔎 Si busca algo y está en "Hoy", que busque en todo (lo normal es "¿llegó el de fulano?")
  const rangoEfectivo = q && rango === "hoy" ? "todo" : rango;

  const cargar = useCallback(async ({ silencioso = false } = {}) => {
    const n = ++pidio.current;
    if (!silencioso) setCargando(true);
    try {
      const r = RANGOS.find((x) => x.v === rangoEfectivo);
      const params = new URLSearchParams({ page: String(page) });
      if (r.desde()) params.set("desde", r.desde());
      if (r.hasta()) params.set("hasta", r.hasta());
      if (usado) params.set("usado", usado);
      if (q) params.set("q", q);
      const res = await fetch(`${API_BASE}/api/sinpes?${params}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Error");
      if (n === pidio.current) setData(json);
    } catch (e) {
      if (!silencioso) toastHOT.error(e.message || "No se pudieron cargar los SINPEs");
    } finally {
      if (n === pidio.current) setCargando(false);
    }
  }, [rangoEfectivo, usado, q, page]);

  const cargarEstado = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/sinpes/estado`);
      if (res.ok) setEstado(await res.json());
    } catch { /* sin red */ }
  }, []);

  // 🔄 Pedirle al servidor que revise el correo ya (además de la revisión automática cada 3 min)
  const revisarCorreo = useCallback(async ({ silencioso = false } = {}) => {
    setRevisando(true);
    try {
      const res = await fetch(`${API_BASE}/api/sinpes/sincronizar`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "No se pudo leer el correo");
      if (!silencioso && json.conectado) toastHOT.success(json.nuevos ? `${json.nuevos} SINPE nuevo(s)` : "Al día: no hay SINPEs nuevos");
      await Promise.all([cargar({ silencioso: true }), cargarEstado()]);
    } catch (e) {
      if (!silencioso) toastHOT.error(e.message);
      cargarEstado();
    } finally {
      setRevisando(false);
    }
  }, [cargar, cargarEstado]);

  useEffect(() => { if (puedeVer) cargar(); }, [cargar, puedeVer]);

  // Al abrir: estado + revisar el correo; luego cada minuto
  useEffect(() => {
    if (!puedeVer) return;
    cargarEstado();
    revisarCorreo({ silencioso: true });
    const t = setInterval(() => revisarCorreo({ silencioso: true }), 60 * 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [puedeVer]);

  const marcarUsado = async (s) => {
    const listo = !s.usado?.at;
    setAccion(s._id);
    try {
      const res = await fetch(`${API_BASE}/api/sinpes/${s._id}/usado`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ listo }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "No se pudo actualizar");
      setData((d) => ({ ...d, sinpes: d.sinpes.map((x) => (x._id === s._id ? json : x)), totales: d.totales && { ...d.totales, sinUsar: d.totales.sinUsar + (listo ? -1 : 1) } }));
    } catch (e) {
      toastHOT.error(e.message);
    } finally {
      setAccion("");
    }
  };

  const copiar = async (txt) => {
    try { await navigator.clipboard.writeText(txt); toastHOT.success("Referencia copiada"); } catch { /* sin permiso */ }
  };

  if (!puedeVer) return <Navigate to="/" replace />;

  const t = data.totales;
  const lista = data.sinpes;

  return (
    <div className="min-h-screen adm-page vw-page sp-page">
      <div className="vw-wrap">
        {/* ---- Encabezado ---- */}
        <div className="vw-head">
          <div>
            <span className="ct-eyebrow">BCR · SINPE Móvil</span>
            <h1 className="vw-title">Validación de SINPEs</h1>
            {estado?.conectado && (
              <span className="sp-sync">
                <span className={`sp-live ${estado.ultimoError ? "is-bad" : ""}`} />
                {estado.ultimoError ? "Error leyendo el correo" : `Correo revisado ${haceRato(estado.ultimoSync)}`}
              </span>
            )}
          </div>
          <button type="button" className="vw-icon-btn" onClick={() => revisarCorreo()} disabled={revisando} aria-label="Revisar el correo ahora">
            <FaSyncAlt className={revisando || cargando ? "vw-spin" : ""} />
          </button>
        </div>

        {/* ---- Falta configurar el Gmail / error leyendo ---- */}
        {estado && (!estado.configurado || estado.ultimoError) && (
          <div className="sp-connect">
            <div className="sp-connect-ico"><FaEnvelope /></div>
            <div className="sp-connect-body">
              <strong>{!estado.configurado ? "Falta conectar el correo" : "No se pudo leer el correo"}</strong>
              {!estado.configurado ? (
                <p>En Render → Environment faltan <code>SINPES_GMAIL_USER</code> y <code>SINPES_GMAIL_PASS</code> (el Gmail donde Outlook reenvía los SINPE, etiqueta “sinpes”).</p>
              ) : (
                <p className="sp-err"><FaExclamationTriangle /> {estado.ultimoError}</p>
              )}
            </div>
          </div>
        )}

        {/* ---- Buscador ---- */}
        <label className="vw-search sp-search">
          <FaSearch />
          <input value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="¿Llegó? Nombre, monto, motivo, referencia…" />
        </label>

        <div className="vw-filters">
          <div className="vw-seg" role="tablist" aria-label="Rango">
            {RANGOS.map((r) => (
              <button key={r.v} type="button" className={rangoEfectivo === r.v ? "is-active" : ""} onClick={() => { setRango(r.v); setPage(1); }}>{r.t}</button>
            ))}
          </div>
          <div className="vw-seg" role="tablist" aria-label="Usados">
            {USADOS.map((u) => (
              <button key={u.v} type="button" className={usado === u.v ? "is-active" : ""} onClick={() => { setUsado(u.v); setPage(1); }}>{u.t}</button>
            ))}
          </div>
        </div>

        {/* ---- Totales ---- */}
        {t && (
          <div className="vw-kpis sp-kpis">
            <div className="vw-kpi is-main">
              <small>Recibido · {RANGOS.find((r) => r.v === rangoEfectivo)?.t.toLowerCase()}{q ? ` · “${q}”` : ""}</small>
              <strong>{colones(t.monto)}</strong>
            </div>
            <div className="vw-kpi"><small>SINPEs</small><strong>{t.cantidad}</strong></div>
            <div className={`vw-kpi ${t.sinUsar ? "sp-kpi-free" : ""}`}><small>Sin usar</small><strong>{t.sinUsar}</strong></div>
          </div>
        )}

        {/* ---- Lista ---- */}
        {cargando && lista.length === 0 ? (
          <div className="vw-empty"><span className="pr-spinner" /></div>
        ) : lista.length === 0 ? (
          <div className="vw-empty">
            <FaInbox />
            <p>{q ? `No hay ningún SINPE con “${q}”.` : "No hay SINPEs en este rango."}</p>
            {q && <small className="sp-empty-hint">Si el cliente dice que ya pagó, tocá ⟳ para revisar el correo otra vez.</small>}
          </div>
        ) : (
          <div className="sp-table" role="table">
            <div className="sp-row sp-row-head" role="row">
              <span>Fecha</span><span>Cliente</span><span>Banco</span><span>Motivo</span><span className="sp-right">Monto</span><span>Referencia</span><span className="sp-center">Usado</span>
            </div>
            {lista.map((s) => {
              const usadoYa = Boolean(s.usado?.at);
              return (
                <div key={s._id} role="row" className={`sp-row ${usadoYa ? "is-used" : ""} ${esNuevo(s.fecha) ? "is-new" : ""}`}>
                  <span className="sp-when">
                    <b>{hora(s.fecha)}</b>
                    <small>{s.fechaYMD === hoyCR() ? "Hoy" : dia(s.fecha)}</small>
                  </span>
                  <span className="sp-name">
                    {s.nombre || "—"}
                    {esNuevo(s.fecha) && <em className="sp-pill-new">Nuevo</em>}
                    {s.telefono && <small>{s.telefono}</small>}
                  </span>
                  <span className="sp-bank"><FaUniversity /> {s.banco || "—"}</span>
                  <span className="sp-motivo">{s.motivo || <i>Sin motivo</i>}</span>
                  <span className="sp-amount">{colones(s.monto)}</span>
                  <button type="button" className="sp-ref" onClick={() => copiar(s.referencia)} title="Copiar referencia">
                    <span>{s.referencia}</span> <FaRegCopy />
                  </button>
                  <span className="sp-use">
                    <button
                      type="button"
                      className={`vw-tick ${usadoYa ? "is-on" : ""}`}
                      onClick={() => marcarUsado(s)}
                      disabled={accion === s._id}
                      aria-pressed={usadoYa}
                      title={usadoYa ? `Usado por ${s.usado.por} · ${dia(s.usado.at)} ${hora(s.usado.at)} (tocá para quitar)` : "Marcar como usado (ya se aplicó a una venta)"}
                    >
                      <FaCheck />
                    </button>
                    {usadoYa && <small>{s.usado.por}</small>}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {data.paginas > 1 && (
          <div className="vw-pager">
            <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Anterior</button>
            <span>Página {page} de {data.paginas} · {data.total} SINPEs</span>
            <button type="button" disabled={page >= data.paginas} onClick={() => setPage((p) => p + 1)}>Siguiente</button>
          </div>
        )}

        {estado?.configurado && (
          <div className="sp-foot">
            <span><FaEnvelope /> SINPE de BCR reenviados a {estado.cuenta} · etiqueta “sinpes”</span>
          </div>
        )}
      </div>
    </div>
  );
}
