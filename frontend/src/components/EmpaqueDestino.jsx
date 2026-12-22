// src/components/EmpaqueDestino.jsx
// 📦 "¿A qué empaque va?" — lo usan el modal de venta (ProductAdminEditor) y "Mandar a empaque" de /history.
// Con el nombre del cliente busca empaques ABIERTOS parecidos (GET /api/empaques/sugerencias) para agregar ahí
// la camiseta en vez de crear otro (así no depende de cómo se escribió el nombre).
// 🚦 Si hay empaques abiertos del cliente NINGUNO viene marcado (hay que escoger a mano; antes se iban al que no era).
//    Mientras busca sale "Buscando…" y no deja registrar (faltaEmpaque en utils/empaque.js).
// 🔒 El backend solo sugiere empaques que todavía aceptan ventas (normales de la tanda abierta; mayoristas hasta su día).
// 🚚 Entrega: mensajero / Correos / recoge en tienda / sin definir. La guía ya no se hace aquí: se hace en /guias y con 📦 se pega al empaque.
// ⚠️ Estilos en index.css (sección "EMPAQUE", clases ed-*). Valor: ver EMPAQUE_INICIAL; onChange = setState.
import { useEffect, useRef, useState } from "react";
import { FaBoxOpen, FaPlus, FaCalendarAlt, FaMotorcycle, FaEnvelope, FaStore, FaClock } from "react-icons/fa";
import { API_BASE } from "../authFetch";
import { APARTADOS, EMPAQUE_INICIAL, diaBonito, esApartado, esSinFecha, pidePago } from "../utils/empaque";

const ENTREGAS = [
  { v: "mensajero", t: "Mensajero", icon: FaMotorcycle, c: "#0f2d5c" },
  { v: "correos", t: "Correos", icon: FaEnvelope, c: "#0f2d5c" },
  { v: "tienda", t: "Recoge en tienda", icon: FaStore, c: "#16a34a" },
  { v: "despues", t: "Sin definir", icon: FaClock, c: "#71717a" },
];

/** 💰 Si la deuda se llenó con la de un empaque escogido y ya no es ese, se borra (que no le quede a otro cliente) */
const sinDeudaAjena = (prev) => (prev.empaqueId ? { pago: "", monto: "" } : {});

const ENTREGA_TXT = { mensajero: "Mensajero", correos: "Correos", tienda: "Recoge en tienda", despues: "Sin definir" };

