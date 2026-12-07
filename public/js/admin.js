import {
  api, $, $$, esc, icon, toast, modal, confirmDialog, registerSW, logout,
  fmtTime, fmtDate, fmtDateTime, hhmm, fmtDistance, ymd, localInput, weekRange, monthRange, addDays, initials,
} from './common.js';
import { forcePasswordChange } from './pwchange.js';
import { collectLocation } from './location.js';

registerSW();
$$('[data-icon]').forEach((el) => { el.innerHTML = icon(el.dataset.icon) + el.innerHTML; });
$('#logout').addEventListener('click', logout);

const S = { me: null, tz: 'Asia/Jerusalem', users: [], flagLabels: {} };
const main = $('#admin-main');
const today = () => ymd(Date.now(), S.tz);
const flagText = (f) => {
  if (f.startsWith('UNVERIFIED:')) return `יציאה לא מאומתת (${f.slice(11)})`;
  return S.flagLabels[f] || f;
};

async function boot() {
  const me = await api('/me');
  if (me.user.mustChangePassword) { await forcePasswordChange(); return boot(); }
  if (me.user.role === 'employee') { location.href = '/app'; return; }
  S.me = me; S.tz = me.org.timezone;
  $('#org-name').textContent = me.org.name;
  await loadUsers();
  route();
}

async function loadUsers() { S.users = (await api('/admin/users')).users; }

const TABS = { dashboard, attendance, summary, reports, users, office, audit };
function route() {
  const tab = location.hash.slice(1) || 'dashboard';
  $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  main.innerHTML = '<div class="card empty">טוען…</div>';
  (TABS[tab] || dashboard)().catch((e) => { main.innerHTML = `<div class="card alert">${esc(e.message)}</div>`; });
}
$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (b) location.hash = b.dataset.tab;
});
window.addEventListener('hashchange', route);

const userOptions = (selected, includeAll = true) =>
  (includeAll ? '<option value="">כל העובדים</option>' : '') +
  S.users.map((u) => `<option value="${u.id}" ${String(selected) === String(u.id) ? 'selected' : ''}>${esc(u.full_name)}${u.active ? '' : ' (לא פעיל)'}</option>`).join('');

// =============== DASHBOARD ===============
let dashTimer;
async function dashboard() {
  clearInterval(dashTimer);
  const d = await api('/admin/dashboard');
  S.flagLabels = d.flagLabels;
  main.innerHTML = `
    <div class="stats" style="margin-bottom:16px">
      <div class="stat accent"><div class="k">נמצאים כעת במשרד</div><div class="v">${d.presentCount}</div></div>
      <div class="stat"><div class="k">סה"כ שעות היום</div><div class="v num">${hhmm(d.todaySeconds)}</div></div>
      <div class="stat"><div class="k">עובדים פעילים</div><div class="v">${d.employees.length}</div></div>
      <div class="stat"><div class="k">דיווחים לבדיקה</div><div class="v" style="color:${d.pendingReview ? 'var(--danger)' : ''}">${d.pendingReview}</div></div>
    </div>
    <div class="grid-2">
      <div class="card">
        <h2 class="card-title">${icon('users')}מצב העובדים היום · ${esc(fmtDate(Date.now(), S.tz))}</h2>
        <ul class="list">${d.employees.map((e) => `
          <li>
            <span class="avatar ${e.open_since ? 'in' : ''}">${esc(initials(e.full_name))}</span>
            <div class="grow">
              <div><strong>${esc(e.full_name)}</strong> <span class="sub">${esc(e.job_title)}</span></div>
              <div class="sub">${e.open_since
                ? `נכנס/ה ב-<span class="num">${fmtTime(e.open_since, S.tz)}</span> · ${fmtDistance(e.open_distance)} מהמשרד`
                : e.last_exit ? `יצא/ה ב-<span class="num">${fmtTime(e.last_exit, S.tz)}</span>` : 'לא דיווח/ה היום'}</div>
            </div>
            <div style="text-align:end">
              ${e.open_since ? `<span class="badge in"><span class="dot"></span>במשרד</span>` : '<span class="badge">לא במשרד</span>'}
              ${e.open_suspicious ? '<span class="badge danger">לבדיקה</span>' : ''}
              <div class="num sub" style="margin-top:4px">${hhmm(e.today_seconds)} היום</div>
            </div>
          </li>`).join('') || '<li class="empty">אין עובדים</li>'}
        </ul>
      </div>
      <div class="card">
        <h2 class="card-title">${icon('shield')}התראות מיקום (7 ימים)</h2>
        <ul class="list">${d.attempts.map((a) => `
          <li>
            <span class="avatar" style="background:var(--danger-50);color:var(--danger)">${icon('alert')}</span>
            <div class="grow">
              <div><strong>${esc(a.full_name)}</strong> · ${a.action === 'start' ? 'כניסה' : 'יציאה'}</div>
              <div class="sub">${esc(codeText(a.code))}${a.distance_m != null ? ` · ${fmtDistance(a.distance_m)}` : ''}${a.flags.length ? ` · ${a.flags.map((f) => esc(flagText(f))).join(', ')}` : ''}</div>
            </div>
            <span class="sub num">${fmtDateTime(a.created_at, S.tz)}</span>
          </li>`).join('') || '<li class="empty">אין התראות 👍</li>'}
        </ul>
        ${d.pendingReview ? `<a class="btn ghost sm" href="#attendance" data-susp>${icon('eye')}לבדיקת ${d.pendingReview} דיווחים</a>` : ''}
      </div>
    </div>`;
  const s = main.querySelector('[data-susp]');
  if (s) s.onclick = () => { attState.suspicious = '1'; };
  dashTimer = setInterval(() => { if (location.hash.slice(1) === 'dashboard' || !location.hash) dashboard(); else clearInterval(dashTimer); }, 60000);
}

