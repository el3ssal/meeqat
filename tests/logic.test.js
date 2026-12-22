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
  d[L.dateKey(at(10, 0))].asr = '11:00'; // before Dhuhr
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
