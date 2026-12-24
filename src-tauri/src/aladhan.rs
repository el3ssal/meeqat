//! Aladhan API client. HTTPS only, fixed host, calculation method
//! per settings (auto by country; Egypt=5 default). Responses are
//! validated day-by-day before caching; anything unexpected is an
//! error, never a guessed time. Method ids verified against
//! api.aladhan.com/v1/methods (cache::METHOD_IDS).
use crate::cache::{
    country_mismatch, day_is_valid, days_in_month, is_benha_identity, is_placeholder_coords,
    normalize_time, valid_date_key, valid_method, valid_timezone, valid_year_month,
    verified_country_for_timezone, Cache, DayTimes, Location,
};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::time::Duration;

pub const DEFAULT_METHOD: u32 = 5;
const HOST: &str = "https://api.aladhan.com";
const MAX_BODY_BYTES: usize = 2_000_000;
/// Per-request budgets. Both months are fetched in parallel, so a
/// whole fetch_cache waits at most ~REQUEST_TIMEOUT (not 2x), and
/// even lib.rs's geolocation method-refetch stays bounded (~2x).
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);

#[derive(Debug, Deserialize)]
struct ApiResponse {
    code: u32,
    data: Vec<ApiDay>,
}

#[derive(Debug, Deserialize)]
struct ApiDay {
    timings: ApiTimings,
    date: ApiDate,
    meta: ApiMeta,
}

#[derive(Debug, Deserialize)]
struct ApiMeta {
    timezone: String,
    method: ApiMethod,
    #[serde(default)]
    latitude: Option<f64>,
    #[serde(default)]
    longitude: Option<f64>,
    /// Asr school the response was computed with, when the API
    /// carries it: "STANDARD" / "HANAFI" strings in current
    /// responses, numeric 0/1 accepted too (round 5, item 12).
    #[serde(default)]
    school: Option<ApiSchool>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum ApiSchool {
    Number(u32),
    Text(String),
}

impl ApiSchool {
    /// 0 = standard, 1 = Hanafi; None = a value we cannot
    /// verify, which rejects the month rather than guessing.
    fn id(&self) -> Option<u32> {
        match self {
            ApiSchool::Number(0) => Some(0),
            ApiSchool::Number(1) => Some(1),
            ApiSchool::Number(_) => None,
            ApiSchool::Text(text) => match text.trim().to_ascii_uppercase().as_str() {
                "STANDARD" | "SHAFI" | "SHAFI'I" | "0" => Some(0),
                "HANAFI" | "1" => Some(1),
                _ => None,
            },
        }
    }
}

#[derive(Debug, Deserialize)]
struct ApiMethod {
    id: u32,
}

#[derive(Debug, Deserialize)]
struct ApiTimings {
    #[serde(rename = "Fajr")]
    fajr: String,
    #[serde(rename = "Sunrise")]
    sunrise: String,
    #[serde(rename = "Dhuhr")]
    dhuhr: String,
    #[serde(rename = "Asr")]
    asr: String,
    #[serde(rename = "Maghrib")]
    maghrib: String,
    #[serde(rename = "Isha")]
    isha: String,
}

#[derive(Debug, Deserialize)]
struct ApiDate {
    gregorian: ApiGregorian,
}

#[derive(Debug, Deserialize)]
struct ApiGregorian {
    /// "22-12-2026"
    date: String,
}

pub fn month_url(location: &Location, year: i32, month: u32, school: u32, method: u32) -> String {
    let school = if school == 1 { 1 } else { 0 };
    let method = if valid_method(method) {
        method
    } else {
        DEFAULT_METHOD
    };
    // Normalized identity in the request too: collapsed
    // whitespace, so "New  York" fetches as "New York".
    let location = &location.normalized();
    match location {
        Location::City { city, country } => format!(
            "{HOST}/v1/calendarByCity/{year}/{month}?city={}&country={}&method={method}&school={school}",
            url_encode(city),
            url_encode(country)
        ),
        // Aladhan's coordinates calendar endpoint is /v1/calendar/{y}/{m}
        // with latitude/longitude query params (there is no
        // "calendarByCoordinates" path in the public API).
        Location::Coords { latitude, longitude } => format!(
            "{HOST}/v1/calendar/{year}/{month}?latitude={latitude}&longitude={longitude}&method={method}&school={school}"
        ),
    }
}

fn url_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// "22-12-2026" -> "2026-12-22", validated as a real calendar date
/// (31-02-2026 is rejected, not just range-checked).
fn date_key(api_date: &str) -> Option<String> {
    let mut it = api_date.split('-');
    let (d, m, y) = (it.next()?, it.next()?, it.next()?);
    if it.next().is_some() || d.len() != 2 || m.len() != 2 || y.len() != 4 {
        return None;
    }
    let key = format!("{y}-{m}-{d}");
    valid_date_key(&key).then_some(key)
}

pub type ParsedCalendar = (BTreeMap<String, DayTimes>, String, Option<(f64, f64)>);

/// Coordinates a fetch of `location` is expected to describe,
/// when known before the request: the coordinates themselves,
/// or the Benha default's known position. A city search has no
/// expected coordinates — its identity check is the country/
/// timezone verification in `combine_months` instead.
fn expected_coords(location: &Location) -> Option<(f64, f64)> {
    match location.normalized() {
        Location::Coords {
            latitude,
            longitude,
        } => Some((latitude, longitude)),
        // The Arabic identity «بنها/مصر» is the same Benha
        // (round 21, simple item 1), and so are its
        // display-identical forms (round 22, simple item
        // 1): without this, a search for «بنها/مصر» — or
        // «بنها» with a ZWJ suffix — got no
        // expected-coordinates check and a response
        // describing another Egyptian place was cached
        // under Benha's identity. The one shared
        // `is_benha_identity` resolves «مصر» (and other
        // Egypt aliases) and strips ZWJ/ZWNJ/diacritics/
        // tatweel for the comparison.
        Location::City { city, country } if is_benha_identity(&city, &country) => {
            Some((30.4668, 31.1848))
        }
        _ => None,
    }
}

/// Longitude difference wrapped to [-180, 180], so a place at
/// 179.95 and meta at -179.95 are 0.1 degrees apart, not 359.9.
fn longitude_diff(a: f64, b: f64) -> f64 {
    let diff = (a - b).rem_euclid(360.0);
    if diff > 180.0 {
        diff - 360.0
    } else {
        diff
    }
}

/// Do two coordinates describe the same place within the
/// ~0.1-degree (~11 km) meta tolerance (round 12)? The
/// longitude allowance scales with 1/cos(latitude): near a
/// pole a degree of longitude is metres, so the old fixed
/// 0.1-degree longitude bound rejected honest meta jitter
/// (and GPS fixes) at high latitude while meaning ~11 km
/// at the equator. Latitude keeps the fixed bound.
fn coords_agree(a: (f64, f64), b: (f64, f64)) -> bool {
    if (a.0 - b.0).abs() > 0.1 {
        return false;
    }
    let lat = a.0.abs().max(b.0.abs()).min(90.0);
    let cos = lat.to_radians().cos().max(0.01);
    let lng_tol = (0.1 / cos).min(180.0);
    longitude_diff(a.1, b.1).abs() <= lng_tol
}

/// Parse + fully validate one month: exact day count for the
/// requested month, every date inside it, no duplicates,
/// requested method, requested Asr school (when meta carries
/// it), one timezone, meta coordinates consistent across the
/// month AND with the requested location when that is known
/// (round 5, item 12: previously meta was only checked against
/// itself, so a response describing another place was cached
/// under the requested identity). A gross coordinate mismatch
/// (> ~0.1 degree, ~11 km) rejects the month as bad_response;
/// `combine_months` degrades that to a partial cache when the
/// other month is sound, and never caches the wrong place.
/// Returns (days, timezone, meta coords).
pub fn parse_calendar(
    body: &str,
    year: i32,
    month: u32,
    method: u32,
    school: u32,
    expected: Option<(f64, f64)>,
) -> Result<ParsedCalendar, String> {
    if body.len() > MAX_BODY_BYTES {
        return Err("bad_response".into());
    }
    let resp: ApiResponse = serde_json::from_str(body).map_err(|_| "bad_response".to_string())?;
    if resp.code != 200 || resp.data.len() != days_in_month(year, month) as usize {
        return Err("bad_response".into());
    }
    let school = if school == 1 { 1 } else { 0 };
    let mut days = BTreeMap::new();
    let mut timezone = String::new();
    let mut coords: Option<(f64, f64)> = None;
    for entry in resp.data {
        // Meta coordinates: one-sided or out-of-range values are
        // a broken response, not "no coordinates" to silently
        // ignore; a present pair must agree across the month
        // (round 4) and with the requested location (round 5,
        // item 12). Rounding jitter within ~0.1 degree is fine.
        // Aladhan's city endpoints report placeholder meta
        // coordinates (8.8888888/7.7777777 for every city,
        // verified live 23 Dec 2026): absent, not a position.
        // Trusting them poisoned the local engine and city
        // changes computed another continent's times.
        let meta_coords = match (entry.meta.latitude, entry.meta.longitude) {
            (Some(lat), Some(lng)) if is_placeholder_coords(lat, lng) => (None, None),
            pair => pair,
        };
        match meta_coords {
            (Some(lat), Some(lng)) => {
                if !lat.is_finite()
                    || !lng.is_finite()
                    || !(-90.0..=90.0).contains(&lat)
                    || !(-180.0..=180.0).contains(&lng)
                {
                    return Err("bad_response".into());
                }
                if let Some(want) = expected {
                    if !coords_agree((lat, lng), want) {
                        return Err("bad_response".into());
                    }
                }
                match coords {
                    None => coords = Some((lat, lng)),
                    Some(existing) if !coords_agree((lat, lng), existing) => {
                        return Err("bad_response".into());
                    }
                    Some(_) => {}
                }
            }
            (None, None) => {}
            _ => return Err("bad_response".into()),
        }
        if entry.meta.method.id != method || !valid_timezone(&entry.meta.timezone) {
            return Err("bad_response".into());
        }
        // Asr school verification (round 5, item 12): when meta
        // carries the school, it must be the requested one —
        // a month computed with the other school must not be
        // cached under this school's identity.
        if let Some(meta_school) = &entry.meta.school {
            if meta_school.id() != Some(school) {
                return Err("bad_response".into());
            }
        }
        if timezone.is_empty() {
            timezone = entry.meta.timezone.clone();
        } else if timezone != entry.meta.timezone {
            return Err("bad_response".into());
        }
        let key = date_key(&entry.date.gregorian.date).ok_or("bad_response")?;
        if !key.starts_with(&format!("{year:04}-{month:02}-")) || days.contains_key(&key) {
            return Err("bad_response".into());
        }
        let t = entry.timings;
        let day = DayTimes {
            fajr: normalize_time(&t.fajr).ok_or("bad_response")?,
            sunrise: normalize_time(&t.sunrise).ok_or("bad_response")?,
            dhuhr: normalize_time(&t.dhuhr).ok_or("bad_response")?,
            asr: normalize_time(&t.asr).ok_or("bad_response")?,
            maghrib: normalize_time(&t.maghrib).ok_or("bad_response")?,
            isha: normalize_time(&t.isha).ok_or("bad_response")?,
        };
        if !day_is_valid(&day) {
            return Err("bad_response".into());
        }
        days.insert(key, day);
    }
    Ok((days, timezone, coords))
}

fn user_agent() -> String {
    format!("Meeqat/{} (prayer widget)", env!("CARGO_PKG_VERSION"))
}

/// One shared client for the process (audit round 4, simple
/// item: it was rebuilt on every fetch, discarding the
/// connection pool/TLS session each time). `Client` clones
/// are cheap handles onto the same pool. A build FAILURE is
/// not cached (round 5, simple item): the old OnceLock held
/// the first error forever, so a transient TLS/config failure
/// at first fetch disabled sync until restart. Only a
/// successfully built client is kept; the next fetch retries
/// the build.
fn client() -> Result<reqwest::Client, String> {
    static CLIENT: std::sync::Mutex<Option<reqwest::Client>> = std::sync::Mutex::new(None);
    get_or_build(&CLIENT, build_client)
}

/// Cache-on-success helper (pure over the slot, unit-tested):
/// a failed build leaves the slot empty for the next attempt.
fn get_or_build<T: Clone, E>(
    slot: &std::sync::Mutex<Option<T>>,
    build: impl FnOnce() -> Result<T, E>,
) -> Result<T, E> {
    let mut guard = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(existing) = &*guard {
        return Ok(existing.clone());
    }
    let built = build()?;
    *guard = Some(built.clone());
    Ok(built)
}

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .https_only(true)
        // Follow redirects only within api.aladhan.com over HTTPS
        // (max 3): a future path move on the same host keeps working,
        // but the request — which carries the user's city/coords —
        // can never be redirected to another host.
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let url = attempt.url();
            if attempt.previous().len() >= 3 {
                attempt.error("too many redirects")
            } else if url.scheme() == "https" && url.host_str() == Some("api.aladhan.com") {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .user_agent(user_agent())
        .build()
        // A client-build failure is a local TLS/config problem, not
        // "offline" (audit: error taxonomy must not mislead).
        .map_err(|_| "network_error".to_string())
}

/// HTTP status -> error code; None for 2xx. 429 is rate limiting,
/// not "not found"; only 404 is not_found; other 4xx are
/// bad_request — with one cautious exception in
/// `classify_status_with_retry_after`: a 403 carrying a valid
/// Retry-After is the server explicitly saying "temporary,
/// come back later" (CDN/WAF rate limiting), so it is
/// rate_limited, not a permanent bad_request that lib.rs
/// would never retry (round 6, simple item). A bare 403
/// stays bad_request: retrying a plain forbidden endpoint
/// on a timer helps nobody.
fn classify_status(code: u16) -> Option<&'static str> {
    match code {
        200..=299 => None,
        404 => Some("not_found"),
        408 => Some("timeout"),
        429 => Some("rate_limited"),
        400..=499 => Some("bad_request"),
        500..=599 => Some("server_error"),
        // 3xx reaching here means a redirect we refused (other host /
        // too many): the API moved somewhere we will not follow.
        _ => Some("bad_response"),
    }
}

