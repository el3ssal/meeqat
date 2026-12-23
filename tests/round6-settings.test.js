'use strict';
// Round 6 settings batch (audit 2026-12-23): settings-changed
// reception with tracking merge (#1 settings side; the Rust
// broadcast target is another batch), payload generation
// respected wholly in applySyncResult + asr/method replies
// (#2 settings side), plus the small items owned here:
// prayer-notification i18n key, controls disabled during
// backup + double-click arm/confirm guard, tracking array
// rejection, remaining dangerous shortcuts, script-load
// error banner, empty timezone tracking day. settings-app.js
// runs in a vm against a light fake DOM (same approach as
// round5-js), so races are exercised, not grepped for.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const L = require('../src/logic.js');
const I = require('../src/i18n.js');
const S = require('../src/settings.js');

const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
const APP_CODE = src('settings-app.js');
const SETTINGS_CODE = src('settings.js');

// ---------- light fake DOM (settings window) ----------
function matchesSimple(el, sel) {
  if (sel.startsWith('.')) {
    return (el.className || '').split(/\s+/).includes(sel.slice(1))
      || el.classList.contains(sel.slice(1));
  }
  if (sel.startsWith('#')) return el.id === sel.slice(1);
  if (sel.startsWith('[')) {
    const key = sel.slice(1, -1).replace(/^data-/, '')
      .replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    return el.dataset[key] !== undefined;
  }
  return el.tagName === sel.toUpperCase();
}
function matchesSelector(el, selector) {
  return selector.split(',').some((part) => {
    const chain = part.trim().split(/\s+/);
    if (!matchesSimple(el, chain[chain.length - 1])) return false;
    let node = el.parentNode;
    for (let i = chain.length - 2; i >= 0; i--) {
      while (node && !matchesSimple(node, chain[i])) node = node.parentNode;
      if (!node) return false;
      node = node.parentNode;
    }
    return true;
  });
}
class El {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc || null;
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.style = { setProperty() {} };
    this.className = '';
    this.id = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.scrollTop = 0;
    this._text = '';
    this.listeners = {};
    const set = new Set();
    this.classList = {
      add: (c) => set.add(c),
      toggle: (c, on) => (on ? set.add(c) : set.delete(c)),
      contains: (c) => set.has(c)
    };
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v) { this._text = String(v); this.children = []; }
  get firstChild() { return this.children[0] || null; }
  get nextSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.children.indexOf(this);
    return this.parentNode.children[i + 1] || null;
  }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  insertBefore(c, ref) {
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
    return c;
  }
  setAttribute(k, v) {
    if (k.startsWith('data-')) {
      const key = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[key] = v;
    }
  }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  fire(t, ev = {}) { (this.listeners[t] || []).slice().forEach((f) => f(ev)); }
  click() { this.fire('click', { detail: 1 }); }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  closest(sel) {
    let n = this;
    while (n) { if (matchesSimple(n, sel)) return n; n = n.parentNode; }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => n.children.forEach((c) => {
      if (matchesSelector(c, sel)) out.push(c);
      walk(c);
    });
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

const IDS = ['panel-current-label', 'btn-current-location', 'input-city',
  'input-country', 'btn-search', 'panel-message', 'panel-shell-status',
  'chk-reminder', 'sel-asr-school', 'chk-adhan', 'rng-adhan-volume',
  'btn-stop-adhan', 'btn-preview-adhan', 'chk-prayer-notification', 'sel-dst-mode',
  'sel-language', 'sel-calc-method', 'sel-muezzin', 'sel-theme', 'sel-settings-theme',
  'rng-font-scale', 'sel-hijri-adjust', 'offset-rows', 'btn-reset-offsets',
  'sel-ramadan-mode', 'chk-ramadan-reminder', 'sel-high-lat',
  'input-shortcut-toggle', 'input-shortcut-stop', 'shortcut-error',
  'btn-export-settings', 'btn-import-settings', 'about-version',
  'chk-auto-update', 'btn-check-updates', 'btn-install-update',
  'update-status', 'btn-open-releases', 'btn-open-repo', 'btn-open-support',
  'chk-tracking', 'tracking-body', 'tracking-checks', 'tracking-stats',
  'btn-reset-tracking', 'sel-monitor', 'chk-autostart', 'chk-tray'];

function shellPayload(over = {}) {
  return Object.assign({
    autostart: true, tray_visible: true, reminder_enabled: false,
    asr_school: 0, adhan_enabled: true,
    adhan_prayers: { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true },
    adhan_volume: 0.8, prayer_notification_enabled: true, dst_mode: 'auto',
    calc_method: null, language: 'ar',
    offsets: { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 },
    hijri_adjust: 0, muezzin: 'default', theme: 'dark', font_scale: 1,
    ramadan_mode: 'auto', ramadan_reminder: false, high_lat_rule: 'angle',
    shortcut_toggle: 'Ctrl+Alt+M', shortcut_stop: 'Ctrl+Alt+S',
    shortcut_error: null, update_auto_check: true, version: '0.1.0',
    tracking_enabled: false, tracking: {}, monitor_name: null,
    import_applied_count: 0
  }, over);
}
function locationPayload(over = {}) {
  return Object.assign({
    location_label: 'بنها، مصر', location_kind: 'city',
    latitude: 30.4667, longitude: 31.1833, timezone: 'Africa/Cairo'
  }, over);
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const tick = async () => {
  for (let i = 0; i < 8; i++) await new Promise(setImmediate);
};
const todayIn = (tz) => L.dateKey(L.zonedNow(new Date(), tz));
const day = (over = {}) => Object.assign(
  { fajr: false, dhuhr: false, asr: false, maghrib: false, isha: false },
  over);

function createApp(over = {}) {
  const doc = {
    activeElement: null,
    createElement: (tag) => new El(tag, doc),
    createTextNode: (text) => {
      const n = new El('#text', doc); n._text = String(text); return n;
    },
    getElementById: (id) => els[id] || null,
    addEventListener() {},
    querySelectorAll: (sel) => doc.body.querySelectorAll(sel),
    querySelector: (sel) => doc.body.querySelector(sel)
  };
  doc.documentElement = new El('html', doc);
  doc.body = new El('body', doc);
  doc.documentElement.appendChild(doc.body);
  const nav = new El('div', doc); nav.id = 'section-nav';
  doc.body.appendChild(nav);
  const content = new El('div', doc); content.className = 'content';
  doc.body.appendChild(content);
  const pages = {};
  for (const name of ['location', 'adhan', 'appearance', 'ramadan',
    'shortcuts', 'about']) {
    const page = new El('section', doc);
    page.className = 'page'; page.dataset.page = name;
    page.appendChild(new El('h1', doc));
    content.appendChild(page);
    pages[name] = page;
    const btn = new El('button', doc);
    btn.dataset.section = name;
    nav.appendChild(btn);
  }
  const els = {};
  for (const id of IDS) {
    const tag = id.startsWith('sel-') ? 'select'
      : id.startsWith('btn-') ? 'button'
      : id.startsWith('chk-') || id.startsWith('rng-')
        || id.startsWith('input-') ? 'input' : 'div';
    const el = new El(tag, doc);
    el.id = id;
    els[id] = el;
    pages.location.appendChild(el);
  }
  for (const key of ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha']) {
    const box = new El('input', doc);
    box.dataset.adhanPrayer = key;
    box.checked = true;
    pages.adhan.appendChild(box);
  }
  els['rng-adhan-volume'].value = '80';
  els['rng-font-scale'].value = '100';

  const calls = [];
  const handlers = Object.assign({
    get_shell_state: () => shellPayload(over.shell),
    load_state: () => locationPayload(over.location),
    list_monitors: () => [],
    notify_settings_changed: () => null,
    export_settings: () => true
  }, over.handlers || {});
  const invoke = (cmd, args) => {
    calls.push({ cmd, args });
    const h = handlers[cmd] || (() => shellPayload(over.shell));
    try { return Promise.resolve(h(args)); }
    catch (e) { return Promise.reject(e); }
  };
  const eventListeners = {};
  let timerId = 0;
  const timers = new Map();
  const intervals = [];
  const sandbox = {
    document: doc,
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', platform: 'Win32' },
    location: { search: '' },
    localStorage: { getItem: () => null, setItem() {} },
    PrayerLogic: L, MeeqatI18n: I,
    __TAURI__: {
      core: { invoke },
      event: {
        listen: (name, fn) => {
          (eventListeners[name] ||= []).push(fn);
          return Promise.resolve(() => {});
        }
      }
    },
    URLSearchParams, console,
    setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return ++timerId; },
    clearInterval() {},
    addEventListener() {}
  };
  if (over.deviceZone) {
    sandbox.Intl = {
      DateTimeFormat: () => ({
        resolvedOptions: () => ({ timeZone: over.deviceZone })
      })
    };
  }
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SETTINGS_CODE, sandbox);
  vm.runInContext(APP_CODE, sandbox);
  return {
    els, doc, calls, handlers, intervals,
    callsFor: (cmd) => calls.filter((c) => c.cmd === cmd),
    fireEvent(name, payload) {
      (eventListeners[name] || []).slice()
        .forEach((f) => f({ payload }));
    },
    trackingBox(key) {
      return els['tracking-checks']
        .querySelectorAll('[data-tracking-prayer]')
        .find((b) => b.dataset.trackingPrayer === key);
    },
    change(id, value) {
      const el = els[id];
      if (value !== undefined) el.value = value;
      el.fire('change');
    }
  };
}
async function loadedApp(over) {
  const app = createApp(over);
  await tick();
  return app;
}

