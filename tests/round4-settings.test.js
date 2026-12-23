'use strict';
// Round 4 settings batch (audit 2026-12-23, items 1/2/15/16 +
// small): real behavior tests — settings-app.js runs in a vm
// against a light fake DOM, fake timers and deferred invoke
// promises, so save races are exercised, not grepped for.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const L = require('../src/logic.js');
const I = require('../src/i18n.js');

const APP_CODE = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'settings-app.js'), 'utf8');
// Loaded inside the vm too, so its debounce uses the fake timers.
const SETTINGS_CODE = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'settings.js'), 'utf8');

// ---------- light fake DOM ----------
function matchesSimple(el, sel) {
  if (sel.startsWith('.')) {
    return (el.className || '').split(/\s+/).includes(sel.slice(1))
      || el.classList.contains(sel.slice(1));
  }
  if (sel.startsWith('#')) return el.id === sel.slice(1);
  if (sel.startsWith('[')) {
    const attr = sel.slice(1, -1);
    const key = attr.replace(/^data-/, '')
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
  click() { this.fire('click'); }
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
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
};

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
  let timerId = 0;
  const timers = new Map();
  const sandbox = {
    document: doc,
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', platform: 'Win32' },
    location: { search: '' },
    localStorage: { getItem: () => null, setItem() {} },
    PrayerLogic: L, MeeqatI18n: I,
    __TAURI__: { core: { invoke } },
    URLSearchParams, console,
    setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: () => ++timerId,
    clearInterval() {},
    addEventListener() {}
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SETTINGS_CODE, sandbox);
  vm.runInContext(APP_CODE, sandbox);
  return {
    els, doc, calls, handlers,
    callsFor: (cmd) => calls.filter((c) => c.cmd === cmd),
    advance(ms) {
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.ms <= ms)
          .sort((a, b) => a[1].ms - b[1].ms)[0];
        if (!due) return;
        timers.delete(due[0]);
        due[1].fn();
      }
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

// ---------- item 1: change during in-flight save ----------
test('item 1: theme change during in-flight UI save is not clobbered or lost', async () => {
  const uiSave = deferred();
  let uiCalls = 0;
  const app = await loadedApp({ handlers: {
    set_ui_settings: () => (++uiCalls === 1
      ? uiSave.promise
      : shellPayload({ language: 'en', theme: 'light' }))
  } });
  app.change('sel-language', 'en');
  app.advance(300); // first save in flight
  assert.equal(app.callsFor('set_ui_settings').length, 1);
  app.change('sel-theme', 'light'); // newer change, debounce pending
  uiSave.resolve(shellPayload({ language: 'en', theme: 'dark' }));
  await tick();
  assert.equal(app.els['sel-theme'].value, 'light');
  // Widget theme and settings theme are independent:
  // changing the widget theme must not repaint the
  // settings window (its own theme stays dark here).
  assert.equal(app.doc.body.dataset.theme, 'dark');
  app.advance(300); // pending save sends the surviving change
  const second = app.callsFor('set_ui_settings')[1];
  assert.equal(second.args.theme, 'light');
  assert.equal(second.args.settingsTheme, 'dark');
  assert.equal(second.args.language, 'en');
  await tick();
  assert.equal(app.els['sel-theme'].value, 'light');
});

test('item 1: alert change pending survives another section save response', async () => {
  const app = await loadedApp();
  app.els['chk-adhan'].checked = false;
  app.els['chk-adhan'].fire('change'); // alert dirty, debounce pending
  app.els['chk-autostart'].checked = false;
  app.els['chk-autostart'].fire('change'); // immediate save, old shell back
  await tick();
  assert.equal(app.els['chk-adhan'].checked, false);
  app.advance(300);
  assert.equal(app.callsFor('set_alert_settings')[0].args.adhanEnabled, false);
});

test('item 1: feature change pending survives another save; refreshShell too', async () => {
  const refresh = deferred();
  let shellCalls = 0;
  const app = await loadedApp({ handlers: {
    get_shell_state: () => (++shellCalls === 1
      ? shellPayload() : refresh.promise),
    set_autostart: () => Promise.reject('io_error')
  } });
  app.els['chk-auto-update'].checked = false;
  app.els['chk-auto-update'].fire('change'); // feature dirty
  app.els['chk-autostart'].checked = false;
  app.els['chk-autostart'].fire('change'); // fails -> refreshShell
  await tick();
  assert.equal(app.callsFor('get_shell_state').length, 2);
  app.change('sel-language', 'en'); // change while refresh in flight
  refresh.resolve(shellPayload()); // stale snapshot: ar + auto-update on
  await tick();
  assert.equal(app.els['chk-auto-update'].checked, false);
  assert.equal(app.els['sel-language'].value, 'en');
  app.advance(300);
  assert.equal(app.callsFor('set_feature_settings')[0].args.updateAutoCheck, false);
  assert.equal(app.callsFor('set_ui_settings')[0].args.language, 'en');
});

test('item 1: offset change during in-flight save survives and is sent', async () => {
  const uiSave = deferred();
  let uiCalls = 0;
  const app = await loadedApp({ handlers: {
    set_ui_settings: () => (++uiCalls === 1 ? uiSave.promise : shellPayload())
  } });
  app.change('sel-muezzin', 'makkah');
  app.advance(300);
  const plus = app.els['offset-rows'].querySelectorAll('[data-offset-btn]')
    .find((b) => b.dataset.offsetBtn === 'fajr:1');
  plus.click();
  uiSave.resolve(shellPayload({ muezzin: 'makkah' })); // offsets still 0
  await tick();
  const val = app.els['offset-rows'].textContent;
  assert.ok(val.includes('+1'), val);
  app.advance(300);
  assert.equal(app.callsFor('set_ui_settings')[1].args.offsets.fajr, 1);
});

// ---------- item 2: pendingMethod / pendingAsr ----------
test('item 2: method select shows pending choice through rebuild, resets on success', async () => {
  const methodSave = deferred();
  const app = await loadedApp({ handlers: {
    set_calc_method: () => methodSave.promise
  } });
  app.change('sel-calc-method', '5');
  // Another save lands with a language change: applyShell ->
  // applyLanguage -> buildMethodOptions must not revert to auto.
  app.els['chk-autostart'].checked = false;
  app.els['chk-autostart'].fire('change');
  await tick();
  assert.equal(app.els['sel-calc-method'].value, '5');
  methodSave.resolve(locationPayload({ source: 'online' }));
  await tick();
  assert.equal(app.els['sel-calc-method'].value, '5');
});

test('item 2: method failure reverts select; superseded resets from Rust truth', async () => {
  const app = await loadedApp({ handlers: {
    set_calc_method: () => Promise.reject('io_error')
  } });
  app.change('sel-calc-method', '5');
  await tick();
  assert.equal(app.els['sel-calc-method'].value, 'auto');

  let shellCalls = 0;
  const app2 = await loadedApp({ handlers: {
    get_shell_state: () => shellPayload(
      ++shellCalls === 1 ? {} : { calc_method: 4 }),
    set_calc_method: () => Promise.reject('superseded')
  } });
  app2.change('sel-calc-method', '5');
  await tick();
  assert.equal(app2.els['sel-calc-method'].value, '4');
});

test('item 2: asr select keeps pending choice, resets on settle', async () => {
  const asrSave = deferred();
  const app = await loadedApp({ handlers: {
    set_asr_school: () => asrSave.promise
  } });
  app.change('sel-asr-school', '1');
  app.els['chk-autostart'].checked = false;
  app.els['chk-autostart'].fire('change'); // shell with asr 0
  await tick();
  assert.equal(app.els['sel-asr-school'].value, '1');
  asrSave.resolve(locationPayload({ source: 'online' }));
  await tick();
  assert.equal(app.els['sel-asr-school'].value, '1');
});

// ---------- item 15: flush waits settings saves only ----------
// Round 12: a sync/geolocation fix still outstanding makes
// export refuse VISIBLY (exportWaitingLocation) instead of
// silently capturing the old place; once it settles — even
// with a late failure — export proceeds, and the sync
// failure itself aborts nothing.
test('item 15: export during city search sync refuses visibly, then works', async () => {
  const sync = deferred();
  const app = await loadedApp({ handlers: {
    sync_location: () => sync.promise
  } });
  app.els['input-city'].value = 'Muscat';
  app.els['input-country'].value = 'Oman';
  app.els['btn-search'].click();
  await tick();
  assert.equal(app.callsFor('sync_location').length, 1);
  app.els['btn-export-settings'].click();
  await tick();
  assert.equal(app.callsFor('export_settings').length, 0);
  const shortcuts = app.doc.body.querySelectorAll('.page')
    .find((page) => page.dataset.page === 'shortcuts');
  assert.equal(shortcuts.querySelectorAll('.message')[0].textContent,
    I.t('ar', 'exportWaitingLocation'));
  sync.reject('offline'); // late sync failure aborts nothing
  await tick();
  app.els['btn-export-settings'].click();
  await tick();
  assert.equal(app.callsFor('export_settings').length, 1);
});

test('item 15: settings save starting after flush snapshot is awaited', async () => {
  const first = deferred();
  const second = deferred();
  let uiCalls = 0;
  const app = await loadedApp({ handlers: {
    set_ui_settings: () => (++uiCalls === 1 ? first.promise : second.promise)
  } });
  app.change('sel-language', 'en');
  app.advance(300); // save A in flight
  app.els['btn-export-settings'].click(); // flush waits on A
  await tick();
  app.change('sel-theme', 'light'); // save B starts after snapshot
  first.resolve(shellPayload({ language: 'en' }));
  await tick();
  assert.equal(app.callsFor('set_ui_settings').length, 2); // B flushed
  assert.equal(app.callsFor('export_settings').length, 0); // still waiting
  second.resolve(shellPayload({ language: 'en', theme: 'light' }));
  await tick();
  assert.equal(app.callsFor('export_settings').length, 1);
});

test('item 15: failed settings save aborts export; superseded failure does not', async () => {
  const app = await loadedApp({ handlers: {
    set_ui_settings: () => Promise.reject('io_error')
  } });
  app.change('sel-language', 'en');
  app.els['btn-export-settings'].click(); // flush starts the save
  await tick();
  assert.equal(app.callsFor('export_settings').length, 0);

  const first = deferred();
  let uiCalls = 0;
  const app2 = await loadedApp({ handlers: {
    set_ui_settings: () => (++uiCalls === 1
      ? first.promise
      : shellPayload({ language: 'en', theme: 'light' }))
  } });
  app2.change('sel-language', 'en');
  app2.advance(300);
  app2.els['btn-export-settings'].click();
  app2.change('sel-theme', 'light'); // newer save will supersede
  first.reject('io_error');
  await tick();
  assert.equal(app2.callsFor('export_settings').length, 1);
});

// ---------- item 16: shortcut pair actually sent ----------
test('item 16: corrupt toggle + valid stop equal to stored toggle keeps the valid side', async () => {
  const app = await loadedApp();
  app.els['input-shortcut-toggle'].value = 'Foo+M'; // corrupt
  app.els['input-shortcut-stop'].value = 'Ctrl+Alt+M'; // = stored toggle
  app.els['input-shortcut-stop'].fire('change');
  app.advance(300);
  const payload = app.callsFor('set_feature_settings')[0].args;
  assert.equal(payload.shortcutStop, 'Ctrl+Alt+M'); // valid side kept
  assert.equal(payload.shortcutToggle, ''); // fallback side dropped
  await tick();
  assert.equal(app.els['input-shortcut-stop'].value, 'Ctrl+Alt+M');
  assert.equal(app.els['input-shortcut-toggle'].value, 'Foo+M'); // for fixing
});

test('item 16: Rust shortcut refusal retries with stored pair, not both disabled', async () => {
  let featureCalls = 0;
  const app = await loadedApp({ handlers: {
    set_feature_settings: () => (++featureCalls === 1
      ? Promise.reject('invalid_shortcut')
      : shellPayload({ shortcut_toggle: 'Ctrl+Alt+M', shortcut_stop: 'Ctrl+Alt+S' }))
  } });
  app.els['input-shortcut-toggle'].value = 'Ctrl+Alt+T';
  app.els['input-shortcut-stop'].value = 'Ctrl+Alt+U';
  app.els['input-shortcut-stop'].fire('change');
  app.advance(300);
  await tick();
  const attempts = app.callsFor('set_feature_settings');
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1].args.shortcutToggle, 'Ctrl+Alt+M');
  assert.equal(attempts[1].args.shortcutStop, 'Ctrl+Alt+S');
});

