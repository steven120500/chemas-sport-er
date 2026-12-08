// models/Sinpe.js
// 💸 SINPE Móvil recibidos en la cuenta BCR, leídos de la carpeta "SINPES BCR" de Outlook
// (correo "SINPEMOVIL - Notificación de transacción" de BCR Mensajero). Ver utils/sinpesOutlook.js.
import mongoose from 'mongoose';

const sinpeSchema = new mongoose.Schema({
  referencia: { type: String, required: true, unique: true }, // Número de referencia del BCR
  graphId: { type: String, index: true },                      // id del correo en Outlook
  fecha: { type: Date, index: true },                          // fecha/hora de la transacción (CR)
  fechaYMD: { type: String, index: true },                     // YYYY-MM-DD (CR)
  nombre: { type: String, default: '' },                       // Nombre cliente origen (sin "_")
  telefono: { type: String, default: '' },
  banco: { type: String, default: '' },                        // Entidad origen
  monto: { type: Number, default: 0 },
  motivo: { type: String, default: '' },
  // ✅ "Ya lo usé": para que el mismo comprobante no se cobre dos veces
  usado: {
    por: { type: String, default: '' },
    at: { type: Date, default: null },
    nota: { type: String, default: '' },
  },
}, { timestamps: true });

export default mongoose.models.Sinpe || mongoose.model('Sinpe', sinpeSchema);

// 🔑 Conexión con Outlook (un solo documento): refresh token de Microsoft Graph
const outlookCuentaSchema = new mongoose.Schema({
  clave: { type: String, unique: true, default: 'sinpes' },
  refreshToken: { type: String, default: '' },
  cuenta: { type: String, default: '' },       // correo con el que se conectó
  conectadoPor: { type: String, default: '' },
  conectadoAt: { type: Date, default: null },
  ultimoSync: { type: Date, default: null },
  ultimoError: { type: String, default: '' },
}, { timestamps: true });

export const OutlookCuenta = mongoose.models.OutlookCuenta || mongoose.model('OutlookCuenta', outlookCuentaSchema);