// ---------- #1 settings-changed reception (settings side) ----------
test('1) external tracking mark while open survives a later mark from Settings', async () => {
  const today = todayIn('Africa/Cairo');
  let shell = shellPayload({
    tracking_enabled: true, tracking: { [today]: day() }
  });
  const app = await loadedApp({ handlers: {
    get_shell_state: () => shell,
    // Rust per-prayer merge, like the real command (round 7).
    set_tracking_prayer: (args) => {
      const merged = Object.assign({}, shell.tracking[args.dateKey]);
      merged[args.prayer] = args.value;
      shell = shellPayload({ tracking_enabled: true,
        tracking: { [args.dateKey]: merged } });
      return shell;
    }
  } });
  assert.equal(app.trackingBox('fajr').checked, false);
  const notifyBefore = app.callsFor('notify_settings_changed').length;
  // Widget marks Fajr while Settings is open; Rust broadcasts
  // app-wide (other batch) and the listener re-reads tracking.
  shell = shellPayload({ tracking_enabled: true,
    tracking: { [today]: day({ fajr: true }) } });
  app.fireEvent('settings-changed', null);
  await tick();
  assert.equal(app.trackingBox('fajr').checked, true);
  // Handling the broadcast never echoes it back.
  assert.equal(app.callsFor('notify_settings_changed').length, notifyBefore);
  // Now mark Dhuhr from Settings: only Dhuhr is sent, so the
  // external Fajr mark cannot be stomped (round 7).
  const dhuhr = app.trackingBox('dhuhr');
  dhuhr.checked = true;
  dhuhr.fire('change');
  await tick();
  const sent = app.callsFor('set_tracking_prayer')[0].args;
  assert.equal(sent.dateKey, today);
  assert.equal(sent.prayer, 'dhuhr');
  assert.equal(sent.value, true);
  assert.equal(sent.expectedImportCount, 0);
  assert.deepEqual(Object.keys(sent).sort(),
    ['dateKey', 'expectedImportCount', 'prayer', 'value']);
  assert.equal(app.trackingBox('fajr').checked, true);
  assert.equal(app.trackingBox('dhuhr').checked, true);
});

