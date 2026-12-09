import { useCallback, useEffect, useRef, useState } from "react";
import { Navigate } from "react-router-dom";
import { toast as toastHOT } from "react-hot-toast";
import {
  FaSearch, FaSyncAlt, FaCheck, FaRegCopy, FaUniversity, FaEnvelope, FaExclamationTriangle, FaInbox, FaCalendarAlt,
} from "react-icons/fa";

// 💸 /sinpes — Validación de SINPEs: los correos de BCR ("SINPEMOVIL - Notificación de transacción")
// que BCR manda directo a un Gmail (etiqueta "sinpes"), para saber si un pago llegó.
// ⚠️ Estilos en index.css (sección "SINPES", clases sp-*; reutiliza vw-* de Ventas web). Datos: /api/sinpes.

const API_BASE = "https://chemas-sport-er-backend.onrender.com";

const hoyCR = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Costa_Rica" });
const haceDias = (n) => new Date(Date.now() - n * 86400000).toLocaleDateString("en-CA", { timeZone: "America/Costa_Rica" });

const DIAS_GUARDADOS = 8; // 👈 el backend guarda solo los últimos 8 días (SINPES_RETENCION_DIAS)
// "2026-12-05" → "viernes 05 dic"
const nombreDia = (ymd) => new Date(`${ymd}T12:00:00-06:00`).toLocaleDateString("es-CR", { timeZone: "America/Costa_Rica", weekday: "long", day: "2-digit", month: "short" });

const colones = (n) => `₡${Number(n || 0).toLocaleString("de-DE", { maximumFractionDigits: 2 })}`;
const hora = (d) => new Date(d).toLocaleTimeString("es-CR", { timeZone: "America/Costa_Rica", hour: "numeric", minute: "2-digit", hour12: true });
const diaCorto = (d) => new Date(d).toLocaleDateString("es-CR", { timeZone: "America/Costa_Rica", day: "2-digit", month: "short" });
const haceRato = (d) => {
  if (!d) return "nunca";
  const min = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (min < 1) return "hace un momento";
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  return h < 24 ? `hace ${h} h` : diaCorto(d);
};
const esNuevo = (d) => Date.now() - new Date(d).getTime() < 3 * 60 * 1000; // 🟢 "Nuevo" solo los primeros 3 min

