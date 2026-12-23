// src/components/AsignarGuiaEmpaque.jsx
// 📦 Desde /guias: pegarle una guía ya hecha (Mensajero o Correos) a un empaque abierto de /empaque,
// cuando en la venta escogieron "Guía después". Busca por el nombre del destinatario (se puede cambiar)
// y anota la guía con sus datos para reimprimir (PUT /api/empaques/:id/guia).
import { useEffect, useState } from "react";
import { toast as toastHOT } from "react-hot-toast";
import { FaBoxOpen, FaSearch } from "react-icons/fa";
import ModalShell from "./ModalShell";
import { API_BASE } from "../authFetch";

/** guia = { tipo: "Mensajero" | "Correos", numero, nombre, datos } */
export default function AsignarGuiaEmpaque({ guia, onClose }) {
  const [q, setQ] = useState(guia?.nombre || "");
  const [lista, setLista] = useState([]);
  const [buscando, setBuscando] = useState(true);
  const [guardando, setGuardando] = useState("");
  const [asignada, setAsignada] = useState(null); // 🔒 { empaque, cliente } si la guía ya está en un empaque

  // 🔒 Una guía ya asignada no se vuelve a asignar (el servidor también lo revisa al guardar)
  useEffect(() => {
    let vigente = true;
    const params = new URLSearchParams({ tipo: guia?.tipo || "", numero: guia?.numero || "" });
    fetch(`${API_BASE}/api/empaques/guia-asignada?${params}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (vigente) setAsignada(d?.asignada || null); })
      .catch(() => {});
    return () => { vigente = false; };
  }, [guia?.tipo, guia?.numero]);

  useEffect(() => {
    let vigente = true;
    setBuscando(true);
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`${API_BASE}/api/empaques/sugerencias?paraGuia=1&q=${encodeURIComponent(q.trim())}`);
        const data = res.ok ? await res.json() : [];
        if (vigente) setLista(Array.isArray(data) ? data : []);
      } catch {
        if (vigente) setLista([]);
      } finally {
        if (vigente) setBuscando(false);
      }
    }, 300);
    return () => { vigente = false; clearTimeout(t); };
  }, [q]);

  const pegar = async (e, close) => {
    if (guardando) return;
    setGuardando(e._id);
    try {
      const res = await fetch(`${API_BASE}/api/empaques/${e._id}/guia`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tipo: guia.tipo, numero: guia.numero, datos: guia.datos }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "No se pudo pegar la guía");
      toastHOT.success(`📦 Guía ${guia.numero} pegada al empaque #${e.numero} · ${e.cliente}`);
      close();
    } catch (err) {
      toastHOT.error(err.message);
    } finally {
      setGuardando("");
    }
  };

  return (
    <ModalShell size="sm" onClose={onClose} icon={FaBoxOpen} eyebrow={`Guía ${guia?.tipo} · ${guia?.numero}`} title="Pegar a un empaque"
      subtitle="Escogé el empaque de /empaque al que va esta guía.">
      {(close) => asignada ? (
        <div className="ed-buscando">
          <span>
            🔒 Esta guía ya se asignó al empaque <b>#{asignada.empaque}{asignada.cliente ? ` · ${asignada.cliente}` : ""}</b> y no se puede volver a usar.
            Si se pegó por error y el empaque sigue en /empaque, quitala con la ✕ de la tarjeta.
          </span>
        </div>
      ) : (
        <>
          <label className="md-field">
            <span className="md-label">Cliente</span>
            <span className="ag-search">
              <FaSearch />
              <input className="md-input" value={q} onChange={(ev) => setQ(ev.target.value)} placeholder="Nombre del cliente (vacío = los últimos sin guía)" />
            </span>
          </label>
          {buscando ? (
            <div className="ed-buscando"><span className="md-spinner is-dark" /> Buscando empaques abiertos…</div>
          ) : !lista.length ? (
            <p className="md-hint">No hay empaques abiertos con ese nombre.</p>
          ) : (
            <div className="ed-opciones">
              {lista.map((e) => {
                const r = e.resumen || {};
                return (
                  <button key={e._id} type="button" className="ed-op" disabled={Boolean(guardando)} onClick={() => pegar(e, close)}>
                    {guardando === e._id ? <span className="md-spinner is-dark" /> : <span className="ed-radio" />}
                    <span className="ed-op-txt">
                      <b>#{e.numero} · {e.cliente}</b>
                      <small>
                        {r.total || 0} {r.total === 1 ? "camiseta" : "camisetas"}
                        {e.empacador ? ` · ${e.empacador}` : ""}
                        {e.guia?.numero ? ` · ⚠️ ya tiene la guía ${e.guia.numero} (se reemplaza)` : " · sin guía"}
                      </small>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}
    </ModalShell>
  );
}
