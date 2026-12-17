import express from 'express';
import Guia from '../models/Guia.js';

import { requireAuth } from '../middleware/auth.js';
import { sincronizarGuiaEnEmpaques } from '../utils/empaques.js';
import { lugarSinMensajero, mensajeSinMensajero } from '../utils/coberturaMensajero.js';

const router = express.Router();

// Guardar nueva guía
const CAMPOS_GUIA = ['numeroGuia', 'nombre', 'provincia', 'canton', 'distrito', 'telefono', 'debe', 'monto',
  'meterRaspa', 'esMayorista', 'nombreMayorista', 'esCambio', 'detalleCambio', 'comentarios', 'fechaEntrega', 'fechaYMD', 'fecha'];
const soloCamposGuia = (body = {}) =>
  Object.fromEntries(CAMPOS_GUIA.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));

// 🔑 Solo edita una guía quien la creó (creadoPor) o el súper usuario. Las de ventas web ("Tienda Online"), también el perfil tienda.
//    Las viejas sin creadoPor (antes de dic-2026 no se guardaba) las sigue editando cualquiera.
const sinTildes = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const puedeEditarGuia = (user, guia) => {
  const dueno = sinTildes(guia?.creadoPor);
  if (user?.isSuperUser || !dueno || dueno === sinTildes(user?.name)) return true;
  const esTienda = (user?.roles || []).includes('tienda') || sinTildes(user?.name).includes('tienda');
  return dueno === 'tienda online' && esTienda;
};
const conPermiso = (req, guia) => ({ ...(guia.toObject ? guia.toObject() : guia), puedeEditar: puedeEditarGuia(req.user, guia) });

router.use(requireAuth);

router.post('/', async (req, res) => {
  try {
    const datos = soloCamposGuia(req.body);
    // 🚫 Cot y Tierra Blanca (Cartago) están fuera de la cobertura del mensajero
    const sinMsj = lugarSinMensajero(datos.provincia, datos.canton, datos.distrito);
    if (sinMsj) return res.status(400).json({ error: mensajeSinMensajero(sinMsj) });
    const nuevaGuia = new Guia({ ...datos, creadoPor: req.user.name });
    const saved = await nuevaGuia.save();
    res.status(200).json({ success: true, guia: conPermiso(req, saved) });
  } catch (error) {
    console.error("Error al guardar guía:", error);
    res.status(500).json({ error: "Error al guardar la guía en la base de datos." });
  }
});

// Obtener todas las guías (o filtradas por fecha si mandan ?fecha=YYYY-MM-DD)
router.get('/', async (req, res) => {
  try {
    const { fecha } = req.query;
    const filtro = fecha ? { fechaYMD: fecha } : {};
    const guias = await Guia.find(filtro).sort({ createdAt: -1 });
    res.status(200).json({ success: true, items: guias.map((g) => conPermiso(req, g)) });
  } catch (error) {
    console.error("Error al obtener guías:", error);
    res.status(500).json({ error: "Error al consultar las guías." });
  }
});

// ✏️ Editar una guía (monto, deuda, datos del destinatario, comentarios...)
router.put('/:id', async (req, res) => {
  try {
    const cambios = soloCamposGuia(req.body);
    delete cambios.fechaYMD; // 👈 la fecha de creación no se cambia al editar
    delete cambios.fecha;
    const actual = await Guia.findById(req.params.id).lean();
    if (!actual) return res.status(404).json({ error: "Guía no encontrada." });
    if (!puedeEditarGuia(req.user, actual)) return res.status(403).json({ error: `Solo ${actual.creadoPor} o el súper usuario pueden editar esta guía.` });
    if (['provincia', 'canton', 'distrito'].some((k) => cambios[k] !== undefined)) {
      const dir = { ...actual, ...cambios };
      const sinMsj = lugarSinMensajero(dir.provincia, dir.canton, dir.distrito);
      if (sinMsj) return res.status(400).json({ error: mensajeSinMensajero(sinMsj) });
    }
    const guia = await Guia.findByIdAndUpdate(req.params.id, cambios, { new: true, runValidators: true });
    if (!guia) return res.status(404).json({ error: "Guía no encontrada." });
    // 📦 Si está pegada a un empaque, el empaque se queda con la versión nueva (para imprimir el PDF bien)
    const empaques = await sincronizarGuiaEnEmpaques(guia, req.user?.name || '', req.app.get('io'));
    res.status(200).json({ success: true, guia: conPermiso(req, guia), empaques });
  } catch (error) {
    console.error("Error al editar guía:", error);
    res.status(500).json({ error: "Error al editar la guía." });
  }
});

// Eliminar una guía
router.delete('/:id', async (req, res) => {
  try {
    await Guia.findByIdAndDelete(req.params.id);
    res.status(200).json({ success: true, message: "Guía eliminada" });
  } catch (error) {
    res.status(500).json({ error: "Error al eliminar la guía." });
  }
});

export default router;