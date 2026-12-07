import {
  api, $, $$, esc, icon, toast, confirmDialog, registerSW, logout,
  fmtTime, fmtDate, hhmm, hhmmss, fmtDistance, ymd, weekRange, monthRange, addDays,
} from './common.js';
import { collectLocation, nativeMockFlag, LocationError } from './location.js';
import { forcePasswordChange } from './pwchange.js';

registerSW();
$$('[data-icon]').forEach((el) => { el.innerHTML = icon(el.dataset.icon) + el.innerHTML; });

const state = { me: null, offset: 0, tz: 'Asia/Jerusalem', loadedAt: 0, busy: false };
const serverNow = () => Date.now() + state.offset;

// ---------------- load ----------------
async function load() {
  const t0 = Date.now();
  const me = await api('/me');
  const rtt = Date.now() - t0;
  state.offset = me.serverTime + rtt / 2 - Date.now();
  state.me = me;
  state.tz = me.org.timezone;
  state.loadedAt = serverNow();
  if (me.user.mustChangePassword) { await forcePasswordChange(); return load(); }
  render();
}

function render() {
  const { me } = state;
  $('#hello').textContent = `שלום, ${me.user.fullName.split(' ')[0]}`;
  $('#org-name').textContent = me.org.name;
  $('#admin-link').classList.toggle('hidden', me.user.role === 'employee');
  const open = me.openShift;
  const btn = $('#main-btn');
  btn.disabled = state.busy;
  btn.classList.toggle('end', !!open);
  btn.querySelector('[data-icon]').innerHTML = icon(state.busy ? 'loader' : open ? 'stop' : 'play');
  btn.classList.toggle('busy', state.busy);
  $('#main-label').textContent = state.busy ? 'רגע…' : open ? 'סיום משמרת' : 'התחלת משמרת';
  $('#timer-box').classList.toggle('hidden', !open);
  if (open) $('#timer-label').textContent = `במשמרת מאז ${fmtTime(open.start_at, state.tz)}`;

  const shifts = me.today.shifts;
  $('#today-count').textContent = shifts.length;
  $('#today-list').innerHTML = shifts.length ? shifts.map((s) => `
    <li>
      <span class="avatar ${s.end_at ? '' : 'in'}">${icon(s.end_at ? 'check' : 'clock')}</span>
      <div class="grow">
        <div><span class="num">${fmtTime(s.start_at, state.tz)}</span> – <span class="num">${s.end_at ? fmtTime(s.end_at, state.tz) : 'עכשיו'}</span></div>
        <div class="sub">${s.source === 'manual' ? 'הוזן ע"י מנהל' : s.edited ? 'תוקן ע"י מנהל' : s.end_at && !s.end_verified ? 'יציאה ללא אימות מיקום' : 'מיקום אומת'}</div>
      </div>
      <strong class="num" data-shift-dur="${s.id}">${hhmm(s.seconds)}</strong>
    </li>`).join('') : '<li class="empty">עדיין לא דווחו משמרות היום</li>';
  tick();
}

