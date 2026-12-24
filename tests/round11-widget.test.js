'use strict';
// Round 11 widget JS batch (audit 2026-12-23 round 11,
// frontend): sticky-message queue with precise sources
// (medium 1), stale import retry after a newer successful
// local click cancelling silently while a shell supersede
// stays visible (medium 2), probe tri-state (small 1),
// generic toggle failure sticky (small 3), open menu
// re-clamped on Ctrl+wheel shrink (small 4), and the
// widget-face message as a keyboard button that stops the
// adhan instead of only dismissing (small 7). The widget
// runs in a vm against a light fake DOM and a fake Rust
// store, so the races are exercised, not grepped (harness
// adapted from round10-js.test.js, widget window only).
// Small 8 (parseBackup mirror) lives in src/settings.js,
// another batch's file — not covered here.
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

// ---------- medium 1: sticky queue, precise sources ----------
test('medium1) failures queue across sources; face oldest, menu all', async () => {
  const store = makeStore();
  const widget = createWidget(store, [], {
    set_tracking_prayer: () => { throw 'io_error'; },
    set_tray_visible: () => { throw 'io_error'; },
    set_autostart: () => { throw 'io_error'; }
  });
  await tick();
  // Fajr mark fails: sticky on the face.
  widget.trackingBtn('fajr').click();
  await tick();
  assert.equal(widget.els['widget-message'].textContent,
    ar('trackingSaveFailed'));
  // Tray toggle fails before Fajr is read: it must queue
  // behind, not stomp the unread tracking failure.
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('tray') });
  await tick();
  assert.equal(widget.els['widget-message'].textContent,
    ar('trackingSaveFailed'));
  assert.deepEqual(widget.menuLines(),
    [ar('trackingSaveFailed'), ar('tempProblem')]);
  // Autostart fails too (same text, different source): a
  // third entry, still nothing stomped.
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('autostart') });
  await tick();
  assert.equal(widget.els['widget-message'].textContent,
    ar('trackingSaveFailed'));
  assert.deepEqual(widget.menuLines(),
    [ar('trackingSaveFailed'), ar('tempProblem'), ar('tempProblem')]);
  // Dismissing the face entry reveals the next unread one;
  // keyboard focus stays on the pill while entries remain.
  widget.els['widget-message'].focus();
  widget.els['widget-message'].click();
  assert.equal(widget.els['widget-message'].hidden, false);
  assert.equal(widget.els['widget-message'].textContent, ar('tempProblem'));
  assert.equal(widget.doc.activeElement, widget.els['widget-message']);
  assert.deepEqual(widget.menuLines(),
    [ar('tempProblem'), ar('tempProblem')]);
  widget.els['widget-message'].click();
  assert.deepEqual(widget.menuLines(), [ar('tempProblem')]);
  // Dismissing the last entry hides the pill, empties the
  // menu line, and hands keyboard focus to the gear.
  widget.els['widget-message'].click();
  assert.equal(widget.els['widget-message'].hidden, true);
  assert.deepEqual(widget.menuLines(), []);
  assert.equal(widget.doc.activeElement, widget.els['btn-location']);
});

test('medium1) sibling success never clears an unread failure', async () => {
  const store = makeStore();
  let dhuhrAttempts = 0;
  let trayAttempts = 0;
  const widget = createWidget(store, [], {
    set_tracking_prayer: (args) => {
      if (args.prayer === 'fajr') throw 'io_error';
      dhuhrAttempts++;
      if (dhuhrAttempts === 1) throw 'io_error';
      store.tracking[args.dateKey][args.prayer] = args.value;
      return storeShell(store);
    },
    set_autostart: () => { throw 'io_error'; },
    set_tray_visible: (args) => {
      trayAttempts++;
      if (trayAttempts === 1) throw 'io_error';
      store.shellOver.tray_visible = args.visible;
      return storeShell(store);
    }
  });
  await tick();
  // Fajr and Dhuhr both fail: two entries, same text,
  // per-prayer sources.
  widget.trackingBtn('fajr').click();
  await tick();
  widget.trackingBtn('dhuhr').click();
  await tick();
  assert.deepEqual(widget.menuLines(),
    [ar('trackingSaveFailed'), ar('trackingSaveFailed')]);
  // Dhuhr then succeeds: only Dhuhr's entry clears.
  widget.trackingBtn('dhuhr').click();
  await tick();
  assert.equal(store.tracking[TODAY].dhuhr, true);
  assert.deepEqual(widget.menuLines(), [ar('trackingSaveFailed')]);
  assert.equal(widget.els['widget-message'].hidden, false);
  // Autostart and tray both fail; tray then succeeds and
  // must not clear autostart's unread failure.
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('autostart') });
  await tick();
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('tray') });
  await tick();
  assert.deepEqual(widget.menuLines(),
    [ar('trackingSaveFailed'), ar('tempProblem'), ar('tempProblem')]);
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('tray') });
  await tick();
  assert.deepEqual(widget.menuLines(),
    [ar('trackingSaveFailed'), ar('tempProblem')]);
});

