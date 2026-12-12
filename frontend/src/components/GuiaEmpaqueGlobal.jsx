// src/components/GuiaEmpaqueGlobal.jsx
// 🚚 Abre "Hacer guía" de un empaque justo después de registrar la venta (o de mandarla desde /history),
// cuando escogieron "Guía mensajero" o "Guía Correos" en "Mandar a empaque".
// Va montado en App.jsx (no dentro del modal de venta) para que no se cierre cuando el editor se cierra.
// Se dispara con abrirGuiaEmpaque(id, entrega) de utils/empaque.js (evento "empaque:hacer-guia").
import { useEffect, useState } from "react";
import { toast as toastHOT } from "react-hot-toast";
import GuiaPedidoModal from "./GuiaPedidoModal";
import { API_BASE } from "../authFetch";

export default function GuiaEmpaqueGlobal() {
  const [empaque, setEmpaque] = useState(null);

  useEffect(() => {
    const abrir = async (ev) => {
      const { id, entrega } = ev.detail || {};
      if (!id) return;
      try {
        const res = await fetch(`${API_BASE}/api/empaques/${id}`);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "No se pudo abrir el empaque");
        // El tipo de guía que escogieron en la venta manda
        setEmpaque({ ...data, entrega: entrega === "correos" || entrega === "mensajero" ? entrega : data.entrega });
      } catch (e) {
        toastHOT.error(`${e.message}. Hacé la guía en /guias y pegala con 📦.`);
      }
    };
    window.addEventListener("empaque:hacer-guia", abrir);
    return () => window.removeEventListener("empaque:hacer-guia", abrir);
  }, []);

  if (!empaque) return null;
  return (
    <GuiaPedidoModal
      key={empaque._id}
      empaque={empaque}
      onClose={() => setEmpaque(null)}
      onDone={() => {}}
    />
  );
}
