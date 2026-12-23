'use strict';
// Regression tests for the 23 Dec 2026 round-3 audit, JS widget
// batch: polar offline identity (critical 2), backward offset
// unwrap in dayMinutes (9), Fajr-only partial day at polar-night
// transition (10), adhan queue/retry expiry (11), invalid
// timezone (13 JS part), countdown ceil, notification dedupe
// stamped after invoke success, update-badge verify.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../src/logic.js');
const C = require('../src/calc.js');

const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
const TROMSO = { lat: 69.65, lng: 18.96 };
const BENHA_ID = L.locationIdentity(30.4668, 31.1848, 'Africa/Cairo', 'بنها، مصر', 5);
const TROMSO_ID = L.locationIdentity(TROMSO.lat, TROMSO.lng, 'Europe/Oslo', 'Tromsø', 5);

function localDaysLikeApp(lat, lng, tzOffsetMinutes, methodId, dates) {
  const days = {};
  for (const date of dates) {
    const usable = L.usableLocalDay(C.calcDay(
      { lat, lng, date, tzOffsetMinutes, methodId }));
    if (usable) days[date] = usable;
  }
  return Object.keys(days).length ? days : null;
}

test('critical 2) polar offline: no other place\'s times as current (Tromsø 21 June)', () => {
  // Local calculation at Tromsø on 21 June is partial (polar
  // day: Fajr/sunrise/Maghrib/Isha do not occur, but Dhuhr/Asr
  // are known — round 13 uses them instead of discarding).
  const local = localDaysLikeApp(TROMSO.lat, TROMSO.lng, 120, 3,
    ['2026-06-20', '2026-06-21', '2026-06-22', '2026-06-23']);
  assert.deepEqual(local['2026-06-21'],
    { dhuhr: '12:46', asr: '17:58' });
  // The embedded Benha fallback must NOT stand in for Tromsø:
  // selection is the local partial day, never the fallback.
  const fallback = L.fallbackDays(new Date(2026, 5, 21, 12, 0, 0));
  const selected = L.selectEffectiveDays(local, fallback, BENHA_ID, TROMSO_ID);
  assert.equal(selected, local);
  const noon = L.computeState(selected, new Date(2026, 5, 21, 12, 0, 0));
  assert.equal(noon.nextKey, 'dhuhr');
  assert.deepEqual(noon.today, { dhuhr: '12:46', asr: '17:58' });
  assert.equal(L.prayerDue(selected, new Date(2026, 5, 21, 18, 23, 10)), null);
  // A previous location's cache is likewise refused; a same-place
  // cache (same coordinates + method) is still honoured.
  const cache = { '2026-06-21': { fajr: '01:00', sunrise: '02:00',
    dhuhr: '12:46', asr: '17:58', maghrib: '23:00', isha: '23:50' } };
  assert.equal(L.selectEffectiveDays(null, cache, BENHA_ID, TROMSO_ID), null);
  assert.equal(L.selectEffectiveDays(null, cache, TROMSO_ID, TROMSO_ID), cache);
  // Same place, different method: refused (wrong-method times).
  const otherMethod = L.locationIdentity(TROMSO.lat, TROMSO.lng,
    'Europe/Oslo', 'Tromsø', 3);
  assert.equal(L.selectEffectiveDays(null, cache, otherMethod, TROMSO_ID), null);
  // Local days, when usable, always win.
  assert.equal(L.selectEffectiveDays(cache, fallback, BENHA_ID, TROMSO_ID), cache);
  // City cache without coordinates: label + zone identity.
  const cityA = L.locationIdentity(null, null, 'Europe/Oslo', 'Tromsø, Norway', 3);
  const cityB = L.locationIdentity(null, null, 'Europe/Oslo', 'Tromsø, Norway', 3);
  const cityC = L.locationIdentity(null, null, 'Africa/Cairo', 'بنها، مصر', 3);
  assert.equal(L.sameLocationIdentity(cityA, cityB), true);
  assert.equal(L.sameLocationIdentity(cityA, cityC), false);
  assert.equal(L.sameLocationIdentity(null, cityA), false);
  // Wiring: empty offline/local payload clears held days, the
  // fallback is identity-stamped, effectiveDays selects by identity.
  const app = src('app.js');
  const apply = app.slice(app.indexOf('function applyLoadResult'),
    app.indexOf('function refreshState'));
  assert.ok(apply.includes("result.source === 'offline'"));
  assert.ok(apply.includes("result.source === 'local'"));
  assert.ok(apply.includes('state.days = null'));
  assert.ok(apply.includes('state.daysIdentity = null'));
  assert.ok(apply.includes('state.daysIdentity = L.locationIdentity('));
  assert.ok(app.includes('function setFallbackDays()'));
  assert.ok(app.includes('state.daysIdentity = currentIdentity()'));
  const eff = app.slice(app.indexOf('function effectiveDays'),
    app.indexOf('function lang()'));
  assert.ok(eff.includes('L.selectEffectiveDays(localDays(), cacheDays,'));
  assert.ok(eff.includes('cacheIdentity.hijri_adjust'));
  assert.ok(!eff.includes('localDays() || state.days'));
  // Explicit null coordinates clear stale ones (city cache).
  assert.ok(apply.includes('if (result.latitude !== undefined)'));
});

