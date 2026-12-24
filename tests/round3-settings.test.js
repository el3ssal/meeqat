'use strict';
// Round 3 settings batch (audit 2026-12-23, items 5/12/14 + small):
// Muscat/Bahrain TZ mirror, location label/kind i18n, export/import
// flush, stored-invalid shortcut not blocking its section,
// global-hotkey parity, 1 MB parseBackup + summary mirror,
// checkUpdates/update-status language, select/sync races, armed
// import surviving applyLanguage with an expiry timer, city/country
// labels + visible focus, dead i18n keys removed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../src/settings.js');
const I = require('../src/i18n.js');

const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');

test('item 5: Asia/Muscat and Asia/Bahrain mirror to Gulf method 8', () => {
  assert.equal(I.countryForTimezone('Asia/Muscat'), 'oman');
  assert.equal(I.countryForTimezone('Asia/Bahrain'), 'bahrain');
  assert.equal(I.methodForTimezone('Asia/Muscat'), 8);
  assert.equal(I.methodForTimezone('Asia/Bahrain'), 8);
  assert.equal(I.methodForCountry('Oman'), 8);
  assert.equal(I.methodForCountry('Bahrain'), 8);
});

test('shortcut parity: aliases normalize to global-hotkey text', () => {
  const cases = {
    'Win+Alt+M': 'Alt+Super+M',
    'Windows+Alt+M': 'Alt+Super+M',
    'Meta+Alt+M': 'Alt+Super+M',
    'Ctrl+Alt+Return': 'Ctrl+Alt+Enter',
    'Ctrl+Alt+Ins': 'Ctrl+Alt+Insert',
    'Ctrl+Alt+PgUp': 'Ctrl+Alt+PageUp',
    'Ctrl+Alt+PgDn': 'Ctrl+Alt+PageDown',
    'Ctrl+Alt+MediaNext': 'Ctrl+Alt+MediaTrackNext',
    'Ctrl+Alt+MediaPrevious': 'Ctrl+Alt+MediaTrackPrevious',
    'Ctrl+Alt+NumpadEqual': 'Ctrl+Alt+NumpadEqual',
    'Ctrl+Alt+Num0': 'Ctrl+Alt+Numpad0',
    'Ctrl+Alt+Num9': 'Ctrl+Alt+Numpad9',
    'Ctrl+Alt+NumEnter': 'Ctrl+Alt+NumpadEnter',
    'Ctrl+Alt+F24': 'Ctrl+Alt+F24',
    'CmdOrCtrl+Alt+M': 'CmdOrCtrl+Alt+M',
    'Option+Command+Space': 'Alt+Super+Space',
    '': ''
  };
  for (const [raw, want] of Object.entries(cases)) {
    assert.equal(S.validateShortcut(raw), null, raw);
    assert.equal(S.normalizeShortcutText(raw), want, raw);
  }
  // CmdOrCtrl keeps its platform meaning on macOS too.
  assert.equal(S.normalizeShortcutText('CmdOrCtrl+Alt+M', { mac: true }),
    'CmdOrCtrl+Alt+M');
});

test('shortcut parity: no global-hotkey Code means refused here', () => {
  for (const raw of ['Ctrl+Alt+ContextMenu', 'Ctrl+Alt+Menu',
    'Ctrl+Alt+F25', 'Ctrl+Alt+F35', 'Ctrl+Alt+Foo']) {
    assert.equal(S.validateShortcut(raw), 'unknownkey', raw);
    assert.equal(S.normalizeShortcutText(raw), null, raw);
  }
  // Ctrl+Alt+Delete stays refused (canonicalizes to the OS combo).
  assert.equal(S.validateShortcut('Ctrl+Alt+Del'), 'dangerous');
  assert.equal(S.normalizeShortcutText('Ctrl+Alt+Del'), 'Ctrl+Alt+Delete');
  // Essential keys: Ctrl OR Super without Alt, as Rust refuses.
  assert.equal(S.validateShortcut('Ctrl+Super+C'), 'dangerous');
  assert.equal(S.validateShortcut('Super+Shift+V'), 'dangerous');
  assert.equal(S.validateShortcut('Super+Alt+C'), null);
  // Duplicate detection sees through aliases.
  assert.equal(S.validateShortcuts('Win+Alt+M', 'Super+Alt+M'), 'duplicate');
  assert.equal(S.validateShortcuts('Ctrl+Alt+Num0', 'Ctrl+Alt+Numpad0'),
    'duplicate');
  assert.equal(S.validateShortcuts('Ctrl+Alt+MediaNext',
    'Ctrl+Alt+MediaTrackNext'), 'duplicate');
});

