import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL ||= 'postgres://nochechut:devpass@localhost:5432/nochechut_test';
const { pool, migrate, q } = await import('../server/db.js');
const { createApp } = await import('../server/index.js');
const { hashPassword } = await import('../server/auth.js');

let server, base;
const OFFICE = { lat: 31.778917, lng: 35.235412 };

class Client {
  cookie = '';
  async req(path, { method = 'GET', body, raw } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nochechut', cookie: this.cookie },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    if (raw) return res;
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }
  login(username, password) { return this.req('/api/auth/login', { method: 'POST', body: { username, password } }); }
  async report(action, lat, lng, extra = {}) {
    const { body: { nonce } } = await this.req('/api/attendance/challenge', { method: 'POST', body: { action } });
    const now = Date.now();
    return this.req(`/api/attendance/${action}`, { method: 'POST', body: {
      nonce, clientNow: now, samples: [{ lat, lng, accuracy: 9.5, timestamp: now - 500 }, { lat: lat + 0.0000031, lng: lng - 0.0000027, accuracy: 8.2, timestamp: now - 100 }], ...extra } });
  }
}

before(async () => {
  await q('drop schema public cascade; create schema public;');
  await migrate();
  const org = (await q(`insert into organizations (name, slug) values ('יישוב בדיקה','t') returning id`)).rows[0].id;
  const org2 = (await q(`insert into organizations (name, slug) values ('יישוב אחר','t2') returning id`)).rows[0].id;
  await q(`insert into offices (org_id, name, lat, lng) values ($1,'משרד',$2,$3)`, [org, OFFICE.lat, OFFICE.lng]);
  const h = await hashPassword('Password1!');
  await q(`insert into users (org_id, full_name, username, password_hash, role) values
    ($1,'מנהל','boss',$3,'admin'), ($1,'מזכירה','sec',$3,'employee'), ($2,'זר','other',$3,'employee')`, [org, org2, h]);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await pool.end(); });

test('auth: bad password rejected, CSRF header required', async () => {
  const c = new Client();
  assert.equal((await c.login('sec', 'nope')).status, 401);
  const r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"username":"sec","password":"Password1!"}' });
  assert.equal(r.status, 403);
});

test('employee full flow: out of range, start, double start, end', async () => {
  const c = new Client();
  assert.equal((await c.login('sec', 'Password1!')).status, 200);

  const far = await c.report('start', OFFICE.lat + 0.01, OFFICE.lng + 0.0000123);
  assert.equal(far.status, 422);
  assert.equal(far.body.error.code, 'OUT_OF_RANGE');

  const ok = await c.report('start', OFFICE.lat + 0.0002113, OFFICE.lng + 0.0001237);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.location.verified, true);
  assert.ok(ok.body.location.distance < 100);

  const dbl = await c.report('start', OFFICE.lat + 0.0002113, OFFICE.lng + 0.0001237);
  assert.equal(dbl.status, 409);
  assert.equal(dbl.body.error.code, 'ALREADY_OPEN');

  // replayed nonce is rejected
  const { body: { nonce } } = await c.req('/api/attendance/challenge', { method: 'POST', body: { action: 'end' } });
  const payload = { nonce, clientNow: Date.now(), samples: [{ lat: OFFICE.lat + 0.0001011, lng: OFFICE.lng + 0.0000713, accuracy: 7.3, timestamp: Date.now() }] };
  assert.equal((await c.req('/api/attendance/end', { method: 'POST', body: payload })).status, 200);
  const replay = await c.req('/api/attendance/end', { method: 'POST', body: payload });
  assert.equal(replay.body.error.code, 'INVALID_CHALLENGE');

  const me = await c.req('/api/me');
  assert.equal(me.body.openShift, null);
  assert.equal(me.body.today.shifts.length, 1);

  // employee cannot reach admin API
  assert.equal((await c.req('/api/admin/users')).status, 403);
});

test('end outside office requires explicit confirmation and is flagged', async () => {
  const c = new Client();
  await c.login('sec', 'Password1!');
  assert.equal((await c.report('start', OFFICE.lat + 0.0001331, OFFICE.lng + 0.0000917)).status, 200);
  const blocked = await c.report('end', OFFICE.lat + 0.05, OFFICE.lng + 0.0000917);
  assert.equal(blocked.status, 422);
  assert.equal(blocked.body.error.canForce, true);
  const forced = await c.report('end', OFFICE.lat + 0.05, OFFICE.lng + 0.0000917, { allowUnverified: true });
  assert.equal(forced.status, 200);
  assert.equal(forced.body.location.verified, false);
});