test('medium1) menu line hides neither shell errors nor update', async () => {
  const store = makeStore({
    shellOver: { autostart_error: 'auto-boom', tray_error: 'tray-boom' }
  });
  const widget = createWidget(store, [], {
    set_tracking_prayer: () => { throw 'io_error'; },
    check_update: () => ({ version: '9.9.9' })
  });
  await tick();
  widget.runTimersMs(5000); // scheduled update check
  await tick();
  widget.trackingBtn('fajr').click();
  await tick();
  // Sticky first, then BOTH shell errors separately, then
  // the update message — nothing behind anything else.
  assert.deepEqual(widget.menuLines(), [
    ar('trackingSaveFailed'),
    ar('autostartFailed') + ': \u2068auto-boom\u2069',
    ar('trayFailed') + ': \u2068tray-boom\u2069',
    ar('updateAvailable') + ' (9.9.9)'
  ]);
  // Dismissing the sticky entry leaves the rest listed.
  widget.els['widget-message'].click();
  assert.deepEqual(widget.menuLines(), [
    ar('autostartFailed') + ': \u2068auto-boom\u2069',
    ar('trayFailed') + ': \u2068tray-boom\u2069',
    ar('updateAvailable') + ' (9.9.9)'
  ]);
});

test('medium1) dismissing scaleSaveFailed clears the menu line too', async () => {
  const store = makeStore();
  let attempts = 0;
  const widget = createWidget(store, [], {
    save_settings: () => { attempts++; throw 'io_error'; },
    set_tracking_prayer: () => { throw 'io_error'; }
  });
  await tick();
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  widget.runTimersMs(400);
  await tick();
  for (const delay of [2000, 5000, 15000, 30000, 60000, 60000, 60000]) {
    widget.runTimersMs(delay);
    await tick();
  }
  assert.equal(attempts, 8);
  assert.equal(widget.els['widget-message'].textContent,
    ar('scaleSaveFailed'));
  assert.deepEqual(widget.menuLines(), [ar('scaleSaveFailed')]);
  // A tracking failure queues behind it.
  widget.trackingBtn('fajr').click();
  await tick();
  assert.deepEqual(widget.menuLines(),
    [ar('scaleSaveFailed'), ar('trackingSaveFailed')]);
  // Dismissing the scale entry removes its menu line as
  // well (the legacy flag must not re-show it), revealing
  // the tracking entry.
  widget.els['widget-message'].click();
  assert.equal(widget.els['widget-message'].textContent,
    ar('trackingSaveFailed'));
  assert.deepEqual(widget.menuLines(), [ar('trackingSaveFailed')]);
  widget.els['widget-message'].click();
  assert.equal(widget.els['widget-message'].hidden, true);
  assert.deepEqual(widget.menuLines(), []);
});

// ---------- medium 2: stale retry after newer local click ----------
test('medium2) tracking retry after newer successful click is silent', async () => {
  const store = makeStore();
  let importing = true;
  let attempts = 0;
  const widget = createWidget(store, [], {
    set_tracking_prayer: (args) => {
      attempts++;
      if (importing) throw 'import_in_progress';
      store.tracking[args.dateKey][args.prayer] = args.value;
      return storeShell(store);
    }
  });
  await tick();
  // Click 1 during the import: refused, retry armed.
  widget.trackingBtn('fajr').click();
  await tick();
  assert.equal(attempts, 1);
  // Import ends; the user's newer click flips back and
  // succeeds — state is exactly the user's intent.
  importing = false;
  widget.trackingBtn('fajr').click();
  await tick();
  assert.equal(attempts, 2);
  assert.equal(store.tracking[TODAY].fajr, false);
  assert.equal(widget.els['widget-message'].hidden, true);
  // The stale first retry fires: cancelled silently, no
  // false widgetChangeSuperseded, nothing re-sent.
  widget.runTimersMs(1000);
  await tick();
  assert.equal(attempts, 2);
  assert.equal(store.tracking[TODAY].fajr, false);
  assert.equal(widget.els['widget-message'].hidden, true);
  assert.deepEqual(widget.menuLines(), []);
});

