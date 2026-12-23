'use strict';
// Round 5 JS batch (audit 2026-12-23): settings-changed listener
// with dirty-group protection (#1), local scale guard (#2),
// payload generation consumption (#3), export/import busy guard
// (#5), auto-method timezone completion (#7), plus the small
// UI items. settings-app.js runs in a vm against a light fake
// DOM (same approach as round4-settings), so races are
// exercised, not grepped for; pure helpers are tested directly.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const L = require('../src/logic.js');
const I = require('../src/i18n.js');
const S = require('../src/settings.js');

const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
const APP_CODE = src('settings-app.js');
const SETTINGS_CODE = src('settings.js');

// ---------- light fake DOM (settings window) ----------
function matchesSimple(el, sel) {
  if (sel.startsWith('.')) {
    return (el.className || '').split(/\s+/).includes(sel.slice(1))
      || el.classList.contains(sel.slice(1));
  }
  if (sel.startsWith('#')) return el.id === sel.slice(1);
  if (sel.startsWith('[')) {
    const key = sel.slice(1, -1).replace(/^data-/, '')
      .replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    return el.dataset[key] !== undefined;
  }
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
    this._text = '';
    this.listeners = {};
    const set = new Set();
    this.classList = {
      add: (c) => set.add(c),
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
  }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  fire(t, ev = {}) { (this.listeners[t] || []).slice().forEach((f) => f(ev)); }
  click() { this.fire('click'); }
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
}

const IDS = ['panel-current-label', 'btn-current-location', 'input-city',
  'input-country', 'btn-search', 'panel-message', 'panel-shell-status',
  'chk-reminder', 'sel-asr-school', 'chk-adhan', 'rng-adhan-volume',
  'btn-stop-adhan', 'btn-preview-adhan', 'chk-prayer-notification', 'sel-dst-mode',
  'sel-language', 'sel-calc-method', 'sel-muezzin', 'sel-theme', 'sel-settings-theme',
  'rng-font-scale', 'sel-hijri-adjust', 'offset-rows', 'btn-reset-offsets',
  'sel-ramadan-mode', 'chk-ramadan-reminder', 'sel-high-lat',
  'input-shortcut-toggle', 'input-shortcut-stop', 'shortcut-error',
  'btn-export-settings', 'btn-import-settings', 'about-version',
  'chk-auto-update', 'btn-check-updates', 'btn-install-update',
  'update-status', 'btn-open-releases', 'btn-open-repo', 'btn-open-support',
  'chk-tracking', 'tracking-body', 'tracking-checks', 'tracking-stats',
  'btn-reset-tracking', 'sel-monitor', 'chk-autostart', 'chk-tray'];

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
function locationPayload(over = {}) {
  return Object.assign({
    location_label: 'بنها، مصر', location_kind: 'city',
    latitude: 30.4667, longitude: 31.1833, timezone: 'Africa/Cairo'
  }, over);
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const tick = async () => {
  for (let i = 0; i < 6; i++) await new Promise(setImmediate);
};

function createApp(over = {}) {
  const doc = {
    activeElement: null,
    createElement: (tag) => new El(tag, doc),
    createTextNode: (text) => {
      const n = new El('#text', doc); n._text = String(text); return n;
    },
    getElementById: (id) => els[id] || null,
    addEventListener() {},
    querySelectorAll: (sel) => doc.body.querySelectorAll(sel),
    querySelector: (sel) => doc.body.querySelector(sel)
  };
  doc.documentElement = new El('html', doc);
  doc.body = new El('body', doc);
  doc.documentElement.appendChild(doc.body);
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
  for (const id of IDS) {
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

  const calls = [];
  const handlers = Object.assign({
    get_shell_state: () => shellPayload(over.shell),
    load_state: () => locationPayload(over.location),
    list_monitors: () => [],
    notify_settings_changed: () => null,
    export_settings: () => true
  }, over.handlers || {});
  const invoke = (cmd, args) => {
    calls.push({ cmd, args });
    const h = handlers[cmd] || (() => shellPayload(over.shell));
    try { return Promise.resolve(h(args)); }
    catch (e) { return Promise.reject(e); }
  };
  const eventListeners = {};
  let timerId = 0;
  const timers = new Map();
  const intervals = [];
  const sandbox = {
    document: doc,
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', platform: 'Win32' },
    location: { search: '' },
    localStorage: { getItem: () => null, setItem() {} },
    PrayerLogic: L, MeeqatI18n: I,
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
    setTimeout: (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return ++timerId; },
    clearInterval() {},
    addEventListener() {}
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SETTINGS_CODE, sandbox);
  vm.runInContext(APP_CODE, sandbox);
  return {
    els, doc, calls, handlers, intervals,
    callsFor: (cmd) => calls.filter((c) => c.cmd === cmd),
    fireEvent(name, payload) {
      (eventListeners[name] || []).slice()
        .forEach((f) => f({ payload }));
    },
    advance(ms) {
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.ms <= ms)
          .sort((a, b) => a[1].ms - b[1].ms)[0];
        if (!due) return;
        timers.delete(due[0]);
        due[1].fn();
      }
    },
    change(id, value) {
      const el = els[id];
      if (value !== undefined) el.value = value;
      el.fire('change');
    }
  };
}
async function loadedApp(over) {
  const app = createApp(over);
  await tick();
  return app;
}