/// Longest Retry-After this client will honour. A server asking
/// for longer is respected up to this bound; beyond it the
/// normal bounded retry chain (and the user's explicit sync)
/// must still be able to recover within the session.
const MAX_RETRY_AFTER: Duration = Duration::from_secs(3600);

/// Parse a Retry-After header value against `now_unix`,
/// capped at MAX_RETRY_AFTER. None for garbage; a past date
/// is zero. Accepted forms (RFC 9110): delta-seconds and all
/// three HTTP-date formats (IMF-fixdate, RFC 850, asctime) —
/// the obsolete formats are parsed properly, never
/// misread as a different instant (round 6, simple item).
/// Edges handled deliberately:
/// - a digit string too large for u64 saturates to the cap
///   instead of failing to parse (the server asked for a
///   long wait; honouring the cap is the safe reading);
/// - "+120", "-5", "120.5" are not delta-seconds (1*DIGIT);
/// - impossible dates (31 Feb, 29 Feb in a non-leap year,
///   second=60 outside a leap second) are rejected, not
///   rolled into the next month/minute;
/// - a far-future valid date caps at MAX_RETRY_AFTER.
fn parse_retry_after(value: &str, now_unix: i64) -> Option<Duration> {
    let value = value.trim();
    if !value.is_empty() && value.bytes().all(|b| b.is_ascii_digit()) {
        let mut secs: u64 = 0;
        for b in value.bytes() {
            secs = secs.saturating_mul(10).saturating_add(u64::from(b - b'0'));
            if secs >= MAX_RETRY_AFTER.as_secs() {
                return Some(MAX_RETRY_AFTER);
            }
        }
        return Some(Duration::from_secs(secs));
    }
    let target = parse_http_date(value)?;
    let delta = target.saturating_sub(now_unix).max(0) as u64;
    Some(Duration::from_secs(delta).min(MAX_RETRY_AFTER))
}

fn http_month(name: &str) -> Option<i64> {
    Some(match name {
        "Jan" => 1,
        "Feb" => 2,
        "Mar" => 3,
        "Apr" => 4,
        "May" => 5,
        "Jun" => 6,
        "Jul" => 7,
        "Aug" => 8,
        "Sep" => 9,
        "Oct" => 10,
        "Nov" => 11,
        "Dec" => 12,
        _ => return None,
    })
}

fn is_weekday_name(name: &str) -> bool {
    // Short (IMF/asctime) and long (RFC 850) forms. The name
    // must be a real weekday; consistency with the date is
    // not enforced (recipients conventionally ignore it, and
    // a mismatch must not turn a clear wait into no wait).
    matches!(
        name,
        "Mon"
            | "Tue"
            | "Wed"
            | "Thu"
            | "Fri"
            | "Sat"
            | "Sun"
            | "Monday"
            | "Tuesday"
            | "Wednesday"
            | "Thursday"
            | "Friday"
            | "Saturday"
            | "Sunday"
    )
}

/// "08:01:30" -> (8, 1, 30); exactly two digits per field,
/// second 60 rejected (see parse_retry_after).
fn parse_http_time(value: &str) -> Option<(i64, i64, i64)> {
    let mut parts = value.split(':');
    let field = |part: Option<&str>| -> Option<i64> {
        let part = part?;
        (part.len() == 2 && part.bytes().all(|b| b.is_ascii_digit()))
            .then(|| part.parse::<i64>().ok())?
    };
    let hour = field(parts.next())?;
    let minute = field(parts.next())?;
    let second = field(parts.next())?;
    if parts.next().is_some()
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&minute)
        || !(0..=59).contains(&second)
    {
        return None;
    }
    Some((hour, minute, second))
}

/// Validated calendar date + time -> unix seconds. The day
/// must exist in its month (31 Feb is None, never Mar 3).
fn http_date_to_unix(
    year: i64,
    month: i64,
    day: i64,
    hour: i64,
    minute: i64,
    second: i64,
) -> Option<i64> {
    if !(1970..=9999).contains(&year)
        || !(1..=12).contains(&month)
        || day < 1
        || day > i64::from(days_in_month(year as i32, month as u32))
    {
        return None;
    }
    // days_from_civil (same algorithm as cache::date_key_ordinal).
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(days * 86_400 + hour * 3600 + minute * 60 + second)
}

