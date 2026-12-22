// Pure prayer/countdown logic — the ONE place this algorithm lives.
// Loaded by the frontend as a classic script (window.PrayerLogic) and by
// Node tests via module.exports. No DOM, no network, no Tauri here.
(function (global) {
  'use strict';

  var PRAYERS = ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'];
  var NAMES_AR = {
    fajr: 'الفجر', sunrise: 'الشروق', dhuhr: 'الظهر',
    asr: 'العصر', maghrib: 'المغرب', isha: 'العشاء'
  };

  // Embedded last-resort fallback: Benha, Egypt, 22 Dec 2026 (method 5 values
  // supplied in the Batch 1 spec). Used ONLY before the first successful sync
  // (or in the plain-browser dev path). It is mapped onto today/tomorrow so
  // the countdown stays sane; prayer times drift ~1 min/day, and the first
  // live sync replaces it entirely. Documented in MASTER.md / README.
  var FALLBACK_TODAY = {
    fajr: '05:15', sunrise: '06:48', dhuhr: '11:54',
    asr: '14:41', maghrib: '16:59', isha: '18:23'
  };
  var FALLBACK_TOMORROW_FAJR = '05:16';

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function dateKey(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function addDays(d, n) {
    var c = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
    return c;
  }

  // "05:15" (24h, as stored) -> minutes since midnight, or null if invalid.
  function parseTimeToMinutes(s) {
    if (typeof s !== 'string') return null;
    var m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
    if (!m) return null;
    var h = Number(m[1]), min = Number(m[2]);
    if (h > 23 || min > 59) return null;
    return h * 60 + min;
  }

  // "14:41" -> "02:41" (12-hour, zero-padded, no AM/PM marker per spec).
  function format12h(s) {
    var mins = parseTimeToMinutes(s);
    if (mins === null) return '--:--';
    var h = Math.floor(mins / 60) % 12;
    if (h === 0) h = 12;
    return pad2(h) + ':' + pad2(mins % 60);
  }

  // Seconds -> "HH:MM:SS" (hours may exceed 23 only if data is broken;
  // a real next-prayer gap is always < 24h).
  function formatCountdown(totalSeconds) {
    if (totalSeconds < 0) totalSeconds = 0;
    var h = Math.floor(totalSeconds / 3600);
    var m = Math.floor((totalSeconds % 3600) / 60);
    var s = totalSeconds % 60;
    return pad2(h) + ':' + pad2(m) + ':' + pad2(s);
  }

  // Presentation split for the pill countdown: HH:MM large, seconds
  // smaller (prototype look) — value/ticking unchanged.
  function splitCountdown(totalSeconds) {
    var full = formatCountdown(totalSeconds);
    return { main: full.slice(0, 5), seconds: full.slice(6) };
  }

  function dayIsValid(day) {
    if (!day) return false;
    var keys = ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha'];
    var prev = -1;
    for (var i = 0; i < keys.length; i++) {
      var mins = parseTimeToMinutes(day[keys[i]]);
      if (mins === null || mins <= prev) return false;
      prev = mins;
    }
    return true;
  }

  // days: { 'YYYY-MM-DD': {fajr,sunrise,dhuhr,asr,maghrib,isha} } (24h strings)
  // now: Date. Returns null when today/tomorrow data is missing or invalid,
  // otherwise { today, nextKey, nextTime24, nextAt (Date), secondsLeft }.
  // Sunrise is displayed but is NEVER the countdown target.
  function computeState(days, now) {
    if (!days) return null;
    var today = days[dateKey(now)];
    if (!dayIsValid(today)) return null;
    var nowSec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
    for (var i = 0; i < PRAYERS.length; i++) {
      var key = PRAYERS[i];
      var atSec = parseTimeToMinutes(today[key]) * 60;
      if (atSec > nowSec) {
        return {
          today: today, nextKey: key, nextTime24: today[key],
          secondsLeft: atSec - nowSec, isTomorrow: false
        };
      }
    }
    // After Isha: target tomorrow's Fajr.
    var tomorrow = days[dateKey(addDays(now, 1))];
    if (!tomorrow || parseTimeToMinutes(tomorrow.fajr) === null) return null;
    var fajrSec = parseTimeToMinutes(tomorrow.fajr) * 60;
    return {
      today: today, nextKey: 'fajr', nextTime24: tomorrow.fajr,
      secondsLeft: (86400 - nowSec) + fajrSec, isTomorrow: true
    };
  }

  // Wall-clock "now" in an IANA timezone, as a Date whose local fields
  // equal that zone's wall time. Prayer times are location-local, so the
  // countdown must compare against location-local now, not device-local.
  // Invalid/absent zone -> device-local now.
  function zonedNow(date, timeZone) {
    if (!timeZone) return date;
    try {
      var parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timeZone, hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
      }).formatToParts(date);
      var v = {};
      parts.forEach(function (p) { v[p.type] = Number(p.value); });
      if (!v.year || !v.month || !v.day) return date;
      return new Date(v.year, v.month - 1, v.day, v.hour % 24, v.minute, v.second);
    } catch (e) { return date; }
  }

  function fallbackDays(now) {
    var days = {};
    days[dateKey(now)] = Object.assign({}, FALLBACK_TODAY);
    var t = Object.assign({}, FALLBACK_TODAY);
    t.fajr = FALLBACK_TOMORROW_FAJR;
    days[dateKey(addDays(now, 1))] = t;
    return days;
  }

  // Reminder due? Next prayer (never sunrise) in (14:00, 15:00]
  // minutes: fires once inside that minute, never late with a wrong
  // "15 minutes" claim. Returns {prayer, dateKey, dedupeKey} or null.
  // Caller dedupes by dedupeKey (Rust also persists it).
  function reminderDue(days, now) {
    var st = computeState(days, now);
    if (!st) return null;
    if (st.secondsLeft > 900 || st.secondsLeft <= 840) return null;
    var dk = dateKey(st.isTomorrow ? addDays(now, 1) : now);
    return { prayer: st.nextKey, dateKey: dk, dedupeKey: dk + ':' + st.nextKey };
  }

  // Prayer due NOW: one of the five prayers (never sunrise) whose
  // minute started within the last 60 seconds. Fires once in that
  // minute, never late (an app started 5 min after Maghrib must not
  // blast the adhan). Returns {prayer, dateKey, dedupeKey} or null.
  function prayerDue(days, now) {
    if (!days) return null;
    var today = days[dateKey(now)];
    if (!dayIsValid(today)) return null;
    var nowSec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
    for (var i = 0; i < PRAYERS.length; i++) {
      var diff = nowSec - parseTimeToMinutes(today[PRAYERS[i]]) * 60;
      if (diff >= 0 && diff < 60) {
        var dk = dateKey(now);
        return { prayer: PRAYERS[i], dateKey: dk, dedupeKey: dk + ':' + PRAYERS[i] };
      }
    }
    return null;
  }

  // Which recording a prayer uses: Fajr has its own adhan (with
  // «الصلاة خير من النوم» twice after حي على الفلاح); the other four
  // share the regular recording.
  function adhanKind(prayer) { return prayer === 'fajr' ? 'fajr' : 'regular'; }

  // UTC offset (minutes) of an IANA zone at an instant, via Intl.
  // Invalid/absent zone -> null.
  function tzOffsetMinutes(date, timeZone) {
    if (!timeZone) return null;
    try {
      var parts = new Intl.DateTimeFormat('en-US', {
        timeZone: timeZone, hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
      }).formatToParts(date);
      var v = {};
      parts.forEach(function (x) { v[x.type] = Number(x.value); });
      var asUTC = Date.UTC(v.year, v.month - 1, v.day, v.hour % 24, v.minute, v.second);
      return Math.round((asUTC - date.getTime()) / 60000);
    } catch (e) { return null; }
  }

  // DST override shift, in minutes, to ADD to the cached (auto,
  // location-tz) prayer times. mode: 'auto' | 'on' | 'off'.
  // Auto = location timezone rules (Aladhan times already carry them).
  // Manual on/off forces standard+1h / standard, where standard is
  // the year's minimum offset (Jan/Jul sampled) — so a zone with no
  // DST shifts +1h when forced on and 0 when forced off. Display,
  // countdown, reminder and adhan all consume the shifted days, so
  // one shift here moves everything together. No refetch needed.
  function dstShiftMinutes(now, timeZone, mode) {
    if (mode !== 'on' && mode !== 'off') return 0;
    var cur = tzOffsetMinutes(now, timeZone);
    if (cur === null) return mode === 'on' ? 60 : 0;
    var y = now.getFullYear();
    var jan = tzOffsetMinutes(new Date(Date.UTC(y, 0, 15, 12)), timeZone);
    var jul = tzOffsetMinutes(new Date(Date.UTC(y, 6, 15, 12)), timeZone);
    var standard = Math.min(jan === null ? cur : jan, jul === null ? cur : jul);
    var desired = mode === 'on' ? standard + 60 : standard;
    return desired - cur;
  }

  // Shift every stored time by `minutes` (may cross midnight into the
  // adjacent date). Returns a NEW days object; input untouched.
  function shiftDays(days, minutes) {
    if (!days || !minutes) return days;
    var out = {};
    Object.keys(days).sort().forEach(function (dk) {
      var parts = dk.split('-').map(Number);
      var base = new Date(parts[0], parts[1] - 1, parts[2]);
      Object.keys(days[dk]).forEach(function (key) {
        var mins = parseTimeToMinutes(days[dk][key]);
        if (mins === null) return;
        var total = mins + minutes;
        var dayOffset = Math.floor(total / 1440);
        var within = total - dayOffset * 1440;
        var ndk = dateKey(addDays(base, dayOffset));
        if (!out[ndk]) out[ndk] = {};
        out[ndk][key] = pad2(Math.floor(within / 60)) + ':' + pad2(within % 60);
      });
    });
    return out;
  }

  // Per-prayer manual minute offsets (-30..+30): shift each key by
  // its own offset (may cross midnight). Display, countdown,
  // reminder and adhan all consume the shifted days.
  function applyOffsets(days, offsets) {
    if (!days || !offsets) return days;
    var any = Object.keys(offsets).some(function (k) { return offsets[k]; });
    if (!any) return days;
    var out = {};
    Object.keys(days).sort().forEach(function (dk) {
      var parts = dk.split('-').map(Number);
      var base = new Date(parts[0], parts[1] - 1, parts[2]);
      Object.keys(days[dk]).forEach(function (key) {
        var mins = parseTimeToMinutes(days[dk][key]);
        if (mins === null) return;
        var total = mins + (offsets[key] || 0);
        var dayOffset = Math.floor(total / 1440);
        var within = total - dayOffset * 1440;
        var ndk = dateKey(addDays(base, dayOffset));
        if (!out[ndk]) out[ndk] = {};
        out[ndk][key] = pad2(Math.floor(within / 60)) + ':' + pad2(within % 60);
      });
    });
    return out;
  }

  var api = {
    PRAYERS: PRAYERS, NAMES_AR: NAMES_AR,
    FALLBACK_TODAY: FALLBACK_TODAY, FALLBACK_TOMORROW_FAJR: FALLBACK_TOMORROW_FAJR,
    pad2: pad2, dateKey: dateKey, addDays: addDays,
    parseTimeToMinutes: parseTimeToMinutes, format12h: format12h,
    formatCountdown: formatCountdown, splitCountdown: splitCountdown,
    dayIsValid: dayIsValid,
    computeState: computeState, fallbackDays: fallbackDays, zonedNow: zonedNow,
    reminderDue: reminderDue, prayerDue: prayerDue, adhanKind: adhanKind,
    tzOffsetMinutes: tzOffsetMinutes, dstShiftMinutes: dstShiftMinutes,
    shiftDays: shiftDays, applyOffsets: applyOffsets
  };
  global.PrayerLogic = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