test('admin: dashboard, correction with audit, tenant isolation, excel', async () => {
  const a = new Client();
  await a.login('boss', 'Password1!');
  const dash = await a.req('/api/admin/dashboard');
  assert.equal(dash.status, 200);
  assert.ok(dash.body.employees.some((e) => e.full_name === 'מזכירה'));
  assert.ok(!dash.body.employees.some((e) => e.full_name === 'זר'), 'other org must be invisible');

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
  const yest = new Date(Date.now() - 86400000); const y = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(yest);
  const users = (await a.req('/api/admin/users')).body.users;
  assert.equal(users.length, 2);
  const sec = users.find((u) => u.username === 'sec');

  const noReason = await a.req('/api/admin/shifts', { method: 'POST', body: { userId: sec.id, start: `${y}T08:00`, end: `${y}T12:30` } });
  assert.equal(noReason.status, 400);
  const add = await a.req('/api/admin/shifts', { method: 'POST', body: { userId: sec.id, start: `${y}T08:00`, end: `${y}T12:30`, reason: 'שכחה לדווח' } });
  assert.equal(add.status, 201, JSON.stringify(add.body));
  const overlap = await a.req('/api/admin/shifts', { method: 'POST', body: { userId: sec.id, start: `${y}T10:00`, end: `${y}T11:00`, reason: 'בדיקה' } });
  assert.equal(overlap.status, 409);

  const fix = await a.req(`/api/admin/shifts/${add.body.shift.id}`, { method: 'PATCH', body: { start: `${y}T08:15`, end: `${y}T12:30`, reason: 'תיקון שעת כניסה' } });
  assert.equal(fix.status, 200);
  const log = (await a.req('/api/admin/audit')).body.entries;
  const entry = log.find((e) => e.action === 'corrected');
  assert.equal(entry.actor_name, 'מנהל');
  assert.equal(entry.reason, 'תיקון שעת כניסה');
  assert.ok(entry.before && entry.after);

  const sum = await a.req(`/api/admin/summary?from=${y}&to=${today}`);
  const s = sum.body.employees.find((e) => e.id === sec.id);
  assert.equal(s.days[y], 4.25 * 3600);

  const x = await a.req(`/api/admin/reports/attendance.xlsx?from=${y}&to=${today}`, { raw: true });
  assert.equal(x.status, 200);
  assert.match(x.headers.get('content-type'), /spreadsheetml/);
  assert.ok((await x.arrayBuffer()).byteLength > 3000);

  const other = (await q(`select id from users where username='other'`)).rows[0].id;
  assert.equal((await a.req(`/api/admin/users/${other}`, { method: 'PATCH', body: { fullName: 'פריצה' } })).status, 404);

  // audit log is append-only at DB level
  await assert.rejects(q('delete from audit_log'));
});

test('new employee must change temporary password', async () => {
  const a = new Client();
  await a.login('boss', 'Password1!');
  assert.equal((await a.req('/api/admin/users', { method: 'POST', body: { fullName: 'רותי', username: 'ruti', password: 'TempPass1' } })).status, 201);
  const r = new Client();
  await r.login('ruti', 'TempPass1');
  assert.equal((await r.req('/api/attendance/challenge', { method: 'POST', body: { action: 'start' } })).body.error.code, 'PASSWORD_CHANGE_REQUIRED');
  assert.equal((await r.req('/api/auth/change-password', { method: 'POST', body: { currentPassword: 'TempPass1', newPassword: 'MyNewPass1' } })).status, 200);
  assert.equal((await r.req('/api/attendance/challenge', { method: 'POST', body: { action: 'start' } })).status, 200);
});

test('first-run setup is closed once users exist', async () => {
  const c = new Client();
  assert.equal((await c.req('/api/setup/status')).body.needed, false);
  const r = await c.req('/api/setup', { method: 'POST', body: { orgName: 'פורץ', adminName: 'פורץ', username: 'hacker', password: 'Password1!', lat: 31.7, lng: 35.2 } });
  assert.equal(r.status, 403);
});

test('employee without password: personal link + code, new link signs out old device', async () => {
  const a = new Client();
  await a.login('boss', 'Password1!');
  const r = await a.req('/api/admin/users', { method: 'POST', body: { fullName: 'מירי כהן', phone: '050-1234567' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.user.link_login, true);
  assert.match(r.body.link.code, /^\d{6}$/);
  const token = new URL(r.body.link.url).hash.split('t=')[1];

  const phone = new Client();
  const j = await phone.req('/api/auth/link', { method: 'POST', body: { token } });
  assert.equal(j.status, 200);
  const me = await phone.req('/api/me');
  assert.equal(me.body.user.fullName, 'מירי כהן');
  assert.equal(me.body.user.mustChangePassword, false);
  assert.match(phone.cookie, /nh_session=/);

  // the code works too (e.g. iPhone home-screen app)
  const homeScreen = new Client();
  assert.equal((await homeScreen.req('/api/auth/link', { method: 'POST', body: { code: r.body.link.code } })).status, 200);
  assert.equal((await new Client().req('/api/auth/link', { method: 'POST', body: { code: '000000' === r.body.link.code ? '111111' : '000000' } })).status, 400);

  // new link → old devices are signed out, old link is dead
  const l2 = await a.req(`/api/admin/users/${r.body.user.id}/login-link`, { method: 'POST' });
  assert.equal(l2.status, 200);
  assert.equal((await phone.req('/api/me')).status, 401);
  assert.equal((await new Client().req('/api/auth/link', { method: 'POST', body: { token } })).status, 400);

  // employee cannot create links
  assert.equal((await homeScreen.req(`/api/admin/users/${r.body.user.id}/login-link`, { method: 'POST' })).status, 401);
});
