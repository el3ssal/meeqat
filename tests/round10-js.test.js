'use strict';
// Round 10 JS batch (audit 2026-12-23 round 10, frontend):
// sticky visible widget failure messages (medium 1), an
// independent location-choice counter in Settings (medium
// 2), pre-click baseline / suspect-echo handling for the
// widget import retry (medium 3), small items 1-6 (late
// play() identity, section messages following language,
// context-menu repositioning on growth, CmdOrCtrl duplicate
// modifiers, parseBackup strictness, null longitude), and
// the retry_exhausted contract with the Rust batch.
// Both windows run in a vm against a light fake DOM and a
// shared fake Rust store, so the races are exercised, not
// grepped (harness adapted from round9-js.test.js).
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
  const faceMsg = mk('p', 'widget-message');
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
  const invoke = makeInvoke(store, calls, 'widget', overrides);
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


// ---------- medium 1: sticky visible widget failures ----------
test('medium1) tracking failure is sticky, visible, dismissible', async () => {
  const store = makeStore();
  const calls = [];
  let attempts = 0;
  const widget = createWidget(store, calls, {
    set_tracking_prayer: (args) => {
      attempts++;
      if (attempts <= 2) throw 'io_error';
      store.tracking[args.dateKey][args.prayer] = args.value;
      return storeShell(store);
    }
  });
  await tick();
  widget.trackingBtn('fajr').click();
  await tick();
  // Visible on the widget face, not only in the closed menu.
  assert.equal(widget.els['widget-message'].hidden, false);
  assert.equal(widget.els['widget-message'].textContent,
    I.t('ar', 'trackingSaveFailed'));
  assert.equal(widget.els['menu-error'].textContent,
    I.t('ar', 'trackingSaveFailed'));
  // Opening the menu (refreshShell) must not erase it unread.
  widget.els.widget.fire('contextmenu',
    { preventDefault() {}, clientX: 100, clientY: 100 });
  await tick();
  assert.equal(widget.els['context-menu'].hidden, false);
  assert.equal(widget.els['menu-error'].textContent,
    I.t('ar', 'trackingSaveFailed'));
  assert.equal(widget.els['widget-message'].hidden, false);
  // Nor does a settings-changed broadcast re-read.
  widget.fireEvent('settings-changed', null);
  await tick();
  assert.equal(widget.els['widget-message'].textContent,
    I.t('ar', 'trackingSaveFailed'));
  // Click dismisses it.
  widget.els['widget-message'].click();
  assert.equal(widget.els['widget-message'].hidden, true);
  assert.equal(widget.els['menu-error'].textContent, '');
  // A repeat failure shows again; the same operation then
  // succeeding clears it without a click.
  widget.trackingBtn('fajr').click();
  await tick();
  assert.equal(widget.els['widget-message'].hidden, false);
  widget.trackingBtn('fajr').click();
  await tick();
  assert.equal(attempts, 3);
  assert.equal(store.tracking[TODAY].fajr, true);
  assert.equal(widget.els['widget-message'].hidden, true);
  assert.equal(widget.els['menu-error'].textContent, '');
});

test('medium1) tracking_disabled / record_full / import exhaustion stick', async () => {
  for (const [code, key] of [['tracking_disabled', 'trackingDisabled'],
    ['tracking_record_full', 'trackingRecordFull']]) {
    const store = makeStore();
    const widget = createWidget(store, [], {
      set_tracking_prayer: () => { throw code; }
    });
    await tick();
    widget.trackingBtn('fajr').click();
    await tick();
    assert.equal(widget.els['widget-message'].hidden, false, code);
    assert.equal(widget.els['widget-message'].textContent,
      I.t('ar', key), code);
    widget.fireEvent('settings-changed', null);
    await tick();
    assert.equal(widget.els['widget-message'].textContent,
      I.t('ar', key), code + ' survives broadcast');
  }
  // Import refusal through every bounded retry: the final
  // failure is sticky and visible, not erased by menu open.
  const store = makeStore();
  const widget = createWidget(store, [], {
    set_tracking_prayer: () => { throw 'import_in_progress'; }
  });
  await tick();
  widget.trackingBtn('fajr').click();
  await tick();
  for (const delay of [1000, 2000, 4000, 8000, 15000]) {
    widget.runTimersMs(delay);
    await tick();
  }
  assert.equal(widget.els['widget-message'].hidden, false);
  assert.equal(widget.els['widget-message'].textContent,
    I.t('ar', 'importInProgress'));
  widget.els.widget.fire('contextmenu',
    { preventDefault() {}, clientX: 100, clientY: 100 });
  await tick();
  assert.equal(widget.els['menu-error'].textContent,
    I.t('ar', 'importInProgress'));
});

