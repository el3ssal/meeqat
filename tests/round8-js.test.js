'use strict';
// Round 8 JS batch (audit 2026-12-23): deferred widget writes
// must not stomp newer changes (#1), partial import waits for
// both re-reads and keeps controls locked on shell-refresh
// failure (#2), scale save refused by an import never retries
// over the imported scale (#3), late geolocation cannot sync
// over an import (#4), adhan disabled during play() pending
// returns on re-enable (#5), plus the small items 6-11.
// Both windows run in a vm against a light fake DOM and a
// shared fake Rust store, so the races are exercised, not
// grepped (harness adapted from round7-js.test.js).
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

// ---------- #1 deferred retry vs newer change ----------
test('1) intervening Settings unmark cancels the widget import retry', async () => {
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
  const settings = createSettings(store, calls);
  await tick();
  // Widget marks Fajr during the import: refused, retry armed.
  widget.trackingBtn('fajr').click();
  await tick();
  assert.equal(markAttempts, 1);
  assert.ok(widget.trackingBtn('fajr').className.includes('done'));
  // Import lands with Fajr marked (applied-import counter
  // moves, as in Rust); Settings then unmarks it (the newer
  // change), and the broadcast reaches the widget.
  store.tracking[TODAY].fajr = true;
  store.importCount++;
  settings.fireEvent('settings-changed', null);
  await tick();
  const box = settings.trackingBox('fajr');
  assert.equal(box.checked, true);
  box.checked = false;
  box.fire('change');
  await tick();
  assert.equal(store.tracking[TODAY].fajr, false);
  widget.fireEvent('settings-changed', null);
  await tick();
  assert.ok(!widget.trackingBtn('fajr').className.includes('done'));
  // The retry fires now — and must cancel, not re-send true.
  widget.runTimersMs(1000);
  await tick();
  assert.equal(markAttempts, 1);
  assert.equal(store.tracking[TODAY].fajr, false);
  assert.ok(!widget.trackingBtn('fajr').className.includes('done'));
});

test('1) intervening autostart change cancels the widget import retry', async () => {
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
  assert.deepEqual(clone(widget.callsFor('set_autostart')[0].args),
    { enabled: false, expectedImportCount: 0 });
  // Import applied autostart=false (counter moves); a newer
  // Settings change turned it back on and the broadcast
  // shell reaches us.
  store.importCount++;
  store.shellOver.autostart = true;
  widget.fireEvent('settings-changed', null);
  await tick();
  widget.runTimersMs(1000);
  await tick();
  assert.equal(attempts, 1);
  const check = btn.querySelectorAll('[data-check]')[0];
  assert.equal(check.textContent, '✓');
});

test('1) newer local toggle supersedes the pending retry for that prayer', async () => {
  const store = makeStore();
  const calls = [];
  const sent = [];
  const widget = createWidget(store, calls, {
    set_tracking_prayer: (args) => {
      sent.push(args.value);
      if (sent.length <= 2) throw 'import_in_progress';
      store.tracking[args.dateKey][args.prayer] = args.value;
      return storeShell(store);
    }
  });
  await tick();
  widget.trackingBtn('fajr').click(); // mark, refused
  await tick();
  widget.trackingBtn('fajr').click(); // unmark, also refused
  await tick();
  assert.deepEqual(sent, [true, false]);
  widget.runTimersMs(1000); // both retries come due
  await tick();
  // Only the newer (false) retry re-sent; the stale true one
  // cancelled itself.
  assert.deepEqual(sent, [true, false, false]);
  assert.equal(store.tracking[TODAY].fajr, false);
});

test('1) field guard: only the same field cancels', () => {
  const g = L.createFieldChangeGuard();
  const snap = g.snapshot(['tracking:2026-12-23:fajr', 'tracking-enabled']);
  assert.equal(g.isCurrent(snap), true);
  g.bump('autostart');
  g.bump('tracking:2026-12-23:dhuhr');
  assert.equal(g.isCurrent(snap), true);
  g.bump('tracking:2026-12-23:fajr');
  assert.equal(g.isCurrent(snap), false);
});