test('item 16: deliberately disabling both shortcuts still sends empty pair', async () => {
  const app = await loadedApp();
  app.els['input-shortcut-toggle'].value = '';
  app.els['input-shortcut-stop'].value = '';
  app.els['input-shortcut-stop'].fire('change');
  app.advance(300);
  const payload = app.callsFor('set_feature_settings')[0].args;
  assert.equal(payload.shortcutToggle, '');
  assert.equal(payload.shortcutStop, '');
});

// ---------- small items ----------
test('small: sync busy until every overlapping request settles, newest first', async () => {
  const methodSave = deferred();
  const asrSave = deferred();
  const app = await loadedApp({ handlers: {
    set_calc_method: () => methodSave.promise,
    set_asr_school: () => asrSave.promise
  } });
  app.change('sel-calc-method', '5'); // older sync
  app.change('sel-asr-school', '1'); // newest sync
  assert.equal(app.els['btn-search'].disabled, true);
  asrSave.resolve(locationPayload({ source: 'online' })); // newest ends first
  await tick();
  assert.equal(app.els['btn-search'].disabled, true); // older still running
  methodSave.resolve(locationPayload({ source: 'online' }));
  await tick();
  assert.equal(app.els['btn-search'].disabled, false);
});

test('small: enabling tracking writes no day record; checking a prayer does', async () => {
  const app = await loadedApp({ handlers: {
    set_tracking_enabled: (args) => shellPayload({
      tracking_enabled: args.enabled, tracking: {}
    }),
    set_tracking_prayer: (args) => shellPayload({
      tracking_enabled: true,
      tracking: { [args.dateKey]: { fajr: args.value, dhuhr: false,
        asr: false, maghrib: false, isha: false } }
    })
  } });
  app.els['chk-tracking'].checked = true;
  app.els['chk-tracking'].fire('change');
  await tick();
  const toggle = app.callsFor('set_tracking_enabled')[0].args;
  assert.deepEqual(Object.keys(toggle).sort(),
    ['enabled', 'expectedImportCount']);
  assert.equal(toggle.enabled, true);
  assert.equal(toggle.expectedImportCount, 0);
  const fajr = app.els['tracking-checks']
    .querySelectorAll('[data-tracking-prayer]')
    .find((b) => b.dataset.trackingPrayer === 'fajr');
  fajr.checked = true;
  fajr.fire('change');
  await tick();
  const mark = app.callsFor('set_tracking_prayer')[0].args;
  assert.equal(typeof mark.dateKey, 'string');
  assert.equal(mark.prayer, 'fajr');
  assert.equal(mark.value, true);
  assert.equal(mark.expectedImportCount, 0);
  assert.deepEqual(Object.keys(mark).sort(),
    ['dateKey', 'expectedImportCount', 'prayer', 'value']);
});

