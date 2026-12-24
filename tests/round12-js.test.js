'use strict';
// Round 12 JS batch (audit 2026-12-23 round 12, frontend):
// probe suspect kept while importing + import landing on
// the intent (medium 1), polar partial local day merged
// with a same-identity full cache (medium 2), synchronous
// flush throw not stranding backupBusy (suspect), the
// expectedImportCount contract on tracking/autostart/
// tray/scale/alert/feature saves, and every frontend
// small from the report. Both windows run in a vm against
// a light fake DOM and a fake Rust store (harnesses
// adapted from the round-11 widget/settings tests), so
// the races are exercised, not grepped.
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
const TODAY = L.dateKey(L.zonedNow(new Date(), 'Africa/Cairo'));
const day = (over = {}) => Object.assign(
  { fajr: false, dhuhr: false, asr: false, maghrib: false, isha: false },
  over);
const clone = (v) => JSON.parse(JSON.stringify(v));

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
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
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
}
function makeDoc() {
  const doc = {
    activeElement: null,
    listeners: {},
    createElement: (tag) => new El(tag, doc),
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
function makeInvoke(store, calls, overrides = {}) {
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
    notify_settings_changed: () => null,
    resize_widget: () => null,
    open_settings: () => null,
    check_update: () => null
  }, overrides);
  return (cmd, args) => {
    calls.push({ cmd, args });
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
      geolocation: null },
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
  if (opts.nowRef) {
    const RealDate = Date;
    sandbox.Date = class extends RealDate {
      constructor(...args) {
        super(...(args.length ? args : [opts.nowRef.ms]));
      }
      static now() { return opts.nowRef.ms; }
    };
  }
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  return {
    sandbox, intervals,
    fireEvent(name, payload) {
      (eventListeners[name] || []).slice().forEach((f) => f({ payload }));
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
    }
  };
}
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
  // A real button, mirroring index.html (round-11 small 7).
  const faceMsg = mk('button', 'widget-message');
  faceMsg.className = 'widget-message'; faceMsg.hidden = true;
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
  const invoke = makeInvoke(store, calls, overrides);
  const env = makeSandbox(doc, invoke, opts);
  vm.runInContext(SETTINGS_CODE, env.sandbox);
  vm.runInContext(src('app.js'), env.sandbox);
  const els = {};
  for (const id of ['widget', 'wide', 'tracking-row', 'context-menu',
    'menu-error', 'menu-stop-adhan', 'btn-location', 'grip',
    'widget-error', 'widget-message', 'count-main', 'col-right']) {
    els[id] = doc.getElementById(id);
  }
  return Object.assign(env, {
    els, doc,
    callsFor: (cmd) => calls.filter((c) => c.cmd === cmd),
    trackingBtn(key) {
      return els['tracking-row']
        .querySelectorAll('[data-tracking-prayer]')
        .find((b) => b.dataset.trackingPrayer === key);
    },
    menuBtn(action) {
      return els['context-menu'].querySelectorAll('button')
        .find((b) => b.dataset.action === action);
    },
    menuLines() {
      const text = els['menu-error'].textContent;
      return text === '' ? [] : text.split('\n');
    }
  });
}
const ar = (key) => I.t('ar', key);

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// ---------- Settings window harness ----------
// ---------- light fake DOM (both windows) ----------
function sMatchesSimple(el, sel) {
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
function sMatchesSelector(el, selector) {
  return selector.split(',').some((part) => {
    const chain = part.trim().split(/\s+/);
    if (!sMatchesSimple(el, chain[chain.length - 1])) return false;
    let node = el.parentNode;
    for (let i = chain.length - 2; i >= 0; i--) {
      while (node && !sMatchesSimple(node, chain[i])) node = node.parentNode;
      if (!node) return false;
      node = node.parentNode;
    }
    return true;
  });
}
class SEl {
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
    while (n) { if (sMatchesSimple(n, sel)) return n; n = n.parentNode; }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => n.children.forEach((c) => {
      if (sMatchesSelector(c, sel)) out.push(c);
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
function makeSDoc() {
  const doc = {
    activeElement: null,
    listeners: {},
    createElement: (tag) => new SEl(tag, doc),
    createTextNode: (text) => {
      const n = new SEl('#text', doc); n._text = String(text); return n;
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
  doc.documentElement = new SEl('html', doc);
  doc.documentElement.lang = 'ar';
  doc.body = new SEl('body', doc);
  doc.documentElement.appendChild(doc.body);
  return doc;
}
function sShellPayload(over = {}) {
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
// Shared fake Rust: per-prayer merge inside the store, exactly
// the round-7 contract. A mark while disabled is refused with
// tracking_disabled and never re-enables anything.
function makeSStore(over = {}) {
  return Object.assign({
    enabled: true, tracking: { [TODAY]: day() }, gen: 0, shellOver: {}
  }, over);
}
function sStoreShell(store, over = {}) {
  return sShellPayload(Object.assign({
    tracking_enabled: store.enabled,
    tracking: clone(store.tracking),
    import_applied_count: store.importCount || 0,
    generation: ++store.gen
  }, store.shellOver, over));
}
function makeSInvoke(store, calls, windowName, overrides = {}) {
  const fullDay = { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
    asr: '14:41', maghrib: '16:59', isha: '18:23' };
  const handlers = Object.assign({
    get_shell_state: () => sStoreShell(store),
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
      return sStoreShell(store);
    },
    set_tracking_enabled: (args) => {
      store.enabled = args.enabled;
      return sStoreShell(store);
    },
    reset_tracking: () => {
      store.tracking = {};
      return sStoreShell(store);
    },
    list_monitors: () => [],
    notify_settings_changed: () => null,
    resize_widget: () => null,
    open_settings: () => null,
    check_update: () => null
  }, overrides);
  return (cmd, args) => {
    calls.push({ window: windowName, cmd, args });
    const h = handlers[cmd] || (() => sStoreShell(store));
    try { return Promise.resolve(h(args)); }
    catch (e) { return Promise.reject(e); }
  };
}
function makeSSandbox(doc, invoke, opts = {}) {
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
  const doc = makeSDoc();
  const nav = new SEl('div', doc); nav.id = 'section-nav';
  doc.body.appendChild(nav);
  const content = new SEl('div', doc); content.className = 'content';
  doc.body.appendChild(content);
  const pages = {};
  for (const name of ['location', 'adhan', 'appearance', 'ramadan',
    'shortcuts', 'about']) {
    const page = new SEl('section', doc);
    page.className = 'page'; page.dataset.page = name;
    page.appendChild(new SEl('h1', doc));
    content.appendChild(page);
    pages[name] = page;
    const btn = new SEl('button', doc);
    btn.dataset.section = name;
    nav.appendChild(btn);
  }
  const els = {};
  for (const id of SETTINGS_IDS) {
    const tag = id.startsWith('sel-') ? 'select'
      : id.startsWith('btn-') ? 'button'
      : id.startsWith('chk-') || id.startsWith('rng-')
        || id.startsWith('input-') ? 'input' : 'div';
    const el = new SEl(tag, doc);
    el.id = id;
    els[id] = el;
    pages.location.appendChild(el);
  }
  for (const key of ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha']) {
    const box = new SEl('input', doc);
    box.dataset.adhanPrayer = key;
    box.checked = true;
    pages.adhan.appendChild(box);
  }
  els['rng-adhan-volume'].value = '80';
  els['rng-font-scale'].value = '100';
  const invoke = makeSInvoke(store, calls, 'settings', overrides);
  const env = makeSSandbox(doc, invoke, opts);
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
      if (name === 'location') return els['panel-message'].textContent;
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

// ---------- medium 2: polar partial local vs full cache ----------
test('medium2) polar partial local day does not defeat same-identity full cache', () => {
  const id = L.locationIdentity(69.6, 18.9, 'Europe/Oslo', 'Tromso', 3, 0, 'angle');
  const full = { fajr: '05:40', sunrise: '07:10', dhuhr: '11:30',
    asr: '13:20', maghrib: '15:40', isha: '17:30' };
  const cache = { '2026-12-23': full,
    '2026-12-24': Object.assign({}, full, { fajr: '05:41' }) };
  // Report scenario literally: local calculation returns
  // only tomorrow's Fajr; the cache for the same identity
  // holds today in full.
  const local = { '2026-12-24': { fajr: '05:42' } };
  const eff = L.selectEffectiveDays(local, cache, id, id);
  assert.deepEqual(eff['2026-12-23'], full,
    'today shows the cached full day, not dashes');
  assert.equal(eff['2026-12-24'].fajr, '05:42',
    'local tomorrow Fajr is kept');
  assert.equal(eff['2026-12-24'].maghrib, '15:40',
    'tomorrow merges the cached full day around it');
  const st = L.computeState(eff, new Date(2026, 11, 23, 12, 0, 0));
  assert.equal(st.nextKey, 'asr');
  assert.equal(st.today.fajr, '05:40');
});

test('medium2) another identity cache never merges into local days', () => {
  const here = L.locationIdentity(69.6, 18.9, 'Europe/Oslo', 'Tromso', 3, 0, 'angle');
  const elsewhere = L.locationIdentity(30.4668, 31.1848,
    'Africa/Cairo', 'بنها، مصر', 5, 0, 'angle');
  const full = { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
    asr: '14:41', maghrib: '16:59', isha: '18:23' };
  const local = { '2026-12-24': { fajr: '05:42' } };
  const eff = L.selectEffectiveDays(local,
    { '2026-12-23': full }, elsewhere, here);
  assert.deepEqual(eff, local);
});

// ---------- small: normalizeSettings explicit null ----------
test('small) explicit null beats stale nested location values', () => {
  const n = S.normalizeSettings({
    latitude: null, longitude: null, timezone: null,
    location_label: null,
    location: { latitude: 30.4668, longitude: 31.1848,
      timezone: 'Africa/Cairo', location_label: 'بنها، مصر' },
    saved_location: { name: 'Old', latitude: 1, longitude: 2,
      timezone: 'UTC' }
  });
  assert.equal(n.latitude, null);
  assert.equal(n.longitude, null);
  assert.equal(n.timezone, null);
  assert.equal(n.location_label, null);
  // Absent still falls through to nested, as before.
  const m = S.normalizeSettings({
    location: { latitude: 30.4668, longitude: 31.1848,
      timezone: 'Africa/Cairo' }
  });
  assert.equal(m.latitude, 30.4668);
  assert.equal(m.timezone, 'Africa/Cairo');
});

// ---------- small: Ramadan coral follows countdown target ----------
test('small) ramadanState names its countdown target prayer/date', () => {
  const days = { '2026-12-23': { fajr: '05:15', sunrise: '06:48',
    dhuhr: '11:54', asr: '14:41', maghrib: '16:59', isha: '18:23' },
    '2026-12-24': { fajr: '05:16', sunrise: '06:49', dhuhr: '11:55',
      asr: '14:42', maghrib: '17:00', isha: '18:24' } };
  const iftar = L.ramadanState(days, new Date(2026, 11, 23, 6, 0, 0));
  assert.equal(iftar.kind, 'iftar');
  assert.equal(iftar.prayer, 'maghrib');
  assert.equal(iftar.dateKey, '2026-12-23');
  const suhoor = L.ramadanState(days, new Date(2026, 11, 23, 20, 0, 0));
  assert.equal(suhoor.kind, 'suhoor');
  assert.equal(suhoor.prayer, 'fajr');
  assert.equal(suhoor.dateKey, '2026-12-24');
});

test('small) widget coral row is the Ramadan target, not next prayer', async () => {
  const store = makeStore();
  store.shellOver = { ramadan_mode: 'on' };
  // 2026-12-23 06:00 Africa/Cairo (UTC+2): next prayer is
  // Dhuhr, Ramadan countdown targets Maghrib (iftar).
  const nowRef = { ms: Date.UTC(2026, 11, 23, 4, 0, 0) };
  const full = { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
    asr: '14:41', maghrib: '16:59', isha: '18:23' };
  const widget = createWidget(store, [], {
    load_state: () => ({
      location_label: 'بنها، مصر', location_kind: 'city',
      latitude: 30.4668, longitude: 31.1848,
      timezone: 'Africa/Cairo', method: 5, scale: 1,
      generation: ++store.gen,
      days: { '2026-12-23': full, '2026-12-24': full }
    })
  }, { nowRef });
  await tick();
  const rows = {};
  for (const col of ['col-right', 'col-left']) {
    for (const row of widget.doc.getElementById(col).children) rows[row.dataset.key] = row;
  }
  assert.ok(rows.maghrib.classList.contains('next'),
    'maghrib (iftar target) carries coral');
  assert.ok(!rows.dhuhr.classList.contains('next'),
    'dhuhr (next prayer) does not');
});

// ---------- medium 1: probe suspect kept while importing ----------
test('medium1) probe importing keeps suspect; applied import is not stomped', async () => {
  const store = makeStore();
  const calls = [];
  let importing = true;
  const widget = createWidget(store, calls, {
    set_tracking_prayer: (args) => {
      if (importing) throw 'import_in_progress';
      store.tracking[args.dateKey][args.prayer] = args.value;
      return storeShell(store);
    },
    save_settings: (args) => {
      // Rust conditional probe / scale contract.
      if (importing) throw 'import_in_progress';
      if (args.expectedImportCount !== store.importCount) {
        throw 'import_applied';
      }
      return storeShell(store);
    }
  });
  await tick();
  widget.trackingBtn('fajr').click(); // mark during import dialog
  await tick();
  assert.equal(widget.callsFor('set_tracking_prayer').length, 1);
  assert.equal(widget.callsFor('set_tracking_prayer')[0].args
    .expectedImportCount, 0);
  // Baseline echo arrives while the dialog is open.
  widget.fireEvent('settings-changed', {});
  await tick();
  // First retry: probe says importing — suspect must stay.
  widget.runTimersMs(1000);
  await tick();
  assert.equal(widget.callsFor('save_settings').length, 1);
  // Import applies with the echo (baseline) value: fajr
  // stays unmarked, counter moves, shell value unchanged
  // from the echo so no guard bump can save the retry.
  importing = false;
  store.tracking[TODAY].fajr = false;
  store.importCount = 1;
  widget.fireEvent('settings-changed', {});
  await tick();
  // Next retry must probe again (suspect kept), learn the
  // import applied, and cancel visibly — never re-send.
  widget.runTimersMs(2000);
  await tick();
  assert.equal(widget.callsFor('save_settings').length, 2,
    'second probe ran');
  assert.equal(widget.callsFor('set_tracking_prayer').length, 1,
    'pending mark never wrote over the imported value');
  assert.ok(widget.menuLines().includes(ar('widgetChangeSuperseded')),
    'cancellation is visible: ' + widget.menuLines().join('|'));
  assert.equal(store.tracking[TODAY].fajr, false);
});

test('medium1) import landing on the intent is satisfied, not superseded', async () => {
  const store = makeStore();
  const calls = [];
  let importing = true;
  const widget = createWidget(store, calls, {
    set_tracking_prayer: () => { throw 'import_in_progress'; },
    save_settings: (args) => {
      if (importing) throw 'import_in_progress';
      if (args.expectedImportCount !== store.importCount) {
        throw 'import_applied';
      }
      return storeShell(store);
    }
  });
  await tick();
  widget.trackingBtn('fajr').click();
  await tick();
  widget.fireEvent('settings-changed', {}); // baseline echo
  await tick();
  widget.runTimersMs(1000); // probe: importing, suspect kept
  await tick();
  // Import applies with fajr MARKED — exactly the intent.
  importing = false;
  store.tracking[TODAY].fajr = true;
  store.importCount = 1;
  widget.runTimersMs(2000); // probe: applied, value == intent
  await tick();
  assert.equal(widget.callsFor('set_tracking_prayer').length, 1);
  assert.ok(!widget.menuLines().includes(ar('widgetChangeSuperseded')),
    'no false superseded: ' + widget.menuLines().join('|'));
  assert.equal(widget.trackingBtn('fajr').className, 'done');
});

// ---------- contract: expectedImportCount always sent ----------
test('contract) widget tracking/autostart/tray/scale send expectedImportCount', async () => {
  const store = makeStore({ importCount: 7 });
  const calls = [];
  const widget = createWidget(store, calls, {
    set_autostart: () => storeShell(store, { autostart: false }),
    set_tray_visible: () => storeShell(store, { tray_visible: false }),
    save_settings: () => storeShell(store)
  });
  await tick();
  widget.trackingBtn('fajr').click();
  await tick();
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('autostart') });
  await tick();
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('tray') });
  await tick();
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  widget.runTimersMs(400); // debounced scale save
  await tick();
  for (const cmd of ['set_tracking_prayer', 'set_autostart',
    'set_tray_visible', 'save_settings']) {
    const found = widget.callsFor(cmd);
    assert.ok(found.length >= 1, cmd + ' called');
    assert.equal(found[found.length - 1].args.expectedImportCount, 7,
      cmd + ' carries the click-time counter');
  }
});

test('contract) unknown counter refreshes shell, never writes stale', async () => {
  const store = makeStore({ importCount: 3 });
  const calls = [];
  let shellReads = 0;
  const widget = createWidget(store, calls, {
    get_shell_state: () => {
      shellReads++;
      // First shell (startup) carries no counter; the
      // refresh before the write does.
      return shellReads === 1
        ? storeShell(store, { import_applied_count: undefined })
        : storeShell(store);
    },
    set_autostart: () => storeShell(store, { autostart: false })
  });
  await tick();
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('autostart') });
  await tick();
  // Round 13: the counter learned after the click must not bless
  // the stale value — refresh only, no write.
  assert.equal(widget.callsFor('set_autostart').length, 0);
  assert.ok(shellReads >= 2, 'shell was refreshed to learn the counter');
  // The next click captures the known counter and writes with it.
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('autostart') });
  await tick();
  const found = widget.callsFor('set_autostart');
  assert.equal(found.length, 1);
  assert.equal(found[0].args.expectedImportCount, 3);
});