/// The three HTTP-date formats -> unix seconds, or None.
/// IMF-fixdate: "Fri, 15 Jan 2027 08:01:30 GMT"
/// RFC 850:     "Friday, 15-Jan-27 08:01:30 GMT"
/// asctime:     "Fri Jan 15 08:01:30 2027" (day may be
///              space-padded: "Fri Jan  5 ...")
fn parse_http_date(value: &str) -> Option<i64> {
    let parts: Vec<&str> = value.split_whitespace().collect();
    match parts.as_slice() {
        // IMF-fixdate
        [weekday, day, month, year, time, "GMT"] => {
            let weekday = weekday.strip_suffix(',')?;
            if !is_weekday_name(weekday) || day.len() > 2 {
                return None;
            }
            let (hour, minute, second) = parse_http_time(time)?;
            http_date_to_unix(
                year.parse().ok()?,
                http_month(month)?,
                day.parse().ok()?,
                hour,
                minute,
                second,
            )
        }
        // RFC 850: two-digit year, 70-99 = 19xx, 00-69 = 20xx.
        [weekday, date, time, "GMT"] => {
            let weekday = weekday.strip_suffix(',')?;
            if !is_weekday_name(weekday) {
                return None;
            }
            let mut fields = date.split('-');
            let day: i64 = fields.next()?.parse().ok()?;
            let month = http_month(fields.next()?)?;
            let short_year: i64 = fields.next()?.parse().ok()?;
            if fields.next().is_some() || !(0..=99).contains(&short_year) {
                return None;
            }
            let year = if short_year >= 70 {
                1900 + short_year
            } else {
                2000 + short_year
            };
            let (hour, minute, second) = parse_http_time(time)?;
            http_date_to_unix(year, month, day, hour, minute, second)
        }
        // asctime (no GMT token; interpreted as GMT per RFC).
        [weekday, month, day, time, year] => {
            if !is_weekday_name(weekday) {
                return None;
            }
            let (hour, minute, second) = parse_http_time(time)?;
            http_date_to_unix(
                year.parse().ok()?,
                http_month(month)?,
                day.parse().ok()?,
                hour,
                minute,
                second,
            )
        }
        _ => None,
    }
}

/// Server-imposed cooldown from a 429/503 Retry-After (round 5,
/// simple item): while it runs, `fetch_cache` returns the
/// stored error code immediately WITHOUT touching the network,
/// so lib.rs's fixed retry delays can never hammer a server
/// that asked for a longer wait. `retry_after_hint_for`
/// exposes that location's remaining wait so lib.rs can
/// also schedule its retry no earlier than the server
/// asked (round 13: per location at scheduling too, never
/// the longest wait across every location).
///
/// Round 12: keyed PER LOCATION, not global. A cooldown earned
/// fetching one place no longer blocks an explicit change to a
/// different place for up to an hour; the same place (city
/// identity case-folded, coordinates rounded to ~1 km so GPS
/// jitter shares the key) still fails fast. The map is pruned
/// of expired entries and capped.
struct RetryCooldown {
    until: BTreeMap<String, (std::time::Instant, &'static str)>,
}

const MAX_COOLDOWN_KEYS: usize = 32;

impl RetryCooldown {
    const fn new() -> Self {
        Self {
            until: BTreeMap::new(),
        }
    }
    fn record(&mut self, key: &str, now: std::time::Instant, code: &'static str, wait: Duration) {
        if wait.is_zero() {
            return;
        }
        self.until.retain(|_, (until, _)| *until > now);
        let until = now + wait;
        // A later/shorter ask never shortens an active cooldown.
        match self.until.get(key) {
            Some((existing, _)) if *existing >= until => return,
            _ => {}
        }
        if !self.until.contains_key(key) && self.until.len() >= MAX_COOLDOWN_KEYS {
            // Evict the soonest-expiring key, never grow unbounded.
            if let Some(oldest) = self
                .until
                .iter()
                .min_by_key(|(_, (until, _))| *until)
                .map(|(k, _)| k.clone())
            {
                self.until.remove(&oldest);
            }
        }
        self.until.insert(key.to_string(), (until, code));
    }
    fn active(&self, key: &str, now: std::time::Instant) -> Option<(&'static str, Duration)> {
        let (until, code) = self.until.get(key)?;
        (*until > now).then(|| (*code, *until - now))
    }
}

/// Cooldown identity for a location: normalized city/country
/// case-folded, coordinates rounded to 2 decimals (~1 km).
fn cooldown_key(location: &Location) -> String {
    match location.normalized() {
        Location::City { city, country } => {
            format!("city:{}|{}", city.to_lowercase(), country.to_lowercase())
        }
        Location::Coords {
            latitude,
            longitude,
        } => format!("coords:{latitude:.2}|{longitude:.2}"),
    }
}

static RETRY_COOLDOWN: std::sync::Mutex<RetryCooldown> =
    std::sync::Mutex::new(RetryCooldown::new());

fn record_retry_after(location: &Location, code: &'static str, wait: Duration) {
    RETRY_COOLDOWN
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .record(
            &cooldown_key(location),
            std::time::Instant::now(),
            code,
            wait,
        );
}

/// Remaining cooldown for THIS location (round 12), for
/// lib.rs retry scheduling (round 13): schedule that
/// location's next attempt no earlier than this. Contract
/// (round 6 item 10): the retry delay must honour the hint
/// for EVERY code it can carry ("rate_limited" from
/// 429/temporary-403 AND "server_error" from 503) —
/// raising the delay only in the rate_limited branch burns
/// the whole retry chain against the fail-fast cooldown
/// on a 503. There is deliberately no across-locations
/// hint: another place's cooldown must never delay this
/// place's retry.
pub fn retry_after_hint_for(location: &Location) -> Option<Duration> {
    RETRY_COOLDOWN
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .active(&cooldown_key(location), std::time::Instant::now())
        .map(|(_, remaining)| remaining)
}

/// Seed a cooldown for lib.rs's per-location scheduling
/// regression test (round 13) without a live fetch.
#[cfg(test)]
pub(crate) fn record_retry_after_for_test(location: &Location, wait: Duration) {
    record_retry_after(location, "rate_limited", wait);
}

fn active_cooldown(location: &Location) -> Option<&'static str> {
    RETRY_COOLDOWN
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .active(&cooldown_key(location), std::time::Instant::now())
        .map(|(code, _)| code)
}

/// Status + Retry-After header -> (error code, honoured wait).
/// 429/503 carry the wait. A 403 with a VALID Retry-After is
/// temporary rate limiting (see classify_status) and becomes
/// rate_limited with the wait honoured; a bare or
/// garbage-header 403 stays permanent bad_request. Other
/// statuses ignore the header.
fn classify_status_with_retry_after(
    code: u16,
    retry_after: Option<&str>,
    now_unix: i64,
) -> Option<(&'static str, Option<Duration>)> {
    let error = classify_status(code)?;
    match code {
        429 | 503 => Some((
            error,
            retry_after.and_then(|v| parse_retry_after(v, now_unix)),
        )),
        403 => match retry_after.and_then(|v| parse_retry_after(v, now_unix)) {
            Some(wait) => Some(("rate_limited", Some(wait))),
            None => Some((error, None)),
        },
        _ => Some((error, None)),
    }
}

/// Pure classification core (unit-tested without a live
/// reqwest::Error): redirect failures are bad_response — the
/// API moved somewhere this client will not follow (other
/// host, downgrade, loop) — never a generic network_error
/// (round 5, simple item).
fn classify_error_flags(
    is_timeout: bool,
    is_redirect: bool,
    is_connect: bool,
    messages: &str,
) -> &'static str {
    if is_timeout {
        return "timeout";
    }
    if is_redirect || messages.contains("redirect") {
        return "bad_response";
    }
    if messages.contains("dns")
        || messages.contains("failed to lookup")
        || messages.contains("name resolution")
        || messages.contains("no such host")
        || messages.contains("nodename nor servname")
    {
        return "dns_error";
    }
    if messages.contains("certificate")
        || messages.contains("tls")
        || messages.contains("ssl")
        || messages.contains("handshake")
    {
        return "tls_error";
    }
    if is_connect {
        // Refused / unreachable / no route: the device is offline
        // or the host is unreachable — "offline" is honest here.
        return "offline";
    }
    "network_error"
}

/// reqwest error -> error code. Timeout/redirect/DNS/TLS are
/// distinguished from genuinely-offline connect failures where
/// reqwest exposes enough to tell; anything else is
/// network_error, never a blanket "offline". Source messages
/// are inspected only, never returned (they can contain the
/// request URL with the user's location).
fn classify_reqwest_error(err: &reqwest::Error) -> &'static str {
    let mut messages = String::new();
    // Start below the top error: its Display embeds the request URL
    // (user's city/coords), which must not influence classification.
    let mut source: Option<&(dyn std::error::Error + 'static)> = std::error::Error::source(err);
    while let Some(e) = source {
        messages.push_str(&e.to_string().to_lowercase());
        messages.push(' ');
        source = e.source();
    }
    classify_error_flags(
        err.is_timeout(),
        err.is_redirect(),
        err.is_connect(),
        &messages,
    )
}

