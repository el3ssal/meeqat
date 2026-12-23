'use strict';
// Regression tests for the 23 Dec 2026 audit fixes (JS batch):
// high-latitude midnight crossing, Umm Al-Qura Ramadan Isha, DST
// (Morocco Ramadan / Lord Howe 30m / real-elapsed countdown),
// shell-load race guards, adhan claim-after-play + stop gate +
// bounded retry, geolocation messages, shortcuts, backup
// location/scale, debounce, grip direction, section messages.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../src/logic.js');
const C = require('../src/calc.js');
const S = require('../src/settings.js');
const I = require('../src/i18n.js');

const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
const REYK = { lat: 64.1466, lng: -21.9426, tzOffsetMinutes: 0, methodId: 3 };
function reykDays() {
  const days = {};
  for (const d of ['2026-06-20', '2026-06-21', '2026-06-22']) {
    days[d] = C.calcDay({ ...REYK, date: d });
  }
  return days;
}

test('4) Reykjavik 21 June: Maghrib/Isha past midnight, day valid, countdown+adhan work', () => {
  const day = C.calcDay({ ...REYK, date: '2026-06-21' });
  assert.equal(day.maghrib, '00:04');
  assert.equal(day.isha, '00:53');
  assert.equal(L.dayIsValid(day), true);
  assert.equal(L.dayMinutes(day).maghrib, 1444);
  assert.equal(L.dayMinutes(day).isha, 1493);
  const days = reykDays();
  // 23:00 on the 21st: next is tonight's Maghrib at 00:04.
  const st = L.computeState(days, new Date(2026, 5, 21, 23, 0, 0));
  assert.equal(st.nextKey, 'maghrib');
  assert.equal(st.nextDateKey, '2026-06-21');
  assert.equal(st.secondsLeft, 64 * 60);
  // 00:02 on the 22nd: still yesterday's Maghrib, not Fajr.
  const st2 = L.computeState(days, new Date(2026, 5, 22, 0, 2, 0));
  assert.equal(st2.nextKey, 'maghrib');
  assert.equal(st2.secondsLeft, 120);
  // Adhan fires at 00:04 with yesterday's prayer-day identity.
  const due = L.prayerDue(days, new Date(2026, 5, 22, 0, 4, 30));
  assert.equal(due.prayer, 'maghrib');
  assert.equal(due.dedupeKey, '2026-06-21:maghrib');
  // Reminder 15 min before that Maghrib, same identity.
  const rem = L.reminderDue(days, new Date(2026, 5, 21, 23, 49, 30));
  assert.equal(rem.prayer, 'maghrib');
  assert.equal(rem.dedupeKey, '2026-06-21:maghrib');
  // Genuinely out-of-order data is still invalid.
  const bad = { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
    asr: '10:00', maghrib: '16:59', isha: '18:23' };
  assert.equal(L.dayIsValid(bad), false);
});

test('4) offset crossing midnight keeps the prayer in its day', () => {
  const days = {
    '2026-12-22': { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
      asr: '14:41', maghrib: '23:20', isha: '23:50' },
    '2026-12-23': { fajr: '05:16', sunrise: '06:49', dhuhr: '11:55',
      asr: '14:42', maghrib: '23:21', isha: '23:51' }
  };
  const out = L.applyOffsetsWithinDay(days, { isha: 30 });
  assert.equal(out['2026-12-22'].isha, '00:20');
  assert.equal(L.dayIsValid(out['2026-12-22']), true);
  const st = L.computeState(out, new Date(2026, 11, 22, 23, 55, 0));
  assert.equal(st.nextKey, 'isha');
  assert.equal(st.secondsLeft, 25 * 60);
  const due = L.prayerDue(out, new Date(2026, 11, 23, 0, 20, 10));
  assert.equal(due.dedupeKey, '2026-12-22:isha');
  // Fajr shifted to the previous evening still belongs to its day.
  const early = L.applyOffsetsWithinDay({
    '2026-12-22': { fajr: '00:10', sunrise: '06:48', dhuhr: '11:54',
      asr: '14:41', maghrib: '16:59', isha: '18:23' },
    '2026-12-23': { fajr: '00:11', sunrise: '06:49', dhuhr: '11:55',
      asr: '14:42', maghrib: '17:00', isha: '18:24' }
  }, { fajr: -20 });
  assert.equal(early['2026-12-23'].fajr, '23:51');
  assert.equal(L.dayIsValid(early['2026-12-23']), true);
  const dueFajr = L.prayerDue(early, new Date(2026, 11, 22, 23, 51, 5));
  assert.equal(dueFajr.dedupeKey, '2026-12-23:fajr');
});

