const test = require('node:test');
const assert = require('node:assert');
const L = require('../src/logic.js');
const S = require('../src/settings.js');

test('ramadan auto/on/off + hijri month', () => {
  // 18 Feb 2026 ≈ 1 Ramadan 1447 (Intl islamic)
  const ramadan = new Date(2026, 1, 20, 12);
  assert.equal(L.hijriMonth(ramadan, 0), 9);
  assert.equal(L.isRamadan(ramadan, 'auto', 0), true);
  assert.equal(L.isRamadan(new Date(2026, 11, 22, 12), 'auto', 0), false);
  assert.equal(L.isRamadan(new Date(2026, 11, 22, 12), 'on', 0), true);
  assert.equal(L.isRamadan(ramadan, 'off', 0), false);
});

test('ramadanState iftar/suhoor targets', () => {
  const days = {
    '2026-02-20': { fajr: '05:00', sunrise: '06:30', dhuhr: '12:00', asr: '15:00', maghrib: '17:50', isha: '19:10' },
    '2026-02-21': { fajr: '04:59', sunrise: '06:29', dhuhr: '12:00', asr: '15:00', maghrib: '17:51', isha: '19:11' }
  };
  assert.equal(L.ramadanState(days, new Date(2026, 1, 20, 16, 50, 0)).kind, 'iftar');
  assert.equal(L.ramadanState(days, new Date(2026, 1, 20, 16, 50, 0)).secondsLeft, 3600);
  assert.equal(L.ramadanState(days, new Date(2026, 1, 20, 20, 0, 0)).kind, 'suhoor');
  assert.equal(L.ramadanState(days, new Date(2026, 1, 20, 4, 0, 0)).kind, 'suhoor');
});

test('backup envelope validation + roundtrip', () => {
  const json = S.makeBackup(S.normalizeSettings({ language: 'ur', ramadan_mode: 'on' }));
  const back = S.parseBackup(json);
  assert.equal(back.language, 'ur');
  assert.equal(back.ramadan_mode, 'on');
  assert.equal(S.parseBackup('{"app":"other","version":1,"settings":{}}'), null);
  assert.equal(S.parseBackup('{"app":"meeqat","version":99,"settings":{}}'), null);
  assert.equal(S.parseBackup('not json'), null);
  assert.equal(S.parseBackup('{"app":"meeqat","version":1,"settings":42}'), null);
});

test('new settings defaults', () => {
  const n = S.normalizeSettings({});
  assert.equal(n.ramadan_mode, 'auto');
  assert.equal(n.ramadan_reminder, false);
  assert.equal(n.high_lat_rule, 'angle');
  assert.equal(n.shortcut_toggle, 'Ctrl+Alt+M');
  assert.equal(n.shortcut_stop, 'Ctrl+Alt+S');
  assert.equal(n.update_auto_check, true);
  assert.equal(S.normalizeSettings({ language: 'fr' }).language, 'fr');
  assert.equal(S.normalizeSettings({ language: 'xx' }).language, 'ar');
});

test('tracking stats: today, streak, percentages', () => {
  const full = { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true };
  const data = {
    '2026-12-20': full, '2026-12-21': full,
    '2026-12-22': { fajr: true, dhuhr: true, asr: false, maghrib: false, isha: false }
  };
  const st = L.trackingStats(data, new Date(2026, 11, 22, 18));
  assert.equal(st.today, 2);
  assert.equal(st.streak, 2); // today incomplete -> streak ends yesterday
  // % windows cover completed days only: today (in progress) is in
  // neither numerator nor denominator — 10 done over the previous
  // 7 days, not 12/35 including today's partial count.
  assert.equal(st.last7, Math.round(10 / 35 * 100));
  data['2026-12-22'] = full;
  assert.equal(L.trackingStats(data, new Date(2026, 11, 22, 18)).streak, 3);
  assert.deepEqual(L.trackingStats({}, new Date(2026, 11, 22)),
    { today: 0, streak: 0, last7: 0, last30: 0 });
  const n = S.normalizeSettings({});
  assert.equal(n.tracking_enabled, false);
  assert.equal(n.monitor_name, null);
});
