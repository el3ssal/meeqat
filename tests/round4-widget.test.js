'use strict';
// Regression tests for the 23 Dec 2026 round-4 audit, JS widget
// batch: cache-days identity incl. Asr school + high-latitude
// rule and empty-fallback clearing (#3), load_state /
// times-updated sequence guard (#8), Ramadan nearest phase
// (#13), auto-method table completion (#14), plus the simple
// items: hanging play() timeout, grip pointer capture,
// pill-label over dashes, update badge language/corner/no
// forced network check.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../src/logic.js');
const C = require('../src/calc.js');
const I = require('../src/i18n.js');

const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');

test('3) days identity includes asr_school and high_lat_rule', () => {
  const base = L.locationIdentity(69.65, 18.96, 'Europe/Oslo', 'Tromsø', 3, 0, 'angle');
  const otherSchool = L.locationIdentity(69.65, 18.96, 'Europe/Oslo', 'Tromsø', 3, 1, 'angle');
  const otherRule = L.locationIdentity(69.65, 18.96, 'Europe/Oslo', 'Tromsø', 3, 0, 'seventh');
  const same = L.locationIdentity(69.65, 18.96, 'Europe/Oslo', 'Tromsø', 3, 0, 'angle');
  assert.equal(base.asr_school, 0);
  assert.equal(base.high_lat_rule, 'angle');
  assert.equal(L.sameLocationIdentity(base, same), true);
  // Switching school or rule offline: held days are refused.
  assert.equal(L.sameLocationIdentity(otherSchool, base), false);
  assert.equal(L.sameLocationIdentity(otherRule, base), false);
  const cache = { '2026-06-21': { fajr: '01:00', sunrise: '02:00',
    dhuhr: '12:46', asr: '17:58', maghrib: '23:00', isha: '23:50' } };
  assert.equal(L.selectEffectiveDays(null, cache, base, otherSchool), null);
  assert.equal(L.selectEffectiveDays(null, cache, base, otherRule), null);
  assert.equal(L.selectEffectiveDays(null, cache, base, same), cache);
});

test('3) empty fallback / incomplete-identity payload clears held days', () => {
  const held = L.locationIdentity(69.65, 18.96, 'Europe/Oslo', 'Tromsø', 3, 0, 'angle');
  // Rust payload shape today: no asr_school/high_lat_rule fields
  // -> identity incomplete -> clear, whatever the source.
  const incomplete = L.locationIdentity(69.65, 18.96, 'Europe/Oslo', 'Tromsø', 3, null, null);
  assert.equal(L.identityIsComplete(held), true);
  assert.equal(L.identityIsComplete(incomplete), false);
  assert.equal(L.shouldClearHeldDays('fallback', incomplete, held), true);
  assert.equal(L.shouldClearHeldDays('cache', incomplete, held), true);
  assert.equal(L.shouldClearHeldDays('partial', incomplete, held), true);
  assert.equal(L.shouldClearHeldDays(undefined, incomplete, held), true);
  // Fallback clears even with a complete matching identity:
  // Rust refused the cache, held days must not pose as current.
  assert.equal(L.shouldClearHeldDays('fallback', held, held), true);
  assert.equal(L.shouldClearHeldDays('offline', held, held), true);
  assert.equal(L.shouldClearHeldDays('local', held, held), true);
  // Complete identity, different school: clear.
  const newSchool = L.locationIdentity(69.65, 18.96, 'Europe/Oslo', 'Tromsø', 3, 1, 'angle');
  assert.equal(L.shouldClearHeldDays('cache', newSchool, held), true);
  // Only a complete matching identity on a non-refusal source
  // may keep the held days.
  assert.equal(L.shouldClearHeldDays('cache', held, held), false);
  assert.equal(L.shouldClearHeldDays('live', held, held), false);
  // Wiring: app stamps school/rule and routes empty payloads
  // through the decision.
  const app = src('app.js');
  const apply = app.slice(app.indexOf('function applyLoadResult'),
    app.indexOf('function refreshState'));
  assert.ok(apply.includes('L.shouldClearHeldDays(result.source,'));
  assert.ok(apply.includes('result.asr_school'));
  assert.ok(apply.includes('result.high_lat_rule'));
  assert.ok(apply.includes('state.shell.asr_school'));
  assert.ok(apply.includes('state.shell.high_lat_rule'));
  const current = app.slice(app.indexOf('function currentIdentity'),
    app.indexOf('function setFallbackDays'));
  assert.ok(current.includes('state.shell.asr_school, state.shell.high_lat_rule'));
});

