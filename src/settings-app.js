'use strict';
/* Settings window frontend: sidebar sections + cards (Ahmed's
   reference, 22 Dec 2026). Separate non-modal Tauri window; the
   widget keeps running behind it. Every save goes through the same
   Rust commands the old in-widget panel used, then
   `notify_settings_changed` makes the widget re-read shell state +
   times immediately (live apply). Plain-browser dev path mirrors
   app.js: localStorage only, for screenshot verification. */
(function () {
  var L = window.PrayerLogic;
  var S = window.MeeqatSettings;
  var I = window.MeeqatI18n;
  var tauri = window.__TAURI__ || null;
  var invoke = tauri && tauri.core ? tauri.core.invoke : null;
  var params = invoke ? new URLSearchParams() : new URLSearchParams(location.search);

  var state = {
    locationLabel: 'بنها، مصر',
    timezone: 'Africa/Cairo',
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
      shortcut_error: null, update_auto_check: true, version: '0.1.0',
      tracking_enabled: false, tracking: {}, monitor_name: null }
  };

  var el = {};
  ['panel-current-label', 'btn-current-location', 'input-city', 'input-country',
   'btn-search', 'panel-message', 'panel-shell-status',
   'chk-reminder', 'sel-asr-school', 'chk-adhan', 'rng-adhan-volume',
   'btn-stop-adhan', 'chk-prayer-notification', 'sel-dst-mode',
   'sel-language', 'sel-calc-method', 'sel-muezzin', 'sel-theme',
   'rng-font-scale', 'sel-hijri-adjust', 'offset-rows', 'btn-reset-offsets',
   'sel-ramadan-mode', 'chk-ramadan-reminder', 'sel-high-lat',
   'input-shortcut-toggle', 'input-shortcut-stop', 'shortcut-error',
   'btn-export-settings', 'btn-import-settings', 'about-version',
   'chk-auto-update', 'btn-check-updates', 'btn-install-update',
   'update-status', 'btn-open-releases', 'btn-open-repo', 'btn-open-support',
   'chk-tracking', 'tracking-body', 'tracking-checks', 'tracking-stats',
   'btn-reset-tracking', 'sel-monitor', 'chk-autostart', 'chk-tray'
  ].forEach(function (id) { el[id] = document.getElementById(id); });

  function lang() { return I.NAMES[state.shell.language] ? state.shell.language : 'ar'; }
  function t(key) { return I.t(lang(), key); }
  function prayerName(key) { return I.NAMES[lang()][key]; }
  function now() { return L.zonedNow(new Date(), state.timezone); }
  function setPanelMessage(msg) { el['panel-message'].textContent = msg || ''; }

  // Live-apply: widget re-reads shell + times on this event.
  function notifyWidget() {
    if (invoke) invoke('notify_settings_changed').catch(function () {});
  }

  function persistSettings() { // dev path only
    try {
      var saved = {};
      try { saved = JSON.parse(localStorage.getItem('meeqat-settings') || '{}'); } catch (e) {}
      Object.assign(saved, state.shell);
      localStorage.setItem('meeqat-settings', JSON.stringify(saved));
    } catch (e) { /* dev path only */ }
  }

  function renderShell() {
    var err = state.shell.autostart_error || state.shell.tray_error;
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
    el['chk-autostart'].checked = n.autostart;
    el['chk-tray'].checked = n.tray_visible;
    renderTracking(); renderMonitors(); renderOffsets();
    applyLanguage();
    renderShell();
  }

  function todayTracking() {
    return state.shell.tracking[L.dateKey(now())]
      || { fajr: false, dhuhr: false, asr: false, maghrib: false, isha: false };
  }
  function renderTracking() {
    var on = state.shell.tracking_enabled;
    el['tracking-body'].hidden = !on;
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
  }
  function saveTracking(reset) {
    if (!invoke) { persistSettings(); renderTracking(); return; }
    invoke('set_tracking', {
      enabled: state.shell.tracking_enabled,
      dateKey: reset ? null : L.dateKey(now()),
      day: reset ? null : todayTracking(),
      reset: !!reset
    }).then(function (shell) { applyShell(shell); notifyWidget(); })
      .catch(function () { refreshShell(); });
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
    renderOffsets(); saveUiSettings();
  }

  function applyLanguage() {
    var l = lang();
    document.documentElement.lang = l;
    var meta = I.LANGS.filter(function (x) { return x.id === l; })[0];
    document.documentElement.dir = meta ? meta.dir : 'rtl';
    document.body.dataset.theme = state.shell.theme;
    document.title = 'Meeqat — ' + t('settings');
    document.querySelectorAll('[data-i18n]').forEach(function (node) {
      node.textContent = t(node.dataset.i18n);
    });
    document.querySelectorAll('[data-prayer-name]').forEach(function (node) {
      node.textContent = prayerName(node.dataset.prayerName);
    });
    el['input-city'].placeholder = t('city');
    el['input-country'].placeholder = t('country');
    el['panel-current-label'].textContent = state.locationLabel;
    buildLanguageOptions(); buildMethodOptions(); buildMuezzinOptions();
    renderOffsets(); renderTracking(); renderShell();
  }

  function saveUiSettings() {
    if (!invoke) { persistSettings(); applyLanguage(); return; }
    invoke('set_ui_settings', {
      language: state.shell.language, offsets: state.shell.offsets,
      hijriAdjust: state.shell.hijri_adjust, muezzin: state.shell.muezzin,
      theme: state.shell.theme, fontScale: state.shell.font_scale
    }).then(function (shell) { applyShell(shell); notifyWidget(); })
      .catch(function () { refreshShell(); setPanelMessage(t('saveFailed')); });
  }

  function refreshShell() {
    if (!invoke) { renderShell(); return Promise.resolve(); }
    return invoke('get_shell_state').then(applyShell).catch(function () {});
  }

  var syncing = false;
  function setSyncing(on) {
    syncing = on;
    el['btn-search'].disabled = on;
    el['btn-current-location'].disabled = on;
  }
  function applySyncResult(result) {
    state.locationLabel = result.location_label;
    if (result.timezone) state.timezone = result.timezone;
    el['panel-current-label'].textContent = state.locationLabel;
    setPanelMessage('');
    notifyWidget(); // widget re-reads times/location live
  }
  function syncLocation(location) {
    if (syncing) return;
    if (!invoke) { setPanelMessage(t('needNetFirst')); return; }
    var n = now();
    setSyncing(true);
    invoke('sync_location', {
      location: location, year: n.getFullYear(), month: n.getMonth() + 1
    }).then(applySyncResult).catch(function (err) {
      if (err === 'superseded') return;
      setPanelMessage(err === 'offline'
        ? t('needNetFirst')
        : err === 'not_found' || err === 'invalid_location'
          ? t('notFound') : t('tempProblem'));
    }).then(function () { setSyncing(false); });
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
    if (!invoke) {
      Object.assign(state.shell, next);
      persistSettings();
      return;
    }
    invoke('set_alert_settings', {
      adhanEnabled: next.adhan_enabled,
      adhanPrayers: next.adhan_prayers,
      adhanVolume: next.adhan_volume,
      prayerNotificationEnabled: next.prayer_notification_enabled,
      dstMode: next.dst_mode
    }).then(function (shell) { applyShell(shell); notifyWidget(); })
      .catch(function () { refreshShell(); setPanelMessage(t('saveFailed')); });
  }

  function saveFeatureSettings() {
    state.shell.ramadan_mode = el['sel-ramadan-mode'].value;
    state.shell.ramadan_reminder = el['chk-ramadan-reminder'].checked;
    state.shell.high_lat_rule = el['sel-high-lat'].value;
    state.shell.shortcut_toggle = el['input-shortcut-toggle'].value.trim();
    state.shell.shortcut_stop = el['input-shortcut-stop'].value.trim();
    state.shell.update_auto_check = el['chk-auto-update'].checked;
    if (!invoke) { persistSettings(); return; }
    invoke('set_feature_settings', {
      ramadanMode: state.shell.ramadan_mode,
      ramadanReminder: state.shell.ramadan_reminder,
      highLatRule: state.shell.high_lat_rule,
      shortcutToggle: state.shell.shortcut_toggle,
      shortcutStop: state.shell.shortcut_stop,
      updateAutoCheck: state.shell.update_auto_check
    }).then(function (shell) { applyShell(shell); notifyWidget(); })
      .catch(function () { refreshShell(); setPanelMessage(t('saveFailed')); });
  }

  function showSection(name) {
    document.querySelectorAll('#section-nav button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.section === name);
    });
    document.querySelectorAll('.page').forEach(function (p) {
      p.classList.toggle('active', p.dataset.page === name);
    });
    document.querySelector('.content').scrollTop = 0;
  }

  function wireEvents() {
    document.querySelectorAll('#section-nav button').forEach(function (b) {
      b.addEventListener('click', function () { showSection(b.dataset.section); });
    });
    [el['input-city'], el['input-country']].forEach(function (input) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') el['btn-search'].click();
      });
    });
    el['btn-search'].addEventListener('click', function () {
      var city = el['input-city'].value.trim();
      var country = el['input-country'].value.trim();
      if (!city || !country) { setPanelMessage(t('enterCityCountry')); return; }
      syncLocation({ kind: 'city', city: city, country: country });
    });
    el['btn-current-location'].addEventListener('click', function () {
      if (!navigator.geolocation) { setPanelMessage(t('geoUnavailable')); return; }
      setSyncing(true);
      navigator.geolocation.getCurrentPosition(function (pos) {
        setSyncing(false);
        syncLocation({ kind: 'coords',
          latitude: pos.coords.latitude, longitude: pos.coords.longitude });
      }, function () {
        setSyncing(false);
        setPanelMessage(t('geoFailed'));
      }, { timeout: 10000, maximumAge: 600000 });
    });

    el['chk-reminder'].addEventListener('change', function () {
      var enabled = el['chk-reminder'].checked;
      if (!invoke) { state.shell.reminder_enabled = enabled; persistSettings(); return; }
      invoke('set_reminder_enabled', { enabled: enabled })
        .then(function (shell) { applyShell(shell); notifyWidget(); })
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
    el['rng-adhan-volume'].addEventListener('change', saveAlertSettings);
    el['btn-stop-adhan'].addEventListener('click', function () {
      if (invoke) invoke('stop_adhan').catch(function () {});
    });

    el['sel-asr-school'].addEventListener('change', function () {
      var school = Number(el['sel-asr-school'].value) === 1 ? 1 : 0;
      if (!invoke) { state.shell.asr_school = school; persistSettings(); return; }
      var n = now();
      setSyncing(true);
      invoke('set_asr_school', {
        school: school, year: n.getFullYear(), month: n.getMonth() + 1
      }).then(function (result) {
        state.shell.asr_school = school;
        applySyncResult(result);
      }).catch(function (err) {
        el['sel-asr-school'].value = String(state.shell.asr_school);
        if (err !== 'superseded') setPanelMessage(t('needNetSchool'));
      }).then(function () { setSyncing(false); });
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
        state.shell.calc_method = method;
        applySyncResult(result);
      }).catch(function (err) {
        el['sel-calc-method'].value = state.shell.calc_method === null
          ? 'auto' : String(state.shell.calc_method);
        if (err !== 'superseded') setPanelMessage(t('needNetMethod'));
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
      saveUiSettings();
    });
    el['rng-font-scale'].addEventListener('change', function () {
      state.shell.font_scale = Number(el['rng-font-scale'].value) / 100;
      saveUiSettings();
    });
    el['btn-reset-offsets'].addEventListener('click', function () {
      state.shell.offsets = { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 };
      renderOffsets(); saveUiSettings();
    });

    ['sel-ramadan-mode', 'chk-ramadan-reminder', 'sel-high-lat', 'chk-auto-update']
      .forEach(function (id) { el[id].addEventListener('change', saveFeatureSettings); });
    ['input-shortcut-toggle', 'input-shortcut-stop'].forEach(function (id) {
      el[id].addEventListener('change', saveFeatureSettings);
    });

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
          if (shell) { applyShell(shell); notifyWidget(); setPanelMessage(t('backupDone')); }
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
      if (invoke) invoke('install_update').catch(function () {
        el['update-status'].textContent = t('updateFailed');
      });
    });
    [['btn-open-releases', 'https://github.com/el3ssal/meeqat/releases'],
     ['btn-open-repo', 'https://github.com/el3ssal/meeqat'],
     ['btn-open-support', 'https://ko-fi.com/el3ssal']].forEach(function (pair) {
      el[pair[0]].addEventListener('click', function () {
        if (invoke) invoke('open_external', { url: pair[1] }).catch(function () {});
        else el['update-status'].textContent = pair[1];
      });
    });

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
        invoke('set_monitor', { name: name })
          .then(function (shell) { applyShell(shell); notifyWidget(); })
          .catch(function () { refreshShell(); });
      } else persistSettings();
    });
    el['chk-autostart'].addEventListener('change', function () {
      if (!invoke) {
        state.shell.autostart = el['chk-autostart'].checked;
        renderShell(); persistSettings(); return;
      }
      invoke('set_autostart', { enabled: el['chk-autostart'].checked })
        .then(function (shell) { applyShell(shell); notifyWidget(); })
        .catch(function () { refreshShell(); });
    });
    el['chk-tray'].addEventListener('change', function () {
      if (!invoke) {
        state.shell.tray_visible = el['chk-tray'].checked;
        renderShell(); persistSettings(); return;
      }
      invoke('set_tray_visible', { visible: el['chk-tray'].checked })
        .then(function (shell) { applyShell(shell); notifyWidget(); })
        .catch(function () { refreshShell(); });
    });
  }

  function init() {
    wireEvents();
    var section = params.get('section');
    if (section) showSection(section);
    if (invoke) {
      var n = now();
      invoke('load_state', {
        year: n.getFullYear(), month: n.getMonth() + 1, today: L.dateKey(n)
      }).then(function (result) {
        if (result.location_label) state.locationLabel = result.location_label;
        if (result.timezone) state.timezone = result.timezone;
        el['panel-current-label'].textContent = state.locationLabel;
      }).catch(function () {});
      refreshShell();
    } else {
      // DEV-ONLY plain-browser path (screenshots).
      try {
        var saved = S.normalizeSettings(
          JSON.parse(localStorage.getItem('meeqat-settings') || '{}'));
        Object.assign(state.shell, saved);
        if (params.get('lang')) state.shell.language = params.get('lang');
        if (params.get('theme')) state.shell.theme = params.get('theme');
        if (params.get('tracking') === '1') state.shell.tracking_enabled = true;
      } catch (e) { /* ignore */ }
      applyShell(state.shell);
    }
  }

  init();
})();
