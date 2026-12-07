import crypto from 'node:crypto';
import { q, tx } from './db.js';
import { AppError } from './errors.js';

const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
const LINK_DAYS = 7;

/** Creates a new personal link + 6-digit code. Revokes older links and signs out the user's other devices. */
export async function createLoginLink(c, userId, createdBy) {
  await c.query('update login_links set revoked_at = now() where user_id=$1 and revoked_at is null', [userId]);
  await c.query('update users set token_version = token_version + 1, updated_at = now() where id=$1', [userId]);
  const token = crypto.randomBytes(24).toString('base64url');
  let code;
  for (let i = 0; i < 20; i++) {
    code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const clash = await c.query(
      `select 1 from login_links where code_hash=$1 and revoked_at is null and expires_at > now()`, [sha(code)]);
    if (!clash.rowCount) break;
  }
  const { rows } = await c.query(
    `insert into login_links (user_id, token_hash, code_hash, created_by, expires_at)
     values ($1,$2,$3,$4, now() + make_interval(days => $5)) returning expires_at`,
    [userId, sha(token), sha(code), createdBy, LINK_DAYS]);
  return { token, code, expiresAt: rows[0].expires_at };
}

export async function redeemLoginLink({ token, code }) {
  const cleanCode = code?.replace(/\D/g, '');
  if (!token && (!cleanCode || cleanCode.length !== 6)) throw new AppError(400, 'BAD_CODE', 'יש להקליד קוד בן 6 ספרות');
  return tx(async (c) => {
    const { rows } = await c.query(
      `select l.id, l.user_id from login_links l
         join users u on u.id = l.user_id
         left join organizations o on o.id = u.org_id
        where ${token ? 'l.token_hash = $1' : 'l.code_hash = $1'}
          and l.revoked_at is null and l.expires_at > now() and l.uses < l.max_uses
          and u.active and coalesce(o.active, true)
        for update of l`, [sha(token || cleanCode)]);
    if (!rows[0]) {
      throw new AppError(400, 'LINK_INVALID', token
        ? 'הקישור אינו בתוקף. בקשו מהמנהל לשלוח קישור חדש.'
        : 'הקוד שגוי או שפג תוקפו. בקשו מהמנהל קוד חדש.');
    }
    await c.query('update login_links set uses = uses + 1 where id=$1', [rows[0].id]);
    const u = (await c.query('update users set last_login_at = now() where id=$1 returning *', [rows[0].user_id])).rows[0];
    return u;
  });
}

export { q };
