'use strict';
// Round 13 settings batch (audit 2026-12-23 round 13,
// settings window): unknown-at-click import counter
// captured before refreshShell (medium 4, incl. the
// debounced alert/feature capture at the click), armed
// import summary leaving the message queue on expiry,
// geolocation defer bound ending visibly, list_monitors
// not re-read on broadcast echo, manual update check
// not clearing a pending-install lock, normalizeSettings
// alias priority (highest level wins), basic
// accessibility labels, and the two safe suspects
// (never-settling save timing out of backupBusy,
// refreshShell in-flight guard, bare timezone not
// marking the place known). The settings window runs
// in a vm against a light fake DOM + fake Rust store
// (harness adapted from round12-js), so the races are
// exercised, not grepped.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const L = require('../src/logic.js');
const I = require('../src/i18n.js');
const C = require('../src/calc.js');
const S = require('../src/settings.js');

const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
const tick = async () => {
  for (let i = 0; i < 10; i++) await new Promise(setImmediate);
};
const TODAY = L.dateKey(L.zonedNow(new Date(), 'Africa/Cairo'));
const day = (over = {}) => Object.assign(
  { fajr: false, dhuhr: false, asr: false, maghrib: false, isha: false },
  over);
const clone = (v) => JSON.parse(JSON.stringify(v));
const ar = (key) => I.t('ar', key);
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// ---------- light fake DOM ----------
function matchesSimple(el, sel) {
  const attr = /^([a-z]+)?\[([^\]]+)\]$/.exec(sel);
  if (attr) {
    if (attr[1] && el.tagName !== attr[1].toUpperCase()) return false;
    const key = attr[2].replace(/^data-/, '')
      .replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    return el.dataset[key] !== undefined;
  }
  if (sel.startsWith('.')) {
    return (el.className || '').split(/\s+/).includes(sel.slice(1))
      || el.classList.contains(sel.slice(1));
  }
  if (sel.startsWith('#')) return el.id === sel.slice(1);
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
    this.style = { props: {}, setProperty(k, v) { this.props[k] = v; } };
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
      remove: (c) => set.delete(c),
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
    this['attr_' + k] = v;
  }
  removeAttribute(k) { delete this['attr_' + k]; }
  getAttribute(k) { return this['attr_' + k]; }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  fire(t, ev = {}) { (this.listeners[t] || []).slice().forEach((f) => f(ev)); }
  click(detail = 1) { this.fire('click', { detail, target: this }); }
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
  scrollIntoView() {}
}
function makeDoc() {
  const doc = {
    activeElement: null,
    listeners: {},
    createElement: (tag) => new El(tag, doc),
    createTextNode: (text) => {
      const n = new El('#text', doc); n._text = String(text); return n;
    },
    getElementById(id) {
      let found = null;
      const walk = (n) => {
        if (found) return;
        if (n.id === id) { found = n; return; }
        n.children.forEach(walk);
      };
      walk(doc.documentElement);
      return found;
    },
    addEventListener(t, f) { (doc.listeners[t] ||= []).push(f); },
    querySelectorAll: (sel) => doc.body.querySelectorAll(sel),
    querySelector: (sel) => doc.body.querySelector(sel)
  };
  doc.documentElement = new El('html', doc);
  doc.documentElement.lang = 'ar';
  doc.body = new El('body', doc);
  doc.documentElement.appendChild(doc.body);
  return doc;
}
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
function makeStore(over = {}) {
  return Object.assign({
    enabled: true, tracking: { [TODAY]: day() }, gen: 0, shellOver: {},
    importCount: 0
  }, over);
}
function storeShell(store, over = {}) {
  return shellPayload(Object.assign({
    tracking_enabled: store.enabled,
    tracking: clone(store.tracking),
    import_applied_count: store.importCount,
    generation: ++store.gen
  }, store.shellOver, over));
}
function syncPayload(store, over = {}) {
  return Object.assign({
    location_label: 'بنها، مصر', location_kind: 'city',
    latitude: 30.4668, longitude: 31.1848, timezone: 'Africa/Cairo',
    method: 5, scale: 1, generation: ++store.gen, days: {}
  }, over);
}
const SETTINGS_IDS = ['panel-current-label', 'btn-current-location',
  'input-city', 'input-country', 'btn-search', 'panel-message',
  'panel-shell-status', 'chk-reminder', 'sel-asr-school', 'chk-adhan',
  'rng-adhan-volume', 'btn-stop-adhan', 'btn-preview-adhan', 'chk-prayer-notification',
  'sel-dst-mode', 'sel-language', 'sel-calc-method', 'sel-muezzin',
  'sel-theme', 'sel-settings-theme', 'rng-font-scale', 'sel-hijri-adjust', 'offset-rows',
  'btn-reset-offsets', 'sel-ramadan-mode', 'chk-ramadan-reminder',
  'sel-high-lat', 'input-shortcut-toggle', 'input-shortcut-stop',
  'shortcut-error', 'btn-export-settings', 'btn-import-settings',
  'about-version', 'chk-auto-update', 'btn-check-updates',
  'btn-install-update', 'update-status', 'btn-open-releases',
  'btn-open-repo', 'btn-open-support', 'chk-tracking', 'tracking-body',
  'tracking-checks', 'tracking-stats', 'btn-reset-tracking',
  'sel-monitor', 'chk-autostart', 'chk-tray'];
function createSettings(store, calls, overrides = {}, opts = {}) {
  const doc = makeDoc();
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
  for (const id of SETTINGS_IDS) {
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
  const handlers = Object.assign({
    get_shell_state: () => storeShell(store),
    load_state: () => syncPayload(store),
    set_tracking_prayer: (args) => {
      if (!store.enabled) throw 'tracking_disabled';
      if (!store.tracking[args.dateKey]) store.tracking[args.dateKey] = day();
      store.tracking[args.dateKey][args.prayer] = args.value;
      return storeShell(store);
    },
    set_tracking_enabled: (args) => {
      store.enabled = args.enabled;
      return storeShell(store);
    },
    reset_tracking: () => { store.tracking = {}; return storeShell(store); },
    list_monitors: () => [],
    notify_settings_changed: () => null,
    check_update: () => null
  }, overrides);
  const invoke = (cmd, args) => {
    calls.push({ cmd, args });
    const h = handlers[cmd] || (() => storeShell(store));
    try { return Promise.resolve(h(args)); }
    catch (e) { return Promise.reject(e); }
  };
  const eventListeners = {};
  let timerId = 0;
  const timers = new Map();
  const intervals = [];
  const sandbox = {
    document: doc,
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', platform: 'Win32',
      geolocation: opts.geolocation || null },
    location: { search: '' },
    localStorage: { getItem: () => null, setItem() {} },
    PrayerLogic: L, MeeqatI18n: I, PrayerCalc: C,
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
    setTimeout: (fn, ms) => {
      const id = ++timerId; timers.set(id, { fn, ms }); return id;
    },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return ++timerId; },
    clearInterval() {},
    addEventListener() {}
  };
  if (opts.fakeNow) {
    const RealDate = Date;
    sandbox.Date = class extends RealDate {
      static now() { return opts.fakeNow(); }
    };
  }
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src('settings.js'), sandbox);
  vm.runInContext(src('settings-app.js'), sandbox);
  return {
    els, doc, pages, sandbox,
    callsFor: (cmd) => calls.filter((c) => c.cmd === cmd),
    fireEvent(name, payload) {
      (eventListeners[name] || []).slice().forEach((f) => f({ payload }));
    },
    runTimersMs(ms) {
      for (const [id, t] of [...timers.entries()]) {
        if (t.ms === ms) { timers.delete(id); t.fn(); }
      }
    },
    runInterval(ms) {
      intervals.filter((i) => i.ms === ms).forEach((i) => i.fn());
    },
    trackingBox(key) {
      return els['tracking-checks']
        .querySelectorAll('[data-tracking-prayer]')
        .find((b) => b.dataset.trackingPrayer === key);
    },
    sectionMessage(name) {
      if (name === 'location') return els['panel-message'].textContent;
      const p = pages[name].querySelectorAll('.message')[0];
      return p ? p.textContent : '';
    },
    sectionMessageNode(name) {
      if (name === 'location') return els['panel-message'];
      return pages[name].querySelectorAll('.message')[0] || null;
    }
  };
}

// ---------- medium 4: unknown counter at the click ----------
test('medium4) unknown counter: import during refresh is not stomped', async () => {
  const store = makeStore({ importCount: 0 });
  // Startup shell carries NO counter (older payload).
  store.shellOver = { import_applied_count: undefined };
  const calls = [];
  let shellReads = 0;
  const settings = createSettings(store, calls, {
    get_shell_state: () => {
      shellReads++;
      if (shellReads === 1) return storeShell(store);
      // The refresh snapshot is POST-import: counter 1,
      // autostart back ON (the imported value).
      store.shellOver = {};
      store.importCount = 1;
      return storeShell(store, { autostart: true });
    },
    set_autostart: () => storeShell(store, { autostart: false })
  });
  await tick();
  settings.els['chk-autostart'].checked = false;
  settings.els['chk-autostart'].fire('change');
  await tick();
  assert.equal(settings.callsFor('set_autostart').length, 0,
    'pre-import value never sent with the post-refresh counter');
  assert.equal(settings.sectionMessage('appearance'), ar('saveFailed'),
    'the dropped change fails visibly, not silently');
  assert.equal(settings.els['chk-autostart'].checked, true,
    'controls repaint to the imported truth');
});

test('medium4) debounced alert save captures counter at the click', async () => {
  const store = makeStore({ importCount: 0 });
  const calls = [];
  const settings = createSettings(store, calls, {
    set_alert_settings: (args) => {
      if (args.expectedImportCount !== store.importCount) {
        throw 'import_applied';
      }
      return storeShell(store, { adhan_enabled: args.adhanEnabled });
    }
  });
  await tick();
  settings.els['chk-adhan'].checked = false;
  settings.els['chk-adhan'].fire('change'); // click; debounce pending
  // Import applies inside the debounce window; its
  // broadcast refresh updates the known counter to 1.
  store.importCount = 1;
  store.shellOver = { adhan_enabled: true };
  settings.fireEvent('settings-changed', {});
  await tick();
  settings.runTimersMs(300); // debounced save runs now
  await tick();
  const found = settings.callsFor('set_alert_settings');
  assert.equal(found.length, 1);
  assert.equal(found[0].args.expectedImportCount, 0,
    'click-time counter, not the post-import one');
  assert.equal(settings.sectionMessage('adhan'),
    ar('changeSupersededByImport'),
    'Rust refusal is shown, imported value kept');
});

// ---------- small: armed summary leaves the queue ----------
test('small) expired armed import summary does not linger in queue', async () => {
  const store = makeStore();
  const calls = [];
  let nowMs = 1000000;
  const syncGate = deferred();
  const settings = createSettings(store, calls, {
    sync_location: () => syncGate.promise,
    export_settings: () => true
  }, { fakeNow: () => nowMs });
  await tick();
  // Arm the import: summary is the visible head.
  settings.els['btn-import-settings'].click();
  await tick();
  assert.equal(settings.sectionMessage('shortcuts'), ar('importConfirm'));
  // A priority message jumps ahead of the summary
  // (export refused while a location sync is pending).
  settings.els['input-city'].value = 'Benha';
  settings.els['input-country'].value = 'Egypt';
  settings.els['btn-search'].click();
  await tick();
  settings.els['btn-export-settings'].click();
  await tick();
  assert.equal(settings.sectionMessage('shortcuts'),
    ar('exportWaitingLocation'));
  // The arm expires while the summary sits behind it.
  nowMs += 16000;
  settings.runTimersMs(15000);
  await tick();
  // Dismissing the head must NOT reveal the dead summary.
  settings.sectionMessageNode('shortcuts').click();
  assert.notEqual(settings.sectionMessage('shortcuts'),
    ar('importConfirm'), 'expired summary is gone from the queue');
  assert.equal(settings.sectionMessage('shortcuts'), '');
  syncGate.resolve(syncPayload(store));
  await tick();
});

// ---------- small: geolocation defer bound ----------
test('small) geolocation defer during backup ends with a message', async () => {
  const store = makeStore();
  const calls = [];
  const saveGate = deferred();
  let geoCallback = null;
  const settings = createSettings(store, calls, {
    set_feature_settings: () => saveGate.promise,
    sync_location: () => syncPayload(store)
  }, { geolocation: { getCurrentPosition: (ok) => { geoCallback = ok; } } });
  await tick();
  // A feature save that never settles yet.
  settings.els['sel-ramadan-mode'].value = 'on';
  settings.els['sel-ramadan-mode'].fire('change');
  settings.runTimersMs(300);
  await tick();
  // Geo fix requested, then import arm starts a backup
  // window whose flush waits on that save (epoch not
  // bumped: no import has happened).
  settings.els['btn-current-location'].click();
  await tick();
  settings.els['btn-import-settings'].click();
  await tick();
  geoCallback({ coords: { latitude: 30.4668, longitude: 31.1848 } });
  await tick();
  // 240 deferrals of 250 ms = the ~60 s bound.
  for (let i = 0; i < 245; i++) settings.runTimersMs(250);
  await tick();
  assert.equal(settings.callsFor('sync_location').length, 0,
    'fix never syncs over the backup window');
  assert.equal(settings.els['panel-message'].textContent,
    ar('geoCancelledByBackup'),
    'the drop is honest and visible, not silent');
});

// ---------- small: list_monitors on broadcast echo ----------
test('small) list_monitors not re-read on save broadcast echo', async () => {
  const store = makeStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    list_monitors: () => [{ name: 'HDMI-1', width: 1920, height: 1080,
      primary: true }]
  });
  await tick();
  assert.equal(settings.callsFor('list_monitors').length, 1,
    'initial read');
  // Our own save + its settings-changed echo.
  settings.els['sel-theme'].value = 'light';
  settings.els['sel-theme'].fire('change');
  settings.runTimersMs(300);
  await tick();
  settings.fireEvent('settings-changed', {});
  await tick();
  assert.equal(settings.callsFor('list_monitors').length, 1,
    'broadcast echo does not re-read monitors');
  // An external saved-monitor change DOES re-read (the
  // new name may be unknown to the cached list).
  store.shellOver = { monitor_name: 'DP-1' };
  settings.fireEvent('settings-changed', {});
  await tick();
  assert.equal(settings.callsFor('list_monitors').length, 2,
    'external monitor change re-reads once');
});

// ---------- small: update check vs pending install ----------
test('small) manual check does not clear pending-install lock', async () => {
  const store = makeStore();
  const calls = [];
  let checkResult = { version: '9.9.9' };
  const settings = createSettings(store, calls, {
    check_update: () => checkResult,
    install_update: () => { throw 'update_install_timeout'; }
  });
  await tick();
  settings.els['btn-check-updates'].click();
  await tick();
  assert.equal(settings.els['btn-install-update'].disabled, false);
  settings.els['btn-install-update'].click();
  await tick();
  assert.equal(settings.els['btn-install-update'].disabled, true,
    'installer still running after timeout');
  // Manual check still sees a version available: that
  // must not unlock a second install.
  settings.els['btn-check-updates'].click();
  await tick();
  assert.equal(settings.els['btn-install-update'].hidden, false);
  assert.equal(settings.els['btn-install-update'].disabled, true,
    'check verdict did not clear the install lock');
  settings.els['btn-install-update'].click();
  await tick();
  assert.equal(settings.callsFor('install_update').length, 1,
    'no second install attempt');
  // An up-to-date verdict settles the lock (installed).
  checkResult = null;
  settings.els['btn-check-updates'].click();
  await tick();
  assert.equal(settings.els['btn-install-update'].hidden, true);
});

