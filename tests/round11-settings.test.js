'use strict';
// Round 11 settings batch (audit 2026-12-23 round 11, JS
// settings items): late sync_location vs import (medium 3),
// section messages cleared by a later success in the same
// section (small 2), direction-correct export/import failure
// fallbacks (small 3 / CI 7), Asr/method results not clearing
// an unread location message + import-dialog cancel not
// invalidating location re-read/geolocation (small 5), and
// the raw Rust shortcut_error translated/sanitized (small 6).
// Settings window runs in a vm against a light fake DOM and
// a fake Rust store (harness adapted from round10-js.test.js),
// so the races are exercised, not grepped. Small 8
// (parseBackup mirror) lives in src/settings.js, outside
// this batch's ownership — not covered here.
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
const SETTINGS_CODE = src('settings.js');
const tick = async () => {
  for (let i = 0; i < 10; i++) await new Promise(setImmediate);
};
const todayIn = (tz) => L.dateKey(L.zonedNow(new Date(), tz));
const TODAY = todayIn('Africa/Cairo');
const day = (over = {}) => Object.assign(
  { fajr: false, dhuhr: false, asr: false, maghrib: false, isha: false },
  over);
const clone = (v) => JSON.parse(JSON.stringify(v));

// ---------- light fake DOM (both windows) ----------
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
    this.offsetWidth = 0;
    this.offsetHeight = 0;
    this.title = '';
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
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 880, height: 494 };
  }
  setPointerCapture() {}
  releasePointerCapture() {}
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
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
// Shared fake Rust: per-prayer merge inside the store, exactly
// the round-7 contract. A mark while disabled is refused with
// tracking_disabled and never re-enables anything.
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
function makeInvoke(store, calls, windowName, overrides = {}) {
  const fullDay = { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
    asr: '14:41', maghrib: '16:59', isha: '18:23' };
  const handlers = Object.assign({
    get_shell_state: () => storeShell(store),
    load_state: () => ({
      location_label: 'بنها، مصر', location_kind: 'city',
      latitude: 30.4668, longitude: 31.1848, timezone: 'Africa/Cairo',
      method: 5, scale: 1, generation: ++store.gen,
      days: { [TODAY]: fullDay }
    }),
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
    reset_tracking: () => {
      store.tracking = {};
      return storeShell(store);
    },
    list_monitors: () => [],
    notify_settings_changed: () => null,
    resize_widget: () => null,
    open_settings: () => null,
    check_update: () => null
  }, overrides);
  return (cmd, args) => {
    calls.push({ window: windowName, cmd, args });
    // Round-12 contract, like Rust: these commands REQUIRE
    // expectedImportCount and refuse superseded (the scale
    // probe: import_applied) when an import applied since
    // the click/save start, checked before anything writes.
    const CONTRACT = ['set_tracking_prayer', 'set_tracking_enabled',
      'reset_tracking', 'set_autostart', 'set_tray_visible',
      'save_settings', 'set_alert_settings', 'set_feature_settings'];
    if (CONTRACT.includes(cmd) && args
        && typeof args.expectedImportCount === 'number'
        && args.expectedImportCount !== store.importCount) {
      return Promise.reject(cmd === 'save_settings'
        ? 'import_applied' : 'superseded');
    }
    const h = handlers[cmd] || (() => storeShell(store));
    try { return Promise.resolve(h(args)); }
    catch (e) { return Promise.reject(e); }
  };
}
function makeSandbox(doc, invoke, opts = {}) {
  const eventListeners = {};
  let timerId = 0;
  const timers = new Map();
  const intervals = [];
  const windowListeners = {};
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
      },
      window: {
        getCurrentWindow: () => ({
          setSize: () => Promise.resolve(),
          startDragging: () => Promise.resolve()
        }),
        LogicalSize: class { constructor(w, h) { this.w = w; this.h = h; } }
      }
    },
    URLSearchParams, console,
    setTimeout: (fn, ms) => {
      const id = ++timerId; timers.set(id, { fn, ms }); return id;
    },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return ++timerId; },
    clearInterval() {},
    addEventListener(t, f) { (windowListeners[t] ||= []).push(f); }
  };
  if (opts.Audio) sandbox.Audio = opts.Audio;
  if (opts.fakeNow) {
    const RealDate = Date;
    sandbox.Date = class extends RealDate {
      static now() { return opts.fakeNow(); }
    };
  }
  if (opts.nowRef) {
    const RealDate = Date;
    sandbox.Date = class extends RealDate {
      constructor(...args) {
        super(...(args.length ? args : [opts.nowRef.ms]));
      }
      static now() { return opts.nowRef.ms; }
    };
  }
  if (opts.fixedNowMs !== undefined) {
    const RealDate = Date;
    const fixed = opts.fixedNowMs;
    sandbox.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [fixed])); }
      static now() { return fixed; }
    };
  }
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  return {
    sandbox, intervals,
    fireEvent(name, payload) {
      (eventListeners[name] || []).slice().forEach((f) => f({ payload }));
    },
    runTimers() {
      const due = [...timers.values()];
      timers.clear();
      due.forEach(({ fn }) => fn());
    },
    runTimersMs(ms) {
      for (const [id, t] of [...timers.entries()]) {
        if (t.ms === ms) { timers.delete(id); t.fn(); }
      }
    },
    fireWindow(t, ev = {}) {
      (windowListeners[t] || []).slice().forEach((f) => f(ev));
    },
    runInterval(ms) {
      intervals.filter((i) => i.ms === ms).forEach((i) => i.fn());
    },
    pendingTimers: () => timers.size
  };
}