export default function SinpesPage({ isSuperUser, puedeVer = isSuperUser }) {
  const [dia, setDia] = useState(hoyCR); // 🗓️ día que se ve (Hoy, Ayer o uno del calendario)
  const [busqueda, setBusqueda] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ sinpes: [], total: 0, paginas: 1 });
  const [cargando, setCargando] = useState(true);
  const [revisando, setRevisando] = useState(false);
  const [estado, setEstado] = useState(null); // estado de la lectura del correo
  const pidio = useRef(0);

  // Debounce del buscador
  useEffect(() => {
    const t = setTimeout(() => {
      const nuevo = busqueda.trim();
      setQ((prev) => { if (prev !== nuevo) setPage(1); return nuevo; });
    }, 350);
    return () => clearTimeout(t);
  }, [busqueda]);

  // 🔎 Al buscar se busca en los 8 días guardados, no solo en el día escogido
  const diaEfectivo = q ? "" : dia;

  const cargar = useCallback(async ({ silencioso = false } = {}) => {
    const n = ++pidio.current;
    if (!silencioso) setCargando(true);
    try {
      const params = new URLSearchParams({ page: String(page) });
      if (diaEfectivo) { params.set("desde", diaEfectivo); params.set("hasta", diaEfectivo); }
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
  }, [diaEfectivo, q, page]);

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

  const copiar = async (txt) => {
    try { await navigator.clipboard.writeText(txt); toastHOT.success("Referencia copiada"); } catch { /* sin permiso */ }
  };

  if (!puedeVer) return <Navigate to="/" replace />;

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
                <p>En Render → Environment faltan <code>SINPES_GMAIL_USER</code> y <code>SINPES_GMAIL_PASS</code> (el Gmail donde BCR manda los SINPE).</p>
              ) : (
                <p className="sp-err"><FaExclamationTriangle /> {estado.ultimoError}</p>
              )}
            </div>
          </div>
        )}

        {/* ---- 🚨 Llegó un correo que parecía SINPE pero no lo mandó BCR (últimos 2 días) ---- */}
        {estado?.ultimoRechazo && estado.ultimoRechazoAt && Date.now() - new Date(estado.ultimoRechazoAt).getTime() < 2 * 86400000 && (
          <div className="sp-connect sp-fraude">
            <div className="sp-connect-ico"><FaExclamationTriangle /></div>
            <div className="sp-connect-body">
              <strong>Correo de SINPE falso descartado</strong>
              <p>Llegó {haceRato(estado.ultimoRechazoAt)} un correo que parecía de BCR pero no lo mandó BCR, así que no aparece en la lista. Si alguien dice que pagó con ese SINPE, <b>no entregar nada</b>.</p>
              <p className="sp-err">{estado.ultimoRechazo}</p>
            </div>
          </div>
        )}

        {/* ---- Buscador ---- */}
        <label className="vw-search sp-search">
          <FaSearch />
          <input value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="¿Llegó? Nombre, monto, motivo, referencia…" />
        </label>

        <div className="vw-filters">
          <div className="vw-seg" role="tablist" aria-label="Día">
            <button type="button" className={!q && dia === hoyCR() ? "is-active" : ""} onClick={() => { setDia(hoyCR()); setBusqueda(""); setPage(1); }}>Hoy</button>
            <button type="button" className={!q && dia === haceDias(1) ? "is-active" : ""} onClick={() => { setDia(haceDias(1)); setBusqueda(""); setPage(1); }}>Ayer</button>
          </div>
          {/* 🗓️ Otro día de los 8 guardados */}
          <label className={`sp-date ${!q && dia !== hoyCR() && dia !== haceDias(1) ? "is-active" : ""}`}>
            <FaCalendarAlt />
            <input
              type="date"
              value={dia}
              min={haceDias(DIAS_GUARDADOS - 1)}
              max={hoyCR()}
              onChange={(e) => { if (e.target.value) { setDia(e.target.value); setBusqueda(""); setPage(1); } }}
              aria-label="Escoger un día"
            />
          </label>
        </div>

        <p className="sp-scope">
          {q ? <>Buscando “{q}” en los últimos {DIAS_GUARDADOS} días · {data.total} {data.total === 1 ? "SINPE" : "SINPEs"}</> : <>{dia === hoyCR() ? "Hoy" : dia === haceDias(1) ? "Ayer" : ""} <b>{nombreDia(dia)}</b> · {data.total} {data.total === 1 ? "SINPE" : "SINPEs"}</>}
        </p>

        {/* ---- Lista ---- */}
        {cargando && lista.length === 0 ? (
          <div className="vw-empty"><span className="pr-spinner" /></div>
        ) : lista.length === 0 ? (
          <div className="vw-empty">
            <FaInbox />
            <p>{q ? `No hay ningún SINPE con “${q}”.` : "No hay SINPEs este día."}</p>
            {q && <small className="sp-empty-hint">Si el cliente dice que ya pagó, tocá ⟳ para revisar el correo otra vez.</small>}
          </div>
        ) : (
          <div className="sp-table" role="table">
            <div className="sp-row sp-row-head" role="row">
              <span>Fecha</span><span>Cliente</span><span>Banco</span><span>Motivo</span><span className="sp-right">Monto</span><span>Referencia</span><span className="sp-center">Llegó</span>
            </div>
            {lista.map((s) => {
              return (
                <div key={s._id} role="row" className={`sp-row ${esNuevo(s.fecha) ? "is-new" : ""}`}>
                  <span className="sp-when">
                    <b>{hora(s.fecha)}</b>
                    <small>{s.fechaYMD === hoyCR() ? "Hoy" : diaCorto(s.fecha)}</small>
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
                  {/* ✅ Si está aquí es porque el correo de BCR llegó: check automático */}
                  <span className="sp-use" title="El pago llegó a la cuenta BCR">
                    <span className="sp-ok"><FaCheck /></span>
                    <small>Llegó</small>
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
            <span><FaEnvelope /> SINPE de BCR que llegan a {estado.cuenta}</span>
          </div>
        )}
      </div>
    </div>
  );
}