test('round 20: F01-F09 normalize to F1-F9 (global-hotkey parity)', () => {
  // Zero-padded F-keys are the same key global-hotkey parses as
  // F1..F9: valid where F1..F9 are valid, sent unpadded, and a
  // duplicate of the unpadded form. (Ctrl+Shift here because
  // Ctrl+Alt+F1..F12 is the dangerous TTY combo, pinned below.)
  for (let n = 1; n <= 9; n++) {
    const raw = 'Ctrl+Shift+F0' + n;
    assert.equal(S.validateShortcut(raw), null, raw);
    assert.equal(S.normalizeShortcutText(raw), 'Ctrl+Shift+F' + n, raw);
  }
  assert.equal(S.validateShortcuts('Ctrl+Shift+F1', 'Ctrl+Shift+F01'),
    'duplicate');
  assert.equal(S.validateShortcuts('Ctrl+Shift+F09', 'Ctrl+Shift+F9'),
    'duplicate');
  // The padded form no longer slips past the dangerous rule:
  // Ctrl+Alt+F01 is refused exactly like Ctrl+Alt+F1 (TTY
  // switching, Rust mirror), while its normalized text is the
  // F1 global-hotkey accepts.
  assert.equal(S.validateShortcut('Ctrl+Alt+F01'), 'dangerous');
  assert.equal(S.validateShortcut('Ctrl+Alt+F1'), 'dangerous');
  assert.equal(S.normalizeShortcutText('Ctrl+Alt+F01'), 'Ctrl+Alt+F1');
  assert.equal(S.canonicalShortcut('Ctrl+Alt+F01'),
    S.canonicalShortcut('Ctrl+Alt+F1'));
  // Controls unchanged: two-digit F-keys pass as before, and
  // F0/F00/F25+ stay unknownkey and are never sent to Rust.
  assert.equal(S.validateShortcut('Ctrl+Shift+F10'), null);
  assert.equal(S.normalizeShortcutText('Ctrl+Shift+F10'), 'Ctrl+Shift+F10');
  assert.equal(S.validateShortcut('Ctrl+Alt+F24'), null);
  assert.equal(S.normalizeShortcutText('Ctrl+Alt+F24'), 'Ctrl+Alt+F24');
  for (const raw of ['Ctrl+Shift+F0', 'Ctrl+Shift+F00',
    'Ctrl+Shift+F25', 'Ctrl+Alt+F25']) {
    assert.equal(S.validateShortcut(raw), 'unknownkey', raw);
    assert.equal(S.normalizeShortcutText(raw), null, raw);
  }
});

test('parseBackup: 1 MB cap like Rust, byte-measured', () => {
  assert.equal(S.MAX_BACKUP_BYTES, 1000000);
  const pad = (n) => JSON.stringify({
    app: 'meeqat', version: 1, settings: { language: 'en' }, pad: 'x'.repeat(n)
  });
  // ~500 KB backup (old 200 KB cap rejected Meeqat's own exports).
  assert.ok(S.parseBackup(pad(500000)));
  assert.equal(S.parseBackup(pad(1000001)), null);
  // Arabic text: byte length crosses 1 MB before string length does.
  const arabic = JSON.stringify({
    app: 'meeqat', version: 1, settings: {}, pad: 'م'.repeat(600000)
  });
  assert.ok(arabic.length < 1000000);
  assert.equal(S.parseBackup(arabic), null);
});

