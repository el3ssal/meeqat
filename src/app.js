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
   'grip', 'panel', 'btn-panel-close', 'panel-current-label',
   'btn-current-location', 'input-city', 'input-country', 'btn-search',
   'panel-message', 'panel-shell-status', 'context-menu',
   'chk-reminder', 'sel-asr-school', 'chk-adhan', 'rng-adhan-volume',
   'btn-stop-adhan', 'chk-prayer-notification', 'sel-dst-mode',
   'menu-stop-adhan', 'hijri-date', 'sel-language', 'sel-calc-method',
   'sel-muezzin', 'sel-theme', 'rng-font-scale', 'sel-hijri-adjust',
   'offset-rows', 'btn-reset-offsets', 'pill-label',
   'sel-ramadan-mode', 'chk-ramadan-reminder', 'sel-high-lat',
   'input-shortcut-toggle', 'input-shortcut-stop', 'shortcut-error',
   'btn-export-settings', 'btn-import-settings', 'about-version',
   'chk-auto-update', 'btn-check-updates', 'btn-install-update',
   'update-status', 'btn-open-releases', 'btn-open-repo', 'btn-open-support',
   'tracking-row', 'chk-tracking', 'tracking-body', 'tracking-checks',
   'tracking-stats', 'btn-reset-tracking', 'sel-monitor',
   'menu-error'].forEach(function (id) { el[id] = document.getElementById(id); });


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

  function render() {
    el['hijri-date'].textContent =
      I.hijriDate(now(), lang(), state.shell.hijri_adjust);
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
    if (tauri && tauri.window) {
      tauri.window.getCurrentWindow().setSize(new tauri.window.LogicalSize(
        Math.round(880 * state.scale),
        Math.round(494 * state.scale))).catch(function () {});
    }
    // No persist here: grip/wheel call this per tick. applyScale
    // debounces the save; grip mouseup saves immediately (audit M9).
  }

  var persistTimer = null;
  function applyScale(scale) {
    state.scale = Math.min(2, Math.max(0.6, scale));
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

  // ---- Shell state: autostart + tray (context menu / panel only) ----
  function renderShell() {
    document.querySelectorAll('[data-check]').forEach(function (span) {
      span.textContent = state.shell[span.dataset.check] ? '✓' : '';
    });
    var err = state.shell.autostart_error || state.shell.tray_error;
    el['menu-error'].textContent = err ? t('problem') + err : '';
    var line = t('shellLine')
      .replace('{a}', state.shell.autostart ? t('autostartOn') : t('autostartOff'))
      .replace('{t}', state.shell.tray_visible ? t('trayShown') : t('trayHidden'));
    el['panel-shell-status'].textContent = '';
    el['panel-shell-status'].appendChild(document.createTextNode(line));
    if (err) {
      var span = document.createElement('span');
      span.className = 'shell-error';
      span.textContent = ' · ' + t('problem') + err;
      el['panel-shell-status'].appendChild(span);
    }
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
    el['chk-reminder'].checked = n.reminder_enabled;
    el['sel-asr-school'].value = String(n.asr_school);
    el['chk-adhan'].checked = n.adhan_enabled;
    document.querySelectorAll('[data-adhan-prayer]').forEach(function (box) {
      box.checked = n.adhan_prayers[box.dataset.adhanPrayer] !== false;
    });
    el['rng-adhan-volume'].value = String(Math.round(n.adhan_volume * 100));
    el['chk-prayer-notification'].checked = n.prayer_notification_enabled;
    el['sel-dst-mode'].value = n.dst_mode;
    el['sel-language'].value = n.language;
    el['sel-calc-method'].value = n.calc_method === null ? 'auto' : String(n.calc_method);
    el['sel-muezzin'].value = n.muezzin;
    el['sel-theme'].value = n.theme;
    el['rng-font-scale'].value = String(Math.round(n.font_scale * 100));
    el['sel-hijri-adjust'].value = String(n.hijri_adjust);
    el['sel-ramadan-mode'].value = n.ramadan_mode;
    el['chk-ramadan-reminder'].checked = n.ramadan_reminder;
    el['sel-high-lat'].value = n.high_lat_rule;
    el['input-shortcut-toggle'].value = n.shortcut_toggle;
    el['input-shortcut-stop'].value = n.shortcut_stop;
    el['shortcut-error'].textContent = n.shortcut_error || '';
    el['chk-auto-update'].checked = n.update_auto_check;
    el['about-version'].textContent = state.shell.version || '0.1.0';
    el['chk-tracking'].checked = n.tracking_enabled;
    renderTracking(); renderMonitors();
    renderOffsets();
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
    el['tracking-body'].hidden = !on;
    el['tracking-row'].hidden = !on;
    if (!on) return;
    var today = todayTracking();
    var wrap = el['tracking-checks'];
    wrap.textContent = '';
    L.PRAYERS.forEach(function (key) {
      var label = document.createElement('label');
      var box = document.createElement('input');
      box.type = 'checkbox'; box.checked = today[key] === true;
      box.addEventListener('change', function () { toggleTracking(key, box.checked); });
      var span = document.createElement('span');
      span.textContent = prayerName(key);
      label.appendChild(box); label.appendChild(span);
      wrap.appendChild(label);
    });
    var stats = L.trackingStats(state.shell.tracking, now());
    el['tracking-stats'].textContent =
      t('todayCount') + ': ' + stats.today + '/5 · '
      + t('streak') + ': ' + stats.streak + ' · '
      + t('last7') + ': ' + stats.last7 + '% · '
      + t('last30') + ': ' + stats.last30 + '%';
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
  function renderMonitors() {
    var sel = el['sel-monitor'];
    if (!invoke) {
      sel.textContent = '';
      var o = document.createElement('option');
      o.value = ''; o.textContent = t('monitorAuto');
      sel.appendChild(o);
      return;
    }
    invoke('list_monitors').then(function (monitors) {
      sel.textContent = '';
      var auto = document.createElement('option');
      auto.value = ''; auto.textContent = t('monitorAuto');
      sel.appendChild(auto);
      (monitors || []).forEach(function (m) {
        var o = document.createElement('option');
        o.value = m.name;
        o.textContent = m.name + ' (' + m.width + '×' + m.height + ')'
          + (m.primary ? ' ★' : '');
        sel.appendChild(o);
      });
      sel.value = state.shell.monitor_name || '';
    }).catch(function () {});
  }
  function buildLanguageOptions() {
    var sel = el['sel-language'];
    sel.textContent = '';
    I.LANGS.forEach(function (x) {
      var o = document.createElement('option');
      o.value = x.id; o.textContent = x.label;
      sel.appendChild(o);
    });
    sel.value = lang();
  }
  function buildMethodOptions() {
    var sel = el['sel-calc-method'];
    sel.textContent = '';
    var auto = document.createElement('option');
    auto.value = 'auto'; auto.textContent = t('methodAuto');
    sel.appendChild(auto);
    I.METHODS.forEach(function (m) {
      var o = document.createElement('option');
      o.value = String(m.id); o.textContent = (m.labels && m.labels[lang()]) || m[lang()] || m.en;
      sel.appendChild(o);
    });
    sel.value = state.shell.calc_method === null
      ? 'auto' : String(state.shell.calc_method);
  }
  function buildMuezzinOptions() {
    var sel = el['sel-muezzin'];
    sel.textContent = '';
    I.MUEZZINS.forEach(function (m) {
      var o = document.createElement('option');
      o.value = m.id; o.textContent = (m.labels && m.labels[lang()]) || m[lang()] || m.en;
      sel.appendChild(o);
    });
    sel.value = state.shell.muezzin;
  }
  function renderOffsets() {
    var wrap = el['offset-rows'];
    wrap.textContent = '';
    ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha'].forEach(function (key) {
      var row = document.createElement('div');
      row.className = 'offset-row';
      var name = document.createElement('span');
      name.textContent = prayerName(key);
      var ctl = document.createElement('span');
      ctl.className = 'offset-ctl';
      var minus = document.createElement('button');
      minus.type = 'button'; minus.textContent = '−';
      minus.setAttribute('aria-label', '-1');
      var val = document.createElement('span');
      val.className = 'offset-val'; val.dir = 'ltr';
      var v = state.shell.offsets[key] || 0;
      val.textContent = (v > 0 ? '+' : '') + v + ' ' + t('minutes');
      var plus = document.createElement('button');
      plus.type = 'button'; plus.textContent = '+';
      plus.setAttribute('aria-label', '+1');
      minus.addEventListener('click', function () { changeOffset(key, -1); });
      plus.addEventListener('click', function () { changeOffset(key, 1); });
      ctl.appendChild(minus); ctl.appendChild(val); ctl.appendChild(plus);
      row.appendChild(name); row.appendChild(ctl);
      wrap.appendChild(row);
    });
  }
  function changeOffset(key, delta) {
    var next = Object.assign({}, state.shell.offsets);
    next[key] = Math.min(30, Math.max(-30, (next[key] || 0) + delta));
    state.shell.offsets = next;
    renderOffsets(); render(); saveUiSettings();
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
    document.querySelectorAll('[data-prayer-name]').forEach(function (node) {
      node.textContent = prayerName(node.dataset.prayerName);
    });
    el.widget.setAttribute('aria-label', t('prayerTimes'));
    el.panel.setAttribute('aria-label', t('chooseLocation'));
    el['context-menu'].setAttribute('aria-label', t('menuLabel'));
    el['btn-location'].title = t('location');
    el['btn-location'].setAttribute('aria-label', t('location'));
    el.grip.title = t('resize');
    el['btn-panel-close'].setAttribute('aria-label', t('close'));
    el['input-city'].placeholder = t('city');
    el['input-country'].placeholder = t('country');
    buildLanguageOptions(); buildMethodOptions(); buildMuezzinOptions(); renderOffsets(); renderTracking();
    buildRows(); render(); renderShell();
  }
  function saveUiSettings() {
    if (!invoke) { persistSettings(); applyLanguage(); return; }
    invoke('set_ui_settings', {
      language: state.shell.language, offsets: state.shell.offsets,
      hijriAdjust: state.shell.hijri_adjust, muezzin: state.shell.muezzin,
      theme: state.shell.theme, fontScale: state.shell.font_scale
    }).then(applyShell).catch(function () {
      refreshShell(); setPanelMessage(t('saveFailed'));
    });
  }

  // Re-query real state from Rust every time a menu/panel opens, so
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

  function setPanelMessage(msg) { el['panel-message'].textContent = msg || ''; }

  function openPanel() {
    el['panel-current-label'].textContent = state.locationLabel;
    setPanelMessage(params.get('msg') === 'offline'
      ? t('needNetFirst') : ''); // dev screenshot state
    el.panel.hidden = false;
    refreshShell(); // panel status line shows real autostart/tray state
  }
  function closePanel() { el.panel.hidden = true; setPanelMessage(''); }

  // Ask Rust to sync a new location. On failure (offline / not found) the
  // previous location's times stay on screen — never replaced with guesses.
  var syncing = false;
  function setSyncing(on) {
    syncing = on;
    el['btn-search'].disabled = on;
    el['btn-current-location'].disabled = on;
  }
  function syncLocation(location) {
    if (syncing) return Promise.resolve(false);
    if (!invoke) { // plain-browser dev path: cannot sync, say so in-panel
      setPanelMessage(t('needNetFirst'));
      return Promise.resolve(false);
    }
    var n = now();
    setSyncing(true);
    return invoke('sync_location', {
      location: location, year: n.getFullYear(), month: n.getMonth() + 1
    }).then(function (result) {
      state.days = result.days;
      state.locationLabel = result.location_label;
      if (result.timezone) state.timezone = result.timezone;
      if (result.latitude !== undefined) state.latitude = result.latitude;
      if (result.longitude !== undefined) state.longitude = result.longitude;
      if (result.method !== undefined) state.method = result.method;
      localCache.key = null;
      render();
      closePanel();
      return true;
    }).catch(function (err) {
      if (err === 'superseded') return false; // newer sync owns the UI
      setPanelMessage(err === 'offline'
        ? t('needNetFirst')
        : err === 'not_found' || err === 'invalid_location'
          ? t('notFound') : t('tempProblem'));
      return false;
    }).then(function (ok) { setSyncing(false); return ok; });
  }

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
    el['btn-stop-adhan'].hidden = !playing;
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
  function saveAlertSettings() {
    var prayers = {};
    document.querySelectorAll('[data-adhan-prayer]').forEach(function (box) {
      prayers[box.dataset.adhanPrayer] = box.checked;
    });
    var next = {
      adhan_enabled: el['chk-adhan'].checked,
      adhan_prayers: prayers,
      adhan_volume: Number(el['rng-adhan-volume'].value) / 100,
      prayer_notification_enabled: el['chk-prayer-notification'].checked,
      dst_mode: el['sel-dst-mode'].value
    };
    if (!invoke) { // dev path
      Object.assign(state.shell, next);
      if (adhanAudio) adhanAudio.volume = next.adhan_volume;
      persistSettings();
      render();
      return;
    }
    invoke('set_alert_settings', {
      adhanEnabled: next.adhan_enabled,
      adhanPrayers: next.adhan_prayers,
      adhanVolume: next.adhan_volume,
      prayerNotificationEnabled: next.prayer_notification_enabled,
      dstMode: next.dst_mode
    }).then(applyShell).catch(function () {
      refreshShell();
      setPanelMessage(t('saveFailed'));
    });
  }

  function wireEvents() {
    el['btn-location'].addEventListener('click', openPanel);
    [el['input-city'], el['input-country']].forEach(function (input) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') el['btn-search'].click();
      });
    });
    el['btn-panel-close'].addEventListener('click', closePanel);
    el['chk-reminder'].addEventListener('change', function () {
      var enabled = el['chk-reminder'].checked;
      if (!invoke) { // dev path
        state.shell.reminder_enabled = enabled;
        persistSettings();
        return;
      }
      invoke('set_reminder_enabled', { enabled: enabled })
        .then(applyShell)
        .catch(function () {
          el['chk-reminder'].checked = state.shell.reminder_enabled;
          setPanelMessage(t('reminderFailed'));
        });
    });
    ['chk-adhan', 'chk-prayer-notification', 'sel-dst-mode'].forEach(function (id) {
      el[id].addEventListener('change', saveAlertSettings);
    });
    document.querySelectorAll('[data-adhan-prayer]').forEach(function (box) {
      box.addEventListener('change', saveAlertSettings);
    });
    el['rng-adhan-volume'].addEventListener('input', function () {
      if (adhanAudio) adhanAudio.volume = Number(el['rng-adhan-volume'].value) / 100;
    });
    el['rng-adhan-volume'].addEventListener('change', saveAlertSettings);
    el['btn-stop-adhan'].addEventListener('click', stopAdhan);
    el['sel-asr-school'].addEventListener('change', function () {
      var school = Number(el['sel-asr-school'].value) === 1 ? 1 : 0;
      if (!invoke) { // dev path: no refetch possible
        state.shell.asr_school = school;
        persistSettings();
        return;
      }
      var n = now();
      setSyncing(true);
      invoke('set_asr_school', {
        school: school, year: n.getFullYear(), month: n.getMonth() + 1
      }).then(function (result) {
        state.days = result.days;
        state.locationLabel = result.location_label;
        if (result.timezone) state.timezone = result.timezone;
        if (result.latitude !== undefined) state.latitude = result.latitude;
        if (result.longitude !== undefined) state.longitude = result.longitude;
        if (result.method !== undefined) state.method = result.method;
        localCache.key = null;
        state.shell.asr_school = school;
        render();
        setPanelMessage('');
      }).catch(function (err) {
        el['sel-asr-school'].value = String(state.shell.asr_school);
        if (err !== 'superseded') {
          setPanelMessage(t('needNetSchool'));
        }
      }).then(function () { setSyncing(false); });
    });
    el['sel-language'].addEventListener('change', function () {
      state.shell.language = el['sel-language'].value;
      applyLanguage(); saveUiSettings();
    });
    el['sel-theme'].addEventListener('change', function () {
      state.shell.theme = el['sel-theme'].value === 'light' ? 'light' : 'dark';
      applyLanguage(); saveUiSettings();
    });
    el['sel-muezzin'].addEventListener('change', function () {
      state.shell.muezzin = el['sel-muezzin'].value;
      saveUiSettings();
    });
    el['sel-hijri-adjust'].addEventListener('change', function () {
      state.shell.hijri_adjust = Number(el['sel-hijri-adjust'].value) || 0;
      render(); saveUiSettings();
    });
    el['rng-font-scale'].addEventListener('input', function () {
      state.shell.font_scale = Number(el['rng-font-scale'].value) / 100;
      document.documentElement.style.setProperty(
        '--font-scale', String(state.shell.font_scale));
    });
    el['rng-font-scale'].addEventListener('change', saveUiSettings);
    el['btn-reset-offsets'].addEventListener('click', function () {
      state.shell.offsets = { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 };
      renderOffsets(); render(); saveUiSettings();
    });
    el['sel-calc-method'].addEventListener('change', function () {
      var v = el['sel-calc-method'].value;
      var method = v === 'auto' ? null : Number(v);
      if (!invoke) { state.shell.calc_method = method; persistSettings(); return; }
      var n = now();
      setSyncing(true);
      invoke('set_calc_method', {
        method: method, year: n.getFullYear(), month: n.getMonth() + 1
      }).then(function (result) {
        state.days = result.days;
        state.locationLabel = result.location_label;
        if (result.timezone) state.timezone = result.timezone;
        if (result.latitude !== undefined) state.latitude = result.latitude;
        if (result.longitude !== undefined) state.longitude = result.longitude;
        if (result.method !== undefined) state.method = result.method;
        localCache.key = null;
        state.shell.calc_method = method;
        render(); setPanelMessage('');
      }).catch(function (err) {
        el['sel-calc-method'].value = state.shell.calc_method === null
          ? 'auto' : String(state.shell.calc_method);
        if (err !== 'superseded') setPanelMessage(t('needNetMethod'));
      }).then(function () { setSyncing(false); });
    });

    // Feature settings: Ramadan, high-latitude, shortcuts, auto-update.
    function saveFeatureSettings() {
      state.shell.ramadan_mode = el['sel-ramadan-mode'].value;
      state.shell.ramadan_reminder = el['chk-ramadan-reminder'].checked;
      state.shell.high_lat_rule = el['sel-high-lat'].value;
      state.shell.shortcut_toggle = el['input-shortcut-toggle'].value.trim();
      state.shell.shortcut_stop = el['input-shortcut-stop'].value.trim();
      state.shell.update_auto_check = el['chk-auto-update'].checked;
      localCache.key = null;
      render();
      if (!invoke) { persistSettings(); return; }
      invoke('set_feature_settings', {
        ramadanMode: state.shell.ramadan_mode,
        ramadanReminder: state.shell.ramadan_reminder,
        highLatRule: state.shell.high_lat_rule,
        shortcutToggle: state.shell.shortcut_toggle,
        shortcutStop: state.shell.shortcut_stop,
        updateAutoCheck: state.shell.update_auto_check
      }).then(applyShell).catch(function () {
        refreshShell(); setPanelMessage(t('saveFailed'));
      });
    }
    ['sel-ramadan-mode', 'chk-ramadan-reminder', 'sel-high-lat', 'chk-auto-update']
      .forEach(function (id) {
        el[id].addEventListener('change', saveFeatureSettings);
      });
    ['input-shortcut-toggle', 'input-shortcut-stop'].forEach(function (id) {
      el[id].addEventListener('change', saveFeatureSettings);
    });
    // Backup export/import (Rust dialog; dev path: download/file input).
    el['btn-export-settings'].addEventListener('click', function () {
      if (invoke) {
        invoke('export_settings').then(function (done) {
          if (done) setPanelMessage(t('backupDone'));
        }).catch(function () { setPanelMessage(t('backupFailed')); });
        return;
      }
      var blob = new Blob([S.makeBackup(state.shell)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'meeqat-settings.json';
      a.click();
      URL.revokeObjectURL(a.href);
    });
    el['btn-import-settings'].addEventListener('click', function () {
      if (invoke) {
        invoke('import_settings').then(function (shell) {
          if (shell) { applyShell(shell); setPanelMessage(t('backupDone')); }
        }).catch(function () { setPanelMessage(t('backupFailed')); });
        return;
      }
      var input = document.createElement('input');
      input.type = 'file'; input.accept = 'application/json';
      input.addEventListener('change', function () {
        var f = input.files && input.files[0];
        if (!f) return;
        f.text().then(function (raw) {
          var imported = S.parseBackup(raw);
          if (!imported) { setPanelMessage(t('backupFailed')); return; }
          applyShell(imported); persistSettings();
          setPanelMessage(t('backupDone'));
        });
      });
      input.click();
    });
    // About: updates (notify-only; install on click) + external links.
    function checkUpdates(manual) {
      if (!invoke) { el['update-status'].textContent = t('updateFailed'); return; }
      invoke('check_update').then(function (info) {
        if (info) {
          el['update-status'].textContent =
            t('updateAvailable') + ' (' + info.version + ')';
          el['btn-install-update'].hidden = false;
        } else if (manual) {
          el['update-status'].textContent = t('upToDate');
        }
      }).catch(function () {
        if (manual) el['update-status'].textContent = t('updateFailed');
      });
    }
    el['btn-check-updates'].addEventListener('click', function () { checkUpdates(true); });
    el['btn-install-update'].addEventListener('click', function () {
      invoke('install_update').catch(function () {
        el['update-status'].textContent = t('updateFailed');
      });
    });
    [['btn-open-releases', 'https://github.com/el3ssal/meeqat/releases'],
     ['btn-open-repo', 'https://github.com/el3ssal/meeqat'],
     ['btn-open-support', 'https://ko-fi.com/el3ssal']].forEach(function (pair) {
      el[pair[0]].addEventListener('click', function () {
        if (invoke) invoke('open_external', { url: pair[1] }).catch(function () {});
        else el['update-status'].textContent = pair[1]; // dev path only
      });
    });
    if (invoke && state.shell.update_auto_check) {
      setTimeout(function () { checkUpdates(false); }, 5000);
    }
    el['chk-tracking'].addEventListener('change', function () {
      state.shell.tracking_enabled = el['chk-tracking'].checked;
      renderTracking(); saveTracking(false);
    });
    el['btn-reset-tracking'].addEventListener('click', function () {
      state.shell.tracking = {};
      renderTracking(); saveTracking(true);
    });
    el['sel-monitor'].addEventListener('change', function () {
      var name = el['sel-monitor'].value || null;
      state.shell.monitor_name = name;
      if (invoke) {
        invoke('set_monitor', { name: name }).then(applyShell)
          .catch(function () { refreshShell(); });
      } else persistSettings();
    });
    el['btn-search'].addEventListener('click', function () {
      var city = el['input-city'].value.trim();
      var country = el['input-country'].value.trim();
      if (!city || !country) { setPanelMessage(t('enterCityCountry')); return; }
      syncLocation({ kind: 'city', city: city, country: country });
    });
    el['btn-current-location'].addEventListener('click', function () {
      if (!navigator.geolocation) {
        setPanelMessage(t('geoUnavailable'));
        return;
      }
      setSyncing(true);
      navigator.geolocation.getCurrentPosition(function (pos) {
        setSyncing(false);
        syncLocation({
          kind: 'coords',
          latitude: pos.coords.latitude, longitude: pos.coords.longitude
        });
      }, function () {
        setSyncing(false);
        setPanelMessage(t('geoFailed'));
      }, { timeout: 10000, maximumAge: 600000 });
    });

    // Right-click menu on the widget itself — the control path when
    // the tray icon is hidden. Native menu stays available inside the
    // panel text inputs (paste etc.).
    el.widget.addEventListener('contextmenu', function (e) {
      if (e.target.closest('input')) return;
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
        openPanel();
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

    // Drag anywhere on the widget face (not on controls / panel inputs).
    el.widget.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      if (e.target.closest('button, input, .panel, .grip, .context-menu')) return;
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
    if (!invoke || syncing) return;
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
        el['chk-reminder'].checked = saved.reminder_enabled;
        el['sel-asr-school'].value = String(saved.asr_school);
        el['chk-adhan'].checked = saved.adhan_enabled;
        document.querySelectorAll('[data-adhan-prayer]').forEach(function (box) {
          box.checked = saved.adhan_prayers[box.dataset.adhanPrayer] !== false;
        });
        el['rng-adhan-volume'].value = String(Math.round(saved.adhan_volume * 100));
        el['chk-prayer-notification'].checked = saved.prayer_notification_enabled;
        el['sel-dst-mode'].value = saved.dst_mode;
        el['sel-language'].value = state.shell.language;
        el['sel-theme'].value = state.shell.theme;
        el['sel-hijri-adjust'].value = String(saved.hijri_adjust);
        el['rng-font-scale'].value = String(Math.round(saved.font_scale * 100));
      } catch (e) { /* ignore */ }
      state.days = L.fallbackDays(now());
      ready = Promise.resolve();
    }
    if (tauri && tauri.event) {
      // Notification action/button, tray menu: stop playback.
      tauri.event.listen('stop-adhan', function () { stopAdhan(); })
        .catch(function () {});
      tauri.event.listen('times-updated', function (e) {
        if (e.payload && e.payload.days) {
          state.days = e.payload.days;
          state.locationLabel = e.payload.location_label || state.locationLabel;
          if (e.payload.timezone) state.timezone = e.payload.timezone;
          render();
        }
      }).catch(function () {});
    }
    ready.then(function () {
      applyLanguage();
      applyScale(state.scale);
      resizeWindow(); // reconcile window size with base x scale
      render();
      refreshShell();
      if (params.get('panel') === '1') openPanel();
      if (params.get('trackingpanel') === '1') {
        openPanel();
        el.panel.scrollTop = el.panel.scrollHeight * 0.72;
      }
      if (params.get('about') === '1') {
        openPanel();
        el.panel.scrollTop = el.panel.scrollHeight;
      }
      if (params.get('menu') === '1') { // dev screenshot state
        var r = el.widget.getBoundingClientRect();
        openContextMenu(r.left + r.width / 2, r.top + 24);
      }
      setInterval(render, 1000); // countdown ticks every second, always
      setInterval(checkReminder, 1000);
      setInterval(checkPrayerDue, 1000);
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
