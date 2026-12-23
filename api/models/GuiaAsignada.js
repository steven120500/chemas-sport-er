// models/GuiaAsignada.js
// 🔒 Guías (Mensajero / Correos) ya pegadas a un empaque: una guía solo se asigna una vez (pedido del dueño, dic-2026).
// Vive aparte del empaque porque los empaques viejos se borran a los pocos días y la guía seguiría pareciendo libre.
// El _id es "Tipo:numero", así dos personas no la pueden asignar en el mismo instante. Ver utils/guiaAsignada.js.
import mongoose from 'mongoose';

const guiaAsignadaSchema = new mongoose.Schema({
  _id:       { type: String }, // "Mensajero:CS-123456"
  empaqueId: { type: String, required: true },
  empaque:   { type: Number }, // número de la tarjeta (#N)
  cliente:   { type: String, default: '' },
  por:       { type: String, default: '' },
}, { timestamps: true });

export default mongoose.models.GuiaAsignada || mongoose.model('GuiaAsignada', guiaAsignadaSchema);