// ---------- medium 3: baseline echo vs applied import ----------
test('medium3) pre-import echo does not cancel the retry; cancel keeps mark', async () => {
  const store = makeStore();
  const calls = [];
  let importing = true;
  let markAttempts = 0;
  const widget = createWidget(store, calls, {
    set_tracking_prayer: (args) => {
      markAttempts++;
      if (importing) throw 'import_in_progress';
      store.tracking[args.dateKey][args.prayer] = args.value;
      return storeShell(store);
    },
    save_settings: () => {
      if (importing) throw 'import_in_progress';
      return storeShell(store);
    }
  });
  await tick();
  // Mark during the import dialog: refused, retry armed.
  widget.trackingBtn('fajr').click();
  await tick();
  assert.equal(markAttempts, 1);
  // A broadcast fetches the PRE-import shell (Fajr unmarked,
  // the pre-click baseline). It must not cancel the retry.
  widget.fireEvent('settings-changed', null);
  await tick();
  assert.ok(!widget.trackingBtn('fajr').className.includes('done'));
  // First retry: probe proves the import slot is still held,
  // so the echo was pre-import and the retry survives.
  widget.runTimersMs(1000);
  await tick();
  assert.equal(markAttempts, 1); // probed, not re-sent blindly
  // Next retry probes again while the dialog is open: the
  // suspect flag survives an 'importing' probe (round 12),
  // so the mark is still not re-sent blindly — the probe
  // alone proves the slot is held.
  widget.runTimersMs(2000);
  await tick();
  assert.equal(markAttempts, 1);
  // Import cancelled (counter unmoved): the probe reports
  // free and the surviving retry lands the mark.
  importing = false;
  widget.runTimersMs(4000);
  await tick();
  assert.equal(markAttempts, 2);
  assert.equal(store.tracking[TODAY].fajr, true);
  assert.ok(widget.trackingBtn('fajr').className.includes('done'));
  assert.equal(widget.els['widget-message'].hidden, true);
});

test('medium3) applied import still wins over the pending mark', async () => {
  const store = makeStore();
  const calls = [];
  let importing = true;
  let markAttempts = 0;
  const widget = createWidget(store, calls, {
    set_tracking_prayer: (args) => {
      markAttempts++;
      if (importing) throw 'import_in_progress';
      store.tracking[args.dateKey][args.prayer] = args.value;
      return storeShell(store);
    },
    save_settings: () => {
      if (importing) throw 'import_in_progress';
      return storeShell(store);
    }
  });
  await tick();
  widget.trackingBtn('fajr').click();
  await tick();
  // Import APPLIES with Fajr unmarked; its broadcast shell
  // carries the baseline value AND the moved applied-import
  // counter, and the slot is now free.
  importing = false;
  store.importCount++;
  widget.fireEvent('settings-changed', null);
  await tick();
  widget.runTimersMs(1000);
  await tick();
  // Retry cancelled before re-sending, visibly (sticky).
  assert.equal(markAttempts, 1);
  assert.equal(store.tracking[TODAY].fajr, false);
  assert.equal(widget.els['widget-message'].hidden, false);
  assert.equal(widget.els['widget-message'].textContent,
    I.t('ar', 'widgetChangeSuperseded'));
});

test('medium3) autostart echo during import, then cancel, toggle lands', async () => {
  const store = makeStore();
  const calls = [];
  let importing = true;
  let attempts = 0;
  const widget = createWidget(store, calls, {
    set_autostart: (args) => {
      attempts++;
      if (importing) throw 'import_in_progress';
      store.shellOver.autostart = args.enabled;
      return storeShell(store);
    },
    save_settings: () => {
      if (importing) throw 'import_in_progress';
      return storeShell(store);
    }
  });
  await tick();
  const btn = widget.menuBtn('autostart');
  widget.els['context-menu'].fire('click', { target: btn });
  await tick();
  assert.equal(attempts, 1);
  // Pre-import echo: autostart still at its baseline (true).
  widget.fireEvent('settings-changed', null);
  await tick();
  widget.runTimersMs(1000); // probe: slot still held, retry lives
  await tick();
  assert.equal(attempts, 1);
  importing = false; // import cancelled
  widget.runTimersMs(2000);
  await tick();
  assert.equal(attempts, 2);
  assert.equal(store.shellOver.autostart, false);
  assert.equal(btn.querySelectorAll('[data-check]')[0].textContent, '');
  assert.equal(widget.els['widget-message'].hidden, true);
});

