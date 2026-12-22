mod aladhan;
mod cache;
mod desktop;

use cache::{AdhanPrayers, Cache, Location, Offsets, Settings, Store, TrackingDay};
use serde::Serialize;
use std::collections::BTreeMap;
use std::sync::Mutex;
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, PhysicalPosition, Position, State, WebviewUrl, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_dialog::DialogExt as _;
use tauri_plugin_global_shortcut::{GlobalShortcutExt as _, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt as _;
use tauri_plugin_opener::OpenerExt as _;
use tauri_plugin_updater::UpdaterExt as _;

struct AppState {
    store: Store,
    /// Bumped on every explicit location change; background refreshes
    /// capture it and refuse to overwrite a newer location.
    generation: std::sync::atomic::AtomicU64,
    /// Serializes generation-check + cache-save (and the generation
    /// bump on location change) so no fetch can overwrite a newer
    /// location's cache (audit H1).
    cache_lock: Mutex<()>,
    /// Live tray handle + checkmarked menu items, kept so toggles from
    /// the widget context menu and the tray menu stay in sync.
    tray: Mutex<Option<TrayIcon<tauri::Wry>>>,
    /// Actual tray visibility: Tauri exposes `set_visible` but no
    /// getter, so this records the last successful apply (initially
    /// the startup apply). Failed applies leave it unchanged.
    tray_actual: Mutex<bool>,
    autostart_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    tray_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    /// Plain tray items, kept for language relabeling.
    toggle_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    stop_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    quit_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    settings_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pending_update: Mutex<Option<tauri_plugin_updater::Update>>,
}

/// Tray/notification labels per UI language.
fn labels(lang: &str) -> [&'static str; 6] {
    match lang {
        "ur" => [
            "ویجٹ دکھائیں/چھپائیں",
            "سسٹم کے ساتھ شروع کریں",
            "ٹرے آئیکن دکھائیں",
            "اذان روکیں",
            "بند کریں",
            "ترتیبات",
        ],
        "id" => [
            "Tampilkan/sembunyikan widget",
            "Mulai dengan sistem",
            "Tampilkan ikon tray",
            "Hentikan adzan",
            "Keluar",
            "Pengaturan",
        ],
        "tr" => [
            "Widgeti göster/gizle",
            "Sistemle başlat",
            "Tepsi simgesini göster",
            "Ezanı durdur",
            "Çıkış",
            "Ayarlar",
        ],
        "fr" => [
            "Afficher/masquer le widget",
            "Démarrer avec le système",
            "Afficher l'icône système",
            "Arrêter l'adhan",
            "Quitter",
            "Paramètres",
        ],
        _ => labels_ar_en(lang),
    }
}
fn labels_ar_en(lang: &str) -> [&'static str; 6] {
    if lang == "en" {
        [
            "Show/hide widget",
            "Start with system",
            "Show tray icon",
            "Stop adhan",
            "Quit",
            "Settings",
        ]
    } else {
        [
            "إظهار/إخفاء الويدجيت",
            "التشغيل مع بدء النظام",
            "إظهار أيقونة الشريط",
            "إيقاف الأذان",
            "إغلاق",
            "الإعدادات",
        ]
    }
}

fn relabel_tray(app: &tauri::AppHandle, lang: &str) {
    let state = app.state::<AppState>();
    let l = labels(lang);
    let plain = [
        (&state.toggle_item, l[0]),
        (&state.stop_item, l[3]),
        (&state.quit_item, l[4]),
        (&state.settings_item, l[5]),
    ];
    for (slot, text) in plain {
        if let Some(item) = slot
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
        {
            let _ = item.set_text(text);
        }
    }
    for (slot, text) in [(&state.autostart_item, l[1]), (&state.tray_item, l[2])] {
        if let Some(item) = slot
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
        {
            let _ = item.set_text(text);
        }
    }
}

/// Actual shell state sent to the frontend (context-menu checkmarks +
/// location-panel status line; never rendered on the widget face).
/// `autostart` is queried from the OS registration via the plugin,
/// `tray_visible` is the last successfully applied visibility.
#[derive(Serialize, Clone)]
struct ShellState {
    autostart: bool,
    tray_visible: bool,
    autostart_error: Option<String>,
    tray_error: Option<String>,
    reminder_enabled: bool,
    asr_school: u32,
    adhan_enabled: bool,
    adhan_prayers: AdhanPrayers,
    adhan_volume: f64,
    prayer_notification_enabled: bool,
    dst_mode: String,
    calc_method: Option<u32>,
    language: String,
    offsets: Offsets,
    hijri_adjust: i32,
    muezzin: String,
    theme: String,
    font_scale: f64,
    ramadan_mode: String,
    ramadan_reminder: bool,
    high_lat_rule: String,
    shortcut_toggle: String,
    shortcut_stop: String,
    shortcut_error: Option<String>,
    update_auto_check: bool,
    version: String,
    tracking_enabled: bool,
    tracking: std::collections::BTreeMap<String, TrackingDay>,
    monitor_name: Option<String>,
}

#[derive(Serialize)]
struct StatePayload {
    days: BTreeMap<String, cache::DayTimes>,
    location_label: String,
    timezone: String,
    scale: f64,
    /// "cache" | "live" | "fallback" (frontend uses embedded Benha fallback)
    source: String,
    latitude: Option<f64>,
    longitude: Option<f64>,
    method: u32,
}

fn default_location() -> Location {
    // First run, silently: Benha, Egypt.
    Location::City {
        city: "Benha".into(),
        country: "Egypt".into(),
    }
}

/// Effective calculation method: manual override wins; auto derives
/// from the location country (city search), else cached country,
/// else timezone. Egypt stays 5.
fn effective_method(
    settings: &Settings,
    location: &Location,
    country: Option<&str>,
    timezone: Option<&str>,
) -> u32 {
    if let Some(m) = settings.calc_method {
        return m;
    }
    if let Location::City { country, .. } = location {
        return cache::method_for_country(country);
    }
    if let Some(c) = country {
        return cache::method_for_country(c);
    }
    if let Some(tz) = timezone {
        return cache::method_for_timezone(tz);
    }
    aladhan::DEFAULT_METHOD
}

/// Fetch with the effective method. Geolocation (coords) has no
/// country up front: fetch provisionally, then if the returned
/// timezone implies a different auto method, refetch once with it.
async fn fetch_effective(
    location: &Location,
    year: i32,
    month: u32,
    settings: &Settings,
) -> Result<Cache, String> {
    let method = effective_method(settings, location, None, None);
    let fresh = aladhan::fetch_cache(location, year, month, settings.asr_school, method).await?;
    if settings.calc_method.is_none() && matches!(location, Location::Coords { .. }) {
        let implied = cache::method_for_timezone(&fresh.timezone);
        if implied != method {
            return aladhan::fetch_cache(location, year, month, settings.asr_school, implied).await;
        }
    }
    Ok(fresh)
}

fn log_save_failure(what: &str, err: &str) {
    eprintln!("[meeqat] failed to save {what}: {err}");
}

/// Save `fresh` only if no location change happened since `generation`
/// was captured. Check + save are atomic under cache_lock, and
/// sync_location bumps the generation under the same lock, so a slow
/// fetch can never overwrite a newer location. Returns true if saved.
fn save_cache_guarded(state: &AppState, generation: u64, fresh: &Cache) -> bool {
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if state.generation.load(std::sync::atomic::Ordering::SeqCst) != generation {
        return false;
    }
    match state.store.save_cache(fresh) {
        Ok(()) => true,
        Err(e) => {
            log_save_failure("cache", &e);
            false
        }
    }
}

fn payload(cache: &Cache, settings: &Settings, source: &str) -> StatePayload {
    StatePayload {
        days: cache.days.clone(),
        location_label: cache.location.label(),
        timezone: cache.timezone.clone(),
        scale: settings.scale,
        source: source.into(),
        latitude: cache.latitude,
        longitude: cache.longitude,
        method: cache.method,
    }
}

/// Startup state. Cache-first so the widget works fully offline; a live
/// refresh runs in the background when the cache is usable, and is awaited
/// only when there is no usable cache. Never fabricates times: with no
/// cache and no network it returns empty days + source="fallback" and the
/// frontend shows its embedded, dated Benha fallback.
#[tauri::command]
async fn load_state(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    year: i32,
    month: u32,
    today: String,
) -> Result<StatePayload, String> {
    let settings = state.store.load_settings();
    let generation = state.generation.load(std::sync::atomic::Ordering::SeqCst);
    if let Some(cached) = state.store.load_cache() {
        let want_method = effective_method(
            &settings,
            &cached.location,
            cached.country.as_deref(),
            Some(&cached.timezone),
        );
        if cached.days.contains_key(&today)
            && cached.school == settings.asr_school
            && cached.method == want_method
        {
            // Usable offline. Refresh in background; notify frontend.
            let location = cached.location.clone();
            let bg_settings = settings.clone();
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(fresh) = fetch_effective(&location, year, month, &bg_settings).await {
                    // A location change during the refresh wins.
                    let current = handle.state::<AppState>();
                    if save_cache_guarded(&current, generation, &fresh) {
                        let _ = handle.emit(
                            "times-updated",
                            serde_json::json!({
                                "days": fresh.days,
                                "location_label": fresh.location.label(),
                                "timezone": fresh.timezone,
                            }),
                        );
                    }
                }
            });
            return Ok(payload(&cached, &settings, "cache"));
        }
        // Cache expired for today: NEVER await the network here —
        // first-open slowness (Ahmed's PC test) was this await plus
        // the frontend waiting on it before first render. Serve the
        // cache now (local calc covers today), refresh in background.
        {
            let location = cached.location.clone();
            let bg_settings = settings.clone();
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(fresh) = fetch_effective(&location, year, month, &bg_settings).await {
                    let current = handle.state::<AppState>();
                    if save_cache_guarded(&current, generation, &fresh) {
                        let _ = handle.emit(
                            "times-updated",
                            serde_json::json!({
                                "days": fresh.days,
                                "location_label": fresh.location.label(),
                                "timezone": fresh.timezone,
                            }),
                        );
                    }
                }
            });
        }
        if cached.school == settings.asr_school && cached.method == want_method {
            return Ok(payload(&cached, &settings, "cache"));
        }
        // Wrong-school/method cache + offline: empty days -> frontend
        // dashes/fallback, never wrong-method times shown as current.
        return Ok(StatePayload {
            days: BTreeMap::new(),
            location_label: cached.location.label(),
            timezone: cached.timezone.clone(),
            scale: settings.scale,
            source: "fallback".into(),
            latitude: cached.latitude,
            longitude: cached.longitude,
            method: cached.method,
        });
    }
    // First run: default Benha, silently — but never block first
    // paint on the network. Local calc renders immediately from the
    // fallback coordinates; the fetch lands via times-updated.
    {
        let bg_settings = settings.clone();
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Ok(fresh) = fetch_effective(&default_location(), year, month, &bg_settings).await
            {
                let current = handle.state::<AppState>();
                if save_cache_guarded(&current, generation, &fresh) {
                    let _ = handle.emit(
                        "times-updated",
                        serde_json::json!({
                            "days": fresh.days,
                            "location_label": fresh.location.label(),
                            "timezone": fresh.timezone,
                        }),
                    );
                }
            }
        });
    }
    Ok(StatePayload {
        days: BTreeMap::new(),
        location_label: "بنها، مصر".into(),
        timezone: "Africa/Cairo".into(),
        scale: settings.scale,
        source: "fallback".into(),
        latitude: Some(30.4668),
        longitude: Some(31.1848),
        method: effective_method(&settings, &default_location(), None, None),
    })
}