test('medium2) autostart retry after newer successful click is silent', async () => {
  const store = makeStore();
  let importing = true;
  let attempts = 0;
  const widget = createWidget(store, [], {
    set_autostart: (args) => {
      attempts++;
      if (importing) throw 'import_in_progress';
      store.shellOver.autostart = args.enabled;
      return storeShell(store);
    }
  });
  await tick();
  const btn = widget.menuBtn('autostart');
  widget.els['context-menu'].fire('click', { target: btn });
  await tick();
  assert.equal(attempts, 1);
  importing = false;
  widget.els['context-menu'].fire('click', { target: btn });
  await tick();
  assert.equal(attempts, 2);
  assert.equal(store.shellOver.autostart, true);
  widget.runTimersMs(1000); // stale retry fires
  await tick();
  assert.equal(attempts, 2);
  assert.equal(widget.els['widget-message'].hidden, true);
  assert.deepEqual(widget.menuLines(), []);
  assert.equal(
    btn.querySelectorAll('[data-check]')[0].textContent, '✓');
});

test('medium2) shell supersede (tracking off) stays visible', async () => {
  const store = makeStore();
  let importing = true;
  const widget = createWidget(store, [], {
    set_tracking_prayer: () => {
      if (importing) throw 'import_in_progress';
      return storeShell(store);
    }
  });
  await tick();
  widget.trackingBtn('fajr').click();
  await tick();
  // Settings turns tracking off meanwhile: a shell-caused
  // supersede, which must cancel visibly, not silently.
  importing = false;
  store.enabled = false;
  widget.fireEvent('settings-changed', null);
  await tick();
  widget.runTimersMs(1000);
  await tick();
  assert.equal(widget.els['widget-message'].hidden, false);
  assert.equal(widget.els['widget-message'].textContent,
    ar('widgetChangeSuperseded'));
});

test('medium2) shell move then newer local success is silent', async () => {
  const store = makeStore();
  let importing = true;
  let attempts = 0;
  const widget = createWidget(store, [], {
    set_tracking_prayer: (args) => {
      attempts++;
      if (importing) throw 'import_in_progress';
      store.tracking[args.dateKey][args.prayer] = args.value;
      return storeShell(store);
    }
  });
  await tick();
  widget.trackingBtn('fajr').click();
  await tick();
  // Tracking off and back on in Settings (shell moves),
  // then the user's newer click succeeds: the last word
  // is local, so the stale retry must not claim a
  // supersede after the state reached the user's intent.
  store.enabled = false;
  widget.fireEvent('settings-changed', null);
  await tick();
  store.enabled = true;
  widget.fireEvent('settings-changed', null);
  await tick();
  importing = false;
  widget.trackingBtn('fajr').click();
  await tick();
  assert.equal(store.tracking[TODAY].fajr, true);
  const attemptsAfterSuccess = attempts;
  widget.runTimersMs(1000); // stale retry fires
  await tick();
  assert.equal(attempts, attemptsAfterSuccess);
  assert.equal(widget.els['widget-message'].hidden, true);
  assert.deepEqual(widget.menuLines(), []);
});

// ---------- small 1: probe tri-state ----------
function probeWidget(probeModeRef) {
  const store = makeStore();
  const state = { importing: true, markAttempts: 0 };
  const widget = createWidget(store, [], {
    set_tracking_prayer: (args) => {
      state.markAttempts++;
      if (state.importing) throw 'import_in_progress';
      store.tracking[args.dateKey][args.prayer] = args.value;
      return storeShell(store);
    },
    save_settings: (args) => {
      if (probeModeRef.mode === 'importing') throw 'import_in_progress';
      if (probeModeRef.mode === 'io') throw 'io_error';
      // Conditional probe contract: Rust refuses when an
      // import applied since the click-time counter.
      if (args && typeof args.expectedImportCount === 'number'
          && args.expectedImportCount !== store.importCount) {
        throw 'import_applied';
      }
      return storeShell(store);
    }
  });
  return { store, state, widget };
}

