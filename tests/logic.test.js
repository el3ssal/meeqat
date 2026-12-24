'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/logic.js');

const DAY = { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54', asr: '14:41', maghrib: '16:59', isha: '18:23' };
function days(now, tomorrowFajr) {
  const d = {};
  d[L.dateKey(now)] = { ...DAY };
  d[L.dateKey(L.addDays(now, 1))] = { ...DAY, fajr: tomorrowFajr || '05:16' };
  return d;
}
const at = (h, m, s) => new Date(2026, 11, 22, h, m, s || 0);

test('before Fajr: next is Fajr, sunrise never targeted', () => {
  const st = L.computeState(days(at(4, 0)), at(4, 0, 0));
  assert.equal(st.nextKey, 'fajr');
  assert.equal(st.secondsLeft, 75 * 60);
});

test('between Fajr and sunrise: next is Dhuhr, not sunrise', () => {
  const st = L.computeState(days(at(6, 0)), at(6, 0, 0));
  assert.equal(st.nextKey, 'dhuhr');
});

test('exactly at a prayer time: moves to the following prayer', () => {
  const st = L.computeState(days(at(18, 23)), at(18, 23, 0));
  assert.equal(st.nextKey, 'fajr');
  assert.equal(st.isTomorrow, true);
});

test('after Isha: targets tomorrow Fajr across midnight', () => {
  const st = L.computeState(days(at(23, 59, 30)), at(23, 59, 30));
  assert.equal(st.nextKey, 'fajr');
  assert.equal(st.nextTime24, '05:16');
  assert.equal(st.secondsLeft, 30 + (5 * 3600 + 16 * 60));
  assert.equal(L.formatCountdown(st.secondsLeft), '05:16:30');
});

test('just after midnight: today Fajr from the new day entry', () => {
  const now = new Date(2026, 11, 23, 0, 0, 10);
  const d = {}; d[L.dateKey(now)] = { ...DAY, fajr: '05:16' };
  const st = L.computeState(d, now);
  assert.equal(st.nextKey, 'fajr');
  assert.equal(st.isTomorrow, false);
});

test('missing tomorrow after Isha -> null (no invented times)', () => {
  const d = {}; d[L.dateKey(at(20, 0))] = { ...DAY };
  assert.equal(L.computeState(d, at(20, 0)), null);
});

test('invalid / out-of-order day -> null', () => {
  const d = days(at(10, 0));
  d[L.dateKey(at(10, 0))].asr = '10:00'; // 114 min before Dhuhr: beyond any offset, corrupt
  assert.equal(L.computeState(d, at(10, 0)), null);
  assert.equal(L.computeState(null, at(10, 0)), null);
  assert.equal(L.computeState({}, at(10, 0)), null);
});

test('format12h zero-padded, no AM/PM', () => {
  assert.equal(L.format12h('05:15'), '05:15');
  assert.equal(L.format12h('14:41'), '02:41');
  assert.equal(L.format12h('00:05'), '12:05');
  assert.equal(L.format12h('12:00'), '12:00');
  assert.equal(L.format12h('bad'), '--:--');
});

test('formatCountdown HH:MM:SS ticking format', () => {
  assert.equal(L.formatCountdown(0), '00:00:00');
  assert.equal(L.formatCountdown(305), '00:05:05');
  assert.equal(L.formatCountdown(3661), '01:01:01');
});

test('splitCountdown: HH:MM main, smaller seconds, same value', () => {
  assert.deepEqual(L.splitCountdown(10 * 3600 + 18 * 60 + 39),
    { main: '10:18', seconds: '39' });
  assert.deepEqual(L.splitCountdown(300), { main: '00:05', seconds: '00' });
  assert.deepEqual(L.splitCountdown(0), { main: '00:00', seconds: '00' });
});

test('parseTimeToMinutes rejects junk', () => {
  assert.equal(L.parseTimeToMinutes('24:00'), null);
  assert.equal(L.parseTimeToMinutes('5:60'), null);
  assert.equal(L.parseTimeToMinutes('05:15 (EET)'), null); // Rust strips suffixes before storage
  assert.equal(L.parseTimeToMinutes(515), null);
});

test('fallback days are valid and target correctly at 18:18', () => {
  const now = at(18, 18, 0);
  const st = L.computeState(L.fallbackDays(now), now);
  assert.equal(st.nextKey, 'isha');
  assert.equal(L.formatCountdown(st.secondsLeft), '00:05:00');
});

test('zonedNow converts to location wall time', () => {
  // 2026-12-22T16:18:00Z = 18:18 Cairo (UTC+2) = 19:18 Makkah (UTC+3).
  const instant = new Date(Date.UTC(2026, 11, 22, 16, 18, 0));
  const cairo = L.zonedNow(instant, 'Africa/Cairo');
  assert.equal(cairo.getHours(), 18);
  assert.equal(cairo.getMinutes(), 18);
  const makkah = L.zonedNow(instant, 'Asia/Riyadh');
  assert.equal(makkah.getHours(), 19);
  assert.equal(L.dateKey(cairo), '2026-12-22');
  // Invalid zone falls back to the given date.
  assert.equal(L.zonedNow(instant, 'Not/AZone'), instant);
  assert.equal(L.zonedNow(instant, ''), instant);
});

test('reminderDue: fires only inside the 15th minute before a prayer', () => {
  const { reminderDue } = require('../src/logic.js');
  const days = { '2026-12-22': { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54', asr: '14:41', maghrib: '16:59', isha: '18:23' },
                 '2026-12-23': { fajr: '05:16', sunrise: '06:49', dhuhr: '11:55', asr: '14:42', maghrib: '17:00', isha: '18:24' } };
  // Asr 14:41 -> due at 14:26:00..14:26:59
  assert.equal(reminderDue(days, new Date(2026, 11, 22, 14, 25, 59)), null);
  const due = reminderDue(days, new Date(2026, 11, 22, 14, 26, 30));
  assert.equal(due.prayer, 'asr');
  assert.equal(due.dedupeKey, '2026-12-22:asr');
  assert.equal(reminderDue(days, new Date(2026, 11, 22, 14, 27, 0)), null); // never late
  // Sunrise never reminds: 06:33 is 15 min before sunrise, next prayer Dhuhr far away
  assert.equal(reminderDue(days, new Date(2026, 11, 22, 6, 33, 0)), null);
  // Tomorrow Fajr after Isha
  const f = reminderDue(days, new Date(2026, 11, 23, 5, 1, 0));
  assert.equal(f.prayer, 'fajr');
  assert.equal(f.dedupeKey, '2026-12-23:fajr');
  assert.equal(reminderDue(null, new Date()), null);
});

test('prayerDue: fires only inside the prayer minute, never sunrise/late', () => {
  const days = { '2026-12-22': { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54', asr: '14:41', maghrib: '16:59', isha: '18:23' } };
  assert.equal(L.prayerDue(days, new Date(2026, 11, 22, 16, 58, 59)), null);
  const due = L.prayerDue(days, new Date(2026, 11, 22, 16, 59, 30));
  assert.equal(due.prayer, 'maghrib');
  assert.equal(due.dedupeKey, '2026-12-22:maghrib');
  assert.equal(L.prayerDue(days, new Date(2026, 11, 22, 17, 0, 0)), null); // never late
  assert.equal(L.prayerDue(days, new Date(2026, 11, 22, 6, 48, 10)), null); // sunrise
  assert.equal(L.prayerDue(null, new Date()), null);
  // Fajr uses its own recording («الصلاة خير من النوم»).
  assert.equal(L.adhanKind('fajr'), 'fajr');
  for (const p of ['dhuhr', 'asr', 'maghrib', 'isha']) assert.equal(L.adhanKind(p), 'regular');
});

test('DST override: Egypt boundaries, no-DST zone, shiftDays', () => {
  const cairo = 'Africa/Cairo';
  // Winter (standard UTC+2): forcing on adds an hour, off is as-is.
  assert.equal(L.dstShiftMinutes(new Date(Date.UTC(2026, 0, 15, 12)), cairo, 'on'), 60);
  assert.equal(L.dstShiftMinutes(new Date(Date.UTC(2026, 0, 15, 12)), cairo, 'off'), 0);
  // Summer (DST UTC+3): forcing off removes an hour, on is as-is.
  assert.equal(L.dstShiftMinutes(new Date(Date.UTC(2026, 6, 15, 12)), cairo, 'on'), 0);
  assert.equal(L.dstShiftMinutes(new Date(Date.UTC(2026, 6, 15, 12)), cairo, 'off'), -60);
  // Egypt 2026 boundaries: DST starts last Friday of April (24th),
  // ends last Thursday of October (29th) — checked either side.
  assert.equal(L.dstShiftMinutes(new Date(Date.UTC(2026, 3, 23, 12)), cairo, 'on'), 60);
  assert.equal(L.dstShiftMinutes(new Date(Date.UTC(2026, 3, 25, 12)), cairo, 'on'), 0);
  assert.equal(L.dstShiftMinutes(new Date(Date.UTC(2026, 9, 28, 12)), cairo, 'off'), -60);
  assert.equal(L.dstShiftMinutes(new Date(Date.UTC(2026, 9, 30, 12)), cairo, 'off'), 0);
  assert.equal(L.dstShiftMinutes(new Date(), cairo, 'auto'), 0);
  // Zone with no DST (Asia/Riyadh): on = +1h, off = as-is.
  assert.equal(L.dstShiftMinutes(new Date(Date.UTC(2026, 6, 15, 12)), 'Asia/Riyadh', 'on'), 60);
  assert.equal(L.dstShiftMinutes(new Date(Date.UTC(2026, 6, 15, 12)), 'Asia/Riyadh', 'off'), 0);
  // shiftDays moves every time, input untouched, midnight-safe.
  const days = { '2026-12-22': { fajr: '05:15', isha: '18:23' } };
  assert.deepEqual(L.shiftDays(days, 60), { '2026-12-22': { fajr: '06:15', isha: '19:23' } });
  assert.equal(days['2026-12-22'].fajr, '05:15');
  assert.deepEqual(L.shiftDays({ '2026-12-22': { isha: '23:30' } }, 60),
    { '2026-12-23': { isha: '00:30' } });
  assert.equal(L.shiftDays(days, 0), days);
});

// ---------- round 14, medium 6: Fajr anchored by the sequence ----------
test('round14 medium6) afternoon Fajr day is today, not yesterday', () => {
  // Report scenario literally: the whole day shifted into the
  // afternoon (zone/coordinate mismatch). The old Fajr-after-
  // 12:00 rule unwrapped every event negative (-700..-480):
  // rows showed but computeState at 11:00 and prayerDue at
  // 12:20 were both null.
  const report = { fajr: '12:20', sunrise: '12:40', dhuhr: '13:00',
    asr: '14:00', maghrib: '15:00', isha: '16:00' };
  assert.deepEqual(L.dayMinutes(report),
    { fajr: 740, sunrise: 760, dhuhr: 780, asr: 840,
      maghrib: 900, isha: 960 });
  const days = { '2026-01-15': report };
  const st = L.computeState(days, new Date(2026, 0, 15, 11, 0, 0));
  assert.equal(st.nextKey, 'fajr');
  assert.equal(st.secondsLeft, 80 * 60);
  assert.equal(L.prayerDue(days, new Date(2026, 0, 15, 12, 20, 30)).prayer,
    'fajr');
  assert.equal(
    L.reminderDue(days, new Date(2026, 0, 15, 12, 5, 30)).prayer, 'fajr');
  // The sequence still distinguishes a genuine previous
  // evening: Fajr 23:10 before a morning sunrise is last night.
  assert.deepEqual(L.dayMinutes({ fajr: '23:10', sunrise: '06:00',
    dhuhr: '12:00', asr: '15:00', maghrib: '18:00', isha: '19:30' }),
  { fajr: -50, sunrise: 360, dhuhr: 720, asr: 900,
    maghrib: 1080, isha: 1170 });
  // Established placements unchanged: Lulea, second wrap,
  // Fairbanks, Reykjavik.
  assert.deepEqual(L.dayMinutes({ fajr: '23:44', sunrise: '23:30',
    dhuhr: '11:33', asr: '16:30', maghrib: '23:07', isha: '23:22' }),
  { fajr: -16, sunrise: -30, dhuhr: 693, asr: 990,
    maghrib: 1387, isha: 1402 });
  assert.deepEqual(L.dayMinutes({ fajr: '23:10', sunrise: '00:40',
    dhuhr: '08:00', asr: '14:00', maghrib: '23:50', isha: '00:20' }),
  { fajr: -50, sunrise: 40, dhuhr: 480, asr: 840,
    maghrib: 1430, isha: 1460 });
  assert.equal(L.dayMinutes({ fajr: '02:18', sunrise: '02:58',
    dhuhr: '13:53', asr: '18:48', maghrib: '00:48',
    isha: '02:18' }).isha, 1578);
  // Corrupt days still reject (validity is shift-invariant).
  assert.equal(L.dayMinutes({ fajr: '12:00', sunrise: '11:10',
    dhuhr: '10:20', asr: '09:30', maghrib: '20:00',
    isha: '20:30' }), null);
  assert.equal(L.dayMinutes({ fajr: '12:00', sunrise: '12:00',
    dhuhr: '12:00', asr: '12:00', maghrib: '12:00',
    isha: '12:00' }), null);
});

test('round14 medium6) partial day anchors by next known event', () => {
  // Afternoon partial (Maghrib unknown): today, by Dhuhr.
  assert.deepEqual(L.partialDayMinutes({ fajr: '12:20',
    sunrise: '12:40', dhuhr: '13:00', asr: '14:00', isha: '16:00' }),
  { fajr: 740, sunrise: 760, dhuhr: 780, asr: 840, isha: 960 });
  // Fajr+sunrise only: afternoon pair is today, evening Fajr
  // before a morning sunrise is last night.
  assert.deepEqual(L.partialDayMinutes(
    { fajr: '12:20', sunrise: '12:40' }), { fajr: 740, sunrise: 760 });
  assert.deepEqual(L.partialDayMinutes(
    { fajr: '23:10', sunrise: '06:00' }), { fajr: -50, sunrise: 360 });
  // First-known Maghrib by what follows: 11:00 before a known
  // Isha 12:00 is today's polar sunset; 00:04 after a known
  // Dhuhr is tonight after midnight; a lone 12:18 stays today.
  assert.deepEqual(L.partialDayMinutes(
    { maghrib: '11:00', isha: '12:00' }), { maghrib: 660, isha: 720 });
  assert.deepEqual(L.partialDayMinutes(
    { dhuhr: '12:46', maghrib: '00:04' }), { dhuhr: 766, maghrib: 1444 });
  assert.deepEqual(L.partialDayMinutes({ maghrib: '12:18' }),
    { maghrib: 738 });
  // A lone evening Fajr keeps the old contract (no next known
  // event to anchor against); Tromso partial unchanged.
  assert.deepEqual(L.partialDayMinutes({ fajr: '23:10' }), { fajr: -50 });
  assert.deepEqual(L.partialDayMinutes({ fajr: '06:14',
    sunrise: '11:29', dhuhr: '11:54', maghrib: '12:18',
    isha: '17:22' }),
  { fajr: 374, sunrise: 689, dhuhr: 714, maghrib: 738, isha: 1042 });
});

// ---------- round 14, medium 3: Ramadan polar gating ----------
test('round14 medium3) tomorrow suhoor gated by today Maghrib', () => {
  // Svalbard 2026-01-15 report shape: Fajr 07:00, Dhuhr
  // 12:07, Isha 16:55 known, Maghrib unknown. At 13:00 the
  // old ramadanState counted ~18 h to tomorrow's suhoor,
  // jumping the unknown iftar and tonight's known Isha,
  // while computeState correctly counted to Isha.
  const svalbard = {
    '2026-01-15': { fajr: '07:00', dhuhr: '12:07', isha: '16:55' },
    '2026-01-16': { fajr: '07:00', dhuhr: '12:07', maghrib: '15:00' }
  };
  const at13 = new Date(2026, 0, 15, 13, 0, 0);
  assert.equal(L.computeState(svalbard, at13).nextKey, 'isha');
  assert.equal(L.ramadanState(svalbard, at13), null,
    'no suhoor jump over an unknown iftar');
  // Mirror of the iftar gate: with today's Maghrib known
  // (and past), tomorrow's suhoor is the target again.
  const known = {
    '2026-01-15': { fajr: '07:00', dhuhr: '12:07',
      maghrib: '14:30', isha: '16:55' },
    '2026-01-16': { fajr: '07:00', dhuhr: '12:07', maghrib: '15:00' }
  };
  const rs = L.ramadanState(known, new Date(2026, 0, 15, 15, 0, 0));
  assert.equal(rs.kind, 'suhoor');
  assert.equal(rs.dateKey, '2026-01-16');
});

test('round14 medium3) known suhoor survives absent computeState', () => {
  // Report scenario (b) literally: partial day, Maghrib
  // 12:18 known and past, Isha unknown, tomorrow's Fajr
  // 06:14 more than 12 h away, now 13:00. computeState has
  // no next prayer (tomorrow does not jump an unknown
  // evening), but the Ramadan suhoor target IS known and
  // ramadanState must return it for render to paint instead
  // of dashes (app.js render wiring is the coordinator's).
  const days = {
    '2026-01-15': { fajr: '06:14', sunrise: '11:29',
      dhuhr: '11:54', maghrib: '12:18' },
    '2026-01-16': { fajr: '06:14', sunrise: '11:20',
      dhuhr: '11:54', maghrib: '12:30' }
  };
  const now = new Date(2026, 0, 15, 13, 0, 0);
  assert.equal(L.computeState(days, now), null);
  const rs = L.ramadanState(days, now);
  assert.equal(rs.kind, 'suhoor');
  assert.equal(rs.prayer, 'fajr');
  assert.equal(rs.dateKey, '2026-01-16');
  assert.equal(rs.secondsLeft, (1440 + 374 - 780) * 60);
  // Before that Maghrib, iftar today is still the target.
  const iftar = L.ramadanState(days, new Date(2026, 0, 15, 12, 0, 0));
  assert.equal(iftar.kind, 'iftar');
  assert.equal(iftar.secondsLeft, 18 * 60);
});

// ---------- round 14, small: settings banner keyboard ----------
test('round14 small) settings error banner keyboard dismissal', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const src = (f) => fs.readFileSync(
    path.join(__dirname, '..', 'src', f), 'utf8');
  // Markup: focusable from the first paint.
  assert.ok(src('settings.html').includes(
    'id="settings-error" class="settings-error" role="alert" ' +
    'tabindex="0"'));
  const banner = { id: 'settings-error', textContent: '',
    hidden: true, tabIndex: -1 };
  const navBtn = { id: 'nav-location', focused: false,
    focus() { this.focused = true; doc.activeElement = this; } };
  const docListeners = {};
  const winListeners = {};
  const doc = {
    documentElement: { lang: 'ar' },
    activeElement: null,
    getElementById: (id) => (id === 'settings-error' ? banner : null),
    querySelector: (sel) => (sel.includes('#section-nav')
      ? navBtn : null),
    addEventListener: (t, f) => { (docListeners[t] ||= []).push(f); }
  };
  banner.focus = () => { doc.activeElement = banner; };
  banner.blur = () => { doc.activeElement = null; };
  const sandbox = {
    document: doc, console,
    setTimeout: () => 1, clearTimeout: () => {}
  };
  sandbox.window = {
    addEventListener: (t, f) => { (winListeners[t] ||= []).push(f); }
  };
  vm.createContext(sandbox);
  vm.runInContext(src('settings-error.js'), sandbox);
  const key = (k, target) => {
    let prevented = false;
    (docListeners.keydown || []).forEach((f) => f({
      key: k, target: target || banner,
      preventDefault() { prevented = true; },
      stopPropagation() {}
    }));
    return prevented;
  };
  for (const k of ['Escape', 'Enter', ' ']) {
    sandbox.window.MeeqatSettingsError.show('boom');
    assert.equal(banner.hidden, false);
    assert.equal(banner.tabIndex, 0, 'banner is focusable');
    banner.focus();
    assert.equal(key(k), true, k + ' is handled');
    assert.equal(banner.hidden, true, k + ' dismisses');
    assert.equal(doc.activeElement, navBtn,
      'focus hands to the settings nav, not nowhere');
    navBtn.focused = false;
  }
  // Other keys and other targets are untouched.
  sandbox.window.MeeqatSettingsError.show('boom');
  banner.focus();
  assert.equal(key('a'), false);
  assert.equal(banner.hidden, false);
  assert.equal(key('Escape', { id: 'input-city' }), false);
  assert.equal(banner.hidden, false);
});
