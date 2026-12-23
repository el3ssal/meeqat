//! Cache + settings persistence in the app data dir.
//! Writes are atomic (write temp file in same dir, fsync, rename).
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

/// Hard bounds so a corrupt/hostile local file (or a runaway writer)
/// can never grow state without limit. A normal cache holds two
/// months (~62 days); a merged partial cache keeps at most ~3 months.
pub const MAX_CACHE_DAYS: usize = 124;
pub const MAX_MERGED_CACHE_DAYS: usize = 93;
pub const MAX_CACHE_FILE_BYTES: u64 = 256_000;
pub const MAX_SETTINGS_FILE_BYTES: u64 = 4_000_000;
pub const MAX_BACKUP_BYTES: usize = 1_000_000;
/// ~10 years of self-tracking; oldest days are pruned beyond this.
pub const MAX_TRACKING_DAYS: usize = 3_660;
pub const MAX_MONITOR_NAME_CHARS: usize = 128;

/// Error codes `Cache::partial_error` may carry (same taxonomy as
/// `aladhan::fetch_cache` errors). Anything else invalidates a cache.
pub const PARTIAL_ERROR_CODES: &[&str] = &[
    "offline",
    "timeout",
    "dns_error",
    "tls_error",
    "network_error",
    "not_found",
    "bad_request",
    "rate_limited",
    "server_error",
    "bad_response",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DayTimes {
    pub fajr: String,
    pub sunrise: String,
    pub dhuhr: String,
    pub asr: String,
    pub maghrib: String,
    pub isha: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Location {
    City { city: String, country: String },
    Coords { latitude: f64, longitude: f64 },
}

/// Bidi/format controls that must never ride in a display string
/// (audit round 4, item 10): a shared backup could otherwise
/// reorder or fake lines in the import-confirmation summary
/// (U+202E et al.) or invisibly alter a name. ZWJ/ZWNJ are NOT
/// included: they are legitimate in Arabic/Persian/Urdu names.
pub fn is_bidi_format_control(c: char) -> bool {
    matches!(
        c,
        '\u{061C}' // Arabic letter mark
            | '\u{200E}' | '\u{200F}' // LRM / RLM
            | '\u{202A}'..='\u{202E}' // embeddings, overrides, PDF
            | '\u{2066}'..='\u{2069}' // isolates + PDI
            | '\u{2060}' // word joiner
            | '\u{FEFF}' // BOM / zero-width no-break space
    )
}

/// True when `s` carries a control character (incl. CR/LF, so it
/// can never inject a line into a dialog/summary) or a bidi/format
/// control (see above).
pub fn has_unsafe_display_chars(s: &str) -> bool {
    s.chars()
        .any(|c| c.is_control() || is_bidi_format_control(c))
}

/// JS `\s` / `String.prototype.trim` whitespace set, which is NOT
/// Rust's: JS trims U+FEFF but not U+0085; Rust trims U+0085 but
/// not U+FEFF (audit round 4, simple mirror item). Every place
/// that mirrors a JS trim/collapse (clock parser, country
/// normalization, city identity) uses this set so both sides
/// accept exactly the same strings.
pub fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{000B}' | '\u{000C}' | '\r' | ' ' | '\u{00A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

/// JS `s.trim().replace(/\s+/g, ' ')`: trim, then collapse every
/// internal whitespace run to one ASCII space.
pub fn js_collapse_spaces(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_run = false;
    for c in js_trim(s).chars() {
        if is_js_whitespace(c) {
            if !in_run {
                out.push(' ');
                in_run = true;
            }
        } else {
            out.push(c);
            in_run = false;
        }
    }
    out
}

/// The ONE monitor-name normalization (round 9, simple
/// item 6): whitespace collapsed (JS rules), bounded, no
/// unsafe display chars; None means "automatic". Settings
/// clean() and lib.rs's display names / set_monitor all use
/// this, so the name shown, the name saved and the name
/// matched at startup are the same string — previously the
/// display kept the raw OS name (double spaces, >128 chars)
/// while clean() stored a different name or None, silently
/// losing the pin at the next launch.
pub fn clean_monitor_name(name: &str) -> Option<String> {
    let name = js_collapse_spaces(name);
    (!name.is_empty()
        && name.chars().count() <= MAX_MONITOR_NAME_CHARS
        && !has_unsafe_display_chars(&name))
    .then_some(name)
}

impl Location {
    /// Canonical identity form: city/country whitespace trimmed
    /// and collapsed (JS rules), so " Benha " / "New  York" and
    /// "Benha" / "New York" are the SAME location identity
    /// everywhere (cache merge, saved location, fetch URL)
    /// instead of silently splitting one place into two
    /// (audit round 4, simple item).
    pub fn normalized(&self) -> Location {
        match self {
            Location::City { city, country } => Location::City {
                city: js_collapse_spaces(city),
                country: js_collapse_spaces(country),
            },
            Location::Coords { .. } => self.clone(),
        }
    }
    pub fn label(&self) -> String {
        match self.normalized() {
            // Same identity the cache guard and the fetch
            // check use (round 22, simple item 1), so every
            // display-identical Benha form renders the one
            // canonical label instead of its raw spelling.
            Location::City { city, country } if is_benha_identity(&city, &country) => {
                "بنها، مصر".to_string()
            }
            Location::City { city, country } => format!("{city}، {country}"),
            Location::Coords { .. } => "موقعي الحالي".to_string(),
        }
    }
    pub fn validate(&self) -> Result<(), String> {
        match self {
            Location::City { city, country } => {
                let ok = |s: &str| {
                    let t = js_trim(s);
                    !t.is_empty() && t.chars().count() <= 80 && !has_unsafe_display_chars(t)
                };
                if ok(city) && ok(country) {
                    Ok(())
                } else {
                    Err("invalid_location".into())
                }
            }
            Location::Coords {
                latitude,
                longitude,
            } => {
                if (-90.0..=90.0).contains(latitude) && (-180.0..=180.0).contains(longitude) {
                    Ok(())
                } else {
                    Err("invalid_location".into())
                }
            }
        }
    }
}

/// Aladhan's city endpoints return this exact placeholder pair
/// as meta latitude/longitude for EVERY city (verified live
/// 23 Dec 2026: Benha, Alexandria and Cairo all returned
/// 8.8888888/7.7777777, a point in Nigeria, while the timings
/// themselves were each city's real ones). It is not a
/// position: trusting it poisoned the local engine, which is
/// primary over the cached days, so changing city computed
/// another continent's times (or appeared not to change at
/// all behind the identity guards). City meta coordinates
/// equal to the placeholder are treated as absent everywhere;
/// a Coords identity at exactly this point is the user's own
/// fix and stays legitimate.
pub fn is_placeholder_coords(latitude: f64, longitude: f64) -> bool {
    (latitude - 8.8888888).abs() <= 1e-9 && (longitude - 7.7777777).abs() <= 1e-9
}

/// A location the user explicitly chose, persisted in settings so it
/// survives restarts and applies offline (Ahmed, 23 Dec 2026:
/// «احفظ الإحداثيات وطبّقها فعلًا حتى أوفلاين») — in particular a
/// geolocation fix whose Aladhan sync failed for lack of network.
/// The cache alone cannot hold this: a failed sync writes no cache,
/// and a cache for the OLD location must not masquerade as the new
/// choice.
///
/// Contract for lib.rs:
/// - Save it (via `Store::save_saved_location` or `update_settings`)
///   BEFORE/regardless of the network sync, then apply it locally:
///   `latitude`/`longitude` drive the local engine, `name` is the
///   display label, `location` is the fetch/cache identity.
/// - `timezone_provisional == true` means `timezone` is a best guess
///   (device zone, or empty = unknown, use the device zone) that
///   Aladhan has not confirmed for these coordinates yet; the next
///   successful sync must replace it with the confirmed zone and
///   clear the flag (e.g. `SavedLocation::from_cache`). Never present
///   a provisional zone as confirmed.
/// - `country` (when known) drives the auto calculation method,
///   same as `Cache::country`; `None` until a sync/search supplies it.
/// - A `Coords` location must carry the same coordinates as
///   `latitude`/`longitude` (validated), so fetch identity and the
///   local engine can never disagree about where the user is.
/// - A `City` location may carry NO coordinates
///   (`latitude`/`longitude` both `None`): Aladhan's city
///   endpoints report only placeholder meta coordinates, so
///   an ordinary searched city has no honest position for
///   the local engine. The identity (city + country +
///   confirmed timezone) is still durable here — times come
///   from the cache/sync, and losing or expiring the cache
///   must never revert the place to the Benha default or
///   lose which city to re-fetch. Half a pair is invalid.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SavedLocation {
    /// Display label («موقعي الحالي», or the city label).
    pub name: String,
    /// Fetch/cache identity (city search or raw coordinates).
    pub location: Location,
    /// Coordinates for the local astronomical engine (the
    /// geolocation fix for coords; known meta for a city).
    /// Both `None` = durable city identity without a
    /// position (see the type-level contract).
    #[serde(default)]
    pub latitude: Option<f64>,
    #[serde(default)]
    pub longitude: Option<f64>,
    /// IANA timezone of the location. Empty only while
    /// `timezone_provisional` (unknown offline; use device zone).
    #[serde(default)]
    pub timezone: String,
    /// True until Aladhan confirms `timezone`/`country` for this
    /// location; see the type-level contract above.
    #[serde(default)]
    pub timezone_provisional: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub country: Option<String>,
}

impl SavedLocation {
    /// Validating constructor: trims `name`/`timezone`/`country`,
    /// then applies the full `validate` rules. Prefer this (or
    /// `from_coords`/`from_cache`) over a struct literal so an
    /// invalid value is rejected at construction, not silently
    /// dropped later by `Settings::clean`.
    pub fn new(
        name: String,
        location: Location,
        latitude: Option<f64>,
        longitude: Option<f64>,
        timezone: String,
        timezone_provisional: bool,
        country: Option<String>,
    ) -> Result<Self, String> {
        // Reject control/bidi in the RAW strings before
        // whitespace collapsing could launder a newline into a
        // space (item 10): sanitizing a forged summary line
        // into a weird-but-safe name is worse than refusing it.
        // Tab is the one control collapsing legitimately eats.
        let raw_unsafe = |s: &str| {
            s.chars()
                .any(|c| (c.is_control() && c != '\t') || is_bidi_format_control(c))
        };
        let location_unsafe = match &location {
            Location::City { city, country } => raw_unsafe(city) || raw_unsafe(country),
            Location::Coords { .. } => false,
        };
        if raw_unsafe(&name) || location_unsafe || country.as_deref().is_some_and(raw_unsafe) {
            return Err("invalid_saved_location".into());
        }
        let saved = Self {
            name: js_collapse_spaces(&name),
            location: location.normalized(),
            latitude,
            longitude,
            timezone: timezone.trim().to_string(),
            timezone_provisional,
            country: country
                .map(|c| js_collapse_spaces(&c))
                .filter(|c| !c.is_empty()),
        };
        saved.validate()?;
        Ok(saved)
    }

    /// A geolocation fix («موقعي الحالي»). Pass the device timezone
    /// with `timezone_provisional = true` when saving offline before
    /// Aladhan confirms the zone for these coordinates.
    pub fn from_coords(
        latitude: f64,
        longitude: f64,
        timezone: String,
        timezone_provisional: bool,
    ) -> Result<Self, String> {
        Self::new(
            "موقعي الحالي".to_string(),
            Location::Coords {
                latitude,
                longitude,
            },
            Some(latitude),
            Some(longitude),
            timezone,
            timezone_provisional,
            None,
        )
    }

    /// Coordinates the local engine may compute with: the
    /// stored pair, or Benha's known position for a Benha
    /// identity without one (the one city whose position
    /// is known a priori, mirroring the cache healing).
    /// `None` for an ordinary city identity — its times
    /// come from the cache/sync, never invented locally.
    pub fn engine_coords(&self) -> Option<(f64, f64)> {
        match (self.latitude, self.longitude) {
            (Some(lat), Some(lng)) => Some((lat, lng)),
            _ => match self.location.normalized() {
                Location::City { city, country } if is_benha_identity(&city, &country) => {
                    Some((30.4668, 31.1848))
                }
                _ => None,
            },
        }
    }

    /// The confirmed location behind a valid cache (successful sync
    /// or city search): timezone/country are Aladhan-confirmed, so
    /// `timezone_provisional` is false. A city cache without
    /// coordinates (every ordinary city search: Aladhan meta
    /// is placeholder-only) still yields the durable
    /// identity-only record — returning `None` there used to
    /// erase `saved_location` on every city sync, so cache
    /// expiry/loss reverted the place to Benha. A poisoned
    /// placeholder pair heals the same way. `None` only
    /// when the record fails validation.
    pub fn from_cache(cache: &Cache) -> Option<Self> {
        let (latitude, longitude) = match (cache.latitude, cache.longitude) {
            (Some(lat), Some(lng))
                if !(matches!(cache.location, Location::City { .. })
                    && is_placeholder_coords(lat, lng)) =>
            {
                (Some(lat), Some(lng))
            }
            _ => match cache.location.normalized() {
                // A coords cache's identity IS the position,
                // even if the meta pair is missing/broken.
                Location::Coords {
                    latitude,
                    longitude,
                } => (Some(latitude), Some(longitude)),
                Location::City { city, country } if is_benha_identity(&city, &country) => {
                    (Some(30.4668), Some(31.1848))
                }
                Location::City { .. } => (None, None),
            },
        };
        Self::new(
            cache.location.label(),
            cache.location.clone(),
            latitude,
            longitude,
            cache.timezone.clone(),
            false,
            cache.country.clone(),
        )
        .ok()
    }

    /// True when a CITY identity's known country provably
    /// differs from its CONFIRMED timezone's known country
    /// (round 6 item 6 wrong-place record: Alexandria,
    /// United States confirmed in Africa/Cairo; round 33
    /// simple item 5: «بنها/مصر» at Benha coordinates
    /// confirmed in Asia/Riyadh). A provisional zone is
    /// only a device guess for these coordinates, so it
    /// never mismatches; an empty zone likewise. A merely
    /// unverifiable combination (`verified_country_for_
    /// timezone` returns `None`, e.g. Egypt beside
    /// Europe/Berlin) or an unknown identity country is
    /// NOT a proven mismatch and stays as before
    /// (`normalized` clears the country field only). A
    /// `Coords` identity has no country to contradict.
    /// `validate` rejects this shape and `normalized`
    /// drops it, so load, construction and strict backup
    /// import all refuse the same record — previously the
    /// check lived in `normalized` alone, which backup
    /// import bypassed twice (authoritative override,
    /// then the provisional flip in lib.rs), applying
    /// another country's zone/method offline under this
    /// identity until a sync succeeded.
    pub fn confirmed_zone_country_mismatch(&self) -> bool {
        if self.timezone_provisional || self.timezone.trim().is_empty() {
            return false;
        }
        match &self.location {
            Location::City { country, .. } => {
                match verified_country_for_timezone(Some(country), &self.timezone) {
                    Some(verified) => country_mismatch(country, &verified),
                    None => false,
                }
            }
            Location::Coords { .. } => false,
        }
    }

    pub fn validate(&self) -> Result<(), String> {
        let name = self.name.trim();
        // Pair shape: both coordinates or neither, and
        // neither only for a city identity (durable
        // identity without a position). Half a pair, or a
        // coords identity without its own pair, is broken.
        let pair_ok = match (self.latitude, self.longitude) {
            (Some(lat), Some(lng)) => {
                lat.is_finite()
                    && lng.is_finite()
                    && (-90.0..=90.0).contains(&lat)
                    && (-180.0..=180.0).contains(&lng)
            }
            (None, None) => matches!(self.location, Location::City { .. }),
            _ => false,
        };
        let coords_match = match &self.location {
            Location::Coords {
                latitude,
                longitude,
            } => match (self.latitude, self.longitude) {
                (Some(lat), Some(lng)) => {
                    (latitude - lat).abs() <= 1e-9 && (longitude - lng).abs() <= 1e-9
                }
                _ => false,
            },
            Location::City { .. } => true,
        };
        // A confirmed timezone must be a real IANA-shaped name; a
        // provisional one may additionally be empty (unknown offline)
        // but never garbage.
        let timezone_ok = if self.timezone.trim().is_empty() {
            self.timezone_provisional
        } else {
            valid_timezone(&self.timezone)
        };
        let country_ok = self.country.as_ref().is_none_or(|c| {
            let c = js_trim(c);
            !c.is_empty() && c.chars().count() <= 80 && !has_unsafe_display_chars(c)
        });
        // Benha identity must carry Benha coordinates
        // (round 32, simple item): mirror of the cache
        // guard (`cache_city_identity_consistent`) and the
        // fetch check (`aladhan::expected_coords`), which
        // this saved-record path alone lacked — a planted
        // or imported «بنها/مصر» record with Aswan
        // coordinates passed `new`/`normalized`/backup
        // import and displayed «بنها، مصر» while the local
        // engine computed Aswan, no display padding
        // needed. Checking here covers `new`, `normalized`
        // (hence `Settings::clean`/load) and backup import
        // (`parse_saved_location`) at once. No legitimate
        // path breaks: a Benha search arrives from the
        // guarded cache, and free coordinates carry a
        // `Coords` identity, never a city one. Other
        // cities are NOT checked — there is no general
        // gazetteer, only the Benha default is known.
        let benha_coords_ok = match &self.location {
            Location::City { city, country } if is_benha_identity(city, country) => {
                match (self.latitude, self.longitude) {
                    // Identity-only Benha is fine: the known
                    // position is supplied by engine_coords.
                    (None, None) => true,
                    (Some(lat), Some(lng)) => {
                        (lat - 30.4668).abs() <= 0.5 && (lng - 31.1848).abs() <= 0.5
                    }
                    _ => false,
                }
            }
            _ => true,
        };
        if !name.is_empty()
            // 192 > longest possible city label (80 + separator + 80).
            && name.chars().count() <= 192
            && !has_unsafe_display_chars(name)
            && self.location.validate().is_ok()
            && pair_ok
            && coords_match
            && benha_coords_ok
            // A city identity carrying Aladhan's placeholder
            // meta coordinates is the poisoned record older
            // builds saved on every city search. `validate`
            // still refuses that exact shape (construction
            // must never create it); the tolerant load /
            // backup paths heal it to identity-only BEFORE
            // construction (`normalized`,
            // `parse_saved_location`, lib.rs backup import),
            // keeping the city instead of dropping the place.
            && !(matches!(self.location, Location::City { .. })
                && matches!((self.latitude, self.longitude),
                    (Some(lat), Some(lng)) if is_placeholder_coords(lat, lng)))
            // Round 33, simple item 5: a confirmed zone of
            // another known country under a city identity
            // is the wrong-place record `normalized` drops
            // on load; rejecting it here (same door as the
            // Benha guard above) also closes strict backup
            // import, which validates via `new` only and
            // then overrides the tolerant parse — the
            // record that load drops must not be the one
            // import applies. No legitimate path breaks:
            // a real sync rejects this shape in
            // aladhan::combine_months, provisional device
            // guesses are exempt, and unverifiable
            // combinations keep the round-5 behaviour.
            && !self.confirmed_zone_country_mismatch()
            && timezone_ok
            && country_ok
        {
            Ok(())
        } else {
            Err("invalid_saved_location".into())
        }
    }

    /// Trimmed copy if valid; used by `Settings::clean` and the
    /// tolerant settings parser so a corrupt saved location drops
    /// to `None` without touching any other setting.
    fn normalized(self) -> Option<Self> {
        // A CONFIRMED timezone verifies (or clears) the country
        // (round 5, item 7): Berlin coordinates saved with
        // country "egypt" must not keep the Egyptian method
        // forever. A provisional zone is only a guess for these
        // coordinates, so it never clears a country.
        let country = if self.timezone_provisional || self.timezone.trim().is_empty() {
            self.country
        } else {
            // A CITY identity whose known country provably
            // differs from the confirmed zone's known country
            // (Alexandria, United States confirmed in
            // Africa/Cairo, round 6 item 6) is a wrong-place
            // record — planted/imported, since a real sync now
            // rejects it in aladhan::combine_months. Drop the
            // whole saved location instead of applying another
            // place's zone/coords under this identity. A merely
            // unverifiable country (verified None) keeps the
            // round-5 behaviour: country cleared, location kept.
            // `validate` rejects the same shape at
            // construction/import (round 33, simple item 5);
            // this drop remains for records that reach
            // `clean` without passing `new` (struct literal).
            if self.confirmed_zone_country_mismatch() {
                return None;
            }
            verified_country_for_timezone(self.country.as_deref(), &self.timezone)
        };
        // Heal the poisoned placeholder pair to the
        // identity-only shape instead of dropping the
        // whole saved city on load (older builds saved it
        // on every city search): name/timezone/country
        // stay, the fake position goes.
        let (latitude, longitude) = match (self.latitude, self.longitude) {
            (Some(lat), Some(lng))
                if matches!(self.location, Location::City { .. })
                    && is_placeholder_coords(lat, lng) =>
            {
                (None, None)
            }
            pair => pair,
        };
        Self::new(
            self.name,
            self.location,
            latitude,
            longitude,
            self.timezone,
            self.timezone_provisional,
            country,
        )
        .ok()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Cache {
    pub location: Location,
    pub method: u32,
    /// Aladhan Asr school: 0 = standard (Shafi'i, Egypt default),
    /// 1 = Hanafi. Part of cache identity: a cache fetched with a
    /// different school than the setting is invalid for display.
    #[serde(default)]
    pub school: u32,
    /// Country the location belongs to (city search input, or
    /// derived from the API timezone for geolocation). Drives the
    /// auto calculation method; part of cache identity via method.
    #[serde(default)]
    pub country: Option<String>,
    /// IANA timezone of the location (prayer times are location-local).
    #[serde(default)]
    pub timezone: String,
    /// Coordinates for the local astronomical engine (API meta for
    /// city search, the geolocation fix for coords, Benha default).
    #[serde(default)]
    pub latitude: Option<f64>,
    #[serde(default)]
    pub longitude: Option<f64>,
    pub fetched_at_unix: i64,
    /// "YYYY-MM-DD" -> times (24h "HH:MM")
    pub days: BTreeMap<String, DayTimes>,
    /// Set when this cache holds only one of the two requested
    /// months because the other month's fetch failed (audit 16):
    /// the successful month is kept instead of dropping everything,
    /// and this code says why the cache is incomplete. `None` = a
    /// complete two-month fetch. Persisted with the cache so a later
    /// launch still knows a refresh is owed; cleared by the next
    /// complete fetch. Contract for lib.rs: surface/log it, do not
    /// present a partial cache as fully synced, and schedule a
    /// retry — `Store::save_cache` already merges a partial cache
    /// over the previous same-identity cache so no days are lost.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub partial_error: Option<String>,
}

impl Cache {
    pub fn is_partial(&self) -> bool {
        self.partial_error.is_some()
    }
}

fn default_scale() -> f64 {
    1.0
}
fn default_true() -> bool {
    true
}

/// Persisted user settings (`settings.json`). Every field has a serde
/// default so an older file missing newer fields loads cleanly
/// (migration-safe): autostart and tray icon default ON, and an explicit
/// `false` written by the user is always respected. A legacy `form`
/// field (compact era, removed 22 Dec 2026) is ignored on load and
/// dropped on the next save — there is only the wide form.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Settings {
    #[serde(default = "default_scale")]
    pub scale: f64,
    /// User preference: launch Meeqat when the computer starts.
    #[serde(default = "default_true")]
    pub autostart: bool,
    /// True once autostart registration has succeeded at least once.
    /// Startup only auto-registers while this is false (first run /
    /// migration / retry after a recorded failure), so turning autostart
    /// off in Windows Settings / Task Manager is never overridden.
    #[serde(default)]
    pub autostart_registered: bool,
    /// User preference: show the tray icon.
    #[serde(default = "default_true")]
    pub tray_visible: bool,
    /// Last autostart registration failure, shown in the location panel
    /// (never on the widget face). `None` when healthy.
    #[serde(default)]
    pub autostart_error: Option<String>,
    /// Last tray show/hide failure, same surfacing as above.
    #[serde(default)]
    pub tray_error: Option<String>,
    /// Opt-in reminder 15 minutes before each prayer (system
    /// notification sound only). Default OFF; separate from the
    /// adhan + at-prayer notification (default ON).
    #[serde(default)]
    pub reminder_enabled: bool,
    /// Asr school: 0 standard (Egypt), 1 Hanafi.
    #[serde(default)]
    pub asr_school: u32,
    /// Dedupe key of last sent reminder: "YYYY-MM-DD:prayer".
    #[serde(default)]
    pub reminder_last: Option<String>,
    /// Full embedded adhan at prayer time. Default ON (Ahmed chose
    /// «أذان كامل مضمّن في البرنامج + إشعارات» 22 Dec 2026); easy
    /// off here, per prayer below, or stop while playing.
    #[serde(default = "default_true")]
    pub adhan_enabled: bool,
    /// Per-prayer adhan toggles. Fajr is separate because its
    /// recording differs («الصلاة خير من النوم»).
    #[serde(default)]
    pub adhan_prayers: AdhanPrayers,
    /// Adhan volume 0.0..=1.0.
    #[serde(default = "default_volume")]
    pub adhan_volume: f64,
    /// Notification at prayer time (with stop-adhan action).
    /// Default ON with the adhan choice.
    #[serde(default = "default_true")]
    pub prayer_notification_enabled: bool,
    /// DST override: "auto" | "on" | "off" (logic.js dstShiftMinutes).
    #[serde(default = "default_dst_mode")]
    pub dst_mode: String,
    /// Dedupe keys, same shape as reminder_last.
    #[serde(default)]
    pub adhan_last: Option<String>,
    #[serde(default)]
    pub prayer_notification_last: Option<String>,
    /// Last version an "update available" system notification was
    /// shown for, so the 6-hourly check never re-notifies the same
    /// version across restarts.
    #[serde(default)]
    pub update_notified_version: Option<String>,
    /// Calculation method: None = auto by country (Egypt for Egypt),
    /// Some(id) = manual override (Aladhan method id).
    #[serde(default)]
    pub calc_method: Option<u32>,
    /// UI language: "ar" (default) | "en".
    #[serde(default = "default_language")]
    pub language: String,
    /// Manual per-prayer minute offsets, -30..=30.
    #[serde(default)]
    pub offsets: Offsets,
    /// Hijri date adjustment: -1 | 0 | 1 day.
    #[serde(default)]
    pub hijri_adjust: i32,
    /// Muezzin catalogue id (src/i18n.js MUEZZINS).
    #[serde(default = "default_muezzin")]
    pub muezzin: String,
    /// Widget theme: "dark" (prototype exact, default) |
    /// "light" | "amoled" (true black).
    #[serde(default = "default_theme")]
    pub theme: String,
    /// Settings-window theme, independent of the widget
    /// theme (same values). None in records from before
    /// the split; `clean` migrates it to the widget
    /// theme so the old single value becomes both.
    #[serde(default)]
    pub settings_theme: Option<String>,
    /// Font-size multiplier 0.85..=1.3, independent of window scale.
    #[serde(default = "default_scale")]
    pub font_scale: f64,
    /// Ramadan mode: "auto" (Hijri month 9) | "on" | "off".
    #[serde(default = "default_ramadan_mode")]
    pub ramadan_mode: String,
    /// Optional pre-Maghrib (iftar) reminder in Ramadan. Default OFF.
    #[serde(default)]
    pub ramadan_reminder: bool,
    /// High-latitude rule: "angle" (default) | "seventh" | "middle".
    #[serde(default = "default_high_lat")]
    pub high_lat_rule: String,
    /// Global shortcuts (accelerator strings).
    #[serde(default = "default_shortcut_toggle")]
    pub shortcut_toggle: String,
    #[serde(default = "default_shortcut_stop")]
    pub shortcut_stop: String,
    /// Last shortcut registration failure, surfaced in panel.
    #[serde(default)]
    pub shortcut_error: Option<String>,
    /// Auto-check for updates (notify only, never silent install).
    #[serde(default = "default_true")]
    pub update_auto_check: bool,
    /// Prayer self-tracking (opt-in, default OFF, local only).
    #[serde(default)]
    pub tracking_enabled: bool,
    /// "YYYY-MM-DD" -> per-prayer prayed-on-time checks. Included in
    /// settings backup automatically (it lives in settings.json).
    #[serde(default)]
    pub tracking: std::collections::BTreeMap<String, TrackingDay>,
    /// Chosen monitor name; None = automatic/current.
    #[serde(default)]
    pub monitor_name: Option<String>,
    /// Last explicitly chosen location, persisted so it applies
    /// offline and across restarts even when its Aladhan sync has
    /// not succeeded yet. None = never chosen (cache/default rules).
    /// See `SavedLocation` for the lib.rs contract. Old settings
    /// files without the field load as None.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub saved_location: Option<SavedLocation>,
}

/// One day of self-tracking checks (all default false).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Default)]
pub struct TrackingDay {
    #[serde(default)]
    pub fajr: bool,
    #[serde(default)]
    pub dhuhr: bool,
    #[serde(default)]
    pub asr: bool,
    #[serde(default)]
    pub maghrib: bool,
    #[serde(default)]
    pub isha: bool,
}

/// Manual minute offsets per prayer (sunrise included), clamped
/// -30..=30 in clean(). Applied to display/countdown/reminder/adhan.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Default)]
pub struct Offsets {
    #[serde(default)]
    pub fajr: i32,
    #[serde(default)]
    pub sunrise: i32,
    #[serde(default)]
    pub dhuhr: i32,
    #[serde(default)]
    pub asr: i32,
    #[serde(default)]
    pub maghrib: i32,
    #[serde(default)]
    pub isha: i32,
}

/// Per-prayer adhan toggles, all default ON.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct AdhanPrayers {
    #[serde(default = "default_true")]
    pub fajr: bool,
    #[serde(default = "default_true")]
    pub dhuhr: bool,
    #[serde(default = "default_true")]
    pub asr: bool,
    #[serde(default = "default_true")]
    pub maghrib: bool,
    #[serde(default = "default_true")]
    pub isha: bool,
}

impl Default for AdhanPrayers {
    fn default() -> Self {
        Self {
            fajr: true,
            dhuhr: true,
            asr: true,
            maghrib: true,
            isha: true,
        }
    }
}

impl AdhanPrayers {
    pub fn enabled(&self, prayer: &str) -> bool {
        match prayer {
            "fajr" => self.fajr,
            "dhuhr" => self.dhuhr,
            "asr" => self.asr,
            "maghrib" => self.maghrib,
            "isha" => self.isha,
            _ => false,
        }
    }
}

fn default_volume() -> f64 {
    0.8
}
fn default_dst_mode() -> String {
    "auto".to_string()
}
fn default_language() -> String {
    "ar".to_string()
}
fn default_muezzin() -> String {
    "default".to_string()
}
fn default_theme() -> String {
    "dark".to_string()
}
fn default_ramadan_mode() -> String {
    "auto".to_string()
}
fn default_high_lat() -> String {
    "angle".to_string()
}
fn default_shortcut_toggle() -> String {
    "Ctrl+Alt+M".to_string()
}
fn default_shortcut_stop() -> String {
    "Ctrl+Alt+S".to_string()
}
pub const LANGUAGES: &[&str] = &["ar", "en", "ur", "id", "tr", "fr"];

/// Theme ids shared by widget + settings window.
pub const THEMES: &[&str] = &["dark", "light", "amoled"];

/// Aladhan method ids verified against api.aladhan.com/v1/methods
/// (22 Dec 2026). 99 (custom) intentionally excluded.
pub const METHOD_IDS: &[u32] = &[
    0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23,
];
pub fn valid_method(id: u32) -> bool {
    METHOD_IDS.contains(&id)
}

/// Known muezzin catalogue ids (src/i18n.js MUEZZINS /
/// src/settings.js MUEZZIN_IDS). `Settings::clean` whitelists
/// against this: anything else (including newline/bidi
/// injection from a shared backup, audit round 4 item 10)
/// falls back to the default instead of being printed
/// literally in the import-confirmation summary.
pub const MUEZZIN_IDS: &[&str] = &["default", "makkah", "klcc", "asim-javed"];

/// Auto calculation method by country name (English/Arabic,
/// official long names included). Unlisted -> MWL (3).
/// Exact mirror of src/i18n.js COUNTRY_METHOD (round 4, item
/// 14): keys below are already in normalized form, and
/// `normalize_country` mirrors JS `normalizeCountry` exactly
/// (trim, lowercase, collapse whitespace, strip Arabic
/// diacritics/tatweel, fold إ/أ/آ to ا).
fn normalize_country(country: &str) -> String {
    js_collapse_spaces(&country.to_lowercase())
        .chars()
        .filter(|c| !matches!(c, '\u{0640}' | '\u{064b}'..='\u{065f}' | '\u{0670}'))
        .map(|c| match c {
            'إ' | 'أ' | 'آ' => 'ا',
            other => other,
        })
        .collect()
}

pub fn method_for_country(country: &str) -> u32 {
    match normalize_country(country).as_str() {
        "pakistan"
        | "bangladesh"
        | "india"
        | "afghanistan"
        | "باكستان"
        | "الهند"
        | "بنغلاديش"
        | "افغانستان"
        | "جمهورية باكستان الاسلامية"
        | "islamic republic of pakistan"
        | "جمهورية بنغلاديش الشعبية"
        | "people's republic of bangladesh"
        | "جمهورية الهند"
        | "republic of india"
        | "islamic emirate of afghanistan" => 1,
        "united states"
        | "usa"
        | "united states of america"
        | "canada"
        // US territories (round 8, medium item 3): a city
        // search naming the territory itself («Hagatna,
        // Guam», «San Juan, Puerto Rico») is ISNA like the
        // sovereign country and like its timezone below —
        // MWL here made verified_country_for_timezone
        // reject the whole fetch as bad_response. Mirror
        // of src/i18n.js COUNTRY_METHOD.
        | "guam"
        | "northern mariana islands"
        | "american samoa"
        | "puerto rico"
        | "us virgin islands"
        | "امريكا"
        | "الولايات المتحدة"
        | "كندا"
        | "mexico"
        | "الولايات المتحدة الامريكية"
        | "المكسيك"
        | "الولايات المتحدة المكسيكية"
        | "united mexican states" => 2,
        "saudi arabia" | "السعودية" | "المملكة العربية السعودية" | "kingdom of saudi arabia" => {
            4
        }
        "egypt"
        | "مصر"
        | "syria"
        | "سوريا"
        | "lebanon"
        | "لبنان"
        | "iraq"
        | "العراق"
        | "palestine"
        | "فلسطين"
        | "sudan"
        | "السودان"
        | "libya"
        | "ليبيا"
        | "yemen"
        | "اليمن"
        | "جمهورية مصر العربية"
        | "arab republic of egypt"
        | "الجمهورية العربية السورية"
        | "syrian arab republic"
        | "الجمهورية اللبنانية"
        | "lebanese republic"
        | "جمهورية العراق"
        | "republic of iraq"
        | "دولة فلسطين"
        | "state of palestine"
        | "جمهورية السودان"
        | "republic of the sudan"
        | "دولة ليبيا"
        | "state of libya"
        | "الجمهورية اليمنية"
        | "republic of yemen" => 5,
        "iran" | "ايران" | "الجمهورية الاسلامية الايرانية" | "islamic republic of iran" => {
            7
        }
        "united arab emirates"
        | "uae"
        | "الامارات"
        | "oman"
        | "عمان"
        | "bahrain"
        | "البحرين"
        | "سلطنة عمان"
        | "sultanate of oman"
        | "الامارات العربية المتحدة"
        | "مملكة البحرين"
        | "kingdom of bahrain" => 8,
        "kuwait" | "الكويت" | "دولة الكويت" | "state of kuwait" => 9,
        "qatar" | "قطر" | "دولة قطر" | "state of qatar" => 10,
        "singapore" | "سنغافورة" | "جمهورية سنغافورة" | "republic of singapore" => {
            11
        }
        "france" | "فرنسا" | "الجمهورية الفرنسية" | "french republic" => 12,
        "turkey"
        | "türkiye"
        | "turkiye"
        | "تركيا"
        | "جمهورية تركيا"
        | "republic of türkiye"
        | "republic of turkey" => 13,
        "russia" | "روسيا" | "الاتحاد الروسي" | "russian federation" => 14,
        "malaysia" | "ماليزيا" | "federation of malaysia" | "اتحاد ماليزيا" => {
            17
        }
        "tunisia" | "تونس" | "الجمهورية التونسية" | "republic of tunisia" => {
            18
        }
        "algeria"
        | "الجزائر"
        | "الجمهورية الجزائرية الديمقراطية الشعبية"
        | "people's democratic republic of algeria" => 19,
        "indonesia" | "اندونيسيا" | "جمهورية اندونيسيا" | "republic of indonesia" => {
            20
        }
        "morocco" | "المغرب" | "المملكة المغربية" | "kingdom of morocco" => 21,
        "portugal" | "البرتغال" | "الجمهورية البرتغالية" | "portuguese republic" => {
            22
        }
        "jordan" | "الاردن" | "المملكة الاردنية الهاشمية" | "hashemite kingdom of jordan" => {
            23
        }
        _ => 3,
    }
}

/// Canonical country identity for a country NAME, when the name
/// is a known alias (English/Arabic, official long forms) of a
/// known country; `None` for a name this table does not know.
/// This is the comparison basis for round 6 item 6: a city
/// search whose requested country is KNOWN to differ from the
/// resolved zone's known country (Alexandria, United States
/// resolving to Africa/Cairo) is rejected instead of being
/// cached under the wrong identity. An unknown alias (e.g. a
/// French country name) proves nothing either way and is never
/// treated as a mismatch — the same documented limit as the
/// MWL-zone ambiguity (Berlin, Germany resolving to an
/// unmapped MWL zone cannot be distinguished from the right
/// place by timezone alone). Keys are in `normalize_country`
/// form. Method-table countries use the same canonical keys
/// as `country_for_timezone`; MWL countries are listed so a
/// known MWL request resolved into a mapped country is also
/// caught. Listing a country here does NOT change its auto
/// method (`method_for_country` is the method table).
pub fn country_identity(country: &str) -> Option<&'static str> {
    Some(match normalize_country(country).as_str() {
        "egypt" | "مصر" | "جمهورية مصر العربية" | "arab republic of egypt" => {
            "egypt"
        }
        "syria" | "سوريا" | "الجمهورية العربية السورية" | "syrian arab republic" => {
            "syria"
        }
        "lebanon" | "لبنان" | "الجمهورية اللبنانية" | "lebanese republic" => {
            "lebanon"
        }
        "iraq" | "العراق" | "جمهورية العراق" | "republic of iraq" => "iraq",
        "palestine" | "فلسطين" | "دولة فلسطين" | "state of palestine" => {
            "palestine"
        }
        "sudan" | "السودان" | "جمهورية السودان" | "republic of the sudan" => {
            "sudan"
        }
        "libya" | "ليبيا" | "دولة ليبيا" | "state of libya" => "libya",
        "yemen" | "اليمن" | "الجمهورية اليمنية" | "republic of yemen" => {
            "yemen"
        }
        "saudi arabia" | "السعودية" | "المملكة العربية السعودية" | "kingdom of saudi arabia" => {
            "saudi arabia"
        }
        "united states"
        | "usa"
        | "united states of america"
        | "america"
        // US territories share the sovereign identity
        // (round 8, medium item 3): «Hagatna, Guam» beside
        // Pacific/Guam is the same country the zone maps
        // to, while «Guam» resolved into Africa/Cairo is
        // a proven wrong place, not an unknown alias.
        | "guam"
        | "northern mariana islands"
        | "american samoa"
        | "puerto rico"
        | "us virgin islands"
        | "امريكا"
        | "الولايات المتحدة"
        | "الولايات المتحدة الامريكية" => "united states",
        "canada" | "كندا" => "canada",
        "mexico" | "المكسيك" | "الولايات المتحدة المكسيكية" | "united mexican states" => {
            "mexico"
        }
        "turkey"
        | "türkiye"
        | "turkiye"
        | "تركيا"
        | "جمهورية تركيا"
        | "republic of türkiye"
        | "republic of turkey" => "turkey",
        "indonesia" | "اندونيسيا" | "جمهورية اندونيسيا" | "republic of indonesia" => {
            "indonesia"
        }
        "pakistan" | "باكستان" | "جمهورية باكستان الاسلامية" | "islamic republic of pakistan" => {
            "pakistan"
        }
        "bangladesh"
        | "بنغلاديش"
        | "جمهورية بنغلاديش الشعبية"
        | "people's republic of bangladesh" => "bangladesh",
        "india" | "الهند" | "جمهورية الهند" | "republic of india" => "india",
        "afghanistan" | "افغانستان" | "islamic emirate of afghanistan" => "afghanistan",
        "malaysia" | "ماليزيا" | "federation of malaysia" | "اتحاد ماليزيا" => {
            "malaysia"
        }
        "singapore" | "سنغافورة" | "جمهورية سنغافورة" | "republic of singapore" => {
            "singapore"
        }
        "united arab emirates" | "uae" | "الامارات" | "الامارات العربية المتحدة" => {
            "united arab emirates"
        }
        "oman" | "عمان" | "سلطنة عمان" | "sultanate of oman" => "oman",
        "bahrain" | "البحرين" | "مملكة البحرين" | "kingdom of bahrain" => {
            "bahrain"
        }
        "kuwait" | "الكويت" | "دولة الكويت" | "state of kuwait" => "kuwait",
        "qatar" | "قطر" | "دولة قطر" | "state of qatar" => "qatar",
        "morocco" | "المغرب" | "المملكة المغربية" | "kingdom of morocco" => {
            "morocco"
        }
        "algeria"
        | "الجزائر"
        | "الجمهورية الجزائرية الديمقراطية الشعبية"
        | "people's democratic republic of algeria" => "algeria",
        "tunisia" | "تونس" | "الجمهورية التونسية" | "republic of tunisia" => {
            "tunisia"
        }
        "jordan" | "الاردن" | "المملكة الاردنية الهاشمية" | "hashemite kingdom of jordan" => {
            "jordan"
        }
        "france" | "فرنسا" | "الجمهورية الفرنسية" | "french republic" => {
            "france"
        }
        "russia" | "روسيا" | "الاتحاد الروسي" | "russian federation" => "russia",
        "portugal" | "البرتغال" | "الجمهورية البرتغالية" | "portuguese republic" => {
            "portugal"
        }
        "iran" | "ايران" | "الجمهورية الاسلامية الايرانية" | "islamic republic of iran" => {
            "iran"
        }
        // MWL countries (identity only; auto method stays 3).
        "germany" | "deutschland" | "المانيا" => "germany",
        "united kingdom"
        | "uk"
        | "great britain"
        | "britain"
        | "المملكة المتحدة"
        | "بريطانيا"
        | "united kingdom of great britain and northern ireland" => "united kingdom",
        "spain" | "españa" | "اسبانيا" => "spain",
        "italy" | "italia" | "ايطاليا" => "italy",
        "netherlands" | "holland" | "هولندا" => "netherlands",
        "belgium" | "بلجيكا" => "belgium",
        "switzerland" | "سويسرا" => "switzerland",
        "austria" | "النمسا" => "austria",
        "sweden" | "السويد" => "sweden",
        "norway" | "النرويج" => "norway",
        "denmark" | "الدنمارك" => "denmark",
        "finland" | "فنلندا" => "finland",
        "poland" | "بولندا" => "poland",
        "greece" | "اليونان" => "greece",
        "ukraine" | "اوكرانيا" => "ukraine",
        "romania" | "رومانيا" => "romania",
        "bulgaria" | "بلغاريا" => "bulgaria",
        "hungary" | "المجر" => "hungary",
        "czechia" | "czech republic" | "التشيك" => "czechia",
        "ireland" | "ايرلندا" => "ireland",
        "iceland" | "ايسلندا" => "iceland",
        "brazil" | "البرازيل" => "brazil",
        "argentina" | "الارجنتين" => "argentina",
        "chile" | "تشيلي" => "chile",
        "peru" | "بيرو" => "peru",
        "colombia" | "كولومبيا" => "colombia",
        "venezuela" | "فنزويلا" => "venezuela",
        "ecuador" | "الاكوادور" => "ecuador",
        "bolivia" | "بوليفيا" => "bolivia",
        "paraguay" | "باراغواي" => "paraguay",
        "uruguay" | "اوروغواي" => "uruguay",
        "south africa" | "جنوب افريقيا" => "south africa",
        "nigeria" | "نيجيريا" => "nigeria",
        "kenya" | "كينيا" => "kenya",
        "ethiopia" | "اثيوبيا" => "ethiopia",
        "ghana" | "غانا" => "ghana",
        "japan" | "اليابان" => "japan",
        "china" | "الصين" => "china",
        "south korea" | "korea" | "republic of korea" | "كوريا الجنوبية" => {
            "south korea"
        }
        "thailand" | "تايلاند" => "thailand",
        "vietnam" | "فيتنام" => "vietnam",
        "philippines" | "الفلبين" => "philippines",
        "australia" | "استراليا" => "australia",
        "new zealand" | "نيوزيلندا" => "new zealand",
        "sri lanka" | "سريلانكا" => "sri lanka",
        "nepal" | "نيبال" => "nepal",
        "myanmar" | "burma" | "ميانمار" => "myanmar",
        "cambodia" | "كمبوديا" => "cambodia",
        "laos" | "لاوس" => "laos",
        "mongolia" | "منغوليا" => "mongolia",
        "kazakhstan" | "كازاخستان" => "kazakhstan",
        "uzbekistan" | "اوزبكستان" => "uzbekistan",
        "azerbaijan" | "اذربيجان" => "azerbaijan",
        "georgia" | "جورجيا" => "georgia",
        "armenia" | "ارمينيا" => "armenia",
        "belarus" | "بيلاروس" => "belarus",
        "lithuania" | "ليتوانيا" => "lithuania",
        "latvia" | "لاتفيا" => "latvia",
        "estonia" | "استونيا" => "estonia",
        "croatia" | "كرواتيا" => "croatia",
        "serbia" | "صربيا" => "serbia",
        "bosnia and herzegovina" | "البوسنة والهرسك" => "bosnia and herzegovina",
        "albania" | "البانيا" => "albania",
        "north macedonia" | "مقدونيا الشمالية" => "north macedonia",
        "montenegro" | "الجبل الاسود" => "montenegro",
        "slovakia" | "سلوفاكيا" => "slovakia",
        "slovenia" | "سلوفينيا" => "slovenia",
        "malta" | "مالطا" => "malta",
        "cyprus" | "قبرص" => "cyprus",
        _ => return None,
    })
}

/// True when two country names are known to name the same
/// country (alias/official/Arabic aware), or are the same
/// normalized string. Unknown-but-different names are NOT
/// "same" — see `country_mismatch` for the rejection rule,
/// which additionally requires both sides to be known.
pub fn same_country(a: &str, b: &str) -> bool {
    match (country_identity(a), country_identity(b)) {
        (Some(x), Some(y)) => x == y,
        _ => {
            let (a, b) = (normalize_country(a), normalize_country(b));
            !a.is_empty() && a == b
        }
    }
}

/// The ONE Benha-default identity (round 22, simple item 1;
/// widened round 23, simple item 6, round 24, simple
/// item 7, round 25, simple item 8, round 26, simple
/// item 1, round 27, simple item 6, round 28, simple
/// item 5, round 30, simple item 5, and round 31, simple
/// item 1), shared by
/// `Location::label`, the cache guard
/// (`cache_city_identity_consistent`), the fetch check
/// (`aladhan::expected_coords`) and — since round 32 —
/// `SavedLocation::validate`, so they can never drift:
/// a form that displays as Benha is checked as Benha.
/// Display-identical spellings count as Benha, for the
/// comparison ONLY — the stored name itself is never
/// rewritten or rejected for carrying them, and the general
/// `Location::validate` is deliberately NOT widened (ZWSP,
/// for one, is legitimate in Thai/Khmer names). Stripped
/// from BOTH city and country (a «مصر»/“Egypt” carrying one
/// displays identically while resolving to no known country,
/// since `normalize_country` does not remove them):
/// ZWJ/ZWNJ (U+200C/U+200D, deliberately allowed in names —
/// see `is_bidi_format_control`), the other invisible/format
/// characters rounds 23–24 confirmed (ZWSP U+200B, invisible
/// operators U+2061–U+2064, deprecated format controls
/// U+206A–U+206F, variation selectors U+FE00–U+FE0F and the
/// supplementary plane U+E0100–U+E01EF, Mongolian free
/// variation selectors U+180B–U+180D/U+180F, tag characters
/// U+E0001–U+E007F, interlinear annotation anchors
/// U+FFF9–U+FFFB, shorthand/musical format controls
/// U+1BCA0–U+1BCA3/U+1D173–U+1D182, combining grapheme
/// joiner U+034F, soft hyphen U+00AD, Mongolian vowel
/// separator U+180E, Egyptian hieroglyph format controls
/// U+13430–U+1343F and the invisible Khmer inherent vowels
/// U+17B4–U+17B5, round 25), the six non-default-ignorable
/// conjoiner/filler points JS learned to trim from label
/// edges in round 29 — U+2D7F Tifinagh consonant joiner,
/// U+1107F Brahmi number joiner, U+11A47 Zanabazar
/// subjoiner, U+11A99 Soyombo subjoiner, U+11F42 Kawi
/// conjoiner and U+16FE4 Khitan filler (round 30: the JS
/// fix was never mirrored here, so a cache labelled
/// «بنها» + one of them displayed as Benha while the
/// guard and `expected_coords` saw a stranger), and the
/// two Egyptian hieroglyph blanks U+13441 FULL BLANK and
/// U+13442 HALF BLANK JS learned to trim from label
/// edges in round 30 (round 31: the same unmirrored-fix
/// asymmetry one round later — JS displayed a cache
/// labelled «بنها» padded with either blank as Benha,
/// while this guard and `expected_coords` still saw a
/// stranger, so Aswan coordinates, or none, were
/// accepted; unlike the Hangul/braille blank fillers
/// U+115F/U+3164/U+2800, an accepted documented limit
/// since round 24, these two never had that ruling in
/// Rust, and the round-30 JS evidence is what opens
/// them, exactly as round-29 evidence opened the six
/// above) — tatweel
/// U+0640, and every
/// Arabic combining mark (U+0610–U+061A, U+064B–U+065F
/// except the subscript alef U+0656, the Qur'anic marks
/// U+06D6–U+06DC/U+06DF–U+06E4/U+06E7–U+06E8/
/// U+06EA–U+06ED, U+0897–U+089C/U+089E–U+089F (U+0897
/// ARABIC PEPET, Unicode 16, round 27; the gap U+089D is
/// a superscript alef, below) and
/// U+08CA–U+08E1/U+08E3–U+08FF), the Arabic Extended-C
/// marks U+10EC9–U+10ECF and U+10EF0–U+10EFF (rounds
/// 26–27; U+10EFC COMBINING ALEF OVERLAY is stripped,
/// not dagger-folded, so «بنها\u{10efc}» and
/// «بنه\u{10efc}ا» are guarded while «بنه\u{10efc}» alone
/// — heh with an alef stroke above it, a visible
/// difference like بنه\u{0674} — deliberately is not
/// Benha), plus the small-letter marks U+0674 (high
/// hamza) and
/// U+06E5/U+06E6 (small waw/yeh, the gap between
/// U+06E4 and U+06E7), the other small Arabic marks of
/// category `Lm` — U+08C9 (small Farsi yeh, directly
/// before the stripped U+08CA–U+08E1) and U+10EC5
/// (small yeh barree with two dots below, Unicode 17,
/// sister of the stripped U+06E6) — and the small
/// Arabic symbol marks of category `Sk` U+0888 (raised
/// round dot) and U+FBB2–U+FBC2 (symbol dots above/
/// below, double vertical bar below, ring, small tah
/// above/below, wasla above), all round 28, and the
/// presentation forms of those same diacritics
/// (U+FE70–U+FE72, U+FE74, U+FE76–U+FE7F — U+FE73 is a
/// visible tail fragment and U+FE75 is unassigned, so
/// both deliberately stay — U+FC5E–U+FC62 and
/// U+FCF2–U+FCF4, round 25). Folded:
/// إ/أ/آ, the alef forms U+0671–U+0673/U+0675, the alefs
/// with attached marks U+0870–U+0882 (round 26) and the
/// low alef U+08AD to ا (as
/// `normalize_country` already does for the country, now
/// applied to the city too, so «بنهآ»/«بنهأ» count), the
/// Arabic presentation forms of the بنها/مصر letters (every
/// isolated/final/initial/medial variant, alef variants
/// included) to their base letters, and every presentation
/// ligature composed solely of بنها/مصر letters (e.g.
/// U+FCD6 نه, U+FD0F/U+FD2B صر) to its letters. The
/// superscript/subscript alef U+0670/U+0656 and the
/// superscript alef mokhassas U+089D (round 26; it sat
/// inside the stripped U+0898–U+089F range before) are
/// NOT marks to strip (rounds 25–26): standing in for
/// the alef itself
/// («بنهٰ» reads بنها) they fold to ا, except when an
/// alef form follows (ignoring stripped characters in
/// between), where they are the redundant dagger on an
/// alef already written («بنهٰا» still reads بنها) and
/// drop. The same rule applies to the dagger part of
/// U+FC63 (shadda+superscript alef), U+FCD9 (ه+superscript
/// alef, so «بن\u{fcd9}» and «بن\u{fcd9}ا» both count)
/// and U+FC5C (ر+superscript alef, so «مص\u{fc5c}» now
/// reads مصرا and is no longer Egypt — the round-24
/// expectation for that form changed deliberately).
/// Conversely «ب\u{0670}نها»/«ب\u{089d}نها» (بانها) and
/// «مصر\u{0670}»/«مصر\u{089d}» (مصرا) no longer count
/// as Benha/Egypt. The
/// country must still resolve to Egypt via `same_country`
/// («مصر» included). بنهى (alef maksura) is deliberately
/// NOT folded to بنها (Ahmed's decision, round 24): ى is a
/// visibly different letter and may name a real other
/// place. Homoglyphs from other alphabets (e.g. Cyrillic)
/// are a documented, accepted limit and are NOT folded
/// here; visible symbols (e.g. U+06DD/U+06DE/U+06E9) are
/// not stripped either. Private-use (`Co`) and
/// unassigned (`Cn`) edge padding is likewise not
/// stripped (round 32, documented limit): JS trims
/// `\p{C}` from label edges, but their glyph is
/// undefined (tofu/blank depending on the font), so
/// they are not a proven display-identical form and
/// stay unstripped until rendering evidence says
/// otherwise. Enumeration of these ranges must
/// use the latest Unicode data (17/18), not 15.0.0, and
/// must cover every Arabic-script (`Script=Arabic`)
/// small mark in categories `Lm` and `Sk` as well as
/// `M*` (Mn/Mc/Me): rounds before 27 enumerated with
/// Python `unicodedata` 15.0.0 and so missed the Arabic
/// marks added in Unicode 16–18 (U+0897,
/// U+10EC9–U+10ECF and U+10EF0–U+10EFC) entirely, and
/// rounds before 28 enumerated Arabic marks by `M*`
/// only, so the `Lm`/`Sk` marks above never appeared in
/// any enumeration — even though the `Lm` U+06E5/U+06E6
/// had been stripped by hand in round 25 and the `Sk`
/// small low marks U+10EC9/U+10ECA in round 27.
pub fn is_benha_identity(city: &str, country: &str) -> bool {
    fn fold(s: &str) -> String {
        // Invisible/format characters, Arabic combining
        // marks, tatweel, the small waw/yeh/high-hamza
        // marks, the other small Arabic `Lm`/`Sk` marks
        // (round 28) and the presentation forms of those
        // diacritics: stripped for this comparison only.
        // U+FE73 (visible tail fragment) and U+FE75
        // (unassigned) deliberately stay, as do the
        // superscript/subscript alef U+0670/U+0656 and the
        // superscript alef mokhassas U+089D, which are
        // alefs, not marks (rounds 25–26).
        fn is_stripped(c: char) -> bool {
            matches!(
                c,
                '\u{00ad}' // soft hyphen
                    | '\u{034f}' // combining grapheme joiner
                    | '\u{0610}'..='\u{061a}' // Arabic signs/marks
                    | '\u{0640}' // tatweel
                    | '\u{064b}'..='\u{0655}' // Arabic diacritics
                    | '\u{0657}'..='\u{065f}' // (U+0656: subscript alef)
                    | '\u{0674}' // high hamza
                    | '\u{06d6}'..='\u{06dc}' // Qur'anic marks
                    | '\u{06df}'..='\u{06e4}'
                    | '\u{06e5}' | '\u{06e6}' // small waw / yeh
                    | '\u{06e7}' | '\u{06e8}'
                    | '\u{06ea}'..='\u{06ed}'
                    | '\u{0888}' // raised round dot (Sk, round 28)
                    | '\u{0897}' // ARABIC PEPET (Unicode 16)
                    | '\u{0898}'..='\u{089c}' // Arabic marks (Ext-B)
                    | '\u{089e}'..='\u{089f}' // (U+089D: superscript alef)
                    | '\u{08c9}' // small Farsi yeh (Lm, round 28)
                    | '\u{08ca}'..='\u{08e1}' // Arabic marks (Ext-A)
                    | '\u{08e3}'..='\u{08ff}'
                    | '\u{17b4}' | '\u{17b5}' // Khmer inherent vowels
                    | '\u{180b}'..='\u{180d}' // Mongolian FVS 1-3
                    | '\u{180e}' // Mongolian vowel separator
                    | '\u{180f}' // Mongolian FVS 4
                    | '\u{200b}'..='\u{200d}' // ZWSP / ZWNJ / ZWJ
                    | '\u{2061}'..='\u{2064}' // invisible operators
                    | '\u{206a}'..='\u{206f}' // deprecated format
                    // Conjoiner/filler points (round 30,
                    // simple item 5; JS label edges learned
                    // them in round 29): not default-ignorable,
                    // so nothing above catches them, yet on a
                    // «بنها»/«مصر» edge or inside the word they
                    // render as invisible padding. Stripped
                    // for this comparison ONLY — the general
                    // `validate` is deliberately not widened.
                    | '\u{2d7f}' // Tifinagh consonant joiner
                    // Symbol dots/tah/wasla (Sk, round 28)
                    | '\u{fbb2}'..='\u{fbc2}'
                    | '\u{fc5e}'..='\u{fc62}' // shadda+diacritic forms
                    | '\u{fcf2}'..='\u{fcf4}' // shadda+diacritic medial
                    | '\u{fe00}'..='\u{fe0f}' // variation selectors
                    | '\u{fe70}'..='\u{fe72}' // diacritic presentation
                    | '\u{fe74}'
                    | '\u{fe76}'..='\u{fe7f}'
                    | '\u{fff9}'..='\u{fffb}' // annotation anchors
                    // Small yeh barree (Lm, Unicode 17,
                    // round 28; sister of U+06E6 above)
                    | '\u{10ec5}'
                    | '\u{10ec9}'..='\u{10ecf}' // Qur'anic marks (Ext-C)
                    // U+10EFC COMBINING ALEF OVERLAY is
                    // stripped, not dagger-folded (round
                    // 27): «بنها\u{10efc}»/«بنه\u{10efc}ا»
                    // are guarded, «بنه\u{10efc}» alone is
                    // not (visible alef stroke, cf. U+0674).
                    | '\u{10ef0}'..='\u{10eff}' // small marks (Ext-C)
                    | '\u{1107f}' // Brahmi number joiner (r30)
                    | '\u{11a47}' // Zanabazar subjoiner (r30)
                    | '\u{11a99}' // Soyombo subjoiner (r30)
                    | '\u{11f42}' // Kawi conjoiner (r30)
                    | '\u{13430}'..='\u{1343f}' // hieroglyph format
                    // Egyptian hieroglyph blanks (round 31,
                    // simple item 1; JS label edges learned
                    // them in round 30): Lo spacing fillers
                    // with no glyph, just past the format
                    // range above, so nothing above catches
                    // them, yet JS trims them from a
                    // «بنها»/«مصر» label's edges and displays
                    // Benha. Stripped for this comparison
                    // ONLY — the general `validate` is
                    // deliberately not widened, and the
                    // Hangul/braille blank fillers
                    // (U+115F/U+3164/U+2800) stay unstripped:
                    // an accepted documented limit since
                    // round 24, not reopened here.
                    | '\u{13441}' // FULL BLANK
                    | '\u{13442}' // HALF BLANK
                    | '\u{16fe4}' // Khitan filler (round 30)
                    | '\u{1bca0}'..='\u{1bca3}' // shorthand format
                    | '\u{1d173}'..='\u{1d182}' // musical format
                    | '\u{e0001}'..='\u{e007f}' // tag characters
                    | '\u{e0100}'..='\u{e01ef}' // VS supplement
            )
        }
        // Every form that folds to ا below, the dagger/
        // subscript alef themselves and U+FC63 included:
        // a dagger alef right before one of these is the
        // redundant mark on an alef already written.
        fn is_alef_form(c: char) -> bool {
            matches!(
                c,
                'ا' | 'آ' | 'أ' | 'إ'
                    | '\u{0656}' // subscript alef
                    | '\u{0670}' // superscript alef
                    | '\u{0671}'
                    ..='\u{0673}'
                    | '\u{0675}'
                    | '\u{0870}'..='\u{0882}' // alef + attached mark
                    | '\u{089d}' // superscript alef mokhassas
                    | '\u{08ad}' // low alef
                    | '\u{fb50}' | '\u{fb51}' // alef wasla forms
                    | '\u{fc63}' // shadda+superscript alef
                    | '\u{fd3c}' | '\u{fd3d}' // alef+fathatan
                    | '\u{fe81}' | '\u{fe82}' // آ
                    | '\u{fe83}' | '\u{fe84}' // أ
                    | '\u{fe87}' | '\u{fe88}' // إ
                    | '\u{fe8d}' | '\u{fe8e}' // ا
            )
        }
        // Expansion, not filter_map: a ligature folds to
        // TWO (or three) letters (round 24, simple item 7).
        let chars: Vec<char> = js_collapse_spaces(s).chars().collect();
        let mut out = String::with_capacity(s.len());
        for (i, &c) in chars.iter().enumerate() {
            // Rounds 25–26: a superscript/subscript alef
            // (U+089D included, round 26; or the dagger
            // part of U+FC63/U+FCD9/U+FC5C)
            // folds to ا unless the next significant
            // character — stripped characters in between
            // do not count — is itself an alef form, in
            // which case it drops («بنهٰ»/«بنهٰا» both read
            // بنها; «ب\u{0670}نها» reads بانها).
            let alef_follows = matches!(
                c,
                '\u{0656}' | '\u{0670}' | '\u{089d}' | '\u{fc5c}' | '\u{fc63}' | '\u{fcd9}'
            ) && chars[i + 1..]
                .iter()
                .copied()
                .find(|&next| !is_stripped(next))
                .is_some_and(is_alef_form);
            match c {
                _ if is_stripped(c) => {}
                // Superscript/subscript alef (U+089D
                // included, round 26), and the
                // shadda+superscript-alef ligature U+FC63
                // (its shadda strips with the marks).
                '\u{0656}' | '\u{0670}' | '\u{089d}' | '\u{fc63}' => {
                    if !alef_follows {
                        out.push('ا');
                    }
                }
                // ه/ر + superscript-alef ligatures: the
                // base letter always stays, the dagger
                // part follows the rule above (so
                // «مص\u{fc5c}» reads مصرا, not مصر).
                '\u{fcd9}' => {
                    out.push('ه');
                    if !alef_follows {
                        out.push('ا');
                    }
                }
                '\u{fc5c}' => {
                    out.push('ر');
                    if !alef_follows {
                        out.push('ا');
                    }
                }
                // Alef folding, as in `normalize_country`,
                // plus the wasla/high-hamza alef forms, the
                // alefs with attached marks U+0870–U+0882
                // (round 26) and the low alef U+08AD
                // (round 25).
                'آ' | 'أ' | 'إ' | '\u{0671}'..='\u{0673}'
                | '\u{0675}' | '\u{0870}'..='\u{0882}'
                | '\u{08ad}' => out.push('ا'),
                // Arabic presentation forms of the بنها/مصر
                // letters (isolated/final/initial/medial),
                // folded to the base letter; the alef
                // variants fold straight to ا.
                '\u{fb50}' | '\u{fb51}' // alef wasla forms
                | '\u{fd3c}' | '\u{fd3d}' // alef+fathatan ligature
                | '\u{fe81}' | '\u{fe82}' // آ
                | '\u{fe83}' | '\u{fe84}' // أ
                | '\u{fe87}' | '\u{fe88}' // إ
                | '\u{fe8d}' | '\u{fe8e}' => out.push('ا'),
                '\u{fe8f}'..='\u{fe92}' => out.push('ب'),
                '\u{fead}' | '\u{feae}' => out.push('ر'),
                '\u{feb9}'..='\u{febc}' => out.push('ص'),
                '\u{fee1}'..='\u{fee4}' => out.push('م'),
                '\u{fee5}'..='\u{fee8}' => out.push('ن'),
                '\u{fee9}'..='\u{feec}' => out.push('ه'),
                // Presentation ligatures composed solely of
                // بنها/مصر letters, folded to their letters.
                '\u{fc08}' | '\u{fc6c}' | '\u{fc9f}'
                | '\u{fce1}' => out.push_str("بم"),
                '\u{fc21}' | '\u{fcb3}' => out.push_str("صم"),
                '\u{fc48}' | '\u{fc89}' | '\u{fcd1}' => out.push_str("مم"),
                '\u{fc4e}' | '\u{fc8c}' | '\u{fcd5}'
                | '\u{fcee}' => out.push_str("نم"),
                '\u{fc52}' | '\u{fcd8}' => out.push_str("هم"),
                '\u{fc6a}' => out.push_str("بر"),
                '\u{fc6d}' => out.push_str("بن"),
                '\u{fc88}' => out.push_str("ما"),
                '\u{fc8a}' => out.push_str("نر"),
                '\u{fc8d}' => out.push_str("نن"),
                '\u{fca0}' | '\u{fce2}' => out.push_str("به"),
                '\u{fcd6}' | '\u{fcef}' => out.push_str("نه"),
                '\u{fd0f}' | '\u{fd2b}' => out.push_str("صر"),
                '\u{fd66}' | '\u{fdc5}' => out.push_str("صمم"),
                '\u{fd94}' => out.push_str("همم"),
                other => out.push(other),
            }
        }
        out
    }
    if !same_country(&fold(country), "Egypt") {
        return false;
    }
    let city = fold(city);
    city.eq_ignore_ascii_case("Benha") || city == "بنها"
}

/// True only when BOTH names are known countries and they
/// differ (round 6 item 6 rejection rule). An unknown alias
/// on either side is not a proven mismatch.
pub fn country_mismatch(requested: &str, verified: &str) -> bool {
    matches!(
        (country_identity(requested), country_identity(verified)),
        (Some(a), Some(b)) if a != b
    )
}

/// Country key for an IANA timezone (geolocation syncs), exact
/// mirror of src/i18n.js TZ_COUNTRY including legacy aliases.
pub fn country_for_timezone(tz: &str) -> Option<&'static str> {
    Some(match tz {
        "Africa/Cairo" | "Egypt" => "egypt",
        "Asia/Riyadh" => "saudi arabia",
        "Asia/Dubai" => "united arab emirates",
        "Asia/Qatar" => "qatar",
        "Asia/Kuwait" => "kuwait",
        "Asia/Muscat" => "oman",
        "Asia/Bahrain" => "bahrain",
        "Asia/Baghdad" => "iraq",
        "Asia/Damascus" => "syria",
        "Asia/Beirut" => "lebanon",
        "Asia/Jerusalem" | "Asia/Hebron" | "Asia/Gaza" => "palestine",
        "Asia/Amman" => "jordan",
        "Asia/Aden" => "yemen",
        "Africa/Khartoum" => "sudan",
        "Africa/Tripoli" | "Libya" => "libya",
        "Africa/Casablanca" => "morocco",
        "Africa/Algiers" => "algeria",
        "Africa/Tunis" => "tunisia",
        "Europe/Istanbul" | "Asia/Istanbul" | "Turkey" => "turkey",
        "Asia/Jakarta" | "Asia/Makassar" | "Asia/Jayapura" | "Asia/Pontianak"
        | "Asia/Ujung_Pandang" => "indonesia",
        "Asia/Kuala_Lumpur" | "Asia/Kuching" => "malaysia",
        "Asia/Singapore" | "Singapore" => "singapore",
        "Asia/Karachi" => "pakistan",
        "Asia/Dhaka" | "Asia/Dacca" => "bangladesh",
        "Asia/Kolkata" | "Asia/Calcutta" => "india",
        "Asia/Kabul" => "afghanistan",
        "Asia/Tehran" | "Iran" => "iran",
        "Europe/Paris" => "france",
        "Europe/Lisbon" | "Atlantic/Madeira" | "Atlantic/Azores" | "Portugal" => "portugal",
        "Europe/Kaliningrad" | "Europe/Moscow" | "Europe/Kirov" | "Europe/Samara"
        | "Europe/Volgograd" | "Europe/Saratov" | "Europe/Astrakhan" | "Europe/Ulyanovsk"
        | "Asia/Yekaterinburg" | "Asia/Omsk" | "Asia/Novosibirsk" | "Asia/Barnaul"
        | "Asia/Tomsk" | "Asia/Novokuznetsk" | "Asia/Krasnoyarsk" | "Asia/Irkutsk"
        | "Asia/Chita" | "Asia/Yakutsk" | "Asia/Khandyga" | "Asia/Vladivostok"
        | "Asia/Ust-Nera" | "Asia/Magadan" | "Asia/Sakhalin" | "Asia/Srednekolymsk"
        | "Asia/Kamchatka" | "Asia/Anadyr" | "W-SU" => "russia",
        "America/Yellowknife" => "canada",
        "Pacific/Honolulu" => "united states",
        // US territories (round 8, medium item 3): mirror
        // of src/i18n.js TZ_COUNTRY — coordinates in Guam /
        // Saipan / Pago Pago / Puerto Rico / US Virgin
        // Islands carry the sovereign country, so the auto
        // method by timezone is ISNA (2), matching a city
        // search naming the territory itself.
        "Pacific/Guam"
        | "Pacific/Saipan"
        | "Pacific/Pago_Pago"
        | "America/Puerto_Rico"
        | "America/St_Thomas" => "united states",
        "America/Atka" | "America/Fort_Wayne" | "America/Knox_IN" | "America/Shiprock"
        | "America/Virgin" => "united states",
        "America/Ensenada" | "America/Santa_Isabel" => "mexico",
        _ => return None,
    })
}

