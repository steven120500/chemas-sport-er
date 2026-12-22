import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { rutaAnular } from '../utils/anularVenta.js';

const router = express.Router();

// 🗑️ ANULAR VENTA: devuelve el stock y la saca de comisiones (utils/anularVenta.js)
router.post('/anular/:id', requireAuth, rutaAnular);

export default router;
