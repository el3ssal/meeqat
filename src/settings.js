// Pure settings normalization — mirror of Rust `parse_settings`/`clean`
// in src-tauri/src/cache.rs (same defaults, same test cases both sides).
// The Rust copy is authoritative in the shipped app; this copy serves the
// plain-browser dev path (localStorage) and defensive normalization of
// shell-state payloads. No DOM, no network, no Tauri here.
(function (global) {
  'use strict';

  // raw: parsed JSON object (or anything). Returns a complete settings
  // object: scale clamped 0.6..2, autostart and tray_visible default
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

  function normalizeSettings(raw) {
    var s = raw && typeof raw === 'object' ? raw : {};
    var scale = typeof s.scale === 'number' && isFinite(s.scale) ? s.scale : 1;
    return {
      scale: Math.min(2, Math.max(0.6, scale)),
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
      dst_mode: s.dst_mode === 'on' || s.dst_mode === 'off' ? s.dst_mode : 'auto'
    };
  }

  var api = { normalizeSettings: normalizeSettings };
  global.MeeqatSettings = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