test('1) external mark during a dirty local mark merges, dirty group not stomped', async () => {
  const today = todayIn('Africa/Cairo');
  let shell = shellPayload({
    tracking_enabled: true, tracking: { [today]: day() }
  });
  const save = deferred();
  let saveCount = 0;
  const app = await loadedApp({ handlers: {
    get_shell_state: () => shell,
    set_tracking_prayer: (args) => {
      saveCount++;
      if (saveCount === 1) return save.promise; // local mark in flight
      const merged = Object.assign({}, shell.tracking[args.dateKey]);
      merged[args.prayer] = args.value;
      shell = shellPayload({ tracking_enabled: true,
        tracking: { [args.dateKey]: merged } });
      return shell;
    }
  } });
  // Local mark Fajr: dirty, save not yet landed.
  const fajr = app.trackingBox('fajr');
  fajr.checked = true;
  fajr.fire('change');
  await tick();
  // A dirty language edit too: the external refresh must not
  // stomp it either (debounce not yet fired).
  app.change('sel-language', 'en');
  // Widget marks Dhuhr meanwhile and Rust broadcasts.
  shell = shellPayload({ tracking_enabled: true,
    tracking: { [today]: day({ dhuhr: true }) } });
  const notifyBefore = app.callsFor('notify_settings_changed').length;
  app.fireEvent('settings-changed', null);
  await tick();
  // Merged: external Dhuhr landed, local Fajr survived, dirty
  // language survived, and handling echoed nothing back.
  assert.equal(app.trackingBox('fajr').checked, true);
  assert.equal(app.trackingBox('dhuhr').checked, true);
  assert.equal(app.els['sel-language'].value, 'en');
  assert.equal(app.callsFor('notify_settings_changed').length, notifyBefore);
  // The in-flight save answers with its pre-external snapshot
  // (Fajr only). The queued re-read must restore Dhuhr.
  shell = shellPayload({ tracking_enabled: true,
    tracking: { [today]: day({ fajr: true, dhuhr: true }) } });
  save.resolve(shellPayload({ tracking_enabled: true,
    tracking: { [today]: day({ fajr: true }) } }));
  await tick();
  assert.equal(app.trackingBox('fajr').checked, true);
  assert.equal(app.trackingBox('dhuhr').checked, true);
  // A further mark from Settings carries both earlier marks.
  const asr = app.trackingBox('asr');
  asr.checked = true;
  asr.fire('change');
  await tick();
  const sent = app.callsFor('set_tracking_prayer')[1].args;
  assert.equal(sent.prayer, 'asr');
  assert.equal(sent.value, true);
  assert.equal(sent.expectedImportCount, 0);
  assert.deepEqual(Object.keys(sent).sort(),
    ['dateKey', 'expectedImportCount', 'prayer', 'value']);
});