// ---------- small: alias priority in normalizeSettings ----------
test('small) normalizeSettings: highest level wins over alias', () => {
  // Top-level alias beats nested canonical key.
  const a = S.normalizeSettings({
    lat: 1, lng: 2, name: 'Top',
    location: { latitude: 30, longitude: 31, location_label: 'Nested' }
  });
  assert.equal(a.latitude, 1);
  assert.equal(a.longitude, 2);
  assert.equal(a.location_label, 'Top');
  // Within one level the canonical key beats its alias.
  const b = S.normalizeSettings({ latitude: 3, lat: 4 });
  assert.equal(b.latitude, 3);
  // Explicit null at the top (alias form) still wins
  // over a stale nested canonical value (round 12).
  const c = S.normalizeSettings({
    lat: null, location: { latitude: 30 }
  });
  assert.equal(c.latitude, null);
  // Absent at higher levels still falls through.
  const d = S.normalizeSettings({
    location: { lat: 5 },
    saved_location: { latitude: 6, name: 'Saved' }
  });
  assert.equal(d.latitude, 5);
  assert.equal(d.location_label, 'Saved');
});

// ---------- small: accessibility labels ----------
test('small) offset buttons and section message are labelled', async () => {
  const store = makeStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    set_ui_settings: () => { throw 'io_error'; }
  });
  await tick();
  const buttons = settings.els['offset-rows']
    .querySelectorAll('[data-offset-btn]');
  const fajrMinus = buttons.find((b) => b.dataset.offsetBtn === 'fajr:-1');
  const fajrPlus = buttons.find((b) => b.dataset.offsetBtn === 'fajr:1');
  const ishaPlus = buttons.find((b) => b.dataset.offsetBtn === 'isha:1');
  assert.ok(fajrMinus.getAttribute('aria-label')
    .includes(I.NAMES.ar.fajr), fajrMinus.getAttribute('aria-label'));
  assert.ok(fajrMinus.getAttribute('aria-label').includes('-1'));
  assert.ok(fajrPlus.getAttribute('aria-label')
    .includes(I.NAMES.ar.fajr));
  assert.ok(ishaPlus.getAttribute('aria-label')
    .includes(I.NAMES.ar.isha), 'labels are per-prayer, not duplicated');
  // A section message names its close action and is
  // keyboard-dismissible; empty leaves the tab order.
  settings.els['sel-theme'].value = 'light';
  settings.els['sel-theme'].fire('change');
  settings.runTimersMs(300);
  await tick();
  const node = settings.sectionMessageNode('appearance');
  assert.equal(node.textContent, ar('saveFailed'));
  assert.ok(node.getAttribute('aria-label')
    .includes(ar('saveFailed')), node.getAttribute('aria-label'));
  assert.ok(node.getAttribute('aria-label').includes(ar('quit')),
    'close action is named');
  assert.equal(node.getAttribute('tabindex'), '0');
  node.fire('keydown', { key: 'Escape', preventDefault() {} });
  assert.equal(node.textContent, '');
  assert.equal(node.getAttribute('tabindex'), '-1',
    'empty message is not invisible-but-focusable');
  assert.equal(node.getAttribute('aria-label'), '');
});

// ---------- suspect: never-settling save vs backup ----------
test('suspect) backup flush times out instead of backupBusy forever', async () => {
  const store = makeStore();
  const calls = [];
  const saveGate = deferred();
  const settings = createSettings(store, calls, {
    set_feature_settings: () => saveGate.promise,
    export_settings: () => true
  });
  await tick();
  settings.els['sel-ramadan-mode'].value = 'on';
  settings.els['sel-ramadan-mode'].fire('change');
  settings.runTimersMs(300); // save in flight, never settles
  await tick();
  settings.els['btn-export-settings'].click();
  await tick();
  assert.equal(settings.callsFor('export_settings').length, 0);
  assert.equal(settings.els['btn-export-settings'].disabled, true,
    'backup window is busy while waiting');
  settings.runTimersMs(30000); // flush deadline
  await tick();
  assert.equal(settings.callsFor('export_settings').length, 0,
    'export aborted, stale state not captured');
  assert.equal(settings.sectionMessage('shortcuts'),
    ar('backupAbortedSaveFailed'), 'timeout abort is visible');
  assert.equal(settings.els['btn-export-settings'].disabled, false,
    'backupBusy released');
  assert.equal(settings.els['btn-import-settings'].disabled, false);
});

// ---------- suspect: refreshShell in-flight guard ----------
test('suspect) refreshShell coalesces while a read hangs', async () => {
  const store = makeStore();
  const calls = [];
  const gate = deferred();
  let shellReads = 0;
  const settings = createSettings(store, calls, {
    get_shell_state: () => {
      shellReads++;
      return shellReads === 1 ? gate.promise : storeShell(store);
    }
  });
  await tick();
  assert.equal(shellReads, 1);
  // The 30 s retry interval fires repeatedly while the
  // first read hangs: no accumulation.
  settings.runInterval(30000);
  settings.runInterval(30000);
  settings.runInterval(30000);
  await tick();
  assert.equal(shellReads, 1, 'one in-flight read, shared');
  // An external broadcast during the hang queues exactly
  // one follow-up read.
  settings.fireEvent('settings-changed', {});
  await tick();
  assert.equal(shellReads, 1);
  gate.resolve(storeShell(store));
  await tick();
  assert.equal(shellReads, 2,
    'exactly one queued external follow-up ran');
  assert.equal(settings.els['chk-autostart'].disabled, false,
    'shell loaded after the hang resolved');
});

// ---------- suspect: bare timezone is not a known place ----------
test('suspect) timezone alone does not mark the place known', async () => {
  for (const tz of ['', 'Europe/Paris']) {
    const store = makeStore();
    const calls = [];
    const settings = createSettings(store, calls, {
      load_state: () => ({
        timezone: tz, method: 5, scale: 1,
        generation: ++store.gen, days: {}
      })
    });
    await tick();
    assert.equal(settings.els['panel-current-label'].textContent,
      ar('locationUnknown'),
      'timezone ' + JSON.stringify(tz)
        + ' alone must not present Benha as current');
  }
});

// ---------- round 14 suspect: refreshShell timeout ----------
test('round14 suspect) hung refreshShell times out, slot frees, late reply ignored', async () => {
  const store = makeStore();
  const calls = [];
  const gate = deferred();
  let shellReads = 0;
  const settings = createSettings(store, calls, {
    get_shell_state: () => {
      shellReads++;
      return shellReads === 1 ? gate.promise
        : storeShell(store, { autostart: false });
    }
  });
  await tick();
  assert.equal(shellReads, 1);
  assert.equal(settings.els['chk-autostart'].disabled, true,
    'controls wait for the first shell read');
  // The read never settles: at the timeout it is abandoned
  // as a visible failure instead of blocking every later
  // refresh forever.
  settings.runTimersMs(15000);
  await tick();
  assert.equal(settings.sectionMessage('location'),
    ar('loadStateFailed'), 'timeout fails visibly');
  assert.equal(settings.els['chk-autostart'].disabled, true);
  // The 30 s retry now starts a FRESH read (slot freed).
  settings.runInterval(30000);
  await tick();
  assert.equal(shellReads, 2, 'retry is a new read, not the hung one');
  assert.equal(settings.els['chk-autostart'].disabled, false,
    'shell loaded from the retry');
  assert.equal(settings.els['chk-autostart'].checked, false);
  // The abandoned first reply landing late must not apply
  // over the newer state.
  gate.resolve(storeShell(store, { autostart: true }));
  await tick();
  assert.equal(settings.els['chk-autostart'].checked, false,
    'late abandoned reply never applies');
});

test('round14 suspect) queued external follow-up runs after refreshShell timeout', async () => {
  const store = makeStore();
  const calls = [];
  const gate = deferred();
  let shellReads = 0;
  const settings = createSettings(store, calls, {
    get_shell_state: () => {
      shellReads++;
      return shellReads === 1 ? gate.promise : storeShell(store);
    }
  });
  await tick();
  // External broadcast mid-hang queues one follow-up; the
  // timeout must release it, not strand it behind the hang.
  settings.fireEvent('settings-changed', {});
  await tick();
  assert.equal(shellReads, 1);
  settings.runTimersMs(15000);
  await tick();
  assert.equal(shellReads, 2,
    'queued follow-up ran as a fresh read after the timeout');
  assert.equal(settings.els['chk-autostart'].disabled, false);
});

// ---------- round 14 small: second location ask ----------
test('round14 small) second location ask updates known/label both ways', async () => {
  // Settings starts on Africa/Cairo; pick a zone whose civil
  // date certainly differs right now (Kiritimati UTC+14 is
  // tomorrow once Cairo passes noon, Niue UTC-11 is
  // yesterday before Cairo 13:00) so the first payload's
  // timezone forces the re-ask for the correct date.
  const cairo = L.zonedNow(new Date(), 'Africa/Cairo');
  const zone = (cairo.getHours() * 60 + cairo.getMinutes() >= 750)
    ? 'Pacific/Kiritimati' : 'Pacific/Niue';
  const cleared = { timezone: zone, location_label: null,
    latitude: null, longitude: null, location_kind: null };
  // A place learned only from the second payload is known.
  {
    const store = makeStore();
    const calls = [];
    let reads = 0;
    const settings = createSettings(store, calls, {
      load_state: () => {
        reads++;
        return reads === 1 ? syncPayload(store, cleared)
          : syncPayload(store, { timezone: zone,
            location_label: 'مكان الثاني', latitude: 1.5,
            longitude: 2.5, location_kind: 'city' });
      }
    });
    await tick();
    assert.equal(reads, 2, 'second ask happened');
    const asks = settings.callsFor('load_state');
    assert.notEqual(asks[0].args.today, asks[1].args.today,
      're-ask carries the real-zone date');
    assert.equal(settings.els['panel-current-label'].textContent,
      'مكان الثاني');
  }
  // A label the second payload explicitly clears reads
  // «unknown», never the Benha default under a known flag.
  {
    const store = makeStore();
    const calls = [];
    let reads = 0;
    const settings = createSettings(store, calls, {
      load_state: () => {
        reads++;
        return reads === 1
          ? syncPayload(store, { timezone: zone })
          : syncPayload(store, cleared);
      }
    });
    await tick();
    assert.equal(reads, 2, 'second ask happened');
    assert.equal(settings.els['panel-current-label'].textContent,
      ar('locationUnknown'),
      'cleared label must not pose as the Benha default');
  }
});

// ---------- round 15 medium (interface 4): location read timeout ----------
test('round15 medium4) hung load_state times out; periodic retry launches a fresh read', async () => {
  const store = makeStore();
  const calls = [];
  const gate = deferred();
  let reads = 0;
  const settings = createSettings(store, calls, {
    load_state: () => {
      reads++;
      return reads === 1 ? gate.promise
        : syncPayload(store, { location_label: 'مكان جديد',
          latitude: 1.5, longitude: 2.5, location_kind: 'city' });
    }
  });
  await tick();
  assert.equal(reads, 1);
  assert.equal(settings.els['panel-current-label'].textContent,
    ar('locationUnknown'));
  // Before the timeout the 30 s retry still just joins
  // the in-flight read — no accumulation.
  settings.runInterval(30000);
  await tick();
  assert.equal(reads, 1, 'retry joins the hung read, no pile-up');
  // The read never settles: at the timeout it is
  // abandoned as a visible failure and the slot frees.
  settings.runTimersMs(15000);
  await tick();
  assert.equal(reads, 1, 'timeout itself starts no new read');
  assert.equal(settings.sectionMessage('location'),
    ar('loadStateFailed'), 'timeout fails visibly');
  assert.equal(settings.els['panel-current-label'].textContent,
    ar('locationUnknown'),
    'Benha default never poses as current');
  // The next periodic retry now launches a FRESH
  // load_state instead of joining the hung one forever.
  settings.runInterval(30000);
  await tick();
  assert.equal(reads, 2, 'periodic retry is a new read');
  assert.equal(settings.els['panel-current-label'].textContent,
    'مكان جديد', 'retry place applies');
  assert.equal(settings.sectionMessage('location'), '',
    'failure message cleared by the successful retry');
});

test('round15 medium4) late abandoned reply never stomps the newer place', async () => {
  const store = makeStore();
  const calls = [];
  const gate = deferred();
  let reads = 0;
  const settings = createSettings(store, calls, {
    load_state: () => {
      reads++;
      return reads === 1 ? gate.promise
        : syncPayload(store, { location_label: 'المكان الأحدث',
          latitude: 3.5, longitude: 4.5, location_kind: 'city' });
    }
  });
  await tick();
  settings.runTimersMs(15000); // abandon the hung first read
  await tick();
  settings.runInterval(30000); // fresh retry applies the newer place
  await tick();
  assert.equal(reads, 2);
  assert.equal(settings.els['panel-current-label'].textContent,
    'المكان الأحدث');
  // The abandoned reply lands late carrying an OLDER
  // place but a FRESHER generation stamp (created in
  // Rust after the retry's payload): only the
  // abandonment guard can stop it, and it must.
  gate.resolve(syncPayload(store, { location_label: 'المكان القديم',
    latitude: 9.5, longitude: 9.5, location_kind: 'city' }));
  await tick();
  assert.equal(settings.els['panel-current-label'].textContent,
    'المكان الأحدث', 'late abandoned reply is ignored entirely');
  assert.equal(reads, 2, 'no second ask follows the late reply');
  assert.equal(settings.sectionMessage('location'), '');
});

test('round15 medium4) partial import with hung location read unlocks controls', async () => {
  const store = makeStore();
  const calls = [];
  const gate = deferred();
  let reads = 0;
  const settings = createSettings(store, calls, {
    import_settings: () => {
      throw 'import_partial_settings_applied_cache_save_failed';
    },
    load_state: () => {
      reads++;
      if (reads === 1) return syncPayload(store);
      // The forced post-import re-read hangs; the
      // periodic retry after it answers with the
      // imported place.
      return reads === 2 ? gate.promise
        : syncPayload(store, { location_label: 'مكان مستورد',
          latitude: 5.5, longitude: 6.5, location_kind: 'city' });
    }
  });
  await tick();
  settings.els['btn-import-settings'].click(); // arm
  await tick();
  settings.els['btn-import-settings'].click(); // confirm
  await tick();
  assert.equal(settings.callsFor('import_settings').length, 1);
  assert.equal(reads, 2, 'forced location re-read started');
  // Shell re-read landed, location read hung: controls
  // stay locked while the wait is still bounded-live.
  assert.equal(settings.els['chk-reminder'].disabled, true);
  assert.equal(settings.els['btn-import-settings'].disabled, true);
  // At the location timeout Promise.all settles: the
  // partial message shows and backupBusy releases
  // instead of disabling every control forever.
  settings.runTimersMs(15000);
  await tick();
  assert.equal(settings.sectionMessage('shortcuts'),
    ar('importPartialApplied'));
  assert.equal(settings.els['chk-reminder'].disabled, false,
    'controls unlock after the location timeout');
  assert.equal(settings.els['btn-import-settings'].disabled, false);
  assert.equal(settings.els['panel-current-label'].textContent,
    ar('locationUnknown'),
    'forced read that timed out reads unknown, not the old place');
  // The periodic retry recovers the imported place.
  settings.runInterval(30000);
  await tick();
  assert.equal(reads, 3);
  assert.equal(settings.els['panel-current-label'].textContent,
    'مكان مستورد');
  assert.equal(settings.sectionMessage('location'), '');
  // The abandoned forced read rejecting late must not
  // repaint «unknown» + failure over the recovered
  // place (it was force=true, so unguarded it would).
  gate.reject('late_failure');
  await tick();
  assert.equal(settings.els['panel-current-label'].textContent,
    'مكان مستورد', 'late abandoned rejection is ignored');
  assert.equal(settings.sectionMessage('location'), '');
  assert.equal(settings.els['chk-reminder'].disabled, false);
});

