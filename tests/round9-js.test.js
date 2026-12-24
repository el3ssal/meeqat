'use strict';
// Round 9 JS batch (audit 2026-12-23 round 9, frontend):
// claim_adhan verdicts 'claimed'/'already'/'disabled' (medium
// 2), a superseded widget import-retry cancels visibly
// (medium 1), plus small items 1-6 and 8 (geolocation drop
// message, backup focus restore, slider drag protection,
// bounded scale-save retry, tracking save error line,
// stylesheet-load banner, map pruning). Small 7 (Wayland
// warning language) is the Rust batch's.
// Both windows run in a vm against a light fake DOM and a
// shared fake Rust store, so the races are exercised, not
// grepped (harness adapted from round8-js.test.js).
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
    this.style = { props: {}, setProperty(k, v) { this.props[k] = v; } };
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

// ---------- medium 2: claim_adhan verdicts ----------
function adhanWidget(claimHandler, playQueue) {
  const store = makeStore({ enabled: false });
  const calls = [];
  const audios = [];
  let adhanEnabled = true;
  class FakeAudio {
    constructor() {
      this.paused = 0; this.currentTime = 0; this.volume = 1;
      audios.push(this);
    }
    addEventListener() {}
    play() { return playQueue.shift()(); }
    pause() { this.paused++; }
  }
  const widget = createWidget(store, calls, {
    get_shell_state: () => storeShell(store,
      { adhan_enabled: adhanEnabled, tracking_enabled: false }),
    load_state: () => ({
      location_label: 'Test City', location_kind: 'city',
      latitude: null, longitude: null, timezone: 'UTC',
      method: 5, scale: 1, generation: ++store.gen,
      days: { '2026-12-23': { fajr: '12:00', sunrise: '12:30',
        dhuhr: '13:00', asr: '14:00', maghrib: '15:00',
        isha: '16:00' } }
    }),
    claim_adhan: claimHandler,
    send_prayer_notification: () => true
  }, { Audio: FakeAudio, fixedNowMs: Date.UTC(2026, 11, 23, 12, 0, 10) });
  return { widget, audios,
    setAdhanEnabled: (v) => { adhanEnabled = v; } };
}

test('medium2) re-enable before a disabled verdict re-queues in the minute', async () => {
  const claim = deferred();
  const verdicts = [claim.promise, 'claimed'];
  let plays = 0;
  const { widget, audios, setAdhanEnabled } = adhanWidget(
    () => verdicts.shift(),
    [() => { plays++; return Promise.resolve(); },
     () => { plays++; return Promise.resolve(); }]);
  await tick();
  widget.runInterval(1000); // Fajr due: play starts, claim pending
  await tick();
  assert.equal(plays, 1);
  assert.equal(widget.callsFor('claim_adhan').length, 1);
  // Disabled, then RE-ENABLED, both before the claim verdict
  // arrives. Rust checked while disabled, so it says so.
  setAdhanEnabled(false);
  widget.fireEvent('settings-changed', null);
  await tick();
  setAdhanEnabled(true);
  widget.fireEvent('settings-changed', null);
  await tick();
  claim.resolve('disabled');
  await tick();
  // Current playback stopped, local claim released despite
  // the adhan being enabled now: the next tick re-queues it
  // inside the same prayer minute.
  assert.ok(audios[0].paused >= 1);
  widget.runInterval(1000);
  await tick();
  assert.equal(plays, 2);
  assert.equal(widget.callsFor('claim_adhan').length, 2);
  // 'claimed' lets the second playback finish: no more plays.
  widget.runInterval(1000);
  await tick();
  assert.equal(plays, 2);
});

