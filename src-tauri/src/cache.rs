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
                if city.eq_ignore_ascii_case("Benha") && country.eq_ignore_ascii_case("Egypt") =>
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
    /// Theme: "dark" (prototype exact, default) | "light".
    #[serde(default = "default_theme")]
    pub theme: String,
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

/// Aladhan method ids verified against api.aladhan.com/v1/methods
/// (22 Dec 2026). 99 (custom) intentionally excluded.
pub const METHOD_IDS: &[u32] = &[
    0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23,
];
pub fn valid_method(id: u32) -> bool {
    METHOD_IDS.contains(&id)
}

/// Auto calculation method by country name (English/Arabic,
/// case-insensitive). Unlisted -> MWL (3), Aladhan's own default.
/// Mirror of src/i18n.js COUNTRY_METHOD (tested both sides).
pub fn method_for_country(country: &str) -> u32 {
    match country.trim().to_lowercase().as_str() {
        "egypt" | "مصر" | "syria" | "سوريا" | "lebanon" | "لبنان" | "iraq" | "العراق"
        | "palestine" | "فلسطين" | "sudan" | "السودان" | "libya" | "ليبيا" | "yemen" | "اليمن" => {
            5
        }
        "saudi arabia" | "السعودية" | "المملكة العربية السعودية" => 4,
        "united states"
        | "usa"
        | "united states of america"
        | "canada"
        | "mexico"
        | "أمريكا"
        | "الولايات المتحدة"
        | "كندا" => 2,
        "turkey" | "türkiye" | "turkiye" | "تركيا" => 13,
        "indonesia" | "إندونيسيا" | "اندونيسيا" => 20,
        "pakistan" | "bangladesh" | "india" | "afghanistan" | "باكستان" | "الهند" | "بنغلاديش"
        | "أفغانستان" => 1,
        "malaysia" | "ماليزيا" => 17,
        "singapore" | "سنغافورة" => 11,
        "united arab emirates" | "uae" | "الإمارات" | "oman" | "عمان" | "bahrain" | "البحرين" => {
            8
        }
        "kuwait" | "الكويت" => 9,
        "qatar" | "قطر" => 10,
        "morocco" | "المغرب" => 21,
        "algeria" | "الجزائر" => 19,
        "tunisia" | "تونس" => 18,
        "jordan" | "الأردن" | "الاردن" => 23,
        "france" | "فرنسا" => 12,
        "russia" | "روسيا" => 14,
        "portugal" | "البرتغال" => 22,
        "iran" | "إيران" | "ايران" => 7,
        _ => 3,
    }
}

/// Country key for an IANA timezone (geolocation syncs), mirror of
/// src/i18n.js TZ_COUNTRY. North-American zones map to ISNA directly
/// in method_for_timezone.
pub fn country_for_timezone(tz: &str) -> Option<&'static str> {
    Some(match tz {
        "Africa/Cairo" => "egypt",
        "Asia/Riyadh" => "saudi arabia",
        "Asia/Dubai" => "united arab emirates",
        "Asia/Qatar" => "qatar",
        "Asia/Kuwait" => "kuwait",
        "Asia/Baghdad" => "iraq",
        "Asia/Damascus" => "syria",
        "Asia/Beirut" => "lebanon",
        "Asia/Jerusalem" | "Asia/Hebron" => "palestine",
        "Asia/Amman" => "jordan",
        "Asia/Aden" => "yemen",
        "Africa/Khartoum" => "sudan",
        "Africa/Tripoli" => "libya",
        "Africa/Casablanca" => "morocco",
        "Africa/Algiers" => "algeria",
        "Africa/Tunis" => "tunisia",
        "Europe/Istanbul" => "turkey",
        "Asia/Jakarta" | "Asia/Makassar" | "Asia/Jayapura" => "indonesia",
        "Asia/Kuala_Lumpur" => "malaysia",
        "Asia/Singapore" => "singapore",
        "Asia/Karachi" => "pakistan",
        "Asia/Dhaka" => "bangladesh",
        "Asia/Kolkata" => "india",
        "Asia/Kabul" => "afghanistan",
        "Asia/Tehran" => "iran",
        "Europe/Paris" => "france",
        "Europe/Lisbon" => "portugal",
        "Europe/Moscow" => "russia",
        _ => return None,
    })
}