test('round15 medium4) forced re-read queued behind hung read runs fresh after timeout', async () => {
  const store = makeStore();
  const calls = [];
  const gate = deferred();
  let reads = 0;
  const settings = createSettings(store, calls, {
    import_settings: () => {
      throw 'import_partial_settings_applied_cache_save_failed';
    },
    load_state: () => {
      reads++;
      // Startup read hangs; the queued forced re-read
      // after the partial import answers.
      return reads === 1 ? gate.promise
        : syncPayload(store, { location_label: 'مكان مستورد',
          latitude: 5.5, longitude: 6.5, location_kind: 'city' });
    }
  });
  await tick();
  assert.equal(reads, 1, 'startup read hung');
  settings.els['btn-import-settings'].click(); // arm
  await tick();
  settings.els['btn-import-settings'].click(); // confirm
  await tick();
  assert.equal(settings.callsFor('import_settings').length, 1);
  assert.equal(reads, 1,
    'forced re-read queues behind the hung startup read');
  assert.equal(settings.els['chk-reminder'].disabled, true,
    'controls locked while both re-reads are pending');
  // Timeout abandons the startup read; the queued
  // forced re-read then launches as a fresh load_state
  // (not a join of the dead slot) and Promise.all
  // settles, releasing backupBusy.
  settings.runTimersMs(15000);
  await tick();
  assert.equal(reads, 2, 'queued forced re-read ran fresh');
  assert.equal(settings.sectionMessage('shortcuts'),
    ar('importPartialApplied'));
  assert.equal(settings.els['chk-reminder'].disabled, false,
    'controls unlock once the queued re-read lands');
  assert.equal(settings.els['panel-current-label'].textContent,
    'مكان مستورد');
});

// ---------- round 24 small 1: asr/method save failure vs flush ----------
// The asr/method catches used to swallow the rejection, so
// flushPendingSaves resolved saved=true and export/import
// completed over a change Rust never persisted. They now
// rethrow like every other tracked save (cleanup still
// runs), so a flush waiting on them aborts visibly.
test('round24 small1) failed asr save aborts export; success passes', async () => {
  // Failure while the export flush is waiting.
  {
    const store = makeStore();
    const calls = [];
    const gate = deferred();
    const settings = createSettings(store, calls, {
      set_asr_school: () => gate.promise,
      export_settings: () => true
    });
    await tick();
    settings.els['sel-asr-school'].value = '1';
    settings.els['sel-asr-school'].fire('change');
    await tick();
    settings.els['btn-export-settings'].click();
    await tick();
    assert.equal(settings.callsFor('export_settings').length, 0,
      'export waits on the in-flight asr save');
    gate.reject('io_error');
    await tick();
    assert.equal(settings.callsFor('export_settings').length, 0,
      'failed asr save aborts the export, stale state not captured');
    assert.equal(settings.sectionMessage('shortcuts'),
      ar('backupAbortedSaveFailed'), 'abort is visible');
    assert.equal(settings.els['sel-asr-school'].value, '0',
      'select reverted to the persisted school');
    assert.equal(settings.sectionMessage('location'), ar('saveFailed'),
      'save failure itself is shown');
    assert.equal(settings.els['btn-export-settings'].disabled, false,
      'backupBusy released after the abort');
    assert.equal(settings.els['btn-search'].disabled, false,
      'pending/sync bookkeeping settled despite the rethrow');
  }
  // Success: the same flush passes and the export runs.
  {
    const store = makeStore();
    const calls = [];
    const gate = deferred();
    const settings = createSettings(store, calls, {
      set_asr_school: () => gate.promise,
      export_settings: () => true
    });
    await tick();
    settings.els['sel-asr-school'].value = '1';
    settings.els['sel-asr-school'].fire('change');
    await tick();
    settings.els['btn-export-settings'].click();
    await tick();
    gate.resolve(syncPayload(store));
    await tick();
    assert.equal(settings.callsFor('export_settings').length, 1,
      'successful asr save lets the export through');
    assert.equal(settings.sectionMessage('shortcuts'), ar('backupDone'));
    assert.equal(settings.els['sel-asr-school'].value, '1');
    assert.equal(settings.els['btn-search'].disabled, false);
  }
});

test('round24 small1) failed method save aborts import; success passes', async () => {
  // Failure while the import-arm flush is waiting.
  {
    const store = makeStore();
    const calls = [];
    const gate = deferred();
    const settings = createSettings(store, calls, {
      set_calc_method: () => gate.promise,
      import_settings: () => syncPayload(store)
    });
    await tick();
    settings.els['sel-calc-method'].value = '5';
    settings.els['sel-calc-method'].fire('change');
    await tick();
    settings.els['btn-import-settings'].click(); // arm attempt
    await tick();
    gate.reject('io_error');
    await tick();
    assert.equal(settings.callsFor('import_settings').length, 0,
      'failed method save aborts before any import');
    assert.equal(settings.sectionMessage('shortcuts'),
      ar('backupAbortedSaveFailed'), 'abort is visible, not armed');
    assert.equal(settings.els['sel-calc-method'].value, 'auto',
      'select reverted to the persisted method');
    assert.equal(settings.sectionMessage('location'), ar('saveFailed'));
    assert.equal(settings.els['btn-import-settings'].disabled, false,
      'backupBusy released after the abort');
    assert.equal(settings.els['btn-search'].disabled, false,
      'pending/sync bookkeeping settled despite the rethrow');
  }
  // Success: the flush passes and the export runs.
  {
    const store = makeStore();
    const calls = [];
    const gate = deferred();
    const settings = createSettings(store, calls, {
      set_calc_method: () => gate.promise,
      export_settings: () => true
    });
    await tick();
    settings.els['sel-calc-method'].value = '5';
    settings.els['sel-calc-method'].fire('change');
    await tick();
    settings.els['btn-export-settings'].click();
    await tick();
    gate.resolve(syncPayload(store));
    await tick();
    assert.equal(settings.callsFor('export_settings').length, 1,
      'successful method save lets the export through');
    assert.equal(settings.sectionMessage('shortcuts'), ar('backupDone'));
    assert.equal(settings.els['sel-calc-method'].value, '5');
    assert.equal(settings.els['btn-search'].disabled, false);
  }
});

// ---------- round 24 small 2: half a coordinate pair ----------
// absorbLocation used to mark the place known on latitude
// OR longitude alone, presenting the Benha default as the
// current place. Only a label or a complete pair is known.
test('round24 small2) half pair unknown; full pair and label known', async () => {
  const cases = [
    // Half pairs, no label: unknown, never Benha-as-current.
    [{ location_label: null, latitude: 30.4668, longitude: null,
      location_kind: null }, ar('locationUnknown')],
    [{ location_label: null, latitude: null, longitude: 31.1848,
      location_kind: null }, ar('locationUnknown')],
    // Complete pair, no label: known (coords place).
    [{ location_label: null, latitude: 30.4668, longitude: 31.1848,
      location_kind: 'coords' }, null],
    // Label alone (city cache without coordinates): known.
    [{ location_label: 'مكان ما', latitude: null, longitude: null,
      location_kind: 'city' }, 'مكان ما']
  ];
  for (const [over, expected] of cases) {
    const store = makeStore();
    const calls = [];
    const settings = createSettings(store, calls, {
      load_state: () => syncPayload(store, over)
    });
    await tick();
    const text = settings.els['panel-current-label'].textContent;
    if (expected === null) {
      assert.ok(text.includes(ar('currentPlace'))
        && text.includes('30.4668'),
        'complete pair is a known coords place: ' + text);
    } else {
      assert.equal(text, expected, JSON.stringify(over));
      assert.notEqual(text, ar('benhaEgypt'),
        'Benha default never poses as current: ' + JSON.stringify(over));
    }
  }
  // The alias shape (no state keys) obeys the same rule.
  {
    const store = makeStore();
    const calls = [];
    const settings = createSettings(store, calls, {
      load_state: () => ({
        lat: 30.4668, timezone: 'Africa/Cairo', method: 5,
        scale: 1, generation: ++store.gen, days: {}
      })
    });
    await tick();
    assert.equal(settings.els['panel-current-label'].textContent,
      ar('locationUnknown'), 'alias half-pair is not a known place');
  }
});

// ---------- round 25 small 1: Benha as the current place ----------
// Round 24 fixed the half-pair INITIAL payload, but the
// family stayed open: locationKnown was never turned off,
// so a known place followed by an explicit half-pair /
// cleared payload rendered «بنها، مصر» as current, and a
// complete pair with no label/kind rendered Benha alone
// (kind was only inferred from a label). An explicit
// state payload with no place now un-knows the location;
// a plain shell with no location keys never touches the
// flag, and a place the user just chose (sentLocation)
// reopens it.
const PARIS = { location_label: 'Paris, France',
  location_kind: 'city', latitude: 48.8566, longitude: 2.3522 };
const PARIS_COORDS = ar('currentPlace') + ' · 48.8566, 2.3522';
const CLEARED = { location_label: null, latitude: null,
  longitude: null, location_kind: null };
const HALF_PAIR = { location_label: null, latitude: 48.8566,
  longitude: null, location_kind: null };

test('round25 small1) settings-changed: known then half/cleared/pair-no-label', async () => {
  const cases = [
    ['half pair', HALF_PAIR, false, ar('locationUnknown')],
    ['cleared', CLEARED, false, ar('locationUnknown')],
    ['complete pair, no label, kind null',
      { location_label: null, latitude: 48.8566,
        longitude: 2.3522, location_kind: null },
      false, PARIS_COORDS],
    // Kind key absent entirely: the previous city's kind
    // must not linger over the label-less pair.
    ['complete pair, no label, kind key absent',
      { location_label: null, latitude: 48.8566,
        longitude: 2.3522 },
      true, PARIS_COORDS],
    // No location keys at all erases nothing (round 14).
    ['timezone only', null, false, 'Paris, France']
  ];
  for (const [name, over, dropKind, expected] of cases) {
    const store = makeStore();
    const calls = [];
    let reads = 0;
    const settings = createSettings(store, calls, {
      load_state: () => {
        reads++;
        if (reads === 1) return syncPayload(store, PARIS);
        if (!over) {
          return { timezone: 'Africa/Cairo', method: 5, scale: 1,
            generation: ++store.gen, days: {} };
        }
        const payload = syncPayload(store, over);
        if (dropKind) delete payload.location_kind;
        return payload;
      }
    });
    await tick();
    assert.equal(settings.els['panel-current-label'].textContent,
      'Paris, France', name + ': known place first');
    settings.fireEvent('settings-changed', { location_label: null });
    await tick();
    const text = settings.els['panel-current-label'].textContent;
    assert.equal(text, expected, name);
    assert.notEqual(text, ar('benhaEgypt'),
      name + ': Benha default never poses as current');
  }
  // Recovery: the unknown retry re-reads and the real
  // place becomes known again.
  {
    const store = makeStore();
    const calls = [];
    let reads = 0;
    const settings = createSettings(store, calls, {
      load_state: () => {
        reads++;
        return syncPayload(store, reads === 2 ? HALF_PAIR : PARIS);
      }
    });
    await tick();
    settings.fireEvent('settings-changed', { location_label: null });
    await tick();
    assert.equal(settings.els['panel-current-label'].textContent,
      ar('locationUnknown'));
    settings.runInterval(30000); // unknown-location retry
    await tick();
    assert.equal(reads, 3, 'retry re-read the location');
    assert.equal(settings.els['panel-current-label'].textContent,
      'Paris, France', 'recovered place is known again');
  }
});

test('round25 small1) asr/method result half-pair un-knows; chosen place reopens', async () => {
  // Asr save result carrying a half pair (no sentLocation).
  {
    const store = makeStore();
    const calls = [];
    const settings = createSettings(store, calls, {
      load_state: () => syncPayload(store, PARIS),
      set_asr_school: () => syncPayload(store, HALF_PAIR)
    });
    await tick();
    assert.equal(settings.els['panel-current-label'].textContent,
      'Paris, France');
    settings.els['sel-asr-school'].value = '1';
    settings.els['sel-asr-school'].fire('change');
    await tick();
    assert.equal(settings.els['panel-current-label'].textContent,
      ar('locationUnknown'),
      'asr result with no place must not present Benha');
  }
  // Method save result carrying a cleared place.
  {
    const store = makeStore();
    const calls = [];
    const settings = createSettings(store, calls, {
      load_state: () => syncPayload(store, PARIS),
      set_calc_method: () => syncPayload(store, CLEARED)
    });
    await tick();
    settings.els['sel-calc-method'].value = '5';
    settings.els['sel-calc-method'].fire('change');
    await tick();
    assert.equal(settings.els['panel-current-label'].textContent,
      ar('locationUnknown'),
      'method result with no place must not present Benha');
  }
  // A coords fix the user just chose: the result's half
  // pair un-knows inside absorbLocation, but sentLocation
  // reopens the flag with the sent coordinates.
  {
    const store = makeStore();
    const calls = [];
    const settings = createSettings(store, calls, {
      load_state: () => syncPayload(store, PARIS),
      sync_location: () => syncPayload(store, HALF_PAIR)
    }, { geolocation: { getCurrentPosition: (ok) => ok(
      { coords: { latitude: 48.8566, longitude: 2.3522 } }) } });
    await tick();
    settings.els['btn-current-location'].click();
    await tick();
    assert.equal(settings.callsFor('sync_location').length, 1);
    assert.equal(settings.els['panel-current-label'].textContent,
      PARIS_COORDS, 'chosen coords stay known and shown');
  }
  // A city the user just chose: a cleared result label
  // names the chosen city, never the Benha default.
  {
    const store = makeStore();
    const calls = [];
    const settings = createSettings(store, calls, {
      load_state: () => syncPayload(store),
      sync_location: () => syncPayload(store, CLEARED)
    });
    await tick();
    settings.els['input-city'].value = 'Paris';
    settings.els['input-country'].value = 'France';
    settings.els['btn-search'].click();
    await tick();
    assert.equal(settings.callsFor('sync_location').length, 1);
    assert.equal(settings.els['panel-current-label'].textContent,
      'Paris، France', 'chosen city stays known and named');
  }
});

test('round25 small1) shell with location keys un-knows; plain shell does not', async () => {
  // Shell carrying an explicit half pair after a known
  // place: unknown, and the follow-up timezone-only
  // re-read does not resurrect Benha (or Paris).
  {
    const store = makeStore();
    const calls = [];
    let shellReads = 0;
    let loadReads = 0;
    const settings = createSettings(store, calls, {
      get_shell_state: () => {
        shellReads++;
        return shellReads === 1 ? storeShell(store)
          : storeShell(store, { location_label: null,
            latitude: 48.85, longitude: null });
      },
      load_state: () => {
        loadReads++;
        return loadReads === 1 ? syncPayload(store, PARIS)
          : { timezone: 'Africa/Cairo', method: 5, scale: 1,
            generation: ++store.gen, days: {} };
      }
    });
    await tick();
    assert.equal(settings.els['panel-current-label'].textContent,
      'Paris, France');
    settings.fireEvent('settings-changed', {});
    await tick();
    assert.equal(loadReads, 2,
      'un-known location triggered the re-read');
    assert.equal(settings.els['panel-current-label'].textContent,
      ar('locationUnknown'),
      'shell half-pair must not present Benha as current');
  }
  // Plain shell (no location keys): the known place and
  // the flag are untouched, no location re-read.
  {
    const store = makeStore();
    const calls = [];
    let loadReads = 0;
    const settings = createSettings(store, calls, {
      load_state: () => { loadReads++; return syncPayload(store, PARIS); }
    });
    await tick();
    settings.fireEvent('settings-changed', {});
    await tick();
    assert.equal(loadReads, 1, 'plain shell triggers no re-read');
    assert.equal(settings.els['panel-current-label'].textContent,
      'Paris, France', 'plain shell leaves the known place alone');
  }
});