// ---------- medium 2: independent location-choice counter ----------
function syncPayload(store, over = {}) {
  return Object.assign({
    location_label: 'بنها، مصر', location_kind: 'city',
    latitude: 30.4668, longitude: 31.1848, timezone: 'Africa/Cairo',
    method: 5, scale: 1, generation: ++store.gen, days: {}
  }, over);
}
test('medium2) Asr/method change during geolocation keeps the fix', async () => {
  const store = makeStore();
  const calls = [];
  let geoSuccess = null;
  const settings = createSettings(store, calls, {
    set_asr_school: () => syncPayload(store),
    set_calc_method: () => syncPayload(store),
    sync_location: () => syncPayload(store,
      { location_label: 'موقعي الحالي', location_kind: 'coords' })
  }, {
    geolocation: {
      getCurrentPosition(success) { geoSuccess = success; }
    }
  });
  await tick();
  settings.els['btn-current-location'].click();
  assert.ok(geoSuccess, 'geolocation requested');
  // Change Asr school AND calc method while the fix pends:
  // neither is a location choice, so neither may drop it.
  settings.els['sel-asr-school'].value = '1';
  settings.els['sel-asr-school'].fire('change');
  await tick();
  settings.els['sel-calc-method'].value = '3';
  settings.els['sel-calc-method'].fire('change');
  await tick();
  geoSuccess({ coords: { latitude: 30.5, longitude: 31.2 } });
  await tick();
  const syncs = settings.callsFor('sync_location');
  assert.equal(syncs.length, 1);
  assert.equal(syncs[0].args.location.kind, 'coords');
  assert.notEqual(settings.els['panel-message'].textContent,
    I.t('ar', 'geoCancelledByBackup'));
});

test('medium2) an actual location sync still supersedes a pending fix', async () => {
  const store = makeStore();
  const calls = [];
  let geoSuccess = null;
  const settings = createSettings(store, calls, {
    sync_location: () => syncPayload(store)
  }, {
    geolocation: {
      getCurrentPosition(success) { geoSuccess = success; }
    }
  });
  await tick();
  settings.els['btn-current-location'].click();
  assert.ok(geoSuccess);
  // A real location choice (city search) lands meanwhile.
  settings.els['input-city'].value = 'Benha';
  settings.els['input-country'].value = 'Egypt';
  settings.els['btn-search'].click();
  await tick();
  assert.equal(settings.callsFor('sync_location').length, 1);
  geoSuccess({ coords: { latitude: 30.5, longitude: 31.2 } });
  await tick();
  // The stale fix is dropped with the cancellation message.
  assert.equal(settings.callsFor('sync_location').length, 1);
  assert.equal(settings.els['panel-message'].textContent,
    I.t('ar', 'geoCancelledByBackup'));
});

// ---------- retry_exhausted contract ----------
test('retry_exhausted) sync exhaustion is shown, superseded stays silent', async () => {
  const store = makeStore();
  const calls = [];
  let outcome = 'superseded';
  const settings = createSettings(store, calls, {
    sync_location: () => { throw outcome; }
  });
  await tick();
  settings.els['input-city'].value = 'Benha';
  settings.els['input-country'].value = 'Egypt';
  settings.els['btn-search'].click();
  await tick();
  assert.equal(settings.els['panel-message'].textContent, '');
  outcome = 'retry_exhausted';
  settings.els['btn-search'].click();
  await tick();
  assert.equal(settings.els['panel-message'].textContent,
    I.t('ar', 'syncRetryFailed'));
  // The message follows a language change too (small 2).
  settings.els['sel-language'].value = 'en';
  settings.els['sel-language'].fire('change');
  await tick();
  assert.equal(settings.els['panel-message'].textContent,
    I.t('en', 'syncRetryFailed'));
});
test('retry_exhausted) syncRetryFailed exists in all six languages', () => {
  for (const lang of ['ar', 'en', 'ur', 'id', 'tr', 'fr']) {
    assert.ok(I.STRINGS[lang].syncRetryFailed, lang);
    assert.notEqual(I.STRINGS[lang].syncRetryFailed, 'syncRetryFailed');
  }
});