test('medium2) already verdict with a momentary disable keeps the claim', async () => {
  const claim = deferred();
  let plays = 0;
  const { widget, audios, setAdhanEnabled } = adhanWidget(
    () => claim.promise,
    [() => { plays++; return Promise.resolve(); },
     () => { plays++; return Promise.resolve(); }]);
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(plays, 1);
  // Momentary disable while the verdict is in flight; Rust
  // had already claimed this prayer for another instance.
  setAdhanEnabled(false);
  widget.fireEvent('settings-changed', null);
  await tick();
  claim.resolve('already');
  await tick();
  assert.ok(audios[0].paused >= 1);
  // Re-enabling inside the minute must NOT replay it: the
  // local claim survived the disabled moment.
  setAdhanEnabled(true);
  widget.fireEvent('settings-changed', null);
  await tick();
  widget.runInterval(1000);
  widget.runInterval(1000);
  await tick();
  assert.equal(plays, 1);
  assert.equal(widget.callsFor('claim_adhan').length, 1);
});

test('medium2) claimed verdict lets playback finish, legacy false unchanged', async () => {
  let plays = 0;
  const claimedRun = adhanWidget(() => 'claimed',
    [() => { plays++; return Promise.resolve(); }]);
  await tick();
  claimedRun.widget.runInterval(1000);
  await tick();
  assert.equal(plays, 1);
  assert.equal(claimedRun.audios[0].paused, 0);
  claimedRun.widget.runInterval(1000);
  await tick();
  assert.equal(plays, 1);
  // Legacy boolean false while enabled = already-claimed:
  // stops, keeps the claim (round-8 behaviour).
  let legacyPlays = 0;
  const legacy = adhanWidget(() => false,
    [() => { legacyPlays++; return Promise.resolve(); },
     () => { legacyPlays++; return Promise.resolve(); }]);
  await tick();
  legacy.widget.runInterval(1000);
  await tick();
  assert.equal(legacyPlays, 1);
  assert.ok(legacy.audios[0].paused >= 1);
  legacy.widget.runInterval(1000);
  await tick();
  assert.equal(legacyPlays, 1);
});

// ---------- medium 1: superseded retry cancels visibly ----------
test('medium1) import shell superseding a tracking retry says so', async () => {
  const store = makeStore();
  const calls = [];
  let markAttempts = 0;
  const widget = createWidget(store, calls, {
    set_tracking_prayer: (args) => {
      markAttempts++;
      if (markAttempts === 1) throw 'import_in_progress';
      store.tracking[args.dateKey][args.prayer] = args.value;
      return storeShell(store);
    }
  });
  await tick();
  // Mark Fajr during the import: refused, retry armed,
  // optimistic mark on screen.
  widget.trackingBtn('fajr').click();
  await tick();
  assert.equal(markAttempts, 1);
  assert.ok(widget.trackingBtn('fajr').className.includes('done'));
  // The import itself lands with Fajr unmarked (counter
  // moves, as in Rust); its shell broadcast supersedes the
  // retry (no Settings change).
  store.importCount++;
  widget.fireEvent('settings-changed', null);
  await tick();
  assert.ok(!widget.trackingBtn('fajr').className.includes('done'));
  // Retry fires: cancels without re-sending (no stomp), and
  // the menu line explains instead of silence.
  widget.runTimersMs(1000);
  await tick();
  assert.equal(markAttempts, 1);
  assert.equal(store.tracking[TODAY].fajr, false);
  assert.ok(!widget.trackingBtn('fajr').className.includes('done'));
  assert.equal(widget.els['menu-error'].textContent,
    I.t('ar', 'widgetChangeSuperseded'));
});

test('medium1) import shell superseding an autostart retry says so', async () => {
  const store = makeStore();
  const calls = [];
  let attempts = 0;
  const widget = createWidget(store, calls, {
    set_autostart: (args) => {
      attempts++;
      if (attempts === 1) throw 'import_in_progress';
      store.shellOver.autostart = args.enabled;
      return storeShell(store);
    }
  });
  await tick();
  const btn = widget.menuBtn('autostart');
  widget.els['context-menu'].fire('click', { target: btn });
  await tick();
  assert.equal(attempts, 1);
  // Import applied autostart=true (counter moves); its
  // shell reaches us and supersedes the pending retry.
  store.importCount++;
  store.shellOver.autostart = true;
  widget.fireEvent('settings-changed', null);
  await tick();
  widget.runTimersMs(1000);
  await tick();
  assert.equal(attempts, 1);
  assert.equal(btn.querySelectorAll('[data-check]')[0].textContent, '✓');
  assert.equal(widget.els['menu-error'].textContent,
    I.t('ar', 'widgetChangeSuperseded'));
});