test('contract) superseded refusal is visible and does not retry blind', async () => {
  const store = makeStore({ importCount: 0 });
  const calls = [];
  const widget = createWidget(store, calls, {
    set_autostart: () => { throw 'superseded'; }
  });
  await tick();
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('autostart') });
  await tick();
  assert.equal(widget.callsFor('set_autostart').length, 1);
  assert.ok(widget.menuLines().includes(ar('widgetChangeSuperseded')),
    widget.menuLines().join('|'));
});

// ---------- widget smalls ----------
test('small) same-source success does not bulk-clear unread sticky entries', async () => {
  const store = makeStore();
  const calls = [];
  let failImport = true;
  const widget = createWidget(store, calls, {
    save_settings: () => {
      if (failImport) throw 'import_in_progress';
      return storeShell(store);
    }
  });
  await tick();
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  widget.runTimersMs(400);
  await tick();
  assert.ok(widget.menuLines().includes(ar('importInProgress')),
    widget.menuLines().join('|'));
  // A later scale save succeeds: the unread import-refusal
  // notice (a resize that was lost) must survive it.
  failImport = false;
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  widget.runTimersMs(400);
  await tick();
  assert.ok(widget.menuLines().includes(ar('importInProgress')),
    'unread entry survived same-source success: '
      + widget.menuLines().join('|'));
});

