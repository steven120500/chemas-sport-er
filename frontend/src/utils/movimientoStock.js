// 🔁 ¿Qué se está haciendo con el stock en el editor? Compara, talla por talla, lo que había con lo escrito:
//  - "traspaso": lo que se restó en un lado se sumó igual en otro (Bodega 1 → Tienda). No es venta ni entrada.
//  - "suma": solo entran camisetas · "rebaja": solo salen
//  - "revisar": se restó y se sumó pero no cuadra (ej. salen 3 de Bodega 1 y a Tienda solo llegan 2)
//  - "nada": no cambió el stock
const UBICACIONES = [["tienda", "Tienda"], ["stock", "Bodega 1"], ["bodega", "Bodega 2"]];
const num = (v) => Math.max(0, parseInt(v, 10) || 0);
const suma = (lista) => lista.reduce((n, m) => n + m.n, 0);
const lugares = (lista) => lista.map((m) => (lista.length > 1 ? `${m.lugar} (${m.n})` : m.lugar)).join(" y ");

/** antes / ahora = { tienda, stock, bodega } → { tipo, tallas: [{ talla, salen, entran, neto, movidas, de, a }], entran, salen, movidas } */
export function analizarMovimiento(antes, ahora, tallas) {
  const filas = [];
  for (const talla of tallas) {
    const de = [];
    const a = [];
    for (const [campo, lugar] of UBICACIONES) {
      const d = num(ahora?.[campo]?.[talla]) - num(antes?.[campo]?.[talla]);
      if (d < 0) de.push({ lugar, n: -d });
      if (d > 0) a.push({ lugar, n: d });
    }
    if (!de.length && !a.length) continue;
    const salen = suma(de);
    const entran = suma(a);
    filas.push({ talla, salen, entran, neto: entran - salen, movidas: Math.min(salen, entran), de: lugares(de), a: lugares(a) });
  }
  const total = (k) => filas.reduce((n, f) => n + f[k], 0);
  const salen = total("salen");
  const entran = total("entran");
  let tipo = "revisar";
  if (!filas.length) tipo = "nada";
  else if (!salen) tipo = "suma";
  else if (!entran) tipo = "rebaja";
  else if (filas.every((f) => f.neto === 0)) tipo = "traspaso";
  return { tipo, tallas: filas, salen, entran, movidas: total("movidas") };
}

/** Texto para el historial (sin corchetes ni flechas: el historial los lee como movimientos de stock) */
export function textoTraspaso(mov) {
  return mov.tallas
    .map((f) => {
      if (!f.salen) return `entran ${f.entran} talla ${f.talla} en ${f.a}`;
      const extra = f.neto > 0 ? ` (entran ${f.neto} de más)` : "";
      return `${f.movidas} talla ${f.talla} de ${f.de} a ${f.a}${extra}`;
    })
    .join(", ");
}
