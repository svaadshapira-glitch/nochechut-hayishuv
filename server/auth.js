import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { config } from './config.js';
import { q } from './db.js';
import { AppError } from './errors.js';

const DUMMY_HASH = bcrypt.hashSync('timing-safe-dummy', 10);

export const hashPassword = (pw) => bcrypt.hash(pw, 12);
export const verifyPassword = (pw, hash) => bcrypt.compare(pw, hash || DUMMY_HASH);

// long = device paired with a personal link (employees): stays signed in for a year
export function setSession(res, user, { long = false } = {}) {
  const hours = long ? 365 * 24 : config.sessionHours;
  const token = jwt.sign({ sub: user.id, ver: user.token_version }, config.jwtSecret, {
    expiresIn: `${hours}h`, algorithm: 'HS256',
  });
  res.cookie(config.cookieName, token, {
    httpOnly: true,
    secure: config.isProd,
    sameSite: 'strict',
    maxAge: hours * 3600 * 1000,
    path: '/',
  });
}

export function clearSession(res) {
  res.clearCookie(config.cookieName, { path: '/' });
}

// Paths allowed while the user must still replace a temporary password
const PW_CHANGE_ALLOWED = new Set(['/api/me', '/api/auth/change-password', '/api/auth/logout']);

export async function authenticate(req, _res, next) {
  const token = req.cookies?.[config.cookieName];
  if (!token) throw new AppError(401, 'UNAUTHENTICATED', 'יש להתחבר למערכת');
  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
  } catch {
    throw new AppError(401, 'UNAUTHENTICATED', 'פג תוקף ההתחברות, יש להתחבר מחדש');
  }
  const { rows } = await q(
    `select u.id, u.org_id, u.full_name, u.username, u.role, u.active, u.token_version,
            u.must_change_password, u.link_login, o.name as org_name, o.timezone, coalesce(o.active, true) as org_active
       from users u left join organizations o on o.id = u.org_id
      where u.id = $1`, [payload.sub]);
  const user = rows[0];
  if (!user || !user.active || !user.org_active || user.token_version !== payload.ver) {
    throw new AppError(401, 'UNAUTHENTICATED', 'יש להתחבר מחדש');
  }
  user.timezone ||= 'Asia/Jerusalem';
  req.user = user;
  if (user.must_change_password && !PW_CHANGE_ALLOWED.has(req.originalUrl.split('?')[0])) {
    throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'יש להחליף סיסמה זמנית לפני המשך');
  }
  next();
}

export const requireRole = (...roles) => (req, _res, next) => {
  if (!roles.includes(req.user.role)) throw new AppError(403, 'FORBIDDEN', 'אין הרשאה לפעולה זו');
  next();
};

// CSRF defence-in-depth (on top of SameSite=Strict): state-changing API calls must carry a custom header
export function csrfGuard(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'nochechut') throw new AppError(403, 'CSRF', 'בקשה לא מורשית');
  next();
}