test('small) context menu refits on external scale change', async () => {
  const store = makeStore();
  const calls = [];
  let externalScale = 1;
  const widget = createWidget(store, calls, {
    get_shell_state: () => storeShell(store, { scale: externalScale }),
    load_state: () => ({
      location_label: 'بنها، مصر', location_kind: 'city',
      latitude: 30.4668, longitude: 31.1848,
      timezone: 'Africa/Cairo', method: 5, scale: externalScale,
      generation: ++store.gen, days: {}
    })
  });
  await tick();
  const menu = widget.els['context-menu'];
  menu.offsetWidth = 200;
  menu.offsetHeight = 100;
  widget.els.widget.fire('contextmenu',
    { clientX: 800, clientY: 400, preventDefault() {} });
  await tick();
  assert.equal(menu.style.left, '672px'); // clamped to 880 wide
  externalScale = 0.5;
  widget.fireEvent('settings-changed', {});
  await tick();
  assert.equal(menu.style.left, '232px',
    'menu refit inside the externally shrunk widget');
});

test('small) shell autostart/tray errors translated and bidi-isolated', async () => {
  const store = makeStore({
    shellOver: { autostart_error: 'auto-boom', tray_error: 'tray-boom' }
  });
  const widget = createWidget(store, [], {});
  await tick();
  const lines = widget.menuLines();
  assert.ok(lines.includes(
    ar('autostartFailed') + ': \u2068auto-boom\u2069'), lines.join('|'));
  assert.ok(lines.includes(
    ar('trayFailed') + ': \u2068tray-boom\u2069'), lines.join('|'));
});

