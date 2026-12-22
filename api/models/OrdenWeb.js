// models/OrdenWeb.js
// 🛒 Órdenes de la tienda online (checkout del carrito). Se crea al tocar "Pagar" (pendiente)
// y pasa a "pagada" solo cuando Tilopay lo confirma por consult (ver routes/checkoutRoutes.js).
// Precios, envío y total los calcula SIEMPRE el backend desde la BD.
import mongoose from 'mongoose';
import { Contador } from './Pedido.js';

const itemSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    name: String,
    type: String,
    imageSrc: String,
    talla: { type: String, required: true },
    dorsal: { name: String, number: String },
    cantidad: { type: Number, required: true, min: 1 },
    precio: { type: Number, required: true, min: 0 }, // unitario, ya con oferta
    alistado: { por: String, at: Date }, // ✅ check en /ventas-web: quién la alistó y cuándo (vacío = falta)
  },
  { _id: false }
);

const ordenWebSchema = new mongoose.Schema(
  {
    numero: { type: Number, required: true, unique: true },
    orderNumber: { type: String, required: true, unique: true }, // el que se manda a Tilopay (CSW000123)
    token: { type: String, required: true }, // secreto para que solo el cliente vea su resultado
    cliente: {
      cedula: String,
      nombre: String,
      apellidos: String,
      telefono: String,
      telefono2: String, // 📱 otro número (opcional): la guía de mensajero lo lleva en los comentarios; Correos solo usa el primero
      correo: String,
    },
    entrega: {
      tipo: { type: String, enum: ['mensajero', 'correos', 'retiro'], required: true },
      provincia: String,
      canton: String,
      distrito: String,
      senas: String,
      fechaEntrega: String, // 🛵 YYYY-MM-DD que escogió el cliente (solo mensajero); la guía sale con este día
    },
    items: [itemSchema],
    subtotal: { type: Number, required: true },
    envio: { type: Number, required: true },
    total: { type: Number, required: true },
    notas: String,
    empaqueId: String, // 📦 empaque de /empaque que se le armó al pagar (utils/empaqueWeb.js); 'creando' mientras se arma
    carritoId: String, // ⏳ carrito del navegador: sus reservas (utils/reservas.js) se liberan al pagar
    // 🧾 El cliente marcó "Quiero factura electrónica" en el checkout → tiquete ante Hacienda; si no → ticket interno
    facturaElectronica: { type: Boolean, default: true },
    metodoPago: { type: String, enum: ['tarjeta', 'whatsapp'], default: 'tarjeta' }, // whatsapp = pidió por chat (sin pagar en la web)
    estado: { type: String, enum: ['pendiente', 'pagada', 'rechazada'], default: 'pendiente', index: true },
    pagadaAt: Date,
    tilopay: {
      code: String,
      description: String,
      auth: String,
      idTransaccion: String,
      card: String,
      last: String,
      environment: String,
    },
    // 📦 Inventario rebajado al pagar (utils/ordenesWeb.js → rebajarStockOrden)
    stock: {
      estado: { type: String, enum: ['rebajando', 'listo', 'error', 'omitido'] }, // omitido = pago de prueba
      movimientos: [{ _id: false, itemIndex: Number, productId: mongoose.Schema.Types.ObjectId, talla: String, ubicacion: String, cantidad: Number, historyId: String, dorsalesDescontados: [mongoose.Schema.Types.Mixed] }],
      faltantes: [String], // lo que no se pudo rebajar (se vendió en otro lado mientras pagaba)
      error: String,
      at: Date,
    },
    // 🧾 Tiquete electrónico en Alegra (utils/ordenesWeb.js → facturarOrden)
    factura: {
      estado: { type: String, enum: ['facturando', 'lista', 'error', 'omitida'] }, // omitida = pago de prueba
      tipo: { type: String, enum: ['hacienda', 'interno'] }, // electrónica (Hacienda) o interna
      alegraId: String,
      clave: String, // 🔒 Idempotency-Key de Alegra mientras se factura (o si quedó en duda): evita la factura doble
      fechaClave: String,
      claveAt: Date,
      consecutivo: String,
      pdfUrl: String,
      correoEnviado: Boolean,
      error: String,
      at: Date,
    },
    // 🚚 Guía de envío. Se genera SOLA después de facturar (utils/ordenesWeb.js → generarGuiaOrden);
    // si falla, el panel Ventas web la reintenta o la hace a mano (mismos endpoints que /guias).
    guia: {
      estado: { type: String, enum: ['generando', 'lista', 'error', 'omitida'] }, // vacío en guías viejas hechas a mano
      auto: Boolean, // la hizo el sistema (no una persona)
      error: String,
      datos: mongoose.Schema.Types.Mixed, // lo necesario para volver a imprimir el PDF desde el panel
      tipo: { type: String, enum: ['Correos', 'Mensajero'] },
      numero: String,
      fecha: Date,
      por: String,
      correoEnviado: Boolean, // guía de Correos mandada al correo del cliente
      correoError: String,
    },
    // ✉️ Aviso de la venta al correo de la tienda (AVISO_VENTAS_CORREO) → 4º punto del panel
    aviso: {
      estado: { type: String, enum: ['enviando', 'enviado', 'error'] },
      para: String,
      id: String, // id del proveedor (Resend) para rastrearlo en su panel
      error: String,
      at: Date,
    },
  },
  { timestamps: true }
);

export async function siguienteNumeroOrdenWeb() {
  const c = await Contador.findOneAndUpdate({ _id: 'ordenweb' }, { $inc: { seq: 1 } }, { new: true, upsert: true });
  return c.seq;
}

export default mongoose.models.OrdenWeb || mongoose.model('OrdenWeb', ordenWebSchema);