// ---------- #2 partial import waits / shell-refresh failure ----------
test('2) partial import: controls stay locked until BOTH re-reads settle', async () => {
  const store = makeStore();
  const calls = [];
  let imported = false;
  const shellRead = deferred();
  const locationRead = deferred();
  const settings = createSettings(store, calls, {
    import_settings: () => {
      imported = true;
      throw 'import_partial_settings_applied_cache_save_failed';
    },
    get_shell_state: () => imported
      ? shellRead.promise
      : storeShell(store),
    load_state: () => imported
      ? locationRead.promise
      : { location_label: 'بنها، مصر', location_kind: 'city',
        latitude: 30.4668, longitude: 31.1848, timezone: 'Africa/Cairo',
        method: 5, scale: 1, generation: ++store.gen, days: {} }
  });
  await tick();
  const oldBox = settings.trackingBox('fajr');
  oldBox.focus();
  settings.els['btn-import-settings'].click(); // arm
  await tick();
  settings.els['btn-import-settings'].click(); // confirm
  await tick();
  assert.equal(settings.callsFor('import_settings').length, 1);
  // Both re-reads in flight: every control still locked, and
  // the partial message not written yet.
  assert.equal(settings.els['chk-reminder'].disabled, true);
  assert.equal(settings.els['btn-import-settings'].disabled, true);
  assert.ok(!settings.sectionMessage('shortcuts')
    .includes(I.t('en', 'importPartialApplied')));
  // Shell lands (language -> en) but location still pending:
  // still locked.
  shellRead.resolve(shellPayload({ generation: ++store.gen,
    language: 'en', tracking_enabled: true,
    tracking: { [TODAY]: day() } }));
  await tick();
  assert.equal(settings.els['sel-language'].value, 'en');
  assert.equal(settings.els['chk-reminder'].disabled, true);
  // Location lands: now controls unlock, message in the
  // post-import language, focus restored to the rebuilt box.
  locationRead.resolve({ location_label: 'Muscat، Oman',
    location_kind: 'city', latitude: 23.588, longitude: 58.3829,
    timezone: 'Asia/Muscat', method: 8, scale: 1,
    generation: ++store.gen, days: {} });
  await tick();
  assert.equal(settings.els['chk-reminder'].disabled, false);
  assert.ok(settings.els['panel-current-label'].textContent
    .includes('Muscat'));
  assert.ok(settings.sectionMessage('shortcuts')
    .includes(I.t('en', 'importPartialApplied')));
  assert.equal(settings.doc.activeElement.dataset.trackingPrayer, 'fajr');
  assert.notEqual(settings.doc.activeElement, oldBox);
});

test('2) partial import: shell-refresh failure stays locked, retries, then unlocks', async () => {
  const store = makeStore();
  const calls = [];
  let imported = false;
  let shellReadsAfterImport = 0;
  const settings = createSettings(store, calls, {
    import_settings: () => {
      imported = true;
      throw 'import_partial_settings_applied_cache_save_failed: io';
    },
    get_shell_state: () => {
      if (!imported) return storeShell(store);
      shellReadsAfterImport++;
      if (shellReadsAfterImport === 1) throw 'boom';
      return shellPayload({ generation: ++store.gen, language: 'en',
        tracking_enabled: true, tracking: { [TODAY]: day() } });
    },
    load_state: () => imported
      ? { location_label: 'Muscat، Oman', location_kind: 'city',
        latitude: 23.588, longitude: 58.3829, timezone: 'Asia/Muscat',
        method: 8, scale: 1, generation: ++store.gen, days: {} }
      : { location_label: 'بنها، مصر', location_kind: 'city',
        latitude: 30.4668, longitude: 31.1848, timezone: 'Africa/Cairo',
        method: 5, scale: 1, generation: ++store.gen, days: {} }
  });
  await tick();
  settings.els['btn-import-settings'].click();
  await tick();
  settings.els['btn-import-settings'].click();
  await tick();
  // get_shell_state failed: controls remain locked (never
  // stale-but-editable) with an explicit message.
  assert.equal(settings.els['chk-reminder'].disabled, true);
  assert.equal(settings.els['btn-import-settings'].disabled, true);
  assert.equal(settings.sectionMessage('shortcuts'),
    I.t('ar', 'importPartialRefreshFailed'));
  // The automatic retry lands: imported shell applies,
  // controls unlock, partial message in the new language.
  settings.runTimersMs(1000);
  await tick();
  assert.equal(shellReadsAfterImport, 2);
  assert.equal(settings.els['sel-language'].value, 'en');
  assert.equal(settings.els['chk-reminder'].disabled, false);
  assert.ok(settings.sectionMessage('shortcuts')
    .includes(I.t('en', 'importPartialApplied')));
});