test('9) offsets crossing neighbour/midnight backwards keep the day', () => {
  // Luleå 21 June, DST forced off (-60) + negative sunrise offset:
  // sunrise wraps to the previous evening, before Fajr at -30.
  const lulea = C.calcDay({ lat: 65.5848, lng: 22.1567,
    date: '2026-06-21', tzOffsetMinutes: 120, methodId: 3 });
  const dstOff = L.shiftDaysWithinDay({ '2026-06-21': lulea }, -60)['2026-06-21'];
  for (const off of [-1, -30]) {
    const day = L.applyOffsetsWithinDay({ x: dstOff }, { sunrise: off }).x;
    const mins = L.dayMinutes(day);
    assert.ok(mins, `sunrise offset ${off}: ${JSON.stringify(day)}`);
    assert.equal(mins.fajr, -16);            // 23:44 previous evening
    assert.equal(mins.sunrise, off === -1 ? -1 : -30);
    assert.equal(mins.isha, 1402);
  }
  // Fajr still fires the previous evening with its day identity.
  const days = {
    '2026-06-20': L.applyOffsetsWithinDay({ x: dstOff }, { sunrise: -30 }).x,
    '2026-06-21': L.applyOffsetsWithinDay({ x: dstOff }, { sunrise: -30 }).x
  };
  const due = L.prayerDue(days, new Date(2026, 5, 20, 23, 44, 30));
  assert.equal(due.dedupeKey, '2026-06-21:fajr');
  // Winter lat 59: Dhuhr +30 / Asr -30 swap order by minutes; the
  // day stays valid and countdown/adhan follow true instants.
  const lat59 = C.calcDay({ lat: 59, lng: 18.07, date: '2026-12-21',
    tzOffsetMinutes: 60, methodId: 3 });
  const swapped = L.applyOffsetsWithinDay({ '2026-12-21': lat59 },
    { dhuhr: 30, asr: -30 });
  const mins59 = L.dayMinutes(swapped['2026-12-21']);
  assert.ok(mins59, JSON.stringify(swapped));
  assert.ok(mins59.asr < mins59.dhuhr, 'asr before dhuhr, both kept');
  const st = L.computeState(swapped, new Date(2026, 11, 21, 12, 0, 0));
  assert.equal(st.nextKey, 'asr'); // 12:14, ahead of Dhuhr 12:16
  assert.equal(L.prayerDue(swapped, new Date(2026, 11, 21, 12, 14, 30)).prayer, 'asr');
  assert.equal(L.prayerDue(swapped, new Date(2026, 11, 21, 12, 16, 30)).prayer, 'dhuhr');
  // Extreme paired offsets on near-equal neighbours (Tromsø
  // 22 Nov Dhuhr/Asr raw gap 2 -> reversed by 58) stay valid.
  const tromso = C.calcDay({ ...TROMSO, date: '2026-11-22',
    tzOffsetMinutes: 60, methodId: 3 });
  const extreme = L.applyOffsetsWithinDay({ x: tromso },
    { dhuhr: 30, asr: -30 }).x;
  assert.ok(L.dayMinutes(extreme), JSON.stringify(extreme));
});

