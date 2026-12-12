import mongoose from 'mongoose';

// 📄 GUÍA EN PDF EXTERNA de un empaque: a veces otra persona hace la guía y nos pasa el PDF para mandárselo al cliente.
// Se sube desde la tarjeta de /empaque (solo empaques sin guía) y se guarda aquí, en Mongo (no en Cloudinary: es poco
// y así se borra junto con el empaque). Empaque.guia.pdf = { id, nombre } apunta a este documento.
// Los que quedan sin empaque (empaque borrado o guía quitada/cambiada) los borra limpiarEmpaques (utils/empaques.js).
const empaqueGuiaPdfSchema = new mongoose.Schema(
  {
    empaqueId: { type: String, required: true, index: true },
    nombre:    { type: String, default: 'guia.pdf' },
    data:      { type: Buffer, required: true },
    por:       { type: String, default: '' },
  },
  { timestamps: true }
);

export default mongoose.models.EmpaqueGuiaPdf || mongoose.model('EmpaqueGuiaPdf', empaqueGuiaPdfSchema);
