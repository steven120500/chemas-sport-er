// 🔑 Los llaveros NO comisionan en ningún lado (Comisiones, conteo de prendas de la Tienda).
// El historial guarda el artículo como "Nombre (Categoría)", ej: "Llavero Barcelona (Llaveros)".
const normalizar = (s = "") =>
  String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

export function esLlavero(venta) {
  if (!venta) return false;
  const texto = typeof venta === "string" ? venta : `${venta.item || ""} ${venta.type || venta.tipo || ""}`;
  return normalizar(texto).includes("llavero");
}

export const esComisionable = (venta) => !esLlavero(venta);