test('5) Umm Al-Qura Ramadan Isha is Maghrib+120, otherwise +90', () => {
  const base = { lat: 21.4225, lng: 39.8262, date: '2026-02-20',
    tzOffsetMinutes: 180, methodId: 4 };
  const normal = C.calcDay(base);
  const ramadan = C.calcDay({ ...base, ramadan: true });
  const mins = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  assert.equal(mins(normal.isha) - mins(normal.maghrib), 90);
  assert.equal(mins(ramadan.isha) - mins(ramadan.maghrib), 120);
  assert.equal(ramadan.maghrib, normal.maghrib);
  // Caller pattern used by app.js: actual Hijri month per date.
  assert.equal(L.hijriMonth(new Date(2026, 1, 20, 12), 0), 9);
  const viaCaller = C.calcDay({ ...base,
    ramadan: L.hijriMonth(new Date(2026, 1, 20, 12), 0) === 9 });
  assert.equal(viaCaller.isha, ramadan.isha);
  // Other interval methods are untouched by the Ramadan flag.
  const qatar = { ...base, methodId: 10 };
  assert.equal(C.calcDay({ ...qatar, ramadan: true }).isha,
    C.calcDay(qatar).isha);
});

test('DST: Morocco Ramadan suspension and Lord Howe 30-minute step', () => {
  // Casablanca 1 Mar 2026 is in Ramadan (UTC+0); the year range is
  // 0..60, so forcing on adds 60 (not 120) and off adds 0 (not 60).
  assert.deepEqual(L.yearOffsetRange('Africa/Casablanca', 2026),
    { min: 0, max: 60 });
  const mar1 = new Date(Date.UTC(2026, 2, 1, 12));
  assert.equal(L.dstShiftMinutes(mar1, 'Africa/Casablanca', 'on'), 60);
  assert.equal(L.dstShiftMinutes(mar1, 'Africa/Casablanca', 'off'), 0);
  const jul = new Date(Date.UTC(2026, 6, 15, 12));
  assert.equal(L.dstShiftMinutes(jul, 'Africa/Casablanca', 'on'), 0);
  assert.equal(L.dstShiftMinutes(jul, 'Africa/Casablanca', 'off'), -60);
  // Lord Howe: DST step is 30 minutes.
  assert.deepEqual(L.yearOffsetRange('Australia/Lord_Howe', 2026),
    { min: 630, max: 660 });
  assert.equal(L.dstShiftMinutes(jul, 'Australia/Lord_Howe', 'on'), 30);
  assert.equal(L.dstShiftMinutes(jul, 'Australia/Lord_Howe', 'off'), 0);
  const jan = new Date(Date.UTC(2026, 0, 15, 12));
  assert.equal(L.dstShiftMinutes(jan, 'Australia/Lord_Howe', 'on'), 0);
  assert.equal(L.dstShiftMinutes(jan, 'Australia/Lord_Howe', 'off'), -30);
});

test('DST: per-date shift — tomorrow already uses tomorrow offset', () => {
  // New York DST ends 1 Nov 2026. Forcing DST on: 31 Oct (still
  // EDT) shifts 0, 1 Nov (EST) shifts +60 — applied per date, so
  // the evening of the 31st already shows 1 Nov Fajr shifted.
  const days = {
    '2026-10-31': { fajr: '05:29', sunrise: '06:48', dhuhr: '12:39',
      asr: '15:37', maghrib: '17:52', isha: '19:08' },
    '2026-11-01': { fajr: '05:30', sunrise: '06:49', dhuhr: '11:39',
      asr: '14:36', maghrib: '16:51', isha: '18:07' }
  };
  const out = L.applyDstShift(days, 'America/New_York', 'on');
  assert.equal(out['2026-10-31'].fajr, '05:29');
  assert.equal(out['2026-11-01'].fajr, '06:30');
  assert.equal(L.applyDstShift(days, 'America/New_York', 'auto'), days);
});

