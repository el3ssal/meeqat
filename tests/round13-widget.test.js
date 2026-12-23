'use strict';
// Round 13 widget batch (audit 2026-12-23 round 13, frontend):
// partial polar day alone without cache (medium 1), widget
// tick not gated on the first load_state (medium 2), probe
// guard re-check + honest satisfied (medium 3), unknown
// import counter captured before refresh in app.js paths
// (medium 4), cache identity incl. timezone/method/school/
// rule + DST skipped hour + widget a11y (smalls), bounded
// streak + empty timezone not falsely known (suspects).
// Logic tests run the real calc; widget tests run app.js in
// a vm against a light fake DOM (harness adapted from the
// round-12 widget tests), so the races are exercised.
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


// ---------- medium 1: partial polar day alone, no cache ----------
function tromsoDays() {
  const days = {};
  for (const d of ['2026-01-14', '2026-01-15', '2026-01-16']) {
    const usable = L.usableLocalDay(C.calcDay({
      lat: 69.65, lng: 18.96, date: d, tzOffsetMinutes: 60,
      methodId: 3, highLatRule: 'angle' }));
    if (usable) days[d] = usable;
  }
  return days;
}

test('medium1) Tromso 2026-01-15 partial day keeps every known event', () => {
  const days = tromsoDays();
  // Report scenario literally: Asr does not occur, the rest
  // is known. Nothing is invented for Asr.
  assert.deepEqual(days['2026-01-15'], {
    fajr: '06:14', sunrise: '11:29', dhuhr: '11:54',
    maghrib: '12:18', isha: '17:22' });
  assert.equal(days['2026-01-15'].asr, undefined);
  assert.equal(L.format12h(days['2026-01-15'].asr), '--:--');
  // No cache at all: the partial day alone is effective.
  const eff = L.selectEffectiveDays(days, null, null, null);
  assert.equal(eff, days);
  // Noon: countdown to the known Maghrib, not dashes.
  const noon = L.computeState(eff, new Date(2026, 0, 15, 12, 0, 0));
  assert.equal(noon.nextKey, 'maghrib');
  assert.equal(noon.nextTime24, '12:18');
  assert.equal(noon.secondsLeft, 18 * 60);
  assert.equal(noon.today.maghrib, '12:18');
  assert.equal(noon.today.asr, undefined);
  // Before sunrise the target is Dhuhr, never sunrise.
  const morning = L.computeState(eff, new Date(2026, 0, 15, 11, 0, 0));
  assert.equal(morning.nextKey, 'dhuhr');
  // After the known Isha: tomorrow's known Fajr.
  const evening = L.computeState(eff, new Date(2026, 0, 15, 18, 0, 0));
  assert.equal(evening.nextKey, 'fajr');
  assert.equal(evening.nextDateKey, '2026-01-16');
  // Ramadan: the known iftar is not ignored for tomorrow's
  // suhoor (~18h away in the old Fajr-only reduction).
  const rs = L.ramadanState(eff, new Date(2026, 0, 15, 12, 0, 0));
  assert.equal(rs.kind, 'iftar');
  assert.equal(rs.secondsLeft, 18 * 60);
  assert.equal(rs.prayer, 'maghrib');
  // Reminder + adhan for the known events.
  const rem = L.reminderDue(eff, new Date(2026, 0, 15, 12, 3, 30));
  assert.equal(rem.prayer, 'maghrib');
  assert.equal(rem.dedupeKey, '2026-01-15:maghrib');
  assert.equal(L.prayerDue(eff, new Date(2026, 0, 15, 11, 54, 10)).prayer,
    'dhuhr');
  assert.equal(L.prayerDue(eff, new Date(2026, 0, 15, 12, 18, 10)).prayer,
    'maghrib');
  assert.equal(L.prayerDue(eff, new Date(2026, 0, 15, 17, 22, 10)).prayer,
    'isha');
  // Sunrise never sounds.
  assert.equal(L.prayerDue(eff, new Date(2026, 0, 15, 11, 29, 10)), null);
});