test('9) genuinely corrupt days are still rejected', () => {
  const base = { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
    asr: '14:41', maghrib: '16:59', isha: '18:23' };
  // Reversal beyond the 60-minute offset explanation.
  assert.equal(L.dayIsValid({ ...base, asr: '10:00' }), false);
  // Descending staircase: each step fits, no ordered raw day does.
  assert.equal(L.dayIsValid({ fajr: '12:00', sunrise: '11:10',
    dhuhr: '10:20', asr: '09:30', maghrib: '20:00', isha: '20:30' }), false);
  // Collapsed all-equal day; forward gap over 14h; span >= 30h;
  // missing/unparseable event.
  assert.equal(L.dayIsValid({ fajr: '12:00', sunrise: '12:00',
    dhuhr: '12:00', asr: '12:00', maghrib: '12:00', isha: '12:00' }), false);
  assert.equal(L.dayIsValid({ ...base, isha: '08:00' }), false);
  assert.equal(L.dayIsValid({ fajr: '23:00', sunrise: '10:00',
    dhuhr: '12:00', asr: '15:00', maghrib: '20:00', isha: '05:00' }), false);
  assert.equal(L.dayIsValid({ ...base, asr: null }), false);
  assert.equal(L.dayIsValid({ ...base, asr: 'bad' }), false);
  // Equal neighbours remain allowed.
  assert.equal(L.dayIsValid({ ...base, asr: base.dhuhr }), true);
});

test('9) grid: extreme alternating offsets never invalidate a calc day', () => {
  const offsets = { fajr: 30, sunrise: -30, dhuhr: 30, asr: -30,
    maghrib: 30, isha: -30 };
  for (let lat = -66; lat <= 66; lat += 6) {
    for (let mo = 1; mo <= 12; mo++) {
      const date = `2026-${String(mo).padStart(2, '0')}-21`;
      for (const methodId of [3, 4, 7, 15]) {
        const day = C.calcDay({ lat, lng: 0, date,
          tzOffsetMinutes: 0, methodId });
        if (!Object.values(day).every((v) => v !== null)) continue;
        const shifted = L.applyOffsetsWithinDay({ x: day }, offsets).x;
        assert.ok(L.dayMinutes(shifted),
          `lat ${lat} ${date} method ${methodId}: ${JSON.stringify(shifted)}`);
      }
    }
  }
});