// ---------- #3 generation ----------
test('3) generation guard: older payload dropped, absent accepted', () => {
  const g = L.createGenerationGuard();
  assert.equal(g.accept(undefined), true); // older Rust, no field
  assert.equal(g.accept('7'), true); // non-numeric: local seq orders it
  assert.equal(g.last(), null);
  assert.equal(g.accept(5), true);
  assert.equal(g.accept(4), false); // created earlier, delivered later
  assert.equal(g.accepts(4), false);
  assert.equal(g.accept(5), true); // same creation, idempotent
  assert.equal(g.accept(6), true);
  assert.equal(g.accept(5), false);
  assert.equal(g.last(), 6);
  // Wiring: applyLoadResult consumes result.generation.
  const app = src('app.js');
  const apply = app.slice(app.indexOf('function applyLoadResult'),
    app.indexOf('function refreshState'));
  assert.ok(apply.includes('generationGuard.accept(result.generation)'));
  assert.ok(app.includes('var generationGuard = L.createGenerationGuard();'));
});

// ---------- #2 scale guard ----------
test('2) scale guard: unknown scale never persists, pending blocks external', () => {
  const g = L.createScaleChangeGuard({ known: false });
  assert.equal(g.canPersist(), false); // failed load_state default
  assert.equal(g.acceptExternal(), true);
  g.setLocalPending(true);
  assert.equal(g.acceptExternal(), false); // mid-drag/wheel/debounce
  g.setLocalPending(false);
  assert.equal(g.acceptExternal(), true);
  g.noteLocalChange(); // user chose a size: persistable
  assert.equal(g.canPersist(), true);
  const g2 = L.createScaleChangeGuard({ known: false });
  g2.markKnown(); // scale arrived from Rust
  assert.equal(g2.canPersist(), true);
  // Wiring in app.js.
  const app = src('app.js');
  const ext = app.slice(app.indexOf('function applyExternalScale'),
    app.indexOf('function persistSettings'));
  assert.ok(ext.includes('scaleGuard.acceptExternal()'));
  assert.ok(app.includes('!scaleGuard.canPersist()'));
  assert.ok(app.includes('gripActive = true;'));
  // Grip move + wheel are local changes.
  assert.ok(app.includes('ev.clientY, dir), true)'));
  assert.ok(app.includes('(e.deltaY < 0 ? 0.05 : -0.05), true)'));
});

