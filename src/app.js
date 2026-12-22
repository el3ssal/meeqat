'use strict';
/* Frontend: rendering + interaction only.
   - Countdown/next-prayer algorithm: logic.js (single place, node-tested).
   - Network + cache + settings files: Rust commands (Tauri). The frontend
     never fetches prayer times itself and never invents times.
   - Plain-browser dev path (no Tauri): embedded fallback data + localStorage,
     same rendering code. Used for screenshot verification; clearly dev-only.
   - No innerHTML with API/user strings: textContent everywhere. */
(function () {
  var L = window.PrayerLogic;
  var S = window.MeeqatSettings;
  var I = window.MeeqatI18n;
  var C = window.PrayerCalc || null;
  var tauri = window.__TAURI__ || null;
  var invoke = tauri && tauri.core ? tauri.core.invoke : null;
  var params = invoke ? new URLSearchParams() : new URLSearchParams(location.search); // dev params, browser only

  var state = {
    days: null,            // { 'YYYY-MM-DD': {fajr,...} }
    locationLabel: 'بنها، مصر',
    timezone: 'Africa/Cairo',
    latitude: 30.4668, longitude: 31.1848, method: 5,
    scale: 1,
    // Real autostart/tray state from Rust (dev path: local defaults).
    shell: { autostart: true, tray_visible: true, autostart_error: null, tray_error: null,
      reminder_enabled: false, asr_school: 0,
      adhan_enabled: true,
      adhan_prayers: { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true },
      adhan_volume: 0.8, prayer_notification_enabled: true, dst_mode: 'auto',
      calc_method: null, language: 'ar',
      offsets: { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 },
      hijri_adjust: 0, muezzin: 'default', theme: 'dark', font_scale: 1,
      ramadan_mode: 'auto', ramadan_reminder: false, high_lat_rule: 'angle',
      shortcut_toggle: 'Ctrl+Alt+M', shortcut_stop: 'Ctrl+Alt+S',
      shortcut_error: null, update_auto_check: true, version: '0.1.0', tracking_enabled: false,
      tracking: {}, monitor_name: null }
  };

  var el = {};
  ['widget', 'wide', 'wide-next-name', 'wide-countdown',
   'col-right', 'col-left', 'count-main', 'count-sec', 'btn-location',
   'grip', 'context-menu', 'menu-stop-adhan', 'hijri-date', 'pill-label',
   'tracking-row', 'menu-error'].forEach(function (id) { el[id] = document.getElementById(id); });


  function now() {
    var devNow = params.get('now'); // dev-only deterministic screenshots
    if (devNow && /^\d{2}:\d{2}:\d{2}$/.test(devNow)) {
      var p = devNow.split(':').map(Number);
      var d = new Date();
      d.setHours(p[0], p[1], p[2], 0);
      return d;
    }
    return L.zonedNow(new Date(), state.timezone);
  }

  // Cached days with the DST override applied. Display, countdown,
  // reminder and adhan ALL read through here, so manual DST on/off
  // moves everything together, immediately, with no refetch.
  // Local astronomical engine is PRIMARY: with coordinates known it
  // computes today/tomorrow offline for any date; internet cache is
  // verification/refresh + fallback when coords are unknown.
  var localCache = { key: null, days: null };
  function localDays() {
    if (!C || state.latitude === null || state.latitude === undefined) return null;
    var n = now();
    var method = state.shell.calc_method === null ? state.method : state.shell.calc_method;
    var key = [L.dateKey(n), state.latitude, state.longitude, method,
      state.shell.asr_school, state.shell.high_lat_rule, state.timezone].join('|');
    if (localCache.key === key) return localCache.days;
    var days = {};
    [-1, 0, 1, 2].forEach(function (off) {
      var d = L.addDays(n, off);
      var tzMin = L.tzOffsetMinutes(
        new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 12)),
        state.timezone);
      var day = C.calcDay({ lat: state.latitude, lng: state.longitude,
        date: d, tzOffsetMinutes: tzMin === null ? 120 : tzMin,
        methodId: method, asrSchool: state.shell.asr_school,
        highLatRule: state.shell.high_lat_rule });
      if (day && L.dayIsValid(day)) days[L.dateKey(d)] = day;
    });
    localCache = { key: key, days: Object.keys(days).length ? days : null };
    return localCache.days;
  }
  function effectiveDays() {
    var base = localDays() || state.days;
    var shift = L.dstShiftMinutes(now(), state.timezone, state.shell.dst_mode);
    var days = shift ? L.shiftDays(base, shift) : base;
    return L.applyOffsets(days, state.shell.offsets);
  }
  function lang() { return I.NAMES[state.shell.language] ? state.shell.language : 'ar'; }
  function t(key) { return I.t(lang(), key); }
  function prayerName(key) { return I.NAMES[lang()][key]; }

  function buildRows() {
    [['col-right', ['fajr', 'sunrise', 'dhuhr']],
     ['col-left', ['asr', 'maghrib', 'isha']]].forEach(function (pair) {
      var col = el[pair[0]];
      col.textContent = '';
      pair[1].forEach(function (key) {
        var row = document.createElement('div');
        row.className = 'row' + (key === 'sunrise' ? ' sunrise' : '');
        row.dataset.key = key;
        var name = document.createElement('span');
        name.className = 'name';
        name.textContent = prayerName(key);
        var time = document.createElement('span');
        time.className = 'time';
        time.dir = 'ltr';
        time.textContent = '--:--';
        row.appendChild(name);
        row.appendChild(time);
        col.appendChild(row);
      });
    });
  }

  var hijriCache = { key: null, text: '' };
  function render() {
    var hk = L.dateKey(now()) + '|' + lang() + '|' + state.shell.hijri_adjust;
    if (hijriCache.key !== hk) {
      hijriCache = { key: hk, text: I.hijriDate(now(), lang(), state.shell.hijri_adjust) };
    }
    el['hijri-date'].textContent = hijriCache.text;
    var st = L.computeState(effectiveDays(), now());
    if (!st) {
      // No usable data (e.g. cache expired while offline): dash
      // EVERYTHING - stale rows/name/coral must never look current
      // (audit M12), and never invent times.
      el['count-main'].textContent = '--:--';
      el['count-sec'].textContent = ':--';
      el['wide-next-name'].textContent = '—';
      document.querySelectorAll('.row').forEach(function (row) {
        row.querySelector('.time').textContent = '--:--';
        row.classList.remove('next');
      });
      return;
    }
    var name = prayerName(st.nextKey);
    var secondsLeft = st.secondsLeft;
    el['pill-label'].textContent = t('untilAdhan');
    if (L.isRamadan(now(), state.shell.ramadan_mode, state.shell.hijri_adjust)) {
      var rs = L.ramadanState(effectiveDays(), now());
      if (rs) {
        name = prayerName(rs.kind === 'iftar' ? 'maghrib' : 'fajr');
        el['pill-label'].textContent = t(rs.kind);
        secondsLeft = rs.secondsLeft;
      }
    }
    el['wide-next-name'].textContent = name;
    var parts = L.splitCountdown(secondsLeft);
    el['count-main'].textContent = parts.main;
    el['count-sec'].textContent = ':' + parts.seconds;
    document.querySelectorAll('.row').forEach(function (row) {
      var key = row.dataset.key;
      row.querySelector('.time').textContent = L.format12h(st.today[key]);
      row.classList.toggle('next', key === st.nextKey && !st.isTomorrow);
    });
  }

  // Single wide geometry: 880x494 base, window size = base x scale.
  // Startup reconcile also fixes a saved compact-era window size.
  function resizeWindow() {
    // Rust-side resize: JS setSize on the non-resizable frameless
    // window was silently ignored on Windows (text grew, frame
    // stayed — Ahmed's PC test). Frame + content move together now.
    if (invoke) invoke('resize_widget', { scale: state.scale }).catch(function () {});
    else if (tauri && tauri.window) {
      tauri.window.getCurrentWindow().setSize(new tauri.window.LogicalSize(
        Math.round(880 * state.scale),
        Math.round(494 * state.scale))).catch(function () {});
    }
    // No persist here: grip/wheel call this per tick. applyScale
    // debounces the save; grip mouseup saves immediately (audit M9).
  }

  var persistTimer = null;
  function applyScale(scale) {
    state.scale = Math.min(2.5, Math.max(0.35, scale));
    document.documentElement.style.setProperty('--scale', String(state.scale));
    clearTimeout(persistTimer);
    persistTimer = setTimeout(persistSettings, 400);
  }
  // Grip and Ctrl+wheel change scale; window size follows base x scale.
  function resizeToScale() { resizeWindow(); }

  function persistSettings() {
    if (invoke) {
      // Rust preserves autostart/tray fields on this save (cache.rs).
      invoke('save_settings', { scale: state.scale })
        .catch(function () {});
    } else {
      try {
        localStorage.setItem('meeqat-settings', JSON.stringify({
          scale: state.scale,
          autostart: state.shell.autostart, tray_visible: state.shell.tray_visible,
          reminder_enabled: state.shell.reminder_enabled,
          asr_school: state.shell.asr_school,
          adhan_enabled: state.shell.adhan_enabled,
          adhan_prayers: state.shell.adhan_prayers,
          adhan_volume: state.shell.adhan_volume,
          prayer_notification_enabled: state.shell.prayer_notification_enabled,
          dst_mode: state.shell.dst_mode,
          calc_method: state.shell.calc_method, language: state.shell.language,
          offsets: state.shell.offsets, hijri_adjust: state.shell.hijri_adjust,
          muezzin: state.shell.muezzin, theme: state.shell.theme,
          font_scale: state.shell.font_scale,
          ramadan_mode: state.shell.ramadan_mode,
          ramadan_reminder: state.shell.ramadan_reminder,
          high_lat_rule: state.shell.high_lat_rule,
          shortcut_toggle: state.shell.shortcut_toggle,
          shortcut_stop: state.shell.shortcut_stop,
          update_auto_check: state.shell.update_auto_check,
          tracking_enabled: state.shell.tracking_enabled,
          tracking: state.shell.tracking,
          monitor_name: state.shell.monitor_name
        }));
      } catch (e) { /* dev path only */ }
    }
  }

  // ---- Shell state: autostart + tray (context menu checkmarks) ----
  function renderShell() {
    document.querySelectorAll('[data-check]').forEach(function (span) {
      span.textContent = state.shell[span.dataset.check] ? '✓' : '';
    });
    var err = state.shell.autostart_error || state.shell.tray_error;
    el['menu-error'].textContent = err ? t('problem') + err : '';
  }
  function applyShell(payload) {
    var n = S.normalizeSettings(payload || {});
    state.shell = {
      autostart: n.autostart, tray_visible: n.tray_visible,
      autostart_error: n.autostart_error, tray_error: n.tray_error,
      reminder_enabled: n.reminder_enabled, asr_school: n.asr_school,
      adhan_enabled: n.adhan_enabled, adhan_prayers: n.adhan_prayers,
      adhan_volume: n.adhan_volume,
      prayer_notification_enabled: n.prayer_notification_enabled,
      dst_mode: n.dst_mode, calc_method: n.calc_method,
      language: n.language, offsets: n.offsets,
      hijri_adjust: n.hijri_adjust, muezzin: n.muezzin,
      theme: n.theme, font_scale: n.font_scale,
      ramadan_mode: n.ramadan_mode, ramadan_reminder: n.ramadan_reminder,
      high_lat_rule: n.high_lat_rule, shortcut_toggle: n.shortcut_toggle,
      shortcut_stop: n.shortcut_stop, shortcut_error: n.shortcut_error,
      update_auto_check: n.update_auto_check,
      version: n.version || state.shell.version,
      tracking_enabled: n.tracking_enabled, tracking: n.tracking,
      monitor_name: n.monitor_name
    };
    renderTracking();
    applyLanguage();
    if (adhanAudio) adhanAudio.volume = n.adhan_volume;
    render(); // DST mode may have changed the displayed times
    renderShell();
  }

  function todayTracking() {
    return state.shell.tracking[L.dateKey(now())]
      || { fajr: false, dhuhr: false, asr: false, maghrib: false, isha: false };
  }
  function renderTracking() {
    var on = state.shell.tracking_enabled;
    el['tracking-row'].hidden = !on;
    if (!on) return;
    var today = todayTracking();
    var row = el['tracking-row'];
    row.textContent = '';
    L.PRAYERS.forEach(function (key) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = today[key] ? 'done' : '';
      b.textContent = (today[key] ? '✓ ' : '○ ') + prayerName(key);
      b.addEventListener('click', function () { toggleTracking(key, !today[key]); });
      row.appendChild(b);
    });
  }
  function saveTracking(reset) {
    if (!invoke) { persistSettings(); renderTracking(); return; }
    invoke('set_tracking', {
      enabled: state.shell.tracking_enabled,
      dateKey: reset ? null : L.dateKey(now()),
      day: reset ? null : todayTracking(),
      reset: !!reset
    }).then(applyShell).catch(function () { refreshShell(); });
  }
  function toggleTracking(key, value) {
    var dk = L.dateKey(now());
    if (!state.shell.tracking[dk]) state.shell.tracking[dk] = todayTracking();
    state.shell.tracking[dk][key] = value;
    renderTracking();
    saveTracking(false);
  }
  function applyLanguage() {
    var l = lang();
    document.documentElement.lang = l;
    var meta = I.LANGS.filter(function (x) { return x.id === l; })[0];
    document.documentElement.dir = meta ? meta.dir : 'rtl';
    document.body.dataset.theme = state.shell.theme;
    document.documentElement.style.setProperty(
      '--font-scale', String(state.shell.font_scale));
    document.querySelectorAll('[data-i18n]').forEach(function (node) {
      node.textContent = t(node.dataset.i18n);
    });
    el.widget.setAttribute('aria-label', t('prayerTimes'));
    el['context-menu'].setAttribute('aria-label', t('menuLabel'));
    el['btn-location'].title = t('settings');
    el['btn-location'].setAttribute('aria-label', t('settings'));
    el.grip.title = t('resize');
    renderTracking();
    buildRows(); render(); renderShell();
  }

  // Re-query real state from Rust every time the menu opens, so
  // checkmarks never drift from the OS registration / tray visibility.
  function refreshShell() {
    if (!invoke) { renderShell(); return Promise.resolve(); }
    return invoke('get_shell_state').then(applyShell).catch(function () {});
  }
  function toggleShell(kind) {
    var command = kind === 'autostart' ? 'set_autostart' : 'set_tray_visible';
    var arg = kind === 'autostart'
      ? { enabled: !state.shell.autostart }
      : { visible: !state.shell.tray_visible };
    if (!invoke) { // dev path: flip local state only
      state.shell[kind === 'autostart' ? 'autostart' : 'tray_visible'] =
        !state.shell[kind === 'autostart' ? 'autostart' : 'tray_visible'];
      renderShell();
      persistSettings();
      return;
    }
    invoke(command, arg).then(applyShell).catch(function () { refreshShell(); });
  }

  function closeContextMenu() { el['context-menu'].hidden = true; }
  function openContextMenu(clientX, clientY) {
    refreshShell();
    var menu = el['context-menu'];
    menu.hidden = false;
    var rect = el.widget.getBoundingClientRect();
    var x = Math.min(clientX - rect.left, rect.width - menu.offsetWidth - 8);
    var y = Math.min(clientY - rect.top, rect.height - menu.offsetHeight - 8);
    menu.style.left = Math.max(8, x) + 'px';
    menu.style.top = Math.max(8, y) + 'px';
  }



  // Ask Rust to sync a new location. On failure (offline / not found) the
  // previous location's times stay on screen — never replaced with guesses.

  // 15-minute reminder: timing from cached times + location tz
  // (now() is zoned); Rust enforces opt-in + persisted dedupe.
  var reminderSent = {};
  function checkReminder() {
    if (!invoke) return;
    var ramadan = L.isRamadan(now(), state.shell.ramadan_mode, state.shell.hijri_adjust);
    if (!state.shell.reminder_enabled
        && !(ramadan && state.shell.ramadan_reminder)) return;
    var due = L.reminderDue(effectiveDays(), now());
    if (!due || reminderSent[due.dedupeKey]) return;
    if (!state.shell.reminder_enabled && due.prayer !== 'maghrib') return;
    reminderSent[due.dedupeKey] = true;
    invoke('send_reminder', { prayer: due.prayer, dateKey: due.dateKey })
      .catch(function () {});
  }

  // ---- Adhan playback + at-prayer notification ----
  // Bundled MP3s only (src/audio/), no network. Fajr plays its own
  // recording («الصلاة خير من النوم»); the other four share the
  // regular one. HTMLAudioElement: WebView2/WKWebView both play
  // MP3 natively, CSP media-src 'self' — far lighter than a Rust
  // audio stack, and stop/volume are trivial. One element, so
  // overlap is impossible; Rust claim_adhan dedupes per prayer/day
  // persisted, so restarts never replay.
  var adhanAudio = null;
  var adhanPlaying = false;
  var adhanClaimed = {};
  function setAdhanUi(playing) {
    adhanPlaying = playing;
    el['menu-stop-adhan'].hidden = !playing;
  }
  function stopAdhan() {
    if (adhanAudio) { adhanAudio.pause(); adhanAudio.currentTime = 0; }
    setAdhanUi(false);
  }
  function playAdhan(prayer) {
    if (adhanPlaying) return; // never overlap
    if (!adhanAudio) {
      adhanAudio = new Audio();
      adhanAudio.preload = 'auto';
      adhanAudio.addEventListener('ended', function () { setAdhanUi(false); });
      adhanAudio.addEventListener('error', function () { setAdhanUi(false); });
    }
    var muezzin = I.MUEZZINS.filter(function (m) {
      return m.id === state.shell.muezzin;
    })[0] || I.MUEZZINS[0];
    adhanAudio.src = L.adhanKind(prayer) === 'fajr'
      ? (muezzin.fajr || I.MUEZZINS[0].fajr) : muezzin.regular;
    adhanAudio.volume = state.shell.adhan_volume;
    setAdhanUi(true);
    var p = adhanAudio.play();
    if (p && p.catch) p.catch(function () { setAdhanUi(false); });
  }
  function checkPrayerDue() {
    if (!invoke) return;
    var due = L.prayerDue(effectiveDays(), now());
    if (!due || adhanClaimed[due.dedupeKey]) return;
    adhanClaimed[due.dedupeKey] = true;
    var willPlay = state.shell.adhan_enabled
      && state.shell.adhan_prayers[due.prayer] !== false;
    // Notification first (it carries the stop action), then claim
    // + play. Both dedupe in Rust; a disabled feature is a no-op.
    invoke('send_prayer_notification', {
      prayer: due.prayer, dateKey: due.dateKey, adhanPlaying: willPlay
    }).catch(function () {});
    if (!willPlay) return;
    invoke('claim_adhan', { prayer: due.prayer, dateKey: due.dateKey })
      .then(function (claimed) { if (claimed) playAdhan(due.prayer); })
      .catch(function () {});
  }

  // Settings live in a separate large non-modal window (Rust
  // open_settings: centered, ~70% of the monitor, native
  // min/max/close, single instance — re-click focuses it).
  function openSettings() {
    if (invoke) invoke('open_settings').catch(function () {});
  }

  function wireEvents() {
    // Pin opens the separate settings window (location search lives
    // in its Location section).
    el['btn-location'].addEventListener('click', openSettings);

    // Right-click menu on the widget itself — the control path when
    // the tray icon is hidden. Native menu stays available inside the
    // (settings live in their own window now).
    el.widget.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      openContextMenu(e.clientX, e.clientY);
    });
    el['context-menu'].addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-action]');
      if (!btn) return;
      var action = btn.dataset.action;
      if (action === 'autostart' || action === 'tray') {
        toggleShell(action); // menu stays open so the checkmark flip is visible
        return;
      }
      closeContextMenu();
      if (action === 'toggle-widget') {
        if (invoke) invoke('hide_widget').catch(function () {});
      } else if (action === 'location') {
        openSettings();
      } else if (action === 'stop-adhan') {
        stopAdhan();
      } else if (action === 'quit') {
        if (invoke) invoke('quit_widget').catch(function () {});
      }
    });
    document.addEventListener('mousedown', function (e) {
      if (!el['context-menu'].hidden && !e.target.closest('.context-menu')) {
        closeContextMenu();
      }
    });
    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { closeContextMenu(); stopAdhan(); }
    });
    window.addEventListener('blur', closeContextMenu);

    // Drag anywhere on the widget face (not on controls).
    el.widget.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      if (e.target.closest('button, input, .grip, .context-menu')) return;
      if (adhanPlaying) { stopAdhan(); return; } // click stops the adhan
      if (tauri && tauri.window) {
        tauri.window.getCurrentWindow().startDragging().catch(function () {});
      }
    });
    // Corner grip: drag adjusts scale (RTL: grip at bottom-left, dragging
    // left/down grows). Window size follows via resizeToScale.
    el.grip.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      var startX = e.clientX, startY = e.clientY, startScale = state.scale;
      var move = function (ev) {
        applyScale(startScale + ((startX - ev.clientX) + (ev.clientY - startY)) / 400);
        resizeToScale();
      };
      var up = function () {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        clearTimeout(persistTimer);
        persistSettings(); // final scale, saved once
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
    // Ctrl+wheel resizes (scale), persisted.
    window.addEventListener('wheel', function (e) {
      if (!e.ctrlKey) return;
      e.preventDefault();
      applyScale(state.scale + (e.deltaY < 0 ? 0.05 : -0.05));
      resizeToScale();
    }, { passive: false });
  }

  function refreshState() {
    if (!invoke) return;
    var n = now();
    invoke('load_state', {
      year: n.getFullYear(), month: n.getMonth() + 1, today: L.dateKey(n)
    }).then(function (result) {
      if (result.days && Object.keys(result.days).length) {
        state.days = result.days;
        state.locationLabel = result.location_label;
        if (result.timezone) state.timezone = result.timezone;
        if (result.latitude !== undefined) state.latitude = result.latitude;
        if (result.longitude !== undefined) state.longitude = result.longitude;
        if (result.method !== undefined) state.method = result.method;
        localCache.key = null;
        render();
      }
    }).catch(function () {});
  }

  function init() {
    buildRows();
    wireEvents();
    // Dev/screenshot overrides (plain browser only in practice).
    if (params.get('scale')) state.scale = Number(params.get('scale')) || 1;

    var ready;
    if (invoke) {
      var n = now();
      ready = invoke('load_state', {
        year: n.getFullYear(), month: n.getMonth() + 1, today: L.dateKey(n)
      })
        .then(function (result) {
          // Empty days = no cache + offline on first run: embedded fallback.
          state.days = result.days && Object.keys(result.days).length
            ? result.days : L.fallbackDays(now());
          state.locationLabel = result.location_label;
          if (result.timezone) state.timezone = result.timezone;
          if (result.latitude !== undefined) state.latitude = result.latitude;
          if (result.longitude !== undefined) state.longitude = result.longitude;
          if (result.method !== undefined) state.method = result.method;
          if (!params.get('scale')) state.scale = result.scale || 1;
        })
        .catch(function () { state.days = L.fallbackDays(now()); });
    } else {
      // DEV-ONLY plain-browser path: embedded fallback + localStorage.
      try {
        var saved = S.normalizeSettings(
          JSON.parse(localStorage.getItem('meeqat-settings') || '{}'));
        if (!params.get('scale')) state.scale = saved.scale;
        state.shell.autostart = saved.autostart;
        state.shell.tray_visible = saved.tray_visible;
        state.shell.reminder_enabled = saved.reminder_enabled;
        state.shell.asr_school = saved.asr_school;
        state.shell.adhan_enabled = saved.adhan_enabled;
        state.shell.adhan_prayers = saved.adhan_prayers;
        state.shell.adhan_volume = saved.adhan_volume;
        state.shell.prayer_notification_enabled = saved.prayer_notification_enabled;
        state.shell.dst_mode = saved.dst_mode;
        state.shell.calc_method = saved.calc_method;
        state.shell.language = params.get('lang') || saved.language;
        state.shell.offsets = saved.offsets;
        state.shell.hijri_adjust = saved.hijri_adjust;
        state.shell.muezzin = saved.muezzin;
        state.shell.theme = params.get('theme') === 'light' ? 'light' : saved.theme;
        state.shell.ramadan_mode = params.get('ramadan') === '1' ? 'on' : saved.ramadan_mode;
        state.shell.ramadan_reminder = saved.ramadan_reminder;
        state.shell.high_lat_rule = saved.high_lat_rule;
        state.shell.shortcut_toggle = saved.shortcut_toggle;
        state.shell.shortcut_stop = saved.shortcut_stop;
        state.shell.update_auto_check = saved.update_auto_check;
        state.shell.tracking_enabled = params.get('tracking') === '1'
          ? true : saved.tracking_enabled;
        state.shell.tracking = saved.tracking;
        state.shell.monitor_name = saved.monitor_name;
        state.shell.font_scale = saved.font_scale;
      } catch (e) { /* ignore */ }
      state.days = L.fallbackDays(now());
      ready = Promise.resolve();
    }
    if (tauri && tauri.event) {
      // Notification action/button, tray menu: stop playback.
      tauri.event.listen('stop-adhan', function () { stopAdhan(); })
        .catch(function () {});
      // Settings window saved something: re-read shell + times so
      // changes apply live while it stays open (non-modal).
      tauri.event.listen('settings-changed', function () {
        refreshShell();
        refreshState();
      }).catch(function () {});
      tauri.event.listen('times-updated', function (e) {
        if (e.payload && e.payload.days) {
          state.days = e.payload.days;
          state.locationLabel = e.payload.location_label || state.locationLabel;
          if (e.payload.timezone) state.timezone = e.payload.timezone;
          render();
        }
      }).catch(function () {});
    }
    // First paint IMMEDIATELY with local calc/fallback — never wait
    // for load_state/network (first-open slowness, Ahmed's PC test).
    state.days = state.days || L.fallbackDays(now());
    applyLanguage();
    applyScale(state.scale);
    resizeWindow();
    render();
    ready.then(function () {
      applyLanguage();
      applyScale(state.scale);
      resizeWindow(); // reconcile window size with base x scale
      render();
      refreshShell();
      if (params.get('menu') === '1') { // dev screenshot state
        var r = el.widget.getBoundingClientRect();
        openContextMenu(r.left + r.width / 2, r.top + 24);
      }
      if (invoke && state.shell.update_auto_check) {
        setTimeout(function () {
          invoke('check_update').catch(function () {});
        }, 5000);
      }
      // One merged tick: render + reminder + adhan checks share the
      // second instead of three intervals recomputing state.
      setInterval(function () {
        render(); checkReminder(); checkPrayerDue();
      }, 1000);
      if (invoke) {
        // Periodic refresh: hourly + on location-date change, so an
        // always-on widget never dies when its cache window passes.
        var lastKey = L.dateKey(now());
        setInterval(function () {
          var key = L.dateKey(now());
          if (key !== lastKey) { lastKey = key; refreshState(); }
        }, 60000);
        setInterval(refreshState, 3600000);
      }
    });
  }

  init();
})();
