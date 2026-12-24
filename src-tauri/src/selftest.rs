//! Headless self-test (`meeqat --self-test`, Ahmed 23 Dec 2026).
//!
//! Why this exists: the WebView2 `Illegal invocation` settings-save
//! defect passed every Linux test and only appeared on Ahmed's PC.
//! CI now runs the REAL binary on Windows/macOS/Linux after each
//! build; this mode exercises the platform-independent core on the
//! target OS itself — prayer calculation against known values,
//! settings/cache/backup round-trips through the real `Store` in an
//! isolated temp dir, and integrity of the embedded adhan/font
//! assets as Tauri actually packaged them.
//!
//! Contract: no windows, no adhan playback, no network, never
//! touches the user's real data dir. Prints one structured line
//! per check (`SELF-TEST PASS|FAIL <name> <detail>`) plus a final
//! summary line, and returns 0 only when every check passed.
//!
//! Honest limit: the prayer calculation here is a Rust port of the
//! solar equations in `src/calc.js` (the shipped engine is JS in
//! the webview; there is no JS engine on this side). It proves the
//! equations and the expected values on the target platform, not
//! the webview's copy — the `--ui-test` mode and the Node suite
//! cover the JS side.

use crate::cache::{
    days_in_month, make_backup, parse_backup, Cache, DayTimes, Location, Settings, Store,
};
use std::collections::BTreeMap;
use std::io::Write as _;
use std::path::PathBuf;

