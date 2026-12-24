'use strict';
// Regression tests for the 23 Dec 2026 round-2 audit, JS batch:
// high-latitude angle Maghrib (Tehran/Jafari) + interval-Isha span
// >= 1440, import scale, Ramadan countdown, adhan races, update
// badge/notification dedupe, after-midnight colouring, DST
// repeated hour, tracking denominator.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../src/logic.js');
const C = require('../src/calc.js');

const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
const PLACES = {
  Anchorage: { lat: 61.2181, lng: -149.9003, tzOffsetMinutes: -480 },
  Reykjavik: { lat: 64.1466, lng: -21.9426, tzOffsetMinutes: 0 },
  Fairbanks: { lat: 64.8378, lng: -147.7164, tzOffsetMinutes: -480 }
};

test('1) angle Maghrib capped + ordered; interval Isha span >=1440 valid (21 June)', () => {
  for (const [name, place] of Object.entries(PLACES)) {
    for (const methodId of [0, 7, 4, 8, 10]) {
      for (const highLatRule of ['angle', 'seventh', 'middle']) {
        const day = C.calcDay({ ...place, date: '2026-06-21', methodId, highLatRule });
        const mins = L.dayMinutes(day);
        assert.ok(mins, `${name} method ${methodId} ${highLatRule}: ${JSON.stringify(day)}`);
        assert.ok(mins.maghrib < mins.isha,
          `${name} method ${methodId} ${highLatRule} maghrib<isha: ${JSON.stringify(day)}`);
        const seq = ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha']
          .map((k) => mins[k]);
        for (let i = 1; i < seq.length; i++) {
          assert.ok(seq[i] > seq[i - 1], `${name} ${methodId} ${highLatRule} ordered`);
        }
      }
    }
  }
  // The audit's exact cases.
  const anchTehran = C.calcDay({ ...PLACES.Anchorage, date: '2026-06-21', methodId: 7 });
  assert.equal(anchTehran.maghrib, '00:04'); // was 01:02, after Isha 00:47
  assert.equal(anchTehran.isha, '00:47');
  const reykTehran = C.calcDay({ ...PLACES.Reykjavik, date: '2026-06-21', methodId: 7 });
  assert.notEqual(reykTehran.maghrib, null); // was null -> whole day discarded
  const fairUmm = C.calcDay({ ...PLACES.Fairbanks, date: '2026-06-21', methodId: 4 });
  const fairMins = L.dayMinutes(fairUmm);
  assert.equal(fairMins.isha - fairMins.fajr, 1440); // exactly 24h span
  assert.equal(L.dayIsValid(fairUmm), true); // ...and no longer rejected
  const fairGulf = C.calcDay({ ...PLACES.Fairbanks, date: '2026-06-21', methodId: 8 });
  assert.ok(L.dayMinutes(fairGulf).isha - L.dayMinutes(fairGulf).fajr > 1440);
  assert.equal(L.dayIsValid(fairGulf), true);
});

test('1) offsets crossing midnight/span keep the day; adhan identity intact', () => {
  const days = {};
  for (const d of ['2026-06-21', '2026-06-22']) {
    days[d] = C.calcDay({ ...PLACES.Fairbanks, date: d, methodId: 4 });
  }
  const shifted = L.applyOffsetsWithinDay(days, { fajr: -30, isha: 30 });
  const mins = L.dayMinutes(shifted['2026-06-21']);
  assert.ok(mins && mins.isha - mins.fajr > 1440, JSON.stringify(shifted));
  // 02:00 on the 22nd: today's Fajr (01:48) passed, yesterday's
  // offset Isha (02:48) is next and fires with yesterday's identity.
  const st = L.computeState(shifted, new Date(2026, 5, 22, 2, 0, 0));
  assert.equal(st.nextKey, 'isha');
  assert.equal(st.nextDateKey, '2026-06-21');
  const due = L.prayerDue(shifted, new Date(2026, 5, 22, 2, 48, 10));
  assert.equal(due.dedupeKey, '2026-06-21:isha');
  // Genuinely out-of-order data is still rejected.
  const bad = { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
    asr: '10:00', maghrib: '16:59', isha: '18:23' };
  assert.equal(L.dayIsValid(bad), false);
  const collapsed = { fajr: '12:00', sunrise: '12:00', dhuhr: '12:00',
    asr: '12:00', maghrib: '12:00', isha: '12:00' };
  assert.equal(L.dayIsValid(collapsed), false);
});