/// Change location: fetch + cache first; only on success does the new
/// location replace the old one. Errors: "offline" | "not_found" |
/// "bad_response" | "invalid_location" — frontend keeps showing old times.
#[tauri::command]
async fn sync_location(
    state: State<'_, AppState>,
    location: Location,
    year: i32,
    month: u32,
) -> Result<StatePayload, String> {
    // Bump under cache_lock so in-flight guarded saves either land
    // before this change (and get overwritten by it) or see the new
    // generation and refuse to save.
    let generation = {
        let _guard = state
            .cache_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state
            .generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            + 1
    };
    let settings = state.store.load_settings();
    let fresh = fetch_effective(&location, year, month, &settings).await?;
    if !save_cache_guarded(&state, generation, &fresh) {
        // A newer location change superseded this one while fetching;
        // its sync owns the cache and the UI update.
        return Err("superseded".into());
    }
    Ok(payload(&fresh, &settings, "live"))
}

#[tauri::command]
fn save_settings(state: State<'_, AppState>, scale: f64) -> Result<(), String> {
    // update_settings preserves autostart/tray fields (see cache.rs).
    state.store.update_settings(|s| s.scale = scale).map(|_| ())
}

/// Query real state: autostart from the OS registration (plugin
/// `is_enabled`), tray from the last successful `set_visible` apply.
fn shell_state(app: &tauri::AppHandle) -> ShellState {
    let state = app.state::<AppState>();
    let mut settings = state.store.load_settings();
    let (autostart, autostart_error) = match app.autolaunch().is_enabled() {
        Ok(actual) => {
            // Clear a stale stored error once reality matches the
            // preference again (e.g. fixed outside the app).
            if actual == settings.autostart && settings.autostart_error.is_some() {
                if let Err(e) = state.store.update_settings(|s| s.autostart_error = None) {
                    log_save_failure("settings", &e);
                }
                settings.autostart_error = None;
            }
            (actual, settings.autostart_error)
        }
        Err(e) => (settings.autostart, Some(e.to_string())),
    };
    // Bind before constructing: a mutex-guard temporary in a struct
    // field lives to end of block, past `state` (E0597, CI 51153973838).
    let tray_visible = *state
        .tray_actual
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    ShellState {
        autostart,
        tray_visible,
        autostart_error,
        tray_error: settings.tray_error,
        reminder_enabled: settings.reminder_enabled,
        asr_school: settings.asr_school,
        adhan_enabled: settings.adhan_enabled,
        adhan_prayers: settings.adhan_prayers,
        adhan_volume: settings.adhan_volume,
        prayer_notification_enabled: settings.prayer_notification_enabled,
        dst_mode: settings.dst_mode,
        calc_method: settings.calc_method,
        language: settings.language,
        offsets: settings.offsets,
        hijri_adjust: settings.hijri_adjust,
        muezzin: settings.muezzin,
        theme: settings.theme,
        font_scale: settings.font_scale,
        ramadan_mode: settings.ramadan_mode,
        ramadan_reminder: settings.ramadan_reminder,
        high_lat_rule: settings.high_lat_rule,
        shortcut_toggle: settings.shortcut_toggle,
        shortcut_stop: settings.shortcut_stop,
        shortcut_error: settings.shortcut_error,
        update_auto_check: settings.update_auto_check,
        version: env!("CARGO_PKG_VERSION").to_string(),
        tracking_enabled: settings.tracking_enabled,
        tracking: settings.tracking,
        monitor_name: settings.monitor_name,
    }
}

