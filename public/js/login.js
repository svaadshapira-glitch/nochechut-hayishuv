import { api, $, icon, registerSW } from './common.js';

registerSW();
$('#logo').innerHTML = icon('clock');

// first run → setup screen
api('/setup/status').then((s) => { if (s.needed) location.href = '/setup'; }).catch(() => {});

// already logged in?
api('/me').then((me) => go(me.user.role, me.user.mustChangePassword)).catch(() => {});

function go(role) {
  location.href = role === 'employee' ? '/app' : '/admin';
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#login-error');
  const btn = $('#login-btn');
  err.classList.add('hidden');
  const username = $('#username').value.trim();
  const password = $('#password').value;
  if (!username || !password) { err.textContent = 'יש למלא שם משתמש וסיסמה'; err.classList.remove('hidden'); return; }
  btn.disabled = true; btn.textContent = 'מתחבר…';
  try {
    const r = await api('/auth/login', { method: 'POST', body: { username, password } });
    go(r.role);
  } catch (ex) {
    err.textContent = ex.message; err.classList.remove('hidden');
  } finally {
    btn.disabled = false; btn.textContent = 'כניסה';
  }
});

$('#code-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#login-error');
  const btn = $('#code-btn');
  err.classList.add('hidden');
  const code = $('#code').value.replace(/\D/g, '');
  if (code.length !== 6) { err.textContent = 'יש להקליד קוד בן 6 ספרות'; err.classList.remove('hidden'); return; }
  btn.disabled = true; btn.textContent = 'מתחבר…';
  try {
    const r = await api('/auth/link', { method: 'POST', body: { code } });
    go(r.role);
  } catch (ex) {
    err.textContent = ex.message; err.classList.remove('hidden');
  } finally {
    btn.disabled = false; btn.textContent = 'כניסה';
  }
});