test('small) face message activation stops queued adhan, keeps message', async () => {
  const store = makeStore();
  const calls = [];
  // Two prayers share a minute: first plays, second queues.
  const full = { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
    asr: '11:54', maghrib: '16:59', isha: '18:23' };
  const nowRef = { ms: Date.UTC(2026, 11, 23, 9, 54, 10) }; // 11:54 Cairo
  class FakeAudio {
    constructor() { this.listeners = {}; }
    addEventListener(t, f) { this.listeners[t] = f; }
    play() { return Promise.resolve(); }
    pause() {}
  }
  const widget = createWidget(store, calls, {
    load_state: () => ({
      location_label: 'بنها، مصر', location_kind: 'city',
      latitude: 30.4668, longitude: 31.1848,
      timezone: 'Africa/Cairo', method: 5, scale: 1,
      generation: ++store.gen,
      days: { '2026-12-23': full, '2026-12-24': full }
    }),
    set_tracking_prayer: () => { throw 'io_error'; },
    claim_adhan: () => 'claimed',
    send_prayer_notification: () => true
  }, { nowRef, Audio: FakeAudio });
  await tick();
  // Unread sticky failure on the face.
  widget.trackingBtn('fajr').click();
  await tick();
  assert.equal(widget.els['widget-message'].textContent,
    ar('trackingSaveFailed'));
  // Prayer minute tick: dhuhr plays, asr queues behind it.
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.els['menu-stop-adhan'].hidden, false,
    'adhan playing/queued');
  // Activating the face message stops the adhan (queue
  // included) instead of dismissing the unread message.
  widget.els['widget-message'].click();
  await tick();
  assert.equal(widget.els['menu-stop-adhan'].hidden, true,
    'adhan and queue stopped');
  assert.equal(widget.els['widget-message'].textContent,
    ar('trackingSaveFailed'), 'message still unread');
});