pub fn method_for_timezone(tz: &str) -> u32 {
    if let Some(country) = country_for_timezone(tz) {
        return method_for_country(country);
    }
    if tz.starts_with("America/")
        || tz.starts_with("Canada/")
        || tz.starts_with("US/")
        || tz.starts_with("Mexico/")
    {
        return 2;
    }
    3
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
            calc_method: None,
            language: default_language(),
            offsets: Offsets::default(),
            hijri_adjust: 0,
            muezzin: default_muezzin(),
            theme: default_theme(),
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
        for err in [&mut self.autostart_error, &mut self.tray_error] {
            *err = err
                .take()
                .map(|e| e.chars().take(300).collect::<String>())
                .filter(|e| !e.trim().is_empty());
        }
        if self.asr_school > 1 {
            self.asr_school = 0;
        }
        for key in [
            &mut self.reminder_last,
            &mut self.adhan_last,
            &mut self.prayer_notification_last,
        ] {
            *key = key.take().filter(|k| k.len() <= 32 && !k.trim().is_empty());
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
        if self.shortcut_toggle.trim().is_empty() || self.shortcut_toggle.len() > 64 {
            self.shortcut_toggle = default_shortcut_toggle();
        }
        if self.shortcut_stop.trim().is_empty() || self.shortcut_stop.len() > 64 {
            self.shortcut_stop = default_shortcut_stop();
        }
        self.shortcut_error = self
            .shortcut_error
            .take()
            .map(|e| e.chars().take(300).collect::<String>())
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
        self.hijri_adjust = self.hijri_adjust.clamp(-1, 1);
        if self.muezzin.trim().is_empty() || self.muezzin.len() > 64 {
            self.muezzin = default_muezzin();
        }
        if self.theme != "light" {
            self.theme = default_theme();
        }
        self.font_scale = if self.font_scale.is_finite() {
            self.font_scale.clamp(0.85, 1.3)
        } else {
            1.0
        };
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
    let not_false = |key: &str| !matches!(get(key), Some(serde_json::Value::Bool(false)));
    let string = |key: &str| {
        get(key)
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty())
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
        adhan_volume: get("adhan_volume")
            .and_then(|v| v.as_f64())
            .filter(|v| v.is_finite())
            .unwrap_or_else(default_volume),
        prayer_notification_enabled: not_false("prayer_notification_enabled"),
        dst_mode: string("dst_mode").unwrap_or_else(default_dst_mode),
        adhan_last: string("adhan_last"),
        prayer_notification_last: string("prayer_notification_last"),
        calc_method: get("calc_method")
            .and_then(|v| v.as_u64())
            .map(|v| v as u32)
            .filter(|m| valid_method(*m)),
        language: string("language").unwrap_or_else(default_language),
        offsets: parse_offsets(get("offsets")),
        hijri_adjust: get("hijri_adjust").and_then(|v| v.as_i64()).unwrap_or(0) as i32,
        muezzin: string("muezzin").unwrap_or_else(default_muezzin),
        theme: string("theme").unwrap_or_else(default_theme),
        font_scale: get("font_scale")
            .and_then(|v| v.as_f64())
            .filter(|v| v.is_finite())
            .unwrap_or(1.0),
        ramadan_mode: string("ramadan_mode").unwrap_or_else(default_ramadan_mode),
        ramadan_reminder: matches!(get("ramadan_reminder"), Some(serde_json::Value::Bool(true))),
        high_lat_rule: string("high_lat_rule").unwrap_or_else(default_high_lat),
        shortcut_toggle: string("shortcut_toggle").unwrap_or_else(default_shortcut_toggle),
        shortcut_stop: string("shortcut_stop").unwrap_or_else(default_shortcut_stop),
        shortcut_error: string("shortcut_error"),
        update_auto_check: not_false("update_auto_check"),
        tracking_enabled: matches!(get("tracking_enabled"), Some(serde_json::Value::Bool(true))),
        tracking: get("tracking")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default(),
        monitor_name: string("monitor_name"),
    }
    .clean()
}

/// Settings backup envelope validation (export/import). Versioned;
/// unknown fields ignored by parse_settings, wrong app/version rejected.
pub fn parse_backup(raw: &str) -> Result<Settings, String> {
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
    Ok(parse_settings(&settings.to_string()))
}
pub fn make_backup(settings: &Settings) -> String {
    serde_json::json!({"app":"meeqat","version":1,"settings":settings}).to_string()
}

