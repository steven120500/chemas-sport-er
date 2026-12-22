// 📦 Empaque: valor inicial del selector "¿a qué empaque va?" (EmpaqueDestino) y lo que se manda al backend.
// empaqueId: null = todavía no escogió (si el cliente ya tiene empaques abiertos hay que escoger a mano, nada viene marcado);
//            "" = empaque nuevo; id = agregar a ese. buscando = se están buscando sus empaques (no deja registrar).
// entrega: "" = sin escoger · "mensajero" | "correos" · "tienda" (recoge) · "despues" (sin definir). La guía siempre se hace desde /guias.
// pago: "" = sin escoger · "cancelado" (no debe) · "debe" (+ monto): solo se pregunta si recoge en tienda (pidePago).
// esMayorista = casilla "Cliente mayorista": solo sale en la observación (no es el switch "Mayorista" que junta ventas).
// guiaYa = el empaque escogido ya tiene guía (no se pregunta la entrega).
export const EMPAQUE_INICIAL = { mandar: true, empaqueId: null, nota: "", mayorista: false, sinFecha: false, entregaEl: "", apartado: "", entrega: "", buscando: false, guiaYa: "", entregaYa: "", pago: "", monto: "", esMayorista: false };

/** 🗓️ Mayorista SIN FECHA (no se sabe cuándo lo pide el cliente): se guarda como un día lejano, así junta ventas y
 *  sale solo en "Mayoristas" hasta que en /empaque lo manden a empacar (le ponen hoy u otro día). Igual en el backend. */
export const SIN_FECHA = "9999-12-31";
/** 🔖 Apartados de mayorista (copia de EMPAQUE_APARTADOS del backend): etiqueta "Apartado Angie" en la tarjeta */
export const APARTADOS = ["Angie", "Johanna"];
/** 🔖 Empaque nuevo de mayorista marcado como apartado: no pide entrega y entra a alistar HOY (no sin fecha) */
export const esApartado = (v) => Boolean(v?.mayorista && v?.apartado && v?.empaqueId === "");
export const esSinFecha = (ymd) => ymd === SIN_FECHA;

/** 💰 ¿Hay que decir si debe? Solo cuando recoge en tienda (con guía el cobro va en la guía) */
export const pidePago = (v) => Boolean(v?.entrega === "tienda" && !v?.guiaYa && !esApartado(v));

/** 🚦 Qué falta escoger en "Mandar a empaque" ('' = todo bien) */
export function faltaEmpaque(v) {
  if (!v?.mandar) return "";
  if (v.buscando) return "Esperá un toque: estoy buscando si el cliente ya tiene un empaque abierto.";
  if (v.empaqueId === null || v.empaqueId === undefined) return "Escogé a qué empaque va: uno de los abiertos o “Empaque nuevo”.";
  if (esApartado(v)) return ""; // 🔖 apartado: no se pregunta la entrega
  if (!v.guiaYa && !v.entrega) return "Escogé la entrega: mensajero, Correos, recoge en tienda o sin definir.";
  if (pidePago(v) && !v.pago) return "Recoge en tienda: escogé si debe o no debe.";
  if (pidePago(v) && v.pago === "debe" && !(Number(v.monto) > 0)) return "Poné cuánto debe el cliente.";
  return "";
}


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
  if (ymd === SIN_FECHA) return "sin fecha";
  const d = new Date(`${ymd}T12:00:00Z`);
  const dia = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"][d.getUTCDay()];
  const mes = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"][d.getUTCMonth()];
  return `${dia} ${d.getUTCDate()}-${mes}`;
};

/** Cuerpo para el backend (null = no va a empaque): { empaqueId?, nuevo: { cliente, nota, entregaEl } }.
 *  Con empaqueId (uno abierto) la nota se suma a la que ya tenía. entregaEl = día de entrega del mayorista ('' = normal). */
export function empaquePayload(v, cliente) {
  if (!v?.mandar) return null;
  const entrega = ["mensajero", "correos", "tienda"].includes(v.entrega) ? v.entrega : v.entrega === "despues" ? "" : undefined; // "despues" = queda sin definir (la guía de /guias la define)
  const nuevo = { cliente: (cliente || "").trim(), nota: (v.nota || "").trim(), entregaEl: v.mayorista && !v.empaqueId ? SIN_FECHA : "", entrega };
  // 🗓️ Mayorista al vender: sin fecha (se manda a alistar con "Empacar hoy").
  // 🔖 Apartado Angie / Johanna: sin entrega y a alistar hoy mismo (los chiquillos lo alistan de una vez)
  if (esApartado(v)) { nuevo.apartado = v.apartado; nuevo.entregaEl = ymdCR(); delete nuevo.entrega; }
  // 💰 Recoge en tienda: si debe y cuánto (sale en la tarjeta de /empaque)
  if (pidePago(v) && v.pago) { nuevo.pago = v.pago; nuevo.monto = v.pago === "debe" ? Number(v.monto) || 0 : 0; }
  if (v.esMayorista) nuevo.esMayorista = true; // 🏷️ el backend lo pone en la observación
  return v.empaqueId ? { empaqueId: v.empaqueId, nuevo } : { nuevo };
}

/** ✏️ ¿Puede cambiar cosas en /empaque? (todos la ven) Súper usuario o Ulises, Johan, Jairo y Dylan
 *  (copia de EMPAQUE_USUARIOS del backend; el backend igual lo revisa y la config trae puedeEditarEmpaque). */
export const EMPAQUE_USUARIOS = ["ulises", "johan", "jairo", "dylan"];
const sinTildes = (v) => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
export function puedeEditarEmpaque(user) {
  if (!user) return false;
  if (user.isSuperUser) return true;
  return EMPAQUE_USUARIOS.includes(sinTildes(user.username || user.name));
}

/** 🏬 ¿Puede tocar el check "ya se trajo" de las burbujas? Los de Empaque + Jairo, Dylan y Tienda
 *  (copia de EMPAQUE_TRAIDA_USUARIOS; la config trae puedeTraer). */
export const EMPAQUE_TRAIDA_USUARIOS = ["jairo", "dylan", "tienda"]; // 👈 Jairo entra con el usuario Tienda
export function puedeTraerEmpaque(user) {
  if (puedeEditarEmpaque(user)) return true;
  if (!user) return false;
  const nombre = sinTildes(user.username || user.name);
  return EMPAQUE_TRAIDA_USUARIOS.includes(nombre) || EMPAQUE_TRAIDA_USUARIOS.includes(nombre.split(/\s+/)[0]);
}