// ---------- #2 generation respected wholly ----------
test('2) sync replies out of order: older generation ignored entirely, absent accepted', async () => {
  const replies = [
    locationPayload({ generation: 10, location_label: 'Muscat، Oman',
      timezone: 'Asia/Muscat', latitude: 23.588, longitude: 58.3829 }),
    locationPayload({ generation: 9, location_label: 'Benha، Egypt',
      timezone: 'Africa/Cairo' }),
    // Older Rust without the field: still accepted.
    locationPayload({ location_label: 'Cairo، Egypt' })
  ];
  const app = await loadedApp({ handlers: {
    sync_location: () => replies.shift()
  } });
  app.els['input-city'].value = 'Muscat';
  app.els['input-country'].value = 'Oman';
  app.els['btn-search'].click();
  await tick();
  assert.ok(app.els['panel-current-label'].textContent.includes('Muscat'));
  const notifyAfterFirst = app.callsFor('notify_settings_changed').length;
  // Stale reply (created earlier, delivered later): no label,
  // no message, no notify — nothing written at all.
  app.els['btn-search'].click();
  await tick();
  assert.ok(app.els['panel-current-label'].textContent.includes('Muscat'));
  assert.equal(app.callsFor('notify_settings_changed').length,
    notifyAfterFirst);
  // Absent generation is backward compatible.
  app.els['btn-search'].click();
  await tick();
  assert.ok(app.els['panel-current-label'].textContent.includes('Cairo'));
});

