// נתוני הדגמה לפיתוח בלבד
import { migrate, pool, tx, q } from '../server/db.js';
import { hashPassword } from '../server/auth.js';

await migrate();
const exists = await q(`select 1 from organizations where slug='demo'`);
if (exists.rowCount) { console.log('demo already seeded'); await pool.end(); process.exit(0); }
const [adminHash, secHash] = await Promise.all([hashPassword('Admin1234!'), hashPassword('Secret1234!')]);
await tx(async (c) => {
  const org = (await c.query(`insert into organizations (name, slug) values ('ועד היישוב — הדגמה','demo') returning id`)).rows[0];
  await c.query(`insert into offices (org_id, name, address, lat, lng, radius_m) values ($1,'משרד הוועד','רחוב הדקל 1',31.778917,35.235412,100)`, [org.id]);
  await c.query(`insert into users (org_id, full_name, username, password_hash, role, job_title) values
    ($1,'יוסי כהן','admin',$2,'admin','יו"ר הוועד'),
    ($1,'דנה לוי','dana',$3,'employee','מזכירת היישוב')`, [org.id, adminHash, secHash]);
});
console.log('seeded: admin / Admin1234!   dana / Secret1234!');
await pool.end();