/// One check outcome: (name, passed, human detail).
type Check = (&'static str, bool, String);

fn line(out: &mut impl std::io::Write, check: &Check) {
    let _ = writeln!(
        out,
        "SELF-TEST {} {} {}",
        if check.1 { "PASS" } else { "FAIL" },
        check.0,
        check.2
    );
}

/// Windows release builds use the GUI subsystem, so a `--self-test`
/// run from a terminal/CI step would print into the void. Attach
/// to the parent console when there is one; the exit code carries
/// the verdict either way (CI waits on the process explicitly).
#[cfg(windows)]
pub fn attach_parent_console() {
    #[link(name = "kernel32")]
    extern "system" {
        fn AttachConsole(process_id: u32) -> i32;
    }
    // ATTACH_PARENT_PROCESS = u32::MAX. Failure (no parent console,
    // e.g. double-clicked) is fine: output is lost, exit code is not.
    unsafe {
        let _ = AttachConsole(u32::MAX);
    }
}

#[cfg(not(windows))]
pub fn attach_parent_console() {}

// ------------------------------------------------------------------
// Prayer calculation (port of src/calc.js solar equations, Egyptian
// method 5: Fajr 19.5°, Isha 17.5°, standard Asr shadow factor 1).
// ------------------------------------------------------------------

fn rad(d: f64) -> f64 {
    d * std::f64::consts::PI / 180.0
}
fn deg(r: f64) -> f64 {
    r * 180.0 / std::f64::consts::PI
}
fn norm360(d: f64) -> f64 {
    let d = d % 360.0;
    if d < 0.0 {
        d + 360.0
    } else {
        d
    }
}

/// (declination degrees, equation of time minutes) at a Julian day.
/// Same NOAA/Meeus low-precision series as calc.js `sunPosition`.
fn sun_position(jd: f64) -> (f64, f64) {
    let t = (jd - 2451545.0) / 36525.0;
    let l0 = norm360(280.46646 + t * (36000.76983 + 0.0003032 * t));
    let m = 357.52911 + t * (35999.05029 - 0.0001537 * t);
    let e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
    let mr = rad(m);
    let center = mr.sin() * (1.914602 - t * (0.004817 + 0.000014 * t))
        + (2.0 * mr).sin() * (0.019993 - 0.000101 * t)
        + (3.0 * mr).sin() * 0.000289;
    let omega = 125.04 - 1934.136 * t;
    let lambda = l0 + center - 0.00569 - 0.00478 * rad(omega).sin();
    let eps0 = 23.0 + (26.0 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60.0) / 60.0;
    let eps = eps0 + 0.00256 * rad(omega).cos();
    let decl = deg((rad(eps).sin() * rad(lambda).sin()).asin());
    let y = (rad(eps) / 2.0).tan().powi(2);
    let eot = 4.0
        * deg(y * (2.0 * rad(l0)).sin() - 2.0 * e * mr.sin()
            + 4.0 * e * y * mr.sin() * (2.0 * rad(l0)).cos()
            - 0.5 * y * y * (4.0 * rad(l0)).sin()
            - 1.25 * e * e * (2.0 * mr).sin());
    (decl, eot)
}

/// Days since the Unix epoch for a civil date (Howard Hinnant's
/// days_from_civil; exact integer math, no timezone involved).
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = ((m + 9) % 12) as i64;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

struct Ctx {
    lat: f64,
    lng: f64,
    y: i64,
    mo: u32,
    d: u32,
    tz: f64,
}

impl Ctx {
    fn julian_day(&self, local_minutes: f64) -> f64 {
        let utc_ms = (days_from_civil(self.y, self.mo, self.d) as f64 * 1440.0 + local_minutes
            - self.tz)
            * 60000.0;
        utc_ms / 86400000.0 + 2440587.5
    }
    fn solar_noon(&self) -> f64 {
        let mut guess = 720.0;
        for _ in 0..3 {
            let (_, eot) = sun_position(self.julian_day(guess));
            guess = 720.0 - eot - 4.0 * self.lng + self.tz;
        }
        guess
    }
    /// Local minutes when the sun is at `alt` degrees; `alt_for_decl`
    /// recomputes the altitude from declination (Asr shadow rule).
    fn event_time(
        &self,
        alt: f64,
        morning: bool,
        guess: f64,
        alt_for_decl: Option<fn(f64, f64) -> Option<f64>>,
    ) -> Option<f64> {
        let mut t = guess;
        for _ in 0..3 {
            let (decl, eot) = sun_position(self.julian_day(t));
            let a = match alt_for_decl {
                Some(f) => f(self.lat, decl)?,
                None => alt,
            };
            if !a.is_finite() {
                return None;
            }
            let cos_h = (rad(a).sin() - rad(self.lat).sin() * rad(decl).sin())
                / (rad(self.lat).cos() * rad(decl).cos());
            if !(-1.0..=1.0).contains(&cos_h) {
                return None;
            }
            let noon = 720.0 - eot - 4.0 * self.lng + self.tz;
            let next = noon + if morning { -1.0 } else { 1.0 } * 4.0 * deg(cos_h.acos());
            if (next - t).abs() < 0.01 {
                t = next;
                break;
            }
            t = next;
        }
        Some(t)
    }
}

fn format_hhmm(minutes: f64) -> String {
    let total = (minutes.round() as i64).rem_euclid(1440);
    format!("{:02}:{:02}", total / 60, total % 60)
}

/// Egyptian-method day for a reference place/date, as HH:MM strings
/// in fajr..isha order. Mirrors calc.js for method 5 (no interval
/// Isha, no minute margins, angle high-latitude bound — not hit at
/// Egyptian latitudes, kept for parity).
fn egyptian_day(lat: f64, lng: f64, y: i64, mo: u32, d: u32, tz: f64) -> Option<[String; 6]> {
    let ctx = Ctx {
        lat,
        lng,
        y,
        mo,
        d,
        tz,
    };
    let noon = ctx.solar_noon();
    let sunrise = ctx.event_time(-0.833, true, 360.0, None)?;
    let sunset = ctx.event_time(-0.833, false, 1080.0, None)?;
    let mut fajr = ctx.event_time(-19.5, true, 300.0, None)?;
    let mut isha = ctx.event_time(-17.5, false, 1140.0, None)?;
    let asr = ctx.event_time(
        0.0,
        false,
        900.0,
        Some(|lat, decl| {
            let zenith = (lat - decl).abs();
            if zenith >= 90.0 {
                None
            } else {
                Some(deg((1.0 / (1.0 + rad(zenith).tan())).atan()))
            }
        }),
    )?;
    let night = 1440.0 - (sunset - sunrise);
    let fajr_bound = sunrise - (19.5 / 60.0) * night;
    if fajr < fajr_bound {
        fajr = fajr_bound;
    }
    let isha_bound = sunset + (17.5 / 60.0) * night;
    if isha > isha_bound {
        isha = isha_bound;
    }
    Some([
        format_hhmm(fajr),
        format_hhmm(sunrise),
        format_hhmm(noon),
        format_hhmm(asr),
        format_hhmm(sunset),
        format_hhmm(isha),
    ])
}

fn check_calc() -> Check {
    // Reference values are the shipped engine's own outputs, pinned
    // by tests/calc.test.js (Benha 22 Dec 2026, method 5) and the
    // same engine for Cairo on the June solstice (UTC+3 DST).
    let cases: [(&str, [String; 6], [&str; 6]); 3] = [
        (
            "Benha 2026-12-22",
            egyptian_day(30.4668, 31.1848, 2026, 12, 22, 120.0).unwrap_or_else(|| {
                [
                    "?".into(),
                    "?".into(),
                    "?".into(),
                    "?".into(),
                    "?".into(),
                    "?".into(),
                ]
            }),
            ["05:15", "06:48", "11:54", "14:41", "16:59", "18:23"],
        ),
        (
            "Cairo 2026-06-21",
            egyptian_day(30.0444, 31.2357, 2026, 6, 21, 180.0).unwrap_or_else(|| {
                [
                    "?".into(),
                    "?".into(),
                    "?".into(),
                    "?".into(),
                    "?".into(),
                    "?".into(),
                ]
            }),
            ["04:08", "05:54", "12:57", "16:32", "19:59", "21:33"],
        ),
        // City-change regression (Ahmed, 23 Dec 2026): a
        // different city MUST produce different times.
        // Alexandria values verified against Aladhan
        // calendarByCity method 5 on 23 Dec 2026.
        (
            "Alexandria 2026-12-23",
            egyptian_day(31.2001, 29.9187, 2026, 12, 23, 120.0).unwrap_or_else(|| {
                [
                    "?".into(),
                    "?".into(),
                    "?".into(),
                    "?".into(),
                    "?".into(),
                    "?".into(),
                ]
            }),
            ["05:22", "06:56", "11:59", "14:45", "17:03", "18:27"],
        ),
    ];
    for (label, got, want) in &cases {
        if got.iter().map(String::as_str).collect::<Vec<_>>() != want.to_vec() {
            return (
                "calc-reference-day",
                false,
                format!("{label}: got {}, want {}", got.join(" "), want.join(" ")),
            );
        }
    }
    (
        "calc-reference-day",
        true,
        "Benha + Cairo + Alexandria exact, city change changes times (Egyptian method)".into(),
    )
}

// ------------------------------------------------------------------
// Store round-trips in an isolated temp dir.
// ------------------------------------------------------------------

fn isolated_dir() -> Result<PathBuf, String> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!("meeqat-self-test-{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(&dir).map_err(|e| format!("create temp dir: {e}"))?;
    Ok(dir)
}

fn check_settings_roundtrip(store: &Store, dir: &std::path::Path) -> Check {
    let saved = store.update_settings(|s| {
        s.language = "en".into();
        s.theme = "light".into();
        s.muezzin = "makkah".into();
        s.adhan_volume = 0.42;
        s.reminder_enabled = true;
        s.hijri_adjust = 1;
        s.offsets.fajr = 2;
        s.offsets.isha = -3;
    });
    let saved = match saved {
        Ok(s) => s,
        Err(e) => return ("settings-roundtrip", false, format!("save failed: {e}")),
    };
    // A fresh Store over the same dir proves the bytes on disk, not
    // any in-memory copy, carry the values.
    let reloaded = Store::new(dir.to_path_buf()).load_settings();
    let ok = reloaded == saved
        && reloaded.language == "en"
        && reloaded.theme == "light"
        && reloaded.muezzin == "makkah"
        && (reloaded.adhan_volume - 0.42).abs() < 1e-9
        && reloaded.reminder_enabled
        && reloaded.hijri_adjust == 1
        && reloaded.offsets.fajr == 2
        && reloaded.offsets.isha == -3;
    (
        "settings-roundtrip",
        ok,
        if ok {
            "save + reload from disk identical".into()
        } else {
            format!("reloaded settings differ: {reloaded:?}")
        },
    )
}

fn reference_cache() -> Cache {
    // Two complete contiguous months (Dec 2026 + Jan 2027) of the
    // Benha reference day — the exact shape a real complete fetch
    // persists, so cache_is_valid's plausibility rules apply as-is.
    let day = DayTimes {
        fajr: "05:15".into(),
        sunrise: "06:48".into(),
        dhuhr: "11:54".into(),
        asr: "14:41".into(),
        maghrib: "16:59".into(),
        isha: "18:23".into(),
    };
    let mut days = BTreeMap::new();
    for (y, mo) in [(2026, 12), (2027, 1)] {
        for d in 1..=days_in_month(y, mo) {
            days.insert(format!("{y:04}-{mo:02}-{d:02}"), day.clone());
        }
    }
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
        // 2026-12-23T00:00:00Z — inside the cached span, always in
        // the past for any later run (age alone never expires).
        fetched_at_unix: 1_797_984_000,
        days,
        partial_error: None,
    }
}

