'use strict';
// Round 14 widget batch (audit 2026-12-23 round 14, frontend):
// important 2 (first load_state hang must not gate adhan /
// reminder / hourly refresh / update check), medium 4
// (refreshState honest verdict), medium 5 (import probe
// must not stomp a resize during the probe), smalls
// (grip aria-valuenow sync; refreshShell in-flight merge
// with timeout), suspects (hijri_adjust cache identity;
// adhan starting after the play() timeout is silenced).
// Widget tests run app.js in a vm against a light fake DOM
// (harness adapted from the round-13 widget tests).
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


// ---------- important 2: hung first load_state ----------
// Round 15, important 1 supersedes the reminder/adhan half
// of this contract: the timeout recovers intervals, the
// update check and scale saves, but reminder/adhan stay
// gated on a known location — they recover when the retry
// load_state succeeds, never on Benha defaults.
test('important2) hung first load: intervals/update recover at timeout, reminder/adhan only after retry succeeds, late reply stale-safe', async () => {
  const store = makeStore({ shellOver: { reminder_enabled: true } });
  const calls = [];
  const firstLoad = deferred();
  let loadCalls = 0;
  const audios = [];
  class FakeAudio {
    constructor() {
      this.paused = 0; this.currentTime = 0; this.volume = 1;
      this.playCalls = 0; audios.push(this);
    }
    addEventListener() {}
    play() { this.playCalls++; return Promise.resolve(); }
    pause() { this.paused++; }
  }
  // 11:39:30 Cairo: inside the Dhuhr (11:54 local) reminder
  // minute. The first load_state never settles on its own.
  const nowRef = { ms: Date.UTC(2026, 11, 23, 9, 39, 30) };
  const widget = createWidget(store, calls, {
    load_state: () => {
      loadCalls++;
      if (loadCalls === 1) return firstLoad.promise;
      return {
        location_label: 'بنها، مصر', latitude: 30.4668,
        longitude: 31.1848, timezone: 'Africa/Cairo', method: 5,
        scale: 1, generation: ++store.gen,
        days: { '2026-12-23': { fajr: '05:16', sunrise: '06:49',
          dhuhr: '11:54', asr: '14:41', maghrib: '17:00',
          isha: '18:23' } }
      };
    },
    send_reminder: () => true,
    send_prayer_notification: () => true,
    claim_adhan: () => 'claimed',
    check_update: () => null
  }, { nowRef, Audio: FakeAudio });
  await tick();
  // Hourly refresh + 6-hourly update intervals exist although
  // the first load_state is still hanging.
  assert.ok(widget.intervals.some((i) => i.ms === 3600000),
    'hourly refresh interval independent of ready');
  assert.ok(widget.intervals.some((i) => i.ms === 6 * 3600000),
    'update interval independent of ready');
  // First update check also runs (shell settings known).
  widget.runTimersMs(5000);
  await tick();
  assert.equal(widget.callsFor('check_update').length, 1,
    'update check not gated on the hung load');
  // Before the load timeout, no reminder on fallback days.
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.callsFor('send_reminder').length, 0);
  // Timeout: stateLoaded flips like the failure path, but
  // locationKnown stays shut (round 15, important 1): no
  // reminder on Benha defaults, no dedupe burn.
  widget.runTimersMs(10000);
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.callsFor('send_reminder').length, 0,
    'no reminder after the load timeout without a location');
  assert.equal(widget.callsFor('claim_adhan').length, 0);
  // The scheduled retry load_state succeeds: the location
  // is Rust's truth now and the reminder fires.
  widget.runTimersMs(2000);
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.callsFor('send_reminder').length, 1,
    'reminder fires after the retry load succeeds');
  assert.equal(widget.callsFor('send_reminder')[0].args.prayer, 'dhuhr');
  // Adhan at the prayer minute, location known via retry.
  nowRef.ms = Date.UTC(2026, 11, 23, 9, 54, 10); // 11:54:10 Cairo
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.callsFor('send_prayer_notification').length, 1);
  assert.equal(audios[0].playCalls, 1, 'adhan plays after the timeout');
  // Hourly refresh and 6-hourly update check actually run.
  const loadsBefore = widget.callsFor('load_state').length;
  widget.runInterval(3600000);
  await tick();
  assert.equal(widget.callsFor('load_state').length, loadsBefore + 1);
  widget.runInterval(6 * 3600000);
  await tick();
  assert.equal(widget.callsFor('check_update').length, 2);
  // The hung first reply finally lands with an OLD
  // generation and a different scale: the generation guard
  // drops it whole, nothing is stomped.
  firstLoad.resolve({
    location_label: 'Stale Place', latitude: 69.65, longitude: 18.96,
    timezone: 'Europe/Oslo', method: 3, scale: 2.5, generation: 1,
    days: { '2026-12-23': { fajr: '06:14', sunrise: '11:29',
      dhuhr: '11:54', asr: '14:00', maghrib: '12:18', isha: '17:22' } }
  });
  await tick();
  assert.equal(widget.els.grip.getAttribute('aria-valuenow'), '100',
    'late stale scale not applied');
  assert.ok(!widget.callsFor('resize_widget')
    .some((c) => c.args && c.args.scale === 2.5));
});