// ---------- #3 scale save vs import ----------
test('3) scale save refused by import: no retry, imported scale applies', async () => {
  const store = makeStore();
  const calls = [];
  let importedScale = 1;
  const widget = createWidget(store, calls, {
    save_settings: () => { throw 'import_in_progress'; },
    load_state: () => ({
      location_label: 'بنها، مصر', location_kind: 'city',
      latitude: 30.4668, longitude: 31.1848, timezone: 'Africa/Cairo',
      method: 5, scale: importedScale, generation: ++store.gen,
      days: { [TODAY]: { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
        asr: '14:41', maghrib: '16:59', isha: '18:23' } }
    })
  });
  await tick();
  // User resizes during the import; the debounced save is
  // refused with import_in_progress.
  importedScale = 1.4;
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  widget.runTimersMs(400);
  await tick();
  assert.equal(widget.callsFor('save_settings').length, 1);
  // Guard released + re-read: imported scale on content
  // (--scale) and frame (resize_widget), message visible.
  assert.equal(widget.doc.documentElement.style.props['--scale'], '1.4');
  const resizes = widget.callsFor('resize_widget');
  assert.equal(resizes[resizes.length - 1].args.scale, 1.4);
  assert.equal(widget.els['menu-error'].textContent,
    I.t('ar', 'importInProgress'));
  // No retry ever re-sends the pre-import local scale.
  widget.runTimers();
  await tick();
  assert.equal(widget.callsFor('save_settings').length, 1);
});

test('3) failed scale retry is superseded by a newer external scale', async () => {
  const store = makeStore();
  const calls = [];
  let externalScale = 1;
  const widget = createWidget(store, calls, {
    save_settings: () => { throw 'io_error'; },
    get_shell_state: () => storeShell(store, { scale: externalScale }),
    load_state: () => ({
      location_label: 'بنها، مصر', location_kind: 'city',
      latitude: 30.4668, longitude: 31.1848, timezone: 'Africa/Cairo',
      method: 5, scale: externalScale, generation: ++store.gen,
      days: { [TODAY]: { fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
        asr: '14:41', maghrib: '16:59', isha: '18:23' } }
    })
  });
  await tick();
  widget.fireWindow('wheel',
    { ctrlKey: true, deltaY: -100, preventDefault() {} });
  widget.runTimersMs(400); // save attempt fails, retry armed
  await tick();
  assert.equal(widget.callsFor('save_settings').length, 1);
  // An import lands meanwhile with its own scale: it applies
  // instead of being dropped behind the failed retry's guard.
  externalScale = 1.4;
  widget.fireEvent('settings-changed', null);
  await tick();
  assert.equal(widget.doc.documentElement.style.props['--scale'], '1.4');
  widget.runTimers(); // the old retry must be gone
  await tick();
  assert.equal(widget.callsFor('save_settings').length, 1);
});

// ---------- #4 late geolocation ----------
test('4) geolocation fix landing after an import never syncs over it', async () => {
  const store = makeStore();
  const calls = [];
  let geoSuccess = null;
  let imported = false;
  const settings = createSettings(store, calls, {
    import_settings: () => {
      imported = true;
      return shellPayload({ generation: ++store.gen, language: 'en',
        tracking_enabled: true, tracking: { [TODAY]: day() } });
    },
    load_state: () => imported
      ? { location_label: 'Muscat، Oman', location_kind: 'city',
        latitude: 23.588, longitude: 58.3829, timezone: 'Asia/Muscat',
        method: 8, scale: 1, generation: ++store.gen, days: {} }
      : { location_label: 'بنها، مصر', location_kind: 'city',
        latitude: 30.4668, longitude: 31.1848, timezone: 'Africa/Cairo',
        method: 5, scale: 1, generation: ++store.gen, days: {} },
    sync_location: () => { throw 'must not be called'; }
  }, { geolocation: {
    getCurrentPosition: (ok) => { geoSuccess = ok; }
  } });
  await tick();
  settings.els['btn-current-location'].click();
  assert.ok(geoSuccess, 'geolocation request pending');
  // Import runs and applies its location first.
  settings.els['btn-import-settings'].click();
  await tick();
  settings.els['btn-import-settings'].click();
  await tick();
  assert.equal(settings.callsFor('import_settings').length, 1);
  assert.ok(settings.els['panel-current-label'].textContent
    .includes('Muscat'));
  // The stale fix arrives now: dropped, no sync, label stays.
  geoSuccess({ coords: { latitude: 30.0, longitude: 31.0 } });
  await tick();
  assert.equal(settings.callsFor('sync_location').length, 0);
  assert.ok(settings.els['panel-current-label'].textContent
    .includes('Muscat'));
});

