// Pure settings normalization — mirror of Rust `parse_settings`/`clean`
// in src-tauri/src/cache.rs (same defaults, same test cases both sides).
// The Rust copy is authoritative in the shipped app; this copy serves the
// plain-browser dev path (localStorage) and defensive normalization of
// shell-state payloads. No DOM, no network, no Tauri here.
(function (global) {
  'use strict';

  // raw: parsed JSON object (or anything). Returns a complete settings
  // object: scale clamped 0.35..2.5, autostart and tray_visible default
  // true, explicit false respected. A legacy `form` field (compact era)
  // is ignored — there is only the wide form.
  function normalizePrayers(raw) {
    var p = raw && typeof raw === 'object' ? raw : {};
    return {
      fajr: p.fajr !== false, dhuhr: p.dhuhr !== false,
      asr: p.asr !== false, maghrib: p.maghrib !== false,
      isha: p.isha !== false
    };
  }

  var OFFSET_KEYS = ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha'];
  function normalizeOffsets(raw) {
    var o = raw && typeof raw === 'object' ? raw : {};
    var out = {};
    OFFSET_KEYS.forEach(function (k) {
      var v = typeof o[k] === 'number' && isFinite(o[k]) ? Math.round(o[k]) : 0;
      out[k] = Math.min(30, Math.max(-30, v));
    });
    return out;
  }

  function normalizeSettings(raw) {
    var s = raw && typeof raw === 'object' ? raw : {};
    var scale = typeof s.scale === 'number' && isFinite(s.scale) ? s.scale : 1;
    return {
      scale: Math.min(2.5, Math.max(0.35, scale)),
      autostart: s.autostart !== false,
      tray_visible: s.tray_visible !== false,
      autostart_error: typeof s.autostart_error === 'string' && s.autostart_error
        ? s.autostart_error : null,
      tray_error: typeof s.tray_error === 'string' && s.tray_error
        ? s.tray_error : null,
      reminder_enabled: s.reminder_enabled === true,
      asr_school: s.asr_school === 1 ? 1 : 0,
      // Adhan + at-prayer notification default ON (Ahmed chose
      // «أذان كامل مضمّن + إشعارات»); explicit false respected.
      // Fajr toggle is separate: its recording differs.
      adhan_enabled: s.adhan_enabled !== false,
      adhan_prayers: normalizePrayers(s.adhan_prayers),
      adhan_volume: typeof s.adhan_volume === 'number' && isFinite(s.adhan_volume)
        ? Math.min(1, Math.max(0, s.adhan_volume)) : 0.8,
      prayer_notification_enabled: s.prayer_notification_enabled !== false,
      // DST: 'auto' (location tz rules) | 'on' | 'off'.
      dst_mode: s.dst_mode === 'on' || s.dst_mode === 'off' ? s.dst_mode : 'auto',
      // Global features: null method = auto by country; Arabic UI
      // default (Ahmed); dark theme = prototype exact.
      calc_method: typeof s.calc_method === 'number' && isFinite(s.calc_method)
        ? s.calc_method : null,
      language: ['ar','en','ur','id','tr','fr'].indexOf(s.language) >= 0 ? s.language : 'ar',
      offsets: normalizeOffsets(s.offsets),
      hijri_adjust: s.hijri_adjust === 1 || s.hijri_adjust === -1
        ? s.hijri_adjust : 0,
      muezzin: typeof s.muezzin === 'string' && s.muezzin ? s.muezzin : 'default',
      theme: s.theme === 'light' ? 'light' : 'dark',
      font_scale: typeof s.font_scale === 'number' && isFinite(s.font_scale)
        ? Math.min(1.3, Math.max(0.85, s.font_scale)) : 1,
      ramadan_mode: s.ramadan_mode === 'on' || s.ramadan_mode === 'off' ? s.ramadan_mode : 'auto',
      ramadan_reminder: s.ramadan_reminder === true,
      high_lat_rule: s.high_lat_rule === 'seventh' || s.high_lat_rule === 'middle'
        ? s.high_lat_rule : 'angle',
      shortcut_toggle: typeof s.shortcut_toggle === 'string' && s.shortcut_toggle
        ? s.shortcut_toggle : 'Ctrl+Alt+M',
      shortcut_stop: typeof s.shortcut_stop === 'string' && s.shortcut_stop
        ? s.shortcut_stop : 'Ctrl+Alt+S',
      shortcut_error: typeof s.shortcut_error === 'string' && s.shortcut_error
        ? s.shortcut_error : null,
      update_auto_check: s.update_auto_check !== false,
      version: typeof s.version === 'string' ? s.version : null,
      tracking_enabled: s.tracking_enabled === true,
      tracking: (s.tracking && typeof s.tracking === 'object') ? s.tracking : {},
      monitor_name: typeof s.monitor_name === 'string' && s.monitor_name
        ? s.monitor_name : null
    };
  }

  // Backup envelope (mirror of cache.rs parse_backup/make_backup).
  function makeBackup(settings) {
    return JSON.stringify({ app: 'meeqat', version: 1, settings: settings });
  }
  function parseBackup(raw) {
    var v;
    try { v = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return null; }
    if (!v || v.app !== 'meeqat' || v.version !== 1
        || !v.settings || typeof v.settings !== 'object') return null;
    return normalizeSettings(v.settings);
  }

  var api = { normalizeSettings: normalizeSettings,
    makeBackup: makeBackup, parseBackup: parseBackup };
  global.MeeqatSettings = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
