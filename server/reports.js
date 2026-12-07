import ExcelJS from 'exceljs';

const NAVY = 'FF0B1F3A', TEAL = 'FF14B8A6';

function fmtParts(d, tz) {
  if (!d) return { date: '', time: '' };
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const time = new Intl.DateTimeFormat('he-IL', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  return { date, time };
}
const weekday = (d, tz) => new Intl.DateTimeFormat('he-IL', { timeZone: tz, weekday: 'long' }).format(d);
const hhmm = (sec) => `${Math.floor(sec / 3600)}:${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}`;
const hours = (sec) => Math.round((sec / 3600) * 100) / 100;

function styleHeader(ws) {
  const row = ws.getRow(1);
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
  row.alignment = { vertical: 'middle', horizontal: 'center' };
  row.height = 24;
  ws.views = [{ rightToLeft: true, state: 'frozen', ySplit: 1 }];
}

export async function buildAttendanceWorkbook({ shifts, from, to, orgName, tz }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'נוכחות היישוב';
  wb.created = new Date();

  // --- summary ---
  const sum = wb.addWorksheet('סיכום');
  sum.columns = [
    { header: 'עובד/ת', key: 'name', width: 24 },
    { header: 'ימי עבודה', key: 'days', width: 12 },
    { header: 'משמרות', key: 'count', width: 10 },
    { header: 'סה"כ שעות (עשרוני)', key: 'hours', width: 18 },
    { header: 'סה"כ (ש:דק)', key: 'hhmm', width: 14 },
    { header: 'דיווחים לבדיקה', key: 'susp', width: 16 },
    { header: 'דיווחים שתוקנו', key: 'edited', width: 16 },
  ];
  styleHeader(sum);
  const byUser = new Map();
  for (const s of shifts) {
    const e = byUser.get(s.user_id) || { name: s.full_name, days: new Set(), count: 0, sec: 0, susp: 0, edited: 0, perDay: new Map() };
    e.days.add(s.day); e.count++; e.sec += s.seconds;
    if (s.suspicious) e.susp++;
    if (s.edited) e.edited++;
    e.perDay.set(s.day, (e.perDay.get(s.day) || 0) + s.seconds);
    byUser.set(s.user_id, e);
  }
  const users = [...byUser.values()].sort((a, b) => a.name.localeCompare(b.name, 'he'));
  for (const e of users) {
    sum.addRow({ name: e.name, days: e.days.size, count: e.count, hours: hours(e.sec), hhmm: hhmm(e.sec), susp: e.susp, edited: e.edited });
  }
  const total = users.reduce((s, e) => s + e.sec, 0);
  const tr = sum.addRow({ name: 'סה"כ', count: shifts.length, hours: hours(total), hhmm: hhmm(total) });
  tr.font = { bold: true };
  tr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE6FAF7' } };
  sum.addRow([]);
  sum.addRow([`${orgName} — דוח נוכחות לתקופה ${from} עד ${to}`]).font = { italic: true, color: { argb: 'FF64748B' } };

  // --- daily totals ---
  const daily = wb.addWorksheet('סיכום יומי');
  daily.columns = [
    { header: 'עובד/ת', key: 'name', width: 24 },
    { header: 'תאריך', key: 'day', width: 14 },
    { header: 'שעות (עשרוני)', key: 'hours', width: 14 },
    { header: 'ש:דק', key: 'hhmm', width: 10 },
  ];
  styleHeader(daily);
  for (const e of users) {
    for (const [day, sec] of [...e.perDay.entries()].sort()) daily.addRow({ name: e.name, day, hours: hours(sec), hhmm: hhmm(sec) });
  }

  // --- details ---
  const det = wb.addWorksheet('פירוט משמרות');
  det.columns = [
    { header: 'עובד/ת', key: 'name', width: 22 },
    { header: 'תאריך', key: 'date', width: 12 },
    { header: 'יום', key: 'wd', width: 10 },
    { header: 'כניסה', key: 'in', width: 9 },
    { header: 'יציאה', key: 'out', width: 9 },
    { header: 'משך (ש:דק)', key: 'dur', width: 11 },
    { header: 'שעות (עשרוני)', key: 'hours', width: 13 },
    { header: 'מרחק בכניסה (מ\')', key: 'din', width: 15 },
    { header: 'מרחק ביציאה (מ\')', key: 'dout', width: 15 },
    { header: 'מיקום יציאה אומת', key: 'ev', width: 15 },
    { header: 'מקור', key: 'src', width: 10 },
    { header: 'תוקן ע"י מנהל', key: 'edited', width: 13 },
    { header: 'לבדיקה', key: 'susp', width: 9 },
    { header: 'הערה', key: 'note', width: 30 },
  ];
  styleHeader(det);
  for (const s of [...shifts].sort((a, b) => a.full_name.localeCompare(b.full_name, 'he') || new Date(a.start_at) - new Date(b.start_at))) {
    const i = fmtParts(s.start_at, tz), o = fmtParts(s.end_at, tz);
    const row = det.addRow({
      name: s.full_name, date: i.date, wd: weekday(s.start_at, tz), in: i.time, out: s.end_at ? o.time : 'פתוחה',
      dur: hhmm(s.seconds), hours: hours(s.seconds),
      din: s.start_distance_m != null ? Math.round(s.start_distance_m) : '', dout: s.end_distance_m != null ? Math.round(s.end_distance_m) : '',
      ev: s.end_at ? (s.end_verified ? 'כן' : 'לא') : '', src: s.source === 'manual' ? 'ידני' : 'GPS',
      edited: s.edited ? 'כן' : '', susp: s.suspicious ? 'כן' : '', note: s.note || '',
    });
    if (s.suspicious) row.getCell('susp').font = { bold: true, color: { argb: 'FFE11D48' } };
  }
  for (const ws of [sum, daily, det]) {
    ws.eachRow((row, n) => { if (n > 1) row.alignment = { horizontal: 'right' }; });
    ws.getRow(1).border = { bottom: { style: 'medium', color: { argb: TEAL } } };
  }
  return wb;
}