test('DST: countdown uses true elapsed time across transitions (New York)', () => {
  const days = {
    '2026-10-31': { fajr: '05:29', sunrise: '06:48', dhuhr: '12:39',
      asr: '15:37', maghrib: '17:52', isha: '19:08' },
    '2026-11-01': { fajr: '05:30', sunrise: '06:49', dhuhr: '11:39',
      asr: '14:36', maghrib: '16:51', isha: '18:07' }
  };
  // 31 Oct 23:00 EDT = 03:00Z; Fajr 1 Nov 05:30 EST = 10:30Z.
  // True gap 7.5h (repeated hour counted), wall gap only 6.5h.
  const instant = new Date('2026-11-01T03:00:00Z');
  const wall = L.zonedNow(instant, 'America/New_York');
  const st = L.computeState(days, wall,
    { timeZone: 'America/New_York', instant });
  assert.equal(st.nextKey, 'fajr');
  assert.equal(st.secondsLeft, 7.5 * 3600);
  assert.equal(L.computeState(days, wall).secondsLeft, 6.5 * 3600);
  // Spring forward 8 Mar 2026: 7 Mar 23:00 EST = 04:00Z;
  // Fajr 8 Mar 05:30 EDT = 09:30Z; true gap 5.5h, wall 6.5h.
  const spring = {
    '2026-03-07': { fajr: '05:10', sunrise: '06:28', dhuhr: '12:07',
      asr: '15:17', maghrib: '18:02', isha: '19:20' },
    '2026-03-08': { fajr: '05:30', sunrise: '07:26', dhuhr: '13:06',
      asr: '16:17', maghrib: '19:03', isha: '20:21' }
  };
  const sInstant = new Date('2026-03-08T04:00:00Z');
  const sWall = L.zonedNow(sInstant, 'America/New_York');
  const sSt = L.computeState(spring, sWall,
    { timeZone: 'America/New_York', instant: sInstant });
  assert.equal(sSt.secondsLeft, 5.5 * 3600);
});

test('9) adhan stop gate + bounded retry schedule', () => {
  const gate = L.createStopGate();
  const token = gate.token();
  assert.equal(gate.isCurrent(token), true);
  gate.stop();
  assert.equal(gate.isCurrent(token), false);
  assert.equal(gate.isCurrent(gate.token()), true);
  assert.deepEqual(L.ADHAN_RETRY_OFFSETS_SEC, [15, 45, 120]);
  assert.ok(L.ADHAN_RETRY_WINDOW_SEC <= 300);
  // Claim happens after play() in app.js, never before it.
  const app = src('app.js');
  const attempt = app.slice(app.indexOf('function attemptAdhan'));
  assert.ok(attempt.indexOf('audio.play()') < attempt.indexOf('claim_adhan'));
  assert.ok(app.includes('stopGate.stop()'));
  assert.ok(app.includes('checkAdhanRetry'));
});

test('7) update check waits for shell, is periodic, result visible; install button states', () => {
  const app = src('app.js');
  assert.ok(app.includes('refreshShell().then'));
  assert.ok(app.includes('checkForUpdate'));
  assert.ok(app.includes('!shellLoaded'));
  assert.ok(app.includes('update_auto_check'));
  assert.ok(app.includes('6 * 3600000'));
  assert.ok(app.includes('showUpdateAvailable'));
  const settings = src('settings-app.js');
  assert.ok(settings.includes("el['btn-install-update'].hidden = true"));
  assert.ok(settings.includes('setUpdateBusy(true)'));
  assert.ok(settings.includes("t('updateInstalling')")
    || settings.includes("'updateInstalling'"));
});

test('shell-load race: no adhan/write before shell; controls disabled first', () => {
  const app = src('app.js');
  assert.ok(app.includes('if (!invoke || !shellLoaded) return;'));
  assert.ok(app.includes('if (invoke && !stateLoaded) return;'));
  const settings = src('settings-app.js');
  assert.ok(settings.includes('setControlsEnabled(false)'));
  assert.ok(settings.includes('if (!shellLoaded) return;'));
});

