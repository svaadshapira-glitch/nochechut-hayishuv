// אימות מיקום — כל ההחלטות מתקבלות בשרת.
import net from 'node:net';

const R = 6371000;
const toRad = (d) => (d * Math.PI) / 180;

export function distanceMeters(lat1, lng1, lat2, lng2) {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function decimals(n) {
  const s = String(n);
  if (s.includes('e-')) return 10;
  const i = s.indexOf('.');
  return i === -1 ? 0 : s.length - i - 1;
}

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
}

export function ipMatches(ip, rules) {
  if (!ip) return false;
  const clean = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  return rules.some((rule) => {
    rule = rule.trim();
    if (!rule) return false;
    if (!rule.includes('/')) return rule === clean;
    const [base, bitsStr] = rule.split('/');
    const bits = Number(bitsStr);
    if (!net.isIPv4(base) || !net.isIPv4(clean) || !(bits >= 0 && bits <= 32)) return false;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (ipv4ToInt(base) & mask) === (ipv4ToInt(clean) & mask);
  });
}

export const FLAG_LABELS = {
  ZERO_ACCURACY: 'דיוק GPS מושלם באופן לא טבעי (אופייני למיקום מדומה)',
  LOW_PRECISION: 'קואורדינטות מעוגלות (אופייני להזנה ידנית)',
  FROZEN_SAMPLES: 'מספר דגימות זהות לחלוטין לאורך זמן',
  REPEATED_COORDS: 'מיקום זהה בדיוק לדיווח קודם',
  IMPOSSIBLE_TRAVEL: 'מהירות תנועה בלתי אפשרית מאז הדיווח הקודם',
  CLOCK_SKEW: 'שעון המכשיר אינו תואם לשעון השרת',
  FUTURE_TIMESTAMP: 'חותמת זמן מיקום עתידית',
  UNTRUSTED_NETWORK: 'הדיווח לא נשלח מרשת המשרד',
  TRUSTED_NETWORK: 'הדיווח נשלח מרשת המשרד',
  NATIVE_MOCK: 'המכשיר דיווח על מיקום מדומה',
};

const WEIGHTS = {
  ZERO_ACCURACY: 3, LOW_PRECISION: 3, FROZEN_SAMPLES: 2, REPEATED_COORDS: 2,
  IMPOSSIBLE_TRAVEL: 3, CLOCK_SKEW: 1, FUTURE_TIMESTAMP: 2, UNTRUSTED_NETWORK: 1, TRUSTED_NETWORK: -2,
};
export const BLOCK_SCORE = 4;
export const SUSPICIOUS_SCORE = 2;
const MAX_SAMPLE_AGE_MS = 60_000;

/**
 * @param {object} p
 * @param {Array<{lat,lng,accuracy,timestamp}>} p.samples  readings taken during this action only
 * @param {number} p.clientNow    device clock (ms) when sending
 * @param {boolean} p.nativeMock  set by a native wrapper (Capacitor) if the OS flags mock location
 * @param {Array} p.offices       active offices of the organization
 * @param {string} p.ip
 * @param {{lat,lng,at:Date}|null} p.prev  last stored location of this user
 * @param {Array<{lat,lng}>} p.history     recent stored coordinates of this user
 * @param {number} p.serverNow
 */
export function evaluateLocation({ samples, clientNow, nativeMock, offices, ip, prev, history = [], serverNow = Date.now() }) {
  const flags = [];
  const fail = (code, message, extra = {}) => ({ ok: false, code, message, flags, ...extra });

  if (!offices.length) return fail('NO_OFFICE', 'לא הוגדר משרד ליישוב. פנו למנהל המערכת.');
  if (!samples?.length) return fail('NO_GPS', 'לא התקבל מיקום מהמכשיר.');

  // Only fresh readings (the browser may hand back a cached position)
  const fresh = samples.filter((s) => clientNow - s.timestamp <= MAX_SAMPLE_AGE_MS);
  if (samples.some((s) => s.timestamp - clientNow > 5000)) flags.push('FUTURE_TIMESTAMP');
  if (!fresh.length) return fail('STALE_GPS', 'המיקום שהתקבל ישן מדי. נסו שוב.');

  const best = [...fresh].sort((a, b) => a.accuracy - b.accuracy)[0];

  // nearest office
  let office = null, distance = Infinity;
  for (const o of offices) {
    const d = distanceMeters(best.lat, best.lng, o.lat, o.lng);
    if (d < distance) { distance = d; office = o; }
  }
  distance = Math.round(distance);
  const loc = { lat: best.lat, lng: best.lng, accuracy: best.accuracy, distance, office };

  if (nativeMock) { flags.push('NATIVE_MOCK'); return fail('MOCK_LOCATION', 'זוהה מיקום מדומה במכשיר. יש לכבות אפליקציות לשינוי מיקום.', loc); }

  // ---- anti-spoofing heuristics ----
  if (best.accuracy <= 1) flags.push('ZERO_ACCURACY');
  if (decimals(best.lat) < 5 || decimals(best.lng) < 5) flags.push('LOW_PRECISION');
  if (fresh.length >= 3) {
    const distinctTs = new Set(fresh.map((s) => s.timestamp)).size;
    const distinctPos = new Set(fresh.map((s) => `${s.lat},${s.lng},${s.accuracy}`)).size;
    if (distinctTs >= 3 && distinctPos === 1 && best.accuracy < 10) flags.push('FROZEN_SAMPLES');
  }
  if (history.some((h) => h.lat === best.lat && h.lng === best.lng)) flags.push('REPEATED_COORDS');
  if (prev?.lat != null) {
    const km = distanceMeters(prev.lat, prev.lng, best.lat, best.lng) / 1000;
    const hours = Math.max((serverNow - new Date(prev.at).getTime()) / 3600000, 1 / 3600);
    if (km > 5 && km / hours > 250) flags.push('IMPOSSIBLE_TRAVEL');
  }
  if (Math.abs(clientNow - serverNow) > 5 * 60_000) flags.push('CLOCK_SKEW');

  const trusted = office.trusted_ips || [];
  if (trusted.length) {
    if (ipMatches(ip, trusted)) flags.push('TRUSTED_NETWORK');
    else {
      flags.push('UNTRUSTED_NETWORK');
      if (office.require_trusted_ip) return fail('UNTRUSTED_NETWORK', 'יש להתחבר לרשת ה-WiFi של המשרד כדי לדווח.', loc);
    }
  }

  const score = flags.reduce((s, f) => s + (WEIGHTS[f] || 0), 0);

  // ---- hard rules ----
  if (best.accuracy > office.max_accuracy_m) {
    return fail('LOW_ACCURACY', `אות ה-GPS חלש מדי (דיוק ${Math.round(best.accuracy)} מ'). צאו לאזור פתוח או הפעילו "מיקום מדויק" ונסו שוב.`, loc);
  }
  if (distance > office.radius_m) {
    return fail('OUT_OF_RANGE', `נראה שאינך במשרד (${formatDistance(distance)} מהמשרד, מותר עד ${office.radius_m} מ').`, loc);
  }
  if (score >= BLOCK_SCORE) {
    return fail('SPOOF_SUSPECTED', 'לא ניתן לאמת את המיקום — זוהו סימנים למיקום מדומה. פנו למנהל.', loc);
  }
  return { ok: true, code: 'VERIFIED', flags, score, suspicious: score >= SUSPICIOUS_SCORE, ...loc };
}

export function formatDistance(m) {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} ק"מ` : `${m} מ'`;
}
