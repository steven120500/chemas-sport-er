// models/Sinpe.js
// 💸 SINPE Móvil recibidos en la cuenta BCR (correo "SINPEMOVIL - Notificación de transacción" de BCR Mensajero),
// que BCR manda directo a un Gmail. Ver utils/sinpesCorreo.js.
import mongoose from 'mongoose';

const sinpeSchema = new mongoose.Schema({
  referencia: { type: String, required: true, unique: true }, // Número de referencia del BCR
  correoId: { type: String },                                  // Message-ID del correo
  fecha: { type: Date, index: true },                          // fecha/hora de la transacción (CR)
  fechaYMD: { type: String, index: true },                     // YYYY-MM-DD (CR)
  nombre: { type: String, default: '' },                       // Nombre cliente origen (sin "_")
  telefono: { type: String, default: '' },
  banco: { type: String, default: '' },                        // Entidad origen
  monto: { type: Number, default: 0 },
  motivo: { type: String, default: '' },
  verificado: { type: Boolean, default: false },              // 🔒 pasó la revisión de firma de BCR (Authentication-Results de Gmail)
}, { timestamps: true });

export default mongoose.models.Sinpe || mongoose.model('Sinpe', sinpeSchema);

// 🔄 Estado de la lectura del correo (un solo documento)
const sinpesEstadoSchema = new mongoose.Schema({
  clave: { type: String, unique: true, default: 'sinpes' },
  ultimoSync: { type: Date, default: null },
  ultimoError: { type: String, default: '' },
  // 🚨 Último correo que parecía SINPE pero no venía firmado por BCR (posible estafa)
  ultimoRechazo: { type: String, default: '' },
  ultimoRechazoAt: { type: Date, default: null },
}, { timestamps: true });

export const SinpesEstado = mongoose.models.SinpesEstado || mongoose.model('SinpesEstado', sinpesEstadoSchema);