test('round25 small1) alias pair completed across payloads; initial controls', async () => {
  // lat alone is unknown; lng in the next payload
  // completes the pair and shows the coords place.
  {
    const store = makeStore();
    const calls = [];
    let reads = 0;
    const settings = createSettings(store, calls, {
      load_state: () => {
        reads++;
        return reads === 1
          ? { lat: 48.8566, timezone: 'Africa/Cairo', method: 5,
            scale: 1, generation: ++store.gen, days: {} }
          : { lng: 2.3522, timezone: 'Africa/Cairo', method: 5,
            scale: 1, generation: ++store.gen, days: {} };
      }
    });
    await tick();
    assert.equal(settings.els['panel-current-label'].textContent,
      ar('locationUnknown'), 'alias lat alone is not a place');
    settings.fireEvent('settings-changed', { latitude: 48.8566 });
    await tick();
    assert.equal(settings.els['panel-current-label'].textContent,
      PARIS_COORDS,
      'pair completed by successive alias payloads shows coords');
  }
  // Initial-payload controls: sound places unchanged,
  // label-less complete pairs are coords places in every
  // shape, cleared is unknown.
  const controls = [
    ['all null', (store) => syncPayload(store, CLEARED),
      ar('locationUnknown')],
    ['pair, no label, kind key absent', (store) => {
      const p = syncPayload(store, { location_label: null,
        latitude: 48.8566, longitude: 2.3522 });
      delete p.location_kind;
      return p;
    }, PARIS_COORDS],
    ['pair, no label, kind city', (store) => syncPayload(store,
      { location_label: null, latitude: 48.8566,
        longitude: 2.3522, location_kind: 'city' }),
      PARIS_COORDS],
    ['pair, no label, kind coords', (store) => syncPayload(store,
      { location_label: null, latitude: 48.8566,
        longitude: 2.3522, location_kind: 'coords' }),
      PARIS_COORDS],
    ['alias pair, no label/kind', (store) => (
      { lat: 48.8566, lng: 2.3522, timezone: 'Africa/Cairo',
        method: 5, scale: 1, generation: ++store.gen, days: {} }),
      PARIS_COORDS],
    ['nested pair, no label/kind', (store) => (
      { location: { latitude: 48.8566, longitude: 2.3522 },
        timezone: 'Africa/Cairo', method: 5, scale: 1,
        generation: ++store.gen, days: {} }),
      PARIS_COORDS],
    ['label alone', (store) => syncPayload(store,
      { location_label: 'مكان ما', latitude: null,
        longitude: null, location_kind: 'city' }),
      'مكان ما'],
    ['sound Benha', (store) => syncPayload(store),
      ar('benhaEgypt')],
    ['sound Paris', (store) => syncPayload(store, PARIS),
      'Paris, France']
  ];
  for (const [name, payload, expected] of controls) {
    const store = makeStore();
    const calls = [];
    const settings = createSettings(store, calls, {
      load_state: () => payload(store)
    });
    await tick();
    assert.equal(settings.els['panel-current-label'].textContent,
      expected, name);
  }
});

// ---------- round 26 small 1: current-place display, other face ----------
// Round 25 closed «Benha as current» for a label-less
// pair / cleared payload. The other face stayed open:
// an explicit kind 'coords' with NO complete pair
// swallowed a real city name and showed «موقعي الحالي»
// alone, and a label with no visible content (spaces,
// zero-width/format characters) showed as a blank known
// place, suppressing «الموقع غير معروف بعد».
async function initialLocationText(payload) {
  const store = makeStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    load_state: () => payload(store)
  });
  await tick();
  return settings.els['panel-current-label'].textContent;
}
async function locationTextAfterChange(second) {
  const store = makeStore();
  const calls = [];
  let reads = 0;
  const settings = createSettings(store, calls, {
    load_state: () => {
      reads++;
      return reads === 1 ? syncPayload(store, PARIS) : second(store);
    }
  });
  await tick();
  assert.equal(settings.els['panel-current-label'].textContent,
    'Paris, France', 'known place first');
  settings.fireEvent('settings-changed', { location_label: null });
  await tick();
  return settings.els['panel-current-label'].textContent;
}

test('round26 small1a) kind coords without a complete pair keeps the real name', async () => {
  const cases = [
    // The defect: explicit kind 'coords', a real name,
    // and no (or half a) pair showed «موقعي الحالي».
    ['kind coords, Paris, no pair', (store) => syncPayload(store,
      { location_label: 'Paris, France', location_kind: 'coords',
        latitude: null, longitude: null }),
      'Paris, France'],
    ['kind coords, Benha, no pair', (store) => syncPayload(store,
      { location_label: 'بنها، مصر', location_kind: 'coords',
        latitude: null, longitude: null }),
      ar('benhaEgypt')],
    ['kind coords, Paris, half pair (lat)', (store) => syncPayload(store,
      { location_label: 'Paris, France', location_kind: 'coords',
        latitude: 48.8566, longitude: null }),
      'Paris, France'],
    ['kind coords, Paris, half pair (lng)', (store) => syncPayload(store,
      { location_label: 'Paris, France', location_kind: 'coords',
        latitude: null, longitude: 2.3522 }),
      'Paris, France'],
    // Controls that must stay literal: the built-in
    // coords label is still covered by its own check,
    // kind + a complete pair is still a coords place,
    // and the round-25/26 sound shapes are unchanged.
    ['kind coords, current-place label, no pair',
      (store) => syncPayload(store,
        { location_label: 'موقعي الحالي', location_kind: 'coords',
          latitude: null, longitude: null }),
      ar('currentPlace')],
    ['kind coords, Paris, complete pair', (store) => syncPayload(store,
      { location_label: 'Paris, France', location_kind: 'coords',
        latitude: 48.8566, longitude: 2.3522 }),
      PARIS_COORDS],
    ['Paris label, no pair, no kind', (store) => {
      const p = syncPayload(store,
        { location_label: 'Paris, France',
          latitude: null, longitude: null });
      delete p.location_kind;
      return p;
    }, 'Paris, France'],
    ['kind city, current-place label, complete pair',
      (store) => syncPayload(store,
        { location_label: 'موقعي الحالي', location_kind: 'city',
          latitude: 48.8566, longitude: 2.3522 }),
      PARIS_COORDS],
    ['kind city, complete pair, no label', (store) => syncPayload(store,
      { location_label: null, location_kind: 'city',
        latitude: 48.8566, longitude: 2.3522 }),
      PARIS_COORDS],
    ['out-of-range pair, no label', (store) => syncPayload(store,
      { location_label: null, location_kind: null,
        latitude: 999, longitude: 999 }),
      ar('locationUnknown')],
    ['textual pair, no label', (store) => syncPayload(store,
      { location_label: null, location_kind: null,
        latitude: '48.8566', longitude: '2.3522' }),
      ar('locationUnknown')]
  ];
  for (const [name, payload, expected] of cases) {
    assert.equal(await initialLocationText(payload), expected, name);
  }
  // Same after a known place (settings-changed re-read):
  // the contradicting kind must not swallow the new name.
  assert.equal(await locationTextAfterChange((store) => syncPayload(store,
    { location_label: 'بنها، مصر', location_kind: 'coords',
      latitude: null, longitude: null })),
    ar('benhaEgypt'), 'known then kind coords + Benha, no pair');
  assert.equal(await locationTextAfterChange((store) => syncPayload(store,
    { location_label: 'Lyon, France', location_kind: 'coords',
      latitude: 45.764, longitude: null })),
    'Lyon, France', 'known then kind coords + Lyon, half pair');
});

test('round26 small1b) a label with no visible content is no label', async () => {
  // normalizeSettings: whitespace / format / zero-width /
  // lone combining marks read as null, never a blank
  // known place; legitimate names pass exactly as sent.
  const invisible = ['   ', '\u200b\u200c', '\u00a0\u3000',
    '\u00ad\u2060\ufeff', '\ufe0f\u034f', '\u0301\u064b',
    '\u0007\u061c\u180e', '\u3164\u2800\uffa0'];
  for (const label of invisible) {
    assert.equal(
      S.normalizeSettings({ location_label: label }).location_label,
      null, 'invisible label reads null: ' + JSON.stringify(label));
  }
  // An invisible label falls back to the derived
  // city/country label; invisible city/country parts
  // derive nothing (the whitespace rule, extended).
  assert.equal(S.normalizeSettings(
    { location_label: '   ', city: 'Paris', country: 'France' })
    .location_label, 'Paris، France');
  assert.equal(S.normalizeSettings(
    { city: '\u200b', country: '\u200c' }).location_label, null);
  assert.equal(S.normalizeSettings(
    { city: 'Paris', country: '\u200b' }).location_label, null);
  // Legitimate names: internal ZWNJ (Persian compound),
  // internal spaces, and a decomposed diacritic all keep
  // visible content and pass through untouched.
  const legit = ['خرم\u200cآباد، ایران', 'شرم الشيخ، مصر',
    'San José, Costa Rica', 'Sa\u0303o Paulo, Brasil'];
  for (const label of legit) {
    assert.equal(
      S.normalizeSettings({ location_label: label }).location_label,
      label, 'legitimate label kept: ' + label);
  }
  assert.equal(S.normalizeSettings(
    { city: 'خرم\u200cآباد', country: 'ایران' }).location_label,
    'خرم\u200cآباد، ایران', 'derived label keeps internal ZWNJ');

  const cases = [
    // The defect: blank labels showed as a known place.
    ['whitespace label, kind city, no pair',
      (store) => syncPayload(store,
        { location_label: '   ', location_kind: 'city',
          latitude: null, longitude: null }),
      ar('locationUnknown')],
    ['zero-width label, no pair', (store) => syncPayload(store,
      { location_label: '\u200b\u200c', location_kind: null,
        latitude: null, longitude: null }),
      ar('locationUnknown')],
    // Invisible label over a complete pair is a coords
    // place; over a city identity it shows the derived
    // name; alias/nested invisible labels know nothing.
    ['invisible label, kind city, complete pair',
      (store) => syncPayload(store,
        { location_label: '\u200b', location_kind: 'city',
          latitude: 48.8566, longitude: 2.3522 }),
      PARIS_COORDS],
    ['whitespace label, derived city/country',
      (store) => syncPayload(store,
        { location_label: '   ', location_kind: 'city',
          city: 'Paris', country: 'France',
          latitude: null, longitude: null }),
      'Paris، France'],
    ['alias invisible label', (store) => (
      { label: '\u200b\u200c', timezone: 'Africa/Cairo',
        method: 5, scale: 1, generation: ++store.gen, days: {} }),
      ar('locationUnknown')],
    ['nested whitespace label', (store) => (
      { location: { label: '   ' }, timezone: 'Africa/Cairo',
        method: 5, scale: 1, generation: ++store.gen, days: {} }),
      ar('locationUnknown')],
    // Control: a legitimate ZWNJ name displays exactly.
    ['legitimate ZWNJ name', (store) => syncPayload(store,
      { location_label: 'خرم\u200cآباد، ایران',
        location_kind: 'city', latitude: null, longitude: null }),
      'خرم\u200cآباد، ایران']
  ];
  for (const [name, payload, expected] of cases) {
    assert.equal(await initialLocationText(payload), expected, name);
  }
  // Known place, then an explicit blank label with no
  // pair: un-known, never a blank (or Benha) current.
  assert.equal(await locationTextAfterChange((store) => syncPayload(store,
    { location_label: '   ', location_kind: 'city',
      latitude: null, longitude: null })),
    ar('locationUnknown'), 'known then explicit whitespace label');
  // The documented alias/nested partial-update limit
  // stays as it is: an alias payload carrying no real
  // label retains the previous name.
  assert.equal(await locationTextAfterChange((store) => (
    { label: '   ', timezone: 'Africa/Cairo', method: 5,
      scale: 1, generation: ++store.gen, days: {} })),
    'Paris, France', 'alias blank label retains previous (documented)');
});

// ---------- round 27 small 1: location label, remaining faces ----------
// Round 26 put hasVisibleContent in settings.js, but it
// never reached the city-search gate or the sentLocation
// derivation in settings-app.js (both trim-only), and the
// raw label was never edge-trimmed: an invisible search
// was sent to Rust and a cleared result re-derived a
// blank known place («\u200b\u200c، \u200b»), and a
// padded built-in label (« موقعي الحالي »,
// «موقعي الحالي\u200f», « بنها، مصر ») was not
// recognized, displaying literally in Arabic in an
// English UI with no coordinates line.
const en = (key) => I.t('en', key);
async function initialLocationTextEn(payload) {
  const store = makeStore();
  store.shellOver = { language: 'en' };
  const calls = [];
  const settings = createSettings(store, calls, {
    load_state: () => payload(store)
  });
  await tick();
  return settings.els['panel-current-label'].textContent;
}

test('round27 small1a) invisible search never sends; cleared result names nothing blank', async () => {
  // The defect, end to end: ZWSP/ZWNJ city + country.
  // The sync handler would return a cleared label — the
  // shape that used to re-derive «\u200b\u200c، \u200b»
  // as a blank known place. Now nothing is sent at all.
  for (const [name, city, country] of [
    ['both invisible', '\u200b\u200c', '\u200b'],
    ['country invisible', 'Paris', '\u200b'],
    ['city invisible', '\u200c', 'France'],
    ['spaces + RLM only', ' \u200f ', '\u200e']
  ]) {
    const store = makeStore();
    const calls = [];
    const settings = createSettings(store, calls, {
      load_state: () => syncPayload(store, CLEARED),
      sync_location: () => syncPayload(store, CLEARED)
    });
    await tick();
    assert.equal(settings.els['panel-current-label'].textContent,
      ar('locationUnknown'), name + ': unknown first');
    settings.els['input-city'].value = city;
    settings.els['input-country'].value = country;
    settings.els['btn-search'].click();
    await tick();
    assert.equal(settings.callsFor('sync_location').length, 0,
      name + ': invisible search is never sent to Rust');
    assert.equal(settings.sectionMessage('location'),
      ar('enterCityCountry'), name + ': enterCityCountry shown');
    const text = settings.els['panel-current-label'].textContent;
    assert.equal(text, ar('locationUnknown'),
      name + ': no blank (or Benha) known place');
    assert.notEqual(text, '\u200b\u200c، \u200b', name);
  }
  // Controls: a normal search still sends exactly what
  // was typed (edge spaces trimmed as before) and a
  // cleared result still names the chosen city (round
  // 25); an internal-ZWNJ Persian name passes exact; a
  // real name pasted with invisible edge padding is
  // sent cleaned, internal characters untouched.
  const searches = [
    ['normal search', ' Paris ', ' France ',
      { kind: 'city', city: 'Paris', country: 'France' },
      'Paris، France'],
    ['Persian internal ZWNJ', 'خرم\u200cآباد', 'ایران',
      { kind: 'city', city: 'خرم\u200cآباد', country: 'ایران' },
      'خرم\u200cآباد، ایران'],
    ['invisible edge padding', ' \u200bParis\u200f ', '\u200cFrance ',
      { kind: 'city', city: 'Paris', country: 'France' },
      'Paris، France']
  ];
  for (const [name, city, country, sent, expected] of searches) {
    const store = makeStore();
    const calls = [];
    const settings = createSettings(store, calls, {
      load_state: () => syncPayload(store),
      sync_location: () => syncPayload(store, CLEARED)
    });
    await tick();
    settings.els['input-city'].value = city;
    settings.els['input-country'].value = country;
    settings.els['btn-search'].click();
    await tick();
    const found = settings.callsFor('sync_location');
    assert.equal(found.length, 1, name + ': search sent once');
    // Field-wise: the location object is built inside
    // the vm realm, so deepStrictEqual would fail on
    // prototype identity alone.
    assert.equal(found[0].args.location.kind, sent.kind, name);
    assert.equal(found[0].args.location.city, sent.city, name);
    assert.equal(found[0].args.location.country, sent.country, name);
    assert.equal(settings.els['panel-current-label'].textContent,
      expected, name + ': chosen place named, never blank/Benha');
  }
});

