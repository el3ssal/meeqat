'use strict';
// Aladhan placeholder meta coordinates (8.8888888/7.7777777
// for every city) must never reach the local engine from
// the frontend: pair-level "no coordinates" on every path
// (normalizeSettings / parseSavedLocation via parseBackup /
// makeBackup / backupSummary), city name + timezone kept.
// A proven coords identity at exactly that point is the
// user's own fix and stays, mirroring cache.rs
// is_placeholder_coords. Also pins the two formerly
// silent failures (open_settings, stop_adhan) to their
// visible message systems.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../src/settings.js');
const I = require('../src/i18n.js');

const PH = { latitude: 8.8888888, longitude: 7.7777777 };

test('normalizeSettings: placeholder pair drops, city + tz stay', () => {
  const city = S.normalizeSettings({
    ...PH, timezone: 'Africa/Cairo',
    location_label: 'Alexandria، Egypt', location_kind: 'city'
  });
  assert.equal(city.latitude, null);
  assert.equal(city.longitude, null);
  assert.equal(city.location_label, 'Alexandria، Egypt');
  assert.equal(city.timezone, 'Africa/Cairo');
  assert.equal(city.location_kind, 'city');
  // No kind at all: unproven pair is still fake meta.
  const bare = S.normalizeSettings({ ...PH });
  assert.equal(bare.latitude, null);
  assert.equal(bare.longitude, null);
  // Nested saved_location shape, same rule.
  const nested = S.normalizeSettings({
    saved_location: {
      name: 'Alexandria، Egypt',
      location: { kind: 'city', city: 'Alexandria', country: 'Egypt' },
      ...PH, timezone: 'Africa/Cairo'
    }
  });
  assert.equal(nested.latitude, null);
  assert.equal(nested.longitude, null);
  assert.equal(nested.location_label, 'Alexandria، Egypt');
  assert.equal(nested.timezone, 'Africa/Cairo');
});

test('normalizeSettings: coords identity at the point stays; near-miss stays', () => {
  const fix = S.normalizeSettings({
    ...PH, location_label: 'موقعي الحالي', location_kind: 'coords'
  });
  assert.equal(fix.latitude, PH.latitude);
  assert.equal(fix.longitude, PH.longitude);
  // Only the EXACT pair is fake: a real nearby place is real.
  const near = S.normalizeSettings({
    latitude: 8.8889, longitude: 7.7778, location_kind: 'city',
    location_label: 'Somewhere، Nigeria'
  });
  assert.equal(near.latitude, 8.8889);
  assert.equal(near.longitude, 7.7778);
  // One half alone is not the pair and is untouched here
  // (half-pair completion is guarded in app/settings-app).
  const half = S.normalizeSettings({ latitude: PH.latitude });
  assert.equal(half.latitude, PH.latitude);
  assert.equal(half.longitude, null);
});

test('parseBackup: poisoned saved city heals to identity-only', () => {
  const backup = JSON.stringify({
    app: 'meeqat', version: 1,
    location: { kind: 'city', city: 'Alexandria', country: 'Egypt' },
    settings: {
      language: 'en',
      saved_location: {
        name: 'Alexandria، Egypt',
        location: { kind: 'city', city: 'Alexandria', country: 'Egypt' },
        ...PH, timezone: 'Africa/Cairo', timezone_provisional: false
      }
    }
  });
  const back = S.parseBackup(backup);
  assert.ok(back);
  assert.equal(back.latitude, null);
  assert.equal(back.longitude, null);
  assert.equal(back.location_label, 'Alexandria، Egypt');
  assert.equal(back.location_kind, 'city');
  assert.equal(back.timezone, 'Africa/Cairo');
  // Envelope absent: the healed saved identity alone still
  // carries the city (never a silent Benha fallback).
  const noEnvelope = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    settings: {
      saved_location: {
        name: 'Alexandria، Egypt',
        location: { kind: 'city', city: 'Alexandria', country: 'Egypt' },
        ...PH, timezone: 'Africa/Cairo'
      }
    }
  }));
  assert.equal(noEnvelope.location_label, 'Alexandria، Egypt');
  assert.equal(noEnvelope.latitude, null);
  assert.equal(noEnvelope.timezone, 'Africa/Cairo');
});

