import { Router } from 'express';
import { z } from 'zod';
import { q, tx } from '../db.js';
import { parse, AppError } from '../errors.js';
import { hashPassword } from '../auth.js';
import { audit } from '../audit.js';
import { FLAG_LABELS } from '../geo.js';
import { buildAttendanceWorkbook } from '../reports.js';
import { createLoginLink } from '../loginLinks.js';
import crypto from 'node:crypto';

const router = Router();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const localDT = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
const id = z.coerce.number().int().positive();
const reason = z.string().trim().min(3, 'reason').max(500);

const SHIFT_SELECT = `s.id, s.user_id, u.full_name, s.start_at, s.end_at,
  extract(epoch from (coalesce(s.end_at, now()) - s.start_at))::int as seconds,
  s.start_lat, s.start_lng, s.start_accuracy_m, s.start_distance_m, s.start_verified, s.start_flags,
  s.end_lat, s.end_lng, s.end_accuracy_m, s.end_distance_m, s.end_verified, s.end_flags,
  s.suspicious, s.reviewed_at, s.source, s.edited, s.note,
  to_char(s.start_at at time zone $TZ, 'YYYY-MM-DD') as day`;
const shiftSelect = (tzParam) => SHIFT_SELECT.replace('$TZ', tzParam);

async function getUserInOrg(c, userId, orgId) {
  const { rows } = await c.query('select * from users where id=$1 and org_id=$2', [userId, orgId]);
  if (!rows[0]) throw new AppError(404, 'NOT_FOUND', 'העובד לא נמצא');
  return rows[0];
}
const publicUser = ({ password_hash, token_version, ...u }) => u;

// ---------------- dashboard ----------------
router.get('/dashboard', async (req, res) => {
  const { org_id: org, timezone: tz } = req.user;
  const [emps, attempts, suspicious] = await Promise.all([
    q(`select u.id, u.full_name, u.job_title, u.role,
              o.start_at as open_since, o.start_distance_m as open_distance, o.suspicious as open_suspicious,
              coalesce((select sum(extract(epoch from (coalesce(s.end_at, now()) - s.start_at)))::int from shifts s
                 where s.user_id=u.id and s.deleted_at is null
                   and s.start_at >= date_trunc('day', now() at time zone $2) at time zone $2), 0) as today_seconds,
              (select max(s.end_at) from shifts s where s.user_id=u.id and s.deleted_at is null
                   and s.start_at >= date_trunc('day', now() at time zone $2) at time zone $2) as last_exit
         from users u
         left join shifts o on o.user_id=u.id and o.end_at is null and o.deleted_at is null
        where u.org_id=$1 and u.active
        order by (o.start_at is null), u.full_name`, [org, tz]),
    q(`select a.id, a.action, a.code, a.distance_m, a.accuracy_m, a.flags, a.created_at, u.full_name
         from location_attempts a join users u on u.id=a.user_id
        where a.org_id=$1 and (not a.accepted or jsonb_array_length(a.flags) > 0)
          and a.created_at > now() - interval '7 days'
        order by a.created_at desc limit 15`, [org]),
    q(`select count(*)::int as n from shifts where org_id=$1 and suspicious and reviewed_at is null and deleted_at is null`, [org]),
  ]);
  res.json({
    employees: emps.rows,
    presentCount: emps.rows.filter((e) => e.open_since).length,
    todaySeconds: emps.rows.reduce((s, e) => s + e.today_seconds, 0),
    pendingReview: suspicious.rows[0].n,
    attempts: attempts.rows,
    flagLabels: FLAG_LABELS,
  });
});

// ---------------- users ----------------
router.get('/users', async (req, res) => {
  const { rows } = await q(
    `select id, full_name, username, role, job_title, phone, active, must_change_password, link_login, last_login_at, created_at
       from users where org_id=$1 order by active desc, full_name`, [req.user.org_id]);
  res.json({ users: rows });
});

const userCreate = z.object({
  fullName: z.string().trim().min(2).max(100),
  username: z.string().trim().min(3).max(50).regex(/^[a-zA-Z0-9._-]+$/).optional(),
  password: z.string().min(8).max(200).optional(),
  role: z.enum(['employee', 'admin']).default('employee'),
  jobTitle: z.string().trim().max(100).default(''),
  phone: z.string().trim().max(30).default(''),
});