test('1) grid: no complete day is invalid (lat -66..66, 12 months, all methods)', () => {
  for (let lat = -66; lat <= 66; lat += 3) {
    for (let mo = 1; mo <= 12; mo++) {
      const date = `2026-${String(mo).padStart(2, '0')}-21`;
      for (const methodId of C.METHOD_IDS) {
        const day = C.calcDay({ lat, lng: 0, date, tzOffsetMinutes: 0, methodId });
        if (Object.values(day).every((v) => v !== null)) {
          assert.equal(L.dayIsValid(day), true,
            `lat ${lat} ${date} method ${methodId}: ${JSON.stringify(day)}`);
        } else {
          // Incomplete only when the sun never crosses the horizon
          // that day (polar) — never an invented time.
          assert.equal(day.sunrise, null,
            `lat ${lat} ${date} method ${methodId}: ${JSON.stringify(day)}`);
          assert.equal(day.maghrib, null,
            `lat ${lat} ${date} method ${methodId}: ${JSON.stringify(day)}`);
        }
      }
    }
  }
  // Methods 15/21 from the audit grid: Dhuhr +5 margin no longer
  // meets Asr on the short winter day at the grid edge.
  for (const [lat, date] of [[66, '2026-12-21'], [-66, '2026-06-21']]) {
    for (const methodId of [15, 21]) {
      const day = C.calcDay({ lat, lng: 0, date, tzOffsetMinutes: 0, methodId });
      const mins = L.dayMinutes(day);
      assert.ok(mins && mins.dhuhr < mins.asr,
        `lat ${lat} method ${methodId}: ${JSON.stringify(day)}`);
    }
  }
  // Polar honesty: Tromso midsummer Tehran Maghrib stays null
  // (no sunset to cap from), the day stays invalid, nothing invented.
  const tromso = C.calcDay({ lat: 69.65, lng: 18.96, date: '2026-06-21',
    tzOffsetMinutes: 120, methodId: 7 });
  assert.equal(tromso.maghrib, null);
  assert.equal(L.dayIsValid(tromso), false);
});

test('3) import scale applies live from load result and shell payload (static)', () => {
  const app = src('app.js');
  const apply = app.slice(app.indexOf('function applyLoadResult'),
    app.indexOf('function refreshState'));
  assert.ok(apply.includes('applyExternalScale(result.scale)'));
  const shell = app.slice(app.indexOf('function applyShell'),
    app.indexOf('function todayTracking'));
  assert.ok(shell.includes('applyExternalScale(payload.scale)'));
  const helper = app.slice(app.indexOf('function applyExternalScale'),
    app.indexOf('function persistSettings'));
  assert.ok(helper.includes('applyScale(scale)')); // content --scale
  assert.ok(helper.includes('resizeWindow()')); // frame follows
  assert.ok(helper.includes("typeof scale !== 'number'")); // defensive
});

test('4) Ramadan countdown never negative; survives invalid today', () => {
  // Tomorrow's Fajr shifted into tonight and already passed:
  // suhoor ended, target advances to tomorrow's iftar.
  const days = {
    '2026-02-20': { fajr: '05:00', sunrise: '06:30', dhuhr: '12:00',
      asr: '15:00', maghrib: '17:50', isha: '19:10' },
    '2026-02-21': { fajr: '23:10', sunrise: '06:29', dhuhr: '12:00',
      asr: '15:00', maghrib: '17:51', isha: '19:11' }
  };
  const rs = L.ramadanState(days, new Date(2026, 1, 20, 23, 15, 0));
  assert.equal(rs.kind, 'iftar');
  assert.ok(rs.secondsLeft > 0, 'never negative: ' + rs.secondsLeft);
  // Today polar/invalid, yesterday's Maghrib still ahead: iftar counts.
  const polar = {
    '2026-06-21': { fajr: '02:10', sunrise: '02:55', dhuhr: '13:30',
      asr: '18:23', maghrib: '00:04', isha: '00:44' },
    '2026-06-22': { fajr: null, sunrise: null, dhuhr: '13:30',
      asr: '18:23', maghrib: null, isha: null }
  };
  const rs2 = L.ramadanState(polar, new Date(2026, 5, 22, 0, 2, 0));
  assert.equal(rs2.kind, 'iftar');
  assert.equal(rs2.secondsLeft, 120);
});

test('4) countdown survives invalid today when yesterday Isha is ahead', () => {
  const days = {
    '2026-06-21': { fajr: '02:10', sunrise: '02:55', dhuhr: '13:30',
      asr: '18:23', maghrib: '23:20', isha: '00:20' },
    '2026-06-22': { fajr: null, sunrise: null, dhuhr: '13:30',
      asr: '18:23', maghrib: null, isha: null }
  };
  const st = L.computeState(days, new Date(2026, 5, 22, 0, 10, 0));
  assert.equal(st.nextKey, 'isha');
  assert.equal(st.nextDateKey, '2026-06-21');
  assert.equal(st.secondsLeft, 600);
  // Round 13: known rows of a partial today show; unknown dash.
  assert.deepEqual(st.today, { dhuhr: '13:30', asr: '18:23' });
  // ...but a broken today never jumps a whole day ahead.
  const broken = {
    '2026-12-22': { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
      asr: '10:00', maghrib: '16:59', isha: '18:23' },
    '2026-12-23': { fajr: '05:16', sunrise: '06:49', dhuhr: '11:55',
      asr: '14:42', maghrib: '17:00', isha: '18:24' }
  };
  assert.equal(L.computeState(broken, new Date(2026, 11, 22, 10, 0, 0)), null);
});