test('8) sequence guard: stale load_state cannot overwrite newer state', () => {
  const guard = L.createSequenceGuard();
  // Hourly refresh starts, then a location change lands via
  // times-updated; the hourly reply arriving last is dropped.
  const hourly = guard.issue();
  const event = guard.issue();
  assert.equal(guard.accept(event), true);
  assert.equal(guard.accepts(hourly), false);
  assert.equal(guard.accept(hourly), false);
  // Two overlapping refreshes: older first, newer still applies.
  const g2 = L.createSequenceGuard();
  const first = g2.issue();
  const second = g2.issue();
  assert.equal(g2.accept(first), true);
  assert.equal(g2.accept(second), true);
  assert.equal(g2.accept(first), false); // replay dropped
  // Newer first: older dropped.
  const g3 = L.createSequenceGuard();
  const a = g3.issue();
  const b = g3.issue();
  assert.equal(g3.accept(b), true);
  assert.equal(g3.accept(a), false);
  // Wiring: every path issues at initiation.
  const app = src('app.js');
  assert.ok(app.includes('var loadGuard = L.createSequenceGuard();'));
  assert.ok(app.includes('if (seq !== undefined && !loadGuard.accept(seq)) return false;'));
  assert.ok(app.includes('var seq = loadGuard.issue();')); // refreshState
  assert.ok(app.includes('var initSeq = loadGuard.issue();'));
  assert.ok(app.includes('applyLoadResult(e.payload, loadGuard.issue())'));
  assert.ok(app.includes('loadGuard.accepts(initSeq)')); // stale fallback guard
});

test('13) Ramadan phase is nearest in time, not list order', () => {
  // Audit scenario: lat 65.5, 16 June, method 3, Fajr offset -30,
  // Maghrib offset +30. Yesterday's iftar (01:11) is listed
  // before today's suhoor end (01:07) but suhoor is nearer.
  const days = {};
  for (const d of ['2026-06-15', '2026-06-16', '2026-06-17']) {
    const usable = L.usableLocalDay(C.calcDay({
      lat: 65.5, lng: 25.0, date: d, tzOffsetMinutes: 180,
      methodId: 3, highLatRule: 'angle' }));
    if (usable) days[d] = usable;
  }
  const shifted = L.applyOffsetsWithinDay(days, { fajr: -30, maghrib: 30 });
  const rs = L.ramadanState(shifted, new Date(2026, 5, 16, 0, 30, 0));
  assert.equal(rs.kind, 'suhoor');
  assert.equal(rs.secondsLeft, 37 * 60);
  // After both, tomorrow's suhoor (01:07) beats today's iftar
  // (01:13 unwrapped) although iftar is listed first.
  const rs2 = L.ramadanState(shifted, new Date(2026, 5, 16, 2, 0, 0));
  assert.equal(rs2.kind, 'suhoor');
  assert.equal(rs2.secondsLeft, 23 * 3600 + 7 * 60);
  // Ordinary order still works.
  const plain = {
    '2026-02-19': { fajr: '05:00', sunrise: '06:30', dhuhr: '12:00', asr: '15:00', maghrib: '17:50', isha: '19:10' },
    '2026-02-20': { fajr: '05:00', sunrise: '06:30', dhuhr: '12:00', asr: '15:00', maghrib: '17:50', isha: '19:10' },
    '2026-02-21': { fajr: '05:00', sunrise: '06:30', dhuhr: '12:00', asr: '15:00', maghrib: '17:50', isha: '19:10' }
  };
  assert.equal(L.ramadanState(plain, new Date(2026, 1, 20, 16, 50, 0)).kind, 'iftar');
  assert.equal(L.ramadanState(plain, new Date(2026, 1, 20, 4, 0, 0)).kind, 'suhoor');
  assert.equal(L.ramadanState(plain, new Date(2026, 1, 20, 20, 0, 0)).kind, 'suhoor');
});

