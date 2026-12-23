'use strict';
// Round 7 JS batch (audit 2026-12-23): per-prayer tracking
// contract (#1 JS side), settings shell generation guard (#4),
// partial import refresh (#5), widget changes during import +
// tracking_disabled (#6), and the small UI items: tomorrow's
// known Fajr on a polar/partial today, held Enter/Space import
// confirm, adhan re-enable in the same minute, widget tracking
// focus, widget script-load banner, dedupe pruning, and
// Guam/Saipan/Pago Pago auto method = ISNA. Both windows run
// in a vm against a light fake DOM and a shared fake Rust
// store, so the two-window races are exercised, not grepped.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const L = require('../src/logic.js');
const I = require('../src/i18n.js');
const C = require('../src/calc.js');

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
    this.style = { setProperty() {} };
    this.className = '';
    this.id = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.scrollTop = 0;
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
  const sandbox = {
    document: doc,
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', platform: 'Win32' },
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

// ---------- Widget window ----------
function createWidget(store, calls, overrides = {}, opts = {}) {
  const doc = makeDoc();
  const main = new El('main', doc); main.id = 'widget'; main.className = 'widget';
  doc.body.appendChild(main);
  const banner = new El('div', doc);
  banner.id = 'widget-error'; banner.className = 'widget-error';
  banner.hidden = true;
  main.appendChild(banner);
  const wide = new El('section', doc); wide.id = 'wide';
  main.appendChild(wide);
  const mk = (tag, id, parent) => {
    const el = new El(tag, doc); el.id = id;
    (parent || wide).appendChild(el);
    return el;
  };
  mk('span', 'wide-next-name'); mk('span', 'pill-label');
  const cd = mk('div', 'wide-countdown');
  mk('span', 'count-main', cd); mk('span', 'count-sec', cd);
  mk('div', 'col-right'); mk('div', 'col-left');
  mk('div', 'hijri-date'); mk('div', 'tracking-row');
  mk('button', 'btn-location', main);
  mk('div', 'grip', main);
  const menu = mk('nav', 'context-menu', main);
  menu.className = 'context-menu'; menu.hidden = true;
  for (const action of ['toggle-widget', 'location', 'stop-adhan',
    'autostart', 'tray', 'quit']) {
    const b = new El('button', doc);
    b.dataset.action = action;
    if (action === 'stop-adhan') b.id = 'menu-stop-adhan';
    const check = new El('span', doc);
    if (action === 'autostart') check.dataset.check = 'autostart';
    if (action === 'tray') check.dataset.check = 'tray_visible';
    b.appendChild(check);
    menu.appendChild(b);
  }
  mk('p', 'menu-error', menu);
  const invoke = makeInvoke(store, calls, 'widget', overrides);
  const env = makeSandbox(doc, invoke, opts);
  vm.runInContext(SETTINGS_CODE, env.sandbox);
  vm.runInContext(src('app.js'), env.sandbox);
  const els = {};
  for (const id of ['widget', 'wide', 'tracking-row', 'context-menu',
    'menu-error', 'menu-stop-adhan', 'btn-location', 'grip',
    'widget-error']) {
    els[id] = doc.getElementById(id);
  }
  return Object.assign(env, {
    els, doc,
    callsFor: (cmd) => calls.filter((c) => c.window === 'widget'
      && c.cmd === cmd),
    trackingBtn(key) {
      return els['tracking-row']
        .querySelectorAll('[data-tracking-prayer]')
        .find((b) => b.dataset.trackingPrayer === key);
    },
    menuBtn(action) {
      return els['context-menu'].querySelectorAll('button')
        .find((b) => b.dataset.action === action);
    }
  });
}

// ---------- #1 two windows, per-prayer contract ----------
test('1) two windows: Fajr from widget + Dhuhr from Settings, each sends only its prayer', async () => {
  const store = makeStore();
  const calls = [];
  const widget = createWidget(store, calls);
  const settings = createSettings(store, calls);
  await tick();
  assert.ok(widget.trackingBtn('fajr'), 'widget tracking row rendered');
  assert.ok(settings.trackingBox('dhuhr'), 'settings tracking checks rendered');
  // Both marks before ANY re-read/broadcast is delivered.
  widget.trackingBtn('fajr').click();
  const dhuhr = settings.trackingBox('dhuhr');
  dhuhr.checked = true;
  dhuhr.fire('change');
  await tick();
  const wMark = widget.callsFor('set_tracking_prayer');
  const sMark = settings.callsFor('set_tracking_prayer');
  assert.equal(wMark.length, 1);
  assert.equal(sMark.length, 1);
  assert.deepEqual(clone(wMark[0].args),
    { dateKey: TODAY, prayer: 'fajr', value: true,
      expectedImportCount: 0 });
  assert.deepEqual(clone(sMark[0].args),
    { dateKey: TODAY, prayer: 'dhuhr', value: true,
      expectedImportCount: 0 });
  // No whole-day / enabled payload anywhere, no old command.
  assert.equal(calls.filter((c) => c.cmd === 'set_tracking').length, 0);
  for (const c of [...wMark, ...sMark]) {
    assert.deepEqual(Object.keys(c.args).sort(),
      ['dateKey', 'expectedImportCount', 'prayer', 'value']);
  }
  // Rust merged both: neither mark stomped the other.
  assert.equal(store.tracking[TODAY].fajr, true);
  assert.equal(store.tracking[TODAY].dhuhr, true);
  // Broadcast re-read shows both marks in both windows.
  widget.fireEvent('settings-changed', null);
  settings.fireEvent('settings-changed', null);
  await tick();
  assert.equal(settings.trackingBox('fajr').checked, true);
  assert.equal(settings.trackingBox('dhuhr').checked, true);
  assert.ok(widget.trackingBtn('fajr').className.includes('done'));
  assert.ok(widget.trackingBtn('dhuhr').className.includes('done'));
});

test('1/6) disable during a widget mark: tracking_disabled re-reads, never re-enables', async () => {
  const store = makeStore();
  const calls = [];
  const mark = deferred();
  let firstMark = true;
  const widget = createWidget(store, calls, {
    set_tracking_prayer: (args) => {
      if (firstMark) { firstMark = false; return mark.promise; }
      if (!store.enabled) throw 'tracking_disabled';
      store.tracking[args.dateKey][args.prayer] = args.value;
      return storeShell(store);
    }
  });
  const settings = createSettings(store, calls);
  await tick();
  // Widget mark in flight (optimistic), then Settings disables.
  widget.trackingBtn('fajr').click();
  await tick();
  assert.ok(widget.trackingBtn('fajr').className.includes('done'));
  const chk = settings.els['chk-tracking'];
  chk.checked = false;
  chk.fire('change');
  await tick();
  assert.deepEqual(clone(settings.callsFor('set_tracking_enabled')[0].args),
    { enabled: false, expectedImportCount: 0 });
  assert.equal(store.enabled, false);
  // Rust now refuses the in-flight mark: disabled meanwhile.
  mark.reject('tracking_disabled');
  await tick();
  // Optimistic mark gone with the row; nothing re-enabled it.
  assert.equal(widget.els['tracking-row'].hidden, true);
  assert.equal(widget.els['tracking-row'].style.display, 'none');
  assert.equal(store.enabled, false);
  assert.equal(widget.callsFor('set_tracking_enabled').length, 0);
  assert.equal(calls.filter((c) => c.cmd === 'set_tracking_enabled'
    && c.args.enabled === true).length, 0);
  assert.equal(widget.els['menu-error'].textContent,
    I.t('ar', 'trackingDisabled'));
  // A Settings mark while disabled is refused the same way:
  // message shown, checkbox stays off, still not re-enabled.
  const box = settings.trackingBox('dhuhr');
  box.checked = true;
  box.fire('change');
  await tick();
  assert.equal(store.enabled, false);
  assert.equal(settings.els['chk-tracking'].checked, false);
  assert.ok(settings.sectionMessage('ramadan')
    .includes(I.t('ar', 'trackingDisabled')));
  assert.equal(calls.filter((c) => c.cmd === 'set_tracking_enabled'
    && c.args.enabled === true).length, 0);
});

test('1) Settings toggle/reset send only their own operation', async () => {
  const store = makeStore({ enabled: false,
    tracking: { [TODAY]: day({ fajr: true }) } });
  const calls = [];
  const settings = createSettings(store, calls);
  await tick();
  const chk = settings.els['chk-tracking'];
  chk.checked = true;
  chk.fire('change');
  await tick();
  assert.deepEqual(clone(settings.callsFor('set_tracking_enabled')[0].args),
    { enabled: true, expectedImportCount: 0 });
  settings.els['btn-reset-tracking'].click();
  await tick();
  assert.deepEqual(clone(settings.callsFor('reset_tracking')[0].args),
    { expectedImportCount: 0 });
  assert.deepEqual(store.tracking, {});
  chk.checked = false;
  chk.fire('change');
  await tick();
  assert.deepEqual(clone(settings.callsFor('set_tracking_enabled')[1].args),
    { enabled: false, expectedImportCount: 0 });
  assert.equal(calls.filter((c) => c.cmd === 'set_tracking').length, 0);
  assert.equal(settings.callsFor('set_tracking_prayer').length, 0);
});

// ---------- #4 settings shell generation guard ----------
test('4) stale shell reply dropped whole; ack outside rejection; equal/absent accepted', async () => {
  const store = makeStore();
  const calls = [];
  let shellQueue = [
    shellPayload({ generation: 10, tracking_enabled: true,
      tracking: { [TODAY]: day() } })
  ];
  const settings = createSettings(store, calls, {
    get_shell_state: () => shellQueue.shift() || storeShell(store),
    // Save reply created BEFORE the broadcast shell (gen 11 < 12)
    // but delivered after it: the audit scenario.
    set_reminder_enabled: () => shellPayload({ generation: 11,
      tracking_enabled: true, tracking: { [TODAY]: day() },
      reminder_enabled: true, language: 'en' })
  });
  await tick();
  assert.equal(settings.trackingBox('fajr').checked, false);
  // Widget mark broadcast: shell gen 12 with Fajr marked.
  shellQueue = [shellPayload({ generation: 12, tracking_enabled: true,
    tracking: { [TODAY]: day({ fajr: true }) } })];
  settings.fireEvent('settings-changed', null);
  await tick();
  assert.equal(settings.trackingBox('fajr').checked, true);
  // Local reminder save; its stale gen-11 reply must write
  // NOTHING: Fajr mark and language survive.
  const chk = settings.els['chk-reminder'];
  chk.checked = true;
  chk.fire('change');
  await tick();
  assert.equal(settings.trackingBox('fajr').checked, true);
  assert.equal(settings.els['sel-language'].value, 'ar');
  // Ack lived outside the rejection: the reminder group is not
  // stuck dirty, so the next external shell (gen 13) applies.
  shellQueue = [shellPayload({ generation: 13, tracking_enabled: true,
    tracking: { [TODAY]: day({ fajr: true }) },
    reminder_enabled: false })];
  settings.fireEvent('settings-changed', null);
  await tick();
  assert.equal(chk.checked, false);
  // Equal generation accepted (same creation, idempotent).
  shellQueue = [shellPayload({ generation: 13, tracking_enabled: true,
    tracking: { [TODAY]: day({ fajr: true }) }, language: 'en' })];
  settings.fireEvent('settings-changed', null);
  await tick();
  assert.equal(settings.els['sel-language'].value, 'en');
  // Absent generation accepted (older Rust).
  shellQueue = [shellPayload({ tracking_enabled: true,
    tracking: { [TODAY]: day({ fajr: true }) }, language: 'ar' })];
  settings.fireEvent('settings-changed', null);
  await tick();
  assert.equal(settings.els['sel-language'].value, 'ar');
});

// ---------- #5 partial import ----------
test('5) partial import refreshes shell + location and notifies the widget', async () => {
  const store = makeStore();
  const calls = [];
  let imported = false;
  const settings = createSettings(store, calls, {
    import_settings: () => {
      imported = true;
      throw 'import_partial_settings_applied_cache_save_failed';
    },
    get_shell_state: () => imported
      ? shellPayload({ generation: ++store.gen, language: 'en',
        tracking_enabled: true, tracking: { [TODAY]: day() } })
      : storeShell(store),
    load_state: () => imported
      ? { location_label: 'Muscat، Oman', location_kind: 'city',
        latitude: 23.588, longitude: 58.3829, timezone: 'Asia/Muscat',
        method: 8, scale: 1, generation: ++store.gen, days: {} }
      : { location_label: 'بنها، مصر', location_kind: 'city',
        latitude: 30.4668, longitude: 31.1848, timezone: 'Africa/Cairo',
        method: 5, scale: 1, generation: ++store.gen, days: {} }
  });
  await tick();
  assert.ok(settings.els['panel-current-label'].textContent
    .includes('بنها'));
  const shellBefore = settings.callsFor('get_shell_state').length;
  const loadBefore = settings.callsFor('load_state').length;
  const notifyBefore = settings.callsFor('notify_settings_changed').length;
  settings.els['btn-import-settings'].click(); // arm
  await tick();
  settings.els['btn-import-settings'].click(); // confirm
  await tick();
  assert.equal(settings.callsFor('import_settings').length, 1);
  // The partial code re-read shell AND location and notified,
  // instead of leaving stale controls over the imported state.
  assert.ok(settings.callsFor('get_shell_state').length > shellBefore);
  assert.ok(settings.callsFor('load_state').length > loadBefore);
  assert.ok(settings.callsFor('notify_settings_changed').length
    > notifyBefore);
  assert.ok(settings.els['panel-current-label'].textContent
    .includes('Muscat'));
  assert.equal(settings.els['sel-language'].value, 'en');
  assert.ok(settings.sectionMessage('shortcuts')
    .includes(I.t('en', 'importPartialApplied')));
});

// ---------- #6 widget changes during import ----------
test('6) widget mark + autostart retry on import_in_progress, then land', async () => {
  const store = makeStore();
  const calls = [];
  let markFails = 2;
  let autostartFails = 1;
  const widget = createWidget(store, calls, {
    set_tracking_prayer: (args) => {
      if (markFails-- > 0) throw 'import_in_progress';
      store.tracking[args.dateKey][args.prayer] = args.value;
      return storeShell(store);
    },
    set_autostart: (args) => {
      if (autostartFails-- > 0) throw 'import_in_progress';
      return storeShell(store, { autostart: args.enabled });
    }
  });
  await tick();
  widget.trackingBtn('fajr').click();
  await tick();
  // Still retrying: optimistic mark stays, no silent revert.
  assert.ok(widget.trackingBtn('fajr').className.includes('done'));
  for (let i = 0; i < 4; i++) { widget.runTimers(); await tick(); }
  assert.equal(widget.callsFor('set_tracking_prayer').length, 3);
  assert.equal(store.tracking[TODAY].fajr, true);
  assert.ok(widget.callsFor('notify_settings_changed').length >= 1);
  // Autostart toggle from the context menu retries too.
  const btn = widget.menuBtn('autostart');
  widget.els['context-menu'].fire('click', { target: btn });
  await tick();
  for (let i = 0; i < 3; i++) { widget.runTimers(); await tick(); }
  assert.equal(widget.callsFor('set_autostart').length, 2);
  assert.deepEqual(clone(widget.callsFor('set_autostart')[0].args),
    { enabled: false, expectedImportCount: 0 });
});

test('6) import retries are bounded and fail visibly, mark reverts by re-read', async () => {
  const store = makeStore();
  const calls = [];
  const widget = createWidget(store, calls, {
    set_tracking_prayer: () => { throw 'import_in_progress'; }
  });
  await tick();
  widget.trackingBtn('fajr').click();
  await tick();
  for (let i = 0; i < 10; i++) { widget.runTimers(); await tick(); }
  // 1 initial + 5 bounded retries, then it stops.
  assert.equal(widget.callsFor('set_tracking_prayer').length, 6);
  assert.equal(store.tracking[TODAY].fajr, false);
  assert.ok(!widget.trackingBtn('fajr').className.includes('done'));
  assert.equal(widget.els['menu-error'].textContent,
    I.t('ar', 'importInProgress'));
});

// ---------- small: tomorrow Fajr on polar/partial today ----------
test('small) known tomorrow Fajr counts down and reminds on a partial today', () => {
  // Audit scenario: partial today, tomorrow Fajr 00:10, 23:55.
  const days = {
    '2026-12-22': { fajr: '05:15' },
    '2026-12-23': { fajr: '00:10' }
  };
  const st = L.computeState(days, new Date(2026, 11, 22, 23, 55, 30));
  assert.equal(st.nextKey, 'fajr');
  assert.equal(st.nextDateKey, '2026-12-23');
  assert.equal(st.secondsLeft, 870);
  // Round 13: today's known Fajr row shows; the rest dash.
  assert.deepEqual(st.today, { fajr: '05:15' });
  const due = L.reminderDue(days, new Date(2026, 11, 22, 23, 55, 30));
  assert.equal(due.prayer, 'fajr');
  assert.equal(due.dedupeKey, '2026-12-23:fajr');
  // A normal tomorrow Fajr tonight after a broken today shows too.
  const evening = {
    '2026-12-22': { fajr: '05:15' },
    '2026-12-23': { fajr: '05:16' }
  };
  const st2 = L.computeState(evening, new Date(2026, 11, 22, 23, 55, 0));
  assert.equal(st2.nextKey, 'fajr');
  assert.equal(st2.secondsLeft, (1440 + 316 - 1435) * 60);
  // But a broken today at noon still never jumps a whole day.
  assert.equal(L.computeState(evening, new Date(2026, 11, 22, 12, 0, 0)),
    null);
  assert.equal(L.reminderDue(evening, new Date(2026, 11, 22, 12, 0, 0)),
    null);
});

// ---------- small: held Enter/Space import confirm ----------
test('small) held Enter arms but never confirms; deliberate press after reading does', async () => {
  const store = makeStore();
  const calls = [];
  let nowMs = 1000000;
  const settings = createSettings(store, calls, {
    import_settings: () => storeShell(store)
  }, { fakeNow: () => nowMs });
  await tick();
  const btn = settings.els['btn-import-settings'];
  // Press Enter: arms.
  btn.fire('keydown', { key: 'Enter', repeat: false });
  btn.fire('click', { detail: 0 });
  await tick();
  assert.equal(btn.textContent, I.t('ar', 'importConfirmBtn'));
  // Hold it: auto-repeat clicks, even past the minimum arm age,
  // never confirm.
  nowMs += 5000;
  for (let i = 0; i < 3; i++) {
    btn.fire('keydown', { key: 'Enter', repeat: true });
    btn.fire('click', { detail: 0 });
    await tick();
  }
  assert.equal(settings.callsFor('import_settings').length, 0);
  assert.equal(btn.textContent, I.t('ar', 'importConfirmBtn'));
  // Release and press deliberately: confirms.
  btn.fire('keydown', { key: 'Enter', repeat: false });
  btn.fire('click', { detail: 0 });
  await tick();
  assert.equal(settings.callsFor('import_settings').length, 1);
});

test('small) keyboard confirm inside the minimum arm age is ignored (Space)', async () => {
  const store = makeStore();
  const calls = [];
  let nowMs = 2000000;
  const settings = createSettings(store, calls, {
    import_settings: () => storeShell(store)
  }, { fakeNow: () => nowMs });
  await tick();
  const btn = settings.els['btn-import-settings'];
  btn.fire('keydown', { key: ' ', repeat: false });
  btn.fire('click', { detail: 0 }); // arm
  await tick();
  nowMs += 500; // summary cannot have been read yet
  btn.fire('keydown', { key: ' ', repeat: false });
  btn.fire('click', { detail: 0 });
  await tick();
  assert.equal(settings.callsFor('import_settings').length, 0);
  nowMs += 600; // past the 1s minimum
  btn.fire('keydown', { key: ' ', repeat: false });
  btn.fire('click', { detail: 0 });
  await tick();
  assert.equal(settings.callsFor('import_settings').length, 1);
});

// ---------- small: focus, banner, adhan claim, dedupe, Guam ----------
test('small) widget tracking focus survives a rebuild', async () => {
  const store = makeStore();
  const calls = [];
  const widget = createWidget(store, calls);
  await tick();
  widget.trackingBtn('dhuhr').focus();
  assert.equal(widget.doc.activeElement.dataset.trackingPrayer, 'dhuhr');
  widget.fireEvent('settings-changed', null); // shell re-read rebuilds
  await tick();
  assert.equal(widget.doc.activeElement.dataset.trackingPrayer, 'dhuhr');
  assert.notEqual(widget.doc.activeElement, widget.trackingBtn('fajr'));
});

test('small) widget script-load banner like Settings', async () => {
  const html = src('index.html');
  assert.ok(html.includes('id="widget-error"'));
  assert.ok(html.indexOf('settings-error.js')
    < html.indexOf('logic.js'));
  assert.ok(html.indexOf('settings-error.js')
    < html.indexOf('app.js'));
  assert.ok(src('styles.css').includes('.widget-error[hidden]'));
  // Behaviour: a failed script load shows the persistent banner
  // naming the file, in the widget wording; click dismisses.
  const doc = makeDoc();
  const banner = new El('div', doc);
  banner.id = 'widget-error'; banner.hidden = true;
  doc.body.appendChild(banner);
  const listeners = {};
  const sandbox = {
    document: doc, console,
    addEventListener: (t, f) => { (listeners[t] ||= []).push(f); }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src('settings-error.js'), sandbox);
  (listeners.error || []).forEach((f) => f({
    target: { tagName: 'SCRIPT', src: 'tauri://localhost/app.js' }
  }));
  assert.equal(banner.hidden, false);
  assert.ok(banner.textContent.includes('app.js'));
  assert.ok(banner.textContent.includes(I.t('ar', 'widgetError')));
  (doc.listeners.click || []).forEach((f) => f({ target: banner }));
  assert.equal(banner.hidden, true);
  for (const lang of Object.keys(I.STRINGS)) {
    assert.ok(I.STRINGS[lang].widgetError, lang);
    assert.ok(I.STRINGS[lang].trackingDisabled, lang);
  }
});

test('small) adhan dropped while disabled releases its claim for same-minute re-enable', () => {
  const app = src('app.js');
  const drain = app.slice(app.indexOf('function drainAdhanQueue'),
    app.indexOf('function ensureAdhanAudio'));
  assert.ok(drain.includes("dropAdhan(next, 'disabled while queued')"));
  assert.ok(drain.includes('delete adhanClaimed[next.dedupeKey];'));
  const retry = app.slice(app.indexOf('function checkAdhanRetry'),
    app.indexOf('function checkPrayerDue'));
  assert.ok(retry.includes("dropAdhan(adhanPending, 'disabled before retry')"));
  assert.ok(retry.includes('delete adhanClaimed[adhanPending.dedupeKey];'));
  // With the claim released, checkPrayerDue re-queues it when
  // re-enabled inside the prayer minute (willPlay gate first).
  const due = app.slice(app.indexOf('function checkPrayerDue'),
    app.indexOf('// Settings live'));
  assert.ok(due.indexOf('adhanEnabledFor(due.prayer)')
    < due.indexOf('adhanClaimed[due.dedupeKey] = true'));
});

test('small) dedupe maps prune to yesterday+today', () => {
  const map = {
    '2026-12-20:fajr': true, '2026-12-21:isha': true,
    '2026-12-22:fajr': true, '2026-12-23:fajr': true, other: true
  };
  assert.equal(L.pruneDedupeMap(map, '2026-12-22'), 2);
  assert.deepEqual(Object.keys(map).sort(),
    ['2026-12-22:fajr', '2026-12-23:fajr', 'other']);
  assert.equal(L.pruneDedupeMap(null, '2026-12-22'), 0);
  const app = src('app.js');
  assert.ok(app.includes('L.pruneDedupeMap(reminderSent, keepFrom);'));
  assert.ok(app.includes('L.pruneDedupeMap(adhanClaimed, keepFrom);'));
  assert.ok(app.includes('L.pruneDedupeMap(adhanNotified, keepFrom);'));
  assert.ok(app.includes('pruneDedupeMaps();'));
});

test('small) Guam/Saipan/Pago Pago auto method is ISNA by timezone and name', () => {
  for (const tz of ['Pacific/Guam', 'Pacific/Saipan',
    'Pacific/Pago_Pago']) {
    assert.equal(I.methodForTimezone(tz), 2, tz);
    assert.equal(I.countryForTimezone(tz), 'united states', tz);
  }
  for (const c of ['Guam', 'Northern Mariana Islands',
    'American Samoa', 'United States']) {
    assert.equal(I.methodForCountry(c), 2, c);
  }
});