// ---------- settings smalls ----------
test('small) section messages queue instead of stomping unread', async () => {
  const store = makeSStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    list_monitors: () => { throw 'io_error'; },
    set_ui_settings: () => { throw 'io_error'; }
  });
  await tick();
  assert.equal(settings.sectionMessage('appearance'),
    ar('monitorsFailed'));
  settings.els['sel-theme'].value = 'light';
  settings.els['sel-theme'].fire('change');
  settings.runTimers();
  await tick();
  // The newer save failure queued BEHIND the unread one.
  assert.equal(settings.sectionMessage('appearance'),
    ar('monitorsFailed'));
  // Dismissing the shown entry reveals the next.
  const node = settings.pages.appearance.querySelectorAll('.message')[0];
  node.click();
  assert.equal(settings.sectionMessage('appearance'), ar('saveFailed'));
});

test('small) loadStateFailed tags do not stomp each other', async () => {
  const store = makeSStore();
  const calls = [];
  let shellFails = true;
  let locationFails = true;
  const settings = createSettings(store, calls, {
    get_shell_state: () => {
      if (shellFails) throw 'io_error';
      return sStoreShell(store);
    },
    load_state: () => {
      if (locationFails) throw 'io_error';
      return syncPayload(store);
    }
  });
  await tick();
  assert.equal(settings.els['panel-message'].textContent,
    ar('loadStateFailed'));
  // Shell read recovers; location read still failing: its
  // entry must still show (not erased with the shell tag).
  shellFails = false;
  settings.runInterval(30000);
  await tick();
  assert.equal(settings.els['panel-message'].textContent,
    ar('loadStateFailed'));
  locationFails = false;
  settings.runInterval(30000);
  await tick();
  assert.equal(settings.els['panel-message'].textContent, '');
});