/// Poll two futures concurrently on the current task (no extra
/// dependency, no spawn): both requests are in flight together, so
/// total wait is bounded by one REQUEST_TIMEOUT, not two.
async fn join2<A, B>(a: A, b: B) -> (A::Output, B::Output)
where
    A: std::future::Future,
    B: std::future::Future,
{
    let mut a = Box::pin(a);
    let mut b = Box::pin(b);
    let mut a_out = None;
    let mut b_out = None;
    std::future::poll_fn(|cx| {
        if a_out.is_none() {
            if let std::task::Poll::Ready(v) = a.as_mut().poll(cx) {
                a_out = Some(v);
            }
        }
        if b_out.is_none() {
            if let std::task::Poll::Ready(v) = b.as_mut().poll(cx) {
                b_out = Some(v);
            }
        }
        if a_out.is_some() && b_out.is_some() {
            std::task::Poll::Ready((a_out.take().unwrap(), b_out.take().unwrap()))
        } else {
            std::task::Poll::Pending
        }
    })
    .await
}

async fn fetch_month(
    client: &reqwest::Client,
    location: &Location,
    year: i32,
    month: u32,
    school: u32,
    method: u32,
) -> Result<ParsedCalendar, String> {
    let url = month_url(location, year, month, school, method);
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| classify_reqwest_error(&e).to_string())?;
    if let Some((code, wait)) = classify_status_with_retry_after(
        resp.status().as_u16(),
        resp.headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok()),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0),
    ) {
        // Honour the server's wait (round 5, simple item): the
        // cooldown makes later fetches fail fast without
        // touching the network until it expires.
        if let Some(wait) = wait {
            record_retry_after(location, code, wait);
        }
        return Err(code.into());
    }
    if resp
        .content_length()
        .is_some_and(|len| len > MAX_BODY_BYTES as u64)
    {
        return Err("bad_response".into());
    }
    // Stream with a running cap: a chunked body is never buffered
    // past the limit before being rejected (audit M3).
    let mut resp = resp;
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| classify_reqwest_error(&e).to_string())?
    {
        if buf.len() + chunk.len() > MAX_BODY_BYTES {
            return Err("bad_response".into());
        }
        buf.extend_from_slice(&chunk);
    }
    let body = String::from_utf8(buf).map_err(|_| "bad_response".to_string())?;
    parse_calendar(
        &body,
        year,
        month,
        method,
        school,
        expected_coords(location),
    )
}

/// `fetched_at_unix` for a freshly fetched cache (round 12):
/// a clock set before the epoch (or years off) used to stamp
/// 0 / an implausible instant, cache_days_plausible then
/// rejected the whole otherwise-valid fetch at save time.
/// When "now" is missing or outside the plausibility window
/// around the fetched days, stamp the first fetched day
/// instead — the days themselves are the honest anchor, and
/// age-vs-now is deliberately not a validity rule.
fn fetched_at_for_days(now_unix: Option<i64>, days: &BTreeMap<String, DayTimes>) -> i64 {
    let (Some(first), Some(last)) = (days.keys().next(), days.keys().next_back()) else {
        return now_unix.unwrap_or(0).max(0);
    };
    let (Some(first_ord), Some(last_ord)) = (
        crate::cache::date_key_ordinal(first),
        crate::cache::date_key_ordinal(last),
    ) else {
        return now_unix.unwrap_or(0).max(0);
    };
    match now_unix {
        Some(now)
            if now >= (first_ord - 93) * 86_400 && now <= (last_ord + 2) * 86_400 + 86_399 =>
        {
            now
        }
        _ => first_ord * 86_400,
    }
}

/// Combine the two month results into a cache (audit 16): if one
/// month fails, the successful month is returned as a PARTIAL cache
/// (`partial_error` = the failure code) instead of dropping
/// everything. A timezone disagreement between months likewise
/// degrades to the first month + partial "bad_response". Only when
/// both months fail is this an Err (the current month's code).
/// Signature stays Result<Cache, String> for lib.rs compatibility;
/// lib.rs must check cache.partial_error / is_partial(), surface it
/// and schedule a retry rather than claiming a complete sync.
fn combine_months(
    location: &Location,
    school: u32,
    method: u32,
    first: Result<ParsedCalendar, String>,
    second: Result<ParsedCalendar, String>,
) -> Result<Cache, String> {
    // Store the canonical (whitespace-normalized) identity.
    let normalized = location.normalized();
    let location = &normalized;
    let mut coords: Option<(f64, f64)> = expected_coords(location);
    let (mut days, timezone, partial_error) = match (first, second) {
        (Ok((mut days, tz, month_coords)), Ok((next_days, next_tz, next_coords))) => {
            if coords.is_none() {
                coords = month_coords.or(next_coords);
            }
            // The two months must describe the same place: meta
            // coordinates disagreeing grossly degrade to the
            // first month + partial, like a timezone mismatch,
            // instead of silently picking one.
            let coords_disagree = match (month_coords, next_coords) {
                (Some(a), Some(b)) => !coords_agree(a, b),
                _ => false,
            };
            if tz != next_tz || coords_disagree {
                (days, tz, Some("bad_response".to_string()))
            } else {
                days.extend(next_days);
                (days, tz, None)
            }
        }
        (Ok((days, tz, month_coords)), Err(code)) => {
            if coords.is_none() {
                coords = month_coords;
            }
            (days, tz, Some(code))
        }
        (Err(code), Ok((days, tz, month_coords))) => {
            if coords.is_none() {
                coords = month_coords;
            }
            (days, tz, Some(code))
        }
        (Err(code), Err(_)) => return Err(code),
    };
    if days.is_empty() || timezone.is_empty() {
        return Err("bad_response".into());
    }
    let fetched_at_unix = fetched_at_for_days(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .ok(),
        &days,
    );
    // Country identity check (round 5 items 7+12, completed
    // round 6 item 6): the stored country is verified against
    // the response timezone, AND the verified country is
    // compared with the REQUESTED one. The old check only
    // rejected when verification returned None — but a zone
    // with a mapped country always verifies to THAT country,
    // so Alexandria, United States resolving to
    // Africa/Cairo passed and was cached under a United
    // States identity with Egyptian times, and the
    // auto-correction then cemented the error. Now: a known
    // requested country that provably differs from the
    // verified country (alias/official/Arabic aware, see
    // cache::country_mismatch) rejects the whole fetch as
    // bad_response; nothing is cached under a wrong
    // identity. Correct territory combinations (Noumea,
    // French Republic) are exceptions inside
    // verified_country_for_timezone and pass. Documented
    // limits, unchanged: an unknown country alias proves
    // nothing, and a request resolved into an unmapped MWL
    // zone (Berlin, Germany -> America/Sao_Paulo) cannot be
    // distinguished from the right place by timezone alone.
    let country = match location {
        Location::City { country, .. } => {
            match verified_country_for_timezone(Some(country), &timezone) {
                Some(verified) if !country_mismatch(country, &verified) => Some(verified),
                _ => return Err("bad_response".into()),
            }
        }
        Location::Coords { .. } => verified_country_for_timezone(None, &timezone),
    };
    Ok(Cache {
        location: location.clone(),
        method,
        school,
        country,
        timezone,
        latitude: coords.map(|c| c.0),
        longitude: coords.map(|c| c.1),
        fetched_at_unix,
        days: std::mem::take(&mut days),
        partial_error,
    })
}

