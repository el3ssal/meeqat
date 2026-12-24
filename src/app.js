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
  // Round 12 suspect: a synchronous throw from the bridge
  // must surface as a rejection, never as an exception
  // escaping a click/flush handler (which once could lock
  // backupBusy forever). Wrap invoke itself so every call
  // site inherits this.
  if (invoke) {
    var rawInvoke = invoke;
    invoke = function (command, args) {
      try { return Promise.resolve(rawInvoke(command, args)); }
      catch (err) { return Promise.reject(err); }
    };
  }
  // Timeout race with L.promiseWithTimeout semantics
  // (late settlement handled, never unhandled; timeout
  // rejects with code 'timeout'), implemented here so
  // every bounded wait in this file — shell read, import
  // probe, adhan play — shares one timer path.
  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        var err = new Error('timeout');
        err.code = 'timeout';
        reject(err);
      }, ms);
      Promise.resolve(promise).then(function (value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      }, function (err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
    });
  }
  var params = invoke ? new URLSearchParams() : new URLSearchParams(location.search); // dev params, browser only

  var state = {
    days: null,            // { 'YYYY-MM-DD': {fajr,...} }
    daysIdentity: null,    // place/method state.days belongs to
    locationLabel: 'بنها، مصر',
    timezone: 'Africa/Cairo',
    // Round 13 suspect: an explicit empty zone from Rust is
    // provisional/unknown. state.timezone then holds the
    // DEVICE zone (so now()/tracking stay consistent), but
    // the location must not pose as fully known: identity
    // carries no zone while this is set, so cached days
    // stamped with a real/device zone never merge as current
    // for a place whose zone is not actually known.
    timezoneUnknown: false,
    latitude: 30.4668, longitude: 31.1848, method: 5,
    // 'city' | 'coords' once a payload proves it; decides
    // whether the Aladhan placeholder pair could be the
    // user's own fix (coords) or is fake meta (city/none).
    locationKind: null,
    scale: 1,
    // Real autostart/tray state from Rust (dev path: local defaults).
    shell: { autostart: true, tray_visible: true, autostart_error: null, tray_error: null,
      reminder_enabled: false, asr_school: 0,
      adhan_enabled: true,
      adhan_prayers: { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true },
      adhan_volume: 0.8, prayer_notification_enabled: true, dst_mode: 'auto',
      calc_method: null, language: 'ar',
      offsets: { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 },
      hijri_adjust: 0, muezzin: 'default', theme: 'dark',
      settings_theme: 'dark', font_scale: 1,
      ramadan_mode: 'auto', ramadan_reminder: false, high_lat_rule: 'angle',
      shortcut_toggle: 'Ctrl+Alt+M', shortcut_stop: 'Ctrl+Alt+S',
      shortcut_error: null, update_auto_check: true, version: '0.1.0', tracking_enabled: false,
      tracking: {}, monitor_name: null,
      import_applied_count: null }
  };

  var el = {};
  ['widget', 'wide', 'wide-next-name', 'wide-countdown',
   'col-right', 'col-left', 'count-main', 'count-sec', 'btn-location',
   'grip', 'context-menu', 'menu-stop-adhan', 'hijri-date', 'pill-label',
   'tracking-row', 'menu-error', 'widget-message',
   'widget-error'].forEach(function (id) { el[id] = document.getElementById(id); });


  // Load guards: until Rust shell state arrives, the defaults above
  // are NOT the user's settings — no adhan/reminder/update-check and
  // no settings write may use them. stateLoaded guards scale saves
  // until load_state returns the saved scale.
  var shellLoaded = !invoke;
  var stateLoaded = !invoke;
  // Location-known gate (round 15, important 1), SEPARATE
  // from stateLoaded: the initial load_state timeout/failure
  // flips stateLoaded so intervals, the update check and
  // scale saves recover, but the days on screen are still
  // the Benha fallback defaults above. Adhan/reminder must
  // never fire on those — outside Benha that sounds the
  // wrong place's adhan and claim_adhan/reminder_last in
  // Rust burn the real prayer's dedupe for the day. They
  // run only after the first SUCCESSFUL load_state applied
  // (refreshState/init below), or a valid coordinate PAIR
  // arrives on a shell or times-updated payload
  // (applyShell/applyLoadResult). Round 16 suspect,
  // defensive: a label alone, half a coordinate pair, an
  // out-of-range coordinate or a bare timezone never opens
  // it — mixed with the Benha defaults still on screen,
  // any of those would sound a place that is neither.
  // The applied-load_state path is unchanged: Rust's own
  // payload (label always, coordinates a pair or null)
  // opens it on success exactly as before.
  var locationKnown = !invoke;
  function validCoordinatePair(latitude, longitude) {
    return typeof latitude === 'number' && isFinite(latitude)
      && latitude >= -90 && latitude <= 90
      && typeof longitude === 'number' && isFinite(longitude)
      && longitude >= -180 && longitude <= 180;
  }
  // Aladhan placeholder meta pair (settings.js
  // isPlaceholderCoords, cache.rs is_placeholder_coords):
  // on anything but a proven coords identity it is no
  // position at all and must never reach the local
  // engine, where it would win over the correct cached
  // city days. Defence in depth — Rust cleans/heals it
  // before any payload is built.
  function isPlaceholderPair(latitude, longitude) {
    return !!(S && S.isPlaceholderCoords
      && S.isPlaceholderCoords(latitude, longitude));
  }
  var lastInstant = null;

  function now() {
    var devNow = params.get('now'); // dev-only deterministic screenshots
    if (devNow && /^\d{2}:\d{2}:\d{2}$/.test(devNow)) {
      var p = devNow.split(':').map(Number);
      var d = new Date();
      d.setHours(p[0], p[1], p[2], 0);
      lastInstant = null;
      return d;
    }
    lastInstant = new Date();
    return L.zonedNow(lastInstant, state.timezone);
  }
  // True-elapsed-time options for logic countdowns (DST transitions
  // count the repeated/skipped hour correctly). Null in dev shots.
  function instantOpts() {
    if (!lastInstant || params.get('now')) return null;
    return { timeZone: state.timezone, instant: lastInstant };
  }

  // Cached days with the DST override applied. Display, countdown,
  // reminder and adhan ALL read through here, so manual DST on/off
  // moves everything together, immediately, with no refetch.
  // Local astronomical engine is PRIMARY: with coordinates known it
  // computes today/tomorrow offline for any date; internet cache is
  // verification/refresh + fallback when coords are unknown.
  // Identity of the location/method the widget currently claims.
  // Cached/fallback days whose identity differs must never be
  // shown as current (polar offline: honest dashes instead).
  // Round 14 suspect: hijri_adjust is part of the cache
  // identity (app-side field on the identity object;
  // logic.js locationIdentity does not carry it). With
  // method 4 (Umm Al-Qura) a cached day's Isha interval
  // (±120/90 around Ramadan) was computed under the
  // adjustment in force when Rust served it; after the
  // user flips the adjustment at a Ramadan boundary, that
  // cache must not keep filling unknown polar events
  // under the old interval. Full local days are computed
  // live with the current adjustment and are unaffected.
  function normalizedHijriAdjust(v) {
    return (v === 1 || v === -1) ? v : 0;
  }
  function currentIdentity() {
    var id = L.locationIdentity(state.latitude, state.longitude,
      state.timezoneUnknown ? null : state.timezone,
      state.locationLabel,
      state.shell.calc_method === null ? state.method
        : state.shell.calc_method,
      state.shell.asr_school, state.shell.high_lat_rule);
    id.hijri_adjust = normalizedHijriAdjust(state.shell.hijri_adjust);
    return id;
  }
  // True while state.days was stamped before the first
  // shell snapshot arrived, so its hijri_adjust stamp is
  // the built-in default, not the saved one Rust served
  // the days under. The first shell snapshot adopts its
  // (saved) adjustment into the stamp; a later flip is a
  // real identity change and refuses the held cache.
  var daysIdentityHijriProvisional = false;
  function setFallbackDays() {
    state.days = L.fallbackDays(now());
    state.daysIdentity = currentIdentity();
    daysIdentityHijriProvisional = false;
  }
  var localCache = { key: null, days: null };
  function localDays() {
    // Round-10 small 6: a latitude without a longitude is a
    // missing location, never Greenwich — lng null used to
    // coerce to 0 in the calc and show another place's times.
    if (!C || state.latitude === null || state.latitude === undefined
        || state.longitude === null || state.longitude === undefined) {
      return null;
    }
    var n = now();
    var method = state.shell.calc_method === null ? state.method : state.shell.calc_method;
    var key = [L.dateKey(n), state.latitude, state.longitude, method,
      state.shell.asr_school, state.shell.high_lat_rule, state.timezone,
      state.shell.hijri_adjust].join('|');
    if (localCache.key === key) return localCache.days;
    var days = {};
    [-1, 0, 1, 2].forEach(function (off) {
      var d = L.addDays(n, off);
      // Offset in effect on that civil date (local noon), so a DST
      // transition tomorrow already computes tomorrow correctly.
      // Invalid zone -> device offset (consistent with zonedNow),
      // never a silent UTC+2 Benha default.
      var noonMs = L.wallToInstantMs(L.dateKey(d), 720, state.timezone);
      var tzMin = L.tzOffsetOrDevice(new Date(noonMs), state.timezone);
      var day = C.calcDay({ lat: state.latitude, lng: state.longitude,
        date: d, tzOffsetMinutes: tzMin,
        methodId: method, asrSchool: state.shell.asr_school,
        highLatRule: state.shell.high_lat_rule,
        // Umm Al-Qura Isha is Maghrib+120 in Ramadan (actual Hijri
        // month with the user's adjustment, per date).
        ramadan: L.hijriMonth(d, state.shell.hijri_adjust) === 9 });
      // Keep every KNOWN event of a partial polar day (round
      // 13, medium 1): known Maghrib/Isha/Dhuhr/sunrise carry
      // countdown/adhan/reminder/Ramadan; unknown Asr dashes.
      var usable = L.usableLocalDay(day);
      if (usable) days[L.dateKey(d)] = usable;
    });
    localCache = { key: key, days: Object.keys(days).length ? days : null };
    return localCache.days;
  }
  function effectiveDays() {
    // Local calculation first; cached/fallback days only when
    // they belong to this same place/method. When the local
    // calculation is entirely invalid for the current location
    // (polar day/night) and no same-place cache exists, this is
    // null and the widget dashes — never another place's times.
    var identity = currentIdentity();
    // Hijri identity (round 14 suspect): held cache stamped
    // under another adjustment never merges, even when
    // place/method/school/rule all match. A provisional
    // stamp (before the first shell snapshot) is adopted
    // by that snapshot, so it does not refuse here.
    var cacheDays = state.days;
    var cacheIdentity = state.daysIdentity;
    if (cacheDays && cacheIdentity && !daysIdentityHijriProvisional
        && normalizedHijriAdjust(cacheIdentity.hijri_adjust)
          !== identity.hijri_adjust) {
      cacheDays = null;
      cacheIdentity = null;
    }
    var base = L.selectEffectiveDays(localDays(), cacheDays,
      cacheIdentity, identity);
    // Per-date DST shift (tomorrow gets tomorrow's offset) and
    // within-day offsets (crossing midnight keeps the prayer in its
    // own day; dayMinutes unwraps it for countdown/adhan).
    var days = L.applyDstShift(base, state.timezone, state.shell.dst_mode);
    return L.applyOffsetsWithinDay(days, state.shell.offsets);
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
      // Not aria-hidden decoration (round-5 small): the Hijri
      // date is real content, labelled in the UI language.
      el['hijri-date'].removeAttribute('aria-hidden');
      el['hijri-date'].setAttribute('aria-label',
        t('hijriDate') + ': ' + hijriCache.text);
    }
    el['hijri-date'].textContent = hijriCache.text;
    var daysNow = effectiveDays();
    var st = L.computeState(daysNow, now(), instantOpts());
    if (!st) {
      // No upcoming KNOWN prayer: countdown/name dash, and
      // stale coral must never look current (audit M12).
      // Today's KNOWN row times still show (round 13,
      // medium 1) — a partial polar day whose known events
      // have all passed is not a day of dashes; only the
      // unknown events dash. effectiveDays is identity-
      // filtered, so these are never another place's times.
      // Round 14 medium 3(b): a KNOWN Ramadan target (suhoor
      // after a known, past Maghrib with Isha unknown) still
      // counts down even when computeState has no upcoming
      // known prayer — dashes only when Ramadan has no
      // allowed target either. ramadanState's own gate keeps
      // tomorrow from jumping over an unknown evening.
      var rsOnly = null;
      if (L.isRamadan(now(), state.shell.ramadan_mode,
        state.shell.hijri_adjust)) {
        rsOnly = L.ramadanState(daysNow, now(), instantOpts());
      }
      var todayKnown = (daysNow && daysNow[L.dateKey(now())]) || {};
      if (rsOnly) {
        el['wide-next-name'].textContent =
          prayerName(rsOnly.kind === 'iftar' ? 'maghrib' : 'fajr');
        el['pill-label'].textContent = t(rsOnly.kind);
        var partsOnly = L.splitCountdown(rsOnly.secondsLeft);
        el['count-main'].textContent = partsOnly.main;
        el['count-sec'].textContent = ':' + partsOnly.seconds;
      } else {
        el['count-main'].textContent = '--:--';
        el['count-sec'].textContent = ':--';
        el['wide-next-name'].textContent = '—';
        // The pill label must not keep a Ramadan iftar/suhoor
        // caption above dashes.
        el['pill-label'].textContent = t('untilAdhan');
      }
      document.querySelectorAll('.row').forEach(function (row) {
        row.querySelector('.time').textContent =
          L.format12h(todayKnown[row.dataset.key]);
        row.classList.toggle('next', !!rsOnly &&
          rsOnly.dateKey === L.dateKey(now()) &&
          row.dataset.key === rsOnly.prayer);
      });
      return;
    }
    var name = prayerName(st.nextKey);
    var secondsLeft = st.secondsLeft;
    // Round 12 small: coral follows the COUNTDOWN target.
    // Ramadan retargets the pill to iftar (Maghrib) / suhoor
    // end (Fajr), which is often not the next prayer — the
    // coral row must name the time actually counting down.
    var targetKey = st.nextKey;
    var targetDateKey = st.nextDateKey;
    el['pill-label'].textContent = t('untilAdhan');
    var rs = null;
    if (L.isRamadan(now(), state.shell.ramadan_mode, state.shell.hijri_adjust)) {
      rs = L.ramadanState(daysNow, now(), instantOpts());
      if (rs) {
        name = prayerName(rs.kind === 'iftar' ? 'maghrib' : 'fajr');
        el['pill-label'].textContent = t(rs.kind);
        secondsLeft = rs.secondsLeft;
        targetKey = rs.prayer || targetKey;
        targetDateKey = rs.dateKey || targetDateKey;
      }
    }
    el['wide-next-name'].textContent = name;
    var parts = L.splitCountdown(secondsLeft);
    el['count-main'].textContent = parts.main;
    el['count-sec'].textContent = ':' + parts.seconds;
    document.querySelectorAll('.row').forEach(function (row) {
      var key = row.dataset.key;
      row.querySelector('.time').textContent = L.format12h(st.today[key]);
      // Coral only when the countdown target is the time shown in
      // this row: after midnight the target can be yesterday's
      // Maghrib/Isha (today's row shows tonight's, a different
      // time), and after Isha it is tomorrow's Fajr.
      var targetIsToday = rs && rs.dateKey
        ? targetDateKey === L.dateKey(now())
        : st.nextDateKey === L.dateKey(now());
      row.classList.toggle('next', key === targetKey && targetIsToday);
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

  // Local scale-change guard (round-5 #2): an external scale
  // must not stomp a grip drag / Ctrl+wheel / its debounce+save,
  // and the default scale is never persisted before Rust has
  // actually sent the saved one (a failed load_state used to
  // save scale=1 over the user's size). Dev path: localStorage
  // is the store, so the scale counts as known there.
  var scaleGuard = L.createScaleChangeGuard({ known: !invoke });
  // Shell ordering (round-6 #2): shell snapshots get the same
  // treatment as state payloads. Rust stamps ShellState with
  // `generation` from the SAME counter as StatePayload, taken
  // with the snapshot; a shell snapshot older than the last
  // applied one is dropped whole, so it cannot stomp tracking /
  // language / scale. Absent generation (older Rust) falls back
  // to a local sequence issued when each shell-producing invoke
  // starts. The guards are separate from the state payload's:
  // a newer load_state must not drop a shell snapshot carrying
  // fields load_state does not have — only the SCALE is ordered
  // across both paths (lastScaleGeneration below).
  var shellSeqGuard = L.createSequenceGuard();
  var shellGenerationGuard = L.createGenerationGuard();
  var lastScaleGeneration = null;
  // Ok(false) suppression (round-6 small): Rust suppressed a
  // reminder/notification (disabled/deduped there). The local
  // dedupe stays unstamped so enabling inside the minute still
  // sends, but the gate stops a send_* invoke every second;
  // applyShell resets it, so a settings change re-arms at once.
  var reminderGate = L.createSuppressionGate();
  var prayerNotifyGate = L.createSuppressionGate();
  // Round-8 #1: versions of the fields a deferred import retry
  // may write (tracking mark, autostart, tray). A shell payload
  // that changes the same field, or a newer local toggle of it,
  // bumps the version; the retry then cancels before re-sending
  // its stale absolute value over the newer change.
  var fieldGuard = L.createFieldChangeGuard();
  // Round-10 medium 3: fields with a change in flight that
  // may still retry after an import refusal, keyed by field
  // key, with the pre-click baseline and the optimistic
  // value. A shell payload carrying the BASELINE value is
  // not proof of a newer change: it is exactly what a
  // pre-import snapshot echoing back looks like (broadcast
  // during the import dialog), and bumping the guard for it
  // cancelled the retry even when the import was then
  // cancelled and the mark was simply lost. Such a shell
  // marks the pending retry `suspect` instead (see
  // invokeWithImportRetry for how the retry then tells a
  // pre-import echo from an applied import). The shell
  // value still shows meanwhile; a surviving retry
  // re-applies the optimistic value when it lands.
  var pendingFieldRetries = {};
  // Round-11 medium 2: WHY a field last changed. A deferred
  // retry cancelled because the user's own newer click on
  // the same field superseded it (and that click owns the
  // outcome — its success lands the user's intent, its
  // failure shows its own message) must cancel SILENTLY;
  // a retry cancelled by a shell payload (applied import /
  // Settings change) must cancel VISIBLY. The guard alone
  // cannot tell them apart, so every bump records its
  // cause with a monotonic sequence, and a local success
  // records itself too (it can land after a shell bump yet
  // still be the final word on the field).
  var fieldChangeSeq = 0;
  var fieldLastChange = {}; // fieldKey -> {seq, cause}
  function noteFieldChange(key, cause) {
    fieldLastChange[key] = { seq: ++fieldChangeSeq, cause: cause };
  }
  function bumpField(key, cause) {
    fieldGuard.bump(key);
    noteFieldChange(key, cause);
  }
  // Widget-originated changes (tracking mark, autostart/tray
  // toggle, scale save) notify like settings saves do
  // (round-6 #1): Rust broadcasts settings-changed to BOTH
  // windows, so an open Settings window re-reads instead of
  // stomping the widget's change with its stale copy. This
  // window hears its own echo too — a harmless re-read; the
  // external scale it brings back is never re-saved (below),
  // so no loop. Missing command (older Rust) is ignored.
  function notifySettingsChanged() {
    if (invoke) invoke('notify_settings_changed').catch(function () {});
  }
  var gripActive = false;
  var scaleSavePending = false;
  var scaleSaveGen = 0;
  // Round 14, medium 5: an import probe is itself a real
  // scale write (save_settings with the scale captured at
  // probe start). While one is in flight the scale counts
  // as locally pending — an external scale cannot stomp
  // mid-probe — and persistSettings defers a resize save
  // until the probe settles, so the probe's pre-resize
  // size can never land AFTER the user's newer size and
  // silently revert it in Rust. Round 15, medium 3: the
  // counter is held until the probe invoke ACTUALLY
  // settles in Rust, not until its 10 s verdict timeout —
  // the timeout only bounds the probe's answer ('unknown'),
  // never the serialization, or a late-landing probe write
  // would stomp the resize save the timeout released.
  // Round 16 suspect: a probe invoke that NEVER settles
  // must not hold that serialization (or the external-
  // scale guard) for the process lifetime either. Each
  // probe record expires after PROBE_SERIALIZE_BOUND_MS
  // and persistSettings defers at most
  // PROBE_WAIT_MAX_DEFERS reschedules (~15 s at 400 ms)
  // for one resize generation; past the bound the resize
  // save writes the current size anyway, and when the
  // probe finally settles with a landed write whose scale
  // differs from the current one, the current size is
  // re-saved after it — so the round-15 end state (the
  // newer size is the last write in Rust) still holds,
  // without the unbounded silent wait.
  var probeInFlight = 0;
  var probeRecords = []; // [{scale, expired, releasedPast, timer}]
  // Round-17 suspect: a resize save already ISSUED
  // (its write may already have executed in Rust)
  // whose settlement reaches JS only AFTER a landed
  // probe's handler ran. The probe handler then sees
  // scaleSavePending still set and used to skip the
  // re-save, assuming the pending save would land
  // after the probe — but if that save executed
  // BEFORE the probe's write, the probe's stale size
  // stayed last in Rust until a later save.
  // scaleSaveInFlight counts issued-but-unsettled
  // persistSettings saves; a probe landing with a
  // different scale while one is in flight records
  // its scale in probeLandedPastSaveScale, and that
  // save's success re-saves the current size once if
  // the two still differ. A save not yet issued
  // (debouncing/deferred) needs no flag: it executes
  // after the probe write by construction, so the
  // round-16 no-extra-save order is preserved.
  var scaleSaveInFlight = 0;
  var probeLandedPastSaveScale = null;
  var PROBE_SERIALIZE_BOUND_MS = 15000;
  var PROBE_WAIT_MAX_DEFERS = 38;
  var probeWaitGen = -1;
  var probeWaitDefers = 0;
  function probeBlocking() {
    return probeRecords.some(function (record) {
      return !record.expired && !record.releasedPast;
    });
  }
  function refreshScalePending() {
    scaleGuard.setLocalPending(gripActive || scaleSavePending
      || probeBlocking());
  }
  function clearScaleSavePending(gen) {
    if (gen !== scaleSaveGen) return; // a newer local change owns it
    scaleSavePending = false;
    refreshScalePending();
  }
  // Round-8 #3: abandon a pending scale save entirely (import
  // refusal, or an external scale superseding a failed retry):
  // timers cleared, generation invalidated so a late settle of
  // the abandoned save cannot clear a newer save's guard, and
  // the pending guard released so the imported/external scale
  // applies to content + frame instead of being dropped.
  function cancelScaleSave() {
    clearTimeout(persistTimer);
    clearTimeout(scaleRetryTimer);
    scaleRetryTimer = null;
    scaleSaveAttempts = 0;
    scaleSaveGen++;
    scaleSavePending = false;
    // The superseding import/external scale owns the
    // end state; a landed probe's re-save flag must
    // not write the pre-supersede size back after it.
    probeLandedPastSaveScale = null;
    refreshScalePending();
  }

  var persistTimer = null;
  var scaleRetryTimer = null;
  var scaleSaveAttempts = 0;
  // Round-9 small 4: a scale save that keeps failing (full
  // disk) retries with backoff for a transient fault, but not
  // forever and not silently: after this many failed attempts
  // (~4 minutes of backoff) it gives up, releases the pending
  // guard, and says so in the menu line, instead of invoking
  // every minute for the process lifetime while the size
  // quietly reverts on restart.
  var SCALE_SAVE_MAX_ATTEMPTS = 8;
  var scaleSaveFailedShown = false;
  // Round-12 contract: applied-import counter captured at
  // the local resize, sent as expectedImportCount with the
  // debounced scale save. An import applying during the
  // debounce then refuses the save atomically in Rust
  // instead of being stomped by the pre-import size.
  var scaleImportCount = null;
  // Round-10 medium 1: sticky widget failure messages. A
  // tracking/toggle/scale failure used to be written only
  // into #menu-error inside the CLOSED context menu, and
  // opening the menu re-read shell state and erased it
  // before it could be read. Now failures are sticky state
  // (an i18n key + the precise operation it belongs to):
  // renderShell re-writes them on every re-render instead
  // of erasing them, and the oldest unread one also shows
  // on the widget face (#widget-message, outside the menu)
  // until the user clicks it away or that same operation
  // later succeeds. Round-11 medium 1: this is a QUEUE,
  // not one slot — a newer failure never stomps an unread
  // one, and sources are precise (per prayer+date for
  // tracking, autostart and tray separately), so a sibling
  // operation succeeding never clears an unread failure.
  // The face keeps its exact approved shape (one pill,
  // oldest first; clicking it reveals the next), while the
  // menu line lists every queued message. No timer: a
  // message the user has not seen yet must not expire
  // unread; click / its own operation succeeding are the
  // documented ways an entry goes away.
  var stickyMessages = []; // [{key, source}] in arrival order
  function clearScaleSaveFailedMessage() {
    clearStickyMessage('scaleSaveFailed');
    if (!scaleSaveFailedShown) return;
    scaleSaveFailedShown = false;
    renderShell();
  }
  function giveUpScaleSave(gen, err) {
    console.warn('meeqat: scale save failed, giving up', err);
    clearTimeout(scaleRetryTimer);
    scaleRetryTimer = null;
    // Bounded like the save itself: the failure is
    // already surfaced, and a stale probe flag must
    // not re-save on some later unrelated success.
    probeLandedPastSaveScale = null;
    if (gen !== undefined) clearScaleSavePending(gen);
    scaleSaveFailedShown = true;
    showStickyMessage('scaleSaveFailed', 'scale');
  }
  // local=true only for the user's own resize (grip/wheel):
  // those mark the scale pending until the debounced save
  // settles, so an external scale landing mid-gesture is
  // dropped instead of snapping the widget back (and then
  // being saved in its snapped-back form). A NON-local scale
  // (arrived from Rust, or the startup reconcile) is NEVER
  // re-saved (round-6 #2): re-saving a scale that arrived from
  // Rust could write an older snapshot's size back over a
  // just-imported one, and it must not clear a pending local
  // save's timer either.
  // Grip slider value for assistive tech (round 14 small):
  // kept in sync on EVERY scale change — first load, grip
  // drag, Ctrl+wheel, keyboard, external/imported scale —
  // not only after keyboard use. applyScale is the single
  // scale funnel; direct assignments at startup are
  // followed by applyScale(state.scale) in init.
  function syncGripAria() {
    if (el.grip) {
      el.grip.setAttribute('aria-valuenow',
        String(Math.round(state.scale * 100)));
    }
  }
  function applyScale(scale, local) {
    state.scale = Math.min(2.5, Math.max(0.35, scale));
    document.documentElement.style.setProperty('--scale', String(state.scale));
    syncGripAria();
    if (!local) return;
    scaleImportCount = knownImportCount();
    // A fresh resize supersedes the old give-up notice.
    clearScaleSaveFailedMessage();
    scaleGuard.noteLocalChange();
    scaleSavePending = true;
    refreshScalePending();
    scaleSaveAttempts = 0;
    clearTimeout(persistTimer);
    clearTimeout(scaleRetryTimer);
    scaleRetryTimer = null;
    var gen = ++scaleSaveGen;
    persistTimer = setTimeout(function () { persistSettings(gen); }, 400);
  }
  // Grip and Ctrl+wheel change scale; window size follows base x scale.
  function resizeToScale() { resizeWindow(); }
  // Scale arriving from Rust (load_state / times-updated payload, or
  // a shell payload carrying it — e.g. after a settings import
  // changed it): apply to the content (--scale) AND the frame live,
  // instead of the frame resizing while the content kept the old
  // scale until restart. Absent/non-numeric scale keeps ours.
  // Dropped while a local resize is pending (round-5 #2): the
  // user's hand wins; the next external payload after the save
  // settles applies normally.
  // Scale ordering across BOTH payload paths (round-6 #2):
  // a scale from a snapshot older than the last scale-bearing
  // snapshot (e.g. a shell reply created before an import,
  // delivered after the import's state payload) is dropped,
  // not applied — and applyScale never re-saves it either.
  // Absent generation (older Rust) applies as before.
  function noteScaleGeneration(generation) {
    if (typeof generation !== 'number' || !isFinite(generation)) {
      return true;
    }
    if (lastScaleGeneration !== null
        && generation < lastScaleGeneration) return false;
    lastScaleGeneration = generation;
    return true;
  }
  // Verdict of the last applyExternalScale call (round 15
  // suspect): true only when the payload scale actually
  // landed — applied, or already equal to the current
  // scale. Absent/non-numeric scale and a guard-dropped
  // scale leave it false, so a re-read caller comparing
  // state.scale against its intent never compares the
  // still-local value against itself and calls a lost
  // resize satisfied. Read synchronously by
  // applyLoadResult right after its call.
  var externalScaleApplied = false;
  function applyExternalScale(scale) {
    externalScaleApplied = false;
    if (typeof scale !== 'number' || !isFinite(scale)) return;
    scaleGuard.markKnown();
    if (!scaleGuard.acceptExternal()) {
      // Round-8 #3: a scale save that already FAILED and is
      // only waiting out its retry backoff must not block (and
      // then stomp) a newer external scale — e.g. an import
      // that landed after an IO failure. The external scale
      // supersedes the retry. A grip drag in progress and a
      // not-yet-attempted debounce keep the round-5 rule:
      // the user's hand / fresh choice wins.
      if (gripActive || !scaleSavePending || scaleSaveAttempts === 0) {
        return;
      }
      cancelScaleSave();
    }
    if (Math.abs(scale - state.scale) <= 0.001) {
      // Rust's scale already IS the current scale: landed.
      externalScaleApplied = true;
      return;
    }
    applyScale(scale);
    externalScaleApplied = true;
    resizeWindow();
    // Round 12 small: an open context menu must refit the
    // externally resized widget (import / Settings scale),
    // clamped against the predicted new size like Ctrl+wheel
    // — the Rust frame resize lands after this handler.
    repositionContextMenu(state.scale);
  }

  function persistSettings(gen) {
    // Round 14, medium 5: never write a resize save while
    // an import probe's scale write is in flight — the
    // probe captured the pre-resize size, and whichever
    // write lands last wins in Rust. Defer until the
    // probe invoke actually settles (round 15, medium 3:
    // its verdict timeout does not release this) so the
    // user's newer size lands after the probe, never
    // under it. Round 16 suspect: the deferral is BOUNDED
    // (PROBE_WAIT_MAX_DEFERS reschedules, and each probe
    // record itself expires) — a probe invoke that never
    // settles no longer reschedules this save every 400 ms
    // forever with scaleSavePending stuck. Past the bound
    // the save below writes the current size; the probe's
    // late settlement then re-saves the current size if
    // its landed write differs (probeImportStillRunning),
    // so the newer size still ends as Rust's last write.
    if (invoke && probeBlocking()) {
      if (gen !== undefined && gen !== scaleSaveGen) return;
      if (probeWaitGen !== gen) {
        probeWaitGen = gen;
        probeWaitDefers = 0;
      }
      if (probeWaitDefers < PROBE_WAIT_MAX_DEFERS) {
        probeWaitDefers++;
        clearTimeout(persistTimer);
        persistTimer = setTimeout(function () {
          persistSettings(gen);
        }, 400);
        return;
      }
      // Bound reached: fall through and save now.
    }
    // Never write before the saved state arrived: the default scale
    // would overwrite the user's saved scale (load race).
    // A local resize before load_state settles keeps its
    // pending guard and retries once stateLoaded flips
    // (success or failure); a non-local persist is dropped.
    if (invoke && !stateLoaded && gen !== undefined
        && gen === scaleSaveGen && scaleSavePending) {
      clearTimeout(persistTimer);
      persistTimer = setTimeout(function () { persistSettings(gen); }, 400);
    }
    if (invoke && !stateLoaded) return;
    // Round-5 #2: no scale ever arrived from Rust and the user
    // never chose one locally (failed load_state at startup):
    // persisting now would save the built-in default over the
    // user's stored size. Refuse, and release the pending guard.
    if (invoke && !scaleGuard.canPersist()) {
      if (gen !== undefined) clearScaleSavePending(gen);
      return;
    }
    if (invoke) {
      if (scaleImportCount === null) {
        // Counter unknown at the resize (round 13, medium
        // 4): never adopt the counter a refresh reveals
        // afterwards — an import applying between the
        // resize and the refresh snapshot would make Rust
        // accept the pre-import size under the new counter
        // and stomp that import. Refresh once to learn the
        // counter for the NEXT resize, cancel this save,
        // re-read so Rust's scale applies, and fail
        // visibly (scaleSaveFailed: resize again) unless
        // Rust's scale already IS the intended one. A
        // failed re-read is not satisfaction.
        var intendedUnknown = state.scale;
        return refreshShell().then(function () {
          if (gen !== undefined && gen !== scaleSaveGen) return;
          cancelScaleSave();
          return refreshShell().then(function () {
            return refreshState().then(function (stateOk) {
              // Only the scale-bearing load_state re-read
              // can prove Rust's scale already is intended.
              if (stateOk
                  && Math.abs(state.scale - intendedUnknown) <= 0.001) {
                clearStickyOnSuccess('scale');
              } else {
                scaleSaveFailedShown = true;
                showStickyMessage('scaleSaveFailed', 'scale');
              }
            });
          });
        });
      }
      // Rust preserves autostart/tray fields on this save (cache.rs).
      // A FAILED save keeps the pending guard and retries with
      // backoff (round-6 small): releasing the guard silently
      // let the next external scale stomp the user's unsaved
      // size and lost the resize without a trace. The retry
      // saves the CURRENT scale, and a newer local resize
      // (higher gen) supersedes it.
      var intendedScale = state.scale;
      // A save actually issued past a still-in-flight probe
      // (only reachable past the round-16 bound) releases
      // that probe's guard hold; its late landed write is
      // answered by the re-save in probeImportStillRunning.
      // The deferral budget resets with the issued save, so
      // a later save sequence gets its own bound.
      if (probeInFlight > 0) {
        probeRecords.forEach(function (record) {
          record.releasedPast = true;
        });
        refreshScalePending();
      }
      probeWaitGen = -1;
      probeWaitDefers = 0;
      var saveInvoke = invoke('save_settings',
        { scale: intendedScale,
          expectedImportCount: scaleImportCount });
      // Round-17 suspect: count this save as issued
      // until it settles, so a probe landing in the
      // meantime knows its re-save cannot be skipped
      // on the assumption this save lands after it
      // (see probeLandedPastSaveScale above). The
      // decrement is registered before the handlers
      // below, so it runs first on either settlement.
      scaleSaveInFlight++;
      var saveSettled = function () { scaleSaveInFlight--; };
      saveInvoke.then(saveSettled, saveSettled);
      return saveInvoke
        .then(function () {
          scaleSaveAttempts = 0;
          clearTimeout(scaleRetryTimer);
          scaleRetryTimer = null;
          clearScaleSaveFailedMessage();
          clearStickyOnSuccess('scale');
          if (gen !== undefined) clearScaleSavePending(gen);
          notifySettingsChanged();
          // A probe landed past this save with a
          // different scale (round-17 suspect): this
          // save may have executed in Rust BEFORE the
          // probe's write, so re-save the current size
          // once — cleared first, so the re-save's own
          // success cannot loop. A stale generation's
          // success leaves the flag for the newer
          // pending save; equal scales need no re-save.
          if (probeLandedPastSaveScale !== null
              && (gen === undefined
                  || gen === scaleSaveGen)) {
            var probeScale = probeLandedPastSaveScale;
            probeLandedPastSaveScale = null;
            if (Math.abs(state.scale - probeScale) > 0.001) {
              persistSettings(scaleSaveGen);
            }
          }
        })
        .catch(function (err) {
          if (gen !== undefined && gen !== scaleSaveGen) return;
          if (isSupersededError(err)) {
            // An import applied after the resize and Rust
            // refused atomically (round-12 contract):
            // cancel, re-read so the imported scale applies
            // to content + frame, and say so — unless the
            // imported scale IS the intended one, which is
            // satisfaction, not supersede.
            console.warn('meeqat: scale save superseded by import', err);
            cancelScaleSave();
            // Satisfaction only on a re-read that actually
            // landed (round 13, medium 3): if both re-reads
            // fail, state.scale is still the intended local
            // size and must not read as the import landing
            // on it.
            refreshShell().then(function () {
              return refreshState();
            }).then(function (reread) {
              if (reread
                  && Math.abs(state.scale - intendedScale) <= 0.001) {
                clearStickyOnSuccess('scale');
              } else {
                showStickyMessage('widgetChangeSuperseded', 'scale');
              }
            }, function () {
              showStickyMessage('widgetChangeSuperseded', 'scale');
            });
            return;
          }
          if (errorCodeIs(err, 'import_in_progress')) {
            // Round-8 #3: never retry this one. Rust refused
            // the save because an import is applying its own
            // scale; retrying after the import would write the
            // pre-import local scale over the imported one
            // (content and frame split). Cancel, release the
            // pending guard, and re-read shell + state so the
            // imported scale applies to both; say so in the
            // menu line instead of snapping back silently.
            console.warn('meeqat: scale save refused during import', err);
            cancelScaleSave();
            refreshShell().then(function () { return refreshState(); })
              .then(function () {
                showStickyMessage('importInProgress', 'scale');
              }, function () {
                showStickyMessage('importInProgress', 'scale');
              });
            return;
          }
          // Bounded retry (round-9 small 4): this failure is
          // attempt scaleSaveAttempts + 1; at the limit, give
          // up visibly instead of retrying forever.
          if (scaleSaveAttempts + 1 >= SCALE_SAVE_MAX_ATTEMPTS) {
            giveUpScaleSave(gen, err);
            return;
          }
          console.warn('meeqat: scale save failed, retrying', err);
          clearTimeout(scaleRetryTimer);
          scaleRetryTimer = setTimeout(function () {
            scaleRetryTimer = null;
            persistSettings(gen);
          }, L.retryDelayMs(scaleSaveAttempts++));
        });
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
          settings_theme: state.shell.settings_theme,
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
        scaleSaveAttempts = 0;
        clearTimeout(scaleRetryTimer);
        scaleRetryTimer = null;
        clearScaleSaveFailedMessage();
        if (gen !== undefined) clearScaleSavePending(gen);
      } catch (e) {
        // Dev path only, same rule: a failed save stays pending
        // and retries (bounded, round-9 small 4) instead of
        // silently releasing the guard.
        if (gen !== undefined && gen !== scaleSaveGen) return;
        if (scaleSaveAttempts + 1 >= SCALE_SAVE_MAX_ATTEMPTS) {
          giveUpScaleSave(gen, e);
          return;
        }
        console.warn('meeqat: settings save failed, retrying', e);
        clearTimeout(scaleRetryTimer);
        scaleRetryTimer = setTimeout(function () {
          scaleRetryTimer = null;
          persistSettings(gen);
        }, L.retryDelayMs(scaleSaveAttempts++));
      }
    }
  }

  // ---- Shell state: autostart + tray (context menu checkmarks) ----
  // Sticky failure message (round-10 medium 1, see the state
  // declaration above): show/clear only change the sticky
  // state; renderShell paints it into BOTH the menu line and
  // the visible widget-face line, so refreshShell/renderShell
  // (menu open, settings-changed broadcast, language change)
  // re-write it in the current language instead of erasing
  // it before it is read.
  function showStickyMessage(key, source) {
    source = source || null;
    // Same operation failing the same way again is the same
    // unread entry, not a second copy; a different key from
    // the same source queues behind it instead of stomping
    // it (round-11 medium 1).
    for (var i = 0; i < stickyMessages.length; i++) {
      if (stickyMessages[i].key === key
          && stickyMessages[i].source === source) {
        renderShell();
        return;
      }
    }
    stickyMessages.push({ key: key, source: source });
    renderShell();
  }
  // Remove every entry matching the given key and/or source
  // (either may be null = any). Removing the scale give-up
  // entry also clears its legacy menu flag, so dismissing
  // it on the face clears the menu line too (round-11
  // medium 1) instead of the flag re-showing it there.
  function removeStickyMessages(key, source) {
    var kept = [];
    var removed = false;
    stickyMessages.forEach(function (entry) {
      if ((!key || entry.key === key)
          && (!source || entry.source === source)) {
        removed = true;
        if (entry.key === 'scaleSaveFailed') {
          scaleSaveFailedShown = false;
        }
      } else {
        kept.push(entry);
      }
    });
    if (!removed) return false;
    stickyMessages = kept;
    renderShell();
    return true;
  }
  // Clear only the messages named (key) and/or owned by the
  // operation that just succeeded (source), so e.g. an
  // autostart success never erases an unread tray or
  // tracking failure, and one prayer's success never
  // erases another prayer's unread failure.
  function clearStickyMessage(key, source) {
    removeStickyMessages(key || null, source || null);
  }
  // Round 12 small: a later success of the same source
  // answers only its own generic save failure ("could not
  // save, try again" — the retry worked). It must not bulk-
  // clear unread notices from that source: a superseded
  // change, an import refusal, a disabled/full tracking
  // record each describe a change that was LOST, and a
  // newer change succeeding does not un-lose it. Those stay
  // until the user dismisses them on the face.
  var SUCCESS_ANSWERED_KEYS = ['trackingSaveFailed',
    'tempProblem', 'scaleSaveFailed'];
  function clearStickyOnSuccess(source) {
    var kept = [];
    var removed = false;
    stickyMessages.forEach(function (entry) {
      if (entry.source === source
          && SUCCESS_ANSWERED_KEYS.indexOf(entry.key) >= 0) {
        removed = true;
        if (entry.key === 'scaleSaveFailed') {
          scaleSaveFailedShown = false;
        }
      } else {
        kept.push(entry);
      }
    });
    if (!removed) return;
    stickyMessages = kept;
    renderShell();
  }
  // Round 12 small: autostart/tray shell errors arrive as
  // raw OS text. Show a translated framing per field and
  // bidi-isolate the raw detail (FSI…PDI) so an English
  // path/error inside an Arabic line cannot reorder the
  // sentence around it.
  function shellErrorLine(key, raw) {
    return t(key) + ': \u2068' + raw + '\u2069';
  }
  // The user's click/keyboard activation on the face pill
  // dismisses ONLY the entry it shows (the oldest); the
  // next unread entry then takes its place.
  function dismissStickyMessage() {
    if (!stickyMessages.length) return;
    var shown = stickyMessages[0];
    stickyMessages = stickyMessages.slice(1);
    if (shown.key === 'scaleSaveFailed') {
      scaleSaveFailedShown = false;
    }
    renderShell();
  }
  function renderShell() {
    document.querySelectorAll('[data-check]').forEach(function (span) {
      span.textContent = state.shell[span.dataset.check] ? '✓' : '';
    });
    // Round 13 small (a11y): the autostart/tray context
    // toggles expose their state to assistive tech, not
    // only as a visual checkmark. Shape unchanged.
    document.querySelectorAll('button[data-action]').forEach(function (btn) {
      if (btn.dataset.action === 'autostart') {
        btn.setAttribute('aria-pressed',
          state.shell.autostart ? 'true' : 'false');
      } else if (btn.dataset.action === 'tray') {
        btn.setAttribute('aria-pressed',
          state.shell.tray_visible ? 'true' : 'false');
      }
    });
    // Round-11 medium 1: the menu line hides nothing behind
    // anything else. Every unread sticky failure is listed
    // (arrival order), then the autostart and tray shell
    // errors as separate lines (both, not whichever came
    // first), then the update message. Round-9 small 4's
    // scale give-up flag is listed only when its sticky
    // entry is not already there, so it never duplicates —
    // and dismissing that entry clears the flag with it.
    var lines = stickyMessages.map(function (entry) {
      return t(entry.key);
    });
    if (state.shell.autostart_error) {
      lines.push(shellErrorLine('autostartFailed',
        state.shell.autostart_error));
    }
    if (state.shell.tray_error) {
      lines.push(shellErrorLine('trayFailed', state.shell.tray_error));
    }
    if (typeof updateMessage !== 'undefined' && updateMessage) {
      lines.push(updateMessage);
    }
    if (scaleSaveFailedShown && !stickyMessages.some(function (entry) {
      return entry.key === 'scaleSaveFailed';
    })) {
      lines.push(t('scaleSaveFailed'));
    }
    el['menu-error'].textContent = lines.join('\n');
    // Visible channel outside the (usually closed) menu:
    // the oldest unread entry, same pill shape as before.
    // Guarded: older markup without the element still gets
    // the sticky menu lines above.
    var face = el['widget-message'];
    if (face) {
      var shown = stickyMessages.length ? stickyMessages[0] : null;
      // Hiding the pill while it holds keyboard focus must
      // not drop focus to nowhere (round-11 small 7): hand
      // it to the settings gear, its neighbour.
      var faceHadFocus = document.activeElement === face;
      face.textContent = shown ? t(shown.key) : '';
      face.hidden = !shown;
      if (!shown && faceHadFocus && el['btn-location']) {
        el['btn-location'].focus();
      }
    }
    // The menu line growing/shrinking while the menu is open
    // must not push its last items off the widget
    // (round-10 small 3).
    repositionContextMenu();
  }
  // Returns false when the snapshot was dropped as stale
  // (round-6 #2): generation is authoritative when Rust sends
  // it, the local sequence orders payloads without it.
  function applyShell(payload, seq, opts) {
    var hasGeneration = payload
      && typeof payload.generation === 'number'
      && isFinite(payload.generation);
    if (hasGeneration) {
      if (!shellGenerationGuard.accept(payload.generation)) return false;
      if (seq !== undefined) shellSeqGuard.accept(seq);
    } else if (seq !== undefined && !shellSeqGuard.accept(seq)) {
      return false;
    }
    var n = S.normalizeSettings(payload || {});
    // hijri_adjust mirror (round-6 small): exactly ±1 stays,
    // anything else is 0 — settings.js normalizeSettings and
    // Rust cache.rs parse_settings/clean now agree on this.
    var hijriAdjust = n.hijri_adjust;
    var prevShell = state.shell;
    state.shell = {
      autostart: n.autostart, tray_visible: n.tray_visible,
      autostart_error: n.autostart_error, tray_error: n.tray_error,
      reminder_enabled: n.reminder_enabled, asr_school: n.asr_school,
      adhan_enabled: n.adhan_enabled, adhan_prayers: n.adhan_prayers,
      adhan_volume: n.adhan_volume,
      prayer_notification_enabled: n.prayer_notification_enabled,
      dst_mode: n.dst_mode, calc_method: n.calc_method,
      language: n.language, offsets: n.offsets,
      hijri_adjust: hijriAdjust, muezzin: n.muezzin,
      theme: n.theme, settings_theme: n.settings_theme,
      font_scale: n.font_scale,
      ramadan_mode: n.ramadan_mode, ramadan_reminder: n.ramadan_reminder,
      high_lat_rule: n.high_lat_rule, shortcut_toggle: n.shortcut_toggle,
      shortcut_stop: n.shortcut_stop, shortcut_error: n.shortcut_error,
      update_auto_check: n.update_auto_check,
      version: n.version || state.shell.version,
      tracking_enabled: n.tracking_enabled,
      // An array is not a tracking map (normalizeSettings passes
      // it through): never let it pose as one here.
      tracking: Array.isArray(n.tracking) ? {} : n.tracking,
      monitor_name: n.monitor_name,
      import_applied_count: n.import_applied_count
    };
    // Round-8 #1: a shell snapshot that CHANGES a field a
    // deferred import retry may write supersedes that retry
    // (the newer change — e.g. unmarking in Settings after the
    // import — must not be stomped by the retry's stale
    // absolute value). The direct response to this window's
    // own toggle is exempt for its own field: it confirms the
    // local change, it does not supersede a newer one.
    // First shell snapshot adopts the saved hijri_adjust
    // into a provisional cache stamp (round 14 suspect):
    // Rust served those days under the saved adjustment,
    // which this snapshot now reveals. Only the FIRST
    // snapshot may do this — shellLoaded flips below, so
    // a later user flip stays an identity mismatch.
    if (!shellLoaded && daysIdentityHijriProvisional
        && state.daysIdentity) {
      state.daysIdentity.hijri_adjust =
        normalizedHijriAdjust(state.shell.hijri_adjust);
      daysIdentityHijriProvisional = false;
    }
    var localField = opts && opts.localFieldKey;
    // Round-10 medium 3: a payload value equal to the
    // pre-click baseline of a pending retry is a suspect
    // echo, not a newer change — no guard bump. Any other
    // change (including the same baseline value when no
    // retry is pending, or this window's own command
    // response) bumps exactly as before.
    function noteFieldShellValue(key, payloadValue) {
      var pending = pendingFieldRetries[key];
      if (!pending || localField === key) return false;
      // Round 12 medium 1, other face: the applied import
      // (or a Settings change) landed exactly on the user's
      // intent. That satisfies the pending change — it must
      // not cancel as a false superseded, and its retry
      // must not re-send (the expected-count contract would
      // refuse it). No guard bump; the retry resolves as
      // satisfied. A baseline echo can never look like this:
      // baseline and optimistic always differ (a flip).
      if (payloadValue === pending.optimistic
          && payloadValue !== pending.baseline) {
        pending.satisfied = true;
        pending.suspect = false;
        return true;
      }
      // Counter moved since the click: this baseline value
      // IS the applied import, not an echo — bump normally
      // so the retry cancels visibly (round-11 contract).
      if (typeof pending.importCountAtClick === 'number'
          && typeof state.shell.import_applied_count === 'number'
          && state.shell.import_applied_count
            !== pending.importCountAtClick) return false;
      if (payloadValue === pending.baseline
          && payloadValue !== pending.optimistic) {
        pending.suspect = true;
        return true;
      }
      return false;
    }
    if (!noteFieldShellValue('autostart', state.shell.autostart)
        && prevShell.autostart !== state.shell.autostart
        && localField !== 'autostart') bumpField('autostart', 'shell');
    if (!noteFieldShellValue('tray', state.shell.tray_visible)
        && prevShell.tray_visible !== state.shell.tray_visible
        && localField !== 'tray') bumpField('tray', 'shell');
    if (prevShell.tracking_enabled !== state.shell.tracking_enabled) {
      bumpField('tracking-enabled', 'shell');
    }
    var trackingDates = {};
    Object.keys(prevShell.tracking || {}).forEach(function (dk) {
      trackingDates[dk] = true;
    });
    Object.keys(state.shell.tracking || {}).forEach(function (dk) {
      trackingDates[dk] = true;
    });
    Object.keys(trackingDates).forEach(function (dk) {
      var prevDay = (prevShell.tracking || {})[dk] || {};
      var nextDay = (state.shell.tracking || {})[dk] || {};
      L.PRAYERS.forEach(function (prayer) {
        var key = 'tracking:' + dk + ':' + prayer;
        if (noteFieldShellValue(key, nextDay[prayer] === true)) {
          // Suspect echo (round-10 medium 3): no guard bump;
          // the retry probe decides echo vs applied import.
        } else if ((prevDay[prayer] === true)
            !== (nextDay[prayer] === true)
            && localField !== key) {
          bumpField(key, 'shell');
        }
      });
    });
    // Defensive: a shell payload that carries location/scale (newer
    // Rust contract) applies immediately; absent fields keep ours.
    // An explicit null coordinate clears the stale half of
    // the pair (round-10 small 6): latitude present with
    // longitude null is a missing location, and keeping the
    // old longitude would compute a place that is neither.
    if (payload && Object.prototype.hasOwnProperty.call(payload, 'latitude')) {
      state.latitude = n.latitude;
    } else if (n.latitude !== null && n.latitude !== undefined) {
      state.latitude = n.latitude;
    }
    if (payload && Object.prototype.hasOwnProperty.call(payload, 'longitude')) {
      state.longitude = n.longitude;
    } else if (n.longitude !== null && n.longitude !== undefined) {
      state.longitude = n.longitude;
    }
    if (n.timezone) {
      state.timezone = n.timezone;
      state.timezoneUnknown = false;
    } else if (payload && payload.timezone === '') {
      // Explicit empty zone = provisional/unknown: device zone,
      // exactly as applyLoadResult decides, so the tracking day
      // never differs between payload paths (round-6 small).
      // The place is not thereby fully known (round 13
      // suspect): identity carries no zone meanwhile.
      state.timezoneUnknown = true;
      try {
        state.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
          || state.timezone;
      } catch (e) { /* keep current */ }
    }
    if (n.location_label) state.locationLabel = n.location_label;
    if (n.location_kind) state.locationKind = n.location_kind;
    // Half-pair completion guard: normalizeSettings drops
    // a placeholder PAIR in the payload, but a lone half
    // (latitude only) can complete the fake pair against
    // the half already in state. Clear both halves; the
    // label/timezone above stay.
    if (state.locationKind !== 'coords'
        && isPlaceholderPair(state.latitude, state.longitude)) {
      state.latitude = null;
      state.longitude = null;
    }
    // A real location on the shell payload (round 15,
    // important 1; tightened round 16 suspect): only a
    // valid coordinate PAIR proves the place here — a
    // label alone, half a pair or a bare timezone never
    // does (round 13 suspect, same rule as Settings'
    // absorbLocation). An ordinary shell snapshot carries
    // none of these and leaves the gate shut until
    // load_state succeeds.
    if (validCoordinatePair(n.latitude, n.longitude)) {
      locationKnown = true;
    }
    if (payload && noteScaleGeneration(payload.generation)) {
      applyExternalScale(payload.scale);
    }
    shellLoaded = true;
    // A fresh shell snapshot may have enabled a reminder /
    // notification Rust just suppressed: re-arm both gates so
    // the next tick can send inside the same minute.
    reminderGate.reset();
    prayerNotifyGate.reset();
    renderTracking();
    applyLanguage();
    if (adhanAudio) adhanAudio.volume = n.adhan_volume;
    render(); // DST mode may have changed the displayed times
    renderShell();
    return true;
  }

  function todayTracking() {
    return state.shell.tracking[L.dateKey(now())]
      || { fajr: false, dhuhr: false, asr: false, maghrib: false, isha: false };
  }
  function renderTracking() {
    var on = state.shell.tracking_enabled;
    var rowEl = el['tracking-row'];
    rowEl.hidden = !on;
    // Inline display beats the stylesheet's .tracking-row{display:flex}
    // (which overrides [hidden]); cleared again when tracking is on,
    // so the approved look is untouched.
    rowEl.style.display = on ? '' : 'none';
    if (!on) {
      // Round-8 small: disabling tracking while a prayer button
      // holds keyboard focus must not drop focus to nowhere —
      // hand it to the settings gear, the row's neighbour.
      var hadFocus = false;
      rowEl.querySelectorAll('[data-tracking-prayer]').forEach(function (b) {
        if (document.activeElement === b) hadFocus = true;
      });
      rowEl.textContent = '';
      if (hadFocus && el['btn-location']) el['btn-location'].focus();
      return;
    }
    var today = todayTracking();
    var row = el['tracking-row'];
    // Rebuilding must not steal keyboard focus (round-7 small,
    // same contract as Settings): remember which prayer button
    // had it and refocus its replacement.
    var focusedKey = null;
    row.querySelectorAll('[data-tracking-prayer]').forEach(function (b) {
      if (document.activeElement === b) {
        focusedKey = b.dataset.trackingPrayer;
      }
    });
    row.textContent = '';
    L.PRAYERS.forEach(function (key) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = today[key] ? 'done' : '';
      b.dataset.trackingPrayer = key;
      // Toggle state for assistive tech (round 13 small),
      // not only the ✓/○ glyph. Shape unchanged.
      b.setAttribute('aria-pressed', today[key] ? 'true' : 'false');
      b.textContent = (today[key] ? '✓ ' : '○ ') + prayerName(key);
      b.addEventListener('click', function () { toggleTracking(key); });
      row.appendChild(b);
      if (key === focusedKey) b.focus();
    });
  }
  // Widget changes during a Settings import (round-7 #6): Rust
  // refuses them with import_in_progress while the import runs.
  // That refusal is never silent here: the SAME change retries a
  // bounded number of times (the file dialog may stay open a
  // while), and only then fails visibly in the menu line with a
  // shell re-read, so an optimistic mark never just vanishes.
  // Any other error is not retried.
  var IMPORT_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15000];
  function errorCodeIs(err, code) {
    return typeof err === 'string'
      && (err === code || err.indexOf(code + ':') === 0);
  }
  // Round-8 #1: the retry carries an absolute value captured
  // at click time. Before every re-send it re-checks the
  // field's version: a newer change to the same field (shell
  // payload changing it, or a newer local toggle) cancels the
  // retry with 'superseded_by_newer_change' instead of
  // stomping that newer change — e.g. unmarking Fajr in
  // Settings after the import, before the retry fires.
  // Round-10 medium 3: is an import still holding the slot?
  // A same-scale save_settings is refused with
  // import_in_progress exactly while an import runs and
  // writes the scale already on screen otherwise, so it
  // probes the slot without sending the pending field's
  // absolute value. Only probed when the scale is known and
  // no local resize is pending, so the probe can never save
  // a default/stale scale over an imported one.
  // Round-11 small 1: the answer is tri-state. 'unknown'
  // (probe could not run, or failed for a non-import
  // reason such as IO) is NOT proof an import applied, so
  // it must not cancel the retry as "superseded" — that
  // message would be a lie. The retry re-probes within
  // its bound and then fails with its caller's ordinary
  // save-failed message. The probe is still a real write
  // that broadcasts to both windows, but the applied-import
  // counter Rust keeps internally is now exposed on the
  // shell payload (import_applied_count, coordinator
  // contract fix): a cancelled import (counter unchanged
  // since the click, slot free) is distinguishable from
  // an applied one (counter moved), so the pending change
  // lands after a cancel instead of cancelling visibly.
  // Round-12 contract with the Rust batch: the tracking /
  // autostart / tray / scale commands REQUIRE
  // expectedImportCount (u64) and refuse with a superseded
  // error when it differs from the current applied-import
  // counter, atomically in Rust. Every invoke of those
  // commands below therefore always sends a number: the
  // counter known from shell at click/save start, refreshed
  // via get_shell_state first when unknown — and when it
  // still cannot be known, the operation stays pending
  // (suspect) and retries within its bound instead of
  // writing blind.
  function knownImportCount() {
    return state.shell
      && typeof state.shell.import_applied_count === 'number'
      ? state.shell.import_applied_count : null;
  }
  // A synchronous throw from the bridge must behave exactly
  // like a rejection, never escape a click handler and
  // strand pending state.
  // Superseded refusal names in the existing code: the
  // probe's 'import_applied', the settings import's
  // 'import_superseded', and the plain 'superseded'.
  function isSupersededError(err) {
    return errorCodeIs(err, 'import_applied')
      || errorCodeIs(err, 'import_superseded')
      || errorCodeIs(err, 'superseded');
  }
  function pendingFieldValue(pending) {
    if (!pending) return undefined;
    if (pending.fieldKey === 'autostart') return state.shell.autostart;
    if (pending.fieldKey === 'tray') return state.shell.tray_visible;
    var m = /^tracking:(\d{4}-\d{2}-\d{2}):([a-z]+)$/
      .exec(pending.fieldKey);
    if (m) {
      var day = (state.shell.tracking || {})[m[1]] || {};
      return day[m[2]] === true;
    }
    return undefined;
  }
  function probeImportStillRunning(pending) {
    if (!invoke || !stateLoaded || !scaleGuard.canPersist()
        || gripActive || scaleSavePending) {
      return Promise.resolve('unknown');
    }
    // No click-time counter, no probe: save_settings is a
    // scale write under the same expected-count contract,
    // so probing without a number would be a blind write.
    // 'unknown' keeps the retry suspect and re-probing.
    if (!pending || typeof pending.importCountAtClick !== 'number') {
      return Promise.resolve('unknown');
    }
    // Conditional probe (round-11 review, medium gap 2):
    // Rust checks the click-time counter inside cache_lock
    // with the write, so 'free' means slot free AND no
    // import applied since the click — atomically, never
    // from a stale local shell read. 'applied' means an
    // import landed meanwhile and wins; the probe wrote
    // nothing in that case.
    var args = { scale: state.scale,
      expectedImportCount: pending.importCountAtClick };
    // Serialize against resize saves (round 14, medium 5):
    // the scale stays locally pending for the whole probe
    // and persistSettings defers until it settles, so a
    // grip/wheel resize during the probe saves AFTER it
    // instead of being stomped by its captured size. A
    // timed-out probe is 'unknown', never proof of an
    // applied import — and (round 15, medium 3) the
    // timeout releases only that verdict: probeInFlight
    // is decremented when the invoke itself settles, so
    // a probe write landing late in Rust still lands
    // BEFORE the deferred resize save, never over it.
    // Round 16 suspect: that hold is bounded — the record
    // expires after PROBE_SERIALIZE_BOUND_MS so a probe
    // that never settles cannot defer resize saves (or
    // block external scales) forever. If the bound let a
    // resize save write first and this probe's write then
    // lands late with a different scale, the current size
    // is re-saved after it below, restoring the round-15
    // end state. A rejected probe wrote nothing, and a
    // pending resize save not yet issued already lands
    // after this settlement on its own timer — neither
    // needs it. Round-17 suspect: a resize save already
    // ISSUED when this probe lands may have executed in
    // Rust before the probe's write while its settlement
    // reaches JS after this handler; skipping the re-save
    // then left the probe's stale size last in Rust. That
    // case records probeLandedPastSaveScale instead, and
    // the save's success re-saves the current size once.
    var probeRecord = { scale: args.scale, expired: false,
      releasedPast: false, timer: null };
    probeRecords.push(probeRecord);
    probeInFlight++;
    refreshScalePending();
    probeRecord.timer = setTimeout(function () {
      probeRecord.timer = null;
      probeRecord.expired = true;
      refreshScalePending();
    }, PROBE_SERIALIZE_BOUND_MS);
    var probeInvoke = invoke('save_settings', args);
    var settleProbe = function (landed) {
      return function () {
        probeInFlight--;
        clearTimeout(probeRecord.timer);
        probeRecord.timer = null;
        var at = probeRecords.indexOf(probeRecord);
        if (at !== -1) probeRecords.splice(at, 1);
        refreshScalePending();
        if (landed
            && Math.abs(state.scale - probeRecord.scale) > 0.001) {
          if (scaleSaveInFlight > 0) {
            // Issued save, settlement still to come:
            // its success re-saves the current size.
            probeLandedPastSaveScale = probeRecord.scale;
          } else if (!gripActive && !scaleSavePending) {
            probeLandedPastSaveScale = null;
            persistSettings(scaleSaveGen);
          }
          // Else the pending save is not issued yet
          // (debounce/deferral/grip): it executes
          // after this probe write, no re-save owed.
        }
      };
    };
    probeInvoke.then(settleProbe(true), settleProbe(false));
    return withTimeout(probeInvoke, 10000)
      .then(
        function () { return 'free'; },
        function (err) {
          if (errorCodeIs(err, 'import_in_progress')) return 'importing';
          if (isSupersededError(err)) return 'applied';
          return 'unknown';
        });
  }
  // Round-11 medium 2: true when the LAST word among the
  // guard keys that moved since this change started was
  // the user's own newer local click/success. Then the
  // newer local change owns the field and its outcome,
  // and this stale retry cancels silently — no false
  // widgetChangeSuperseded after the state already
  // reached the user's intent, even if a shell move
  // (tracking toggled off and back on) happened before
  // that local success. A shell-caused last move (applied
  // import, Settings change, tracking toggled off), or a
  // move with no recorded cause (pruned guard), keeps
  // the cancellation visible.
  function supersededByLocalChange(guardSnapshot, startSeq) {
    var keys = Object.keys(guardSnapshot || {});
    var moved = keys.filter(function (key) {
      return fieldGuard.snapshot([key])[key] !== guardSnapshot[key];
    });
    if (!moved.length) return false;
    var lastWord = null;
    for (var i = 0; i < moved.length; i++) {
      var last = fieldLastChange[moved[i]];
      if (!last || last.seq <= startSeq) return false;
      if (!lastWord || last.seq > lastWord.seq) lastWord = last;
    }
    return lastWord.cause === 'local';
  }
  function invokeWithImportRetry(command, args, guardSnapshot, pending) {
    if (pending) {
      // Capture the applied-import counter at click time so
      // a later free slot can tell cancel from apply, and
      // so the command itself carries it (round-12
      // contract). Null = unknown at the click: attempt()
      // refreshes shell before any write.
      pending.importCountAtClick = knownImportCount();
      pending.satisfied = false;
      pendingFieldRetries[pending.fieldKey] = pending;
    }
    // This change's own local bump already happened (the
    // toggle bumps before saving), so anything recorded
    // after this sequence is a genuinely newer change.
    var startSeq = fieldChangeSeq;
    function guardMoved() {
      return !fieldGuard.isCurrent(guardSnapshot);
    }
    function guardRejection() {
      return Promise.reject(
        supersededByLocalChange(guardSnapshot, startSeq)
          ? 'superseded_by_local_change'
          : 'superseded_by_newer_change');
    }
    function delayRetry(n) {
      return new Promise(function (resolve) {
        setTimeout(resolve, IMPORT_RETRY_DELAYS_MS[n]);
      }).then(function () { return attempt(n + 1); });
    }
    // The import landed exactly on the intent (satisfied
    // flag, or a superseded refusal whose refreshed value
    // equals the intent): resolve with the current shell
    // so the caller settles as a success — no false
    // superseded message, no re-send.
    function satisfiedResult() {
      return Object.assign({}, state.shell);
    }
    function attempt(n) {
      if (n > 0 && guardMoved()) return guardRejection();
      if (pending && pending.satisfied) {
        return Promise.resolve(satisfiedResult());
      }
      if (pending && typeof pending.importCountAtClick !== 'number') {
        // Unknown at the click (round 13, medium 4): the
        // guarding counter is the one captured BEFORE any
        // refresh, never the one a refresh reveals after
        // it — an import applying between the click and
        // the refresh snapshot would make Rust accept the
        // pre-import value under the new counter and stomp
        // that import. Refresh once (learn the counter and
        // repaint Rust's truth for the next click), resolve
        // satisfied only if the refreshed truth already IS
        // the intent, and otherwise fail visibly instead of
        // writing blind. The counter is present in every
        // current Rust payload, so this only bites a
        // defensive/older-payload path.
        pending.suspect = true;
        return refreshShell().then(function (refreshed) {
          if (guardMoved()) return guardRejection();
          if (pending.satisfied) return satisfiedResult();
          if (refreshed
              && pendingFieldValue(pending) === pending.optimistic) {
            return satisfiedResult();
          }
          throw 'import_probe_failed';
        });
      }
      if (n > 0 && pending && pending.suspect) {
        // A baseline-valued shell arrived since the click
        // (round-10 medium 3). It is either a pre-import echo
        // (import dialog still open) or the applied import /
        // a newer change in Settings — indistinguishable by
        // value or shell generation alone. The conditional
        // probe tells them apart atomically by the
        // click-time counter.
        return probeImportStillRunning(pending).then(function (probe) {
          // Round 13, medium 3: re-check the guard after the
          // wait. A newer click on this field during the
          // probe owns the outcome; this stale absolute
          // value must not be sent (or resolved satisfied
          // over the newer optimistic state) behind it.
          if (guardMoved()) return guardRejection();
          if (pending.satisfied) return satisfiedResult();
          if (probe === 'applied') {
            // An import applied since the click. If it
            // landed on the intent, that is satisfaction,
            // not supersede (round-12 medium 1); refresh
            // first so the comparison reads Rust's truth,
            // not a possibly stale local shell. A FAILED
            // re-read proves nothing (round 13, medium 3):
            // pendingFieldValue would read the optimistic
            // local value and call it satisfied while Rust
            // holds the import — that cancels visibly as
            // superseded instead of succeeding silently.
            return refreshShell().then(function (refreshed) {
              if (guardMoved()) return guardRejection();
              if (pending.satisfied) return satisfiedResult();
              if (refreshed
                  && pendingFieldValue(pending) === pending.optimistic) {
                return satisfiedResult();
              }
              throw 'superseded_by_newer_change';
            });
          }
          if (probe === 'free') {
            // Conditional probe: free = slot free AND no
            // import applied since the click (the import
            // was cancelled), so the pending change lands.
            pending.suspect = false;
            return attempt(n);
          }
          if (n >= IMPORT_RETRY_DELAYS_MS.length) {
            throw probe === 'importing'
              ? 'import_in_progress' : 'import_probe_failed';
          }
          // Round-12 medium 1: 'importing' KEEPS suspect.
          // Clearing it here was the hole: the import then
          // applied with the echo (baseline) value, no
          // shell guard bump followed, and the next retry
          // wrote over the imported value without probing.
          // Suspect survives until a conditional 'free' or
          // 'applied' verdict settles it. 'unknown' likewise.
          return delayRetry(n);
        });
      }
      var sendArgs = Object.assign({}, args);
      if (pending) {
        sendArgs.expectedImportCount = pending.importCountAtClick;
      }
      return invoke(command, sendArgs).catch(function (err) {
        if (isSupersededError(err)) {
          // Rust refused atomically: an import applied
          // after the click. Landed on the intent =
          // satisfied; anything else cancels visibly. A
          // failed re-read is not satisfaction (round 13,
          // medium 3), and a newer local click during the
          // re-read owns the outcome.
          return refreshShell().then(function (refreshed) {
            if (guardMoved()) return guardRejection();
            if (pending && pending.satisfied) {
              return satisfiedResult();
            }
            if (pending && refreshed
                && pendingFieldValue(pending) === pending.optimistic) {
              return satisfiedResult();
            }
            throw 'superseded_by_newer_change';
          });
        }
        if (!errorCodeIs(err, 'import_in_progress')
            || n >= IMPORT_RETRY_DELAYS_MS.length) throw err;
        return delayRetry(n);
      });
    }
    var result;
    try { result = attempt(0); }
    catch (err) { result = Promise.reject(err); }
    if (pending) {
      // The registry entry lives exactly as long as the
      // change may still retry; a newer toggle of the same
      // field replaces it and must not be deleted by this
      // older settle.
      var cleanup = function () {
        if (pendingFieldRetries[pending.fieldKey] === pending) {
          delete pendingFieldRetries[pending.fieldKey];
        }
      };
      result.then(cleanup, cleanup);
    }
    return result;
  }
  // Visible failure after the re-read that reverts any
  // optimistic state. Round-10 medium 1: it is a sticky
  // message (menu line + widget face), so the re-read —
  // and every later menu open / broadcast — re-writes it
  // instead of erasing it before it is read. `source` is
  // the operation that failed, so only its later success
  // (or a click) clears it.
  function showMenuMessageAfterRefresh(key, source) {
    return refreshShell().then(function () {
      showStickyMessage(key, source);
    });
  }
  // Per-prayer tracking contract (round-7 #1): a mark sends ONLY
  // that prayer — never `enabled`, never a whole day — so a mark
  // from this window and one from Settings before either re-reads
  // cannot stomp each other in Rust. Enable/disable and reset
  // are Settings-only operations (set_tracking_enabled /
  // reset_tracking there); this window only marks.
  function saveTracking(dk, prayer, value, baseline) {
    if (!invoke) { persistSettings(); renderTracking(); return; }
    var seq = shellSeqGuard.issue();
    var fieldKey = 'tracking:' + dk + ':' + prayer;
    invokeWithImportRetry('set_tracking_prayer', {
      dateKey: dk, prayer: prayer, value: value
    }, fieldGuard.snapshot([fieldKey, 'tracking-enabled']), {
      fieldKey: fieldKey,
      baseline: baseline === true, optimistic: value === true,
      suspect: false
    })
      .then(function (payload) {
        // This prayer's operation succeeded: only ITS sticky
        // failures have been answered (round-11 medium 1 —
        // another prayer's unread failure stays queued).
        noteFieldChange(fieldKey, 'local');
        clearStickyOnSuccess(fieldKey);
        if (!applyShell(payload, seq, { localFieldKey: fieldKey })) {
          refreshShell();
        }
        // Settings window must re-read tracking instead of
        // stomping this mark with its stale copy (round-6 #1).
        notifySettingsChanged();
      }).catch(function (err) {
      if (errorCodeIs(err, 'superseded_by_local_change')) {
        // Round-11 medium 2: the user's own newer click on
        // this prayer superseded this retry and owns the
        // outcome. Silent — no re-read (it could revert the
        // newer optimistic mark) and no false superseded
        // message after the state reached the user's intent.
        return;
      }
      if (errorCodeIs(err, 'superseded_by_newer_change')) {
        // Round-8 #1: a newer change to this prayer already
        // landed and is on screen; the stale retry was
        // cancelled before re-sending, so nothing is stomped.
        // Round-9 medium 1: the cancellation itself is not
        // silent — when the superseding shell was the import's
        // own snapshot, the user's mark during the import
        // vanished with no explanation. Re-read, then say so
        // in the menu line.
        showMenuMessageAfterRefresh('widgetChangeSuperseded', fieldKey);
        return;
      }
      if (errorCodeIs(err, 'tracking_disabled')) {
        // Tracking was disabled from Settings meanwhile: re-read
        // so the optimistic mark disappears with the row, and
        // NEVER re-enable it from here (round-7 #6).
        showMenuMessageAfterRefresh('trackingDisabled', fieldKey);
      } else if (errorCodeIs(err, 'tracking_record_full')) {
        showMenuMessageAfterRefresh('trackingRecordFull', fieldKey);
      } else if (errorCodeIs(err, 'import_in_progress')) {
        showMenuMessageAfterRefresh('importInProgress', fieldKey);
      } else {
        // Round-9 small 5: a generic save failure (IO) used to
        // revert the optimistic mark with no explanation —
        // autostart/tray have their error line, tracking now
        // has one too, written after the re-read. A failed
        // import probe (round-11 small 1) lands here too:
        // "could not save the mark, try again" is the truth,
        // unlike a superseded claim.
        showMenuMessageAfterRefresh('trackingSaveFailed', fieldKey);
      }
    });
  }
  function toggleTracking(key, value) {
    // Capture the civil day AND a snapshot of it at click time
    // (round-5 small): a mark made just before midnight must
    // land on that day even if the save settles after midnight,
    // and a button rendered before midnight toggles the day
    // the click actually falls in, from its current value.
    var dk = L.dateKey(now());
    if (!state.shell.tracking[dk]) {
      state.shell.tracking[dk] = { fajr: false, dhuhr: false,
        asr: false, maghrib: false, isha: false };
    }
    var baseline = state.shell.tracking[dk][key] === true;
    var next = value === undefined ? !baseline : value;
    state.shell.tracking[dk][key] = next;
    // A newer local toggle supersedes any import retry still
    // pending for this prayer (round-8 #1); saveTracking
    // snapshots the version AFTER this bump. Recorded as a
    // local change so the older retry cancels silently
    // (round-11 medium 2).
    bumpField('tracking:' + dk + ':' + key, 'local');
    renderTracking();
    saveTracking(dk, key, next, baseline);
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
    el.grip.setAttribute('aria-label', t('resize'));
    renderTracking();
    buildRows(); render(); renderShell();
    if (window.MeeqatWidgetError) window.MeeqatWidgetError.refresh();
    refreshUpdateText(); // badge/menu line follow the new language
  }

  // Re-query real state from Rust every time the menu opens, so
  // checkmarks never drift from the OS registration / tray visibility.
  // Resolves true only when Rust's shell truth was actually
  // applied (round 13, medium 3): a failed/stale re-read must
  // never let a caller read the optimistic local value and
  // call it satisfied. Callers that do not care ignore it.
  // Round 14 small: in-flight merge with a timeout, like
  // Settings. Concurrent callers share one read instead of
  // stacking invokes; a caller arriving mid-read queues
  // ONE trailing read, so its result is never a snapshot
  // requested before the change it is verifying (the
  // satisfied checks read the refreshed truth). A hung
  // read times out as false and frees the slot — the late
  // payload is discarded, never applied stale — so one
  // stuck get_shell_state cannot block every later
  // refresh for the process lifetime.
  var shellRefreshInFlight = null;
  var shellRefreshQueued = null;
  function refreshShell() {
    if (!invoke) { renderShell(); return Promise.resolve(true); }
    if (shellRefreshInFlight) {
      if (!shellRefreshQueued) {
        shellRefreshQueued = shellRefreshInFlight.then(function () {
          shellRefreshQueued = null;
          return refreshShell();
        });
      }
      return shellRefreshQueued;
    }
    var seq = shellSeqGuard.issue();
    var read = withTimeout(invoke('get_shell_state'), 10000)
      .then(function (payload) { return applyShell(payload, seq); })
      .catch(function () { return false; });
    shellRefreshInFlight = read;
    read.then(function () {
      if (shellRefreshInFlight === read) shellRefreshInFlight = null;
    });
    return read;
  }
  function toggleShell(kind) {
    if (invoke && !shellLoaded) { refreshShell(); return; }
    var command = kind === 'autostart' ? 'set_autostart' : 'set_tray_visible';
    var field = kind === 'autostart' ? 'autostart' : 'tray_visible';
    // Round-8 small: flip optimistically BEFORE sending, so a
    // fast second click (intending to flip back) captures the
    // opposite value instead of re-sending the same one while
    // the first invoke is still in flight. A failure re-reads
    // shell state below and reverts the checkmark visibly.
    var prev = state.shell[field];
    var next = !prev;
    var arg = kind === 'autostart'
      ? { enabled: next }
      : { visible: next };
    state.shell[field] = next;
    // Newer local toggle supersedes a pending import retry
    // for this field (round-8 #1); snapshot after the bump.
    // Recorded as local so the older retry cancels silently
    // (round-11 medium 2).
    bumpField(kind, 'local');
    renderShell();
    if (!invoke) { // dev path: local state only
      persistSettings();
      return;
    }
    var seq = shellSeqGuard.issue();
    var guardSnapshot = fieldGuard.snapshot([kind]);
    invokeWithImportRetry(command, arg, guardSnapshot, {
      fieldKey: kind, baseline: prev === true,
      optimistic: next === true, suspect: false
    })
      .then(function (payload) {
        // Only THIS toggle's sticky failures are answered
        // (round-11 medium 1: autostart and tray are
        // separate sources, so one succeeding never clears
        // the other's unread failure).
        noteFieldChange(kind, 'local');
        clearStickyOnSuccess(kind);
        if (!applyShell(payload, seq, { localFieldKey: kind })) {
          refreshShell();
        }
        notifySettingsChanged();
      }).catch(function (err) {
      if (errorCodeIs(err, 'superseded_by_local_change')) {
        // Round-11 medium 2: the user's own newer toggle of
        // this field superseded this retry and owns the
        // outcome. Silent, and no optimistic revert — the
        // newer toggle's state is the one on screen.
        return;
      }
      if (errorCodeIs(err, 'superseded_by_newer_change')) {
        // A newer change to this field already landed; the
        // stale retry was cancelled before re-sending, so
        // nothing is stomped. Round-9 medium 1: not silent —
        // when the superseding shell was the import's own
        // snapshot, the user's toggle during the import
        // reverted with no explanation. Re-read, then say so.
        showMenuMessageAfterRefresh('widgetChangeSuperseded', kind);
        return;
      }
      // Revert the optimistic flip locally first (unless a
      // newer toggle owns the field now), so the checkmark is
      // truthful even if the re-read below also fails.
      if (fieldGuard.isCurrent(guardSnapshot)) {
        state.shell[field] = prev;
        renderShell();
      }
      // Import still running after the bounded retries: say so
      // in the open menu instead of silently keeping the old
      // checkmark (round-7 #6).
      if (errorCodeIs(err, 'import_in_progress')) {
        showMenuMessageAfterRefresh('importInProgress', kind);
      } else {
        // Round-11 small 3: a generic toggle failure (OS
        // registration / IO, or a failed import probe) used
        // to revert the checkmark with no sticky message at
        // all — only a shell re-read, which could also
        // erase the evidence. It now sticks like every
        // other widget failure, under this toggle's own
        // source. tempProblem is the existing generic
        // try-again string; no new i18n key invented.
        showMenuMessageAfterRefresh('tempProblem', kind);
      }
    });
  }

  function closeContextMenu() { el['context-menu'].hidden = true; }
  // Round-10 small 3: the menu's anchor is remembered so its
  // position can be re-clamped when it GROWS while open (a
  // sticky failure line arriving, the stop-adhan button
  // appearing, a language change) instead of overflowing /
  // clipping its last items at the widget edge. The CSS
  // max-height + scroll remains the backstop for a menu
  // taller than the widget itself.
  var contextMenuAnchor = null;
  // scaleOverride: clamp against the size the widget is
  // ABOUT to have (880x494 base x scale) instead of the
  // current frame — used by Ctrl+wheel, whose Rust resize
  // lands after the content scale changes (round-11
  // small 4). The menu's current offset size can only
  // shrink under its CSS max-width/max-height at the
  // smaller size, so clamping with it is conservative:
  // the menu ends up inside the shrunken widget, never
  // overflowing its edge while open.
  function repositionContextMenu(scaleOverride) {
    var menu = el['context-menu'];
    if (!menu || menu.hidden || !contextMenuAnchor) return;
    var rect = el.widget.getBoundingClientRect();
    // Clamp against the size the widget has or is about
    // to have (880x494 base x scale): during an external
    // scale change the Rust frame resize lags the content,
    // and clamping to the stale frame would undo the
    // refit on the very next render (round 12 small).
    var effectiveScale = typeof scaleOverride === 'number'
      ? scaleOverride : state.scale;
    var width = 880 * effectiveScale;
    var height = 494 * effectiveScale;
    var x = Math.min(contextMenuAnchor.x - rect.left,
      width - menu.offsetWidth - 8);
    var y = Math.min(contextMenuAnchor.y - rect.top,
      height - menu.offsetHeight - 8);
    menu.style.left = Math.max(8, x) + 'px';
    menu.style.top = Math.max(8, y) + 'px';
  }
  function openContextMenu(clientX, clientY) {
    refreshShell();
    verifyUpdateBadge();
    var menu = el['context-menu'];
    menu.hidden = false;
    contextMenuAnchor = { x: clientX, y: clientY };
    repositionContextMenu();
  }



  // Ask Rust to sync a new location. On failure (offline / not found) the
  // previous location's times stay on screen — never replaced with guesses.

  // 15-minute reminder: timing from cached times + location tz
  // (now() is zoned); Rust enforces opt-in + persisted dedupe.
  var reminderSent = {};
  var reminderInFlight = {};
  // Local dedupe maps are pruned to yesterday+today (round-7
  // small): yesterday stays for after-midnight Maghrib/Isha,
  // anything older can never fire again and must not accumulate
  // for the process lifetime. Called on the minute checks and
  // at midnight rollover.
  function pruneDedupeMaps() {
    var keepFrom = L.dateKey(L.addDays(now(), -1));
    L.pruneDedupeMap(reminderSent, keepFrom);
    // Round-9 small 8: in-flight maps prune on the same rule —
    // an invoke that never settles must not leave a permanent
    // entry; a key older than yesterday can never come due
    // again, and its late settle deleting a missing key is a
    // no-op.
    L.pruneDedupeMap(reminderInFlight, keepFrom);
    // Round-8 small: suppression gates prune on the same
    // yesterday+today rule, so Infinity entries cannot pile
    // up when no shell payload arrives to reset them.
    reminderGate.prune(keepFrom);
    prayerNotifyGate.prune(keepFrom);
    // Round-9 small 8: field-guard versions for old tracking
    // dates prune too (autostart/tray/tracking-enabled stay).
    fieldGuard.prune(keepFrom);
    // Round-11 medium 2: the change-cause record prunes on
    // the same rule, so it cannot accumulate per-date keys
    // for the process lifetime either.
    Object.keys(fieldLastChange).forEach(function (key) {
      var m = /^tracking:(\d{4}-\d{2}-\d{2}):/.exec(key);
      if (m && m[1] < keepFrom) delete fieldLastChange[key];
    });
    if (typeof adhanClaimed !== 'undefined') {
      L.pruneDedupeMap(adhanClaimed, keepFrom);
      L.pruneDedupeMap(adhanNotified, keepFrom);
      L.pruneDedupeMap(adhanNotifyInFlight, keepFrom);
    }
  }
  function checkReminder() {
    // stateLoaded too (round 13, medium 2): the tick starts
    // before load_state settles, and the fallback days on
    // screen meanwhile must never remind as the real place.
    // locationKnown separately (round 15, important 1): the
    // load timeout/failure flips stateLoaded while the
    // Benha defaults are still all we have — no reminder
    // (and no reminder_last dedupe burn) until a real
    // location is known.
    if (!invoke || !shellLoaded) return;
    if (!stateLoaded || !locationKnown) return;
    pruneDedupeMaps();
    var ramadan = L.isRamadan(now(), state.shell.ramadan_mode, state.shell.hijri_adjust);
    if (!state.shell.reminder_enabled
        && !(ramadan && state.shell.ramadan_reminder)) return;
    // Loop over every candidate in the window (round-6 #5):
    // two prayers <15 minutes apart each get their reminder,
    // and a filtered/suppressed first candidate never masks
    // the second (e.g. the iftar reminder behind a nearer
    // non-Maghrib prayer when only the Ramadan reminder is on).
    var seen = {};
    for (var i = 0; i < 5; i++) {
      var opts = instantOpts() || {};
      opts.exclude = seen;
      var due = L.reminderDue(effectiveDays(), now(), opts);
      if (!due) return;
      seen[due.dedupeKey] = true;
      if (reminderSent[due.dedupeKey]
          || reminderInFlight[due.dedupeKey]) continue;
      if (!state.shell.reminder_enabled && due.prayer !== 'maghrib') continue;
      if (reminderGate.isSuppressed(due.dedupeKey)) continue;
      sendReminder(due, ramadan);
    }
  }
  function sendReminder(due, ramadan) {
    // Stamp the dedupe only after the invoke succeeds. The
    // in-flight guard keeps the 1s tick from double-sending
    // while the first invoke is still pending.
    reminderInFlight[due.dedupeKey] = true;
    invoke('send_reminder', { prayer: due.prayer, dateKey: due.dateKey,
      kind: (due.prayer === 'maghrib' && ramadan && state.shell.ramadan_reminder)
        ? 'iftar' : 'prayer' })
      .then(function (sent) {
        // Ok(false) = Rust suppressed it (disabled/deduped
        // there): do not stamp the local dedupe, so enabling
        // the reminder inside the same minute still sends
        // (round-5 small) — but gate it until the next shell
        // snapshot instead of invoking every second for the
        // whole minute (round-6 small). Undefined (older
        // Rust) stamps.
        if (sent !== false) reminderSent[due.dedupeKey] = true;
        else reminderGate.suppress(due.dedupeKey);
      })
      .catch(function () {
        // Transient failure: bounded cooldown, still inside
        // the minute, never a per-second invoke storm.
        reminderGate.suppress(due.dedupeKey, Date.now(), 5000);
      })
      .then(function () { delete reminderInFlight[due.dedupeKey]; });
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
  var adhanClaimed = {};   // prayers whose adhan started/queued this session
  var adhanNotified = {};  // prayers whose notification was sent this session
  var adhanNotifyInFlight = {}; // notification invoke still pending
  var adhanPending = null; // {prayer, dateKey, dedupeKey, startedAt, attempt}
  var adhanQueue = [];     // due while a previous adhan plays/retries
  var stopGate = L.createStopGate();
  // Round-10 small 1: which attempt currently owns the one
  // shared audio element. A play() settling late (after a
  // stop, inside its 10s timeout window) must not pause /
  // hide the UI of a NEWER adhan that has since started on
  // the same element — its claim is already stamped, so
  // cutting it would lose it silently. Owner null = nobody
  // owns it, so a late start still gets silenced.
  var adhanAttemptSeq = 0;
  var adhanElementOwner = null;
  // Round 14 suspect: the attempt whose play() most
  // recently claimed the element, and whether its play
  // timeout already fired. Playback can START after the
  // timeout rejected the attempt (autoplay settling
  // late); the 'playing' guard in ensureAdhanAudio and
  // the late-resolve guard in attemptAdhan silence such
  // a start instead of letting it ring after a stop /
  // retry decision, unless a newer attempt owns the
  // element (round-10 small 1).
  var adhanPlayGuard = null; // {attemptId, token, timedOut}
  function setAdhanUi(playing) {
    adhanPlaying = playing;
    refreshStopAdhanVisibility();
  }
  // Visible while playing OR waiting out a retry / queued
  // (round-5 small): a pending adhan the user cannot stop from
  // the menu is a trap; stopAdhan already cancels retries.
  function refreshStopAdhanVisibility() {
    el['menu-stop-adhan'].hidden = !(adhanPlaying || adhanPending
      || adhanQueue.length);
    // The stop button appearing/disappearing changes the
    // open menu's height (round-10 small 3).
    repositionContextMenu();
  }
  function stopAdhan() {
    // Bump the gate first: a play() still resolving, or a retry
    // still queued, must not sound after a fast stop (notification
    // action / Escape / click) that beat the actual playback.
    // An explicit stop silences the queue too.
    stopGate.stop();
    adhanElementOwner = null;
    adhanPending = null;
    adhanQueue = [];
    if (adhanAudio) { adhanAudio.pause(); adhanAudio.currentTime = 0; }
    setAdhanUi(false);
  }
  function adhanEnabledFor(prayer) {
    return state.shell.adhan_enabled
      && state.shell.adhan_prayers[prayer] !== false;
  }
  // A prayer that comes due while a previous adhan is playing (or
  // waiting out a retry) queues instead of being lost; it plays
  // when the current one ends. One audio element, FIFO order.
  function adhanWindowSec(item) {
    return item.windowSec || L.ADHAN_RETRY_WINDOW_SEC;
  }
  // A terminal adhan drop is never silent (round-6 small): the
  // prayer, its dedupe key and the reason go to the log, so a
  // lost adhan is diagnosable instead of just absent.
  function dropAdhan(item, reason) {
    console.warn('meeqat: adhan dropped', item.dedupeKey, reason);
  }
  function enqueueAdhan(item) {
    if (adhanPlaying || adhanPending) {
      // Queued behind a playing/retrying adhan: longer window,
      // so a retry (+120s) plus a long recording (~248s Fajr)
      // cannot expire this prayer before it reaches the front.
      item.windowSec = L.ADHAN_QUEUE_WINDOW_SEC;
      adhanQueue.push(item);
      refreshStopAdhanVisibility();
      return;
    }
    attemptAdhan(item);
  }
  function drainAdhanQueue() {
    if (adhanPlaying || adhanPending) return;
    while (adhanQueue.length) {
      var next = adhanQueue.shift();
      if (!adhanEnabledFor(next.prayer)) {
        dropAdhan(next, 'disabled while queued');
        // Release the local claim (round-7 small): re-enabling
        // inside the same prayer minute must play it, exactly
        // like enabling before it was ever queued.
        delete adhanClaimed[next.dedupeKey];
        continue;
      }
      // Expiry at drain time: a queue item that waited through a
      // device sleep of hours must not sound on wake. The plain
      // retry window is checked first; a queued item may still
      // be inside its longer queue window.
      if (L.adhanItemExpired(next.startedAt, Date.now())
          && L.adhanItemExpired(next.startedAt, Date.now(),
            adhanWindowSec(next))) {
        dropAdhan(next, 'expired in queue');
        continue;
      }
      attemptAdhan(next);
      return;
    }
    refreshStopAdhanVisibility();
  }
  function ensureAdhanAudio() {
    if (!adhanAudio) {
      adhanAudio = new Audio();
      adhanAudio.preload = 'auto';
      adhanAudio.addEventListener('ended', function () {
        adhanElementOwner = null;
        setAdhanUi(false);
        drainAdhanQueue();
      });
      adhanAudio.addEventListener('error', function () {
        if (!adhanPlaying) return; // play() rejection handles retries
        adhanElementOwner = null;
        setAdhanUi(false);
        drainAdhanQueue();
      });
      // Late start guard (round 14 suspect): playback
      // beginning after its attempt timed out, or after
      // an explicit stop, is silenced at once. A start
      // owned by the current attempt inside its window
      // is the normal path and passes; a newer attempt
      // owning the element is never paused by this.
      adhanAudio.addEventListener('playing', function () {
        var guard = adhanPlayGuard;
        if (!guard) return;
        if (adhanElementOwner !== null
            && adhanElementOwner !== guard.attemptId) return;
        if (!guard.timedOut && stopGate.isCurrent(guard.token)
            && adhanElementOwner === guard.attemptId) return;
        adhanAudio.pause();
        adhanAudio.currentTime = 0;
        if (adhanElementOwner === guard.attemptId) {
          adhanElementOwner = null;
        }
        setAdhanUi(false);
      });
    }
    return adhanAudio;
  }
  // Play first, claim AFTER playback actually starts: a rejected
  // autoplay must not burn the persisted dedupe (that lost the
  // adhan forever). If the claim then explicitly says another
  // instance already claimed this prayer, stop this one (the
  // queue behind it still drains); a claim ERROR — the persisted
  // dedupe could not be saved — never stops an adhan that already
  // started, local dedupe still prevents a replay this session.
  // A failed play schedules bounded spaced retries inside the
  // prayer window.
  function attemptAdhan(pending) {
    if (adhanPlaying) {
      pending.windowSec = L.ADHAN_QUEUE_WINDOW_SEC;
      adhanQueue.push(pending);
      return;
    }
    adhanPending = pending;
    pending.lastAttemptAt = Date.now();
    pending.retryAt = Infinity; // until a retry is actually scheduled
    refreshStopAdhanVisibility();
    var token = stopGate.token();
    var attemptId = ++adhanAttemptSeq;
    adhanElementOwner = attemptId;
    // True when a newer attempt owns the element: this
    // attempt's late settlement must touch nothing.
    var supersededByNewerAttempt = function () {
      return adhanElementOwner !== null
        && adhanElementOwner !== attemptId;
    };
    var audio = ensureAdhanAudio();
    var muezzin = I.MUEZZINS.filter(function (m) {
      return m.id === state.shell.muezzin;
    })[0] || I.MUEZZINS[0];
    audio.src = L.adhanKind(pending.prayer) === 'fajr'
      ? (muezzin.fajr || I.MUEZZINS[0].fajr) : muezzin.regular;
    audio.volume = state.shell.adhan_volume;
    var p;
    try { p = audio.play(); } catch (e) { p = Promise.reject(e); }
    var playGuard = { attemptId: attemptId, token: token,
      timedOut: false };
    adhanPlayGuard = playGuard;
    // Late start after the timeout (round 14 suspect):
    // the timeout path below already paused the element
    // and scheduled the retry, but playback beginning
    // only now would ring with no handler left. Silence
    // it — unless a newer attempt owns the element, in
    // which case this settlement touches nothing
    // (round-10 small 1). The 'playing' guard covers a
    // start whose promise settles even later/never.
    Promise.resolve(p).then(function () {
      if (!playGuard.timedOut) return;
      if (supersededByNewerAttempt()) return;
      audio.pause(); audio.currentTime = 0;
      if (adhanElementOwner === attemptId) {
        adhanElementOwner = null;
      }
      setAdhanUi(false);
    }, function () { /* rejection handled below */ });
    // A play() that never settles must not freeze the queue:
    // after the timeout it counts as a failed attempt (bounded
    // retry below) and the element is paused so a late start
    // cannot sound over the retry.
    withTimeout(p, L.ADHAN_PLAY_TIMEOUT_MS).then(function () {
      if (supersededByNewerAttempt()) return; // round-10 small 1
      if (!stopGate.isCurrent(token)) {
        adhanElementOwner = null;
        audio.pause(); audio.currentTime = 0; setAdhanUi(false);
        return;
      }
      if (L.adhanItemExpired(pending.startedAt, Date.now(),
          adhanWindowSec(pending))) {
        // play() only resolved after a long device sleep: this
        // adhan is stale and must not sound on wake.
        dropAdhan(pending, 'expired before playback started');
        adhanElementOwner = null;
        audio.pause(); audio.currentTime = 0; setAdhanUi(false);
        adhanPending = null;
        drainAdhanQueue();
        return;
      }
      setAdhanUi(true);
      adhanPending = null;
      invoke('claim_adhan', { prayer: pending.prayer, dateKey: pending.dateKey })
        .then(function (claimed) {
          // Rust verdict (round-9 medium 2): 'claimed' = this
          // playback owns the prayer, let it finish. 'already'
          // = another instance claimed it first: stop this one
          // and KEEP the local claim, so checkPrayerDue does
          // not re-queue and re-play every second — even if
          // the adhan was momentarily disabled while the
          // verdict was in flight. 'disabled' = the adhan was
          // disabled when Rust checked: stop this one and
          // RELEASE the local claim regardless of the current
          // enabled state — a re-enable that landed before
          // this verdict must still re-queue inside the prayer
          // minute (round-8 #5 covered re-enable after the
          // verdict only). Legacy boolean false (older Rust)
          // merges both refusals, so it keeps the round-8
          // rule: release only while currently disabled. Any
          // other resolved value lets playback finish.
          var refused = claimed === false || claimed === 'already'
            || claimed === 'disabled';
          if (refused && stopGate.isCurrent(token)) {
            // The local-claim release is this prayer's own
            // bookkeeping and happens regardless of who owns
            // the element now (but never after an explicit
            // stop, which must not re-queue this minute).
            if (claimed === 'disabled'
                || (claimed === false
                  && !adhanEnabledFor(pending.prayer))) {
              delete adhanClaimed[pending.dedupeKey];
            }
            // Identity too (round-10 small 1): a verdict
            // landing after this adhan ended and a newer one
            // started must not pause the newer playback.
            if (adhanElementOwner === attemptId) {
              adhanElementOwner = null;
              audio.pause(); audio.currentTime = 0; setAdhanUi(false);
              drainAdhanQueue();
            }
          }
        })
        .catch(function () {
          // Playback is real; only the persisted dedupe failed to
          // save. Never stop a started adhan for that — local
          // dedupe still prevents a replay this session.
        });
    }).catch(function (err) {
      // Mark the timeout BEFORE any late start can be
      // judged (round 14 suspect): from here a start of
      // this attempt is late and gets silenced, even if
      // a newer attempt has since taken the element (the
      // guards then leave the newer playback alone).
      if (err && err.code === 'timeout') playGuard.timedOut = true;
      // Round-10 small 1: a late rejection (incl. the play()
      // timeout) of an attempt a newer adhan has replaced
      // must not pause it or hide its stop UI.
      if (supersededByNewerAttempt()) return;
      if (adhanElementOwner === attemptId) adhanElementOwner = null;
      setAdhanUi(false);
      if (err && err.code === 'timeout') {
        audio.pause(); audio.currentTime = 0;
      }
      if (!stopGate.isCurrent(token)) return;
      scheduleAdhanRetry(pending);
    });
  }
  function scheduleAdhanRetry(pending) {
    // Spacing from the LAST attempt (round-6 small): a queued
    // item whose first attempt came minutes after its minute
    // gets real 15/30/75s spacing instead of three retries all
    // already past due. Bounded by the item's window.
    var delay = L.adhanRetryDelayMs(pending.attempt);
    pending.attempt++;
    var retryAt = (pending.lastAttemptAt || pending.startedAt)
      + (delay || 0);
    if (delay === null
        || retryAt - pending.startedAt > adhanWindowSec(pending) * 1000) {
      dropAdhan(pending, 'retries exhausted');
      adhanPending = null; // bounded; the notification stood
      drainAdhanQueue();
      refreshStopAdhanVisibility();
      return;
    }
    adhanPending = pending;
    pending.retryAt = retryAt;
    refreshStopAdhanVisibility();
  }
  function checkAdhanRetry() {
    if (!adhanPending || adhanPlaying) return;
    if (Date.now() < adhanPending.retryAt) return;
    // Expiry at execution time: the retry window was checked when
    // the retry was scheduled, but the device may have slept for
    // hours since — a stale adhan must not sound on wake.
    if (L.adhanItemExpired(adhanPending.startedAt, Date.now())
        && L.adhanItemExpired(adhanPending.startedAt, Date.now(),
          adhanWindowSec(adhanPending))) {
      dropAdhan(adhanPending, 'expired before retry');
      adhanPending = null;
      drainAdhanQueue();
      return;
    }
    if (!adhanEnabledFor(adhanPending.prayer)) {
      dropAdhan(adhanPending, 'disabled before retry');
      // Release the local claim (round-7 small): re-enabling
      // inside the same prayer minute must play it.
      delete adhanClaimed[adhanPending.dedupeKey];
      adhanPending = null;
      drainAdhanQueue();
      return;
    }
    attemptAdhan(adhanPending);
  }
  function checkPrayerDue() {
    if (!invoke || !shellLoaded) return;
    // locationKnown (round 15, important 1): after a load
    // timeout/failure stateLoaded is true on Benha fallback
    // days — no adhan, no notification, no claim_adhan
    // dedupe burn until a real location is known.
    if (!stateLoaded || !locationKnown) return;
    pruneDedupeMaps();
    checkAdhanRetry();
    // Loop: two prayers can share a minute (Dhuhr/Asr on a short
    // winter day); each is notified/queued in turn. Notification
    // and adhan dedupe are separate: enabling the adhan inside
    // the prayer minute still plays it, because the local claim
    // is only stamped when playback actually starts/queues.
    var seen = {};
    for (var i = 0; i < 5; i++) {
      var opts = instantOpts() || {};
      opts.exclude = seen;
      var due = L.prayerDue(effectiveDays(), now(), opts);
      if (!due) return;
      seen[due.dedupeKey] = true;
      var willPlay = adhanEnabledFor(due.prayer);
      if (!adhanNotified[due.dedupeKey]
          && !adhanNotifyInFlight[due.dedupeKey]
          && !prayerNotifyGate.isSuppressed(due.dedupeKey)) {
        sendPrayerNotification(due, willPlay);
      }
      if (!willPlay || adhanClaimed[due.dedupeKey]) continue;
      adhanClaimed[due.dedupeKey] = true;
      enqueueAdhan({ prayer: due.prayer, dateKey: due.dateKey,
        dedupeKey: due.dedupeKey, startedAt: Date.now(), attempt: 0 });
    }
  }
  function sendPrayerNotification(due, willPlay) {
    // Notification first (it carries the stop action); the stop
    // gate makes a stop pressed before playback starts still win.
    // Dedupe stamped only after the invoke succeeds; Ok(false)
    // gates until the next shell snapshot and a transient
    // failure cools down 5s, so neither invokes every second
    // for the whole prayer minute (round-6 small). The
    // in-flight guard prevents a double-send meanwhile. The
    // adhan claim is separate and never re-queues.
    adhanNotifyInFlight[due.dedupeKey] = true;
    invoke('send_prayer_notification', {
      prayer: due.prayer, dateKey: due.dateKey, adhanPlaying: willPlay
    }).then(function (sent) {
      if (sent !== false) adhanNotified[due.dedupeKey] = true;
      else prayerNotifyGate.suppress(due.dedupeKey);
    })
      .catch(function () {
        prayerNotifyGate.suppress(due.dedupeKey, Date.now(), 5000);
      })
      .then(function () { delete adhanNotifyInFlight[due.dedupeKey]; });
  }

  // Settings live in a separate large non-modal window (Rust
  // open_settings: centered, ~70% of the monitor, native
  // min/max/close, single instance — re-click focuses it).
  function openSettings() {
    if (!invoke) return;
    invoke('open_settings').then(function () {
      // A later success answers its own earlier failure.
      clearStickyMessage('settingsOpenFailed', 'open-settings');
    }).catch(function () {
      // Never silent: the gear doing nothing with no
      // message reads as a dead widget. Sticky pill +
      // menu line, dismissed by click or a later success.
      showStickyMessage('settingsOpenFailed', 'open-settings');
    });
  }

  // ---- Update check (auto: only after shell state is known, so
  // update_auto_check=false is honored; result is visible) ----
  var updateChecking = false;
  var updateBadge = null;
  var updateMessage = '';
  var updateVersion = null; // version the badge/message describe
  var updateNotifiedVersion = null; // one system notification per version
  // Re-render the badge text in the CURRENT language (called on
  // language change too, so it never stays in the old language).
  function refreshUpdateText() {
    if (!updateVersion) return;
    var msg = t('updateAvailable') + ' (' + updateVersion + ')';
    updateMessage = msg;
    // Through renderShell, so an unread sticky failure keeps
    // the menu line (round-10 medium 1) and the open menu
    // re-clamps if the line grows it (small 3).
    renderShell();
    el['btn-location'].title = t('settings') + ' — ' + msg;
    el['btn-location'].setAttribute('aria-label', t('settings') + ' — ' + msg);
  }
  function showUpdateAvailable(info) {
    updateVersion = info.version;
    refreshUpdateText();
    if (!updateBadge) {
      updateBadge = document.createElement('span');
      updateBadge.setAttribute('aria-hidden', 'true');
      // Small coral dot ON the gear button itself (its corner in
      // both directions), not the opposite widget corner; inline
      // style because the stylesheet is not this file's to
      // change. It appears only when an update actually exists.
      el['btn-location'].style.position = 'relative';
      updateBadge.style.cssText = 'position:absolute;top:-2px;inset-inline-end:-2px;'
        + 'width:9px;height:9px;border-radius:50%;background:#e4572e;'
        + 'pointer-events:none';
      el['btn-location'].appendChild(updateBadge);
    }
    updateBadge.hidden = false;
    // Best-effort native notification if Rust offers one; the
    // badge/menu line above is the guaranteed visible state.
    // Notify once per version: the 6-hourly re-check must not
    // re-notify the same version, a newer version notifies again.
    if (updateNotifiedVersion !== info.version) {
      invoke('notify_update_available', { version: info.version })
        .then(function (sent) {
          if (sent !== false) updateNotifiedVersion = info.version;
        })
        .catch(function () {});
    }
  }
  // A check that comes back up-to-date clears the badge/message
  // (e.g. the update was installed from Settings meanwhile). A
  // FAILED check proves nothing and leaves the badge alone.
  function clearUpdateAvailable() {
    updateMessage = '';
    updateVersion = null;
    updateNotifiedVersion = null;
    if (updateBadge) updateBadge.hidden = true;
    el['btn-location'].title = t('settings');
    el['btn-location'].setAttribute('aria-label', t('settings'));
    renderShell();
  }
  var lastUpdateCheckAt = 0;
  function checkForUpdate(force) {
    if (!invoke || !shellLoaded || updateChecking) return;
    if (!force && !state.shell.update_auto_check) return;
    updateChecking = true;
    lastUpdateCheckAt = Date.now();
    // Bounded wait (round 15 suspect): a hung check_update
    // used to leave updateChecking set for the process
    // lifetime, freezing every later 6-hourly/verify check.
    // The timeout releases the flag and the late reply is
    // ignored whole (withTimeout handles its settlement) —
    // a stale version answer must not badge, and a stale
    // up-to-date answer must not clear a newer badge. A
    // timed-out check proves nothing, like a failed one:
    // the badge is left alone. 30 s: network checks get
    // longer than the local-bridge 10 s bounds.
    withTimeout(invoke('check_update'), 30000).then(function (info) {
      if (info && info.version) showUpdateAvailable(info);
      else clearUpdateAvailable();
    }).catch(function () {}).then(function () { updateChecking = false; });
  }
  // A manual "up to date" check in Settings does not reach this
  // window, so a badge it made stale would linger until the next
  // 6-hourly auto check. When the badge is showing and the user
  // interacts (menu open / settings changed), verify it once —
  // throttled, and only while a badge exists to clear. A failed
  // verify proves nothing and leaves the badge alone.
  function verifyUpdateBadge() {
    if (!updateBadge || updateBadge.hidden) return;
    // Never force a network check the user switched off: with
    // auto-check disabled the badge simply stays until they
    // check manually in Settings.
    if (!state.shell.update_auto_check) return;
    if (Date.now() - lastUpdateCheckAt < 60000) return;
    checkForUpdate(true);
  }

  function wireEvents() {
    // Gear opens the separate settings window (location search lives
    // in its Location section).
    el['btn-location'].addEventListener('click', openSettings);
    // Activating the sticky failure pill (click, or
    // Enter/Space — it is a real button, round-11 small 7)
    // dismisses the entry it shows, revealing the next
    // unread one (round-11 medium 1). While the adhan is
    // playing/pending, activation stops the adhan instead
    // and leaves the message unread: a click anywhere on
    // the widget face stops the adhan, and the pill must
    // not be the one spot that only closes a message
    // while it keeps sounding.
    if (el['widget-message']) {
      var activateWidgetMessage = function () {
        // Round 12 small: a QUEUED-only adhan counts too —
        // activation stops it instead of only dismissing
        // the message while it waits to sound.
        if (adhanPlaying || adhanPending || adhanQueue.length) {
          stopAdhan(); return;
        }
        dismissStickyMessage();
      };
      el['widget-message'].addEventListener('click',
        activateWidgetMessage);
      // Keyboard dismissal (round 13 small): Enter/Space
      // already activate the real button natively; Escape
      // while it holds focus dismisses the same way as
      // activation (adhan playing: stops it first).
      el['widget-message'].addEventListener('keydown', function (e) {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        if (e.stopPropagation) e.stopPropagation();
        activateWidgetMessage();
      });
    }
    // Error banner (round 13 small, a11y): focusable and
    // dismissible from the keyboard, shape unchanged. The
    // banner element/text are owned by settings-error.js.
    // Dismissal calls its hide() itself (round 15 small):
    // merely hiding the element here left lastMessage and
    // the auto-hide timer alive in settings-error.js, so
    // the next language change (applyLanguage -> refresh)
    // resurrected a banner the user had dismissed. hide()
    // clears that state and hands focus to the settings
    // gear; the manual path remains only if
    // settings-error.js itself failed to load.
    if (el['widget-error']) {
      var banner = el['widget-error'];
      banner.tabIndex = 0;
      var dismissBanner = function () {
        if (window.MeeqatWidgetError
            && typeof window.MeeqatWidgetError.hide === 'function') {
          window.MeeqatWidgetError.hide();
          return;
        }
        banner.hidden = true;
        if (document.activeElement === banner
            && el['btn-location']) {
          el['btn-location'].focus();
        }
      };
      banner.addEventListener('click', dismissBanner);
      banner.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape' && e.key !== 'Enter'
            && e.key !== ' ') return;
        e.preventDefault();
        if (e.stopPropagation) e.stopPropagation();
        dismissBanner();
      });
    }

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
      if (e.target.closest('button, input, .grip, .context-menu, .widget-message, .widget-error')) return;
      if (adhanPlaying || adhanPending || adhanQueue.length) { stopAdhan(); return; } // click stops the adhan
      if (tauri && tauri.window) {
        tauri.window.getCurrentWindow().startDragging().catch(function () {});
      }
    });
    // Corner grip: drag adjusts scale. RTL grip sits bottom-left
    // (drag left/down grows); LTR grip bottom-right (drag right/down
    // grows) — direction read live from the document.
    el.grip.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      gripActive = true;
      refreshScalePending();
      var startX = e.clientX, startY = e.clientY, startScale = state.scale;
      var dir = document.documentElement.dir === 'ltr' ? 'ltr' : 'rtl';
      // Pointer capture: moves/ups keep arriving on the grip even
      // when the pointer leaves the widget mid-drag, so the drag
      // cannot stick or lose its final save.
      try { el.grip.setPointerCapture(e.pointerId); } catch (err) { /* older webview */ }
      var move = function (ev) {
        if (ev.pointerId !== e.pointerId) return;
        applyScale(startScale
          + L.gripScaleDelta(startX, startY, ev.clientX, ev.clientY, dir), true);
        resizeToScale();
      };
      var up = function (ev) {
        if (ev.pointerId !== e.pointerId) return;
        el.grip.removeEventListener('pointermove', move);
        el.grip.removeEventListener('pointerup', up);
        el.grip.removeEventListener('pointercancel', up);
        try { el.grip.releasePointerCapture(e.pointerId); } catch (err) { /* already released */ }
        gripActive = false;
        refreshScalePending();
        clearTimeout(persistTimer);
        persistSettings(scaleSaveGen); // final scale, saved once
      };
      el.grip.addEventListener('pointermove', move);
      el.grip.addEventListener('pointerup', up);
      el.grip.addEventListener('pointercancel', up);
    });
    // Keyboard alternative for the grip (round 13 a11y): arrows
    // grow/shrink by 5% through the same local-resize path as a
    // drag, so persistence and the import-count guard apply.
    el.grip.addEventListener('keydown', function (e) {
      var step = 0;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') step = 0.05;
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') step = -0.05;
      else if (e.key === 'Home') step = 1 - state.scale;
      if (!step) return;
      e.preventDefault();
      applyScale(state.scale + step, true);
      resizeToScale();
      el.grip.setAttribute('aria-valuenow',
        String(Math.round(state.scale * 100)));
    });
    // Ctrl+wheel resizes (scale), persisted.
    window.addEventListener('wheel', function (e) {
      // Vertical delta only (round-6 small): a horizontal
      // Ctrl+wheel (deltaY 0) must not shrink the widget.
      if (!e.ctrlKey || !e.deltaY) return;
      e.preventDefault();
      applyScale(state.scale + (e.deltaY < 0 ? 0.05 : -0.05), true);
      resizeToScale();
      // Round-11 small 4: an open menu must not overflow
      // the shrunken widget. The frame resize lands in
      // Rust after this handler, so re-clamp the menu
      // against the predicted new size now; later renders
      // re-clamp against the real frame as before.
      repositionContextMenu(state.scale);
    }, { passive: false });
  }

  // Sequence guard (round-4 #8): load_state requests and
  // times-updated events issue numbers at initiation; a reply
  // older than the newest applied state is dropped, so a slow
  // hourly reply cannot overwrite a newer location. Local
  // counter only — the Rust payload contract is unchanged.
  var loadGuard = L.createSequenceGuard();
  // Rust payload generation (round-5 #3): stamped at payload
  // creation, so delivery order cannot resurrect stale state.
  // Optional/compatible: payloads without it use loadGuard.
  var generationGuard = L.createGenerationGuard();
  // Apply a load_state / times-updated payload. Location fields
  // update even when days are empty (offline first run), so local
  // calculation never keeps stale coordinates/method/timezone.
  // Returns false when the payload was dropped as stale,
  // else {applied:true, scaleApplied} — scaleApplied is
  // true only when this payload's scale actually landed
  // (round 15 suspect: absent scale, or a scale dropped
  // by the generation/scale guard, is not satisfaction
  // for a re-read caller). A payload carrying a valid
  // coordinate pair also opens the locationKnown gate
  // (round 15, important 1; round 16: label alone or
  // half a pair does not); the load_state callers open
  // it on any applied success.
  function applyLoadResult(result, seq) {
    if (!result) return false;
    // Generation is authoritative creation order when present:
    // older-than-applied is dropped even if it was delivered
    // last, and a newer generation applies even if its local
    // sequence looks stale. Without it, the local sequence
    // guard orders the payload as before.
    var hasGeneration = typeof result.generation === 'number'
      && isFinite(result.generation);
    if (hasGeneration) {
      if (!generationGuard.accept(result.generation)) return false;
      if (seq !== undefined) loadGuard.accept(seq);
    } else if (seq !== undefined && !loadGuard.accept(seq)) return false;
    // Placeholder pair guard: this payload bypasses
    // normalizeSettings, so the fake Aladhan meta pair is
    // refused here — pair-level, against the EFFECTIVE
    // pair (a lone half completing it against state
    // counts too), unless a coords identity proves it is
    // the user's own fix. Label/timezone/days still apply;
    // only the coordinates read as absent, so the cached
    // city days show instead of another continent's local
    // computation.
    var resultKind = result.location_kind === 'coords'
      || result.location_kind === 'city'
      ? result.location_kind : state.locationKind;
    var effectiveLat = result.latitude !== undefined
      ? result.latitude : state.latitude;
    var effectiveLng = result.longitude !== undefined
      ? result.longitude : state.longitude;
    if (resultKind !== 'coords'
        && isPlaceholderPair(effectiveLat, effectiveLng)) {
      result = Object.assign({}, result,
        { latitude: null, longitude: null });
    }
    if (result.location_kind === 'coords'
        || result.location_kind === 'city') {
      state.locationKind = result.location_kind;
    }
    if (result.location_label) state.locationLabel = result.location_label;
    if (result.timezone) {
      state.timezone = result.timezone;
      state.timezoneUnknown = false;
    } else if (result.timezone === '') {
      // Rust sends an empty zone when the saved location's zone is
      // provisional/unknown: fall back to this device's Intl zone,
      // never keep the previous location's zone. Identity
      // carries no zone meanwhile (round 13 suspect), so the
      // cached days below — stamped with the device zone —
      // never merge as this place's known times.
      state.timezoneUnknown = true;
      try {
        state.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
          || state.timezone;
      } catch (e) { /* keep current; zonedNow/local calc stay consistent */ }
    }
    if (result.latitude !== undefined) {
      // Explicit null = this location has no coordinates (city
      // cache): clear stale coordinates so the local engine never
      // computes the previous place behind the new label. An
      // absent field (older payload) keeps ours.
      state.latitude = result.latitude;
    }
    if (result.longitude !== undefined) {
      state.longitude = result.longitude;
    }
    if (result.method !== undefined && result.method !== null) {
      state.method = result.method;
    }
    if (result.days && Object.keys(result.days).length) {
      state.days = result.days;
      // Stamp whose days these are, from the payload's own fields
      // (falling back to the just-updated state for absent ones).
      state.daysIdentity = L.locationIdentity(
        result.latitude !== undefined && result.latitude !== null
          ? result.latitude : state.latitude,
        result.longitude !== undefined && result.longitude !== null
          ? result.longitude : state.longitude,
        result.timezone || state.timezone,
        result.location_label || state.locationLabel,
        result.method !== undefined && result.method !== null
          ? result.method : state.method,
        // School/rule stamp: the payload's own when Rust sends
        // them, else the shell's current values (Rust only
        // serves non-empty days whose school/method already
        // match the settings). A later school/rule switch then
        // mismatches currentIdentity and the held days are
        // refused instead of posing as current.
        result.asr_school !== undefined && result.asr_school !== null
          ? result.asr_school : state.shell.asr_school,
        result.high_lat_rule || state.shell.high_lat_rule);
      // Hijri identity stamp (round 14 suspect): the
      // payload's own adjustment when Rust sends one, else
      // the shell's current. Before the first shell
      // snapshot that is still the default, so the stamp
      // is provisional until that snapshot adopts the
      // saved adjustment into it (applyShell).
      state.daysIdentity.hijri_adjust =
        (result.hijri_adjust === 1 || result.hijri_adjust === -1
          || result.hijri_adjust === 0)
          ? result.hijri_adjust
          : normalizedHijriAdjust(state.shell.hijri_adjust);
      daysIdentityHijriProvisional = !shellLoaded
        && !(result.hijri_adjust === 1 || result.hijri_adjust === -1
          || result.hijri_adjust === 0);
    } else if (result.source === 'offline' || result.source === 'local'
        || L.shouldClearHeldDays(result.source,
          // Strict payload identity: only fields the payload
          // itself carries. An empty 'fallback' (wrong-school/
          // method cache refused by Rust) or any empty payload
          // whose identity is incomplete clears held days, so
          // old-school/old-rule days never stay displayed as
          // current (round-4 #3).
          L.locationIdentity(
            result.latitude !== undefined ? result.latitude : null,
            result.longitude !== undefined ? result.longitude : null,
            result.timezone || null,
            result.location_label || null,
            result.method !== undefined && result.method !== null
              ? result.method : null,
            result.asr_school !== undefined && result.asr_school !== null
              ? result.asr_school : null,
            result.high_lat_rule || null),
          state.daysIdentity)) {
      // Empty days: the current location/settings have no usable
      // cache. Any days still held belong to another
      // place/method/school/rule (or the Benha fallback) and
      // must not be shown as current — clear them so a polar
      // location dashes honestly instead of counting down to
      // another place's prayers.
      state.days = null;
      state.daysIdentity = null;
      daysIdentityHijriProvisional = false;
    }
    // A real location riding this payload opens the
    // adhan/reminder gate (round 15, important 1;
    // tightened round 16 suspect): only a valid
    // coordinate PAIR does — a label alone, half a pair
    // or a bare timezone never does. The load_state
    // callers still open it on any applied success
    // (refreshState/init), so Rust's label-plus-null-
    // coordinates city payload keeps its legitimate
    // opening through that path, not through this one.
    // A stale payload never reaches here — the guards
    // above returned false whole.
    if (validCoordinatePair(result.latitude, result.longitude)) {
      locationKnown = true;
    }
    // Imported scale (or any Rust-side scale change riding this
    // payload) applies live to content + frame, not at restart.
    var scaleApplied = false;
    if (noteScaleGeneration(result.generation)) {
      applyExternalScale(result.scale);
      scaleApplied = externalScaleApplied;
    }
    localCache.key = null;
    render();
    return { applied: true, scaleApplied: scaleApplied };
  }
  // load_state failure retry (round-6 #11): short growing
  // backoff, one chain only, reset on any success. A failed
  // startup load used to leave the widget at the default size
  // silently until the hourly refresh; now it recovers in
  // seconds when Rust answers again.
  var loadRetryTimer = null;
  var loadRetryAttempts = 0;
  function scheduleLoadRetry() {
    if (!invoke || loadRetryTimer !== null) return;
    loadRetryTimer = setTimeout(function () {
      loadRetryTimer = null;
      refreshState();
    }, L.retryDelayMs(loadRetryAttempts++));
  }
  function noteLoadSuccess() {
    loadRetryAttempts = 0;
    clearTimeout(loadRetryTimer);
    loadRetryTimer = null;
  }
  function refreshState() {
    if (!invoke) return Promise.resolve(true);
    var n = now();
    var seq = loadGuard.issue();
    return invoke('load_state', {
      year: n.getFullYear(), month: n.getMonth() + 1, today: L.dateKey(n)
    }).then(function (result) {
      // Round 14, medium 4: resolve the applyLoadResult
      // verdict, never blanket true. A payload dropped by
      // the generation guard (or a null payload) applied
      // nothing, so callers comparing state.scale against
      // their intent must not read the still-local value
      // as Rust's truth and clear a failure as satisfied.
      // Round 15 suspect: the verdict is the SCALE verdict
      // — true only when this re-read's scale actually
      // landed (present, and not dropped by the generation
      // or scale guard). An applied payload with no scale
      // resolves false here while still counting as a
      // successful load_state for the location gate.
      if (!result) {
        scheduleLoadRetry();
        return false;
      }
      noteLoadSuccess();
      var verdict = applyLoadResult(result, seq);
      if (verdict && verdict.applied) locationKnown = true;
      return !!(verdict && verdict.scaleApplied);
    }).catch(function (err) {
      console.warn('meeqat: load_state failed, retrying', err);
      scheduleLoadRetry();
      return false;
    });
  }

  function init() {
    buildRows();
    wireEvents();
    // Dev/screenshot overrides (plain browser only in practice).
    if (params.get('scale')) state.scale = Number(params.get('scale')) || 1;

    var ready;
    if (invoke) {
      var n = now();
      var guessedKey = L.dateKey(n);
      var initSeq = loadGuard.issue();
      // Round 14, important 2: the first load_state gets
      // a timeout/abandon path exactly like its failure
      // path. A hung first load used to gate everything
      // behind ready/stateLoaded forever — no hourly
      // refresh, no update check, no scale saves — while
      // the countdown ticked on fallback days. At the
      // timeout stateLoaded flips (intervals, update check
      // and scale saves recover), the retry chain starts,
      // and ready settles; the intervals and update check
      // below start independently of ready either way.
      // Round 15, important 1: the timeout does NOT open
      // the adhan/reminder gate — locationKnown stays shut
      // on the Benha defaults until this load (or a retry)
      // actually succeeds, or a real location arrives via
      // shell/times-updated. A late reply is still safe:
      // the generation guard drops it if a retry/event
      // payload newer than it already applied, and applies
      // it otherwise.
      ready = new Promise(function (resolveReady) {
        var readySettled = false;
        var finishReady = function () {
          if (!readySettled) { readySettled = true; resolveReady(); }
        };
        var loadTimeoutTimer = setTimeout(function () {
          if (readySettled) return;
          console.warn('meeqat: initial load_state timed out, retrying');
          if (loadGuard.accepts(initSeq)) setFallbackDays();
          stateLoaded = true;
          scheduleLoadRetry();
          finishReady();
        }, 10000);
        invoke('load_state', {
          year: n.getFullYear(), month: n.getMonth() + 1, today: guessedKey
        })
        .then(function (result) {
          clearTimeout(loadTimeoutTimer);
          var lateReply = readySettled;
          // A times-updated event that landed first is newer:
          // this reply must not overwrite it (sequence guard).
          // stateLoaded still flips so scale saves unblock.
          var applied = false;
          if (!(result.days && Object.keys(result.days).length)
              && loadGuard.accepts(initSeq)) {
            // Empty days = no cache + offline on first run:
            // embedded fallback, identity-stamped as Benha.
            // applyLoadResult then clears it again when the
            // payload is empty fallback/offline/local (e.g.
            // polar Tromso), so the fallback never poses as
            // that location's times; the local engine covers
            // Benha from the payload coordinates.
            setFallbackDays();
          }
          noteLoadSuccess();
          var loadVerdict = applyLoadResult(result, initSeq);
          applied = !!(loadVerdict && loadVerdict.applied);
          // First successful load_state: the place is
          // Rust's truth now, so adhan/reminder may run
          // (round 15, important 1). A stale-dropped reply
          // opens nothing — the newer payload that beat it
          // already carried its own location, or the retry
          // chain will.
          if (applied) locationKnown = true;
          if (applied && !params.get('scale')
              && typeof result.scale === 'number'
              && isFinite(result.scale)
              && (typeof result.generation !== 'number'
                || lastScaleGeneration === null
                || result.generation >= lastScaleGeneration)) {
            scaleGuard.markKnown();
            // A local resize before load_state settled wins
            // over the stored scale, same as applyExternalScale.
            if (scaleGuard.acceptExternal()) state.scale = result.scale;
          }
          stateLoaded = true;
          if (lateReply) {
            // Ready already settled at the timeout, so the
            // reconcile ready.then performs must happen
            // here for a late-applied scale (frame + aria).
            applyScale(state.scale);
            if (scaleGuard.canPersist()) resizeWindow();
            render();
          }
          // The first request used the default Cairo date; if the
          // real location is on another civil date/month, re-ask
          // once with the correct date instead of sticking to it.
          if (L.dateKey(now()) !== guessedKey) return refreshState();
        })
        .catch(function (err) {
          clearTimeout(loadTimeoutTimer);
          // Late failure after the timeout: stateLoaded
          // already flipped and the retry chain owns
          // recovery; do not re-run the failure path.
          if (readySettled) return;
          if (loadGuard.accepts(initSeq)) setFallbackDays();
          // stateLoaded flips so the widget runs, but the scale
          // was never received: scaleGuard.canPersist() stays
          // false and the default is never saved over the
          // user's stored size (round-5 #2). Retry with short
          // growing backoff (round-6 #11) instead of waiting
          // for the hourly refresh at the wrong size; the frame
          // is not shrunk to the default meanwhile (below).
          console.warn('meeqat: initial load_state failed, retrying', err);
          stateLoaded = true;
          scheduleLoadRetry();
        })
        .then(finishReady, finishReady);
      });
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
        state.shell.theme = ['dark', 'light', 'amoled']
          .indexOf(params.get('theme')) >= 0
          ? params.get('theme') : saved.theme;
        state.shell.settings_theme = saved.settings_theme;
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
      setFallbackDays();
      ready = Promise.resolve();
    }
    if (tauri && tauri.event) {
      // Notification action/button, tray menu: stop playback.
      tauri.event.listen('stop-adhan', function () { stopAdhan(); })
        .catch(function () {});
      // Settings window saved something: re-read shell + times so
      // changes apply live while it stays open (non-modal).
      tauri.event.listen('settings-changed', function () {
        // Shell first, then times: the days identity stamp reads
        // the shell's school/rule, so they must be current
        // before the payload is stamped.
        refreshShell().then(function () { refreshState(); });
        verifyUpdateBadge();
      }).catch(function () {});
      tauri.event.listen('times-updated', function (e) {
        // Apply whatever fields the payload carries (days, label,
        // timezone, and coordinates/method/scale when Rust sends
        // them) — never keep stale coordinates behind new days.
        // The event issues a fresh sequence number, invalidating
        // any load_state reply still in flight from before it.
        if (e.payload) applyLoadResult(e.payload, loadGuard.issue());
      }).catch(function () {});
    }
    // First paint IMMEDIATELY with local calc/fallback — never wait
    // for load_state/network (first-open slowness, Ahmed's PC test).
    if (!state.days) setFallbackDays();
    applyLanguage();
    applyScale(state.scale);
    // Never shrink the frame to the built-in default scale
    // before Rust has sent the saved one (round-6 #11): the
    // frame Rust created already carries the saved size, and
    // a failed load_state must not silently resize the widget
    // (and shift it near a screen edge) until the next hour.
    if (!invoke || scaleGuard.canPersist()) resizeWindow();
    render();
    // Round 13, medium 2: the 1s tick starts NOW, not when
    // the first load_state settles. A slow/hung load_state
    // used to freeze the countdown on the first paint for
    // the whole wait. Render/countdown run on local calc /
    // fallback meanwhile; reminder/adhan stay gated on
    // shellLoaded+stateLoaded+locationKnown inside their
    // checks (round 15: a load timeout alone never opens
    // them on Benha defaults), and the
    // midnight refresh waits for stateLoaded (the load
    // completion path re-asks with the correct date).
    var lastKey = L.dateKey(now());
    var tickCount = 0;
    setInterval(function () {
      tickCount++;
      render(); checkReminder(); checkPrayerDue();
      // Midnight rollover: tracking row + times follow the new
      // civil date without waiting for the hourly refresh.
      var key = L.dateKey(now());
      if (key !== lastKey) {
        lastKey = key;
        renderTracking();
        if (invoke && stateLoaded) refreshState();
      }
      // Shell never arrived (transient Rust error): retry slowly
      // instead of running on defaults forever.
      if (invoke && !shellLoaded && tickCount % 30 === 0) refreshShell();
    }, 1000);
    // Round 14, important 2: the hourly state refresh,
    // the 6-hourly update check and the first shell read
    // + update check start NOW, independently of ready —
    // a hung first load_state must not postpone any of
    // them. The update decision still waits for shell
    // settings (refreshShell, itself timeout-bounded),
    // so a user who disabled auto-check is never checked
    // anyway; if that first shell read fails, the tick's
    // shell retry loads it and the 6-hourly check (still
    // gated on the setting each time) takes over.
    if (invoke) {
      setInterval(refreshState, 3600000);
      setInterval(checkForUpdate, 6 * 3600000);
      var initialUpdateAttempts = 0;
      var armInitialUpdateCheck = function () {
        refreshShell().then(function (refreshed) {
          if (refreshed || shellLoaded) {
            setTimeout(checkForUpdate, 5000);
            return;
          }
          // Shell still unknown (failed/timed-out read):
          // retry boundedly instead of losing the first
          // update check until the 6-hourly interval.
          if (++initialUpdateAttempts < 10) {
            setTimeout(armInitialUpdateCheck, 30000);
          }
        });
      };
      armInitialUpdateCheck();
    }
    ready.then(function () {
      applyLanguage();
      applyScale(state.scale);
      // Reconcile frame with base x scale only once the scale
      // is actually known (arrived from Rust or chosen locally);
      // after a failed load the retry/shell scale resizes then.
      if (!invoke || scaleGuard.canPersist()) resizeWindow();
      render();
      if (params.get('menu') === '1') { // dev screenshot state
        var r = el.widget.getBoundingClientRect();
        openContextMenu(r.left + r.width / 2, r.top + 24);
      }
    });
  }

  init();
})();
