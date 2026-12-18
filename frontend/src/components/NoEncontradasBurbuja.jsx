// src/components/NoEncontradasBurbuja.jsx
// ⚠️ Burbuja de la izquierda (en todas las páginas, solo con sesión): las camisetas de MIS empaques que fueron a traer
// y no estaban (alerta "No se encontró" de las burbujas de /empaque). Adentro, por camiseta:
//   - "Cambiar por otra": escoger otra camiseta + talla + de dónde sale → POST /api/empaques/:id/cambiar-camiseta
//     (rebaja 1 de la nueva, queda 'ajustó stock' en el historial y la fila del empaque se reemplaza).
//   - "Ya lo resolví": quita la alerta.
// Se refresca sola con el socket de empaques (App.jsx manda el evento 'empaque:cambio').
// ⚠️ Estilos en index.css (clases nf-*).
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "react-hot-toast";
import { FaExchangeAlt, FaExclamationTriangle, FaSearch, FaCheck } from "react-icons/fa";
import { API_BASE } from "../authFetch";
import { cldThumb } from "../cart/useCart";
import ModalShell from "./ModalShell";

export const EVENTO_EMPAQUE = "empaque:cambio";

const UBICACIONES = [
  { label: "Tienda", campo: "tienda" },
  { label: "Bodega 1", campo: "stock" },
  { label: "Bodega 2", campo: "bodega" },
];