/// Reflect real state in the tray menu checkmarks.
fn sync_tray_checks(app: &tauri::AppHandle) {
    let shell = shell_state(app);
    let state = app.state::<AppState>();
    let autostart_item = state
        .autostart_item
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    if let Some(item) = autostart_item {
        let _ = item.set_checked(shell.autostart);
    }
    let tray_item = state
        .tray_item
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    if let Some(item) = tray_item {
        let _ = item.set_checked(shell.tray_visible);
    }
}

/// Enable/disable OS autostart, then verify by querying the plugin and
/// persist preference + any failure. Never assumes success.
fn apply_autostart(app: &tauri::AppHandle, enabled: bool) -> ShellState {
    let manager = app.autolaunch();
    let result = if enabled {
        manager.enable()
    } else {
        manager.disable()
    };
    let actual = manager.is_enabled().ok();
    let error = match (&result, actual) {
        (Err(e), _) => Some(e.to_string()),
        (Ok(()), Some(a)) if a != enabled => {
            Some("autostart state did not change after toggle".to_string())
        }
        (Ok(()), None) => Some("could not verify autostart state".to_string()),
        _ => None,
    };
    let state = app.state::<AppState>();
    if let Err(e) = state.store.update_settings(|s| {
        s.autostart = enabled;
        s.autostart_registered = enabled && error.is_none();
        s.autostart_error = error;
    }) {
        log_save_failure("settings", &e);
    }
    sync_tray_checks(app);
    shell_state(app)
}

/// Show/hide the tray icon. Preference is persisted only on a
/// successful apply; failure is recorded and surfaced, and the
/// checkmark keeps showing the real (unchanged) visibility.
fn apply_tray_visible(app: &tauri::AppHandle, visible: bool) -> ShellState {
    let state = app.state::<AppState>();
    let tray = state
        .tray
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let result = match tray {
        Some(tray) => tray.set_visible(visible).map_err(|e| e.to_string()),
        None => Err("tray icon unavailable".to_string()),
    };
    match result {
        Ok(()) => {
            *state
                .tray_actual
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = visible;
            if let Err(e) = state.store.update_settings(|s| {
                s.tray_visible = visible;
                s.tray_error = None;
            }) {
                log_save_failure("settings", &e);
            }
        }
        Err(e) => {
            if let Err(save_err) = state.store.update_settings(|s| {
                s.tray_error = Some(e);
            }) {
                log_save_failure("settings", &save_err);
            }
        }
    }
    sync_tray_checks(app);
    shell_state(app)
}

#[tauri::command]
fn get_shell_state(app: tauri::AppHandle) -> ShellState {
    shell_state(&app)
}

#[tauri::command]
fn set_autostart(app: tauri::AppHandle, enabled: bool) -> ShellState {
    apply_autostart(&app, enabled)
}

#[tauri::command]
fn set_tray_visible(app: tauri::AppHandle, visible: bool) -> ShellState {
    apply_tray_visible(&app, visible)
}

/// Reminder toggle (opt-in, default off). Permission is requested
/// ONLY when enabling. Desktop plugin always grants (no OS prompt on
/// Windows/macOS); actual delivery/sound is OS-controlled and
/// unverified until Ahmed's PC test.
#[tauri::command]
fn set_reminder_enabled(app: tauri::AppHandle, enabled: bool) -> Result<ShellState, String> {
    if enabled {
        let granted = app
            .notification()
            .request_permission()
            .map(|s| s == tauri_plugin_notification::PermissionState::Granted)
            .unwrap_or(false);
        if !granted {
            return Err("permission_denied".into());
        }
    }
    let state = app.state::<AppState>();
    state
        .store
        .update_settings(|s| s.reminder_enabled = enabled)
        .inspect_err(|e| log_save_failure("settings", e))?;
    Ok(shell_state(&app))
}

