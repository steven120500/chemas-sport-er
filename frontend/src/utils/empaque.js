// 📦 Empaque: valor inicial del selector "¿a qué empaque va?" (EmpaqueDestino) y lo que se manda al backend.
export const EMPAQUE_INICIAL = { mandar: true, empaqueId: "", nota: "", mayorista: false, entregaEl: "" };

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
  const nuevo = { cliente: (cliente || "").trim(), nota: (v.nota || "").trim(), entregaEl: v.mayorista ? v.entregaEl || proximoJueves() : "" };
  return v.empaqueId ? { empaqueId: v.empaqueId, nuevo } : { nuevo };
}