test('14) auto method: Pontianak/Kuching, Russia zones, America fix', () => {
  assert.equal(I.methodForTimezone('Asia/Pontianak'), 20); // Indonesia KEMENAG
  assert.equal(I.methodForTimezone('Asia/Kuching'), 17); // Malaysia JAKIM
  assert.equal(I.countryForTimezone('Asia/Pontianak'), 'indonesia');
  assert.equal(I.countryForTimezone('Asia/Kuching'), 'malaysia');
  for (const tz of ['Europe/Kaliningrad', 'Europe/Kirov',
      'Europe/Samara', 'Europe/Volgograd', 'Europe/Saratov',
      'Europe/Astrakhan', 'Europe/Ulyanovsk',
      'Asia/Yekaterinburg', 'Asia/Omsk', 'Asia/Novosibirsk',
      'Asia/Barnaul', 'Asia/Tomsk', 'Asia/Novokuznetsk',
      'Asia/Krasnoyarsk', 'Asia/Irkutsk', 'Asia/Chita',
      'Asia/Yakutsk', 'Asia/Khandyga', 'Asia/Vladivostok',
      'Asia/Ust-Nera', 'Asia/Magadan', 'Asia/Sakhalin',
      'Asia/Srednekolymsk', 'Asia/Kamchatka', 'Asia/Anadyr']) {
    assert.equal(I.methodForTimezone(tz), 14, tz);
    assert.equal(I.countryForTimezone(tz), 'russia', tz);
  }
  // South/Central America and the Caribbean are not ISNA.
  for (const tz of ['America/Sao_Paulo', 'America/Argentina/Buenos_Aires',
      'America/Santiago', 'America/Lima', 'America/Bogota',
      'America/Caracas', 'America/La_Paz', 'America/Asuncion',
      'America/Montevideo', 'America/Guatemala',
      'America/Tegucigalpa', 'America/Managua',
      'America/Costa_Rica', 'America/Panama', 'America/Belize',
      'America/Havana', 'America/Jamaica', 'America/Nassau',
      'America/Santo_Domingo', 'America/Port-au-Prince']) {
    assert.equal(I.methodForTimezone(tz), 3, tz);
  }
  // USA / Canada / Mexico stay ISNA, incl. legacy prefixes.
  for (const tz of ['America/New_York', 'America/Chicago',
      'America/Denver', 'America/Los_Angeles', 'America/Anchorage',
      'America/Phoenix', 'America/Indiana/Knox',
      'America/Kentucky/Louisville', 'America/North_Dakota/Center',
      'America/Toronto', 'America/Vancouver', 'America/Winnipeg',
      'America/Halifax', 'America/St_Johns', 'America/Edmonton',
      'America/Mexico_City', 'America/Tijuana', 'America/Cancun',
      'Canada/Toronto', 'US/Eastern', 'Mexico/General']) {
    assert.equal(I.methodForTimezone(tz), 2, tz);
  }
});

test('14) official Arabic/English country names resolve', () => {
  assert.equal(I.methodForCountry('سلطنة عمان'), 8);
  assert.equal(I.methodForCountry('الإمارات العربية المتحدة'), 8);
  assert.equal(I.methodForCountry('الامارات العربية المتحدة'), 8);
  assert.equal(I.methodForCountry('دولة قطر'), 10);
  assert.equal(I.methodForCountry('دولة الكويت'), 9);
  assert.equal(I.methodForCountry('مملكة البحرين'), 8);
  assert.equal(I.methodForCountry('المملكة الأردنية الهاشمية'), 23);
  assert.equal(I.methodForCountry('جمهورية مصر العربية'), 5);
  assert.equal(I.methodForCountry('المملكة المغربية'), 21);
  assert.equal(I.methodForCountry('الجمهورية الجزائرية الديمقراطية الشعبية'), 19);
  assert.equal(I.methodForCountry('الجمهورية التونسية'), 18);
  assert.equal(I.methodForCountry('الاتحاد الروسي'), 14);
  assert.equal(I.methodForCountry('الجمهورية الإسلامية الإيرانية'), 7);
  assert.equal(I.methodForCountry('الولايات المتحدة الأمريكية'), 2);
  assert.equal(I.methodForCountry('المكسيك'), 2);
  // Diacritics and extra whitespace are normalized away.
  assert.equal(I.methodForCountry('سلطنة عُمان'), 8);
  assert.equal(I.methodForCountry('  دولة   قطر  '), 10);
  assert.equal(I.methodForCountry('Sultanate of Oman'), 8);
  assert.equal(I.methodForCountry('State of Qatar'), 10);
  assert.equal(I.methodForCountry('Russian Federation'), 14);
  assert.equal(I.methodForCountry('Kingdom of Saudi Arabia'), 4);
  // Existing short names unchanged.
  assert.equal(I.methodForCountry('عمان'), 8);
  assert.equal(I.methodForCountry('الإمارات'), 8);
  assert.equal(I.methodForCountry('قطر'), 10);
  assert.equal(I.methodForCountry('Germany'), 3);
});