test('4) geolocation without a backup still syncs normally', async () => {
  const store = makeStore();
  const calls = [];
  let geoSuccess = null;
  const settings = createSettings(store, calls, {
    sync_location: (args) => ({
      location_label: 'موقعي الحالي', location_kind: 'coords',
      latitude: args.location.latitude,
      longitude: args.location.longitude,
      timezone: 'Africa/Cairo', method: 5, scale: 1,
      generation: ++store.gen, days: {}
    })
  }, { geolocation: {
    getCurrentPosition: (ok) => { geoSuccess = ok; }
  } });
  await tick();
  settings.els['btn-current-location'].click();
  geoSuccess({ coords: { latitude: 30.1, longitude: 31.2 } });
  await tick();
  assert.equal(settings.callsFor('sync_location').length, 1);
  assert.equal(settings.callsFor('sync_location')[0].args.location.kind,
    'coords');
});

// ---------- #5 adhan disabled during play() pending ----------
function adhanWidget(claimResults, playQueue) {
  const store = makeStore({ enabled: false });
  const calls = [];
  const audios = [];
  let adhanEnabled = true;
  let claimIdx = 0;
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
    claim_adhan: () => claimResults[claimIdx++],
    send_prayer_notification: () => true
  }, { Audio: FakeAudio, fixedNowMs: Date.UTC(2026, 11, 23, 12, 0, 10) });
  return { widget, audios,
    setAdhanEnabled: (v) => { adhanEnabled = v; } };
}

test('5) adhan disabled during play() pending returns on re-enable in its minute', async () => {
  const firstPlay = deferred();
  let plays = 0;
  const { widget, audios, setAdhanEnabled } = adhanWidget(
    [false, true],
    [() => { plays++; return firstPlay.promise; },
     () => { plays++; return Promise.resolve(); }]);
  await tick();
  widget.runInterval(1000); // Fajr due: play() pending
  await tick();
  assert.equal(plays, 1);
  // Disabled while play() is still pending, then it resolves:
  // claim_adhan refuses (false) and playback stops.
  setAdhanEnabled(false);
  widget.fireEvent('settings-changed', null);
  await tick();
  firstPlay.resolve();
  await tick();
  assert.equal(widget.callsFor('claim_adhan').length, 1);
  assert.ok(audios[0].paused >= 1);
  // Re-enabled inside the same prayer minute: it plays again.
  setAdhanEnabled(true);
  widget.fireEvent('settings-changed', null);
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(plays, 2);
  assert.equal(widget.callsFor('claim_adhan').length, 2);
});

test('5) already-claimed with adhan enabled keeps the claim (no per-second replay)', async () => {
  let plays = 0;
  const { widget } = adhanWidget([false],
    [() => { plays++; return Promise.resolve(); }]);
  await tick();
  widget.runInterval(1000);
  await tick();
  assert.equal(plays, 1);
  assert.equal(widget.callsFor('claim_adhan').length, 1);
  widget.runInterval(1000);
  widget.runInterval(1000);
  await tick();
  assert.equal(plays, 1);
});

// ---------- small 6: shortcut dictionaries ----------
test('6) constructor/__proto__ are not modifiers or keys', () => {
  const S = require('../src/settings.js');
  for (const bad of ['Ctrl+Constructor+M', 'Ctrl+__proto__+M',
    'Constructor+Alt+M', '__proto__+Alt+M',
    'Ctrl+Alt+Constructor', 'Ctrl+Alt+__proto__',
    'Ctrl+Alt+ToString', 'Ctrl+Alt+HasOwnProperty']) {
    assert.notEqual(S.validateShortcut(bad), null, bad);
    assert.equal(S.normalizeShortcutText(bad), null, bad);
  }
  // Real shortcuts still validate and normalize exactly.
  assert.equal(S.validateShortcut('Ctrl+Alt+M'), null);
  assert.equal(S.normalizeShortcutText('Ctrl+Alt+M'), 'Ctrl+Alt+M');
  assert.equal(S.normalizeShortcutText('Control+Option+Return'),
    'Ctrl+Alt+Enter');
});

