// 📦 Empaque: valor inicial del selector "¿a qué empaque va?" (EmpaqueDestino) y lo que se manda al backend.
export const EMPAQUE_INICIAL = { mandar: true, empaqueId: "", nota: "" };

/** Cuerpo para el backend (null = no va a empaque): { empaqueId?, nuevo: { cliente, nota } }.
 *  Con empaqueId (uno abierto) la nota se suma a la que ya tenía. */
export function empaquePayload(v, cliente) {
  if (!v?.mandar) return null;
  const nuevo = { cliente: (cliente || "").trim(), nota: (v.nota || "").trim() };
  return v.empaqueId ? { empaqueId: v.empaqueId, nuevo } : { nuevo };
}