/// America/* zones that are actually North America (USA,
/// Canada, Mexico) -> ISNA (2). Every other America/* zone
/// (South/Central America, Caribbean) falls through to MWL:
/// Sao_Paulo is not ISNA territory (round 4, item 14). Exact
/// mirror of src/i18n.js NORTH_AMERICA_TIMEZONES.
const NORTH_AMERICA_TIMEZONES: &[&str] = &[
    "America/Adak",
    "America/Anchorage",
    "America/Boise",
    "America/Chicago",
    "America/Denver",
    "America/Detroit",
    "America/Indiana/Indianapolis",
    "America/Indiana/Knox",
    "America/Indiana/Marengo",
    "America/Indiana/Petersburg",
    "America/Indiana/Tell_City",
    "America/Indiana/Vevay",
    "America/Indiana/Vincennes",
    "America/Indiana/Winamac",
    "America/Indianapolis",
    "America/Juneau",
    "America/Kentucky/Louisville",
    "America/Kentucky/Monticello",
    "America/Los_Angeles",
    "America/Louisville",
    "America/Menominee",
    "America/Metlakatla",
    "America/New_York",
    "America/Nome",
    "America/North_Dakota/Beulah",
    "America/North_Dakota/Center",
    "America/North_Dakota/New_Salem",
    "America/Phoenix",
    "America/Puerto_Rico",
    "America/Sitka",
    "America/St_Thomas",
    "America/Yakutat",
    "America/Atka",
    "America/Fort_Wayne",
    "America/Knox_IN",
    "America/Shiprock",
    "America/Virgin",
    "America/Atikokan",
    "America/Blanc-Sablon",
    "America/Cambridge_Bay",
    "America/Coral_Harbour",
    "America/Creston",
    "America/Dawson",
    "America/Dawson_Creek",
    "America/Edmonton",
    "America/Fort_Nelson",
    "America/Glace_Bay",
    "America/Goose_Bay",
    "America/Halifax",
    "America/Inuvik",
    "America/Iqaluit",
    "America/Moncton",
    "America/Montreal",
    "America/Nipigon",
    "America/Pangnirtung",
    "America/Rainy_River",
    "America/Rankin_Inlet",
    "America/Regina",
    "America/Resolute",
    "America/St_Johns",
    "America/Swift_Current",
    "America/Thunder_Bay",
    "America/Toronto",
    "America/Vancouver",
    "America/Whitehorse",
    "America/Winnipeg",
    "America/Yellowknife",
    "America/Bahia_Banderas",
    "America/Cancun",
    "America/Chihuahua",
    "America/Ciudad_Juarez",
    "America/Hermosillo",
    "America/Matamoros",
    "America/Mazatlan",
    "America/Merida",
    "America/Mexico_City",
    "America/Monterrey",
    "America/Ojinaga",
    "America/Tijuana",
    "America/Ensenada",
    "America/Santa_Isabel",
];

pub fn method_for_timezone(tz: &str) -> u32 {
    if let Some(country) = country_for_timezone(tz) {
        return method_for_country(country);
    }
    if NORTH_AMERICA_TIMEZONES.contains(&tz)
        || tz.starts_with("Canada/")
        || tz.starts_with("US/")
        || tz.starts_with("Mexico/")
        // Legacy POSIX North-America zones (no single country,
        // but unambiguously ISNA territory, round 5 item 7).
        || matches!(
            tz,
            "Navajo" | "EST" | "EST5EDT" | "CST6CDT" | "MST" | "MST7MDT" | "PST8PDT" | "HST"
        )
        // US Pacific territories (round 7, simple item): a
        // city search "Guam, United States" already resolves
        // to ISNA via the country, so coordinates in the same
        // place must not fall back to MWL by timezone alone.
        || matches!(tz, "Pacific/Guam" | "Pacific/Saipan" | "Pacific/Pago_Pago")
    {
        return 2;
    }
    3
}

/// (timezone, country) pairs where a non-MWL country legitimately
/// applies even though the zone itself is not in
/// `country_for_timezone`: overseas territories whose sovereign
/// country's method a city search may correctly carry (French
/// overseas zones + France, US Pacific territories + USA), and
/// a few disputed/adjacent cases. Without these, clearing an
/// unverifiable country (below) would break those correct
/// combinations; with them, a genuinely wrong country (Berlin
/// coordinates + "egypt", round 5 item 7) is still cleared.
fn country_timezone_exception(tz: &str, country: &str) -> bool {
    // Identity-based, so official long forms count too
    // (round 6, simple item: "Noumea, French Republic" and
    // "Guam, United States of America" used to miss the
    // exception, lose their country, and fall back to MWL —
    // or be rejected outright by combine_months).
    let identity = country_identity(country);
    let is = |canonical: &str| identity == Some(canonical);
    match tz {
        // French overseas departments/collectivities.
        "America/Guadeloupe"
        | "America/Martinique"
        | "America/St_Barthelemy"
        | "America/Marigot"
        | "America/Cayenne"
        | "America/Miquelon"
        | "Indian/Reunion"
        | "Indian/Mayotte"
        | "Indian/Kerguelen"
        | "Pacific/Noumea"
        | "Pacific/Tahiti"
        | "Pacific/Marquesas"
        | "Pacific/Gambier"
        | "Pacific/Wallis" => is("france"),
        // US Pacific territories (Guam / Saipan / Pago Pago /
        // Puerto Rico / USVI / Honolulu are country-mapped
        // above since round 8; Midway / Wake / Johnston /
        // US/Samoa still need the exception to keep a correct
        // "United States" city-search country instead of
        // clearing it).
        "Pacific/Guam" | "Pacific/Saipan" | "Pacific/Pago_Pago" | "Pacific/Midway"
        | "Pacific/Wake" | "Pacific/Johnston" | "US/Samoa" => is("united states"),
        "Africa/El_Aaiun" => is("morocco"),
        "Asia/Famagusta" => is("turkey"),
        "Europe/Simferopol" => is("russia"),
        "Asia/Tel_Aviv" => is("palestine"),
        _ => false,
    }
}