// ---------- medium 4: refreshState honest verdict ----------
function supersededScaleWidget(reread) {
  const store = makeStore();
  const calls = [];
  let loadCalls = 0;
  const widget = createWidget(store, calls, {
    load_state: () => {
      loadCalls++;
      if (loadCalls === 1) {
        return {
          location_label: 'بنها، مصر', latitude: 30.4668,
          longitude: 31.1848, timezone: 'Africa/Cairo', method: 5,
          scale: 1, generation: ++store.gen,
          days: { [TODAY]: { fajr: '05:15', sunrise: '06:48',
            dhuhr: '11:54', asr: '14:41', maghrib: '16:59',
            isha: '18:23' } }
        };
      }
      return reread(store);
    },
    save_settings: () => { throw 'import_applied'; }
  });
  return { store, calls, widget };
}
test('medium4) stale re-read after superseded scale save is not satisfied', async () => {
  // The re-read payload is dropped by the generation guard;
  // state.scale still holds the intended local size, which
  // must not be read as Rust holding it too.
  const { widget } = supersededScaleWidget((store) => ({
    location_label: 'بنها، مصر', latitude: 30.4668,
    longitude: 31.1848, timezone: 'Africa/Cairo', method: 5,
    scale: 1.05, generation: 0, // older than the applied initial payload
    days: { [TODAY]: { fajr: '05:15', sunrise: '06:48',
      dhuhr: '11:54', asr: '14:41', maghrib: '16:59', isha: '18:23' } }
  }));
  await tick();
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  widget.runTimersMs(400);
  await tick();
  assert.ok(widget.menuLines().includes(ar('widgetChangeSuperseded')),
    'visible superseded, not silent false satisfaction: '
      + widget.menuLines().join('|'));
});
test('medium4) null re-read after superseded scale save is not satisfied and retries', async () => {
  const { widget } = supersededScaleWidget(() => null);
  await tick();
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  widget.runTimersMs(400);
  await tick();
  assert.ok(widget.menuLines().includes(ar('widgetChangeSuperseded')),
    'null payload is not satisfaction: '
      + widget.menuLines().join('|'));
  // The null load scheduled the ordinary load retry.
  const loads = widget.callsFor('load_state').length;
  widget.runTimersMs(2000);
  await tick();
  assert.equal(widget.callsFor('load_state').length, loads + 1);
});

// ---------- medium 5: probe must not stomp a resize ----------
test('medium5) resize during import probe saves after the probe, never under it', async () => {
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
      // First save_settings is the probe: it hangs holding
      // the pre-resize scale.
      if (saveCalls === 1) return probe.promise;
      return storeShell(store, { autostart: store.autostart });
    }
  });
  await tick();
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('autostart') });
  await tick();
  widget.fireEvent('settings-changed', {}); // baseline echo: suspect
  await tick();
  widget.runTimersMs(1000); // retry probes, probe hangs
  await tick();
  assert.deepEqual(savedScales, [1], 'probe captured scale 1');
  // The user resizes while the probe is in flight.
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  assert.equal(widget.els.grip.getAttribute('aria-valuenow'), '105');
  widget.runTimersMs(400); // debounced save comes due
  await tick();
  widget.runTimersMs(400); // deferred again while probe hangs
  await tick();
  assert.deepEqual(savedScales, [1],
    'resize save waits for the probe instead of racing it');
  // Probe settles free; the pending autostart change lands,
  // then the deferred resize save writes the newer size last.
  store.importing = false;
  probe.resolve(storeShell(store, { autostart: true }));
  await tick();
  assert.equal(store.autostart, false, 'pending change landed');
  widget.runTimersMs(400);
  await tick();
  assert.deepEqual(savedScales, [1, 1.05],
    'newer size is the last write in Rust');
});

