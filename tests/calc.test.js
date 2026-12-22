'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/calc.js');
const I18N = require('../src/i18n.js');
const fixtures = require('./fixtures-aladhan.json');

const KEYS = ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha'];
const mins = (s) => {
  if (s === null) return null;
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  assert.ok(m, 'HH:MM format: ' + s);
  return Number(m[1]) * 60 + Number(m[2]);
};
// Signed smallest difference a-b in minutes, wrap-aware (isha past midnight).
const diff = (a, b) => {
  let d = mins(a) - mins(b);
  if (d > 720) d -= 1440;
  if (d < -720) d += 1440;
  return d;
};
const BENHA = { lat: 30.4668, lng: 31.1848, tzOffsetMinutes: 120, methodId: 5 };
const LONDON = { lat: 51.5074, lng: -0.1278, methodId: 3 };

test('method table covers exactly the Aladhan ids used in i18n METHODS', () => {
  assert.deepEqual([...C.METHOD_IDS].sort((a, b) => a - b),
    [...I18N.METHOD_IDS].sort((a, b) => a - b));
});

test('method parameters match Aladhan /v1/methods', () => {
  const M = C.METHODS;
  assert.deepEqual([M[3].fajr, M[3].isha], [18, 17]);       // MWL
  assert.deepEqual([M[5].fajr, M[5].isha], [19.5, 17.5]);   // Egypt
  assert.deepEqual([M[2].fajr, M[2].isha], [15, 15]);       // ISNA
  assert.deepEqual([M[13].fajr, M[13].isha], [18, 17]);     // Diyanet
  assert.deepEqual([M[20].fajr, M[20].isha], [20, 18]);     // KEMENAG
  assert.equal(M[4].fajr, 18.5); assert.equal(M[4].ishaMinutes, 90);  // Umm Al-Qura
  assert.equal(M[8].ishaMinutes, 90); assert.equal(M[10].ishaMinutes, 90);
  assert.equal(M[7].maghribAngle, 4.5); assert.equal(M[0].maghribAngle, 4);
  assert.equal(M[22].maghribMinutes, 3); assert.equal(M[22].ishaMinutes, 77);
  assert.equal(M[23].maghribMinutes, 5); assert.equal(M[23].isha, 18);
  assert.equal(M[15].moonsighting, true);
});

test('fixtures: every entry within 2 minutes, per prayer', () => {
  assert.ok(fixtures.entries.length >= 1);
  for (const e of fixtures.entries) {
    const got = C.calcDay({
      lat: e.lat, lng: e.lng, date: e.date,
      tzOffsetMinutes: e.tzOffsetMinutes, methodId: e.methodId,
      asrSchool: e.asrSchool || 0
    });
    for (const k of KEYS) {
      assert.ok(Math.abs(diff(got[k], e.times[k])) <= 2,
        `${e.city} ${e.date} ${k}: got ${got[k]}, fixture ${e.times[k]}`);
    }
  }
});

