import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { q, tx } from '../db.js';
import { parse, AppError } from '../errors.js';
import { evaluateLocation } from '../geo.js';

const router = Router();

const sampleSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(1e6),
  timestamp: z.number(),
});
const reportSchema = z.object({
  nonce: z.string().min(16).max(100),
  samples: z.array(sampleSchema).max(10),
  clientNow: z.number(),
  nativeMock: z.boolean().optional(),
  allowUnverified: z.boolean().optional(),
  gpsError: z.string().max(60).optional(),
});

const SHIFT_COLS = `id, start_at, end_at, start_distance_m, end_distance_m, start_verified, end_verified,
  suspicious, source, edited, note,
  extract(epoch from (coalesce(end_at, now()) - start_at))::int as seconds`;

// ---------- profile + today ----------
router.get('/me', async (req, res) => {
  const u = req.user;
  const tz = u.timezone;
  const [offices, open, today] = await Promise.all([
    q('select name, address, radius_m from offices where org_id=$1 and active order by id', [u.org_id]),
    q(`select ${SHIFT_COLS} from shifts where user_id=$1 and end_at is null and deleted_at is null`, [u.id]),
    q(`select ${SHIFT_COLS} from shifts
        where user_id=$1 and deleted_at is null
          and start_at >= date_trunc('day', now() at time zone $2) at time zone $2
        order by start_at`, [u.id, tz]),
  ]);
  res.json({
    user: { id: u.id, fullName: u.full_name, role: u.role, mustChangePassword: u.must_change_password, linkLogin: u.link_login },
    org: { name: u.org_name, timezone: tz },
    offices: offices.rows,
    openShift: open.rows[0] || null,
    today: { seconds: today.rows.reduce((s, r) => s + r.seconds, 0), shifts: today.rows },
    serverTime: Date.now(),
  });
});

router.get('/attendance/history', async (req, res) => {
  const { from, to } = parse(z.object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }), req.query);
  const { rows } = await q(
    `select ${SHIFT_COLS}, to_char(start_at at time zone $4, 'YYYY-MM-DD') as day
       from shifts
      where user_id=$1 and deleted_at is null
        and start_at >= ($2::date)::timestamp at time zone $4
        and start_at <  ($3::date + 1)::timestamp at time zone $4
        and ($3::date - $2::date) <= 400
      order by start_at desc`, [req.user.id, from, to, req.user.timezone]);
  res.json({ shifts: rows, totalSeconds: rows.reduce((s, r) => s + r.seconds, 0) });
});

// ---------- one-time challenge ----------
router.post('/attendance/challenge', async (req, res) => {
  const { action } = parse(z.object({ action: z.enum(['start', 'end']) }), req.body);
  const nonce = crypto.randomBytes(24).toString('base64url');
  await q(`delete from attendance_nonces where expires_at < now() - interval '1 day'`);
  await q(`insert into attendance_nonces (nonce, user_id, action, expires_at) values ($1,$2,$3, now() + interval '3 minutes')`,
    [nonce, req.user.id, action]);
  res.json({ nonce, serverTime: Date.now() });
});

async function consumeNonce(c, userId, action, nonce) {
  const r = await c.query(
    `update attendance_nonces set used_at = now()
      where nonce=$1 and user_id=$2 and action=$3 and used_at is null and expires_at > now()`,
    [nonce, userId, action]);
  if (!r.rowCount) throw new AppError(400, 'INVALID_CHALLENGE', 'פג תוקף הבקשה. נסו שוב.');
}

async function evaluate(c, req, body) {
  const [offices, hist] = await Promise.all([
    c.query('select * from offices where org_id=$1 and active', [req.user.org_id]),
    c.query(`select lat, lng, at from (
        select start_lat lat, start_lng lng, start_at at from shifts where user_id=$1 and start_lat is not null and deleted_at is null
        union all
        select end_lat, end_lng, end_at from shifts where user_id=$1 and end_lat is not null and deleted_at is null
      ) x order by at desc limit 40`, [req.user.id]),
  ]);
  return evaluateLocation({
    samples: body.samples, clientNow: body.clientNow, nativeMock: body.nativeMock,
    offices: offices.rows, ip: req.ip, prev: hist.rows[0] || null, history: hist.rows,
  });
}