// ---------- small 1: late play() must not stop a newer adhan ----------
function adhanRaceWidget(playQueue, nowRef) {
  const store = makeStore({ enabled: false });
  const calls = [];
  const audios = [];
  class FakeAudio {
    constructor() {
      this.paused = 0; this.currentTime = 0; this.volume = 1;
      this.playCalls = 0;
      audios.push(this);
    }
    addEventListener() {}
    play() { this.playCalls++; return playQueue.shift()(); }
    pause() { this.paused++; }
  }
  const widget = createWidget(store, calls, {
    get_shell_state: () => storeShell(store,
      { adhan_enabled: true, tracking_enabled: false }),
    load_state: () => ({
      location_label: 'Test City', location_kind: 'city',
      latitude: null, longitude: null, timezone: 'UTC',
      method: 5, scale: 1, generation: ++store.gen,
      days: { '2026-12-23': { fajr: '12:00', sunrise: '12:30',
        dhuhr: '12:01', asr: '14:00', maghrib: '15:00',
        isha: '16:00' } }
    }),
    claim_adhan: () => 'claimed',
    send_prayer_notification: () => true
  }, { Audio: FakeAudio, nowRef });
  return { widget, audios };
}
test('small1) late play() resolve does not pause a newer adhan', async () => {
  const nowRef = { ms: Date.UTC(2026, 11, 23, 12, 0, 10) };
  const first = deferred();
  const second = deferred();
  const { widget, audios } = adhanRaceWidget(
    [() => first.promise, () => second.promise], nowRef);
  await tick();
  widget.runInterval(1000); // Fajr due, play() pending
  await tick();
  assert.equal(audios[0].playCalls, 1);
  // User stops before playback starts; Dhuhr comes due a
  // minute later and starts on the same element.
  widget.fireWindow('keydown', { key: 'Escape' });
  const pausedAfterStop = audios[0].paused;
  nowRef.ms = Date.UTC(2026, 11, 23, 12, 1, 10);
  widget.runInterval(1000);
  await tick();
  assert.equal(audios[0].playCalls, 2);
  second.resolve();
  await tick();
  assert.equal(widget.els['menu-stop-adhan'].hidden, false);
  // The first play() finally resolves: it must not pause
  // the newer adhan or hide its stop UI.
  first.resolve();
  await tick();
  assert.equal(audios[0].paused, pausedAfterStop);
  assert.equal(widget.els['menu-stop-adhan'].hidden, false);
});
test('small1) late play() rejection does not pause a newer adhan', async () => {
  const nowRef = { ms: Date.UTC(2026, 11, 23, 12, 0, 10) };
  const first = deferred();
  const second = deferred();
  const { widget, audios } = adhanRaceWidget(
    [() => first.promise, () => second.promise], nowRef);
  await tick();
  widget.runInterval(1000);
  await tick();
  widget.fireWindow('keydown', { key: 'Escape' });
  const pausedAfterStop = audios[0].paused;
  nowRef.ms = Date.UTC(2026, 11, 23, 12, 1, 10);
  widget.runInterval(1000);
  await tick();
  second.resolve();
  await tick();
  assert.equal(widget.els['menu-stop-adhan'].hidden, false);
  first.reject(new Error('autoplay refused'));
  await tick();
  assert.equal(audios[0].paused, pausedAfterStop);
  assert.equal(widget.els['menu-stop-adhan'].hidden, false);
  assert.equal(audios[0].playCalls, 2); // no stale retry queued
});

// ---------- small 2: section messages follow language ----------
test('small2) section/panel/shortcut messages re-render on language change', async () => {
  const store = makeStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    set_reminder_enabled: () => { throw 'io_error'; }
  });
  await tick();
  // Panel (location) message.
  settings.els['btn-search'].click(); // empty city/country
  assert.equal(settings.els['panel-message'].textContent,
    I.t('ar', 'enterCityCountry'));
  // Adhan section message from a failed reminder save.
  settings.els['chk-reminder'].checked = true;
  settings.els['chk-reminder'].fire('change');
  await tick();
  assert.equal(settings.sectionMessage('adhan'),
    I.t('ar', 'reminderFailed'));
  // Shortcut problem message + error line.
  settings.els['input-shortcut-toggle'].value = 'Ctrl+C';
  settings.els['input-shortcut-toggle'].fire('change');
  settings.runTimersMs(300); // debounced feature save
  await tick();
  assert.equal(settings.els['shortcut-error'].textContent,
    I.t('ar', 'shortcutDangerous'));
  assert.equal(settings.sectionMessage('shortcuts'),
    I.t('ar', 'shortcutDangerous'));
  // Switch language: every ready-made message follows.
  settings.els['sel-language'].value = 'en';
  settings.els['sel-language'].fire('change');
  await tick();
  assert.equal(settings.els['panel-message'].textContent,
    I.t('en', 'enterCityCountry'));
  assert.equal(settings.sectionMessage('adhan'),
    I.t('en', 'reminderFailed'));
  assert.equal(settings.els['shortcut-error'].textContent,
    I.t('en', 'shortcutDangerous'));
  assert.equal(settings.sectionMessage('shortcuts'),
    I.t('en', 'shortcutDangerous'));
});