/// Send the 15-minute reminder. Frontend decides timing from cached
/// times + location timezone (logic.js reminderDue); Rust validates
/// the prayer, enforces opt-in, and dedupes per prayer/day via
/// persisted settings.reminder_last (survives restart).
#[tauri::command]
fn send_reminder(app: tauri::AppHandle, prayer: String, date_key: String) -> Result<bool, String> {
    if prayer_name_ar(&prayer).is_none() {
        return Err("invalid_prayer".into());
    }
    if !cache::valid_date_key(&date_key) {
        return Err("invalid_date".into());
    }
    let dedupe = format!("{date_key}:{prayer}");
    let state = app.state::<AppState>();
    let settings = state.store.load_settings();
    if !settings.reminder_enabled || settings.reminder_last.as_deref() == Some(&dedupe) {
        return Ok(false);
    }
    let name = prayer_name(&prayer, &settings.language).unwrap_or("");
    let body = if settings.language == "en" {
        format!("{name} prayer in 15 minutes")
    } else {
        format!("صلاة {name} بعد 15 دقيقة")
    };
    app.notification()
        .builder()
        .title("ميقات")
        .body(body)
        .show()
        .map_err(|e| e.to_string())?;
    if let Err(e) = state
        .store
        .update_settings(|s| s.reminder_last = Some(dedupe))
    {
        log_save_failure("settings", &e);
    }
    Ok(true)
}

fn prayer_name_ar(prayer: &str) -> Option<&'static str> {
    prayer_name(prayer, "ar")
}

fn prayer_name(prayer: &str, lang: &str) -> Option<&'static str> {
    let idx = match prayer {
        "fajr" => 0,
        "dhuhr" => 1,
        "asr" => 2,
        "maghrib" => 3,
        "isha" => 4,
        _ => return None,
    };
    Some(match lang {
        "en" => ["Fajr", "Dhuhr", "Asr", "Maghrib", "Isha"][idx],
        "ur" => ["فجر", "ظہر", "عصر", "مغرب", "عشاء"][idx],
        "id" => ["Subuh", "Zuhur", "Asar", "Magrib", "Isya"][idx],
        "tr" => ["İmsak", "Öğle", "İkindi", "Akşam", "Yatsı"][idx],
        "fr" => ["Fajr", "Dhuhr", "Asr", "Maghrib", "Isha"][idx],
        _ => ["الفجر", "الظهر", "العصر", "المغرب", "العشاء"][idx],
    })
}

/// Adhan / at-prayer-notification / DST settings from the panel.
/// One command so the panel saves atomically; permission is
/// requested only when a notification feature is being enabled.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn set_alert_settings(
    app: tauri::AppHandle,
    adhan_enabled: bool,
    adhan_prayers: AdhanPrayers,
    adhan_volume: f64,
    prayer_notification_enabled: bool,
    dst_mode: String,
) -> Result<ShellState, String> {
    if dst_mode != "auto" && dst_mode != "on" && dst_mode != "off" {
        return Err("invalid_dst_mode".into());
    }
    if prayer_notification_enabled {
        let granted = app
            .notification()
            .request_permission()
            .map(|s| s == tauri_plugin_notification::PermissionState::Granted)
            .unwrap_or(false);
        if !granted {
            return Err("permission_denied".into());
        }
    }
    let state = app.state::<AppState>();
    state
        .store
        .update_settings(|s| {
            s.adhan_enabled = adhan_enabled;
            s.adhan_prayers = adhan_prayers;
            s.adhan_volume = adhan_volume;
            s.prayer_notification_enabled = prayer_notification_enabled;
            s.dst_mode = dst_mode;
        })
        .inspect_err(|e| log_save_failure("settings", e))?;
    Ok(shell_state(&app))
}

/// Claim the adhan slot for a prayer/day: frontend timing
/// (logic.js prayerDue, location tz + DST shift) asks Rust, which
/// enforces master + per-prayer toggles and persisted dedupe
/// BEFORE playback starts, so a restart mid-adhan never replays.
/// Returns true only for the one caller that should play.
#[tauri::command]
fn claim_adhan(app: tauri::AppHandle, prayer: String, date_key: String) -> Result<bool, String> {
    if prayer_name_ar(&prayer).is_none() {
        return Err("invalid_prayer".into());
    }
    if !cache::valid_date_key(&date_key) {
        return Err("invalid_date".into());
    }
    let dedupe = format!("{date_key}:{prayer}");
    let state = app.state::<AppState>();
    let settings = state.store.load_settings();
    if !settings.adhan_enabled
        || !settings.adhan_prayers.enabled(&prayer)
        || settings.adhan_last.as_deref() == Some(&dedupe)
    {
        return Ok(false);
    }
    if let Err(e) = state.store.update_settings(|s| s.adhan_last = Some(dedupe)) {
        log_save_failure("settings", &e);
        return Ok(false);
    }
    Ok(true)
}

/// At-prayer notification. When the adhan is playing (or about to),
/// the body tells Ahmed a click stops it, and the registered
/// "stop-adhan" action button does the same (setup registers the
/// action type + on_action handler, which emits `stop-adhan` to
/// the frontend). Plugin docs: on Windows a click is reported only
/// while the toast is on screen, not from Action Center; macOS
/// shows the action button. Nothing can force the OS to keep the
/// toast visible for the whole adhan — tray menu, widget click,
/// panel button and Esc are the always-available stop paths.
#[tauri::command]
fn send_prayer_notification(
    app: tauri::AppHandle,
    prayer: String,
    date_key: String,
    adhan_playing: bool,
) -> Result<bool, String> {
    if prayer_name_ar(&prayer).is_none() {
        return Err("invalid_prayer".into());
    }
    if !cache::valid_date_key(&date_key) {
        return Err("invalid_date".into());
    }
    let dedupe = format!("{date_key}:{prayer}");
    let state = app.state::<AppState>();
    let settings = state.store.load_settings();
    if !settings.prayer_notification_enabled
        || settings.prayer_notification_last.as_deref() == Some(&dedupe)
    {
        return Ok(false);
    }
    let name = prayer_name(&prayer, &settings.language).unwrap_or("");
    let body = match (settings.language == "en", adhan_playing) {
        (true, true) => format!("Time for {name} prayer — tap to stop the adhan"),
        (true, false) => format!("Time for {name} prayer"),
        (false, true) => format!("حان وقت صلاة {name} — اضغط لإيقاف الأذان"),
        (false, false) => format!("حان وقت صلاة {name}"),
    };
    app.notification()
        .builder()
        .title("ميقات")
        .body(body)
        .action_type_id("adhan")
        .extra("kind", "adhan")
        .show()
        .map_err(|e| e.to_string())?;
    if let Err(e) = state
        .store
        .update_settings(|s| s.prayer_notification_last = Some(dedupe))
    {
        log_save_failure("settings", &e);
    }
    Ok(true)
}