test('tracking row hides for real and renews at midnight (both windows)', () => {
  const app = src('app.js');
  assert.ok(app.includes("rowEl.style.display = on ? '' : 'none'"));
  assert.ok(app.includes("rowEl.textContent = ''"));
  assert.ok(app.includes('renderTracking();\n          if (invoke) refreshState();')
    || app.includes('key !== lastKey'));
  const settings = src('settings-app.js');
  assert.ok(settings.includes('key !== lastKey'));
  assert.ok(settings.includes('renderTracking();'));
});

test('10) geolocation: distinct failure messages in all languages, sane options', () => {
  for (const lang of I.LANGS.map((x) => x.id)) {
    for (const key of ['geoDenied', 'geoTimeout', 'geoUnavailable', 'geoFailed']) {
      assert.ok(I.STRINGS[lang][key].trim().length > 0, lang + '.' + key);
    }
  }
  const settings = src('settings-app.js');
  assert.ok(settings.includes('err.code === 1'));
  assert.ok(settings.includes('err.code === 3'));
  assert.ok(settings.includes('timeout: 15000'));
  assert.ok(settings.includes('maximumAge: 60000'));
});

test('shortcuts: empty disables, duplicate/dangerous/invalid rejected', () => {
  assert.equal(S.validateShortcuts('', ''), null);
  assert.equal(S.validateShortcuts('Ctrl+Alt+M', ''), null);
  assert.equal(S.validateShortcuts('Ctrl+Alt+M', 'ctrl+alt+m'), 'duplicate');
  assert.equal(S.validateShortcuts('Ctrl+C', 'Ctrl+Alt+S'), 'dangerous');
  assert.equal(S.validateShortcuts('M', 'Ctrl+Alt+S'), 'dangerous');
  assert.equal(S.validateShortcuts('Alt+F4', ''), 'dangerous');
  assert.equal(S.validateShortcuts('Ctrl+Alt', ''), 'invalid');
  assert.equal(S.validateShortcuts('Foo+M', ''), 'invalid');
  // Explicit empty survives normalization; missing gets the default.
  assert.equal(S.normalizeSettings({ shortcut_toggle: '' }).shortcut_toggle, '');
  assert.equal(S.normalizeSettings({ shortcut_stop: '  ' }).shortcut_stop, '');
  assert.equal(S.normalizeSettings({}).shortcut_toggle, 'Ctrl+Alt+M');
  const settings = src('settings-app.js');
  assert.ok(settings.includes('validateShortcuts'));
  assert.ok(settings.includes("t('shortcutEmptyHint')"));
});

test('backup includes location + scale; summary + size guard', () => {
  const json = S.makeBackup({
    language: 'en', scale: 1.4, latitude: 64.1466, longitude: -21.9426,
    timezone: 'Atlantic/Reykjavik', location_label: 'Reykjavik',
    shortcut_toggle: '', autostart: false
  });
  const back = S.parseBackup(json);
  assert.equal(back.scale, 1.4);
  assert.equal(back.latitude, 64.1466);
  assert.equal(back.longitude, -21.9426);
  assert.equal(back.timezone, 'Atlantic/Reykjavik');
  assert.equal(back.location_label, 'Reykjavik');
  assert.equal(back.shortcut_toggle, '');
  const sum = S.backupSummary(back);
  assert.equal(sum.autostart, false);
  assert.equal(sum.location_label, 'Reykjavik');
  assert.equal(sum.scale, 1.4);
  assert.equal(S.parseBackup('x'.repeat(200001)), null);
  const settings = src('settings-app.js');
  assert.ok(settings.includes('importConfirm'));
  assert.ok(settings.includes('backupSummary'));
});

test('settings normalization rejects junk method/muezzin, keeps location', () => {
  assert.equal(S.normalizeSettings({ calc_method: 999 }).calc_method, null);
  assert.equal(S.normalizeSettings({ calc_method: 4 }).calc_method, 4);
  assert.equal(S.normalizeSettings({ muezzin: 'x'.repeat(500) }).muezzin, 'default');
  assert.equal(S.normalizeSettings({ muezzin: 'makkah' }).muezzin, 'makkah');
  assert.equal(S.normalizeSettings({ latitude: 999 }).latitude, null);
  assert.equal(S.normalizeSettings({ latitude: 30.4 }).latitude, 30.4);
});

