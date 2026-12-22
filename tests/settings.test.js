'use strict';
// Mirror of the Rust settings tests in src-tauri/src/cache.rs — same
// cases, same defaults, so the dev-path JS copy cannot diverge silently.
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeSettings } = require('../src/settings.js');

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
  assert.equal(s.scale, 2);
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