test('simple) hanging play() times out instead of freezing the queue', async () => {
  // Never settles -> timeout rejection with code 'timeout'.
  await assert.rejects(
    L.promiseWithTimeout(new Promise(() => {}), 20),
    (err) => err.code === 'timeout');
  // Fast settle wins, value/error pass through.
  assert.equal(await L.promiseWithTimeout(Promise.resolve(7), 1000), 7);
  await assert.rejects(
    L.promiseWithTimeout(Promise.reject(new Error('nope')), 1000),
    /nope/);
  // Late rejection after timeout is handled (no unhandled
  // rejection would crash this test process).
  let rejectLate;
  const late = new Promise((_, reject) => { rejectLate = reject; });
  await assert.rejects(L.promiseWithTimeout(late, 10),
    (err) => err.code === 'timeout');
  rejectLate(new Error('late'));
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(L.ADHAN_PLAY_TIMEOUT_MS > 0
    && L.ADHAN_PLAY_TIMEOUT_MS < L.ADHAN_RETRY_OFFSETS_SEC[0] * 1000);
  const app = src('app.js');
  assert.ok(app.includes('withTimeout(p, L.ADHAN_PLAY_TIMEOUT_MS)'));
  assert.ok(app.includes("err.code === 'timeout'"));
});

test('simple) grip uses pointer capture; pill label resets over dashes', () => {
  const app = src('app.js');
  const grip = app.slice(app.indexOf("el.grip.addEventListener('pointerdown'"),
    app.indexOf('// Ctrl+wheel'));
  assert.ok(grip.includes('el.grip.setPointerCapture(e.pointerId)'));
  assert.ok(grip.includes('el.grip.releasePointerCapture(e.pointerId)'));
  assert.ok(grip.includes("'pointermove'"));
  assert.ok(grip.includes("'pointercancel'"));
  assert.ok(!grip.includes("'mousemove'"));
  const render = app.slice(app.indexOf('function render()'),
    app.indexOf('// Single wide geometry'));
  const dashes = render.slice(render.indexOf('if (!st)'),
    render.indexOf('var name = prayerName'));
  assert.ok(dashes.includes("el['pill-label'].textContent = t('untilAdhan')"));
});

test('simple) update badge: language, gear corner, no forced check', () => {
  const app = src('app.js');
  // Text re-rendered from stored version on language change.
  assert.ok(app.includes('function refreshUpdateText()'));
  assert.ok(app.includes('updateVersion = info.version;'));
  const lang = app.slice(app.indexOf('function applyLanguage()'),
    app.indexOf('// Re-query real state'));
  assert.ok(lang.includes('refreshUpdateText()'));
  // Dot appended to the gear button, not the widget corner.
  const show = app.slice(app.indexOf('function showUpdateAvailable'),
    app.indexOf('function clearUpdateAvailable'));
  assert.ok(show.includes("el['btn-location'].appendChild(updateBadge)"));
  assert.ok(!show.includes('el.widget.appendChild(updateBadge)'));
  assert.ok(show.includes("el['btn-location'].style.position = 'relative'"));
  // Verify never forces a network check when auto-check is off.
  const verify = app.slice(app.indexOf('function verifyUpdateBadge()'),
    app.indexOf('function wireEvents()'));
  assert.ok(verify.indexOf('if (!state.shell.update_auto_check) return;')
    < verify.indexOf('checkForUpdate(true)'));
});