/// The country that may be persisted alongside `timezone`
/// (round 5, item 7). A zone known to belong to one country
/// wins outright. Otherwise a country whose method is the MWL
/// default (3) is kept as-is — Germany/UK/Brazil beside their
/// own unmapped zones is correct and method-neutral — and a
/// country whose method matches a method-known zone (Canada
/// beside America/Toronto) is kept. But a non-MWL country
/// beside a zone that cannot verify it (Berlin + "egypt") is
/// CLEARED instead of being saved forever: it would otherwise
/// pin the wrong auto method on every future fetch, because
/// no corrective refetch can ever trigger for an unmapped
/// zone. Territory exceptions above keep correct non-MWL
/// combinations. Applied at every persistence boundary this
/// module owns (cache load/save/merge, saved location) and by
/// aladhan when building a fresh cache, so lib.rs hints built
/// from stored state can no longer resurrect the wrong country.
pub fn verified_country_for_timezone(country: Option<&str>, timezone: &str) -> Option<String> {
    if let Some(known) = country_for_timezone(timezone) {
        // Keep the caller's own form when it already names the
        // known country ("Egypt" stays "Egypt", not "egypt")
        // — including official/Arabic forms and US territory
        // names beside their own zones ("Guam" beside
        // Pacific/Guam, "United States of America" beside
        // Pacific/Guam; round 8, medium item 3). The method
        // guard keeps an identity-only alias that drives no
        // method of its own ("America") canonicalizing to
        // the known country instead of pinning MWL.
        if let Some(country) = country {
            let country = js_collapse_spaces(country);
            if (normalize_country(&country) == known || country_identity(&country) == Some(known))
                && method_for_country(&country) == method_for_country(known)
            {
                return Some(country);
            }
        }
        return Some(known.to_string());
    }
    let country = js_collapse_spaces(country?);
    if country.is_empty() {
        return None;
    }
    let country_method = method_for_country(&country);
    let tz_method = method_for_timezone(timezone);
    if country_timezone_exception(timezone, &country) {
        return Some(country);
    }
    if tz_method != 3 {
        // A method-known zone verifies the method, if not the
        // exact country: Canada/USA/Mexico beside Toronto all
        // stay (same ISNA method), but Germany beside Adak or
        // Egypt beside Toronto is a wrong country and clears.
        return (tz_method == country_method).then_some(country);
    }
    // Unmapped/MWL zone: an MWL country beside its own zone
    // (Germany/Berlin, Brazil/Sao_Paulo) is correct and
    // method-neutral, so it stays; a non-MWL country the zone
    // cannot verify (Egypt/Berlin) clears.
    (country_method == 3).then_some(country)
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            scale: default_scale(),
            autostart: true,
            autostart_registered: false,
            tray_visible: true,
            autostart_error: None,
            tray_error: None,
            reminder_enabled: false,
            asr_school: 0,
            reminder_last: None,
            adhan_enabled: true,
            adhan_prayers: AdhanPrayers::default(),
            adhan_volume: default_volume(),
            prayer_notification_enabled: true,
            dst_mode: default_dst_mode(),
            adhan_last: None,
            prayer_notification_last: None,
            update_notified_version: None,
            calc_method: None,
            language: default_language(),
            offsets: Offsets::default(),
            hijri_adjust: 0,
            muezzin: default_muezzin(),
            theme: default_theme(),
            settings_theme: Some(default_theme()),
            font_scale: 1.0,
            ramadan_mode: default_ramadan_mode(),
            ramadan_reminder: false,
            high_lat_rule: default_high_lat(),
            shortcut_toggle: default_shortcut_toggle(),
            shortcut_stop: default_shortcut_stop(),
            shortcut_error: None,
            update_auto_check: true,
            tracking_enabled: false,
            tracking: std::collections::BTreeMap::new(),
            monitor_name: None,
            saved_location: None,
        }
    }
}

impl Settings {
    fn clean(mut self) -> Self {
        self.scale = if self.scale.is_finite() {
            self.scale.clamp(0.35, 2.5)
        } else {
            1.0
        };
        // Error strings are displayed in the panel: strip control
        // and bidi/format characters so a planted value can never
        // fake extra lines or reorder the UI (item 10).
        for err in [&mut self.autostart_error, &mut self.tray_error] {
            *err = err
                .take()
                .map(|e| {
                    e.chars()
                        .filter(|c| !c.is_control() && !is_bidi_format_control(*c))
                        .take(300)
                        .collect::<String>()
                })
                .filter(|e| !e.trim().is_empty());
        }
        if self.asr_school > 1 {
            self.asr_school = 0;
        }
        // Dedupe keys / notified version are printed in the
        // import summary: a key carrying CR/LF or bidi controls
        // could forge a summary line (item 10), so any key with
        // unsafe or whitespace characters is dropped outright
        // (a dropped dedupe key only risks one repeat notice).
        for key in [
            &mut self.reminder_last,
            &mut self.adhan_last,
            &mut self.prayer_notification_last,
            &mut self.update_notified_version,
        ] {
            *key = key.take().filter(|k| {
                k.len() <= 64
                    && !k.trim().is_empty()
                    && !has_unsafe_display_chars(k)
                    && !k.chars().any(is_js_whitespace)
            });
        }
        self.adhan_volume = if self.adhan_volume.is_finite() {
            self.adhan_volume.clamp(0.0, 1.0)
        } else {
            default_volume()
        };
        if self.dst_mode != "on" && self.dst_mode != "off" {
            self.dst_mode = default_dst_mode();
        }
        if self.calc_method.is_some_and(|m| !valid_method(m)) {
            self.calc_method = None;
        }
        if !LANGUAGES.contains(&self.language.as_str()) {
            self.language = default_language();
        }
        if self.ramadan_mode != "on" && self.ramadan_mode != "off" {
            self.ramadan_mode = default_ramadan_mode();
        }
        if self.high_lat_rule != "seventh" && self.high_lat_rule != "middle" {
            self.high_lat_rule = default_high_lat();
        }
        // An explicitly empty shortcut means DISABLED (audit 23): it
        // must never silently revert to the default. Only an overlong
        // (invalid) value falls back to the default. Contract for
        // lib.rs: register_shortcuts must skip empty accelerators,
        // and duplicate/dangerous-accelerator checks live there.
        self.shortcut_toggle = self.shortcut_toggle.trim().to_string();
        if self.shortcut_toggle.len() > 64 {
            self.shortcut_toggle = default_shortcut_toggle();
        }
        self.shortcut_stop = self.shortcut_stop.trim().to_string();
        if self.shortcut_stop.len() > 64 {
            self.shortcut_stop = default_shortcut_stop();
        }
        // A shortcut carrying control/bidi characters is not a
        // real accelerator and must not reach a summary/dialog:
        // disable it (empty) rather than substituting a default
        // the user never chose (item 10).
        for shortcut in [&mut self.shortcut_toggle, &mut self.shortcut_stop] {
            if has_unsafe_display_chars(shortcut) {
                shortcut.clear();
            }
        }
        self.shortcut_error = self
            .shortcut_error
            .take()
            .map(|e| {
                e.chars()
                    .filter(|c| !c.is_control() && !is_bidi_format_control(*c))
                    .take(300)
                    .collect::<String>()
            })
            .filter(|e| !e.trim().is_empty());
        for v in [
            &mut self.offsets.fajr,
            &mut self.offsets.sunrise,
            &mut self.offsets.dhuhr,
            &mut self.offsets.asr,
            &mut self.offsets.maghrib,
            &mut self.offsets.isha,
        ] {
            *v = (*v).clamp(-30, 30);
        }
        // Mirror JS normalizeSettings exactly (round 6, simple
        // item): only exactly -1/+1 survive; any other value
        // (5, -2, ...) is invalid input and becomes 0, it is
        // NOT clamped to +-1. The JS test asserts 5 -> 0; the
        // old Rust clamp made the mirrors disagree.
        self.hijri_adjust = match self.hijri_adjust {
            -1 | 1 => self.hijri_adjust,
            _ => 0,
        };
        // Whitelist, not just a length bound (item 10): the old
        // check let `muezzin: "x\n• الموقع: بنها"` through to be
        // printed literally in the import-confirmation summary.
        if !MUEZZIN_IDS.contains(&self.muezzin.as_str()) {
            self.muezzin = default_muezzin();
        }
        if !THEMES.contains(&self.theme.as_str()) {
            self.theme = default_theme();
        }
        // Migration + whitelist: absent/invalid settings
        // theme inherits the widget theme (old records
        // keep their one chosen look in both windows).
        self.settings_theme = Some(
            self.settings_theme
                .take()
                .filter(|t| THEMES.contains(&t.as_str()))
                .unwrap_or_else(|| self.theme.clone()),
        );
        self.font_scale = if self.font_scale.is_finite() {
            self.font_scale.clamp(0.85, 1.3)
        } else {
            1.0
        };
        // Monitor name: bounded, no control characters; anything else
        // means "automatic" rather than a truncated (wrong) name.
        self.monitor_name = self
            .monitor_name
            .take()
            .and_then(|name| clean_monitor_name(&name));
        // Saved location: full validation or dropped to None — a
        // corrupt coordinate/timezone must never be applied, and
        // dropping it must not touch any other setting.
        self.saved_location = self.saved_location.take().and_then(|loc| loc.normalized());
        // Tracking: only real calendar dates, bounded growth (oldest
        // pruned first; BTreeMap keys sort chronologically).
        self.tracking.retain(|k, _| valid_date_key(k));
        while self.tracking.len() > MAX_TRACKING_DAYS {
            let oldest = self.tracking.keys().next().cloned();
            match oldest {
                Some(k) => {
                    self.tracking.remove(&k);
                }
                None => break,
            }
        }
        self
    }
}

/// Parse settings JSON with migration-safe, PER-FIELD tolerant defaults:
/// each field is extracted independently, so one wrong-typed field can
/// never reset the others — critically, an explicit `autostart: false`
/// survives a corrupt sibling field and is never silently re-enabled.
/// Corrupt/non-object input falls back to defaults rather than failing
/// startup. Mirrored for the plain-browser dev path in
/// `src/settings.js` (same cases tested both sides); the Rust copy is
/// authoritative in the shipped app.
pub fn parse_settings(raw: &str) -> Settings {
    let value: serde_json::Value = serde_json::from_str(raw).unwrap_or(serde_json::Value::Null);
    let get = |key: &str| value.get(key);
    // Default-true fields (round 12): MISSING keeps the
    // migration default (true), an explicit bool is honoured,
    // but a present WRONG-TYPED value ("false", 0, null, ...)
    // must never re-activate a dangerous/opt-out-able feature:
    // it reads as false, the safe side. The old not_false
    // turned `"autostart": "false"` into true.
    let not_false = |key: &str| match get(key) {
        None => true,
        Some(serde_json::Value::Bool(b)) => *b,
        Some(_) => false,
    };
    let string = |key: &str| {
        get(key)
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty())
    };
    // Shortcuts: an explicit "" is a deliberate disable and must
    // survive parsing; only a MISSING field defaults. A present
    // wrong-typed value (round 12) disables instead of
    // resurrecting the default global shortcut.
    let shortcut = |key: &str, default: fn() -> String| match get(key) {
        None => default(),
        Some(v) => v.as_str().map(|s| s.to_string()).unwrap_or_default(),
    };
    Settings {
        scale: get("scale")
            .and_then(|v| v.as_f64())
            .filter(|s| s.is_finite())
            .unwrap_or_else(default_scale),
        autostart: not_false("autostart"),
        autostart_registered: matches!(
            get("autostart_registered"),
            Some(serde_json::Value::Bool(true))
        ),
        tray_visible: not_false("tray_visible"),
        autostart_error: string("autostart_error"),
        tray_error: string("tray_error"),
        reminder_enabled: matches!(get("reminder_enabled"), Some(serde_json::Value::Bool(true))),
        asr_school: get("asr_school")
            .and_then(|v| v.as_u64())
            .filter(|v| *v <= 1)
            .unwrap_or(0) as u32,
        reminder_last: string("reminder_last"),
        adhan_enabled: not_false("adhan_enabled"),
        adhan_prayers: parse_adhan_prayers(get("adhan_prayers")),
        // Present-but-wrong-typed volume reads as 0, never the
        // loud default (round 12, same family as not_false).
        adhan_volume: match get("adhan_volume") {
            None => default_volume(),
            Some(v) => v.as_f64().filter(|v| v.is_finite()).unwrap_or(0.0),
        },
        prayer_notification_enabled: not_false("prayer_notification_enabled"),
        dst_mode: string("dst_mode").unwrap_or_else(default_dst_mode),
        adhan_last: string("adhan_last"),
        prayer_notification_last: string("prayer_notification_last"),
        update_notified_version: string("update_notified_version"),
        // Range-check BEFORE narrowing: 2^32+4 must not wrap to
        // method 4 (audit round 3, silent numeric conversions).
        calc_method: get("calc_method")
            .and_then(|v| v.as_u64())
            .and_then(|v| u32::try_from(v).ok())
            .filter(|m| valid_method(*m)),
        language: string("language").unwrap_or_else(default_language),
        offsets: parse_offsets(get("offsets")),
        // JS mirror: only exactly -1/+1 survive, everything
        // else (including huge values, checked in i64 before
        // any narrowing) becomes 0 — never clamped, never
        // wrapped into a valid-looking adjustment.
        hijri_adjust: match get("hijri_adjust").and_then(|v| v.as_i64()) {
            Some(-1) => -1,
            Some(1) => 1,
            _ => 0,
        },
        muezzin: string("muezzin").unwrap_or_else(default_muezzin),
        theme: string("theme").unwrap_or_else(default_theme),
        settings_theme: string("settings_theme"),
        font_scale: get("font_scale")
            .and_then(|v| v.as_f64())
            .filter(|v| v.is_finite())
            .unwrap_or(1.0),
        ramadan_mode: string("ramadan_mode").unwrap_or_else(default_ramadan_mode),
        ramadan_reminder: matches!(get("ramadan_reminder"), Some(serde_json::Value::Bool(true))),
        high_lat_rule: string("high_lat_rule").unwrap_or_else(default_high_lat),
        shortcut_toggle: shortcut("shortcut_toggle", default_shortcut_toggle),
        shortcut_stop: shortcut("shortcut_stop", default_shortcut_stop),
        shortcut_error: string("shortcut_error"),
        update_auto_check: not_false("update_auto_check"),
        tracking_enabled: matches!(get("tracking_enabled"), Some(serde_json::Value::Bool(true))),
        tracking: parse_tracking(get("tracking")),
        monitor_name: string("monitor_name"),
        saved_location: parse_saved_location(get("saved_location")),
    }
    .clean()
}

/// Per-field tolerant `SavedLocation` parse: any wrong type or
/// invalid value (out-of-range/non-finite coordinates, garbage or
/// unconfirmed-empty timezone, identity/engine coordinate mismatch,
/// control characters) drops the whole saved location to `None`
/// while every other setting survives. A missing `name` derives
/// from the location label; a missing `timezone` is only acceptable
/// with `timezone_provisional: true` (unknown offline). A city
/// identity with both coordinates absent/null is the durable
/// identity-only shape and parses; the Aladhan placeholder pair
/// on a city identity heals to that shape (older builds saved
/// it on every city search) instead of dropping the place.
fn parse_saved_location(raw: Option<&serde_json::Value>) -> Option<SavedLocation> {
    let obj = raw?.as_object()?;
    let location: Location = serde_json::from_value(obj.get("location")?.clone()).ok()?;
    // Optional fields may be absent, but if present they must have
    // the right type — a wrong-typed `timezone_provisional` must
    // not silently read as "confirmed", nor a wrong-typed `name`
    // silently derive.
    let opt_string = |key: &str| -> Option<Option<String>> {
        match obj.get(key) {
            None | Some(serde_json::Value::Null) => Some(None),
            Some(v) => v.as_str().map(|s| Some(s.to_string())),
        }
    };
    let name = opt_string("name")?.unwrap_or_else(|| location.label());
    let timezone = opt_string("timezone")?.unwrap_or_default();
    let country = opt_string("country")?;
    let timezone_provisional = match obj.get("timezone_provisional") {
        None => false,
        Some(serde_json::Value::Bool(b)) => *b,
        Some(_) => return None,
    };
    // Coordinate pair: both numbers, or both absent/null
    // (identity-only city). A wrong-typed or lone half
    // drops the record, never poses as absent.
    let opt_coord = |key: &str| -> Option<Option<f64>> {
        match obj.get(key) {
            None | Some(serde_json::Value::Null) => Some(None),
            Some(v) => v.as_f64().map(Some),
        }
    };
    let (latitude, longitude) = match (opt_coord("latitude")?, opt_coord("longitude")?) {
        (Some(lat), Some(lng))
            if matches!(location, Location::City { .. }) && is_placeholder_coords(lat, lng) =>
        {
            (None, None)
        }
        pair => pair,
    };
    SavedLocation::new(
        name,
        location,
        latitude,
        longitude,
        timezone,
        timezone_provisional,
        country,
    )
    .ok()
}

/// Per-entry tolerant tracking parse: one corrupt day (or one
/// wrong-typed check inside a day) must not drop the whole record.
/// Invalid date keys are skipped here and again in clean().
fn parse_tracking(raw: Option<&serde_json::Value>) -> BTreeMap<String, TrackingDay> {
    let mut out = BTreeMap::new();
    let Some(obj) = raw.and_then(|v| v.as_object()) else {
        return out;
    };
    for (key, value) in obj {
        if !valid_date_key(key) {
            continue;
        }
        let Some(day) = value.as_object() else {
            continue;
        };
        let check = |name: &str| matches!(day.get(name), Some(serde_json::Value::Bool(true)));
        out.insert(
            key.clone(),
            TrackingDay {
                fajr: check("fajr"),
                dhuhr: check("dhuhr"),
                asr: check("asr"),
                maghrib: check("maghrib"),
                isha: check("isha"),
            },
        );
    }
    out
}

/// Settings backup envelope validation (export/import). Versioned;
/// unknown fields ignored by parse_settings, wrong app/version rejected.
/// Size-capped here as well as at the dialog read site (lib.rs should
/// check the file length BEFORE reading it into memory, and its cap
/// must accommodate MAX_TRACKING_DAYS of tracking, ~300 KB).
pub fn parse_backup(raw: &str) -> Result<Settings, String> {
    if raw.len() > MAX_BACKUP_BYTES {
        return Err("invalid_backup".into());
    }
    let value: serde_json::Value = serde_json::from_str(raw).map_err(|_| "invalid_backup")?;
    if value.get("app").and_then(|v| v.as_str()) != Some("meeqat") {
        return Err("invalid_backup".into());
    }
    let version = value.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
    if version == 0 || version > 1 {
        return Err("unsupported_backup_version".into());
    }
    let settings = value.get("settings").ok_or("invalid_backup")?;
    if !settings.is_object() {
        return Err("invalid_backup".into());
    }
    // An overlong shortcut in a backup is an explicit import
    // error, never a silent revert to the default (audit round 3):
    // parse_settings/clean would otherwise substitute the default
    // before lib.rs's import validator ever sees the value, and a
    // shared backup could hijack Ctrl+Alt+M/S without a note.
    for key in ["shortcut_toggle", "shortcut_stop"] {
        if let Some(shortcut) = settings.get(key).and_then(|v| v.as_str()) {
            if shortcut.trim().len() > 64 {
                return Err("invalid_backup_shortcut".into());
            }
        }
    }
    Ok(parse_settings(&settings.to_string()))
}
pub fn make_backup(settings: &Settings) -> String {
    serde_json::json!({"app":"meeqat","version":1,"settings":settings}).to_string()
}

fn parse_offsets(raw: Option<&serde_json::Value>) -> Offsets {
    // Clamp in i64 BEFORE narrowing (same wrap hazard as
    // hijri_adjust): an out-of-range offset clamps to ±30, it
    // never wraps into a different in-range value.
    let get = |key: &str| {
        raw.and_then(|v| v.get(key))
            .and_then(|v| v.as_i64())
            .unwrap_or(0)
            .clamp(-30, 30) as i32
    };
    Offsets {
        fajr: get("fajr"),
        sunrise: get("sunrise"),
        dhuhr: get("dhuhr"),
        asr: get("asr"),
        maghrib: get("maghrib"),
        isha: get("isha"),
    }
}

fn parse_adhan_prayers(raw: Option<&serde_json::Value>) -> AdhanPrayers {
    // Missing object/field = migration default (true); a
    // present wrong-typed object or field reads as false
    // (round 12: `"adhan_prayers": {"fajr": "false"}` must
    // not re-enable the Fajr adhan).
    let not_false = |key: &str| match raw {
        None => true,
        Some(obj) if !obj.is_object() => false,
        Some(obj) => match obj.get(key) {
            None => true,
            Some(serde_json::Value::Bool(b)) => *b,
            Some(_) => false,
        },
    };
    AdhanPrayers {
        fajr: not_false("fajr"),
        dhuhr: not_false("dhuhr"),
        asr: not_false("asr"),
        maghrib: not_false("maghrib"),
        isha: not_false("isha"),
    }
}

/// "05:15" or Aladhan's "05:15 (EET)" -> minutes since midnight.
/// Whitespace is the JS set (see `is_js_whitespace`) so a
/// U+FEFF-prefixed value parses and a U+0085 one does not,
/// exactly as on the JS side.
pub fn parse_time_to_minutes(s: &str) -> Option<u32> {
    let head = js_trim(s)
        .split(is_js_whitespace)
        .next()
        .filter(|h| !h.is_empty())?;
    let (h, m) = head.split_once(':')?;
    // ASCII digits only (round 8, simple item 10):
    // parse::<u32>() accepts a leading '+', so "+5:+5"
    // used to normalize to "05:05" — junk the strict
    // parser below (parse_clock_minutes) rejects.
    if h.is_empty()
        || h.len() > 2
        || m.len() != 2
        || !h.bytes().all(|b| b.is_ascii_digit())
        || !m.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let h: u32 = h.parse().ok()?;
    let m: u32 = m.parse().ok()?;
    if h > 23 || m > 59 {
        return None;
    }
    Some(h * 60 + m)
}

pub fn normalize_time(s: &str) -> Option<String> {
    let mins = parse_time_to_minutes(s)?;
    Some(format!("{:02}:{:02}", mins / 60, mins % 60))
}

/// Strict clock parse mirroring `parseTimeToMinutes` in
/// src/logic.js exactly: optional surrounding whitespace, 1-2 digit
/// hour, exactly 2 digit minute, 00:00-23:59, nothing else. This
/// is deliberately stricter than `parse_time_to_minutes`, which
/// also strips Aladhan's " (EET)" suffix during normalization —
/// a stored day carrying that suffix (or a sign) is a day JS
/// rejects, so the mirror must reject it too.
fn parse_clock_minutes(s: &str) -> Option<i32> {
    // JS `s.trim()` semantics, not Rust's: U+FEFF is trimmed,
    // U+0085 is not (audit round 4, simple mirror item) — the
    // two parsers must accept exactly the same stored days.
    let (h, m) = js_trim(s).split_once(':')?;
    if h.is_empty()
        || h.len() > 2
        || m.len() != 2
        || !h.bytes().all(|b| b.is_ascii_digit())
        || !m.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let h: i32 = h.parse().ok()?;
    let m: i32 = m.parse().ok()?;
    if h > 23 || m > 59 {
        return None;
    }
    Some(h * 60 + m)
}

/// Minutes for [fajr, sunrise, dhuhr, asr, maghrib, isha] unwrapped
/// onto one timeline, or None if the day is not a plausible prayer
/// day. This is a LITERAL mirror of `dayMinutes` in src/logic.js:
/// the two validators must accept exactly the same days, or a
/// whole Aladhan month JS would display is rejected here as
/// `bad_response` and sync never completes (and vice versa).
/// The final rules, identical on both sides:
/// 1. Every event parses as a clock time 00:00-23:59
///    (`parse_clock_minutes`, the JS parser).
/// 2. Anchor (round 14, medium 6): the sequence is unwrapped
///    relative to itself first, then shifted whole so Dhuhr —
///    solar noon, the event that names the civil date — falls
///    on that date ([0, 1440)). No fixed noon rule for Fajr:
///    Fajr 12:20 before sunrise 12:40 / Dhuhr 13:00 is today,
///    while Fajr 23:10 before sunrise 06:00 / Dhuhr 12:00 is
///    the previous evening (-50). Values may go negative as
///    well as past 1439.
/// 3. Each later event takes the representative clock + 1440*k
///    whose gap from the previous event lies in [-60, 840]
///    minutes (unique when it exists: the interval is 900 wide,
///    representatives are 1440 apart). No such representative ->
///    invalid. The forward bound 840 (14h) rejects a reversed
///    pair presenting as a ~24h-minus-small gap; the backward
///    bound -60 is the largest reversal the user's own per-prayer
///    offsets can explain (neighbour -30 against +30 on a raw gap
///    of 0, e.g. Dhuhr/Asr sharing a minute on a short winter
///    day, or a sunrise offset crossing midnight backwards past
///    Fajr at Lulea in June): such a day stays valid with each
///    event at its true instant, even when two neighbours swap
///    order. A reversal beyond 60 minutes cannot come from
///    offsets and is corrupt data.
/// 4. Offset-feasibility: the unwrapped minutes must admit a
///    non-decreasing "raw" sequence within ±30 of each event
///    (the raw day before per-prayer offsets; a common DST shift
///    is absorbed in the raw sequence). Greedy earliest choice.
///    This rejects a descending staircase whose individual steps
///    each fit rule 3 but which no ordered raw day explains.
/// 5. Fajr->Isha span must lie in [60, 1800). A span of 24h or
///    more is NOT by itself implausible: Fairbanks on 21 June
///    with interval Isha (Umm Al-Qura/Gulf/Qatar) spans exactly
///    1440+ minutes, and manual offsets or Ramadan's +120 push a
///    long day further still — the honest ceiling is 30h. The
///    floor rejects a collapsed all-equal "day".
///
/// Equal neighbours are allowed throughout (gap 0).
pub fn unwrapped_day_minutes(day: &DayTimes) -> Option<[i32; 6]> {
    let seq = [
        &day.fajr,
        &day.sunrise,
        &day.dhuhr,
        &day.asr,
        &day.maghrib,
        &day.isha,
    ];
    let mut out = [0i32; 6];
    let mut prev: Option<i32> = None;
    // Greedy raw-sequence choice (rule 4).
    let mut raw_prev: Option<i32> = None;
    for (i, t) in seq.iter().enumerate() {
        let mut mins = parse_clock_minutes(t)?;
        if i > 0 {
            let prev = prev?;
            let mut gap = mins - prev;
            while gap > 840 {
                mins -= 1440;
                gap -= 1440;
            }
            while gap < -60 {
                mins += 1440;
                gap += 1440;
            }
            if !(-60..=840).contains(&gap) {
                return None;
            }
        }
        let raw = match raw_prev {
            None => mins - 30,
            Some(raw_prev) => (mins - 30).max(raw_prev),
        };
        if raw > mins + 30 {
            return None;
        }
        raw_prev = Some(raw);
        out[i] = mins;
        prev = Some(mins);
    }
    if out[5] - out[0] >= 1800 {
        return None;
    }
    if out[5] - out[0] < 60 {
        return None;
    }
    // Anchor shift (rule 2): Dhuhr onto the civil date.
    // div_euclid is floor division, matching JS Math.floor for
    // negative unwrapped values too.
    let shift = -1440 * out[2].div_euclid(1440);
    if shift != 0 {
        for mins in out.iter_mut() {
            *mins += shift;
        }
    }
    Some(out)
}

pub fn day_is_valid(day: &DayTimes) -> bool {
    unwrapped_day_minutes(day).is_some()
}

/// Every IANA timezone name (canonical zones + backward aliases
/// such as Asia/Calcutta and US/Eastern, excluding the non-zones
/// Factory/localtime), one per line. Snapshot generated 23 Dec
/// 2026 from the IANA tz database; there is no chrono-tz (or any
/// tz) dependency in Cargo.toml, so this embedded list is the
/// real-name check. LIMIT: it is a snapshot — a zone renamed or
/// added in a future tzdb release is rejected until this list is
/// refreshed. That fail-closed edge is deliberate: the previous
/// shape-only check let "Foo/Bar" through and the frontend then
/// silently fell back to a wrong UTC offset (audit round 3,
/// item 13). Refresh by regenerating from a current tzdata.
const IANA_TIMEZONES: &str = concat!(
    "Africa/Abidjan\nAfrica/Accra\nAfrica/Addis_Ababa\nAfrica/Algiers\nAfrica/Asmara\n",
    "Africa/Asmera\nAfrica/Bamako\nAfrica/Bangui\nAfrica/Banjul\nAfrica/Bissau\nAfrica/Blantyre\n",
    "Africa/Brazzaville\nAfrica/Bujumbura\nAfrica/Cairo\nAfrica/Casablanca\nAfrica/Ceuta\n",
    "Africa/Conakry\nAfrica/Dakar\nAfrica/Dar_es_Salaam\nAfrica/Djibouti\nAfrica/Douala\n",
    "Africa/El_Aaiun\nAfrica/Freetown\nAfrica/Gaborone\nAfrica/Harare\nAfrica/Johannesburg\n",
    "Africa/Juba\nAfrica/Kampala\nAfrica/Khartoum\nAfrica/Kigali\nAfrica/Kinshasa\nAfrica/Lagos\n",
    "Africa/Libreville\nAfrica/Lome\nAfrica/Luanda\nAfrica/Lubumbashi\nAfrica/Lusaka\n",
    "Africa/Malabo\nAfrica/Maputo\nAfrica/Maseru\nAfrica/Mbabane\nAfrica/Mogadishu\n",
    "Africa/Monrovia\nAfrica/Nairobi\nAfrica/Ndjamena\nAfrica/Niamey\nAfrica/Nouakchott\n",
    "Africa/Ouagadougou\nAfrica/Porto-Novo\nAfrica/Sao_Tome\nAfrica/Timbuktu\nAfrica/Tripoli\n",
    "Africa/Tunis\nAfrica/Windhoek\nAmerica/Adak\nAmerica/Anchorage\nAmerica/Anguilla\n",
    "America/Antigua\nAmerica/Araguaina\nAmerica/Argentina/Buenos_Aires\n",
    "America/Argentina/Catamarca\nAmerica/Argentina/ComodRivadavia\nAmerica/Argentina/Cordoba\n",
    "America/Argentina/Jujuy\nAmerica/Argentina/La_Rioja\nAmerica/Argentina/Mendoza\n",
    "America/Argentina/Rio_Gallegos\nAmerica/Argentina/Salta\nAmerica/Argentina/San_Juan\n",
    "America/Argentina/San_Luis\nAmerica/Argentina/Tucuman\nAmerica/Argentina/Ushuaia\n",
    "America/Aruba\nAmerica/Asuncion\nAmerica/Atikokan\nAmerica/Atka\nAmerica/Bahia\n",
    "America/Bahia_Banderas\nAmerica/Barbados\nAmerica/Belem\nAmerica/Belize\n",
    "America/Blanc-Sablon\nAmerica/Boa_Vista\nAmerica/Bogota\nAmerica/Boise\n",
    "America/Buenos_Aires\nAmerica/Cambridge_Bay\nAmerica/Campo_Grande\nAmerica/Cancun\n",
    "America/Caracas\nAmerica/Catamarca\nAmerica/Cayenne\nAmerica/Cayman\nAmerica/Chicago\n",
    "America/Chihuahua\nAmerica/Ciudad_Juarez\nAmerica/Coral_Harbour\nAmerica/Cordoba\n",
    "America/Costa_Rica\nAmerica/Coyhaique\nAmerica/Creston\nAmerica/Cuiaba\nAmerica/Curacao\n",
    "America/Danmarkshavn\nAmerica/Dawson\nAmerica/Dawson_Creek\nAmerica/Denver\n",
    "America/Detroit\nAmerica/Dominica\nAmerica/Edmonton\nAmerica/Eirunepe\nAmerica/El_Salvador\n",
    "America/Ensenada\nAmerica/Fort_Nelson\nAmerica/Fort_Wayne\nAmerica/Fortaleza\n",
    "America/Glace_Bay\nAmerica/Godthab\nAmerica/Goose_Bay\nAmerica/Grand_Turk\nAmerica/Grenada\n",
    "America/Guadeloupe\nAmerica/Guatemala\nAmerica/Guayaquil\nAmerica/Guyana\nAmerica/Halifax\n",
    "America/Havana\nAmerica/Hermosillo\nAmerica/Indiana/Indianapolis\nAmerica/Indiana/Knox\n",
    "America/Indiana/Marengo\nAmerica/Indiana/Petersburg\nAmerica/Indiana/Tell_City\n",
    "America/Indiana/Vevay\nAmerica/Indiana/Vincennes\nAmerica/Indiana/Winamac\n",
    "America/Indianapolis\nAmerica/Inuvik\nAmerica/Iqaluit\nAmerica/Jamaica\nAmerica/Jujuy\n",
    "America/Juneau\nAmerica/Kentucky/Louisville\nAmerica/Kentucky/Monticello\nAmerica/Knox_IN\n",
    "America/Kralendijk\nAmerica/La_Paz\nAmerica/Lima\nAmerica/Los_Angeles\nAmerica/Louisville\n",
    "America/Lower_Princes\nAmerica/Maceio\nAmerica/Managua\nAmerica/Manaus\nAmerica/Marigot\n",
    "America/Martinique\nAmerica/Matamoros\nAmerica/Mazatlan\nAmerica/Mendoza\n",
    "America/Menominee\nAmerica/Merida\nAmerica/Metlakatla\nAmerica/Mexico_City\n",
    "America/Miquelon\nAmerica/Moncton\nAmerica/Monterrey\nAmerica/Montevideo\nAmerica/Montreal\n",
    "America/Montserrat\nAmerica/Nassau\nAmerica/New_York\nAmerica/Nipigon\nAmerica/Nome\n",
    "America/Noronha\nAmerica/North_Dakota/Beulah\nAmerica/North_Dakota/Center\n",
    "America/North_Dakota/New_Salem\nAmerica/Nuuk\nAmerica/Ojinaga\nAmerica/Panama\n",
    "America/Pangnirtung\nAmerica/Paramaribo\nAmerica/Phoenix\nAmerica/Port-au-Prince\n",
    "America/Port_of_Spain\nAmerica/Porto_Acre\nAmerica/Porto_Velho\nAmerica/Puerto_Rico\n",
    "America/Punta_Arenas\nAmerica/Rainy_River\nAmerica/Rankin_Inlet\nAmerica/Recife\n",
    "America/Regina\nAmerica/Resolute\nAmerica/Rio_Branco\nAmerica/Rosario\n",
    "America/Santa_Isabel\nAmerica/Santarem\nAmerica/Santiago\nAmerica/Santo_Domingo\n",
    "America/Sao_Paulo\nAmerica/Scoresbysund\nAmerica/Shiprock\nAmerica/Sitka\n",
    "America/St_Barthelemy\nAmerica/St_Johns\nAmerica/St_Kitts\nAmerica/St_Lucia\n",
    "America/St_Thomas\nAmerica/St_Vincent\nAmerica/Swift_Current\nAmerica/Tegucigalpa\n",
    "America/Thule\nAmerica/Thunder_Bay\nAmerica/Tijuana\nAmerica/Toronto\nAmerica/Tortola\n",
    "America/Vancouver\nAmerica/Virgin\nAmerica/Whitehorse\nAmerica/Winnipeg\nAmerica/Yakutat\n",
    "America/Yellowknife\nAntarctica/Casey\nAntarctica/Davis\nAntarctica/DumontDUrville\n",
    "Antarctica/Macquarie\nAntarctica/Mawson\nAntarctica/McMurdo\nAntarctica/Palmer\n",
    "Antarctica/Rothera\nAntarctica/South_Pole\nAntarctica/Syowa\nAntarctica/Troll\n",
    "Antarctica/Vostok\nArctic/Longyearbyen\nAsia/Aden\nAsia/Almaty\nAsia/Amman\nAsia/Anadyr\n",
    "Asia/Aqtau\nAsia/Aqtobe\nAsia/Ashgabat\nAsia/Ashkhabad\nAsia/Atyrau\nAsia/Baghdad\n",
    "Asia/Bahrain\nAsia/Baku\nAsia/Bangkok\nAsia/Barnaul\nAsia/Beirut\nAsia/Bishkek\n",
    "Asia/Brunei\nAsia/Calcutta\nAsia/Chita\nAsia/Choibalsan\nAsia/Chongqing\nAsia/Chungking\n",
    "Asia/Colombo\nAsia/Dacca\nAsia/Damascus\nAsia/Dhaka\nAsia/Dili\nAsia/Dubai\nAsia/Dushanbe\n",
    "Asia/Famagusta\nAsia/Gaza\nAsia/Harbin\nAsia/Hebron\nAsia/Ho_Chi_Minh\nAsia/Hong_Kong\n",
    "Asia/Hovd\nAsia/Irkutsk\nAsia/Istanbul\nAsia/Jakarta\nAsia/Jayapura\nAsia/Jerusalem\n",
    "Asia/Kabul\nAsia/Kamchatka\nAsia/Karachi\nAsia/Kashgar\nAsia/Kathmandu\nAsia/Katmandu\n",
    "Asia/Khandyga\nAsia/Kolkata\nAsia/Krasnoyarsk\nAsia/Kuala_Lumpur\nAsia/Kuching\n",
    "Asia/Kuwait\nAsia/Macao\nAsia/Macau\nAsia/Magadan\nAsia/Makassar\nAsia/Manila\nAsia/Muscat\n",
    "Asia/Nicosia\nAsia/Novokuznetsk\nAsia/Novosibirsk\nAsia/Omsk\nAsia/Oral\nAsia/Phnom_Penh\n",
    "Asia/Pontianak\nAsia/Pyongyang\nAsia/Qatar\nAsia/Qostanay\nAsia/Qyzylorda\nAsia/Rangoon\n",
    "Asia/Riyadh\nAsia/Saigon\nAsia/Sakhalin\nAsia/Samarkand\nAsia/Seoul\nAsia/Shanghai\n",
    "Asia/Singapore\nAsia/Srednekolymsk\nAsia/Taipei\nAsia/Tashkent\nAsia/Tbilisi\nAsia/Tehran\n",
    "Asia/Tel_Aviv\nAsia/Thimbu\nAsia/Thimphu\nAsia/Tokyo\nAsia/Tomsk\nAsia/Ujung_Pandang\n",
    "Asia/Ulaanbaatar\nAsia/Ulan_Bator\nAsia/Urumqi\nAsia/Ust-Nera\nAsia/Vientiane\n",
    "Asia/Vladivostok\nAsia/Yakutsk\nAsia/Yangon\nAsia/Yekaterinburg\nAsia/Yerevan\n",
    "Atlantic/Azores\nAtlantic/Bermuda\nAtlantic/Canary\nAtlantic/Cape_Verde\nAtlantic/Faeroe\n",
    "Atlantic/Faroe\nAtlantic/Jan_Mayen\nAtlantic/Madeira\nAtlantic/Reykjavik\n",
    "Atlantic/South_Georgia\nAtlantic/St_Helena\nAtlantic/Stanley\nAustralia/ACT\n",
    "Australia/Adelaide\nAustralia/Brisbane\nAustralia/Broken_Hill\nAustralia/Canberra\n",
    "Australia/Currie\nAustralia/Darwin\nAustralia/Eucla\nAustralia/Hobart\nAustralia/LHI\n",
    "Australia/Lindeman\nAustralia/Lord_Howe\nAustralia/Melbourne\nAustralia/NSW\n",
    "Australia/North\nAustralia/Perth\nAustralia/Queensland\nAustralia/South\nAustralia/Sydney\n",
    "Australia/Tasmania\nAustralia/Victoria\nAustralia/West\nAustralia/Yancowinna\nBrazil/Acre\n",
    "Brazil/DeNoronha\nBrazil/East\nBrazil/West\nCET\nCST6CDT\nCanada/Atlantic\nCanada/Central\n",
    "Canada/Eastern\nCanada/Mountain\nCanada/Newfoundland\nCanada/Pacific\nCanada/Saskatchewan\n",
    "Canada/Yukon\nChile/Continental\nChile/EasterIsland\nCuba\nEET\nEST\nEST5EDT\nEgypt\nEire\n",
    "Etc/GMT\nEtc/GMT+0\nEtc/GMT+1\nEtc/GMT+10\nEtc/GMT+11\nEtc/GMT+12\nEtc/GMT+2\nEtc/GMT+3\n",
    "Etc/GMT+4\nEtc/GMT+5\nEtc/GMT+6\nEtc/GMT+7\nEtc/GMT+8\nEtc/GMT+9\nEtc/GMT-0\nEtc/GMT-1\n",
    "Etc/GMT-10\nEtc/GMT-11\nEtc/GMT-12\nEtc/GMT-13\nEtc/GMT-14\nEtc/GMT-2\nEtc/GMT-3\n",
    "Etc/GMT-4\nEtc/GMT-5\nEtc/GMT-6\nEtc/GMT-7\nEtc/GMT-8\nEtc/GMT-9\nEtc/GMT0\nEtc/Greenwich\n",
    "Etc/UCT\nEtc/UTC\nEtc/Universal\nEtc/Zulu\nEurope/Amsterdam\nEurope/Andorra\n",
    "Europe/Astrakhan\nEurope/Athens\nEurope/Belfast\nEurope/Belgrade\nEurope/Berlin\n",
    "Europe/Bratislava\nEurope/Brussels\nEurope/Bucharest\nEurope/Budapest\nEurope/Busingen\n",
    "Europe/Chisinau\nEurope/Copenhagen\nEurope/Dublin\nEurope/Gibraltar\nEurope/Guernsey\n",
    "Europe/Helsinki\nEurope/Isle_of_Man\nEurope/Istanbul\nEurope/Jersey\nEurope/Kaliningrad\n",
    "Europe/Kiev\nEurope/Kirov\nEurope/Kyiv\nEurope/Lisbon\nEurope/Ljubljana\nEurope/London\n",
    "Europe/Luxembourg\nEurope/Madrid\nEurope/Malta\nEurope/Mariehamn\nEurope/Minsk\n",
    "Europe/Monaco\nEurope/Moscow\nEurope/Nicosia\nEurope/Oslo\nEurope/Paris\nEurope/Podgorica\n",
    "Europe/Prague\nEurope/Riga\nEurope/Rome\nEurope/Samara\nEurope/San_Marino\nEurope/Sarajevo\n",
    "Europe/Saratov\nEurope/Simferopol\nEurope/Skopje\nEurope/Sofia\nEurope/Stockholm\n",
    "Europe/Tallinn\nEurope/Tirane\nEurope/Tiraspol\nEurope/Ulyanovsk\nEurope/Uzhgorod\n",
    "Europe/Vaduz\nEurope/Vatican\nEurope/Vienna\nEurope/Vilnius\nEurope/Volgograd\n",
    "Europe/Warsaw\nEurope/Zagreb\nEurope/Zaporozhye\nEurope/Zurich\nGB\nGB-Eire\nGMT\nGMT+0\n",
    "GMT-0\nGMT0\nGreenwich\nHST\nHongkong\nIceland\nIndian/Antananarivo\nIndian/Chagos\n",
    "Indian/Christmas\nIndian/Cocos\nIndian/Comoro\nIndian/Kerguelen\nIndian/Mahe\n",
    "Indian/Maldives\nIndian/Mauritius\nIndian/Mayotte\nIndian/Reunion\nIran\nIsrael\nJamaica\n",
    "Japan\nKwajalein\nLibya\nMET\nMST\nMST7MDT\nMexico/BajaNorte\nMexico/BajaSur\n",
    "Mexico/General\nNZ\nNZ-CHAT\nNavajo\nPRC\nPST8PDT\nPacific/Apia\nPacific/Auckland\n",
    "Pacific/Bougainville\nPacific/Chatham\nPacific/Chuuk\nPacific/Easter\nPacific/Efate\n",
    "Pacific/Enderbury\nPacific/Fakaofo\nPacific/Fiji\nPacific/Funafuti\nPacific/Galapagos\n",
    "Pacific/Gambier\nPacific/Guadalcanal\nPacific/Guam\nPacific/Honolulu\nPacific/Johnston\n",
    "Pacific/Kanton\nPacific/Kiritimati\nPacific/Kosrae\nPacific/Kwajalein\nPacific/Majuro\n",
    "Pacific/Marquesas\nPacific/Midway\nPacific/Nauru\nPacific/Niue\nPacific/Norfolk\n",
    "Pacific/Noumea\nPacific/Pago_Pago\nPacific/Palau\nPacific/Pitcairn\nPacific/Pohnpei\n",
    "Pacific/Ponape\nPacific/Port_Moresby\nPacific/Rarotonga\nPacific/Saipan\nPacific/Samoa\n",
    "Pacific/Tahiti\nPacific/Tarawa\nPacific/Tongatapu\nPacific/Truk\nPacific/Wake\n",
    "Pacific/Wallis\nPacific/Yap\nPoland\nPortugal\nROC\nROK\nSingapore\nTurkey\nUCT\nUS/Alaska\n",
    "US/Aleutian\nUS/Arizona\nUS/Central\nUS/East-Indiana\nUS/Eastern\nUS/Hawaii\n",
    "US/Indiana-Starke\nUS/Michigan\nUS/Mountain\nUS/Pacific\nUS/Samoa\nUTC\nUniversal\nW-SU\n",
    "WET\nZulu\n"
);