fn check_cache_roundtrip(store: &Store, dir: &std::path::Path) -> Check {
    let cache = reference_cache();
    if let Err(e) = store.save_cache(&cache) {
        return ("cache-roundtrip", false, format!("save failed: {e}"));
    }
    let reloaded = Store::new(dir.to_path_buf()).load_cache();
    match reloaded {
        Some(c)
            if c.days.len() == cache.days.len()
                && c.days.get("2026-12-22") == cache.days.get("2026-12-22")
                && c.method == 5
                && c.timezone == "Africa/Cairo" =>
        {
            (
                "cache-roundtrip",
                true,
                format!("{} days save + reload identical", c.days.len()),
            )
        }
        other => (
            "cache-roundtrip",
            false,
            format!(
                "reloaded cache mismatch: {:?}",
                other.map(|c| (c.days.len(), c.method, c.timezone))
            ),
        ),
    }
}

fn check_backup_roundtrip(settings: &Settings) -> Check {
    let raw = make_backup(settings);
    match parse_backup(&raw) {
        Ok(parsed) if parsed == *settings => {
            ("backup-roundtrip", true, "export + import identical".into())
        }
        Ok(_) => (
            "backup-roundtrip",
            false,
            "imported settings differ from exported".into(),
        ),
        Err(e) => ("backup-roundtrip", false, format!("import failed: {e}")),
    }
}