test('debounce coalesces and flush loses nothing', () => {
  const calls = [];
  let timerFn = null;
  const timers = {
    set: (fn) => { timerFn = fn; return 1; },
    clear: () => { timerFn = null; }
  };
  const debounced = S.debounce((v) => calls.push(v), 300, timers);
  debounced(1); debounced(2); debounced(3);
  assert.deepEqual(calls, []);
  timerFn();
  assert.deepEqual(calls, [3]);
  debounced(4);
  debounced.flush();
  assert.deepEqual(calls, [3, 4]);
  debounced.flush(); // nothing pending: no-op
  assert.deepEqual(calls, [3, 4]);
});

test('grip drag direction is correct in RTL and LTR', () => {
  // RTL grip bottom-left: dragging left/down grows.
  assert.ok(L.gripScaleDelta(100, 100, 60, 140, 'rtl') > 0);
  assert.ok(L.gripScaleDelta(100, 100, 140, 100, 'rtl') < 0);
  // LTR grip bottom-right: dragging right/down grows.
  assert.ok(L.gripScaleDelta(100, 100, 140, 140, 'ltr') > 0);
  assert.ok(L.gripScaleDelta(100, 100, 60, 100, 'ltr') < 0);
});

test('section messages + muezzin Fajr note + offline apply (static wiring)', () => {
  const settings = src('settings-app.js');
  assert.ok(settings.includes('ensureSectionMessages'));
  assert.ok(settings.includes('setSectionMessage'));
  assert.ok(settings.includes("t('fajrAdhanNote')"));
  assert.ok(settings.includes("t('appliedOffline')"));
  for (const lang of I.LANGS.map((x) => x.id)) {
    assert.ok(I.STRINGS[lang].fajrAdhanNote.trim().length > 0, lang);
    assert.ok(I.STRINGS[lang].appliedOffline.trim().length > 0, lang);
    assert.ok(I.STRINGS[lang].importConfirm.trim().length > 0, lang);
  }
});

test('refreshState applies location fields even with empty days (static)', () => {
  const app = src('app.js');
  const apply = app.slice(app.indexOf('function applyLoadResult'),
    app.indexOf('function refreshState'));
  assert.ok(apply.includes('state.latitude = result.latitude'));
  assert.ok(apply.includes('state.method = result.method'));
  // Location fields apply unconditionally, before the conditional
  // days replacement/clearing (round 3: empty offline/local clears).
  assert.ok(apply.indexOf('state.latitude = result.latitude')
    < apply.indexOf('if (result.days'));
  assert.ok(apply.includes("result.source === 'offline'"));
  assert.ok(app.includes('guessedKey'));
});

test('Moonsighting one-seventh substitution also at southern high latitude', () => {
  const day = C.calcDay({ lat: -60, lng: -45, date: '2026-12-21',
    tzOffsetMinutes: -180, methodId: 15 });
  for (const k of ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha']) {
    assert.notEqual(day[k], null, k);
  }
});

test('device 23 Dec: debounce default timers never extract natives (Illegal invocation)', async () => {
  // WebView2/Chrome throw when extracted setTimeout is called as a
  // method of a plain object; Node tolerates it, so pin the source
  // shape AND run the default-timer path for real.
  const settings = src('settings.js');
  assert.ok(!settings.includes('{ set: setTimeout, clear: clearTimeout }'));
  const calls = [];
  const debounced = S.debounce((v) => calls.push(v), 5);
  debounced(1); debounced(2);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(calls, [2]);
});

test('device 23 Dec: adhan preview button wired, six languages', () => {
  const html = src('settings.html');
  const app = src('settings-app.js');
  assert.ok(html.includes('id="btn-preview-adhan"'));
  assert.ok(app.includes("el['btn-preview-adhan'].addEventListener('click'"));
  assert.ok(app.includes('audio.src = muezzin.regular'));
  for (const lang of I.LANGS.map((x) => x.id)) {
    assert.ok(I.STRINGS[lang].previewAdhan.trim().length > 0, lang);
    assert.ok(I.STRINGS[lang].stopPreviewAdhan.trim().length > 0, lang);
    assert.ok(I.STRINGS[lang].adhanPreviewFailed.trim().length > 0, lang);
  }
});