/// True only for a real IANA timezone name ("Africa/Cairo",
/// "UTC", "Etc/GMT+2"), exact match — leading/trailing spaces,
/// wrong case and invented names ("Foo/Bar") are all rejected,
/// so a corrupt cache/backup timezone can never silently shift
/// prayer times to a fallback offset.
pub fn valid_timezone(tz: &str) -> bool {
    !tz.is_empty() && IANA_TIMEZONES.split('\n').any(|name| name == tz)
}

/// Clock-skew allowance for `fetched_at_unix`: a timestamp a
/// few minutes in the future (clock stepped back between fetch
/// and save) stays valid; anything further is corrupt/hostile
/// and rejected instead of being trusted forever (audit round
/// 4, simple item: future `fetched_at` was accepted unread).
pub const FETCHED_AT_FUTURE_SKEW_SECS: i64 = 300;

pub fn cache_is_valid(cache: &Cache) -> bool {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(i64::MAX);
    cache_is_valid_at(cache, now)
}

/// `cache_is_valid` against an explicit "now" (deterministic
/// tests of the future-timestamp rule).
pub fn cache_is_valid_at(cache: &Cache, now_unix: i64) -> bool {
    // Coordinates: both present and in range, or both absent
    // (legacy/city cache without meta). One-sided is corrupt.
    // When the location identity itself is coordinates, present
    // engine coordinates must match it (same 1e-9 tolerance as
    // SavedLocation): a cache whose local-engine position differs
    // from its fetch identity would compute/display two places at
    // once (audit round 3). A timezone with stray spaces is
    // likewise rejected below — valid_timezone is exact-match.
    let coords_ok = match (cache.latitude, cache.longitude) {
        (None, None) => true,
        (Some(lat), Some(lng)) => {
            lat.is_finite()
                && lng.is_finite()
                && (-90.0..=90.0).contains(&lat)
                && (-180.0..=180.0).contains(&lng)
                && match &cache.location {
                    Location::Coords {
                        latitude,
                        longitude,
                    } => (latitude - lat).abs() <= 1e-9 && (longitude - lng).abs() <= 1e-9,
                    Location::City { .. } => true,
                }
        }
        _ => false,
    };
    valid_method(cache.method)
        && cache.school <= 1
        && valid_timezone(&cache.timezone)
        && cache.location.validate().is_ok()
        && coords_ok
        && cache.country.as_ref().is_none_or(|c| {
            // Control/bidi characters in `country` invalidated
            // the whole cache downstream and silently wiped the
            // saved location (audit round 4, simple item); reject
            // the cache here, at the boundary, instead.
            let c = js_trim(c);
            !c.is_empty() && c.chars().count() <= 80 && !has_unsafe_display_chars(c)
        })
        // Negative, past-2100, or more than the skew allowance
        // in the future is corrupt. Age alone never expires a
        // cache (offline must keep working); plausibility of
        // fetched_at AGAINST the cached days is checked in
        // cache_days_plausible below.
        && (0..=4_102_444_800).contains(&cache.fetched_at_unix)
        && cache.fetched_at_unix <= now_unix.saturating_add(FETCHED_AT_FUTURE_SKEW_SECS)
        && cache
            .partial_error
            .as_ref()
            .is_none_or(|e| PARTIAL_ERROR_CODES.contains(&e.as_str()))
        && !cache.days.is_empty()
        && cache.days.len() <= MAX_CACHE_DAYS
        && cache
            .days
            .iter()
            .all(|(k, v)| valid_date_key(k) && day_is_valid(v))
        && cache_days_plausible(cache)
        && cache_city_identity_consistent(cache)
}

/// Completeness + freshness plausibility (round 6, simple
/// item): validity used to accept any non-empty day map with
/// any plausible timestamp, so a planted/imported cache.json
/// holding one day in 2030 fetched in 1970 — or a "complete"
/// cache missing its second month — was displayed as real.
/// Every cache this app produces is: a complete fetch = two
/// contiguous full calendar months; a partial = one full
/// month; a merged partial = contiguous days containing at
/// least one full month (edge fragments only from pruning).
/// And `fetched_at_unix` always lands within ~93 days of the
/// cached span (fetch month or the month before/after it,
/// merged predecessors included). Age relative to NOW is
/// deliberately not checked: an old offline cache whose days
/// and fetch time agree with each other stays valid forever.
fn cache_days_plausible(cache: &Cache) -> bool {
    let mut ordinals: Vec<i64> = Vec::with_capacity(cache.days.len());
    for key in cache.days.keys() {
        match date_key_ordinal(key) {
            Some(ordinal) => ordinals.push(ordinal),
            None => return false,
        }
    }
    // BTreeMap keys sort chronologically; require contiguity
    // (no gaps a real fetch/merge cannot produce) and at
    // least a February's worth of days.
    if ordinals.len() < 28 || ordinals.windows(2).any(|pair| pair[1] != pair[0] + 1) {
        return false;
    }
    // Count fully-present calendar months.
    let mut full_months = 0usize;
    let mut current: Option<(&str, usize)> = None;
    for key in cache.days.keys() {
        let month = &key[..7];
        match current {
            Some((m, count)) if m == month => current = Some((m, count + 1)),
            Some((m, count)) => {
                let (y, mo) = (
                    m[..4].parse::<i32>().unwrap_or(0),
                    m[5..7].parse::<u32>().unwrap_or(0),
                );
                if count == days_in_month(y, mo) as usize {
                    full_months += 1;
                }
                current = Some((month, 1));
            }
            None => current = Some((month, 1)),
        }
    }
    if let Some((m, count)) = current {
        let (y, mo) = (
            m[..4].parse::<i32>().unwrap_or(0),
            m[5..7].parse::<u32>().unwrap_or(0),
        );
        if count == days_in_month(y, mo) as usize {
            full_months += 1;
        }
    }
    if cache.partial_error.is_none() {
        // A complete cache is exactly two full months, first
        // day to last day — never one month claiming complete,
        // never fragments.
        let first = cache.days.keys().next().map(String::as_str).unwrap_or("");
        let last = cache
            .days
            .keys()
            .next_back()
            .map(String::as_str)
            .unwrap_or("");
        let last_is_month_end = last.len() == 10
            && last[8..10].parse::<u32>().ok()
                == Some(days_in_month(
                    last[..4].parse::<i32>().unwrap_or(0),
                    last[5..7].parse::<u32>().unwrap_or(0),
                ));
        if full_months != 2 || !first.ends_with("-01") || !last_is_month_end {
            return false;
        }
    } else if full_months == 0 {
        return false;
    }
    // Freshness against the span, not against now.
    let fetched_ordinal = cache.fetched_at_unix.div_euclid(86_400);
    let (first_ordinal, last_ordinal) = (ordinals[0], ordinals[ordinals.len() - 1]);
    fetched_ordinal >= first_ordinal - 93
        && fetched_ordinal <= last_ordinal + 2
        && last_ordinal - fetched_ordinal <= 93
        && fetched_ordinal - first_ordinal <= 93
}

/// City-identity consistency (round 6, item 6 + simple item):
/// a city cache whose requested country is KNOWN to differ
/// from its timezone's known country (Alexandria, United
/// States + Africa/Cairo) describes a different place than
/// its identity claims — planted/imported, since combine_
/// months now rejects it at fetch time — and is invalid, not
/// displayed. The Benha default's known coordinates are
/// checked too: Benha/Egypt identity with engine coordinates
/// on another continent would compute one place and label
/// another. Coords caches keep the round-5 behaviour (wrong
/// auxiliary country is cleared on load, place itself is the
/// coordinates + zone). Unknown country aliases prove
/// nothing and pass, as in `country_mismatch`.
fn cache_city_identity_consistent(cache: &Cache) -> bool {
    // Compare the NORMALIZED identity (round 20, simple
    // item 8): label()/normalized() already treat
    // " Benha " (or NBSP-padded) as Benha, so comparing the
    // raw city here let a planted cache display «بنها، مصر»
    // while its engine coordinates computed another place —
    // the exact mismatch this guard exists to reject.
    let normalized = cache.location.normalized();
    let Location::City { city, country } = &normalized else {
        return true;
    };
    match verified_country_for_timezone(Some(country), &cache.timezone) {
        Some(verified) if !country_mismatch(country, &verified) => {}
        _ => return false,
    }
    // The Arabic identity «بنها/مصر» is the same Benha
    // (round 21, simple item 1), and so are its
    // display-identical forms — ZWJ/ZWNJ suffixes,
    // diacritics, tatweel (round 22, simple item 1):
    // label() renders them all «بنها، مصر», so the guard
    // uses the one shared `is_benha_identity` instead of a
    // literal spelling a planted cache could sidestep.
    if is_benha_identity(city, country) {
        match (cache.latitude, cache.longitude) {
            (Some(lat), Some(lng)) => {
                // ~0.5 degree tolerance: governorate-centre
                // meta jitter passes, another continent does
                // not.
                if (lat - 30.4668).abs() > 0.5 || (lng - 31.1848).abs() > 0.5 {
                    return false;
                }
            }
            // A Benha cache with no coordinate pair is not
            // produced by any current path (combine_months
            // starts from expected_coords, so Benha's known
            // coordinates are stored even without meta), so
            // its absence proves nothing about the place and
            // the cache is rejected. Non-Benha caches keep
            // the old behaviour: a missing pair (old cache)
            // stays accepted.
            _ => return false,
        }
    }
    true
}

pub fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        _ => 0,
    }
}

/// Strict "YYYY-MM-DD" real calendar date (2026-02-31 and
/// 2026-+1-01 are rejected), year 2000..=2100.
pub fn valid_date_key(k: &str) -> bool {
    let parts: Vec<&str> = k.split('-').collect();
    if parts.len() != 3 || parts[0].len() != 4 || parts[1].len() != 2 || parts[2].len() != 2 {
        return false;
    }
    if !parts.iter().all(|p| p.bytes().all(|b| b.is_ascii_digit())) {
        return false;
    }
    let (Ok(y), Ok(m), Ok(d)) = (
        parts[0].parse::<i32>(),
        parts[1].parse::<u32>(),
        parts[2].parse::<u32>(),
    ) else {
        return false;
    };
    (2000..=2100).contains(&y) && (1..=12).contains(&m) && d >= 1 && d <= days_in_month(y, m)
}

/// Validate a (year, month) fetch request from the frontend. The
/// upper bound leaves room for the following month inside the
/// 2000..=2100 date-key range. Contract for lib.rs: load_state /
/// sync_location / set_asr_school / set_calc_method must reject
/// inputs failing this (and a `today` failing valid_date_key)
/// before spawning or fetching anything (audit 19).
pub fn valid_year_month(year: i32, month: u32) -> bool {
    (2000..=2099).contains(&year) && (1..=12).contains(&month)
}

/// Generation claim/rollback for lib.rs (audit 19, round 2 item 9):
/// an explicit location/school/method change claims a new generation
/// to invalidate in-flight background refreshes, which captured the
/// counter value and only save while it is still current.
///
/// The counter is strictly monotonic: it NEVER decreases and a value
/// is NEVER reused. Rollback therefore does not restore the previous
/// value — it invalidates by advancing to a fresh value. The old
/// decrementing rollback was a real overwrite bug: a background
/// refresh that captured the claimed value during a failed change
/// became "current" again when a later change re-claimed the same
/// number, and could then save the old location over the newer one.
///
/// Trade-off, accepted deliberately: after a rollback, background
/// refreshes captured before or during the failed claim stay invalid
/// (they cannot be resurrected without reusing a number, which is
/// exactly the bug). The next `load_state` captures the fresh value
/// and spawns a new refresh; correctness over saving one fetch.
///
/// Rollback is a CAS from the claimed value, so it only succeeds
/// while no newer claim has superseded this one; a superseded or
/// repeated rollback changes nothing and returns false. Call sites
/// in lib.rs need no change: same signatures, same pairing
/// (claim before fetch, rollback on fetch failure).
pub fn claim_generation(generation: &std::sync::atomic::AtomicU64) -> u64 {
    use std::sync::atomic::Ordering::SeqCst;
    // CAS loop with checked_add: after 2^64-1 claims (unreachable
    // in practice) saturate instead of wrapping to a reused value.
    loop {
        let current = generation.load(SeqCst);
        let Some(next) = current.checked_add(1) else {
            return u64::MAX;
        };
        if generation
            .compare_exchange(current, next, SeqCst, SeqCst)
            .is_ok()
        {
            return next;
        }
    }
}

pub fn rollback_generation(generation: &std::sync::atomic::AtomicU64, claimed: u64) -> bool {
    use std::sync::atomic::Ordering::SeqCst;
    // Invalidate by advancing to a never-used value, never by
    // returning to `claimed - 1`. `claimed == 0` was never issued
    // (the counter starts at 0, the first claim returns 1), and
    // `u64::MAX` has no fresh successor to advance to.
    let Some(fresh) = claimed.checked_add(1).filter(|_| claimed > 0) else {
        return false;
    };
    generation
        .compare_exchange(claimed, fresh, SeqCst, SeqCst)
        .is_ok()
}

/// Days since 1970-01-01 for a valid "YYYY-MM-DD" key
/// (Howard Hinnant's days_from_civil), or None for a bad key.
/// Public so lib.rs can pass the location-local today (from
/// the frontend's date key) to `Store::save_cache_at`.
pub fn date_key_ordinal(key: &str) -> Option<i64> {
    if !valid_date_key(key) {
        return None;
    }
    let year: i64 = key[0..4].parse().ok()?;
    let month: i64 = key[5..7].parse().ok()?;
    let day: i64 = key[8..10].parse().ok()?;
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

/// Merge a partial (one-month) fresh cache over the previous cache
/// so saving it never loses the other month's days. Only merges
/// when identity matches exactly (location/method/school/timezone);
/// otherwise the fresh cache stands alone. Fresh days win on
/// overlap; the result is pruned to MAX_MERGED_CACHE_DAYS.
/// `partial_error` is kept: the merged cache may cover both
/// months, but a refresh is still owed.
///
/// Pruning (round 5, simple item) drops the days FARTHEST from
/// the useful window [today-31, today+62] first — current month
/// plus next month — instead of simply the oldest non-fresh
/// days. The old order let planted far-future days (in either
/// the existing cache or a planted partial) evict the current
/// month: oldest-first pruning removed December while keeping
/// next April. Fresh days are preferred only within the same
/// distance, so a planted future partial cannot protect itself
/// at the current month's expense either. Victims are always
/// ENDPOINTS of a contiguous run (round 8, simple item 9):
/// the window is 94 days wide and the cap is 93, so a merge
/// landing entirely inside the window still prunes one day —
/// at equal distance 0 the old tie-break deleted an internal
/// non-fresh day, the resulting gap failed contiguity, and
/// the whole other month was discarded on save instead of
/// one endpoint day.
pub fn merge_partial_cache(existing: &Cache, fresh: Cache) -> Cache {
    // The pruning window is anchored on the LOCATION's today,
    // not UTC today (round 6, simple item): near midnight the
    // UTC date is yesterday/tomorrow for most of the world,
    // which shifted the keep-window by a day. Without a tz
    // database in this crate the offset is estimated from the
    // cache longitude (exact for standard-time zones on their
    // meridian, within ~1 h elsewhere; date-line zones are
    // tabled below) — the window is 93 days wide, so a
    // sub-day estimate only matters at the planted-days edge.
    // Callers that KNOW the location-local date (lib.rs has
    // the frontend's today key) should use
    // `merge_partial_cache_at` / `Store::save_cache_at` for
    // the exact anchor.
    let now_unix = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let today = estimated_local_today_ordinal(now_unix, fresh.longitude, &fresh.timezone);
    merge_partial_cache_at(existing, fresh, today)
}

/// Estimated location-local date ordinal for `now_unix`:
/// UTC instant shifted by the zone's approximate offset.
/// Longitude/15 rounded, clamped to the real offset range,
/// with the UTC+13/+14 date-line zones tabled explicitly
/// (their longitude alone would put them a day behind).
/// DST is not modelled (±1 h), documented at the call site.
fn estimated_local_today_ordinal(now_unix: i64, longitude: Option<f64>, timezone: &str) -> i64 {
    let offset_hours = match timezone {
        "Pacific/Kiritimati" => 14.0,
        "Pacific/Chatham" => 12.75,
        "Pacific/Tongatapu" | "Pacific/Apia" | "Pacific/Fakaofo" | "Pacific/Kanton"
        | "Pacific/Enderbury" => 13.0,
        _ => longitude
            .filter(|lng| lng.is_finite())
            .map(|lng| (lng / 15.0).round().clamp(-12.0, 14.0))
            .unwrap_or(0.0),
    };
    (now_unix + (offset_hours * 3600.0) as i64).div_euclid(86_400)
}

/// `merge_partial_cache` with an explicit location-local
/// today ordinal (see `date_key_ordinal`). Preferred entry
/// point when the caller knows the location's date.
pub fn merge_partial_cache_at(existing: &Cache, mut fresh: Cache, today_ordinal: i64) -> Cache {
    // The country is verified against the cache's own timezone
    // even when identity mismatches and fresh stands alone
    // (round 5, item 7).
    // Only verify a country fresh actually carries here: a
    // missing country must stay missing until the inherit step
    // below, so the existing cache's own form ("Egypt") is
    // preserved instead of the canonical key ("egypt").
    if fresh.country.is_some() {
        fresh.country = verified_country_for_timezone(fresh.country.as_deref(), &fresh.timezone);
    }
    // Identity compares the normalized location, so a fresh
    // " Benha "/"New  York" merges over the stored canonical
    // identity instead of standing alone and losing days.
    if existing.location.normalized() != fresh.location.normalized()
        || existing.method != fresh.method
        || existing.school != fresh.school
        || existing.timezone != fresh.timezone
    {
        return fresh;
    }
    fresh.location = fresh.location.normalized();
    // Inherit what the partial fetch could not supply (audit
    // round 4, simple item): a one-month city fetch whose meta
    // carried no coordinates, or a coords fetch whose timezone
    // maps to no country, must not erase the previous cache's
    // engine coordinates / country — identity already matched,
    // so the inherited values describe the same place. The
    // inherited country is verified too: a stored wrong country
    // (Berlin + "egypt") is cleared, never resurrected.
    if fresh.latitude.is_none() && fresh.longitude.is_none() {
        fresh.latitude = existing.latitude;
        fresh.longitude = existing.longitude;
    }
    if fresh.country.is_none() {
        fresh.country =
            verified_country_for_timezone(existing.country.as_deref(), &existing.timezone);
    }
    if fresh.country.is_none() {
        // Neither side carried a country: fill the zone's known
        // country, if any.
        fresh.country = verified_country_for_timezone(None, &fresh.timezone);
    }
    let fresh_keys: std::collections::BTreeSet<String> = fresh.days.keys().cloned().collect();
    let mut days = existing.days.clone();
    days.extend(std::mem::take(&mut fresh.days));
    let window_start = today_ordinal - 31;
    let window_end = today_ordinal + 62;
    while days.len() > MAX_MERGED_CACHE_DAYS {
        // Victim: largest distance outside the useful window;
        // ties drop non-fresh before fresh, then the later date
        // (a symmetric planted future day goes before a past
        // day at the same distance). Only run ENDPOINTS are
        // eligible (round 8, simple item 9): deleting an
        // internal day would open a gap and fail contiguity
        // for the whole merged span, so at equal distance an
        // endpoint always goes before an internal day, fresh
        // or not. This never changes the achievable distance:
        // an internal day outside the window always has a
        // neighbour farther out, and inside the window every
        // day ties at distance 0 with the endpoints. A key
        // with no valid ordinal belongs to no run and is
        // always eligible (and farthest, so it goes first).
        let ordinals: std::collections::BTreeSet<i64> =
            days.keys().filter_map(|k| date_key_ordinal(k)).collect();
        let victim = days
            .keys()
            .filter(|k| match date_key_ordinal(k) {
                Some(ordinal) => {
                    !ordinals.contains(&(ordinal - 1)) || !ordinals.contains(&(ordinal + 1))
                }
                None => true,
            })
            .max_by_key(|k| {
                let ordinal = date_key_ordinal(k).unwrap_or(i64::MIN / 2);
                let distance = if ordinal < window_start {
                    window_start - ordinal
                } else if ordinal > window_end {
                    ordinal - window_end
                } else {
                    0
                };
                (distance, !fresh_keys.contains(*k), ordinal)
            })
            .cloned();
        match victim {
            Some(k) => {
                days.remove(&k);
            }
            None => break,
        }
    }
    fresh.days = days;
    fresh
}

/// Resolve a symlink chain at `path` to its final target
/// (round 12): atomic rename over a symlink used to REPLACE
/// the link with a regular file, silently breaking a
/// dotfiles-managed settings/cache/export path (the target
/// kept the old bytes, the app wrote beside it). Writing to
/// the resolved target preserves the link. A dangling link
/// resolves to its (not yet existing) target path; a cycle
/// or unreadable link is an error, never a guess. A
/// non-symlink path resolves to itself.
pub(crate) fn resolve_symlink_target(path: &Path) -> std::io::Result<PathBuf> {
    let mut current = path.to_path_buf();
    for _ in 0..16 {
        let meta = match fs::symlink_metadata(&current) {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(current),
            Err(e) => return Err(e),
        };
        if !meta.file_type().is_symlink() {
            return Ok(current);
        }
        let target = fs::read_link(&current)?;
        current = if target.is_absolute() {
            target
        } else {
            match current.parent() {
                Some(parent) if !parent.as_os_str().is_empty() => parent.join(target),
                _ => target,
            }
        };
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::InvalidData,
        "symlink cycle",
    ))
}

