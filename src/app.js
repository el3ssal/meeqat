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
  var tauri = window.__TAURI__ || null;
  var invoke = tauri && tauri.core ? tauri.core.invoke : null;
  var params = invoke ? new URLSearchParams() : new URLSearchParams(location.search); // dev params, browser only

  var state = {
    days: null,            // { 'YYYY-MM-DD': {fajr,...} }
    locationLabel: 'بنها، مصر',
    timezone: 'Africa/Cairo',
    scale: 1,
    // Real autostart/tray state from Rust (dev path: local defaults).
    shell: { autostart: true, tray_visible: true, autostart_error: null, tray_error: null,
      reminder_enabled: false, asr_school: 0,
      adhan_enabled: true,
      adhan_prayers: { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true },
      adhan_volume: 0.8, prayer_notification_enabled: true, dst_mode: 'auto' }
  };

  var el = {};
  ['widget', 'wide', 'wide-next-name', 'wide-countdown',
   'col-right', 'col-left', 'count-main', 'count-sec', 'btn-location',
   'grip', 'panel', 'btn-panel-close', 'panel-current-label',
   'btn-current-location', 'input-city', 'input-country', 'btn-search',
   'panel-message', 'panel-shell-status', 'context-menu',
   'chk-reminder', 'sel-asr-school', 'chk-adhan', 'rng-adhan-volume',
   'btn-stop-adhan', 'chk-prayer-notification', 'sel-dst-mode',
   'menu-stop-adhan',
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
  function effectiveDays() {
    var shift = L.dstShiftMinutes(now(), state.timezone, state.shell.dst_mode);
    return shift ? L.shiftDays(state.days, shift) : state.days;
  }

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
        name.textContent = L.NAMES_AR[key];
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
    var name = L.NAMES_AR[st.nextKey];
    el['wide-next-name'].textContent = name;
    var parts = L.splitCountdown(st.secondsLeft);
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
          dst_mode: state.shell.dst_mode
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
    el['menu-error'].textContent = err ? 'حصلت مشكلة: ' + err : '';
    var line = 'التشغيل مع بدء النظام: ' + (state.shell.autostart ? 'مفعّل' : 'غير مفعّل')
      + ' · أيقونة الشريط: ' + (state.shell.tray_visible ? 'ظاهرة' : 'مخفية');
    el['panel-shell-status'].textContent = '';
    el['panel-shell-status'].appendChild(document.createTextNode(line));
    if (err) {
      var span = document.createElement('span');
      span.className = 'shell-error';
      span.textContent = ' · حصلت مشكلة: ' + err;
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
      dst_mode: n.dst_mode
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
    if (adhanAudio) adhanAudio.volume = n.adhan_volume;
    render(); // DST mode may have changed the displayed times
    renderShell();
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
      ? 'محتاج نت أول مرة للموقع ده' : ''); // dev screenshot state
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
      setPanelMessage('محتاج نت أول مرة للموقع ده');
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
      render();
      closePanel();
      return true;
    }).catch(function (err) {
      if (err === 'superseded') return false; // newer sync owns the UI
      setPanelMessage(err === 'offline'
        ? 'محتاج نت أول مرة للموقع ده'
        : err === 'not_found' || err === 'invalid_location'
          ? 'مش لاقي الموقع ده، اتأكد من الاسم'
          : 'حصلت مشكلة مؤقتة، جرّب تاني');
      return false;
    }).then(function (ok) { setSyncing(false); return ok; });
  }

  // 15-minute reminder: timing from cached times + location tz
  // (now() is zoned); Rust enforces opt-in + persisted dedupe.
  var reminderSent = {};
  function checkReminder() {
    if (!invoke || !state.shell.reminder_enabled) return;
    var due = L.reminderDue(effectiveDays(), now());
    if (!due || reminderSent[due.dedupeKey]) return;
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
    adhanAudio.src = L.adhanKind(prayer) === 'fajr'
      ? 'audio/adhan-fajr.mp3' : 'audio/adhan-regular.mp3';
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
      setPanelMessage('مش قادر أحفظ الإعدادات، اتأكد من إعدادات إشعارات النظام');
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
          setPanelMessage('مش قادر أفعّل التنبيه، اتأكد من إعدادات إشعارات النظام');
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
        state.shell.asr_school = school;
        render();
        setPanelMessage('');
      }).catch(function (err) {
        el['sel-asr-school'].value = String(state.shell.asr_school);
        if (err !== 'superseded') {
          setPanelMessage('محتاج نت عشان أغيّر حساب العصر');
        }
      }).then(function () { setSyncing(false); });
    });
    el['btn-search'].addEventListener('click', function () {
      var city = el['input-city'].value.trim();
      var country = el['input-country'].value.trim();
      if (!city || !country) { setPanelMessage('اكتب المدينة والدولة'); return; }
      syncLocation({ kind: 'city', city: city, country: country });
    });
    el['btn-current-location'].addEventListener('click', function () {
      if (!navigator.geolocation) {
        setPanelMessage('الموقع الحالي مش متاح هنا، جرّب البحث');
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
        setPanelMessage('مش قادر أوصل لموقعك، جرّب البحث');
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
        el['chk-reminder'].checked = saved.reminder_enabled;
        el['sel-asr-school'].value = String(saved.asr_school);
        el['chk-adhan'].checked = saved.adhan_enabled;
        document.querySelectorAll('[data-adhan-prayer]').forEach(function (box) {
          box.checked = saved.adhan_prayers[box.dataset.adhanPrayer] !== false;
        });
        el['rng-adhan-volume'].value = String(Math.round(saved.adhan_volume * 100));
        el['chk-prayer-notification'].checked = saved.prayer_notification_enabled;
        el['sel-dst-mode'].value = saved.dst_mode;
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
      applyScale(state.scale);
      resizeWindow(); // reconcile window size with base x scale
      render();
      refreshShell();
      if (params.get('panel') === '1') openPanel();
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