// ---------- #1 settings-changed listener ----------
test('1) settings-changed refreshes tracking/autostart/tray, dirty group survives', async () => {
  let shell = shellPayload();
  const today = L.dateKey(L.zonedNow(new Date(), 'Africa/Cairo'));
  const app = await loadedApp({ handlers: {
    get_shell_state: () => shell
  } });
  assert.equal(app.els['chk-tracking'].checked, false);
  assert.equal(app.els['chk-autostart'].checked, true);
  // Widget marked Fajr + flipped autostart/tray meanwhile.
  shell = shellPayload({
    autostart: false, tray_visible: false, tracking_enabled: true,
    tracking: { [today]: { fajr: true, dhuhr: false, asr: false,
      maghrib: false, isha: false } }
  });
  app.fireEvent('settings-changed', null);
  await tick();
  assert.equal(app.els['chk-tracking'].checked, true);
  assert.equal(app.els['chk-autostart'].checked, false);
  assert.equal(app.els['chk-tray'].checked, false);
  const fajr = app.els['tracking-checks']
    .querySelectorAll('[data-tracking-prayer]')
    .find((b) => b.dataset.trackingPrayer === 'fajr');
  assert.equal(fajr.checked, true);
  // Dirty local edit (language, debounce not yet fired) is not
  // stomped by the next external refresh; other groups update.
  app.change('sel-language', 'en');
  shell = shellPayload({ language: 'ar', tray_visible: true,
    tracking_enabled: true, tracking: shell.tracking });
  app.fireEvent('settings-changed', null);
  await tick();
  assert.equal(app.els['sel-language'].value, 'en');
  assert.equal(app.els['chk-tray'].checked, true);
});

test('1) settings-changed coalesces, never notifies back, location only when needed', async () => {
  const app = await loadedApp();
  const shellCalls = () => app.callsFor('get_shell_state').length;
  const loadCalls = () => app.callsFor('load_state').length;
  const notifyCalls = () => app.callsFor('notify_settings_changed').length;
  const baseShell = shellCalls();
  const baseLoad = loadCalls();
  const baseNotify = notifyCalls();
  // Three events while the first refresh is in flight: one
  // refresh + one queued re-read, not three; no notify loop.
  app.fireEvent('settings-changed', null);
  app.fireEvent('settings-changed', null);
  app.fireEvent('settings-changed', null);
  await tick();
  assert.equal(shellCalls(), baseShell + 2);
  assert.equal(notifyCalls(), baseNotify);
  // Shell-only change: no load_state. Payload carrying a
  // location: location re-read.
  assert.equal(loadCalls(), baseLoad);
  app.fireEvent('settings-changed', { location_label: 'Muscat، Oman' });
  await tick();
  assert.equal(loadCalls(), baseLoad + 1);
});

// ---------- #5 backup busy guard ----------
test('5) export double-click opens one dialog, buttons re-enable after', async () => {
  const exp = deferred();
  const app = await loadedApp({ handlers: {
    export_settings: () => exp.promise
  } });
  app.els['btn-export-settings'].click();
  app.els['btn-export-settings'].click(); // double-click
  app.els['btn-import-settings'].click(); // import during export
  await tick();
  assert.equal(app.callsFor('export_settings').length, 1);
  assert.equal(app.els['btn-export-settings'].disabled, true);
  assert.equal(app.els['btn-import-settings'].disabled, true);
  exp.resolve(true);
  await tick();
  assert.equal(app.els['btn-export-settings'].disabled, false);
  assert.equal(app.els['btn-import-settings'].disabled, false);
});

test('5) import confirm double-click imports once, does not re-arm', async () => {
  const imp = deferred();
  const app = await loadedApp({ handlers: {
    import_settings: () => imp.promise
  } });
  app.els['btn-import-settings'].click(); // arm
  app.els['btn-import-settings'].click(); // ignored while arming
  await tick();
  assert.equal(app.callsFor('import_settings').length, 0);
  assert.equal(app.els['btn-import-settings'].disabled, false);
  app.els['btn-import-settings'].click(); // confirm
  app.els['btn-import-settings'].click(); // double-click confirm
  await tick();
  assert.equal(app.callsFor('import_settings').length, 1);
  assert.equal(app.els['btn-import-settings'].disabled, true);
  imp.resolve(shellPayload());
  await tick();
  assert.equal(app.els['btn-import-settings'].disabled, false);
  // Not re-armed by the double-click: next click arms again.
  app.els['btn-import-settings'].click();
  await tick();
  assert.equal(app.callsFor('import_settings').length, 1);
});

