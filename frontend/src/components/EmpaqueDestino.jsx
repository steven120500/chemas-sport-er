// src/components/EmpaqueDestino.jsx
// 📦 "¿A qué empaque va?" — lo usan el modal de venta (ProductAdminEditor) y "Mandar a empaque" de /history.
// Con el nombre del cliente busca empaques ABIERTOS parecidos (GET /api/empaques/sugerencias) para agregar ahí
// la camiseta en vez de crear otro (así no depende de cómo se escribió el nombre).
// ⚠️ Estilos en index.css (sección "EMPAQUE", clases ed-*). Valor: { mandar, empaqueId, nota, mayorista, entregaEl }; onChange = setState.
import { useEffect, useRef, useState } from "react";
import { FaBoxOpen, FaPlus, FaCalendarAlt } from "react-icons/fa";
import { API_BASE } from "../authFetch";
import { EMPAQUE_INICIAL, diaBonito, proximoJueves, ymdCR } from "../utils/empaque";

const norm = (s = "") => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

export default function EmpaqueDestino({ cliente, value, onChange, permitirApagar = true }) {
  const v = value || EMPAQUE_INICIAL;
  // onChange es un setState: se le pasa una función para no pisar cambios hechos mientras se buscaba
  const set = (patch) => onChange((prev) => ({ ...(prev || EMPAQUE_INICIAL), ...patch }));
  const [sugerencias, setSugerencias] = useState([]);
  const [buscando, setBuscando] = useState(false);
  const elegidoAMano = useRef(false); // si el usuario ya escogió, no se le cambia solo

  // 🔎 Empaques abiertos parecidos al nombre (con pausa de 300 ms mientras escribe)
  useEffect(() => {
    const q = (cliente || "").trim();
    if (!v.mandar || q.length < 2) { setSugerencias([]); return undefined; }
    let vigente = true;
    setBuscando(true);
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`${API_BASE}/api/empaques/sugerencias?q=${encodeURIComponent(q)}`);
        const lista = res.ok ? await res.json() : [];
        if (!vigente) return;
        setSugerencias(Array.isArray(lista) ? lista : []);
        // Mismo nombre exacto → se preselecciona ese empaque (si no escogieron a mano)
        if (!elegidoAMano.current) {
          const igual = (lista || []).find((e) => norm(e.cliente) === norm(q));
          if (igual) set({ empaqueId: igual._id });
          else set((lista || []).length ? {} : { empaqueId: "" });
        }
      } catch {
        if (vigente) setSugerencias([]);
      } finally {
        if (vigente) setBuscando(false);
      }
    }, 300);
    return () => { vigente = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cliente, v.mandar]);

  const escoger = (id) => { elegidoAMano.current = true; set({ empaqueId: id }); };

  return (
    <div className="md-section ed-box">
      {permitirApagar ? (
        <label className="md-switch">
          <span className="md-switch-text">
            <b><FaBoxOpen style={{ marginRight: 6, verticalAlign: -2 }} />Mandar a empaque</b>
            <small>Para que la alisten en /empaque. Apagalo si se entregó ya en la tienda.</small>
          </span>
          <input type="checkbox" checked={v.mandar} onChange={(e) => set({ mandar: e.target.checked })} />
          <span className="md-track" style={{ "--on": "#16a34a" }} />
        </label>
      ) : (
        <span className="md-section-title"><FaBoxOpen /> Empaque</span>
      )}

      {v.mandar && (
        <>
          {sugerencias.length > 0 && (
            <div className="ed-opciones" role="radiogroup" aria-label="Empaque">
              <small className="ed-ayuda">Este cliente ya tiene un empaque abierto. ¿La agregamos ahí?</small>
              {sugerencias.map((e) => {
                const r = e.resumen || {};
                return (
                  <button key={e._id} type="button" role="radio" aria-checked={v.empaqueId === e._id}
                    className={`ed-op ${v.empaqueId === e._id ? "is-on" : ""}`} onClick={() => escoger(e._id)}>
                    <span className="ed-radio" />
                    <span className="ed-op-txt">
                      <b>Agregar a #{e.numero} · {e.cliente}</b>
                      <small>
                        {r.total || 0} {r.total === 1 ? "camiseta" : "camisetas"} · {r.alistadas || 0} alistadas
                        {e.entregaEl ? ` · 🗓️ mayorista, entrega ${diaBonito(e.entregaEl)}` : ""}
                      </small>
                    </span>
                  </button>
                );
              })}
              <button type="button" role="radio" aria-checked={!v.empaqueId} className={`ed-op ${!v.empaqueId ? "is-on" : ""}`} onClick={() => escoger("")}>
                <span className="ed-radio" />
                <span className="ed-op-txt"><b><FaPlus style={{ fontSize: 10, marginRight: 4 }} />Empaque nuevo</b><small>Es otro pedido aparte</small></span>
              </button>
            </div>
          )}
          {buscando && !sugerencias.length && <small className="ed-ayuda">Buscando empaques abiertos…</small>}

          {/* 🗓️ Mayorista: acumula toda la semana y se entrega el día que se escoja (solo para un empaque nuevo) */}
          {!v.empaqueId && (
            <div className="ed-mayorista">
              <label className="md-switch">
                <span className="md-switch-text">
                  <b><FaCalendarAlt style={{ marginRight: 6, verticalAlign: -2 }} />Mayorista · entrega programada</b>
                  <small>Junta las ventas de la semana en este empaque y se entrega el día que escojás.</small>
                </span>
                <input type="checkbox" checked={Boolean(v.mayorista)}
                  onChange={(e) => set({ mayorista: e.target.checked, entregaEl: e.target.checked ? v.entregaEl || proximoJueves() : v.entregaEl })} />
                <span className="md-track" style={{ "--on": "#7c3aed" }} />
              </label>
              {v.mayorista && (
                <label className="md-field">
                  <span className="md-label">Día de entrega · {diaBonito(v.entregaEl || proximoJueves())}</span>
                  <input type="date" className="md-input" min={ymdCR()} value={v.entregaEl || proximoJueves()} onChange={(e) => set({ entregaEl: e.target.value })} />
                </label>
              )}
            </div>
          )}

          {/* 📝 La observación aparece en la tarjeta del empaque */}
          <label className="md-field">
            <span className="md-label">Observación</span>
            <textarea className="md-input" rows={2} maxLength={500} value={v.nota || ""} onChange={(e) => set({ nota: e.target.value })}
              placeholder="Poné alguna nota para quien alista (ej: envolver para regalo, va por mensajero, debe ₡5.000)" />
            <small className="ed-ayuda">Sale en la tarjeta del empaque en /empaque.</small>
          </label>
        </>
      )}
    </div>
  );
}