/// Change Asr school: refetch current location with the new school
/// FIRST; setting + cache only change on success, so offline failure
/// keeps the old (consistent) setting/cache pair.
#[tauri::command]
async fn set_asr_school(
    state: State<'_, AppState>,
    school: u32,
    year: i32,
    month: u32,
) -> Result<StatePayload, String> {
    if school > 1 {
        return Err("invalid_school".into());
    }
    let location = state
        .store
        .load_cache()
        .map(|c| c.location)
        .unwrap_or_else(default_location);
    let generation = {
        let _guard = state
            .cache_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state
            .generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            + 1
    };
    let mut probe = state.store.load_settings();
    probe.asr_school = school;
    let fresh = fetch_effective(&location, year, month, &probe).await?;
    if !save_cache_guarded(&state, generation, &fresh) {
        return Err("superseded".into());
    }
    let settings = state
        .store
        .update_settings(|s| s.asr_school = school)
        .inspect_err(|e| log_save_failure("settings", e))?;
    Ok(payload(&fresh, &settings, "live"))
}

/// Change calculation method (None = auto by country): refetch
/// current location FIRST; setting + cache only change on success,
/// so offline failure keeps the old consistent pair + panel message.
#[tauri::command]
async fn set_calc_method(
    state: State<'_, AppState>,
    method: Option<u32>,
    year: i32,
    month: u32,
) -> Result<StatePayload, String> {
    if method.is_some_and(|m| !cache::valid_method(m)) {
        return Err("invalid_method".into());
    }
    let location = state
        .store
        .load_cache()
        .map(|c| c.location)
        .unwrap_or_else(default_location);
    let generation = {
        let _guard = state
            .cache_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state
            .generation
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            + 1
    };
    let mut probe = state.store.load_settings();
    probe.calc_method = method;
    let fresh = fetch_effective(&location, year, month, &probe).await?;
    if !save_cache_guarded(&state, generation, &fresh) {
        return Err("superseded".into());
    }
    let settings = state
        .store
        .update_settings(|s| s.calc_method = method)
        .inspect_err(|e| log_save_failure("settings", e))?;
    Ok(payload(&fresh, &settings, "live"))
}

/// UI settings from the panel (language, offsets, Hijri adjustment,
/// muezzin, theme, font size). One atomic save; tray relabels live.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn set_ui_settings(
    app: tauri::AppHandle,
    language: String,
    offsets: Offsets,
    hijri_adjust: i32,
    muezzin: String,
    theme: String,
    font_scale: f64,
) -> Result<ShellState, String> {
    if !cache::LANGUAGES.contains(&language.as_str()) {
        return Err("invalid_language".into());
    }
    if theme != "dark" && theme != "light" {
        return Err("invalid_theme".into());
    }
    let state = app.state::<AppState>();
    state
        .store
        .update_settings(|s| {
            s.language = language.clone();
            s.offsets = offsets;
            s.hijri_adjust = hijri_adjust;
            s.muezzin = muezzin;
            s.theme = theme;
            s.font_scale = font_scale;
        })
        .inspect_err(|e| log_save_failure("settings", e))?;
    relabel_tray(&app, &language);
    Ok(shell_state(&app))
}

/// Feature settings: Ramadan mode/reminder, high-latitude rule,
/// global shortcuts, update auto-check. Shortcut (re)registration
/// failure is persisted + returned in shell state (panel), never silent.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn set_feature_settings(
    app: tauri::AppHandle,
    ramadan_mode: String,
    ramadan_reminder: bool,
    high_lat_rule: String,
    shortcut_toggle: String,
    shortcut_stop: String,
    update_auto_check: bool,
) -> Result<ShellState, String> {
    if !["auto", "on", "off"].contains(&ramadan_mode.as_str())
        || !["angle", "seventh", "middle"].contains(&high_lat_rule.as_str())
    {
        return Err("invalid_feature_settings".into());
    }
    let state = app.state::<AppState>();
    state
        .store
        .update_settings(|s| {
            s.ramadan_mode = ramadan_mode;
            s.ramadan_reminder = ramadan_reminder;
            s.high_lat_rule = high_lat_rule;
            s.shortcut_toggle = shortcut_toggle;
            s.shortcut_stop = shortcut_stop;
            s.update_auto_check = update_auto_check;
        })
        .inspect_err(|e| log_save_failure("settings", e))?;
    register_shortcuts(&app);
    Ok(shell_state(&app))
}

fn register_shortcuts(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    let settings = state.store.load_settings();
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let mut errors = Vec::new();
    for accel in [&settings.shortcut_toggle, &settings.shortcut_stop] {
        match accel.parse::<Shortcut>() {
            Ok(shortcut) => {
                if let Err(e) = gs.register(shortcut) {
                    errors.push(format!("{accel}: {e}"));
                }
            }
            Err(e) => errors.push(format!("{accel}: {e}")),
        }
    }
    let error = if errors.is_empty() {
        None
    } else {
        Some(errors.join("; "))
    };
    if error != settings.shortcut_error {
        if let Err(e) = state.store.update_settings(|s| s.shortcut_error = error) {
            log_save_failure("settings", &e);
        }
    }
}