test('medium1) partial local merges same-identity cache per event', () => {
  const id = L.locationIdentity(69.65, 18.96, 'Europe/Oslo',
    'Tromso', 3, 0, 'angle');
  const local = { '2026-01-15': { fajr: '06:14', sunrise: '11:29',
    dhuhr: '11:54', maghrib: '12:18', isha: '17:22' } };
  const cache = { '2026-01-15': { fajr: '06:20', sunrise: '11:30',
    dhuhr: '11:55', asr: '14:00', maghrib: '15:00', isha: '17:30' } };
  // Cache Asr 14:00 is far after local Maghrib 12:18: the
  // merge is incoherent (beyond any offset), so the
  // coherent cached full day stands.
  const eff = L.selectEffectiveDays(local, cache, id, id);
  assert.deepEqual(eff['2026-01-15'], cache['2026-01-15']);
  // A coherent cache fills only the unknown Asr; local known
  // events win over cached ones.
  const cache2 = { '2026-01-15': { fajr: '06:20', sunrise: '11:30',
    dhuhr: '11:55', asr: '12:05', maghrib: '12:30', isha: '17:30' } };
  const eff2 = L.selectEffectiveDays(local, cache2, id, id);
  assert.equal(eff2['2026-01-15'].asr, '12:05');
  assert.equal(eff2['2026-01-15'].maghrib, '12:18');
  assert.equal(eff2['2026-01-15'].fajr, '06:14');
});

test('medium1) corrupt full day is not resurrected as partial', () => {
  const corrupt = { fajr: '06:00', sunrise: '07:00', dhuhr: '12:00',
    asr: '15:00', maghrib: '09:00', isha: '19:00' };
  assert.equal(L.partialDayMinutes(corrupt), null);
  assert.deepEqual(L.usableLocalDay(corrupt), { fajr: '06:00' });
  // Maghrib unwrapped past midnight on a partial today is
  // tonight's countdown target.
  const days = { '2026-06-21': { dhuhr: '12:46', maghrib: '00:04' } };
  const st = L.computeState(days, new Date(2026, 5, 21, 23, 0, 0));
  assert.equal(st.nextKey, 'maghrib');
  assert.equal(st.secondsLeft, 64 * 60);
  // Tomorrow does not jump over an unknown evening.
  const blocked = { '2026-01-15': { dhuhr: '11:54' },
    '2026-01-16': { fajr: '06:12', dhuhr: '11:54' } };
  assert.equal(L.computeState(blocked, new Date(2026, 0, 15, 13, 0, 0)),
    null);
});

// ---------- small: cache identity ----------
test('small) identity includes timezone/method/school/rule at same coords', () => {
  const here = L.locationIdentity(69.65, 18.96, 'Europe/Oslo',
    'Tromso', 3, 0, 'angle');
  const same = L.locationIdentity(69.65, 18.96, 'Europe/Oslo',
    'Tromsø', 3, 0, 'angle');
  assert.equal(L.sameLocationIdentity(here, same), true);
  // Same coordinates, another zone: old-zone times never merge.
  const otherZone = L.locationIdentity(69.65, 18.96, 'Africa/Cairo',
    'Tromso', 3, 0, 'angle');
  assert.equal(L.sameLocationIdentity(here, otherZone), false);
  const local = { '2026-01-15': { fajr: '06:14', maghrib: '12:18' } };
  const cache = { '2026-01-15': { fajr: '04:14', sunrise: '05:29',
    dhuhr: '09:54', asr: '11:00', maghrib: '10:18', isha: '15:22' } };
  assert.equal(L.selectEffectiveDays(local, cache, otherZone, here),
    local);
  // Known-vs-unknown method/school/rule is a mismatch.
  for (const partial of [
    L.locationIdentity(69.65, 18.96, 'Europe/Oslo', 'Tromso', null, 0, 'angle'),
    L.locationIdentity(69.65, 18.96, 'Europe/Oslo', 'Tromso', 3, null, 'angle'),
    L.locationIdentity(69.65, 18.96, 'Europe/Oslo', 'Tromso', 3, 0, null),
    L.locationIdentity(69.65, 18.96, null, 'Tromso', 3, 0, 'angle')
  ]) {
    assert.equal(L.sameLocationIdentity(partial, here), false);
    assert.equal(L.selectEffectiveDays(local, cache, partial, here),
      local);
  }
});

