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

  var DAY_KEYS = ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha'];

  // Unwrapped minutes for one prayer day: each event may cross
  // midnight, so minutes can exceed 1440 (Reykjavik in June: Maghrib
  // 00:04 -> 1444, Isha 00:53 -> 1493) or, for a Fajr shifted to the
  // previous evening by a manual offset/DST override, go negative
  // (23:10 the night before -> -50). The prayer day keeps its civil
  // date identity; only the minute axis unwraps. Returns
  // {fajr,sunrise,dhuhr,asr,maghrib,isha} in unwrapped minutes, or
  // null when any event is missing/unparseable or the sequence is
  // not a plausible single day.
  //
  // FINAL RULES (Rust cache validation mirrors these exactly):
  // 1. Every event must parse as HH:MM (00:00-23:59).
  // 2. Anchor (round 14, medium 6): the sequence is unwrapped
  //    relative to itself first, then shifted whole so Dhuhr —
  //    solar noon, the event that names the civil date — falls
  //    on that date ([0, 1440)). No fixed noon rule for Fajr:
  //    Fajr 12:20 before sunrise 12:40 / Dhuhr 13:00 is today
  //    (a zone/coordinate mismatch shifting the whole day into
  //    the afternoon), while Fajr 23:10 before sunrise 06:00 /
  //    Dhuhr 12:00 is the previous evening (-50). The old
  //    Fajr-after-12:00 rule shifted the first day entire to
  //    yesterday: rows showed, but no countdown/adhan/reminder
  //    ever fired for it.
  // 3. Each later event takes the representative clock + 1440*k
  //    whose gap from the previous event lies in [-60, 840]
  //    minutes (unique when it exists: the interval is 900 wide,
  //    representatives are 1440 apart). No such representative ->
  //    invalid. The forward bound 840 (14h) rejects a reversed
  //    pair presenting as a ~24h-minus-small gap; no legitimate
  //    consecutive pair reaches it, even middle-of-the-night
  //    portions plus ±30 offsets. The backward bound -60 is the
  //    largest reversal the user's own per-prayer offsets can
  //    explain (neighbour -30 against +30 on a raw gap of 0, e.g.
  //    Dhuhr/Asr sharing a minute on a short winter day, or a
  //    sunrise offset crossing midnight backwards past Fajr at
  //    Lulea in June): such a day stays valid with each event at
  //    its true instant, even when two neighbours swap order.
  //    A reversal beyond 60 minutes cannot come from offsets and
  //    is corrupt data.
  // 4. Offset-feasibility: the unwrapped minutes must admit a
  //    non-decreasing "raw" sequence within ±30 of each event
  //    (the raw day before per-prayer offsets; a common DST shift
  //    is absorbed in the raw sequence). Greedy earliest choice.
  //    This rejects a descending staircase whose individual steps
  //    each fit rule 3 but which no ordered raw day explains.
  // 5. Fajr->Isha span must lie in [60, 1800). A span of 24h or
  //    more is NOT by itself implausible: Fairbanks on 21 June
  //    with interval Isha (Umm Al-Qura/Gulf/Qatar) spans exactly
  //    1440+ minutes, and manual offsets (Fajr -30 / Isha +30) or
  //    Ramadan's +120 push a long day further still — the honest
  //    ceiling is 30h. The floor rejects a collapsed all-equal
  //    "day", equal neighbours notwithstanding.
  // Equal neighbours are allowed throughout (gap 0).
  // Whole-sequence shift placing the anchor event on the civil
  // date (rule 2 above; partial days share it — see
  // partialDayMinutes). Daytime anchors (Dhuhr, else sunrise,
  // else Asr) land in [0, 1440); an Isha anchor lands in
  // [720, 2160), so a 00:04 Maghrib before a known Isha is
  // tonight after midnight while a 12:18 polar Maghrib stays
  // today.
  // No daytime anchor and no Isha (round 15 small): the
  // nearest known event anchors instead, placed nearest its
  // usual clock time. A Maghrib with no Isha after it lands
  // in [360, 1800) — nearest 18:00 — so a lone 11:00 polar
  // sunset (or Fajr 07:00 + Maghrib 11:00) stays today
  // instead of drifting whole to tomorrow under the old
  // [720, 2160) evening window, while a lone 00:04 Maghrib
  // is still tonight after midnight. A lone Fajr lands
  // nearest 05:00 ([-420, 1020)): a 12:20 Fajr is today
  // (a whole day shifted into the afternoon), while the
  // old contract survives for a true evening clock — a
  // 23:10 Fajr is still the night that ends this morning.
  function loneFajrMinutes(f) {
    return f >= 1020 ? f - 1440 : f;
  }
  function anchorShiftMinutes(out) {
    var daytime = ['dhuhr', 'sunrise', 'asr'];
    for (var i = 0; i < daytime.length; i++) {
      if (out[daytime[i]] !== undefined) {
        return -1440 * Math.floor(out[daytime[i]] / 1440);
      }
    }
    if (out.isha !== undefined) {
      return -1440 * Math.floor((out.isha - 720) / 1440);
    }
    if (out.maghrib !== undefined) {
      return -1440 * Math.floor((out.maghrib - 360) / 1440);
    }
    if (out.fajr !== undefined) {
      return loneFajrMinutes(out.fajr) - out.fajr;
    }
    return 0;
  }
  function applyAnchorShift(out) {
    var shift = anchorShiftMinutes(out);
    if (shift) {
      Object.keys(out).forEach(function (key) { out[key] += shift; });
    }
    return out;
  }
  function dayMinutes(day) {
    if (!day) return null;
    var out = {};
    var prev = null;
    var rawPrev = null; // greedy raw-sequence choice (rule 4)
    for (var i = 0; i < DAY_KEYS.length; i++) {
      var mins = parseTimeToMinutes(day[DAY_KEYS[i]]);
      if (mins === null) return null;
      if (i > 0) {
        var gap = mins - prev;
        while (gap > 840) { mins -= 1440; gap -= 1440; }
        while (gap < -60) { mins += 1440; gap += 1440; }
        if (gap > 840 || gap < -60) return null;
      }
      var raw = rawPrev === null ? mins - 30
        : Math.max(mins - 30, rawPrev);
      if (raw > mins + 30) return null;
      rawPrev = raw;
      out[DAY_KEYS[i]] = mins;
      prev = mins;
    }
    if (out.isha - out.fajr >= 1800) return null;
    if (out.isha - out.fajr < 60) return null;
    return applyAnchorShift(out);
  }

  function dayIsValid(day) { return dayMinutes(day) !== null; }

  // Unwrapped minutes for the KNOWN events of a partial day
  // (round 13, medium 1): a polar day whose Asr does not occur
  // still knows Fajr/sunrise/Dhuhr/Maghrib/Isha (Tromso
  // 2026-01-15), and those known events must carry the
  // countdown/adhan/reminder/Ramadan instead of the day being
  // reduced to Fajr alone. Returns {key: unwrappedMinutes}
  // for parseable events only, or null when nothing is known
  // or the known sequence is implausible. A day with ALL six
  // events present must pass dayMinutes whole — a corrupt
  // full day is never resurrected as a partial. Neighbour
  // gaps may span missing events, so the forward bound is
  // 1080 (18h) instead of dayMinutes' 840; the backward bound
  // stays -60 (the offset-explained reversal) and the same
  // offset-feasibility rule applies to the known sequence.
  // Anchoring (round 14, medium 6): relative unwrap, then the
  // whole known sequence shifts so its anchor event sits on
  // the civil date (anchorShiftMinutes) — Fajr is placed by
  // the next known event, never by a fixed noon rule, and a
  // first-known Maghrib/Isha likewise by what follows it
  // (Maghrib 11:00 before a known Isha 12:00 is today's polar
  // sunset; Maghrib 00:04 is tonight after midnight). With
  // no daytime anchor and no Isha (round 15 small) the
  // nearest known event anchors nearest its usual clock:
  // a lone Maghrib 11:00 and a lone Fajr 12:20 stay today
  // instead of drifting whole to tomorrow/yesterday.
  function partialDayMinutes(day) {
    if (!day) return null;
    var known = DAY_KEYS.filter(function (key) {
      return parseTimeToMinutes(day[key]) !== null;
    });
    if (!known.length) return null;
    if (known.length === DAY_KEYS.length) return dayMinutes(day);
    var out = {};
    var prev = null;
    var rawPrev = null;
    for (var i = 0; i < known.length; i++) {
      var key = known[i];
      var mins = parseTimeToMinutes(day[key]);
      if (prev !== null) {
        var gap = mins - prev;
        while (gap > 1080) { mins -= 1440; gap -= 1440; }
        while (gap < -60) { mins += 1440; gap += 1440; }
        if (gap > 1080 || gap < -60) return null;
      }
      var raw = rawPrev === null ? mins - 30
        : Math.max(mins - 30, rawPrev);
      if (raw > mins + 30) return null;
      rawPrev = raw;
      out[key] = mins;
      prev = mins;
    }
    var first = out[known[0]];
    var last = out[known[known.length - 1]];
    if (last - first >= 1800) return null;
    if (out.fajr !== undefined && out.isha !== undefined
        && out.isha - out.fajr < 60) return null;
    return applyAnchorShift(out);
  }

  // What the local engine may keep for one civil date: the full
  // day when valid; otherwise every KNOWN event of a plausible
  // partial day (round 13, medium 1 — unknown events stay
  // absent and dash honestly, never invented). An implausible
  // partial falls back to a known Fajr alone (the old polar-
  // night contract); anything else is null.
  function usableLocalDay(day) {
    if (!day) return null;
    if (dayIsValid(day)) return day;
    var mins = partialDayMinutes(day);
    if (mins) {
      var out = {};
      Object.keys(mins).forEach(function (key) { out[key] = day[key]; });
      return out;
    }
    if (parseTimeToMinutes(day.fajr) !== null) return { fajr: day.fajr };
    return null;
  }

  function parseDateKey(dk) {
    var p = String(dk).split('-').map(Number);
    return { y: p[0], mo: p[1], d: p[2] };
  }

  // Real instant (ms since epoch) of a wall-clock time in an IANA
  // zone: `minutes` is unwrapped minutes from that civil date's
  // midnight (may exceed 1440 / go negative). Iterating the Intl
  // offset twice lands on the correct side of a DST transition.
  // Ambiguous (repeated-hour) times resolve to the occurrence whose
  // UTC offset matches the offset in effect at noon of the prayer
  // day (`dateKeyStr`) — the offset the day's times were computed
  // with: a Fajr at 01:30 on fall-back day (computed with the
  // post-transition noon offset) is the second 01:30, while a
  // Maghrib at 01:30 belonging to the previous prayer day (minutes
  // > 1440, computed with that day's pre-transition offset) is the
  // first. Nonexistent (skipped-hour) times resolve to the nearest
  // real instant, so a countdown/adhan across a transition uses
  // true elapsed time instead of wall-clock subtraction. Invalid
  // zone -> the wall time read as device-local.
  var wallInstantCache = {};
  function wallToInstantMs(dateKeyStr, minutes, timeZone) {
    var cacheKey = timeZone + '|' + dateKeyStr + '|' + minutes;
    if (wallInstantCache[cacheKey] !== undefined) {
      return wallInstantCache[cacheKey];
    }
    var result = computeWallToInstantMs(dateKeyStr, minutes, timeZone);
    if (Object.keys(wallInstantCache).length > 500) wallInstantCache = {};
    wallInstantCache[cacheKey] = result;
    return result;
  }
  function computeWallToInstantMs(dateKeyStr, minutes, timeZone) {
    var p = parseDateKey(dateKeyStr);
    var wallUtc = Date.UTC(p.y, p.mo - 1, p.d) + minutes * 60000;
    if (!timeZone) return new Date(p.y, p.mo - 1, p.d).getTime() + minutes * 60000;
    // Candidate instants: one per distinct offset the zone uses
    // around that wall time; a candidate is real only if the zone
    // actually has that offset at the candidate instant (its wall
    // fields then match the request exactly). Two real candidates
    // = the repeated hour; zero = the skipped hour.
    var offsets = [];
    [-86400000, 0, 86400000].forEach(function (delta) {
      var off = tzOffsetMinutes(new Date(wallUtc + delta), timeZone);
      if (off === null) return;
      if (offsets.indexOf(off) === -1) offsets.push(off);
    });
    if (!offsets.length) {
      return new Date(p.y, p.mo - 1, p.d).getTime() + minutes * 60000;
    }
    var real = offsets.map(function (off) { return wallUtc - off * 60000; })
      .filter(function (cand, idx) {
        return tzOffsetMinutes(new Date(cand), timeZone) === offsets[idx];
      });
    if (real.length === 1) return real[0];
    if (real.length > 1) {
      // Repeated hour: prefer the occurrence carrying the prayer
      // day's noon offset (see header); fall back to the later one.
      var noonUtc = Date.UTC(p.y, p.mo - 1, p.d) + 720 * 60000;
      var noonGuess = noonUtc;
      for (var j = 0; j < 3; j++) {
        var noonOff = tzOffsetMinutes(new Date(noonGuess), timeZone);
        if (noonOff === null) break;
        var noonNext = noonUtc - noonOff * 60000;
        if (noonNext === noonGuess) break;
        noonGuess = noonNext;
      }
      var dayOff = tzOffsetMinutes(new Date(noonGuess), timeZone);
      for (var k = 0; k < real.length; k++) {
        if (tzOffsetMinutes(new Date(real[k]), timeZone) === dayOff) return real[k];
      }
      return Math.max.apply(null, real);
    }
    // Skipped hour (round 13 small): the requested wall time
    // does not exist, so land on the nearest real instant —
    // the transition instant itself, where the wall clock
    // jumps over the gap (New York 2026-03-08 02:30 ->
    // 07:00Z, wall 03:00; the old iteration landed 07:30Z, a
    // prayer inside the gap firing an hour late). Both gap
    // boundaries are this one instant, so it is the nearest
    // real instant from either side. Binary-search the offset
    // change between the two candidate instants.
    var lo = Math.min.apply(null, offsets.map(function (off) {
      return wallUtc - off * 60000;
    }));
    var hi = Math.max.apply(null, offsets.map(function (off) {
      return wallUtc - off * 60000;
    }));
    var loOff = tzOffsetMinutes(new Date(lo), timeZone);
    if (loOff === null || lo === hi) return lo;
    while (hi - lo > 1) {
      var mid = lo + Math.floor((hi - lo) / 2);
      if (tzOffsetMinutes(new Date(mid), timeZone) === loOff) lo = mid;
      else hi = mid;
    }
    return hi;
  }

  // Candidate prayer instants around `now` (wall-clock Date in the
  // location zone): yesterday's late Maghrib/Isha can still be
  // upcoming after midnight, and tomorrow's early Fajr can fall
  // tonight. Each candidate: {prayer, dateKey (prayer-day identity,
  // used for dedupe), minutes (unwrapped, relative to today's
  // midnight), time24}. opts {timeZone, instant} switches the
  // comparison to true elapsed time across DST transitions.
  function prayerCandidates(days, now) {
    var out = [];
    [-1, 0, 1].forEach(function (off) {
      var dk = dateKey(addDays(now, off));
      var day = days ? days[dk] : null;
      // Known events of a partial polar day are candidates
      // too (round 13, medium 1): Maghrib/Isha/Dhuhr known
      // while Asr is not must still count down, remind and
      // sound. Sunrise is never a candidate (PRAYERS only).
      var mins = partialDayMinutes(day);
      if (mins) {
        PRAYERS.forEach(function (key) {
          if (mins[key] === undefined) return;
          out.push({ prayer: key, dateKey: dk, dayOffset: off,
            minutes: off * 1440 + mins[key], time24: day[key] });
        });
      } else if (off >= 0 && day && parseTimeToMinutes(day.fajr) !== null) {
        // Implausible/absent rest of day, but a known Fajr
        // alone still counts down to (old contract).
        var f = parseTimeToMinutes(day.fajr);
        f = loneFajrMinutes(f);
        out.push({ prayer: 'fajr', dateKey: dk, dayOffset: off,
          minutes: off * 1440 + f, time24: day.fajr });
      }
    });
    return out;
  }

  // Seconds from `now` until a candidate: true elapsed time when
  // opts carries the real instant + zone, else wall-clock seconds.
  // CEIL, never round: in the last fraction of a second before a
  // prayer the target must not vanish (countdown jumping to the
  // next prayer for a second) and the adhan must not fire early.
  // Ceil keeps every boundary exact: left > 0 iff the prayer is
  // still ahead, left <= 900 iff within 15 minutes, and
  // -left in [0,60) iff inside the prayer minute.
  function candidateSecondsLeft(cand, now, opts) {
    if (opts && opts.instant && opts.timeZone) {
      var target = wallToInstantMs(cand.dateKey,
        cand.minutes - cand.dayOffset * 1440, opts.timeZone);
      return Math.ceil((target - opts.instant.getTime()) / 1000);
    }
    var nowSec = now.getHours() * 3600 + now.getMinutes() * 60
      + now.getSeconds() + now.getMilliseconds() / 1000;
    return Math.ceil(cand.minutes * 60 - nowSec);
  }

  // days: { 'YYYY-MM-DD': {fajr,sunrise,dhuhr,asr,maghrib,isha} } (24h strings)
  // now: wall-clock Date in the location zone. Returns null when
  // no upcoming prayer is known, otherwise { today, nextKey,
  // nextTime24, nextDateKey, nextDayOffset, secondsLeft,
  // isTomorrow }. `today` is the civil day shown in the rows —
  // a partial polar day shows its KNOWN events and dashes the
  // unknown ones (round 13, medium 1); a missing/implausible
  // today returns {} so every row dashes. The next prayer may
  // belong to yesterday (Maghrib/Isha after midnight at high
  // latitudes) or tomorrow (Fajr after Isha). It never jumps a
  // whole day ahead past a today whose evening is unknown:
  // tomorrow's candidates carry the countdown only when today
  // is full-valid, or today's Isha is known (the evening is
  // accounted for), or tomorrow's known Fajr falls inside the
  // coming night (<=12h, round 7). Today's own known events
  // always may — including a Maghrib unwrapped past midnight.
  // Sunrise is displayed but is NEVER the countdown target.
  // opts {timeZone, instant} makes secondsLeft true elapsed
  // time across a DST transition (fall-back night counts the
  // repeated hour).
  function isComingNightFajr(cand, left) {
    return cand.prayer === 'fajr' && cand.dayOffset === 1
      && left > 0 && left <= 12 * 3600;
  }
  // Shared broken/partial-today allowance for computeState and
  // reminderDue (see above).
  function candidateAllowed(cand, left, todayFull, todayIshaKnown) {
    if (cand.dayOffset <= 0) return true;
    return todayFull || todayIshaKnown
      || isComingNightFajr(cand, left);
  }
  function computeState(days, now, opts) {
    if (!days) return null;
    var today = days[dateKey(now)];
    var todayMins = partialDayMinutes(today);
    var todayFull = dayIsValid(today);
    var todayIshaKnown = !!(todayMins && todayMins.isha !== undefined);
    var best = null;
    prayerCandidates(days, now).forEach(function (cand) {
      var left = candidateSecondsLeft(cand, now, opts);
      if (left <= 0) return;
      if (!candidateAllowed(cand, left, todayFull, todayIshaKnown)) return;
      if (!best || left < best.secondsLeft) {
        // Rows show known events only; unknown keys are
        // absent (dash), never nulls posing as times.
        var shown = {};
        if (todayMins) {
          Object.keys(todayMins).forEach(function (key) {
            shown[key] = today[key];
          });
        }
        best = { today: shown, nextKey: cand.prayer,
          nextTime24: cand.time24, nextDateKey: cand.dateKey,
          nextDayOffset: cand.dayOffset,
          secondsLeft: left, isTomorrow: cand.dayOffset > 0 };
      }
    });
    return best;
  }

  // Wall-clock "now" in an IANA timezone, as a Date whose local fields
  // equal that zone's wall time. Prayer times are location-local, so the
  // countdown must compare against location-local now, not device-local.
  // Invalid/absent zone -> device-local now.
  var tzFormatterCache = {};
  function tzFormatter(timeZone) {
    if (!tzFormatterCache[timeZone]) {
      tzFormatterCache[timeZone] = new Intl.DateTimeFormat('en-US', {
        timeZone: timeZone, hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
      });
    }
    return tzFormatterCache[timeZone];
  }
  function zonedNow(date, timeZone) {
    if (!timeZone) return date;
    try {
      var parts = tzFormatter(timeZone).formatToParts(date);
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

  // Identity of the place/method a days object belongs to. Cached
  // or fallback days may only stand in for the CURRENT location
  // when their identity matches it: at a polar location whose
  // local calculation is entirely invalid (Tromso, 21 June) the
  // honest answer is dashes, never another place's times counted
  // down and announced as current.
  // Identity includes the Asr school and the high-latitude rule:
  // days computed/fetched under one school/rule must not pose as
  // current after the user switches either offline (round-4 #3).
  function locationIdentity(lat, lng, timezone, label, method,
      asrSchool, highLatRule) {
    function num(v) {
      return (typeof v === 'number' && isFinite(v)) ? v : null;
    }
    return { lat: num(lat), lng: num(lng),
      timezone: timezone || null, label: label || null,
      method: num(method), asr_school: num(asrSchool),
      high_lat_rule: (typeof highLatRule === 'string' && highLatRule)
        ? highLatRule : null };
  }
  function sameLocationIdentity(a, b) {
    if (!a || !b) return false;
    // Round 13 small: timezone, method, Asr school and
    // high-latitude rule are part of the identity even when
    // coordinates match — importing the same place under
    // another zone must not merge the old zone's cached times
    // as current. A field known on one side and unknown on
    // the other is a mismatch, not a pass: unknown cannot
    // prove the cached days were computed under the current
    // settings. (Equally-unknown on both sides stays equal;
    // identityIsComplete/shouldClearHeldDays govern those.)
    var fields = ['timezone', 'method', 'asr_school', 'high_lat_rule'];
    for (var i = 0; i < fields.length; i++) {
      var av = a[fields[i]] === undefined ? null : a[fields[i]];
      var bv = b[fields[i]] === undefined ? null : b[fields[i]];
      if (av !== bv) return false;
    }
    if (a.lat !== null && a.lat !== undefined
        && a.lng !== null && a.lng !== undefined
        && b.lat !== null && b.lat !== undefined
        && b.lng !== null && b.lng !== undefined) {
      return Math.abs(a.lat - b.lat) < 1e-6
        && Math.abs(a.lng - b.lng) < 1e-6;
    }
    // No coordinates on one side (city cache): label + zone must
    // both be present and equal — an unknown identity never matches.
    return !!a.label && a.label === b.label
      && !!a.timezone && a.timezone === b.timezone;
  }
  // A complete identity pins place (coords, or label+zone),
  // method, Asr school and high-latitude rule. Anything less
  // cannot prove held days belong to the current settings.
  function identityIsComplete(id) {
    if (!id) return false;
    var place = (id.lat !== null && id.lat !== undefined
        && id.lng !== null && id.lng !== undefined)
      || (!!id.label && !!id.timezone);
    return place && id.method !== null && id.method !== undefined
      && id.asr_school !== null && id.asr_school !== undefined
      && !!id.high_lat_rule;
  }
  // An EMPTY-days payload must clear held days when it says the
  // current location/settings have no usable cache: 'fallback'
  // (Rust refused a wrong-school/method cache, or first run),
  // 'offline'/'local' (location applied via local engine only),
  // any payload whose identity is incomplete (it cannot prove
  // the held days are current), and any whose complete identity
  // differs from the held days'. Only an empty payload with a
  // complete identity matching the held days may keep them.
  function shouldClearHeldDays(source, payloadIdentity, heldIdentity) {
    if (source === 'fallback' || source === 'offline'
        || source === 'local') return true;
    if (!identityIsComplete(payloadIdentity)) return true;
    return !sameLocationIdentity(payloadIdentity, heldIdentity);
  }
  // Which days the widget may show: the local calculation first,
  // merged PER DATE with cached/fallback days that belong to
  // this same identity (round 12, medium 2; identity includes
  // timezone/method/school/rule, round 13 small). Per date: a
  // valid local day wins; a local PARTIAL day (round 13,
  // medium 1) keeps every known event as the primary engine's
  // word and the same-identity cache fills only the events
  // the local engine does not know, while the merged day
  // stays plausible — else the coherent cached full day, or
  // the local partial alone, stands. A cache of another
  // identity never merges in. Null when neither side has
  // anything usable (honest dashes).
  function selectEffectiveDays(local, cached, cachedIdentity, currentIdentity) {
    var cacheUsable = cached && Object.keys(cached).length
      && sameLocationIdentity(cachedIdentity, currentIdentity);
    if (!local || !Object.keys(local).length) {
      return cacheUsable ? cached : null;
    }
    if (!cacheUsable) return local;
    var out = {};
    var dates = {};
    Object.keys(cached).forEach(function (dk) { dates[dk] = true; });
    Object.keys(local).forEach(function (dk) { dates[dk] = true; });
    Object.keys(dates).forEach(function (dk) {
      var localDay = local[dk];
      var cachedDay = cached[dk];
      if (dayIsValid(localDay)) { out[dk] = localDay; return; }
      var localMins = partialDayMinutes(localDay);
      var cachedMins = partialDayMinutes(cachedDay);
      if (localMins && cachedMins) {
        // Local known events win; cache fills the unknowns.
        var merged = {};
        DAY_KEYS.forEach(function (key) {
          if (localMins[key] !== undefined) merged[key] = localDay[key];
          else if (cachedMins[key] !== undefined) merged[key] = cachedDay[key];
        });
        if (partialDayMinutes(merged)) { out[dk] = merged; return; }
        // Incoherent merge: a coherent cached FULL day stands
        // as fetched; otherwise the local partial stands alone.
        out[dk] = dayIsValid(cachedDay) ? cachedDay : localDay;
        return;
      }
      if (localMins) { out[dk] = localDay; return; }
      if (cachedMins) { out[dk] = cachedDay; return; }
      // Neither side plausible: a known Fajr alone still
      // carries tomorrow's countdown / suhoor (old contract).
      if (localDay && parseTimeToMinutes(localDay.fajr) !== null) {
        out[dk] = { fajr: localDay.fajr };
      } else if (cachedDay
          && parseTimeToMinutes(cachedDay.fajr) !== null) {
        out[dk] = { fajr: cachedDay.fajr };
      }
    });
    return Object.keys(out).length ? out : null;
  }

  // Reminder due? ANY prayer (never sunrise) in (14:00, 15:00]
  // minutes: fires once inside that minute, never late with a wrong
  // "15 minutes" claim. Returns {prayer, dateKey, dedupeKey,
  // secondsLeft} or null. Caller dedupes by dedupeKey (Rust also
  // persists it). Every candidate is examined, not only the next
  // prayer (round-6 #5): when two prayers are <15 minutes apart
  // (Dhuhr 12:00, Asr 12:10 at high latitude in winter, or opposed
  // offsets), the second prayer's reminder minute arrives while
  // the first is still the "next" prayer, and looking at the next
  // prayer alone lost it forever — the iftar reminder included.
  // opts.exclude (map or array of dedupeKeys) skips prayers the
  // caller already handled/filtered this minute, so each due
  // reminder is returned in turn, nearest first.
  function reminderDue(days, now, opts) {
    if (!days) return null;
    var exclude = opts && opts.exclude;
    function excluded(key) {
      if (!exclude) return false;
      return Array.isArray(exclude) ? exclude.indexOf(key) !== -1
        : !!exclude[key];
    }
    // Same broken/partial-today allowance as computeState:
    // today's known events remind (a known Maghrib on a
    // partial polar day included, round 13 medium 1), and
    // tomorrow's only under the same conditions — never a
    // whole day ahead past an unknown evening.
    var todayMins = partialDayMinutes(days[dateKey(now)]);
    var todayFull = dayIsValid(days[dateKey(now)]);
    var todayIshaKnown = !!(todayMins && todayMins.isha !== undefined);
    var best = null;
    prayerCandidates(days, now).forEach(function (cand) {
      var left = candidateSecondsLeft(cand, now, opts);
      if (left > 900 || left <= 840) return;
      if (!candidateAllowed(cand, left, todayFull, todayIshaKnown)) return;
      // Dedupe identity is the prayer day, which may be yesterday
      // (Maghrib after midnight) or tomorrow (Fajr after Isha).
      var key = cand.dateKey + ':' + cand.prayer;
      if (excluded(key)) return;
      if (!best || left < best.secondsLeft) {
        best = { prayer: cand.prayer, dateKey: cand.dateKey,
          dedupeKey: key, secondsLeft: left };
      }
    });
    return best;
  }

  // Prayer due NOW: one of the five prayers (never sunrise) whose
  // minute started within the last 60 seconds. Fires once in that
  // minute, never late (an app started 5 min after Maghrib must not
  // blast the adhan). Returns {prayer, dateKey, dedupeKey} or null.
  // opts.exclude (map or array of dedupeKeys) skips prayers the
  // caller already handled this minute, so two prayers sharing a
  // minute (Dhuhr/Asr on a short winter day, offset collisions)
  // are each returned in turn instead of the second being masked
  // by the first.
  function prayerDue(days, now, opts) {
    if (!days) return null;
    var exclude = opts && opts.exclude;
    function excluded(key) {
      if (!exclude) return false;
      return Array.isArray(exclude) ? exclude.indexOf(key) !== -1
        : !!exclude[key];
    }
    // Yesterday/today/tomorrow candidates: a Maghrib at 00:04 belongs
    // to yesterday's prayer day but fires after midnight, and a
    // Fajr shifted to 23:10 belongs to tomorrow's but fires tonight.
    var found = null;
    prayerCandidates(days, now).forEach(function (cand) {
      if (found) return;
      var key = cand.dateKey + ':' + cand.prayer;
      if (excluded(key)) return;
      var diff = -candidateSecondsLeft(cand, now, opts);
      if (diff >= 0 && diff < 60) {
        found = { prayer: cand.prayer, dateKey: cand.dateKey,
          dedupeKey: key };
      }
    });
    return found;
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
      var parts = tzFormatter(timeZone).formatToParts(date);
      var v = {};
      parts.forEach(function (x) { v[x.type] = Number(x.value); });
      var asUTC = Date.UTC(v.year, v.month - 1, v.day, v.hour % 24, v.minute, v.second);
      return Math.round((asUTC - date.getTime()) / 60000);
    } catch (e) { return null; }
  }

  // Offset for the local engine at an instant: the location zone's
  // offset, or — when the zone is absent/invalid (e.g. a corrupt
  // imported backup) — the DEVICE offset, never a silent UTC+2
  // (Benha) default. zonedNow likewise falls back to device-local
  // wall time for an invalid zone, so calculation and "now" stay
  // in the same clock and the countdown/adhan still land on the
  // true solar instants for the coordinates.
  function tzOffsetOrDevice(date, timeZone) {
    var off = tzOffsetMinutes(date, timeZone);
    return off === null ? -date.getTimezoneOffset() : off;
  }

  // Min/max UTC offset a zone actually uses during a year, sampled
  // every 4 days via Intl (cached). Jan/Jul sampling was wrong for
  // real zones: Morocco sits at UTC+1 most of the year and drops to
  // UTC+0 only for Ramadan (invisible to Jan/Jul), and Lord Howe's
  // DST step is 30 minutes, not 60. The year's real extremes are
  // the only honest "standard" / "daylight" pair.
  var dstYearCache = {};
  function yearOffsetRange(timeZone, year) {
    var cacheKey = timeZone + '|' + year;
    if (dstYearCache[cacheKey]) return dstYearCache[cacheKey];
    var min = null, max = null;
    for (var i = 0; i < 366; i += 4) {
      var off = tzOffsetMinutes(new Date(Date.UTC(year, 0, 1 + i, 12)), timeZone);
      if (off === null) continue;
      if (min === null || off < min) min = off;
      if (max === null || off > max) max = off;
    }
    var range = (min === null) ? null : { min: min, max: max };
    dstYearCache[cacheKey] = range;
    return range;
  }

  // DST override shift, in minutes, to ADD to the auto (location-tz)
  // prayer times. mode: 'auto' | 'on' | 'off'. Auto = location
  // timezone rules. Manual on forces the year's maximum offset,
  // off forces its minimum — Morocco Ramadan (cur 0): on = +60,
  // off = 0; Lord Howe winter (cur +630): on = +30. A zone with no
  // DST at all shifts +1h when forced on and 0 when forced off.
  // Display, countdown, reminder and adhan all consume the shifted
  // days, so one shift here moves everything together.
  function dstShiftMinutes(now, timeZone, mode) {
    if (mode !== 'on' && mode !== 'off') return 0;
    var cur = tzOffsetMinutes(now, timeZone);
    if (cur === null) return mode === 'on' ? 60 : 0;
    var range = yearOffsetRange(timeZone, now.getUTCFullYear());
    if (!range || range.max === range.min) return mode === 'on' ? 60 : 0;
    var desired = mode === 'on' ? range.max : range.min;
    return desired - cur;
  }

  // Shift for one civil date in the zone (offset in effect at that
  // date's local noon), so the evening before a transition already
  // shows tomorrow's Fajr at tomorrow's offset.
  function dstShiftForCivilDate(dateKeyStr, timeZone, mode) {
    if (mode !== 'on' && mode !== 'off') return 0;
    var p = parseDateKey(dateKeyStr);
    var noonMs = wallToInstantMs(dateKeyStr, 720, timeZone);
    var cur = tzOffsetMinutes(new Date(noonMs), timeZone);
    if (cur === null) return mode === 'on' ? 60 : 0;
    var range = yearOffsetRange(timeZone, p.y);
    if (!range || range.max === range.min) return mode === 'on' ? 60 : 0;
    return (mode === 'on' ? range.max : range.min) - cur;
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

  function wrapClock(mins) {
    var within = ((mins % 1440) + 1440) % 1440;
    return pad2(Math.floor(within / 60)) + ':' + pad2(within % 60);
  }

  // Within-day variants used by the app: the shifted clock time may
  // wrap past midnight, but it stays in its prayer day's entry
  // (dayMinutes unwraps it back), so an Isha offset across midnight
  // never deletes Isha from today or collides with tomorrow's.
  // shiftDays/applyOffsets above keep their date-moving contract.
  function shiftDaysWithinDay(days, minutes) {
    if (!days || !minutes) return days;
    var out = {};
    Object.keys(days).forEach(function (dk) {
      out[dk] = {};
      Object.keys(days[dk]).forEach(function (key) {
        var mins = parseTimeToMinutes(days[dk][key]);
        if (mins !== null) out[dk][key] = wrapClock(mins + minutes);
      });
    });
    return out;
  }
  function applyOffsetsWithinDay(days, offsets) {
    if (!days || !offsets) return days;
    var any = Object.keys(offsets).some(function (k) { return offsets[k]; });
    if (!any) return days;
    var out = {};
    Object.keys(days).forEach(function (dk) {
      out[dk] = {};
      Object.keys(days[dk]).forEach(function (key) {
        var mins = parseTimeToMinutes(days[dk][key]);
        if (mins !== null) out[dk][key] = wrapClock(mins + (offsets[key] || 0));
      });
    });
    return out;
  }

  // Manual DST override applied per civil date (each date gets the
  // shift for its own offset), within-day. Auto returns days as-is.
  function applyDstShift(days, timeZone, mode) {
    if (!days || (mode !== 'on' && mode !== 'off')) return days;
    var out = {};
    Object.keys(days).forEach(function (dk) {
      var shift = dstShiftForCivilDate(dk, timeZone, mode);
      out[dk] = shift ? shiftDaysWithinDay({ x: days[dk] }, shift).x : days[dk];
    });
    return out;
  }

  // Corner-grip resize: RTL grip sits bottom-left (drag left/down
  // grows), LTR grip bottom-right (drag right/down grows).
  function gripScaleDelta(startX, startY, x, y, dir) {
    var dx = dir === 'ltr' ? (x - startX) : (startX - x);
    return (dx + (y - startY)) / 400;
  }

  // Adhan autoplay-retry schedule: seconds after the prayer minute
  // at which a rejected play() is retried (bounded, spaced, inside
  // a 5-minute window — a late-by-minutes adhan beats a lost one,
  // but it never nags beyond that).
  var ADHAN_RETRY_OFFSETS_SEC = [15, 45, 120];
  var ADHAN_RETRY_WINDOW_SEC = 300;
  // A QUEUED adhan (due while a previous adhan was playing or
  // retrying) gets a longer window (round-6 small): the first
  // adhan may itself start only after a retry (up to +120s) and
  // then play a long recording (the bundled Fajr recording is
  // ~248s), so the queued second prayer can legitimately reach
  // the front of the queue ~6 minutes after its minute — past
  // the plain 300s window, where it used to expire silently.
  // 900s still refuses an adhan from a device that slept.
  var ADHAN_QUEUE_WINDOW_SEC = 900;
  // Spacing between a failed attempt and the next retry. For a
  // direct item these land exactly on ADHAN_RETRY_OFFSETS_SEC
  // (15, 15+30=45, 45+75=120); for a queued item whose first
  // attempt comes minutes after its minute, the retries space
  // from that attempt instead of all being already past due.
  var ADHAN_RETRY_DELAYS_MS = [15000, 30000, 75000];
  function adhanRetryDelayMs(attempt) {
    return attempt >= 0 && attempt < ADHAN_RETRY_DELAYS_MS.length
      ? ADHAN_RETRY_DELAYS_MS[attempt] : null;
  }

  // A queued/retrying adhan older than its window is stale:
  // the device may have slept for hours between scheduling and
  // execution, and a prayer from hours ago must never sound on
  // wake. Checked at execution/drain time, not only when the
  // retry was scheduled. windowSec defaults to the retry window;
  // queued items pass ADHAN_QUEUE_WINDOW_SEC.
  function adhanItemExpired(startedAt, nowMs, windowSec) {
    if (typeof startedAt !== 'number' || !isFinite(startedAt)) return true;
    var window = typeof windowSec === 'number' && isFinite(windowSec)
      && windowSec > 0 ? windowSec : ADHAN_RETRY_WINDOW_SEC;
    return nowMs - startedAt > window * 1000;
  }

  // Stop gate: stopAdhan bumps the generation; a play that started
  // (or was queued) under an older generation must not sound. This
  // makes a fast stop win even against a play() still resolving.
  function createStopGate() {
    var generation = 0;
    return {
      token: function () { return generation; },
      stop: function () { generation++; },
      isCurrent: function (token) { return token === generation; }
    };
  }

  // Sequence guard for load_state replies vs times-updated
  // events (round-4 #8): every request/event issues a number at
  // initiation; a reply is accepted only if no newer state has
  // already been applied, so a slow hourly reply that started
  // before a location change cannot overwrite the new location.
  // Local counter only — the Rust payload contract is unchanged.
  function createSequenceGuard() {
    var issued = 0;
    var applied = 0;
    return {
      issue: function () { return ++issued; },
      // Peek without consuming: would accept(seq) succeed?
      accepts: function (seq) {
        return typeof seq === 'number' && seq > applied;
      },
      accept: function (seq) {
        if (typeof seq !== 'number' || seq <= applied) return false;
        applied = seq;
        return true;
      }
    };
  }

  // Payload generation guard (round-5 #3): Rust stamps every
  // StatePayload with `generation`, a number that increases at
  // payload CREATION time (not delivery). A payload whose
  // generation is older than the last applied one is stale no
  // matter when the webview received it — an event created
  // before a location change but delivered after the newer
  // refreshState reply must not resurrect the old place/scale.
  // Absent/non-numeric generation (older Rust) is accepted:
  // the local sequence guard still orders those payloads.
  // Equal generation is the same creation, not older, so it is
  // accepted (idempotent re-apply).
  function createGenerationGuard() {
    var last = null;
    return {
      accept: function (generation) {
        if (typeof generation !== 'number' || !isFinite(generation)) {
          return true;
        }
        if (last !== null && generation < last) return false;
        last = generation;
        return true;
      },
      // Peek without consuming (same contract as the sequence
      // guard's accepts()).
      accepts: function (generation) {
        if (typeof generation !== 'number' || !isFinite(generation)) {
          return true;
        }
        return last === null || generation >= last;
      },
      last: function () { return last; }
    };
  }

  // Local scale-change guard (round-5 #2): while the user is
  // resizing the widget locally (grip drag, Ctrl+wheel, or the
  // debounce/save that follows), an external scale arriving via
  // applyShell / times-updated must not stomp the size under
  // their hand. Separately, the scale may only be PERSISTED
  // once it is known — it arrived from Rust, or the user chose
  // it locally. The built-in default (1) after a failed
  // load_state is neither, so it is never saved over the
  // user's stored size.
  function createScaleChangeGuard(opts) {
    var known = !!(opts && opts.known);
    var localPending = false;
    return {
      markKnown: function () { known = true; },
      isKnown: function () { return known; },
      // A local resize makes the current scale the user's own
      // choice: persistable even if Rust never answered.
      noteLocalChange: function () { known = true; },
      canPersist: function () { return known; },
      setLocalPending: function (on) { localPending = !!on; },
      isLocalPending: function () { return localPending; },
      acceptExternal: function () { return !localPending; }
    };
  }

  // Suppression gate for send_* invokes (round-6 small): when
  // Rust answers Ok(false) (reminder/notification disabled or
  // already deduped there), the local dedupe must NOT be stamped
  // — enabling the feature inside the same minute still has to
  // send (round-5) — but retrying every 1s tick for the whole
  // minute is waste. suppress(key) with no cooldown holds until
  // reset() (the widget resets on every applied shell payload,
  // i.e. exactly when a settings change could have enabled it);
  // suppress(key, nowMs, cooldownMs) holds for a bounded time
  // (transient invoke failures). reset() clears everything.
  // Round-8 small: Infinity entries are pruned by their dedupe
  // date (yesterday+today, like the dedupe maps) instead of
  // accumulating for the process lifetime when no shell payload
  // arrives to reset the gate; expired cooldowns prune too.
  function createSuppressionGate() {
    var until = Object.create(null);
    function pruneExpired(at) {
      Object.keys(until).forEach(function (key) {
        if (until[key] !== Infinity && at >= until[key]) {
          delete until[key];
        }
      });
    }
    return {
      suppress: function (key, nowMs, cooldownMs) {
        var at = typeof nowMs === 'number' ? nowMs : Date.now();
        pruneExpired(at);
        until[key] = typeof cooldownMs === 'number' && isFinite(cooldownMs)
          ? at + cooldownMs
          : Infinity;
      },
      isSuppressed: function (key, nowMs) {
        if (!Object.prototype.hasOwnProperty.call(until, key)) return false;
        var at = typeof nowMs === 'number' ? nowMs : Date.now();
        if (at < until[key]) return true;
        delete until[key];
        return false;
      },
      // Drop entries whose dedupe date is before keepFromDateKey
      // (same rule as pruneDedupeMap) plus expired cooldowns.
      // Returns how many entries were removed.
      prune: function (keepFromDateKey, nowMs) {
        var at = typeof nowMs === 'number' ? nowMs : Date.now();
        var before = Object.keys(until).length;
        pruneExpired(at);
        if (typeof keepFromDateKey === 'string') {
          Object.keys(until).forEach(function (key) {
            var dk = key.slice(0, 10);
            if (/^\d{4}-\d{2}-\d{2}$/.test(dk) && dk < keepFromDateKey) {
              delete until[key];
            }
          });
        }
        return before - Object.keys(until).length;
      },
      reset: function () { until = Object.create(null); }
    };
  }

  // Per-field change guard (round-8 #1): a deferred write (the
  // widget's import retry) snapshots the version of the field
  // it intends to write; any newer change to that same field —
  // a shell payload that changes it, or a newer local toggle —
  // bumps the version, and the deferred write must then cancel
  // instead of stomping the newer change with its stale
  // absolute value. Unrelated fields never cancel it.
  function createFieldChangeGuard() {
    var versions = Object.create(null);
    return {
      bump: function (key) {
        versions[key] = (versions[key] || 0) + 1;
        return versions[key];
      },
      snapshot: function (keys) {
        var snap = {};
        (keys || []).forEach(function (key) {
          snap[key] = versions[key] || 0;
        });
        return snap;
      },
      isCurrent: function (snap) {
        if (!snap) return true;
        return Object.keys(snap).every(function (key) {
          return (versions[key] || 0) === snap[key];
        });
      },
      // Round-9 small 8: tracking versions are keyed per
      // date/prayer and would accumulate for the process
      // lifetime. Drop tracking:<date>:<prayer> entries older
      // than keepFromDateKey (yesterday+today, same rule as
      // pruneDedupeMap); autostart/tray/tracking-enabled are
      // singletons and stay. A deferred retry that old then
      // reads as superseded and cancels — the safe direction
      // for a stale absolute write. Returns how many entries
      // were removed.
      prune: function (keepFromDateKey) {
        if (typeof keepFromDateKey !== 'string') return 0;
        var removed = 0;
        Object.keys(versions).forEach(function (key) {
          var m = /^tracking:(\d{4}-\d{2}-\d{2}):/.exec(key);
          if (m && m[1] < keepFromDateKey) {
            delete versions[key];
            removed++;
          }
        });
        return removed;
      }
    };
  }

  // Backoff for startup load_state retries and failed scale
  // saves (round-6 #11 + small): short, growing, capped — a
  // transient Rust/IO failure recovers in seconds instead of
  // leaving the widget at the default size until the hourly
  // refresh, and a persistent failure never busy-loops.
  var RETRY_DELAYS_MS = [2000, 5000, 15000, 30000, 60000];
  function retryDelayMs(attempt) {
    var i = typeof attempt === 'number' && isFinite(attempt)
      ? Math.max(0, Math.floor(attempt)) : 0;
    return RETRY_DELAYS_MS[Math.min(i, RETRY_DELAYS_MS.length - 1)];
  }

  // A play() promise that never settles must not freeze the
  // adhan queue forever: race it against a timeout. The losing
  // side is always handled, so a late rejection after the
  // timeout is never an unhandled rejection. Timeout rejects
  // with an Error carrying code 'timeout'.
  var ADHAN_PLAY_TIMEOUT_MS = 10000;
  function promiseWithTimeout(promise, ms) {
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

  // Hijri month (1-12) via Intl islamic calendar, ±adjust days.
  function hijriMonth(date, adjust) {
    try {
      var d = new Date(date.getFullYear(), date.getMonth(),
        date.getDate() + (adjust || 0), 12);
      var parts = new Intl.DateTimeFormat('en-u-ca-islamic', { month: 'numeric' })
        .formatToParts(d);
      for (var i = 0; i < parts.length; i++) {
        if (parts[i].type === 'month') return Number(parts[i].value);
      }
    } catch (e) { /* fall through */ }
    return null;
  }
  // Ramadan active? mode auto|on|off; auto = Hijri month 9.
  function isRamadan(date, mode, hijriAdjust) {
    if (mode === 'on') return true;
    if (mode === 'off') return false;
    return hijriMonth(date, hijriAdjust) === 9;
  }
  // Ramadan countdown target: before Maghrib -> iftar (Maghrib today);
  // after Maghrib -> suhoor end (Fajr tomorrow); before Fajr -> Fajr today.
  // The phase nearest in time wins (not list order), so
  // secondsLeft is never negative. Yesterday's Maghrib is checked
  // before today's validity: iftar still ahead after midnight
  // counts down even when today itself is polar/invalid. A
  // tomorrow-Fajr shifted into tonight (23:10) that has already
  // passed means suhoor already ended — the target advances to
  // tomorrow's iftar instead of counting below zero.
  function ramadanState(days, now, opts) {
    if (!days) return null;
    var phases = [];
    function addPhase(kind, prayer, dk, dayOffset, minutes, time24) {
      phases.push({ kind: kind, cand: { prayer: prayer, dateKey: dk,
        dayOffset: dayOffset, minutes: minutes, time24: time24 } });
    }
    // Known Fajr/Maghrib of a PARTIAL polar day are real
    // suhoor/iftar targets (round 13, medium 1): a known
    // iftar today is never ignored in favour of tomorrow's
    // suhoor just because Asr does not occur. An implausible
    // day keeps only the old known-Fajr suhoor fallback.
    function addDayPhases(day, dk, dayOffset, kinds) {
      var mins = partialDayMinutes(day);
      if (mins) {
        if (kinds.suhoor && mins.fajr !== undefined) {
          addPhase('suhoor', 'fajr', dk, dayOffset,
            dayOffset * 1440 + mins.fajr, day.fajr);
        }
        if (kinds.iftar && mins.maghrib !== undefined) {
          addPhase('iftar', 'maghrib', dk, dayOffset,
            dayOffset * 1440 + mins.maghrib, day.maghrib);
        }
      } else if (kinds.suhoor && day
          && parseTimeToMinutes(day.fajr) !== null) {
        var f = parseTimeToMinutes(day.fajr);
        f = loneFajrMinutes(f);
        addPhase('suhoor', 'fajr', dk, dayOffset,
          dayOffset * 1440 + f, day.fajr);
      }
    }
    addDayPhases(days[dateKey(addDays(now, -1))],
      dateKey(addDays(now, -1)), -1, { iftar: true });
    var today = days[dateKey(now)];
    addDayPhases(today, dateKey(now), 0,
      { suhoor: true, iftar: true });
    // Tomorrow's phases only when today's evening is accounted
    // for (full day, or today's Maghrib known): an unknown
    // iftar today is sooner than tomorrow's iftar AND than
    // tomorrow's suhoor, and counting to either would jump
    // over it (round 14, medium 3 — Svalbard at noon, Maghrib
    // unknown but Isha known tonight, counted ~17 h to
    // tomorrow's suhoor past both). With Maghrib known but
    // Isha unknown the suhoor target is still returned here
    // even when computeState has no next prayer (render must
    // consult this state before dashing — app.js).
    // Mirror gate (round 15, medium 2): tomorrow's IFTAR
    // additionally requires tomorrow's Fajr known. Today's
    // Maghrib known + tomorrow's Fajr unknown + tomorrow's
    // Maghrib known counted ~24 h to tomorrow's iftar,
    // jumping over the unknown suhoor in between (Maghrib
    // today 12:18, no Fajr tomorrow, Maghrib tomorrow
    // 12:20, now 13:00 gave iftar in 84000 s). Tomorrow's
    // suhoor needs no such extra gate: it IS the Fajr, so
    // an unknown one simply adds no phase.
    var todayMins = partialDayMinutes(today);
    var tomorrowKnown = dayIsValid(today)
      || !!(todayMins && todayMins.maghrib !== undefined);
    var tomorrow = days[dateKey(addDays(now, 1))];
    var tomorrowMins = partialDayMinutes(tomorrow);
    var tomorrowFajrKnown = !!(tomorrowMins
        && tomorrowMins.fajr !== undefined)
      || !!(tomorrow && parseTimeToMinutes(tomorrow.fajr) !== null);
    addDayPhases(tomorrow,
      dateKey(addDays(now, 1)), 1,
      { suhoor: tomorrowKnown,
        iftar: tomorrowKnown && tomorrowFajrKnown });
    // Nearest phase in time wins, not list order: with offsets
    // or high-latitude unwrapping, a later-listed suhoor end can
    // be sooner than an earlier-listed iftar (round-4 #13).
    var best = null;
    for (var i = 0; i < phases.length; i++) {
      var left = candidateSecondsLeft(phases[i].cand, now, opts);
      if (left > 0 && (!best || left < best.secondsLeft)) {
        // prayer/dateKey name the countdown TARGET (round 12
        // small): the widget's coral row follows this, not
        // the next prayer, when Ramadan retargets the pill.
        best = { kind: phases[i].kind, secondsLeft: left,
          time24: phases[i].cand.time24,
          prayer: phases[i].cand.prayer,
          dateKey: phases[i].cand.dateKey };
      }
    }
    return best;
  }

  // Prune a local dedupe map ({'YYYY-MM-DD:prayer': true}) of
  // entries older than keepFromDateKey (round-7 small): the
  // widget process runs for weeks, and reminder/adhan dedupe
  // keys must not accumulate for its whole lifetime. Keys that
  // do not start with a date are left alone. Returns how many
  // entries were removed.
  function pruneDedupeMap(map, keepFromDateKey) {
    if (!map || typeof keepFromDateKey !== 'string') return 0;
    var removed = 0;
    Object.keys(map).forEach(function (key) {
      var dk = key.slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(dk) && dk < keepFromDateKey) {
        delete map[key];
        removed++;
      }
    });
    return removed;
  }

  // Prayer self-tracking stats. data: {'YYYY-MM-DD':{fajr:bool,...}}
  // Calm numbers only: today count, streak of full days (today counts
  // once complete, otherwise streak ends yesterday), 7/30-day %.
  // The % windows cover the last 7/30 COMPLETED days: today is
  // still in progress, so it counts in neither numerator nor
  // denominator (it is already reported as `today`).
  function trackingStats(data, today) {
    data = data || {};
    function countDay(dk) {
      var d = data[dk] || {};
      return PRAYERS.filter(function (k) { return d[k] === true; }).length;
    }
    var todayKey = dateKey(today);
    var streak = 0;
    var cursor = countDay(todayKey) === 5 ? today : addDays(today, -1);
    // Bounded (round 13 suspect): a huge imported tracking
    // map must not freeze the widget walking centuries of
    // consecutive full days. 36600 days is a century of
    // streak — beyond any real record, trivial to walk.
    while (streak < 36600 && countDay(dateKey(cursor)) === 5) {
      streak++; cursor = addDays(cursor, -1);
    }
    function pct(days) {
      var done = 0;
      for (var i = 1; i <= days; i++) done += countDay(dateKey(addDays(today, -i)));
      return Math.round(done / (days * 5) * 100);
    }
    return { today: countDay(todayKey), streak: streak,
      last7: pct(7), last30: pct(30) };
  }

  var api = {
    PRAYERS: PRAYERS, NAMES_AR: NAMES_AR,
    FALLBACK_TODAY: FALLBACK_TODAY, FALLBACK_TOMORROW_FAJR: FALLBACK_TOMORROW_FAJR,
    pad2: pad2, dateKey: dateKey, addDays: addDays,
    parseTimeToMinutes: parseTimeToMinutes, format12h: format12h,
    formatCountdown: formatCountdown, splitCountdown: splitCountdown,
    dayIsValid: dayIsValid, dayMinutes: dayMinutes,
    usableLocalDay: usableLocalDay, partialDayMinutes: partialDayMinutes,
    locationIdentity: locationIdentity,
    sameLocationIdentity: sameLocationIdentity,
    identityIsComplete: identityIsComplete,
    shouldClearHeldDays: shouldClearHeldDays,
    selectEffectiveDays: selectEffectiveDays,
    candidateSecondsLeft: candidateSecondsLeft,
    computeState: computeState, fallbackDays: fallbackDays, zonedNow: zonedNow,
    reminderDue: reminderDue, prayerDue: prayerDue, adhanKind: adhanKind,
    tzOffsetMinutes: tzOffsetMinutes, tzOffsetOrDevice: tzOffsetOrDevice,
    dstShiftMinutes: dstShiftMinutes,
    dstShiftForCivilDate: dstShiftForCivilDate, applyDstShift: applyDstShift,
    wallToInstantMs: wallToInstantMs, yearOffsetRange: yearOffsetRange,
    shiftDays: shiftDays, applyOffsets: applyOffsets,
    shiftDaysWithinDay: shiftDaysWithinDay,
    applyOffsetsWithinDay: applyOffsetsWithinDay,
    gripScaleDelta: gripScaleDelta, createStopGate: createStopGate,
    createSequenceGuard: createSequenceGuard,
    createGenerationGuard: createGenerationGuard,
    createScaleChangeGuard: createScaleChangeGuard,
    createSuppressionGate: createSuppressionGate,
    createFieldChangeGuard: createFieldChangeGuard,
    RETRY_DELAYS_MS: RETRY_DELAYS_MS, retryDelayMs: retryDelayMs,
    ADHAN_PLAY_TIMEOUT_MS: ADHAN_PLAY_TIMEOUT_MS,
    promiseWithTimeout: promiseWithTimeout,
    ADHAN_RETRY_OFFSETS_SEC: ADHAN_RETRY_OFFSETS_SEC,
    ADHAN_RETRY_WINDOW_SEC: ADHAN_RETRY_WINDOW_SEC,
    ADHAN_QUEUE_WINDOW_SEC: ADHAN_QUEUE_WINDOW_SEC,
    ADHAN_RETRY_DELAYS_MS: ADHAN_RETRY_DELAYS_MS,
    adhanRetryDelayMs: adhanRetryDelayMs,
    adhanItemExpired: adhanItemExpired,
    hijriMonth: hijriMonth, isRamadan: isRamadan, ramadanState: ramadanState,
    pruneDedupeMap: pruneDedupeMap,
    trackingStats: trackingStats
  };
  global.PrayerLogic = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