// ---------- small: grip aria-valuenow ----------
test('small) aria-valuenow syncs on load, wheel, grip drag, external and keyboard', async () => {
  const store = makeStore();
  const calls = [];
  const fullDay = { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
    asr: '14:41', maghrib: '16:59', isha: '18:23' };
  const widget = createWidget(store, calls, {
    load_state: () => ({
      location_label: 'بنها، مصر', latitude: 30.4668,
      longitude: 31.1848, timezone: 'Africa/Cairo', method: 5,
      scale: 1.4, generation: ++store.gen, days: { [TODAY]: fullDay }
    }),
    save_settings: () => storeShell(store)
  });
  await tick();
  const grip = widget.els.grip;
  assert.equal(grip.getAttribute('aria-valuenow'), '140', 'first load');
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  assert.equal(grip.getAttribute('aria-valuenow'), '145', 'wheel');
  widget.runTimersMs(400);
  await tick();
  // Grip drag (RTL: left/down grows): +40px of travel = +0.10.
  grip.fire('pointerdown', { button: 0, clientX: 100, clientY: 100,
    pointerId: 1, preventDefault() {} });
  grip.fire('pointermove', { pointerId: 1, clientX: 80, clientY: 120 });
  assert.equal(grip.getAttribute('aria-valuenow'), '155', 'grip drag');
  grip.fire('pointerup', { pointerId: 1 });
  await tick();
  // External (imported) scale riding a times-updated payload.
  widget.fireEvent('times-updated', {
    location_label: 'بنها، مصر', latitude: 30.4668,
    longitude: 31.1848, timezone: 'Africa/Cairo', method: 5,
    scale: 0.8, generation: ++store.gen, days: { [TODAY]: fullDay }
  });
  await tick();
  assert.equal(grip.getAttribute('aria-valuenow'), '80', 'external');
  grip.fire('keydown', { key: 'ArrowUp', preventDefault() {} });
  assert.equal(grip.getAttribute('aria-valuenow'), '85', 'keyboard');
  // Markup carries an initial value before app.js runs.
  assert.ok(/id="grip"[^>]*aria-valuenow="100"/.test(src('index.html')));
});

// ---------- small: refreshShell merge + timeout ----------
test('small) refreshShell merges in-flight, queues one trailing, times out and recovers', async () => {
  const store = makeStore();
  const calls = [];
  let shellMode = 'ok'; // ok | hang
  const widget = createWidget(store, calls, {
    get_shell_state: () => {
      if (shellMode === 'hang') return new Promise(() => {});
      return storeShell(store);
    }
  });
  await tick();
  const base = widget.callsFor('get_shell_state').length;
  shellMode = 'hang';
  // Two concurrent refresh requests: one read in flight,
  // the second queues exactly one trailing read.
  widget.fireEvent('settings-changed', {});
  widget.fireEvent('settings-changed', {});
  await tick();
  assert.equal(widget.callsFor('get_shell_state').length, base + 1,
    'concurrent refreshes merge into one invoke');
  // The hung read times out and frees the slot; the queued
  // trailing read then starts (and also hangs).
  widget.runTimersMs(10000);
  await tick();
  assert.equal(widget.callsFor('get_shell_state').length, base + 2,
    'trailing read runs after the timeout');
  widget.runTimersMs(10000);
  await tick();
  // Slot is free again: a later refresh reads and applies.
  shellMode = 'ok';
  store.shellOver = { autostart: false };
  widget.fireEvent('settings-changed', {});
  await tick();
  assert.equal(widget.callsFor('get_shell_state').length, base + 3);
  assert.equal(widget.menuBtn('autostart')
    .getAttribute('aria-pressed'), 'false',
    'recovered refresh applies shell truth');
});