test('2) asr then method out of order: stale method reply writes no state/control', async () => {
  let shell = shellPayload();
  const app = await loadedApp({ handlers: {
    get_shell_state: () => shell,
    set_asr_school: () => {
      shell = shellPayload({ asr_school: 1 });
      return locationPayload({ generation: 20,
        location_label: 'Muscat، Oman', timezone: 'Asia/Muscat' });
    },
    set_calc_method: () => locationPayload({ generation: 15,
      location_label: 'Benha، Egypt', timezone: 'Africa/Cairo' })
  } });
  app.change('sel-asr-school', '1');
  await tick();
  assert.equal(app.els['sel-asr-school'].value, '1');
  assert.ok(app.els['panel-current-label'].textContent.includes('Muscat'));
  const notifyBefore = app.callsFor('notify_settings_changed').length;
  // Method reply is older than the applied asr payload: the
  // select reconciles from a fresh shell read (method still
  // auto in Rust truth), the location does not revert, and
  // nothing notifies.
  app.change('sel-calc-method', '5');
  await tick();
  assert.equal(app.els['sel-calc-method'].value, 'auto');
  assert.equal(app.els['sel-asr-school'].value, '1');
  assert.ok(app.els['panel-current-label'].textContent.includes('Muscat'));
  assert.equal(app.callsFor('notify_settings_changed').length, notifyBefore);
});

test('2) method then asr out of order: stale asr reply writes no state/control', async () => {
  let shell = shellPayload();
  const app = await loadedApp({ handlers: {
    get_shell_state: () => shell,
    set_calc_method: () => {
      shell = shellPayload({ calc_method: 5 });
      return locationPayload({ generation: 30,
        location_label: 'Muscat، Oman', timezone: 'Asia/Muscat' });
    },
    set_asr_school: () => locationPayload({ generation: 25,
      location_label: 'Benha، Egypt', timezone: 'Africa/Cairo' })
  } });
  app.change('sel-calc-method', '5');
  await tick();
  assert.equal(app.els['sel-calc-method'].value, '5');
  const notifyBefore = app.callsFor('notify_settings_changed').length;
  app.change('sel-asr-school', '1');
  await tick();
  // Reconciled from shell truth (asr still standard), method
  // and location untouched, no notify from the stale reply.
  assert.equal(app.els['sel-asr-school'].value, '0');
  assert.equal(app.els['sel-calc-method'].value, '5');
  assert.ok(app.els['panel-current-label'].textContent.includes('Muscat'));
  assert.equal(app.callsFor('notify_settings_changed').length, notifyBefore);
  // The group is not stuck dirty: a later external refresh
  // applies normally.
  shell = shellPayload({ calc_method: 5, asr_school: 1 });
  app.fireEvent('settings-changed', null);
  await tick();
  assert.equal(app.els['sel-asr-school'].value, '1');
});

