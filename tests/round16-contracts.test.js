'use strict';
// Round 16 batch (audit 2026-12-23 round 16, JS items
// 3-5 + CI invoke/event contract gate): a probe invoke
// that never settles must not defer resize saves forever
// (bounded serialization, late landed probe answered by
// a re-save of the current size), the Settings update
// check gets the widget's 30 s JS timeout, the
// location-known gate opens only on a valid coordinate
// pair or an applied load_state (never a label alone or
// half a pair), and a contract gate pins every loaded
// src file's invoke/listen set per window against the
// capabilities and the Rust handler/emit set. Widget and
// Settings run in a vm against a light fake DOM
// (harnesses adapted from the round-14 widget and
// round-13 settings tests), so the races are exercised,
// not grepped; contract mutations run on simulated texts
// inside this file, never on real files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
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
  get firstChild() { return this.children[0] || null; }
  get nextSibling() {
    if (!this.parentNode) return null;
    const i = this.parentNode.children.indexOf(this);
    return this.parentNode.children[i + 1] || null;
  }
  insertBefore(c, ref) {
    c.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
    return c;
  }
  scrollIntoView() {}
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
  removeEventListener(t, f) {
    this.listeners[t] = (this.listeners[t] || []).filter((x) => x !== f);
  }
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



// ---------- settings harness (round 13) ----------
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


// ---------- round 16 suspect: probe never settles ----------
function hangingProbeWidget() {
  const store = makeStore({ autostart: true, importing: true });
  const calls = [];
  const probe = deferred();
  const savedScales = [];
  let saveCalls = 0;
  const widget = createWidget(store, calls, {
    get_shell_state: () => storeShell(store,
      { autostart: store.autostart }),
    set_autostart: (args) => {
      if (store.importing) throw 'import_in_progress';
      store.autostart = args.enabled;
      return storeShell(store, { autostart: store.autostart });
    },
    save_settings: (args) => {
      saveCalls++;
      savedScales.push(args.scale);
      if (saveCalls === 1) return probe.promise; // probe hangs
      return storeShell(store, { autostart: store.autostart });
    }
  });
  return { store, widget, probe, savedScales };
}
async function startHangingProbe(ctx) {
  await tick();
  ctx.widget.els['context-menu'].fire('click',
    { target: ctx.widget.menuBtn('autostart') });
  await tick();
  ctx.widget.fireEvent('settings-changed', {}); // suspect echo
  await tick();
  ctx.widget.runTimersMs(1000); // retry probes at scale 1, hangs
  await tick();
  assert.deepEqual(ctx.savedScales, [1], 'probe captured scale 1');
  ctx.widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
}
test('round16 suspect) never-settling probe: resize save is bounded, late landed probe re-saves current size', async () => {
  const ctx = hangingProbeWidget();
  await startHangingProbe(ctx);
  // Inside the bound the round-15 serialization still
  // holds: the resize save waits behind the probe.
  for (let i = 0; i < 10; i++) ctx.widget.runTimersMs(400);
  await tick();
  assert.deepEqual(ctx.savedScales, [1],
    'still serialized inside the bound');
  // Past the bound (~15 s of 400 ms deferrals) the save
  // writes the current size instead of rescheduling
  // forever behind a probe that never settles.
  for (let i = 0; i < 40; i++) ctx.widget.runTimersMs(400);
  await tick();
  assert.deepEqual(ctx.savedScales, [1, 1.05],
    'bounded: current size saved without probe settlement');
  // The probe finally settles and its stale scale-1 write
  // lands in Rust after the resize save: the current size
  // is re-saved after it, so the newer size is still the
  // last write (round-15 end state preserved).
  ctx.store.importing = false;
  ctx.probe.resolve(storeShell(ctx.store, { autostart: true }));
  await tick();
  assert.deepEqual(ctx.savedScales, [1, 1.05, 1.05],
    'late landed probe answered by re-saving current size');
});
test('round16 suspect) probe settling inside the bound keeps round-15 order with no extra save', async () => {
  const ctx = hangingProbeWidget();
  await startHangingProbe(ctx);
  ctx.widget.runTimersMs(400); // resize save defers
  await tick();
  assert.deepEqual(ctx.savedScales, [1]);
  ctx.store.importing = false;
  ctx.probe.resolve(storeShell(ctx.store, { autostart: true }));
  await tick();
  ctx.widget.runTimersMs(400); // deferred save lands after probe
  await tick();
  assert.deepEqual(ctx.savedScales, [1, 1.05],
    'probe first, newer size last, exactly once');
});
test('round16 suspect) probe record expiry releases the serialization bound', async () => {
  const ctx = hangingProbeWidget();
  await startHangingProbe(ctx);
  ctx.widget.runTimersMs(400);
  await tick();
  assert.deepEqual(ctx.savedScales, [1]);
  ctx.widget.runTimersMs(15000); // probe record expires
  ctx.widget.runTimersMs(400); // deferred save now writes
  await tick();
  assert.deepEqual(ctx.savedScales, [1, 1.05],
    'expiry releases the resize save');
  ctx.store.importing = false;
  ctx.probe.resolve(storeShell(ctx.store, { autostart: true }));
  await tick();
  assert.deepEqual(ctx.savedScales, [1, 1.05, 1.05],
    'late landed write still answered by a re-save');
});

test('round17 suspect) probe settling before an issued resize save settlement re-saves current size once', async () => {
  const store = makeStore({ autostart: true, importing: true });
  const calls = [];
  const probe = deferred();
  const resizeSave = deferred();
  const savedScales = [];
  let saveCalls = 0;
  const widget = createWidget(store, calls, {
    get_shell_state: () => storeShell(store,
      { autostart: store.autostart }),
    set_autostart: (args) => {
      if (store.importing) throw 'import_in_progress';
      store.autostart = args.enabled;
      return storeShell(store, { autostart: store.autostart });
    },
    save_settings: (args) => {
      saveCalls++;
      savedScales.push(args.scale);
      if (saveCalls === 1) return probe.promise; // probe hangs
      // The resize save EXECUTED in Rust before the
      // probe's write, but its settlement is withheld:
      // it reaches JS only after the probe handler ran
      // (round-17 suspect order). Without the flag the
      // probe's stale scale-1 write stays last in Rust.
      if (saveCalls === 2) return resizeSave.promise;
      return storeShell(store, { autostart: store.autostart });
    }
  });
  const ctx = { store, widget, probe, savedScales };
  await startHangingProbe(ctx);
  // Past the deferral bound the resize save is issued
  // while the probe still hangs; its settlement is
  // the withheld one above.
  for (let i = 0; i < 50; i++) ctx.widget.runTimersMs(400);
  await tick();
  assert.deepEqual(ctx.savedScales, [1, 1.05],
    'bounded: resize save issued past the hanging probe');
  // The probe lands (stale scale-1 write last in Rust)
  // and its handler runs BEFORE the resize save's
  // settlement: no immediate re-save while that save
  // is still unsettled, the flag is recorded instead.
  ctx.store.importing = false;
  ctx.probe.resolve(storeShell(ctx.store, { autostart: true }));
  await tick();
  assert.deepEqual(ctx.savedScales, [1, 1.05],
    'probe handler records the flag, does not re-save yet');
  // The issued save's settlement finally arrives: its
  // success re-saves the current size exactly once, so
  // the newer size is Rust's last write again.
  resizeSave.resolve(
    storeShell(ctx.store, { autostart: ctx.store.autostart }));
  await tick();
  assert.deepEqual(ctx.savedScales, [1, 1.05, 1.05],
    'issued save success re-saves current size once');
});

// ---------- round 16 suspect: Settings update-check timeout ----------
test('round16 suspect) hung Settings update check times out, frees both buttons, ignores late reply', async () => {
  const store = makeStore();
  const calls = [];
  const checks = [];
  const settings = createSettings(store, calls, {
    check_update: () => {
      const d = deferred();
      checks.push(d);
      return d.promise;
    }
  });
  await tick();
  settings.els['btn-install-update'].hidden = true;
  settings.els['btn-check-updates'].click();
  await tick();
  assert.equal(settings.callsFor('check_update').length, 1);
  assert.equal(settings.els['btn-check-updates'].disabled, true,
    'check button busy while the check hangs');
  assert.equal(settings.els['btn-install-update'].disabled, true,
    'install button busy while the check hangs');
  settings.runTimersMs(30000); // JS timeout, like the widget
  await tick();
  assert.equal(settings.els['btn-check-updates'].disabled, false,
    'timeout frees the check button');
  assert.equal(settings.els['btn-install-update'].disabled, false,
    'timeout frees the install button');
  assert.equal(settings.els['update-status'].textContent,
    ar('updateFailed'), 'timeout reported honestly');
  // A newer check runs and speaks.
  settings.els['btn-check-updates'].click();
  await tick();
  assert.equal(settings.callsFor('check_update').length, 2,
    'updateBusy released: a new check can start');
  checks[1].resolve({ version: '9.9.9' });
  await tick();
  assert.equal(settings.els['btn-install-update'].hidden, false);
  assert.ok(settings.els['update-status'].textContent.includes('9.9.9'));
  // The hung check finally answers up-to-date: ignored
  // whole, it must not hide the install button or clear
  // the newer verdict.
  checks[0].resolve(null);
  await tick();
  assert.equal(settings.els['btn-install-update'].hidden, false,
    'late reply does not hide install');
  assert.ok(settings.els['update-status'].textContent.includes('9.9.9'),
    'late reply does not clear the newer verdict');
});

// ---------- round 16 suspect: location-known gate ----------
function locationGateWidget16(loadImpl) {
  const store = makeStore({ shellOver: { reminder_enabled: true } });
  const calls = [];
  // 11:39:30 Cairo: inside the Dhuhr (11:54) reminder
  // minute of the Benha fallback days.
  const nowRef = { ms: Date.UTC(2026, 11, 23, 9, 39, 30) };
  let loadCalls = 0;
  const widget = createWidget(store, calls, {
    load_state: () => loadImpl(store, ++loadCalls),
    send_reminder: () => true,
    send_prayer_notification: () => true,
    claim_adhan: () => 'claimed',
    check_update: () => null
  }, { nowRef });
  return { store, widget, nowRef };
}
const benhaDay16 = { fajr: '05:16', sunrise: '06:49', dhuhr: '11:54',
  asr: '14:41', maghrib: '17:00', isha: '18:23' };
test('round16 suspect) label alone or half a pair never opens the location gate; a valid pair does', async () => {
  const { store, widget } = locationGateWidget16(
    () => new Promise(() => {})); // load_state hangs
  await tick();
  widget.runTimersMs(10000); // load timeout: stateLoaded flips
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.callsFor('send_reminder').length, 0,
    'timeout alone: no reminder');
  const shellCases = [
    ['label alone', { location_label: 'مكان ما' }],
    ['latitude alone', { latitude: 30.4668 }],
    ['longitude alone', { longitude: 31.1848 }],
    ['out-of-range pair', { latitude: 91, longitude: 31.1848 }],
    ['bare timezone', { timezone: 'Africa/Cairo' }]
  ];
  for (const [name, over] of shellCases) {
    store.shellOver = Object.assign(
      { reminder_enabled: true }, over);
    widget.fireEvent('settings-changed', {});
    await tick();
    widget.runInterval(1000);
    await tick();
    assert.equal(widget.callsFor('send_reminder').length, 0,
      'shell ' + name + ' does not open the gate');
    assert.equal(widget.callsFor('claim_adhan').length, 0,
      'shell ' + name + ' burns no dedupe');
  }
  // Same on the times-updated path: label + half a pair.
  widget.fireEvent('times-updated', {
    location_label: 'مكان ما', latitude: 30.4668, longitude: null,
    timezone: 'Africa/Cairo', method: 5, scale: 1,
    generation: ++store.gen,
    days: { '2026-12-23': benhaDay16 }
  });
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.callsFor('send_reminder').length, 0,
    'times-updated label + half pair does not open the gate');
  // A valid coordinate pair on the shell still opens it:
  // the legitimate round-15 opening is unbroken.
  store.shellOver = { reminder_enabled: true, latitude: 30.4668,
    longitude: 31.1848, location_label: 'بنها، مصر',
    timezone: 'Africa/Cairo' };
  widget.fireEvent('settings-changed', {});
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.callsFor('send_reminder').length, 1,
    'valid coordinate pair opens the gate');
});
test('round16 suspect) applied load_state with label and null coordinates still opens the gate', async () => {
  // Rust's city-cache payload: label always, coordinates
  // a pair or null. The applied-load_state path is the
  // legitimate opening and must not break.
  const { widget } = locationGateWidget16((store) => ({
    location_label: 'بنها، مصر', latitude: null, longitude: null,
    timezone: 'Africa/Cairo', method: 5, scale: 1,
    generation: ++store.gen,
    days: { '2026-12-23': benhaDay16 }
  }));
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.callsFor('send_reminder').length, 1,
    'successful applied load_state opens the gate as before');
});

// ---------- round 16 CI: invoke/event contract gate ----------
// The Rust contract test reads only app.js/settings-app.js;
// this gate reads EVERY src file each window loads (from
// the HTML script tags, shared files included), pins the
// invoke command set + literal call-site counts per
// window against the capabilities and the Rust handler,
// bans invoke aliases / unreviewed variable commands
// (the reviewed variable forms are pinned exactly), and
// pins Rust emit names+counts = JS listen names+counts.
function scanJs(text) {
  // code: comments and regex literals blanked, strings
  // intact. blank: strings blanked too, and template
  // literal static text blanked while ${...}
  // interpolation stays visible as code (round 17: an
  // invoke/listen inside interpolation is code, not a
  // string). Same length, so offsets cross-reference.
  const code = text.split('');
  const blank = text.split('');
  const blankRange = (arr, a, b) => {
    for (let k = a; k < b && k < arr.length; k++) {
      if (arr[k] !== '\n') arr[k] = ' ';
    }
  };
  // Round 32 بسيط 1: the previous-character regex
  // heuristic blanked executed code -- a line comment
  // ends at every LineTerminator (U+2028/U+2029/CR,
  // not only LF), an object-literal close is an
  // operand so {} / (tauri.event = {}) / 2 divides,
  // and a postfix ++/-- is an operand so
  // x++ / (tauri.event = {}) / 2 divides too. The
  // scanner therefore tracks what each brace/paren
  // opened (block vs object vs function/class body,
  // control paren vs call/params) and whether ++/--
  // is postfix; a regex after a block close or a
  // control condition stays prose, exactly as the
  // engine reads it. Template interpolation code
  // stays visible as before.
  const REGEX_AFTER = new Set(['', '(', ',', '=', ':', '[', '!',
    '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>',
    '^', '~', '=>']);
  const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case',
    'in', 'of', 'new', 'delete', 'void', 'instanceof', 'yield',
    'await', 'else', 'do']);
  const LINE_TERMINATORS = new Set(['\n', '\r', '\u2028',
    '\u2029']);
  let i = 0;
  let prev = '';
  const tokens = [];
  const note = (token) => {
    tokens.push(token);
    if (tokens.length > 6) tokens.shift();
    prev = token;
  };
  const isWordToken = (token) =>
    /^[A-Za-z_$][\w$]*$/.test(token || '');
  const operandPrev = () => prev === 'x' ||
    /^\d$/.test(prev) ||
    (isWordToken(prev) && !REGEX_AFTER_WORD.has(prev) &&
      !['else', 'do', 'try', 'finally', 'catch', 'class',
        'extends', 'static', 'var', 'let', 'const',
        'function', 'async', 'export', 'default', 'import']
        .includes(prev));
  const braceStack = [];
  const parenStack = [];
  const pendingClasses = [];
  let lastClosedParen = null;
  let lastColonKind = null;
  const braceKind = () => {
    const top = braceStack[braceStack.length - 1];
    const pending = pendingClasses[pendingClasses.length - 1];
    if (pending &&
        pending.parenDepth === parenStack.length &&
        pending.braceDepth === braceStack.length &&
        (operandPrev() || prev === 'class' ||
         prev === ')' || prev === '}')) {
      pendingClasses.pop();
      return { regexAfter: pending.decl, class: true };
    }
    if (prev === '' || prev === ';' || prev === '{' ||
        prev === '}') {
      return { regexAfter: true };
    }
    if (prev === ')') {
      const info = lastClosedParen;
      const wordBefore = info ? info.wordBefore : '';
      if (wordBefore === 'switch') {
        return { regexAfter: true, switch: true };
      }
      if (['if', 'for', 'while', 'with', 'catch']
          .includes(wordBefore)) {
        return { regexAfter: true };
      }
      if (top && (top.object || top.class)) {
        return { regexAfter: true }; // method body
      }
      // A function declaration body close starts a new
      // statement (a following /.../ is a regex); a
      // function expression value divides.
      const before = info ? info.before : [];
      const fnIndex = before.lastIndexOf('function');
      let decl = false;
      if (fnIndex !== -1) {
        let beforeFn = before[fnIndex - 1] || '';
        if (beforeFn === 'async') {
          beforeFn = before[fnIndex - 2] || '';
        }
        decl = ['', ';', '{', '}', 'export', 'default']
          .includes(beforeFn);
      }
      return { regexAfter: decl };
    }
    if (['else', 'do', 'try', 'finally', 'catch']
        .includes(prev) ||
        (prev === 'static' && top && top.class)) {
      return { regexAfter: true };
    }
    if (prev === ':') {
      return lastColonKind === 'label' ||
          lastColonKind === 'case'
        ? { regexAfter: true }
        : { regexAfter: false, object: true };
    }
    if (prev === '=>') return { regexAfter: false };
    return { regexAfter: false, object: true };
  };
  // Stack of template literals and their ${...}
  // interpolations (brace depth tracked so object
  // literals and nested templates inside interpolation
  // do not end it early; strings/regex/comments inside
  // are blanked by their own branches below).
  const stack = [];
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1] || '';
    const frame = stack[stack.length - 1];
    if (frame && frame.type === 'template') {
      if (c === '\\') { blankRange(blank, i, i + 2); i += 2; }
      else if (c === '`') {
        blankRange(blank, i, i + 1); i++; stack.pop();
        note('x');
      } else if (c === '$' && next === '{') {
        // Interpolation delimiters stay visible in blank,
        // so a bare invoke inside ${invoke} classifies
        // like any other bare invoke.
        i += 2; stack.push({ type: 'interp', depth: 0 });
        note('(');
      } else { blankRange(blank, i, i + 1); i++; }
    } else if (c === '/' && next === '/') {
      let j = i;
      while (j < text.length &&
          !LINE_TERMINATORS.has(text[j])) j++;
      blankRange(code, i, j); blankRange(blank, i, j); i = j;
    } else if (c === '/' && next === '*') {
      let j = text.indexOf('*/', i + 2);
      j = j === -1 ? text.length : j + 2;
      blankRange(code, i, j); blankRange(blank, i, j); i = j;
    } else if (c === '`') {
      blankRange(blank, i, i + 1);
      stack.push({ type: 'template' });
      i++;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') { j += 2; continue; }
        if (text[j] === c) { j++; break; }
        if (LINE_TERMINATORS.has(text[j])) break;
        j++;
      }
      blankRange(blank, i, j);
      i = j; note('x');
    } else if (c === '/' &&
        (REGEX_AFTER.has(prev) || REGEX_AFTER_WORD.has(prev))) {
      let j = i + 1;
      let inClass = false;
      while (j < text.length &&
          !LINE_TERMINATORS.has(text[j])) {
        if (text[j] === '\\') { j += 2; continue; }
        if (text[j] === '[') inClass = true;
        else if (text[j] === ']') inClass = false;
        else if (text[j] === '/' && !inClass) { j++; break; }
        j++;
      }
      while (j < text.length && /[a-z]/i.test(text[j])) j++;
      blankRange(code, i, j); blankRange(blank, i, j);
      i = j; note('x');
    } else if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < text.length && /[\w$]/.test(text[j])) j++;
      const word = text.slice(i, j);
      if (word === 'class' && prev !== '.') {
        // A class keyword (not a property/method name
        // spelled class): remember whether it declares
        // or evaluates, for its body brace below.
        let k = j;
        while (k < text.length && /\s/.test(text[k])) k++;
        if (text[k] === '{' || /[A-Za-z_$]/.test(text[k] || '')) {
          pendingClasses.push({
            decl: ['', ';', '{', '}', 'export', 'default']
              .includes(prev),
            parenDepth: parenStack.length,
            braceDepth: braceStack.length
          });
        }
      }
      note(word); i = j;
    } else if (/\s/.test(c)) {
      i++;
    } else {
      if (frame && frame.type === 'interp' && c === '}' &&
          frame.depth === 0) {
        stack.pop();
        i++;
        continue;
      }
      if (frame && frame.type === 'interp') {
        if (c === '{') frame.depth++;
        else if (c === '}') frame.depth--;
      }
      if ((c === '+' || c === '-') && next === c) {
        // Postfix ++/-- is an operand (a following /
        // divides); prefix ++/-- expects an operand.
        note(operandPrev() ? 'x' : '++');
        i += 2;
      } else if (c === '=' && next === '>') {
        note('=>');
        i += 2;
      } else if (c === '?' && next === '.') {
        note('?.');
        i += 2;
      } else if (c === '.' && text.slice(i, i + 3) === '...') {
        note('...');
        i += 3;
      } else if (c === '(') {
        parenStack.push({
          wordBefore: isWordToken(prev) ? prev : '',
          before: tokens.slice()
        });
        note('(');
        i++;
      } else if (c === ')') {
        lastClosedParen = parenStack.pop() || null;
        let j = i + 1;
        while (j < text.length && /\s/.test(text[j])) j++;
        if (text[j] === '{') note(')');
        else if (lastClosedParen &&
            ['if', 'for', 'while', 'with', 'catch']
              .includes(lastClosedParen.wordBefore)) {
          // A control condition close starts a statement:
          // if (x) /.../ is a regex, not a division.
          note('}');
        } else note('x');
        i++;
      } else if (c === '{') {
        braceStack.push(braceKind());
        note('{');
        i++;
      } else if (c === '}') {
        const kind = braceStack.pop();
        note(kind && kind.regexAfter ? '}' : 'x');
        i++;
      } else if (c === ':') {
        const top = braceStack[braceStack.length - 1];
        if (top && top.object) lastColonKind = 'object';
        else if ((top && top.switch) || prev === 'default' ||
            tokens[tokens.length - 2] === 'case') {
          lastColonKind = 'case';
        } else if (isWordToken(prev) &&
            ['', ';', '{', '}', 'else', 'do']
              .includes(tokens[tokens.length - 2] || '')) {
          lastColonKind = 'label';
        } else lastColonKind = 'object';
        note(':');
        i++;
      } else if (c === ']') {
        note('x');
        i++;
      } else {
        note(c);
        i++;
      }
    }
  }
  return { code: code.join(''), blank: blank.join('') };
}
function scanRust(text) {
  const code = text.split('');
  const blank = text.split('');
  const blankRange = (arr, a, b) => {
    for (let k = a; k < b && k < arr.length; k++) {
      if (arr[k] !== '\n') arr[k] = ' ';
    }
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1] || '';
    if (c === '/' && next === '/') {
      let j = i;
      while (j < text.length && text[j] !== '\n') j++;
      blankRange(code, i, j); blankRange(blank, i, j); i = j;
    } else if (c === '/' && next === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < text.length && depth > 0) {
        if (text[j] === '/' && text[j + 1] === '*') { depth++; j += 2; }
        else if (text[j] === '*' && text[j + 1] === '/') { depth--; j += 2; }
        else j++;
      }
      blankRange(code, i, j); blankRange(blank, i, j); i = j;
    } else if (c === 'r' && (next === '"' || next === '#') &&
        !/[\w]/.test(text[i - 1] || '')) {
      const m = /^r(#+)"/.exec(text.slice(i, i + 12)) ||
        (next === '"' ? { 1: '' } : null);
      if (m) {
        const close = '"' + m[1];
        let j = text.indexOf(close, i + 2 + m[1].length);
        j = j === -1 ? text.length : j + close.length;
        blankRange(blank, i, j); i = j;
      } else i++;
    } else if (c === '"') {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === '\\') { j += 2; continue; }
        if (text[j] === '"') { j++; break; }
        j++;
      }
      blankRange(blank, i, j); i = j;
    } else if (c === "'") {
      const m = /^'(\\.|[^'\\])'/.exec(text.slice(i, i + 8));
      if (m) { blankRange(blank, i, i + m[0].length); i += m[0].length; }
      else i++;
    } else i++;
  }
  return { code: code.join(''), blank: blank.join('') };
}
function wordIndices(blank, word) {
  const out = [];
  const re = new RegExp('\\b' + word + '\\b', 'g');
  let m;
  while ((m = re.exec(blank)) !== null) out.push(m.index);
  return out;
}
function patternMatches(code, blank, re) {
  // Matches whose first character is real code, not inside
  // a string/comment (blanked there).
  const out = [];
  let m;
  const g = new RegExp(re.source, 'g');
  while ((m = g.exec(code)) !== null) {
    if (blank[m.index] === code[m.index] && code[m.index] !== ' ') {
      out.push(m);
    }
    if (m[0].length === 0) g.lastIndex++;
  }
  return out;
}
function prevToken(blank, idx) {
  let j = idx - 1;
  while (j >= 0 && /\s/.test(blank[j])) j--;
  if (j < 0) return { token: '', index: -1 };
  if (j >= 1 && (blank.slice(j - 1, j + 1) === '&&' ||
      blank.slice(j - 1, j + 1) === '||')) {
    return { token: blank.slice(j - 1, j + 1), index: j - 1 };
  }
  return { token: blank[j], index: j };
}
function nextToken(blank, idx, len) {
  let j = idx + len;
  while (j < blank.length && /\s/.test(blank[j])) j++;
  if (j >= blank.length) return { token: '', index: j };
  if (blank.slice(j, j + 2) === '&&' || blank.slice(j, j + 2) === '||') {
    return { token: blank.slice(j, j + 2), index: j };
  }
  return { token: blank[j], index: j };
}
function setDiffProblems(label, actual, expected, problems) {
  for (const v of expected) {
    if (!actual.has(v)) problems.push(label + ' missing ' + v);
  }
  for (const v of actual) {
    if (!expected.has(v)) problems.push(label + ' unexpected ' + v);
  }
}
function countDiffProblems(label, actual, expected, problems) {
  const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);
  for (const k of keys) {
    if ((actual[k] || 0) !== (expected[k] || 0)) {
      problems.push(label + ' count ' + k + ': ' +
        (actual[k] || 0) + ' !== ' + (expected[k] || 0));
    }
  }
}
const BARE_INVOKE_PAIRS = new Set(['!;', '!)', '!||', '!}', '!,',
  '()', '(&&', '&&&&', '=?']);
// Round 17: compound bracket access must not spell a
// bridge name past the word scan ('lis' + 'ten',
// window['__TA' + 'URI__']['co' + 're']['inv' + 'oke'],
// template keys, identity/unicode escapes in fragments),
// and computed access on the bridge/window objects
// themselves is unreviewed whatever the key.
// Round 24 بسيط 5: 'once' joins the bridge names --
// tauri.event.once(...) is uncounted listening under
// the granted core:event:allow-listen, so the word is
// pinned to zero in analyzeWindow and its string /
// compound / template key spellings ('once',
// 'on' + 'ce', `once`) are banned like listen's.
// Round 25 بسيط 4: 'emitTo' joins for the same reason
// -- tauri.event.emitTo(...) and
// getCurrentWindow().emitTo(...) are uncounted
// emitting (no allow-emit-to grant exists), the emit
// word pin does not see the longer word, and its
// compound / template key spellings ('emit' + 'To',
// `emitTo`) must not slip the bridge-key scan either.
const BRIDGE_KEY_NAMES = new Set(['invoke', 'listen', 'emit',
  'emitTo', 'once', 'core', 'event', '__TAURI__', 'tauri',
  'window']);
function decodeJsEscape(code, p) {
  // code[p] is the backslash; returns { value, next }.
  const c = code[p + 1] || '';
  if (c === 'u') {
    const brace = /^\{([0-9a-fA-F]+)\}/.exec(code.slice(p + 2));
    if (brace) {
      return { value: String.fromCodePoint(parseInt(brace[1], 16)),
        next: p + 2 + brace[0].length };
    }
    const hex = /^[0-9a-fA-F]{4}/.exec(code.slice(p + 2));
    if (hex) {
      return { value: String.fromCharCode(parseInt(hex[0], 16)),
        next: p + 6 };
    }
    return { value: 'u', next: p + 2 };
  }
  if (c === 'x') {
    const hex = /^[0-9a-fA-F]{2}/.exec(code.slice(p + 2));
    if (hex) {
      return { value: String.fromCharCode(parseInt(hex[0], 16)),
        next: p + 4 };
    }
    return { value: 'x', next: p + 2 };
  }
  const simple = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f',
    v: '\v', 0: '\0' };
  if (c === '\n') return { value: '', next: p + 2 };
  return { value: simple[c] !== undefined ? simple[c] : c,
    next: p + 2 };
}
function matchingIndex(blank, openIdx, open, close) {
  let depth = 0;
  for (let j = openIdx; j < blank.length; j++) {
    if (blank[j] === open) depth++;
    else if (blank[j] === close) {
      depth--;
      if (depth === 0) return j;
    }
  }
  return -1;
}
function literalKeyValue(codeExpr, blankExpr) {
  // The string value of a literal / literal-concat /
  // literal-template key expression, else null. blank
  // (strings blanked, interpolation visible) carries the
  // structure; code carries the literal text.
  const start = codeExpr.search(/\S/);
  if (start === -1) return null;
  let end = codeExpr.length;
  while (end > start && /\s/.test(codeExpr[end - 1])) end--;
  const code = codeExpr.slice(start, end);
  const blank = blankExpr.slice(start, end);
  if (code[0] === '(' &&
      matchingIndex(blank, 0, '(', ')') === code.length - 1) {
    return literalKeyValue(code.slice(1, -1), blank.slice(1, -1));
  }
  // Split on top-level '+' only.
  const parts = [];
  let depth = 0;
  let partStart = 0;
  for (let j = 0; j < blank.length; j++) {
    const ch = blank[j];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === '+' && depth === 0) {
      parts.push([code.slice(partStart, j),
        blank.slice(partStart, j)]);
      partStart = j + 1;
    }
  }
  parts.push([code.slice(partStart), blank.slice(partStart)]);
  if (parts.length > 1) {
    let value = '';
    for (const [pc, pb] of parts) {
      const part = literalKeyValue(pc, pb);
      if (part === null) return null;
      value += part;
    }
    return value;
  }
  if (code[0] === "'" || code[0] === '"') {
    let value = '';
    let p = 1;
    while (p < code.length) {
      if (code[p] === '\\') {
        const d = decodeJsEscape(code, p);
        value += d.value; p = d.next;
      } else if (code[p] === code[0]) {
        return p === code.length - 1 ? value : null;
      } else if (code[p] === '\n') return null;
      else { value += code[p]; p++; }
    }
    return null;
  }
  if (code[0] === '`') {
    let value = '';
    let p = 1;
    while (p < code.length) {
      if (code[p] === '\\') {
        const d = decodeJsEscape(code, p);
        value += d.value; p = d.next;
      } else if (code[p] === '`') {
        return p === code.length - 1 ? value : null;
      } else if (code[p] === '$' && code[p + 1] === '{') {
        const close = matchingIndex(blank, p + 1, '{', '}');
        if (close === -1) return null;
        const inner = literalKeyValue(code.slice(p + 2, close),
          blank.slice(p + 2, close));
        if (inner === null) return null;
        value += inner; p = close + 1;
      } else { value += code[p]; p++; }
    }
    return null;
  }
  return null;
}
// Round 23 بسيط 1: receiver/target wrapping reached
// neither gate -- (Reflect).get(tauri.event,
// 'lis' + 'ten'), (Reflect.get)(...), [Reflect][0].get,
// (0,Reflect).get and the Object counterparts, a wrapped
// bridge target with a non-bridge key
// (Reflect.get([tauri.event][0], 'once')),
// (tauri.event)['once'] and Reflect.apply with a wrapped
// function all passed with []. The wrapping pattern is
// generalized once, not patched form by form:
// parseValueCandidates reduces a literal expression to
// the value(s) it can hold -- grouping ((x)), sequence
// (0,x), array/object literal extraction ([x][0],
// [x].at(0)/pop()/shift(), {a:x}.a), logical/ternary
// branches, plain assignment and await -- interleaved
// with member accesses at any depth, so every
// combination of ((x))/[x][0]/(0,x) around a Reflect/
// Object receiver, a bridge target, a key or an applied
// function resolves to the same chain the unwrapped
// spelling produces. It is used for the bracket-access
// receiver, the Reflect/Object callee (found by call
// site, so a wrapped callee is seen), the judged
// target/key and the Reflect.apply function. Aliased
// values (var g = Reflect.get, a parameter, a factory
// closure, Proxy) stay the documented dataflow
// boundary; a literal in place is not dataflow.
function trimArg(arg) {
  const start = arg.code.search(/\S/);
  if (start === -1) return { code: '', blank: '' };
  let end = arg.code.length;
  while (end > start && /\s/.test(arg.code[end - 1])) end--;
  return { code: arg.code.slice(start, end),
    blank: arg.blank.slice(start, end) };
}
function sliceArg(arg, a, b) {
  return { code: arg.code.slice(a, b),
    blank: arg.blank.slice(a, b) };
}
function unknownCandidate(arg) {
  return { kind: 'unknown', text: arg };
}
function topLevelCommaParts(arg) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let j = 0; j < arg.blank.length; j++) {
    const ch = arg.blank[j];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(sliceArg(arg, start, j));
      start = j + 1;
    }
  }
  if (!parts.length) return null;
  parts.push(sliceArg(arg, start, arg.blank.length));
  return parts;
}
function topLevelLogicalParts(arg) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let j = 0; j < arg.blank.length; j++) {
    const ch = arg.blank[j];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (depth === 0 && j + 1 < arg.blank.length &&
        arg.blank[j + 2] !== '=' &&
        ((ch === '|' && arg.blank[j + 1] === '|') ||
         (ch === '&' && arg.blank[j + 1] === '&') ||
         (ch === '?' && arg.blank[j + 1] === '?'))) {
      parts.push(sliceArg(arg, start, j));
      start = j + 2;
      j++;
    }
  }
  if (!parts.length) return null;
  parts.push(sliceArg(arg, start, arg.blank.length));
  return parts;
}
function findTopLevelTernary(arg) {
  let depth = 0;
  let question = -1;
  let nested = 0;
  for (let j = 0; j < arg.blank.length; j++) {
    const ch = arg.blank[j];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (depth !== 0) continue;
    else if (ch === '?' && arg.blank[j + 1] !== '.' &&
        arg.blank[j + 1] !== '?') {
      if (question === -1) question = j;
      else nested++;
    } else if (ch === ':' && question !== -1) {
      if (nested === 0) {
        return { index: question, parts: [
          sliceArg(arg, question + 1, j),
          sliceArg(arg, j + 1, arg.blank.length)] };
      }
      nested--;
    }
  }
  return null;
}
function findTopLevelAssign(arg) {
  let depth = 0;
  for (let j = 0; j < arg.blank.length; j++) {
    const ch = arg.blank[j];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === '=' && depth === 0) {
      const prev = arg.blank[j - 1] || '';
      const next = arg.blank[j + 1] || '';
      if (next === '=' || next === '>') continue;
      if ('=!<>'.includes(prev)) continue;
      // Compound assignment (+=, &&=, **=, ...) computes a
      // new value; it is not the right-hand side itself.
      if ('+-*/%&|^'.includes(prev) ||
          (prev === '&' && arg.blank[j - 2] === '&') ||
          (prev === '|' && arg.blank[j - 2] === '|') ||
          (prev === '?' && arg.blank[j - 2] === '?')) {
        return { index: j, compound: true };
      }
      return { index: j, compound: false,
        rhs: sliceArg(arg, j + 1, arg.blank.length) };
    }
  }
  return null;
}
function splitArrayElements(inner) {
  const trimmed = trimArg(inner);
  if (!trimmed.code) return { elems: [], spreadUnknown: false };
  const parts = topLevelCommaParts(inner) || [inner];
  if (parts.length > 1 &&
      !trimArg(parts[parts.length - 1]).code) parts.pop();
  const elems = [];
  let spreadUnknown = false;
  for (const part of parts) {
    const t = trimArg(part);
    if (t.blank.startsWith('...')) {
      // Round 27 بسيط 4: spreading a literal iterable
      // in place ([...new Set([tauri])],
      // [...[tauri].values()],
      // [...new Map([[0, tauri]]).values()]) holds
      // the same elements as spreading the array
      // literal itself, so it expands the same way.
      const spread = parseValueCandidates(sliceArg(t, 3,
        t.blank.length));
      const lists = spread.map((c) => iterableElems(c));
      const iterableLists = lists.filter((l) => l !== null);
      if (iterableLists.length) {
        // Round 28: a computed method may or may not
        // return an iterable; the iterable readings
        // still hold their literal elements, with the
        // rest unknown, instead of losing them.
        for (const list of iterableLists) {
          elems.push(...list.elems);
          spreadUnknown = spreadUnknown || list.unknown;
        }
        if (lists.length > 1) spreadUnknown = true;
      } else {
        spreadUnknown = true;
        elems.push({ code: '', blank: '' });
      }
    } else elems.push(part);
  }
  return { elems, spreadUnknown };
}
function makeArrayCandidate(arg) {
  const split = splitArrayElements(sliceArg(arg, 1,
    arg.blank.length - 1));
  return { kind: 'array', elems: split.elems,
    spreadUnknown: split.spreadUnknown, text: arg };
}
// Round 28 بسيط 4: a literal method/getter/setter
// defined in place (({ m28() { return tauri; } }).m28(),
// ({ get a28() { return tauri; } }).a28, the class
// spellings) holds its literal return exactly like a
// literal function, so the member is stored as that
// function (a getter as a marker the member read
// invokes) instead of the empty property round 27
// left behind. The same header parser reads object
// parts, class members and the method-parameter
// shadowing scan, so every modifier spelling
// (static/async/generator/private/computed/quoted,
// setter, constructor) is read one way.
function joinArgs(parts) {
  let code = '';
  let blank = '';
  for (const part of parts) {
    if (typeof part === 'string') { code += part; blank += part; }
    else { code += part.code; blank += part.blank; }
  }
  return { code, blank };
}
function symbolKeyName(arg) {
  // [Symbol.iterator] and its wrapped spellings
  // ([(Symbol.iterator)], [Symbol['iterator']],
  // [[Symbol.iterator]][0]) name the well-known
  // symbol, stored under a NUL-prefixed key no string
  // property can collide with.
  if (!/\bSymbol\b/.test(arg.blank)) return null;
  const candidates = parseValueCandidates(arg);
  if (candidates.length !== 1 ||
      candidates[0].kind !== 'chain') return null;
  const text = chainText(candidates[0].chain);
  const known = {
    'Symbol.iterator': '\u0000Symbol.iterator',
    'Symbol.asyncIterator': '\u0000Symbol.asyncIterator',
    'Symbol.toPrimitive': '\u0000Symbol.toPrimitive'
  };
  return known[text] || null;
}
function parseMethodAt(arg, pos, isClass) {
  const blank = arg.blank;
  const code = arg.code;
  // Whitespace is read from code, not blank: a quoted
  // method name is blanked to spaces in blank and
  // must not be skipped over.
  const skipWs = () => {
    while (pos < code.length && /\s/.test(code[pos])) pos++;
  };
  const wordAt = (word) => {
    const m = new RegExp('^' + word + '(?![\\w$])')
      .exec(blank.slice(pos));
    return m ? m[0].length : 0;
  };
  const peekAfter = (len) => {
    let j = pos + len;
    while (j < code.length && /\s/.test(code[j])) j++;
    return { ch: code[j] || '', index: j,
      newline: /\n/.test(code.slice(pos + len, j)) };
  };
  skipWs();
  const start = pos;
  let isStatic = false;
  let isAsync = false;
  let generator = false;
  let kind = 'method';
  for (let n = 0; n < 5; n++) {
    skipWs();
    if (isClass && !isStatic && wordAt('static')) {
      const after = peekAfter(6);
      if (after.ch && !'(=;:'.includes(after.ch)) {
        isStatic = true; pos += 6; continue;
      }
    }
    if (!isAsync && !generator && kind === 'method' &&
        wordAt('async')) {
      const after = peekAfter(5);
      if (after.ch && !'(=:;,}'.includes(after.ch) &&
          !after.newline) {
        isAsync = true; pos += 5; continue;
      }
    }
    if (blank[pos] === '*' && !generator &&
        kind === 'method') {
      generator = true; pos++; continue;
    }
    if (kind === 'method' && !isAsync && !generator &&
        (wordAt('get') || wordAt('set'))) {
      const word = wordAt('get') ? 'get' : 'set';
      const after = peekAfter(3);
      if (after.ch && !'(=:;,}'.includes(after.ch)) {
        kind = word === 'get' ? 'getter' : 'setter';
        pos += 3; continue;
      }
    }
    break;
  }
  skipWs();
  let names = null;
  if (blank[pos] === '#') {
    const m = /^#[A-Za-z_$][\w$]*/.exec(blank.slice(pos));
    if (!m) return null;
    names = [m[0]];
    pos += m[0].length;
  } else if (blank[pos] === '[') {
    const close = matchingIndex(blank, pos, '[', ']');
    if (close === -1) return null;
    const key = sliceArg(arg, pos + 1, close);
    const symbol = symbolKeyName(key);
    names = symbol ? [symbol] : literalValuesExpr(key);
    pos = close + 1;
  } else if (code[pos] === "'" || code[pos] === '"') {
    let j = pos + 1;
    while (j < code.length) {
      if (code[j] === '\\') { j += 2; continue; }
      if (code[j] === code[pos]) { j++; break; }
      if (code[j] === '\n') break;
      j++;
    }
    names = literalValuesExpr(sliceArg(arg, pos, j));
    pos = j;
  } else {
    const m = /^(?:[A-Za-z_$][\w$]*|\d+(?:\.\d+)?)/
      .exec(blank.slice(pos));
    if (!m) return null;
    names = [m[0]];
    pos += m[0].length;
  }
  skipWs();
  if (blank[pos] === '(') {
    const close = matchingIndex(blank, pos, '(', ')');
    if (close === -1) return null;
    const params = sliceArg(arg, pos + 1, close);
    pos = close + 1;
    skipWs();
    if (blank[pos] !== '{') return null;
    const bodyClose = matchingIndex(blank, pos, '{', '}');
    if (bodyClose === -1) return null;
    const body = sliceArg(arg, pos + 1, bodyClose);
    pos = bodyClose + 1;
    const fnArg = joinArgs([
      (isAsync ? 'async ' : '') + 'function' +
        (generator ? '*' : '') + '(',
      params, ') {', body, '}']);
    return { names, kind, isStatic, params, body, fnArg,
      end: pos, start };
  }
  if (isClass && (blank[pos] === '=' || blank[pos] === ';' ||
      pos >= blank.length || blank[pos] === '}')) {
    let value = { code: '', blank: '' };
    if (blank[pos] === '=') {
      const valueStart = pos + 1;
      let depth = 0;
      let end = valueStart;
      for (; end < blank.length; end++) {
        const ch = blank[end];
        if (ch === '(' || ch === '[' || ch === '{') depth++;
        else if (ch === ')' || ch === ']' || ch === '}') {
          if (depth === 0) break;
          depth--;
        } else if (depth === 0 && ch === ';') break;
        else if (depth === 0 && ch === '\n') {
          const before = blank.slice(valueStart, end).trim();
          let j = end + 1;
          while (j < code.length && /\s/.test(code[j])) j++;
          const next = code.slice(j, j + 24);
          if (before &&
              !/[+\-*\/%&|^?:.,(<>=!]$/.test(before) &&
              /^(?:static\b|async\b|get\b|set\b|\*|#|[A-Za-z_$][\w$]*\s*(?:\(|=|;)|\[|'|")/
                .test(next) &&
              !/^(?:instanceof|in)\b/.test(next)) break;
        }
      }
      value = sliceArg(arg, valueStart, end);
      pos = end;
    }
    if (blank[pos] === ';') pos++;
    return { names, kind: 'field', isStatic, params: null,
      body: null, value, fnArg: null, end: pos, start };
  }
  return null;
}
// Round 30 بسيط 4: a literal method/getter/field
// reading super.<member> (class C30 extends
// (class { m30() { return tauri; } }) {
// n30() { return super.m30(); } }) extracts the
// literal superclass member exactly like calling
// that member on the instance: the super reference
// is replaced in place by the literal superclass
// property (a getter invoked, a method/function
// value parenthesized), recursively through the
// superclass's own super context. A nested class
// body keeps its own super and is skipped whole.
// Round 32 بسيط 4: an object-literal method's super
// is its literal __proto__ (or a setPrototypeOf
// prototype) the same way --
// ({ __proto__: { m() { return tauri; } },
//    n() { return super.m(); } }).n() extracts the
// bridge; the context carries that prototype
// expression and super.<member> reads through it.
function substituteSuper(arg, context) {
  if (!arg || !context) return arg;
  if (arg.getterFn) {
    return { code: '', blank: '',
      getterFn: substituteSuper(arg.getterFn, context) };
  }
  if (!/\bsuper\b/.test(arg.blank)) return arg;
  const blank = arg.blank;
  let code = '';
  let outBlank = '';
  let copied = 0;
  let i = 0;
  const flush = (end) => {
    code += arg.code.slice(copied, end);
    outBlank += blank.slice(copied, end);
    copied = end;
  };
  while (i < blank.length) {
    const rest = blank.slice(i);
    if (/^class(?![\w$])/.test(rest)) {
      let j = i;
      while (j > 0 && /\s/.test(blank[j - 1])) j--;
      if (j === 0 || blank[j - 1] !== '.') {
        // Skip the nested class body whole: its
        // methods' super is the nested superclass.
        let depth = 0;
        let bodyOpen = -1;
        for (let k = i + 'class'.length; k < blank.length;
            k++) {
          const ch = blank[k];
          if (ch === '(' || ch === '[') depth++;
          else if (ch === ')' || ch === ']') depth--;
          else if (ch === '{' && depth === 0) {
            bodyOpen = k;
            break;
          } else if (ch === ';' && depth === 0) break;
        }
        if (bodyOpen !== -1) {
          const close = matchingIndex(blank, bodyOpen,
            '{', '}');
          if (close !== -1) { i = close + 1; continue; }
        }
      }
    }
    if (!/^super(?![\w$])/.test(rest)) { i++; continue; }
    let j = i;
    while (j > 0 && /\s/.test(blank[j - 1])) j--;
    if (j > 0 && blank[j - 1] === '.') { i += 5; continue; }
    let pos = i + 'super'.length;
    while (pos < blank.length && /\s/.test(blank[pos])) pos++;
    let names = null;
    let end = -1;
    if (blank[pos] === '.' ||
        blank.slice(pos, pos + 2) === '?.') {
      pos += blank[pos] === '.' ? 1 : 2;
      while (pos < blank.length && /\s/.test(blank[pos])) {
        pos++;
      }
      const name = /^[A-Za-z_$][\w$]*/.exec(blank.slice(pos));
      if (name) {
        names = [name[0]];
        end = pos + name[0].length;
      }
    } else if (blank[pos] === '[' ||
        blank.slice(pos, pos + 3) === '?.[') {
      const open = blank[pos] === '[' ? pos : pos + 2;
      const close = matchingIndex(blank, open, '[', ']');
      if (close !== -1) {
        names = keyNamesArg(sliceArg(arg, open + 1, close));
        end = close + 1;
      }
    }
    if (!names || end === -1) { i += 5; continue; }
    const known = names.filter((name) => name !== null &&
      (Object.hasOwn(context.props, name) ||
       (context.protoArg &&
        /^[A-Za-z_$][\w$]*$/.test(name))));
    if (!known.length) { i = end; continue; }
    flush(i);
    const parts = known.map((name) => {
      if (!Object.hasOwn(context.props, name)) {
        // Object-literal super: read the member
        // through the literal prototype expression.
        return {
          code: '((' + context.protoArg.code + ').' +
            name + ')',
          blank: '((' + context.protoArg.blank + ').' +
            name + ')'
        };
      }
      const value = context.props[name];
      if (value && value.getterFn) {
        const getter = context.parent
          ? substituteSuper(value.getterFn, context.parent)
          : value.getterFn;
        return { code: '((' + getter.code + ')())',
          blank: '((' + getter.blank + ')())' };
      }
      const inserted = context.parent
        ? substituteSuper(value, context.parent) : value;
      return { code: '(' + inserted.code + ')',
        blank: '(' + inserted.blank + ')' };
    });
    code += parts.map((p) => p.code).join('||');
    outBlank += parts.map((p) => p.blank).join('||');
    copied = end;
    i = end;
  }
  flush(blank.length);
  return { code, blank: outBlank };
}
// Round 30 بسيط 4: literal member assignments in a
// class static block (static { C30.m30 = () =>
// tauri; }, this.m30 / C30.prototype.m30 spellings)
// and this.<member> assignments in a constructor
// (constructor() { this.m30 = () => tauri; }) define
// the same literal members as the method/field
// spellings. Each assignment is read in place with
// its brace depth: a top-level assignment replaces
// the member (last wins, as written), a nested one
// (conditional/block) is a possible definition and
// is combined by the caller. Round 31 بسيط 3: the
// same literal body also defines the member through
// Object.assign / Object.defineProperty(s) /
// Reflect.set / Reflect.defineProperty /
// setPrototypeOf on the receiver itself (or its
// prototype), a logical assignment (C31.m31 ??=
// () => tauri), and a destructuring assignment
// ([C31.m31] = [() => tauri]) -- each read below as
// the member assignment it spells, inside if/try
// blocks exactly like the direct form. A class
// bound through a variable outside any literal body
// (class C31 {} Object.assign(C31, { m31: () =>
// tauri })) stays the documented dataflow boundary:
// only the prototype spellings of a declared class
// are registered outside a body, as before.
function scanMemberAssignments(body, receivers) {
  const assignments = [];
  if (!body) return assignments;
  const blank = body.blank;
  const exprEnd = (start) => {
    let depth = 0;
    for (let j = start; j < blank.length; j++) {
      const ch = blank[j];
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') {
        if (depth === 0) return j;
        depth--;
      } else if (depth === 0 &&
          (ch === ';' || ch === ',')) return j;
      else if (depth === 0 && ch === '\n') {
        let a = j;
        while (a > start && /\s/.test(blank[a - 1])) a--;
        let b = j + 1;
        while (b < blank.length && /\s/.test(blank[b])) b++;
        if (/[\w$)\]}]/.test(blank[a - 1] || '') &&
            /[A-Za-z_$]/.test(blank[b] || '')) return j;
      }
    }
    return blank.length;
  };
  for (const receiver of receivers) {
    for (const idx of wordIndices(blank, receiver)) {
      let j = idx;
      while (j > 0 && /\s/.test(blank[j - 1])) j--;
      if (j > 0 && blank[j - 1] === '.') continue;
      let depth = 0;
      for (let k = 0; k < idx; k++) {
        if (blank[k] === '{') depth++;
        else if (blank[k] === '}') depth--;
      }
      let pos = idx + receiver.length;
      let prototype = false;
      let names = null;
      for (let step = 0; step < 2; step++) {
        let p = pos;
        while (p < blank.length && /\s/.test(blank[p])) p++;
        if (blank[p] === '[') {
          const close = matchingIndex(blank, p, '[', ']');
          if (close === -1) { names = null; pos = p; break; }
          names = keyNamesArg(sliceArg(body, p + 1, close));
          pos = close + 1;
          break;
        }
        if (blank[p] !== '.') { pos = p; break; }
        p++;
        while (p < blank.length && /\s/.test(blank[p])) p++;
        if (blank[p] === '#') {
          const priv = /^#[A-Za-z_$][\w$]*/
            .exec(blank.slice(p));
          if (!priv) { names = null; pos = p; break; }
          names = [priv[0]];
          pos = p + priv[0].length;
          break;
        }
        if (blank[p] === '[') {
          const close = matchingIndex(blank, p, '[', ']');
          if (close === -1) { names = null; pos = p; break; }
          names = keyNamesArg(sliceArg(body, p + 1, close));
          pos = close + 1;
          break;
        }
        const name = /^[A-Za-z_$][\w$]*/
          .exec(blank.slice(p));
        if (!name) { names = null; pos = p; break; }
        if (step === 0 && name[0] === 'prototype') {
          prototype = true;
          pos = p + name[0].length;
          names = null;
          continue;
        }
        names = [name[0]];
        pos = p + name[0].length;
        break;
      }
      let p = pos;
      while (p < blank.length && /\s/.test(blank[p])) p++;
      // Round 31 بسيط 3: a logical assignment defines
      // the member like the plain form (??=/||= assign
      // over an absent member; &&= only over an
      // existing one, judged in assignLiteralMember).
      const logical = ['??=', '||=', '&&=']
        .find((op) => blank.startsWith(op, p)) || null;
      if (logical) {
        if (!names) continue;
        assignments.push({ prototype, names, depth,
          index: idx, receiver,
          logical: logical.slice(0, 2),
          value: sliceArg(body, p + 3, exprEnd(p + 3)) });
        continue;
      }
      if (blank[p] !== '=' || blank[p + 1] === '=' ||
          blank[p + 1] === '>') continue;
      if (!prototype && !names) continue;
      assignments.push({ prototype, names, depth, index: idx,
        receiver,
        value: sliceArg(body, p + 1, exprEnd(p + 1)) });
    }
  }
  assignments.push(
    ...destructuredMemberAssignments(body, receivers),
    ...callMemberAssignments(body, receivers));
  return assignments.sort((a, b) => a.index - b.index);
}
// Round 31 بسيط 3: a destructuring assignment whose
// pattern holds a receiver member target
// ([C31.m31] = [() => tauri], ({ m31: this.m31 } =
// { m31: () => tauri }), nested/rest/default forms)
// defines that member from the matching literal
// element/property of the right-hand side, exactly
// like the direct assignment. A pattern drawn from
// a non-literal right-hand side reads the matching
// member/index expression, which stays unknown.
function destructuredMemberAssignments(body, receivers,
    prototypeOnly) {
  const assignments = [];
  if (!body || !receivers.length) return assignments;
  const blank = body.blank;
  const pairs = matchingPairs(blank);
  const depthPrefix = new Int32Array(blank.length + 1);
  for (let k = 0; k < blank.length; k++) {
    depthPrefix[k + 1] = depthPrefix[k] +
      (blank[k] === '{' ? 1 : blank[k] === '}' ? -1 : 0);
  }
  const depthAt = (idx) => depthPrefix[idx];
  const receiverAlt = receivers.map((r) =>
    r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const targetRe = new RegExp('\\b(?:' + receiverAlt +
    ')' + (prototypeOnly
      ? '\\s*(?:\\.\\s*prototype|\\[[^\\]]*\\])' +
        '\\s*(?:\\.|\\[)'
      : '(?:\\s*\\.\\s*prototype)?\\s*(?:\\.|\\[)'));
  const exprEnd = (start) => {
    let depth = 0;
    for (let j = start; j < blank.length; j++) {
      const ch = blank[j];
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') {
        if (depth === 0) return j;
        depth--;
      } else if (depth === 0 &&
          (ch === ';' || ch === ',')) return j;
    }
    return blank.length;
  };
  // A leaf pattern target: <receiver>[.prototype]
  // .<name> / [<key>], with an optional default.
  const leafTarget = (pattern) => {
    const assign = findTopLevelAssign(pattern);
    const head = assign && !assign.compound
      ? sliceArg(pattern, 0, assign.index) : pattern;
    const fallback = assign && !assign.compound
      ? assign.rhs : null;
    const t = trimArg(head);
    const ident = /^[A-Za-z_$][\w$]*/.exec(t.blank);
    if (!ident || !receivers.includes(ident[0])) {
      return null;
    }
    let pos = ident[0].length;
    let prototype = false;
    let names = null;
    for (let step = 0; step < 2; step++) {
      let p = pos;
      while (p < t.blank.length && /\s/.test(t.blank[p])) {
        p++;
      }
      if (t.blank.slice(p, p + 2) === '?.') p += 2;
      else if (t.blank[p] === '.') p++;
      else if (t.blank[p] !== '[') return null;
      while (p < t.blank.length && /\s/.test(t.blank[p])) {
        p++;
      }
      if (t.blank[p] === '[') {
        const close = matchingIndex(t.blank, p, '[', ']');
        if (close === -1) return null;
        names = keyNamesArg(sliceArg(t, p + 1, close));
        pos = close + 1;
        break;
      }
      const name = /^[A-Za-z_$][\w$]*/
        .exec(t.blank.slice(p));
      if (!name) return null;
      if (step === 0 && name[0] === 'prototype') {
        prototype = true;
        pos = p + name[0].length;
        continue;
      }
      names = [name[0]];
      pos = p + name[0].length;
      break;
    }
    if (!names) return null;
    while (pos < t.blank.length && /\s/.test(t.blank[pos])) {
      pos++;
    }
    if (pos !== t.blank.length) return null;
    return { prototype, names, fallback,
      receiver: ident[0] };
  };
  const collect = (pattern, value, depth, index) => {
    let t = trimArg(pattern);
    if (t.blank.startsWith('...')) {
      const rest = trimArg(sliceArg(t, 3, t.blank.length));
      const leaf = leafTarget(rest);
      if (leaf) {
        assignments.push({ prototype: leaf.prototype,
          names: leaf.names, depth, index, value,
          receiver: leaf.receiver });
      }
      return;
    }
    // A default on a nested pattern: ([C31.m31] =
    // [() => tauri]) as an element, judged by both
    // the drawn value and the default.
    const assign = findTopLevelAssign(t);
    if (assign && !assign.compound &&
        (t.blank[0] === '[' || t.blank[0] === '{')) {
      const head = trimArg(sliceArg(t, 0, assign.index));
      const closeCh = head.blank[0] === '[' ? ']' : '}';
      if (matchingIndex(head.blank, 0, head.blank[0],
          closeCh) === head.blank.length - 1) {
        collect(head, value, depth, index);
        collect(head, assign.rhs, depth, index);
        return;
      }
    }
    if (t.blank[0] === '[' &&
        matchingIndex(t.blank, 0, '[', ']') ===
          t.blank.length - 1) {
      const inner = sliceArg(t, 1, t.blank.length - 1);
      const parts = trimArg(inner).code
        ? (topLevelCommaParts(inner) || [inner]) : [];
      const drawn = parseValueCandidates(value)
        .find((c) => c.kind === 'array');
      parts.forEach((part, i) => {
        if (!trimArg(part).code) return;
        const elem = trimArg(part).blank.startsWith('...')
          ? drawn
            ? joinArgs(['[',
                ...drawn.elems.slice(i).flatMap(
                  (e, k) => k ? [',', e] : [e]),
                ']'])
            : joinArgs(['[...(', value, ')]'])
          : drawn && i < drawn.elems.length
            ? drawn.elems[i]
            : joinArgs(['(', value, ')[' + i + ']']);
        collect(part, elem, depth, index);
      });
      return;
    }
    if (t.blank[0] === '{' &&
        matchingIndex(t.blank, 0, '{', '}') ===
          t.blank.length - 1) {
      const inner = sliceArg(t, 1, t.blank.length - 1);
      const parts = trimArg(inner).code
        ? (topLevelCommaParts(inner) || [inner]) : [];
      const drawn = parseValueCandidates(value)
        .find((c) => c.kind === 'object');
      for (const part of parts) {
        const p = trimArg(part);
        if (!p.code) continue;
        if (p.blank.startsWith('...')) {
          collect(p, value, depth, index);
          continue;
        }
        let depth2 = 0;
        let colon = -1;
        for (let j = 0; j < p.blank.length; j++) {
          const ch = p.blank[j];
          if (ch === '(' || ch === '[' || ch === '{') {
            depth2++;
          } else if (ch === ')' || ch === ']' ||
              ch === '}') depth2--;
          else if (ch === ':' && depth2 === 0) {
            colon = j;
            break;
          }
        }
        if (colon === -1) continue; // shorthand binding
        const key = trimArg(sliceArg(p, 0, colon));
        const sub = sliceArg(p, colon + 1, p.blank.length);
        const keyNames = key.blank[0] === '['
          ? keyNamesArg(sliceArg(key, 1,
              key.blank.length - 1))
          : /^[A-Za-z_$][\w$]*$/.test(key.blank)
            ? [key.blank] : literalValuesExpr(key);
        for (const name of keyNames) {
          if (name === null) continue;
          const elem = drawn &&
              Object.hasOwn(drawn.props, name)
            ? drawn.props[name]
            : /^[A-Za-z_$][\w$]*$/.test(name)
              ? joinArgs(['(', value, ').' + name])
              : joinArgs(['(', value, ')',
                  { code: '[' + JSON.stringify(name) + ']',
                    blank: '[' +
                      ' '.repeat(JSON.stringify(name)
                        .length) + ']' }]);
          collect(sub, elem, depth, index);
        }
      }
      return;
    }
    const leaf = leafTarget(t);
    if (leaf) {
      assignments.push({ prototype: leaf.prototype,
        names: leaf.names, depth, index,
        receiver: leaf.receiver,
        value: leaf.fallback
          ? joinArgs(['(', value, ')||(',
              leaf.fallback, ')'])
          : value });
    }
  };
  for (let i = 0; i < blank.length; i++) {
    if (blank[i] !== '[' && blank[i] !== '{') continue;
    const close = pairs.get(i);
    if (close === undefined) continue;
    // A member access (x[C31.m31] = ...) or a block is
    // not a pattern: the bracket must start an
    // expression, and a plain = must follow it.
    let j = i;
    while (j > 0 && /\s/.test(blank[j - 1])) j--;
    if (j > 0 && /[\w$)\].]/.test(blank[j - 1])) continue;
    let p = close + 1;
    while (p < blank.length && /\s/.test(blank[p])) p++;
    const forOf = /^of(?![\w$])/.test(blank.slice(p));
    if (!forOf && (blank[p] !== '=' ||
        blank[p + 1] === '=' || blank[p + 1] === '>')) {
      continue;
    }
    const pattern = sliceArg(body, i, close + 1);
    if (prototypeOnly &&
        !pattern.code.includes('prototype')) continue;
    if (!targetRe.test(pattern.blank)) continue;
    const rhsStart = p + (forOf ? 2 : 1);
    const rhs = sliceArg(body, rhsStart, exprEnd(rhsStart));
    if (forOf) {
      // for ([C31.m31] of [[() => tauri]]) defines the
      // member from each literal element drawn.
      let drawn = false;
      for (const candidate of parseValueCandidates(rhs)) {
        const list = iterableElems(candidate);
        if (!list) continue;
        drawn = true;
        for (const elem of list.elems) {
          collect(pattern, elem, depthAt(i) + 1, i);
        }
      }
      if (!drawn) {
        collect(pattern, joinArgs(['(', rhs, ')[0]']),
          depthAt(i) + 1, i);
      }
    } else collect(pattern, rhs, depthAt(i), i);
  }
  return assignments;
}
// Round 31 بسيط 3: Object.assign /
// Object.defineProperty(s) / Reflect.set /
// Reflect.defineProperty / setPrototypeOf on the
// receiver itself (or its prototype) inside the
// literal body define the same members as the
// direct assignment. The callee is unwrapped like
// every Reflect/Object call site in this gate
// ((Object.assign)(...), [Object][0].assign(...),
// Object['assign'](...), .call/.apply/.bind chains,
// Reflect.apply(Object.assign, ...)), and the
// target may be wrapped ((C31), [C31][0],
// C31['prototype']). A computed method name is read
// as every write method it could spell, like the
// computed readings elsewhere in the gate.
function callMemberAssignments(body, receivers,
    prototypeOnly) {
  const assignments = [];
  if (!body || !receivers.length ||
      !/\b(?:Object|Reflect)\b/.test(body.blank)) {
    return assignments;
  }
  const blank = body.blank;
  const pairs = matchingPairs(blank);
  const depthPrefix = new Int32Array(blank.length + 1);
  for (let k = 0; k < blank.length; k++) {
    depthPrefix[k + 1] = depthPrefix[k] +
      (blank[k] === '{' ? 1 : blank[k] === '}' ? -1 : 0);
  }
  const depthAt = (idx) => depthPrefix[idx];
  // The receiver a target expression spells:
  // { prototype } when it is <receiver> or
  // <receiver>.prototype, else null.
  const targetOf = (arg) => {
    if (!arg) return null;
    let t = trimArg(arg);
    // The spelled target first: C31 / C31.prototype /
    // this.prototype, wrapped however ((C31),
    // (0, C31), [C31.prototype][0], { a: C31 }.a).
    // A semantic parse of C31.prototype is the
    // prototype object itself, not the chain, so the
    // spelling is what names the receiver here.
    while (t.blank[0] === '(' &&
        matchingIndex(t.blank, 0, '(', ')') ===
          t.blank.length - 1) {
      t = trimArg(sliceArg(t, 1, t.blank.length - 1));
    }
    const comma = topLevelCommaParts(t);
    if (comma) return targetOf(comma[comma.length - 1]);
    const logical = topLevelLogicalParts(t);
    if (logical) {
      const readings = logical.map((part) =>
        targetOf(part));
      return readings.find((r) => r) || null;
    }
    if (t.blank[0] === '[') {
      const close = matchingIndex(t.blank, 0, '[', ']');
      if (close !== -1 && close < t.blank.length - 1) {
        const rest = t.blank.slice(close + 1).trim();
        if (/^\[\s*0\s*\]$/.test(rest) ||
            /^\.at\(\s*0\s*\)$/.test(rest)) {
          const inner = sliceArg(t, 1, close);
          const parts = topLevelCommaParts(inner) ||
            [inner];
          return targetOf(parts[0]);
        }
      }
    }
    if (t.blank[0] === '{') {
      const close = matchingIndex(t.blank, 0, '{', '}');
      if (close !== -1 && close < t.blank.length - 1) {
        const member = parseMember(t.code, t.blank,
          close + 1);
        const object = parseValueCandidates(
          sliceArg(t, 0, close + 1))
          .find((c) => c.kind === 'object');
        if (member && object) {
          for (const name of member.names) {
            if (name !== null &&
                Object.hasOwn(object.props, name)) {
              return targetOf(object.props[name]);
            }
          }
        }
      }
    }
    for (const receiver of receivers) {
      const escaped = receiver.replace(
        /[.*+?^${}()|[\]\\]/g, '\\$&');
      const spelled = new RegExp('^' + escaped +
        '(?:\\s*(?:\\.|\\?\\.)\\s*prototype' +
        '|\\s*(?:\\?\\.)?\\s*\\[\\s*([\'"])prototype\\1' +
        '\\s*\\])?$').exec(t.code);
      if (spelled) {
        return { prototype: t.code.length >
            receiver.length &&
            /prototype/.test(t.code.slice(receiver.length)),
          receiver };
      }
    }
    // A literal class/function expression is its own
    // receiver, never the enclosing one it shadows.
    const literalExpr = /\b(?:class|function)\b/
      .test(t.blank);
    for (const candidate of parseValueCandidates(arg)) {
      if (candidate.kind === 'class' && candidate.name &&
          !literalExpr &&
          receivers.includes(candidate.name)) {
        return { prototype: false,
          receiver: candidate.name };
      }
      if (candidate.kind !== 'chain') continue;
      const chain = candidate.chain;
      const first = chain[0].names || [];
      const receiver = first.find((n) =>
        receivers.includes(n));
      if (!receiver) continue;
      if (chain.length === 1) {
        return { prototype: false, receiver };
      }
      if (chain.length === 2 &&
          (chain[1].names || []).includes('prototype')) {
        return { prototype: true, receiver };
      }
    }
    return null;
  };
  const judge = (object, method, args, depth, index) => {
    if (!args || !args.length) return;
    const target = targetOf(args[0]);
    if (!target) return;
    const push = (names, value, protoObject) => {
      assignments.push({ prototype: target.prototype,
        names, depth, index, value,
        receiver: target.receiver,
        protoObject: !!protoObject });
    };
    if (method === 'assign' && object === 'Object') {
      for (const source of args.slice(1)) {
        for (const candidate of
            parseValueCandidates(source)) {
          if (candidate.kind === 'object') {
            for (const [name, value] of
                Object.entries(candidate.props)) {
              push([name], value);
            }
          } else if (candidate.kind === 'array') {
            candidate.elems.forEach((value, i) => {
              push([String(i)], value);
            });
          }
        }
      }
    } else if (method === 'defineProperty' &&
        args.length > 2) {
      const prop = descriptorProp(args[2], 0);
      if (prop) push(keyNamesArg(args[1]), prop);
    } else if (method === 'defineProperties' &&
        object === 'Object' && args.length > 1) {
      const descriptors = parseValueCandidates(args[1])
        .find((c) => c.kind === 'object');
      if (descriptors) {
        for (const [name, descriptor] of
            Object.entries(descriptors.props)) {
          const prop = descriptorProp(descriptor, 0);
          if (prop) push([name], prop);
        }
      }
    } else if (method === 'set' && object === 'Reflect' &&
        args.length > 2) {
      push(keyNamesArg(args[1]), args[2]);
    } else if (method === 'setPrototypeOf' &&
        args.length > 1) {
      push(null, args[1], true);
    }
  };
  const judgeApply = (args, depth, index, guard) => {
    if (!args || !args[0] || guard > 8) return;
    for (const candidate of parseValueCandidates(args[0])) {
      if (candidate.kind !== 'chain') continue;
      for (const match of matchKeyMethodChain(
          candidate.chain)) {
        const elems = args[2]
          ? arrayLiteralArgs(args[2]) : null;
        if (!elems) continue;
        const effective = resolveCallChain(match.suffixes,
          elems);
        if (!effective) continue;
        if (match.method === 'apply') {
          judgeApply(effective, depth, index, guard + 1);
        } else if (match.method === '[computed]') {
          for (const method of ['assign',
              'defineProperty', 'defineProperties', 'set',
              'setPrototypeOf']) {
            judge(match.object, method, effective, depth,
              index);
          }
          judgeApply(effective, depth, index, guard + 1);
        } else {
          judge(match.object, match.method, effective,
            depth, index);
        }
      }
    }
  };
  for (let j = 0; j < blank.length; j++) {
    if (blank[j] !== '(') continue;
    // Only a callee spelling Object/Reflect nearby can
    // be a write call; the rest is not unwrapped.
    if (!/\b(?:Object|Reflect)\b/
        .test(blank.slice(Math.max(0, j - 256), j))) {
      continue;
    }
    let calleeEnd = j;
    let k = j;
    while (k > 0 && /\s/.test(blank[k - 1])) k--;
    if (k >= 2 && blank.slice(k - 2, k) === '?.') {
      calleeEnd = k - 2;
    }
    const rawArgs = splitCallArgs(body.code, blank, j);
    if (!rawArgs) continue;
    if (prototypeOnly && !rawArgs.some((a) =>
        a.code.includes('prototype'))) continue;
    const callee = extractExprBefore(body.code, blank,
      calleeEnd, pairs);
    if (!callee ||
        !/\b(?:Object|Reflect)\b/.test(callee.blank)) {
      continue;
    }
    const depth = depthAt(j);
    for (const candidate of parseValueCandidates(callee)) {
      if (candidate.kind !== 'chain') continue;
      for (const match of matchKeyMethodChain(
          candidate.chain)) {
        const args = resolveCallChain(match.suffixes,
          rawArgs);
        if (!args) continue;
        if (match.method === 'apply') {
          judgeApply(args, depth, j, 0);
        } else if (match.method === '[computed]') {
          for (const method of ['assign',
              'defineProperty', 'defineProperties', 'set',
              'setPrototypeOf']) {
            judge(match.object, method, args, depth, j);
          }
          judgeApply(args, depth, j, 0);
        } else {
          judge(match.object, match.method, args, depth, j);
        }
      }
    }
  }
  return assignments;
}
function assignLiteralMember(props, names, value, depth,
    logical) {
  for (const name of names || []) {
    if (name === null) continue;
    // &&= over an absent member assigns nothing; over
    // an existing one it may replace it, and ??=/||=
    // may replace or keep it -- all three combine
    // with the existing reading like a nested
    // (conditional) definition.
    if (logical === '&&' &&
        !Object.hasOwn(props, name)) continue;
    if ((depth > 0 || logical) &&
        Object.hasOwn(props, name)) {
      const existing = props[name];
      if (existing && existing.code !== undefined &&
          !existing.getterFn) {
        props[name] = joinArgs(['(', existing, ')||(',
          value, ')']);
        continue;
      }
    }
    props[name] = value;
  }
}
function resolvePropCandidates(base, prop, guard) {
  // A stored literal property: a getter marker is
  // invoked with the literal object/class as this, a
  // method function keeps that this for its call, and
  // any other stored expression parses as before.
  // Round 30 بسيط 4: super.<member> inside the
  // stored literal resolves against the literal
  // superclass context the receiver carries.
  const superContext = base
    ? (base.kind === 'class' ? base.superStaticContext
      : base.superContext) : null;
  if (superContext && prop && !prop.descriptorValue) {
    prop = substituteSuper(prop, superContext);
  }
  if (prop && prop.descriptorValue) {
    const value = prop.descriptorValue;
    return [{ kind: 'object',
      props: value && value.getterFn
        ? { get: value.getterFn } : { value },
      unknownProps: false, text: prop }];
  }
  if (prop && prop.getterFn) {
    return parseValueCandidates(prop.getterFn, guard + 1)
      .flatMap((fn) => fn.kind === 'function'
        ? applyCallCandidate(fn, [], guard + 1, base)
        : [unknownCandidate(prop.getterFn)]);
  }
  return parseValueCandidates(prop, guard + 1)
    .map((candidate) => candidate.kind === 'function'
      ? Object.assign({}, candidate, { thisBase: base })
      : candidate);
}
function makeObjectCandidate(arg) {
  const inner = sliceArg(arg, 1, arg.blank.length - 1);
  const props = {};
  let unknownProps = false;
  // Round 29 بسيط 4/5: a literal __proto__ value is
  // the object's prototype, not an own property:
  // ({ __proto__: tauri }).event = {} only shadows on
  // the child and stays green, while
  // Object.getPrototypeOf({ __proto__: tauri }).event
  // = {} and a prototype method/getter extraction
  // reach the bridge itself. A computed
  // ['__proto__'] key is an own property as written.
  let proto = null;
  const parts = trimArg(inner).code
    ? (topLevelCommaParts(inner) || [inner]) : [];
  for (const part of parts) {
    const t = trimArg(part);
    if (!t.code) continue;
    if (t.blank.startsWith('...')) {
      // Round 27 بسيط 4: spreading a literal array
      // into an object ({ ...[tauri] }) copies its
      // indices as numeric properties, and spreading
      // a literal object copies its properties; both
      // resolve like the plain literal. Spreading a
      // Set/Map/iterator/function copies no own
      // enumerable property. Anything else (a bridge
      // chain copy { ...tauri.event }, an alias) keeps
      // the unknown-properties reading.
      const spread = parseValueCandidates(sliceArg(t, 3,
        t.blank.length));
      if (spread.length > 1) unknownProps = true;
      for (const candidate of spread) {
        if (candidate.kind === 'array') {
          candidate.elems.forEach((elem, index) => {
            props[String(index)] = elem;
          });
          unknownProps = unknownProps ||
            candidate.spreadUnknown;
        } else if (candidate.kind === 'object') {
          Object.assign(props, candidate.props);
          unknownProps = unknownProps ||
            candidate.unknownProps;
        } else if (['set', 'map', 'iterator', 'weakref',
            'weakmap', 'weakset', 'function']
            .includes(candidate.kind)) {
          // No own enumerable properties to copy.
        } else unknownProps = true;
      }
      continue;
    }
    let depth = 0;
    let colon = -1;
    for (let j = 0; j < t.blank.length; j++) {
      const ch = t.blank[j];
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth--;
      else if (ch === ':' && depth === 0) { colon = j; break; }
    }
    if (colon !== -1) {
      const key = trimArg(sliceArg(t, 0, colon));
      const value = sliceArg(t, colon + 1, t.blank.length);
      let names;
      let computed = false;
      if (/^[A-Za-z_$][\w$]*$/.test(key.blank)) names = [key.blank];
      else if (key.blank[0] === '[' &&
          matchingIndex(key.blank, 0, '[', ']') ===
            key.blank.length - 1) {
        computed = true;
        const keyExpr = sliceArg(key, 1,
          key.blank.length - 1);
        // Round 29 بسيط 5: a function-valued
        // [Symbol.iterator] property
        // ({ [Symbol.iterator]: function* () {
        // yield tauri; } }) is the same literal
        // iterator the method shorthand spelling
        // already resolved in round 28.
        const symbol = symbolKeyName(keyExpr);
        names = symbol ? [symbol]
          : literalValuesExpr(keyExpr);
      } else names = literalValuesExpr(key);
      for (const name of names) {
        if (name === null) unknownProps = true;
        else if (name === '__proto__' && !computed) {
          proto = value;
        } else props[name] = value;
      }
    } else if (/^[A-Za-z_$][\w$]*$/.test(t.blank)) {
      props[t.blank] = t; // shorthand {tauri}
    } else {
      // Round 28 بسيط 4: method / getter / setter
      // shorthand. The property is the literal
      // function defined here (a getter marker the
      // member read invokes), so a literal return of
      // the bridge resolves like an IIFE return; a
      // setter read is undefined.
      const member = parseMethodAt(t, 0, false);
      let rest = member ? member.end : 0;
      while (member && rest < t.code.length &&
          /\s/.test(t.code[rest])) rest++;
      if (!member || rest !== t.code.length) {
        unknownProps = true;
      } else {
        for (const name of member.names) {
          if (name === null) unknownProps = true;
          else if (member.kind === 'getter') {
            props[name] = { code: '', blank: '',
              getterFn: member.fnArg };
          } else if (member.kind === 'setter') {
            props[name] = { code: '', blank: '' };
          } else props[name] = member.fnArg;
        }
      }
    }
  }
  return { kind: 'object', props, unknownProps, proto,
    // Round 32: a method/getter super reads through
    // the literal __proto__ (see substituteSuper).
    superContext: proto
      ? { props: {}, parent: null, protoArg: proto }
      : null,
    text: arg };
}
// Round 27 بسيط 4: literal container / identity
// candidates. A Set/Map/WeakRef/iterator/function
// built in place from literal elements holds those
// elements exactly like the array/object literal
// forms above, so extraction from it
// ([...new Set([tauri])][0], ({ ...[tauri] })[0],
// tauri.valueOf(), (() => tauri)(),
// new WeakRef(tauri).deref(),
// new Map([[0, tauri]]).values().next().value)
// resolves to the same chain as the plain spelling.
// This mirrors round12's unwrapJsWraps family inside
// this file (no import: the test inventory stays
// self-contained). Aliased containers, general
// callback extraction (a non-literal or impure
// map/find callback, forEach, a parameter filled
// by a caller beyond an exact return) and
// Object.values/entries/keys stay the documented
// dataflow boundary; the pure literal identity /
// constant forms are judged (rounds 31-32).
function pairArg(key, value) {
  return { code: '[' + key.code + ',' + value.code + ']',
    blank: '[' + key.blank + ',' + value.blank + ']' };
}
function indexArg(index) {
  return { code: String(index), blank: String(index) };
}
function literalIdentity(arg) {
  // The literal identity a container key/element
  // spelling denotes, for WeakMap.get and the Set
  // algebra methods: a chain spelling (tauri.event,
  // [tauri.event][0]) or a literal value. A fresh
  // object/array/function literal is a new identity
  // every evaluation, so it never matches another
  // spelling and returns null.
  if (!arg) return null;
  const candidates = parseValueCandidates(arg);
  if (candidates.length === 1 &&
      candidates[0].kind === 'chain') {
    return 'chain:' + chainText(candidates[0].chain);
  }
  const values = literalValuesExpr(arg);
  if (values.length === 1 && values[0] !== null) {
    return 'lit:' + values[0];
  }
  return null;
}
function iterableElems(candidate, depth = 0,
    allowAsync = false) {
  // The elements a literal iterable yields, or null
  // when the candidate is not a literal iterable.
  // An async iterator yields its values only to
  // for-await (allowAsync); a plain for-of over it
  // throws and next().value is a promise, so sync
  // consumers never see its elements.
  if (depth > 8) return null;
  if (candidate.kind === 'array' ||
      candidate.kind === 'set' ||
      candidate.kind === 'iterator') {
    if (candidate.kind === 'iterator' &&
        candidate.async && !allowAsync) return null;
    return { elems: candidate.elems,
      unknown: !!candidate.spreadUnknown };
  }
  if (candidate.kind === 'map') {
    return { elems: candidate.entries.map((entry) =>
        pairArg(entry.key, entry.value)),
      unknown: !!candidate.spreadUnknown };
  }
  if (candidate.kind === 'object' ||
      candidate.kind === 'class') {
    // Round 28 بسيط 4: a literal [Symbol.iterator]
    // method/getter on a literal object (or a static
    // one on a literal class) yields whatever literal
    // iterator it returns.
    const props = candidate.kind === 'object'
      ? candidate.props : candidate.staticProps;
    const prop = allowAsync &&
        props['\u0000Symbol.asyncIterator']
      ? props['\u0000Symbol.asyncIterator']
      : props['\u0000Symbol.iterator'];
    if (!prop) {
      // Round 29: the iterator may sit on a literal
      // prototype (Object.create({ [Symbol.iterator]:
      // function* () { yield tauri; } }), a registered
      // C.prototype[Symbol.iterator] assignment).
      const protoProps = candidate.protoProps || {};
      const protoProp = allowAsync &&
          protoProps['\u0000Symbol.asyncIterator']
        ? protoProps['\u0000Symbol.asyncIterator']
        : protoProps['\u0000Symbol.iterator'];
      if (protoProp) {
        const lists = resolvePropCandidates(candidate,
          protoProp, 0)
          .flatMap((fn) => fn.kind === 'function'
            ? applyCallCandidate(fn, [], 0)
                .map((c) => iterableElems(c, depth + 1,
                  allowAsync))
            : [null]);
        if (!lists.length ||
            lists.some((list) => list === null)) return null;
        return { elems: lists.flatMap((list) => list.elems),
          unknown: lists.length > 1 ||
            lists.some((list) => list.unknown) };
      }
      if (candidate.proto) {
        const lists = parseValueCandidates(candidate.proto)
          .map((c) => iterableElems(c, depth + 1,
            allowAsync));
        if (lists.length &&
            lists.every((list) => list !== null)) {
          return { elems: lists.flatMap((list) =>
              list.elems),
            unknown: lists.length > 1 ||
              lists.some((list) => list.unknown) };
        }
      }
      return null;
    }
    const lists = resolvePropCandidates(candidate, prop, 0)
      .flatMap((fn) => fn.kind === 'function'
        ? applyCallCandidate(fn, [], 0)
            .map((c) => iterableElems(c, depth + 1,
              allowAsync))
        : [null]);
    if (!lists.length ||
        lists.some((list) => list === null)) return null;
    return { elems: lists.flatMap((list) => list.elems),
      unknown: lists.length > 1 ||
        lists.some((list) => list.unknown) };
  }
  return null;
}
function patternBinders(arg) {
  // Names a binding pattern introduces: an identifier,
  // { tauri }, { x: tauri }, [tauri], [...tauri],
  // each with an optional default (the default is a
  // read, never a binder). A key alone ({ tauri: x })
  // binds x, not tauri.
  let t = trimArg(arg);
  if (t.blank.startsWith('...')) {
    t = trimArg(sliceArg(t, 3, t.blank.length));
  }
  const assign = findTopLevelAssign(t);
  if (assign && !assign.compound) {
    t = trimArg(sliceArg(t, 0, assign.index));
  }
  if (/^[A-Za-z_$][\w$]*$/.test(t.blank)) return [t.blank];
  if (t.blank[0] === '{' &&
      matchingIndex(t.blank, 0, '{', '}') ===
        t.blank.length - 1) {
    const inner = sliceArg(t, 1, t.blank.length - 1);
    const parts = trimArg(inner).code
      ? (topLevelCommaParts(inner) || [inner]) : [];
    const binders = [];
    for (const part of parts) {
      const p = trimArg(part);
      if (!p.code) continue;
      if (p.blank.startsWith('...')) {
        binders.push(...patternBinders(p));
        continue;
      }
      let depth = 0;
      let colon = -1;
      let equals = -1;
      for (let j = 0; j < p.blank.length; j++) {
        const ch = p.blank[j];
        if (ch === '(' || ch === '[' || ch === '{') depth++;
        else if (ch === ')' || ch === ']' || ch === '}') {
          depth--;
        } else if (depth === 0 && ch === ':' &&
            colon === -1) colon = j;
        else if (depth === 0 && ch === '=' &&
            p.blank[j + 1] !== '=' && p.blank[j + 1] !== '>' &&
            equals === -1) equals = j;
      }
      if (colon !== -1 && (equals === -1 || colon < equals)) {
        binders.push(...patternBinders(
          sliceArg(p, colon + 1, p.blank.length)));
      } else {
        binders.push(...patternBinders(p));
      }
    }
    return binders;
  }
  if (t.blank[0] === '[' &&
      matchingIndex(t.blank, 0, '[', ']') ===
        t.blank.length - 1) {
    const inner = sliceArg(t, 1, t.blank.length - 1);
    const parts = trimArg(inner).code
      ? (topLevelCommaParts(inner) || [inner]) : [];
    return parts.flatMap((part) => patternBinders(part));
  }
  return [];
}
function selectArrayElement(base, index, guard) {
  if (index !== null && !base.spreadUnknown) {
    if (index < 0 || index >= base.elems.length) {
      return [unknownCandidate(base.text)];
    }
    return parseValueCandidates(base.elems[index], guard + 1);
  }
  if (!base.elems.length) return [unknownCandidate(base.text)];
  return base.elems.flatMap((e) =>
    parseValueCandidates(e, guard + 1));
}
function prototypeObjectCandidate(root, text) {
  const props = {};
  for (const method of PROTOTYPE_ROOT_METHODS[root] || []) {
    if (['length', 'size', 'name'].includes(method)) continue;
    const expr = method.startsWith('\u0000Symbol.')
      ? root + '.prototype[Symbol.' +
        method.slice('\u0000Symbol.'.length) + ']'
      : root + '.prototype.' + method;
    props[method] = { code: expr, blank: expr };
  }
  return { kind: 'object', props, unknownProps: false,
    proto: root === 'Object' ? null
      : { code: 'Object.prototype',
          blank: 'Object.prototype' },
    text };
}
function applyMemberCandidate(base, member, guard) {
  const names = member.names;
  // Round 29 بسيط 4/5: a member read through a
  // literal prototype (Object.create({ m() { return
  // tauri; } }).m(), Object.setPrototypeOf({},
  // { m() { return tauri; } }).m(), a registered
  // C.prototype.m assignment read on new C()) is
  // marked inherited: calling it or reading through
  // it extracts the bridge, but assigning to that
  // final member only shadows on the child
  // (Object.create(tauri).event = {},
  // Object.setPrototypeOf({}, tauri).event = {},
  // ({ __proto__: tauri }).event = {} stay green).
  const protoResults = () => {
    const results = [];
    const mark = (list) => list.map((candidate) =>
      Object.assign({}, candidate, { inherited: true,
        thisBase: candidate.kind === 'function'
          ? base : candidate.thisBase }));
    if (base.protoProps && names && names.length === 1 &&
        names[0] !== null &&
        Object.hasOwn(base.protoProps, names[0])) {
      results.push(...mark(resolvePropCandidates(base,
        base.protoProps[names[0]], guard + 1)));
    } else if (base.protoProps &&
        (!names || names.includes(null) ||
         names.length > 1)) {
      results.push(...mark(Object.values(base.protoProps)
        .flatMap((v) => resolvePropCandidates(base, v,
          guard + 1))));
    }
    if (base.proto) {
      for (const protoCandidate of
          parseValueCandidates(base.proto, guard + 1)) {
        results.push(...mark(applyMemberCandidate(
          protoCandidate, member, guard + 1)));
      }
    }
    return results;
  };
  const builtinResults = () => {
    const roots = {
      array: 'Array', set: 'Set', map: 'Map',
      weakmap: 'WeakMap', weakset: 'WeakSet',
      iterator: 'Iterator', weakref: 'WeakRef',
      function: 'Function', builtin: 'Function',
      class: 'Function', object: 'Object',
      promise: 'Promise', literal: 'Object'
    };
    const root = roots[base.kind];
    if (!root || !names) return [];
    const known = base.kind === 'object' ||
        base.kind === 'literal'
      ? PROTOTYPE_ROOT_METHODS.Object
      : base.kind === 'promise'
        ? PROTOTYPE_ROOT_METHODS.Promise
        : [...(PROTOTYPE_METHODS[base.kind] || [])];
    const results = [];
    for (const name of names) {
      const options = name === null ? known
        : known.includes(name) ? [name] : [];
      for (const method of options) {
        if (method === 'length' || method === 'size' ||
            method === 'name') {
          let value = null;
          if (method === 'length' && base.kind === 'array' &&
              !base.spreadUnknown) {
            value = String(base.elems.length);
          } else if (method === 'length' &&
              base.kind === 'function') {
            value = String((base.paramParts || []).length);
          } else if (method === 'length' &&
              base.kind === 'literal') {
            value = String(base.value.length);
          } else if (method === 'size' &&
              base.kind === 'set' && !base.spreadUnknown) {
            value = String(base.elems.length);
          } else if (method === 'size' &&
              base.kind === 'map' && !base.spreadUnknown) {
            value = String(base.entries.length);
          } else if (method === 'name' &&
              (base.kind === 'function' ||
               base.kind === 'class')) {
            value = base.name || '';
          }
          if (value !== null) {
            results.push({ kind: 'literal', value,
              text: base.text });
          }
          continue;
        }
        results.push({ kind: 'builtin', prototypeRoot: root,
          method, tagThisBase: base, text: base.text });
      }
      if (name === '__proto__' || name === null) {
        if (base.proto) {
          results.push(...parseValueCandidates(base.proto,
            guard + 1));
        } else if (base.protoProps &&
            Object.keys(base.protoProps).length) {
          results.push({ kind: 'object',
            props: base.protoProps, unknownProps: false,
            superContext: base.superContext || null,
            text: base.text });
        } else if (base.kind === 'class' && base.extendsArg) {
          results.push(...parseValueCandidates(
            base.extendsArg, guard + 1));
        } else {
          results.push(prototypeObjectCandidate(root,
            base.text));
        }
      }
    }
    return results;
  };
  if (base.kind === 'chain') {
    return [{ kind: 'chain',
      chain: base.chain.concat([{ names }]), text: base.text }];
  }
  if (base.kind === 'array') {
    if (names && names.length === 1 && names[0] !== null &&
        /^-?\d+$/.test(names[0])) {
      const index = parseInt(names[0], 10);
      // A negative bracket index is a plain property,
      // not an element ([x][-1] is undefined).
      if (index < 0) {
        return protoResults()
          .concat([unknownCandidate(base.text)]);
      }
      if (!base.spreadUnknown &&
          index >= base.elems.length) {
        const inherited = protoResults();
        return inherited.length ? inherited
          : [unknownCandidate(base.text)];
      }
      return selectArrayElement(base, index, guard);
    }
    if (!names || names.includes(null) || names.length > 1) {
      return selectArrayElement(base, null, guard)
        .concat(protoResults(), builtinResults(),
          [unknownCandidate(base.text)]);
    }
    if (base.props && names && names.length === 1 &&
        names[0] !== null &&
        Object.hasOwn(base.props, names[0])) {
      return resolvePropCandidates(base,
        base.props[names[0]], guard + 1);
    }
    const inherited = protoResults();
    if (inherited.length &&
        !inherited.every((candidate) =>
          candidate.kind === 'unknown')) return inherited;
    const builtin = builtinResults();
    return builtin.length ? builtin
      : inherited.length ? inherited
        : [unknownCandidate(base.text)];
  }
  if ((base.kind === 'class' || base.kind === 'function') &&
      names && names.length === 1 &&
      names[0] === 'prototype') {
    // Round 30 بسيط 4: (class { m30() { return
    // tauri; } }).prototype is the literal prototype
    // object holding the instance methods, so
    // Object.create((class {...}).prototype).m30()
    // extracts like new C30().m30(); a declared
    // function/class prototype assignment registers
    // the same members here.
    const registered = base.name
      ? prototypeAssignments.get(base.name) : null;
    const props = Object.assign({},
      base.kind === 'class' ? base.instanceMethodProps : {},
      registered ? registered.props : null);
    if (registered && registered.protoObject) {
      const protoObject = parseValueCandidates(
        registered.protoObject, guard + 1)
        .find((c) => c.kind === 'object');
      if (protoObject) Object.assign(props, protoObject.props);
    }
    return [{ kind: 'object', props,
      unknownProps: base.kind === 'class'
        ? base.unknownInstanceProps : false,
      proto: base.kind === 'class' && base.extendsArg
        ? joinArgs(['(', base.extendsArg, ').prototype'])
        : null,
      superContext: base.kind === 'class'
        ? base.superInstanceContext : null,
      text: base.text }];
  }
  if (base.kind === 'object' || base.kind === 'class') {
    // A literal class read is its static properties,
    // judged like a literal object's (round 28).
    const props = base.kind === 'object'
      ? base.props : base.staticProps;
    const unknownProps = base.kind === 'object'
      ? base.unknownProps : base.unknownStaticProps;
    const allValues = () => Object.values(props)
      .flatMap((v) => resolvePropCandidates(base, v,
        guard + 1));
    if (names && names.length === 1 && names[0] !== null) {
      if (Object.hasOwn(props, names[0])) {
        return resolvePropCandidates(base, props[names[0]],
          guard + 1);
      }
      const inherited = protoResults();
      if (unknownProps) {
        return allValues().concat(inherited, builtinResults(),
          [unknownCandidate(base.text)]);
      }
      if (inherited.length &&
          !inherited.every((candidate) =>
            candidate.kind === 'unknown')) return inherited;
      const builtin = builtinResults();
      return builtin.length ? builtin
        : inherited.length ? inherited
          : [unknownCandidate(base.text)];
    }
    const picked = (names || []).filter((n) => n !== null &&
      Object.hasOwn(props, n))
      .flatMap((n) => resolvePropCandidates(base, props[n],
        guard + 1));
    if (!names || names.includes(null) || unknownProps) {
      return picked.concat(allValues(), protoResults(),
        builtinResults(), [unknownCandidate(base.text)]);
    }
    return picked.concat(protoResults(), builtinResults(),
      [unknownCandidate(base.text)]);
  }
  if (base.props && names && names.length === 1 &&
      names[0] !== null &&
      Object.hasOwn(base.props, names[0])) {
    return resolvePropCandidates(base,
      base.props[names[0]], guard + 1);
  }
  const inherited = protoResults();
  if (inherited.length &&
      !inherited.every((candidate) =>
        candidate.kind === 'unknown')) return inherited;
  const builtin = builtinResults();
  return builtin.length ? builtin.concat(
      names && (names.includes(null) || names.length > 1)
        ? [unknownCandidate(base.text)] : [])
    : inherited.length ? inherited
      : [unknownCandidate(base.text)];
}
function literalIntArg(arg) {
  if (!arg) return null;
  const values = literalValuesExpr(arg);
  if (values.length === 1 && values[0] !== null &&
      /^-?\d+$/.test(values[0])) return parseInt(values[0], 10);
  return null;
}
// Round 29 بسيط 5: literal extraction through
// Reflect.get / Object.defineProperty(s) /
// getOwnPropertyDescriptor(s) / getPrototypeOf on a
// literal target, and a literal prototype through
// Object.create / Object.setPrototypeOf. The
// documented boundary stays: Object.create(null,
// { a: { value: tauri } }).a (a descriptor map on
// create) is not unwrapped, and Object.values/
// entries/keys stay unknown.
function keyNamesArg(arg) {
  if (!arg) return [null];
  const symbol = symbolKeyName(arg);
  return symbol ? [symbol] : literalValuesExpr(arg);
}
function descriptorProp(descriptorArg, guard) {
  // The property a literal descriptor defines:
  // { value: tauri }, { get() { return tauri; } } or
  // { get: function () { return tauri; } }; a
  // setter-only / empty descriptor reads undefined.
  if (!descriptorArg) return null;
  const candidates = parseValueCandidates(descriptorArg,
    guard + 1);
  const object = candidates.find((c) => c.kind === 'object');
  if (!object) return null;
  if (Object.hasOwn(object.props, 'value')) {
    return object.props.value;
  }
  if (Object.hasOwn(object.props, 'get')) {
    const getter = object.props.get;
    return getter && getter.getterFn ? getter
      : { code: '', blank: '', getterFn: getter };
  }
  return { code: '', blank: '' };
}
function defineOnTarget(target, keyNames, prop, text) {
  if (!prop) return unknownCandidate(text);
  if (target.kind === 'object') {
    const props = Object.assign({}, target.props);
    let unknownProps = target.unknownProps;
    for (const name of keyNames) {
      if (name === null) unknownProps = true;
      else props[name] = prop;
    }
    return Object.assign({}, target, { props,
      unknownProps });
  }
  if (target.kind === 'array') {
    const elems = target.elems.slice();
    let spreadUnknown = target.spreadUnknown;
    const props = Object.assign({}, target.props || {});
    for (const name of keyNames) {
      if (name !== null && /^\d+$/.test(name)) {
        elems[parseInt(name, 10)] = prop;
      } else if (name === null) spreadUnknown = true;
      else props[name] = prop;
    }
    return Object.assign({}, target, { elems,
      spreadUnknown, props });
  }
  if (target.kind === 'class') {
    const staticProps = Object.assign({},
      target.staticProps);
    let unknownStaticProps = target.unknownStaticProps;
    for (const name of keyNames) {
      if (name === null) unknownStaticProps = true;
      else staticProps[name] = prop;
    }
    return Object.assign({}, target, { staticProps,
      unknownStaticProps });
  }
  // A bridge/generic chain target is itself; the
  // write on it is judged by the Reflect/Object scan.
  return target;
}
function descriptorOf(target, keyNames, guard, text) {
  const results = [];
  for (const name of keyNames) {
    const props = target.kind === 'object'
      ? target.props
      : target.kind === 'class' ? target.staticProps
      : target.kind === 'array' ? (target.props || {})
      : null;
    if (target.kind === 'array' && name !== null &&
        /^\d+$/.test(name)) {
      const index = parseInt(name, 10);
      if (index < target.elems.length) {
        results.push({ kind: 'object',
          props: { value: target.elems[index] },
          unknownProps: false, text });
        continue;
      }
    }
    if (props && name !== null &&
        Object.hasOwn(props, name)) {
      const prop = props[name];
      results.push({ kind: 'object',
        props: prop && prop.getterFn
          ? { get: prop.getterFn }
          : { value: prop },
        unknownProps: false, text });
      continue;
    }
    const unknown = target.kind === 'object'
      ? target.unknownProps
      : target.kind === 'class'
        ? target.unknownStaticProps
        : target.kind === 'array'
          ? target.spreadUnknown : true;
    if (props && (name === null || unknown)) {
      for (const prop of Object.values(props)) {
        results.push({ kind: 'object',
          props: prop && prop.getterFn
            ? { get: prop.getterFn }
            : { value: prop },
          unknownProps: false, text });
      }
      if (target.kind === 'array') {
        for (const elem of target.elems) {
          results.push({ kind: 'object',
            props: { value: elem },
            unknownProps: false, text });
        }
      }
    }
    results.push(unknownCandidate(text));
  }
  return results.length ? results : [unknownCandidate(text)];
}
function prototypeOf(target, guard, text) {
  if (target.proto) {
    return parseValueCandidates(target.proto, guard + 1);
  }
  if (target.protoProps &&
      Object.keys(target.protoProps).length) {
    return [{ kind: 'object', props: target.protoProps,
      unknownProps: false,
      superContext: target.superContext || null, text }];
  }
  if (target.kind === 'class' && target.extendsArg) {
    return parseValueCandidates(target.extendsArg,
      guard + 1);
  }
  const roots = {
    array: 'Array', set: 'Set', map: 'Map',
    weakmap: 'WeakMap', weakset: 'WeakSet',
    iterator: 'Iterator', weakref: 'WeakRef',
    function: 'Function', builtin: 'Function',
    class: 'Function', object: 'Object',
    promise: 'Promise'
  };
  if (roots[target.kind]) {
    return [prototypeObjectCandidate(roots[target.kind],
      text)];
  }
  return [unknownCandidate(text)];
}
// Round 31 بسيط 3: a literal identity mapper
// (async x31 => x31, (x31) => (x31), x31 => {
// return x31; }, function (x31) { return x31; })
// maps every element to itself, so an
// Array.fromAsync / Array.from carrying one holds
// the same literal elements as the bare form. Any
// other mapping function is callback extraction and
// stays the documented boundary.
function isLiteralIdentityMapper(arg, guard) {
  if (!arg) return false;
  const candidates = parseValueCandidates(arg, guard + 1);
  return candidates.length > 0 && candidates.every(
    (candidate) => {
      if (candidate.kind !== 'function' ||
          candidate.generator || !candidate.firstParam ||
          !candidate.returns.length) return false;
      return candidate.returns.every((returned) => {
        let t = trimArg(returned);
        if (/^await(?=[\s([])/.test(t.blank)) {
          t = trimArg(sliceArg(t, 5, t.blank.length));
        }
        while (t.blank[0] === '(' &&
            matchingIndex(t.blank, 0, '(', ')') ===
              t.blank.length - 1) {
          t = trimArg(sliceArg(t, 1, t.blank.length - 1));
        }
        return t.blank === candidate.firstParam;
      });
    });
}
// Round 31 (groupBy rider, judged narrow): a literal
// constant-key callback (x31 => 'a31', () => 'a31')
// groups every literal element under that one key,
// so Object.groupBy / Map.groupBy with one hold the
// elements like the other literal containers. A
// callback reading its element (x31 => x31.k31) is
// callback extraction and stays the documented
// boundary, as does every other generic callback.
function constantKeyMapper(arg, guard) {
  if (!arg) return null;
  const candidates = parseValueCandidates(arg, guard + 1);
  if (!candidates.length) return null;
  let key = null;
  let keyArg = null;
  for (const candidate of candidates) {
    if (candidate.kind !== 'function' ||
        candidate.generator || candidate.async ||
        !candidate.returns.length) return null;
    for (const returned of candidate.returns) {
      const values = literalValuesExpr(returned);
      if (values.length !== 1 || values[0] === null) {
        return null;
      }
      if (key === null) {
        key = values[0];
        keyArg = returned;
      } else if (key !== values[0]) return null;
    }
  }
  return { key, keyArg };
}
// Round 32 بسيط 2: the same literal identity /
// constant callback on a literal array itself --
// [tauri].map(x => x)[0], an async identity awaited
// at the element, [tauri].flatMap(x => [x])[0] and
// [tauri].find(() => true) / findLast -- holds or
// returns the literal elements like the fromAsync /
// groupBy forms above. Judged narrow, as there: the
// callback must be pure in place (an expression
// body or a lone return); a body with its own
// statements, a non-literal callback, .then and
// Object.values stay the documented general
// callback/dataflow boundary.
function pureLiteralCallback(arg, guard) {
  if (!arg) return null;
  const candidates = parseValueCandidates(arg, guard + 1);
  if (!candidates.length) return null;
  let isAsync = null;
  let firstParam;
  const returns = [];
  for (const candidate of candidates) {
    if (candidate.kind !== 'function' ||
        candidate.generator || !candidate.returns.length) {
      return null;
    }
    if (!candidate.expressionBody) {
      const body = candidate.body
        ? trimArg(candidate.body).blank : '';
      const returned = candidate.returns.length === 1
        ? trimArg(candidate.returns[0]).blank : null;
      const normalized = body.replace(/\s+/g, ' ')
        .replace(/;$/, '').trim();
      if (!returned || normalized !==
          'return ' + returned.replace(/\s+/g, ' ')) {
        return null;
      }
    }
    if (isAsync === null) isAsync = !!candidate.async;
    else if (isAsync !== !!candidate.async) return null;
    if (firstParam === undefined) {
      firstParam = candidate.firstParam;
    } else if (firstParam !== candidate.firstParam) {
      return null;
    }
    returns.push(...candidate.returns);
  }
  return { async: isAsync, firstParam, returns };
}
function stripParensAwait(arg) {
  let t = trimArg(arg);
  if (/^await(?=[\s([])/.test(t.blank)) {
    t = trimArg(sliceArg(t, 5, t.blank.length));
  }
  while (t.blank[0] === '(' &&
      matchingIndex(t.blank, 0, '(', ')') ===
        t.blank.length - 1) {
    t = trimArg(sliceArg(t, 1, t.blank.length - 1));
  }
  return t;
}
function literalIdentityCallback(arg, guard) {
  const callback = pureLiteralCallback(arg, guard);
  if (!callback || !callback.firstParam) return null;
  return callback.returns.every((returned) =>
    stripParensAwait(returned).blank ===
      callback.firstParam)
    ? callback : null;
}
function literalFlatMapCallback(arg, guard) {
  const callback = pureLiteralCallback(arg, guard);
  if (!callback || !callback.firstParam) return null;
  const holds = callback.returns.every((returned) => {
    const t = stripParensAwait(returned);
    if (t.blank[0] !== '[' ||
        matchingIndex(t.blank, 0, '[', ']') !==
          t.blank.length - 1) return false;
    const array = makeArrayCandidate(t);
    return array.elems.length === 1 &&
      !array.spreadUnknown &&
      stripParensAwait(array.elems[0]).blank ===
        callback.firstParam;
  });
  return holds ? callback : null;
}
function literalConstantPredicate(arg, guard) {
  const callback = pureLiteralCallback(arg, guard);
  if (!callback) return null;
  // An async predicate returns a promise, which is
  // always truthy to find/findLast.
  if (callback.async) return callback;
  const truthy = callback.returns.every((returned) => {
    const t = stripParensAwait(returned);
    if (t.blank === 'true') return true;
    if (/^-?\d+(?:\.\d+)?$/.test(t.blank)) {
      return parseFloat(t.blank) !== 0;
    }
    const values = literalValuesExpr(t);
    return values.length === 1 && values[0] !== null &&
      values[0] !== '';
  });
  return truthy ? callback : null;
}
function arrayArgFromElems(elems) {
  return joinArgs(['[',
    ...elems.flatMap((elem, i) => i ? [',', elem] : [elem]),
    ']']);
}
// Round 33 بسيط 3 + بسيط 6: literal identity
// channels that were still green in both windows --
// a template tag returning its interpolation
// (((s, ...v) => v[0])`${tauri}`), Array.prototype
// at/slice.call on a literal array,
// Function.prototype.call/apply.call on a literal
// identity, [].concat(tauri)[0], and a rest/default/
// pattern parameter identity invoked in place
// (((...a) => a[0])(tauri) in its call/apply/bind/
// Reflect.apply spellings, ((x = tauri) => x)(),
// (({ a }) => a)({ a: tauri }), (([x]) => x)([tauri])).
// Every form is literal in place, so none of them is
// the documented dataflow/callback boundary (.then,
// Object.values, a generic callback, an alias through
// a variable all stay green below): the helpers here
// bind literal parameters from literal arguments,
// read a builtin prototype/static function value
// (Array.prototype.at, Function.prototype.call,
// Reflect.apply, ...) as the callable it spells, and
// invoke it with its literal receiver/arguments
// through the same candidate machinery as every
// other position.
const UNKNOWN_ARG = { code: '__round33Unknown',
  blank: '__round33Unknown' };
const UNDEFINED_ARG = { code: 'undefined',
  blank: 'undefined' };
function unknownSpreadArg() {
  return { code: '...__round33Unknown',
    blank: '...__round33Unknown', spreadUnknown: true };
}
function isSpreadArg(arg) {
  return !!(arg && arg.spreadUnknown);
}
function expandLiteralSpreadArgs(args, guard) {
  // A literal spread argument expands to its literal
  // elements (...[tauri], ...new Set([tauri])); a
  // spread of anything else stays one unknown-spread
  // slot, so positions after it keep every literal
  // possibility instead of pretending a fixed index.
  const out = [];
  for (const arg of args || []) {
    const t = trimArg(arg);
    if (!t.blank.startsWith('...')) { out.push(arg); continue; }
    if (isSpreadArg(arg)) { out.push(arg); continue; }
    const spread = sliceArg(t, 3, t.blank.length);
    const candidates = parseValueCandidates(spread, guard + 1);
    const lists = candidates.map((c) => iterableElems(c));
    if (candidates.length &&
        lists.every((list) => list !== null)) {
      for (const list of lists) {
        if (list.unknown || lists.length > 1) {
          out.push(unknownSpreadArg());
        }
        out.push(...list.elems);
      }
    } else out.push(unknownSpreadArg());
  }
  return out;
}
function argumentListSlots(arg, guard) {
  // The argument slots an apply list spells: a literal
  // array, an array-like literal ({ 0: tauri,
  // length: 1 }), null/undefined for none. A
  // non-literal list (args33) is null -- the caller
  // keeps it unknown, the documented boundary.
  if (!arg) return [];
  const t = trimArg(arg);
  if (t.blank === 'null' || t.blank === 'undefined' ||
      /^void(?![\w$])/.test(t.blank)) return [];
  const candidates = parseValueCandidates(arg, guard + 1);
  if (!candidates.length) return null;
  if (candidates.every((c) => c.kind === 'array')) {
    const slots = [];
    for (const candidate of candidates) {
      if (candidate.spreadUnknown ||
          candidates.length > 1) {
        slots.push(unknownSpreadArg());
      }
      for (const elem of candidate.elems) {
        slots.push(trimArg(elem).code ? elem
          : unknownSpreadArg());
      }
    }
    return slots;
  }
  if (candidates.length === 1 &&
      candidates[0].kind === 'object' &&
      candidates[0].props.length) {
    const length = literalIntArg(candidates[0].props.length);
    if (length !== null && length >= 0 && length <= 1000) {
      const slots = candidates[0].unknownProps
        ? [unknownSpreadArg()] : [];
      for (let index = 0; index < length; index++) {
        slots.push(candidates[0].props[String(index)] ||
          UNDEFINED_ARG);
      }
      return slots;
    }
  }
  if (candidates.length === 1 &&
      candidates[0].kind === 'literal') {
    return [...candidates[0].value].map((ch) => ({
      code: JSON.stringify(ch), blank: JSON.stringify(ch)
    }));
  }
  return null;
}
function dedupeDescriptors(descriptors) {
  const seen = new Set();
  return descriptors.filter((descriptor) => {
    const key = (descriptor.missing ? 'missing:' : '') +
      (descriptor.unknown ? 'unknown:' : '') +
      (descriptor.arg ? descriptor.arg.code + '\n' +
        descriptor.arg.blank : '');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function isUndefinedDescriptor(descriptor, guard) {
  if (!descriptor || descriptor.missing) return true;
  if (descriptor.unknown || !descriptor.arg) return false;
  const t = trimArg(descriptor.arg);
  if (t.blank === 'undefined' ||
      /^void(?![\w$])/.test(t.blank)) return true;
  const candidates = parseValueCandidates(descriptor.arg,
    guard + 1);
  return candidates.length > 0 && candidates.every(
    (candidate) => candidate.kind === 'chain' &&
      candidate.chain.length === 1 &&
      (candidate.chain[0].names || []).includes('undefined'));
}
function descriptorMayBeUndefined(descriptor, guard) {
  if (!descriptor || descriptor.missing) return true;
  if (descriptor.unknown || !descriptor.arg) return false;
  const t = trimArg(descriptor.arg);
  if (t.blank === 'undefined' ||
      /^void(?![\w$])/.test(t.blank)) return true;
  return parseValueCandidates(descriptor.arg, guard + 1)
    .some((candidate) => candidate.kind === 'chain' &&
      candidate.chain.length === 1 &&
      (candidate.chain[0].names || []).includes('undefined'));
}
function paramSlotDescriptors(slots, index) {
  const firstMarker = slots.findIndex(isSpreadArg);
  if (firstMarker === -1 || firstMarker > index) {
    return index < slots.length
      ? [{ arg: slots[index] }]
      : [{ missing: true, arg: UNDEFINED_ARG }];
  }
  return dedupeDescriptors([
    { unknown: true, arg: UNKNOWN_ARG },
    { missing: true, arg: UNDEFINED_ARG },
    ...slots.slice(firstMarker + 1)
      .filter((slot) => !isSpreadArg(slot))
      .map((slot) => ({ arg: slot }))
  ]);
}
function restSlotDescriptors(slots, index) {
  const makeArray = (slice) => ({
    arg: arrayArgFromElems(slice.map((slot) =>
      isSpreadArg(slot) ? unknownSpreadArg()
        : trimArg(slot).code ? slot : UNDEFINED_ARG))
  });
  const firstMarker = slots.slice(0, index)
    .findIndex(isSpreadArg);
  if (firstMarker === -1) return [makeArray(slots.slice(index))];
  return dedupeDescriptors([
    makeArray(slots.slice(firstMarker)),
    makeArray(slots.slice(index)),
    { arg: { code: '[]', blank: '[]' } }
  ]);
}
const PROTOTYPE_METHODS = {
  array: new Set(['at', 'pop', 'shift', 'filter', 'slice',
    'toReversed', 'reverse', 'toSorted', 'sort', 'with',
    'fill', 'copyWithin', 'splice', 'toSpliced', 'concat',
    'flat', 'values', 'keys', 'entries', 'map', 'flatMap',
    'find', 'findLast', 'findIndex', 'findLastIndex',
    'includes', 'indexOf', 'join', 'reduce', 'forEach',
    'some', 'every', 'length', 'valueOf',
    '\u0000Symbol.iterator']),
  set: new Set(['values', 'keys', 'entries', 'add', 'has',
    'delete', 'clear', 'union', 'intersection',
    'difference', 'symmetricDifference', 'size', 'valueOf',
    '\u0000Symbol.iterator']),
  map: new Set(['values', 'keys', 'entries', 'get', 'set',
    'has', 'delete', 'clear', 'size', 'valueOf',
    '\u0000Symbol.iterator']),
  weakmap: new Set(['get', 'set', 'has', 'delete',
    'valueOf']),
  weakset: new Set(['add', 'has', 'delete', 'valueOf']),
  iterator: new Set(['next', 'toArray', 'drop', 'take',
    'map', 'filter', 'flatMap', 'forEach', 'valueOf',
    '\u0000Symbol.iterator']),
  weakref: new Set(['deref', 'valueOf']),
  function: new Set(['call', 'apply', 'bind', 'valueOf',
    'length', 'name']),
  builtin: new Set(['call', 'apply', 'bind', 'valueOf',
    'length', 'name']),
  object: new Set(['valueOf']),
  class: new Set(['call', 'apply', 'bind', 'valueOf',
    'length', 'name', 'prototype']),
  promise: new Set(['valueOf'])
};
function memberAccessArg(valueArg, keyName, keyExpr) {
  if (keyExpr) {
    return joinArgs(['(', valueArg, ')[', keyExpr, ']']);
  }
  if (/^[A-Za-z_$][\w$]*$/.test(keyName)) {
    return joinArgs(['(', valueArg, ').' + keyName]);
  }
  const key = JSON.stringify(keyName);
  return { code: '(' + valueArg.code + ')[' + key + ']',
    blank: '(' + valueArg.blank + ')[' + key + ']' };
}
function extractMemberDescriptors(descriptors, keyNames,
    keyExpr, guard) {
  const out = [];
  for (const descriptor of descriptors) {
    if (descriptor.missing || descriptor.unknown ||
        !descriptor.arg) {
      out.push({ unknown: true, arg: UNKNOWN_ARG });
      continue;
    }
    const candidates = parseValueCandidates(descriptor.arg,
      guard + 1);
    for (const candidate of candidates) {
      const props = candidate.kind === 'object'
        ? candidate.props
        : candidate.kind === 'class' ? candidate.staticProps
        : candidate.kind === 'array' ? (candidate.props || {})
        : null;
      const unknownProps = candidate.kind === 'object'
        ? candidate.unknownProps
        : candidate.kind === 'class'
          ? candidate.unknownStaticProps
          : candidate.kind === 'array'
            ? candidate.spreadUnknown : false;
      for (const keyName of keyNames) {
        if (keyName !== null && props &&
            Object.hasOwn(props, keyName)) {
          const prop = props[keyName];
          out.push({ arg: prop && prop.getterFn
            ? memberAccessArg(descriptor.arg, keyName,
                keyExpr)
            : prop });
          continue;
        }
        if (keyName === 'length' &&
            candidate.kind === 'array' &&
            !candidate.spreadUnknown) {
          out.push({ arg: indexArg(candidate.elems.length) });
          continue;
        }
        // Round 34: a numeric key on a literal array
        // is its element (const { 0: x } = v over a
        // rest/tag array), like the index reading.
        if (keyName !== null && /^\d+$/.test(keyName) &&
            candidate.kind === 'array') {
          const index = parseInt(keyName, 10);
          if (index < candidate.elems.length &&
              trimArg(candidate.elems[index]).code) {
            out.push({ arg: candidate.elems[index] });
          } else if (candidate.spreadUnknown) {
            out.push({ unknown: true, arg: UNKNOWN_ARG },
              ...candidate.elems.filter((elem) =>
                trimArg(elem).code)
                .map((elem) => ({ arg: elem })));
          } else {
            out.push({ missing: true, arg: UNDEFINED_ARG });
          }
          continue;
        }
        if (keyName === 'length' &&
            candidate.kind === 'function') {
          out.push({ arg: indexArg(
            (candidate.paramParts || []).length) });
          continue;
        }
        if (keyName === 'size' &&
            (candidate.kind === 'set' ||
             candidate.kind === 'map') &&
            !candidate.spreadUnknown) {
          out.push({ arg: indexArg(candidate.kind === 'set'
            ? candidate.elems.length
            : candidate.entries.length) });
          continue;
        }
        const knownMethod = keyName !== null &&
          PROTOTYPE_METHODS[candidate.kind] &&
          PROTOTYPE_METHODS[candidate.kind].has(keyName);
        if (candidate.kind === 'chain' || knownMethod ||
            unknownProps || candidate.proto ||
            candidate.protoProps ||
            candidate.kind === 'unknown' ||
            candidate.kind === 'literal' ||
            candidate.kind === 'promise' ||
            keyName === null) {
          if (candidate.kind === 'unknown') {
            out.push({ unknown: true, arg: UNKNOWN_ARG });
          } else if (keyName === null && props) {
            for (const value of Object.values(props)) {
              out.push({ arg: value && value.getterFn
                ? UNKNOWN_ARG : value });
            }
            out.push({ missing: true, arg: UNDEFINED_ARG });
          } else {
            out.push({ arg: memberAccessArg(descriptor.arg,
              keyName, keyExpr) });
          }
          continue;
        }
        out.push({ missing: true, arg: UNDEFINED_ARG });
      }
    }
    if (!candidates.length) {
      out.push({ unknown: true, arg: UNKNOWN_ARG });
    }
  }
  return dedupeDescriptors(out).slice(0, 24);
}
function extractIndexDescriptors(descriptors, index, guard) {
  const out = [];
  for (const descriptor of descriptors) {
    if (descriptor.missing || descriptor.unknown ||
        !descriptor.arg) {
      out.push({ unknown: true, arg: UNKNOWN_ARG });
      continue;
    }
    const candidates = parseValueCandidates(descriptor.arg,
      guard + 1);
    for (const candidate of candidates) {
      const list = iterableElems(candidate);
      if (list) {
        if (index < list.elems.length) {
          const elem = list.elems[index];
          out.push(trimArg(elem).code ? { arg: elem }
            : { unknown: true, arg: UNKNOWN_ARG });
        } else if (list.unknown) {
          out.push({ missing: true, arg: UNDEFINED_ARG },
            ...list.elems.filter((elem) =>
              trimArg(elem).code).map((elem) => ({ arg: elem })));
        } else {
          out.push({ missing: true, arg: UNDEFINED_ARG });
        }
        continue;
      }
      if (candidate.kind === 'object' &&
          candidate.props.length) {
        const length = literalIntArg(candidate.props.length);
        if (length !== null && index < length) {
          out.push({ arg: candidate.props[String(index)] ||
            UNDEFINED_ARG });
          continue;
        }
        if (length !== null) {
          out.push({ missing: true, arg: UNDEFINED_ARG });
          continue;
        }
      }
      if (candidate.kind === 'unknown') {
        out.push({ unknown: true, arg: UNKNOWN_ARG });
      } else {
        out.push({ arg: memberAccessArg(descriptor.arg,
          String(index), null) });
      }
    }
    if (!candidates.length) {
      out.push({ unknown: true, arg: UNKNOWN_ARG });
    }
  }
  return dedupeDescriptors(out).slice(0, 24);
}
function restObjectDescriptors(descriptors, namedKeys,
    guard) {
  const out = [];
  for (const descriptor of descriptors) {
    if (descriptor.missing || descriptor.unknown ||
        !descriptor.arg) {
      out.push({ unknown: true, arg: UNKNOWN_ARG });
      continue;
    }
    for (const candidate of parseValueCandidates(
        descriptor.arg, guard + 1)) {
      const props = candidate.kind === 'object'
        ? candidate.props
        : candidate.kind === 'class' ? candidate.staticProps
        : candidate.kind === 'array'
          ? Object.fromEntries(candidate.elems.map(
              (elem, index) => [String(index), elem]))
          : null;
      if (!props) {
        out.push({ unknown: true, arg: UNKNOWN_ARG });
        continue;
      }
      const parts = [];
      let unknown = candidate.unknownProps ||
        candidate.unknownStaticProps ||
        candidate.spreadUnknown;
      for (const [name, value] of Object.entries(props)) {
        if (namedKeys.has(name)) continue;
        if (value && value.getterFn) {
          parts.push(joinArgs([
            JSON.stringify(name) + ':', UNKNOWN_ARG]));
          unknown = true;
        } else if (name.startsWith('\u0000Symbol.')) {
          parts.push(joinArgs([
            '[' + name.slice(1) + ']:', value]));
        } else if (name.startsWith('\u0000')) {
          unknown = true;
        } else {
          parts.push(joinArgs([
            JSON.stringify(name) + ':', value]));
        }
      }
      if (unknown) parts.push(unknownSpreadArg());
      out.push({ arg: joinArgs(['({',
        ...parts.flatMap((part, i) =>
          i ? [',', part] : [part]), '})']) });
    }
  }
  return dedupeDescriptors(out).slice(0, 24);
}
function bindParamPattern(pattern, descriptors, bindings,
    guard) {
  const t = trimArg(pattern);
  if (!t.code || guard > 40) return;
  descriptors = dedupeDescriptors(descriptors).slice(0, 24);
  if (t.blank.startsWith('...')) {
    const arrays = [];
    for (const descriptor of descriptors) {
      if (descriptor.missing || descriptor.unknown ||
          !descriptor.arg) {
        arrays.push({ unknown: true, arg: UNKNOWN_ARG });
        continue;
      }
      for (const candidate of parseValueCandidates(
          descriptor.arg, guard + 1)) {
        const list = iterableElems(candidate);
        if (list) {
          arrays.push({ arg: arrayArgFromElems(
            (list.unknown ? [unknownSpreadArg()] : [])
              .concat(list.elems.map((elem) =>
                trimArg(elem).code ? elem : UNDEFINED_ARG))) });
        } else if (candidate.kind === 'array') {
          arrays.push({ arg: descriptor.arg });
        } else {
          arrays.push({ unknown: true, arg: UNKNOWN_ARG });
        }
      }
    }
    bindParamPattern(sliceArg(t, 3, t.blank.length), arrays,
      bindings, guard + 1);
    return;
  }
  const assign = findTopLevelAssign(t);
  if (assign && !assign.compound) {
    const left = sliceArg(t, 0, assign.index);
    const defaultArgs = substituteParamBindings(
      sliceArg(t, assign.index + 1, t.blank.length),
      bindings, guard + 1);
    const filled = [];
    for (const descriptor of descriptors) {
      if (isUndefinedDescriptor(descriptor, guard)) {
        filled.push(...defaultArgs.map((arg) => ({ arg })));
      } else if (descriptorMayBeUndefined(descriptor,
          guard)) {
        filled.push(descriptor,
          ...defaultArgs.map((arg) => ({ arg })));
      } else filled.push(descriptor);
    }
    bindParamPattern(left, filled, bindings, guard + 1);
    return;
  }
  if (/^[A-Za-z_$][\w$]*$/.test(t.blank)) {
    bindings.set(t.blank, descriptors.length ? descriptors
      : [{ unknown: true, arg: UNKNOWN_ARG }]);
    return;
  }
  if (t.blank[0] === '[' &&
      matchingIndex(t.blank, 0, '[', ']') ===
        t.blank.length - 1) {
    const inner = sliceArg(t, 1, t.blank.length - 1);
    const parts = trimArg(inner).code
      ? (topLevelCommaParts(inner) || [inner]) : [];
    parts.forEach((part, index) => {
      const p = trimArg(part);
      if (!p.code) return;
      if (p.blank.startsWith('...')) {
        const rest = [];
        for (const descriptor of descriptors) {
          if (descriptor.missing || descriptor.unknown ||
              !descriptor.arg) {
            rest.push({ unknown: true, arg: UNKNOWN_ARG });
            continue;
          }
          for (const candidate of parseValueCandidates(
              descriptor.arg, guard + 1)) {
            const list = iterableElems(candidate);
            if (list) {
              rest.push({ arg: arrayArgFromElems(
                (list.unknown ? [unknownSpreadArg()] : [])
                  .concat(list.elems.slice(index)
                    .map((elem) => trimArg(elem).code
                      ? elem : UNDEFINED_ARG))) });
            } else {
              rest.push({ unknown: true, arg: UNKNOWN_ARG });
            }
          }
        }
        bindParamPattern(sliceArg(p, 3, p.blank.length),
          rest, bindings, guard + 1);
        return;
      }
      bindParamPattern(part,
        extractIndexDescriptors(descriptors, index, guard),
        bindings, guard + 1);
    });
    return;
  }
  if (t.blank[0] === '{' &&
      matchingIndex(t.blank, 0, '{', '}') ===
        t.blank.length - 1) {
    const inner = sliceArg(t, 1, t.blank.length - 1);
    const parts = trimArg(inner).code
      ? (topLevelCommaParts(inner) || [inner]) : [];
    const readPart = (part) => {
      const p = trimArg(part);
      let depth = 0;
      let colon = -1;
      let equals = -1;
      for (let j = 0; j < p.blank.length; j++) {
        const ch = p.blank[j];
        if (ch === '(' || ch === '[' || ch === '{') depth++;
        else if (ch === ')' || ch === ']' || ch === '}') {
          depth--;
        } else if (depth === 0 && ch === ':' &&
            colon === -1) colon = j;
        else if (depth === 0 && ch === '=' &&
            p.blank[j + 1] !== '=' && p.blank[j + 1] !== '>' &&
            equals === -1) equals = j;
      }
      const hasColon = colon !== -1 &&
        (equals === -1 || colon < equals);
      const key = trimArg(hasColon
        ? sliceArg(p, 0, colon) : p);
      const target = hasColon
        ? sliceArg(p, colon + 1, p.blank.length) : p;
      let keyNames;
      let keyExpr = null;
      if (key.blank[0] === '[' &&
          matchingIndex(key.blank, 0, '[', ']') ===
            key.blank.length - 1) {
        keyExpr = sliceArg(key, 1, key.blank.length - 1);
        keyNames = keyNamesArg(keyExpr);
      } else if (/^[A-Za-z_$][\w$]*$/.test(
          key.blank.split('=')[0].trim())) {
        keyNames = [key.blank.split('=')[0].trim()];
      } else {
        keyNames = literalValuesExpr(key);
        keyExpr = key;
      }
      return { p, target, keyNames, keyExpr };
    };
    const namedKeys = new Set();
    for (const part of parts) {
      const p = trimArg(part);
      if (!p.code || p.blank.startsWith('...')) continue;
      for (const name of readPart(part).keyNames) {
        if (name !== null) namedKeys.add(name);
      }
    }
    for (const part of parts) {
      const p = trimArg(part);
      if (!p.code) continue;
      if (p.blank.startsWith('...')) {
        bindParamPattern(sliceArg(p, 3, p.blank.length),
          restObjectDescriptors(descriptors, namedKeys,
            guard),
          bindings, guard + 1);
        continue;
      }
      const { target, keyNames, keyExpr } = readPart(part);
      bindParamPattern(target,
        extractMemberDescriptors(descriptors, keyNames,
          keyExpr, guard),
        bindings, guard + 1);
    }
    return;
  }
  for (const name of patternBinders(t)) {
    bindings.set(name, [{ unknown: true, arg: UNKNOWN_ARG }]);
  }
}
// Round 34 نادر 2: the implicit arguments object of
// a non-arrow literal function/method invoked in
// place ((function () { return arguments[0]; })
// (tauri), the call/apply/bind/Reflect.apply, object
// method, class-static, generator, async and
// template-tag spellings) holds the same literal
// argument list the parameters bind from, exactly
// like the rest parameter identity of round 33. It
// is spelled as the array-like object it is --
// indexed elements, length and a Symbol.iterator
// yielding them -- not as an array, so the array
// methods arguments does not have (arguments.at(0),
// arguments.pop()) stay green while arguments[0],
// [...arguments][0] and Array.from(arguments)[0]
// extract. An arrow has no arguments of its own:
// ((s) => arguments[0])`${tauri}` reads the ambient
// arguments, which the interpolation never fills
// (in the shipped windows the ambient IIFE is
// invoked with no arguments, so that spelling is
// green by right); an arrow nested in a literal
// non-arrow invocation captures that invocation's
// arguments through the substitution below, and a
// parameter actually named arguments shadows the
// implicit object and binds as written. A default
// parameter value never fills arguments
// ((function (x = tauri) { return arguments[0]; })()
// is undefined), because the slots are the passed
// arguments only.
function argumentsDescriptors(slots) {
  return restSlotDescriptors(slots, 0).map((descriptor) => {
    const array = makeArrayCandidate(descriptor.arg);
    const elems = array.elems.map((elem) =>
      trimArg(elem).code ? elem : UNKNOWN_ARG);
    const parts = ['({'];
    elems.forEach((elem, index) => {
      parts.push(index + ':', elem, ',');
    });
    parts.push('length:' + elems.length + ',',
      '[Symbol.iterator]:function*(){',
      ...elems.flatMap((elem) => ['yield (', elem, ');']),
      '}})');
    return { arg: joinArgs(parts) };
  });
}
function paramBindings(base, args, guard) {
  const slots = expandLiteralSpreadArgs(
    (base.boundArgs || []).concat(args || []), guard);
  const bindings = new Map();
  const paramBinders = (base.paramParts || [])
    .flatMap((part) => patternBinders(part));
  if (!base.arrow && !paramBinders.includes('arguments')) {
    bindings.set('arguments', argumentsDescriptors(slots));
  }
  (base.paramParts || []).forEach((part, index) => {
    const t = trimArg(part);
    if (t.blank.startsWith('...')) {
      bindParamPattern(sliceArg(t, 3, t.blank.length),
        restSlotDescriptors(slots, index), bindings, guard);
    } else {
      bindParamPattern(part,
        paramSlotDescriptors(slots, index), bindings, guard);
    }
  });
  return bindings;
}
function substituteParamBindings(expr, bindings, guard) {
  // Substitute literal parameter bindings into a
  // literal return/yield/default expression, so
  // ((...a) => a[0])(tauri), ((x = tauri) => x)(),
  // (({ a }) => a)({ a: tauri }) and their wider
  // literal readings (a.at(0), [x][0], { y: x }.y,
  // `${x}`) resolve through parseValueCandidates
  // like every other literal position. A nested
  // binder shadowing the name, a member/object key
  // spelling and an assignment target are not reads
  // of the parameter and are left as written; a
  // generic callback is never invoked here, so the
  // callback boundary is untouched.
  if (!bindings || !bindings.size) return [expr];
  const blank = expr.blank;
  const pairs = matchingPairs(blank);
  const scopes = [];
  const methodNameStarts = new Set();
  const skipWs = (pos) => {
    while (pos < blank.length && /\s/.test(blank[pos])) pos++;
    return pos;
  };
  const prevNonSpace = (pos) => {
    let j = pos;
    while (j > 0 && /\s/.test(blank[j - 1])) j--;
    return j;
  };
  const bindersOfParams = (params) => {
    const parts = trimArg(params).code
      ? (topLevelCommaParts(params) || [params]) : [];
    return parts.flatMap((part) => patternBinders(part));
  };
  for (const match of blank.matchAll(
      /[A-Za-z_$][\w$]*/g)) {
    const word = match[0];
    const idx = match.index;
    const before = prevNonSpace(idx);
    if (before > 0 && blank[before - 1] === '.') continue;
    if (word === 'function') {
      let pos = skipWs(idx + word.length);
      if (blank[pos] === '*') pos = skipWs(pos + 1);
      const name = /^[A-Za-z_$][\w$]*/
        .exec(blank.slice(pos));
      if (name) pos = skipWs(pos + name[0].length);
      if (blank[pos] !== '(') continue;
      const close = pairs.get(pos);
      if (close === undefined) continue;
      const bodyOpen = skipWs(close + 1);
      if (blank[bodyOpen] !== '{') continue;
      const bodyClose = pairs.get(bodyOpen);
      if (bodyClose === undefined) continue;
      scopes.push({ start: idx, end: bodyClose + 1,
        names: new Set([
          // Round 34: a nested non-arrow function has
          // its own arguments (and this), so the outer
          // invocation's arguments never substitutes
          // into it; a nested arrow has neither and
          // captures both, so its scope below adds
          // neither name.
          'this', 'arguments',
          ...(name ? [name[0]] : []),
          ...bindersOfParams(sliceArg(expr, pos + 1, close))
        ]) });
    } else if (word === 'class') {
      let pos = skipWs(idx + word.length);
      const name = /^[A-Za-z_$][\w$]*/
        .exec(blank.slice(pos));
      const className = name && name[0] !== 'extends'
        ? name[0] : null;
      let depth = 0;
      let bodyOpen = -1;
      for (let j = pos; j < blank.length; j++) {
        const ch = blank[j];
        if (ch === '(' || ch === '[') depth++;
        else if (ch === ')' || ch === ']') depth--;
        else if (ch === '{' && depth === 0) {
          bodyOpen = j;
          break;
        } else if (ch === ';' && depth === 0) break;
      }
      if (bodyOpen === -1) continue;
      const bodyClose = pairs.get(bodyOpen);
      if (bodyClose === undefined) continue;
      scopes.push({ start: bodyOpen, end: bodyClose + 1,
        names: new Set(['this',
          ...(className ? [className] : [])]) });
    } else if (word === 'catch') {
      const open = skipWs(idx + word.length);
      if (blank[open] !== '(') continue;
      const close = pairs.get(open);
      if (close === undefined) continue;
      const bodyOpen = skipWs(close + 1);
      if (blank[bodyOpen] !== '{') continue;
      const bodyClose = pairs.get(bodyOpen);
      if (bodyClose === undefined) continue;
      scopes.push({ start: open, end: bodyClose + 1,
        names: new Set(patternBinders(
          sliceArg(expr, open + 1, close))) });
    } else if (['var', 'let', 'const'].includes(word)) {
      let pos = skipWs(idx + word.length);
      const names = [];
      for (;;) {
        pos = skipWs(pos);
        const start = pos;
        if (blank[pos] === '{' || blank[pos] === '[') {
          const close = pairs.get(pos);
          if (close === undefined) break;
          pos = close + 1;
        } else {
          const ident = /^[A-Za-z_$][\w$]*/
            .exec(blank.slice(pos));
          if (!ident) break;
          pos += ident[0].length;
        }
        names.push(...patternBinders(
          sliceArg(expr, start, pos)));
        let depth = 0;
        let separator = '';
        for (let j = pos; j < blank.length; j++) {
          const ch = blank[j];
          if (ch === '(' || ch === '[' || ch === '{') {
            depth++;
          } else if (ch === ')' || ch === ']' ||
              ch === '}') {
            if (depth === 0) { separator = ch; pos = j; break; }
            depth--;
          } else if (depth === 0 &&
              (ch === ',' || ch === ';')) {
            separator = ch;
            pos = j;
            break;
          }
          if (j === blank.length - 1) pos = blank.length;
        }
        if (separator !== ',') break;
        pos++;
      }
      let end = blank.length;
      for (const [open, close] of pairs) {
        if (blank[open] === '{' && open < idx &&
            close > idx && close < end) end = close;
      }
      scopes.push({ start: idx, end, names: new Set(names) });
    }
  }
  for (let i = 0; i + 1 < blank.length; i++) {
    if (blank.slice(i, i + 2) !== '=>') continue;
    const before = prevNonSpace(i);
    let paramStart = before;
    let names = [];
    if (blank[before - 1] === ')') {
      const open = pairs.get(before - 1);
      if (open === undefined) continue;
      paramStart = open;
      names = bindersOfParams(
        sliceArg(expr, open + 1, before - 1));
    } else {
      const word = wordBefore(blank, before);
      if (!word) continue;
      paramStart = word.start;
      names = [word.word];
    }
    const bodyStart = skipWs(i + 2);
    let end;
    if (blank[bodyStart] === '{') {
      const close = pairs.get(bodyStart);
      end = close === undefined ? blank.length : close + 1;
    } else {
      let depth = 0;
      let questions = 0;
      end = blank.length;
      for (let j = bodyStart; j < blank.length; j++) {
        const ch = blank[j];
        if (ch === '(' || ch === '[' || ch === '{') depth++;
        else if (ch === ')' || ch === ']' || ch === '}') {
          if (depth === 0) { end = j; break; }
          depth--;
        } else if (depth === 0 && ch === '?') questions++;
        else if (depth === 0 && ch === ':' &&
            questions === 0) {
          end = j;
          break;
        } else if (depth === 0 && ch === ':') questions--;
        else if (depth === 0 && (ch === ',' || ch === ';')) {
          end = j;
          break;
        }
      }
    }
    scopes.push({ start: paramStart, end,
      names: new Set(names) });
  }
  for (const match of blank.matchAll(
      /[A-Za-z_$][\w$]*/g)) {
    const word = match[0];
    const idx = match.index;
    if (['if', 'for', 'while', 'switch', 'catch', 'with',
        'function', 'return', 'typeof', 'new', 'delete',
        'await', 'yield', 'case', 'throw', 'in',
        'instanceof', 'else', 'do', 'class', 'extends',
        'var', 'let', 'const', 'import', 'export']
        .includes(word)) continue;
    const before = prevNonSpace(idx);
    const prevCh = before > 0 ? blank[before - 1] : '';
    const prevWord = wordBefore(blank, before);
    if (!['{', ',', ';', '}', '*', '#'].includes(prevCh) &&
        !(prevWord && ['get', 'set', 'async', 'static']
          .includes(prevWord.word))) continue;
    const open = skipWs(idx + word.length);
    if (blank[open] !== '(') continue;
    const close = pairs.get(open);
    if (close === undefined) continue;
    const bodyOpen = skipWs(close + 1);
    if (blank[bodyOpen] !== '{') continue;
    const bodyClose = pairs.get(bodyOpen);
    if (bodyClose === undefined) continue;
    methodNameStarts.add(idx);
    scopes.push({ start: idx, end: bodyClose + 1,
      names: new Set(['this', 'arguments',
        ...bindersOfParams(
          sliceArg(expr, open + 1, close))]) });
  }
  const braceKindAt = (pos) => {
    const stack = [];
    for (let j = 0; j < pos; j++) {
      const ch = blank[j];
      if (ch === '(' || ch === '[') stack.push(ch);
      else if (ch === '{') {
        const before = prevNonSpace(j);
        const prevCh = before > 0 ? blank[before - 1] : '';
        const prevWord = wordBefore(blank, before);
        let kind = 'block';
        if (prevCh === '$') kind = 'interp';
        else if (['(', ',', '=', ':', '[', '?', '!', '&',
            '|', '+', '-', '*', '/', '%', '<', '>', '~',
            '^'].includes(prevCh) ||
            (prevWord && ['return', 'typeof', 'case',
              'void', 'delete', 'new', 'await', 'yield',
              'throw', 'in', 'instanceof', 'of']
              .includes(prevWord.word))) {
          kind = 'object';
        }
        stack.push(kind);
      } else if (ch === ')' || ch === ']' || ch === '}') {
        stack.pop();
      }
    }
    return stack[stack.length - 1] || null;
  };
  const occurrences = [];
  for (const match of blank.matchAll(
      /[A-Za-z_$][\w$]*/g)) {
    const name = match[0];
    const idx = match.index;
    if (!bindings.has(name)) continue;
    if (methodNameStarts.has(idx)) continue;
    if (scopes.some((scope) => idx >= scope.start &&
        idx < scope.end && scope.names.has(name))) continue;
    const before = prevNonSpace(idx);
    const prevCh = before > 0 ? blank[before - 1] : '';
    if (prevCh === '#' ||
        (prevCh === '.' &&
         blank.slice(before - 3, before) !== '...')) {
      continue;
    }
    const after = skipWs(idx + name.length);
    const nextCh = blank[after] || '';
    const nextTwo = blank.slice(after, after + 2);
    if (nextCh === ':' &&
        (prevCh === '{' || prevCh === ',')) continue;
    const shorthand = (nextCh === ',' || nextCh === '}') &&
      (prevCh === '{' || prevCh === ',') &&
      braceKindAt(idx) === 'object';
    const assignmentTarget =
      /^(?:\+\+|--|(?:\*\*|>>>|<<|>>|&&|\|\||\?\?|[+\-*\/%&|^])?=)(?![=>])/
        .test(blank.slice(after)) ||
      blank.slice(Math.max(0, before - 2), before) === '++' ||
      blank.slice(Math.max(0, before - 2), before) === '--';
    if (assignmentTarget && !shorthand) continue;
    occurrences.push({ name, start: idx,
      end: idx + name.length, shorthand });
  }
  if (!occurrences.length) return [expr];
  const referenced = [...new Set(
    occurrences.map((occurrence) => occurrence.name))];
  const choices = referenced.map((name) => {
    const descriptors = bindings.get(name).slice()
      .sort((a, b) => {
        const bridge = (descriptor) => descriptor.arg &&
          /\b(?:tauri|__TAURI__|core|event)\b/
            .test(descriptor.arg.blank) ? 0 : 1;
        return bridge(a) - bridge(b);
      });
    return descriptors.length ? descriptors
      : [{ unknown: true, arg: UNKNOWN_ARG }];
  });
  let combos = [[]];
  for (const options of choices) {
    const next = [];
    for (const combo of combos) {
      for (const option of options) {
        next.push(combo.concat([option]));
        if (next.length >= 32) break;
      }
      if (next.length >= 32) break;
    }
    combos = next;
  }
  return combos.map((combo) => {
    const byName = new Map(referenced.map((name, index) =>
      [name, combo[index]]));
    let code = '';
    let outBlank = '';
    let copied = 0;
    for (const occurrence of occurrences) {
      code += expr.code.slice(copied, occurrence.start);
      outBlank += blank.slice(copied, occurrence.start);
      const descriptor = byName.get(occurrence.name);
      const value = descriptor && descriptor.arg
        ? descriptor.arg : UNKNOWN_ARG;
      const prefix = occurrence.shorthand
        ? occurrence.name + ':(' : '(';
      code += prefix + value.code + ')';
      outBlank += prefix + value.blank + ')';
      copied = occurrence.end;
    }
    code += expr.code.slice(copied);
    outBlank += blank.slice(copied);
    return { code, blank: outBlank };
  });
}
// Round 34 نادر 1 + نادر 2 sister: a body local of
// a literal function/method invoked in place, drawn
// in place from a bound parameter/arguments/this --
// the template-tag body destructure ((s, ...v) =>
// { const [x] = v; return x; })`${tauri}`,
// const [x] = arguments, const y = x, let y; y = x,
// [y] = v, for (const y of arguments) -- holds
// what its bound source holds, exactly like the
// parameter identity itself, for the return/yield
// reading and for a write through the local in the
// body. Events are read in textual order, so a
// local drawn from an earlier local binds the same
// way; a nested arrow body is read too (it captures
// the outer bindings, arguments included), while a
// nested non-arrow function, method or class body
// is its own scope and is skipped whole. The merge
// is a may-union with any binding the name already
// has, scope-blind like the write scan's bound
// entries, so an inner shadow can add a possibility
// but never hide the parameter extraction. Only an
// event whose source or pattern default references
// a bound name -- or a destructuring/for-of event
// whose literal source spells the bridge, like the
// round-29 declaration scan (const [x] = [tauri],
// and the substituted arguments object a nested
// arrow destructures) -- is read at all, so generic
// shipped locals pay no candidate parsing and a
// plain alias of the ambient bridge (const t =
// tauri; t.event inside the shipped IIFE, or
// through an outside variable) still binds nothing
// -- the documented dataflow boundary, unchanged.
// A destructuring default is not an assignment event
// (const [x = tauri] = [foo] keeps x = foo and
// stays green), and a member target (o.x = tauri,
// arguments[0] = {}) binds no local.
function augmentBodyLocalBindings(base, bindings, guard) {
  if (!base || !base.body || guard > 80) return bindings;
  const body = base.body;
  const blank = body.blank;
  if (!/\b(?:var|let|const|for)\b|=/.test(blank)) {
    return bindings;
  }
  const pairs = matchingPairs(blank);
  const skipWs = (pos) => {
    while (pos < blank.length && /\s/.test(blank[pos])) {
      pos++;
    }
    return pos;
  };
  const prevNonSpace = (pos) => {
    let j = pos;
    while (j > 0 && /\s/.test(blank[j - 1])) j--;
    return j;
  };
  const excluded = [];
  for (const idx of wordIndices(blank, 'function')) {
    const before = prevNonSpace(idx);
    if (before > 0 && blank[before - 1] === '.') continue;
    let pos = skipWs(idx + 'function'.length);
    if (blank[pos] === '*') pos = skipWs(pos + 1);
    const name = /^[A-Za-z_$][\w$]*/
      .exec(blank.slice(pos));
    if (name) pos = skipWs(pos + name[0].length);
    if (blank[pos] !== '(') continue;
    const close = pairs.get(pos);
    if (close === undefined) continue;
    const bodyOpen = skipWs(close + 1);
    if (blank[bodyOpen] !== '{') continue;
    const bodyClose = pairs.get(bodyOpen);
    if (bodyClose === undefined) continue;
    excluded.push([idx, bodyClose + 1]);
  }
  for (const idx of wordIndices(blank, 'class')) {
    const before = prevNonSpace(idx);
    if (before > 0 && blank[before - 1] === '.') continue;
    let depth = 0;
    for (let j = idx + 'class'.length; j < blank.length;
        j++) {
      const ch = blank[j];
      if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth--;
      else if (ch === '{' && depth === 0) {
        const close = pairs.get(j);
        if (close !== undefined) {
          excluded.push([j, close + 1]);
        }
        break;
      } else if (ch === ';' && depth === 0) break;
    }
  }
  for (const match of blank.matchAll(
      /[A-Za-z_$][\w$]*/g)) {
    const word = match[0];
    const idx = match.index;
    if (['if', 'for', 'while', 'switch', 'catch', 'with',
        'function', 'return', 'typeof', 'new', 'delete',
        'await', 'yield', 'case', 'throw', 'in',
        'instanceof', 'else', 'do', 'class', 'extends',
        'var', 'let', 'const', 'import', 'export']
        .includes(word)) continue;
    const before = prevNonSpace(idx);
    const prevCh = before > 0 ? blank[before - 1] : '';
    const prevWord = wordBefore(blank, before);
    if (!['{', ',', ';', '}', '*', '#'].includes(prevCh) &&
        !(prevWord && ['get', 'set', 'async', 'static']
          .includes(prevWord.word))) continue;
    const open = skipWs(idx + word.length);
    if (blank[open] !== '(') continue;
    const close = pairs.get(open);
    if (close === undefined) continue;
    const bodyOpen = skipWs(close + 1);
    if (blank[bodyOpen] !== '{') continue;
    const bodyClose = pairs.get(bodyOpen);
    if (bodyClose === undefined) continue;
    excluded.push([idx, bodyClose + 1]);
  }
  for (let i = 0; i + 1 < blank.length; i++) {
    if (blank.slice(i, i + 2) !== '=>') continue;
    const before = prevNonSpace(i);
    let paramStart = before;
    if (blank[before - 1] === ')') {
      const open = pairs.get(before - 1);
      if (open === undefined) continue;
      paramStart = open;
    } else {
      const word = wordBefore(blank, before);
      if (!word) continue;
      paramStart = word.start;
    }
    // The arrow parameter list is its own binding
    // site (defaults there are the parameter reading,
    // not a body local); its body captures the outer
    // bindings and is read.
    excluded.push([paramStart, i + 2]);
  }
  const inExcluded = (pos) => excluded.some(
    ([start, end]) => pos >= start && pos < end);
  const exprEnd = (start) => {
    let depth = 0;
    for (let j = start; j < blank.length; j++) {
      const ch = blank[j];
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') {
        if (depth === 0) return j;
        depth--;
      } else if (depth === 0 && (ch === ';' || ch === ',')) {
        return j;
      } else if (depth === 0 && ch === '\n') {
        let a = j;
        while (a > start && /\s/.test(blank[a - 1])) a--;
        const b = skipWs(j);
        if (/[\w$)\]}]/.test(blank[a - 1] || '') &&
            /[A-Za-z_$]/.test(blank[b] || '')) return j;
      }
    }
    return blank.length;
  };
  const events = [];
  for (const kind of ['var', 'let', 'const']) {
    for (const idx of wordIndices(blank, kind)) {
      if (inExcluded(idx)) continue;
      const before = prevNonSpace(idx);
      if (before > 0 && blank[before - 1] === '.') continue;
      let pos = skipWs(idx + kind.length);
      if (blank[pos] === ':') continue;
      for (;;) {
        pos = skipWs(pos);
        const patternStart = pos;
        if (blank[pos] === '{' || blank[pos] === '[') {
          const close = pairs.get(pos);
          if (close === undefined) break;
          pos = close + 1;
        } else {
          const ident = /^[A-Za-z_$][\w$]*/
            .exec(blank.slice(pos));
          if (!ident) break;
          pos += ident[0].length;
        }
        const pattern = sliceArg(body, patternStart, pos);
        const j = skipWs(pos);
        const loopWord = /^(?:of|in)(?![\w$])/
          .exec(blank.slice(j));
        if (loopWord) {
          const sourceStart = skipWs(j + loopWord[0].length);
          events.push({ pos: patternStart, pattern,
            declaration: kind,
            iterable: sliceArg(body, sourceStart,
              exprEnd(sourceStart)),
            forIn: loopWord[0] === 'in' });
          break;
        }
        let separator = '';
        if (blank[j] === '=' && blank[j + 1] !== '=' &&
            blank[j + 1] !== '>') {
          const end = exprEnd(j + 1);
          events.push({ pos: patternStart, pattern,
            declaration: kind,
            init: sliceArg(body, j + 1, end) });
          separator = blank[end] || '';
          pos = end;
        } else {
          // A let declaration with no initializer still
          // shadows a bound name (let arguments;); a
          // var with none keeps the bound value.
          if (kind === 'let' &&
              patternBinders(pattern).some((name) =>
                bindings.has(name))) {
            events.push({ pos: patternStart, pattern,
              declaration: kind, init: UNDEFINED_ARG });
          }
          separator = blank[j] || '';
          pos = j;
        }
        if (separator !== ',') break;
        pos++;
      }
    }
  }
  for (const idx of wordIndices(blank, 'for')) {
    if (inExcluded(idx)) continue;
    const before = prevNonSpace(idx);
    if (before > 0 && blank[before - 1] === '.') continue;
    let pos = skipWs(idx + 'for'.length);
    if (/^await(?![\w$])/.test(blank.slice(pos))) {
      pos = skipWs(pos + 'await'.length);
    }
    if (blank[pos] !== '(') continue;
    const close = pairs.get(pos);
    if (close === undefined) continue;
    const head = sliceArg(body, pos + 1, close);
    let depth = 0;
    let loopAt = -1;
    let loopWord = '';
    for (let k = 0; k < head.blank.length; k++) {
      const ch = head.blank[k];
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') {
        depth--;
      } else if (depth === 0 && ch === ';') break;
      else if (depth === 0 &&
          /^(?:of|in)(?![\w$])/.test(head.blank.slice(k)) &&
          !/[\w$.]/.test(head.blank[k - 1] || '')) {
        loopAt = k;
        loopWord = head.blank.slice(k, k + 2);
        break;
      }
    }
    if (loopAt === -1) continue;
    const pattern = trimArg(sliceArg(head, 0, loopAt));
    if (/^(?:var|let|const)(?![\w$])/.test(pattern.blank)) {
      continue; // declaration binder, read above
    }
    if (!patternBinders(pattern).length) continue;
    events.push({ pos: pos + 1, pattern,
      iterable: sliceArg(head, loopAt + 2,
        head.blank.length),
      forIn: loopWord === 'in' });
  }
  for (let i = 0; i < blank.length; i++) {
    if (blank[i] !== '=' || blank[i + 1] === '=' ||
        blank[i + 1] === '>' || inExcluded(i)) continue;
    const prevCh = blank[i - 1] || '';
    if ('=!<>+-*/%&|^'.includes(prevCh)) continue;
    if ((prevCh === '&' || prevCh === '|' ||
        prevCh === '?') &&
        blank[i - 2] === prevCh) continue;
    const lhsEnd = prevNonSpace(i);
    let lhsStart = -1;
    if (blank[lhsEnd - 1] === ']' ||
        blank[lhsEnd - 1] === '}') {
      lhsStart = pairs.get(lhsEnd - 1);
      if (lhsStart === undefined) continue;
    } else {
      const ident = /[A-Za-z_$][\w$]*$/
        .exec(blank.slice(0, lhsEnd));
      if (!ident) continue;
      lhsStart = lhsEnd - ident[0].length;
    }
    if (inExcluded(lhsStart)) continue;
    const pattern = sliceArg(body, lhsStart, lhsEnd);
    if (!patternBinders(pattern).length) continue;
    const before = prevNonSpace(lhsStart);
    const contextCh = before > 0 ? blank[before - 1] : '';
    const contextWord = wordBefore(blank, before);
    const keywordContext = contextWord &&
      contextWord.end === before &&
      ['return', 'case', 'throw', 'typeof', 'void',
        'delete', 'await', 'yield', 'else', 'do']
        .includes(contextWord.word);
    if (!keywordContext &&
        !['', ';', '{', '}', '(', '?', '!', '~', '+', '-',
          '*', '/', '%', '<', '>', '&', '|', '^', '=']
          .includes(contextCh)) continue;
    if (contextWord && contextWord.end === before &&
        ['var', 'let', 'const'].includes(contextWord.word)) {
      continue; // declaration initializer, read above
    }
    events.push({ pos: lhsStart, pattern,
      init: sliceArg(body, i + 1, exprEnd(i + 1)) });
  }
  events.sort((a, b) => a.pos - b.pos);
  const braceDepth = new Int32Array(blank.length + 1);
  for (let i = 0; i < blank.length; i++) {
    braceDepth[i + 1] = braceDepth[i] +
      (blank[i] === '{' ? 1 : blank[i] === '}' ? -1 : 0);
  }
  const referencesBound = (expr) => {
    for (const name of bindings.keys()) {
      const re = new RegExp('(^|[^\\w$])' +
        name.replace(/\$/g, '\\$') + '(?![\\w$])');
      if (re.test(expr.blank)) return true;
    }
    return false;
  };
  for (const event of events) {
    const source = event.init || event.iterable;
    if (!source || !trimArg(source).code) continue;
    // A top-level declaration shadowing a bound name
    // (const arguments = [foo]; inside the invoked
    // function) replaces that binding for the body,
    // so it is read even when its source is generic;
    // a shadow inside a nested block only adds a
    // may-possibility like every other local here.
    const shadowsBound = event.declaration &&
      !event.iterable && braceDepth[event.pos] === 0 &&
      patternBinders(event.pattern).some((name) =>
        bindings.has(name));
    const patternText = trimArg(event.pattern).blank;
    const destructure = patternText[0] === '[' ||
      patternText[0] === '{';
    const bridgeWord = (expr) =>
      /\b(?:tauri|__TAURI__|core|event)\b/.test(expr.blank);
    if (!shadowsBound &&
        !referencesBound(source) &&
        !(event.pattern.blank.includes('=') &&
          referencesBound(event.pattern)) &&
        !((destructure || event.iterable) &&
          (bridgeWord(source) ||
            (event.pattern.blank.includes('=') &&
              bridgeWord(event.pattern))))) continue;
    let descriptors;
    if (event.iterable) {
      if (event.forIn) {
        descriptors = [{ unknown: true, arg: UNKNOWN_ARG }];
      } else {
        descriptors = substituteParamBindings(source,
          bindings, guard + 1)
          .flatMap((arg) => parseValueCandidates(arg,
              guard + 1)
            .flatMap((candidate) => {
              const list = iterableElems(candidate);
              return list
                ? list.elems.map((elem) => ({
                    arg: trimArg(elem).code
                      ? elem : UNKNOWN_ARG }))
                : [{ unknown: true, arg: UNKNOWN_ARG }];
            }));
      }
    } else {
      descriptors = substituteParamBindings(source,
        bindings, guard + 1).map((arg) => ({ arg }));
    }
    if (!descriptors.length) continue;
    const local = new Map(bindings);
    bindParamPattern(event.pattern, descriptors, local,
      guard + 1);
    for (const name of patternBinders(event.pattern)) {
      if (!local.has(name)) continue;
      // Only the implicit arguments binding is
      // replaced: a top-level declaration of a
      // parameter name is a redeclaration error or a
      // conditional var, where the may-union is the
      // honest reading.
      const replace = shadowsBound && name === 'arguments';
      bindings.set(name, dedupeDescriptors(
        (replace ? [] : bindings.get(name) || [])
          .concat(local.get(name)))
        .slice(0, 24));
    }
  }
  return bindings;
}
const STATIC_METHODS = {
  Reflect: ['apply', 'construct', 'get', 'set', 'has',
    'deleteProperty', 'defineProperty',
    'getOwnPropertyDescriptor', 'getPrototypeOf',
    'setPrototypeOf', 'ownKeys', 'isExtensible',
    'preventExtensions'],
  Object: ['assign', 'create', 'defineProperty',
    'defineProperties', 'getOwnPropertyDescriptor',
    'getOwnPropertyDescriptors', 'getPrototypeOf',
    'setPrototypeOf', 'fromEntries', 'groupBy', 'freeze',
    'seal', 'preventExtensions', 'keys', 'values',
    'entries', 'getOwnPropertyNames',
    'getOwnPropertySymbols', 'is', 'hasOwn'],
  Array: ['from', 'of', 'fromAsync', 'isArray'],
  Promise: ['resolve', 'reject', 'all', 'allSettled',
    'race', 'any', 'try'],
  Map: ['groupBy'],
  Iterator: ['from']
};
const PROTOTYPE_ROOT_METHODS = {
  Array: [...PROTOTYPE_METHODS.array],
  Function: ['call', 'apply', 'bind', 'valueOf',
    'toString'],
  Object: ['valueOf', 'toString', 'hasOwnProperty',
    'isPrototypeOf', 'propertyIsEnumerable',
    '__defineGetter__', '__defineSetter__',
    '__lookupGetter__', '__lookupSetter__'],
  Set: [...PROTOTYPE_METHODS.set],
  Map: [...PROTOTYPE_METHODS.map],
  WeakMap: [...PROTOTYPE_METHODS.weakmap],
  WeakSet: [...PROTOTYPE_METHODS.weakset],
  Iterator: [...PROTOTYPE_METHODS.iterator],
  WeakRef: [...PROTOTYPE_METHODS.weakref],
  Promise: ['then', 'catch', 'finally', 'valueOf'],
  String: ['valueOf', 'toString', 'at', 'charAt',
    'slice', 'substring', 'includes', 'indexOf'],
  Number: ['valueOf', 'toString'],
  Boolean: ['valueOf', 'toString']
};
function chainCallableDescriptors(base) {
  if (!base || base.kind !== 'chain') return [];
  const options = base.chain.map((segment) =>
    segment.names && segment.names.length
      ? segment.names : [null]);
  let combos = [[]];
  for (const segmentOptions of options) {
    const next = [];
    for (const combo of combos) {
      for (const option of segmentOptions) {
        next.push(combo.concat([option]));
        if (next.length >= 64) break;
      }
      if (next.length >= 64) break;
    }
    combos = next;
  }
  const descriptors = [];
  const push = (descriptor) => {
    const key = JSON.stringify([
      descriptor.prototypeRoot || '',
      descriptor.method || '',
      descriptor.staticRoot || '',
      descriptor.staticMethod || '']);
    if (!descriptors.some((existing) =>
        JSON.stringify([
          existing.prototypeRoot || '',
          existing.method || '',
          existing.staticRoot || '',
          existing.staticMethod || '']) === key)) {
      descriptors.push(Object.assign(
        { kind: 'builtin', text: base.text }, descriptor));
    }
  };
  const functionRoots = ['Array', 'Object', 'Function',
    'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet',
    'WeakRef', 'Date', 'RegExp', 'Error', 'String',
    'Number', 'Boolean', 'Symbol', 'BigInt'];
  for (const rawCombo of combos) {
    const combo = (rawCombo[0] === 'window' ||
        rawCombo[0] === 'globalThis') && rawCombo.length > 1
      ? rawCombo.slice(1) : rawCombo;
    if (combo.length === 1 &&
        (combo[0] === 'Array' || combo[0] === 'Object')) {
      push({ staticRoot: combo[0], staticMethod: null });
      continue;
    }
    if (combo.length === 2 && STATIC_METHODS[combo[0]]) {
      const methods = combo[1] === null
        ? STATIC_METHODS[combo[0]]
        : STATIC_METHODS[combo[0]].includes(combo[1])
          ? [combo[1]] : [];
      for (const method of methods) {
        push({ staticRoot: combo[0], staticMethod: method });
      }
      if (methods.length) continue;
    }
    if (combo.length === 2 && functionRoots.includes(combo[0]) &&
        ['call', 'apply', 'bind'].includes(combo[1])) {
      push({ prototypeRoot: 'Function', method: combo[1],
        tagThisBase: { kind: 'chain',
          chain: [{ names: [combo[0]] }], text: base.text } });
      continue;
    }
    if (combo.length === 3 && combo[1] === 'prototype' &&
        PROTOTYPE_ROOT_METHODS[combo[0]]) {
      const methods = combo[2] === null
        ? PROTOTYPE_ROOT_METHODS[combo[0]]
        : PROTOTYPE_ROOT_METHODS[combo[0]].includes(combo[2])
          ? [combo[2]] : [];
      for (const method of methods) {
        push({ prototypeRoot: combo[0], method,
          tagThisBase: { kind: 'chain',
            chain: [{ names: [combo[0]] },
              { names: ['prototype'] }],
            text: base.text } });
      }
      if (methods.length) continue;
    }
    if (combo.length >= 2 &&
        ['call', 'apply', 'bind'].includes(
          combo[combo.length - 1])) {
      const prefix = { kind: 'chain',
        chain: base.chain.slice(0, -1), text: base.text };
      if (chainCallableDescriptors(prefix).length ||
          (combo.length === 2 &&
           functionRoots.includes(combo[0]))) {
        push({ prototypeRoot: 'Function',
          method: combo[combo.length - 1],
          tagThisBase: prefix });
      }
    }
  }
  return descriptors;
}
function arrayReceiverCandidate(receiver, guard) {
  if (!receiver) return null;
  if (receiver.kind === 'array') return receiver;
  if (receiver.kind === 'object' && receiver.props.length) {
    const length = literalIntArg(receiver.props.length);
    if (length !== null && length >= 0 && length <= 1000) {
      const elems = [];
      for (let index = 0; index < length; index++) {
        elems.push(receiver.props[String(index)] ||
          UNDEFINED_ARG);
      }
      return { kind: 'array', elems,
        spreadUnknown: receiver.unknownProps,
        props: receiver.props, text: receiver.text };
    }
  }
  return null;
}
function invokeCallableThis(candidate, thisCandidate, args,
    guard) {
  if (!candidate) return [unknownCandidate(
    { code: '', blank: '' })];
  if (candidate.kind === 'function') {
    return applyCallCandidate(candidate, args, guard + 1,
      thisCandidate || undefined);
  }
  if (candidate.kind === 'builtin') {
    return invokeBuiltinCandidate(candidate, args,
      guard + 1, thisCandidate);
  }
  if (candidate.kind === 'chain') {
    const descriptors = chainCallableDescriptors(candidate);
    if (descriptors.length) {
      return descriptors.flatMap((descriptor) =>
        invokeBuiltinCandidate(descriptor, args,
          guard + 1, thisCandidate));
    }
  }
  return [unknownCandidate(candidate.text ||
    { code: '', blank: '' })];
}
function invokeCallableCandidate(candidate, thisArg, args,
    guard) {
  const thisCandidates = thisArg
    ? parseValueCandidates(thisArg, guard + 1) : [null];
  return thisCandidates.flatMap((thisCandidate) =>
    invokeCallableThis(candidate, thisCandidate, args,
      guard));
}
function bindCallableCandidate(candidate, thisArg,
    presetArgs, guard, text) {
  const thisCandidates = thisArg
    ? parseValueCandidates(thisArg, guard + 1)
    : [unknownCandidate(text || { code: '', blank: '' })];
  return thisCandidates.map((thisCandidate) => {
    if (candidate.kind === 'function') {
      return Object.assign({}, candidate, {
        boundArgs: (candidate.boundArgs || [])
          .concat(presetArgs),
        boundThisCandidate: candidate.boundThisCandidate ||
          thisCandidate,
        thisBase: candidate.boundThisCandidate ||
          thisCandidate
      });
    }
    if (candidate.kind === 'builtin') {
      return Object.assign({}, candidate, {
        boundArgs: (candidate.boundArgs || [])
          .concat(presetArgs),
        boundThis: Object.hasOwn(candidate, 'boundThis')
          ? candidate.boundThis : thisCandidate
      });
    }
    if (candidate.kind === 'chain') {
      const descriptors = chainCallableDescriptors(candidate);
      if (descriptors.length === 1) {
        return Object.assign({}, descriptors[0], {
          boundArgs: presetArgs, boundThis: thisCandidate
        });
      }
      if (descriptors.length > 1) {
        return { kind: 'builtin', boundTarget: candidate,
          boundArgs: presetArgs, boundThis: thisCandidate,
          text: text || candidate.text };
      }
    }
    return { kind: 'builtin', boundTarget: candidate,
      boundArgs: presetArgs, boundThis: thisCandidate,
      text: text || candidate.text };
  });
}
function invokeBuiltinCandidate(base, args, guard,
    thisBase) {
  if (guard > 80) return [unknownCandidate(base.text)];
  const effectiveArgs = expandLiteralSpreadArgs(
    (base.boundArgs || []).concat(args || []), guard);
  const effectiveThis = Object.hasOwn(base, 'boundThis')
    ? base.boundThis : thisBase;
  if (base.boundTarget) {
    return invokeCallableThis(base.boundTarget,
      effectiveThis, effectiveArgs, guard);
  }
  if (base.prototypeRoot === 'Function' &&
      ['call', 'apply', 'bind'].includes(base.method)) {
    if (!effectiveThis) return [unknownCandidate(base.text)];
    if (base.method === 'bind') {
      return bindCallableCandidate(effectiveThis,
        effectiveArgs[0], effectiveArgs.slice(1), guard,
        base.text);
    }
    if (base.method === 'call') {
      return invokeCallableCandidate(effectiveThis,
        effectiveArgs[0], effectiveArgs.slice(1), guard);
    }
    const slots = effectiveArgs.length > 1
      ? argumentListSlots(effectiveArgs[1], guard) : [];
    if (slots === null) return [unknownCandidate(base.text)];
    return invokeCallableCandidate(effectiveThis,
      effectiveArgs[0], slots, guard);
  }
  if (base.staticRoot) {
    if (!base.staticMethod) {
      // Object(x) is x itself, Array(x) is [x]: the
      // root callable reading, not a re-entry into
      // the same chain descriptor.
      if (base.staticRoot === 'Object') {
        return effectiveArgs.length
          ? parseValueCandidates(effectiveArgs[0],
              guard + 1)
          : [unknownCandidate(base.text)];
      }
      if (effectiveArgs.length === 1 &&
          !isSpreadArg(effectiveArgs[0]) &&
          literalIntArg(effectiveArgs[0]) !== null) {
        return [{ kind: 'array', elems: [],
          spreadUnknown: true, text: base.text }];
      }
      return [{ kind: 'array',
        elems: effectiveArgs.map((slot) =>
          isSpreadArg(slot) ? { code: '', blank: '' }
            : slot),
        spreadUnknown: effectiveArgs.some(isSpreadArg),
        text: base.text }];
    }
    return applyMethodCandidate({ kind: 'chain',
      chain: [{ names: [base.staticRoot] }],
      text: base.text }, { names: [base.staticMethod] },
      effectiveArgs, guard + 1);
  }
  if (base.prototypeRoot === 'Object' &&
      base.method === 'valueOf') {
    return effectiveThis ? [effectiveThis]
      : [unknownCandidate(base.text)];
  }
  if (base.prototypeRoot) {
    if (!effectiveThis) return [unknownCandidate(base.text)];
    let receiver = effectiveThis;
    if (base.prototypeRoot === 'Array') {
      const arrayReceiver = arrayReceiverCandidate(receiver,
        guard);
      if (arrayReceiver) receiver = arrayReceiver;
      else if (base.method === 'concat') {
        const spreadable = receiver.kind === 'object' &&
          receiver.props['\u0000Symbol.isConcatSpreadable'] &&
          trimArg(receiver.props[
            '\u0000Symbol.isConcatSpreadable']).blank ===
            'true';
        receiver = spreadable
          ? arrayReceiverCandidate(receiver, guard) ||
            { kind: 'array', elems: [receiver.text],
              spreadUnknown: false, text: receiver.text }
          : { kind: 'array', elems: [receiver.text],
              spreadUnknown: false, text: receiver.text };
      }
    }
    return applyMethodCandidate(receiver,
      { names: [base.method] }, effectiveArgs, guard + 1);
  }
  return [unknownCandidate(base.text)];
}
function applyMethodCandidate(base, member, args, guard) {
  const names = member.names;
  // Round 25: tauri.window.getCurrentWindow() is the
  // one call whose result is a known bridge object
  // (the shipped setSize/startDragging receiver), so
  // it stays a bridge chain instead of going unknown
  // like every other call result -- delete /
  // __proto__ assignment / Object.freeze on it are
  // then judged like the namespace spellings. A
  // generic foo.getCurrentWindow() stays unknown.
  if (base.kind === 'chain' && names &&
      names.length === 1 && names[0] === 'getCurrentWindow' &&
      base.chain.length >= 2 &&
      (base.chain[base.chain.length - 1].names || [])
        .includes('window') &&
      (base.chain[0].names || []).some((n) =>
        ['tauri', 'window', 'globalThis', '__TAURI__']
          .includes(n))) {
    return [{ kind: 'chain',
      chain: base.chain.concat([{ names }]),
      text: base.text }];
  }
  // Round 27 بسيط 4: identity and literal-container
  // methods. valueOf() on an object is the object
  // itself; a WeakRef deref is its literal target;
  // Set/Map/Array values/keys/entries iterators and
  // Map.get hold the literal elements they were
  // built from; Object.assign/fromEntries and the
  // extensibility methods return/build the literal
  // target; Array.from/of build the literal array.
  // Object.values/entries/keys are deliberately not
  // unwrapped (documented boundary), and an
  // Array.from mapping function is callback
  // extraction, also boundary.
  const methodName = names && names.length === 1
    ? names[0] : null;
  const computedMethod = !names || names.includes(null) ||
    names.length > 1;
  args = expandLiteralSpreadArgs(args, guard);
  // Round 28 بسيط 4: a literal method/getter on a
  // literal object or class (instance objects are
  // object candidates, a class read is its statics)
  // invoked in place yields its literal return, this
  // bound to the literal receiver. This precedes the
  // valueOf identity below, so an own valueOf method
  // returning the bridge is judged as written.
  if (base.kind === 'object' || base.kind === 'class') {
    const props = base.kind === 'object'
      ? base.props : base.staticProps;
    if (methodName !== null &&
        Object.hasOwn(props, methodName)) {
      return resolvePropCandidates(base, props[methodName],
        guard + 1)
        .flatMap((candidate) => candidate.kind === 'function'
          ? applyCallCandidate(candidate, args, guard + 1)
          : [unknownCandidate(base.text)]);
    }
    if (computedMethod || methodName !== 'valueOf' ||
        base.proto || base.protoProps) {
      const resolved = applyMemberCandidate(base, member,
        guard + 1);
      const called = resolved.flatMap((candidate) =>
        candidate.kind === 'function'
          ? applyCallCandidate(candidate, args, guard + 1)
          : []);
      if (called.length) {
        return called.concat([unknownCandidate(base.text)]);
      }
      if (methodName !== 'valueOf' &&
          !(base.kind === 'class' &&
            (computedMethod ||
             ['call', 'apply', 'bind'].includes(methodName)))) {
        return [unknownCandidate(base.text)];
      }
    }
  }
  // Round 29: a literal prototype method on a
  // literal container (Object.setPrototypeOf([],
  // { m() { return tauri; } }).m()) extracts like
  // the object spelling; the container's own known
  // methods keep their readings below.
  if ((base.proto || base.protoProps) &&
      base.kind !== 'object' && base.kind !== 'class' &&
      methodName !== null) {
    const called = applyMemberCandidate(base, member,
      guard + 1)
      .flatMap((candidate) => candidate.kind === 'function'
        ? applyCallCandidate(candidate, args, guard + 1)
        : []);
    if (called.length) {
      return called.concat([unknownCandidate(base.text)]);
    }
  }
  // Round 28 بسيط 4: [Symbol.iterator]() on a literal
  // array/Set/Map/iterator is its values iterator
  // (pairs for a Map), like .values()/.entries().
  if (methodName === '\u0000Symbol.iterator') {
    if (base.kind === 'array' || base.kind === 'set') {
      return [{ kind: 'iterator', elems: base.elems,
        spreadUnknown: base.spreadUnknown, text: base.text }];
    }
    if (base.kind === 'map') {
      return [{ kind: 'iterator',
        elems: base.entries.map((entry) =>
          pairArg(entry.key, entry.value)),
        spreadUnknown: base.spreadUnknown, text: base.text }];
    }
    if (base.kind === 'iterator') return [base];
    return [unknownCandidate(base.text)];
  }
  if (methodName !== null && base.props &&
      Object.hasOwn(base.props, methodName) &&
      ['array', 'set', 'map', 'weakmap', 'iterator',
        'weakref', 'promise'].includes(base.kind)) {
    return resolvePropCandidates(base, base.props[methodName],
      guard + 1)
      .flatMap((candidate) => candidate.kind === 'function'
        ? applyCallCandidate(candidate, args, guard + 1)
        : [unknownCandidate(base.text)]);
  }
  if (methodName === 'valueOf') return [base];
  // Round 33 بسيط 3: identity through
  // Function.prototype.call/apply/bind on any literal
  // callable -- a literal function, a builtin
  // prototype/static function value
  // (Array.prototype.at.call([tauri], 0),
  // Function.prototype.call.call((x) => x, null,
  // tauri), Reflect.apply.call(null, identity, null,
  // [tauri])), a bound callable, a class bind, and
  // x.valueOf.call(tauri). A computed method that
  // could spell call/apply/bind judges each reading.
  // Reflect.apply itself (base chain [Reflect]) is
  // the static method below, not this form.
  const callOptions = methodName !== null &&
      ['call', 'apply', 'bind'].includes(methodName)
    ? [methodName]
    : computedMethod
      ? [...new Set((names || []).flatMap((name) =>
          name === null ? ['call', 'apply', 'bind']
            : ['call', 'apply', 'bind'].includes(name)
              ? [name] : []))]
      : [];
  if (callOptions.length) {
    const invokeOption = (candidate, option) => {
      if (option === 'bind') {
        return bindCallableCandidate(candidate, args[0],
          args.slice(1), guard, base.text);
      }
      if (option === 'call') {
        return invokeCallableCandidate(candidate, args[0],
          args.slice(1), guard);
      }
      const slots = args.length > 1
        ? argumentListSlots(args[1], guard) : [];
      return slots === null
        ? [unknownCandidate(base.text)]
        : invokeCallableCandidate(candidate, args[0],
            slots, guard);
    };
    let handled = null;
    if (['function', 'builtin', 'class'].includes(base.kind)) {
      handled = callOptions.flatMap((option) =>
        invokeOption(base, option));
    } else if (base.kind === 'chain') {
      const descriptors = chainCallableDescriptors(base);
      if (descriptors.length) {
        handled = descriptors.flatMap((descriptor) =>
          callOptions.flatMap((option) =>
            invokeOption(descriptor, option)));
      } else if (base.chain.length >= 2 &&
          (base.chain[base.chain.length - 1].names || [])
            .includes('valueOf')) {
        handled = callOptions.flatMap((option) =>
          invokeOption({ kind: 'builtin',
            prototypeRoot: 'Object', method: 'valueOf',
            text: base.text }, option));
      }
    }
    if (handled) {
      return computedMethod
        ? handled.concat([unknownCandidate(base.text)])
        : handled;
    }
  }
  if (methodName === 'apply' && base.kind === 'chain' &&
      (base.chain[base.chain.length - 1].names || [])
        .includes('Reflect') && args.length) {
    const slots = args.length > 2
      ? argumentListSlots(args[2], guard) : [];
    if (slots === null) return [unknownCandidate(base.text)];
    return parseValueCandidates(args[0], guard + 1)
      .flatMap((candidate) => invokeCallableCandidate(
        candidate, args[1], slots, guard));
  }
  // Round 28 بسيط 4: Reflect.construct on a literal
  // function/class/Set/Map/WeakMap construction is
  // the new spelling of the same construction.
  if (methodName === 'construct' && base.kind === 'chain' &&
      (base.chain[base.chain.length - 1].names || [])
        .includes('Reflect') && args.length) {
    const slots = args.length > 1
      ? argumentListSlots(args[1], guard) : [];
    if (slots === null) return [unknownCandidate(base.text)];
    return parseValueCandidates(args[0], guard + 1)
      .flatMap((candidate) => constructCandidate(candidate,
        slots, base.text, guard));
  }
  if (base.kind === 'weakref') {
    if (methodName === 'deref') {
      return parseValueCandidates(base.target, guard + 1);
    }
    return computedMethod
      ? parseValueCandidates(base.target, guard + 1)
          .concat([unknownCandidate(base.text)])
      : [unknownCandidate(base.text)];
  }
  if (base.kind === 'set') {
    const pairs = base.elems.map((elem) => pairArg(elem, elem));
    if (methodName === 'values' || methodName === 'keys') {
      return [{ kind: 'iterator', elems: base.elems,
        spreadUnknown: base.spreadUnknown, text: base.text }];
    }
    if (methodName === 'entries') {
      return [{ kind: 'iterator', elems: pairs,
        spreadUnknown: base.spreadUnknown, text: base.text }];
    }
    if (methodName === 'add') {
      return [{ kind: 'set',
        elems: base.elems.concat(args.length
          ? [args[0]] : [{ code: '', blank: '' }]),
        spreadUnknown: base.spreadUnknown, text: base.text }];
    }
    // Round 28 بسيط 4: the Set algebra methods hold
    // the literal elements of both sets, matched by
    // literal identity where both sides spell it; an
    // unknown other side keeps this side's elements
    // with the rest unknown.
    if (['union', 'intersection', 'difference',
        'symmetricDifference'].includes(methodName)) {
      const others = args.length
        ? parseValueCandidates(args[0], guard + 1) : [];
      const otherSets = others.filter((c) => c.kind === 'set');
      if (!otherSets.length) {
        return [{ kind: 'set', elems: base.elems,
          spreadUnknown: true, text: base.text }];
      }
      return otherSets.map((other) => {
        const baseIds = base.elems.map(literalIdentity);
        const otherIds = other.elems.map(literalIdentity);
        const precise = !base.spreadUnknown &&
          !other.spreadUnknown &&
          baseIds.every((id) => id !== null) &&
          otherIds.every((id) => id !== null);
        let elems;
        let spreadUnknown = base.spreadUnknown ||
          other.spreadUnknown;
        if (methodName === 'union') {
          elems = base.elems.concat(other.elems);
        } else if (!precise) {
          elems = methodName === 'symmetricDifference'
            ? base.elems.concat(other.elems) : base.elems;
          spreadUnknown = true;
        } else if (methodName === 'intersection') {
          elems = base.elems.filter((elem, index) =>
            otherIds.includes(baseIds[index]));
        } else if (methodName === 'difference') {
          elems = base.elems.filter((elem, index) =>
            !otherIds.includes(baseIds[index]));
        } else {
          elems = base.elems.filter((elem, index) =>
            !otherIds.includes(baseIds[index]))
            .concat(other.elems.filter((elem, index) =>
              !baseIds.includes(otherIds[index])));
        }
        return { kind: 'set', elems, spreadUnknown,
          text: base.text };
      });
    }
    if (computedMethod) {
      return [{ kind: 'iterator', elems: base.elems,
          spreadUnknown: base.spreadUnknown,
          text: base.text },
        { kind: 'iterator', elems: pairs,
          spreadUnknown: base.spreadUnknown,
          text: base.text },
        { kind: 'set', elems: base.elems,
          spreadUnknown: true, text: base.text },
        base, unknownCandidate(base.text)];
    }
    return [unknownCandidate(base.text)];
  }
  if (base.kind === 'map' || base.kind === 'weakmap') {
    const values = base.entries.map((entry) => entry.value);
    const keys = base.entries.map((entry) => entry.key);
    const pairs = base.entries.map((entry) =>
      pairArg(entry.key, entry.value));
    if (base.kind === 'map' && methodName === 'values') {
      return [{ kind: 'iterator', elems: values,
        spreadUnknown: base.spreadUnknown, text: base.text }];
    }
    if (base.kind === 'map' && methodName === 'keys') {
      return [{ kind: 'iterator', elems: keys,
        spreadUnknown: base.spreadUnknown, text: base.text }];
    }
    if (base.kind === 'map' && methodName === 'entries') {
      return [{ kind: 'iterator', elems: pairs,
        spreadUnknown: base.spreadUnknown, text: base.text }];
    }
    if (methodName === 'get') {
      // Round 28 بسيط 4: a WeakMap key spelled
      // literally in place (tauri.event) matches the
      // same literal key it was built with, like a
      // Map literal key; a spelled-different key is
      // a miss when every key identity is literal.
      const wantedId = args.length
        ? literalIdentity(args[0]) : null;
      if (wantedId !== null) {
        let found = null;
        let allLiteral = !base.spreadUnknown;
        for (const entry of base.entries) {
          const keyId = literalIdentity(entry.key);
          if (keyId === null) allLiteral = false;
          else if (keyId === wantedId) {
            found = entry.value; // last write wins
          }
        }
        if (found) {
          return parseValueCandidates(found, guard + 1);
        }
        if (allLiteral) return [unknownCandidate(base.text)];
      }
      return values.flatMap((value) =>
        parseValueCandidates(value, guard + 1))
        .concat([unknownCandidate(base.text)]);
    }
    if (methodName === 'set') {
      return [{ kind: base.kind,
        entries: base.entries.concat([{
          key: args[0] || { code: '', blank: '' },
          value: args[1] || { code: '', blank: '' } }]),
        spreadUnknown: base.spreadUnknown, text: base.text }];
    }
    if (computedMethod) {
      return [{ kind: 'iterator', elems: values,
          spreadUnknown: base.spreadUnknown,
          text: base.text },
        { kind: 'iterator', elems: pairs,
          spreadUnknown: base.spreadUnknown,
          text: base.text },
        base,
        ...values.flatMap((value) =>
          parseValueCandidates(value, guard + 1)),
        unknownCandidate(base.text)];
    }
    return [unknownCandidate(base.text)];
  }
  if (base.kind === 'weakset') {
    return computedMethod
      ? [base, unknownCandidate(base.text)]
      : [unknownCandidate(base.text)];
  }
  if (base.kind === 'iterator') {
    // An async iterator's next() is a promise and
    // it has no sync helpers: unknown here, its
    // elements reach only a for-await binder.
    if (base.async) return [unknownCandidate(base.text)];
    // Round 28 بسيط 4: iterator helpers toArray /
    // drop / take hold the same literal elements;
    // map/filter/flatMap/forEach are callback
    // extraction and stay the documented boundary.
    if (methodName === 'toArray') {
      return [{ kind: 'array', elems: base.elems,
        spreadUnknown: base.spreadUnknown, text: base.text }];
    }
    if (methodName === 'drop' || methodName === 'take') {
      const count = args.length ? literalIntArg(args[0]) : 0;
      if (count === null || count < 0) {
        return [{ kind: 'iterator', elems: base.elems,
          spreadUnknown: true, text: base.text }];
      }
      return [{ kind: 'iterator',
        elems: methodName === 'drop'
          ? base.elems.slice(count)
          : base.elems.slice(0, count),
        spreadUnknown: base.spreadUnknown, text: base.text }];
    }
    if (methodName === 'next' || computedMethod) {
      const results = base.elems.map((elem) => ({
        kind: 'object',
        props: { value: elem,
          done: { code: 'false', blank: 'false' } },
        unknownProps: false, text: base.text }));
      if (computedMethod) {
        results.push(
          { kind: 'iterator', elems: base.elems,
            spreadUnknown: true, text: base.text },
          { kind: 'array', elems: base.elems,
            spreadUnknown: true, text: base.text });
      }
      if (!results.length || base.spreadUnknown ||
          computedMethod) {
        results.push(unknownCandidate(base.text));
      }
      return results;
    }
    return [unknownCandidate(base.text)];
  }
  if (base.kind === 'chain' && base.chain.length >= 1) {
    const lastNames = base.chain[base.chain.length - 1]
      .names || [];
    if (lastNames.includes('Reflect')) {
      // Round 29 بسيط 5: Reflect.get({ a: tauri },
      // 'a') / Reflect.get([tauri], 0) and
      // Reflect.getPrototypeOf({ __proto__: tauri })
      // extract the literal value/prototype itself.
      if (methodName === 'get' && args.length) {
        const keyNames = keyNamesArg(args[1]);
        return parseValueCandidates(args[0], guard + 1)
          .flatMap((target) => applyMemberCandidate(
            target, { names: keyNames }, guard + 1));
      }
      if (methodName === 'getPrototypeOf' && args.length) {
        return parseValueCandidates(args[0], guard + 1)
          .flatMap((target) => prototypeOf(target, guard,
            base.text));
      }
      if (methodName === 'getOwnPropertyDescriptor' &&
          args.length) {
        const keyNames = keyNamesArg(args[1]);
        return parseValueCandidates(args[0], guard + 1)
          .flatMap((target) => descriptorOf(target,
            keyNames, guard, base.text));
      }
      return [unknownCandidate(base.text)];
    }
    if (lastNames.includes('Iterator')) {
      // Round 29 بسيط 4: Iterator.from([tauri]) is
      // the literal iterator over its elements, for
      // for-of / next().value / toArray() alike.
      if (methodName === 'from' && args.length) {
        return parseValueCandidates(args[0], guard + 1)
          .map((candidate) => {
            const sync = iterableElems(candidate);
            const list = sync ||
              iterableElems(candidate, 0, true);
            if (!list) return unknownCandidate(base.text);
            return { kind: 'iterator', elems: list.elems,
              spreadUnknown: list.unknown,
              async: !sync, text: base.text };
          });
      }
      return [unknownCandidate(base.text)];
    }
    if (lastNames.includes('Promise')) {
      // An awaited literal promise identity; a
      // .then callback extraction stays the
      // documented boundary (a promise candidate
      // has no member readings). Round 32 بسيط 2:
      // the combinators resolve their elements, so a
      // nested literal promise element is its awaited
      // value -- (await Promise.all([Array.fromAsync(
      // [tauri], x => x)]))[0][0] and the Promise.race
      // form extract the bridge, where the unnested
      // Promise.all(await fromAsync...) already did.
      const resolvedValues = (candidates) =>
        candidates.flatMap((candidate) =>
          candidate.kind === 'promise'
            ? resolvedValues(candidate.values)
            : [candidate]);
      if (methodName === 'resolve' && args.length) {
        return [{ kind: 'promise',
          values: resolvedValues(
            parseValueCandidates(args[0], guard + 1)),
          text: base.text }];
      }
      if ((methodName === 'all' ||
          methodName === 'allSettled') && args.length) {
        return parseValueCandidates(args[0], guard + 1)
          .map((candidate) => {
            const list = iterableElems(candidate);
            if (!list) return unknownCandidate(base.text);
            const resolved = list.elems.map((elem) =>
              joinArgs(['(await (', elem, '))']));
            const elems = methodName === 'all'
              ? resolved
              : resolved.map((elem) => ({
                  code: '{value:' + elem.code + '}',
                  blank: '{value:' + elem.blank + '}' }));
            return { kind: 'promise',
              values: [{ kind: 'array', elems,
                spreadUnknown: list.unknown,
                text: base.text }],
              text: base.text };
          });
      }
      if ((methodName === 'race' || methodName === 'any') &&
          args.length) {
        return parseValueCandidates(args[0], guard + 1)
          .map((candidate) => {
            const list = iterableElems(candidate);
            if (!list) return unknownCandidate(base.text);
            return { kind: 'promise',
              values: resolvedValues(list.elems.flatMap(
                (elem) =>
                  parseValueCandidates(elem, guard + 1))),
              text: base.text };
          });
      }
      if (methodName === 'try' && args.length) {
        // Round 30 بسيط 9: Promise.try(<literal
        // function>) is a promise candidate holding
        // the function's literal return, unwrapped
        // only by await like Promise.resolve; a
        // parameter filled by an extra argument and
        // the general callback boundary
        // (Promise.then/map/find) stay green.
        return parseValueCandidates(args[0], guard + 1)
          .flatMap((candidate) =>
            candidate.kind === 'function'
              ? [{ kind: 'promise',
                  values: applyCallCandidate(candidate,
                    args.slice(1), guard + 1)
                    .flatMap((value) =>
                      value.kind === 'promise'
                        ? value.values : [value]),
                  text: base.text }]
              : [unknownCandidate(base.text)]);
      }
      return [unknownCandidate(base.text)];
    }
    if (lastNames.includes('Object')) {
      if (methodName === 'create' && args.length) {
        // Object.create({ m() { return tauri; } })
        // inherits the literal prototype. Round 30
        // بسيط 4: a function-valued descriptor in
        // the descriptor map (Object.create(
        // Object.prototype, { m30: { value: () =>
        // tauri } }).m30()) is the same literal
        // identity function as the method spelling
        // and is judged; a direct-value descriptor
        // (Object.create(null, { a29: { value:
        // tauri } }).a29) stays the documented
        // descriptor-map boundary, omitted here.
        const props = {};
        if (args.length > 1) {
          const descriptors = parseValueCandidates(args[1],
            guard + 1)
            .find((c) => c.kind === 'object');
          if (descriptors) {
            for (const [name, descriptor] of
                Object.entries(descriptors.props)) {
              const prop = descriptorProp(descriptor, guard);
              if (prop && (prop.getterFn ||
                  parseValueCandidates(prop, guard + 1)
                    .some((c) => c.kind === 'function'))) {
                props[name] = prop;
              }
            }
          }
        }
        return [{ kind: 'object', props,
          unknownProps: args.length > 1,
          proto: args[0], text: base.text }];
      }
      if (methodName === 'setPrototypeOf' &&
          args.length > 1) {
        return parseValueCandidates(args[0], guard + 1)
          .map((target) => {
            if (target.kind === 'object' ||
                target.kind === 'array' ||
                target.kind === 'class') {
              return Object.assign({}, target,
                { proto: args[1],
                  // Round 32: the new prototype is
                  // also the methods' super.
                  superContext: target.kind === 'object'
                    ? { props: {}, parent: null,
                        protoArg: args[1] }
                    : target.superContext });
            }
            if (target.kind === 'chain') return target;
            return { kind: 'object', props: {},
              unknownProps: true, proto: args[1],
              text: base.text };
          });
      }
      if (methodName === 'getPrototypeOf' && args.length) {
        return parseValueCandidates(args[0], guard + 1)
          .flatMap((target) => prototypeOf(target, guard,
            base.text));
      }
      if (methodName === 'defineProperty' &&
          args.length > 2) {
        const keyNames = keyNamesArg(args[1]);
        const prop = descriptorProp(args[2], guard);
        return parseValueCandidates(args[0], guard + 1)
          .map((target) => defineOnTarget(target,
            keyNames, prop, base.text));
      }
      if (methodName === 'defineProperties' &&
          args.length > 1) {
        const descriptors = parseValueCandidates(args[1],
          guard + 1)
          .find((c) => c.kind === 'object');
        return parseValueCandidates(args[0], guard + 1)
          .map((target) => {
            if (!descriptors) {
              return unknownCandidate(base.text);
            }
            let result = target;
            for (const [name, descriptor] of
                Object.entries(descriptors.props)) {
              result = defineOnTarget(result, [name],
                descriptorProp(descriptor, guard),
                base.text);
            }
            if (descriptors.unknownProps &&
                result.kind === 'object') {
              result = Object.assign({}, result,
                { unknownProps: true });
            }
            return result;
          });
      }
      if (methodName === 'getOwnPropertyDescriptor' &&
          args.length) {
        const keyNames = keyNamesArg(args[1]);
        return parseValueCandidates(args[0], guard + 1)
          .flatMap((target) => descriptorOf(target,
            keyNames, guard, base.text));
      }
      if (methodName === 'getOwnPropertyDescriptors' &&
          args.length) {
        return parseValueCandidates(args[0], guard + 1)
          .map((target) => {
            const props = target.kind === 'object'
              ? target.props
              : target.kind === 'class'
                ? target.staticProps : null;
            if (!props) return unknownCandidate(base.text);
            const descriptors = {};
            for (const [name, prop] of
                Object.entries(props)) {
              descriptors[name] = {
                code: '{value:0}', blank: '{value:0}',
                descriptorValue: prop };
            }
            return { kind: 'object', props: descriptors,
              unknownProps: target.unknownProps ||
                target.unknownStaticProps,
              text: base.text };
          });
      }
      if (methodName === 'assign' && args.length) {
        return parseValueCandidates(args[0], guard + 1)
          .map((target) => {
            if (target.kind === 'object') {
              const props = Object.assign({}, target.props);
              let unknownProps = target.unknownProps;
              for (const source of args.slice(1)) {
                for (const candidate of
                    parseValueCandidates(source, guard + 1)) {
                  if (candidate.kind === 'array') {
                    candidate.elems.forEach((elem, index) => {
                      props[String(index)] = elem;
                    });
                    unknownProps = unknownProps ||
                      candidate.spreadUnknown;
                  } else if (candidate.kind === 'object') {
                    Object.assign(props, candidate.props);
                    unknownProps = unknownProps ||
                      candidate.unknownProps;
                  } else if (!['set', 'map', 'iterator',
                      'weakref', 'weakmap', 'weakset',
                      'function'].includes(candidate.kind)) {
                    unknownProps = true;
                  }
                }
              }
              return Object.assign({}, target,
                { props, unknownProps });
            }
            if (target.kind === 'array') {
              const elems = target.elems.slice();
              let spreadUnknown = target.spreadUnknown;
              for (const source of args.slice(1)) {
                for (const candidate of
                    parseValueCandidates(source, guard + 1)) {
                  if (candidate.kind === 'array') {
                    candidate.elems.forEach((elem, index) => {
                      elems[index] = elem;
                    });
                    spreadUnknown = spreadUnknown ||
                      candidate.spreadUnknown;
                  } else if (candidate.kind === 'object') {
                    for (const [key, value] of
                        Object.entries(candidate.props)) {
                      if (/^\d+$/.test(key)) {
                        elems[parseInt(key, 10)] = value;
                      }
                    }
                    spreadUnknown = spreadUnknown ||
                      candidate.unknownProps;
                  } else if (!['set', 'map', 'iterator',
                      'weakref', 'weakmap', 'weakset',
                      'function'].includes(candidate.kind)) {
                    spreadUnknown = true;
                  }
                }
              }
              return Object.assign({}, target,
                { elems, spreadUnknown });
            }
            if (target.kind === 'class') {
              // Round 31: assign onto a literal class
              // in place defines its statics like the
              // static-block spelling.
              const staticProps = Object.assign({},
                target.staticProps);
              let unknownStaticProps =
                target.unknownStaticProps;
              for (const source of args.slice(1)) {
                for (const candidate of
                    parseValueCandidates(source, guard + 1)) {
                  if (candidate.kind === 'object') {
                    Object.assign(staticProps,
                      candidate.props);
                    unknownStaticProps = unknownStaticProps ||
                      candidate.unknownProps;
                  } else if (candidate.kind === 'array') {
                    candidate.elems.forEach((elem, index) => {
                      staticProps[String(index)] = elem;
                    });
                    unknownStaticProps = unknownStaticProps ||
                      candidate.spreadUnknown;
                  } else if (!['set', 'map', 'iterator',
                      'weakref', 'weakmap', 'weakset',
                      'function'].includes(candidate.kind)) {
                    unknownStaticProps = true;
                  }
                }
              }
              return Object.assign({}, target,
                { staticProps, unknownStaticProps });
            }
            // assign returns its target itself.
            return target;
          });
      }
      if (methodName === 'groupBy' && args.length > 1) {
        // Round 31 rider: only the constant-key
        // callback is read (see constantKeyMapper).
        const constant = constantKeyMapper(args[1], guard);
        if (!constant) return [unknownCandidate(base.text)];
        return parseValueCandidates(args[0], guard + 1)
          .map((candidate) => {
            const list = iterableElems(candidate);
            if (!list) return unknownCandidate(base.text);
            // Null-prototype props + plain assignment: own
            // '__proto__' key stays own (as in real groupBy),
            // and no non-literal defineProperty for the
            // round-12 disable gate to flag (coordinator fix).
            const props = Object.create(null);
            props[constant.key] =
              arrayArgFromElems(list.elems);
            return { kind: 'object', props,
              unknownProps: list.unknown,
              text: base.text };
          });
      }
      if (methodName === 'fromEntries' && args.length) {
        return parseValueCandidates(args[0], guard + 1)
          .map((candidate) => {
            const iterable = iterableElems(candidate);
            if (!iterable) return unknownCandidate(base.text);
            const props = {};
            let unknownProps = iterable.unknown;
            for (const pair of iterable.elems) {
              const pairCandidates =
                parseValueCandidates(pair, guard + 1);
              const single = pairCandidates.length === 1 &&
                pairCandidates[0].kind === 'array'
                ? pairCandidates[0] : null;
              if (!single || single.elems.length < 2) {
                unknownProps = true;
                continue;
              }
              const keyValues =
                literalValuesExpr(single.elems[0]);
              if (keyValues.length === 1 &&
                  keyValues[0] !== null) {
                props[keyValues[0]] = single.elems[1];
              } else unknownProps = true;
            }
            return { kind: 'object', props, unknownProps,
              text: base.text };
          });
      }
      if (['freeze', 'seal', 'preventExtensions']
          .includes(methodName) && args.length) {
        // Each returns its target itself (the write
        // itself is judged by the Reflect/Object scan).
        return parseValueCandidates(args[0], guard + 1);
      }
      if (computedMethod && args.length) {
        return parseValueCandidates(args[0], guard + 1)
          .concat([unknownCandidate(base.text)]);
      }
      // Object.values/entries/keys/... stay
      // unknown: the documented boundary.
      return [unknownCandidate(base.text)];
    }
    if (lastNames.includes('Array')) {
      if (methodName === 'fromAsync' && args.length) {
        // Round 29 بسيط 4: (await
        // Array.fromAsync([tauri]))[0] is the bridge;
        // unawaited it is a promise and stays green.
        // Round 31 بسيط 3: a literal identity mapper
        // (async x31 => x31, (x31) => (x31)) holds the
        // same elements; any other mapper is callback
        // extraction and stays unknown.
        if (args.length > 1 &&
            !isLiteralIdentityMapper(args[1], guard)) {
          return [unknownCandidate(base.text)];
        }
        return parseValueCandidates(args[0], guard + 1)
          .map((candidate) => {
            const list = iterableElems(candidate);
            if (!list) return unknownCandidate(base.text);
            return { kind: 'promise',
              values: [{ kind: 'array', elems: list.elems,
                spreadUnknown: list.unknown,
                text: base.text }],
              text: base.text };
          });
      }
      if (methodName === 'from' && args.length) {
        if (args.length > 1 &&
            !isLiteralIdentityMapper(args[1], guard)) {
          // A non-identity mapping function is
          // callback extraction (round 31: the literal
          // identity mapper holds the same elements).
          return [unknownCandidate(base.text)];
        }
        return parseValueCandidates(args[0], guard + 1)
          .map((candidate) => {
            const iterable = iterableElems(candidate);
            if (iterable) {
              return { kind: 'array', elems: iterable.elems,
                spreadUnknown: iterable.unknown,
                text: base.text };
            }
            if (candidate.kind === 'object' &&
                candidate.props.length) {
              const length = literalIntArg(
                candidate.props.length);
              if (length !== null && length >= 0 &&
                  length <= 1000) {
                const elems = [];
                for (let index = 0; index < length; index++) {
                  elems.push(candidate.props[String(index)] ||
                    { code: '', blank: '' });
                }
                return { kind: 'array', elems,
                  spreadUnknown: candidate.unknownProps,
                  text: base.text };
              }
            }
            return unknownCandidate(base.text);
          });
      }
      if (methodName === 'of') {
        return [{ kind: 'array', elems: args,
          spreadUnknown: false, text: base.text }];
      }
      if (computedMethod && args.length) {
        return parseValueCandidates(args[0], guard + 1)
          .flatMap((candidate) => {
            const iterable = iterableElems(candidate);
            return iterable
              ? [{ kind: 'array', elems: iterable.elems,
                  spreadUnknown: iterable.unknown,
                  text: base.text },
                unknownCandidate(base.text)]
              : [unknownCandidate(base.text)];
          });
      }
      return [unknownCandidate(base.text)];
    }
    if (lastNames.includes('Map')) {
      if (methodName === 'groupBy' && args.length > 1) {
        // Round 31 rider: Map.groupBy with a literal
        // constant-key callback, like Object.groupBy.
        const constant = constantKeyMapper(args[1], guard);
        if (!constant) return [unknownCandidate(base.text)];
        return parseValueCandidates(args[0], guard + 1)
          .map((candidate) => {
            const list = iterableElems(candidate);
            if (!list) return unknownCandidate(base.text);
            return { kind: 'map',
              entries: [{ key: constant.keyArg,
                value: arrayArgFromElems(list.elems) }],
              spreadUnknown: list.unknown,
              text: base.text };
          });
      }
      return [unknownCandidate(base.text)];
    }
  }
  if (base.kind === 'array') {
    if (!names || names.includes(null) || names.length > 1) {
      // A computed method could be at/pop/shift, an
      // iterator method (values/entries/keys) or a
      // copy method (toReversed/slice/...).
      return selectArrayElement(base, null, guard)
        .concat([{ kind: 'iterator', elems: base.elems,
            spreadUnknown: base.spreadUnknown,
            text: base.text },
          { kind: 'iterator',
            elems: base.elems.map((elem, index) =>
              pairArg(indexArg(index), elem)),
            spreadUnknown: base.spreadUnknown,
            text: base.text },
          { kind: 'array', elems: base.elems,
            spreadUnknown: true, text: base.text },
          unknownCandidate(base.text)]);
    }
    const name = names[0];
    if (name === 'at') {
      const index = args.length ? literalIntArg(args[0]) : 0;
      if (index === null || base.spreadUnknown) {
        return selectArrayElement(base, null, guard);
      }
      return selectArrayElement(base,
        index < 0 ? base.elems.length + index : index, guard);
    }
    if (name === 'pop') {
      return selectArrayElement(base,
        base.spreadUnknown ? null : base.elems.length - 1,
        guard);
    }
    if (name === 'shift') {
      return selectArrayElement(base,
        base.spreadUnknown ? null : 0, guard);
    }
    if (name === 'filter') {
      // A subset/copy of the same elements.
      return [base];
    }
    // Round 32 بسيط 2: a pure literal identity map /
    // [identity] flatMap holds the same elements (an
    // async mapper holds a promise per element, so
    // only the awaited element extracts), and a pure
    // constant-truthy find/findLast returns the
    // first/last element. Any other callback stays
    // unknown (the general callback boundary).
    if (name === 'map' && args.length) {
      const callback = literalIdentityCallback(args[0],
        guard);
      if (!callback) return [unknownCandidate(base.text)];
      return [{ kind: 'array',
        elems: callback.async
          ? base.elems.map((elem) => joinArgs(
              ['Promise.resolve(', elem, ')']))
          : base.elems,
        spreadUnknown: base.spreadUnknown,
        text: base.text }];
    }
    if (name === 'flatMap' && args.length) {
      const callback = literalFlatMapCallback(args[0],
        guard);
      if (!callback) return [unknownCandidate(base.text)];
      return [{ kind: 'array',
        elems: callback.async
          ? base.elems.map((elem) => joinArgs(
              ['Promise.resolve([', elem, '])']))
          : base.elems,
        spreadUnknown: base.spreadUnknown,
        text: base.text }];
    }
    if ((name === 'find' || name === 'findLast') &&
        args.length) {
      if (!literalConstantPredicate(args[0], guard)) {
        return [unknownCandidate(base.text)];
      }
      return selectArrayElement(base,
        base.spreadUnknown ? null
          : name === 'find' ? 0 : base.elems.length - 1,
        guard);
    }
    if (name === 'slice') {
      const start = args.length ? literalIntArg(args[0]) : 0;
      const end = args.length > 1
        ? literalIntArg(args[1]) : base.elems.length;
      if (start === null || end === null ||
          base.spreadUnknown) {
        return [{ kind: 'array', elems: base.elems,
          spreadUnknown: true, text: base.text }];
      }
      return [{ kind: 'array',
        elems: base.elems.slice(start, end),
        spreadUnknown: false, text: base.text }];
    }
    // Round 28 بسيط 4: the array copy methods hold
    // the same literal elements as the array itself
    // (toReversed/reverse reversed, with/fill/
    // copyWithin/splice/toSpliced as written, sort/
    // toSorted in an unknown order), so extraction
    // from the copy resolves like the plain array.
    if (name === 'toReversed' || name === 'reverse') {
      return [{ kind: 'array',
        elems: base.elems.slice().reverse(),
        spreadUnknown: base.spreadUnknown, text: base.text }];
    }
    if (name === 'toSorted' || name === 'sort') {
      return [{ kind: 'array', elems: base.elems,
        spreadUnknown: true, text: base.text }];
    }
    if (name === 'with') {
      const index = args.length ? literalIntArg(args[0]) : null;
      const value = args[1] || { code: '', blank: '' };
      if (index === null || base.spreadUnknown) {
        return [{ kind: 'array',
          elems: base.elems.concat([value]),
          spreadUnknown: true, text: base.text }];
      }
      const elems = base.elems.slice();
      const at = index < 0 ? elems.length + index : index;
      if (at >= 0 && at < elems.length) elems[at] = value;
      return [{ kind: 'array', elems,
        spreadUnknown: false, text: base.text }];
    }
    if (name === 'fill') {
      const value = args[0] || { code: '', blank: '' };
      if (!base.elems.length && !base.spreadUnknown) {
        return [base]; // filling an empty array is empty
      }
      const start = args.length > 1
        ? literalIntArg(args[1]) : 0;
      const end = args.length > 2
        ? literalIntArg(args[2]) : base.elems.length;
      if (start === null || end === null ||
          base.spreadUnknown) {
        return [{ kind: 'array',
          elems: base.elems.concat([value]),
          spreadUnknown: true, text: base.text }];
      }
      const elems = base.elems.slice();
      const from = start < 0
        ? Math.max(elems.length + start, 0) : start;
      const to = end < 0 ? elems.length + end : end;
      for (let index = from;
          index < Math.min(to, elems.length); index++) {
        elems[index] = value;
      }
      return [{ kind: 'array', elems,
        spreadUnknown: false, text: base.text }];
    }
    if (name === 'copyWithin') {
      const target = args.length ? literalIntArg(args[0]) : 0;
      const start = args.length > 1
        ? literalIntArg(args[1]) : 0;
      const end = args.length > 2
        ? literalIntArg(args[2]) : base.elems.length;
      if (target === null || start === null || end === null ||
          base.spreadUnknown) {
        return [{ kind: 'array', elems: base.elems,
          spreadUnknown: true, text: base.text }];
      }
      const elems = base.elems.slice();
      const length = elems.length;
      const to = target < 0
        ? Math.max(length + target, 0) : target;
      const from = start < 0
        ? Math.max(length + start, 0) : start;
      const until = end < 0 ? length + end : end;
      const count = Math.min(until - from, length - to);
      for (let index = 0; index < count; index++) {
        elems[to + index] = base.elems[from + index];
      }
      return [{ kind: 'array', elems,
        spreadUnknown: false, text: base.text }];
    }
    if (name === 'splice' || name === 'toSpliced') {
      const start = args.length ? literalIntArg(args[0]) : 0;
      const deleteCount = args.length > 1
        ? literalIntArg(args[1]) : null;
      const items = args.slice(2);
      if (start === null || base.spreadUnknown ||
          (args.length > 1 && deleteCount === null)) {
        return [{ kind: 'array',
          elems: name === 'splice' ? base.elems
            : base.elems.concat(items),
          spreadUnknown: true, text: base.text }];
      }
      const length = base.elems.length;
      const from = start < 0
        ? Math.max(length + start, 0)
        : Math.min(start, length);
      const removed = args.length > 1
        ? Math.max(Math.min(deleteCount, length - from), 0)
        : length - from;
      const elems = name === 'splice'
        ? base.elems.slice(from, from + removed)
        : base.elems.slice(0, from).concat(items,
            base.elems.slice(from + removed));
      return [{ kind: 'array', elems,
        spreadUnknown: false, text: base.text }];
    }
    if (name === 'concat') {
      // Round 33 بسيط 3: a non-array concat argument
      // is appended as an element itself
      // ([].concat(tauri)[0] is tauri); only an array
      // (or a literal Symbol.isConcatSpreadable
      // array-like) spreads its elements. A logical
      // argument branches like every other position.
      let results = [{ elems: base.elems.slice(),
        spreadUnknown: base.spreadUnknown }];
      for (const arg of args) {
        if (isSpreadArg(arg)) {
          results = results.map((result) => ({
            elems: result.elems.concat([{ code: '',
              blank: '' }]),
            spreadUnknown: true
          }));
          continue;
        }
        const candidates = parseValueCandidates(arg,
          guard + 1);
        const next = [];
        for (const result of results) {
          for (const candidate of candidates) {
            if (candidate.kind === 'array') {
              next.push({
                elems: result.elems.concat(candidate.elems),
                spreadUnknown: result.spreadUnknown ||
                  candidate.spreadUnknown
              });
            } else if (candidate.kind === 'object' &&
                candidate.props[
                  '\u0000Symbol.isConcatSpreadable'] &&
                trimArg(candidate.props[
                  '\u0000Symbol.isConcatSpreadable'])
                  .blank === 'true') {
              const arrayLike = arrayReceiverCandidate(
                candidate, guard);
              next.push({
                elems: result.elems.concat(
                  arrayLike ? arrayLike.elems : []),
                spreadUnknown: result.spreadUnknown ||
                  candidate.unknownProps
              });
            } else {
              next.push({
                elems: result.elems.concat([arg]),
                spreadUnknown: result.spreadUnknown
              });
            }
          }
        }
        results = next.slice(0, 16);
        if (!results.length) {
          results = [{ elems: base.elems.slice(),
            spreadUnknown: true }];
        }
      }
      return results.map((result) => ({ kind: 'array',
        elems: result.elems,
        spreadUnknown: result.spreadUnknown,
        text: base.text }));
    }
    if (name === 'flat') {
      const elems = [];
      let spreadUnknown = base.spreadUnknown;
      for (const elem of base.elems) {
        const c = parseValueCandidates(elem, guard + 1);
        if (c.length === 1 && c[0].kind === 'array') {
          elems.push(...c[0].elems);
          spreadUnknown = spreadUnknown || c[0].spreadUnknown;
        } else elems.push(elem);
      }
      return [{ kind: 'array', elems, spreadUnknown,
        text: base.text }];
    }
    if (name === 'values') {
      return [{ kind: 'iterator', elems: base.elems,
        spreadUnknown: base.spreadUnknown, text: base.text }];
    }
    if (name === 'keys') {
      return [{ kind: 'iterator',
        elems: base.elems.map((elem, index) =>
          indexArg(index)),
        spreadUnknown: base.spreadUnknown, text: base.text }];
    }
    if (name === 'entries') {
      return [{ kind: 'iterator',
        elems: base.elems.map((elem, index) =>
          pairArg(indexArg(index), elem)),
        spreadUnknown: base.spreadUnknown, text: base.text }];
    }
  }
  return [unknownCandidate(base.text)];
}
function applyCallCandidate(base, args, guard, thisBase) {
  if (guard > 80) return [unknownCandidate(base.text)];
  // Round 27 بسيط 4: calling a literal function in
  // place ((() => tauri)(),
  // (function () { return tauri; })()) yields its
  // literal return; a generator yields its literal
  // yield values as an iterator. Round 32: a plain
  // parameter identity (((x) => x).apply(null,
  // [tauri])) returns its literal argument. Round 33
  // بسيط 6: rest/default/pattern parameters bind
  // from the literal arguments the same way
  // (((...a) => a[0])(tauri), ((x = tauri) => x)(),
  // (({ a }) => a)({ a: tauri })), in direct, call,
  // apply, bind-preset, Reflect.apply and template-tag
  // invocation alike; the bindings substitute into
  // the literal return/yield expression. A parameter
  // filled by a caller outside a literal invocation
  // (a generic callback, .then) stays the documented
  // dataflow boundary. Round 29 بسيط 4: an async
  // function yields a promise candidate holding its
  // literal return, so only an awaited identity
  // extracts; unawaited it stays green. An async
  // generator yields an async iterator: its elements
  // reach only a for-await binder. Object(x) is x
  // itself for an object x; Array(x) is [x].
  if (base.kind === 'function') {
    const receiver = thisBase || base.boundThisCandidate ||
      base.thisBase || null;
    const bindings = paramBindings(base, args, guard);
    if (receiver && receiver.text &&
        trimArg(receiver.text).code) {
      bindings.set('this', [{ arg: receiver.text }]);
    }
    // Round 34: body locals drawn in place from the
    // bound parameters/arguments (const [x] =
    // arguments, the template-tag const [x] = v) bind
    // before the return/yield substitution.
    augmentBodyLocalBindings(base, bindings, guard);
    if (base.generator) {
      const elems = [];
      let spreadUnknown = false;
      for (const yielded of base.yields) {
        const substituted = substituteParamBindings(
          yielded.arg, bindings, guard + 1);
        if (yielded.star) {
          const lists = substituted.flatMap((arg) =>
            parseValueCandidates(arg, guard + 1)
              .map((c) => iterableElems(c, 0, !!base.async)));
          if (lists.length &&
              lists.every((list) => list !== null)) {
            for (const list of lists) {
              elems.push(...list.elems);
              spreadUnknown = spreadUnknown || list.unknown;
            }
          } else spreadUnknown = true;
        } else elems.push(...substituted);
      }
      if (!elems.length && base.returns.length) {
        // next().value of an exhausted generator is
        // its return value.
        for (const returned of base.returns) {
          elems.push(...substituteParamBindings(returned,
            bindings, guard + 1));
        }
      }
      return [{ kind: 'iterator', elems, spreadUnknown,
        async: !!base.async, text: base.text }];
    }
    const results = [];
    for (const returned of base.returns) {
      let exact = trimArg(returned);
      if (/^await(?=[\s([])/.test(exact.blank)) {
        exact = trimArg(sliceArg(exact, 5,
          exact.blank.length));
      }
      while (exact.blank[0] === '(' &&
          matchingIndex(exact.blank, 0, '(', ')') ===
            exact.blank.length - 1) {
        exact = trimArg(sliceArg(exact, 1,
          exact.blank.length - 1));
      }
      const incDec = /^(?:\+\+|--\s*)?([A-Za-z_$][\w$]*)(?:\s*(?:\+\+|--))$/
        .exec(exact.blank) ||
        /^(?:\+\+|--\s*)([A-Za-z_$][\w$]*)$/
          .exec(exact.blank);
      if (incDec && bindings.has(incDec[1])) {
        // x++ / ++x on a literal parameter object is
        // that object itself as a value.
        for (const descriptor of bindings.get(incDec[1])) {
          results.push(...parseValueCandidates(
            descriptor.arg || UNKNOWN_ARG, guard + 1));
        }
        continue;
      }
      if (receiver &&
          /^this(?![\w$])/.test(trimArg(returned).blank)) {
        const t = trimArg(returned);
        results.push(...applySuffixes([receiver], t, 4,
          guard + 1));
        continue;
      }
      for (const substituted of substituteParamBindings(
          returned, bindings, guard + 1)) {
        results.push(...parseValueCandidates(substituted,
          guard + 1));
      }
    }
    const values = results.length ? results
      : [unknownCandidate(base.text)];
    if (base.async) {
      return [{ kind: 'promise',
        values: values.flatMap((candidate) =>
          candidate.kind === 'promise'
            ? candidate.values : [candidate]),
        text: base.text }];
    }
    return values;
  }
  if (base.kind === 'builtin') {
    return invokeBuiltinCandidate(base, args, guard,
      thisBase);
  }
  if (base.kind === 'chain' && base.chain.length >= 1) {
    const descriptors = chainCallableDescriptors(base);
    if (descriptors.length) {
      return descriptors.flatMap((descriptor) =>
        invokeBuiltinCandidate(descriptor, args, guard,
          thisBase));
    }
    const lastNames = base.chain[base.chain.length - 1]
      .names || [];
    const slots = expandLiteralSpreadArgs(args, guard);
    if (lastNames.includes('Object') && slots.length) {
      return parseValueCandidates(slots[0], guard + 1);
    }
    if (lastNames.includes('Array')) {
      if (slots.length === 1 && !isSpreadArg(slots[0]) &&
          literalIntArg(slots[0]) !== null) {
        return [{ kind: 'array', elems: [],
          spreadUnknown: true, text: base.text }];
      }
      return [{ kind: 'array',
        elems: slots.map((slot) => isSpreadArg(slot)
          ? { code: '', blank: '' } : slot),
        spreadUnknown: slots.some(isSpreadArg),
        text: base.text }];
    }
  }
  return [unknownCandidate(base.text)];
}
function templateLiteralEnd(arg, start) {
  // The closing backtick and interpolation expressions
  // of the template literal starting at start in code
  // (static text and delimiters are blanked in blank,
  // interpolation braces stay visible), or null.
  if (arg.code[start] !== '`') return null;
  const interpolations = [];
  let end = start + 1;
  while (end < arg.code.length) {
    if (arg.code[end] === '\\') { end += 2; continue; }
    if (arg.code[end] === '`') {
      return { end, interpolations };
    }
    if (arg.code[end] === '$' && arg.code[end + 1] === '{') {
      const close = matchingIndex(arg.blank, end + 1,
        '{', '}');
      if (close === -1) return null;
      interpolations.push(sliceArg(arg, end + 2, close));
      end = close + 1;
      continue;
    }
    end++;
  }
  return null;
}
function templateLiteralStart(code, blank, end, pairs) {
  // The opening backtick of the template literal whose
  // closing backtick stands just before end, read
  // backward over static text (blanked in blank) and
  // whole ${...} interpolations (visible in blank).
  if (end <= 0 || code[end - 1] !== '`' ||
      blank[end - 1] !== ' ') return -1;
  let i = end - 2;
  while (i >= 0) {
    if (blank[i] === '}' && code[i] === '}') {
      const open = pairs.get(i);
      if (open === undefined || blank[open - 1] !== '$') {
        return -1;
      }
      i = open - 2;
      continue;
    }
    if (code[i] === '`') {
      let backslashes = 0;
      for (let j = i - 1; j >= 0 && code[j] === '\\'; j--) {
        backslashes++;
      }
      if (backslashes % 2 === 0) return i;
    }
    i--;
  }
  return -1;
}
function applySuffixes(bases, arg, pos, guard) {
  for (;;) {
    // Round 33 بسيط 3: a tagged template calls its
    // tag with the strings array and every
    // interpolation value, so a tag returning its
    // interpolation (((s, ...v) => v[0])`${tauri}`,
    // the method/static spellings, ((s, v) => v) and
    // v[1] over two interpolations) extracts the
    // bridge exactly like a direct call. The template
    // static text is blanked in blank, so the backtick
    // is read from code and interpolations through
    // blank's visible braces. A plain template literal
    // is a string and stays green.
    let tagPos = pos;
    while (tagPos < arg.blank.length &&
        /\s/.test(arg.blank[tagPos]) &&
        arg.code[tagPos] !== '`') tagPos++;
    if (arg.code[tagPos] === '`' && arg.blank[tagPos] === ' ') {
      const info = templateLiteralEnd(arg, tagPos);
      if (!info) return [unknownCandidate(arg)];
      const strings = arrayArgFromElems(
        Array.from({ length: info.interpolations.length + 1 },
          () => ({ code: "''", blank: "''" })));
      const tagArgs = [
        joinArgs(['Object.assign(', strings,
          ',{raw:', strings, '})']),
        ...info.interpolations
      ];
      bases = bases.flatMap((b) => {
        if (b.kind === 'function') {
          return applyCallCandidate(b, tagArgs, guard);
        }
        if (b.kind === 'builtin') {
          return invokeBuiltinCandidate(b, tagArgs, guard,
            b.tagThisBase);
        }
        if (b.kind === 'chain') {
          const descriptors = chainCallableDescriptors(b);
          if (descriptors.length) {
            return descriptors.flatMap((descriptor) =>
              invokeBuiltinCandidate(descriptor, tagArgs,
                guard, descriptor.tagThisBase ||
                  (b.chain.length > 1
                    ? { kind: 'chain',
                        chain: b.chain.slice(0, -1),
                        text: b.text }
                    : null)));
          }
        }
        return [unknownCandidate(arg)];
      });
      pos = info.end + 1;
      continue;
    }
    while (pos < arg.blank.length &&
        /\s/.test(arg.blank[pos])) pos++;
    if (pos >= arg.blank.length) return bases;
    // A further suffix uses the inherited value as
    // an object/function itself, so it is no longer
    // a mere shadowing final member (round 29).
    bases = bases.map((b) => b.inherited
      ? Object.assign({}, b, { inherited: false }) : b);
    let callIdx = -1;
    if (arg.blank[pos] === '(') callIdx = pos;
    else if (arg.blank.slice(pos, pos + 3) === '?.(') {
      callIdx = pos + 2;
    }
    if (callIdx !== -1) {
      const close = matchingIndex(arg.blank, callIdx, '(', ')');
      if (close === -1) return [unknownCandidate(arg)];
      const args = splitCallArgs(arg.code, arg.blank,
        callIdx) || [];
      bases = bases.flatMap((b) =>
        applyCallCandidate(b, args, guard));
      pos = close + 1;
      continue;
    }
    const member = parseMember(arg.code, arg.blank, pos);
    if (!member) return [unknownCandidate(arg)];
    pos = member.end;
    let j = pos;
    while (j < arg.blank.length && /\s/.test(arg.blank[j])) j++;
    let methodCall = -1;
    if (arg.blank[j] === '(') methodCall = j;
    else if (arg.blank.slice(j, j + 3) === '?.(') {
      methodCall = j + 2;
    }
    if (methodCall !== -1) {
      const close = matchingIndex(arg.blank, methodCall,
        '(', ')');
      if (close === -1) return [unknownCandidate(arg)];
      const args = splitCallArgs(arg.code, arg.blank,
        methodCall) || [];
      bases = bases.flatMap((b) => {
        // Round 31: a numeric index call ([() => tauri]
        // [0](), C31.m31[0]()) calls the literal
        // element itself, not a method named "0".
        if (member.names && member.names.length &&
            member.names.every((n) => n !== null &&
              /^\d+$/.test(n))) {
          const called = applyMemberCandidate(b, member,
            guard)
            .flatMap((c) => ['function', 'builtin', 'chain']
              .includes(c.kind)
              ? invokeCallableThis(c, null, args, guard)
              : []);
          if (called.length) return called;
        }
        return applyMethodCandidate(b, member, args, guard);
      });
      pos = close + 1;
    } else {
      bases = bases.flatMap((b) =>
        applyMemberCandidate(b, member, guard));
    }
    if (!bases.length) return [unknownCandidate(arg)];
  }
}
function functionBodyReturns(body) {
  // Literal return/yield expressions of a function
  // body, skipping nested function/arrow-block
  // bodies (their returns are not this function's).
  // A newline right after return is ASI: no value.
  const nested = [];
  for (const idx of wordIndices(body.blank, 'function')) {
    const brace = body.blank.indexOf('{', idx);
    if (brace === -1) continue;
    const close = matchingIndex(body.blank, brace, '{', '}');
    if (close !== -1) nested.push([brace, close]);
  }
  for (let i = 0; i + 1 < body.blank.length; i++) {
    if (body.blank.slice(i, i + 2) !== '=>') continue;
    let j = i + 2;
    while (j < body.blank.length && /\s/.test(body.blank[j])) {
      j++;
    }
    if (body.blank[j] === '{') {
      const close = matchingIndex(body.blank, j, '{', '}');
      if (close !== -1) nested.push([j, close]);
    }
  }
  const inNested = (idx) => nested.some(([a, b]) =>
    idx > a && idx < b);
  const extract = (start) => {
    let depth = 0;
    let end = start;
    for (; end < body.blank.length; end++) {
      const ch = body.blank[end];
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') {
        if (depth === 0) break;
        depth--;
      } else if (ch === ';' && depth === 0) break;
      else if (ch === '\n' && depth === 0) {
        const before = body.blank.slice(start, end).trim();
        const after = body.blank.slice(end + 1)
          .search(/\S/);
        const next = after === -1 ? ''
          : body.blank[end + 1 + after];
        if (before && !/[+\-*\/%&|^?:.,(<>=!]$/.test(before) &&
            next !== '.' && next !== '?') break;
      }
    }
    return sliceArg(body, start, end);
  };
  const returns = [];
  const yields = [];
  const events = [
    ...wordIndices(body.blank, 'return')
      .map((idx) => ({ idx, kind: 'return' })),
    ...wordIndices(body.blank, 'yield')
      .map((idx) => ({ idx, kind: 'yield' }))
  ].sort((a, b) => a.idx - b.idx);
  for (const event of events) {
    if (inNested(event.idx)) continue;
    let j = event.idx;
    while (j > 0 && /\s/.test(body.blank[j - 1])) j--;
    if (j > 0 && body.blank[j - 1] === '.') continue;
    let pos = event.idx + event.kind.length;
    let star = false;
    if (event.kind === 'yield') {
      let k = pos;
      while (k < body.blank.length &&
          /[ \t]/.test(body.blank[k])) k++;
      if (body.blank[k] === '*') { star = true; pos = k + 1; }
    }
    let start = pos;
    while (start < body.blank.length &&
        /\s/.test(body.blank[start])) start++;
    if (event.kind === 'return' &&
        /\n/.test(body.blank.slice(pos, start))) continue;
    if (start >= body.blank.length ||
        body.blank[start] === ';' ||
        body.blank[start] === '}') continue;
    const expr = extract(start);
    if (!trimArg(expr).code) continue;
    if (event.kind === 'return') returns.push(expr);
    else yields.push({ arg: expr, star });
  }
  return { returns, yields };
}
function parseFunctionCandidate(arg, guard) {
  // A literal function/arrow at the start of arg:
  // function [*] [name] (params) { body },
  // async function..., (params) => body,
  // ident => body, async variants. Returns
  // { candidate, end } with end just past the body
  // (an expression body runs to the end of arg), or
  // null when arg does not start with one.
  const blank = arg.blank;
  let pos = 0;
  let isAsync = false;
  let generator = false;
  // Whitespace is read from code, not blank: a string
  // body (x31 => 'a31') is blanked to spaces and must
  // not be skipped over (round 31 groupBy rider).
  const skipWs = () => {
    while (pos < arg.code.length &&
        /\s/.test(arg.code[pos])) pos++;
  };
  const wordAt = (word) => {
    const m = new RegExp('^' + word + '(?![\\w$])')
      .exec(blank.slice(pos));
    return m ? m[0].length : 0;
  };
  let params = null;
  let bodyStart = -1;
  let bodyEnd = -1;
  let expressionBody = false;
  let functionName = null;
  const readParams = () => {
    skipWs();
    if (blank[pos] !== '(') return false;
    const close = matchingIndex(blank, pos, '(', ')');
    if (close === -1) return false;
    params = sliceArg(arg, pos + 1, close);
    pos = close + 1;
    return true;
  };
  const readBlockBody = () => {
    skipWs();
    if (blank[pos] !== '{') return false;
    const close = matchingIndex(blank, pos, '{', '}');
    if (close === -1) return false;
    bodyStart = pos + 1;
    bodyEnd = close;
    pos = close + 1;
    return true;
  };
  let len = wordAt('async');
  if (len) {
    const save = pos;
    pos += len;
    const afterAsync = pos;
    skipWs();
    if (wordAt('function')) {
      isAsync = true;
    } else if (blank[pos] === '(') {
      const close = matchingIndex(blank, pos, '(', ')');
      let j = close === -1 ? -1 : close + 1;
      while (j !== -1 && j < blank.length &&
          /\s/.test(blank[j])) j++;
      if (j !== -1 && blank.slice(j, j + 2) === '=>') {
        isAsync = true;
        if (!readParams()) return null;
        pos = j + 2;
        expressionBody = true;
      } else pos = save;
    } else {
      const ident = /^[A-Za-z_$][\w$]*/.exec(blank.slice(pos));
      let j = ident ? pos + ident[0].length : -1;
      while (j !== -1 && j < blank.length &&
          /\s/.test(blank[j])) j++;
      if (ident && blank.slice(j, j + 2) === '=>' &&
          !/\n/.test(blank.slice(afterAsync, pos))) {
        isAsync = true;
        params = sliceArg(arg, pos, pos + ident[0].length);
        pos = j + 2;
        expressionBody = true;
      } else pos = save;
    }
  }
  if (!expressionBody && wordAt('function')) {
    pos += 'function'.length;
    skipWs();
    if (blank[pos] === '*') { generator = true; pos++; }
    skipWs();
    const name = /^[A-Za-z_$][\w$]*/.exec(blank.slice(pos));
    if (name) { functionName = name[0]; pos += name[0].length; }
    if (!readParams() || !readBlockBody()) return null;
  } else if (!expressionBody) {
    if (blank[pos] === '(') {
      const close = matchingIndex(blank, pos, '(', ')');
      let j = close === -1 ? -1 : close + 1;
      while (j !== -1 && j < blank.length &&
          /\s/.test(blank[j])) j++;
      if (j === -1 || blank.slice(j, j + 2) !== '=>') {
        return null;
      }
      if (!readParams()) return null;
      pos = j + 2;
      expressionBody = true;
    } else {
      const ident = /^[A-Za-z_$][\w$]*/.exec(blank.slice(pos));
      if (!ident) return null;
      let j = pos + ident[0].length;
      while (j < blank.length && /\s/.test(blank[j])) j++;
      if (blank.slice(j, j + 2) !== '=>') return null;
      params = sliceArg(arg, pos, pos + ident[0].length);
      pos = j + 2;
      expressionBody = true;
    }
  }
  let returns;
  let yields = [];
  let end;
  let bareExpressionBody = false;
  if (expressionBody) {
    skipWs();
    if (blank[pos] === '{') {
      if (!readBlockBody()) return null;
      ({ returns, yields } = functionBodyReturns(
        sliceArg(arg, bodyStart, bodyEnd)));
      end = pos;
    } else {
      returns = [sliceArg(arg, pos, blank.length)];
      bareExpressionBody = true;
      end = blank.length;
    }
  } else {
    ({ returns, yields } = functionBodyReturns(
      sliceArg(arg, bodyStart, bodyEnd)));
    end = pos;
  }
  const paramNames = params
    ? (topLevelCommaParts(params) || [params])
        .flatMap((part) => patternBinders(part))
    : [];
  // Round 30 بسيط 9: the literal body and a plain
  // first parameter name, so a new Promise executor
  // resolving a literal value (new Promise(r =>
  // r(tauri))) is read like the other literal
  // identity forms.
  const firstParamPart = params
    ? trimArg((topLevelCommaParts(params) ||
        [params])[0]).blank : '';
  const firstParam = /^[A-Za-z_$][\w$]*$/
    .test(firstParamPart) ? firstParamPart : null;
  // Round 32: plain parameter names by position, so
  // a literal identity invoked in place with literal
  // arguments (((x) => x).apply(null, [tauri]),
  // .call, .bind preset, Reflect.apply, a direct
  // call) returns the argument it was given.
  // Round 33 بسيط 6: the raw parameter parts are
  // kept too, so a rest/default/pattern parameter
  // invoked in place (((...a) => a[0])(tauri),
  // ((x = tauri) => x)(), (({ a }) => a)({ a: tauri }))
  // binds from the literal arguments exactly like
  // the plain spelling (see paramBindings below).
  const paramParts = params && trimArg(params).code
    ? (topLevelCommaParts(params) || [params])
        .filter((part, index, parts) =>
          trimArg(part).code || index < parts.length - 1)
    : [];
  const plainParams = paramParts.map((part) => {
    const name = trimArg(part).blank;
    return /^[A-Za-z_$][\w$]*$/.test(name) ? name : null;
  });
  const body = bareExpressionBody
    ? returns[0] : sliceArg(arg, bodyStart, bodyEnd);
  // Round 34 نادر 2: whether this literal is an
  // arrow, which has no arguments object of its own
  // (see argumentsDescriptors); a method/getter/
  // setter reaches here through its synthesized
  // function spelling and is never an arrow.
  return { candidate: { kind: 'function', returns, yields,
      paramNames, firstParam, plainParams, paramParts,
      body, generator, arrow: expressionBody,
      async: isAsync, name: functionName,
      expressionBody: bareExpressionBody, text: arg },
    end };
}
// Round 28 بسيط 4: a literal class in place
// ((class { m28() { return tauri; } }),
// new (class { constructor() { return tauri; } })(),
// a class declaration used by its declared name)
// holds its literal methods/getters/fields like a
// literal object: statics on the class, instance
// members on the constructed object, and a
// constructor returning an object yields that
// object. A class assigned through a variable
// (const C28 = class {...}; new C28()) stays the
// documented dataflow boundary.
function parseClassCandidate(arg, guard) {
  const blank = arg.blank;
  if (!/^class(?![\w$])/.test(blank)) return null;
  let pos = 'class'.length;
  const skipWs = () => {
    while (pos < blank.length && /\s/.test(blank[pos])) pos++;
  };
  skipWs();
  let name = null;
  const nameMatch = /^[A-Za-z_$][\w$]*/.exec(blank.slice(pos));
  if (nameMatch && nameMatch[0] !== 'extends') {
    name = nameMatch[0];
    pos += name.length;
    skipWs();
  }
  let extendsArg = null;
  let bodyOpen = -1;
  if (/^extends(?![\w$])/.test(blank.slice(pos))) {
    const extendsStart = pos + 'extends'.length;
    let depth = 0;
    for (let j = extendsStart; j < blank.length; j++) {
      const ch = blank[j];
      if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth--;
      else if (ch === '{' && depth === 0) {
        bodyOpen = j;
        break;
      } else if (ch === '}' && depth === 0) break;
    }
    if (bodyOpen === -1) return null;
    extendsArg = sliceArg(arg, extendsStart, bodyOpen);
  } else if (blank[pos] === '{') bodyOpen = pos;
  else return null;
  const bodyClose = matchingIndex(blank, bodyOpen, '{', '}');
  if (bodyClose === -1) return null;
  const inner = sliceArg(arg, bodyOpen + 1, bodyClose);
  const members = [];
  const staticBlocks = [];
  let memberPos = 0;
  let unknownInstanceProps = false;
  let unknownStaticProps = false;
  while (memberPos < inner.blank.length) {
    while (memberPos < inner.code.length &&
        /[\s;]/.test(inner.code[memberPos])) memberPos++;
    if (memberPos >= inner.blank.length) break;
    if (/^static(?![\w$])/.test(inner.blank.slice(memberPos))) {
      let j = memberPos + 'static'.length;
      while (j < inner.code.length &&
          /\s/.test(inner.code[j])) j++;
      if (inner.blank[j] === '{') {
        const close = matchingIndex(inner.blank, j, '{', '}');
        if (close === -1) break;
        // Round 30 بسيط 4: a static block assigning a
        // literal identity (static { C30.m30 = () =>
        // tauri; }) defines that member; its body is
        // scanned for member assignments below.
        staticBlocks.push(sliceArg(inner, j + 1, close));
        memberPos = close + 1;
        continue;
      }
    }
    const member = parseMethodAt(inner, memberPos, true);
    if (!member || member.end <= memberPos) {
      unknownInstanceProps = true;
      unknownStaticProps = true;
      break;
    }
    members.push(member);
    memberPos = member.end;
  }
  let instanceProps = {};
  let instanceMethodProps = {};
  let staticProps = {};
  let constructorFn = null;
  let constructorBody = null;
  let constructorProps = {};
  let constructorParams = null;
  for (const member of members) {
    if (!member.isStatic && member.kind === 'method' &&
        member.names.length === 1 &&
        member.names[0] === 'constructor') {
      constructorFn = member.fnArg;
      constructorBody = member.body;
      constructorParams = member.params;
      continue;
    }
    const props = member.isStatic ? staticProps : instanceProps;
    for (const propName of member.names) {
      if (propName === null) {
        if (member.isStatic) unknownStaticProps = true;
        else unknownInstanceProps = true;
        continue;
      }
      let value;
      if (member.kind === 'getter') {
        value = { code: '', blank: '',
          getterFn: member.fnArg };
      } else if (member.kind === 'setter') {
        value = { code: '', blank: '' };
      } else if (member.kind === 'field') {
        value = member.value;
      } else value = member.fnArg;
      props[propName] = value;
      // Round 29: instance methods/getters live on
      // the prototype, so getPrototypeOf(new C())
      // .m() extracts like new C().m().
      if (!member.isStatic && member.kind !== 'field') {
        instanceMethodProps[propName] = value;
      }
    }
  }
  // Round 30 بسيط 4: static-block member assignments
  // (C30.m30 / this.m30 statics, C30.prototype.m30
  // instance members, a whole C30.prototype = {...}
  // replacement) and constructor this.<member>
  // assignments (this.m30 = () => tauri) define the
  // literal members they spell, overriding the
  // declared members above and the superclass merge
  // below exactly as written.
  for (const block of staticBlocks) {
    const receivers = name ? [name, 'this'] : ['this'];
    for (const assignment of
        scanMemberAssignments(block, receivers)) {
      if (!assignment.names) {
        // A whole C30.prototype = {...} replacement or
        // a setPrototypeOf(C31[.prototype], {...})
        // (round 31): the literal object's members
        // are inherited exactly as written.
        const protoObject = parseValueCandidates(
          assignment.value, guard + 1)
          .find((c) => c.kind === 'object');
        if (protoObject) {
          for (const [propName, value] of
              Object.entries(protoObject.props)) {
            if (assignment.prototype) {
              assignLiteralMember(instanceProps, [propName],
                value, assignment.depth);
              assignLiteralMember(instanceMethodProps,
                [propName], value, assignment.depth);
            } else {
              assignLiteralMember(staticProps, [propName],
                value, assignment.depth);
            }
          }
        }
      } else if (assignment.prototype) {
        assignLiteralMember(instanceProps, assignment.names,
          assignment.value, assignment.depth,
          assignment.logical);
        assignLiteralMember(instanceMethodProps,
          assignment.names, assignment.value,
          assignment.depth, assignment.logical);
      } else {
        assignLiteralMember(staticProps, assignment.names,
          assignment.value, assignment.depth,
          assignment.logical);
      }
    }
  }
  if (constructorBody) {
    for (const assignment of
        scanMemberAssignments(constructorBody, ['this'])) {
      if (assignment.prototype) continue;
      if (!assignment.names) {
        const protoObject = parseValueCandidates(
          assignment.value, guard + 1)
          .find((c) => c.kind === 'object');
        if (protoObject) {
          for (const [propName, value] of
              Object.entries(protoObject.props)) {
            assignLiteralMember(instanceProps, [propName],
              value, assignment.depth);
            assignLiteralMember(constructorProps, [propName],
              value, assignment.depth);
          }
        }
        continue;
      }
      assignLiteralMember(instanceProps, assignment.names,
        assignment.value, assignment.depth,
        assignment.logical);
      assignLiteralMember(constructorProps, assignment.names,
        assignment.value, assignment.depth,
        assignment.logical);
    }
  }
  let builtinSuper = null;
  let superInstanceContext = null;
  let superStaticContext = null;
  if (extendsArg && guard <= 80) {
    const supers = parseValueCandidates(extendsArg, guard + 1);
    const superClass = supers.find((c) => c.kind === 'class');
    if (superClass) {
      instanceProps = Object.assign({},
        superClass.instanceProps, instanceProps);
      instanceMethodProps = Object.assign({},
        superClass.instanceMethodProps,
        instanceMethodProps);
      staticProps = Object.assign({},
        superClass.staticProps, staticProps);
      unknownInstanceProps = unknownInstanceProps ||
        superClass.unknownInstanceProps;
      unknownStaticProps = unknownStaticProps ||
        superClass.unknownStaticProps;
      if (!constructorFn) {
        constructorFn = superClass.constructorFn;
        constructorParams = superClass.constructorParams;
        constructorProps = superClass.constructorProps || {};
      }
      builtinSuper = superClass.builtinSuper;
      // Round 30 بسيط 4: the literal superclass
      // members a super.<member> read resolves
      // against (instance methods/getters on the
      // prototype, statics on the constructor),
      // chained to the superclass's own context.
      const registeredSuper = superClass.name
        ? prototypeAssignments.get(superClass.name) : null;
      superInstanceContext = {
        props: Object.assign({},
          superClass.instanceMethodProps,
          registeredSuper ? registeredSuper.props : null),
        parent: superClass.superInstanceContext || null
      };
      superStaticContext = {
        props: Object.assign({}, superClass.staticProps),
        parent: superClass.superStaticContext || null
      };
    } else {
      const chain = supers.find((c) => c.kind === 'chain');
      const lastNames = chain
        ? (chain.chain[chain.chain.length - 1].names || [])
        : [];
      builtinSuper = ['Set', 'Map', 'WeakMap', 'WeakSet',
        'Array', 'Object', 'WeakRef', 'Promise']
        .find((n) => lastNames.includes(n)) || null;
      if (!builtinSuper) {
        unknownInstanceProps = true;
        unknownStaticProps = true;
      }
    }
  }
  return { candidate: { kind: 'class', name, members,
      instanceProps, instanceMethodProps, staticProps,
      constructorFn, constructorProps, constructorParams,
      superInstanceContext,
      superStaticContext,
      unknownInstanceProps, unknownStaticProps,
      builtinSuper, extendsArg, text: arg },
    end: bodyClose + 1 };
}
// Literal class/function declarations in the scanned
// text, by declared name, so new C28().m28() and
// f28() resolve like the literal expression forms.
// Registered fresh by each scan entry point below;
// parsing is lazy (only a name actually read in a
// judged position is parsed) and cached per scan.
let literalDeclarations = new Map();
// Round 29 بسيط 4: literal prototype assignments on
// a declared class/function (class C {} C.prototype
// .m = function () { return tauri; }; new C().m()
// .event = {}), by declared name. An aliased class
// (const C = class {}; C.prototype.m = ...) stays
// the dataflow boundary: only a declared name read
// in a construction resolves through this registry.
let prototypeAssignments = new Map();
function registerLiteralDeclarations(code, blank) {
  literalDeclarations = new Map();
  prototypeAssignments = new Map();
  const reserved = new Set(['tauri', '__TAURI__', 'window',
    'globalThis', 'Reflect', 'Object', 'Array', 'Set',
    'Map', 'WeakRef', 'WeakMap', 'WeakSet', 'Symbol',
    'Iterator', 'Promise']);
  const add = (name, idx, kind) => {
    if (!name || reserved.has(name)) return;
    const list = literalDeclarations.get(name) || [];
    list.push({ arg: { code: code.slice(idx),
      blank: blank.slice(idx) }, kind, candidate: null,
      parsing: false });
    literalDeclarations.set(name, list);
  };
  const prevNonSpace = (idx) => {
    let j = idx;
    while (j > 0 && /\s/.test(blank[j - 1])) j--;
    return j > 0 ? blank[j - 1] : '';
  };
  const isDeclaration = (idx) => {
    const before = prevNonSpace(idx);
    if (before === '' || before === ';' || before === '{' ||
        before === '}') return true;
    const word = wordBefore(blank, idx);
    if (!word) return false;
    if (word.word === 'export' || word.word === 'default') {
      return true;
    }
    if (word.word === 'async') return isDeclaration(word.start);
    return false;
  };
  for (const idx of wordIndices(blank, 'class')) {
    if (prevNonSpace(idx) === '.' || !isDeclaration(idx)) {
      continue;
    }
    let pos = idx + 'class'.length;
    while (pos < blank.length && /\s/.test(blank[pos])) pos++;
    const name = /^[A-Za-z_$][\w$]*/.exec(blank.slice(pos));
    if (name && name[0] !== 'extends') add(name[0], idx, 'class');
  }
  for (const idx of wordIndices(blank, 'function')) {
    if (prevNonSpace(idx) === '.' || !isDeclaration(idx)) {
      continue;
    }
    let pos = idx + 'function'.length;
    while (pos < blank.length && /\s/.test(blank[pos])) pos++;
    if (blank[pos] === '*') {
      pos++;
      while (pos < blank.length && /\s/.test(blank[pos])) pos++;
    }
    const name = /^[A-Za-z_$][\w$]*/.exec(blank.slice(pos));
    if (name) add(name[0], idx, 'function');
  }
  if (blank.includes('.prototype')) {
    const exprEnd = (start) => {
      let depth = 0;
      for (let j = start; j < blank.length; j++) {
        const ch = blank[j];
        if (ch === '(' || ch === '[' || ch === '{') depth++;
        else if (ch === ')' || ch === ']' || ch === '}') {
          if (depth === 0) return j;
          depth--;
        } else if (depth === 0 && (ch === ';' ||
            ch === ',')) return j;
        else if (depth === 0 && ch === '\n') {
          let a = j;
          while (a > start && /\s/.test(blank[a - 1])) a--;
          let b = j + 1;
          while (b < blank.length && /\s/.test(blank[b])) {
            b++;
          }
          if (/[\w$)\]}]/.test(blank[a - 1] || '') &&
              /[A-Za-z_$]/.test(blank[b] || '')) return j;
        }
      }
      return blank.length;
    };
    const re = /([A-Za-z_$][\w$]*)\s*\.\s*prototype\b/g;
    let m;
    while ((m = re.exec(blank)) !== null) {
      if (reserved.has(m[1])) continue;
      let j = m.index;
      while (j > 0 && /\s/.test(blank[j - 1])) j--;
      if (j > 0 && blank[j - 1] === '.') continue;
      let pos = m.index + m[0].length;
      while (pos < blank.length && /\s/.test(blank[pos])) {
        pos++;
      }
      let propNames = null;
      if (blank[pos] === '.') {
        pos++;
        while (pos < blank.length && /\s/.test(blank[pos])) {
          pos++;
        }
        const prop = /^[A-Za-z_$][\w$]*/
          .exec(blank.slice(pos));
        if (!prop) continue;
        propNames = [prop[0]];
        pos += prop[0].length;
      } else if (blank[pos] === '[') {
        const close = matchingIndex(blank, pos, '[', ']');
        if (close === -1) continue;
        propNames = keyNamesArg({
          code: code.slice(pos + 1, close),
          blank: blank.slice(pos + 1, close) });
        pos = close + 1;
      }
      while (pos < blank.length && /\s/.test(blank[pos])) {
        pos++;
      }
      // Round 31 بسيط 3: a logical prototype
      // assignment registers like the plain form.
      const logical = ['??=', '||=', '&&=']
        .find((op) => blank.startsWith(op, pos)) || null;
      if (logical && propNames === null) continue;
      if (!logical && (blank[pos] !== '=' ||
          blank[pos + 1] === '=' ||
          blank[pos + 1] === '>')) continue;
      const rhsStart = pos + (logical ? 3 : 1);
      const rhs = { code: code.slice(rhsStart,
          exprEnd(rhsStart)),
        blank: blank.slice(rhsStart, exprEnd(rhsStart)) };
      const entry = prototypeAssignments.get(m[1]) ||
        { props: {}, protoObject: null };
      if (propNames === null) entry.protoObject = rhs;
      else {
        assignLiteralMember(entry.props, propNames, rhs, 0,
          logical ? logical.slice(0, 2) : null);
      }
      prototypeAssignments.set(m[1], entry);
    }
    // The defineProperty(s)/assign/Reflect.set/
    // setPrototypeOf spellings on a declared
    // prototype register the same literal members as
    // the assignment form (round 31 بسيط 3: read
    // through the same call/destructuring scans as a
    // literal body, wrapped spellings included, but
    // only the prototype target -- a plain
    // Object.assign(C31, ...) outside any literal
    // body stays the documented dataflow boundary).
    const declared = [...literalDeclarations.keys()]
      .filter((name) => !reserved.has(name));
    if (declared.length) {
      const whole = { code, blank };
      const registered = [
        ...callMemberAssignments(whole, declared, true),
        ...destructuredMemberAssignments(whole, declared,
          true)
      ].filter((a) => a.prototype && a.receiver);
      for (const assignment of registered) {
        const entry = prototypeAssignments
          .get(assignment.receiver) ||
          { props: {}, protoObject: null };
        if (!assignment.names) {
          if (!entry.protoObject || !assignment.depth) {
            entry.protoObject = assignment.value;
          }
        } else {
          assignLiteralMember(entry.props, assignment.names,
            assignment.value, assignment.depth,
            assignment.logical);
        }
        prototypeAssignments.set(assignment.receiver, entry);
      }
    }
  }
}
function literalDeclarationCandidates(name, guard) {
  const entries = literalDeclarations.get(name) || [];
  const candidates = [];
  for (const entry of entries) {
    if (!entry.candidate && !entry.parsing) {
      entry.parsing = true;
      const parsed = entry.kind === 'class'
        ? parseClassCandidate(entry.arg, guard)
        : parseFunctionCandidate(entry.arg, guard);
      entry.candidate = parsed ? parsed.candidate : null;
      entry.parsing = false;
    }
    if (entry.candidate) candidates.push(entry.candidate);
  }
  return candidates;
}
// Round 33 بسيط 6 sister: constructor this.<member>
// values substitute the constructor's literal
// argument bindings (new (function (x) { this.x =
// x; })(tauri).x, the class spelling), so the
// instance member is the argument it was given.
function substituteProps(props, bindings, guard) {
  const out = {};
  for (const [name, value] of Object.entries(props || {})) {
    if (!value || value.descriptorValue ||
        value.ownGetterFn || value.ownSetterFn) {
      out[name] = value;
      continue;
    }
    const joinSubstituted = (list) => {
      if (!list.length) return value;
      let joined = list[0];
      for (const next of list.slice(1)) {
        joined = joinArgs(['(', joined, ')||(', next, ')']);
      }
      return joined;
    };
    if (value.getterFn) {
      out[name] = Object.assign({}, value, {
        getterFn: joinSubstituted(
          substituteParamBindings(value.getterFn,
            bindings, guard)) });
      continue;
    }
    if (typeof value.code !== 'string' || !value.code) {
      out[name] = value;
      continue;
    }
    out[name] = joinSubstituted(
      substituteParamBindings(value, bindings, guard));
  }
  return out;
}

function constructCandidate(callee, args, arg, guard) {
  // Round 28 بسيط 4: constructing a literal function
  // or class whose body returns an object yields
  // that object (new (function () { return tauri; })(),
  // new (class { constructor() { return tauri; } })());
  // otherwise the instance holds the literal class
  // members. A primitive/no return is the instance.
  if (callee.kind === 'builtin' && callee.boundTarget) {
    return constructCandidate(callee.boundTarget,
      [...(callee.boundArgs || []), ...args], arg, guard);
  }
  if (callee.kind === 'function') {
    if (callee.async || callee.generator) {
      return [unknownCandidate(arg)];
    }
    const registered = callee.name
      ? prototypeAssignments.get(callee.name) : null;
    // Round 31 بسيط 3: this.<member> definitions in a
    // literal function-constructor body (direct,
    // assign/define/Reflect.set, logical,
    // destructuring) are the instance members, like
    // the class-constructor spelling.
    const instanceProps = {};
    if (!callee.expressionBody && callee.body) {
      for (const assignment of
          scanMemberAssignments(callee.body, ['this'])) {
        if (assignment.prototype) continue;
        if (!assignment.names) {
          const protoObject = parseValueCandidates(
            assignment.value, guard + 1)
            .find((c) => c.kind === 'object');
          if (protoObject) {
            for (const [propName, value] of
                Object.entries(protoObject.props)) {
              assignLiteralMember(instanceProps, [propName],
                value, assignment.depth);
            }
          }
          continue;
        }
        assignLiteralMember(instanceProps, assignment.names,
          assignment.value, assignment.depth,
          assignment.logical);
      }
    }
    const substitutedProps = substituteProps(instanceProps,
      augmentBodyLocalBindings(callee,
        paramBindings(callee, args, guard), guard), guard);
    return applyCallCandidate(callee, args, guard)
      .map((candidate) => {
        if (candidate.kind !== 'unknown' &&
            candidate.kind !== 'literal') return candidate;
        if (!registered &&
            !Object.keys(substitutedProps).length) {
          return unknownCandidate(arg);
        }
        return { kind: 'object', props: substitutedProps,
          unknownProps: false,
          protoProps: registered ? registered.props : {},
          proto: registered ? registered.protoObject : null,
          text: arg };
      });
  }
  if (callee.kind === 'class') {
    if (callee.builtinSuper) {
      return constructCandidate({ kind: 'chain',
        chain: [{ names: [callee.builtinSuper] }],
        text: arg }, args, arg, guard);
    }
    const registered = callee.name
      ? prototypeAssignments.get(callee.name) : null;
    let instanceProps = callee.instanceProps;
    if (callee.constructorFn && callee.constructorProps &&
        Object.keys(callee.constructorProps).length) {
      const ctorFn = parseValueCandidates(
        callee.constructorFn, guard + 1)
        .find((fn) => fn.kind === 'function');
      if (ctorFn) {
        instanceProps = Object.assign({},
          callee.instanceProps,
          substituteProps(callee.constructorProps,
            augmentBodyLocalBindings(ctorFn,
              paramBindings(ctorFn, args, guard), guard),
            guard));
      }
    }
    const instance = { kind: 'object',
      props: instanceProps,
      unknownProps: callee.unknownInstanceProps,
      protoProps: Object.assign({},
        callee.instanceMethodProps,
        registered ? registered.props : null),
      proto: registered ? registered.protoObject : null,
      superContext: callee.superInstanceContext || null,
      text: arg };
    if (!callee.constructorFn) return [instance];
    const constructorFn = callee.superInstanceContext
      ? substituteSuper(callee.constructorFn,
          callee.superInstanceContext)
      : callee.constructorFn;
    const results = parseValueCandidates(constructorFn,
      guard + 1)
      .flatMap((fn) => fn.kind === 'function'
        ? applyCallCandidate(fn, args, guard + 1, instance)
        : [unknownCandidate(arg)]);
    return results.flatMap((candidate) =>
      ['chain', 'object', 'array', 'set', 'map', 'iterator',
        'function', 'class', 'weakref', 'weakmap', 'weakset']
        .includes(candidate.kind) ? [candidate] : [instance]);
  }
  const lastNames = callee.kind === 'chain'
    ? (callee.chain[callee.chain.length - 1].names || [])
    : [];
  const name = ['Set', 'Map', 'WeakRef', 'WeakMap', 'WeakSet',
    'Array', 'Object', 'Promise']
    .find((n) => lastNames.includes(n));
  if (!name) return [unknownCandidate(arg)];
  if (name === 'Promise') {
    // Round 30 بسيط 9: new Promise(<literal executor
    // resolving a literal value>) is a promise
    // candidate holding that value, unwrapped only
    // by await; an executor that never resolves a
    // literal, a non-literal executor and the
    // unawaited promise stay green.
    if (!args.length) return [unknownCandidate(arg)];
    return parseValueCandidates(args[0], guard + 1)
      .map((executor) => {
        const values = [];
        if (executor.kind === 'function' && executor.body) {
          // Round 33 بسيط 6 sister: the resolve
          // parameter bound through a rest/default/
          // pattern spelling ((...a) => a[0](tauri),
          // ([r]) => r(tauri)) resolves like the
          // plain first parameter.
          const resolveArg = { code: '__round33Resolve',
            blank: '__round33Resolve' };
          const rejectArg = { code: '__round33Reject',
            blank: '__round33Reject' };
          const bindings = paramBindings(executor,
            [resolveArg, rejectArg], guard);
          const resolveNames = new Set();
          const restNames = new Set();
          if (executor.firstParam) {
            resolveNames.add(executor.firstParam);
          }
          for (const [name, descriptors] of
              bindings.entries()) {
            for (const descriptor of descriptors) {
              if (!descriptor.arg) continue;
              if (descriptor.arg.code ===
                  '__round33Resolve') {
                resolveNames.add(name);
              } else if (descriptor.arg.code.startsWith('[') &&
                  descriptor.arg.code
                    .includes('__round33Resolve')) {
                restNames.add(name);
              }
            }
          }
          const readResolveCall = (open) => {
            const callArgs = splitCallArgs(executor.body.code,
              executor.body.blank, open) || [];
            if (!callArgs.length) return;
            values.push(...parseValueCandidates(callArgs[0],
              guard + 1)
              .flatMap((value) => value.kind === 'promise'
                ? value.values : [value]));
          };
          for (const name of resolveNames) {
            for (const idx of wordIndices(
                executor.body.blank, name)) {
              let j = idx;
              while (j > 0 &&
                  /\s/.test(executor.body.blank[j - 1])) j--;
              if (j > 0 &&
                  executor.body.blank[j - 1] === '.') {
                continue;
              }
              let pos = idx + name.length;
              while (pos < executor.body.blank.length &&
                  /\s/.test(executor.body.blank[pos])) pos++;
              let open = -1;
              if (executor.body.blank[pos] === '(') open = pos;
              else if (executor.body.blank
                  .slice(pos, pos + 3) === '?.(') {
                open = pos + 2;
              }
              if (open !== -1) readResolveCall(open);
            }
          }
          for (const name of restNames) {
            const re = new RegExp(
              '\\b' + name.replace(/\$/g, '\\$') +
              '\\s*(?:\\[\\s*0\\s*\\]|\\.\\s*at\\s*\\(\\s*0\\s*\\)' +
              '|\\.\\s*shift\\s*\\(\\s*\\))\\s*\\(', 'g');
            let m;
            while ((m = re.exec(executor.body.blank)) !==
                null) {
              readResolveCall(m.index + m[0].length - 1);
            }
          }
        }
        return { kind: 'promise',
          values: values.length ? values
            : [unknownCandidate(arg)],
          text: arg };
      });
  }
  if (name === 'WeakRef') {
    return [{ kind: 'weakref',
      target: args[0] || { code: '', blank: '' },
      text: arg }];
  }
  if (name === 'Object') {
    return args.length
      ? parseValueCandidates(args[0], guard + 1)
      : [unknownCandidate(arg)];
  }
  if (name === 'Array') {
    if (args.length === 1 &&
        literalIntArg(args[0]) !== null) {
      return [{ kind: 'array', elems: [],
        spreadUnknown: true, text: arg }];
    }
    return [{ kind: 'array', elems: args,
      spreadUnknown: false, text: arg }];
  }
  if (!args.length) {
    if (name === 'Set' || name === 'WeakSet') {
      return [{ kind: name === 'Set' ? 'set' : 'weakset',
        elems: [], spreadUnknown: false, text: arg }];
    }
    return [{ kind: name === 'WeakMap' ? 'weakmap' : 'map',
      entries: [], spreadUnknown: false, text: arg }];
  }
  return parseValueCandidates(args[0], guard + 1)
    .map((candidate) => {
      const iterable = iterableElems(candidate);
      if (!iterable) return unknownCandidate(arg);
      if (name === 'Set' || name === 'WeakSet') {
        return { kind: name === 'Set' ? 'set' : 'weakset',
          elems: iterable.elems,
          spreadUnknown: iterable.unknown, text: arg };
      }
      const entries = [];
      let spreadUnknown = iterable.unknown;
      for (const pair of iterable.elems) {
        const pairCandidates =
          parseValueCandidates(pair, guard + 1);
        const single = pairCandidates.length === 1 &&
          pairCandidates[0].kind === 'array'
          ? pairCandidates[0] : null;
        if (single && single.elems.length >= 2) {
          entries.push({ key: single.elems[0],
            value: single.elems[1] });
        } else {
          spreadUnknown = true;
          entries.push({ key: { code: '', blank: '' },
            value: pair });
        }
      }
      return { kind: name === 'WeakMap' ? 'weakmap' : 'map',
        entries, spreadUnknown, text: arg };
    });
}
function parseNewCandidate(arg, guard) {
  // new Set/Map/WeakRef/Array/Object(...) at the
  // start of arg, callee wrapped however
  // (new (Set)([tauri]), new [Set][0]([tauri]),
  // new window.Set([tauri])). Returns
  // { bases, end } just past the argument list
  // (new Set without parentheses is an empty set),
  // or null when arg does not start with new.
  if (!/^new(?![\w$])/.test(arg.blank)) return null;
  let pos = 3;
  while (pos < arg.blank.length && /\s/.test(arg.blank[pos])) {
    pos++;
  }
  if (arg.blank[pos] === '.') return null; // new.target
  const calleeStart = pos;
  // Round 28 بسيط 4: a bare literal function/class
  // callee (new function () { return tauri; }(),
  // new class { constructor() { return tauri; } }())
  // is read whole before the constructor arguments.
  let calleeCandidates = null;
  if (/^(?:function|class)(?![\w$])/
      .test(arg.blank.slice(pos))) {
    const rest = sliceArg(arg, pos, arg.blank.length);
    const parsed = arg.blank.startsWith('class', pos)
      ? parseClassCandidate(rest, guard)
      : parseFunctionCandidate(rest, guard);
    if (!parsed) return null;
    calleeCandidates = [parsed.candidate];
    pos += parsed.end;
  } else {
    const ident = /^[A-Za-z_$][\w$]*/.exec(arg.blank.slice(pos));
    if (ident) pos += ident[0].length;
    else if (arg.blank[pos] === '(' || arg.blank[pos] === '[' ||
        arg.blank[pos] === '{') {
      const closeCh = arg.blank[pos] === '(' ? ')'
        : arg.blank[pos] === '[' ? ']' : '}';
      const close = matchingIndex(arg.blank, pos,
        arg.blank[pos], closeCh);
      if (close === -1) return null;
      pos = close + 1;
    } else return null;
    for (;;) {
      const member = parseMember(arg.code, arg.blank, pos);
      if (!member) break;
      let j = member.end;
      while (j < arg.blank.length && /\s/.test(arg.blank[j])) {
        j++;
      }
      // A call here belongs to the callee expression
      // only when constructor arguments follow it
      // (new [Set][0](...) is member then arguments);
      // member accesses themselves never call.
      pos = member.end;
      if (arg.blank[j] === '(') break;
    }
  }
  const callee = sliceArg(arg, calleeStart, pos);
  let args = [];
  let end = pos;
  let j = pos;
  while (j < arg.blank.length && /\s/.test(arg.blank[j])) j++;
  if (arg.blank[j] === '(') {
    const close = matchingIndex(arg.blank, j, '(', ')');
    if (close === -1) return null;
    args = splitCallArgs(arg.code, arg.blank, j) || [];
    end = close + 1;
  }
  const bases = (calleeCandidates ||
      parseValueCandidates(callee, guard + 1))
    .flatMap((candidate) =>
      constructCandidate(candidate, args, arg, guard));
  return { bases, end };
}
function parseValueCandidates(arg, guard = 0) {
  if (arg && arg.getterFn) {
    // A stored literal getter read without its
    // receiver (destructuring scan): its literal
    // return, this unknown.
    return parseValueCandidates(arg.getterFn, guard + 1)
      .flatMap((fn) => fn.kind === 'function'
        ? applyCallCandidate(fn, [], guard + 1)
        : [unknownCandidate(arg.getterFn)]);
  }
  arg = trimArg(arg);
  if (!arg.code || guard > 80) return [unknownCandidate(arg)];
  const literal = literalKeyValue(arg.code, arg.blank);
  if (literal !== null) {
    return [{ kind: 'literal', value: literal, text: arg }];
  }
  // Round 27 بسيط 4: an arrow expression body runs
  // to the end of the expression, so its ternary /
  // logical / assignment operators belong to the
  // body (() => x ? tauri : foo), not to a split
  // around the function. A block body is read after
  // those splits below, where operators after the
  // closing brace are outside the function.
  const earlyFn = parseFunctionCandidate(arg, guard);
  if (earlyFn && earlyFn.candidate.expressionBody) {
    return applySuffixes([earlyFn.candidate], arg,
      earlyFn.end, guard);
  }
  const comma = topLevelCommaParts(arg);
  if (comma) {
    return parseValueCandidates(comma[comma.length - 1],
      guard + 1);
  }
  const ternary = findTopLevelTernary(arg);
  const assign = findTopLevelAssign(arg);
  if (assign && (!ternary || assign.index < ternary.index)) {
    return assign.compound ? [unknownCandidate(arg)]
      : parseValueCandidates(assign.rhs, guard + 1);
  }
  if (ternary) {
    return ternary.parts.flatMap((p) =>
      parseValueCandidates(p, guard + 1));
  }
  const logical = topLevelLogicalParts(arg);
  if (logical) {
    return logical.flatMap((p) =>
      parseValueCandidates(p, guard + 1));
  }
  if (/^await(?=[\s(\[])/.test(arg.blank)) {
    // Round 29 بسيط 4: await unwraps a literal
    // promise identity (async method/function,
    // Array.fromAsync, Promise.resolve); a sync
    // identity awaited is itself.
    return parseValueCandidates(sliceArg(arg, 5,
      arg.blank.length), guard + 1)
      .flatMap((candidate) => candidate.kind === 'promise'
        ? candidate.values : [candidate]);
  }
  if (arg.blank[0] === '(' &&
      matchingIndex(arg.blank, 0, '(', ')') ===
        arg.blank.length - 1) {
    return parseValueCandidates(sliceArg(arg, 1,
      arg.blank.length - 1), guard + 1);
  }
  if (arg.blank[0] === '[' &&
      matchingIndex(arg.blank, 0, '[', ']') ===
        arg.blank.length - 1) {
    return [makeArrayCandidate(arg)];
  }
  if (arg.blank[0] === '{' &&
      matchingIndex(arg.blank, 0, '{', '}') ===
        arg.blank.length - 1) {
    return [makeObjectCandidate(arg)];
  }
  // Round 27 بسيط 4: a literal function or a literal
  // container construction at the start, with the
  // same member/call suffixes as any primary:
  // (() => tauri)().event, new WeakRef(tauri)
  // .deref().event, new Map([[0, tauri]]).values()
  // .next().value.event.
  const fn = parseFunctionCandidate(arg, guard);
  if (fn) return applySuffixes([fn.candidate], arg, fn.end,
    guard);
  const cls = parseClassCandidate(arg, guard);
  if (cls) return applySuffixes([cls.candidate], arg, cls.end,
    guard);
  const constructed = parseNewCandidate(arg, guard);
  if (constructed) {
    return applySuffixes(constructed.bases, arg,
      constructed.end, guard);
  }
  // Primary plus member accesses, where the primary may
  // itself be a wrapped expression: (Reflect).get,
  // [tauri][0].event, ({a: x}).a, foo().bar (unknown).
  let bases;
  let pos;
  if (arg.code[0] === '`') {
    const info = templateLiteralEnd(arg, 0);
    if (!info) return [unknownCandidate(arg)];
    return applySuffixes([unknownCandidate(arg)], arg,
      info.end + 1, guard);
  }
  const ident = /^[A-Za-z_$][\w$]*/.exec(arg.blank);
  if (ident) {
    if (ident[0] === 'function' || ident[0] === 'class') {
      return [unknownCandidate(arg)];
    }
    // Round 28 بسيط 4: a literal class/function
    // declaration read by its declared name resolves
    // to the declaration itself; any other name is
    // the chain it spells (an alias variable stays
    // the dataflow boundary).
    const declared = literalDeclarationCandidates(ident[0],
      guard + 1);
    bases = declared.length ? declared
      : [{ kind: 'chain',
          chain: [{ names: [ident[0]] }], text: arg }];
    pos = ident[0].length;
  } else if (arg.blank[0] === '(' || arg.blank[0] === '[' ||
      arg.blank[0] === '{') {
    const closeCh = arg.blank[0] === '(' ? ')'
      : arg.blank[0] === '[' ? ']' : '}';
    const close = matchingIndex(arg.blank, 0, arg.blank[0],
      closeCh);
    if (close === -1) return [unknownCandidate(arg)];
    const primary = sliceArg(arg, 0, close + 1);
    bases = arg.blank[0] === '('
      ? parseValueCandidates(sliceArg(primary, 1, close),
          guard + 1)
      : arg.blank[0] === '[' ? [makeArrayCandidate(primary)]
      : [makeObjectCandidate(primary)];
    pos = close + 1;
  } else return [unknownCandidate(arg)];
  return applySuffixes(bases, arg, pos, guard);
}
function literalValuesExpr(arg) {
  // Every literal string/integer value the expression
  // can hold, with null for a non-literal possibility:
  // 'lis' + 'ten', ['once'][0], (0, 'once'),
  // 'listen' || 'once', 0, (0).
  const trimmed = trimArg(arg);
  if (/^-?\d+$/.test(trimmed.blank)) return [trimmed.blank];
  const values = [];
  for (const candidate of parseValueCandidates(arg)) {
    let value = null;
    if (candidate.kind === 'literal') value = candidate.value;
    else {
      const t = trimArg(candidate.text);
      if (/^-?\d+$/.test(t.blank)) value = t.blank;
      else value = literalKeyValue(t.code, t.blank);
    }
    if (!values.includes(value)) values.push(value);
  }
  return values.length ? values : [null];
}
function matchingPairs(blank) {
  const pairs = new Map();
  const stack = [];
  const openFor = { ')': '(', ']': '[', '}': '{' };
  for (let i = 0; i < blank.length; i++) {
    const ch = blank[i];
    if (ch === '(' || ch === '[' || ch === '{') {
      stack.push(i);
    } else if (openFor[ch]) {
      for (let s = stack.length - 1; s >= 0; s--) {
        if (blank[stack[s]] === openFor[ch]) {
          pairs.set(stack[s], i);
          pairs.set(i, stack[s]);
          stack.length = s;
          break;
        }
      }
    }
  }
  return pairs;
}
const EXPR_STOP_WORDS = new Set(['return', 'typeof', 'void',
  'delete', 'new', 'await', 'yield', 'case', 'throw', 'in',
  'instanceof', 'else', 'do', 'if', 'for', 'while',
  'switch', 'catch', 'with', 'function', 'var', 'let',
  'const', 'class', 'extends', 'import', 'export',
  'default']);
const CONTROL_WORDS = new Set(['if', 'for', 'while',
  'switch', 'with', 'catch']);
function wordBefore(blank, end) {
  let j = end;
  while (j > 0 && /\s/.test(blank[j - 1])) j--;
  let k = j;
  while (k > 0 && /[\w$]/.test(blank[k - 1])) k--;
  return k === j ? null : { word: blank.slice(k, j),
    start: k, end: j };
}
function extractExprBefore(code, blank, endIdx, pairs) {
  // The postfix expression ending at endIdx (a callee
  // before '(' or a receiver before '['), read backward
  // segment by segment: member chains, grouping/array/
  // object primaries and call/index segments are part of
  // it; an adjacent primary or keyword before it is not
  // (return (Reflect).get, if (x) Reflect.get,
  // x in ['listen'] -- the last has no receiver at all).
  let end = endIdx;
  while (end > 0 && /\s/.test(blank[end - 1]) &&
      code[end - 1] !== '`') end--;
  if (!end) return null;
  // Round 28 بسيط 4: a bare literal function/class
  // callee (new function () { return tauri; }().event,
  // new class { constructor() { return tauri; } }()
  // .event) starts at its new, however far its body
  // brace stands from it; a statement boundary
  // between the new and the body disqualifies it.
  const newConstructStart = (bodyOpen) => {
    const head = blank.slice(0, bodyOpen);
    const re = /\bnew\s+(?:async\s+)?(?:function|class)\b/g;
    let match = null;
    let m;
    while ((m = re.exec(head)) !== null) match = m;
    if (!match) return -1;
    let depth = 0;
    for (let j = match.index + match[0].length;
        j < bodyOpen; j++) {
      const c = blank[j];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (c === ';' && depth === 0) return -1;
    }
    return match.index;
  };
  let pos = end;
  for (;;) {
    // Whitespace before a '.'/'?.' segment join is
    // part of the same chain (tauri . event,
    // tauri ?. event), as parseMember reads it
    // forward; without this the backward read stops
    // at the dot and loses the receiver.
    while (pos > 0 && /\s/.test(blank[pos - 1]) &&
        code[pos - 1] !== '`') pos--;
    if (pos <= 0) break;
    const ch = blank[pos - 1];
    let segmentStart;
    let templateSegment = false;
    if (code[pos - 1] === '`' && blank[pos - 1] === ' ') {
      // Round 33 بسيط 3: a template literal segment
      // and the tag expression before it are one
      // postfix expression (((s, ...v) => v[0])
      // `${tauri}`.event = {}); a plain template
      // after a keyword/control condition/block is a
      // string statement, not a tag.
      segmentStart = templateLiteralStart(code, blank, pos,
        pairs);
      if (segmentStart === -1) {
        if (pos === end) return null;
        break;
      }
      templateSegment = true;
    } else if (ch === ')' || ch === ']' || ch === '}') {
      const open = pairs.get(pos - 1);
      if (open === undefined) return null;
      segmentStart = open;
    } else if (/[\w$]/.test(ch)) {
      const w = wordBefore(blank, pos);
      if (!w) return null;
      if (EXPR_STOP_WORDS.has(w.word)) {
        let j = w.start;
        while (j > 0 && /\s/.test(blank[j - 1])) j--;
        if (!(j > 0 && blank[j - 1] === '.')) {
          // A keyword is not a receiver/callee, and a
          // member named like one (obj.in) reaches here
          // only with its dot, handled above.
          if (pos === end) return null;
          pos = w.end;
          break;
        }
      }
      segmentStart = w.start;
      if (segmentStart > 0 &&
          blank[segmentStart - 1] === '#') segmentStart--;
    } else break;
    let j = segmentStart;
    while (j > 0 && /\s/.test(blank[j - 1]) &&
        code[j - 1] !== '`') j--;
    if (templateSegment) {
      const tagWord = wordBefore(blank, j);
      let plainTemplate = false;
      if (tagWord && EXPR_STOP_WORDS.has(tagWord.word)) {
        let beforeWord = tagWord.start;
        while (beforeWord > 0 &&
            /\s/.test(blank[beforeWord - 1])) beforeWord--;
        plainTemplate = !(beforeWord > 0 &&
          blank[beforeWord - 1] === '.');
      }
      if (!plainTemplate && j > 0 && blank[j - 1] === ')') {
        const open = pairs.get(j - 1);
        const before = open === undefined
          ? null : wordBefore(blank, open);
        if (before && CONTROL_WORDS.has(before.word)) {
          let beforeWord = before.start;
          while (beforeWord > 0 &&
              /\s/.test(blank[beforeWord - 1])) beforeWord--;
          plainTemplate = !(beforeWord > 0 &&
            blank[beforeWord - 1] === '.');
        }
      }
      if (!plainTemplate && j > 0 && blank[j - 1] === '}') {
        const open = pairs.get(j - 1);
        if (open !== undefined) {
          let k = open;
          while (k > 0 && /\s/.test(blank[k - 1])) k--;
          const prevCh = k > 0 ? blank[k - 1] : '';
          const prevWord = wordBefore(blank, open);
          plainTemplate = prevCh === '' || prevCh === ')' ||
            prevCh === ';' || prevCh === '{' ||
            prevCh === '}' ||
            blank.slice(k - 2, k) === '=>' ||
            !!(prevWord &&
              (['else', 'do', 'try', 'finally']
                .includes(prevWord.word) ||
               !EXPR_STOP_WORDS.has(prevWord.word)));
        }
      }
      if (!plainTemplate && j > 0 &&
          (/[\w$)\]}]/.test(blank[j - 1]) ||
           code[j - 1] === '`')) {
        pos = j;
        continue;
      }
      pos = segmentStart;
      break;
    }
    if (j >= 2 && blank.slice(j - 2, j) === '?.') {
      pos = j - 2;
      continue;
    }
    if (j > 0 && blank[j - 1] === '.') {
      pos = j - 1;
      continue;
    }
    if (ch === ']' || ch === ')') {
      // Index/call segment: the receiver/callee before
      // it belongs to the same expression
      // (window['Reflect'], foo()[0], [x][0]), unless
      // what precedes is a keyword or a control-flow
      // condition (return [x][0].get, if (x) [y][0]).
      if (j > 0 && /[\w$]/.test(blank[j - 1])) {
        const w = wordBefore(blank, j);
        // Round 28 بسيط 4: a method named like a
        // keyword ([foo28].with(0, tauri)[0]) is a
        // member name when its dot precedes it.
        let beforeWord = w ? w.start : 0;
        while (beforeWord > 0 &&
            /\s/.test(blank[beforeWord - 1])) beforeWord--;
        if (w && (!EXPR_STOP_WORDS.has(w.word) ||
            (beforeWord > 0 &&
             blank[beforeWord - 1] === '.'))) {
          pos = j;
          continue;
        }
      } else if (j > 0 &&
          (blank[j - 1] === ']' || blank[j - 1] === ')' ||
           blank[j - 1] === '}')) {
        const prevOpen = pairs.get(j - 1);
        const before = prevOpen === undefined
          ? null : wordBefore(blank, prevOpen);
        // Round 27 بسيط 4: a } that closes a block
        // (function/if/try body, a bare block) is not
        // an object-literal receiver for a statement
        // starting with [ or ( right after it
        // (} [...new Set([tauri])][0].event = {}):
        // swallowing the block made the extracted
        // target start at the block's { and resolve
        // to unknown. An object literal's { follows
        // an operator/keyword (return {a: x}['a']),
        // a block's follows ), ;, {, }, a name, or
        // else/do/try/finally.
        let blockClose = false;
        if (blank[j - 1] === '}' && prevOpen !== undefined) {
          let k = prevOpen;
          while (k > 0 && /\s/.test(blank[k - 1])) k--;
          const prevCh = k > 0 ? blank[k - 1] : '';
          const prevWord = wordBefore(blank, prevOpen);
          blockClose = prevCh === '' || prevCh === ')' ||
            prevCh === ';' || prevCh === '{' ||
            prevCh === '}' ||
            blank.slice(k - 2, k) === '=>' ||
            (prevWord &&
              (['else', 'do', 'try', 'finally']
                .includes(prevWord.word) ||
               !EXPR_STOP_WORDS.has(prevWord.word)));
          if (blockClose &&
              newConstructStart(prevOpen) !== -1) {
            blockClose = false;
          }
        }
        let beforeControl = before ? before.start : 0;
        while (beforeControl > 0 &&
            /\s/.test(blank[beforeControl - 1])) {
          beforeControl--;
        }
        const controlCondition = before &&
          CONTROL_WORDS.has(before.word) &&
          !(beforeControl > 0 &&
            blank[beforeControl - 1] === '.');
        if (!blockClose && !controlCondition) {
          pos = j;
          continue;
        }
      }
    }
    pos = segmentStart;
    // Round 27 بسيط 4: a constructor callee keeps its
    // new (new WeakRef(tauri).deref().event,
    // new Map([[0, tauri]]).values()...), or the
    // backward read loses the construction and the
    // receiver no longer resolves.
    const before = wordBefore(blank, segmentStart);
    if (before && before.word === 'new') {
      let k = before.start;
      while (k > 0 && /\s/.test(blank[k - 1])) k--;
      if (!(k > 0 && blank[k - 1] === '.')) pos = before.start;
    }
    if (ch === '}') {
      const constructStart = newConstructStart(segmentStart);
      if (constructStart !== -1) pos = constructStart;
    }
    break;
  }
  let start = pos;
  while (start < end && /\s/.test(blank[start])) start++;
  if (start >= end) return null;
  return { code: code.slice(start, end),
    blank: blank.slice(start, end), start, end };
}
function chainText(chain) {
  return chain.map((seg) => seg.names
    ? seg.names.map((n) => n === null ? '[computed]' : n)
        .join('/')
    : '[computed]').join('.');
}
function bracketAccessProblems(code, blank) {
  registerLiteralDeclarations(code, blank);
  // Round 23: the receiver is unwrapped like every
  // other position, so (tauri.event)['once'],
  // [tauri.event][0]['once'], (0,tauri.event)['once'],
  // [tauri][0].event['once'] and their combinations are
  // computed access on the bridge, whatever the key.
  // An array literal (['listen']) or a computed object
  // key ({['listen']: 1}) is not member access and
  // stays green, as do benign keys on generic
  // receivers (el['hijri-date']).
  const problems = [];
  const pairs = matchingPairs(blank);
  for (let i = 0; i < blank.length; i++) {
    if (blank[i] !== '[') continue;
    const close = pairs.get(i);
    if (close === undefined) continue;
    let receiverEnd = i;
    let j = i;
    while (j > 0 && /\s/.test(blank[j - 1])) j--;
    if (j >= 2 && blank.slice(j - 2, j) === '?.') {
      receiverEnd = j - 2;
    }
    let receiver = extractExprBefore(code, blank,
      receiverEnd, pairs);
    if (receiver && receiver.blank[0] === '(' &&
        matchingIndex(receiver.blank, 0, '(', ')') ===
          receiver.blank.length - 1) {
      // if (x) ['listen'] is an array-literal statement,
      // not member access on the condition.
      const before = wordBefore(blank, receiver.start);
      if (before && CONTROL_WORDS.has(before.word)) {
        receiver = null;
      }
    }
    if (!receiver) {
      // A string/template receiver is blanked in blank;
      // its closing quote in code still marks member
      // access ('x'['listen']).
      let k = receiverEnd - 1;
      while (k >= 0 && /\s/.test(code[k])) k--;
      if (!(k >= 0 && (code[k] === "'" || code[k] === '"' ||
          code[k] === '`'))) continue;
    }
    const keyArg = { code: code.slice(i + 1, close),
      blank: blank.slice(i + 1, close) };
    let flagged = false;
    if (receiver) {
      for (const candidate of parseValueCandidates(receiver)) {
        if (candidate.kind !== 'chain') continue;
        const root = candidate.chain[0].names || [];
        if (root.some((n) => ['tauri', 'window',
            '__TAURI__', 'globalThis'].includes(n))) {
          problems.push('computed access on ' +
            chainText(candidate.chain) +
            '[...] is not a reviewed form');
          flagged = true;
          break;
        }
      }
    }
    if (flagged) continue;
    const bridgeKey = literalValuesExpr(keyArg)
      .find((v) => v !== null && BRIDGE_KEY_NAMES.has(v));
    if (bridgeKey !== undefined) {
      problems.push('computed bridge name key ' +
        JSON.stringify(bridgeKey));
    }
  }
  return problems;
}
// Round 20 بسيط 2: Reflect key-methods spelled a bridge
// name past the word/bracket scans --
// Reflect.get(tauri.event, 'lis' + 'ten') and 'em' + 'it'
// passed analyzeWindow with [] (the direct 'listen'
// string was already banned above, the compound key was
// not). Every Reflect method that takes a key (get/set/
// has/defineProperty/deleteProperty/
// getOwnPropertyDescriptor, dot/bracket/optional/
// compound method spelling, .call/.apply/.bind chains,
// and Reflect.apply(Reflect.get, ...) itself) is judged
// like the bracket scan: a literal/compound bridge-name
// key is banned on any receiver (foo['listen'] already
// is), and any key access on a bridge receiver
// (tauri/core/event/window/globalThis/__TAURI__ chains)
// is unreviewed whatever the key -- tauri.event['once']
// is already rejected as computed access, so
// Reflect.get(tauri.event, 'once') must not be the
// adjacent spelling that slips. Object.
// getOwnPropertyDescriptor is the same key-method family
// on the same receivers. Generic receivers with
// non-bridge keys stay green; no shipped file uses
// Reflect at all. Aliased Reflect (var g = Reflect.get)
// remains the documented dataflow boundary.
// Round 25 بسيط 7: the prototype / extensibility
// writes join both lists -- setPrototypeOf, freeze,
// seal and preventExtensions on a bridge target
// (Object.setPrototypeOf(tauri.event, {}),
// Reflect.setPrototypeOf(tauri.event, {}),
// Object.freeze(tauri.event)) are the same unreviewed
// write surface on the bridge object itself that
// defineProperty closed in round 24, judged however
// the receiver, method and target are wrapped and
// through .call/.apply/.bind and Reflect.apply
// chains like every method here. Reflect has no
// freeze/seal of its own; naming them there too only
// flags the same attempt on a bridge target. An
// ordinary non-bridge target stays green.
const REFLECT_KEY_METHODS = new Set(['get', 'set', 'has',
  'defineProperty', 'deleteProperty',
  'getOwnPropertyDescriptor', 'setPrototypeOf', 'freeze',
  'seal', 'preventExtensions']);
// Round 24 بسيط 5: the Object counterparts that write
// to a target -- defineProperty / defineProperties /
// assign on a bridge target (tauri.event and siblings,
// wrapped in the parseValueCandidates forms) replace
// or shadow bridge members
// exactly like Reflect.defineProperty, which was
// judged since round 20 while the Object spelling
// passed. Judged on the target whatever the key /
// properties / source; an ordinary non-bridge target
// stays green (shipped Object.assign onto plain
// objects included). Object.assign({}, tauri.event)
// copies the bridge: the copy in place is caught by
// the once/listen word pins and the bridge-key scan,
// an aliased copy used through a computed key stays
// the documented dataflow boundary.
const OBJECT_KEY_METHODS = new Set(['getOwnPropertyDescriptor',
  'defineProperty', 'defineProperties', 'assign',
  'setPrototypeOf', 'freeze', 'seal', 'preventExtensions']);
function splitCallArgs(code, blank, openIdx) {
  // Top-level arguments of the call whose '(' is at
  // openIdx, as { code, blank } pairs (structure from
  // blank, literal text from code), or null when
  // unbalanced. An empty call is [].
  const args = [];
  let depth = 0;
  let start = openIdx + 1;
  for (let j = openIdx; j < blank.length; j++) {
    const ch = blank[j];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth--;
      if (depth === 0) {
        const last = { code: code.slice(start, j),
          blank: blank.slice(start, j) };
        if (args.length || /\S/.test(last.blank) ||
            /['"`]/.test(last.code)) args.push(last);
        return args;
      }
      if (depth < 0) return null;
    } else if (ch === ',' && depth === 1) {
      args.push({ code: code.slice(start, j),
        blank: blank.slice(start, j) });
      start = j + 1;
    }
  }
  return null;
}
function parseMember(code, blank, pos) {
  // One member access at pos: .name, ?.name, [key] or
  // ?.[key], whitespace tolerated. Returns
  // { name, names, end }: names is every literal value
  // the key can hold (round 23: a wrapped key such as
  // [['ge' + 't'][0]] or [(0, 'get')] resolves like the
  // plain spelling), with null for a computed
  // non-literal possibility; name is the single value
  // or null. Null when no member follows.
  let j = pos;
  while (j < blank.length && /\s/.test(blank[j])) j++;
  let bracket = false;
  if (blank.slice(j, j + 2) === '?.') {
    j += 2;
    while (j < blank.length && /\s/.test(blank[j])) j++;
    if (blank[j] === '[') bracket = true;
  } else if (blank[j] === '.') {
    j++;
    while (j < blank.length && /\s/.test(blank[j])) j++;
  } else if (blank[j] === '[') bracket = true;
  else return null;
  if (bracket) {
    const close = matchingIndex(blank, j, '[', ']');
    if (close === -1) return null;
    const key = { code: code.slice(j + 1, close),
      blank: blank.slice(j + 1, close) };
    // Round 28 بسيط 4: [Symbol.iterator] names the
    // well-known symbol, not a computed unknown.
    const symbol = symbolKeyName(key);
    const names = symbol ? [symbol] : literalValuesExpr(key);
    return { name: names.length === 1 ? names[0] : null,
      names, end: close + 1 };
  }
  const m = /^(?:[A-Za-z_$][\w$]*|#[A-Za-z_$][\w$]*)/
    .exec(blank.slice(j));
  if (!m) return null;
  return { name: m[0], names: [m[0]], end: j + m[0].length };
}
function arrayLiteralArgs(arg) {
  // Elements of a literal array argument as
  // { code, blank } pairs, or null when the argument
  // is not one plain array literal. Round 23: the
  // array itself may be wrapped (([target, key]),
  // [[target, key]][0], (0, [target, key])) and
  // resolves through the same unwrapping; a spread of
  // a non-literal stays null.
  const candidates = parseValueCandidates(arg);
  if (candidates.length !== 1 ||
      candidates[0].kind !== 'array' ||
      candidates[0].spreadUnknown) return null;
  return candidates[0].elems;
}
function expandSpreadArgs(args) {
  // A literal spread argument ...[...] expands to its
  // elements before judging; a spread of anything else
  // (...arr) is not a plain literal list. Returns the
  // expanded arguments, or null for a non-literal
  // spread.
  const out = [];
  for (const arg of args) {
    const at = arg.blank.search(/\S/);
    if (at === -1 || !arg.blank.startsWith('...', at)) {
      out.push(arg);
      continue;
    }
    const elems = arrayLiteralArgs({
      code: arg.code.slice(at + 3),
      blank: arg.blank.slice(at + 3)
    });
    if (!elems) return null;
    out.push(...elems);
  }
  return out;
}
function resolveCallChain(suffixes, rawArgs) {
  // Effective arguments reaching the base key-method
  // through a .call/.apply/.bind suffix chain, or null
  // when an apply array / spread is not a plain
  // literal. Round 22 بسيط 1: the old per-layer
  // thisArg slice stopped at two layers, so a third
  // .call (Reflect.get.call.call.call(Reflect.get,
  // null, tauri.event, 'lis' + 'ten')), bind.bind.call
  // and the descriptor third chain ate the target/key
  // arguments themselves and passed; a literal spread
  // (Reflect.get(...[tauri.event, 'lis' + 'ten']),
  // Reflect.get.call(null, ...[...])) likewise reached
  // judge unexpanded. This is the receiver model
  // offline's callChainEffective already uses: the
  // callable is a node (the method, an op function, or
  // a bound callable carrying presets) and each
  // invocation carries its receiver, so a chain of any
  // length resolves -- every .call member is the same
  // Function.prototype.call, invoking the receiver op
  // with the first argument as its receiver (spelled
  // as the method in these forms; as before that
  // spelling is not re-verified, the key position is
  // judged strictly). A bind whose presets already fix
  // target+key is judged even if the bound function is
  // called elsewhere. Bounds, as documented: an alias
  // of the method itself is dataflow outside this scan.
  const methodNode = { type: 'method' };
  const invoke = (current, receiver, args) => {
    const expanded = expandSpreadArgs(args);
    if (!expanded) return null; // non-literal spread
    if (current.type === 'method') {
      return { effective: expanded };
    }
    if (current.type === 'bound') {
      return invoke(current.inner, current.boundThis,
        current.presetArgs.concat(expanded));
    }
    if (current.op === 'call') {
      return invoke(receiver, methodNode,
        expanded.slice(1));
    }
    if (current.op === 'apply') {
      const elems = expanded.length > 1
        ? arrayLiteralArgs(expanded[1]) : null;
      if (!elems) return null; // non-literal apply list
      return invoke(receiver, methodNode, elems);
    }
    // bind: a bound callable, not yet invoked; its
    // presets are every argument after the thisArg.
    return { node: { type: 'bound', inner: receiver,
      boundThis: methodNode,
      presetArgs: expanded.slice(1) } };
  };
  let node = methodNode;
  let thisNode = methodNode;
  for (const suffix of suffixes) {
    thisNode = node;
    node = { type: 'op', op: suffix };
  }
  const result = invoke(node, thisNode, rawArgs);
  if (!result) return null;
  if (result.effective) return result.effective;
  // A bound callable: judge the target+key its presets
  // already fix, called elsewhere or not.
  const fixed = invoke(result.node, methodNode, []);
  return fixed && fixed.effective ? fixed.effective : null;
}
function matchKeyMethodChain(chain) {
  // Every reading of a chain as Reflect/Object plus a
  // key-method (or Reflect.apply) plus a .call/.apply/
  // .bind suffix chain: Reflect.get, window['Reflect']
  // .get, foo.Object.getOwnPropertyDescriptor,
  // Reflect[computed], Reflect.get.call. A computed
  // suffix could be any of call/apply/bind, so each
  // reading is returned and judged.
  const matches = [];
  for (let s = 0; s + 1 < chain.length; s++) {
    const segNames = chain[s].names;
    if (!segNames) continue;
    const object = segNames.includes('Reflect') ? 'Reflect'
      : segNames.includes('Object') ? 'Object' : null;
    if (!object) continue;
    const methodNames = chain[s + 1].names;
    const suffixSegs = chain.slice(s + 2);
    let combos = [[]];
    let valid = true;
    for (const seg of suffixSegs) {
      const options = !seg.names || seg.names.includes(null)
        ? ['call', 'apply', 'bind']
        : seg.names.filter((n) =>
            ['call', 'apply', 'bind'].includes(n));
      if (!options.length) { valid = false; break; }
      if (combos.length * options.length > 81) {
        // Pathological computed suffixes: judge the
        // uniform readings rather than exploding.
        combos = [['call'], ['apply'], ['bind']]
          .map((c) => Array(suffixSegs.length).fill(c[0]));
        break;
      }
      combos = combos.flatMap((c) =>
        options.map((o) => c.concat([o])));
    }
    if (!valid) continue;
    const methods = [];
    if (!methodNames || methodNames.includes(null)) {
      methods.push('[computed]');
    }
    for (const name of methodNames || []) {
      if (name === null) continue;
      if (object === 'Reflect' &&
          (REFLECT_KEY_METHODS.has(name) || name === 'apply')) {
        methods.push(name);
      }
      if (object === 'Object' &&
          OBJECT_KEY_METHODS.has(name)) {
        methods.push(name);
      }
    }
    for (const method of methods) {
      for (const suffixes of combos) {
        matches.push({ object, method, suffixes });
      }
    }
  }
  return matches;
}
function reflectKeyProblems(code, blank) {
  registerLiteralDeclarations(code, blank);
  const problems = [];
  const seen = new Set();
  const push = (msg) => {
    if (!seen.has(msg)) { seen.add(msg); problems.push(msg); }
  };
  const judge = (label, target, key) => {
    if (!target) return;
    const keyValues = key ? literalValuesExpr(key) : [];
    const bridgeKey = keyValues.find((v) => v !== null &&
      BRIDGE_KEY_NAMES.has(v));
    if (bridgeKey !== undefined) {
      push(label + ' with bridge name key ' +
        JSON.stringify(bridgeKey));
      return;
    }
    // Round 23: the target is unwrapped, so a wrapped
    // bridge receiver is judged with any key, exactly
    // like the plain spelling; a wrapped generic
    // receiver with a benign key stays green.
    for (const candidate of parseValueCandidates(target)) {
      if (candidate.kind !== 'chain') continue;
      const root = candidate.chain[0].names || [];
      if (root.some((n) => ['tauri', 'core', 'event',
          'window', 'globalThis', '__TAURI__'].includes(n))) {
        push(label + ' on bridge receiver ' +
          chainText(candidate.chain) +
          ' is not a reviewed form');
        return;
      }
    }
  };
  const nonLiteral = (label, rawArgs) => {
    // An apply/spread list that is not a plain literal:
    // flag only when a bridge receiver or bridge key
    // is visible in the call text.
    const text = rawArgs.map((a) => a.blank).join(',');
    const codeText = rawArgs.map((a) => a.code).join(',');
    if (/\b(?:tauri|window|globalThis|__TAURI__)\b/
        .test(text) ||
        [...BRIDGE_KEY_NAMES].some((n) =>
          codeText.includes("'" + n + "'") ||
          codeText.includes('"' + n + '"'))) {
      push(label +
        ' with a non-literal argument list is not a ' +
        'reviewed form');
    }
  };
  const judgeApply = (args, depth) => {
    // Reflect.apply(fn, thisArg, [target, key]): judge
    // only when the applied function is itself a
    // Reflect/Object key-method reference -- wrapped
    // however the callee may be wrapped (round 23:
    // (Reflect.get), [Reflect.get][0], (0,Reflect.get),
    // ((Reflect).get), [Reflect][0].get, a .call/.bind
    // suffix on the function, or Reflect.apply itself).
    if (!args[0] || depth > 8) return;
    for (const candidate of parseValueCandidates(args[0])) {
      if (candidate.kind !== 'chain') continue;
      for (const match of matchKeyMethodChain(
          candidate.chain)) {
        const label = 'Reflect.apply(' + match.object + '.' +
          match.method + ')';
        const elems = args[2]
          ? arrayLiteralArgs(args[2]) : null;
        if (!elems) {
          push(label +
            ' with a non-literal argument list is not a ' +
            'reviewed form');
          continue;
        }
        const effective = resolveCallChain(match.suffixes,
          elems);
        if (!effective) { nonLiteral(label, elems); continue; }
        if (match.method === 'apply') {
          judgeApply(effective, depth + 1);
        } else if (match.method === '[computed]') {
          judge(label, effective[0], effective[1]);
          judgeApply(effective, depth + 1);
        } else judge(label, effective[0], effective[1]);
      }
    }
  };
  // Round 23: scan call sites and unwrap the callee,
  // instead of starting at the Reflect/Object word and
  // parsing forward -- (Reflect).get(...),
  // (Reflect.get)(...), [Reflect][0].get(...),
  // (0,Reflect).get(...), ((Object))
  // .getOwnPropertyDescriptor(...), (Reflect.apply)
  // (...) and every combination resolve to the same
  // chain as the plain spelling. A mere reference
  // (var g = (Reflect).get) is not a call site and
  // stays the documented alias boundary.
  const pairs = matchingPairs(blank);
  for (let j = 0; j < blank.length; j++) {
    if (blank[j] !== '(') continue;
    let calleeEnd = j;
    let k = j;
    while (k > 0 && /\s/.test(blank[k - 1])) k--;
    if (k >= 2 && blank.slice(k - 2, k) === '?.') {
      calleeEnd = k - 2;
    }
    const callee = extractExprBefore(code, blank, calleeEnd,
      pairs);
    if (!callee) continue;
    const matches = [];
    for (const candidate of parseValueCandidates(callee)) {
      if (candidate.kind === 'chain') {
        matches.push(...matchKeyMethodChain(candidate.chain));
      }
    }
    if (!matches.length) continue;
    const rawArgs = splitCallArgs(code, blank, j);
    if (!rawArgs) continue;
    for (const match of matches) {
      const label = match.object + '.' + match.method;
      const args = resolveCallChain(match.suffixes, rawArgs);
      if (!args) { nonLiteral(label, rawArgs); continue; }
      if (match.method === 'apply') judgeApply(args, 0);
      else if (match.method === '[computed]') {
        judge(label, args[0], args[1]);
        judgeApply(args, 0);
      } else judge(label, args[0], args[1]);
    }
  }
  return problems;
}
function bridgeDestructureProblems(code, blank) {
  registerLiteralDeclarations(code, blank);
  // Round 24 بسيط 5: destructuring in place extracts
  // bridge members past the word scans when the key
  // is computed compound (const { ['on' + 'ce']: f } =
  // tauri.event) -- the plain { once } / { event }
  // spellings already trip the once word pin, but the
  // extraction itself is unreviewed whatever the key,
  // like computed access on the bridge. An object
  // pattern whose right-hand side is a bridge chain
  // (wrapped however: [tauri.event][0], (0, tauri),
  // tauri.event || tauri.event) or a literal copy of
  // it ({ ...tauri.event }, Object.assign({},
  // tauri.event)) is flagged; destructuring an
  // ordinary object stays green, and no shipped file
  // destructures at all. A parameter pattern filled
  // by a caller stays the dataflow boundary.
  const problems = [];
  const pairs = matchingPairs(blank);
  for (let i = 0; i < blank.length; i++) {
    if (blank[i] !== '{') continue;
    const close = pairs.get(i);
    if (close === undefined) continue;
    let j = close + 1;
    while (j < blank.length && /\s/.test(blank[j])) j++;
    let rhsStart;
    if (blank[j] === '=' && blank[j + 1] !== '=' &&
        blank[j + 1] !== '>') rhsStart = j + 1;
    else if (/^(?:of|in)(?![\w$])/.test(blank.slice(j))) {
      // for (const { ['on' + 'ce']: f } of [tauri.event])
      rhsStart = j + 2;
    } else continue;
    while (rhsStart < blank.length &&
        /\s/.test(blank[rhsStart])) rhsStart++;
    // Right-hand side up to a top-level ; , or newline
    // (ASI) or an unmatched closing bracket.
    let depth = 0;
    let end = rhsStart;
    for (; end < blank.length; end++) {
      const ch = blank[end];
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 &&
          (ch === ';' || ch === ',' || ch === '\n')) break;
    }
    const rhs = { code: code.slice(rhsStart, end),
      blank: blank.slice(rhsStart, end) };
    // A bridge chain as the value itself or nested in
    // a literal array/object it is drawn from
    // (for-of over [tauri.event]).
    const holdsBridge = (candidates, guard) => guard > 8
      ? false : candidates.some((candidate) => {
        if (candidate.kind === 'chain') {
          return (candidate.chain[0].names || []).some(
            (n) => ['tauri', 'core', 'event', 'window',
              'globalThis', '__TAURI__'].includes(n));
        }
        if (candidate.kind === 'array') {
          return candidate.elems.some((elem) =>
            holdsBridge(parseValueCandidates(elem),
              guard + 1));
        }
        if (candidate.kind === 'object' ||
            candidate.kind === 'class') {
          const props = candidate.kind === 'object'
            ? candidate.props : candidate.staticProps;
          if (Object.values(props).some(
              (value) => holdsBridge(
                resolvePropCandidates(candidate, value,
                  guard + 1), guard + 1))) return true;
          // Round 29: a literal prototype holds the
          // bridge for destructuring extraction too.
          if (candidate.protoProps &&
              Object.values(candidate.protoProps).some(
                (value) => holdsBridge(
                  resolvePropCandidates(candidate, value,
                    guard + 1), guard + 1))) return true;
          return candidate.proto
            ? holdsBridge(
                parseValueCandidates(candidate.proto),
                guard + 1)
            : false;
        }
        // Round 27 بسيط 4: literal containers hold
        // the bridge the same way.
        if (candidate.kind === 'set' ||
            candidate.kind === 'iterator' ||
            candidate.kind === 'weakset') {
          return candidate.elems.some((elem) =>
            holdsBridge(parseValueCandidates(elem),
              guard + 1));
        }
        if (candidate.kind === 'map' ||
            candidate.kind === 'weakmap') {
          return candidate.entries.some((entry) =>
            holdsBridge(parseValueCandidates(entry.value),
              guard + 1));
        }
        if (candidate.kind === 'weakref') {
          return holdsBridge(
            parseValueCandidates(candidate.target),
            guard + 1);
        }
        return false;
      });
    let flagged = holdsBridge(parseValueCandidates(rhs), 0);
    if (!flagged &&
        (/\.\.\.\s*[[(]*\s*(?:tauri|window|globalThis|__TAURI__)\b/
          .test(rhs.blank) ||
         (/\bObject\s*\.\s*assign\s*\(/.test(rhs.blank) &&
          /\b(?:tauri|window|globalThis|__TAURI__)\b/
            .test(rhs.blank)))) {
      flagged = true; // destructuring a literal bridge copy
    }
    if (flagged) {
      problems.push('destructuring from the bridge (' +
        rhs.blank.trim().slice(0, 40) +
        ') is not a reviewed form');
    }
  }
  return problems;
}
function bridgeWriteProblems(code, blank) {
  registerLiteralDeclarations(code, blank);
  // Round 25 بسيط 4 + بسيط 7: the two write spellings
  // that are neither a Reflect/Object call nor a
  // counted listen/invoke site -- delete on a bridge
  // member (delete tauri.event; removes event before
  // the counted listen sites, while delete tauri.core
  // and delete tauri.event.listen were already caught
  // by their word pins) and __proto__ assignment on a
  // bridge receiver (tauri.event.__proto__ = {}).
  // Both operands/receivers are unwrapped with
  // parseValueCandidates like every other position,
  // so delete (tauri.event), delete ((tauri).event),
  // delete [tauri][0].event, delete tauri['event'],
  // delete tauri['ev' + 'ent'], (tauri.event)
  // .__proto__ = {}, [tauri.event][0].__proto__ = {}
  // and tauri.event['__pro' + 'to__'] = {} resolve to
  // the same bridge chain as the plain spelling.
  // Generic receivers stay green: the shipped
  // delete map[key] / delete merged[date] forms, an
  // ordinary obj.__proto__ assignment, a __proto__
  // read and a { __proto__: x } literal are not
  // bridge writes. An aliased bridge value
  // (var e = tauri.event; delete e.listen) stays the
  // documented dataflow boundary.
  // Round 26 بسيط 3: assignment replacing a bridge
  // member (tauri.event = {}; the counted listen
  // sites then throw, the direct sibling of delete
  // tauri.event) and any unreviewed member write on
  // the bridge chain (tauri.extra = 1,
  // tauri.event.extra = 1) join the same scan, with
  // the same unwrapping as delete -- grouped,
  // sequenced, logical, array/object-extracted,
  // bracket (plain/compound/template key) and
  // optional spellings, compound/logical assignment
  // and ++/-- included like __proto__ above, and a
  // destructuring target ([tauri.event] = pair,
  // ({ x: tauri.event } = pair)) judged by its
  // nested targets. window/globalThis qualify only
  // through __TAURI__ (window.__TAURI__.event = {}):
  // a plain window.<name> = assignment is the
  // shipped error-handler export
  // (window.MeeqatSettingsError = {...}) and stays
  // green, as do generic receivers, bridge reads
  // (Object.keys(tauri.event)) and comparisons.
  const problems = [];
  const seen = new Set();
  const push = (msg) => {
    if (!seen.has(msg)) { seen.add(msg); problems.push(msg); }
  };
  // Round 28 gap: for (const x28 of [tauri])
  // x28.event = {} -- a for-of/for-await binder over
  // a literal array/iterator holding the bridge (or
  // a member of it: tauri.event, window.__TAURI__)
  // is a literal extraction in place, like the
  // spread extraction already judged, not dataflow.
  // The binder (const/let/var, a bare assignment
  // target, and destructuring patterns that draw
  // the bridge out of a literal element) is bound
  // below with the range it can hold the bridge in:
  // the loop body for let/const, to the end of the
  // text for var / a bare target (both keep the
  // last value after the loop; the var range is
  // approximated scope-blind, and a shadowing
  // binding inside the body is still flagged as
  // unreviewed, like the declaration scan below).
  // A member write on the bound name inside that
  // range then judges like a write on the bridge
  // chain itself in every position this scan
  // covers (assignment, delete, ++/--, __proto__).
  // Reading the bound name, rebinding it, a loop
  // over a literal without the bridge, and an
  // alias through an outside variable
  // (const xs = [tauri]; for (const x of xs) ...)
  // stay green: the last is the documented
  // dataflow boundary.
  const boundEntries = [];
  const isBridgeChain = (candidate) => {
    if (!candidate || candidate.kind !== 'chain') {
      return false;
    }
    const root = candidate.chain[0].names || [];
    if (root.some((n) => ['tauri', 'core', 'event',
        '__TAURI__'].includes(n))) return true;
    const second = candidate.chain.length > 1
      ? candidate.chain[1].names || [] : [];
    return root.some((n) =>
      n === 'window' || n === 'globalThis') &&
      second.includes('__TAURI__');
  };
  // Round 29 بسيط 5: the same literal binding
  // through destructuring in place -- const [x] =
  // [tauri], [[x]], [, x] = [foo, tauri], a Set
  // source, destructured defaults (const [x = tauri]
  // = [], const { a: x = tauri } = {}), destructured
  // assignment, a destructured parameter default, a
  // destructured catch over a literal throw, a rest
  // binding (const [...x] = [tauri]; x[0].event = {})
  // and a member loop target (for (o.x of [tauri])
  // o.x.event = {}) -- binds the name/path to the
  // literal candidate(s) it can hold, exactly like
  // the round-28 for-of binder. Rebinding the bound
  // name itself, replacing a rest element
  // (x[0] = {}), reading it, a generic literal, and
  // an alias through an outside variable
  // (const t = tauri; t.event = {}) stay green.
  const candidateHoldsBridge = (candidate, guard = 0) => {
    if (!candidate || guard > 8) return false;
    if (isBridgeChain(candidate)) return true;
    if (candidate.kind === 'array' ||
        candidate.kind === 'set' ||
        candidate.kind === 'iterator' ||
        candidate.kind === 'weakset') {
      return candidate.elems.some((elem) =>
        parseValueCandidates(elem).some((c) =>
          candidateHoldsBridge(c, guard + 1)));
    }
    if (candidate.kind === 'map' ||
        candidate.kind === 'weakmap') {
      return candidate.entries.some((entry) =>
        parseValueCandidates(entry.value).some((c) =>
          candidateHoldsBridge(c, guard + 1)));
    }
    if (candidate.kind === 'object' ||
        candidate.kind === 'class') {
      const props = candidate.kind === 'object'
        ? candidate.props : candidate.staticProps;
      if (Object.values(props).some((value) =>
          resolvePropCandidates(candidate, value, guard + 1)
            .some((c) => candidateHoldsBridge(c,
              guard + 1)))) return true;
      if (candidate.protoProps &&
          Object.values(candidate.protoProps).some(
            (value) => resolvePropCandidates(candidate,
              value, guard + 1).some((c) =>
              candidateHoldsBridge(c, guard + 1)))) {
        return true;
      }
      if (candidate.proto) {
        return parseValueCandidates(candidate.proto)
          .some((c) => candidateHoldsBridge(c, guard + 1));
      }
      return false;
    }
    if (candidate.kind === 'weakref') {
      return parseValueCandidates(candidate.target)
        .some((c) => candidateHoldsBridge(c, guard + 1));
    }
    return false;
  };
  const segmentCandidates = (candidate, segment, guard) => {
    // Candidate values one member segment can read
    // from a bound literal container.
    const names = segment.names || [null];
    if (candidate.kind === 'array') {
      const results = [];
      for (const name of names) {
        if (name !== null && /^\d+$/.test(name)) {
          const index = parseInt(name, 10);
          if (index < candidate.elems.length) {
            results.push(...parseValueCandidates(
              candidate.elems[index]));
          } else if (candidate.spreadUnknown) {
            results.push(...candidate.elems.flatMap(
              (elem) => parseValueCandidates(elem)));
          }
        } else if (name !== null && candidate.props &&
            Object.hasOwn(candidate.props, name)) {
          results.push(...resolvePropCandidates(candidate,
            candidate.props[name], guard + 1));
        } else if (name === null) {
          results.push(...candidate.elems.flatMap(
            (elem) => parseValueCandidates(elem)));
          if (candidate.props) {
            results.push(...Object.values(candidate.props)
              .flatMap((value) => resolvePropCandidates(
                candidate, value, guard + 1)));
          }
        }
      }
      if (candidate.proto || candidate.protoProps) {
        results.push(...applyMemberCandidate(candidate,
          segment, guard + 1));
      }
      return results;
    }
    if (candidate.kind === 'object' ||
        candidate.kind === 'class') {
      return applyMemberCandidate(candidate, segment,
        guard + 1);
    }
    return [];
  };
  const segmentsWriteBridge = (candidates, segments,
      guard = 0) => {
    if (guard > 8) return false;
    return candidates.some((candidate) => {
      if (candidate.inherited) return false;
      if (isBridgeChain(candidate)) {
        return segments.length >= 1;
      }
      if (!segments.length) return false;
      return segmentsWriteBridge(
        segmentCandidates(candidate, segments[0], guard),
        segments.slice(1), guard + 1);
    });
  };
  const segmentsAreBridgeObject = (candidates, segments,
      guard = 0) => {
    if (guard > 8) return false;
    return candidates.some((candidate) => {
      if (isBridgeChain(candidate)) return true;
      if (!segments.length) return false;
      return segmentsAreBridgeObject(
        segmentCandidates(candidate, segments[0], guard),
        segments.slice(1), guard + 1);
    });
  };
  const boundChainCheck = (chain, pos, check) =>
    boundEntries.some((entry) => {
      if (pos !== undefined &&
          (pos < entry.start || pos >= entry.end)) {
        return false;
      }
      if (chain.length < entry.path.length) return false;
      for (let i = 0; i < entry.path.length; i++) {
        const names = chain[i].names || [];
        if (!names.includes(entry.path[i])) return false;
      }
      return check(entry.candidates,
        chain.slice(entry.path.length));
    });
  const boundChainWrite = (chain, pos) =>
    boundChainCheck(chain, pos, segmentsWriteBridge);
  const boundChainObject = (chain, pos) =>
    boundChainCheck(chain, pos, segmentsAreBridgeObject);
  const flagIfBridge = (label, expr, minLength, pos) => {
    for (const candidate of parseValueCandidates(expr)) {
      if (candidate.kind !== 'chain' ||
          candidate.chain.length < minLength ||
          candidate.inherited) continue;
      const root = candidate.chain[0].names || [];
      if (root.some((n) => ['tauri', 'core', 'event',
          'window', 'globalThis', '__TAURI__']
            .includes(n)) ||
          (minLength <= 1
            ? boundChainObject(candidate.chain, pos)
            : boundChainWrite(candidate.chain, pos))) {
        push(label + ' on bridge receiver ' +
          chainText(candidate.chain) +
          ' is not a reviewed form');
        return;
      }
    }
  };
  const assignAt = (pos) => {
    let j = pos;
    while (j < blank.length && /\s/.test(blank[j])) j++;
    return /^(?:\+\+|--|(?:\*\*|>>>|<<|>>|&&|\|\||\?\?|[+\-*\/%&|^])?=)(?![=>])/
      .test(blank.slice(j));
  };
  const pairs = matchingPairs(blank);
  // Bind for-of/for-await binders over a literal
  // iterable holding the bridge (see the round-28
  // note above). The iterable is unwrapped with
  // parseValueCandidates + iterableElems like every
  // other literal position, so [tauri],
  // new Set([tauri]), [tauri].values(),
  // new Map([[0, tauri]]).values() and a literal
  // generator yielding tauri bind the same way; an
  // iterable reached through a variable resolves to
  // a chain, not a literal iterable, and binds
  // nothing (the dataflow boundary).
  {
    const skipWs = (pos) => {
      while (pos < blank.length && /\s/.test(blank[pos])) {
        pos++;
      }
      return pos;
    };
    // End offset of the statement starting at pos:
    // the loop body a let/const binder lives in.
    const statementEnd = (pos, guard = 0) => {
      pos = skipWs(pos);
      if (pos >= blank.length || guard > 40) {
        return blank.length;
      }
      if (blank[pos] === '{') {
        const close = pairs.get(pos);
        return close === undefined ? blank.length
          : close + 1;
      }
      const word = /^[A-Za-z_$][\w$]*/
        .exec(blank.slice(pos));
      if (word && ['if', 'for', 'while', 'with',
          'switch'].includes(word[0])) {
        let p = skipWs(pos + word[0].length);
        if (word[0] === 'for' &&
            /^await(?![\w$])/.test(blank.slice(p))) {
          p = skipWs(p + 'await'.length);
        }
        if (blank[p] === '(') {
          const close = pairs.get(p);
          if (close === undefined) return blank.length;
          p = close + 1;
        }
        const end = statementEnd(p, guard + 1);
        if (word[0] === 'if') {
          const q = skipWs(end);
          if (/^else(?![\w$])/.test(blank.slice(q))) {
            return statementEnd(q + 'else'.length,
              guard + 1);
          }
        }
        return end;
      }
      if (word && word[0] === 'do') {
        let end = statementEnd(pos + 2, guard + 1);
        let q = skipWs(end);
        if (/^while(?![\w$])/.test(blank.slice(q))) {
          q = skipWs(q + 'while'.length);
          if (blank[q] === '(') {
            const close = pairs.get(q);
            q = close === undefined ? blank.length
              : close + 1;
          }
          q = skipWs(q);
          if (blank[q] === ';') q++;
          end = q;
        }
        return end;
      }
      if (word && word[0] === 'try') {
        let end = statementEnd(pos + 3, guard + 1);
        for (;;) {
          const q = skipWs(end);
          if (/^catch(?![\w$])/.test(blank.slice(q))) {
            let p = skipWs(q + 'catch'.length);
            if (blank[p] === '(') {
              const close = pairs.get(p);
              if (close === undefined) return blank.length;
              p = close + 1;
            }
            end = statementEnd(p, guard + 1);
          } else if (/^finally(?![\w$])/
              .test(blank.slice(q))) {
            end = statementEnd(q + 'finally'.length,
              guard + 1);
          } else return end;
        }
      }
      if (word && (word[0] === 'function' ||
          word[0] === 'class' ||
          (word[0] === 'async' &&
            /^async\s+(?:function(?![\w$])|\*)/
              .test(blank.slice(pos))))) {
        let depth = 0;
        for (let j = pos; j < blank.length; j++) {
          const ch = blank[j];
          if (ch === '(' || ch === '[') depth++;
          else if (ch === ')' || ch === ']') depth--;
          else if (ch === '{' && depth === 0) {
            const close = pairs.get(j);
            return close === undefined ? blank.length
              : close + 1;
          } else if (ch === ';' && depth === 0) {
            return j + 1;
          }
        }
        return blank.length;
      }
      if (word && !['case', 'default'].includes(word[0])) {
        const q = skipWs(pos + word[0].length);
        if (blank[q] === ':') {
          return statementEnd(q + 1, guard + 1);
        }
      }
      let depth = 0;
      for (let j = pos; j < blank.length; j++) {
        const ch = blank[j];
        if (ch === '(' || ch === '[' || ch === '{') depth++;
        else if (ch === ')' || ch === ']' || ch === '}') {
          if (depth === 0) return j;
          depth--;
        } else if (ch === ';' && depth === 0) {
          return j + 1;
        } else if (ch === '\n' && depth === 0) {
          // ASI: a statement that ends at the newline
          // (x28.event = {} then the next statement)
          // does not swallow what follows; a leading
          // '.'/'('/operator on the next line is a
          // continuation and keeps scanning.
          let p = j;
          while (p > pos && /\s/.test(blank[p - 1])) p--;
          const q = skipWs(j);
          const prevCh = p > pos ? blank[p - 1] : '';
          if (/[\w$)\]}]/.test(prevCh) &&
              /[A-Za-z_$]/.test(blank[q] || '')) {
            return j;
          }
        }
      }
      return blank.length;
    };
    // Bind every name/path in a binding pattern that
    // can draw the bridge (or a member/container of
    // it) out of the candidate values the pattern is
    // filled from. Round 29: a rest name holds a
    // literal copy container (const [...x] = [tauri]
    // binds x to that array candidate, so x[0].event
    // judges while x[0] = {} stays green), a member
    // target binds its path (for (o.x of [tauri])),
    // and a default fills the pattern whenever a
    // candidate is missing/undefined/unknown
    // (const [x = tauri] = [], const { a: x = tauri }
    // = {}); a definite non-undefined candidate
    // never takes the default.
    const bindPattern = (pattern, candidates, range,
        guard) => {
      const t = trimArg(pattern);
      if (!t.code || guard > 8) return;
      if (t.blank.startsWith('...')) {
        bindPattern(sliceArg(t, 3, t.blank.length),
          candidates, range, guard + 1);
        return;
      }
      const assign = findTopLevelAssign(t);
      if (assign && !assign.compound) {
        const missing = !candidates.length ||
          candidates.some((candidate) =>
            candidate.kind === 'unknown' ||
            (candidate.kind === 'chain' &&
            candidate.chain.length === 1 &&
            (candidate.chain[0].names || [])
              .includes('undefined')));
        bindPattern(sliceArg(t, 0, assign.index),
          missing ? candidates.concat(
            parseValueCandidates(sliceArg(t,
              assign.index + 1, t.blank.length)))
            : candidates,
          range, guard + 1);
        return;
      }
      if (/^[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*|\s*\[[^\]]*\])*$/
          .test(t.blank)) {
        const parsed = parseValueCandidates(t);
        const chain = parsed.length === 1 &&
            parsed[0].kind === 'chain'
          ? parsed[0].chain : null;
        if (chain && chain.every((segment) =>
            segment.names && segment.names.length === 1 &&
            segment.names[0] !== null) &&
            candidates.some((candidate) =>
              candidateHoldsBridge(candidate))) {
          boundEntries.push({
            path: chain.map((segment) => segment.names[0]),
            candidates, start: range.start,
            end: range.end });
        }
        return;
      }
      if (t.blank[0] === '[' &&
          matchingIndex(t.blank, 0, '[', ']') ===
            t.blank.length - 1) {
        const inner = sliceArg(t, 1, t.blank.length - 1);
        const parts = trimArg(inner).code
          ? (topLevelCommaParts(inner) || [inner]) : [];
        parts.forEach((part, index) => {
          const p = trimArg(part);
          if (!p.code) return;
          if (p.blank.startsWith('...')) {
            const rest = [];
            for (const candidate of candidates) {
              const list = iterableElems(candidate);
              if (list) {
                rest.push({ kind: 'array',
                  elems: list.elems.slice(index),
                  spreadUnknown: list.unknown,
                  text: candidate.text });
              }
            }
            bindPattern(sliceArg(p, 3, p.blank.length),
              rest, range, guard + 1);
            return;
          }
          const sub = [];
          for (const candidate of candidates) {
            const list = iterableElems(candidate);
            if (list) {
              if (index < list.elems.length) {
                sub.push(...parseValueCandidates(
                  list.elems[index]));
              } else if (list.unknown) {
                sub.push(...list.elems.flatMap((elem) =>
                  parseValueCandidates(elem)));
              }
            } else {
              sub.push(...applyMemberCandidate(candidate,
                { names: [String(index)] }, 0));
            }
          }
          bindPattern(part, sub, range, guard + 1);
        });
        return;
      }
      if (t.blank[0] === '{' &&
          matchingIndex(t.blank, 0, '{', '}') ===
            t.blank.length - 1) {
        const inner = sliceArg(t, 1, t.blank.length - 1);
        const parts = trimArg(inner).code
          ? (topLevelCommaParts(inner) || [inner]) : [];
        const readPart = (part) => {
          const p = trimArg(part);
          let depth = 0;
          let colon = -1;
          let equals = -1;
          for (let j = 0; j < p.blank.length; j++) {
            const ch = p.blank[j];
            if (ch === '(' || ch === '[' || ch === '{') {
              depth++;
            } else if (ch === ')' || ch === ']' ||
                ch === '}') depth--;
            else if (depth === 0 && ch === ':' &&
                colon === -1) colon = j;
            else if (depth === 0 && ch === '=' &&
                p.blank[j + 1] !== '=' &&
                p.blank[j + 1] !== '>' &&
                equals === -1) equals = j;
          }
          const hasColon = colon !== -1 &&
            (equals === -1 || colon < equals);
          const key = trimArg(hasColon
            ? sliceArg(p, 0, colon) : p);
          const target = hasColon
            ? sliceArg(p, colon + 1, p.blank.length) : p;
          let keyNames;
          if (key.blank[0] === '[' &&
              matchingIndex(key.blank, 0, '[', ']') ===
                key.blank.length - 1) {
            keyNames = keyNamesArg(sliceArg(key, 1,
              key.blank.length - 1));
          } else {
            const name = /^[A-Za-z_$][\w$]*/
              .exec(key.blank);
            keyNames = name && (hasColon
                ? key.blank === name[0]
                : true)
              ? [name[0]] : literalValuesExpr(key);
          }
          return { p, target, keyNames };
        };
        const namedKeys = new Set();
        for (const part of parts) {
          const p = trimArg(part);
          if (!p.code || p.blank.startsWith('...')) {
            continue;
          }
          for (const name of readPart(part).keyNames) {
            if (name !== null) namedKeys.add(name);
          }
        }
        for (const part of parts) {
          const p = trimArg(part);
          if (!p.code) continue;
          if (p.blank.startsWith('...')) {
            const rest = [];
            for (const candidate of candidates) {
              if (candidate.kind === 'object' ||
                  candidate.kind === 'class') {
                const props = candidate.kind === 'object'
                  ? candidate.props
                  : candidate.staticProps;
                const remaining = {};
                for (const [name, value] of
                    Object.entries(props)) {
                  if (!namedKeys.has(name)) {
                    remaining[name] = value;
                  }
                }
                rest.push({ kind: 'object',
                  props: remaining,
                  unknownProps: candidate.unknownProps ||
                    candidate.unknownStaticProps,
                  text: candidate.text });
              } else if (candidate.kind === 'array') {
                const remaining = {};
                candidate.elems.forEach((elem, index) => {
                  if (!namedKeys.has(String(index))) {
                    remaining[String(index)] = elem;
                  }
                });
                rest.push({ kind: 'object',
                  props: remaining,
                  unknownProps: candidate.spreadUnknown,
                  text: candidate.text });
              }
            }
            bindPattern(sliceArg(p, 3, p.blank.length),
              rest, range, guard + 1);
            continue;
          }
          const { target, keyNames } = readPart(part);
          const sub = candidates.flatMap((candidate) =>
            applyMemberCandidate(candidate,
              { names: keyNames }, 0));
          bindPattern(target, sub, range, guard + 1);
        }
      }
    };
    for (const idx of wordIndices(blank, 'for')) {
      let j = idx;
      while (j > 0 && /\s/.test(blank[j - 1])) j--;
      if (j > 0 && blank[j - 1] === '.') continue;
      let pos = skipWs(idx + 'for'.length);
      let isAwait = false;
      if (/^await(?![\w$])/.test(blank.slice(pos))) {
        isAwait = true;
        pos = skipWs(pos + 'await'.length);
      }
      if (blank[pos] !== '(') continue;
      const close = pairs.get(pos);
      if (close === undefined) continue;
      const head = { code: code.slice(pos + 1, close),
        blank: blank.slice(pos + 1, close) };
      // Top-level 'of' positions (a member a.of, a
      // nested loop's of and a classic head's ';'
      // never qualify); a binder itself named of
      // (for (const of of [tauri])) makes the first
      // candidate's pattern a bare declaration
      // keyword, so each candidate is tried in turn.
      const ofPositions = [];
      let depth = 0;
      for (let k = 0; k < head.blank.length; k++) {
        const ch = head.blank[k];
        if (ch === '(' || ch === '[' || ch === '{') depth++;
        else if (ch === ')' || ch === ']' || ch === '}') {
          depth--;
        } else if (depth === 0 && ch === ';') break;
        else if (depth === 0 &&
            head.blank.startsWith('of', k) &&
            !/[\w$.]/.test(head.blank[k - 1] || '') &&
            !/[\w$]/.test(head.blank[k + 2] || '')) {
          ofPositions.push(k);
          k++;
        }
      }
      for (const ofPos of ofPositions) {
        const iterable = sliceArg(head, ofPos + 2,
          head.blank.length);
        if (!trimArg(iterable).code) continue;
        let pattern = trimArg(sliceArg(head, 0, ofPos));
        let kind = null;
        const decl = /^(?:var|let|const)(?![\w$])\s*/
          .exec(pattern.blank);
        if (decl) {
          kind = decl[0].trim();
          pattern = trimArg(sliceArg(pattern,
            decl[0].length, pattern.blank.length));
        }
        const isPattern =
          /^[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*|\s*\[[^\]]*\])*$/
            .test(pattern.blank) ||
          ((pattern.blank[0] === '[' ||
              pattern.blank[0] === '{') &&
            matchingIndex(pattern.blank, 0,
              pattern.blank[0],
              pattern.blank[0] === '[' ? ']' : '}') ===
              pattern.blank.length - 1);
        if (!isPattern) continue;
        const elemCandidates =
          parseValueCandidates(iterable).flatMap(
            (candidate) => {
              const list = iterableElems(candidate, 0,
                isAwait);
              return list ? list.elems.flatMap((elem) =>
                parseValueCandidates(elem)) : [];
            });
        if (!elemCandidates.length) break;
        const range = { start: close + 1,
          end: kind === 'var' || kind === null
            ? blank.length : statementEnd(close + 1) };
        bindPattern(pattern, elemCandidates, range, 0);
        break;
      }
    }
    // Round 29 بسيط 5: destructuring / parameter /
    // catch literal bindings bind like the for-of
    // binder above. Only a pattern/default/throw
    // spelling a bridge word is read, so generic
    // shipped code pays no candidate parsing here;
    // an alias through an outside variable
    // (const t = tauri; const [x] = [t]; x.event)
    // binds nothing, the documented boundary.
    const bridgeWord = (text) =>
      /\b(?:tauri|__TAURI__|core|event)\b/.test(text);
    const exprEnd = (start) => {
      let depth = 0;
      for (let j = start; j < blank.length; j++) {
        const ch = blank[j];
        if (ch === '(' || ch === '[' || ch === '{') {
          const close = pairs.get(j);
          if (close !== undefined && depth === 0) {
            j = close;
            continue;
          }
          depth++;
        } else if (ch === ')' || ch === ']' || ch === '}') {
          if (depth === 0) return j;
          depth--;
        } else if (depth === 0 &&
            (ch === ';' || ch === ',')) return j;
        else if (depth === 0 && ch === '\n') {
          let a = j;
          while (a > start && /\s/.test(blank[a - 1])) a--;
          const b = skipWs(j);
          if (/[\w$)\]}]/.test(blank[a - 1] || '') &&
              /[A-Za-z_$]/.test(blank[b] || '')) return j;
        }
      }
      return blank.length;
    };
    const enclosingRange = (idx, kind) => {
      if (kind === 'var') {
        return { start: idx, end: blank.length };
      }
      // A declaration in a for head lives in the
      // loop statement, not the enclosing block.
      for (const forIdx of wordIndices(blank, 'for')) {
        if (forIdx >= idx) break;
        let pos = skipWs(forIdx + 'for'.length);
        if (/^await(?![\w$])/.test(blank.slice(pos))) {
          pos = skipWs(pos + 'await'.length);
        }
        if (blank[pos] !== '(') continue;
        const close = pairs.get(pos);
        if (close !== undefined && idx > pos &&
            idx < close &&
            !/[;{}]/.test(blank.slice(pos, idx))) {
          return { start: idx,
            end: statementEnd(forIdx) };
        }
      }
      let end = blank.length;
      for (const [open, close] of pairs) {
        if (blank[open] === '{' && open < idx &&
            close > idx && close < end) end = close;
      }
      return { start: idx, end };
    };
    const prevNonSpaceAt = (idx) => {
      let j = idx;
      while (j > 0 && /\s/.test(blank[j - 1])) j--;
      return j > 0 ? blank[j - 1] : '';
    };
    // Declaration destructuring: const [x] = [tauri],
    // const { a: x = tauri } = {}, var/let likewise.
    for (const kind of ['var', 'let', 'const']) {
      for (const idx of wordIndices(blank, kind)) {
        if (prevNonSpaceAt(idx) === '.') continue;
        let pos = skipWs(idx + kind.length);
        if (blank[pos] === ':') continue;
        for (;;) {
          pos = skipWs(pos);
          const patternStart = pos;
          if (blank[pos] === '{' || blank[pos] === '[') {
            const close = pairs.get(pos);
            if (close === undefined) break;
            pos = close + 1;
          } else {
            const ident = /^[A-Za-z_$][\w$]*/
              .exec(blank.slice(pos));
            if (!ident) break;
            pos += ident[0].length;
          }
          const pattern = {
            code: code.slice(patternStart, pos),
            blank: blank.slice(patternStart, pos) };
          let j = skipWs(pos);
          let init = null;
          let separator = '';
          if (/^(?:of|in)(?![\w$])/.test(blank.slice(j))) {
            break; // for-of/in binder, bound above
          }
          if (blank[j] === '=' && blank[j + 1] !== '=' &&
              blank[j + 1] !== '>') {
            const initStart = j + 1;
            const end = exprEnd(initStart);
            init = { code: code.slice(initStart, end),
              blank: blank.slice(initStart, end) };
            separator = blank[end] || '';
            pos = end;
          } else {
            separator = blank[j] || '';
            pos = j;
          }
          if (init && (pattern.blank[0] === '[' ||
              pattern.blank[0] === '{') &&
              bridgeWord(pattern.blank + ' ' + init.blank)) {
            bindPattern(pattern,
              parseValueCandidates(init),
              enclosingRange(idx, kind), 0);
          }
          if (separator !== ',') break;
          pos++;
        }
      }
    }
    // Destructured assignment: let x; [x] = [tauri];
    // ({ a: x } = { a: tauri }); [o.x] = [tauri].
    // A parameter default spelling is bound by the
    // parameter scan below with the body range, not
    // here with an outer range.
    const inParamList = (eqIdx) => {
      let open = -1;
      let close = -1;
      for (const [o, c] of pairs) {
        if (blank[o] === '(' && o < eqIdx && c > eqIdx &&
            (close === -1 || c < close)) {
          open = o; close = c;
        }
      }
      if (open === -1) return false;
      const after = skipWs(close + 1);
      if (blank.slice(after, after + 2) === '=>') {
        return true;
      }
      if (blank[after] !== '{') return false;
      const before = wordBefore(blank, open);
      return !!(before &&
        !CONTROL_WORDS.has(before.word));
    };
    for (let i = 0; i < blank.length; i++) {
      if (blank[i] !== '=' || blank[i + 1] === '=' ||
          blank[i + 1] === '>' ||
          '=!<>+-*/%&|^'.includes(blank[i - 1] || '')) {
        continue;
      }
      let prev = i;
      while (prev > 0 && /\s/.test(blank[prev - 1])) prev--;
      if (!']})'.includes(blank[prev - 1] || '')) continue;
      let lhs = extractExprBefore(code, blank, i, pairs);
      if (!lhs) continue;
      const declWord = wordBefore(blank, lhs.start);
      if (declWord && ['var', 'let', 'const']
          .includes(declWord.word)) continue;
      let pattern = trimArg(lhs);
      if (pattern.blank[0] === '(' &&
          matchingIndex(pattern.blank, 0, '(', ')') ===
            pattern.blank.length - 1) {
        pattern = trimArg(sliceArg(pattern, 1,
          pattern.blank.length - 1));
      }
      if (pattern.blank[0] !== '[' &&
          pattern.blank[0] !== '{') continue;
      if (matchingIndex(pattern.blank, 0, pattern.blank[0],
          pattern.blank[0] === '[' ? ']' : '}') !==
          pattern.blank.length - 1) continue;
      if (inParamList(i)) continue;
      const rhsStart = i + 1;
      const end = exprEnd(rhsStart);
      const rhs = { code: code.slice(rhsStart, end),
        blank: blank.slice(rhsStart, end) };
      if (!bridgeWord(pattern.blank + ' ' + rhs.blank)) continue;
      bindPattern(pattern, parseValueCandidates(rhs),
        { start: lhs.start, end: blank.length }, 0);
    }
    // Parameter defaults: function f([x] = [tauri])
    // { x.event = {}; } f(); the method/arrow
    // spellings, and nested defaults
    // (function f([x = tauri]) {}). A parameter
    // without a literal default is filled by the
    // caller, the documented boundary.
    const bindParams = (params, range) => {
      if (!params.blank.includes('=') ||
          !bridgeWord(params.blank)) return;
      const parts = trimArg(params).code
        ? (topLevelCommaParts(params) || [params]) : [];
      for (const part of parts) {
        bindPattern(part, [unknownCandidate(part)],
          range, 0);
      }
    };
    for (const idx of wordIndices(blank, 'function')) {
      if (prevNonSpaceAt(idx) === '.') continue;
      let pos = skipWs(idx + 'function'.length);
      if (blank[pos] === '*') pos = skipWs(pos + 1);
      const name = /^[A-Za-z_$][\w$]*/
        .exec(blank.slice(pos));
      if (name) pos = skipWs(pos + name[0].length);
      if (blank[pos] !== '(') continue;
      const close = pairs.get(pos);
      if (close === undefined) continue;
      const params = { code: code.slice(pos + 1, close),
        blank: blank.slice(pos + 1, close) };
      const bodyOpen = skipWs(close + 1);
      if (blank[bodyOpen] !== '{') continue;
      const bodyClose = pairs.get(bodyOpen);
      bindParams(params, { start: bodyOpen,
        end: bodyClose === undefined
          ? blank.length : bodyClose });
    }
    for (let i = 0; i + 1 < blank.length; i++) {
      if (blank.slice(i, i + 2) !== '=>') continue;
      let j = i;
      while (j > 0 && /\s/.test(blank[j - 1])) j--;
      if (blank[j - 1] !== ')') continue;
      const open = pairs.get(j - 1);
      if (open === undefined) continue;
      const params = { code: code.slice(open + 1, j - 1),
        blank: blank.slice(open + 1, j - 1) };
      const bodyStart = skipWs(i + 2);
      const range = blank[bodyStart] === '{'
        ? { start: bodyStart,
            end: pairs.get(bodyStart) === undefined
              ? blank.length : pairs.get(bodyStart) }
        : { start: bodyStart,
            end: statementEnd(bodyStart) };
      bindParams(params, range);
      i++;
    }
    const isObjectBraceBound = (idx) => {
      let j = idx;
      while (j > 0 && /\s/.test(code[j - 1])) j--;
      if (j === 0) return false;
      if (code.slice(j - 2, j) === '${') return true;
      if (code.slice(j - 3, j) === '...') return true;
      const prev = code[j - 1];
      if ('=(:,[!&|?+-*/%<>~^'.includes(prev)) {
        return !(prev === '>' &&
          code.slice(j - 2, j) === '=>');
      }
      const word = wordBefore(blank, idx);
      return !!(word && word.end === j &&
        ['return', 'typeof', 'void', 'delete', 'new',
          'await', 'yield', 'case', 'throw', 'in',
          'instanceof', 'default', 'of']
          .includes(word.word));
    };
    for (const idx of wordIndices(blank, 'class')) {
      if (prevNonSpaceAt(idx) === '.') continue;
      const parsed = parseClassCandidate(
        { code: code.slice(idx), blank: blank.slice(idx) },
        0);
      if (!parsed) continue;
      for (const member of parsed.candidate.members) {
        if (member.params) {
          bindParams(member.params,
            { start: idx, end: idx + parsed.end });
        }
      }
    }
    for (let i = 0; i < blank.length; i++) {
      if (blank[i] !== '{' || !isObjectBraceBound(i)) {
        continue;
      }
      const close = pairs.get(i);
      if (close === undefined) continue;
      const tauriAt = blank.indexOf('tauri', i);
      const bridgeAt = blank.indexOf('__TAURI__', i);
      if (!((tauriAt !== -1 && tauriAt < close) ||
          (bridgeAt !== -1 && bridgeAt < close))) {
        continue;
      }
      const inner = { code: code.slice(i + 1, close),
        blank: blank.slice(i + 1, close) };
      if (!inner.blank.includes('=') ||
          !inner.blank.includes('(')) continue;
      const parts = trimArg(inner).code
        ? (topLevelCommaParts(inner) || [inner]) : [];
      for (const part of parts) {
        const t = trimArg(part);
        const member = parseMethodAt(t, 0, false);
        if (!member || !member.params) continue;
        let rest = member.end;
        while (rest < t.code.length &&
            /\s/.test(t.code[rest])) rest++;
        if (rest === t.code.length) {
          bindParams(member.params,
            { start: i, end: close });
        }
      }
    }
    // Destructured catch over a literal throw:
    // try { throw [tauri]; } catch ([x])
    // { x.event = {}; } and the object spelling.
    const throwIndices = wordIndices(blank, 'throw');
    for (const idx of wordIndices(blank, 'try')) {
      if (prevNonSpaceAt(idx) === '.') continue;
      const bodyOpen = skipWs(idx + 'try'.length);
      if (blank[bodyOpen] !== '{') continue;
      const bodyClose = pairs.get(bodyOpen);
      if (bodyClose === undefined) continue;
      const catchIdx = skipWs(bodyClose + 1);
      if (!/^catch(?![\w$])/.test(blank.slice(catchIdx))) {
        continue;
      }
      const patternOpen = skipWs(catchIdx + 'catch'.length);
      if (blank[patternOpen] !== '(') continue;
      const patternClose = pairs.get(patternOpen);
      if (patternClose === undefined) continue;
      const pattern = {
        code: code.slice(patternOpen + 1, patternClose),
        blank: blank.slice(patternOpen + 1, patternClose) };
      const catchOpen = skipWs(patternClose + 1);
      if (blank[catchOpen] !== '{') continue;
      const catchClose = pairs.get(catchOpen);
      const thrown = [];
      for (const throwIdx of throwIndices) {
        if (throwIdx <= bodyOpen || throwIdx >= bodyClose) {
          continue;
        }
        if (prevNonSpaceAt(throwIdx) === '.') continue;
        const start = skipWs(throwIdx + 'throw'.length);
        const end = exprEnd(start);
        thrown.push({ code: code.slice(start, end),
          blank: blank.slice(start, end) });
      }
      if (!bridgeWord(pattern.blank + ' ' +
          thrown.map((t) => t.blank).join(','))) continue;
      const candidates = thrown.length
        ? thrown.flatMap((t) => parseValueCandidates(t))
        : [unknownCandidate(pattern)];
      bindPattern(pattern, candidates,
        { start: catchOpen,
          end: catchClose === undefined
            ? blank.length : catchClose }, 0);
    }
  }
  // Round 29 بقايا: Object.assign on a bound bridge
  // (for (const x of [tauri]) Object.assign(x,
  // { event: {} })) writes the member like the
  // assignment spelling, while Reflect.set on the
  // same binder was already caught by its bridge
  // key. The defineProperty/freeze/setPrototypeOf
  // spellings on a bound target judge the same way;
  // a generic target stays green.
  if (boundEntries.length) {
    const boundWriteMethods = {
      Object: new Set(['assign', 'defineProperty',
        'defineProperties', 'freeze', 'seal',
        'preventExtensions', 'setPrototypeOf']),
      Reflect: new Set(['set', 'defineProperty',
        'deleteProperty', 'setPrototypeOf'])
    };
    for (let j = 0; j < blank.length; j++) {
      if (blank[j] !== '(') continue;
      let calleeEnd = j;
      let k = j;
      while (k > 0 && /\s/.test(blank[k - 1])) k--;
      if (k >= 2 && blank.slice(k - 2, k) === '?.') {
        calleeEnd = k - 2;
      }
      const callee = extractExprBefore(code, blank,
        calleeEnd, pairs);
      if (!callee) continue;
      let label = null;
      for (const candidate of parseValueCandidates(callee)) {
        if (candidate.kind !== 'chain' ||
            candidate.chain.length < 2) continue;
        const objectNames = candidate.chain[
          candidate.chain.length - 2].names || [];
        const methodNames = candidate.chain[
          candidate.chain.length - 1].names || [];
        for (const object of ['Object', 'Reflect']) {
          if (!objectNames.includes(object)) continue;
          const method = methodNames.find((n) =>
            boundWriteMethods[object].has(n));
          if (method) label = object + '.' + method;
        }
      }
      if (!label) continue;
      const args = splitCallArgs(code, blank, j);
      if (!args || !args.length) continue;
      for (const candidate of parseValueCandidates(args[0])) {
        if (candidate.kind === 'chain' &&
            !candidate.inherited &&
            boundChainObject(candidate.chain, j)) {
          push(label + ' on bridge receiver ' +
            chainText(candidate.chain) +
            ' is not a reviewed form');
          break;
        }
      }
    }
  }
  // Round 33 بسيط 6 sister: a literal function/method
  // invoked in place whose body writes through a
  // parameter bound to the bridge (((x) =>
  // { x.event = {}; })(tauri), the rest/default/
  // pattern and template-tag spellings, a literal
  // object/class method called in place) binds that
  // parameter name over the body range, exactly like
  // the return-identity reading. A generic callback
  // ([tauri].forEach((x) => { x.event = {}; })) is
  // never invoked here and stays the callback
  // boundary; a literal function merely defined, or
  // invoked with a generic argument, binds nothing.
  {
    const skipWsFrom = (pos) => {
      let j = pos;
      while (j < blank.length && /\s/.test(blank[j]) &&
          code[j] !== '`') j++;
      return j;
    };
    const prevNonSpaceFrom = (pos) => {
      let j = pos;
      while (j > 0 && /\s/.test(blank[j - 1])) j--;
      return j;
    };
    const registerInvocation = (fn, args, start, end,
        thisArg) => {
      if (!fn || fn.kind !== 'function') return;
      const bindings = paramBindings(fn, args, 0);
      if (thisArg) {
        bindings.set('this', [{ arg: thisArg }]);
      }
      // Round 34: the arguments object and body locals
      // drawn from the bound parameters/arguments
      // (arguments[0].event = {}, const [x] =
      // arguments; x.event = {}, the template-tag
      // const [x] = v spelling) bind over the body
      // range exactly like a parameter.
      augmentBodyLocalBindings(fn, bindings, 0);
      for (const [name, descriptors] of bindings.entries()) {
        const candidates = descriptors.flatMap(
          (descriptor) => descriptor.arg
            ? parseValueCandidates(descriptor.arg) : [])
          .filter((candidate) =>
            candidateHoldsBridge(candidate));
        if (candidates.length) {
          boundEntries.push({ path: [name], candidates,
            start, end });
        }
      }
    };
    const invocationAfter = (pos) => {
      // { args, thisArg, end } for a call/tag/.call/
      // .apply/.bind(...)(...) immediately at pos.
      const j = skipWsFrom(pos);
      if (code[j] === '`' && blank[j] === ' ') {
        const info = templateLiteralEnd({ code, blank }, j);
        if (!info) return null;
        return { args: [{ code: '[]', blank: '[]' },
            ...info.interpolations],
          thisArg: null, end: info.end + 1 };
      }
      if (blank[j] === '(') {
        const close = matchingIndex(blank, j, '(', ')');
        if (close === -1) return null;
        return { args: splitCallArgs(code, blank, j) || [],
          thisArg: null, end: close + 1 };
      }
      const member = parseMember(code, blank, pos);
      if (!member || !member.names ||
          member.names.length !== 1) return null;
      const method = member.names[0];
      if (!['call', 'apply', 'bind'].includes(method)) {
        return null;
      }
      const open = skipWsFrom(member.end);
      if (blank[open] !== '(') return null;
      const close = matchingIndex(blank, open, '(', ')');
      if (close === -1) return null;
      const callArgs = splitCallArgs(code, blank, open) || [];
      if (method === 'call') {
        return { args: callArgs.slice(1),
          thisArg: callArgs[0] || null, end: close + 1 };
      }
      if (method === 'apply') {
        const slots = callArgs.length > 1
          ? argumentListSlots(callArgs[1], 0) : [];
        return slots === null ? null
          : { args: slots, thisArg: callArgs[0] || null,
              end: close + 1 };
      }
      const rest = invocationAfter(close + 1);
      if (!rest) return null;
      return { args: callArgs.slice(1).concat(rest.args),
        thisArg: callArgs[0] || null, end: rest.end };
    };
    const holdsBridgeText = (text) =>
      /\b(?:tauri|__TAURI__)\b/.test(text);
    const considerFunction = (fnStart, fnEndLimit) => {
      const parsed = parseFunctionCandidate(
        sliceArg({ code, blank }, fnStart, fnEndLimit), 0);
      if (!parsed) return;
      const fn = parsed.candidate;
      const fnEnd = fnStart + parsed.end;
      if (fn.expressionBody && fnEndLimit === blank.length) {
        return;
      }
      // The invocation may sit after a grouping paren
      // wrapping the function expression.
      let invocation = invocationAfter(fnEnd);
      if (!invocation) {
        const before = prevNonSpaceFrom(fnStart);
        if (before > 0 && blank[before - 1] === '(') {
          const groupClose = pairs.get(before - 1);
          if (groupClose !== undefined &&
              groupClose >= fnEnd - 1) {
            invocation = invocationAfter(groupClose + 1);
          }
        }
      }
      if (!invocation) return;
      const fnText = blank.slice(fnStart, fnEnd);
      const argsText = invocation.args
        .map((arg) => arg.blank).join(' ') +
        (invocation.thisArg
          ? ' ' + invocation.thisArg.blank : '');
      if (!holdsBridgeText(fnText) &&
          !holdsBridgeText(argsText)) return;
      registerInvocation(fn, invocation.args, fnStart,
        fnEnd, invocation.thisArg);
    };
    for (const idx of wordIndices(blank, 'function')) {
      const before = prevNonSpaceFrom(idx);
      if (before > 0 && blank[before - 1] === '.') continue;
      considerFunction(idx, blank.length);
    }
    let arrowIdx = blank.indexOf('=>');
    while (arrowIdx !== -1) {
      const before = prevNonSpaceFrom(arrowIdx);
      let fnStart = -1;
      if (before > 0 && blank[before - 1] === ')') {
        fnStart = pairs.get(before - 1);
        if (fnStart !== undefined) {
          const asyncWord = wordBefore(blank, fnStart);
          if (asyncWord && asyncWord.word === 'async') {
            fnStart = asyncWord.start;
          }
        }
      } else {
        const ident = /[A-Za-z_$][\w$]*$/
          .exec(blank.slice(0, before));
        if (ident) fnStart = before - ident[0].length;
      }
      if (fnStart !== undefined && fnStart >= 0) {
        const groupBefore = prevNonSpaceFrom(fnStart);
        let limit = blank.length;
        if (groupBefore > 0 &&
            blank[groupBefore - 1] === '(') {
          const groupClose = pairs.get(groupBefore - 1);
          if (groupClose !== undefined &&
              groupClose > arrowIdx) limit = groupClose;
        }
        considerFunction(fnStart, limit);
      }
      arrowIdx = blank.indexOf('=>', arrowIdx + 2);
    }
    // Literal object/class method invoked in place:
    // ({ m(x) { x.event = {}; } }).m(tauri), the
    // class-static and template-tag spellings.
    for (let j = 0; j < blank.length; j++) {
      if (blank[j] !== '(') continue;
      const close = pairs.get(j);
      if (close === undefined) continue;
      const innerStart = skipWsFrom(j + 1);
      if (blank[innerStart] !== '{' &&
          !/^class(?![\w$])/.test(blank.slice(innerStart))) {
        continue;
      }
      const member = parseMember(code, blank, close + 1);
      if (!member || !member.names ||
          member.names.length !== 1 ||
          member.names[0] === null) continue;
      const invocation = invocationAfter(member.end);
      if (!invocation) continue;
      const inner = sliceArg({ code, blank }, j + 1, close);
      const argsText = invocation.args
        .map((arg) => arg.blank).join(' ');
      if (!holdsBridgeText(inner.blank) &&
          !holdsBridgeText(argsText)) continue;
      for (const base of parseValueCandidates(inner)) {
        if (base.kind !== 'object' &&
            base.kind !== 'class') continue;
        const props = base.kind === 'object'
          ? base.props : base.staticProps;
        if (!Object.hasOwn(props, member.names[0])) continue;
        for (const fn of resolvePropCandidates(base,
            props[member.names[0]], 0)) {
          if (fn.kind !== 'function' || !fn.body) continue;
          const bodyAt = inner.code.indexOf(fn.body.code);
          const start = bodyAt === -1 ? j : j + 1 + bodyAt;
          const end = bodyAt === -1
            ? close : start + fn.body.code.length;
          registerInvocation(fn, invocation.args, start,
            end, invocation.thisArg);
        }
      }
    }
  }
  // Assignment target judged as a bridge chain (see
  // the round-26 note above). The root word is always
  // spelled in the target text, so targets without
  // one skip the unwrapping entirely.
  const flagAssignment = (expr, pos) => {
    const at = pos !== undefined ? pos : expr.start;
    if (!/\b(?:tauri|core|event|window|globalThis|__TAURI__)\b/
        .test(expr.blank) &&
        !boundEntries.some((entry) =>
          at >= entry.start && at < entry.end &&
          new RegExp('(^|[^\\w$])' +
            entry.path[0].replace(/\$/g, '\\$') +
            '(?![\\w$])').test(expr.blank))) return;
    const inspectTarget = (arg) => {
      // A destructuring element/property may carry a
      // default ([x = tauri.event], { x: y =
      // tauri.event }): the target is left of the '=',
      // the default is a read and stays green.
      const t = trimArg(arg);
      const assign = findTopLevelAssign(t);
      const target = assign && !assign.compound
        ? sliceArg(t, 0, assign.index) : t;
      return parseValueCandidates(target).some(inspect);
    };
    const inspect = (candidate) => {
      if (candidate.kind === 'array' ||
          candidate.kind === 'object') {
        const nested = candidate.kind === 'array'
          ? candidate.elems.some(inspectTarget)
          : Object.values(candidate.props).some(inspectTarget);
        if (nested) return true;
        // A rest target ([...tauri.event],
        // ({ ...tauri.event })) is lost to
        // spreadUnknown/unknownProps in the candidate,
        // so its raw part is read back from the
        // container text; only ... parts are targets
        // here, a default value stays a read.
        const unknown = candidate.kind === 'array'
          ? candidate.spreadUnknown : candidate.unknownProps;
        if (!unknown) return false;
        const t = trimArg(candidate.text);
        const open = candidate.kind === 'array' ? '[' : '{';
        if (t.blank[0] !== open) return false;
        const inner = sliceArg(t, 1, t.blank.length - 1);
        const parts = topLevelCommaParts(inner) || [inner];
        return parts.some((part) => {
          const p = trimArg(part);
          if (!p.blank.startsWith('...')) return false;
          return parseValueCandidates(
            sliceArg(p, 3, p.blank.length)).some(inspect);
        });
      }
      if (candidate.kind !== 'chain' ||
          candidate.inherited) return false;
      const root = candidate.chain[0].names || [];
      // Round 28/29: a member write on a literal
      // binder holding the bridge (x.event = {},
      // rest x[0].event = {}, member target
      // o.x.event = {}) replaces the bridge member
      // like the direct spelling; rebinding the
      // binder/element itself (x = {}, x[0] = {},
      // o.x = {}) only replaces the local/copy and
      // stays green.
      if (boundChainWrite(candidate.chain, at)) {
        push('assignment on bridge receiver ' +
          chainText(candidate.chain) +
          ' is not a reviewed form');
        return true;
      }
      // Coordinator gap (round 26 review): rebinding
      // the bridge local itself (tauri = {}; [tauri] =
      // pair; tauri++) replaces the whole bridge just
      // like tauri.event = {} replaces a member. The
      // pinned declaration (var tauri = window
      // .__TAURI__ || null) is the one reviewed form
      // and stays green.
      if (candidate.chain.length < 2) {
        const text = candidate.text
          ? candidate.text.blank.trim() : '';
        if (!root.some((n) => n === 'tauri' ||
            n === '__TAURI__') ||
            /^(?:var|let|const|function|class)\b/
              .test(text)) {
          return false;
        }
        push('assignment on bridge receiver ' +
          chainText(candidate.chain) +
          ' is not a reviewed form');
        return true;
      }
      const second = candidate.chain[1].names || [];
      const bridgeRoot = root.some((n) => ['tauri', 'core',
        'event', '__TAURI__'].includes(n));
      const windowBridge = root.some((n) =>
        n === 'window' || n === 'globalThis') &&
        second.includes('__TAURI__');
      if (!bridgeRoot && !windowBridge) return false;
      push('assignment on bridge receiver ' +
        chainText(candidate.chain) +
        ' is not a reviewed form');
      return true;
    };
    parseValueCandidates(expr).some(inspect);
  };
  // A primary plus its member/call segments starting
  // at pos (the delete operand, a prefix ++/--
  // operand): returns the end offset, or -1.
  const readOperandEnd = (pos) => {
    // Round 27 بسيط 4: a constructor or literal
    // function primary (delete new WeakRef(tauri)
    // .deref().event, ++(() => tauri)().event is the
    // grouping form below) reads past its argument
    // list / body before the member suffixes.
    const rest = { code: code.slice(pos),
      blank: blank.slice(pos) };
    const constructed = parseNewCandidate(rest, 0);
    const fn = constructed ? null
      : parseFunctionCandidate(rest, 0);
    if (constructed) pos += constructed.end;
    else if (fn) pos += fn.end;
    else {
      const ident = /^[A-Za-z_$][\w$]*/.exec(blank.slice(pos));
      if (code[pos] === '`' && blank[pos] === ' ') {
        const info = templateLiteralEnd({ code, blank }, pos);
        if (!info) return -1;
        pos = info.end + 1;
      } else if (ident) pos += ident[0].length;
      else if (blank[pos] === '(' || blank[pos] === '[' ||
          blank[pos] === '{') {
        const closeCh = blank[pos] === '(' ? ')'
          : blank[pos] === '[' ? ']' : '}';
        const close = matchingIndex(blank, pos, blank[pos],
          closeCh);
        if (close === -1) return -1;
        pos = close + 1;
      } else return -1;
    }
    for (;;) {
      let k = pos;
      while (k < blank.length && /\s/.test(blank[k]) &&
          code[k] !== '`') k++;
      if (code[k] === '`' && blank[k] === ' ') {
        const info = templateLiteralEnd({ code, blank }, k);
        if (!info) break;
        pos = info.end + 1;
        continue;
      }
      let callIdx = -1;
      if (blank[k] === '(') callIdx = k;
      else if (blank.slice(k, k + 3) === '?.(') callIdx = k + 2;
      if (callIdx !== -1) {
        const close = matchingIndex(blank, callIdx, '(', ')');
        if (close === -1) break;
        pos = close + 1;
        continue;
      }
      const member = parseMember(code, blank, pos);
      if (!member) break;
      pos = member.end;
    }
    return pos;
  };
  // delete <member expression>: the operand is read
  // as a primary plus its member/call segments, so a
  // following operator or statement is never part of
  // it. obj.delete / { delete: 1 } are a member name
  // and a key, not the operator.
  for (const idx of wordIndices(blank, 'delete')) {
    let j = idx;
    while (j > 0 && /\s/.test(blank[j - 1])) j--;
    if (j > 0 && blank[j - 1] === '.') continue;
    let pos = idx + 'delete'.length;
    while (pos < blank.length && /\s/.test(blank[pos])) pos++;
    if (blank[pos] === ':') continue;
    if (/^await(?![\w$])/.test(blank.slice(pos))) {
      pos += 'await'.length;
      while (pos < blank.length && /\s/.test(blank[pos])) pos++;
    }
    const start = pos;
    pos = readOperandEnd(pos);
    if (pos === -1) continue;
    flagIfBridge('delete', {
      code: code.slice(start, pos),
      blank: blank.slice(start, pos)
    }, 2, start);
  }
  // <target> <assign>: every assignment operator
  // (plain, compound and logical; comparisons and
  // arrows excluded) judges its left-hand side as a
  // bridge chain, unwrapped like the delete operand.
  // Strings/comments/regexes are blanked in blank,
  // template interpolation stays visible code, so
  // `${tauri.event = {}}` is judged and prose is not.
  const ASSIGN_RE =
    /^(?:\*\*=|>>>=|<<=|>>=|&&=|\|\|=|\?\?=|[+\-*\/%&|^]=|=(?![=>]))/;
  for (let i = 0; i < blank.length; i++) {
    if (!'=+-*/%&|^<>?'.includes(blank[i])) continue;
    const m = ASSIGN_RE.exec(blank.slice(i));
    if (!m) continue;
    if (m[0] === '=' && '=!<>'.includes(blank[i - 1] || '')) {
      continue;
    }
    const lhs = extractExprBefore(code, blank, i, pairs);
    // A declaration initializer (var tauri = window
    // .__TAURI__ || null, the pinned form) is not a
    // rebinding; the keyword stands before the lhs.
    const declWord = lhs ? wordBefore(blank, lhs.start)
      : null;
    if (lhs && !(declWord && ['var', 'let', 'const']
        .includes(declWord.word))) {
      flagAssignment(lhs);
    }
    i += m[0].length - 1;
  }
  // ++/-- on a bridge member replaces it like an
  // assignment (tauri.event++ leaves NaN behind).
  // Postfix follows an operand end; prefix stands
  // where an operand is expected (after an operator,
  // a keyword or a control condition), so a bridge
  // read on the next line after i++ stays green.
  for (let i = 0; i + 1 < blank.length; i++) {
    const op = blank.slice(i, i + 2);
    if (op !== '++' && op !== '--') continue;
    let j = i;
    while (j > 0 && /\s/.test(blank[j - 1])) j--;
    const prevCh = j > 0 ? blank[j - 1] : '';
    const prevWord = wordBefore(blank, j);
    const postfix = (/[\w$]/.test(prevCh) &&
        !(prevWord && EXPR_STOP_WORDS.has(prevWord.word))) ||
      prevCh === ']';
    if (postfix || prevCh === ')' || prevCh === '}') {
      const lhs = extractExprBefore(code, blank, i, pairs);
      if (lhs) flagAssignment(lhs);
    }
    if (!postfix) {
      let pos = i + 2;
      while (pos < blank.length && /\s/.test(blank[pos])) pos++;
      const end = readOperandEnd(pos);
      if (end !== -1) {
        flagAssignment({
          code: code.slice(pos, end),
          blank: blank.slice(pos, end)
        }, pos);
      }
    }
    i++;
  }
  // <receiver>.__proto__ <assign>: only an assignment
  // (plain, compound or ++/--) is a write; a read, a
  // comparison and a literal key stay green.
  for (const idx of wordIndices(blank, '__proto__')) {
    if (!assignAt(idx + '__proto__'.length)) continue;
    let j = idx;
    while (j > 0 && /\s/.test(blank[j - 1])) j--;
    let receiverEnd;
    if (j >= 2 && blank.slice(j - 2, j) === '?.') {
      receiverEnd = j - 2;
    } else if (j > 0 && blank[j - 1] === '.') {
      receiverEnd = j - 1;
    } else continue;
    const receiver = extractExprBefore(code, blank,
      receiverEnd, pairs);
    if (receiver) {
      flagIfBridge('__proto__ assignment', receiver, 1,
        receiver.start);
    }
  }
  // <receiver>['__proto__'] <assign>, compound and
  // template key spellings included. (The bracket
  // scan already flags computed access on the bridge
  // whatever the key; this keeps the write judged in
  // this scan too, like the dot spelling.)
  for (let i = 0; i < blank.length; i++) {
    if (blank[i] !== '[') continue;
    const close = pairs.get(i);
    if (close === undefined || !assignAt(close + 1)) continue;
    const keyValues = literalValuesExpr({
      code: code.slice(i + 1, close),
      blank: blank.slice(i + 1, close)
    });
    if (!keyValues.includes('__proto__')) continue;
    let receiverEnd = i;
    let j = i;
    while (j > 0 && /\s/.test(blank[j - 1])) j--;
    if (j >= 2 && blank.slice(j - 2, j) === '?.') {
      receiverEnd = j - 2;
    }
    const receiver = extractExprBefore(code, blank,
      receiverEnd, pairs);
    if (receiver) {
      flagIfBridge('__proto__ assignment', receiver, 1,
        receiver.start);
    }
  }
  // Coordinator gap (round 26 review): a for-of/in
  // target carries no '=' (for (tauri.event of xs)
  // {} replaces the member each iteration), so the
  // assignment scan above never judges it. The head
  // left of a top-level of/in is judged as an
  // assignment target; a declaration head
  // (for (var i of xs)) and generic targets stay
  // green through flagAssignment itself.
  for (const idx of wordIndices(blank, 'for')) {
    let pos = idx + 'for'.length;
    while (pos < blank.length && /\s/.test(blank[pos])) {
      pos++;
    }
    if (blank[pos] !== '(') continue;
    const close = pairs.get(pos);
    if (close === undefined) continue;
    const head = {
      code: code.slice(pos + 1, close),
      blank: blank.slice(pos + 1, close)
    };
    const parts = topLevelCommaParts(head);
    const first = parts ? parts[0] : head;
    const m = /\b(?:of|in)\b/.exec(first.blank);
    if (!m) continue;
    let target = sliceArg(first, 0, m.index);
    const decl = /^\s*(?:var|let|const)\s+/
      .exec(target.blank);
    if (decl) {
      target = sliceArg(target, decl[0].length,
        target.blank.length);
    }
    flagAssignment(target, idx);
  }
  // Round 27 بسيط 4: redeclaration of the bridge
  // local. var tauri = {}; inside the IIFE before
  // init() rode the pinned declaration shape past
  // the assignment scan (a declaration initializer
  // is exempt there), while invoke was already
  // extracted and the if (tauri && tauri.event)
  // guard silently skipped all three listen
  // registrations. Exactly one declaration is
  // reviewed: var tauri = window.__TAURI__ || null
  // (analyzeWindow also pins its exact spelling and
  // its position immediately before the invoke
  // extraction). A second declaration with a value,
  // any other value, let/const (a shadowing binding
  // wherever it stands; at IIFE top level it is
  // also a SyntaxError against the var), a pattern
  // binding ({ tauri }, [tauri], { x: tauri }), a
  // function/class declaration, a parameter or catch
  // binding named tauri, and any __TAURI__
  // declaration are unreviewed forms. The scan is
  // scope-blind like every scan here: a shadowing
  // declaration inside a block or inner function is
  // flagged as unreviewed even though it cannot
  // reach the outer binding. One precise exception:
  // var tauri; with no initializer does not clear
  // the value in JS (the hoisted binding keeps
  // whatever the pinned declaration assigned), so
  // it stays green; a for-of/in var tauri does
  // assign each iteration and is flagged.
  {
    let pinnedDeclarations = 0;
    const judgeBinders = (binders, kind, init) => {
      for (const binder of binders) {
        if (binder === '__TAURI__') {
          push('declaration of __TAURI__ is not a ' +
            'reviewed form');
        } else if (binder === 'tauri') {
          if (kind === 'var' && init === null) continue;
          if (kind === 'var' && init !== null &&
              init.blank.replace(/\s+/g, '') ===
                'window.__TAURI__||null') {
            pinnedDeclarations++;
            if (pinnedDeclarations > 1) {
              push('second tauri declaration is not a ' +
                'reviewed form');
            }
            continue;
          }
          push(kind + ' declaration of tauri is not a ' +
            'reviewed form');
        }
      }
    };
    const prevNonSpace = (idx) => {
      let j = idx;
      while (j > 0 && /\s/.test(blank[j - 1])) j--;
      return j > 0 ? blank[j - 1] : '';
    };
    const nextNonSpace = (idx) => {
      let j = idx;
      while (j < blank.length && /\s/.test(blank[j])) j++;
      return { ch: blank[j] || '', index: j };
    };
    for (const kind of ['var', 'let', 'const']) {
      for (const idx of wordIndices(blank, kind)) {
        if (prevNonSpace(idx) === '.') continue;
        if (nextNonSpace(idx + kind.length).ch === ':') {
          continue; // an object key / label, not a decl
        }
        let pos = idx + kind.length;
        for (;;) {
          while (pos < blank.length &&
              /\s/.test(blank[pos])) pos++;
          const patternStart = pos;
          if (blank[pos] === '{' || blank[pos] === '[') {
            const close = pairs.get(pos);
            if (close === undefined) break;
            pos = close + 1;
          } else {
            const ident = /^[A-Za-z_$][\w$]*/
              .exec(blank.slice(pos));
            if (!ident) break;
            pos += ident[0].length;
          }
          const binders = patternBinders({
            code: code.slice(patternStart, pos),
            blank: blank.slice(patternStart, pos) });
          let init = null;
          let separator = '';
          let j = pos;
          while (j < blank.length && /\s/.test(blank[j])) j++;
          if (/^(?:of|in)(?![\w$])/.test(blank.slice(j))) {
            // for (var tauri of xs): assigns per
            // iteration, unlike a bare var tauri;.
            judgeBinders(binders, kind + '-of/in',
              { code: '', blank: '' });
            break;
          }
          if (blank[j] === '=' && blank[j + 1] !== '=' &&
              blank[j + 1] !== '>') {
            const initStart = j + 1;
            let depth = 0;
            let end = initStart;
            for (; end < blank.length; end++) {
              const ch = blank[end];
              if (ch === '(' || ch === '[' || ch === '{') {
                depth++;
              } else if (ch === ')' || ch === ']' ||
                  ch === '}') {
                if (depth === 0) break;
                depth--;
              } else if (depth === 0 &&
                  (ch === ',' || ch === ';')) break;
            }
            init = { code: code.slice(initStart, end),
              blank: blank.slice(initStart, end) };
            separator = blank[end] || '';
            pos = end;
          } else {
            separator = blank[j] || '';
            pos = j;
          }
          judgeBinders(binders, kind, init);
          if (separator !== ',') break;
          pos++; // next declarator
        }
      }
    }
    for (const kind of ['function', 'class']) {
      for (const idx of wordIndices(blank, kind)) {
        if (prevNonSpace(idx) === '.') continue;
        if (nextNonSpace(idx + kind.length).ch === ':') {
          continue;
        }
        let pos = idx + kind.length;
        while (pos < blank.length && /\s/.test(blank[pos])) {
          pos++;
        }
        if (kind === 'function' && blank[pos] === '*') {
          pos++;
          while (pos < blank.length &&
              /\s/.test(blank[pos])) pos++;
        }
        const name = /^[A-Za-z_$][\w$]*/
          .exec(blank.slice(pos));
        if (name && (name[0] === 'tauri' ||
            name[0] === '__TAURI__')) {
          // Round 29 بسيط 5: a named function/class
          // expression shadows the bridge local
          // inside itself exactly like a declaration
          // ((function tauri() { return tauri; }),
          // (class tauri {}), const f = function
          // tauri() {}, const C = class tauri {}),
          // so the expression name is read in this
          // shadowing scan too. A method named tauri
          // is a property name, not a binding, and
          // stays green.
          push(kind + ' declaration/expression of ' +
            name[0] + ' is not a reviewed form');
        }
        if (kind === 'function') {
          // Parameters shadow the bridge local inside
          // the body, where the write scans would
          // judge tauri.* as the bridge anyway.
          let j = name ? pos + name[0].length : pos;
          while (j < blank.length && /\s/.test(blank[j])) j++;
          if (blank[j] === '(') {
            const close = pairs.get(j);
            if (close !== undefined) {
              const params = {
                code: code.slice(j + 1, close),
                blank: blank.slice(j + 1, close) };
              const parts = trimArg(params).code
                ? (topLevelCommaParts(params) || [params])
                : [];
              for (const part of parts) {
                judgeBinders(patternBinders(part),
                  'parameter', { code: '', blank: '' });
              }
            }
          }
        }
      }
    }
    // Round 28 بسيط 4: method / setter / constructor
    // parameters shadow the bridge local exactly like
    // function/arrow parameters (const o28 =
    // { m28(tauri) {} }, class C28 { m28(tauri) {} },
    // set x28(tauri) {}, constructor(tauri) {}), in
    // every modifier spelling. Class members are read
    // from the literal class, object methods from
    // object-literal braces only, so a control header
    // (if (tauri) {}) or a call followed by a block
    // stays green.
    const judgeParams = (params) => {
      const parts = trimArg(params).code
        ? (topLevelCommaParts(params) || [params]) : [];
      for (const part of parts) {
        judgeBinders(patternBinders(part), 'parameter',
          { code: '', blank: '' });
      }
    };
    for (const idx of wordIndices(blank, 'class')) {
      if (prevNonSpace(idx) === '.') continue;
      if (nextNonSpace(idx + 'class'.length).ch === ':') {
        continue;
      }
      const parsed = parseClassCandidate(
        { code: code.slice(idx), blank: blank.slice(idx) }, 0);
      if (!parsed) continue;
      for (const member of parsed.candidate.members) {
        if (member.params) judgeParams(member.params);
      }
    }
    const isObjectBrace = (idx) => {
      let j = idx;
      while (j > 0 && /\s/.test(code[j - 1])) j--;
      if (j === 0) return false;
      if (code.slice(j - 2, j) === '${') return true;
      if (code.slice(j - 3, j) === '...') return true;
      const prev = code[j - 1];
      if ('=(:,[!&|?+-*/%<>~^'.includes(prev)) {
        return !(prev === '>' && code.slice(j - 2, j) === '=>');
      }
      const word = wordBefore(blank, idx);
      return !!(word && word.end === j &&
        ['return', 'typeof', 'void', 'delete', 'new',
          'await', 'yield', 'case', 'throw', 'in',
          'instanceof', 'default', 'of'].includes(word.word));
    };
    for (let i = 0; i < blank.length; i++) {
      if (blank[i] !== '{' || !isObjectBrace(i)) continue;
      const close = pairs.get(i);
      if (close === undefined) continue;
      const inner = { code: code.slice(i + 1, close),
        blank: blank.slice(i + 1, close) };
      if (!/\b(?:tauri|__TAURI__)\b/.test(inner.blank) ||
          !inner.blank.includes('(')) continue;
      const parts = trimArg(inner).code
        ? (topLevelCommaParts(inner) || [inner]) : [];
      for (const part of parts) {
        const t = trimArg(part);
        const member = parseMethodAt(t, 0, false);
        if (!member || !member.params) continue;
        let rest = member.end;
        while (rest < t.code.length &&
            /\s/.test(t.code[rest])) rest++;
        if (rest === t.code.length) judgeParams(member.params);
      }
    }
    // Arrow parameters: (tauri) => ..., tauri => ...
    for (let i = 0; i + 1 < blank.length; i++) {
      if (blank.slice(i, i + 2) !== '=>') continue;
      let j = i;
      while (j > 0 && /\s/.test(blank[j - 1])) j--;
      if (j > 0 && blank[j - 1] === ')') {
        const open = pairs.get(j - 1);
        if (open === undefined) continue;
        const params = { code: code.slice(open + 1, j - 1),
          blank: blank.slice(open + 1, j - 1) };
        const parts = trimArg(params).code
          ? (topLevelCommaParts(params) || [params]) : [];
        for (const part of parts) {
          judgeBinders(patternBinders(part), 'parameter',
            { code: '', blank: '' });
        }
      } else {
        const word = wordBefore(blank, j);
        if (word) {
          judgeBinders([word.word], 'parameter',
            { code: '', blank: '' });
        }
      }
      i++;
    }
    for (const idx of wordIndices(blank, 'catch')) {
      if (prevNonSpace(idx) === '.') continue;
      const next = nextNonSpace(idx + 'catch'.length);
      if (next.ch !== '(') continue; // optional binding
      const close = pairs.get(next.index);
      if (close === undefined) continue;
      judgeBinders(patternBinders({
        code: code.slice(next.index + 1, close),
        blank: blank.slice(next.index + 1, close) }),
        'catch', { code: '', blank: '' });
    }
    for (const idx of wordIndices(blank, 'import')) {
      if (prevNonSpace(idx) === '.') continue;
      const next = nextNonSpace(idx + 'import'.length);
      if (next.ch === '(' || next.ch === '.') continue;
      // Round 28 مشتبه راكب: a multiline import clause
      // (import {\n tauri\n} from "x28";) is scanned
      // through to its module specifier string (or
      // the closing semicolon), not cut at the first
      // newline; a string-named import inside the
      // braces is not the specifier.
      let end = blank.length;
      let depth = 0;
      for (let j = idx; j < blank.length; j++) {
        const ch = blank[j];
        if (ch === '{') depth++;
        else if (ch === '}') depth--;
        else if (ch === ';' && depth === 0) { end = j; break; }
        else if ((code[j] === "'" || code[j] === '"') &&
            blank[j] !== code[j]) {
          let k = j + 1;
          while (k < code.length) {
            if (code[k] === '\\') { k += 2; continue; }
            if (code[k] === code[j]) { k++; break; }
            if (code[k] === '\n') break;
            k++;
          }
          if (depth === 0) { end = k; break; }
          j = k - 1;
        }
      }
      const statement = blank.slice(idx, end);
      if (/\b(?:tauri|__TAURI__)\b/.test(statement)) {
        push('import binding of tauri is not a ' +
          'reviewed form');
      }
    }
  }
  return problems;
}
function analyzeWindow(windowName, files, expected) {
  const problems = [];
  const commands = new Set();
  const literalCounts = {};
  const listenCounts = {};
  const mainFile = windowName === 'widget' ? 'app.js' : 'settings-app.js';
  for (const file of files) {
    const { code, blank } = scanJs(file.text);
    const isMain = file.name === mainFile;
    const at = (msg) => problems.push(file.name + ': ' + msg);
    if (/(['"`])(invoke|listen|emitTo|emit|once)\1/.test(code)) {
      at('computed invoke/listen/emit/emitTo/once name string');
    }
    if (wordIndices(blank, 'emit').length) at('JS emit is not used');
    // Round 25 بسيط 4: emitTo pinned to zero in every
    // loaded file, exactly like once below --
    // tauri.event.emitTo(...) and
    // tauri.window.getCurrentWindow().emitTo(...) carry
    // the word in code position, while comment/string
    // prose is blanked in blank and stays green; the
    // exact 'emitTo' string is banned above and its
    // compound/template key spellings ('emit' + 'To',
    // `emitTo`) by the bridge-key scan.
    if (wordIndices(blank, 'emitTo').length) {
      at('emitTo is not used (event.emitTo is uncounted ' +
        'emitting)');
    }
    // Round 24 بسيط 5: once pinned to zero in every
    // loaded file -- tauri.event.once(...) (dot,
    // ?.once, .once.call), a literal bridge copy used
    // in place (({ ...tauri.event }).once(...),
    // Object.assign({}, tauri.event).once(...)) and
    // destructured { once } / { event } then .once all
    // carry the word in code position. Comments and
    // string prose are blanked in blank, so "fires
    // once" in a comment or a longer string stays
    // green; the exact 'once' / "once" / `once` string
    // is banned above and compound keys ('on' + 'ce')
    // by the bridge-key scan.
    if (wordIndices(blank, 'once').length) {
      at('once is not used (event.once is uncounted ' +
        'listening)');
    }
    // Round 17: a \uXXXX / \u{...} escape in code position
    // can only be an escaped identifier (inv\u006fke) --
    // strings, regexes and comments are blanked in blank,
    // so legitimate escapes there stay green. Banned in
    // every loaded file rather than decoded, so no
    // spelling of invoke/listen/core/__TAURI__ slips the
    // word scan.
    if (/\\u(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]+\})/.test(blank)) {
      at('unicode-escaped identifier (\\u escape in code)');
    }
    for (const p of bracketAccessProblems(code, blank)) at(p);
    for (const p of reflectKeyProblems(code, blank)) at(p);
    for (const p of bridgeDestructureProblems(code, blank)) {
      at(p);
    }
    for (const p of bridgeWriteProblems(code, blank)) at(p);
    // listen: only tauri.event.listen('literal', ...) in
    // the main file (plus the Settings existence guard).
    let listenGuards = 0;
    for (const idx of wordIndices(blank, 'listen')) {
      if (!isMain) { at('listen in a shared file'); continue; }
      if (code.slice(idx - 12, idx) !== 'tauri.event.') {
        at('listen not via tauri.event'); continue;
      }
      const rest = code.slice(idx + 6);
      const lit = /^\s*\(\s*'([a-z-]+)'\s*,/.exec(rest);
      if (lit) {
        listenCounts[lit[1]] = (listenCounts[lit[1]] || 0) + 1;
      } else if (/^\s*\)/.test(rest)) {
        listenGuards++;
      } else at('listen with a non-literal event name');
    }
    const wantGuards = file.name === 'settings-app.js' ? 1 : 0;
    if (isMain && listenGuards !== wantGuards) {
      at('listen guard count ' + listenGuards + ' !== ' + wantGuards);
    }
    // The bridge object itself: pinned declaration forms.
    const coreCount = wordIndices(blank, 'core').length;
    const tauriCount = wordIndices(blank, '__TAURI__').length;
    const rawCount = wordIndices(blank, 'rawInvoke').length;
    if (isMain) {
      // Round 20 بسيط 3: the variable invoke sites are
      // pinned below, but reassigning the variable
      // before the site was not -- inserting
      // command = 'import_settings'; before
      // invoke(command, sendArgs) / invoke(command, args)
      // passed with []. Pin every code occurrence of the
      // word command (wrapper parameter, rawInvoke call,
      // reviewed ternary declaration, variable sites and
      // the reviewed helper parameter/call: 6 in each
      // main file) and the single reviewed assignment
      // form (the var command = ... ternary), so a
      // reassignment, a shadowing declaration or a
      // destructured command all break the pin. Comments
      // and strings are blanked, so prose mentioning
      // command stays green; shared files are not pinned
      // (settings.js has a legitimate command: property
      // and no invoke for it to reach).
      const commandCount = wordIndices(blank, 'command').length;
      if (commandCount !== 6) {
        at('command occurrences ' + commandCount + ' !== 6');
      }
      const commandAssigns = patternMatches(code, blank,
        /\bcommand\s*=(?![=>])/).length;
      if (commandAssigns !== 1) {
        at('command assignment forms ' + commandAssigns +
          ' !== 1 (only the reviewed ternary)');
      }
      if (coreCount !== 2) at('core occurrences ' + coreCount + ' !== 2');
      if (tauriCount !== 1) at('__TAURI__ occurrences ' + tauriCount);
      if (rawCount !== 2) at('rawInvoke occurrences ' + rawCount);
      if (patternMatches(code, blank,
          /var tauri = window\.__TAURI__ \|\| null;/).length !== 1) {
        at('tauri declaration form changed');
      }
      // Round 27 بسيط 4: the one reviewed declaration
      // also keeps its position immediately before
      // the invoke extraction; moving it after the
      // extraction (or into a later scope) would
      // leave invoke null and the listen guard
      // silently skipping registration, with the
      // form count above still 1. Redeclarations
      // with any other value are judged in
      // bridgeWriteProblems.
      if (patternMatches(code, blank,
          /var tauri = window\.__TAURI__ \|\| null;\n {2}var invoke = tauri && tauri\.core \? tauri\.core\.invoke : null;/).length !== 1) {
        at('tauri declaration position changed (must ' +
          'immediately precede the invoke extraction)');
      }
      if (patternMatches(code, blank,
          /var rawInvoke = invoke;/).length !== 1) {
        at('rawInvoke declaration form changed');
      }
      if (patternMatches(code, blank,
          /rawInvoke\(command, args\)/).length !== 1) {
        at('rawInvoke call form changed');
      }
    } else {
      if (coreCount) at('core in a shared file');
      if (tauriCount) at('__TAURI__ in a shared file');
      if (rawCount) at('rawInvoke in a shared file');
      if (wordIndices(blank, 'invokeWithImportRetry').length) {
        at('invokeWithImportRetry in a shared file');
      }
      if (wordIndices(blank, 'saveShellToggle').length) {
        at('saveShellToggle in a shared file');
      }
    }
    // Every invoke occurrence, classified. Anything that
    // is not a reviewed form is an alias/unreviewed use.
    let memberForms = 0;
    let declForms = 0;
    let wrapperForms = 0;
    let rawAssignForms = 0;
    const variableSites = [];
    for (const idx of wordIndices(blank, 'invoke')) {
      if (!isMain) { at('invoke in a shared file'); continue; }
      const prev = prevToken(blank, idx);
      const next = nextToken(blank, idx, 6);
      const after = code.slice(idx + 6);
      if (prev.token === '.') {
        if (code.slice(idx - 11, idx) === 'tauri.core.' &&
            /^ : null;/.test(after)) memberForms++;
        else at('member invoke outside the declaration (alias)');
        continue;
      }
      if (code.slice(idx - 4, idx) === 'var ' &&
          /^ = tauri && tauri\.core \? tauri\.core\.invoke : null;/
            .test(after)) { declForms++; continue; }
      if (/^ = function \(command, args\)/.test(after)) {
        wrapperForms++; continue;
      }
      if (code.slice(idx - 16, idx) === 'var rawInvoke = ') {
        rawAssignForms++; continue;
      }
      if (next.token === '(') {
        const argText = code.slice(next.index + 1);
        const lit = /^\s*'([a-z_]+)'\s*[,)]/.exec(argText);
        if (lit) {
          commands.add(lit[1]);
          literalCounts[lit[1]] = (literalCounts[lit[1]] || 0) + 1;
          continue;
        }
        const varSite = /^\s*(command\s*,\s*(?:sendArgs|args)\s*\))/
          .exec(argText);
        if (varSite) {
          variableSites.push('invoke(' +
            varSite[1].replace(/\s+/g, ''));
          continue;
        }
        at('invoke with an unreviewed command argument: ' +
          argText.slice(0, 40).trim());
        continue;
      }
      // Bare invoke: boolean contexts only. An alias
      // (const inv = invoke), a pass-through (foo(invoke)),
      // a member call (invoke.call) or destructuring all
      // land outside the pinned pairs.
      let pair = prev.token + next.token;
      if (prev.token === '(') {
        const before = prevToken(blank, prev.index);
        let w = before.index;
        while (w >= 0 && /[\w$]/.test(blank[w])) w--;
        const word = blank.slice(w + 1, before.index + 1);
        if (word !== 'if') pair = 'not-if' + pair;
      }
      if (!BARE_INVOKE_PAIRS.has(pair)) {
        at('bare invoke outside a boolean context (alias?): ' +
          prev.token + ' invoke ' + next.token);
      }
    }
    if (isMain) {
      if (memberForms !== 1) at('declaration member invoke x' + memberForms);
      if (declForms !== 1) at('invoke declaration x' + declForms);
      if (wrapperForms !== 1) at('invoke wrapper x' + wrapperForms);
      if (rawAssignForms !== 1) at('rawInvoke assign x' + rawAssignForms);
      const wantSites = windowName === 'widget'
        ? ['invoke(command,sendArgs)']
        : ['invoke(command,args)', 'invoke(command,args)'];
      if (JSON.stringify(variableSites) !== JSON.stringify(wantSites)) {
        at('variable invoke sites ' + JSON.stringify(variableSites) +
          ' !== ' + JSON.stringify(wantSites));
      }
      // Reviewed variable-command forms, pinned exactly.
      if (windowName === 'widget') {
        const ternary = patternMatches(code, blank,
          /var command = kind === 'autostart' \? 'set_autostart' : 'set_tray_visible';/);
        if (ternary.length !== 1) at('autostart/tray command ternary x' + ternary.length);
        else { commands.add('set_autostart'); commands.add('set_tray_visible'); }
        const retryTotal = wordIndices(blank, 'invokeWithImportRetry').length;
        const retryDef = patternMatches(code, blank,
          /function invokeWithImportRetry\(command, args, guardSnapshot, pending\)/).length;
        const retryVar = patternMatches(code, blank,
          /(?<!function )invokeWithImportRetry\(command\s*,/).length;
        const retryLit = patternMatches(code, blank,
          /invokeWithImportRetry\('([a-z_]+)'\s*,/);
        if (retryDef !== 1 || retryVar !== 1 ||
            retryTotal !== retryDef + retryVar + retryLit.length) {
          at('invokeWithImportRetry forms def/var/lit/total ' +
            [retryDef, retryVar, retryLit.length, retryTotal].join('/'));
        }
        for (const m of retryLit) commands.add(m[1]);
      } else {
        const ternary = patternMatches(code, blank,
          /var command = kind === 'day' \? 'set_tracking_prayer'\s*: kind === 'reset' \? 'reset_tracking' : 'set_tracking_enabled';/);
        if (ternary.length !== 1) at('tracking command ternary x' + ternary.length);
        else {
          commands.add('set_tracking_prayer');
          commands.add('reset_tracking');
          commands.add('set_tracking_enabled');
        }
        const toggleTotal = wordIndices(blank, 'saveShellToggle').length;
        const toggleDef = patternMatches(code, blank,
          /function saveShellToggle\(group, command, argKey, value, gen\)/).length;
        const toggleLit = patternMatches(code, blank,
          /saveShellToggle\('[a-z]+', '([a-z_]+)'\s*,/);
        if (toggleDef !== 1 || toggleLit.length !== 2 ||
            toggleTotal !== toggleDef + toggleLit.length) {
          at('saveShellToggle forms def/lit/total ' +
            [toggleDef, toggleLit.length, toggleTotal].join('/'));
        }
        for (const m of toggleLit) commands.add(m[1]);
      }
    }
  }
  setDiffProblems(windowName + ' commands', commands,
    expected.commands, problems);
  countDiffProblems(windowName + ' literal invoke',
    literalCounts, expected.literalCounts, problems);
  countDiffProblems(windowName + ' listen',
    listenCounts, expected.listenCounts, problems);
  return { problems, commands, literalCounts, listenCounts };
}
function splitRustArgs(code, blank, openIdx) {
  // Top-level argument texts of the call whose '(' is at
  // openIdx, or null when unbalanced. Structure is read
  // from blank (strings/comments blanked, so commas and
  // parens inside them cannot split), text from code.
  const args = [];
  let depth = 0;
  let start = openIdx + 1;
  for (let j = openIdx; j < blank.length; j++) {
    const ch = blank[j];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth--;
      if (depth === 0) {
        args.push(code.slice(start, j));
        return args;
      }
      if (depth < 0) return null;
    } else if (ch === ',' && depth === 1) {
      args.push(code.slice(start, j));
      start = j + 1;
    }
  }
  return null;
}
function analyzeRustEmit(rustTexts, expectedCounts) {
  // Round 17: every src-tauri/src/*.rs file is scanned
  // (round 18: subdirectories included, recursively;
  // array of { name, text }; a bare string is one file),
  // whitespace/comments around the dot still count
  // (app . emit(...)), emit_filter counts by its first
  // argument and emit_to by its second (the first is the
  // target label), and every emit/emit_to/emit_filter
  // word must be one of the counted call sites -- a bare
  // word, a helper definition or a method reference
  // (let f = app.emit) is flagged, not skipped.
  // Round 30 بسيط 8: the emit_str/emit_str_to/
  // emit_str_filter family tauri::Emitter also defines
  // counts the same way (emit_str_to by its second
  // argument), orphan words included, so an unheard
  // event sent through them is caught like its
  // sisters. Rust-side listening is pinned to zero
  // in the same scan: listen/listen_any/unlisten/
  // once_any words and a .once method (app.once(...);
  // the shipped std::iter::once is not a method call
  // and stays green) are unreviewed listening, never
  // part of the JS listen contract.
  const problems = [];
  const counts = {};
  const files = (Array.isArray(rustTexts) ? rustTexts : [rustTexts])
    .map((f) => (typeof f === 'string'
      ? { name: 'lib.rs', text: f } : f));
  for (const file of files) {
    const { code, blank } = scanRust(file.text);
    const at = (msg) => problems.push(file.name + ': ' + msg);
    const siteWords = new Set();
    const siteRe =
      /\.\s*(emit_str_to|emit_str_filter|emit_str|emit_to|emit_filter|emit)\s*\(/g;
    let m;
    while ((m = siteRe.exec(blank)) !== null) {
      const word = m[1];
      siteWords.add(m.index + m[0].indexOf(word));
      const args = splitRustArgs(code, blank,
        m.index + m[0].length - 1);
      if (!args) { at(word + ' call with unbalanced parens'); continue; }
      const eventArg = (args[word.endsWith('_to') ? 1 : 0] ||
        '').trim();
      const lit = /^"([a-z-]+)"$/.exec(eventArg) ||
        /^r"([a-z-]+)"$/.exec(eventArg) ||
        /^r(#+)"([a-z-]+)"\1$/.exec(eventArg);
      if (!lit) {
        at(word + ' with a non-literal event name: ' +
          eventArg.slice(0, 40));
        continue;
      }
      const name = lit[lit.length - 1];
      counts[name] = (counts[name] || 0) + 1;
    }
    for (const word of ['emit', 'emit_to', 'emit_filter',
        'emit_str', 'emit_str_to', 'emit_str_filter']) {
      for (const idx of wordIndices(blank, word)) {
        if (!siteWords.has(idx)) {
          at('rust ' + word + ' not a counted method call');
        }
      }
    }
    for (const word of ['listen', 'listen_any', 'unlisten',
        'once_any']) {
      for (const idx of wordIndices(blank, word)) {
        at('rust ' + word + ' listening is not used');
      }
    }
    if (/\.\s*once(?![\w$])/.test(blank) ||
        /\bListener\s*::\s*once(?![\w$])/.test(blank)) {
      at('rust once listening is not used');
    }
  }
  countDiffProblems('rust emit', counts, expectedCounts, problems);
  return { problems, counts };
}
function rustSourceFiles(rootDir) {
  // Round 18 بسيط 4: recurse into subdirectories --
  // reading only the top level left a module such as
  // src-tauri/src/sub/mod.rs emit-blind once its floor
  // was added. Every *.rs under src-tauri/src/ is
  // scanned, named by its path relative to that root
  // (sub/mod.rs). rootDir is only for the mutation
  // test's simulated tree.
  const root = rootDir ||
    path.join(__dirname, '..', 'src-tauri', 'src');
  const files = [];
  const walk = (dir, prefix) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1
        : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const rel = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        walk(path.join(dir, entry.name), rel);
      } else if (entry.name.endsWith('.rs')) {
        files.push({
          name: rel,
          text: fs.readFileSync(path.join(dir, entry.name), 'utf8')
        });
      }
    }
  };
  walk(root, '');
  return files;
}
function rustHandlerCommands(rustText) {
  const { blank } = scanRust(rustText);
  const m = /generate_handler!\[([\s\S]*?)\]/.exec(blank);
  if (!m) return null;
  return new Set(m[1].split(',').map((s) => s.trim()).filter(Boolean));
}
const WIDGET_EXPECTED = {
  commands: new Set(['load_state', 'save_settings', 'get_shell_state',
    'set_autostart', 'set_tray_visible', 'send_reminder', 'claim_adhan',
    'send_prayer_notification', 'check_update', 'notify_update_available',
    'set_tracking_prayer', 'hide_widget', 'quit_widget', 'open_settings',
    'resize_widget', 'notify_settings_changed']),
  literalCounts: { resize_widget: 1, notify_settings_changed: 1,
    save_settings: 2, get_shell_state: 1, send_reminder: 1,
    claim_adhan: 1, send_prayer_notification: 1, open_settings: 1,
    notify_update_available: 1, check_update: 1, hide_widget: 1,
    quit_widget: 1, load_state: 2 },
  listenCounts: { 'stop-adhan': 1, 'settings-changed': 1,
    'times-updated': 1 }
};
const SETTINGS_EXPECTED = {
  commands: new Set(['load_state', 'sync_location', 'get_shell_state',
    'set_autostart', 'set_tray_visible', 'set_reminder_enabled',
    'set_alert_settings', 'set_asr_school', 'set_calc_method',
    'set_ui_settings', 'set_feature_settings', 'export_settings',
    'import_settings', 'open_external', 'check_update', 'install_update',
    'set_tracking_prayer', 'set_tracking_enabled', 'reset_tracking',
    'list_monitors', 'set_monitor', 'notify_settings_changed',
    'stop_adhan']),
  literalCounts: { notify_settings_changed: 1, list_monitors: 1,
    set_ui_settings: 1, get_shell_state: 1, sync_location: 1,
    set_alert_settings: 1, set_feature_settings: 1, load_state: 2,
    set_reminder_enabled: 1, stop_adhan: 1, set_asr_school: 1,
    set_calc_method: 1, export_settings: 1, import_settings: 1,
    check_update: 1, install_update: 1, open_external: 1,
    set_monitor: 1 },
  listenCounts: { 'settings-changed': 1 }
};
const EMIT_EXPECTED = { 'settings-changed': 1, 'times-updated': 3,
  'stop-adhan': 4 };
// Round 18 بسيط 1: scriptNames must tokenize HTML
// comments the way a browser does, not with the
// naive /<!--[\s\S]*?-->/g regex it used before:
// abrupt closings (<!-->, <!--->), the incorrect
// closing --!> and <!-- inside an attribute value
// all hid a live <script> from the contract gate
// while the browser loaded it. This is the
// stripHtmlComments logic from tests/offline.test.js
// (round-12/13: attribute-aware tags, RAWTEXT kept,
// RCDATA blanked, unterminated comment/tag reported
// in problems instead of swallowing the rest;
// round 19: RCDATA/plaintext blanking only outside
// foreign content -- inside <svg>/<math> their
// children are parsed as elements, so a <script>
// there is live markup, not text, and blanking it
// hid it from scriptNames);
// keep the copies in offline.test.js and
// round12-ci.test.js in sync.
function stripHtmlComments(html) {
  const problems = [];
  let out = '';
  let i = 0;
  const lower = html.toLowerCase();
  const RAWTEXT_KEEP = new Set(['script', 'style']);
  const RCDATA_BLANK = new Set([
    'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes'
  ]);
  // Round 19: foreign-content roots. A stack (not a
  // bare depth count) so a mismatched </math> inside
  // <svg> cannot end foreign content early and let
  // RCDATA blanking hide a live script again.
  const FOREIGN_ROOTS = new Set(['svg', 'math']);
  const foreignStack = [];

  // Consume a tag starting at html[start] === '<' (start or
  // end tag), attribute-aware: a quoted value may contain
  // <!--, > and the other quote. Returns the index just
  // past '>', the lowercased tag name, whether it is an
  // end tag, and whether it carries the self-closing
  // flag ('/>' in tag position; a '/' inside an unquoted
  // attribute value belongs to the value and does not
  // set it). An unterminated quote/tag is a problem,
  // never a silent swallow.
  function parseTag(start) {
    let j = start + 1;
    let closing = false;
    if (html[j] === '/') { closing = true; j++; }
    const nameStart = j;
    while (j < html.length && !/[\s/>]/.test(html[j])) j++;
    const name = lower.slice(nameStart, j);
    while (j < html.length) {
      while (j < html.length && /\s/.test(html[j])) j++;
      if (j >= html.length) break;
      if (html[j] === '>') {
        return { end: j + 1, name, closing, selfClosing: false };
      }
      if (html[j] === '/') {
        if (html[j + 1] === '>') {
          return { end: j + 2, name, closing, selfClosing: true };
        }
        j++; // stray solidus: ignored, attributes follow
        continue;
      }
      // Attribute name: up to whitespace, '=', '>' or '/'.
      while (j < html.length && !/[\s=/>]/.test(html[j])) j++;
      while (j < html.length && /\s/.test(html[j])) j++;
      if (html[j] === '=') {
        j++;
        while (j < html.length && /\s/.test(html[j])) j++;
        const quote = html[j];
        if (quote === '"' || quote === "'") {
          const close = html.indexOf(quote, j + 1);
          if (close === -1) {
            problems.push('unterminated quoted attribute ' +
              'value in <' + name + '> at offset ' + start +
              ' — the rest of the document would be inside ' +
              'the tag to a browser');
            return { end: html.length, name, closing,
              selfClosing: false };
          }
          j = close + 1;
        } else {
          // Unquoted value: up to whitespace or '>' (a '/'
          // belongs to the value, per the tokenizer).
          while (j < html.length && !/[\s>]/.test(html[j])) j++;
        }
      }
    }
    problems.push('unterminated <' + name + '> tag at ' +
      'offset ' + start);
    return { end: html.length, name, closing,
      selfClosing: false };
  }

  while (i < html.length) {
    if (html.startsWith('<!--', i)) {
      // Comment in data state (round-12 abrupt closings).
      if (html.startsWith('<!-->', i)) { i += 5; continue; }
      if (html.startsWith('<!--->', i)) { i += 6; continue; }
      const normal = html.indexOf('-->', i + 4);
      const incorrect = html.indexOf('--!>', i + 4);
      let end = -1;
      let endLen = 0;
      if (normal !== -1 && (incorrect === -1 || normal < incorrect)) {
        end = normal;
        endLen = 3;
      } else if (incorrect !== -1) {
        end = incorrect;
        endLen = 4;
      }
      if (end === -1) {
        problems.push('unterminated HTML comment at offset ' +
          i + ' — the rest of the document would be ' +
          'comment to a browser and invisible to this scan');
        break;
      }
      i = end + endLen;
      continue;
    }
    const next = html[i + 1] || '';
    const afterSlash = html[i + 2] || '';
    if (html[i] === '<' &&
        (/[A-Za-z]/.test(next) ||
         (next === '/' && /[A-Za-z]/.test(afterSlash)))) {
      const tag = parseTag(i);
      out += html.slice(i, tag.end);
      i = tag.end;
      // Round 19: foreign content. inForeign is the
      // state the tag itself sits in, before it opens
      // or closes a root. A self-closing root (<svg/>)
      // is empty and opens nothing; a closing root
      // pops up to its matching open root, and a
      // closing root with no match is ignored (it
      // does not end foreign content a browser is
      // still inside). Roots inside comments,
      // attribute values and RAWTEXT/RCDATA content
      // never reach here, so they cannot pollute the
      // stack.
      const inForeign = foreignStack.length > 0;
      if (FOREIGN_ROOTS.has(tag.name)) {
        if (tag.closing) {
          const at = foreignStack.lastIndexOf(tag.name);
          if (at !== -1) foreignStack.length = at;
        } else if (!tag.selfClosing) {
          foreignStack.push(tag.name);
        }
      }
      if (!tag.closing && !inForeign &&
          tag.name === 'plaintext') {
        // Everything after <plaintext> is text. Inside
        // foreign content plaintext is an ordinary
        // element whose children are markup.
        out += html.slice(i).replace(/[^\n]/g, ' ');
        i = html.length;
      } else if (!tag.closing &&
          (RAWTEXT_KEEP.has(tag.name) ||
           (!inForeign && RCDATA_BLANK.has(tag.name)))) {
        // RCDATA blanking is HTML-namespace behaviour:
        // inside <svg>/<math> a title/textarea/... is
        // an element whose children are parsed, so its
        // content stays visible to the scan (a script
        // there is then read or rejected like any
        // other). RAWTEXT script/style content is kept
        // verbatim either way.
        // RAWTEXT/RCDATA: only the matching end tag is
        // markup; <!-- and other tags inside are content.
        const needle = '</' + tag.name;
        let contentEnd = -1;
        for (let at = lower.indexOf(needle, i); at !== -1;
             at = lower.indexOf(needle, at + 1)) {
          const boundary = html[at + needle.length] || '';
          if (boundary === '' || /[\s/>]/.test(boundary)) {
            contentEnd = at;
            break;
          }
        }
        if (contentEnd === -1) {
          problems.push('unterminated <' + tag.name +
            '> element — its content runs to EOF');
          contentEnd = html.length;
        }
        const content = html.slice(i, contentEnd);
        out += RAWTEXT_KEEP.has(tag.name)
          ? content
          : content.replace(/[^\n]/g, ' ');
        i = contentEnd;
      }
      continue;
    }
    if (html[i] === '<' &&
        (next === '!' || next === '?' || next === '/')) {
      // Doctype or bogus comment: consume to '>' quote-aware
      // and copy verbatim (fail closed).
      let j = i + 2;
      while (j < html.length && html[j] !== '>') {
        if (html[j] === '"' || html[j] === "'") {
          const close = html.indexOf(html[j], j + 1);
          j = close === -1 ? html.length : close + 1;
        } else {
          j++;
        }
      }
      const end = j < html.length ? j + 1 : j;
      out += html.slice(i, end);
      i = end;
      continue;
    }
    out += html[i];
    i++;
  }
  return { text: out, problems };
}
function scriptNames(html) {
  // Round 17: a script tag is read with any extra
  // attributes in any position (<script src="x" defer>,
  // <script defer src='x' async>, unquoted/uppercase
  // forms the browser also loads), and any script tag
  // that cannot be read exactly -- inline code, no src,
  // duplicate src, unterminated tag -- is rejected
  // instead of silently skipped. Tags inside HTML
  // comments are not loaded and do not count; comments
  // are stripped with the browser-aware
  // stripHtmlComments above (round 18: abrupt closings
  // <!--> / <!--->, --!> and <!-- inside an attribute
  // value no longer hide a live script; round 19: an
  // RCDATA element inside <svg>/<math> no longer
  // blanks the script it contains), and a malformed
  // comment/tag (problems) fails closed instead of
  // being read past.
  // Round 20 بسيط 1: an SVG <script> loads from href /
  // xlink:href, not src, so <svg><title><script
  // src="app.js" href="settings-app.js"> returned only
  // ['app.js'] and passed the widget gate while the
  // Settings code loaded in the widget window. Any
  // href/xlink:href attribute on a <script> (quoted,
  // unquoted, valueless, any case, with or without a
  // legitimate src, in foreign content or not) is
  // rejected outright -- the shipped pages carry href
  // only on <link>, never on <script>, so the explicit
  // rejection breaks nothing legitimate. href on other
  // elements and data-href/title values stay green.
  const stripped = stripHtmlComments(html);
  if (stripped.problems.length > 0) {
    throw new Error('unparsed HTML: ' +
      stripped.problems.join('; '));
  }
  const withoutComments = stripped.text;
  const names = [];
  const tagRe = /<script(?=[\s/>])/gi;
  let m;
  while ((m = tagRe.exec(withoutComments)) !== null) {
    let j = m.index + '<script'.length;
    let quote = null;
    while (j < withoutComments.length) {
      const c = withoutComments[j];
      if (quote) { if (c === quote) quote = null; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
      j++;
    }
    if (j >= withoutComments.length) {
      throw new Error('unparsed <script> tag: no closing >');
    }
    const inner = withoutComments.slice(
      m.index + '<script'.length, j);
    if (inner.includes('<')) {
      throw new Error('unparsed <script> tag: ' + inner.trim());
    }
    const srcs = [];
    const hrefs = [];
    const attrRe =
      /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>=`]+)))?/g;
    let a;
    while ((a = attrRe.exec(inner)) !== null) {
      const attrName = a[1].toLowerCase();
      if (attrName === 'src') {
        srcs.push(a[2] !== undefined ? a[2]
          : a[3] !== undefined ? a[3] : a[4]);
      } else if (attrName === 'href' ||
          attrName === 'xlink:href') {
        hrefs.push(attrName);
      }
    }
    if (hrefs.length) {
      throw new Error('unparsed <script> tag (' +
        hrefs.join('/') +
        ' is not a reviewed script load): <script' +
        inner + '>');
    }
    if (srcs.length !== 1 || !srcs[0]) {
      throw new Error('unparsed <script> tag (exactly one ' +
        'non-empty src required): <script' + inner + '>');
    }
    names.push(srcs[0]);
    tagRe.lastIndex = j + 1;
  }
  return names;
}
function loadedFiles(htmlFile, htmlText) {
  const html = htmlText === undefined ? src(htmlFile) : htmlText;
  const names = scriptNames(html);
  return names.map((name) => {
    if (!/^[A-Za-z0-9._-]+$/.test(name)) {
      throw new Error('unparsed script src: ' + name);
    }
    return { name, text: src(name) };
  });
}
function capabilityCommands(file) {
  const cap = JSON.parse(fs.readFileSync(
    path.join(__dirname, '..', 'src-tauri', 'capabilities', file), 'utf8'));
  return new Set(cap.permissions
    .filter((p) => p.startsWith('allow-'))
    .map((p) => p.slice('allow-'.length).replace(/-/g, '_')));
}
test('round16 contract) every loaded file pinned: widget 16 / settings 23 = capabilities, union = handler', () => {
  const widgetFiles = loadedFiles('index.html');
  const settingsFiles = loadedFiles('settings.html');
  assert.deepEqual(widgetFiles.map((f) => f.name),
    ['settings-error.js', 'logic.js', 'calc.js', 'i18n.js',
      'settings.js', 'app.js'],
    'widget loaded scripts (shared files included)');
  assert.deepEqual(settingsFiles.map((f) => f.name),
    ['settings-error.js', 'logic.js', 'i18n.js', 'settings.js',
      'settings-app.js'],
    'settings loaded scripts (shared files included)');
  const widget = analyzeWindow('widget', widgetFiles, WIDGET_EXPECTED);
  assert.deepEqual(widget.problems, [], 'widget contract');
  assert.equal(widget.commands.size, 16);
  const settings = analyzeWindow('settings', settingsFiles,
    SETTINGS_EXPECTED);
  assert.deepEqual(settings.problems, [], 'settings contract');
  assert.equal(settings.commands.size, 23);
  assert.deepEqual(widget.commands, capabilityCommands('widget.json'),
    'widget invokes = widget capability grants');
  assert.deepEqual(settings.commands,
    capabilityCommands('settings.json'),
    'settings invokes = settings capability grants');
  const rustText = fs.readFileSync(path.join(
    __dirname, '..', 'src-tauri', 'src', 'lib.rs'), 'utf8');
  const handler = rustHandlerCommands(rustText);
  assert.ok(handler, 'generate_handler found');
  assert.equal(handler.size, 32);
  assert.deepEqual(new Set([...widget.commands, ...settings.commands]),
    handler, 'union of window invokes = Rust handler');
  const rustFiles = rustSourceFiles();
  assert.deepEqual(rustFiles.map((f) => f.name),
    ['aladhan.rs', 'cache.rs', 'desktop.rs', 'lib.rs', 'main.rs', 'selftest.rs'],
    'every src-tauri/src/**/*.rs file is emit-scanned');
  const emit = analyzeRustEmit(rustFiles, EMIT_EXPECTED);
  assert.deepEqual(emit.problems, [], 'rust emit contract');
  assert.deepEqual(new Set(Object.keys(emit.counts)),
    new Set([...Object.keys(widget.listenCounts),
      ...Object.keys(settings.listenCounts)]),
    'rust emit set = JS listen set');
  assert.deepEqual(new Set(Object.keys(emit.counts)),
    new Set(['settings-changed', 'times-updated', 'stop-adhan']));
});
test('round16 contract) mutations are caught on simulated texts', () => {
  const widgetFiles = loadedFiles('index.html');
  const settingsFiles = loadedFiles('settings.html');
  const mutate = (files, name, fn) => files.map((f) =>
    f.name === name ? { name, text: fn(f.text) } : f);
  const cases = [
    ['invoke added in a shared file', 'widget',
      mutate(widgetFiles, 'logic.js',
        (t) => t + "\ninvoke('import_settings');\n")],
    ['invoke alias created in a shared file', 'settings',
      mutate(settingsFiles, 'i18n.js',
        (t) => t + '\nvar inv = invoke;\n')],
    ['listen added in a shared file', 'widget',
      mutate(widgetFiles, 'settings.js',
        (t) => t + "\ntauri.event.listen('x-event', function () {});\n")],
    ['single literal invoke renamed', 'widget',
      mutate(widgetFiles, 'app.js',
        (t) => t.replace("invoke('save_settings'",
          "invoke('save_setting'"))],
    ['invoke alias in the main file', 'widget',
      mutate(widgetFiles, 'app.js',
        (t) => t + "\nvar inv = invoke; inv('import_settings');\n")],
    ['destructured invoke alias', 'settings',
      mutate(settingsFiles, 'settings-app.js',
        (t) => t + '\nvar inv2 = tauri.core.invoke;\n')],
    ['invoke(command2) unreviewed variable', 'widget',
      mutate(widgetFiles, 'app.js',
        (t) => t.replace("invoke('load_state'", 'invoke(command2'))],
    ['invoke.call alias form', 'settings',
      mutate(settingsFiles, 'settings-app.js',
        (t) => t + "\ninvoke.call(null, 'import_settings');\n")],
    ['autostart/tray ternary renamed', 'widget',
      mutate(widgetFiles, 'app.js',
        (t) => t.replace("'set_tray_visible'", "'set_tray_visiblex'"))],
    ['tracking ternary renamed', 'settings',
      mutate(settingsFiles, 'settings-app.js',
        (t) => t.replace("'reset_tracking'", "'reset_trackingx'"))],
    ['saveShellToggle caller renamed', 'settings',
      mutate(settingsFiles, 'settings-app.js',
        (t) => t.replace("saveShellToggle('autostart', 'set_autostart'",
          "saveShellToggle('autostart', 'set_autostartx'"))],
    ['listen renamed', 'widget',
      mutate(widgetFiles, 'app.js',
        (t) => t.replace("listen('times-updated'",
          "listen('times-updatedx'"))],
    ['template-literal command', 'widget',
      mutate(widgetFiles, 'app.js',
        (t) => t.replace("invoke('load_state'", 'invoke(`load_state`'))],
    ['concatenated command', 'settings',
      mutate(settingsFiles, 'settings-app.js',
        (t) => t.replace("invoke('load_state'",
          "invoke('load_' + 'state'"))],
    ['invoke passed through as a value', 'widget',
      mutate(widgetFiles, 'app.js',
        (t) => t + '\nfoo(invoke);\n')],
    ['listen alias', 'settings',
      mutate(settingsFiles, 'settings-app.js',
        (t) => t + "\nvar l = tauri.event.listen; l('x-event', f);\n")]
  ];
  for (const [name, windowName, files] of cases) {
    const expected = windowName === 'widget'
      ? WIDGET_EXPECTED : SETTINGS_EXPECTED;
    const original = windowName === 'widget'
      ? widgetFiles : settingsFiles;
    assert.notDeepEqual(files.map((f) => f.text),
      original.map((f) => f.text), name + ': mutation applied');
    const result = analyzeWindow(windowName, files, expected);
    assert.ok(result.problems.length > 0,
      name + ' caught: ' + result.problems.join(' | '));
  }
  // Rust emit mutations, simulated text only.
  const rustText = fs.readFileSync(path.join(
    __dirname, '..', 'src-tauri', 'src', 'lib.rs'), 'utf8');
  const renamed = rustText.replace('.emit("times-updated"',
    '.emit("times-updatedx"');
  assert.notEqual(renamed, rustText, 'emit mutation applied');
  assert.ok(analyzeRustEmit(renamed, EMIT_EXPECTED).problems.length > 0,
    'single emit rename caught');
  assert.ok(analyzeRustEmit(
    'fn f(app: &App) { let _ = app.emit(event_name, ()); }',
    EMIT_EXPECTED).problems.length > 0,
    'non-literal emit caught');
  assert.ok(analyzeRustEmit(
    'fn f(app: &App) { emit("settings-changed", ()); }',
    EMIT_EXPECTED).problems.length > 0,
    'bare emit helper caught');
});

// ---------- round 17: contract gate adjacent forms ----------
// Mutations on simulated texts only, each named round-17
// form plus a legitimate control that must stay green.
test('round17 contract) template interpolation, escaped identifiers, compound bracket access, script tags', () => {
  const widgetFiles = loadedFiles('index.html');
  const settingsFiles = loadedFiles('settings.html');
  const mutate = (files, name, fn) => files.map((f) =>
    f.name === name ? { name, text: fn(f.text) } : f);
  const analyze = (windowName, files) => analyzeWindow(windowName,
    files, windowName === 'widget'
      ? WIDGET_EXPECTED : SETTINGS_EXPECTED);
  const caught = (label, windowName, files) => {
    const result = analyze(windowName, files);
    assert.ok(result.problems.length > 0,
      label + ' caught: ' + result.problems.join(' | '));
  };
  const clean = (label, windowName, files) => {
    assert.deepEqual(analyze(windowName, files).problems, [], label);
  };
  // (a) Code inside ${...} is scanned as code.
  caught('invoke inside template interpolation', 'widget',
    mutate(widgetFiles, 'app.js',
      (t) => t + "\nvar s17 = `${invoke('import_settings')}`;\n"));
  caught('listen inside template interpolation', 'settings',
    mutate(settingsFiles, 'settings-app.js',
      (t) => t + "\nvar s17 = `${tauri.event.listen('x-event', function () {})}`;\n"));
  caught('listen inside template interpolation in a shared file',
    'widget',
    mutate(widgetFiles, 'logic.js',
      (t) => t + "\nvar s17 = `${tauri.event.listen('x-event', f)}`;\n"));
  caught('invoke inside nested template interpolation', 'widget',
    mutate(widgetFiles, 'app.js',
      (t) => t + "\nvar s17 = `a ${`b ${invoke('import_settings')}`}`;\n"));
  caught('bare invoke inside template interpolation', 'widget',
    mutate(widgetFiles, 'app.js',
      (t) => t + '\nvar s17 = `${invoke}`;\n'));
  clean('template prose and legitimate interpolation stay green',
    'widget',
    mutate(widgetFiles, 'logic.js', (t) => t +
      "\nvar s17 = `invoke('import_settings') and " +
      "tauri.event.listen('x-event') are prose`;\n" +
      "var t17 = `${1 + 2} items ${ { a: '}' }.a }`;\n" +
      'var n17 = `a ${`b ${\'x\'}`} c`;\n' +
      "\nvar u17 = `\\${invoke('import_settings')}`;\n"));
  // (b) Unicode-escaped identifiers are banned in code.
  caught('inv\\u006fke escaped identifier', 'widget',
    mutate(widgetFiles, 'app.js',
      (t) => t + "\ninv\\u006fke('import_settings');\n"));
  caught('\\u{69}nvoke escaped identifier', 'settings',
    mutate(settingsFiles, 'settings-app.js',
      (t) => t + "\n\\u{69}nvoke('import_settings');\n"));
  caught('lis\\u0074en escaped identifier', 'settings',
    mutate(settingsFiles, 'settings-app.js',
      (t) => t + "\ntauri.event.lis\\u0074en('x-event', f);\n"));
  caught('escaped identifier in a shared file', 'widget',
    mutate(widgetFiles, 'logic.js',
      (t) => t + "\ninv\\u{6f}ke('import_settings');\n"));
  clean('unicode escapes in strings and regexes stay green',
    'widget',
    mutate(widgetFiles, 'logic.js',
      (t) => t + "\nvar v17 = 'inv\\u006fke is prose';\n" +
        'var re17 = /\\u006f/;\n'));
  // (c) Compound bracket access spelling bridge names.
  caught("tauri.event['lis' + 'ten']", 'settings',
    mutate(settingsFiles, 'settings-app.js',
      (t) => t + "\ntauri.event['lis' + 'ten']('x-event', f);\n"));
  caught("tauri.event['em' + 'it']", 'settings',
    mutate(settingsFiles, 'settings-app.js',
      (t) => t + "\ntauri.event['em' + 'it']('x-event', null);\n"));
  caught("window['__TA' + 'URI__']['co' + 're']['inv' + 'oke'] " +
    'in a shared file', 'widget',
    mutate(widgetFiles, 'logic.js',
      (t) => t + "\nwindow['__TA' + 'URI__']['co' + 're']" +
        "['inv' + 'oke']('import_settings');\n"));
  caught("tauri.core['inv' + 'oke']", 'widget',
    mutate(widgetFiles, 'app.js',
      (t) => t + "\ntauri.core['inv' + 'oke']('import_settings');\n"));
  caught('template-literal bracket key', 'settings',
    mutate(settingsFiles, 'settings-app.js',
      (t) => t + "\ntauri.event[`lis${'ten'}`]('x-event', f);\n"));
  caught('identity-escape bracket key on a generic receiver',
    'widget',
    mutate(widgetFiles, 'app.js',
      (t) => t + "\nfoo['inv\\oke']('import_settings');\n"));
  caught('computed access on tauri.event with a variable key',
    'settings',
    mutate(settingsFiles, 'settings-app.js',
      (t) => t + '\ntauri.event[key17]("x-event", f);\n'));
  clean('legitimate bracket access stays green', 'widget',
    mutate(widgetFiles, 'logic.js', (t) => t +
      "\nvar o17 = { name: 1 };\n" +
      "var w17 = o17['na' + 'me'] + o17.name;\n" +
      'var a17 = [1, 2];\nvar z17 = a17[0];\n'));
  // (d) Script tags: any attributes read, unread rejected.
  assert.deepEqual(
    scriptNames('<script src="evil.js" defer></script>'),
    ['evil.js'], 'defer after src is read');
  assert.deepEqual(
    scriptNames("<script defer src='evil.js' async></script>"),
    ['evil.js'], 'attributes before/after, single quotes');
  assert.deepEqual(
    scriptNames('<SCRIPT SRC=evil.js DEFER></SCRIPT>'),
    ['evil.js'], 'uppercase tag, unquoted src');
  assert.deepEqual(
    scriptNames('<!-- <script src="evil.js"></script> -->' +
      '<script src="app.js"></script>'),
    ['app.js'], 'commented-out script tag is not loaded');
  assert.throws(() => scriptNames('<script>invoke("x")</script>'),
    /unparsed <script>/, 'inline script rejected');
  assert.throws(() => scriptNames('<script defer></script>'),
    /unparsed <script>/, 'script without src rejected');
  assert.throws(
    () => scriptNames('<script src="a.js" src="b.js"></script>'),
    /unparsed <script>/, 'duplicate src rejected');
  assert.throws(() => scriptNames('<script src="a.js"'),
    /unparsed HTML: unterminated <script> tag/,
    'unterminated script tag rejected');
  assert.throws(() => scriptNames('<script src=""></script>'),
    /unparsed <script>/, 'empty src rejected');
  const deferHtml = src('index.html')
    .replace('<script src="logic.js"></script>',
      "<script src='logic.js' defer></script>")
    .replace('<script src="app.js"></script>',
      '<script defer data-x="1" src="app.js" async></script>');
  assert.notEqual(deferHtml, src('index.html'),
    'defer mutation applied');
  const deferFiles = loadedFiles('index.html', deferHtml);
  assert.deepEqual(deferFiles.map((f) => f.name),
    widgetFiles.map((f) => f.name),
    'defer/extra attributes still load every file');
  clean('widget contract with defer script tags', 'widget',
    deferFiles);
});
test('round17 contract) rust emit spaced dot, emit_filter/emit_to event argument, every .rs file', () => {
  const rustFiles = rustSourceFiles();
  const libText = rustFiles.find((f) => f.name === 'lib.rs').text;
  const caught = (label, texts) => {
    const result = analyzeRustEmit(texts, EMIT_EXPECTED);
    assert.ok(result.problems.length > 0,
      label + ' caught: ' + result.problems.join(' | '));
  };
  // Legitimate forms, counted by the event argument:
  // emit_to by its second argument (first is the label,
  // literal or variable), emit_filter by its first,
  // spaced/newline/commented dots, raw-string event name.
  const synthetic = [
    'fn f17(app: &App, target: &str) {',
    '  let _ = app.emit_to("main", "settings-changed", ());',
    '  let _ = app.emit_filter("times-updated", (), |_| true);',
    '  let _ = app . emit("times-updated", ());',
    '  let _ = app.',
    '    emit("times-updated", ());',
    '  let _ = app.emit_to(target, "stop-adhan", ());',
    '  let _ = app /* c */ . /* c */ emit_filter("stop-adhan", (), |_| true);',
    '  let _ = app.emit(r#"stop-adhan"#, ());',
    '  let _ = app . emit_to ( "main" , "stop-adhan" , () );',
    '}'
  ].join('\n');
  assert.deepEqual(analyzeRustEmit(synthetic, EMIT_EXPECTED).problems,
    [], 'legitimate emit/emit_to/emit_filter forms stay green');
  assert.deepEqual(analyzeRustEmit([
    { name: 'lib.rs', text: libText },
    { name: 'desktop.rs',
      text: '// app.emit("x-event", ())\n' +
        'const S17: &str = "app.emit(\\"y-event\\", ())";\n' }
  ], EMIT_EXPECTED).problems, [],
  'emit prose in another .rs file stays green');
  const toForm = libText.replace('app.emit("settings-changed"',
    'app.emit_to("main", "settings-changed"');
  assert.notEqual(toForm, libText, 'emit_to mutation applied');
  assert.deepEqual(analyzeRustEmit(toForm, EMIT_EXPECTED).problems,
    [], 'emit_to counted by its second argument');
  const filterForm = libText.replace(
    'app.emit("times-updated", value)',
    'app.emit_filter("times-updated", value, |_| true)');
  assert.notEqual(filterForm, libText, 'emit_filter mutation applied');
  assert.deepEqual(
    analyzeRustEmit(filterForm, EMIT_EXPECTED).problems, [],
    'emit_filter counted by its first argument');
  const spacedForm = libText.replace('app.emit("settings-changed"',
    'app . emit("settings-changed"');
  assert.notEqual(spacedForm, libText, 'spaced-dot mutation applied');
  assert.deepEqual(
    analyzeRustEmit(spacedForm, EMIT_EXPECTED).problems, [],
    'spaced dot counted, not skipped');
  // (e) Spaced dot with a new event.
  for (const form of ['app . emit("x-event", ())',
    'app. emit("x-event", ())', 'app .emit("x-event", ())']) {
    caught(form, libText +
      '\nfn f17(app: &App) { let _ = ' + form + '; }\n');
  }
  // (f) emit_filter / emit_to with a new or non-literal
  // event, and bare emit_filter/emit_to words.
  caught('emit_filter new event', libText +
    '\nfn f17(app: &App) { let _ = ' +
    'app.emit_filter("x-event", (), |_| true); }\n');
  caught('emit_to new event', libText +
    '\nfn f17(app: &App) { let _ = ' +
    'app.emit_to("main", "x-event", ()); }\n');
  caught('emit_to label is not the event', libText.replace(
    'app.emit("settings-changed", ())',
    'app.emit_to("settings-changed", "x-event", ())'));
  caught('emit_filter non-literal event', libText +
    '\nfn f17(app: &App, event_name: &str) { let _ = ' +
    'app.emit_filter(event_name, (), |_| true); }\n');
  caught('emit_to non-literal event', libText +
    '\nfn f17(app: &App, event_name: &str) { let _ = ' +
    'app.emit_to("main", event_name, ()); }\n');
  caught('bare emit_filter word', libText +
    '\nfn emit_filter() {}\n');
  caught('bare emit_to word', libText +
    '\nfn f17() { let _ = emit_to; }\n');
  caught('emit method reference', libText +
    '\nfn f17(app: &App) { let _f = app.emit; }\n');
  caught('emit_filter method reference', libText +
    '\nfn f17(app: &App) { let _f = app.emit_filter; }\n');
  // (g) An emit in any other src-tauri/src/*.rs file.
  for (const name of ['desktop.rs', 'cache.rs', 'aladhan.rs',
    'main.rs']) {
    caught('emit in ' + name, rustFiles.map((f) =>
      f.name === name
        ? { name, text: f.text +
            '\nfn f17(app: &App) { let _ = ' +
            'app.emit("x-event", ()); }\n' }
        : f));
  }
});
test('round18 contract) scriptNames sees live script after abrupt comment closings and comment opener in attribute', () => {
  // Round 18 بسيط 1: each of these returned [] under
  // the naive comment regex while the browser loads
  // evil.js; the live script must be seen (and then
  // judged by the contract like any loaded file).
  for (const html of [
    '<!--> <script src="evil.js"></script>',
    '<!---> <script src="evil.js"></script>',
    '<!-- --!> <script src="evil.js"></script>',
    '<p title="<!--">x</p>' +
      '<script src="evil.js"></script><!-- -->'
  ]) {
    assert.deepEqual(scriptNames(html), ['evil.js'],
      'live script seen: ' + html);
  }
  // Controls: a properly commented-out script is still
  // not loaded, and an unterminated comment fails
  // closed (problems) instead of being read past.
  assert.deepEqual(
    scriptNames('<!-- <script src="evil.js"></script> -->' +
      '<script src="app.js"></script>'),
    ['app.js'], 'commented-out script tag is not loaded');
  assert.throws(
    () => scriptNames('<!-- <script src="evil.js"></script>'),
    /unparsed HTML: unterminated HTML comment/,
    'unterminated comment rejected, not read past');
});
test('round19 contract) scriptNames sees script inside RCDATA element in foreign content (svg/math)', () => {
  // Round 19 بسيط 1: RCDATA blanking applied wherever
  // title/textarea/... appeared, but inside SVG/MathML
  // their children are parsed as elements and an SVG
  // <script href> is a load. Each of these returned
  // only the legitimate script before; the foreign
  // script must now be seen -- rejected when it has
  // no src to read (href form), read like any loaded
  // file when it has one (src form, which the pinned
  // contract then mismatches). The same RCDATA
  // element outside foreign content stays blanked.
  for (const name of ['title', 'textarea', 'xmp', 'iframe',
    'noembed', 'noframes']) {
    assert.throws(() => scriptNames(
      '<script src="app.js"></script><svg><' + name +
      '><script href="evil.js"></script></' + name +
      '></svg>'),
    /unparsed <script>/,
    'svg>' + name + '>script href seen, not blanked');
    assert.deepEqual(scriptNames(
      '<script src="app.js"></script><math><' + name +
      '><script src="evil.js"></script></' + name +
      '></math>'),
    ['app.js', 'evil.js'],
    'math>' + name + '>script src seen, not blanked');
    assert.deepEqual(scriptNames(
      '<' + name + '><script src="evil.js"></script></' +
      name + '><script src="app.js"></script>'),
    ['app.js'],
    name + ' outside foreign content still blanked');
  }
  // The audit's exact forms, the desc control they
  // were compared against, uppercase, and plaintext
  // (same blanking class) inside foreign content.
  assert.throws(() => scriptNames(
    '<svg><title><script href="evil.js"></script>' +
    '</title></svg>'),
  /unparsed <script>/, 'svg>title>script href rejected');
  assert.deepEqual(scriptNames(
    '<math><title><script src="evil.js"></script>' +
    '</title></math>'),
  ['evil.js'], 'math>title>script src read');
  assert.throws(() => scriptNames(
    '<svg><desc><script href="evil.js"></script>' +
    '</desc></svg>'),
  /unparsed <script>/, 'svg>desc>script href rejected');
  assert.throws(() => scriptNames(
    '<SVG><TITLE><SCRIPT HREF="evil.js"></SCRIPT>' +
    '</TITLE></SVG>'),
  /unparsed <script>/, 'uppercase foreign RCDATA seen');
  assert.throws(() => scriptNames(
    '<svg><plaintext><script href="evil.js"></script>' +
    '</svg>'),
  /unparsed <script>/, 'svg>plaintext>script href seen');
  assert.deepEqual(scriptNames(
    '<plaintext><script src="evil.js"></script>'),
  [], 'plaintext outside foreign content still text');
  // A mismatched or inner closing root must not end
  // foreign content early, and an abrupt comment
  // closing (round 18) before it changes nothing.
  for (const html of [
    '<svg></math><title><script href="evil.js">' +
      '</script></title></svg>',
    '<math></svg><title><script href="evil.js">' +
      '</script></title></math>',
    '<svg><svg></svg><title><script href="evil.js">' +
      '</script></title></svg>',
    '<svg><math></math><title><script href="evil.js">' +
      '</script></title></svg>',
    '<!--> <svg><title><script href="evil.js">' +
      '</script></title></svg>',
    // A '/' inside an unquoted attribute value, and a
    // stray solidus, are not the self-closing flag:
    // the root still opens foreign content.
    '<svg data-x=foo/><title><script href="evil.js">' +
      '</script></title></svg>',
    '<svg / ><title><script href="evil.js"></script>' +
      '</title></svg>'
  ]) {
    assert.throws(() => scriptNames(html),
      /unparsed <script>/,
      'foreign script seen: ' + html);
  }
  // Controls: once foreign content really ends (or
  // never opened), an ordinary title blanks again --
  // legitimate icons are not banned, a self-closing
  // root is empty, and a root named only inside
  // RCDATA/RAWTEXT text, an attribute value or a
  // comment opens nothing.
  for (const html of [
    '<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>',
    '<math><mi>x</mi></math>',
    '<svg/>',
    '<math/>',
    '<svg></svg foo="bar">',
    '<svg></svg/>',
    '<title><svg></title>',
    '<style><svg></style>',
    '<p title="<svg>">x</p>',
    '<!-- <svg> -->'
  ]) {
    assert.deepEqual(scriptNames(html +
      '<title><script src="evil.js"></script></title>' +
      '<script src="app.js"></script>'),
    ['app.js'],
    'ordinary title blanked after: ' + html);
  }
  // The legitimate scripts and inline SVG icons in
  // the shipped pages stay accepted, exactly as
  // pinned by the round-16 contract above.
  assert.deepEqual(scriptNames(src('index.html')),
    ['settings-error.js', 'logic.js', 'calc.js', 'i18n.js',
      'settings.js', 'app.js'],
    'widget page scripts (SVG icon included) accepted');
  assert.deepEqual(scriptNames(src('settings.html')),
    ['settings-error.js', 'logic.js', 'i18n.js',
      'settings.js', 'settings-app.js'],
    'settings page scripts (SVG icons included) accepted');
});
test('round18 contract) rust emit scan recurses into subdirectories under src-tauri/src', () => {
  // Round 18 بسيط 4: a module in a subdirectory
  // (src-tauri/src/sub/mod.rs) emitting an unheard
  // event passed green when only the top level was
  // read. Simulated tree: the recursive scan must
  // find sub/mod.rs (and deeper), ignore non-.rs
  // files, and the emit gate must catch its event.
  const tmp = fs.mkdtempSync(
    path.join(os.tmpdir(), 'meeqat-emit-'));
  try {
    fs.mkdirSync(path.join(tmp, 'sub', 'deep'),
      { recursive: true });
    fs.writeFileSync(path.join(tmp, 'lib.rs'),
      'fn f18() {}\n');
    fs.writeFileSync(path.join(tmp, 'sub', 'mod.rs'),
      'fn f18(app: &App) { let _ = ' +
      'app.emit("x-event", ()); }\n');
    fs.writeFileSync(path.join(tmp, 'sub', 'deep', 'more.rs'),
      'fn g18() {}\n');
    fs.writeFileSync(path.join(tmp, 'sub', 'notes.txt'),
      'app.emit("y-event", ())\n');
    const found = rustSourceFiles(tmp);
    assert.deepEqual(found.map((f) => f.name),
      ['lib.rs', 'sub/deep/more.rs', 'sub/mod.rs'],
      'every *.rs under the root, subdirectories included');
    const sub = found.find((f) => f.name === 'sub/mod.rs');
    const result = analyzeRustEmit(
      rustSourceFiles().concat([sub]), EMIT_EXPECTED);
    assert.ok(result.problems.some(
      (p) => p.includes('x-event')),
      'unheard emit in subdirectory module caught: ' +
      result.problems.join(' | '));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('round20 contract) script href rejected, Reflect key-methods judged, command reassignment pinned', () => {
  const widgetFiles = loadedFiles('index.html');
  const settingsFiles = loadedFiles('settings.html');
  const mutate = (files, name, fn) => files.map((f) =>
    f.name === name ? { name, text: fn(f.text) } : f);
  const analyze = (windowName, files) => analyzeWindow(windowName,
    files, windowName === 'widget'
      ? WIDGET_EXPECTED : SETTINGS_EXPECTED);
  const caught = (label, windowName, files) => {
    const result = analyze(windowName, files);
    assert.ok(result.problems.length > 0,
      label + ' caught: ' + result.problems.join(' | '));
  };
  const clean = (label, windowName, files) => {
    assert.deepEqual(analyze(windowName, files).problems, [], label);
  };
  // (1) href/xlink:href on <script> is rejected outright,
  // with or without a legitimate src, quoted or not,
  // inside svg/title foreign content or plain markup.
  for (const html of [
    '<svg><title><script src="app.js" ' +
      'href="settings-app.js"></script></title></svg>',
    '<svg><title><script src="app.js" ' +
      'xlink:href="settings-app.js"></script></title></svg>',
    '<svg><title><script src="app.js" ' +
      'href=settings-app.js></script></title></svg>',
    '<script href="settings-app.js" src="app.js"></script>',
    '<SCRIPT SRC="app.js" HREF="settings-app.js"></SCRIPT>',
    '<script src="app.js" Xlink:Href="settings-app.js">' +
      '</script>',
    '<script src="app.js" href></script>',
    '<script src="app.js" href=""></script>',
    "<script src='app.js' href = 'settings-app.js'></script>",
    '<math><title><script src="settings-app.js" ' +
      'href="app.js"></script></title></math>',
    '<script href="evil.js"></script>'
  ]) {
    assert.throws(() => scriptNames(html),
      /unparsed <script>/, 'script href rejected: ' + html);
  }
  // The same mutation on the real pages fails the load.
  const widgetHrefHtml = src('index.html').replace(
    '<script src="app.js"></script>',
    '<svg><title><script src="app.js" ' +
    'href="settings-app.js"></script></title></svg>');
  assert.notEqual(widgetHrefHtml, src('index.html'),
    'widget href mutation applied');
  assert.throws(() => loadedFiles('index.html', widgetHrefHtml),
    /href is not a reviewed script load/,
    'widget page src+href rejected at load');
  const settingsHrefHtml = src('settings.html').replace(
    '<script src="settings-app.js"></script>',
    '<script src="settings-app.js" xlink:href=app.js>' +
    '</script>');
  assert.notEqual(settingsHrefHtml, src('settings.html'),
    'settings xlink:href mutation applied');
  assert.throws(
    () => loadedFiles('settings.html', settingsHrefHtml),
    /xlink:href is not a reviewed script load/,
    'settings page src+unquoted xlink:href rejected at load');
  // Controls: src-only scripts, an SVG icon with a text
  // title, href on other elements, and href spelled
  // inside an attribute value or a data- attribute.
  assert.deepEqual(scriptNames('<script src="app.js"></script>'),
    ['app.js'], 'src-only script passes');
  assert.deepEqual(scriptNames(
    '<svg viewBox="0 0 24 24"><title>icon</title>' +
    '<path d="M0 0"/></svg><script src="app.js"></script>'),
  ['app.js'], 'svg icon with text title passes');
  assert.deepEqual(scriptNames(
    '<link rel="stylesheet" href="styles.css">' +
    '<a href="settings-app.js">x</a>' +
    '<script src="app.js" data-href="settings-app.js" ' +
    'title="href=evil.js"></script>'),
  ['app.js'], 'href off <script> and in values passes');
  assert.deepEqual(scriptNames(src('index.html')),
    widgetFiles.map((f) => f.name),
    'shipped widget page still accepted');
  assert.deepEqual(scriptNames(src('settings.html')),
    settingsFiles.map((f) => f.name),
    'shipped settings page still accepted');
  // (2) Reflect key-methods: compound/direct bridge keys,
  // bracket/compound method spelling, every key-method,
  // bridge receivers with any key, call/bind/apply
  // chains and the computed ['Reflect'] spelling.
  const reflectCases = [
    ["Reflect.get(tauri.event, 'lis' + 'ten')", 'settings',
      'settings-app.js',
      "\nReflect.get(tauri.event, 'lis' + 'ten')" +
      "('x-event', function () {});\n"],
    ["Reflect.get(tauri.event, 'em' + 'it')", 'settings',
      'settings-app.js',
      "\nReflect.get(tauri.event, 'em' + 'it')" +
      "('x-event', null);\n"],
    ["Reflect.get(tauri.event, 'listen') direct", 'settings',
      'settings-app.js',
      "\nReflect.get(tauri.event, 'listen')" +
      "('x-event', function () {});\n"],
    ["Reflect['get'](tauri.event, 'lis' + 'ten')",
      'settings', 'settings-app.js',
      "\nReflect['get'](tauri.event, 'lis' + 'ten')" +
      "('x-event', function () {});\n"],
    ["Reflect['ge' + 't'](tauri.event, 'em' + 'it')",
      'settings', 'settings-app.js',
      "\nReflect['ge' + 't'](tauri.event, 'em' + 'it')" +
      "('x-event', null);\n"],
    ['Reflect?.get?.(tauri.event, template key)', 'settings',
      'settings-app.js',
      "\nReflect?.get?.(tauri.event, `lis${'ten'}`)" +
      "('x-event', function () {});\n"],
    ["Reflect.get(tauri.core, 'inv' + 'oke')", 'widget',
      'app.js',
      "\nReflect.get(tauri.core, 'inv' + 'oke')" +
      "('import_settings');\n"],
    ["Reflect.get(tauri, 'co' + 're')", 'widget', 'app.js',
      "\nReflect.get(tauri, 'co' + 're');\n"],
    ["Reflect.get(window, '__TA' + 'URI__') in a shared " +
      'file', 'widget', 'logic.js',
      "\nReflect.get(window, '__TA' + 'URI__');\n"],
    ["Reflect.get(globalThis, 'win' + 'dow')", 'widget',
      'logic.js',
      "\nReflect.get(globalThis, 'win' + 'dow');\n"],
    ["Reflect.get(event, 'lis' + 'ten') bare receiver",
      'settings', 'settings-app.js',
      "\nReflect.get(event, 'lis' + 'ten')" +
      "('x-event', function () {});\n"],
    ["Reflect.get(core, 'inv' + 'oke') bare receiver",
      'widget', 'app.js',
      "\nReflect.get(core, 'inv' + 'oke')" +
      "('import_settings');\n"],
    ["Reflect.set(tauri.event, 'lis' + 'ten', f)",
      'settings', 'settings-app.js',
      "\nReflect.set(tauri.event, 'lis' + 'ten', " +
      'function () {});\n'],
    ["Reflect.has(tauri.event, 'em' + 'it')", 'settings',
      'settings-app.js',
      "\nReflect.has(tauri.event, 'em' + 'it');\n"],
    ["Reflect.defineProperty(tauri.core, 'inv' + 'oke', {})",
      'widget', 'app.js',
      "\nReflect.defineProperty(tauri.core, " +
      "'inv' + 'oke', { value: function () {} });\n"],
    ["Reflect.deleteProperty(tauri.event, 'lis' + 'ten')",
      'settings', 'settings-app.js',
      "\nReflect.deleteProperty(tauri.event, " +
      "'lis' + 'ten');\n"],
    ['Reflect.getOwnPropertyDescriptor(tauri.event, ' +
      "compound key)", 'settings', 'settings-app.js',
      "\nReflect.getOwnPropertyDescriptor(tauri.event, " +
      "'lis' + 'ten').value('x-event', function () {});\n"],
    ['Object.getOwnPropertyDescriptor(tauri.event, ' +
      'compound key)', 'settings', 'settings-app.js',
      "\nObject.getOwnPropertyDescriptor(tauri.event, " +
      "'lis' + 'ten').value('x-event', function () {});\n"],
    ["Reflect.get(tauri.event, 'once') bridge receiver",
      'settings', 'settings-app.js',
      "\nReflect.get(tauri.event, 'once')" +
      "('x-event', function () {});\n"],
    ['Reflect.get(tauri.event, key20) non-literal key',
      'settings', 'settings-app.js',
      "\nReflect.get(tauri.event, key20)" +
      "('x-event', function () {});\n"],
    ["Reflect.get(foo20, 'lis' + 'ten') generic receiver",
      'widget', 'logic.js',
      "\nReflect.get(foo20, 'lis' + 'ten');\n"],
    ['Reflect.get.call(Reflect, tauri.event, compound key)',
      'settings', 'settings-app.js',
      "\nReflect.get.call(Reflect, tauri.event, " +
      "'lis' + 'ten')('x-event', function () {});\n"],
    ['Reflect.get.bind(Reflect, tauri.event, compound key)',
      'settings', 'settings-app.js',
      "\nReflect.get.bind(Reflect, tauri.event, " +
      "'em' + 'it')('x-event', null);\n"],
    ['Reflect.apply(Reflect.get, null, [tauri.event, ' +
      'compound key])', 'settings', 'settings-app.js',
      "\nReflect.apply(Reflect.get, null, [tauri.event, " +
      "'lis' + 'ten'])('x-event', function () {});\n"],
    ["window['Reflect'].get(tauri.event, compound key)",
      'settings', 'settings-app.js',
      "\nwindow['Reflect'].get(tauri.event, " +
      "'lis' + 'ten')('x-event', function () {});\n"],
    ["globalThis['Ref' + 'lect']['get'](tauri.event, " +
      'compound key)', 'settings', 'settings-app.js',
      "\nglobalThis['Ref' + 'lect']['get'](tauri.event, " +
      "'em' + 'it')('x-event', null);\n"],
    ['Reflect[method20](tauri.event, compound key)',
      'settings', 'settings-app.js',
      "\nReflect[method20](tauri.event, 'lis' + 'ten')" +
      "('x-event', function () {});\n"]
  ];
  for (const [label, windowName, fileName, addition] of
    reflectCases) {
    const files = windowName === 'widget'
      ? widgetFiles : settingsFiles;
    caught(label, windowName,
      mutate(files, fileName, (t) => t + addition));
  }
  // Controls: generic receivers with non-bridge keys,
  // and Reflect prose in a comment/string, stay green.
  clean('legitimate Reflect use stays green', 'widget',
    mutate(widgetFiles, 'logic.js', (t) => t +
      '\nvar obj20 = { name: 1 };\n' +
      "var name20 = Reflect.get(obj20, 'name');\n" +
      'var has20 = Reflect.has(obj20, key20);\n' +
      "Reflect.set(obj20, 'name', 2);\n" +
      'var desc20 = Object.getOwnPropertyDescriptor' +
      "(obj20, 'name');\n" +
      "var ua20 = Reflect.get(navigator, 'userAgent');\n" +
      "// Reflect.get(tauri.event, 'lis' + 'ten') is prose\n" +
      'var prose20 = "Reflect.get(tauri.event, ' +
      "'lis' + 'ten') is prose\";\n"));
  // (3) Reassigning command before a variable invoke
  // site, on the real texts, in both windows and at
  // both Settings sites, plus shadowing/destructuring.
  const widgetReassign = mutate(widgetFiles, 'app.js', (t) =>
    t.replace('return invoke(command, sendArgs)',
      "command = 'import_settings';\n" +
      '      return invoke(command, sendArgs)'));
  assert.notDeepEqual(widgetReassign.map((f) => f.text),
    widgetFiles.map((f) => f.text),
    'widget command reassignment mutation applied');
  caught("command = 'import_settings' before " +
    'invoke(command, sendArgs)', 'widget', widgetReassign);
  const settingsReassignTracking = mutate(settingsFiles,
    'settings-app.js', (t) => t.replace(
      'return invoke(command, args).then(function (shell) {',
      "command = 'import_settings';\n" +
      '      return invoke(command, args)' +
      '.then(function (shell) {'));
  assert.notDeepEqual(
    settingsReassignTracking.map((f) => f.text),
    settingsFiles.map((f) => f.text),
    'settings tracking reassignment mutation applied');
  caught("command = 'import_settings' before tracking " +
    'invoke(command, args)', 'settings',
    settingsReassignTracking);
  const settingsReassignToggle = mutate(settingsFiles,
    'settings-app.js', (t) => t.replace(
      'return invoke(command, args)\n        .then',
      "command = 'import_settings';\n" +
      '      return invoke(command, args)\n        .then'));
  assert.notDeepEqual(settingsReassignToggle.map((f) => f.text),
    settingsFiles.map((f) => f.text),
    'settings toggle reassignment mutation applied');
  caught("command = 'import_settings' before toggle " +
    'invoke(command, args)', 'settings',
    settingsReassignToggle);
  caught('var command shadowing before invoke(command, ' +
    'sendArgs)', 'widget',
    mutate(widgetFiles, 'app.js', (t) => t.replace(
      'return invoke(command, sendArgs)',
      "var command = 'import_settings';\n" +
      '      return invoke(command, sendArgs)')));
  caught('destructured command before invoke(command, ' +
    'args)', 'settings',
    mutate(settingsFiles, 'settings-app.js', (t) => t.replace(
      'return invoke(command, args).then(function (shell) {',
      'var { command } = ' +
      "{ command: 'import_settings' };\n" +
      '      return invoke(command, args)' +
      '.then(function (shell) {')));
  caught('command += before invoke(command, sendArgs)',
    'widget',
    mutate(widgetFiles, 'app.js', (t) => t.replace(
      'return invoke(command, sendArgs)',
      "command += '_settings';\n" +
      '      return invoke(command, sendArgs)')));
  // Controls: the shipped texts pass as pinned, and
  // command prose / a longer identifier stays green.
  clean('shipped widget text passes the command pin',
    'widget', widgetFiles);
  clean('shipped settings text passes the command pin',
    'settings', settingsFiles);
  clean('command prose and commandName stay green', 'widget',
    mutate(widgetFiles, 'app.js', (t) => t +
      "\n// command = 'import_settings' is prose\n" +
      'var prose20 = "command = x is prose";\n' +
      "var commandName20 = 'import_settings';\n"));
});

test('round22 contract) Reflect third chain and ' +
    'spread judged', () => {
  // Item 1 (js): resolveCallChain sliced one thisArg
  // per suffix layer, so a third .call, bind.bind.call
  // and the descriptor third chain ate the target/key
  // arguments and passed reflectKeyProblems, and a
  // literal spread argument reached judge unexpanded.
  // The receiver model (offline's callChainEffective)
  // plus spread expansion judge every length.
  const problemsOf = (code) => {
    const { code: scanned, blank } = scanJs(code);
    return reflectKeyProblems(scanned, blank);
  };
  for (const code of [
    "Reflect.get.call.call.call(Reflect.get, null, " +
      "tauri.event, 'lis' + 'ten')('x-event', f);",
    "Reflect.get.call.call.call.call(Reflect.get, " +
      "null, tauri.event, 'lis' + 'ten')('x-event', f);",
    "Reflect.get.bind.bind.call(Reflect.get, null, " +
      "tauri.event, 'lis' + 'ten')('x-event', f);",
    "Reflect.set.call.call.call(Reflect.set, null, " +
      "tauri, 'core', x);",
    'Object.getOwnPropertyDescriptor.call.call.call(' +
      'Object.getOwnPropertyDescriptor, null, ' +
      "tauri.event, 'lis' + 'ten').value('x-event', f);",
    "Reflect.get(...[tauri.event, 'lis' + 'ten'])" +
      "('x-event', f);",
    "Reflect.get.call(null, ...[tauri.event, " +
      "'lis' + 'ten'])('x-event', f);",
    "Reflect.get(tauri.event, ...['lis' + 'ten'])" +
      "('x-event', f);",
    'Reflect.apply(...[Reflect.get, null, ' +
      "[tauri.event, 'lis' + 'ten']])('x-event', f);"
  ]) {
    assert.ok(problemsOf(code).length > 0,
      'Reflect spelling not flagged: ' + code);
  }
  // Legitimate controls stay green: the same chains
  // and spread on a safe receiver/key, and prose.
  for (const code of [
    "Reflect.get.call.call.call(Reflect.get, null, " +
      "el22, 'textContent');",
    "Reflect.get.bind.bind.call(Reflect.get, null, " +
      "el22, 'textContent');",
    'Object.getOwnPropertyDescriptor.call.call.call(' +
      'Object.getOwnPropertyDescriptor, null, ' +
      "el22, 'textContent');",
    "Reflect.get(...[el22, 'textContent']);",
    "Reflect.get.call(null, ...[el22, 'name']);",
    "// Reflect.get(...[tauri.event, 'lis' + 'ten']) " +
      'is prose\nvar ok22 = 1;'
  ]) {
    assert.deepEqual(problemsOf(code), [],
      'legitimate spelling false-positive: ' + code);
  }
  // End to end on the real widget text: the third
  // chain and the spread appended to app.js fail
  // analyzeWindow, the safe third chain does not.
  const widgetFiles = loadedFiles('index.html');
  const mutate = (addition) => widgetFiles.map((f) =>
    f.name === 'app.js'
      ? { name: f.name, text: f.text + addition } : f);
  for (const addition of [
    "\nReflect.get.call.call.call(Reflect.get, null, " +
      "tauri.event, 'lis' + 'ten')('x-event', " +
      'function () {});\n',
    "\nReflect.get(...[tauri.event, 'lis' + 'ten'])" +
      "('x-event', function () {});\n"
  ]) {
    const result = analyzeWindow('widget',
      mutate(addition), WIDGET_EXPECTED);
    assert.ok(result.problems.length > 0,
      'end-to-end mutation caught: ' +
      result.problems.join(' | '));
  }
  assert.deepEqual(analyzeWindow('widget',
    mutate("\nReflect.get.call.call.call(Reflect.get, " +
      "null, el22, 'textContent');\n"),
    WIDGET_EXPECTED).problems, [],
    'safe third chain stays green end to end');
});

test('round23 contract) wrapped Reflect/Object receiver, ' +
    'bridge target and applied function judged', () => {
  // بسيط 1: (Reflect).get(tauri.event, 'lis' + 'ten'),
  // (Reflect.get)(...), [Reflect][0].get, (0,Reflect).get
  // and the Object counterparts, a wrapped bridge target
  // with a non-bridge key, (tauri.event)['once'] and
  // Reflect.apply with a wrapped function all passed
  // with []. The wrapping pattern ((x))/[x][0]/(0,x) is
  // generalized (parseValueCandidates + call-site callee
  // unwrapping), so combinations resolve like the plain
  // spelling; benign wrapped reads stay green.
  const reflectProblemsOf = (code) => {
    const scanned = scanJs(code);
    return reflectKeyProblems(scanned.code, scanned.blank);
  };
  const bracketProblemsOf = (code) => {
    const scanned = scanJs(code);
    return bracketAccessProblems(scanned.code,
      scanned.blank);
  };
  for (const code of [
    "(Reflect).get(tauri.event, 'lis' + 'ten')" +
      "('x-event', f);",
    "(Reflect.get)(tauri.event, 'lis' + 'ten')" +
      "('x-event', f);",
    "[Reflect][0].get(tauri.event, 'lis' + 'ten')" +
      "('x-event', f);",
    "(0, Reflect).get(tauri.event, 'lis' + 'ten')" +
      "('x-event', f);",
    "((Reflect)).get(tauri.event, 'once')('x-event', f);",
    "(Object).getOwnPropertyDescriptor(tauri.event, " +
      "'once');",
    "((Object)).getOwnPropertyDescriptor(tauri.event, " +
      "'lis' + 'ten');",
    '[Object][0].getOwnPropertyDescriptor(tauri.event, ' +
      "'once');",
    '(0, Object).getOwnPropertyDescriptor(tauri.event, ' +
      "'once');",
    "(Object.getOwnPropertyDescriptor)(tauri.event, " +
      "'once');",
    '[Object.getOwnPropertyDescriptor][0](tauri.event, ' +
      "'once');",
    "Reflect.get([tauri.event][0], 'once')" +
      "('x-event', f);",
    'Reflect.apply((Reflect.get), null, ' +
      "[tauri.event, 'once'])('x-event', f);",
    'Reflect.apply([Reflect.get][0], null, ' +
      "[tauri.event, 'once']);",
    'Reflect.apply((0, Reflect.get), null, ' +
      "[tauri.event, 'once']);",
    'Reflect.apply(((Reflect).get), null, ' +
      "[tauri.event, 'once']);",
    'Reflect.apply([Reflect][0].get, null, ' +
      "[tauri.event, 'once']);",
    '(Reflect.apply)(Reflect.get, null, ' +
      "[tauri.event, 'once']);",
    '[Reflect][0].apply(Reflect.get, null, ' +
      "[tauri.event, 'once']);",
    '(0, Reflect).apply(Reflect.get, null, ' +
      "[tauri.event, 'once']);",
    // Combinations of the wrapping pattern, on the
    // receiver, the method, the suffix and the target.
    "([Reflect][0]).get(tauri.event, 'once');",
    "[(Reflect)][0].get(tauri.event, 'once');",
    "(0, [Reflect][0]).get(tauri.event, 'once');",
    "([Reflect,][0]).get(tauri.event, 'once');",
    "[0, Reflect][1].get(tauri.event, 'once');",
    "([Reflect])[0].get(tauri.event, 'once');",
    "[Reflect].at(0).get(tauri.event, 'once');",
    "[Reflect].pop().get(tauri.event, 'once');",
    "(Reflect || Reflect).get(tauri.event, 'once');",
    "((Reflect.get))(tauri.event, 'once');",
    "[(Reflect.get)][0](tauri.event, 'once');",
    "(0, (Reflect).get)(tauri.event, 'once');",
    "([Reflect][0].get)(tauri.event, 'once');",
    "(Reflect.get).call(Reflect, tauri.event, 'once');",
    '[Reflect.get][0].call(Reflect, tauri.event, ' +
      "'once');",
    "(Reflect).get.call(Reflect, tauri.event, 'once');",
    "Reflect[['get'][0]](tauri.event, 'once');",
    "window['Object'].getOwnPropertyDescriptor" +
      "(tauri.event, 'once');",
    "(window['Reflect']).get(tauri.event, 'once');",
    "[window['Reflect']][0].get(tauri.event, 'once');",
    "globalThis['Obj' + 'ect']" +
      ".getOwnPropertyDescriptor(tauri.event, 'once');",
    "Reflect.get(((tauri.event)), 'once');",
    "Reflect.get((0, tauri.event), 'once');",
    "Reflect.get([tauri][0].event, 'once');",
    "Reflect.get(([tauri.event][0]), 'once');",
    "Reflect.get([(tauri.event)][0], 'once');",
    "Reflect.get((0, [tauri.event][0]), 'once');",
    "Reflect.get([tauri.event,][0], 'once');",
    "Reflect.get([0, tauri.event][1], 'once');",
    "Reflect.get([tauri.event].at(0), 'once');",
    "Reflect.get((tauri.event || tauri.event), 'once');",
    "Reflect.get((tauri).event, 'once');",
    'Object.getOwnPropertyDescriptor([tauri.event][0], ' +
      "'once');",
    "Reflect.set([tauri][0], 'x', 1);",
    "Reflect.get(el23, ['lis' + 'ten'][0]);",
    "Reflect.get(el23, (0, 'lis' + 'ten'));",
    "(Reflect).get(...[tauri.event, 'once']);",
    'Reflect.apply((Object.getOwnPropertyDescriptor), ' +
      "null, [[tauri.event][0], 'once']);",
    "if (x23) (Reflect).get(tauri.event, 'once');",
    "if (x23) [Reflect][0].get(tauri.event, 'once');",
    "{a: Reflect.get}.a(tauri.event, 'once');",
    "Reflect.get({a: tauri.event}.a, 'once');",
    "Reflect.get?.(tauri.event, 'once');",
    "Reflect?.get(tauri.event, 'once');",
    "(Reflect.get)?.(tauri.event, 'once');",
    "[Reflect][0]?.get(tauri.event, 'once');",
    "Reflect.get.call?.(Reflect, tauri.event, 'once');",
    "Reflect.get['call'](Reflect, tauri.event, 'once');",
    "Reflect.get[op23](Reflect, tauri.event, 'once');",
    "Reflect[method23](tauri.event, 'once');",
    "Object[method23](tauri.event, 'once');",
    'Reflect.apply(Reflect[method23], null, ' +
      "[tauri.event, 'once']);",
    'Reflect.apply(Reflect.get.call, Reflect.get, ' +
      "[null, tauri.event, 'once']);",
    "(Reflect.get.bind)(Reflect, tauri.event, 'once');",
    "Reflect.get(x23 ? tauri.event : el23, 'once');",
    "Reflect.get(x23 = tauri.event, 'once');",
    "Reflect.get(await tauri.event, 'once');",
    "Reflect.get(el23, x23 ? 'lis' + 'ten' : 'name');",
    "Reflect.get([tauri.event].slice()[0], 'once');",
    "[Reflect].slice(0)[0].get(tauri.event, 'once');",
    "({r: Reflect}).r.get(tauri.event, 'once');",
    "(0, 0, Reflect.get)(tauri.event, 'once');",
    "(Reflect.get || Reflect.get)(tauri.event, 'once');",
    "(foo23 || Reflect.get)(tauri.event, 'once');",
    "(x23 ? Reflect.get : foo23)(tauri.event, 'once');",
    "(g23 = Reflect.get)(tauri.event, 'once');",
    "Reflect.get(...([tauri.event, 'once']));",
    "Reflect.get.apply(null, ([tauri.event, 'once']));",
    'Reflect.apply(Reflect.get, null, ' +
      "[[tauri.event, 'once']][0]);",
    "Reflect.get([{a: tauri.event}][0].a, 'once');",
    "Reflect.get(tauri['event'], 'once');",
    "Reflect.get(window.__TAURI__.event, 'once');"
  ]) {
    assert.ok(reflectProblemsOf(code).length > 0,
      'wrapped Reflect spelling not flagged: ' + code);
  }
  for (const code of [
    "(tauri.event)['once']('x-event', f);",
    "[tauri.event][0]['once']('x-event', f);",
    "((tauri.event))['once']('x-event', f);",
    "(0, tauri.event)['once']('x-event', f);",
    "[tauri][0].event['once']('x-event', f);",
    "(tauri).event['once']('x-event', f);",
    "([tauri.event][0])['once']('x-event', f);",
    "[tauri.event].at(0)['once']('x-event', f);",
    "(tauri.event || tauri.event)['once']('x-event', f);",
    "(tauri.event)?.['once']('x-event', f);",
    "[window][0].foo['bar'];",
    "(globalThis)['foo'];",
    "if (x23) [tauri.event][0]['once']('x-event', f);",
    "foo[['lis' + 'ten'][0]];",
    "{a: tauri.event}.a['once'];",
    "(x23 ? tauri.event : el23)['once'];",
    "[tauri.event].slice(0)[0]['once'];",
    "(window.__TAURI__.event)['once'];",
    "foo[x23 ? 'listen' : 'name'];"
  ]) {
    assert.ok(bracketProblemsOf(code).length > 0,
      'wrapped bracket spelling not flagged: ' + code);
  }
  // Green controls: benign keys, textContent and
  // legitimate wrapped reads, array-literal/computed-key
  // spellings that are not member access, and prose.
  for (const code of [
    "(Reflect).get(el23, 'textContent');",
    "[Reflect][0].get(el23, 'name');",
    "(0, Reflect).get(el23, 'name');",
    "((Object)).getOwnPropertyDescriptor(el23, 'name');",
    "(Reflect.get)(el23, 'textContent');",
    "[Reflect.get][0](el23, 'name');",
    "Reflect.get([el23][0], 'textContent');",
    "Reflect.get((0, el23), 'name');",
    "(el23)['textContent'];",
    "[el23][0]['name'];",
    'Reflect.apply((Reflect.get), null, ' +
      "[el23, 'textContent']);",
    'Reflect.apply(Reflect.get, null, ' +
      "([el23, 'textContent']));",
    "var a23 = ['listen', 'once', 'emit'];",
    "var o23 = { ['listen']: 1, name: 2 };",
    "var n23 = o23['na' + 'me'] + el23['hijri-date'];",
    "Reflect.has(el23, 'name');",
    "Object.getOwnPropertyDescriptor(el23, 'name');",
    'var p23 = (obj23).name + [obj23][0].name;',
    "if (x23) ['listen'];",
    "var q23 = key23 in ['listen', 'once'];",
    "// (Reflect).get(tauri.event, 'once') is prose\n" +
      'var ok23 = 1;',
    'var prose23 = "(tauri.event)[\'once\'] is prose";',
    "Reflect.get(obj23, 'name');",
    "[obj23, obj24][1]['name'];",
    "Reflect.get([obj23, obj24][1], 'name');",
    "Reflect.get[op23](null, el23, 'textContent');",
    "Reflect.get?.(el23, 'textContent');",
    "({r: Reflect}).r.get(el23, 'name');"
  ]) {
    assert.deepEqual(reflectProblemsOf(code), [],
      'legitimate spelling false-positive: ' + code);
    assert.deepEqual(bracketProblemsOf(code), [],
      'legitimate bracket false-positive: ' + code);
  }
  // End to end on copies of the real app.js /
  // settings-app.js texts: every named form appended
  // fails analyzeWindow, the benign wrapped reads do
  // not, and the pinned contracts stay exact.
  const widgetFiles = loadedFiles('index.html');
  const settingsFiles = loadedFiles('settings.html');
  const mutate = (files, name, addition) => files.map((f) =>
    f.name === name
      ? { name: f.name, text: f.text + addition } : f);
  for (const addition of [
    "\n(Reflect).get(tauri.event, 'lis' + 'ten')" +
      "('x-event', function () {});\n",
    "\n(Reflect.get)(tauri.event, 'lis' + 'ten')" +
      "('x-event', function () {});\n",
    "\n[Reflect][0].get(tauri.event, 'lis' + 'ten')" +
      "('x-event', function () {});\n",
    "\n(0, Reflect).get(tauri.event, 'lis' + 'ten')" +
      "('x-event', function () {});\n",
    '\n((Object)).getOwnPropertyDescriptor(tauri.event, ' +
      "'once');\n",
    '\n[Object][0].getOwnPropertyDescriptor(tauri.event, ' +
      "'once');\n",
    "\nReflect.get([tauri.event][0], 'once')" +
      "('x-event', function () {});\n",
    "\n(tauri.event)['once']('x-event', function () {});\n",
    '\nReflect.apply((Reflect.get), null, ' +
      "[tauri.event, 'once'])('x-event', function () {});\n",
    '\n[Reflect][0].apply([Reflect.get][0], null, ' +
      "[[tauri.event][0], 'once']);\n"
  ]) {
    const result = analyzeWindow('widget',
      mutate(widgetFiles, 'app.js', addition),
      WIDGET_EXPECTED);
    assert.ok(result.problems.length > 0,
      'end-to-end app.js mutation caught: ' + addition);
    assert.equal(result.commands.size, 16,
      'widget contract still 16 under mutation');
  }
  const settingsResult = analyzeWindow('settings',
    mutate(settingsFiles, 'settings-app.js',
      "\n(Reflect).get(tauri.event, 'once')" +
      "('x-event', function () {});\n"),
    SETTINGS_EXPECTED);
  assert.ok(settingsResult.problems.length > 0,
    'end-to-end settings-app.js mutation caught');
  assert.equal(settingsResult.commands.size, 23,
    'settings contract still 23 under mutation');
  assert.deepEqual(analyzeWindow('widget',
    mutate(widgetFiles, 'app.js',
      "\n(Reflect).get(el23, 'textContent');\n" +
      "[Reflect][0].get(el23, 'name');\n" +
      "Reflect.get([el23][0], 'textContent');\n" +
      "(el23)['textContent'];\n"),
    WIDGET_EXPECTED).problems, [],
    'benign wrapped reads stay green end to end');
});

test('round24 contract) event.once pinned, Object writes ' +
    'on the bridge and literal bridge copies judged', () => {
  // بسيط 5: tauri.event.once('settings-changed', ...)
  // passed with [] (the scan pinned listen and banned
  // emit, once was not scanned at all) although
  // core:event:allow-listen makes it real uncounted
  // listening; Object.defineProperty/defineProperties/
  // assign on tauri.event and siblings passed while
  // the Reflect spelling was judged; and a literal
  // bridge copy ({ ...tauri.event }).once(...),
  // Object.assign({}, tauri.event).once(...) and
  // destructured { once } / { event } passed. The word
  // once is now pinned to zero in every loaded file
  // (comment/string prose is blanked and stays green),
  // its exact-string and compound/template key
  // spellings join the bridge-name bans, Object writes
  // are judged on a bridge target however wrapped,
  // and destructuring from the bridge in place is
  // flagged whatever the key. An aliased copy used
  // through a computed key stays the documented
  // dataflow boundary, pinned green below.
  const reflectProblemsOf = (code) => {
    const scanned = scanJs(code);
    return reflectKeyProblems(scanned.code, scanned.blank);
  };
  const bracketProblemsOf = (code) => {
    const scanned = scanJs(code);
    return bracketAccessProblems(scanned.code,
      scanned.blank);
  };
  const destructureProblemsOf = (code) => {
    const scanned = scanJs(code);
    return bridgeDestructureProblems(scanned.code,
      scanned.blank);
  };
  // Object writes on a bridge target, benign key or
  // not, wrapped receiver/method/target, suffix chains
  // and Reflect.apply of the Object method.
  for (const code of [
    "Object.defineProperty(tauri.event, 'once', " +
      '{ value: f24 });',
    "Object.defineProperty(tauri.event, 'name', " +
      '{ value: 1 });',
    'Object.defineProperties(tauri.event, ' +
      '{ name: { value: 1 } });',
    'Object.defineProperties(tauri, ' +
      '{ event: { value: {} } });',
    'Object.assign(tauri.event, { name: 1 });',
    'Object.assign(tauri.core, { name: 1 });',
    'Object.assign(tauri, { event: {} });',
    'Object.assign(window.__TAURI__.event, { name: 1 });',
    "Object.defineProperty([tauri.event][0], 'name', {});",
    "Object.defineProperty(((tauri.event)), 'name', {});",
    "Object.defineProperty((0, tauri.event), 'name', {});",
    "Object.defineProperty([tauri][0].event, 'name', {});",
    "Object.defineProperty((tauri).event, 'name', {});",
    'Object.assign([tauri.event].at(0), { name: 1 });',
    'Object.assign((tauri.event || tauri.event), ' +
      '{ name: 1 });',
    'Object.assign({ a: tauri.event }.a, { name: 1 });',
    "[Object][0].defineProperty(tauri.event, 'name', {});",
    "(Object.defineProperty)(tauri.event, 'name', {});",
    '(0, Object).assign(tauri.event, { name: 1 });',
    "Object['defineProperty'](tauri.event, 'name', {});",
    "Object['def' + 'ineProperty'](tauri.event, 'name', {});",
    'Object.defineProperty.call(Object, tauri.event, ' +
      "'name', {});",
    'Object.assign.apply(Object, [tauri.event, ' +
      '{ name: 1 }]);',
    'Object.defineProperties.bind(Object, tauri.event, ' +
      '{ name: { value: 1 } });',
    'Reflect.apply(Object.defineProperty, null, ' +
      "[tauri.event, 'name', {}]);",
    'Reflect.apply(Object.assign, null, ' +
      '[tauri.event, { name: 1 }]);',
    "Object[method24](tauri.event, 'name', {});",
    // Compound bridge key on an ordinary target, the
    // same policy as foo['listen'].
    "Object.defineProperty(obj24, 'on' + 'ce', {});",
    "Reflect.get(el24, 'on' + 'ce');"
  ]) {
    assert.ok(reflectProblemsOf(code).length > 0,
      'Object bridge write not flagged: ' + code);
  }
  // Literal bridge copy used in place through a
  // compound/exact key (the .once spelling is pinned
  // end to end below).
  for (const code of [
    "({ ...tauri.event })['on' + 'ce']('x-event', f24);",
    "Object.assign({}, tauri.event)['on' + 'ce']" +
      "('x-event', f24);",
    "copy24['once']('x-event', f24);",
    "copy24['on' + 'ce']('x-event', f24);"
  ]) {
    assert.ok(bracketProblemsOf(code).length > 0,
      'bridge copy key not flagged: ' + code);
  }
  // Destructuring from the bridge in place, plain,
  // renamed, nested, assignment form, compound key,
  // wrapped right-hand side and literal-copy source.
  for (const code of [
    'const { once } = tauri.event;',
    'const { once: f24 } = tauri.event;',
    "const { ['on' + 'ce']: f24 } = tauri.event;",
    'const { event: e24 } = tauri;',
    'const { event: { once: o24 } } = tauri;',
    '({ once: o24 } = tauri.event);',
    "const { ['on' + 'ce']: f24 } = [tauri.event][0];",
    "const { ['on' + 'ce']: f24 } = { ...tauri.event };",
    "const { ['on' + 'ce']: f24 } = " +
      'Object.assign({}, tauri.event);',
    "const { ['on' + 'ce']: f24 } =\n  tauri.event;",
    "for (const { ['on' + 'ce']: f24 } of " +
      '[tauri.event]) { f24(); }'
  ]) {
    assert.ok(destructureProblemsOf(code).length > 0,
      'bridge destructuring not flagged: ' + code);
  }
  // Green controls: Object writes on an ordinary
  // non-bridge object, ordinary destructuring, and
  // once in prose (comment / longer string), which
  // the blanked scan honestly distinguishes.
  for (const code of [
    "Object.defineProperty(obj24, 'name', { value: 1 });",
    'Object.defineProperties(obj24, ' +
      '{ name: { value: 1 } });',
    'Object.assign(obj24, { name: 1 });',
    'Object.assign({}, obj24);',
    'Object.assign({}, state24.shell);',
    "[Object][0].defineProperty(obj24, 'name', {});",
    "Reflect.get(el24, 'textContent');",
    'const { name } = obj24;',
    'const { name: n24 } = obj24;',
    '({ name: n24 } = obj24);',
    'function f24({ name }) { return name; }',
    'for (const { name } of items24) { use24(name); }',
    "// tauri.event.once('x-event', f24) is prose\n" +
      'var ok24 = 1;',
    'var prose24 = "fires once daily";'
  ]) {
    assert.deepEqual(reflectProblemsOf(code), [],
      'legitimate spelling false-positive: ' + code);
    assert.deepEqual(bracketProblemsOf(code), [],
      'legitimate bracket false-positive: ' + code);
    assert.deepEqual(destructureProblemsOf(code), [],
      'legitimate destructuring false-positive: ' + code);
  }
  // End to end on copies of the real texts: both
  // shipped pages stay green with the literal
  // contracts (widget 16 / settings 23), and every
  // named form appended fails analyzeWindow.
  const widgetFiles = loadedFiles('index.html');
  const settingsFiles = loadedFiles('settings.html');
  const mutate = (files, name, addition) => files.map((f) =>
    f.name === name
      ? { name: f.name, text: f.text + addition } : f);
  const widgetBase = analyzeWindow('widget', widgetFiles,
    WIDGET_EXPECTED);
  assert.deepEqual(widgetBase.problems, [],
    'shipped widget page stays green');
  assert.equal(widgetBase.commands.size, 16,
    'widget contract still 16');
  const settingsBase = analyzeWindow('settings',
    settingsFiles, SETTINGS_EXPECTED);
  assert.deepEqual(settingsBase.problems, [],
    'shipped settings page stays green');
  assert.equal(settingsBase.commands.size, 23,
    'settings contract still 23');
  for (const addition of [
    "\ntauri.event.once('settings-changed', " +
      'function () {});\n',
    "\ntauri.event.once.call(tauri.event, " +
      "'settings-changed', function () {});\n",
    "\ntauri.event?.once?.('settings-changed', " +
      'function () {});\n',
    "\n({ ...tauri.event }).once('settings-changed', " +
      'function () {});\n',
    "\n({ ...tauri.event })['once']('settings-changed', " +
      'function () {});\n',
    "\n({ ...tauri.event })['on' + 'ce']" +
      "('settings-changed', function () {});\n",
    '\n({ ...tauri.event })[`once`]' +
      "('settings-changed', function () {});\n",
    "\nObject.assign({}, tauri.event).once(" +
      "'settings-changed', function () {});\n",
    '\nconst { once } = tauri.event;\n' +
      "once('settings-changed', function () {});\n",
    '\nconst { event } = tauri;\n' +
      "event.once('settings-changed', function () {});\n",
    "\nconst { ['on' + 'ce']: f24 } = tauri.event;\n" +
      "f24('settings-changed', function () {});\n",
    '\nObject.defineProperty(tauri.event, ' +
      "'once', { value: function () {} });\n",
    '\nObject.defineProperties(tauri.event, ' +
      '{ once: { value: function () {} } });\n',
    '\nObject.assign(tauri.event, ' +
      '{ once: function () {} });\n',
    "\nObject.defineProperty(tauri, 'event', " +
      '{ value: {} });\n',
    "\nvar s24 = 'once';\n",
    '\nvar s24 = `once`;\n'
  ]) {
    const result = analyzeWindow('widget',
      mutate(widgetFiles, 'app.js', addition),
      WIDGET_EXPECTED);
    assert.ok(result.problems.length > 0,
      'end-to-end app.js mutation caught: ' + addition);
    assert.equal(result.commands.size, 16,
      'widget contract still 16 under mutation');
    assert.deepEqual(result.listenCounts,
      WIDGET_EXPECTED.listenCounts,
      'once is flagged, never counted as listen');
  }
  // The pin covers shared files and the settings page.
  assert.ok(analyzeWindow('widget',
    mutate(widgetFiles, 'logic.js',
      "\ntauri.event.once('x-event', function () {});\n"),
    WIDGET_EXPECTED).problems.length > 0,
    'once in a shared file caught');
  const settingsResult = analyzeWindow('settings',
    mutate(settingsFiles, 'settings-app.js',
      "\ntauri.event.once('settings-changed', " +
      'function () {});\n' +
      'Object.assign(tauri.event, { name: 1 });\n'),
    SETTINGS_EXPECTED);
  assert.ok(settingsResult.problems.length > 0,
    'end-to-end settings-app.js mutation caught');
  assert.equal(settingsResult.commands.size, 23,
    'settings contract still 23 under mutation');
  // Green end to end: legitimate listen is the
  // shipped form above; ordinary Object writes,
  // ordinary destructuring and once in prose do not
  // trip the gate.
  assert.deepEqual(analyzeWindow('widget',
    mutate(widgetFiles, 'app.js',
      "\nObject.defineProperty(obj24, 'name', " +
      '{ value: 1 });\n' +
      'Object.defineProperties(obj24, ' +
      '{ name: { value: 2 } });\n' +
      'Object.assign(obj24, { name: 3 });\n' +
      'const { name: n24 } = obj24;\n' +
      '// fires once in prose\n' +
      "var prose24 = 'fires once daily';\n" +
      'var ok24 = n24;\n'),
    WIDGET_EXPECTED).problems, [],
    'ordinary Object writes and once prose stay green');
  // Documented dataflow boundary, pinned green: a
  // bridge copy aliased through a variable and used
  // through a computed key defined elsewhere is not
  // a literal in place; the .once / ['once'] /
  // ['on' + 'ce'] spellings of the same alias are
  // caught above, this computed-key form is not.
  assert.deepEqual(analyzeWindow('widget',
    mutate(widgetFiles, 'app.js',
      '\nvar e24 = { ...tauri.event };\n' +
      "e24[key24]('x-event', function () {});\n"),
    WIDGET_EXPECTED).problems, [],
    'aliased spread copy via computed key is the ' +
    'documented dataflow boundary');
  assert.deepEqual(analyzeWindow('widget',
    mutate(widgetFiles, 'app.js',
      '\nvar e24 = Object.assign({}, tauri.event);\n' +
      "e24[key24]('x-event', function () {});\n"),
    WIDGET_EXPECTED).problems, [],
    'aliased assign copy via computed key is the ' +
    'documented dataflow boundary');
});

test('round25 contract) emitTo pinned, delete and ' +
    'prototype writes on the bridge judged', () => {
  // بسيط 4: tauri.event.emitTo(...) and
  // getCurrentWindow().emitTo(...) passed with []
  // (the emit word pin does not see emitTo and it was
  // absent from BRIDGE_KEY_NAMES, so the compound key
  // was caught only by accident of the emit string),
  // and delete tauri.event; passed while its siblings
  // were caught. بسيط 7: Object/Reflect
  // setPrototypeOf, Object.freeze and
  // tauri.event.__proto__ = {} passed -- the same
  // unreviewed write surface on the bridge object
  // that defineProperty closed in round 24. emitTo is
  // now pinned to zero like once (comment/string
  // prose blanked and green), joins the bridge names,
  // the four prototype/extensibility methods join the
  // Object/Reflect target lists however wrapped, and
  // delete / __proto__ assignment resolve their
  // operand/receiver through the same unwrapping.
  const reflectProblemsOf = (code) => {
    const scanned = scanJs(code);
    return reflectKeyProblems(scanned.code, scanned.blank);
  };
  const bracketProblemsOf = (code) => {
    const scanned = scanJs(code);
    return bracketAccessProblems(scanned.code,
      scanned.blank);
  };
  const writeProblemsOf = (code) => {
    const scanned = scanJs(code);
    return bridgeWriteProblems(scanned.code,
      scanned.blank);
  };
  // emitTo compound/template/exact key spellings (the
  // dot spelling is pinned end to end below).
  for (const code of [
    "tauri.event['emit' + 'To']('settings', " +
      "'x-event', {});",
    "tauri.event[`emit${'To'}`]('settings', " +
      "'x-event', {});",
    "foo25['emit' + 'To']('settings', 'x-event', {});",
    "copy25['emitTo']('settings', 'x-event', {});"
  ]) {
    assert.ok(bracketProblemsOf(code).length > 0,
      'emitTo key not flagged: ' + code);
  }
  for (const code of [
    "Reflect.get(tauri.event, 'emit' + 'To')" +
      "('settings', 'x-event', {});",
    "Reflect.get(el25, 'emit' + 'To');"
  ]) {
    assert.ok(reflectProblemsOf(code).length > 0,
      'emitTo Reflect key not flagged: ' + code);
  }
  // delete on a bridge member, plain, wrapped and
  // bracket forms.
  for (const code of [
    'delete tauri.event;',
    'delete tauri.core;',
    'delete tauri.window;',
    'delete tauri.foo25;',
    'delete window.__TAURI__;',
    'delete window.__TAURI__.event;',
    'delete globalThis.__TAURI__.event;',
    'delete (tauri.event);',
    'delete ((tauri.event));',
    'delete (tauri).event;',
    'delete ((tauri)).event;',
    'delete [tauri][0].event;',
    'delete [tauri.event][0];',
    'delete (0, tauri.event);',
    'delete (tauri.event || tauri.event);',
    "delete tauri['event'];",
    "delete tauri['ev' + 'ent'];",
    'delete tauri[`event`];',
    "delete (tauri)['event'];",
    "delete [tauri][0]['event'];",
    'delete { a: tauri }.a.event;',
    'delete tauri.event.listen;',
    'delete tauri?.event;',
    'delete tauri . event;',
    'if (x25) delete tauri.event;',
    'var gone25 = delete tauri.event;',
    'delete core.foo25;',
    'delete event.foo25;',
    'delete\n  tauri.event;',
    'delete (tauri.event).foo25;',
    'delete tauri.window.getCurrentWindow().foo25;'
  ]) {
    assert.ok(writeProblemsOf(code).length > 0,
      'bridge delete not flagged: ' + code);
  }
  // __proto__ assignment on a bridge receiver, dot,
  // bracket, compound-key and wrapped forms.
  for (const code of [
    'tauri.event.__proto__ = {};',
    'tauri.__proto__ = {};',
    'tauri.core.__proto__ = {};',
    'tauri.window.__proto__ = {};',
    'window.__TAURI__.event.__proto__ = {};',
    '(tauri.event).__proto__ = {};',
    '((tauri.event)).__proto__ = null;',
    '[tauri.event][0].__proto__ = {};',
    '[tauri][0].event.__proto__ = {};',
    '(0, tauri.event).__proto__ = {};',
    '(tauri.event || tauri.event).__proto__ = {};',
    '{ a: tauri.event }.a.__proto__ = {};',
    "tauri['event'].__proto__ = {};",
    "tauri.event['__proto__'] = {};",
    "tauri.event['__pro' + 'to__'] = {};",
    'tauri.event[`__proto__`] = {};',
    "(tauri.event)['__proto__'] = {};",
    'tauri.event.__proto__ += {};',
    'tauri.event.__proto__ ??= {};',
    'if (x25) tauri.event.__proto__ = {};',
    'tauri.event . __proto__ = {};',
    'tauri.window.getCurrentWindow().__proto__ = {};'
  ]) {
    assert.ok(writeProblemsOf(code).length > 0,
      'bridge __proto__ assignment not flagged: ' + code);
  }
  // Prototype/extensibility writes on a bridge
  // target: every method, wrapped receiver/method/
  // target, bracket/compound method spelling,
  // call/apply/bind chains, spread and Reflect.apply.
  for (const code of [
    'Object.setPrototypeOf(tauri.event, {});',
    'Reflect.setPrototypeOf(tauri.event, {});',
    'Object.freeze(tauri.event);',
    'Object.seal(tauri.event);',
    'Object.preventExtensions(tauri.event);',
    'Reflect.preventExtensions(tauri.event);',
    'Reflect.freeze(tauri.event);',
    'Reflect.seal(tauri.event);',
    'Object.freeze(tauri);',
    'Object.seal(tauri.core);',
    'Object.preventExtensions(tauri.window);',
    'Object.setPrototypeOf(window.__TAURI__.event, ' +
      'null);',
    'Object.freeze([tauri.event][0]);',
    'Object.freeze(((tauri.event)));',
    'Object.freeze((0, tauri.event));',
    'Object.freeze([tauri][0].event);',
    'Object.setPrototypeOf((tauri).event, {});',
    'Object.seal({ a: tauri.event }.a);',
    'Object.preventExtensions(' +
      '(tauri.event || tauri.event));',
    '[Object][0].freeze(tauri.event);',
    '(Object.freeze)(tauri.event);',
    '(0, Object).seal(tauri.event);',
    '((Reflect)).setPrototypeOf(tauri.event, {});',
    '[Reflect][0].preventExtensions(tauri.event);',
    "Object['freeze'](tauri.event);",
    "Object['fre' + 'eze'](tauri.event);",
    "Reflect['setProto' + 'typeOf'](tauri.event, {});",
    'Object[`seal`](tauri.event);',
    'Object.freeze.call(Object, tauri.event);',
    'Object.freeze.apply(Object, [tauri.event]);',
    'Object.setPrototypeOf.bind(Object, tauri.event, ' +
      '{});',
    'Object.freeze.call.call.call(Object.freeze, ' +
      'null, tauri.event);',
    'Reflect.setPrototypeOf.call(Reflect, ' +
      'tauri.event, {});',
    '(Object.freeze).call(Object, tauri.event);',
    'Object.freeze(...[tauri.event]);',
    'Object.setPrototypeOf(...[tauri.event, {}]);',
    'Reflect.apply(Object.freeze, null, ' +
      '[tauri.event]);',
    'Reflect.apply(Reflect.setPrototypeOf, null, ' +
      '[tauri.event, {}]);',
    'Reflect.apply((Object.seal), null, ' +
      '[[tauri.event][0]]);',
    'Object[method25](tauri.event);',
    'Reflect[method25](tauri.event, {});',
    'Object.freeze(tauri.window.getCurrentWindow());',
    'Object.seal([tauri][0].window' +
      '.getCurrentWindow());',
    'Object.freeze?.(tauri.event);',
    'Object?.freeze(tauri.event);',
    'Reflect?.setPrototypeOf?.(tauri.event, {});'
  ]) {
    assert.ok(reflectProblemsOf(code).length > 0,
      'prototype bridge write not flagged: ' + code);
  }
  // Green controls: the same writes and deletes on
  // ordinary objects, a __proto__ read/comparison/
  // literal key, legitimate wrapped textContent
  // reads, a prototype read, and prose.
  for (const code of [
    'Object.freeze(obj25);',
    'Object.seal(obj25);',
    'Object.preventExtensions(obj25);',
    'Object.setPrototypeOf(obj25, null);',
    'Reflect.setPrototypeOf(obj25, {});',
    'Reflect.preventExtensions(obj25);',
    '[Object][0].freeze(obj25);',
    '(Object.seal)(obj25);',
    "Object['freeze'](obj25);",
    'Object.freeze.call(Object, obj25);',
    'delete obj25.name;',
    'delete map25[key25];',
    'delete obj25.event;',
    "delete obj25['name'];",
    'delete (obj25).name;',
    'delete [obj25][0].name;',
    'delete tauri;',
    'obj25.__proto__ = {};',
    "obj25['__proto__'] = {};",
    'el25.__proto__ = proto25;',
    'var p25 = tauri.event.__proto__;',
    'var same25 = obj25.__proto__ === proto25;',
    'var o25 = { __proto__: null, name: 1 };',
    "Reflect.get(el25, 'textContent');",
    "(Reflect).get(el25, 'textContent');",
    "[el25][0]['textContent'];",
    'Object.getPrototypeOf(tauri.event);',
    'Object.freeze(foo25.getCurrentWindow());',
    'delete foo25.getCurrentWindow().name;',
    'foo25.getCurrentWindow().__proto__ = {};',
    'obj25.delete();',
    'var d25 = { delete: 1 };',
    '// delete tauri.event; tauri.event.__proto__ ' +
      '= {}; Object.freeze(tauri.event); ' +
      'tauri.event.emitTo(x) is prose\nvar ok25 = 1;',
    'var prose25 = "delete tauri.event and emitTo ' +
      'daily is prose";'
  ]) {
    assert.deepEqual(reflectProblemsOf(code), [],
      'legitimate spelling false-positive: ' + code);
    assert.deepEqual(bracketProblemsOf(code), [],
      'legitimate bracket false-positive: ' + code);
    assert.deepEqual(writeProblemsOf(code), [],
      'legitimate write false-positive: ' + code);
  }
  // End to end on copies of the real texts: both
  // shipped pages stay green with the literal
  // contracts (widget 16 / settings 23, listen counts
  // exact), and every named form appended fails
  // analyzeWindow.
  const widgetFiles = loadedFiles('index.html');
  const settingsFiles = loadedFiles('settings.html');
  const mutate = (files, name, addition) => files.map((f) =>
    f.name === name
      ? { name: f.name, text: f.text + addition } : f);
  const widgetBase = analyzeWindow('widget', widgetFiles,
    WIDGET_EXPECTED);
  assert.deepEqual(widgetBase.problems, [],
    'shipped widget page stays green');
  assert.equal(widgetBase.commands.size, 16,
    'widget contract still 16');
  assert.deepEqual(widgetBase.listenCounts,
    WIDGET_EXPECTED.listenCounts,
    'widget listen counts still exact');
  const settingsBase = analyzeWindow('settings',
    settingsFiles, SETTINGS_EXPECTED);
  assert.deepEqual(settingsBase.problems, [],
    'shipped settings page stays green');
  assert.equal(settingsBase.commands.size, 23,
    'settings contract still 23');
  assert.deepEqual(settingsBase.listenCounts,
    SETTINGS_EXPECTED.listenCounts,
    'settings listen counts still exact');
  for (const addition of [
    "\ntauri.event.emitTo('settings', " +
      "'settings-changed', {});\n",
    "\ntauri.window.getCurrentWindow().emitTo(" +
      "'settings', 'settings-changed', {});\n",
    "\ntauri.event?.emitTo?.('settings', " +
      "'settings-changed', {});\n",
    "\ntauri.event['emit' + 'To']('settings', " +
      "'settings-changed', {});\n",
    '\ntauri.event[`emitTo`](\'settings\', ' +
      "'settings-changed', {});\n",
    "\nvar s25 = 'emitTo';\n",
    '\ndelete tauri.event;\n',
    '\ndelete tauri.window;\n',
    '\ndelete (tauri.event);\n',
    "\ndelete tauri['ev' + 'ent'];\n",
    '\nObject.setPrototypeOf(tauri.event, {});\n',
    '\nReflect.setPrototypeOf(tauri.event, {});\n',
    '\ntauri.event.__proto__ = {};\n',
    '\nObject.freeze(tauri.event);\n',
    '\nObject.seal(tauri.core);\n',
    '\nObject.preventExtensions(tauri.window);\n'
  ]) {
    const result = analyzeWindow('widget',
      mutate(widgetFiles, 'app.js', addition),
      WIDGET_EXPECTED);
    assert.ok(result.problems.length > 0,
      'end-to-end app.js mutation caught: ' + addition);
    assert.equal(result.commands.size, 16,
      'widget contract still 16 under mutation');
    assert.deepEqual(result.listenCounts,
      WIDGET_EXPECTED.listenCounts,
      'emitTo/delete is flagged, never counted');
  }
  // The pins cover shared files and the settings page.
  for (const addition of [
    "\ntauri.event.emitTo('settings', 'x-event', {});\n",
    '\ndelete tauri.event;\n',
    '\nObject.freeze(tauri.event);\n'
  ]) {
    assert.ok(analyzeWindow('widget',
      mutate(widgetFiles, 'logic.js', addition),
      WIDGET_EXPECTED).problems.length > 0,
      'shared-file mutation caught: ' + addition);
  }
  const settingsResult = analyzeWindow('settings',
    mutate(settingsFiles, 'settings-app.js',
      "\ntauri.event.emitTo('main', " +
      "'settings-changed', {});\n" +
      'delete tauri.event;\n' +
      'Object.freeze(tauri.event);\n' +
      'tauri.event.__proto__ = {};\n'),
    SETTINGS_EXPECTED);
  assert.ok(settingsResult.problems.length > 0,
    'end-to-end settings-app.js mutation caught');
  assert.equal(settingsResult.commands.size, 23,
    'settings contract still 23 under mutation');
  // Green end to end: ordinary writes/deletes,
  // legitimate wrapped textContent reads, and
  // emitTo/delete in prose do not trip the gate.
  assert.deepEqual(analyzeWindow('widget',
    mutate(widgetFiles, 'app.js',
      '\nObject.freeze(obj25);\n' +
      'Object.setPrototypeOf(obj25, null);\n' +
      'delete map25[key25];\n' +
      'obj25.__proto__ = {};\n' +
      "Reflect.get(el25, 'textContent');\n" +
      "(Reflect).get(el25, 'textContent');\n" +
      '// tauri.event.emitTo and delete tauri.event ' +
      'are prose\n' +
      "var prose25 = 'emitTo daily is prose';\n"),
    WIDGET_EXPECTED).problems, [],
    'ordinary writes and emitTo prose stay green');
  // Documented dataflow boundary, pinned green: a
  // bridge value aliased through a variable is not a
  // literal in place, so writes through the alias
  // are not judged here (the .emitTo / .once word
  // pins still catch those spellings on any receiver).
  assert.deepEqual(analyzeWindow('widget',
    mutate(widgetFiles, 'app.js',
      '\nvar e25 = tauri.event;\n' +
      'Object.freeze(e25);\n' +
      'delete e25.foo25;\n' +
      'e25.__proto__ = {};\n'),
    WIDGET_EXPECTED).problems, [],
    'aliased bridge writes are the documented ' +
    'dataflow boundary');
});

test('round26 contract) bridge member assignment judged ' +
    'like delete', () => {
  // بسيط 3: tauri.event = {}; passed with [] -- the
  // direct sibling of the round-25 delete tauri.event
  // (the counted listen sites then throw), and
  // tauri.extra = 1 / tauri.event.extra = 1 were
  // unreviewed writes on the bridge chain in the same
  // family. Assignment (plain, compound, logical,
  // ++/--, destructuring target) now resolves its
  // left-hand side through the same unwrapping as
  // the delete operand; window/globalThis qualify
  // only through __TAURI__, so the shipped
  // window.MeeqatSettingsError export stays green.
  const reflectProblemsOf = (code) => {
    const scanned = scanJs(code);
    return reflectKeyProblems(scanned.code, scanned.blank);
  };
  const bracketProblemsOf = (code) => {
    const scanned = scanJs(code);
    return bracketAccessProblems(scanned.code,
      scanned.blank);
  };
  const writeProblemsOf = (code) => {
    const scanned = scanJs(code);
    return bridgeWriteProblems(scanned.code,
      scanned.blank);
  };
  // Member replacement and unreviewed member writes,
  // plain, wrapped, bracket, optional and compound
  // forms -- every delete spelling from round 25 in
  // assignment position.
  for (const code of [
    'tauri.event = {};',
    'tauri.core = {};',
    'tauri.window = {};',
    'tauri.extra = 1;',
    'tauri.event.extra = 1;',
    'tauri.event.listen = f26;',
    'tauri.core.invoke = f26;',
    'tauri.invoke = f26;',
    'window.__TAURI__ = {};',
    'window.__TAURI__.event = {};',
    'globalThis.__TAURI__.event = {};',
    '__TAURI__.event = {};',
    'core.invoke = f26;',
    'core.extra = 1;',
    'event.listen = f26;',
    'event.extra = 1;',
    '(tauri.event) = {};',
    '((tauri.event)) = {};',
    '(tauri).event = {};',
    '((tauri)).event = {};',
    '[tauri][0].event = {};',
    '[tauri.event][0] = {};',
    '(0, tauri.event) = {};',
    '(tauri.event || tauri.event) = {};',
    '{ a: tauri }.a.event = {};',
    '(tauri.event).extra = 1;',
    'tauri.window.getCurrentWindow().extra = 1;',
    "tauri['event'] = {};",
    "tauri['ev' + 'ent'] = {};",
    'tauri[`event`] = {};',
    "(tauri)['event'] = {};",
    "[tauri][0]['event'] = {};",
    "tauri.event['extra'] = 1;",
    "tauri['extra'] = 1;",
    'tauri?.event = {};',
    'tauri.event?.extra = 1;',
    'tauri . event = {};',
    'tauri ?. event = {};',
    '(tauri) . event = {};',
    'if (x26) tauri.event = {};',
    'var gone26 = tauri.event = {};',
    'x26 = tauri.event = {};',
    'for (tauri.event = {}; x26;) {}',
    'x26 ? tauri.event = {} : y26;',
    'tauri\n  .event\n  = {};',
    'var t26 = `x${tauri.event = {}}y`;',
    '[tauri.event] = pair26;',
    '({ x: tauri.event } = pair26);',
    '[obj26.name, tauri.extra] = pair26;',
    '[...tauri.event] = pair26;',
    '({ ...tauri.event } = pair26);',
    '[[tauri.event]] = pair26;',
    '({ x: [tauri.event] } = pair26);',
    '[tauri.event = {}] = pair26;',
    '[tauri].at(0).event = {};',
    '[tauri].pop().event = {};',
    '(foo26 || tauri).event = {};',
    '(x26 ? tauri : foo26).event = {};',
    'tauri[key26] = {};',
    'tauri.event[key26] = 1;',
    'tauri.event += {};',
    'tauri.extra ??= 1;',
    'tauri.event &&= {};',
    'tauri.event ||= {};',
    'tauri.extra **= 2;',
    'tauri.extra >>>= 1;',
    'tauri.extra <<= 1;',
    'tauri.event++;',
    '++tauri.event;',
    'var n26 = ++tauri.event.extra;',
    'if (x26) ++tauri.event;',
    '--tauri.event;',
    'tauri.extra--;',
    '(tauri.event)++;',
    '++(tauri.event);',
    'tauri.event ++;',
    '[tauri][0].event++;',
    // Coordinator gap: rebinding the bridge local
    // itself and for-of/in targets (no '=' spelling).
    'tauri = {};',
    '__TAURI__ = {};',
    '[tauri] = pair26;',
    '({ x: tauri } = pair26);',
    'tauri++;',
    '++tauri;',
    'for (tauri.event of xs26) {}',
    'for (tauri of xs26) {}',
    'for (tauri.event in xs26) {}',
    'for ([tauri.event] of xs26) {}'
  ]) {
    assert.ok(writeProblemsOf(code).length > 0,
      'bridge assignment not flagged: ' + code);
  }
  // Green controls: generic receivers, the shipped
  // window export form, bridge reads/comparisons, the
  // pinned declaration, and prose.
  for (const code of [
    'obj26.name = 1;',
    'map26[key26] = 1;',
    'delete map26[key26];',
    'obj26.event = {};',
    '(obj26).name = 1;',
    '[obj26][0].name = 1;',
    'window.extra26 = 1;',
    'window.MeeqatSettingsError = {};',
    'globalThis.extra26 = 1;',
    'foo26.getCurrentWindow().close();',
    'foo26.getCurrentWindow().extra = 1;',
    'Object.freeze(foo26);',
    'Object.keys(tauri.event);',
    'tauri.event;',
    'var tauri = window.__TAURI__ || null;',
    'var read26 = tauri.event;',
    'var e26 = tauri.event;\ne26.extra = 1;',
    'tauri.event === x26;',
    'tauri.extra >= 1;',
    'tauri.extra !== 1;',
    'var o26 = { event: 1, extra: 2 };',
    'var f26 = () => tauri.event;',
    'i26++;\ntauri.event;',
    'obj26.count++;',
    '++obj26.count;',
    'obj26.name += 1;',
    '[tauri.event].length = 0;',
    '[x26 = tauri.event] = pair26;',
    '({ x: y26 = tauri.event } = pair26);',
    '// tauri.event = {}; is prose\nvar ok26 = 1;',
    'var prose26 = "tauri.event = {} is prose";'
  ]) {
    assert.deepEqual(reflectProblemsOf(code), [],
      'legitimate spelling false-positive: ' + code);
    assert.deepEqual(bracketProblemsOf(code), [],
      'legitimate bracket false-positive: ' + code);
    assert.deepEqual(writeProblemsOf(code), [],
      'legitimate write false-positive: ' + code);
  }
  // End to end on copies of the real texts: both
  // shipped pages stay green with the literal
  // contracts (widget 16 / settings 23, listen counts
  // exact), and every named form appended to the real
  // app.js fails analyzeWindow without being counted.
  const widgetFiles = loadedFiles('index.html');
  const settingsFiles = loadedFiles('settings.html');
  const mutate = (files, name, addition) => files.map((f) =>
    f.name === name
      ? { name: f.name, text: f.text + addition } : f);
  const widgetBase = analyzeWindow('widget', widgetFiles,
    WIDGET_EXPECTED);
  assert.deepEqual(widgetBase.problems, [],
    'shipped widget page stays green');
  assert.equal(widgetBase.commands.size, 16,
    'widget contract still 16');
  assert.deepEqual(widgetBase.listenCounts,
    WIDGET_EXPECTED.listenCounts,
    'widget listen counts still exact');
  const settingsBase = analyzeWindow('settings',
    settingsFiles, SETTINGS_EXPECTED);
  assert.deepEqual(settingsBase.problems, [],
    'shipped settings page stays green');
  assert.equal(settingsBase.commands.size, 23,
    'settings contract still 23');
  assert.deepEqual(settingsBase.listenCounts,
    SETTINGS_EXPECTED.listenCounts,
    'settings listen counts still exact');
  for (const addition of [
    '\ntauri.event = {};\n',
    '\ntauri.extra = 1;\n',
    '\ntauri.event.extra = 1;\n',
    '\n(tauri.event) = {};\n',
    '\n[tauri][0].event = {};\n',
    "\ntauri['ev' + 'ent'] = {};\n",
    '\ntauri?.event = {};\n',
    '\ntauri.event += {};\n',
    '\ntauri.event++;\n',
    '\ntauri.event.listen = function () {};\n',
    '\ntauri.core.invoke = function () {};\n',
    "\nReflect.set(tauri, 'event', {});\n",
    '\nObject.assign(tauri, { event: {} });\n',
    '\ndelete tauri.event;\n',
    '\ndelete (tauri.event);\n',
    "\ndelete tauri['ev' + 'ent'];\n",
    "\ntauri.event.emitTo('settings', " +
      "'settings-changed', {});\n",
    "\ntauri.event.once('settings-changed', " +
      'function () {});\n'
  ]) {
    const result = analyzeWindow('widget',
      mutate(widgetFiles, 'app.js', addition),
      WIDGET_EXPECTED);
    assert.ok(result.problems.length > 0,
      'end-to-end app.js mutation caught: ' + addition);
    assert.equal(result.commands.size, 16,
      'widget contract still 16 under mutation');
    assert.deepEqual(result.listenCounts,
      WIDGET_EXPECTED.listenCounts,
      'assignment is flagged, never counted');
  }
  // The pin covers shared files and the settings page.
  assert.ok(analyzeWindow('widget',
    mutate(widgetFiles, 'logic.js',
      '\ntauri.event = {};\n'),
    WIDGET_EXPECTED).problems.length > 0,
    'shared-file assignment caught');
  const settingsResult = analyzeWindow('settings',
    mutate(settingsFiles, 'settings-app.js',
      '\ntauri.event = {};\n' +
      'tauri.extra = 1;\n' +
      'tauri.event.extra = 1;\n'),
    SETTINGS_EXPECTED);
  assert.ok(settingsResult.problems.length > 0,
    'end-to-end settings-app.js mutation caught');
  assert.equal(settingsResult.commands.size, 23,
    'settings contract still 23 under mutation');
  // Green end to end: ordinary writes/deletes, a
  // generic getCurrentWindow receiver, a freeze of an
  // ordinary object, a bridge read, and the shipped
  // window export form do not trip the gate.
  assert.deepEqual(analyzeWindow('widget',
    mutate(widgetFiles, 'app.js',
      '\ndelete map26[key26];\n' +
      'foo26.getCurrentWindow().close();\n' +
      'Object.freeze(foo26);\n' +
      'Object.keys(tauri.event);\n' +
      'window.extra26 = 1;\n' +
      'obj26.name = 1;\n'),
    WIDGET_EXPECTED).problems, [],
    'ordinary writes and bridge reads stay green');
  // Documented limits, pinned green: uncounted
  // bridge calls the ACL refuses (no grant for them
  // in any capability) and a bridge value aliased
  // through a variable (dataflow, not a literal in
  // place) are not judged here.
  assert.deepEqual(analyzeWindow('widget',
    mutate(widgetFiles, 'app.js',
      '\ntauri.window.getCurrentWindow().close();\n' +
      'tauri.window.getCurrentWindow().hide();\n' +
      "tauri.window.getCurrentWindow().setTitle('x26');\n" +
      'tauri.app.getVersion();\n' +
      'tauri.path.appDataDir();\n' +
      'var e26 = tauri.event;\n' +
      'e26.extra = 1;\n' +
      'delete e26.foo26;\n'),
    WIDGET_EXPECTED).problems, [],
    'ACL-guarded calls and aliased writes are the ' +
    'documented limits');
});

test('round27 contract) tauri redeclaration and literal ' +
    'receiver wrapping judged', () => {
  // بسيط 4: var tauri = {}; inside the IIFE before
  // init() passed with [] in both windows -- the
  // redeclaration rode the pinned declaration shape
  // past the assignment scan, invoke stayed extracted
  // and the listen guard silently skipped all three
  // registrations. And the literal receiver wrapping
  // family ([...new Set([tauri])][0].event = {},
  // ({ ...[tauri] })[0]..., tauri.valueOf()...,
  // (() => tauri)()..., new WeakRef(tauri).deref()...,
  // new Map([[0, tauri]]).values().next().value...)
  // replaced the bridge member past the round-26
  // assignment scan. Exactly one declaration is
  // reviewed (var tauri = window.__TAURI__ || null,
  // position-pinned before the invoke extraction);
  // a bare var tauri; does not clear the value and
  // stays green. The wrapping family resolves in
  // parseValueCandidates like every other literal
  // form; aliased values, callback extraction and
  // Object.values/entries/keys stay the documented
  // dataflow boundary, pinned green below.
  const reflectProblemsOf = (code) => {
    const scanned = scanJs(code);
    return reflectKeyProblems(scanned.code, scanned.blank);
  };
  const bracketProblemsOf = (code) => {
    const scanned = scanJs(code);
    return bracketAccessProblems(scanned.code,
      scanned.blank);
  };
  const writeProblemsOf = (code) => {
    const scanned = scanJs(code);
    return bridgeWriteProblems(scanned.code,
      scanned.blank);
  };
  // Receiver wrapping: the six named forms and their
  // literal siblings, in assignment, delete,
  // __proto__ and ++ position.
  for (const code of [
    '[...new Set([tauri])][0].event = {};',
    '({ ...[tauri] })[0].event = {};',
    'tauri.valueOf().event = {};',
    '(() => tauri)().event = {};',
    'new WeakRef(tauri).deref().event = {};',
    'new Map([[0, tauri]]).values().next().value' +
      '.event = {};',
    'Array.from(new Set([tauri]))[0].event = {};',
    '[...[tauri].values()][0].event = {};',
    'Array.from([tauri].values())[0].event = {};',
    '[...new Map([[0, tauri]]).values()][0].event = {};',
    'new Map([[0, tauri]]).entries().next().value[1]' +
      '.event = {};',
    '[...new Map([[0, tauri]]).entries()][0][1]' +
      '.event = {};',
    "new Map([['k27', tauri]]).get('k27').event = {};",
    'new Map([[0, tauri]]).get(0).event = {};',
    'Object.fromEntries([[0, tauri]])[0].event = {};',
    'Object.assign({}, [tauri])[0].event = {};',
    'Object.assign({}, { 0: tauri })[0].event = {};',
    '[tauri][0].valueOf().event = {};',
    'tauri.event.valueOf().extra = 1;',
    '(function () { return tauri; })().event = {};',
    '(() => { return tauri; })().event = {};',
    '(function* () { yield tauri; })().next().value' +
      '.event = {};',
    '[...new Set([tauri.event])][0].extra = 1;',
    '(() => tauri.event)().extra = 1;',
    'new WeakRef(tauri.event).deref().extra = 1;',
    '[...new Set([tauri.valueOf()])][0].event = {};',
    'new WeakRef((() => tauri)()).deref().event = {};',
    '(() => [...new Set([tauri])][0])().event = {};',
    'window.valueOf().__TAURI__.event = {};',
    'Object(tauri).event = {};',
    'Array.of(tauri)[0].event = {};',
    'new Set([tauri]).values().next().value.event = {};',
    '[tauri].values().next().value.event = {};',
    '[tauri].entries().next().value[1].event = {};',
    'delete [...new Set([tauri])][0].event;',
    'delete new WeakRef(tauri).deref().event;',
    'delete (() => tauri)().event;',
    'delete tauri.valueOf().event;',
    '[...new Set([tauri])][0].__proto__ = {};',
    'new WeakRef(tauri).deref().__proto__ = {};',
    'tauri.valueOf().event++;',
    '++new WeakRef(tauri).deref().event;',
    // After a block close, not just at text start:
    // the backward target read must not swallow the
    // preceding function body.
    'function init27() {}\n' +
      '[...new Set([tauri])][0].event = {};',
    'function init27() {}\n' +
      '({ ...[tauri] })[0].event = {};',
    'function init27() {}\n(() => tauri)().event = {};',
    'tauri?.valueOf?.().event = {};',
    '[...new (Set)([tauri])][0].event = {};',
    '[...new window.Set([tauri])][0].event = {};',
    'Object.assign([tauri], {})[0].event = {};',
    'foo27.valueOf.call(tauri).event = {};',
    '(() => tauri).call(null).event = {};',
    'Reflect.apply(() => tauri, null, []).event = {};',
    '(() => tauri)`x27`.event = {};',
    '(function* () { yield* [tauri]; })().next().value' +
      '.event = {};',
    '(() => x27 ? tauri : foo27)().event = {};',
    '[[...new Set([tauri])][0].event] = pair27;',
    'for ([...new Set([tauri])][0].event of xs27) {}',
    'new WeakRef(tauri).deref().event ??= {};'
  ]) {
    assert.ok(writeProblemsOf(code).length > 0,
      'wrapped bridge receiver not flagged: ' + code);
  }
  // Redeclaration: any second declaration with a
  // value, any other value, let/const shadowing,
  // pattern/parameter/catch/import bindings, and any
  // __TAURI__ declaration. The pinned form alone is
  // green (controls below); a second pinned form is
  // not.
  for (const code of [
    'var tauri = {};',
    'var tauri = null;',
    'var tauri = foo27;',
    'var tauri = window.__TAURI__;',
    'let tauri = {};',
    'const tauri = {};',
    'let tauri;',
    '{ let tauri = {}; }',
    '{ var tauri = {}; }',
    'function g27() { var tauri = {}; }',
    'var x27 = 1, tauri = {};',
    'var tauri = {}, x27 = 1;',
    'var { tauri } = {};',
    'const [tauri] = [{}];',
    'var { x: tauri } = pair27;',
    'function tauri() {}',
    'class tauri {}',
    'function g27(tauri) {}',
    '((tauri) => {})();',
    '(tauri => {})();',
    'try {} catch (tauri) {}',
    'for (var tauri of xs27) {}',
    'for (const tauri of xs27) {}',
    'var __TAURI__ = {};',
    'let __TAURI__;',
    'var tauri = window.__TAURI__ || null;\n' +
      'var tauri = window.__TAURI__ || null;',
    'var tauri = window.__TAURI__ || null;\n' +
      'var tauri = {};',
    'var tauri = window.__TAURI__ || null, tauri = {};',
    'for (var tauri = {};;) {}',
    'for (let tauri;;) {}',
    'function g27({ tauri }) {}',
    '(({ tauri }) => {})();',
    'async function tauri() {}',
    'export var tauri = {};'
  ]) {
    assert.ok(writeProblemsOf(code).length > 0,
      'tauri redeclaration not flagged: ' + code);
  }
  // Green controls: the shipped declaration, the
  // no-op bare var tauri; (it does not clear the
  // value), generic receivers through the same
  // wrapping, the shipped window export, a bridge
  // read, and the documented dataflow boundary
  // (alias, callback extraction, Object.values).
  for (const code of [
    'var tauri = window.__TAURI__ || null;',
    'var tauri;',
    'var tauri = window.__TAURI__ || null;\nvar tauri;',
    'var x27, tauri;',
    'var tauri, x27 = 1;',
    'var foo27 = {};',
    'let foo27;',
    'function g27(foo27) {}',
    'var { foo27 } = {};',
    'var { tauri: foo27 } = {};',
    'window.MeeqatSettingsError = {};',
    'foo27.event = {};',
    'const x27 = tauri.event;',
    '[...new Set([foo27])][0].event = {};',
    '({ ...[foo27] })[0].event = {};',
    'foo27.valueOf().event = {};',
    '(() => foo27)().event = {};',
    'new WeakRef(foo27).deref().event = {};',
    'new Map([[0, foo27]]).values().next().value' +
      '.event = {};',
    'const t27 = tauri;\nt27.event = {};',
    'Object.values({ a: tauri })[0].event = {};',
    'Object.entries({ a: tauri })[0][1].event = {};',
    // Round 32: the pure identity map / constant
    // find spellings formerly pinned here are now
    // judged (see the round32 test); the general
    // callback boundary below stays green.
    '[tauri].map(mapper27)[0].event = {};',
    'function f27(a27) { a27.event = {}; }\nf27(tauri);',
    'tauri.valueOf.call(foo27).event = {};',
    '(() => foo27)`x27`.event = {};',
    '(async () => tauri)().event = {};',
    '(() => { const f27 = () => tauri; ' +
      'return foo27; })().event = {};',
    'new Map([[0, tauri]]).get(1).event = {};',
    '// var tauri = {}; is prose\nvar ok27 = 1;',
    'var prose27 = "var tauri = {} is prose";'
  ]) {
    assert.deepEqual(reflectProblemsOf(code), [],
      'legitimate spelling false-positive: ' + code);
    assert.deepEqual(bracketProblemsOf(code), [],
      'legitimate bracket false-positive: ' + code);
    assert.deepEqual(writeProblemsOf(code), [],
      'legitimate write false-positive: ' + code);
  }
  // End to end on copies of the real texts: both
  // shipped pages stay green with the literal
  // contracts (widget 16 / settings 23, listen
  // counts exact), and every named form inserted
  // inside the IIFE before init() fails
  // analyzeWindow in both windows without being
  // counted.
  const widgetFiles = loadedFiles('index.html');
  const settingsFiles = loadedFiles('settings.html');
  const insertBeforeInit = (files, name, insertion) =>
    files.map((f) => {
      if (f.name !== name) return f;
      assert.ok(f.text.includes('\n  init();'),
        name + ' init() call found for insertion');
      return { name: f.name,
        text: f.text.replace('\n  init();',
          '\n  ' + insertion + '\n  init();') };
    });
  const widgetBase = analyzeWindow('widget', widgetFiles,
    WIDGET_EXPECTED);
  assert.deepEqual(widgetBase.problems, [],
    'shipped widget page stays green');
  assert.equal(widgetBase.commands.size, 16,
    'widget contract still 16');
  assert.deepEqual(widgetBase.listenCounts,
    WIDGET_EXPECTED.listenCounts,
    'widget listen counts still exact');
  const settingsBase = analyzeWindow('settings',
    settingsFiles, SETTINGS_EXPECTED);
  assert.deepEqual(settingsBase.problems, [],
    'shipped settings page stays green');
  assert.equal(settingsBase.commands.size, 23,
    'settings contract still 23');
  assert.deepEqual(settingsBase.listenCounts,
    SETTINGS_EXPECTED.listenCounts,
    'settings listen counts still exact');
  for (const insertion of [
    'var tauri = {};',
    'var tauri = null;',
    'let tauri = {};',
    'var tauri = window.__TAURI__ || null;',
    '[...new Set([tauri])][0].event = {};',
    '({ ...[tauri] })[0].event = {};',
    'tauri.valueOf().event = {};',
    '(() => tauri)().event = {};',
    'new WeakRef(tauri).deref().event = {};',
    'new Map([[0, tauri]]).values().next().value' +
      '.event = {};'
  ]) {
    const widgetResult = analyzeWindow('widget',
      insertBeforeInit(widgetFiles, 'app.js', insertion),
      WIDGET_EXPECTED);
    assert.ok(widgetResult.problems.length > 0,
      'end-to-end app.js mutation caught: ' + insertion);
    assert.equal(widgetResult.commands.size, 16,
      'widget contract still 16 under mutation');
    assert.deepEqual(widgetResult.listenCounts,
      WIDGET_EXPECTED.listenCounts,
      'mutation is flagged, never counted');
    const settingsResult = analyzeWindow('settings',
      insertBeforeInit(settingsFiles, 'settings-app.js',
        insertion),
      SETTINGS_EXPECTED);
    assert.ok(settingsResult.problems.length > 0,
      'end-to-end settings-app.js mutation caught: ' +
      insertion);
    assert.equal(settingsResult.commands.size, 23,
      'settings contract still 23 under mutation');
    assert.deepEqual(settingsResult.listenCounts,
      SETTINGS_EXPECTED.listenCounts,
      'mutation is flagged, never counted');
  }
  // The declaration position pin: swapping the
  // pinned declaration after the invoke extraction
  // fails in both windows, and a redeclaration in a
  // shared file fails too.
  const pinnedPair = '  var tauri = window.__TAURI__ ' +
    '|| null;\n  var invoke = tauri && tauri.core ? ' +
    'tauri.core.invoke : null;';
  const swappedPair = '  var invoke = tauri && ' +
    'tauri.core ? tauri.core.invoke : null;\n' +
    '  var tauri = window.__TAURI__ || null;';
  for (const [windowName, files, mainName, expected] of [
    ['widget', widgetFiles, 'app.js', WIDGET_EXPECTED],
    ['settings', settingsFiles, 'settings-app.js',
      SETTINGS_EXPECTED]
  ]) {
    const swapped = files.map((f) => {
      if (f.name !== mainName) return f;
      assert.ok(f.text.includes(pinnedPair),
        mainName + ' pinned declaration pair found');
      return { name: f.name,
        text: f.text.replace(pinnedPair, swappedPair) };
    });
    assert.ok(analyzeWindow(windowName, swapped,
      expected).problems.length > 0,
      'moved tauri declaration caught: ' + mainName);
  }
  assert.ok(analyzeWindow('widget',
    widgetFiles.map((f) => f.name === 'logic.js'
      ? { name: f.name, text: f.text + '\nvar tauri = {};\n' }
      : f),
    WIDGET_EXPECTED).problems.length > 0,
    'shared-file redeclaration caught');
  // Green end to end: the no-op bare redeclaration
  // and generic wrapped writes before init() do not
  // trip the gate in either window.
  assert.deepEqual(analyzeWindow('widget',
    insertBeforeInit(widgetFiles, 'app.js',
      'var tauri;\n' +
      '  [...new Set([foo27])][0].event = {};\n' +
      '  window.MeeqatSettingsError = {};\n' +
      '  const x27 = tauri.event;'),
    WIDGET_EXPECTED).problems, [],
    'bare var tauri; and generic writes stay green ' +
    '(widget)');
  assert.deepEqual(analyzeWindow('settings',
    insertBeforeInit(settingsFiles, 'settings-app.js',
      'var tauri;\n' +
      '  [...new Set([foo27])][0].event = {};'),
    SETTINGS_EXPECTED).problems, [],
    'bare var tauri; and generic writes stay green ' +
    '(settings)');
});

test('round28 contract) method parameter shadowing and ' +
    'literal receiver extraction judged', () => {
  // بسيط 4: a method/setter/constructor parameter
  // named tauri shadowed the bridge local past the
  // round-27 declaration scan (const o28 =
  // { m28(tauri) {} } passed while function/arrow
  // parameters were caught), and literal receiver
  // extraction through [Symbol.iterator]() /
  // values().toArray() / method shorthand, the array
  // copy methods, Set union/intersection/difference,
  // iterator drop/take, a WeakMap literal key, a
  // literal function/class construction and a literal
  // getter/method returning the bridge replaced the
  // bridge member past every write scan. The
  // multiline import spelling rides along. Aliased
  // values (a variable holding the bridge, a literal
  // object or a class), callback extraction and
  // Object.values stay the documented dataflow
  // boundary, pinned green below.
  const problemsOf = (code) => {
    const scanned = scanJs(code);
    return [
      ...bridgeWriteProblems(scanned.code, scanned.blank),
      ...reflectKeyProblems(scanned.code, scanned.blank),
      ...bracketAccessProblems(scanned.code, scanned.blank),
      ...bridgeDestructureProblems(scanned.code,
        scanned.blank)
    ];
  };
  // Shadowing by a method/setter/constructor
  // parameter, every modifier spelling, object and
  // class, plus the multiline import binding.
  for (const code of [
    'const o28 = { m28(tauri) { return tauri; } };',
    'class C28 { m28(tauri) { return tauri; } }',
    'class C28 { constructor(tauri) {} }',
    'const o28 = { set x28(tauri) {} };',
    'class C28 { set x28(tauri) {} }',
    'class C28 { static m28(tauri) {} }',
    'class C28 { async m28(tauri) {} }',
    'class C28 { *m28(tauri) {} }',
    'class C28 { async *m28(tauri) {} }',
    'class C28 { #m28(tauri) {} }',
    'class C28 { static set x28(tauri) {} }',
    "const o28 = { 'm28'(tauri) {} };",
    "const o28 = { ['m28'](tauri) {} };",
    'const o28 = { [k28](tauri) {} };',
    'const o28 = { m28({ tauri }) {} };',
    'const o28 = { m28(...tauri) {} };',
    'const o28 = { m28(tauri = 1) {} };',
    'const o28 = { m28(__TAURI__) {} };',
    'foo28({ m28(tauri) {} });',
    'const o28 = { a28: { m28(tauri) {} } };',
    'function f28() { return { m28(tauri) {} }; }',
    'const C28 = class { m28(tauri) {} };',
    'import {\n  tauri\n} from "x28";',
    'import tauri\nfrom "x28";',
    'import {\n  foo28 as tauri\n} from "x28";',
    'import {\n  __TAURI__\n} from "x28";',
    'import { "x28" as tauri } from "y28";'
  ]) {
    assert.ok(problemsOf(code).length > 0,
      'method parameter shadowing not flagged: ' + code);
  }
  // Literal receiver extraction in every member-write
  // position: assignment, delete, __proto__, ++/--,
  // destructuring target, for-of target, Reflect/
  // Object target, computed access and destructuring
  // from the receiver.
  const receivers = [
    '[tauri][Symbol.iterator]().next().value',
    '[...[tauri][Symbol.iterator]()][0]',
    'Array.from([tauri][Symbol.iterator]())[0]',
    '[tauri].values().toArray()[0]',
    '[tauri].values().drop(0).next().value',
    '[tauri].values().take(1).next().value',
    'new Set([tauri]).values().toArray()[0]',
    '({ m28() { return tauri; } }).m28()',
    '({ get a28() { return tauri; } }).a28',
    '[tauri].toReversed()[0]',
    '[tauri].reverse()[0]',
    '[tauri].toSorted()[0]',
    '[tauri].sort()[0]',
    '[tauri].toSpliced(0, 0)[0]',
    '[foo28].with(0, tauri)[0]',
    '[foo28].fill(tauri)[0]',
    '[tauri, foo28].copyWithin(1, 0)[1]',
    '[tauri].splice(0)[0]',
    '[foo28, tauri].slice(1)[0]',
    'new Set([tauri]).union(new Set())' +
      '.values().next().value',
    'new Set([tauri]).intersection(new Set([tauri]))' +
      '.values().next().value',
    'new Set([tauri]).difference(new Set())' +
      '.values().next().value',
    'new Set([tauri]).symmetricDifference(new Set())' +
      '.values().next().value',
    'new WeakMap([[tauri.event, tauri]]).get(tauri.event)',
    'new WeakMap().set(tauri.event, tauri).get(tauri.event)',
    'new (function () { return tauri; })()',
    'new function () { return tauri; }()',
    'new (class { constructor() { return tauri; } })()',
    'new class { constructor() { return tauri; } }()',
    'Reflect.construct(function () { return tauri; }, [])',
    'Reflect.construct(' +
      'class { constructor() { return tauri; } }, [])',
    '({ [Symbol.iterator]() ' +
      '{ return [tauri][Symbol.iterator](); } })' +
      '[Symbol.iterator]().next().value'
  ];
  for (const receiver of receivers) {
    for (const code of [
      receiver + '.event = {};',
      'delete ' + receiver + '.event;',
      receiver + '.__proto__ = {};',
      receiver + '.event++;',
      '++' + receiver + '.event;',
      '[' + receiver + '.event] = pair28;',
      'for (' + receiver + '.event of xs28) {}',
      "Reflect.get(" + receiver + ", 'event');",
      "Object.defineProperty(" + receiver +
        ", 'event', {});",
      receiver + ".event['once'];",
      'const { event } = ' + receiver + ';',
      receiver + '.event ??= {};'
    ]) {
      assert.ok(problemsOf(code).length > 0,
        'literal receiver extraction not flagged: ' + code);
    }
  }
  // Class/function declarations read by their declared
  // name, literal this/private/field members, and a
  // Reflect callee extracted the same way.
  for (const code of [
    'class C28 { m28() { return tauri; } } ' +
      'new C28().m28().event = {};',
    'class C28 { get a28() { return tauri; } } ' +
      'new C28().a28.event = {};',
    'class C28 { static m28() { return tauri; } } ' +
      'C28.m28().event = {};',
    'class C28 { static get a28() { return tauri; } } ' +
      'C28.a28.event = {};',
    'new (class { m28() { return tauri; } })()' +
      '.m28().event = {};',
    '(class { static m28() { return tauri; } })' +
      '.m28().event = {};',
    '({ *m28() { yield tauri; } }).m28()' +
      '.next().value.event = {};',
    "({ 'm28'() { return tauri; } }).m28().event = {};",
    "({ ['m28']() { return tauri; } }).m28().event = {};",
    '({ a28: tauri, m28() { return this.a28; } })' +
      '.m28().event = {};',
    '({ a28: tauri, get b28() { return this.a28; } })' +
      '.b28.event = {};',
    'class C28 { #m28() { return tauri; } ' +
      'm28() { return this.#m28(); } } ' +
      'new C28().m28().event = {};',
    'class C28 { x28 = tauri; } new C28().x28.event = {};',
    'class C28 { static x28 = tauri; } ' +
      'C28.x28.event = {};',
    'function f28() { return tauri; } f28().event = {};',
    'class C28 extends Set {} ' +
      'new C28([tauri]).values().next().value.event = {};',
    '({ m28() { return Reflect; } }).m28()' +
      ".get(tauri.event, 'once');",
    '[Reflect].toReversed()[0]' +
      ".get(tauri.event, 'once');",
    'new WeakMap([[foo28, Reflect]]).get(foo28)' +
      ".get(tauri.event, 'once');",
    '[...[Reflect][Symbol.iterator]()][0]' +
      ".get(tauri.event, 'once');"
  ]) {
    assert.ok(problemsOf(code).length > 0,
      'literal declaration extraction not flagged: ' + code);
  }
  // For-of/for-await binder over a literal iterable
  // holding the bridge or a member of it, then a
  // member write on the bound name in every
  // member-write position (the audit's
  // for (const x28 of [tauri]) x28.event = {}).
  for (const code of [
    'for (const x28 of [tauri]) x28.event = {};',
    'for (let x28 of [tauri]) { x28.event = {}; }',
    'for (var x28 of [tauri]) x28.event = {};',
    'for (const x28 of [tauri.event]) x28.extra = {};',
    'for (const x28 of [tauri.core]) x28.extra = {};',
    'for (const x28 of [window.__TAURI__]) ' +
      'x28.event = {};',
    'for (const x28 of [window.__TAURI__.event]) ' +
      'x28.extra = {};',
    'for (const x28 of [globalThis.__TAURI__]) ' +
      'x28.event = {};',
    'for (const x28 of [__TAURI__]) x28.event = {};',
    'for await (const x28 of [tauri]) x28.event = {};',
    'for (const x28 of [foo28, tauri]) x28.event = {};',
    'for (const x28 of new Set([tauri])) ' +
      'x28.event = {};',
    'for (const x28 of [tauri].values()) ' +
      'x28.event = {};',
    'for (const x28 of [...[tauri]]) x28.event = {};',
    'for (const x28 of new Map([[0, tauri]])' +
      '.values()) x28.event = {};',
    'for (const x28 of (function* () { yield tauri; })())' +
      ' x28.event = {};',
    'for await (const x28 of ' +
      '(async function* () { yield tauri; })()) ' +
      'x28.event = {};',
    'for await (const x28 of ' +
      '({ [Symbol.asyncIterator]() { ' +
      'return (async function* () { yield tauri; })(); ' +
      '} })) x28.event = {};',
    'for (x28 of [tauri]) x28.event = {};',
    'for (const [x28] of [[tauri]]) x28.event = {};',
    'for ([x28] of [[tauri]]) x28.event = {};',
    'for (const [x28] of new Map([[tauri, 1]])) ' +
      'x28.event = {};',
    'for (const [, x28] of new Map([[0, tauri]])) ' +
      'x28.event = {};',
    'for (const { event: x28 } of [tauri]) ' +
      'x28.extra = {};',
    'for (const { a28: x28 } of [{ a28: tauri }]) ' +
      'x28.event = {};',
    'for (const [x28 = tauri] of [[]]) x28.event = {};',
    'for (const of of [tauri]) of.event = {};',
    // Every member-write position on the bound name.
    'for (const x28 of [tauri]) x28.event ??= {};',
    'for (const x28 of [tauri]) x28.event += {};',
    "for (const x28 of [tauri]) x28['event'] = {};",
    "for (const x28 of [tauri]) x28['ev' + 'ent'] = {};",
    'for (const x28 of [tauri]) (x28).event = {};',
    'for (const x28 of [tauri]) [x28][0].event = {};',
    'for (const x28 of [tauri]) delete x28.event;',
    "for (const x28 of [tauri]) delete x28['event'];",
    'for (const x28 of [tauri]) x28.__proto__ = {};',
    "for (const x28 of [tauri]) x28['__proto__'] = {};",
    'for (const x28 of [tauri]) x28.event++;',
    'for (const x28 of [tauri]) ++x28.event;',
    'for (const x28 of [tauri]) [x28.event] = pair28;',
    'for (const x28 of [tauri]) ' +
      '({ y28: x28.event } = pair28);',
    'for (const x28 of [tauri]) ' +
      'for (x28.event of xs28) {}',
    'for (const x28 of [tauri]) ' +
      '{ (() => { x28.event = {}; })(); }',
    'for (const x28 of [tauri]) ' +
      'if (foo28) bar28(); else x28.event = {};',
    'for (const x28 of [tauri]) ' +
      'for (const y28 of xs28) x28.event = {};',
    // var / a bare target keep the last value after
    // the loop, so a later member write still lands
    // on the bridge.
    'for (var x28 of [tauri]) {}\nx28.event = {};',
    'for (x28 of [tauri]) {}\nx28.event = {};',
    // Wrapped iterable/element, nested destructuring
    // and non-block loop bodies bind the same way.
    'for (const x28 of ([tauri])) x28.event = {};',
    'for (const x28 of (0, [tauri])) x28.event = {};',
    'for (const x28 of foo28 ? [tauri] : []) ' +
      'x28.event = {};',
    'for (const x28 of [(tauri)]) x28.event = {};',
    'for (const x28 of [[tauri][0]]) x28.event = {};',
    'for (const x28 of [{ a28: tauri }.a28]) ' +
      'x28.event = {};',
    'for (const x28 of [(() => tauri)()]) ' +
      'x28.event = {};',
    'for (const [[x28]] of [[[tauri]]]) x28.event = {};',
    'for (const { a28: { b28: x28 } } of ' +
      '[{ a28: { b28: tauri } }]) x28.event = {};',
    "for (const { ['event']: x28 } of [tauri]) " +
      'x28.extra = {};',
    'for (const [x28, ...rest28] of [[tauri, foo28]]) ' +
      'x28.event = {};',
    'for (const x$28 of [tauri]) x$28.event = {};',
    'for (const x28 of [tauri]) ' +
      'do x28.event = {}; while (false);',
    'for (const x28 of [tauri]) ' +
      'try { x28.event = {}; } catch (e28) {}',
    'for (const x28 of [tauri]) ' +
      'switch (foo28) { default: x28.event = {}; }',
    'for (const x28 of [tauri]) x28.event.extra = {};',
    'for (const x28 of [tauri]) delete x28.event.extra;'
  ]) {
    assert.ok(problemsOf(code).length > 0,
      'for-of bound bridge write not flagged: ' + code);
  }
  // Green controls: generic receivers through the
  // same forms, a method named tauri (a property
  // name, not a binding), control headers, a generic
  // multiline import, and the documented dataflow
  // boundary (alias through a variable, callback
  // extraction, Object.values).
  for (const code of [
    'var tauri = window.__TAURI__ || null;',
    'var tauri;',
    'const o28 = { m28(foo28) { return foo28; } };',
    'class C28 { m28(foo28) {} }',
    'class C28 { constructor(foo28) {} }',
    'const o28 = { set x28(foo28) {} };',
    'const o28 = { tauri(foo28) { return foo28; } };',
    'class C28 { tauri(foo28) {} }',
    'if (tauri) {}',
    'while (tauri) { break; }',
    'foo28(tauri);',
    'import {\n  foo28\n} from "x28";',
    'import foo28 from "x28";\ntauri.event;',
    'import "x28";\ntauri.event;',
    '[...[foo28][Symbol.iterator]()][0].event = {};',
    '[foo28].values().toArray()[0].event = {};',
    '({ m28() { return foo28; } }).m28().event = {};',
    '({ get a28() { return foo28; } }).a28.event = {};',
    'class C28 { m28() { return foo28; } } ' +
      'new C28().m28().event = {};',
    '[foo28].toReversed()[0].event = {};',
    '[tauri, foo28].toReversed()[0].event = {};',
    '[tauri].with(0, foo28)[0].event = {};',
    '[tauri].fill(foo28)[0].event = {};',
    'new Set([foo28]).union(new Set())' +
      '.values().next().value.event = {};',
    'new Set([tauri]).intersection(new Set([foo28]))' +
      '.values().next();',
    'new Set([tauri]).difference(new Set([tauri]))' +
      '.values().next();',
    'new WeakMap([[foo28, foo28]]).get(foo28).event = {};',
    'new WeakMap([[foo28, tauri]]).get(bar28);',
    'new (function () { return foo28; })().event = {};',
    'new (class { constructor() { return foo28; } })()' +
      '.event = {};',
    'Reflect.construct(function () { return foo28; }, [])' +
      '.event = {};',
    'const t28 = tauri;\nt28.event = {};',
    'const o28 = { m28() { return tauri; } };\n' +
      'o28.m28().event = {};',
    'const C28 = class { m28() { return tauri; } };\n' +
      'new C28().m28().event = {};',
    'Object.values({ a: tauri })[0].event = {};',
    // Round 32: pure identity map is now judged.
    '[tauri].map(mapper28)[0].event = {};',
    'function f28(a28) { a28.event = {}; }\nf28(tauri);',
    '({ async m28() { return tauri; } }).m28().event = {};',
    'window.MeeqatSettingsError = {};',
    'foo28.event = {};',
    'const x28 = tauri.event;',
    // For-of controls: no bridge in the literal, a
    // bound name only read or rebound, the name
    // reused after a let/const loop, for-in keys,
    // and the documented alias dataflow boundary
    // (an outside variable holding the iterable or
    // the bridge, an alias of the bound name).
    'for (const x28 of [foo28]) x28.event = {};',
    'for (const x28 of [foo28, bar28]) x28.event = {};',
    'for (const [x28] of [[foo28]]) x28.event = {};',
    'for (const { event: x28 } of [foo28]) ' +
      'x28.extra = {};',
    'for (const x28 of [tauri]) x28.event;',
    'for (const x28 of [tauri]) { const y28 = x28.event; }',
    'for (let x28 of [tauri]) x28 = {};',
    'for (const x28 of [tauri]) x28.event;\n' +
      'const x28 = {};\nx28.event = {};',
    'for (const x28 in tauri) x28.event = {};',
    'const xs28 = [tauri];\n' +
      'for (const x28 of xs28) x28.event = {};',
    'const t28 = tauri;\n' +
      'for (const x28 of [t28]) x28.event = {};',
    'for (const x28 of [tauri]) ' +
      '{ const t28 = x28; t28.event = {}; }',
    // An async iterator reaches only for-await: a
    // plain for-of over it throws before the body,
    // and next().value is a promise, not the bridge.
    'for (const x28 of ' +
      '(async function* () { yield tauri; })()) ' +
      'x28.event = {};',
    '(async function* () { yield tauri; })()' +
      '.next().value.event = {};',
    // The same name in a later generic loop, and a
    // write before the bridge loop, are outside the
    // bound range.
    'for (const x28 of [tauri]) x28.event;\n' +
      'for (const x28 of [foo28]) x28.event = {};',
    'const x28 = {};\nx28.event = {};\n' +
      'for (const y28 of [tauri]) y28.event;'
  ]) {
    assert.deepEqual(problemsOf(code), [],
      'legitimate spelling false-positive: ' + code);
  }
  // End to end on copies of the real texts: both
  // shipped pages stay green with the literal
  // contracts (widget 16 / settings 23, listen
  // counts exact), and every named form inserted
  // inside the IIFE before init() fails
  // analyzeWindow in both windows without being
  // counted.
  const widgetFiles = loadedFiles('index.html');
  const settingsFiles = loadedFiles('settings.html');
  const insertBeforeInit = (files, name, insertion) =>
    files.map((f) => {
      if (f.name !== name) return f;
      assert.ok(f.text.includes('\n  init();'),
        name + ' init() call found for insertion');
      return { name: f.name,
        text: f.text.replace('\n  init();',
          '\n  ' + insertion + '\n  init();') };
    });
  const widgetBase = analyzeWindow('widget', widgetFiles,
    WIDGET_EXPECTED);
  assert.deepEqual(widgetBase.problems, [],
    'shipped widget page stays green');
  assert.equal(widgetBase.commands.size, 16,
    'widget contract still 16');
  assert.deepEqual(widgetBase.listenCounts,
    WIDGET_EXPECTED.listenCounts,
    'widget listen counts still exact');
  const settingsBase = analyzeWindow('settings',
    settingsFiles, SETTINGS_EXPECTED);
  assert.deepEqual(settingsBase.problems, [],
    'shipped settings page stays green');
  assert.equal(settingsBase.commands.size, 23,
    'settings contract still 23');
  assert.deepEqual(settingsBase.listenCounts,
    SETTINGS_EXPECTED.listenCounts,
    'settings listen counts still exact');
  for (const insertion of [
    'const o28 = { m28(tauri) { return tauri; } };',
    'class C28 { constructor(tauri) {} }',
    'const o28 = { set x28(tauri) {} };',
    '[...[tauri][Symbol.iterator]()][0].event = {};',
    '[tauri].values().toArray()[0].event = {};',
    '({ m28() { return tauri; } }).m28().event = {};',
    '({ get a28() { return tauri; } }).a28.event = {};',
    '[tauri].toReversed()[0].event = {};',
    '[tauri].reverse()[0].event = {};',
    '[foo28].with(0, tauri)[0].event = {};',
    'new Set([tauri]).union(new Set())' +
      '.values().next().value.event = {};',
    'new WeakMap([[tauri.event, tauri]])' +
      '.get(tauri.event).event = {};',
    'new (function () { return tauri; })().event = {};',
    'class C28 { m28() { return tauri; } } ' +
      'new C28().m28().event = {};',
    'for (const x28 of [tauri]) x28.event = {};',
    'for (var x28 of [window.__TAURI__]) ' +
      '{ x28.event = {}; }',
    'for (const [x28] of [[tauri.event]]) ' +
      'x28.extra = {};'
  ]) {
    const widgetResult = analyzeWindow('widget',
      insertBeforeInit(widgetFiles, 'app.js', insertion),
      WIDGET_EXPECTED);
    assert.ok(widgetResult.problems.length > 0,
      'end-to-end app.js mutation caught: ' + insertion);
    assert.equal(widgetResult.commands.size, 16,
      'widget contract still 16 under mutation');
    assert.deepEqual(widgetResult.listenCounts,
      WIDGET_EXPECTED.listenCounts,
      'mutation is flagged, never counted');
    const settingsResult = analyzeWindow('settings',
      insertBeforeInit(settingsFiles, 'settings-app.js',
        insertion),
      SETTINGS_EXPECTED);
    assert.ok(settingsResult.problems.length > 0,
      'end-to-end settings-app.js mutation caught: ' +
      insertion);
    assert.equal(settingsResult.commands.size, 23,
      'settings contract still 23 under mutation');
    assert.deepEqual(settingsResult.listenCounts,
      SETTINGS_EXPECTED.listenCounts,
      'mutation is flagged, never counted');
  }
  // The multiline import binding appended to either
  // main file fails both windows.
  for (const [windowName, files, mainName, expected] of [
    ['widget', widgetFiles, 'app.js', WIDGET_EXPECTED],
    ['settings', settingsFiles, 'settings-app.js',
      SETTINGS_EXPECTED]
  ]) {
    const mutated = files.map((f) => f.name === mainName
      ? { name: f.name,
          text: f.text + '\nimport {\n  tauri\n} from "x28";\n' }
      : f);
    assert.ok(analyzeWindow(windowName, mutated,
      expected).problems.length > 0,
      'multiline import caught: ' + mainName);
  }
  // Green end to end: generic literal forms and the
  // alias dataflow boundary before init() do not
  // trip the gate in either window.
  assert.deepEqual(analyzeWindow('widget',
    insertBeforeInit(widgetFiles, 'app.js',
      'const o28 = { m28(foo28) { return foo28; } };\n' +
      '  [foo28].toReversed()[0].event = {};\n' +
      '  const t28 = tauri;\n' +
      '  t28.event = {};\n' +
      '  for (const x28 of [foo28]) x28.event = {};\n' +
      '  for (const y28 of [tauri]) y28.event;'),
    WIDGET_EXPECTED).problems, [],
    'generic forms and alias boundary stay green (widget)');
  assert.deepEqual(analyzeWindow('settings',
    insertBeforeInit(settingsFiles, 'settings-app.js',
      'const o28 = { m28(foo28) { return foo28; } };\n' +
      '  [foo28].values().toArray()[0].event = {};\n' +
      '  for (const x28 of [foo28]) x28.event = {};\n' +
      '  for (const y28 of [tauri]) y28.event;'),
    SETTINGS_EXPECTED).problems, [],
    'generic forms stay green (settings)');
});

test('round29 contract) prototype/async/Iterator, ' +
    'destructuring binding, literal extraction, ' +
    'expression-name shadowing judged', () => {
  // بسيط 4/5 + بقايا موثقة: replacing the bridge
  // member through a literal prototype identity, an
  // awaited async identity, Iterator.from, literal
  // destructuring binding (array/default/assignment/
  // parameter/catch/rest/member loop target),
  // adjacent literal extraction ([Symbol.iterator]
  // function property, Reflect.get, defineProperty
  // (s), getOwnPropertyDescriptor(s),
  // getPrototypeOf) and expression-name shadowing
  // all passed analyzeWindow with [] in both
  // windows. Shadowing only on the child
  // (Object.create(tauri).event = {} and siblings),
  // an alias through a variable, the documented
  // Object.create descriptor-map boundary, an
  // unawaited async identity and generic receivers
  // stay green, pinned below.
  const problemsOf = (code) => {
    const scanned = scanJs(code);
    return [
      ...bridgeWriteProblems(scanned.code, scanned.blank),
      ...reflectKeyProblems(scanned.code, scanned.blank),
      ...bracketAccessProblems(scanned.code, scanned.blank),
      ...bridgeDestructureProblems(scanned.code,
        scanned.blank)
    ];
  };
  for (const code of [
    // 1) Literal prototype / awaited async /
    // Iterator.from identity.
    'Object.create({ m29() { return tauri; } })' +
      '.m29().event = {};',
    'Object.setPrototypeOf({}, ' +
      '{ m29() { return tauri; } }).m29().event = {};',
    'class C29 {} C29.prototype.m29 = ' +
      'function () { return tauri; }; ' +
      'new C29().m29().event = {};',
    'function C29() {} C29.prototype.m29 = ' +
      'function () { return tauri; }; ' +
      'new C29().m29().event = {};',
    'class C29 {} C29.prototype = ' +
      '{ m29() { return tauri; } }; ' +
      'new C29().m29().event = {};',
    'Object.create({ get a29() { return tauri; } })' +
      '.a29.event = {};',
    'Object.create({ a29: tauri }).a29.event = {};',
    '({ __proto__: { m29() { return tauri; } } })' +
      '.m29().event = {};',
    '(async () => { (await Array.fromAsync([tauri]))' +
      '[0].event = {}; })();',
    '(async () => { (await ({ async m29() ' +
      '{ return tauri; } }).m29()).event = {}; })();',
    '(async () => { (await (async () => tauri)())' +
      '.event = {}; })();',
    '(async () => { (await Promise.resolve(tauri))' +
      '.event = {}; })();',
    'for (const x29 of Iterator.from([tauri])) ' +
      'x29.event = {};',
    'Iterator.from([tauri]).next().value.event = {};',
    'Iterator.from([tauri]).toArray()[0].event = {};',
    '[...Iterator.from([tauri])][0].event = {};',
    // 2) Literal destructuring binding.
    'const [x29] = [tauri]; x29.event = {};',
    'const [[x29]] = [[tauri]]; x29.event = {};',
    'const [, x29] = [foo29, tauri]; x29.event = {};',
    'const [foo29, x29] = [bar29, tauri]; ' +
      'x29.event = {};',
    'const [x29] = new Set([tauri]); x29.event = {};',
    'const [x29] = Iterator.from([tauri]); ' +
      'x29.event = {};',
    'const [x29 = tauri] = []; x29.event = {};',
    'const { a29: x29 = tauri } = {}; x29.event = {};',
    'let x29; [x29] = [tauri]; x29.event = {};',
    'function f29([x29] = [tauri]) ' +
      '{ x29.event = {}; } f29();',
    'const o29 = { m29([x29] = [tauri]) ' +
      '{ x29.event = {}; } }; o29.m29();',
    'class C29 { m29([x29] = [tauri]) ' +
      '{ x29.event = {}; } }',
    '(([x29] = [tauri]) => { x29.event = {}; })();',
    'try { throw [tauri]; } catch ([x29]) ' +
      '{ x29.event = {}; }',
    'try { throw { a29: tauri }; } ' +
      'catch ({ a29: x29 }) { x29.event = {}; }',
    'const [x29] = [[tauri]]; x29[0].event = {};',
    'var [x29] = [tauri]; x29.event = {};',
    'const [x29] = [window.__TAURI__]; ' +
      'x29.event = {};',
    'const [x29] = [tauri]; delete x29.event;',
    'const [x29] = [tauri]; ' +
      'Object.assign(x29, { event: {} });',
    'const [x29] = [tauri]; x29.__proto__ = {};',
    'const [x29] = [tauri]; x29.event++;',
    // 3) Adjacent literal extraction.
    '({ [Symbol.iterator]: function* () ' +
      '{ yield tauri; } })[Symbol.iterator]()' +
      '.next().value.event = {};',
    'for (const x29 of ({ [Symbol.iterator]: ' +
      'function* () { yield tauri; } })) ' +
      'x29.event = {};',
    "Reflect.get({ a29: tauri }, 'a29').event = {};",
    'Reflect.get([tauri], 0).event = {};',
    "Object.defineProperty({}, 'a29', " +
      '{ value: tauri }).a29.event = {};',
    'Object.defineProperties({}, ' +
      '{ a29: { value: tauri } }).a29.event = {};',
    "Object.getOwnPropertyDescriptor({ a29: tauri }, " +
      "'a29').value.event = {};",
    'Object.getOwnPropertyDescriptors({ a29: tauri })' +
      '.a29.value.event = {};',
    "Reflect.getOwnPropertyDescriptor({ a29: tauri }, " +
      "'a29').value.event = {};",
    "Object.defineProperty({}, 'a29', " +
      '{ get() { return tauri; } }).a29.event = {};',
    'Object.getPrototypeOf({ __proto__: tauri })' +
      '.event = {};',
    'Reflect.getPrototypeOf({ __proto__: tauri })' +
      '.event = {};',
    'Object.getPrototypeOf(' +
      'Object.setPrototypeOf({}, tauri)).event = {};',
    'Object.getPrototypeOf(Object.create(tauri))' +
      '.event = {};',
    // 4) Expression-name shadowing.
    '(function tauri() { return tauri; });',
    '(class tauri {});',
    'const f29 = function tauri() {};',
    'const C29 = class tauri {};',
    'const f29 = async function tauri() {};',
    'const f29 = function* tauri() {};',
    'const C29 = class __TAURI__ {};',
    // 5) Documented residues: rest binding, member
    // loop target, Object.assign on the binder
    // (Reflect.set on it stays caught).
    'const [...x29] = [tauri]; x29[0].event = {};',
    'for (const [...x29] of [[tauri]]) ' +
      'x29[0].event = {};',
    'const [foo29, ...x29] = [bar29, tauri]; ' +
      'x29[0].event = {};',
    'for (o29.x29 of [tauri]) o29.x29.event = {};',
    'for (o29.x29 of [tauri]) ' +
      'Object.assign(o29.x29, { event: {} });',
    'for (const x29 of [tauri]) ' +
      'Object.assign(x29, { event: {} });',
    'for (const x29 of [tauri]) ' +
      "Reflect.set(x29, 'event', {});",
    'const [...x29] = [tauri]; ' +
      'Object.assign(x29[0], { event: {} });',
    // Adjacent literal siblings of the same forms.
    'try { throw tauri; } catch (x29) ' +
      '{ x29.event = {}; }',
    'function f29(x29 = tauri) { x29.event = {}; } ' +
      'f29();',
    'function f29([x29 = tauri]) { x29.event = {}; } ' +
      'f29([]);',
    '[o29.x29] = [tauri]; o29.x29.event = {};',
    'Object.getPrototypeOf(' +
      'new (class { m29() { return tauri; } })())' +
      '.m29().event = {};',
    'class C29 {} Object.defineProperty(C29.prototype, ' +
      "'m29', { value: function () { return tauri; } }); " +
      'new C29().m29().event = {};'
  ]) {
    assert.ok(problemsOf(code).length > 0,
      'round29 bridge write not flagged: ' + code);
  }
  for (const code of [
    // Shadowing on the child only, alias dataflow,
    // and the documented create-descriptor boundary.
    'Object.create(tauri).event = {};',
    'Object.setPrototypeOf({}, tauri).event = {};',
    '({ __proto__: tauri }).event = {};',
    'const t29 = tauri; t29.event = {};',
    'Object.create(null, { a29: { value: tauri } })' +
      '.a29.event = {};',
    'const xs29 = [tauri]; const [x29] = xs29; ' +
      'x29.event = {};',
    'const x29 = [tauri]; x29[0].event = {};',
    // Generic prototype / async / Iterator forms,
    // and the unawaited async identity.
    'Object.create({ m29() { return foo29; } })' +
      '.m29().event = {};',
    'Object.setPrototypeOf({}, ' +
      '{ m29() { return foo29; } }).m29().event = {};',
    'class C29 {} C29.prototype.m29 = ' +
      'function () { return foo29; }; ' +
      'new C29().m29().event = {};',
    '({ async m29() { return tauri; } })' +
      '.m29().event = {};',
    'Array.fromAsync([tauri])[0].event = {};',
    '(async () => tauri)().event = {};',
    '(async () => { (await Array.fromAsync([foo29]))' +
      '[0].event = {}; })();',
    'for (const x29 of Iterator.from([foo29])) ' +
      'x29.event = {};',
    'Iterator.from([foo29]).next().value.event = {};',
    // Generic destructuring, and a definite value
    // that never takes the bridge default.
    'const [x29] = [foo29]; x29.event = {};',
    'const [x29 = foo29] = []; x29.event = {};',
    'const { a29: x29 = foo29 } = {}; x29.event = {};',
    'let x29; [x29] = [foo29]; x29.event = {};',
    'function f29([x29] = [foo29]) ' +
      '{ x29.event = {}; } f29();',
    'try { throw [foo29]; } catch ([x29]) ' +
      '{ x29.event = {}; }',
    'const [x29 = tauri] = [foo29]; x29.event = {};',
    'const { a29: x29 = tauri } = { a29: foo29 }; ' +
      'x29.event = {};',
    '{ const [x29] = [tauri]; x29.event; }\n' +
      'const x29 = {}; x29.event = {};',
    // Generic literal extraction.
    '({ [Symbol.iterator]: function* () ' +
      '{ yield foo29; } })[Symbol.iterator]()' +
      '.next().value.event = {};',
    "Reflect.get({ a29: foo29 }, 'a29').event = {};",
    'Reflect.get([foo29], 0).event = {};',
    "Object.defineProperty({}, 'a29', " +
      '{ value: foo29 }).a29.event = {};',
    "Object.getOwnPropertyDescriptor({ a29: foo29 }, " +
      "'a29').value.event = {};",
    'Object.getPrototypeOf({ __proto__: foo29 })' +
      '.event = {};',
    // Generic expression names; a method named
    // tauri is a property name, not a binding.
    '(function foo29() {});',
    'const C29 = class foo29 {};',
    'const o29 = { tauri(foo29) {} };',
    'class C29 { tauri(foo29) {} }',
    // Rest/member/assign controls: generic literal,
    // rebinding the element/member itself, a bound
    // name only read, and the shipped forms.
    'const [...x29] = [tauri]; x29[0] = {};',
    'const [...x29] = [foo29]; x29[0].event = {};',
    'for (const [...x29] of [[foo29]]) ' +
      'x29[0].event = {};',
    'for (o29.x29 of [foo29]) o29.x29.event = {};',
    'for (o29.x29 of [tauri]) o29.x29 = {};',
    'for (const x29 of [foo29]) ' +
      'Object.assign(x29, { event: {} });',
    'for (const x29 of [tauri]) x29.event;',
    'Object.assign(foo29, { event: {} });',
    'window.MeeqatSettingsError = {};',
    'foo29.event = {};',
    'const x29 = tauri.event;'
  ]) {
    assert.deepEqual(problemsOf(code), [],
      'legitimate spelling false-positive: ' + code);
  }
  // End to end on copies of the real texts: both
  // shipped pages stay green with the literal
  // contracts (widget 16 / settings 23, listen
  // counts exact), and every named family inserted
  // inside the IIFE before init() fails
  // analyzeWindow in both windows without being
  // counted.
  const widgetFiles = loadedFiles('index.html');
  const settingsFiles = loadedFiles('settings.html');
  const insertBeforeInit = (files, name, insertion) =>
    files.map((f) => {
      if (f.name !== name) return f;
      assert.ok(f.text.includes('\n  init();'),
        name + ' init() call found for insertion');
      return { name: f.name,
        text: f.text.replace('\n  init();',
          '\n  ' + insertion + '\n  init();') };
    });
  const widgetBase = analyzeWindow('widget', widgetFiles,
    WIDGET_EXPECTED);
  assert.deepEqual(widgetBase.problems, [],
    'shipped widget page stays green');
  assert.equal(widgetBase.commands.size, 16,
    'widget contract still 16');
  assert.deepEqual(widgetBase.listenCounts,
    WIDGET_EXPECTED.listenCounts,
    'widget listen counts still exact');
  const settingsBase = analyzeWindow('settings',
    settingsFiles, SETTINGS_EXPECTED);
  assert.deepEqual(settingsBase.problems, [],
    'shipped settings page stays green');
  assert.equal(settingsBase.commands.size, 23,
    'settings contract still 23');
  assert.deepEqual(settingsBase.listenCounts,
    SETTINGS_EXPECTED.listenCounts,
    'settings listen counts still exact');
  for (const insertion of [
    'Object.create({ m29() { return tauri; } })' +
      '.m29().event = {};',
    'Object.setPrototypeOf({}, ' +
      '{ m29() { return tauri; } }).m29().event = {};',
    'class C29 {} C29.prototype.m29 = ' +
      'function () { return tauri; }; ' +
      'new C29().m29().event = {};',
    '(async () => { (await Array.fromAsync([tauri]))' +
      '[0].event = {}; })();',
    '(async () => { (await ({ async m29() ' +
      '{ return tauri; } }).m29()).event = {}; })();',
    'for (const x29 of Iterator.from([tauri])) ' +
      'x29.event = {};',
    'const [x29] = [tauri]; x29.event = {};',
    'const [x29 = tauri] = []; x29.event = {};',
    'const { a29: x29 = tauri } = {}; x29.event = {};',
    'let x29; [x29] = [tauri]; x29.event = {};',
    'function f29([x29] = [tauri]) ' +
      '{ x29.event = {}; } f29();',
    'const o29 = { m29([x29] = [tauri]) ' +
      '{ x29.event = {}; } }; o29.m29();',
    'try { throw [tauri]; } catch ([x29]) ' +
      '{ x29.event = {}; }',
    'try { throw { a29: tauri }; } ' +
      'catch ({ a29: x29 }) { x29.event = {}; }',
    '({ [Symbol.iterator]: function* () ' +
      '{ yield tauri; } })[Symbol.iterator]()' +
      '.next().value.event = {};',
    "Reflect.get({ a29: tauri }, 'a29').event = {};",
    'Reflect.get([tauri], 0).event = {};',
    "Object.defineProperty({}, 'a29', " +
      '{ value: tauri }).a29.event = {};',
    'Object.defineProperties({}, ' +
      '{ a29: { value: tauri } }).a29.event = {};',
    "Object.getOwnPropertyDescriptor({ a29: tauri }, " +
      "'a29').value.event = {};",
    'Object.getPrototypeOf({ __proto__: tauri })' +
      '.event = {};',
    'Reflect.getPrototypeOf({ __proto__: tauri })' +
      '.event = {};',
    'Object.getPrototypeOf(' +
      'Object.setPrototypeOf({}, tauri)).event = {};',
    '(function tauri() { return tauri; });',
    '(class tauri {});',
    'const f29 = function tauri() {};',
    'const C29 = class tauri {};',
    'const [...x29] = [tauri]; x29[0].event = {};',
    'for (const [...x29] of [[tauri]]) ' +
      'x29[0].event = {};',
    'for (o29.x29 of [tauri]) o29.x29.event = {};',
    'for (const x29 of [tauri]) ' +
      'Object.assign(x29, { event: {} });'
  ]) {
    const widgetResult = analyzeWindow('widget',
      insertBeforeInit(widgetFiles, 'app.js', insertion),
      WIDGET_EXPECTED);
    assert.ok(widgetResult.problems.length > 0,
      'end-to-end app.js mutation caught: ' + insertion);
    assert.equal(widgetResult.commands.size, 16,
      'widget contract still 16 under mutation');
    assert.deepEqual(widgetResult.listenCounts,
      WIDGET_EXPECTED.listenCounts,
      'mutation is flagged, never counted');
    const settingsResult = analyzeWindow('settings',
      insertBeforeInit(settingsFiles, 'settings-app.js',
        insertion),
      SETTINGS_EXPECTED);
    assert.ok(settingsResult.problems.length > 0,
      'end-to-end settings-app.js mutation caught: ' +
      insertion);
    assert.equal(settingsResult.commands.size, 23,
      'settings contract still 23 under mutation');
    assert.deepEqual(settingsResult.listenCounts,
      SETTINGS_EXPECTED.listenCounts,
      'mutation is flagged, never counted');
  }
  // Green end to end: child-only shadowing, the
  // alias and create-descriptor boundaries, generic
  // forms and a bound name only read do not trip
  // the gate in either window.
  assert.deepEqual(analyzeWindow('widget',
    insertBeforeInit(widgetFiles, 'app.js',
      'Object.create(tauri).event = {};\n' +
      '  Object.setPrototypeOf({}, tauri).event = {};\n' +
      '  ({ __proto__: tauri }).event = {};\n' +
      '  const t29 = tauri;\n' +
      '  t29.event = {};\n' +
      '  Object.create(null, ' +
      '{ a29: { value: tauri } }).a29.event = {};\n' +
      '  const [x29] = [foo29];\n' +
      '  x29.event = {};\n' +
      '  for (const y29 of [tauri]) y29.event;\n' +
      '  window.MeeqatSettingsError = {};\n' +
      '  foo29.event = {};'),
    WIDGET_EXPECTED).problems, [],
    'excluded/generic forms stay green (widget)');
  assert.deepEqual(analyzeWindow('settings',
    insertBeforeInit(settingsFiles, 'settings-app.js',
      'Object.create(tauri).event = {};\n' +
      '  ({ __proto__: tauri }).event = {};\n' +
      '  const t29 = tauri;\n' +
      '  t29.event = {};\n' +
      '  const [x29] = [foo29];\n' +
      '  x29.event = {};\n' +
      '  for (const y29 of [tauri]) y29.event;'),
    SETTINGS_EXPECTED).problems, [],
    'excluded/generic forms stay green (settings)');
});

test('round30 contract) static-block/constructor/super/' +
    'descriptor/prototype identity, Promise.try/new ' +
    'Promise executor, emit_str family and Rust ' +
    'listening pinned', () => {
  // بسيط 4: a literal identity assigned in a class
  // static block, assigned to this.<member> in a
  // constructor, read through super.<member> across
  // a literal superclass wrapper, held in a
  // function-valued Object.create descriptor, or
  // reached through a literal class prototype all
  // replaced tauri.event with problems [] in both
  // windows. بسيط 9: (await Promise.try(<literal
  // function>)) and (await new Promise(<literal
  // executor resolving tauri>)) did the same.
  // بسيط 8: the emit_str/emit_str_to/
  // emit_str_filter family was uncounted in Rust,
  // and Rust-side listen/once/unlisten was not
  // pinned to zero. Generic foo receivers, child
  // shadowing (Object.create(tauri).event = {}),
  // the direct-value create-descriptor boundary,
  // unawaited promise identities and the general
  // callback boundary (Promise.then/map/find) stay
  // green, pinned below.
  const problemsOf = (code) => {
    const scanned = scanJs(code);
    return [
      ...bridgeWriteProblems(scanned.code, scanned.blank),
      ...reflectKeyProblems(scanned.code, scanned.blank),
      ...bracketAccessProblems(scanned.code, scanned.blank),
      ...bridgeDestructureProblems(scanned.code,
        scanned.blank)
    ];
  };
  const namedInsertions = [
    'class C30 { static { C30.m30 = () => tauri; } } ' +
      'C30.m30().event = {};',
    'class C30 { constructor() { ' +
      'this.m30 = () => tauri; } } ' +
      'new C30().m30().event = {};',
    'class C30 extends (class { m30() { return tauri; } }) ' +
      '{ n30() { return super.m30(); } } ' +
      'new C30().n30().event = {};',
    'Object.create(Object.prototype, ' +
      '{ m30: { value: () => tauri } }).m30().event = {};',
    'Object.create((class { m30() { return tauri; } })' +
      '.prototype).m30().event = {};',
    '(async () => { (await Promise.try(() => tauri))' +
      '.event = {}; })();',
    '(async () => { (await Promise.try(async () => tauri))' +
      '.event = {}; })();',
    '(async () => { (await Promise.try(function () ' +
      '{ return tauri; })).event = {}; })();',
    '(async () => { (await new Promise(r30 => r30(tauri)))' +
      '.event = {}; })();'
  ];
  for (const code of [
    ...namedInsertions,
    // Adjacent literal siblings of the same forms.
    'class C30 { static { this.m30 = () => tauri; } } ' +
      'C30.m30().event = {};',
    'class C30 { static { C30.prototype.m30 = ' +
      '() => tauri; } } new C30().m30().event = {};',
    'Object.create(Object.prototype, ' +
      '{ m30: { get() { return tauri; } } })' +
      '.m30.event = {};',
    '(class { m30() { return tauri; } }).prototype' +
      '.m30().event = {};',
    '(async () => { (await new Promise((r30) => ' +
      '{ r30(tauri); })).event = {}; })();',
    '(async () => { (await Promise.try(() => ' +
      'Promise.resolve(tauri))).event = {}; })();'
  ]) {
    assert.ok(problemsOf(code).length > 0,
      'round30 bridge write not flagged: ' + code);
  }
  for (const code of [
    'foo30.event = {};',
    'Object.create(tauri).event = {};',
    // Generic foo forms of every named identity.
    'class C30 { static { C30.m30 = () => foo30; } } ' +
      'C30.m30().event = {};',
    'class C30 { constructor() { ' +
      'this.m30 = () => foo30; } } ' +
      'new C30().m30().event = {};',
    'class C30 extends (class { m30() { return foo30; } }) ' +
      '{ n30() { return super.m30(); } } ' +
      'new C30().n30().event = {};',
    'Object.create(Object.prototype, ' +
      '{ m30: { value: () => foo30 } }).m30().event = {};',
    'Object.create((class { m30() { return foo30; } })' +
      '.prototype).m30().event = {};',
    '(async () => { (await Promise.try(() => foo30))' +
      '.event = {}; })();',
    '(async () => { (await new Promise(r30 => r30(foo30)))' +
      '.event = {}; })();',
    // Unawaited promise identities are not the bridge.
    'Promise.try(() => tauri).event = {};',
    'new Promise(r30 => r30(tauri)).event = {};',
    // The general callback boundary stays green.
    'Promise.resolve(tauri).then(x30 => ' +
      '{ x30.event = {}; });',
    '[tauri].map(x30 => { x30.event = {}; return x30; });',
    '[tauri].find(x30 => { x30.event = {}; return true; });',
    // The direct-value create-descriptor boundary.
    'Object.create(null, { a30: { value: tauri } })' +
      '.a30.event = {};'
  ]) {
    assert.deepEqual(problemsOf(code), [],
      'legitimate spelling false-positive: ' + code);
  }
  // End to end on copies of the real texts: both
  // shipped pages stay green with the literal
  // contracts (widget 16 / settings 23, listen
  // counts exact), and every named form inserted
  // inside the IIFE before init() fails
  // analyzeWindow in both windows without being
  // counted.
  const widgetFiles = loadedFiles('index.html');
  const settingsFiles = loadedFiles('settings.html');
  const insertBeforeInit = (files, name, insertion) =>
    files.map((f) => {
      if (f.name !== name) return f;
      assert.ok(f.text.includes('\n  init();'),
        name + ' init() call found for insertion');
      return { name: f.name,
        text: f.text.replace('\n  init();',
          '\n  ' + insertion + '\n  init();') };
    });
  const widgetBase = analyzeWindow('widget', widgetFiles,
    WIDGET_EXPECTED);
  assert.deepEqual(widgetBase.problems, [],
    'shipped widget page stays green');
  assert.equal(widgetBase.commands.size, 16,
    'widget contract still 16');
  assert.deepEqual(widgetBase.listenCounts,
    WIDGET_EXPECTED.listenCounts,
    'widget listen counts still exact');
  const settingsBase = analyzeWindow('settings',
    settingsFiles, SETTINGS_EXPECTED);
  assert.deepEqual(settingsBase.problems, [],
    'shipped settings page stays green');
  assert.equal(settingsBase.commands.size, 23,
    'settings contract still 23');
  assert.deepEqual(settingsBase.listenCounts,
    SETTINGS_EXPECTED.listenCounts,
    'settings listen counts still exact');
  for (const insertion of namedInsertions) {
    const widgetResult = analyzeWindow('widget',
      insertBeforeInit(widgetFiles, 'app.js', insertion),
      WIDGET_EXPECTED);
    assert.ok(widgetResult.problems.length > 0,
      'end-to-end app.js mutation caught: ' + insertion);
    assert.equal(widgetResult.commands.size, 16,
      'widget contract still 16 under mutation');
    assert.deepEqual(widgetResult.listenCounts,
      WIDGET_EXPECTED.listenCounts,
      'mutation is flagged, never counted');
    const settingsResult = analyzeWindow('settings',
      insertBeforeInit(settingsFiles, 'settings-app.js',
        insertion),
      SETTINGS_EXPECTED);
    assert.ok(settingsResult.problems.length > 0,
      'end-to-end settings-app.js mutation caught: ' +
      insertion);
    assert.equal(settingsResult.commands.size, 23,
      'settings contract still 23 under mutation');
    assert.deepEqual(settingsResult.listenCounts,
      SETTINGS_EXPECTED.listenCounts,
      'mutation is flagged, never counted');
  }
  // Green end to end: generic forms, child shadowing,
  // unawaited promise identities and the callback
  // boundary do not trip the gate in either window.
  const greenInsertion =
    'foo30.event = {};\n' +
    '  Object.create(tauri).event = {};\n' +
    '  class C30a { static { C30a.m30 = () => foo30; } }\n' +
    '  C30a.m30().event = {};\n' +
    '  class C30b { constructor() { ' +
    'this.m30 = () => foo30; } }\n' +
    '  new C30b().m30().event = {};\n' +
    '  class C30c extends (class { m30() ' +
    '{ return foo30; } }) { n30() { return super.m30(); } }\n' +
    '  new C30c().n30().event = {};\n' +
    '  Object.create(Object.prototype, ' +
    '{ m30: { value: () => foo30 } }).m30().event = {};\n' +
    '  Object.create((class { m30() { return foo30; } })' +
    '.prototype).m30().event = {};\n' +
    '  (async () => { (await Promise.try(() => foo30))' +
    '.event = {}; })();\n' +
    '  (async () => { (await new Promise(r30 => ' +
    'r30(foo30))).event = {}; })();\n' +
    '  Promise.try(() => tauri).event = {};\n' +
    '  new Promise(r30 => r30(tauri)).event = {};\n' +
    '  Promise.resolve(tauri).then(x30 => ' +
    '{ x30.event = {}; });\n' +
    '  [tauri].map(x30 => { x30.event = {}; ' +
    'return x30; });\n' +
    '  [tauri].find(x30 => { x30.event = {}; ' +
    'return true; });';
  assert.deepEqual(analyzeWindow('widget',
    insertBeforeInit(widgetFiles, 'app.js', greenInsertion),
    WIDGET_EXPECTED).problems, [],
    'generic/boundary forms stay green (widget)');
  assert.deepEqual(analyzeWindow('settings',
    insertBeforeInit(settingsFiles, 'settings-app.js',
      greenInsertion),
    SETTINGS_EXPECTED).problems, [],
    'generic/boundary forms stay green (settings)');
  // Rust emit_str family: counted like its sisters
  // (event argument positions included), an unheard
  // event through any of them caught, and the
  // shipped counts unchanged.
  const rustFiles = rustSourceFiles();
  const shippedEmit = analyzeRustEmit(rustFiles, EMIT_EXPECTED);
  assert.deepEqual(shippedEmit.problems, [],
    'shipped rust emit contract stays green');
  assert.deepEqual(shippedEmit.counts, EMIT_EXPECTED,
    'shipped rust emit counts still exact');
  const appendRust = (form) => rustFiles.map((f) =>
    f.name === 'lib.rs'
      ? { name: f.name,
          text: f.text + '\nfn f30(app: &App) { let _ = ' +
            form + '; }\n' }
      : f);
  for (const [form, event, count] of [
    ['app.emit_str("times-updated", "{}".into())',
      'times-updated', 4],
    ['app.emit_str_to("main", "stop-adhan", "{}".into())',
      'stop-adhan', 5],
    ['app.emit_str_filter("stop-adhan", "{}".into(), ' +
      '|_| true)', 'stop-adhan', 5]
  ]) {
    const result = analyzeRustEmit(appendRust(form),
      EMIT_EXPECTED);
    assert.equal(result.counts[event], count,
      'emit_str form counted: ' + form);
    assert.ok(result.problems.length > 0,
      'extra emit_str send caught by counts: ' + form);
  }
  for (const form of [
    'app.emit_str("x-event", "{}".into())',
    'app.emit_str_to("main", "x-event", "{}".into())',
    'app.emit_str_filter("x-event", "{}".into(), |_| true)',
    'app.emit_str'
  ]) {
    assert.ok(analyzeRustEmit(appendRust(form),
      EMIT_EXPECTED).problems.length > 0,
      'unheard/orphan emit_str form caught: ' + form);
  }
  // Equivalent emit_str spellings of a shipped send
  // stay green with the counts exact, proving the
  // event argument position of each form.
  const libText = rustFiles.find((f) =>
    f.name === 'lib.rs').text;
  for (const form of [
    'app.emit_str("settings-changed", "{}".into())',
    'app.emit_str_to("main", "settings-changed", ' +
      '"{}".into())',
    'app.emit_str_filter("settings-changed", ' +
      '"{}".into(), |_| true)'
  ]) {
    const mutated = libText.replace(
      'app.emit("settings-changed", ())', form);
    assert.notEqual(mutated, libText,
      'emit_str replacement applied: ' + form);
    const result = analyzeRustEmit(rustFiles.map((f) =>
      f.name === 'lib.rs' ? { name: f.name, text: mutated }
        : f), EMIT_EXPECTED);
    assert.deepEqual(result.problems, [],
      'equivalent emit_str form stays green: ' + form);
    assert.deepEqual(result.counts, EMIT_EXPECTED,
      'equivalent emit_str counts exact: ' + form);
  }
  // Rust-side listening pinned to zero; prose in
  // comments/strings and the shipped
  // std::iter::once stay green.
  for (const form of [
    'app.listen("x-event", |_| {})',
    'app.once("x-event", |_| {})',
    'app.unlisten(1)',
    'app.listen_any("x-event", |_| {})',
    'app.once_any("x-event", |_| {})'
  ]) {
    assert.ok(analyzeRustEmit(appendRust(form),
      EMIT_EXPECTED).problems.length > 0,
      'rust listening caught: ' + form);
  }
  const prose = rustFiles.map((f) => f.name === 'lib.rs'
    ? { name: f.name,
        text: f.text +
          '\n// app.listen("x-event", |_| {}) ' +
          'app.once("x-event", |_| {}) app.unlisten(1)\n' +
          'const S30: &str = "app.listen(\\"x-event\\")";\n' }
    : f);
  assert.deepEqual(analyzeRustEmit(prose, EMIT_EXPECTED)
    .problems, [], 'rust listening prose stays green');
});

test('round31 contract) assign/define/Reflect.set, ' +
    'logical and destructuring member definitions in ' +
    'static/constructor bodies, identity-mapper ' +
    'fromAsync and constant-key groupBy judged', () => {
  // بسيط 3: the static-block and constructor scans
  // read only direct member assignments, so
  // Object.assign / Object.defineProperty /
  // Reflect.set on the receiver itself inside the
  // literal body, C31.m31 ??= () => tauri, a
  // destructuring definition, and an identity-mapper
  // Array.fromAsync all replaced tauri.event with
  // problems [] in both windows. The groupBy rider
  // is judged narrow: only a literal constant-key
  // callback groups the literal elements; a callback
  // reading its element stays the documented
  // callback boundary, as do a class bound through a
  // variable outside any literal body, generic foo
  // receivers and child shadowing
  // (Object.create(tauri).event = {}), pinned below.
  const problemsOf = (code) => {
    const scanned = scanJs(code);
    return [
      ...bridgeWriteProblems(scanned.code, scanned.blank),
      ...reflectKeyProblems(scanned.code, scanned.blank),
      ...bracketAccessProblems(scanned.code, scanned.blank),
      ...bridgeDestructureProblems(scanned.code,
        scanned.blank)
    ];
  };
  const namedInsertions = [
    'class C31 { static { Object.assign(C31, ' +
      '{ m31: () => tauri }); } } C31.m31().event = {};',
    'class C31 { static { Object.defineProperty(C31, ' +
      '"m31", { value: () => tauri }); } } ' +
      'C31.m31().event = {};',
    'class C31 { static { Reflect.set(C31, "m31", ' +
      '() => tauri); } } C31.m31().event = {};',
    'class C31 { static { C31.m31 ??= () => tauri; } } ' +
      'C31.m31().event = {};',
    'class C31 { static { [C31.m31] = [() => tauri]; } } ' +
      'C31.m31().event = {};',
    'class C31 { constructor() { Object.assign(this, ' +
      '{ m31: () => tauri }); } } ' +
      'new C31().m31().event = {};',
    'class C31 { constructor() { ' +
      'Object.defineProperty(this, "m31", ' +
      '{ value: () => tauri }); } } ' +
      'new C31().m31().event = {};',
    'class C31 { constructor() { this.m31 ??= ' +
      '() => tauri; } } new C31().m31().event = {};',
    '(async () => { (await Array.fromAsync([tauri], ' +
      'async x31 => x31))[0].event = {}; })();',
    '(async () => { (await Array.fromAsync([tauri], ' +
      '(x31) => (x31)))[0].event = {}; })();',
    'Object.groupBy([tauri], x31 => "a31")' +
      '.a31[0].event = {};',
    'Map.groupBy([tauri], x31 => "a31")' +
      '.get("a31")[0].event = {};'
  ];
  for (const code of [
    ...namedInsertions,
    // Adjacent literal siblings of the same forms.
    'class C31 { static { Object.assign(this, ' +
      '{ m31: () => tauri }); } } C31.m31().event = {};',
    'class C31 { static { Reflect.defineProperty(C31, ' +
      '"m31", { value: () => tauri }); } } ' +
      'C31.m31().event = {};',
    'class C31 { static { Object.defineProperties(C31, ' +
      '{ m31: { value: () => tauri } }); } } ' +
      'C31.m31().event = {};',
    'class C31 { static { Object.assign(C31, ' +
      '{ m31() { return tauri; } }); } } ' +
      'C31.m31().event = {};',
    'class C31 { static { [Object][0].assign(C31, ' +
      '{ m31: () => tauri }); } } C31.m31().event = {};',
    'class C31 { static { Object.assign.call(Object, ' +
      'C31, { m31: () => tauri }); } } ' +
      'C31.m31().event = {};',
    'class C31 { static { if (true) { ' +
      'Object.assign(C31, { m31: () => tauri }); } } } ' +
      'C31.m31().event = {};',
    'class C31 { static { try { Object.assign(C31, ' +
      '{ m31: () => tauri }); } catch {} } } ' +
      'C31.m31().event = {};',
    'class C31 { static { C31.m31 ||= () => tauri; } } ' +
      'C31.m31().event = {};',
    'class C31 { static m31 = () => foo31; ' +
      'static { C31.m31 &&= () => tauri; } } ' +
      'C31.m31().event = {};',
    'class C31 { static { ({ m31: C31.m31 } = ' +
      '{ m31: () => tauri }); } } C31.m31().event = {};',
    'class C31 { static { Object.assign(' +
      'C31.prototype, { m31: () => tauri }); } } ' +
      'new C31().m31().event = {};',
    'class C31 { static { Reflect.set(C31.prototype, ' +
      '"m31", () => tauri); } } new C31().m31().event = {};',
    'class C31 { constructor() { Reflect.set(this, ' +
      '"m31", () => tauri); } } new C31().m31().event = {};',
    'class C31 { constructor() { [this.m31] = ' +
      '[() => tauri]; } } new C31().m31().event = {};',
    'class C31 { static { for ([C31.m31] of ' +
      '[[() => tauri]]) {} } } C31.m31().event = {};',
    'class C31 { constructor() { try { ' +
      'Object.assign(this, { m31: () => tauri }); ' +
      '} catch {} } } new C31().m31().event = {};',
    'function F31() { Object.assign(this, ' +
      '{ m31: () => tauri }); } new F31().m31().event = {};',
    'class C31 {} Reflect.set(C31.prototype, "m31", ' +
      '() => tauri); new C31().m31().event = {};',
    'class C31 {} C31.prototype.m31 ??= () => tauri; ' +
      'new C31().m31().event = {};',
    'class C31 {} [C31.prototype.m31] = [() => tauri]; ' +
      'new C31().m31().event = {};',
    '(async () => { (await Array.fromAsync([tauri], ' +
      'x31 => { return x31; }))[0].event = {}; })();',
    'Array.from([tauri], x31 => x31)[0].event = {};',
    'Object.groupBy([tauri], () => "a31")' +
      '.a31[0].event = {};',
    'Object.assign(class C31 {}, { m31: () => tauri })' +
      '.m31().event = {};'
  ]) {
    assert.ok(problemsOf(code).length > 0,
      'round31 bridge write not flagged: ' + code);
  }
  for (const code of [
    'foo31.event = {};',
    'Object.create(tauri).event = {};',
    // Generic foo forms of every named identity.
    'class C31 { static { Object.assign(C31, ' +
      '{ m31: () => foo31 }); } } C31.m31().event = {};',
    'class C31 { static { Object.defineProperty(C31, ' +
      '"m31", { value: () => foo31 }); } } ' +
      'C31.m31().event = {};',
    'class C31 { static { Reflect.set(C31, "m31", ' +
      '() => foo31); } } C31.m31().event = {};',
    'class C31 { static { C31.m31 ??= () => foo31; } } ' +
      'C31.m31().event = {};',
    'class C31 { constructor() { Object.assign(this, ' +
      '{ m31: () => foo31 }); } } ' +
      'new C31().m31().event = {};',
    '(async () => { (await Array.fromAsync([foo31], ' +
      'async x31 => x31))[0].event = {}; })();',
    'Object.groupBy([foo31], x31 => "a31")' +
      '.a31[0].event = {};',
    'Map.groupBy([foo31], x31 => "a31")' +
      '.get("a31")[0].event = {};',
    // The documented boundaries stay green: a class
    // bound outside any literal body, a non-identity
    // mapper, a callback reading its element, an
    // unawaited fromAsync, and &&= over an absent
    // member (assigns nothing).
    'class C31 {} Object.assign(C31, ' +
      '{ m31: () => tauri }); C31.m31().event = {};',
    '(async () => { (await Array.fromAsync([tauri], ' +
      'x31 => foo31))[0].event = {}; })();',
    'Object.groupBy([tauri], x31 => x31.k31)' +
      '.a31[0].event = {};',
    'Map.groupBy([tauri], x31 => x31.k31)' +
      '.get("a31")[0].event = {};',
    'Array.fromAsync([tauri], async x31 => x31)' +
      '[0].event = {};',
    'class C31 { static { C31.m31 &&= () => tauri; } } ' +
      'C31.m31().event = {};'
  ]) {
    assert.deepEqual(problemsOf(code), [],
      'legitimate spelling false-positive: ' + code);
  }
  // End to end on copies of the real texts: both
  // shipped pages stay green with the literal
  // contracts (widget 16 / settings 23, handler 32,
  // emit names = listen names), and every named form
  // inserted inside the IIFE before init() fails
  // analyzeWindow in both windows without being
  // counted.
  const widgetFiles = loadedFiles('index.html');
  const settingsFiles = loadedFiles('settings.html');
  const insertBeforeInit = (files, name, insertion) =>
    files.map((f) => {
      if (f.name !== name) return f;
      assert.ok(f.text.includes('\n  init();'),
        name + ' init() call found for insertion');
      return { name: f.name,
        text: f.text.replace('\n  init();',
          '\n  ' + insertion + '\n  init();') };
    });
  const rustFiles = rustSourceFiles();
  const handler = rustHandlerCommands(
    rustFiles.map((f) => f.text).join('\n'));
  assert.ok(handler, 'generate_handler found');
  const emit = analyzeRustEmit(rustFiles, EMIT_EXPECTED);
  const widgetBase = analyzeWindow('widget', widgetFiles,
    WIDGET_EXPECTED);
  assert.deepEqual(widgetBase.problems, [],
    'shipped widget page stays green');
  assert.equal(widgetBase.commands.size, 16,
    'widget contract still 16');
  assert.deepEqual(widgetBase.listenCounts,
    WIDGET_EXPECTED.listenCounts,
    'widget listen counts still exact');
  const settingsBase = analyzeWindow('settings',
    settingsFiles, SETTINGS_EXPECTED);
  assert.deepEqual(settingsBase.problems, [],
    'shipped settings page stays green');
  assert.equal(settingsBase.commands.size, 23,
    'settings contract still 23');
  assert.deepEqual(settingsBase.listenCounts,
    SETTINGS_EXPECTED.listenCounts,
    'settings listen counts still exact');
  assert.equal(handler.size, 32, 'handler still 32');
  assert.deepEqual(emit.problems, [],
    'shipped rust emit contract stays green');
  assert.deepEqual(emit.counts, EMIT_EXPECTED,
    'shipped rust emit counts still exact');
  assert.deepEqual(
    new Set(Object.keys(emit.counts)),
    new Set([...Object.keys(widgetBase.listenCounts),
      ...Object.keys(settingsBase.listenCounts)]),
    'emit names = listen names');
  for (const insertion of namedInsertions) {
    const widgetResult = analyzeWindow('widget',
      insertBeforeInit(widgetFiles, 'app.js', insertion),
      WIDGET_EXPECTED);
    assert.ok(widgetResult.problems.length > 0,
      'end-to-end app.js mutation caught: ' + insertion);
    assert.equal(widgetResult.commands.size, 16,
      'widget contract still 16 under mutation');
    assert.deepEqual(widgetResult.listenCounts,
      WIDGET_EXPECTED.listenCounts,
      'mutation is flagged, never counted');
    const settingsResult = analyzeWindow('settings',
      insertBeforeInit(settingsFiles, 'settings-app.js',
        insertion),
      SETTINGS_EXPECTED);
    assert.ok(settingsResult.problems.length > 0,
      'end-to-end settings-app.js mutation caught: ' +
      insertion);
    assert.equal(settingsResult.commands.size, 23,
      'settings contract still 23 under mutation');
    assert.deepEqual(settingsResult.listenCounts,
      SETTINGS_EXPECTED.listenCounts,
      'mutation is flagged, never counted');
    assert.equal(handler.size, 32,
      'handler still 32 under mutation');
    assert.deepEqual(emit.counts, EMIT_EXPECTED,
      'emit counts still exact under mutation');
  }
  // Green end to end: generic forms, child shadowing
  // and the documented boundaries do not trip the
  // gate in either window.
  const greenInsertion =
    'foo31.event = {};\n' +
    '  Object.create(tauri).event = {};\n' +
    '  class C31a { static { Object.assign(C31a, ' +
    '{ m31: () => foo31 }); } }\n' +
    '  C31a.m31().event = {};\n' +
    '  class C31b { constructor() { ' +
    'Object.assign(this, { m31: () => foo31 }); } }\n' +
    '  new C31b().m31().event = {};\n' +
    '  class C31c {}\n' +
    '  Object.assign(C31c, { m31: () => tauri });\n' +
    '  C31c.m31().event = {};\n' +
    '  (async () => { (await Array.fromAsync([foo31], ' +
    'async x31 => x31))[0].event = {}; })();\n' +
    '  Object.groupBy([foo31], x31 => "a31")' +
    '.a31[0].event = {};\n' +
    '  Object.groupBy([tauri], x31 => x31.k31)' +
    '.a31[0].event = {};';
  assert.deepEqual(analyzeWindow('widget',
    insertBeforeInit(widgetFiles, 'app.js', greenInsertion),
    WIDGET_EXPECTED).problems, [],
    'generic/boundary forms stay green (widget)');
  assert.deepEqual(analyzeWindow('settings',
    insertBeforeInit(settingsFiles, 'settings-app.js',
      greenInsertion),
    SETTINGS_EXPECTED).problems, [],
    'generic/boundary forms stay green (settings)');
});

test('round32 contract) scanJs line-terminator and ' +
    'division/regex, identity map/flatMap and ' +
    'constant find, nested Promise combinators, ' +
    'object-literal super and identity apply judged',
    () => {
  // بسيط 1: scanJs blanked executed code -- a line
  // comment scanned only to LF (U+2028/U+2029/CR end
  // it in the engine), and the previous-character
  // regex heuristic read {} / (tauri.event = {}) / 2
  // and x++ / (tauri.event = {}) / 2 as regex
  // literals. بسيط 2: a pure literal identity
  // [tauri].map(x => x)[0] (async awaited at the
  // element), flatMap(x => [x])[0],
  // find/findLast(() => true), and a nested
  // (await Promise.all([Array.fromAsync([tauri],
  // x => x)]))[0][0] / Promise.race form extracted
  // the bridge. بسيط 4: object-literal super
  // ({ __proto__: { m() { return tauri; } },
  // n() { return super.m(); } }).n() and
  // ((x) => x).apply(null, [tauri]) did the same.
  // All passed problems [] in both windows. The
  // template-interpolation form stays caught, prose
  // (comment/string/template/regex) stays green, and
  // the general callback boundary -- .then, a
  // non-literal or impure map/find callback, and
  // Object.values -- stays documented green below.
  const problemsOf = (code) => {
    const scanned = scanJs(code);
    return [
      ...bridgeWriteProblems(scanned.code, scanned.blank),
      ...reflectKeyProblems(scanned.code, scanned.blank),
      ...bracketAccessProblems(scanned.code, scanned.blank),
      ...bridgeDestructureProblems(scanned.code,
        scanned.blank)
    ];
  };
  const namedInsertions = [
    // Stripper: comment line terminators, division
    // read as regex, and the interpolation form.
    '// x32\u2028tauri.event = {};',
    '// x32\u2029tauri.event = {};',
    '// x32\rtauri.event = {};',
    'const q32 = {} / (tauri.event = {}) / 2;',
    'let x32 = 1; x32++ / (tauri.event = {}) / 2;',
    'let x32 = 1; x32-- / (tauri.event = {}) / 2;',
    '`x32${tauri.event = {}}y32`;',
    // Identity map/flatMap, constant find, nested
    // Promise combinators over fromAsync.
    '[tauri].map(x32 => x32)[0].event = {};',
    '(async () => { (await [tauri].map(' +
      'async x32 => x32)[0]).event = {}; })();',
    '[tauri].flatMap(x32 => [x32])[0].event = {};',
    '[tauri].find(() => true).event = {};',
    '[tauri].findLast(() => true).event = {};',
    '(async () => { (await Promise.all(' +
      '[Array.fromAsync([tauri], x32 => x32)]))' +
      '[0][0].event = {}; })();',
    '(async () => { (await Promise.race(' +
      '[Array.fromAsync([tauri], x32 => x32)]))' +
      '[0].event = {}; })();',
    // Object-literal super and identity apply.
    '({ __proto__: { m32() { return tauri; } }, ' +
      'n32() { return super.m32(); } }).n32().event = {};',
    '((x32) => x32).apply(null, [tauri]).event = {};'
  ];
  for (const code of [
    ...namedInsertions,
    // Adjacent literal siblings of the same forms.
    '// x32\u2028delete tauri.event;',
    'function f32() { return {} / ' +
      '(tauri.event = {}) / 2; }',
    'const q32 = ({}) / (tauri.event = {}) / 2;',
    'const q32 = ({ m32() {} }) / ' +
      '(tauri.event = {}) / 2;',
    'const q32 = (() => {}) / (tauri.event = {}) / 2;',
    'const q32 = (class {}) / (tauri.event = {}) / 2;',
    'let x32 = 1; ++x32 / (tauri.event = {}) / 2;',
    '`x32${{} / (tauri.event = {}) / 2}y32`;',
    '[tauri].map((x32) => (x32))[0].event = {};',
    '[tauri].map(x32 => { return x32; })[0].event = {};',
    '[tauri].map(function (x32) { return x32; })' +
      '[0].event = {};',
    '[foo32, tauri].map(x32 => x32)[1].event = {};',
    '[tauri].flatMap(x32 => { return [x32]; })' +
      '[0].event = {};',
    '(async () => { (await [tauri].flatMap(' +
      'async x32 => [x32])[0])[0].event = {}; })();',
    '[tauri].find(() => 1).event = {};',
    "[tauri].find(() => 'x32').event = {};",
    '[tauri].find(async () => false).event = {};',
    '[foo32, tauri].findLast(() => true).event = {};',
    '(async () => { (await Promise.any(' +
      '[Array.fromAsync([tauri], x32 => x32)]))' +
      '[0].event = {}; })();',
    '(async () => { (await Promise.allSettled(' +
      '[Array.fromAsync([tauri], x32 => x32)]))' +
      '[0].value[0].event = {}; })();',
    '(async () => { (await Promise.resolve(' +
      'Array.fromAsync([tauri], x32 => x32)))' +
      '[0].event = {}; })();',
    '({ __proto__: { m32() { return tauri; } }, ' +
      "n32() { return super['m32'](); } })" +
      '.n32().event = {};',
    '({ __proto__: { get a32() { return tauri; } }, ' +
      'get n32() { return super.a32; } }).n32.event = {};',
    'Object.setPrototypeOf(' +
      '{ n32() { return super.m32(); } }, ' +
      '{ m32() { return tauri; } }).n32().event = {};',
    '({ __proto__: { __proto__: ' +
      '{ m32() { return tauri; } }, ' +
      'n32() { return super.m32(); } }, ' +
      'o32() { return super.n32(); } }).o32().event = {};',
    '((x32) => x32).call(null, tauri).event = {};',
    '((x32) => x32).bind(null, tauri)().event = {};',
    'Reflect.apply((x32) => x32, null, [tauri])' +
      '.event = {};',
    '((x32) => x32)(tauri).event = {};',
    '(function () { return this; }).call(tauri)' +
      '.event = {};'
  ]) {
    assert.ok(problemsOf(code).length > 0,
      'round32 bridge write not flagged: ' + code);
  }
  for (const code of [
    'foo32.event = {};',
    'Object.create(tauri).event = {};',
    // Generic foo forms of every named identity.
    '// x32\u2028foo32.event = {};',
    'const q32 = {} / (foo32.event = {}) / 2;',
    'let x32 = 1; x32++ / (foo32.event = {}) / 2;',
    '`x32${foo32.event = {}}y32`;',
    '[foo32].map(x32 => x32)[0].event = {};',
    '(async () => { (await [foo32].map(' +
      'async x32 => x32)[0]).event = {}; })();',
    '[foo32].flatMap(x32 => [x32])[0].event = {};',
    '[foo32].find(() => true).event = {};',
    '[foo32].findLast(() => true).event = {};',
    '(async () => { (await Promise.all(' +
      '[Array.fromAsync([foo32], x32 => x32)]))' +
      '[0][0].event = {}; })();',
    '(async () => { (await Promise.race(' +
      '[Array.fromAsync([foo32], x32 => x32)]))' +
      '[0].event = {}; })();',
    '({ __proto__: { m32() { return foo32; } }, ' +
      'n32() { return super.m32(); } }).n32().event = {};',
    '((x32) => x32).apply(null, [foo32]).event = {};',
    // Prose stays green: a comment mention before
    // the terminator, string/template/regex prose in
    // every position the engine reads as a regex
    // (after =, a block close, a control condition,
    // a function declaration, a label), an escaped
    // interpolation, and ordinary division.
    '// tauri.event = {}; is prose\u2028var ok32 = 1;',
    '// tauri.event = {}; is prose\rvar ok32 = 1;',
    'var prose32 = "tauri.event = {}; is prose";',
    '`tauri.event = {}; is prose`;',
    '`x32\\${tauri.event = {}}y32`;',
    'var r32 = /tauri\\.event/;',
    'if (foo32) {} /tauri\\.event/.test(foo32);',
    'if (foo32) /tauri\\.event/.test(foo32);',
    'function f32() {} /tauri\\.event/.test(foo32);',
    'x32: {} /tauri\\.event/.test(foo32);',
    'var q32 = 8 / 2 / 2;',
    'let x32 = 1; x32++ / 2 / 2;',
    'const q32 = {} / 2;',
    // The documented general callback/dataflow
    // boundary stays green: .then, a non-literal
    // map callback, an impure map/find body, a
    // non-identity mapper, a constant-false find,
    // Object.values, an unawaited async element or
    // combinator, and apply over a non-literal list.
    'Promise.resolve(tauri).then(x32 => x32);',
    '(async () => { (await Promise.resolve(tauri)' +
      '.then(x32 => x32)).event = {}; })();',
    '[tauri].map(mapper32)[0].event = {};',
    '[tauri].map(x32 => { x32.event = {}; ' +
      'return x32; });',
    '[tauri].find(x32 => { x32.event = {}; ' +
      'return true; });',
    '[tauri].map(x32 => foo32)[0].event = {};',
    '[tauri].find(() => false).event = {};',
    'Object.values({ a: tauri })[0].event = {};',
    '[tauri].map(async x32 => x32)[0].event = {};',
    '(async () => { Promise.all(' +
      '[Array.fromAsync([tauri], x32 => x32)])' +
      '[0][0].event = {}; })();',
    '((x32) => x32).apply(null, args32).event = {};'
  ]) {
    assert.deepEqual(problemsOf(code), [],
      'legitimate spelling false-positive: ' + code);
  }
  // End to end on copies of the real texts: both
  // shipped pages stay green with the literal
  // contracts (widget 16 / settings 23, handler 32,
  // emit names = listen names), and every named form
  // inserted inside the IIFE before init() fails
  // analyzeWindow in both windows without being
  // counted.
  const widgetFiles = loadedFiles('index.html');
  const settingsFiles = loadedFiles('settings.html');
  const insertBeforeInit = (files, name, insertion) =>
    files.map((f) => {
      if (f.name !== name) return f;
      assert.ok(f.text.includes('\n  init();'),
        name + ' init() call found for insertion');
      return { name: f.name,
        text: f.text.replace('\n  init();',
          '\n  ' + insertion + '\n  init();') };
    });
  const rustFiles = rustSourceFiles();
  const handler = rustHandlerCommands(
    rustFiles.map((f) => f.text).join('\n'));
  assert.ok(handler, 'generate_handler found');
  const emit = analyzeRustEmit(rustFiles, EMIT_EXPECTED);
  const widgetBase = analyzeWindow('widget', widgetFiles,
    WIDGET_EXPECTED);
  assert.deepEqual(widgetBase.problems, [],
    'shipped widget page stays green');
  assert.equal(widgetBase.commands.size, 16,
    'widget contract still 16');
  assert.deepEqual(widgetBase.listenCounts,
    WIDGET_EXPECTED.listenCounts,
    'widget listen counts still exact');
  const settingsBase = analyzeWindow('settings',
    settingsFiles, SETTINGS_EXPECTED);
  assert.deepEqual(settingsBase.problems, [],
    'shipped settings page stays green');
  assert.equal(settingsBase.commands.size, 23,
    'settings contract still 23');
  assert.deepEqual(settingsBase.listenCounts,
    SETTINGS_EXPECTED.listenCounts,
    'settings listen counts still exact');
  assert.equal(handler.size, 32, 'handler still 32');
  assert.deepEqual(emit.problems, [],
    'shipped rust emit contract stays green');
  assert.deepEqual(emit.counts, EMIT_EXPECTED,
    'shipped rust emit counts still exact');
  assert.deepEqual(
    new Set(Object.keys(emit.counts)),
    new Set([...Object.keys(widgetBase.listenCounts),
      ...Object.keys(settingsBase.listenCounts)]),
    'emit names = listen names');
  for (const insertion of namedInsertions) {
    const widgetResult = analyzeWindow('widget',
      insertBeforeInit(widgetFiles, 'app.js', insertion),
      WIDGET_EXPECTED);
    assert.ok(widgetResult.problems.length > 0,
      'end-to-end app.js mutation caught: ' + insertion);
    assert.equal(widgetResult.commands.size, 16,
      'widget contract still 16 under mutation');
    assert.deepEqual(widgetResult.listenCounts,
      WIDGET_EXPECTED.listenCounts,
      'mutation is flagged, never counted');
    const settingsResult = analyzeWindow('settings',
      insertBeforeInit(settingsFiles, 'settings-app.js',
        insertion),
      SETTINGS_EXPECTED);
    assert.ok(settingsResult.problems.length > 0,
      'end-to-end settings-app.js mutation caught: ' +
      insertion);
    assert.equal(settingsResult.commands.size, 23,
      'settings contract still 23 under mutation');
    assert.deepEqual(settingsResult.listenCounts,
      SETTINGS_EXPECTED.listenCounts,
      'mutation is flagged, never counted');
    assert.equal(handler.size, 32,
      'handler still 32 under mutation');
    assert.deepEqual(emit.counts, EMIT_EXPECTED,
      'emit counts still exact under mutation');
  }
  // Green end to end: generic forms, prose and the
  // documented boundary do not trip the gate in
  // either window.
  const greenInsertion =
    'foo32.event = {};\n' +
    '  Object.create(tauri).event = {};\n' +
    '  const q32 = {} / (foo32.event = {}) / 2;\n' +
    '  [foo32].map(x32 => x32)[0].event = {};\n' +
    '  [foo32].find(() => true).event = {};\n' +
    '  ({ __proto__: { m32() { return foo32; } }, ' +
    'n32() { return super.m32(); } }).n32().event = {};\n' +
    '  ((x32) => x32).apply(null, [foo32]).event = {};\n' +
    '  // tauri.event = {}; is prose\n' +
    '  var r32 = /tauri\\.event/;\n' +
    '  `tauri.event = {}; is prose`;\n' +
    '  [tauri].map(mapper32)[0].event = {};\n' +
    '  Object.values({ a: tauri })[0].event = {};';
  assert.deepEqual(analyzeWindow('widget',
    insertBeforeInit(widgetFiles, 'app.js', greenInsertion),
    WIDGET_EXPECTED).problems, [],
    'generic/prose/boundary forms stay green (widget)');
  assert.deepEqual(analyzeWindow('settings',
    insertBeforeInit(settingsFiles, 'settings-app.js',
      greenInsertion),
    SETTINGS_EXPECTED).problems, [],
    'generic/prose/boundary forms stay green (settings)');
});

test('round33 contract) template-tag interpolation, ' +
    'Array/Function prototype call, concat element ' +
    'and rest/default/pattern parameter identity ' +
    'judged', () => {
  // بسيط 3: a template tag returning its
  // interpolation on tauri (arrow, object method
  // and class-static spellings), Array.prototype
  // .at/.slice.call on [tauri], Function.prototype
  // .call/.apply.call with a literal identity, and
  // [].concat(tauri)[0] extracted the bridge.
  // بسيط 6: a rest/default/pattern parameter of a
  // literal function invoked in place
  // (((...a) => a[0])(tauri) in its call/apply/
  // bind/Reflect.apply spellings, ((x = tauri) =>
  // x)(), (({ a }) => a)({ a: tauri }),
  // (([x]) => x)([tauri])) did the same. All passed
  // problems [] in both windows with the contracts
  // literal. The inert child-shadow forms
  // Object.create(tauri).event = {} and
  // Object.setPrototypeOf({}, tauri).event = {}
  // write on the child, not the bridge, and stay
  // green below with the generic foo forms and the
  // documented dataflow/callback boundary (.then,
  // Object.values, a non-literal callback/list, an
  // alias through a variable).
  const problemsOf = (code) => {
    const scanned = scanJs(code);
    return [
      ...bridgeWriteProblems(scanned.code, scanned.blank),
      ...reflectKeyProblems(scanned.code, scanned.blank),
      ...bracketAccessProblems(scanned.code, scanned.blank),
      ...bridgeDestructureProblems(scanned.code,
        scanned.blank)
    ];
  };
  const namedInsertions = [
    "((s33,...v33)=>v33[0])`${tauri}`.event = {};",
    "({m33(s33,...v33){return v33[0];}}).m33`${tauri}`.event = {};",
    "(class{static m33(s33,...v33){return v33[0];}}).m33`${tauri}`.event = {};",
    "((s33,v33)=>v33)`${tauri}`.event = {};",
    "((s33,...v33)=>v33[1])`${1}${tauri}`.event = {};",
    "Array.prototype.at.call([tauri],0).event = {};",
    "Array.prototype.slice.call([tauri])[0].event = {};",
    "Function.prototype.call.call((x33)=>x33,null,tauri).event = {};",
    "Function.prototype.apply.call((x33)=>x33,null,[tauri]).event = {};",
    "[].concat(tauri)[0].event = {};",
    "((...a33)=>a33[0])(tauri).event = {};",
    "((...a33)=>a33[0]).call(null,tauri).event = {};",
    "((...a33)=>a33[0]).apply(null,[tauri]).event = {};",
    "((...a33)=>a33[0]).bind(null,tauri)().event = {};",
    "Reflect.apply((...a33)=>a33[0],null,[tauri]).event = {};",
    "((x33=tauri)=>x33)().event = {};",
    "(({a33})=>a33)({a33:tauri}).event = {};",
    "(([x33])=>x33)([tauri]).event = {};"
  ];
  const unitMutations = [
    "(async () => { (await (async (s33,...v33)=>v33[0])`${tauri}`).event = {}; })();",
    "(function*(s33,...v33){yield v33[0];})`${tauri}`.next().value.event = {};",
    "((s33,...v33)=>v33[0]).bind(null)`${tauri}`.event = {};",
    "({['m33'](s33,...v33){return v33[0];}}).m33`${tauri}`.event = {};",
    "(class{static #m33(s33,...v33){return v33[0];} static n33(){return this.#m33`${tauri}`;}}).n33().event = {};",
    "((s33,...v33)=>v33.at(0))`${tauri}`.event = {};",
    "((...a33)=>a33[1])`${tauri}`.event = {};",
    "delete ((s33,...v33)=>v33[0])`${tauri}`.event;",
    "((s33,...v33)=>v33[0])`${tauri}`.event++;",
    "((s33,...v33)=>v33[0])`${tauri}`.__proto__ = {};",
    "((s33,...v33)=>v33[0])`${tauri}`['event'] = {};",
    "[((s33,...v33)=>v33[0])][0]`${tauri}`.event = {};",
    "({get m33(){return (s33,...v33)=>v33[0];}}).m33`${tauri}`.event = {};",
    "((x33)=>x33).call`${tauri}`.event = {};",
    "Array.prototype.pop.call([tauri]).event = {};",
    "Array.prototype.shift.call([tauri]).event = {};",
    "Array.prototype.concat.call([],tauri)[0].event = {};",
    "Array.prototype.map.call([tauri],x33=>x33)[0].event = {};",
    "Array.prototype.find.call([tauri],()=>true).event = {};",
    "Array.prototype.values.call([tauri]).next().value.event = {};",
    "Array.prototype.at.apply([tauri],[0]).event = {};",
    "Array.prototype.at.bind([tauri],0)().event = {};",
    "Reflect.apply(Array.prototype.at,[tauri],[0]).event = {};",
    "Array['prototype']['at'].call([tauri],0).event = {};",
    "[Array][0].prototype.at.call([tauri],0).event = {};",
    "window.Array.prototype.at.call([tauri],0).event = {};",
    "Array.prototype.at.call({0:tauri,length:1},0).event = {};",
    "[tauri].at.call([tauri],0).event = {};",
    "Array.prototype.slice.apply([tauri],[])[0].event = {};",
    "Function.prototype.call.apply((x33)=>x33,[null,tauri]).event = {};",
    "Function.prototype.apply.apply((x33)=>x33,[null,[tauri]]).event = {};",
    "Function.prototype.bind.call((x33)=>x33,null,tauri)().event = {};",
    "Reflect.apply(Function.prototype.call,(x33)=>x33,[null,tauri]).event = {};",
    "Function.prototype.call.call((...a33)=>a33[0],null,tauri).event = {};",
    "Function.prototype.call.call((x33=tauri)=>x33,null).event = {};",
    "Function.prototype.apply.call(({a33})=>a33,null,[{a33:tauri}]).event = {};",
    "Function.prototype['call'].call((x33)=>x33,null,tauri).event = {};",
    "[foo33].concat(tauri)[1].event = {};",
    "[].concat(foo33,tauri)[1].event = {};",
    "[].concat(...[[tauri]])[0].event = {};",
    "[].concat({[Symbol.isConcatSpreadable]:true,0:tauri,length:1})[0].event = {};",
    "Array.prototype.concat.apply([],[tauri])[0].event = {};",
    "Array.prototype.concat.bind([],tauri)()[0].event = {};",
    "Reflect.apply(Array.prototype.concat,[],[tauri])[0].event = {};",
    "[].concat(tauri).pop().event = {};",
    "((...a33)=>a33.at(0))(tauri).event = {};",
    "((...a33)=>a33.slice()[0])(tauri).event = {};",
    "((...a33)=>a33.pop())(tauri).event = {};",
    "((x33=tauri)=>x33)(undefined).event = {};",
    "(({a33=tauri})=>a33)({}).event = {};",
    "(({a33:{b33}})=>b33)({a33:{b33:tauri}}).event = {};",
    "(({a33:b33})=>b33)({a33:tauri}).event = {};",
    "(({a33,...r33})=>r33.b33)({a33:1,b33:tauri}).event = {};",
    "(([x33,...r33])=>r33[0])([foo33,tauri]).event = {};",
    "({m33(...a33){return a33[0];}}).m33(tauri).event = {};",
    "(class{static m33({a33}){return a33;}}).m33({a33:tauri}).event = {};",
    "(async () => { (await (async (...a33)=>a33[0])(tauri)).event = {}; })();",
    "(function*(...a33){yield a33[0];})(tauri).next().value.event = {};",
    "((x33)=>x33)(...[tauri]).event = {};",
    "((...a33)=>a33[0]).apply(null,{0:tauri,length:1}).event = {};",
    "((x33,y33=x33)=>y33)(tauri).event = {};",
    "new (class{constructor(x33){this.x33=x33;}})(tauri).x33.event = {};",
    "new (function(x33){this.x33=x33;})(tauri).x33.event = {};",
    "new (class{constructor(x33){return x33;}}.bind(null,tauri))().event = {};",
    "(async () => { (await new Promise((...a33)=>a33[0](tauri))).event = {}; })();",
    "((x33)=>{x33.event={};})(tauri);",
    "((...a33)=>{a33[0].event={};})(tauri);",
    "({m33(x33){x33.event={};}}).m33(tauri);",
    "((s33,...v33)=>{v33[0].event={};})`${tauri}`;"
  ];
  const greenForms = [
    "foo33.event = {};",
    "((s33,...v33)=>v33[0])`${foo33}`.event = {};",
    "`${tauri}`.event = {};",
    "String.raw`${tauri}`.event = {};",
    "Array.prototype.at.call([foo33],0).event = {};",
    "Array.prototype.slice.call([foo33])[0].event = {};",
    "Function.prototype.call.call((x33)=>x33,null,foo33).event = {};",
    "Function.prototype.apply.call((x33)=>x33,null,[foo33]).event = {};",
    "[].concat(foo33)[0].event = {};",
    "[foo33].concat(tauri)[0].event = {};",
    "((...a33)=>a33[0])(foo33).event = {};",
    "((x33=tauri)=>x33)(foo33).event = {};",
    "((x33=foo33)=>x33)().event = {};",
    "(({a33})=>a33)({a33:foo33}).event = {};",
    "(([x33])=>x33)([foo33]).event = {};",
    "Object.create(tauri).event = {};",
    "Object.setPrototypeOf({},tauri).event = {};",
    "({__proto__:tauri}).event = {};",
    "Promise.resolve(tauri).then(x33=>x33);",
    "(async () => { (await Promise.resolve(tauri).then(x33=>x33)).event = {}; })();",
    "Object.values({a33:tauri})[0].event = {};",
    "Object.entries({a33:tauri})[0][1].event = {};",
    "[tauri].map(mapper33)[0].event = {};",
    "[tauri].forEach(x33=>{x33.event={};});",
    "((x33)=>x33).apply(null,args33).event = {};",
    "const t33=tauri; t33.event = {};",
    "(async (s33,...v33)=>v33[0])`${tauri}`.event = {};",
    "(async (...a33)=>a33[0])(tauri).event = {};",
    "((x33)=>{x33.event={};})(foo33);",
    "const f33=(x33)=>{x33.event={};};"
  ];
  for (const code of [...namedInsertions,
      ...unitMutations]) {
    assert.ok(problemsOf(code).length > 0,
      'round33 bridge write not flagged: ' + code);
  }
  for (const code of greenForms) {
    assert.deepEqual(problemsOf(code), [],
      'legitimate spelling false-positive: ' + code);
  }
  // End to end on copies of the real texts: both
  // shipped pages stay green with the literal
  // contracts (widget 16 / settings 23, handler 32,
  // emit names = listen names), and every named form
  // inserted inside the IIFE before init() fails
  // analyzeWindow in both windows without being
  // counted.
  const widgetFiles = loadedFiles('index.html');
  const settingsFiles = loadedFiles('settings.html');
  const insertBeforeInit = (files, name, insertion) =>
    files.map((f) => {
      if (f.name !== name) return f;
      assert.ok(f.text.includes('\n  init();'),
        name + ' init() call found for insertion');
      return { name: f.name,
        text: f.text.replace('\n  init();',
          '\n  ' + insertion + '\n  init();') };
    });
  const rustFiles = rustSourceFiles();
  const handler = rustHandlerCommands(
    rustFiles.map((f) => f.text).join('\n'));
  assert.ok(handler, 'generate_handler found');
  const emit = analyzeRustEmit(rustFiles, EMIT_EXPECTED);
  const widgetBase = analyzeWindow('widget', widgetFiles,
    WIDGET_EXPECTED);
  assert.deepEqual(widgetBase.problems, [],
    'shipped widget page stays green');
  assert.equal(widgetBase.commands.size, 16,
    'widget contract still 16');
  assert.deepEqual(widgetBase.listenCounts,
    WIDGET_EXPECTED.listenCounts,
    'widget listen counts still exact');
  const settingsBase = analyzeWindow('settings',
    settingsFiles, SETTINGS_EXPECTED);
  assert.deepEqual(settingsBase.problems, [],
    'shipped settings page stays green');
  assert.equal(settingsBase.commands.size, 23,
    'settings contract still 23');
  assert.deepEqual(settingsBase.listenCounts,
    SETTINGS_EXPECTED.listenCounts,
    'settings listen counts still exact');
  assert.equal(handler.size, 32, 'handler still 32');
  assert.deepEqual(emit.problems, [],
    'shipped rust emit contract stays green');
  assert.deepEqual(emit.counts, EMIT_EXPECTED,
    'shipped rust emit counts still exact');
  assert.deepEqual(
    new Set(Object.keys(emit.counts)),
    new Set([...Object.keys(widgetBase.listenCounts),
      ...Object.keys(settingsBase.listenCounts)]),
    'emit names = listen names');
  for (const insertion of namedInsertions) {
    const widgetResult = analyzeWindow('widget',
      insertBeforeInit(widgetFiles, 'app.js', insertion),
      WIDGET_EXPECTED);
    assert.ok(widgetResult.problems.length > 0,
      'end-to-end app.js mutation caught: ' + insertion);
    assert.equal(widgetResult.commands.size, 16,
      'widget contract still 16 under mutation');
    assert.deepEqual(widgetResult.listenCounts,
      WIDGET_EXPECTED.listenCounts,
      'mutation is flagged, never counted');
    const settingsResult = analyzeWindow('settings',
      insertBeforeInit(settingsFiles, 'settings-app.js',
        insertion),
      SETTINGS_EXPECTED);
    assert.ok(settingsResult.problems.length > 0,
      'end-to-end settings-app.js mutation caught: ' +
      insertion);
    assert.equal(settingsResult.commands.size, 23,
      'settings contract still 23 under mutation');
    assert.deepEqual(settingsResult.listenCounts,
      SETTINGS_EXPECTED.listenCounts,
      'mutation is flagged, never counted');
    assert.equal(handler.size, 32,
      'handler still 32 under mutation');
    assert.deepEqual(emit.counts, EMIT_EXPECTED,
      'emit counts still exact under mutation');
  }
  // Green end to end: generic forms, the inert
  // child-shadow writes and the documented boundary
  // do not trip the gate in either window.
  const greenInsertion =
    'foo33.event = {};\n' +
    '  Object.create(tauri).event = {};\n' +
    '  Object.setPrototypeOf({}, tauri).event = {};\n' +
    '  ((s33,...v33)=>v33[0])`${foo33}`.event = {};\n' +
    '  Array.prototype.at.call([foo33],0).event = {};\n' +
    '  Function.prototype.call.call((x33)=>x33,null,' +
    'foo33).event = {};\n' +
    '  [].concat(foo33)[0].event = {};\n' +
    '  ((...a33)=>a33[0])(foo33).event = {};\n' +
    '  ((x33=tauri)=>x33)(foo33).event = {};\n' +
    '  [tauri].map(mapper33)[0].event = {};\n' +
    '  Object.values({ a33: tauri })[0].event = {};';
  assert.deepEqual(analyzeWindow('widget',
    insertBeforeInit(widgetFiles, 'app.js', greenInsertion),
    WIDGET_EXPECTED).problems, [],
    'generic/inert/boundary forms stay green (widget)');
  assert.deepEqual(analyzeWindow('settings',
    insertBeforeInit(settingsFiles, 'settings-app.js',
      greenInsertion),
    SETTINGS_EXPECTED).problems, [],
    'generic/inert/boundary forms stay green (settings)');
});

test('round34 contract) arguments object identity and ' +
    'template-tag body destructure judged', () => {
  // نادر 2: the implicit arguments object of a
  // non-arrow literal function/method invoked in
  // place extracted the bridge -- return
  // arguments[0] and arguments[1] with a second
  // argument, the call/apply/bind/Reflect.apply
  // spellings, an object method, a class static, a
  // generator yield, an async await, [...arguments]
  // and Array.from(arguments), a write in the body
  // (arguments[0].event = {}), a nested arrow
  // capturing the outer arguments, and a body
  // destructure (const [x] = arguments). نادر 1:
  // the one passing template-tag body form,
  // ((s, ...v) => { const [x] = v; return x; })
  // `${tauri}`, extracted it the same way; the rest
  // of that family (v.pop/slice/concat, ??, ternary,
  // Object, valueOf) was already caught and stays
  // caught below. All passed problems [] in both
  // windows with the contracts literal.
  // Judged context form: a tag arrow reading the
  // ambient arguments (((s) => arguments[0])
  // `${tauri}`) is green by right and stays green
  // below -- an arrow has no arguments of its own,
  // the interpolation never fills the ambient
  // object, and in both shipped windows the ambient
  // IIFE is invoked with no arguments, so
  // arguments[0] there is undefined, not the bridge.
  // The same arrow nested in a literal non-arrow
  // invocation captures that invocation's arguments
  // and is caught. A default parameter value never
  // fills arguments, the array methods arguments
  // does not have (at/pop/slice) stay green, a
  // parameter or top-level declaration named
  // arguments shadows the implicit object, and the
  // inert child-shadow write Object.create(tauri)
  // .event = {} stays green with the generic foo
  // forms and the documented dataflow/descriptor-map
  // boundary (an alias through a variable,
  // Object.values, a non-literal callback, .then,
  // Object.create(null, { a: { value: tauri } }).a).
  const problemsOf = (code) => {
    const scanned = scanJs(code);
    return [
      ...bridgeWriteProblems(scanned.code, scanned.blank),
      ...reflectKeyProblems(scanned.code, scanned.blank),
      ...bracketAccessProblems(scanned.code, scanned.blank),
      ...bridgeDestructureProblems(scanned.code,
        scanned.blank)
    ];
  };
  const namedInsertions = [
    "(function(){return arguments[0];})(tauri).event = {};",
    "(function(){return arguments[1];})(foo34,tauri).event = {};",
    "(function(){return arguments[0];}).call(null,tauri).event = {};",
    "(function(){return arguments[0];}).apply(null,[tauri]).event = {};",
    "(function(){return arguments[0];}).bind(null,tauri)().event = {};",
    "Reflect.apply(function(){return arguments[0];},null,[tauri]).event = {};",
    "({m34(){return arguments[0];}}).m34(tauri).event = {};",
    "(class{static m34(){return arguments[0];}}).m34(tauri).event = {};",
    "(function*(){yield arguments[0];})(tauri).next().value.event = {};",
    "(async () => { (await (async function(){return await arguments[0];})(tauri)).event = {}; })();",
    "(function(){return [...arguments][0];})(tauri).event = {};",
    "(function(){return Array.from(arguments)[0];})(tauri).event = {};",
    "(function(){arguments[0].event={};})(tauri);",
    "(function(){return (()=>arguments[0])();})(tauri).event = {};",
    "(function(){const [x34]=arguments;return x34;})(tauri).event = {};",
    "((s34,...v34)=>{const [x34]=v34;return x34;})`${tauri}`.event = {};"
  ];
  const unitMutations = [
    "(function(){return ()=>arguments[0];})(tauri)().event = {};",
    "(function(){(()=>{arguments[0].event={};})();})(tauri);",
    "(function(s34){return arguments[1];})`${tauri}`.event = {};",
    "({m34(s34){return arguments[1];}}).m34`${tauri}`.event = {};",
    "(class{static m34(){arguments[1].event={};}}).m34`${tauri}`;",
    "(function(){return ((s34)=>arguments[0])`${1}`;})(tauri).event = {};",
    "(function(x34){return arguments[0];})(tauri).event = {};",
    "(function(...a34){return arguments[0];})(tauri).event = {};",
    "(function({a34}){return arguments[0].a34;})({a34:tauri}).event = {};",
    "(function(a34=arguments[0]){return a34;})(tauri).event = {};",
    "(function(){return arguments;})(tauri)[0].event = {};",
    "(function(){return arguments['0'];})(tauri).event = {};",
    "(function*(){yield* arguments;})(tauri).next().value.event = {};",
    "(async () => { for await (const x34 of (async function*(){yield arguments[0];})(tauri)) x34.event={}; })();",
    "(function(){return [...arguments].pop();})(tauri).event = {};",
    "(function(){return arguments[0]??foo34;})(tauri).event = {};",
    "(function(){return true?arguments[0]:foo34;})(tauri).event = {};",
    "(function(){return Object(arguments[0]);})(tauri).event = {};",
    "(function(){return arguments[0].valueOf();})(tauri).event = {};",
    "Function.prototype.call.call(function(){return arguments[0];},null,tauri).event = {};",
    "((function(){return arguments[0];})).call(null,tauri).event = {};",
    "(function(){return arguments[0];}).bind(null)(tauri).event = {};",
    "(function(){return arguments[1];}).bind(null,foo34)(tauri).event = {};",
    "Reflect.apply(function(){return arguments[0];},null,{0:tauri,length:1}).event = {};",
    "(function(){return arguments[0];})(...[tauri]).event = {};",
    "(function(){return arguments[1];})(...xs34,tauri).event = {};",
    "(function(){return arguments[0];})?.(tauri).event = {};",
    "({m34(){return arguments[0];}}).m34.call(null,tauri).event = {};",
    "({m34(){arguments[0].event={};}}).m34(tauri);",
    "(class{static m34(){arguments[0].event={};}}).m34(tauri);",
    "new (class{m34(){return arguments[0];}})().m34(tauri).event = {};",
    "(class{static #m34(){return arguments[0];} static n34(){return this.#m34(tauri);}}).n34().event = {};",
    "({['m34'](){return arguments[0];}}).m34(tauri).event = {};",
    "(async () => { (await ({async m34(){return arguments[0];}}).m34(tauri)).event = {}; })();",
    "({*m34(){yield arguments[0];}}).m34(tauri).next().value.event = {};",
    "(function(){const [x34]=arguments;const y34=x34;return y34;})(tauri).event = {};",
    "((s34,...v34)=>{const [x34]=v34;const y34=x34;return y34;})`${tauri}`.event = {};",
    "(function(){delete arguments[0].event;})(tauri);",
    "Object.assign((function(){return arguments[0];})(tauri),{event:{}});",
    "new (function(){this.x34=arguments[0];})(tauri).x34.event = {};",
    "new (function(){const [x34]=arguments;this.x34=x34;})(tauri).x34.event = {};",
    "new (class{constructor(){this.x34=arguments[0];}})(tauri).x34.event = {};",
    "new (class{constructor(){const [x34]=arguments;this.x34=x34;}})(tauri).x34.event = {};",
    "(function(){let [x34]=arguments;return x34;})(tauri).event = {};",
    "(function(){var [x34]=arguments;return x34;})(tauri).event = {};",
    "(function(){const {0:x34}=arguments;return x34;})(tauri).event = {};",
    "(function(){const [...x34]=arguments;return x34[0];})(tauri).event = {};",
    "(function(){const x34=arguments[0];return x34;})(tauri).event = {};",
    "(function(){let x34;[x34]=arguments;return x34;})(tauri).event = {};",
    "(function(){let x34;x34=arguments[0];return x34;})(tauri).event = {};",
    "(function(){{const [x34]=arguments;return x34;}})(tauri).event = {};",
    "(function(){for(const x34 of arguments)return x34;})(tauri).event = {};",
    "(function(){for(const x34 of arguments)x34.event={};})(tauri);",
    "(function(){const [x34]=arguments;x34.event={};})(tauri);",
    "(function(){const [x34]=arguments;return ()=>x34;})(tauri)().event = {};",
    "(function(){return (()=>{const [x34]=arguments;return x34;})();})(tauri).event = {};",
    "((s34,...v34)=>{const [x34]=v34;x34.event={};})`${tauri}`;",
    "((s34,...v34)=>{let x34;[x34]=v34;return x34;})`${tauri}`.event = {};",
    "((s34,...v34)=>{{const [x34]=v34;return x34;}})`${tauri}`.event = {};",
    "((s34,...v34)=>{for(const x34 of v34)return x34;})`${tauri}`.event = {};",
    "((s34,...v34)=>{const {0:x34}=v34;return x34;})`${tauri}`.event = {};",
    "((s34,...v34)=>{const [...x34]=v34;return x34[0];})`${tauri}`.event = {};",
    "((s34,v34)=>{const x34=v34;return x34;})`${tauri}`.event = {};",
    "((x34)=>{const y34=x34;return y34;})(tauri).event = {};",
    "((x34)=>{let y34;y34=x34;return y34;})(tauri).event = {};",
    "((x34)=>{const [y34]=[x34];return y34;})(tauri).event = {};",
    "((...a34)=>{const [x34]=a34;return x34;})(tauri).event = {};",
    "((s34,...v34)=>v34.pop())`${tauri}`.event = {};",
    "((s34,...v34)=>v34.slice()[0])`${tauri}`.event = {};",
    "((s34,...v34)=>v34.concat()[0])`${tauri}`.event = {};",
    "((s34,...v34)=>v34[0]??foo34)`${tauri}`.event = {};",
    "((s34,...v34)=>true?v34[0]:foo34)`${tauri}`.event = {};",
    "((s34,...v34)=>Object(v34[0]))`${tauri}`.event = {};",
    "((s34,...v34)=>v34[0].valueOf())`${tauri}`.event = {};"
  ];
  const greenForms = [
    "foo34.event = {};",
    "(function(){return arguments[0];})(foo34).event = {};",
    "(function(){return arguments[0];})(...[foo34]).event = {};",
    "(function(){return arguments[1];})(tauri).event = {};",
    "(function(){return arguments.length;})(tauri).event = {};",
    "(function(){return arguments.at(0);})(tauri).event = {};",
    "(function(){return arguments.pop();})(tauri).event = {};",
    "(function(){return arguments.slice()[0];})(tauri).event = {};",
    "(function(x34=tauri){return arguments[0];})().event = {};",
    "(function(){return arguments[0];}).call(tauri).event = {};",
    "(function(arguments){return arguments[0];})([foo34]).event = {};",
    "((arguments)=>arguments[0])([foo34]).event = {};",
    "(function(){const arguments=[foo34];return arguments[0];})(tauri).event = {};",
    "((s34)=>arguments[0])`${tauri}`.event = {};",
    "(function(){return (()=>arguments[0])();})(foo34).event = {};",
    "(function(){return function(){return arguments[0];};})(tauri)(foo34).event = {};",
    "(function(){return {m34(){return arguments[0];}};})(tauri).m34(foo34).event = {};",
    "({get x34(){return arguments[0];}}).x34.event = {};",
    "(async function(){return arguments[0];})(tauri).event = {};",
    "(function(){arguments.event={};})(tauri);",
    "(function(){arguments[0]={};})(tauri);",
    "((s34,...v34)=>{const [x34]=v34;return x34;})`${foo34}`.event = {};",
    "((x34)=>{const y34=foo34;return y34;})(tauri).event = {};",
    "(function(){const [x34]=[foo34];return x34;})(tauri).event = {};",
    "((x34)=>{const [y34=tauri]=[foo34];return y34;})(foo34).event = {};",
    "Object.create(tauri).event = {};",
    "Object.setPrototypeOf({},tauri).event = {};",
    "((x34)=>{x34.event={};})(Object.create(tauri));",
    "(function(){arguments[0].event={};})(Object.create(tauri));",
    "((s34,...v34)=>{const [x34]=v34;x34.event={};})`${Object.create(tauri)}`;",
    "const t34=tauri; t34.event = {};",
    "const t34=tauri; ((x34)=>{const [y34]=[t34];return y34;})(foo34).event = {};",
    "Object.create(null,{a34:{value:tauri}}).a34.event = {};",
    "Object.values({a34:tauri})[0].event = {};",
    "[tauri].map(mapper34)[0].event = {};",
    "(async () => { (await Promise.resolve(tauri).then(x34=>x34)).event = {}; })();"
  ];
  for (const code of [...namedInsertions,
      ...unitMutations]) {
    assert.ok(problemsOf(code).length > 0,
      'round34 bridge write not flagged: ' + code);
  }
  for (const code of greenForms) {
    assert.deepEqual(problemsOf(code), [],
      'legitimate spelling false-positive: ' + code);
  }
  // End to end on copies of the real texts: both
  // shipped pages stay green with the literal
  // contracts (widget 16 / settings 23, handler 32,
  // emit names = listen names), and every named form
  // inserted inside the IIFE before init() fails
  // analyzeWindow in both windows without being
  // counted.
  const widgetFiles = loadedFiles('index.html');
  const settingsFiles = loadedFiles('settings.html');
  const insertBeforeInit = (files, name, insertion) =>
    files.map((f) => {
      if (f.name !== name) return f;
      assert.ok(f.text.includes('\n  init();'),
        name + ' init() call found for insertion');
      return { name: f.name,
        text: f.text.replace('\n  init();',
          '\n  ' + insertion + '\n  init();') };
    });
  const rustFiles = rustSourceFiles();
  const handler = rustHandlerCommands(
    rustFiles.map((f) => f.text).join('\n'));
  assert.ok(handler, 'generate_handler found');
  const emit = analyzeRustEmit(rustFiles, EMIT_EXPECTED);
  const widgetBase = analyzeWindow('widget', widgetFiles,
    WIDGET_EXPECTED);
  assert.deepEqual(widgetBase.problems, [],
    'shipped widget page stays green');
  assert.equal(widgetBase.commands.size, 16,
    'widget contract still 16');
  assert.deepEqual(widgetBase.listenCounts,
    WIDGET_EXPECTED.listenCounts,
    'widget listen counts still exact');
  const settingsBase = analyzeWindow('settings',
    settingsFiles, SETTINGS_EXPECTED);
  assert.deepEqual(settingsBase.problems, [],
    'shipped settings page stays green');
  assert.equal(settingsBase.commands.size, 23,
    'settings contract still 23');
  assert.deepEqual(settingsBase.listenCounts,
    SETTINGS_EXPECTED.listenCounts,
    'settings listen counts still exact');
  assert.equal(handler.size, 32, 'handler still 32');
  assert.deepEqual(emit.problems, [],
    'shipped rust emit contract stays green');
  assert.deepEqual(emit.counts, EMIT_EXPECTED,
    'shipped rust emit counts still exact');
  assert.deepEqual(
    new Set(Object.keys(emit.counts)),
    new Set([...Object.keys(widgetBase.listenCounts),
      ...Object.keys(settingsBase.listenCounts)]),
    'emit names = listen names');
  for (const insertion of namedInsertions) {
    const widgetResult = analyzeWindow('widget',
      insertBeforeInit(widgetFiles, 'app.js', insertion),
      WIDGET_EXPECTED);
    assert.ok(widgetResult.problems.length > 0,
      'end-to-end app.js mutation caught: ' + insertion);
    assert.equal(widgetResult.commands.size, 16,
      'widget contract still 16 under mutation');
    assert.deepEqual(widgetResult.listenCounts,
      WIDGET_EXPECTED.listenCounts,
      'mutation is flagged, never counted');
    const settingsResult = analyzeWindow('settings',
      insertBeforeInit(settingsFiles, 'settings-app.js',
        insertion),
      SETTINGS_EXPECTED);
    assert.ok(settingsResult.problems.length > 0,
      'end-to-end settings-app.js mutation caught: ' +
      insertion);
    assert.equal(settingsResult.commands.size, 23,
      'settings contract still 23 under mutation');
    assert.deepEqual(settingsResult.listenCounts,
      SETTINGS_EXPECTED.listenCounts,
      'mutation is flagged, never counted');
    assert.equal(handler.size, 32,
      'handler still 32 under mutation');
    assert.deepEqual(emit.counts, EMIT_EXPECTED,
      'emit counts still exact under mutation');
  }
  // Green end to end: generic forms, the ambient
  // tag-arrow arguments reading, the inert
  // child-shadow write and the documented boundary
  // do not trip the gate in either window.
  const greenInsertion =
    'foo34.event = {};\n' +
    '  ((s34)=>arguments[0])`${tauri}`.event = {};\n' +
    '  (function(){return arguments[0];})(foo34)' +
    '.event = {};\n' +
    '  ((s34,...v34)=>{const [x34]=v34;return x34;})' +
    '`${foo34}`.event = {};\n' +
    '  Object.create(tauri).event = {};\n' +
    '  Object.setPrototypeOf({}, tauri).event = {};\n' +
    '  Object.create(null,{a34:{value:tauri}}).a34' +
    '.event = {};\n' +
    '  const t34=tauri; t34.event = {};\n' +
    '  [tauri].map(mapper34)[0].event = {};\n' +
    '  Object.values({ a34: tauri })[0].event = {};';
  assert.deepEqual(analyzeWindow('widget',
    insertBeforeInit(widgetFiles, 'app.js', greenInsertion),
    WIDGET_EXPECTED).problems, [],
    'generic/ambient/inert/boundary forms stay green ' +
    '(widget)');
  assert.deepEqual(analyzeWindow('settings',
    insertBeforeInit(settingsFiles, 'settings-app.js',
      greenInsertion),
    SETTINGS_EXPECTED).problems, [],
    'generic/ambient/inert/boundary forms stay green ' +
    '(settings)');
});