// ---------- small: DST skipped hour ----------
test('small) skipped DST hour lands on the transition instant', () => {
  // New York 2026-03-08: 02:00 EST -> 03:00 EDT at 07:00Z.
  const at = (mins) => L.wallToInstantMs('2026-03-08', mins,
    'America/New_York');
  assert.equal(new Date(at(150)).toISOString(),
    '2026-03-08T07:00:00.000Z'); // 02:30 nonexistent
  assert.equal(new Date(at(120)).toISOString(),
    '2026-03-08T07:00:00.000Z'); // 02:00 nonexistent
  assert.equal(new Date(at(179)).toISOString(),
    '2026-03-08T07:00:00.000Z'); // 02:59 nonexistent
  assert.equal(new Date(at(119)).toISOString(),
    '2026-03-08T06:59:00.000Z'); // 01:59 real
  assert.equal(new Date(at(180)).toISOString(),
    '2026-03-08T07:00:00.000Z'); // 03:00 real
  // Monotonic: a prayer inside the gap never fires an hour
  // late, and never before the last real minute before it.
  assert.ok(at(119) < at(150) && at(150) <= at(180));
});

// ---------- suspect: bounded streak ----------
test('suspect) streak loop is bounded on a huge imported tracking map', () => {
  const data = {};
  const today = new Date(2026, 11, 23, 12, 0, 0);
  for (let i = 1; i <= 40000; i++) {
    data[L.dateKey(L.addDays(today, -i))] = {
      fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true };
  }
  const stats = L.trackingStats(data, today);
  assert.equal(stats.streak, 36600);
  assert.equal(stats.last7, 100);
});

// ---------- medium 2: tick starts before load_state settles ----------
test('medium2) countdown ticks while the first load_state hangs', async () => {
  const store = makeStore();
  const calls = [];
  const load = deferred();
  const nowRef = { ms: Date.UTC(2026, 11, 23, 4, 0, 0) }; // 06:00 Cairo
  const widget = createWidget(store, calls, {
    load_state: () => load.promise
  }, { nowRef });
  await tick();
  // The 1s interval exists although load_state never settled.
  assert.ok(widget.intervals.some((i) => i.ms === 1000),
    'tick interval registered before load_state settles');
  const before = widget.els['count-main'].textContent;
  nowRef.ms += 61000;
  widget.runInterval(1000);
  await tick();
  const after = widget.els['count-main'].textContent;
  assert.notEqual(after, before, 'countdown moved during the hang');
  assert.equal(after, '05:52');
  // No reminder/adhan may fire on fallback days meanwhile.
  assert.equal(widget.callsFor('send_reminder').length, 0);
  assert.equal(widget.callsFor('send_prayer_notification').length, 0);
  load.resolve({
    location_label: 'بنها، مصر', latitude: 30.4668,
    longitude: 31.1848, timezone: 'Africa/Cairo', method: 5,
    scale: 1, generation: ++store.gen, days: {} });
  await tick();
});

// ---------- medium 1 in the widget: partial rows ----------
test('medium1) widget shows known polar rows, dashes unknown Asr', async () => {
  const store = makeStore();
  const nowRef = { ms: Date.UTC(2026, 0, 15, 10, 0, 0) }; // 11:00 Oslo
  const widget = createWidget(store, [], {
    load_state: () => ({
      location_label: 'Tromso', latitude: 69.65, longitude: 18.96,
      timezone: 'Europe/Oslo', method: 3, scale: 1,
      generation: ++store.gen, days: {}, source: 'offline' })
  }, { nowRef });
  await tick();
  widget.runInterval(1000);
  await tick();
  const rows = {};
  for (const col of ['col-right', 'col-left']) {
    for (const row of widget.doc.getElementById(col).children) {
      rows[row.dataset.key] = row.querySelector('.time').textContent;
    }
  }
  assert.equal(rows.sunrise, '11:29');
  assert.equal(rows.dhuhr, '11:54');
  assert.equal(rows.maghrib, '12:18');
  assert.equal(rows.isha, '05:22');
  assert.equal(rows.asr, '--:--');
  assert.equal(widget.els['count-main'].textContent, '00:54');
});