// ---------- small 7: persistent banner is sticky ----------
test('7) persistent script-load banner survives later runtime errors', () => {
  const doc = makeDoc();
  const banner = new El('div', doc);
  banner.id = 'widget-error'; banner.hidden = true;
  doc.body.appendChild(banner);
  const listeners = {};
  const timers = [];
  const sandbox = {
    document: doc, console,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout() {},
    addEventListener: (t, f) => { (listeners[t] ||= []).push(f); }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src('settings-error.js'), sandbox);
  (listeners.error || []).forEach((f) => f({
    target: { tagName: 'SCRIPT', src: 'tauri://localhost/logic.js' }
  }));
  assert.equal(banner.hidden, false);
  assert.ok(banner.textContent.includes('logic.js'));
  // The ReferenceError the missing script causes, and a later
  // rejection, must not replace it or start the auto-hide.
  (listeners.error || []).forEach((f) => f({
    target: sandbox, message: 'PrayerLogic is not defined'
  }));
  (listeners.unhandledrejection || []).forEach((f) => f({
    reason: new Error('boom')
  }));
  assert.ok(banner.textContent.includes('logic.js'));
  assert.equal(timers.length, 0);
  // Click dismisses; after that, runtime errors show again.
  (doc.listeners.click || []).forEach((f) => f({ target: banner }));
  assert.equal(banner.hidden, true);
  (listeners.error || []).forEach((f) => f({
    target: sandbox, message: 'later failure'
  }));
  assert.equal(banner.hidden, false);
  assert.ok(banner.textContent.includes('later failure'));
  assert.equal(timers.length, 1); // non-persistent auto-hide armed
});

// ---------- small 8: double-click autostart/tray ----------
test('8) two fast autostart/tray clicks send opposite values', async () => {
  const store = makeStore();
  const calls = [];
  const pending = [];
  const widget = createWidget(store, calls, {
    set_autostart: (args) => {
      const d = deferred();
      pending.push({ args, d });
      return d.promise;
    },
    set_tray_visible: (args) => {
      const d = deferred();
      pending.push({ args, d });
      return d.promise;
    }
  });
  await tick();
  const autoBtn = widget.menuBtn('autostart');
  widget.els['context-menu'].fire('click', { target: autoBtn });
  widget.els['context-menu'].fire('click', { target: autoBtn });
  assert.deepEqual(pending.map((p) => p.args.enabled), [false, true]);
  pending[0].d.resolve(storeShell(store, { autostart: false }));
  pending[1].d.resolve(storeShell(store, { autostart: true }));
  await tick();
  assert.equal(autoBtn.querySelectorAll('[data-check]')[0].textContent, '✓');
  const trayBtn = widget.menuBtn('tray');
  widget.els['context-menu'].fire('click', { target: trayBtn });
  widget.els['context-menu'].fire('click', { target: trayBtn });
  assert.deepEqual(pending.slice(2).map((p) => p.args.visible),
    [false, true]);
  pending[2].d.resolve(storeShell(store, { tray_visible: false }));
  pending[3].d.resolve(storeShell(store, { tray_visible: true }));
  await tick();
  assert.equal(trayBtn.querySelectorAll('[data-check]')[0].textContent, '✓');
});

// ---------- small 9: suppression gate pruning ----------
test('9) suppression gate prunes old dedupe dates and expired cooldowns', () => {
  const gate = L.createSuppressionGate();
  gate.suppress('2026-12-20:fajr');
  gate.suppress('2026-12-22:fajr');
  gate.suppress('2026-12-23:fajr');
  gate.suppress('2026-12-23:dhuhr', 1000, 5000);
  assert.equal(gate.isSuppressed('2026-12-20:fajr', 2000), true);
  assert.equal(gate.prune('2026-12-22', 2000), 1);
  assert.equal(gate.isSuppressed('2026-12-20:fajr', 2000), false);
  assert.equal(gate.isSuppressed('2026-12-22:fajr', 2000), true);
  assert.equal(gate.prune('2026-12-22', 7000), 1); // cooldown expired
  assert.equal(gate.isSuppressed('2026-12-23:dhuhr', 7000), false);
  assert.equal(gate.isSuppressed('2026-12-23:fajr', 7000), true);
  const app = src('app.js');
  assert.ok(app.includes('reminderGate.prune(keepFrom);'));
  assert.ok(app.includes('prayerNotifyGate.prune(keepFrom);'));
});

