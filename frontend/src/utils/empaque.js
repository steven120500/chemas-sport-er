// 📦 Empaque: valor inicial del selector "¿a qué empaque va?" (EmpaqueDestino) y lo que se manda al backend.
// empaqueId: null = todavía no escogió (si el cliente ya tiene empaques abiertos hay que escoger a mano, nada viene marcado);
//            "" = empaque nuevo; id = agregar a ese. buscando = se están buscando sus empaques (no deja registrar).
// entrega: "" = sin escoger · "mensajero" | "correos" (se abre la guía al terminar) · "tienda" (recoge) · "despues" (la guía se pega luego desde /guias).
// guiaYa = el empaque escogido ya tiene guía (no se pregunta la entrega).
export const EMPAQUE_INICIAL = { mandar: true, empaqueId: null, nota: "", mayorista: false, entregaEl: "", entrega: "", buscando: false, guiaYa: "" };

/** 🚦 Qué falta escoger en "Mandar a empaque" ('' = todo bien) */
export function faltaEmpaque(v) {
  if (!v?.mandar) return "";
  if (v.buscando) return "Esperá un toque: estoy buscando si el cliente ya tiene un empaque abierto.";
  if (v.empaqueId === null || v.empaqueId === undefined) return "Escogé a qué empaque va: uno de los abiertos o “Empaque nuevo”.";
  if (!v.guiaYa && !v.entrega) return "Escogé la entrega: guía de mensajero, guía de Correos, recoge en tienda o guía después.";
  return "";
}

/** 🚚 ¿Hay que abrir el modal de la guía después de registrar? */
export const quiereGuia = (v) => Boolean(v?.mandar && !v.guiaYa && (v.entrega === "mensajero" || v.entrega === "correos"));

/** Abre el modal de guía de ese empaque (lo escucha GuiaEmpaqueGlobal, montado en App) */
export const abrirGuiaEmpaque = (id, entrega) => window.dispatchEvent(new CustomEvent("empaque:hacer-guia", { detail: { id, entrega } }));

/** 'YYYY-MM-DD' de Costa Rica */
export const ymdCR = (d = new Date()) => new Date(d.getTime() - 6 * 3600000).toISOString().slice(0, 10);

/** 🗓️ Próximo jueves (día sugerido para los mayoristas; si hoy es jueves, el de la otra semana) */
export function proximoJueves(d = new Date()) {
  const hoy = new Date(`${ymdCR(d)}T12:00:00Z`);
  const faltan = ((4 - hoy.getUTCDay() + 7) % 7) || 7;
  return new Date(hoy.getTime() + faltan * 86400000).toISOString().slice(0, 10);
}

/** "jue 18-dic" */
export const diaBonito = (ymd) => {
  if (!ymd) return "";
  const d = new Date(`${ymd}T12:00:00Z`);
  const dia = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"][d.getUTCDay()];
  const mes = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"][d.getUTCMonth()];
  return `${dia} ${d.getUTCDate()}-${mes}`;
};

/** Cuerpo para el backend (null = no va a empaque): { empaqueId?, nuevo: { cliente, nota, entregaEl } }.
 *  Con empaqueId (uno abierto) la nota se suma a la que ya tenía. entregaEl = día de entrega del mayorista ('' = normal). */
export function empaquePayload(v, cliente) {
  if (!v?.mandar) return null;
  const entrega = ["mensajero", "correos", "tienda"].includes(v.entrega) ? v.entrega : undefined; // "despues" = no se toca
  const nuevo = { cliente: (cliente || "").trim(), nota: (v.nota || "").trim(), entregaEl: v.mayorista && !v.empaqueId ? v.entregaEl || proximoJueves() : "", entrega };
  return v.empaqueId ? { empaqueId: v.empaqueId, nuevo } : { nuevo };
}