test('small1) probe IO failure is not a superseded lie', async () => {
  const probe = { mode: 'io' };
  const { state, widget } = probeWidget(probe);
  await tick();
  widget.trackingBtn('fajr').click();
  await tick();
  // Baseline echo arrives: retry becomes suspect.
  widget.fireEvent('settings-changed', null);
  await tick();
  state.importing = false;
  // First probe fails with IO: unknown, not "superseded".
  // No message yet, mark not re-sent blindly.
  widget.runTimersMs(1000);
  await tick();
  assert.equal(state.markAttempts, 1);
  assert.equal(widget.els['widget-message'].hidden, true);
  assert.deepEqual(widget.menuLines(), []);
  // Probes keep failing through the bound: the final
  // message is the ordinary save-failed one, never
  // widgetChangeSuperseded.
  for (const delay of [2000, 4000, 8000, 15000]) {
    widget.runTimersMs(delay);
    await tick();
  }
  assert.equal(state.markAttempts, 1);
  assert.equal(widget.els['widget-message'].hidden, false);
  assert.equal(widget.els['widget-message'].textContent,
    ar('trackingSaveFailed'));
});

test('small1) probe unknown then free still cancels visibly', async () => {
  const probe = { mode: 'io' };
  const { store, state, widget } = probeWidget(probe);
  await tick();
  widget.trackingBtn('fajr').click();
  await tick();
  widget.fireEvent('settings-changed', null);
  await tick();
  state.importing = false;
  widget.runTimersMs(1000); // probe unknown: re-probe armed
  await tick();
  assert.equal(widget.els['widget-message'].hidden, true);
  probe.mode = 'free';
  store.importCount = 1; // an import DID apply meanwhile
  widget.fireEvent('settings-changed', null); // shell carries it
  await tick();
  widget.runTimersMs(2000); // probe free: applied import wins
  await tick();
  assert.equal(state.markAttempts, 1);
  assert.equal(widget.els['widget-message'].textContent,
    ar('widgetChangeSuperseded'));
});

test('small1) fast import cancel after echo lands the mark', async () => {
  // Coordinator contract fix: Rust exposes import_applied_count
  // on the shell payload. Counter unchanged since the click +
  // slot free = the import was cancelled, so the pending mark
  // lands instead of cancelling (visibly or otherwise).
  const probe = { mode: 'free' };
  const { store, state, widget } = probeWidget(probe);
  await tick();
  widget.trackingBtn('fajr').click();
  await tick();
  widget.fireEvent('settings-changed', null); // baseline echo
  await tick();
  state.importing = false; // import cancelled, nothing applied
  widget.runTimersMs(1000); // probe: slot free, counter unmoved
  await tick();
  assert.equal(store.tracking[TODAY].fajr, true);
  assert.equal(widget.els['widget-message'].hidden, true);
  assert.deepEqual(widget.menuLines(), []);
});

// ---------- small 3: generic toggle failure sticks ----------
test('small3) generic autostart failure has a sticky message', async () => {
  const store = makeStore();
  let attempts = 0;
  const widget = createWidget(store, [], {
    set_autostart: (args) => {
      attempts++;
      if (attempts === 1) throw 'io_error';
      store.shellOver.autostart = args.enabled;
      return storeShell(store);
    }
  });
  await tick();
  const btn = widget.menuBtn('autostart');
  widget.els['context-menu'].fire('click', { target: btn });
  await tick();
  // Checkmark reverted AND the failure sticks on the face
  // and in the menu, surviving a broadcast re-read.
  assert.equal(btn.querySelectorAll('[data-check]')[0].textContent, '✓');
  assert.equal(widget.els['widget-message'].hidden, false);
  assert.equal(widget.els['widget-message'].textContent, ar('tempProblem'));
  assert.deepEqual(widget.menuLines(), [ar('tempProblem')]);
  widget.fireEvent('settings-changed', null);
  await tick();
  assert.equal(widget.els['widget-message'].textContent, ar('tempProblem'));
  // The same toggle succeeding clears it.
  widget.els['context-menu'].fire('click', { target: btn });
  await tick();
  assert.equal(attempts, 2);
  assert.equal(widget.els['widget-message'].hidden, true);
  assert.deepEqual(widget.menuLines(), []);
});