const CODE_TEXT = {
  VERIFIED: 'אומת', OUT_OF_RANGE: 'מחוץ לאזור המשרד', LOW_ACCURACY: 'אות GPS חלש', STALE_GPS: 'מיקום ישן',
  SPOOF_SUSPECTED: 'חשד למיקום מדומה', MOCK_LOCATION: 'מיקום מדומה במכשיר', UNTRUSTED_NETWORK: 'לא מרשת המשרד',
  NO_GPS: 'ללא GPS', NO_OFFICE: 'לא הוגדר משרד',
};
const codeText = (c) => CODE_TEXT[c] || c;

// =============== ATTENDANCE (history + corrections) ===============
const attState = { from: null, to: null, userId: '', suspicious: '' };
async function attendance() {
  attState.from ||= weekRange(today()).from;
  attState.to ||= today();
  main.innerHTML = `
    <div class="card">
      <div class="toolbar">
        <div class="field"><label>מתאריך</label><input class="input" type="date" id="f-from" value="${attState.from}"></div>
        <div class="field"><label>עד תאריך</label><input class="input" type="date" id="f-to" value="${attState.to}"></div>
        <div class="field"><label>עובד</label><select class="input" id="f-user">${userOptions(attState.userId)}</select></div>
        <div class="field"><label>סינון</label><select class="input" id="f-susp">
          <option value="">כל הדיווחים</option><option value="1" ${attState.suspicious === '1' ? 'selected' : ''}>לבדיקה בלבד</option></select></div>
        <button class="btn teal" id="f-add">${icon('plus')}הוספת דיווח ידני</button>
      </div>
      <div id="att-body"><div class="empty">טוען…</div></div>
    </div>`;
  const reload = async () => {
    Object.assign(attState, { from: $('#f-from').value, to: $('#f-to').value, userId: $('#f-user').value, suspicious: $('#f-susp').value });
    const qs = new URLSearchParams({ from: attState.from, to: attState.to });
    if (attState.userId) qs.set('userId', attState.userId);
    if (attState.suspicious) qs.set('suspicious', attState.suspicious);
    const { shifts, flagLabels } = await api(`/admin/shifts?${qs}`);
    S.flagLabels = flagLabels;
    const total = shifts.reduce((a, s) => a + s.seconds, 0);
    $('#att-body').innerHTML = shifts.length ? `
      <p class="muted">${shifts.length} משמרות · סה"כ <strong class="num">${hhmm(total)}</strong> שעות</p>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>עובד/ת</th><th>תאריך</th><th>כניסה</th><th>יציאה</th><th>משך</th><th>מיקום</th><th>סטטוס</th><th></th></tr></thead>
        <tbody>${shifts.map((s) => `
          <tr class="${s.suspicious ? 'flagged' : ''}">
            <td><strong>${esc(s.full_name)}</strong></td>
            <td class="num">${esc(fmtDate(s.start_at, S.tz, { day: '2-digit', month: '2-digit', weekday: 'short' }))}</td>
            <td class="num">${fmtTime(s.start_at, S.tz)}</td>
            <td class="num">${s.end_at ? fmtTime(s.end_at, S.tz) : '<span class="badge in">פתוחה</span>'}</td>
            <td class="num"><strong>${hhmm(s.seconds)}</strong></td>
            <td class="sub">${s.source === 'manual' ? 'ידני' : `${fmtDistance(s.start_distance_m)}${s.end_at ? ` / ${s.end_verified ? fmtDistance(s.end_distance_m) : '<span class="badge warn">לא אומת</span>'}` : ''}`}</td>
            <td>${s.suspicious ? '<span class="badge danger">לבדיקה</span>' : ''}${s.edited ? '<span class="badge">תוקן</span>' : ''}${s.reviewed_at ? '<span class="badge in">נבדק</span>' : ''}</td>
            <td class="actions">
              <button class="btn ghost sm" data-view="${s.id}" aria-label="פרטים">${icon('eye')}</button>
              <button class="btn ghost sm" data-edit="${s.id}" aria-label="תיקון">${icon('edit')}</button>
            </td>
          </tr>`).join('')}</tbody></table></div>` : '<div class="empty">אין דיווחים בטווח שנבחר</div>';
    $$('[data-edit]', main).forEach((b) => (b.onclick = () => editShift(shifts.find((s) => s.id == b.dataset.edit), reload)));
    $$('[data-view]', main).forEach((b) => (b.onclick = () => viewShift(shifts.find((s) => s.id == b.dataset.view), reload)));
  };
  ['#f-from', '#f-to', '#f-user', '#f-susp'].forEach((sel) => $(sel).addEventListener('change', () => reload().catch((e) => toast(e.message, 'error'))));
  $('#f-add').onclick = () => editShift(null, reload);
  await reload();
}