/// Export settings backup JSON via save dialog (least privilege:
/// dialog + std fs in Rust, no fs capability for the frontend).
#[tauri::command]
fn export_settings(app: tauri::AppHandle) -> Result<bool, String> {
    let state = app.state::<AppState>();
    let json = cache::make_backup(&state.store.load_settings());
    let Some(path) = app
        .dialog()
        .file()
        .set_file_name("meeqat-settings.json")
        .add_filter("JSON", &["json"])
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    std::fs::write(path, json).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Import settings backup: validated envelope, then applied through
/// the same clean() path as normal settings. Autostart/tray are
/// re-applied to the OS so imported preferences take effect.
#[tauri::command]
fn import_settings(app: tauri::AppHandle) -> Result<Option<ShellState>, String> {
    let Some(path) = app
        .dialog()
        .file()
        .add_filter("JSON", &["json"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = path.into_path().map_err(|e| e.to_string())?;
    let raw = std::fs::read_to_string(path).map_err(|_| "invalid_backup".to_string())?;
    if raw.len() > 200_000 {
        return Err("invalid_backup".into());
    }
    let imported = cache::parse_backup(&raw)?;
    let state = app.state::<AppState>();
    state
        .store
        .update_settings(|s| {
            let registered = s.autostart_registered;
            *s = imported.clone();
            s.autostart_registered = registered;
            s.autostart_error = None;
            s.tray_error = None;
        })
        .inspect_err(|e| log_save_failure("settings", e))?;
    apply_autostart(&app, imported.autostart);
    apply_tray_visible(&app, imported.tray_visible);
    register_shortcuts(&app);
    relabel_tray(&app, &imported.language);
    Ok(Some(shell_state(&app)))
}

/// Open an allowlisted external link (About page). Anything else refused.
#[tauri::command]
fn open_external(app: tauri::AppHandle, url: String) -> Result<(), String> {
    const ALLOWED: &[&str] = &[
        "https://github.com/el3ssal/meeqat",
        "https://github.com/el3ssal/meeqat/releases",
        "https://ko-fi.com/el3ssal",
    ];
    if !ALLOWED.contains(&url.as_str()) {
        return Err("url_not_allowed".into());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

#[derive(Serialize)]
struct UpdateInfo {
    version: String,
    notes: Option<String>,
}

/// Check GitHub Releases latest.json. Notify-only: nothing downloads
/// or installs until install_update is called from Ahmed's click.
#[tauri::command]
async fn check_update(app: tauri::AppHandle) -> Result<Option<UpdateInfo>, String> {
    let update = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    match update {
        Some(u) => {
            let info = UpdateInfo {
                version: u.version.clone(),
                notes: u.body.clone(),
            };
            let state = app.state::<AppState>();
            *state
                .pending_update
                .lock()
                .unwrap_or_else(|p| p.into_inner()) = Some(u);
            Ok(Some(info))
        }
        None => Ok(None),
    }
}

/// Download + install the pending signed update in place (same
/// product name/identifier + NSIS currentUser: replaces the same
/// install folder, never a second program), then relaunch.
#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    let update = {
        let state = app.state::<AppState>();
        let taken = state
            .pending_update
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take();
        taken
    }
    .ok_or("no_pending_update")?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    app.restart();
}

/// Prayer self-tracking: opt-in toggle + today's checks + reset.
/// Stored locally in settings.json (thus in backups); no cloud.
#[tauri::command]
fn set_tracking(
    app: tauri::AppHandle,
    enabled: bool,
    date_key: Option<String>,
    day: Option<TrackingDay>,
    reset: bool,
) -> Result<ShellState, String> {
    if let Some(dk) = &date_key {
        if !cache::valid_date_key(dk) {
            return Err("invalid_date".into());
        }
    }
    let state = app.state::<AppState>();
    state
        .store
        .update_settings(|s| {
            s.tracking_enabled = enabled;
            if reset {
                s.tracking.clear();
            }
            if let (Some(dk), Some(day)) = (&date_key, day) {
                s.tracking.insert(dk.clone(), day);
            }
        })
        .inspect_err(|e| log_save_failure("settings", e))?;
    Ok(shell_state(&app))
}

#[derive(Serialize)]
struct MonitorInfo {
    name: String,
    primary: bool,
    width: u32,
    height: u32,
}

#[tauri::command]
fn list_monitors(app: tauri::AppHandle) -> Vec<MonitorInfo> {
    let Some(window) = app.get_webview_window("main") else {
        return Vec::new();
    };
    let primary = window
        .primary_monitor()
        .ok()
        .flatten()
        .and_then(|m| m.name().cloned());
    window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| MonitorInfo {
            name: m.name().cloned().unwrap_or_default(),
            primary: primary.as_deref() == m.name().map(|n| n.as_str()),
            width: m.size().width,
            height: m.size().height,
        })
        .collect()
}

/// Pin widget to a monitor by name (None = automatic). Moves the
/// window onto that monitor, clamped inside it; remembered across
/// restarts, primary fallback if disconnected (setup restore).
#[tauri::command]
fn set_monitor(app: tauri::AppHandle, name: Option<String>) -> Result<ShellState, String> {
    let state = app.state::<AppState>();
    state
        .store
        .update_settings(|s| s.monitor_name = name.clone())
        .inspect_err(|e| log_save_failure("settings", e))?;
    if let Some(name) = &name {
        move_to_monitor(&app, name);
    }
    Ok(shell_state(&app))
}

fn move_to_monitor(app: &tauri::AppHandle, name: &str) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    let monitors = window.available_monitors().unwrap_or_default();
    let Some(monitor) = monitors
        .iter()
        .find(|m| m.name().map(|n| n.as_str()) == Some(name))
        .or_else(|| monitors.first())
    else {
        return false;
    };
    let mpos = monitor.position();
    let msize = monitor.size();
    let wsize = window
        .outer_size()
        .unwrap_or(tauri::PhysicalSize::new(880, 494));
    let pos = window
        .outer_position()
        .unwrap_or(tauri::PhysicalPosition::new(mpos.x, mpos.y));
    let x = pos.x.clamp(
        mpos.x,
        mpos.x + (msize.width as i32 - wsize.width as i32).max(0),
    );
    let y = pos.y.clamp(
        mpos.y,
        mpos.y + (msize.height as i32 - wsize.height as i32).max(0),
    );
    // If currently on another monitor, land at same relative offset.
    let on_target = pos.x >= mpos.x
        && pos.x < mpos.x + msize.width as i32
        && pos.y >= mpos.y
        && pos.y < mpos.y + msize.height as i32;
    let (x, y) = if on_target {
        (x, y)
    } else {
        (mpos.x + 40, mpos.y + 40)
    };
    window
        .set_position(Position::Physical(PhysicalPosition::new(x, y)))
        .is_ok()
}

fn show_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        // Unminimize + focus so a tray/second-launch show is never
        // invisibly behind a maximized app; the Focused(false)
        // handler re-asserts always-on-bottom after focus loss.
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn toggle_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        } else {
            show_window(app);
        }
    }
}

fn quit_app(app: &tauri::AppHandle) {
    // Explicit save: close-to-tray + exit may skip the plugin's
    // on-close hook.
    use tauri_plugin_window_state::{AppHandleExt, StateFlags};
    // Never persist VISIBLE: hide -> quit -> relaunch must not restore
    // an invisible window (lockout when the tray icon is hidden).
    let _ = app.save_window_state(StateFlags::all() & !StateFlags::VISIBLE);
    app.exit(0);
}

#[tauri::command]
fn hide_widget(app: tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
}

#[tauri::command]
fn quit_widget(app: tauri::AppHandle) {
    quit_app(&app);
}

