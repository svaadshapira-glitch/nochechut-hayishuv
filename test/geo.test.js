import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distanceMeters, evaluateLocation, ipMatches } from '../server/geo.js';

const office = { id: 1, name: 'משרד', lat: 31.778917, lng: 35.235412, radius_m: 100, max_accuracy_m: 100, trusted_ips: [], require_trusted_ip: false };
const now = Date.now();
const s = (lat, lng, accuracy = 12, dt = 0) => ({ lat, lng, accuracy, timestamp: now - dt });

test('haversine distance', () => {
  const d = distanceMeters(31.778917, 35.235412, 31.779817, 35.235412);
  assert.ok(Math.abs(d - 100) < 1, `got ${d}`);
});

test('inside radius → verified', () => {
  const r = evaluateLocation({ samples: [s(31.7789612, 35.2354481)], clientNow: now, offices: [office], serverNow: now });
  assert.equal(r.ok, true);
  assert.equal(r.code, 'VERIFIED');
});

test('outside radius → rejected', () => {
  const r = evaluateLocation({ samples: [s(31.7809612, 35.2354481)], clientNow: now, offices: [office], serverNow: now });
  assert.equal(r.code, 'OUT_OF_RANGE');
});

test('poor accuracy → rejected', () => {
  const r = evaluateLocation({ samples: [s(31.7789612, 35.2354481, 450)], clientNow: now, offices: [office], serverNow: now });
  assert.equal(r.code, 'LOW_ACCURACY');
});

test('stale cached reading → rejected', () => {
  const r = evaluateLocation({ samples: [s(31.7789612, 35.2354481, 10, 5 * 60_000)], clientNow: now, offices: [office], serverNow: now });
  assert.equal(r.code, 'STALE_GPS');
});

test('mock-like readings (zero accuracy + rounded coords) → blocked', () => {
  const r = evaluateLocation({ samples: [s(31.7789, 35.2354, 0)], clientNow: now, offices: [office], serverNow: now });
  assert.equal(r.code, 'SPOOF_SUSPECTED');
});

test('native mock flag → blocked', () => {
  const r = evaluateLocation({ samples: [s(31.7789612, 35.2354481)], clientNow: now, nativeMock: true, offices: [office], serverNow: now });
  assert.equal(r.code, 'MOCK_LOCATION');
});

test('impossible travel → flagged suspicious', () => {
  const r = evaluateLocation({
    samples: [s(31.7789612, 35.2354481)], clientNow: now, offices: [office], serverNow: now,
    prev: { lat: 32.0853, lng: 34.7818, at: new Date(now - 5 * 60_000) },
  });
  assert.ok(r.flags.includes('IMPOSSIBLE_TRAVEL'));
  assert.equal(r.suspicious, true);
});

test('required office network', () => {
  const o = { ...office, trusted_ips: ['203.0.113.0/24'], require_trusted_ip: true };
  assert.equal(evaluateLocation({ samples: [s(31.7789612, 35.2354481)], clientNow: now, offices: [o], ip: '198.51.100.7', serverNow: now }).code, 'UNTRUSTED_NETWORK');
  assert.equal(evaluateLocation({ samples: [s(31.7789612, 35.2354481)], clientNow: now, offices: [o], ip: '::ffff:203.0.113.9', serverNow: now }).ok, true);
  assert.equal(ipMatches('10.0.0.5', ['10.0.0.5']), true);
});