// ---------- small 4: open menu vs Ctrl+wheel shrink ----------
test('small4) open menu re-clamps when Ctrl+wheel shrinks widget', async () => {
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
  // Shrink to scale 0.95 (836x469.3): the menu re-clamps
  // against the predicted size instead of overflowing.
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: 100, preventDefault() {} });
  assert.equal(menu.hidden, false);
  assert.equal(menu.style.left, '528px'); // 836-300-8
  assert.ok(Math.abs(parseFloat(menu.style.top) - 261.3) < 0.01,
    menu.style.top);
  // Repeated shrinking to the scale floor never pushes
  // the menu past the top/start edge.
  for (let i = 0; i < 20; i++) {
    widget.fireWindow('wheel',
      { ctrlKey: true, deltaY: 100, preventDefault() {} });
  }
  assert.equal(menu.hidden, false);
  assert.ok(parseFloat(menu.style.left) >= 8, menu.style.left);
  assert.ok(parseFloat(menu.style.top) >= 8, menu.style.top);
  assert.equal(menu.style.left, '8px');
  assert.equal(menu.style.top, '8px');
});

// ---------- small 7: face message keyboard + adhan ----------
test('small7) face message is a native button in the markup', () => {
  const html = src('index.html');
  assert.match(html,
    /<button type="button" id="widget-message" class="widget-message" aria-live="polite" hidden><\/button>/);
  assert.doesNotMatch(html, /<p id="widget-message"/);
  const css = src('styles.css');
  // UA button look stripped (approved pill unchanged) and
  // a keyboard-only focus ring exists.
  assert.match(css, /\.widget-message \{[^}]*font-family: inherit/);
  assert.match(css, /\.widget-message:focus-visible/);
  // Menu lines render as separate lines.
  assert.match(css, /\.menu-error \{[^}]*white-space: pre-line/);
});

test('small7) activating face message during adhan stops it first', async () => {
  const store = makeStore();
  const audios = [];
  class FakeAudio {
    constructor() {
      this.paused = 0; this.currentTime = 0; this.volume = 1;
      this.playCalls = 0;
      audios.push(this);
    }
    addEventListener() {}
    play() { this.playCalls++; return Promise.resolve(); }
    pause() { this.paused++; }
  }
  const nowRef = { ms: Date.UTC(2026, 11, 23, 12, 0, 10) };
  const widget = createWidget(store, [], {
    get_shell_state: () => storeShell(store,
      { adhan_enabled: true, tracking_enabled: true }),
    load_state: () => ({
      location_label: 'Test City', location_kind: 'city',
      latitude: null, longitude: null, timezone: 'UTC',
      method: 5, scale: 1, generation: ++store.gen,
      days: { '2026-12-23': { fajr: '12:00', sunrise: '12:30',
        dhuhr: '12:01', asr: '14:00', maghrib: '15:00',
        isha: '16:00' } }
    }),
    set_tracking_prayer: () => { throw 'io_error'; },
    claim_adhan: () => 'claimed',
    send_prayer_notification: () => true
  }, { Audio: FakeAudio, nowRef });
  await tick();
  // An unread sticky failure is on the face.
  widget.trackingBtn('fajr').click();
  await tick();
  assert.equal(widget.els['widget-message'].hidden, false);
  // Fajr adhan starts.
  widget.runInterval(1000);
  await tick();
  assert.equal(audios[0].playCalls, 1);
  assert.equal(widget.els['menu-stop-adhan'].hidden, false);
  const pausedBefore = audios[0].paused;
  // Activating the pill stops the adhan and leaves the
  // message unread (not "close the message only").
  widget.els['widget-message'].click();
  assert.ok(audios[0].paused > pausedBefore);
  assert.equal(widget.els['menu-stop-adhan'].hidden, true);
  assert.equal(widget.els['widget-message'].hidden, false);
  assert.equal(widget.els['widget-message'].textContent,
    ar('trackingSaveFailed'));
  // A second activation now dismisses it.
  widget.els['widget-message'].click();
  assert.equal(widget.els['widget-message'].hidden, true);
  assert.deepEqual(widget.menuLines(), []);
});