test('round27 small1b) padded built-in label is recognized; internal text exact', async () => {
  // normalizeSettings: whitespace / format characters at
  // the edges are stripped; everything internal —
  // Persian ZWNJ, diacritics, internal spaces, a final
  // tanwin — stays byte-for-byte. A label with no
  // visible content still reads null (round 26).
  const trimmed = [
    [' موقعي الحالي ', 'موقعي الحالي'],
    ['موقعي الحالي\u200f', 'موقعي الحالي'],
    ['\u200b بنها، مصر \u200c', 'بنها، مصر'],
    // Accepted, documented change: this used to display
    // with its edges; it now displays trimmed.
    ['  Paris, France  ', 'Paris, France'],
    ['خرم\u200cآباد، ایران', 'خرم\u200cآباد، ایران'],
    ['بَنْهَا، مِصْر', 'بَنْهَا، مِصْر'],
    ['شرم  الشيخ، مصر', 'شرم  الشيخ، مصر'],
    ['مكانٌ', 'مكانٌ']
  ];
  for (const [label, expected] of trimmed) {
    assert.equal(
      S.normalizeSettings({ location_label: label }).location_label,
      expected, 'edge-trimmed label: ' + JSON.stringify(label));
  }
  for (const label of ['\u200b\u200c', ' \u200f ']) {
    assert.equal(
      S.normalizeSettings({ location_label: label }).location_label,
      null, 'invisible label still null: ' + JSON.stringify(label));
  }
  // The derived city/country label gets the same edge
  // rule, so it can name the built-in place too.
  assert.equal(S.normalizeSettings(
    { city: '\u200bبنها', country: 'مصر\u200f' }).location_label,
    'بنها، مصر', 'derived label edge-trimmed');
  // The exported rule settings-app.js shares.
  assert.equal(S.hasVisibleContent('\u200b\u200c'), false);
  assert.equal(S.hasVisibleContent('Paris'), true);
  assert.equal(S.trimLabelEdges(' \u200bParis\u200f '), 'Paris');

  // English UI: the defect shapes now read translated,
  // with the coordinates line where the precise label
  // had one; controls unchanged.
  const pair = { latitude: 48.8566, longitude: 2.3522 };
  const cases = [
    ['padded current, kind city, pair', (store) => syncPayload(store,
      Object.assign({ location_label: ' موقعي الحالي ',
        location_kind: 'city' }, pair)),
      en('currentPlace') + ' · 48.8566, 2.3522'],
    ['RLM current, kind city, pair', (store) => syncPayload(store,
      Object.assign({ location_label: 'موقعي الحالي\u200f',
        location_kind: 'city' }, pair)),
      en('currentPlace') + ' · 48.8566, 2.3522'],
    ['padded current, no pair', (store) => syncPayload(store,
      { location_label: ' موقعي الحالي ', location_kind: 'city',
        latitude: null, longitude: null }),
      en('currentPlace')],
    ['padded Benha, kind city, pair', (store) => syncPayload(store,
      Object.assign({ location_label: ' بنها، مصر ',
        location_kind: 'city' }, pair)),
      en('benhaEgypt')],
    ['padded Paris displays trimmed', (store) => syncPayload(store,
      Object.assign({ location_label: '  Paris, France  ',
        location_kind: 'city' }, pair)),
      'Paris, France'],
    ['exact current control', (store) => syncPayload(store,
      Object.assign({ location_label: 'موقعي الحالي',
        location_kind: 'city' }, pair)),
      en('currentPlace') + ' · 48.8566, 2.3522'],
    ['Persian ZWNJ name exact', (store) => syncPayload(store,
      { location_label: 'خرم\u200cآباد، ایران',
        location_kind: 'city', latitude: null, longitude: null }),
      'خرم\u200cآباد، ایران']
  ];
  for (const [name, payload, expected] of cases) {
    assert.equal(await initialLocationTextEn(payload), expected, name);
  }
  // Arabic UI, same padded shape: coords line present.
  assert.equal(await initialLocationText((store) => syncPayload(store,
    Object.assign({ location_label: ' موقعي الحالي ',
      location_kind: 'city' }, pair))),
    PARIS_COORDS, 'ar padded current, kind city, pair');
});

// ---------- round 28 small 1: default-ignorable label edges ----------
// Round 27's trimLabelEdges deliberately excluded \p{M}
// (a final tanwin belongs to the word), but that also
// left the default-ignorable combining marks untrimmed:
// 263 code points (U+034F, U+17B4-U+17B5,
// U+180B-U+180D/U+180F, U+FE00-U+FE0F,
// U+E0100-U+E01EF) padded around a built-in label
// defeated its recognition exactly like the round-27
// RLM face, and the search gate / sentLocation
// derivation inherited the same gap through the shared
// trimLabelEdges. The edge class gains
// \p{Default_Ignorable_Code_Point}; internal text and
// a final tanwin stay byte-for-byte.
test('round28 small1a) default-ignorable edges trimmed; internal exact', async () => {
  // Every named range, at both edges, through the
  // exported rule settings-app.js shares.
  const edges = [
    ['variation selector', '\ufe0fموقعي الحالي\ufe0f', 'موقعي الحالي'],
    ['variation selector low', '\ufe00Paris\ufe0f', 'Paris'],
    ['combining grapheme joiner', '\u034fموقعي الحالي\u034f',
      'موقعي الحالي'],
    ['Khmer inherent', '\u17b4موقعي الحالي\u17b5', 'موقعي الحالي'],
    ['Mongolian free variation', '\u180bParis\u180f', 'Paris'],
    ['Mongolian free variation mid', '\u180cParis\u180d', 'Paris'],
    ['variation selectors supplement', '\u{e0100}Paris\u{e01ef}',
      'Paris'],
    ['mixed VS + space + RLM', ' \ufe0f\u200fبنها، مصر\ufe0f ',
      'بنها، مصر']
  ];
  for (const [name, label, expected] of edges) {
    assert.equal(S.trimLabelEdges(label), expected, name);
    assert.equal(
      S.normalizeSettings({ location_label: label }).location_label,
      expected, name + ': normalizeSettings');
  }
  // Derived city/country parts get the same edge rule.
  assert.equal(S.normalizeSettings(
    { city: '\ufe0fبنها', country: 'مصر\ufe0f' }).location_label,
    'بنها، مصر', 'derived VS edges');
  assert.equal(S.normalizeSettings(
    { city: '\u034fParis', country: 'France\u{e0100}' })
    .location_label, 'Paris، France', 'derived CGJ/supplement edges');
  // Default-ignorable alone is still no label at all.
  for (const label of ['\ufe0f', '\u034f\u17b4', '\u{e0100}']) {
    assert.equal(
      S.normalizeSettings({ location_label: label }).location_label,
      null, 'invisible label still null: ' + JSON.stringify(label));
  }
  // Controls: everything internal stays byte-for-byte —
  // Persian ZWNJ, an internal variation selector,
  // internal double spaces, diacritics, and a final
  // tanwin (combining marks are still not edge-trimmed
  // as a class).
  const exact = ['خرم\u200cآباد، ایران', 'Par\ufe0fis, France',
    'شرم  الشيخ، مصر', 'بَنْهَا، مِصْر', 'مكانٌ',
    'موقعي الحالي\u064b'];
  for (const label of exact) {
    assert.equal(S.trimLabelEdges(label), label,
      'internal/final exact: ' + JSON.stringify(label));
    assert.equal(
      S.normalizeSettings({ location_label: label }).location_label,
      label, 'normalize exact: ' + JSON.stringify(label));
  }

  // English UI: the defect shapes read translated, with
  // the coordinates line where the precise label had
  // one; the derived shape names Benha too.
  const pair = { latitude: 48.8566, longitude: 2.3522 };
  const cases = [
    ['VS current, kind city, Paris pair', (store) => syncPayload(store,
      Object.assign({ location_label: '\ufe0fموقعي الحالي\ufe0f',
        location_kind: 'city' }, pair)),
      'My current location · 48.8566, 2.3522'],
    ['CGJ current, kind city, Paris pair', (store) => syncPayload(store,
      Object.assign({ location_label: '\u034fموقعي الحالي\u034f',
        location_kind: 'city' }, pair)),
      'My current location · 48.8566, 2.3522'],
    ['VS Benha trailing', (store) => syncPayload(store,
      Object.assign({ location_label: 'بنها، مصر\ufe0f',
        location_kind: 'city' }, pair)),
      'Benha, Egypt'],
    ['derived VS Benha', (store) => syncPayload(store,
      { location_label: null, location_kind: 'city',
        city: '\ufe0fبنها', country: 'مصر\ufe0f',
        latitude: null, longitude: null }),
      'Benha, Egypt'],
    ['internal VS exact', (store) => syncPayload(store,
      { location_label: 'Par\ufe0fis, France',
        location_kind: 'city', latitude: null, longitude: null }),
      'Par\ufe0fis, France'],
    ['final tanwin exact', (store) => syncPayload(store,
      { location_label: 'موقعي الحالي\u064b',
        location_kind: 'city', latitude: null, longitude: null }),
      'موقعي الحالي\u064b']
  ];
  for (const [name, payload, expected] of cases) {
    assert.equal(await initialLocationTextEn(payload), expected, name);
  }
});

test('round28 small1b) VS-edged search sent clean; derivation names it', async () => {
  // The search gate trims default-ignorable edges
  // before anything reaches Rust, and a cleared result
  // names the chosen place from the same trimmed parts
  // (sentLocation derivation) — never the padded text.
  const searches = [
    ['VS Paris', '\ufe0fParis\ufe0f', '\u034fFrance\u{e0100}',
      { kind: 'city', city: 'Paris', country: 'France' },
      'Paris، France'],
    ['VS Benha', '\ufe0fبنها', 'مصر\ufe0f',
      { kind: 'city', city: 'بنها', country: 'مصر' },
      ar('benhaEgypt')],
    // Controls: internal characters pass exact — a
    // Persian ZWNJ, an internal variation selector,
    // internal double spaces, a final tanwin.
    ['internal ZWNJ + VS', 'خرم\u200cآباد', 'Par\ufe0fis',
      { kind: 'city', city: 'خرم\u200cآباد', country: 'Par\ufe0fis' },
      'خرم\u200cآباد، Par\ufe0fis'],
    ['internal spaces + final tanwin', 'شرم  الشيخ', 'مكانٌ',
      { kind: 'city', city: 'شرم  الشيخ', country: 'مكانٌ' },
      'شرم  الشيخ، مكانٌ']
  ];
  for (const [name, city, country, sent, expected] of searches) {
    const store = makeStore();
    const calls = [];
    const settings = createSettings(store, calls, {
      load_state: () => syncPayload(store),
      sync_location: () => syncPayload(store, CLEARED)
    });
    await tick();
    settings.els['input-city'].value = city;
    settings.els['input-country'].value = country;
    settings.els['btn-search'].click();
    await tick();
    const found = settings.callsFor('sync_location');
    assert.equal(found.length, 1, name + ': search sent once');
    assert.equal(found[0].args.location.kind, sent.kind, name);
    assert.equal(found[0].args.location.city, sent.city, name);
    assert.equal(found[0].args.location.country, sent.country, name);
    assert.equal(settings.els['panel-current-label'].textContent,
      expected, name + ': chosen place named clean');
  }
  // Control: a variation selector alone is still no
  // city — nothing is sent (round 27 gate, unchanged).
  const store = makeStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    load_state: () => syncPayload(store, CLEARED),
    sync_location: () => syncPayload(store, CLEARED)
  });
  await tick();
  settings.els['input-city'].value = '\ufe0f';
  settings.els['input-country'].value = 'France';
  settings.els['btn-search'].click();
  await tick();
  assert.equal(settings.callsFor('sync_location').length, 0,
    'VS-only city is never sent to Rust');
  assert.equal(settings.sectionMessage('location'),
    ar('enterCityCountry'), 'VS-only city: enterCityCountry shown');
});

// ---------- round 29 small 1: joiner/filler label edges ----------
// Round 28 added \p{Default_Ignorable_Code_Point} to
// trimLabelEdges, but six combining joiner/subjoiner/
// conjoiner/filler marks are not default-ignorable
// (U+2D7F, U+1107F, U+11A47, U+11A99, U+11F42,
// U+16FE4), so a built-in label padded with them still
// displayed literally in Arabic in an English UI with
// no coordinates line, and the search gate /
// sentLocation derivation inherited the gap through
// the shared trimLabelEdges. The six points join both
// edge classes explicitly; internal text and a final
// tanwin stay byte-for-byte.
test('round29 small1a) joiner/filler edges trimmed; internal exact', async () => {
  // Every named point, at both edges, through the
  // exported rule settings-app.js shares.
  const edges = [
    ['Tifinagh consonant joiner', '\u2d7fموقعي الحالي\u2d7f',
      'موقعي الحالي'],
    ['Brahmi number joiner', '\u{1107f}Paris\u{1107f}', 'Paris'],
    ['Zanabazar subjoiner', '\u{11a47}موقعي الحالي\u{11a47}',
      'موقعي الحالي'],
    ['Soyombo subjoiner', '\u{11a99}Paris\u{11a99}', 'Paris'],
    ['Kawi conjoiner', '\u{11f42}بنها، مصر\u{11f42}', 'بنها، مصر'],
    ['Khitan filler', '\u{16fe4}Paris\u{16fe4}', 'Paris'],
    ['mixed joiner + space + VS', ' \u2d7f\ufe0fبنها، مصر\u{11a47} ',
      'بنها، مصر']
  ];
  for (const [name, label, expected] of edges) {
    assert.equal(S.trimLabelEdges(label), expected, name);
    assert.equal(
      S.normalizeSettings({ location_label: label }).location_label,
      expected, name + ': normalizeSettings');
  }
  // Derived city/country parts get the same edge rule.
  assert.equal(S.normalizeSettings(
    { city: '\u2d7fبنها', country: 'مصر\u2d7f' }).location_label,
    'بنها، مصر', 'derived joiner edges');
  assert.equal(S.normalizeSettings(
    { city: '\u{11a47}Paris', country: 'France\u{16fe4}' })
    .location_label, 'Paris، France', 'derived subjoiner/filler edges');
  // A joiner/filler alone is still no label at all.
  for (const label of ['\u2d7f', '\u{11a47}\u{11a99}',
    '\u{16fe4}']) {
    assert.equal(
      S.normalizeSettings({ location_label: label }).location_label,
      null, 'invisible label still null: ' + JSON.stringify(label));
  }
  // Controls: everything internal stays byte-for-byte —
  // an internal joiner (its real meaning in its own
  // script), Persian ZWNJ, internal double spaces,
  // diacritics, and a final tanwin (combining marks
  // are still not edge-trimmed as a class).
  const exact = ['Par\u2d7fis, France', 'Par\u{11a47}is, France',
    'خرم\u200cآباد، ایران', 'شرم  الشيخ، مصر',
    'بَنْهَا، مِصْر', 'مكانٌ', 'موقعي الحالي\u064b'];
  for (const label of exact) {
    assert.equal(S.trimLabelEdges(label), label,
      'internal/final exact: ' + JSON.stringify(label));
    assert.equal(
      S.normalizeSettings({ location_label: label }).location_label,
      label, 'normalize exact: ' + JSON.stringify(label));
  }

  // English UI: the defect shapes read translated, with
  // the coordinates line where the precise label had
  // one; the derived shape names Benha too.
  const pair = { latitude: 48.8566, longitude: 2.3522 };
  const cases = [
    ['joiner current, kind city, Paris pair',
      (store) => syncPayload(store,
        Object.assign({ location_label: '\u2d7fموقعي الحالي\u2d7f',
          location_kind: 'city' }, pair)),
      'My current location · 48.8566, 2.3522'],
    ['subjoiner current, kind city, Paris pair',
      (store) => syncPayload(store,
        Object.assign({ location_label: '\u{11a47}موقعي الحالي\u{11a99}',
          location_kind: 'city' }, pair)),
      'My current location · 48.8566, 2.3522'],
    ['joiner Benha trailing', (store) => syncPayload(store,
      Object.assign({ location_label: 'بنها، مصر\u2d7f',
        location_kind: 'city' }, pair)),
      'Benha, Egypt'],
    ['filler Benha padded', (store) => syncPayload(store,
      Object.assign({ location_label: '\u{16fe4}بنها، مصر\u{11f42}',
        location_kind: 'city' }, pair)),
      'Benha, Egypt'],
    ['derived joiner Benha', (store) => syncPayload(store,
      { location_label: null, location_kind: 'city',
        city: '\u2d7fبنها', country: 'مصر\u2d7f',
        latitude: null, longitude: null }),
      'Benha, Egypt'],
    ['internal joiner exact', (store) => syncPayload(store,
      { location_label: 'Par\u2d7fis, France',
        location_kind: 'city', latitude: null, longitude: null }),
      'Par\u2d7fis, France'],
    ['final tanwin exact', (store) => syncPayload(store,
      { location_label: 'موقعي الحالي\u064b',
        location_kind: 'city', latitude: null, longitude: null }),
      'موقعي الحالي\u064b']
  ];
  for (const [name, payload, expected] of cases) {
    assert.equal(await initialLocationTextEn(payload), expected, name);
  }
});