// ---------- small 1: geolocation vs backup is never silent ----------
// Round 12: arming/exporting alone no longer cancels a
// pending fix (the epoch bumps only at import confirm, and
// is restored when no import happens). Exporting while a
// fix is outstanding is refused visibly instead of
// capturing the old place, and the fix still lands.
test('small1) export during a pending fix refuses visibly, fix lands', async () => {
  const store = makeStore();
  const calls = [];
  let geoSuccess = null;
  const settings = createSettings(store, calls, {
    export_settings: () => true,
    sync_location: () => ({
      location_label: 'بنها، مصر', location_kind: 'coords',
      latitude: 30.0, longitude: 31.0, timezone: 'Africa/Cairo',
      method: 5, scale: 1, generation: ++store.gen, days: {}
    })
  }, { geolocation: {
    getCurrentPosition: (ok) => { geoSuccess = ok; }
  } });
  await tick();
  settings.els['btn-current-location'].click();
  assert.ok(geoSuccess, 'geolocation request pending');
  // Export while the fix is outstanding: refused visibly,
  // nothing exported with the stale place.
  settings.els['btn-export-settings'].click();
  await tick();
  assert.equal(settings.callsFor('export_settings').length, 0);
  assert.equal(settings.sectionMessage('shortcuts'),
    I.t('ar', 'exportWaitingLocation'));
  // The fix lands and syncs — not dropped as cancelled.
  geoSuccess({ coords: { latitude: 30.0, longitude: 31.0 } });
  await tick();
  assert.equal(settings.callsFor('sync_location').length, 1);
  assert.equal(settings.callsFor('sync_location')[0].args.location.kind,
    'coords');
  assert.notEqual(settings.els['panel-message'].textContent,
    I.t('ar', 'geoCancelledByBackup'));
  // With the fix settled, export works again.
  settings.els['btn-export-settings'].click();
  await tick();
  assert.equal(settings.callsFor('export_settings').length, 1);
});

test('small1) error landing after import arm shows the real error', async () => {
  const store = makeStore();
  const calls = [];
  let geoError = null;
  const settings = createSettings(store, calls, {
    sync_location: () => { throw 'must not be called'; }
  }, { geolocation: {
    getCurrentPosition: (ok, err) => { geoError = err; }
  } });
  await tick();
  settings.els['btn-current-location'].click();
  assert.ok(geoError, 'geolocation request pending');
  // Arming the import is not an import: it must not cancel
  // the pending request (round 12), so the late error is
  // reported as itself, not as a backup cancellation.
  settings.els['btn-import-settings'].click();
  await tick();
  geoError({ code: 1 });
  await tick();
  assert.equal(settings.callsFor('sync_location').length, 0);
  assert.equal(settings.els['panel-message'].textContent,
    I.t('ar', 'geoDenied'));
});