test('2) load_state generation bounds later replies; stale load_state ignored', async () => {
  let loadReply = locationPayload({ generation: 100,
    location_label: 'Muscat، Oman', timezone: 'Asia/Muscat' });
  const app = await loadedApp({ handlers: {
    load_state: () => loadReply,
    sync_location: () => locationPayload({ generation: 50,
      location_label: 'Benha، Egypt', timezone: 'Africa/Cairo' })
  } });
  assert.ok(app.els['panel-current-label'].textContent.includes('Muscat'));
  // Sync reply older than the applied load_state: ignored.
  app.els['input-city'].value = 'Benha';
  app.els['input-country'].value = 'Egypt';
  app.els['btn-search'].click();
  await tick();
  assert.ok(app.els['panel-current-label'].textContent.includes('Muscat'));
  // A stale load_state re-read is ignored, not a failure:
  // the label stays and no failure message appears.
  loadReply = locationPayload({ generation: 90,
    location_label: 'Benha، Egypt', timezone: 'Africa/Cairo' });
  app.fireEvent('settings-changed', { location_label: 'x' });
  await tick();
  assert.ok(app.els['panel-current-label'].textContent.includes('Muscat'));
  assert.equal(app.els['panel-message'].textContent, '');
});

// ---------- small: prayer-notification i18n key ----------
test('small) prayer notification note has its own key in all six languages', async () => {
  for (const lang of I.LANGS.map((l) => l.id)) {
    assert.ok(I.STRINGS[lang].prayerNotificationFailed, lang);
    assert.notEqual(I.STRINGS[lang].prayerNotificationFailed,
      I.STRINGS[lang].ramadanReminderFailed, lang);
  }
  // Behaviour: the note under the prayer-notification toggle
  // shows the dedicated text, never the iftar text.
  const app = await loadedApp({
    shell: { prayer_notification_error: 'permission_denied',
      ramadan_reminder_error: 'permission_denied' }
  });
  const notes = app.doc.body.querySelectorAll('.message')
    .map((n) => n.textContent);
  assert.ok(notes.includes(I.t('ar', 'prayerNotificationFailed')));
  assert.ok(notes.includes(I.t('ar', 'ramadanReminderFailed')));
});

// ---------- small: backup busy disables other controls ----------
test('small) export/import disable every other control until they settle', async () => {
  const exp = deferred();
  const app = await loadedApp({ handlers: {
    export_settings: () => exp.promise
  } });
  app.els['btn-export-settings'].click();
  await tick();
  for (const id of ['btn-export-settings', 'btn-import-settings',
    'chk-adhan', 'sel-language', 'input-city', 'btn-search',
    'chk-tracking', 'sel-asr-school', 'input-shortcut-toggle']) {
    assert.equal(app.els[id].disabled, true, id);
  }
  // Rebuilt controls (offset +/- buttons) are disabled too.
  const offsetBtn = app.els['offset-rows']
    .querySelectorAll('[data-offset-btn]')[0];
  assert.equal(offsetBtn.disabled, true);
  exp.resolve(true);
  await tick();
  for (const id of ['btn-export-settings', 'btn-import-settings',
    'chk-adhan', 'sel-language', 'btn-search']) {
    assert.equal(app.els[id].disabled, false, id);
  }

  const imp = deferred();
  const app2 = await loadedApp({ handlers: {
    import_settings: () => imp.promise
  } });
  app2.els['btn-import-settings'].click(); // arm
  await tick();
  assert.equal(app2.els['chk-adhan'].disabled, false); // armed, not running
  app2.els['btn-import-settings'].click(); // confirm
  await tick();
  assert.equal(app2.callsFor('import_settings').length, 1);
  assert.equal(app2.els['chk-adhan'].disabled, true);
  assert.equal(app2.els['sel-language'].disabled, true);
  imp.resolve(shellPayload());
  await tick();
  assert.equal(app2.els['chk-adhan'].disabled, false);
  assert.equal(app2.els['btn-import-settings'].disabled, false);
});