// ---------- Settings window ----------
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
  const invoke = makeInvoke(store, calls, 'settings', overrides);
  const env = makeSandbox(doc, invoke, opts);
  vm.runInContext(SETTINGS_CODE, env.sandbox);
  vm.runInContext(src('settings-app.js'), env.sandbox);
  return Object.assign(env, {
    els, doc, pages,
    callsFor: (cmd) => calls.filter((c) => c.window === 'settings'
      && c.cmd === cmd),
    trackingBox(key) {
      return els['tracking-checks']
        .querySelectorAll('[data-tracking-prayer]')
        .find((b) => b.dataset.trackingPrayer === key);
    },
    sectionMessage(name) {
      const page = pages[name];
      const p = page.querySelectorAll('.message')[0];
      return p ? p.textContent : '';
    }
  });
}

function syncPayload(store, over = {}) {
  return Object.assign({
    location_label: 'بنها، مصر', location_kind: 'city',
    latitude: 30.4668, longitude: 31.1848, timezone: 'Africa/Cairo',
    method: 5, scale: 1, generation: ++store.gen, days: {}
  }, over);
}
async function armAndConfirmImport(settings) {
  settings.els['btn-import-settings'].click();
  await tick();
  settings.els['btn-import-settings'].click();
  await tick();
}

// ---------- medium 3: late sync_location vs import ----------
test('medium3) sync result delivered after import does not stomp imported place', async () => {
  const store = makeStore();
  const calls = [];
  const syncGate = deferred();
  let imported = false;
  const settings = createSettings(store, calls, {
    sync_location: () => syncGate.promise,
    import_settings: () => { imported = true; return storeShell(store); },
    load_state: () => syncPayload(store, imported
      ? { location_label: 'القاهرة، مصر', latitude: 30.0444, longitude: 31.2357 }
      : {})
  });
  await tick();
  // City search starts; Rust applies it before the import but
  // the reply is delivered only after (the audit window).
  settings.els['input-city'].value = 'Benha';
  settings.els['input-country'].value = 'Egypt';
  settings.els['btn-search'].click();
  await tick();
  await armAndConfirmImport(settings);
  assert.equal(settings.els['panel-current-label'].textContent, 'القاهرة، مصر');
  // Late sync reply, no payload generation (older Rust shape)
  // so only the locationGen snapshot can refuse it.
  syncGate.resolve({
    location_label: 'بنها، مصر', location_kind: 'city',
    latitude: 30.4668, longitude: 31.1848, timezone: 'Africa/Cairo',
    source: 'offline', days: {}
  });
  await tick();
  assert.equal(settings.els['panel-current-label'].textContent, 'القاهرة، مصر');
  assert.notEqual(settings.els['panel-message'].textContent,
    I.t('ar', 'appliedOffline'));
});

