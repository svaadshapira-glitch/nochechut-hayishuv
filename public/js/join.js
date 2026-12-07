import { api, $, icon, esc } from './common.js';

$('#logo').innerHTML = icon('clock');
const token = new URLSearchParams(location.hash.slice(1)).get('t');
history.replaceState(null, '', '/join'); // remove the secret from the address bar

const ua = navigator.userAgent;
const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = /Android/.test(ua);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;

function installHelp() {
  if (standalone) return '';
  if (isIOS) {
    return `<div class="status" style="margin:16px 0"><span>${icon('plus')}</span><div>
      <strong>מומלץ: הוסיפי למסך הבית</strong>
      לחצי על כפתור השיתוף <b>⬆︎</b> בתחתית Safari ← <b>"הוסף למסך הבית"</b>.<br>
      בפתיחה הראשונה מהמסך הבית ייתכן שתתבקשי להקליד את <b>קוד 6 הספרות</b> שקיבלת בהודעה — פעם אחת בלבד.
    </div></div>`;
  }
  if (isAndroid) {
    return `<div class="status" style="margin:16px 0"><span>${icon('plus')}</span><div>
      <strong>מומלץ: הוסיפי למסך הבית</strong>
      לחצי על <b>⋮</b> בפינת Chrome ← <b>"הוספה למסך הבית"</b> / <b>"התקנת אפליקציה"</b>.
    </div></div>`;
  }
  return '';
}

async function run() {
  if (!token) throw new Error('הקישור חסר או שגוי. בקשו מהמנהל לשלוח קישור חדש.');
  const r = await api('/auth/link', { method: 'POST', body: { token } });
  $('#title').textContent = `שלום, ${r.fullName.split(' ')[0]}!`;
  $('#subtitle').textContent = 'החיבור הצליח';
  $('#box').innerHTML = `
    <div class="status ok">${icon('check')}<div><strong>את מחוברת</strong>מעכשיו הטלפון הזה זוכר אותך — לא צריך שם משתמש או סיסמה.</div></div>
    ${installHelp()}
    <a class="btn teal block" href="/app" style="margin-top:12px">${icon('clock')}למסך הדיווח</a>`;
}

run().catch((e) => {
  $('#title').textContent = 'הקישור לא עבד';
  $('#subtitle').textContent = '';
  $('#box').innerHTML = `<div class="alert">${esc(e.message)}</div><a class="btn ghost block" href="/">למסך הכניסה</a>`;
});