test('Benha 22 Dec 2026 (method 5) reproduces the embedded day exactly', () => {
  assert.deepEqual(
    C.calcDay({ ...BENHA, date: new Date(2026, 11, 22) }),
    { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54', asr: '14:41', maghrib: '16:59', isha: '18:23' });
});

test('all methods give a complete ordered day at temperate latitudes', () => {
  const places = [
    { ...BENHA, date: new Date(2026, 5, 15), tzOffsetMinutes: 180 },
    { lat: 21.4225, lng: 39.8262, date: new Date(2026, 0, 15), tzOffsetMinutes: 180 },
    { ...LONDON, date: new Date(2026, 0, 15), tzOffsetMinutes: 0 },
    { lat: -6.2088, lng: 106.8456, date: new Date(2026, 3, 15), tzOffsetMinutes: 420 },
    { lat: -33.8688, lng: 151.2093, date: new Date(2026, 11, 15), tzOffsetMinutes: 660 }
  ];
  for (const place of places) {
    for (const id of C.METHOD_IDS) {
      const day = C.calcDay({ ...place, methodId: id });
      const seq = KEYS.map((k) => mins(day[k]));
      assert.ok(seq.every((v) => v !== null), `method ${id} complete: ${JSON.stringify(day)}`);
      for (let i = 1; i < seq.length; i++) {
        assert.ok(seq[i] > seq[i - 1], `method ${id} ordered: ${JSON.stringify(day)}`);
      }
    }
  }
});

test('interval Isha and minute/angle Maghrib rules', () => {
  const base = { ...BENHA, date: new Date(2026, 11, 22) };
  const makkah = C.calcDay({ ...base, methodId: 4 });
  assert.equal(diff(makkah.isha, makkah.maghrib), 90);
  const portugal = C.calcDay({ ...base, methodId: 22 });
  const mwl = C.calcDay({ ...base, methodId: 3 });
  assert.equal(diff(portugal.maghrib, mwl.maghrib), 3);   // sunset + 3
  assert.equal(diff(portugal.isha, portugal.maghrib), 77);
  const jordan = C.calcDay({ ...base, methodId: 23 });
  assert.equal(diff(jordan.maghrib, mwl.maghrib), 5);     // sunset + 5
  const tehran = C.calcDay({ ...base, methodId: 7 });
  assert.ok(diff(tehran.maghrib, mwl.maghrib) >= 15);     // 4.5° depression
  const jafari = C.calcDay({ ...base, methodId: 0 });
  assert.ok(diff(jafari.maghrib, mwl.maghrib) >= 12);     // 4° depression
  assert.ok(diff(tehran.maghrib, jafari.maghrib) >= 1);
});

test('Diyanet/Dubai/Morocco/Moonsighting authority minute margins', () => {
  const base = { ...BENHA, date: new Date(2026, 11, 22) };
  const mwl = C.calcDay({ ...base, methodId: 3 }); // same 18/17 angles as Diyanet
  const diyanet = C.calcDay({ ...base, methodId: 13 });
  assert.equal(diff(diyanet.sunrise, mwl.sunrise), -7);
  assert.equal(diff(diyanet.dhuhr, mwl.dhuhr), 5);
  assert.equal(diff(diyanet.asr, mwl.asr), 4);
  assert.equal(diff(diyanet.maghrib, mwl.maghrib), 7);
  assert.equal(diff(diyanet.fajr, mwl.fajr), 0);
  assert.equal(diff(diyanet.isha, mwl.isha), 0);
  const morocco = C.calcDay({ ...base, methodId: 21 });
  assert.equal(diff(morocco.dhuhr, mwl.dhuhr), 5);
  assert.equal(diff(morocco.maghrib, mwl.maghrib), 5);
  const moon = C.calcDay({ ...base, methodId: 15 });
  assert.equal(diff(moon.dhuhr, mwl.dhuhr), 5);
  assert.equal(diff(moon.maghrib, mwl.maghrib), 3);
});

test('Hanafi Asr is later, everything else unchanged', () => {
  const base = { ...BENHA, date: new Date(2026, 11, 22) };
  const std = C.calcDay({ ...base, asrSchool: 0 });
  const hanafi = C.calcDay({ ...base, asrSchool: 1 });
  assert.ok(diff(hanafi.asr, std.asr) >= 30);
  for (const k of KEYS.filter((x) => x !== 'asr')) assert.equal(hanafi[k], std[k]);
});

test('high-latitude rules bound London midsummer Fajr/Isha', () => {
  const base = { ...LONDON, date: new Date(2026, 6, 15), tzOffsetMinutes: 60 };
  const angle = C.calcDay({ ...base, highLatRule: 'angle' });
  const seventh = C.calcDay({ ...base, highLatRule: 'seventh' });
  const middle = C.calcDay({ ...base, highLatRule: 'middle' });
  for (const day of [angle, seventh, middle]) {
    for (const k of KEYS) assert.notEqual(day[k], null, k);
    assert.equal(day.sunrise, angle.sunrise);
    assert.equal(day.maghrib, angle.maghrib);
  }
  // Fajr: middle-of-night earliest, then angle-based, then one-seventh.
  assert.ok(diff(middle.fajr, angle.fajr) < 0);
  assert.ok(diff(angle.fajr, seventh.fajr) < 0);
  // Isha mirrors it (middle wraps past midnight).
  assert.ok(diff(seventh.isha, angle.isha) < 0);
  assert.ok(diff(angle.isha, middle.isha) < 0);
  // Default rule is angle-based.
  assert.deepEqual(C.calcDay(base), angle);
});

test('Moonsighting seasonal limits give sane London summer/winter days', () => {
  const summer = C.calcDay({ ...LONDON, date: new Date(2026, 6, 15), tzOffsetMinutes: 60, methodId: 15 });
  const winter = C.calcDay({ ...LONDON, date: new Date(2026, 0, 15), tzOffsetMinutes: 0, methodId: 15 });
  for (const day of [summer, winter]) {
    const seq = KEYS.map((k) => mins(day[k]));
    assert.ok(seq.every((v) => v !== null));
    for (let i = 1; i < seq.length; i++) assert.ok(seq[i] > seq[i - 1], JSON.stringify(day));
  }
  // Seasonal Fajr is later than the (non-existent/capped) 18° MWL Fajr.
  const mwlSummer = C.calcDay({ ...LONDON, date: new Date(2026, 6, 15), tzOffsetMinutes: 60, methodId: 3 });
  assert.ok(diff(summer.fajr, mwlSummer.fajr) > 0);
  assert.ok(diff(summer.isha, mwlSummer.isha) < 0);
});

test('polar day/night: no invented sunrise/sunset, Dhuhr always present', () => {
  const tromso = { lat: 69.65, lng: 18.96, methodId: 3 };
  const june = C.calcDay({ ...tromso, date: new Date(2026, 5, 21), tzOffsetMinutes: 120 });
  assert.equal(june.sunrise, null);
  assert.equal(june.maghrib, null);
  assert.equal(june.fajr, null);
  assert.equal(june.isha, null);
  assert.notEqual(june.dhuhr, null);
  const dec = C.calcDay({ ...tromso, date: new Date(2026, 11, 21), tzOffsetMinutes: 60 });
  assert.equal(dec.sunrise, null);
  assert.equal(dec.maghrib, null);
  assert.equal(dec.asr, null);
  assert.notEqual(dec.dhuhr, null);
  assert.notEqual(dec.fajr, null); // twilight crossing still occurs
  assert.notEqual(dec.isha, null);
});

test('invalid input yields all-null day, never throws', () => {
  const allNull = { fajr: null, sunrise: null, dhuhr: null, asr: null, maghrib: null, isha: null };
  assert.deepEqual(C.calcDay(null), allNull);
  assert.deepEqual(C.calcDay({ lat: 91, lng: 0, date: new Date(2026, 0, 1), tzOffsetMinutes: 0, methodId: 3 }), allNull);
  assert.deepEqual(C.calcDay({ ...BENHA, date: new Date(2026, 0, 1), methodId: 99 }), allNull);
  assert.deepEqual(C.calcDay({ ...BENHA, date: '2026-02-31' }), allNull);
  assert.deepEqual(C.calcDay({ ...BENHA, date: 'not-a-date' }), allNull);
});

test('calcRange: keyed days, month rollover, per-day tz function (DST)', () => {
  const range = C.calcRange({ ...BENHA, date: new Date(2026, 11, 30) }, 4);
  assert.deepEqual(Object.keys(range),
    ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  assert.deepEqual(range['2026-12-30'],
    C.calcDay({ ...BENHA, date: new Date(2026, 11, 30) }));
  // days may also ride inside opts.
  assert.equal(Object.keys(C.calcRange({ ...BENHA, date: '2026-12-22', days: 7 })).length, 7);
  // London DST starts 29 Mar 2026: tz function flips 0 -> 60 that day,
  // so Dhuhr jumps by about an hour while the sun barely moves.
  const dst = C.calcRange({
    ...LONDON, date: new Date(2026, 2, 28),
    tzOffsetMinutes: (d) => (d >= new Date(2026, 2, 29) ? 60 : 0)
  }, 3);
  assert.ok(Math.abs(diff(dst['2026-03-29'].dhuhr, dst['2026-03-28'].dhuhr) - 60) <= 2);
  assert.ok(Math.abs(diff(dst['2026-03-30'].dhuhr, dst['2026-03-29'].dhuhr)) <= 2);
});

test('string date equals Date date; defaults are MWL/standard/angle', () => {
  assert.deepEqual(
    C.calcDay({ ...BENHA, date: '2026-12-22' }),
    C.calcDay({ ...BENHA, date: new Date(2026, 11, 22, 23, 59) }));
  const base = { lat: BENHA.lat, lng: BENHA.lng, date: new Date(2026, 11, 22), tzOffsetMinutes: 120 };
  assert.deepEqual(C.calcDay(base),
    C.calcDay({ ...base, methodId: 3, asrSchool: 0, highLatRule: 'angle' }));
});