// ---------- #7 methodForTimezone ----------
test('7) auto method: Yellowknife/aliases ISNA, Madeira/Azores 22, Gaza/Egypt 5', () => {
  for (const tz of ['America/Yellowknife', 'America/Atka',
    'America/Ensenada', 'America/Fort_Wayne', 'America/Knox_IN',
    'America/Shiprock', 'America/Virgin', 'America/Santa_Isabel']) {
    assert.equal(I.methodForTimezone(tz), 2, tz);
  }
  assert.equal(I.methodForTimezone('Atlantic/Madeira'), 22);
  assert.equal(I.methodForTimezone('Atlantic/Azores'), 22);
  assert.equal(I.methodForTimezone('Asia/Gaza'), 5);
  assert.equal(I.methodForTimezone('Egypt'), 5);
  assert.equal(I.countryForTimezone('Atlantic/Madeira'), 'portugal');
  assert.equal(I.countryForTimezone('Asia/Gaza'), 'palestine');
  assert.equal(I.countryForTimezone('Egypt'), 'egypt');
  // Neighbours unchanged.
  assert.equal(I.methodForTimezone('America/Sao_Paulo'), 3);
  assert.equal(I.methodForTimezone('Europe/Lisbon'), 22);
  assert.equal(I.methodForTimezone('Africa/Cairo'), 5);
});

// ---------- small: range step + i18n keys ----------
test('small) range step=1, brand localized, new keys in all six languages', () => {
  const html = src('settings.html');
  assert.ok(html.includes('id="rng-adhan-volume" type="range" min="0" max="100" step="1"'));
  assert.ok(html.includes('id="rng-font-scale" type="range" min="85" max="130" step="1"'));
  assert.ok(html.includes('class="brand-name" data-i18n="brandName"'));
  for (const lang of I.LANGS.map((l) => l.id)) {
    for (const k of ['brandName', 'hijriDate', 'settingsError',
      'settingsErrorUnknown']) {
      assert.ok(I.STRINGS[lang][k], lang + ' ' + k);
      assert.notEqual(I.STRINGS[lang][k], k, lang + ' ' + k);
    }
  }
  assert.equal(I.STRINGS.ar.brandName, 'ميقات');
  assert.notEqual(I.STRINGS.en.settingsError, I.STRINGS.ar.settingsError);
  // Hijri date exposed to assistive tech in the UI language.
  const app = src('app.js');
  assert.ok(app.includes("el['hijri-date'].removeAttribute('aria-hidden')"));
  assert.ok(app.includes("t('hijriDate')"));
});

// ---------- small: settings error banner ----------
test('small) error banner speaks UI language, auto-hides, click dismisses', () => {
  const banner = { id: 'settings-error', textContent: '', hidden: true };
  const listeners = {};
  const docListeners = {};
  let timerFn = null;
  const sandbox = {
    document: {
      documentElement: { lang: 'en' },
      getElementById: (id) => (id === 'settings-error' ? banner : null),
      addEventListener: (t, f) => { docListeners[t] = f; }
    },
    MeeqatI18n: I,
    setTimeout: (fn) => { timerFn = fn; return 1; },
    clearTimeout: () => { timerFn = null; },
    console
  };
  sandbox.window = {
    addEventListener: (t, f) => { listeners[t] = f; },
    MeeqatI18n: I
  };
  vm.createContext(sandbox);
  vm.runInContext(src('settings-error.js'), sandbox);
  listeners.error({ message: 'boom' });
  assert.equal(banner.hidden, false);
  assert.ok(banner.textContent.startsWith(I.STRINGS.en.settingsError));
  assert.ok(banner.textContent.includes('boom'));
  // Language switch + refresh re-renders in Arabic.
  sandbox.document.documentElement.lang = 'ar';
  sandbox.window.MeeqatSettingsError.refresh();
  assert.ok(banner.textContent.startsWith(I.STRINGS.ar.settingsError));
  // Auto-hide timer dismisses it.
  assert.equal(typeof timerFn, 'function');
  timerFn();
  assert.equal(banner.hidden, true);
  // Unknown error + click dismiss.
  listeners.unhandledrejection({ reason: null });
  assert.ok(banner.textContent.includes(I.STRINGS.ar.settingsErrorUnknown));
  docListeners.click({ target: banner });
  assert.equal(banner.hidden, true);
  // Banner cannot clip the shell bottom: column layout.
  const css = src('settings.css');
  assert.ok(css.includes('flex-direction: column'));
  assert.ok(css.includes('.settings-shell { display: flex; flex: 1; min-height: 0; }'));
});