// ---------------- clock ----------------
function tick() {
  const now = new Date(serverNow());
  const parts = new Intl.DateTimeFormat('he-IL', { timeZone: state.tz, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).reduce((o, p) => ((o[p.type] = p.value), o), {});
  $('#clock').innerHTML = `${parts.hour}:${parts.minute}<span class="sec">${parts.second}</span>`;
  $('#today-date').textContent = fmtDate(now, state.tz);
  if (!state.me) return;
  const open = state.me.openShift;
  const sinceLoad = Math.max(0, (serverNow() - state.loadedAt) / 1000);
  if (open) {
    $('#timer').textContent = hhmmss(open.seconds + sinceLoad);
    const el = $(`[data-shift-dur="${open.id}"]`);
    if (el) el.textContent = hhmm(open.seconds + sinceLoad);
  }
  $('#today-total').textContent = hhmm(state.me.today.seconds + (open ? sinceLoad : 0));
}
setInterval(tick, 1000);
tick();

// ---------------- location status ----------------
function setStatus(kind, title, text) {
  const el = $('#loc-status');
  el.className = `status ${kind}`;
  const ic = { ok: 'check', error: 'alert', warn: 'alert', busy: 'loader', '': 'pin' }[kind];
  el.innerHTML = `${icon(ic)}<div><strong>${esc(title)}</strong><span>${esc(text)}</span></div>`;
}

// ---------------- report ----------------
async function report(action) {
  state.busy = true; render();
  let samples = [], gpsError;
  try {
    setStatus('busy', 'בודק מיקום…', 'נא להמתין מספר שניות ולא לסגור את המסך');
    try {
      samples = await collectLocation();
    } catch (e) {
      if (!(e instanceof LocationError)) throw e;
      gpsError = e.code;
      if (action === 'start') { setStatus('error', 'לא ניתן לאמת מיקום', e.message); return; }
    }
    setStatus('busy', 'מאמת מול השרת…', 'בודק שהינך באזור המשרד');
    const send = async (allowUnverified = false) => {
      const { nonce } = await api('/attendance/challenge', { method: 'POST', body: { action } });
      return api(`/attendance/${action}`, { method: 'POST', body: { nonce, samples, clientNow: Date.now(), nativeMock: nativeMockFlag(), allowUnverified, gpsError } });
    };
    let res;
    try {
      res = await send();
    } catch (e) {
      if (action === 'end' && e.data?.canForce) {
        setStatus('error', 'המיקום לא אומת', e.message);
        const ok = await confirmDialog({
          title: 'לסיים משמרת ללא אימות מיקום?',
          text: `${e.message}\nאפשר לסיים בכל זאת — שעת היציאה תירשם לפי שעון השרת, והדיווח יסומן "לא מאומת" ויועבר לבדיקת המנהל.`,
          okText: 'סיום בכל זאת', cancelText: 'חזרה', danger: true,
        });
        if (!ok) return;
        res = await send(true);
      } else throw e;
    }
    const loc = res.location;
    if (loc.verified) setStatus('ok', 'המיקום אומת', `${fmtDistance(loc.distance)} מ${loc.officeName || 'המשרד'} · דיוק ${loc.accuracy} מ'`);
    else setStatus('warn', 'היציאה נרשמה ללא אימות מיקום', 'הדיווח הועבר לבדיקת המנהל');
    toast(action === 'start' ? `המשמרת התחילה ב-${fmtTime(res.shift.start_at, state.tz)}` : `המשמרת הסתיימה · ${hhmm(res.shift.seconds)} שעות`);
    if (navigator.vibrate) navigator.vibrate(60);
  } catch (e) {
    if (e.code === 'ALREADY_OPEN' || e.code === 'NO_OPEN_SHIFT') setStatus('warn', 'המצב עודכן', e.message);
    else setStatus('error', 'הדיווח לא נקלט', e.message || 'אירעה שגיאה');
  } finally {
    state.busy = false;
    await load().catch(() => render());
  }
}

$('#main-btn').addEventListener('click', async () => {
  if (state.busy || !state.me) return;
  if (state.me.openShift) {
    const ok = await confirmDialog({ title: 'סיום משמרת', text: 'לסיים את המשמרת עכשיו?', okText: 'כן, סיום משמרת' });
    if (!ok) return;
    report('end');
  } else report('start');
});

$('#logout').addEventListener('click', async () => {
  if (state.me?.user.linkLogin) {
    const ok = await confirmDialog({ title: 'להתנתק מהטלפון?', text: 'אין צורך להתנתק — הטלפון זוכר אותך.\nאם תתנתקי, תצטרכי קישור או קוד חדש מהמנהל כדי להיכנס שוב.', okText: 'התנתקות', cancelText: 'הישארות מחוברת', danger: true });
    if (!ok) return;
  }
  logout();
});

// ---------------- history ----------------
let histRange = 'week';
async function loadHistory() {
  const today = ymd(serverNow(), state.tz);
  let r;
  if (histRange === 'week') r = weekRange(today);
  else if (histRange === 'month') r = monthRange(today);
  else r = monthRange(addDays(monthRange(today).from, -1));
  $('#hist-list').innerHTML = '<li class="empty">טוען…</li>';
  const data = await api(`/attendance/history?from=${r.from}&to=${r.to}`);
  const byDay = new Map();
  for (const s of data.shifts) {
    if (!byDay.has(s.day)) byDay.set(s.day, []);
    byDay.get(s.day).push(s);
  }
  $('#hist-total').textContent = hhmm(data.totalSeconds);
  $('#hist-days').textContent = byDay.size;
  $('#hist-list').innerHTML = byDay.size ? [...byDay.entries()].map(([day, list]) => {
    const total = list.reduce((a, s) => a + s.seconds, 0);
    return `<li>
      <span class="avatar">${new Date(`${day}T12:00:00Z`).getUTCDate()}</span>
      <div class="grow">
        <div>${esc(fmtDate(`${day}T12:00:00Z`, 'UTC', { weekday: 'long', day: 'numeric', month: 'long' }))}</div>
        <div class="sub">${list.slice().reverse().map((s) => `<span class="num">${fmtTime(s.start_at, state.tz)}–${s.end_at ? fmtTime(s.end_at, state.tz) : '…'}</span>`).join(' · ')}</div>
      </div>
      <strong class="num">${hhmm(total)}</strong>
    </li>`;
  }).join('') : '<li class="empty">אין דיווחים בתקופה זו</li>';
}

$('#hist-seg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-range]');
  if (!b) return;
  histRange = b.dataset.range;
  $$('#hist-seg button').forEach((x) => x.classList.toggle('active', x === b));
  loadHistory().catch((er) => toast(er.message, 'error'));
});

$$('.bottom-nav button[data-view]').forEach((b) => b.addEventListener('click', () => {
  $$('.bottom-nav button').forEach((x) => x.classList.toggle('active', x === b));
  $('#view-home').classList.toggle('hidden', b.dataset.view !== 'home');
  $('#view-history').classList.toggle('hidden', b.dataset.view !== 'history');
  if (b.dataset.view === 'history') loadHistory().catch((er) => toast(er.message, 'error'));
  window.scrollTo({ top: 0 });
}));

// refresh when returning to the app (e.g. after locking the phone)
document.addEventListener('visibilitychange', () => { if (!document.hidden && !state.busy) load().catch(() => {}); });

load().catch((e) => setStatus('error', 'שגיאה בטעינה', e.message));
