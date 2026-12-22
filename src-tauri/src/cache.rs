//! Cache + settings persistence in the app data dir.
//! Writes are atomic (write temp file in same dir, fsync, rename).
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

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

impl Location {
    pub fn label(&self) -> String {
        match self {
            Location::City { city, country }
                if city.eq_ignore_ascii_case("Benha")
                    && country.eq_ignore_ascii_case("Egypt") =>
            {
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
                    let t = s.trim();
                    !t.is_empty() && t.chars().count() <= 80
                };
                if ok(city) && ok(country) {
                    Ok(())
                } else {
                    Err("invalid_location".into())
                }
            }
            Location::Coords { latitude, longitude } => {
                if (-90.0..=90.0).contains(latitude) && (-180.0..=180.0).contains(longitude) {
                    Ok(())
                } else {
                    Err("invalid_location".into())
                }
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Cache {
    pub location: Location,
    pub method: u32,
    /// IANA timezone of the location (prayer times are location-local).
    #[serde(default)]
    pub timezone: String,
    pub fetched_at_unix: i64,
    /// "YYYY-MM-DD" -> times (24h "HH:MM")
    pub days: BTreeMap<String, DayTimes>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Settings {
    pub form: String,
    pub scale: f64,
}

impl Default for Settings {
    fn default() -> Self {
        Self { form: "wide".into(), scale: 1.0 }
    }
}

/// "05:15" or Aladhan's "05:15 (EET)" -> minutes since midnight.
pub fn parse_time_to_minutes(s: &str) -> Option<u32> {
    let head = s.trim().split_whitespace().next()?;
    let (h, m) = head.split_once(':')?;
    if h.len() > 2 || m.len() != 2 {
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

pub fn day_is_valid(day: &DayTimes) -> bool {
    let seq = [&day.fajr, &day.sunrise, &day.dhuhr, &day.asr, &day.maghrib, &day.isha];
    let mut prev: Option<u32> = None;
    for t in seq {
        match parse_time_to_minutes(t) {
            Some(v) if prev.is_none_or(|p| v > p) => prev = Some(v),
            _ => return false,
        }
    }
    true
}

pub fn cache_is_valid(cache: &Cache) -> bool {
    cache.method == 5
        && cache.location.validate().is_ok()
        && !cache.days.is_empty()
        && cache.days.iter().all(|(k, v)| valid_date_key(k) && day_is_valid(v))
}

pub fn valid_date_key(k: &str) -> bool {
    let parts: Vec<&str> = k.split('-').collect();
    if parts.len() != 3 || parts[0].len() != 4 || parts[1].len() != 2 || parts[2].len() != 2 {
        return false;
    }
    let (y, m, d) = (
        parts[0].parse::<i32>(),
        parts[1].parse::<u32>(),
        parts[2].parse::<u32>(),
    );
    matches!((y, m, d), (Ok(2000..=2100), Ok(1..=12), Ok(1..=31)))
}

fn atomic_write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    // Unique tmp name: concurrent writers must not interleave.
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = path.with_extension(format!("tmp-{}-{nanos}", std::process::id()));
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    fs::rename(&tmp, path)
}

pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }
    fn cache_path(&self) -> PathBuf {
        self.dir.join("cache.json")
    }
    fn settings_path(&self) -> PathBuf {
        self.dir.join("settings.json")
    }

    pub fn load_cache(&self) -> Option<Cache> {
        let raw = fs::read_to_string(self.cache_path()).ok()?;
        let cache: Cache = serde_json::from_str(&raw).ok()?;
        cache_is_valid(&cache).then_some(cache)
    }

    pub fn save_cache(&self, cache: &Cache) -> Result<(), String> {
        if !cache_is_valid(cache) {
            return Err("invalid_cache".into());
        }
        let raw = serde_json::to_string(cache).map_err(|_| "io_error".to_string())?;
        atomic_write(&self.cache_path(), raw.as_bytes()).map_err(|_| "io_error".to_string())
    }

    pub fn load_settings(&self) -> Settings {
        fs::read_to_string(self.settings_path())
            .ok()
            .and_then(|raw| serde_json::from_str::<Settings>(&raw).ok())
            .map(|mut s| {
                if s.form != "compact" {
                    s.form = "wide".into();
                }
                s.scale = s.scale.clamp(0.6, 2.0);
                s
            })
            .unwrap_or_default()
    }

    pub fn save_settings(&self, settings: &Settings) -> Result<(), String> {
        let clean = Settings {
            form: if settings.form == "compact" { "compact".into() } else { "wide".into() },
            scale: settings.scale.clamp(0.6, 2.0),
        };
        let raw = serde_json::to_string(&clean).map_err(|_| "io_error".to_string())?;
        atomic_write(&self.settings_path(), raw.as_bytes()).map_err(|_| "io_error".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
        for bad in ["24:00", "05:60", "5:5", "abc", "", "05:15:00"] {
            assert_eq!(parse_time_to_minutes(bad), None, "{bad}");
        }
    }

    #[test]
    fn day_must_be_strictly_increasing() {
        assert!(day_is_valid(&day()));
        let mut bad = day();
        bad.asr = "11:00".into(); // before Dhuhr
        assert!(!day_is_valid(&bad));
    }

    #[test]
    fn cache_validation_rejects_bad_method_and_dates() {
        let mut days = BTreeMap::new();
        days.insert("2026-12-22".to_string(), day());
        let good = Cache {
            location: Location::City { city: "Benha".into(), country: "Egypt".into() },
            method: 5,
            timezone: "Africa/Cairo".into(),
            fetched_at_unix: 0,
            days: days.clone(),
        };
        assert!(cache_is_valid(&good));
        let mut wrong_method = good.clone();
        wrong_method.method = 2;
        assert!(!cache_is_valid(&wrong_method));
        let mut bad_key = good;
        bad_key.days.clear();
        bad_key.days.insert("22-12-2026".to_string(), day());
        assert!(!cache_is_valid(&bad_key));
    }

    #[test]
    fn location_validation() {
        assert!(Location::City { city: " Benha ".into(), country: "Egypt".into() }
            .validate()
            .is_ok());
        assert!(Location::City { city: "".into(), country: "Egypt".into() }
            .validate()
            .is_err());
        assert!(Location::Coords { latitude: 30.46, longitude: 31.18 }.validate().is_ok());
        assert!(Location::Coords { latitude: 91.0, longitude: 0.0 }.validate().is_err());
    }

    #[test]
    fn atomic_round_trip_and_corrupt_cache_is_ignored() {
        let dir = std::env::temp_dir().join(format!("meeqat-test-{}", std::process::id()));
        let store = Store::new(dir.clone());
        let mut days = BTreeMap::new();
        days.insert("2026-12-22".to_string(), day());
        let cache = Cache {
            location: Location::City { city: "Benha".into(), country: "Egypt".into() },
            method: 5,
            timezone: "Africa/Cairo".into(),
            fetched_at_unix: 1,
            days,
        };
        store.save_cache(&cache).unwrap();
        assert_eq!(store.load_cache().unwrap().days.len(), 1);
        fs::write(dir.join("cache.json"), "{not json").unwrap();
        assert!(store.load_cache().is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}