test('small: successful update install without restart clears installing status', async () => {
  const install = deferred();
  const app = await loadedApp({ handlers: {
    install_update: () => install.promise
  } });
  app.els['btn-install-update'].hidden = false;
  app.els['btn-install-update'].click();
  await tick();
  assert.equal(app.els['update-status'].textContent, I.t('ar', 'updateInstalling'));
  install.resolve(null);
  await tick();
  assert.equal(app.els['update-status'].textContent, '');
  assert.equal(app.els['btn-install-update'].hidden, true);
});

test('small: location after import replaces old place; failed re-read says unknown', async () => {
  let loadCalls = 0;
  const app = await loadedApp({ handlers: {
    load_state: () => (++loadCalls === 1
      ? locationPayload()
      : locationPayload({
        location_label: 'Muscat، Oman', timezone: 'Asia/Muscat',
        latitude: 23.588, longitude: 58.3829 })),
    import_settings: () => shellPayload({ language: 'en' })
  } });
  app.els['btn-import-settings'].click(); // arm
  await tick();
  app.els['btn-import-settings'].click(); // confirm
  await tick();
  assert.ok(app.els['panel-current-label'].textContent.includes('Muscat'));

  let loadCalls2 = 0;
  const app2 = await loadedApp({ handlers: {
    load_state: () => (++loadCalls2 === 1
      ? locationPayload() : Promise.reject('io_error')),
    import_settings: () => shellPayload({ language: 'en' })
  } });
  app2.els['btn-import-settings'].click();
  await tick();
  app2.els['btn-import-settings'].click();
  await tick();
  assert.equal(app2.els['panel-current-label'].textContent,
    I.t('en', 'locationUnknown'));
});