// ---------- suspect: hijri_adjust cache identity ----------
function tromsoWidget(store, calls, overrides, nowRef) {
  const cacheDay = { fajr: '06:20', sunrise: '11:30', dhuhr: '11:55',
    asr: '12:05', maghrib: '12:30', isha: '17:30' };
  return createWidget(store, calls, Object.assign({
    load_state: () => ({
      location_label: 'Tromso', latitude: 69.65, longitude: 18.96,
      timezone: 'Europe/Oslo', method: 3, scale: 1,
      generation: ++store.gen,
      days: { '2026-01-15': cacheDay, '2026-01-16': cacheDay }
    })
  }, overrides), { nowRef });
}
function rowTimes(widget) {
  const rows = {};
  for (const col of ['col-right', 'col-left']) {
    for (const row of widget.doc.getElementById(col).children) {
      rows[row.dataset.key] = row.querySelector('.time').textContent;
    }
  }
  return rows;
}
test('suspect) hijri flip refuses held cache fill, flip back restores it', async () => {
  const store = makeStore({ shellOver: { hijri_adjust: 0 } });
  const nowRef = { ms: Date.UTC(2026, 0, 15, 10, 0, 0) }; // 11:00 Oslo
  const widget = tromsoWidget(store, [], {}, nowRef);
  await tick();
  widget.runInterval(1000);
  await tick();
  // Local partial day: Asr unknown, same-identity cache fills it.
  assert.equal(rowTimes(widget).asr, '12:05');
  assert.equal(rowTimes(widget).maghrib, '12:18', 'local known event');
  // Flip the adjustment; a shell-only refresh (menu open)
  // must refuse the cache stamped under the old adjustment.
  store.shellOver = { hijri_adjust: 1 };
  widget.els.widget.fire('contextmenu',
    { clientX: 10, clientY: 10, preventDefault() {} });
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(rowTimes(widget).asr, '--:--',
    'old-adjustment cache no longer fills unknown Asr');
  assert.equal(rowTimes(widget).maghrib, '12:18',
    'local calculation unaffected');
  // Flip back: the held cache identity matches again.
  store.shellOver = { hijri_adjust: 0 };
  widget.els.widget.fire('contextmenu',
    { clientX: 10, clientY: 10, preventDefault() {} });
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(rowTimes(widget).asr, '12:05');
});
test('suspect) first shell adopts saved hijri_adjust into provisional stamp', async () => {
  const store = makeStore({ shellOver: { hijri_adjust: 1 } });
  const nowRef = { ms: Date.UTC(2026, 0, 15, 10, 0, 0) };
  const shellGate = deferred();
  let shellCalls = 0;
  const widget = tromsoWidget(store, [], {
    get_shell_state: () => {
      shellCalls++;
      if (shellCalls === 1) return shellGate.promise;
      return storeShell(store);
    }
  }, nowRef);
  await tick(); // load_state applied, shell still pending
  shellGate.resolve(storeShell(store));
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(rowTimes(widget).asr, '12:05',
    'cache served under saved adjustment still fills');
});

