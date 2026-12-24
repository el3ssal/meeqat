'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const I = require('../src/i18n.js');

// Keys are iterated dynamically from the Arabic table, so adding a
// string key later only requires translating it in every language —
// this test stays valid without edits.
const LANG_IDS = I.LANGS.map((l) => l.id);

test('LANGS metadata: six languages with labels and directions', () => {
  assert.deepStrictEqual(I.LANGS, [
    { id: 'ar', label: 'العربية', dir: 'rtl' },
    { id: 'en', label: 'English', dir: 'ltr' },
    { id: 'ur', label: 'اردو', dir: 'rtl' },
    { id: 'id', label: 'Bahasa Indonesia', dir: 'ltr' },
    { id: 'tr', label: 'Türkçe', dir: 'ltr' },
    { id: 'fr', label: 'Français', dir: 'ltr' }
  ]);
});

test('STRINGS: every language has exactly the Arabic key set, non-empty', () => {
  const arKeys = Object.keys(I.STRINGS.ar).sort();
  assert.ok(arKeys.length > 0);
  for (const lang of LANG_IDS) {
    assert.ok(I.STRINGS[lang], 'missing STRINGS.' + lang);
    assert.deepStrictEqual(Object.keys(I.STRINGS[lang]).sort(), arKeys,
      'key set mismatch for ' + lang);
    for (const k of arKeys) {
      assert.strictEqual(typeof I.STRINGS[lang][k], 'string', lang + '.' + k);
      assert.ok(I.STRINGS[lang][k].trim().length > 0, lang + '.' + k + ' empty');
    }
  }
  // No stray languages beyond LANGS.
  assert.deepStrictEqual(Object.keys(I.STRINGS).sort(), LANG_IDS.slice().sort());
});

test('NAMES: prayer names complete in every language', () => {
  const prayers = Object.keys(I.NAMES.ar).sort();
  assert.deepStrictEqual(prayers,
    ['asr', 'dhuhr', 'fajr', 'isha', 'maghrib', 'sunrise']);
  for (const lang of LANG_IDS) {
    assert.ok(I.NAMES[lang], 'missing NAMES.' + lang);
    assert.deepStrictEqual(Object.keys(I.NAMES[lang]).sort(), prayers,
      'NAMES mismatch for ' + lang);
    for (const p of prayers) {
      assert.ok(I.NAMES[lang][p] && I.NAMES[lang][p].trim(), lang + '.' + p);
    }
  }
});

test('METHODS/MUEZZINS: label in every language, ids untouched', () => {
  for (const m of I.METHODS) {
    assert.strictEqual(typeof m.id, 'number');
    for (const lang of LANG_IDS) {
      assert.ok(m.labels && m.labels[lang] && m.labels[lang].trim(),
        'method ' + m.id + ' missing ' + lang + ' label');
      // Flat fields exist for every language except id, which would
      // overwrite the numeric method id; Indonesian lives in labels.
      if (lang !== 'id') assert.strictEqual(m[lang], m.labels[lang]);
    }
  }
  for (const m of I.MUEZZINS) {
    assert.strictEqual(typeof m.id, 'string');
    for (const lang of LANG_IDS) {
      assert.ok(m.labels && m.labels[lang] && m.labels[lang].trim(),
        'muezzin ' + m.id + ' missing ' + lang + ' label');
      if (lang !== 'id') assert.strictEqual(m[lang], m.labels[lang]);
    }
  }
});

test('t(): per-language lookup with Arabic fallback', () => {
  for (const lang of LANG_IDS) {
    for (const k of Object.keys(I.STRINGS.ar)) {
      assert.strictEqual(I.t(lang, k), I.STRINGS[lang][k], lang + '.' + k);
    }
  }
  assert.strictEqual(I.t('xx', 'settings'), I.STRINGS.ar.settings);
  assert.strictEqual(I.t('ur', 'no-such-key'), 'no-such-key');
});

test('hijriDate: formats in every language, unknown falls back', () => {
  const d = new Date(2026, 11, 22);
  for (const lang of LANG_IDS.concat(['xx'])) {
    const out = I.hijriDate(d, lang, 0);
    assert.strictEqual(typeof out, 'string');
    assert.ok(out.length > 0, 'hijriDate empty for ' + lang);
  }
});