/// Download current + next month (in parallel) and build a
/// validated cache. One month failing yields a partial cache (see
/// combine_months), not an error. Both failing yields Err with one
/// of: "offline" | "timeout" | "dns_error" | "tls_error" |
/// "network_error" | "not_found" | "bad_request" | "rate_limited" |
/// "server_error" | "bad_response" | "invalid_location". Unknown
/// codes already fall through to the frontend's generic temporary-
/// problem message; lib.rs/JS may add specific copy per code.
pub async fn fetch_cache(
    location: &Location,
    year: i32,
    month: u32,
    school: u32,
    method: u32,
) -> Result<Cache, String> {
    let school = if school == 1 { 1 } else { 0 };
    let method = if valid_method(method) {
        method
    } else {
        DEFAULT_METHOD
    };
    location.validate()?;
    // valid_year_month caps the year at 2099: December 2100
    // would fetch January 2101, whose date keys are rejected
    // by construction — a guaranteed partial forever (round 5,
    // simple item). December 2099 -> January 2100 stays valid.
    if !valid_year_month(year, month) {
        return Err("invalid_location".into());
    }
    // Server-imposed Retry-After cooldown: fail fast with the
    // stored code, no network traffic, until it expires.
    if let Some(code) = active_cooldown(location) {
        return Err(code.into());
    }
    let client = client()?;
    let (next_year, next_month) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    let (first, second) = join2(
        fetch_month(&client, location, year, month, school, method),
        fetch_month(&client, location, next_year, next_month, school, method),
    )
    .await;
    combine_months(location, school, method, first, second)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_month() -> String {
        let mut entries = String::new();
        for d in 1..=31 {
            if d > 1 {
                entries.push(',');
            }
            entries.push_str(&format!(
                r#"{{"timings":{{"Fajr":"05:15 (EET)","Sunrise":"06:48 (EET)","Dhuhr":"11:54 (EET)","Asr":"14:41 (EET)","Maghrib":"16:59 (EET)","Isha":"18:23 (EET)"}},"date":{{"gregorian":{{"date":"{d:02}-12-2026"}}}},"meta":{{"timezone":"Africa/Cairo","method":{{"id":5}}}}}}"#
            ));
        }
        format!(r#"{{"code":200,"status":"OK","data":[{entries}]}}"#)
    }

    #[test]
    fn parses_calendar_and_strips_timezone_suffixes() {
        let (days, tz, _) = parse_calendar(&sample_month(), 2026, 12, 5, 0, None).unwrap();
        assert_eq!(tz, "Africa/Cairo");
        assert_eq!(days.len(), 31);
        let day = &days["2026-12-22"];
        assert_eq!(day.fajr, "05:15");
        assert_eq!(day.isha, "18:23");
    }

    #[test]
    fn placeholder_meta_coords_are_absent_not_a_position() {
        // Live-verified 23 Dec 2026: calendarByCity returns
        // 8.8888888/7.7777777 for Benha, Alexandria and Cairo
        // alike. The days are real; the coordinates are not,
        // and must never reach the local engine.
        let body = sample_month().replace(
            r#""meta":{"timezone":"Africa/Cairo","method":{"id":5}}"#,
            r#""meta":{"timezone":"Africa/Cairo","method":{"id":5},"latitude":8.8888888,"longitude":7.7777777}"#,
        );
        let (days, tz, coords) = parse_calendar(&body, 2026, 12, 5, 0, None).unwrap();
        assert_eq!(tz, "Africa/Cairo");
        assert_eq!(days["2026-12-22"].fajr, "05:15");
        assert_eq!(coords, None);
    }

    #[test]
    fn meta_coords_must_agree_across_month() {
        // One entry's meta coordinates glitching to another
        // city rejects the month instead of pinning the engine
        // there (audit round 4, simple item).
        let mut body = sample_month();
        body = body.replacen(
            r#""meta":{"timezone":"Africa/Cairo","method":{"id":5}}"#,
            r#""meta":{"timezone":"Africa/Cairo","method":{"id":5},"latitude":30.4668,"longitude":31.1848}"#,
            1,
        );
        body = body.replacen(
            r#""meta":{"timezone":"Africa/Cairo","method":{"id":5}}"#,
            r#""meta":{"timezone":"Africa/Cairo","method":{"id":5},"latitude":51.5,"longitude":-0.12}"#,
            1,
        );
        assert!(parse_calendar(&body, 2026, 12, 5, 0, None).is_err());
        // Consistent coords (with rounding jitter) parse and win.
        let mut body = sample_month();
        body = body.replacen(
            r#""meta":{"timezone":"Africa/Cairo","method":{"id":5}}"#,
            r#""meta":{"timezone":"Africa/Cairo","method":{"id":5},"latitude":30.4668,"longitude":31.1848}"#,
            1,
        );
        body = body.replacen(
            r#""meta":{"timezone":"Africa/Cairo","method":{"id":5}}"#,
            r#""meta":{"timezone":"Africa/Cairo","method":{"id":5},"latitude":30.47,"longitude":31.19}"#,
            1,
        );
        let (_, _, coords) = parse_calendar(&body, 2026, 12, 5, 0, None).unwrap();
        assert_eq!(coords, Some((30.4668, 31.1848)));
    }

    #[test]
    fn user_agent_carries_crate_version_and_url_normalizes_city() {
        assert!(user_agent().starts_with("Meeqat/"));
        assert!(user_agent().contains(env!("CARGO_PKG_VERSION")));
        assert!(!user_agent().contains("0.1 ("));
        let city = Location::City {
            city: "  New   York ".into(),
            country: " United   States ".into(),
        };
        let url = month_url(&city, 2026, 12, 0, 2);
        assert!(url.contains("city=New%20York"), "{url}");
        assert!(url.contains("country=United%20States"), "{url}");
    }

    #[test]
    fn rejects_error_code_and_garbage() {
        assert!(parse_calendar(r#"{"code":404,"data":[]}"#, 2026, 12, 5, 0, None).is_err());
        assert!(parse_calendar("not json", 2026, 12, 5, 0, None).is_err());
        assert!(parse_calendar(r#"{"code":200,"data":[]}"#, 2026, 12, 5, 0, None).is_err());
        // Truncated month and wrong month are rejected.
        assert!(parse_calendar(&sample_month(), 2026, 11, 5, 0, None).is_err());
    }

    #[test]
    fn urls_are_https_method5_and_encoded() {
        let city = Location::City {
            city: "Benha City".into(),
            country: "Egypt".into(),
        };
        let url = month_url(&city, 2026, 12, 0, 5);
        assert!(url.starts_with("https://api.aladhan.com/v1/calendarByCity/2026/12?"));
        assert!(url.contains("city=Benha%20City"));
        assert!(url.ends_with("method=5&school=0"));
        assert!(month_url(&city, 2026, 12, 1, 4).ends_with("method=4&school=1"));
        // Junk school normalizes to standard.
        assert!(month_url(&city, 2026, 12, 9, 99).ends_with("method=5&school=0"));
        let coords = Location::Coords {
            latitude: 30.46,
            longitude: 31.18,
        };
        assert!(month_url(&coords, 2026, 12, 0, 5).contains("/v1/calendar/2026/12?latitude=30.46"));
    }

    fn month_with(
        year: i32,
        month: u32,
        tz: &str,
        method: u32,
        timings: (&str, &str, &str, &str, &str, &str),
    ) -> String {
        let mut entries = String::new();
        for d in 1..=days_in_month(year, month) {
            if d > 1 {
                entries.push(',');
            }
            entries.push_str(&format!(
                r#"{{"timings":{{"Fajr":"{}","Sunrise":"{}","Dhuhr":"{}","Asr":"{}","Maghrib":"{}","Isha":"{}"}},"date":{{"gregorian":{{"date":"{d:02}-{month:02}-{year}"}}}},"meta":{{"timezone":"{tz}","method":{{"id":{method}}}}}}}"#,
                timings.0, timings.1, timings.2, timings.3, timings.4, timings.5
            ));
        }
        format!(r#"{{"code":200,"status":"OK","data":[{entries}]}}"#)
    }

    #[test]
    fn parses_high_latitude_month_crossing_midnight() {
        // Reykjavik in June: Maghrib/Isha after midnight (audit 4).
        // The whole month must parse, not fail as bad_response.
        let body = month_with(
            2026,
            6,
            "Atlantic/Reykjavik",
            3,
            ("02:06", "02:55", "13:30", "18:10", "00:04", "00:53"),
        );
        let (days, tz, _) = parse_calendar(&body, 2026, 6, 3, 0, None).unwrap();
        assert_eq!(tz, "Atlantic/Reykjavik");
        assert_eq!(days.len(), 30);
        assert_eq!(days["2026-06-21"].maghrib, "00:04");
        assert_eq!(days["2026-06-21"].isha, "00:53");
        // A genuinely corrupt day in the same shape still fails.
        let corrupt = month_with(
            2026,
            6,
            "Atlantic/Reykjavik",
            3,
            ("02:06", "02:55", "13:30", "11:00", "00:04", "00:53"),
        );
        assert!(parse_calendar(&corrupt, 2026, 6, 3, 0, None).is_err());
    }

    #[test]
    fn parses_fairbanks_month_interval_isha_span_over_24h() {
        // Audit round 3, critical 3: Fairbanks 21 June interval
        // Isha spans exactly 1440 (method 4) / 1443 (method 8)
        // Fajr->Isha. The old Rust validator rejected every such
        // day, so the whole month failed as bad_response and sync
        // never completed; JS dayMinutes accepts them.
        for (method, fajr) in [(4, "02:18"), (8, "02:15")] {
            let body = month_with(
                2026,
                6,
                "America/Anchorage",
                method,
                (fajr, "02:58", "13:53", "18:48", "00:48", "02:18"),
            );
            let (days, tz, _) = parse_calendar(&body, 2026, 6, method, 0, None).unwrap();
            assert_eq!(tz, "America/Anchorage");
            assert_eq!(days.len(), 30);
        }
        // A genuinely corrupt day in the same shape still fails
        // the whole month (Asr before Dhuhr).
        let corrupt = month_with(
            2026,
            6,
            "America/Anchorage",
            4,
            ("02:18", "02:58", "13:53", "11:00", "00:48", "02:18"),
        );
        assert!(parse_calendar(&corrupt, 2026, 6, 4, 0, None).is_err());
        // An invented timezone in meta is bad_response, not a
        // silently-shifted cache (audit round 3, item 13).
        let bad_tz = month_with(
            2026,
            6,
            "Foo/Bar",
            4,
            ("02:18", "02:58", "13:53", "18:48", "00:48", "02:18"),
        );
        assert!(parse_calendar(&bad_tz, 2026, 6, 4, 0, None).is_err());
    }

    #[test]
    fn parses_month_with_backward_offset_day_mirroring_js() {
        // The cache validator mirrors JS dayMinutes exactly,
        // including rule 3's backward bound: a day whose Asr sits
        // 54 minutes before Dhuhr (explainable by ±30 per-prayer
        // offsets) must not fail the whole month as bad_response.
        let body = month_with(
            2026,
            12,
            "Africa/Cairo",
            5,
            ("05:15", "06:48", "11:54", "11:00", "16:59", "18:23"),
        );
        let (days, tz, _) = parse_calendar(&body, 2026, 12, 5, 0, None).unwrap();
        assert_eq!(tz, "Africa/Cairo");
        assert_eq!(days.len(), 31);
        assert_eq!(days["2026-12-22"].asr, "11:00");
        // Rule 4 still guards the month: a descending staircase
        // no ordered raw day explains is bad_response, exactly as
        // JS rejects the day.
        let staircase = month_with(
            2026,
            12,
            "Africa/Cairo",
            5,
            ("12:00", "11:10", "10:20", "09:30", "20:00", "20:30"),
        );
        assert!(parse_calendar(&staircase, 2026, 12, 5, 0, None).is_err());
    }

    #[test]
    fn coords_cache_country_from_muscat_and_bahrain_timezones() {
        // Audit round 3, item 5: geolocation syncs in Oman /
        // Bahrain must record their country (Gulf method 8),
        // not country: None with an MWL fallback.
        for (tz, country) in [("Asia/Muscat", "oman"), ("Asia/Bahrain", "bahrain")] {
            let location = Location::Coords {
                latitude: 23.588,
                longitude: 58.383,
            };
            let first = parse_calendar(
                &month_with(
                    2026,
                    12,
                    tz,
                    8,
                    ("05:30", "06:50", "12:00", "15:10", "17:30", "18:50"),
                ),
                2026,
                12,
                8,
                0,
                None,
            );
            let cache = combine_months(&location, 0, 8, first, Err("offline".into())).unwrap();
            assert_eq!(cache.country.as_deref(), Some(country), "{tz}");
            assert_eq!(cache.timezone, tz);
            assert_eq!(cache.method, 8);
        }
    }

    #[test]
    fn rejects_impossible_calendar_dates() {
        assert_eq!(date_key("28-02-2026").as_deref(), Some("2026-02-28"));
        assert_eq!(date_key("31-02-2026"), None);
        assert_eq!(date_key("29-02-2026"), None);
        assert_eq!(date_key("29-02-2028").as_deref(), Some("2028-02-29"));
    }

    #[test]
    fn status_classification_is_honest() {
        assert_eq!(classify_status(200), None);
        assert_eq!(classify_status(404), Some("not_found"));
        assert_eq!(classify_status(429), Some("rate_limited"));
        assert_eq!(classify_status(400), Some("bad_request"));
        assert_eq!(classify_status(408), Some("timeout"));
        assert_eq!(classify_status(503), Some("server_error"));
        assert_eq!(classify_status(301), Some("bad_response"));
    }

    #[test]
    fn second_month_failure_keeps_first_as_partial() {
        let location = Location::City {
            city: "Benha".into(),
            country: "Egypt".into(),
        };
        let first = parse_calendar(&sample_month(), 2026, 12, 5, 0, None);
        let cache = combine_months(&location, 0, 5, first, Err("rate_limited".into())).unwrap();
        assert_eq!(cache.days.len(), 31);
        assert!(cache.is_partial());
        assert_eq!(cache.partial_error.as_deref(), Some("rate_limited"));
        assert_eq!(cache.timezone, "Africa/Cairo");
    }

    #[test]
    fn first_month_failure_keeps_second_and_both_fail_is_error() {
        let location = Location::City {
            city: "Benha".into(),
            country: "Egypt".into(),
        };
        let second = parse_calendar(&sample_month(), 2026, 12, 5, 0, None);
        let cache = combine_months(&location, 0, 5, Err("timeout".into()), second).unwrap();
        assert_eq!(cache.days.len(), 31);
        assert_eq!(cache.partial_error.as_deref(), Some("timeout"));
        let err = combine_months(
            &location,
            0,
            5,
            Err("offline".into()),
            Err("rate_limited".into()),
        )
        .unwrap_err();
        assert_eq!(err, "offline");
    }

    #[test]
    fn timezone_mismatch_degrades_to_partial_first_month() {
        let location = Location::City {
            city: "Benha".into(),
            country: "Egypt".into(),
        };
        let first = parse_calendar(&sample_month(), 2026, 12, 5, 0, None);
        let jan = month_with(
            2027,
            1,
            "Africa/Tripoli",
            5,
            ("05:15", "06:48", "11:54", "14:41", "16:59", "18:23"),
        );
        let second = parse_calendar(&jan, 2027, 1, 5, 0, None);
        let cache = combine_months(&location, 0, 5, first, second).unwrap();
        assert_eq!(cache.days.len(), 31);
        assert_eq!(cache.timezone, "Africa/Cairo");
        assert_eq!(cache.partial_error.as_deref(), Some("bad_response"));
    }
    #[test]
    fn round21_expected_coords_arabic_benha_identity() {
        // Round 21, simple item 1: a search for «بنها/مصر»
        // is the Benha default, so its meta coordinates are
        // checked against Benha's known position exactly
        // like Benha/Egypt — a response describing another
        // Egyptian place must not cache under this identity.
        let arabic = Location::City {
            city: "بنها".into(),
            country: "مصر".into(),
        };
        assert_eq!(expected_coords(&arabic), Some((30.4668, 31.1848)));
        // The English identity keeps its expected coords,
        // and an unrelated city still has none.
        let english = Location::City {
            city: "Benha".into(),
            country: "Egypt".into(),
        };
        assert_eq!(expected_coords(&english), Some((30.4668, 31.1848)));
        let other = Location::City {
            city: "Cairo".into(),
            country: "Egypt".into(),
        };
        assert_eq!(expected_coords(&other), None);
    }

    #[test]
    fn round22_expected_coords_display_identical_benha_forms() {
        // Round 22, simple item 1: a search spelled with a
        // display-identical Benha form (ZWJ/ZWNJ suffix,
        // diacritic, tatweel) is still the Benha default,
        // so its meta coordinates are checked against
        // Benha's known position exactly like the plain
        // forms — no unchecked fetch under Benha's label.
        for (city, country) in [
            ("بنها\u{200d}", "مصر"),
            ("بنها\u{200c}", "مصر"),
            ("ب\u{064e}نها", "مصر"),
            ("بنه\u{0640}ا", "مصر"),
            ("Benha\u{200d}", "Egypt"),
            ("بنها", "مصر\u{200d}"),
        ] {
            let loc = Location::City {
                city: city.into(),
                country: country.into(),
            };
            assert_eq!(expected_coords(&loc), Some((30.4668, 31.1848)), "{city:?}");
        }
        // A different city, and Benha under a different
        // country, still have no expected coordinates.
        for (city, country) in [("Cairo\u{200d}", "Egypt"), ("بنها", "السعودية")] {
            let loc = Location::City {
                city: city.into(),
                country: country.into(),
            };
            assert_eq!(expected_coords(&loc), None, "{city:?}/{country:?}");
        }
    }

    #[test]
    fn round30_expected_coords_conjoiner_filler_benha_forms() {
        // Round 30, simple item 5: the six conjoiner/filler
        // points JS trims from label edges since round 29
        // (U+2D7F, U+1107F, U+11A47, U+11A99, U+11F42,
        // U+16FE4) now strip in `is_benha_identity` too, so
        // a search spelled with one of them — city suffix,
        // internal, country suffix or Latin — gets Benha's
        // expected-coordinates check instead of none. (This
        // test lives here because `expected_coords` is
        // private to this module; no production code in
        // this file changed for round 30.)
        for code in [0x2d7f, 0x1107f, 0x11a47, 0x11a99, 0x11f42, 0x16fe4] {
            let mark = char::from_u32(code).unwrap();
            for (city, country) in [
                (format!("بنها{mark}"), "مصر".to_string()),
                (format!("بنه{mark}ا"), "مصر".to_string()),
                ("بنها".to_string(), format!("مصر{mark}")),
                (format!("Benha{mark}"), "Egypt".to_string()),
            ] {
                let loc = Location::City { city, country };
                assert_eq!(expected_coords(&loc), Some((30.4668, 31.1848)), "{loc:?}");
            }
        }
        // Accepted limits keep no expected coordinates:
        // بنهى/بنهي and the Cyrillic homoglyph are not
        // Benha identity.
        for (city, country) in [
            ("بنهى", "مصر"),
            ("بنهي", "مصر"),
            ("B\u{0435}nh\u{0430}", "Egypt"),
        ] {
            let loc = Location::City {
                city: city.into(),
                country: country.into(),
            };
            assert_eq!(expected_coords(&loc), None, "{city:?}/{country:?}");
        }
    }

    #[test]
    fn round31_expected_coords_egyptian_hieroglyph_blank_benha_forms() {
        // Round 31, simple item 1: the Egyptian hieroglyph
        // blanks U+13441 FULL BLANK and U+13442 HALF BLANK
        // JS trims from label edges since round 30 now
        // strip in `is_benha_identity` too, so a search
        // spelled with one of them — city prefix/suffix,
        // internal, country suffix or Latin prefix — gets
        // Benha's expected-coordinates check instead of
        // none. (This test lives here because
        // `expected_coords` is private to this module; no
        // production code in this file changed for round
        // 31.)
        for code in [0x13441, 0x13442] {
            let mark = char::from_u32(code).unwrap();
            for (city, country) in [
                (format!("{mark}بنها"), "مصر".to_string()),
                (format!("بنها{mark}"), "مصر".to_string()),
                (format!("بنه{mark}ا"), "مصر".to_string()),
                ("بنها".to_string(), format!("مصر{mark}")),
                (format!("{mark}Benha"), "Egypt".to_string()),
            ] {
                let loc = Location::City { city, country };
                assert_eq!(expected_coords(&loc), Some((30.4668, 31.1848)), "{loc:?}");
            }
        }
        // Accepted limits keep no expected coordinates:
        // بنهى/بنهي and the Cyrillic homoglyph are not
        // Benha identity.
        for (city, country) in [
            ("بنهى", "مصر"),
            ("بنهي", "مصر"),
            ("B\u{0435}nh\u{0430}", "Egypt"),
        ] {
            let loc = Location::City {
                city: city.into(),
                country: country.into(),
            };
            assert_eq!(expected_coords(&loc), None, "{city:?}/{country:?}");
        }
    }

    #[test]
    fn meta_coords_compared_to_requested_location_and_school_verified() {
        // Meta describing Benha, requested Benha: accepted.
        let mut body = sample_month();
        body = body.replace(
            r#""meta":{"timezone":"Africa/Cairo","method":{"id":5}}"#,
            r#""meta":{"timezone":"Africa/Cairo","method":{"id":5},"latitude":30.4668,"longitude":31.1848,"school":"STANDARD"}"#,
        );
        assert!(parse_calendar(&body, 2026, 12, 5, 0, Some((30.4668, 31.1848))).is_ok());
        // Same response requested for Berlin: gross mismatch is
        // rejected, never cached under Berlin's identity.
        assert!(parse_calendar(&body, 2026, 12, 5, 0, Some((52.52, 13.405))).is_err());
        // Within ~0.1 degree of jitter: accepted.
        assert!(parse_calendar(&body, 2026, 12, 5, 0, Some((30.53, 31.25))).is_ok());
        // School mismatch (meta STANDARD, requested Hanafi) and
        // an unverifiable school value both reject the month.
        assert!(parse_calendar(&body, 2026, 12, 5, 1, None).is_err());
        let hanafi = body.replace(r#""school":"STANDARD""#, r#""school":"HANAFI""#);
        assert!(parse_calendar(&hanafi, 2026, 12, 5, 1, None).is_ok());
        assert!(parse_calendar(&hanafi, 2026, 12, 5, 0, None).is_err());
        let numeric = body.replace(r#""school":"STANDARD""#, r#""school":1"#);
        assert!(parse_calendar(&numeric, 2026, 12, 5, 1, None).is_ok());
        let junk = body.replace(r#""school":"STANDARD""#, r#""school":"WHATEVER""#);
        assert!(parse_calendar(&junk, 2026, 12, 5, 0, None).is_err());
        // No school in meta: accepted (nothing to verify).
        assert!(parse_calendar(&sample_month(), 2026, 12, 5, 1, None).is_ok());
        // One-sided meta coordinates are a broken response.
        let one_sided = sample_month().replacen(
            r#""meta":{"timezone":"Africa/Cairo","method":{"id":5}}"#,
            r#""meta":{"timezone":"Africa/Cairo","method":{"id":5},"latitude":30.4668}"#,
            1,
        );
        assert!(parse_calendar(&one_sided, 2026, 12, 5, 0, None).is_err());
        // Longitude wrap: 179.95 vs -179.95 is 0.1 apart.
        assert!(longitude_diff(179.95, -179.95).abs() <= 0.1 + 1e-9);
    }

    #[test]
    fn combine_rejects_city_resolved_to_another_country() {
        // Cambridge, United States resolving to Europe/London
        // (item 12): rejected, not cached as Cambridge US.
        let location = Location::City {
            city: "Cambridge".into(),
            country: "United States".into(),
        };
        let london = month_with(
            2026,
            12,
            "Europe/London",
            2,
            ("06:00", "08:00", "12:00", "14:00", "16:00", "18:00"),
        );
        let first = parse_calendar(&london, 2026, 12, 2, 0, None);
        assert_eq!(
            combine_months(&location, 0, 2, first, Err("offline".into())).unwrap_err(),
            "bad_response"
        );
        // Berlin, Egypt resolving to Europe/Berlin: rejected.
        let location = Location::City {
            city: "Berlin".into(),
            country: "Egypt".into(),
        };
        let berlin = month_with(
            2026,
            12,
            "Europe/Berlin",
            5,
            ("06:00", "08:00", "12:00", "14:00", "16:00", "18:00"),
        );
        let first = parse_calendar(&berlin, 2026, 12, 5, 0, None);
        assert!(combine_months(&location, 0, 5, first, Err("offline".into())).is_err());
        // Correct combinations pass: Berlin/Germany (MWL country
        // kept), Noumea/France (territory exception).
        for (city, country, tz, method) in [
            ("Berlin", "Germany", "Europe/Berlin", 3),
            ("Noumea", "France", "Pacific/Noumea", 12),
        ] {
            let location = Location::City {
                city: city.into(),
                country: country.into(),
            };
            let body = month_with(
                2026,
                12,
                tz,
                method,
                ("05:00", "06:30", "12:00", "15:00", "18:00", "19:30"),
            );
            let first = parse_calendar(&body, 2026, 12, method, 0, None);
            let cache = combine_months(&location, 0, method, first, Err("offline".into()))
                .unwrap_or_else(|e| panic!("{city}/{country}: {e}"));
            assert_eq!(cache.country.as_deref(), Some(country), "{city}");
        }
    }

    #[test]
    fn retry_after_parsed_capped_and_cooldown_honoured() {
        let now = 1_800_000_000;
        assert_eq!(
            parse_retry_after("120", now),
            Some(Duration::from_secs(120))
        );
        assert_eq!(parse_retry_after("999999", now), Some(MAX_RETRY_AFTER));
        assert_eq!(parse_retry_after("junk", now), None);
        assert_eq!(parse_retry_after("-5", now), None);
        // HTTP-date 90 seconds after `now` (2027-01-15T08:01:30Z
        // is now+90 for 1_800_000_000 = 2027-01-15T08:00:00Z).
        assert_eq!(
            parse_retry_after("Fri, 15 Jan 2027 08:01:30 GMT", now),
            Some(Duration::from_secs(90))
        );
        assert_eq!(
            parse_retry_after("Fri, 15 Jan 2027 07:00:00 GMT", now),
            Some(Duration::ZERO)
        );
        // Only 429/503 carry the wait into classification.
        assert_eq!(
            classify_status_with_retry_after(429, Some("300"), now),
            Some(("rate_limited", Some(Duration::from_secs(300))))
        );
        assert_eq!(
            classify_status_with_retry_after(503, Some("300"), now),
            Some(("server_error", Some(Duration::from_secs(300))))
        );
        assert_eq!(
            classify_status_with_retry_after(404, Some("300"), now),
            Some(("not_found", None))
        );
        // Cooldown: active until expiry, never shortened,
        // and PER LOCATION (round 12): another place is free.
        let t0 = std::time::Instant::now();
        let mut cooldown = RetryCooldown::new();
        assert_eq!(cooldown.active("city:benha|egypt", t0), None);
        cooldown.record(
            "city:benha|egypt",
            t0,
            "rate_limited",
            Duration::from_secs(600),
        );
        cooldown.record(
            "city:benha|egypt",
            t0,
            "rate_limited",
            Duration::from_secs(60),
        );
        let (code, remaining) = cooldown
            .active("city:benha|egypt", t0 + Duration::from_secs(60))
            .unwrap();
        assert_eq!(code, "rate_limited");
        assert_eq!(remaining, Duration::from_secs(540));
        assert_eq!(
            cooldown.active("city:benha|egypt", t0 + Duration::from_secs(601)),
            None
        );
        assert_eq!(cooldown.active("city:cairo|egypt", t0), None);
        // Key identity: case/whitespace fold, GPS jitter rounds.
        assert_eq!(
            cooldown_key(&Location::City {
                city: " Benha ".into(),
                country: "EGYPT".into()
            }),
            "city:benha|egypt"
        );
        assert_eq!(
            cooldown_key(&Location::Coords {
                latitude: 30.46681,
                longitude: 31.18479
            }),
            cooldown_key(&Location::Coords {
                latitude: 30.46674,
                longitude: 31.18484
            })
        );
    }

    #[test]
    fn redirect_and_client_build_failure_and_year_bounds() {
        // Redirect failures are bad_response, not network_error.
        assert_eq!(classify_error_flags(false, true, false, ""), "bad_response");
        assert_eq!(
            classify_error_flags(false, false, false, "error following redirect"),
            "bad_response"
        );
        assert_eq!(classify_error_flags(true, true, false, ""), "timeout");
        assert_eq!(classify_error_flags(false, false, true, ""), "offline");
        // A failed client build is retried, not cached forever.
        let slot: std::sync::Mutex<Option<u32>> = std::sync::Mutex::new(None);
        let mut attempts = 0;
        let first: Result<u32, &str> = get_or_build(&slot, || {
            attempts += 1;
            Err("tls")
        });
        assert_eq!(first, Err("tls"));
        let second: Result<u32, &str> = get_or_build(&slot, || {
            attempts += 1;
            Ok(7)
        });
        assert_eq!(second, Ok(7));
        // Success IS cached: no third build.
        let third: Result<u32, &str> = get_or_build(&slot, || {
            attempts += 1;
            Ok(9)
        });
        assert_eq!(third, Ok(7));
        assert_eq!(attempts, 2);
        // Year bounds: 2100 would fetch January 2101 (rejected
        // date keys) and is refused up front; Dec 2099 is fine.
        assert!(valid_year_month(2099, 12));
        assert!(!valid_year_month(2100, 1));
        assert!(!valid_year_month(2100, 12));
    }

    #[test]
    fn combine_rejects_mapped_country_mismatch_round6() {
        // Item 6: Alexandria, United States resolving to
        // Africa/Cairo must be rejected, never cached under
        // a United States identity with Egyptian times.
        let cairo = |method| {
            parse_calendar(
                &month_with(
                    2026,
                    12,
                    "Africa/Cairo",
                    method,
                    ("05:15", "06:48", "11:54", "14:41", "16:59", "18:23"),
                ),
                2026,
                12,
                method,
                0,
                None,
            )
        };
        for country in ["United States", "Germany", "Saudi Arabia", "France"] {
            let location = Location::City {
                city: "Alexandria".into(),
                country: country.into(),
            };
            assert_eq!(
                combine_months(&location, 0, 5, cairo(5), Err("offline".into())).unwrap_err(),
                "bad_response",
                "{country}"
            );
        }
        // The true identity passes in short, official and
        // Arabic country forms.
        for country in [
            "Egypt",
            "Arab Republic of Egypt",
            "مصر",
            "جمهورية مصر العربية",
        ] {
            let location = Location::City {
                city: "Alexandria".into(),
                country: country.into(),
            };
            let cache = combine_months(&location, 0, 5, cairo(5), Err("offline".into()))
                .unwrap_or_else(|e| panic!("{country}: {e}"));
            assert_eq!(cache.timezone, "Africa/Cairo");
        }
        // Territory long names pass (Noumea, French Republic).
        let location = Location::City {
            city: "Noumea".into(),
            country: "French Republic".into(),
        };
        let body = month_with(
            2026,
            12,
            "Pacific/Noumea",
            12,
            ("05:00", "06:30", "12:00", "15:00", "18:00", "19:30"),
        );
        let first = parse_calendar(&body, 2026, 12, 12, 0, None);
        assert!(combine_months(&location, 0, 12, first, Err("offline".into())).is_ok());
        // Honolulu: United States passes, Egypt is rejected.
        let honolulu = |method| {
            parse_calendar(
                &month_with(
                    2026,
                    12,
                    "Pacific/Honolulu",
                    method,
                    ("06:00", "07:00", "12:00", "15:00", "18:00", "19:30"),
                ),
                2026,
                12,
                method,
                0,
                None,
            )
        };
        let location = Location::City {
            city: "Honolulu".into(),
            country: "United States".into(),
        };
        let cache = combine_months(&location, 0, 2, honolulu(2), Err("offline".into())).unwrap();
        assert_eq!(cache.country.as_deref(), Some("United States"));
        let location = Location::City {
            city: "Honolulu".into(),
            country: "Egypt".into(),
        };
        assert!(combine_months(&location, 0, 5, honolulu(5), Err("offline".into())).is_err());
        // Documented limits stay accepted: unknown alias, and
        // MWL-zone ambiguity (Berlin, Germany resolved to an
        // unmapped MWL zone is indistinguishable by zone).
        let location = Location::City {
            city: "Alexandria".into(),
            country: "Égypte".into(),
        };
        assert!(combine_months(&location, 0, 5, cairo(5), Err("offline".into())).is_ok());
        let location = Location::City {
            city: "Berlin".into(),
            country: "Germany".into(),
        };
        let body = month_with(
            2026,
            12,
            "America/Sao_Paulo",
            3,
            ("05:00", "06:30", "12:00", "15:00", "18:00", "19:30"),
        );
        let first = parse_calendar(&body, 2026, 12, 3, 0, None);
        assert!(combine_months(&location, 0, 3, first, Err("offline".into())).is_ok());
    }

    #[test]
    fn combine_accepts_us_territory_city_search_round8() {
        // Round 8, medium item 3: «Hagatna, Guam» and
        // «San Juan, Puerto Rico» used to fail whole as
        // bad_response — the resolved zone's method was
        // ISNA (2) but the territory name fell through to
        // MWL (3), so verified_country_for_timezone
        // returned None and combine_months rejected a
        // correct place. Both must now combine, keeping
        // the territory name as the stored country.
        for (city, country, tz) in [
            ("Hagatna", "Guam", "Pacific/Guam"),
            ("San Juan", "Puerto Rico", "America/Puerto_Rico"),
        ] {
            let location = Location::City {
                city: city.into(),
                country: country.into(),
            };
            let body = month_with(
                2026,
                12,
                tz,
                2,
                ("05:30", "06:45", "12:15", "15:30", "18:00", "19:15"),
            );
            let first = parse_calendar(&body, 2026, 12, 2, 0, None);
            let cache = combine_months(&location, 0, 2, first, Err("offline".into()))
                .unwrap_or_else(|e| panic!("{city}, {country}: {e}"));
            assert_eq!(cache.timezone, tz, "{city}");
            assert_eq!(cache.country.as_deref(), Some(country), "{city}");
            assert_eq!(cache.method, 2, "{city}");
        }
    }

    #[test]
    fn retry_after_edges_and_temporary_403_round6() {
        let now = 1_800_000_000; // 2027-01-15T08:00:00Z
                                 // u64-overflow digit string saturates to the cap,
                                 // never fails open to no-wait.
        assert_eq!(
            parse_retry_after("99999999999999999999999999999", now),
            Some(MAX_RETRY_AFTER)
        );
        assert_eq!(parse_retry_after("3601", now), Some(MAX_RETRY_AFTER));
        assert_eq!(parse_retry_after("03600", now), Some(MAX_RETRY_AFTER));
        // Not delta-seconds.
        for bad in ["+120", "-5", "120.5", "", "  ", "12a", "1e3"] {
            assert_eq!(parse_retry_after(bad, now), None, "{bad:?}");
        }
        // Impossible dates are rejected, not rolled over.
        for bad in [
            "Mon, 31 Feb 2027 08:01:30 GMT",
            "Mon, 29 Feb 2027 08:01:30 GMT", // 2027 not leap
            "Fri, 15 Jan 2027 08:01:60 GMT",
            "Fri, 15 Jan 2027 24:01:30 GMT",
            "Xyz, 15 Jan 2027 08:01:30 GMT",
            "Fri 15 Jan 2027 08:01:30 GMT", // missing comma
            "Fri, 15 Foo 2027 08:01:30 GMT",
            "Fri, 15 Jan 2027 8:01:30 GMT",
        ] {
            assert_eq!(parse_retry_after(bad, now), None, "{bad}");
        }
        // Leap day in a leap year, far future capped.
        assert_eq!(
            parse_retry_after("Tue, 29 Feb 2028 08:00:00 GMT", now),
            Some(MAX_RETRY_AFTER)
        );
        assert_eq!(
            parse_retry_after("Fri, 15 Jan 9999 08:01:30 GMT", now),
            Some(MAX_RETRY_AFTER)
        );
        // Obsolete formats parse to the same instant as IMF.
        for form in [
            "Fri, 15 Jan 2027 08:01:30 GMT",
            "Friday, 15-Jan-27 08:01:30 GMT",
            "Fri Jan 15 08:01:30 2027",
        ] {
            assert_eq!(
                parse_retry_after(form, now),
                Some(Duration::from_secs(90)),
                "{form}"
            );
        }
        // asctime space-padded day; RFC 850 past date is zero.
        assert_eq!(
            parse_retry_after("Tue Jan  5 08:00:00 2027", now),
            Some(Duration::ZERO)
        );
        assert_eq!(
            parse_retry_after("Friday, 15-Jan-70 08:01:30 GMT", now),
            Some(Duration::ZERO)
        );
        // 403: valid Retry-After = temporary rate limiting;
        // bare/garbage 403 stays permanent bad_request.
        assert_eq!(
            classify_status_with_retry_after(403, Some("300"), now),
            Some(("rate_limited", Some(Duration::from_secs(300))))
        );
        assert_eq!(
            classify_status_with_retry_after(403, Some("Fri, 15 Jan 2027 08:01:30 GMT"), now),
            Some(("rate_limited", Some(Duration::from_secs(90))))
        );
        assert_eq!(
            classify_status_with_retry_after(403, None, now),
            Some(("bad_request", None))
        );
        assert_eq!(
            classify_status_with_retry_after(403, Some("junk"), now),
            Some(("bad_request", None))
        );
        // Other 4xx ignore the header entirely.
        assert_eq!(
            classify_status_with_retry_after(400, Some("300"), now),
            Some(("bad_request", None))
        );
    }

    #[test]
    fn round12_polar_longitude_tolerance_and_broken_clock_stamp() {
        // Near the pole, 2 degrees of longitude is ~4 km:
        // honest meta jitter, must agree. At the equator the
        // same gap is a different place.
        assert!(coords_agree((89.0, 10.0), (89.0, 12.0)));
        assert!(!coords_agree((0.0, 10.0), (0.0, 12.0)));
        assert!(coords_agree((30.4668, 31.1848), (30.47, 31.19)));
        assert!(!coords_agree((30.4668, 31.1848), (30.7, 31.1848)));
        // Broken clock (pre-epoch / years off): stamp anchors
        // to the fetched days so a valid cache can save.
        let mut days = BTreeMap::new();
        days.insert(
            "2026-12-01".to_string(),
            DayTimes {
                fajr: "05:15".into(),
                sunrise: "06:48".into(),
                dhuhr: "11:54".into(),
                asr: "14:41".into(),
                maghrib: "16:59".into(),
                isha: "18:23".into(),
            },
        );
        let first = crate::cache::date_key_ordinal("2026-12-01").unwrap() * 86_400;
        assert_eq!(fetched_at_for_days(None, &days), first);
        assert_eq!(fetched_at_for_days(Some(0), &days), first);
        assert_eq!(fetched_at_for_days(Some(first + 3600), &days), first + 3600);
    }
}
