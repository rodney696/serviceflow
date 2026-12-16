import jwt from "jsonwebtoken";
import { query } from "./db.js";

const secret = () => {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error("JWT_SECRET must be set to a random value of at least 32 characters");
  }
  return process.env.JWT_SECRET;
};

export function signToken(user, membership) {
  return jwt.sign({
    sub: user.id,
    org: membership.organization_id,
    role: membership.role,
    sv: membership.session_version ?? 0
  }, secret(), { expiresIn: process.env.ACCESS_TOKEN_TTL || "15m", issuer: "serviceflow" });
}

export function createRequireAuth({
  lookupUser = query,
  verifyToken = token => jwt.verify(token, secret(), { issuer: "serviceflow" })
} = {}) {
  return async function requireAuth(req, res, next) {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) return res.status(401).json({ error: "Требуется авторизация" });

    let claims;
    try {
      claims = verifyToken(token);
    } catch {
      return res.status(401).json({ error: "Недействительная или просроченная сессия" });
    }

    // Database failures must reach Express's error handler, not masquerade as bad credentials.
    const result = await lookupUser(
      `SELECT u.id, u.username, u.email, u.full_name, u.password_changed_at, m.organization_id, m.role, m.permissions, m.session_version
       FROM users u JOIN memberships m ON m.user_id=u.id
       WHERE u.id=$1 AND m.organization_id=$2 AND u.is_active=true AND m.is_active=true`,
      [claims.sub, claims.org]
    );
    if (!result.rowCount) return res.status(401).json({ error: "Учётная запись недоступна" });
    const membershipSessionVersion = Number(result.rows[0].session_version ?? 0);
    if (Number(claims.sv ?? 0) !== membershipSessionVersion) {
      return res.status(401).json({ error: "Сессия отозвана. Войдите снова." });
    }
    const changedAt = result.rows[0].password_changed_at;
    if (changedAt && claims.iat < Math.floor(new Date(changedAt).getTime() / 1000)) {
      return res.status(401).json({ error: "Пароль изменён. Войдите с новым паролем." });
    }
    req.user = result.rows[0];
    return next();
  };
}

export const requireAuth = createRequireAuth();

export function requirePermission(permission) {
  return (req, res, next) => {
    const { role, permissions = {} } = req.user || {};
    if (role === "admin" || permissions[permission] === true) return next();
    return res.status(403).json({ error: "Недостаточно прав" });
  };
}
