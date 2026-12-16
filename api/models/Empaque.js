import mongoose from 'mongoose';
import { Contador } from './Pedido.js';

// 📦 EMPAQUE: el pedido que hay que alistar (ventas por WhatsApp / tienda que salen por guía o las recogen).
// Junta en una tarjeta las camisetas de un cliente (cada una sale de una venta real del historial),
// el check de "ya la alisté", la guía (Mensajero o Correos) y el estado. NO toca stock: el stock lo rebaja la venta.
// Si se agrega una camiseta a un empaque que ya se estaba alistando, entra marcada como "nueva" y la tarjeta vuelve a "Alistando".
// Si se anula la venta, la camiseta queda tachada con "QUITAR" (si ya estaba alistada, hay que sacarla del paquete).

const quienCuando = { por: { type: String, default: '' }, at: { type: Date } };

const itemSchema = new mongoose.Schema(
  {
    historyId:  { type: String, default: '', index: true }, // venta de donde salió (History)
    productId:  { type: String, default: '' },
    camiseta:   { type: String, default: '' }, // "Saprissa Local 26-27 (Nacional)"
    talla:      { type: String, default: '' },
    ubicacion:  { type: String, default: '' }, // Tienda | Bodega 1 | Bodega 2
    dorsal:     { type: String, default: '' }, // "MARIANO #20" (impresión)
    imagen:     { type: String, default: '' },
    vendedor:   { type: String, default: '' },
    agregadoAt: { type: Date, default: Date.now },
    webIndex:   { type: Number, default: undefined }, // 🌐 camiseta N de la orden web (OrdenWeb.items[N]); el check va a las dos
    nueva:      { type: Boolean, default: false }, // 🔴 entró cuando el empaque ya se estaba alistando / ya tenía guía
    alistado:   { type: quienCuando, default: undefined },
    traida:     { type: quienCuando, default: undefined }, // 🏬 ya la trajeron de su bodega/tienda (check de las burbujas)
    noEncontrada: { type: quienCuando, default: undefined }, // ⚠️ fueron a traerla y no estaba (alerta de las burbujas, le avisa a quien creó el empaque)
    cambioDe:   { type: String, default: '' }, // 🔁 reemplazó a esta camiseta que no se encontró (POST /:id/cambiar-camiseta)
    anulada:    { type: quienCuando, default: undefined }, // la venta se anuló
    quitada:    { type: quienCuando, default: undefined }, // confirmaron que la sacaron del paquete
    sacada:     { type: Boolean, default: undefined }, // ✕ la sacaron del empaque (la venta sigue); si estaba alistada queda "QUITAR"
  },
  { _id: true }
);

const empaqueSchema = new mongoose.Schema(
  {
    numero:      { type: Number, unique: true, index: true },
    cliente:     { type: String, required: true, trim: true },
    clienteNorm: { type: String, default: '', index: true }, // sin tildes/mayúsculas, para sugerirlo al vender
    telefono:    { type: String, default: '' },
    entrega:     { type: String, enum: ['', 'tienda', 'mensajero', 'correos'], default: '' },
    pago:        { type: String, enum: ['', 'cancelado', 'debe'], default: '' },
    monto:       { type: Number, default: 0 }, // lo que debe (si pago = debe)
    nota:        { type: String, default: '' },
    // 🗓️ Mayorista: acumula ventas toda la semana y se entrega el día escogido ('YYYY-MM-DD'; '' = empaque normal del día)
    entregaEl:   { type: String, default: '' },
    entregaAntes: { type: String, default: '' }, // 📦 el día que tenía antes de "Se entrega hoy" (para "Ya no se entrega hoy")
    // 🔖 Apartado de una vendedora mayorista (EMPAQUE_APARTADOS, por defecto Angie / Johanna): camisetas guardadas hasta que llegue su pedido
    apartado:    { type: String, default: '' },
    // 🧑‍🔧 Empacador a cargo (uno de EMPAQUE_EMPACADORES, por defecto Ulises / Johan; '' = sin asignar)
    empacador:   { type: String, default: '' },
    // 🌐 Venta de la tienda online (utils/empaqueWeb.js): el empaque se arma solo al pagar
    web:         { type: { ordenId: { type: String, index: true }, orderNumber: String }, default: undefined, _id: false },
    items:       { type: [itemSchema], default: [] },
    guia: {
      type: {
        tipo:   String, // Mensajero | Correos | PDF (guía externa subida en PDF)
        numero: String,
        datos:  mongoose.Schema.Types.Mixed, // para reimprimir el PDF
        at:     Date,
        por:    String,
        camisetas: Number, // cuántas camisetas tenía el empaque al hacerla (para avisar si cambió)
        pdf:    { type: { id: String, nombre: String }, default: undefined, _id: false }, // 📄 guía externa (models/EmpaqueGuiaPdf.js)
        impresa: { type: { por: String, at: Date }, default: undefined, _id: false }, // 🖨️ ya se abrió/descargó para imprimir
        editada: { type: { por: String, at: Date, texto: String }, default: undefined, _id: false }, // ✏️ la editaron en /guias después de pegarla: hay que imprimirla de nuevo
      },
      default: undefined,
    },
    estado:      { type: String, enum: ['Abierto', 'Entregado'], default: 'Abierto', index: true },
    entregado:   { type: quienCuando, default: undefined },
    creadoPor:   { type: String, default: '' },
    cambioAt:    { type: Date, default: Date.now, index: true }, // última vez que entró/salió una camiseta (ordena la lista)
    eventos:     { type: [{ texto: String, por: String, at: { type: Date, default: Date.now }, _id: false }], default: [] },
  },
  { timestamps: true }
);

export const normCliente = (s = '') =>
  String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9ñ ]/g, ' ').replace(/\s+/g, ' ').trim();

empaqueSchema.pre('validate', function (next) {
  this.clienteNorm = normCliente(this.cliente);
  next();
});

export const siguienteNumeroEmpaque = async () => {
  const c = await Contador.findOneAndUpdate({ _id: 'empaque' }, { $inc: { seq: 1 } }, { new: true, upsert: true });
  return c.seq;
};

export default mongoose.models.Empaque || mongoose.model('Empaque', empaqueSchema);