// ---------- small: dedupe Ok(false) + stop button ----------
test('small) suppressed Ok(false) does not stamp dedupe; stop visible in retry', () => {
  const app = src('app.js');
  // Reminder + prayer notification + update notification.
  assert.equal(app.split('sent !== false').length - 1, 3);
  const reminder = app.slice(app.indexOf('function checkReminder'),
    app.indexOf('// ---- Adhan playback'));
  assert.ok(reminder.includes('if (sent !== false) reminderSent[due.dedupeKey] = true;'));
  const due = app.slice(app.indexOf('function checkPrayerDue'),
    app.indexOf('// Settings live in a separate'));
  assert.ok(due.includes('if (sent !== false) adhanNotified[due.dedupeKey] = true;'));
  // Stop button: pending retry/queue keeps it visible.
  const retry = app.slice(app.indexOf('function scheduleAdhanRetry'),
    app.indexOf('function checkAdhanRetry'));
  assert.ok(retry.includes('refreshStopAdhanVisibility()'));
  assert.ok(app.includes('!(adhanPlaying || adhanPending'));
});

// ---------- small: location unknown retry ----------
test('small) unknown location retries on the interval, quietly', async () => {
  let loadOk = false;
  const app = await loadedApp({ handlers: {
    load_state: () => {
      if (!loadOk) throw 'io_error';
      return locationPayload();
    }
  } });
  assert.equal(app.els['panel-current-label'].textContent,
    I.t('ar', 'locationUnknown'));
  const interval = app.intervals.find((i) => i.ms === 30000);
  assert.ok(interval);
  // Quiet retry failure does not repaint the message line.
  app.els['panel-message'].textContent = 'user message';
  interval.fn();
  await tick();
  assert.equal(app.els['panel-message'].textContent, 'user message');
  assert.equal(app.els['panel-current-label'].textContent,
    I.t('ar', 'locationUnknown'));
  // Next retry succeeds: label becomes the real place.
  loadOk = true;
  interval.fn();
  await tick();
  assert.ok(app.els['panel-current-label'].textContent
    .includes(I.t('ar', 'benhaEgypt')));
});

// ---------- small: dangerous shortcuts ----------
test('small) remaining dangerous shortcuts refused, neighbours allowed', () => {
  for (const raw of ['Ctrl+Tab', 'Ctrl+Shift+Tab', 'Ctrl+Escape',
    'Ctrl+Esc', 'Alt+Escape', 'Alt+Shift+Escape', 'Ctrl+Equal',
    'Ctrl+=', 'Ctrl+Minus', 'Ctrl+-', 'Ctrl+0', 'Ctrl+Digit0',
    'Ctrl+Shift+Equal', 'Ctrl+Alt+L', 'Ctrl+Alt+T',
    'Ctrl+Alt+F1', 'Ctrl+Alt+F12', 'Ctrl+Alt+KeyL',
    // Round 6: Ctrl+Alt+Tab is the OS window switcher.
    'Ctrl+Alt+Tab']) {
    assert.equal(S.validateShortcut(raw), 'dangerous', raw);
  }
  for (const raw of ['Ctrl+Alt+M', 'Ctrl+Alt+S', 'Ctrl+Alt+Escape',
    'Ctrl+Alt+F13', 'Ctrl+Alt+F24', 'Alt+M', 'Ctrl+Alt+Equal',
    'Super+Alt+M']) {
    assert.equal(S.validateShortcut(raw), null, raw);
  }
});

// ---------- small: disconnected monitor ----------
test('small) saved disconnected monitor shows Automatic, known shows itself', async () => {
  const app = await loadedApp({
    shell: { monitor_name: 'DP-9' },
    handlers: {
      list_monitors: () => [{ name: 'HDMI-1', width: 1920, height: 1080,
        primary: true }]
    }
  });
  assert.equal(app.els['sel-monitor'].value, '');
  const app2 = await loadedApp({
    shell: { monitor_name: 'HDMI-1' },
    handlers: {
      list_monitors: () => [{ name: 'HDMI-1', width: 1920, height: 1080,
        primary: true }]
    }
  });
  assert.equal(app2.els['sel-monitor'].value, 'HDMI-1');
});