test('parseBackup: envelope location + saved_location are absorbed', () => {
  const city = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1, settings: {},
    location: { kind: 'city', city: 'Muscat', country: 'Oman' }
  }));
  assert.equal(city.location_label, 'Muscat، Oman');
  assert.equal(city.location_kind, 'city');
  const coords = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    settings: {
      saved_location: {
        name: 'موقعي الحالي',
        location: { kind: 'coords', latitude: 23.588, longitude: 58.3829 },
        latitude: 23.588, longitude: 58.3829, timezone: 'Asia/Muscat'
      }
    }
  }));
  assert.equal(coords.location_kind, 'coords');
  assert.equal(coords.latitude, 23.588);
  assert.equal(coords.timezone, 'Asia/Muscat');
});

test('backupSummary mirrors the Rust import_summary field set', () => {
  const sum = S.backupSummary(S.normalizeSettings({
    autostart: false, tray_visible: false, language: 'fr',
    shortcut_toggle: '', shortcut_stop: 'Ctrl+Alt+S',
    latitude: 26.2285, longitude: 50.586, timezone: 'Asia/Bahrain',
    location_label: 'موقعي الحالي', location_kind: 'coords', scale: 1.4,
    tracking_enabled: true,
    tracking: { '2026-12-20': {}, '2026-12-21': {} },
    adhan_prayers: { fajr: false }, muezzin: 'makkah', adhan_volume: 0.5,
    reminder_enabled: true, offsets: { fajr: 2, isha: -1 },
    calc_method: 8, asr_school: 1, high_lat_rule: 'seventh',
    theme: 'light', font_scale: 1.1, hijri_adjust: 1,
    monitor_name: 'DP-1', ramadan_mode: 'on', ramadan_reminder: true,
    dst_mode: 'off', update_auto_check: false,
    reminder_last: 'r', adhan_last: 'a', prayer_notification_last: 'p'
  }));
  assert.deepEqual(
    [sum.autostart, sum.tray_visible, sum.language, sum.scale],
    [false, false, 'fr', 1.4]);
  assert.equal(sum.location_kind, 'coords');
  assert.equal(sum.latitude, 26.2285);
  assert.equal(sum.tracking_days, 2);
  assert.deepEqual(sum.adhan_prayers, ['dhuhr', 'asr', 'maghrib', 'isha']);
  assert.equal(sum.muezzin, 'makkah');
  assert.equal(sum.offsets.fajr, 2);
  assert.equal(sum.offsets.isha, -1);
  assert.deepEqual(
    [sum.calc_method, sum.asr_school, sum.high_lat_rule, sum.theme],
    [8, 1, 'seventh', 'light']);
  assert.deepEqual(
    [sum.monitor_name, sum.ramadan_mode, sum.dst_mode,
     sum.update_auto_check, sum.reminder_last, sum.adhan_last,
     sum.prayer_notification_last],
    ['DP-1', 'on', 'off', false, 'r', 'a', 'p']);
});

test('debounce flush returns the save result for awaiting', async () => {
  let timerFn = null;
  const timers = { set: (fn) => { timerFn = fn; return 1; }, clear: () => {} };
  const calls = [];
  const d = S.debounce((x) => { calls.push(x); return Promise.resolve(x); },
    300, timers);
  d('a'); d('b');
  assert.equal(await d.flush(), 'b');
  assert.deepEqual(calls, ['b']);
  assert.equal(d.flush(), undefined); // nothing pending
  assert.ok(timerFn);
});

test('item 12: location labels come from i18n keys in all languages', () => {
  for (const lang of I.LANGS.map((l) => l.id)) {
    assert.ok(I.STRINGS[lang].currentPlace, lang);
    assert.ok(I.STRINGS[lang].benhaEgypt, lang);
  }
  assert.notEqual(I.t('en', 'currentPlace'), 'موقعي الحالي');
  assert.notEqual(I.t('en', 'benhaEgypt'), 'بنها، مصر');
  const app = src('settings-app.js');
  assert.ok(app.includes("t('currentPlace')"));
  assert.ok(app.includes("t('benhaEgypt')"));
  assert.ok(app.includes("state.locationKind === 'coords'"));
  // No fixed-Arabic initial label presented as current.
  assert.ok(!app.includes("locationLabel: 'بنها، مصر'"));
  // Import refreshes the location from Rust, not shell alone.
  assert.ok(app.includes('refreshLocationState();'));
  assert.ok(app.includes("invoke('load_state'"));
});

