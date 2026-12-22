'use strict';
/* Frontend: rendering + interaction only.
   - Countdown/next-prayer algorithm: logic.js (single place, node-tested).
   - Network + cache + settings files: Rust commands (Tauri). The frontend
     never fetches prayer times itself and never invents times.
   - Plain-browser dev path (no Tauri): embedded fallback data + localStorage,
     same rendering code. Used for screenshot verification; clearly dev-only.
   - No innerHTML with API/user strings: textContent everywhere. The only
     innerHTML use is the constant, hand-written prayer icons below. */
(function () {
  var L = window.PrayerLogic;
  var tauri = window.__TAURI__ || null;
  var invoke = tauri && tauri.core ? tauri.core.invoke : null;
  var params = invoke ? new URLSearchParams() : new URLSearchParams(location.search); // dev params, browser only

  var state = {
    days: null,            // { 'YYYY-MM-DD': {fajr,...} }
    locationLabel: 'بنها، مصر',
    timezone: 'Africa/Cairo',
    form: 'wide',
    scale: 1
  };

  var el = {};
  ['widget', 'wide', 'compact', 'wide-next-name', 'wide-countdown',
   'col-right', 'col-left', 'compact-next-name', 'compact-icon',
   'compact-next-time', 'compact-countdown', 'btn-location', 'btn-form',
   'grip', 'panel', 'btn-panel-close', 'panel-current-label',
   'btn-current-location', 'input-city', 'input-country', 'btn-search',
   'panel-message'].forEach(function (id) { el[id] = document.getElementById(id); });

  // Constant icons (coral/white filled). Isha: coral crescent + white cloud,
  // matching the reference design. Others vary by prayer.
  var CORAL = '#f26d5b';
  var ICONS = {
    fajr: '<svg viewBox="0 0 48 48"><path fill="' + CORAL + '" d="M14 34a10 10 0 0 1 20 0z"/><path fill="#fff" d="M6 38h36v4H6z"/><path stroke="#fff" stroke-width="3" stroke-linecap="round" d="M24 10v6M10 16l4 4M38 16l-4 4"/></svg>',
    dhuhr: '<svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="10" fill="' + CORAL + '"/><path stroke="#fff" stroke-width="3" stroke-linecap="round" d="M24 4v6M24 38v6M4 24h6M38 24h6M10 10l4 4M34 34l4 4M38 10l-4 4M14 34l-4 4"/></svg>',
    asr: '<svg viewBox="0 0 48 48"><circle cx="24" cy="28" r="9" fill="' + CORAL + '"/><path stroke="#fff" stroke-width="3" stroke-linecap="round" d="M24 8v5M8 16l4 3M40 16l-4 3"/><path fill="#fff" d="M6 42h36v3H6z"/></svg>',
    maghrib: '<svg viewBox="0 0 48 48"><path fill="' + CORAL + '" d="M14 36a10 10 0 0 1 20 0z"/><path fill="#fff" d="M6 40h36v4H6z"/><path stroke="#fff" stroke-width="3" stroke-linecap="round" d="M24 12v6M12 18l3 3M36 18l-3 3"/></svg>',
    isha: '<svg viewBox="0 0 48 48"><path fill="' + CORAL + '" d="M33 4a15 15 0 1 0 11 19A17 17 0 0 1 33 4z"/><path fill="#fff" d="M14 44a8 8 0 0 1-1-15.9A10 10 0 0 1 32 30a7 7 0 0 1-2 14z"/></svg>'
  };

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
    var st = L.computeState(state.days, now());
    if (!st) {
      // No usable data (e.g. cache expired while offline): keep last frame
      // shape, show dashes rather than invented times.
      el['wide-countdown'].textContent = '--:--:--';
      el['compact-countdown'].textContent = '--:--:--';
      return;
    }
    var name = L.NAMES_AR[st.nextKey];
    el['wide-next-name'].textContent = name;
    el['wide-countdown'].textContent = L.formatCountdown(st.secondsLeft);
    el['compact-next-name'].textContent = name;
    el['compact-next-time'].textContent = L.format12h(st.nextTime24);
    el['compact-countdown'].textContent = L.formatCountdown(st.secondsLeft);
    el['compact-icon'].innerHTML = ICONS[st.nextKey]; // constant string only
    document.querySelectorAll('.row').forEach(function (row) {
      var key = row.dataset.key;
      row.querySelector('.time').textContent = L.format12h(st.today[key]);
      row.classList.toggle('next', key === st.nextKey && !st.isTomorrow);
    });
  }

  function applyForm(form, resizeWindow) {
    state.form = form === 'compact' ? 'compact' : 'wide';
    el.wide.hidden = state.form !== 'wide';
    el.compact.hidden = state.form !== 'compact';
    el.widget.className = 'widget form-' + state.form;
    if (resizeWindow && tauri && tauri.window) {
      var win = tauri.window.getCurrentWindow();
      var size = state.form === 'wide'
        ? { width: 520, height: 300 } : { width: 300, height: 380 };
      win.setSize(new tauri.window.LogicalSize(
        Math.round(size.width * state.scale),
        Math.round(size.height * state.scale))).catch(function () {});
    }
    persistSettings();
  }

  var persistTimer = null;
  function applyScale(scale) {
    state.scale = Math.min(2, Math.max(0.6, scale));
    document.documentElement.style.setProperty('--scale', String(state.scale));
    clearTimeout(persistTimer);
    persistTimer = setTimeout(persistSettings, 400);
  }
  // One geometry model: scale-driven. Grip and Ctrl+wheel change scale;
  // the window size always follows form base size x scale.
  function resizeToScale() { applyForm(state.form, true); }

  function persistSettings() {
    if (invoke) {
      invoke('save_settings', { form: state.form, scale: state.scale })
        .catch(function () {});
    } else {
      try {
        localStorage.setItem('meeqat-settings',
          JSON.stringify({ form: state.form, scale: state.scale }));
      } catch (e) { /* dev path only */ }
    }
  }

  function setPanelMessage(msg) { el['panel-message'].textContent = msg || ''; }

  function openPanel() {
    el['panel-current-label'].textContent = state.locationLabel;
    setPanelMessage(params.get('msg') === 'offline'
      ? 'محتاج نت أول مرة للموقع ده' : ''); // dev screenshot state
    el.panel.hidden = false;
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
      setPanelMessage(err === 'offline'
        ? 'محتاج نت أول مرة للموقع ده'
        : err === 'not_found' || err === 'invalid_location'
          ? 'مش لاقي الموقع ده، اتأكد من الاسم'
          : 'حصلت مشكلة مؤقتة، جرّب تاني');
      return false;
    }).then(function (ok) { setSyncing(false); return ok; });
  }

  function wireEvents() {
    el['btn-form'].addEventListener('click', function () {
      applyForm(state.form === 'wide' ? 'compact' : 'wide', true);
    });
    el['btn-location'].addEventListener('click', openPanel);
    [el['input-city'], el['input-country']].forEach(function (input) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') el['btn-search'].click();
      });
    });
    el['btn-panel-close'].addEventListener('click', closePanel);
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

    // Drag anywhere on the widget face (not on controls / panel inputs).
    el.widget.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      if (e.target.closest('button, input, .panel, .grip')) return;
      if (tauri && tauri.window) {
        tauri.window.getCurrentWindow().startDragging().catch(function () {});
      }
    });
    // Corner grip: drag adjusts scale (RTL: grip at bottom-left, dragging
    // left/down grows). Window size follows via resizeToScale.
    el.grip.addEventListener('mousedown', function (e) {
      e.preventDefault();
      var startX = e.clientX, startY = e.clientY, startScale = state.scale;
      var move = function (ev) {
        applyScale(startScale + ((startX - ev.clientX) + (ev.clientY - startY)) / 400);
        resizeToScale();
      };
      var up = function () {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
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
    if (params.get('form')) state.form = params.get('form');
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
          if (!params.get('form')) state.form = result.form || 'wide';
          if (!params.get('scale')) state.scale = result.scale || 1;
        })
        .catch(function () { state.days = L.fallbackDays(now()); });
    } else {
      // DEV-ONLY plain-browser path: embedded fallback + localStorage.
      try {
        var saved = JSON.parse(localStorage.getItem('meeqat-settings') || '{}');
        if (!params.get('form') && saved.form) state.form = saved.form;
        if (!params.get('scale') && saved.scale) state.scale = saved.scale;
      } catch (e) { /* ignore */ }
      state.days = L.fallbackDays(now());
      ready = Promise.resolve();
    }
    if (tauri && tauri.event) {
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
      applyForm(state.form, true); // reconcile window size with form x scale
      render();
      if (params.get('panel') === '1') openPanel();
      setInterval(render, 1000); // countdown ticks every second, always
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