test('small) debounced save remembers every section, not only last', async () => {
  const store = makeSStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    set_ui_settings: () => { throw 'io_error'; }
  });
  await tick();
  settings.els['sel-theme'].value = 'light'; // Appearance
  settings.els['sel-theme'].fire('change');
  const plus = settings.els['offset-rows']
    .querySelectorAll('[data-offset-btn]')
    .find((b) => b.dataset.offsetBtn === 'fajr:1'); // Location
  plus.click();
  settings.runTimers(); // one debounced save for both
  await tick();
  assert.equal(settings.callsFor('set_ui_settings').length, 1);
  assert.equal(settings.sectionMessage('appearance'), ar('saveFailed'));
  assert.equal(settings.sectionMessage('location'), ar('saveFailed'));
});

test('small) save success does not clear unread partial-import notice', async () => {
  const store = makeSStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    import_settings: () => {
      throw 'import_partial_settings_applied_cache_save_failed';
    },
    set_feature_settings: () => sStoreShell(store)
  });
  await tick();
  await armAndConfirmImport(settings);
  assert.equal(settings.sectionMessage('shortcuts'),
    ar('importPartialApplied'));
  settings.els['sel-ramadan-mode'].value = 'on';
  settings.els['sel-ramadan-mode'].fire('change');
  settings.runTimers();
  await tick();
  assert.equal(settings.callsFor('set_feature_settings').length, 1);
  assert.equal(settings.sectionMessage('shortcuts'),
    ar('importPartialApplied'),
    'partial-import notice survived a feature save success');
});

test('small) renderMonitors: no call per shell, order-guarded', async () => {
  const store = makeSStore();
  const calls = [];
  const gates = [];
  const settings = createSettings(store, calls, {
    list_monitors: () => {
      const g = deferred();
      gates.push(g);
      return g.promise;
    }
  });
  await tick();
  assert.equal(gates.length, 1, 'initial read');
  gates[0].resolve([{ name: 'HDMI-1', width: 1920, height: 1080,
    primary: true }]);
  await tick();
  // A save response shell must not re-read monitors.
  settings.els['sel-theme'].value = 'light';
  settings.els['sel-theme'].fire('change');
  settings.runTimers();
  await tick();
  assert.equal(gates.length, 1, 'no list_monitors per shell');
  // Two overlapping forced reads: older reply must not win.
  const navBtn = settings.doc.body.querySelectorAll('button')
    .find((b) => b.dataset.section === 'appearance');
  navBtn.click();
  navBtn.click();
  await tick();
  assert.equal(gates.length, 3);
  gates[2].resolve([{ name: 'DP-1', width: 2560, height: 1440,
    primary: true }]);
  await tick();
  gates[1].resolve([{ name: 'OLD-1', width: 800, height: 600,
    primary: false }]);
  await tick();
  const options = settings.els['sel-monitor'].children
    .map((o) => o.value);
  assert.ok(options.includes('DP-1'), options.join(','));
  assert.ok(!options.includes('OLD-1'), options.join(','));
});