// ---------- small 2: backup focus restore ----------
test('small2) navigating during a backup keeps focus where the user went', async () => {
  const store = makeStore();
  const calls = [];
  const exports = [];
  const settings = createSettings(store, calls, {
    export_settings: () => {
      const d = deferred();
      exports.push(d);
      return d.promise;
    }
  });
  await tick();
  const navBtn = (name) => settings.doc
    .querySelectorAll('#section-nav button')
    .find((b) => b.dataset.section === name);
  // First run: user clicks the Adhan nav button mid-export
  // (it takes focus); the restore must not steal it back to
  // the Location page.
  settings.els['chk-reminder'].focus();
  settings.els['btn-export-settings'].click();
  await tick();
  assert.equal(exports.length, 1);
  navBtn('adhan').click();
  settings.doc.activeElement = navBtn('adhan');
  exports[0].resolve(true);
  await tick();
  assert.equal(settings.doc.activeElement, navBtn('adhan'));
  // Second run: navigation without focus landing on the nav
  // button (some browsers do not focus clicked buttons) —
  // the navigated-away flag alone must stop the restore
  // into the now-hidden page.
  navBtn('location').click();
  settings.els['chk-reminder'].focus();
  settings.els['btn-export-settings'].click();
  await tick();
  assert.equal(exports.length, 2);
  navBtn('shortcuts').click();
  settings.doc.activeElement = null; // focus dropped on disable
  exports[1].resolve(true);
  await tick();
  assert.equal(settings.doc.activeElement, null);
  // Third run, no navigation: the round-8 restore still
  // returns focus to the control the backup disabled.
  navBtn('location').click();
  settings.els['chk-reminder'].focus();
  settings.els['btn-export-settings'].click();
  await tick();
  assert.equal(exports.length, 3);
  settings.doc.activeElement = null;
  exports[2].resolve(true);
  await tick();
  assert.equal(settings.doc.activeElement, settings.els['chk-reminder']);
});

// ---------- small 3: sliders survive a shell mid-drag ----------
test('small3) volume and font sliders are not stomped while dragging', async () => {
  const store = makeStore();
  const calls = [];
  const settings = createSettings(store, calls, {
    set_alert_settings: (args) => {
      store.shellOver.adhan_volume = args.adhanVolume;
      return storeShell(store);
    },
    set_ui_settings: (args) => {
      store.shellOver.font_scale = args.fontScale;
      return storeShell(store);
    }
  });
  await tick();
  const volume = settings.els['rng-adhan-volume'];
  const font = settings.els['rng-font-scale'];
  assert.equal(volume.value, '80');
  assert.equal(font.value, '100');
  // Drag both: pointer down, then input (no change yet).
  volume.fire('pointerdown');
  volume.value = '55';
  volume.fire('input');
  font.fire('pointerdown');
  font.value = '120';
  font.fire('input');
  // A shell broadcast lands mid-drag with other values
  // (widget tracking mark): neither thumb snaps back.
  store.shellOver.adhan_volume = 0.2;
  store.shellOver.font_scale = 0.9;
  settings.fireEvent('settings-changed', null);
  await tick();
  assert.equal(volume.value, '55');
  assert.equal(font.value, '120');
  // The debounced saves land and are acknowledged while the
  // pointers are still down; another external shell still
  // must not stomp the held sliders.
  settings.runTimersMs(300);
  await tick();
  assert.equal(settings.callsFor('set_alert_settings').length, 1);
  assert.equal(settings.callsFor('set_ui_settings').length, 1);
  store.shellOver.adhan_volume = 0.3;
  store.shellOver.font_scale = 0.85;
  settings.fireEvent('settings-changed', null);
  await tick();
  assert.equal(volume.value, '55');
  assert.equal(font.value, '120');
  // Release: change saves the dragged values, which win.
  volume.fire('pointerup');
  volume.fire('change');
  font.fire('pointerup');
  font.fire('change');
  settings.runTimersMs(300);
  await tick();
  const alertSaves = settings.callsFor('set_alert_settings');
  const uiSaves = settings.callsFor('set_ui_settings');
  assert.equal(alertSaves[alertSaves.length - 1].args.adhanVolume, 0.55);
  assert.equal(uiSaves[uiSaves.length - 1].args.fontScale, 1.2);
  // Idle again: an external shell moves both sliders as
  // before (drag protection does not stick).
  store.shellOver.adhan_volume = 0.4;
  store.shellOver.font_scale = 0.95;
  settings.fireEvent('settings-changed', null);
  await tick();
  assert.equal(volume.value, '40');
  assert.equal(font.value, '95');
});