async function logAttempt(c, req, action, ev, acceptedOverride) {
  await c.query(
    `insert into location_attempts (org_id, user_id, action, accepted, code, lat, lng, accuracy_m, distance_m, flags, ip)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [req.user.org_id, req.user.id, action, acceptedOverride ?? ev.ok, ev.code, ev.lat ?? null, ev.lng ?? null,
     ev.accuracy ?? null, Number.isFinite(ev.distance) ? ev.distance : null, JSON.stringify(ev.flags || []), req.ip]);
}

const meta = (req, body) => JSON.stringify({ ip: req.ip, ua: req.get('user-agent')?.slice(0, 300), clientTime: body.clientNow, gpsError: body.gpsError });
const publicLoc = (ev) => ({ verified: ev.ok, code: ev.code, distance: ev.distance, accuracy: ev.accuracy && Math.round(ev.accuracy), officeName: ev.office?.name });
const locError = (ev, extra = {}) => new AppError(422, ev.code, ev.message, {
  distance: Number.isFinite(ev.distance) ? ev.distance : undefined,
  accuracy: ev.accuracy != null ? Math.round(ev.accuracy) : undefined, ...extra });

// ---------- start shift ----------
router.post('/attendance/start', async (req, res) => {
  const body = parse(reportSchema, req.body);
  const out = await tx(async (c) => {
    await c.query('select id from users where id=$1 for update', [req.user.id]); // serialize per user
    await consumeNonce(c, req.user.id, 'start', body.nonce);
    const open = await c.query('select id from shifts where user_id=$1 and end_at is null and deleted_at is null', [req.user.id]);
    if (open.rowCount) throw new AppError(409, 'ALREADY_OPEN', 'כבר קיימת משמרת פתוחה. יש לסיים אותה לפני התחלת משמרת חדשה.');
    const ev = await evaluate(c, req, body);
    await logAttempt(c, req, 'start', ev);
    if (!ev.ok) return { ev };
    const { rows } = await c.query(
      `insert into shifts (org_id, user_id, office_id, start_at, start_lat, start_lng, start_accuracy_m, start_distance_m,
                           start_verified, start_flags, start_meta, suspicious)
       values ($1,$2,$3, now(), $4,$5,$6,$7, true, $8, $9, $10)
       returning ${SHIFT_COLS}`,
      [req.user.org_id, req.user.id, ev.office.id, ev.lat, ev.lng, ev.accuracy, ev.distance,
       JSON.stringify(ev.flags), meta(req, body), ev.suspicious]);
    return { ev, shift: rows[0] };
  });
  if (!out.ev.ok) throw locError(out.ev);
  res.json({ shift: out.shift, location: publicLoc(out.ev) });
});

// ---------- end shift ----------
router.post('/attendance/end', async (req, res) => {
  const body = parse(reportSchema, req.body);
  const out = await tx(async (c) => {
    await c.query('select id from users where id=$1 for update', [req.user.id]);
    await consumeNonce(c, req.user.id, 'end', body.nonce);
    const open = await c.query('select id from shifts where user_id=$1 and end_at is null and deleted_at is null', [req.user.id]);
    if (!open.rowCount) throw new AppError(409, 'NO_OPEN_SHIFT', 'אין משמרת פתוחה לסיום.');
    const ev = await evaluate(c, req, body);
    if (!ev.ok && !body.allowUnverified) {
      await logAttempt(c, req, 'end', ev);
      return { ev, blocked: true };
    }
    await logAttempt(c, req, 'end', ev, true);
    const flags = ev.ok ? ev.flags : [...ev.flags, `UNVERIFIED:${ev.code}`];
    const { rows } = await c.query(
      `update shifts set end_at = now(), end_lat=$2, end_lng=$3, end_accuracy_m=$4, end_distance_m=$5,
              end_verified=$6, end_flags=$7, end_meta=$8, suspicious = suspicious or $9, updated_at=now()
        where id=$1 returning ${SHIFT_COLS}`,
      [open.rows[0].id, ev.lat ?? null, ev.lng ?? null, ev.accuracy ?? null,
       Number.isFinite(ev.distance) ? ev.distance : null, ev.ok, JSON.stringify(flags), meta(req, body),
       !ev.ok || !!ev.suspicious]);
    return { ev, shift: rows[0] };
  });
  if (out.blocked) throw locError(out.ev, { canForce: true });
  res.json({ shift: out.shift, location: publicLoc(out.ev) });
});

export default router;