// ------------------------------------------------------------------
// Embedded assets, as Tauri packaged them into this binary.
// ------------------------------------------------------------------

fn check_assets() -> Check {
    // Shared single context: a second generate_context!() here
    // broke the macOS link (_EMBED_INFO_PLIST defined twice).
    let context = crate::app_context();
    let assets = context.assets();
    // (asset key, minimum plausible size, signature check)
    type AssetCheck = (&'static str, usize, fn(&[u8]) -> bool);
    let wanted: [AssetCheck; 9] = [
        ("/audio/adhan-regular.mp3", 10_000, is_mp3),
        ("/audio/adhan-fajr.mp3", 10_000, is_mp3),
        ("/audio/adhan-makkah.mp3", 10_000, is_mp3),
        ("/audio/adhan-klcc.mp3", 10_000, is_mp3),
        ("/audio/adhan-asim-javed.mp3", 10_000, is_mp3),
        ("/fonts/IBMPlexSansArabic-Light.woff2", 1_024, is_woff2),
        ("/fonts/IBMPlexSansArabic-Regular.woff2", 1_024, is_woff2),
        ("/fonts/IBMPlexSansArabic-Medium.woff2", 1_024, is_woff2),
        ("/fonts/IBMPlexSansArabic-Bold.woff2", 1_024, is_woff2),
    ];
    let mut total = 0usize;
    for (key, min, sig) in wanted {
        match assets.get(&key.into()) {
            Some(bytes) if bytes.len() >= min && sig(&bytes) => total += bytes.len(),
            Some(bytes) => {
                return (
                    "embedded-assets",
                    false,
                    format!("{key}: {} bytes, signature/size check failed", bytes.len()),
                )
            }
            None => {
                return (
                    "embedded-assets",
                    false,
                    format!("{key}: missing from bundle"),
                )
            }
        }
    }
    (
        "embedded-assets",
        true,
        format!("5 adhan + 4 font assets present, {total} bytes"),
    )
}

fn is_mp3(head: &[u8]) -> bool {
    head.starts_with(b"ID3") || (head.len() >= 2 && head[0] == 0xFF && head[1] & 0xE0 == 0xE0)
}
fn is_woff2(head: &[u8]) -> bool {
    head.starts_with(b"wOF2")
}

/// Run every check, print structured lines, return the exit code.
pub fn run_self_test() -> i32 {
    attach_parent_console();
    let stdout = std::io::stdout();
    let mut out = stdout.lock();
    let mut checks: Vec<Check> = vec![check_calc(), check_assets()];
    match isolated_dir() {
        Ok(dir) => {
            let store = Store::new(dir.clone());
            checks.push(check_settings_roundtrip(&store, &dir));
            checks.push(check_cache_roundtrip(&store, &dir));
            checks.push(check_backup_roundtrip(&store.load_settings()));
            let _ = std::fs::remove_dir_all(&dir);
        }
        Err(e) => {
            checks.push(("settings-roundtrip", false, e.clone()));
            checks.push(("cache-roundtrip", false, e.clone()));
            checks.push(("backup-roundtrip", false, e));
        }
    }
    let mut failed = 0;
    for check in &checks {
        if !check.1 {
            failed += 1;
        }
        line(&mut out, check);
    }
    let _ = writeln!(
        out,
        "SELF-TEST {} {}/{} checks passed",
        if failed == 0 { "OK" } else { "FAILED" },
        checks.len() - failed,
        checks.len()
    );
    let _ = out.flush();
    if failed == 0 {
        0
    } else {
        1
    }
}

// ------------------------------------------------------------------
// UI test (`meeqat --ui-test`): the real app, real settings window,
// real debounced save path — the exact path that died with
// `Illegal invocation` on WebView2 while Node tests stayed green.
//
// Choice vs tauri-driver/WebDriver: WebDriver needs a separately
// installed driver binary per platform (msedgedriver matching the
// runner's WebView2 on Windows, safaridriver quirks on macOS, no
// WKWebView driver story worth trusting in CI) — a new supply
// chain and a flaky external process to test one save. This mode
// instead drives the shipped window from inside: it opens Settings
// through the same `open_settings_window` the tray/gear use, clicks
// the real «adhan at prayer time» checkbox once the shell state has
// applied (checked == shell loaded, defaults are adhan on), which
// runs markDirty -> debounced saver (300 ms) -> set_alert_settings
// -> Store write, then verifies `adhan_enabled: false` landed in
// the isolated settings.json on disk. An uncaught JS error shows
// the settings error banner; the injected script mirrors it into
// the window title so Rust can fail fast with the message.
//
// Limits, honestly: the click is a DOM click, not an OS-level
// mouse event, so native hit-testing/drag/resize are NOT covered
// (Ahmed's device test remains the verdict for those). It proves
// the JS -> debounce -> invoke -> Rust -> disk save chain on the
// real webview engine of each OS, which is the class that broke.
// ------------------------------------------------------------------

/// True when `--ui-test` is on the command line.
pub fn ui_test_requested() -> bool {
    std::env::args().any(|a| a == "--ui-test")
}

/// Isolated data dir for the UI test (created once). The real user
/// data dir is never read or written in this mode.
pub fn ui_test_dir() -> PathBuf {
    use std::sync::OnceLock;
    static DIR: OnceLock<PathBuf> = OnceLock::new();
    DIR.get_or_init(|| {
        isolated_dir().unwrap_or_else(|_| std::env::temp_dir().join("meeqat-ui-test"))
    })
    .clone()
}

const UI_TEST_SCRIPT: &str = r#"
(function () {
  var err = document.getElementById('settings-error');
  if (err && !err.hidden && err.textContent) {
    document.title = 'UI-TEST-ERROR: ' + err.textContent;
    return;
  }
  if (window.__meeqatUiTestClicked) return;
  var box = document.getElementById('chk-adhan');
  var muezzin = document.getElementById('sel-muezzin');
  // checked == shell state applied (isolated defaults: adhan on);
  // populated muezzin options prove the settings app finished its
  // first render, so the click cannot be reverted by applyShell.
  if (box && box.checked && muezzin && muezzin.options.length > 0) {
    window.__meeqatUiTestClicked = true;
    box.click();
  }
})();
"#;

/// Drive the UI test from a background thread; exits the process
/// with 0/1. Called from setup after AppState is managed, with the
/// tray/autostart/shortcut/pin setup skipped by the caller.
pub fn spawn_ui_test(app: tauri::AppHandle, dir: PathBuf) {
    let spawned = std::thread::Builder::new()
        .name("meeqat-ui-test".into())
        .spawn(move || {
            attach_parent_console();
            let verdict = run_ui_test(&app, &dir);
            let stdout = std::io::stdout();
            let mut out = stdout.lock();
            match &verdict {
                Ok(detail) => {
                    let _ = writeln!(out, "UI-TEST PASS settings-save {detail}");
                }
                Err(detail) => {
                    let _ = writeln!(out, "UI-TEST FAIL settings-save {detail}");
                }
            }
            let _ = out.flush();
            let _ = std::fs::remove_dir_all(&dir);
            std::process::exit(if verdict.is_ok() { 0 } else { 1 });
        });
    if let Err(e) = spawned {
        let _ = writeln!(
            std::io::stderr(),
            "UI-TEST FAIL settings-save could not spawn driver thread: {e}"
        );
        std::process::exit(1);
    }
}

fn run_ui_test(app: &tauri::AppHandle, dir: &std::path::Path) -> Result<String, String> {
    use tauri::Manager as _;
    crate::open_settings_window(app);
    let settings_path = dir.join("settings.json");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(45);
    loop {
        if std::time::Instant::now() > deadline {
            return Err("timed out after 45s waiting for the debounced save to land".into());
        }
        if let Some(window) = app.get_webview_window("settings") {
            if let Ok(title) = window.title() {
                if let Some(msg) = title.strip_prefix("UI-TEST-ERROR: ") {
                    return Err(format!("settings window error banner: {msg}"));
                }
            }
            let _ = window.eval(UI_TEST_SCRIPT);
        }
        if let Ok(raw) = std::fs::read_to_string(&settings_path) {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) {
                if value.get("adhan_enabled").and_then(|v| v.as_bool()) == Some(false) {
                    return Ok(
                        "chk-adhan click -> debounced save -> adhan_enabled=false on disk".into(),
                    );
                }
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reference_days_match_shipped_engine() {
        let (_, ok, detail) = check_calc();
        assert!(ok, "{detail}");
    }

    #[test]
    fn reference_cache_is_valid() {
        assert!(crate::cache::cache_is_valid(&reference_cache()));
    }
}
