import { api, $, icon } from './common.js';
import { collectLocation } from './location.js';

$('#logo').innerHTML = icon('building');
api('/setup/status').then((s) => { if (!s.needed) location.href = '/'; }).catch(() => {});

const fail = (t) => { const e = $('#err'); e.textContent = t; e.classList.remove('hidden'); window.scrollTo({ top: 0, behavior: 'smooth' }); };

$('#here').onclick = async () => {
  const b = $('#here');
  b.disabled = true; b.textContent = 'מאתר מיקום…';
  try {
    const samples = await collectLocation({ maxWaitMs: 15000, goodAccuracy: 15 });
    const best = samples.sort((a, c) => a.accuracy - c.accuracy)[0];
    $('#lat').value = best.lat.toFixed(6); $('#lng').value = best.lng.toFixed(6);
    b.textContent = `✓ המיקום נקלט (דיוק ${Math.round(best.accuracy)} מ')`;
  } catch (e) { fail(e.message); b.textContent = '📍 אני במשרד עכשיו — השתמש במיקום שלי'; }
  finally { b.disabled = false; }
};

// accept "31.77, 35.23" pasted into the latitude field (as copied from Google Maps)
$('#lat').addEventListener('input', () => {
  const m = $('#lat').value.match(/(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/);
  if (m) { $('#lat').value = m[1]; $('#lng').value = m[2]; }
});

$('#setup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#err').classList.add('hidden');
  const body = {
    orgName: $('#org').value.trim(), address: $('#addr').value.trim(),
    lat: Number($('#lat').value), lng: Number($('#lng').value), radiusM: Number($('#radius').value) || 100,
    adminName: $('#name').value.trim(), username: $('#user').value.trim(), password: $('#pass').value,
  };
  if (body.orgName.length < 2) return fail('יש למלא את שם היישוב');
  if (!$('#lat').value || !$('#lng').value || !Number.isFinite(body.lat) || !Number.isFinite(body.lng)) return fail('יש להגדיר את מיקום המשרד');
  if (body.adminName.length < 2) return fail('יש למלא שם מלא');
  if (!/^[a-zA-Z0-9._-]{3,}$/.test(body.username)) return fail('שם המשתמש חייב להיות באנגלית, לפחות 3 תווים, בלי רווחים');
  if (body.password.length < 8) return fail('הסיסמה חייבת להכיל לפחות 8 תווים');
  const btn = $('#go'); btn.disabled = true; btn.textContent = 'מקים…';
  try {
    await api('/setup', { method: 'POST', body });
    location.href = '/admin';
  } catch (ex) { fail(ex.message); btn.disabled = false; btn.textContent = 'הקמת המערכת'; }
});
