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

  // Present = the key is actually there with a value. JSON has
  // no undefined, so an explicit JS undefined counts as missing
  // (same rule pick() uses for location fields below).
  function present(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key)
      && obj[key] !== undefined;
  }
  // Default-true fields (round 12, mirror of cache.rs
  // parse_settings): MISSING keeps the migration default
  // (true), an explicit bool is honoured, but a present
  // WRONG-TYPED value ("false", 0, null, ...) reads as false,
  // the safe side — it must never re-activate a dangerous /
  // opt-out-able feature. The old `!== false` turned
  // `"autostart": "false"` into true.
  function defaultTrue(obj, key) {
    if (!present(obj, key)) return true;
    return obj[key] === true;
  }
  // Round 32 small 1: own-properties-only copy on a
  // null-prototype target. A backup settings object can
  // carry a "__proto__" entry (a plain own key in JSON,
  // ignored by Rust); copying it onto a plain object with
  // Object.assign invoked the __proto__ setter, so the
  // entry became the copy's prototype and every direct
  // field read (language, theme, reminder_enabled,
  // tracking_enabled, ...) inherited from it instead of
  // taking the default — but only when an envelope
  // location triggered the merge. On a null-prototype
  // target the entry stays an inert own key, inherited
  // values never ride along, and nothing pollutes
  // Object.prototype.
  function ownObject(raw) {
    return Object.assign(Object.create(null),
      raw && typeof raw === 'object' ? raw : {});
  }
  // Round 32 small 1: tracking mirror of Rust
  // parse_tracking + clean() — real calendar date keys
  // only (valid_date_key: YYYY-MM-DD, year 2000..=2100),
  // a non-object day is dropped, every flag is a strict
  // bool (only === true), extra keys dropped, and the
  // map is capped at 3660 days with the oldest pruned
  // first. Non-object days drop before the cap, exactly
  // as parse_tracking runs before clean(). Passing the
  // raw map through kept "x"/array/impossible-date days,
  // counted them in the import summary, and a string day
  // made the tracking toggle throw in strict mode.
  function validDateKey(key) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    if (!m) return false;
    var year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
    if (year < 2000 || year > 2100 || month < 1 || month > 12) {
      return false;
    }
    var leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    var days = [31, leap ? 29 : 28, 31, 30, 31, 30,
      31, 31, 30, 31, 30, 31][month - 1];
    return day >= 1 && day <= days;
  }
  var TRACKING_KEYS = ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'];
  function normalizeTracking(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    var keys = Object.keys(raw).filter(function (key) {
      var day = raw[key];
      return validDateKey(key) && day && typeof day === 'object'
        && !Array.isArray(day);
    }).sort();
    if (keys.length > 3660) keys = keys.slice(keys.length - 3660);
    var out = {};
    keys.forEach(function (key) {
      var day = raw[key];
      var clean = {};
      TRACKING_KEYS.forEach(function (prayer) {
        clean[prayer] = present(day, prayer) && day[prayer] === true;
      });
      out[key] = clean;
    });
    return out;
  }
  // Round 32 small 1: monitor_name mirror of Rust
  // clean_monitor_name — JS-whitespace collapsed to one
  // space and trimmed, at most 128 chars (Unicode code
  // points, like Rust chars().count()), and refused
  // whole (null = automatic, never truncated) when it
  // carries an unsafe display char: a control character
  // (Cc, incl. DEL/NEL — tab/newline already collapsed
  // to a space above) or a bidi/format control from
  // is_bidi_format_control. ZWJ/ZWNJ stay allowed, as in
  // Rust. Any other string used to pass at full length.
  function normalizeMonitorName(raw) {
    if (typeof raw !== 'string') return null;
    var name = raw.trim().replace(/\s+/g, ' ');
    if (!name || Array.from(name).length > 128) return null;
    if (/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2060\ufeff]/
        .test(name) || hasLoneSurrogate(name)) return null;
    return name;
  }
  // Round 33 small 1: the rest of the clean() text mirror
  // (cache.rs has_unsafe_display_chars / is_bidi_format_
  // control): a control character (Cc, incl. DEL/NEL) or a
  // bidi/format control. A lone surrogate joins the set —
  // serde_json refuses it in the parser itself, so no Rust
  // string can carry one. ZWJ/ZWNJ stay allowed, as in Rust.
  var UNSAFE_DISPLAY_RE =
    /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2060\ufeff]/;
  function hasLoneSurrogate(text) {
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff) {
        var next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
        if (next < 0xdc00 || next > 0xdfff) return true;
        i++;
      } else if (c >= 0xdc00 && c <= 0xdfff) return true;
    }
    return false;
  }
  function hasUnsafeDisplayChars(text) {
    return UNSAFE_DISPLAY_RE.test(text) || hasLoneSurrogate(text);
  }
  // Rust String::len is UTF-8 bytes; count them directly so
  // the byte caps below hold with or without TextEncoder.
  function utf8ByteLength(text) {
    var bytes = 0;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (c < 0x80) bytes += 1;
      else if (c < 0x800) bytes += 2;
      else if (c >= 0xd800 && c <= 0xdbff
          && i + 1 < text.length
          && text.charCodeAt(i + 1) >= 0xdc00
          && text.charCodeAt(i + 1) <= 0xdfff) { bytes += 4; i++; }
      else bytes += 3;
    }
    return bytes;
  }
  // Round 34 rare family: Rust str::trim trims the
  // Unicode White_Space set — it trims U+0085 (NEL) and
  // does NOT trim U+FEFF, exactly opposite JS trim()
  // (the reason cache.rs has js_trim for the sites that
  // mirror JS). Every site below that mirrors a Rust
  // .trim() (clean's shortcut/error/dedupe checks,
  // SavedLocation::new's timezone, parse_backup's
  // overlong-shortcut gate, lib.rs decode_shortcut /
  // validate_shortcut / import summary) trims with this
  // set instead; the js_trim sites (monitor name, city
  // identity, collapseSpaces) deliberately keep JS trim.
  var RUST_TRIM_RE =
    /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g;
  function rustTrim(text) {
    return text.replace(RUST_TRIM_RE, '');
  }
  // Error strings (cache.rs clean, autostart/tray/shortcut
  // errors): control/bidi stripped, capped at 300 chars
  // (code points), whitespace-only reads as no error.
  // The shell-only error fields get the same treatment.
  // The emptiness trim is Rust's (round 34); FEFF/NEL are
  // already stripped above, so this is outcome-equal
  // today and stays literal if the strip set ever moves.
  function normalizeErrorText(raw) {
    if (typeof raw !== 'string' || !raw) return null;
    var stripped = Array.from(raw).filter(function (ch) {
      return !UNSAFE_DISPLAY_RE.test(ch) && !hasLoneSurrogate(ch);
    }).slice(0, 300).join('');
    return rustTrim(stripped) ? stripped : null;
  }
  // Dedupe keys (cache.rs clean): printed in the import
  // summary, so a key over 64 bytes, carrying unsafe
  // chars, or carrying any JS whitespace is dropped whole.
  function normalizeDedupeKey(raw) {
    // Emptiness is Rust-trim (clean's k.trim()); the /\s/
    // refusal below stays JS whitespace, mirroring
    // clean's separate is_js_whitespace check (round 34).
    if (typeof raw !== 'string' || !rustTrim(raw)) return null;
    if (utf8ByteLength(raw) > 64 || hasUnsafeDisplayChars(raw)
        || /\s/.test(raw)) return null;
    return raw;
  }
  // JS trim + collapse (cache.rs js_collapse_spaces).
  function collapseSpaces(text) {
    return text.trim().replace(/\s+/g, ' ');
  }
  // cache.rs valid_timezone is an exact IANA list; the JS
  // mirror has no list, so it requires the IANA shape and
  // an Intl-accepted name (case/alias forms Intl accepts
  // are the documented remainder of this mirror).
  function validTimezone(tz) {
    if (typeof tz !== 'string'
        || !/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(tz)) {
      return false;
    }
    try {
      // No `new`: Intl.DateTimeFormat() returns an
      // instance either way, and a plain call also
      // survives a non-constructor Intl shim.
      Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch (e) { return false; }
  }
  // Benha identity, core forms (cache.rs is_benha_identity
  // folds far more display-identical spellings — Arabic
  // presentation forms, small marks, invisible padding;
  // this mirror covers the plain, diacritic/tatweel and
  // invisible-format forms, which is the audit case).
  function benhaIdentityPart(text) {
    return collapseSpaces(text).toLowerCase()
      .replace(/[\u0640\u064b-\u065f\u0670\u200b-\u200d\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2060\ufeff\ufe00-\ufe0f]/g, '')
      .replace(/[إأآ]/g, 'ا');
  }
  function isBenhaIdentity(city, country) {
    var c = benhaIdentityPart(city), k = benhaIdentityPart(country);
    return (c === 'بنها' || c === 'benha')
      && (k === 'مصر' || k === 'egypt');
  }
  // Aladhan's city endpoints report this exact placeholder
  // pair as meta coordinates for EVERY city (cache.rs
  // is_placeholder_coords, live-verified 23 Dec 2026). It
  // is not a position: a city identity (or a payload with
  // no proven coords identity) carrying it has NO
  // coordinates — the pair drops whole, while the city
  // name and timezone stay. A proven coords identity at
  // exactly this point is the user's own fix and stays
  // legitimate, exactly as in Rust. Frontend defence in
  // depth: Rust already cleans the stored record and
  // refuses/heals the poisoned import, but a payload that
  // reached this layer with the pair used to win over the
  // correct cached days in the local engine (~2 h off).
  function isPlaceholderCoords(latitude, longitude) {
    return typeof latitude === 'number'
      && typeof longitude === 'number'
      && Math.abs(latitude - 8.8888888) <= 1e-9
      && Math.abs(longitude - 7.7777777) <= 1e-9;
  }
  // One Location identity (cache.rs Location + validate):
  // {kind:'city', city, country} with trimmed parts of at
  // most 80 chars and no unsafe display chars, or
  // {kind:'coords', latitude, longitude} in range. Anything
  // else is not a location at all (null). City parts come
  // back whitespace-collapsed, as Location::normalized.
  function parseLocationIdentity(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var loc = ownObject(raw);
    if (loc.kind === 'city') {
      if (typeof loc.city !== 'string'
          || typeof loc.country !== 'string') return null;
      // Validate the raw trimmed parts first (Location::
      // validate): collapsing first would launder an
      // internal newline into a space.
      var partOk = function (part) {
        var trimmed = part.trim();
        return !!trimmed && Array.from(trimmed).length <= 80
          && !hasUnsafeDisplayChars(trimmed);
      };
      if (!partOk(loc.city) || !partOk(loc.country)) return null;
      var city = collapseSpaces(loc.city);
      var country = collapseSpaces(loc.country);
      return { kind: 'city', city: city, country: country };
    }
    if (loc.kind === 'coords') {
      var lat = normalizeCoord(loc.latitude, 90);
      var lng = normalizeCoord(loc.longitude, 180);
      if (lat === null || lng === null) return null;
      return { kind: 'coords', latitude: lat, longitude: lng };
    }
    return null;
  }
  function locationIdentityLabel(loc) {
    if (loc.kind === 'coords') return 'موقعي الحالي';
    return isBenhaIdentity(loc.city, loc.country)
      ? 'بنها، مصر' : loc.city + '، ' + loc.country;
  }
  function sameLocationIdentity(a, b) {
    if (a.kind !== b.kind) return false;
    if (a.kind === 'coords') {
      return a.latitude === b.latitude && a.longitude === b.longitude;
    }
    return a.city === b.city && a.country === b.country;
  }
  // cache.rs parse_saved_location + SavedLocation::new /
  // validate: a complete record or nothing — wrong types,
  // a missing identity, identity/engine mismatch, a
  // garbage (or unconfirmed-empty) timezone, unsafe
  // display text, or Benha identity with far coordinates
  // (round-32 guard) drops the whole record. A CITY
  // identity may carry no coordinates at all (both
  // null/absent — the durable city identity, cache.rs
  // SavedLocation with latitude/longitude None), and the
  // Aladhan placeholder pair on a city identity heals to
  // that same no-coordinates shape, keeping the city name
  // and timezone instead of dropping the place.
  function parseSavedLocation(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var saved = ownObject(raw);
    var loc = parseLocationIdentity(saved.location);
    if (!loc) return null;
    var optString = function (key) {
      if (!present(saved, key) || saved[key] === null) return null;
      return typeof saved[key] === 'string' ? saved[key] : undefined;
    };
    var name = optString('name');
    var timezone = optString('timezone');
    var country = optString('country');
    if (name === undefined || timezone === undefined
        || country === undefined) return null;
    var provisional = false;
    if (present(saved, 'timezone_provisional')) {
      if (typeof saved.timezone_provisional !== 'boolean') return null;
      provisional = saved.timezone_provisional;
    }
    var lat = normalizeCoord(saved.latitude, 90);
    var lng = normalizeCoord(saved.longitude, 180);
    // No-coordinates city identity: both halves absent or
    // explicit null. One half only is a broken record,
    // never a place. A present-but-wrong-typed half reads
    // null here and must not pose as the absent shape.
    var latAbsent = !present(saved, 'latitude')
      || saved.latitude === null;
    var lngAbsent = !present(saved, 'longitude')
      || saved.longitude === null;
    if (lat === null || lng === null) {
      if (!(loc.kind === 'city' && latAbsent && lngAbsent)) {
        return null;
      }
      lat = null;
      lng = null;
    } else if (loc.kind === 'city'
        && isPlaceholderCoords(lat, lng)) {
      // Poisoned older record: heal to identity-only.
      lat = null;
      lng = null;
    }
    // Raw unsafe text refuses before collapsing could
    // launder a newline into a space (tab excepted).
    var rawUnsafe = function (text) {
      return typeof text === 'string'
        && hasUnsafeDisplayChars(text.replace(/\t/g, ''));
    };
    if (rawUnsafe(name) || rawUnsafe(country)
        || (loc.kind === 'city'
          && (rawUnsafe(saved.location.city)
            || rawUnsafe(saved.location.country)))) return null;
    name = name === null ? locationIdentityLabel(loc)
      : collapseSpaces(name);
    country = country === null ? null : collapseSpaces(country);
    if (country === '') country = null;
    // SavedLocation::new trims timezone with Rust
    // str::trim (round 34): a NEL edge trims away, a
    // FEFF edge survives and the zone reads garbage.
    timezone = rustTrim(timezone === null ? '' : timezone);
    if (!name || Array.from(name).length > 192
        || hasUnsafeDisplayChars(name)) return null;
    if (loc.kind === 'coords'
        && (Math.abs(loc.latitude - lat) > 1e-9
          || Math.abs(loc.longitude - lng) > 1e-9)) return null;
    if (loc.kind === 'city' && lat !== null
        && isBenhaIdentity(loc.city, loc.country)
        && (Math.abs(lat - 30.4668) > 0.5
          || Math.abs(lng - 31.1848) > 0.5)) return null;
    if (timezone === '' ? !provisional : !validTimezone(timezone)) {
      return null;
    }
    if (country !== null && (Array.from(country).length > 80
        || hasUnsafeDisplayChars(country))) return null;
    return { name: name, location: loc, latitude: lat,
      longitude: lng, timezone: timezone || null };
  }
  function normalizePrayers(raw) {
    // Missing object = migration default (all true); a present
    // wrong-typed object ("false", null, an array) reads as
    // all false (round 12, cache.rs parse_adhan_prayers).
    if (raw === undefined) {
      return { fajr: true, dhuhr: true, asr: true,
        maghrib: true, isha: true };
    }
    var p = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? ownObject(raw) : null;
    if (!p) {
      return { fajr: false, dhuhr: false, asr: false,
        maghrib: false, isha: false };
    }
    return {
      fajr: defaultTrue(p, 'fajr'), dhuhr: defaultTrue(p, 'dhuhr'),
      asr: defaultTrue(p, 'asr'), maghrib: defaultTrue(p, 'maghrib'),
      isha: defaultTrue(p, 'isha')
    };
  }
  // Present-but-wrong-typed volume reads as 0, never the loud
  // default (round 12 mirror); only a missing field defaults
  // to 0.8. A present non-finite number is wrong-typed too.
  function normalizeVolume(obj) {
    if (!present(obj, 'adhan_volume')) return 0.8;
    var v = obj.adhan_volume;
    return typeof v === 'number' && isFinite(v)
      ? Math.min(1, Math.max(0, v)) : 0;
  }

  var OFFSET_KEYS = ['fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha'];
  function normalizeOffsets(raw) {
    var o = raw && typeof raw === 'object' ? ownObject(raw) : {};
    var out = {};
    OFFSET_KEYS.forEach(function (k) {
      // Round 33 small 1: Rust reads offsets with as_i64,
      // so a float (5.7, and 5.0 in the JSON text — see
      // floatIntegerFields) is not an offset at all and
      // reads 0; it is never rounded into one.
      var v = Number.isInteger(o[k]) ? o[k] : 0;
      out[k] = Math.min(30, Math.max(-30, v));
    });
    return out;
  }

  var METHOD_IDS = [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    16, 17, 18, 19, 20, 21, 22, 23];
  var MUEZZIN_IDS = ['default', 'makkah', 'klcc', 'asim-javed'];

  // Shortcut field: missing -> default; an explicit empty (or
  // whitespace) string is a deliberate "disabled" and is kept;
  // a present WRONG-TYPED value (round 12 mirror) disables
  // instead of resurrecting the default global shortcut.
  function normalizeShortcut(obj, key, fallback) {
    if (!present(obj, key)) return fallback;
    if (typeof obj[key] !== 'string') return '';
    // clean() trims with Rust str::trim (round 34): a
    // NEL-edged shortcut is the real shortcut, a
    // FEFF-edged one keeps its FEFF and is disabled by
    // the unsafe check below, exactly as in Rust.
    var shortcut = rustTrim(obj[key]);
    // cache.rs clean, in its order: an overlong value
    // falls back to the default; a shortcut carrying
    // control/bidi characters is not a real accelerator
    // and is disabled (empty), never shown in a summary.
    if (utf8ByteLength(shortcut) > 64) return fallback;
    if (hasUnsafeDisplayChars(shortcut)) return '';
    return shortcut;
  }
  function normalizeCoord(raw, limit) {
    return typeof raw === 'number' && isFinite(raw)
      && raw >= -limit && raw <= limit ? raw : null;
  }
  // Round 26 small 1: a place label with no visible
  // content (whitespace, format/zero-width characters,
  // lone combining marks) is no label at all — it used
  // to display as a blank known place and suppress the
  // unknown-location line. The test is whether anything
  // visible REMAINS after removing whitespace, the
  // Unicode "other" category (control/format/surrogate/
  // private-use/unassigned), combining marks, and the
  // blank Hangul fillers / braille blank, so a
  // legitimate name with an internal ZWNJ (Persian/
  // Arabic compounds), internal spaces, or diacritics
  // passes untouched, exactly as sent.
  // Round 30 small 1: the Egyptian hieroglyph blanks
  // (U+13441 FULL BLANK, U+13442 HALF BLANK — Lo
  // spacing fillers with no glyph, kin of the Hangul
  // fillers above) join this class and both
  // trimLabelEdges edge classes together: a blank alone
  // is no label (null, never a blank known place), and
  // a blank-padded built-in label is recognized like
  // the precise one. Internal blanks stay exact.
  function hasVisibleContent(text) {
    return typeof text === 'string'
      && text.replace(/[\s\p{C}\p{M}\u115f\u1160\u2800\u3164\uffa0\u{13441}\u{13442}]/gu, '')
        !== '';
  }
  // Round 27 small 1: strip only the EDGES of a place
  // label / search part — whitespace and format/other
  // characters (ZWSP/ZWNJ, RLM/LRM, bidi controls, the
  // blank fillers above) — so a padded built-in label
  // (« موقعي الحالي », «موقعي الحالي\u200f», « بنها،
  // مصر ») is recognized exactly like the precise one
  // instead of displaying literally in Arabic in a
  // non-Arabic UI with no coordinates line. Everything
  // internal stays byte-for-byte: a Persian internal
  // ZWNJ, internal spaces, and diacritics (combining
  // marks are deliberately NOT in the edge class — a
  // final tanwin belongs to the word). A label with no
  // visible content trims to '' here and reads null in
  // normalizeSettings (round 26), never a blank place.
  // Round 28 small 1: the default-ignorable combining
  // marks (variation selectors, combining grapheme
  // joiner, Khmer inherent, Mongolian free variation
  // selectors — 263 code points) were the one invisible
  // family the edge class missed, so a VS-padded
  // built-in label («\ufe0fموقعي الحالي\ufe0f») still
  // displayed literally. \p{Default_Ignorable_Code_Point}
  // joins the edge class (same property-escape family
  // as \p{C}/\p{M} above); it does not include the
  // tanwin or other visible diacritics, and internal
  // default-ignorables (Persian ZWNJ, internal VS)
  // stay exact — only the edges are stripped.
  // Round 29 small 1: six combining joiner/subjoiner/
  // conjoiner/filler marks (U+2D7F, U+1107F, U+11A47,
  // U+11A99, U+11F42, U+16FE4) are not
  // default-ignorable, so a joiner-padded built-in
  // label («\u2d7fموقعي الحالي\u2d7f») still displayed
  // literally. They join both edge classes explicitly,
  // like the blank fillers above; an internal joiner
  // (its real meaning in its own script) and a final
  // tanwin stay exact — only the edges are stripped.
  function trimLabelEdges(text) {
    if (typeof text !== 'string') return '';
    return text.replace(
      /^[\s\p{C}\p{Default_Ignorable_Code_Point}\u115f\u1160\u2800\u3164\uffa0\u2d7f\u{1107f}\u{11a47}\u{11a99}\u{11f42}\u{16fe4}\u{13441}\u{13442}]+|[\s\p{C}\p{Default_Ignorable_Code_Point}\u115f\u1160\u2800\u3164\uffa0\u2d7f\u{1107f}\u{11a47}\u{11a99}\u{11f42}\u{16fe4}\u{13441}\u{13442}]+$/gu,
      '');
  }

  var THEME_IDS = ['dark', 'light', 'amoled'];
  function normalizeTheme(value, fallback) {
    return THEME_IDS.indexOf(value) >= 0 ? value
      : (THEME_IDS.indexOf(fallback) >= 0 ? fallback : 'dark');
  }

  function normalizeSettings(raw) {
    // Own properties only, null-prototype (round 32 small
    // 1, see ownObject): a "__proto__" entry or any other
    // inherited value must never supply a settings field.
    var s = ownObject(raw);
    // Location may ride at the top level (backup/shell payloads) or
    // nested under `location` (state payloads); lat/lng are accepted
    // aliases. Top level wins when both are present.
    var loc = ownObject(s.location);
    // settings.saved_location (newer backups): {name, location:
    // {kind,...}, latitude, longitude, timezone}. Its display name
    // and engine coordinates are location fields like any other.
    var saved = ownObject(s.saved_location);
    var savedLoc = ownObject(saved.location);
    // Round 12 small: an EXPLICIT null is a value, not an
    // absence — a top-level `latitude: null` (this place has
    // no coordinates) must not lose to a stale nested
    // latitude from an older shape. The first level that
    // actually carries the key decides, null included; only
    // a genuinely absent key falls through to the next level
    // / alias.
    // Round 13 small: LEVEL priority beats alias
    // priority («الأعلى يفوز»). The old keys-outer loop
    // let a nested canonical key (location.latitude)
    // beat a top-level alias (lat), inverting the
    // documented top-level-wins rule. Now the highest
    // level carrying ANY of the keys decides; within
    // that level the canonical key still beats its
    // aliases, and an explicit null there still wins
    // over every lower level (round 12).
    var pick = function (keys) {
      var levels = [s, loc, saved, savedLoc];
      for (var j = 0; j < levels.length; j++) {
        for (var i = 0; i < keys.length; i++) {
          if (Object.prototype.hasOwnProperty.call(levels[j], keys[i])
              && levels[j][keys[i]] !== undefined) {
            return levels[j][keys[i]];
          }
        }
      }
      return null;
    };
    // A city identity ({kind:'city', city, country} — backup
    // envelope location) has no label field: derive the same label
    // Rust derives, so summaries/display never lose the place.
    var cityName = pick(['city']);
    var countryName = pick(['country']);
    // Round 26 small 1: both identity parts must have
    // visible content (the old trim-only check let a
    // zero-width city/country derive a blank «،» label),
    // and an invisible raw label falls back here or to
    // null («غير معروف»), never to a blank known place.
    // Round 27 small 1: edge-trim both the derived parts
    // and the raw label (see trimLabelEdges) — the
    // derived label already trimmed whitespace; format
    // characters at the edges («\u200bبنها» / «مصر\u200f»)
    // defeated the built-in-label recognition the same
    // way a padded raw label did. «  Paris, France  »
    // now displays as «Paris, France» (accepted,
    // documented in the round-27 regression test).
    var derivedLabel = hasVisibleContent(cityName)
      && hasVisibleContent(countryName)
      ? trimLabelEdges(cityName) + '، '
        + trimLabelEdges(countryName) : null;
    var rawLabel = pick(['location_label', 'label', 'name']);
    var locationLabel = hasVisibleContent(rawLabel)
      ? trimLabelEdges(rawLabel) : derivedLabel;
    var rawKind = pick(['location_kind', 'kind']);
    var locationKind = rawKind === 'coords' || rawKind === 'city'
      ? rawKind : null;
    var latitude = normalizeCoord(pick(['latitude', 'lat']), 90);
    var longitude = normalizeCoord(
      pick(['longitude', 'lng', 'lon']), 180);
    // Placeholder pair (see isPlaceholderCoords): no
    // coordinates at all unless a coords identity proves
    // the pair is the user's own fix. Pair-level: both
    // halves drop together, the label/timezone stay, and
    // a lower level's stale pair never resurrects (the
    // pick above already chose this level's value).
    if (locationKind !== 'coords'
        && isPlaceholderCoords(latitude, longitude)) {
      latitude = null;
      longitude = null;
    }
    var scale = typeof s.scale === 'number' && isFinite(s.scale) ? s.scale : 1;
    return {
      scale: Math.min(2.5, Math.max(0.35, scale)),
      autostart: defaultTrue(s, 'autostart'),
      tray_visible: defaultTrue(s, 'tray_visible'),
      autostart_error: normalizeErrorText(s.autostart_error),
      tray_error: normalizeErrorText(s.tray_error),
      wayland_warning: normalizeErrorText(s.wayland_warning),
      // Applied-import counter from the shell payload (round 11
      // contract); null when absent (dev/older payload) so the
      // widget falls back to visible cancellation, never guesses.
      import_applied_count: typeof s.import_applied_count === 'number'
        && isFinite(s.import_applied_count) && s.import_applied_count >= 0
        ? Math.floor(s.import_applied_count) : null,
      reminder_enabled: s.reminder_enabled === true,
      // as_u64 in Rust: only the integer 1 is Hanafi.
      asr_school: Number.isInteger(s.asr_school) && s.asr_school === 1 ? 1 : 0,
      // Adhan + at-prayer notification default ON (Ahmed chose
      // «أذان كامل مضمّن + إشعارات»); explicit false respected.
      // Fajr toggle is separate: its recording differs.
      adhan_enabled: defaultTrue(s, 'adhan_enabled'),
      adhan_prayers: normalizePrayers(s.adhan_prayers),
      adhan_volume: normalizeVolume(s),
      prayer_notification_enabled: defaultTrue(s, 'prayer_notification_enabled'),
      // DST: 'auto' (location tz rules) | 'on' | 'off'.
      dst_mode: s.dst_mode === 'on' || s.dst_mode === 'off' ? s.dst_mode : 'auto',
      // Global features: null method = auto by country; Arabic UI
      // default (Ahmed); dark theme = prototype exact.
      calc_method: Number.isInteger(s.calc_method)
        && METHOD_IDS.indexOf(s.calc_method) >= 0 ? s.calc_method : null,
      language: ['ar','en','ur','id','tr','fr'].indexOf(s.language) >= 0 ? s.language : 'ar',
      offsets: normalizeOffsets(s.offsets),
      hijri_adjust: Number.isInteger(s.hijri_adjust)
        && (s.hijri_adjust === 1 || s.hijri_adjust === -1)
        ? s.hijri_adjust : 0,
      muezzin: MUEZZIN_IDS.indexOf(s.muezzin) >= 0 ? s.muezzin : 'default',
      // Widget theme + separate settings-window theme,
      // each dark | light | amoled. Migration: a record
      // from before the split has no settings_theme, so
      // it inherits the (normalized) widget theme — the
      // old single value becomes both, nothing breaks.
      theme: normalizeTheme(s.theme),
      settings_theme: normalizeTheme(s.settings_theme, normalizeTheme(s.theme)),
      font_scale: typeof s.font_scale === 'number' && isFinite(s.font_scale)
        ? Math.min(1.3, Math.max(0.85, s.font_scale)) : 1,
      ramadan_mode: s.ramadan_mode === 'on' || s.ramadan_mode === 'off' ? s.ramadan_mode : 'auto',
      ramadan_reminder: s.ramadan_reminder === true,
      high_lat_rule: s.high_lat_rule === 'seventh' || s.high_lat_rule === 'middle'
        ? s.high_lat_rule : 'angle',
      shortcut_toggle: normalizeShortcut(s, 'shortcut_toggle', 'Ctrl+Alt+M'),
      shortcut_stop: normalizeShortcut(s, 'shortcut_stop', 'Ctrl+Alt+S'),
      shortcut_error: normalizeErrorText(s.shortcut_error),
      // Shell-state only (never persisted in a backup): why
      // enabling the iftar reminder was refused, e.g.
      // 'permission_denied' — shown next to that toggle.
      ramadan_reminder_error: normalizeErrorText(s.ramadan_reminder_error),
      // Same shell-only refusal channel for the prayer
      // notification toggle (round-5 #4).
      prayer_notification_error:
        normalizeErrorText(s.prayer_notification_error),
      update_auto_check: defaultTrue(s, 'update_auto_check'),
      version: typeof s.version === 'string' ? s.version : null,
      tracking_enabled: s.tracking_enabled === true,
      // Sanitized day map (round 32 small 1, see
      // normalizeTracking): an array is not a day map
      // (round-6 small), and neither are string/array
      // days or impossible dates.
      tracking: normalizeTracking(s.tracking),
      monitor_name: normalizeMonitorName(s.monitor_name),
      // Location rides along when present (backup export/import and
      // any shell payload that carries it); absent stays null so a
      // settings-only payload never invents a location.
      latitude: latitude,
      longitude: longitude,
      // A garbage timezone is dropped, never applied
      // (cache.rs valid_timezone); a real one passes exact.
      timezone: validTimezone(pick(['timezone']))
        ? pick(['timezone']) : null,
      location_label: locationLabel,
      location_kind: locationKind,
      // Dedupe keys ride along (Rust import summary names them;
      // a backup replace must not silently drop them here).
      reminder_last: normalizeDedupeKey(s.reminder_last),
      adhan_last: normalizeDedupeKey(s.adhan_last),
      prayer_notification_last:
        normalizeDedupeKey(s.prayer_notification_last)
    };
  }

  // ---- Shortcut validation (pure; UI maps codes to i18n) ----
  // Empty = deliberately disabled, always valid. Otherwise a global
  // shortcut must carry a modifier and must not hijack a system /
  // editing combo. Returns null when valid, else 'duplicate' |
  // 'dangerous' | 'invalid' | 'unknownkey' (a key name the Rust
  // parser would refuse, e.g. Ctrl+Alt+Foo).
  // Canonicalization mirrors the Rust/global-hotkey parser so the
  // frontend catches what Rust would: modifier order and aliases
  // (Control/Ctrl, Option/Alt, Super/Win/Meta/Cmd/Command) collapse,
  // CmdOrCtrl resolves to Super on macOS and Ctrl elsewhere
  // (opts.mac), and KeyC/Digit1 forms collapse to c/1 — so
  // Alt+Ctrl+M duplicates Ctrl+Alt+M and Ctrl+KeyC is the dangerous
  // Ctrl+C, exactly as Rust sees them.
  // Null-prototype dictionaries (round-8 small): a plain object
  // lookup resolves 'constructor'/'__proto__' through
  // Object.prototype, so Ctrl+Constructor+M used to validate as
  // a real shortcut and normalize to the corrupt '+Ctrl+M'.
  function dict(obj) {
    return Object.assign(Object.create(null), obj);
  }
  var MODIFIER_ALIASES = dict({
    ctrl: 'ctrl', control: 'ctrl',
    alt: 'alt', option: 'alt',
    shift: 'shift',
    super: 'super', win: 'super', windows: 'super', meta: 'super',
    cmd: 'super', command: 'super'
  });
  var MODIFIER_ORDER = ['ctrl', 'alt', 'shift', 'super'];
  // Key names global-hotkey 0.8.0's parser accepts, in canonical
  // form (verified against the locked crate source, round 3).
  // Anything else as the final token is 'unknownkey', never
  // silently passed on: ContextMenu and F25-F35 have no global-
  // hotkey Code and are refused here exactly as Rust refuses them.
  var NAMED_KEYS = Object.create(null);
  ('space enter tab escape backspace delete insert home end pageup '
    + 'pagedown arrowup arrowdown arrowleft arrowright minus equal '
    + 'bracketleft bracketright semicolon quote comma period slash '
    + 'backslash backquote capslock numlock scrolllock printscreen '
    + 'pause numpadadd numpadsubtract numpadmultiply numpaddivide '
    + 'numpaddecimal numpadenter numpadequal volumeup volumedown '
    + 'volumemute mediaplaypause mediaplay mediapause mediatracknext '
    + 'mediatrackprevious mediastop').split(' ')
    .forEach(function (k) { NAMED_KEYS[k] = k; });
  // Aliases collapse to the canonical key. Return/Del/Ins/PgUp/
  // PgDn/MediaNext/MediaPrevious are NOT global-hotkey names:
  // they validate only because normalizeShortcut rewrites them to
  // Enter/Delete/Insert/PageUp/PageDown/MediaTrackNext/
  // MediaTrackPrevious before anything reaches Rust.
  var KEY_ALIASES = dict({
    return: 'enter', esc: 'escape', del: 'delete', ins: 'insert',
    pgup: 'pageup', pgdn: 'pagedown', up: 'arrowup', down: 'arrowdown',
    left: 'arrowleft', right: 'arrowright',
    medianext: 'mediatracknext', mediaprevious: 'mediatrackprevious',
    mediatrackprev: 'mediatrackprevious',
    audiovolumeup: 'volumeup', audiovolumedown: 'volumedown',
    audiovolumemute: 'volumemute', pausebreak: 'pause',
    numadd: 'numpadadd', numpadplus: 'numpadadd', numplus: 'numpadadd',
    numsubtract: 'numpadsubtract', nummultiply: 'numpadmultiply',
    numdivide: 'numpaddivide', numdecimal: 'numpaddecimal',
    numenter: 'numpadenter', numequal: 'numpadequal',
    '-': 'minus', '=': 'equal', '[': 'bracketleft', ']': 'bracketright',
    ';': 'semicolon', "'": 'quote', ',': 'comma', '.': 'period',
    '/': 'slash', '\\': 'backslash', '`': 'backquote'
  });
  function canonicalKey(token) {
    var m = /^key([a-z])$/.exec(token) || /^digit([0-9])$/.exec(token);
    if (m) return m[1];
    if (/^[a-z0-9]$/.test(token)) return token;
    m = /^f([0-9]{1,2})$/.exec(token);
    // Round 20: F01..F09 collapse to f1..f9 — global-hotkey
    // matches F1..F24 literally and refuses F01, so sending the
    // zero-padded form broke JS<->Rust parity (and slipped past
    // the Ctrl+Alt+F1..F12 dangerous rule below). F0/F00 and
    // F25+ stay unknownkey, exactly as before.
    if (m && Number(m[1]) >= 1 && Number(m[1]) <= 24) {
      return 'f' + Number(m[1]);
    }
    if (/^numpad[0-9]$/.test(token)) return token;
    m = /^num([0-9])$/.exec(token); // Num0..Num9: global-hotkey aliases
    if (m) return 'numpad' + m[1];
    return KEY_ALIASES[token] || NAMED_KEYS[token] || null;
  }
  // Canonical key -> the exact name global-hotkey parses.
  var KEY_RUST_NAMES = dict({
    space: 'Space', enter: 'Enter', tab: 'Tab', escape: 'Escape',
    backspace: 'Backspace', delete: 'Delete', insert: 'Insert',
    home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown',
    arrowup: 'ArrowUp', arrowdown: 'ArrowDown', arrowleft: 'ArrowLeft',
    arrowright: 'ArrowRight', minus: 'Minus', equal: 'Equal',
    bracketleft: 'BracketLeft', bracketright: 'BracketRight',
    semicolon: 'Semicolon', quote: 'Quote', comma: 'Comma',
    period: 'Period', slash: 'Slash', backslash: 'Backslash',
    backquote: 'Backquote', capslock: 'CapsLock', numlock: 'NumLock',
    scrolllock: 'ScrollLock', printscreen: 'PrintScreen', pause: 'Pause',
    numpadadd: 'NumpadAdd', numpadsubtract: 'NumpadSubtract',
    numpadmultiply: 'NumpadMultiply', numpaddivide: 'NumpadDivide',
    numpaddecimal: 'NumpadDecimal', numpadenter: 'NumpadEnter',
    numpadequal: 'NumpadEqual', volumeup: 'VolumeUp',
    volumedown: 'VolumeDown', volumemute: 'VolumeMute',
    mediaplaypause: 'MediaPlayPause', mediaplay: 'MediaPlay',
    mediapause: 'MediaPause', mediatracknext: 'MediaTrackNext',
    mediatrackprevious: 'MediaTrackPrevious', mediastop: 'MediaStop'
  });
  // Parse to {mods:[canonical...], key} or {error: code}; null when
  // the field is empty (disabled on purpose).
  function parseShortcut(raw, opts) {
    if (typeof raw !== 'string') return null;
    // lib.rs validate_shortcut order (round 34):
    // decode_shortcut Rust-trims the edges, empty is
    // disabled, then the 64-BYTE cap, then any unsafe
    // display char (control/bidi, FEFF/NEL inside
    // included) refuses — JS trim used to launder a
    // FEFF edge into a valid shortcut Rust refuses and
    // refuse a NEL edge Rust accepts. Part edges keep
    // JS trim: the only chars where the sets differ
    // are FEFF/NEL, already refused above when internal.
    var trimmed = rustTrim(raw);
    if (!trimmed) return null;
    if (utf8ByteLength(trimmed) > 64) return { error: 'invalid' };
    if (hasUnsafeDisplayChars(trimmed)) return { error: 'invalid' };
    var parts = trimmed.toLowerCase().split('+')
      .map(function (p) { return p.trim(); });
    if (parts.some(function (p) { return !p; })) return { error: 'invalid' };
    var mac = !!(opts && opts.mac);
    var mods = [];
    var cmdOrCtrl = false;
    var explicitCtrlOrSuper = false;
    for (var i = 0; i < parts.length - 1; i++) {
      var p = parts[i];
      var isCmdOrCtrl = p === 'cmdorctrl' || p === 'commandorcontrol'
        || p === 'cmdorcontrol' || p === 'commandorctrl';
      if (isCmdOrCtrl) cmdOrCtrl = true;
      // Round-10 small 4: CmdOrCtrl already IS Ctrl on
      // Windows/Linux and Super on macOS, so an explicit
      // Ctrl/Super beside it duplicates on one platform
      // (CmdOrCtrl+Ctrl+M -> Ctrl+Ctrl+M off macOS,
      // CmdOrCtrl+Super+M -> Super+Super+M on macOS) and
      // Rust/global-hotkey may refuse the whole shortcut
      // there. Refuse the combination here, on every
      // platform, instead of normalizing it into a duplicate
      // or silently dropping a modifier the user typed.
      if (!isCmdOrCtrl && (MODIFIER_ALIASES[p] === 'ctrl'
          || MODIFIER_ALIASES[p] === 'super')) {
        explicitCtrlOrSuper = true;
      }
      var mod = isCmdOrCtrl
        ? (mac ? 'super' : 'ctrl') : MODIFIER_ALIASES[p];
      if (!mod) return { error: 'invalid' };
      if (mods.indexOf(mod) < 0) mods.push(mod);
    }
    if (cmdOrCtrl && explicitCtrlOrSuper) return { error: 'invalid' };
    var last = parts[parts.length - 1];
    if (MODIFIER_ALIASES[last] || last === 'cmdorctrl'
        || last === 'commandorcontrol') return { error: 'invalid' };
    var key = canonicalKey(last);
    if (!key) return { error: 'unknownkey' };
    mods.sort(function (a, b) {
      return MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b);
    });
    return { mods: mods, key: key, cmdOrCtrl: cmdOrCtrl };
  }
  // Rewrite a shortcut to the exact text global-hotkey accepts:
  // Win/Windows/Meta -> Super, Return -> Enter, Del -> Delete,
  // Ins -> Insert, PgUp/PgDn -> PageUp/PageDown, MediaNext ->
  // MediaTrackNext, Num0 -> Numpad0, F01 -> F1, Option -> Alt,
  // punctuation -> named keys. CmdOrCtrl stays CmdOrCtrl (its
  // meaning is platform-dependent; flattening it would change
  // a backup moved between macOS and Windows). '' = disabled,
  // null = unparseable (ContextMenu, F25-F35, unknown names):
  // never sent to Rust.
  function normalizeShortcutText(raw, opts) {
    var parsed = parseShortcut(raw, opts);
    if (!parsed) return '';
    if (parsed.error) return null;
    var mac = !!(opts && opts.mac);
    var names = dict({ ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', super: 'Super' });
    var out = [];
    if (parsed.cmdOrCtrl) out.push('CmdOrCtrl');
    parsed.mods.forEach(function (m) {
      if (parsed.cmdOrCtrl && m === (mac ? 'super' : 'ctrl')) return;
      out.push(names[m]);
    });
    var key = parsed.key;
    out.push(KEY_RUST_NAMES[key]
      || (/^numpad[0-9]$/.test(key) ? 'Numpad' + key.slice(6)
        : /^[a-z]$/.test(key) ? key.toUpperCase()
        : key.toUpperCase())); // digits and F1..F24
    return out.join('+');
  }
  function canonicalShortcut(raw, opts) {
    var parsed = parseShortcut(raw, opts);
    if (!parsed) return '';
    if (parsed.error) {
      // Unparseable input keeps a stable textual form so duplicate
      // comparison never treats two different bad strings as equal
      // to a good one. Edges trim with the whitespace set JS
      // and Rust SHARE (round 34): JS trim alone would launder
      // a FEFF-edged bad string into the good canonical form,
      // Rust trim alone a NEL-edged one; neither char trims here.
      var sharedTrim = function (text) {
        return text.replace(
          /^[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g,
          '');
      };
      return sharedTrim(String(raw)).toLowerCase().split('+')
        .map(sharedTrim).filter(Boolean).join('+');
    }
    return parsed.mods.concat(parsed.key).join('+');
  }
  // Editing/app essentials (Rust ESSENTIAL list plus Ctrl+O, which
  // the frontend has always refused): refused with Ctrl OR Super
  // and no Alt, exactly as Rust validate_shortcut refuses them —
  // Ctrl+Super+C included.
  var CTRL_ONLY_DANGEROUS = dict({ c: 1, v: 1, x: 1, z: 1, y: 1, a: 1,
    s: 1, p: 1, q: 1, w: 1, t: 1, n: 1, o: 1, f: 1, r: 1 });
  function validateShortcut(raw, opts) {
    var parsed = parseShortcut(raw, opts);
    if (!parsed) return null; // disabled on purpose
    if (parsed.error) return parsed.error;
    var has = function (m) { return parsed.mods.indexOf(m) >= 0; };
    var ctrl = has('ctrl'), alt = has('alt'), sup = has('super');
    // A real modifier is required: bare keys and Shift+key are typing.
    if (!ctrl && !alt && !sup) return 'dangerous';
    // Super alone belongs to the OS (Win+E, Win+L, Cmd+Q, Cmd+Tab…).
    if (sup && !ctrl && !alt) return 'dangerous';
    if ((ctrl || sup) && !alt && CTRL_ONLY_DANGEROUS[parsed.key]) {
      return 'dangerous';
    }
    if (alt && !ctrl && !sup
        && (parsed.key === 'f4' || parsed.key === 'tab'
          || parsed.key === 'space')) return 'dangerous';
    var canon = parsed.mods.concat(parsed.key).join('+');
    if (canon === 'ctrl+alt+delete' || canon === 'ctrl+shift+escape') {
      return 'dangerous';
    }
    // OS escape hatch / virtual-desktop combos, exactly as Rust
    // validate_shortcut refuses them (round 3): Cmd/Super+Alt+Esc
    // is macOS Force Quit (any extra Ctrl/Shift included), and
    // Ctrl+Super+D/F/arrows are the Windows virtual-desktop and
    // find-computers shortcuts (Alt/Shift do not rescue them).
    if (sup && alt && parsed.key === 'escape') return 'dangerous';
    if (sup && ctrl && ['d', 'f', 'arrowleft', 'arrowright',
        'arrowup', 'arrowdown'].indexOf(parsed.key) >= 0) {
      return 'dangerous';
    }
    // Remaining OS/app combos (round-5 small, round-6 small),
    // on the parsed form so aliases collapse first (Ctrl+Esc,
    // Ctrl+Digit0, Ctrl+Alt+KeyL, Ctrl+NumAdd...):
    // - Ctrl+Tab in every variant: tab switching everywhere,
    //   and Ctrl+Alt+Tab is the Windows task switcher.
    // - Ctrl+Escape (Start menu) / Alt+Escape (window cycling),
    //   Shift variants included; Ctrl+Alt+Escape stays allowed
    //   (neither OS combo), Super+Alt+Escape is refused above,
    //   and Ctrl+Super+Escape (round 6) is refused here.
    // - Ctrl+Equal/Minus/0 and the numpad twins
    //   NumpadAdd/NumpadSubtract/Numpad0 (round 6): zoom
    //   in/out/reset.
    // - Ctrl+Alt+L/T/F1..F12: screen lock, terminal, and the
    //   Linux virtual-console switch; Ctrl+Alt+Backspace is
    //   the X11 Zap session-kill gesture (round 14).
    if (ctrl && parsed.key === 'tab') return 'dangerous';
    if (sup && ctrl && parsed.key === 'escape') return 'dangerous';
    if (!sup && parsed.key === 'escape' && ctrl !== alt) {
      return 'dangerous';
    }
    if (ctrl && !alt && !sup
        && (parsed.key === 'equal' || parsed.key === 'minus'
          || parsed.key === '0' || parsed.key === 'numpadadd'
          || parsed.key === 'numpadsubtract'
          || parsed.key === 'numpad0')) return 'dangerous';
    if (ctrl && alt && !sup
        && (parsed.key === 'l' || parsed.key === 't'
          || parsed.key === 'backspace'
          || /^f([1-9]|1[0-2])$/.test(parsed.key))) {
      return 'dangerous';
    }
    return null;
  }
  function validateShortcuts(toggle, stop, opts) {
    var a = validateShortcut(toggle, opts);
    if (a) return a;
    var b = validateShortcut(stop, opts);
    if (b) return b;
    var ca = canonicalShortcut(toggle, opts);
    var cb = canonicalShortcut(stop, opts);
    if (ca && cb && ca === cb) return 'duplicate';
    return null;
  }

  // Debounce with flush: rapid saves coalesce, flush() runs the
  // pending call immediately (window blur/close) so nothing is lost.
  // Timers injectable for tests.
  function debounce(fn, wait, timers) {
    // Wrap the natives: extracted setTimeout/clearTimeout called
    // as methods of a plain object throw "Illegal invocation" in
    // WebView2/Chrome (Ahmed's device, 23 Dec 2026 — every
    // debounced settings save died before reaching Rust). Node
    // tolerates the extraction, which is why tests stayed green.
    var t = timers || {
      set: function (fn, ms) { return setTimeout(fn, ms); },
      clear: function (id) { clearTimeout(id); }
    };
    var id = null, pendingArgs = null;
    function run() {
      id = null;
      var args = pendingArgs; pendingArgs = null;
      if (args) return fn.apply(null, args);
      return undefined;
    }
    var debounced = function () {
      pendingArgs = Array.prototype.slice.call(arguments);
      if (id !== null) t.clear(id);
      id = t.set(run, wait);
    };
    // Returns whatever fn returned (a save promise in the app) so
    // export/import can await the flushed save instead of racing it.
    debounced.flush = function () {
      if (id !== null) { t.clear(id); return run(); }
      return undefined;
    };
    debounced.pending = function () { return id !== null; };
    return debounced;
  }

  // Backup envelope (mirror of cache.rs parse_backup/make_backup
  // and lib.rs build_export_backup/import_settings). The
  // settings object is normalized first, so junk fields never
  // enter the file; the place rides as the Rust export shape —
  // an envelope `location` identity plus a complete
  // `settings.saved_location` when coordinates are known —
  // because location_label/coordinates inside settings are
  // not Settings fields and import ignores them (round 33).
  function splitCityLabel(label) {
    if (typeof label !== 'string') return null;
    var parts = label.split(/\u060c |, /);
    if (parts.length !== 2) return null;
    var identity = parseLocationIdentity(
      { kind: 'city', city: parts[0], country: parts[1] });
    return identity;
  }
  function makeBackup(settings) {
    var normalized = normalizeSettings(settings || {});
    var backup = { app: 'meeqat', version: 1, settings: normalized };
    var label = normalized.location_label;
    var identity = null;
    if (normalized.latitude !== null && normalized.longitude !== null) {
      identity = (normalized.location_kind === 'city'
        && splitCityLabel(label)) || { kind: 'coords',
          latitude: normalized.latitude,
          longitude: normalized.longitude };
      normalized.saved_location = {
        name: label || 'موقعي الحالي', location: identity,
        latitude: normalized.latitude,
        longitude: normalized.longitude,
        timezone: normalized.timezone || '',
        timezone_provisional: !normalized.timezone
      };
    } else {
      identity = splitCityLabel(label);
      if (identity) {
        // City identity without coordinates (incl. a
        // placeholder pair normalizeSettings just dropped):
        // export the durable identity-only saved_location
        // too, so the timezone survives the round trip and
        // an offline import keeps this city instead of
        // falling back to the Benha default. The fake pair
        // itself never enters the file.
        normalized.saved_location = {
          name: label, location: identity,
          latitude: null, longitude: null,
          timezone: normalized.timezone || '',
          timezone_provisional: !normalized.timezone
        };
      }
    }
    if (identity) backup.location = identity;
    return JSON.stringify(backup);
  }
  // Mirror of cache::MAX_BACKUP_BYTES (1 MB). Rust measures bytes;
  // a JS string length is UTF-16 code units, so multi-byte text
  // (Arabic tracking labels etc.) is measured with TextEncoder
  // when it could possibly cross the cap.
  var MAX_BACKUP_BYTES = 1000000;
  // Round 34 rare family: serde_json (locked 1.0.157, no
  // unbounded_depth feature) refuses deep nesting in the
  // parser itself — remaining_depth starts at 128 and
  // each container decrements it before its children,
  // erroring at 0, so 127 nested containers parse and
  // the 128th is "recursion limit exceeded"
  // (invalid_backup in cache.rs parse_backup, which
  // parses a Value first). JSON.parse accepts far
  // deeper, and the floatIntegerFields walk below used
  // to accept to ~5000 and throw an uncaught RangeError
  // at ~6000. Scan the raw text first (string-aware, so
  // brackets in string values never count) and refuse
  // past the same limit; a legitimate backup nests ~4
  // deep however large its tracking map is.
  function jsonNestingTooDeep(raw) {
    var depth = 0, inString = false;
    for (var i = 0; i < raw.length; i++) {
      var c = raw[i];
      if (inString) {
        if (c === '\\') i++;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === '{' || c === '[') {
        depth++;
        if (depth > 127) return true;
      } else if (c === '}' || c === ']') depth--;
    }
    return false;
  }
  // Round 33 small 1: serde_json keeps 5.0 a float, so
  // as_i64/as_u64 refuse it for the integer fields
  // (version, calc_method, asr_school, hijri_adjust,
  // offsets.*) — but JSON.parse collapses 5.0 to 5. Scan
  // the raw text's number lexemes at those paths (last
  // duplicate wins, as in JSON.parse) so a float lexeme,
  // or an integer outside i64 range, reads exactly as
  // Rust reads it. Object input has no lexemes left:
  // there 5.0 is already 5, the documented remainder.
  function floatIntegerFields(raw) {
    var found = Object.create(null);
    var i = 0, n = raw.length;
    var isIntegerPath = function (path) {
      if (path.length === 1) return path[0] === 'version';
      if (path.length === 2 && path[0] === 'settings') {
        return path[1] === 'calc_method' || path[1] === 'asr_school'
          || path[1] === 'hijri_adjust';
      }
      return path.length === 3 && path[0] === 'settings'
        && path[1] === 'offsets';
    };
    var isFloatLexeme = function (lexeme) {
      if (/[.eE]/.test(lexeme)) return true;
      try {
        var value = BigInt(lexeme);
        return value > 9223372036854775807n
          || value < -9223372036854775808n;
      } catch (e) { return false; }
    };
    var skipWs = function () {
      while (i < n && ' \t\n\r'.indexOf(raw[i]) >= 0) i++;
    };
    var parseString = function () {
      var start = i;
      i++;
      while (i < n) {
        if (raw[i] === '\\') i += 2;
        else if (raw[i] === '"') { i++; break; }
        else i++;
      }
      try { return JSON.parse(raw.slice(start, i)); }
      catch (e) { return ''; }
    };
    var walk = function (path) {
      skipWs();
      var c = raw[i];
      if (c === '{') {
        i++; skipWs();
        if (raw[i] === '}') { i++; return; }
        while (i < n) {
          skipWs();
          var key = parseString();
          skipWs(); i++; // colon
          walk(path.concat(key));
          skipWs();
          if (raw[i] === ',') { i++; continue; }
          if (raw[i] === '}') { i++; break; }
          break;
        }
      } else if (c === '[') {
        i++; skipWs();
        if (raw[i] === ']') { i++; return; }
        var index = 0;
        while (i < n) {
          walk(path.concat(String(index++)));
          skipWs();
          if (raw[i] === ',') { i++; continue; }
          if (raw[i] === ']') { i++; break; }
          break;
        }
      } else if (c === '"') {
        parseString();
      } else if (c === 't') i += 4;
      else if (c === 'f') i += 5;
      else if (c === 'n') i += 4;
      else {
        var start = i;
        while (i < n && '-+0123456789.eE'.indexOf(raw[i]) >= 0) i++;
        if (isIntegerPath(path)) {
          found[path.join('\u0000')] = isFloatLexeme(raw.slice(start, i));
        }
      }
    };
    walk([]);
    return found;
  }
  // serde_json refuses a lone surrogate anywhere in the
  // document; JSON.parse keeps it. Scan the parsed value
  // (keys included) so the backup refuses whole, as Rust.
  // The same scan bounds container depth at serde_json's
  // 127 (round 34): the raw-text path is pre-scanned by
  // jsonNestingTooDeep, and an already-parsed object
  // input (no lexemes, the documented remainder) gets
  // the same refusal here instead of unbounded walking
  // — a cyclic object refuses rather than hanging.
  function hasLoneSurrogateDeep(value) {
    var stack = [[value, 1]];
    while (stack.length) {
      var entry = stack.pop();
      var current = entry[0], depth = entry[1];
      if (typeof current === 'string') {
        if (hasLoneSurrogate(current)) return true;
      } else if (current && typeof current === 'object') {
        if (depth > 127) return true;
        Object.keys(current).forEach(function (key) {
          stack.push([key, depth], [current[key], depth + 1]);
        });
      }
    }
    return false;
  }
  function parseBackup(raw) {
    if (typeof raw === 'string') {
      if (raw.length > MAX_BACKUP_BYTES) return null;
      if (raw.length > MAX_BACKUP_BYTES / 4
          && typeof TextEncoder !== 'undefined'
          && new TextEncoder().encode(raw).length > MAX_BACKUP_BYTES) {
        return null;
      }
      // Past serde_json's nesting limit the backup
      // refuses whole (round 34, see jsonNestingTooDeep)
      // — never an uncaught RangeError out of here.
      if (jsonNestingTooDeep(raw)) return null;
    }
    var v;
    try { v = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return null; }
    // Round-10 small 5: same strictness as Rust parse_backup —
    // settings must be a plain object (an array is refused,
    // not normalized into defaults) and an overlong shortcut
    // is refused outright instead of silently reverting to
    // the default shortcut on import.
    if (!v || typeof v !== 'object' || Array.isArray(v)
        || v.app !== 'meeqat' || v.version !== 1
        || !v.settings || typeof v.settings !== 'object'
        || Array.isArray(v.settings)) return null;
    if (hasLoneSurrogateDeep(v)) return null;
    var floatFields = typeof raw === 'string'
      ? floatIntegerFields(raw) : Object.create(null);
    // version: 1.0 is not version 1 (as_u64 refuses it).
    if (floatFields.version) return null;
    var shortcutKeys = ['shortcut_toggle', 'shortcut_stop'];
    for (var i = 0; i < shortcutKeys.length; i++) {
      // Own key only (round 32 small 1): an inherited
      // value is dropped by normalization, so it must not
      // refuse the backup here either.
      var shortcut = present(v.settings, shortcutKeys[i])
        ? v.settings[shortcutKeys[i]] : undefined;
      // Rust measures trimmed BYTES (trim().len()); a multi-byte
      // shortcut over 64 bytes is refused there, so measure bytes
      // here too, not UTF-16 code units (round 11 mirror).
      // The trim is Rust's (round 34): FEFF edges count
      // toward the 64, NEL edges trim away.
      if (typeof shortcut === 'string'
          && utf8ByteLength(rustTrim(shortcut)) > 64) {
        return null;
      }
    }
    // Round 33 small 1: location resolution mirrors lib.rs
    // import_settings + cache.rs parse_saved_location. A
    // present-but-malformed envelope location is an
    // explicit refusal (invalid_backup_location; null
    // here), never silently no-location. The envelope
    // beats saved_location (location.or_else(saved)); a
    // saved record only supplies coordinates/timezone/name
    // for the envelope place when it is the same identity,
    // and an incomplete/invalid saved record drops whole.
    // settings.location and location_label/coordinates/
    // timezone inside settings are not Settings fields in
    // Rust and are ignored. The copy is null-prototype
    // (round 32 small 1) so a "__proto__" entry stays inert.
    var envelope = null;
    if (present(v, 'location') && v.location !== null) {
      envelope = parseLocationIdentity(v.location);
      if (!envelope) return null;
    }
    var saved = present(v.settings, 'saved_location')
      ? parseSavedLocation(v.settings.saved_location) : null;
    var merged = ownObject(v.settings);
    ['location', 'saved_location', 'location_label', 'label',
      'name', 'city', 'country', 'latitude', 'longitude',
      'lat', 'lng', 'lon', 'timezone', 'location_kind', 'kind'
    ].forEach(function (key) { delete merged[key]; });
    var resolved = { latitude: null, longitude: null,
      timezone: null, location_label: null, location_kind: null };
    if (envelope) {
      resolved.location_kind = envelope.kind;
      resolved.location_label = locationIdentityLabel(envelope);
      if (envelope.kind === 'coords') {
        resolved.latitude = envelope.latitude;
        resolved.longitude = envelope.longitude;
      }
      if (saved && sameLocationIdentity(saved.location, envelope)) {
        resolved.latitude = saved.latitude;
        resolved.longitude = saved.longitude;
        resolved.timezone = saved.timezone;
        resolved.location_label = saved.name;
      }
    } else if (saved) {
      resolved.latitude = saved.latitude;
      resolved.longitude = saved.longitude;
      resolved.timezone = saved.timezone;
      resolved.location_label = saved.name;
      resolved.location_kind = saved.location.kind;
    }
    Object.assign(merged, resolved);
    // Float lexemes at integer fields read as absent
    // (the Rust default), exactly as as_i64/as_u64 see them.
    ['calc_method', 'asr_school', 'hijri_adjust'].forEach(function (key) {
      if (floatFields['settings\u0000' + key]) merged[key] = null;
    });
    var floatOffsets = OFFSET_KEYS.filter(function (key) {
      return floatFields['settings\u0000offsets\u0000' + key];
    });
    if (floatOffsets.length) {
      merged.offsets = ownObject(merged.offsets);
      floatOffsets.forEach(function (key) { merged.offsets[key] = null; });
    }
    return normalizeSettings(merged);
  }

  // What an import would replace — mirror of Rust import_summary's
  // field set (autostart/tray/shortcuts/location+coordinates/scale/
  // language/tracking/adhan+notifications/offsets/method+school+
  // high-lat/theme+font+hijri/monitor/ramadan+dst/update-check/
  // dedupe keys), shown for confirmation before anything applies.
  function backupSummary(normalized) {
    // Own properties only (round 32 small 1): the summary
    // must show what Rust would import, never a value
    // inherited through a "__proto__" entry.
    var s = ownObject(normalized);
    // Same round-12 safe parsing as normalizeSettings: the
    // summary is shown for confirmation, so a wrong-typed
    // value must read as the safe side here too, never as
    // the feature being on.
    var prayers = normalizePrayers(s.adhan_prayers);
    // The summary is what the user confirms: a placeholder
    // pair on anything but a proven coords identity reads
    // as no coordinates here too, even off an unnormalized
    // input, so the confirmation never shows the fake
    // position as the place being imported.
    var summaryLat = typeof s.latitude === 'number' ? s.latitude : null;
    var summaryLng = typeof s.longitude === 'number' ? s.longitude : null;
    if (s.location_kind !== 'coords'
        && isPlaceholderCoords(summaryLat, summaryLng)) {
      summaryLat = null;
      summaryLng = null;
    }
    return {
      autostart: defaultTrue(s, 'autostart'),
      tray_visible: defaultTrue(s, 'tray_visible'),
      // Round 33 small 1: the summary never shows unsafe
      // shortcut/dedupe text, even off an unnormalized input.
      // The trim is Rust's (round 34, lib.rs import_summary
      // via decode_shortcut): FEFF-edged reads disabled,
      // NEL-edged shows the real shortcut.
      shortcut_toggle: typeof s.shortcut_toggle === 'string'
        && !hasUnsafeDisplayChars(rustTrim(s.shortcut_toggle))
        ? rustTrim(s.shortcut_toggle) : '',
      shortcut_stop: typeof s.shortcut_stop === 'string'
        && !hasUnsafeDisplayChars(rustTrim(s.shortcut_stop))
        ? rustTrim(s.shortcut_stop) : '',
      language: s.language || 'ar',
      location_label: s.location_label || null,
      location_kind: s.location_kind || null,
      latitude: summaryLat,
      longitude: summaryLng,
      timezone: validTimezone(s.timezone) ? s.timezone : null,
      scale: typeof s.scale === 'number' ? s.scale : 1,
      tracking_enabled: s.tracking_enabled === true,
      // Count only days Rust would keep (round 32 small 1).
      tracking_days: Object.keys(normalizeTracking(s.tracking)).length,
      adhan_enabled: defaultTrue(s, 'adhan_enabled'),
      adhan_prayers: ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha']
        .filter(function (k) { return prayers[k] === true; }),
      muezzin: s.muezzin || 'default',
      adhan_volume: normalizeVolume(s),
      prayer_notification_enabled: defaultTrue(s, 'prayer_notification_enabled'),
      reminder_enabled: s.reminder_enabled === true,
      offsets: normalizeOffsets(s.offsets),
      calc_method: Number.isInteger(s.calc_method)
        && METHOD_IDS.indexOf(s.calc_method) >= 0 ? s.calc_method : null,
      asr_school: Number.isInteger(s.asr_school) && s.asr_school === 1 ? 1 : 0,
      high_lat_rule: s.high_lat_rule || 'angle',
      theme: normalizeTheme(s.theme),
      settings_theme: normalizeTheme(s.settings_theme, normalizeTheme(s.theme)),
      font_scale: typeof s.font_scale === 'number' ? s.font_scale : 1,
      hijri_adjust: Number.isInteger(s.hijri_adjust)
        && (s.hijri_adjust === 1 || s.hijri_adjust === -1)
        ? s.hijri_adjust : 0,
      monitor_name: normalizeMonitorName(s.monitor_name),
      ramadan_mode: s.ramadan_mode || 'auto',
      ramadan_reminder: s.ramadan_reminder === true,
      dst_mode: s.dst_mode || 'auto',
      update_auto_check: defaultTrue(s, 'update_auto_check'),
      reminder_last: normalizeDedupeKey(s.reminder_last),
      adhan_last: normalizeDedupeKey(s.adhan_last),
      prayer_notification_last:
        normalizeDedupeKey(s.prayer_notification_last)
    };
  }

  // hasVisibleContent / trimLabelEdges are exported for
  // settings-app.js (round 27 small 1): the city-search
  // gate and the sentLocation derivation must apply the
  // exact same visible-content rule, not a copy of it.
  var api = { normalizeSettings: normalizeSettings,
    hasVisibleContent: hasVisibleContent,
    trimLabelEdges: trimLabelEdges,
    isPlaceholderCoords: isPlaceholderCoords,
    makeBackup: makeBackup, parseBackup: parseBackup,
    backupSummary: backupSummary, MAX_BACKUP_BYTES: MAX_BACKUP_BYTES,
    validateShortcut: validateShortcut,
    validateShortcuts: validateShortcuts,
    canonicalShortcut: canonicalShortcut,
    normalizeShortcutText: normalizeShortcutText,
    debounce: debounce };
  global.MeeqatSettings = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
