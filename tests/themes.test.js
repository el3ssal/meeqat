'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const S = require('../src/settings.js');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('amoled is a real theme for widget and settings', () => {
  const n = S.normalizeSettings({ theme: 'amoled', settings_theme: 'amoled' });
  assert.equal(n.theme, 'amoled');
  assert.equal(n.settings_theme, 'amoled');
  const mixed = S.normalizeSettings({ theme: 'amoled', settings_theme: 'light' });
  assert.equal(mixed.theme, 'amoled');
  assert.equal(mixed.settings_theme, 'light');
});

test('pre-split record migrates: old theme becomes both', () => {
  for (const old of ['dark', 'light']) {
    const n = S.normalizeSettings({ theme: old });
    assert.equal(n.theme, old);
    assert.equal(n.settings_theme, old);
  }
  // Garbage values fall back without breaking the pair.
  const bad = S.normalizeSettings({ theme: 'neon', settings_theme: 42 });
  assert.equal(bad.theme, 'dark');
  assert.equal(bad.settings_theme, 'dark');
  const badSettings = S.normalizeSettings({ theme: 'light', settings_theme: 'x' });
  assert.equal(badSettings.settings_theme, 'light');
});

test('backup round-trip keeps both themes; old backup migrates', () => {
  const backup = S.makeBackup({ theme: 'amoled', settings_theme: 'light' });
  const parsed = S.parseBackup(backup);
  assert.equal(parsed.theme, 'amoled');
  assert.equal(parsed.settings_theme, 'light');
  const sum = S.backupSummary(parsed);
  assert.equal(sum.theme, 'amoled');
  assert.equal(sum.settings_theme, 'light');

  const oldBackup = JSON.stringify({
    app: 'meeqat', version: 1,
    settings: { theme: 'light', language: 'ar' }
  });
  const migrated = S.parseBackup(oldBackup);
  assert.equal(migrated.theme, 'light');
  assert.equal(migrated.settings_theme, 'light');
});

test('amoled CSS is true black in widget and settings', () => {
  const widget = read('src/styles.css');
  const settings = read('src/settings.css');
  assert.match(widget, /body\[data-theme="amoled"\] \{[^}]*--bg: #000000;/s);
  assert.match(settings, /body\[data-theme="amoled"\] \{[^}]*--bg: #000000;/s);
  assert.match(settings, /body\[data-theme="amoled"\] \{[^}]*--sidebar-bg: #000000;/s);
});

test('settings window applies settings_theme, widget applies theme', () => {
  const settingsApp = read('src/settings-app.js');
  assert.match(settingsApp, /document\.body\.dataset\.theme = state\.shell\.settings_theme;/);
  assert.match(settingsApp, /settingsTheme: state\.shell\.settings_theme/);
  assert.match(settingsApp, /sel-settings-theme/);
  const app = read('src/app.js');
  assert.match(app, /document\.body\.dataset\.theme = state\.shell\.theme;/);
});

test('dropdowns open only from the select, never the adjacent text', () => {
  const html = read('src/settings.html');
  // No <label> wraps a <select> anywhere.
  assert.doesNotMatch(html, /<label[^>]*>(?:(?!<\/label>)[\s\S])*<select/);
  // Every select sits in a select-row div and carries an
  // accessible name key instead of a wrapping label.
  const selects = [...html.matchAll(/<select id="([^"]+)"([^>]*)>/g)];
  assert.ok(selects.length >= 11, `selects: ${selects.length}`);
  for (const [, id, attrs] of selects) {
    assert.match(attrs, /data-i18n-aria="/, `${id} needs aria label key`);
    const before = html.slice(0, html.indexOf(`id="${id}"`));
    assert.ok(before.lastIndexOf('row select-row') > before.lastIndexOf('<label'),
      `${id} must be in a select-row, not a label`);
  }
  const css = read('src/settings.css');
  assert.match(css, /\.row\.select-row \{ cursor: default; \}/);
});

test('theme labels exist in all six languages', () => {
  const i18n = read('src/i18n.js');
  for (const key of ['themeWidget', 'themeSettings', 'themeAmoled']) {
    assert.equal((i18n.match(new RegExp(key + ':', 'g')) || []).length, 6, key);
  }
});