test('parseBackup: identity-only saved city (null coords) parses', () => {
  const back = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    settings: {
      saved_location: {
        name: 'Alexandria، Egypt',
        location: { kind: 'city', city: 'Alexandria', country: 'Egypt' },
        latitude: null, longitude: null, timezone: 'Africa/Cairo'
      }
    }
  }));
  assert.ok(back);
  assert.equal(back.location_label, 'Alexandria، Egypt');
  assert.equal(back.latitude, null);
  assert.equal(back.timezone, 'Africa/Cairo');
  // Half a pair is a broken record: drops whole, no place.
  const half = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    settings: {
      saved_location: {
        name: 'Alexandria، Egypt',
        location: { kind: 'city', city: 'Alexandria', country: 'Egypt' },
        latitude: 31.2, longitude: null, timezone: 'Africa/Cairo'
      }
    }
  }));
  assert.equal(half.location_label, null);
});

test('makeBackup: placeholder never exported; city identity is', () => {
  const json = S.makeBackup({
    ...PH, timezone: 'Africa/Cairo',
    location_label: 'Alexandria، Egypt', location_kind: 'city'
  });
  assert.ok(!json.includes('8.8888888'), json);
  assert.ok(!json.includes('7.7777777'), json);
  const parsed = JSON.parse(json);
  assert.deepEqual(parsed.location,
    { kind: 'city', city: 'Alexandria', country: 'Egypt' });
  assert.equal(parsed.settings.saved_location.latitude, null);
  assert.equal(parsed.settings.saved_location.longitude, null);
  assert.equal(parsed.settings.saved_location.timezone, 'Africa/Cairo');
  const back = S.parseBackup(json);
  assert.equal(back.location_label, 'Alexandria، Egypt');
  assert.equal(back.timezone, 'Africa/Cairo');
  assert.equal(back.latitude, null);
});

test('backupSummary: placeholder reads as no coordinates', () => {
  const sum = S.backupSummary({
    ...PH, location_label: 'Alexandria، Egypt',
    location_kind: 'city', timezone: 'Africa/Cairo'
  });
  assert.equal(sum.latitude, null);
  assert.equal(sum.longitude, null);
  assert.equal(sum.location_label, 'Alexandria، Egypt');
  const fix = S.backupSummary({ ...PH, location_kind: 'coords' });
  assert.equal(fix.latitude, PH.latitude);
});

test('app/settings-app: payload guards + visible failures wired', () => {
  const app = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  const settings = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'settings-app.js'), 'utf8');
  // applyLoadResult/applyShell placeholder guards.
  assert.ok(app.includes('isPlaceholderPair(effectiveLat, effectiveLng)'));
  assert.ok(app.includes(
    'isPlaceholderPair(state.latitude, state.longitude)'));
  assert.ok(settings.includes(
    'S.isPlaceholderCoords(state.latitude, state.longitude)'));
  // Formerly silent failures now show a message.
  assert.ok(app.includes(
    "showStickyMessage('settingsOpenFailed', 'open-settings')"));
  assert.ok(!app.includes("invoke('open_settings').catch(function () {})"));
  assert.ok(settings.includes(
    "setSectionMessageKey('adhan', 'stopAdhanFailed')"));
  assert.ok(!settings.includes(
    "invoke('stop_adhan').catch(function () {})"));
  // Both keys exist in all six languages.
  for (const lang of I.LANGS.map((l) => l.id)) {
    assert.ok(I.STRINGS[lang].settingsOpenFailed, lang);
    assert.ok(I.STRINGS[lang].stopAdhanFailed, lang);
  }
});
