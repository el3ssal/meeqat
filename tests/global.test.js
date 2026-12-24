'use strict';
const test = require('node:test');
const assert = require('node:assert');
const L = require('../src/logic.js');
const I = require('../src/i18n.js');
const S = require('../src/settings.js');

test('method ids verified set, Egypt default, auto by country', () => {
  assert.deepStrictEqual(I.METHOD_IDS.slice().sort((a, b) => a - b),
    [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
  assert.strictEqual(I.methodForCountry('Egypt'), 5);
  assert.strictEqual(I.methodForCountry('مصر'), 5);
  assert.strictEqual(I.methodForCountry('Saudi Arabia'), 4);
  assert.strictEqual(I.methodForCountry('United States'), 2);
  assert.strictEqual(I.methodForCountry('Canada'), 2);
  assert.strictEqual(I.methodForCountry('Turkey'), 13);
  assert.strictEqual(I.methodForCountry('Indonesia'), 20);
  assert.strictEqual(I.methodForCountry('Germany'), 3); // MWL fallback
  assert.strictEqual(I.methodForTimezone('Africa/Cairo'), 5);
  assert.strictEqual(I.methodForTimezone('America/New_York'), 2);
  assert.strictEqual(I.methodForTimezone('Asia/Jakarta'), 20);
  assert.strictEqual(I.methodForTimezone('Europe/Berlin'), 3);
});

test('i18n completeness: same keys ar/en, prayer names', () => {
  assert.deepStrictEqual(Object.keys(I.STRINGS.ar).sort(),
    Object.keys(I.STRINGS.en).sort());
  for (const k of Object.keys(I.STRINGS.ar)) {
    assert.ok(I.STRINGS.ar[k] && I.STRINGS.en[k], k);
  }
  assert.strictEqual(I.NAMES.en.fajr, 'Fajr');
  assert.strictEqual(I.NAMES.en.isha, 'Isha');
  assert.strictEqual(I.t('en', 'untilAdhan'), 'until the adhan');
  I.METHODS.forEach(m => assert.ok(m.ar && m.en, String(m.id)));
});

test('offsets shift per prayer, cross midnight, input untouched', () => {
  const days = { '2026-12-22': { fajr: '00:10', sunrise: '06:48', dhuhr: '11:54', asr: '14:41', maghrib: '16:59', isha: '23:55' } };
  const out = L.applyOffsets(days, { fajr: -20, isha: 10, asr: 2 });
  assert.strictEqual(out['2026-12-21'].fajr, '23:50');
  assert.strictEqual(out['2026-12-23'].isha, '00:05');
  assert.strictEqual(out['2026-12-22'].asr, '14:43');
  assert.strictEqual(days['2026-12-22'].asr, '14:41');
  assert.strictEqual(L.applyOffsets(days, { fajr: 0 }), days);
});

test('hijri adjust shifts by a day, both languages', () => {
  const d = new Date(2026, 11, 22, 12);
  const base = I.hijriDate(d, 'en', 0);
  const plus = I.hijriDate(d, 'en', 1);
  const minus = I.hijriDate(d, 'en', -1);
  assert.ok(base && plus && minus);
  assert.notStrictEqual(base, plus);
  assert.notStrictEqual(base, minus);
  assert.ok(I.hijriDate(d, 'ar', 0).length > 0);
});

test('settings global defaults + clamps', () => {
  const s = S.normalizeSettings({});
  assert.strictEqual(s.calc_method, null);
  assert.strictEqual(s.language, 'ar');
  assert.strictEqual(s.theme, 'dark');
  assert.strictEqual(s.font_scale, 1);
  assert.strictEqual(s.hijri_adjust, 0);
  assert.deepStrictEqual(s.offsets,
    { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 });
  const c = S.normalizeSettings({ language: 'en', theme: 'light',
    font_scale: 9, hijri_adjust: 5, calc_method: 4,
    offsets: { fajr: 99, isha: -99 } });
  assert.strictEqual(c.language, 'en');
  assert.strictEqual(c.font_scale, 1.3);
  assert.strictEqual(c.hijri_adjust, 0);
  assert.strictEqual(c.calc_method, 4);
  assert.strictEqual(c.offsets.fajr, 30);
  assert.strictEqual(c.offsets.isha, -30);
});