// ---------- suspect: adhan starting after play() timeout ----------
function lateAdhanWidget(playQueue, nowRef) {
  const store = makeStore({ enabled: false });
  const calls = [];
  const audios = [];
  class FakeAudio {
    constructor() {
      this.paused = 0; this.currentTime = 0; this.volume = 1;
      this.playCalls = 0; this.listeners = {};
      audios.push(this);
    }
    addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
    fire(t) { (this.listeners[t] || []).slice().forEach((f) => f()); }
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
test('suspect) playback starting after the play timeout is silenced', async () => {
  const nowRef = { ms: Date.UTC(2026, 11, 23, 12, 0, 10) };
  const play = deferred();
  const { widget, audios } = lateAdhanWidget(
    [() => play.promise], nowRef);
  await tick();
  widget.runInterval(1000); // Fajr due, play() pending
  await tick();
  assert.equal(audios[0].playCalls, 1);
  widget.runTimersMs(10000); // play timeout: pause + retry armed
  await tick();
  const pausedAtTimeout = audios[0].paused;
  assert.ok(pausedAtTimeout >= 1);
  // Playback only starts now: the playing guard silences it.
  audios[0].fire('playing');
  assert.ok(audios[0].paused > pausedAtTimeout,
    'late start paused by the playing guard');
  // And the late promise resolution silences it too; no
  // claim is stamped for a playback that never owned it.
  const pausedBeforeResolve = audios[0].paused;
  play.resolve();
  await tick();
  assert.ok(audios[0].paused > pausedBeforeResolve);
  assert.equal(widget.callsFor('claim_adhan').length, 0);
  // After an explicit stop, a further late start is silenced.
  widget.fireWindow('keydown', { key: 'Escape' });
  const pausedAfterStop = audios[0].paused;
  audios[0].fire('playing');
  assert.ok(audios[0].paused > pausedAfterStop,
    'start after stop is silenced');
});
test('suspect) late start does not pause the retry that replaced it', async () => {
  const nowRef = { ms: Date.UTC(2026, 11, 23, 12, 0, 10) };
  const first = deferred();
  const second = deferred();
  const { widget, audios } = lateAdhanWidget(
    [() => first.promise, () => second.promise], nowRef);
  await tick();
  widget.runInterval(1000);
  await tick();
  widget.runTimersMs(10000); // first attempt times out
  await tick();
  nowRef.ms += 16000; // retry spacing (15s) elapsed
  widget.runInterval(1000); // retry attempt starts
  await tick();
  assert.equal(audios[0].playCalls, 2);
  second.resolve();
  await tick();
  assert.equal(widget.els['menu-stop-adhan'].hidden, false);
  const paused = audios[0].paused;
  // The first play() finally resolves and a playing event
  // fires: the newer playback must not be paused.
  first.resolve();
  await tick();
  audios[0].fire('playing');
  assert.equal(audios[0].paused, paused);
  assert.equal(widget.els['menu-stop-adhan'].hidden, false);
});
test('medium 3b) known suhoor counts down when computeState is null', async () => {
  const store = makeStore({ shellOver: { ramadan_mode: 'on' } });
  const nowRef = { ms: Date.UTC(2026, 0, 15, 12, 0, 0) }; // 13:00 Oslo
  const widget = createWidget(store, [], {
    load_state: () => ({
      location_label: 'Tromso', latitude: 69.65, longitude: 18.96,
      timezone: 'Europe/Oslo', method: 3, scale: 1,
      generation: ++store.gen,
      days: {
        '2026-01-15': { fajr: null, sunrise: null, dhuhr: '11:55',
          asr: null, maghrib: '12:18', isha: null },
        '2026-01-16': { fajr: '06:14', sunrise: null, dhuhr: null,
          asr: null, maghrib: null, isha: null }
      }
    })
  }, { nowRef });
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.els['count-main'].textContent, '17:12',
    'suhoor countdown, not dashes');
  assert.equal(widget.doc.getElementById('count-sec').textContent, ':00');
});

// ---------- round 15, important 1: location-known gate ----------
function locationGateWidget(loadImpl) {
  const store = makeStore({ shellOver: { reminder_enabled: true } });
  const calls = [];
  const audios = [];
  class FakeAudio {
    constructor() {
      this.paused = 0; this.currentTime = 0; this.volume = 1;
      this.playCalls = 0; audios.push(this);
    }
    addEventListener() {}
    play() { this.playCalls++; return Promise.resolve(); }
    pause() { this.paused++; }
  }
  // 11:39:30 Cairo: inside the Dhuhr (11:54) reminder minute
  // of the Benha fallback days.
  const nowRef = { ms: Date.UTC(2026, 11, 23, 9, 39, 30) };
  let loadCalls = 0;
  const widget = createWidget(store, calls, {
    load_state: () => loadImpl(store, ++loadCalls),
    send_reminder: () => true,
    send_prayer_notification: () => true,
    claim_adhan: () => 'claimed',
    check_update: () => null
  }, { nowRef, Audio: FakeAudio });
  return { store, widget, nowRef, audios };
}
const benhaLoadPayload = (store) => ({
  location_label: 'بنها، مصر', latitude: 30.4668,
  longitude: 31.1848, timezone: 'Africa/Cairo', method: 5,
  scale: 1, generation: ++store.gen,
  days: { '2026-12-23': { fajr: '05:16', sunrise: '06:49',
    dhuhr: '11:54', asr: '14:41', maghrib: '17:00', isha: '18:23' } }
});
test('round15 important1) load timeout: no adhan/reminder/claim on Benha defaults until a real location arrives via shell', async () => {
  // load_state hangs forever: only the shell can open the gate.
  const { store, widget, nowRef, audios } = locationGateWidget(
    () => new Promise(() => {}));
  await tick();
  // Update check still recovers independently of the hung load.
  widget.runTimersMs(5000);
  await tick();
  assert.equal(widget.callsFor('check_update').length, 1);
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.callsFor('send_reminder').length, 0,
    'no reminder before the timeout either');
  // Timeout flips stateLoaded (intervals/scale recover) but
  // must not fire reminder/adhan on the Benha defaults or
  // burn the real prayer's dedupe.
  widget.runTimersMs(10000);
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.callsFor('send_reminder').length, 0,
    'timeout alone: no reminder');
  assert.equal(widget.callsFor('send_prayer_notification').length, 0);
  assert.equal(widget.callsFor('claim_adhan').length, 0,
    'no claim_adhan dedupe burn');
  assert.equal(audios.length ? audios[0].playCalls : 0, 0);
  // A bare timezone on the shell is not a place.
  store.shellOver = { reminder_enabled: true, timezone: 'Africa/Cairo' };
  widget.fireEvent('settings-changed', {});
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.callsFor('send_reminder').length, 0,
    'bare timezone does not open the gate');
  // A real location via shell opens it: reminder, then
  // adhan + claim at the prayer minute.
  store.shellOver = { reminder_enabled: true, latitude: 30.4668,
    longitude: 31.1848, location_label: 'بنها، مصر',
    timezone: 'Africa/Cairo' };
  widget.fireEvent('settings-changed', {});
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.callsFor('send_reminder').length, 1,
    'reminder fires once the shell carries a real location');
  nowRef.ms = Date.UTC(2026, 11, 23, 9, 54, 10); // 11:54:10 Cairo
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.callsFor('send_prayer_notification').length, 1);
  assert.equal(audios[0].playCalls, 1, 'adhan plays, location known');
  assert.equal(widget.callsFor('claim_adhan').length, 1,
    'claim stamped only for the real place');
});
test('round15 important1) load failure: no reminder until the retry load_state succeeds', async () => {
  const { widget, nowRef, audios } = locationGateWidget(
    (store, n) => {
      if (n === 1) throw 'bridge_down';
      return benhaLoadPayload(store);
    });
  await tick(); // failure settled: stateLoaded true, retry armed
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.callsFor('send_reminder').length, 0,
    'failed load: no reminder on defaults');
  assert.equal(widget.callsFor('claim_adhan').length, 0);
  widget.runTimersMs(2000); // retry succeeds
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(widget.callsFor('send_reminder').length, 1,
    'reminder after the first successful load_state');
  nowRef.ms = Date.UTC(2026, 11, 23, 9, 54, 10);
  widget.runInterval(1000);
  await tick();
  assert.equal(audios[0].playCalls, 1);
  assert.equal(widget.callsFor('claim_adhan').length, 1);
});

