mod aladhan;
mod cache;

use cache::{Cache, Location, Settings, Store};
use serde::Serialize;
use std::collections::BTreeMap;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, State, WindowEvent,
};

struct AppState {
    store: Store,
    /// Bumped on every explicit location change; background refreshes
    /// capture it and refuse to overwrite a newer location.
    generation: std::sync::atomic::AtomicU64,
}

#[derive(Serialize)]
struct StatePayload {
    days: BTreeMap<String, cache::DayTimes>,
    location_label: String,
    timezone: String,
    form: String,
    scale: f64,
    /// "cache" | "live" | "fallback" (frontend uses embedded Benha fallback)
    source: String,
}

fn default_location() -> Location {
    // First run, silently: Benha, Egypt.
    Location::City { city: "Benha".into(), country: "Egypt".into() }
}

fn payload(cache: &Cache, settings: &Settings, source: &str) -> StatePayload {
    StatePayload {
        days: cache.days.clone(),
        location_label: cache.location.label(),
        timezone: cache.timezone.clone(),
        form: settings.form.clone(),
        scale: settings.scale,
        source: source.into(),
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
    if let Some(cached) = state.store.load_cache() {
        if cached.days.contains_key(&today) {
            let generation = state
                .generation
                .load(std::sync::atomic::Ordering::SeqCst);
            // Usable offline. Refresh in background; notify frontend.
            let location = cached.location.clone();
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(fresh) = aladhan::fetch_cache(&location, year, month).await {
                    // A location change during the refresh wins.
                    let current = handle.state::<AppState>();
                    if current
                        .generation
                        .load(std::sync::atomic::Ordering::SeqCst)
                        != generation
                    {
                        return;
                    }
                    if current.store.save_cache(&fresh).is_ok() {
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
        // Cache expired for today: try live, else hand back the stale cache
        // (frontend renders dashes rather than invented times).
        if let Ok(fresh) = aladhan::fetch_cache(&cached.location, year, month).await {
            let _ = state.store.save_cache(&fresh);
            return Ok(payload(&fresh, &settings, "live"));
        }
        return Ok(payload(&cached, &settings, "cache"));
    }
    // First run: default Benha, silently.
    match aladhan::fetch_cache(&default_location(), year, month).await {
        Ok(fresh) => {
            let _ = state.store.save_cache(&fresh);
            Ok(payload(&fresh, &settings, "live"))
        }
        Err(_) => Ok(StatePayload {
            days: BTreeMap::new(),
            location_label: "بنها، مصر".into(),
            timezone: "Africa/Cairo".into(),
            form: settings.form,
            scale: settings.scale,
            source: "fallback".into(),
        }),
    }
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
    state
        .generation
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let fresh = aladhan::fetch_cache(&location, year, month).await?;
    state.store.save_cache(&fresh)?;
    let settings = state.store.load_settings();
    Ok(payload(&fresh, &settings, "live"))
}

#[tauri::command]
fn save_settings(state: State<'_, AppState>, form: String, scale: f64) -> Result<(), String> {
    state.store.save_settings(&Settings { form, scale })
}

fn toggle_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        } else {
            let _ = window.show();
            // Re-assert desktop level after showing (see MASTER.md limits).
            let _ = window.set_always_on_bottom(true);
        }
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            toggle_window(app);
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            app.manage(AppState {
                store: Store::new(dir),
                generation: std::sync::atomic::AtomicU64::new(0),
            });

            if let Some(window) = app.get_webview_window("main") {
                // Sits on the desktop, below other windows. Tauri config
                // also sets alwaysOnBottom; this re-asserts at runtime.
                let _ = window.set_always_on_bottom(true);
            }

            // Tray: show/hide + quit.
            let toggle = MenuItem::with_id(app, "toggle", "إظهار / إخفاء", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "خروج", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&toggle, &quit])?;
            let mut tray = TrayIconBuilder::new()
                .menu(&menu)
                .show_menu_on_left_click(false)
                .tooltip("Meeqat — ميقات")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "toggle" => toggle_window(app),
                    "quit" => {
                        // Explicit save: close-to-tray + exit may skip
                        // the plugin's on-close hook.
                        use tauri_plugin_window_state::{AppHandleExt, StateFlags};
                        let _ = app.save_window_state(StateFlags::all());
                        app.exit(0);
                    }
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
            tray.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| match event {
            // Closing hides to tray instead of quitting.
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
            }
            // Clicking the widget must not leave it floating above apps:
            // re-assert always-on-bottom when it loses focus.
            WindowEvent::Focused(false) => {
                let _ = window.set_always_on_bottom(true);
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![load_state, sync_location, save_settings])
        .run(tauri::generate_context!())
        .expect("error while running Meeqat");
}