// ---------- small: tracking snapshot ----------
test('small) tracking save carries click-day snapshot, later toggles do not mutate it', async () => {
  const stored = { fajr: false, dhuhr: false, asr: false,
    maghrib: false, isha: false };
  const app = await loadedApp({
    shell: { tracking_enabled: true },
    handlers: {
      // Rust merges one prayer into the stored day, like the
      // real per-prayer command (round 7).
      set_tracking_prayer: (args) => {
        stored[args.prayer] = args.value;
        return shellPayload({ tracking_enabled: true,
          tracking: { [args.dateKey]: Object.assign({}, stored) } });
      }
    }
  });
  const boxes = () => app.els['tracking-checks']
    .querySelectorAll('[data-tracking-prayer]');
  const fajr = boxes().find((b) => b.dataset.trackingPrayer === 'fajr');
  fajr.checked = true;
  fajr.fire('change');
  await tick();
  const first = app.callsFor('set_tracking_prayer')[0].args;
  assert.equal(first.dateKey,
    L.dateKey(L.zonedNow(new Date(), 'Africa/Cairo')));
  assert.equal(first.prayer, 'fajr');
  assert.equal(first.value, true);
  assert.equal(first.expectedImportCount, 0);
  assert.deepEqual(Object.keys(first).sort(),
    ['dateKey', 'expectedImportCount', 'prayer', 'value']);
  const dhuhr = boxes().find((b) => b.dataset.trackingPrayer === 'dhuhr');
  dhuhr.checked = true;
  dhuhr.fire('change');
  await tick();
  // First payload is a snapshot of one prayer: the second
  // toggle did not mutate what was already sent, and the
  // stored day (merged in Rust) now carries both marks.
  assert.equal(first.prayer, 'fajr');
  const second = app.callsFor('set_tracking_prayer')[1].args;
  assert.equal(second.prayer, 'dhuhr');
  assert.equal(second.value, true);
  assert.equal(stored.fajr, true);
  assert.equal(stored.dhuhr, true);
  // Widget side sends one prayer the same way.
  const widget = src('app.js');
  assert.ok(widget.includes("invokeWithImportRetry('set_tracking_prayer'"));
  assert.ok(!widget.includes("invoke('set_tracking'"));
});

// ---------- small: manual update check ----------
test('small) manual check waits out widget check, no false failure, install kept', async () => {
  let attempts = 0;
  const app = await loadedApp({ handlers: {
    check_update: () => {
      attempts++;
      if (attempts <= 6) throw 'update_checking';
      return { version: '9.9.9' };
    }
  } });
  app.els['btn-install-update'].hidden = false;
  app.els['btn-check-updates'].click();
  await tick();
  for (let i = 0; i < 8 && attempts <= 6; i++) {
    // Install button never hidden while waiting, status is
    // «checking», never the misleading failure.
    assert.equal(app.els['btn-install-update'].hidden, false);
    assert.equal(app.els['update-status'].textContent,
      I.t('ar', 'updateChecking'));
    app.advance(2500);
    await tick();
  }
  assert.equal(attempts, 7);
  assert.equal(app.els['btn-install-update'].hidden, false);
  assert.ok(app.els['update-status'].textContent
    .includes(I.t('ar', 'updateAvailable')));
  assert.ok(app.els['update-status'].textContent.includes('9.9.9'));
});

// ---------- coordinator contract gaps ----------
test('coordinator) Libya/POSIX zones mirror Rust; prayer error normalizes', () => {
  assert.equal(I.methodForTimezone('Libya'), 5);
  assert.equal(I.countryForTimezone('Libya'), 'libya');
  for (const tz of ['Navajo', 'EST', 'EST5EDT', 'CST6CDT', 'MST',
    'MST7MDT', 'PST8PDT', 'HST']) {
    assert.equal(I.methodForTimezone(tz), 2, tz);
  }
  const S = require('../src/settings.js');
  assert.equal(S.normalizeSettings({
    prayer_notification_error: 'permission_denied'
  }).prayer_notification_error, 'permission_denied');
  assert.equal(S.normalizeSettings({}).prayer_notification_error, null);
});