test('medium3) sync failure delivered after import stays silent', async () => {
  const store = makeStore();
  const calls = [];
  const syncGate = deferred();
  let imported = false;
  const settings = createSettings(store, calls, {
    sync_location: () => syncGate.promise,
    import_settings: () => { imported = true; return storeShell(store); },
    load_state: () => syncPayload(store, imported
      ? { location_label: 'القاهرة، مصر' } : {})
  });
  await tick();
  settings.els['input-city'].value = 'Benha';
  settings.els['input-country'].value = 'Egypt';
  settings.els['btn-search'].click();
  await tick();
  await armAndConfirmImport(settings);
  syncGate.reject('offline');
  await tick();
  assert.equal(settings.els['panel-current-label'].textContent, 'القاهرة، مصر');
  assert.equal(settings.els['panel-message'].textContent, '');
});

test('medium3) later sync choice still wins over an earlier sync applying first', async () => {
  const store = makeStore();
  const calls = [];
  const gates = [deferred(), deferred()];
  let n = 0;
  const settings = createSettings(store, calls, {
    sync_location: () => gates[n++].promise
  });
  await tick();
  settings.els['input-city'].value = 'Benha';
  settings.els['input-country'].value = 'Egypt';
  settings.els['btn-search'].click();
  settings.els['input-city'].value = 'Cairo';
  settings.els['btn-search'].click();
  await tick();
  gates[0].resolve(syncPayload(store));
  await tick();
  gates[1].resolve(syncPayload(store,
    { location_label: 'القاهرة، مصر', latitude: 30.0444, longitude: 31.2357 }));
  await tick();
  assert.equal(settings.els['panel-current-label'].textContent, 'القاهرة، مصر');
});

// ---------- small 2: section messages cleared by later success ----------
test('small2) section save failure cleared by later success in same section', async () => {
  const store = makeStore();
  const calls = [];
  let fail = true;
  const settings = createSettings(store, calls, {
    set_ui_settings: () => {
      if (fail) throw 'io_error';
      return storeShell(store);
    }
  });
  await tick();
  settings.els['sel-theme'].value = 'light';
  settings.els['sel-theme'].fire('change');
  settings.runTimers(); // debounce
  await tick();
  assert.equal(settings.sectionMessage('appearance'),
    I.t('ar', 'saveFailed'));
  fail = false;
  settings.els['sel-theme'].value = 'dark';
  settings.els['sel-theme'].fire('change');
  settings.runTimers();
  await tick();
  assert.equal(settings.sectionMessage('appearance'), '');
});

test('small2) loadStateFailed cleared when location read later succeeds', async () => {
  const store = makeStore();
  const calls = [];
  let fail = true;
  const settings = createSettings(store, calls, {
    load_state: () => {
      if (fail) throw 'io_error';
      return syncPayload(store);
    }
  });
  await tick();
  assert.equal(settings.els['panel-message'].textContent,
    I.t('ar', 'loadStateFailed'));
  fail = false;
  settings.runInterval(30000); // unknown-location retry
  await tick();
  assert.equal(settings.els['panel-message'].textContent, '');
  assert.equal(settings.els['panel-current-label'].textContent,
    I.t('ar', 'benhaEgypt'));
});

test('small2) monitorsFailed cleared when monitor list later succeeds', async () => {
  const store = makeStore();
  const calls = [];
  let fail = true;
  const settings = createSettings(store, calls, {
    list_monitors: () => {
      if (fail) throw 'io_error';
      return [];
    }
  });
  await tick();
  assert.equal(settings.sectionMessage('appearance'),
    I.t('ar', 'monitorsFailed'));
  fail = false;
  settings.fireEvent('settings-changed', {});
  await tick();
  assert.equal(settings.sectionMessage('appearance'), '');
});

test('small2) armed import summary cleared when file dialog is cancelled', async () => {
  const store = makeStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    import_settings: () => null // dialog cancelled
  });
  await tick();
  settings.els['btn-import-settings'].click();
  await tick();
  assert.equal(settings.sectionMessage('shortcuts'),
    I.t('ar', 'importConfirm'));
  settings.els['btn-import-settings'].click();
  await tick();
  assert.equal(settings.sectionMessage('shortcuts'), '');
});

test('small2) feature save does not erase a backup result in shortcuts', async () => {
  const store = makeStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    export_settings: () => true,
    set_feature_settings: () => storeShell(store)
  });
  await tick();
  settings.els['btn-export-settings'].click();
  await tick();
  assert.equal(settings.sectionMessage('shortcuts'),
    I.t('ar', 'backupDone'));
  settings.els['sel-ramadan-mode'].value = 'on';
  settings.els['sel-ramadan-mode'].fire('change');
  settings.runTimers(); // debounce
  await tick();
  assert.equal(settings.sectionMessage('shortcuts'),
    I.t('ar', 'backupDone'));
});