function viewShift(s, reload) {
  const flags = [...(s.start_flags || []).map((f) => `כניסה: ${flagText(f)}`), ...(s.end_flags || []).map((f) => `יציאה: ${flagText(f)}`)];
  const mapLink = (lat, lng) => lat != null ? `<a href="https://www.google.com/maps?q=${lat},${lng}" target="_blank" rel="noopener">הצג במפה</a>` : '—';
  modal(`
    <h2>פרטי משמרת — ${esc(s.full_name)}</h2>
    <dl class="kv">
      <dt>כניסה</dt><dd class="num">${fmtDateTime(s.start_at, S.tz)}</dd>
      <dt>מיקום כניסה</dt><dd>${s.source === 'manual' ? 'דיווח ידני' : `${fmtDistance(s.start_distance_m)} מהמשרד · דיוק ${Math.round(s.start_accuracy_m ?? 0)} מ' · ${mapLink(s.start_lat, s.start_lng)}`}</dd>
      <dt>יציאה</dt><dd class="num">${s.end_at ? fmtDateTime(s.end_at, S.tz) : 'משמרת פתוחה'}</dd>
      <dt>מיקום יציאה</dt><dd>${s.end_at ? (s.end_lat != null ? `${fmtDistance(s.end_distance_m)} · ${s.end_verified ? 'אומת' : 'לא אומת'} · ${mapLink(s.end_lat, s.end_lng)}` : (s.end_verified ? '—' : 'ללא מיקום')) : '—'}</dd>
      <dt>משך</dt><dd class="num">${hhmm(s.seconds)}</dd>
      <dt>הערה</dt><dd>${esc(s.note || '—')}</dd>
      <dt>סימונים</dt><dd>${flags.length ? flags.map((f) => `<div>• ${esc(f)}</div>`).join('') : 'אין'}</dd>
    </dl>
    <div class="btn-row" style="margin-top:18px">
      ${s.suspicious ? `<button class="btn teal" data-review>${icon('check')}סימון כנבדק ותקין</button>` : ''}
      <button class="btn ghost" data-close>סגירה</button>
    </div>`, {
    onMount: (m, close) => {
      const r = m.querySelector('[data-review]');
      if (r) r.onclick = async () => {
        const reason = prompt('הערת בדיקה (חובה, לפחות 3 תווים):', 'נבדק מול העובד/ת');
        if (!reason || reason.trim().length < 3) return;
        try { await api(`/admin/shifts/${s.id}/review`, { method: 'POST', body: { reason } }); toast('סומן כנבדק'); close(); reload(); }
        catch (e) { toast(e.message, 'error'); }
      };
    },
  });
}

function editShift(s, reload) {
  const isNew = !s;
  modal(`
    <h2>${isNew ? 'הוספת דיווח ידני' : `תיקון דיווח — ${esc(s.full_name)}`}</h2>
    <div class="alert hidden" id="e-err"></div>
    <form id="e-form">
      ${isNew ? `<div class="field"><label>עובד/ת</label><select class="input" id="e-user" required>${userOptions('', false)}</select></div>` : ''}
      <div class="row">
        <div class="field"><label>שעת כניסה</label><input class="input" type="datetime-local" id="e-start" value="${s ? localInput(s.start_at, S.tz) : `${today()}T08:00`}" required></div>
        <div class="field"><label>שעת יציאה</label><input class="input" type="datetime-local" id="e-end" value="${s ? localInput(s.end_at, S.tz) : `${today()}T16:00`}"><span class="hint">השאירו ריק למשמרת פתוחה</span></div>
      </div>
      <div class="field"><label>הערה</label><input class="input" id="e-note" value="${esc(s?.note || '')}" maxlength="500"></div>
      <div class="field"><label>סיבת התיקון (חובה — נשמרת ביומן השינויים)</label><input class="input" id="e-reason" required minlength="3" placeholder="לדוגמה: העובדת שכחה לדווח יציאה"></div>
      <div class="btn-row">
        <button class="btn teal" type="submit">${icon('check')}שמירה</button>
        ${isNew ? '' : `<button class="btn danger" type="button" id="e-del">${icon('trash')}מחיקת דיווח</button>`}
        <button class="btn ghost" type="button" data-close>ביטול</button>
      </div>
    </form>`, {
    onMount: (m, close) => {
      const err = (t) => { const e = m.querySelector('#e-err'); e.textContent = t; e.classList.remove('hidden'); };
      m.querySelector('#e-form').onsubmit = async (ev) => {
        ev.preventDefault();
        const reason = m.querySelector('#e-reason').value.trim();
        if (reason.length < 3) return err('יש לפרט סיבה לתיקון');
        const body = { start: m.querySelector('#e-start').value, end: m.querySelector('#e-end').value || null, note: m.querySelector('#e-note').value, reason };
        try {
          if (isNew) await api('/admin/shifts', { method: 'POST', body: { ...body, userId: Number(m.querySelector('#e-user').value) } });
          else await api(`/admin/shifts/${s.id}`, { method: 'PATCH', body });
          toast('הדיווח נשמר ותועד ביומן'); close(); reload();
        } catch (e) { err(e.message); }
      };
      const del = m.querySelector('#e-del');
      if (del) del.onclick = async () => {
        const reason = m.querySelector('#e-reason').value.trim();
        if (reason.length < 3) return err('יש לפרט סיבה למחיקה בשדה "סיבת התיקון"');
        if (!(await confirmDialog({ title: 'מחיקת דיווח', text: 'הדיווח יוסר מהחישובים (יישמר ביומן השינויים).', okText: 'מחיקה', danger: true }))) return;
        try { await api(`/admin/shifts/${s.id}`, { method: 'DELETE', body: { reason } }); toast('הדיווח נמחק'); close(); reload(); }
        catch (e) { err(e.message); }
      };
    },
  });
}

// =============== SUMMARY ===============
let sumMode = 'week', sumAnchor = null;
async function summary() {
  sumAnchor ||= today();
  const r = sumMode === 'week' ? weekRange(sumAnchor) : monthRange(sumAnchor);
  const data = await api(`/admin/summary?from=${r.from}&to=${r.to}`);
  const days = [];
  for (let d = r.from; d <= r.to; d = addDays(d, 1)) days.push(d);
  const title = sumMode === 'week'
    ? `שבוע ${fmtDate(`${r.from}T12:00:00Z`, 'UTC', { day: 'numeric', month: 'numeric' })}–${fmtDate(`${r.to}T12:00:00Z`, 'UTC', { day: 'numeric', month: 'numeric', year: 'numeric' })}`
    : fmtDate(`${r.from}T12:00:00Z`, 'UTC', { month: 'long', year: 'numeric' });
  const total = data.employees.reduce((a, e) => a + e.totalSeconds, 0);
  main.innerHTML = `
    <div class="card">
      <div class="toolbar" style="justify-content:space-between;align-items:center">
        <div class="seg" id="s-mode"><button data-m="week" class="${sumMode === 'week' ? 'active' : ''}">שבועי</button><button data-m="month" class="${sumMode === 'month' ? 'active' : ''}">חודשי</button></div>
        <div class="btn-row" style="align-items:center">
          <button class="btn ghost sm" id="s-prev" aria-label="הקודם">→</button>
          <strong>${esc(title)}</strong>
          <button class="btn ghost sm" id="s-next" aria-label="הבא">←</button>
        </div>
        <a class="btn teal sm" href="/api/admin/reports/attendance.xlsx?from=${r.from}&to=${r.to}">${icon('download')}Excel</a>
      </div>
      <p class="muted">סה"כ לכל העובדים: <strong class="num">${hhmm(total)}</strong> שעות</p>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>עובד/ת</th>${sumMode === 'week' ? days.map((d) => `<th>${esc(fmtDate(`${d}T12:00:00Z`, 'UTC', { weekday: 'short', day: 'numeric' }))}</th>`).join('') : ''}<th>ימים</th><th>משמרות</th><th>סה"כ</th></tr></thead>
        <tbody>${data.employees.map((e) => `<tr>
          <td><strong>${esc(e.fullName)}</strong><div class="sub">${esc(e.jobTitle)}</div></td>
          ${sumMode === 'week' ? days.map((d) => `<td class="num">${e.days[d] ? hhmm(e.days[d]) : '<span class="muted">—</span>'}</td>`).join('') : ''}
          <td class="num">${Object.keys(e.days).length}</td><td class="num">${e.shifts}</td>
          <td class="num"><strong>${hhmm(e.totalSeconds)}</strong></td></tr>`).join('')}
        </tbody></table></div>
    </div>`;
  $('#s-mode').onclick = (e) => { const b = e.target.closest('button'); if (b) { sumMode = b.dataset.m; summary(); } };
  const shift = (dir) => {
    sumAnchor = sumMode === 'week' ? addDays(r.from, dir * 7) : (dir < 0 ? addDays(r.from, -1) : addDays(r.to, 1));
    summary();
  };
  $('#s-prev').onclick = () => shift(-1);
  $('#s-next').onclick = () => shift(1);
}

// =============== REPORTS ===============
async function reports() {
  const m = monthRange(today());
  const prev = monthRange(addDays(m.from, -1));
  main.innerHTML = `
    <div class="card" style="max-width:640px">
      <h2 class="card-title">${icon('file')}הפקת דוח נוכחות ל-Excel</h2>
      <p class="muted">הדוח כולל גיליון סיכום לכל עובד, סיכום יומי ופירוט מלא של כל המשמרות (כולל מרחק מהמשרד, תיקונים ודיווחים לבדיקה).</p>
      <div class="btn-row" style="margin-bottom:14px">
        <button class="btn ghost sm" data-r="${m.from}|${today()}">החודש</button>
        <button class="btn ghost sm" data-r="${prev.from}|${prev.to}">החודש הקודם</button>
        <button class="btn ghost sm" data-r="${weekRange(today()).from}|${today()}">השבוע</button>
      </div>
      <div class="row">
        <div class="field"><label>מתאריך</label><input class="input" type="date" id="r-from" value="${m.from}"></div>
        <div class="field"><label>עד תאריך</label><input class="input" type="date" id="r-to" value="${today()}"></div>
      </div>
      <div class="field"><label>עובד</label><select class="input" id="r-user">${userOptions('')}</select></div>
      <button class="btn teal block" id="r-go">${icon('download')}הורדת קובץ Excel</button>
    </div>`;
  $$('[data-r]', main).forEach((b) => (b.onclick = () => { const [f, t] = b.dataset.r.split('|'); $('#r-from').value = f; $('#r-to').value = t; }));
  $('#r-go').onclick = () => {
    const qs = new URLSearchParams({ from: $('#r-from').value, to: $('#r-to').value });
    if ($('#r-user').value) qs.set('userId', $('#r-user').value);
    if (qs.get('from') > qs.get('to')) return toast('טווח תאריכים לא תקין', 'error');
    location.href = `/api/admin/reports/attendance.xlsx?${qs}`;
  };
}

// =============== USERS ===============
async function users() {
  await loadUsers();
  main.innerHTML = `
    <div class="card">
      <div class="toolbar" style="justify-content:space-between;align-items:center">
        <h2 class="card-title" style="margin:0">${icon('users')}עובדים ומזכירות</h2>
        <button class="btn teal" id="u-add">${icon('plus')}הוספת עובד/ת</button>
      </div>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>שם</th><th>תפקיד</th><th>כניסה</th><th>הרשאה</th><th>טלפון</th><th>כניסה אחרונה</th><th>סטטוס</th><th></th></tr></thead>
        <tbody>${S.users.map((u) => `<tr>
          <td><strong>${esc(u.full_name)}</strong></td><td>${esc(u.job_title)}</td>
          <td>${u.link_login ? '<span class="sub">כניסה בקישור</span>' : `<span dir="ltr">${esc(u.username)}</span>`}</td>
          <td>${u.role === 'admin' ? '<span class="badge">מנהל/ת</span>' : 'עובד/ת'}</td>
          <td dir="ltr" style="text-align:right">${esc(u.phone)}</td>
          <td class="num sub">${u.last_login_at ? fmtDateTime(u.last_login_at, S.tz) : '—'}</td>
          <td>${u.active ? '<span class="badge in">פעיל</span>' : '<span class="badge">לא פעיל</span>'}${u.must_change_password && u.active && !u.link_login ? ' <span class="badge warn">סיסמה זמנית</span>' : ''}${u.link_login && u.active && !u.last_login_at ? ' <span class="badge warn">טרם התחבר/ה</span>' : ''}</td>
          <td class="actions">
            <button class="btn ghost sm" data-u-edit="${u.id}" aria-label="עריכה">${icon('edit')}</button>
            ${u.role === 'employee' && u.active ? `<button class="btn teal sm" data-u-link="${u.id}">${icon('send')}שליחת קישור</button>` : ''}
            ${u.role !== 'employee' ? `<button class="btn ghost sm" data-u-pw="${u.id}" aria-label="איפוס סיסמה">${icon('key')}</button>` : ''}
            ${u.active && u.id !== S.me.user.id ? `<button class="btn danger sm" data-u-del="${u.id}" aria-label="הסרה">${icon('trash')}</button>` : ''}
          </td></tr>`).join('')}
        </tbody></table></div>
    </div>`;
  $('#u-add').onclick = () => userForm(null);
  $$('[data-u-edit]', main).forEach((b) => (b.onclick = () => userForm(S.users.find((u) => u.id == b.dataset.uEdit))));
  $$('[data-u-pw]', main).forEach((b) => (b.onclick = () => resetPw(S.users.find((u) => u.id == b.dataset.uPw))));
  $$('[data-u-link]', main).forEach((b) => (b.onclick = async () => {
    const u = S.users.find((x) => x.id == b.dataset.uLink);
    if (u.last_login_at && !(await confirmDialog({ title: `קישור חדש ל${u.full_name}`, text: 'שליחת קישור חדש תנתק את הטלפון הקודם (למשל אם הוחלף או אבד). להמשיך?', okText: 'יצירת קישור' }))) return;
    try { const l = await api(`/admin/users/${u.id}/login-link`, { method: 'POST' }); showLink(u, l); users(); }
    catch (e) { toast(e.message, 'error'); }
  }));
  $$('[data-u-del]', main).forEach((b) => (b.onclick = async () => {
    const u = S.users.find((x) => x.id == b.dataset.uDel);
    if (!(await confirmDialog({ title: `הסרת ${u.full_name}`, text: 'העובד/ת לא יוכל/תוכל להתחבר. היסטוריית הנוכחות תישמר.', okText: 'הסרה', danger: true }))) return;
    try { await api(`/admin/users/${u.id}`, { method: 'DELETE' }); toast('העובד/ת הוסר/ה'); users(); } catch (e) { toast(e.message, 'error'); }
  }));
}

const genPassword = () => {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const r = crypto.getRandomValues(new Uint32Array(10));
  return [...r].map((n) => a[n % a.length]).join('');
};

function userForm(u) {
  const isNew = !u;
  const pw = genPassword();
  modal(`
    <h2>${isNew ? 'הוספת עובד/ת' : `עריכת ${esc(u.full_name)}`}</h2>
    <div class="alert hidden" id="u-err"></div>
    <form id="u-form">
      <div class="field"><label>שם מלא</label><input class="input" id="u-name" value="${esc(u?.full_name || '')}" required></div>
      <div class="row">
        <div class="field"><label>תפקיד</label><input class="input" id="u-title" value="${esc(u?.job_title || '')}" placeholder="מזכירת היישוב"></div>
        <div class="field"><label>טלפון</label><input class="input" id="u-phone" dir="ltr" value="${esc(u?.phone || '')}" inputmode="tel"></div>
      </div>
      ${isNew ? `
      <div class="row hidden" id="u-cred">
        <div class="field"><label>שם משתמש (אנגלית)</label><input class="input" id="u-user" dir="ltr" pattern="[a-zA-Z0-9._-]{3,}" autocapitalize="none"></div>
        <div class="field"><label>סיסמה זמנית</label><input class="input" id="u-pass" dir="ltr" value="${pw}" minlength="8"><span class="hint">תוחלף בכניסה הראשונה</span></div>
      </div>
      <p class="hint muted" id="u-linkhint">${icon('send')} העובד/ת יקבל/תקבל קישור כניסה אישי לוואטסאפ — בלי שם משתמש וסיסמה.</p>` : ''}
      <div class="row">
        <div class="field"><label>הרשאה</label><select class="input" id="u-role">
          <option value="employee" ${u?.role !== 'admin' ? 'selected' : ''}>עובד/ת — רואה רק את הנתונים שלו/ה</option>
          <option value="admin" ${u?.role === 'admin' ? 'selected' : ''}>מנהל/ת — ניהול מלא של היישוב</option>
        </select></div>
        ${!isNew ? `<div class="field"><label>סטטוס</label><select class="input" id="u-active"><option value="1" ${u.active ? 'selected' : ''}>פעיל</option><option value="0" ${!u.active ? 'selected' : ''}>לא פעיל</option></select></div>` : ''}
      </div>
      <div class="btn-row"><button class="btn teal">${icon('check')}שמירה</button><button class="btn ghost" type="button" data-close>ביטול</button></div>
    </form>`, {
    onMount: (m, close) => {
      const roleSel = m.querySelector('#u-role');
      const syncRole = () => {
        const admin = roleSel.value === 'admin';
        m.querySelector('#u-cred')?.classList.toggle('hidden', !admin);
        m.querySelector('#u-linkhint')?.classList.toggle('hidden', admin);
      };
      roleSel.addEventListener('change', syncRole); syncRole();
      m.querySelector('#u-form').onsubmit = async (ev) => {
        ev.preventDefault();
        const v = (id) => m.querySelector(id)?.value;
        try {
          if (isNew) {
            const admin = v('#u-role') === 'admin';
            const body = { fullName: v('#u-name'), jobTitle: v('#u-title'), phone: v('#u-phone'), role: v('#u-role') };
            if (admin) Object.assign(body, { username: v('#u-user'), password: v('#u-pass') });
            const r = await api('/admin/users', { method: 'POST', body });
            close();
            if (r.link) showLink(r.user, r.link);
            else modal(`<h2>המנהל/ת נוסף/ה בהצלחה</h2><p>יש למסור את פרטי הכניסה:</p>
              <dl class="kv"><dt>כתובת</dt><dd dir="ltr">${esc(location.origin)}</dd><dt>שם משתמש</dt><dd dir="ltr">${esc(body.username)}</dd><dt>סיסמה זמנית</dt><dd dir="ltr"><strong>${esc(body.password)}</strong></dd></dl>
              <div class="btn-row" style="margin-top:16px"><button class="btn teal" data-close>סגירה</button></div>`);
          } else {
            await api(`/admin/users/${u.id}`, { method: 'PATCH', body: { fullName: v('#u-name'), jobTitle: v('#u-title'), phone: v('#u-phone'), role: v('#u-role'), active: v('#u-active') === '1' } });
            close(); toast('הפרטים עודכנו');
          }
          users();
        } catch (e) { const el = m.querySelector('#u-err'); el.textContent = e.message; el.classList.remove('hidden'); }
      };
    },
  });
}

function waPhone(phone) {
  const d = (phone || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('972')) return d;
  if (d.startsWith('0')) return `972${d.slice(1)}`;
  return d;
}

function showLink(u, l) {
  const first = (u.full_name || '').split(' ')[0];
  const code = `${l.code.slice(0, 3)} ${l.code.slice(3)}`;
  const text = `שלום ${first}, זה הקישור האישי שלך לדיווח נוכחות:\n${l.url}\n\nלוחצים עליו פעם אחת מהטלפון — ומשם המערכת זוכרת אותך.\nאם תתבקש/י קוד כניסה: ${l.code}`;
  const wa = `https://wa.me/${waPhone(u.phone)}?text=${encodeURIComponent(text)}`;
  modal(`
    <h2>קישור כניסה ל${esc(u.full_name)}</h2>
    <p class="muted">שלחו את ההודעה לטלפון של העובד/ת. לחיצה אחת על הקישור — ומשם הטלפון מחובר קבוע. הקישור בתוקף 7 ימים.</p>
    <a class="btn teal block" href="${esc(wa)}" target="_blank" rel="noopener">${icon('send')}שליחה בוואטסאפ${u.phone ? '' : ' (בחירת איש קשר)'}</a>
    <div class="field" style="margin-top:16px">
      <label>או העתקת הקישור</label>
      <div class="row" style="flex-wrap:nowrap"><input class="input" id="l-url" dir="ltr" readonly value="${esc(l.url)}"><button class="btn ghost" style="flex:0 0 auto" id="l-copy">העתקה</button></div>
    </div>
    <div class="stat" style="text-align:center"><div class="k">קוד כניסה (אם יתבקש)</div><div class="v num" style="letter-spacing:4px">${esc(code)}</div></div>
    <div class="btn-row" style="margin-top:16px"><button class="btn ghost" data-close>סגירה</button></div>`, {
    onMount: (m) => {
      m.querySelector('#l-copy').onclick = async () => {
        try { await navigator.clipboard.writeText(text); toast('ההודעה הועתקה'); }
        catch { m.querySelector('#l-url').select(); document.execCommand('copy'); toast('הקישור הועתק'); }
      };
    },
  });
}

function resetPw(u) {
  const pw = genPassword();
  modal(`<h2>איפוס סיסמה — ${esc(u.full_name)}</h2>
    <div class="field"><label>סיסמה זמנית חדשה</label><input class="input" id="p-new" dir="ltr" value="${pw}" minlength="8"></div>
    <p class="muted">כל החיבורים הקיימים של העובד/ת ינותקו, ובכניסה הבאה תידרש החלפת סיסמה.</p>
    <div class="btn-row"><button class="btn teal" id="p-go">איפוס</button><button class="btn ghost" data-close>ביטול</button></div>`, {
    onMount: (m, close) => {
      m.querySelector('#p-go').onclick = async () => {
        try { await api(`/admin/users/${u.id}/reset-password`, { method: 'POST', body: { password: m.querySelector('#p-new').value } }); close(); toast('הסיסמה אופסה'); users(); }
        catch (e) { toast(e.message, 'error'); }
      };
    },
  });
}

// =============== OFFICE ===============
async function office() {
  const { offices, yourIp } = await api('/admin/offices');
  const o = offices[0];
  if (!o) { main.innerHTML = '<div class="card empty">לא הוגדר משרד ליישוב</div>'; return; }
  const mapSrc = (lat, lng) => {
    const d = 0.004;
    return `https://www.openstreetmap.org/export/embed.html?bbox=${lng - d},${lat - d},${lng + d},${lat + d}&layer=mapnik&marker=${lat},${lng}`;
  };
  main.innerHTML = `
    <div class="grid-2">
      <form class="card" id="o-form">
        <h2 class="card-title">${icon('building')}מיקום המשרד ורדיוס האימות</h2>
        <div class="row">
          <div class="field"><label>שם המשרד</label><input class="input" id="o-name" value="${esc(o.name)}" required></div>
          <div class="field"><label>כתובת</label><input class="input" id="o-addr" value="${esc(o.address)}"></div>
        </div>
        <div class="row">
          <div class="field"><label>קו רוחב (Latitude)</label><input class="input" id="o-lat" dir="ltr" inputmode="decimal" value="${o.lat}" required></div>
          <div class="field"><label>קו אורך (Longitude)</label><input class="input" id="o-lng" dir="ltr" inputmode="decimal" value="${o.lng}" required></div>
        </div>
        <div class="btn-row" style="margin-bottom:14px">
          <button class="btn ghost sm" type="button" id="o-here">${icon('crosshair')}השתמש במיקום הנוכחי שלי</button>
          <a class="btn ghost sm" id="o-gmaps" target="_blank" rel="noopener" href="https://www.google.com/maps?q=${o.lat},${o.lng}">${icon('pin')}בדיקה ב-Google Maps</a>
        </div>
        <div class="row">
          <div class="field"><label>רדיוס מותר (מטרים)</label><input class="input" id="o-radius" type="number" min="10" max="5000" value="${o.radius_m}" required><span class="hint">ברירת מחדל: 100 מ'</span></div>
          <div class="field"><label>דיוק GPS מינימלי (מטרים)</label><input class="input" id="o-acc" type="number" min="5" max="1000" value="${o.max_accuracy_m}" required><span class="hint">קריאה פחות מדויקת מזה תידחה</span></div>
        </div>
        <h2 class="card-title" style="margin-top:8px">${icon('wifi')}רשת המשרד (שכבת הגנה נוספת)</h2>
        <div class="field">
          <label>כתובות IP ציבוריות של רשת המשרד</label>
          <textarea class="input" id="o-ips" dir="ltr" rows="2" placeholder="203.0.113.10, 198.51.100.0/24">${esc((o.trusted_ips || []).join(', '))}</textarea>
          <span class="hint">הכתובת שלך כרגע: <span dir="ltr">${esc(yourIp || '')}</span> <button class="btn ghost sm" type="button" id="o-addip">הוספה</button></span>
        </div>
        <label class="check"><input type="checkbox" id="o-reqip" ${o.require_trusted_ip ? 'checked' : ''}> לחייב דיווח מרשת ה-WiFi של המשרד</label>
        <p class="hint muted">ללא סימון — דיווח מרשת אחרת יתקבל אך יקבל ציון סיכון; מרשת המשרד מקבל אמינות גבוהה יותר.</p>
        <button class="btn teal block" style="margin-top:10px">${icon('check')}שמירת הגדרות</button>
      </form>
      <div class="card">
        <h2 class="card-title">${icon('pin')}תצוגת מפה</h2>
        <iframe class="map-frame" id="o-map" title="מפת המשרד" loading="lazy" src="${mapSrc(o.lat, o.lng)}"></iframe>
        <p class="muted">הסמן מציג את נקודת המשרד. עובד/ת יוכל/תוכל להתחיל משמרת רק בטווח של <strong id="o-rtext">${o.radius_m}</strong> מטר ממנה.</p>
      </div>
    </div>`;
  const updMap = () => {
    const lat = Number($('#o-lat').value), lng = Number($('#o-lng').value);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      $('#o-map').src = mapSrc(lat, lng);
      $('#o-gmaps').href = `https://www.google.com/maps?q=${lat},${lng}`;
    }
  };
  $('#o-lat').addEventListener('change', updMap);
  $('#o-lng').addEventListener('change', updMap);
  $('#o-radius').addEventListener('input', () => ($('#o-rtext').textContent = $('#o-radius').value));
  $('#o-addip').onclick = () => {
    const cur = $('#o-ips').value.split(/[\s,]+/).filter(Boolean);
    if (yourIp && !cur.includes(yourIp)) cur.push(yourIp);
    $('#o-ips').value = cur.join(', ');
  };
  $('#o-here').onclick = async () => {
    try {
      toast('מאתר מיקום…');
      const samples = await collectLocation({ maxWaitMs: 15000, goodAccuracy: 15 });
      const best = samples.sort((a, b) => a.accuracy - b.accuracy)[0];
      $('#o-lat').value = best.lat.toFixed(6); $('#o-lng').value = best.lng.toFixed(6);
      updMap();
      toast(`המיקום עודכן (דיוק ${Math.round(best.accuracy)} מ') — יש ללחוץ שמירה`);
    } catch (e) { toast(e.message, 'error'); }
  };
  $('#o-form').onsubmit = async (ev) => {
    ev.preventDefault();
    const body = {
      name: $('#o-name').value, address: $('#o-addr').value,
      lat: Number($('#o-lat').value), lng: Number($('#o-lng').value),
      radiusM: Number($('#o-radius').value), maxAccuracyM: Number($('#o-acc').value),
      trustedIps: $('#o-ips').value.split(/[\s,]+/).filter(Boolean), requireTrustedIp: $('#o-reqip').checked,
    };
    try { await api(`/admin/offices/${o.id}`, { method: 'PUT', body }); toast('ההגדרות נשמרו ותועדו ביומן'); }
    catch (e) { toast(e.message, 'error'); }
  };
}