test('small) one double-click cannot arm and confirm the import', async () => {
  const app = await loadedApp({ handlers: {
    import_settings: () => shellPayload()
  } });
  // First click of a double-click arms (settles in a microtask,
  // before the second click is delivered).
  app.els['btn-import-settings'].fire('click', { detail: 1 });
  await tick();
  assert.equal(app.els['btn-import-settings'].textContent,
    I.t('ar', 'importConfirmBtn'));
  // Second click of the SAME double-click: detail 2, ignored.
  app.els['btn-import-settings'].fire('click', { detail: 2 });
  await tick();
  assert.equal(app.callsFor('import_settings').length, 0);
  assert.equal(app.els['btn-import-settings'].textContent,
    I.t('ar', 'importConfirmBtn')); // still armed, unread summary kept
  // A deliberate fresh click confirms.
  app.els['btn-import-settings'].fire('click', { detail: 1 });
  await tick();
  assert.equal(app.callsFor('import_settings').length, 1);
});

// ---------- small: tracking array / dangerous shortcuts ----------
test('small) normalizeSettings never passes tracking as an array', () => {
  assert.deepEqual(
    S.normalizeSettings({ tracking: [{ fajr: true }] }).tracking, {});
  assert.deepEqual(S.normalizeSettings({ tracking: [] }).tracking, {});
  const good = { '2026-12-23': day({ fajr: true }) };
  assert.deepEqual(S.normalizeSettings({ tracking: good }).tracking, good);
  assert.equal(S.backupSummary({ tracking: [1, 2, 3] }).tracking_days, 0);
  assert.equal(S.backupSummary(
    S.normalizeSettings({ tracking: good })).tracking_days, 1);
});

test('small) remaining dangerous shortcuts refused, neighbours allowed', () => {
  for (const raw of ['Ctrl+Alt+Tab', 'Ctrl+Shift+Alt+Tab',
    'Ctrl+NumpadAdd', 'Ctrl+NumpadSubtract', 'Ctrl+Numpad0',
    'Ctrl+NumAdd', 'Ctrl+Num0', 'Ctrl+Shift+NumpadAdd',
    'Ctrl+Super+Escape', 'Ctrl+Super+Esc',
    'Ctrl+Shift+Super+Escape']) {
    assert.equal(S.validateShortcut(raw), 'dangerous', raw);
  }
  for (const raw of ['Ctrl+Alt+M', 'Ctrl+Alt+S', 'Ctrl+Alt+Escape',
    'Ctrl+Alt+NumpadAdd', 'Ctrl+Alt+Numpad0', 'Ctrl+Alt+Space',
    'Super+Alt+M', 'Ctrl+Alt+F13']) {
    assert.equal(S.validateShortcut(raw), null, raw);
  }
});

// ---------- small: script-load error banner ----------
test('small) script load failure shows a persistent banner naming the file', () => {
  const banner = { id: 'settings-error', textContent: '', hidden: true };
  const listeners = {};
  let capture = null;
  let timerFn = null;
  const sandbox = {
    document: {
      documentElement: { lang: 'en' },
      getElementById: (id) => (id === 'settings-error' ? banner : null),
      addEventListener() {}
    },
    MeeqatI18n: I,
    setTimeout: (fn) => { timerFn = fn; return 1; },
    clearTimeout: () => { timerFn = null; },
    console
  };
  sandbox.window = {
    addEventListener: (t, f, opts) => {
      listeners[t] = f;
      if (t === 'error') capture = opts;
    },
    MeeqatI18n: I
  };
  vm.createContext(sandbox);
  vm.runInContext(src('settings-error.js'), sandbox);
  // Resource errors do not bubble: capture phase is required.
  assert.equal(capture, true);
  listeners.error({ target: { tagName: 'SCRIPT',
    src: 'file:///app/src/settings-app.js' } });
  assert.equal(banner.hidden, false);
  assert.ok(banner.textContent.includes('settings-app.js'));
  // Persistent: no auto-hide timer for a dead window.
  assert.equal(timerFn, null);
  // Round-8 small: the persistent banner is sticky — a later
  // runtime error (the ReferenceError the dead script causes)
  // must not replace it or arm the auto-hide that would
  // silence the dead window.
  listeners.error({ target: sandbox.window, message: 'boom' });
  assert.ok(banner.textContent.includes('settings-app.js'));
  assert.equal(timerFn, null);
  assert.equal(banner.hidden, false);
  // After dismissal, runtime errors show and auto-hide again.
  sandbox.window.MeeqatSettingsError.hide();
  assert.equal(banner.hidden, true);
  listeners.error({ target: sandbox.window, message: 'boom' });
  assert.ok(banner.textContent.includes('boom'));
  assert.equal(typeof timerFn, 'function');
  timerFn();
  assert.equal(banner.hidden, true);
});