test('item 14: export/import flush and await pending saves', () => {
  const app = src('settings-app.js');
  assert.ok(app.includes('return Promise.all(inFlightSaves.slice())'));
  const exportAt = app.indexOf("el['btn-export-settings']");
  const flushAt = app.indexOf('flushPendingSaves().then', exportAt);
  const invokeAt = app.indexOf("invoke('export_settings')", exportAt);
  assert.ok(flushAt > exportAt && flushAt < invokeAt);
  const importAt = app.indexOf("el['btn-import-settings']");
  const importInvokeAt = app.indexOf("invoke('import_settings')", importAt);
  assert.ok(app.indexOf('flushPendingSaves().then', importAt) < importInvokeAt);
});

test('item 14: stored-invalid shortcut cannot block its section', () => {
  const app = src('settings-app.js');
  // Sendable falls back stored-valid, else disabled — never the
  // invalid stored text Rust would refuse before saving anything.
  assert.ok(app.includes('function sendable(typed, stored)'));
  assert.ok(app.includes('S.normalizeShortcutText(typed, opts)'));
  assert.ok(app.includes("{ shortcutToggle: '', shortcutStop: '' }"));
  // Iftar-reminder permission refusal retries without the reminder.
  assert.ok(app.includes("code === 'permission_denied'"));
  assert.ok(app.includes("{ ramadanReminder: false }"));
});

test('checkUpdates never leaves checking hanging; status is keyed', () => {
  const app = src('settings-app.js');
  const exhausted = app.indexOf('Retries exhausted');
  assert.ok(exhausted > 0);
  assert.ok(app.indexOf("setUpdateStatus('updateFailed')", exhausted)
    < app.indexOf('setUpdateBusy(false)', exhausted));
  assert.ok(app.includes('function setUpdateStatus(key, version)'));
  assert.ok(app.includes('renderUpdateStatus();')); // applyLanguage re-renders
  assert.ok(!app.includes("el['update-status'].textContent = t('updateChecking')"));
});

test('select/sync races: pending guards + tokenized syncing', () => {
  const app = src('settings-app.js');
  assert.ok(app.includes('if (!pendingAsr)'));
  assert.ok(app.includes('if (!pendingMethod)'));
  assert.ok(app.includes('function beginSync()'));
  assert.ok(app.includes('if (syncActiveCount === 0) setSyncing(false);')); // round 4: counted sync
  assert.ok(app.includes('endSync(token)'));
  assert.ok(!app.includes('if (syncing || !shellLoaded)'));
  // Superseded select change re-reads Rust truth.
  assert.ok(app.includes("err === 'superseded'"));
  assert.ok(app.includes('refreshShell();'));
});

test('armed import survives applyLanguage and expires on a timer', () => {
  const app = src('settings-app.js');
  assert.ok(app.includes('importArmTimer = setTimeout'));
  assert.ok(app.includes('importArmRender()'));
  assert.ok(app.includes("el['btn-import-settings'].textContent = t('importConfirmBtn');"));
});

