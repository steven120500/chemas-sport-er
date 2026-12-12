// 💰 Comisionan las camisetas y los balones (Comisiones y conteo de prendas de la Tienda). Llaveros y LEGO se venden
// y van a empaque como cualquier producto, pero no comisionan.
// El historial guarda el artículo como "Nombre (Categoría)", ej: "Llavero Barcelona (Llaveros)".
const normalizar = (s = "") =>
  String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

const NO_COMISIONAN = ["llaveros", "llavero", "lego"]; // categorías (type) que no comisionan (los balones sí)

/** Categoría de la venta: type/tipo, o lo que va entre paréntesis al final de "Nombre (Categoría)" */
function categoriaDe(venta) {
  if (!venta || typeof venta === "string") {
    const m = /\(([^()]+)\)\s*$/.exec(String(venta || ""));
    return normalizar(m?.[1] || "").trim();
  }
  if (venta.type || venta.tipo) return normalizar(venta.type || venta.tipo).trim();
  return categoriaDe(String(venta.item || venta.nombre || venta.name || ""));
}

export function esLlavero(venta) {
  if (!venta) return false;
  const texto = typeof venta === "string" ? venta : `${venta.item || ""} ${venta.type || venta.tipo || ""}`;
  return normalizar(texto).includes("llavero");
}

/** ¿No comisiona? (llavero o LEGO) */
export const noEsCamiseta = (venta) => esLlavero(venta) || NO_COMISIONAN.includes(categoriaDe(venta));

export const esComisionable = (venta) => !noEsCamiseta(venta);