const norm = (s = "") => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const sinCategoria = (s = "") => String(s).replace(/\s*\([^)]*\)\s*$/, "").trim();
const hora = (d) => {
  try {
    return new Date(d).toLocaleString("es-CR", { timeZone: "America/Costa_Rica", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  } catch {
    return "";
  }
};

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(`${API_BASE}/api/empaques${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "No se pudo guardar");
  return data;
}

/** 🔁 Escoger la camiseta que va en lugar de la que no está */
function CambiarPor({ fila, products, onListo, onCancelar }) {
  const [q, setQ] = useState(sinCategoria(fila.item.camiseta));
  const [prod, setProd] = useState(null);
  const [sel, setSel] = useState(null); // { talla, ubicacion }
  const [dorsalIdx, setDorsalIdx] = useState(""); // 👕 "" = lisa; si no, índice en prod.dorsalOptions
  const [guardando, setGuardando] = useState(false);

  const resultados = useMemo(() => {
    const palabras = norm(q).split(" ").filter(Boolean);
    if (!palabras.length) return [];
    return (products || [])
      .filter((p) => {
        const t = norm(`${p.name} ${p.type}`);
        return palabras.every((w) => t.includes(w));
      })
      .slice(0, 12);
  }, [q, products]);

  const opciones = useMemo(() => {
    if (!prod) return [];
    return UBICACIONES.map((u) => ({
      ...u,
      tallas: Object.entries(prod[u.campo] || {}).filter(([, n]) => Number(n) > 0),
    })).filter((u) => u.tallas.length);
  }, [prod]);

  // 👕 Impresiones que quedan de la nueva (si es numerable). Se rebajan en ella y en la hermana Player/Fan.
  const impresiones = useMemo(() => {
    if (!prod?.isNumerable) return [];
    return (prod.dorsalOptions || [])
      .map((o, idx) => ({ ...o, idx }))
      .filter((o) => (o.name || o.number) && Number(o.quantity) > 0);
  }, [prod]);
  const escogerProd = (p) => {
    setProd(p);
    setSel(null);
    // Si la vieja llevaba impresión y la nueva la tiene, se preselecciona
    const vieja = norm(fila.item.dorsal || "").replace(/\s+/g, "");
    const igual = vieja && (p?.dorsalOptions || []).findIndex((o) => Number(o.quantity) > 0 && norm(`${o.name || ""} #${o.number || ""}`).replace(/\s+/g, "") === vieja);
    setDorsalIdx(p?.isNumerable && igual >= 0 ? String(igual) : "");
  };
  const dorsalSel = dorsalIdx !== "" ? prod?.dorsalOptions?.[Number(dorsalIdx)] : null;

  const confirmar = async () => {
    if (!prod || !sel) return;
    setGuardando(true);
    try {
      await api(`/${fila.empaqueId}/cambiar-camiseta`, {
        method: "POST",
        body: {
          itemId: fila.item._id, productId: prod._id || prod.id, talla: sel.talla, ubicacion: sel.ubicacion,
          ...(prod.isNumerable ? { dorsal: dorsalSel ? { name: dorsalSel.name || "", number: dorsalSel.number || "" } : "" } : {}),
        },
      });
      toast.success(`Listo: ${prod.name} (${sel.talla})${dorsalSel ? ` 👕 ${String(dorsalSel.name || "").toUpperCase()} #${dorsalSel.number}` : ""} entró al empaque #${fila.numero} y se rebajó de ${sel.ubicacion}`);
      onListo();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setGuardando(false);
    }
  };

  return (
    <div className="nf-cambio">
      {!prod ? (
        <>
          <div className="nf-buscar">
            <FaSearch />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar la camiseta nueva…" />
          </div>
          <div className="nf-resultados">
            {!products?.length && <p className="nf-vacio">Cargando el catálogo…</p>}
            {products?.length > 0 && !resultados.length && <p className="nf-vacio">No hay camisetas con ese nombre.</p>}
            {resultados.map((p) => (
              <button type="button" key={p._id || p.id} className="nf-prod" onClick={() => escogerProd(p)}>
                {p.imageSrc ? <img src={cldThumb(p.imageSrc)} alt="" loading="lazy" /> : <span className="nf-img" />}
                <span><b>{p.name}</b><small>{p.type}</small></span>
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="nf-prod is-sel">
            {prod.imageSrc ? <img src={cldThumb(prod.imageSrc)} alt="" /> : <span className="nf-img" />}
            <span><b>{prod.name}</b><small>{prod.type}</small></span>
            <button type="button" className="nf-link" onClick={() => { setProd(null); setSel(null); setDorsalIdx(""); }}>Cambiar</button>
          </div>
          {!opciones.length && <p className="nf-vacio">Esa camiseta no tiene stock en ningún lado.</p>}
          {opciones.map((u) => (
            <div key={u.label} className="nf-ubic">
              <span className="nf-ubic-t">{u.label}</span>
              <div className="nf-tallas">
                {u.tallas.map(([t, n]) => {
                  const on = sel?.talla === t && sel?.ubicacion === u.label;
                  return (
                    <button type="button" key={t} className={`nf-talla ${on ? "is-on" : ""}`} onClick={() => setSel({ talla: t, ubicacion: u.label })} aria-pressed={on}>
                      {t} <small>{n}</small>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          {prod.isNumerable && (
            <div className="nf-ubic">
              <span className="nf-ubic-t">👕 Impresión</span>
              <div className="nf-tallas">
                <button type="button" className={`nf-talla ${dorsalIdx === "" ? "is-on" : ""}`} onClick={() => setDorsalIdx("")} aria-pressed={dorsalIdx === ""}>
                  Lisa
                </button>
                {impresiones.map((o) => {
                  const on = dorsalIdx === String(o.idx);
                  return (
                    <button type="button" key={o.idx} className={`nf-talla ${on ? "is-on" : ""}`} onClick={() => setDorsalIdx(String(o.idx))} aria-pressed={on}>
                      {String(o.name || "JUGADOR").toUpperCase()} #{o.number} <small>{o.quantity}</small>
                    </button>
                  );
                })}
              </div>
              {!impresiones.length && <p className="nf-vacio">No le quedan impresiones: va lisa.</p>}
            </div>
          )}
        </>
      )}
      <div className="nf-acciones">
        <button type="button" className="nf-btn is-ghost" onClick={onCancelar} disabled={guardando}>Cancelar</button>
        <button type="button" className="nf-btn is-primary" onClick={confirmar} disabled={!prod || !sel || guardando}>
          {guardando ? "Cambiando…" : sel ? `Cambiar y rebajar ${sel.talla} de ${sel.ubicacion}${dorsalSel ? ` + ${String(dorsalSel.name || "").toUpperCase()} #${dorsalSel.number}` : ""}` : "Escogé talla y lugar"}
        </button>
      </div>
    </div>
  );
}

export default function NoEncontradasBurbuja({ user, products }) {
  const [lista, setLista] = useState([]);
  const [abierto, setAbierto] = useState(false);
  const [cambiando, setCambiando] = useState(null); // itemId
  const [catalogo, setCatalogo] = useState([]); // 📚 fuera de "/" App no tiene el catálogo completo: se carga aquí

  useEffect(() => {
    if (!cambiando || products?.length || catalogo.length) return undefined;
    let vivo = true;
    (async () => {
      const acc = [];
      for (let page = 1; page < 40; page++) {
        const res = await fetch(`${API_BASE}/api/products?page=${page}&limit=100`, { cache: "no-store" }).catch(() => null);
        const json = res?.ok ? await res.json().catch(() => null) : null;
        const items = Array.isArray(json?.items) ? json.items : [];
        acc.push(...items);
        if (items.length < 100) break;
      }
      if (vivo) setCatalogo(acc);
    })();
    return () => { vivo = false; };
  }, [cambiando, products?.length, catalogo.length]);

  const cargar = useCallback(async () => {
    try {
      setLista(await api("/mis-no-encontradas"));
    } catch {
      /* sin sesión o sin red: no se muestra */
    }
  }, []);

  useEffect(() => {
    if (!user?.token) { setLista([]); return undefined; }
    cargar();
    let t = null;
    const onCambio = () => { clearTimeout(t); t = setTimeout(cargar, 600); };
    window.addEventListener(EVENTO_EMPAQUE, onCambio);
    const intervalo = setInterval(cargar, 120000); // respaldo por si se cae el socket
    return () => { window.removeEventListener(EVENTO_EMPAQUE, onCambio); clearTimeout(t); clearInterval(intervalo); };
  }, [user?.token, cargar]);

  useEffect(() => { if (abierto && !lista.length) setAbierto(false); }, [abierto, lista.length]);

  const resolver = async (fila) => {
    try {
      await api(`/${fila.empaqueId}/no-encontrada`, { method: "POST", body: { itemId: fila.item._id, alerta: false } });
      setLista((l) => l.filter((x) => x.item._id !== fila.item._id));
    } catch (e) {
      toast.error(e.message);
    }
  };

  if (!user?.token || !lista.length) return null;

  return (
    <>
      <button type="button" className="nf-burbuja" onClick={() => setAbierto(true)} title="Camisetas de tus empaques que no se encontraron">
        <FaExclamationTriangle />
        <span className="nf-burbuja-n">{lista.length}</span>
        <span className="nf-burbuja-t">{lista.length === 1 ? "No se encontró" : "No se encontraron"}</span>
      </button>

      {abierto && (
        <ModalShell
          onClose={() => { setAbierto(false); setCambiando(null); }}
          icon={FaExclamationTriangle}
          eyebrow="Empaque"
          title="No se encontraron"
          subtitle="Camisetas de tus empaques que fueron a traer y no estaban"
          size="md"
        >
          <ul className="nf-lista">
            {lista.map((fila) => {
              const { item: it } = fila;
              return (
                <li key={it._id} className="nf-fila">
                  <div className="nf-fila-top">
                    {it.imagen ? <img src={cldThumb(it.imagen)} alt="" loading="lazy" /> : <span className="nf-img" />}
                    <div className="nf-info">
                      <small>#{fila.numero} · {fila.cliente}</small>
                      <b>{it.camiseta}</b>
                      <span>
                        {it.talla && <em>Talla {it.talla}</em>}
                        {it.ubicacion && <em>{it.ubicacion}</em>}
                        {it.dorsal && <em>👕 {it.dorsal}</em>}
                      </span>
                      <small className="nf-aviso">⚠️ Avisó {it.noEncontrada?.por || "—"} · {hora(it.noEncontrada?.at)}</small>
                    </div>
                  </div>
                  {cambiando === it._id ? (
                    <CambiarPor
                      fila={fila}
                      products={products?.length ? products : catalogo}
                      onCancelar={() => setCambiando(null)}
                      onListo={() => { setCambiando(null); setLista((l) => l.filter((x) => x.item._id !== it._id)); cargar(); }}
                    />
                  ) : (
                    <div className="nf-acciones">
                      <button type="button" className="nf-btn is-ghost" onClick={() => resolver(fila)}><FaCheck /> Ya lo resolví</button>
                      <button type="button" className="nf-btn is-primary" onClick={() => setCambiando(it._id)}><FaExchangeAlt /> Cambiar por otra</button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </ModalShell>
      )}
    </>
  );
}