test('round29 small1b) joiner-edged search sent clean; derivation names it', async () => {
  // The search gate trims joiner/subjoiner/filler
  // edges before anything reaches Rust, and a cleared
  // result names the chosen place from the same
  // trimmed parts (sentLocation derivation) — never
  // the padded text.
  const searches = [
    ['joiner Paris', '\u2d7fParis\u2d7f', '\u{11a47}France\u{16fe4}',
      { kind: 'city', city: 'Paris', country: 'France' },
      'Paris، France'],
    ['joiner Benha', '\u2d7fبنها', 'مصر\u2d7f',
      { kind: 'city', city: 'بنها', country: 'مصر' },
      ar('benhaEgypt')],
    // Controls: internal characters pass exact — an
    // internal joiner, a Persian ZWNJ, internal double
    // spaces, a final tanwin.
    ['internal joiner + ZWNJ', 'Par\u2d7fis', 'خرم\u200cآباد',
      { kind: 'city', city: 'Par\u2d7fis', country: 'خرم\u200cآباد' },
      'Par\u2d7fis، خرم\u200cآباد'],
    ['internal spaces + final tanwin', 'شرم  الشيخ', 'مكانٌ',
      { kind: 'city', city: 'شرم  الشيخ', country: 'مكانٌ' },
      'شرم  الشيخ، مكانٌ']
  ];
  for (const [name, city, country, sent, expected] of searches) {
    const store = makeStore();
    const calls = [];
    const settings = createSettings(store, calls, {
      load_state: () => syncPayload(store),
      sync_location: () => syncPayload(store, CLEARED)
    });
    await tick();
    settings.els['input-city'].value = city;
    settings.els['input-country'].value = country;
    settings.els['btn-search'].click();
    await tick();
    const found = settings.callsFor('sync_location');
    assert.equal(found.length, 1, name + ': search sent once');
    assert.equal(found[0].args.location.kind, sent.kind, name);
    assert.equal(found[0].args.location.city, sent.city, name);
    assert.equal(found[0].args.location.country, sent.country, name);
    assert.equal(settings.els['panel-current-label'].textContent,
      expected, name + ': chosen place named clean');
  }
  // Control: a joiner alone is still no city — nothing
  // is sent (round 27 gate, unchanged).
  const store = makeStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    load_state: () => syncPayload(store, CLEARED),
    sync_location: () => syncPayload(store, CLEARED)
  });
  await tick();
  settings.els['input-city'].value = '\u2d7f';
  settings.els['input-country'].value = 'France';
  settings.els['btn-search'].click();
  await tick();
  assert.equal(settings.callsFor('sync_location').length, 0,
    'joiner-only city is never sent to Rust');
  assert.equal(settings.sectionMessage('location'),
    ar('enterCityCountry'), 'joiner-only city: enterCityCountry shown');
});

// ---------- round 30 small 1: Egyptian blank label edges ----------
// U+13441 EGYPTIAN HIEROGLYPH FULL BLANK and U+13442
// HALF BLANK are Lo spacing fillers with no glyph —
// direct kin of the Hangul fillers / braille blank
// trimmed since round 26 — but sat outside
// hasVisibleContent and both trimLabelEdges edge
// classes together: a built-in label padded with them
// displayed literally in Arabic in an English UI with
// no coordinates line, a blank alone read as a known
// empty place, a blank-only city search reached Rust,
// and the padding survived a makeBackup/parseBackup
// cycle. Both points join all three classes explicitly
// (edges alone would leave a blank-only label '' not
// null); internal text stays byte-for-byte.
test('round30 small1a) Egyptian blank edges trimmed; internal exact', async () => {
  const edges = [
    ['full blank', '\u{13441}موقعي الحالي\u{13441}', 'موقعي الحالي'],
    ['half blank', '\u{13442}Paris\u{13442}', 'Paris'],
    ['mixed full + half', '\u{13441}بنها، مصر\u{13442}', 'بنها، مصر'],
    ['mixed blank + space + VS', ' \u{13441}\ufe0fبنها، مصر\u{13442} ',
      'بنها، مصر']
  ];
  for (const [name, label, expected] of edges) {
    assert.equal(S.trimLabelEdges(label), expected, name);
    assert.equal(
      S.normalizeSettings({ location_label: label }).location_label,
      expected, name + ': normalizeSettings');
  }
  // Derived city/country parts get the same edge rule.
  assert.equal(S.normalizeSettings(
    { city: '\u{13441}بنها', country: 'مصر\u{13442}' }).location_label,
    'بنها، مصر', 'derived Egyptian blank edges');
  // A blank alone is no label at all — null, never a
  // blank known place (and never '' either).
  for (const label of ['\u{13441}', '\u{13442}',
    '\u{13441}\u{13442}']) {
    assert.equal(S.hasVisibleContent(label), false,
      'blank has no visible content: ' + JSON.stringify(label));
    assert.equal(
      S.normalizeSettings({ location_label: label }).location_label,
      null, 'blank label is null: ' + JSON.stringify(label));
  }
  // The padding does not survive a backup cycle, and a
  // blank-only label backs up as no label.
  assert.equal(S.parseBackup(S.makeBackup(
    { location_label: '\u{13441}بنها، مصر\u{13442}' })).location_label,
    'بنها، مصر', 'backup cycle strips Egyptian blank padding');
  assert.equal(S.parseBackup(S.makeBackup(
    { location_label: '\u{13441}' })).location_label,
    null, 'backup cycle: blank-only label is null');
  // Controls: everything internal stays byte-for-byte,
  // and the evidenced exclusions stay visible/exact —
  // a final tanwin, a leading acute, a virama, the
  // seven Po gap fillers, and U+2420/U+2422.
  const exact = ['Par\u{13441}is, France', 'Par\u{13442}is, France',
    'خرم\u200cآباد، ایران', 'شرم  الشيخ، مصر',
    'بَنْهَا، مِصْر', 'مكانٌ', 'موقعي الحالي\u064b',
    '\u0301Paris', 'Paris\u094d'];
  for (const label of exact) {
    assert.equal(S.trimLabelEdges(label), label,
      'internal/final exact: ' + JSON.stringify(label));
    assert.equal(
      S.normalizeSettings({ location_label: label }).location_label,
      label, 'normalize exact: ' + JSON.stringify(label));
  }
  for (const label of ['\u{a8f9}', '\u{10af6}', '\u{1144e}',
    '\u{11945}', '\u{11c44}', '\u{11c45}', '\u{11f48}',
    '\u2420', '\u2422']) {
    assert.equal(S.hasVisibleContent(label), true,
      'visible filler stays visible: ' + JSON.stringify(label));
    assert.equal(S.trimLabelEdges(label), label,
      'visible filler not trimmed: ' + JSON.stringify(label));
    assert.equal(
      S.normalizeSettings({ location_label: label }).location_label,
      label, 'visible filler label kept: ' + JSON.stringify(label));
  }

  // English UI: the defect shapes read translated, with
  // the coordinates line where the precise label had
  // one; the derived shape names Benha too.
  const pair = { latitude: 48.8566, longitude: 2.3522 };
  const cases = [
    ['blank current, kind city, Paris pair',
      (store) => syncPayload(store,
        Object.assign({ location_label: '\u{13441}موقعي الحالي\u{13442}',
          location_kind: 'city' }, pair)),
      'My current location · 48.8566, 2.3522'],
    ['blank Benha padded', (store) => syncPayload(store,
      Object.assign({ location_label: '\u{13441}بنها، مصر\u{13442}',
        location_kind: 'city' }, pair)),
      'Benha, Egypt'],
    ['derived blank Benha', (store) => syncPayload(store,
      { location_label: null, location_kind: 'city',
        city: '\u{13441}بنها', country: 'مصر\u{13442}',
        latitude: null, longitude: null }),
      'Benha, Egypt'],
    ['internal blank exact', (store) => syncPayload(store,
      { location_label: 'Par\u{13441}is, France',
        location_kind: 'city', latitude: null, longitude: null }),
      'Par\u{13441}is, France'],
    ['final tanwin exact', (store) => syncPayload(store,
      { location_label: 'موقعي الحالي\u064b',
        location_kind: 'city', latitude: null, longitude: null }),
      'موقعي الحالي\u064b']
  ];
  for (const [name, payload, expected] of cases) {
    assert.equal(await initialLocationTextEn(payload), expected, name);
  }
});

test('round30 small1b) blank-edged search sent clean; blank refused', async () => {
  // The search gate trims Egyptian blank edges before
  // anything reaches Rust, and a cleared result names
  // the chosen place from the same trimmed parts
  // (sentLocation derivation) — never the padded text.
  const searches = [
    ['blank Paris', '\u{13441}Paris\u{13441}',
      '\u{13442}France\u{13442}',
      { kind: 'city', city: 'Paris', country: 'France' },
      'Paris، France'],
    ['blank Benha', '\u{13441}بنها', 'مصر\u{13442}',
      { kind: 'city', city: 'بنها', country: 'مصر' },
      ar('benhaEgypt')],
    // Control: an internal blank passes exact.
    ['internal blank', 'Par\u{13441}is', 'France',
      { kind: 'city', city: 'Par\u{13441}is', country: 'France' },
      'Par\u{13441}is، France']
  ];
  for (const [name, city, country, sent, expected] of searches) {
    const store = makeStore();
    const calls = [];
    const settings = createSettings(store, calls, {
      load_state: () => syncPayload(store),
      sync_location: () => syncPayload(store, CLEARED)
    });
    await tick();
    settings.els['input-city'].value = city;
    settings.els['input-country'].value = country;
    settings.els['btn-search'].click();
    await tick();
    const found = settings.callsFor('sync_location');
    assert.equal(found.length, 1, name + ': search sent once');
    assert.equal(found[0].args.location.kind, sent.kind, name);
    assert.equal(found[0].args.location.city, sent.city, name);
    assert.equal(found[0].args.location.country, sent.country, name);
    assert.equal(settings.els['panel-current-label'].textContent,
      expected, name + ': chosen place named clean');
  }
  // A blank alone is no city (and no country) — nothing
  // is sent (round 27 gate, now covering the blanks).
  for (const [name, city, country] of [
    ['blank-only city', '\u{13442}', 'France'],
    ['blank-only country', 'Paris', '\u{13441}\u{13442}']
  ]) {
    const store = makeStore();
    const calls = [];
    const settings = createSettings(store, calls, {
      load_state: () => syncPayload(store, CLEARED),
      sync_location: () => syncPayload(store, CLEARED)
    });
    await tick();
    settings.els['input-city'].value = city;
    settings.els['input-country'].value = country;
    settings.els['btn-search'].click();
    await tick();
    assert.equal(settings.callsFor('sync_location').length, 0,
      name + ' is never sent to Rust');
    assert.equal(settings.sectionMessage('location'),
      ar('enterCityCountry'), name + ': enterCityCountry shown');
  }
});

// ---------- round 32 small 1: settings.js mirror family ----------
// (audit 2026-12-23 round 32, JS front): __proto__ in a
// backup becoming the settings prototype when the envelope
// location is merged, tracking passing through unsanitized
// (a string day then throws on toggle in strict mode), and
// monitor_name with no bound / unsafe-display check. Rust
// (cache.rs parse_settings/clean/parse_tracking/
// clean_monitor_name) is the reference for every case below.

test('round32 small1a) backup __proto__ never becomes the settings prototype', () => {
  const evil = {
    language: 'en', theme: 'light', reminder_enabled: true,
    tracking_enabled: true, scale: 2, muezzin: 'makkah',
    monitor_name: 'Evil',
    tracking: { '2026-12-23': { fajr: true } }
  };
  // With an envelope location (the merge that used to run
  // Object.assign onto a plain object, so the __proto__
  // entry set the copy's prototype and every direct field
  // read inherited from it).
  const withLoc = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    location: { kind: 'coords', latitude: 30, longitude: 31 },
    settings: { ['__proto__']: evil }
  }));
  assert.equal(withLoc.language, 'ar');
  assert.equal(withLoc.theme, 'dark');
  assert.equal(withLoc.reminder_enabled, false);
  assert.equal(withLoc.tracking_enabled, false);
  assert.deepEqual(withLoc.tracking, {});
  assert.equal(withLoc.scale, 1);
  assert.equal(withLoc.muezzin, 'default');
  assert.equal(withLoc.monitor_name, null);
  // The envelope location itself still applies.
  assert.equal(withLoc.latitude, 30);
  assert.equal(withLoc.longitude, 31);
  // The confirmation summary matches what Rust imports.
  const sum = S.backupSummary(withLoc);
  assert.equal(sum.language, 'ar');
  assert.equal(sum.theme, 'dark');
  assert.equal(sum.reminder_enabled, false);
  assert.equal(sum.tracking_enabled, false);
  assert.equal(sum.tracking_days, 0);
  // Without an envelope location it stays ignored, as before.
  const noLoc = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    settings: { ['__proto__']: evil }
  }));
  assert.equal(noLoc.language, 'ar');
  assert.equal(noLoc.theme, 'dark');
  assert.equal(noLoc.reminder_enabled, false);
  assert.equal(noLoc.tracking_enabled, false);
  assert.equal(noLoc.latitude, null);
  // Direct normalization of a parsed __proto__ entry too.
  const direct = S.normalizeSettings(
    JSON.parse('{"__proto__":{"language":"en","theme":"light"}}'));
  assert.equal(direct.language, 'ar');
  assert.equal(direct.theme, 'dark');
  // No global pollution from any of the above.
  assert.equal({}.language, undefined);
  assert.equal(Object.prototype.language, undefined);
  assert.equal(Object.prototype.theme, undefined);
  // Control: explicit own fields beside a __proto__ entry
  // still win, envelope location included.
  const own = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    location: { kind: 'coords', latitude: 30, longitude: 31 },
    settings: {
      language: 'en', theme: 'light', reminder_enabled: true,
      tracking_enabled: true, ['__proto__']: { language: 'fr' }
    }
  }));
  assert.equal(own.language, 'en');
  assert.equal(own.theme, 'light');
  assert.equal(own.reminder_enabled, true);
  assert.equal(own.tracking_enabled, true);
  assert.equal(own.latitude, 30);
});

