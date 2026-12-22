// utils/stockAtomico.js
// 🔒 Cambiar un producto sin pisar a otro que lo esté cambiando en el mismo instante.
// Antes se leía el producto, se calculaba y se guardaba el total: con dos ventas a la vez las dos leían "5" y las dos
// guardaban "4". Aquí solo se guarda si los campos leídos siguen iguales; si alguien los cambió, se vuelve a leer y calcular.
import mongoose from 'mongoose';
import Product from '../models/Product.js';
import { invalidarCatalogo } from './catalogoCache.js';

const INTENTOS = 60;
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * calcular(doc) → null (no hay nada que cambiar) o { vigilar: ['tienda'], set: {...}, push: {...}, ...lo que se quiera devolver }.
 * Puede correr varias veces: no debe tener efectos afuera. Devuelve lo de calcular(), o null si no hubo cambio.
 */
export async function cambiarProducto(id, calcular) {
  const _id = new mongoose.Types.ObjectId(String(id));
  for (let i = 0; i < INTENTOS; i++) {
    const doc = await Product.collection.findOne({ _id });
    const cambio = doc && calcular(doc);
    if (!cambio) return null;
    const filtro = { _id };
    for (const campo of cambio.vigilar) filtro[campo] = doc[campo] === undefined ? { $exists: false } : doc[campo];
    const op = { $set: { ...cambio.set, updatedAt: new Date() } };
    if (cambio.push) op.$push = cambio.push;
    const r = await Product.collection.updateOne(filtro, op);
    if (r.matchedCount) {
      invalidarCatalogo(); // ⚡ va directo a la colección: los hooks de Mongoose no corren
      return cambio;
    }
    await esperar(5 + Math.random() * 40);
  }
  throw new Error('El producto está cambiando demasiado seguido. Probá de nuevo.');
}