// ---------- small: empty timezone tracking day ----------
test('small) empty timezone falls back to the device zone for the tracking day', async () => {
  // Kiritimati (UTC+14) and Niue (UTC-11) are 25h apart, so
  // their calendar dates always differ: a deterministic probe.
  const kiritimatiToday = todayIn('Pacific/Kiritimati');
  const niueToday = todayIn('Pacific/Niue');
  assert.notEqual(kiritimatiToday, niueToday);
  let loadReply = locationPayload({ timezone: 'Pacific/Kiritimati',
    location_label: 'Kiritimati' });
  const app = await loadedApp({
    deviceZone: 'Pacific/Niue',
    shell: { tracking_enabled: true, tracking: {
      [kiritimatiToday]: day(),
      [niueToday]: day({ fajr: true })
    } },
    handlers: { load_state: () => loadReply }
  });
  // Settings shows the Kiritimati day first.
  assert.equal(app.trackingBox('fajr').checked, false);
  // Rust now reports an empty (provisional) zone: Settings
  // must fall back to the device zone like the widget, so
  // both windows show the same tracking day.
  loadReply = locationPayload({ timezone: '',
    location_label: 'Kiritimati' });
  app.fireEvent('settings-changed', { location_label: 'Kiritimati' });
  await tick();
  assert.equal(app.trackingBox('fajr').checked, true);
  // And a mark from Settings is filed under the device-zone
  // date, the same date the widget would use.
  const dhuhr = app.trackingBox('dhuhr');
  dhuhr.checked = true;
  dhuhr.fire('change');
  await tick();
  const sent = app.callsFor('set_tracking_prayer')[0].args;
  assert.equal(sent.dateKey, niueToday);
  assert.equal(sent.prayer, 'dhuhr');
  assert.equal(sent.value, true);
});

test('1) external tracking disable merges while a local mark is dirty', async () => {
  const today = todayIn('Africa/Cairo');
  let shell = shellPayload({
    tracking_enabled: true, tracking: { [today]: day() }
  });
  const save = deferred();
  const app = await loadedApp({ handlers: {
    get_shell_state: () => shell,
    set_tracking_prayer: () => save.promise
  } });
  const fajr = app.trackingBox('fajr');
  fajr.checked = true;
  fajr.fire('change');
  await tick();
  // Widget disables tracking and marks Dhuhr meanwhile.
  shell = shellPayload({ tracking_enabled: false,
    tracking: { [today]: day({ dhuhr: true }) } });
  app.fireEvent('settings-changed', null);
  await tick();
  assert.equal(app.els['chk-tracking'].checked, false);
  assert.equal(app.els['tracking-body'].hidden, true);
  // Save answers with its older snapshot; the queued re-read
  // restores the external truth (disabled, both marks kept
  // in the record even though the body is hidden).
  shell = shellPayload({ tracking_enabled: false,
    tracking: { [today]: day({ fajr: true, dhuhr: true }) } });
  save.resolve(shellPayload({ tracking_enabled: true,
    tracking: { [today]: day({ fajr: true }) } }));
  await tick();
  assert.equal(app.els['chk-tracking'].checked, false);
  assert.equal(app.els['tracking-body'].hidden, true);
});
