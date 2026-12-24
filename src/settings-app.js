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
  // Bounded wait, same shape as the widget's withTimeout
  // (app.js): whichever settles first wins, the losing
  // late reply/rejection is consumed and ignored whole.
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
  var params = invoke ? new URLSearchParams() : new URLSearchParams(location.search);

  // Platform from the webview itself (no Rust round-trip needed):
  // WKWebView on macOS reports Macintosh/MacIntel, WebView2 reports
  // Windows, WebKitGTK reports Linux. Only macOS is special-cased:
  // wry does not support geolocation there, so «موقعي الحالي» must
  // not promise what it cannot do (audit round 2, item 12).
  var platformText = '';
  try {
    platformText = (navigator.userAgentData && navigator.userAgentData.platform)
      || navigator.platform || navigator.userAgent || '';
  } catch (e) { platformText = navigator.userAgent || ''; }
  var isMac = /mac/i.test(platformText)
    && !/iphone|ipad|ipod/i.test(navigator.userAgent || '');

  var state = {
    // Raw label as Rust sent it (Arabic for the two built-in
    // places); renderCurrentLocation translates those two through
    // i18n keys, so no language ever shows fixed Arabic. Null =
    // nothing absorbed yet (dev default renders as Benha).
    locationLabel: null,
    // Until load_state/shell actually answers, the Benha default is
    // a placeholder, not the user's location: never present it as
    // current (dev path has no shell, so it counts as known there).
    locationKnown: !invoke,
    locationKind: null,
    timezone: 'Africa/Cairo',
    latitude: null, longitude: null, scale: 1,
    shell: { autostart: true, tray_visible: true, autostart_error: null, tray_error: null,
      wayland_warning: null,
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
      shortcut_error: null, ramadan_reminder_error: null,
      prayer_notification_error: null,
      update_auto_check: true, version: '0.1.0',
      tracking_enabled: false, tracking: {}, monitor_name: null,
      import_applied_count: null }
  };

  var el = {};
  ['panel-current-label', 'btn-current-location', 'input-city', 'input-country',
   'btn-search', 'panel-message', 'panel-shell-status',
   'chk-reminder', 'sel-asr-school', 'chk-adhan', 'rng-adhan-volume',
   'btn-stop-adhan', 'btn-preview-adhan', 'chk-prayer-notification', 'sel-dst-mode',
   'sel-language', 'sel-calc-method', 'sel-muezzin', 'sel-theme',
   'sel-settings-theme',
   'rng-font-scale', 'sel-hijri-adjust', 'offset-rows', 'btn-reset-offsets',
   'sel-ramadan-mode', 'chk-ramadan-reminder', 'sel-high-lat',
   'input-shortcut-toggle', 'input-shortcut-stop', 'shortcut-error',
   'btn-export-settings', 'btn-import-settings', 'about-version',
   'chk-auto-update', 'btn-check-updates', 'btn-install-update',
   'update-status', 'btn-open-releases', 'btn-open-repo', 'btn-open-support',
   'chk-tracking', 'tracking-body', 'tracking-checks', 'tracking-stats',
   'btn-reset-tracking', 'sel-monitor', 'chk-autostart', 'chk-tray'
  ].forEach(function (id) { el[id] = document.getElementById(id); });

  // Until shell state arrives the controls hold HTML defaults, not
  // the user's settings: they stay disabled and every save is
  // guarded, so an early click can never overwrite saved values
  // with a full set of defaults.
  var shellLoaded = !invoke;
  var saveSeq = 0;
  var updateBusy = false;
  // Round 12 small: after update_install_timeout the
  // installer is STILL running under Rust's watcher; the
  // install button must not come back enabled for a
  // second install attempt. Cleared only by an
  // up-to-date check verdict (round 13: a version-
  // available verdict does not prove it finished).
  var updateInstallPending = false;
  // Export/import busy guard (round-5 #5): one backup operation
  // at a time; a double-click must not open two dialogs or
  // re-arm the import confirmation while it runs. Round-6
  // small: EVERY settings control is disabled while a backup
  // operation runs, not just the two backup buttons — a change
  // made mid-import was dirty-protected from the imported
  // snapshot and then saved over it (or silently reverted),
  // which is exactly the race the confirmation warns about.
  // Section navigation stays enabled: it changes nothing.
  var backupBusy = false;
  // Round-8 #4: bumped whenever a backup operation starts, so
  // a geolocation callback that was already pending cannot
  // sync its (older) fix over a location the backup/import
  // applied meanwhile.
  var backupEpoch = 0;
  // Round-8 small: disabling the focused control drops focus
  // to nowhere; remember it on the busy transition and restore
  // it (or its rebuilt replacement) when controls re-enable.
  // Round-9 small 2: the restore must not steal focus back
  // after the user navigated to another section during a long
  // backup (the remembered element then sits on a hidden
  // page), and the remembered element is always cleared when
  // the busy period ends — even if the shell has not loaded —
  // so it can never resurface stale at a later backup.
  var backupFocusEl = null;
  var backupFocusNavigated = false;
  function findFocusReplacement(node) {
    if (!node) return null;
    if (node.id) {
      var byId = document.getElementById(node.id);
      if (byId) return byId;
    }
    var attrs = ['trackingPrayer', 'offsetBtn', 'adhanPrayer'];
    for (var i = 0; i < attrs.length; i++) {
      var value = node.dataset && node.dataset[attrs[i]];
      if (value === undefined) continue;
      var found = null;
      document.querySelectorAll(
        '[data-' + attrs[i].replace(/([A-Z])/g, '-$1').toLowerCase() + ']')
        .forEach(function (candidate) {
          if (candidate.dataset[attrs[i]] === value) found = candidate;
        });
      if (found) return found;
      // The row was removed meanwhile (tracking disabled
      // during the backup): fall back to its toggle.
      if (attrs[i] === 'trackingPrayer') return el['chk-tracking'];
    }
    return node;
  }
  function setBackupBusy(on) {
    var wasBusy = backupBusy;
    backupBusy = !!on;
    if (backupBusy) {
      if (!wasBusy) {
        // Round 12 small: the geolocation epoch is bumped
        // ONLY by an import confirm (below), not by every
        // backup operation — arming, exporting, or a
        // flushed-save abort must not invalidate a pending
        // fix for an import that never happens.
        var active = document.activeElement;
        backupFocusEl = active && active !== document.body
          && active.closest && active.closest('.page') ? active : null;
        backupFocusNavigated = false;
      }
      document.querySelectorAll('.page input, .page select, .page button')
        .forEach(function (node) { node.disabled = true; });
    } else {
      // Round-9 small 2: capture and clear unconditionally —
      // a busy period that ends before the shell loads must
      // not leave a stale element for a later restore.
      var focusEl = wasBusy ? backupFocusEl : null;
      var navigated = backupFocusNavigated;
      backupFocusEl = null;
      backupFocusNavigated = false;
      if (shellLoaded) {
        // Re-enable through the one path that reapplies the
        // macOS/syncing/update exceptions.
        setControlsEnabled(true);
        if (focusEl && !navigated) {
          var target = findFocusReplacement(focusEl);
          // Restore only when the user has not placed focus
          // somewhere live meanwhile (e.g. a nav button):
          // focus resting on body/nothing, on a disabled
          // element, or on the remembered element itself is
          // the dropped-focus case this restore exists for.
          var current = document.activeElement;
          var focusDropped = !current || current === document.body
            || current.disabled || current === focusEl
            || current === target;
          if (focusDropped && target && !target.disabled
              && target.focus) {
            target.focus();
          }
        }
      } else {
        el['btn-export-settings'].disabled = true;
        el['btn-import-settings'].disabled = true;
      }
    }
  }
  // Dirty-group protection (round 4, item 1): every user change
  // advances its group's generation BEFORE the (debounced or
  // immediate) save is scheduled. A shell payload — save response
  // or refreshShell — may only overwrite groups that are not dirty
  // (no unacknowledged user change) and not newer than the
  // payload (per-group watermark = seq of the last save for that
  // group whose response landed). A change made while an earlier
  // save is in flight therefore survives that save's response and
  // is sent by its own pending save, instead of being silently
  // overwritten and then saved in its overwritten form.
  var GROUP_FIELDS = {
    ui: ['language', 'offsets', 'hijri_adjust', 'muezzin', 'theme',
      'settings_theme', 'font_scale'],
    alert: ['adhan_enabled', 'adhan_prayers', 'adhan_volume',
      'prayer_notification_enabled', 'dst_mode'],
    feature: ['ramadan_mode', 'ramadan_reminder', 'high_lat_rule',
      'shortcut_toggle', 'shortcut_stop', 'shortcut_error',
      'update_auto_check'],
    reminder: ['reminder_enabled'],
    asr: ['asr_school'],
    method: ['calc_method'],
    tracking: ['tracking_enabled', 'tracking'],
    monitor: ['monitor_name'],
    autostart: ['autostart', 'autostart_error'],
    tray: ['tray_visible', 'tray_error']
  };
  var groupGen = {}, groupAcked = {}, groupFailedClear = {},
    groupWatermark = {};
  Object.keys(GROUP_FIELDS).forEach(function (g) {
    groupGen[g] = 0; groupAcked[g] = 0; groupFailedClear[g] = 0;
    groupWatermark[g] = 0;
  });
  function markDirty(group) { return ++groupGen[group]; }
  function isDirty(group) {
    return groupGen[group] > Math.max(groupAcked[group],
      groupFailedClear[group]);
  }
  // A save that landed acknowledges every change up to its
  // generation; a newer change stays dirty for its own save.
  function ackGroup(group, gen) {
    if (gen > groupAcked[group]) groupAcked[group] = gen;
  }
  // A failed save with no newer change clears dirty so the
  // refresh that follows can revert the controls to Rust's truth.
  // With a newer change the group stays dirty: the newer save
  // re-sends the latest values, failed field included.
  function failGroup(group, gen) {
    if (groupGen[group] === gen && gen > groupFailedClear[group]) {
      groupFailedClear[group] = gen;
    }
  }
  // In-flight SETTINGS save promises only (round 4, item 15):
  // sync_location / city search are never tracked here, so
  // export/import neither waits on the network nor aborts on a
  // location failure. Meta rides alongside so flushPendingSaves
  // can tell a real failure from one a newer save superseded.
  var inFlightSaves = [];
  var inFlightMeta = [];
  function trackSave(promise, group, gen) {
    if (!promise || typeof promise.then !== 'function' || !group) {
      return promise;
    }
    var meta = { group: group, gen: gen, failed: false };
    inFlightSaves.push(promise);
    inFlightMeta.push(meta);
    var done = function (failed) {
      meta.failed = !!failed;
      var i = inFlightSaves.indexOf(promise);
      if (i >= 0) {
        inFlightSaves.splice(i, 1);
        inFlightMeta.splice(i, 1);
      }
    };
    promise.then(function () { done(false); },
      function () { done(true); });
    return promise;
  }
  // Round-12 contract with the Rust batch: set_tracking* /
  // set_autostart / set_tray_visible / set_alert_settings /
  // set_feature_settings REQUIRE expectedImportCount (u64)
  // and refuse with a superseded error when it differs
  // from the current applied-import counter, atomically
  // in Rust. Every invoke of those commands therefore
  // always sends a number: the counter known from shell
  // at the click. Unknown at the click never upgrades
  // to a post-refresh counter (round 13 medium 4): the
  // save refreshes once and fails visibly instead of
  // writing a pre-import value over a possible import.
  function knownImportCount() {
    return state.shell
      && typeof state.shell.import_applied_count === 'number'
      ? state.shell.import_applied_count : null;
  }
  // Round 13 medium 4: the counter that guards a save is
  // the one captured at the click, BEFORE any refresh —
  // never the one a refresh reveals afterwards. When it
  // was unknown at the click, an import may have applied
  // between the click and the refresh snapshot, and
  // sending the refreshed counter with the pre-import
  // value would make Rust accept and stomp that import
  // (the exact race the counter exists to refuse). So an
  // unknown-at-click save refreshes once — learning the
  // counter and repainting Rust's truth for the next
  // click — and then fails visibly (every caller handles
  // null that way) instead of writing blind. The counter
  // is present in every current Rust payload, so this
  // only ever bites a defensive/older-payload path.
  function ensureImportCount(capturedCount) {
    if (typeof capturedCount === 'number') {
      return Promise.resolve(capturedCount);
    }
    return refreshShell().then(function () { return null; });
  }
  // A synchronous throw from the bridge must behave
  // exactly like a rejection (round-12 suspect: a sync
  // throw out of a flushed save stranded backupBusy).
  // Asr/method selects with a request in flight: applyShell must
  // not reset them to the pre-change value while Rust decides,
  // and option rebuilds must show the pending choice, not the
  // still-applied one (round 4, item 2).
  // Round-9 small 3: sliders being dragged. Their groups go
  // dirty on `input` (below), which protects the drag until
  // the debounced save is acknowledged; this flag covers the
  // rest of the hold — a save acknowledged mid-drag must not
  // let an incoming shell snap the thumb back under the
  // user's pointer. Cleared on release/cancel/change/blur,
  // so a focused-but-idle slider still follows external
  // changes exactly as before.
  var sliderDragging = { volume: false, font: false };
  function wireSliderDrag(node, key) {
    node.addEventListener('pointerdown', function () {
      sliderDragging[key] = true;
    });
    ['pointerup', 'pointercancel', 'lostpointercapture', 'change',
     'blur'].forEach(function (type) {
      node.addEventListener(type, function () {
        sliderDragging[key] = false;
      });
    });
  }
  var pendingAsr = 0;
  var pendingMethod = 0;
  var pendingAsrValue = null;
  var pendingMethodValue = undefined; // undefined = nothing pending
  var asrReqGen = 0;
  var methodReqGen = 0;
  // Update status as an i18n key (+version), re-rendered on
  // language change instead of staying in the old language.
  var updateStatusKey = null;
  var updateStatusVersion = null;
  // Current shortcut validation problem ('duplicate' |
  // 'dangerous' | 'unknownkey' | 'invalid'), so its error
  // line also follows a language change (round-10 small 2).
  var shortcutProblem = null;
  // Armed import confirmation: survives applyLanguage (button text
  // + summary re-render in the new language) and expires on a
  // timer, not only when the next click notices (round 3).
  var importArmedUntil = 0;
  var importArmedAt = 0;
  // Held Enter/Space (round-7 small): key auto-repeat generates
  // detail=0 clicks; a repeat keydown on the import button
  // marks the hold so those clicks cannot confirm, however
  // long the key stays down. A fresh (non-repeat) keydown
  // clears it — that press is deliberate.
  var importKeyRepeat = false;
  var importArmTimer = null;
  var importArmRender = null; // () -> summary text in current language
  var importArmMessage = '';
  var pendingImport = null;
  // Rust payload generation (round-6 #2): every StatePayload
  // (load_state / sync_location / set_asr_school /
  // set_calc_method replies) is stamped at creation. One guard
  // for the whole window: a reply older than the last applied
  // payload is ignored ENTIRELY — before any state or control
  // write — no matter which command produced it. Absent or
  // non-numeric generation (older Rust) is accepted, exactly
  // like the widget's guard in logic.js.
  var payloadGenerationGuard = L.createGenerationGuard();
  function generationStale(payload) {
    return !!(payload && typeof payload.generation === 'number'
      && isFinite(payload.generation)
      && !payloadGenerationGuard.accepts(payload.generation));
  }
  function acceptGeneration(payload) {
    if (!payload || typeof payload.generation !== 'number'
        || !isFinite(payload.generation)) return true;
    return payloadGenerationGuard.accept(payload.generation);
  }
  // Shell generation guard (round-7 #4), INDEPENDENT of the
  // state-payload guard above (same split as the widget): a
  // ShellState older than the last applied shell is dropped
  // WHOLE in applyShell — before any state/control/watermark
  // write — so a save reply created before a widget tracking
  // mark but delivered after its broadcast re-read can no
  // longer stomp that mark here. Absent generation (older
  // Rust) and equal generation (same creation) are accepted.
  // The save ACK (applyShellFromSave) lives outside this
  // rejection: a landed save stays acknowledged even when its
  // snapshot is too old to apply.
  var shellGenerationGuard = L.createGenerationGuard();
  // Tracking merge baseline (round-6 #1): the last tracking map
  // known to be Rust's truth (applied shell payload or external
  // refresh). A local unacknowledged change is exactly the
  // diff against this baseline, so an external mark arriving
  // while a local mark is still saving can be merged in
  // without stomping the local one — and vice versa.
  var trackingBaseline = {};
  var trackingBaselineEnabled = false;
  var externalTrackingReread = false;
  function cloneTracking(tracking) {
    var out = {};
    if (!tracking || typeof tracking !== 'object'
        || Array.isArray(tracking)) return out;
    Object.keys(tracking).forEach(function (date) {
      var day = tracking[date];
      out[date] = day && typeof day === 'object' && !Array.isArray(day)
        ? Object.assign({}, day) : {};
    });
    return out;
  }
  function mergeTracking(external, local, baseline) {
    var merged = cloneTracking(external);
    // Days the local side deleted (reset) stay deleted.
    Object.keys(baseline).forEach(function (date) {
      if (!local[date]) delete merged[date];
    });
    Object.keys(local).forEach(function (date) {
      var baseDay = baseline[date] || {};
      var localDay = local[date] || {};
      L.PRAYERS.forEach(function (key) {
        if ((localDay[key] === true) !== (baseDay[key] === true)) {
          if (!merged[date]) {
            merged[date] = { fajr: false, dhuhr: false, asr: false,
              maghrib: false, isha: false };
          }
          merged[date][key] = localDay[key] === true;
        }
      });
    });
    return merged;
  }

  function lang() { return I.NAMES[state.shell.language] ? state.shell.language : 'ar'; }
  function t(key) { return I.t(lang(), key); }
  // Rust error codes (round 3) -> dedicated i18n message, instead
  // of a generic failure. Codes may carry a ': detail' suffix
  // (cache_save_failed: <io error>); the detail stays out of the
  // UI, the code decides the message.
  var RUST_ERROR_KEYS = {
    import_in_progress: 'importInProgress',
    tracking_disabled: 'trackingDisabled',
    tracking_record_full: 'trackingRecordFull',
    import_superseded: 'importSuperseded',
    // Round-12 contract: a save refused because an import
    // applied after it started. The message names THAT
    // direction (the older change was not saved), unlike
    // importSuperseded, which is the import itself being
    // cancelled.
    import_applied: 'changeSupersededByImport',
    superseded: 'changeSupersededByImport',
    invalid_backup_saved_location: 'invalidBackupSavedLocation',
    invalid_backup_shortcut: 'invalidBackupShortcut',
    cache_save_failed: 'cacheSaveFailed',
    saved_location_save_failed: 'savedLocationSaveFailed',
    import_settings_changed: 'importSettingsChanged',
    import_partial_settings_applied_cache_save_failed: 'importPartialApplied',
    import_settings_save_failed: 'importSettingsSaveFailed',
    settings_file_corrupt: 'settingsFileCorrupt',
    // Round-10 contract with the Rust batch: sync retries
    // exhausted is its own code, not 'superseded' — nothing
    // newer necessarily applied, so it must never be
    // swallowed silently like a superseded sync.
    retry_exhausted: 'syncRetryFailed'
  };
  function rustErrorKey(err, fallbackKey) {
    var code = typeof err === 'string' ? err : '';
    for (var k in RUST_ERROR_KEYS) {
      if (code === k || code.indexOf(k + ':') === 0) {
        return RUST_ERROR_KEYS[k];
      }
    }
    return fallbackKey;
  }
  function rustErrorMessage(err, fallbackKey) {
    return t(rustErrorKey(err, fallbackKey));
  }
  // Save-context variant: if the Rust batch names the
  // save refusal 'import_superseded' (the existing name),
  // a SECTION SAVE still reports the save direction, not
  // "import cancelled". The import operation itself keeps
  // rustErrorKey's importSuperseded.
  function saveRustErrorKey(err, fallbackKey) {
    var code = typeof err === 'string' ? err : '';
    if (code === 'import_superseded'
        || code.indexOf('import_superseded:') === 0) {
      return 'changeSupersededByImport';
    }
    return rustErrorKey(err, fallbackKey);
  }
  function saveRustErrorMessage(err) {
    return saveRustErrorKey(err, 'saveFailed')
        === 'changeSupersededByImport'
      ? t('changeSupersededByImport')
      : rustErrorMessage(err, 'saveFailed');
  }
  function prayerName(key) { return I.NAMES[lang()][key]; }
  function now() { return L.zonedNow(new Date(), state.timezone); }

  // One message line per section, created here (the HTML only has
  // one in Location): failures are visible where the user acted.
  // .message:empty is display:none, so the approved look is intact
  // until a message actually appears.
  var sectionMessages = {};
  // Round-10 small 2: each section's current message as a
  // re-render function, so applyLanguage repaints it in the
  // new language instead of leaving ready-made text in the
  // old one (the import-arm summary and update status
  // already worked this way; plain section messages did
  // not). Null = no message / plain text with no key.
  var sectionMessageRenderers = {};
  // Round-11 small 2: the key (or internal tag) of each
  // section's current message, so a later success in the same
  // section can clear exactly the failure it supersedes —
  // and nothing else (an Asr save must not erase an unread
  // location-search failure, a feature save must not erase a
  // backup result in the shortcuts section, ...).
  var sectionMessageKeys = {};
  // Round 12 small: a save success clears ONLY the generic
  // save failures it answers. The old list was every Rust
  // error key, so e.g. a UI save succeeding in Shortcuts
  // erased an unread partial-import notice, and a tracking
  // success erased tracking-disabled/full notices about a
  // mark that was lost. Superseded / import / backup /
  // tracking notices stay until dismissed or settled by
  // their own operation.
  var SAVE_ANSWERED_KEYS = ['saveFailed', 'reminderFailed',
    'cacheSaveFailed'];
  var SHORTCUT_PROBLEM_KEYS = ['shortcutDuplicate',
    'shortcutDangerous', 'shortcutUnknownKey', 'shortcutInvalid'];
  // Backup-result messages a cancelled file dialog leaves
  // stale (the armed import summary above all).
  var BACKUP_CANCEL_CLEAR_KEYS = ['importSummary', 'backupDone',
    'backupFailed', 'exportFailed', 'importFailed',
    'backupAbortedSaveFailed'];
  // Location sync outcomes: a successful location choice,
  // or an import applying its own place, settles exactly
  // these — never an unrelated unread location message
  // (round 12 small: a sync message shown during the
  // import dialog must not survive the applied import).
  var SYNC_MESSAGE_KEYS = ['appliedOffline', 'needNetFirst',
    'notFound', 'tempProblem', 'syncRetryFailed',
    'locationSaveFailed', 'cacheSaveFailed',
    'savedLocationSaveFailed'];
  // Round 12 small: one VISIBLE line per section (the
  // approved shape), but a QUEUE behind it — a newer
  // message never stomps an unread one in the same
  // section. The oldest unread shows; clicking it (or
  // Enter/Space on it) dismisses exactly that entry and
  // reveals the next. Entries are keyed: re-setting the
  // same key replaces its own entry in place, and
  // clearSectionMessageIf removes matching entries
  // wherever they sit in the queue. Two loadStateFailed
  // tags (shell vs location read) are distinct entries
  // with the same text, so clearing one reveals the
  // other instead of erasing both. Current-action results
  // (armed import summary, backup done, applied-offline)
  // jump the queue — the user must read those now — but
  // the unread entries behind them survive.
  var sectionMessageQueues = {};
  var SECTION_MESSAGE_PRIORITY_KEYS = ['importSummary',
    'backupDone', 'appliedOffline', 'backupAbortedSaveFailed',
    'exportWaitingLocation', 'changeSupersededByImport',
    'offsetLimit', 'importFailed', 'exportFailed',
    'backupFailed', 'importPartialApplied', 'importSuperseded',
    'importSettingsChanged', 'invalidBackupSavedLocation',
    'invalidBackupShortcut', 'importSettingsSaveFailed',
    'settingsFileCorrupt'];
  function paintSectionMessage(section) {
    ensureSectionMessages();
    var node = sectionMessages[section] || el['panel-message'];
    if (!node) return;
    var queue = sectionMessageQueues[section] || [];
    var head = queue.length ? queue[0] : null;
    sectionMessageRenderers[section] = head ? head.render : null;
    sectionMessageKeys[section] = head ? head.key : null;
    node.textContent = head
      ? (head.render ? head.render() : head.msg) : '';
    // Round 13 small (accessibility): the dismissible
    // message names itself AND its close action for
    // assistive tech (the visible text alone never said
    // clicking/Enter dismisses it), reusing the existing
    // 'quit' (إغلاق) label — no new i18n key. An empty
    // message leaves the tab order instead of sitting
    // invisible-but-focusable.
    if (head) {
      node.setAttribute('tabindex', '0');
      node.setAttribute('aria-label',
        node.textContent + ' (' + t('quit') + ')');
    } else {
      node.setAttribute('tabindex', '-1');
      node.setAttribute('aria-label', '');
    }
    // If the user is looking at this section but scrolled past the
    // message, bring it into view (nearest = no yank when visible).
    if (head && node.closest('.page')
        && node.closest('.page').classList.contains('active')
        && node.scrollIntoView) {
      node.scrollIntoView({ block: 'nearest' });
    }
  }
  function dismissSectionMessage(section) {
    var queue = sectionMessageQueues[section];
    if (!queue || !queue.length) return;
    queue.shift();
    paintSectionMessage(section);
  }
  function clearSectionMessageIf(section, keys) {
    var queue = sectionMessageQueues[section];
    if (!queue || !queue.length) return;
    var kept = queue.filter(function (entry) {
      return keys.indexOf(entry.key) < 0;
    });
    if (kept.length === queue.length) return;
    sectionMessageQueues[section] = kept;
    paintSectionMessage(section);
  }
  function clearMessageKeysEverywhere(keys) {
    Object.keys(sectionMessageQueues).forEach(function (section) {
      clearSectionMessageIf(section, keys);
    });
  }
  function wireSectionMessageDismiss(node, name) {
    if (!node || node.dataset.messageDismissWired) return;
    node.dataset.messageDismissWired = '1';
    node.setAttribute('tabindex', '0');
    node.addEventListener('click', function () {
      dismissSectionMessage(name);
    });
    node.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') {
        if (e.preventDefault) e.preventDefault();
        dismissSectionMessage(name);
      }
    });
  }
  function ensureSectionMessages() {
    document.querySelectorAll('.page').forEach(function (page) {
      var name = page.dataset.page;
      if (!name || sectionMessages[name]) return;
      if (name === 'location' && el['panel-message']) {
        sectionMessages[name] = el['panel-message'];
        wireSectionMessageDismiss(sectionMessages[name], name);
        return;
      }
      var p = document.createElement('p');
      p.className = 'message';
      p.setAttribute('role', 'status');
      // Right under the section title, not appended at the page end
      // where it can sit off-screen below the fold.
      var title = page.querySelector('h1');
      if (title && title.nextSibling) page.insertBefore(p, title.nextSibling);
      else page.insertBefore(p, page.firstChild);
      sectionMessages[name] = p;
      wireSectionMessageDismiss(p, name);
    });
  }
  function setSectionMessage(section, msg, render, key) {
    ensureSectionMessages();
    if (!msg) {
      // Explicit blank clears the section's queue whole;
      // targeted clearing goes through clearSectionMessageIf.
      sectionMessageQueues[section] = [];
      paintSectionMessage(section);
      return;
    }
    var entry = { msg: msg, render: render || null, key: key || null };
    var queue = sectionMessageQueues[section]
      || (sectionMessageQueues[section] = []);
    var existing = -1;
    if (entry.key) {
      for (var i = 0; i < queue.length; i++) {
        if (queue[i].key === entry.key) { existing = i; break; }
      }
    }
    if (existing >= 0) {
      queue[existing] = entry;
    } else if (SECTION_MESSAGE_PRIORITY_KEYS.indexOf(entry.key) >= 0) {
      queue.unshift(entry);
    } else {
      queue.push(entry);
    }
    paintSectionMessage(section);
  }
  function setPanelMessage(msg, render, key) {
    setSectionMessage('location', msg, render, key);
  }
  // Key-based variants (round-10 small 2): the message is
  // stored as its i18n key and re-rendered on language
  // change. Prefer these at every call site that has a key.
  // tag: internal identity when one i18n key serves two
  // sources (loadStateFailed from get_shell_state vs from
  // load_state) that must clear independently.
  function setSectionMessageKey(section, key, tag) {
    if (!key) { setSectionMessage(section, ''); return; }
    setSectionMessage(section, t(key), function () { return t(key); },
      tag || key);
  }
  function setPanelMessageKey(key, tag) {
    setSectionMessageKey('location', key, tag);
  }
  function renderSectionMessages() {
    Object.keys(sectionMessageQueues).forEach(function (section) {
      paintSectionMessage(section);
    });
  }

  function renderUpdateStatus() {
    if (!el['update-status']) return;
    el['update-status'].textContent = updateStatusKey
      ? t(updateStatusKey)
        + (updateStatusVersion ? ' (' + updateStatusVersion + ')' : '')
      : '';
  }
  function setUpdateStatus(key, version) {
    updateStatusKey = key;
    updateStatusVersion = version || null;
    renderUpdateStatus();
  }

  // The two built-in place labels Rust sends as fixed Arabic
  // («موقعي الحالي» for a coords fix, «بنها، مصر» for the Benha
  // default / Benha search) are translated through i18n keys in
  // all six languages; a searched city keeps the user's own text.
  var CURRENT_PLACE_LABELS = ['موقعي الحالي'];
  var BENHA_LABELS = ['بنها، مصر', 'Benha، Egypt', 'Benha, Egypt'];
  function displayLocationLabel() {
    // Round 26 small 1: kind 'coords' alone must not
    // swallow a real name — without a COMPLETE pair it
    // falls through to the label below («موقعي الحالي»
    // as a label is still covered by its own check).
    if (state.locationKind === 'coords'
        && typeof state.latitude === 'number'
        && typeof state.longitude === 'number') {
      return t('currentPlace');
    }
    var label = state.locationLabel;
    if (label && CURRENT_PLACE_LABELS.indexOf(label) >= 0) {
      return t('currentPlace');
    }
    // Round 25 small 1: no label over a COMPLETE pair is a
    // coords place, never the Benha default — absorbLocation
    // infers kind 'coords' for it, and this guard covers a
    // payload that explicitly said kind 'city' with no name.
    // Benha is only the label-less, pair-less dev default
    // (or a payload that actually names Benha, below).
    if (!label) {
      return typeof state.latitude === 'number'
        && typeof state.longitude === 'number'
        ? t('currentPlace') : t('benhaEgypt');
    }
    if (BENHA_LABELS.indexOf(label) >= 0) return t('benhaEgypt');
    return label;
  }
  // Current-location line: honest placeholder until the shell has
  // answered; saved coordinates are shown when the saved location
  // is a coords location (reopening Settings shows what was saved
  // — location_kind comes from load_state; when an older payload
  // lacks it, absorbLocation infers it from the label, or from a
  // label-less complete pair, round 25 small 1).
  function renderCurrentLocation() {
    if (!state.locationKnown) {
      el['panel-current-label'].textContent = t('locationUnknown');
      return;
    }
    var text = displayLocationLabel();
    // Coordinates ride along whenever the line reads as a
    // coords place: kind 'coords', the built-in coords
    // label, or no label over a complete pair (round 25).
    if ((state.locationKind === 'coords' || !state.locationLabel
        || CURRENT_PLACE_LABELS.indexOf(state.locationLabel) >= 0)
        && typeof state.latitude === 'number'
        && typeof state.longitude === 'number') {
      text += ' · ' + state.latitude.toFixed(4) + ', '
        + state.longitude.toFixed(4);
    }
    el['panel-current-label'].textContent = text;
  }
  // Defensive location intake from any payload shape (top-level
  // fields, nested location object, lat/lng aliases — normalized
  // by settings.js). Returns true when a location was present.
  // A state payload (load_state/sync result) carries explicit
  // latitude/longitude/location_label keys: those replace the old
  // values even when null, so a stale coords fix can never linger
  // under a newly imported city. A shell payload carries none of
  // them and leaves the location untouched.
  function absorbLocation(payload) {
    if (!payload || typeof payload !== 'object') return false;
    var n = S.normalizeSettings(payload);
    var has = function (k) {
      return Object.prototype.hasOwnProperty.call(payload, k);
    };
    var isStatePayload = has('location_label') || has('latitude')
      || has('longitude') || has('location_kind');
    var found = false;
    if (isStatePayload) {
      state.latitude = n.latitude;
      state.longitude = n.longitude;
      // Explicit replace, null included: an imported place with
      // no label must not keep showing the previous place's name
      // (round 4 small: stale location after import).
      state.locationLabel = n.location_label;
      if (has('location_kind')) state.locationKind = n.location_kind;
      // Round 13 suspect: a timezone alone is not a
      // place — it must not mark the location known and
      // present the Benha default as current. Round 24
      // small 2: half a coordinate pair alone is not a
      // place either — only a label or a COMPLETE pair
      // marks the location known (the widget's round-16
      // validCoordinatePair rule).
      found = !!(n.location_label || (n.latitude !== null
        && n.longitude !== null));
    } else {
      if (n.latitude !== null) state.latitude = n.latitude;
      if (n.longitude !== null) state.longitude = n.longitude;
      if (n.location_label) state.locationLabel = n.location_label;
      // Same round-24 rule on the alias/nested shape: a
      // label, or a pair completed by this payload (the
      // other half may have arrived earlier), is known;
      // a lone half-pair never is.
      found = !!(n.location_label
        || ((n.latitude !== null || n.longitude !== null)
          && state.latitude !== null
          && state.longitude !== null));
    }
    // The zone still updates (tracking day follows it),
    // but by itself it never sets `found` (round 13).
    if (n.timezone) { state.timezone = n.timezone; }
    else if (has('timezone') && payload.timezone === '') {
      // Empty zone = provisional/unknown (round-6 small): the
      // widget falls back to this device's Intl zone, so
      // Settings must too — keeping the previous location's
      // zone made the tracking day differ between windows.
      var deviceZone = deviceTimezone();
      if (deviceZone) { state.timezone = deviceZone; }
    }
    if (n.location_kind) {
      state.locationKind = n.location_kind;
    } else if (found && !state.locationLabel
        && state.latitude !== null && state.longitude !== null
        && !(S.isPlaceholderCoords
          && S.isPlaceholderCoords(state.latitude,
            state.longitude))) {
      // Round 25 small 1: a complete pair with no label and
      // no kind is a coords fix — including a pair completed
      // by successive alias payloads (lat, then lng), and an
      // explicit pair replacing a city whose kind must not
      // linger. Without this the display fell back to
      // «بنها، مصر» alone for e.g. Paris coordinates.
      state.locationKind = 'coords';
    } else if (found && state.locationLabel) {
      // No location_kind in the payload (older Rust): a coords fix
      // is the only place Rust labels «موقعي الحالي», everything
      // else is a city — safe inference, replaced by the real
      // field as soon as Rust sends it.
      state.locationKind = CURRENT_PLACE_LABELS.indexOf(state.locationLabel) >= 0
        ? 'coords' : 'city';
    }
    // Placeholder pair guard (settings.js
    // isPlaceholderCoords): normalizeSettings drops the
    // fake Aladhan pair inside one payload, but a lone
    // half can complete it against the half already in
    // state on the alias/nested shape. On anything but a
    // proven coords identity both halves clear; the city
    // label/timezone absorbed above stay, and `found`
    // (label-based) is unaffected.
    if (state.locationKind !== 'coords'
        && S.isPlaceholderCoords
        && S.isPlaceholderCoords(state.latitude, state.longitude)) {
      state.latitude = null;
      state.longitude = null;
      if (!state.locationLabel) found = false;
    }
    if (typeof payload.scale === 'number') state.scale = payload.scale;
    if (found) {
      state.locationKnown = true;
    } else if (isStatePayload) {
      // Round 25 small 1: an explicit state payload that
      // carries no place (half pair, or label/coords
      // cleared) un-knows the location. The flag used to
      // stay open over the cleared values, so a known place
      // followed by such a payload (settings-changed
      // re-read, Asr/method result, shell carrying location
      // keys, dev import) rendered «بنها، مصر» as the
      // current place. A plain shell with no location keys
      // is not a state payload and never touches the flag;
      // applySyncResult reopens it for a place the user
      // just chose (sentLocation), and the force / second-
      // ask paths in doRefreshLocationState stay as they
      // were (their explicit clears agree with this).
      state.locationKnown = false;
    }
    return found;
  }

  function setControlsEnabled(on) {
    document.querySelectorAll('.page input, .page select, .page button')
      .forEach(function (node) { node.disabled = !on; });
    if (isMac) el['btn-current-location'].disabled = true;
    if (on && typeof syncing !== 'undefined' && syncing) setSyncing(true);
    if (on && updateBusy) {
      el['btn-check-updates'].disabled = true;
      el['btn-install-update'].disabled = true;
    }
    if (on && updateInstallPending) {
      el['btn-install-update'].disabled = true;
    }
    if (on && backupBusy) setBackupBusy(true);
  }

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
    var line = t('shellLine')
      .replace('{a}', state.shell.autostart ? t('autostartOn') : t('autostartOff'))
      .replace('{t}', state.shell.tray_visible ? t('trayShown') : t('trayHidden'));
    el['panel-shell-status'].textContent = '';
    el['panel-shell-status'].appendChild(document.createTextNode(line));
    // Round 12 small: BOTH shell errors, each with a
    // translated framing and the raw OS detail bidi-
    // isolated (FSI…PDI), never raw text alone reordering
    // the line around it.
    [['autostartFailed', state.shell.autostart_error],
     ['trayFailed', state.shell.tray_error]].forEach(function (pair) {
      if (!pair[1]) return;
      var span = document.createElement('span');
      span.className = 'shell-error';
      span.textContent = ' · ' + t(pair[0]) + ': \u2068'
        + pair[1] + '\u2069';
      el['panel-shell-status'].appendChild(span);
    });
    if (state.shell.wayland_warning) {
      var warn = document.createElement('span');
      warn.className = 'shell-error';
      warn.textContent = ' · ' + state.shell.wayland_warning;
      el['panel-shell-status'].appendChild(warn);
    }
  }

  // meta.seq: the saveSeq this payload is a snapshot of (refresh
  // captures it at request time; import/dev pass a fresh seq).
  // A group is overwritten only when it has no unacknowledged
  // user change AND no newer save for it has already landed —
  // otherwise the local (newer) values stay and their own save
  // reconciles them (round 4, item 1).
  function applyShell(payload, meta) {
    // Round-7 #4: stale shell dropped whole, before anything.
    if (payload && typeof payload.generation === 'number'
        && isFinite(payload.generation)
        && !shellGenerationGuard.accept(payload.generation)) {
      return false;
    }
    var seq = meta && typeof meta.seq === 'number' ? meta.seq : saveSeq;
    var canApply = {};
    Object.keys(GROUP_FIELDS).forEach(function (g) {
      canApply[g] = !isDirty(g) && groupWatermark[g] <= seq;
      if (canApply[g] && seq > groupWatermark[g]) {
        groupWatermark[g] = seq;
      }
    });
    var n = S.normalizeSettings(payload || {});
    var prev = state.shell;
    var next = {
      autostart: n.autostart, tray_visible: n.tray_visible,
      autostart_error: n.autostart_error, tray_error: n.tray_error,
      wayland_warning: n.wayland_warning,
      import_applied_count: n.import_applied_count,
      reminder_enabled: n.reminder_enabled, asr_school: n.asr_school,
      adhan_enabled: n.adhan_enabled, adhan_prayers: n.adhan_prayers,
      adhan_volume: n.adhan_volume,
      prayer_notification_enabled: n.prayer_notification_enabled,
      dst_mode: n.dst_mode, calc_method: n.calc_method,
      language: n.language, offsets: n.offsets,
      hijri_adjust: n.hijri_adjust, muezzin: n.muezzin,
      theme: n.theme, settings_theme: n.settings_theme,
      font_scale: n.font_scale,
      ramadan_mode: n.ramadan_mode, ramadan_reminder: n.ramadan_reminder,
      high_lat_rule: n.high_lat_rule, shortcut_toggle: n.shortcut_toggle,
      shortcut_stop: n.shortcut_stop, shortcut_error: n.shortcut_error,
      ramadan_reminder_error: n.ramadan_reminder_error,
      prayer_notification_error: n.prayer_notification_error,
      update_auto_check: n.update_auto_check,
      version: n.version || prev.version,
      tracking_enabled: n.tracking_enabled, tracking: n.tracking,
      monitor_name: n.monitor_name
    };
    Object.keys(GROUP_FIELDS).forEach(function (g) {
      if (canApply[g]) return;
      GROUP_FIELDS[g].forEach(function (f) { next[f] = prev[f]; });
    });
    // ramadan_reminder_error rides with the feature group.
    if (!canApply.feature) {
      next.ramadan_reminder_error = prev.ramadan_reminder_error;
    }
    if (!canApply.alert) {
      next.prayer_notification_error = prev.prayer_notification_error;
    }
    // Tracking baseline/merge (round-6 #1). An applied payload
    // IS Rust's truth: it becomes the baseline. An external
    // refresh (settings-changed broadcast) arriving while a
    // local tracking change is unacknowledged merges instead
    // of being dropped whole: external marks land, the local
    // diff against the baseline survives, and the baseline
    // advances to the external truth. Save responses and
    // failure refreshes never merge — their snapshot may
    // predate the external mark and would revert it.
    var trackingMerged = false;
    if (canApply.tracking) {
      trackingBaseline = cloneTracking(n.tracking);
      trackingBaselineEnabled = n.tracking_enabled;
    } else if (meta && meta.external && isDirty('tracking')
        && seq >= groupWatermark.tracking) {
      next.tracking = mergeTracking(n.tracking, prev.tracking,
        trackingBaseline);
      // The enabled flag merges too when the local side did
      // not change it; a local flip stays dirty and wins.
      if (prev.tracking_enabled === trackingBaselineEnabled) {
        next.tracking_enabled = n.tracking_enabled;
      }
      trackingBaseline = cloneTracking(n.tracking);
      trackingBaselineEnabled = n.tracking_enabled;
      trackingMerged = true;
    }
    state.shell = next;
    var s = state.shell;
    if (canApply.reminder) el['chk-reminder'].checked = s.reminder_enabled;
    // A select whose change request is still in flight keeps the
    // user's chosen value; the request's own settle handler (or a
    // refresh after superseded) reconciles it with Rust's truth.
    if (!pendingAsr) {
      if (canApply.asr) el['sel-asr-school'].value = String(s.asr_school);
    } else if (pendingAsrValue !== null) {
      el['sel-asr-school'].value = String(pendingAsrValue);
    }
    if (canApply.alert) {
      el['chk-adhan'].checked = s.adhan_enabled;
      document.querySelectorAll('[data-adhan-prayer]').forEach(function (box) {
        box.checked = s.adhan_prayers[box.dataset.adhanPrayer] !== false;
      });
      if (!sliderDragging.volume) {
        el['rng-adhan-volume'].value = String(Math.round(s.adhan_volume * 100));
      }
      el['chk-prayer-notification'].checked = s.prayer_notification_enabled;
      el['sel-dst-mode'].value = s.dst_mode;
    }
    if (canApply.ui) {
      el['sel-language'].value = s.language;
      el['sel-muezzin'].value = s.muezzin;
      el['sel-theme'].value = s.theme;
      el['sel-settings-theme'].value = s.settings_theme;
      if (!sliderDragging.font) {
        el['rng-font-scale'].value = String(Math.round(s.font_scale * 100));
      }
      el['sel-hijri-adjust'].value = String(s.hijri_adjust);
    }
    if (!pendingMethod) {
      if (canApply.method) {
        el['sel-calc-method'].value = s.calc_method === null ? 'auto' : String(s.calc_method);
      }
    } else if (pendingMethodValue !== undefined) {
      el['sel-calc-method'].value = pendingMethodValue === null
        ? 'auto' : String(pendingMethodValue);
    }
    if (canApply.feature) {
      el['sel-ramadan-mode'].value = s.ramadan_mode;
      el['chk-ramadan-reminder'].checked = s.ramadan_reminder;
      el['sel-high-lat'].value = s.high_lat_rule;
      // Never clobber a shortcut field the user is editing right
      // now (a save response for another section must not eat
      // their text). A pending feature change is already covered
      // by canApply.feature being false.
      if (document.activeElement !== el['input-shortcut-toggle']) {
        el['input-shortcut-toggle'].value = s.shortcut_toggle;
      }
      if (document.activeElement !== el['input-shortcut-stop']) {
        el['input-shortcut-stop'].value = s.shortcut_stop;
      }
      renderShortcutError();
      el['chk-auto-update'].checked = s.update_auto_check;
    }
    el['about-version'].textContent = s.version || '0.1.0';
    if (canApply.tracking || trackingMerged) {
      el['chk-tracking'].checked = s.tracking_enabled;
    }
    if (canApply.autostart) el['chk-autostart'].checked = s.autostart;
    if (canApply.tray) el['chk-tray'].checked = s.tray_visible;
    // Defensive location/scale from a shell payload that carries them.
    absorbLocation(payload);
    shellLoaded = true;
    setControlsEnabled(true);
    renderTracking();
    // Round 13 small: a broadcast echo of our own save is
    // not a monitor event — forcing a list_monitors read
    // on every external shell made every save pay it.
    // Force only when the saved monitor actually changed
    // externally (its name may be new to the cached
    // list); first load / language change / failure
    // retry / opening Appearance still read fresh inside
    // renderMonitors / showSection.
    renderMonitors(!!(meta && meta.external
      && prev.monitor_name !== next.monitor_name));
    renderOffsets();
    applyLanguage();
    renderShell();
    return true;
  }

  // A save landed: acknowledge its group generation, then apply
  // the snapshot under dirty/watermark protection. Groups with a
  // newer pending change keep their local values; their own save
  // (already debounced or in flight) sends them next.
  function applyShellFromSave(seq, shell, group, gen) {
    if (group) {
      ackGroup(group, gen);
      if (seq > groupWatermark[group]) groupWatermark[group] = seq;
    }
    applyShell(shell, { seq: seq });
    notifyWidget();
    // An external change was seen while tracking was dirty
    // (round-6 #1): this save's snapshot may predate it, so
    // re-read once now that tracking is acknowledged. The
    // re-read never notifies, so this cannot echo-loop; the
    // broadcast echo of the notify above coalesces with it.
    if (externalTrackingReread && !isDirty('tracking')) {
      externalTrackingReread = false;
      Promise.resolve().then(function () { onSettingsChanged({}); });
    }
  }

  function todayTracking() {
    return state.shell.tracking[L.dateKey(now())]
      || { fajr: false, dhuhr: false, asr: false, maghrib: false, isha: false };
  }
  function renderTracking() {
    var on = state.shell.tracking_enabled;
    el['tracking-body'].hidden = !on;
    if (!on) {
      // Round-8 small: disabling tracking while a prayer
      // checkbox holds focus must not drop focus to nowhere —
      // hand it to the tracking toggle itself.
      var hadFocus = false;
      el['tracking-checks']
        .querySelectorAll('[data-tracking-prayer]')
        .forEach(function (box) {
          if (document.activeElement === box) hadFocus = true;
        });
      if (hadFocus && el['chk-tracking']
          && !el['chk-tracking'].disabled) {
        el['chk-tracking'].focus();
      }
      return;
    }
    var today = todayTracking();
    var wrap = el['tracking-checks'];
    // Rebuilding must not steal focus: remember which checkbox had
    // it and refocus its replacement.
    var focusedKey = null;
    wrap.querySelectorAll('[data-tracking-prayer]').forEach(function (box) {
      if (document.activeElement === box) focusedKey = box.dataset.trackingPrayer;
    });
    wrap.textContent = '';
    L.PRAYERS.forEach(function (key) {
      var label = document.createElement('label');
      var box = document.createElement('input');
      box.type = 'checkbox'; box.checked = today[key] === true;
      box.disabled = !shellLoaded || backupBusy;
      box.dataset.trackingPrayer = key;
      box.addEventListener('change', function () { toggleTracking(key, box.checked); });
      var span = document.createElement('span');
      span.textContent = prayerName(key);
      label.appendChild(box); label.appendChild(span);
      wrap.appendChild(label);
      if (key === focusedKey) box.focus();
    });
    var stats = L.trackingStats(state.shell.tracking, now());
    el['tracking-stats'].textContent =
      t('todayCount') + ': ' + stats.today + '/5 · '
      + t('streak') + ': ' + stats.streak + ' · '
      + t('last7') + ': ' + stats.last7 + '% · '
      + t('last30') + ': ' + stats.last30 + '%';
  }
  // Per-prayer tracking contract (round-7 #1): three separate
  // operations, none of which can stomp the other window —
  // 'day' sends ONLY the one prayer toggled (never `enabled`,
  // never a whole day), 'toggle' sends only the enabled flag,
  // 'reset' sends nothing. A mark that Rust refuses because
  // tracking was disabled from the other window
  // (tracking_disabled) re-reads below and the optimistic
  // check disappears; it never re-enables tracking.
  function saveTracking(kind, gen, dk, prayer, value) {
    if (!invoke) {
      ackGroup('tracking', gen);
      clearSectionMessageIf('ramadan', SAVE_ANSWERED_KEYS);
      persistSettings(); renderTracking(); return;
    }
    // Round-12 contract: counter captured at the click,
    // sent with every tracking command; unknown at the
    // click fails visibly after a refresh (round 13),
    // never written with a post-refresh counter.
    var startCount = knownImportCount();
    var command = kind === 'day' ? 'set_tracking_prayer'
      : kind === 'reset' ? 'reset_tracking' : 'set_tracking_enabled';
    var args = kind === 'day'
      // Day captured at toggle time (round-5 small): a mark
      // made just before midnight lands on that day even if
      // the save settles after midnight.
      ? { dateKey: dk, prayer: prayer, value: value }
      : kind === 'reset' ? {}
      : { enabled: state.shell.tracking_enabled };
    function run(count) {
      var seq = ++saveSeq;
      args.expectedImportCount = count;
      return invoke(command, args).then(function (shell) {
        applyShellFromSave(seq, shell, 'tracking', gen);
        clearSectionMessageIf('ramadan', SAVE_ANSWERED_KEYS);
      }).catch(function (err) {
        failGroup('tracking', gen);
        if (groupGen.tracking === gen) {
          refreshShell();
          var key = saveRustErrorKey(err, 'saveFailed');
          setSectionMessage('ramadan', t(key),
            function () { return t(key); }, key);
        }
        throw err; // flushPendingSaves aborts export/import on it
      });
    }
    if (startCount !== null) return trackSave(run(startCount), 'tracking', gen);
    return trackSave(ensureImportCount(startCount).then(function (count) {
      if (groupGen.tracking !== gen) return undefined;
      if (count === null) {
        failGroup('tracking', gen);
        refreshShell();
        setSectionMessageKey('ramadan', 'saveFailed');
        throw 'import_count_unknown';
      }
      return run(count);
    }), 'tracking', gen);
  }
  function toggleTracking(key, value) {
    var gen = markDirty('tracking');
    var dk = L.dateKey(now());
    if (!state.shell.tracking[dk]) {
      state.shell.tracking[dk] = { fajr: false, dhuhr: false,
        asr: false, maghrib: false, isha: false };
    }
    state.shell.tracking[dk][key] = value;
    renderTracking();
    saveTracking('day', gen, dk, key, value);
  }

  // Autostart/tray toggle save under the round-12
  // expected-count contract: counter captured at the
  // click; unknown at the click fails visibly after a
  // refresh (round 13), never written blind.
  // The checkbox value is captured at the click too, so
  // a flip during the refresh is a newer gen that owns
  // the group and this save stands down.
  function saveShellToggle(group, command, argKey, value, gen) {
    var startCount = knownImportCount();
    function run(count) {
      var seq = ++saveSeq;
      var args = { expectedImportCount: count };
      args[argKey] = value;
      return invoke(command, args)
        .then(function (shell) {
          applyShellFromSave(seq, shell, group, gen);
          clearSectionMessageIf('appearance', SAVE_ANSWERED_KEYS);
        })
        .catch(function (err) {
          failGroup(group, gen);
          if (groupGen[group] === gen) {
            refreshShell();
            setSectionMessageKey('appearance',
              saveRustErrorKey(err, 'saveFailed'));
          }
          throw err; // flushPendingSaves aborts export/import
        });
    }
    if (startCount !== null) return trackSave(run(startCount), group, gen);
    return trackSave(ensureImportCount(startCount).then(function (count) {
      if (groupGen[group] !== gen) return undefined;
      if (count === null) {
        failGroup(group, gen);
        refreshShell();
        setSectionMessageKey('appearance', 'saveFailed');
        throw 'import_count_unknown';
      }
      return run(count);
    }), group, gen);
  }

  var monitorsCacheKey = null;
  var monitorsCacheList = null;
  var monitorsFailedShown = false;
  var monitorsReqSeq = 0;
  // Round 12 small: list_monitors is not re-invoked on
  // every shell payload (every save response used to pay
  // it), and overlapping reads are order-guarded — only
  // the newest request may paint, so a slow older reply
  // cannot resurrect a stale list/selection or clear a
  // newer failure. A read happens when forced (saved
  // monitor changed externally, Appearance section
  // shown — round 13: not on every broadcast echo), when no
  // list has landed yet, when the language changed (the
  // Automatic label), or after a failure (retry on the
  // next shell). Selection still follows monitor_name
  // from the cached list on every call.
  function renderMonitors(force) {
    var sel = el['sel-monitor'];
    if (!invoke) {
      if (monitorsCacheKey === 'dev|' + lang()) return;
      monitorsCacheKey = 'dev|' + lang();
      sel.textContent = '';
      var o = document.createElement('option');
      o.value = ''; o.textContent = t('monitorAuto');
      sel.appendChild(o);
      return;
    }
    function paintSelection(monitors) {
      if (document.activeElement === sel) return;
      // A saved monitor that is currently disconnected is
      // not among the options: show «Automatic» instead of
      // a blank select (round-5 small). The saved name is
      // kept in state, so it reappears when reconnected;
      // only an explicit user choice rewrites it.
      var known = (monitors || []).some(function (m) {
        return m.name === state.shell.monitor_name;
      });
      sel.value = known ? state.shell.monitor_name : '';
    }
    var langChanged = monitorsCacheKey !== null
      && monitorsCacheKey.indexOf(lang() + '|') !== 0;
    if (!force && monitorsCacheList !== null && !langChanged
        && !monitorsFailedShown) {
      paintSelection(monitorsCacheList);
      return;
    }
    var req = ++monitorsReqSeq;
    invoke('list_monitors').then(function (monitors) {
      if (req !== monitorsReqSeq) return; // stale reply
      monitorsFailedShown = false;
      monitorsCacheList = monitors || [];
      // Round-11 small 2: the failure line goes with the
      // failure — a later successful read clears it.
      clearSectionMessageIf('appearance', ['monitorsFailed']);
      // Rebuild only when the list/language actually changed, so a
      // save response never steals focus from the select.
      var key = lang() + '|' + JSON.stringify(monitorsCacheList);
      if (key !== monitorsCacheKey) {
        monitorsCacheKey = key;
        sel.textContent = '';
        var auto = document.createElement('option');
        auto.value = ''; auto.textContent = t('monitorAuto');
        sel.appendChild(auto);
        monitorsCacheList.forEach(function (m) {
          var opt = document.createElement('option');
          opt.value = m.name;
          opt.textContent = m.name + ' (' + m.width + '×' + m.height + ')'
            + (m.primary ? ' ★' : '');
          sel.appendChild(opt);
        });
      }
      paintSelection(monitorsCacheList);
    }).catch(function () {
      if (req !== monitorsReqSeq) return; // stale reply
      // Visible, not silent (once, not on every save response):
      // the select keeps whatever it had.
      if (!monitorsFailedShown) {
        monitorsFailedShown = true;
        setSectionMessageKey('appearance', 'monitorsFailed');
      }
    });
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
    // A pending method choice wins over the still-applied state:
    // rebuilding options (applyLanguage inside applyShell) must
    // not silently revert the select to the old method while
    // Rust decides (round 4, item 2). The settle handler resets
    // it to the applied value on success/failure.
    var shown = pendingMethod && pendingMethodValue !== undefined
      ? pendingMethodValue : state.shell.calc_method;
    sel.value = shown === null ? 'auto' : String(shown);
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
    // Rebuilding must not steal focus from the +/- button in use.
    var focusedBtn = null;
    wrap.querySelectorAll('[data-offset-btn]').forEach(function (btn) {
      if (document.activeElement === btn) focusedBtn = btn.dataset.offsetBtn;
    });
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
      // At the ±30 limit the button that cannot move the
      // value is disabled (round 12 small): pressing it
      // used to dirty + save + possibly fail with no
      // actual change.
      minus.disabled = !shellLoaded || backupBusy
        || (state.shell.offsets[key] || 0) <= -30;
      minus.dataset.offsetBtn = key + ':-1';
      minus.setAttribute('aria-label',
        prayerName(key) + ' -1 ' + t('minutes'));
      var val = document.createElement('span');
      val.className = 'offset-val'; val.dir = 'ltr';
      var v = state.shell.offsets[key] || 0;
      val.textContent = (v > 0 ? '+' : '') + v + ' ' + t('minutes');
      var plus = document.createElement('button');
      plus.type = 'button'; plus.textContent = '+';
      plus.disabled = !shellLoaded || backupBusy
        || (state.shell.offsets[key] || 0) >= 30;
      plus.dataset.offsetBtn = key + ':1';
      plus.setAttribute('aria-label',
        prayerName(key) + ' +1 ' + t('minutes'));
      minus.addEventListener('click', function () { changeOffset(key, -1); });
      plus.addEventListener('click', function () { changeOffset(key, 1); });
      ctl.appendChild(minus); ctl.appendChild(val); ctl.appendChild(plus);
      row.appendChild(name); row.appendChild(ctl);
      wrap.appendChild(row);
      if (focusedBtn === key + ':-1') {
        (minus.disabled ? plus : minus).focus();
      }
      if (focusedBtn === key + ':1') {
        (plus.disabled ? minus : plus).focus();
      }
    });
  }
  function changeOffset(key, delta) {
    var current = state.shell.offsets[key] || 0;
    var value = Math.min(30, Math.max(-30, current + delta));
    if (value === current) {
      // Already at the limit: no dirty, no save, no
      // save-failure for a change that never happened —
      // just say the limit is reached.
      setSectionMessageKey('location', 'offsetLimit');
      return;
    }
    markDirty('ui');
    var next = Object.assign({}, state.shell.offsets);
    next[key] = value;
    state.shell.offsets = next;
    renderOffsets(); saveUiSettings('location');
  }

  // Honest notes created via JS (HTML is another owner's file):
  // Fajr recording is the same for every muezzin; empty shortcut
  // field means disabled.
  var muezzinNote = null;
  var shortcutHint = null;
  var geoMacNote = null;
  var ramadanReminderNote = null;
  var prayerNotificationNote = null;
  function ensureNotes() {
    if (isMac && !geoMacNote && el['btn-current-location']) {
      // wry has no macOS geolocation: hide the button and say so
      // honestly instead of a promise that fails. Search (and any
      // saved coordinates) keep working exactly as before.
      el['btn-current-location'].hidden = true;
      el['btn-current-location'].disabled = true;
      geoMacNote = document.createElement('p');
      geoMacNote.className = 'about-text';
      var btn = el['btn-current-location'];
      btn.parentNode.insertBefore(geoMacNote, btn.nextSibling);
    }
    if (geoMacNote) geoMacNote.textContent = t('geoMacUnavailable');
    if (!muezzinNote && el['sel-muezzin']) {
      muezzinNote = document.createElement('p');
      muezzinNote.className = 'about-text';
      var row = el['sel-muezzin'].closest('.row') || el['sel-muezzin'].parentNode;
      if (row && row.parentNode) row.parentNode.insertBefore(muezzinNote, row.nextSibling);
    }
    if (!shortcutHint && el['shortcut-error']) {
      shortcutHint = document.createElement('p');
      shortcutHint.className = 'about-text';
      el['shortcut-error'].parentNode.insertBefore(
        shortcutHint, el['shortcut-error']);
    }
    if (!ramadanReminderNote && el['chk-ramadan-reminder']) {
      // ShellState.ramadan_reminder_error, right under the iftar
      // toggle: when Rust refuses the notification permission it
      // keeps the reminder at its previous value, so the checkbox
      // visibly reverts — this line says why, never a silent
      // rebound. .message:empty is display:none, so the approved
      // look is intact while there is no error.
      ramadanReminderNote = document.createElement('p');
      ramadanReminderNote.className = 'message';
      ramadanReminderNote.setAttribute('role', 'status');
      var ramadanRow = el['chk-ramadan-reminder'].closest('.row')
        || el['chk-ramadan-reminder'].parentNode;
      if (ramadanRow && ramadanRow.parentNode) {
        ramadanRow.parentNode.insertBefore(
          ramadanReminderNote, ramadanRow.nextSibling);
      }
    }
    if (ramadanReminderNote) {
      ramadanReminderNote.textContent = state.shell.ramadan_reminder_error
        ? t('ramadanReminderFailed') : '';
    }
    if (!prayerNotificationNote && el['chk-prayer-notification']) {
      // Mirror of the iftar note for the prayer-notification
      // toggle: a refused permission keeps the previous value
      // and this line says why (round-5 #4).
      prayerNotificationNote = document.createElement('p');
      prayerNotificationNote.className = 'message';
      prayerNotificationNote.setAttribute('role', 'status');
      var prayerRow = el['chk-prayer-notification'].closest('.row')
        || el['chk-prayer-notification'].parentNode;
      if (prayerRow && prayerRow.parentNode) {
        prayerRow.parentNode.insertBefore(
          prayerNotificationNote, prayerRow.nextSibling);
      }
    }
    if (prayerNotificationNote) {
      // Dedicated key (round-6 small): this note used to show
      // the iftar reminder's text verbatim in all six languages.
      prayerNotificationNote.textContent =
        state.shell.prayer_notification_error
          ? t('prayerNotificationFailed') : '';
    }
    if (muezzinNote) muezzinNote.textContent = t('fajrAdhanNote');
    if (shortcutHint) shortcutHint.textContent = t('shortcutEmptyHint');
  }

  function applyLanguage() {
    var l = lang();
    ensureSectionMessages();
    ensureNotes();
    document.documentElement.lang = l;
    var meta = I.LANGS.filter(function (x) { return x.id === l; })[0];
    document.documentElement.dir = meta ? meta.dir : 'rtl';
    document.body.dataset.theme = state.shell.settings_theme;
    // Font-size setting reflects in this window too (CSS scales
    // font sizes by --font-scale; 1 = the approved look exactly).
    document.documentElement.style.setProperty(
      '--font-scale', String(state.shell.font_scale || 1));
    document.title = 'Meeqat — ' + t('settings');
    document.querySelectorAll('[data-i18n]').forEach(function (node) {
      node.textContent = t(node.dataset.i18n);
    });
    document.querySelectorAll('[data-i18n-aria]').forEach(function (node) {
      node.setAttribute('aria-label', t(node.dataset.i18nAria));
    });
    // An armed import confirmation is not a static label: the
    // data-i18n pass above reset its button, so restore the armed
    // text + summary in the new language instead of wiping them.
    if (importArmedUntil > Date.now() && importArmRender) {
      el['btn-import-settings'].textContent = t('importConfirmBtn');
      importArmMessage = importArmRender();
      setSectionMessage('shortcuts', importArmMessage, function () {
        return importArmRender ? importArmRender() : importArmMessage;
      }, 'importSummary');
    }
    renderUpdateStatus();
    // Section messages + shortcut error follow the new
    // language (round-10 small 2). The armed-import block
    // above already refreshed its summary; re-rendering it
    // again here is the same text.
    renderSectionMessages();
    renderShortcutError();
    if (window.MeeqatSettingsError) window.MeeqatSettingsError.refresh();
    document.querySelectorAll('[data-prayer-name]').forEach(function (node) {
      node.textContent = prayerName(node.dataset.prayerName);
    });
    el['input-city'].placeholder = t('city');
    el['input-country'].placeholder = t('country');
    renderCurrentLocation();
    buildLanguageOptions(); buildMethodOptions(); buildMuezzinOptions();
    renderOffsets(); renderTracking(); renderShell();
  }

  // Round 12 small: a debounced save remembers EVERY
  // section that changed inside the debounce window, not
  // only the last one — its success/failure message then
  // settles in each of those sections, so e.g. a language
  // change (Appearance) followed quickly by an offset
  // change (Location) does not lose the Appearance
  // outcome. flush() keeps the debounce contract
  // flushPendingSaves relies on.
  function makeSectionSaver(doSave) {
    var pendingSections = [];
    // Round 13 medium 4: the import counter is captured
    // at the FIRST change of the debounce window (the
    // click), not when the debounced save finally runs —
    // an import applying inside the window (its broadcast
    // refresh updates the known counter) must refuse this
    // save in Rust, not bless its pre-import values with
    // the new counter.
    var pendingCount = null;
    var debounced = S.debounce(function (sections, count) {
      pendingSections = [];
      pendingCount = null;
      return doSave(sections, count);
    }, 300);
    var saver = function (section) {
      if (!pendingSections.length) pendingCount = knownImportCount();
      if (section && pendingSections.indexOf(section) < 0) {
        pendingSections.push(section);
      }
      debounced(pendingSections.slice(), pendingCount);
    };
    saver.flush = function () { return debounced.flush(); };
    saver.pending = function () { return debounced.pending(); };
    return saver;
  }
  function sectionsOf(section, fallback) {
    if (Array.isArray(section) && section.length) return section;
    return [section || fallback];
  }
  function clearSaveAnswered(sections) {
    sections.forEach(function (section) {
      clearSectionMessageIf(section, SAVE_ANSWERED_KEYS);
    });
  }
  function doSaveUiSettings(section) {
    if (!shellLoaded) return;
    var sections = sectionsOf(section, 'appearance');
    var gen = groupGen.ui;
    if (!invoke) {
      ackGroup('ui', gen);
      clearSaveAnswered(sections);
      persistSettings(); applyLanguage(); return;
    }
    var seq = ++saveSeq;
    return trackSave(invoke('set_ui_settings', {
      language: state.shell.language, offsets: state.shell.offsets,
      hijriAdjust: state.shell.hijri_adjust, muezzin: state.shell.muezzin,
      theme: state.shell.theme,
      settingsTheme: state.shell.settings_theme,
      fontScale: state.shell.font_scale
    }).then(function (shell) {
      applyShellFromSave(seq, shell, 'ui', gen);
      clearSaveAnswered(sections);
    }).catch(function (err) {
      failGroup('ui', gen);
      // A newer change is already pending: its save re-sends the
      // latest values and reports its own outcome, so this older
      // failure neither reverts controls nor shows a stale error.
      if (groupGen.ui === gen) {
        refreshShell();
        sections.forEach(function (s) {
          setSectionMessageKey(s, rustErrorKey(err, 'saveFailed'));
        });
      }
      // Rethrow: flushPendingSaves must SEE the failure so an
      // export/import waiting on this save aborts instead of
      // silently capturing the pre-save state. trackSave's
      // handler keeps this from being an unhandled rejection
      // for callers that ignore the promise.
      throw err;
    }), 'ui', gen);
  }
  var saveUiSettings = makeSectionSaver(doSaveUiSettings);

  // Resolves true when Rust answered (even if the snapshot
  // was dropped as stale — a newer one already applied),
  // false when get_shell_state itself failed. Round-8 #2:
  // the partial-import path needs that distinction instead of
  // silently re-enabling stale controls.
  // Round 13 suspect: in-flight guard. A hung
  // get_shell_state used to accumulate a fresh refresh
  // every 30 s interval (and on every save failure /
  // broadcast) with no bound. Now concurrent callers
  // share the one in-flight read; an external
  // (broadcast) caller arriving mid-read queues exactly
  // ONE shared follow-up — its snapshot may predate the
  // external change — and further callers join that
  // same follow-up instead of piling up.
  // Round 14 suspect: the merge itself had no timeout — one
  // hung get_shell_state blocked every later refresh forever
  // (controls disabled if it was the first load, external
  // changes never applied, unknown-counter saves hanging
  // instead of failing visibly). A read that does not settle
  // within REFRESH_SHELL_TIMEOUT_MS is abandoned: callers
  // resolve false (the failure path), the in-flight slot is
  // freed for the next retry/broadcast, a queued external
  // follow-up still runs, and the late reply — if it ever
  // lands — is never applied over newer state.
  var REFRESH_SHELL_TIMEOUT_MS = 15000;
  var refreshShellInFlight = null;
  var refreshShellQueued = null;
  function refreshShell(external) {
    if (!invoke) { renderShell(); return Promise.resolve(true); }
    if (refreshShellInFlight) {
      if (external && !refreshShellQueued) {
        refreshShellQueued = refreshShellInFlight.then(function () {
          refreshShellQueued = null;
          return refreshShell(true);
        });
      }
      return refreshShellQueued || refreshShellInFlight;
    }
    // Snapshot seq at request time: a save that lands while this
    // refresh is in flight must not be overwritten by the older
    // snapshot, and dirty groups are protected inside applyShell
    // (round 4, item 1 — refreshShell was the same hole).
    // external=true only for the settings-changed broadcast:
    // that payload may merge tracking (round-6 #1).
    var seq = saveSeq;
    // Abandonment race on THIS window's timer (the flush
    // deadline pattern): whichever settles first wins, the
    // losing late reply/rejection is consumed and ignored.
    var run = new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        var err = new Error('timeout');
        err.code = 'timeout';
        reject(err);
      }, REFRESH_SHELL_TIMEOUT_MS);
      invoke('get_shell_state').then(function (shell) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(shell);
      }, function (err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
    }).then(function (shell) {
      applyShell(shell, { seq: seq, external: !!external });
      clearSectionMessageIf('location', ['shellLoadFailed']);
      return true;
    }).catch(function () {
      // Failure or timeout (round 14): the slot frees below
      // either way. Before first load this leaves controls
      // disabled; say why (the 30s retry in init keeps trying
      // with a FRESH read now). After load, a failed refresh
      // is already covered by the save-failure message.
      if (!shellLoaded) {
        setPanelMessageKey('loadStateFailed', 'shellLoadFailed');
      }
      return false;
    });
    var slot = run.then(function (ok) {
      // Only this read's own slot: a late settle must never
      // clear a newer read that replaced it after a timeout.
      if (refreshShellInFlight === slot) refreshShellInFlight = null;
      return ok;
    }, function () {
      if (refreshShellInFlight === slot) refreshShellInFlight = null;
      return false;
    });
    refreshShellInFlight = slot;
    return refreshShellInFlight;
  }

  // External settings change (round-5 #1): the widget marked
  // tracking / flipped autostart/tray / resized while this
  // window is open. Re-read shell state under the same
  // dirty-group protection as every refresh, so unacknowledged
  // local edits survive and acknowledged groups (tracking,
  // autostart, tray, scale via absorbLocation) stop being
  // stale — a later tracking toggle here can no longer send
  // yesterday's whole day over the widget's mark. Coalesced:
  // our own saves echo back through notify_settings_changed,
  // and one queued re-read is enough; the refresh itself never
  // notifies, so no loop. Location is re-read only when it is
  // unknown or the event payload actually carries one —
  // shell-only changes do not trigger a load_state each save.
  var settingsChangedInFlight = false;
  var settingsChangedQueued = null;
  function onSettingsChanged(payload) {
    if (!invoke) return;
    if (settingsChangedInFlight) {
      settingsChangedQueued = payload || {};
      return;
    }
    settingsChangedInFlight = true;
    var carriesLocation = !!(payload
      && (payload.location_label !== undefined
        || payload.latitude !== undefined
        || payload.longitude !== undefined
        || payload.location_kind !== undefined));
    refreshShell(true).then(function () {
      // Tracking still unacknowledged: the merge kept the
      // local diff, but the pending save's response snapshot
      // may predate this external change — re-read once it
      // lands (applyShellFromSave). No notify here, ever:
      // handling the broadcast must not echo it back.
      if (isDirty('tracking')) externalTrackingReread = true;
      if (!state.locationKnown || carriesLocation) {
        return refreshLocationState(false, true);
      }
      return undefined;
    }).then(function () {}, function () {}).then(function () {
      settingsChangedInFlight = false;
      if (settingsChangedQueued) {
        var next = settingsChangedQueued;
        settingsChangedQueued = null;
        onSettingsChanged(next);
      }
    });
  }

  var syncing = false;
  // Location operations in flight (sync_location sent, or
  // a geolocation fix pending): export must not silently
  // capture the old place while one is outstanding
  // (round 12 small).
  var pendingLocationOps = 0;
  var syncSeq = 0;
  var syncActive = {};
  var syncActiveCount = 0;
  function setSyncing(on) {
    syncing = on;
    // A sync settling mid-backup must not re-enable its
    // buttons under the backup guard (round-6 small).
    el['btn-search'].disabled = on || backupBusy;
    el['btn-current-location'].disabled = on || isMac || backupBusy;
  }
  // Counted sync busy state (round 4 small): search stays
  // disabled until EVERY overlapping request settles, whichever
  // order they finish in — the newest ending first must not
  // re-enable it while an older sync is still running.
  function beginSync() {
    var token = ++syncSeq;
    syncActive[token] = true;
    syncActiveCount++;
    setSyncing(true);
    return token;
  }
  function endSync(token) {
    if (!syncActive[token]) return;
    delete syncActive[token];
    syncActiveCount--;
    if (syncActiveCount === 0) setSyncing(false);
  }
  function deviceTimezone() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
    } catch (e) { return null; }
  }
  // A resolved sync result is Rust confirming the location was
  // saved + applied — including source 'offline'/'partial', where
  // coordinates were persisted locally and sync finishes when the
  // network returns (Ahmed's decision, 23 Dec). Only here may the
  // appliedOffline message appear; never from a catch.
  // Location-CHOICE counter (round-10 medium 2): bumped
  // ONLY when a location is actually chosen/applied here —
  // a sync_location result (sentLocation present) or an
  // import. Asr/method results reuse applySyncResult for
  // their times payload but do not change the place, so
  // they must not bump it: doing so dropped a pending
  // «موقعي الحالي» fix and blamed a backup/import/newer
  // location that never happened. A slower
  // refreshLocationState (startup/import) still cannot
  // repaint an older place over a newer sync, because the
  // sync itself bumps.
  var locationGen = 0;
  // Round-11 medium 3: who bumped locationGen last — the
  // choice sequence of the sync that applied, or Infinity
  // for an import. A sync result that lands after the
  // counter moved is stale ONLY when the move was an import
  // or a NEWER sync choice; an earlier-started sync applying
  // first must not drop the user's later choice.
  var locationGenBumpSyncSeq = 0;
  var syncChoiceSeq = 0;
  function applySyncResult(result, sentLocation, choiceSeq) {
    if (!result) return false;
    // Older than the last applied payload (round-6 #2):
    // ignored entirely — no location, no message, no notify,
    // no locationGen bump. Absent generation stays accepted.
    if (!acceptGeneration(result)) return false;
    if (sentLocation) {
      locationGen++;
      locationGenBumpSyncSeq = typeof choiceSeq === 'number'
        ? choiceSeq : Infinity;
    }
    var absorbedPlace = absorbLocation(result);
    // Round 27 small 1: a sent city with no visible
    // content in either part is no evidence of a place —
    // it must neither derive a blank «\u200b\u200c،
    // \u200b» label nor reopen the known flag over a
    // cleared result (which would present the Benha
    // default). The search gate below already refuses
    // such input; this is the same rule at the
    // derivation, so no caller can reintroduce it.
    var sentEvidencesPlace = !!sentLocation;
    if (sentLocation && sentLocation.kind) {
      state.locationKind = sentLocation.kind;
      if (sentLocation.kind === 'coords') {
        state.latitude = sentLocation.latitude;
        state.longitude = sentLocation.longitude;
        if (!result.timezone && sentLocation.timezone) {
          state.timezone = sentLocation.timezone;
        }
      } else if (sentLocation.kind === 'city') {
        if (S.hasVisibleContent(sentLocation.city)
            && S.hasVisibleContent(sentLocation.country)) {
          if (!state.locationLabel) {
            // Round 25 small 1: the result explicitly
            // cleared the label, but Rust confirmed the
            // place the user just chose — name that place
            // (the same derivation settings.js uses,
            // edge-trimmed, round 27), never the Benha
            // default under the reopened known flag below.
            state.locationLabel = S.trimLabelEdges(sentLocation.city)
              + '، ' + S.trimLabelEdges(sentLocation.country);
          }
        } else {
          sentEvidencesPlace = false;
        }
      }
    }
    // Round 13 suspect: known only on evidence — a place
    // the user just chose, or a label/coords in the
    // payload. A bare timezone proves neither.
    if (absorbedPlace || sentEvidencesPlace) state.locationKnown = true;
    renderCurrentLocation();
    // A timezone change can move the tracking day: repaint it
    // so the checkboxes never show the previous zone's day.
    renderTracking();
    var appliedOffline = result.source === 'offline'
      || result.source === 'partial';
    if (sentLocation) {
      // A location choice settles the sync messages either
      // way — only those, never an unrelated unread entry.
      clearSectionMessageIf('location', SYNC_MESSAGE_KEYS);
      if (appliedOffline) {
        setPanelMessage(t('appliedOffline'),
          function () { return t('appliedOffline'); },
          'appliedOffline');
      }
    } else if (appliedOffline && !sectionMessageKeys.location) {
      // Round-11 small 5: an Asr/method result never clears
      // (or replaces) an unread location message; its offline
      // notice shows only on an empty panel. The Asr/method
      // handlers clear their own save-failure line first.
      setPanelMessage(t('appliedOffline'),
        function () { return t('appliedOffline'); }, 'appliedOffline');
    } else if (!appliedOffline) {
      // Round-11 review, simple gap 6: an online Asr/method
      // result confirms the place, so a stale appliedOffline
      // notice ("until sync confirms") clears — only that
      // key, never another unread location message.
      clearSectionMessageIf('location', ['appliedOffline']);
    }
    notifyWidget(); // widget re-reads times/location live
    return true;
  }
  function syncLocation(location) {
    // No `syncing` guard: the buttons are disabled while a sync
    // runs, and a geolocation result arriving after the user
    // changed method/school meanwhile must still apply (latest
    // wins in Rust's generation), never drop silently.
    // Round-8 #4: but never START a sync while a backup
    // operation runs — a geolocation fix that lands after an
    // import applied its location is the older action and
    // must not sync over the imported place. (A sync already
    // sent to Rust before the backup is Rust's import counter
    // to supersede, as before.)
    if (!shellLoaded || backupBusy) return;
    if (!invoke) { setPanelMessageKey('needNetFirst'); return; }
    // Coordinates carry the device timezone so Rust can save +
    // apply them locally even offline (local engine needs a zone;
    // the device zone is the honest local guess until sync).
    if (location.kind === 'coords' && !location.timezone) {
      location = Object.assign({}, location, { timezone: deviceTimezone() });
    }
    var n = now();
    var token = beginSync();
    pendingLocationOps++;
    // Round-11 medium 3: snapshot the location-choice counter
    // at start, like geolocation. A result (or failure)
    // delivered after an import applied its place — or after
    // a newer sync choice applied — is stale and dropped
    // whole: it must not repaint the old label/coordinates
    // over the imported place for the rest of the session
    // while the widget already moved.
    var choiceSeq = ++syncChoiceSeq;
    var syncLocationGen = locationGen;
    function syncStale() {
      return syncLocationGen !== locationGen
        && !(locationGenBumpSyncSeq < choiceSeq);
    }
    // Deliberately NOT trackSave: a city search waiting on the
    // network is not a settings save, so export/import must not
    // wait for it or abort on its failure (round 4, item 15).
    invoke('sync_location', {
      location: location, timezone: location.timezone || null,
      year: n.getFullYear(), month: n.getMonth() + 1
    }).then(function (result) {
      if (syncStale()) return;
      applySyncResult(result, location, choiceSeq);
    }).catch(function (err) {
      if (syncStale()) return;
      // 'superseded' = a newer location choice applied and
      // is on screen, so silence is honest. 'retry_exhausted'
      // (round-10 Rust contract) is NOT that: the sync gave
      // up without applying, so it falls through to the
      // mapped syncRetryFailed message below, never silence.
      if (err === 'superseded') return;
      // A rejection means Rust did NOT save/apply — say so plainly.
      // cache_save_failed / saved_location_save_failed get their
      // own message; city search offline still needs the network
      // first time; coordinates failing here is a save failure,
      // not success.
      var mapped = rustErrorMessage(err, '');
      setPanelMessageKey(mapped !== '' ? rustErrorKey(err, '')
        : err === 'offline' && location.kind !== 'coords'
        ? 'needNetFirst'
        : err === 'not_found' || err === 'invalid_location'
          ? 'notFound'
          : location.kind === 'coords' ? 'locationSaveFailed'
          : 'tempProblem');
    }).then(function () { pendingLocationOps--; endSync(token); },
      function () { pendingLocationOps--; endSync(token); });
  }

  function doSaveAlertSettings(section, capturedCount) {
    if (!shellLoaded) return;
    var sections = sectionsOf(section, 'adhan');
    // Round-12/13 contract: the applied-import counter
    // captured at the click (first change of the debounce
    // window, makeSectionSaver), before Rust may wait on
    // a notification-permission prompt inside the command
    // and before any refresh — so an import completing
    // during either wait refuses this save instead of
    // being stomped by it.
    var startCount = capturedCount === undefined
      ? knownImportCount() : capturedCount;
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
    var gen = groupGen.alert;
    if (!invoke) {
      Object.assign(state.shell, next);
      ackGroup('alert', gen);
      clearSaveAnswered(sections);
      persistSettings();
      return;
    }
    function run(count) {
      var seq = ++saveSeq;
      return invoke('set_alert_settings', {
        adhanEnabled: next.adhan_enabled,
        adhanPrayers: next.adhan_prayers,
        adhanVolume: next.adhan_volume,
        prayerNotificationEnabled: next.prayer_notification_enabled,
        dstMode: next.dst_mode,
        expectedImportCount: count
      }).then(function (shell) {
        applyShellFromSave(seq, shell, 'alert', gen);
        clearSaveAnswered(sections);
      }).catch(function (err) {
        failGroup('alert', gen);
        if (groupGen.alert === gen) {
          refreshShell();
          sections.forEach(function (s) {
            setSectionMessage(s, saveRustErrorMessage(err),
              function () { return saveRustErrorMessage(err); },
              saveRustErrorKey(err, 'saveFailed'));
          });
        }
        throw err; // flushPendingSaves aborts export/import on it
      });
    }
    if (startCount !== null) return trackSave(run(startCount), 'alert', gen);
    // Unknown at the click: refresh once to learn the
    // counter / repaint truth, then fail visibly — the
    // refreshed counter must never bless this pre-refresh
    // value (round 13 medium 4). A newer change during
    // the refresh owns the group and this save stands down.
    return trackSave(ensureImportCount(startCount).then(function (count) {
      if (groupGen.alert !== gen) return undefined;
      if (count === null) {
        failGroup('alert', gen);
        refreshShell();
        sections.forEach(function (s) {
          setSectionMessageKey(s, 'saveFailed');
        });
        throw 'import_count_unknown';
      }
      return run(count);
    }), 'alert', gen);
  }
  var saveAlertSettings = makeSectionSaver(doSaveAlertSettings);

  function shortcutProblemKey(problem) {
    return problem === 'duplicate' ? 'shortcutDuplicate'
      : problem === 'dangerous' ? 'shortcutDangerous'
      : problem === 'unknownkey' ? 'shortcutUnknownKey'
      : 'shortcutInvalid';
  }
  function shortcutProblemMessage(problem) {
    return t(shortcutProblemKey(problem));
  }
  // Round-11 small 6: the stored shortcut_error from Rust is
  // a raw code string ('dangerous_shortcut: Ctrl+C (needs
  // Ctrl, Alt or Super; ...)', several joined with '; ', or
  // '<accelerator>: <OS register error>'). It was painted
  // verbatim on reopen and never followed the language.
  // Map each segment to its translated message and drop the
  // raw detail entirely; an unrecognized segment is a
  // registration failure, said in the UI language.
  function storedShortcutErrorMessage() {
    var raw = state.shell.shortcut_error;
    if (!raw || typeof raw !== 'string') return '';
    var messages = [];
    function add(key) {
      var message = t(key);
      if (messages.indexOf(message) < 0) messages.push(message);
    }
    // Round 12 small: real forms the old parser dropped
    // silently — accelerators with spaces around '+'
    // ('Ctrl + Alt + M: ...'), punctuation keys
    // ('Ctrl+Alt+;: ...', 'Ctrl+Alt+,: ...', backquote),
    // a bare key name, and a plain OS error with no
    // accelerator prefix at all. Normalize the semicolon
    // KEY first so segment splitting cannot tear it, then
    // classify each segment; explanation fragments of a
    // known code (parenthesized text after its ';') are
    // still never shown, and anything unrecognized that
    // is not such a fragment is a registration failure in
    // the UI language — never silence, never raw detail.
    var normalized = raw
      .replace(/\+;(?=:)/g, '+Semicolon')
      .replace(/(^|;\s*);(?=:)/g, '$1Semicolon');
    var sawKnownCode = false;
    normalized.split(';').forEach(function (segment) {
      var seg = segment.trim();
      if (!seg) return;
      if (seg.indexOf('duplicate_shortcut') === 0) {
        sawKnownCode = true; add('shortcutDuplicate'); return;
      }
      if (seg.indexOf('dangerous_shortcut') === 0) {
        sawKnownCode = true; add('shortcutDangerous'); return;
      }
      if (seg.indexOf('invalid_shortcut') === 0) {
        sawKnownCode = true; add('shortcutInvalid'); return;
      }
      // '<accelerator>: <OS register error>' — the prefix
      // may carry spaces and punctuation keys.
      var colon = seg.indexOf(':');
      var prefix = colon > 0 ? seg.slice(0, colon).trim() : '';
      var acceleratorLike = !!prefix
        && prefix.length <= 64
        && /^[A-Za-z0-9+ \-\[\]\\',./`=]+$/.test(prefix)
        && (prefix.indexOf('+') >= 0
          || /^[A-Za-z][A-Za-z0-9]*$/.test(prefix));
      if (acceleratorLike) { add('shortcutRegisterFailed'); return; }
      // Parenthesized explanation fragment of a known code
      // segment (its text contains ';'): not shown, and
      // not a second failure.
      if (sawKnownCode && (seg.indexOf(')') >= 0
          || /^[a-z]/.test(seg))) {
        return;
      }
      add('shortcutRegisterFailed');
    });
    if (!messages.length) add('shortcutRegisterFailed');
    return messages.join(' ');
  }
  function renderShortcutError() {
    if (!el['shortcut-error']) return;
    el['shortcut-error'].textContent = shortcutProblem
      ? shortcutProblemMessage(shortcutProblem)
      : storedShortcutErrorMessage();
  }
  function doSaveFeatureSettings(section, capturedCount) {
    if (!shellLoaded) return;
    var sections = sectionsOf(section, 'shortcuts');
    // Round-12/13 contract: the applied-import counter
    // captured at the click (first change of the debounce
    // window), before Rust may wait on a notification-
    // permission prompt for the iftar reminder inside the
    // command and before any refresh. The permission/
    // shortcut retries below reuse this same count (it
    // rides in the payload body), so an import completing
    // during the wait refuses the retry too instead of
    // being stomped by pre-import values.
    var startCount = capturedCount === undefined
      ? knownImportCount() : capturedCount;
    var toggle = el['input-shortcut-toggle'].value.trim();
    var stop = el['input-shortcut-stop'].value.trim();
    // Empty field = shortcut deliberately disabled (kept as '').
    // An invalid shortcut must NOT block the rest of the section
    // (Ramadan / high-latitude rule / update check) — including
    // when the STORED shortcut itself is the invalid one (backup /
    // hand-edited file, round 3 item 14): each side is sent as
    // typed only when valid (normalized to the exact text
    // global-hotkey accepts, e.g. Win+Alt+M -> Alt+Super+M),
    // otherwise the last stored value when THAT is valid, else ''
    // (disabled) so Rust never refuses the whole section before
    // saving anything. The error shows and the typed text stays
    // in the fields for fixing — checkboxes never silently revert.
    var gen = groupGen.feature;
    var opts = { mac: isMac };
    var problem = S.validateShortcuts(toggle, stop, opts);
    var problemMsg = problem ? shortcutProblemMessage(problem) : '';
    var storedToggle = state.shell.shortcut_toggle;
    var storedStop = state.shell.shortcut_stop;
    // typed=true when the sent value is the user's own valid
    // text (empty = deliberately disabled); typed=false when it
    // fell back to the stored value or to disabled.
    function sendable(typed, stored) {
      if (!S.validateShortcut(typed, opts)) {
        return { value: S.normalizeShortcutText(typed, opts), typed: true };
      }
      if (!S.validateShortcut(stored, opts)) {
        return { value: S.normalizeShortcutText(stored, opts), typed: false };
      }
      return { value: '', typed: false };
    }
    var toggleSide = sendable(toggle, storedToggle);
    var stopSide = sendable(stop, storedStop);
    var sendToggle = toggleSide.value;
    var sendStop = stopSide.value;
    function pairDuplicate(a, b) {
      return !!(a && b
        && S.canonicalShortcut(a, opts) === S.canonicalShortcut(b, opts));
    }
    // Check the pair actually SENT, not only the typed pair
    // (round 4, item 16): a corrupt typed side falls back to its
    // stored value, which can equal the other side's valid typed
    // value — sending that duplicate made Rust refuse and the
    // retry then disabled BOTH. The valid typed side always
    // survives; the fallback side is the one dropped.
    if (pairDuplicate(sendToggle, sendStop)) {
      if (problem === 'duplicate'
          && !S.validateShortcuts(storedToggle, storedStop, opts)) {
        // Both typed sides valid but equal: keep the stored pair.
        sendToggle = S.normalizeShortcutText(storedToggle, opts);
        sendStop = S.normalizeShortcutText(storedStop, opts);
      } else if (toggleSide.typed && !stopSide.typed) {
        sendStop = '';
      } else if (stopSide.typed && !toggleSide.typed) {
        sendToggle = '';
      } else {
        // Both typed duplicates with an unusable stored pair, or
        // both fallbacks from a corrupt stored duplicate pair:
        // keep toggle, drop stop — never a pair Rust refuses.
        sendStop = '';
      }
    }
    state.shell.ramadan_mode = el['sel-ramadan-mode'].value;
    state.shell.ramadan_reminder = el['chk-ramadan-reminder'].checked;
    state.shell.high_lat_rule = el['sel-high-lat'].value;
    state.shell.update_auto_check = el['chk-auto-update'].checked;
    if (!problem) {
      state.shell.shortcut_toggle = sendToggle;
      state.shell.shortcut_stop = sendStop;
    }
    shortcutProblem = problem;
    el['shortcut-error'].textContent = problemMsg;
    if (!problem) {
      // Only the shortcut-problem line is settled; a backup
      // result sharing the shortcuts section stays (round-11
      // small 2).
      clearMessageKeysEverywhere(SHORTCUT_PROBLEM_KEYS);
    }
    if (problem) {
      setSectionMessageKey('shortcuts', shortcutProblemKey(problem));
      sections.forEach(function (s) {
        if (s !== 'shortcuts') {
          setSectionMessageKey(s, shortcutProblemKey(problem));
        }
      });
    }
    if (!invoke) {
      ackGroup('feature', gen);
      clearSaveAnswered(sections);
      persistSettings(); return;
    }
    var seq = ++saveSeq;
    var payload = {
      ramadanMode: state.shell.ramadan_mode,
      ramadanReminder: state.shell.ramadan_reminder,
      highLatRule: state.shell.high_lat_rule,
      shortcutToggle: sendToggle,
      shortcutStop: sendStop,
      updateAutoCheck: state.shell.update_auto_check,
      expectedImportCount: startCount
    };
    // After the save response rebuilds the controls, restore the
    // user's (invalid) shortcut text + error if the response
    // overwrote them — but never clobber newer typing.
    function restoreShortcutText() {
      if (!problem) return;
      var curT = el['input-shortcut-toggle'].value;
      if (curT === sendToggle || curT === storedToggle) {
        el['input-shortcut-toggle'].value = toggle;
      }
      var curS = el['input-shortcut-stop'].value;
      if (curS === sendStop || curS === storedStop) {
        el['input-shortcut-stop'].value = stop;
      }
      el['shortcut-error'].textContent = problemMsg;
    }
    // Rust refused the sent pair (a parity gap): the retry must
    // not disable both shortcuts unless the user deliberately
    // disabled both (round 4, item 16). Prefer the stored pair
    // (last known good), then keep either single side, then a
    // single stored side; both-empty is the absolute last resort
    // so the rest of the section still saves.
    function retryPair(body) {
      var candidates = [];
      function add(a, b) {
        candidates.push({ shortcutToggle: a, shortcutStop: b });
      }
      if (!S.validateShortcuts(storedToggle, storedStop, opts)) {
        add(S.normalizeShortcutText(storedToggle, opts),
          S.normalizeShortcutText(storedStop, opts));
      }
      add(sendToggle, '');
      add('', sendStop);
      if (!S.validateShortcut(storedToggle, opts)) {
        add(S.normalizeShortcutText(storedToggle, opts), '');
      }
      if (!S.validateShortcut(storedStop, opts)) {
        add('', S.normalizeShortcutText(storedStop, opts));
      }
      var bothDisabledOnPurpose = toggle === '' && stop === '';
      for (var i = 0; i < candidates.length; i++) {
        var c = candidates[i];
        if (pairDuplicate(c.shortcutToggle, c.shortcutStop)) continue;
        if (S.validateShortcuts(c.shortcutToggle, c.shortcutStop, opts)) {
          continue;
        }
        if (c.shortcutToggle === body.shortcutToggle
            && c.shortcutStop === body.shortcutStop) continue;
        if (!c.shortcutToggle && !c.shortcutStop
            && !bothDisabledOnPurpose) continue;
        return c;
      }
      return { shortcutToggle: '', shortcutStop: '' };
    }
    function attempt(body, retried) {
      return invoke('set_feature_settings', body)
        .then(function (shell) {
          applyShellFromSave(seq, shell, 'feature', gen);
          clearSaveAnswered(sections);
          // Round-11 review, simple gap 6: a later success
          // WITH the iftar reminder on (permission granted
          // meanwhile) clears its stale failure; the
          // permission retry itself sends it off, so its
          // message survives that success.
          if (body.ramadanReminder) {
            clearSectionMessageIf('ramadan',
              ['ramadanReminderFailed']);
          }
          restoreShortcutText();
        })
        .catch(function (err) {
          var code = typeof err === 'string' ? err : '';
          // A newer feature change is already pending: its save
          // sends the latest values, so retrying this older
          // payload could overwrite it in Rust. Report the
          // failure to flush (a newer success forgives it) and
          // let the newer save settle the section.
          if (groupGen.feature !== gen) throw err;
          // Notification permission refused for the iftar
          // reminder must not block the rest of the section:
          // retry once with the reminder off, uncheck it visibly,
          // and say why (round 3, item 14).
          if (code === 'permission_denied' && !retried
              && body.ramadanReminder) {
            el['chk-ramadan-reminder'].checked = false;
            state.shell.ramadan_reminder = false;
            setSectionMessageKey('ramadan', 'ramadanReminderFailed');
            return attempt(Object.assign({}, body,
              { ramadanReminder: false }), true);
          }
          // Rust refused the shortcuts themselves (a parity gap
          // the frontend did not catch): retry once with a pair
          // that keeps a working shortcut (retryPair above) and
          // show the mapped shortcut error.
          var rustProblem = code.indexOf('duplicate_shortcut') === 0 ? 'duplicate'
            : code.indexOf('dangerous_shortcut') === 0 ? 'dangerous'
            : code.indexOf('invalid_shortcut') === 0 ? 'invalid' : null;
          if (rustProblem && !retried) {
            problem = rustProblem;
            shortcutProblem = rustProblem;
            problemMsg = shortcutProblemMessage(rustProblem);
            el['shortcut-error'].textContent = problemMsg;
            setSectionMessageKey('shortcuts',
              shortcutProblemKey(rustProblem));
            sections.forEach(function (s) {
              if (s !== 'shortcuts') {
                setSectionMessageKey(s,
                  shortcutProblemKey(rustProblem));
              }
            });
            var pair = retryPair(body);
            sendToggle = pair.shortcutToggle;
            sendStop = pair.shortcutStop;
            return attempt(Object.assign({}, body, pair), true);
          }
          failGroup('feature', gen);
          refreshShell().then(restoreShortcutText);
          sections.forEach(function (s) {
            setSectionMessageKey(s,
              problem ? shortcutProblemKey(problem)
                : saveRustErrorKey(err, 'saveFailed'));
          });
          throw err; // flushPendingSaves aborts export/import on it
        });
    }
    if (startCount !== null) {
      return trackSave(attempt(payload, false), 'feature', gen);
    }
    // Unknown at the click: refresh once, then fail
    // visibly — never bless this value with the
    // post-refresh counter (round 13 medium 4).
    return trackSave(ensureImportCount(startCount).then(function (count) {
      if (groupGen.feature !== gen) return undefined;
      if (count === null) {
        failGroup('feature', gen);
        refreshShell().then(restoreShortcutText);
        sections.forEach(function (s) {
          setSectionMessageKey(s, 'saveFailed');
        });
        throw 'import_count_unknown';
      }
      payload.expectedImportCount = count;
      return attempt(payload, false);
    }), 'feature', gen);
  }
  var saveFeatureSettings = makeSectionSaver(doSaveFeatureSettings);
  function flushPendingSaves() {
    // Export/import wait for SETTINGS saves only (round 4,
    // item 15): inFlightSaves never contains sync_location /
    // city search, so a slow network neither delays the backup
    // nor aborts it with a misleading save-failed message. The
    // loop re-flushes and re-snapshots until quiet, so a
    // settings save that starts after the first snapshot (user
    // changed something during the wait) is awaited too.
    // Resolves false only when a settings save failed AND no
    // newer save for its group has since landed — a superseded
    // failure does not abort. (Blur/nav callers ignore the
    // result; the save's own section message told the user.)
    var failed = [];
    var flushThrew = false;
    // Round 13 suspect: a save that never settles (hung
    // bridge / permission prompt nobody answers) must
    // not strand backupBusy — every control disabled —
    // forever with no message. The whole flush gets one
    // 30 s deadline; on expiry it resolves false, so the
    // backup aborts visibly (backupAbortedSaveFailed)
    // and releases, exactly like a failed save. The
    // file dialog itself is NOT timed out: only this
    // pre-backup save wait is. A later export re-flushes
    // and re-times-out rather than capturing stale state.
    var flushTimeoutResolve = null;
    var flushTimeoutPromise = new Promise(function (resolve) {
      flushTimeoutResolve = resolve;
    });
    var flushTimeoutTimer = setTimeout(function () {
      flushTimeoutResolve('timeout');
    }, 30000);
    function waitInFlightSaves() {
      return Promise.all(inFlightSaves.slice());
    }
    function step() {
      // Round 12 suspect: a SYNCHRONOUS throw out of a
      // flushed save (bridge/DOM) must not escape this
      // function — export/import call it after
      // setBackupBusy(true), and a sync throw stranded
      // backupBusy (every control disabled) forever with
      // no message. Each flush is guarded, the others
      // still run, and the throw resolves as a failed
      // flush so the backup aborts visibly and releases.
      [saveUiSettings, saveAlertSettings, saveFeatureSettings]
        .forEach(function (saver) {
          try { saver.flush(); }
          catch (err) {
            flushThrew = true;
            console.warn('meeqat: flushed save threw', err);
          }
        });
      var metas = inFlightMeta.slice();
      if (!metas.length) {
        return Promise.resolve(!flushThrew
          && !failed.some(function (m) {
            return groupAcked[m.group] < m.gen;
          }));
      }
      return Promise.race([
        waitInFlightSaves().then(
          function () { return 'settled'; },
          function () { return 'settled'; }),
        flushTimeoutPromise
      ]).then(function (outcome) {
        if (outcome === 'timeout') return false;
        metas.forEach(function (m) { if (m.failed) failed.push(m); });
        return step();
      });
    }
    try {
      return step().then(function (ok) {
        clearTimeout(flushTimeoutTimer);
        return ok;
      }, function (err) {
        clearTimeout(flushTimeoutTimer);
        throw err;
      });
    } catch (err) {
      clearTimeout(flushTimeoutTimer);
      console.warn('meeqat: flushPendingSaves threw', err);
      return Promise.resolve(false);
    }
  }

  // Re-read the location from Rust (load_state) and repaint the
  // label/coordinates/kind. Used at startup and after a successful
  // import, whose shell payload alone left the old location on
  // screen while the widget had already moved (round 3, item 12).
  // force=true after an import: the on-screen place is known to
  // be stale, so a failed re-read must say so and drop the old
  // label to «unknown» instead of silently keeping the previous
  // place (round 4 small).
  // Round 15 medium (interface 4): this read had no
  // timeout — one hung load_state made every periodic
  // retry join the same promise forever (place «unknown»
  // for the whole session), and the partial-import
  // Promise.all never settled, stranding backupBusy with
  // every control disabled. Same abandonment as
  // refreshShell: a read that does not settle within
  // REFRESH_LOCATION_TIMEOUT_MS resolves through the
  // ordinary failure path, the in-flight slot frees for
  // the next retry/queued forced re-read, and the late
  // reply/rejection — if it ever lands — is ignored
  // entirely (token.abandoned is checked before any
  // absorb/render/message in doRefreshLocationState, so
  // it can never repaint an older place, or an older
  // failure, over newer state).
  var REFRESH_LOCATION_TIMEOUT_MS = 15000;
  var locationRefreshInFlight = null;
  // The one failure path for a location re-read, shared
  // by a load_state rejection and by the timeout above
  // so the two can never diverge: visible failure, the
  // label stays «unknown» instead of presenting the
  // Benha default — or, after an import, the previous
  // place — as the current location. Quiet retries
  // (round-5 small) do not repaint the failure message
  // over whatever the user is reading every 30 s; the
  // «unknown» label already says it. A place applied
  // while this read was in flight supersedes it (true).
  function locationRefreshFailed(force, quiet, gen) {
    if (gen !== locationGen) return true;
    if (force) state.locationKnown = false;
    if (!state.locationKnown) {
      renderCurrentLocation();
      if (!quiet) {
        setPanelMessageKey('loadStateFailed', 'locationLoadFailed');
      }
    }
    return false;
  }
  // Resolves true when Rust answered (or a newer place
  // superseded this read), false when load_state failed
  // or timed out — round-8 #2 waits on this after a
  // partial import, so the timeout is what bounds that
  // wait (and the backupBusy lock behind it).
  function refreshLocationState(force, quiet) {
    if (!invoke) return Promise.resolve(true);
    if (locationRefreshInFlight) {
      // A forced re-read (after import) must not be dropped
      // because an older refresh is still running: queue it
      // behind that one. A plain retry just joins it.
      if (force) {
        return locationRefreshInFlight.then(function () {
          return refreshLocationState(force, quiet);
        });
      }
      return locationRefreshInFlight;
    }
    var gen = locationGen;
    var token = { abandoned: false };
    var run = new Promise(function (resolve) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        token.abandoned = true;
        var ok;
        try {
          ok = locationRefreshFailed(force, quiet, gen);
        } catch (err) { ok = false; }
        resolve(ok);
      }, REFRESH_LOCATION_TIMEOUT_MS);
      var inner;
      try {
        inner = doRefreshLocationState(force, quiet, token, gen);
      } catch (err) { inner = Promise.reject(err); }
      inner.then(function (ok) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      }, function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(false);
      });
    });
    var slot = run.then(function (ok) {
      // Only this read's own slot: a late settle must
      // never clear a newer read that replaced it after
      // a timeout.
      if (locationRefreshInFlight === slot) {
        locationRefreshInFlight = null;
      }
      return ok;
    }, function () {
      if (locationRefreshInFlight === slot) {
        locationRefreshInFlight = null;
      }
      return false;
    });
    locationRefreshInFlight = slot;
    return locationRefreshInFlight;
  }
  function doRefreshLocationState(force, quiet, token, gen) {
    var n = now();
    var guessedKey = L.dateKey(n);
    return invoke('load_state', {
      year: n.getFullYear(), month: n.getMonth() + 1, today: guessedKey
    }).then(function (result) {
      // Round 15: abandoned by the timeout — the late
      // reply is ignored entirely, before the generation
      // guard and any absorb/render, and no second ask
      // follows it.
      if (token.abandoned) return false;
      if (!result) throw new Error('empty load_state');
      // A sync applied a newer place while this was in flight.
      if (gen !== locationGen) return true;
      // Older Rust payload than the last applied one
      // (round-6 #2): ignored entirely, not a failure — the
      // newer applied place stays, and no second ask follows.
      if (!acceptGeneration(result)) return true;
      // Round 13 suspect: a payload carrying only a
      // timezone (empty or not) is not a known place;
      // after a forced re-read it honestly reads unknown
      // instead of presenting the Benha default.
      if (absorbLocation(result)) state.locationKnown = true;
      else if (force) state.locationKnown = false;
      clearSectionMessageIf('location', ['locationLoadFailed']);
      renderCurrentLocation();
      renderTracking(); // timezone may have moved the day
      // First request used the previous-zone date; re-ask once if
      // the real location is on another civil date.
      if (L.dateKey(now()) !== guessedKey) {
        var m = now();
        return invoke('load_state', {
          year: m.getFullYear(), month: m.getMonth() + 1,
          today: L.dateKey(m)
        }).then(function (again) {
          // Round 15: the second ask can hang past the
          // timeout too; its late reply is likewise
          // ignored entirely.
          if (token.abandoned) return false;
          if (again && gen === locationGen
              && acceptGeneration(again)) {
            // Round-14 small: the second ask is the newer
            // truth for THIS read, so it updates
            // locationKnown both ways, mirroring the first
            // ask — a place learned only here becomes known,
            // and a label/coords this payload explicitly
            // clears reads «unknown» instead of keeping the
            // Benha default under a known flag. A payload
            // carrying no location keys at all (older Rust,
            // timezone only) still erases nothing.
            var againHasLocationKeys = ['location_label',
              'latitude', 'longitude'].some(function (k) {
              return Object.prototype.hasOwnProperty.call(again, k);
            });
            if (absorbLocation(again)) state.locationKnown = true;
            else if (force || againHasLocationKeys) {
              state.locationKnown = false;
            }
            clearSectionMessageIf('location', ['locationLoadFailed']);
            renderCurrentLocation();
            renderTracking();
          }
          return true;
        });
      }
      return true;
    }).catch(function () {
      // Round 15: a rejection landing after the timeout
      // must not repaint the failure (forced read:
      // «unknown» + message) over a newer place a retry
      // already applied.
      if (token.abandoned) return false;
      return locationRefreshFailed(force, quiet, gen);
    });
  }

  // Partial import (round-8 #2): settings WERE applied but
  // the cache save failed, so this window's controls/location
  // are stale. Wait for BOTH re-reads while backup stays busy
  // (controls disabled) — re-enabling first let a dirty-group
  // save write pre-import values over the imported ones. The
  // partial message is written only after the shell re-read,
  // so it speaks the post-import language. If get_shell_state
  // fails, controls stay disabled (never stale-but-editable),
  // the failure is explicit, and the re-read retries with
  // backoff until it lands. Resolves true = keep backup busy.
  var partialImportRetryTimer = null;
  var partialImportRetryAttempts = 0;
  function refreshAfterPartialImport() {
    return Promise.all([refreshShell(true), refreshLocationState(true)])
      .then(function (results) {
        notifyWidget();
        if (results[0]) {
          partialImportRetryAttempts = 0;
          setSectionMessageKey('shortcuts', 'importPartialApplied');
          return false;
        }
        setSectionMessageKey('shortcuts', 'importPartialRefreshFailed');
        if (partialImportRetryTimer === null) {
          var delay = Math.min(
            1000 * Math.pow(2, partialImportRetryAttempts), 30000);
          partialImportRetryAttempts++;
          partialImportRetryTimer = setTimeout(function () {
            partialImportRetryTimer = null;
            refreshAfterPartialImport().then(function (keepBusy) {
              if (!keepBusy) setBackupBusy(false);
            });
          }, delay);
        }
        return true;
      });
  }

  function showSection(name) {
    // Round-9 small 2: navigating away from the remembered
    // element's page during a backup cancels its focus
    // restore — the user is looking elsewhere now.
    if (backupBusy && backupFocusEl && backupFocusEl.closest) {
      var focusPage = backupFocusEl.closest('.page');
      if (focusPage && focusPage.dataset.page !== name) {
        backupFocusNavigated = true;
      }
    }
    document.querySelectorAll('#section-nav button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.section === name);
    });
    document.querySelectorAll('.page').forEach(function (p) {
      p.classList.toggle('active', p.dataset.page === name);
    });
    document.querySelector('.content').scrollTop = 0;
    if (name === 'location' && invoke && !state.locationKnown) {
      refreshLocationState(false, true);
    }
    // Looking at Appearance is when a fresh monitor list
    // matters (a display may have been plugged in since).
    if (name === 'appearance') renderMonitors(true);
  }

  function wireEvents() {
    document.querySelectorAll('#section-nav button').forEach(function (b) {
      b.addEventListener('click', function () {
        flushPendingSaves();
        showSection(b.dataset.section);
      });
    });
    [el['input-city'], el['input-country']].forEach(function (input) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') el['btn-search'].click();
      });
    });
    el['btn-search'].addEventListener('click', function () {
      // Round 27 small 1: the gate is visible content,
      // not trim() — a pasted ZWSP/ZWNJ city/country used
      // to be sent to Rust as-is and could come back as a
      // blank known place. Edge-trimming (whitespace +
      // format characters, settings.js) also cleans a
      // real name pasted with invisible padding; internal
      // characters (Persian ZWNJ, diacritics) pass exact.
      var city = S.trimLabelEdges(el['input-city'].value);
      var country = S.trimLabelEdges(el['input-country'].value);
      if (!S.hasVisibleContent(city)
          || !S.hasVisibleContent(country)) {
        setPanelMessageKey('enterCityCountry'); return;
      }
      syncLocation({ kind: 'city', city: city, country: country });
    });
    el['btn-current-location'].addEventListener('click', function () {
      if (isMac) { setPanelMessageKey('geoMacUnavailable'); return; }
      if (!navigator.geolocation) { setPanelMessageKey('geoUnavailable'); return; }
      var geoToken = beginSync();
      pendingLocationOps++;
      // Round-8 #4: snapshot the backup/location epochs at
      // click time. If a backup started (or a newer location
      // was applied) while the fix was pending, this callback
      // is stale: drop it without syncing over the backup's
      // location. Round-9 small 1: the drop is not silent —
      // the user asked for their location and must learn the
      // request was cancelled and to press again; the message
      // sits in the Location section, where the button is,
      // and does not overwrite the backup's own message in
      // its section.
      var geoBackupEpoch = backupEpoch;
      var geoLocationGen = locationGen;
      function geoStale() {
        // Epoch (import confirm) + locationGen (applied
        // place) decide; backupBusy alone (export/arm)
        // does not cancel the fix (round 12 small).
        return geoBackupEpoch !== backupEpoch
          || geoLocationGen !== locationGen;
      }
      var geoDeferAttempts = 0;
      function handleGeoPos(pos) {
        // A short backup-busy window that did NOT bump the
        // epoch (arming / flushed-save abort) must not drop
        // the fix silently in syncLocation's backup guard:
        // wait it out (bounded), rechecking staleness each
        // time — an import confirm meanwhile bumps the
        // epoch and the fix cancels visibly instead.
        if (backupBusy && !geoStale() && geoDeferAttempts < 240) {
          geoDeferAttempts++;
          setTimeout(function () { handleGeoPos(pos); }, 250);
          return;
        }
        // Round 13 small: the defer bound (~60 s) ran out
        // with the backup still busy. Falling through
        // into syncLocation's backup guard dropped the
        // fix silently; cancel visibly instead, with the
        // same honest message as a stale fix.
        if (backupBusy && !geoStale()) {
          pendingLocationOps--;
          endSync(geoToken);
          setPanelMessageKey('geoCancelledByBackup');
          return;
        }
        pendingLocationOps--;
        endSync(geoToken);
        if (geoStale()) {
          setPanelMessageKey('geoCancelledByBackup');
          return;
        }
        var lat = pos.coords.latitude, lng = pos.coords.longitude;
        if (!isFinite(lat) || !isFinite(lng)
            || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
          setPanelMessageKey('geoFailed');
          return;
        }
        syncLocation({ kind: 'coords', latitude: lat, longitude: lng });
      }
      navigator.geolocation.getCurrentPosition(handleGeoPos, function (err) {
        // Never a silent refusal: say which failure happened;
        // a superseded request says it was cancelled instead
        // of reporting a geolocation error that no longer
        // matters (round-9 small 1).
        pendingLocationOps--;
        endSync(geoToken);
        if (geoStale()) {
          setPanelMessageKey('geoCancelledByBackup');
          return;
        }
        setPanelMessageKey(err && err.code === 1 ? 'geoDenied'
          : err && err.code === 3 ? 'geoTimeout'
          : err && err.code === 2 ? 'geoUnavailable'
          : 'geoFailed');
      }, { timeout: 15000, maximumAge: 60000, enableHighAccuracy: false });
    });

    // Adhan preview (Ahmed's request, 23 Dec 2026): hear the
    // selected muezzin before choosing. Separate Audio element in
    // THIS window, so it never touches the widget's real adhan
    // state/dedupe; stops on toggle, muezzin change, stop-adhan,
    // blur/close.
    var audio = null;
    function stopAdhanPreview() {
      if (audio) {
        audio.pause();
        audio.currentTime = 0;
      }
      if (el['btn-preview-adhan']) {
        el['btn-preview-adhan'].textContent = t('previewAdhan');
      }
    }
    window.addEventListener('blur', stopAdhanPreview);
    window.addEventListener('beforeunload', stopAdhanPreview);
    el['chk-reminder'].addEventListener('change', function () {
      var gen = markDirty('reminder');
      var enabled = el['chk-reminder'].checked;
      if (!invoke) {
        state.shell.reminder_enabled = enabled;
        ackGroup('reminder', gen);
        clearSectionMessageIf('adhan', SAVE_ANSWERED_KEYS);
        persistSettings(); return;
      }
      var seq = ++saveSeq;
      trackSave(invoke('set_reminder_enabled', { enabled: enabled })
        .then(function (shell) {
          applyShellFromSave(seq, shell, 'reminder', gen);
          clearSectionMessageIf('adhan', SAVE_ANSWERED_KEYS);
        })
        .catch(function (err) {
          failGroup('reminder', gen);
          if (groupGen.reminder === gen) {
            el['chk-reminder'].checked = state.shell.reminder_enabled;
            setSectionMessageKey('adhan', 'reminderFailed');
          }
          throw err; // flushPendingSaves aborts export/import on it
        }), 'reminder', gen);
    });
    ['chk-adhan', 'chk-prayer-notification'].forEach(function (id) {
      el[id].addEventListener('change', function () {
        markDirty('alert'); saveAlertSettings('adhan');
      });
    });
    el['sel-dst-mode'].addEventListener('change', function () {
      markDirty('alert'); saveAlertSettings('location');
    });
    document.querySelectorAll('[data-adhan-prayer]').forEach(function (box) {
      box.addEventListener('change', function () {
        markDirty('alert'); saveAlertSettings('adhan');
      });
    });
    // Round-9 small 3: dirty on `input`, not only `change` —
    // a shell arriving mid-drag (e.g. a widget tracking mark
    // broadcast) used to snap the thumb back to the pre-drag
    // value because the group was not dirty yet. The save is
    // debounced, so scheduling it here too coalesces with the
    // `change` save and a drag that never fires `change`
    // still settles instead of leaving the group dirty.
    wireSliderDrag(el['rng-adhan-volume'], 'volume');
    el['rng-adhan-volume'].addEventListener('input', function () {
      if (audio && !audio.paused) {
        audio.volume = Number(el['rng-adhan-volume'].value) / 100;
      }
      markDirty('alert'); saveAlertSettings('adhan');
    });
    el['rng-adhan-volume'].addEventListener('change', function () {
      markDirty('alert'); saveAlertSettings('adhan');
    });
    el['btn-stop-adhan'].addEventListener('click', function () {
      stopAdhanPreview();
      if (!invoke) return;
      invoke('stop_adhan').then(function () {
        clearSectionMessageIf('adhan', ['stopAdhanFailed']);
      }).catch(function () {
        // Never silent: if Rust refused/failed, the adhan
        // may keep sounding and the user must see that the
        // stop did not land (section message, dismissible,
        // cleared by a later successful stop).
        setSectionMessageKey('adhan', 'stopAdhanFailed');
      });
    });
    el['btn-preview-adhan'].addEventListener('click', function () {
      if (audio && !audio.paused) { stopAdhanPreview(); return; }
      var muezzin = I.MUEZZINS.filter(function (m) {
        return m.id === el['sel-muezzin'].value;
      })[0] || I.MUEZZINS[0];
      if (!audio) {
        audio = new Audio();
        audio.preload = 'auto';
        audio.addEventListener('ended', stopAdhanPreview);
        audio.addEventListener('error', function () {
          if (audio && !audio.paused) {
            stopAdhanPreview();
            setSectionMessageKey('adhan', 'adhanPreviewFailed');
          }
        });
      }
      audio.src = muezzin.regular;
      audio.volume = Number(el['rng-adhan-volume'].value) / 100;
      el['btn-preview-adhan'].textContent = t('stopPreviewAdhan');
      var played;
      try { played = audio.play(); }
      catch (err) { played = Promise.reject(err); }
      Promise.resolve(played).catch(function () {
        stopAdhanPreview();
        setSectionMessageKey('adhan', 'adhanPreviewFailed');
      });
    });

    el['sel-asr-school'].addEventListener('change', function () {
      var gen = markDirty('asr');
      var school = Number(el['sel-asr-school'].value) === 1 ? 1 : 0;
      if (!invoke) {
        state.shell.asr_school = school;
        ackGroup('asr', gen);
        clearSectionMessageIf('location', SAVE_ANSWERED_KEYS);
        persistSettings(); return;
      }
      var n = now();
      var token = beginSync();
      var req = ++asrReqGen;
      var seq = ++saveSeq;
      pendingAsr++;
      pendingAsrValue = school;
      trackSave(invoke('set_asr_school', {
        school: school, year: n.getFullYear(), month: n.getMonth() + 1
      }).then(function (result) {
        if (generationStale(result)) {
          // Older than the last applied payload (round-6 #2):
          // the reply writes no state and no control. Only the
          // dirty bookkeeping settles, then a fresh shell read
          // reconciles the select with Rust's current truth.
          ackGroup('asr', gen);
          if (seq > groupWatermark.asr) groupWatermark.asr = seq;
          if (req === asrReqGen) {
            return refreshShell().then(function () {
              if (req === asrReqGen) {
                el['sel-asr-school'].value = String(state.shell.asr_school);
                clearSectionMessageIf('location', SAVE_ANSWERED_KEYS);
              }
            });
          }
          return undefined;
        }
        // Resolved = Rust saved it (offline source included);
        // only then may appliedOffline show, via applySyncResult.
        ackGroup('asr', gen);
        if (seq > groupWatermark.asr) groupWatermark.asr = seq;
        state.shell.asr_school = school;
        // Own save-failure line settles first, so an offline
        // notice can still show; a location message is not
        // touched (round-11 small 2 + 5).
        clearSectionMessageIf('location', SAVE_ANSWERED_KEYS);
        applySyncResult(result);
        // Reset the select to the applied value — unless a newer
        // choice is already pending, which stays on screen.
        if (req === asrReqGen) {
          el['sel-asr-school'].value = String(school);
        }
      }).catch(function (err) {
        failGroup('asr', gen);
        if (req !== asrReqGen) return; // newer choice settles it
        if (err === 'superseded') {
          // A newer change won; this choice may not be saved.
          // Re-read Rust's truth instead of leaving the select
          // showing a value that was never persisted, then reset
          // the select from that truth.
          return refreshShell().then(function () {
            if (req === asrReqGen) {
              el['sel-asr-school'].value = String(state.shell.asr_school);
              clearSectionMessageIf('location', SAVE_ANSWERED_KEYS);
            }
          });
        }
        // Rejected = not saved: revert visibly, never claim success.
        el['sel-asr-school'].value = String(state.shell.asr_school);
        setPanelMessageKey(rustErrorKey(err, 'saveFailed'));
        throw err; // flushPendingSaves aborts export/import on it
      }).then(function () {
        pendingAsr--;
        if (pendingAsr === 0) pendingAsrValue = null;
        endSync(token);
      }, function (err) {
        // Round 24 small 1: the rethrown failure must
        // still settle the pending bookkeeping, then keep
        // rejecting so the tracked save reads as failed.
        pendingAsr--;
        if (pendingAsr === 0) pendingAsrValue = null;
        endSync(token);
        throw err;
      }), 'asr', gen);
    });
    el['sel-calc-method'].addEventListener('change', function () {
      var gen = markDirty('method');
      var v = el['sel-calc-method'].value;
      var method = v === 'auto' ? null : Number(v);
      if (!invoke) {
        state.shell.calc_method = method;
        ackGroup('method', gen);
        clearSectionMessageIf('location', SAVE_ANSWERED_KEYS);
        persistSettings(); return;
      }
      var n = now();
      var token = beginSync();
      var req = ++methodReqGen;
      var seq = ++saveSeq;
      pendingMethod++;
      pendingMethodValue = method;
      trackSave(invoke('set_calc_method', {
        method: method, year: n.getFullYear(), month: n.getMonth() + 1
      }).then(function (result) {
        if (generationStale(result)) {
          // Same round-6 #2 rule as asr: no state/control
          // write from the stale reply; settle bookkeeping and
          // reconcile from a fresh shell read only.
          ackGroup('method', gen);
          if (seq > groupWatermark.method) groupWatermark.method = seq;
          if (req === methodReqGen) {
            return refreshShell().then(function () {
              if (req === methodReqGen) {
                el['sel-calc-method'].value =
                  state.shell.calc_method === null
                    ? 'auto' : String(state.shell.calc_method);
                clearSectionMessageIf('location', SAVE_ANSWERED_KEYS);
              }
            });
          }
          return undefined;
        }
        ackGroup('method', gen);
        if (seq > groupWatermark.method) groupWatermark.method = seq;
        state.shell.calc_method = method;
        clearSectionMessageIf('location', SAVE_ANSWERED_KEYS);
        applySyncResult(result);
        // Reset the select to the applied method (round 4,
        // item 2) — unless a newer choice is already pending.
        if (req === methodReqGen) {
          el['sel-calc-method'].value = method === null
            ? 'auto' : String(method);
        }
      }).catch(function (err) {
        failGroup('method', gen);
        if (req !== methodReqGen) return; // newer choice settles it
        if (err === 'superseded') {
          return refreshShell().then(function () {
            if (req === methodReqGen) {
              el['sel-calc-method'].value = state.shell.calc_method === null
                ? 'auto' : String(state.shell.calc_method);
              clearSectionMessageIf('location', SAVE_ANSWERED_KEYS);
            }
          });
        }
        el['sel-calc-method'].value = state.shell.calc_method === null
          ? 'auto' : String(state.shell.calc_method);
        setPanelMessageKey(rustErrorKey(err, 'saveFailed'));
        throw err; // flushPendingSaves aborts export/import on it
      }).then(function () {
        pendingMethod--;
        if (pendingMethod === 0) pendingMethodValue = undefined;
        endSync(token);
      }, function (err) {
        // Round 24 small 1: settle the pending
        // bookkeeping, then keep rejecting (see asr).
        pendingMethod--;
        if (pendingMethod === 0) pendingMethodValue = undefined;
        endSync(token);
        throw err;
      }), 'method', gen);
    });

    el['sel-language'].addEventListener('change', function () {
      stopAdhanPreview();
      markDirty('ui');
      state.shell.language = el['sel-language'].value;
      applyLanguage(); saveUiSettings('appearance');
    });
    el['sel-theme'].addEventListener('change', function () {
      markDirty('ui');
      state.shell.theme = ['dark', 'light', 'amoled']
        .indexOf(el['sel-theme'].value) >= 0
        ? el['sel-theme'].value : 'dark';
      saveUiSettings('appearance');
    });
    el['sel-settings-theme'].addEventListener('change', function () {
      markDirty('ui');
      state.shell.settings_theme = ['dark', 'light', 'amoled']
        .indexOf(el['sel-settings-theme'].value) >= 0
        ? el['sel-settings-theme'].value : 'dark';
      applyLanguage(); saveUiSettings('appearance');
    });
    el['sel-muezzin'].addEventListener('change', function () {
      stopAdhanPreview();
      markDirty('ui');
      state.shell.muezzin = el['sel-muezzin'].value;
      saveUiSettings('adhan');
    });
    el['sel-hijri-adjust'].addEventListener('change', function () {
      markDirty('ui');
      state.shell.hijri_adjust = Number(el['sel-hijri-adjust'].value) || 0;
      saveUiSettings('location');
    });
    // Round-9 small 3: same input-dirty protection as the
    // volume slider; the dragged size also previews live.
    wireSliderDrag(el['rng-font-scale'], 'font');
    el['rng-font-scale'].addEventListener('input', function () {
      markDirty('ui');
      state.shell.font_scale = Number(el['rng-font-scale'].value) / 100;
      document.documentElement.style.setProperty(
        '--font-scale', String(state.shell.font_scale));
      saveUiSettings('appearance');
    });
    el['rng-font-scale'].addEventListener('change', function () {
      markDirty('ui');
      state.shell.font_scale = Number(el['rng-font-scale'].value) / 100;
      document.documentElement.style.setProperty(
        '--font-scale', String(state.shell.font_scale));
      saveUiSettings('appearance');
    });
    el['btn-reset-offsets'].addEventListener('click', function () {
      markDirty('ui');
      state.shell.offsets = { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 };
      renderOffsets(); saveUiSettings('location');
    });

    [['sel-ramadan-mode', 'ramadan'], ['chk-ramadan-reminder', 'ramadan'],
     ['sel-high-lat', 'location'], ['chk-auto-update', 'about']]
      .forEach(function (pair) {
        el[pair[0]].addEventListener('change', function () {
          markDirty('feature');
          saveFeatureSettings(pair[1]);
        });
      });
    ['input-shortcut-toggle', 'input-shortcut-stop'].forEach(function (id) {
      el[id].addEventListener('change', function () {
        markDirty('feature');
        saveFeatureSettings('shortcuts');
      });
    });

    el['btn-export-settings'].addEventListener('click', function () {
      if (!shellLoaded || backupBusy) return;
      // Round 12 small: a sync/geolocation fix is still
      // outstanding — exporting now would silently capture
      // the old place. Refuse visibly; the user exports
      // again once the new place lands.
      if (pendingLocationOps > 0) {
        setSectionMessageKey('shortcuts', 'exportWaitingLocation');
        return;
      }
      setBackupBusy(true);
      // Flush + await pending saves first: exporting inside the
      // 300 ms debounce window used to capture the old settings.
      // A failed flushed save ABORTS the export: writing the
      // pre-save state to the backup silently is worse than not
      // exporting at all.
      flushPendingSaves().then(function (saved) {
        if (!saved) {
          setSectionMessage('shortcuts', t('backupAbortedSaveFailed'),
            function () { return t('backupAbortedSaveFailed'); },
            'backupAbortedSaveFailed');
          setBackupBusy(false);
          return;
        }
        if (invoke) {
          invoke('export_settings').then(function (done) {
            if (done) setSectionMessageKey('shortcuts', 'backupDone');
            // Cancelled dialog: a stale backup result from an
            // earlier operation must not linger as if current
            // (round-11 small 2). An armed import summary is
            // still armed, so it is not cleared here.
            else clearSectionMessageIf('shortcuts',
              BACKUP_CANCEL_CLEAR_KEYS.filter(function (k) {
                return k !== 'importSummary';
              }));
          }).catch(function (err) {
            // Round-11 small 3: an export failure is not an
            // invalid backup file — direction-correct fallback.
            setSectionMessage('shortcuts',
              rustErrorMessage(err, 'exportFailed'),
              function () {
                return rustErrorMessage(err, 'exportFailed');
              }, rustErrorKey(err, 'exportFailed'));
          }).then(function () { setBackupBusy(false); });
          return;
        }
        // Backup includes location + scale alongside the settings.
        var payload = Object.assign({}, state.shell, {
          scale: state.scale, latitude: state.latitude,
          longitude: state.longitude, timezone: state.timezone,
          location_label: state.locationLabel,
          location_kind: state.locationKind
        });
        var blob = new Blob([S.makeBackup(payload)], { type: 'application/json' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'meeqat-settings.json';
        a.click();
        URL.revokeObjectURL(a.href);
        setBackupBusy(false);
      }).catch(function () { setBackupBusy(false); });
    });
    // Import is two-step: first press shows what may change
    // (autostart/tray/shortcuts/location/scale) and arms the button;
    // second press actually imports. A shared backup file can never
    // silently plant a shortcut or flip autostart. In the dev path
    // the summary is built from the parsed file itself. The armed
    // state expires on its own timer (15 s) and survives a
    // language switch (applyLanguage re-renders it).
    function armImport(renderSummary) {
      importArmRender = renderSummary;
      importArmedAt = Date.now();
      importArmedUntil = importArmedAt + 15000;
      el['btn-import-settings'].textContent = t('importConfirmBtn');
      importArmMessage = renderSummary();
      setSectionMessage('shortcuts', importArmMessage, function () {
        return renderSummary();
      }, 'importSummary');
      if (importArmTimer) clearTimeout(importArmTimer);
      importArmTimer = setTimeout(function () {
        importArmTimer = null;
        if (Date.now() < importArmedUntil) return;
        disarmImport();
      }, 15000);
    }
    function disarmImport() {
      importArmedUntil = 0;
      importArmedAt = 0;
      importArmRender = null;
      importArmMessage = '';
      pendingImport = null;
      if (importArmTimer) { clearTimeout(importArmTimer); importArmTimer = null; }
      el['btn-import-settings'].textContent = t('importSettings');
      // Round 13 small: the armed summary leaves the
      // message queue wherever it sits. Expiry used to
      // clear it only when it was the visible head, so a
      // priority message jumping ahead stranded the dead
      // summary behind it, to surface later as if the
      // import were still armed.
      clearSectionMessageIf('shortcuts', ['importSummary']);
    }
    el['btn-import-settings'].addEventListener('keydown', function (event) {
      if (!event || (event.key !== 'Enter' && event.key !== ' '
          && event.key !== 'Spacebar')) return;
      importKeyRepeat = !!event.repeat;
    });
    // Round-8 small: the repeat flag must not stick after the
    // key is released — a later assistive-technology click
    // (detail=0, no keydown of its own) was blocked until the
    // next keydown on the button. Keyup/blur clear it; while
    // the key is actually held, repeat keydowns keep it set.
    el['btn-import-settings'].addEventListener('keyup', function (event) {
      if (!event || event.key === 'Enter' || event.key === ' '
          || event.key === 'Spacebar') {
        importKeyRepeat = false;
      }
    });
    el['btn-import-settings'].addEventListener('blur', function () {
      importKeyRepeat = false;
    });
    el['btn-import-settings'].addEventListener('click', function (event) {
      // Busy guard (round-5 #5): a double-click on confirm
      // must not start the import AND re-arm the confirmation;
      // the second click is ignored until this one settles.
      if (!shellLoaded || backupBusy) return;
      // A real mouse click proves no key is being held down.
      if (event && typeof event.detail === 'number' && event.detail > 0) {
        importKeyRepeat = false;
      }
      // Arm+confirm in one double-click (round-6 small): the
      // arming click settles in a microtask, so the second
      // click of the same double-click arrives after the busy
      // guard lifts and used to confirm instantly, unread.
      // Browsers mark it detail>=2; a deliberate confirm after
      // reading the summary is a fresh single click (detail
      // 1, keyboard 0) and still works immediately.
      if (Date.now() <= importArmedUntil && event
          && typeof event.detail === 'number' && event.detail > 1) {
        return;
      }
      // Held Enter/Space (round-7 small): keyboard clicks carry
      // detail=0. A confirm from the keyboard needs a minimum
      // arm age (the summary cannot have been read instantly)
      // and must not come from key auto-repeat at all — holding
      // the key that armed the import never confirms it, even
      // past the minimum age. Mouse confirms (detail>=1) are
      // unaffected, as is a deliberate keyboard press after
      // reading (fresh keydown, arm older than the minimum).
      if (Date.now() <= importArmedUntil && event
          && event.detail === 0
          && (importKeyRepeat || Date.now() - importArmedAt < 1000)) {
        return;
      }
      setBackupBusy(true);
      if (Date.now() > importArmedUntil) {
        disarmImport();
        // Flush first so the confirmation describes a settled
        // state and no pending save lands after the import. A
        // failed flushed save aborts before arming: importing
        // over unsaved changes would lose them silently.
        flushPendingSaves().then(function (saved) {
          if (!saved) {
            setSectionMessage('shortcuts', t('backupAbortedSaveFailed'),
            function () { return t('backupAbortedSaveFailed'); },
            'backupAbortedSaveFailed');
            setBackupBusy(false);
            return;
          }
          armImport(function () { return t('importConfirm'); });
          setBackupBusy(false);
        }).catch(function () { setBackupBusy(false); });
        return;
      }
      var toApply = pendingImport;
      // Round-11 small 5 + round 12 small: THIS confirm
      // click bumps the geolocation epoch (a fix requested
      // while armed must not sync over the imported
      // place); every path where no import actually
      // happens restores it — flushed-save abort, dialog
      // cancel, import failure, dev file cancel/parse
      // failure/re-arm.
      var epochBeforeConfirm = backupEpoch;
      backupEpoch++;
      disarmImport();
      // Anything changed during the armed window flushes (and is
      // awaited) before the import replaces it. If that save
      // fails, abort the import (already disarmed above, so the
      // user re-confirms after fixing the save).
      flushPendingSaves().then(function (saved) {
        if (!saved) {
          // No import happened: restore the epoch so a
          // pending geolocation fix survives (round 12).
          backupEpoch = epochBeforeConfirm;
          setSectionMessage('shortcuts', t('backupAbortedSaveFailed'),
            function () { return t('backupAbortedSaveFailed'); },
            'backupAbortedSaveFailed');
          setBackupBusy(false);
          return;
        }
        if (invoke) {
          // Seq captured at import start: a settings change made
          // while the import runs is dirty-protected from the
          // imported snapshot and saved after it, never silently
          // overwritten by it.
          var importSeq = ++saveSeq;
          // Round-11 small 5: locationGen rises only once the
          // import actually applied (below / partial branch).
          // Bumping before the invoke made a cancelled file
          // dialog invalidate an in-flight location re-read
          // and a pending geolocation fix for nothing.
          invoke('import_settings').then(function (shell) {
            if (shell) {
              locationGen++;
              locationGenBumpSyncSeq = Infinity;
              applyShell(shell, { seq: importSeq }); notifyWidget();
              // The shell payload carries no location: re-read it
              // so label/coordinates/kind match the imported
              // place; force=true so a failed re-read drops the
              // old label instead of keeping it silently.
              refreshLocationState(true);
              clearSectionMessageIf('location', SYNC_MESSAGE_KEYS);
              clearSectionMessageIf('shortcuts', ['importSummary']);
              setSectionMessageKey('shortcuts', 'backupDone');
            } else {
              // Dialog cancelled: the armed summary (and any
              // stale backup result) goes, nothing else moved
              // (round-11 small 2), and the backup epoch is
              // restored so a pending geolocation fix survives
              // (small 5).
              backupEpoch = epochBeforeConfirm;
              clearSectionMessageIf('shortcuts',
                BACKUP_CANCEL_CLEAR_KEYS);
            }
          }).catch(function (err) {
            // Partial import (round-7 #5): settings WERE applied
            // but the cache save failed, so this window's shell
            // controls and location line are stale while the
            // widget already moved. Re-read both and notify the
            // widget, exactly like a successful import, instead
            // of only showing the message over stale controls
            // (whose next save could write pre-import values).
            var code = typeof err === 'string' ? err : '';
            if (code === 'import_partial_settings_applied_cache_save_failed'
                || code.indexOf(
                  'import_partial_settings_applied_cache_save_failed:') === 0) {
              // Settings (location included) DID apply.
              locationGen++;
              locationGenBumpSyncSeq = Infinity;
              clearSectionMessageIf('location', SYNC_MESSAGE_KEYS);
              clearSectionMessageIf('shortcuts', ['importSummary']);
              // Round-8 #2: await both re-reads with controls
              // still disabled; keep backup busy (and retry)
              // if the shell re-read fails.
              return refreshAfterPartialImport();
            }
            // import_in_progress / import_superseded /
            // invalid_backup_saved_location /
            // invalid_backup_shortcut each say what happened;
            // anything else is a plain import failure, not
            // automatically an invalid file (round-11 small 3).
            backupEpoch = epochBeforeConfirm;
            setSectionMessage('shortcuts',
              rustErrorMessage(err, 'importFailed'),
              function () {
                return rustErrorMessage(err, 'importFailed');
              }, rustErrorKey(err, 'importFailed'));
            return false;
          }).then(function (keepBusy) {
            if (!keepBusy) setBackupBusy(false);
          });
          return;
        }
        if (toApply) {
          var imported = toApply;
          locationGen++; // actual import (round-10 medium 2)
          locationGenBumpSyncSeq = Infinity;
          applyShell(imported, { seq: ++saveSeq });
          absorbLocation(imported);
          renderCurrentLocation();
          persistSettings();
          clearSectionMessageIf('location', SYNC_MESSAGE_KEYS);
          clearSectionMessageIf('shortcuts', ['importSummary']);
          setSectionMessageKey('shortcuts', 'backupDone');
          setBackupBusy(false);
          return;
        }
        var input = document.createElement('input');
        input.type = 'file'; input.accept = 'application/json';
        input.addEventListener('cancel', function () {
          backupEpoch = epochBeforeConfirm;
          clearSectionMessageIf('shortcuts', BACKUP_CANCEL_CLEAR_KEYS);
          setBackupBusy(false);
        });
        input.addEventListener('change', function () {
          var f = input.files && input.files[0];
          if (!f) {
            backupEpoch = epochBeforeConfirm;
            clearSectionMessageIf('shortcuts', BACKUP_CANCEL_CLEAR_KEYS);
            setBackupBusy(false); return;
          }
          f.text().then(function (raw) {
            var parsed = S.parseBackup(raw);
            if (!parsed) {
              backupEpoch = epochBeforeConfirm;
              setSectionMessageKey('shortcuts', 'backupFailed');
              setBackupBusy(false);
              return;
            }
            pendingImport = parsed;
            // Re-armed, not applied: restore the epoch so a
            // pending fix survives until the real confirm.
            backupEpoch = epochBeforeConfirm;
            armImport(function () {
              var sum = S.backupSummary(parsed);
              var coords = sum.latitude !== null && sum.longitude !== null
                ? ' · ' + sum.latitude.toFixed(4) + ', '
                  + sum.longitude.toFixed(4) : '';
              var offsets = Object.keys(sum.offsets)
                .filter(function (k) { return sum.offsets[k] !== 0; })
                .map(function (k) {
                  return k + ' ' + (sum.offsets[k] > 0 ? '+' : '')
                    + sum.offsets[k];
                }).join(', ');
              return t('importConfirm') + ' ['
                + (sum.location_label || '—') + coords
                + ' · ×' + sum.scale
                + ' · ' + (sum.shortcut_toggle || '—') + ' / '
                + (sum.shortcut_stop || '—')
                + ' · ' + sum.language
                + ' · ' + (sum.calc_method === null ? 'auto' : sum.calc_method)
                + '/' + sum.asr_school
                + ' · ' + sum.theme + '/' + sum.settings_theme
                + ' · tracking ' + sum.tracking_days + 'd'
                + (offsets ? ' · ' + offsets : '')
                + ']';
            });
            setBackupBusy(false);
          }).catch(function () {
            backupEpoch = epochBeforeConfirm;
            setBackupBusy(false);
          });
        });
        input.click();
      }).catch(function () { setBackupBusy(false); });
    });

    function setUpdateBusy(busy) {
      updateBusy = busy;
      el['btn-check-updates'].disabled = busy || !shellLoaded || backupBusy;
      el['btn-install-update'].disabled = busy || backupBusy
        || updateInstallPending;
    }
    function checkUpdates(manual, attempt) {
      if (updateBusy && !attempt) return;
      if (!invoke) { setUpdateStatus('updateFailed'); return; }
      setUpdateBusy(true);
      if (manual) setUpdateStatus('updateChecking');
      // Bounded wait (round 16 suspect), like the widget's
      // 30 s check: a hung check_update used to leave
      // updateBusy set and both update buttons disabled
      // for the window's lifetime (the retry below only
      // answers rejections, never a hang). The timeout
      // releases the busy flag and both buttons through
      // the ordinary failure path, and the late reply is
      // ignored whole — it must not show/hide the install
      // button or clear a pending-install lock after a
      // newer check has spoken. Each retry attempt gets
      // its own bound. install_update keeps no JS timeout:
      // installing is legitimately long and Rust bounds it
      // (update_install_timeout).
      withTimeout(invoke('check_update'), 30000).then(function (info) {
        if (info) {
          el['btn-install-update'].hidden = false;
          // Round 13 small: a manual check during a
          // pending (timed-out but still running) install
          // must not clear the install lock — a version
          // being available says nothing about that
          // installer having finished, and re-enabling
          // invited a second install Rust then refused.
          // Only an up-to-date verdict (below) proves the
          // pending install landed and settles the lock.
          setUpdateStatus(updateInstallPending
            ? 'updateInstalling' : 'updateAvailable',
            info.version);
        } else {
          updateInstallPending = false;
          // Up to date: the install button must not linger.
          el['btn-install-update'].hidden = true;
          if (manual) setUpdateStatus('upToDate');
        }
        setUpdateBusy(false);
      }).catch(function (err) {
        // A check already running (widget auto-check) or an install
        // in progress is not a failure: say so and retry a few
        // times, reusing the eventual result instead of showing a
        // misleading «could not check».
        if (err === 'update_checking' || err === 'update_installing') {
          // Rust says an install is running: lock the
          // install button for it too (round 13).
          if (err === 'update_installing') {
            updateInstallPending = true;
          }
          setUpdateStatus(err === 'update_installing'
            ? 'updateInstalling' : 'updateChecking');
          // Wait for the in-flight (widget) check to settle and
          // reuse its result (round-5 small): giving up after a
          // few seconds showed a misleading failure and left
          // the install button hidden even when that check then
          // succeeded. The install button is never touched on
          // this path. ~5 minutes of retries outlasts the
          // updater timeout, so a still-busy answer after that
          // is a genuine hang, reported honestly below.
          if ((attempt || 0) < 120) {
            setTimeout(function () {
              checkUpdates(manual, (attempt || 0) + 1);
            }, 2500);
            return; // stay busy while waiting
          }
          // Retries exhausted: never leave «checking…» hanging
          // forever — report the failure honestly.
          setUpdateStatus('updateFailed');
          setUpdateBusy(false);
          return;
        }
        if (manual) setUpdateStatus('updateFailed');
        setUpdateBusy(false);
      });
    }
    el['btn-check-updates'].addEventListener('click', function () { checkUpdates(true); });
    el['btn-install-update'].addEventListener('click', function () {
      if (!invoke || updateBusy || updateInstallPending) return;
      setUpdateBusy(true);
      setUpdateStatus('updateInstalling');
      invoke('install_update').then(function () {
        el['btn-install-update'].hidden = true;
        // Rust restarts the app on success; if this resolves
        // without a restart, «installing…» must not stay on
        // screen forever (round 4 small).
        setUpdateStatus(null);
      }).catch(function (err) {
        // update_install_timeout: the installer is still
        // running under Rust's watcher and will restart the
        // app if it succeeds — not a retryable failure, and
        // the install button stays disabled (round 12
        // small) instead of inviting a second install.
        var stillInstalling = err === 'update_installing'
          || (typeof err === 'string'
            && err.indexOf('update_install_timeout') === 0);
        if (stillInstalling) updateInstallPending = true;
        setUpdateStatus(stillInstalling
          ? 'updateInstalling' : 'updateFailed');
      }).then(function () { setUpdateBusy(false); });
    });
    [['btn-open-releases', 'https://github.com/el3ssal/meeqat/releases'],
     ['btn-open-repo', 'https://github.com/el3ssal/meeqat'],
     ['btn-open-support', 'https://ko-fi.com/el3ssal']].forEach(function (pair) {
      el[pair[0]].addEventListener('click', function () {
        if (invoke) {
          invoke('open_external', { url: pair[1] }).then(function () {
            clearSectionMessageIf('about', ['linkOpenFailed']);
            if (updateStatusKey === 'linkOpenFailed') {
              setUpdateStatus(null);
            }
          }).catch(function () {
            setUpdateStatus('linkOpenFailed');
            setSectionMessageKey('about', 'linkOpenFailed');
          });
        } else {
          updateStatusKey = null; updateStatusVersion = null;
          el['update-status'].textContent = pair[1];
        }
      });
    });

    el['chk-tracking'].addEventListener('change', function () {
      var gen = markDirty('tracking');
      state.shell.tracking_enabled = el['chk-tracking'].checked;
      // 'toggle' sends no day record: enabling tracking must not
      // write an all-false day into the log (round 4 small).
      renderTracking(); saveTracking('toggle', gen);
    });
    el['btn-reset-tracking'].addEventListener('click', function () {
      var gen = markDirty('tracking');
      state.shell.tracking = {};
      renderTracking(); saveTracking('reset', gen);
    });
    el['sel-monitor'].addEventListener('change', function () {
      var gen = markDirty('monitor');
      var name = el['sel-monitor'].value || null;
      state.shell.monitor_name = name;
      if (invoke) {
        var seq = ++saveSeq;
        trackSave(invoke('set_monitor', { name: name })
          .then(function (shell) {
            applyShellFromSave(seq, shell, 'monitor', gen);
            clearSectionMessageIf('appearance', SAVE_ANSWERED_KEYS);
          })
          .catch(function (err) {
            failGroup('monitor', gen);
            if (groupGen.monitor === gen) {
              refreshShell();
              setSectionMessageKey('appearance', rustErrorKey(err, 'saveFailed'));
            }
            throw err; // flushPendingSaves aborts export/import
          }), 'monitor', gen);
      } else {
        ackGroup('monitor', gen);
        clearSectionMessageIf('appearance', SAVE_ANSWERED_KEYS);
        persistSettings();
      }
    });
    el['chk-autostart'].addEventListener('change', function () {
      var gen = markDirty('autostart');
      if (!invoke) {
        state.shell.autostart = el['chk-autostart'].checked;
        ackGroup('autostart', gen);
        clearSectionMessageIf('appearance', SAVE_ANSWERED_KEYS);
        renderShell(); persistSettings(); return;
      }
      saveShellToggle('autostart', 'set_autostart', 'enabled',
        el['chk-autostart'].checked, gen);
    });
    el['chk-tray'].addEventListener('change', function () {
      var gen = markDirty('tray');
      if (!invoke) {
        state.shell.tray_visible = el['chk-tray'].checked;
        ackGroup('tray', gen);
        clearSectionMessageIf('appearance', SAVE_ANSWERED_KEYS);
        renderShell(); persistSettings(); return;
      }
      saveShellToggle('tray', 'set_tray_visible', 'visible',
        el['chk-tray'].checked, gen);
    });
  }

  function init() {
    wireEvents();
    ensureSectionMessages();
    ensureNotes(); // macOS: hide current-location before first paint settles
    renderCurrentLocation();
    if (invoke) setControlsEnabled(false); // until shell arrives
    var section = params.get('section');
    if (section) showSection(section);
    // Debounced saves flush on blur/hide/close: coalescing must
    // never lose the last change.
    window.addEventListener('blur', flushPendingSaves);
    window.addEventListener('beforeunload', flushPendingSaves);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) flushPendingSaves();
    });
    // Midnight rollover while the window stays open: tracking
    // checkboxes/stats follow the new civil date.
    var lastKey = L.dateKey(now());
    setInterval(function () {
      var key = L.dateKey(now());
      if (key !== lastKey) {
        lastKey = key;
        renderTracking();
      }
      if (invoke && !shellLoaded) refreshShell();
      // «Location unknown» retries for the whole session
      // (round-5 small), not only at startup.
      if (invoke && !state.locationKnown) {
        refreshLocationState(false, true);
      }
    }, 30000);
    if (tauri && tauri.event && tauri.event.listen) {
      tauri.event.listen('settings-changed', function (e) {
        onSettingsChanged(e && e.payload);
      }).catch(function () {});
    }
    if (invoke) {
      refreshLocationState();
      refreshShell();
    } else {
      // DEV-ONLY plain-browser path (screenshots).
      try {
        var saved = S.normalizeSettings(
          JSON.parse(localStorage.getItem('meeqat-settings') || '{}'));
        Object.assign(state.shell, saved);
        if (params.get('lang')) state.shell.language = params.get('lang');
        if (params.get('theme')) {
          state.shell.theme = params.get('theme');
          state.shell.settings_theme = params.get('theme');
        }
        if (params.get('settings_theme')) {
          state.shell.settings_theme = params.get('settings_theme');
        }
        if (params.get('tracking') === '1') state.shell.tracking_enabled = true;
      } catch (e) { /* ignore */ }
      applyShell(state.shell);
    }
  }

  init();
})();