test('5) adhan: enable-in-minute, pending queue, claim failure (static + due exclude)', () => {
  // Two prayers sharing a minute are each returned in turn.
  const days = { '2026-12-21': { fajr: '08:45', sunrise: '10:35',
    dhuhr: '12:03', asr: '12:03', maghrib: '13:24', isha: '15:07' } };
  const now = new Date(2026, 11, 21, 12, 3, 20);
  assert.equal(L.prayerDue(days, now).prayer, 'dhuhr');
  assert.equal(L.prayerDue(days, now,
    { exclude: { '2026-12-21:dhuhr': true } }).prayer, 'asr');
  const app = src('app.js');
  const due = app.slice(app.indexOf('function checkPrayerDue'),
    app.indexOf('// Settings live'));
  // Claim stamped only when playback will start/queue, never
  // before the enabled check (enabling inside the minute plays).
  assert.ok(due.indexOf('adhanEnabledFor(due.prayer)')
    < due.indexOf('adhanClaimed[due.dedupeKey] = true'));
  assert.ok(due.includes('adhanNotified')); // notification dedupe separate
  assert.ok(due.includes('enqueueAdhan'));
  assert.ok(app.includes('var adhanQueue = []'));
  assert.ok(app.includes('drainAdhanQueue()'));
  const attempt = app.slice(app.indexOf('function attemptAdhan'),
    app.indexOf('function scheduleAdhanRetry'));
  // Claim error never stops a started adhan; only explicit
  // already-claimed does, and the queue still drains after it.
  assert.ok(attempt.includes("claimed === 'already'"));
  assert.ok(attempt.lastIndexOf('drainAdhanQueue()')
    > attempt.indexOf("claimed === 'already'"));
  assert.ok(!attempt.includes('stopAdhan()'));
});

test('7) update badge clears on up-to-date; notify once per version (static)', () => {
  const app = src('app.js');
  const check = app.slice(app.indexOf('function checkForUpdate'),
    app.indexOf('function wireEvents'));
  assert.ok(check.includes('clearUpdateAvailable()'));
  const clear = app.slice(app.indexOf('function clearUpdateAvailable'),
    app.indexOf('function checkForUpdate'));
  assert.ok(clear.includes('updateBadge.hidden = true'));
  assert.ok(clear.includes("updateMessage = ''"));
  const show = app.slice(app.indexOf('function showUpdateAvailable'),
    app.indexOf('function clearUpdateAvailable'));
  assert.ok(show.includes('updateNotifiedVersion !== info.version'));
  assert.ok(show.includes('updateNotifiedVersion = info.version'));
});

test('simple: after-midnight colouring matches countdown target; no stale pin comment', () => {
  const app = src('app.js');
  assert.ok(app.includes('st.nextDateKey === L.dateKey(now())'));
  assert.ok(!app.includes('// Pin opens'));
});

test('simple: DST repeated hour resolves by prayer-day noon offset', () => {
  // Fall-back 1 Nov 2026, America/New_York: 01:30 occurs at
  // 05:30Z (EDT) and 06:30Z (EST). A Fajr of the fall-back day
  // (computed with the post-transition noon offset) is the second;
  // a Maghrib belonging to 31 Oct (minutes > 1440, computed with
  // that day's EDT offset) is the first.
  assert.equal(new Date(L.wallToInstantMs('2026-11-01', 90, 'America/New_York'))
    .toISOString(), '2026-11-01T06:30:00.000Z');
  assert.equal(new Date(L.wallToInstantMs('2026-10-31', 1530, 'America/New_York'))
    .toISOString(), '2026-11-01T05:30:00.000Z');
  // Ordinary unambiguous times unchanged.
  assert.equal(new Date(L.wallToInstantMs('2026-11-01', 330, 'America/New_York'))
    .toISOString(), '2026-11-01T10:30:00.000Z');
});

test('simple: tracking % excludes the current day from the denominator', () => {
  const full = { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true };
  const data = { '2026-12-22': full }; // only today, complete
  const st = L.trackingStats(data, new Date(2026, 11, 22, 23));
  assert.equal(st.today, 5);
  assert.equal(st.last7, 0); // previous 7 completed days: none done
  assert.equal(st.last30, 0);
});