test('city/country labels and visible focus; shape unchanged', () => {
  const html = src('settings.html');
  assert.ok(html.includes('<label class="visually-hidden" for="input-city"'));
  assert.ok(html.includes('<label class="visually-hidden" for="input-country"'));
  assert.ok(html.includes('data-i18n-aria="adhanEachPrayer"'));
  const css = src('settings.css');
  assert.ok(css.includes(':focus-visible'));
  assert.ok(css.includes('outline: 2px solid var(--accent)'));
  assert.ok(!/outline:\s*none/.test(css.replace(/\/\*[\s\S]*?\*\//g, '')));
  assert.ok(css.includes('.visually-hidden'));
});

test('dead i18n keys removed, no key left unused', () => {
  for (const lang of Object.keys(I.STRINGS)) {
    assert.equal(I.STRINGS[lang].chooseLocation, undefined, lang);
    assert.equal(I.STRINGS[lang].locationSettings, undefined, lang);
  }
  let corpus = '';
  for (const d of ['src', 'tests']) {
    for (const f of fs.readdirSync(path.join(__dirname, '..', d))) {
      if (/\.(js|html)$/.test(f) && f !== 'i18n.js'
          && f !== 'round3-settings.test.js') {
        corpus += fs.readFileSync(path.join(__dirname, '..', d, f), 'utf8');
      }
    }
  }
  for (const k of Object.keys(I.STRINGS.ar)) {
    assert.ok(new RegExp('\\b' + k + '\\b').test(corpus), 'dead key ' + k);
  }
});

// ---- Contract follow-up after round-3 batches ----

test('ramadan_reminder_error: normalized, carried, shown by toggle', () => {
  assert.equal(S.normalizeSettings({
    ramadan_reminder_error: 'permission_denied'
  }).ramadan_reminder_error, 'permission_denied');
  assert.equal(S.normalizeSettings({}).ramadan_reminder_error, null);
  assert.equal(S.normalizeSettings({
    ramadan_reminder_error: ''
  }).ramadan_reminder_error, null);
  assert.equal(S.normalizeSettings({
    ramadan_reminder_error: 42
  }).ramadan_reminder_error, null);
  const app = src('settings-app.js');
  // applyShell carries it and the note renders beside the toggle
  // (created in JS; settings.html is another owner's file), so a
  // refused permission never rebounds the checkbox silently.
  assert.ok(app.includes(
    'ramadan_reminder_error: n.ramadan_reminder_error'));
  assert.ok(app.includes('ramadanReminderNote'));
  assert.ok(app.includes("el['chk-ramadan-reminder'].closest('.row')"));
  assert.ok(app.includes("state.shell.ramadan_reminder_error\n        ? t('ramadanReminderFailed') : ''"));
});

test('new Rust error codes map to dedicated i18n in save/import', () => {
  const app = src('settings-app.js');
  const pairs = {
    import_in_progress: 'importInProgress',
    import_superseded: 'importSuperseded',
    invalid_backup_saved_location: 'invalidBackupSavedLocation',
    invalid_backup_shortcut: 'invalidBackupShortcut',
    cache_save_failed: 'cacheSaveFailed',
    saved_location_save_failed: 'savedLocationSaveFailed'
  };
  for (const [code, key] of Object.entries(pairs)) {
    assert.ok(app.includes(code + ": '" + key + "'"), code);
  }
  // Prefix match: cache_save_failed carries a ': detail' suffix.
  assert.ok(app.includes("code.indexOf(k + ':') === 0"));
  // Import/export catches and the location/save paths use it
  // instead of the generic failure line.
  // Round 11: export/import fallbacks are direction-honest keys,
  // never the misleading shared 'backupFailed' ("invalid backup
  // file") on an export failure.
  assert.ok(app.includes("rustErrorMessage(err, 'exportFailed')"));
  assert.ok(app.includes("rustErrorMessage(err, 'importFailed')"));
  assert.ok(app.includes("rustErrorMessage(err, 'saveFailed')"));
  const syncAt = app.indexOf("invoke('sync_location'");
  assert.ok(app.indexOf('rustErrorMessage(err', syncAt) > syncAt);
  const importAt = app.indexOf("invoke('import_settings')");
  assert.ok(app.indexOf("rustErrorMessage(err, 'importFailed')", importAt)
    > importAt);
});

test('new i18n keys exist in all six languages', () => {
  const keys = ['ramadanReminderFailed', 'importInProgress',
    'importSuperseded', 'invalidBackupSavedLocation',
    'invalidBackupShortcut', 'cacheSaveFailed',
    'savedLocationSaveFailed', 'backupAbortedSaveFailed'];
  for (const lang of I.LANGS.map((l) => l.id)) {
    for (const k of keys) {
      assert.ok(I.STRINGS[lang][k], lang + ' ' + k);
      assert.notEqual(I.STRINGS[lang][k], k, lang + ' ' + k);
    }
  }
  // Not the Arabic fallback leaking into other languages.
  for (const k of keys) {
    assert.notEqual(I.STRINGS.en[k], I.STRINGS.ar[k], k);
    assert.notEqual(I.STRINGS.fr[k], I.STRINGS.ar[k], k);
  }
});

test('OS shortcuts refused at the new Rust level (lib.rs list)', () => {
  // Cmd/Super+Alt+Esc (macOS Force Quit), aliases included; extra
  // Ctrl/Shift does not rescue it, exactly as Rust checks
  // sup && alt && Escape.
  for (const raw of ['Cmd+Alt+Escape', 'Super+Alt+Esc', 'Win+Alt+Esc',
    'Meta+Option+Escape', 'Super+Alt+Shift+Escape',
    'Ctrl+Super+Alt+Escape']) {
    assert.equal(S.validateShortcut(raw), 'dangerous', raw);
  }
  // CmdOrCtrl is Super on macOS, Ctrl elsewhere (Rust parity).
  assert.equal(S.validateShortcut('CmdOrCtrl+Alt+Escape', { mac: true }),
    'dangerous');
  assert.equal(S.validateShortcut('CmdOrCtrl+Alt+Escape'), null);
  assert.equal(S.validateShortcut('Ctrl+Alt+Escape'), null);
  // Ctrl+Super+D/F and all four arrows (Windows virtual
  // desktops / find computers), aliases included; Alt/Shift do
  // not rescue them, exactly as Rust checks sup && ctrl && key.
  for (const raw of ['Ctrl+Super+D', 'Ctrl+Super+F',
    'Ctrl+Super+ArrowLeft', 'Ctrl+Super+ArrowRight',
    'Ctrl+Super+ArrowUp', 'Ctrl+Super+ArrowDown',
    'Ctrl+Win+Right', 'Ctrl+Super+KeyD', 'Ctrl+Super+Alt+D',
    'Ctrl+Super+Alt+F', 'Ctrl+Super+Shift+ArrowUp']) {
    assert.equal(S.validateShortcut(raw), 'dangerous', raw);
  }
  // Neighbours Rust still allows stay allowed.
  for (const raw of ['Ctrl+Alt+M', 'Super+Alt+M', 'Ctrl+Super+M',
    'Ctrl+Alt+ArrowLeft', 'Super+Alt+ArrowLeft']) {
    assert.equal(S.validateShortcut(raw), null, raw);
  }
});

test('failed flushed save aborts export/import, never stale state', () => {
  const app = src('settings-app.js');
  // flushPendingSaves reports success/failure instead of
  // swallowing rejections.
  assert.ok(app.includes('function flushPendingSaves()')); // round 4: settings-only flush loop
  assert.ok(app.includes('inFlightSaves'));
  // (round 4: the empty-handler pair now exists legitimately
  // outside the flush; behaviour is covered in round4-settings.)
  // The debounced saves rethrow after showing their own message,
  // so the flush can actually see the failure.
  const uiAt = app.indexOf('function doSaveUiSettings');
  const alertAt = app.indexOf('function doSaveAlertSettings');
  const featureAt = app.indexOf('function doSaveFeatureSettings');
  for (const at of [uiAt, alertAt, featureAt]) {
    assert.ok(app.indexOf('throw err;', at) > at);
  }
  // Export, import-arm and import-confirm all abort on !saved
  // with the dedicated message, before invoking Rust.
  const exportAt = app.indexOf("el['btn-export-settings']");
  const exportAbort = app.indexOf("t('backupAbortedSaveFailed')", exportAt);
  assert.ok(exportAbort > exportAt);
  assert.ok(exportAbort < app.indexOf("invoke('export_settings')", exportAt));
  const importAt = app.indexOf("el['btn-import-settings']");
  const armAbort = app.indexOf("t('backupAbortedSaveFailed')", importAt);
  assert.ok(armAbort > importAt);
  assert.ok(armAbort < app.indexOf('armImport(function', importAt));
  const confirmAbort = app.indexOf("t('backupAbortedSaveFailed')",
    armAbort + 1);
  assert.ok(confirmAbort > armAbort);
  assert.ok(confirmAbort
    < app.indexOf("invoke('import_settings')", importAt));
  assert.ok(app.includes('flushPendingSaves().then(function (saved)'));
});