// ---------- small 10: focus / access / font_scale ----------
test('10) importKeyRepeat clears on keyup: assistive click confirms', async () => {
  const store = makeStore();
  const calls = [];
  let nowMs = 3000000;
  const settings = createSettings(store, calls, {
    import_settings: () => storeShell(store)
  }, { fakeNow: () => nowMs });
  await tick();
  const btn = settings.els['btn-import-settings'];
  btn.fire('keydown', { key: 'Enter', repeat: false });
  btn.fire('click', { detail: 0 }); // arm
  await tick();
  nowMs += 5000;
  btn.fire('keydown', { key: 'Enter', repeat: true });
  btn.fire('click', { detail: 0 }); // held: blocked
  await tick();
  assert.equal(settings.callsFor('import_settings').length, 0);
  btn.fire('keyup', { key: 'Enter' });
  btn.fire('click', { detail: 0 }); // assistive tech, no keydown
  await tick();
  assert.equal(settings.callsFor('import_settings').length, 1);
});

test('10) disabling tracking hands focus to a neighbour in both windows', async () => {
  const store = makeStore();
  const calls = [];
  const widget = createWidget(store, calls);
  const settings = createSettings(store, calls);
  await tick();
  widget.trackingBtn('fajr').focus();
  settings.trackingBox('fajr').focus();
  store.enabled = false;
  widget.fireEvent('settings-changed', null);
  settings.fireEvent('settings-changed', null);
  await tick();
  assert.equal(widget.els['tracking-row'].hidden, true);
  assert.equal(widget.doc.activeElement, widget.els['btn-location']);
  assert.equal(settings.doc.activeElement, settings.els['chk-tracking']);
});

test('10) backup busy restores the focus it disabled', async () => {
  const store = makeStore();
  const calls = [];
  const settings = createSettings(store, calls);
  await tick();
  settings.els['chk-reminder'].focus();
  settings.els['btn-import-settings'].click(); // arm: busy -> enabled
  settings.doc.activeElement = null; // browser drops focus on disable
  await tick();
  assert.equal(settings.doc.activeElement, settings.els['chk-reminder']);
  assert.equal(settings.els['btn-import-settings'].textContent,
    I.t('ar', 'importConfirmBtn'));
});

test('10) tracking row follows font_scale and has focus-visible', () => {
  const css = src('styles.css');
  const row = css.slice(css.indexOf('.tracking-row{'),
    css.indexOf('.tracking-row button'));
  assert.ok(row.includes('font-size:calc(13*var(--uf))'), row);
  assert.ok(css.includes('.tracking-row button:focus-visible'));
  assert.ok(css.includes('.context-menu button:focus-visible'));
  assert.ok(css.includes('.affordances button:focus-visible'));
});

// ---------- small 11: dead i18n keys ----------
test('11) dead keys gone in all six languages, parity kept', () => {
  const langs = Object.keys(I.STRINGS);
  assert.equal(langs.length, 6);
  const arKeys = Object.keys(I.STRINGS.ar).sort();
  for (const lang of langs) {
    assert.deepEqual(Object.keys(I.STRINGS[lang]).sort(), arKeys, lang);
    for (const dead of ['close', 'location', 'tracking']) {
      assert.equal(I.STRINGS[lang][dead], undefined, lang + '.' + dead);
    }
    assert.ok(I.STRINGS[lang].importPartialRefreshFailed, lang);
  }
});

test('8) failed autostart toggle reverts its optimistic checkmark', async () => {
  const store = makeStore();
  const calls = [];
  let shellReads = 0;
  const widget = createWidget(store, calls, {
    set_autostart: () => { throw 'os_error'; },
    get_shell_state: () => {
      shellReads++;
      if (shellReads <= 2) return storeShell(store);
      throw 'boom'; // the failure re-read fails too
    }
  });
  await tick();
  const btn = widget.menuBtn('autostart');
  const check = btn.querySelectorAll('[data-check]')[0];
  assert.equal(check.textContent, '✓');
  widget.els['context-menu'].fire('click', { target: btn });
  await tick();
  assert.equal(check.textContent, '✓'); // reverted, not stuck off
});