fn atomic_write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    // Preserve a symlink at the destination (round 12, see
    // resolve_symlink_target): the temp file is created
    // beside the RESOLVED target so the rename stays on one
    // filesystem and the link itself is never replaced.
    let resolved = resolve_symlink_target(path)?;
    let path = resolved.as_path();
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    // Unique tmp name: concurrent writers must not interleave.
    // create_new so a pre-planted symlink/file at the tmp path is
    // never followed or truncated; on Unix the file is 0600 because
    // it holds coordinates + prayer tracking in plain text.
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut tmp = PathBuf::new();
    let mut file = None;
    for attempt in 0..8 {
        tmp = path.with_extension(format!("tmp-{}-{nanos}-{attempt}", std::process::id()));
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        match opts.open(&tmp) {
            Ok(f) => {
                file = Some(f);
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    let Some(mut f) = file else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            "tmp file collision",
        ));
    };
    // Any failure after tmp creation removes the tmp file: a failed
    // save must not litter the data dir or leave a half-written
    // settings/cache lookalike behind.
    let result = (|| -> std::io::Result<()> {
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)?;
        // Best-effort directory fsync so the rename itself survives
        // a crash (Unix). Windows has no std equivalent; the rename
        // there is MoveFileExW replace, durability is the OS's call.
        #[cfg(unix)]
        if let Some(parent) = path.parent() {
            if let Ok(dir) = fs::File::open(parent) {
                let _ = dir.sync_all();
            }
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// How many quarantined corrupt-settings files are kept. The
/// newest few are enough for manual recovery; older ones are
/// pruned so repeated corruption cannot grow the data dir
/// without bound (audit round 4, simple item).
pub const MAX_QUARANTINED_SETTINGS: usize = 3;
/// Total byte budget for quarantined corrupt settings (round 5,
/// simple item): the count cap alone let three planted
/// multi-gigabyte "corrupt" files sit in the data dir forever.
/// One settings file at its own read cap is plenty for manual
/// recovery; anything larger was never a readable settings
/// file in the first place.
pub const MAX_QUARANTINED_SETTINGS_BYTES: u64 = MAX_SETTINGS_FILE_BYTES;
/// A tmp file from `atomic_write` lives for milliseconds; one
/// older than this is orphaned (crash/power loss mid-write)
/// and safe to remove. Age comes from the timestamp embedded
/// in the name, never from mtime alone.
pub const ORPHAN_TMP_MAX_AGE_SECS: u64 = 24 * 60 * 60;

fn parse_corrupt_quarantine_name(name: &str) -> Option<u64> {
    // settings.json.corrupt-<unix>-<pid>[-<attempt>]
    let rest = name.strip_prefix("settings.json.corrupt-")?;
    let mut parts = rest.split('-');
    let unix: u64 = parts.next()?.parse().ok()?;
    let _pid: u32 = parts.next()?.parse().ok()?;
    match parts.next() {
        None => Some(unix),
        Some(attempt) => {
            let _: u32 = attempt.parse().ok()?;
            parts.next().is_none().then_some(unix)
        }
    }
}

fn parse_orphan_tmp_name(name: &str) -> Option<u64> {
    // <settings|cache>.tmp-<pid>-<nanos>-<attempt>
    // (atomic_write's with_extension shape). Returns unix secs.
    let rest = name
        .strip_prefix("settings.tmp-")
        .or_else(|| name.strip_prefix("cache.tmp-"))?;
    let mut parts = rest.split('-');
    let _pid: u32 = parts.next()?.parse().ok()?;
    let nanos: u128 = parts.next()?.parse().ok()?;
    let _attempt: u32 = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    u64::try_from(nanos / 1_000_000_000).ok()
}

/// Best-effort, conservative pruning of OUR OWN litter in the
/// data dir (audit round 4, simple item): quarantined corrupt
/// settings beyond the newest `MAX_QUARANTINED_SETTINGS`, and
/// orphaned atomic-write tmp files older than
/// `ORPHAN_TMP_MAX_AGE_SECS`. Safety rules: only strict name
/// patterns this module itself creates; regular files by the
/// count/byte caps; a directory/symlink/FIFO wearing a
/// quarantine name is unlinked itself, never followed and
/// never recursively deleted (round 6); future-dated tmp
/// files are kept (clock skew), and every failure is ignored.
/// Returns how many files were removed (tests/logging).
pub fn prune_stale_files(dir: &Path, now_unix: u64) -> usize {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut quarantined: Vec<(u64, PathBuf, u64)> = Vec::new();
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        // symlink_metadata: never follow a planted link.
        let Ok(meta) = fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if !meta.file_type().is_file() {
            // Non-regular litter wearing a strict quarantine
            // name is pruned too (round 6, simple item): it is
            // never a recoverable settings file, and it blocks
            // that quarantine name for the real thing. Safety:
            // a symlink is unlinked ITSELF, never followed
            // (remove_file/remove_dir on a link removes the
            // link, not its target); a directory is removed
            // only when EMPTY (remove_dir fails otherwise, so
            // planted content is never recursively deleted);
            // FIFO/socket as before. Orphan-tmp names keep the
            // old never-touch rule for non-files.
            if parse_corrupt_quarantine_name(name).is_some() {
                let path = entry.path();
                let pruned = if meta.file_type().is_symlink() {
                    // Unix: remove_file unlinks the link.
                    // Windows directory symlinks need
                    // remove_dir, which likewise removes only
                    // the reparse point itself.
                    fs::remove_file(&path).is_ok() || fs::remove_dir(&path).is_ok()
                } else if meta.file_type().is_dir() {
                    fs::remove_dir(&path).is_ok()
                } else {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::FileTypeExt;
                        (meta.file_type().is_fifo() || meta.file_type().is_socket())
                            && fs::remove_file(&path).is_ok()
                    }
                    #[cfg(not(unix))]
                    {
                        false
                    }
                };
                if pruned {
                    removed += 1;
                }
            }
            continue;
        }
        if let Some(unix) = parse_corrupt_quarantine_name(name) {
            quarantined.push((unix, entry.path(), meta.len()));
        } else if let Some(created_unix) = parse_orphan_tmp_name(name) {
            let aged = now_unix
                .checked_sub(created_unix)
                .is_some_and(|age| age > ORPHAN_TMP_MAX_AGE_SECS);
            if aged && fs::remove_file(entry.path()).is_ok() {
                removed += 1;
            }
        }
    }
    // Keep the newest quarantines (name breaks same-second ties
    // deterministically) within BOTH the count cap and the
    // total byte budget, prune the rest. A single oversized
    // quarantine is removed too, but an older small one that
    // still fits the budget is kept for recovery.
    // Future-dated quarantines (round 12): a planted
    // settings.json.corrupt-<year-2100>-<pid> sorted as
    // "newest" and pushed a REAL quarantine out under the
    // count/byte caps. Entries dated beyond a small clock
    // skew sort AFTER every plausible one, so they only
    // fill leftover slots and can never evict a real
    // recovery file.
    let future_after = now_unix.saturating_add(FETCHED_AT_FUTURE_SKEW_SECS as u64);
    quarantined.sort_by(|a, b| {
        (a.0 > future_after)
            .cmp(&(b.0 > future_after))
            .then_with(|| b.0.cmp(&a.0))
            .then_with(|| b.1.cmp(&a.1))
    });
    let mut kept = 0usize;
    let mut kept_bytes: u64 = 0;
    for (_, path, len) in quarantined {
        if kept < MAX_QUARANTINED_SETTINGS
            && kept_bytes.saturating_add(len) <= MAX_QUARANTINED_SETTINGS_BYTES
        {
            kept += 1;
            kept_bytes = kept_bytes.saturating_add(len);
        } else if fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

fn prune_stale_files_now(dir: &Path) {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let _ = prune_stale_files(dir, now);
}

pub struct Store {
    dir: PathBuf,
    /// Serializes settings read-modify-write so a scale save can
    /// never clobber autostart/tray fields written by a toggle (or the
    /// reverse).
    settings_lock: std::sync::Mutex<()>,
    /// Serializes cache load-merge-save so two partial saves cannot
    /// interleave and lose each other's month.
    cache_lock: std::sync::Mutex<()>,
    /// Where a corrupt settings.json was quarantined this session,
    /// if it was. Keeps settings_file_corrupt() true after the
    /// quarantine + rewrite, so startup never auto-registers
    /// autostart on defaults just because an early scale-clamp save
    /// already replaced the corrupt file (audit 17 + M7).
    /// `happened` is separate from `path` (round 6, simple
    /// item): pruning may delete the quarantined file
    /// immediately (oversized), and the stored path must not
    /// dangle at a deleted file while the corrupt signal
    /// itself must survive.
    quarantined_settings: std::sync::Mutex<QuarantineState>,
}

#[derive(Default)]
struct QuarantineState {
    path: Option<PathBuf>,
    happened: bool,
}

/// Result of a size-capped file read. Oversized/unreadable is
/// distinguished from missing so corrupt-file handling can react.
/// Shared with lib.rs's autostart-entry reads (round 11,
/// medium item 4): the same FIFO/oversize protection.
pub(crate) enum RawFile {
    Missing,
    Unreadable,
    TooLarge,
    Text(String),
}

/// Read at most `max_bytes + 1` bytes, enforced DURING the read
/// (`Read::take`), not by a metadata check followed by an unbounded
/// read: a file that grows between the two steps (or a special file
/// that never ends) can never allocate more than the cap plus one
/// byte. The extra byte distinguishes "exactly at cap" from
/// "over cap". Invalid UTF-8 is `Unreadable`, as with the previous
/// `read_to_string`.
///
/// A planted FIFO/device/socket/directory in place of
/// settings.json/cache.json must never hang the read (round 5,
/// simple item: opening a FIFO for reading blocks until a writer
/// appears, i.e. forever). The path is therefore type-checked
/// BEFORE opening, opened non-blocking on Unix (so even a
/// swap-to-FIFO race between the check and the open cannot
/// block), and the opened handle is type-checked again before
/// any byte is read. Only a regular file is ever read; a
/// symlink to a regular file keeps working as before, a symlink
/// to a FIFO is rejected by the followed metadata.
pub(crate) fn read_raw_capped(path: &Path, max_bytes: u64) -> RawFile {
    match fs::metadata(path) {
        Ok(meta) if meta.is_file() => {}
        Ok(_) => return RawFile::Unreadable,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return RawFile::Missing,
        Err(_) => return RawFile::Unreadable,
    }
    let mut opts = fs::OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // O_NONBLOCK: value differs by OS family; the app ships
        // on Linux/macOS/Windows, other Unixes keep the
        // metadata checks above/below as their protection.
        #[cfg(any(target_os = "linux", target_os = "android"))]
        const O_NONBLOCK: i32 = 0o4000;
        #[cfg(any(
            target_os = "macos",
            target_os = "ios",
            target_os = "freebsd",
            target_os = "netbsd",
            target_os = "openbsd",
            target_os = "dragonfly"
        ))]
        const O_NONBLOCK: i32 = 0x0004;
        #[cfg(not(any(
            target_os = "linux",
            target_os = "android",
            target_os = "macos",
            target_os = "ios",
            target_os = "freebsd",
            target_os = "netbsd",
            target_os = "openbsd",
            target_os = "dragonfly"
        )))]
        const O_NONBLOCK: i32 = 0;
        opts.custom_flags(O_NONBLOCK);
    }
    let mut file = match opts.open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return RawFile::Missing,
        Err(_) => return RawFile::Unreadable,
    };
    // Race guard: whatever was swapped in after the path check,
    // only a regular file is read. (A regular file ignores
    // O_NONBLOCK, so the capped read below behaves normally.)
    match file.metadata() {
        Ok(meta) if meta.is_file() => {}
        _ => return RawFile::Unreadable,
    }
    let mut buf = Vec::new();
    match Read::by_ref(&mut file)
        .take(max_bytes.saturating_add(1))
        .read_to_end(&mut buf)
    {
        Ok(_) if buf.len() as u64 > max_bytes => RawFile::TooLarge,
        Ok(_) => match String::from_utf8(buf) {
            Ok(raw) => RawFile::Text(raw),
            Err(_) => RawFile::Unreadable,
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => RawFile::Missing,
        Err(_) => RawFile::Unreadable,
    }
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        // Startup housekeeping: bound quarantine growth and
        // clear orphaned tmp files from a crashed write. The
        // age/pattern rules in prune_stale_files keep this safe
        // even if another instance is running.
        prune_stale_files_now(&dir);
        Self {
            dir,
            settings_lock: std::sync::Mutex::new(()),
            cache_lock: std::sync::Mutex::new(()),
            quarantined_settings: std::sync::Mutex::new(QuarantineState::default()),
        }
    }
    fn cache_path(&self) -> PathBuf {
        self.dir.join("cache.json")
    }
    fn settings_path(&self) -> PathBuf {
        self.dir.join("settings.json")
    }

    pub fn load_cache(&self) -> Option<Cache> {
        let RawFile::Text(raw) = read_raw_capped(&self.cache_path(), MAX_CACHE_FILE_BYTES) else {
            return None;
        };
        let mut cache: Cache = serde_json::from_str(&raw).ok()?;
        // Heal a city cache poisoned with Aladhan's placeholder
        // meta coordinates by an older build: the days are the
        // city's real ones, only the engine coordinates are
        // fake. Clear them (Benha restores its known position,
        // which the identity guard requires) instead of
        // discarding the whole cache and reverting to Benha.
        if matches!(cache.location, Location::City { .. })
            && matches!((cache.latitude, cache.longitude),
                (Some(lat), Some(lng)) if is_placeholder_coords(lat, lng))
        {
            let normalized = cache.location.normalized();
            if let Location::City { city, country } = &normalized {
                if is_benha_identity(city, country) {
                    cache.latitude = Some(30.4668);
                    cache.longitude = Some(31.1848);
                } else {
                    cache.latitude = None;
                    cache.longitude = None;
                }
            }
        }
        if !cache_is_valid(&cache) {
            return None;
        }
        // A stored wrong country (Berlin + "egypt") is corrected/
        // cleared on the way in (round 5, item 7), so hints built
        // from this cache cannot resurrect it; the next save
        // persists the correction.
        cache.country = verified_country_for_timezone(cache.country.as_deref(), &cache.timezone);
        Some(cache)
    }

    pub fn save_cache(&self, cache: &Cache) -> Result<(), String> {
        self.save_cache_at(cache, None)
    }

    /// `save_cache` with the location-local today ordinal
    /// (`date_key_ordinal` of the frontend's today key) so a
    /// partial merge prunes around the location's date, not
    /// an estimate (round 6, simple item). Contract for
    /// lib.rs: pass `Some(today_ordinal)` whenever the
    /// location-local date is known; `None` falls back to the
    /// longitude-estimated local date in merge_partial_cache.
    pub fn save_cache_at(&self, cache: &Cache, today_ordinal: Option<i64>) -> Result<(), String> {
        if !cache_is_valid(cache) {
            return Err("invalid_cache".into());
        }
        let _guard = self
            .cache_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // A partial (one-month) cache merges over the previous
        // same-identity cache instead of shrinking it (audit 16).
        let to_save = if cache.is_partial() {
            match self.load_cache() {
                Some(existing) => match today_ordinal {
                    Some(today) => merge_partial_cache_at(&existing, cache.clone(), today),
                    None => merge_partial_cache(&existing, cache.clone()),
                },
                None => cache.clone(),
            }
        } else {
            cache.clone()
        };
        // Never persist an unverifiable wrong country (round 5,
        // item 7), whichever path built this cache.
        let mut to_save = to_save;
        to_save.country =
            verified_country_for_timezone(to_save.country.as_deref(), &to_save.timezone);
        if !cache_is_valid(&to_save) {
            // A merged cache can be implausible as a whole
            // (stale predecessor months, a gap the merge could
            // not fill — round 6 completeness rules) while the
            // fresh partial alone is sound: save the fresh
            // month rather than failing the sync outright.
            let mut fresh_alone = cache.clone();
            fresh_alone.country = verified_country_for_timezone(
                fresh_alone.country.as_deref(),
                &fresh_alone.timezone,
            );
            if cache.is_partial() && cache_is_valid(&fresh_alone) {
                to_save = fresh_alone;
            } else {
                return Err("invalid_cache".into());
            }
        }
        let raw = serde_json::to_string(&to_save).map_err(|_| "io_error".to_string())?;
        // Never write a file our own capped reader would reject.
        if raw.len() as u64 > MAX_CACHE_FILE_BYTES {
            return Err("invalid_cache".into());
        }
        atomic_write(&self.cache_path(), raw.as_bytes()).map_err(|_| "io_error".to_string())
    }

    fn settings_raw_is_corrupt(raw: &RawFile) -> bool {
        match raw {
            RawFile::Missing => false,
            RawFile::Text(text) => !matches!(
                serde_json::from_str::<serde_json::Value>(text),
                Ok(serde_json::Value::Object(_))
            ),
            RawFile::Unreadable | RawFile::TooLarge => true,
        }
    }

    /// True when settings.json exists but is not a JSON object
    /// (corrupt/truncated/oversized/unreadable), or was quarantined
    /// earlier this session. Distinct from missing (first run): with
    /// a corrupt file the user's autostart/tray choices are
    /// unknowable, so startup must not auto-register autostart on
    /// defaults — including after an early save already quarantined
    /// and replaced the file.
    pub fn settings_file_corrupt(&self) -> bool {
        if self
            .quarantined_settings
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .happened
        {
            return true;
        }
        Self::settings_raw_is_corrupt(&read_raw_capped(
            &self.settings_path(),
            MAX_SETTINGS_FILE_BYTES,
        ))
    }

    /// Path of this session's quarantined corrupt settings file,
    /// for surfacing in logs/panel. None if never quarantined,
    /// or if pruning already deleted the file (round 6: never
    /// hand out a path to a file that is gone; the corrupt
    /// signal in settings_file_corrupt() is unaffected).
    pub fn quarantined_settings_path(&self) -> Option<PathBuf> {
        let mut state = self
            .quarantined_settings
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if state
            .path
            .as_ref()
            .is_some_and(|path| fs::symlink_metadata(path).is_err())
        {
            state.path = None;
        }
        state.path.clone()
    }

    /// Move a corrupt settings.json aside to
    /// `settings.json.corrupt-<unix>-<pid>` (bytes preserved exactly
    /// for manual recovery) BEFORE anything writes over it. Called
    /// only from update_settings under settings_lock; after the
    /// rename the path is missing/valid, so this runs once per
    /// corrupt file, never in a loop. If the rename fails the
    /// caller must abort the write rather than destroy the file.
    fn quarantine_corrupt_settings(&self) -> Result<(), String> {
        let path = self.settings_path();
        let raw = read_raw_capped(&path, MAX_SETTINGS_FILE_BYTES);
        if !Self::settings_raw_is_corrupt(&raw) {
            return Ok(());
        }
        let unix = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        for attempt in 0..100 {
            let dest = if attempt == 0 {
                self.dir.join(format!(
                    "settings.json.corrupt-{unix}-{}",
                    std::process::id()
                ))
            } else {
                self.dir.join(format!(
                    "settings.json.corrupt-{unix}-{}-{attempt}",
                    std::process::id()
                ))
            };
            if dest.exists() {
                continue;
            }
            match fs::rename(&path, &dest) {
                Ok(()) => {
                    // The new quarantine is the newest, so
                    // pruning here normally only bounds older
                    // ones — but an oversized corrupt file is
                    // pruned immediately by the byte budget
                    // (round 6). Record `happened` regardless,
                    // and keep the path only if the file
                    // actually survived pruning.
                    prune_stale_files_now(&self.dir);
                    let survived = fs::symlink_metadata(&dest).is_ok();
                    *self
                        .quarantined_settings
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner()) = QuarantineState {
                        path: survived.then_some(dest),
                        happened: true,
                    };
                    return Ok(());
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(_) => return Err("io_error".into()),
            }
        }
        Err("io_error".into())
    }

    pub fn load_settings(&self) -> Settings {
        match read_raw_capped(&self.settings_path(), MAX_SETTINGS_FILE_BYTES) {
            RawFile::Text(raw) => parse_settings(&raw),
            _ => Settings::default(),
        }
    }

    /// The ONLY way settings are written: load current, mutate
    /// the fields the caller owns, quarantine a corrupt file
    /// (never overwrite it silently), clean, write atomically.
    /// Untouched fields (e.g. autostart/tray during a scale save)
    /// are preserved.
    pub fn update_settings<F: FnOnce(&mut Settings)>(&self, mutate: F) -> Result<Settings, String> {
        self.update_settings_checked(|settings| {
            mutate(settings);
            Ok(())
        })
    }

    /// Conditional settings write (round 7, item 1): `mutate`
    /// inspects the CURRENT stored settings under the settings
    /// lock and may refuse with an error, in which case nothing
    /// is written at all — no quarantine, no rewrite of the same
    /// content. This is what lets a per-prayer tracking mark be
    /// refused (`tracking_disabled`) against the stored state
    /// instead of the caller's possibly-stale copy, without the
    /// refusal itself touching the file.
    pub fn update_settings_checked<F: FnOnce(&mut Settings) -> Result<(), String>>(
        &self,
        mutate: F,
    ) -> Result<Settings, String> {
        let _guard = self
            .settings_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut settings = self.load_settings();
        mutate(&mut settings)?;
        self.quarantine_corrupt_settings()?;
        let clean = settings.clean();
        let raw = serde_json::to_string(&clean).map_err(|_| "io_error".to_string())?;
        // Never write a file our own capped reader would reject
        // (clean() bounds every field, so this is unreachable unless
        // a future field forgets its bound).
        if raw.len() as u64 > MAX_SETTINGS_FILE_BYTES {
            return Err("io_error".into());
        }
        atomic_write(&self.settings_path(), raw.as_bytes()).map_err(|_| "io_error".to_string())?;
        Ok(clean)
    }

    /// The persisted explicitly-chosen location, if any. See
    /// `SavedLocation` for how lib.rs must apply it offline.
    pub fn load_saved_location(&self) -> Option<SavedLocation> {
        self.load_settings().saved_location
    }

    /// Persist (or clear, with `None`) the explicitly-chosen
    /// location. Validated up front: an invalid location is an
    /// error (`invalid_saved_location`), never silently dropped,
    /// so an offline save either really lands or lib.rs knows it
    /// did not. Other settings are preserved via `update_settings`.
    pub fn save_saved_location(&self, location: Option<SavedLocation>) -> Result<Settings, String> {
        if let Some(loc) = &location {
            loc.validate()?;
        }
        self.update_settings(|s| s.saved_location = location)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn full_month_days(year: i32, month: u32) -> BTreeMap<String, DayTimes> {
        (1..=days_in_month(year, month))
            .map(|d| (format!("{year:04}-{month:02}-{d:02}"), day()))
            .collect()
    }

    /// A realistic complete cache: Dec 2026 + Jan 2027,
    /// fetched 2026-12-23 (round 6 completeness/freshness
    /// rules require real shapes, not one-day fixtures).
    fn realistic_cache() -> Cache {
        let mut days = full_month_days(2026, 12);
        days.extend(full_month_days(2027, 1));
        Cache {
            days,
            fetched_at_unix: 1_797_984_000,
            ..cache_fixture()
        }
    }

    fn day() -> DayTimes {
        DayTimes {
            fajr: "05:15".into(),
            sunrise: "06:48".into(),
            dhuhr: "11:54".into(),
            asr: "14:41".into(),
            maghrib: "16:59".into(),
            isha: "18:23".into(),
        }
    }

    #[test]
    fn parses_plain_and_suffixed_times() {
        assert_eq!(parse_time_to_minutes("05:15"), Some(315));
        assert_eq!(parse_time_to_minutes("05:15 (EET)"), Some(315));
        assert_eq!(normalize_time("5:15 (EET)").as_deref(), Some("05:15"));
    }

    #[test]
    fn rejects_junk_times() {
        // "+5:+5" (round 8, simple item 10): parse::<u32>()
        // accepts a leading '+', so the digit check is what
        // rejects it — ASCII digits only, like the strict
        // stored-day parser.
        for bad in [
            "24:00",
            "05:60",
            "5:5",
            "abc",
            "",
            "05:15:00",
            "+5:+5",
            "+5:05",
            "05:+5",
            "+5:+5 (EET)",
        ] {
            assert_eq!(parse_time_to_minutes(bad), None, "{bad}");
            assert_eq!(normalize_time(bad), None, "{bad}");
        }
    }

    #[test]
    fn day_must_be_a_plausible_sequence() {
        assert!(day_is_valid(&day()));
        let mut bad = day();
        // Asr 114 minutes before Dhuhr: beyond the -60 reversal
        // per-prayer offsets can explain (JS dayMinutes rejects).
        bad.asr = "10:00".into();
        assert!(!day_is_valid(&bad));
    }

    #[test]
    fn cache_validation_rejects_bad_method_and_dates() {
        let good = realistic_cache();
        assert!(cache_is_valid(&good));
        let mut wrong_method = good.clone();
        wrong_method.method = 99;
        assert!(!cache_is_valid(&wrong_method));
        let mut bad_key = good;
        bad_key.days.clear();
        bad_key.days.insert("22-12-2026".to_string(), day());
        assert!(!cache_is_valid(&bad_key));
    }

    #[test]
    fn timezone_validation() {
        assert!(valid_timezone("Africa/Cairo"));
        assert!(valid_timezone("UTC"));
        assert!(valid_timezone("Etc/GMT+2"));
        assert!(valid_timezone("Asia/Muscat"));
        assert!(valid_timezone("Asia/Bahrain"));
        // Backward aliases a real device/Aladhan may still report.
        assert!(valid_timezone("Asia/Calcutta"));
        assert!(valid_timezone("US/Eastern"));
        assert!(valid_timezone("Europe/Kiev"));
        for bad in [
            "",
            "  ",
            "Cairo",
            "Africa Cairo",
            "../etc",
            "Africa/Cairo;rm",
            // Shape-valid but invented (audit round 3, item 13):
            // the old shape-only check let these through.
            "Foo/Bar",
            "Africa/Nowhere",
            "America/Gotham",
            // Exact match only: stray spaces / wrong case reject.
            " Africa/Cairo",
            "Africa/Cairo ",
            "africa/cairo",
            "Factory",
            "localtime",
        ] {
            assert!(!valid_timezone(bad), "{bad}");
        }
        // Legacy cache with empty timezone is invalid, not Cairo-defaulted.
        let mut days = BTreeMap::new();
        days.insert("2026-12-22".to_string(), day());
        let legacy = Cache {
            location: Location::City {
                city: "Benha".into(),
                country: "Egypt".into(),
            },
            method: 5,
            school: 0,
            country: Some("Egypt".into()),
            timezone: String::new(),
            latitude: None,
            longitude: None,
            fetched_at_unix: 0,
            days,
            partial_error: None,
        };
        assert!(!cache_is_valid(&legacy));
    }

    #[test]
    fn corrupt_settings_file_is_detected() {
        let dir = std::env::temp_dir().join(format!("meeqat-test-corrupt-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = Store::new(dir.clone());
        assert!(!store.settings_file_corrupt()); // missing = first run
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("settings.json"), "{not json").unwrap();
        assert!(store.settings_file_corrupt());
        fs::write(dir.join("settings.json"), r#"{"autostart":false}"#).unwrap();
        assert!(!store.settings_file_corrupt());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn location_validation() {
        assert!(Location::City {
            city: " Benha ".into(),
            country: "Egypt".into()
        }
        .validate()
        .is_ok());
        assert!(Location::City {
            city: "".into(),
            country: "Egypt".into()
        }
        .validate()
        .is_err());
        assert!(Location::Coords {
            latitude: 30.46,
            longitude: 31.18
        }
        .validate()
        .is_ok());
        assert!(Location::Coords {
            latitude: 91.0,
            longitude: 0.0
        }
        .validate()
        .is_err());
    }

    #[test]
    fn atomic_round_trip_and_corrupt_cache_is_ignored() {
        let dir = std::env::temp_dir().join(format!("meeqat-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = Store::new(dir.clone());
        let cache = realistic_cache();
        store.save_cache(&cache).unwrap();
        assert_eq!(store.load_cache().unwrap().days.len(), 62);
        fs::write(dir.join("cache.json"), "{not json").unwrap();
        assert!(store.load_cache().is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_migration_old_file_defaults_autostart_and_tray_on() {
        // Batch 1 settings.json: form + scale. Legacy form:"compact"
        // is ignored (wide only); scale and defaults survive.
        let s = parse_settings(r#"{"form":"compact","scale":1.5}"#);
        assert_eq!(s.scale, 1.5);
        assert!(s.autostart);
        assert!(!s.autostart_registered);
        assert!(s.tray_visible);
        assert_eq!(s.autostart_error, None);
        assert_eq!(s.tray_error, None);
    }

    #[test]
    fn settings_reminder_default_off_and_school_default_standard() {
        let s = parse_settings("{}");
        assert!(!s.reminder_enabled);
        assert_eq!(s.asr_school, 0);
        let s = parse_settings(r#"{"reminder_enabled":true,"asr_school":1}"#);
        assert!(s.reminder_enabled);
        assert_eq!(s.asr_school, 1);
        // Junk school falls back to standard, reminder opt-in survives.
        let s = parse_settings(r#"{"reminder_enabled":true,"asr_school":7}"#);
        assert!(s.reminder_enabled);
        assert_eq!(s.asr_school, 0);
    }

    #[test]
    fn settings_adhan_defaults_on_fajr_separate_dst_auto() {
        let s = parse_settings("{}");
        assert!(s.adhan_enabled);
        assert!(s.adhan_prayers.fajr && s.adhan_prayers.isha);
        assert_eq!(s.adhan_volume, 0.8);
        assert!(s.prayer_notification_enabled);
        assert_eq!(s.dst_mode, "auto");
        let s = parse_settings(
            r#"{"adhan_enabled":false,"adhan_prayers":{"fajr":false},"adhan_volume":5,"dst_mode":"off"}"#,
        );
        assert!(!s.adhan_enabled);
        assert!(!s.adhan_prayers.fajr);
        assert!(s.adhan_prayers.dhuhr);
        assert_eq!(s.adhan_volume, 1.0);
        assert_eq!(s.dst_mode, "off");
        assert_eq!(parse_settings(r#"{"dst_mode":"junk"}"#).dst_mode, "auto");
    }

    #[test]
    fn method_auto_by_country_and_timezone() {
        assert_eq!(method_for_country("Egypt"), 5);
        assert_eq!(method_for_country("مصر"), 5);
        assert_eq!(method_for_country("Saudi Arabia"), 4);
        assert_eq!(method_for_country("United States"), 2);
        assert_eq!(method_for_country("Turkey"), 13);
        assert_eq!(method_for_country("Indonesia"), 20);
        assert_eq!(method_for_country("Germany"), 3);
        assert_eq!(method_for_timezone("Africa/Cairo"), 5);
        assert_eq!(method_for_timezone("America/New_York"), 2);
        assert_eq!(method_for_timezone("Asia/Jakarta"), 20);
        // Oman/Bahrain (audit round 3, item 5): Gulf method 8,
        // same as method_for_country — geolocation in Muscat or
        // Manama must not fall through to MWL (3).
        assert_eq!(country_for_timezone("Asia/Muscat"), Some("oman"));
        assert_eq!(country_for_timezone("Asia/Bahrain"), Some("bahrain"));
        assert_eq!(method_for_timezone("Asia/Muscat"), 8);
        assert_eq!(method_for_timezone("Asia/Bahrain"), 8);
        assert_eq!(method_for_country("Oman"), 8);
        assert_eq!(method_for_country("Bahrain"), 8);
        assert!(valid_method(20) && !valid_method(99) && !valid_method(6));
    }

    #[test]
    fn settings_global_defaults_and_clamps() {
        let s = parse_settings("{}");
        assert_eq!(s.calc_method, None);
        assert_eq!(s.language, "ar");
        assert_eq!(s.theme, "dark");
        assert_eq!(s.font_scale, 1.0);
        assert_eq!(s.offsets, Offsets::default());
        let s = parse_settings(
            r#"{"calc_method":4,"language":"en","theme":"light","font_scale":9,"hijri_adjust":1,"offsets":{"fajr":99,"isha":-99}}"#,
        );
        assert_eq!(s.calc_method, Some(4));
        assert_eq!(s.language, "en");
        assert_eq!(s.font_scale, 1.3);
        assert_eq!(s.offsets.fajr, 30);
        assert_eq!(s.offsets.isha, -30);
        assert_eq!(parse_settings(r#"{"calc_method":99}"#).calc_method, None);
    }

    #[test]
    fn themes_amoled_and_settings_split_migration() {
        // AMOLED is a real value for both windows.
        let s = parse_settings(r#"{"theme":"amoled","settings_theme":"light"}"#);
        assert_eq!(s.theme, "amoled");
        assert_eq!(s.settings_theme.as_deref(), Some("light"));
        // Pre-split record: old single theme becomes both.
        let s = parse_settings(r#"{"theme":"light"}"#);
        assert_eq!(s.theme, "light");
        assert_eq!(s.settings_theme.as_deref(), Some("light"));
        // Garbage falls back, pair stays consistent.
        let s = parse_settings(r#"{"theme":"neon","settings_theme":42}"#);
        assert_eq!(s.theme, "dark");
        assert_eq!(s.settings_theme.as_deref(), Some("dark"));
        let s = parse_settings(r#"{"theme":"amoled","settings_theme":"x"}"#);
        assert_eq!(s.settings_theme.as_deref(), Some("amoled"));
        // Backup: old envelope migrates, new keeps both.
        let old =
            parse_backup(r#"{"app":"meeqat","version":1,"settings":{"theme":"light"}}"#).unwrap();
        assert_eq!(old.settings_theme.as_deref(), Some("light"));
        let new = parse_backup(
            r#"{"app":"meeqat","version":1,"settings":{"theme":"amoled","settings_theme":"dark"}}"#,
        )
        .unwrap();
        assert_eq!(new.theme, "amoled");
        assert_eq!(new.settings_theme.as_deref(), Some("dark"));
        // Serialized form carries both (export mirror).
        let json = serde_json::to_value(&new).unwrap();
        assert_eq!(json["theme"], "amoled");
        assert_eq!(json["settings_theme"], "dark");
    }

    #[test]
    fn settings_explicit_false_is_respected() {
        let s = parse_settings(r#"{"scale":1.0,"autostart":false,"tray_visible":false}"#);
        assert!(!s.autostart);
        assert!(!s.tray_visible);
    }

    #[test]
    fn settings_corrupt_or_partial_falls_back_to_defaults() {
        assert_eq!(parse_settings("{not json"), Settings::default());
        assert_eq!(parse_settings("{}"), Settings::default());
        let s = parse_settings(r#"{"form":"bogus","scale":99}"#);
        assert_eq!(s.scale, 2.5);
        assert!(s.autostart && s.tray_visible);
    }

    #[test]
    fn settings_mixed_valid_keeps_explicit_opt_out() {
        // One wrong-typed field must not reset the rest: the explicit
        // autostart/tray opt-out survives a corrupt scale.
        let s = parse_settings(
            r#"{"autostart":false,"tray_visible":false,"scale":"big","form":"compact"}"#,
        );
        assert!(!s.autostart);
        assert!(!s.tray_visible);
        assert_eq!(s.scale, 1.0);
    }

    #[test]
    fn settings_update_preserves_untouched_fields() {
        let dir = std::env::temp_dir().join(format!("meeqat-test-settings-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = Store::new(dir.clone());
        // User turns autostart + tray off.
        store
            .update_settings(|s| {
                s.autostart = false;
                s.tray_visible = false;
            })
            .unwrap();
        // A later scale save must not re-enable either.
        let after = store.update_settings(|s| s.scale = 1.25).unwrap();
        assert!(!after.autostart);
        assert!(!after.tray_visible);
        assert_eq!(store.load_settings(), after);
        let _ = fs::remove_dir_all(&dir);
    }

    fn reykjavik_day() -> DayTimes {
        // High-latitude summer: Maghrib/Isha after midnight (audit 4).
        DayTimes {
            fajr: "02:06".into(),
            sunrise: "02:55".into(),
            dhuhr: "13:30".into(),
            asr: "18:10".into(),
            maghrib: "00:04".into(),
            isha: "00:53".into(),
        }
    }

    #[test]
    fn day_crossing_midnight_is_valid_and_unwraps() {
        let day = reykjavik_day();
        assert!(day_is_valid(&day));
        let mins = unwrapped_day_minutes(&day).unwrap();
        assert_eq!(mins[4], 24 * 60 + 4);
        assert_eq!(mins[5], 24 * 60 + 53);
        // Only Isha after midnight is also fine.
        let mut late_isha = day.clone();
        late_isha.maghrib = "23:40".into();
        late_isha.isha = "00:30".into();
        assert!(day_is_valid(&late_isha));
    }

    #[test]
    fn corrupt_days_still_rejected_despite_midnight_wrap() {
        // Asr 114 minutes before Dhuhr: no representative has a
        // gap in [-60, 840] (the next one is 1326 ahead).
        let mut bad = day();
        bad.dhuhr = "12:16".into();
        bad.asr = "10:22".into();
        assert!(!day_is_valid(&bad));
        // Maghrib in the morning, Isha in the evening: span > 24h.
        let mut bad = day();
        bad.maghrib = "10:00".into();
        assert!(!day_is_valid(&bad));
        // Sunrise 75 minutes before Fajr: beyond the -60 offset
        // explanation.
        let mut bad = day();
        bad.sunrise = "04:00".into();
        assert!(!day_is_valid(&bad));
        // Isha clocked before Maghrib unwraps a full extra day:
        // gap 2820-1444 > 840.
        let mut bad = reykjavik_day();
        bad.isha = "23:00".into();
        assert!(!day_is_valid(&bad));
        // Asr 150 minutes before Dhuhr at Reykjavik: likewise no
        // representative in [-60, 840].
        let mut bad = reykjavik_day();
        bad.asr = "11:00".into();
        assert!(!day_is_valid(&bad));
        // Isha absurdly late after an early Maghrib (gap > 12h).
        let mut bad = day();
        bad.isha = "10:00".into();
        assert!(!day_is_valid(&bad));
    }

    #[test]
    fn day_validation_mirrors_js_day_minutes() {
        // Audit round 3, critical 3: exact JS dayMinutes rules.
        // Fairbanks 21 June (calc.js values, round-2 JS test):
        // method 4 spans EXACTLY 1440 Fajr->Isha, method 8 more;
        // both are valid days a whole Aladhan month must survive.
        let fairbanks4 = DayTimes {
            fajr: "02:18".into(),
            sunrise: "02:58".into(),
            dhuhr: "13:53".into(),
            asr: "18:48".into(),
            maghrib: "00:48".into(),
            isha: "02:18".into(),
        };
        let mins = unwrapped_day_minutes(&fairbanks4).unwrap();
        assert_eq!(mins[5] - mins[0], 1440);
        let mut fairbanks8 = fairbanks4.clone();
        fairbanks8.fajr = "02:15".into();
        let mins = unwrapped_day_minutes(&fairbanks8).unwrap();
        assert_eq!(mins[5] - mins[0], 1443);
        // Equal neighbours are allowed (Dhuhr/Asr sharing a
        // minute; Maghrib/Isha sharing one after midnight).
        let mut equal = day();
        equal.asr = equal.dhuhr.clone();
        assert!(day_is_valid(&equal));
        let mut equal = reykjavik_day();
        equal.isha = equal.maghrib.clone();
        assert!(day_is_valid(&equal));
        // A second midnight wrap: evening Fajr (previous evening,
        // negative), then Isha after the NEXT midnight.
        let second_wrap = DayTimes {
            fajr: "23:10".into(),
            sunrise: "00:40".into(),
            dhuhr: "08:00".into(),
            asr: "14:00".into(),
            maghrib: "23:50".into(),
            isha: "00:20".into(),
        };
        assert_eq!(
            unwrapped_day_minutes(&second_wrap),
            Some([-50, 40, 480, 840, 1430, 1460])
        );
        // Gap boundary: exactly 840 passes, 841 rejects.
        let gap840 = DayTimes {
            fajr: "00:00".into(),
            sunrise: "14:00".into(),
            dhuhr: "14:30".into(),
            asr: "15:00".into(),
            maghrib: "18:00".into(),
            isha: "19:00".into(),
        };
        assert!(day_is_valid(&gap840));
        let mut gap841 = gap840.clone();
        gap841.sunrise = "14:01".into();
        assert!(!day_is_valid(&gap841));
        // Span boundary: 1799 passes, exactly 1800 rejects.
        let span1799 = DayTimes {
            fajr: "00:00".into(),
            sunrise: "00:30".into(),
            dhuhr: "14:00".into(),
            asr: "14:30".into(),
            maghrib: "04:00".into(),
            isha: "05:59".into(),
        };
        assert!(day_is_valid(&span1799));
        let mut span1800 = span1799.clone();
        span1800.isha = "06:00".into();
        assert!(!day_is_valid(&span1800));
        // Genuinely corrupt days still reject: collapsed all-equal
        // (span < 60) and a reversed pair.
        let collapsed = DayTimes {
            fajr: "12:00".into(),
            sunrise: "12:00".into(),
            dhuhr: "12:00".into(),
            asr: "12:00".into(),
            maghrib: "12:00".into(),
            isha: "12:00".into(),
        };
        assert!(!day_is_valid(&collapsed));
        let mut reversed = day();
        reversed.maghrib = "10:00".into(); // before Asr, gap > 840
        assert!(!day_is_valid(&reversed));
        // Span floor boundary: exactly 60 passes, 59 rejects.
        let span60 = DayTimes {
            fajr: "00:00".into(),
            sunrise: "00:10".into(),
            dhuhr: "00:20".into(),
            asr: "00:30".into(),
            maghrib: "00:40".into(),
            isha: "01:00".into(),
        };
        assert_eq!(
            unwrapped_day_minutes(&span60),
            Some([0, 10, 20, 30, 40, 60])
        );
        let mut span59 = span60.clone();
        span59.isha = "00:59".into();
        assert!(!day_is_valid(&span59));
    }

    #[test]
    fn day_anchor_relative_to_dhuhr_mirrors_js() {
        // Round 14, medium 6, report scenario literally: a
        // whole day shifted into the afternoon (zone/coordinate
        // mismatch) is TODAY, not yesterday — the old
        // Fajr-after-12:00 rule unwrapped every event negative
        // and no countdown/adhan ever fired for it. JS
        // dayMinutes returns exactly these minutes.
        let afternoon = DayTimes {
            fajr: "12:20".into(),
            sunrise: "12:40".into(),
            dhuhr: "13:00".into(),
            asr: "14:00".into(),
            maghrib: "15:00".into(),
            isha: "16:00".into(),
        };
        assert_eq!(
            unwrapped_day_minutes(&afternoon),
            Some([740, 760, 780, 840, 900, 960])
        );
        // The sequence still distinguishes a genuine previous
        // evening: Fajr 23:10 before a morning sunrise is the
        // night that ends this morning.
        let night_before = DayTimes {
            fajr: "23:10".into(),
            sunrise: "06:00".into(),
            dhuhr: "12:00".into(),
            asr: "15:00".into(),
            maghrib: "18:00".into(),
            isha: "19:30".into(),
        };
        assert_eq!(
            unwrapped_day_minutes(&night_before),
            Some([-50, 360, 720, 900, 1080, 1170])
        );
        // Lulea placement is unchanged by the new anchor.
        let lulea = DayTimes {
            fajr: "23:44".into(),
            sunrise: "23:30".into(),
            dhuhr: "11:33".into(),
            asr: "16:30".into(),
            maghrib: "23:07".into(),
            isha: "23:22".into(),
        };
        assert_eq!(
            unwrapped_day_minutes(&lulea),
            Some([-16, -30, 693, 990, 1387, 1402])
        );
    }

    #[test]
    fn day_validation_backward_offsets_mirror_js() {
        // Final JS dayMinutes rules 3-4: a neighbour reversal the
        // ±30 per-prayer offsets can explain keeps the day, with
        // each event at its true instant. Asr 54 minutes before
        // Dhuhr (raw gap 6, offsets +30/-30) is valid — the old
        // forward-only unwrap rejected it as a ~23h gap.
        let mut minus54 = day();
        minus54.asr = "11:00".into();
        assert_eq!(
            unwrapped_day_minutes(&minus54),
            Some([315, 408, 714, 660, 1019, 1103])
        );
        // A 114-minute reversal cannot come from offsets.
        let mut minus114 = day();
        minus114.dhuhr = "12:16".into();
        minus114.asr = "10:22".into();
        assert_eq!(unwrapped_day_minutes(&minus114), None);
        // Backward-gap boundary: exactly -60 passes (raw gap 0,
        // offsets +30/-30), -61 has no representative in
        // [-60, 840] and rejects.
        let mut minus60 = day();
        minus60.dhuhr = "12:16".into();
        minus60.asr = "11:16".into();
        assert_eq!(
            unwrapped_day_minutes(&minus60),
            Some([315, 408, 736, 676, 1019, 1103])
        );
        let mut minus61 = minus60.clone();
        minus61.asr = "11:15".into();
        assert_eq!(unwrapped_day_minutes(&minus61), None);
        // Descending staircase: each -50 step fits rule 3, but no
        // non-decreasing raw sequence within ±30 explains it
        // (rule 4) — JS rejects this exact day.
        let staircase = DayTimes {
            fajr: "12:00".into(),
            sunrise: "11:10".into(),
            dhuhr: "10:20".into(),
            asr: "09:30".into(),
            maghrib: "20:00".into(),
            isha: "20:30".into(),
        };
        assert_eq!(unwrapped_day_minutes(&staircase), None);
        // Lulea 21 June, DST forced off (-60) + sunrise offset
        // -30 (calc.js values, round-3 JS test): sunrise wraps to
        // the previous evening, BEFORE Fajr, and the day stays
        // valid; Maghrib/Isha unwrap to the same evening.
        let lulea = DayTimes {
            fajr: "23:44".into(),
            sunrise: "23:30".into(),
            dhuhr: "11:33".into(),
            asr: "16:30".into(),
            maghrib: "23:07".into(),
            isha: "23:22".into(),
        };
        assert_eq!(
            unwrapped_day_minutes(&lulea),
            Some([-16, -30, 693, 990, 1387, 1402])
        );
        // Sunrise offset -1 instead: sunrise 23:59, just after
        // Fajr, same unwrapped evening.
        let mut lulea_minus1 = lulea.clone();
        lulea_minus1.sunrise = "23:59".into();
        assert_eq!(
            unwrapped_day_minutes(&lulea_minus1),
            Some([-16, -1, 693, 990, 1387, 1402])
        );
        // Reykjavik with Asr clocked 01:00 unwraps Asr past
        // midnight (1500) and Maghrib then reverses -56 from it:
        // JS accepts this exact day, so the mirror must too.
        let mut reyk_asr = reykjavik_day();
        reyk_asr.asr = "01:00".into();
        assert_eq!(
            unwrapped_day_minutes(&reyk_asr),
            Some([126, 175, 810, 1500, 1444, 1493])
        );
        // Rule 1 strictness matches the JS parser: a stored
        // Aladhan suffix or a sign is invalid (normalization
        // strips the suffix before validation), while the JS
        // parser's 1-digit hour is accepted.
        let mut suffixed = day();
        suffixed.fajr = "05:15 (EET)".into();
        assert_eq!(unwrapped_day_minutes(&suffixed), None);
        let mut signed = day();
        signed.fajr = "+5:15".into();
        assert_eq!(unwrapped_day_minutes(&signed), None);
        let mut one_digit = day();
        one_digit.fajr = "5:15".into();
        assert!(day_is_valid(&one_digit));
    }

    #[test]
    fn date_keys_are_real_calendar_dates() {
        assert!(valid_date_key("2026-02-28"));
        assert!(valid_date_key("2028-02-29")); // leap year
        for bad in [
            "2026-02-31",
            "2026-02-29",
            "2026-04-31",
            "2026-13-01",
            "2026-00-10",
            "2026-01-00",
            "2026-+1-01",
            "1999-12-31",
            "2101-01-01",
        ] {
            assert!(!valid_date_key(bad), "{bad}");
        }
        assert!(valid_year_month(2026, 12));
        assert!(!valid_year_month(2026, 13));
        assert!(!valid_year_month(2100, 12));
        assert!(!valid_year_month(1999, 1));
    }

    #[test]
    fn cache_validation_bounds_coords_days_and_partial_code() {
        let days: BTreeMap<String, DayTimes> = (1..=30)
            .map(|d| (format!("2026-06-{d:02}"), reykjavik_day()))
            .collect();
        let mut cache = Cache {
            location: Location::City {
                city: "Reykjavik".into(),
                country: "Iceland".into(),
            },
            method: 3,
            school: 0,
            country: Some("Iceland".into()),
            timezone: "Atlantic/Reykjavik".into(),
            latitude: Some(64.15),
            longitude: Some(-21.94),
            fetched_at_unix: 1_782_000_000, // 2026-06-21
            days,
            partial_error: Some("rate_limited".into()),
        };
        assert!(cache_is_valid(&cache));
        cache.latitude = Some(91.0);
        assert!(!cache_is_valid(&cache));
        cache.latitude = None; // one-sided coords
        assert!(!cache_is_valid(&cache));
        cache.longitude = None;
        assert!(cache_is_valid(&cache));
        cache.partial_error = Some("junk".into());
        assert!(!cache_is_valid(&cache));
        cache.partial_error = None;
        cache.fetched_at_unix = -5;
        assert!(!cache_is_valid(&cache));
    }

    #[test]
    fn cache_rejects_spaced_timezone_and_engine_coords_mismatch() {
        // Audit round 3: a cache timezone with stray spaces, or
        // engine coordinates that disagree with a coords location
        // identity, is invalid — never silently applied.
        let mut cache = Cache {
            location: Location::Coords {
                latitude: 30.4668,
                longitude: 31.1848,
            },
            country: Some("egypt".into()),
            ..realistic_cache()
        };
        assert!(cache_is_valid(&cache));
        cache.timezone = " Africa/Cairo".into();
        assert!(!cache_is_valid(&cache));
        cache.timezone = "Africa/Cairo ".into();
        assert!(!cache_is_valid(&cache));
        cache.timezone = "Foo/Bar".into();
        assert!(!cache_is_valid(&cache));
        cache.timezone = "Africa/Cairo".into();
        cache.latitude = Some(40.0); // engine somewhere else
        assert!(!cache_is_valid(&cache));
        cache.latitude = Some(30.4668);
        cache.longitude = Some(31.1849);
        assert!(!cache_is_valid(&cache));
        cache.longitude = Some(31.1848);
        assert!(cache_is_valid(&cache));
    }

    #[test]
    fn numeric_conversions_never_wrap_silently() {
        // Audit round 3: range-check/clamp in the wide type
        // before narrowing to u32/i32.
        // 2^32+4 is not method 4; it is no manual method (auto).
        assert_eq!(
            parse_settings(r#"{"calc_method":4294967300}"#).calc_method,
            None
        );
        assert_eq!(parse_settings(r#"{"calc_method":4}"#).calc_method, Some(4));
        // hijri_adjust mirrors JS normalizeSettings (round 6):
        // only exactly -1/+1 survive; 5, -2, 2^32 and 0.5 are
        // invalid and become 0 — never clamped to +-1, never
        // wrapped into a valid-looking value.
        assert_eq!(
            parse_settings(r#"{"hijri_adjust":4294967296}"#).hijri_adjust,
            0
        );
        assert_eq!(
            parse_settings(r#"{"hijri_adjust":-4294967296}"#).hijri_adjust,
            0
        );
        assert_eq!(parse_settings(r#"{"hijri_adjust":5}"#).hijri_adjust, 0);
        assert_eq!(parse_settings(r#"{"hijri_adjust":-2}"#).hijri_adjust, 0);
        assert_eq!(parse_settings(r#"{"hijri_adjust":0.5}"#).hijri_adjust, 0);
        assert_eq!(parse_settings(r#"{"hijri_adjust":1}"#).hijri_adjust, 1);
        assert_eq!(parse_settings(r#"{"hijri_adjust":-1}"#).hijri_adjust, -1);
        // Huge offsets clamp to ±30, never wrap in-range.
        let s = parse_settings(r#"{"offsets":{"fajr":4294967326,"isha":-4294967326}}"#);
        assert_eq!(s.offsets.fajr, 30);
        assert_eq!(s.offsets.isha, -30);
    }

    #[test]
    fn corrupt_settings_quarantined_once_before_overwrite() {
        let dir =
            std::env::temp_dir().join(format!("meeqat-test-quarantine-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("settings.json"), "{corrupt!!").unwrap();
        let store = Store::new(dir.clone());
        assert!(store.settings_file_corrupt());
        // First write quarantines instead of destroying.
        store.update_settings(|s| s.scale = 1.5).unwrap();
        let quarantined = store.quarantined_settings_path().unwrap();
        assert_eq!(fs::read_to_string(&quarantined).unwrap(), "{corrupt!!");
        assert_eq!(store.load_settings().scale, 1.5);
        // Corrupt signal survives the rewrite for this session, so
        // startup still will not auto-register autostart on defaults.
        assert!(store.settings_file_corrupt());
        // Second write: no second quarantine file.
        store.update_settings(|s| s.scale = 1.25).unwrap();
        let corrupt_files = fs::read_dir(&dir)
            .unwrap()
            .filter(|e| {
                e.as_ref()
                    .map(|e| e.file_name().to_string_lossy().contains(".corrupt-"))
                    .unwrap_or(false)
            })
            .count();
        assert_eq!(corrupt_files, 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn partial_cache_save_merges_previous_month() {
        let dir = std::env::temp_dir().join(format!("meeqat-test-partial-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = Store::new(dir.clone());
        // Fetched dates are realistic (never future): a
        // partial January fetched in December is the
        // December-failed/January-succeeded case.
        let mk = |months: &[(i32, u32)], partial: Option<&str>, fetched: &str| {
            let mut days = BTreeMap::new();
            for (year, month) in months {
                days.extend(full_month_days(*year, *month));
            }
            Cache {
                days,
                partial_error: partial.map(|s| s.to_string()),
                fetched_at_unix: date_key_ordinal(fetched).unwrap() * 86_400,
                ..realistic_cache()
            }
        };
        store
            .save_cache(&mk(&[(2026, 11), (2026, 12)], None, "2026-11-15"))
            .unwrap();
        // December-only partial must not drop November.
        store
            .save_cache(&mk(&[(2026, 12)], Some("offline"), "2026-12-23"))
            .unwrap();
        let loaded = store.load_cache().unwrap();
        assert_eq!(loaded.days.len(), 61);
        assert!(loaded.days.contains_key("2026-11-30"));
        assert_eq!(loaded.partial_error.as_deref(), Some("offline"));
        // A complete fetch replaces and clears the partial flag.
        store
            .save_cache(&mk(&[(2026, 12), (2027, 1)], None, "2026-12-23"))
            .unwrap();
        let loaded = store.load_cache().unwrap();
        assert_eq!(loaded.days.len(), 62);
        assert_eq!(loaded.partial_error, None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn empty_shortcut_means_disabled_not_default() {
        let s = parse_settings(r#"{"shortcut_toggle":"","shortcut_stop":"  "}"#);
        assert_eq!(s.shortcut_toggle, "");
        assert_eq!(s.shortcut_stop, "");
        // Missing still defaults.
        let s = parse_settings("{}");
        assert_eq!(s.shortcut_toggle, "Ctrl+Alt+M");
        assert_eq!(s.shortcut_stop, "Ctrl+Alt+S");
    }

    #[test]
    fn tracking_corrupt_entry_does_not_drop_record() {
        let s = parse_settings(
            r#"{"tracking":{"2026-12-22":{"fajr":true,"isha":"yes"},"2026-02-31":{"fajr":true},"2026-12-23":"junk","2026-12-24":{"dhuhr":true}}}"#,
        );
        assert_eq!(s.tracking.len(), 2);
        assert!(s.tracking["2026-12-22"].fajr);
        assert!(!s.tracking["2026-12-22"].isha);
        assert!(s.tracking["2026-12-24"].dhuhr);
    }

    #[test]
    fn checked_settings_write_refusal_writes_nothing() {
        // Round 7, item 1: a conditional write refused
        // against the stored state must not touch the file.
        let dir = std::env::temp_dir().join(format!("meeqat-checked-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let store = Store::new(dir.clone());
        store
            .update_settings(|s| s.tracking_enabled = false)
            .unwrap();
        let before = std::fs::read(dir.join("settings.json")).unwrap();
        let refused = store.update_settings_checked(|s| {
            if !s.tracking_enabled {
                return Err("tracking_disabled".to_string());
            }
            s.tracking.insert(
                "2026-12-23".into(),
                TrackingDay {
                    fajr: true,
                    ..TrackingDay::default()
                },
            );
            Ok(())
        });
        assert_eq!(refused.unwrap_err(), "tracking_disabled");
        assert_eq!(std::fs::read(dir.join("settings.json")).unwrap(), before);
        assert!(store.load_settings().tracking.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_bounds_monitor_and_tracking_growth() {
        let long_name = "x".repeat(MAX_MONITOR_NAME_CHARS + 1);
        let s = parse_settings(&format!(r#"{{"monitor_name":"{long_name}"}}"#));
        assert_eq!(s.monitor_name, None);
        let s = parse_settings(r#"{"monitor_name":"  DELL U2723  "}"#);
        assert_eq!(s.monitor_name.as_deref(), Some("DELL U2723"));
        // Tracking cap keeps the newest days.
        let mut settings = Settings::default();
        let (mut year, mut month, mut day) = (2020i32, 1u32, 1u32);
        for _ in 0..(MAX_TRACKING_DAYS + 5) {
            settings.tracking.insert(
                format!("{year:04}-{month:02}-{day:02}"),
                TrackingDay::default(),
            );
            day += 1;
            if day > days_in_month(year, month) {
                day = 1;
                month += 1;
                if month > 12 {
                    month = 1;
                    year += 1;
                }
            }
        }
        assert_eq!(settings.tracking.len(), MAX_TRACKING_DAYS + 5);
        let cleaned = settings.clean();
        assert_eq!(cleaned.tracking.len(), MAX_TRACKING_DAYS);
        assert!(!cleaned.tracking.contains_key("2020-01-01")); // oldest pruned
    }

    #[test]
    fn backup_size_cap_and_round_trip() {
        let settings = parse_settings(r#"{"shortcut_toggle":""}"#);
        let backup = make_backup(&settings);
        assert_eq!(parse_backup(&backup).unwrap().shortcut_toggle, "");
        let huge = "x".repeat(MAX_BACKUP_BYTES + 1);
        assert!(parse_backup(&huge).is_err());
    }

    #[test]
    fn backup_overlong_shortcut_is_an_error_not_a_silent_default() {
        // Audit round 3: >64 chars in a backup must surface as an
        // import error before clean() can substitute the default.
        let long = "x".repeat(65);
        for key in ["shortcut_toggle", "shortcut_stop"] {
            let backup =
                format!(r#"{{"app":"meeqat","version":1,"settings":{{"{key}":"{long}"}}}}"#);
            assert_eq!(
                parse_backup(&backup).unwrap_err(),
                "invalid_backup_shortcut",
                "{key}"
            );
        }
        // Exactly 64 (after trimming) is accepted and preserved.
        let exact = "x".repeat(64);
        let backup = format!(
            r#"{{"app":"meeqat","version":1,"settings":{{"shortcut_toggle":" {exact} "}}}}"#
        );
        assert_eq!(parse_backup(&backup).unwrap().shortcut_toggle, exact);
    }

    #[test]
    fn generation_claim_rollback_only_when_current() {
        use std::sync::atomic::Ordering::SeqCst;
        let gen = std::sync::atomic::AtomicU64::new(7);
        let claimed = claim_generation(&gen);
        assert_eq!(claimed, 8);
        // A newer claim supersedes: rollback must fail and change
        // nothing.
        let newer = claim_generation(&gen);
        assert_eq!(newer, 9);
        assert!(!rollback_generation(&gen, claimed));
        assert_eq!(gen.load(SeqCst), 9);
        // Rolling back the current claim invalidates by ADVANCING
        // to a fresh value, never by returning to a previous one.
        assert!(rollback_generation(&gen, newer));
        assert_eq!(gen.load(SeqCst), 10);
        // Repeated/superseded rollbacks are no-ops.
        assert!(!rollback_generation(&gen, newer));
        assert!(!rollback_generation(&gen, claimed));
        assert_eq!(gen.load(SeqCst), 10);
        // The next claim continues past every value ever used.
        assert_eq!(claim_generation(&gen), 11);
    }

    #[test]
    fn generation_rollback_never_reuses_a_value_for_a_stale_refresh() {
        // Round-2 audit item 9, the exact overwrite scenario: a
        // background refresh captures the generation during a
        // claimed change; that change fails and rolls back; a later
        // change succeeds. With the old decrementing rollback the
        // later claim re-issued the captured number, so the stale
        // refresh saw "current" and saved the old location over the
        // new one. Monotonic invalidation must refuse it.
        use std::sync::atomic::Ordering::SeqCst;
        let gen = std::sync::atomic::AtomicU64::new(4);
        // Refresh captured before any change.
        let bg_before = gen.load(SeqCst);
        // Change A claims 5; a refresh starting during A's fetch
        // captures 5 while still fetching the OLD location.
        let claim_a = claim_generation(&gen);
        assert_eq!(claim_a, 5);
        let bg_during_a = gen.load(SeqCst);
        assert_eq!(bg_during_a, 5);
        // A's fetch fails offline: rollback.
        assert!(rollback_generation(&gen, claim_a));
        // Change B claims and succeeds; its guarded save is current.
        let claim_b = claim_generation(&gen);
        assert_eq!(gen.load(SeqCst), claim_b);
        assert_ne!(claim_b, bg_during_a, "B must not re-issue A's number");
        // Both stale refreshes are refused by the equality guard
        // lib.rs applies in save_cache_guarded.
        assert_ne!(gen.load(SeqCst), bg_during_a);
        assert_ne!(gen.load(SeqCst), bg_before);
        // And no later claim/rollback cycle ever returns to 5.
        assert!(rollback_generation(&gen, claim_b));
        assert!(claim_generation(&gen) > claim_b);
        assert_ne!(gen.load(SeqCst), bg_during_a);
    }

    #[test]
    fn saved_location_offline_coords_round_trip_through_store() {
        let dir =
            std::env::temp_dir().join(format!("meeqat-test-saved-loc-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = Store::new(dir.clone());
        assert_eq!(store.load_saved_location(), None);
        // Offline geolocation fix: device zone, still provisional.
        let loc =
            SavedLocation::from_coords(30.4668, 31.1848, "Africa/Cairo".to_string(), true).unwrap();
        let saved = store.save_saved_location(Some(loc.clone())).unwrap();
        assert_eq!(saved.saved_location.as_ref(), Some(&loc));
        // Read back from disk (fresh Store, same dir).
        let reread = Store::new(dir.clone()).load_saved_location().unwrap();
        assert_eq!(reread, loc);
        assert_eq!(reread.name, "موقعي الحالي");
        assert!(reread.timezone_provisional);
        // Other settings survive a saved-location write, and the
        // location survives an unrelated settings write.
        store.update_settings(|s| s.autostart = false).unwrap();
        let settings = store.load_settings();
        assert!(!settings.autostart);
        assert_eq!(settings.saved_location.as_ref(), Some(&loc));
        // Clearing works; an invalid location is rejected loudly,
        // not silently dropped.
        let mut bad = loc.clone();
        bad.latitude = Some(91.0);
        assert_eq!(
            store.save_saved_location(Some(bad)),
            Err("invalid_saved_location".to_string())
        );
        assert_eq!(store.load_saved_location().as_ref(), Some(&loc));
        store.save_saved_location(None).unwrap();
        assert_eq!(store.load_saved_location(), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn saved_location_old_settings_file_without_field_loads() {
        // Pre-field settings.json (and a full old backup) load with
        // saved_location = None, everything else intact.
        let s = parse_settings(r#"{"scale":1.5,"autostart":false}"#);
        assert_eq!(s.saved_location, None);
        assert_eq!(s.scale, 1.5);
        assert!(!s.autostart);
        // Backup round-trip carries the field when present.
        let with_loc = Settings {
            saved_location: Some(
                SavedLocation::from_coords(30.4668, 31.1848, "Africa/Cairo".into(), true).unwrap(),
            ),
            ..Settings::default()
        };
        let restored = parse_backup(&make_backup(&with_loc)).unwrap();
        assert_eq!(restored.saved_location, with_loc.saved_location);
    }

    #[test]
    fn saved_location_corrupt_values_are_rejected() {
        // Constructor-level validation.
        for (lat, lng) in [
            (91.0, 0.0),
            (0.0, 181.0),
            (f64::NAN, 0.0),
            (0.0, f64::INFINITY),
        ] {
            assert!(
                SavedLocation::from_coords(lat, lng, "Africa/Cairo".into(), true).is_err(),
                "{lat},{lng}"
            );
        }
        // Garbage timezone, and empty timezone presented as
        // confirmed, are rejected; empty+provisional is the one
        // allowed "unknown offline" shape.
        assert!(SavedLocation::from_coords(30.0, 31.0, "Cairo!!".into(), true).is_err());
        assert!(SavedLocation::from_coords(30.0, 31.0, String::new(), false).is_err());
        assert!(SavedLocation::from_coords(30.0, 31.0, String::new(), true).is_ok());
        // Identity/engine coordinate mismatch is rejected.
        assert!(SavedLocation::new(
            "x".into(),
            Location::Coords {
                latitude: 30.0,
                longitude: 31.0
            },
            Some(40.0),
            Some(31.0),
            "Africa/Cairo".into(),
            true,
            None,
        )
        .is_err());
        // Parser-level: every corrupt shape drops to None while a
        // sibling explicit opt-out survives.
        for bad in [
            r#"{"name":"x","location":{"kind":"coords","latitude":91,"longitude":31},"latitude":91,"longitude":31,"timezone":"Africa/Cairo","timezone_provisional":true}"#,
            r#"{"name":"x","location":{"kind":"coords","latitude":30,"longitude":31},"latitude":"30","longitude":31,"timezone":"Africa/Cairo"}"#,
            r#"{"name":"x","location":{"kind":"coords","latitude":30,"longitude":31},"latitude":30,"longitude":31,"timezone":"not a zone"}"#,
            r#"{"name":"x","location":{"kind":"coords","latitude":30,"longitude":31},"latitude":30,"longitude":31,"timezone":""}"#,
            r#"{"name":"","location":{"kind":"coords","latitude":30,"longitude":31},"latitude":30,"longitude":31,"timezone":"Africa/Cairo"}"#,
            r#"{"name":"x","location":{"kind":"coords","latitude":30,"longitude":31},"latitude":31,"longitude":31,"timezone":"Africa/Cairo"}"#,
            r#"{"name":"x","location":{"kind":"bogus"},"latitude":30,"longitude":31,"timezone":"Africa/Cairo"}"#,
            r#"{"name":42,"location":{"kind":"coords","latitude":30,"longitude":31},"latitude":30,"longitude":31,"timezone":"Africa/Cairo"}"#,
            r#"{"name":"x","location":{"kind":"coords","latitude":30,"longitude":31},"latitude":30,"longitude":31,"timezone":"Africa/Cairo","timezone_provisional":"yes"}"#,
            r#""just a string""#,
        ] {
            let s = parse_settings(&format!(r#"{{"autostart":false,"saved_location":{bad}}}"#));
            assert_eq!(s.saved_location, None, "{bad}");
            assert!(!s.autostart, "{bad}");
        }
        // A well-formed persisted value parses exactly.
        let s = parse_settings(
            r#"{"saved_location":{"name":"موقعي الحالي","location":{"kind":"coords","latitude":30.4668,"longitude":31.1848},"latitude":30.4668,"longitude":31.1848,"timezone":"Africa/Cairo","timezone_provisional":true}}"#,
        );
        let loc = s.saved_location.unwrap();
        assert_eq!(loc.latitude, Some(30.4668));
        assert!(loc.timezone_provisional);
        assert_eq!(loc.country, None);
    }

    #[test]
    fn saved_location_from_cache_is_confirmed() {
        let mut days = BTreeMap::new();
        days.insert("2026-12-22".to_string(), day());
        let cache = Cache {
            location: Location::City {
                city: "Benha".into(),
                country: "Egypt".into(),
            },
            method: 5,
            school: 0,
            country: Some("Egypt".into()),
            timezone: "Africa/Cairo".into(),
            latitude: Some(30.4668),
            longitude: Some(31.1848),
            fetched_at_unix: 1,
            days,
            partial_error: None,
        };
        let loc = SavedLocation::from_cache(&cache).unwrap();
        assert_eq!(loc.name, "بنها، مصر");
        assert!(!loc.timezone_provisional);
        assert_eq!(loc.country.as_deref(), Some("Egypt"));
        // Benha cache without coordinates: known position
        // is restored, identity stays durable.
        let mut legacy = cache.clone();
        legacy.latitude = None;
        legacy.longitude = None;
        let loc = SavedLocation::from_cache(&legacy).unwrap();
        assert_eq!(loc.engine_coords(), Some((30.4668, 31.1848)));
        // Ordinary city cache without coordinates (every
        // real city search: Aladhan meta is placeholder
        // only) becomes the durable identity-only record
        // instead of erasing saved_location.
        let mut alex = cache;
        alex.location = Location::City {
            city: "Alexandria".into(),
            country: "Egypt".into(),
        };
        alex.latitude = None;
        alex.longitude = None;
        let loc = SavedLocation::from_cache(&alex).unwrap();
        assert_eq!(loc.latitude, None);
        assert_eq!(loc.longitude, None);
        assert_eq!(loc.engine_coords(), None);
        assert_eq!(loc.timezone, "Africa/Cairo");
        assert!(!loc.timezone_provisional);
        // Poisoned placeholder cache heals the same way.
        alex.latitude = Some(8.8888888);
        alex.longitude = Some(7.7777777);
        let loc = SavedLocation::from_cache(&alex).unwrap();
        assert_eq!(loc.latitude, None);
        assert_eq!(loc.location.label(), "Alexandria، Egypt");
    }

    #[test]
    fn saved_city_identity_only_and_placeholder_healing() {
        // Identity-only city record round-trips through
        // settings parse + clean + backup parse.
        let raw = r#"{"saved_location":{"name":"Alexandria، Egypt","location":{"kind":"city","city":"Alexandria","country":"Egypt"},"latitude":null,"longitude":null,"timezone":"Africa/Cairo","timezone_provisional":false,"country":"Egypt"}}"#;
        let saved = parse_settings(raw).saved_location.unwrap();
        assert_eq!(saved.latitude, None);
        assert_eq!(saved.engine_coords(), None);
        let imported = parse_backup(
            r#"{"app":"meeqat","version":1,"settings":{"saved_location":{"name":"Alexandria، Egypt","location":{"kind":"city","city":"Alexandria","country":"Egypt"},"latitude":null,"longitude":null,"timezone":"Africa/Cairo"}}}"#,
        )
        .unwrap();
        assert_eq!(imported.saved_location.unwrap().latitude, None);
        // Placeholder pair on a saved city heals on load,
        // keeping name/timezone; construction still
        // refuses creating that shape directly.
        let poisoned = r#"{"saved_location":{"name":"Alexandria، Egypt","location":{"kind":"city","city":"Alexandria","country":"Egypt"},"latitude":8.8888888,"longitude":7.7777777,"timezone":"Africa/Cairo"}}"#;
        let healed = parse_settings(poisoned).saved_location.unwrap();
        assert_eq!(healed.latitude, None);
        assert_eq!(healed.name, "Alexandria، Egypt");
        assert_eq!(healed.timezone, "Africa/Cairo");
        assert!(SavedLocation::new(
            "Alexandria، Egypt".into(),
            Location::City {
                city: "Alexandria".into(),
                country: "Egypt".into()
            },
            Some(8.8888888),
            Some(7.7777777),
            "Africa/Cairo".into(),
            false,
            None,
        )
        .is_err());
        // Half a pair and coords-identity-without-pair are
        // broken records, never identity-only.
        for bad in [
            r#"{"saved_location":{"name":"x","location":{"kind":"city","city":"Alexandria","country":"Egypt"},"latitude":31.2,"timezone":"Africa/Cairo"}}"#,
            r#"{"saved_location":{"name":"x","location":{"kind":"coords","latitude":31.2,"longitude":29.9},"latitude":null,"longitude":null,"timezone":"Africa/Cairo"}}"#,
            r#"{"saved_location":{"name":"x","location":{"kind":"city","city":"Alexandria","country":"Egypt"},"latitude":"31.2","longitude":29.9,"timezone":"Africa/Cairo"}}"#,
        ] {
            assert_eq!(parse_settings(bad).saved_location, None, "{bad}");
        }
        // Coords identity at exactly the placeholder point
        // is the user's own fix and stays legitimate.
        let fix =
            SavedLocation::from_coords(8.8888888, 7.7777777, "Africa/Lagos".into(), true).unwrap();
        assert_eq!(fix.engine_coords(), Some((8.8888888, 7.7777777)));
    }

    #[test]
    fn clean_whitelists_muezzin_and_rejects_injection() {
        // Audit round 4, item 10: the exact forged-summary-line
        // payload, plus bidi and unknown ids, all fall back.
        for bad in [
            "x\n• الموقع: بنها",
            "makkah\u{202E}",
            "unknown-voice",
            "",
            " makkah ",
        ] {
            let s = parse_settings(&format!(
                r#"{{"muezzin":{}}}"#,
                serde_json::to_string(bad).unwrap()
            ));
            assert_eq!(s.muezzin, "default", "{bad:?}");
        }
        for good in MUEZZIN_IDS {
            let s = parse_settings(&format!(r#"{{"muezzin":"{good}"}}"#));
            assert_eq!(s.muezzin, *good);
        }
        // Dedupe keys with newline/bidi/space are dropped; a
        // normal key survives.
        let s = parse_settings(
            "{\"reminder_last\":\"2026-12-22:fajr\\n• مزيف\",\"adhan_last\":\"2026-12-22:\\u202efajr\",\"prayer_notification_last\":\"2026-12-22 fajr\",\"update_notified_version\":\"1.2.3\"}",
        );
        assert_eq!(s.reminder_last, None);
        assert_eq!(s.adhan_last, None);
        assert_eq!(s.prayer_notification_last, None);
        assert_eq!(s.update_notified_version.as_deref(), Some("1.2.3"));
        // Monitor name with bidi override -> automatic (None);
        // internal whitespace collapses.
        let s = parse_settings("{\"monitor_name\":\"DELL\\u202eX\"}");
        assert_eq!(s.monitor_name, None);
        let s = parse_settings(r#"{"monitor_name":"  DELL   U2723  "}"#);
        assert_eq!(s.monitor_name.as_deref(), Some("DELL U2723"));
        // Shortcut with control chars is disabled, not defaulted.
        let s = parse_settings("{\"shortcut_toggle\":\"Ctrl+Alt+M\\n• مزيف\"}");
        assert_eq!(s.shortcut_toggle, "");
        // Error strings are stripped of controls/bidi.
        let s = parse_settings("{\"autostart_error\":\"fail\\nline\\u202e2\"}");
        assert_eq!(s.autostart_error.as_deref(), Some("failline2"));
    }

    #[test]
    fn saved_location_rejects_bidi_and_control_names() {
        // Item 10: location name / city / country.
        for bad_name in ["بنها\n• مزيف", "بنها\u{202E}", "x\u{2066}y"] {
            assert!(
                SavedLocation::new(
                    bad_name.into(),
                    Location::Coords {
                        latitude: 30.0,
                        longitude: 31.0
                    },
                    Some(30.0),
                    Some(31.0),
                    "Africa/Cairo".into(),
                    true,
                    None,
                )
                .is_err(),
                "{bad_name:?}"
            );
        }
        assert!(Location::City {
            city: "Benha\u{202E}".into(),
            country: "Egypt".into()
        }
        .validate()
        .is_err());
        assert!(Location::City {
            city: "Benha".into(),
            country: "Egypt\n• مزيف".into()
        }
        .validate()
        .is_err());
        // ZWNJ in a real name stays legal.
        assert!(Location::City {
            city: "می\u{200C}خواهم".into(),
            country: "Iran".into()
        }
        .validate()
        .is_ok());
        // Country field on SavedLocation likewise.
        assert!(SavedLocation::new(
            "x".into(),
            Location::Coords {
                latitude: 30.0,
                longitude: 31.0
            },
            Some(30.0),
            Some(31.0),
            "Africa/Cairo".into(),
            true,
            Some("Egypt\u{202E}".into()),
        )
        .is_err());
    }

    #[test]
    fn method_table_round4_regions_and_official_names() {
        // Item 14: missing zones.
        assert_eq!(country_for_timezone("Asia/Pontianak"), Some("indonesia"));
        assert_eq!(method_for_timezone("Asia/Pontianak"), 20);
        assert_eq!(country_for_timezone("Asia/Kuching"), Some("malaysia"));
        assert_eq!(method_for_timezone("Asia/Kuching"), 17);
        // Russia beyond Moscow.
        for tz in [
            "Europe/Kaliningrad",
            "Europe/Samara",
            "Asia/Yekaterinburg",
            "Asia/Omsk",
            "Asia/Novosibirsk",
            "Asia/Krasnoyarsk",
            "Asia/Irkutsk",
            "Asia/Yakutsk",
            "Asia/Vladivostok",
            "Asia/Magadan",
            "Asia/Kamchatka",
            "Asia/Anadyr",
        ] {
            assert_eq!(country_for_timezone(tz), Some("russia"), "{tz}");
            assert_eq!(method_for_timezone(tz), 14, "{tz}");
        }
        // South America is not ISNA; North America still is.
        for tz in [
            "America/Sao_Paulo",
            "America/Argentina/Buenos_Aires",
            "America/Buenos_Aires",
            "America/Santiago",
            "America/Lima",
            "America/Bogota",
            "Brazil/East",
            "Chile/Continental",
        ] {
            assert_eq!(method_for_timezone(tz), 3, "{tz}");
            assert_eq!(country_for_timezone(tz), None, "{tz}");
        }
        for tz in [
            "America/New_York",
            "America/Chicago",
            "America/Toronto",
            "America/Mexico_City",
            "US/Eastern",
            "Canada/Pacific",
        ] {
            assert_eq!(method_for_timezone(tz), 2, "{tz}");
        }
        // Official Arabic long names.
        assert_eq!(method_for_country("سلطنة عمان"), 8);
        assert_eq!(method_for_country("الإمارات العربية المتحدة"), 8);
        assert_eq!(method_for_country("دولة قطر"), 10);
        // Internal whitespace collapses like JS normalizeCountry.
        assert_eq!(method_for_country("Saudi   Arabia"), 4);
        assert_eq!(method_for_country("  United\t States  "), 2);
        assert_eq!(method_for_country("المملكة  العربية   السعودية"), 4);
        assert_eq!(method_for_country("\u{FEFF}Egypt\u{FEFF}"), 5);
    }

    #[test]
    fn clock_parser_js_whitespace_mirror() {
        // U+FEFF trims (JS), U+0085 does not (JS), opposite of
        // Rust trim. Stored-day validation must match JS.
        let mut d = day();
        d.fajr = "\u{FEFF}05:15\u{FEFF}".into();
        assert!(day_is_valid(&d));
        d.fajr = "\u{0085}05:15".into();
        assert!(!day_is_valid(&d));
        d.fajr = "05:15\u{0085}".into();
        assert!(!day_is_valid(&d));
        assert_eq!(parse_time_to_minutes("\u{FEFF}05:15 (EET)"), Some(315));
        assert_eq!(parse_time_to_minutes("\u{0085}05:15"), None);
    }

    #[test]
    fn city_identity_whitespace_normalized() {
        let spaced = Location::City {
            city: "  New   York ".into(),
            country: " United\tStates ".into(),
        };
        assert_eq!(
            spaced.normalized(),
            Location::City {
                city: "New York".into(),
                country: "United States".into()
            }
        );
        assert_eq!(spaced.label(), "New York، United States");
        let benha = Location::City {
            city: " Benha  ".into(),
            country: " Egypt ".into(),
        };
        assert_eq!(benha.label(), "بنها، مصر");
        // SavedLocation construction normalizes identity + name.
        let saved = SavedLocation::new(
            "  New   York  ".into(),
            spaced,
            Some(40.71),
            Some(-74.0),
            "America/New_York".into(),
            false,
            Some(" United   States ".into()),
        )
        .unwrap();
        assert_eq!(saved.name, "New York");
        assert_eq!(saved.country.as_deref(), Some("United States"));
        assert_eq!(
            saved.location,
            Location::City {
                city: "New York".into(),
                country: "United States".into()
            }
        );
    }

    fn cache_fixture() -> Cache {
        let mut days = BTreeMap::new();
        days.insert("2026-12-22".to_string(), day());
        Cache {
            location: Location::City {
                city: "Benha".into(),
                country: "Egypt".into(),
            },
            method: 5,
            school: 0,
            country: Some("Egypt".into()),
            timezone: "Africa/Cairo".into(),
            latitude: Some(30.4668),
            longitude: Some(31.1848),
            fetched_at_unix: 1_700_000_000,
            days,
            partial_error: None,
        }
    }

    #[test]
    fn cache_rejects_control_country_and_future_fetched_at() {
        let now = 1_797_984_000; // 2026-12-23
        assert!(cache_is_valid_at(&realistic_cache(), now));
        let mut c = realistic_cache();
        c.country = Some("Egypt\n• مزيف".into());
        assert!(!cache_is_valid_at(&c, now));
        c.country = Some("Egypt\u{202E}".into());
        assert!(!cache_is_valid_at(&c, now));
        // Future beyond skew rejected; within skew kept.
        let mut c = realistic_cache();
        c.fetched_at_unix = now + FETCHED_AT_FUTURE_SKEW_SECS;
        assert!(cache_is_valid_at(&c, now));
        c.fetched_at_unix = now + FETCHED_AT_FUTURE_SKEW_SECS + 1;
        assert!(!cache_is_valid_at(&c, now));
        c.fetched_at_unix = now + 86_400;
        assert!(!cache_is_valid_at(&c, now));
        // Old cache stays valid (offline must not expire):
        // fetched_at agrees with its days, however long ago
        // that was relative to now.
        let c = realistic_cache();
        assert!(cache_is_valid_at(&c, now + 10 * 365 * 86_400));
    }

    #[test]
    fn merge_partial_inherits_coords_country_and_identity() {
        let existing = cache_fixture();
        let mut fresh = cache_fixture();
        fresh.location = Location::City {
            city: " Benha ".into(),
            country: "Egypt ".into(),
        };
        fresh.latitude = None;
        fresh.longitude = None;
        fresh.country = None;
        fresh.partial_error = Some("offline".into());
        fresh.days.clear();
        fresh.days.insert("2027-01-01".into(), day());
        let merged = merge_partial_cache(&existing, fresh);
        assert_eq!(merged.days.len(), 2);
        assert_eq!(merged.latitude, Some(30.4668));
        assert_eq!(merged.longitude, Some(31.1848));
        assert_eq!(merged.country.as_deref(), Some("Egypt"));
        assert_eq!(
            merged.location,
            Location::City {
                city: "Benha".into(),
                country: "Egypt".into()
            }
        );
        // Fresh values win when present.
        let mut fresh = cache_fixture();
        fresh.latitude = Some(30.5);
        fresh.longitude = Some(31.2);
        fresh.country = Some("egypt".into());
        fresh.partial_error = Some("offline".into());
        let merged = merge_partial_cache(&existing, fresh);
        assert_eq!(merged.latitude, Some(30.5));
        assert_eq!(merged.country.as_deref(), Some("egypt"));
    }

    #[test]
    fn prune_stale_files_bounds_quarantine_and_orphan_tmp() {
        let dir = std::env::temp_dir().join(format!("meeqat-test-prune-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let now: u64 = 1_800_000_000;
        // Five quarantines: newest three kept.
        for i in 0..5u64 {
            fs::write(
                dir.join(format!("settings.json.corrupt-{}-4242", now - 1000 + i)),
                "x",
            )
            .unwrap();
        }
        // Orphan tmp older than a day removed; fresh and
        // future-dated kept; unrelated files untouched.
        let old_nanos = (now - ORPHAN_TMP_MAX_AGE_SECS - 60) as u128 * 1_000_000_000;
        fs::write(dir.join(format!("settings.tmp-4242-{old_nanos}-0")), "x").unwrap();
        fs::write(dir.join(format!("cache.tmp-4242-{old_nanos}-1")), "x").unwrap();
        let fresh_nanos = now as u128 * 1_000_000_000;
        fs::write(dir.join(format!("settings.tmp-4242-{fresh_nanos}-0")), "x").unwrap();
        let future_nanos = (now + 86_400) as u128 * 1_000_000_000;
        fs::write(dir.join(format!("cache.tmp-4242-{future_nanos}-0")), "x").unwrap();
        fs::write(dir.join("settings.json"), "{}").unwrap();
        fs::write(dir.join("keep-me.txt"), "x").unwrap();
        fs::write(dir.join("settings.json.corrupt-notanumber"), "x").unwrap();
        // An empty directory wearing a quarantine name is
        // pruned (round 6); a non-empty one is never
        // recursively deleted.
        fs::create_dir(dir.join(format!("settings.json.corrupt-{}-4242", now - 9999))).unwrap();
        let nonempty = dir.join(format!("settings.json.corrupt-{}-4242", now - 9998));
        fs::create_dir(&nonempty).unwrap();
        fs::write(nonempty.join("keep.txt"), "x").unwrap();
        #[cfg(unix)]
        {
            // A planted symlink with an old tmp name: the link
            // itself must not be followed/deleted by pruning.
            std::os::unix::fs::symlink(
                dir.join("keep-me.txt"),
                dir.join(format!("settings.tmp-9999-{old_nanos}-0")),
            )
            .unwrap();
            // A symlink wearing a quarantine name: the LINK is
            // pruned, its target is never followed/deleted.
            std::os::unix::fs::symlink(
                dir.join("keep-me.txt"),
                dir.join(format!("settings.json.corrupt-{}-4242", now - 9997)),
            )
            .unwrap();
        }
        let removed = prune_stale_files(&dir, now);
        // 2 old quarantines + 2 old tmp files + empty
        // quarantine directory (+ quarantine symlink on Unix).
        #[cfg(unix)]
        assert_eq!(removed, 6);
        #[cfg(not(unix))]
        assert_eq!(removed, 5);
        assert!(dir.join("keep-me.txt").exists(), "symlink target kept");
        assert!(nonempty.join("keep.txt").exists(), "non-empty dir kept");
        let names: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        for kept in [
            format!("settings.json.corrupt-{}-4242", now - 996),
            format!("settings.json.corrupt-{}-4242", now - 997),
            format!("settings.json.corrupt-{}-4242", now - 998),
            format!("settings.tmp-4242-{fresh_nanos}-0"),
            format!("cache.tmp-4242-{future_nanos}-0"),
            "settings.json".to_string(),
            "keep-me.txt".to_string(),
            "settings.json.corrupt-notanumber".to_string(),
        ] {
            assert!(names.contains(&kept), "missing {kept}: {names:?}");
        }
        assert!(!names.contains(&format!("settings.json.corrupt-{}-4242", now - 1000)));
        assert!(!names.contains(&format!("settings.json.corrupt-{}-4242", now - 9999)));
        assert!(names.contains(&format!("settings.json.corrupt-{}-4242", now - 9998)));
        assert!(!names.contains(&format!("settings.tmp-4242-{old_nanos}-0")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn method_table_round5_named_zones_and_wrong_country() {
        // Item 7 named zones.
        assert_eq!(method_for_timezone("America/Yellowknife"), 2);
        assert_eq!(country_for_timezone("America/Yellowknife"), Some("canada"));
        for tz in [
            "America/Atka",
            "America/Ensenada",
            "America/Fort_Wayne",
            "America/Knox_IN",
            "America/Shiprock",
            "America/Virgin",
            "America/Santa_Isabel",
        ] {
            assert_eq!(method_for_timezone(tz), 2, "{tz}");
        }
        assert_eq!(method_for_timezone("Atlantic/Madeira"), 22);
        assert_eq!(method_for_timezone("Atlantic/Azores"), 22);
        assert_eq!(method_for_timezone("Asia/Gaza"), 5);
        assert_eq!(method_for_timezone("Egypt"), 5);
        // Wrong country beside an unmapped zone is cleared, in
        // English and Arabic; the correct MWL country is kept.
        assert_eq!(
            verified_country_for_timezone(Some("egypt"), "Europe/Berlin"),
            None
        );
        assert_eq!(
            verified_country_for_timezone(Some("مصر"), "Europe/Berlin"),
            None
        );
        assert_eq!(
            verified_country_for_timezone(Some("Germany"), "Europe/Berlin").as_deref(),
            Some("Germany")
        );
        assert_eq!(
            verified_country_for_timezone(Some("egypt"), "America/Toronto"),
            None
        );
        assert_eq!(
            verified_country_for_timezone(Some("Canada"), "America/Toronto").as_deref(),
            Some("Canada")
        );
        // Correct territory combinations survive.
        assert_eq!(
            verified_country_for_timezone(Some("France"), "Pacific/Noumea").as_deref(),
            Some("France")
        );
        assert_eq!(
            verified_country_for_timezone(Some("United States"), "Pacific/Guam").as_deref(),
            Some("United States")
        );
        // Every valid zone compared against the method map: a
        // surviving country either is the zone's known country,
        // or its method matches the zone's method, or it is an
        // explicit territory exception. In particular "egypt"
        // never survives beside a zone whose method is not 5.
        for tz in IANA_TIMEZONES.split('\n').filter(|z| !z.is_empty()) {
            assert!(valid_timezone(tz), "{tz}");
            for country in [
                "Egypt",
                "France",
                "Saudi Arabia",
                "United States",
                "Germany",
            ] {
                if let Some(kept) = verified_country_for_timezone(Some(country), tz) {
                    let known = country_for_timezone(tz);
                    assert!(
                        known.is_some_and(|k| normalize_country(&kept) == k)
                            || method_for_country(&kept) == method_for_timezone(tz)
                            || country_timezone_exception(tz, &kept),
                        "{tz} kept {kept} (from {country})"
                    );
                    if country == "Egypt" && kept == "Egypt" {
                        assert_eq!(method_for_timezone(tz), 5, "{tz}");
                    }
                }
            }
        }
        // Saved location: confirmed Berlin zone clears egypt,
        // keeps Germany; provisional zone clears nothing.
        let saved = |country: &str, provisional: bool| {
            parse_settings(&format!(
                r#"{{"saved_location":{{"name":"x","location":{{"kind":"coords","latitude":52.52,"longitude":13.405}},"latitude":52.52,"longitude":13.405,"timezone":"Europe/Berlin","timezone_provisional":{provisional},"country":"{country}"}}}}"#
            ))
            .saved_location
            .unwrap()
            .country
        };
        assert_eq!(saved("egypt", false), None);
        assert_eq!(saved("Germany", false).as_deref(), Some("Germany"));
        assert_eq!(saved("egypt", true).as_deref(), Some("egypt"));
    }

    #[test]
    fn merge_partial_planted_future_never_evicts_current_month() {
        let month_days = |year: i32, month: u32| -> BTreeMap<String, DayTimes> {
            (1..=days_in_month(year, month))
                .map(|d| (format!("{year:04}-{month:02}-{d:02}"), day()))
                .collect()
        };
        let today = date_key_ordinal("2026-12-23").unwrap();
        let base = |days: BTreeMap<String, DayTimes>| Cache {
            days,
            partial_error: Some("offline".into()),
            ..cache_fixture()
        };
        // Planted far-future days in the EXISTING cache.
        let mut existing_days = month_days(2026, 12);
        existing_days.extend(month_days(2027, 2));
        existing_days.extend(month_days(2027, 3));
        existing_days.extend(month_days(2027, 4));
        let merged = merge_partial_cache_at(&base(existing_days), base(month_days(2027, 1)), today);
        assert_eq!(merged.days.len(), MAX_MERGED_CACHE_DAYS);
        for d in 1..=31 {
            assert!(
                merged.days.contains_key(&format!("2026-12-{d:02}")),
                "Dec {d}"
            );
            assert!(
                merged.days.contains_key(&format!("2027-01-{d:02}")),
                "Jan {d}"
            );
        }
        assert!(!merged.days.keys().any(|k| k.starts_with("2027-04")));
        // Planted far-future days in the FRESH partial itself.
        let mut existing_days = month_days(2026, 12);
        existing_days.extend(month_days(2027, 1));
        existing_days.extend(month_days(2027, 2));
        let merged = merge_partial_cache_at(&base(existing_days), base(month_days(2027, 4)), today);
        assert_eq!(merged.days.len(), MAX_MERGED_CACHE_DAYS);
        for d in 1..=31 {
            assert!(
                merged.days.contains_key(&format!("2026-12-{d:02}")),
                "Dec {d}"
            );
        }
        assert!(
            merged
                .days
                .keys()
                .filter(|k| k.starts_with("2027-04"))
                .count()
                <= 3,
            "planted April mostly pruned: {:?}",
            merged
                .days
                .keys()
                .filter(|k| k.starts_with("2027-04"))
                .collect::<Vec<_>>()
        );
        // Wrong-country inheritance is cleared, not resurrected.
        let mut existing = cache_fixture();
        existing.timezone = "Europe/Berlin".into();
        existing.country = Some("egypt".into());
        let mut fresh = existing.clone();
        fresh.country = None;
        fresh.partial_error = Some("offline".into());
        let merged = merge_partial_cache_at(&existing, fresh, today);
        assert_eq!(merged.country, None);
    }

    #[test]
    fn merge_partial_pruning_never_opens_internal_gap_round8() {
        // Round 8, simple item 9: importing Feb+Mar over a
        // stored Dec+Jan in mid-January. The useful window
        // [today-31, today+62] is 94 days wide and the cap
        // is 93, so after the out-of-window days are pruned
        // one in-window day must still go. The old tie-break
        // (distance 0, non-fresh first, latest date) deleted
        // internal 2027-01-31, the gap failed contiguity,
        // and save fell back to the fresh months alone —
        // losing today offline. Pruning must take a span
        // endpoint instead and keep one contiguous span.
        let month_days = |year: i32, month: u32| -> BTreeMap<String, DayTimes> {
            (1..=days_in_month(year, month))
                .map(|d| (format!("{year:04}-{month:02}-{d:02}"), day()))
                .collect()
        };
        let today = date_key_ordinal("2027-01-15").unwrap();
        let base = |days: BTreeMap<String, DayTimes>| Cache {
            days,
            partial_error: Some("offline".into()),
            ..cache_fixture()
        };
        let mut existing_days = month_days(2026, 12);
        existing_days.extend(month_days(2027, 1));
        let mut fresh_days = month_days(2027, 2);
        fresh_days.extend(month_days(2027, 3));
        let merged = merge_partial_cache_at(&base(existing_days), base(fresh_days), today);
        assert_eq!(merged.days.len(), MAX_MERGED_CACHE_DAYS);
        // One contiguous span: no internal gap anywhere.
        let ordinals: Vec<i64> = merged
            .days
            .keys()
            .map(|k| date_key_ordinal(k).unwrap())
            .collect();
        assert!(
            ordinals.windows(2).all(|w| w[1] == w[0] + 1),
            "gap in pruned span {}..={}",
            merged.days.keys().next().unwrap(),
            merged.days.keys().next_back().unwrap()
        );
        // Today and the old internal victim both survive.
        assert!(merged.days.contains_key("2027-01-15"));
        assert!(merged.days.contains_key("2027-01-31"));
    }

    #[test]
    fn quarantine_prune_bounds_total_bytes_not_just_count() {
        let dir = std::env::temp_dir().join(format!("meeqat-test-qbytes-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let now: u64 = 1_800_000_000;
        // Three quarantines of half the byte budget each: the
        // count cap would keep all three, the byte budget keeps
        // only the newest two.
        for i in 0..3u64 {
            let path = dir.join(format!("settings.json.corrupt-{}-4242", now - 100 + i));
            let file = fs::File::create(&path).unwrap();
            file.set_len(MAX_QUARANTINED_SETTINGS_BYTES / 2).unwrap();
        }
        // One single oversized quarantine is removed outright.
        let huge = dir.join(format!("settings.json.corrupt-{}-4242", now - 50));
        fs::File::create(&huge)
            .unwrap()
            .set_len(MAX_QUARANTINED_SETTINGS_BYTES + 1)
            .unwrap();
        let removed = prune_stale_files(&dir, now);
        assert_eq!(removed, 2);
        assert!(!huge.exists());
        assert!(dir
            .join(format!("settings.json.corrupt-{}-4242", now - 98))
            .exists());
        assert!(dir
            .join(format!("settings.json.corrupt-{}-4242", now - 99))
            .exists());
        assert!(!dir
            .join(format!("settings.json.corrupt-{}-4242", now - 100))
            .exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_raw_capped_enforces_cap_during_read() {
        let dir = std::env::temp_dir().join(format!("meeqat-test-capped-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("data.json");
        // Missing.
        assert!(matches!(read_raw_capped(&path, 8), RawFile::Missing));
        // Exactly at cap is accepted.
        fs::write(&path, "12345678").unwrap();
        assert!(matches!(read_raw_capped(&path, 8), RawFile::Text(t) if t == "12345678"));
        // One byte over, and far over, are TooLarge.
        fs::write(&path, "123456789").unwrap();
        assert!(matches!(read_raw_capped(&path, 8), RawFile::TooLarge));
        fs::write(&path, "x".repeat(1_000_000)).unwrap();
        assert!(matches!(read_raw_capped(&path, 8), RawFile::TooLarge));
        // Invalid UTF-8 within cap is Unreadable, not Text.
        fs::write(&path, [0xff, 0xfe]).unwrap();
        assert!(matches!(read_raw_capped(&path, 8), RawFile::Unreadable));
        // A directory in place of the file is Unreadable, never
        // a hang or a panic.
        let dirpath = dir.join("settings.json");
        fs::create_dir(&dirpath).unwrap();
        assert!(matches!(read_raw_capped(&dirpath, 8), RawFile::Unreadable));
        #[cfg(unix)]
        {
            // A planted FIFO (and a symlink to one) must return
            // immediately as Unreadable instead of blocking on
            // open forever (round 5, simple item).
            let fifo = dir.join("cache.json");
            let status = std::process::Command::new("mkfifo")
                .arg(&fifo)
                .status()
                .unwrap();
            assert!(status.success());
            assert!(matches!(read_raw_capped(&fifo, 8), RawFile::Unreadable));
            let link = dir.join("link.json");
            std::os::unix::fs::symlink(&fifo, &link).unwrap();
            assert!(matches!(read_raw_capped(&link, 8), RawFile::Unreadable));
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn country_identity_official_arabic_and_mismatch_round6() {
        // Official long forms and Arabic names are the same
        // country as the short English name (item 6).
        for (a, b) in [
            ("Egypt", "Arab Republic of Egypt"),
            ("Egypt", "جمهورية مصر العربية"),
            ("مصر", "Egypt"),
            ("United States", "United States of America"),
            ("United States", "الولايات المتحدة الأمريكية"),
            ("France", "French Republic"),
            ("France", "الجمهورية الفرنسية"),
            ("Malaysia", "Federation of Malaysia"),
            ("Germany", "Deutschland"),
            ("Germany", "ألمانيا"),
        ] {
            assert!(same_country(a, b), "{a} vs {b}");
            assert!(!country_mismatch(a, b), "{a} vs {b}");
        }
        // Known-different countries mismatch, including an
        // MWL request resolved into a mapped country.
        for (a, b) in [
            ("United States", "egypt"),
            ("Germany", "egypt"),
            ("Saudi Arabia", "united arab emirates"),
            ("Egypt", "france"),
        ] {
            assert!(country_mismatch(a, b), "{a} vs {b}");
            assert!(!same_country(a, b), "{a} vs {b}");
        }
        // An unknown alias proves nothing: never a mismatch
        // (documented limit, same class as MWL ambiguity).
        assert!(!country_mismatch("Égypte", "egypt"));
        assert_eq!(country_identity("Égypte"), None);
        assert_eq!(country_identity(""), None);
    }

    #[test]
    fn honolulu_isna_malaysia_federation_and_territory_long_names() {
        // Round 6 item 10: Hawaii is a US state.
        assert_eq!(
            country_for_timezone("Pacific/Honolulu"),
            Some("united states")
        );
        assert_eq!(method_for_timezone("Pacific/Honolulu"), 2);
        assert_eq!(
            verified_country_for_timezone(Some("United States"), "Pacific/Honolulu").as_deref(),
            Some("United States")
        );
        // Round 7, simple item: US Pacific territories by
        // COORDINATES (timezone only, no country) are ISNA,
        // exactly like a "Guam, United States" city search —
        // not MWL.
        for tz in ["Pacific/Guam", "Pacific/Saipan", "Pacific/Pago_Pago"] {
            assert_eq!(method_for_timezone(tz), 2, "{tz}");
            assert_eq!(
                verified_country_for_timezone(Some("United States"), tz).as_deref(),
                Some("United States"),
                "{tz}"
            );
        }
        // Federation of Malaysia is JAKIM (17), not MWL.
        assert_eq!(method_for_country("Federation of Malaysia"), 17);
        assert_eq!(method_for_country("اتحاد ماليزيا"), 17);
        // Territory exceptions know official long names, so
        // the country (and its method) survives instead of
        // dropping to MWL.
        for (tz, country, method) in [
            ("Pacific/Noumea", "French Republic", 12),
            ("Pacific/Noumea", "الجمهورية الفرنسية", 12),
            ("Pacific/Guam", "United States of America", 2),
            ("Pacific/Guam", "الولايات المتحدة الأمريكية", 2),
            ("Africa/El_Aaiun", "Kingdom of Morocco", 21),
            ("Asia/Famagusta", "Republic of Türkiye", 13),
            ("Europe/Simferopol", "Russian Federation", 14),
            ("Asia/Tel_Aviv", "State of Palestine", 5),
        ] {
            assert_eq!(
                verified_country_for_timezone(Some(country), tz).as_deref(),
                Some(country),
                "{tz} {country}"
            );
            assert_eq!(method_for_country(country), method, "{country}");
        }
    }

    #[test]
    fn us_territory_city_search_country_and_timezone_round8() {
        // Round 8, medium item 3: a city search naming a US
        // territory itself («Hagatna, Guam», «San Juan,
        // Puerto Rico») used to be rejected whole as
        // bad_response — the timezone method was ISNA (2)
        // but the territory name fell through to MWL (3),
        // so verification returned None. Name, timezone and
        // verification must all agree on ISNA / united
        // states, mirroring src/i18n.js.
        for (country, tz) in [
            ("Guam", "Pacific/Guam"),
            ("Northern Mariana Islands", "Pacific/Saipan"),
            ("American Samoa", "Pacific/Pago_Pago"),
            ("Puerto Rico", "America/Puerto_Rico"),
            ("US Virgin Islands", "America/St_Thomas"),
        ] {
            assert_eq!(method_for_country(country), 2, "{country}");
            assert_eq!(country_for_timezone(tz), Some("united states"), "{tz}");
            assert_eq!(method_for_timezone(tz), 2, "{tz}");
            // The territory name itself verifies beside its
            // own zone, in the caller's own form.
            assert_eq!(
                verified_country_for_timezone(Some(country), tz).as_deref(),
                Some(country),
                "{country} {tz}"
            );
            // The sovereign name verifies beside it too, and
            // coordinates alone derive the sovereign country.
            assert_eq!(
                verified_country_for_timezone(Some("United States"), tz).as_deref(),
                Some("United States"),
                "{tz}"
            );
            assert_eq!(
                verified_country_for_timezone(None, tz).as_deref(),
                Some("united states"),
                "{tz}"
            );
            // Same sovereign identity: no mismatch against
            // the United States, a proven mismatch against
            // a genuinely different country.
            assert!(!country_mismatch(country, "united states"), "{country}");
            assert!(country_mismatch(country, "egypt"), "{country}");
        }
    }

    #[test]
    fn cache_completeness_freshness_and_city_identity_round6() {
        let now = 1_797_984_000;
        assert!(cache_is_valid_at(&realistic_cache(), now));
        // One planted day claiming complete: invalid.
        let mut c = realistic_cache();
        c.days.retain(|k, _| k == "2026-12-22");
        assert!(!cache_is_valid_at(&c, now));
        // One full month claiming complete: invalid; the same
        // month as an honest partial: valid.
        let mut c = realistic_cache();
        c.days = full_month_days(2026, 12);
        assert!(!cache_is_valid_at(&c, now));
        c.partial_error = Some("offline".into());
        assert!(cache_is_valid_at(&c, now));
        // Gap in the span: invalid even as partial.
        let mut c = realistic_cache();
        c.days.remove("2026-12-15");
        c.partial_error = Some("offline".into());
        assert!(!cache_is_valid_at(&c, now));
        // Freshness: days in 2030 fetched in 2026, and a
        // fetched_at of 0/1970 against 2026 days, are planted.
        let mut c = realistic_cache();
        c.days = full_month_days(2030, 1);
        c.days.extend(full_month_days(2030, 2));
        assert!(!cache_is_valid_at(&c, now));
        let mut c = realistic_cache();
        c.fetched_at_unix = 0;
        assert!(!cache_is_valid_at(&c, now));
        c.fetched_at_unix = 1;
        assert!(!cache_is_valid_at(&c, now));
        // City identity: Alexandria, United States with Cairo
        // times is a wrong-place cache, invalid on load.
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "Alexandria".into(),
            country: "United States".into(),
        };
        assert!(!cache_is_valid_at(&c, now));
        // The same times under the true identity pass, in
        // official and Arabic country forms too.
        for country in ["Egypt", "Arab Republic of Egypt", "مصر"] {
            let mut c = realistic_cache();
            c.location = Location::City {
                city: "Alexandria".into(),
                country: country.into(),
            };
            assert!(cache_is_valid_at(&c, now), "{country}");
        }
        // Benha identity with engine coordinates elsewhere.
        let mut c = realistic_cache();
        c.latitude = Some(52.52);
        c.longitude = Some(13.405);
        assert!(!cache_is_valid_at(&c, now));
        // MWL ambiguity stays accepted (documented): Berlin,
        // Germany beside its own unmapped zone.
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "Berlin".into(),
            country: "Germany".into(),
        };
        c.country = Some("Germany".into());
        c.timezone = "Europe/Berlin".into();
        c.method = 3;
        c.latitude = Some(52.52);
        c.longitude = Some(13.405);
        assert!(cache_is_valid_at(&c, now));
    }

    #[test]
    fn round20_benha_cache_guard_normalizes_city_whitespace() {
        // Round 20, simple item 8: whitespace/NBSP around
        // "Benha" must not bypass the known-coordinates
        // guard — label() would still show «بنها، مصر».
        let now = 1_797_984_000;
        for city in [" Benha ", "Benha ", "\u{00A0}Benha\u{00A0}"] {
            // Far engine coordinates under a padded Benha
            // identity: rejected, exactly like bare "Benha".
            let mut c = realistic_cache();
            c.location = Location::City {
                city: city.into(),
                country: "Egypt".into(),
            };
            c.latitude = Some(52.52);
            c.longitude = Some(13.405);
            assert!(!cache_is_valid_at(&c, now), "{city:?} far coords");
            // The same padded identity at Benha's own
            // coordinates stays valid (no false rejection).
            let mut c = realistic_cache();
            c.location = Location::City {
                city: city.into(),
                country: "Egypt".into(),
            };
            assert_eq!(c.latitude, Some(30.4668));
            assert_eq!(c.longitude, Some(31.1848));
            assert!(cache_is_valid_at(&c, now), "{city:?} Benha coords");
        }
    }

    #[test]
    fn round21_benha_cache_guard_arabic_identity() {
        // Round 21, simple item 1: the Arabic identity
        // «بنها/مصر» renders as «بنها، مصر» exactly like
        // Benha/Egypt, so it must not bypass the
        // known-coordinates guard.
        let now = 1_797_984_000;
        let arabic_benha = |c: &mut Cache| {
            c.location = Location::City {
                city: "بنها".into(),
                country: "مصر".into(),
            };
            c.country = Some("مصر".into());
            assert_eq!(c.location.label(), "بنها، مصر");
            assert_eq!(c.timezone, "Africa/Cairo");
        };
        // Far engine coordinates (Aswan) under the Arabic
        // Benha identity: rejected, exactly like "Benha".
        let mut c = realistic_cache();
        arabic_benha(&mut c);
        c.latitude = Some(24.0889);
        c.longitude = Some(32.8998);
        assert!(!cache_is_valid_at(&c, now), "Arabic Benha, Aswan coords");
        // The same Arabic identity at Benha's own
        // coordinates stays valid (no false rejection).
        let mut c = realistic_cache();
        arabic_benha(&mut c);
        assert_eq!(c.latitude, Some(30.4668));
        assert_eq!(c.longitude, Some(31.1848));
        assert!(cache_is_valid_at(&c, now), "Arabic Benha, Benha coords");
    }

    #[test]
    fn round22_benha_cache_guard_display_identical_forms_and_no_coords() {
        // Round 22, simple item 1: display-identical Benha
        // spellings (ZWJ/ZWNJ suffix, diacritic, tatweel)
        // render «بنها، مصر» exactly like the plain forms,
        // so they must not bypass the known-coordinates
        // guard; and a Benha cache with no coordinates at
        // all (no current path produces one) is rejected.
        let now = 1_797_984_000;
        let forms = [
            ("بنها\u{200d}", "مصر"),
            ("بنها\u{200c}", "مصر"),
            ("ب\u{064e}نها", "مصر"),
            ("بنه\u{0640}ا", "مصر"),
            ("Benha\u{200d}", "Egypt"),
            // The same trick on the country side.
            ("بنها", "مصر\u{200d}"),
            ("Benha", "Egypt\u{200c}"),
        ];
        for (city, country) in forms {
            let mut c = realistic_cache();
            c.location = Location::City {
                city: city.into(),
                country: country.into(),
            };
            c.country = Some(country.into());
            assert_eq!(c.location.label(), "بنها، مصر", "{city:?}");
            assert_eq!(c.timezone, "Africa/Cairo");
            // Far engine coordinates (Aswan): rejected,
            // exactly like plain "Benha"/«بنها».
            c.latitude = Some(24.0889);
            c.longitude = Some(32.8998);
            assert!(!cache_is_valid_at(&c, now), "{city:?} Aswan coords");
            // Benha's own coordinates: valid (no false
            // rejection of the display-identical forms).
            c.latitude = Some(30.4668);
            c.longitude = Some(31.1848);
            assert!(cache_is_valid_at(&c, now), "{city:?} Benha coords");
        }
        // Benha with no coordinate pair: rejected in the
        // English, Arabic and ZWJ forms alike.
        for (city, country) in [("Benha", "Egypt"), ("بنها", "مصر"), ("بنها\u{200d}", "مصر")]
        {
            let mut c = realistic_cache();
            c.location = Location::City {
                city: city.into(),
                country: country.into(),
            };
            c.country = Some(country.into());
            c.latitude = None;
            c.longitude = None;
            assert!(!cache_is_valid_at(&c, now), "{city:?} no coords");
        }
        // A non-Benha cache with no coordinate pair (old
        // cache) stays accepted, as before.
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "Alexandria".into(),
            country: "Egypt".into(),
        };
        c.latitude = None;
        c.longitude = None;
        assert!(cache_is_valid_at(&c, now), "Alexandria no coords");
    }

    #[test]
    fn round23_benha_cache_guard_invisible_and_presentation_forms() {
        // Round 23, simple item 6: invisible/format
        // characters outside round 22's strip set (ZWSP and
        // kin), Arabic presentation forms, Qur'anic marks
        // and alef variants all display as «بنها، مصر» yet
        // bypassed the known-coordinates guard — far and
        // coordinate-less alike. Every form below passes
        // the general `validate` (the widening lives in
        // `is_benha_identity` only), renders the canonical
        // label, is rejected far/coordinate-less and passes
        // at Benha's own coordinates.
        let now = 1_797_984_000;
        let forms = [
            // ZWSP: suffix, internal, country side, Latin.
            ("بنها\u{200b}", "مصر"),
            ("بن\u{200b}ها", "مصر"),
            ("بنها", "مصر\u{200b}"),
            ("Benha\u{200b}", "Egypt"),
            ("Benha", "Egy\u{200b}pt"),
            // Invisible operators U+2061–U+2064.
            ("بنها\u{2061}", "مصر"),
            ("بنها\u{2062}", "مصر"),
            ("بنها\u{2063}", "مصر"),
            ("بنها\u{2064}", "مصر"),
            // Variation selectors, CGJ, soft hyphen, MVS.
            ("بنها\u{fe0f}", "مصر"),
            ("بنها\u{fe00}", "مصر"),
            ("Benha\u{034f}", "Egypt"),
            ("Ben\u{00ad}ha", "Egypt"),
            ("بنها\u{180e}", "مصر"),
            // Arabic presentation forms of بنها (and مصر on
            // the country side, and a presentation آ).
            ("\u{fe91}\u{fee8}\u{feec}\u{fe8e}", "مصر"),
            ("بنها", "\u{fee3}\u{febc}\u{feae}"),
            ("بنه\u{fe82}", "مصر"),
            // Qur'anic annotation marks (range edges).
            ("ب\u{06d6}نها", "مصر"),
            ("ب\u{06dc}نها", "مصر"),
            ("ب\u{06df}نها", "مصر"),
            ("ب\u{06e4}نها", "مصر"),
            ("ب\u{06e7}نها", "مصر"),
            ("ب\u{06e8}نها", "مصر"),
            ("ب\u{06ea}نها", "مصر"),
            ("ب\u{06ed}نها", "مصر"),
            // Alef folding on the city, as on the country.
            ("بنهآ", "مصر"),
            ("بنهأ", "مصر"),
            ("بنهإ", "مصر"),
        ];
        for (city, country) in forms {
            let mut c = realistic_cache();
            c.location = Location::City {
                city: city.into(),
                country: country.into(),
            };
            c.country = Some(country.into());
            assert!(c.location.validate().is_ok(), "{city:?} validate");
            assert_eq!(c.location.label(), "بنها، مصر", "{city:?}");
            assert_eq!(c.timezone, "Africa/Cairo");
            // Far engine coordinates (Aswan): rejected.
            c.latitude = Some(24.0889);
            c.longitude = Some(32.8998);
            assert!(!cache_is_valid_at(&c, now), "{city:?} Aswan coords");
            // No coordinate pair: rejected, like plain Benha.
            c.latitude = None;
            c.longitude = None;
            assert!(!cache_is_valid_at(&c, now), "{city:?} no coords");
            // Benha's own coordinates: valid (no false
            // rejection of the display-identical forms).
            c.latitude = Some(30.4668);
            c.longitude = Some(31.1848);
            assert!(cache_is_valid_at(&c, now), "{city:?} Benha coords");
        }
        // A non-Benha cache with no coordinate pair (old
        // cache) stays accepted, as before.
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "Alexandria".into(),
            country: "Egypt".into(),
        };
        c.latitude = None;
        c.longitude = None;
        assert!(cache_is_valid_at(&c, now), "Alexandria no coords");
        // ZWSP is legitimate in Thai names: the general
        // validate must not reject it, and it is not Benha.
        let thai = Location::City {
            city: "กรุงเทพ\u{200b}มหานคร".into(),
            country: "Thailand".into(),
        };
        assert!(thai.validate().is_ok(), "Thai ZWSP validate");
        assert!(!is_benha_identity("กรุงเทพ\u{200b}มหานคร", "Thailand"));
    }

    #[test]
    fn round24_benha_cache_guard_neighbours_and_ligatures() {
        // Round 24, simple item 7: direct neighbours of the
        // round-23 strip/fold set — supplementary variation
        // selectors, tag characters, deprecated format
        // controls, annotation anchors, adjacent Arabic
        // marks (incl. the U+06E5/U+06E6 gap), alef forms
        // U+0671-U+0675, and presentation ligatures of the
        // بنها/مصر letters themselves — all displayed as
        // «بنها، مصر» yet bypassed the guard, far and
        // coordinate-less alike. The widening lives in
        // `is_benha_identity` only: every form still passes
        // the general `validate`.
        let now = 1_797_984_000;
        let forms = [
            // Supplementary variation selectors.
            ("بنها\u{e0100}", "مصر"),
            ("Benha\u{e01ef}", "Egypt"),
            ("بنها", "مصر\u{e0100}"),
            // Tag characters.
            ("بنها\u{e0001}", "مصر"),
            ("Benha\u{e0041}", "Egypt"),
            ("بنها\u{e007f}", "مصر"),
            // Deprecated format controls.
            ("بنها\u{206a}", "مصر"),
            ("بنها\u{206f}", "مصر"),
            // Interlinear annotation anchors.
            ("بنها\u{fff9}", "مصر"),
            ("Benha\u{fffb}", "Egypt"),
            // Shorthand/musical format, Mongolian FVS.
            ("بنها\u{1bca0}", "مصر"),
            ("بنها\u{1d173}", "مصر"),
            ("بنها\u{180b}", "مصر"),
            // Adjacent Arabic marks.
            ("ب\u{0610}نها", "مصر"),
            ("ب\u{061a}نها", "مصر"),
            ("بنه\u{0674}ا", "مصر"),
            ("بنه\u{06e5}ا", "مصر"),
            ("بنه\u{06e6}ا", "مصر"),
            ("ب\u{08ca}نها", "مصر"),
            ("ب\u{08d3}نها", "مصر"),
            ("ب\u{08e1}نها", "مصر"),
            ("ب\u{0898}نها", "مصر"),
            ("ب\u{08ff}نها", "مصر"),
            // Alef forms U+0671-U+0673/U+0675 and their
            // presentation kin (U+0674 strips, above).
            ("بنه\u{0671}", "مصر"),
            ("بنه\u{0672}", "مصر"),
            ("بنه\u{0673}", "مصر"),
            ("بنه\u{0675}", "مصر"),
            ("بنه\u{fb50}", "مصر"),
            ("بنه\u{fd3d}", "مصر"),
            // Ligatures of بنها/مصر letters.
            ("ب\u{fcd6}ا", "مصر"),
            ("ب\u{fcef}ا", "مصر"),
            ("\u{fc6d}ها", "مصر"),
            ("بن\u{fcd9}ا", "مصر"),
            ("بنها", "م\u{fd0f}"),
            ("بنها", "م\u{fd2b}"),
            // ("بنها", "مص\u{fc5c}") stood here in round
            // 24; round 25 treats the superscript alef in
            // U+FC5C as an alef, so it reads مصرا and is
            // no longer Egypt — asserted below and in the
            // round-25 test, not silently dropped.
        ];
        for (city, country) in forms {
            let mut c = realistic_cache();
            c.location = Location::City {
                city: city.into(),
                country: country.into(),
            };
            c.country = Some(country.into());
            assert!(c.location.validate().is_ok(), "{city:?} validate");
            assert_eq!(c.location.label(), "بنها، مصر", "{city:?}");
            assert_eq!(c.timezone, "Africa/Cairo");
            // Far engine coordinates (Aswan): rejected.
            c.latitude = Some(24.0889);
            c.longitude = Some(32.8998);
            assert!(!cache_is_valid_at(&c, now), "{city:?} Aswan coords");
            // No coordinate pair: rejected, like plain Benha.
            c.latitude = None;
            c.longitude = None;
            assert!(!cache_is_valid_at(&c, now), "{city:?} no coords");
            // Benha's own coordinates: valid (no false
            // rejection of the display-identical forms).
            c.latitude = Some(30.4668);
            c.longitude = Some(31.1848);
            assert!(cache_is_valid_at(&c, now), "{city:?} Benha coords");
        }
        // A non-Benha cache with no coordinate pair (old
        // cache) stays accepted, as before.
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "Alexandria".into(),
            country: "Egypt".into(),
        };
        c.latitude = None;
        c.longitude = None;
        assert!(cache_is_valid_at(&c, now), "Alexandria no coords");
        // ZWSP is legitimate in Thai names: the general
        // validate must not reject it, and it is not Benha.
        let thai = Location::City {
            city: "กรุงเทพ\u{200b}มหานคร".into(),
            country: "Thailand".into(),
        };
        assert!(thai.validate().is_ok(), "Thai ZWSP validate");
        assert!(!is_benha_identity("กรุงเทพ\u{200b}มหานคร", "Thailand"));
        // بنهى (alef maksura) stays unfolded (Ahmed's
        // decision): not Benha identity, its label is its
        // own, and far coordinates under it are not the
        // Benha guard's business.
        assert!(!is_benha_identity("بنهى", "مصر"));
        assert!(!is_benha_identity("بنهي", "مصر"));
        // Round 25 changed this round-24 expectation on
        // purpose: U+FC5C is ر+superscript alef and the
        // dagger now counts as an alef, so «مص\u{fc5c}»
        // reads مصرا, not مصر, and is not Benha identity.
        assert!(!is_benha_identity("بنها", "مص\u{fc5c}"));
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "بنهى".into(),
            country: "مصر".into(),
        };
        c.country = Some("مصر".into());
        assert_eq!(c.location.label(), "بنهى، مصر");
        c.latitude = Some(24.0889);
        c.longitude = Some(32.8998);
        assert!(cache_is_valid_at(&c, now), "بنهى Aswan coords pass");
    }

    #[test]
    fn round25_benha_cache_guard_neighbours_and_dagger_alef() {
        // Round 25, simple item 8: direct neighbours of
        // the round-24 strip/fold categories — hieroglyph
        // format controls and invisible Khmer vowels still
        // outside the strip set, a superscript/subscript
        // or low alef standing in for the alef itself, and
        // presentation forms of the very diacritics that
        // are stripped — all displayed as «بنها، مصر» yet
        // bypassed the guard, far and coordinate-less
        // alike. The widening lives in `is_benha_identity`
        // only: every form still passes the general
        // `validate`.
        let now = 1_797_984_000;
        let forms = [
            // Hieroglyph format controls U+13430–U+1343F
            // (range edges, internal, country side, Latin).
            ("بنها\u{13430}", "مصر"),
            ("Benha\u{1343f}", "Egypt"),
            ("بنها", "مصر\u{13431}"),
            ("بن\u{13435}ها", "مصر"),
            ("Benha", "Egypt\u{13430}"),
            // Invisible Khmer inherent vowels.
            ("بنها\u{17b4}", "مصر"),
            ("بنها\u{17b5}", "مصر"),
            ("بنها", "مصر\u{17b4}"),
            // An alef standing in for the alef: superscript
            // U+0670, subscript U+0656, the ه+superscript
            // ligature U+FCD9 with no alef after it, the
            // low alef U+08AD, and the shadda+superscript
            // ligature U+FC63.
            ("بنه\u{0670}", "مصر"),
            ("بنه\u{0656}", "مصر"),
            ("بن\u{fcd9}", "مصر"),
            ("بنه\u{08ad}", "مصر"),
            ("بنه\u{fc63}", "مصر"),
            // The same dagger forms with a written alef
            // after them stay guarded: the dagger drops
            // instead of doubling the alef (presentation
            // and low alef forms, and stripped marks in
            // between, count the same).
            ("بن\u{fcd9}ا", "مصر"),
            ("بنه\u{0670}ا", "مصر"),
            ("بنه\u{0656}ا", "مصر"),
            ("بنه\u{fc63}ا", "مصر"),
            ("بنه\u{0670}\u{fe8e}", "مصر"),
            ("بنه\u{0670}\u{08ad}", "مصر"),
            ("بنه\u{0670}\u{064e}ا", "مصر"),
            ("بنه\u{0670}\u{0670}", "مصر"),
            // Presentation forms of the stripped
            // diacritics: U+FE70–U+FE72, U+FE74,
            // U+FE76–U+FE7F, U+FC5E–U+FC62, U+FCF2–U+FCF4
            // (confirmed forms and range edges, country
            // side included).
            ("بنه\u{fe77}ا", "مصر"),
            ("بنه\u{fe71}ا", "مصر"),
            ("بن\u{fe7d}ها", "مصر"),
            ("بنه\u{fcf2}ا", "مصر"),
            ("بنه\u{fe76}ا", "مصر"),
            ("بنها\u{fe7c}", "مصر"),
            ("بنه\u{fe70}ا", "مصر"),
            ("بنه\u{fe72}ا", "مصر"),
            ("بنه\u{fe74}ا", "مصر"),
            ("بنها\u{fe7f}", "مصر"),
            ("بنه\u{fc5e}ا", "مصر"),
            ("بنه\u{fc62}ا", "مصر"),
            ("بنه\u{fcf3}ا", "مصر"),
            ("بنه\u{fcf4}ا", "مصر"),
            ("بنها", "مصر\u{fe76}"),
        ];
        for (city, country) in forms {
            let mut c = realistic_cache();
            c.location = Location::City {
                city: city.into(),
                country: country.into(),
            };
            c.country = Some(country.into());
            assert!(c.location.validate().is_ok(), "{city:?} validate");
            assert_eq!(c.location.label(), "بنها، مصر", "{city:?}");
            assert_eq!(c.timezone, "Africa/Cairo");
            // Far engine coordinates (Aswan): rejected.
            c.latitude = Some(24.0889);
            c.longitude = Some(32.8998);
            assert!(!cache_is_valid_at(&c, now), "{city:?} Aswan coords");
            // No coordinate pair: rejected, like plain Benha.
            c.latitude = None;
            c.longitude = None;
            assert!(!cache_is_valid_at(&c, now), "{city:?} no coords");
            // Benha's own coordinates: valid (no false
            // rejection of the display-identical forms).
            c.latitude = Some(30.4668);
            c.longitude = Some(31.1848);
            assert!(cache_is_valid_at(&c, now), "{city:?} Benha coords");
        }
        // Reverse consistency: a dagger alef that adds an
        // alef where none belongs no longer counts as
        // Benha/Egypt, because it is not stripped any
        // more. «ب\u{0670}نها» reads بانها, «مصر\u{0670}»
        // and «مص\u{fc5c}» (ر+superscript alef, the
        // changed round-24 expectation) read مصرا, and
        // «بنها\u{0670}» reads بنهاا.
        assert!(!is_benha_identity("ب\u{0670}نها", "مصر"));
        assert!(!is_benha_identity("بنها", "مصر\u{0670}"));
        assert!(!is_benha_identity("بنها", "مص\u{fc5c}"));
        assert!(!is_benha_identity("بنها", "مص\u{fc5c}ا"));
        assert!(!is_benha_identity("بنها\u{0670}", "مصر"));
        // U+FE73 (visible tail fragment) and U+FE75
        // (unassigned) deliberately stay unstripped.
        assert!(!is_benha_identity("بنها\u{fe73}", "مصر"));
        assert!(!is_benha_identity("بنها\u{fe75}", "مصر"));
        // A non-Benha cache with no coordinate pair (old
        // cache) stays accepted, as before.
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "Alexandria".into(),
            country: "Egypt".into(),
        };
        c.latitude = None;
        c.longitude = None;
        assert!(cache_is_valid_at(&c, now), "Alexandria no coords");
        // ZWSP is legitimate in Thai names: the general
        // validate must not reject it, and it is not Benha.
        let thai = Location::City {
            city: "กรุงเทพ\u{200b}มหานคร".into(),
            country: "Thailand".into(),
        };
        assert!(thai.validate().is_ok(), "Thai ZWSP validate");
        assert!(!is_benha_identity("กรุงเทพ\u{200b}มหานคร", "Thailand"));
        // بنهى/بنهي stay unfolded (Ahmed's decision), and
        // Cyrillic homoglyphs stay a documented, accepted
        // limit: neither is Benha identity, and far
        // coordinates under them are not the Benha
        // guard's business.
        assert!(!is_benha_identity("بنهى", "مصر"));
        assert!(!is_benha_identity("بنهي", "مصر"));
        assert!(!is_benha_identity("B\u{0435}nh\u{0430}", "Egypt"));
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "B\u{0435}nh\u{0430}".into(),
            country: "Egypt".into(),
        };
        c.country = Some("Egypt".into());
        c.latitude = Some(24.0889);
        c.longitude = Some(32.8998);
        assert!(cache_is_valid_at(&c, now), "Cyrillic homoglyph limit");
    }

    #[test]
    fn round26_benha_cache_guard_neighbours() {
        // Round 26, simple item 1: direct neighbours of
        // the round-25 categories — a third superscript
        // alef (U+089D) that sat inside the stripped
        // U+0898–U+089F range and was deleted instead of
        // folding like U+0670/U+0656, the small low word
        // marks U+10EFD–U+10EFF in distant Arabic
        // Extended-C outside the strip set, and the alefs
        // with attached marks U+0870–U+0882 outside the
        // alef fold — all displayed as «بنها، مصر» yet
        // bypassed the guard, far and coordinate-less
        // alike. The widening lives in `is_benha_identity`
        // only: every form still passes the general
        // `validate`.
        let now = 1_797_984_000;
        let mut forms: Vec<(String, String)> = [
            // Superscript alef mokhassas U+089D standing
            // in for the alef, and with a written alef
            // after it (presentation form and stripped
            // marks in between count the same), doubled,
            // and mixed with the round-25 dagger alefs.
            ("بنه\u{089d}", "مصر"),
            ("بنه\u{089d}ا", "مصر"),
            ("بنه\u{089d}\u{fe8e}", "مصر"),
            ("بنه\u{089d}\u{064e}ا", "مصر"),
            ("بنه\u{089d}\u{089d}", "مصر"),
            ("بنه\u{0670}\u{089d}", "مصر"),
            ("بنه\u{089d}\u{0670}", "مصر"),
            // Small low word marks U+10EFD–U+10EFF
            // (sakta/qasr/madda), internal and country
            // side included.
            ("بنها\u{10efd}", "مصر"),
            ("بنها\u{10efe}", "مصر"),
            ("بنها\u{10eff}", "مصر"),
            ("بنه\u{10efd}ا", "مصر"),
            ("بنها", "مصر\u{10efd}"),
            ("بنها", "مصر\u{10eff}"),
            // Confirmed alefs with attached marks; the
            // whole U+0870–U+0882 range is added below.
            ("بنه\u{0870}", "مصر"),
            ("بنه\u{0874}", "مصر"),
            ("بنه\u{087a}", "مصر"),
            ("بنه\u{0881}", "مصر"),
            ("بنه\u{0872}", "مصر"),
        ]
        .into_iter()
        .map(|(city, country)| (city.to_string(), country.to_string()))
        .collect();
        // Every alef with an attached mark, U+0870–U+0882,
        // folds to ا like آ/أ/إ.
        for code in 0x0870..=0x0882 {
            let alef = char::from_u32(code).unwrap();
            forms.push((format!("بنه{alef}"), "مصر".to_string()));
        }
        for (city, country) in &forms {
            let mut c = realistic_cache();
            c.location = Location::City {
                city: city.clone(),
                country: country.clone(),
            };
            c.country = Some(country.clone());
            assert!(c.location.validate().is_ok(), "{city:?} validate");
            assert_eq!(c.location.label(), "بنها، مصر", "{city:?}");
            assert_eq!(c.timezone, "Africa/Cairo");
            // Far engine coordinates (Aswan): rejected.
            c.latitude = Some(24.0889);
            c.longitude = Some(32.8998);
            assert!(!cache_is_valid_at(&c, now), "{city:?} Aswan coords");
            // No coordinate pair: rejected, like plain Benha.
            c.latitude = None;
            c.longitude = None;
            assert!(!cache_is_valid_at(&c, now), "{city:?} no coords");
            // Benha's own coordinates: valid (no false
            // rejection of the display-identical forms).
            c.latitude = Some(30.4668);
            c.longitude = Some(31.1848);
            assert!(cache_is_valid_at(&c, now), "{city:?} Benha coords");
        }
        // Reverse consistency: U+089D is an alef now, not
        // a stripped mark, so where it adds an alef that
        // does not belong it no longer counts as
        // Benha/Egypt. «ب\u{089d}نها» reads بانها,
        // «مصر\u{089d}» reads مصرا, and «بنها\u{089d}» /
        // «بنها\u{0870}» read بنهاا.
        assert!(!is_benha_identity("ب\u{089d}نها", "مصر"));
        assert!(!is_benha_identity("بنها", "مصر\u{089d}"));
        assert!(!is_benha_identity("بنها\u{089d}", "مصر"));
        assert!(!is_benha_identity("بنها\u{0870}", "مصر"));
        // Accepted limits stay accepted (documented in
        // the audit): بنهى/بنهي, Cyrillic homoglyphs,
        // visibly different letters, Hangul fillers,
        // visible marks and the high hamza standing
        // without an alef are not Benha identity.
        assert!(!is_benha_identity("بنهى", "مصر"));
        assert!(!is_benha_identity("بنهي", "مصر"));
        assert!(!is_benha_identity("B\u{0435}nh\u{0430}", "Egypt"));
        assert!(!is_benha_identity("ب\u{06ba}ها", "مصر"));
        assert!(!is_benha_identity("بن\u{06c1}ا", "مصر"));
        assert!(!is_benha_identity("\u{067b}نها", "مصر"));
        assert!(!is_benha_identity("ب\u{0889}ها", "مصر"));
        assert!(!is_benha_identity("بنها\u{0883}", "مصر"));
        assert!(!is_benha_identity("بنها\u{3164}", "مصر"));
        assert!(!is_benha_identity("بنها\u{0601}", "مصر"));
        assert!(!is_benha_identity("بنه\u{0674}", "مصر"));
    }

    #[test]
    fn round27_benha_cache_guard_unicode16_18_marks() {
        // Round 27, simple item 6: Arabic marks added in
        // Unicode 16/17/18 outside the strip set — U+0897
        // ARABIC PEPET directly before the stripped
        // U+0898–U+089C, the Qur'anic marks
        // U+10EC9–U+10ECF, and U+10EF0–U+10EFC directly
        // before round 26's U+10EFD–U+10EFF — all
        // displayed as «بنها، مصر» yet bypassed the guard,
        // far and coordinate-less alike. Earlier rounds
        // enumerated with Unicode 15.0.0 data, which does
        // not know these characters at all. The widening
        // lives in `is_benha_identity` only: every form
        // still passes the general `validate`.
        // U+10EFC COMBINING ALEF OVERLAY is stripped, not
        // dagger-folded: «بنها\u{10efc}» and
        // «بنه\u{10efc}ا» below are guarded, while
        // «بنه\u{10efc}» alone stays an accepted limit
        // (heh with an alef stroke above it, a visible
        // difference like بنه\u{0674}).
        let now = 1_797_984_000;
        let mut forms: Vec<(String, String)> = [
            // U+0897: appended, internal, country side,
            // and Latin on both sides.
            ("بنها\u{0897}", "مصر"),
            ("بنه\u{0897}ا", "مصر"),
            ("بنها", "مصر\u{0897}"),
            ("Benha\u{0897}", "Egypt"),
            ("Benha", "Egypt\u{0897}"),
        ]
        .into_iter()
        .map(|(city, country)| (city.to_string(), country.to_string()))
        .collect();
        // Every mark of both Extended-C ranges, form by
        // form: appended, internal and country side.
        for code in (0x10ec9..=0x10ecf).chain(0x10ef0..=0x10efc) {
            let mark = char::from_u32(code).unwrap();
            forms.push((format!("بنها{mark}"), "مصر".to_string()));
            forms.push((format!("بنه{mark}ا"), "مصر".to_string()));
            forms.push(("بنها".to_string(), format!("مصر{mark}")));
        }
        for (city, country) in &forms {
            let mut c = realistic_cache();
            c.location = Location::City {
                city: city.clone(),
                country: country.clone(),
            };
            c.country = Some(country.clone());
            assert!(
                c.location.validate().is_ok(),
                "{city:?}/{country:?} validate"
            );
            assert_eq!(c.location.label(), "بنها، مصر", "{city:?}/{country:?}");
            assert_eq!(c.timezone, "Africa/Cairo");
            // Far engine coordinates (Aswan): rejected.
            c.latitude = Some(24.0889);
            c.longitude = Some(32.8998);
            assert!(
                !cache_is_valid_at(&c, now),
                "{city:?}/{country:?} Aswan coords"
            );
            // No coordinate pair: rejected, like plain Benha.
            c.latitude = None;
            c.longitude = None;
            assert!(
                !cache_is_valid_at(&c, now),
                "{city:?}/{country:?} no coords"
            );
            // Benha's own coordinates: valid (no false
            // rejection of the display-identical forms).
            c.latitude = Some(30.4668);
            c.longitude = Some(31.1848);
            assert!(
                cache_is_valid_at(&c, now),
                "{city:?}/{country:?} Benha coords"
            );
        }
        // Accepted limits stay accepted (documented in
        // the audit): بنهى/بنهي, Cyrillic homoglyphs, and
        // visibly different new letters (Unicode 17/18 —
        // noon with ring above, thin noon, crowned beh,
        // Torah verse end) are not Benha identity.
        assert!(!is_benha_identity("بنهى", "مصر"));
        assert!(!is_benha_identity("بنهي", "مصر"));
        assert!(!is_benha_identity("B\u{0435}nh\u{0430}", "Egypt"));
        assert!(!is_benha_identity("ب\u{088f}نها", "مصر"));
        assert!(!is_benha_identity("ب\u{10ec6}ها", "مصر"));
        assert!(!is_benha_identity("\u{10ed9}نها", "مصر"));
        assert!(!is_benha_identity("بنها\u{10ed0}", "مصر"));
        // U+10EFC is stripped, not dagger-folded (above):
        // standing alone after بنه it does not supply the
        // alef, so this is not Benha.
        assert!(!is_benha_identity("بنه\u{10efc}", "مصر"));
        // A non-Benha cache with no coordinate pair (old
        // cache) stays accepted, as before.
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "Alexandria".into(),
            country: "Egypt".into(),
        };
        c.latitude = None;
        c.longitude = None;
        assert!(cache_is_valid_at(&c, now), "Alexandria no coords");
        // ZWSP is legitimate in Thai names: the general
        // validate must not reject it, and it is not Benha.
        let thai = Location::City {
            city: "กรุงเทพ\u{200b}มหานคร".into(),
            country: "Thailand".into(),
        };
        assert!(thai.validate().is_ok(), "Thai ZWSP validate");
        assert!(!is_benha_identity("กรุงเทพ\u{200b}มหานคร", "Thailand"));
    }

    #[test]
    fn round28_benha_cache_guard_lm_sk_small_marks() {
        // Round 28, simple item 5: small Arabic marks of
        // categories `Lm`/`Sk` outside the strip set —
        // U+08C9 SMALL FARSI YEH (directly before the
        // stripped U+08CA) and U+10EC5 SMALL YEH BARREE
        // WITH TWO DOTS BELOW (Unicode 17), sisters of
        // the stripped U+06E6, plus U+0888 RAISED ROUND
        // DOT and U+FBB2–U+FBC2 (symbol dots/tah/wasla)
        // — all displayed as «بنها، مصر» yet bypassed the
        // guard, far and coordinate-less alike. Earlier
        // rounds enumerated Arabic marks by category
        // `M*` only, so `Lm`/`Sk` never appeared. The
        // widening lives in `is_benha_identity` only:
        // every form still passes the general `validate`.
        let now = 1_797_984_000;
        let mut forms: Vec<(String, String)> = Vec::new();
        // Every one of the twenty marks, form by form:
        // appended, internal, country side and Latin.
        for code in [0x0888, 0x08c9, 0x10ec5].into_iter().chain(0xfbb2..=0xfbc2) {
            let mark = char::from_u32(code).unwrap();
            forms.push((format!("بنها{mark}"), "مصر".to_string()));
            forms.push((format!("بنه{mark}ا"), "مصر".to_string()));
            forms.push(("بنها".to_string(), format!("مصر{mark}")));
            forms.push((format!("Benha{mark}"), "Egypt".to_string()));
        }
        assert_eq!(forms.len(), 80, "twenty marks x four forms");
        for (city, country) in &forms {
            let mut c = realistic_cache();
            c.location = Location::City {
                city: city.clone(),
                country: country.clone(),
            };
            c.country = Some(country.clone());
            assert!(
                c.location.validate().is_ok(),
                "{city:?}/{country:?} validate"
            );
            assert_eq!(c.location.label(), "بنها، مصر", "{city:?}/{country:?}");
            assert_eq!(c.timezone, "Africa/Cairo");
            // Far engine coordinates (Aswan): rejected.
            c.latitude = Some(24.0889);
            c.longitude = Some(32.8998);
            assert!(
                !cache_is_valid_at(&c, now),
                "{city:?}/{country:?} Aswan coords"
            );
            // No coordinate pair: rejected, like plain Benha.
            c.latitude = None;
            c.longitude = None;
            assert!(
                !cache_is_valid_at(&c, now),
                "{city:?}/{country:?} no coords"
            );
            // Benha's own coordinates: valid (no false
            // rejection of the display-identical forms).
            c.latitude = Some(30.4668);
            c.longitude = Some(31.1848);
            assert!(
                cache_is_valid_at(&c, now),
                "{city:?}/{country:?} Benha coords"
            );
        }
        // Accepted limits stay accepted (documented in
        // the audit): بنهى/بنهي (Ahmed's decision) and
        // Cyrillic homoglyphs are not Benha identity, and
        // the homoglyph cache still passes far away.
        assert!(!is_benha_identity("بنهى", "مصر"));
        assert!(!is_benha_identity("بنهي", "مصر"));
        assert!(!is_benha_identity("B\u{0435}nh\u{0430}", "Egypt"));
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "B\u{0435}nh\u{0430}".into(),
            country: "Egypt".into(),
        };
        c.country = Some("Egypt".into());
        c.latitude = Some(24.0889);
        c.longitude = Some(32.8998);
        assert!(cache_is_valid_at(&c, now), "Cyrillic homoglyph limit");
        // A non-Benha cache with no coordinate pair (old
        // cache) stays accepted, as before.
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "Alexandria".into(),
            country: "Egypt".into(),
        };
        c.latitude = None;
        c.longitude = None;
        assert!(cache_is_valid_at(&c, now), "Alexandria no coords");
        // ZWSP is legitimate in Thai names: the general
        // validate must not reject it, and it is not Benha.
        let thai = Location::City {
            city: "กรุงเทพ\u{200b}มหานคร".into(),
            country: "Thailand".into(),
        };
        assert!(thai.validate().is_ok(), "Thai ZWSP validate");
        assert!(!is_benha_identity("กรุงเทพ\u{200b}มหานคร", "Thailand"));
    }

    #[test]
    fn round30_benha_cache_guard_conjoiner_filler_points() {
        // Round 30, simple item 5: the six conjoiner/filler
        // points JS learned to trim from label edges in
        // round 29 (U+2D7F, U+1107F, U+11A47, U+11A99,
        // U+11F42, U+16FE4) were never mirrored in
        // `is_stripped`, so a cache labelled «بنها» + one of
        // them displayed as Benha while the guard saw a
        // stranger: Aswan coordinates, or none at all, were
        // accepted where plain Benha is rejected. The
        // widening lives in `is_benha_identity` only: every
        // form still passes the general `validate`.
        let now = 1_797_984_000;
        let mut forms: Vec<(String, String)> = Vec::new();
        // Every one of the six points, form by form: city
        // suffix, internal, country suffix and Latin.
        for code in [0x2d7f, 0x1107f, 0x11a47, 0x11a99, 0x11f42, 0x16fe4] {
            let mark = char::from_u32(code).unwrap();
            forms.push((format!("بنها{mark}"), "مصر".to_string()));
            forms.push((format!("بنه{mark}ا"), "مصر".to_string()));
            forms.push(("بنها".to_string(), format!("مصر{mark}")));
            forms.push((format!("Benha{mark}"), "Egypt".to_string()));
        }
        assert_eq!(forms.len(), 24, "six points x four forms");
        for (city, country) in &forms {
            assert!(is_benha_identity(city, country), "{city:?}/{country:?}");
            let mut c = realistic_cache();
            c.location = Location::City {
                city: city.clone(),
                country: country.clone(),
            };
            c.country = Some(country.clone());
            assert!(
                c.location.validate().is_ok(),
                "{city:?}/{country:?} validate"
            );
            assert_eq!(c.location.label(), "بنها، مصر", "{city:?}/{country:?}");
            assert_eq!(c.timezone, "Africa/Cairo");
            // Far engine coordinates (Aswan): rejected,
            // exactly like plain «بنها»/Benha.
            c.latitude = Some(24.0889);
            c.longitude = Some(32.8998);
            assert!(
                !cache_is_valid_at(&c, now),
                "{city:?}/{country:?} Aswan coords"
            );
            // No coordinate pair: rejected, like plain Benha.
            c.latitude = None;
            c.longitude = None;
            assert!(
                !cache_is_valid_at(&c, now),
                "{city:?}/{country:?} no coords"
            );
            // Benha's own coordinates: valid (no false
            // rejection of the display-identical forms).
            c.latitude = Some(30.4668);
            c.longitude = Some(31.1848);
            assert!(
                cache_is_valid_at(&c, now),
                "{city:?}/{country:?} Benha coords"
            );
        }
        // Control: plain Benha behaves exactly as before.
        assert!(is_benha_identity("بنها", "مصر"));
        assert!(is_benha_identity("Benha", "Egypt"));
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "بنها".into(),
            country: "مصر".into(),
        };
        c.country = Some("مصر".into());
        assert_eq!(c.location.label(), "بنها، مصر");
        c.latitude = Some(24.0889);
        c.longitude = Some(32.8998);
        assert!(!cache_is_valid_at(&c, now), "plain Benha Aswan coords");
        c.latitude = None;
        c.longitude = None;
        assert!(!cache_is_valid_at(&c, now), "plain Benha no coords");
        c.latitude = Some(30.4668);
        c.longitude = Some(31.1848);
        assert!(cache_is_valid_at(&c, now), "plain Benha Benha coords");
        // Accepted limits stay accepted (documented in the
        // audit): بنهى/بنهي (Ahmed's decision) and Cyrillic
        // homoglyphs are not Benha identity, and the
        // homoglyph cache still passes far away.
        assert!(!is_benha_identity("بنهى", "مصر"));
        assert!(!is_benha_identity("بنهي", "مصر"));
        assert!(!is_benha_identity("B\u{0435}nh\u{0430}", "Egypt"));
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "B\u{0435}nh\u{0430}".into(),
            country: "Egypt".into(),
        };
        c.country = Some("Egypt".into());
        c.latitude = Some(24.0889);
        c.longitude = Some(32.8998);
        assert!(cache_is_valid_at(&c, now), "Cyrillic homoglyph limit");
        // A non-Benha cache with no coordinate pair (old
        // cache) stays accepted, as before.
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "Alexandria".into(),
            country: "Egypt".into(),
        };
        c.latitude = None;
        c.longitude = None;
        assert!(cache_is_valid_at(&c, now), "Alexandria no coords");
        // ZWSP is legitimate in Thai names: the general
        // validate must not reject it, and it is not Benha.
        let thai = Location::City {
            city: "กรุงเทพ\u{200b}มหานคร".into(),
            country: "Thailand".into(),
        };
        assert!(thai.validate().is_ok(), "Thai ZWSP validate");
        assert!(!is_benha_identity("กรุงเทพ\u{200b}มหานคร", "Thailand"));
    }

    #[test]
    fn round31_benha_cache_guard_egyptian_hieroglyph_blanks() {
        // Round 31, simple item 1: the Egyptian hieroglyph
        // blanks U+13441 FULL BLANK and U+13442 HALF BLANK
        // JS learned to trim from label edges in round 30
        // were never mirrored in `is_stripped` (the
        // hieroglyph format range stops at U+1343F), so a
        // cache labelled «بنها» padded with either blank
        // displayed as Benha while the guard saw a
        // stranger: Aswan coordinates, or none at all, were
        // accepted where plain Benha is rejected, and the
        // label came back raw instead of canonical. The
        // widening lives in `is_benha_identity` only: every
        // form still passes the general `validate`.
        let now = 1_797_984_000;
        let mut forms: Vec<(String, String)> = Vec::new();
        // Both blanks, form by form: the eight probed
        // forms (city prefix, city suffix, country suffix
        // and Latin prefix) plus the internal form, which
        // `expected_coords` likewise never checked.
        for code in [0x13441, 0x13442] {
            let mark = char::from_u32(code).unwrap();
            forms.push((format!("{mark}بنها"), "مصر".to_string()));
            forms.push((format!("بنها{mark}"), "مصر".to_string()));
            forms.push(("بنها".to_string(), format!("مصر{mark}")));
            forms.push((format!("{mark}Benha"), "Egypt".to_string()));
            forms.push((format!("بنه{mark}ا"), "مصر".to_string()));
        }
        assert_eq!(forms.len(), 10, "two blanks x five forms");
        for (city, country) in &forms {
            assert!(is_benha_identity(city, country), "{city:?}/{country:?}");
            let mut c = realistic_cache();
            c.location = Location::City {
                city: city.clone(),
                country: country.clone(),
            };
            c.country = Some(country.clone());
            assert!(
                c.location.validate().is_ok(),
                "{city:?}/{country:?} validate"
            );
            assert_eq!(c.location.label(), "بنها، مصر", "{city:?}/{country:?}");
            assert_eq!(c.timezone, "Africa/Cairo");
            // Far engine coordinates (Aswan): rejected,
            // exactly like plain «بنها»/Benha.
            c.latitude = Some(24.0889);
            c.longitude = Some(32.8998);
            assert!(
                !cache_is_valid_at(&c, now),
                "{city:?}/{country:?} Aswan coords"
            );
            // No coordinate pair: rejected, like plain Benha.
            c.latitude = None;
            c.longitude = None;
            assert!(
                !cache_is_valid_at(&c, now),
                "{city:?}/{country:?} no coords"
            );
            // Benha's own coordinates: valid (no false
            // rejection of the display-identical forms).
            c.latitude = Some(30.4668);
            c.longitude = Some(31.1848);
            assert!(
                cache_is_valid_at(&c, now),
                "{city:?}/{country:?} Benha coords"
            );
        }
        // Control: plain Benha behaves exactly as before.
        assert!(is_benha_identity("بنها", "مصر"));
        assert!(is_benha_identity("Benha", "Egypt"));
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "بنها".into(),
            country: "مصر".into(),
        };
        c.country = Some("مصر".into());
        assert_eq!(c.location.label(), "بنها، مصر");
        c.latitude = Some(24.0889);
        c.longitude = Some(32.8998);
        assert!(!cache_is_valid_at(&c, now), "plain Benha Aswan coords");
        c.latitude = None;
        c.longitude = None;
        assert!(!cache_is_valid_at(&c, now), "plain Benha no coords");
        c.latitude = Some(30.4668);
        c.longitude = Some(31.1848);
        assert!(cache_is_valid_at(&c, now), "plain Benha Benha coords");
        // Accepted limits stay accepted (documented in the
        // audit): بنهى/بنهي (Ahmed's decision) and Cyrillic
        // homoglyphs are not Benha identity, and the
        // homoglyph cache still passes far away.
        assert!(!is_benha_identity("بنهى", "مصر"));
        assert!(!is_benha_identity("بنهي", "مصر"));
        assert!(!is_benha_identity("B\u{0435}nh\u{0430}", "Egypt"));
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "B\u{0435}nh\u{0430}".into(),
            country: "Egypt".into(),
        };
        c.country = Some("Egypt".into());
        c.latitude = Some(24.0889);
        c.longitude = Some(32.8998);
        assert!(cache_is_valid_at(&c, now), "Cyrillic homoglyph limit");
        // The Hangul/braille blank fillers stay unstripped:
        // an accepted documented limit since round 24 (a
        // visible-width blank), not reopened by this fix.
        for code in [0x115f, 0x3164, 0x2800] {
            let mark = char::from_u32(code).unwrap();
            assert!(
                !is_benha_identity(&format!("بنها{mark}"), "مصر"),
                "U+{code:04X} blank-filler limit"
            );
        }
        // A non-Benha cache with no coordinate pair (old
        // cache) stays accepted, as before.
        let mut c = realistic_cache();
        c.location = Location::City {
            city: "Alexandria".into(),
            country: "Egypt".into(),
        };
        c.latitude = None;
        c.longitude = None;
        assert!(cache_is_valid_at(&c, now), "Alexandria no coords");
        // ZWSP is legitimate in Thai names: the general
        // validate must not reject it, and it is not Benha.
        let thai = Location::City {
            city: "กรุงเทพ\u{200b}มหานคร".into(),
            country: "Thailand".into(),
        };
        assert!(thai.validate().is_ok(), "Thai ZWSP validate");
        assert!(!is_benha_identity("กรุงเทพ\u{200b}มหานคร", "Thailand"));
    }

    #[test]
    fn round32_saved_location_benha_identity_requires_benha_coords() {
        // Round 32, simple item: the cache guard and the
        // fetch check both require Benha coordinates
        // (±0.5°) for a Benha identity, but the saved
        // record alone had no coordinate check at all —
        // plain «بنها/مصر» (no display padding needed)
        // with Aswan coordinates passed `new`/`normalized`
        // and backup import, then displayed «بنها، مصر»
        // while the local engine computed Aswan (offline
        // provisional import, or a planted settings file).
        // `SavedLocation::validate` now mirrors the cache
        // guard, which covers `new`, `normalized`/clean
        // (load) and `parse_backup` at once.
        let aswan = (24.0889, 32.8998);
        let benha = (30.4668, 31.1848);
        let city_saved = |city: &str, country: &str, lat: f64, lng: f64, provisional: bool| {
            let location = Location::City {
                city: city.to_string(),
                country: country.to_string(),
            };
            SavedLocation::new(
                location.label(),
                location,
                Some(lat),
                Some(lng),
                "Africa/Cairo".to_string(),
                provisional,
                Some(country.to_string()),
            )
        };
        let backup_saved = |city: &str, country: &str, lat: f64, lng: f64, provisional: bool| {
            let raw = serde_json::json!({
                "app": "meeqat",
                "version": 1,
                "settings": {
                    "saved_location": {
                        "name": "x",
                        "location": {"kind": "city", "city": city, "country": country},
                        "latitude": lat,
                        "longitude": lng,
                        "timezone": "Africa/Cairo",
                        "timezone_provisional": provisional,
                        "country": country,
                    }
                }
            })
            .to_string();
            parse_backup(&raw).unwrap().saved_location
        };
        // Plain Benha + Aswan coordinates: rejected in
        // `new` and dropped by backup import, confirmed
        // and provisional alike (the offline-import path
        // applies the provisional record as-is).
        for provisional in [false, true] {
            assert_eq!(
                city_saved("بنها", "مصر", aswan.0, aswan.1, provisional),
                Err("invalid_saved_location".to_string()),
                "Benha/Aswan new, provisional={provisional}"
            );
            assert!(
                backup_saved("بنها", "مصر", aswan.0, aswan.1, provisional).is_none(),
                "Benha/Aswan backup, provisional={provisional}"
            );
        }
        // The load path (`Settings::clean` -> `normalized`)
        // drops the same planted record, and a bare struct
        // literal fails `validate` directly.
        let planted = SavedLocation {
            name: "بنها، مصر".to_string(),
            location: Location::City {
                city: "بنها".to_string(),
                country: "مصر".to_string(),
            },
            latitude: Some(aswan.0),
            longitude: Some(aswan.1),
            timezone: "Africa/Cairo".to_string(),
            timezone_provisional: false,
            country: Some("مصر".to_string()),
        };
        assert!(planted.validate().is_err(), "planted validate");
        let cleaned = Settings {
            saved_location: Some(planted),
            ..Settings::default()
        }
        .clean();
        assert!(cleaned.saved_location.is_none(), "planted clean");
        // Benha + its own coordinates: accepted everywhere.
        let saved = city_saved("بنها", "مصر", benha.0, benha.1, false).unwrap();
        assert_eq!(
            (saved.latitude, saved.longitude),
            (Some(benha.0), Some(benha.1))
        );
        assert_eq!(saved.location.label(), "بنها، مصر");
        assert!(backup_saved("بنها", "مصر", benha.0, benha.1, false).is_some());
        // The ±0.5° bound mirrors the cache guard exactly:
        // on the bound passes, just past it on either axis
        // is rejected.
        assert!(city_saved("بنها", "مصر", 30.9668, 31.6848, false).is_ok());
        assert!(city_saved("بنها", "مصر", 30.9669, benha.1, false).is_err());
        assert!(city_saved("بنها", "مصر", benha.0, 31.6849, false).is_err());
        // Padded / display-identical Benha forms are the
        // same identity, so far coordinates are rejected
        // for them too — and Benha coordinates still pass
        // (no false rejection of the guarded forms).
        let forms: Vec<(String, String)> = vec![
            ("\u{13441}بنها".to_string(), "مصر".to_string()),
            ("بنها".to_string(), "مصر\u{13442}".to_string()),
            ("بنها\u{200b}".to_string(), "مصر".to_string()),
            ("بن\u{0640}ها".to_string(), "مصر".to_string()),
            (
                "\u{fe91}\u{fee8}\u{feec}\u{fe8e}".to_string(),
                "مصر".to_string(),
            ),
            ("Benha".to_string(), "Egypt".to_string()),
        ];
        for (city, country) in &forms {
            assert!(is_benha_identity(city, country), "{city:?}/{country:?}");
            assert!(
                city_saved(city, country, aswan.0, aswan.1, false).is_err(),
                "{city:?}/{country:?} Aswan coords"
            );
            assert!(
                backup_saved(city, country, aswan.0, aswan.1, false).is_none(),
                "{city:?}/{country:?} Aswan backup"
            );
            assert!(
                city_saved(city, country, benha.0, benha.1, false).is_ok(),
                "{city:?}/{country:?} Benha coords"
            );
        }
        // No general gazetteer: another city keeps far
        // coordinates exactly as before, in both
        // directions (only the Benha default is known).
        assert!(city_saved("Alexandria", "Egypt", aswan.0, aswan.1, false).is_ok());
        assert!(backup_saved("Alexandria", "Egypt", aswan.0, aswan.1, false).is_some());
        assert!(city_saved("أسوان", "مصر", benha.0, benha.1, false).is_ok());
        // A `Coords` identity is the coordinates
        // themselves: free anywhere, Aswan included.
        assert!(
            SavedLocation::from_coords(aswan.0, aswan.1, "Africa/Cairo".to_string(), true).is_ok()
        );
        // Documented limit (round 32): private-use (`Co`)
        // and unassigned (`Cn`) edge padding is not
        // stripped — JS trims `\p{C}` from label edges,
        // but the glyph is undefined (tofu/blank by font),
        // so it is not a proven display-identical form.
        for code in [0xe000, 0xfff0] {
            let mark = char::from_u32(code).unwrap();
            assert!(
                !is_benha_identity(&format!("{mark}بنها"), "مصر"),
                "U+{code:04X} Co/Cn limit"
            );
        }
    }

    #[test]
    fn saved_location_wrong_country_city_dropped_provisional_kept() {
        let parse = |provisional: bool| {
            parse_settings(&format!(
                r#"{{"saved_location":{{"name":"Alexandria, United States","location":{{"kind":"city","city":"Alexandria","country":"United States"}},"latitude":31.2,"longitude":29.9,"timezone":"Africa/Cairo","timezone_provisional":{provisional},"country":"United States"}}}}"#
            ))
            .saved_location
        };
        // Confirmed Cairo zone + United States identity:
        // wrong place, dropped whole (round 6 item 6).
        assert!(parse(false).is_none());
        // Provisional zone is only a guess: never drops.
        assert!(parse(true).is_some());
    }

    #[test]
    fn round33_saved_location_confirmed_zone_country_mismatch_rejected() {
        // Round 33, simple item 5: «بنها/مصر» at Benha's
        // own coordinates but CONFIRMED in Asia/Riyadh was
        // dropped on ordinary load (`normalized`, round 6
        // intent) yet strict backup import validated via
        // `new` only, overrode the tolerant parse, then
        // flipped it provisional and applied Riyadh's zone
        // and the Saudi method offline. `validate` now
        // rejects the same shape `normalized` drops, so
        // construction, load and import refuse alike.
        let benha = (30.4668, 31.1848);
        let city_saved =
            |city: &str, country: &str, lat: f64, lng: f64, timezone: &str, provisional: bool| {
                let location = Location::City {
                    city: city.to_string(),
                    country: country.to_string(),
                };
                SavedLocation::new(
                    location.label(),
                    location,
                    Some(lat),
                    Some(lng),
                    timezone.to_string(),
                    provisional,
                    Some(country.to_string()),
                )
            };
        // Benha identity + confirmed Riyadh zone: rejected
        // in both identity spellings.
        for (city, country) in [("Benha", "Egypt"), ("بنها", "مصر")] {
            assert_eq!(
                city_saved(city, country, benha.0, benha.1, "Asia/Riyadh", false),
                Err("invalid_saved_location".to_string()),
                "{city}/{country} confirmed Asia/Riyadh"
            );
        }
        // The round-6 example itself now also fails at
        // construction, not only at load.
        assert!(
            city_saved(
                "Alexandria",
                "United States",
                31.2001,
                29.9187,
                "Africa/Cairo",
                false
            )
            .is_err(),
            "Alexandria, United States confirmed Africa/Cairo"
        );
        // Same records flagged provisional are a legitimate
        // device guess: accepted, and `clean` keeps them.
        for (city, country, lat, lng, timezone) in [
            ("Benha", "Egypt", benha.0, benha.1, "Asia/Riyadh"),
            (
                "Alexandria",
                "United States",
                31.2001,
                29.9187,
                "Africa/Cairo",
            ),
        ] {
            let saved = city_saved(city, country, lat, lng, timezone, true)
                .unwrap_or_else(|e| panic!("{city} provisional {timezone}: {e}"));
            assert!(saved.timezone_provisional);
            let cleaned = Settings {
                saved_location: Some(saved),
                ..Settings::default()
            }
            .clean();
            let kept = cleaned.saved_location.expect("provisional kept by clean");
            assert_eq!(kept.timezone, timezone);
            assert!(kept.timezone_provisional);
        }
        // Benha in its own confirmed zone: accepted.
        assert!(city_saved("Benha", "Egypt", benha.0, benha.1, "Africa/Cairo", false).is_ok());
        assert!(city_saved("بنها", "مصر", benha.0, benha.1, "Africa/Cairo", false).is_ok());
        // Unverifiable combinations stay exactly as before
        // (round 5): Egypt beside Europe/Berlin cannot be
        // proven wrong, so the location is kept and only
        // the country FIELD is cleared by `clean`; an
        // unknown identity country beside a known zone is
        // likewise not a proven mismatch.
        let unverifiable =
            city_saved("Benha", "Egypt", benha.0, benha.1, "Europe/Berlin", false).unwrap();
        let cleaned = Settings {
            saved_location: Some(unverifiable),
            ..Settings::default()
        }
        .clean();
        let kept = cleaned.saved_location.expect("unverifiable kept by clean");
        assert_eq!(kept.timezone, "Europe/Berlin");
        assert_eq!(kept.country, None);
        assert!(
            city_saved(
                "Springfield",
                "Atlantis",
                39.0,
                -89.0,
                "Africa/Cairo",
                false
            )
            .is_ok(),
            "unknown identity country is not a proven mismatch"
        );
        // A `Coords` identity has no country to contradict:
        // confirmed Riyadh coordinates are fine.
        assert!(
            SavedLocation::from_coords(24.7136, 46.6753, "Asia/Riyadh".to_string(), false).is_ok()
        );
        // A planted struct literal fails `validate`
        // directly and drops in `clean`; the tolerant
        // load/backup parses drop it too, while the
        // provisional form survives load.
        let planted = SavedLocation {
            name: "بنها، مصر".to_string(),
            location: Location::City {
                city: "بنها".to_string(),
                country: "مصر".to_string(),
            },
            latitude: Some(benha.0),
            longitude: Some(benha.1),
            timezone: "Asia/Riyadh".to_string(),
            timezone_provisional: false,
            country: Some("مصر".to_string()),
        };
        assert!(planted.confirmed_zone_country_mismatch());
        assert!(planted.validate().is_err(), "planted validate");
        let cleaned = Settings {
            saved_location: Some(planted),
            ..Settings::default()
        }
        .clean();
        assert!(cleaned.saved_location.is_none(), "planted clean");
        let raw_saved = |provisional: bool| {
            serde_json::json!({
                "name": "بنها، مصر",
                "location": {"kind": "city", "city": "بنها", "country": "مصر"},
                "latitude": benha.0,
                "longitude": benha.1,
                "timezone": "Asia/Riyadh",
                "timezone_provisional": provisional,
                "country": "مصر",
            })
        };
        let settings_raw = serde_json::json!({"saved_location": raw_saved(false)}).to_string();
        assert!(parse_settings(&settings_raw).saved_location.is_none());
        let backup_raw = serde_json::json!({
            "app": "meeqat",
            "version": 1,
            "settings": {"saved_location": raw_saved(false)},
        })
        .to_string();
        assert!(parse_backup(&backup_raw).unwrap().saved_location.is_none());
        let provisional_raw = serde_json::json!({"saved_location": raw_saved(true)}).to_string();
        let kept = parse_settings(&provisional_raw)
            .saved_location
            .expect("provisional survives load");
        assert_eq!(kept.timezone, "Asia/Riyadh");
        assert!(kept.timezone_provisional);
    }

    #[test]
    fn merge_window_uses_location_date_not_utc() {
        // 2026-12-23T22:30Z is already Dec 24 in Cairo (+2)
        // and still Dec 23 in Honolulu (-10).
        let now = 1_797_984_000 + 22 * 3600 + 1800;
        let dec23 = date_key_ordinal("2026-12-23").unwrap();
        assert_eq!(
            estimated_local_today_ordinal(now, Some(31.1848), "Africa/Cairo"),
            dec23 + 1
        );
        // 2026-12-23T05:00Z is still Dec 22 in Honolulu.
        let now = 1_797_984_000 + 5 * 3600;
        assert_eq!(
            estimated_local_today_ordinal(now, Some(-157.8583), "Pacific/Honolulu"),
            dec23 - 1
        );
        // Date-line zone: longitude alone would say yesterday.
        let now = 1_797_984_000 + 11 * 3600;
        assert_eq!(
            estimated_local_today_ordinal(now, Some(-157.4), "Pacific/Kiritimati"),
            dec23 + 1
        );
        // No longitude: UTC date (documented fallback).
        assert_eq!(
            estimated_local_today_ordinal(now, None, "Europe/Berlin"),
            dec23
        );
    }

    #[test]
    fn oversized_quarantine_path_never_dangles() {
        let dir = std::env::temp_dir().join(format!("meeqat-test-qdangle-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        // Sparse oversized corrupt settings: quarantined,
        // then immediately pruned by the byte budget.
        let file = fs::File::create(dir.join("settings.json")).unwrap();
        file.set_len(MAX_SETTINGS_FILE_BYTES + 1).unwrap();
        drop(file);
        let store = Store::new(dir.clone());
        assert!(store.settings_file_corrupt());
        store.update_settings(|s| s.scale = 1.5).unwrap();
        // No dangling path, but the corrupt signal survives
        // for the session (autostart must not auto-register).
        assert_eq!(store.quarantined_settings_path(), None);
        assert!(store.settings_file_corrupt());
        assert_eq!(store.load_settings().scale, 1.5);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn round12_wrong_typed_default_true_fields_read_safe_false() {
        // Present wrong-typed values must not re-activate.
        let s = parse_settings(
            r#"{"autostart":"false","tray_visible":0,"adhan_enabled":null,
                "prayer_notification_enabled":"false","update_auto_check":"false",
                "adhan_prayers":{"fajr":"false","dhuhr":0},
                "shortcut_toggle":false,"shortcut_stop":123,"adhan_volume":"0"}"#,
        );
        assert!(!s.autostart && !s.tray_visible && !s.adhan_enabled);
        assert!(!s.prayer_notification_enabled && !s.update_auto_check);
        assert!(!s.adhan_prayers.fajr && !s.adhan_prayers.dhuhr);
        // Missing per-prayer fields keep the migration default.
        assert!(s.adhan_prayers.asr);
        assert_eq!(s.shortcut_toggle, "");
        assert_eq!(s.shortcut_stop, "");
        assert_eq!(s.adhan_volume, 0.0);
        // Missing fields still default true; explicit bools honoured.
        let s = parse_settings("{}");
        assert!(s.autostart && s.tray_visible && s.adhan_enabled && s.adhan_prayers.fajr);
        assert!(!s.shortcut_toggle.is_empty());
        let s = parse_settings(r#"{"autostart":true,"adhan_prayers":"false"}"#);
        assert!(s.autostart);
        assert!(!s.adhan_prayers.fajr && !s.adhan_prayers.isha);
    }

    #[test]
    fn round12_future_quarantines_never_evict_real_ones() {
        let dir = std::env::temp_dir().join(format!("meeqat-test-qfuture-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let now: u64 = 1_800_000_000;
        // One real quarantine + three planted future ones:
        // the real one survives the count cap.
        fs::write(
            dir.join(format!("settings.json.corrupt-{}-4242", now - 60)),
            "real",
        )
        .unwrap();
        for i in 0..3u64 {
            fs::write(
                dir.join(format!(
                    "settings.json.corrupt-{}-4242",
                    now + 10 * 365 * 86_400 + i
                )),
                "planted",
            )
            .unwrap();
        }
        prune_stale_files(&dir, now);
        assert_eq!(
            fs::read_to_string(dir.join(format!("settings.json.corrupt-{}-4242", now - 60)))
                .unwrap(),
            "real"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn round12_atomic_write_preserves_symlink() {
        let dir = std::env::temp_dir().join(format!("meeqat-test-symlink-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("dotfiles")).unwrap();
        let target = dir.join("dotfiles/settings.json");
        fs::write(&target, "old").unwrap();
        let link = dir.join("settings.json");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        atomic_write(&link, b"new").unwrap();
        // Link intact, target updated.
        assert!(fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
        // Dangling link: target created, link preserved.
        let dangling_target = dir.join("dotfiles/cache.json");
        let dangling = dir.join("cache.json");
        std::os::unix::fs::symlink(&dangling_target, &dangling).unwrap();
        atomic_write(&dangling, b"{}").unwrap();
        assert!(fs::symlink_metadata(&dangling)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(fs::read_to_string(&dangling_target).unwrap(), "{}");
        let _ = fs::remove_dir_all(&dir);
    }
}