/// Open (or focus) the separate settings window: large, centered,
/// ~70% of the monitor (clamped), NOT maximized, native decorations
/// (minimize/maximize/close + OS rounded corners where the OS
/// provides them — Windows 11/macOS yes, Windows 10/Linux vary),
/// non-modal: the widget keeps running behind it and clicking
/// elsewhere is never blocked. Single instance: re-clicking the
/// pin/tray item focuses the existing window.
fn open_settings_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("settings") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    // Size from the widget's monitor so it opens where he is looking.
    let (mut width, mut height) = (1180.0_f64, 780.0_f64);
    if let Some(main) = app.get_webview_window("main") {
        if let Ok(Some(monitor)) = main.current_monitor() {
            let factor = monitor.scale_factor();
            let size = monitor.size();
            let mw = size.width as f64 / factor;
            let mh = size.height as f64 / factor;
            width = (mw * 0.7).clamp(760.0, mw * 0.92);
            height = (mh * 0.72).clamp(560.0, mh * 0.92);
        }
    }
    let lang = app.state::<AppState>().store.load_settings().language;
    let title = match lang.as_str() {
        "en" => "Meeqat — Settings",
        "ur" => "Meeqat — ترتیبات",
        "id" => "Meeqat — Pengaturan",
        "tr" => "Meeqat — Ayarlar",
        "fr" => "Meeqat — Paramètres",
        _ => "ميقات — الإعدادات",
    };
    let built = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
        .title(title)
        .inner_size(width, height)
        .min_inner_size(720.0, 520.0)
        .center()
        .decorations(true)
        .resizable(true)
        .maximizable(true)
        .minimizable(true)
        .skip_taskbar(false)
        .always_on_bottom(false)
        .visible_on_all_workspaces(false)
        .transparent(false)
        .shadow(true)
        .focused(true)
        .build();
    if let Err(e) = built {
        eprintln!("[meeqat] settings window failed to open: {e}");
    }
}

/// Async on purpose: a sync command runs on the main thread and
/// building a WebviewWindow there deadlocks on Windows — the frame
/// appears white/blank, the webview never loads and even the close
/// button stops responding (Ahmed's PC test, 22 Dec 2026).
#[tauri::command]
async fn open_settings(app: tauri::AppHandle) {
    open_settings_window(&app);
}

/// Resize from Rust: JS setSize on a non-resizable frameless window
/// was silently ignored on Windows, so text scaled but the frame
/// stayed (Ahmed's PC test). Rust set_size moves both together.
#[tauri::command]
fn resize_widget(app: tauri::AppHandle, scale: f64) {
    let scale = scale.clamp(0.35, 2.5);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(
            (880.0 * scale).round(),
            (494.0 * scale).round(),
        )));
    }
}

/// Settings window saved something: tell the widget to re-read shell
/// state + times so changes apply live (non-modal window).
#[tauri::command]
fn notify_settings_changed(app: tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.emit("settings-changed", ());
    }
}

/// Stop adhan playback from the settings window (playback lives in
/// the widget webview).
#[tauri::command]
fn stop_adhan(app: tauri::AppHandle) {
    let _ = app.emit("stop-adhan", ());
}

