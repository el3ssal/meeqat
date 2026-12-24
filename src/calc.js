// Local astronomical prayer-time calculation — pure, no DOM/network.
// Loaded by the frontend as a classic script (window.PrayerCalc) and by
// Node tests via module.exports, same pattern as src/logic.js.
//
// Astronomy is reimplemented here from the standard published equations
// (NOAA solar-calculator / Meeus low-precision solar coordinates and the
// spherical hour-angle relation); no PrayTimes/adhan code is copied.
// Method angles/intervals are the Aladhan parameters verified against
// https://api.aladhan.com/v1/methods (fetched 22 Dec 2026, ids as used in
// src/i18n.js METHODS). A few authorities additionally publish fixed
// minute margins (temkin/ihtiyat) that Aladhan applies on top of the
// angles even though /v1/methods does not list them; those are included
// and marked `adjust` below (Diyanet, Dubai, Moonsighting, Morocco).
//
// API
//   calcDay({lat, lng, date, tzOffsetMinutes, methodId, asrSchool,
//            highLatRule})
//     lat/lng: degrees, north/east positive.
//     date: Date whose LOCAL year/month/day is the civil date wanted
//           (a 'YYYY-MM-DD' string is also accepted).
//     tzOffsetMinutes: minutes east of UTC for that date at the location
//           (e.g. 120 for UTC+2, -300 for UTC-5). May also be a function
//           (localDate) -> minutes, which is how calcRange stays correct
//           across a DST change. If omitted, the device offset of `date`
//           is used — pass it explicitly for a remote location.
//     methodId: Aladhan id (default 3, Muslim World League).
//     asrSchool: 0 = standard shadow factor 1 (default), 1 = Hanafi 2.
//     highLatRule: 'angle' (default) | 'seventh' | 'middle'.
//   -> {fajr, sunrise, dhuhr, asr, maghrib, isha}, each 'HH:MM' 24h
//      rounded to the nearest minute, or null when that event does not
//      occur / cannot be derived that day (see polar note below).
//      Invalid input (bad coordinates/date/method) -> all six null.
//   calcRange(opts, days) / calcRange({...opts, days})
//     -> { 'YYYY-MM-DD': {fajr, ...}, ... } for `days` consecutive civil
//        dates starting at opts.date (default 1).
//   METHODS: the parameter table, keyed by Aladhan id, for inspection.
//
// Notes / conventions
// - Sunrise/sunset use solar altitude -0.833° (refraction + semidiameter).
// - Umm Al-Qura (4) Isha is Maghrib + 90 min, and Maghrib + 120 min
//   in Ramadan. Pass opts.ramadan (or opts.isRamadan) true for a
//   Ramadan date; the caller owns the Hijri calendar (logic.js
//   hijriMonth + the user's ±1 adjustment) and passes it per date.
//   Gulf (8) and Qatar (10) are likewise Maghrib + 90 min.
// - Portugal (22): Maghrib = sunset + 3 min, Isha = Maghrib + 77 min.
//   Jordan (23): Maghrib = sunset + 5 min, Isha by 18° angle.
//   Tehran (7) / Jafari (0): Maghrib at 4.5° / 4° below the horizon.
// - Moonsighting Committee (15, Aladhan shafaq "general"): 18°/18°
//   bounded by the committee's seasonal twilight limits (minutes from
//   sunrise/sunset as a function of latitude and days since solstice;
//   Fajr takes the later, Isha the earlier), one-seventh-of-the-night
//   substitution at latitude >= 55, Dhuhr +5, Maghrib +3. The seasonal
//   limit replaces the highLatRule portion for this method.
// - High latitudes (other methods): when the Fajr/Isha depression angle
//   is never reached, or the angle time would lie further from
//   sunrise/sunset than the rule's portion of the night, Fajr/Isha are
//   placed that portion before sunrise / after sunset. Portions:
//   'angle' = angle/60 of the night (Aladhan's angle-based rule),
//   'seventh' = 1/7, 'middle' = 1/2. Night length is approximated from
//   the same day's sunrise/sunset. Interval Isha (90/77 min) is never
//   portion-capped. Times may wrap past midnight ('00:xx' Isha etc.).
//   Angle Maghrib (Tehran/Jafari) is capped the same way, by its own
//   angle's portion after sunset, so a sun that never reaches 4°/4.5°
//   depression does not null the whole day; under 'seventh'/'middle'
//   (where the raw portion would land Maghrib on top of Isha) it is
//   placed between sunset and Isha in proportion to the two angles,
//   so Maghrib always precedes Isha. Authority minute margins
//   (`adjust`) are likewise capped where they would cross the
//   neighbouring event (e.g. Moonsighting/Morocco Dhuhr +5 meeting
//   Asr on a short high-latitude winter day).
// - Polar day/night: no times are invented. Dhuhr (solar noon) is always
//   returned; sunrise/maghrib are null when the sun never crosses the
//   horizon altitude that day, Fajr/Isha/asr are returned only when the
//   sun actually crosses their altitude (twilight Asr/Fajr/Isha can
//   exist in polar night), otherwise null. Callers wanting an
//   approximation (e.g. nearest balanced latitude) must apply it
//   themselves on top of the nulls.
(function (global) {
  'use strict';

  var KEYS = ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha'];
  var SUN_ALT = -0.833; // sunrise/sunset solar altitude, degrees

  // Aladhan method parameters. fajr/isha/maghribAngle are degrees of
  // solar depression; ishaMinutes/maghribMinutes are minutes after
  // Maghrib/sunset; adjust = fixed authority minute margins.
  var METHODS = {
    0:  { name: 'Jafari', fajr: 16, isha: 14, maghribAngle: 4 },
    1:  { name: 'Karachi', fajr: 18, isha: 18 },
    2:  { name: 'ISNA', fajr: 15, isha: 15 },
    3:  { name: 'Muslim World League', fajr: 18, isha: 17 },
    4:  { name: 'Umm Al-Qura', fajr: 18.5, ishaMinutes: 90 },
    5:  { name: 'Egyptian General Authority', fajr: 19.5, isha: 17.5 },
    7:  { name: 'Tehran', fajr: 17.7, isha: 14, maghribAngle: 4.5 },
    8:  { name: 'Gulf Region', fajr: 19.5, ishaMinutes: 90 },
    9:  { name: 'Kuwait', fajr: 18, isha: 17.5 },
    10: { name: 'Qatar', fajr: 18, ishaMinutes: 90 },
    11: { name: 'Singapore', fajr: 20, isha: 18 },
    12: { name: 'France (UOIF)', fajr: 12, isha: 12 },
    13: { name: 'Diyanet, Turkey', fajr: 18, isha: 17,
          adjust: { sunrise: -7, dhuhr: 5, asr: 4, maghrib: 7 } },
    14: { name: 'Russia', fajr: 16, isha: 15 },
    15: { name: 'Moonsighting Committee', fajr: 18, isha: 18,
          moonsighting: true, adjust: { dhuhr: 5, maghrib: 3 } },
    16: { name: 'Dubai', fajr: 18.2, isha: 18.2,
          adjust: { sunrise: -3, dhuhr: 3, asr: 3, maghrib: 3 } },
    17: { name: 'JAKIM, Malaysia', fajr: 20, isha: 18 },
    18: { name: 'Tunisia', fajr: 18, isha: 18 },
    19: { name: 'Algeria', fajr: 18, isha: 17 },
    20: { name: 'KEMENAG, Indonesia', fajr: 20, isha: 18 },
    21: { name: 'Morocco', fajr: 19, isha: 17,
          adjust: { dhuhr: 5, maghrib: 5 } },
    22: { name: 'Portugal', fajr: 18, maghribMinutes: 3, ishaMinutes: 77 },
    23: { name: 'Jordan', fajr: 18, isha: 18, maghribMinutes: 5 }
  };

  function rad(d) { return d * Math.PI / 180; }
  function deg(r) { return r * 180 / Math.PI; }
  function norm360(d) { d = d % 360; return d < 0 ? d + 360 : d; }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  // Solar declination (degrees) and equation of time (minutes, apparent
  // minus mean) at a Julian day. NOAA/Meeus low-precision series;
  // accurate to well under a minute of time for prayer purposes.
  function sunPosition(jd) {
    var t = (jd - 2451545.0) / 36525;
    var l0 = norm360(280.46646 + t * (36000.76983 + 0.0003032 * t));
    var m = 357.52911 + t * (35999.05029 - 0.0001537 * t);
    var e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
    var mr = rad(m);
    var center = Math.sin(mr) * (1.914602 - t * (0.004817 + 0.000014 * t))
      + Math.sin(2 * mr) * (0.019993 - 0.000101 * t)
      + Math.sin(3 * mr) * 0.000289;
    var omega = 125.04 - 1934.136 * t;
    var lambda = l0 + center - 0.00569 - 0.00478 * Math.sin(rad(omega));
    var eps0 = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
    var eps = eps0 + 0.00256 * Math.cos(rad(omega));
    var decl = deg(Math.asin(Math.sin(rad(eps)) * Math.sin(rad(lambda))));
    var y = Math.pow(Math.tan(rad(eps) / 2), 2);
    var eot = 4 * deg(y * Math.sin(2 * rad(l0)) - 2 * e * Math.sin(mr)
      + 4 * e * y * Math.sin(mr) * Math.cos(2 * rad(l0))
      - 0.5 * y * y * Math.sin(4 * rad(l0))
      - 1.25 * e * e * Math.sin(2 * mr));
    return { decl: decl, eot: eot };
  }

  // Julian day of a civil date at a given local clock minute, where the
  // location is tzMin minutes east of UTC.
  function julianDay(y, mo, d, localMinutes, tzMin) {
    var utcMs = Date.UTC(y, mo - 1, d) + (localMinutes - tzMin) * 60000;
    return utcMs / 86400000 + 2440587.5;
  }

  // Local clock minutes of solar noon, iterated so the equation of time
  // is evaluated at noon itself.
  function solarNoon(ctx) {
    var guess = 720;
    for (var i = 0; i < 3; i++) {
      var sun = sunPosition(julianDay(ctx.y, ctx.mo, ctx.d, guess, ctx.tz));
      guess = 720 - sun.eot - 4 * ctx.lng + ctx.tz;
    }
    return guess;
  }

  // Local clock minutes when the sun is at `alt` degrees, before noon
  // (morning=true) or after; null if it never reaches that altitude.
  // `altForDecl` optionally recomputes the target altitude from the
  // declination at the event (used for Asr's shadow rule).
  function eventTime(ctx, alt, morning, guess, altForDecl) {
    var t = guess;
    for (var i = 0; i < 3; i++) {
      var sun = sunPosition(julianDay(ctx.y, ctx.mo, ctx.d, t, ctx.tz));
      var a = altForDecl ? altForDecl(sun.decl) : alt;
      if (a === null || !isFinite(a)) return null;
      var cosH = (Math.sin(rad(a)) - Math.sin(rad(ctx.lat)) * Math.sin(rad(sun.decl)))
        / (Math.cos(rad(ctx.lat)) * Math.cos(rad(sun.decl)));
      if (cosH < -1 || cosH > 1) return null;
      var noon = 720 - sun.eot - 4 * ctx.lng + ctx.tz;
      var next = noon + (morning ? -1 : 1) * 4 * deg(Math.acos(cosH));
      if (Math.abs(next - t) < 0.01) { t = next; break; }
      t = next;
    }
    return t;
  }

  function dayOfYear(y, mo, d) {
    return Math.round((Date.UTC(y, mo - 1, d) - Date.UTC(y, 0, 1)) / 86400000) + 1;
  }

  // Moonsighting Committee seasonal twilight limits: minutes before
  // sunrise (morning) / after sunset (evening, shafaq general) as a
  // piecewise-linear function of days since the winter solstice, with
  // latitude-dependent anchor values published by the committee.
  function seasonalLimit(ctx, morning) {
    var lat = Math.abs(ctx.lat);
    var a, b, c, d;
    if (morning) {
      a = 75 + 28.65 / 55 * lat; b = 75 + 19.44 / 55 * lat;
      c = 75 + 32.74 / 55 * lat; d = 75 + 48.10 / 55 * lat;
    } else {
      a = 75 + 25.60 / 55 * lat; b = 75 + 2.05 / 55 * lat;
      c = 75 - 9.21 / 55 * lat;  d = 75 + 6.14 / 55 * lat;
    }
    var doy = dayOfYear(ctx.y, ctx.mo, ctx.d);
    var leap = (ctx.y % 4 === 0 && ctx.y % 100 !== 0) || ctx.y % 400 === 0;
    var yearDays = leap ? 366 : 365;
    // Days since the local winter solstice (~21 Dec north, ~21 Jun south).
    var dyy = ctx.lat >= 0 ? doy + 10 : doy - (leap ? 173 : 172);
    dyy = ((dyy % yearDays) + yearDays) % yearDays;
    if (dyy < 91) return a + (b - a) / 91 * dyy;
    if (dyy < 137) return b + (c - b) / 46 * (dyy - 91);
    if (dyy < 183) return c + (d - c) / 46 * (dyy - 137);
    if (dyy < 229) return d + (c - d) / 46 * (dyy - 183);
    if (dyy < 275) return c + (b - c) / 46 * (dyy - 229);
    return b + (a - b) / 91 * (dyy - 275);
  }

  function parseDate(date) {
    if (date instanceof Date && isFinite(date.getTime())) {
      return { y: date.getFullYear(), mo: date.getMonth() + 1, d: date.getDate(), raw: date };
    }
    if (typeof date === 'string') {
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
      if (m) {
        var y = +m[1], mo = +m[2], d = +m[3];
        var probe = new Date(Date.UTC(y, mo - 1, d));
        if (probe.getUTCFullYear() === y && probe.getUTCMonth() === mo - 1
            && probe.getUTCDate() === d) {
          return { y: y, mo: mo, d: d, raw: new Date(y, mo - 1, d) };
        }
      }
    }
    return null;
  }

  function emptyDay() {
    return { fajr: null, sunrise: null, dhuhr: null, asr: null, maghrib: null, isha: null };
  }

  function format(minutes) {
    if (minutes === null || minutes === undefined || !isFinite(minutes)) return null;
    var total = Math.round(minutes);
    total = ((total % 1440) + 1440) % 1440;
    return pad2(Math.floor(total / 60)) + ':' + pad2(total % 60);
  }

  function calcDayMinutes(opts) {
    if (!opts) return null;
    var lat = Number(opts.lat), lng = Number(opts.lng);
    var date = parseDate(opts.date);
    var methodId = opts.methodId === undefined ? 3 : Number(opts.methodId);
    var method = METHODS[methodId];
    if (!date || !method || !isFinite(lat) || !isFinite(lng)
        || lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    var tz = opts.tzOffsetMinutes;
    if (typeof tz === 'function') tz = tz(new Date(date.y, date.mo - 1, date.d));
    tz = tz === undefined || tz === null ? -date.raw.getTimezoneOffset() : Number(tz);
    if (!isFinite(tz) || tz < -14 * 60 || tz > 14 * 60) return null;
    var school = Number(opts.asrSchool) === 1 ? 1 : 0;
    var rule = opts.highLatRule;
    if (rule !== 'seventh' && rule !== 'middle') rule = 'angle';

    var ctx = { lat: lat, lng: lng, y: date.y, mo: date.mo, d: date.d, tz: tz };
    var noon = solarNoon(ctx);
    var sunrise = eventTime(ctx, SUN_ALT, true, 360);
    var sunset = eventTime(ctx, SUN_ALT, false, 1080);
    var fajr = eventTime(ctx, -method.fajr, true, 300);
    var isha = method.ishaMinutes !== undefined
      ? null : eventTime(ctx, -method.isha, false, 1140);
    var factor = school === 1 ? 2 : 1;
    var asr = eventTime(ctx, null, false, 900, function (decl) {
      var zenith = Math.abs(lat - decl);
      if (zenith >= 90) return null;
      return deg(Math.atan(1 / (factor + Math.tan(rad(zenith)))));
    });
    var maghrib;
    if (method.maghribAngle !== undefined) {
      maghrib = eventTime(ctx, -method.maghribAngle, false, 1080);
    } else if (sunset !== null) {
      maghrib = sunset + (method.maghribMinutes || 0);
    } else {
      maghrib = null;
    }

    if (method.moonsighting) {
      if (sunrise !== null && sunset !== null) {
        var night = 1440 - (sunset - sunrise);
        if (Math.abs(lat) >= 55) { // committee's one-seventh substitution
          fajr = sunrise - night / 7;
          isha = sunset + night / 7;
        }
        var fajrLimit = sunrise - seasonalLimit(ctx, true);
        if (fajr === null || fajr < fajrLimit) fajr = fajrLimit;
        var ishaLimit = sunset + seasonalLimit(ctx, false);
        if (isha === null || isha > ishaLimit) isha = ishaLimit;
      }
      // Polar day/night: seasonal limits need a sunrise/sunset; the raw
      // angle times (if the sun crosses 18°) stand, else null.
    } else if (sunrise !== null && sunset !== null) {
      var nightLen = 1440 - (sunset - sunrise);
      var portion = function (angle) {
        return rule === 'middle' ? 0.5
          : rule === 'seventh' ? 1 / 7 : angle / 60;
      };
      var fajrBound = sunrise - portion(method.fajr) * nightLen;
      if (fajr === null || fajr < fajrBound) fajr = fajrBound;
      if (method.ishaMinutes === undefined) {
        var ishaBound = sunset + portion(method.isha) * nightLen;
        if (isha === null || isha > ishaBound) isha = ishaBound;
      }
      if (method.maghribAngle !== undefined) {
        // Tehran/Jafari Maghrib is itself an angle event: cap it by
        // the same high-latitude rule (its own angle's portion), so
        // Reykjavik/Fairbanks in June get a Maghrib instead of a
        // null that discards the whole day, and Anchorage's raw
        // 4.5° time no longer lands after the capped Isha.
        var maghribBound = sunset + portion(method.maghribAngle) * nightLen;
        if (maghrib === null || maghrib > maghribBound) maghrib = maghribBound;
        if (isha !== null && maghrib >= isha) {
          // 'seventh'/'middle' give Maghrib and Isha the same raw
          // portion: keep Maghrib between sunset and Isha, split
          // in proportion to the depression angles (4°/4.5° of 14°).
          maghrib = sunset + (isha - sunset)
            * (method.maghribAngle / method.isha);
        }
      }
    }

    var out = {
      fajr: fajr, sunrise: sunrise, dhuhr: noon,
      asr: asr, maghrib: maghrib, isha: isha
    };
    // Interval Isha counts from the (pre-adjustment) Maghrib; Portugal's
    // Maghrib already includes its +3, so Isha = sunset + 3 + 77.
    // Umm Al-Qura in Ramadan: Maghrib + 120 instead of + 90.
    if (method.ishaMinutes !== undefined) {
      var interval = method.ishaMinutes;
      if (methodId === 4 && (opts.ramadan === true || opts.isRamadan === true)) {
        interval = 120;
      }
      out.isha = maghrib === null ? null : maghrib + interval;
    }
    if (method.adjust) {
      KEYS.forEach(function (k) {
        if (out[k] !== null && method.adjust[k]) out[k] += method.adjust[k];
      });
      // A fixed margin must not cross the neighbouring event: on a
      // short high-latitude winter day Dhuhr +5 (Moonsighting /
      // Morocco) meets Asr, and Maghrib +5/+7 can meet a capped
      // Isha. Cap the margin so the sequence stays ordered; the
      // astronomical events themselves are never moved.
      KEYS.forEach(function (k, i) {
        if (out[k] === null || !method.adjust[k]) return;
        var prev = i > 0 ? out[KEYS[i - 1]] : null;
        var next = i < KEYS.length - 1 ? out[KEYS[i + 1]] : null;
        // Compare at display (rounded-minute) precision: Dhuhr +5
        // can sit a fraction of a minute before Asr yet round to
        // the same HH:MM, which read as a broken day.
        if (prev !== null && Math.round(out[k]) <= Math.round(prev)) {
          out[k] = prev + 1;
        }
        if (next !== null && Math.round(out[k]) >= Math.round(next)) {
          out[k] = next - 1;
        }
      });
    }
    return out;
  }

  function calcDay(opts) {
    var mins = calcDayMinutes(opts);
    if (!mins) return emptyDay();
    var out = {};
    KEYS.forEach(function (k) { out[k] = format(mins[k]); });
    return out;
  }

  function calcRange(opts, days) {
    var out = {};
    if (!opts) return out;
    var start = parseDate(opts.date);
    if (!start) return out;
    var n = days === undefined
      ? Number(opts.days !== undefined ? opts.days
        : opts.count !== undefined ? opts.count : opts.n)
      : Number(days);
    if (!isFinite(n) || n < 1) n = 1;
    n = Math.floor(n);
    for (var i = 0; i < n; i++) {
      var d = new Date(start.y, start.mo - 1, start.d + i);
      var key = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
      var dayOpts = {};
      Object.keys(opts).forEach(function (k) { dayOpts[k] = opts[k]; });
      dayOpts.date = d;
      out[key] = calcDay(dayOpts);
    }
    return out;
  }

  var api = {
    METHODS: METHODS, METHOD_IDS: Object.keys(METHODS).map(Number),
    calcDay: calcDay, calcRange: calcRange
  };
  global.PrayerCalc = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
