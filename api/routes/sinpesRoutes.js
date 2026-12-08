// routes/sinpesRoutes.js
// 💸 /api/sinpes — Validación de SINPEs (correos de BCR reenviados de Outlook a Gmail, etiqueta "sinpes").
// Ver: cualquier usuario con sesión. Se guardan solo los últimos SINPES_RETENCION_DIAS (8) días.
import express from 'express';
import Sinpe, { SinpesEstado } from '../models/Sinpe.js';
import { requireAuth, escapeRegex } from '../middleware/auth.js';
import { correoConfigurado, cuentaCorreo, sincronizarSinpes } from '../utils/sinpesCorreo.js';

const router = express.Router();

// 👥 Lo ven todos los que trabajan (cualquier sesión iniciada)
const requireSinpes = requireAuth;

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const POR_PAGINA = 50;

// 🔌 Estado de la lectura del correo
router.get('/estado', requireSinpes, async (_req, res) => {
  try {
    const e = await SinpesEstado.findOne({ clave: 'sinpes' }).lean();
    res.json({
      configurado: correoConfigurado(),
      conectado: correoConfigurado(),
      cuenta: cuentaCorreo(),
      ultimoSync: e?.ultimoSync || null,
      ultimoError: e?.ultimoError || '',
      ultimoRechazo: e?.ultimoRechazo || '',      // 🚨 último correo falso descartado (no lo mandó BCR)
      ultimoRechazoAt: e?.ultimoRechazoAt || null,
    });
  } catch {
    res.status(500).json({ error: 'No se pudo leer el estado del correo' });
  }
});

// 🔄 Revisar el correo ya
router.post('/sincronizar', requireSinpes, async (req, res) => {
  try {
    const r = await sincronizarSinpes({ todo: req.body?.todo === true && req.user.isSuperUser });
    res.json(r);
  } catch (err) {
    res.status(502).json({ error: err.message || 'No se pudo leer el correo' });
  }
});

// 📋 Lista
router.get('/', requireSinpes, async (req, res) => {
  try {
    const { desde, hasta, q } = req.query;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const filtro = {};
    if (YMD.test(desde || '') || YMD.test(hasta || '')) {
      filtro.fechaYMD = {};
      if (YMD.test(desde || '')) filtro.fechaYMD.$gte = desde;
      if (YMD.test(hasta || '')) filtro.fechaYMD.$lte = hasta;
    }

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

    const [lista, total] = await Promise.all([
      Sinpe.find(filtro).sort({ fecha: -1 }).skip((page - 1) * POR_PAGINA).limit(POR_PAGINA).lean(),
      Sinpe.countDocuments(filtro),
    ]);
    res.json({
      sinpes: lista,
      total,
      page,
      paginas: Math.max(1, Math.ceil(total / POR_PAGINA)),
    });
  } catch (err) {
    console.error('💸 SINPEs: error listando', err);
    res.status(500).json({ error: 'No se pudieron cargar los SINPEs' });
  }
});

export default router;