// ---------- round 15, medium 2: tomorrow iftar gate ----------
test('round15 medium2) tomorrow iftar gated by tomorrow Fajr known', () => {
  // Report scenario literally: Maghrib today 12:18 known and
  // past, no Fajr tomorrow, Maghrib tomorrow 12:20, now
  // 13:00. The old gate counted iftar in 84000 s, jumping
  // over the unknown suhoor; computeState is null too.
  const days = {
    '2026-01-15': { fajr: '06:14', sunrise: '11:29',
      dhuhr: '11:54', maghrib: '12:18' },
    '2026-01-16': { maghrib: '12:20' }
  };
  const now = new Date(2026, 0, 15, 13, 0, 0);
  assert.equal(L.computeState(days, now), null);
  assert.equal(L.ramadanState(days, now), null,
    'no iftar jump over an unknown suhoor');
  // Mirror: with tomorrow Fajr known, suhoor is the target.
  const known = {
    '2026-01-15': days['2026-01-15'],
    '2026-01-16': { fajr: '06:14', maghrib: '12:20' }
  };
  const rs = L.ramadanState(known, now);
  assert.equal(rs.kind, 'suhoor');
  assert.equal(rs.dateKey, '2026-01-16');
  // Iftar tomorrow still counts when tomorrow Fajr is known
  // but already past (shifted into tonight, 23:10).
  const shifted = {
    '2026-02-20': { fajr: '05:00', sunrise: '06:30', dhuhr: '12:00',
      asr: '15:00', maghrib: '17:50', isha: '19:10' },
    '2026-02-21': { fajr: '23:10', sunrise: '06:29', dhuhr: '12:00',
      asr: '15:00', maghrib: '17:51', isha: '19:11' }
  };
  const iftar = L.ramadanState(shifted, new Date(2026, 1, 20, 23, 15, 0));
  assert.equal(iftar.kind, 'iftar');
  assert.equal(iftar.dateKey, '2026-02-21');
  // Iftar today is untouched by the tomorrow gate.
  const todayIftar = L.ramadanState(days, new Date(2026, 0, 15, 12, 0, 0));
  assert.equal(todayIftar.kind, 'iftar');
  assert.equal(todayIftar.secondsLeft, 18 * 60);
});

// ---------- round 15, medium 3: probe timeout serialization ----------
test('round15 medium3) probe timeout does not release resize-save serialization before the invoke settles', async () => {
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
      if (saveCalls === 1) return probe.promise; // the probe hangs
      return storeShell(store, { autostart: store.autostart });
    }
  });
  await tick();
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('autostart') });
  await tick();
  widget.fireEvent('settings-changed', {}); // baseline echo: suspect
  await tick();
  widget.runTimersMs(1000); // retry probes, probe hangs at scale 1
  await tick();
  assert.deepEqual(savedScales, [1], 'probe captured scale 1');
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  widget.runTimersMs(400); // debounced resize save defers
  await tick();
  assert.deepEqual(savedScales, [1]);
  // The probe verdict times out ('unknown') while its invoke
  // is still live in Rust: the resize save must STILL wait,
  // or the late probe write stomps the newer size.
  widget.runTimersMs(10000);
  await tick();
  widget.runTimersMs(400);
  await tick();
  assert.deepEqual(savedScales, [1],
    'timeout releases the verdict, not the serialization');
  // The probe invoke finally settles (its write lands in
  // Rust now); only then does the resize save write, last.
  store.importing = false;
  probe.resolve(storeShell(store, { autostart: true }));
  await tick();
  widget.runTimersMs(400);
  await tick();
  assert.deepEqual(savedScales, [1, 1.05],
    'newer size is the last write after late probe settlement');
});