// ---------- small 3 / CI 7: export/import fallback direction ----------
test('small3) export failure does not claim an invalid backup file', async () => {
  const store = makeStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    export_settings: () => { throw 'io_error'; }
  });
  await tick();
  settings.els['btn-export-settings'].click();
  await tick();
  assert.equal(settings.sectionMessage('shortcuts'),
    I.t('ar', 'exportFailed'));
  assert.notEqual(settings.sectionMessage('shortcuts'),
    I.t('ar', 'backupFailed'));
});

test('small3) import failure uses the import fallback, not invalid-file', async () => {
  const store = makeStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    import_settings: () => { throw 'io_error'; }
  });
  await tick();
  await armAndConfirmImport(settings);
  assert.equal(settings.sectionMessage('shortcuts'),
    I.t('ar', 'importFailed'));
  assert.notEqual(settings.sectionMessage('shortcuts'),
    I.t('ar', 'backupFailed'));
});

test('small3) exportFailed/importFailed/shortcutRegisterFailed in all six, distinct', () => {
  for (const lang of ['ar', 'en', 'ur', 'id', 'tr', 'fr']) {
    for (const key of ['exportFailed', 'importFailed',
      'shortcutRegisterFailed']) {
      assert.ok(I.STRINGS[lang][key], lang + '.' + key);
      assert.notEqual(I.STRINGS[lang][key], key);
      assert.notEqual(I.STRINGS[lang][key],
        I.STRINGS[lang].backupFailed, lang + '.' + key);
    }
    assert.notEqual(I.STRINGS[lang].exportFailed,
      I.STRINGS[lang].importFailed, lang);
  }
  const arKeys = Object.keys(I.STRINGS.ar).sort();
  for (const lang of ['en', 'ur', 'id', 'tr', 'fr']) {
    assert.deepStrictEqual(Object.keys(I.STRINGS[lang]).sort(), arKeys,
      'parity ' + lang);
  }
});

// ---------- small 5: Asr/method message + import cancel ----------
test('small5) Asr/method results do not clear an unread location message', async () => {
  const store = makeStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    set_asr_school: () => syncPayload(store, { source: 'offline' }),
    set_calc_method: () => syncPayload(store, { source: 'offline' })
  });
  await tick();
  settings.els['btn-search'].click(); // empty city/country
  await tick();
  assert.equal(settings.els['panel-message'].textContent,
    I.t('ar', 'enterCityCountry'));
  settings.els['sel-asr-school'].value = '1';
  settings.els['sel-asr-school'].fire('change');
  await tick();
  assert.equal(settings.els['panel-message'].textContent,
    I.t('ar', 'enterCityCountry'));
  settings.els['sel-calc-method'].value = '3';
  settings.els['sel-calc-method'].fire('change');
  await tick();
  assert.equal(settings.els['panel-message'].textContent,
    I.t('ar', 'enterCityCountry'));
});

test('small5) Asr offline notice still shows on an empty panel; own failure clears', async () => {
  const store = makeStore();
  const calls = [];
  let fail = true;
  const settings = createSettings(store, calls, {
    set_asr_school: () => {
      if (fail) throw 'io_error';
      return syncPayload(store, { source: 'offline' });
    }
  });
  await tick();
  settings.els['sel-asr-school'].value = '1';
  settings.els['sel-asr-school'].fire('change');
  await tick();
  assert.equal(settings.els['panel-message'].textContent,
    I.t('ar', 'saveFailed'));
  fail = false;
  settings.els['sel-asr-school'].value = '0';
  settings.els['sel-asr-school'].fire('change');
  await tick();
  assert.equal(settings.els['panel-message'].textContent,
    I.t('ar', 'appliedOffline'));
});