test('10) partial tomorrow survives polar-night transition', () => {
  // Tromsø: 22 Nov complete, 23 Nov Asr null but the rest known
  // (round 13 keeps every known event, not Fajr alone).
  const days = localDaysLikeApp(TROMSO.lat, TROMSO.lng, 60, 3,
    ['2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24']);
  assert.deepEqual(days['2026-11-23'], { fajr: '05:42',
    sunrise: '10:23', dhuhr: '11:31', maghrib: '12:37',
    isha: '17:06' });
  // After Isha on the 22nd the countdown targets tomorrow's Fajr.
  const st = L.computeState(days, new Date(2026, 10, 22, 18, 0, 0));
  assert.equal(st.nextKey, 'fajr');
  assert.equal(st.nextDateKey, '2026-11-23');
  assert.equal(st.secondsLeft, (1440 + 342 - 1080) * 60);
  // Ramadan suhoor likewise.
  const rs = L.ramadanState(days, new Date(2026, 10, 22, 18, 0, 0));
  assert.equal(rs.kind, 'suhoor');
  assert.equal(rs.secondsLeft, (1440 + 342 - 1080) * 60);
  // On the partial 23rd itself: known Maghrib is the noon target.
  const midday = L.computeState(days, new Date(2026, 10, 23, 12, 0, 0));
  assert.equal(midday.nextKey, 'maghrib');
  assert.equal(midday.secondsLeft, 37 * 60);
  // That morning the known Fajr itself is the target, known rows
  // show (Asr dashes), and it ends suhoor.
  const morning = L.computeState(days, new Date(2026, 10, 23, 4, 0, 0));
  assert.equal(morning.nextKey, 'fajr');
  assert.equal(morning.nextDateKey, '2026-11-23');
  assert.deepEqual(morning.today, days['2026-11-23']);
  const suhoor = L.ramadanState(days, new Date(2026, 10, 23, 4, 0, 0));
  assert.equal(suhoor.kind, 'suhoor');
  assert.equal(suhoor.secondsLeft, (342 - 240) * 60);
  // usableLocalDay contract + app wiring.
  assert.deepEqual(L.usableLocalDay({ fajr: null, sunrise: null,
    dhuhr: '12:46', asr: '17:58', maghrib: null, isha: null }),
  { dhuhr: '12:46', asr: '17:58' });
  assert.deepEqual(L.usableLocalDay({ fajr: '05:42', asr: null }),
    { fajr: '05:42' });
  const app = src('app.js');
  assert.ok(app.includes('var usable = L.usableLocalDay(day);'));
});

test('11) adhan queue/retry items expire after the retry window', () => {
  const t0 = 1000000000000;
  assert.equal(L.adhanItemExpired(t0, t0), false);
  assert.equal(L.adhanItemExpired(t0, t0 + 300 * 1000), false);
  assert.equal(L.adhanItemExpired(t0, t0 + 300 * 1000 + 1), true);
  assert.equal(L.adhanItemExpired(t0, t0 + 3 * 3600 * 1000), true); // slept hours
  assert.equal(L.adhanItemExpired(NaN, t0), true);
  assert.equal(L.adhanItemExpired(undefined, t0), true);
  // Checked at execution/drain, not only at scheduling.
  const app = src('app.js');
  const drain = app.slice(app.indexOf('function drainAdhanQueue'),
    app.indexOf('function ensureAdhanAudio'));
  assert.ok(drain.includes('L.adhanItemExpired(next.startedAt, Date.now())'));
  const retry = app.slice(app.indexOf('function checkAdhanRetry'),
    app.indexOf('function checkPrayerDue'));
  assert.ok(retry.includes('L.adhanItemExpired(adhanPending.startedAt, Date.now())'));
  assert.ok(retry.indexOf('adhanItemExpired')
    < retry.indexOf('attemptAdhan(adhanPending)'));
});

test('13) invalid timezone: device offset, never silent UTC+2', () => {
  const date = new Date(Date.UTC(2026, 0, 15, 12, 0, 0));
  assert.equal(L.tzOffsetOrDevice(date, 'Foo/Bar'), -date.getTimezoneOffset());
  assert.equal(L.tzOffsetOrDevice(date, ''), -date.getTimezoneOffset());
  assert.equal(L.tzOffsetOrDevice(date, null), -date.getTimezoneOffset());
  assert.equal(L.tzOffsetOrDevice(date, 'Africa/Cairo'), 120); // winter
  const app = src('app.js');
  assert.ok(app.includes('L.tzOffsetOrDevice(new Date(noonMs), state.timezone)'));
  assert.ok(!app.includes('tzMin === null ? 120'));
  // Empty zone from Rust -> device Intl zone, not the old place's.
  assert.ok(app.includes("result.timezone === ''"));
  assert.ok(app.includes('Intl.DateTimeFormat().resolvedOptions().timeZone'));
});

