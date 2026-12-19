import mongoose from 'mongoose';

const guiaSchema = new mongoose.Schema({
  numeroGuia: { type: String, required: true, index: true },
  nombre: { type: String, required: true },
  provincia: { type: String, required: true },
  canton: { type: String, required: true },
  distrito: { type: String, required: true },
  telefono: { type: String, required: true },
  debe: { type: String, default: "No" },
  monto: { type: String, default: "0" },
  meterRaspa: { type: String, default: "No" },
  esMayorista: { type: String, default: "No" },
  nombreMayorista: { type: String, default: "" },
  esCambio: { type: String, default: "No" }, // 🔄 "Sí" si el mensajero tiene que recoger algo de vuelta
  detalleCambio: { type: String, default: "" }, // qué devuelve el cliente (sale en la guía)
  comentarios: { type: String, default: "" },
  fechaEntrega: { type: String, default: "" }, // 📅 YYYY-MM-DD (opcional), sale grande en el centro de la guía
  creadoPor: { type: String, default: "" }, // 🙋 usuario que la hizo (solo esa persona o el súper la editan); vacío = guía vieja
  fechaYMD: { type: String, required: true }, // Formato YYYY-MM-DD para el calendario
  fecha: { type: String, required: true }     // Fecha y hora formateada
}, { timestamps: true });

// 🔢 Número único (dic-2026): antes salía de los últimos 6 dígitos del reloj (CS-xxxxxx), que se repiten cada ~16 min,
//    y dos guías quedaban con el mismo número (al pegarla a un empaque o editarla se mezclaban). Si ya existe, se saca otro.
guiaSchema.pre('save', async function () {
  if (!this.isNew) return;
  const Modelo = this.constructor;
  const libre = async (n) => n && !(await Modelo.exists({ numeroGuia: n }));
  if (await libre(this.numeroGuia)) return;
  for (let i = 0; i < 20; i++) {
    const n = `CS-${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
    if (await libre(n)) { this.numeroGuia = n; return; }
  }
  this.numeroGuia = `CS-${Date.now()}`; // 👈 casi imposible llegar aquí
});

export default mongoose.model('Guia', guiaSchema);