// ---------- small 4: bounded scale-save retry ----------
test('small4) transient scale-save failure recovers inside the limit', async () => {
  const store = makeStore();
  const calls = [];
  let attempts = 0;
  const widget = createWidget(store, calls, {
    save_settings: () => {
      attempts++;
      if (attempts <= 2) throw 'io_error';
      return storeShell(store);
    }
  });
  await tick();
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  widget.runTimersMs(400); // first attempt fails
  await tick();
  assert.equal(attempts, 1);
  widget.runTimersMs(2000); // retry 1 fails
  await tick();
  assert.equal(attempts, 2);
  widget.runTimersMs(5000); // retry 2 succeeds
  await tick();
  assert.equal(attempts, 3);
  assert.equal(widget.els['menu-error'].textContent, '');
  widget.runTimers();
  await tick();
  assert.equal(attempts, 3);
});

test('small4) persistent scale-save failure gives up visibly', async () => {
  const store = makeStore();
  const calls = [];
  let attempts = 0;
  const widget = createWidget(store, calls, {
    save_settings: () => { attempts++; throw 'io_error'; }
  });
  await tick();
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  widget.runTimersMs(400);
  await tick();
  assert.equal(attempts, 1);
  // Backoff 2s/5s/15s/30s/60s... up to the attempt limit.
  for (const delay of [2000, 5000, 15000, 30000, 60000, 60000, 60000]) {
    widget.runTimersMs(delay);
    await tick();
  }
  assert.equal(attempts, 8);
  assert.equal(widget.els['menu-error'].textContent,
    I.t('ar', 'scaleSaveFailed'));
  // The notice survives a shell re-read (opening the menu
  // refreshes shell state; the failed resize happened with
  // the menu closed, so it must still be there to read).
  widget.fireEvent('settings-changed', null);
  await tick();
  assert.equal(widget.els['menu-error'].textContent,
    I.t('ar', 'scaleSaveFailed'));
  // No invoke every minute forever after giving up.
  widget.runTimers();
  await tick();
  assert.equal(attempts, 8);
  assert.equal(widget.els['menu-error'].textContent,
    I.t('ar', 'scaleSaveFailed'));
});

// ---------- small 5: tracking save failure is visible ----------
test('small5) generic tracking save failure shows in the menu line', async () => {
  const store = makeStore();
  const calls = [];
  const widget = createWidget(store, calls, {
    set_tracking_prayer: () => { throw 'io_error'; }
  });
  await tick();
  widget.trackingBtn('fajr').click();
  await tick();
  // Optimistic mark reverted by the re-read, with a reason.
  assert.ok(!widget.trackingBtn('fajr').className.includes('done'));
  assert.equal(store.tracking[TODAY].fajr, false);
  assert.equal(widget.els['menu-error'].textContent,
    I.t('ar', 'trackingSaveFailed'));
});

// ---------- small 6: stylesheet failure reaches the banner ----------
test('small6) error listener loads before the stylesheet in both pages', () => {
  for (const [html, css] of [['index.html', 'styles.css'],
    ['settings.html', 'settings.css']]) {
    const page = src(html);
    assert.ok(page.indexOf('settings-error.js') >= 0, html);
    assert.ok(page.indexOf('settings-error.js')
      < page.indexOf('href="' + css + '"'), html);
    // Exactly one load of the listener per page.
    assert.equal(page.split('src="settings-error.js"').length - 1, 1, html);
  }
});

function errorBannerSandbox(opts = {}) {
  const doc = makeDoc();
  const banner = new El('div', doc);
  banner.id = opts.bannerId || 'widget-error';
  banner.hidden = true;
  const listeners = {};
  const timers = [];
  doc.readyState = opts.readyState;
  doc.querySelectorAll = (sel) => (sel.includes('stylesheet')
    ? (opts.links || []) : []);
  const sandbox = {
    document: doc, console,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout() {},
    addEventListener: (t, f) => { (listeners[t] ||= []).push(f); }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src('settings-error.js'), sandbox);
  return { doc, banner, listeners, timers,
    fire: (t, ev) => (listeners[t] || []).forEach((f) => f(ev)),
    fireDoc: (t, ev) => (doc.listeners[t] || []).forEach((f) => f(ev)) };
}