test('round32 small1b) tracking sanitized like Rust parse_tracking + clean', () => {
  // The audit example verbatim: Rust keeps zero of these.
  const audit = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    settings: { tracking: {
      '2026-12-23': 'x',
      '2026-02-31': { fajr: true },
      bad: { fajr: true },
      '2026-12-22': [1]
    } }
  }));
  assert.deepEqual(audit.tracking, {});
  assert.equal(S.backupSummary(audit).tracking_days, 0);

  const mixed = S.normalizeSettings({ tracking: {
    // Strict bool flags only; extra keys dropped.
    '2026-12-23': { fajr: true, dhuhr: 'true', asr: 1,
      maghrib: false, isha: true, extra: true },
    '2024-02-29': { fajr: true }, // leap day, real
    '2000-02-29': { isha: true }, // year lower bound, 400-leap
    '2100-12-31': {}, // year upper bound; empty day = all false
    '2023-02-29': { fajr: true }, // not a leap year
    '2100-02-29': { fajr: true }, // century non-leap
    '1999-12-31': { fajr: true }, // below Rust year range
    '2101-01-01': { fajr: true }, // above Rust year range
    '2026-13-01': { fajr: true },
    '2026-00-10': { fajr: true },
    '2026-12-00': { fajr: true },
    '2026-12-32': { fajr: true },
    '2026-4-01': { fajr: true }, // shape must be YYYY-MM-DD
    '2026-04-1': { fajr: true },
    ' 2026-04-01': { fajr: true },
    '2026-04-01 ': { fajr: true },
    '2026/04/01': { fajr: true },
    'constructor': { fajr: true },
    ['__proto__']: { fajr: true },
    // Non-object days are dropped, never passed through.
    '2026-12-21': null,
    '2026-12-20': true,
    '2026-12-19': 42,
    '2026-12-18': [true],
    '2026-12-17': 'x'
  } });
  assert.deepEqual(mixed.tracking, {
    '2000-02-29': day({ isha: true }),
    '2024-02-29': day({ fajr: true }),
    '2026-12-23': day({ fajr: true, isha: true }),
    '2100-12-31': day()
  });
  assert.equal(S.backupSummary(mixed).tracking_days, 4);
  assert.deepEqual(
    S.normalizeSettings({ tracking: [{ fajr: true }] }).tracking, {});

  // A string day for today no longer throws on toggle
  // (settings-app/app toggleTracking shape, strict mode):
  // the day is dropped, so the click creates a real day.
  const n = S.normalizeSettings({ tracking: { [TODAY]: 'x' } });
  assert.equal(n.tracking[TODAY], undefined);
  if (!n.tracking[TODAY]) n.tracking[TODAY] = day();
  assert.doesNotThrow(() => { n.tracking[TODAY].fajr = true; });
  assert.equal(n.tracking[TODAY].fajr, true);
  assert.equal(
    JSON.parse(JSON.stringify(n.tracking))[TODAY].fajr, true);

  // Cap 3660 days, oldest pruned (Rust clean); non-object
  // days drop BEFORE the cap, so they never evict real days.
  const keyAt = (offset) => {
    const d = new Date(Date.UTC(2020, 0, 6 + offset));
    return d.toISOString().slice(0, 10);
  };
  const big = {};
  for (let i = 0; i < 5; i++) {
    big[new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10)]
      = 'x';
  }
  for (let i = 0; i < 3665; i++) big[keyAt(i)] = { fajr: true };
  const capped = S.normalizeSettings({ tracking: big }).tracking;
  assert.equal(Object.keys(capped).length, 3660);
  assert.equal(capped[keyAt(0)], undefined); // oldest pruned
  assert.equal(capped[keyAt(4)], undefined);
  assert.deepEqual(capped[keyAt(5)], day({ fajr: true }));
  assert.deepEqual(capped[keyAt(3664)], day({ fajr: true }));
});

test('round32 small1c) monitor_name mirrors Rust clean_monitor_name', () => {
  const name = (v) => S.normalizeSettings({ monitor_name: v }).monitor_name;
  // Whitespace collapsed (JS rules), edges trimmed.
  assert.equal(name('  DELL   U2723  '), 'DELL U2723');
  assert.equal(name('DELL\tU2723\nX'), 'DELL U2723 X');
  assert.equal(name('a\u00a0\u2003b'), 'a b');
  assert.equal(name('a\ufeffb'), 'a b'); // FEFF is JS whitespace
  assert.equal(name('DP-1'), 'DP-1');
  assert.equal(name('شاشة المكتب'), 'شاشة المكتب');
  // ZWNJ/ZWJ are legitimate in Arabic/Persian names (Rust
  // deliberately excludes them from the unsafe set).
  assert.equal(name('شاشة\u200c1'), 'شاشة\u200c1');
  assert.equal(name('a\u200db'), 'a\u200db');
  // Empty / whitespace-only means automatic.
  assert.equal(name(''), null);
  assert.equal(name('   '), null);
  assert.equal(name('\t\n'), null);
  // 128 chars pass, 129 refused whole (never truncated);
  // the count is Unicode chars, not UTF-16 units.
  assert.equal(name('x'.repeat(128)), 'x'.repeat(128));
  assert.equal(name('x'.repeat(129)), null);
  assert.equal(name('🖥'.repeat(128)), '🖥'.repeat(128));
  assert.equal(name('🖥'.repeat(129)), null);
  // The audit shape: 5002 chars ending newline + BEL.
  assert.equal(name('x'.repeat(5000) + '\n\u0007'), null);
  // Unsafe display chars refuse the whole name: controls
  // (incl. DEL and NEL, which JS whitespace does not eat)
  // and the bidi/format set Rust lists.
  for (const c of ['\u0007', '\u001f', '\u007f', '\u0085',
      '\u061c', '\u200e', '\u200f', '\u202a', '\u202e',
      '\u2066', '\u2069', '\u2060']) {
    assert.equal(name('DELL' + c + 'X'), null,
      'U+' + c.codePointAt(0).toString(16).toUpperCase());
  }
  // Non-strings mean automatic.
  for (const v of [42, null, {}, [], true]) assert.equal(name(v), null);
  // Summary and backup import show the same cleaned name.
  assert.equal(S.backupSummary(S.normalizeSettings(
    { monitor_name: '  DELL   U2723  ' })).monitor_name, 'DELL U2723');
  assert.equal(S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    settings: { monitor_name: 'x'.repeat(5000) + '\n\u0007' }
  })).monitor_name, null);
});

// ---------- round 33 small 1: rest of the settings.js mirror ----------
// (audit 2026-12-23 round 33, JS front): unsafe text in
// shortcuts / dedupe keys / error strings, envelope vs
// saved_location precedence and validity, and float where
// Rust requires an integer. Rust (cache.rs clean /
// parse_settings / parse_backup / parse_saved_location,
// lib.rs invalid_backup_location) is the reference.

test('round33 small1a) unsafe shortcut/dedupe/error text mirrors Rust clean', () => {
  const wrap = (settings) => S.parseBackup(JSON.stringify(
    { app: 'meeqat', version: 1, settings }));
  // Audit verbatim: bidi + newline in the toggle shortcut
  // is cleared whole (cache.rs:1886), never shown in the
  // confirmation summary.
  const evil = wrap({ shortcut_toggle: 'Ctrl+Alt+M\u202e\n• مزيف',
    shortcut_stop: 'Ctrl+Alt+S\u0007' });
  assert.equal(evil.shortcut_toggle, '');
  assert.equal(evil.shortcut_stop, '');
  assert.equal(S.backupSummary(evil).shortcut_toggle, '');
  assert.equal(S.normalizeSettings(
    { shortcut_toggle: 'Ctrl+Alt+M\u061c' }).shortcut_toggle, '');
  // Controls: a real shortcut and an explicit disable pass.
  assert.equal(wrap({ shortcut_toggle: ' Ctrl+Alt+M ' })
    .shortcut_toggle, 'Ctrl+Alt+M');
  assert.equal(wrap({ shortcut_toggle: '' }).shortcut_toggle, '');

  // Dedupe keys (cache.rs:1842): >64 bytes, unsafe, or any
  // JS whitespace drops the key whole.
  const dedupe = wrap({
    reminder_last: '2026-12-23:maghrib\n• الموقع: مزيف',
    adhan_last: 'x'.repeat(100),
    prayer_notification_last: '2026-12-23 isha'
  });
  assert.equal(dedupe.reminder_last, null);
  assert.equal(dedupe.adhan_last, null);
  assert.equal(dedupe.prayer_notification_last, null);
  assert.equal(S.backupSummary(dedupe).reminder_last, null);
  const dedupe2 = S.normalizeSettings({
    reminder_last: 'ع'.repeat(33), // 66 UTF-8 bytes
    adhan_last: 'a\u00a0b', // NBSP is JS whitespace
    prayer_notification_last: 'a\u202eb'
  });
  assert.equal(dedupe2.reminder_last, null);
  assert.equal(dedupe2.adhan_last, null);
  assert.equal(dedupe2.prayer_notification_last, null);
  // Controls: real keys, exactly 64 bytes included, pass.
  const okKeys = S.normalizeSettings({
    reminder_last: '2026-12-23:maghrib',
    adhan_last: 'x'.repeat(64),
    prayer_notification_last: '2026-12-23:isha'
  });
  assert.equal(okKeys.reminder_last, '2026-12-23:maghrib');
  assert.equal(okKeys.adhan_last, 'x'.repeat(64));
  assert.equal(okKeys.prayer_notification_last, '2026-12-23:isha');

  // Error strings (cache.rs:1822,1896): control/bidi
  // stripped, capped at 300 chars, whitespace-only -> null.
  const longError = 'x'.repeat(250) + '\n\u202e' + 'y'.repeat(257);
  const errors = wrap({
    autostart_error: longError, tray_error: '   ',
    shortcut_error: 'فشل\n• مزيف\u202e التسجيل'
  });
  assert.equal(errors.autostart_error,
    'x'.repeat(250) + 'y'.repeat(50));
  assert.equal(errors.tray_error, null);
  assert.equal(errors.shortcut_error, 'فشل• مزيف التسجيل');
  assert.equal(S.normalizeSettings(
    { autostart_error: '\n\u0007\u202e' }).autostart_error, null);
  assert.equal(S.normalizeSettings(
    { tray_error: 'tray failed' }).tray_error, 'tray failed');
});

test('round33 small1b) envelope location beats saved; settings-internal ignored', () => {
  const benhaSaved = {
    name: 'بنها، مصر',
    location: { kind: 'city', city: 'بنها', country: 'مصر' },
    latitude: 30.4668, longitude: 31.1848, timezone: 'Africa/Cairo'
  };
  // Audit verbatim: envelope Paris + saved Benha applies
  // Paris (lib.rs location.or_else(saved)); the saved
  // coordinates/timezone do not ride along under Paris.
  const paris = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    location: { kind: 'city', city: 'Paris', country: 'France' },
    settings: { saved_location: benhaSaved }
  }));
  assert.equal(paris.location_label, 'Paris، France');
  assert.equal(paris.location_kind, 'city');
  assert.equal(paris.latitude, null);
  assert.equal(paris.longitude, null);
  assert.equal(paris.timezone, null);
  assert.equal(S.backupSummary(paris).location_label, 'Paris، France');

  // Audit verbatim: envelope coords beat settings.location,
  // which is not a Settings field in Rust and is ignored.
  const coords = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    location: { kind: 'coords', latitude: 48.85, longitude: 2.35 },
    settings: { location: { kind: 'coords', latitude: 30, longitude: 31 } }
  }));
  assert.equal(coords.latitude, 48.85);
  assert.equal(coords.longitude, 2.35);
  assert.equal(coords.location_kind, 'coords');
  assert.equal(coords.location_label, 'موقعي الحالي');

  // Same identity on both sides: the saved record supplies
  // the engine coordinates and timezone for the envelope.
  const same = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    location: { kind: 'city', city: 'بنها', country: 'مصر' },
    settings: { saved_location: benhaSaved }
  }));
  assert.equal(same.location_label, 'بنها، مصر');
  assert.equal(same.latitude, 30.4668);
  assert.equal(same.longitude, 31.1848);
  assert.equal(same.timezone, 'Africa/Cairo');

  // No envelope: a complete saved_location still applies.
  const savedOnly = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1, settings: { saved_location: benhaSaved }
  }));
  assert.equal(savedOnly.location_label, 'بنها، مصر');
  assert.equal(savedOnly.latitude, 30.4668);
  assert.equal(savedOnly.timezone, 'Africa/Cairo');

  // Audit verbatim: location_label / coordinates / timezone
  // inside settings alone are not Settings fields; ignored.
  const internal = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    settings: { location_label: 'بنها، مصر', latitude: 30.4668,
      longitude: 31.1848, timezone: 'Not/AZone\n• مزيف',
      location_kind: 'city' }
  }));
  assert.equal(internal.location_label, null);
  assert.equal(internal.location_kind, null);
  assert.equal(internal.latitude, null);
  assert.equal(internal.longitude, null);
  assert.equal(internal.timezone, null);
});

test('round33 small1c) present-but-malformed envelope location refuses the backup', () => {
  // lib.rs:8394-8399 invalid_backup_location: an explicit
  // refusal (null here), never silently no-location.
  const bad = ['Paris', [1, 2], { kind: 'city' },
    { kind: 'city', city: 'Paris' },
    { kind: 'city', city: 'Paris', country: 'France\n• مزيف' },
    { kind: 'city', city: 'x'.repeat(81), country: 'France' },
    { kind: 'coords', latitude: 999, longitude: 2.35 },
    { kind: 'coords', latitude: '48.85', longitude: 2.35 },
    { kind: 'moon' }, { kind: 'City', city: 'Paris', country: 'France' },
    42, true];
  for (const location of bad) {
    assert.equal(S.parseBackup(JSON.stringify({
      app: 'meeqat', version: 1, location, settings: { language: 'en' }
    })), null, 'envelope ' + JSON.stringify(location));
  }
  // Controls: absent and explicit null are no location.
  for (const extra of [{}, { location: null }]) {
    const ok = S.parseBackup(JSON.stringify(Object.assign(
      { app: 'meeqat', version: 1, settings: { language: 'en' } }, extra)));
    assert.equal(ok.language, 'en');
    assert.equal(ok.location_label, null);
  }
});