// ---------- small 3: context menu re-clamps when it grows ----------
test('small3) open context menu repositions after growing', async () => {
  const store = makeStore();
  const widget = createWidget(store, [], {});
  await tick();
  const menu = widget.els['context-menu'];
  menu.offsetWidth = 300;
  menu.offsetHeight = 200;
  widget.els.widget.fire('contextmenu',
    { preventDefault() {}, clientX: 870, clientY: 480 });
  await tick();
  assert.equal(menu.hidden, false);
  assert.equal(menu.style.left, '572px'); // 880-300-8
  assert.equal(menu.style.top, '286px'); // 494-200-8
  // Menu grows while open (failure line / stop button): a
  // shell re-render re-clamps it inside the widget.
  menu.offsetHeight = 400;
  widget.fireEvent('settings-changed', null);
  await tick();
  assert.equal(menu.style.top, '86px'); // 494-400-8
  assert.equal(menu.style.left, '572px');
});

// ---------- small 4: CmdOrCtrl + explicit Ctrl/Super ----------
test('small4) CmdOrCtrl with explicit Ctrl/Super is refused, never duplicated', () => {
  for (const opts of [{}, { mac: true }]) {
    assert.equal(S.validateShortcut('CmdOrCtrl+Ctrl+M', opts), 'invalid');
    assert.equal(S.validateShortcut('CmdOrCtrl+Super+M', opts), 'invalid');
    assert.equal(S.validateShortcut('CmdOrCtrl+Cmd+M', opts), 'invalid');
    assert.equal(S.validateShortcut('CommandOrControl+Control+M', opts),
      'invalid');
    assert.equal(S.normalizeShortcutText('CmdOrCtrl+Ctrl+M', opts), null);
    assert.equal(S.normalizeShortcutText('CmdOrCtrl+Super+M', opts), null);
    // The portable form itself stays valid on both platforms.
    assert.equal(S.validateShortcut('CmdOrCtrl+Alt+M', opts), null);
    assert.equal(S.normalizeShortcutText('CmdOrCtrl+Alt+M', opts),
      'CmdOrCtrl+Alt+M');
  }
  // Plain repeated modifiers still collapse to one.
  assert.equal(S.normalizeShortcutText('Ctrl+Ctrl+Alt+M'), 'Ctrl+Alt+M');
  assert.equal(S.validateShortcut('Ctrl+Ctrl+Alt+M'), null);
});

// ---------- small 5: parseBackup strictness mirrors Rust ----------
test('small5) parseBackup refuses array settings and overlong shortcuts', () => {
  const wrap = (settings) => JSON.stringify(
    { app: 'meeqat', version: 1, settings });
  assert.equal(S.parseBackup(wrap([])), null);
  assert.equal(S.parseBackup(wrap('nope')), null);
  assert.equal(S.parseBackup(wrap(
    { shortcut_toggle: 'Ctrl+Alt+' + 'M'.repeat(60) })), null);
  assert.equal(S.parseBackup(wrap(
    { shortcut_stop: 'x'.repeat(65) })), null);
  // Exactly at the Rust cap (64 trimmed) still parses.
  const atCap = S.parseBackup(wrap(
    { shortcut_toggle: ' ' + 'x'.repeat(64) + ' ' }));
  assert.ok(atCap);
  assert.equal(atCap.shortcut_toggle.length, 64);
  // A normal backup is untouched.
  const ok = S.parseBackup(wrap({ shortcut_toggle: 'Ctrl+Alt+M' }));
  assert.equal(ok.shortcut_toggle, 'Ctrl+Alt+M');
});

// ---------- small 6: null longitude is a missing location ----------
test('small6) latitude with null longitude dashes, never Greenwich', async () => {
  const store = makeStore();
  const widget = createWidget(store, [], {
    load_state: () => ({
      location_label: 'Nowhere', location_kind: 'city',
      latitude: 30.4668, longitude: null, timezone: 'Africa/Cairo',
      method: 5, scale: 1, generation: ++store.gen,
      days: {}, source: 'offline'
    })
  });
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.els['count-main'].textContent, '--:--');
  const row = widget.els['col-right'].querySelectorAll('.row')[0];
  assert.equal(row.querySelector('.time').textContent, '--:--');
});
