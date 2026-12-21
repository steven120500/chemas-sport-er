// 👕 Dorsales hechos con IMÁGENES (no con fuente): para tipografías que solo nos pasaron como dibujo (PDF / lámina).
// Saprissa 26/27 (Dream Arts): por permiso solo se usan el 2, el 0 y las letras de "MARIANO".
// Boca visita 26/27 (lámina de fontsport): solo "PAREDES" y el 5.
// Las imágenes tienen fondo transparente y viven en src/assets/<equipo>/<variante>/<letra>.webp.
// ⚠️ No ponerlas en public/: Cloudflare cachea los .webp (ver Bienvenido en CLAUDE.md).

const archivos = import.meta.glob("../assets/{saprissa,boca}/*/*.webp", { eager: true, import: "default" });

// Ancho / alto de cada recorte
const PROPORCIONES = {
  // los números miden 360px de alto y las letras 160px
  saprissa: { 0: 0.5333, 2: 0.5417, M: 0.45, A: 0.3625, R: 0.4, I: 0.175, N: 0.3625, O: 0.3688 },
  // visita: sin sombra, borde dorado delgado y relleno más oscuro (como la camiseta real)
  saprissa_visita: { 0: 0.5194, 2: 0.5278, M: 0.4437, A: 0.35, R: 0.3875, I: 0.1688, N: 0.3563, O: 0.3563 },
  // Boca visita (rayada): azul marino con borde blanco; el 5 trae el escudito abajo
  boca_visita: { 5: 0.5145, P: 0.5152, A: 0.5203, R: 0.5076, E: 0.5285, D: 0.5203, S: 0.5152 },
};
const CARPETA = { saprissa: "saprissa/local", saprissa_visita: "saprissa/visita", boca_visita: "boca/visita" };

export const esDorsalImagen = (teamFont) => Boolean(CARPETA[teamFont]);

// Devuelve { src, ratio } de una letra/número, o null si no la tenemos (se salta)
export const glifoDorsal = (teamFont, ch) => {
  const carpeta = CARPETA[teamFont];
  const ratio = PROPORCIONES[teamFont]?.[ch];
  const src = carpeta && archivos[`../assets/${carpeta}/${ch}.webp`];
  return src && ratio ? { src, ratio } : null;
};