const linkUrl = (req, token) => `${req.protocol}://${req.get('host')}/join#t=${token}`;

// Employees sign in with a personal link (no username/password). Admins need a password.
router.post('/users', async (req, res) => {
  const b = parse(userCreate, req.body);
  const linkLogin = b.role === 'employee' && !b.password;
  if (!linkLogin && (!b.username || !b.password)) throw new AppError(400, 'VALIDATION', 'למנהל יש להגדיר שם משתמש וסיסמה');
  const username = linkLogin ? `u-${crypto.randomBytes(5).toString('hex')}` : b.username;
  const hash = await hashPassword(linkLogin ? crypto.randomBytes(32).toString('hex') : b.password);
  const out = await tx(async (c) => {
    const exists = await c.query('select 1 from users where lower(username)=lower($1)', [username]);
    if (exists.rowCount) throw new AppError(409, 'USERNAME_TAKEN', 'שם המשתמש כבר תפוס');
    const { rows } = await c.query(
      `insert into users (org_id, full_name, username, password_hash, role, job_title, phone, must_change_password, link_login)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
      [req.user.org_id, b.fullName, username, hash, b.role, b.jobTitle, b.phone, !linkLogin, linkLogin]);
    await audit(c, req, { entity: 'user', entityId: rows[0].id, action: 'created', after: publicUser(rows[0]) });
    const link = linkLogin ? await createLoginLink(c, rows[0].id, req.user.id) : null;
    return { user: rows[0], link };
  });
  res.status(201).json({
    user: publicUser(out.user),
    link: out.link && { url: linkUrl(req, out.link.token), code: out.link.code, expiresAt: out.link.expiresAt },
  });
});

router.post('/users/:id/login-link', async (req, res) => {
  const userId = parse(id, req.params.id);
  const link = await tx(async (c) => {
    const u = await getUserInOrg(c, userId, req.user.org_id);
    if (!u.active) throw new AppError(400, 'INACTIVE', 'העובד/ת אינו/ה פעיל/ה');
    if (u.role !== 'employee') throw new AppError(400, 'ADMIN_LINK', 'כניסה בקישור זמינה לעובדים בלבד. למנהלים — איפוס סיסמה.');
    const l = await createLoginLink(c, userId, req.user.id);
    await c.query('update users set link_login = true where id=$1', [userId]);
    await audit(c, req, { entity: 'user', entityId: userId, action: 'login_link' });
    return l;
  });
  res.json({ url: linkUrl(req, link.token), code: link.code, expiresAt: link.expiresAt });
});

const userPatch = z.object({
  fullName: z.string().trim().min(2).max(100).optional(),
  role: z.enum(['employee', 'admin']).optional(),
  jobTitle: z.string().trim().max(100).optional(),
  phone: z.string().trim().max(30).optional(),
  active: z.boolean().optional(),
});

router.patch('/users/:id', async (req, res) => {
  const userId = parse(id, req.params.id);
  const b = parse(userPatch, req.body);
  if (userId === req.user.id && (b.active === false || (b.role && b.role !== req.user.role))) {
    throw new AppError(400, 'SELF_CHANGE', 'לא ניתן לשנות את ההרשאה או לבטל את החשבון של עצמך');
  }
  const user = await tx(async (c) => {
    const before = await getUserInOrg(c, userId, req.user.org_id);
    if (before.role === 'super_admin') throw new AppError(403, 'FORBIDDEN', 'אין הרשאה');
    if (b.active === false) await assertNoOpenShift(c, userId);
    const { rows } = await c.query(
      `update users set full_name=coalesce($2,full_name), role=coalesce($3,role), job_title=coalesce($4,job_title),
              phone=coalesce($5,phone), active=coalesce($6,active),
              token_version = token_version + case when $6::boolean is false or ($3::text is not null and $3 <> role) then 1 else 0 end,
              updated_at=now()
        where id=$1 returning *`,
      [userId, b.fullName ?? null, b.role ?? null, b.jobTitle ?? null, b.phone ?? null, b.active ?? null]);
    await audit(c, req, { entity: 'user', entityId: userId, action: 'updated', before: publicUser(before), after: publicUser(rows[0]) });
    return rows[0];
  });
  res.json({ user: publicUser(user) });
});

async function assertNoOpenShift(c, userId) {
  const open = await c.query('select 1 from shifts where user_id=$1 and end_at is null and deleted_at is null', [userId]);
  if (open.rowCount) throw new AppError(409, 'HAS_OPEN_SHIFT', 'לעובד יש משמרת פתוחה — יש לסגור אותה קודם');
}

// "remove" = deactivate. History is kept for payroll / legal reasons.
router.delete('/users/:id', async (req, res) => {
  const userId = parse(id, req.params.id);
  if (userId === req.user.id) throw new AppError(400, 'SELF_CHANGE', 'לא ניתן להסיר את עצמך');
  await tx(async (c) => {
    const before = await getUserInOrg(c, userId, req.user.org_id);
    await assertNoOpenShift(c, userId);
    await c.query('update users set active=false, token_version=token_version+1, updated_at=now() where id=$1', [userId]);
    await audit(c, req, { entity: 'user', entityId: userId, action: 'deactivated', before: publicUser(before) });
  });
  res.json({ ok: true });
});

router.post('/users/:id/reset-password', async (req, res) => {
  const userId = parse(id, req.params.id);
  const { password } = parse(z.object({ password: z.string().min(8).max(200) }), req.body);
  const hash = await hashPassword(password);
  await tx(async (c) => {
    await getUserInOrg(c, userId, req.user.org_id);
    await c.query(`update users set password_hash=$2, must_change_password=true, token_version=token_version+1, updated_at=now()
                    where id=$1`, [userId, hash]);
    await audit(c, req, { entity: 'user', entityId: userId, action: 'password_reset' });
  });
  res.json({ ok: true });
});

// ---------------- shifts ----------------
const shiftQuery = z.object({
  from: date, to: date,
  userId: z.coerce.number().int().positive().optional(),
  suspicious: z.enum(['1', '0']).optional(),
});

export async function listShifts(orgId, tz, { from, to, userId, suspicious }) {
  const { rows } = await q(
    `select ${shiftSelect('$4')} from shifts s join users u on u.id=s.user_id
      where s.org_id=$1 and s.deleted_at is null
        and s.start_at >= ($2::date)::timestamp at time zone $4
        and s.start_at <  ($3::date + 1)::timestamp at time zone $4
        and ($3::date - $2::date) <= 400
        and ($5::int is null or s.user_id = $5)
        and ($6::boolean is null or s.suspicious = $6)
      order by s.start_at desc`,
    [orgId, from, to, tz, userId ?? null, suspicious ? suspicious === '1' : null]);
  return rows;
}

router.get('/shifts', async (req, res) => {
  const f = parse(shiftQuery, req.query);
  res.json({ shifts: await listShifts(req.user.org_id, req.user.timezone, f), flagLabels: FLAG_LABELS });
});

async function getShift(c, shiftId, orgId) {
  const { rows } = await c.query('select * from shifts where id=$1 and org_id=$2 and deleted_at is null for update', [shiftId, orgId]);
  if (!rows[0]) throw new AppError(404, 'NOT_FOUND', 'הדיווח לא נמצא');
  return rows[0];
}

async function assertNoOverlap(c, userId, startAt, endAt, exceptId) {
  const { rows } = await c.query(
    `select id from shifts where user_id=$1 and deleted_at is null and id <> $4
        and tstzrange(start_at, coalesce(end_at, 'infinity')) && tstzrange($2::timestamptz, coalesce($3::timestamptz, 'infinity'))`,
    [userId, startAt, endAt, exceptId ?? 0]);
  if (rows.length) throw new AppError(409, 'OVERLAP', 'הדיווח חופף לדיווח קיים של אותו עובד');
}

async function toInstant(c, local, tz) {
  if (!local) return null;
  const { rows } = await c.query('select ($1::timestamp at time zone $2) as t', [local, tz]);
  return rows[0].t;
}

function validateRange(start, end) {
  if (end && end <= start) throw new AppError(400, 'BAD_RANGE', 'שעת היציאה חייבת להיות אחרי שעת הכניסה');
  if (start > new Date(Date.now() + 60_000) || (end && end > new Date(Date.now() + 60_000))) {
    throw new AppError(400, 'FUTURE', 'לא ניתן לדווח על זמן עתידי');
  }
  if (end && end - start > 24 * 3600 * 1000) throw new AppError(400, 'TOO_LONG', 'משמרת אינה יכולה להיות ארוכה מ-24 שעות');
}

const shiftCreate = z.object({ userId: id, start: localDT, end: localDT.nullable().optional(), note: z.string().max(500).default(''), reason });

router.post('/shifts', async (req, res) => {
  const b = parse(shiftCreate, req.body);
  const shift = await tx(async (c) => {
    await getUserInOrg(c, b.userId, req.user.org_id);
    await c.query('select id from users where id=$1 for update', [b.userId]);
    const start = await toInstant(c, b.start, req.user.timezone);
    const end = await toInstant(c, b.end, req.user.timezone);
    validateRange(start, end);
    await assertNoOverlap(c, b.userId, start, end);
    const { rows } = await c.query(
      `insert into shifts (org_id, user_id, start_at, end_at, source, edited, note)
       values ($1,$2,$3,$4,'manual',true,$5) returning *`, [req.user.org_id, b.userId, start, end, b.note]);
    await audit(c, req, { entity: 'shift', entityId: rows[0].id, action: 'created_manual', after: rows[0], reason: b.reason });
    return rows[0];
  });
  res.status(201).json({ shift });
});

const shiftPatch = z.object({ start: localDT, end: localDT.nullable(), note: z.string().max(500).optional(), reason });

router.patch('/shifts/:id', async (req, res) => {
  const shiftId = parse(id, req.params.id);
  const b = parse(shiftPatch, req.body);
  const shift = await tx(async (c) => {
    const before = await getShift(c, shiftId, req.user.org_id);
    const start = await toInstant(c, b.start, req.user.timezone);
    const end = await toInstant(c, b.end, req.user.timezone);
    validateRange(start, end);
    await assertNoOverlap(c, before.user_id, start, end, shiftId);
    const { rows } = await c.query(
      `update shifts set start_at=$2, end_at=$3, note=coalesce($4, note), edited=true, updated_at=now()
        where id=$1 returning *`, [shiftId, start, end, b.note ?? null]);
    await audit(c, req, { entity: 'shift', entityId: shiftId, action: 'corrected', before, after: rows[0], reason: b.reason });
    return rows[0];
  });
  res.json({ shift });
});

router.post('/shifts/:id/review', async (req, res) => {
  const shiftId = parse(id, req.params.id);
  const { reason: r } = parse(z.object({ reason }), req.body);
  await tx(async (c) => {
    const before = await getShift(c, shiftId, req.user.org_id);
    const { rows } = await c.query(
      `update shifts set reviewed_by=$2, reviewed_at=now(), suspicious=false, updated_at=now() where id=$1 returning *`,
      [shiftId, req.user.id]);
    await audit(c, req, { entity: 'shift', entityId: shiftId, action: 'reviewed', before, after: rows[0], reason: r });
  });
  res.json({ ok: true });
});

router.delete('/shifts/:id', async (req, res) => {
  const shiftId = parse(id, req.params.id);
  const { reason: r } = parse(z.object({ reason }), req.body);
  await tx(async (c) => {
    const before = await getShift(c, shiftId, req.user.org_id);
    await c.query('update shifts set deleted_at=now(), updated_at=now() where id=$1', [shiftId]);
    await audit(c, req, { entity: 'shift', entityId: shiftId, action: 'deleted', before, reason: r });
  });
  res.json({ ok: true });
});

// ---------------- summaries ----------------
router.get('/summary', async (req, res) => {
  const { from, to } = parse(z.object({ from: date, to: date }), req.query);
  const { rows } = await q(
    `select u.id, u.full_name, u.job_title,
            to_char(s.start_at at time zone $4, 'YYYY-MM-DD') as day,
            sum(extract(epoch from (coalesce(s.end_at, now()) - s.start_at)))::int as seconds,
            count(s.id)::int as shifts
       from users u
       left join shifts s on s.user_id=u.id and s.deleted_at is null
            and s.start_at >= ($2::date)::timestamp at time zone $4
            and s.start_at <  ($3::date + 1)::timestamp at time zone $4
      where u.org_id=$1 and (u.active or s.id is not null) and ($3::date - $2::date) <= 400
      group by u.id, u.full_name, u.job_title, day
      order by u.full_name`, [req.user.org_id, from, to, req.user.timezone]);
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.id)) map.set(r.id, { id: r.id, fullName: r.full_name, jobTitle: r.job_title, totalSeconds: 0, shifts: 0, days: {} });
    const e = map.get(r.id);
    if (r.day) { e.days[r.day] = r.seconds; e.totalSeconds += r.seconds; e.shifts += r.shifts; }
  }
  res.json({ from, to, employees: [...map.values()] });
});

router.get('/reports/attendance.xlsx', async (req, res) => {
  const f = parse(shiftQuery, req.query);
  const shifts = await listShifts(req.user.org_id, req.user.timezone, f);
  const wb = await buildAttendanceWorkbook({ shifts, from: f.from, to: f.to, orgName: req.user.org_name, tz: req.user.timezone });
  await audit({ query: q }, req, { entity: 'report', action: 'exported', after: { from: f.from, to: f.to, userId: f.userId ?? null } });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="attendance_${f.from}_${f.to}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
});

// ---------------- office settings ----------------
router.get('/offices', async (req, res) => {
  const { rows } = await q('select * from offices where org_id=$1 order by id', [req.user.org_id]);
  res.json({ offices: rows, yourIp: req.ip?.replace(/^::ffff:/, '') });
});

const ipRule = z.string().trim().regex(/^[0-9a-fA-F:.]+(\/\d{1,3})?$/);
const officeSchema = z.object({
  name: z.string().trim().min(2).max(100),
  address: z.string().trim().max(200),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  radiusM: z.number().int().min(10).max(5000),
  maxAccuracyM: z.number().int().min(5).max(1000),
  trustedIps: z.array(ipRule).max(20),
  requireTrustedIp: z.boolean(),
});

router.put('/offices/:id', async (req, res) => {
  const officeId = parse(id, req.params.id);
  const b = parse(officeSchema, req.body);
  if (b.requireTrustedIp && !b.trustedIps.length) throw new AppError(400, 'NO_IPS', 'יש להגדיר לפחות כתובת רשת אחת לפני חיוב רשת המשרד');
  const office = await tx(async (c) => {
    const before = (await c.query('select * from offices where id=$1 and org_id=$2 for update', [officeId, req.user.org_id])).rows[0];
    if (!before) throw new AppError(404, 'NOT_FOUND', 'המשרד לא נמצא');
    const { rows } = await c.query(
      `update offices set name=$2, address=$3, lat=$4, lng=$5, radius_m=$6, max_accuracy_m=$7, trusted_ips=$8,
              require_trusted_ip=$9, updated_at=now() where id=$1 returning *`,
      [officeId, b.name, b.address, b.lat, b.lng, b.radiusM, b.maxAccuracyM, b.trustedIps, b.requireTrustedIp]);
    await audit(c, req, { entity: 'office', entityId: officeId, action: 'updated', before, after: rows[0] });
    return rows[0];
  });
  res.json({ office });
});

// ---------------- audit & attempts ----------------
router.get('/audit', async (req, res) => {
  const { rows } = await q(
    `select id, actor_name, entity, entity_id, action, before, after, reason, ip, created_at
       from audit_log where org_id=$1 order by created_at desc limit 300`, [req.user.org_id]);
  res.json({ entries: rows });
});

router.get('/attempts', async (req, res) => {
  const { rows } = await q(
    `select a.*, u.full_name from location_attempts a join users u on u.id=a.user_id
      where a.org_id=$1 order by a.created_at desc limit 300`, [req.user.org_id]);
  res.json({ attempts: rows, flagLabels: FLAG_LABELS });
});

export default router;