// ---------- medium 3: probe guard + honest satisfied ----------
function autostartWidget(store, calls, overrides) {
  return createWidget(store, calls, Object.assign({
    get_shell_state: () => storeShell(store,
      { autostart: store.autostart }),
    set_autostart: (args) => {
      if (store.importing) throw 'import_in_progress';
      store.autostart = args.enabled;
      return storeShell(store, { autostart: store.autostart });
    }
  }, overrides));
}

test('medium3) newer click during probe is not stomped by probe free', async () => {
  const store = makeStore({ autostart: true, importing: true });
  const calls = [];
  const probe = deferred();
  const widget = autostartWidget(store, calls, {
    save_settings: () => probe.promise
  });
  await tick();
  // First click during the import: refused, retry pending.
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('autostart') });
  await tick();
  assert.equal(widget.callsFor('set_autostart').length, 1);
  // Baseline echo marks the retry suspect.
  widget.fireEvent('settings-changed', {});
  await tick();
  // Retry probes the import slot; the probe hangs.
  widget.runTimersMs(1000);
  await tick();
  assert.equal(widget.callsFor('save_settings').length, 1);
  // A newer click on the same field lands meanwhile.
  store.importing = false;
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('autostart') });
  await tick();
  assert.equal(widget.callsFor('set_autostart').length, 2);
  assert.equal(store.autostart, false);
  // Probe returns free: the stale retry must not re-send.
  probe.resolve(storeShell(store, { autostart: false }));
  await tick();
  assert.equal(widget.callsFor('set_autostart').length, 2,
    'stale absolute value not sent after the newer click');
  assert.ok(!widget.menuLines().includes(ar('widgetChangeSuperseded')),
    'local supersede cancels silently');
});

test('medium3) satisfied is not claimed when the re-read fails', async () => {
  const store = makeStore({ autostart: true, importing: true });
  const calls = [];
  let failShell = false;
  const widget = autostartWidget(store, calls, {
    get_shell_state: () => {
      if (failShell) throw 'io_error';
      return storeShell(store, { autostart: store.autostart });
    },
    save_settings: () => { throw 'import_applied'; }
  });
  await tick();
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('autostart') });
  await tick();
  // Baseline echo -> suspect; the import then applies in
  // Rust (landing wherever), the probe says applied, and
  // the re-read fails. The optimistic local value equals
  // the intent, but that is not proof of satisfaction.
  widget.fireEvent('settings-changed', {});
  await tick();
  failShell = true;
  widget.runTimersMs(1000);
  await tick();
  assert.equal(widget.callsFor('set_autostart').length, 1);
  assert.ok(widget.menuLines().includes(ar('widgetChangeSuperseded')),
    'visible superseded, not silent false satisfaction: '
      + widget.menuLines().join('|'));
});

// ---------- medium 4: unknown counter, app.js paths ----------
test('medium4) unknown counter at click: refresh, fail visibly, no write', async () => {
  const store = makeStore({ importCount: 3 });
  const calls = [];
  let shellReads = 0;
  const widget = createWidget(store, calls, {
    get_shell_state: () => {
      shellReads++;
      return shellReads === 1
        ? storeShell(store, { import_applied_count: undefined })
        : storeShell(store);
    },
    set_autostart: (args) => storeShell(store,
      { autostart: args.enabled })
  });
  await tick();
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('autostart') });
  await tick();
  assert.equal(widget.callsFor('set_autostart').length, 0,
    'post-refresh counter never guards the pre-refresh value');
  assert.ok(widget.menuLines().includes(ar('tempProblem')),
    'failure is visible: ' + widget.menuLines().join('|'));
  // The counter is known now: the next click writes with it.
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('autostart') });
  await tick();
  const found = widget.callsFor('set_autostart');
  assert.equal(found.length, 1);
  assert.equal(found[0].args.expectedImportCount, 3);
});

test('medium4) unknown counter at resize: no scale write, visible failure', async () => {
  const store = makeStore({ importCount: 3 });
  const calls = [];
  let shellReads = 0;
  const widget = createWidget(store, calls, {
    get_shell_state: () => {
      shellReads++;
      return shellReads === 1
        ? storeShell(store, { import_applied_count: undefined })
        : storeShell(store);
    },
    save_settings: () => storeShell(store)
  });
  await tick();
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  widget.runTimersMs(400);
  await tick();
  assert.equal(widget.callsFor('save_settings').length, 0,
    'post-refresh counter never guards the pre-refresh size');
  assert.ok(widget.menuLines().includes(ar('scaleSaveFailed')),
    'failure is visible: ' + widget.menuLines().join('|'));
  // Next resize captures the now-known counter and saves.
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  widget.runTimersMs(400);
  await tick();
  const found = widget.callsFor('save_settings');
  assert.equal(found.length, 1);
  assert.equal(found[0].args.expectedImportCount, 3);
});