pub fn run() {
    tauri::Builder::default()
        // Second launch while running: show the widget (never hide it).
        // This is the regain-control path when the tray icon is hidden;
        // the saved tray preference is not touched.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_window(app);
        }))
        // Official autostart plugin, Rust-side only (the frontend calls
        // our own commands, so no autostart capability permissions are
        // granted). macOS uses the builder default: LaunchAgent plist.
        // app_name is the entry name shown in Windows Startup settings /
        // Task Manager.
        // Rust-side only: frontend calls our own commands, so no
        // notification capability permissions are granted.
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state != ShortcutState::Pressed { return; }
                    let settings = app.state::<AppState>().store.load_settings();
                    if settings.shortcut_toggle.parse::<Shortcut>().ok().as_ref() == Some(shortcut) {
                        toggle_window(app);
                    } else if settings.shortcut_stop.parse::<Shortcut>().ok().as_ref() == Some(shortcut) {
                        let _ = app.emit("stop-adhan", ());
                    }
                })
                .build(),
        )
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name("Meeqat")
                .build(),
        )
        // VISIBLE excluded for the same lockout reason as quit_app.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_filter(|label| label == "main")
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                .build(),
        )
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            app.manage(AppState {
                store: Store::new(dir),
                generation: std::sync::atomic::AtomicU64::new(0),
                cache_lock: Mutex::new(()),
                tray: Mutex::new(None),
                tray_actual: Mutex::new(true),
                autostart_item: Mutex::new(None),
                tray_item: Mutex::new(None),
                toggle_item: Mutex::new(None),
                stop_item: Mutex::new(None),
                quit_item: Mutex::new(None),
                settings_item: Mutex::new(None),
                pending_update: Mutex::new(None),
            });
            let handle = app.handle().clone();
            let settings = handle.state::<AppState>().store.load_settings();

            if let Some(window) = app.get_webview_window("main") {
                // Sits on the desktop, below other windows. Tauri config
                // also sets alwaysOnBottom; this re-asserts at runtime.
                let _ = window.set_always_on_bottom(true);
                // Clamp a restored position so the grown 880x494 base
                // window (x saved scale) never starts off-screen.
                let monitor = window
                    .current_monitor()
                    .ok()
                    .flatten()
                    .or_else(|| window.primary_monitor().ok().flatten());
                if let (Some(monitor), Ok(pos), Ok(factor)) =
                    (monitor, window.outer_position(), window.scale_factor())
                {
                    // Clamp scale so the window can never exceed the
                    // monitor (scale 2 = 1760x988 on a small screen);
                    // persisted so load_state hands the frontend the
                    // clamped value.
                    let msize0 = monitor.size();
                    let max_scale = (msize0.width as f64 / (880.0 * factor))
                        .min(msize0.height as f64 / (494.0 * factor));
                    let scale = settings.scale.min(max_scale.max(0.35));
                    if scale < settings.scale {
                        let store = &handle.state::<AppState>().store;
                        if let Err(e) = store.update_settings(|s| s.scale = scale) {
                            log_save_failure("settings", &e);
                        }
                    }
                    let want_w = (880.0 * scale * factor) as i32;
                    let want_h = (494.0 * scale * factor) as i32;
                    let mpos = monitor.position();
                    let msize = monitor.size();
                    let max_x = mpos.x + (msize.width as i32 - want_w).max(0);
                    let max_y = mpos.y + (msize.height as i32 - want_h).max(0);
                    let x = pos.x.clamp(mpos.x, max_x);
                    let y = pos.y.clamp(mpos.y, max_y);
                    if x != pos.x || y != pos.y {
                        let _ =
                            window.set_position(Position::Physical(PhysicalPosition::new(x, y)));
                    }
                }
            }

            // Notification stop-adhan action: button + body tap both
            // stop playback (frontend listens for `stop-adhan`).
            // Registered before any notification can be sent, or the
            // plugin would not show/report actions at all.
            {
                let action = tauri_plugin_notification::ActionType::builder("adhan")
                    .actions(vec![tauri_plugin_notification::Action::builder(
                        "stop-adhan",
                        "إيقاف الأذان",
                    )
                    .build()])
                    .build();
                if let Err(e) = handle.notification().register_action_types(vec![action]) {
                    eprintln!("[meeqat] notification action registration failed: {e}");
                }
                let emit_handle = handle.clone();
                if let Err(e) = handle.notification().on_action(move |performed| {
                    let is_adhan = performed
                        .notification()
                        .map(|n| {
                            n.extra().get("kind").and_then(|v| v.as_str()) == Some("adhan")
                        })
                        .unwrap_or(false);
                    if performed.action_id() == "stop-adhan"
                        || (performed.action_id() == "tap" && is_adhan)
                    {
                        let _ = emit_handle.emit("stop-adhan", ());
                    }
                }) {
                    eprintln!("[meeqat] notification on_action failed: {e}");
                }
            }

            // Tray menu: show/hide, autostart + tray-icon toggles with
            // checkmarks reflecting real state, quit. Same Arabic
            // labels as the widget right-click menu.
            let l = labels(&settings.language);
            let toggle = MenuItem::with_id(app, "toggle", l[0], true, None::<&str>)?;
            let autostart_item = CheckMenuItem::with_id(
                app,
                "autostart",
                l[1],
                true,
                handle
                    .autolaunch()
                    .is_enabled()
                    .unwrap_or(settings.autostart),
                None::<&str>,
            )?;
            let tray_item = CheckMenuItem::with_id(
                app,
                "tray_visible",
                l[2],
                true,
                settings.tray_visible,
                None::<&str>,
            )?;
            let stop_adhan = MenuItem::with_id(app, "stop_adhan", l[3], true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", l[4], true, None::<&str>)?;
            let settings_item =
                MenuItem::with_id(app, "settings", l[5], true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &toggle,
                    &settings_item,
                    &stop_adhan,
                    &autostart_item,
                    &tray_item,
                    &quit,
                ],
            )?;
            {
                let state = handle.state::<AppState>();
                *state
                    .autostart_item
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) =
                    Some(autostart_item.clone());
                *state
                    .tray_item
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(tray_item.clone());
                *state
                    .toggle_item
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(toggle.clone());
                *state
                    .stop_item
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(stop_adhan.clone());
                *state
                    .quit_item
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(quit.clone());
                *state
                    .settings_item
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) =
                    Some(settings_item.clone());
            }
            let mut tray = TrayIconBuilder::new()
                .menu(&menu)
                .show_menu_on_left_click(false)
                .tooltip("Meeqat — ميقات")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "toggle" => toggle_window(app),
                    // Toggle against the real OS state, not the checkmark.
                    "autostart" => {
                        let actual = app.autolaunch().is_enabled().unwrap_or_else(|_| {
                            app.state::<AppState>().store.load_settings().autostart
                        });
                        apply_autostart(app, !actual);
                    }
                    "tray_visible" => {
                        let actual = shell_state(app).tray_visible;
                        apply_tray_visible(app, !actual);
                    }
                    "stop_adhan" => {
                        let _ = app.emit("stop-adhan", ());
                    }
                    "settings" => {
                        let app = app.clone();
                        std::thread::spawn(move || open_settings_window(&app));
                    }
                    "quit" => quit_app(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_window(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            let tray = tray.build(app)?;
            {
                let state = handle.state::<AppState>();
                *state
                    .tray
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(tray);
            }

            // Autostart ON by default from first run: register only
            // until registration has succeeded once (first run /
            // migration / retry after a recorded failure). After that,
            // an OS-level opt-out (Windows Settings / Task Manager,
            // macOS Login Items) is respected and never overridden.
            // An explicit in-app opt-out is enforced if a registration
            // reappears.
            let settings_corrupt = handle.state::<AppState>().store.settings_file_corrupt();
            if settings_corrupt {
                // Existing-but-corrupt settings: the user's real
                // autostart/tray choices are unknowable, so never
                // auto-register on defaults (audit M7). The file is
                // left in place; the next explicit toggle rewrites it.
                eprintln!(
                    "[meeqat] settings.json exists but is corrupt;                      skipping autostart auto-registration"
                );
            } else if settings.autostart && !settings.autostart_registered {
                apply_autostart(&handle, true);
            } else if !settings.autostart && handle.autolaunch().is_enabled().unwrap_or(false) {
                apply_autostart(&handle, false);
            }
            // Tray visibility preference (default visible). Failure is
            // recorded in settings and shown in the location panel.
            apply_tray_visible(&handle, settings.tray_visible);
            register_shortcuts(&handle);
            if let Some(name) = &settings.monitor_name {
                move_to_monitor(&handle, name);
            }
            // DESKTOP PIN (Windows): parent the widget into Explorer's
            // WorkerW so Show Desktop / swipe-down cannot hide it.
            // Must run after all setup positioning (child coordinates
            // become parent-relative). No-op off Windows; falls back
            // to always-on-bottom if WorkerW is unavailable. See
            // src/desktop.rs for risks.
            if let Some(window) = app.get_webview_window("main") {
                desktop::pin_widget_to_desktop(&window);
            }
            sync_tray_checks(&handle);
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // Closing the WIDGET hides to tray instead of quitting.
            // The settings window closes for real (reopening recreates
            // it); it is non-modal and never blocks the widget.
            WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                api.prevent_close();
                let _ = window.hide();
            }
            // NOTE: no always-on-bottom re-assert on focus loss: it
            // fired mid-drag on Windows and froze the widget in place
            // (Ahmed's PC test). Desktop pinning (desktop.rs) owns
            // z-order now; show_window re-asserts on explicit show.
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            load_state,
            sync_location,
            save_settings,
            get_shell_state,
            set_autostart,
            set_tray_visible,
            set_reminder_enabled,
            send_reminder,
            set_alert_settings,
            claim_adhan,
            send_prayer_notification,
            set_asr_school,
            set_calc_method,
            set_ui_settings,
            set_feature_settings,
            export_settings,
            import_settings,
            open_external,
            check_update,
            install_update,
            set_tracking,
            list_monitors,
            set_monitor,
            hide_widget,
            quit_widget,
            open_settings,
            resize_widget,
            notify_settings_changed,
            stop_adhan
        ])
        .build(tauri::generate_context!())
        .expect("error while building Meeqat")
        .run(|app_handle, event| {
            // macOS relaunch/Dock click while running arrives here,
            // not via single-instance: show the widget (tray-hidden
            // regain-control path). Variant exists on macOS only.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show_window(app_handle);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app_handle, event);
        });
}