test('simple) countdown ceil: target survives the last fraction, no early adhan', () => {
  const days = {
    '2026-12-22': { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
      asr: '14:41', maghrib: '16:59', isha: '18:23' },
    '2026-12-23': { fajr: '05:16', sunrise: '06:49', dhuhr: '11:55',
      asr: '14:42', maghrib: '17:00', isha: '18:24' }
  };
  // Isha 18:23 Cairo = 16:23Z. 0.4s before: still the target,
  // 1s left, and NOT due yet.
  const before = new Date(Date.UTC(2026, 11, 22, 16, 22, 59, 600));
  const optsB = { timeZone: 'Africa/Cairo', instant: before };
  const st = L.computeState(days, L.zonedNow(before, 'Africa/Cairo'), optsB);
  assert.equal(st.nextKey, 'isha');
  assert.equal(st.secondsLeft, 1);
  assert.equal(L.prayerDue(days, L.zonedNow(before, 'Africa/Cairo'), optsB), null);
  // 0.4s after: due, inside the prayer minute.
  const after = new Date(Date.UTC(2026, 11, 22, 16, 23, 0, 400));
  const due = L.prayerDue(days, L.zonedNow(after, 'Africa/Cairo'),
    { timeZone: 'Africa/Cairo', instant: after });
  assert.equal(due.prayer, 'isha');
  // Reminder boundary: Asr 14:41 Cairo, 15 min before = 12:26Z.
  const remBefore = new Date(Date.UTC(2026, 11, 22, 12, 25, 59, 600));
  assert.equal(L.reminderDue(days, L.zonedNow(remBefore, 'Africa/Cairo'),
    { timeZone: 'Africa/Cairo', instant: remBefore }), null);
  const remIn = new Date(Date.UTC(2026, 11, 22, 12, 26, 0, 400));
  assert.equal(L.reminderDue(days, L.zonedNow(remIn, 'Africa/Cairo'),
    { timeZone: 'Africa/Cairo', instant: remIn }).prayer, 'asr');
});

test('simple) dedupe stamped after invoke success, in-flight guarded (static)', () => {
  const app = src('app.js');
  const reminder = app.slice(app.indexOf('function checkReminder'),
    app.indexOf('// ---- Adhan playback'));
  assert.ok(reminder.indexOf("invoke('send_reminder'")
    < reminder.indexOf('reminderSent[due.dedupeKey] = true'));
  assert.ok(reminder.includes('reminderInFlight[due.dedupeKey] = true'));
  assert.ok(reminder.includes('delete reminderInFlight[due.dedupeKey]'));
  const due = app.slice(app.indexOf('function checkPrayerDue'),
    app.indexOf('// Settings live'));
  assert.ok(due.indexOf("invoke('send_prayer_notification'")
    < due.indexOf('adhanNotified[due.dedupeKey] = true'));
  assert.ok(due.includes('adhanNotifyInFlight[due.dedupeKey] = true'));
  assert.ok(due.includes('delete adhanNotifyInFlight[due.dedupeKey]'));
});

test('simple) update badge verified on interaction, cleared when up to date (static)', () => {
  const app = src('app.js');
  assert.ok(app.includes('function verifyUpdateBadge()'));
  assert.ok(app.includes('checkForUpdate(true)'));
  const menu = app.slice(app.indexOf('function openContextMenu'),
    app.indexOf('function checkReminder') > 0
      ? app.indexOf('// Ask Rust to sync') : app.length);
  assert.ok(menu.includes('verifyUpdateBadge()'));
  assert.ok(app.includes("tauri.event.listen('settings-changed'"));
  const check = app.slice(app.indexOf('function checkForUpdate'),
    app.indexOf('function verifyUpdateBadge'));
  assert.ok(check.includes('clearUpdateAvailable()')); // up-to-date clears
  assert.ok(check.includes('if (!force && !state.shell.update_auto_check)'));
});