test('round33 small1d) incomplete/invalid saved_location drops whole', () => {
  const wrap = (saved_location) => S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    settings: { language: 'en', saved_location }
  }));
  const dropped = [
    // Audit verbatim: coordinates alone, no identity.
    { latitude: 30.4, longitude: 31.1 },
    // Audit verbatim: Benha identity, Aswan coordinates
    // (round-32 SavedLocation::validate guard).
    { name: 'بنها، مصر',
      location: { kind: 'city', city: 'بنها', country: 'مصر' },
      latitude: 24.09, longitude: 32.9, timezone: 'Africa/Cairo' },
    // Garbage timezone.
    { name: 'Paris، France',
      location: { kind: 'city', city: 'Paris', country: 'France' },
      latitude: 48.85, longitude: 2.35, timezone: 'Not/AZone' },
    { name: 'Paris، France',
      location: { kind: 'city', city: 'Paris', country: 'France' },
      latitude: 48.85, longitude: 2.35, timezone: 'Europe/Paris\n• مزيف' },
    // Empty timezone without the provisional flag.
    { name: 'موقعي الحالي',
      location: { kind: 'coords', latitude: 48.85, longitude: 2.35 },
      latitude: 48.85, longitude: 2.35, timezone: '' },
    // Identity/engine coordinate mismatch.
    { name: 'موقعي الحالي',
      location: { kind: 'coords', latitude: 48.85, longitude: 2.35 },
      latitude: 30, longitude: 31, timezone: 'Europe/Paris' },
    // Missing longitude, wrong-typed provisional, unsafe name.
    { name: 'موقعي الحالي',
      location: { kind: 'coords', latitude: 48.85, longitude: 2.35 },
      latitude: 48.85, timezone: 'Europe/Paris' },
    { name: 'موقعي الحالي',
      location: { kind: 'coords', latitude: 48.85, longitude: 2.35 },
      latitude: 48.85, longitude: 2.35, timezone: 'Europe/Paris',
      timezone_provisional: 'yes' },
    { name: 'Paris\n• الموقع: مزيف',
      location: { kind: 'city', city: 'Paris', country: 'France' },
      latitude: 48.85, longitude: 2.35, timezone: 'Europe/Paris' }
  ];
  for (const saved of dropped) {
    const parsed = wrap(saved);
    assert.equal(parsed.language, 'en', 'settings survive: '
      + JSON.stringify(saved));
    assert.equal(parsed.location_label, null, JSON.stringify(saved));
    assert.equal(parsed.latitude, null, JSON.stringify(saved));
    assert.equal(parsed.longitude, null, JSON.stringify(saved));
    assert.equal(parsed.timezone, null, JSON.stringify(saved));
  }
  // Controls: Benha with Benha coordinates, and a
  // provisional empty timezone, both stand.
  const benha = wrap({ name: 'بنها، مصر',
    location: { kind: 'city', city: 'بنها', country: 'مصر' },
    latitude: 30.4668, longitude: 31.1848, timezone: 'Africa/Cairo' });
  assert.equal(benha.location_label, 'بنها، مصر');
  assert.equal(benha.latitude, 30.4668);
  const provisional = wrap({ name: 'موقعي الحالي',
    location: { kind: 'coords', latitude: 48.85, longitude: 2.35 },
    latitude: 48.85, longitude: 2.35, timezone: '',
    timezone_provisional: true });
  assert.equal(provisional.latitude, 48.85);
  assert.equal(provisional.timezone, null);
});

test('round33 small1e) float where Rust requires integer; lone surrogate refused', () => {
  // Audit verbatim, raw JSON text so 5.0 stays a float
  // lexeme exactly as serde_json sees it (as_i64/as_u64
  // refuse it); 5.7 is refused the same way.
  const offsets = S.parseBackup('{"app":"meeqat","version":1,'
    + '"settings":{"offsets":{"fajr":5.7,"dhuhr":-5.7,"asr":5.0,'
    + '"maghrib":5,"isha":100}}}');
  assert.deepEqual(offsets.offsets,
    { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 5, isha: 30 });
  assert.equal(S.normalizeSettings(
    { offsets: { fajr: 5.7 } }).offsets.fajr, 0);
  const numeric = S.parseBackup('{"app":"meeqat","version":1,'
    + '"settings":{"calc_method":5.0,"asr_school":1.0,'
    + '"hijri_adjust":1.0}}');
  assert.equal(numeric.calc_method, null);
  assert.equal(numeric.asr_school, 0);
  assert.equal(numeric.hijri_adjust, 0);
  // Controls: real integers still apply.
  const ints = S.parseBackup('{"app":"meeqat","version":1,'
    + '"settings":{"calc_method":5,"asr_school":1,"hijri_adjust":-1}}');
  assert.equal(ints.calc_method, 5);
  assert.equal(ints.asr_school, 1);
  assert.equal(ints.hijri_adjust, -1);
  // Version 1.0 is not version 1 (as_u64 refuses it).
  assert.equal(S.parseBackup(
    '{"app":"meeqat","version":1.0,"settings":{}}'), null);
  assert.ok(S.parseBackup('{"app":"meeqat","version":1,"settings":{}}'));
  // Audit verbatim: a lone surrogate is refused by the
  // JSON parser itself in Rust; the whole backup goes.
  assert.equal(S.parseBackup('{"app":"meeqat","version":1,'
    + '"settings":{"language":"en","monitor_name":"Dell\\ud800X"}}'),
  null);
  assert.equal(S.normalizeSettings(
    { monitor_name: 'Dell\ud800X' }).monitor_name, null);
});

test('round33 small1f) dev backup roundtrip keeps the place via envelope/saved', () => {
  // makeBackup writes the Rust export shape (envelope
  // location + settings.saved_location), so ignoring
  // settings-internal location fields on import does not
  // lose the dev path's own place.
  const back = S.parseBackup(S.makeBackup({
    language: 'en', scale: 1.4, latitude: 64.1466, longitude: -21.9426,
    timezone: 'Atlantic/Reykjavik', location_label: 'Reykjavik',
    location_kind: 'coords', shortcut_toggle: '', autostart: false
  }));
  assert.equal(back.latitude, 64.1466);
  assert.equal(back.longitude, -21.9426);
  assert.equal(back.timezone, 'Atlantic/Reykjavik');
  assert.equal(back.location_label, 'Reykjavik');
  assert.equal(back.location_kind, 'coords');
  const labelOnly = S.parseBackup(S.makeBackup(
    { location_label: 'بنها، مصر', location_kind: 'city' }));
  assert.equal(labelOnly.location_label, 'بنها، مصر');
  assert.equal(labelOnly.location_kind, 'city');
});

// ---------- round 34 rare family: settings.js mirror ----------
// (audit 2026-12-23 round 34, JS front «نادر/تفاصيل
// التفاصيل» + round34-code item 3; Ahmed decided to fix
// it riding this batch): deep JSON nesting past the
// serde_json recursion limit, and JS-vs-Rust trim-set
// divergence (U+FEFF / U+0085) where settings.js mirrors
// a Rust str::trim. Rust (cache.rs parse_backup / clean /
// SavedLocation::new, lib.rs decode_shortcut /
// validate_shortcut) is the reference; the js_trim sites
// (monitor name, city identity) deliberately keep JS
// trim and are pinned as controls below.

test('round34 rare1) backup nesting past serde_json limit refused, never throws', () => {
  // serde_json 1.0.157 (locked, no unbounded_depth):
  // remaining_depth starts at 128 and each container
  // decrements it BEFORE its children, erroring at 0 —
  // so 127 nested containers parse and the 128th is
  // "recursion limit exceeded" (crate test_stack_overflow:
  // 127 brackets OK, error at column 128). parse_backup
  // parses a Value first, so the whole backup refuses.
  // Here the envelope object + settings object are 2
  // containers, so 125 junk arrays = 127 (accepted) and
  // 126 = 128 (refused whole, null — the invalid-backup
  // contract), exactly as Rust.
  const junk = (n) => '{"app":"meeqat","version":1,"settings":'
    + '{"language":"en","junk":' + '['.repeat(n) + ']'.repeat(n) + '}}';
  assert.equal(S.parseBackup(junk(100)).language, 'en');
  assert.equal(S.parseBackup(junk(125)).language, 'en');
  assert.equal(S.parseBackup(junk(126)), null);
  // Audit verbatim depths: accepted-where-Rust-refuses
  // (500/1000/5000) and the uncaught RangeError from the
  // floatIntegerFields walk (~6000+) both become a plain
  // refusal; parseBackup never throws.
  for (const n of [500, 1000, 5000, 6000, 10000, 50000]) {
    let out;
    assert.doesNotThrow(() => { out = S.parseBackup(junk(n)); },
      'depth ' + n);
    assert.equal(out, null, 'depth ' + n);
  }
  // Mixed containers count the same: nested objects.
  const deepObj = (n) => '{"app":"meeqat","version":1,"settings":'
    + '{"language":"en","junk":' + '{"a":'.repeat(n) + '1'
    + '}'.repeat(n) + '}}';
  assert.equal(S.parseBackup(deepObj(125)).language, 'en');
  assert.equal(S.parseBackup(deepObj(126)), null);
  // Brackets inside strings are not nesting (incl. after
  // an escaped quote): a legitimate string value passes.
  const bracketString = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    settings: { language: 'en', note: '"\\' + '[{'.repeat(200) }
  }));
  assert.equal(bracketString.language, 'en');
  // Green control: a maximal legitimate backup (3660
  // tracking days, the clean() cap) still imports whole.
  const tracking = {};
  for (let i = 0; i < 3660; i++) {
    tracking[new Date(Date.UTC(2020, 0, 1 + i))
      .toISOString().slice(0, 10)] = day({ fajr: true });
  }
  // Already-parsed object input gets the same depth
  // refusal (and a cyclic object refuses, never hangs).
  const deepObject = (n) => {
    let junkValue = [];
    for (let i = 1; i < n; i++) junkValue = [junkValue];
    return { app: 'meeqat', version: 1,
      settings: { language: 'en', junk: junkValue } };
  };
  assert.equal(S.parseBackup(deepObject(125)).language, 'en');
  assert.equal(S.parseBackup(deepObject(126)), null);
  const cyclic = { app: 'meeqat', version: 1, settings: {} };
  cyclic.settings.self = cyclic.settings;
  assert.equal(S.parseBackup(cyclic), null);
  const maximal = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    settings: { language: 'en', tracking_enabled: true, tracking }
  }));
  assert.equal(maximal.language, 'en');
  assert.equal(Object.keys(maximal.tracking).length, 3660);
});

test('round34 rare2) FEFF/NEL trim mirrors Rust str::trim, not JS trim', () => {
  const wrap = (settings) => S.parseBackup(JSON.stringify(
    { app: 'meeqat', version: 1, settings }));
  // Audit verbatim, shortcut (cache.rs clean trims with
  // Rust str::trim: NEL is whitespace, FEFF is not, and
  // a surviving FEFF is unsafe display text -> disabled).
  assert.equal(wrap({ shortcut_toggle: '\ufeffCtrl+Alt+M' })
    .shortcut_toggle, '');
  assert.equal(wrap({ shortcut_toggle: '\u0085Ctrl+Alt+M' })
    .shortcut_toggle, 'Ctrl+Alt+M');
  assert.equal(wrap({ shortcut_toggle: 'Ctrl+Alt+M\u0085' })
    .shortcut_toggle, 'Ctrl+Alt+M');
  assert.equal(wrap({ shortcut_toggle: 'Ctrl+Alt+M\ufeff' })
    .shortcut_toggle, '');
  assert.equal(S.normalizeSettings(
    { shortcut_stop: '\u0085Ctrl+Alt+S' }).shortcut_stop,
  'Ctrl+Alt+S');
  // The confirmation summary shows the same Rust result,
  // even off an unnormalized input (lib.rs decode_shortcut
  // trims with Rust rules before sanitize).
  assert.equal(S.backupSummary(
    { shortcut_toggle: '\ufeffCtrl+Alt+M' }).shortcut_toggle, '');
  assert.equal(S.backupSummary(
    { shortcut_toggle: '\u0085Ctrl+Alt+M' }).shortcut_toggle,
  'Ctrl+Alt+M');
  // Shortcut validation mirrors lib.rs validate_shortcut
  // (decode_shortcut Rust trim, then unsafe refusal):
  // FEFF-prefixed is invalid, NEL-prefixed is the real
  // shortcut; either char inside is unsafe, as in Rust.
  assert.equal(S.validateShortcut('\ufeffCtrl+Alt+M'), 'invalid');
  assert.equal(S.validateShortcut('\u0085Ctrl+Alt+M'), null);
  assert.equal(S.normalizeShortcutText('\u0085Ctrl+Alt+M'),
    'Ctrl+Alt+M');
  assert.equal(S.normalizeShortcutText('\ufeffCtrl+Alt+M'), null);
  assert.equal(S.validateShortcut('Ctrl+\ufeffAlt+M'), 'invalid');
  assert.equal(S.validateShortcut('Ctrl+\u0085Alt+M'), 'invalid');
  assert.equal(S.validateShortcut('Ctrl\t+Alt+M'), 'invalid');
  // A bad string's canonical form never equals the good
  // one's (duplicate comparison), whichever edge char
  // made it bad.
  assert.notEqual(S.canonicalShortcut('\ufeffCtrl+Alt+M'),
    S.canonicalShortcut('Ctrl+Alt+M'));
  assert.notEqual(S.canonicalShortcut('Ctrl+\u0085Alt+M'),
    S.canonicalShortcut('Ctrl+Alt+M'));

  // Audit verbatim, saved timezone (SavedLocation::new
  // trims timezone with Rust str::trim): FEFF makes the
  // zone garbage so the saved record drops whole (the
  // round-33 contract; settings themselves survive),
  // NEL is trimmed and the place applies.
  const savedParis = (timezone) => wrap({
    language: 'en',
    saved_location: {
      name: 'Paris، France',
      location: { kind: 'city', city: 'Paris', country: 'France' },
      latitude: 48.85, longitude: 2.35, timezone
    }
  });
  const feffZone = savedParis('\ufeffEurope/Paris');
  assert.equal(feffZone.language, 'en');
  assert.equal(feffZone.location_label, null);
  assert.equal(feffZone.timezone, null);
  const nelZone = savedParis('\u0085Europe/Paris');
  assert.equal(nelZone.location_label, 'Paris، France');
  assert.equal(nelZone.timezone, 'Europe/Paris');
  assert.equal(savedParis(' Europe/Paris ').timezone, 'Europe/Paris');

  // Audit verbatim, the overlong-shortcut gate
  // (parse_backup measures Rust-trimmed bytes): a
  // 64-byte shortcut behind two FEFF is 70 bytes there
  // and refuses the whole backup; behind a NEL it trims
  // to exactly 64 and imports.
  const exact64 = 'Ctrl+Alt+' + 'M'.repeat(55);
  assert.equal(exact64.length, 64);
  assert.equal(wrap({ shortcut_toggle: '\ufeff\ufeff' + exact64 }),
    null);
  assert.equal(wrap({ shortcut_toggle: exact64 }).shortcut_toggle,
    exact64);
  assert.equal(wrap({ shortcut_toggle: '\u0085' + exact64 })
    .shortcut_toggle, exact64);

  // Controls: ordinary whitespace still trims, and the
  // js_trim sites keep JS rules (cache.rs js_trim /
  // js_collapse_spaces mirror JS there): a FEFF-edged
  // city/monitor name is accepted, a NEL-edged city is
  // refused as unsafe, exactly as round 33 verified.
  assert.equal(wrap({ shortcut_toggle: ' Ctrl+Alt+M ' })
    .shortcut_toggle, 'Ctrl+Alt+M');
  const feffCity = S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    location: { kind: 'city', city: '\ufeffParis', country: 'France' },
    settings: { language: 'en' }
  }));
  assert.equal(feffCity.location_label, 'Paris، France');
  assert.equal(S.parseBackup(JSON.stringify({
    app: 'meeqat', version: 1,
    location: { kind: 'city', city: '\u0085Paris', country: 'France' },
    settings: { language: 'en' }
  })), null);
  assert.equal(S.normalizeSettings(
    { monitor_name: '\ufeffDELL' }).monitor_name, 'DELL');
  // Error/dedupe emptiness (Rust trim in clean, but both
  // chars are stripped/unsafe there first): outcome-equal
  // guards so the literal mirror cannot regress them.
  assert.equal(S.normalizeSettings(
    { autostart_error: '\ufeff\u0085' }).autostart_error, null);
  assert.equal(S.normalizeSettings(
    { reminder_last: '\ufeff' }).reminder_last, null);
  assert.equal(S.normalizeSettings(
    { reminder_last: '\u0085' }).reminder_last, null);
});
