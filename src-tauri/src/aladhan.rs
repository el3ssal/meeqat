//! Aladhan API client. HTTPS only, fixed host, calculation method
//! per settings (auto by country; Egypt=5 default). Responses are
//! validated day-by-day before caching; anything unexpected is an
//! error, never a guessed time. Method ids verified against
//! api.aladhan.com/v1/methods (cache::METHOD_IDS).
use crate::cache::{
    country_for_timezone, day_is_valid, normalize_time, valid_method, valid_timezone, Cache,
    DayTimes, Location,
};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::time::Duration;

pub const DEFAULT_METHOD: u32 = 5;
const HOST: &str = "https://api.aladhan.com";
const MAX_BODY_BYTES: usize = 2_000_000;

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
    match location {
        Location::City { city, country } => format!(
            "{HOST}/v1/calendarByCity/{year}/{month}?city={}&country={}&method={method}&school={school}",
            url_encode(city.trim()),
            url_encode(country.trim())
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

/// "22-12-2026" -> "2026-12-22", range-validated.
fn date_key(api_date: &str) -> Option<String> {
    let mut it = api_date.split('-');
    let (d, m, y) = (it.next()?, it.next()?, it.next()?);
    if it.next().is_some() || d.len() != 2 || m.len() != 2 || y.len() != 4 {
        return None;
    }
    let (dv, mv, yv): (u32, u32, i32) = (d.parse().ok()?, m.parse().ok()?, y.parse().ok()?);
    if !(1..=31).contains(&dv) || !(1..=12).contains(&mv) || !(2000..=2100).contains(&yv) {
        return None;
    }
    Some(format!("{y}-{m}-{d}"))
}

fn days_in_month(year: i32, month: u32) -> usize {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        _ => 0,
    }
}

pub type ParsedCalendar = (BTreeMap<String, DayTimes>, String, Option<(f64, f64)>);

/// Parse + fully validate one month: exact day count for the requested
/// month, every date inside it, no duplicates, requested method, one timezone.
/// Returns (days, timezone). A truncated/short month never replaces cache.
pub fn parse_calendar(
    body: &str,
    year: i32,
    month: u32,
    method: u32,
) -> Result<ParsedCalendar, String> {
    let resp: ApiResponse = serde_json::from_str(body).map_err(|_| "bad_response".to_string())?;
    if resp.code != 200 || resp.data.len() != days_in_month(year, month) {
        return Err("bad_response".into());
    }
    let mut days = BTreeMap::new();
    let mut timezone = String::new();
    let mut coords: Option<(f64, f64)> = None;
    for entry in resp.data {
        if coords.is_none() {
            if let (Some(lat), Some(lng)) = (entry.meta.latitude, entry.meta.longitude) {
                if (-90.0..=90.0).contains(&lat) && (-180.0..=180.0).contains(&lng) {
                    coords = Some((lat, lng));
                }
            }
        }
        if entry.meta.method.id != method || !valid_timezone(&entry.meta.timezone) {
            return Err("bad_response".into());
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

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(20))
        .user_agent("Meeqat/0.1 (prayer widget)")
        .build()
        .map_err(|_| "offline".to_string())
}

/// Download current + next month and build a validated cache.
/// Err("offline") for network failures, Err("not_found") for HTTP 4xx,
/// Err("bad_response") for anything unparseable/invalid.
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
    if !(1..=12).contains(&month) || !(2000..=2100).contains(&year) {
        return Err("invalid_location".into());
    }
    let client = client()?;
    let (next_year, next_month) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    let mut days = BTreeMap::new();
    let mut timezone = String::new();
    let mut coords: Option<(f64, f64)> = match location {
        Location::Coords {
            latitude,
            longitude,
        } => Some((*latitude, *longitude)),
        Location::City { city, country }
            if city.eq_ignore_ascii_case("Benha") && country.eq_ignore_ascii_case("Egypt") =>
        {
            Some((30.4668, 31.1848))
        }
        _ => None,
    };
    for (y, m) in [(year, month), (next_year, next_month)] {
        let url = month_url(location, y, m, school, method);
        let resp = client
            .get(&url)
            .send()
            .await
            .map_err(|_| "offline".to_string())?;
        let status = resp.status();
        if status.is_client_error() {
            return Err("not_found".into());
        }
        if !status.is_success() {
            return Err("server_error".into());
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
        while let Some(chunk) = resp.chunk().await.map_err(|_| "offline".to_string())? {
            if buf.len() + chunk.len() > MAX_BODY_BYTES {
                return Err("bad_response".into());
            }
            buf.extend_from_slice(&chunk);
        }
        let body = String::from_utf8(buf).map_err(|_| "bad_response".to_string())?;
        let (month_days, month_tz, month_coords) = parse_calendar(&body, y, m, method)?;
        if coords.is_none() {
            coords = month_coords;
        }
        if timezone.is_empty() {
            timezone = month_tz;
        } else if timezone != month_tz {
            return Err("bad_response".into());
        }
        days.extend(month_days);
    }
    if days.is_empty() {
        return Err("bad_response".into());
    }
    let fetched_at_unix = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let country = match location {
        Location::City { country, .. } => Some(country.clone()),
        Location::Coords { .. } => country_for_timezone(&timezone).map(|c| c.to_string()),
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
        days,
    })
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
        let (days, tz, _) = parse_calendar(&sample_month(), 2026, 12, 5).unwrap();
        assert_eq!(tz, "Africa/Cairo");
        assert_eq!(days.len(), 31);
        let day = &days["2026-12-22"];
        assert_eq!(day.fajr, "05:15");
        assert_eq!(day.isha, "18:23");
    }

    #[test]
    fn rejects_error_code_and_garbage() {
        assert!(parse_calendar(r#"{"code":404,"data":[]}"#, 2026, 12, 5).is_err());
        assert!(parse_calendar("not json", 2026, 12, 5).is_err());
        assert!(parse_calendar(r#"{"code":200,"data":[]}"#, 2026, 12, 5).is_err());
        // Truncated month and wrong month are rejected.
        assert!(parse_calendar(&sample_month(), 2026, 11, 5).is_err());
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
}
