// יצירת יישוב חדש + משרד + מנהל ראשון
// שימוש: node scripts/create-org.js --name "ועד היישוב X" --slug x --lat 31.9 --lng 35.0 --address "..." --admin-user admin_x --admin-name "שם" --admin-pass "Temp1234!"
import { parseArgs } from 'node:util';
import { migrate, pool, tx } from '../server/db.js';
import { hashPassword } from '../server/auth.js';

const { values: a } = parseArgs({ options: {
  name: { type: 'string' }, slug: { type: 'string' }, lat: { type: 'string' }, lng: { type: 'string' },
  address: { type: 'string', default: '' }, radius: { type: 'string', default: '100' },
  'admin-user': { type: 'string' }, 'admin-name': { type: 'string' }, 'admin-pass': { type: 'string' },
} });
for (const k of ['name', 'slug', 'lat', 'lng', 'admin-user', 'admin-name', 'admin-pass']) {
  if (!a[k]) { console.error(`missing --${k}`); process.exit(1); }
}
await migrate();
const hash = await hashPassword(a['admin-pass']);
await tx(async (c) => {
  const org = (await c.query('insert into organizations (name, slug) values ($1,$2) returning id', [a.name, a.slug])).rows[0];
  await c.query('insert into offices (org_id, name, address, lat, lng, radius_m) values ($1,$2,$3,$4,$5,$6)',
    [org.id, 'משרד הוועד', a.address, Number(a.lat), Number(a.lng), Number(a.radius)]);
  await c.query(`insert into users (org_id, full_name, username, password_hash, role, must_change_password)
                 values ($1,$2,$3,$4,'admin',true)`, [org.id, a['admin-name'], a['admin-user'], hash]);
  console.log(`נוצר יישוב #${org.id}: ${a.name}`);
});
await pool.end();