// ---------- small: widget a11y ----------
test('small) aria-pressed on tracking/context toggles; banner keyboard', async () => {
  const store = makeStore();
  const widget = createWidget(store, [], {});
  await tick();
  // Context toggles expose state.
  assert.equal(widget.menuBtn('autostart').getAttribute('aria-pressed'),
    'true');
  assert.equal(widget.menuBtn('tray').getAttribute('aria-pressed'),
    'true');
  // Tracking buttons expose pressed state and flip it.
  const fajr = widget.trackingBtn('fajr');
  assert.ok(fajr, 'tracking row rendered');
  assert.equal(fajr.getAttribute('aria-pressed'), 'false');
  fajr.click();
  await tick();
  assert.equal(widget.trackingBtn('fajr').getAttribute('aria-pressed'),
    'true');
  // Error banner: focusable, Escape dismisses, focus hands
  // to the settings gear.
  const banner = widget.els['widget-error'];
  banner.hidden = false;
  banner.textContent = 'boom';
  assert.equal(banner.tabIndex, 0);
  banner.focus();
  banner.fire('keydown', { key: 'Escape', preventDefault() {},
    stopPropagation() {} });
  assert.equal(banner.hidden, true);
  assert.equal(widget.doc.activeElement, widget.els['btn-location']);
});

test('small) sticky face message dismisses with Escape', async () => {
  const store = makeStore({ importCount: 3 });
  let shellReads = 0;
  const widget = createWidget(store, [], {
    get_shell_state: () => {
      shellReads++;
      return shellReads === 1
        ? storeShell(store, { import_applied_count: undefined })
        : storeShell(store);
    },
    set_autostart: (args) => storeShell(store,
      { autostart: args.enabled })
  });
  await tick();
  widget.els['context-menu'].fire('click',
    { target: widget.menuBtn('autostart') });
  await tick();
  const face = widget.els['widget-message'];
  assert.equal(face.hidden, false);
  face.focus();
  face.fire('keydown', { key: 'Escape', preventDefault() {},
    stopPropagation() {} });
  await tick();
  assert.equal(face.hidden, true);
});

// ---------- suspect: empty timezone is not falsely known ----------
test('suspect) empty timezone: cached city times do not pose as known', async () => {
  const full = { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
    asr: '14:41', maghrib: '16:59', isha: '18:23' };
  const nowRef = { ms: Date.UTC(2026, 11, 23, 4, 0, 0) };
  const mk = (timezone) => {
    const store = makeStore();
    return createWidget(store, [], {
      load_state: () => ({
        location_label: 'Nowhere City', latitude: null,
        longitude: null, timezone, method: 5, scale: 1,
        generation: ++store.gen,
        days: { '2026-12-23': full, '2026-12-24': full } })
    }, { nowRef });
  };
  const unknown = mk('');
  await tick();
  unknown.runInterval(1000);
  await tick();
  assert.equal(unknown.els['count-main'].textContent, '--:--');
  const row = unknown.els['col-right'].querySelectorAll('.row')[0];
  assert.equal(row.querySelector('.time').textContent, '--:--');
  // The same payload with a real zone shows its times.
  const known = mk('Africa/Cairo');
  await tick();
  known.runInterval(1000);
  await tick();
  assert.equal(known.els['count-main'].textContent, '05:54');
});

test('round13 a11y: grip has a keyboard alternative', () => {
  const html = src('index.html');
  assert.ok(html.includes('id="grip"'));
  assert.ok(/id="grip"[^>]*tabindex="0"/.test(html));
  assert.ok(/id="grip"[^>]*role="slider"/.test(html));
  const app = src('app.js');
  assert.ok(app.includes("el.grip.addEventListener('keydown'"));
  assert.ok(app.includes("el.grip.setAttribute('aria-label', t('resize'))"));
});
