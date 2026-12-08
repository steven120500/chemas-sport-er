// routes/sinpesRoutes.js
// 💸 /api/sinpes — Validación de SINPEs (correos de BCR en la carpeta "SINPES BCR" de Outlook).
// Ver: súper usuario y perfil tienda (como /ventas-web). Conectar/desconectar Outlook: solo súper usuario.
import express from 'express';
import Sinpe, { OutlookCuenta } from '../models/Sinpe.js';
import { requireSuper, escapeRegex } from '../middleware/auth.js';
import {
  outlookConfigurado, iniciarConexion, estadoConexion, desconectar, sincronizarSinpes,
} from '../utils/sinpesOutlook.js';

const router = express.Router();

const requireSinpes = (req, res, next) => {
  if (!req.user?.id) return res.status(401).json({ error: 'Necesitás iniciar sesión.', code: 'AUTH_REQUIRED' });
  const u = req.user;
  if (u.isSuperUser || (u.roles || []).includes('tienda') || (u.roles || []).includes('sinpes') || String(u.name || '').toLowerCase().includes('tienda')) return next();
  return res.status(403).json({ error: 'No tenés permisos para esta acción.', code: 'FORBIDDEN' });
};

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const POR_PAGINA = 50;

// 🔌 Estado de la conexión con Outlook
router.get('/estado', requireSinpes, async (req, res) => {
  try {
    const cta = await OutlookCuenta.findOne({ clave: 'sinpes' }).lean();
    res.json({
      configurado: outlookConfigurado(),
      conectado: Boolean(cta?.refreshToken),
      cuenta: cta?.cuenta || '',
      ultimoSync: cta?.ultimoSync || null,
      ultimoError: cta?.ultimoError || '',
      conexion: req.user.isSuperUser ? estadoConexion() : null,
    });
  } catch {
    res.status(500).json({ error: 'No se pudo leer el estado de Outlook' });
  }
});

router.post('/conectar', requireSuper, async (req, res) => {
  try {
    res.json(await iniciarConexion(req.user.name));
  } catch (err) {
    res.status(500).json({ error: err?.response?.data?.error_description || err.message || 'No se pudo iniciar la conexión' });
  }
});

router.post('/desconectar', requireSuper, async (_req, res) => {
  try {
    await desconectar();
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'No se pudo desconectar' });
  }
});

// 🔄 Revisar Outlook ya
router.post('/sincronizar', requireSinpes, async (req, res) => {
  try {
    const r = await sincronizarSinpes({ todo: req.body?.todo === true && req.user.isSuperUser });
    res.json(r);
  } catch (err) {
    res.status(502).json({ error: err.message || 'No se pudo leer Outlook' });
  }
});

// 📋 Lista + totales
router.get('/', requireSinpes, async (req, res) => {
  try {
    const { desde, hasta, q, usado } = req.query;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const filtro = {};
    if (YMD.test(desde || '') || YMD.test(hasta || '')) {
      filtro.fechaYMD = {};
      if (YMD.test(desde || '')) filtro.fechaYMD.$gte = desde;
      if (YMD.test(hasta || '')) filtro.fechaYMD.$lte = hasta;
    }
    if (usado === 'si') filtro['usado.at'] = { $ne: null };
    if (usado === 'no') filtro['usado.at'] = null;

    // 🔎 Cada palabra debe aparecer en nombre, motivo, banco, referencia o teléfono; un número también busca el monto
    const texto = String(q || '').trim().slice(0, 80);
    if (texto) {
      const y = texto.split(/\s+/).filter(Boolean).map((p) => {
        const re = new RegExp(escapeRegex(p), 'i');
        const o = [{ nombre: re }, { motivo: re }, { banco: re }, { referencia: re }, { telefono: re }];
        const num = Number(p.replace(/[₡.,\s]/g, ''));
        if (/^[₡\d.,]+$/.test(p) && Number.isFinite(num) && num > 0) o.push({ monto: num });
        return { $or: o };
      });
      filtro.$and = y;
    }

    const [lista, total, agg] = await Promise.all([
      Sinpe.find(filtro).sort({ fecha: -1 }).skip((page - 1) * POR_PAGINA).limit(POR_PAGINA).lean(),
      Sinpe.countDocuments(filtro),
      Sinpe.aggregate([
        { $match: filtro },
        {
          $group: {
            _id: null,
            monto: { $sum: '$monto' },
            cantidad: { $sum: 1 },
            sinUsar: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$usado.at', null] }, null] }, 1, 0] } },
          },
        },
      ]),
    ]);
    res.json({
      sinpes: lista,
      total,
      page,
      paginas: Math.max(1, Math.ceil(total / POR_PAGINA)),
      totales: { monto: agg[0]?.monto || 0, cantidad: agg[0]?.cantidad || 0, sinUsar: agg[0]?.sinUsar || 0 },
    });
  } catch (err) {
    console.error('💸 SINPEs: error listando', err);
    res.status(500).json({ error: 'No se pudieron cargar los SINPEs' });
  }
});

// ✅ Marcar / desmarcar "ya lo usé"
router.post('/:id/usado', requireSinpes, async (req, res) => {
  try {
    const listo = req.body?.listo !== false;
    const nota = String(req.body?.nota || '').trim().slice(0, 200);
    const s = await Sinpe.findByIdAndUpdate(
      req.params.id,
      { usado: listo ? { por: req.user.name || '', at: new Date(), nota } : { por: '', at: null, nota: '' } },
      { new: true }
    ).lean();
    if (!s) return res.status(404).json({ error: 'SINPE no encontrado' });
    res.json(s);
  } catch {
    res.status(500).json({ error: 'No se pudo actualizar' });
  }
});

export default router;