test('small6) early CSS error renders on DOMContentLoaded, persistent', () => {
  // Head load: the banner element is not parsed yet when the
  // stylesheet error fires.
  const env = errorBannerSandbox({ readyState: 'loading' });
  env.fire('error', {
    target: { tagName: 'LINK', href: 'tauri://localhost/styles.css' }
  });
  assert.equal(env.banner.hidden, true); // nowhere to paint yet
  env.doc.body.appendChild(env.banner);
  env.fireDoc('DOMContentLoaded', {});
  assert.equal(env.banner.hidden, false);
  assert.ok(env.banner.textContent.includes('styles.css'));
  assert.ok(env.banner.textContent.includes(I.t('ar', 'widgetError')));
  assert.equal(env.timers.length, 0); // persistent, no auto-hide
});

test('small6) post-load check names a stylesheet whose sheet never arrived', () => {
  const env = errorBannerSandbox({
    bannerId: 'settings-error',
    links: [{ href: 'tauri://localhost/settings.css', sheet: null }]
  });
  env.doc.body.appendChild(env.banner);
  env.fire('load', {});
  assert.equal(env.banner.hidden, false);
  assert.ok(env.banner.textContent.includes('settings.css'));
  assert.ok(env.banner.textContent.includes(I.t('ar', 'settingsError')));
  assert.equal(env.timers.length, 0);
  // A loaded stylesheet (sheet present) shows nothing.
  const ok = errorBannerSandbox({
    links: [{ href: 'tauri://localhost/styles.css', sheet: {} }]
  });
  ok.doc.body.appendChild(ok.banner);
  ok.fire('load', {});
  assert.equal(ok.banner.hidden, true);
});

// ---------- small 8: map pruning ----------
test('small8) field guard prunes old tracking dates, keeps singletons', () => {
  const g = L.createFieldChangeGuard();
  g.bump('tracking:2026-12-20:fajr');
  g.bump('tracking:2026-12-21:isha');
  g.bump('tracking:2026-12-22:fajr');
  g.bump('tracking:2026-12-23:fajr');
  g.bump('autostart');
  g.bump('tray');
  g.bump('tracking-enabled');
  const staleSnap = g.snapshot(['tracking:2026-12-20:fajr']);
  const freshSnap = g.snapshot(['tracking:2026-12-23:fajr', 'autostart']);
  assert.equal(g.prune('2026-12-22'), 2);
  // A deferred retry that old reads as superseded (safe
  // cancellation); yesterday+today and singletons survive.
  assert.equal(g.isCurrent(staleSnap), false);
  assert.equal(g.isCurrent(freshSnap), true);
  assert.equal(g.prune('2026-12-22'), 0);
  assert.equal(g.prune(null), 0);
  // Wiring: the widget prunes all three maps on its minute
  // checks, on the same yesterday+today rule.
  const app = src('app.js');
  assert.ok(app.includes('fieldGuard.prune(keepFrom);'));
  assert.ok(app.includes('L.pruneDedupeMap(reminderInFlight, keepFrom);'));
  assert.ok(app.includes('L.pruneDedupeMap(adhanNotifyInFlight, keepFrom);'));
});

// ---------- new i18n keys: full parity ----------
test('i18n) round-9 keys exist, non-empty, in all six languages', () => {
  const langs = Object.keys(I.STRINGS);
  assert.equal(langs.length, 6);
  for (const key of ['widgetChangeSuperseded', 'geoCancelledByBackup',
    'scaleSaveFailed', 'trackingSaveFailed']) {
    for (const lang of langs) {
      assert.equal(typeof I.STRINGS[lang][key], 'string', lang + '.' + key);
      assert.ok(I.STRINGS[lang][key].trim().length > 0, lang + '.' + key);
      assert.notEqual(I.STRINGS[lang][key], key, lang + '.' + key);
    }
  }
});