// onCliente (opcional): al escoger un empaque abierto, el nombre del cliente se llena con el del empaque
// (si escribieron "ste" y escogen "Steven Corrales", la venta queda a nombre de Steven Corrales).
export default function EmpaqueDestino({ cliente, value, onChange, permitirApagar = true, onCliente }) {
  const v = value || EMPAQUE_INICIAL;
  // onChange es un setState: se le pasa una función para no pisar cambios hechos mientras se buscaba
  const set = (patch) => onChange((prev) => {
    const base = prev || EMPAQUE_INICIAL;
    return { ...base, ...(typeof patch === "function" ? patch(base) : patch) };
  });
  const [sugerencias, setSugerencias] = useState([]);
  const elegidoAMano = useRef(false); // escogió "Empaque nuevo" a mano: se respeta aunque cambie la lista
  const nombreLlenado = useRef(""); // nombre que se llenó solo al escoger un empaque (no se vuelve a buscar)
  const nombreEscrito = useRef(""); // lo que escribió la persona antes de que se llenara solo (vuelve si cambia de opción)

  // 🔎 Empaques abiertos parecidos al nombre (con pausa de 300 ms mientras escribe)
  useEffect(() => {
    const q = (cliente || "").trim();
    if (!v.mandar || q.length < 2) {
      setSugerencias([]);
      set((prev) => ({ buscando: false, empaqueId: v.mandar && q.length ? "" : null, guiaYa: "", ...sinDeudaAjena(prev) }));
      return undefined;
    }
    if (nombreLlenado.current && q === nombreLlenado.current) return undefined; // 👈 lo llenó escoger(): la lista ya está
    nombreLlenado.current = "";
    nombreEscrito.current = ""; // escribió otra cosa: eso es lo suyo
    let vigente = true;
    set({ buscando: true });
    const t = setTimeout(async () => {
      let lista = [];
      try {
        const res = await fetch(`${API_BASE}/api/empaques/sugerencias?q=${encodeURIComponent(q)}`);
        lista = res.ok ? await res.json() : [];
      } catch { lista = []; }
      if (!vigente) return;
      lista = Array.isArray(lista) ? lista : [];
      setSugerencias(lista);
      // 🚦 Nada preseleccionado: sin empaques abiertos → nuevo; con empaques → se queda lo que escogió si sigue en la lista
      set((prev) => {
        if (!lista.length) return { buscando: false, empaqueId: "", guiaYa: "", entregaYa: "", ...sinDeudaAjena(prev) };
        const sigue = prev.empaqueId && lista.some((e) => e._id === prev.empaqueId);
        if (sigue) return { buscando: false };
        if (prev.empaqueId === "" && elegidoAMano.current) return { buscando: false };
        return { buscando: false, empaqueId: null, guiaYa: "", entregaYa: "", ...sinDeudaAjena(prev) };
      });
    }, 300);
    return () => { vigente = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cliente, v.mandar]);

  const escoger = (e) => {
    elegidoAMano.current = !e;
    // 👤 Nombre que va en la venta: el del empaque escogido, o lo que escribió (si pasa a "Empaque nuevo")
    const escrito = nombreEscrito.current || (cliente || "").trim();
    const ponerNombre = (nombre) => {
      if (!onCliente || !nombre || nombre === (cliente || "").trim()) return;
      nombreEscrito.current = escrito;
      nombreLlenado.current = nombre;
      onCliente(nombre);
    };
    if (!e) {
      // ↩️ Se había llenado con el nombre de otro empaque (p. ej. lo escogió por error): vuelve lo que escribió
      if (nombreEscrito.current) ponerNombre(nombreEscrito.current);
      return set((prev) => ({ empaqueId: "", guiaYa: "", entregaYa: "", ...sinDeudaAjena(prev) }));
    }
    const guiaYa = e.guia?.numero ? `${e.guia.tipo || "Guía"} ${e.guia.numero}` : "";
    // 🚚 Si ese empaque ya dice cómo se entrega, se toma eso y no se vuelve a preguntar
    //    (también "Sin definir": no hay que escogerlo en cada venta; la guía de /guias lo define al final)
    const entregaYa = ["mensajero", "correos", "tienda"].includes(e.entrega) ? e.entrega : "despues";
    set((prev) => ({ empaqueId: e._id, guiaYa, entregaYa, entrega: entregaYa || prev.entrega || "",
      pago: e.pago || "", monto: e.pago === "debe" && e.monto ? String(e.monto) : "" })); // 💰 lo que ya debía (se puede cambiar)
    // 👤 El nombre de la venta queda completo, como el del empaque
    ponerNombre(String(e.cliente || "").trim());
  };

  const hayOpciones = sugerencias.length > 0;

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
          {/* ⏳ Mientras busca no se muestra nada para escoger (así no se escoge a ciegas) */}
          {v.buscando ? (
            <div className="ed-buscando"><span className="md-spinner is-dark" /> Buscando si {(cliente || "").trim() ? <b>{cliente.trim()}</b> : "el cliente"} ya tiene un empaque abierto…</div>
          ) : hayOpciones ? (
            <div className="ed-opciones" role="radiogroup" aria-label="Empaque">
              <small className={`ed-ayuda ${v.empaqueId === null ? "is-falta" : ""}`}>
                {v.empaqueId === null ? "👉 Este cliente ya tiene empaque abierto. Escogé a cuál va (o uno nuevo):" : "Empaque escogido:"}
              </small>
              {sugerencias.map((e) => {
                const r = e.resumen || {};
                return (
                  <button key={e._id} type="button" role="radio" aria-checked={v.empaqueId === e._id}
                    className={`ed-op ${v.empaqueId === e._id ? "is-on" : ""}`} onClick={() => escoger(e)}>
                    <span className="ed-radio" />
                    <span className="ed-op-txt">
                      <b>Agregar a #{e.numero} · {e.cliente}</b>
                      <small>
                        {r.total || 0} {r.total === 1 ? "camiseta" : "camisetas"} · {r.alistadas || 0} alistadas
                        {e.entregaEl ? ` · 🗓️ mayorista, ${esSinFecha(e.entregaEl) ? "sin fecha" : `entrega ${diaBonito(e.entregaEl)}`}` : ""}
                        {e.apartado ? ` · 🔖 Apartado ${e.apartado}` : ""}
                        {e.guia?.numero ? ` · guía ${e.guia.numero}` : ""}
                      </small>
                    </span>
                  </button>
                );
              })}
              <button type="button" role="radio" aria-checked={v.empaqueId === ""} className={`ed-op ${v.empaqueId === "" ? "is-on" : ""}`} onClick={() => escoger(null)}>
                <span className="ed-radio" />
                <span className="ed-op-txt"><b><FaPlus style={{ fontSize: 10, marginRight: 4 }} />Empaque nuevo</b><small>Es otro pedido aparte</small></span>
              </button>
            </div>
          ) : (cliente || "").trim().length >= 2 ? (
            <div className="ed-nuevo"><FaPlus /> <span><b>Empaque nuevo</b><small>Este cliente no tiene empaques abiertos hoy.</small></span></div>
          ) : null}

          {/* 🗓️ Mayorista: acumula toda la semana y se entrega el día que se escoja (solo para un empaque nuevo) */}
          {v.empaqueId === "" && !v.buscando && (
            <div className="ed-mayorista">
              <label className="md-switch">
                <span className="md-switch-text">
                  <b><FaCalendarAlt style={{ marginRight: 6, verticalAlign: -2 }} />Mayorista</b>
                  <small>Junta las ventas en este empaque (sin fecha) hasta que lo manden a alistar con “Empacar hoy”.</small>
                </span>
                <input type="checkbox" checked={Boolean(v.mayorista)}
                  onChange={(e) => set({ mayorista: e.target.checked, sinFecha: e.target.checked, apartado: e.target.checked ? v.apartado : "" })} />
                <span className="md-track" style={{ "--on": "#7c3aed" }} />
              </label>
              {/* 🔖 Apartado (opcional): camisetas guardadas para que no se vendan hasta que llegue el pedido */}
              {v.mayorista && (
                <div className="ed-apartados" role="group" aria-label="Apartado">
                  {APARTADOS.map((a) => (
                    <label key={a} className={`ed-apartado ${v.apartado === a ? "is-on" : ""}`}>
                      <input type="checkbox" checked={v.apartado === a} onChange={(e) => set({ apartado: e.target.checked ? a : "" })} />
                      Apartado {a}
                    </label>
                  ))}
                </div>
              )}
              {v.mayorista && (
                <small className="ed-ayuda">
                  {v.apartado
                    ? `🔖 Entra hoy a “Por alistar” con la etiqueta “Apartado ${v.apartado}” (no hace falta escoger entrega).`
                    : "🗓️ Sale en “Mayoristas” sin fecha. Cuando lo pida, en /empaque tocan “Empacar hoy”."}
                </small>
              )}
            </div>
          )}

          {/* 🚚 ENTREGA: cómo se entrega (la guía se hace después desde /guias) */}
          {!v.buscando && v.empaqueId !== null && !esApartado(v) && (
            v.guiaYa ? (
              <small className="ed-ayuda">🚚 Ese empaque ya tiene la {v.guiaYa}.</small>
            ) : v.entregaYa && v.empaqueId ? (
              <small className="ed-ayuda">
                🚚 {v.entregaYa === "despues" ? <>Ese empaque va con entrega <b>sin definir</b> (la guía la define).</> : <>Ese empaque ya va por <b>{ENTREGA_TXT[v.entregaYa]}</b>.</>}{" "}
                <button type="button" className="ed-cambiar" onClick={() => set({ entregaYa: "" })}>Cambiar</button>
              </small>
            ) : (
              <div className="ed-entrega">
                <span className={`md-label ${!v.entrega ? "is-falta" : ""}`}>{v.entrega ? "Entrega" : "👉 ¿Cómo se entrega?"}</span>
                <div className="ed-entrega-ops" role="radiogroup" aria-label="Entrega">
                  {ENTREGAS.map((o) => (
                    <button key={o.v} type="button" role="radio" aria-checked={v.entrega === o.v} style={{ "--c": o.c }}
                      className={`ed-ent ${v.entrega === o.v ? "is-on" : ""}`} onClick={() => set({ entrega: o.v })}>
                      <o.icon /> {o.t}
                    </button>
                  ))}
                </div>
                <small className="ed-ayuda">
                  {v.entrega === "tienda"
                    ? "Sin guía: el cliente lo recoge."
                    : v.entrega ? "La guía se hace en /guias: ahí tocá 📦 en la guía para pegársela a este empaque." : ""}
                </small>
              </div>
            )
          )}

          {/* 💰 Recoge en tienda: ¿debe? y cuánto (sale en la tarjeta de /empaque) */}
          {!v.buscando && v.empaqueId !== null && pidePago(v) && (
            <div className="ed-entrega">
              <span className={`md-label ${!v.pago ? "is-falta" : ""}`}>{v.pago ? "Pago" : "👉 ¿Debe algo?"}</span>
              <div className="ed-entrega-ops" role="radiogroup" aria-label="Pago">
                {[{ v: "cancelado", t: "No debe", c: "#16a34a" }, { v: "debe", t: "Debe", c: "#dc2626" }].map((o) => (
                  <button key={o.v} type="button" role="radio" aria-checked={v.pago === o.v} style={{ "--c": o.c }}
                    className={`ed-ent ${v.pago === o.v ? "is-on" : ""}`} onClick={() => set({ pago: o.v })}>
                    {o.t}
                  </button>
                ))}
              </div>
              {v.pago === "debe" && (
                <label className="md-field">
                  <span className={`md-label ${!v.monto ? "is-falta" : ""}`}>¿Cuánto debe en total?</span>
                  <div className="md-affix">
                    <span className="md-affix-sign">₡</span>
                    <input className="md-input is-money" type="text" inputMode="numeric" placeholder="0"
                      value={v.monto ? Number(v.monto).toLocaleString("de-DE") : ""}
                      onChange={(e) => set({ monto: e.target.value.replace(/\D/g, "").replace(/^0+/, "").slice(0, 8) })} />
                  </div>
                </label>
              )}
            </div>
          )}

          {/* 🏷️ Cliente mayorista: solo se anota en la observación (con "Mayorista" prendido ya sale la etiqueta) */}
          {!(v.mayorista && v.empaqueId === "") && (
            <label className={`ed-esmayorista ${v.esMayorista ? "is-on" : ""}`}>
              <input type="checkbox" checked={Boolean(v.esMayorista)} onChange={(e) => set({ esMayorista: e.target.checked })} />
              <span><b>Cliente mayorista</b><small>Solo sale en la observación; se alista normal.</small></span>
            </label>
          )}

          {/* 📝 La observación aparece en la tarjeta del empaque */}
          <label className="md-field">
            <span className="md-label">Observación</span>
            <textarea className="md-input" rows={2} maxLength={500} value={v.nota || ""} onChange={(e) => set({ nota: e.target.value })}
              placeholder="Poné alguna nota para quien alista (ej: envolver para regalo)" />
            <small className="ed-ayuda">Sale en la tarjeta del empaque en /empaque.</small>
          </label>
        </>
      )}
    </div>
  );
}
