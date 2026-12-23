'use strict';
// Mirror of the Rust settings tests in src-tauri/src/cache.rs — same
// cases, same defaults, so the dev-path JS copy cannot diverge silently.
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeSettings, backupSummary } = require('../src/settings.js');

test('migration: old settings (form+scale only) default autostart/tray on', () => {
  const s = normalizeSettings({ form: 'compact', scale: 1.5 });
  assert.equal(s.form, undefined); // compact removed; legacy field ignored
  assert.equal(s.scale, 1.5);
  assert.equal(s.autostart, true);
  assert.equal(s.tray_visible, true);
  assert.equal(s.autostart_error, null);
  assert.equal(s.tray_error, null);
});

test('explicit false is respected (never re-enabled by normalization)', () => {
  const s = normalizeSettings({ scale: 1, autostart: false, tray_visible: false });
  assert.equal(s.autostart, false);
  assert.equal(s.tray_visible, false);
});

test('corrupt / partial input falls back to defaults', () => {
  for (const raw of [null, undefined, 'junk', 42, {}]) {
    const s = normalizeSettings(raw);
    assert.equal(s.scale, 1);
    assert.equal(s.autostart, true);
    assert.equal(s.tray_visible, true);
  }
  const s = normalizeSettings({ form: 'bogus', scale: 99 });
  assert.equal(s.scale, 2.5);
  assert.equal(normalizeSettings({ scale: NaN }).scale, 1);
});

test('mixed-valid: explicit opt-out survives a corrupt sibling field', () => {
  const s = normalizeSettings({ autostart: false, tray_visible: false, scale: 'big', form: 'compact' });
  assert.equal(s.autostart, false);
  assert.equal(s.tray_visible, false);
  assert.equal(s.scale, 1);
});

test('error strings pass through, empty/non-string become null', () => {
  const s = normalizeSettings({ autostart_error: 'registry denied', tray_error: '' });
  assert.equal(s.autostart_error, 'registry denied');
  assert.equal(s.tray_error, null);
});

test('reminder default off, asr school default standard (Egypt)', () => {
  const s = normalizeSettings({});
  assert.equal(s.reminder_enabled, false);
  assert.equal(s.asr_school, 0);
  const on = normalizeSettings({ reminder_enabled: true, asr_school: 1 });
  assert.equal(on.reminder_enabled, true);
  assert.equal(on.asr_school, 1);
  const junk = normalizeSettings({ reminder_enabled: 'yes', asr_school: 7 });
  assert.equal(junk.reminder_enabled, false);
  assert.equal(junk.asr_school, 0);
});

test('adhan + prayer notification default on, reminder off, DST auto', () => {
  const s = normalizeSettings({});
  assert.equal(s.adhan_enabled, true);
  assert.deepEqual(s.adhan_prayers,
    { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true });
  assert.equal(s.adhan_volume, 0.8);
  assert.equal(s.prayer_notification_enabled, true);
  assert.equal(s.dst_mode, 'auto');
  const off = normalizeSettings({
    adhan_enabled: false, adhan_prayers: { fajr: false },
    adhan_volume: 5, prayer_notification_enabled: false, dst_mode: 'off'
  });
  assert.equal(off.adhan_enabled, false);
  assert.equal(off.adhan_prayers.fajr, false); // Fajr toggle separate
  assert.equal(off.adhan_prayers.isha, true);
  assert.equal(off.adhan_volume, 1);
  assert.equal(off.prayer_notification_enabled, false);
  assert.equal(off.dst_mode, 'off');
  assert.equal(normalizeSettings({ dst_mode: 'junk' }).dst_mode, 'auto');
  // Round 12: a present wrong-typed volume reads as 0, never
  // the loud default (only a missing field defaults to 0.8).
  assert.equal(normalizeSettings({ adhan_volume: 'loud' }).adhan_volume, 0);
});

test('round 12: wrong-typed default-true fields read as the safe side', () => {
  // Same input as the Rust parse_settings regression test in
  // cache.rs: "false"/0/null must never re-activate a feature.
  const s = normalizeSettings({
    autostart: 'false', tray_visible: 0, adhan_enabled: null,
    prayer_notification_enabled: 'false', update_auto_check: 'false',
    adhan_prayers: { fajr: 'false', dhuhr: 0 },
    shortcut_toggle: false, shortcut_stop: 123, adhan_volume: '0'
  });
  assert.equal(s.autostart, false);
  assert.equal(s.tray_visible, false);
  assert.equal(s.adhan_enabled, false);
  assert.equal(s.prayer_notification_enabled, false);
  assert.equal(s.update_auto_check, false);
  assert.equal(s.adhan_prayers.fajr, false);
  assert.equal(s.adhan_prayers.dhuhr, false);
  // Missing prayer fields keep the migration default.
  assert.equal(s.adhan_prayers.asr, true);
  // Wrong-typed shortcuts disable, never resurrect the default.
  assert.equal(s.shortcut_toggle, '');
  assert.equal(s.shortcut_stop, '');
  assert.equal(s.adhan_volume, 0);
  // Missing everything: defaults stand, shortcuts included.
  const d = normalizeSettings({});
  assert.equal(d.autostart, true);
  assert.equal(d.tray_visible, true);
  assert.equal(d.adhan_enabled, true);
  assert.equal(d.adhan_prayers.fajr, true);
  assert.equal(d.prayer_notification_enabled, true);
  assert.equal(d.update_auto_check, true);
  assert.notEqual(d.shortcut_toggle, '');
  assert.notEqual(d.shortcut_stop, '');
  assert.equal(d.adhan_volume, 0.8);
  // Explicit bools are honoured both ways.
  const b = normalizeSettings({
    autostart: true, tray_visible: true, adhan_enabled: true,
    prayer_notification_enabled: true, update_auto_check: true,
    adhan_prayers: { fajr: true, isha: false }
  });
  assert.equal(b.autostart, true);
  assert.equal(b.adhan_prayers.fajr, true);
  assert.equal(b.adhan_prayers.isha, false);
  // A present wrong-typed adhan_prayers object reads as all
  // false, exactly like Rust parse_adhan_prayers.
  for (const bad of ['false', null, 0, []]) {
    assert.deepEqual(normalizeSettings({ adhan_prayers: bad }).adhan_prayers,
      { fajr: false, dhuhr: false, asr: false, maghrib: false, isha: false });
  }
  // Null shortcut/volume are present values, not absences.
  const n = normalizeSettings({
    shortcut_toggle: null, shortcut_stop: null, adhan_volume: null
  });
  assert.equal(n.shortcut_toggle, '');
  assert.equal(n.shortcut_stop, '');
  assert.equal(n.adhan_volume, 0);
  assert.equal(normalizeSettings({ adhan_volume: NaN }).adhan_volume, 0);
  // The confirmation summary reads the same safe side.
  const sum = backupSummary({
    autostart: 'false', adhan_prayers: 'false',
    shortcut_toggle: 123, adhan_volume: 'loud'
  });
  assert.equal(sum.autostart, false);
  assert.deepEqual(sum.adhan_prayers, []);
  assert.equal(sum.shortcut_toggle, '');
  assert.equal(sum.adhan_volume, 0);
});