// ---------- round 15, small: widget banner hide() ----------
test('round15 small) keyboard-dismissed widget banner is not resurrected by a language change', async () => {
  const store = makeStore({ lang: 'ar' });
  const widget = createWidget(store, [], {
    get_shell_state: () => storeShell(store, { language: store.lang })
  });
  await tick();
  // The real banner owner, loaded as index.html loads it.
  vm.runInContext(src('settings-error.js'), widget.sandbox);
  const banner = widget.els['widget-error'];
  widget.sandbox.MeeqatWidgetError.show('boom');
  assert.equal(banner.hidden, false);
  assert.ok(banner.textContent.includes('boom'));
  banner.focus();
  banner.fire('keydown', { key: 'Escape', preventDefault() {},
    stopPropagation() {} });
  assert.equal(banner.hidden, true, 'Escape dismisses');
  assert.equal(widget.doc.activeElement, widget.els['btn-location'],
    'focus hands to the settings gear');
  // Language change -> applyLanguage -> banner refresh: a
  // dismissed banner stays dismissed (hide() cleared it).
  store.lang = 'en';
  widget.fireEvent('settings-changed', {});
  await tick();
  assert.equal(banner.hidden, true,
    'language change does not resurrect the banner');
  // Click dismissal goes through the same hide().
  widget.sandbox.MeeqatWidgetError.show('again');
  assert.equal(banner.hidden, false);
  banner.fire('click', { target: banner });
  assert.equal(banner.hidden, true);
  store.lang = 'ar';
  widget.fireEvent('settings-changed', {});
  await tick();
  assert.equal(banner.hidden, true,
    'click-dismissed banner also stays dismissed');
});

// ---------- round 15, small: partial anchor without daytime ----------
test('round15 small) partial day without daytime anchor anchors by nearest known event', () => {
  // Report examples: none of these drift a whole day.
  assert.deepEqual(L.partialDayMinutes({ maghrib: '11:00' }),
    { maghrib: 660 }, 'lone polar Maghrib stays today');
  assert.deepEqual(L.partialDayMinutes(
    { fajr: '07:00', maghrib: '11:00' }),
  { fajr: 420, maghrib: 660 }, 'Fajr+Maghrib stay today');
  assert.deepEqual(L.partialDayMinutes({ fajr: '12:20' }),
    { fajr: 740 }, 'lone afternoon Fajr stays today');
  // Natural anchoring is unbroken.
  assert.deepEqual(L.partialDayMinutes(
    { maghrib: '00:04', isha: '00:53' }),
  { maghrib: 1444, isha: 1493 }, 'after-midnight evening tonight');
  assert.deepEqual(L.partialDayMinutes({ maghrib: '00:04' }),
    { maghrib: 1444 }, 'lone after-midnight Maghrib tonight');
  assert.deepEqual(L.partialDayMinutes({ maghrib: '12:18' }),
    { maghrib: 738 }, 'polar midday Maghrib today');
  assert.deepEqual(L.partialDayMinutes(
    { maghrib: '11:00', isha: '12:00' }),
  { maghrib: 660, isha: 720 }, 'Maghrib before known Isha today');
  assert.deepEqual(L.partialDayMinutes({ fajr: '23:10' }),
    { fajr: -50 }, 'evening Fajr is last night');
  assert.deepEqual(L.partialDayMinutes({ fajr: '12:20',
    sunrise: '12:40', dhuhr: '13:00', asr: '14:00', isha: '16:00' }),
  { fajr: 740, sunrise: 760, dhuhr: 780, asr: 840, isha: 960 },
  'daytime-anchored afternoon day unchanged');
  // Countdown integration: the lone events are upcoming today.
  const maghribDay = { '2026-01-15': { maghrib: '11:00' } };
  const st = L.computeState(maghribDay, new Date(2026, 0, 15, 10, 0, 0));
  assert.equal(st.nextKey, 'maghrib');
  assert.equal(st.secondsLeft, 3600);
  const fajrDay = { '2026-01-15': { fajr: '12:20' } };
  const st2 = L.computeState(fajrDay, new Date(2026, 0, 15, 12, 0, 0));
  assert.equal(st2.nextKey, 'fajr');
  assert.equal(st2.secondsLeft, 20 * 60);
});