test('small5) cancelled import dialog does not invalidate pending geolocation', async () => {
  const store = makeStore();
  const calls = [];
  let geoSuccess = null;
  const settings = createSettings(store, calls, {
    import_settings: () => null, // dialog cancelled
    sync_location: () => syncPayload(store,
      { location_label: 'موقعي الحالي', location_kind: 'coords' })
  }, {
    geolocation: {
      getCurrentPosition(success) { geoSuccess = success; }
    }
  });
  await tick();
  settings.els['btn-import-settings'].click(); // arm
  await tick();
  settings.els['btn-current-location'].click();
  assert.ok(geoSuccess, 'geolocation requested');
  settings.els['btn-import-settings'].click(); // confirm -> dialog
  await tick();
  // Fix arrives after the cancel: still the user's request.
  geoSuccess({ coords: { latitude: 30.5, longitude: 31.2 } });
  await tick();
  const syncs = settings.callsFor('sync_location');
  assert.equal(syncs.length, 1);
  assert.equal(syncs[0].args.location.kind, 'coords');
  assert.notEqual(settings.els['panel-message'].textContent,
    I.t('ar', 'geoCancelledByBackup'));
});

test('small5) cancelled import dialog does not invalidate in-flight location re-read', async () => {
  const store = makeStore();
  const calls = [];
  const loadGate = deferred();
  let loads = 0;
  const settings = createSettings(store, calls, {
    import_settings: () => null,
    load_state: () => (++loads === 1
      ? syncPayload(store) : loadGate.promise)
  });
  await tick();
  assert.equal(settings.els['panel-current-label'].textContent,
    I.t('ar', 'benhaEgypt'));
  settings.fireEvent('settings-changed', { location_label: 'x' });
  await tick();
  await armAndConfirmImport(settings);
  loadGate.resolve(syncPayload(store,
    { location_label: 'الجيزة، مصر', latitude: 30.0131, longitude: 31.2089 }));
  await tick();
  assert.equal(settings.els['panel-current-label'].textContent, 'الجيزة، مصر');
});

// ---------- small 6: raw shortcut_error translated/sanitized ----------
test('small6) stored shortcut_error is translated and follows language', async () => {
  const store = makeStore();
  const calls = [];
  store.shellOver = {
    shortcut_error: 'dangerous_shortcut: Ctrl+C (needs Ctrl, Alt or Super; '
      + 'a bare or Shift-only key would hijack typing)'
  };
  const settings = createSettings(store, calls, {
    set_ui_settings: () => storeShell(store, { language: 'en' })
  });
  await tick();
  const line = settings.els['shortcut-error'].textContent;
  assert.equal(line, I.t('ar', 'shortcutDangerous'));
  assert.ok(!line.includes('dangerous_shortcut'));
  assert.ok(!line.includes('Ctrl+C'));
  settings.els['sel-language'].value = 'en';
  settings.els['sel-language'].fire('change');
  await tick();
  assert.equal(settings.els['shortcut-error'].textContent,
    I.t('en', 'shortcutDangerous'));
});

test('small6) joined/unknown shortcut_error segments are sanitized', async () => {
  const store = makeStore();
  const calls = [];
  store.shellOver = {
    shortcut_error: 'duplicate_shortcut: Ctrl+Alt+M; '
      + 'Ctrl+Alt+S: OS error 12345 already registered'
  };
  const settings = createSettings(store, calls, {});
  await tick();
  const line = settings.els['shortcut-error'].textContent;
  assert.ok(line.includes(I.t('ar', 'shortcutDuplicate')), line);
  assert.ok(line.includes(I.t('ar', 'shortcutRegisterFailed')), line);
  assert.ok(!line.includes('duplicate_shortcut'), line);
  assert.ok(!line.includes('12345'), line);
});

// ---------- small 8: parseBackup mirror (coordinator) ----------
test('small8) parseBackup shortcut cap is byte-measured like Rust', () => {
  // 33 Arabic chars = 66 UTF-8 bytes but 33 UTF-16 units:
  // Rust trim().len() refuses it, so the mirror must too.
  const over = JSON.stringify({ app: 'meeqat', version: 1,
    settings: { shortcut_toggle: 'ع'.repeat(33) } });
  assert.equal(S.parseBackup(over), null);
  const ok = JSON.stringify({ app: 'meeqat', version: 1,
    settings: { shortcut_toggle: 'ع'.repeat(32) } });
  assert.ok(S.parseBackup(ok));
  // Top-level array is not an envelope. A present-but-invalid
  // envelope location rejects the whole backup (round 33 mirror
  // of Rust invalid_backup_location), array location included.
  assert.equal(S.parseBackup('[]'), null);
  const arrLoc = S.parseBackup(JSON.stringify({ app: 'meeqat',
    version: 1, settings: {}, location: [1, 2] }));
  assert.equal(arrLoc, null);
});
