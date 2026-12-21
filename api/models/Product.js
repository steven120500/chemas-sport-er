import mongoose from "mongoose";
import { invalidarCatalogo } from "../utils/catalogoCache.js"; // ⚡

/* =========================
   TALLAS PERMITIDAS
   ========================= */
const ADULT_SIZES = ['S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL'];
const KID_SIZES   = ['16', '18', '20', '22', '24', '26', '28'];
const BALL_SIZES  = ['3', '4', '5']; 
const KEYCHAIN_SIZES = ['U'];
const ALL_SIZES   = new Set([...ADULT_SIZES, ...KID_SIZES, ...BALL_SIZES, ...KEYCHAIN_SIZES]);

/* =========================
   VALIDADORES
   ========================= */

const imageAnyValidator = {
  validator(v) {
    if (v == null || v === '') return true;
    if (typeof v !== 'string') return false;

    const isData = /^data:image\/(png|jpe?g|webp|heic|heif);base64,/i.test(v);
    const isHttp = /^https?:\/\/\S+/i.test(v);

    return isData || isHttp;
  },
  message: 'Imagen inválida: debe ser data URL base64 o una URL http(s).'
};

const stockValidator = {
  validator(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    for (const [size, qty] of Object.entries(obj)) {
      const n = Number(qty);
      if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) return false;
    }
    return true;
  },
  message: 'Inventario inválido. Debe ser un objeto { talla: cantidad>=0 }.'
};

/* =========================
   SUB-ESQUEMA DE IMÁGENES
   ========================= */
const ImageSchema = new mongoose.Schema(
  {
    public_id: { type: String, trim: true },
    url:       { type: String, trim: true }
  },
  { _id: false }
);

/* =========================
   SUB-ESQUEMA DE OPCIONES DE DORSAL (NUMERACIÓN)
   ========================= */
const DorsalOptionSchema = new mongoose.Schema(
  {
    name:     { type: String, trim: true, default: "" },
    number:   { type: String, trim: true, default: "" },
    quantity: { type: Number, default: 0 }, 
    imageUrl: { type: String, trim: true, default: "" }
  },
  { _id: false }
);

/* =========================
   SCHEMA PRINCIPAL
   ========================= */
const productSchema = new mongoose.Schema(
  {
    name:  { type: String, required: true, trim: true, maxlength: 150 },
    price: { type: Number, required: true, min: 0 },
    discountPrice: { type: Number, default: 0, min: 0 },

    imageSrc: { type: String, trim: true, maxlength: 600, validate: imageAnyValidator },

    images: { type: [ImageSchema], default: [] },

    // 🔥 LAS 3 UBICACIONES DE INVENTARIO 🔥
    tienda: { type: Object, default: {}, validate: stockValidator },
    stock: { type: Object, required: true, default: {}, validate: stockValidator },
    bodega: { type: Object, default: {}, validate: stockValidator },

    type: { type: String, required: true, trim: true, maxlength: 40 },

    imageAlt: { type: String, trim: true, maxlength: 150 },

    /* =========================
       NUEVOS CAMPOS PARA POPULARES
       ========================= */
    popularCountHistory: {
      type: [
        {
          date: { type: String },
          quantity: { type: Number },
        }
      ],
      default: []
    },

    isPopular: {
      type: Boolean,
      default: false
    },

    /* =========================
       NUEVO CAMPO PARA OCULTAR PRODUCTOS
       ========================= */
    hidden: {
      type: Boolean,
      default: false
    },

    /* =========================
       NUEVO CAMPO PARA MUNDIAL 2026
       ========================= */
    isMundial2026: {
      type: Boolean,
      default: false
    },

    /* =========================
       🔥 NUEVO CAMPO PARA TEMPORADA 26-27 🔥
       ========================= */
    isTemporada2627: {
      type: Boolean,
      default: false
    },

    /* =========================
       🔥 NUEVOS CAMPOS PARA PERSONALIZACIÓN DE DORSALES (NUMERABLE) 🔥
       ========================= */
    isNumerable: {
      type: Boolean,
      default: false
    },
    
    // 🔥 NUEVO CAMPO PARA SABER QUÉ TIPOGRAFÍA USAR 🔥
    teamFont: {
      type: String,
      enum: ['barca', 'barca_visita', 'barca_tercera', 'madrid', 'madrid_rosa', 'madrid_verde', 'boca', 'river', 'saprissa', 'saprissa_visita', 'boca_visita', 'none'],
      default: 'barca'
    },

    dorsalOptions: {
      type: [DorsalOptionSchema],
      default: []
    },

    /* =========================
       NUEVOS CAMPOS PARA BLOQUEO (CANDADO)
       ========================= */
    lockedBy: { 
      type: String, 
      default: null 
    },
    lockedAt: { 
      type: Date, 
      default: null 
    },
    // Últimas ediciones guardadas (edicionId del editor): un reintento no vuelve a rebajar. No sale en las consultas.
    edicionesAplicadas: { type: [String], default: undefined, select: false }
  },
  { timestamps: true }
);

/* =========================
   HOOKS Y LIMPIEZAS
   ========================= */
productSchema.pre('validate', function (next) {
  if (typeof this.price === 'number' && Number.isFinite(this.price)) {
    this.price = Math.trunc(this.price);
  }
  if (typeof this.discountPrice === 'number' && Number.isFinite(this.discountPrice)) {
    this.discountPrice = Math.trunc(this.discountPrice);
  }
  next();
});

/* =========================
   ÍNDICES
   ========================= */
productSchema.index({ createdAt: -1 });
productSchema.index({ name: 1 });
productSchema.index({ type: 1 });
productSchema.index({ price: 1, createdAt: -1 });

/* =========================
   SALIDA JSON LIMPIA
   ========================= */
productSchema.set('toJSON', {
  virtuals: false,
  versionKey: false,
  transform: (_doc, ret) => {
    ret.id = String(ret._id);
    delete ret._id;
    return ret;
  },
});

productSchema.set('toObject', { virtuals: false, versionKey: false });
productSchema.set('minimize', true);
productSchema.set('strictQuery', true);

// ⚡ Cualquier escritura de productos borra la caché del catálogo público (utils/catalogoCache.js)
const OPS_ESCRITURA_QUERY = ['findOneAndUpdate', 'findOneAndDelete', 'findOneAndReplace', 'updateOne', 'updateMany', 'replaceOne', 'deleteOne', 'deleteMany'];
productSchema.post(OPS_ESCRITURA_QUERY, { document: false, query: true }, () => invalidarCatalogo());
productSchema.post(['save', 'updateOne', 'deleteOne'], { document: true, query: false }, () => invalidarCatalogo());
productSchema.post('insertMany', () => invalidarCatalogo());
productSchema.post('bulkWrite', () => invalidarCatalogo());

export default mongoose.model('Product', productSchema);