// =============== AUDIT ===============
const ACTION_TEXT = {
  created: 'נוצר', updated: 'עודכן', deactivated: 'הוסר', password_reset: 'איפוס סיסמה', password_changed: 'החלפת סיסמה',
  created_manual: 'דיווח ידני נוסף', corrected: 'דיווח תוקן', deleted: 'דיווח נמחק', reviewed: 'נבדק ואושר', exported: 'הופק דוח', login_link: 'נשלח קישור כניסה', setup: 'הקמת המערכת',
};
const ENTITY_TEXT = { organization: 'יישוב', user: 'משתמש', shift: 'משמרת', office: 'משרד', report: 'דוח' };

async function audit() {
  const [{ entries }, { attempts, flagLabels }] = await Promise.all([api('/admin/audit'), api('/admin/attempts')]);
  S.flagLabels = flagLabels;
  const diff = (b, a) => {
    if (!b || !a) return '';
    const keys = ['start_at', 'end_at', 'note', 'full_name', 'role', 'active', 'job_title', 'radius_m', 'lat', 'lng', 'max_accuracy_m', 'trusted_ips', 'require_trusted_ip'];
    return keys.filter((k) => k in a && JSON.stringify(a[k]) !== JSON.stringify(b[k]))
      .map((k) => {
        const f = (v) => (/_at$/.test(k) && v ? fmtDateTime(v, S.tz) : JSON.stringify(v));
        return `<div class="sub">${esc(k)}: <span class="num">${esc(f(b[k]))}</span> ← <span class="num">${esc(f(a[k]))}</span></div>`;
      }).join('');
  };
  main.innerHTML = `
    <div class="grid-2">
      <div class="card">
        <h2 class="card-title">${icon('shield')}יומן שינויים (לא ניתן למחיקה)</h2>
        <ul class="list">${entries.map((e) => `<li>
          <div class="grow">
            <div><strong>${esc(e.actor_name)}</strong> · ${esc(ACTION_TEXT[e.action] || e.action)} · ${esc(ENTITY_TEXT[e.entity] || e.entity)} ${e.entity_id ? `#${esc(e.entity_id)}` : ''}</div>
            ${e.reason ? `<div class="sub">סיבה: ${esc(e.reason)}</div>` : ''}
            ${diff(e.before, e.after)}
          </div>
          <span class="sub num">${fmtDateTime(e.created_at, S.tz)}</span>
        </li>`).join('') || '<li class="empty">אין רשומות</li>'}</ul>
      </div>
      <div class="card">
        <h2 class="card-title">${icon('pin')}ניסיונות דיווח אחרונים</h2>
        <ul class="list">${attempts.map((a) => `<li>
          <span class="avatar ${a.accepted ? 'in' : ''}" style="${a.accepted ? '' : 'background:var(--danger-50);color:var(--danger)'}">${icon(a.accepted ? 'check' : 'x')}</span>
          <div class="grow">
            <div><strong>${esc(a.full_name)}</strong> · ${a.action === 'start' ? 'כניסה' : 'יציאה'} · ${esc(codeText(a.code))}</div>
            <div class="sub">${a.distance_m != null ? `${fmtDistance(a.distance_m)} · ` : ''}${a.accuracy_m != null ? `דיוק ${Math.round(a.accuracy_m)} מ' · ` : ''}IP <span dir="ltr">${esc(a.ip || '')}</span></div>
            ${a.flags.length ? `<div class="sub">${a.flags.map((f) => esc(flagText(f))).join(' · ')}</div>` : ''}
          </div>
          <span class="sub num">${fmtDateTime(a.created_at, S.tz)}</span>
        </li>`).join('') || '<li class="empty">אין ניסיונות</li>'}</ul>
      </div>
    </div>`;
}

boot().catch((e) => { main.innerHTML = `<div class="card alert">${esc(e.message)}</div>`; });
