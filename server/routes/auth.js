import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { z } from 'zod';
import { q } from '../db.js';
import { parse, AppError } from '../errors.js';
import { authenticate, setSession, clearSession, verifyPassword, hashPassword } from '../auth.js';
import { audit } from '../audit.js';
import { redeemLoginLink } from '../loginLinks.js';

const router = Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${String(req.body?.username || '').toLowerCase()}`,
  message: { error: { code: 'RATE_LIMIT', message: 'יותר מדי ניסיונות התחברות. נסו שוב בעוד מספר דקות.' } },
});

const loginSchema = z.object({ username: z.string().trim().min(1).max(100), password: z.string().min(1).max(200) });

router.post('/login', loginLimiter, async (req, res) => {
  const { username, password } = parse(loginSchema, req.body);
  const { rows } = await q(
    `select u.*, coalesce(o.active,true) as org_active from users u left join organizations o on o.id=u.org_id
      where lower(u.username) = lower($1)`, [username]);
  const user = rows[0];
  const ok = await verifyPassword(password, user?.password_hash);
  if (!user || !ok || !user.active || !user.org_active) {
    throw new AppError(401, 'BAD_CREDENTIALS', 'שם משתמש או סיסמה שגויים');
  }
  await q('update users set last_login_at = now() where id = $1', [user.id]);
  setSession(res, user);
  res.json({ ok: true, role: user.role, mustChangePassword: user.must_change_password });
});

const linkLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
  message: { error: { code: 'RATE_LIMIT', message: 'יותר מדי ניסיונות. נסו שוב בעוד מספר דקות.' } },
});
const linkSchema = z.object({ token: z.string().min(20).max(100).optional(), code: z.string().max(20).optional() });

// sign in with a personal link (token) or the 6-digit code that came with it
router.post('/link', linkLimiter, async (req, res) => {
  const b = parse(linkSchema, req.body);
  const user = await redeemLoginLink({ token: b.token, code: b.code });
  setSession(res, user, { long: true });
  res.json({ ok: true, role: user.role, fullName: user.full_name });
});

router.post('/logout', (req, res) => {
  clearSession(res);
  res.json({ ok: true });
});

const pwSchema = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(8).max(200) });

router.post('/change-password', authenticate, async (req, res) => {
  const { currentPassword, newPassword } = parse(pwSchema, req.body);
  const { rows } = await q('select password_hash from users where id=$1', [req.user.id]);
  if (!(await verifyPassword(currentPassword, rows[0].password_hash))) {
    throw new AppError(400, 'BAD_PASSWORD', 'הסיסמה הנוכחית שגויה');
  }
  if (currentPassword === newPassword) throw new AppError(400, 'SAME_PASSWORD', 'הסיסמה החדשה חייבת להיות שונה מהקודמת');
  const hash = await hashPassword(newPassword);
  const upd = await q(
    `update users set password_hash=$1, must_change_password=false, token_version=token_version+1, updated_at=now()
      where id=$2 returning *`, [hash, req.user.id]);
  await audit({ query: q }, req, { entity: 'user', entityId: req.user.id, action: 'password_changed' });
  setSession(res, upd.rows[0]);
  res.json({ ok: true });
});

export default router;
