// הקמה ראשונית: זמינה רק כשאין אף משתמש במערכת. אחרי יצירת המנהל הראשון היא נסגרת לצמיתות.
import { Router } from 'express';
import { z } from 'zod';
import { q, tx } from '../db.js';
import { parse, AppError } from '../errors.js';
import { hashPassword, setSession } from '../auth.js';
import { audit } from '../audit.js';

const router = Router();

const isSetupNeeded = async () => (await q('select count(*)::int as n from users')).rows[0].n === 0;

router.get('/status', async (_req, res) => {
  res.json({ needed: await isSetupNeeded() });
});

const schema = z.object({
  orgName: z.string().trim().min(2).max(100),
  adminName: z.string().trim().min(2).max(100),
  username: z.string().trim().min(3).max(50).regex(/^[a-zA-Z0-9._-]+$/),
  password: z.string().min(8).max(200),
  address: z.string().trim().max(200).default(''),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  radiusM: z.number().int().min(10).max(5000).default(100),
});

router.post('/', async (req, res) => {
  const b = parse(schema, req.body);
  const hash = await hashPassword(b.password);
  const user = await tx(async (c) => {
    await c.query('select pg_advisory_xact_lock(424242)');
    const n = (await c.query('select count(*)::int as n from users')).rows[0].n;
    if (n > 0) throw new AppError(403, 'SETUP_DONE', 'המערכת כבר הוקמה. יש להתחבר עם חשבון המנהל.');
    const org = (await c.query(
      `insert into organizations (name, slug) values ($1, 'org-' || substr(md5(random()::text), 1, 8)) returning id`, [b.orgName])).rows[0];
    await c.query(`insert into offices (org_id, name, address, lat, lng, radius_m) values ($1, 'משרד הוועד', $2, $3, $4, $5)`,
      [org.id, b.address, b.lat, b.lng, b.radiusM]);
    const u = (await c.query(
      `insert into users (org_id, full_name, username, password_hash, role, job_title)
       values ($1, $2, $3, $4, 'admin', 'מנהל/ת') returning *`, [org.id, b.adminName, b.username, hash])).rows[0];
    req.user = { ...u };
    await audit(c, req, { entity: 'organization', entityId: org.id, action: 'setup', after: { orgName: b.orgName, admin: b.username }, orgId: org.id });
    return u;
  });
  setSession(res, user);
  res.status(201).json({ ok: true });
});

export default router;
