// איסוף מיקום — רק בזמן פעולת דיווח. אין מעקב רציף: ה-watch נסגר מיד בסיום.
export class LocationError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);

export const GPS_MESSAGES = {
  UNSUPPORTED: 'המכשיר או הדפדפן אינם תומכים באיתור מיקום.',
  INSECURE: 'איתור מיקום דורש חיבור מאובטח (https).',
  PERMISSION_DENIED: isIOS
    ? 'הגישה למיקום חסומה. היכנסו ל"הגדרות" ← "פרטיות ואבטחה" ← "שירותי מיקום", ואפשרו מיקום לדפדפן (Safari/Chrome) "בזמן השימוש".'
    : 'הגישה למיקום חסומה. לחצו על סמל המנעול בשורת הכתובת ← "הרשאות" ← "מיקום" ← "אפשר", ואז נסו שוב.',
  POSITION_UNAVAILABLE: 'לא ניתן לקבל מיקום כרגע. ודאו שה-GPS (מיקום) מופעל בטלפון ונסו שוב.',
  TIMEOUT: 'איתור המיקום לוקח יותר מדי זמן. צאו לאזור פתוח יותר או התקרבו לחלון ונסו שוב.',
};

export async function permissionState() {
  try {
    const p = await navigator.permissions?.query({ name: 'geolocation' });
    return p?.state || 'prompt';
  } catch { return 'prompt'; }
}

/**
 * Collect a few fresh GPS readings (≈3–10 s) for the server to evaluate.
 * @returns {Promise<Array<{lat,lng,accuracy,timestamp}>>}
 */
export async function collectLocation({ maxWaitMs = 10000, goodAccuracy = 20, maxSamples = 5 } = {}) {
  if (!window.isSecureContext) throw new LocationError('INSECURE', GPS_MESSAGES.INSECURE);
  if (!('geolocation' in navigator)) throw new LocationError('UNSUPPORTED', GPS_MESSAGES.UNSUPPORTED);
  if ((await permissionState()) === 'denied') throw new LocationError('PERMISSION_DENIED', GPS_MESSAGES.PERMISSION_DENIED);

  return new Promise((resolve, reject) => {
    const samples = [];
    const started = Date.now();
    let watchId = null;
    let timer = null;
    let quick = false;
    const finish = (err) => {
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      clearTimeout(timer);
      if (samples.length) resolve(samples);
      else reject(err || new LocationError('TIMEOUT', GPS_MESSAGES.TIMEOUT));
    };
    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const c = pos.coords;
        samples.push({ lat: c.latitude, lng: c.longitude, accuracy: c.accuracy, timestamp: pos.timestamp || Date.now() });
        const best = Math.min(...samples.map((s) => s.accuracy));
        const elapsed = Date.now() - started;
        if (samples.length >= maxSamples || (best <= goodAccuracy && samples.length >= 2 && elapsed > 2500)) return finish();
        if (best <= goodAccuracy && !quick) { quick = true; clearTimeout(timer); timer = setTimeout(() => finish(), 3000); }
      },
      (err) => {
        const code = err.code === 1 ? 'PERMISSION_DENIED' : err.code === 2 ? 'POSITION_UNAVAILABLE' : 'TIMEOUT';
        if (code === 'PERMISSION_DENIED' || !samples.length) finish(new LocationError(code, GPS_MESSAGES[code]));
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: maxWaitMs },
    );
    timer = setTimeout(() => finish(), maxWaitMs);
  });
}

/** Native wrapper (Capacitor) can expose a mock-location flag; plain web cannot read it. */
export function nativeMockFlag() {
  try { return window.NochechutNative?.isMockLocation?.() === true; } catch { return false; }
}