test('small) sync message during import dialog clears when import applies', async () => {
  const store = makeSStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    sync_location: () => syncPayload(store, { source: 'offline' }),
    import_settings: () => sStoreShell(store)
  });
  await tick();
  settings.els['input-city'].value = 'Benha';
  settings.els['input-country'].value = 'Egypt';
  settings.els['btn-search'].click();
  await tick();
  assert.equal(settings.els['panel-message'].textContent,
    ar('appliedOffline'));
  await armAndConfirmImport(settings);
  assert.equal(settings.els['panel-message'].textContent, '',
    'stale sync message gone after applied import');
});

test('small) shortcut_error parser keeps real forms', async () => {
  for (const raw of ['Ctrl + Alt + ;: already registered',
    'Ctrl+Alt+,: OS error 5', 'failed to register hotkey']) {
    const store = makeSStore();
    store.shellOver = { shortcut_error: raw };
    const settings = createSettings(store, [], {});
    await tick();
    assert.equal(settings.els['shortcut-error'].textContent,
      ar('shortcutRegisterFailed'), raw);
  }
});

test('small) settings shell errors translated, bidi-isolated, both shown', async () => {
  const store = makeSStore();
  store.shellOver = { autostart_error: 'auto-boom',
    tray_error: 'tray-boom' };
  const settings = createSettings(store, [], {});
  await tick();
  const text = settings.els['panel-shell-status'].textContent;
  assert.ok(text.includes(
    ar('autostartFailed') + ': \u2068auto-boom\u2069'), text);
  assert.ok(text.includes(
    ar('trayFailed') + ': \u2068tray-boom\u2069'), text);
});

test('small) export during pending sync refuses visibly, then works', async () => {
  const store = makeSStore();
  const calls = [];
  const syncGate = deferred();
  const settings = createSettings(store, calls, {
    sync_location: () => syncGate.promise,
    export_settings: () => true
  });
  await tick();
  settings.els['input-city'].value = 'Benha';
  settings.els['input-country'].value = 'Egypt';
  settings.els['btn-search'].click();
  await tick();
  settings.els['btn-export-settings'].click();
  await tick();
  assert.equal(settings.callsFor('export_settings').length, 0,
    'no silent capture of the old place');
  assert.equal(settings.sectionMessage('shortcuts'),
    ar('exportWaitingLocation'));
  syncGate.resolve(syncPayload(store));
  await tick();
  settings.els['btn-export-settings'].click();
  await tick();
  assert.equal(settings.callsFor('export_settings').length, 1);
});

test('small) geolocation epoch restored when no import happens', async () => {
  const store = makeSStore();
  const calls = [];
  let geoCallback = null;
  const settings = createSettings(store, calls, {
    set_ui_settings: () => { throw 'io_error'; },
    sync_location: () => syncPayload(store)
  }, {
    geolocation: {
      getCurrentPosition: (ok) => { geoCallback = ok; }
    }
  });
  await tick();
  settings.els['btn-current-location'].click();
  await tick();
  // Arm the import (no import yet): epoch must not cancel.
  settings.els['btn-import-settings'].click();
  await tick();
  // A failing debounced save aborts the confirm flush:
  // still no import, epoch restored.
  settings.els['sel-theme'].value = 'light';
  settings.els['sel-theme'].fire('change');
  settings.els['btn-import-settings'].click();
  await tick();
  assert.equal(settings.sectionMessage('shortcuts'),
    ar('backupAbortedSaveFailed'));
  assert.equal(settings.callsFor('import_settings').length, 0);
  // The pending fix now lands and syncs instead of being
  // cancelled by an import that never ran.
  geoCallback({ coords: { latitude: 30.4668, longitude: 31.1848 } });
  await tick();
  assert.equal(settings.callsFor('sync_location').length, 1);
  assert.notEqual(settings.els['panel-message'].textContent,
    ar('geoCancelledByBackup'));
});