fn parse_offsets(raw: Option<&serde_json::Value>) -> Offsets {
    let get = |key: &str| {
        raw.and_then(|v| v.get(key))
            .and_then(|v| v.as_i64())
            .unwrap_or(0) as i32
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
    let not_false = |key: &str| {
        !matches!(
            raw.and_then(|v| v.get(key)),
            Some(serde_json::Value::Bool(false))
        )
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
pub fn parse_time_to_minutes(s: &str) -> Option<u32> {
    let head = s.split_whitespace().next()?;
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
    let seq = [
        &day.fajr,
        &day.sunrise,
        &day.dhuhr,
        &day.asr,
        &day.maghrib,
        &day.isha,
    ];
    let mut prev: Option<u32> = None;
    for t in seq {
        match parse_time_to_minutes(t) {
            Some(v) if prev.is_none_or(|p| v > p) => prev = Some(v),
            _ => return false,
        }
    }
    true
}

/// Plausible IANA timezone name ("Africa/Cairo", "UTC", "Etc/GMT+2").
/// Empty/garbage timezones make the cache invalid (audit M4): a legacy
/// cache without a timezone must not count down in the wrong zone.
pub fn valid_timezone(tz: &str) -> bool {
    let tz = tz.trim();
    !tz.is_empty()
        && tz.len() <= 64
        && tz
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '_' | '-' | '+'))
        && (tz.contains('/') || tz == "UTC")
}

pub fn cache_is_valid(cache: &Cache) -> bool {
    valid_method(cache.method)
        && cache.school <= 1
        && valid_timezone(&cache.timezone)
        && cache.location.validate().is_ok()
        && !cache.days.is_empty()
        && cache
            .days
            .iter()
            .all(|(k, v)| valid_date_key(k) && day_is_valid(v))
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
    /// Serializes settings read-modify-write so a scale save can
    /// never clobber autostart/tray fields written by a toggle (or the
    /// reverse).
    settings_lock: std::sync::Mutex<()>,
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            settings_lock: std::sync::Mutex::new(()),
        }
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

    /// True when settings.json exists but is not a JSON object
    /// (corrupt/truncated). Distinct from missing (first run): with a
    /// corrupt file the user's autostart/tray choices are unknowable,
    /// so startup must not auto-register autostart on defaults.
    pub fn settings_file_corrupt(&self) -> bool {
        match fs::read_to_string(self.settings_path()) {
            Ok(raw) => !matches!(
                serde_json::from_str::<serde_json::Value>(&raw),
                Ok(serde_json::Value::Object(_))
            ),
            Err(e) => e.kind() != std::io::ErrorKind::NotFound,
        }
    }

    pub fn load_settings(&self) -> Settings {
        match fs::read_to_string(self.settings_path()) {
            Ok(raw) => parse_settings(&raw),
            Err(_) => Settings::default(),
        }
    }

    /// The ONLY way settings are written: load current, mutate the fields
    /// the caller owns, clean, write atomically. Untouched fields (e.g.
    /// autostart/tray during a scale save) are preserved.
    pub fn update_settings<F: FnOnce(&mut Settings)>(&self, mutate: F) -> Result<Settings, String> {
        let _guard = self
            .settings_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut settings = self.load_settings();
        mutate(&mut settings);
        let clean = settings.clean();
        let raw = serde_json::to_string(&clean).map_err(|_| "io_error".to_string())?;
        atomic_write(&self.settings_path(), raw.as_bytes()).map_err(|_| "io_error".to_string())?;
        Ok(clean)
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
            fetched_at_unix: 0,
            days: days.clone(),
        };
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
        for bad in [
            "",
            "  ",
            "Cairo",
            "Africa Cairo",
            "../etc",
            "Africa/Cairo;rm",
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
        };
        assert!(!cache_is_valid(&legacy));
    }

    #[test]
    fn corrupt_settings_file_is_detected() {
        let dir = std::env::temp_dir().join(format!("meeqat-test-corrupt-{}", std::process::id()));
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
        let store = Store::new(dir.clone());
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
        };
        store.save_cache(&cache).unwrap();
        assert_eq!(store.load_cache().unwrap().days.len(), 1);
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
}