// ---------- round 15, suspect: satisfied scale verdict ----------
test('round15 suspect) re-read without scale is not satisfied', async () => {
  const { widget } = supersededScaleWidget((store) => ({
    location_label: 'بنها، مصر', latitude: 30.4668,
    longitude: 31.1848, timezone: 'Africa/Cairo', method: 5,
    // No scale field at all: state.scale still holds the
    // intended local 1.05 and must not compare to itself.
    generation: ++store.gen,
    days: { [TODAY]: { fajr: '05:15', sunrise: '06:48',
      dhuhr: '11:54', asr: '14:41', maghrib: '16:59', isha: '18:23' } }
  }));
  await tick();
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  widget.runTimersMs(400);
  await tick();
  assert.ok(widget.menuLines().includes(ar('widgetChangeSuperseded')),
    'absent scale is not satisfaction: '
      + widget.menuLines().join('|'));
});
test('round15 suspect) re-read scale dropped by generation guard is not satisfied', async () => {
  const store = makeStore({ gen: 19 });
  const calls = [];
  let loadCalls = 0;
  const fullDay = { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
    asr: '14:41', maghrib: '16:59', isha: '18:23' };
  const widget = createWidget(store, calls, {
    // Shell snapshots carry generations 20, 21, ... so the
    // scale-generation guard sits above the re-read's 15,
    // while the payload generation guard (initial load: 10)
    // still applies the re-read payload itself.
    load_state: () => {
      loadCalls++;
      return {
        location_label: 'بنها، مصر', latitude: 30.4668,
        longitude: 31.1848, timezone: 'Africa/Cairo', method: 5,
        scale: loadCalls === 1 ? 1 : 1.05,
        generation: loadCalls === 1 ? 10 : 15,
        days: { [TODAY]: fullDay }
      };
    },
    save_settings: () => { throw 'import_applied'; }
  });
  await tick();
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  widget.runTimersMs(400);
  await tick();
  assert.ok(widget.menuLines().includes(ar('widgetChangeSuperseded')),
    'generation-dropped scale is not satisfaction: '
      + widget.menuLines().join('|'));
});
test('round15 suspect) re-read scale actually applied is satisfied', async () => {
  const { widget } = supersededScaleWidget((store) => ({
    location_label: 'بنها، مصر', latitude: 30.4668,
    longitude: 31.1848, timezone: 'Africa/Cairo', method: 5,
    scale: 1.05, generation: ++store.gen,
    days: { [TODAY]: { fajr: '05:15', sunrise: '06:48',
      dhuhr: '11:54', asr: '14:41', maghrib: '16:59', isha: '18:23' } }
  }));
  await tick();
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  widget.runTimersMs(400);
  await tick();
  assert.ok(!widget.menuLines().includes(ar('widgetChangeSuperseded')),
    'applied scale landing on the intent is satisfaction');
});

// ---------- round 15, suspect: hung update check ----------
test('round15 suspect) hung update check times out, releases the flag and ignores the late reply', async () => {
  const store = makeStore();
  const calls = [];
  const checks = [];
  const widget = createWidget(store, calls, {
    check_update: () => {
      const d = deferred();
      checks.push(d);
      return d.promise;
    }
  });
  await tick();
  widget.runTimersMs(5000); // first check starts and hangs
  await tick();
  assert.equal(widget.callsFor('check_update').length, 1);
  widget.runInterval(6 * 3600000);
  await tick();
  assert.equal(widget.callsFor('check_update').length, 1,
    'flag held while the check is in flight');
  widget.runTimersMs(30000); // timeout releases the flag
  await tick();
  widget.runInterval(6 * 3600000);
  await tick();
  assert.equal(widget.callsFor('check_update').length, 2,
    'later check runs after the timeout');
  checks[1].resolve({ version: '9.9.9' });
  await tick();
  assert.ok(widget.menuLines().some((l) => l.includes('9.9.9')),
    'newer check badges: ' + widget.menuLines().join('|'));
  // The hung check finally answers with an older version:
  // ignored whole, the newer badge stands.
  checks[0].resolve({ version: '1.1.1' });
  await tick();
  assert.ok(widget.menuLines().some((l) => l.includes('9.9.9')));
  assert.ok(!widget.menuLines().some((l) => l.includes('1.1.1')),
    'late reply ignored');
  // A late up-to-date answer must not clear a newer badge.
  widget.runInterval(6 * 3600000);
  await tick();
  assert.equal(widget.callsFor('check_update').length, 3);
  widget.runTimersMs(30000);
  await tick();
  widget.runInterval(6 * 3600000);
  await tick();
  assert.equal(widget.callsFor('check_update').length, 4);
  checks[3].resolve({ version: '10.0.0' });
  await tick();
  checks[2].resolve(null);
  await tick();
  assert.ok(widget.menuLines().some((l) => l.includes('10.0.0')),
    'late up-to-date does not clear the newer badge');
});
