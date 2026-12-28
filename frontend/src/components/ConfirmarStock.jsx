import { FaExchangeAlt, FaPlus, FaMinus, FaExclamationTriangle, FaPen } from "react-icons/fa";

// Aviso "¿Seguro que quieres guardar?" del editor de producto: se ve distinto si es traspaso, suma, rebaja o si no cuadra.
// Estilos en index.css (clases cs-*). El tipo sale de utils/movimientoStock.js
const cuantas = (n) => `${n} ${n === 1 ? "unidad" : "unidades"}`;

const TEXTOS = {
  traspaso: (m) => ({ Icono: FaExchangeAlt, etiqueta: "Traspaso", titulo: `Pasás ${cuantas(m.movidas)} de un lado a otro`, nota: "El total no cambia. No es venta ni entrada.", si: "Sí, traspasar" }),
  suma: (m) => ({ Icono: FaPlus, etiqueta: "Suma al inventario", titulo: `${m.entran === 1 ? "Entra" : "Entran"} ${cuantas(m.entran)}`, nota: "¿Venían de otra bodega? Entonces falta restarlas allá.", si: "Sí, sumar" }),
  rebaja: (m) => ({ Icono: FaMinus, etiqueta: "Rebaja", titulo: `${m.salen === 1 ? "Sale" : "Salen"} ${cuantas(m.salen)}`, nota: "¿Las pasaste a otra bodega? Entonces falta sumarlas allá.", si: "Sí, rebajar" }),
  revisar: (m) => ({ Icono: FaExclamationTriangle, etiqueta: "No cuadra", titulo: `Restaste ${m.salen} y sumaste ${m.entran}`, nota: "Revisá las tallas marcadas. Si también hay una venta, guardá primero el traspaso y después la venta.", si: "Guardar así" }),
  nada: () => ({ Icono: FaPen, etiqueta: "Datos del producto", titulo: "¿Guardar estos cambios?", nota: "El stock no cambia.", si: "Sí, guardar" }),
};

export default function ConfirmarStock({ mov, cambios, onSi, onNo }) {
  const { Icono, etiqueta, titulo, nota, si } = TEXTOS[mov.tipo](mov);
  const revisar = mov.tipo === "revisar";
  const botonSi = <button key="si" type="button" className={`cs-btn ${revisar ? "" : "is-primary"}`} onClick={onSi}>{si}</button>;
  const botonNo = <button key="no" type="button" className={`cs-btn ${revisar ? "is-primary" : ""}`} onClick={onNo}>{revisar ? "Corregir" : "Cancelar"}</button>;

  return (
    <div className={`cs-card is-${mov.tipo}`} role="alertdialog" aria-label={`${etiqueta}: ${titulo}`}>
      <div className="cs-head"><Icono aria-hidden="true" /> {etiqueta}</div>
      <div className="cs-body">
        <p className="cs-title">{titulo}</p>
        {mov.tallas.length > 0 && (
          <div className="cs-lista">
            {mov.tallas.map((f) => (
              <div key={f.talla} className={`cs-fila ${revisar && f.neto !== 0 ? "is-mal" : ""}`}>
                <b>{f.talla}</b>
                <span>
                  {f.salen > 0 && f.entran > 0 ? <>{f.de} <i>→</i> {f.a}</> : f.de || f.a}
                  {revisar && f.neto !== 0 && (
                    <small>{f.salen && f.entran ? `Salen ${f.salen}, entran ${f.entran}` : f.salen ? "Solo sale" : "Solo entra"}</small>
                  )}
                </span>
                <strong>{f.neto === 0 ? f.movidas : f.neto > 0 ? `+${f.neto}` : `−${-f.neto}`}</strong>
              </div>
            ))}
          </div>
        )}
        {cambios.length > 0 && <div className="cs-detalle">{cambios.map((c) => <div key={c}>{c}</div>)}</div>}
        <p className="cs-nota">{nota}</p>
        <div className="cs-botones">{revisar ? [botonNo, botonSi] : [botonSi, botonNo]}</div>
      </div>
    </div>
  );
}
