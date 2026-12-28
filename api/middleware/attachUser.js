import jwt from "jsonwebtoken";
import User from "../models/User.js";
import { rolesEfectivos } from "./auth.js";

/**
 * Lee el JWT del header Authorization ("Bearer <token>") y, si es válido y el usuario
 * sigue existiendo, deja en req.user: { id, name, roles, isSuperUser }.
 * Sin token (o token inválido/expirado) la petición sigue como anónima: cada ruta decide
 * con requireAuth / requireRole si la acepta.
 *
 * ⚠️ Los headers x-super / x-admin / x-roles que manda el frontend viejo YA NO dan permisos.
 */
export default async function attachUser(req, _res, next) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;

  if (token && process.env.JWT_SECRET) {
    try {
      const payload = jwt.verify(token, process.env.JWT_SECRET);
      const dbUser = await User.findById(payload.id).lean();
      if (dbUser) {
        req.user = {
          id: String(dbUser._id),
          name: dbUser.username,
          roles: rolesEfectivos(dbUser), // 👈 tienda = también edit
          isSuperUser: dbUser.isSuperUser || false,
        };
      }
    } catch (err) {
      // 🛟 Falló la base (no el token): "probá de nuevo", no 401 (el 401 cierra la sesión y se pierde lo que se estaba editando)
      if (!["TokenExpiredError", "JsonWebTokenError", "NotBeforeError"].includes(err?.name)) {
        console.error("⚠️ No se pudo revisar la sesión:", err?.message);
        return _res.status(503).json({ error: "El servidor no pudo revisar la sesión. Probá de nuevo." });
      }
      // token vencido o alterado: se trata como anónimo (sin volcar el error completo en los logs)
      if (err?.name !== "TokenExpiredError") console.warn("JWT inválido:", err?.name || "error");
    }
  }

  next();
}
