import mongoose from 'mongoose';

// 🔒 Candado de emisión de la Tienda: una fila por venta (el _id es el código que le pone el navegador).
// Evita que un doble toque o un reintento haga dos facturas y rebaje el stock dos veces. Ver utils/emisionTienda.js
const emisionTiendaSchema = new mongoose.Schema({
  _id: String,
  // enviando: en proceso · reintentar: no se supo si salió (se repite con la misma clave) · facturada: ya está en Alegra · lista
  estado: { type: String, default: 'enviando' },
  clave: String,       // Idempotency-Key de Alegra (dura 24 h)
  fecha: String,       // fecha con que se mandó a Alegra (el reintento tiene que ir igual)
  consecutivo: String,
  facturaId: String,
  at: { type: Date, default: Date.now },                                  // inicio del último intento
  creadaAt: { type: Date, default: Date.now, expires: 90 * 24 * 60 * 60 }, // se borra sola a los 90 días
});

export default mongoose.model('EmisionTienda', emisionTiendaSchema);