test('small) install button stays disabled after update_install_timeout', async () => {
  const store = makeSStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    check_update: () => ({ version: '9.9.9' }),
    install_update: () => { throw 'update_install_timeout'; }
  });
  await tick();
  settings.els['btn-check-updates'].click();
  await tick();
  assert.equal(settings.els['btn-install-update'].hidden, false);
  assert.equal(settings.els['btn-install-update'].disabled, false);
  settings.els['btn-install-update'].click();
  await tick();
  assert.equal(settings.els['btn-install-update'].disabled, true,
    'installer still running: no second install offered');
  settings.els['btn-install-update'].click();
  await tick();
  assert.equal(settings.callsFor('install_update').length, 1);
});

test('small) offset at limit: no save, limit message, button disabled', async () => {
  const store = makeSStore();
  store.shellOver = {
    offsets: { fajr: 30, sunrise: 0, dhuhr: 0, asr: 0,
      maghrib: 0, isha: 0 }
  };
  const calls = [];
  const settings = createSettings(store, calls, {});
  await tick();
  const plus = settings.els['offset-rows']
    .querySelectorAll('[data-offset-btn]')
    .find((b) => b.dataset.offsetBtn === 'fajr:1');
  const minus = settings.els['offset-rows']
    .querySelectorAll('[data-offset-btn]')
    .find((b) => b.dataset.offsetBtn === 'fajr:-1');
  assert.equal(plus.disabled, true);
  assert.equal(minus.disabled, false);
  plus.click();
  settings.runTimers();
  await tick();
  assert.equal(settings.callsFor('set_ui_settings').length, 0,
    'no save for a change that never happened');
  assert.equal(settings.sectionMessage('location'), ar('offsetLimit'));
});

test('contract) settings tracking/autostart/tray/alert/feature send count', async () => {
  const store = makeSStore({ importCount: 5 });
  const calls = [];
  const settings = createSettings(store, calls, {});
  await tick();
  settings.els['chk-tracking'].checked = true;
  settings.els['chk-tracking'].fire('change');
  await tick();
  settings.trackingBox('fajr').checked = true;
  settings.trackingBox('fajr').fire('change');
  await tick();
  settings.els['chk-autostart'].checked = false;
  settings.els['chk-autostart'].fire('change');
  await tick();
  settings.els['chk-tray'].checked = false;
  settings.els['chk-tray'].fire('change');
  await tick();
  settings.els['chk-adhan'].checked = false;
  settings.els['chk-adhan'].fire('change');
  settings.runTimers();
  await tick();
  settings.els['sel-ramadan-mode'].value = 'on';
  settings.els['sel-ramadan-mode'].fire('change');
  settings.runTimers();
  await tick();
  for (const cmd of ['set_tracking_enabled', 'set_tracking_prayer',
    'set_autostart', 'set_tray_visible', 'set_alert_settings',
    'set_feature_settings']) {
    const found = settings.callsFor(cmd);
    assert.ok(found.length >= 1, cmd + ' called');
    assert.equal(found[found.length - 1].args.expectedImportCount, 5,
      cmd + ' carries the start counter');
  }
});

test('contract) section save superseded shows translated message + refresh', async () => {
  const store = makeSStore({ importCount: 2 });
  const calls = [];
  const settings = createSettings(store, calls, {
    set_feature_settings: () => { throw 'superseded'; }
  });
  await tick();
  const shellReadsBefore = settings.callsFor('get_shell_state').length;
  settings.els['sel-ramadan-mode'].value = 'on';
  settings.els['sel-ramadan-mode'].fire('change');
  settings.runTimers();
  await tick();
  assert.equal(settings.sectionMessage('ramadan'),
    ar('changeSupersededByImport'));
  assert.ok(settings.callsFor('get_shell_state').length
    > shellReadsBefore, 'UI refreshed after superseded refusal');
});

test('suspect) synchronous throw from flushed save releases backupBusy', async () => {
  const store = makeSStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    export_settings: () => true
  });
  await tick();
  // A debounced feature save whose flush throws
  // synchronously (DOM read explodes) inside export.
  Object.defineProperty(settings.els['input-shortcut-toggle'],
    'value', { get() { throw new Error('dom boom'); } });
  settings.els['sel-ramadan-mode'].value = 'on';
  settings.els['sel-ramadan-mode'].fire('change');
  settings.els['btn-export-settings'].click();
  await tick();
  assert.equal(settings.callsFor('export_settings').length, 0,
    'export aborted');
  assert.equal(settings.sectionMessage('shortcuts'),
    ar('backupAbortedSaveFailed'));
  assert.equal(settings.els['btn-export-settings'].disabled, false,
    'backupBusy released, controls usable again');
  assert.equal(settings.els['btn-import-settings'].disabled, false);
});
