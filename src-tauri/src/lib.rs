mod aladhan;
mod cache;
mod desktop;
mod selftest;

use cache::{AdhanPrayers, Cache, Location, Offsets, SavedLocation, Settings, Store, TrackingDay};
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
use tauri_plugin_global_shortcut::{
    Code, GlobalShortcutExt as _, Modifiers, Shortcut, ShortcutState,
};
use tauri_plugin_notification::NotificationExt as _;
use tauri_plugin_opener::OpenerExt as _;
use tauri_plugin_updater::UpdaterExt as _;

/// Error-ignoring stderr log line (round 16, suspected item;
/// same pattern as desktop.rs `log_line`). `eprintln!` PANICS
/// when stderr is broken (launched from a terminal that has
/// since closed), and every log site in this file sits on a
/// "log and continue" path — setup, widget recreation, the
/// notify worker's immediate emit, import post-apply steps,
/// save-failure reporting — where that panic would abort the
/// NEXT step (the settings broadcast never emits, the
/// recreate retry is never scheduled, setup dies) instead of
/// merely losing a log line. Logging must never be fatal, so
/// production code logs through this macro only; the write
/// result is deliberately discarded.
macro_rules! log_line {
    ($($arg:tt)*) => {{
        use std::io::Write as _;
        let _ = writeln!(std::io::stderr(), $($arg)*);
    }};
}

/// Which update operation owns the pending-update slot.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UpdateOp {
    Idle,
    Checking,
    Installing,
}

/// key -> (generation, fire time, gate reservation token)
/// for live background-retry waiters (see
/// AppState::bg_retry_pending).
type BgRetryPending = std::collections::BTreeMap<String, (u64, std::time::Instant, Option<u64>)>;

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
    /// The ONE update operation in flight (check XOR install),
    /// claimed atomically under this mutex (audit round 4, simple
    /// item): the old pair of AtomicBools with claim-then-recheck
    /// on both sides could make a racing check AND install both
    /// back out. A second click gets a clear "update_checking" /
    /// "update_installing" instead of racing the pending slot.
    update_op: Mutex<UpdateOp>,
    /// Serializes dedupe check-then-persist (reminder / adhan /
    /// prayer notification) so two concurrent calls can never
    /// both pass the persisted-key check and double-fire
    /// (audit round 4, simple item).
    dedupe_lock: Mutex<()>,
    /// Notification/adhan/update dedupe keys claimed but not yet
    /// persisted (round 6, simple item): the claim is atomic
    /// under dedupe_lock, but notification.show() and the
    /// marker file write happen AFTER releasing it, so a slow
    /// OS toast / disk never blocks other dedupe callers on
    /// the main thread. A concurrent duplicate sees the
    /// in-flight key and returns false; the persisted marker
    /// takes over once the write lands.
    dedupe_inflight: Mutex<std::collections::BTreeSet<String>>,
    /// Serializes autostart/tray OS applies (round 6, item 3)
    /// AND shell_state reads (round 8, simple item 5): an
    /// import post-apply step re-checks the stored value and
    /// applies under this lock, so a tray-menu toggle landing
    /// between check and apply cannot be overwritten, and a
    /// shell read never stamps a stale actual state newest.
    shell_apply_lock: Mutex<()>,
    /// Background-retry wait threads currently alive, key ->
    /// generation (audit round 4, item 4): at most one waiter
    /// per fetch identity, capped, so an explicit/partial retry
    /// that loses the fetch-gate claim still waits and fires
    /// instead of being silently dropped — without unbounded
    /// threads when retries pile up.
    /// key -> (generation, scheduled fire time, gate
    /// reservation token). The fire time lets a later retry
    /// that finds this waiter already covering it reserve
    /// the fetch gate until the waiter fires instead of
    /// freeing it for a duplicate fetch (round 9, simple
    /// item 8). The token is carried across replacement
    /// (round 15): a superseded waiter's gate reservation
    /// belongs to its successor, so the successor's exit
    /// transfers/releases it instead of the gate opening
    /// early or stranding until the successor's fire time.
    bg_retry_pending: Mutex<BgRetryPending>,
    /// Live retry-waiter threads, reserved BEFORE a waiter
    /// slot is claimed (round 15): the pending map caps
    /// identities, but rapid replacement could leave more
    /// than BG_RETRY_MAX_WAITERS threads alive inside their
    /// final sleep chunk. This counter caps the threads
    /// themselves; an RAII guard held by the waiter closure
    /// releases the reservation on every exit, including a
    /// failed spawn (the closure is dropped).
    bg_retry_live: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    /// Owner claim for settings-window creation (round 12:
    /// was a mutex held across build+retry sleeps, blocking
    /// every other opener and the async executor; now an
    /// owner token like recreation — the builder holds no
    /// lock, other openers poll for the window and focus it).
    settings_opening_owner: std::sync::atomic::AtomicU64,
    settings_opening_next_token: std::sync::atomic::AtomicU64,
    /// Background-refresh gate: per-key NEXT-ALLOWED-CLAIM
    /// deadline (key -> Instant). load_state is called on every
    /// settings save (notify -> refreshState); the same
    /// location/method/school/month is fetched at most once per
    /// BG_FETCH_MIN_INTERVAL, and never twice concurrently. First
    /// load (empty gate) always fetches. A map, not a single
    /// slot: alternating two identities must not cancel each
    /// other's cooldown (audit round 2, item 13). Deadlines, not
    /// claim timestamps: releasing for a retry stores `now +
    /// delay` instead of backdating a timestamp with checked_sub,
    /// which failed on a freshly booted machine and poisoned the
    /// gate for the full window (audit round 3, item 7).
    bg_fetch_gate: Mutex<std::collections::BTreeMap<String, BgFetchClaim>>,
    /// One settings transfer at a time (audit round 5, item 5):
    /// export and import share this slot, claimed atomically, so
    /// a double-click (or export racing import) can never open
    /// two dialogs / apply two backups over each other. The
    /// occupant name ("export" | "import") makes the refusal
    /// code specific. Guarded by a drop guard in each command.
    settings_transfer: Mutex<Option<&'static str>>,
    /// Serializes register_shortcuts (audit round 5, item 10):
    /// unregister_all + register from a feature save racing an
    /// import's post-apply registration could unregister the
    /// other's shortcuts or store a spurious duplicate error.
    shortcuts_lock: Mutex<()>,
    /// Count of imports whose settings were APPLIED this
    /// session (audit round 5, item 5): a sync_location that
    /// started before an import landed must not retry-win over
    /// the imported location after being superseded by it.
    import_applied_count: std::sync::atomic::AtomicU64,
    /// Count of explicit location choices APPLIED this session
    /// (round 9, important item 1): bumped atomically (under
    /// cache_lock, with the apply) by every successful
    /// sync_location apply and every applied import. A
    /// sync_location retry loop captures it at start; if it
    /// changed for any reason other than this sync's own apply,
    /// a NEWER explicit choice (B) won while this sync (A) was
    /// in flight, and A must never retry-win over B — the old
    /// loop treated B's supersede like a school/method race
    /// and re-applied A over B.
    location_choice_count: std::sync::atomic::AtomicU64,
    /// Shortcut registration error whose settings write was
    /// refused while an import held the slot (round 9, simple
    /// item 7): (toggle, stop, error) for the pair it was
    /// computed from. shell_state overlays it while the pair
    /// still matches and flushes it to disk once the import
    /// slot is free, so an aborted import no longer loses it.
    pending_shortcut_error: Mutex<Option<(String, String, Option<String>)>>,
    /// A successful import repaired settings that were corrupt
    /// at session start (audit round 5, simple item): export
    /// stops being refused for the rest of the session once
    /// the on-disk settings file is valid again (see
    /// ensure_exportable_settings).
    export_repaired: std::sync::atomic::AtomicBool,
    /// Why enabling the at-prayer notification failed
    /// (permission denied on the off->on transition), shown
    /// next to that toggle instead of blocking the whole alert
    /// section (audit round 5, item 4; mirrors
    /// ramadan_reminder_error).
    prayer_notification_error: Mutex<Option<String>>,
    /// The single notify_settings_changed trailing-edge worker
    /// (audit round 5, simple item; owner token round 6,
    /// item 4): 0 = no worker, otherwise the owning worker's
    /// token. A worker only ever releases its OWN token
    /// (compare-exchange), so a finishing worker can never
    /// clear a successor's claim and let two workers run.
    notify_worker_owner: std::sync::atomic::AtomicU64,
    notify_worker_next_token: std::sync::atomic::AtomicU64,
    /// Why the Ramadan iftar reminder could not be enabled
    /// (notification permission denied), shown next to that
    /// toggle instead of blocking the whole feature section
    /// (audit round 3, item 14). Cleared on the next successful
    /// feature-settings save that resolves it.
    ramadan_reminder_error: Mutex<Option<String>>,
    /// Trailing-edge coalescing counter for notify_settings_changed.
    notify_seq: std::sync::atomic::AtomicU64,
    /// Set only by an explicit quit/restart. On Windows, an
    /// ExitRequested without this flag means the last window was
    /// destroyed (Explorer restart killing the pinned widget), and
    /// exit is prevented so the watchdog can recreate the widget.
    quitting: std::sync::atomic::AtomicBool,
    /// Last known widget visibility, so a recreated widget (Explorer
    /// restart) comes back shown/hidden exactly as it was.
    widget_visible: Mutex<bool>,
    /// Owner token of the in-flight main-window recreation
    /// (round 6, item 9): 0 = none. Released by a drop guard
    /// (compare-exchange on the token), so a panic during the
    /// build cannot freeze recreation forever and a stale
    /// guard cannot clear a successor's claim.
    recreating_main_owner: std::sync::atomic::AtomicU64,
    recreating_next_token: std::sync::atomic::AtomicU64,
    recreate_attempts: std::sync::atomic::AtomicU32,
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

/// Claim an owner slot (0 = free) for `token` (round 6,
/// items 4/9). Pure over the atomic for tests: exactly one
/// claimant wins, and only the owner can release.
fn claim_owner_slot(slot: &std::sync::atomic::AtomicU64, token: u64) -> bool {
    token != 0
        && slot
            .compare_exchange(
                0,
                token,
                std::sync::atomic::Ordering::SeqCst,
                std::sync::atomic::Ordering::SeqCst,
            )
            .is_ok()
}

fn release_owner_slot(slot: &std::sync::atomic::AtomicU64, token: u64) -> bool {
    token != 0
        && slot
            .compare_exchange(
                token,
                0,
                std::sync::atomic::Ordering::SeqCst,
                std::sync::atomic::Ordering::SeqCst,
            )
            .is_ok()
}

fn next_owner_token(counter: &std::sync::atomic::AtomicU64) -> u64 {
    loop {
        let token = counter
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
            .wrapping_add(1);
        if token != 0 {
            return token;
        }
    }
}

/// Drop guard releasing an owner slot on every exit path
/// (return, error, panic unwind) — only if still the owner.
struct OwnerGuard<'a> {
    slot: &'a std::sync::atomic::AtomicU64,
    token: u64,
}

impl Drop for OwnerGuard<'_> {
    fn drop(&mut self) {
        release_owner_slot(self.slot, self.token);
    }
}

/// Broadcast `settings-changed` to EVERY window (round 6,
/// item 1): `app.emit`, never `emit_to("main")` — the
/// settings window listens too, and a widget-originated
/// change (tracking mark, autostart/tray toggle, scale save)
/// must reach it so both windows show the same state.
/// Every influential Rust
/// command calls this itself after saving; the frontend's
/// notify_settings_changed is only a coalescing extra.
fn broadcast_settings_changed(app: &tauri::AppHandle) {
    let _ = app.emit("settings-changed", ());
}

/// Bound + sanitize text echoed inside an error (round 12):
/// command inputs (monitor name, shortcut, reminder kind)
/// and OS/plugin error strings are unbounded and may carry
/// control/bidi characters; an error must never reflect
/// megabytes or forge extra lines in the panel/log.
fn bounded_error_text(text: &str) -> String {
    let mut out: String = text
        .chars()
        .map(|c| {
            if c.is_control() || cache::is_bidi_format_control(c) {
                ' '
            } else {
                c
            }
        })
        .take(120)
        .collect();
    if text.chars().count() > 120 {
        out.push('…');
    }
    out
}

/// Refuse a settings-saving command while an import holds
/// the transfer slot (round 6, item 3): a save landing
/// mid-import would either be overwritten by the import's
/// post-apply steps or overwrite the imported values the
/// user just confirmed. Explicit code, like sync_location.
fn ensure_not_importing(state: &AppState) -> Result<(), String> {
    if import_in_progress(state) {
        Err("import_in_progress".into())
    } else {
        Ok(())
    }
}

/// May a shell OS effect (autostart/tray) run right now
/// (round 8, medium item 2)? The command-level
/// ensure_not_importing check is NOT enough: a toggle that
/// passed it before an import claimed the slot could land
/// its OS effect after the import's post-apply step, with
/// its save then refused — OS state contradicting the
/// imported preference and nothing left to repair it. The
/// check is therefore repeated INSIDE shell_apply_lock,
/// the same lock the import post-apply autostart/tray
/// steps hold while applying: either the effect+save
/// complete before the post-apply step (which then
/// re-applies the imported value over it when the save was
/// refused, or the fingerprint aborts the import when the
/// save landed), or the slot is already held and the
/// effect never runs. `allow_during_import` is true only
/// for the import's own post-apply steps. Pure for tests.
fn shell_apply_refusal(allow_during_import: bool, import_busy: bool) -> Option<&'static str> {
    if import_busy && !allow_during_import {
        Some("import_in_progress")
    } else {
        None
    }
}

/// Clamp `value` into [min, max] without ever panicking when the
/// monitor is so small (logically) that min > max: the effective
/// minimum is capped at max first (audit 2: f64::clamp panics when
/// min > max, e.g. 1366x768 at 175% scaling).
fn clamp_no_panic(value: f64, min: f64, max: f64) -> f64 {
    let hi = if max.is_finite() { max.max(0.0) } else { 0.0 };
    let lo = if min.is_finite() {
        min.clamp(0.0, hi)
    } else {
        0.0
    };
    if value.is_finite() {
        value.clamp(lo, hi)
    } else {
        lo
    }
}

/// Settings-window size for a logical monitor size: ~70%x72%,
/// preferred minimum 760x560, never above 92% of the monitor and
/// never panicking on a tiny logical screen.
fn settings_window_size(mw: f64, mh: f64) -> (f64, f64) {
    (
        clamp_no_panic(mw * 0.7, 760.0, mw * 0.92),
        clamp_no_panic(mh * 0.72, 560.0, mh * 0.92),
    )
}

// ---- Global shortcuts: disable + safety validation (audit 23) ----
//
// cache::Settings::clean() (not owned here) rewrites an empty
// shortcut to the default, so "disabled" is persisted as this
// sentinel and translated back to "" at every lib.rs boundary
// (shell_state, registration, handler, backup summary). The
// frontend contract is: "" = disabled, anything else = accelerator.
const SHORTCUT_DISABLED: &str = "meeqat:disabled";

fn decode_shortcut(stored: &str) -> String {
    let t = stored.trim();
    if t.is_empty() || t == SHORTCUT_DISABLED {
        String::new()
    } else {
        t.to_string()
    }
}

fn encode_shortcut(user_value: &str) -> String {
    let t = user_value.trim();
    if t.is_empty() || t == SHORTCUT_DISABLED {
        SHORTCUT_DISABLED.to_string()
    } else {
        t.to_string()
    }
}

/// Validate one accelerator. Ok(None) = disabled (empty). Err is a
/// clear, user-surfacable code+reason; dangerous combinations are
/// refused because a global shortcut hijacks the key system-wide:
/// bare keys / Shift-only (typing), Ctrl-or-Cmd + editing/app
/// essentials (C/V/X/Z/A/S/Y/W/T/Q/N/F/R/P/O), Alt+F4 / Alt+Tab /
/// Alt+Space, Super-only combos (OS shortcuts), and the exact
/// OS combos Ctrl+Alt+Delete / Ctrl+Shift+Escape. This list is a
/// literal mirror of `validateShortcut` in src/settings.js
/// (audit round 4, item 5): anything JS refuses, Rust refuses —
/// in particular a dangerous accelerator arriving in an imported
/// backup is neutralized here instead of being registered
/// globally and hijacking e.g. Task Manager.
///
/// The check runs on the PARSED Shortcut (mods + Code), never on the
/// raw text (audit round 2, item 10): "Ctrl+KeyC", "Control+KeyV"
/// and "CmdOrCtrl+C" all parse to the same mods/Code as "Ctrl+C"
/// (CmdOrCtrl = SUPER on macOS, CONTROL elsewhere) and are refused
/// for the real reason, not misreported as missing a modifier.
fn validate_shortcut(accel: &str) -> Result<Option<Shortcut>, String> {
    let accel = decode_shortcut(accel);
    if accel.is_empty() {
        return Ok(None);
    }
    if accel.len() > 64 {
        // Bounded echo (round 12): the input is unbounded.
        return Err(format!("invalid_shortcut: {}", bounded_error_text(&accel)));
    }
    // Round 13: a control/bidi character is refused
    // explicitly. Sanitizing it away before parse (round 12)
    // let e.g. "Ctrl+Alt+M\u{202e}" validate, then the
    // ORIGINAL was stored and Settings::clean() silently
    // cleared it to disabled with no shortcut_error — a
    // save that looked successful and registered nothing.
    // Refusing here makes every path honest: a new save
    // errors, an unchanged stored value is kept+reported by
    // resolve_feature_shortcuts, and an imported one is
    // neutralized with a summary note.
    if cache::has_unsafe_display_chars(&accel) {
        return Err(format!("invalid_shortcut: {}", bounded_error_text(&accel)));
    }
    // From here accel is <= 64 chars with no control/bidi
    // characters; bounded_error_text is now only the length
    // bound for error echoes below (round 12).
    let accel = bounded_error_text(&accel);
    let parsed = accel.parse::<Shortcut>().map_err(|e| {
        format!(
            "invalid_shortcut: {}: {}",
            bounded_error_text(&accel),
            bounded_error_text(&e.to_string())
        )
    })?;
    let ctrl = parsed.mods.contains(Modifiers::CONTROL);
    let alt = parsed.mods.contains(Modifiers::ALT);
    let shift = parsed.mods.contains(Modifiers::SHIFT);
    let sup = parsed.mods.contains(Modifiers::SUPER);
    // A real modifier is required: bare keys and Shift+key are typing.
    if !ctrl && !alt && !sup {
        return Err(format!(
            "dangerous_shortcut: {accel} (needs Ctrl, Alt or Super;              a bare or Shift-only key would hijack typing)"
        ));
    }
    // Editing/app essentials must never be hijacked system-wide.
    // Ctrl+Shift+C/V/T/N/W are included: they are the terminal
    // copy/paste and tab/window essentials. Adding Alt (Ctrl+Alt+C)
    // is a different, safe combination and stays allowed.
    const ESSENTIAL: &[Code] = &[
        Code::KeyC,
        Code::KeyV,
        Code::KeyX,
        Code::KeyZ,
        Code::KeyA,
        Code::KeyS,
        Code::KeyY,
        Code::KeyW,
        Code::KeyT,
        Code::KeyQ,
        Code::KeyN,
        Code::KeyF,
        Code::KeyR,
        Code::KeyP,
        // Ctrl+O (open file) — JS CTRL_ONLY_DANGEROUS has always
        // refused it; Rust missed it until round 4, item 5.
        Code::KeyO,
    ];
    if (ctrl || sup) && !alt && ESSENTIAL.contains(&parsed.key) {
        return Err(format!(
            "dangerous_shortcut: {accel} (Ctrl/Cmd+{:?} is an essential              copy/paste/editing or app shortcut and must not be              hijacked globally; add Alt, e.g. Ctrl+Alt+...)",
            parsed.key
        ));
    }
    if alt
        && !ctrl
        && !sup
        && [Code::F4, Code::Tab, Code::Space, Code::Escape].contains(&parsed.key)
    {
        return Err(format!(
            "dangerous_shortcut: {accel} (Alt+{:?} belongs to the OS              window manager)",
            parsed.key
        ));
    }
    // Exact OS combos, mirroring the JS canonical check
    // (`canon === 'ctrl+alt+delete' || canon ===
    // 'ctrl+shift+escape'`, audit round 4, item 5): no extra
    // modifier, exactly as JS sees it. Ctrl+Alt+Delete is the
    // Windows security screen; Ctrl+Shift+Escape opens Task
    // Manager — registering either globally would hijack it.
    if (ctrl && alt && !shift && !sup && parsed.key == Code::Delete)
        || (ctrl && shift && !alt && !sup && parsed.key == Code::Escape)
    {
        return Err(format!(
            "dangerous_shortcut: {accel} (Ctrl+Alt+Delete and              Ctrl+Shift+Escape belong to the OS)"
        ));
    }
    // Ctrl+Tab in EVERY modifier variant is tab switching
    // (round 16, simple item; literal mirror of JS
    // `if (ctrl && parsed.key === 'tab')` in
    // src/settings.js): the lists below refused Ctrl+Tab and
    // Ctrl+Alt+Tab but let Ctrl+Super+Tab (and its
    // Alt/Shift sisters) through, so an imported backup
    // could register globally what the UI refuses. No
    // Alt/Shift/Super combination rescues it.
    if ctrl && parsed.key == Code::Tab {
        return Err(format!(
            "dangerous_shortcut: {accel} (Ctrl+Tab belongs to the OS/app              tab-switching shortcuts and must not be hijacked globally)"
        ));
    }
    // Remaining OS/app essentials (audit round 5, simple
    // item; literal mirror of the JS list on the PARSED
    // shortcut): Ctrl+Tab / Ctrl+Shift+Tab (tab switching),
    // Ctrl+Escape (Start menu; Alt+Escape is in the Alt list
    // above), Ctrl+Equal/Minus/Digit0 (zoom in/out/reset),
    // and Ctrl+Alt+L (lock), Ctrl+Alt+T (terminal),
    // Ctrl+Alt+F1..F12 (TTY switching), and Ctrl+Alt+Backspace
    // (X11 Zap: terminates the X session where enabled, round
    // 14). Shift variants of the
    // same OS gesture are refused too, like the lists above.
    // Ctrl+Alt+Tab is refused in the Ctrl+Alt list below
    // (round 6).
    if ctrl
        && !alt
        && !sup
        && [
            Code::Tab,
            Code::Escape,
            Code::Equal,
            Code::Minus,
            Code::Digit0,
            // Numpad zoom keys are the same OS/app gesture
            // (round 6, simple item).
            Code::NumpadAdd,
            Code::NumpadSubtract,
            Code::Numpad0,
        ]
        .contains(&parsed.key)
    {
        return Err(format!(
            "dangerous_shortcut: {accel} (Ctrl+{:?} belongs to the OS/app              tab, Start-menu or zoom shortcuts and must not be hijacked              globally)",
            parsed.key
        ));
    }
    if ctrl
        && alt
        && !sup
        && [
            Code::KeyL,
            Code::KeyT,
            // Ctrl+Alt+Backspace is the X11 Zap session-kill
            // gesture where enabled (round 14).
            Code::Backspace,
            // Ctrl+Alt+Tab is the OS window-switcher variant
            // (round 6, simple item; was allowed before).
            Code::Tab,
            Code::F1,
            Code::F2,
            Code::F3,
            Code::F4,
            Code::F5,
            Code::F6,
            Code::F7,
            Code::F8,
            Code::F9,
            Code::F10,
            Code::F11,
            Code::F12,
        ]
        .contains(&parsed.key)
    {
        return Err(format!(
            "dangerous_shortcut: {accel} (Ctrl+Alt+{:?} belongs to the OS              lock/terminal/TTY/session shortcuts and must not be hijacked globally)",
            parsed.key
        ));
    }
    // Super alone belongs to the OS (Win+E, Win+D, Cmd+Q, ...).
    if sup && !ctrl && !alt {
        return Err(format!(
            "dangerous_shortcut: {accel} (Super/Cmd alone belongs to              the OS; add Ctrl or Alt)"
        ));
    }
    // Cmd+Alt+Esc is macOS Force Quit; hijacking it globally
    // would also block the escape hatch from a hung app.
    if sup && alt && parsed.key == Code::Escape {
        return Err(format!(
            "dangerous_shortcut: {accel} (Cmd+Alt+Esc is the OS              force-quit shortcut)"
        ));
    }
    // Windows virtual-desktop / find-computers combos:
    // Win+Ctrl+D (new desktop), Win+Ctrl+arrows (switch
    // desktop), Win+Ctrl+F (find computers).
    if sup
        && ctrl
        && [
            Code::KeyD,
            Code::KeyF,
            // Ctrl+Super+Escape (round 6, simple item).
            Code::Escape,
            Code::ArrowLeft,
            Code::ArrowRight,
            Code::ArrowUp,
            Code::ArrowDown,
        ]
        .contains(&parsed.key)
    {
        return Err(format!(
            "dangerous_shortcut: {accel} (Ctrl+Super+{:?} belongs              to the OS virtual-desktop shortcuts)",
            parsed.key
        ));
    }
    Ok(Some(parsed))
}

/// Validate the pair: each side safe, and toggle != stop (equal
/// accelerators would make the second unreachable).
fn validate_shortcut_pair(toggle: &str, stop: &str) -> Result<(), String> {
    let t = validate_shortcut(toggle)?;
    let s = validate_shortcut(stop)?;
    if t.is_some() && t == s {
        return Err(format!(
            "duplicate_shortcut: {}",
            bounded_error_text(&decode_shortcut(toggle))
        ));
    }
    Ok(())
}

/// Resolve submitted feature-section shortcuts against the
/// stored ones (audit round 3, item 14). A stored shortcut that
/// is itself invalid (hand-edited file, old backup) must not
/// block the rest of the section forever: a side submitted
/// UNCHANGED from its invalid stored value is kept as stored
/// (registration still refuses it, per register_shortcuts) and
/// reported via the returned error, while the other side and
/// the rest of the section save normally. A NEW invalid or
/// duplicate combination introduced by this save is still
/// refused outright (Err) — the frontend then retries with the
/// stored values, which this function accepts.
/// Returns (toggle_to_store, stop_to_store, shortcut_error).
fn resolve_feature_shortcuts(
    stored_toggle: &str,
    stored_stop: &str,
    new_toggle: &str,
    new_stop: &str,
) -> Result<(String, String, Option<String>), String> {
    let sides = [(stored_toggle, new_toggle), (stored_stop, new_stop)];
    let mut resolved: Vec<String> = Vec::new();
    let mut parsed: Vec<Option<Shortcut>> = Vec::new();
    let mut error: Option<String> = None;
    for (stored, new) in sides {
        match validate_shortcut(new) {
            Ok(shortcut) => {
                resolved.push(encode_shortcut(new));
                parsed.push(shortcut);
            }
            Err(e) => {
                if decode_shortcut(new) == decode_shortcut(stored) {
                    // Unchanged invalid stored value: keep it,
                    // surface the error in its place only.
                    resolved.push(stored.to_string());
                    parsed.push(None);
                    error = Some(e);
                } else {
                    return Err(e);
                }
            }
        }
    }
    if parsed[0].is_some() && parsed[0] == parsed[1] {
        let e = format!(
            "duplicate_shortcut: {}",
            bounded_error_text(&decode_shortcut(new_toggle))
        );
        let unchanged = decode_shortcut(new_toggle) == decode_shortcut(stored_toggle)
            && decode_shortcut(new_stop) == decode_shortcut(stored_stop);
        if !unchanged {
            return Err(e);
        }
        error = Some(e);
    }
    Ok((resolved[0].clone(), resolved[1].clone(), error))
}

// ---- Notification texts, all six UI languages (audit 22) ----

/// System-notification title in the UI language (round 6,
/// simple item): was a fixed Arabic «ميقات» for every
/// language. Brand name transliterated where the UI is
/// Latin-script, Arabic script for ar/ur.
fn notification_title(lang: &str) -> &'static str {
    match lang {
        "ur" => "میقات",
        "en" | "id" | "tr" | "fr" => "Meeqat",
        _ => "ميقات",
    }
}

fn reminder_body(lang: &str, name: &str) -> String {
    match lang {
        "en" => format!("{name} prayer in 15 minutes"),
        "ur" => format!("{name} کی نماز میں 15 منٹ باقی ہیں"),
        "id" => format!("Salat {name} dalam 15 menit"),
        "tr" => format!("{name} namazına 15 dakika kaldı"),
        "fr" => format!("Prière de {name} dans 15 minutes"),
        _ => format!("صلاة {name} بعد 15 دقيقة"),
    }
}

fn iftar_body(lang: &str) -> &'static str {
    match lang {
        "en" => "Iftar in 15 minutes",
        "ur" => "افطار میں 15 منٹ باقی ہیں",
        "id" => "Berbuka puasa dalam 15 menit",
        "tr" => "İftara 15 dakika kaldı",
        "fr" => "Iftar dans 15 minutes",
        _ => "الإفطار بعد 15 دقيقة",
    }
}

fn prayer_notification_body(lang: &str, name: &str, adhan_playing: bool) -> String {
    let base = match lang {
        "en" => format!("Time for {name} prayer"),
        "ur" => format!("{name} کی نماز کا وقت ہو گیا ہے"),
        "id" => format!("Waktu salat {name} telah tiba"),
        "tr" => format!("{name} namazı vakti geldi"),
        "fr" => format!("C'est l'heure de la prière de {name}"),
        _ => format!("حان وقت صلاة {name}"),
    };
    if !adhan_playing {
        return base;
    }
    let stop = match lang {
        "en" => "tap to stop the adhan",
        "ur" => "اذان روکنے کے لیے دبائیں",
        "id" => "ketuk untuk menghentikan adzan",
        "tr" => "ezanı durdurmak için dokunun",
        "fr" => "touchez pour arrêter l'adhan",
        _ => "اضغط لإيقاف الأذان",
    };
    format!("{base} — {stop}")
}

/// (Re)register the stop-adhan notification action with its label in
/// the current UI language. Called at setup and on every language
/// change / import; re-registering the same type id replaces it.
fn register_notification_actions(app: &tauri::AppHandle, lang: &str) {
    let action = tauri_plugin_notification::ActionType::builder("adhan")
        .actions(vec![tauri_plugin_notification::Action::builder(
            "stop-adhan",
            labels(lang)[3],
        )
        .build()])
        .build();
    if let Err(e) = app.notification().register_action_types(vec![action]) {
        log_line!("[meeqat] notification action registration failed: {e}");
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
    /// Snapshot stamp from the SAME counter as StatePayload
    /// (round 6, item 2), taken inside cache_lock together
    /// with the settings snapshot below: the frontend can
    /// order shell vs payload and reject whichever is older,
    /// instead of a stale shell snapshot overwriting a newer
    /// tracking/language/scale.
    generation: u64,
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
    settings_theme: String,
    font_scale: f64,
    ramadan_mode: String,
    ramadan_reminder: bool,
    high_lat_rule: String,
    shortcut_toggle: String,
    shortcut_stop: String,
    shortcut_error: Option<String>,
    /// Why enabling the Ramadan iftar reminder failed (e.g.
    /// "permission_denied"), next to that toggle only; the rest
    /// of the feature section still saved (audit round 3, 14).
    ramadan_reminder_error: Option<String>,
    /// Why enabling the at-prayer notification failed (e.g.
    /// "permission_denied"), next to that toggle only; the rest
    /// of the alert section still saved (audit round 5, item 4).
    prayer_notification_error: Option<String>,
    update_auto_check: bool,
    version: String,
    tracking_enabled: bool,
    tracking: std::collections::BTreeMap<String, TrackingDay>,
    monitor_name: Option<String>,
    /// Widget scale, so the frontend can apply an imported size
    /// without a restart (audit round 2, item 3 contract).
    scale: f64,
    /// Honest platform limitation warning (Linux Wayland session:
    /// global shortcuts / always-on-bottom / transparency are
    /// compositor-controlled), None elsewhere.
    wayland_warning: Option<String>,
    /// Applied-import counter (round 11, small 1 contract): lets
    /// the widget distinguish a cancelled import (counter
    /// unchanged since its click, slot free — its pending change
    /// may land) from an applied one (counter moved — the import
    /// wins visibly) instead of guessing from values alone.
    import_applied_count: u64,
}

/// True for a Linux Wayland session, from the session environment.
/// Pure over its inputs so it is unit-testable off Wayland.
fn is_wayland_session(session_type: Option<&str>, wayland_display: Option<&str>) -> bool {
    session_type.is_some_and(|t| t.trim().eq_ignore_ascii_case("wayland"))
        || wayland_display.is_some_and(|d| !d.trim().is_empty())
}

fn wayland_warning_text(lang: &str) -> &'static str {
    match lang {
        "ar" => {
            "جلسة Wayland: الاختصارات العامة والتثبيت أسفل النوافذ والشفافية \
             يتحكم فيها مدير النوافذ وقد لا تعمل كما في X11"
        }
        "ur" => {
            "Wayland سیشن: عالمی شارٹ کٹس، ہمیشہ نیچے رکھنا اور شفافیت \
             کمپوزیٹر کے کنٹرول میں ہیں اور محدود ہو سکتی ہیں"
        }
        "id" => {
            "Sesi Wayland: pintasan global, penyematan selalu di bawah, dan \
             transparansi dikontrol kompositor dan mungkin terbatas"
        }
        "tr" => {
            "Wayland oturumu: genel kısayollar, her zaman altta sabitleme ve \
             saydamlık birleştirici tarafından denetlenir ve sınırlı olabilir"
        }
        "fr" => {
            "Session Wayland : les raccourcis globaux, l'épinglage toujours \
             en dessous et la transparence sont contrôlés par le compositeur \
             et peuvent être limités"
        }
        _ => {
            "Wayland session: global shortcuts, always-on-bottom pinning \
             and transparency are compositor-controlled and may be limited"
        }
    }
}

fn wayland_warning(lang: &str) -> Option<String> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    let session = std::env::var("XDG_SESSION_TYPE").ok();
    let display = std::env::var("WAYLAND_DISPLAY").ok();
    if !is_wayland_session(session.as_deref(), display.as_deref()) {
        return None;
    }
    Some(wayland_warning_text(lang).to_string())
}

/// Monotonic snapshot sequence (audit round 5, item 3;
/// snapshot-bound round 6, item 2): every StatePayload AND
/// ShellState is stamped at the moment its state snapshot is
/// taken inside cache_lock — never at delivery, and never
/// after reading settings/cache unlocked. Influential
/// settings saves take the same cache_lock (see
/// update_settings_guarded), so a stamp either includes a
/// save in its snapshot or is strictly older than the stamp
/// that save's own shell/payload/broadcast produces; a stale
/// snapshot can therefore never outrank a newer explicit
/// change. One process-wide counter for every path
/// (load_state, sync, background, import, shell).
static PAYLOAD_GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn next_payload_generation() -> u64 {
    PAYLOAD_GENERATION.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1
}

/// Settings snapshot + its generation stamp, taken atomically
/// inside cache_lock (round 6, item 2). Production payload
/// paths verify the stored cache/saved location in the same
/// lock (round 7, item 2); this remains for tests.
#[cfg(test)]
fn snapshot_settings(state: &AppState) -> (Settings, u64) {
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let settings = state.store.load_settings();
    (settings, next_payload_generation())
}

/// Influential settings save under cache_lock (round 6,
/// item 2): serializes the write against snapshot stamps, so
/// no snapshot can read pre-save settings and still receive
/// a post-save stamp. NEVER call while already holding
/// cache_lock (apply_import / guarded saves write directly).
///
/// Round 7, item 13 (TOCTOU): the import-slot check runs
/// HERE, inside cache_lock — the same lock apply_import
/// applies under — so a user save that passed
/// ensure_not_importing before an import claimed the slot
/// (e.g. while waiting on a notification-permission prompt)
/// serializes either before the import apply (and the
/// fingerprint guard aborts the import) or after it, where
/// the still-held slot refuses it with `import_in_progress`
/// instead of letting it overwrite the imported section.
/// System bookkeeping that must land even during an import
/// (dedupe markers for a notification already shown, the
/// import's own post-apply steps, startup records) uses
/// update_settings_guarded_internal explicitly.
fn update_settings_guarded<F: FnOnce(&mut Settings)>(
    state: &AppState,
    mutate: F,
) -> Result<Settings, String> {
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    ensure_not_importing(state)?;
    state.store.update_settings(mutate)
}

/// Import-count check (round 12 contract): the frontend
/// captures `import_applied_count` at click / save start and
/// passes it as a MANDATORY `expected_import_count`. The
/// comparison runs inside cache_lock at write time — the
/// same lock apply_import bumps the counter under — so a
/// save that started before an import applied (e.g. while
/// waiting on a notification-permission prompt) is refused
/// instead of overwriting the imported section, while a
/// save that started after the import carries the new count
/// and lands normally. Mismatch = `code` ("superseded" for
/// user commands, "import_applied" for the scale probe,
/// whose frontend contract already names it).
fn check_import_count(state: &AppState, expected: u64, code: &str) -> Result<(), String> {
    if state
        .import_applied_count
        .load(std::sync::atomic::Ordering::SeqCst)
        != expected
    {
        Err(code.to_string())
    } else {
        Ok(())
    }
}

/// Conditional guarded save (round 7, item 1: `mutate`
/// may refuse with nothing written) + mandatory import count,
/// checked FIRST inside cache_lock (an applied import is
/// "superseded" even while its post-apply steps still hold
/// the transfer slot; a merely in-flight import with the
/// count unchanged is still `import_in_progress`).
fn update_settings_guarded_expected_checked<F: FnOnce(&mut Settings) -> Result<(), String>>(
    state: &AppState,
    expected_import_count: u64,
    code: &str,
    mutate: F,
) -> Result<Settings, String> {
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    check_import_count(state, expected_import_count, code)?;
    ensure_not_importing(state)?;
    state.store.update_settings_checked(mutate)
}

fn update_settings_guarded_expected<F: FnOnce(&mut Settings)>(
    state: &AppState,
    expected_import_count: u64,
    mutate: F,
) -> Result<Settings, String> {
    update_settings_guarded_expected_checked(state, expected_import_count, "superseded", |s| {
        mutate(s);
        Ok(())
    })
}

/// System-bookkeeping settings save under cache_lock WITHOUT
/// the import-slot refusal (round 7, item 13): dedupe
/// markers, import post-apply records and startup records
/// must persist even while an import holds the slot — they
/// are not user choices racing the import, and the import
/// fingerprint already excludes these volatile fields.
fn update_settings_guarded_internal<F: FnOnce(&mut Settings)>(
    state: &AppState,
    mutate: F,
) -> Result<Settings, String> {
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    state.store.update_settings(mutate)
}

/// User-command save vs import post-apply record (round 7,
/// item 13): `allow_during_import` is true ONLY for the
/// import's own post-apply steps, which hold the slot by
/// design; a user toggle that raced the import is refused
/// at the save, and the post-apply step then re-applies the
/// imported OS state over it.
fn update_settings_guarded_maybe_import<F: FnOnce(&mut Settings)>(
    state: &AppState,
    allow_during_import: bool,
    mutate: F,
) -> Result<Settings, String> {
    if allow_during_import {
        update_settings_guarded_internal(state, mutate)
    } else {
        update_settings_guarded(state, mutate)
    }
}

/// maybe_import + optional expected import count (round 12):
/// user autostart/tray commands pass Some(count captured at
/// click); the import's own post-apply steps and startup
/// repairs pass None with allow_during_import as before.
fn update_settings_guarded_maybe_import_expected<F: FnOnce(&mut Settings)>(
    state: &AppState,
    allow_during_import: bool,
    expected_import_count: Option<u64>,
    mutate: F,
) -> Result<Settings, String> {
    match (allow_during_import, expected_import_count) {
        (true, _) => update_settings_guarded_internal(state, mutate),
        (false, Some(expected)) => update_settings_guarded_expected(state, expected, mutate),
        (false, None) => update_settings_guarded(state, mutate),
    }
}

/// Conditional internal variant: refuse with nothing written
/// when the stored state no longer matches what the caller
/// based its bookkeeping on (shell_state's stale-error clear).
fn update_settings_guarded_internal_checked<F: FnOnce(&mut Settings) -> Result<(), String>>(
    state: &AppState,
    mutate: F,
) -> Result<Settings, String> {
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    state.store.update_settings_checked(mutate)
}

#[derive(Serialize)]
struct StatePayload {
    /// Creation stamp from next_payload_generation (JSON field
    /// `generation`); strictly increasing per payload created.
    generation: u64,
    days: BTreeMap<String, cache::DayTimes>,
    location_label: String,
    timezone: String,
    scale: f64,
    /// "cache" | "live" | "fallback" (frontend uses embedded Benha fallback)
    source: String,
    latitude: Option<f64>,
    longitude: Option<f64>,
    method: u32,
    /// "coords" | "city" — the settings panel shows saved
    /// coordinates only for a coords location, including after
    /// reopening Settings (audit round 3, item 12: the frontend
    /// already reads this field; Rust never sent it).
    location_kind: String,
    /// Days identity (round 4, item 3): the frontend stamps held
    /// days with the school/rule they were computed for.
    asr_school: u32,
    high_lat_rule: String,
}

fn location_kind(location: &Location) -> &'static str {
    match location {
        Location::Coords { .. } => "coords",
        Location::City { .. } => "city",
    }
}

fn default_location() -> Location {
    // First run, silently: Benha, Egypt.
    Location::City {
        city: "Benha".into(),
        country: "Egypt".into(),
    }
}

/// Auto method a timezone KNOWN to imply one, else None (an
/// unmapped zone must not override a known country with the MWL
/// default). Mirrors the known part of cache::method_for_timezone.
fn known_timezone_method(timezone: &str) -> Option<u32> {
    if let Some(country) = cache::country_for_timezone(timezone) {
        return Some(cache::method_for_country(country));
    }
    // Zones cache::method_for_timezone maps to a non-default
    // method (America/* -> ISNA) are known; the MWL default
    // (3) means "unmapped" and must not override a country.
    // Derived from cache.rs so the two never diverge.
    let method = cache::method_for_timezone(timezone);
    (method != 3).then_some(method)
}

/// Country corrected from a timezone known to belong to one
/// country: a saved/cached country contradicting its own
/// timezone (e.g. a backup with country "egypt" and Riyadh
/// coordinates, audit round 4, item 6) is replaced by the
/// timezone's country, so the correction persists instead of
/// re-triggering a corrective double fetch on every refresh.
fn corrected_country(country: Option<&str>, timezone: Option<&str>) -> Option<String> {
    if let Some(tz) = timezone {
        if let Some(known) = cache::country_for_timezone(tz) {
            return Some(known.to_string());
        }
    }
    country.map(str::to_string)
}

/// Effective calculation method: manual override wins; then a
/// timezone known to imply a method (it comes from the actual
/// coordinates/Aladhan, so it beats a possibly-wrong saved or
/// city-search country — audit round 4, item 6); then the city
/// country, then the cached/saved country, then any timezone.
/// Egypt stays 5.
fn effective_method(
    settings: &Settings,
    location: &Location,
    country: Option<&str>,
    timezone: Option<&str>,
) -> u32 {
    if let Some(m) = settings.calc_method {
        return m;
    }
    if let Some(tz) = timezone {
        if let Some(method) = known_timezone_method(tz) {
            return method;
        }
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

/// Country/timezone hint for a fetch of `location`, from the
/// saved location or cache OF THE SAME PLACE. Passing it lets
/// fetch_effective pick the auto method correctly the first time
/// instead of fetching twice on every background refresh outside
/// Egypt (audit round 3, item 5).
/// Same place for hint purposes (round 11, simple item 6):
/// whitespace-normalized AND case-folded, exactly like
/// bg_fetch_key — the gate already treated "new york" and
/// "New York" as one identity, but the hint lookup compared
/// case-sensitively, missed, and paid a corrective second
/// fetch. Coordinates compare exactly, as before.
fn same_location_identity(a: &Location, b: &Location) -> bool {
    match (a.normalized(), b.normalized()) {
        (
            Location::City {
                city: city_a,
                country: country_a,
            },
            Location::City {
                city: city_b,
                country: country_b,
            },
        ) => {
            city_a.to_lowercase() == city_b.to_lowercase()
                && country_a.to_lowercase() == country_b.to_lowercase()
        }
        (
            Location::Coords {
                latitude: lat_a,
                longitude: lng_a,
            },
            Location::Coords {
                latitude: lat_b,
                longitude: lng_b,
            },
        ) => {
            // Round 12: GPS jitter around the same place is
            // the same hint identity — exact equality missed
            // the saved country/timezone hint on every fresh
            // fix and paid a corrective second fetch. ~0.05
            // degree latitude (~5 km), longitude scaled by
            // cos(latitude) so polar jitter counts too.
            let lng_diff = (lng_a - lng_b).rem_euclid(360.0);
            let lng_diff = if lng_diff > 180.0 {
                lng_diff - 360.0
            } else {
                lng_diff
            };
            let cos = lat_a
                .abs()
                .max(lat_b.abs())
                .min(90.0)
                .to_radians()
                .cos()
                .max(0.01);
            (lat_a - lat_b).abs() <= 0.05 && lng_diff.abs() <= 0.05 / cos
        }
        _ => false,
    }
}

fn fetch_hint(state: &AppState, location: &Location) -> (Option<String>, Option<String>) {
    // Normalized identity (round 10, simple item 10): a city
    // typed with extra/repeated spaces ("New  York") is the
    // same place as the stored "New York" everywhere else
    // (cache merge, bg gate key), so the hint lookup must
    // normalize both sides too — comparing raw identities
    // missed the hint and cost a corrective second fetch.
    // Case folds too (round 11, simple item 6).
    if let Some(saved) = state
        .store
        .load_saved_location()
        .filter(|saved| same_location_identity(&saved.location, location))
    {
        let tz = if cache::valid_timezone(&saved.timezone) {
            Some(saved.timezone)
        } else {
            None
        };
        // A country contradicting its own timezone is corrected
        // in the hint itself (round 4, item 6), so the fetch
        // starts with the right method and the confirmed save
        // persists the corrected country.
        let country = corrected_country(saved.country.as_deref(), tz.as_deref());
        return (country, tz);
    }
    if let Some(cached) = state
        .store
        .load_cache()
        .filter(|cached| same_location_identity(&cached.location, location))
    {
        let country = corrected_country(cached.country.as_deref(), Some(&cached.timezone));
        return (country, Some(cached.timezone));
    }
    (None, None)
}

/// Method a fetch of `location` starts with, given the hint.
fn fetch_start_method(
    settings: &Settings,
    location: &Location,
    hint_country: Option<&str>,
    hint_timezone: Option<&str>,
) -> u32 {
    effective_method(settings, location, hint_country, hint_timezone)
}

/// After a fetch, the method the returned timezone implies,
/// when it differs from the one used (auto method only):
/// Some(implied) means one corrective refetch is owed. Applies
/// to city locations too (round 4, item 6): a city searched
/// with a wrong country returns its real timezone, and the
/// corrected fetch + corrected saved country stop the double
/// fetch from repeating. Only a timezone KNOWN to imply a
/// method can trigger this — an unmapped zone never overrides
/// the country-derived method with the MWL default.
fn corrective_refetch_method(
    settings: &Settings,
    _location: &Location,
    used_method: u32,
    fetched_timezone: &str,
) -> Option<u32> {
    if settings.calc_method.is_some() {
        return None;
    }
    let implied = known_timezone_method(fetched_timezone)?;
    (implied != used_method).then_some(implied)
}

/// Stamp a fetched cache with the country its OWN timezone
/// implies (round 4, item 6): the hint country only fills in
/// when the timezone maps to no known country, and never
/// overwrites a timezone-derived country — previously a wrong
/// saved "egypt" was copied onto every Riyadh cache, so the
/// wrong method (and the corrective second fetch) repeated
/// forever.
fn apply_fetched_country(fresh: &mut Cache, hint_country: Option<&str>) {
    if let Some(known) = cache::country_for_timezone(&fresh.timezone) {
        fresh.country = Some(known.to_string());
        return;
    }
    if fresh.country.is_none() {
        fresh.country = hint_country.map(str::to_string);
    }
    // A timezone known to imply a method (e.g. America/* -> ISNA)
    // with no single country: never persist a country implying
    // a different method — clear it instead of saving the
    // contradiction that caused the double fetch.
    if let Some(implied) = known_timezone_method(&fresh.timezone) {
        if fresh
            .country
            .as_deref()
            .is_some_and(|c| cache::method_for_country(c) != implied)
        {
            fresh.country = None;
        }
    }
}

/// Fetch with the effective method. The hint (saved_location /
/// cache country+timezone, or the device timezone for a fresh
/// geolocation fix) picks the auto method up front, so the
/// normal background refresh is ONE fetch (audit round 3,
/// item 5). Only when the returned timezone still implies a
/// different auto method (no/wrong hint) is there a corrective
/// refetch — and if THAT fails, the first successful result is
/// kept as a partial cache (retry owed) instead of being thrown
/// away.
async fn fetch_effective(
    location: &Location,
    year: i32,
    month: u32,
    settings: &Settings,
    hint_country: Option<&str>,
    hint_timezone: Option<&str>,
) -> Result<Cache, String> {
    let method = fetch_start_method(settings, location, hint_country, hint_timezone);
    let mut fresh =
        aladhan::fetch_cache(location, year, month, settings.asr_school, method).await?;
    apply_fetched_country(&mut fresh, hint_country);
    if let Some(implied) = corrective_refetch_method(settings, location, method, &fresh.timezone) {
        match aladhan::fetch_cache(location, year, month, settings.asr_school, implied).await {
            Ok(mut corrected) => {
                // The corrected cache carries the timezone's
                // country, never the (possibly wrong) hint or
                // first-fetch country (round 4, item 6).
                apply_fetched_country(&mut corrected, fresh.country.as_deref());
                return Ok(corrected);
            }
            Err(e) => {
                // Keep the successful first fetch; mark partial
                // (valid code only) so a retry is scheduled and
                // it never presents as a complete sync.
                if fresh.partial_error.is_none() {
                    fresh.partial_error =
                        Some(if cache::PARTIAL_ERROR_CODES.contains(&e.as_str()) {
                            e
                        } else {
                            "network_error".to_string()
                        });
                }
                return Ok(fresh);
            }
        }
    }
    Ok(fresh)
}

/// Claim a new cache generation under cache_lock (atomic vs guarded
/// saves). Pair with cache::rollback_generation on fetch failure so
/// an offline explicit change does not invalidate a good in-flight
/// background refresh (audit 19).
fn claim_generation_locked(state: &AppState) -> u64 {
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    cache::claim_generation(&state.generation)
}

fn log_save_failure(what: &str, err: &str) {
    // log_line!, never eprintln! (round 16): callers continue
    // with retries/emits after a save failure, and a broken
    // stderr must not panic before that next step.
    log_line!("[meeqat] failed to save {what}: {err}");
}

/// Claim the shared export/import slot (audit round 5, item
/// 5). Pure over the slot for tests: exactly one transfer
/// wins; the loser gets the occupant's specific code
/// ("import_in_progress" keeps its existing meaning, an
/// export racing anything gets "export_in_progress" only
/// when the occupant is an export — cross-race names the
/// occupant so the panel message is honest).
fn claim_settings_transfer_in(
    slot: &mut Option<&'static str>,
    kind: &'static str,
) -> Result<(), String> {
    match slot {
        None => {
            *slot = Some(kind);
            Ok(())
        }
        Some(occupant) => Err(format!("{occupant}_in_progress")),
    }
}

/// Drop guard releasing the transfer slot on every exit path
/// (return, error, panic unwind).
struct SettingsTransferGuard<'a>(&'a AppState);

impl Drop for SettingsTransferGuard<'_> {
    fn drop(&mut self) {
        *self
            .0
            .settings_transfer
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }
}

fn claim_settings_transfer<'a>(
    state: &'a AppState,
    kind: &'static str,
) -> Result<SettingsTransferGuard<'a>, String> {
    let mut slot = state
        .settings_transfer
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    claim_settings_transfer_in(&mut slot, kind)?;
    Ok(SettingsTransferGuard(state))
}

/// True while an import holds the transfer slot: a location
/// sync/search must not claim the location generation during
/// an import (audit round 5, item 5), or it would either
/// supersede the import or land after it and overwrite the
/// imported location.
fn import_in_progress(state: &AppState) -> bool {
    *state
        .settings_transfer
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        == Some("import")
}

/// Outcome of a generation-guarded save. Superseded and IO
/// failure are DIFFERENT: superseded means a newer explicit
/// change owns the state (release the fetch gate / retry the
/// explicit change), IO failure means the save itself must be
/// retried or surfaced (audit round 3, items 6-7). Collapsing
/// both into `false` poisoned the background gate and hid
/// failures behind false success.
#[derive(Debug, PartialEq, Eq)]
enum GuardedSave {
    Saved,
    Superseded,
    IoError(String),
}

/// Save `fresh` only if no location change happened since `generation`
/// was captured. Check + save are atomic under cache_lock, and
/// sync_location bumps the generation under the same lock, so a slow
/// fetch can never overwrite a newer location.
fn save_cache_guarded(state: &AppState, generation: u64, fresh: &Cache) -> GuardedSave {
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if state.generation.load(std::sync::atomic::Ordering::SeqCst) != generation {
        return GuardedSave::Superseded;
    }
    match state.store.save_cache(fresh) {
        Ok(()) => GuardedSave::Saved,
        Err(e) => {
            log_save_failure("cache", &e);
            GuardedSave::IoError(e)
        }
    }
}

/// Persist (or clear) the saved location under the same
/// cache_lock + generation guard as cache saves, so an older
/// sync/import can never overwrite a newer explicit choice, and
/// a save failure is returned to the caller instead of logged
/// behind a false success (audit round 3, item 6).
/// Err("superseded") when a newer change claimed the generation.
#[cfg(test)]
fn save_saved_location_guarded(
    state: &AppState,
    generation: u64,
    location: Option<SavedLocation>,
) -> Result<(), String> {
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if state.generation.load(std::sync::atomic::Ordering::SeqCst) != generation {
        return Err("superseded".to_string());
    }
    state.store.save_saved_location(location).map(|_| ())
}

/// Record one APPLIED explicit location choice (round 9,
/// important item 1) and return the new count. Callers hold
/// cache_lock across the apply + this bump, so a racing
/// sync's retry check can never observe the choice applied
/// without the count (or the count without the choice).
fn note_location_choice_applied(state: &AppState) -> u64 {
    state
        .location_choice_count
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        + 1
}

/// May a sync_location retry after being superseded (round 9,
/// important item 1; pure for tests)? Only when NO newer
/// explicit location choice was applied since this sync
/// started (its own apply updates `choice_expected` to the
/// count that apply returned) and no import landed. A
/// school/method race changes neither count, so the explicit
/// location still retry-wins over it; a newer choice B
/// changes the count, and the late A is refused for good —
/// no re-fetch, no write, no broadcast over B.
fn sync_retry_allowed(
    choice_expected: u64,
    choice_now: u64,
    imports_at_start: u64,
    imports_now: u64,
) -> bool {
    choice_now == choice_expected && imports_now == imports_at_start
}

/// Claim a generation for a sync_location attempt ONLY if no
/// newer explicit choice/import was applied since this sync
/// started (round 10, medium item 4): the counter check and
/// the generation claim happen inside ONE cache_lock section
/// — the same lock every apply bumps the counters under
/// (apply_sync_result_counted, save_saved_location_counted,
/// apply_import). Checking outside the lock and claiming
/// separately let A pass the check, B apply and bump the
/// count, then A resume and claim a generation NEWER than
/// B's and write over it. None = a newer choice owns the
/// state; the caller returns "superseded" without claiming.
fn claim_generation_if_retry_allowed(
    state: &AppState,
    choice_expected: u64,
    imports_at_start: u64,
) -> Option<u64> {
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if !sync_retry_allowed(
        choice_expected,
        state
            .location_choice_count
            .load(std::sync::atomic::Ordering::SeqCst),
        imports_at_start,
        state
            .import_applied_count
            .load(std::sync::atomic::Ordering::SeqCst),
    ) {
        return None;
    }
    Some(cache::claim_generation(&state.generation))
}

/// Error code when sync_location's bounded retries run out
/// (round 10, medium item 4 supplement; pure for tests):
/// "superseded" when a newer explicit choice/import really
/// was applied (the frontend swallows it silently,
/// correctly — B is showing); otherwise the distinct
/// "retry_exhausted", which the frontend displays instead
/// of silently dropping an explicit change that kept
/// racing a school/method change.
///
/// Round 11, simple item 1: `applied` (this sync's own
/// choice landed durably at least once, and no newer
/// choice/import replaced it — the counters above prove
/// that) also answers "superseded", never
/// "retry_exhausted": the place IS in effect and was
/// broadcast; only the verified snapshot kept losing to a
/// generation claim, so a failure message would be false.
fn sync_exhaustion_code(
    choice_expected: u64,
    choice_now: u64,
    imports_at_start: u64,
    imports_now: u64,
    applied: bool,
) -> &'static str {
    if applied || !sync_retry_allowed(choice_expected, choice_now, imports_at_start, imports_now) {
        "superseded"
    } else {
        "retry_exhausted"
    }
}

/// Offline-coords apply (round 9, important item 1):
/// save_saved_location_guarded + the choice count bumped in
/// the SAME cache_lock section, returning the new count so
/// the caller can tell its own apply from a newer choice.
fn save_saved_location_counted(
    state: &AppState,
    generation: u64,
    location: Option<SavedLocation>,
) -> Result<u64, String> {
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if state.generation.load(std::sync::atomic::Ordering::SeqCst) != generation {
        return Err("superseded".to_string());
    }
    state.store.save_saved_location(location)?;
    Ok(note_location_choice_applied(state))
}

/// Minimum spacing between background fetches for the same
/// location/method/school/month. Settings saves (offsets, language,
/// theme...) trigger load_state via notify_settings_changed; without
/// this gate every click fetched from Aladhan (audit 19). A changed
/// method/school/location/month is a different key and fetches at
/// once; the very first load always fetches (empty gate).
const BG_FETCH_MIN_INTERVAL: std::time::Duration = std::time::Duration::from_secs(600);
/// After a failed fetch, allow a retry this soon (offline recovery
/// must not wait the full throttle window).
const BG_FETCH_RETRY_AFTER: std::time::Duration = std::time::Duration::from_secs(60);

fn bg_fetch_key(location: &Location, settings: &Settings, year: i32, month: u32) -> String {
    // Normalized identity (round 9, simple item 11): the stored
    // location identity collapses whitespace, so the gate key
    // must too — and case-fold — or "New  York"/"new york" claim
    // different gates and fetch the same place in parallel.
    let normalized = location.normalized();
    let loc = match &normalized {
        Location::City { city, country } => {
            format!("city:{}|{}", city.to_lowercase(), country.to_lowercase())
        }
        Location::Coords {
            latitude,
            longitude,
        } => format!("coords:{latitude:.4}|{longitude:.4}"),
    };
    format!(
        "{loc}|method:{:?}|school:{}|{year}-{month}",
        settings.calc_method, settings.asr_school
    )
}

/// Claim the background-fetch slot for `key` in a per-key
/// deadline map. Returns false while the key's deadline is in
/// the future (identical fetch in flight, finished within the
/// throttle window, or a retry already scheduled). Claiming
/// sets the deadline a full throttle window out. Other keys
/// neither cancel this key's cooldown nor are starved by it
/// (audit round 2, item 13). Pure over (map, now) for tests.
/// One background-fetch gate claim (round 6, item 9): the
/// next-allowed deadline PLUS the owner token of the claim
/// that set it. Releasing requires the token, so a dead
/// retry waiter (or a superseded fetch) can never free a
/// NEWER claim's gate and let a duplicate fetch through.
#[derive(Debug, Clone, Copy)]
struct BgFetchClaim {
    deadline: std::time::Instant,
    owner: u64,
}

static BG_FETCH_NEXT_TOKEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn claim_bg_fetch_in(
    gate: &mut std::collections::BTreeMap<String, BgFetchClaim>,
    key: &str,
    now: std::time::Instant,
    token: u64,
) -> Option<u64> {
    // Prune long-expired entries so the map stays bounded by
    // the number of identities seen inside one throttle window.
    gate.retain(|_, claim| claim.deadline + BG_FETCH_MIN_INTERVAL > now);
    match gate.get(key) {
        Some(claim) if claim.deadline > now => None,
        _ => {
            gate.insert(
                key.to_string(),
                BgFetchClaim {
                    deadline: now + BG_FETCH_MIN_INTERVAL,
                    owner: token,
                },
            );
            Some(token)
        }
    }
}

fn claim_bg_fetch(state: &AppState, key: &str) -> Option<u64> {
    let token = next_owner_token(&BG_FETCH_NEXT_TOKEN);
    let mut gate = state
        .bg_fetch_gate
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    claim_bg_fetch_in(&mut gate, key, std::time::Instant::now(), token)
}

/// Set `key`'s next-allowed-claim deadline to `now + delay`
/// (audit round 3, item 7): a stored deadline instead of
/// backdating a claim timestamp, so it works identically on a
/// freshly booted machine where `now - backdate` underflows.
/// Pure over (map, now) for tests.
fn release_bg_fetch_in(
    gate: &mut std::collections::BTreeMap<String, BgFetchClaim>,
    key: &str,
    now: std::time::Instant,
    delay: std::time::Duration,
    token: u64,
) -> bool {
    match gate.get_mut(key) {
        Some(claim) if claim.owner == token => {
            claim.deadline = now + delay;
            true
        }
        // Not our claim (a newer fetch/waiter owns the gate,
        // or it was pruned): releasing would free someone
        // else's reservation — refuse (round 6, item 9).
        _ => false,
    }
}

fn release_bg_fetch_for_retry(
    state: &AppState,
    key: &str,
    token: u64,
    retry_after: std::time::Duration,
) {
    let mut gate = state
        .bg_fetch_gate
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    release_bg_fetch_in(
        &mut gate,
        key,
        std::time::Instant::now(),
        retry_after,
        token,
    );
}

fn release_bg_fetch_after_failure(state: &AppState, key: &str, token: u64) {
    release_bg_fetch_for_retry(state, key, token, BG_FETCH_RETRY_AFTER);
}

/// Bounded retries for a PARTIAL (one-month) fetch: a refresh is
/// still owed (cache.rs contract), so it is rescheduled with
/// backoff instead of being treated as a complete success. After
/// the bound, the next load_state / launch retries (the partial
/// cache keeps reporting source "partial" until then).
const BG_PARTIAL_MAX_RETRIES: u32 = 8;

fn partial_retry_delay(attempt: u32) -> std::time::Duration {
    let secs = 60u64
        .saturating_mul(1u64 << attempt.min(4))
        .min(BG_FETCH_MIN_INTERVAL.as_secs());
    std::time::Duration::from_secs(secs)
}

/// Retry policy for a fetch error code (audit round 5, simple
/// item): PERMANENT errors (the request itself is wrong —
/// unknown city, bad request, invalid location) must not walk
/// the whole 8-attempt / ~55-minute chain; the next explicit
/// change or load_state is the retry. `bad_response` gets a
/// short chain (a deterministic garbage/meta mismatch repeats,
/// a transient one heals in a try or two). `rate_limited`
/// backs off longer, and never wakes before a server
/// Retry-After the fetch layer recorded (round-5).
/// Everything else (offline/timeout/dns/tls/network/server,
/// and unknown/None = local IO failure) is transient and
/// keeps the bounded backoff chain. Returns the delay before
/// the next attempt, or None to stop the chain.
fn fetch_retry_delay(
    location: &Location,
    error_code: Option<&str>,
    attempt: u32,
) -> Option<std::time::Duration> {
    // Round 13: THIS location's cooldown only. The global
    // longest-across-locations hint delayed a retry for one
    // place by up to an hour for another place's 429/503,
    // undoing round 12's per-location cooldown at the
    // scheduling layer (retry_after_hint_for was dead code).
    fetch_retry_delay_with_hint(
        error_code,
        attempt,
        crate::aladhan::retry_after_hint_for(location).unwrap_or_default(),
    )
}

/// Pure core of fetch_retry_delay (round 6, item 10): a
/// Retry-After hint raises the delay for `server_error`
/// (HTTP 503) exactly as for `rate_limited` (429) — the
/// fetch layer records a cooldown for both, and retrying
/// inside it fails instantly without network, burning the
/// whole bounded chain before the cooldown ends.
fn fetch_retry_delay_with_hint(
    error_code: Option<&str>,
    attempt: u32,
    retry_after_hint: std::time::Duration,
) -> Option<std::time::Duration> {
    if attempt >= BG_PARTIAL_MAX_RETRIES {
        return None;
    }
    match error_code {
        Some("not_found" | "bad_request" | "invalid_location") => None,
        Some("bad_response") if attempt >= 2 => None,
        Some("rate_limited") => Some(
            partial_retry_delay(attempt)
                .saturating_mul(2)
                .min(BG_FETCH_MIN_INTERVAL)
                .max(retry_after_hint),
        ),
        Some("server_error") => Some(partial_retry_delay(attempt).max(retry_after_hint)),
        _ => Some(partial_retry_delay(attempt)),
    }
}

/// Retry delay for a PARTIAL fetch — one month succeeded,
/// the other failed (round 7, simple item). A permanent code
/// here is NOT the same as a permanent full failure: the
/// successful month proves the place/request identity is
/// valid, so the other month's 404/400 is a server-side
/// inconsistency (e.g. next month not yet published) that a
/// bounded backoff chain can heal. Previously the permanent
/// classification stopped the chain at once and the cache
/// stayed partial until an unrelated load_state. Still
/// bounded by BG_PARTIAL_MAX_RETRIES; after that the next
/// load_state / launch is the retry, as before.
fn partial_fetch_retry_delay(
    location: &Location,
    error_code: Option<&str>,
    attempt: u32,
) -> Option<std::time::Duration> {
    if attempt >= BG_PARTIAL_MAX_RETRIES {
        return None;
    }
    match error_code {
        Some("not_found" | "bad_request" | "invalid_location") => {
            Some(partial_retry_delay(attempt))
        }
        _ => fetch_retry_delay(location, error_code, attempt),
    }
}

/// (year, month) a scheduled retry should fetch when it fires:
/// the later of the month it was scheduled for and the current
/// month, so a retry chain crossing a month boundary never
/// writes an old month's cache over the new month's (audit
/// round 3, item 7). Pure for tests.
fn retry_year_month(scheduled: (i32, u32), current: (i32, u32)) -> (i32, u32) {
    scheduled.max(current)
}

/// Hard cap on live retry-wait threads (audit round 4, item
/// 4): one waiter per fetch identity, and never more than
/// this many identities waiting at once. Round 15: the cap
/// bounds LIVE threads strictly, not just map entries — a
/// reservation on AppState::bg_retry_live is taken before
/// the waiter slot is claimed and held by the waiter thread
/// until it exits, so rapid replacement inside one sleep
/// chunk (round 14) cannot pile live threads past the cap.
/// A replacement refused at the cap is logged and relies on
/// the next load_state, like a refused new identity.
const BG_RETRY_MAX_WAITERS: usize = 32;
/// Longest single sleep of a retry waiter (round 14): the
/// initial delay and every gate-contention wait are slept in
/// chunks of at most this, re-checking supersession between
/// chunks, so a replaced waiter exits promptly and frees
/// its live-thread reservation for a successor.
const BG_RETRY_SLEEP_CHUNK: std::time::Duration = std::time::Duration::from_secs(5);
/// Longest a retry waiter keeps waiting for a contended fetch
/// gate before giving up to the next load_state/launch: gate
/// deadlines are at most BG_FETCH_MIN_INTERVAL out, so this
/// covers several full throttle windows of contention.
const BG_RETRY_MAX_WAIT: std::time::Duration = std::time::Duration::from_secs(25 * 60);

/// Claim the single waiter slot for `key` (pure over the map,
/// for tests). Same key + same generation = a waiter already
/// covers this retry (its fire re-reads fresh settings and
/// re-checks the generation), so no second thread. Same key +
/// newer generation replaces the stale entry (the old thread
/// exits within one sleep chunk, round 14) and CARRIES the
/// stale entry's gate reservation token (round 15): the
/// successor inherits ownership of the gate reservation, so
/// its own exit transfers/releases it and a replacement
/// chain (A -> B -> C) never opens the gate early. Same key +
/// OLDER generation is refused outright (round 16, medium
/// item): scheduling is not generation-ordered — a slow
/// fetch of generation 5 can fail and schedule AFTER
/// generation 6's waiter claimed the slot — and replacing
/// the newer entry let the stale waiter exit at once, remove
/// the slot and free the gate, killing the current
/// identity's retry chain. An older claim never stomps a
/// newer slot, its fire time, or its carried token. A full
/// map refuses a NEW identity rather than spawning
/// unbounded threads.
fn claim_bg_retry_wait_in(
    pending: &mut BgRetryPending,
    key: &str,
    generation: u64,
    fire_at: std::time::Instant,
) -> bool {
    match pending.get(key) {
        Some(&(existing, _, _)) if existing >= generation => false,
        Some(&(_, _, carried_token)) => {
            pending.insert(key.to_string(), (generation, fire_at, carried_token));
            true
        }
        None if pending.len() >= BG_RETRY_MAX_WAITERS => false,
        None => {
            pending.insert(key.to_string(), (generation, fire_at, None));
            true
        }
    }
}

/// One live-thread reservation (round 15): taken before the
/// waiter slot is claimed, moved into the waiter closure,
/// and released on drop — thread exit, panic unwind, and
/// spawn failure (the unspawned closure is dropped) alike.
/// The cap is checked-and-incremented atomically, so racing
/// schedulers can never reserve past BG_RETRY_MAX_WAITERS.
struct BgRetryLiveGuard {
    counter: std::sync::Arc<std::sync::atomic::AtomicUsize>,
}

impl BgRetryLiveGuard {
    fn try_reserve(
        counter: &std::sync::Arc<std::sync::atomic::AtomicUsize>,
    ) -> Option<BgRetryLiveGuard> {
        use std::sync::atomic::Ordering;
        let mut live = counter.load(Ordering::SeqCst);
        loop {
            if live >= BG_RETRY_MAX_WAITERS {
                return None;
            }
            match counter.compare_exchange_weak(live, live + 1, Ordering::SeqCst, Ordering::SeqCst)
            {
                Ok(_) => {
                    return Some(BgRetryLiveGuard {
                        counter: counter.clone(),
                    })
                }
                Err(actual) => live = actual,
            }
        }
    }
}

impl Drop for BgRetryLiveGuard {
    fn drop(&mut self) {
        self.counter
            .fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    }
}

/// Release a waiter's slot and gate reservation (pure over
/// both maps, for tests; round 15). The slot is removed
/// only if this generation still owns it. A gate reservation
/// that never fired is NOT freed when a DIFFERENT generation
/// owns the slot: its deadline moves to that successor's
/// fire time, so a superseded waiter's exit cannot open
/// the fetch gate early for a duplicate fetch (the
/// successor inherits the token via claim_bg_retry_wait_in
/// and transfers/releases it at its own exit). "Different",
/// not only "newer" (round 16, defense in depth): claim now
/// refuses an older generation over a newer slot, but if a
/// slot ever holds another generation anyway, its waiter is
/// still the successor this exit must not strand. With no
/// successor the reservation is freed at once. Owner-checked
/// throughout: a newer fetch's claim is never touched, and
/// a waiter that fired leaves the gate to its fetch.
fn release_bg_retry_waiter_in(
    pending: &mut BgRetryPending,
    gate: &mut std::collections::BTreeMap<String, BgFetchClaim>,
    key: &str,
    generation: u64,
    gate_token: Option<u64>,
    fired: bool,
    now: std::time::Instant,
) {
    let successor_fire = match pending.get(key) {
        Some(&(gen, fire_at, _)) if gen != generation => Some(fire_at),
        _ => None,
    };
    if pending
        .get(key)
        .is_some_and(|&(gen, _, _)| gen == generation)
    {
        pending.remove(key);
    }
    if !fired {
        // A successor that inherited the reservation through
        // the slot (its own gate claim found the gate held)
        // may hold no token locally; the slot's carried token
        // is then the reservation to transfer/free.
        let carried = pending.get(key).and_then(|&(_, _, token)| token);
        if let Some(token) = gate_token.or(carried) {
            let delay = successor_fire.map_or(std::time::Duration::ZERO, |fire_at| {
                fire_at.saturating_duration_since(now)
            });
            release_bg_fetch_in(gate, key, now, delay, token);
        }
    }
}

/// release_bg_retry_waiter_in against AppState. Lock order
/// is pending -> gate, the same order schedule_bg_retry_
/// adopting uses; no path takes gate -> pending.
fn release_bg_retry_waiter(
    state: &AppState,
    key: &str,
    generation: u64,
    gate_token: Option<u64>,
    fired: bool,
) {
    let mut pending = state
        .bg_retry_pending
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut gate = state
        .bg_fetch_gate
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    release_bg_retry_waiter_in(
        &mut pending,
        &mut gate,
        key,
        generation,
        gate_token,
        fired,
        std::time::Instant::now(),
    );
}

/// One sleep chunk of a retry waiter (pure, for tests):
/// never longer than BG_RETRY_SLEEP_CHUNK, so supersession
/// is noticed within that bound however long the total
/// delay is (round 14).
fn bg_retry_sleep_chunk(remaining: std::time::Duration) -> std::time::Duration {
    remaining.min(BG_RETRY_SLEEP_CHUNK)
}

/// Has this waiter been superseded (pure over the map, for
/// tests)? A newer generation replaced its slot, or the slot
/// is gone entirely: either way it must exit instead of
/// firing (round 14).
fn bg_retry_waiter_superseded_in(pending: &BgRetryPending, key: &str, generation: u64) -> bool {
    pending
        .get(key)
        .is_none_or(|&(gen, _, _)| gen != generation)
}

/// Is this waiter still the current one: its generation is
/// still the location generation AND it still owns its slot
/// (a replacement can land under a generation the location
/// counter has since moved past, and vice versa)?
fn bg_retry_waiter_current(state: &AppState, key: &str, generation: u64) -> bool {
    if state.generation.load(std::sync::atomic::Ordering::SeqCst) != generation {
        return false;
    }
    let pending = state
        .bg_retry_pending
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    !bg_retry_waiter_superseded_in(&pending, key, generation)
}

/// The fetch gate's next-allowed-claim deadline for `key`, if
/// it is still in the future.
fn bg_fetch_deadline(state: &AppState, key: &str) -> Option<std::time::Instant> {
    let gate = state
        .bg_fetch_gate
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    gate.get(key)
        .map(|claim| claim.deadline)
        .filter(|deadline| *deadline > std::time::Instant::now())
}

/// What a retry waiter should do at a wake-up (pure, for
/// tests): fire only when the generation is still current and
/// the gate is claimable; otherwise wait (bounded chunks so a
/// generation change is noticed promptly), and give up only
/// past the total wait bound or on a stale generation.
#[derive(Debug, PartialEq, Eq)]
enum BgRetryStep {
    Fire,
    Wait(std::time::Duration),
    GiveUp,
}

fn bg_retry_step(
    generation_current: bool,
    gate_wait: Option<std::time::Duration>,
    waited: std::time::Duration,
) -> BgRetryStep {
    if !generation_current || waited >= BG_RETRY_MAX_WAIT {
        return BgRetryStep::GiveUp;
    }
    match gate_wait {
        None => BgRetryStep::Fire,
        // Chunked at BG_RETRY_SLEEP_CHUNK (round 14, was
        // 60 s): a superseded waiter exits within one chunk
        // even while waiting out a contended gate.
        Some(remaining) => {
            BgRetryStep::Wait(bg_retry_sleep_chunk(remaining).min(BG_RETRY_MAX_WAIT - waited))
        }
    }
}

/// The identity a retry waiter fires with (round 8, simple
/// item 8): the month is re-derived at fire time (a chain
/// crossing a month boundary fetches the new month) and the
/// gate key is recomputed from the CURRENT settings and
/// that month — never the schedule-time key. Previously the
/// waiter claimed the stale key while fetching the new
/// month/identity, so a load_state for the actual identity
/// saw a free gate and fetched in parallel. Pure for tests.
fn retry_fire_identity(
    location: &Location,
    settings_now: &Settings,
    scheduled: (i32, u32),
    current: (i32, u32),
) -> ((i32, u32), String) {
    let (year, month) = retry_year_month(scheduled, current);
    let key = bg_fetch_key(location, settings_now, year, month);
    ((year, month), key)
}

/// A refused retry waiter, pure over both maps for tests
/// (round 16): identical waiter already covers it, the
/// identity cap, the live-thread cap (round 15), or a stale
/// generation. Returns whether the caller should log the
/// cap message (never for an identical covering waiter, and
/// never for a stale generation — being superseded is not a
/// cap event).
///
/// Adopted gate claim handling: for a CURRENT generation,
/// never free it into a duplicate fetch (round 9, simple
/// item 8) — its deadline covers the identical waiter's
/// fire time, or this retry's delay at the cap, so
/// load_state cannot claim the gate and duplicate the
/// covered fetch. For a STALE generation (not the current
/// location generation, or a newer generation already owns
/// the slot — round 16, medium item) the adopted claim is
/// freed with ZERO delay instead: pushing it out by the
/// full delay would reserve the gate with no waiter of this
/// generation to fire/release it, and the newer slot and
/// its gate claim must stay untouched (the release is
/// owner-checked, so a newer owner's gate entry is never
/// modified; only the stale fetch's own claim is freed).
#[allow(clippy::too_many_arguments)]
fn refuse_bg_retry_waiter_in(
    pending: &BgRetryPending,
    gate: &mut std::collections::BTreeMap<String, BgFetchClaim>,
    key: &str,
    generation: u64,
    current_generation: u64,
    delay: std::time::Duration,
    adopt: Option<(String, u64)>,
    now: std::time::Instant,
) -> bool {
    let existing = pending.get(key).copied();
    let stale =
        generation != current_generation || existing.is_some_and(|(gen, _, _)| gen > generation);
    if let Some((adopt_key, token)) = adopt {
        if adopt_key == key {
            let cover = if stale {
                std::time::Duration::ZERO
            } else {
                existing
                    .filter(|(gen, _, _)| *gen == generation)
                    .map(|(_, waiter_fire, _)| waiter_fire.saturating_duration_since(now))
                    .unwrap_or_default()
                    .max(delay)
            };
            release_bg_fetch_in(gate, key, now, cover, token);
        } else {
            release_bg_fetch_in(gate, &adopt_key, now, std::time::Duration::ZERO, token);
        }
    }
    !stale && existing.is_none_or(|(gen, _, _)| gen != generation)
}

/// refuse_bg_retry_waiter_in against AppState. Lock order
/// is pending -> gate, the same order
/// release_bg_retry_waiter uses; no path takes
/// gate -> pending.
fn refuse_bg_retry_waiter(
    state: &AppState,
    key: &str,
    generation: u64,
    delay: std::time::Duration,
    adopt: Option<(String, u64)>,
) {
    let log_cap = {
        let pending = state
            .bg_retry_pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut gate = state
            .bg_fetch_gate
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        refuse_bg_retry_waiter_in(
            &pending,
            &mut gate,
            key,
            generation,
            state.generation.load(std::sync::atomic::Ordering::SeqCst),
            delay,
            adopt,
            std::time::Instant::now(),
        )
    };
    if log_cap {
        log_line!(
            "[meeqat] bg retry waiter cap reached; retry for {key} \
             relies on the next load_state"
        );
    }
}

/// Schedule one background retry after `delay`, NEVER silently
/// dropped (audit round 4, item 4). Previously a failed
/// fetch-gate claim (an older fetch of the same identity in
/// flight, deadline up to +600s) returned without scheduling,
/// so an explicit partial/offline change lost its retry until
/// some later load_state. Now the wait thread is scheduled
/// even when the claim fails: it sleeps `delay`, then waits
/// (bounded, generation re-checked at every wake-up) until
/// the gate is claimable and fires the fetch itself. Live
/// threads stay strictly bounded via the bg_retry_live
/// reservation (round 15) plus chunked sleeps that exit on
/// supersession (round 14). The one deliberate non-schedule
/// is a generation that is no longer current (round 16):
/// the newer change owns the retry, and scheduling the
/// stale one could only stomp its waiter slot.
/// Used by the background chain AND by explicit
/// sync/school/method/import partial or offline results.
#[allow(clippy::too_many_arguments)]
fn schedule_bg_retry(
    app: &tauri::AppHandle,
    location: Location,
    year: i32,
    month: u32,
    settings: Settings,
    generation: u64,
    attempt: u32,
    delay: std::time::Duration,
) {
    schedule_bg_retry_adopting(
        app, location, year, month, settings, generation, attempt, delay, None,
    );
}

/// schedule_bg_retry for a caller that ALREADY owns a fetch
/// gate claim (`adopt`: key + owner token, round 9 simple
/// item 8): the claim is transferred to the waiter (deadline
/// = fire time) instead of being freed first — freeing it
/// and then finding an identical waiter already scheduled
/// left the gate open for load_state to duplicate the
/// waiter's fetch. When that identical waiter exists, the
/// adopted claim's deadline is pushed to cover the waiter's
/// fire time for the same reason.
#[allow(clippy::too_many_arguments)]
fn schedule_bg_retry_adopting(
    app: &tauri::AppHandle,
    location: Location,
    year: i32,
    month: u32,
    settings: Settings,
    generation: u64,
    attempt: u32,
    delay: std::time::Duration,
    adopt: Option<(String, u64)>,
) {
    let key = bg_fetch_key(&location, &settings, year, month);
    let state = app.state::<AppState>();
    // Round 16 (medium item): a generation that is no longer
    // current does not schedule at all. Every scheduling
    // path funnels through here — background fetch failure
    // and cache-write IoError (schedule_partial_retry) and
    // refetch_after_choice's explicit retry
    // (schedule_explicit_retry) alike — and none of them
    // re-checked currency before scheduling, so a slow
    // older fetch failing late could claim over the current
    // generation's waiter slot and kill its retry chain.
    // The waiter thread would only exit on its currency
    // check anyway; refusing here keeps the newer slot and
    // gate untouched and frees the adopted claim at zero
    // delay instead of reserving an orphan gate. A race
    // landing after this check is still covered: the slot
    // claim refuses an older generation over a newer slot,
    // and the refusal path frees the adopted claim at zero
    // for a stale generation.
    if state.generation.load(std::sync::atomic::Ordering::SeqCst) != generation {
        refuse_bg_retry_waiter(&state, &key, generation, delay, adopt);
        return;
    }
    // Round 15: reserve a LIVE-thread slot before claiming
    // the waiter slot, so the 32 cap bounds threads actually
    // alive (rapid replacement inside one sleep chunk left
    // superseded threads sleeping past the map cap). The
    // guard moves into the waiter closure and is released on
    // thread exit/panic, on spawn failure (closure dropped),
    // and on every refusal return below.
    let Some(live_guard) = BgRetryLiveGuard::try_reserve(&state.bg_retry_live) else {
        refuse_bg_retry_waiter(&state, &key, generation, delay, adopt);
        return;
    };
    // Claim the WAITER slot first (audit round 5, simple
    // item): previously the fetch gate was claimed before the
    // waiter, so at the waiter cap the gate stayed reserved
    // (deadline = delay) with no thread that would ever fire
    // it. A refused waiter now touches nothing.
    let gate_token;
    {
        let mut pending = state
            .bg_retry_pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let fire_at = std::time::Instant::now() + delay;
        if !claim_bg_retry_wait_in(&mut pending, &key, generation, fire_at) {
            drop(pending);
            refuse_bg_retry_waiter(&state, &key, generation, delay, adopt);
            return;
        }
        // Gate reservation carried over from a superseded
        // waiter for this key (round 15), if any.
        let carried_token = pending.get(&key).and_then(|&(_, _, token)| token);
        drop(pending);
        // Claim the gate when free (deadline = fire time, so a
        // load_state in between does not duplicate the fetch).
        // When contended, do NOT touch the other fetch's
        // deadline — the waiter below out-waits it. An adopted
        // claim (round 9, simple item 8) transfers as-is with
        // its deadline moved to the fire time. With no fresh
        // claim, this waiter inherits the carried reservation
        // (round 15): its deadline moves to THIS fire time and
        // this waiter's exit transfers/frees it, so the
        // superseded waiter's exit cannot open the gate early.
        gate_token = match adopt {
            Some((adopt_key, token)) if adopt_key == key => {
                release_bg_fetch_for_retry(&state, &key, token, delay);
                Some(token)
            }
            Some((adopt_key, token)) => {
                release_bg_fetch_for_retry(&state, &adopt_key, token, std::time::Duration::ZERO);
                claim_bg_fetch(&state, &key)
            }
            None => claim_bg_fetch(&state, &key),
        }
        .or(carried_token);
        if let Some(token) = gate_token {
            release_bg_fetch_for_retry(&state, &key, token, delay);
            // Record the effective token on the slot so a
            // successor inherits it (or, if a successor already
            // replaced us and has none yet, hand it to them).
            let mut pending = state
                .bg_retry_pending
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(entry) = pending.get_mut(&key) {
                if entry.0 == generation || entry.2.is_none() {
                    entry.2 = Some(token);
                }
            }
        }
    }
    let handle = app.clone();
    let spawn_key = key.clone();
    // Builder::spawn, never thread::spawn (audit round 5,
    // simple item): a spawn failure (thread exhaustion) must
    // release the waiter slot and any gate claim instead of
    // panicking the caller / stranding both reservations.
    let spawned = std::thread::Builder::new()
        .name("meeqat-bg-retry".into())
        .spawn(move || {
            // Held for the thread's whole life (round 15):
            // dropping it on exit/panic frees the live slot.
            let _live_guard = live_guard;
            // Panic guard: whatever happens in the waiter, its
            // slot is released; a gate claim that never fired
            // is freed so the next load_state can fetch — or,
            // if a successor owns the slot now, its deadline
            // transfers to the successor's fire time instead
            // of opening early (round 15).
            struct WaiterGuard {
                handle: tauri::AppHandle,
                key: String,
                generation: u64,
                gate_token: Option<u64>,
                fired: bool,
            }
            impl Drop for WaiterGuard {
                fn drop(&mut self) {
                    let state = self.handle.state::<AppState>();
                    // Owner-checked throughout (round 6, item
                    // 9; round 15): frees only its own slot,
                    // and an unfired gate reservation is freed
                    // only with no successor — with one, the
                    // deadline moves to the successor's fire
                    // time, never a newer fetch's gate.
                    release_bg_retry_waiter(
                        &state,
                        &self.key,
                        self.generation,
                        self.gate_token,
                        self.fired,
                    );
                }
            }
            let mut guard = WaiterGuard {
                handle: handle.clone(),
                key: key.clone(),
                generation,
                gate_token,
                fired: false,
            };
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
                let started = std::time::Instant::now();
                // Sleep the initial delay in chunks of at
                // most BG_RETRY_SLEEP_CHUNK, exiting as soon
                // as this waiter is superseded (round 14):
                // sleeping the whole delay first (up to the
                // one-hour Retry-After bound) let replaced
                // threads pile up far past the waiter cap,
                // which counts map entries, not live threads.
                // The guard frees only our own slot/claim, so
                // exiting here never touches the replacement.
                let fire_at = started.checked_add(delay);
                loop {
                    let state = handle.state::<AppState>();
                    if !bg_retry_waiter_current(&state, &key, generation) {
                        return false;
                    }
                    let remaining = fire_at.map_or(std::time::Duration::ZERO, |at| {
                        at.saturating_duration_since(std::time::Instant::now())
                    });
                    if remaining.is_zero() {
                        break;
                    }
                    std::thread::sleep(bg_retry_sleep_chunk(remaining));
                }
                loop {
                    let state = handle.state::<AppState>();
                    // Superseded (or stale generation): give
                    // up before any timezone/settings work.
                    if !bg_retry_waiter_current(&state, &key, generation) {
                        return false;
                    }
                    // Round 8, simple item 8: recompute the
                    // fire identity (month in the LOCATION's
                    // timezone, current settings) at every
                    // wake-up and wait/claim on THAT gate key.
                    // The schedule-time `key` only names the
                    // waiter slot and the initial reservation.
                    let tz = location_timezone(&state, &location);
                    let settings_now = state.store.load_settings();
                    let ((fire_year, fire_month), fire_key) = retry_fire_identity(
                        &location,
                        &settings_now,
                        (year, month),
                        current_year_month_in_timezone(tz.as_deref()),
                    );
                    // Our own reservation (deadline = fire
                    // time) has been reached by now, so it
                    // reads as no wait; a future deadline on
                    // the fire key belongs to another fetch of
                    // the actual identity and is waited out
                    // instead of duplicated in parallel.
                    let gate_wait = bg_fetch_deadline(&state, &fire_key).map(|deadline| {
                        deadline.saturating_duration_since(std::time::Instant::now())
                    });
                    // The contention bound starts AFTER the
                    // scheduled delay (round 6, item 10): a
                    // Retry-After delay can exceed the max
                    // gate-contention wait, and counting it
                    // made the waiter sleep the whole cooldown
                    // then give up without ever firing.
                    let contention_waited = started.elapsed().saturating_sub(delay);
                    // Currency was checked at the top of this
                    // wake-up; bg_retry_step's stale arm stays
                    // for its pure tests and the wait bound.
                    match bg_retry_step(true, gate_wait, contention_waited) {
                        BgRetryStep::Fire => {
                            // Re-check currency after the
                            // timezone/settings work above: a
                            // replacement that landed during it
                            // owns the retry now (round 14).
                            if !bg_retry_waiter_current(&state, &key, generation) {
                                return false;
                            }
                            // Claim the FIRE key ourselves and hand
                            // the claim to the fetch, so no racer
                            // can slip between the waiter's check
                            // and the fetch's claim.
                            if let Some(token) = claim_bg_fetch(&state, &fire_key) {
                                // The schedule-time reservation
                                // is superseded by the fire claim:
                                // free it (owner-checked) when it
                                // sits on a different key, so the
                                // old identity is not throttled by
                                // a fetch that will never run.
                                if fire_key != key {
                                    if let Some(old_token) = gate_token {
                                        release_bg_fetch_for_retry(
                                            &state,
                                            &key,
                                            old_token,
                                            std::time::Duration::ZERO,
                                        );
                                    }
                                }
                                release_bg_retry_waiter(&state, &key, generation, gate_token, true);
                                spawn_bg_refresh_attempt_claimed(
                                    &handle,
                                    location,
                                    fire_year,
                                    fire_month,
                                    settings_now,
                                    generation,
                                    attempt,
                                    &fire_key,
                                    token,
                                );
                                return true;
                            }
                            // Lost the claim race at the last instant:
                            // loop and wait for that fetch's deadline
                            // instead of dropping the retry.
                            std::thread::sleep(std::time::Duration::from_secs(1));
                        }
                        BgRetryStep::Wait(wait) => std::thread::sleep(wait),
                        BgRetryStep::GiveUp => {
                            return false;
                        }
                    }
                }
            }));
            match outcome {
                Ok(fired) => guard.fired = fired,
                Err(_) => {
                    use std::io::Write as _;
                    let _ = writeln!(
                        std::io::stderr(),
                        "[meeqat] bg retry waiter panicked; slot and gate released, \
                         retry relies on the next load_state"
                    );
                }
            }
        });
    if let Err(e) = spawned {
        // No waiter thread exists (the dropped closure also
        // released the live-thread reservation): release the
        // slot/gate so neither is stranded — transferring the
        // gate deadline to a successor if one already
        // replaced this waiter (round 15).
        let state = app.state::<AppState>();
        release_bg_retry_waiter(&state, &spawn_key, generation, gate_token, false);
        use std::io::Write as _;
        let _ = writeln!(
            std::io::stderr(),
            "[meeqat] bg retry waiter spawn failed ({e}); retry relies on the next load_state"
        );
    }
}

/// Spawn the throttled background refresh and, on success, emit the
/// FULL StatePayload as `times-updated` (days, location_label,
/// timezone, scale, source, latitude, longitude, method,
/// location_kind) — the old 3-field payload left the frontend
/// computing with stale coordinates/method (audit 15).
fn spawn_bg_refresh(
    app: &tauri::AppHandle,
    location: Location,
    year: i32,
    month: u32,
    settings: Settings,
    generation: u64,
) {
    spawn_bg_refresh_attempt(app, location, year, month, settings, generation, 0);
}

#[allow(clippy::too_many_arguments)]
fn spawn_bg_refresh_attempt(
    app: &tauri::AppHandle,
    location: Location,
    year: i32,
    month: u32,
    settings: Settings,
    generation: u64,
    attempt: u32,
) {
    if selftest::ui_test_requested() {
        return; // --ui-test never touches the network
    }
    let key = bg_fetch_key(&location, &settings, year, month);
    let token = {
        let state = app.state::<AppState>();
        match claim_bg_fetch(&state, &key) {
            Some(token) => token,
            None => return,
        }
    };
    spawn_bg_refresh_attempt_claimed(
        app, location, year, month, settings, generation, attempt, &key, token,
    );
}

/// The fetch itself, for a caller that ALREADY claimed `key`
/// in the fetch gate (the retry waiter, round 4 item 4, so
/// its claim cannot be raced between check and spawn).
#[allow(clippy::too_many_arguments)]
fn spawn_bg_refresh_attempt_claimed(
    app: &tauri::AppHandle,
    location: Location,
    year: i32,
    month: u32,
    settings: Settings,
    generation: u64,
    attempt: u32,
    key: &str,
    gate_token: u64,
) {
    let key = key.to_string();
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let current = handle.state::<AppState>();
        let (hint_country, hint_timezone) = fetch_hint(&current, &location);
        match fetch_effective(
            &location,
            year,
            month,
            &settings,
            hint_country.as_deref(),
            hint_timezone.as_deref(),
        )
        .await
        {
            Ok(fresh) => {
                let partial = fresh.is_partial();
                match save_cache_guarded(&current, generation, &fresh) {
                    GuardedSave::Saved => {
                        // Aladhan is authoritative again: confirm
                        // the saved location (timezone corrected,
                        // provisional cleared) for this same place.
                        let confirm_failed =
                            match confirm_saved_location(&current, generation, &fresh) {
                                Ok(_) => false,
                                Err(e) => {
                                    log_save_failure("saved_location", &e);
                                    true
                                }
                            };
                        // Snapshot-bound payload (round 6,
                        // item 2; verified round 7, item 2):
                        // settings + stored cache re-read and
                        // stamped inside cache_lock, and the
                        // stored cache must still BE this fetch
                        // — a newer explicit change that landed
                        // after our save makes this payload
                        // superseded, and it is NOT emitted with
                        // a fresh stamp over the newer place.
                        match payload_snapshot(&current, generation, &fresh, "live") {
                            Some(full) => {
                                if let Ok(value) = serde_json::to_value(&full) {
                                    let _ = handle.emit("times-updated", value);
                                }
                                // One owed-retry chain (round
                                // 10, simple item 11): a partial
                                // fetch's retry re-fetches AND
                                // re-confirms, so it covers a
                                // confirm failure too; a
                                // complete fetch whose confirm
                                // save failed schedules the same
                                // bounded backoff retry instead
                                // of merely freeing the gate and
                                // waiting for an unrelated
                                // load_state to heal the
                                // provisional saved location.
                                match bg_saved_retry_action(partial, confirm_failed) {
                                    BgSavedRetry::Partial => schedule_partial_retry(
                                        &handle,
                                        location,
                                        year,
                                        month,
                                        settings,
                                        generation,
                                        attempt,
                                        &key,
                                        gate_token,
                                        fresh.partial_error.as_deref(),
                                        true,
                                    ),
                                    BgSavedRetry::Confirm => schedule_partial_retry(
                                        &handle, location, year, month, settings, generation,
                                        attempt, &key, gate_token, None, false,
                                    ),
                                    BgSavedRetry::None => {}
                                }
                            }
                            None => {
                                // Superseded snapshot: a newer
                                // explicit change owns the state
                                // (and its own confirm/retry);
                                // free the gate at once.
                                release_bg_fetch_for_retry(
                                    &current,
                                    &key,
                                    gate_token,
                                    std::time::Duration::ZERO,
                                );
                            }
                        }
                    }
                    GuardedSave::Superseded => {
                        // A newer explicit change owns the state;
                        // free this key at once instead of
                        // poisoning it for the throttle window
                        // (audit round 3, item 7).
                        release_bg_fetch_for_retry(
                            &current,
                            &key,
                            gate_token,
                            std::time::Duration::ZERO,
                        );
                    }
                    GuardedSave::IoError(_) => {
                        // The fetch succeeded but the write did
                        // not: retry (bounded) instead of losing
                        // the refresh for 10 minutes.
                        schedule_partial_retry(
                            &handle, location, year, month, settings, generation, attempt, &key,
                            gate_token, None, partial,
                        );
                    }
                }
            }
            Err(e) => {
                // Offline recovery chain (bounded, backoff,
                // generation-checked): previously the gate was
                // merely released and recovery waited for an
                // unrelated load_state.
                schedule_partial_retry(
                    &handle,
                    location,
                    year,
                    month,
                    settings,
                    generation,
                    attempt,
                    &key,
                    gate_token,
                    Some(&e),
                    false,
                );
            }
        }
    });
}

/// Schedule the owed retry for an EXPLICIT partial/offline
/// result (sync_location, school/method change, import):
/// direct scheduling instead of relying on a later load_state
/// duplicating the fetch (audit round 3, item 7).
fn schedule_explicit_retry(
    app: &tauri::AppHandle,
    location: Location,
    year: i32,
    month: u32,
    settings: Settings,
    generation: u64,
    error_code: Option<&str>,
) {
    schedule_explicit_retry_inner(
        app, location, year, month, settings, generation, error_code, false,
    );
}

/// Explicit PARTIAL result (one month landed): even a
/// permanent code for the missing month enters the bounded
/// chain (round 7, simple item; see partial_fetch_retry_delay).
#[allow(clippy::too_many_arguments)]
fn schedule_explicit_partial_retry(
    app: &tauri::AppHandle,
    location: Location,
    year: i32,
    month: u32,
    settings: Settings,
    generation: u64,
    error_code: Option<&str>,
) {
    schedule_explicit_retry_inner(
        app, location, year, month, settings, generation, error_code, true,
    );
}

#[allow(clippy::too_many_arguments)]
fn schedule_explicit_retry_inner(
    app: &tauri::AppHandle,
    location: Location,
    year: i32,
    month: u32,
    settings: Settings,
    generation: u64,
    error_code: Option<&str>,
    is_partial: bool,
) {
    // Permanent FULL failures do not enter the chain at all
    // (round 5, simple item): an explicit change that failed
    // permanently is retried by the next explicit change /
    // load_state, not by eight background attempts. A partial
    // result is different (round 7): one month proved the
    // identity, so its permanent code still gets the bounded
    // chain instead of staying partial until load_state.
    let delay = if is_partial {
        partial_fetch_retry_delay(&location, error_code, 0)
    } else {
        fetch_retry_delay(&location, error_code, 0)
    };
    let Some(delay) = delay else {
        log_line!(
            "[meeqat] explicit fetch failed permanently ({}); no background retry chain",
            error_code.unwrap_or("unknown")
        );
        return;
    };
    schedule_bg_retry(app, location, year, month, settings, generation, 1, delay);
}

/// A sync whose save failed before ANYTHING was applied
/// (round 7, item 11): roll the claimed generation forward
/// (so the in-flight background fetch it invalidated is not
/// stranded) and schedule the explicit retry under the NEW
/// generation — scheduling under the rolled-back one would
/// make the waiter give up on its generation check, and
/// scheduling nothing left the claimed generation standing
/// with no fetch behind it. If the rollback fails, a newer
/// explicit change owns the state and its own scheduling;
/// do not fight it.
#[allow(clippy::too_many_arguments)]
fn rollback_and_schedule_explicit_retry(
    app: &tauri::AppHandle,
    state: &AppState,
    location: Location,
    year: i32,
    month: u32,
    settings: Settings,
    generation: u64,
) {
    if cache::rollback_generation(&state.generation, generation) {
        schedule_explicit_retry(app, location, year, month, settings, generation + 1, None);
    }
}

/// Which owed-retry chain a SAVED background fetch schedules
/// (round 10, simple item 11; pure for tests). A partial
/// fetch's retry re-fetches and re-confirms the saved
/// location, so it covers a confirm-save failure as well —
/// one chain, never two waiters for the same identity. A
/// complete fetch whose confirm save failed gets the
/// bounded chain on its own (previously the gate was only
/// freed after 60s and healing waited for a later
/// load_state, despite the comment promising self-heal).
#[derive(Debug, PartialEq, Eq)]
enum BgSavedRetry {
    Partial,
    Confirm,
    None,
}

fn bg_saved_retry_action(partial: bool, confirm_failed: bool) -> BgSavedRetry {
    if partial {
        BgSavedRetry::Partial
    } else if confirm_failed {
        BgSavedRetry::Confirm
    } else {
        BgSavedRetry::None
    }
}

/// Bounded retry scheduling shared by partial/failed background
/// fetches: while attempts remain, release the gate to the
/// backoff deadline and schedule the next attempt; past the
/// bound, release for a plain retry so the next load_state /
/// launch tries again.
#[allow(clippy::too_many_arguments)]
fn schedule_partial_retry(
    app: &tauri::AppHandle,
    location: Location,
    year: i32,
    month: u32,
    settings: Settings,
    generation: u64,
    attempt: u32,
    key: &str,
    gate_token: u64,
    error_code: Option<&str>,
    is_partial: bool,
) {
    let state = app.state::<AppState>();
    // Permanent/short-chain classification (round 5, simple
    // item): stop the chain instead of walking all 8 attempts
    // — except a PARTIAL result (round 7, simple item), whose
    // permanent code still gets the bounded chain because one
    // month proved the identity.
    let delay = if is_partial {
        partial_fetch_retry_delay(&location, error_code, attempt)
    } else {
        fetch_retry_delay(&location, error_code, attempt)
    };
    if let Some(delay) = delay {
        // Transfer this attempt's gate claim to the retry
        // waiter (round 9, simple item 8): freeing it first
        // let load_state duplicate the fetch when an
        // identical waiter already covered the retry.
        schedule_bg_retry_adopting(
            app,
            location,
            year,
            month,
            settings,
            generation,
            attempt + 1,
            delay,
            Some((key.to_string(), gate_token)),
        );
    } else {
        release_bg_fetch_after_failure(&state, key, gate_token);
    }
}

/// Build a payload from an EXISTING snapshot: `generation`
/// is the stamp taken when the snapshot was read inside
/// cache_lock (round 6, item 2), never minted here — minting
/// at construction let a stale snapshot outrank a newer
/// explicit change that landed while it was being built.
fn payload(cache: &Cache, settings: &Settings, source: &str, generation: u64) -> StatePayload {
    // A one-month partial cache (audit 16) is never presented as a
    // full sync; the frontend local engine covers the missing month.
    // A partial cache never leaves as "cache"/"live" (complete) on
    // any path, including the next launch (audit round 2, item 13).
    let source = if cache.is_partial() && (source == "live" || source == "cache") {
        "partial"
    } else {
        source
    };
    StatePayload {
        generation,
        days: cache.days.clone(),
        location_label: cache.location.label(),
        timezone: cache.timezone.clone(),
        scale: settings.scale,
        source: source.into(),
        latitude: cache.latitude,
        longitude: cache.longitude,
        method: cache.method,
        location_kind: location_kind(&cache.location).to_string(),
        asr_school: settings.asr_school,
        high_lat_rule: settings.high_lat_rule.clone(),
    }
}

// ---- Offline coordinates location (Ahmed's decision, 23 Dec 2026) ----
//
// «احفظ الإحداثيات وطبّقها فعلًا حتى أوفلاين»: coordinates chosen
// while offline are SAVED (cache::SavedLocation in settings.json,
// via Store::save_saved_location) and APPLIED immediately via the
// local engine, survive restart, and sync with Aladhan (which
// confirms/corrects the provisional device timezone) when the
// network returns. Exact persisted shape (cache.rs):
//   settings.saved_location = {
//     "name": "موقعي الحالي",
//     "location": {"kind":"coords","latitude":30.0,"longitude":31.0},
//     "latitude": 30.0, "longitude": 31.0,
//     "timezone": "Africa/Cairo", "timezone_provisional": true,
//     "country": null }
// While present it is the CURRENT location and wins over an older
// cache; a successful Aladhan sync replaces it with
// SavedLocation::from_cache (provisional flag cleared).

/// Windows time-zone key name -> IANA name (round 6, simple
/// item; pure for tests). Conservative table of the common
/// zones: an unmapped name returns None and the caller keeps
/// the explicit "timezone_required" error instead of
/// guessing. Mirrors the standard Windows->IANA mapping for
/// the listed zones (primary territory).
#[allow(dead_code)]
fn windows_timezone_to_iana(name: &str) -> Option<&'static str> {
    Some(match name.trim() {
        "Egypt Standard Time" => "Africa/Cairo",
        // Round 30, simple item 6: CLDR/Microsoft map
        // "Arabic Standard Time" (UTC+03:00 Baghdad) to
        // Asia/Baghdad — it was Asia/Riyadh, which also
        // steered country/method to Saudi Arabia/4 instead
        // of Iraq/5 on the offline/provisional path. The
        // lookalikes stay: "Arab Standard Time" (Kuwait,
        // Riyadh) and "Arabian Standard Time" (Abu Dhabi,
        // Muscat).
        "Arabic Standard Time" => "Asia/Baghdad",
        "Arab Standard Time" => "Asia/Riyadh",
        "Arabian Standard Time" => "Asia/Dubai",
        "Jordan Standard Time" => "Asia/Amman",
        "Syria Standard Time" => "Asia/Damascus",
        "Israel Standard Time" => "Asia/Jerusalem",
        "Middle East Standard Time" => "Asia/Beirut",
        "Turkey Standard Time" => "Europe/Istanbul",
        "Iran Standard Time" => "Asia/Tehran",
        "Afghanistan Standard Time" => "Asia/Kabul",
        "Pakistan Standard Time" => "Asia/Karachi",
        "India Standard Time" => "Asia/Kolkata",
        "Bangladesh Standard Time" => "Asia/Dhaka",
        "SE Asia Standard Time" => "Asia/Bangkok",
        "Singapore Standard Time" => "Asia/Singapore",
        "China Standard Time" => "Asia/Shanghai",
        "Tokyo Standard Time" => "Asia/Tokyo",
        "Korea Standard Time" => "Asia/Seoul",
        "W. Europe Standard Time" => "Europe/Berlin",
        "Central Europe Standard Time" => "Europe/Budapest",
        "Romance Standard Time" => "Europe/Paris",
        "GMT Standard Time" => "Europe/London",
        "UTC" => "UTC",
        "Morocco Standard Time" => "Africa/Casablanca",
        "South Africa Standard Time" => "Africa/Johannesburg",
        "E. Africa Standard Time" => "Africa/Nairobi",
        "Eastern Standard Time" => "America/New_York",
        "Central Standard Time" => "America/Chicago",
        "Mountain Standard Time" => "America/Denver",
        "Pacific Standard Time" => "America/Los_Angeles",
        "US Eastern Standard Time" => "America/Indiana/Indianapolis",
        "Canada Central Standard Time" => "America/Regina",
        "SA Eastern Standard Time" => "America/Sao_Paulo",
        "AUS Eastern Standard Time" => "Australia/Sydney",
        "New Zealand Standard Time" => "Pacific/Auckland",
        "Russian Standard Time" => "Europe/Moscow",
        "Central Asia Standard Time" => "Asia/Almaty",
        "Indonesia Western Standard Time" => "Asia/Jakarta",
        _ => return None,
    })
}

/// How long a FAILED Windows timezone derivation is
/// remembered before reg.exe is tried again (round 15).
#[cfg(any(windows, test))]
const WINDOWS_TIMEZONE_RETRY_AFTER: std::time::Duration = std::time::Duration::from_secs(60);

/// Cached Windows device timezone (rounds 14-15): a
/// successful derivation is pinned for the process, so a
/// saved location with an empty provisional timezone cannot
/// relaunch reg.exe on every load_state and every
/// retry-waiter wake-up; a failure (unmapped/absent zone,
/// or reg.exe exceeding its 3 s bound at a busy boot) is
/// remembered only for WINDOWS_TIMEZONE_RETRY_AFTER and
/// then retried, never pinned as None for the process
/// lifetime (round 15; mirrors aladhan.rs not caching a
/// failed HTTP client build). Trade-off, accepted with the
/// round-14 cache: an OS timezone change while Meeqat runs
/// is picked up on restart for this fallback path (a
/// confirmed saved/cache timezone never consults it). Pure
/// over (cache cell, now) for tests. The cell lock is held
/// across derive (bounded by the reg.exe timeout) so
/// concurrent callers share one derivation per window.
#[cfg(any(windows, test))]
fn cached_windows_timezone<F: FnOnce() -> Option<String>>(
    cache: &Mutex<Option<(Option<String>, std::time::Instant)>>,
    now: std::time::Instant,
    derive: F,
) -> Option<String> {
    let mut cell = cache
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((cached, at)) = &*cell {
        if cached.is_some() || now.saturating_duration_since(*at) < WINDOWS_TIMEZONE_RETRY_AFTER {
            return cached.clone();
        }
    }
    let derived = derive();
    *cell = Some((derived.clone(), now));
    derived
}

/// One read-only registry query via reg.exe, the same
/// mechanism autostart_entry_state uses (no registry crate
/// in the dependency set), mapping TimeZoneKeyName through
/// windows_timezone_to_iana. cfg(windows) is not compiled
/// on the audit machine: keep this minimal and fall through
/// to None on any failure.
#[cfg(windows)]
fn derive_windows_timezone_via_reg() -> Option<String> {
    let reg = std::env::var_os("SystemRoot")
        .map(|root| {
            std::path::PathBuf::from(root)
                .join("System32")
                .join("reg.exe")
        })
        .unwrap_or_else(|| std::path::PathBuf::from("reg.exe"));
    let output = run_command_timeout(
        &reg,
        &[
            "query",
            r"HKLM\SYSTEM\CurrentControlSet\Control\TimeZoneInformation",
            "/v",
            "TimeZoneKeyName",
        ],
        std::time::Duration::from_secs(3),
    )?;
    if !output.status.success() {
        return None;
    }
    let name = parse_reg_query_value(&String::from_utf8_lossy(&output.stdout), "TimeZoneKeyName")?;
    windows_timezone_to_iana(&name).map(str::to_string)
}

/// Device timezone derived in Rust when the frontend did not pass
/// one: TZ env (IANA name only), else the /etc/localtime symlink
/// target on Unix, else (Windows, round 6 simple item) the
/// registry TimeZoneKeyName mapped through
/// windows_timezone_to_iana, success cached and failure
/// retried after a minute (rounds 14-15).
/// An unmapped/absent zone is an explicit "timezone_required"
/// error instead of silently reusing the old location's zone
/// (which could be far away and wrong).
fn derive_device_timezone() -> Option<String> {
    if let Ok(tz) = std::env::var("TZ") {
        let tz = tz.trim().trim_start_matches(':').to_string();
        if cache::valid_timezone(&tz) {
            return Some(tz);
        }
    }
    #[cfg(windows)]
    {
        static WINDOWS_TIMEZONE: Mutex<Option<(Option<String>, std::time::Instant)>> =
            Mutex::new(None);
        if let Some(tz) = cached_windows_timezone(
            &WINDOWS_TIMEZONE,
            std::time::Instant::now(),
            derive_windows_timezone_via_reg,
        ) {
            return Some(tz);
        }
    }
    #[cfg(unix)]
    {
        if let Ok(target) = std::fs::read_link("/etc/localtime") {
            let text = target.to_string_lossy().replace('\\', "/");
            if let Some(idx) = text.find("zoneinfo/") {
                let tz = &text[idx + "zoneinfo/".len()..];
                if cache::valid_timezone(tz) {
                    return Some(tz.to_string());
                }
            }
        }
    }
    None
}

/// Provisional timezone for offline coordinates: the frontend's
/// device zone (Intl) when valid, else the Rust-derived device
/// zone, else an explicit error. Never the old location's zone.
fn provisional_timezone(passed: Option<&str>) -> Result<String, String> {
    if let Some(tz) = passed.map(str::trim).filter(|t| !t.is_empty()) {
        if cache::valid_timezone(tz) {
            return Ok(tz.to_string());
        }
        return Err("invalid_timezone".into());
    }
    derive_device_timezone().ok_or_else(|| "timezone_required".to_string())
}

/// Payload for a saved location applied by the local engine:
/// empty days (computed from lat/lng), honest source ("offline"
/// while the timezone is provisional, "local" once confirmed),
/// and the method implied by country/timezone.
fn saved_location_payload(
    saved: &SavedLocation,
    settings: &Settings,
    generation: u64,
) -> StatePayload {
    let saved_tz_valid = cache::valid_timezone(&saved.timezone);
    let timezone = if saved_tz_valid {
        saved.timezone.clone()
    } else {
        // Provisional + unknown: device zone if derivable, else
        // empty so the frontend falls back to its own Intl zone
        // rather than a wrong old-location zone.
        derive_device_timezone().unwrap_or_default()
    };
    // Country corrected from the saved timezone exactly as
    // fetch_hint does (round 6, simple item): a saved country
    // contradicting its own zone must not pick the method
    // here while the fetch picks another. Only a VALID saved
    // zone corrects — a derived device zone says nothing
    // about the saved place.
    let country = if saved_tz_valid {
        corrected_country(saved.country.as_deref(), Some(&timezone))
    } else {
        saved.country.clone()
    };
    StatePayload {
        generation,
        days: BTreeMap::new(),
        // Round 10, simple item 8: the label is DERIVED from
        // the location identity, never the free-form
        // saved.name. A backup could pair Riyadh coordinates
        // with name "بنها" and the widget showed "بنها" over
        // Riyadh times until a sync confirmed (and replaced)
        // it; the import summary already shows the honest
        // label + coordinates. There is no custom-name
        // feature to lose: every constructor sets name to
        // this same label («موقعي الحالي» for coords, the
        // city label otherwise), so legitimate displays are
        // unchanged and a planted name can no longer
        // masquerade as the place the times belong to.
        location_label: saved.location.label(),
        timezone: timezone.clone(),
        scale: settings.scale,
        source: if saved.timezone_provisional {
            "offline".into()
        } else {
            "local".into()
        },
        // Identity-only city: no engine coordinates (times
        // come from cache/sync); Benha identity supplies
        // its known position via engine_coords.
        latitude: saved.engine_coords().map(|c| c.0),
        longitude: saved.engine_coords().map(|c| c.1),
        method: effective_method(
            settings,
            &saved.location,
            country.as_deref(),
            Some(&timezone),
        ),
        location_kind: location_kind(&saved.location).to_string(),
        asr_school: settings.asr_school,
        high_lat_rule: settings.high_lat_rule.clone(),
    }
}

/// Payload from a FRESH settings snapshot (round 6, item 2):
/// settings re-read and stamped inside cache_lock at payload
/// time, so a fetch that started before a scale/high-lat
/// change never reverts it. Used by every fetch-completion
/// path (background, sync, refetch, import).
///
/// Round 7, item 2: the passed cache is NOT trusted as
/// current. The stored cache is re-read inside the same
/// cache_lock and must still be this fetch (same identity —
/// location/method/school/timezone — and same
/// fetched_at_unix; a partial merge keeps the fresh fetch's
/// identity and timestamp while adding the other month's
/// days, so the payload is built from the STORED cache).
/// Otherwise a newer explicit change landed after this
/// fetch saved, and stamping the old cache with the newest
/// generation would revert the widget to the old place:
/// return None (superseded — caller must not emit/return
/// it) instead of minting that stamp.
///
/// Round 8, important item 1: identity match alone is NOT
/// enough. A newer explicit choice can be SAVED with no
/// matching cache yet (offline coords B saved while the
/// stored cache is still A; a school/method change saved
/// before its refetch lands; cache B's write failing), so
/// the stored cache still IS this fetch while the current
/// choice has already moved past it. The caller's location
/// `generation` is therefore re-checked HERE, inside the
/// same cache_lock that serializes generation claims
/// (claim_generation_locked): if a newer change claimed
/// the generation after this fetch saved, refuse the stamp
/// instead of emitting the superseded place/identity as
/// the newest payload. Every caller already owns its
/// generation (background, sync, refetch, import).
fn payload_snapshot(
    state: &AppState,
    generation: u64,
    cache: &Cache,
    source: &str,
) -> Option<StatePayload> {
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if state.generation.load(std::sync::atomic::Ordering::SeqCst) != generation {
        return None;
    }
    let stored = state.store.load_cache()?;
    if stored.location.normalized() != cache.location.normalized()
        || stored.method != cache.method
        || stored.school != cache.school
        || stored.timezone != cache.timezone
        || stored.fetched_at_unix != cache.fetched_at_unix
    {
        return None;
    }
    let settings = state.store.load_settings();
    // Identity vs CURRENT settings (round 9, medium item 2):
    // a school/method choice is saved BEFORE its generation
    // claim (refetch_after_choice), so a background fetch of
    // the OLD identity can land in that gap with the
    // generation still current. payload() stamps
    // asr_school from settings, so stamping old-school days
    // would label them with the new school; refuse instead.
    // Method likewise for a complete cache. A PARTIAL cache
    // is exempt from the method check only: a corrective
    // refetch that failed leaves a partial cache whose
    // method honestly differs from the auto-implied one, and
    // payload() labels it with the cache's own method (the
    // school label is the one that must never lie).
    if stored.school != settings.asr_school {
        return None;
    }
    let want_method = effective_method(
        &settings,
        &stored.location,
        stored.country.as_deref(),
        Some(&stored.timezone),
    );
    if stored.method != want_method && !stored.is_partial() {
        return None;
    }
    let generation = next_payload_generation();
    Some(payload(&stored, &settings, source, generation))
}

/// Payload from a fetched cache whose WRITE failed but
/// whose saved choice landed (round 12 CacheFailed): the
/// stored cache is still the old place, so payload_snapshot
/// would refuse; verify instead, inside cache_lock, that
/// the generation is still ours and the saved choice is
/// exactly this fetch's, then stamp the fresh days. A newer
/// choice/import in between returns None (superseded).
fn fresh_payload_snapshot(
    state: &AppState,
    generation: u64,
    fresh: &Cache,
) -> Option<StatePayload> {
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if state.generation.load(std::sync::atomic::Ordering::SeqCst) != generation {
        return None;
    }
    let settings = state.store.load_settings();
    if settings.saved_location != SavedLocation::from_cache(fresh) {
        return None;
    }
    if fresh.school != settings.asr_school {
        return None;
    }
    // Method identity too (round 13), mirroring
    // payload_snapshot: a complete fresh cache fetched with
    // a method the current settings no longer imply (the
    // choice changed after the fetch, before this snapshot)
    // must not be stamped as current. A PARTIAL cache is
    // exempt for the same reason as there: payload() labels
    // it with the cache's own method and downgrades the
    // source to "partial", so nothing is mislabelled.
    let want_method = effective_method(
        &settings,
        &fresh.location,
        fresh.country.as_deref(),
        Some(&fresh.timezone),
    );
    if fresh.method != want_method && !fresh.is_partial() {
        return None;
    }
    let stamp = next_payload_generation();
    Some(payload(fresh, &settings, "live", stamp))
}

/// Same verification for a saved-location payload (round 7,
/// item 2 family): the stored saved location must still be
/// exactly this one inside cache_lock, or the payload is
/// superseded and must not be stamped/emitted over a newer
/// explicit choice. Only the verification, the settings
/// snapshot, and the stamp minting run inside cache_lock;
/// the payload itself is built AFTER releasing it (round
/// 14), because saved_location_payload may derive the
/// device timezone (reg.exe on Windows) and holding the
/// lock across that stalled guarded saves behind it. The
/// stamp is minted inside the lock, so a newer choice that
/// lands while the payload builds still gets a higher
/// stamp and wins in the frontend even if this payload is
/// delivered last.
fn saved_location_snapshot(state: &AppState, saved: &SavedLocation) -> Option<StatePayload> {
    let (settings, generation) = {
        let _guard = state
            .cache_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let settings = state.store.load_settings();
        if settings.saved_location.as_ref() != Some(saved) {
            return None;
        }
        (settings, next_payload_generation())
    };
    Some(saved_location_payload(saved, &settings, generation))
}

/// After a successful Aladhan sync, replace the saved location
/// with the confirmed one (timezone/country from Aladhan,
/// provisional cleared) — but only when the saved place is this
/// same location (or none), under cache_lock with the caller's
/// generation checked: an older sync must never overwrite a
/// newer explicit choice (audit round 3, item 6: the previous
/// unlocked read-then-save could). Ok(true) = confirmed (or
/// already confirmed), Ok(false) = skipped (superseded, or a
/// different newer place is saved), Err = the save itself
/// failed and the caller must surface/retry it. With no
/// saved place (legacy cache-only city, or the Benha
/// default) the confirmed record is CREATED: that is what
/// makes an ordinary city's identity durable instead of
/// living only in the expiring cache. A background confirm
/// landing during an import confirmation changes the
/// settings fingerprint, so the import aborts with its
/// named retryable error and succeeds on retry — never a
/// silent overwrite.
fn confirm_saved_location(
    state: &AppState,
    generation: u64,
    fresh: &Cache,
) -> Result<bool, String> {
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if state.generation.load(std::sync::atomic::Ordering::SeqCst) != generation {
        return Ok(false);
    }
    let current = state.store.load_saved_location();
    let same_or_none = current
        .as_ref()
        .is_none_or(|saved| saved.location == fresh.location);
    if !same_or_none {
        return Ok(false);
    }
    match SavedLocation::from_cache(fresh) {
        Some(confirmed) => {
            if current.as_ref() != Some(&confirmed) {
                state.store.save_saved_location(Some(confirmed))?;
            }
            Ok(true)
        }
        None => Ok(false),
    }
}

/// The current location identity: the saved explicit choice wins
/// over the cache (it may be newer than the last successful sync).
fn current_location(state: &AppState) -> Location {
    if let Some(saved) = state.store.load_saved_location() {
        return saved.location;
    }
    state
        .store
        .load_cache()
        .map(|c| c.location)
        .unwrap_or_else(default_location)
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
    if !cache::valid_year_month(year, month) || !cache::valid_date_key(&today) {
        return Err("invalid_date".into());
    }
    // One atomic snapshot (round 6, item 2): settings, saved
    // location and cache are read and stamped inside
    // cache_lock, so the reply's generation describes exactly
    // this state — a change landing after the snapshot gets a
    // higher stamp from its own path and wins in the frontend
    // even if this reply is delivered last. The LOCATION
    // generation is read in the same lock (round 7, item 3):
    // reading it after releasing the lock let a background
    // fetch for the snapshot's old place inherit a newer
    // explicit change's generation and overwrite its cache.
    // claim_generation_locked takes this same lock, so the
    // pair (place snapshot, generation) is atomic vs claims.
    let (settings, saved_location, cached, stamp, generation) = {
        let _guard = state
            .cache_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let settings = state.store.load_settings();
        let saved_location = settings.saved_location.clone();
        let cached = state.store.load_cache();
        let generation = state.generation.load(std::sync::atomic::Ordering::SeqCst);
        (
            settings,
            saved_location,
            cached,
            next_payload_generation(),
            generation,
        )
    };
    // A saved explicit location (in particular offline
    // coordinates) is the current location: apply it NOW via the
    // local engine and sync with Aladhan in the background; a
    // successful sync confirms/corrects the timezone.
    if let Some(saved) = saved_location {
        let cached_same_place = cached.filter(|c| c.location == saved.location);
        spawn_bg_refresh(
            &app,
            saved.location.clone(),
            year,
            month,
            settings.clone(),
            generation,
        );
        if let Some(cached) = cached_same_place {
            // Cache already holds this place: serve it (partial
            // stays "partial") when identity matches.
            let want_method = effective_method(
                &settings,
                &cached.location,
                cached.country.as_deref(),
                Some(&cached.timezone),
            );
            if cached.school == settings.asr_school && cached.method == want_method {
                return Ok(payload(&cached, &settings, "cache", stamp));
            }
        }
        return Ok(saved_location_payload(&saved, &settings, stamp));
    }
    if let Some(cached) = cached {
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
            // Usable offline. Refresh in background (throttled);
            // notify frontend with the full payload.
            spawn_bg_refresh(
                &app,
                cached.location.clone(),
                year,
                month,
                settings.clone(),
                generation,
            );
            return Ok(payload(&cached, &settings, "cache", stamp));
        }
        // Cache expired for today: NEVER await the network here —
        // first-open slowness (Ahmed's PC test) was this await plus
        // the frontend waiting on it before first render. Serve the
        // cache now (local calc covers today), refresh in background.
        spawn_bg_refresh(
            &app,
            cached.location.clone(),
            year,
            month,
            settings.clone(),
            generation,
        );
        if cached.school == settings.asr_school && cached.method == want_method {
            return Ok(payload(&cached, &settings, "cache", stamp));
        }
        // Wrong-school/method cache + offline: empty days -> frontend
        // dashes/fallback, never wrong-method times shown as current.
        return Ok(StatePayload {
            generation: stamp,
            days: BTreeMap::new(),
            location_label: cached.location.label(),
            timezone: cached.timezone.clone(),
            scale: settings.scale,
            source: "fallback".into(),
            latitude: cached.latitude,
            longitude: cached.longitude,
            // The wanted method, not the stale cache's: the local
            // engine must compute with the user's current choice
            // (e.g. changed offline) after a restart too.
            method: want_method,
            location_kind: location_kind(&cached.location).to_string(),
            asr_school: settings.asr_school,
            high_lat_rule: settings.high_lat_rule.clone(),
        });
    }
    // First run: default Benha, silently — but never block first
    // paint on the network. Local calc renders immediately from the
    // fallback coordinates; the fetch lands via times-updated.
    spawn_bg_refresh(
        &app,
        default_location(),
        year,
        month,
        settings.clone(),
        generation,
    );
    Ok(StatePayload {
        generation: stamp,
        days: BTreeMap::new(),
        location_label: "بنها، مصر".into(),
        timezone: "Africa/Cairo".into(),
        scale: settings.scale,
        source: "fallback".into(),
        latitude: Some(30.4668),
        longitude: Some(31.1848),
        method: effective_method(&settings, &default_location(), None, None),
        location_kind: location_kind(&default_location()).to_string(),
        asr_school: settings.asr_school,
        high_lat_rule: settings.high_lat_rule.clone(),
    })
}

/// Outcome of applying a fetched sync result.
#[derive(Debug, PartialEq, Eq)]
enum SyncApply {
    Applied,
    Superseded,
    SavedLocationFailed(String),
    CacheFailed(String),
}

/// Persist a fetched explicit location: saved choice FIRST
/// (confirmed by Aladhan, replacing any provisional offline
/// one; an ordinary city cache carries no coordinates, so
/// the saved record is the durable identity-only city —
/// never cleared back to the Benha default), then the
/// times cache — both generation-guarded
/// (round 4, simple item). A cache failure therefore never
/// loses the choice; a saved-location failure applies nothing.
#[cfg(test)]
fn apply_sync_result(state: &AppState, generation: u64, fresh: &Cache) -> SyncApply {
    apply_sync_result_counted(state, generation, fresh).0
}

/// apply_sync_result + the location-choice count (round 9,
/// important item 1): saved choice, cache and the count bump
/// all land inside ONE cache_lock section, so no newer
/// choice can interleave between the saved place and its
/// cache, and the returned count is exactly this apply's.
/// The count bumps once the choice is durable (even if the
/// cache write then fails: the choice IS applied).
fn apply_sync_result_counted(
    state: &AppState,
    generation: u64,
    fresh: &Cache,
) -> (SyncApply, Option<u64>) {
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if state.generation.load(std::sync::atomic::Ordering::SeqCst) != generation {
        return (SyncApply::Superseded, None);
    }
    if let Err(e) = state
        .store
        .save_saved_location(SavedLocation::from_cache(fresh))
    {
        return (SyncApply::SavedLocationFailed(e), None);
    }
    let choice_count = note_location_choice_applied(state);
    match state.store.save_cache(fresh) {
        Ok(()) => (SyncApply::Applied, Some(choice_count)),
        Err(e) => {
            log_save_failure("cache", &e);
            (SyncApply::CacheFailed(e), Some(choice_count))
        }
    }
}

/// Change location. Online: fetch + cache first, only then does
/// the new location replace the old. Offline COORDINATES (manual /
/// current-location): saved durably and applied immediately via
/// the local engine with an honest source "offline" (Ahmed's
/// decision 23 Dec 2026) — `timezone` is the device zone from the
/// frontend (Intl), stored provisionally until Aladhan corrects
/// it on the next successful sync; without a valid passed or
/// Rust-derived device zone this returns "timezone_required" /
/// "invalid_timezone" and saves nothing, never silently reusing
/// the old location's zone. A CITY still needs the network once
/// (no coordinates to compute with): errors "offline" |
/// "not_found" | "bad_response" | "invalid_location" and the old
/// location keeps showing.
#[tauri::command]
async fn sync_location(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    location: Location,
    year: i32,
    month: u32,
    timezone: Option<String>,
) -> Result<StatePayload, String> {
    if !cache::valid_year_month(year, month) {
        return Err("invalid_date".into());
    }
    location.validate()?;
    // Import protection (audit round 5, item 5): a sync/search
    // never claims the location generation while an import is
    // in flight, and a sync that started BEFORE an import
    // landed must not retry-win over the imported location
    // after the import superseded it. The applied-import
    // count captured here is re-checked on every retry.
    let imports_at_start = state
        .import_applied_count
        .load(std::sync::atomic::Ordering::SeqCst);
    // Location-choice count at start (round 9, important
    // item 1): updated to this sync's own apply count when
    // it lands; any other change means a newer explicit
    // choice B was applied while A was in flight.
    let mut choice_expected = state
        .location_choice_count
        .load(std::sync::atomic::Ordering::SeqCst);
    // Round 11, simple item 1: this sync's choice landed
    // durably at least once (online apply or offline save).
    // Exhaustion after that must not display a failure.
    let mut applied_choice = false;
    // Bounded retry on a generation race (audit round 3, item
    // 6): an explicit location change must not silently lose to
    // a concurrent school/method change. Retrying re-claims the
    // generation and reloads settings, so the location wins
    // while the other choice (already saved immediately by its
    // command) is reflected in this fetch. A change that keeps
    // racing past the bound returns "retry_exhausted" (round
    // 10), distinct from a real "superseded".
    for _attempt in 0..3 {
        if import_in_progress(&state) {
            // Round-11 review, simple gap 5: the choice
            // already applied and is showing; a later
            // import starting is not this sync's failure.
            if applied_choice {
                return Err("superseded".into());
            }
            return Err("import_in_progress".into());
        }
        // Conditional claim (round 10, medium item 4): the
        // choice/import counter check and the generation
        // claim are atomic inside cache_lock, so a newer
        // choice B applied at any point before this claim
        // refuses it — A can never pass the check, watch B
        // land, then claim a newer generation and write
        // over B. The claim also serializes against
        // in-flight guarded saves (they land before it or
        // see the new generation and refuse). Rolled back
        // only when nothing was applied (city fetch failure
        // / timezone error).
        let Some(generation) =
            claim_generation_if_retry_allowed(&state, choice_expected, imports_at_start)
        else {
            // A newer explicit choice (or an import) was
            // applied after this sync started: it wins for
            // good.
            return Err("superseded".into());
        };
        let settings = state.store.load_settings();
        let (hint_country, hint_timezone) = fetch_hint(&state, &location);
        // A fresh geolocation fix carries the device timezone:
        // the best method hint for coordinates with no saved
        // place yet.
        let hint_timezone = timezone
            .as_deref()
            .map(str::trim)
            .filter(|tz| cache::valid_timezone(tz))
            .map(str::to_string)
            .or(hint_timezone);
        let fresh = match fetch_effective(
            &location,
            year,
            month,
            &settings,
            hint_country.as_deref(),
            hint_timezone.as_deref(),
        )
        .await
        {
            Ok(fresh) => fresh,
            Err(e) => {
                if matches!(location, Location::Coords { .. }) {
                    let provisional = match provisional_timezone(timezone.as_deref()) {
                        Ok(tz) => tz,
                        Err(tz_err) => {
                            cache::rollback_generation(&state.generation, generation);
                            if applied_choice {
                                return Err("superseded".into());
                            }
                            return Err(tz_err);
                        }
                    };
                    let (latitude, longitude) = match location {
                        Location::Coords {
                            latitude,
                            longitude,
                        } => (latitude, longitude),
                        Location::City { .. } => unreachable!("coords checked above"),
                    };
                    let saved =
                        match SavedLocation::from_coords(latitude, longitude, provisional, true) {
                            Ok(saved) => saved,
                            Err(e) => {
                                cache::rollback_generation(&state.generation, generation);
                                if applied_choice {
                                    return Err("superseded".into());
                                }
                                return Err(e);
                            }
                        };
                    // Save under cache_lock + generation check,
                    // the same guard as cache saves; failure is
                    // returned, never a false success.
                    match save_saved_location_counted(&state, generation, Some(saved.clone())) {
                        Ok(choice_count) => {
                            choice_expected = choice_count;
                            applied_choice = true;
                            schedule_explicit_retry(
                                &app,
                                location.clone(),
                                year,
                                month,
                                settings.clone(),
                                generation,
                                Some(&e),
                            );
                            broadcast_settings_changed(&app);
                            // Verified snapshot (round 7,
                            // item 2): a newer explicit choice
                            // that landed after our save wins;
                            // retry as superseded instead of
                            // stamping the old place newest.
                            match saved_location_snapshot(&state, &saved) {
                                Some(payload) => return Ok(payload),
                                None => continue,
                            }
                        }
                        Err(e) if e == "superseded" => continue,
                        Err(e) => {
                            // Nothing applied (round 7,
                            // item 11): roll the generation
                            // forward and schedule the retry
                            // instead of stranding both.
                            rollback_and_schedule_explicit_retry(
                                &app,
                                &state,
                                location.clone(),
                                year,
                                month,
                                settings.clone(),
                                generation,
                            );
                            if applied_choice {
                                return Err("superseded".into());
                            }
                            return Err(e);
                        }
                    }
                }
                cache::rollback_generation(&state.generation, generation);
                // Applied earlier, fetch failed now (network
                // drop on the retry): the place is showing,
                // so no failure message (round-11 review).
                if applied_choice {
                    return Err("superseded".into());
                }
                return Err(e);
            }
        };
        // The explicit choice is persisted BEFORE the cache
        // (round 4, simple item): previously the cache saved
        // first and a saved_location failure left the OLD saved
        // place winning in load_state, silently losing the
        // choice on restart despite the visible error. Now a
        // cache failure after the choice is durable only loses
        // the times cache (healed by the scheduled retry, the
        // saved place applying locally meanwhile), and a
        // saved_location failure applies nothing at all.
        let (sync_outcome, applied_choice_count) =
            apply_sync_result_counted(&state, generation, &fresh);
        if let Some(choice_count) = applied_choice_count {
            choice_expected = choice_count;
            applied_choice = true;
        }
        match sync_outcome {
            SyncApply::Applied => {
                if fresh.is_partial() {
                    schedule_explicit_partial_retry(
                        &app,
                        location.clone(),
                        year,
                        month,
                        settings.clone(),
                        generation,
                        fresh.partial_error.as_deref(),
                    );
                }
                broadcast_settings_changed(&app);
                // Verified snapshot (round 7, item 2): if a
                // newer explicit change already replaced this
                // cache, do not stamp it newest — retry as
                // superseded, like an apply-time supersede.
                match payload_snapshot(&state, generation, &fresh, "live") {
                    Some(payload) => return Ok(payload),
                    None => continue,
                }
            }
            SyncApply::Superseded => continue,
            SyncApply::SavedLocationFailed(e) => {
                // Nothing was applied (round 7, item 11):
                // previously the claimed generation simply
                // stood, invalidating the in-flight background
                // fetch with no retry behind it. Roll it
                // forward and schedule the heal.
                rollback_and_schedule_explicit_retry(
                    &app,
                    &state,
                    location.clone(),
                    year,
                    month,
                    settings.clone(),
                    generation,
                );
                if applied_choice {
                    return Err("superseded".into());
                }
                return Err(format!(
                    "saved_location_save_failed: {}",
                    bounded_error_text(&e)
                ));
            }
            SyncApply::CacheFailed(e) => {
                // Choice is durable; heal the cache in the
                // background instead of losing the sync.
                // Round 12: the location IS applied and
                // showing, so this must not surface as a
                // failure — return the fresh payload (built
                // from the fetched cache, verified against
                // the generation + saved choice inside
                // cache_lock) or "superseded" when a newer
                // choice already replaced it.
                log_save_failure("cache", &e);
                schedule_explicit_retry(
                    &app,
                    location.clone(),
                    year,
                    month,
                    settings.clone(),
                    generation,
                    None,
                );
                broadcast_settings_changed(&app);
                match fresh_payload_snapshot(&state, generation, &fresh) {
                    Some(payload) => return Ok(payload),
                    None => return Err("superseded".into()),
                }
            }
        }
    }
    // Retries exhausted (round 10, medium item 4 supplement):
    // a distinct code the frontend displays, unless a newer
    // explicit choice/import really landed meanwhile — then
    // it is a true "superseded" and B/import is showing.
    Err(sync_exhaustion_code(
        choice_expected,
        state
            .location_choice_count
            .load(std::sync::atomic::Ordering::SeqCst),
        imports_at_start,
        state
            .import_applied_count
            .load(std::sync::atomic::Ordering::SeqCst),
        applied_choice,
    )
    .into())
}

#[tauri::command]
fn save_settings(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    scale: f64,
    // Round 12 contract: MANDATORY (was Option). The frontend
    // always sends the counter captured at click time; Rust
    // no longer accepts a probe without it, so a pre-import
    // scale can never land over an applied import just
    // because the counter was missing at click time.
    expected_import_count: u64,
) -> Result<(), String> {
    // Conditional probe save (round-11 review, medium gap
    // 2): the check runs inside cache_lock with the write —
    // apply_import bumps the counter under the same lock —
    // so a probe can never write its pre-import scale over
    // an import that applied after the widget's last shell
    // read, nor report "free" for a slot an import already
    // used. Refusal code: import_applied.
    // update_settings preserves autostart/tray fields (see cache.rs).
    update_settings_guarded_expected_checked(
        &state,
        expected_import_count,
        "import_applied",
        |s| {
            s.scale = scale;
            Ok(())
        },
    )?;
    // The settings window must see the new scale too (round
    // 6, item 1): broadcast from the command itself.
    broadcast_settings_changed(&app);
    Ok(())
}

/// Query real state: autostart from the OS registration (plugin
/// `is_enabled`), tray from the last successful `set_visible` apply.
///
/// Round 8, simple item 5: reads are serialized with
/// autostart/tray applies on shell_apply_lock. Reading
/// is_enabled() unlocked (round 7) let a slow read observe
/// the OLD actual state, then take its settings snapshot +
/// stamp AFTER a toggle applied and saved — presenting the
/// stale actual with the newest stamp over the toggle's own
/// shell. Under the apply lock a read either completes
/// before the toggle (older stamp, old actual) or starts
/// after it (newer stamp, new actual). Callers already
/// holding shell_apply_lock (apply_*_locked, import
/// post-apply) must use shell_state_locked — this wrapper
/// would deadlock.
fn shell_state(app: &tauri::AppHandle) -> ShellState {
    let state = app.state::<AppState>();
    let _read_guard = state
        .shell_apply_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    shell_state_locked(app)
}

/// Effective shortcut_error for a shell snapshot (round 9,
/// simple item 7): a pending registration error (write
/// refused during an import) overlays the stored one while
/// the shortcut pair it was computed from is still current,
/// and is flushed to disk once the import slot is free — so
/// an import that aborts after the refusal no longer leaves
/// dead shortcuts with no message in the panel. A pending
/// error for a superseded pair is dropped, never shown
/// against the new pair.
fn flush_pending_shortcut_error(state: &AppState, settings: &Settings) -> Option<String> {
    let pending = state
        .pending_shortcut_error
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let Some((toggle, stop, error)) = pending else {
        return settings.shortcut_error.clone();
    };
    if toggle != settings.shortcut_toggle || stop != settings.shortcut_stop {
        *state
            .pending_shortcut_error
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
        return settings.shortcut_error.clone();
    }
    if !import_in_progress(state) {
        let flushed = update_settings_guarded_internal_checked(state, |s| {
            if s.shortcut_toggle != toggle || s.shortcut_stop != stop {
                return Err("superseded".to_string());
            }
            s.shortcut_error = error.clone();
            Ok(())
        });
        match flushed {
            Ok(_) => {
                *state
                    .pending_shortcut_error
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
            }
            Err(e) if e == "superseded" => {
                *state
                    .pending_shortcut_error
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
                return settings.shortcut_error.clone();
            }
            Err(e) => log_save_failure("settings", &e),
        }
    }
    error
}

/// shell_state with shell_apply_lock already held.
fn shell_state_locked(app: &tauri::AppHandle) -> ShellState {
    let state = app.state::<AppState>();
    // Query the OS registration BEFORE taking cache_lock
    // (round 7, simple item): is_enabled() can touch the
    // registry/filesystem and must not block every guarded
    // save behind it. It runs under shell_apply_lock
    // (round 8, simple item 5), so no autostart apply can
    // change the actual state between this query and the
    // stamped snapshot below.
    let autostart_query = query_autostart_enabled(app);
    // Snapshot + stamp inside cache_lock (round 6, item 2):
    // settings, tray/error slots and the generation describe
    // one moment; influential saves take the same lock, so
    // this shell can never carry a newer stamp than the
    // state it shows. NEVER call while holding cache_lock.
    let (
        mut settings,
        generation,
        tray_visible,
        ramadan_reminder_error,
        prayer_notification_error,
        import_applied_count,
    ) = {
        let _snapshot_guard = state
            .cache_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let settings = state.store.load_settings();
        let generation = next_payload_generation();
        // Bind before constructing: a mutex-guard temporary in a struct
        // field lives to end of block, past `state` (E0597, CI 51153973838).
        let tray_visible = *state
            .tray_actual
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let ramadan_reminder_error = state
            .ramadan_reminder_error
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let prayer_notification_error = state
            .prayer_notification_error
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        // Counter INSIDE the snapshot section (round-11
        // review, medium gap 3): apply_import bumps it
        // under this same cache_lock, so the count always
        // describes the settings snapshot beside it — never
        // a pre-import snapshot carrying a post-import count.
        let import_applied_count = state
            .import_applied_count
            .load(std::sync::atomic::Ordering::SeqCst);
        (
            settings,
            generation,
            tray_visible,
            ramadan_reminder_error,
            prayer_notification_error,
            import_applied_count,
        )
    };
    let shortcut_error = flush_pending_shortcut_error(&state, &settings);
    let (autostart, autostart_error) = match autostart_query {
        Ok(actual) => {
            // Clear a stale stored error once reality matches the
            // preference again (e.g. fixed outside the app) —
            // AFTER releasing the snapshot lock (round 7,
            // simple item: previously a file write inside
            // cache_lock, unbroadcast), and only if the stored
            // preference/error are still exactly the ones this
            // snapshot saw, so a racing autostart apply's newer
            // error is never cleared by a stale shell read.
            if actual == settings.autostart && settings.autostart_error.is_some() {
                let snapshot_pref = settings.autostart;
                let snapshot_error = settings.autostart_error.clone();
                let cleared = update_settings_guarded_internal_checked(&state, |s| {
                    if s.autostart != snapshot_pref || s.autostart_error != snapshot_error {
                        return Err("superseded".to_string());
                    }
                    s.autostart_error = None;
                    Ok(())
                });
                match cleared {
                    Ok(_) => settings.autostart_error = None,
                    Err(e) if e == "superseded" => {}
                    Err(e) => {
                        log_save_failure("settings", &e);
                        settings.autostart_error = None;
                    }
                }
            }
            (actual, settings.autostart_error)
        }
        Err(e) => (settings.autostart, Some(e)),
    };
    let shell_language = settings.language.clone();
    ShellState {
        generation,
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
        theme: settings.theme.clone(),
        settings_theme: settings
            .settings_theme
            .unwrap_or_else(|| settings.theme.clone()),
        font_scale: settings.font_scale,
        ramadan_mode: settings.ramadan_mode,
        ramadan_reminder: settings.ramadan_reminder,
        high_lat_rule: settings.high_lat_rule,
        shortcut_toggle: decode_shortcut(&settings.shortcut_toggle),
        shortcut_stop: decode_shortcut(&settings.shortcut_stop),
        shortcut_error,
        ramadan_reminder_error,
        prayer_notification_error,
        update_auto_check: settings.update_auto_check,
        version: env!("CARGO_PKG_VERSION").to_string(),
        tracking_enabled: settings.tracking_enabled,
        tracking: settings.tracking,
        monitor_name: settings.monitor_name,
        scale: settings.scale,
        wayland_warning: wayland_warning(&shell_language),
        import_applied_count,
    }
}

/// Reflect real state in the tray menu checkmarks.
fn sync_tray_checks(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    let _read_guard = state
        .shell_apply_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    sync_tray_checks_locked(app);
}

/// sync_tray_checks with shell_apply_lock already held.
fn sync_tray_checks_locked(app: &tauri::AppHandle) {
    let shell = shell_state_locked(app);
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

/// OS autostart entry as found on disk / in the registry
/// (audit round 5, item 9). The plugin's `is_enabled` is an
/// existence check only: a portable/AppImage copy that moved
/// leaves an entry pointing at the OLD path, shown as
/// enabled, launching nothing (or the old copy) forever.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AutostartScope {
    /// HKCU on Windows; the per-user entry elsewhere. The
    /// plugin's enable() reliably rewrites this one
    /// (Dynamic mode falls back to it without admin).
    User,
    /// HKLM on Windows: may be unwritable without admin, so
    /// a stale system cell alone must not trigger a repair
    /// rewrite on every boot once a current user cell exists.
    System,
}

#[derive(Debug, PartialEq, Eq)]
struct AutostartCell {
    scope: AutostartScope,
    /// Target path the entry would launch; None = entry
    /// present but no readable target (round 6, item 7:
    /// previously treated as healthy when registered).
    target: Option<String>,
    /// Explicit OS-level opt-out for THIS cell: Windows
    /// Task Manager StartupApproved disabled, Linux Hidden /
    /// X-GNOME-Autostart-enabled=false, macOS plist Disabled.
    /// One cell's opt-out must not block repairing the other
    /// (round 6, item 7), and repair of the other must not
    /// be read as overriding this one.
    explicitly_disabled: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum AutostartEntry {
    Missing,
    Present {
        cells: Vec<AutostartCell>,
    },
    /// Could not be read (spawn/IO failure). Round 6,
    /// item 7: with the preference on this is repaired by
    /// rewriting the entry, not silently trusted forever.
    Unknown,
}

#[derive(Debug, PartialEq, Eq)]
enum AutostartStartupAction {
    /// First registration (or retry after recorded failure).
    Register,
    /// Entry exists and is OS-enabled but points at a stale
    /// path: rewrite it to the current executable.
    Repair,
    /// Explicit OS opt-out: never re-register over it.
    RespectOsOptOut,
    None,
}

/// Path comparison for autostart targets (pure for tests):
/// Windows/macOS paths compare case-insensitively (either
/// separator on Windows; APFS is case-insensitive by
/// default, so a case-only plist difference must not read
/// as stale and rewrite every boot); quotes are ignored.
fn autostart_target_stale(target: &str, current: &str, case_insensitive: bool) -> bool {
    let normalize = |path: &str| {
        let trimmed = path.trim().trim_matches('"').trim();
        if case_insensitive {
            trimmed
                .replace('\\', "/")
                .trim_end_matches('/')
                .to_lowercase()
        } else {
            trimmed.trim_end_matches('/').to_string()
        }
    };
    normalize(target) != normalize(current)
}

/// Startup decision (pure for tests). An OS-enabled entry
/// with a stale target is repaired even when registration
/// succeeded before (the moved-portable case); an explicit
/// OS opt-out and a deleted entry after successful
/// registration are both respected.
fn autostart_startup_action(
    preference: bool,
    registered: bool,
    entry: &AutostartEntry,
    current_target: &str,
    case_insensitive: bool,
) -> AutostartStartupAction {
    if !preference {
        return AutostartStartupAction::None;
    }
    match entry {
        AutostartEntry::Unknown => {
            // Unreadable entry + preference on: rewrite it
            // (round 6, item 7) instead of trusting a
            // registration that may point nowhere. The
            // plugin enable is idempotent; if the read keeps
            // failing the rewrite repeats, which is the
            // honest cost of a broken entry.
            if registered {
                AutostartStartupAction::Repair
            } else {
                AutostartStartupAction::Register
            }
        }
        AutostartEntry::Missing => {
            if registered {
                // Deleted after successful registration:
                // respected (OS-level removal is an opt-out).
                AutostartStartupAction::None
            } else {
                AutostartStartupAction::Register
            }
        }
        AutostartEntry::Present { cells } => {
            if cells.is_empty() {
                return AutostartStartupAction::Repair;
            }
            let needs_repair = |cell: &AutostartCell| {
                !cell.explicitly_disabled
                    && match &cell.target {
                        None => true,
                        Some(target) => {
                            autostart_target_stale(target, current_target, case_insensitive)
                        }
                    }
            };
            let has_current_enabled = cells.iter().any(|cell| {
                !cell.explicitly_disabled
                    && cell.target.as_deref().is_some_and(|target| {
                        !autostart_target_stale(target, current_target, case_insensitive)
                    })
            });
            // A stale/targetless USER cell is always repaired
            // (the plugin rewrites it reliably), even when
            // the system cell is disabled — one cell's
            // opt-out does not block the other's repair.
            if cells
                .iter()
                .any(|cell| cell.scope == AutostartScope::User && needs_repair(cell))
            {
                return AutostartStartupAction::Repair;
            }
            // A stale SYSTEM cell is repaired only when no
            // current enabled cell exists: once a current
            // user entry is in place, rewriting on every boot
            // cannot remove the (possibly admin-owned) HKLM
            // value and would loop forever (round 6, item 7).
            // The stale system cell is logged at startup.
            if !has_current_enabled
                && cells
                    .iter()
                    .any(|cell| cell.scope == AutostartScope::System && needs_repair(cell))
            {
                return AutostartStartupAction::Repair;
            }
            if cells.iter().any(|cell| cell.explicitly_disabled) {
                // No repair owed and an explicit opt-out
                // exists: it governs.
                return AutostartStartupAction::RespectOsOptOut;
            }
            if has_current_enabled || registered {
                AutostartStartupAction::None
            } else {
                AutostartStartupAction::Register
            }
        }
    }
}

/// True when a stale/targetless SYSTEM cell remains that
/// startup deliberately does not rewrite (a current user
/// cell exists): logged once per boot so the leftover is
/// visible, not silently launching an old copy unnoticed.
fn autostart_has_stale_system_cell(
    entry: &AutostartEntry,
    current_target: &str,
    case_insensitive: bool,
) -> bool {
    match entry {
        AutostartEntry::Present { cells } => cells.iter().any(|cell| {
            cell.scope == AutostartScope::System
                && !cell.explicitly_disabled
                && match &cell.target {
                    None => true,
                    Some(target) => {
                        autostart_target_stale(target, current_target, case_insensitive)
                    }
                }
        }),
        _ => false,
    }
}

/// First Exec argument of a .desktop entry (pure for tests).
/// Round 12: only the [Desktop Entry] group counts — an
/// Exec under [Desktop Action ...] (or before any group)
/// is not the autostart command; with duplicate Exec keys
/// the LAST one wins, matching keyfile parsers.
#[allow(dead_code)]
fn parse_desktop_exec(content: &str) -> Option<String> {
    let mut in_desktop_entry = false;
    let mut exec: Option<&str> = None;
    for raw in content.lines() {
        let line = raw.trim();
        if line.starts_with('[') && line.ends_with(']') {
            in_desktop_entry = line == "[Desktop Entry]";
            continue;
        }
        if in_desktop_entry {
            if let Some(value) = line.strip_prefix("Exec=") {
                exec = Some(value);
            }
        }
    }
    let line = exec?;
    let line = line.trim();
    if let Some(rest) = line.strip_prefix('"') {
        // Reverse BOTH escaping layers the writer
        // (auto-launch quote_xdg_exec_argument) applies
        // (round 6, item 7): desktop-entry string escaping
        // AND Exec argument quoting. Writer codewords:
        //   backslash -> 4 backslashes
        //   " ` $     -> 2 backslashes + the char
        //   newline/tab/CR -> \n \t \r,  % -> %%
        // Decoding only one layer left a doubled backslash
        // in paths containing one, so the target compared
        // stale and the entry was rewritten every boot.
        // Greedy left-to-right over the codewords is exact
        // for writer output; legacy single-layer escapes
        // (\" and \\) are accepted as a fallback.
        let chars: Vec<char> = rest.chars().collect();
        let mut out = String::new();
        let mut i = 0;
        while i < chars.len() {
            let c = chars[i];
            if c == '"' {
                break;
            }
            if c == '\\' {
                let run = chars[i..].iter().take_while(|ch| **ch == '\\').count();
                let after = chars.get(i + run).copied();
                if run >= 4 {
                    out.push('\\');
                    i += 4;
                } else if run == 2 && matches!(after, Some('"' | '`' | '$')) {
                    out.push(after.unwrap());
                    i += 3;
                } else if run == 2 {
                    // Legacy one-layer doubled backslash.
                    out.push('\\');
                    i += 2;
                } else {
                    match after {
                        Some('n') => {
                            out.push('\n');
                            i += 2;
                        }
                        Some('t') => {
                            out.push('\t');
                            i += 2;
                        }
                        Some('r') => {
                            out.push('\r');
                            i += 2;
                        }
                        Some('s') => {
                            out.push(' ');
                            i += 2;
                        }
                        Some(other) => {
                            // Legacy \" \` \$ or unknown
                            // escape: the char itself.
                            out.push(other);
                            i += 2;
                        }
                        None => {
                            out.push('\\');
                            i += 1;
                        }
                    }
                }
            } else if c == '%' && chars.get(i + 1) == Some(&'%') {
                out.push('%');
                i += 2;
            } else {
                out.push(c);
                i += 1;
            }
        }
        return Some(out);
    }
    line.split_whitespace()
        .next()
        .map(|token| token.replace("%%", "%"))
}

/// Explicit OS opt-out in a .desktop entry. Round 11,
/// simple item 4: only keys inside the [Desktop Entry]
/// group count — a Hidden=true under some other group
/// (e.g. a [Desktop Action ...] section, or before any
/// group header) does not disable the autostart entry,
/// and reading it as an opt-out left a launching entry
/// in place / blocked repair. Group names are
/// case-sensitive per the Desktop Entry spec.
#[allow(dead_code)]
fn desktop_entry_disabled(content: &str) -> bool {
    // Round 12, spec-exact: Desktop Entry keys are
    // case-sensitive and boolean values are the lowercase
    // literals "true"/"false" — `hidden=TRUE` is not an
    // opt-out a conforming session honours, and reading it
    // as one blocked repair of a launching entry. Duplicate
    // keys: the last occurrence wins (keyfile behaviour),
    // so Hidden=true followed by Hidden=false is enabled.
    let mut in_desktop_entry = false;
    let mut hidden: Option<bool> = None;
    let mut gnome_enabled: Option<bool> = None;
    for line in content.lines() {
        let line = line.trim();
        if line.starts_with('[') && line.ends_with(']') {
            in_desktop_entry = line == "[Desktop Entry]";
            continue;
        }
        if !in_desktop_entry {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        match (key.trim(), value.trim()) {
            ("Hidden", "true") => hidden = Some(true),
            ("Hidden", "false") => hidden = Some(false),
            ("X-GNOME-Autostart-enabled", "true") => gnome_enabled = Some(true),
            ("X-GNOME-Autostart-enabled", "false") => gnome_enabled = Some(false),
            _ => {}
        }
    }
    hidden == Some(true) || gnome_enabled == Some(false)
}

/// Cap for reading an OS autostart entry file (round 11,
/// medium item 4). A real .desktop entry / LaunchAgent
/// plist is a few hundred bytes; 64 KiB is generous for
/// long paths and localized names while bounding memory.
#[allow(dead_code)]
const MAX_AUTOSTART_ENTRY_BYTES: u64 = 64 * 1024;

/// Read an autostart entry file with the same protection
/// as settings/cache (round 11, medium item 4): regular
/// files only, size-capped DURING the read, non-blocking
/// open on Unix — a FIFO planted at Meeqat.desktop /
/// Meeqat.plist can no longer freeze startup forever and
/// a huge file cannot exhaust memory. Missing stays
/// distinct from unreadable/too-large.
#[allow(dead_code)]
fn read_autostart_entry(path: &std::path::Path) -> cache::RawFile {
    cache::read_raw_capped(path, MAX_AUTOSTART_ENTRY_BYTES)
}

/// HOME for autostart paths (round 11, simple item 5;
/// pure for tests): only a non-empty ABSOLUTE path is
/// trusted. An empty/relative HOME would resolve the
/// entry against the process working directory — reading,
/// copying over, or deleting a Meeqat.desktop there is
/// never the user's autostart entry. None = unknown home;
/// callers must not act on a guessed path.
#[allow(dead_code)]
fn autostart_home(home: Option<std::ffi::OsString>) -> Option<std::path::PathBuf> {
    home.map(std::path::PathBuf::from)
        .filter(|home| home.is_absolute())
}

/// Remove a non-regular file squatting on our own autostart
/// entry path (round-11 review, medium gap 1): the capped
/// READ cannot freeze startup any more, but the plugin's
/// enable opens the entry for writing with truncate —
/// opening a FIFO for writing blocks forever with no
/// reader, inside setup under shell_apply_lock. Only our
/// exact entry name is ever touched; a non-empty directory
/// is an honest error, not a recursive delete.
///
/// Round 12: a SYMLINK is no longer deleted outright — a
/// dotfiles-managed entry (link to a regular file, or a
/// dangling link whose target the write will create) is
/// intentional and the plugin writing through it is the
/// desired behaviour. Only a symlink resolving to an
/// EXISTING non-regular file (FIFO/device/dir — the
/// blocking/redirect hazard) is unlinked, itself only.
/// Path-based for tests.
#[allow(dead_code)]
fn clear_non_regular_autostart_entry(path: &std::path::Path) -> Result<(), String> {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(bounded_error_text(&e.to_string())),
    };
    if meta.file_type().is_file() {
        return Ok(());
    }
    if meta.file_type().is_symlink() {
        return match std::fs::metadata(path) {
            // Link to a regular file: intentional, keep.
            Ok(target) if target.is_file() => Ok(()),
            // Dangling link: the write creates the target.
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            // Link to FIFO/device/dir or unreadable target:
            // unlink the link itself, never the target.
            _ => std::fs::remove_file(path)
                .or_else(|_| std::fs::remove_dir(path))
                .map_err(|e| bounded_error_text(&e.to_string())),
        };
    }
    if meta.file_type().is_dir() {
        std::fs::remove_dir(path).map_err(|e| bounded_error_text(&e.to_string()))
    } else {
        std::fs::remove_file(path).map_err(|e| bounded_error_text(&e.to_string()))
    }
}

/// Query the plugin's is_enabled WITHOUT ever handing it a
/// relative HOME (round 12): on Linux/macOS the plugin
/// resolves the entry from HOME itself, so every query site
/// (shell state, tray menu, startup) goes through here —
/// a non-absolute HOME is an honest error/unknown, never a
/// working-directory-relative read. Windows (registry) is
/// unaffected.
fn query_autostart_enabled(app: &tauri::AppHandle) -> Result<bool, String> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if autostart_home(std::env::var_os("HOME")).is_none() {
        return Err("autostart unavailable: HOME is not an absolute path".to_string());
    }
    app.autolaunch()
        .is_enabled()
        .map_err(|e| bounded_error_text(&e.to_string()))
}

/// Preflight before delegating to the auto-launch plugin
/// (round-11 review, medium gap 1 + simple gap 4): on
/// Linux/macOS the plugin resolves the entry from HOME
/// itself (dirs passes a relative HOME through), so a
/// relative/empty HOME would make it write/delete a
/// Meeqat.desktop relative to the working directory, and a
/// FIFO on the entry path would block its write. Refuse
/// honestly on a bad HOME and clear non-regular entries
/// first (intentional symlinks kept, round 12); Windows
/// (registry) needs neither.
///
/// Residual TOCTOU (round 12, documented): the plugin opens
/// the path itself, so a same-user attacker swapping the
/// entry for a FIFO between this check and the plugin's
/// open could still block that one write. The window is
/// the plugin call immediately after preflight, the swap
/// needs write access to the user's own autostart dir
/// (already code-execution-equivalent at login), and no
/// API lets us hand the plugin an opened fd — narrowing
/// further is not possible from here.
fn autostart_preflight() -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        let Some(home) = autostart_home(std::env::var_os("HOME")) else {
            return Err("autostart unavailable: HOME is not an absolute path".to_string());
        };
        let xdg = std::env::var_os("XDG_CONFIG_HOME").map(std::path::PathBuf::from);
        for path in linux_autostart_paths(&home, xdg.as_deref()) {
            clear_non_regular_autostart_entry(&path)?;
        }
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        let Some(home) = autostart_home(std::env::var_os("HOME")) else {
            return Err("autostart unavailable: HOME is not an absolute path".to_string());
        };
        clear_non_regular_autostart_entry(
            &home
                .join("Library")
                .join("LaunchAgents")
                .join("Meeqat.plist"),
        )
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        Ok(())
    }
}

/// Startup, preference OFF (round 11, simple item 3; pure
/// for tests): must the plugin disable be attempted?
/// Yes when the entry is enabled OR its state is unknown
/// (is_enabled errored) — treating an error as "disabled"
/// left a legacy entry launching at login against the
/// explicit preference, retried never. Only a confirmed
/// disabled skips straight to the XDG-copy removal.
fn autostart_startup_disable_needed(is_enabled: Option<bool>) -> bool {
    is_enabled != Some(false)
}

/// First ProgramArguments string of a LaunchAgent plist
/// (pure for tests).
#[allow(dead_code)]
fn parse_plist_program(content: &str) -> Option<String> {
    let after_key = content.split("<key>ProgramArguments</key>").nth(1)?;
    let start = after_key.find("<string>")? + "<string>".len();
    let end = after_key[start..].find("</string>")? + start;
    Some(
        after_key[start..end]
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&amp;", "&"),
    )
}

#[allow(dead_code)]
fn plist_entry_disabled(content: &str) -> bool {
    content
        .split("<key>Disabled</key>")
        .nth(1)
        .is_some_and(|rest| rest.trim_start().starts_with("<true/>"))
}

/// Value of `name` in `reg.exe query` output (pure for
/// tests): `    Meeqat    REG_SZ    "C:\path\meeqat.exe"`.
#[allow(dead_code)]
fn parse_reg_query_value(output: &str, name: &str) -> Option<String> {
    for line in output.lines() {
        let line = line.trim();
        let Some(rest) = line.strip_prefix(name) else {
            continue;
        };
        let rest = rest.trim_start();
        for kind in ["REG_EXPAND_SZ", "REG_SZ", "REG_BINARY"] {
            if let Some(value) = rest.strip_prefix(kind) {
                return Some(value.trim().to_string());
            }
        }
    }
    None
}

/// Executable path from a Windows Run command line (pure for
/// tests): quoted, or unquoted up to `.exe`.
#[allow(dead_code)]
fn windows_command_target(command: &str) -> Option<String> {
    let command = command.trim();
    if let Some(rest) = command.strip_prefix('"') {
        return rest.split('"').next().map(str::to_string);
    }
    // ASCII case-insensitive search on the original bytes:
    // Unicode lowercasing changes byte lengths (İ, K), so an
    // index from a lowercased copy can slice the original
    // out of bounds or mid-character and panic at startup.
    if let Some(idx) = command
        .as_bytes()
        .windows(4)
        .position(|w| w.eq_ignore_ascii_case(b".exe"))
    {
        return Some(command[..idx + 4].trim().to_string());
    }
    command.split_whitespace().next().map(str::to_string)
}

/// Task Manager StartupApproved value = explicitly disabled
/// (pure for tests; mirrors auto-launch's rule: the last
/// eight bytes are a nonzero disable timestamp).
#[allow(dead_code)]
fn startup_approved_disabled(hex: &str) -> bool {
    // Chunk the bytes, never slice the str: a non-ASCII
    // value could put a 2-byte step mid-character and panic.
    let bytes: Vec<u8> = hex
        .as_bytes()
        .chunks(2)
        .filter_map(|pair| {
            let pair = std::str::from_utf8(pair).ok()?;
            if pair.len() != 2 {
                return None;
            }
            u8::from_str_radix(pair, 16).ok()
        })
        .collect();
    bytes.len() >= 8 && bytes.iter().rev().take(8).any(|b| *b != 0)
}

/// The path the autostart entry SHOULD point at: the same
/// resolution the plugin uses (AppImage path on Linux,
/// canonical exe on macOS, current exe elsewhere).
fn autostart_current_target() -> Option<String> {
    #[cfg(target_os = "linux")]
    if let Some(appimage) = std::env::var_os("APPIMAGE") {
        if !appimage.is_empty() {
            return Some(appimage.to_string_lossy().to_string());
        }
    }
    let exe = std::env::current_exe().ok()?;
    #[cfg(target_os = "macos")]
    let exe = exe.canonicalize().unwrap_or(exe);
    Some(exe.to_string_lossy().to_string())
}

/// Retained-stdout cap for `run_command_timeout` (round 20,
/// simple item 9). Both callers are single-value
/// `reg.exe query` reads (a Run command line, a timezone
/// key name) whose real output is well under a kilobyte;
/// 1 MiB is generous headroom for a planted oversized
/// registry value while bounding what a hostile/huge
/// output can make this process retain. Bytes past the cap
/// are drained and discarded, never retained.
#[allow(dead_code)]
const RUN_COMMAND_STDOUT_CAP: usize = 1024 * 1024;

/// Run a short read-only command with a hard timeout
/// (round 9, suspected item 12): reg.exe queries previously
/// had none, so a hung registry query hung startup/shell
/// reads forever. None = could not spawn, timed out (the
/// child is killed), or its output could not be collected;
/// callers treat that as "unknown", never as "absent".
///
/// stdout is drained by a reader thread WHILE polling
/// (round 20, simple item 9): polling try_wait alone left
/// the pipe unread until exit, so output larger than the
/// OS pipe capacity (a planted huge Run value) froze the
/// child mid-write and burned the whole timeout on every
/// query. The reader retains at most
/// RUN_COMMAND_STDOUT_CAP bytes and discards the rest, so
/// the child never blocks on a full pipe and retention
/// stays bounded; on success the (possibly truncated)
/// stdout and the real exit status are returned, exactly
/// the old wait_with_output shape. The reader hands its
/// result back over a channel received with `recv_timeout`
/// up to the remaining deadline (round 21, simple item 2):
/// a bare `reader.join()` after the child exited let a
/// descendant inheriting the pipe hold EOF — and this
/// call — past the deadline indefinitely. On
/// timeout/error (including that receive expiring) the
/// child is killed if still running and None returned
/// WITHOUT joining the reader, so a descendant inheriting
/// the pipe cannot stretch the hard deadline on any path;
/// the detached reader ends at pipe EOF.
#[allow(dead_code)]
fn run_command_timeout(
    program: &std::path::Path,
    args: &[&str],
    timeout: std::time::Duration,
) -> Option<std::process::Output> {
    let mut child = std::process::Command::new(program)
        .args(args)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    let deadline = std::time::Instant::now() + timeout;
    let Some(mut stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    };
    let (reader_tx, reader_rx) = std::sync::mpsc::channel::<std::io::Result<Vec<u8>>>();
    let reader = match std::thread::Builder::new()
        .name("meeqat-command-stdout".into())
        .spawn(move || {
            use std::io::Read as _;
            let mut retained: Vec<u8> = Vec::new();
            let mut chunk = [0u8; 8192];
            let result = loop {
                match stdout.read(&mut chunk) {
                    Ok(0) => break Ok(retained),
                    Ok(n) => {
                        if retained.len() < RUN_COMMAND_STDOUT_CAP {
                            let keep = (RUN_COMMAND_STDOUT_CAP - retained.len()).min(n);
                            retained.extend_from_slice(&chunk[..keep]);
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                    Err(e) => break Err(e),
                }
            };
            // If the caller already gave up at the deadline,
            // the receiver is gone and this send just fails;
            // the detached reader still ends here at EOF.
            let _ = reader_tx.send(result);
        }) {
        Ok(reader) => reader,
        Err(_) => {
            // No reader = the pipe would go undrained and
            // the child could freeze on it; unknown, never
            // a guessed result.
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
    };
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                // Bounded receive, never a bare join (round
                // 21, simple item 2): the child has exited,
                // but a descendant inheriting the pipe can
                // hold EOF open past the deadline. Output
                // already collected is taken as-is; otherwise
                // wait only until the deadline, then None
                // without waiting for the reader — the same
                // give-up shape as the timeout path below.
                let remaining = deadline.saturating_duration_since(std::time::Instant::now());
                let collected = match reader_rx.try_recv() {
                    Ok(result) => result,
                    Err(std::sync::mpsc::TryRecvError::Empty) => {
                        reader_rx.recv_timeout(remaining).ok()?
                    }
                    Err(std::sync::mpsc::TryRecvError::Disconnected) => return None,
                };
                let stdout = collected.ok()?;
                return Some(std::process::Output {
                    status,
                    stdout,
                    stderr: Vec::new(),
                });
            }
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    drop(reader);
                    return None;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                drop(reader);
                return None;
            }
        }
    }
}

/// Linux autostart entry paths (round 9, suspected item
/// 12): the XDG_CONFIG_HOME location the desktop session
/// actually reads first (when set to an absolute path),
/// then the legacy ~/.config location the auto-launch
/// library writes. Pure for tests.
#[allow(dead_code)]
fn linux_autostart_paths(
    home: &std::path::Path,
    xdg_config_home: Option<&std::path::Path>,
) -> Vec<std::path::PathBuf> {
    let legacy = home
        .join(".config")
        .join("autostart")
        .join("Meeqat.desktop");
    let mut paths = Vec::new();
    if let Some(xdg) = xdg_config_home.filter(|x| x.is_absolute()) {
        let xdg_path = xdg.join("autostart").join("Meeqat.desktop");
        if xdg_path != legacy {
            paths.push(xdg_path);
        }
    }
    paths.push(legacy);
    paths
}

/// Remove the XDG autostart copy (round 10, medium item
/// 5), respecting an explicit OS-level opt-out: an entry
/// the user disabled in the desktop session (Hidden=true /
/// X-GNOME-Autostart-enabled=false) does not launch at
/// login, so it is left exactly as the user set it instead
/// of being deleted under them. Any other entry is removed
/// (NotFound is success); an unreadable entry is still
/// removal-attempted, since leaving a possibly-enabled
/// copy launching against an explicit in-app disable is
/// the failure being fixed. Path-based for tests.
#[allow(dead_code)]
fn remove_xdg_autostart_entry(xdg_path: &std::path::Path) -> Result<(), String> {
    // Capped, regular-file-only read (round 11, medium
    // item 4): a FIFO/huge entry is unreadable here and
    // falls through to the removal attempt below, exactly
    // like any other unreadable entry.
    if let cache::RawFile::Text(content) = read_autostart_entry(xdg_path) {
        if desktop_entry_disabled(&content) {
            return Ok(());
        }
    }
    match std::fs::remove_file(xdg_path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(bounded_error_text(&e.to_string())),
    }
}

/// Keep the XDG autostart entry in step with the plugin's
/// legacy entry (round 9, suspected item 12): auto-launch
/// writes ~/.config/autostart ignoring XDG_CONFIG_HOME, so
/// on a session with a different XDG_CONFIG_HOME the entry
/// was never read at login despite a successful enable.
/// Enable copies the plugin-written file to the XDG
/// location; disable removes it. No-op when XDG is unset/
/// relative or already the legacy path. Failure is an
/// error the caller records, never silent.
fn sync_linux_xdg_autostart(enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        // HOME validated (round 11, simple item 5): a
        // relative/empty HOME never resolves entry paths
        // against the working directory. With an absolute
        // XDG_CONFIG_HOME the session-read location is
        // still known exactly, so disable removes that
        // copy and enable accepts an existing copy there;
        // anything else is an honest error / no-op as
        // noted, never a guessed path.
        let xdg = std::env::var_os("XDG_CONFIG_HOME").map(std::path::PathBuf::from);
        let Some(home) = autostart_home(std::env::var_os("HOME")) else {
            let Some(xdg_path) = xdg
                .filter(|x| x.is_absolute())
                .map(|x| x.join("autostart").join("Meeqat.desktop"))
            else {
                return Ok(());
            };
            return if enabled {
                if xdg_path.is_file() {
                    Ok(())
                } else {
                    Err("autostart entry missing after enable".to_string())
                }
            } else {
                remove_xdg_autostart_entry(&xdg_path)
            };
        };
        let paths = linux_autostart_paths(&home, xdg.as_deref());
        if paths.len() < 2 {
            return Ok(());
        }
        let (xdg_path, legacy_path) = (&paths[0], &paths[1]);
        if enabled {
            // Capped, non-blocking source read + atomic
            // destination write (round 12): fs::copy could
            // block forever on a FIFO swapped in at either
            // path after the metadata check, and replaced a
            // dotfiles symlink at the destination.
            // export_write_atomic resolves/preserves a
            // destination symlink and rename never opens a
            // FIFO target.
            match read_autostart_entry(legacy_path) {
                cache::RawFile::Text(content) => {
                    if let Some(parent) = xdg_path.parent() {
                        std::fs::create_dir_all(parent)
                            .map_err(|e| bounded_error_text(&e.to_string()))?;
                    }
                    clear_non_regular_autostart_entry(xdg_path)?;
                    export_write_atomic(xdg_path, content.as_bytes())
                }
                _ if xdg_path.is_file() => {
                    // The plugin wrote the XDG location itself.
                    Ok(())
                }
                _ => Err("autostart entry missing after enable".to_string()),
            }
        } else {
            remove_xdg_autostart_entry(xdg_path)
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = enabled;
        Ok(())
    }
}

/// Read the actual OS autostart entry (target + explicit
/// opt-out) for the startup repair decision. Read-only.
fn autostart_entry_state() -> AutostartEntry {
    #[cfg(target_os = "linux")]
    {
        // Relative/empty HOME = unknown (round 11, simple
        // item 5), never a working-directory-relative read.
        let Some(home) = autostart_home(std::env::var_os("HOME")) else {
            return AutostartEntry::Unknown;
        };
        let xdg = std::env::var_os("XDG_CONFIG_HOME").map(std::path::PathBuf::from);
        let paths = linux_autostart_paths(&home, xdg.as_deref());
        // Read BOTH locations (round 9, suspected item 12):
        // the XDG entry governs login; a legacy-only entry
        // with XDG set needs repair (the copy in
        // sync_linux_xdg_autostart), represented as a
        // targetless cell so the startup decision repairs
        // instead of trusting an entry login never reads.
        let mut cells = Vec::new();
        let mut unreadable = false;
        let mut xdg_missing = false;
        for (i, path) in paths.iter().enumerate() {
            // Capped, regular-file-only read (round 11,
            // medium item 4): FIFO/huge/non-UTF-8 entries
            // are unreadable (Unknown when nothing else is
            // readable), never a startup hang.
            match read_autostart_entry(path) {
                cache::RawFile::Text(content) => cells.push(AutostartCell {
                    scope: AutostartScope::User,
                    target: parse_desktop_exec(&content),
                    explicitly_disabled: desktop_entry_disabled(&content),
                }),
                cache::RawFile::Missing => {
                    if i == 0 && paths.len() > 1 {
                        xdg_missing = true;
                    }
                }
                cache::RawFile::Unreadable | cache::RawFile::TooLarge => unreadable = true,
            }
        }
        if cells.is_empty() {
            if unreadable {
                AutostartEntry::Unknown
            } else {
                AutostartEntry::Missing
            }
        } else {
            // Never repair over an explicit opt-out: a
            // Hidden legacy entry with no XDG entry is an
            // OS-level disable, not a missing copy.
            if xdg_missing && !cells.iter().any(|cell| cell.explicitly_disabled) {
                cells.push(AutostartCell {
                    scope: AutostartScope::User,
                    target: None,
                    explicitly_disabled: false,
                });
            }
            AutostartEntry::Present { cells }
        }
    }
    #[cfg(target_os = "macos")]
    {
        // Relative/empty HOME = unknown (round 11, simple
        // item 5), never a working-directory-relative read.
        let Some(home) = autostart_home(std::env::var_os("HOME")) else {
            return AutostartEntry::Unknown;
        };
        let path = home
            .join("Library")
            .join("LaunchAgents")
            .join("Meeqat.plist");
        // Capped, regular-file-only read (round 11, medium
        // item 4): a FIFO/huge plist is Unknown, never a
        // startup hang or unbounded allocation.
        match read_autostart_entry(&path) {
            cache::RawFile::Text(content) => AutostartEntry::Present {
                cells: vec![AutostartCell {
                    scope: AutostartScope::User,
                    target: parse_plist_program(&content),
                    explicitly_disabled: plist_entry_disabled(&content),
                }],
            },
            cache::RawFile::Missing => AutostartEntry::Missing,
            cache::RawFile::Unreadable | cache::RawFile::TooLarge => AutostartEntry::Unknown,
        }
    }
    #[cfg(windows)]
    {
        // No registry crate in lib.rs's dependency set, so
        // read via reg.exe (bounded, read-only queries).
        let reg = std::env::var_os("SystemRoot")
            .map(|root| {
                std::path::PathBuf::from(root)
                    .join("System32")
                    .join("reg.exe")
            })
            .unwrap_or_else(|| std::path::PathBuf::from("reg.exe"));
        let query = |key: &str| -> Option<Option<String>> {
            // None = query could not run; Some(None) = value
            // absent; Some(Some(v)) = value present.
            // Bounded query (round 9, suspected item 12):
            // timeout/spawn failure is Unknown (None), never
            // "absent". A non-success exit is how reg.exe
            // reports an absent value (other failures share
            // the exit code and cannot be told apart).
            let output = run_command_timeout(
                &reg,
                &["query", key, "/v", "Meeqat"],
                std::time::Duration::from_secs(3),
            )?;
            if !output.status.success() {
                return Some(None);
            }
            // Success but unparsable — or mangled by console
            // codepage decoding (replacement chars in a
            // non-ASCII path) — is Unknown, not a stale
            // target to repair on every boot.
            match parse_reg_query_value(&String::from_utf8_lossy(&output.stdout), "Meeqat") {
                Some(value) if !value.contains('\u{fffd}') => Some(Some(value)),
                _ => None,
            }
        };
        // Per-root cells (round 6, item 7): HKCU and HKLM
        // are decided separately — a StartupApproved
        // opt-out in one root neither blocks repairing a
        // stale target in the other nor is overridden by
        // that repair decision, and a present value with no
        // readable target is a cell needing repair, not a
        // healthy entry.
        let mut cells = Vec::new();
        for (root, scope) in [
            ("HKCU", AutostartScope::User),
            ("HKLM", AutostartScope::System),
        ] {
            let run_key = format!(r"{root}\SOFTWARE\Microsoft\Windows\CurrentVersion\Run");
            let command = match query(&run_key) {
                None => return AutostartEntry::Unknown,
                Some(command) => command,
            };
            let Some(command) = command else {
                continue;
            };
            let approved_key = format!(
                r"{root}\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
            );
            let explicitly_disabled = match query(&approved_key) {
                Some(Some(hex)) => startup_approved_disabled(&hex),
                Some(None) => false,
                // Could not read the opt-out state: unknown,
                // never "enabled" (repairing over an unread
                // Task Manager opt-out would override it).
                None => return AutostartEntry::Unknown,
            };
            cells.push(AutostartCell {
                scope,
                target: windows_command_target(&command),
                explicitly_disabled,
            });
        }
        if cells.is_empty() {
            AutostartEntry::Missing
        } else {
            AutostartEntry::Present { cells }
        }
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    AutostartEntry::Unknown
}

/// Enable/disable OS autostart, then verify by querying the plugin and
/// persist preference + any failure. Never assumes success.
/// Err when the effect was refused (import in flight,
/// round 8 medium item 2) or the preference save failed
/// (round 8, simple item 7) — never a false-success shell.
fn apply_autostart(app: &tauri::AppHandle, enabled: bool) -> Result<ShellState, String> {
    apply_autostart_counted(app, enabled, None)
}

/// User-command variant carrying the import count captured
/// at click (round 12 contract).
fn apply_autostart_counted(
    app: &tauri::AppHandle,
    enabled: bool,
    expected_import_count: Option<u64>,
) -> Result<ShellState, String> {
    let state = app.state::<AppState>();
    let _apply_guard = state
        .shell_apply_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    apply_autostart_locked(app, enabled, false, expected_import_count)
}

/// apply_autostart with shell_apply_lock already held (the
/// import post-apply step checks the stored value and
/// applies atomically under it, round 6 item 3).
/// `allow_during_import` is true only for that post-apply
/// step (round 7, item 13).
fn apply_autostart_locked(
    app: &tauri::AppHandle,
    enabled: bool,
    allow_during_import: bool,
    expected_import_count: Option<u64>,
) -> Result<ShellState, String> {
    let state = app.state::<AppState>();
    // Round 12: an import that applied after the click
    // refuses BEFORE any OS effect (the save below re-checks
    // atomically inside cache_lock; if the import applies
    // between effect and save, its post-apply step waits on
    // shell_apply_lock and re-applies the imported value).
    if let Some(expected) = expected_import_count {
        if let Err(code) = check_import_count(&state, expected, "superseded") {
            sync_tray_checks_locked(app);
            return Err(code);
        }
    }
    // Re-check the import slot INSIDE shell_apply_lock,
    // before any OS effect (round 8, medium item 2).
    if let Some(code) = shell_apply_refusal(allow_during_import, import_in_progress(&state)) {
        sync_tray_checks_locked(app);
        return Err(code.to_string());
    }
    let manager = app.autolaunch();
    // Preflight (round-11 review): never hand the plugin a
    // relative HOME or a FIFO/symlink entry path to write.
    let result: Result<(), String> = autostart_preflight().and_then(|()| {
        if enabled {
            manager.enable()
        } else {
            manager.disable()
        }
        .map_err(|e| bounded_error_text(&e.to_string()))
    });
    let actual = query_autostart_enabled(app).ok();
    // XDG copy/remove (round 9, suspected item 12): the
    // copy only after a successful plugin enable, but the
    // REMOVAL on disable is attempted even when the plugin
    // disable itself failed (round 10, medium item 5) —
    // the XDG copy is the one the session actually reads,
    // and startup retries it while the preference is off.
    // Its failure is recorded like any other autostart
    // failure.
    let xdg_error = if result.is_ok() || !enabled {
        sync_linux_xdg_autostart(enabled).err()
    } else {
        None
    };
    let error = match (&result, actual) {
        (Err(e), _) => Some(match xdg_error {
            Some(xdg) => bounded_error_text(&format!("{e}; XDG autostart copy: {xdg}")),
            None => e.to_string(),
        }),
        (Ok(()), Some(a)) if a != enabled => {
            Some("autostart state did not change after toggle".to_string())
        }
        (Ok(()), None) => Some("could not verify autostart state".to_string()),
        _ => xdg_error,
    };
    let save_result = update_settings_guarded_maybe_import_expected(
        &state,
        allow_during_import,
        expected_import_count,
        |s| {
            s.autostart = enabled;
            s.autostart_registered = enabled && error.is_none();
            s.autostart_error = error;
        },
    );
    if let Err(e) = &save_result {
        log_save_failure("settings", e);
    }
    sync_tray_checks_locked(app);
    broadcast_settings_changed(app);
    // Round 8, simple item 7: a failed preference save is
    // surfaced, not swallowed behind a success shell (the
    // OS state changed but the preference did not persist;
    // the broadcast above lets both windows re-read the
    // actual state). An OS-level failure whose error record
    // DID save still returns Ok with autostart_error set.
    match save_result {
        Ok(_) => Ok(shell_state_locked(app)),
        Err(e) => Err(e),
    }
}

/// Show/hide the tray icon. Preference is persisted only on a
/// successful apply; failure is recorded and surfaced, and the
/// checkmark keeps showing the real (unchanged) visibility.
fn apply_tray_visible(app: &tauri::AppHandle, visible: bool) -> Result<ShellState, String> {
    apply_tray_visible_counted(app, visible, None)
}

fn apply_tray_visible_counted(
    app: &tauri::AppHandle,
    visible: bool,
    expected_import_count: Option<u64>,
) -> Result<ShellState, String> {
    let state = app.state::<AppState>();
    let _apply_guard = state
        .shell_apply_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    apply_tray_visible_locked(app, visible, false, expected_import_count)
}

/// apply_tray_visible with shell_apply_lock already held.
/// `allow_during_import` is true only for the import
/// post-apply step (round 7, item 13).
fn apply_tray_visible_locked(
    app: &tauri::AppHandle,
    visible: bool,
    allow_during_import: bool,
    expected_import_count: Option<u64>,
) -> Result<ShellState, String> {
    let state = app.state::<AppState>();
    // Round 12: see apply_autostart_locked.
    if let Some(expected) = expected_import_count {
        if let Err(code) = check_import_count(&state, expected, "superseded") {
            sync_tray_checks_locked(app);
            return Err(code);
        }
    }
    // Re-check the import slot INSIDE shell_apply_lock,
    // before any OS effect (round 8, medium item 2).
    if let Some(code) = shell_apply_refusal(allow_during_import, import_in_progress(&state)) {
        sync_tray_checks_locked(app);
        return Err(code.to_string());
    }
    let tray = state
        .tray
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let result = match tray {
        Some(tray) => {
            let shown = tray.set_visible(visible);
            shown.map_err(|e| bounded_error_text(&e.to_string()))
        }
        None => Err("tray icon unavailable".to_string()),
    };
    let save_result = match result {
        Ok(()) => {
            *state
                .tray_actual
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = visible;
            update_settings_guarded_maybe_import_expected(
                &state,
                allow_during_import,
                expected_import_count,
                |s| {
                    s.tray_visible = visible;
                    s.tray_error = None;
                },
            )
        }
        Err(e) => update_settings_guarded_maybe_import_expected(
            &state,
            allow_during_import,
            expected_import_count,
            |s| {
                s.tray_error = Some(e);
            },
        ),
    };
    if let Err(e) = &save_result {
        log_save_failure("settings", e);
    }
    sync_tray_checks_locked(app);
    broadcast_settings_changed(app);
    // Round 8, simple item 7: surface a failed save instead
    // of returning a success shell (see apply_autostart).
    match save_result {
        Ok(_) => Ok(shell_state_locked(app)),
        Err(e) => Err(e),
    }
}

#[tauri::command]
fn get_shell_state(app: tauri::AppHandle) -> ShellState {
    shell_state(&app)
}

#[tauri::command]
fn set_autostart(
    app: tauri::AppHandle,
    enabled: bool,
    expected_import_count: u64,
) -> Result<ShellState, String> {
    // mark_export_repaired only after a successful apply +
    // save (round 8, simple item 7).
    let shell = apply_autostart_counted(&app, enabled, Some(expected_import_count))?;
    mark_export_repaired(&app.state::<AppState>());
    Ok(shell)
}

#[tauri::command]
fn set_tray_visible(
    app: tauri::AppHandle,
    visible: bool,
    expected_import_count: u64,
) -> Result<ShellState, String> {
    let shell = apply_tray_visible_counted(&app, visible, Some(expected_import_count))?;
    mark_export_repaired(&app.state::<AppState>());
    Ok(shell)
}

/// Reminder toggle (opt-in, default off). Permission is requested
/// ONLY when enabling. Desktop plugin always grants (no OS prompt on
/// Windows/macOS); actual delivery/sound is OS-controlled and
/// unverified until Ahmed's PC test.
#[tauri::command]
fn set_reminder_enabled(app: tauri::AppHandle, enabled: bool) -> Result<ShellState, String> {
    ensure_not_importing(&app.state::<AppState>())?;
    // Round 12 (Rust 2 family): capture the applied-import
    // count BEFORE the permission wait; an import applying
    // during it refuses this stale toggle at write time.
    // (No frontend arg: this command is outside the
    // mandatory-count contract, the capture is internal.)
    let imports_at_start = app
        .state::<AppState>()
        .import_applied_count
        .load(std::sync::atomic::Ordering::SeqCst);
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
    update_settings_guarded_expected(&state, imports_at_start, |s| s.reminder_enabled = enabled)
        .inspect_err(|e| log_save_failure("settings", e))?;
    mark_export_repaired(&state);
    broadcast_settings_changed(&app);
    Ok(shell_state(&app))
}

/// In-flight dedupe reservation (round 6, simple item):
/// claimed atomically under dedupe_lock together with the
/// fresh persisted-marker check, then notification.show()
/// and the marker file write run WITHOUT dedupe_lock (a
/// slow toast/disk on the main thread no longer blocks
/// other dedupe callers). Concurrent duplicates see the
/// in-flight key and return false; dropping the guard
/// (after the persist, or on show failure/panic) releases
/// the reservation and the persisted marker takes over.
///
/// Round 7, item 12: when the notification/adhan already
/// fired but the marker write fails (after one retry), the
/// claim is RETAINED for the rest of the session instead of
/// released — the key names one prayer/day (or one update
/// version) that must never fire twice, so keeping it costs
/// one set entry and closes the duplicate window the
/// released claim left open. A restart inside the same
/// minute can still repeat if the disk is still failing;
/// nothing in-process can prevent that without the write.
struct DedupeClaim<'a> {
    state: &'a AppState,
    key: String,
    retain_on_drop: bool,
}

impl<'a> DedupeClaim<'a> {
    fn new(state: &'a AppState, key: String) -> Self {
        Self {
            state,
            key,
            retain_on_drop: false,
        }
    }

    /// Keep this key claimed after drop (marker persist
    /// failed after the notification/adhan already fired).
    fn retain(&mut self) {
        self.retain_on_drop = true;
    }
}

impl Drop for DedupeClaim<'_> {
    fn drop(&mut self) {
        if self.retain_on_drop {
            return;
        }
        self.state
            .dedupe_inflight
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&self.key);
    }
}

/// Persist a dedupe marker with ONE immediate retry
/// (round 7, item 12): a transient write failure must not
/// leave a shown notification unmarked. Internal guarded
/// save: the marker is system bookkeeping and must land
/// even while an import holds the slot.
fn persist_dedupe_marker<F: FnMut(&mut Settings)>(
    state: &AppState,
    mut mutate: F,
) -> Result<(), String> {
    match update_settings_guarded_internal(state, &mut mutate) {
        Ok(_) => Ok(()),
        Err(first) => match update_settings_guarded_internal(state, &mut mutate) {
            Ok(_) => Ok(()),
            Err(_) => Err(first),
        },
    }
}

/// Insert `key` into the in-flight set; caller must hold
/// dedupe_lock and have just checked the persisted marker
/// on a fresh settings load, so claim+check are atomic.
/// False = another call already owns this key.
fn claim_dedupe_inflight(state: &AppState, key: &str) -> bool {
    state
        .dedupe_inflight
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .insert(key.to_string())
}

/// Location/timezone identity for prayer dedupe (round 12):
/// the old key was date+prayer only, so moving to another
/// place (or timezone) the same day never re-fired that
/// prayer's reminder/adhan/notification at the new place.
/// Identity = saved location (else cache, else the Benha
/// default) + timezone, hashed short (FNV-1a) so the marker
/// stays within clean()'s length bound; coordinates round
/// to ~100 m so GPS jitter does not re-fire.
fn prayer_dedupe_identity(settings: &Settings, cached: Option<&Cache>) -> String {
    // Round 13: the SAME place must keep one identity.
    // City/country and timezone are case-folded (and the
    // timezone trimmed) and coordinates are rounded before
    // hashing — the old Debug form carried the exact
    // coordinates and original casing, so "Benha"/"benha",
    // "Africa/Cairo"/"africa/cairo" or a sub-100 m GPS
    // jitter re-fired that day's reminder/adhan. A genuine
    // move (different place, or a different timezone for
    // it) still re-scopes, per round 12.
    fn place(location: &Location) -> String {
        match location.normalized() {
            Location::City { city, country } => {
                format!("city:{}|{}", city.to_lowercase(), country.to_lowercase())
            }
            Location::Coords {
                latitude,
                longitude,
            } => format!("coords:{latitude:.3}|{longitude:.3}"),
        }
    }
    let raw = if let Some(saved) = &settings.saved_location {
        // Same text shape as before coordinates became
        // optional, so an existing place keeps its dedupe
        // identity across the upgrade; identity-only city
        // contributes empty coordinate fields.
        format!(
            "{}|{}|{}|{}",
            place(&saved.location),
            saved.timezone.trim().to_lowercase(),
            saved
                .latitude
                .map(|v| format!("{v:.3}"))
                .unwrap_or_default(),
            saved
                .longitude
                .map(|v| format!("{v:.3}"))
                .unwrap_or_default()
        )
    } else if let Some(cached) = cached {
        format!(
            "{}|{}|{:?}|{:?}",
            place(&cached.location),
            cached.timezone.trim().to_lowercase(),
            cached.latitude.map(|v| format!("{v:.3}")),
            cached.longitude.map(|v| format!("{v:.3}"))
        )
    } else {
        "default|Africa/Cairo".to_string()
    };
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in raw.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:012x}")
}

/// Current + legacy dedupe keys for one prayer/day: the
/// legacy (pre-round-12, location-blind) marker still
/// counts for that day so upgrading never repeats an adhan
/// already fired; new claims persist the scoped key.
fn prayer_dedupe_keys(
    settings: &Settings,
    cached: Option<&Cache>,
    date_key: &str,
    prayer: &str,
    iftar: bool,
) -> (String, String) {
    let identity = prayer_dedupe_identity(settings, cached);
    if iftar {
        (
            format!("iftar:{date_key}:{prayer}@{identity}"),
            format!("iftar:{date_key}:{prayer}"),
        )
    } else {
        (
            format!("{date_key}:{prayer}@{identity}"),
            format!("{date_key}:{prayer}"),
        )
    }
}

fn dedupe_marker_matches(stored: Option<&str>, current: &str, legacy: &str) -> bool {
    stored == Some(current) || stored == Some(legacy)
}

/// Alternate dedupe key for the same saved place with an
/// UNKNOWN (empty) timezone (round 30, simple item 7): a
/// location saved offline before any confirmation carries
/// an empty provisional timezone, so its dedupe identity
/// hashes differently from the same place once Aladhan
/// confirms the zone — a reminder/adhan/notification that
/// fired under the empty-zone key could fire AGAIN after
/// the sync landed inside the same prayer minute. The
/// confirmed claim therefore also accepts the marker (or
/// retained in-flight claim) written under the empty-zone
/// key for the identical saved place. A known-to-known
/// timezone change still re-scopes (round 12): its marker
/// is neither the new key nor the empty-zone alternate.
/// None when there is no saved place or its timezone is
/// already empty (the current key IS the empty-zone key).
fn prayer_dedupe_alternate_key(
    settings: &Settings,
    cached: Option<&Cache>,
    date_key: &str,
    prayer: &str,
    iftar: bool,
) -> Option<String> {
    let saved = settings.saved_location.as_ref()?;
    if saved.timezone.trim().is_empty() {
        return None;
    }
    let mut unknown = settings.clone();
    if let Some(saved) = &mut unknown.saved_location {
        saved.timezone.clear();
    }
    Some(prayer_dedupe_keys(&unknown, cached, date_key, prayer, iftar).0)
}

/// `dedupe_marker_matches` plus the round-30 empty-zone
/// alternate key above.
fn dedupe_marker_matches_any(
    stored: Option<&str>,
    current: &str,
    legacy: &str,
    alternate: Option<&str>,
) -> bool {
    dedupe_marker_matches(stored, current, legacy) || (stored.is_some() && stored == alternate)
}

/// In-flight claim that also refuses when the empty-zone
/// alternate key is already claimed (round 30, simple
/// item 7): the marker check alone misses a claim whose
/// persist failed and was retained in-flight under the
/// empty-zone key. Caller holds dedupe_lock, as with
/// `claim_dedupe_inflight`.
fn claim_dedupe_inflight_scoped(
    state: &AppState,
    prefix: &str,
    dedupe: &str,
    alternate: Option<&str>,
) -> bool {
    let mut inflight = state
        .dedupe_inflight
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if inflight.contains(&format!("{prefix}:{dedupe}"))
        || alternate.is_some_and(|alt| inflight.contains(&format!("{prefix}:{alt}")))
    {
        return false;
    }
    inflight.insert(format!("{prefix}:{dedupe}"));
    true
}

/// Send the 15-minute reminder. Frontend decides timing from cached
/// times + location timezone (logic.js reminderDue); Rust validates
/// the prayer, enforces opt-in, and dedupes per prayer/day via
/// persisted settings.reminder_last (survives restart).
///
/// `kind` is explicit: "prayer" (default when omitted) requires
/// reminder_enabled; "iftar" requires ramadan_reminder and prayer
/// "maghrib" and is INDEPENDENT of reminder_enabled (audit 6: the
/// Ramadan iftar reminder used to be silently dropped unless the
/// general reminder was also on). For backward compatibility with a
/// frontend that omits `kind`, a maghrib call with reminder_enabled
/// off and ramadan_reminder on is treated as "iftar" — that exact
/// case previously sent nothing, so no existing behaviour changes.
#[tauri::command]
fn send_reminder(
    app: tauri::AppHandle,
    prayer: String,
    date_key: String,
    kind: Option<String>,
) -> Result<bool, String> {
    if prayer_name_ar(&prayer).is_none() {
        return Err("invalid_prayer".into());
    }
    if !cache::valid_date_key(&date_key) {
        return Err("invalid_date".into());
    }
    let state = app.state::<AppState>();
    let settings = state.store.load_settings();
    let kind = match kind.as_deref() {
        Some("iftar") => "iftar",
        Some("prayer") | None => {
            if kind.is_none()
                && prayer == "maghrib"
                && !settings.reminder_enabled
                && settings.ramadan_reminder
            {
                "iftar"
            } else {
                "prayer"
            }
        }
        Some(other) => {
            return Err(format!(
                "invalid_reminder_kind: {}",
                bounded_error_text(other)
            ))
        }
    };
    if kind == "iftar" && prayer != "maghrib" {
        return Err("invalid_reminder_kind: iftar is maghrib only".into());
    }
    let enabled = if kind == "iftar" {
        settings.ramadan_reminder
    } else {
        settings.reminder_enabled
    };
    if !enabled {
        return Ok(false);
    }
    // Iftar dedupes under its own key so it never collides with (or
    // is swallowed by) the general maghrib reminder the same day.
    // Keys are location/timezone-scoped (round 12), computed
    // from the FRESH settings inside the claim lock below.
    let dedupe: String;
    let legacy_dedupe: String;
    let alternate_dedupe: Option<String>;
    // Atomic claim (round 4) without holding dedupe_lock
    // over show()/write (round 6): fresh marker+enabled
    // check and the in-flight insert under the lock, then
    // send and persist unlocked.
    let settings = {
        let _dedupe_guard = state
            .dedupe_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // Round 32 coordinator review: cache_lock too, so the
        // marker load cannot straddle the winner's persist
        // (load before rename + inflight check after the
        // winner's claim dropped = two winners, flaky
        // adhan_dedupe_claim_is_atomic). Persist takes
        // cache_lock alone; lock order dedupe -> cache.
        let _cache_guard = state
            .cache_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let fresh = state.store.load_settings();
        let fresh_enabled = if kind == "iftar" {
            fresh.ramadan_reminder
        } else {
            fresh.reminder_enabled
        };
        let cached = state.store.load_cache();
        (dedupe, legacy_dedupe) =
            prayer_dedupe_keys(&fresh, cached.as_ref(), &date_key, &prayer, kind == "iftar");
        // Round 30, simple item 7: a marker/claim written
        // while this place's timezone was still unknown
        // (empty) counts for the confirmed identity too.
        alternate_dedupe = prayer_dedupe_alternate_key(
            &fresh,
            cached.as_ref(),
            &date_key,
            &prayer,
            kind == "iftar",
        );
        if !fresh_enabled
            || dedupe_marker_matches_any(
                fresh.reminder_last.as_deref(),
                &dedupe,
                &legacy_dedupe,
                alternate_dedupe.as_deref(),
            )
            || !claim_dedupe_inflight_scoped(
                &state,
                "reminder",
                &dedupe,
                alternate_dedupe.as_deref(),
            )
        {
            return Ok(false);
        }
        fresh
    };
    let claim_key = format!("reminder:{dedupe}");
    let mut claim = DedupeClaim::new(&state, claim_key);
    let name = prayer_name(&prayer, &settings.language).unwrap_or("");
    let body = if kind == "iftar" {
        iftar_body(&settings.language).to_string()
    } else {
        reminder_body(&settings.language, name)
    };
    app.notification()
        .builder()
        .title(notification_title(&settings.language))
        .body(body)
        .show()
        .map_err(|e| bounded_error_text(&e.to_string()))?;
    if let Err(e) = persist_dedupe_marker(&state, |s| s.reminder_last = Some(dedupe.clone())) {
        // Shown but unmarked (round 7, item 12): retain the
        // claim so no retry in this session repeats it.
        claim.retain();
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

/// Resolve the at-prayer notification toggle for an alert
/// save (audit round 5, item 4; pure for tests). Permission
/// is requested ONLY on the off->on transition (`granted` is
/// Some only then): re-saving with it already on — after the
/// OS permission was revoked outside the app — must not fail
/// the whole section. A denied transition keeps the stored
/// value, reports the reason for the toggle, and the rest of
/// the section still saves (the Ramadan path's pattern).
/// Returns (effective_enabled, error).
fn resolve_alert_notification(
    stored_enabled: bool,
    requested_enabled: bool,
    granted: Option<bool>,
) -> (bool, Option<String>) {
    if requested_enabled && !stored_enabled && granted == Some(false) {
        (stored_enabled, Some("permission_denied".to_string()))
    } else {
        (requested_enabled, None)
    }
}

/// Adhan / at-prayer-notification / DST settings from the panel.
/// One command so the panel saves atomically; permission is
/// requested only on the off->on transition of the
/// at-prayer notification (round 5, item 4), and a denial
/// never blocks the adhan/DST fields in the same save.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn set_alert_settings(
    app: tauri::AppHandle,
    adhan_enabled: bool,
    adhan_prayers: AdhanPrayers,
    adhan_volume: f64,
    prayer_notification_enabled: bool,
    dst_mode: String,
    expected_import_count: u64,
) -> Result<ShellState, String> {
    if dst_mode != "auto" && dst_mode != "on" && dst_mode != "off" {
        return Err("invalid_dst_mode".into());
    }
    // Round 12 (Rust 2): the permission prompt below can
    // wait while an import applies and frees the slot; the
    // mandatory count captured at save start refuses this
    // stale section at write time ("superseded").
    let state = app.state::<AppState>();
    let stored_enabled = state.store.load_settings().prayer_notification_enabled;
    let granted = if prayer_notification_enabled && !stored_enabled {
        Some(
            app.notification()
                .request_permission()
                .map(|s| s == tauri_plugin_notification::PermissionState::Granted)
                .unwrap_or(false),
        )
    } else {
        None
    };
    let (effective_enabled, notification_error) =
        resolve_alert_notification(stored_enabled, prayer_notification_enabled, granted);
    update_settings_guarded_expected(&state, expected_import_count, |s| {
        s.adhan_enabled = adhan_enabled;
        s.adhan_prayers = adhan_prayers;
        s.adhan_volume = adhan_volume;
        s.prayer_notification_enabled = effective_enabled;
        s.dst_mode = dst_mode;
    })
    .inspect_err(|e| log_save_failure("settings", e))?;
    *state
        .prayer_notification_error
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = notification_error;
    mark_export_repaired(&state);
    broadcast_settings_changed(&app);
    Ok(shell_state(&app))
}

/// Claim the adhan slot for a prayer/day: frontend timing
/// (logic.js prayerDue, location tz + DST shift) asks Rust, which
/// enforces master + per-prayer toggles and persisted dedupe
/// BEFORE playback starts, so a restart mid-adhan never replays.
/// Verdict (round 9, medium item 3 contract): "claimed" for the
/// one caller that should play, "disabled" when the master or
/// per-prayer toggle is off (the frontend drops its local claim
/// on this verdict regardless of the toggle state when the
/// verdict arrives, so re-enabling inside the prayer minute
/// can still claim), "already" when dedupe/in-flight says the
/// slot is taken.
#[tauri::command]
fn claim_adhan(app: tauri::AppHandle, prayer: String, date_key: String) -> Result<String, String> {
    if prayer_name_ar(&prayer).is_none() {
        return Err("invalid_prayer".into());
    }
    if !cache::valid_date_key(&date_key) {
        return Err("invalid_date".into());
    }
    let state = app.state::<AppState>();
    claim_adhan_dedupe(&state, &prayer, &date_key)
}

/// Atomic adhan dedupe claim (round 4, simple item): enabled
/// check + persisted-key check + key persist under dedupe_lock,
/// so exactly one concurrent caller wins the slot.
fn claim_adhan_dedupe(state: &AppState, prayer: &str, date_key: &str) -> Result<String, String> {
    let dedupe: String;
    let legacy_dedupe: String;
    let alternate_dedupe: Option<String>;
    {
        // Atomic claim under dedupe_lock (round 4); the
        // marker file write below runs unlocked (round 6),
        // with the in-flight reservation covering the gap.
        let _guard = state
            .dedupe_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // Round 32 coordinator review: cache_lock too (see
        // send_reminder) — marker load must not straddle the
        // winner's persist.
        let _cache_guard = state
            .cache_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let settings = state.store.load_settings();
        // Disabled FIRST (round 9 contract): even if a dedupe
        // key also exists, the verdict is "disabled" so the
        // frontend clears its local claim; a later re-enable
        // re-claims here and dedupe then answers "already"
        // if the adhan really was claimed before.
        if !settings.adhan_enabled || !settings.adhan_prayers.enabled(prayer) {
            return Ok("disabled".to_string());
        }
        let cached = state.store.load_cache();
        (dedupe, legacy_dedupe) =
            prayer_dedupe_keys(&settings, cached.as_ref(), date_key, prayer, false);
        // Round 30, simple item 7: a marker/claim written
        // while this place's timezone was still unknown
        // (empty) counts for the confirmed identity too.
        alternate_dedupe =
            prayer_dedupe_alternate_key(&settings, cached.as_ref(), date_key, prayer, false);
        if dedupe_marker_matches_any(
            settings.adhan_last.as_deref(),
            &dedupe,
            &legacy_dedupe,
            alternate_dedupe.as_deref(),
        ) || !claim_dedupe_inflight_scoped(state, "adhan", &dedupe, alternate_dedupe.as_deref())
        {
            return Ok("already".to_string());
        }
    }
    let claim_key = format!("adhan:{dedupe}");
    let mut claim = DedupeClaim::new(state, claim_key);
    if let Err(e) = persist_dedupe_marker(state, |s| s.adhan_last = Some(dedupe.clone())) {
        // Retain the claim (round 7, item 12): the next
        // attempt must see this prayer/day as claimed, not
        // re-claim and replay the adhan.
        claim.retain();
        log_save_failure("settings", &e);
        // Distinct from "already"/"disabled": the frontend
        // has already started playback and must NOT stop a
        // started adhan just because persisting dedupe failed.
        return Err("dedupe_save_failed".into());
    }
    Ok("claimed".to_string())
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
    let state = app.state::<AppState>();
    // Atomic claim under dedupe_lock (round 4), send+persist
    // unlocked (round 6), same as send_reminder. Key is
    // location/timezone-scoped (round 12).
    let dedupe: String;
    let legacy_dedupe: String;
    let alternate_dedupe: Option<String>;
    let settings = {
        let _dedupe_guard = state
            .dedupe_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // Round 32 coordinator review: cache_lock too, so the
        // marker load cannot straddle the winner's persist
        // (load before rename + inflight check after the
        // winner's claim dropped = two winners, flaky
        // adhan_dedupe_claim_is_atomic). Persist takes
        // cache_lock alone; lock order dedupe -> cache.
        let _cache_guard = state
            .cache_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let fresh = state.store.load_settings();
        let cached = state.store.load_cache();
        (dedupe, legacy_dedupe) =
            prayer_dedupe_keys(&fresh, cached.as_ref(), &date_key, &prayer, false);
        // Round 30, simple item 7: a marker/claim written
        // while this place's timezone was still unknown
        // (empty) counts for the confirmed identity too.
        alternate_dedupe =
            prayer_dedupe_alternate_key(&fresh, cached.as_ref(), &date_key, &prayer, false);
        if !fresh.prayer_notification_enabled
            || dedupe_marker_matches_any(
                fresh.prayer_notification_last.as_deref(),
                &dedupe,
                &legacy_dedupe,
                alternate_dedupe.as_deref(),
            )
            || !claim_dedupe_inflight_scoped(
                &state,
                "prayer-notification",
                &dedupe,
                alternate_dedupe.as_deref(),
            )
        {
            return Ok(false);
        }
        fresh
    };
    let claim_key = format!("prayer-notification:{dedupe}");
    let mut claim = DedupeClaim::new(&state, claim_key);
    let name = prayer_name(&prayer, &settings.language).unwrap_or("");
    let body = prayer_notification_body(&settings.language, name, adhan_playing);
    // The stop-adhan action (and tap-to-stop) is attached ONLY
    // when an adhan is actually playing; otherwise the button
    // would promise to stop silence.
    let mut builder = app
        .notification()
        .builder()
        .title(notification_title(&settings.language))
        .body(body);
    if adhan_playing {
        builder = builder.action_type_id("adhan").extra("kind", "adhan");
    } else {
        builder = builder.extra("kind", "prayer");
    }
    builder
        .show()
        .map_err(|e| bounded_error_text(&e.to_string()))?;
    if let Err(e) = persist_dedupe_marker(&state, |s| {
        s.prayer_notification_last = Some(dedupe.clone())
    }) {
        claim.retain();
        log_save_failure("settings", &e);
    }
    Ok(true)
}

/// Payload for a method/school change applied offline (audit 18):
/// the choice is saved and the local engine computes with it; days
/// come only from a cache whose identity still matches, otherwise
/// empty (never wrong-method times shown as current). Source
/// "offline" tells the frontend sync will finish when back online.
fn offline_payload(state: &AppState) -> StatePayload {
    // Snapshot-bound (round 6, item 2): settings/saved/cache
    // read and stamped inside cache_lock; the choice that
    // triggered the refetch is already saved, and any
    // scale/high-lat change during the failed fetch is
    // reflected instead of reverted.
    let (settings, saved_location, cached, stamp) = {
        let _guard = state
            .cache_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let settings = state.store.load_settings();
        let saved_location = settings.saved_location.clone();
        let cached = state.store.load_cache();
        (settings, saved_location, cached, next_payload_generation())
    };
    let settings = &settings;
    // A saved explicit location is current even for a
    // method/school change: never resurrect the old cache place.
    if let Some(saved) = &saved_location {
        let cached_same_place = cached.as_ref().filter(|c| c.location == saved.location);
        if cached_same_place.is_none() {
            return saved_location_payload(saved, settings, stamp);
        }
    }
    match cached {
        Some(cached) => {
            let want_method = effective_method(
                settings,
                &cached.location,
                cached.country.as_deref(),
                Some(&cached.timezone),
            );
            let identity_ok = cached.school == settings.asr_school && cached.method == want_method;
            StatePayload {
                generation: stamp,
                days: if identity_ok {
                    cached.days.clone()
                } else {
                    BTreeMap::new()
                },
                location_label: cached.location.label(),
                timezone: cached.timezone.clone(),
                scale: settings.scale,
                source: "offline".into(),
                latitude: cached.latitude,
                longitude: cached.longitude,
                method: want_method,
                location_kind: location_kind(&cached.location).to_string(),
                asr_school: settings.asr_school,
                high_lat_rule: settings.high_lat_rule.clone(),
            }
        }
        None => StatePayload {
            generation: stamp,
            days: BTreeMap::new(),
            location_label: "بنها، مصر".into(),
            timezone: "Africa/Cairo".into(),
            scale: settings.scale,
            source: "offline".into(),
            latitude: Some(30.4668),
            longitude: Some(31.1848),
            method: effective_method(settings, &default_location(), None, None),
            location_kind: location_kind(&default_location()).to_string(),
            asr_school: settings.asr_school,
            high_lat_rule: settings.high_lat_rule.clone(),
        },
    }
}

/// Refetch the current location after a school/method choice
/// has ALREADY been saved (audit round 3, item 6): only the
/// cache write is generation-guarded, never the choice itself,
/// so a rapid school-then-method change cannot lose the first
/// choice. `current_location` is captured AFTER claiming the
/// generation, so a concurrent location change either claims
/// later (and supersedes this cache) or already landed (and is
/// the location captured here). Offline: the saved choice is
/// applied by the local engine and a bounded background retry
/// is scheduled directly.
async fn refetch_after_choice(
    app: &tauri::AppHandle,
    state: &AppState,
    year: i32,
    month: u32,
) -> Result<StatePayload, String> {
    // Never claim the location generation during an import
    // (round 5, item 5): the import's apply would be
    // superseded by a mere school/method refetch.
    if import_in_progress(state) {
        return Err("import_in_progress".into());
    }
    let generation = claim_generation_locked(state);
    let location = current_location(state);
    let settings = state.store.load_settings();
    let (hint_country, hint_timezone) = fetch_hint(state, &location);
    let fresh = match fetch_effective(
        &location,
        year,
        month,
        &settings,
        hint_country.as_deref(),
        hint_timezone.as_deref(),
    )
    .await
    {
        Ok(fresh) => fresh,
        Err(e) => {
            // No rollback: the choice is saved, so in-flight
            // background fetches with the old identity SHOULD
            // stay invalidated; the scheduled retry (and the
            // next load_state) fetch with the new identity.
            schedule_explicit_retry(
                app,
                location,
                year,
                month,
                settings.clone(),
                generation,
                Some(&e),
            );
            return Ok(offline_payload(state));
        }
    };
    match save_cache_guarded(state, generation, &fresh) {
        GuardedSave::Saved => {}
        // The choice is saved and the superseding change
        // captured settings after its own claim (hence with
        // this choice included), so nothing is lost.
        GuardedSave::Superseded => return Err("superseded".into()),
        GuardedSave::IoError(e) => {
            // The choice is saved but the cache write failed
            // (round 7, item 11): schedule the heal instead
            // of leaving the old cache standing with no retry
            // chain until an unrelated load_state. No
            // rollback — the saved choice must keep
            // invalidating old-identity background fetches.
            schedule_explicit_retry(
                app,
                location.clone(),
                year,
                month,
                settings.clone(),
                generation,
                None,
            );
            return Err(format!("cache_save_failed: {}", bounded_error_text(&e)));
        }
    }
    if let Err(e) = confirm_saved_location(state, generation, &fresh) {
        // Times are live and correct; only the saved-location
        // confirmation failed. Log it and schedule the heal
        // instead of reporting the whole change as failed.
        log_save_failure("saved_location", &e);
        schedule_explicit_retry(
            app,
            location.clone(),
            year,
            month,
            settings.clone(),
            generation,
            None,
        );
    } else if fresh.is_partial() {
        schedule_explicit_partial_retry(
            app,
            location,
            year,
            month,
            settings.clone(),
            generation,
            fresh.partial_error.as_deref(),
        );
    }
    // Verified snapshot (round 7, item 2): a newer explicit
    // change that replaced this cache after our save wins.
    payload_snapshot(state, generation, &fresh, "live").ok_or_else(|| "superseded".to_string())
}

/// Change Asr school: the choice is saved IMMEDIATELY, then the
/// current location is refetched with it; offline the choice
/// still applies via the local engine (audit 18 + round 3
/// item 6), sync finishing when back online.
#[tauri::command]
async fn set_asr_school(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    school: u32,
    year: i32,
    month: u32,
) -> Result<StatePayload, String> {
    if school > 1 {
        return Err("invalid_school".into());
    }
    if !cache::valid_year_month(year, month) {
        return Err("invalid_date".into());
    }
    if import_in_progress(&state) {
        return Err("import_in_progress".into());
    }
    update_settings_guarded(&state, |s| s.asr_school = school)
        .inspect_err(|e| log_save_failure("settings", e))?;
    mark_export_repaired(&state);
    broadcast_settings_changed(&app);
    refetch_after_choice(&app, &state, year, month).await
}

/// Change calculation method (None = auto by country): saved
/// immediately, then refetch; offline applied locally.
#[tauri::command]
async fn set_calc_method(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    method: Option<u32>,
    year: i32,
    month: u32,
) -> Result<StatePayload, String> {
    if method.is_some_and(|m| !cache::valid_method(m)) {
        return Err("invalid_method".into());
    }
    if !cache::valid_year_month(year, month) {
        return Err("invalid_date".into());
    }
    if import_in_progress(&state) {
        return Err("import_in_progress".into());
    }
    update_settings_guarded(&state, |s| s.calc_method = method)
        .inspect_err(|e| log_save_failure("settings", e))?;
    mark_export_repaired(&state);
    broadcast_settings_changed(&app);
    refetch_after_choice(&app, &state, year, month).await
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
    settings_theme: String,
    font_scale: f64,
) -> Result<ShellState, String> {
    if !cache::LANGUAGES.contains(&language.as_str()) {
        return Err("invalid_language".into());
    }
    if !cache::THEMES.contains(&theme.as_str()) || !cache::THEMES.contains(&settings_theme.as_str())
    {
        return Err("invalid_theme".into());
    }
    ensure_not_importing(&app.state::<AppState>())?;
    let state = app.state::<AppState>();
    update_settings_guarded(&state, |s| {
        s.language = language.clone();
        s.offsets = offsets;
        s.hijri_adjust = hijri_adjust;
        s.muezzin = muezzin;
        s.theme = theme;
        s.settings_theme = Some(settings_theme);
        s.font_scale = font_scale;
    })
    .inspect_err(|e| log_save_failure("settings", e))?;
    relabel_tray(&app, &language);
    register_notification_actions(&app, &language);
    mark_export_repaired(&state);
    broadcast_settings_changed(&app);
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
    expected_import_count: u64,
) -> Result<ShellState, String> {
    if !["auto", "on", "off"].contains(&ramadan_mode.as_str())
        || !["angle", "seventh", "middle"].contains(&high_lat_rule.as_str())
    {
        return Err("invalid_feature_settings".into());
    }
    // Round 12 (Rust 2): see set_alert_settings.
    let state = app.state::<AppState>();
    let stored = state.store.load_settings();
    // Empty shortcut = disabled (persisted via sentinel, see
    // decode_shortcut). A NEW dangerous/duplicate accelerator
    // is refused before anything is saved (and persisted as
    // shortcut_error for the panel); an invalid STORED value
    // submitted unchanged no longer blocks the section — it is
    // kept, reported in shortcut_error, and simply never
    // registered (audit round 3, item 14).
    let (store_toggle, store_stop, shortcut_error) = match resolve_feature_shortcuts(
        &stored.shortcut_toggle,
        &stored.shortcut_stop,
        &shortcut_toggle,
        &shortcut_stop,
    ) {
        Ok(resolved) => resolved,
        Err(e) => {
            // The error record itself must not overwrite an
            // import that applied meanwhile (round 12).
            match update_settings_guarded_expected(&state, expected_import_count, |s| {
                s.shortcut_error = Some(e.clone())
            }) {
                Ok(_) => return Err(e),
                Err(save_err) if save_err == "superseded" => return Err(save_err),
                Err(save_err) => {
                    log_save_failure("settings", &save_err);
                    return Err(e);
                }
            }
        }
    };
    // Enabling the Ramadan/iftar reminder requests notification
    // permission (like the other reminder toggles); re-saving
    // with it already on does not re-prompt. Denial no longer
    // blocks the whole section (audit round 3, item 14): the
    // rest saves, the reminder stays at its previous value,
    // and the reason rides shell state next to that toggle.
    let mut effective_ramadan_reminder = ramadan_reminder;
    let mut ramadan_error: Option<String> = None;
    if ramadan_reminder && !stored.ramadan_reminder {
        let granted = app
            .notification()
            .request_permission()
            .map(|s| s == tauri_plugin_notification::PermissionState::Granted)
            .unwrap_or(false);
        if !granted {
            effective_ramadan_reminder = stored.ramadan_reminder;
            ramadan_error = Some("permission_denied".to_string());
        }
    }
    update_settings_guarded_expected(&state, expected_import_count, |s| {
        s.ramadan_mode = ramadan_mode;
        s.ramadan_reminder = effective_ramadan_reminder;
        s.high_lat_rule = high_lat_rule;
        s.shortcut_toggle = store_toggle;
        s.shortcut_stop = store_stop;
        s.shortcut_error = shortcut_error;
        s.update_auto_check = update_auto_check;
    })
    .inspect_err(|e| log_save_failure("settings", e))?;
    *state
        .ramadan_reminder_error
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = ramadan_error;
    register_shortcuts(&app, false);
    mark_export_repaired(&state);
    broadcast_settings_changed(&app);
    Ok(shell_state(&app))
}

/// `allow_during_import` is true only for the import
/// post-apply step (round 7, item 13): its shortcut_error
/// record must land while the import holds the slot; a
/// feature save racing the import is refused at that write.
fn register_shortcuts(app: &tauri::AppHandle, allow_during_import: bool) {
    let state = app.state::<AppState>();
    // Serialize unregister+register (audit round 5, item 10):
    // a feature save racing an import's post-apply
    // registration must not interleave unregister_all with
    // the other's register calls and leave shortcuts dead
    // (or store a spurious duplicate error) until next save.
    // Settings are re-read INSIDE the lock, so the last
    // registration always reflects the latest stored pair.
    let _guard = state
        .shortcuts_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let settings = state.store.load_settings();
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let mut errors = Vec::new();
    // Stored values are re-validated here too (hand-edited file,
    // imported backup): a dangerous or duplicate accelerator is
    // never registered, and the refusal is surfaced, not silent.
    let mut seen: Vec<Shortcut> = Vec::new();
    for stored in [&settings.shortcut_toggle, &settings.shortcut_stop] {
        match validate_shortcut(stored) {
            Ok(None) => {} // disabled: register nothing
            Ok(Some(shortcut)) => {
                if seen.contains(&shortcut) {
                    errors.push(format!(
                        "duplicate_shortcut: {}",
                        bounded_error_text(&decode_shortcut(stored))
                    ));
                    continue;
                }
                seen.push(shortcut);
                if let Err(e) = gs.register(shortcut) {
                    errors.push(bounded_error_text(&format!(
                        "{}: {e}",
                        decode_shortcut(stored)
                    )));
                }
            }
            Err(e) => errors.push(e),
        }
    }
    let error = if errors.is_empty() {
        None
    } else {
        Some(errors.join("; "))
    };
    if error != settings.shortcut_error {
        match update_settings_guarded_maybe_import(&state, allow_during_import, |s| {
            s.shortcut_error = error.clone()
        }) {
            Ok(_) => {
                *state
                    .pending_shortcut_error
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
            }
            Err(e) => {
                // Round 9, simple item 7: a write refused
                // because an import holds the slot must not
                // lose the error if that import then aborts
                // (no post-apply registration would rewrite
                // it). Keep it pending, keyed to the pair it
                // was computed from; shell_state overlays and
                // flushes it (flush_pending_shortcut_error).
                *state
                    .pending_shortcut_error
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some((
                    settings.shortcut_toggle.clone(),
                    settings.shortcut_stop.clone(),
                    error,
                ));
                log_save_failure("settings", &e);
            }
        }
    }
}

/// Hard cap for an imported backup file, checked from metadata
/// BEFORE reading and enforced again by a bounded read (audit 24).
/// Aligned with cache::MAX_BACKUP_BYTES: a legitimate full export
/// with the maximum 3660 tracking days is ~304 KB, so the old
/// 200 KB cap rejected Meeqat's own backups after ~6.5 years of
/// tracking (audit round 2, item 11).
const MAX_IMPORT_BYTES: u64 = cache::MAX_BACKUP_BYTES as u64;

/// (year, month) in UTC from the system clock. Civil-from-days
/// algorithm.
fn current_year_month_utc() -> (i32, u32) {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    civil_year_month(secs.div_euclid(86_400))
}

/// Standard UTC offset (minutes) for the zones Meeqat knows by
/// name. Rust has no tz database here (no chrono-tz), so DST is
/// not modelled: the offset can be one hour off during DST,
/// which only matters within that hour of a month boundary —
/// and every fetch covers this month + next, so the fetched
/// pair still contains the location's current month. That is
/// strictly closer than the old pure-UTC month, which was up
/// to ~14 hours off for far-east/west locations (audit round
/// 4, simple item: retry month in the location's timezone).
fn timezone_standard_offset_minutes(timezone: &str) -> Option<i32> {
    Some(match timezone {
        "Africa/Cairo" | "Africa/Khartoum" | "Africa/Tripoli" | "Asia/Beirut"
        | "Asia/Jerusalem" | "Asia/Hebron" => 120,
        "Asia/Riyadh" | "Asia/Bahrain" | "Asia/Qatar" | "Asia/Kuwait" | "Asia/Baghdad"
        | "Asia/Damascus" | "Asia/Amman" | "Asia/Aden" | "Europe/Istanbul" | "Europe/Moscow" => 180,
        "Asia/Dubai" | "Asia/Muscat" => 240,
        "Africa/Casablanca" | "Africa/Algiers" | "Africa/Tunis" | "Europe/Berlin"
        | "Europe/Paris" => 60,
        "Asia/Jakarta" => 420,
        "Asia/Makassar" | "Asia/Kuala_Lumpur" | "Asia/Singapore" | "Asia/Shanghai" => 480,
        "Asia/Jayapura" | "Asia/Tokyo" | "Asia/Seoul" => 540,
        "Asia/Karachi" => 300,
        "Asia/Dhaka" => 360,
        "Asia/Kolkata" => 330,
        "Asia/Kabul" => 270,
        "Asia/Tehran" => 210,
        "Europe/Lisbon" | "Europe/London" => 0,
        "America/New_York" | "America/Toronto" => -300,
        "America/Chicago" | "America/Mexico_City" => -360,
        "America/Denver" => -420,
        "America/Los_Angeles" | "America/Vancouver" => -480,
        "America/Sao_Paulo" => -180,
        "Australia/Sydney" => 600,
        "Pacific/Auckland" => 720,
        _ => return None,
    })
}

/// (year, month) at a fixed UTC offset, from unix seconds.
/// Pure, for tests.
fn year_month_at_offset(unix_secs: i64, offset_minutes: i32) -> (i32, u32) {
    civil_year_month((unix_secs + i64::from(offset_minutes) * 60).div_euclid(86_400))
}

/// Current (year, month) in `timezone` (standard offset, see
/// above), falling back to UTC for an unknown/absent zone.
fn current_year_month_in_timezone(timezone: Option<&str>) -> (i32, u32) {
    let Some(offset) = timezone.and_then(timezone_standard_offset_minutes) else {
        return current_year_month_utc();
    };
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    year_month_at_offset(secs, offset)
}

/// Best known timezone for `location`: the saved location of
/// the same place, else the cache of the same place, else the
/// device zone. None only when nothing is known.
fn location_timezone(state: &AppState, location: &Location) -> Option<String> {
    if let Some(saved) = state
        .store
        .load_saved_location()
        .filter(|saved| &saved.location == location && cache::valid_timezone(&saved.timezone))
    {
        return Some(saved.timezone);
    }
    if let Some(cached) = state
        .store
        .load_cache()
        .filter(|cached| &cached.location == location && cache::valid_timezone(&cached.timezone))
    {
        return Some(cached.timezone);
    }
    derive_device_timezone()
}

fn civil_year_month(days_since_epoch: i64) -> (i32, u32) {
    let z = days_since_epoch + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { y + 1 } else { y };
    (year as i32, month as u32)
}

/// Export settings backup JSON via save dialog (least privilege:
/// dialog + std fs in Rust, no fs capability for the frontend).
/// Async: blocking_* dialog calls must never run on the main
/// thread (audit 1). The backup also carries the current location
/// (top-level "location", ignored by older importers) and writes a
/// disabled shortcut as "" instead of the internal sentinel.
/// Atomic export write: unique temp file in the target
/// directory (create_new, 0600 on Unix — the backup carries
/// coordinates + tracking), fsync, rename over the target. A
/// failed export never truncates the previous backup, and the
/// result is never world-readable by default (audit round 3,
/// simple export item; mirrors cache::atomic_write, which is
/// not exported).
fn export_write_atomic(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write as _;
    // Round 12: a symlink destination is PRESERVED (write
    // to its resolved target, like cache::atomic_write);
    // an existing non-regular target (FIFO/device/dir
    // swapped in after the save dialog) is refused
    // explicitly — rename would silently replace a FIFO
    // and the export would claim success at a path that is
    // no longer what the user picked.
    let resolved =
        cache::resolve_symlink_target(path).map_err(|e| bounded_error_text(&e.to_string()))?;
    if let Ok(meta) = std::fs::symlink_metadata(&resolved) {
        if !meta.file_type().is_file() {
            return Err("export_target_not_regular_file".to_string());
        }
    }
    let path = resolved.as_path();
    // Only the Unix directory fsync below reads this; on
    // Windows the binding was unused and clippy -D warnings
    // failed CI (Build #55).
    #[cfg(unix)]
    let parent = path.parent().filter(|p| !p.as_os_str().is_empty());
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut tmp = std::path::PathBuf::new();
    let mut file = None;
    for attempt in 0..8 {
        tmp = path.with_extension(format!("tmp-{}-{nanos}-{attempt}", std::process::id()));
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            opts.mode(0o600);
        }
        match opts.open(&tmp) {
            Ok(f) => {
                file = Some(f);
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(bounded_error_text(&e.to_string())),
        }
    }
    let Some(mut f) = file else {
        return Err("export_tmp_collision".to_string());
    };
    let result = (|| -> std::io::Result<()> {
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, path)?;
        #[cfg(unix)]
        if let Some(parent) = parent {
            if let Ok(dir) = std::fs::File::open(parent) {
                let _ = dir.sync_all();
            }
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.map_err(|e| bounded_error_text(&e.to_string()))
}

/// Build the export backup value (round 12): a parse/shape
/// failure is an explicit error — the old fallback wrote
/// literal `null` to the chosen file and returned success.
fn build_export_backup(
    settings: &Settings,
    cache_location: Option<Location>,
) -> Result<serde_json::Value, String> {
    let mut backup: serde_json::Value = serde_json::from_str(&cache::make_backup(settings))
        .map_err(|_| "export_backup_build_failed".to_string())?;
    let Some(obj) = backup.as_object_mut() else {
        return Err("export_backup_build_failed".into());
    };
    let Some(inner) = obj.get_mut("settings").and_then(|v| v.as_object_mut()) else {
        return Err("export_backup_build_failed".into());
    };
    for key in ["shortcut_toggle", "shortcut_stop"] {
        if let Some(v) = inner.get_mut(key) {
            *v = serde_json::Value::String(decode_shortcut(v.as_str().unwrap_or_default()));
        }
    }
    // Current location: saved offline coordinates win over
    // the cache, exactly as in load_state.
    let current = settings
        .saved_location
        .as_ref()
        .map(|saved| saved.location.clone())
        .or(cache_location);
    if let Some(loc) = current {
        let loc =
            serde_json::to_value(&loc).map_err(|_| "export_backup_build_failed".to_string())?;
        obj.insert("location".to_string(), loc);
    }
    Ok(backup)
}

/// Refuse to export when the settings file is corrupt
/// (audit round 4, item 12): load_settings() would silently
/// return defaults, producing a backup that looks valid but
/// holds none of the user's settings. Explicit error instead;
/// the corrupt file itself is left untouched for recovery.
/// settings_file_corrupt() also stays true after a corrupt
/// file was quarantined earlier this session, so export stays
/// refused until restart — the current settings then descend
/// from defaults + later toggles, and exporting them as "the"
/// backup would still mislead. One exception (audit round
/// 5, simple item): a successful import this session
/// REPLACED the corrupt-descended settings with a real
/// backup, so export is allowed again — provided the
/// settings file on disk is valid right now (a later
/// external corruption re-blocks it). Pure decision for
/// tests; `current_file_valid` is None when the file cannot
/// be checked.
fn export_blocked_by_corruption(
    corrupt_flag: bool,
    repaired: bool,
    current_file_valid: Option<bool>,
) -> bool {
    if repaired {
        // Once a repair unblocked export, the file must
        // STAY schema-valid: an external replacement with
        // {"x":1} re-blocks even though a bare JSON object
        // no longer counts as "corrupt" (round 6, item 12).
        current_file_valid != Some(true)
    } else {
        corrupt_flag
    }
}

/// Does `text` match the actual Settings schema (round 6,
/// item 12)? The old check accepted any JSON object, so a
/// planted `{"x":1}` counted as "repaired" and export
/// wrote defaults. A file this app wrote (import apply or
/// a UI save) carries every core field with the right type
/// and in-range value; require exactly that. Unknown extra
/// fields are tolerated (forward compatibility), optional
/// fields are type-checked when present.
fn settings_text_matches_schema(text: &str) -> bool {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return false;
    };
    let Some(obj) = value.as_object() else {
        return false;
    };
    let is_bool = |key: &str| obj.get(key).is_some_and(|v| v.is_boolean());
    let is_number_in = |key: &str, lo: f64, hi: f64| {
        obj.get(key)
            .and_then(|v| v.as_f64())
            .is_some_and(|n| n.is_finite() && n >= lo && n <= hi)
    };
    let is_int_in = |key: &str, lo: i64, hi: i64| {
        obj.get(key)
            .and_then(|v| v.as_i64())
            .is_some_and(|n| n >= lo && n <= hi)
    };
    let is_string_in = |key: &str, allowed: &[&str]| {
        obj.get(key)
            .and_then(|v| v.as_str())
            .is_some_and(|v| allowed.contains(&v))
    };
    let is_string = |key: &str| obj.get(key).is_some_and(|v| v.is_string());
    let opt_string_ok = |key: &str| match obj.get(key) {
        None | Some(serde_json::Value::Null) => true,
        Some(v) => v.is_string(),
    };
    let adhan_prayers_ok = obj
        .get("adhan_prayers")
        .and_then(|v| v.as_object())
        .is_some_and(|prayers| {
            ["fajr", "dhuhr", "asr", "maghrib", "isha"]
                .iter()
                .all(|key| prayers.get(*key).is_some_and(|v| v.is_boolean()))
        });
    let offsets_ok = obj
        .get("offsets")
        .and_then(|v| v.as_object())
        .is_some_and(|offsets| {
            ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"]
                .iter()
                .all(|key| {
                    offsets
                        .get(*key)
                        .and_then(|v| v.as_i64())
                        .is_some_and(|n| (-30..=30).contains(&n))
                })
        });
    let tracking_ok = obj.get("tracking").is_some_and(|v| v.is_object());
    let calc_method_ok = match obj.get("calc_method") {
        None | Some(serde_json::Value::Null) => true,
        Some(v) => v
            .as_u64()
            .is_some_and(|m| u32::try_from(m).is_ok_and(cache::valid_method)),
    };
    let saved_location_ok = match obj.get("saved_location") {
        None | Some(serde_json::Value::Null) => true,
        Some(v) => v.is_object(),
    };
    is_number_in("scale", 0.35, 2.5)
        && is_bool("autostart")
        && is_bool("tray_visible")
        && is_bool("reminder_enabled")
        && is_int_in("asr_school", 0, 1)
        && is_bool("adhan_enabled")
        && adhan_prayers_ok
        && is_number_in("adhan_volume", 0.0, 1.0)
        && is_bool("prayer_notification_enabled")
        && is_string_in("dst_mode", &["auto", "on", "off"])
        && obj
            .get("language")
            .and_then(|v| v.as_str())
            .is_some_and(|v| cache::LANGUAGES.contains(&v))
        && offsets_ok
        && is_int_in("hijri_adjust", -1, 1)
        && is_string("muezzin")
        && is_string_in("theme", cache::THEMES)
        && match obj.get("settings_theme") {
            // Absent/null = pre-split record, migrated on
            // load; present must be a real theme id.
            None | Some(serde_json::Value::Null) => true,
            Some(v) => v.as_str().is_some_and(|t| cache::THEMES.contains(&t)),
        }
        && is_number_in("font_scale", 0.85, 1.3)
        && is_string_in("ramadan_mode", &["auto", "on", "off"])
        && is_bool("ramadan_reminder")
        && is_string_in("high_lat_rule", &["angle", "seventh", "middle"])
        && is_string("shortcut_toggle")
        && is_string("shortcut_stop")
        && is_bool("update_auto_check")
        && is_bool("tracking_enabled")
        && tracking_ok
        && calc_method_ok
        && saved_location_ok
        && opt_string_ok("autostart_error")
        && opt_string_ok("tray_error")
        && opt_string_ok("reminder_last")
        && opt_string_ok("adhan_last")
        && opt_string_ok("prayer_notification_last")
        && opt_string_ok("update_notified_version")
        && opt_string_ok("shortcut_error")
        && opt_string_ok("monitor_name")
}

/// Is `dir/settings.json` currently a schema-valid Settings
/// file within the size bound? Read-only check used only
/// for the post-repair export unblock above.
fn settings_file_currently_valid(dir: &std::path::Path) -> Option<bool> {
    // Round 12: the capped non-blocking reader — a FIFO
    // swapped in at settings.json after the metadata check
    // used to hang this open forever.
    match cache::read_raw_capped(&dir.join("settings.json"), cache::MAX_SETTINGS_FILE_BYTES) {
        cache::RawFile::Text(buf) => Some(settings_text_matches_schema(&buf)),
        cache::RawFile::Missing => None,
        cache::RawFile::Unreadable | cache::RawFile::TooLarge => Some(false),
    }
}

/// A successful settings-panel save after a corrupt start
/// is an explicit UI repair (round 6, item 12): the user
/// has seen and re-saved their settings through the panel,
/// so export unblocks for the rest of the session (the
/// schema check in ensure_exportable_settings still
/// applies). Previously only an import lifted the block,
/// so fixing everything by hand still could not export
/// until restart. Scale/tracking saves do NOT call this —
/// a resize drag is not a settings review.
fn mark_export_repaired(state: &AppState) {
    if state.store.settings_file_corrupt() {
        state
            .export_repaired
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }
}

fn ensure_exportable_settings(
    state: &AppState,
    settings_dir: Option<&std::path::Path>,
) -> Result<(), String> {
    let corrupt = state.store.settings_file_corrupt();
    let repaired = state
        .export_repaired
        .load(std::sync::atomic::Ordering::SeqCst);
    let current_valid = if repaired {
        settings_dir.and_then(settings_file_currently_valid)
    } else {
        None
    };
    if export_blocked_by_corruption(corrupt, repaired, current_valid) {
        return Err(
            "settings_file_corrupt: export refused; the settings file is              corrupt and exporting would write defaults instead of your settings"
                .to_string(),
        );
    }
    Ok(())
}

#[tauri::command]
async fn export_settings(app: tauri::AppHandle) -> Result<bool, String> {
    // One transfer at a time (round 5, item 5): a double-click
    // or an export racing an import is refused explicitly
    // instead of opening two dialogs.
    let state = app.state::<AppState>();
    let _transfer_guard = claim_settings_transfer(&state, "export")?;
    let settings_dir = app.path().app_data_dir().ok();
    // Fail visibly BEFORE the save dialog (round 4, item 12),
    // and again at snapshot time below.
    ensure_exportable_settings(&state, settings_dir.as_deref())?;
    let Some(path) = app
        .dialog()
        .file()
        .set_file_name("meeqat-settings.json")
        .add_filter("JSON", &["json"])
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = path
        .into_path()
        .map_err(|e| bounded_error_text(&e.to_string()))?;
    // Consistent snapshot AFTER the dialog, under cache_lock:
    // settings (including saved_location) and the cache
    // location are read as one state, never two reads straddling
    // a concurrent location change (audit round 3, simple
    // export item).
    ensure_exportable_settings(&state, settings_dir.as_deref())?;
    let (settings, cache_location) = {
        let _guard = state
            .cache_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // Cache before settings: sync saves cache then
        // saved_location, so this order can only pair an older
        // cache with a newer saved place (which wins), never a
        // newer cache with a stale saved place.
        let cache_location = state.store.load_cache().map(|c| c.location);
        let settings = state.store.load_settings();
        (settings, cache_location)
    };
    let backup = build_export_backup(&settings, cache_location)?;
    export_write_atomic(&path, backup.to_string().as_bytes())?;
    Ok(true)
}

/// Human summary of what an import would apply, shown in a native
/// confirmation dialog BEFORE anything changes (audit 24: autostart,
/// tray and global shortcuts used to apply silently from a file
/// someone else may have shared).
/// Location line for the import confirmation: label PLUS the
/// actual coordinates/timezone when known, so importing a file
/// from someone else never asks the user to confirm a place
/// they cannot see (audit round 3, item 8). Coordinates come
/// from the backup's saved_location when it matches the
/// imported location, else from a coords location itself.
/// Sanitize an imported string for display in the import
/// confirmation (audit round 4, item 10): newlines/control
/// characters and bidi/format controls (U+202A–202E,
/// U+2066–2069, plus the bidi marks U+061C/U+200E/U+200F and
/// line/paragraph separators U+2028/U+2029) become spaces, so
/// a shared backup can never inject a fake summary line
/// (`muezzin: "x\n• الموقع: بنها"`) or visually reorder the
/// confirmation. Display-only: the stored value is untouched
/// (cache.rs clean() bounds it separately). Defined locally
/// in lib.rs per the round-4 ownership split.
fn sanitize_import_text(text: &str) -> String {
    text.chars()
        .map(|c| {
            if c.is_control()
                || matches!(
                    c,
                    '\u{061C}'
                        | '\u{200E}'
                        | '\u{200F}'
                        | '\u{2028}'
                        | '\u{2029}'
                        | '\u{202A}'..='\u{202E}'
                        | '\u{2066}'..='\u{2069}'
                        | '\u{2060}'
                        | '\u{FEFF}'
                )
            {
                ' '
            } else {
                c
            }
        })
        .collect()
}

/// Import-confirmation labels in all six UI languages
/// (round 9, simple item 10): a ur/id/tr/fr user confirms
/// replacing every setting from a dialog in their own
/// language, buttons included — previously English only.
struct ImportSummaryLabels {
    header: &'static str,
    on: &'static str,
    off: &'static str,
    shown: &'static str,
    hidden: &'static str,
    disabled: &'static str,
    auto_method: &'static str,
    automatic: &'static str,
    no_prayers: &'static str,
    provisional: &'static str,
    unchanged: &'static str,
    comma: &'static str,
    start: &'static str,
    tray: &'static str,
    toggle_shortcut: &'static str,
    stop_shortcut: &'static str,
    location: &'static str,
    size: &'static str,
    language: &'static str,
    tracking: &'static str,
    tracking_days: &'static str,
    adhan: &'static str,
    muezzin: &'static str,
    volume: &'static str,
    prayer_notification: &'static str,
    reminder_before: &'static str,
    offsets: &'static str,
    method: &'static str,
    asr_school: &'static str,
    high_lat: &'static str,
    theme: &'static str,
    font_size: &'static str,
    hijri_adjust: &'static str,
    monitor: &'static str,
    ramadan: &'static str,
    iftar_reminder: &'static str,
    dst: &'static str,
    auto_update: &'static str,
    dedupe: &'static str,
    dedupe_kept: &'static str,
    stop_disabled: &'static str,
}

fn import_summary_labels(lang: &str) -> ImportSummaryLabels {
    match lang {
        "ar" => ImportSummaryLabels {
            header: "استيراد هذه الإعدادات؟ سيتم استبدال إعداداتك الحالية بـ:",
            on: "مفعّل",
            off: "معطّل",
            shown: "ظاهرة",
            hidden: "مخفية",
            disabled: "معطّل",
            auto_method: "تلقائي حسب البلد",
            automatic: "تلقائي",
            no_prayers: "لا صلاة",
            provisional: "منطقة زمنية مؤقتة",
            unchanged: "يبقى كما هو (غير موجود في النسخة)",
            comma: "،",
            start: "التشغيل مع بدء النظام",
            tray: "أيقونة الشريط",
            toggle_shortcut: "اختصار إظهار/إخفاء",
            stop_shortcut: "اختصار إيقاف الأذان",
            location: "الموقع",
            size: "حجم الويدجيت",
            language: "اللغة",
            tracking: "سجل التتبع",
            tracking_days: "{n} يوم — يستبدل سجلك الحالي",
            adhan: "الأذان",
            muezzin: "المؤذن",
            volume: "الصوت",
            prayer_notification: "إشعار وقت الصلاة",
            reminder_before: "تذكير قبلها",
            offsets: "إزاحات الدقائق",
            method: "طريقة الحساب",
            asr_school: "مذهب العصر",
            high_lat: "قاعدة خطوط العرض",
            theme: "الثيم",
            font_size: "حجم الخط",
            hijri_adjust: "تعديل الهجري",
            monitor: "الشاشة المثبتة",
            ramadan: "رمضان",
            iftar_reminder: "تذكير الإفطار",
            dst: "التوقيت الصيفي",
            auto_update: "فحص التحديث التلقائي",
            dedupe: "مفاتيح منع التكرار (تذكير/أذان/إشعار)",
            dedupe_kept: "تُحفَظ قيمك الحالية (لا تُستورد من النسخة)",
            stop_disabled: "اختصار الإيقاف معطّل",
        },
        "ur" => ImportSummaryLabels {
            header: "یہ ترتیبات درآمد کریں؟ آپ کی موجودہ ترتیبات ان سے بدل جائیں گی:",
            on: "فعال",
            off: "غیر فعال",
            shown: "ظاہر",
            hidden: "چھپا",
            disabled: "غیر فعال",
            auto_method: "خودکار (ملک کے مطابق)",
            automatic: "خودکار",
            no_prayers: "کوئی نماز نہیں",
            provisional: "عارضی ٹائم زون",
            unchanged: "ویسا ہی رہے گا (بیک اپ میں نہیں)",
            comma: "،",
            start: "سسٹم کے ساتھ شروع کریں",
            tray: "ٹرے آئیکن",
            toggle_shortcut: "دکھائیں/چھپائیں شارٹ کٹ",
            stop_shortcut: "اذان روکنے کا شارٹ کٹ",
            location: "مقام",
            size: "وِجٹ کا سائز",
            language: "زبان",
            tracking: "ٹریکنگ ریکارڈ",
            tracking_days: "{n} دن — آپ کے موجودہ ریکارڈ کی جگہ لے گا",
            adhan: "اذان",
            muezzin: "مؤذن",
            volume: "آواز",
            prayer_notification: "نماز کے وقت کی اطلاع",
            reminder_before: "اس سے پہلے یاد دہانی",
            offsets: "منٹ کی تبدیلیاں",
            method: "حساب کا طریقہ",
            asr_school: "عصر کا مسلک",
            high_lat: "بلند عرض بلد کا اصول",
            theme: "تھیم",
            font_size: "فونٹ سائز",
            hijri_adjust: "ہجری تبدیلی",
            monitor: "مقررہ اسکرین",
            ramadan: "رمضان",
            iftar_reminder: "افطار کی یاد دہانی",
            dst: "ڈے لائٹ سیونگ",
            auto_update: "خودکار اپڈیٹ چیک",
            dedupe: "تکرار روکنے کی کلیدیں (یاد دہانی/اذان/اطلاع)",
            dedupe_kept: "آپ کی موجودہ قدریں برقرار رہیں گی (بیک اپ سے درآمد نہیں ہوں گی)",
            stop_disabled: "روکنے کا شارٹ کٹ غیر فعال",
        },
        "id" => ImportSummaryLabels {
            header: "Impor pengaturan ini? Pengaturan Anda saat ini akan diganti dengan:",
            on: "aktif",
            off: "nonaktif",
            shown: "ditampilkan",
            hidden: "disembunyikan",
            disabled: "dinonaktifkan",
            auto_method: "otomatis menurut negara",
            automatic: "otomatis",
            no_prayers: "tidak ada salat",
            provisional: "zona waktu sementara",
            unchanged: "tetap sama (tidak ada di cadangan)",
            comma: ",",
            start: "Mulai bersama sistem",
            tray: "Ikon baki",
            toggle_shortcut: "Pintasan tampil/sembunyi",
            stop_shortcut: "Pintasan hentikan azan",
            location: "Lokasi",
            size: "Ukuran widget",
            language: "Bahasa",
            tracking: "Catatan pelacakan",
            tracking_days: "{n} hari — mengganti catatan Anda saat ini",
            adhan: "Azan",
            muezzin: "Muazin",
            volume: "volume",
            prayer_notification: "Notifikasi waktu salat",
            reminder_before: "pengingat sebelumnya",
            offsets: "Geseran menit",
            method: "Metode perhitungan",
            asr_school: "Mazhab Asar",
            high_lat: "Aturan lintang tinggi",
            theme: "Tema",
            font_size: "Ukuran huruf",
            hijri_adjust: "Penyesuaian Hijriah",
            monitor: "Monitor yang disematkan",
            ramadan: "Ramadan",
            iftar_reminder: "pengingat berbuka",
            dst: "DST",
            auto_update: "Pemeriksaan pembaruan otomatis",
            dedupe: "Kunci anti-duplikasi (pengingat/azan/notifikasi)",
            dedupe_kept: "nilai Anda saat ini dipertahankan (tidak diimpor dari cadangan)",
            stop_disabled: "pintasan berhenti dinonaktifkan",
        },
        "tr" => ImportSummaryLabels {
            header: "Bu ayarlar içe aktarılsın mı? Mevcut ayarlarınız şunlarla değiştirilecek:",
            on: "açık",
            off: "kapalı",
            shown: "gösteriliyor",
            hidden: "gizli",
            disabled: "devre dışı",
            auto_method: "ülkeye göre otomatik",
            automatic: "otomatik",
            no_prayers: "namaz yok",
            provisional: "geçici saat dilimi",
            unchanged: "değişmeden kalır (yedekte yok)",
            comma: ",",
            start: "Sistemle başlat",
            tray: "Sistem tepsisi simgesi",
            toggle_shortcut: "Göster/gizle kısayolu",
            stop_shortcut: "Ezanı durdur kısayolu",
            location: "Konum",
            size: "Widget boyutu",
            language: "Dil",
            tracking: "Takip kaydı",
            tracking_days: "{n} gün — mevcut kaydınızın yerine geçer",
            adhan: "Ezan",
            muezzin: "Müezzin",
            volume: "ses",
            prayer_notification: "Namaz vakti bildirimi",
            reminder_before: "öncesinde hatırlatma",
            offsets: "Dakika kaydırmaları",
            method: "Hesaplama yöntemi",
            asr_school: "İkindi mezhebi",
            high_lat: "Yüksek enlem kuralı",
            theme: "Tema",
            font_size: "Yazı boyutu",
            hijri_adjust: "Hicri düzeltme",
            monitor: "Sabitlenen ekran",
            ramadan: "Ramazan",
            iftar_reminder: "iftar hatırlatması",
            dst: "Yaz saati",
            auto_update: "Otomatik güncelleme denetimi",
            dedupe: "Yinelenmeyi önleme anahtarları (hatırlatma/ezan/bildirim)",
            dedupe_kept: "mevcut değerleriniz korunur (yedekten içe aktarılmaz)",
            stop_disabled: "durdurma kısayolu devre dışı",
        },
        "fr" => ImportSummaryLabels {
            header: "Importer ces réglages ? Vos réglages actuels seront remplacés par :",
            on: "activé",
            off: "désactivé",
            shown: "affiché",
            hidden: "masqué",
            disabled: "désactivé",
            auto_method: "automatique selon le pays",
            automatic: "automatique",
            no_prayers: "aucune prière",
            provisional: "fuseau horaire provisoire",
            unchanged: "inchangé (absent de la sauvegarde)",
            comma: ",",
            start: "Démarrer avec le système",
            tray: "Icône de la barre système",
            toggle_shortcut: "Raccourci afficher/masquer",
            stop_shortcut: "Raccourci arrêter l'adhan",
            location: "Lieu",
            size: "Taille du widget",
            language: "Langue",
            tracking: "Suivi",
            tracking_days: "{n} jours — remplace votre suivi actuel",
            adhan: "Adhan",
            muezzin: "Muezzin",
            volume: "volume",
            prayer_notification: "Notification de l'heure de prière",
            reminder_before: "rappel avant",
            offsets: "Décalages en minutes",
            method: "Méthode de calcul",
            asr_school: "École de l'Asr",
            high_lat: "Règle des hautes latitudes",
            theme: "Thème",
            font_size: "Taille de police",
            hijri_adjust: "Ajustement hégirien",
            monitor: "Écran épinglé",
            ramadan: "Ramadan",
            iftar_reminder: "rappel de l'iftar",
            dst: "Heure d'été",
            auto_update: "Vérification automatique des mises à jour",
            dedupe: "Clés anti-doublon (rappel/adhan/notification)",
            dedupe_kept: "vos valeurs actuelles sont conservées (non importées de la sauvegarde)",
            stop_disabled: "raccourci d'arrêt désactivé",
        },
        _ => ImportSummaryLabels {
            header: "Import these settings? Your current settings will be replaced by:",
            on: "on",
            off: "off",
            shown: "shown",
            hidden: "hidden",
            disabled: "disabled",
            auto_method: "auto by country",
            automatic: "automatic",
            no_prayers: "no prayers",
            provisional: "provisional timezone",
            unchanged: "unchanged (not in backup)",
            comma: ",",
            start: "Start with system",
            tray: "Tray icon",
            toggle_shortcut: "Show/hide shortcut",
            stop_shortcut: "Stop-adhan shortcut",
            location: "Location",
            size: "Widget size",
            language: "Language",
            tracking: "Tracking record",
            tracking_days: "{n} days — replaces your current record",
            adhan: "Adhan",
            muezzin: "muezzin",
            volume: "volume",
            prayer_notification: "Prayer-time notification",
            reminder_before: "reminder before",
            offsets: "Minute offsets",
            method: "Calculation method",
            asr_school: "Asr school",
            high_lat: "high-latitude rule",
            theme: "Theme",
            font_size: "font size",
            hijri_adjust: "Hijri adjustment",
            monitor: "Pinned monitor",
            ramadan: "Ramadan",
            iftar_reminder: "iftar reminder",
            dst: "DST",
            auto_update: "Automatic update check",
            dedupe: "Dedupe keys (reminder/adhan/notification)",
            dedupe_kept: "your current values are kept (not imported from the backup)",
            stop_disabled: "stop shortcut disabled",
        },
    }
}

/// Confirmation-dialog buttons in the UI language (round 9,
/// simple item 10).
fn import_confirm_labels(lang: &str) -> (&'static str, &'static str) {
    match lang {
        "ar" => ("استيراد", "إلغاء"),
        "ur" => ("درآمد کریں", "منسوخ کریں"),
        "id" => ("Impor", "Batal"),
        "tr" => ("İçe aktar", "İptal"),
        "fr" => ("Importer", "Annuler"),
        _ => ("Import", "Cancel"),
    }
}

/// Offline-provisional note for the confirmation summary,
/// in the UI language (round 9, simple item 10).
fn import_offline_note(lang: &str) -> &'static str {
    match lang {
        "ar" => "أوفلاين: تُطبَّق الإحداثيات المحفوظة أعلاه مؤقتًا حتى تؤكدها المزامنة",
        "ur" => "آف لائن: اوپر محفوظ کوآرڈینیٹس عارضی طور پر لاگو ہوں گے جب تک ہم آہنگی ان کی تصدیق نہ کرے",
        "id" => "offline: koordinat tersimpan di atas berlaku sementara sampai sinkronisasi mengonfirmasinya",
        "tr" => "çevrimdışı: yukarıdaki kayıtlı koordinatlar, eşitleme doğrulayana kadar geçici olarak uygulanır",
        "fr" => "hors ligne : les coordonnées enregistrées ci-dessus s'appliquent provisoirement jusqu'à confirmation par la synchronisation",
        _ => "offline: the saved coordinates above apply provisionally until sync confirms them",
    }
}

fn import_location_line(
    lang: &str,
    location: Option<&Location>,
    saved: Option<&SavedLocation>,
) -> String {
    let labels = import_summary_labels(lang);
    let Some(location) = location else {
        return labels.unchanged.to_string();
    };
    let mut line = sanitize_import_text(&location.label());
    let coords = match (saved.filter(|saved| &saved.location == location), location) {
        (Some(saved), _) => saved.engine_coords(),
        (
            None,
            Location::Coords {
                latitude,
                longitude,
            },
        ) => Some((*latitude, *longitude)),
        (None, Location::City { .. }) => None,
    };
    if let Some((latitude, longitude)) = coords {
        line.push_str(&format!(" ({latitude:.4}, {longitude:.4})"));
    }
    if let Some(saved) = saved.filter(|saved| &saved.location == location) {
        if !saved.timezone.trim().is_empty() {
            line.push_str(&format!(" — {}", sanitize_import_text(&saved.timezone)));
        }
        if saved.timezone_provisional {
            line.push_str(&format!(" ({})", labels.provisional));
        }
    }
    line
}

/// Strict backup `saved_location` validation (audit round 3,
/// item 8): present-but-malformed (wrong types, out-of-range
/// coordinates, identity/engine mismatch, garbage timezone) is
/// an explicit error, never silently dropped the way the
/// tolerant settings parser drops it. Absent/null is Ok(None).
/// Mirrors cache::parse_saved_location's field rules. A city
/// identity confirmed in another known country's zone
/// («بنها/مصر» in Asia/Riyadh) is likewise an explicit error
/// (round 33, simple item 5): load drops that wrong-place
/// record, so the authoritative import value must refuse it
/// instead of applying it offline as provisional; the same
/// record flagged provisional (a device guess) imports fine.
///
/// ONE known shape is healed instead of refusing the whole
/// import: an older backup whose saved CITY carries
/// Aladhan's placeholder meta pair (8.8888888/7.7777777,
/// saved by older builds on every city search). The fake
/// pair drops to the identity-only shape (city + timezone
/// kept, envelope identity unaffected) and the caller
/// names it in the import summary — the second return
/// value. Every other corruption in the same record still
/// refuses whole: healing runs through the same
/// `SavedLocation::new` validation as everything else.
#[cfg(test)]
fn validate_backup_saved_location(
    raw: Option<&serde_json::Value>,
) -> Result<Option<SavedLocation>, String> {
    validate_backup_saved_location_noted(raw).map(|(saved, _)| saved)
}

fn validate_backup_saved_location_noted(
    raw: Option<&serde_json::Value>,
) -> Result<(Option<SavedLocation>, bool), String> {
    let Some(raw) = raw.filter(|v| !v.is_null()) else {
        return Ok((None, false));
    };
    let err = || "invalid_backup_saved_location".to_string();
    let obj = raw.as_object().ok_or_else(err)?;
    let location: Location =
        serde_json::from_value(obj.get("location").ok_or_else(err)?.clone()).map_err(|_| err())?;
    let opt_string = |key: &str| -> Result<Option<String>, String> {
        match obj.get(key) {
            None | Some(serde_json::Value::Null) => Ok(None),
            Some(v) => v.as_str().map(|s| Some(s.to_string())).ok_or_else(err),
        }
    };
    let name = opt_string("name")?.unwrap_or_else(|| location.label());
    let timezone = opt_string("timezone")?.unwrap_or_default();
    let country = opt_string("country")?;
    let timezone_provisional = match obj.get("timezone_provisional") {
        None => false,
        Some(serde_json::Value::Bool(b)) => *b,
        Some(_) => return Err(err()),
    };
    // Coordinate pair: both numbers, or both absent/null
    // (identity-only city). Wrong-typed or lone half is
    // malformed, exactly as before.
    let opt_coord = |key: &str| -> Result<Option<f64>, String> {
        match obj.get(key) {
            None | Some(serde_json::Value::Null) => Ok(None),
            Some(v) => v.as_f64().map(Some).ok_or_else(err),
        }
    };
    let (latitude, longitude, healed_placeholder) =
        match (opt_coord("latitude")?, opt_coord("longitude")?) {
            (Some(lat), Some(lng))
                if matches!(location, Location::City { .. })
                    && cache::is_placeholder_coords(lat, lng) =>
            {
                (None, None, true)
            }
            (lat, lng) => (lat, lng, false),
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
    .map(|saved| (Some(saved), healed_placeholder))
    .map_err(|_| err())
}

/// Import-summary note for a healed placeholder saved
/// city (see validate_backup_saved_location_noted), in
/// the UI language like the offline note.
fn import_placeholder_note(lang: &str) -> &'static str {
    match lang {
        "ar" => "إحداثيات المدينة المحفوظة في النسخة كانت قيمًا وهمية من خدمة المواقيت، فاتحذفت وبقيت المدينة ومنطقتها الزمنية",
        "ur" => "بیک اپ میں محفوظ شہر کے کوآرڈینیٹس سروس کی فرضی قدریں تھیں، اس لیے حذف کر دیے گئے؛ شہر اور اس کا ٹائم زون برقرار ہے",
        "id" => "koordinat kota tersimpan di cadangan adalah nilai placeholder dari layanan jadwal, jadi dihapus; kota dan zona waktunya dipertahankan",
        "tr" => "yedekte kayıtlı şehir koordinatları vakit servisinin yer tutucu değerleriydi, silindi; şehir ve saat dilimi korundu",
        "fr" => "les coordonnées de la ville enregistrées dans la sauvegarde étaient des valeurs fictives du service des horaires : supprimées, la ville et son fuseau sont conservés",
        _ => "the saved city coordinates in the backup were placeholder values from the times service, so they were dropped; the city and its timezone are kept",
    }
}

/// Offline note for an identity-only city import: no
/// coordinates apply locally, the identity does, and
/// times arrive with the next successful sync.
fn import_offline_identity_note(lang: &str) -> &'static str {
    match lang {
        "ar" => "أوفلاين: تُطبَّق هوية المدينة أعلاه والمواقيت تصل مع أول مزامنة ناجحة",
        "ur" => "آف لائن: اوپر شہر کی شناخت لاگو ہوگی اور اوقات پہلی کامیاب ہم آہنگی کے ساتھ آئیں گے",
        "id" => "offline: identitas kota di atas berlaku dan jadwal tiba pada sinkronisasi berhasil berikutnya",
        "tr" => "çevrimdışı: yukarıdaki şehir kimliği uygulanır, vakitler bir sonraki başarılı eşitlemeyle gelir",
        "fr" => "hors ligne : l'identité de la ville ci-dessus s'applique et les horaires arriveront à la prochaine synchronisation réussie",
        _ => "offline: the city identity above applies and times arrive with the next successful sync",
    }
}

/// The provisional saved location an offline import applies:
/// the backup's complete saved_location for the imported
/// place, flagged provisional so the payload source is honest
/// ("offline") and the next successful sync confirms the
/// timezone (audit round 3, item 8). None when the backup has
/// no complete saved location for this place.
fn import_provisional_saved(
    saved: Option<&SavedLocation>,
    location: &Location,
) -> Option<SavedLocation> {
    // Normalized identity on both sides (round 20, simple
    // item 8, lighter import shard): a hand-made backup
    // whose envelope location is " Benha " names the same
    // place as the normalized saved_location, so the
    // offline provisional must not fall away over padding.
    let saved = saved.filter(|saved| saved.location.normalized() == location.normalized())?;
    // The provisional flip must not launder a CONFIRMED
    // wrong-country zone (round 33, simple item 5):
    // provisional records are exempt from the mismatch
    // check by design, so flipping first and validating
    // after would apply «بنها/مصر» in Asia/Riyadh offline
    // — the exact record load drops. Strict backup
    // validation already refuses it with an explicit
    // error before this point; this guard keeps the flip
    // itself safe for any provenance. A record that was
    // provisional in the backup (device guess) is
    // unaffected.
    if saved.confirmed_zone_country_mismatch() {
        return None;
    }
    let mut provisional = saved.clone();
    provisional.timezone_provisional = true;
    provisional.validate().ok().map(|_| provisional)
}

fn import_summary(
    lang: &str,
    imported: &Settings,
    location: Option<&Location>,
    notes: &[String],
) -> String {
    let l = import_summary_labels(lang);
    let on_off = |b: bool| if b { l.on } else { l.off };
    let shortcut = |stored: &str| {
        let d = decode_shortcut(stored);
        if d.is_empty() {
            l.disabled.to_string()
        } else {
            sanitize_import_text(&d)
        }
    };
    let loc = import_location_line(lang, location, imported.saved_location.as_ref());
    // Everything the import REPLACES is named (audit round 2,
    // item 11): tracking record, adhan setup, offsets, method,
    // theme and pinned monitor included. The dedupe keys are
    // named as KEPT, not replaced (round 11, simple item 2):
    // apply_import always preserves the current markers
    // (round 10, medium item 6), so promising the backup's
    // values here was a false summary.
    let offsets = &imported.offsets;
    let offsets_text = format!(
        "fajr {:+}, sunrise {:+}, dhuhr {:+}, asr {:+}, maghrib {:+}, isha {:+}",
        offsets.fajr, offsets.sunrise, offsets.dhuhr, offsets.asr, offsets.maghrib, offsets.isha
    );
    let adhan_prayers = [
        ("fajr", imported.adhan_prayers.fajr),
        ("dhuhr", imported.adhan_prayers.dhuhr),
        ("asr", imported.adhan_prayers.asr),
        ("maghrib", imported.adhan_prayers.maghrib),
        ("isha", imported.adhan_prayers.isha),
    ]
    .iter()
    .filter(|(_, on)| *on)
    .map(|(name, _)| *name)
    .collect::<Vec<_>>()
    .join(", ");
    let method = match imported.calc_method {
        Some(id) => id.to_string(),
        None => l.auto_method.to_string(),
    };
    let monitor = imported
        .monitor_name
        .as_deref()
        .map(sanitize_import_text)
        .unwrap_or_else(|| l.automatic.to_string());
    let tracking_days = l
        .tracking_days
        .replace("{n}", &imported.tracking.len().to_string());
    let c = l.comma;
    let mut lines = vec![
        l.header.to_string(),
        format!("• {}: {}", l.start, on_off(imported.autostart)),
        format!(
            "• {}: {}",
            l.tray,
            if imported.tray_visible {
                l.shown
            } else {
                l.hidden
            }
        ),
        format!(
            "• {}: {}",
            l.toggle_shortcut,
            shortcut(&imported.shortcut_toggle)
        ),
        format!(
            "• {}: {}",
            l.stop_shortcut,
            shortcut(&imported.shortcut_stop)
        ),
        format!("• {}: {loc}", l.location),
        format!("• {}: {:.2}", l.size, imported.scale),
        format!(
            "• {}: {}",
            l.language,
            sanitize_import_text(&imported.language)
        ),
        // Closing parenthesis at the END of the line (round
        // 10, simple item 12): the whole "(N days — replaces
        // your current record)" clause is parenthetical in
        // all six languages.
        format!(
            "• {}: {} ({tracking_days})",
            l.tracking,
            on_off(imported.tracking_enabled)
        ),
        format!(
            "• {}: {} ({}){c} {} {}{c} {} {:.0}%",
            l.adhan,
            on_off(imported.adhan_enabled),
            if adhan_prayers.is_empty() {
                l.no_prayers
            } else {
                &adhan_prayers
            },
            l.muezzin,
            sanitize_import_text(&imported.muezzin),
            l.volume,
            imported.adhan_volume * 100.0
        ),
        format!(
            "• {}: {}{c} {}: {}",
            l.prayer_notification,
            on_off(imported.prayer_notification_enabled),
            l.reminder_before,
            on_off(imported.reminder_enabled)
        ),
        format!("• {}: {offsets_text}", l.offsets),
        format!(
            "• {}: {method}{c} {}: {}{c} {}: {}",
            l.method,
            l.asr_school,
            imported.asr_school,
            l.high_lat,
            sanitize_import_text(&imported.high_lat_rule)
        ),
        format!(
            "• {}: {}/ {}{c} {}: {:.2}{c} {}: {:+}",
            l.theme,
            sanitize_import_text(&imported.theme),
            sanitize_import_text(
                imported
                    .settings_theme
                    .as_deref()
                    .unwrap_or(&imported.theme)
            ),
            l.font_size,
            imported.font_scale,
            l.hijri_adjust,
            imported.hijri_adjust
        ),
        format!("• {}: {monitor}", l.monitor),
        format!(
            "• {}: {}{c} {}: {}{c} {}: {}",
            l.ramadan,
            sanitize_import_text(&imported.ramadan_mode),
            l.iftar_reminder,
            on_off(imported.ramadan_reminder),
            l.dst,
            sanitize_import_text(&imported.dst_mode)
        ),
        format!(
            "• {}: {}",
            l.auto_update,
            on_off(imported.update_auto_check)
        ),
        format!("• {}: {}", l.dedupe, l.dedupe_kept),
    ];
    for note in notes {
        lines.push(format!("• {}", sanitize_import_text(note)));
    }
    lines.join("\n")
}

/// Fingerprint of the user's settings for the import guard
/// (audit round 4, item 11): the full settings value with the
/// system-written volatile fields cleared (dedupe keys, update
/// notification marker, recorded shortcut/autostart/tray
/// errors — those change on their own during a fetch and must
/// not abort an import). Any USER change (offsets, language,
/// tracking, location, ...) during the confirmation/fetch
/// changes the fingerprint and aborts the import explicitly
/// instead of being silently overwritten by it.
fn settings_fingerprint(settings: &Settings) -> Settings {
    let mut fingerprint = settings.clone();
    fingerprint.reminder_last = None;
    fingerprint.adhan_last = None;
    fingerprint.prayer_notification_last = None;
    fingerprint.update_notified_version = None;
    fingerprint.shortcut_error = None;
    fingerprint.autostart_error = None;
    fingerprint.tray_error = None;
    // System-written / import-irrelevant fields must not abort
    // an import (audit round 5, simple item):
    // - autostart_registered flips on its own (startup repair
    //   / registration bookkeeping; apply_import preserves it).
    // - scale is saved by widget resize debounce and the
    //   import summary already names the imported scale as
    //   replacing it.
    fingerprint.autostart_registered = false;
    fingerprint.scale = 1.0;
    // Saved-location CONFIRMATION by a background sync (same
    // place, provisional -> confirmed timezone/country/name)
    // is system bookkeeping, not a user change; a sync to a
    // DIFFERENT place still changes the fingerprint via the
    // location identity and aborts the import.
    if let Some(saved) = &mut fingerprint.saved_location {
        saved.name = String::new();
        saved.latitude = None;
        saved.longitude = None;
        saved.timezone = String::new();
        saved.timezone_provisional = false;
        saved.country = None;
    }
    fingerprint
}

/// Neutralize unsafe imported shortcuts (named in the
/// summary): anything validate_shortcut refuses — including
/// the JS-mirrored Ctrl+Shift+Escape / Ctrl+Alt+Delete /
/// Ctrl+O from a shared backup (round 4, item 5) — is
/// disabled, never registered. Returns the summary notes.
fn neutralize_imported_shortcuts(imported: &mut Settings, lang: &str) -> Vec<String> {
    let labels = import_summary_labels(lang);
    let mut notes = Vec::new();
    for slot in [&mut imported.shortcut_toggle, &mut imported.shortcut_stop] {
        if let Err(e) = validate_shortcut(slot) {
            notes.push(format!("{e} — {}", labels.disabled));
            *slot = SHORTCUT_DISABLED.to_string();
        }
    }
    if validate_shortcut_pair(&imported.shortcut_toggle, &imported.shortcut_stop).is_err() {
        notes.push(format!(
            "duplicate_shortcut: {} — {}",
            decode_shortcut(&imported.shortcut_toggle),
            labels.stop_disabled
        ));
        imported.shortcut_stop = SHORTCUT_DISABLED.to_string();
    }
    notes
}

/// After an aborted/cancelled import, put back the background
/// refresh the import's generation claim invalidated (round
/// 4, simple item): roll the generation forward (only when it
/// is still ours — a newer change owns its own scheduling)
/// and schedule a retry for the current location, which the
/// bounded waiter guarantees is not dropped on gate
/// contention.
fn reschedule_bg_after_import_abort(app: &tauri::AppHandle, state: &AppState, generation: u64) {
    // Rollback + place/generation snapshot atomically under
    // cache_lock (round 7, item 3, same pattern as
    // load_state): reading the generation and then the place
    // from files unlocked could pair a stale generation with
    // a newer place (or the reverse), letting the rescheduled
    // fetch overwrite a newer explicit change's cache.
    // claim_generation_locked takes this same lock.
    let (generation, location, settings, tz) = {
        let _guard = state
            .cache_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !cache::rollback_generation(&state.generation, generation) {
            return;
        }
        let generation = state.generation.load(std::sync::atomic::Ordering::SeqCst);
        let settings = state.store.load_settings();
        let cached = state.store.load_cache();
        let location = settings
            .saved_location
            .as_ref()
            .map(|saved| saved.location.clone())
            .or_else(|| cached.as_ref().map(|c| c.location.clone()))
            .unwrap_or_else(default_location);
        let tz = settings
            .saved_location
            .as_ref()
            .filter(|saved| saved.location == location && cache::valid_timezone(&saved.timezone))
            .map(|saved| saved.timezone.clone())
            .or_else(|| {
                cached
                    .as_ref()
                    .filter(|c| c.location == location && cache::valid_timezone(&c.timezone))
                    .map(|c| c.timezone.clone())
            });
        (generation, location, settings, tz)
    };
    let tz = tz.or_else(derive_device_timezone);
    let (year, month) = current_year_month_in_timezone(tz.as_deref());
    schedule_bg_retry(
        app,
        location,
        year,
        month,
        settings,
        generation,
        0,
        std::time::Duration::ZERO,
    );
}

/// Outcome of the import apply phase.
#[derive(Debug, PartialEq, Eq)]
enum ImportApply {
    Applied,
    Superseded,
    /// Settings changed during confirmation/fetch: nothing
    /// was applied, the concurrent change is preserved.
    SettingsChanged,
    /// Settings save failed before anything applied.
    SettingsSaveFailed(String),
    /// Settings (incl. saved location) applied, but the times
    /// cache save failed: a named partial apply, healed by a
    /// scheduled retry.
    CacheSaveFailedPartial(String),
}

/// Apply an import atomically w.r.t. location + settings
/// state (round 4, item 11): generation check and the
/// settings replace (final saved_location inside it) under
/// cache_lock, with the settings fingerprint re-checked
/// INSIDE update_settings' own lock so a concurrent settings
/// save cannot slip between check and replace. Settings go
/// first, cache second: a concurrent change aborts cleanly
/// with nothing applied, and the only partial outcome (cache
/// save failure after settings) is named as such — never a
/// raw "io_error".
#[allow(clippy::too_many_arguments)]
fn apply_import(
    state: &AppState,
    generation: u64,
    snapshot_fingerprint: &Settings,
    imported: &Settings,
    import_has_location: bool,
    final_saved: &Option<SavedLocation>,
    fetched_cache: Option<&Cache>,
) -> ImportApply {
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if state.generation.load(std::sync::atomic::Ordering::SeqCst) != generation {
        return ImportApply::Superseded;
    }
    // Checked write (round 9, medium item 3): a changed
    // fingerprint refuses inside mutate, so NOTHING is
    // written — in particular a settings.json that turned
    // corrupt during confirmation is neither quarantined
    // nor overwritten with defaults behind a "nothing
    // applied" message. The sentinel distinguishes the
    // refusal from a real save failure.
    let save_result = state.store.update_settings_checked(|s| {
        if settings_fingerprint(s) != *snapshot_fingerprint {
            return Err("settings_changed".to_string());
        }
        let registered = s.autostart_registered;
        // Volatile dedupe markers written DURING the import
        // (round 10, medium item 6): the fingerprint excludes
        // them so they never abort the import, but replacing
        // them with the backup's stale values let an adhan
        // fired during confirmation/fetch repeat after a
        // restart inside the same minute, and an update
        // version already notified notify again. The CURRENT
        // markers survive the replace, exactly like
        // autostart_registered.
        let reminder_last = s.reminder_last.clone();
        let adhan_last = s.adhan_last.clone();
        let prayer_notification_last = s.prayer_notification_last.clone();
        let update_notified_version = s.update_notified_version.clone();
        // A location-less backup leaves the current place
        // unchanged (as the summary promised), including a
        // saved offline location the backup does not carry.
        let previous_saved = s.saved_location.clone();
        *s = imported.clone();
        s.saved_location = if import_has_location {
            final_saved.clone()
        } else {
            previous_saved
        };
        s.autostart_registered = registered;
        s.reminder_last = reminder_last;
        s.adhan_last = adhan_last;
        s.prayer_notification_last = prayer_notification_last;
        s.update_notified_version = update_notified_version;
        s.autostart_error = None;
        s.tray_error = None;
        Ok(())
    });
    match save_result {
        Ok(_) => {}
        Err(e) if e == "settings_changed" => return ImportApply::SettingsChanged,
        Err(e) => {
            log_save_failure("settings", &e);
            return ImportApply::SettingsSaveFailed(e);
        }
    }
    // Settings ARE applied from here (even if the cache save
    // below fails): bump both applied counters inside this
    // same cache_lock section (round 9, important item 1),
    // so a sync that started before the import can never
    // observe the imported settings without the counts that
    // refuse its retry.
    state
        .import_applied_count
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    note_location_choice_applied(state);
    if let Some(fresh) = fetched_cache {
        if let Err(e) = state.store.save_cache(fresh) {
            return ImportApply::CacheSaveFailedPartial(e);
        }
    }
    ImportApply::Applied
}

/// Post-apply plan for an import (audit round 5, simple
/// item; pure for tests): steps re-apply the CURRENT stored
/// settings, not blindly the imported ones, so a user change
/// made after the apply (autostart toggle, scale drag,
/// language switch) is never overwritten by a stale
/// post-apply step. Autostart/tray/shortcut registration
/// only runs when the stored value still equals the imported
/// one (otherwise the user's own command already applied
/// their newer choice).
struct ImportPostApply {
    apply_autostart: bool,
    apply_tray: bool,
    register_shortcuts: bool,
    request_permission: bool,
}

/// May this post-apply step still run (round 6, item 3;
/// pure for tests)? Re-checked before EVERY step with
/// fresh settings: the import must still own the transfer
/// slot, its location generation must still be current,
/// and the step's own field must still equal the imported
/// value — a user change landing during the steps (tray
/// toggle, scale drag) is never overwritten by a stale
/// plan computed once. Field-scoped, not whole-fingerprint:
/// changing the language mid-steps does not cancel the
/// imported autostart apply.
fn import_post_step_still_valid(
    step: &str,
    current: &Settings,
    imported: &Settings,
    generation_matches: bool,
    import_busy: bool,
) -> bool {
    if !generation_matches || !import_busy {
        return false;
    }
    let plan = import_post_apply_plan(current, imported);
    match step {
        "notification-permission" => plan.request_permission,
        "autostart" => plan.apply_autostart,
        "tray" => plan.apply_tray,
        "shortcuts" => plan.register_shortcuts,
        // Labels follow the CURRENT language, so this step
        // can never overwrite a user change.
        "tray-labels" => true,
        "resize" => current.scale == imported.scale,
        "monitor" => {
            current.monitor_name.is_some() && current.monitor_name == imported.monitor_name
        }
        _ => false,
    }
}

/// May an import post-apply monitor failure clear the
/// imported pin (round 13)? Only a genuinely unavailable
/// monitor ("monitor_not_found: …") may. Every other
/// move_to_monitor error is transient or environmental —
/// "widget_unavailable" (window mid-recreation),
/// "widget_minimized" (move deferred, round 12),
/// "monitor_move_failed: …" (OS refused the move) — and
/// clearing the pin for those silently discarded the
/// user's imported choice for a momentary failure; the
/// pin stands and applies at the next startup / explicit
/// pin instead.
fn import_monitor_pin_should_clear(error: &str) -> bool {
    error == "monitor_not_found" || error.starts_with("monitor_not_found:")
}

/// Post-apply steps of an import (round 6, item 3): run for
/// BOTH a full apply and a partial (cache-save-failed)
/// apply, before the partial error is returned — previously
/// the partial path returned early and OS state
/// (autostart/tray/shortcuts/size/monitor) stayed on the
/// old settings until restart. Each step is re-validated
/// against fresh settings/generation/busy state right
/// before it runs, and autostart/tray check+apply under
/// shell_apply_lock so a tray toggle cannot slip between.
fn run_import_post_apply(
    app: &tauri::AppHandle,
    state: &AppState,
    imported: &Settings,
    generation: u64,
) {
    let step_valid = |step: &str| {
        import_post_step_still_valid(
            step,
            &state.store.load_settings(),
            imported,
            state.generation.load(std::sync::atomic::Ordering::SeqCst) == generation,
            import_in_progress(state),
        )
    };
    let run_step = |name: &str, step: &mut dyn FnMut()| {
        if !step_valid(name) {
            log_line!(
                "[meeqat] import post-apply step {name} skipped:                  state changed during import"
            );
            return;
        }
        if std::panic::catch_unwind(std::panic::AssertUnwindSafe(step)).is_err() {
            log_line!("[meeqat] import post-apply step {name} panicked; continuing");
        }
    };
    // Imported notification features request permission now
    // (the user just confirmed the import). Denial does not
    // abort the import — settings are applied and the OS
    // simply will not deliver until permission is granted —
    // but it is logged.
    run_step("notification-permission", &mut || {
        let granted = app
            .notification()
            .request_permission()
            .map(|s| s == tauri_plugin_notification::PermissionState::Granted)
            .unwrap_or(false);
        if !granted {
            log_line!(
                "[meeqat] import: notification permission not granted;                  imported reminders will not deliver until it is"
            );
        }
    });
    run_step("autostart", &mut || {
        let _apply_guard = state
            .shell_apply_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // Re-check under the lock: a tray toggle that landed
        // after run_step's check must stand.
        if state.store.load_settings().autostart == imported.autostart {
            let _ = apply_autostart_locked(app, imported.autostart, true, None);
        }
    });
    run_step("tray", &mut || {
        let _apply_guard = state
            .shell_apply_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if state.store.load_settings().tray_visible == imported.tray_visible {
            let _ = apply_tray_visible_locked(app, imported.tray_visible, true, None);
        }
    });
    run_step("shortcuts", &mut || register_shortcuts(app, true));
    run_step("tray-labels", &mut || {
        let language = state.store.load_settings().language;
        relabel_tray(app, &language);
        register_notification_actions(app, &language);
    });
    // Scale + monitor take effect on the live widget now,
    // from the CURRENT stored values (validity already
    // proved they still equal the imported ones).
    run_step("resize", &mut || {
        resize_widget_inner(app.clone(), state.store.load_settings().scale)
    });
    run_step("monitor", &mut || {
        let Some(name) = state.store.load_settings().monitor_name else {
            return;
        };
        if let Err(e) = move_to_monitor(app, &name) {
            // Round 12: a minimized widget defers the move —
            // the monitor exists, so the imported pin stands
            // and applies at the next startup / explicit pin.
            // Only a genuinely unavailable monitor clears it.
            if e == WIDGET_MINIMIZED {
                log_line!(
                    "[meeqat] import: widget minimized; keeping monitor pin {name}, move deferred"
                );
                return;
            }
            // Round 13: only monitor_not_found clears the
            // pin; a transient failure keeps it (see
            // import_monitor_pin_should_clear).
            if !import_monitor_pin_should_clear(&e) {
                log_line!(
                    "[meeqat] import: monitor move failed transiently ({e}); keeping monitor pin {name}"
                );
                return;
            }
            log_line!("[meeqat] import: monitor {name} unavailable ({e}); clearing pin");
            // Clear the pin only if it is still this name,
            // atomically inside the settings write (a newer
            // choice made meanwhile stands).
            if let Err(save_err) = update_settings_guarded_internal(state, |s| {
                if s.monitor_name.as_deref() == Some(name.as_str()) {
                    s.monitor_name = None;
                }
            }) {
                log_save_failure("settings", &save_err);
            }
        }
    });
    broadcast_settings_changed(app);
}

fn import_post_apply_plan(current: &Settings, imported: &Settings) -> ImportPostApply {
    ImportPostApply {
        apply_autostart: current.autostart == imported.autostart,
        apply_tray: current.tray_visible == imported.tray_visible,
        register_shortcuts: current.shortcut_toggle == imported.shortcut_toggle
            && current.shortcut_stop == imported.shortcut_stop,
        request_permission: current.reminder_enabled
            || current.ramadan_reminder
            || current.prayer_notification_enabled,
    }
}

/// Import settings backup. Async (audit 1); size checked from
/// metadata before reading (audit 24); a native summary +
/// confirmation guards autostart/tray/shortcuts/location/scale —
/// declining returns Ok(None), exactly like cancelling the picker,
/// so the frontend contract is unchanged. Dangerous/duplicate
/// imported shortcuts are neutralized to disabled and named in the
/// summary instead of hijacking keys. One import at a time
/// (audit round 3, item 8): a concurrent import is refused, and
/// the apply phase is generation-checked under cache_lock so a
/// concurrent location/school/method change aborts the import
/// explicitly instead of being overwritten. Offline, a backup
/// carrying a complete saved_location still imports: the saved
/// coordinates apply provisionally (honest "offline" payload,
/// named in the summary) and sync when the network returns —
/// Ahmed's saved-coordinates decision, same as sync_location.
#[tauri::command]
async fn import_settings(app: tauri::AppHandle) -> Result<Option<ShellState>, String> {
    // Shared transfer slot (round 5, item 5): held for the
    // whole command (picker included) via a drop guard, so
    // no exit path can leak it and no export/second import
    // can race this one.
    let state = app.state::<AppState>();
    let _transfer_guard = claim_settings_transfer(&state, "import")?;

    let Some(path) = app
        .dialog()
        .file()
        .add_filter("JSON", &["json"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = path
        .into_path()
        .map_err(|e| bounded_error_text(&e.to_string()))?;
    // Round 12: ONE capped non-blocking read. The old
    // metadata-then-open shape hung forever when the picked
    // file was swapped for a FIFO between the check and the
    // open, holding the transfer slot; read_raw_capped
    // type-checks before AND after a non-blocking open and
    // enforces the cap during the read.
    let raw = match cache::read_raw_capped(&path, MAX_IMPORT_BYTES) {
        cache::RawFile::Text(raw) => raw,
        _ => return Err("invalid_backup".into()),
    };
    // "" shortcut in a backup means disabled: translate to the
    // sentinel before parse_backup, whose clean() would otherwise
    // resurrect the default. Extract the optional location too.
    let mut envelope: serde_json::Value =
        serde_json::from_str(&raw).map_err(|_| "invalid_backup".to_string())?;
    // A present-but-malformed location is an explicit error, never
    // silently treated as "not in backup" (audit round 2, item 11).
    let location: Option<Location> = match envelope.get("location") {
        None | Some(serde_json::Value::Null) => None,
        Some(v) => Some(
            serde_json::from_value::<Location>(v.clone())
                .map_err(|_| "invalid_backup_location".to_string())?,
        ),
    };
    // Same for saved_location (audit round 3, item 8): wrong
    // types are an explicit error, not a silent drop. The
    // validated value is authoritative over the tolerant parse.
    let (backup_saved, healed_placeholder) = validate_backup_saved_location_noted(
        envelope
            .get("settings")
            .and_then(|settings| settings.get("saved_location")),
    )?;
    // Canonical identity from here on (round 20, simple
    // item 8): a hand-made envelope " Benha " must match
    // the normalized saved_location in the provisional,
    // timezone-hint and fetch-hint comparisons below
    // instead of silently splitting one place. Validate
    // the RAW form first so normalization never launders
    // an internal control character into a space.
    let location = match location {
        Some(loc) => {
            loc.validate()?;
            Some(loc.normalized())
        }
        None => None,
    };
    if let Some(inner) = envelope.get_mut("settings").and_then(|v| v.as_object_mut()) {
        for key in ["shortcut_toggle", "shortcut_stop"] {
            if inner.get(key).and_then(|v| v.as_str()) == Some("") {
                inner.insert(
                    key.to_string(),
                    serde_json::Value::String(SHORTCUT_DISABLED.to_string()),
                );
            }
        }
    }
    let mut imported = cache::parse_backup(&envelope.to_string())?;
    imported.saved_location = backup_saved;
    // A backup may carry the location only as settings.saved_location
    // (newer exports): that is still an imported location change and
    // goes through the same summary + fetch + confirmation path,
    // never a silent swap via the settings replace.
    let location = location.or_else(|| {
        imported
            .saved_location
            .as_ref()
            .map(|saved| saved.location.clone())
    });
    // Neutralize unsafe imported shortcuts (named in the summary).
    let mut notes =
        neutralize_imported_shortcuts(&mut imported, &state.store.load_settings().language);
    // A healed placeholder saved city is named in the
    // summary: the user confirms the city WITHOUT the
    // fake coordinates an older build exported.
    if healed_placeholder {
        notes.push(import_placeholder_note(&state.store.load_settings().language).to_string());
    }
    if let Some(loc) = &location {
        loc.validate()?;
        // Name the offline behaviour in the confirmation itself:
        // with a complete saved_location the import succeeds
        // offline and applies those coordinates provisionally;
        // an identity-only city applies its identity and the
        // times arrive with the next successful sync.
        if let Some(provisional) = import_provisional_saved(imported.saved_location.as_ref(), loc) {
            let lang = state.store.load_settings().language;
            notes.push(
                if provisional.engine_coords().is_some() {
                    import_offline_note(&lang)
                } else {
                    import_offline_identity_note(&lang)
                }
                .to_string(),
            );
        }
    }
    // Settings fingerprint BEFORE the dialog (round 4, item
    // 11): a user settings change during the dialog or the
    // fetch aborts the import instead of being overwritten
    // by it. The location generation is claimed only AFTER
    // confirmation (round 5, item 5): claiming it before the
    // dialog invalidated the previous import's background
    // retry / location re-read even when this import was
    // then cancelled, while the fingerprint re-check below
    // still catches every user change made during the dialog
    // (a location sync changes the saved-location identity
    // in the fingerprint; school/method saves change theirs).
    // Sync/search also refuse to run while this import holds
    // the transfer slot once confirmed work begins.
    let settings_snapshot = state.store.load_settings();
    let snapshot_fingerprint = settings_fingerprint(&settings_snapshot);
    let current_lang = settings_snapshot.language.clone();
    let summary = import_summary(&current_lang, &imported, location.as_ref(), &notes);
    let (apply_label, cancel_label) = import_confirm_labels(&current_lang);
    let confirmed = app
        .dialog()
        .message(summary)
        .title("Meeqat — ميقات")
        .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancelCustom(
            apply_label.to_string(),
            cancel_label.to_string(),
        ))
        .blocking_show();
    if !confirmed {
        // Nothing was claimed yet, so cancelling invalidates
        // nothing: the previous state (and its background
        // retry) is exactly as it was.
        return Ok(None);
    }
    if settings_fingerprint(&state.store.load_settings()) != snapshot_fingerprint {
        return Err(
            "import_settings_changed: settings changed during import;              nothing applied, retry the import"
                .to_string(),
        );
    }
    // Confirmed: now claim the location generation so any
    // in-flight background fetch for the old place cannot
    // land over the import, and guarded saves from here are
    // checked against it at apply time.
    let generation = claim_generation_locked(&state);
    // Resolve the imported location BEFORE applying anything:
    // fetch it, or fall back to the backup's complete
    // saved_location provisionally when the fetch fails. With
    // neither, the whole import aborts (nothing applied).
    enum ImportLocation {
        Fetched(Cache),
        Provisional(SavedLocation, String),
        None,
    }
    // Fetch month in the imported location's timezone, not
    // UTC (round 4, simple item).
    let import_tz = imported
        .saved_location
        .as_ref()
        .filter(|saved| {
            location.as_ref() == Some(&saved.location) && cache::valid_timezone(&saved.timezone)
        })
        .map(|saved| saved.timezone.clone())
        .or_else(|| {
            location
                .as_ref()
                .and_then(|loc| location_timezone(&state, loc))
        });
    let (year, month) = current_year_month_in_timezone(import_tz.as_deref());
    let resolved = if let Some(loc) = &location {
        let (hint_country, hint_timezone) = match &imported.saved_location {
            Some(saved) if &saved.location == loc => {
                let tz = cache::valid_timezone(&saved.timezone).then(|| saved.timezone.clone());
                // Wrong saved country corrected from its own
                // timezone (round 4, item 6).
                (
                    corrected_country(saved.country.as_deref(), tz.as_deref()),
                    tz,
                )
            }
            _ => fetch_hint(&state, loc),
        };
        match fetch_effective(
            loc,
            year,
            month,
            &imported,
            hint_country.as_deref(),
            hint_timezone.as_deref(),
        )
        .await
        {
            Ok(fresh) => ImportLocation::Fetched(fresh),
            Err(e) => match import_provisional_saved(imported.saved_location.as_ref(), loc) {
                Some(provisional) => ImportLocation::Provisional(provisional, e),
                None => {
                    reschedule_bg_after_import_abort(&app, &state, generation);
                    return Err(format!(
                        "import_location_failed: {}",
                        bounded_error_text(&e)
                    ));
                }
            },
        }
    } else {
        ImportLocation::None
    };
    // Apply atomically w.r.t. location + settings state
    // (round 4, item 11, see apply_import): a concurrent
    // settings change aborts with nothing applied, and a
    // partial apply is named in the error, never raw io_error.
    let final_saved = match &resolved {
        ImportLocation::Fetched(fresh) => SavedLocation::from_cache(fresh),
        ImportLocation::Provisional(provisional, _) => Some(provisional.clone()),
        ImportLocation::None => None,
    };
    let import_has_location = location.is_some();
    let fetched_cache = match &resolved {
        ImportLocation::Fetched(fresh) => Some(fresh),
        _ => None,
    };
    let mut partial_cache_error: Option<String> = None;
    match apply_import(
        &state,
        generation,
        &snapshot_fingerprint,
        &imported,
        import_has_location,
        &final_saved,
        fetched_cache,
    ) {
        ImportApply::Applied => {
            // Settings ARE the imported backup now (the
            // applied counters were bumped inside
            // apply_import): export is unblocked if this
            // repaired corruption.
            state
                .export_repaired
                .store(true, std::sync::atomic::Ordering::SeqCst);
        }
        ImportApply::Superseded => return Err("import_superseded".into()),
        ImportApply::SettingsChanged => {
            reschedule_bg_after_import_abort(&app, &state, generation);
            return Err(
                "import_settings_changed: settings changed during import;                  nothing applied, retry the import"
                    .to_string(),
            );
        }
        ImportApply::SettingsSaveFailed(e) => {
            reschedule_bg_after_import_abort(&app, &state, generation);
            return Err(format!(
                "import_settings_save_failed: {}; nothing applied",
                bounded_error_text(&e)
            ));
        }
        ImportApply::CacheSaveFailedPartial(e) => {
            state
                .export_repaired
                .store(true, std::sync::atomic::Ordering::SeqCst);
            // Settings + saved location ARE applied; only the
            // times cache failed. Schedule its heal, then
            // FALL THROUGH to the same times emit + post-apply
            // steps as a full apply (round 6, item 3) before
            // returning the named partial error — OS state
            // must not stay on the old settings until restart.
            if let Some(loc) = &location {
                schedule_explicit_retry(
                    &app,
                    loc.clone(),
                    year,
                    month,
                    state.store.load_settings(),
                    generation,
                    None,
                );
            }
            partial_cache_error = Some(e);
        }
    }
    // Tell both windows the new place/times, honestly
    // sourced: live/partial for a fetch, offline for
    // provisional coords. Snapshot-bound payload (round 6,
    // item 2): current settings, not the imported copy.
    match &resolved {
        ImportLocation::Fetched(fresh) => {
            // Verified snapshot (round 7, item 2): on a
            // partial cache-save failure the stored cache is
            // still the old place, so nothing is emitted with
            // a fresh stamp; the post-apply broadcast makes
            // both windows re-read the applied saved location,
            // and the retry below heals the cache.
            if let Some(full) = payload_snapshot(&state, generation, fresh, "live") {
                if let Ok(value) = serde_json::to_value(&full) {
                    let _ = app.emit("times-updated", value);
                }
            }
            if fresh.is_partial() {
                if let Some(loc) = &location {
                    schedule_explicit_partial_retry(
                        &app,
                        loc.clone(),
                        year,
                        month,
                        state.store.load_settings(),
                        generation,
                        fresh.partial_error.as_deref(),
                    );
                }
            }
        }
        ImportLocation::Provisional(provisional, fetch_error) => {
            if let Some(full) = saved_location_snapshot(&state, provisional) {
                if let Ok(value) = serde_json::to_value(&full) {
                    let _ = app.emit("times-updated", value);
                }
            }
            if let Some(loc) = &location {
                schedule_explicit_retry(
                    &app,
                    loc.clone(),
                    year,
                    month,
                    state.store.load_settings(),
                    generation,
                    Some(fetch_error),
                );
            }
        }
        ImportLocation::None => {}
    }
    run_import_post_apply(&app, &state, &imported, generation);
    if let Some(e) = partial_cache_error {
        return Err(format!(
            "import_partial_settings_applied_cache_save_failed: {e}"
        ));
    }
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
        .map_err(|e| bounded_error_text(&e.to_string()))
}

#[derive(Serialize)]
struct UpdateInfo {
    version: String,
    notes: Option<String>,
}

/// Check GitHub Releases latest.json. Notify-only: nothing downloads
/// or installs until install_update is called from Ahmed's click.
/// System notification that an update exists (audit 7: the auto
/// check's result must reach the user, not be discarded). Body in
/// all six UI languages; install still happens only on user click.
/// Plausible release version only ("1.2.3", "v1.2.3-beta.1+build"):
/// the string lands verbatim in a system notification, so anything
/// else (spaces, prose, control characters) is refused.
fn valid_update_version(version: &str) -> bool {
    let v = version.trim();
    if v.is_empty() || v.len() > 32 || v != version {
        return false;
    }
    // No `v` prefix and no leading zeros (round 6, simple
    // item): "v1.2.3" / "01.2.3" used to pass and then
    // dedupe-notify as a different version string than the
    // canonical "1.2.3" for the same release.
    let rest = v;
    // Semver shape: core [-prerelease] [+build], prerelease
    // and build TOGETHER allowed (audit round 5, simple item:
    // "1.2.3-beta.1+build.5" was refused because the suffix
    // after '-' still contained '+'). Each suffix is
    // dot-separated non-empty [0-9A-Za-z-] identifiers.
    let (rest, build) = match rest.split_once('+') {
        Some((before, build)) => (before, Some(build)),
        None => (rest, None),
    };
    let (core, prerelease) = match rest.split_once('-') {
        Some((before, prerelease)) => (before, Some(prerelease)),
        None => (rest, None),
    };
    let no_leading_zero = |ident: &str| ident.len() == 1 || !ident.starts_with('0');
    let valid_suffix = |suffix: Option<&str>, numeric_leading_zero_ok: bool| {
        suffix.is_none_or(|s| {
            !s.is_empty()
                && s.split('.').all(|ident| {
                    !ident.is_empty()
                        && ident
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                        && (numeric_leading_zero_ok
                            || !ident.bytes().all(|b| b.is_ascii_digit())
                            || no_leading_zero(ident))
                })
        })
    };
    let parts: Vec<&str> = core.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) && no_leading_zero(p))
        && valid_suffix(prerelease, false)
        && valid_suffix(build, true)
}

/// Update request timeouts (audit round 5, item 6): the
/// updater builder default is NO timeout, so a frozen
/// connection held `update_op` (and the panel's
/// checking/installing state) forever. The check request is
/// small; the download gets a generous total bound so a
/// slow-but-alive connection still finishes, while a frozen
/// one errors, releases update_op, and can be retried.
/// Semver precedence for two valid_update_version strings
/// (round 12): core numerically, a prerelease is BELOW the
/// plain release, prerelease identifiers compare
/// numerically when numeric (numeric < alphanumeric),
/// build metadata ignored. None when either is invalid.
fn compare_update_versions(a: &str, b: &str) -> Option<std::cmp::Ordering> {
    use std::cmp::Ordering;
    if !valid_update_version(a) || !valid_update_version(b) {
        return None;
    }
    // Numeric identifiers compare by (length, lexically):
    // valid_update_version forbids leading zeros, so that
    // IS numeric order at any magnitude. Parsing to u64
    // (round 12) overflowed on a core like
    // "99999999999999999999.0.0" (valid shape, 24 chars)
    // and unwrap_or(0) compared it as 0.0.0, muting the
    // update notice (round 13).
    fn cmp_numeric(x: &str, y: &str) -> Ordering {
        x.len().cmp(&y.len()).then_with(|| x.cmp(y))
    }
    let parse = |v: &str| {
        let (rest, _build) = match v.split_once('+') {
            Some((before, build)) => (before, Some(build)),
            None => (v, None),
        };
        let (core, pre) = match rest.split_once('-') {
            Some((before, pre)) => (before, Some(pre.to_string())),
            None => (rest, None),
        };
        let core: Vec<String> = core.split('.').map(str::to_string).collect();
        (core, pre)
    };
    let (core_a, pre_a) = parse(a);
    let (core_b, pre_b) = parse(b);
    for (x, y) in core_a.iter().zip(core_b.iter()) {
        match cmp_numeric(x, y) {
            Ordering::Equal => {}
            other => return Some(other),
        }
    }
    match (&pre_a, &pre_b) {
        (None, None) => Some(Ordering::Equal),
        (None, Some(_)) => Some(Ordering::Greater),
        (Some(_), None) => Some(Ordering::Less),
        (Some(pre_a), Some(pre_b)) => {
            let ids_a: Vec<&str> = pre_a.split('.').collect();
            let ids_b: Vec<&str> = pre_b.split('.').collect();
            for (x, y) in ids_a.iter().zip(ids_b.iter()) {
                let numeric = |id: &str| id.bytes().all(|b| b.is_ascii_digit());
                let ord = match (numeric(x), numeric(y)) {
                    (true, true) => cmp_numeric(x, y),
                    (true, false) => Ordering::Less,
                    (false, true) => Ordering::Greater,
                    (false, false) => x.cmp(y),
                };
                if ord != Ordering::Equal {
                    return Some(ord);
                }
            }
            Some(ids_a.len().cmp(&ids_b.len()))
        }
    }
}

/// Local size bounds for the updater (round 12): release
/// notes shown in the panel are truncated, and the
/// download is aborted past a generous cap instead of
/// buffering an unbounded body in memory before signature
/// verification (the plugin has no cap of its own).
const MAX_UPDATE_NOTES_CHARS: usize = 8192;
const MAX_UPDATE_DOWNLOAD_BYTES: u64 = 512 * 1024 * 1024;

/// True when a download size (bytes seen, a declared
/// Content-Length, or the finished body's length) is past
/// the local cap. One comparison for every check site so
/// the boundary can never drift between them.
fn update_download_exceeds_cap(len: u64) -> bool {
    len > MAX_UPDATE_DOWNLOAD_BYTES
}

/// Settle one poll of the update download against the
/// overflow flag (round 22, simple item 2): if the chunk
/// callback flagged overflow, the poll resolves to the
/// too-large error WHATEVER the download future returned —
/// including `Ready(Ok(bytes))` when the final chunk both
/// crossed the cap and completed the download in the same
/// poll, which previously slipped past the cap unchecked
/// (the flag was only read before polling and on
/// `Pending`). Without overflow the polled result passes
/// through untouched, `Pending` included.
fn settle_update_download_poll<T>(
    overflow: bool,
    polled: std::task::Poll<Result<T, String>>,
) -> std::task::Poll<Result<T, String>> {
    if overflow {
        std::task::Poll::Ready(Err("update_download_too_large".to_string()))
    } else {
        polled
    }
}

fn cap_update_notes(notes: Option<String>) -> Option<String> {
    notes.map(|notes| {
        if notes.chars().count() > MAX_UPDATE_NOTES_CHARS {
            let mut capped: String = notes.chars().take(MAX_UPDATE_NOTES_CHARS).collect();
            capped.push('…');
            capped
        } else {
            notes
        }
    })
}

const UPDATE_CHECK_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(45);
const UPDATE_INSTALL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10 * 60);

#[tauri::command]
fn notify_update_available(app: tauri::AppHandle, version: String) -> Result<(), String> {
    if !valid_update_version(&version) {
        return Err("invalid_version".into());
    }
    let state = app.state::<AppState>();
    // Atomic claim (round 5), show+persist unlocked
    // (round 6): two concurrent calls for the same version
    // cannot both notify.
    let claim_key = format!("update-notified:{version}");
    let settings = {
        let _dedupe_guard = state
            .dedupe_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // Round 32 coordinator review: cache_lock too, so the
        // marker load cannot straddle the winner's persist
        // (load before rename + inflight check after the
        // winner's claim dropped = two winners, flaky
        // adhan_dedupe_claim_is_atomic). Persist takes
        // cache_lock alone; lock order dedupe -> cache.
        let _cache_guard = state
            .cache_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let fresh = state.store.load_settings();
        // Round 12: notify only for a version NEWER than
        // the last notified one — alternating announcements
        // (1.2.4 then 1.2.3 then 1.2.4) used to re-notify
        // each flip because only the last string was kept.
        let already = fresh
            .update_notified_version
            .as_deref()
            .is_some_and(|notified| {
                compare_update_versions(&version, notified)
                    .is_some_and(|ord| ord != std::cmp::Ordering::Greater)
            });
        if already || !claim_dedupe_inflight(&state, &claim_key) {
            return Ok(());
        }
        fresh
    };
    let mut claim = DedupeClaim::new(&state, claim_key);
    let lang = settings.language;
    let body = match lang.as_str() {
        "en" => format!("Meeqat {version} is available — open Settings to install"),
        "ur" => format!("میقات {version} دستیاب ہے — انسٹال کرنے کے لیے ترتیبات کھولیں"),
        "id" => format!("Meeqat {version} tersedia — buka Pengaturan untuk memasang"),
        "tr" => format!("Meeqat {version} mevcut — kurmak için Ayarlar'ı açın"),
        "fr" => format!("Meeqat {version} est disponible — ouvrez les Réglages pour l'installer"),
        _ => format!("يتوفر ميقات {version} — افتح الإعدادات للتثبيت"),
    };
    app.notification()
        .builder()
        .title(notification_title(&lang))
        .body(body)
        .show()
        .map_err(|e| bounded_error_text(&e.to_string()))?;
    if let Err(e) = persist_dedupe_marker(&state, |s| {
        s.update_notified_version = Some(version.clone())
    }) {
        claim.retain();
        log_save_failure("settings", &e);
    }
    Ok(())
}

/// Claim the single update operation atomically (round 4,
/// simple item): exactly one of check/install wins; the loser
/// gets the winner's clear code. The old two-AtomicBool
/// claim-then-recheck could refuse BOTH racers. Pure over the
/// current op, for tests.
fn claim_update_op(current: &mut UpdateOp, want: UpdateOp) -> Result<(), String> {
    match *current {
        UpdateOp::Idle => {
            *current = want;
            Ok(())
        }
        UpdateOp::Checking => Err("update_checking".into()),
        UpdateOp::Installing => Err("update_installing".into()),
    }
}

/// Drop guard for the claimed update operation (round 6,
/// item 8): released on EVERY exit — return, error and
/// panic unwind. The manual release before could be
/// skipped by a panic and leave the updater claimed (and
/// the panel stuck on checking/installing) until restart.
/// Owns the AppHandle so an install that outlives its
/// timeout can transfer the guard to its monitor task.
struct UpdateOpGuard {
    app: tauri::AppHandle,
}

impl Drop for UpdateOpGuard {
    fn drop(&mut self) {
        *self
            .app
            .state::<AppState>()
            .update_op
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = UpdateOp::Idle;
    }
}

fn claim_update_operation(app: &tauri::AppHandle, want: UpdateOp) -> Result<UpdateOpGuard, String> {
    let state = app.state::<AppState>();
    let mut op = state
        .update_op
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    claim_update_op(&mut op, want)?;
    drop(op);
    Ok(UpdateOpGuard { app: app.clone() })
}

/// Store a check outcome into the pending slot. A FAILED
/// re-check KEEPS a previously found pending update
/// (round 6, item 8): it is still a signed, installable
/// release, and a transient network failure must not
/// silently discard it — the panel keeps offering it and
/// the next successful check replaces/clears it. Only a
/// successful check that finds nothing clears the slot.
/// Generic over the update type for tests; returns whether
/// an update is now pending.
fn apply_update_check<T>(
    pending: &mut Option<T>,
    checked: Result<Option<T>, String>,
) -> Result<bool, String> {
    match checked {
        Ok(update) => {
            let has_update = update.is_some();
            *pending = update;
            Ok(has_update)
        }
        Err(e) => Err(e),
    }
}

#[tauri::command]
async fn check_update(app: tauri::AppHandle) -> Result<Option<UpdateInfo>, String> {
    if selftest::ui_test_requested() {
        return Ok(None); // --ui-test never touches the network
    }
    let state = app.state::<AppState>();
    let _op_guard = claim_update_operation(&app, UpdateOp::Checking)?;
    let result = async {
        // Builder timeout (round 5, item 6): a frozen
        // connection errors out and releases update_op below
        // instead of holding it until restart. The timeout
        // propagates to the returned Update; install widens
        // it for the download itself.
        app.updater_builder()
            .timeout(UPDATE_CHECK_TIMEOUT)
            .build()
            .map_err(|e| bounded_error_text(&e.to_string()))?
            .check()
            .await
            .map_err(|e| bounded_error_text(&e.to_string()))
    }
    .await;
    // Write the pending slot before the guard releases the
    // operation at scope end (audit round 3, simple item);
    // a failed re-check keeps the old pending update
    // (round 6, item 8).
    let info = match &result {
        Ok(Some(u)) => Some(UpdateInfo {
            version: u.version.clone(),
            notes: cap_update_notes(u.body.clone()),
        }),
        _ => None,
    };
    let outcome = {
        let mut pending = state
            .pending_update
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        apply_update_check(&mut pending, result).map(|_| info)
    };
    outcome
}

/// Download + install the pending signed update in place (same
/// product name/identifier + NSIS currentUser: replaces the same
/// install folder, never a second program), then relaunch.
/// Double-click safe: a second call while installing returns
/// "update_installing", not a misleading failure; a failed
/// download restores the pending update so retry needs no re-check.
#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let op_guard = claim_update_operation(&app, UpdateOp::Installing)?;
    let update = state
        .pending_update
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .take();
    let Some(mut update) = update else {
        return Err("no_pending_update".into());
    };
    // Total budget (round 6, item 8): UPDATE_INSTALL_TIMEOUT
    // covers download AND installer execution, as far as
    // the library allows — its install() is synchronous
    // with no timeout/cancel, so it runs on a blocking
    // thread and this command waits only the remaining
    // budget. On timeout the installer may still finish:
    // the op guard + pending-restore transfer to a monitor
    // task, so no second install/check can race it and a
    // late success still restarts into the new version.
    let started = std::time::Instant::now();
    update.timeout = Some(UPDATE_INSTALL_TIMEOUT);
    // Keep a clone so a failed download/install does not
    // lose the update.
    let backup = update.clone();
    let restore_pending = |app: &tauri::AppHandle, backup: tauri_plugin_updater::Update| {
        let state = app.state::<AppState>();
        let mut pending = state
            .pending_update
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        if pending.is_none() {
            *pending = Some(backup);
        }
    };
    // Round 12: abort the download past the local cap —
    // the plugin buffers the whole body before verifying
    // the signature, so an unbounded (or lying
    // Content-Length) response could exhaust memory. The
    // chunk callback flags overflow and wakes the poll;
    // dropping the download future cancels the request.
    let downloaded = {
        use std::sync::atomic::{AtomicBool, AtomicU64, Ordering as AtomicOrdering};
        let total = std::sync::Arc::new(AtomicU64::new(0));
        let overflow = std::sync::Arc::new(AtomicBool::new(false));
        let waker = std::sync::Arc::new(Mutex::new(None::<std::task::Waker>));
        use std::future::Future as _;
        let (total_cb, overflow_cb, waker_cb) = (total.clone(), overflow.clone(), waker.clone());
        let mut download = Box::pin(update.download(
            move |chunk_len, content_length| {
                let seen =
                    total_cb.fetch_add(chunk_len as u64, AtomicOrdering::SeqCst) + chunk_len as u64;
                if update_download_exceeds_cap(seen)
                    || content_length.is_some_and(update_download_exceeds_cap)
                {
                    overflow_cb.store(true, AtomicOrdering::SeqCst);
                    if let Some(waker) = waker_cb
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .take()
                    {
                        waker.wake();
                    }
                }
            },
            || {},
        ));
        std::future::poll_fn(|cx| {
            if overflow.load(AtomicOrdering::SeqCst) {
                return std::task::Poll::Ready(Err("update_download_too_large".to_string()));
            }
            *waker
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(cx.waker().clone());
            // The overflow flag is re-read AFTER polling
            // and settles Ready as well as Pending (round
            // 22, simple item 2): the final chunk can cross
            // the cap and complete the download in this
            // same poll, and that Ready(Ok(bytes)) must not
            // slip past the cap unchecked.
            let polled = match download.as_mut().poll(cx) {
                std::task::Poll::Ready(result) => {
                    std::task::Poll::Ready(result.map_err(|e| bounded_error_text(&e.to_string())))
                }
                std::task::Poll::Pending => std::task::Poll::Pending,
            };
            settle_update_download_poll(overflow.load(AtomicOrdering::SeqCst), polled)
        })
        .await
    };
    let bytes = match downloaded {
        Ok(bytes) => bytes,
        Err(e) => {
            restore_pending(&app, backup);
            return Err(e);
        }
    };
    // Belt and braces (round 22, simple item 2): whatever
    // the poll path did, a body past the cap never reaches
    // the installer.
    if update_download_exceeds_cap(bytes.len() as u64) {
        restore_pending(&app, backup);
        return Err("update_download_too_large".into());
    }
    if started.elapsed() >= UPDATE_INSTALL_TIMEOUT {
        restore_pending(&app, backup);
        return Err(
            "update_install_timeout: download used the whole install budget;              installer not started, retry"
                .into(),
        );
    }
    let install_update = update.clone();
    // Result channel: Tauri's JoinHandle wrapper has no
    // is_finished, and the timeout path needs to hand the
    // still-running installer to a monitor thread.
    let (result_tx, result_rx) = std::sync::mpsc::channel::<Result<(), String>>();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = result_tx.send(
            install_update
                .install(bytes)
                .map_err(|e| bounded_error_text(&e.to_string())),
        );
    });
    loop {
        match result_rx.try_recv() {
            Ok(Ok(())) => {
                state
                    .quitting
                    .store(true, std::sync::atomic::Ordering::SeqCst);
                app.restart();
            }
            Ok(Err(e)) => {
                restore_pending(&app, backup);
                return Err(e);
            }
            Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                restore_pending(&app, backup);
                return Err("update_install_failed: installer task died".into());
            }
            Err(std::sync::mpsc::TryRecvError::Empty) => {}
        }
        if started.elapsed() >= UPDATE_INSTALL_TIMEOUT {
            // Installer still running past the budget: hand
            // ownership to a monitor instead of releasing
            // update_op under a live installer. spawn_blocking
            // (round 15), never Builder::spawn: a spawn
            // failure there dropped the closure, releasing
            // update_op under a possibly-live installer and
            // losing the pending backup; the blocking pool
            // queues the monitor instead. Inside, pending is
            // restored BEFORE any logging, and logging ignores
            // write errors (round 15): eprintln! on a broken
            // stderr panics and would lose the backup.
            let monitor_app = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let _op_guard = op_guard;
                match result_rx.recv() {
                    Ok(Ok(())) => {
                        monitor_app
                            .state::<AppState>()
                            .quitting
                            .store(true, std::sync::atomic::Ordering::SeqCst);
                        monitor_app.restart();
                    }
                    Ok(Err(e)) => {
                        restore_pending(&monitor_app, backup);
                        use std::io::Write as _;
                        let _ = writeln!(
                            std::io::stderr(),
                            "[meeqat] update installer failed after timeout: {e}"
                        );
                    }
                    Err(_) => {
                        restore_pending(&monitor_app, backup);
                        use std::io::Write as _;
                        let _ = writeln!(
                            std::io::stderr(),
                            "[meeqat] update installer task died after timeout"
                        );
                    }
                }
            });
            return Err("update_install_timeout: installer still running; \
                 it will restart the app if it succeeds"
                .into());
        }
        // Poll without blocking the async executor: the
        // sleep itself runs on the blocking pool.
        let _ = tauri::async_runtime::spawn_blocking(|| {
            std::thread::sleep(std::time::Duration::from_millis(100));
        })
        .await;
    }
}

/// Prayer self-tracking (round 7, item 1): three separate
/// operations replace the old whole-day tracking command,
/// whose caller-built day let two windows marking different
/// prayers from stale copies overwrite each other's marks.
/// Stored locally in settings.json (thus in backups); no
/// cloud. Every command broadcasts settings-changed after
/// saving and returns the fresh ShellState.
///
/// Set one prayer field on a stored day. False = unknown
/// prayer name (only the five daily prayers are trackable).
fn tracking_day_set(day: &mut TrackingDay, prayer: &str, value: bool) -> bool {
    match prayer {
        "fajr" => day.fajr = value,
        "dhuhr" => day.dhuhr = value,
        "asr" => day.asr = value,
        "maghrib" => day.maghrib = value,
        "isha" => day.isha = value,
        _ => return false,
    }
    true
}

/// Merge ONE prayer mark into the stored day under
/// cache_lock (round 7, item 1): the other four prayers and
/// `tracking_enabled` are never touched, so concurrent marks
/// from the widget and settings windows both survive, and
/// unmarking works the same way. If tracking is disabled in
/// the STORED settings (the other window turned it off), the
/// mark is refused with `tracking_disabled` and nothing is
/// written — a stale window's mark never re-enables it.
fn set_tracking_prayer_in(
    state: &AppState,
    date_key: &str,
    prayer: &str,
    value: bool,
    expected_import_count: u64,
) -> Result<Settings, String> {
    if !cache::valid_date_key(date_key) {
        return Err("invalid_date".into());
    }
    if prayer_name_ar(prayer).is_none() {
        return Err("invalid_prayer".into());
    }
    update_settings_guarded_expected_checked(state, expected_import_count, "superseded", |s| {
        if !s.tracking_enabled {
            return Err("tracking_disabled".to_string());
        }
        // Round 9, simple item 5: with the record at the cap
        // full of FUTURE days (an imported backup can carry
        // 3660 of them), marking today inserted the oldest
        // key and clean() pruned it inside the same save —
        // success with no mark. Refuse explicitly, writing
        // nothing, when this new day is among the keys the
        // cap prune would remove.
        if value && !s.tracking.contains_key(date_key) {
            let prune_count = (s.tracking.len() + 1).saturating_sub(cache::MAX_TRACKING_DAYS);
            if prune_count > 0
                && s.tracking.keys().filter(|k| k.as_str() < date_key).count() < prune_count
            {
                return Err("tracking_record_full".to_string());
            }
        }
        // Round 10, simple item 7: unmarking a day that does
        // not exist is a no-op, never an inserted empty day
        // — at the cap that empty insert pruned the oldest
        // REAL day inside the same save.
        if value {
            let day = s.tracking.entry(date_key.to_string()).or_default();
            // Prayer name validated above; this cannot fail.
            let _ = tracking_day_set(day, prayer, value);
        } else if let Some(day) = s.tracking.get_mut(date_key) {
            let _ = tracking_day_set(day, prayer, value);
        }
        Ok(())
    })
}

/// Toggle tracking on/off ONLY: never writes or clears a
/// day, so disabling and re-enabling keeps the record.
fn set_tracking_enabled_in(
    state: &AppState,
    enabled: bool,
    expected_import_count: u64,
) -> Result<Settings, String> {
    update_settings_guarded_expected(state, expected_import_count, |s| {
        s.tracking_enabled = enabled
    })
}

/// Clear the tracking record ONLY: `tracking_enabled` is
/// left exactly as stored.
fn reset_tracking_in(state: &AppState, expected_import_count: u64) -> Result<Settings, String> {
    update_settings_guarded_expected(state, expected_import_count, |s| s.tracking.clear())
}

#[tauri::command]
fn set_tracking_prayer(
    app: tauri::AppHandle,
    date_key: String,
    prayer: String,
    value: bool,
    expected_import_count: u64,
) -> Result<ShellState, String> {
    let state = app.state::<AppState>();
    set_tracking_prayer_in(&state, &date_key, &prayer, value, expected_import_count)
        .inspect_err(|e| log_save_failure("settings", e))?;
    broadcast_settings_changed(&app);
    Ok(shell_state(&app))
}

#[tauri::command]
fn set_tracking_enabled(
    app: tauri::AppHandle,
    enabled: bool,
    expected_import_count: u64,
) -> Result<ShellState, String> {
    let state = app.state::<AppState>();
    set_tracking_enabled_in(&state, enabled, expected_import_count)
        .inspect_err(|e| log_save_failure("settings", e))?;
    broadcast_settings_changed(&app);
    Ok(shell_state(&app))
}

#[tauri::command]
fn reset_tracking(app: tauri::AppHandle, expected_import_count: u64) -> Result<ShellState, String> {
    let state = app.state::<AppState>();
    reset_tracking_in(&state, expected_import_count)
        .inspect_err(|e| log_save_failure("settings", e))?;
    broadcast_settings_changed(&app);
    Ok(shell_state(&app))
}

#[derive(Serialize)]
struct MonitorInfo {
    name: String,
    primary: bool,
    width: u32,
    height: u32,
}

/// Unique display names for monitors, used as BOTH label and pin
/// key: unnamed monitors get "Display N" / "شاشة N", duplicates
/// get a " (2)" suffix, so two identical or nameless monitors are
/// distinguishable and individually pinnable instead of every
/// unnamed one looking primary and every duplicate matching the
/// first (audit round 2, simple items).
fn monitor_display_names(raw_names: &[Option<String>], lang: &str) -> Vec<String> {
    let mut used: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for (i, raw) in raw_names.iter().enumerate() {
        // Same normalization clean() applies at save (round
        // 9, simple item 6): a raw name clean() would change
        // or drop is displayed in its stored form, or as the
        // numbered fallback when it cannot be stored at all.
        let base = match raw.as_deref().and_then(cache::clean_monitor_name) {
            Some(name) => name,
            // Fallback names in every UI language (round 12:
            // ur/id/tr/fr users got English "Display N").
            None => match lang {
                "ar" => format!("شاشة {}", i + 1),
                "ur" => format!("اسکرین {}", i + 1),
                "id" => format!("Layar {}", i + 1),
                "tr" => format!("Ekran {}", i + 1),
                "fr" => format!("Écran {}", i + 1),
                _ => format!("Display {}", i + 1),
            },
        };
        let mut candidate = base.clone();
        let mut n = 2;
        while used.contains(&candidate) {
            // The duplicate suffix must still fit the stored
            // bound, or clean() would drop the saved pin:
            // shorten the base (by chars) to make room.
            let suffix = format!(" ({n})");
            let keep = cache::MAX_MONITOR_NAME_CHARS.saturating_sub(suffix.chars().count());
            let shortened: String = base.chars().take(keep).collect();
            // Round 10, simple item 9: truncation can land
            // right after a space, and the suffix's own
            // leading space then made a DOUBLE space —
            // clean_monitor_name collapses it at save, so
            // the stored pin never matched this display
            // name and move_to_monitor returned
            // monitor_not_found. Trim the cut edge so the
            // display name is already its stored form.
            candidate = format!("{}{suffix}", shortened.trim_end_matches(' '));
            n += 1;
        }
        used.push(candidate.clone());
        out.push(candidate);
    }
    out
}

#[tauri::command]
fn list_monitors(app: tauri::AppHandle) -> Vec<MonitorInfo> {
    let Some(window) = app.get_webview_window("main") else {
        return Vec::new();
    };
    let monitors = window.available_monitors().unwrap_or_default();
    let primary = window.primary_monitor().ok().flatten();
    // Primary by identity (position + size + name), first match
    // only: an unnamed primary used to mark EVERY unnamed monitor
    // primary (None == None).
    let primary_idx = primary.as_ref().and_then(|p| {
        monitors.iter().position(|m| {
            m.position() == p.position() && m.size() == p.size() && m.name() == p.name()
        })
    });
    let lang = app.state::<AppState>().store.load_settings().language;
    let raw: Vec<Option<String>> = monitors.iter().map(|m| m.name().cloned()).collect();
    let names = monitor_display_names(&raw, &lang);
    monitors
        .iter()
        .enumerate()
        .map(|(i, m)| MonitorInfo {
            name: names[i].clone(),
            primary: primary_idx == Some(i),
            width: m.size().width,
            height: m.size().height,
        })
        .collect()
}

/// Pin widget to a monitor by name (None = automatic). The move
/// happens FIRST and the name is persisted only after it succeeds;
/// a missing monitor is a clear error, never a silent fall back to
/// the first monitor with the wrong name saved (audit 11).
///
/// Round 8, medium item 2: check + move + save run under
/// cache_lock — the lock apply_import applies under. The
/// old shape (check, move, guarded save) let a move that
/// passed the check land AFTER the import applied and its
/// monitor post-apply step ran (or never ran, for an
/// imported `monitor_name = None`, which has no position to
/// restore), with the save then refused: widget on the
/// user's screen, preference imported. Now either the
/// whole move+save completes before apply_import (the
/// fingerprint then aborts the import as a user change
/// during it, like every other settings change), or the
/// import already applied and the still-held slot refuses
/// BEFORE any move. move_to_monitor/clamp never take
/// cache_lock (settings reads use the store's own lock,
/// already ordered after cache_lock elsewhere), so holding
/// it across the quick window move cannot deadlock; the
/// save writes directly for the same reason
/// apply_import does.
#[tauri::command]
fn set_monitor(app: tauri::AppHandle, name: Option<String>) -> Result<ShellState, String> {
    let state = app.state::<AppState>();
    {
        let _guard = state
            .cache_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        ensure_not_importing(&state)?;
        // Normalize BEFORE the move (round 9, simple item
        // 6): the saved name is exactly the moved-to display
        // name; a name clean() cannot store is refused here
        // instead of moving first and losing the pin.
        let name = match &name {
            Some(raw) => Some(
                cache::clean_monitor_name(raw)
                    .ok_or_else(|| format!("monitor_not_found: {}", bounded_error_text(raw)))?,
            ),
            None => None,
        };
        if let Some(name) = &name {
            move_to_monitor(&app, name)?;
        }
        state
            .store
            .update_settings(|s| s.monitor_name = name.clone())
            .inspect_err(|e| log_save_failure("settings", e))?;
    }
    mark_export_repaired(&state);
    broadcast_settings_changed(&app);
    Ok(shell_state(&app))
}

/// move_to_monitor refusal when the widget is minimized (or
/// reports the minimized sentinel position) and unminimizing
/// did not restore a trusted position: the move is deferred,
/// never applied from the sentinel. Callers that persist a
/// monitor pin must keep the pin on this error — the monitor
/// exists, only the move waits (round 12).
const WIDGET_MINIMIZED: &str = "widget_minimized";

/// Move the widget onto the named monitor, clamped inside it.
/// Screen coordinates are compensated for the WorkerW parent origin
/// when desktop-pinned on Windows (child coordinates are
/// parent-relative; audit 11). Err("monitor_not_found: …") when the
/// name matches no connected monitor, Err(WIDGET_MINIMIZED) when
/// the widget is minimized and its real position is untrusted.
fn move_to_monitor(app: &tauri::AppHandle, name: &str) -> Result<(), String> {
    let Some(window) = app.get_webview_window("main") else {
        return Err("widget_unavailable".into());
    };
    let monitors = window.available_monitors().unwrap_or_default();
    let settings = app.state::<AppState>().store.load_settings();
    let lang = settings.language.clone();
    let raw: Vec<Option<String>> = monitors.iter().map(|m| m.name().cloned()).collect();
    let names = monitor_display_names(&raw, &lang);
    // Display-name match first (handles unnamed/duplicates), in
    // ANY UI language (a pin saved as "شاشة 1" / "Ekran 1"
    // must survive a language switch), then a legacy
    // raw-name match.
    let idx = names
        .iter()
        .position(|n| n == name)
        .or_else(|| {
            cache::LANGUAGES.iter().find_map(|alt_lang| {
                monitor_display_names(&raw, alt_lang)
                    .iter()
                    .position(|n| n == name)
            })
        })
        .or_else(|| {
            monitors
                .iter()
                .position(|m| m.name().map(|n| n.as_str()) == Some(name))
        });
    let Some(monitor) = idx.and_then(|i| monitors.get(i)) else {
        return Err(format!("monitor_not_found: {}", bounded_error_text(name)));
    };
    // Round 12: never move a minimized widget. Its reported
    // position is the (-32000, -32000) sentinel, so the
    // on-target test below always failed and the widget
    // landed at the target's fixed inset — the user's real
    // position destroyed (the clamp/ensure guards' exact
    // hazard). The monitor is resolved FIRST so a genuinely
    // missing monitor still reports monitor_not_found.
    // Mirroring show_window: a widget meant to be visible is
    // unminimized first; if that apply is deferred (tao /
    // WorkerW child) and the position is still untrusted, or
    // the widget is deliberately hidden, refuse and defer
    // the move instead of guessing from the sentinel.
    if desktop::window_minimized_or_sentinel(&window) {
        let want_visible = *app
            .state::<AppState>()
            .widget_visible
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if want_visible {
            let _ = window.unminimize();
            // tao rewrote style/ex-style for the flag change:
            // re-assert the pin styles, as show/hide do.
            desktop::reassert_widget_styles(&window);
        }
        if desktop::window_minimized_or_sentinel(&window) {
            return Err(WIDGET_MINIMIZED.into());
        }
    }
    let mpos = monitor.position();
    let msize = monitor.size();
    // Resize INTO the target monitor (audit round 5, simple
    // item): moving to a smaller screen used to clamp only
    // the position, leaving a widget larger than the screen
    // (position clamp max(0) hid the overflow). The fitted
    // size is the saved scale shrunk proportionally to the
    // target's logical size — and restored toward the saved
    // scale on a larger screen. Preference itself untouched.
    let factor = monitor.scale_factor();
    let (fit_w, fit_h) = fit_widget_size(
        settings.scale,
        msize.width as f64 / factor,
        msize.height as f64 / factor,
    );
    let wsize = tauri::PhysicalSize::new(
        (fit_w * factor).round().max(1.0) as u32,
        (fit_h * factor).round().max(1.0) as u32,
    );
    // outer_position() is screen coordinates even when pinned
    // (GetWindowRect); set_position() is parent-relative when
    // pinned, hence the origin compensation below.
    let pos = window
        .outer_position()
        .unwrap_or(tauri::PhysicalPosition::new(mpos.x, mpos.y));
    let on_target = pos.x >= mpos.x
        && pos.x < mpos.x + msize.width as i32
        && pos.y >= mpos.y
        && pos.y < mpos.y + msize.height as i32;
    let (x, y) = if on_target {
        (
            pos.x.clamp(
                mpos.x,
                mpos.x + (msize.width as i32 - wsize.width as i32).max(0),
            ),
            pos.y.clamp(
                mpos.y,
                mpos.y + (msize.height as i32 - wsize.height as i32).max(0),
            ),
        )
    } else {
        // Land at a fixed inset on the target monitor, clamped so a
        // large widget on a small monitor still starts on-screen.
        (
            (mpos.x + 40).clamp(
                mpos.x,
                mpos.x + (msize.width as i32 - wsize.width as i32).max(0),
            ),
            (mpos.y + 40).clamp(
                mpos.y,
                mpos.y + (msize.height as i32 - wsize.height as i32).max(0),
            ),
        )
    };
    let (ox, oy) = desktop::parent_origin(&window).unwrap_or((0, 0));
    window
        .set_position(Position::Physical(PhysicalPosition::new(x - ox, y - oy)))
        .map_err(|e| {
            format!(
                "monitor_move_failed: {}",
                bounded_error_text(&e.to_string())
            )
        })?;
    let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(fit_w, fit_h)));
    clamp_widget_into_monitor(&window);
    // Repaint the vacated desktop area (programmed move
    // leaves the same residue a drag would).
    if let Ok(old_size) = window.outer_size() {
        if (x, y) != (pos.x, pos.y) {
            desktop::invalidate_desktop_screen_rect((
                pos.x,
                pos.y,
                pos.x + old_size.width as i32,
                pos.y + old_size.height as i32,
            ));
        }
    }
    Ok(())
}

/// The monitor the widget actually sits on: current_monitor when
/// known, else the monitor with the largest intersection with the
/// widget rect, else (widget off every monitor) the primary as a
/// rescue. A transiently-unknown current_monitor must not jump
/// the widget to the primary display (audit round 2, simple).
fn monitor_for_widget(window: &tauri::WebviewWindow) -> Option<tauri::Monitor> {
    if let Ok(Some(m)) = window.current_monitor() {
        return Some(m);
    }
    let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return window.primary_monitor().ok().flatten();
    };
    let monitors = window.available_monitors().unwrap_or_default();
    let best = monitors
        .into_iter()
        .map(|m| {
            let mp = m.position();
            let ms = m.size();
            let overlap_w =
                (pos.x + size.width as i32).min(mp.x + ms.width as i32) - pos.x.max(mp.x);
            let overlap_h =
                (pos.y + size.height as i32).min(mp.y + ms.height as i32) - pos.y.max(mp.y);
            let area = if overlap_w > 0 && overlap_h > 0 {
                overlap_w as i64 * overlap_h as i64
            } else {
                0
            };
            (area, m)
        })
        .filter(|(area, _)| *area > 0)
        .max_by_key(|(area, _)| *area)
        .map(|(_, m)| m);
    best.or_else(|| window.primary_monitor().ok().flatten())
}

/// Clamp the widget's current screen position inside its monitor
/// (after resize / DPI change), compensating the WorkerW origin
/// when pinned. No-op when monitor info is unavailable, and
/// (round 8, medium item 4) on a minimized window or a
/// minimized-sentinel position: the shared desktop guard
/// ensure_window_on_screen uses. Without it, a deferred
/// unminimize (tao/WorkerW child) left the clamp reading
/// (-32000, -32000), rescuing it onto the primary monitor
/// and destroying the user's real position.
fn clamp_widget_into_monitor(window: &tauri::WebviewWindow) {
    if desktop::window_minimized_or_sentinel(window) {
        return;
    }
    let monitor = monitor_for_widget(window);
    let (Some(monitor), Ok(pos), Ok(mut size)) =
        (monitor, window.outer_position(), window.outer_size())
    else {
        return;
    };
    let mpos = monitor.position();
    let msize = monitor.size();
    let vacated_size = size;
    // Larger than its monitor (moved to a smaller screen,
    // DPI change): shrink proportionally into it instead of
    // only clamping position and leaving overflow hidden
    // (audit round 5, simple item). Tolerance avoids a
    // rounding fight at exactly-monitor size.
    if size.width > msize.width + 2 || size.height > msize.height + 2 {
        let factor = monitor.scale_factor();
        let scale = window
            .app_handle()
            .state::<AppState>()
            .store
            .load_settings()
            .scale;
        let (fit_w, fit_h) = fit_widget_size(
            scale,
            msize.width as f64 / factor,
            msize.height as f64 / factor,
        );
        let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(fit_w, fit_h)));
        size = tauri::PhysicalSize::new(
            (fit_w * factor).round().max(1.0) as u32,
            (fit_h * factor).round().max(1.0) as u32,
        );
    }
    let x = pos.x.clamp(
        mpos.x,
        mpos.x + (msize.width as i32 - size.width as i32).max(0),
    );
    let y = pos.y.clamp(
        mpos.y,
        mpos.y + (msize.height as i32 - size.height as i32).max(0),
    );
    if x != pos.x || y != pos.y {
        let (ox, oy) = desktop::parent_origin(window).unwrap_or((0, 0));
        if window
            .set_position(Position::Physical(PhysicalPosition::new(x - ox, y - oy)))
            .is_ok()
        {
            desktop::invalidate_desktop_screen_rect((
                pos.x,
                pos.y,
                pos.x + vacated_size.width as i32,
                pos.y + vacated_size.height as i32,
            ));
        }
    }
}

fn set_widget_visible(app: &tauri::AppHandle, visible: bool) {
    let state = app.state::<AppState>();
    *state
        .widget_visible
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = visible;
}

fn show_window(app: &tauri::AppHandle) {
    match app.get_webview_window("main") {
        Some(window) if desktop::window_alive(&window) => {
            // Already visible and not minimized (the common
            // second-launch-from-Start case): the full show
            // sequence below — unminimize, show, set_focus —
            // makes tao rewrite the pinned child's styles on
            // every call, and the watchdog/interaction repair
            // then fights it, so the widget flickers in and out
            // for seconds (Ahmed's device test, 23 Dec 2026).
            // A visible widget needs none of it: re-assert
            // styles and record visibility only.
            if window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false) {
                desktop::ensure_window_on_screen(&window);
                desktop::reassert_widget_styles(&window);
                set_widget_visible(app, true);
                return;
            }
            // Re-assert always-on-bottom on every explicit show:
            // the fallback (unpinned) path could otherwise leave
            // the widget floating above apps (audit round 2, 15).
            let _ = window.set_always_on_bottom(true);
            // Unminimize + focus so a tray/second-launch show is never
            // invisibly behind a maximized app.
            let _ = window.unminimize();
            // Re-clamp inside a connected screen BEFORE
            // showing (round 6, simple item): the monitor it
            // was hidden on may have been disconnected while
            // hidden, stranding it off-screen. Rescue first
            // (zero overlap with every connected monitor),
            // then clamp size/position inside its monitor.
            desktop::ensure_window_on_screen(&window);
            clamp_widget_into_monitor(&window);
            let _ = window.show();
            let _ = window.set_focus();
            // tao rewrote style/ex-style for the flag changes
            // above, clearing WS_CHILD/WS_EX_TOOLWINDOW:
            // re-assert the pin styles last (round 3, crit. 1).
            desktop::reassert_widget_styles(&window);
            set_widget_visible(app, true);
        }
        // Main window is gone (Explorer restart destroyed the pinned
        // child): showing means recreating it (audit 3). Explicit
        // user request: retries even after the automatic cap.
        _ => {
            set_widget_visible(app, true);
            recreate_main_window_explicit(app);
        }
    }
}

fn toggle_window(app: &tauri::AppHandle) {
    match app.get_webview_window("main") {
        Some(window) if desktop::window_alive(&window) => {
            if window.is_visible().unwrap_or(false) {
                let _ = window.hide();
                desktop::reassert_widget_styles(&window);
                set_widget_visible(app, false);
            } else {
                show_window(app);
            }
        }
        _ => show_window(app),
    }
}

/// Window-state flags for the explicit quit save. VISIBLE is
/// never persisted (hide -> quit -> relaunch must not restore
/// an invisible window; lockout when the tray icon is
/// hidden). POSITION is excluded while the widget is
/// minimized or reports the minimized sentinel (round 12):
/// saving then would persist (-32000, -32000) as the restore
/// position and lose the user's real place. Excluding the
/// flag leaves the previously saved position in the plugin
/// cache untouched.
fn quit_window_state_flags(minimized_or_sentinel: bool) -> tauri_plugin_window_state::StateFlags {
    use tauri_plugin_window_state::StateFlags;
    let flags = StateFlags::all() & !StateFlags::VISIBLE;
    if minimized_or_sentinel {
        flags & !StateFlags::POSITION
    } else {
        flags
    }
}

fn quit_app(app: &tauri::AppHandle) {
    // Explicit save: close-to-tray + exit may skip the plugin's
    // on-close hook.
    use tauri_plugin_window_state::AppHandleExt;
    let minimized_or_sentinel = app
        .get_webview_window("main")
        .is_some_and(|window| desktop::window_minimized_or_sentinel(&window));
    let _ = app.save_window_state(quit_window_state_flags(minimized_or_sentinel));
    app.state::<AppState>()
        .quitting
        .store(true, std::sync::atomic::Ordering::SeqCst);
    app.exit(0);
}

#[tauri::command]
fn hide_widget(app: tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
        desktop::reassert_widget_styles(&window);
        set_widget_visible(&app, false);
    }
}

/// Apply the LATEST requested visibility to a (re)built widget,
/// re-reading after each apply: a show/hide requested while the
/// build/apply was in flight is honored instead of the narrow
/// race where the final read happened just before the request
/// and the stale apply landed after it (audit round 3, simple
/// item). No iteration cap (audit round 5, simple item: the
/// old bound of 4 could exit with a stale visibility applied
/// after rapid toggles); the loop ends as soon as the
/// requested visibility is stable across an apply, which is
/// the first iteration unless the user is actively toggling.
/// Re-asserts pin styles after tao's rewrite.
fn apply_latest_visibility(app: &tauri::AppHandle, window: &tauri::WebviewWindow) {
    let state = app.state::<AppState>();
    loop {
        let want_visible = *state
            .widget_visible
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if want_visible {
            let _ = window.set_always_on_bottom(true);
            let _ = window.show();
        } else {
            let _ = window.hide();
        }
        desktop::reassert_widget_styles(window);
        let now_want = *state
            .widget_visible
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if now_want == want_visible {
            return;
        }
    }
}

#[tauri::command]
fn quit_widget(app: tauri::AppHandle) {
    quit_app(&app);
}

/// Callback handed to the desktop watchdog: the pinned widget's
/// HWND died (Explorer restart). Recreation runs on the main
/// thread, where Tauri window building is safe.
fn pin_dead_callback(app: &tauri::AppHandle) -> std::sync::Arc<dyn Fn() + Send + Sync> {
    let handle = app.clone();
    std::sync::Arc::new(move || {
        let inner = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            recreate_main_window(&inner);
        });
    })
}

/// Recreate the "main" widget window with the original
/// tauri.conf.json settings (880x494 base x saved scale, frameless,
/// transparent, always-on-bottom, skip-taskbar, all-workspaces),
/// restore monitor/position clamping and visibility, and re-pin to
/// the desktop. Bounded retries cover the label still being
/// registered while Tauri processes the old window's destruction.
///
/// Honest limit: this path cannot be exercised on a non-Windows
/// machine. If Tauri keeps a dead "main" registered and destroy()
/// does not release the label, retries exhaust and the fallback is
/// tray Quit + relaunch (logged loudly). See desktop.rs.
fn recreate_main_window(app: &tauri::AppHandle) {
    recreate_main_window_inner(app, false);
}

/// Explicit user request (tray/second-launch/shortcut show): even
/// after the automatic retry cap is exhausted, asking again
/// retries instead of being dead until relaunch (item 15).
fn recreate_main_window_explicit(app: &tauri::AppHandle) {
    recreate_main_window_inner(app, true);
}

fn recreate_main_window_inner(app: &tauri::AppHandle, explicit: bool) {
    let state = app.state::<AppState>();
    if explicit
        && state
            .recreate_attempts
            .load(std::sync::atomic::Ordering::SeqCst)
            > 10
    {
        state
            .recreate_attempts
            .store(0, std::sync::atomic::Ordering::SeqCst);
    }
    // Owner-token claim + drop guard (round 6, item 9): a
    // panic anywhere in the build releases the claim
    // instead of freezing recreation until restart, and
    // only the owner can release it.
    let token = next_owner_token(&state.recreating_next_token);
    if !claim_owner_slot(&state.recreating_main_owner, token) {
        // A build is already in flight: it re-reads widget_visible
        // after building, so a show/hide requested now is applied
        // then instead of being dropped (item 15).
        return;
    }
    let recreate_guard = OwnerGuard {
        slot: &state.recreating_main_owner,
        token,
    };
    if let Some(existing) = app.get_webview_window("main") {
        if desktop::window_alive(&existing) {
            // False alarm: window survived; just re-pin and apply
            // the latest requested visibility.
            let _ = existing.set_always_on_bottom(true);
            desktop::pin_widget_to_desktop(&existing, pin_dead_callback(app));
            apply_latest_visibility(app, &existing);
            state
                .recreate_attempts
                .store(0, std::sync::atomic::Ordering::SeqCst);
            return;
        }
        // Dead handle still registered: release the label.
        let _ = existing.destroy();
    }
    let settings = state.store.load_settings();
    let visible = *state
        .widget_visible
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let scale = settings.scale.clamp(0.35, 2.5);
    let built = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Meeqat")
        .inner_size((880.0 * scale).round(), (494.0 * scale).round())
        .min_inner_size(308.0, 173.0)
        .decorations(false)
        .transparent(true)
        .always_on_bottom(true)
        .skip_taskbar(true)
        .visible_on_all_workspaces(true)
        .shadow(false)
        .resizable(false)
        .focused(false)
        .visible(visible)
        .build();
    match built {
        Ok(window) => {
            state
                .recreate_attempts
                .store(0, std::sync::atomic::Ordering::SeqCst);
            let _ = window.set_always_on_bottom(true);
            // Round 12: re-read settings AFTER the build — a
            // scale/monitor change (or import) landing while
            // the window was building must win over the
            // pre-build snapshot.
            let fresh = state.store.load_settings();
            if (fresh.scale - settings.scale).abs() > f64::EPSILON {
                resize_widget_inner(app.clone(), fresh.scale);
            }
            if let Some(name) = &fresh.monitor_name {
                if let Err(e) = move_to_monitor(app, name) {
                    log_line!("[meeqat] recreate: monitor {name} unavailable ({e})");
                }
            }
            clamp_widget_into_monitor(&window);
            desktop::pin_widget_to_desktop(&window, pin_dead_callback(app));
            // Apply the LATEST visibility, not the one captured
            // before the build: a show/hide during building (or
            // during the apply itself) counts.
            apply_latest_visibility(app, &window);
            log_line!("[meeqat] widget window recreated after desktop death");
        }
        Err(e) => {
            let attempts = state
                .recreate_attempts
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
                + 1;
            // Release the claim before scheduling the retry
            // so the retry thread can claim it itself.
            drop(recreate_guard);
            if attempts <= 10 {
                log_line!("[meeqat] widget recreate attempt {attempts} failed ({e}); retrying");
                let handle = app.clone();
                // Builder::spawn (round 6, item 9): a spawn
                // failure is logged, never a panic on the
                // main thread; an explicit show retries.
                if let Err(spawn_error) = std::thread::Builder::new()
                    .name("meeqat-recreate-retry".into())
                    .spawn(move || {
                        std::thread::sleep(std::time::Duration::from_secs(2));
                        let handle2 = handle.clone();
                        let _ = handle.run_on_main_thread(move || {
                            recreate_main_window(&handle2);
                        });
                    })
                {
                    log_line!(
                        "[meeqat] widget recreate retry spawn failed ({spawn_error});                          showing the widget from the tray/second launch retries"
                    );
                }
            } else {
                log_line!(
                    "[meeqat] widget recreate gave up after {attempts} attempts ({e}); \
                     showing the widget from the tray/second launch retries, \
                     or quit from the tray and relaunch to recover"
                );
            }
        }
    }
}

/// Open (or focus) the separate settings window: large, centered,
/// ~70% of the monitor (clamped), NOT maximized, native decorations
/// (minimize/maximize/close + OS rounded corners where the OS
/// provides them — Windows 11/macOS yes, Windows 10/Linux vary),
/// non-modal: the widget keeps running behind it and clicking
/// elsewhere is never blocked. Single instance: re-clicking the
/// pin/tray item focuses the existing window.
pub(crate) fn open_settings_window(app: &tauri::AppHandle) {
    // Serialize creation WITHOUT holding a lock across the
    // build/retry sleeps (round 12): one owner builds, other
    // openers poll briefly for the window and focus it.
    let state = app.state::<AppState>();
    let token = next_owner_token(&state.settings_opening_next_token);
    if !claim_owner_slot(&state.settings_opening_owner, token) {
        for _ in 0..60 {
            if let Some(window) = app.get_webview_window("settings") {
                if desktop::window_alive(&window) && window.show().is_ok() {
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                    return;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        return;
    }
    let _open_guard = OwnerGuard {
        slot: &state.settings_opening_owner,
        token,
    };
    if let Some(window) = app.get_webview_window("settings") {
        // Round 9, suspected item 12: a dead window still
        // registered under the label (or one whose show
        // fails) is destroyed and rebuilt below instead of
        // silently swallowing every open until restart.
        if desktop::window_alive(&window) && window.show().is_ok() {
            let _ = window.unminimize();
            let _ = window.set_focus();
            return;
        }
        let _ = window.destroy();
    }
    // Size from the widget's monitor so it opens where he is looking.
    // clamp_no_panic: on a small logical screen (1366x768 @175%)
    // min would exceed max and f64::clamp would panic (audit 2).
    // Conservative default only when NO monitor can be queried at
    // all; otherwise size from the widget's monitor, falling back
    // to the primary (main window dead / current unknown), so the
    // default never exceeds a small screen (audit round 2, simple).
    let (mut width, mut height) = (960.0_f64, 640.0_f64);
    let (mut min_width, mut min_height) = (640.0_f64, 440.0_f64);
    let monitor = app
        .get_webview_window("main")
        .and_then(|main| main.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
        .or_else(|| {
            app.available_monitors().ok().and_then(|mut m| {
                if m.is_empty() {
                    None
                } else {
                    Some(m.remove(0))
                }
            })
        });
    if let Some(monitor) = monitor {
        let factor = monitor.scale_factor();
        let size = monitor.size();
        let mw = size.width as f64 / factor;
        let mh = size.height as f64 / factor;
        (width, height) = settings_window_size(mw, mh);
        min_width = 720.0_f64.min(mw * 0.92);
        min_height = 520.0_f64.min(mh * 0.92);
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
    // Bounded rebuild retries (round 9, suspected item 12):
    // destroying a dead registered window may not release
    // the label instantly; retry briefly, focusing a live
    // window if one appears, instead of failing silently.
    for attempt in 0..3 {
        let built =
            WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
                .title(title)
                .inner_size(width, height)
                .min_inner_size(min_width, min_height)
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
        match built {
            Ok(_) => return,
            Err(e) => {
                if let Some(window) = app.get_webview_window("settings") {
                    if desktop::window_alive(&window) && window.show().is_ok() {
                        let _ = window.unminimize();
                        let _ = window.set_focus();
                        return;
                    }
                    let _ = window.destroy();
                }
                if attempt == 2 {
                    log_line!("[meeqat] settings window failed to open: {e}");
                } else {
                    std::thread::sleep(std::time::Duration::from_millis(150));
                }
            }
        }
    }
}

/// Async on purpose: a sync command runs on the main thread and
/// building a WebviewWindow there deadlocks on Windows — the frame
/// appears white/blank, the webview never loads and even the close
/// button stops responding (Ahmed's PC test, 22 Dec 2026).
#[tauri::command]
async fn open_settings(app: tauri::AppHandle) {
    // Round 12: building + retry sleeps run on the blocking
    // pool, never on an async executor thread.
    let _ = tauri::async_runtime::spawn_blocking(move || open_settings_window(&app)).await;
}

/// Resize from Rust: JS setSize on a non-resizable frameless window
/// was silently ignored on Windows, so text scaled but the frame
/// stayed (Ahmed's PC test). Rust set_size moves both together.
/// The size is capped at the monitor's logical size and the
/// position clamped inside the monitor, so growing near an edge
/// never pushes the widget off-screen (audit 25). The saved scale
/// preference itself is not rewritten here.
#[tauri::command]
fn resize_widget(app: tauri::AppHandle, scale: f64) {
    // A user resize during an import would fight the
    // import's own resize step (and its scale save is
    // refused with import_in_progress): ignore the visual
    // resize too; the import's size wins (round 6, item 3).
    // Round 8, medium item 2: the check and the visual
    // resize run under cache_lock (apply_import's lock),
    // so a resize that passed the check cannot land after
    // the import applied + its resize post-apply step ran:
    // either it completes first (post-apply then applies
    // the imported scale over it) or the held slot refuses
    // it before any size change. The import's own step
    // calls resize_widget_inner directly.
    let state = app.state::<AppState>();
    let _guard = state
        .cache_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if import_in_progress(&state) {
        return;
    }
    resize_widget_inner(app.clone(), scale);
}

fn resize_widget_inner(app: tauri::AppHandle, scale: f64) {
    let scale = if scale.is_finite() {
        scale.clamp(0.35, 2.5)
    } else {
        1.0
    };
    if let Some(window) = app.get_webview_window("main") {
        apply_widget_scale(&window, scale);
    }
}

/// Widget logical size for `scale`, shrunk PROPORTIONALLY to fit
/// (max_w, max_h): independent width/height clamps used to distort
/// the 880:494 aspect on narrow/short monitors.
fn fit_widget_size(scale: f64, max_w: f64, max_h: f64) -> (f64, f64) {
    let scale = if scale.is_finite() {
        scale.clamp(0.35, 2.5)
    } else {
        1.0
    };
    let mut factor = scale;
    if max_w.is_finite() && max_w > 0.0 {
        factor = factor.min(max_w / 880.0);
    }
    if max_h.is_finite() && max_h > 0.0 {
        factor = factor.min(max_h / 494.0);
    }
    let factor = factor.max(0.05);
    ((880.0 * factor).round(), (494.0 * factor).round())
}

fn apply_widget_scale(window: &tauri::WebviewWindow, scale: f64) {
    apply_widget_scale_capped(window, scale, None);
}

/// `system_cap` is the OS-suggested logical size from
/// ScaleFactorChanged: respected as an upper bound so a DPI move
/// never fights the system's suggested rect, while the saved
/// scale still wins when it is smaller.
fn apply_widget_scale_capped(
    window: &tauri::WebviewWindow,
    scale: f64,
    system_cap: Option<(f64, f64)>,
) {
    // Round 9, suspected item 12: never set_size a minimized
    // / sentinel-position window — it can change the restore
    // size. The scale applies on the next show/resize.
    if desktop::window_minimized_or_sentinel(window) {
        return;
    }
    let (mut max_w, mut max_h) = (f64::INFINITY, f64::INFINITY);
    if let Some(monitor) = monitor_for_widget(window) {
        let factor = monitor.scale_factor();
        let size = monitor.size();
        max_w = size.width as f64 / factor;
        max_h = size.height as f64 / factor;
    }
    if let Some((cap_w, cap_h)) = system_cap {
        if cap_w > 0.0 {
            max_w = max_w.min(cap_w);
        }
        if cap_h > 0.0 {
            max_h = max_h.min(cap_h);
        }
    }
    let (width, height) = fit_widget_size(scale, max_w, max_h);
    let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(width, height)));
    clamp_widget_into_monitor(window);
}

/// Settings window saved something: tell the widget to re-read shell
/// state + times so changes apply live (non-modal window).
#[tauri::command]
fn notify_settings_changed(app: tauri::AppHandle) {
    // Trailing-edge coalescing: rapid saves (offset clicks)
    // emit once, 250 ms after the last one, instead of a
    // shell re-read + load_state per click. The fetch itself
    // is separately throttled in load_state
    // (claim_bg_fetch). No save is lost: the final emit
    // always fires and both windows re-read state.
    //
    // ONE worker thread total, owner-token claimed (round 6,
    // item 4): the worker only ever releases its OWN token
    // (compare-exchange), so a finishing worker cannot clear
    // a successor's claim and let two workers emit in
    // parallel. Spawn failure emits immediately instead of
    // panicking.
    let state = app.state::<AppState>();
    state
        .notify_seq
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let token = next_owner_token(&state.notify_worker_next_token);
    if !claim_owner_slot(&state.notify_worker_owner, token) {
        return; // the running worker will see the new sequence
    }
    let worker_app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("meeqat-notify".into())
        .spawn(move || {
            struct WorkerGuard {
                app: tauri::AppHandle,
                token: u64,
            }
            impl Drop for WorkerGuard {
                fn drop(&mut self) {
                    release_owner_slot(
                        &self.app.state::<AppState>().notify_worker_owner,
                        self.token,
                    );
                }
            }
            let _guard = WorkerGuard {
                app: worker_app.clone(),
                token,
            };
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                loop {
                    // Wait for 250 ms of quiet.
                    loop {
                        let seq = worker_app
                            .state::<AppState>()
                            .notify_seq
                            .load(std::sync::atomic::Ordering::SeqCst);
                        std::thread::sleep(std::time::Duration::from_millis(250));
                        if worker_app
                            .state::<AppState>()
                            .notify_seq
                            .load(std::sync::atomic::Ordering::SeqCst)
                            == seq
                        {
                            break;
                        }
                    }
                    let emitted_seq = worker_app
                        .state::<AppState>()
                        .notify_seq
                        .load(std::sync::atomic::Ordering::SeqCst);
                    broadcast_settings_changed(&worker_app);
                    if worker_app
                        .state::<AppState>()
                        .notify_seq
                        .load(std::sync::atomic::Ordering::SeqCst)
                        != emitted_seq
                    {
                        // A save landed during the emit: loop
                        // and emit again, still the owner.
                        continue;
                    }
                    // Release ONLY our token, then re-check: a
                    // save landing after the release either
                    // claimed a fresh worker itself or is
                    // picked up by re-claiming here.
                    release_owner_slot(&worker_app.state::<AppState>().notify_worker_owner, token);
                    if worker_app
                        .state::<AppState>()
                        .notify_seq
                        .load(std::sync::atomic::Ordering::SeqCst)
                        == emitted_seq
                    {
                        break;
                    }
                    if !claim_owner_slot(&worker_app.state::<AppState>().notify_worker_owner, token)
                    {
                        break; // another worker took over
                    }
                }
            }));
            if outcome.is_err() {
                log_line!("[meeqat] notify worker panicked; emitting immediately");
                broadcast_settings_changed(&worker_app);
            }
        });
    if let Err(e) = spawned {
        release_owner_slot(&state.notify_worker_owner, token);
        log_line!("[meeqat] notify worker spawn failed ({e}); emitting immediately");
        broadcast_settings_changed(&app);
    }
}

/// Stop adhan playback from the settings window (playback lives in
/// the widget webview).
#[tauri::command]
fn stop_adhan(app: tauri::AppHandle) {
    let _ = app.emit("stop-adhan", ());
}

/// The single Tauri context for the whole binary.
///
/// `tauri::generate_context!()` must expand exactly ONCE: on macOS
/// each expansion embeds Info.plist under the fixed symbol
/// `_EMBED_INFO_PLIST`, so a second call site (the self-test asset
/// check had one) fails the macOS link with "symbol already
/// defined" while Windows/Linux link fine (Build #63, 23 Dec
/// 2026). Both the app builder and `--self-test` go through here.
pub(crate) fn app_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

pub fn run() {
    // Headless self-test (Ahmed 23 Dec 2026): no builder, no
    // windows, no network — see selftest.rs. Exit code is the
    // verdict; CI runs this on the built binary per platform.
    if std::env::args().any(|a| a == "--self-test") {
        std::process::exit(selftest::run_self_test());
    }
    let ui_test = selftest::ui_test_requested();
    let builder = tauri::Builder::default()
        // Geolocation permission (audit 10 + round 2 item 12):
        // ONLY the settings window (its "current location" button
        // is the sole caller; pages are bundled/local, strict CSP,
        // and the click is the consent gesture). The widget window
        // is denied outright; every other kind keeps the platform
        // default. macOS additionally needs
        // NSLocationWhenInUseUsageDescription in Info.plist (owned
        // elsewhere), and wry's macOS geolocation support is
        // limited, so success on Mac is not guaranteed.
        .on_permission_request(|webview, kind| match kind {
            tauri::webview::PermissionKind::Geolocation if webview.label() == "settings" => {
                tauri::webview::PermissionResponse::Allow
            }
            tauri::webview::PermissionKind::Geolocation => tauri::webview::PermissionResponse::Deny,
            _ => tauri::webview::PermissionResponse::Default,
        });
    // Second launch while running: show the widget (never hide it).
    // This is the regain-control path when the tray icon is hidden;
    // the saved tray preference is not touched. Skipped in
    // --ui-test: a second instance would exit 0 through this
    // plugin and fake a pass while the real app keeps running.
    let builder = if ui_test {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_window(app);
        }))
    };
    let builder = builder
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
                    if event.state != ShortcutState::Pressed {
                        return;
                    }
                    let settings = app.state::<AppState>().store.load_settings();
                    if validate_shortcut(&settings.shortcut_toggle)
                        .ok()
                        .flatten()
                        .as_ref()
                        == Some(shortcut)
                    {
                        toggle_window(app);
                    } else if validate_shortcut(&settings.shortcut_stop)
                        .ok()
                        .flatten()
                        .as_ref()
                        == Some(shortcut)
                    {
                        let _ = app.emit("stop-adhan", ());
                    }
                })
                .build(),
        )
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name("Meeqat")
                .build(),
        );
    // VISIBLE excluded for the same lockout reason as quit_app.
    // Skipped in --ui-test: it persists window state under the
    // real app config dir, which the isolated test must not touch.
    let builder = if ui_test {
        builder
    } else {
        builder.plugin(
            tauri_plugin_window_state::Builder::default()
                .with_filter(|label| label == "main")
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                .build(),
        )
    };
    builder
        .setup(move |app| {
            // Tray-only on macOS: no Dock icon / Cmd-Tab entry
            // (audit round 2, item 12). Failure is logged, never
            // fatal; the app still runs with a Dock icon.
            #[cfg(target_os = "macos")]
            if let Err(e) = app
                .handle()
                .set_activation_policy(tauri::ActivationPolicy::Accessory)
            {
                log_line!("[meeqat] macOS ActivationPolicy::Accessory failed: {e}");
            }
            // --ui-test runs against an isolated temp data dir:
            // the user's real settings/cache are never touched.
            let dir = if ui_test {
                selftest::ui_test_dir()
            } else {
                app.path().app_data_dir()?
            };
            std::fs::create_dir_all(&dir)?;
            app.manage(AppState {
                store: Store::new(dir.clone()),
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
                update_op: Mutex::new(UpdateOp::Idle),
                dedupe_lock: Mutex::new(()),
                dedupe_inflight: Mutex::new(std::collections::BTreeSet::new()),
                shell_apply_lock: Mutex::new(()),
                bg_retry_pending: Mutex::new(std::collections::BTreeMap::new()),
                bg_retry_live: std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0)),
                settings_opening_owner: std::sync::atomic::AtomicU64::new(0),
                settings_opening_next_token: std::sync::atomic::AtomicU64::new(0),
                bg_fetch_gate: Mutex::new(std::collections::BTreeMap::new()),
                settings_transfer: Mutex::new(None),
                shortcuts_lock: Mutex::new(()),
                import_applied_count: std::sync::atomic::AtomicU64::new(0),
                location_choice_count: std::sync::atomic::AtomicU64::new(0),
                pending_shortcut_error: Mutex::new(None),
                export_repaired: std::sync::atomic::AtomicBool::new(false),
                prayer_notification_error: Mutex::new(None),
                notify_worker_owner: std::sync::atomic::AtomicU64::new(0),
                notify_worker_next_token: std::sync::atomic::AtomicU64::new(0),
                ramadan_reminder_error: Mutex::new(None),
                notify_seq: std::sync::atomic::AtomicU64::new(0),
                quitting: std::sync::atomic::AtomicBool::new(false),
                widget_visible: Mutex::new(true),
                recreating_main_owner: std::sync::atomic::AtomicU64::new(0),
                recreating_next_token: std::sync::atomic::AtomicU64::new(0),
                recreate_attempts: std::sync::atomic::AtomicU32::new(0),
            });
            let handle = app.handle().clone();
            let settings = handle.state::<AppState>().store.load_settings();
            if ui_test {
                // No tray/autostart/shortcuts/pin/notification
                // setup: the driver opens Settings, clicks the
                // adhan checkbox through the real debounced save
                // path, verifies the write on disk, and exits
                // the process with the verdict (selftest.rs).
                selftest::spawn_ui_test(handle, dir);
                return Ok(());
            }
            if let Some(warning) = wayland_warning(&settings.language) {
                log_line!("[meeqat] {warning}");
            }

            if let Some(window) = app.get_webview_window("main") {
                // Sits on the desktop, below other windows. Tauri config
                // also sets alwaysOnBottom; this re-asserts at runtime.
                let _ = window.set_always_on_bottom(true);
                // Clamp a restored position so the grown 880x494 base
                // window (x saved scale) never starts off-screen.
                // Round 9, medium item 4: the same
                // minimized/sentinel guard clamp_widget_into_monitor
                // uses — a restored sentinel position must not
                // be clamped onto the primary monitor at
                // startup, losing the user's real position.
                let monitor = if desktop::window_minimized_or_sentinel(&window) {
                    None
                } else {
                    window
                        .current_monitor()
                        .ok()
                        .flatten()
                        .or_else(|| window.primary_monitor().ok().flatten())
                };
                if let (Some(monitor), Ok(pos), Ok(factor)) =
                    (monitor, window.outer_position(), window.scale_factor())
                {
                    // Clamp the DISPLAYED size so the window can
                    // never exceed the monitor (scale 2 = 1760x988
                    // on a small screen) — in memory only. The
                    // saved scale preference is NOT rewritten:
                    // one boot on a small screen must not erase
                    // the preferred size forever (audit 25).
                    // resize_widget re-clamps on every frontend
                    // resize, so the preference can stay larger.
                    let msize0 = monitor.size();
                    let max_scale = (msize0.width as f64 / (880.0 * factor))
                        .min(msize0.height as f64 / (494.0 * factor));
                    let scale = settings.scale.min(max_scale.max(0.35));
                    if scale < settings.scale {
                        let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(
                            (880.0 * scale).round(),
                            (494.0 * scale).round(),
                        )));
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
                register_notification_actions(&handle, &settings.language);
                let emit_handle = handle.clone();
                if let Err(e) = handle.notification().on_action(move |performed| {
                    let is_adhan = performed
                        .notification()
                        .map(|n| n.extra().get("kind").and_then(|v| v.as_str()) == Some("adhan"))
                        .unwrap_or(false);
                    if performed.action_id() == "stop-adhan"
                        || (performed.action_id() == "tap" && is_adhan)
                    {
                        let _ = emit_handle.emit("stop-adhan", ());
                    }
                }) {
                    log_line!("[meeqat] notification on_action failed: {e}");
                }
            }

            // Tray menu: show/hide, autostart + tray-icon toggles
            // with checkmarks reflecting real state, quit. Menu
            // CONSTRUCTION failure (Linux tray stacks especially)
            // must not abort startup any more than tray.build
            // failure does (audit round 2, item 14): degrade to no
            // tray, log it, and let apply_tray_visible below record
            // the visible error in shell state.
            let l = labels(&settings.language);
            type TrayMenuParts = (
                Menu<tauri::Wry>,
                MenuItem<tauri::Wry>,
                CheckMenuItem<tauri::Wry>,
                CheckMenuItem<tauri::Wry>,
                MenuItem<tauri::Wry>,
                MenuItem<tauri::Wry>,
                MenuItem<tauri::Wry>,
            );
            let menu_result = (|| -> Result<TrayMenuParts, String> {
                let toggle = MenuItem::with_id(app, "toggle", l[0], true, None::<&str>)
                    .map_err(|e| bounded_error_text(&e.to_string()))?;
                let autostart_item = CheckMenuItem::with_id(
                    app,
                    "autostart",
                    l[1],
                    true,
                    query_autostart_enabled(&handle).unwrap_or(settings.autostart),
                    None::<&str>,
                )
                .map_err(|e| bounded_error_text(&e.to_string()))?;
                let tray_item = CheckMenuItem::with_id(
                    app,
                    "tray_visible",
                    l[2],
                    true,
                    settings.tray_visible,
                    None::<&str>,
                )
                .map_err(|e| bounded_error_text(&e.to_string()))?;
                let stop_adhan = MenuItem::with_id(app, "stop_adhan", l[3], true, None::<&str>)
                    .map_err(|e| bounded_error_text(&e.to_string()))?;
                let quit = MenuItem::with_id(app, "quit", l[4], true, None::<&str>)
                    .map_err(|e| bounded_error_text(&e.to_string()))?;
                let settings_item = MenuItem::with_id(app, "settings", l[5], true, None::<&str>)
                    .map_err(|e| bounded_error_text(&e.to_string()))?;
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
                )
                .map_err(|e| bounded_error_text(&e.to_string()))?;
                Ok((
                    menu,
                    toggle,
                    autostart_item,
                    tray_item,
                    stop_adhan,
                    quit,
                    settings_item,
                ))
            })();
            match menu_result {
                Ok((menu, toggle, autostart_item, tray_item, stop_adhan, quit, settings_item)) => {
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
                            .unwrap_or_else(|poisoned| poisoned.into_inner()) =
                            Some(tray_item.clone());
                        *state
                            .toggle_item
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner()) =
                            Some(toggle.clone());
                        *state
                            .stop_item
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner()) =
                            Some(stop_adhan.clone());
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
                                // Tray toggles respect an
                                // in-flight import too
                                // (round 6, item 3): the
                                // import's post-apply steps
                                // own OS state until done;
                                // re-sync the checkmark to
                                // reality instead of applying.
                                if import_in_progress(&app.state::<AppState>()) {
                                    sync_tray_checks(app);
                                } else {
                                    let actual =
                                        query_autostart_enabled(app).unwrap_or_else(|_| {
                                            app.state::<AppState>()
                                                .store
                                                .load_settings()
                                                .autostart
                                        });
                                    let _ = apply_autostart(app, !actual);
                                }
                            }
                            "tray_visible" => {
                                if import_in_progress(&app.state::<AppState>()) {
                                    sync_tray_checks(app);
                                } else {
                                    let actual = shell_state(app).tray_visible;
                                    let _ = apply_tray_visible(app, !actual);
                                }
                            }
                            "stop_adhan" => {
                                let _ = app.emit("stop-adhan", ());
                            }
                            "settings" => {
                                let app = app.clone();
                                // Builder::spawn (round 6,
                                // item 9): spawn failure is
                                // logged, never a panic in
                                // the tray handler.
                                if let Err(e) = std::thread::Builder::new()
                                    .name("meeqat-open-settings".into())
                                    .spawn(move || open_settings_window(&app))
                                {
                                    log_line!(
                                        "[meeqat] settings window spawn failed ({e});                                          try the tray item again"
                                    );
                                }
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
                    // Tray build failure (e.g. Linux GNOME without
                    // AppIndicator/SNI) must not kill the whole app
                    // (audit 20): log, record, continue degraded.
                    match tray.build(app) {
                        Ok(tray) => {
                            let state = handle.state::<AppState>();
                            *state
                                .tray
                                .lock()
                                .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(tray);
                        }
                        Err(e) => {
                            log_line!("[meeqat] tray icon unavailable, continuing without it: {e}");
                            let state = handle.state::<AppState>();
                            *state
                                .tray_actual
                                .lock()
                                .unwrap_or_else(|poisoned| poisoned.into_inner()) = false;
                        }
                    }
                }
                Err(e) => {
                    log_line!("[meeqat] tray menu unavailable, continuing without tray: {e}");
                    let state = handle.state::<AppState>();
                    *state
                        .tray_actual
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner()) = false;
                    if let Err(save_err) = update_settings_guarded_internal(&state, |s| {
                        s.tray_error = Some(bounded_error_text(&format!(
                            "tray menu unavailable: {e}"
                        )));
                    }) {
                        log_save_failure("settings", &save_err);
                    }
                }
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
                log_line!(
                    "[meeqat] settings.json exists but is corrupt; \
                     skipping autostart auto-registration"
                );
                if let Some(path) = handle.state::<AppState>().store.quarantined_settings_path() {
                    log_line!("[meeqat] corrupt settings quarantined at {path:?}");
                }
            } else if settings.autostart {
                // Repair a stale-path entry (round 5, item 9):
                // existence alone used to count as enabled, so
                // a moved portable/AppImage copy never launched
                // again and was never rewritten. An explicit OS
                // opt-out (Task Manager / Hidden / Disabled) is
                // respected and never re-registered over.
                let entry = autostart_entry_state();
                let current_target = autostart_current_target().unwrap_or_default();
                match autostart_startup_action(
                    settings.autostart,
                    settings.autostart_registered,
                    &entry,
                    &current_target,
                    cfg!(any(windows, target_os = "macos")),
                ) {
                    AutostartStartupAction::Register => {
                        let _ = apply_autostart(&handle, true);
                    }
                    AutostartStartupAction::Repair => {
                        log_line!(
                            "[meeqat] autostart entry is stale, targetless or unreadable; rewriting it to the current executable"
                        );
                        let _ = apply_autostart(&handle, true);
                    }
                    AutostartStartupAction::RespectOsOptOut => {
                        log_line!(
                            "[meeqat] autostart disabled at OS level; respecting it"
                        );
                        if !settings.autostart_registered {
                            // Registration happened before; from
                            // now on the OS opt-out governs even
                            // if the entry is later deleted.
                            let state = handle.state::<AppState>();
                            if let Err(e) = update_settings_guarded_internal(&state, |s| {
                                s.autostart_registered = true
                            }) {
                                log_save_failure("settings", &e);
                            }
                        }
                        let _ = shell_state(&handle);
                    }
                    AutostartStartupAction::None => {
                        if autostart_has_stale_system_cell(
                            &entry,
                            &current_target,
                            cfg!(any(windows, target_os = "macos")),
                        ) {
                            log_line!(
                                "[meeqat] stale HKLM autostart entry remains beside the                                  current user entry; not rewriting every boot (removing it needs admin)"
                            );
                        }
                        let _ = shell_state(&handle);
                    }
                };
            } else if !settings.autostart {
                // is_enabled error = UNKNOWN, not disabled
                // (round 11, simple item 3): attempt the
                // plugin disable (which also removes the
                // XDG copy and records any failure) instead
                // of leaving a legacy entry launching
                // against the explicit preference.
                if autostart_startup_disable_needed(query_autostart_enabled(&handle).ok()) {
                    let _ = apply_autostart(&handle, false);
                } else if let Err(e) = sync_linux_xdg_autostart(false) {
                    // Round 10, medium item 5 (Linux): the
                    // plugin reads only the legacy
                    // ~/.config entry, so once that was
                    // deleted a failed XDG-copy removal was
                    // never retried — the XDG copy kept
                    // launching Meeqat at login against the
                    // explicit disable while the panel
                    // showed it off. With the preference
                    // off, the XDG copy removal is attempted
                    // at EVERY startup (no-op off Linux and
                    // when XDG is unset/legacy; an explicit
                    // OS opt-out entry is left untouched).
                    // A repeat failure is recorded, not
                    // silent.
                    log_line!(
                        "[meeqat] could not remove the XDG autostart copy at startup: {e}"
                    );
                    if settings.autostart_error.as_deref() != Some(e.as_str()) {
                        let state = handle.state::<AppState>();
                        if let Err(save_err) =
                            update_settings_guarded_internal(&state, |s| {
                                if !s.autostart {
                                    s.autostart_error = Some(e.clone());
                                }
                            })
                        {
                            log_save_failure("settings", &save_err);
                        }
                    }
                }
            }
            // Tray visibility preference (default visible). Failure is
            // recorded in settings and shown in the location panel.
            let _ = apply_tray_visible(&handle, settings.tray_visible);
            register_shortcuts(&handle, false);
            if let Some(name) = &settings.monitor_name {
                // Disconnected at boot: keep the saved name (the
                // monitor may return) but never fall back silently
                // to another monitor claiming success.
                if let Err(e) = move_to_monitor(&handle, name) {
                    log_line!("[meeqat] saved monitor unavailable at startup: {e}");
                }
            }
            // DESKTOP PIN (Windows): parent the widget into Explorer's
            // WorkerW so Show Desktop / swipe-down cannot hide it.
            // Must run after all setup positioning (child coordinates
            // become parent-relative). No-op off Windows; falls back
            // to always-on-bottom if WorkerW is unavailable. See
            // src/desktop.rs for risks.
            if let Some(window) = app.get_webview_window("main") {
                desktop::pin_widget_to_desktop(&window, pin_dead_callback(&handle));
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
                if let Some(main) = window.app_handle().get_webview_window("main") {
                    desktop::reassert_widget_styles(&main);
                }
                set_widget_visible(window.app_handle(), false);
            }
            // DPI / monitor-scale change: re-apply the saved scale
            // (clamped to the new monitor) and re-clamp position,
            // so the widget neither balloons nor strands off-screen
            // when dragged between differently-scaled monitors
            // (audit 25). Preference itself is untouched.
            WindowEvent::ScaleFactorChanged {
                scale_factor,
                new_inner_size,
                ..
            } if window.label() == "main" => {
                let app = window.app_handle();
                let scale = app.state::<AppState>().store.load_settings().scale;
                if let Some(main) = app.get_webview_window("main") {
                    // Respect the system-suggested rect as a cap
                    // (logical = physical / new factor).
                    let cap = if *scale_factor > 0.0 {
                        Some((
                            new_inner_size.width as f64 / scale_factor,
                            new_inner_size.height as f64 / scale_factor,
                        ))
                    } else {
                        None
                    };
                    apply_widget_scale_capped(&main, scale.clamp(0.35, 2.5), cap);
                }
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
            notify_update_available,
            set_tracking_prayer,
            set_tracking_enabled,
            reset_tracking,
            list_monitors,
            set_monitor,
            hide_widget,
            quit_widget,
            open_settings,
            resize_widget,
            notify_settings_changed,
            stop_adhan
        ])
        .build(app_context())
        .expect("error while building Meeqat")
        .run(|app_handle, event| {
            // macOS relaunch/Dock click while running arrives here,
            // not via single-instance: show the widget (tray-hidden
            // regain-control path). Variant exists on macOS only.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show_window(app_handle);
            }
            // Windows: Explorer restart destroys the pinned widget;
            // if that was the last window, Tauri would exit before
            // the watchdog can recreate it (audit 3). Prevent exit
            // unless the user explicitly quit / an update restart
            // is in progress. Windows-only so macOS Cmd+Q and
            // Linux session behaviour are unchanged.
            //
            // Session-end limit (round 12, verified against the
            // locked tao 0.38.0 source, windows/event_loop.rs):
            // tao does not process WM_QUERYENDSESSION at all,
            // and WM_ENDSESSION with wParam TRUE calls
            // std::process::exit(0) directly — bypassing this
            // prevent_exit, the RunEvent::Exit path, and every
            // cleanup/save hook. So on Windows logoff/shutdown
            // the app cannot veto the exit or persist state at
            // session end; whatever was already saved stands.
            // That path is device-unverified (no Windows session
            // end exercised on Ahmed's PC yet). Comment only:
            // no behaviour change is possible at this layer.
            #[cfg(windows)]
            if let tauri::RunEvent::ExitRequested { api, .. } = &event {
                let quitting = app_handle
                    .state::<AppState>()
                    .quitting
                    .load(std::sync::atomic::Ordering::SeqCst);
                if !quitting {
                    api.prevent_exit();
                }
            }
            #[cfg(not(any(target_os = "macos", windows)))]
            let _ = (app_handle, event);
            #[cfg(all(not(target_os = "macos"), windows))]
            let _ = event;
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Source-scan tests must not depend on the checkout's
    /// line endings: Windows CI checks out CRLF, so every
    /// include_str! source is normalized to LF before any
    /// pattern/segment scan (Build #56: 3 of 4 Windows test
    /// failures were exactly this).
    fn normalized_source(source: &str) -> String {
        source.replace("\r\n", "\n")
    }

    #[test]
    fn generate_context_expands_exactly_once() {
        // Build #63: a second generate_context!() in selftest.rs
        // linked fine on Windows/Linux but broke macOS, where each
        // expansion defines _EMBED_INFO_PLIST. Cross-clippy cannot
        // catch a duplicate-symbol LINK error (no linking, and the
        // macOS target here uses stub C), so pin the count in
        // source: exactly one expansion, inside app_context().
        let lib = normalized_source(include_str!("lib.rs"));
        let production = &lib[..lib.find("\nmod tests {").unwrap()];
        let selftest = normalized_source(include_str!("selftest.rs"));
        let expansions = |src: &str| {
            src.lines()
                .filter(|line| {
                    let line = line.trim_start();
                    !line.starts_with("//") && line.contains("generate_context!()")
                })
                .count()
        };
        let count = expansions(production) + expansions(&selftest);
        assert_eq!(count, 1, "generate_context! must expand exactly once");
        assert!(production.contains("pub(crate) fn app_context()"));
        assert!(selftest.contains("crate::app_context()"));
    }

    #[test]
    fn show_window_visible_widget_skips_flicker_sequence() {
        // Ahmed's device test (23 Dec 2026): second launch from
        // Start while the widget was visible flickered it in and
        // out — show_window ran unminimize/show/set_focus on an
        // already-visible pinned child and style repair fought
        // it. The visible-and-not-minimized guard must return
        // before any of those calls. Needs a live window to
        // exercise, so ordering in source is the pin.
        let src = normalized_source(include_str!("lib.rs"));
        let start = src.find("fn show_window(").unwrap();
        let segment = &src[start..(start + 4000).min(src.len())];
        let guard = segment.find("window.is_visible()").unwrap();
        let early_return = segment.find("return;").unwrap();
        let unminimize = segment.find("window.unminimize()").unwrap();
        let focus = segment.find("window.set_focus()").unwrap();
        assert!(guard < early_return, "visible guard returns early");
        assert!(early_return < unminimize, "guard before unminimize");
        assert!(early_return < focus, "guard before set_focus");
    }

    #[test]
    fn settings_size_never_panics_on_small_logical_screen() {
        // 1366x768 at 175% scaling ~= 780x439 logical: min > max used
        // to panic in f64::clamp (audit 2).
        let (w, h) = settings_window_size(780.0, 439.0);
        assert!(w <= 780.0 * 0.92 && w > 0.0);
        assert!(h <= 439.0 * 0.92 && h > 0.0);
        let (w, h) = settings_window_size(1920.0, 1080.0);
        assert_eq!((w, h), (1344.0, 777.6));
        let (w, h) = settings_window_size(0.0, 0.0);
        assert_eq!((w, h), (0.0, 0.0));
    }

    #[test]
    fn shortcut_disable_round_trips() {
        assert_eq!(decode_shortcut(""), "");
        assert_eq!(decode_shortcut(SHORTCUT_DISABLED), "");
        assert_eq!(encode_shortcut(""), SHORTCUT_DISABLED);
        assert_eq!(encode_shortcut("  "), SHORTCUT_DISABLED);
        assert_eq!(decode_shortcut(&encode_shortcut("")), "");
        assert_eq!(validate_shortcut("").unwrap(), None);
        assert_eq!(validate_shortcut(SHORTCUT_DISABLED).unwrap(), None);
    }

    #[test]
    fn dangerous_shortcuts_refused() {
        for accel in [
            "Ctrl+C",
            "Ctrl+V",
            "Ctrl+X",
            "Ctrl+Z",
            "Ctrl+A",
            "Ctrl+S",
            "ctrl+shift+v",
            "M",
            "Shift+M",
            "F5",
            "Alt+F4",
            "Alt+Tab",
            "Super+E",
            "Cmd+Q",
            // Parsed-form bypasses (item 10): KeyX spellings and
            // CmdOrCtrl must be caught on mods/Code, not text.
            "Ctrl+KeyC",
            "Control+KeyV",
            "Ctrl+KeyX",
            "CmdOrCtrl+C",
            "CmdOrCtrl+KeyV",
            "Ctrl+W",
            "Ctrl+KeyT",
            "Ctrl+Q",
            "Ctrl+N",
            "Ctrl+F",
            "Ctrl+R",
            "Ctrl+P",
            "Ctrl+Shift+T",
            "CmdOrCtrl+W",
        ] {
            assert!(validate_shortcut(accel).is_err(), "{accel} must be refused");
        }
        for accel in [
            "Ctrl+Alt+M",
            "Ctrl+Alt+S",
            "Alt+Shift+M",
            "Ctrl+Shift+M",
            "Ctrl+Alt+C",
            "CmdOrCtrl+Alt+M",
        ] {
            assert!(
                validate_shortcut(accel).unwrap().is_some(),
                "{accel} must pass"
            );
        }
    }

    #[test]
    fn duplicate_shortcuts_refused() {
        assert!(validate_shortcut_pair("Ctrl+Alt+M", "Ctrl+Alt+M").is_err());
        assert!(validate_shortcut_pair("Ctrl+Alt+M", "ctrl+alt+m").is_err());
        assert!(validate_shortcut_pair("Ctrl+Alt+M", "").is_ok());
        assert!(validate_shortcut_pair("", "").is_ok());
        assert!(validate_shortcut_pair("Ctrl+Alt+M", "Ctrl+Alt+S").is_ok());
    }

    #[test]
    fn notification_bodies_all_six_languages() {
        for lang in ["ar", "en", "ur", "id", "tr", "fr"] {
            let name = prayer_name("maghrib", lang).unwrap();
            assert!(!reminder_body(lang, name).is_empty(), "{lang}");
            assert!(!iftar_body(lang).is_empty(), "{lang}");
            assert!(
                prayer_notification_body(lang, name, true).contains(name),
                "{lang}"
            );
            assert!(!labels(lang)[3].is_empty(), "{lang} stop label");
        }
        // Non-Arabic languages must not fall back to the Arabic body.
        assert_ne!(
            reminder_body("fr", "Maghrib"),
            reminder_body("ar", "Maghrib")
        );
        assert_ne!(iftar_body("tr"), iftar_body("ar"));
        assert_ne!(
            prayer_notification_body("id", "Magrib", true),
            prayer_notification_body("ar", "Magrib", true)
        );
    }

    #[test]
    fn civil_year_month_known_dates() {
        assert_eq!(civil_year_month(0), (1970, 1));
        // 2026-12-23 UTC = 20810 days after epoch.
        assert_eq!(civil_year_month(20_810), (2026, 12));
        // 2027-01-01
        assert_eq!(civil_year_month(20_819), (2027, 1));
    }

    #[test]
    fn import_summary_names_guarded_fields() {
        let imported = Settings {
            autostart: true,
            shortcut_toggle: encode_shortcut(""),
            shortcut_stop: "Ctrl+Alt+S".into(),
            ..Settings::default()
        };
        let summary = import_summary("en", &imported, None, &[]);
        assert!(summary.contains("Start with system: on"));
        assert!(summary.contains("Show/hide shortcut: disabled"));
        assert!(summary.contains("Ctrl+Alt+S"));
        assert!(summary.contains("unchanged (not in backup)"));
    }

    #[test]
    fn cmd_or_ctrl_c_refused_for_the_real_reason() {
        // Not "needs a modifier": CmdOrCtrl IS the modifier, and
        // copy must not be hijacked (item 10).
        let err = validate_shortcut("CmdOrCtrl+C").unwrap_err();
        assert!(err.contains("essential"), "{err}");
        assert!(!err.contains("needs Ctrl"), "{err}");
        let err = validate_shortcut("Ctrl+KeyC").unwrap_err();
        assert!(err.contains("essential"), "{err}");
    }

    #[test]
    fn bg_fetch_gate_is_per_key_not_single_slot() {
        let mut gate = std::collections::BTreeMap::new();
        let now = std::time::Instant::now();
        assert_eq!(claim_bg_fetch_in(&mut gate, "a", now, 1), Some(1));
        assert_eq!(claim_bg_fetch_in(&mut gate, "b", now, 2), Some(2));
        // Alternating identities does not cancel a's cooldown.
        assert_eq!(claim_bg_fetch_in(&mut gate, "a", now, 3), None);
        assert_eq!(claim_bg_fetch_in(&mut gate, "b", now, 4), None);
        // After the window both may claim again.
        let later = now + BG_FETCH_MIN_INTERVAL + std::time::Duration::from_secs(1);
        assert_eq!(claim_bg_fetch_in(&mut gate, "a", later, 5), Some(5));
        assert_eq!(partial_retry_delay(0), std::time::Duration::from_secs(60));
        assert!(partial_retry_delay(3) > partial_retry_delay(0));
        assert!(partial_retry_delay(99) <= BG_FETCH_MIN_INTERVAL);
    }

    #[test]
    fn provisional_timezone_never_invents_or_reuses_old_zone() {
        assert_eq!(
            provisional_timezone(Some("Africa/Cairo")).unwrap(),
            "Africa/Cairo"
        );
        assert_eq!(
            provisional_timezone(Some("  Europe/London ")).unwrap(),
            "Europe/London"
        );
        assert_eq!(
            provisional_timezone(Some("Cairo!!")).unwrap_err(),
            "invalid_timezone"
        );
        // Missing: device-derived or explicit error, never a
        // silently assumed zone.
        match provisional_timezone(None) {
            Ok(tz) => assert!(cache::valid_timezone(&tz), "{tz}"),
            Err(e) => assert_eq!(e, "timezone_required"),
        }
    }

    #[test]
    fn offline_saved_location_payload_is_honest() {
        let saved =
            SavedLocation::from_coords(30.4668, 31.1848, "Africa/Cairo".into(), true).unwrap();
        let payload = saved_location_payload(&saved, &Settings::default(), 7);
        assert_eq!(payload.source, "offline");
        assert_eq!(payload.timezone, "Africa/Cairo");
        assert_eq!(payload.latitude, Some(30.4668));
        assert_eq!(payload.longitude, Some(31.1848));
        assert!(payload.days.is_empty());
        assert_eq!(payload.method, 5); // Egypt via provisional zone
        let confirmed =
            SavedLocation::from_coords(30.4668, 31.1848, "Africa/Cairo".into(), false).unwrap();
        assert_eq!(
            saved_location_payload(&confirmed, &Settings::default(), 8).source,
            "local"
        );
    }

    #[test]
    fn import_cap_covers_full_tracking_export() {
        let mut settings = Settings::default();
        for i in 0..cache::MAX_TRACKING_DAYS {
            // Distinct valid-ish keys; size is what matters here.
            let key = format!(
                "{:04}-{:02}-{:02}",
                2020 + i / 336,
                i / 28 % 12 + 1,
                i % 28 + 1
            );
            settings.tracking.insert(
                key,
                TrackingDay {
                    fajr: true,
                    dhuhr: true,
                    asr: true,
                    maghrib: true,
                    isha: true,
                },
            );
        }
        let backup = cache::make_backup(&settings);
        assert!(
            backup.len() as u64 <= MAX_IMPORT_BYTES,
            "full export {} bytes exceeds import cap {MAX_IMPORT_BYTES}",
            backup.len()
        );
    }

    #[test]
    fn import_summary_names_tracking_adhan_offsets_method_theme_monitor_dedupe() {
        let mut imported = Settings {
            tracking_enabled: true,
            calc_method: Some(4),
            theme: "light".into(),
            monitor_name: Some("Display 2".into()),
            reminder_last: Some("2026-12-23:fajr".into()),
            ..Settings::default()
        };
        imported.offsets.fajr = -5;
        imported.tracking.insert(
            "2026-12-23".into(),
            TrackingDay {
                fajr: true,
                ..TrackingDay::default()
            },
        );
        let summary = import_summary("en", &imported, None, &[]);
        for needle in [
            "Tracking record",
            "1 days",
            "Adhan:",
            "Minute offsets: fajr -5",
            "Calculation method: 4",
            "Theme: light",
            "Pinned monitor: Display 2",
            "Dedupe keys",
            // Round 11, simple item 2: current markers are
            // kept; the backup's values are not promised.
            "your current values are kept",
        ] {
            assert!(
                summary.contains(needle),
                "missing {needle:?} in:\n{summary}"
            );
        }
        assert!(
            !summary.contains("2026-12-23:fajr"),
            "imported dedupe value must not be promised:\n{summary}"
        );
    }

    #[test]
    fn wayland_detection_and_monitor_names() {
        assert!(is_wayland_session(Some("wayland"), None));
        assert!(is_wayland_session(Some("Wayland"), None));
        assert!(is_wayland_session(None, Some("wayland-1")));
        assert!(!is_wayland_session(Some("x11"), None));
        assert!(!is_wayland_session(None, Some("  ")));
        let names = monitor_display_names(
            &[None, None, Some("DELL".into()), Some("DELL".into())],
            "en",
        );
        assert_eq!(names, ["Display 1", "Display 2", "DELL", "DELL (2)"]);
        let names = monitor_display_names(&[None], "ar");
        assert_eq!(names, ["شاشة 1"]);
    }

    #[test]
    fn widget_fit_preserves_aspect_and_version_format() {
        let (w, h) = fit_widget_size(1.0, 440.0, 10_000.0);
        assert_eq!((w, h), (440.0, 247.0));
        let (w, h) = fit_widget_size(2.0, 10_000.0, 494.0);
        assert_eq!((w, h), (880.0, 494.0));
        assert!(valid_update_version("1.2.3"));
        // Round 6: no v prefix, no leading zeros.
        assert!(!valid_update_version("v0.1.0-beta.1"));
        assert!(!valid_update_version("01.2.3"));
        assert!(!valid_update_version("1.02.3"));
        assert!(valid_update_version("0.1.0-beta.1"));
        assert!(!valid_update_version("1.2"));
        assert!(!valid_update_version("hello world"));
        assert!(!valid_update_version("1.2.3; rm"));
        assert!(!valid_update_version(""));
    }

    #[test]
    fn bg_gate_deadline_release_works_on_fresh_boot() {
        // Round 3 item 7: releasing for retry stores a deadline
        // (now + delay), never backdates a timestamp — on a
        // freshly booted machine the old checked_sub failed and
        // the key stayed poisoned for the full window.
        let mut gate = std::collections::BTreeMap::new();
        let now = std::time::Instant::now();
        assert_eq!(claim_bg_fetch_in(&mut gate, "k", now, 11), Some(11));
        assert_eq!(claim_bg_fetch_in(&mut gate, "k", now, 12), None);
        // Save rejected / fetch failed: retry in 60 s.
        assert!(release_bg_fetch_in(
            &mut gate,
            "k",
            now,
            BG_FETCH_RETRY_AFTER,
            11
        ));
        assert_eq!(
            claim_bg_fetch_in(&mut gate, "k", now + std::time::Duration::from_secs(59), 13),
            None
        );
        assert_eq!(
            claim_bg_fetch_in(&mut gate, "k", now + std::time::Duration::from_secs(60), 14),
            Some(14)
        );
        // Immediate release (superseded) frees the key at once.
        assert!(release_bg_fetch_in(
            &mut gate,
            "k",
            now,
            std::time::Duration::ZERO,
            14
        ));
        assert_eq!(claim_bg_fetch_in(&mut gate, "k", now, 15), Some(15));
        // Retry month rollover: never fetch an old month again.
        assert_eq!(retry_year_month((2026, 12), (2027, 1)), (2027, 1));
        assert_eq!(retry_year_month((2027, 1), (2026, 12)), (2027, 1));
        assert_eq!(retry_year_month((2026, 12), (2026, 12)), (2026, 12));
    }

    #[test]
    fn fetch_hint_picks_method_first_time_no_double_fetch() {
        // Round 3 item 5: with a saved/cache hint the FIRST
        // fetch already uses the implied method; the corrective
        // refetch only fires when the returned timezone still
        // disagrees, and never for a manual method. Round 4
        // item 6: a CITY searched with a wrong country also
        // gets the corrective refetch (its real timezone wins).
        let settings = Settings::default(); // auto method
        let coords = Location::Coords {
            latitude: 24.7136,
            longitude: 46.6753,
        };
        assert_eq!(
            fetch_start_method(&settings, &coords, Some("saudi arabia"), None),
            4
        );
        assert_eq!(
            fetch_start_method(&settings, &coords, None, Some("Asia/Riyadh")),
            4
        );
        // No hint: provisional default, corrective refetch owed.
        let start = fetch_start_method(&settings, &coords, None, None);
        assert_eq!(
            corrective_refetch_method(&settings, &coords, start, "Asia/Riyadh"),
            Some(4)
        );
        // Hint was right: no second fetch.
        assert_eq!(
            corrective_refetch_method(&settings, &coords, 4, "Asia/Riyadh"),
            None
        );
        let manual = Settings {
            calc_method: Some(3),
            ..Settings::default()
        };
        assert_eq!(
            corrective_refetch_method(&manual, &coords, 3, "Asia/Riyadh"),
            None
        );
        assert_eq!(
            corrective_refetch_method(&settings, &default_location(), 5, "Asia/Riyadh"),
            Some(4)
        );
    }

    #[test]
    fn state_payload_carries_location_kind() {
        // Round 3 item 12 (Rust side).
        let saved =
            SavedLocation::from_coords(30.4668, 31.1848, "Africa/Cairo".into(), true).unwrap();
        let payload = saved_location_payload(&saved, &Settings::default(), 9);
        assert_eq!(payload.location_kind, "coords");
        let value = serde_json::to_value(&payload).unwrap();
        assert_eq!(value["location_kind"], "coords");
        assert_eq!(location_kind(&default_location()), "city");
    }

    #[test]
    fn backup_saved_location_wrong_type_is_explicit_error() {
        // Round 3 item 8.
        assert_eq!(validate_backup_saved_location(None).unwrap(), None);
        assert_eq!(
            validate_backup_saved_location(Some(&serde_json::Value::Null)).unwrap(),
            None
        );
        let good = serde_json::json!({
            "name": "موقعي الحالي",
            "location": {"kind": "coords", "latitude": 30.4668, "longitude": 31.1848},
            "latitude": 30.4668, "longitude": 31.1848,
            "timezone": "Africa/Cairo", "timezone_provisional": true
        });
        assert!(validate_backup_saved_location(Some(&good))
            .unwrap()
            .is_some());
        for bad in [
            serde_json::json!("coords please"),
            serde_json::json!({"location": {"kind": "coords", "latitude": 30.0, "longitude": 31.0},
                               "latitude": "30.0", "longitude": 31.0,
                               "timezone": "Africa/Cairo"}),
            serde_json::json!({"location": {"kind": "coords", "latitude": 30.0, "longitude": 31.0},
                               "latitude": 30.0, "longitude": 31.0,
                               "timezone": "Africa/Cairo", "timezone_provisional": "yes"}),
            serde_json::json!({"location": {"kind": "coords", "latitude": 30.0, "longitude": 31.0},
                               "longitude": 31.0, "timezone": "Africa/Cairo"}),
            // Identity/engine coordinate mismatch.
            serde_json::json!({"location": {"kind": "coords", "latitude": 30.0, "longitude": 31.0},
                               "latitude": 40.0, "longitude": 31.0,
                               "timezone": "Africa/Cairo"}),
        ] {
            assert_eq!(
                validate_backup_saved_location(Some(&bad)).unwrap_err(),
                "invalid_backup_saved_location",
                "{bad}"
            );
        }
    }

    #[test]
    fn backup_placeholder_saved_city_heals_not_refuses() {
        // Older backup: saved city with Aladhan's
        // placeholder pair. The import must not refuse
        // whole; the fake pair drops to identity-only,
        // city + timezone kept, and the heal is flagged
        // for the summary note. Other corruption in the
        // same record still refuses whole.
        let poisoned = serde_json::json!({
            "name": "Alexandria، Egypt",
            "location": {"kind": "city", "city": "Alexandria", "country": "Egypt"},
            "latitude": 8.8888888, "longitude": 7.7777777,
            "timezone": "Africa/Cairo", "timezone_provisional": false,
            "country": "Egypt"
        });
        let (saved, healed) = validate_backup_saved_location_noted(Some(&poisoned)).unwrap();
        assert!(healed);
        let saved = saved.unwrap();
        assert_eq!(saved.latitude, None);
        assert_eq!(saved.longitude, None);
        assert_eq!(saved.location.label(), "Alexandria، Egypt");
        assert_eq!(saved.timezone, "Africa/Cairo");
        // Summary names the heal in every language.
        for lang in cache::LANGUAGES {
            assert!(!import_placeholder_note(lang).is_empty(), "{lang}");
            assert!(!import_offline_identity_note(lang).is_empty(), "{lang}");
        }
        let summary = import_summary(
            "en",
            &Settings {
                saved_location: Some(saved.clone()),
                ..Settings::default()
            },
            Some(&saved.location),
            &[import_placeholder_note("en").to_string()],
        );
        assert!(summary.contains("placeholder"), "{summary}");
        assert!(!summary.contains("8.8889"), "{summary}");
        // Identity-only shape imports as-is, no heal flag.
        let identity_only = serde_json::json!({
            "name": "Alexandria، Egypt",
            "location": {"kind": "city", "city": "Alexandria", "country": "Egypt"},
            "latitude": null, "longitude": null,
            "timezone": "Africa/Cairo"
        });
        let (saved, healed) = validate_backup_saved_location_noted(Some(&identity_only)).unwrap();
        assert!(!healed);
        assert_eq!(saved.unwrap().latitude, None);
        // Placeholder + other corruption: still explicit
        // refusal (garbage timezone, wrong-typed half,
        // confirmed wrong-country zone).
        for bad in [
            serde_json::json!({
                "location": {"kind": "city", "city": "Alexandria", "country": "Egypt"},
                "latitude": 8.8888888, "longitude": 7.7777777,
                "timezone": "Not/AZone"
            }),
            serde_json::json!({
                "location": {"kind": "city", "city": "Alexandria", "country": "Egypt"},
                "latitude": "8.8888888", "longitude": 7.7777777,
                "timezone": "Africa/Cairo"
            }),
            serde_json::json!({
                "location": {"kind": "city", "city": "Benha", "country": "Egypt"},
                "latitude": 8.8888888, "longitude": 7.7777777,
                "timezone": "Asia/Riyadh", "timezone_provisional": false,
                "country": "Egypt"
            }),
        ] {
            assert_eq!(
                validate_backup_saved_location(Some(&bad)).unwrap_err(),
                "invalid_backup_saved_location",
                "{bad}"
            );
        }
        // Coords identity at the placeholder point is a
        // real fix: kept whole, no heal.
        let fix = serde_json::json!({
            "name": "موقعي الحالي",
            "location": {"kind": "coords", "latitude": 8.8888888, "longitude": 7.7777777},
            "latitude": 8.8888888, "longitude": 7.7777777,
            "timezone": "Africa/Lagos", "timezone_provisional": true
        });
        let (saved, healed) = validate_backup_saved_location_noted(Some(&fix)).unwrap();
        assert!(!healed);
        assert_eq!(saved.unwrap().latitude, Some(8.8888888));
    }

    #[test]
    fn city_sync_saves_durable_identity_without_coords() {
        // Ordinary city sync (cache carries no coords):
        // apply_sync_result must persist the identity, not
        // clear saved_location — cache expiry/loss then
        // keeps the city instead of reverting to Benha.
        let dir = std::env::temp_dir().join(format!("meeqat-city-identity-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        let alex = Location::City {
            city: "Alexandria".into(),
            country: "Egypt".into(),
        };
        let mut fresh = test_cache(alex.clone());
        fresh.latitude = None;
        fresh.longitude = None;
        let generation = claim_generation_locked(&state);
        assert_eq!(
            apply_sync_result(&state, generation, &fresh),
            SyncApply::Applied
        );
        let saved = state.store.load_saved_location().unwrap();
        assert_eq!(saved.location, alex);
        assert_eq!(saved.latitude, None);
        assert_eq!(saved.timezone, fresh.timezone);
        assert!(!saved.timezone_provisional);
        // Payload for the identity-only place: label +
        // timezone, no invented coordinates.
        let payload = saved_location_payload(&saved, &Settings::default(), 3);
        assert_eq!(payload.location_label, "Alexandria، Egypt");
        assert_eq!(payload.latitude, None);
        assert_eq!(payload.location_kind, "city");
        let _ = std::fs::remove_dir_all(&dir);

        // Legacy cache-only city (no saved place at all):
        // a background confirm CREATES the durable
        // identity instead of leaving it cache-only.
        let dir = std::env::temp_dir().join(format!("meeqat-city-confirm-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        assert!(state.store.load_saved_location().is_none());
        let mut fresh = test_cache(alex.clone());
        fresh.latitude = None;
        fresh.longitude = None;
        let generation = claim_generation_locked(&state);
        assert_eq!(confirm_saved_location(&state, generation, &fresh), Ok(true));
        let saved = state.store.load_saved_location().unwrap();
        assert_eq!(saved.location, alex);
        assert_eq!(saved.latitude, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round33_backup_saved_location_confirmed_zone_country_mismatch() {
        // Round 33, simple item 5: a city identity
        // confirmed in another known country's zone is
        // dropped on ordinary load, but strict backup
        // validation used to accept it, the authoritative
        // override resurrected it, and the offline
        // provisional flip applied that zone/method. The
        // strict check now refuses it with the explicit
        // import error; provisional (device guess) and
        // unverifiable records import as before.
        let city_backup =
            |city: &str, country: &str, lat: f64, lng: f64, timezone: &str, provisional: bool| {
                serde_json::json!({
                    "name": format!("{city}, {country}"),
                    "location": {"kind": "city", "city": city, "country": country},
                    "latitude": lat,
                    "longitude": lng,
                    "timezone": timezone,
                    "timezone_provisional": provisional,
                    "country": country,
                })
            };
        // Benha at its own coordinates, confirmed Riyadh:
        // explicit refusal, in both identity spellings.
        for (city, country) in [("Benha", "Egypt"), ("بنها", "مصر")] {
            let bad = city_backup(city, country, 30.4668, 31.1848, "Asia/Riyadh", false);
            assert_eq!(
                validate_backup_saved_location(Some(&bad)).unwrap_err(),
                "invalid_backup_saved_location",
                "{city}/{country} confirmed Asia/Riyadh"
            );
        }
        // The round-6 example: Alexandria, United States
        // confirmed in Africa/Cairo.
        let bad = city_backup(
            "Alexandria",
            "United States",
            31.2001,
            29.9187,
            "Africa/Cairo",
            false,
        );
        assert_eq!(
            validate_backup_saved_location(Some(&bad)).unwrap_err(),
            "invalid_backup_saved_location"
        );
        // Same Benha/Riyadh record flagged provisional is
        // a legitimate device guess and imports.
        let provisional = city_backup("Benha", "Egypt", 30.4668, 31.1848, "Asia/Riyadh", true);
        let saved = validate_backup_saved_location(Some(&provisional))
            .unwrap()
            .expect("provisional imports");
        assert!(saved.timezone_provisional);
        assert_eq!(saved.timezone, "Asia/Riyadh");
        // Benha in its own confirmed zone imports.
        let good = city_backup("Benha", "Egypt", 30.4668, 31.1848, "Africa/Cairo", false);
        assert!(validate_backup_saved_location(Some(&good))
            .unwrap()
            .is_some());
        // Unverifiable combinations are unchanged: Egypt
        // beside Europe/Berlin and an unknown identity
        // country beside a known zone both import.
        for raw in [
            city_backup("Benha", "Egypt", 30.4668, 31.1848, "Europe/Berlin", false),
            city_backup(
                "Springfield",
                "Atlantis",
                39.0,
                -89.0,
                "Africa/Cairo",
                false,
            ),
        ] {
            assert!(
                validate_backup_saved_location(Some(&raw))
                    .unwrap()
                    .is_some(),
                "{raw}"
            );
        }
        // The provisional flip itself refuses to launder a
        // confirmed mismatch, whatever its provenance
        // (planted struct literal here; strict validation
        // above is the explicit-error gate in real
        // imports), while a record already provisional in
        // the backup still applies offline.
        let planted = SavedLocation {
            name: "بنها، مصر".into(),
            location: Location::City {
                city: "بنها".into(),
                country: "مصر".into(),
            },
            latitude: Some(30.4668),
            longitude: Some(31.1848),
            timezone: "Asia/Riyadh".into(),
            timezone_provisional: false,
            country: Some("مصر".into()),
        };
        assert!(import_provisional_saved(Some(&planted), &planted.location).is_none());
        let mut guessed = planted.clone();
        guessed.timezone_provisional = true;
        let applied = import_provisional_saved(Some(&guessed), &guessed.location)
            .expect("provisional guess applies offline");
        assert!(applied.timezone_provisional);
        assert_eq!(applied.timezone, "Asia/Riyadh");
    }

    #[test]
    fn import_offline_provisional_and_summary_coordinates() {
        // Round 3 item 8: complete saved_location applies
        // provisionally offline; the summary shows coordinates.
        let saved =
            SavedLocation::from_coords(30.4668, 31.1848, "Africa/Cairo".into(), false).unwrap();
        let provisional = import_provisional_saved(Some(&saved), &saved.location).unwrap();
        assert!(provisional.timezone_provisional);
        assert_eq!(provisional.latitude, Some(30.4668));
        // A saved place for somewhere else is not applied.
        assert!(import_provisional_saved(Some(&saved), &default_location()).is_none());
        assert!(import_provisional_saved(None, &saved.location).is_none());
        // Round 20, simple item 8 (lighter import shard): a
        // hand-made envelope location padded with spaces /
        // NBSP is the same identity as the normalized
        // saved_location, so the provisional still applies.
        let city_saved = SavedLocation::new(
            "بنها، مصر".into(),
            default_location(),
            Some(30.4668),
            Some(31.1848),
            "Africa/Cairo".into(),
            false,
            Some("Egypt".into()),
        )
        .unwrap();
        for padded in [" Benha ", "\u{00A0}Benha\u{00A0}"] {
            let envelope_location = Location::City {
                city: padded.into(),
                country: " Egypt ".into(),
            };
            let provisional =
                import_provisional_saved(Some(&city_saved), &envelope_location).unwrap();
            assert!(provisional.timezone_provisional, "{padded:?}");
            assert_eq!(provisional.latitude, Some(30.4668));
        }

        let imported = Settings {
            saved_location: Some(saved.clone()),
            ..Settings::default()
        };
        let summary = import_summary("en", &imported, Some(&saved.location), &[]);
        assert!(summary.contains("30.4668, 31.1848"), "{summary}");
        assert!(summary.contains("Africa/Cairo"), "{summary}");
        let line = import_location_line("en", Some(&default_location()), None);
        assert!(!line.contains('('), "{line}");
    }

    #[test]
    fn stored_invalid_shortcut_does_not_block_feature_section() {
        // Round 3 item 14.
        // Stored toggle is invalid (hand-edited); submitted
        // unchanged -> kept + error reported, rest may save.
        let (toggle, stop, error) =
            resolve_feature_shortcuts("Ctrl+C", "Ctrl+Alt+S", "Ctrl+C", "Ctrl+Alt+S").unwrap();
        assert_eq!(toggle, "Ctrl+C");
        assert_eq!(stop, "Ctrl+Alt+S");
        assert!(error.unwrap().contains("dangerous_shortcut"));
        // Other side changed validly while the invalid side is
        // untouched: still saves.
        let (_, stop, error) =
            resolve_feature_shortcuts("Ctrl+C", "Ctrl+Alt+S", "Ctrl+C", "Ctrl+Alt+K").unwrap();
        assert_eq!(stop, "Ctrl+Alt+K");
        assert!(error.is_some());
        // A NEW invalid shortcut is refused outright.
        assert!(
            resolve_feature_shortcuts("Ctrl+Alt+M", "Ctrl+Alt+S", "Ctrl+V", "Ctrl+Alt+S").is_err()
        );
        // Duplicate introduced by the change is refused; a
        // stored duplicate submitted unchanged is kept+reported.
        assert!(
            resolve_feature_shortcuts("Ctrl+Alt+M", "Ctrl+Alt+S", "Ctrl+Alt+M", "Ctrl+Alt+M")
                .is_err()
        );
        let (_, _, error) =
            resolve_feature_shortcuts("Ctrl+Alt+M", "Ctrl+Alt+M", "Ctrl+Alt+M", "Ctrl+Alt+M")
                .unwrap();
        assert!(error.unwrap().contains("duplicate_shortcut"));
        // Valid pair: no error.
        let (_, _, error) =
            resolve_feature_shortcuts("Ctrl+C", "Ctrl+Alt+S", "Ctrl+Alt+M", "Ctrl+Alt+S").unwrap();
        assert_eq!(error, None);
    }

    #[test]
    fn os_desktop_shortcuts_refused() {
        for accel in [
            "Cmd+Alt+Escape",
            "Super+Alt+Esc",
            "Ctrl+Super+D",
            "Ctrl+Super+F",
            "Ctrl+Super+ArrowLeft",
            "Ctrl+Super+ArrowRight",
        ] {
            assert!(validate_shortcut(accel).is_err(), "{accel} must be refused");
        }
        assert!(validate_shortcut("Ctrl+Alt+M").unwrap().is_some());
    }

    #[test]
    fn export_write_is_atomic_and_private() {
        let dir = std::env::temp_dir().join(format!("meeqat-export-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("meeqat-settings.json");
        std::fs::write(&path, "old backup").unwrap();
        export_write_atomic(&path, b"{\"new\":true}").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"new\":true}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        // No temp litter left behind.
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn test_state(dir: std::path::PathBuf) -> AppState {
        AppState {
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
            update_op: Mutex::new(UpdateOp::Idle),
            dedupe_lock: Mutex::new(()),
            dedupe_inflight: Mutex::new(std::collections::BTreeSet::new()),
            shell_apply_lock: Mutex::new(()),
            bg_retry_pending: Mutex::new(std::collections::BTreeMap::new()),
            bg_retry_live: std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            settings_opening_owner: std::sync::atomic::AtomicU64::new(0),
            settings_opening_next_token: std::sync::atomic::AtomicU64::new(0),
            bg_fetch_gate: Mutex::new(std::collections::BTreeMap::new()),
            settings_transfer: Mutex::new(None),
            shortcuts_lock: Mutex::new(()),
            import_applied_count: std::sync::atomic::AtomicU64::new(0),
            location_choice_count: std::sync::atomic::AtomicU64::new(0),
            pending_shortcut_error: Mutex::new(None),
            export_repaired: std::sync::atomic::AtomicBool::new(false),
            prayer_notification_error: Mutex::new(None),
            notify_worker_owner: std::sync::atomic::AtomicU64::new(0),
            notify_worker_next_token: std::sync::atomic::AtomicU64::new(0),
            ramadan_reminder_error: Mutex::new(None),
            notify_seq: std::sync::atomic::AtomicU64::new(0),
            quitting: std::sync::atomic::AtomicBool::new(false),
            widget_visible: Mutex::new(true),
            recreating_main_owner: std::sync::atomic::AtomicU64::new(0),
            recreating_next_token: std::sync::atomic::AtomicU64::new(0),
            recreate_attempts: std::sync::atomic::AtomicU32::new(0),
        }
    }

    fn test_cache(location: Location) -> Cache {
        Cache {
            location,
            method: 5,
            school: 0,
            country: Some("Egypt".into()),
            timezone: "Africa/Cairo".into(),
            latitude: Some(30.4668),
            longitude: Some(31.1848),
            // Round 6 cache contract: a complete cache is two
            // contiguous full months and fetched_at lands
            // inside their span (2026-12-23T00:00Z here).
            fetched_at_unix: 1_797_984_000,
            days: [(2026, 12, 31), (2027, 1, 31)]
                .into_iter()
                .flat_map(|(year, month, last)| {
                    (1..=last).map(move |day| {
                        (
                            format!("{year}-{month:02}-{day:02}"),
                            cache::DayTimes {
                                fajr: "05:15".into(),
                                sunrise: "06:48".into(),
                                dhuhr: "11:54".into(),
                                asr: "14:41".into(),
                                maghrib: "16:59".into(),
                                isha: "18:23".into(),
                            },
                        )
                    })
                })
                .collect(),
            partial_error: None,
        }
    }

    #[test]
    fn guarded_saves_distinguish_superseded_and_never_overwrite_newer() {
        // Round 3 item 6: cache + saved_location saves are
        // generation-guarded; an older confirm cannot overwrite
        // a newer saved place.
        let dir = std::env::temp_dir().join(format!("meeqat-guard-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());

        let old_generation = claim_generation_locked(&state);
        let new_generation = claim_generation_locked(&state);
        assert_eq!(
            save_cache_guarded(&state, old_generation, &test_cache(default_location())),
            GuardedSave::Superseded
        );
        assert!(state.store.load_cache().is_none());
        assert_eq!(
            save_cache_guarded(&state, new_generation, &test_cache(default_location())),
            GuardedSave::Saved
        );

        let newer =
            SavedLocation::from_coords(24.7136, 46.6753, "Asia/Riyadh".into(), true).unwrap();
        assert_eq!(
            save_saved_location_guarded(&state, old_generation, Some(newer.clone())),
            Err("superseded".to_string())
        );
        save_saved_location_guarded(&state, new_generation, Some(newer.clone())).unwrap();
        // Older confirm (Benha cache, old generation): skipped,
        // newer saved place survives.
        assert_eq!(
            confirm_saved_location(&state, old_generation, &test_cache(default_location())),
            Ok(false)
        );
        assert_eq!(state.store.load_saved_location(), Some(newer));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn bg_fetch_key_distinguishes_method_and_school() {
        let loc = default_location();
        let a = Settings::default();
        let mut b = a.clone();
        b.calc_method = Some(4);
        assert_ne!(
            bg_fetch_key(&loc, &a, 2026, 12),
            bg_fetch_key(&loc, &b, 2026, 12)
        );
        let mut c = a.clone();
        c.asr_school = 1;
        assert_ne!(
            bg_fetch_key(&loc, &a, 2026, 12),
            bg_fetch_key(&loc, &c, 2026, 12)
        );
        assert_eq!(
            bg_fetch_key(&loc, &a, 2026, 12),
            bg_fetch_key(&loc, &a, 2026, 12)
        );
    }

    #[test]
    fn shortcut_validation_mirrors_js_round4() {
        // Round 4, item 5: the three combos JS refused and Rust
        // accepted (incl. from a shared backup) are refused.
        for accel in [
            "Ctrl+Shift+Escape",
            "Control+Shift+Escape",
            "ctrl+shift+escape",
            "Ctrl+Alt+Delete",
            "Control+Alt+Delete",
            "Ctrl+O",
            "Ctrl+KeyO",
            "Ctrl+Shift+O",
            "Super+O",
            "CmdOrCtrl+O",
        ] {
            assert!(validate_shortcut(accel).is_err(), "{accel} must be refused");
        }
        // Exactly as JS: adding Alt rescues Ctrl+O, and the two
        // OS combos are refused only in their exact form.
        for accel in ["Ctrl+Alt+O", "Ctrl+Alt+Shift+Delete", "Ctrl+Alt+M"] {
            assert!(
                validate_shortcut(accel).unwrap().is_some(),
                "{accel} must pass (JS mirror)"
            );
        }
        // Backup neutralization disables them, named in notes.
        let mut imported = Settings {
            shortcut_toggle: "Ctrl+Shift+Escape".into(),
            shortcut_stop: "Ctrl+O".into(),
            ..Settings::default()
        };
        let notes = neutralize_imported_shortcuts(&mut imported, "en");
        assert_eq!(imported.shortcut_toggle, SHORTCUT_DISABLED);
        assert_eq!(imported.shortcut_stop, SHORTCUT_DISABLED);
        assert_eq!(notes.len(), 2);
        let mut imported = Settings {
            shortcut_toggle: "Ctrl+Alt+Delete".into(),
            shortcut_stop: "Ctrl+Alt+S".into(),
            ..Settings::default()
        };
        neutralize_imported_shortcuts(&mut imported, "en");
        assert_eq!(imported.shortcut_toggle, SHORTCUT_DISABLED);
        assert_eq!(imported.shortcut_stop, "Ctrl+Alt+S");
    }

    #[test]
    fn wrong_saved_country_corrected_from_timezone_no_double_fetch() {
        // Round 4, item 6: backup country "egypt" + Riyadh
        // coordinates/timezone must start (and stay) at method
        // 4, with the country corrected, not refetch 5 -> 4
        // on every refresh forever.
        let settings = Settings::default();
        let coords = Location::Coords {
            latitude: 24.7136,
            longitude: 46.6753,
        };
        assert_eq!(
            effective_method(&settings, &coords, Some("egypt"), Some("Asia/Riyadh")),
            4
        );
        assert_eq!(
            fetch_start_method(&settings, &coords, Some("egypt"), Some("Asia/Riyadh")),
            4
        );
        let city = Location::City {
            city: "Riyadh".into(),
            country: "Egypt".into(),
        };
        assert_eq!(
            effective_method(&settings, &city, Some("egypt"), Some("Asia/Riyadh")),
            4
        );
        assert_eq!(
            corrected_country(Some("egypt"), Some("Asia/Riyadh")).as_deref(),
            Some("saudi arabia")
        );
        // Fetched cache country is stamped from its timezone,
        // never copied from the wrong hint.
        let mut fresh = test_cache(coords.clone());
        fresh.timezone = "Asia/Riyadh".into();
        fresh.country = Some("Egypt".into());
        apply_fetched_country(&mut fresh, Some("egypt"));
        assert_eq!(fresh.country.as_deref(), Some("saudi arabia"));
        // Known-method zone with no single country: a
        // contradicting country is cleared, not persisted.
        fresh.timezone = "America/New_York".into();
        fresh.country = Some("Egypt".into());
        apply_fetched_country(&mut fresh, Some("egypt"));
        assert_eq!(fresh.country, None);
        // Unknown zone: country still drives the method.
        assert_eq!(
            effective_method(&settings, &coords, Some("egypt"), Some("Europe/Berlin")),
            5
        );
        assert_eq!(
            corrected_country(Some("egypt"), Some("Europe/Berlin")).as_deref(),
            Some("egypt")
        );
    }

    #[test]
    fn bg_retry_waiter_is_bounded_and_never_silently_dropped() {
        // Round 4, item 4: one waiter per identity, stale
        // generation replaced, hard cap on identities.
        let mut pending = std::collections::BTreeMap::new();
        let fire = std::time::Instant::now();
        assert!(claim_bg_retry_wait_in(&mut pending, "a", 1, fire));
        assert!(!claim_bg_retry_wait_in(&mut pending, "a", 1, fire));
        assert!(claim_bg_retry_wait_in(&mut pending, "a", 2, fire));
        assert_eq!(pending.get("a"), Some(&(2, fire, None)));
        for i in 0..BG_RETRY_MAX_WAITERS {
            claim_bg_retry_wait_in(&mut pending, &format!("k{i}"), 1, fire);
        }
        assert_eq!(pending.len(), BG_RETRY_MAX_WAITERS);
        assert!(!claim_bg_retry_wait_in(&mut pending, "overflow", 1, fire));
        // Wake-up decisions: fire only generation-current and
        // gate-free; wait bounded chunks while contended; give
        // up on stale generation or past the total bound.
        let zero = std::time::Duration::ZERO;
        assert_eq!(bg_retry_step(true, None, zero), BgRetryStep::Fire);
        assert_eq!(
            bg_retry_step(true, Some(std::time::Duration::from_secs(600)), zero),
            // Round 14: contention waits chunk at 5 s, not
            // 60 s, so a superseded waiter exits promptly.
            BgRetryStep::Wait(std::time::Duration::from_secs(5))
        );
        assert_eq!(bg_retry_step(false, None, zero), BgRetryStep::GiveUp);
        assert_eq!(
            bg_retry_step(true, None, BG_RETRY_MAX_WAIT),
            BgRetryStep::GiveUp
        );
    }

    #[test]
    fn import_summary_sanitizes_imported_text() {
        // Round 4, item 10: newline/bidi injection from a
        // shared backup cannot fake a summary line.
        assert_eq!(sanitize_import_text("x\n• مزيف\u{202e}y"), "x • مزيف y");
        assert_eq!(sanitize_import_text("a\u{2066}b\u{2069}c\rd"), "a b c d");
        let imported = Settings {
            muezzin: "x\n• الموقع: بنها".into(),
            monitor_name: Some("شاشة\u{202e}1\n• مزيف".into()),
            reminder_last: Some("2026-12-23:fajr\n• مزيف".into()),
            adhan_last: Some("a\u{2067}b".into()),
            saved_location: Some(SavedLocation {
                name: "مكان\n• مزيف".into(),
                location: Location::City {
                    city: "Riyadh\n• مزيف".into(),
                    country: "Saudi\u{202e} Arabia".into(),
                },
                latitude: Some(24.7136),
                longitude: Some(46.6753),
                timezone: "Asia/Riyadh\n• مزيف".into(),
                timezone_provisional: false,
                country: Some("egypt".into()),
            }),
            ..Settings::default()
        };
        let location = imported.saved_location.as_ref().unwrap().location.clone();
        let summary = import_summary(
            "ar",
            &imported,
            Some(&location),
            &["note\n• مزيف\u{202e}".to_string()],
        );
        let clean = import_summary("ar", &Settings::default(), None, &["note".to_string()]);
        assert_eq!(summary.lines().count(), clean.lines().count());
        assert!(!summary.lines().any(|line| line == "• الموقع: بنها"));
        assert!(!summary.lines().any(|line| line == "• مزيف"));
        assert!(summary.chars().all(|c| c == '\n'
            || (!c.is_control()
                && !matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))));
    }

    #[test]
    fn import_never_overwrites_concurrent_settings_change() {
        // Round 4, item 11: fingerprint checked at apply,
        // inside the settings lock; partial named explicitly.
        let dir = std::env::temp_dir().join(format!("meeqat-import-guard-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        let snapshot = settings_fingerprint(&state.store.load_settings());
        // Volatile system fields do not change the fingerprint.
        let mut volatile = state.store.load_settings();
        volatile.adhan_last = Some("2026-12-23:fajr".into());
        volatile.shortcut_error = Some("x".into());
        assert_eq!(settings_fingerprint(&volatile), snapshot);
        // User change during the fetch: import aborts, the
        // concurrent change survives, nothing is applied.
        state.store.update_settings(|s| s.offsets.fajr = 7).unwrap();
        let imported = Settings {
            language: "en".into(),
            ..Settings::default()
        };
        let generation = claim_generation_locked(&state);
        assert_eq!(
            apply_import(&state, generation, &snapshot, &imported, false, &None, None),
            ImportApply::SettingsChanged
        );
        let after = state.store.load_settings();
        assert_eq!(after.offsets.fajr, 7);
        assert_ne!(after.language, "en");
        // No concurrent change: applies. Cache save failure
        // after settings is a NAMED partial, settings applied.
        let snapshot = settings_fingerprint(&state.store.load_settings());
        let mut bad_cache = test_cache(default_location());
        bad_cache.days.clear(); // save_cache rejects it
        let outcome = apply_import(
            &state,
            generation,
            &snapshot,
            &imported,
            false,
            &None,
            Some(&bad_cache),
        );
        assert!(
            matches!(outcome, ImportApply::CacheSaveFailedPartial(_)),
            "{outcome:?}"
        );
        assert_eq!(state.store.load_settings().language, "en");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn export_refuses_corrupt_settings_file() {
        // Round 4, item 12.
        let dir =
            std::env::temp_dir().join(format!("meeqat-export-corrupt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        assert!(ensure_exportable_settings(&state, Some(&dir)).is_ok()); // missing = first run
        std::fs::write(dir.join("settings.json"), "{not json").unwrap();
        let err = ensure_exportable_settings(&state, Some(&dir)).unwrap_err();
        assert!(err.starts_with("settings_file_corrupt"), "{err}");
        // Round 5, simple item: a successful import repairs
        // the settings, so export unblocks in the same session
        // once the file on disk is valid again...
        state
            .export_repaired
            .store(true, std::sync::atomic::Ordering::SeqCst);
        // ...but not while the file is still corrupt.
        assert!(ensure_exportable_settings(&state, Some(&dir)).is_err());
        // Round 6, item 12: only a schema-valid Settings
        // file counts as repaired; {"x":1} does not.
        std::fs::write(dir.join("settings.json"), r#"{"x":1}"#).unwrap();
        assert!(ensure_exportable_settings(&state, Some(&dir)).is_err());
        std::fs::write(
            dir.join("settings.json"),
            serde_json::to_string(&Settings::default()).unwrap(),
        )
        .unwrap();
        assert!(ensure_exportable_settings(&state, Some(&dir)).is_ok());
        // A later external corruption re-blocks it.
        std::fs::write(dir.join("settings.json"), "{corrupt again").unwrap();
        assert!(ensure_exportable_settings(&state, Some(&dir)).is_err());
        // Pure decision table.
        assert!(!export_blocked_by_corruption(false, false, None));
        assert!(export_blocked_by_corruption(true, false, Some(true)));
        assert!(export_blocked_by_corruption(true, true, None));
        assert!(export_blocked_by_corruption(true, true, Some(false)));
        assert!(!export_blocked_by_corruption(true, true, Some(true)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn update_check_install_race_and_failed_check_clears_pending() {
        // Round 4: exactly one racer wins. Round 6, item 8:
        // a FAILED re-check keeps the pending update; only a
        // successful empty check clears it.
        let mut op = UpdateOp::Idle;
        assert!(claim_update_op(&mut op, UpdateOp::Checking).is_ok());
        assert_eq!(
            claim_update_op(&mut op, UpdateOp::Installing),
            Err("update_checking".to_string())
        );
        op = UpdateOp::Idle;
        assert!(claim_update_op(&mut op, UpdateOp::Installing).is_ok());
        assert_eq!(
            claim_update_op(&mut op, UpdateOp::Checking),
            Err("update_installing".to_string())
        );
        let mut pending = Some(1);
        assert_eq!(
            apply_update_check(&mut pending, Err("offline".to_string())),
            Err("offline".to_string())
        );
        assert_eq!(pending, Some(1));
        assert_eq!(apply_update_check(&mut pending, Ok(Some(2))), Ok(true));
        assert_eq!(pending, Some(2));
        assert_eq!(apply_update_check::<i32>(&mut pending, Ok(None)), Ok(false));
        assert_eq!(pending, None);
    }

    #[test]
    fn adhan_dedupe_claim_is_atomic() {
        // Round 4, simple item: concurrent claims, one winner.
        let dir = std::env::temp_dir().join(format!("meeqat-dedupe-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        let wins = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| {
                    if claim_adhan_dedupe(&state, "fajr", "2026-12-23") == Ok("claimed".to_string())
                    {
                        wins.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    }
                });
            }
        });
        assert_eq!(wins.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert_eq!(
            claim_adhan_dedupe(&state, "fajr", "2026-12-23"),
            Ok("already".to_string())
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sync_choice_survives_cache_save_failure() {
        // Round 4, simple item: saved choice first, so a cache
        // failure cannot resurrect the old saved place.
        let dir = std::env::temp_dir().join(format!("meeqat-sync-choice-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        let old =
            SavedLocation::from_coords(30.4668, 31.1848, "Africa/Cairo".into(), false).unwrap();
        state.store.save_saved_location(Some(old)).unwrap();
        let coords = Location::Coords {
            latitude: 24.7136,
            longitude: 46.6753,
        };
        let mut fresh = test_cache(coords.clone());
        fresh.timezone = "Asia/Riyadh".into();
        fresh.country = Some("saudi arabia".into());
        fresh.latitude = Some(24.7136);
        fresh.longitude = Some(46.6753);
        fresh.days.clear(); // cache save will fail
        let generation = claim_generation_locked(&state);
        assert!(matches!(
            apply_sync_result(&state, generation, &fresh),
            SyncApply::CacheFailed(_)
        ));
        let saved = state.store.load_saved_location().unwrap();
        assert_eq!(saved.location, coords);
        assert_eq!(saved.timezone, "Asia/Riyadh");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn retry_month_uses_location_timezone_offset() {
        // Round 4, simple item. 2027-01-01T00:00Z = day 20819.
        let jan1_utc = 20_819 * 86_400;
        // 2026-12-31 23:30 UTC is already January in Cairo (+2).
        assert_eq!(year_month_at_offset(jan1_utc - 1_800, 120), (2027, 1));
        assert_eq!(year_month_at_offset(jan1_utc - 1_800, 0), (2026, 12));
        // 2027-01-01 00:30 UTC is still December in New York (-5).
        assert_eq!(year_month_at_offset(jan1_utc + 1_800, -300), (2026, 12));
        assert_eq!(timezone_standard_offset_minutes("Asia/Riyadh"), Some(180));
        assert_eq!(timezone_standard_offset_minutes("Nowhere/Zone"), None);
    }

    #[test]
    fn payload_generation_stamped_at_creation_and_monotonic() {
        // Round 5, item 3 + round 6, item 2: the stamp is
        // bound to the snapshot inside cache_lock, and a
        // payload built after a settings change reflects
        // the NEW scale/high-lat, never the fetch-start ones.
        let dir = std::env::temp_dir().join(format!("meeqat-gen-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        let saved =
            SavedLocation::from_coords(30.4668, 31.1848, "Africa/Cairo".into(), true).unwrap();
        let (settings1, stamp1) = snapshot_settings(&state);
        let first = saved_location_payload(&saved, &settings1, stamp1);
        // User changes scale + high-lat while a fetch that
        // started from settings1 is still in flight.
        update_settings_guarded(&state, |s| {
            s.scale = 1.7;
            s.high_lat_rule = "seventh".into();
        })
        .unwrap();
        // Round 7, item 2: payload_snapshot verifies the
        // STORED cache is this fetch, so save it first.
        let fetched = test_cache(default_location());
        assert_eq!(save_cache_guarded(&state, 0, &fetched), GuardedSave::Saved);
        let second = payload_snapshot(&state, 0, &fetched, "live").unwrap();
        assert!(second.generation > first.generation);
        assert_eq!(second.scale, 1.7);
        assert_eq!(second.high_lat_rule, "seventh");
        save_saved_location_guarded(&state, 0, Some(saved.clone())).unwrap();
        let third = saved_location_snapshot(&state, &saved).unwrap();
        assert!(third.generation > second.generation);
        assert_eq!(third.scale, 1.7);
        let value = serde_json::to_value(&second).unwrap();
        assert_eq!(value["generation"], second.generation);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tracking_per_prayer_marks_from_stale_windows_both_survive() {
        // Round 7, item 1: two windows mark different
        // prayers from stale copies; per-prayer merge keeps
        // both. Unmarking works; a mark after the other
        // window disabled tracking is refused without
        // re-enabling or writing; reset never changes
        // tracking_enabled.
        let dir = std::env::temp_dir().join(format!("meeqat-tracking-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        // Disabled by default: a mark is refused, no write.
        assert_eq!(
            set_tracking_prayer_in(&state, "2026-12-23", "fajr", true, 0).unwrap_err(),
            "tracking_disabled"
        );
        assert!(!dir.join("settings.json").exists());
        set_tracking_enabled_in(&state, true, 0).unwrap();
        // Window A marks Fajr; window B, still holding the
        // empty day, marks Dhuhr. Both survive.
        set_tracking_prayer_in(&state, "2026-12-23", "fajr", true, 0).unwrap();
        set_tracking_prayer_in(&state, "2026-12-23", "dhuhr", true, 0).unwrap();
        let day = state.store.load_settings().tracking["2026-12-23"];
        assert!(day.fajr && day.dhuhr && !day.asr && !day.maghrib && !day.isha);
        // Unmarking one prayer leaves the other.
        set_tracking_prayer_in(&state, "2026-12-23", "fajr", false, 0).unwrap();
        let day = state.store.load_settings().tracking["2026-12-23"];
        assert!(!day.fajr && day.dhuhr);
        // Validation: bad date / non-prayer refused.
        assert_eq!(
            set_tracking_prayer_in(&state, "2026-02-31", "fajr", true, 0).unwrap_err(),
            "invalid_date"
        );
        assert_eq!(
            set_tracking_prayer_in(&state, "2026-12-23", "sunrise", true, 0).unwrap_err(),
            "invalid_prayer"
        );
        // The other window disables tracking: the next mark
        // is refused, does not re-enable, and writes nothing.
        set_tracking_enabled_in(&state, false, 0).unwrap();
        let before = std::fs::read(dir.join("settings.json")).unwrap();
        assert_eq!(
            set_tracking_prayer_in(&state, "2026-12-23", "asr", true, 0).unwrap_err(),
            "tracking_disabled"
        );
        assert_eq!(std::fs::read(dir.join("settings.json")).unwrap(), before);
        let settings = state.store.load_settings();
        assert!(!settings.tracking_enabled);
        assert!(settings.tracking["2026-12-23"].dhuhr);
        assert!(!settings.tracking["2026-12-23"].asr);
        // Reset clears the record only, never the toggle —
        // in either toggle state.
        reset_tracking_in(&state, 0).unwrap();
        let settings = state.store.load_settings();
        assert!(settings.tracking.is_empty());
        assert!(!settings.tracking_enabled);
        set_tracking_enabled_in(&state, true, 0).unwrap();
        set_tracking_prayer_in(&state, "2026-12-23", "isha", true, 0).unwrap();
        reset_tracking_in(&state, 0).unwrap();
        let settings = state.store.load_settings();
        assert!(settings.tracking.is_empty());
        assert!(settings.tracking_enabled);
        // Toggling off/on never clears the record.
        set_tracking_prayer_in(&state, "2026-12-23", "maghrib", true, 0).unwrap();
        set_tracking_enabled_in(&state, false, 0).unwrap();
        set_tracking_enabled_in(&state, true, 0).unwrap();
        assert!(state.store.load_settings().tracking["2026-12-23"].maghrib);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn payload_snapshot_refuses_to_stamp_superseded_cache() {
        // Round 7, item 2: fetch A saves, explicit change B
        // saves after it; A's payload must be superseded,
        // never stamped with the newest generation.
        let dir = std::env::temp_dir().join(format!("meeqat-payload-super-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        let cache_a = test_cache(default_location());
        assert_eq!(save_cache_guarded(&state, 0, &cache_a), GuardedSave::Saved);
        assert!(payload_snapshot(&state, 0, &cache_a, "live").is_some());
        // B: a different place entirely.
        let mut cache_b = test_cache(Location::City {
            city: "Riyadh".into(),
            country: "Saudi Arabia".into(),
        });
        cache_b.timezone = "Asia/Riyadh".into();
        cache_b.country = Some("saudi arabia".into());
        cache_b.method = 4;
        cache_b.latitude = Some(24.7136);
        cache_b.longitude = Some(46.6753);
        assert_eq!(save_cache_guarded(&state, 0, &cache_b), GuardedSave::Saved);
        assert!(payload_snapshot(&state, 0, &cache_a, "live").is_none());
        let payload_b = payload_snapshot(&state, 0, &cache_b, "live").unwrap();
        assert!(payload_b.location_label.contains("Riyadh"));
        // Same identity but an older fetch is also superseded.
        let mut cache_b_old = cache_b.clone();
        cache_b_old.fetched_at_unix -= 7200;
        assert!(payload_snapshot(&state, 0, &cache_b_old, "live").is_none());
        // Saved-location payloads verify the same way.
        let saved_a =
            SavedLocation::from_coords(30.4668, 31.1848, "Africa/Cairo".into(), true).unwrap();
        let saved_b =
            SavedLocation::from_coords(24.7136, 46.6753, "Asia/Riyadh".into(), true).unwrap();
        save_saved_location_guarded(&state, 0, Some(saved_a.clone())).unwrap();
        assert!(saved_location_snapshot(&state, &saved_a).is_some());
        save_saved_location_guarded(&state, 0, Some(saved_b.clone())).unwrap();
        assert!(saved_location_snapshot(&state, &saved_a).is_none());
        assert!(saved_location_snapshot(&state, &saved_b).is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn payload_snapshot_refuses_when_newer_choice_saved_without_cache() {
        // Round 8, important item 1: fetch A saves its cache,
        // then a newer explicit choice B is SAVED with no
        // matching cache yet (offline coords; stored cache
        // still A). A's delayed payload_snapshot must refuse
        // the stamp even though the stored cache still IS A —
        // identity match alone stamped A newest over B.
        let dir = std::env::temp_dir().join(format!("meeqat-payload-gen-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        let generation_a = claim_generation_locked(&state);
        let cache_a = test_cache(default_location());
        assert_eq!(
            save_cache_guarded(&state, generation_a, &cache_a),
            GuardedSave::Saved
        );
        // Current generation: stamps fine.
        assert!(payload_snapshot(&state, generation_a, &cache_a, "live").is_some());
        // Newer choice B saved offline, no cache B yet.
        let generation_b = claim_generation_locked(&state);
        let saved_b =
            SavedLocation::from_coords(24.7136, 46.6753, "Asia/Riyadh".into(), true).unwrap();
        save_saved_location_guarded(&state, generation_b, Some(saved_b)).unwrap();
        assert_eq!(
            state.store.load_cache().unwrap().location,
            cache_a.location,
            "stored cache is still A: identity alone would stamp it"
        );
        assert!(
            payload_snapshot(&state, generation_a, &cache_a, "live").is_none(),
            "superseded generation must not stamp the old cache newest"
        );
        // School/method shape: choice saved + generation
        // claimed before its refetch lands; the old-identity
        // fetch arriving late is likewise refused.
        let generation_c = claim_generation_locked(&state);
        update_settings_guarded(&state, |s| s.asr_school = 1).unwrap();
        assert!(payload_snapshot(&state, generation_b, &cache_a, "live").is_none());
        // Round 9, medium item 2 (this assertion previously
        // pinned the WRONG behaviour): even the CURRENT
        // generation must not stamp the old-school cache
        // after the new school was saved — that is the
        // save-before-claim gap, and the stamp would label
        // school-0 days as school 1.
        assert!(payload_snapshot(&state, generation_c, &cache_a, "live").is_none());
        // Method shape: an explicit method the complete
        // cache was not computed with is likewise refused.
        update_settings_guarded(&state, |s| {
            s.asr_school = 0;
            s.calc_method = Some(4);
        })
        .unwrap();
        assert!(payload_snapshot(&state, generation_c, &cache_a, "live").is_none());
        // Identity matching current settings again: the
        // current generation stamps (import/refetch path).
        update_settings_guarded(&state, |s| s.calc_method = None).unwrap();
        assert!(payload_snapshot(&state, generation_c, &cache_a, "live").is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn shell_effects_refused_while_import_holds_slot() {
        // Round 8, medium item 2 (pure decision): a user
        // autostart/tray effect is refused while an import
        // holds the slot; the import's own post-apply step
        // is allowed; no import, no refusal.
        assert_eq!(shell_apply_refusal(false, true), Some("import_in_progress"));
        assert_eq!(shell_apply_refusal(true, true), None);
        assert_eq!(shell_apply_refusal(false, false), None);
        assert_eq!(shell_apply_refusal(true, false), None);
    }

    #[test]
    fn retry_fire_identity_recomputed_at_fire_time() {
        // Round 8, simple item 8: month rollover and a
        // method/school change during the wait both change
        // the gate key the waiter claims, to exactly the key
        // a load_state for the fired identity would claim.
        let loc = default_location();
        let settings = Settings::default();
        let ((year, month), key) = retry_fire_identity(&loc, &settings, (2026, 12), (2027, 1));
        assert_eq!((year, month), (2027, 1));
        assert_eq!(key, bg_fetch_key(&loc, &settings, 2027, 1));
        assert_ne!(key, bg_fetch_key(&loc, &settings, 2026, 12));
        // Same month: schedule identity is kept.
        let ((year, month), key) = retry_fire_identity(&loc, &settings, (2026, 12), (2026, 12));
        assert_eq!((year, month), (2026, 12));
        assert_eq!(key, bg_fetch_key(&loc, &settings, 2026, 12));
        // Method/school changed during the wait: new key.
        let mut changed = settings.clone();
        changed.calc_method = Some(4);
        changed.asr_school = 1;
        let (_, changed_key) = retry_fire_identity(&loc, &changed, (2026, 12), (2026, 12));
        assert_eq!(changed_key, bg_fetch_key(&loc, &changed, 2026, 12));
        assert_ne!(changed_key, key);
    }

    #[test]
    fn round8_side_effect_and_shell_contracts() {
        // Source contracts for the round-8 races that need a
        // live AppHandle/window to exercise directly (same
        // style as settings_changed_broadcasts... above):
        // ordering inside each function is the fix.
        let src = normalized_source(include_str!("lib.rs"));
        let segment = |name: &str| {
            let start = src
                .find(&format!("fn {name}("))
                .unwrap_or_else(|| panic!("{name}"));
            let mut end = (start + 14000).min(src.len());
            while !src.is_char_boundary(end) {
                end -= 1;
            }
            &src[start..end]
        };
        let before = |seg: &str, first: &str, second: &str, what: &str| {
            let a = seg.find(first).unwrap_or_else(|| panic!("{what}: {first}"));
            let b = seg
                .find(second)
                .unwrap_or_else(|| panic!("{what}: {second}"));
            assert!(a < b, "{what}: {first} must precede {second}");
        };
        // Medium 2: autostart/tray re-check the import slot
        // inside shell_apply_lock BEFORE the OS effect.
        before(
            segment("apply_autostart_locked"),
            "shell_apply_refusal",
            "manager.enable()",
            "autostart import re-check",
        );
        before(
            segment("apply_tray_visible_locked"),
            "shell_apply_refusal",
            "tray.set_visible",
            "tray import re-check",
        );
        // Medium 2: monitor move+save and visual resize are
        // serialized with apply_import under cache_lock, with
        // the import check before the effect.
        before(
            segment("set_monitor"),
            "cache_lock",
            "move_to_monitor",
            "monitor cache_lock",
        );
        before(
            segment("set_monitor"),
            "ensure_not_importing",
            "move_to_monitor",
            "monitor import check",
        );
        before(
            segment("resize_widget"),
            "cache_lock",
            "resize_widget_inner(app.clone(), scale)",
            "resize cache_lock",
        );
        // Medium 4: clamp shares the minimized/sentinel guard
        // before it can rescue a sentinel onto the primary.
        before(
            segment("clamp_widget_into_monitor"),
            "window_minimized_or_sentinel",
            "monitor_for_widget(window)",
            "clamp guard",
        );
        // Simple 5: shell reads serialize with applies; the
        // locked variant is what apply paths use (no
        // re-entrant deadlock through the wrapper).
        before(
            segment("shell_state"),
            "shell_apply_lock",
            "shell_state_locked(app)",
            "shell read serialization",
        );
        assert!(segment("apply_autostart_locked").contains("shell_state_locked(app)"));
        assert!(segment("apply_tray_visible_locked").contains("shell_state_locked(app)"));
        assert!(segment("apply_autostart_locked").contains("sync_tray_checks_locked(app)"));
        // Simple 7: save failure returns Err; export repair
        // is marked only after a successful apply.
        assert!(segment("apply_autostart_locked").contains("Err(e) => Err(e)"));
        assert!(segment("apply_tray_visible_locked").contains("Err(e) => Err(e)"));
        before(
            segment("set_autostart"),
            "apply_autostart_counted(&app, enabled, Some(expected_import_count))?",
            "mark_export_repaired(&app",
            "autostart mark after success",
        );
        before(
            segment("set_tray_visible"),
            "apply_tray_visible_counted(&app, visible, Some(expected_import_count))?",
            "mark_export_repaired(&app",
            "tray mark after success",
        );
        // Simple 8: the waiter claims the recomputed fire
        // key, never the schedule-time key.
        assert!(segment("schedule_bg_retry").contains("claim_bg_fetch(&state, &fire_key)"));
        assert!(segment("schedule_bg_retry").contains("retry_fire_identity"));
    }

    #[test]
    fn command_acl_matches_frontend_usage_per_window() {
        // Round 8, CI simple item 1 + round 9, simple item 9:
        // the contract is read from the ACTUAL sources, not a
        // hand-kept list — generate_handler! in this file,
        // the AppManifest commands in build.rs, both
        // capability files (windows + core/plugin permissions
        // included), and the frontends' real invoke forms.
        // handler == manifest == union of grants, each window
        // grants exactly what its frontend invokes.
        let lib_rs = normalized_source(include_str!("lib.rs"));
        let handler_start = lib_rs
            .find("tauri::generate_handler![")
            .expect("generate_handler! present");
        let handler_end = lib_rs[handler_start..]
            .find(']')
            .map(|i| handler_start + i)
            .expect("generate_handler! closes");
        let handler: std::collections::BTreeSet<String> = lib_rs[handler_start..handler_end]
            .lines()
            .map(|line| line.trim().trim_end_matches(','))
            .filter(|line| {
                !line.is_empty()
                    && line
                        .chars()
                        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
            })
            .map(str::to_string)
            .collect();
        assert!(!handler.is_empty());

        let build_rs = normalized_source(include_str!("../build.rs"));
        let manifest_start = build_rs
            .find(".commands(&[")
            .expect("AppManifest commands present");
        let manifest_end = build_rs[manifest_start..]
            .find("])")
            .map(|i| manifest_start + i)
            .expect("AppManifest commands close");
        let manifest: std::collections::BTreeSet<String> = build_rs[manifest_start..manifest_end]
            .split('"')
            .skip(1)
            .step_by(2)
            .map(str::to_string)
            .collect();
        assert_eq!(
            handler, manifest,
            "generate_handler! must equal AppManifest"
        );

        // Capability file: exact windows, exact core/plugin
        // permissions, custom grants, no remote/platforms.
        let capability = |caps: &str,
                          want_identifier: &str,
                          want_windows: &[&str],
                          want_core: &[&str]|
         -> std::collections::BTreeSet<String> {
            let value: serde_json::Value = serde_json::from_str(caps).unwrap();
            let obj = value.as_object().unwrap();
            for key in obj.keys() {
                assert!(
                    [
                        "$schema",
                        "description",
                        "identifier",
                        "permissions",
                        "windows"
                    ]
                    .contains(&key.as_str()),
                    "unexpected capability key {key} (remote/platforms must stay absent)"
                );
            }
            assert_eq!(value["identifier"], want_identifier);
            let windows: Vec<&str> = value["windows"]
                .as_array()
                .unwrap()
                .iter()
                .map(|w| w.as_str().unwrap())
                .collect();
            assert_eq!(windows, want_windows, "{want_identifier} windows");
            let permissions: Vec<&str> = value["permissions"]
                .as_array()
                .unwrap()
                .iter()
                .map(|p| p.as_str().expect("permission is a string"))
                .collect();
            let core: std::collections::BTreeSet<&str> = permissions
                .iter()
                .copied()
                .filter(|p| p.contains(':'))
                .collect();
            let want_core: std::collections::BTreeSet<&str> = want_core.iter().copied().collect();
            assert_eq!(core, want_core, "{want_identifier} core/plugin permissions");
            permissions
                .iter()
                .filter(|p| !p.contains(':'))
                .map(|p| {
                    p.strip_prefix("allow-")
                        .unwrap_or_else(|| panic!("non-allow custom permission {p}"))
                        .replace('-', "_")
                })
                .collect()
        };
        let widget_granted = capability(
            &normalized_source(include_str!("../capabilities/widget.json")),
            "widget",
            &["main"],
            &[
                "core:window:allow-start-dragging",
                "core:window:allow-set-size",
                "core:event:allow-listen",
            ],
        );
        let settings_granted = capability(
            &normalized_source(include_str!("../capabilities/settings.json")),
            "settings",
            &["settings"],
            &["core:event:allow-listen"],
        );
        let union: std::collections::BTreeSet<String> =
            widget_granted.union(&settings_granted).cloned().collect();
        assert_eq!(
            union, handler,
            "every handler command granted to at least one window, no grant without a handler"
        );

        // Invoked commands from REAL call forms only:
        // invoke('cmd' / invokeWithImportRetry('cmd', plus the
        // `var command = cond ? 'a' : 'b';` assignments whose
        // variable is then passed to invoke(command...). A
        // bare 'cmd' literal elsewhere (comment, comparison)
        // does not count, and any other invoke( argument
        // shape fails the test instead of passing silently.
        let invoked = |js: &str| -> std::collections::BTreeSet<String> {
            let mut out = std::collections::BTreeSet::new();
            for form in ["invoke('", "invokeWithImportRetry('", "safeInvoke('"] {
                let mut rest = js;
                while let Some(idx) = rest.find(form) {
                    let after = &rest[idx + form.len()..];
                    let end = after.find('\'').expect("invoke literal closes");
                    out.insert(after[..end].to_string());
                    rest = &after[end..];
                }
            }
            // saveShellToggle('field', 'cmd', ...) helper
            // (round 12 frontend): the command is the second
            // string literal.
            let mut rest = js;
            while let Some(idx) = rest.find("saveShellToggle('") {
                let after = &rest[idx + "saveShellToggle('".len()..];
                let first_end = after.find('\'').expect("toggle field literal closes");
                let after_first = &after[first_end + 1..];
                let cmd_start = after_first
                    .find('\'')
                    .expect("toggle command literal opens")
                    + 1;
                let cmd = &after_first[cmd_start..];
                let cmd_end = cmd.find('\'').expect("toggle command literal closes");
                out.insert(cmd[..cmd_end].to_string());
                rest = &cmd[cmd_end..];
            }
            // Variable-command assignments.
            let mut rest = js;
            let mut variable_commands = Vec::new();
            while let Some(idx) = rest.find("var command =") {
                let after = &rest[idx..];
                let end = after.find(';').expect("command assignment ends");
                let stmt = &after[..end];
                for literal in stmt.split('\'').skip(1).step_by(2) {
                    if handler.contains(literal) {
                        variable_commands.push(literal.to_string());
                    }
                }
                rest = &after[end..];
            }
            if !variable_commands.is_empty() {
                assert!(
                    js.contains("invoke(command")
                        || js.contains("invokeWithImportRetry(command")
                        || js.contains("safeInvoke(command"),
                    "command variable assigned but never invoked"
                );
                out.extend(variable_commands);
            }
            // No unaccounted invoke shapes: every invoke(
            // occurrence is a literal, the command variable,
            // or the invokeWithImportRetry definition/call.
            let mut rest = js;
            while let Some(idx) = rest.find("invoke(") {
                let after = &rest[idx + "invoke(".len()..];
                assert!(
                    after.starts_with('\'') || after.starts_with("command"),
                    "unaccounted invoke shape: invoke({:.40}",
                    after
                );
                rest = after;
            }
            out
        };
        assert_eq!(
            widget_granted,
            invoked(&normalized_source(include_str!("../../src/app.js"))),
            "widget capability must grant exactly app.js commands"
        );
        assert_eq!(
            settings_granted,
            invoked(&normalized_source(include_str!(
                "../../src/settings-app.js"
            ))),
            "settings capability must grant exactly settings-app.js commands"
        );
        for command in [
            "import_settings",
            "export_settings",
            "install_update",
            "open_external",
        ] {
            assert!(
                !widget_granted.contains(command),
                "{command} leaked to widget"
            );
        }
        for command in ["hide_widget", "quit_widget", "resize_widget"] {
            assert!(
                !settings_granted.contains(command),
                "{command} leaked to settings"
            );
        }
    }

    #[test]
    fn round9_late_sync_never_retry_wins_over_newer_choice() {
        // Round 9, important item 1 (behavioural, no network):
        // A applied, B applied after it, then A's late retry
        // decision refuses and A's late apply is superseded —
        // B's saved place and cache stand. Same shape offline
        // (saved coords) and for an applied import. A
        // school/method race changes no count, so retry stays
        // allowed there.
        let dir = std::env::temp_dir().join(format!("meeqat-round9-sync-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        let count = |state: &AppState| {
            state
                .location_choice_count
                .load(std::sync::atomic::Ordering::SeqCst)
        };
        // Online A then B.
        let gen_a = claim_generation_locked(&state);
        let cache_a = test_cache(default_location());
        let (outcome, applied) = apply_sync_result_counted(&state, gen_a, &cache_a);
        assert_eq!(outcome, SyncApply::Applied);
        let a_expected = applied.unwrap();
        assert_eq!(a_expected, 1);
        let gen_b = claim_generation_locked(&state);
        let mut cache_b = test_cache(Location::City {
            city: "Riyadh".into(),
            country: "Saudi Arabia".into(),
        });
        cache_b.method = 4;
        cache_b.timezone = "Asia/Riyadh".into();
        cache_b.country = Some("saudi arabia".into());
        cache_b.latitude = Some(24.7136);
        cache_b.longitude = Some(46.6753);
        let (outcome, applied) = apply_sync_result_counted(&state, gen_b, &cache_b);
        assert_eq!(outcome, SyncApply::Applied);
        assert_eq!(applied, Some(2));
        // A arrives late: no retry, no write over B.
        assert!(!sync_retry_allowed(a_expected, count(&state), 0, 0));
        assert!(
            sync_retry_allowed(2, count(&state), 0, 0),
            "school race retries"
        );
        let (outcome, applied) = apply_sync_result_counted(&state, gen_a, &cache_a);
        assert_eq!(outcome, SyncApply::Superseded);
        assert_eq!(applied, None);
        assert_eq!(count(&state), 2);
        assert_eq!(
            state.store.load_saved_location().unwrap().location,
            cache_b.location
        );
        assert_eq!(state.store.load_cache().unwrap().location, cache_b.location);
        // Offline coords A2 then B2, A2 late.
        let gen_a2 = claim_generation_locked(&state);
        let saved_a2 =
            SavedLocation::from_coords(30.4668, 31.1848, "Africa/Cairo".into(), true).unwrap();
        let a2_expected =
            save_saved_location_counted(&state, gen_a2, Some(saved_a2.clone())).unwrap();
        let gen_b2 = claim_generation_locked(&state);
        let saved_b2 =
            SavedLocation::from_coords(24.7136, 46.6753, "Asia/Riyadh".into(), true).unwrap();
        save_saved_location_counted(&state, gen_b2, Some(saved_b2.clone())).unwrap();
        assert!(!sync_retry_allowed(a2_expected, count(&state), 0, 0));
        assert_eq!(
            save_saved_location_counted(&state, gen_a2, Some(saved_a2)).unwrap_err(),
            "superseded"
        );
        assert_eq!(state.store.load_saved_location().unwrap(), saved_b2);
        // Applied import bumps the same count.
        let before = count(&state);
        let snapshot = settings_fingerprint(&state.store.load_settings());
        let gen_import = claim_generation_locked(&state);
        assert_eq!(
            apply_import(
                &state,
                gen_import,
                &snapshot,
                &Settings::default(),
                false,
                &None,
                None,
            ),
            ImportApply::Applied
        );
        assert_eq!(count(&state), before + 1);
        assert!(!sync_retry_allowed(before, count(&state), 0, 1));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round10_conditional_claim_never_claims_over_newer_choice() {
        // Round 10, medium item 4: the retry counter check
        // and the generation claim are atomic inside
        // cache_lock. A passes while only a school/method
        // race claimed generations; once B is APPLIED, A's
        // conditional claim is refused and mints NO new
        // generation over B. Same for an applied import.
        // Exhaustion without a newer choice is the distinct
        // "retry_exhausted", never silent "superseded".
        let dir = std::env::temp_dir().join(format!("meeqat-round10-claim-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        // A starts; a school/method race claims a generation
        // but applies no location choice: A may still claim.
        let a_expected = 0;
        let _school_gen = claim_generation_locked(&state);
        assert!(claim_generation_if_retry_allowed(&state, a_expected, 0).is_some());
        // B applies.
        let gen_b = claim_generation_locked(&state);
        let mut cache_b = test_cache(Location::City {
            city: "Riyadh".into(),
            country: "Saudi Arabia".into(),
        });
        cache_b.method = 4;
        cache_b.timezone = "Asia/Riyadh".into();
        cache_b.country = Some("saudi arabia".into());
        cache_b.latitude = Some(24.7136);
        cache_b.longitude = Some(46.6753);
        let (outcome, applied) = apply_sync_result_counted(&state, gen_b, &cache_b);
        assert_eq!(outcome, SyncApply::Applied);
        assert_eq!(applied, Some(1));
        // A resumes late: refused, and the generation is
        // still exactly B's — no claim was minted over it.
        assert_eq!(
            claim_generation_if_retry_allowed(&state, a_expected, 0),
            None
        );
        assert_eq!(
            state.generation.load(std::sync::atomic::Ordering::SeqCst),
            gen_b
        );
        assert_eq!(
            state.store.load_saved_location().unwrap().location,
            cache_b.location
        );
        // An applied import likewise refuses a pre-import
        // sync's conditional claim.
        let pre_import_expected = 1;
        let snapshot = settings_fingerprint(&state.store.load_settings());
        let gen_import = claim_generation_locked(&state);
        assert_eq!(
            apply_import(
                &state,
                gen_import,
                &snapshot,
                &Settings::default(),
                false,
                &None,
                None,
            ),
            ImportApply::Applied
        );
        assert_eq!(
            claim_generation_if_retry_allowed(&state, pre_import_expected, 0),
            None
        );
        assert_eq!(
            state.generation.load(std::sync::atomic::Ordering::SeqCst),
            gen_import
        );
        // Exhaustion codes: distinct unless a newer choice
        // or import really landed.
        assert_eq!(sync_exhaustion_code(2, 2, 1, 1, false), "retry_exhausted");
        assert_eq!(sync_exhaustion_code(1, 2, 0, 0, false), "superseded");
        assert_eq!(sync_exhaustion_code(2, 2, 0, 1, false), "superseded");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round10_import_preserves_volatile_dedupe_markers() {
        // Round 10, medium item 6: markers written during
        // confirmation/fetch survive apply_import; the
        // backup's stale markers do not replace them (an
        // adhan fired mid-import must not repeat, an update
        // already notified must not notify again), while the
        // rest of the import still applies.
        let dir =
            std::env::temp_dir().join(format!("meeqat-round10-import-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        let snapshot = settings_fingerprint(&state.store.load_settings());
        // Written DURING the import (after the snapshot):
        // the fingerprint excludes them, so no abort.
        state
            .store
            .update_settings(|s| {
                s.reminder_last = Some("2026-12-23:fajr".into());
                s.adhan_last = Some("2026-12-23:fajr".into());
                s.prayer_notification_last = Some("2026-12-23:dhuhr".into());
                s.update_notified_version = Some("9.9.9".into());
            })
            .unwrap();
        let mut imported = Settings::default();
        imported.offsets.fajr = 3;
        imported.reminder_last = Some("2026-12-22:isha".into());
        imported.adhan_last = None;
        imported.prayer_notification_last = Some("2026-12-22:isha".into());
        imported.update_notified_version = Some("1.0.0".into());
        let generation = claim_generation_locked(&state);
        assert_eq!(
            apply_import(&state, generation, &snapshot, &imported, false, &None, None),
            ImportApply::Applied
        );
        let after = state.store.load_settings();
        assert_eq!(after.offsets.fajr, 3, "the import itself applied");
        assert_eq!(after.reminder_last.as_deref(), Some("2026-12-23:fajr"));
        assert_eq!(after.adhan_last.as_deref(), Some("2026-12-23:fajr"));
        assert_eq!(
            after.prayer_notification_last.as_deref(),
            Some("2026-12-23:dhuhr")
        );
        assert_eq!(after.update_notified_version.as_deref(), Some("9.9.9"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round10_xdg_autostart_removal_retried_and_respects_opt_out() {
        // Round 10, medium item 5 (Linux): removing the XDG
        // copy is idempotent, an explicit OS opt-out entry
        // (Hidden / X-GNOME-Autostart-enabled=false) is left
        // untouched, and startup attempts the removal
        // whenever the preference is off — even when the
        // plugin (legacy path only) reports disabled.
        let dir = std::env::temp_dir().join(format!("meeqat-round10-xdg-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let entry = dir.join("Meeqat.desktop");
        // Missing: success (every-boot retry is harmless).
        remove_xdg_autostart_entry(&entry).unwrap();
        // Enabled copy: removed.
        std::fs::write(&entry, "[Desktop Entry]\nExec=/opt/meeqat\n").unwrap();
        remove_xdg_autostart_entry(&entry).unwrap();
        assert!(!entry.exists());
        // Explicit opt-outs: kept exactly as the user set
        // them (they do not launch at login).
        for content in [
            "[Desktop Entry]\nExec=/opt/meeqat\nHidden=true\n",
            "[Desktop Entry]\nExec=/opt/meeqat\nX-GNOME-Autostart-enabled=false\n",
        ] {
            std::fs::write(&entry, content).unwrap();
            remove_xdg_autostart_entry(&entry).unwrap();
            assert_eq!(std::fs::read_to_string(&entry).unwrap(), content);
        }
        // Startup contract: the preference-off branch falls
        // through to the XDG removal when the plugin sees
        // nothing (the never-retried hole).
        let src = normalized_source(include_str!("lib.rs"));
        assert!(
            src.contains("} else if let Err(e) = sync_linux_xdg_autostart(false) {"),
            "startup must attempt XDG removal with the preference off"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round11_autostart_entry_read_capped_regular_only() {
        // Round 11, medium item 4: autostart entry reads
        // are regular-file-only and size-capped — a FIFO or
        // huge Meeqat.desktop cannot freeze startup or
        // exhaust memory; unreadable entries still get the
        // removal attempt, an explicit opt-out in a normal
        // entry is still respected.
        let dir = std::env::temp_dir().join(format!("meeqat-round11-entry-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let entry = dir.join("Meeqat.desktop");
        assert!(matches!(
            read_autostart_entry(&entry),
            cache::RawFile::Missing
        ));
        std::fs::write(&entry, "[Desktop Entry]\nExec=/opt/meeqat\n").unwrap();
        assert!(matches!(
            read_autostart_entry(&entry),
            cache::RawFile::Text(_)
        ));
        // Huge entry (even with Hidden=true up front) is
        // TooLarge, not read into memory, and removal is
        // still attempted and succeeds.
        let mut huge = String::from("[Desktop Entry]\nHidden=true\n");
        huge.push_str(&"x".repeat((MAX_AUTOSTART_ENTRY_BYTES as usize) + 1));
        std::fs::write(&entry, huge).unwrap();
        assert!(matches!(
            read_autostart_entry(&entry),
            cache::RawFile::TooLarge
        ));
        remove_xdg_autostart_entry(&entry).unwrap();
        assert!(!entry.exists());
        // A directory in place of the entry: unreadable,
        // no hang; removal honestly errors.
        std::fs::create_dir(&entry).unwrap();
        assert!(matches!(
            read_autostart_entry(&entry),
            cache::RawFile::Unreadable
        ));
        assert!(remove_xdg_autostart_entry(&entry).is_err());
        std::fs::remove_dir(&entry).unwrap();
        #[cfg(unix)]
        {
            // FIFO: returns immediately (this test would
            // hang forever on the old read_to_string) and
            // the removal attempt deletes it.
            let status = std::process::Command::new("mkfifo")
                .arg(&entry)
                .status()
                .unwrap();
            assert!(status.success());
            assert!(matches!(
                read_autostart_entry(&entry),
                cache::RawFile::Unreadable
            ));
            remove_xdg_autostart_entry(&entry).unwrap();
            assert!(!entry.exists());
            // Symlink to a FIFO: rejected the same way.
            let fifo = dir.join("fifo-target");
            assert!(std::process::Command::new("mkfifo")
                .arg(&fifo)
                .status()
                .unwrap()
                .success());
            std::os::unix::fs::symlink(&fifo, &entry).unwrap();
            assert!(matches!(
                read_autostart_entry(&entry),
                cache::RawFile::Unreadable
            ));
            remove_xdg_autostart_entry(&entry).unwrap();
            assert!(!entry.exists() && fifo.exists());
            // Symlink to a regular opt-out entry: read
            // through, respected, kept.
            let real = dir.join("real.desktop");
            std::fs::write(&real, "[Desktop Entry]\nHidden=true\n").unwrap();
            std::os::unix::fs::symlink(&real, &entry).unwrap();
            remove_xdg_autostart_entry(&entry).unwrap();
            assert!(entry.exists() && real.exists());
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round11_review_clear_non_regular_entry_before_plugin_write() {
        // Round-11 review, medium gap 1: preflight clears a
        // FIFO/dir squatting on the entry path so the
        // plugin's truncate-write can never block; a regular
        // entry and (round 12) an intentional symlink to one
        // are untouched.
        let dir =
            std::env::temp_dir().join(format!("meeqat-round11-preflight-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let entry = dir.join("Meeqat.desktop");
        clear_non_regular_autostart_entry(&entry).unwrap();
        std::fs::write(&entry, "[Desktop Entry]\n").unwrap();
        clear_non_regular_autostart_entry(&entry).unwrap();
        assert!(entry.exists());
        std::fs::remove_file(&entry).unwrap();
        std::fs::create_dir(&entry).unwrap();
        clear_non_regular_autostart_entry(&entry).unwrap();
        assert!(!entry.exists());
        #[cfg(unix)]
        {
            assert!(std::process::Command::new("mkfifo")
                .arg(&entry)
                .status()
                .unwrap()
                .success());
            clear_non_regular_autostart_entry(&entry).unwrap();
            assert!(!entry.exists());
            let real = dir.join("real.desktop");
            std::fs::write(&real, "[Desktop Entry]\n").unwrap();
            std::os::unix::fs::symlink(&real, &entry).unwrap();
            clear_non_regular_autostart_entry(&entry).unwrap();
            // Round 12: an intentional dotfiles symlink to a
            // regular file is KEPT, not deleted.
            assert!(entry.exists() && real.exists());
            assert!(std::fs::symlink_metadata(&entry)
                .unwrap()
                .file_type()
                .is_symlink());
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round11_desktop_entry_disabled_only_desktop_entry_section() {
        // Round 11, simple item 4.
        assert!(desktop_entry_disabled(
            "[Desktop Entry]\nType=Application\nHidden=true\n"
        ));
        assert!(desktop_entry_disabled(
            "[Desktop Entry]\nX-GNOME-Autostart-enabled=false\n"
        ));
        // Hidden under another group is not an opt-out.
        assert!(!desktop_entry_disabled(
            "[Desktop Entry]\nExec=/opt/meeqat\n[Desktop Action quit]\nHidden=true\n"
        ));
        assert!(!desktop_entry_disabled(
            "[Desktop Action quit]\nHidden=true\n[Desktop Entry]\nExec=/opt/meeqat\n"
        ));
        // Before any group header: not counted.
        assert!(!desktop_entry_disabled(
            "Hidden=true\n[Desktop Entry]\nExec=/opt/meeqat\n"
        ));
        // A later [Desktop Entry] group still counts.
        assert!(desktop_entry_disabled(
            "[Desktop Action quit]\nName=Quit\n[Desktop Entry]\nHidden=true\n"
        ));
        assert!(!desktop_entry_disabled(
            "[Desktop Entry]\nHidden=false\nX-GNOME-Autostart-enabled=true\n"
        ));
    }

    #[test]
    fn round11_autostart_home_validated_and_unknown_is_enabled_disables() {
        // Round 11, simple items 5 + 3.
        assert_eq!(autostart_home(None), None);
        assert_eq!(autostart_home(Some("".into())), None);
        assert_eq!(autostart_home(Some("relative/home".into())), None);
        assert_eq!(autostart_home(Some("./home".into())), None);
        // An absolute path is trusted (temp_dir is absolute
        // on every platform; "/home/..." is not absolute in
        // Windows path semantics).
        let absolute = std::env::temp_dir();
        assert_eq!(
            autostart_home(Some(absolute.clone().into_os_string())),
            Some(absolute)
        );
        // Unknown is_enabled must attempt the disable;
        // only a confirmed disabled skips it.
        assert!(autostart_startup_disable_needed(Some(true)));
        assert!(autostart_startup_disable_needed(None));
        assert!(!autostart_startup_disable_needed(Some(false)));
        // Wiring: the startup preference-off branch uses
        // the unknown-safe decision, never unwrap_or(false).
        let src = normalized_source(include_str!("lib.rs"));
        let start = src.find("} else if !settings.autostart {").unwrap();
        let segment = &src[start..(start + 2500).min(src.len())];
        assert!(segment
            .contains("autostart_startup_disable_needed(query_autostart_enabled(&handle).ok())"));
        assert!(!segment.contains("unwrap_or(false)"));
    }

    #[test]
    fn round11_sync_exhaustion_applied_choice_is_not_a_failure() {
        // Round 11, simple item 1: applied + only
        // generation races since = silent superseded,
        // never the displayed retry_exhausted. Not applied
        // + races = retry_exhausted. A newer choice/import
        // is superseded either way.
        assert_eq!(sync_exhaustion_code(2, 2, 1, 1, true), "superseded");
        assert_eq!(sync_exhaustion_code(2, 2, 1, 1, false), "retry_exhausted");
        assert_eq!(sync_exhaustion_code(1, 2, 0, 0, true), "superseded");
        assert_eq!(sync_exhaustion_code(2, 2, 0, 1, true), "superseded");
        // Wiring: both apply paths (offline save, online
        // apply) set the flag sync_location passes on.
        let src = normalized_source(include_str!("lib.rs"));
        let start = src.find("async fn sync_location(").unwrap();
        let end = src[start..].find("fn save_settings(").unwrap() + start;
        let segment = &src[start..end];
        assert_eq!(segment.matches("applied_choice = true;").count(), 2);
        assert!(segment.contains("applied_choice,\n    )"));
    }

    #[test]
    fn round11_import_summary_dedupe_kept_not_imported_all_languages() {
        // Round 11, simple item 2: in every language the
        // summary says current dedupe markers are kept and
        // never shows the backup's marker values.
        let imported = Settings {
            reminder_last: Some("2099-01-01:reminder".into()),
            adhan_last: Some("2099-01-01:adhan".into()),
            prayer_notification_last: Some("2099-01-01:notify".into()),
            ..Settings::default()
        };
        let mut kept_lines = std::collections::BTreeSet::new();
        for lang in ["ar", "en", "ur", "id", "tr", "fr"] {
            let summary = import_summary(lang, &imported, None, &[]);
            for marker in [
                "2099-01-01:reminder",
                "2099-01-01:adhan",
                "2099-01-01:notify",
            ] {
                assert!(!summary.contains(marker), "{lang} promises {marker}");
            }
            let labels = import_summary_labels(lang);
            let line = summary
                .lines()
                .find(|line| line.contains(labels.dedupe))
                .unwrap_or_else(|| panic!("{lang}: dedupe line missing in:\n{summary}"));
            assert!(line.contains(labels.dedupe_kept), "{lang}: {line}");
            assert!(kept_lines.insert(line.to_string()), "{lang} duplicates");
        }
        assert_eq!(kept_lines.len(), 6);
    }

    #[test]
    fn round11_fetch_hint_case_folds_like_bg_gate() {
        // Round 11, simple item 6: "new york" finds the
        // stored "New York" hint, exactly as bg_fetch_key
        // already folded case — no corrective second fetch.
        let dir = std::env::temp_dir().join(format!("meeqat-round11-hint-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        let saved = SavedLocation::new(
            "New York".into(),
            Location::City {
                city: "New York".into(),
                country: "United States".into(),
            },
            Some(40.7128),
            Some(-74.0060),
            "America/New_York".into(),
            false,
            Some("United States".into()),
        )
        .unwrap();
        state.store.save_saved_location(Some(saved)).unwrap();
        for (city, country) in [
            ("new york", "united states"),
            ("NEW  YORK", "UNITED STATES"),
            ("New York", "United States"),
        ] {
            let location = Location::City {
                city: city.into(),
                country: country.into(),
            };
            let (hint_country, timezone) = fetch_hint(&state, &location);
            assert_eq!(
                timezone.as_deref(),
                Some("America/New_York"),
                "{city}/{country}"
            );
            assert!(hint_country.is_some(), "{city}/{country}");
            // The gate key agrees it is the same identity.
            assert_eq!(
                bg_fetch_key(&location, &Settings::default(), 2026, 12),
                bg_fetch_key(
                    &Location::City {
                        city: "New York".into(),
                        country: "United States".into(),
                    },
                    &Settings::default(),
                    2026,
                    12
                )
            );
        }
        // A different city still gets no hint; coords stay
        // exact.
        let (country, timezone) = fetch_hint(
            &state,
            &Location::City {
                city: "boston".into(),
                country: "united states".into(),
            },
        );
        assert_eq!((country, timezone), (None, None));
        assert!(same_location_identity(
            &Location::Coords {
                latitude: 30.0,
                longitude: 31.0
            },
            &Location::Coords {
                latitude: 30.0,
                longitude: 31.0
            }
        ));
        assert!(!same_location_identity(
            &Location::Coords {
                latitude: 30.0,
                longitude: 31.0
            },
            &Location::Coords {
                latitude: 30.1,
                longitude: 31.0
            }
        ));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round10_unmarking_missing_tracking_day_inserts_nothing() {
        // Round 10, simple item 7: unmarking a nonexistent
        // day at the cap must not insert an empty day and
        // prune the oldest real day in the same save.
        let dir = std::env::temp_dir().join(format!("meeqat-round10-track-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        let mut tracking = std::collections::BTreeMap::new();
        'fill: for year in 2030..2050 {
            for month in 1..=12u32 {
                for day in 1..=28u32 {
                    if tracking.len() >= cache::MAX_TRACKING_DAYS {
                        break 'fill;
                    }
                    tracking.insert(
                        format!("{year:04}-{month:02}-{day:02}"),
                        TrackingDay {
                            fajr: true,
                            ..TrackingDay::default()
                        },
                    );
                }
            }
        }
        let oldest = tracking.keys().next().cloned().unwrap();
        state
            .store
            .update_settings(|s| {
                s.tracking_enabled = true;
                s.tracking = tracking;
            })
            .unwrap();
        set_tracking_prayer_in(&state, "2026-12-23", "fajr", false, 0).unwrap();
        let after = state.store.load_settings();
        assert_eq!(after.tracking.len(), cache::MAX_TRACKING_DAYS);
        assert!(after.tracking.contains_key(&oldest), "oldest real day kept");
        assert!(!after.tracking.contains_key("2026-12-23"));
        // Unmarking an EXISTING day still works.
        set_tracking_prayer_in(&state, &oldest, "fajr", false, 0).unwrap();
        assert!(!state.store.load_settings().tracking[&oldest].fajr);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round10_saved_name_cannot_masquerade_as_other_place() {
        // Round 10, simple item 8: a free-form saved.name
        // from a backup never labels times computed for
        // different coordinates; the label derives from the
        // location identity. Legitimate labels are unchanged.
        let planted = SavedLocation::new(
            "بنها".into(),
            Location::Coords {
                latitude: 24.7136,
                longitude: 46.6753,
            },
            Some(24.7136),
            Some(46.6753),
            "Asia/Riyadh".into(),
            true,
            None,
        )
        .unwrap();
        let payload = saved_location_payload(&planted, &Settings::default(), 1);
        assert_eq!(payload.location_label, "موقعي الحالي");
        assert_eq!(payload.latitude, Some(24.7136));
        let planted_city = SavedLocation::new(
            "بنها".into(),
            Location::City {
                city: "Riyadh".into(),
                country: "Saudi Arabia".into(),
            },
            Some(24.7136),
            Some(46.6753),
            "Asia/Riyadh".into(),
            true,
            None,
        )
        .unwrap();
        let payload = saved_location_payload(&planted_city, &Settings::default(), 2);
        assert!(payload.location_label.contains("Riyadh"));
        assert!(!payload.location_label.contains("بنها"));
        // Legitimate offline coords: same label as before.
        let legit =
            SavedLocation::from_coords(30.4668, 31.1848, "Africa/Cairo".into(), true).unwrap();
        assert_eq!(
            saved_location_payload(&legit, &Settings::default(), 3).location_label,
            "موقعي الحالي"
        );
    }

    #[test]
    fn round10_monitor_duplicate_suffix_no_double_space() {
        // Round 10, simple item 9: truncation landing after
        // a space must not produce "…  (2)" — the stored
        // (cleaned) pin would differ from the display name
        // and matching would return monitor_not_found.
        let base = format!("{} yyyy", "x".repeat(123));
        assert_eq!(base.chars().count(), cache::MAX_MONITOR_NAME_CHARS);
        let names = monitor_display_names(&[Some(base.clone()), Some(base)], "en");
        assert_ne!(names[0], names[1]);
        for name in &names {
            assert!(!name.contains("  "), "double space in {name:?}");
            assert_eq!(
                cache::clean_monitor_name(name).as_deref(),
                Some(name.as_str()),
                "display name must already be its stored form"
            );
        }
        assert!(names[1].ends_with(" (2)"));
    }

    #[test]
    fn round10_fetch_hint_normalizes_city_identity() {
        // Round 10, simple item 10: "New  York" with extra
        // spaces still finds the saved place's hint instead
        // of fetching with a guessed method and correcting.
        let dir = std::env::temp_dir().join(format!("meeqat-round10-hint-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        let saved = SavedLocation::new(
            "New York".into(),
            Location::City {
                city: "New York".into(),
                country: "United States".into(),
            },
            Some(40.7128),
            Some(-74.0060),
            "America/New_York".into(),
            false,
            Some("United States".into()),
        )
        .unwrap();
        state.store.save_saved_location(Some(saved)).unwrap();
        let (country, timezone) = fetch_hint(
            &state,
            &Location::City {
                city: "  New   York ".into(),
                country: " United\tStates  ".into(),
            },
        );
        assert_eq!(timezone.as_deref(), Some("America/New_York"));
        assert!(country.is_some());
        // A genuinely different city gets no hint.
        let (country, timezone) = fetch_hint(
            &state,
            &Location::City {
                city: "Boston".into(),
                country: "United States".into(),
            },
        );
        assert_eq!((country, timezone), (None, None));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round10_bg_confirm_failure_schedules_retry() {
        // Round 10, simple item 11: a complete background
        // fetch whose confirm save failed schedules the
        // bounded retry chain; a partial fetch's chain
        // already re-confirms, so it is the only chain.
        assert_eq!(bg_saved_retry_action(false, true), BgSavedRetry::Confirm);
        assert_eq!(bg_saved_retry_action(true, true), BgSavedRetry::Partial);
        assert_eq!(bg_saved_retry_action(true, false), BgSavedRetry::Partial);
        assert_eq!(bg_saved_retry_action(false, false), BgSavedRetry::None);
        // The confirm chain is the bounded backoff chain.
        assert!(fetch_retry_delay(&default_location(), None, 0).is_some());
        assert!(fetch_retry_delay(&default_location(), None, BG_PARTIAL_MAX_RETRIES).is_none());
        // Wiring: the claimed background fetch schedules it.
        let src = normalized_source(include_str!("lib.rs"));
        let start = src
            .find("fn spawn_bg_refresh_attempt_claimed(")
            .expect("bg fetch present");
        let segment = &src[start..(start + 9000).min(src.len())];
        assert!(segment.contains("BgSavedRetry::Confirm"));
        assert!(segment.contains("schedule_partial_retry("));
    }

    #[test]
    fn round10_import_summary_tracking_line_closes_parenthesis() {
        // Round 10, simple item 12: in all six languages the
        // tracking line's "(N days — replaces …)" clause
        // closes at the end of the line.
        let mut imported = Settings {
            tracking_enabled: true,
            ..Settings::default()
        };
        imported.tracking.insert(
            "2026-12-23".into(),
            TrackingDay {
                fajr: true,
                ..TrackingDay::default()
            },
        );
        for lang in ["ar", "en", "ur", "id", "tr", "fr"] {
            let summary = import_summary(lang, &imported, None, &[]);
            let line = summary
                .lines()
                .find(|line| line.contains("(1 "))
                .unwrap_or_else(|| panic!("{lang}: tracking line missing in:\n{summary}"));
            assert!(
                line.trim_end().ends_with(')'),
                "{lang}: tracking line must close its parenthesis: {line}"
            );
            assert_eq!(
                line.matches('(').count(),
                line.matches(')').count(),
                "{lang}: unbalanced parentheses: {line}"
            );
        }
    }

    #[test]
    fn round9_import_abort_never_writes_or_quarantines_corrupt_settings() {
        // Round 9, medium item 3: settings.json turned
        // corrupt during confirmation; the fingerprint abort
        // must leave the corrupt bytes exactly in place —
        // no quarantine rename, no defaults written over it.
        let dir = std::env::temp_dir().join(format!("meeqat-round9-import-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        state.store.update_settings(|s| s.offsets.fajr = 7).unwrap();
        let snapshot = settings_fingerprint(&state.store.load_settings());
        std::fs::write(dir.join("settings.json"), "{corrupt during confirm").unwrap();
        let generation = claim_generation_locked(&state);
        assert_eq!(
            apply_import(
                &state,
                generation,
                &snapshot,
                &Settings::default(),
                false,
                &None,
                None,
            ),
            ImportApply::SettingsChanged
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("settings.json")).unwrap(),
            "{corrupt during confirm"
        );
        let quarantined: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains("corrupt-"))
            .collect();
        assert!(
            quarantined.is_empty(),
            "abort must not quarantine: {quarantined:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round9_claim_adhan_verdicts_disabled_already_claimed() {
        // Round 9 contract: disabled (master or per-prayer)
        // is distinct from already (dedupe/in-flight), and a
        // re-enable after a disabled verdict can claim; after
        // a real claim, disabled still wins the verdict but
        // re-enabling answers already (no replay).
        let dir = std::env::temp_dir().join(format!("meeqat-round9-adhan-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        state
            .store
            .update_settings(|s| s.adhan_enabled = false)
            .unwrap();
        assert_eq!(
            claim_adhan_dedupe(&state, "fajr", "2026-12-23"),
            Ok("disabled".to_string())
        );
        state
            .store
            .update_settings(|s| {
                s.adhan_enabled = true;
                s.adhan_prayers.fajr = false;
            })
            .unwrap();
        assert_eq!(
            claim_adhan_dedupe(&state, "fajr", "2026-12-23"),
            Ok("disabled".to_string())
        );
        state
            .store
            .update_settings(|s| s.adhan_prayers.fajr = true)
            .unwrap();
        assert_eq!(
            claim_adhan_dedupe(&state, "fajr", "2026-12-23"),
            Ok("claimed".to_string())
        );
        assert_eq!(
            claim_adhan_dedupe(&state, "fajr", "2026-12-23"),
            Ok("already".to_string())
        );
        state
            .store
            .update_settings(|s| s.adhan_enabled = false)
            .unwrap();
        assert_eq!(
            claim_adhan_dedupe(&state, "fajr", "2026-12-23"),
            Ok("disabled".to_string())
        );
        state
            .store
            .update_settings(|s| s.adhan_enabled = true)
            .unwrap();
        assert_eq!(
            claim_adhan_dedupe(&state, "fajr", "2026-12-23"),
            Ok("already".to_string())
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round9_tracking_future_cap_refuses_today_mark_explicitly() {
        // Round 9, simple item 5: 3660 future days at the cap;
        // marking today is an explicit error, nothing written,
        // instead of success with the mark pruned in-save.
        let dir = std::env::temp_dir().join(format!("meeqat-round9-track-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        let mut settings = state.store.load_settings();
        settings.tracking_enabled = true;
        'fill: for year in 2030..2050 {
            for month in 1..=12u32 {
                for day in 1..=28u32 {
                    if settings.tracking.len() >= cache::MAX_TRACKING_DAYS {
                        break 'fill;
                    }
                    settings.tracking.insert(
                        format!("{year:04}-{month:02}-{day:02}"),
                        TrackingDay::default(),
                    );
                }
            }
        }
        let filled = settings.tracking.len();
        state
            .store
            .update_settings(|s| {
                s.tracking_enabled = true;
                s.tracking = settings.tracking.clone();
            })
            .unwrap();
        assert_eq!(state.store.load_settings().tracking.len(), filled);
        let before = std::fs::read(dir.join("settings.json")).unwrap();
        assert_eq!(
            set_tracking_prayer_in(&state, "2026-12-23", "fajr", true, 0).unwrap_err(),
            "tracking_record_full"
        );
        assert_eq!(std::fs::read(dir.join("settings.json")).unwrap(), before);
        assert!(!state
            .store
            .load_settings()
            .tracking
            .contains_key("2026-12-23"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round9_monitor_names_normalized_like_clean() {
        // Round 9, simple item 6: display == stored form.
        let names = monitor_display_names(
            &[
                Some("  DELL   U2723  ".into()),
                Some("x".repeat(cache::MAX_MONITOR_NAME_CHARS + 1)),
                Some("DELL\u{202e}X".into()),
            ],
            "en",
        );
        assert_eq!(names, ["DELL U2723", "Display 2", "Display 3"]);
        for name in &names {
            assert_eq!(
                cache::clean_monitor_name(name).as_deref(),
                Some(name.as_str())
            );
        }
        // Duplicate suffix still fits the stored bound.
        let long = "y".repeat(cache::MAX_MONITOR_NAME_CHARS);
        let names = monitor_display_names(&[Some(long.clone()), Some(long)], "en");
        assert_ne!(names[0], names[1]);
        for name in &names {
            assert!(name.chars().count() <= cache::MAX_MONITOR_NAME_CHARS);
            assert_eq!(
                cache::clean_monitor_name(name).as_deref(),
                Some(name.as_str())
            );
        }
    }

    #[test]
    fn round9_gate_key_normalized_and_adopted_claim_covers_waiter() {
        // Round 9, simple items 11 + 8.
        let settings = Settings::default();
        let a = Location::City {
            city: "New  York".into(),
            country: "United States".into(),
        };
        let b = Location::City {
            city: " new york ".into(),
            country: "UNITED   STATES".into(),
        };
        assert_eq!(
            bg_fetch_key(&a, &settings, 2026, 12),
            bg_fetch_key(&b, &settings, 2026, 12)
        );
        // Adopted claim: deadline pushed to cover the waiter
        // keeps the gate claimed until then (no duplicate),
        // instead of the old free-then-schedule gap.
        let now = std::time::Instant::now();
        let mut gate = std::collections::BTreeMap::new();
        assert_eq!(claim_bg_fetch_in(&mut gate, "k", now, 7), Some(7));
        assert!(release_bg_fetch_in(
            &mut gate,
            "k",
            now,
            std::time::Duration::from_secs(120),
            7
        ));
        assert_eq!(claim_bg_fetch_in(&mut gate, "k", now, 8), None);
        assert_eq!(
            claim_bg_fetch_in(&mut gate, "k", now + std::time::Duration::from_secs(121), 8),
            Some(8)
        );
        // Source contract: partial retry adopts, never frees first.
        let src = normalized_source(include_str!("lib.rs"));
        let start = src.find("fn schedule_partial_retry(").unwrap();
        let segment = &src[start..start + 3000];
        assert!(segment.contains("schedule_bg_retry_adopting"));
        assert!(!segment.contains("Duration::ZERO"));
    }

    #[test]
    fn round9_import_summary_and_wayland_all_six_languages() {
        // Round 9, simple item 10 + Wayland warning.
        let mut headers = std::collections::BTreeSet::new();
        for lang in ["ar", "en", "ur", "id", "tr", "fr"] {
            let summary = import_summary(lang, &Settings::default(), None, &[]);
            let header = summary.lines().next().unwrap().to_string();
            assert!(
                headers.insert(header),
                "{lang} header duplicates another language"
            );
            assert_eq!(summary.lines().count(), 18, "{lang} line count");
            let (apply, cancel) = import_confirm_labels(lang);
            assert!(!apply.is_empty() && !cancel.is_empty() && apply != cancel);
            assert!(!import_offline_note(lang).is_empty());
            let warning = wayland_warning_text(lang);
            assert!(warning.contains("Wayland"), "{lang}: {warning}");
        }
        assert_eq!(headers.len(), 6);
        // Non-English summaries carry no English header/buttons.
        let ur = import_summary("ur", &Settings::default(), None, &[]);
        assert!(!ur.contains("Import these settings"));
        assert_eq!(import_confirm_labels("fr"), ("Importer", "Annuler"));
    }

    #[test]
    fn round9_shortcut_error_pending_survives_import_abort() {
        // Round 9, simple item 7: error computed while an
        // import holds the slot is overlaid, then flushed to
        // disk once the slot frees (import aborted).
        let dir =
            std::env::temp_dir().join(format!("meeqat-round9-shortcut-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        let settings = state.store.load_settings();
        *state
            .pending_shortcut_error
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some((
            settings.shortcut_toggle.clone(),
            settings.shortcut_stop.clone(),
            Some("Ctrl+Alt+M: already registered".to_string()),
        ));
        let _guard = claim_settings_transfer(&state, "import").unwrap();
        assert_eq!(
            flush_pending_shortcut_error(&state, &settings).as_deref(),
            Some("Ctrl+Alt+M: already registered")
        );
        assert!(state.store.load_settings().shortcut_error.is_none());
        drop(_guard);
        assert_eq!(
            flush_pending_shortcut_error(&state, &settings).as_deref(),
            Some("Ctrl+Alt+M: already registered")
        );
        assert_eq!(
            state.store.load_settings().shortcut_error.as_deref(),
            Some("Ctrl+Alt+M: already registered")
        );
        assert!(state
            .pending_shortcut_error
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round9_xdg_paths_and_command_timeout() {
        // Round 9, suspected item 12.
        // Platform-absolute bases derived from one root:
        // "/home/tester" and "/xdg/config" are not absolute
        // in Windows path semantics, so the XDG candidate
        // was dropped there (Build #56). Same casing
        // throughout: the dedupe below is case-sensitive.
        let root = std::env::temp_dir();
        let home = root.join("meeqat-xdg-home");
        let xdg = root.join("meeqat-xdg-config");
        let legacy = home
            .join(".config")
            .join("autostart")
            .join("Meeqat.desktop");
        assert_eq!(linux_autostart_paths(&home, None), vec![legacy.clone()]);
        assert_eq!(
            linux_autostart_paths(&home, Some(&xdg)),
            vec![xdg.join("autostart").join("Meeqat.desktop"), legacy]
        );
        // Relative XDG is ignored per spec; XDG == legacy dedupes.
        assert_eq!(
            linux_autostart_paths(&home, Some(std::path::Path::new("rel"))).len(),
            1
        );
        assert_eq!(
            linux_autostart_paths(&home, Some(&home.join(".config"))).len(),
            1
        );
        // Spawn failure is None (unknown), never a hang.
        assert!(run_command_timeout(
            std::path::Path::new("/nonexistent/meeqat-reg"),
            &["query"],
            std::time::Duration::from_secs(1),
        )
        .is_none());
        #[cfg(unix)]
        {
            let started = std::time::Instant::now();
            assert!(run_command_timeout(
                std::path::Path::new("/bin/sleep"),
                &["5"],
                std::time::Duration::from_millis(50),
            )
            .is_none());
            assert!(started.elapsed() < std::time::Duration::from_secs(2));
            // Small output returns verbatim with its status.
            let output = run_command_timeout(
                std::path::Path::new("/bin/sh"),
                &["-c", "printf meeqat"],
                std::time::Duration::from_secs(5),
            )
            .expect("small output collected");
            assert!(output.status.success());
            assert_eq!(output.stdout, b"meeqat");
            // Round 20, simple item 9: output far beyond
            // pipe capacity (2 MiB) must not freeze the
            // child until the timeout — the reader drains
            // while polling, retains exactly the documented
            // 1 MiB cap, and discards the rest.
            let started = std::time::Instant::now();
            let output = run_command_timeout(
                std::path::Path::new("/bin/sh"),
                &["-c", "head -c 2097152 /dev/zero | tr '\\0' 'a'"],
                std::time::Duration::from_secs(5),
            )
            .expect("oversized output drained, not timed out");
            assert!(started.elapsed() < std::time::Duration::from_secs(5));
            assert!(output.status.success());
            assert_eq!(output.stdout.len(), RUN_COMMAND_STDOUT_CAP);
            assert!(output.stdout.iter().all(|b| *b == b'a'));
        }
    }

    #[cfg(unix)]
    #[test]
    fn round21_run_command_timeout_descendant_holding_pipe() {
        // Round 21, simple item 2: the child exits at once
        // but its background descendant inherits the stdout
        // pipe and holds EOF open for 4s. The 500ms hard
        // deadline must still bound the call (None, without
        // waiting for the reader) — the old bare
        // reader.join() returned Some after ~4s. The 2s
        // bound is a generous scheduling margin, still far
        // below the descendant's 4s hold.
        let started = std::time::Instant::now();
        let output = run_command_timeout(
            std::path::Path::new("/bin/sh"),
            &["-c", "sleep 4 & exit 0"],
            std::time::Duration::from_millis(500),
        );
        assert!(output.is_none(), "deadline expiry is None, not output");
        assert!(
            started.elapsed() < std::time::Duration::from_secs(2),
            "returned in {:?}, descendant holds pipe for 4s",
            started.elapsed()
        );
    }

    #[test]
    fn round9_window_guards_source_contracts() {
        // Round 9, medium item 4 + suspected item 12: guards
        // that need a live window to exercise — ordering in
        // source is the fix (same style as round 8).
        let src = normalized_source(include_str!("lib.rs"));
        let segment = |name: &str, len: usize| {
            let start = src
                .find(&format!("fn {name}("))
                .unwrap_or_else(|| panic!("{name}"));
            let mut end = (start + len).min(src.len());
            while !src.is_char_boundary(end) {
                end -= 1;
            }
            &src[start..end]
        };
        let scale = segment("apply_widget_scale_capped", 2500);
        assert!(
            scale.find("window_minimized_or_sentinel").unwrap()
                < scale.find("window.set_size").unwrap(),
            "scale guard before set_size"
        );
        let settings = segment("open_settings_window", 7000);
        assert!(settings.contains("window_alive"));
        assert!(settings.contains("window.destroy()"));
        // Startup clamp: guard decides the monitor before the
        // startup set_size/set_position block.
        let run_start = src.find("pub fn run()").unwrap();
        let startup = &src[run_start..];
        let guard = startup
            .find("window_minimized_or_sentinel(&window)")
            .expect("startup guard");
        let set_size = startup[guard..].find("window.set_size").unwrap() + guard;
        assert!(guard < set_size);
    }

    #[test]
    fn partial_permanent_error_still_gets_bounded_retry_chain() {
        // Round 7, simple item: one month succeeded, the
        // other failed permanently — the partial cache must
        // not stay partial with no retry chain. A permanent
        // FULL failure still gets no chain.
        for code in ["not_found", "bad_request", "invalid_location"] {
            assert!(
                partial_fetch_retry_delay(&default_location(), Some(code), 0).is_some(),
                "{code}"
            );
            assert_eq!(
                partial_fetch_retry_delay(&default_location(), Some(code), BG_PARTIAL_MAX_RETRIES),
                None,
                "{code} past bound"
            );
            assert_eq!(
                fetch_retry_delay(&default_location(), Some(code), 0),
                None,
                "{code} full"
            );
        }
        // Transient partial codes keep their normal delays.
        assert_eq!(
            partial_fetch_retry_delay(&default_location(), Some("offline"), 0),
            fetch_retry_delay(&default_location(), Some("offline"), 0)
        );
    }

    #[test]
    fn guarded_user_save_refused_while_import_holds_slot() {
        // Round 7, item 13: the import-slot check inside
        // update_settings_guarded (under cache_lock) refuses
        // a user save landing after the import claimed the
        // slot, while internal bookkeeping still lands.
        let dir = std::env::temp_dir().join(format!("meeqat-import-toctou-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        let _guard = claim_settings_transfer(&state, "import").unwrap();
        assert_eq!(
            update_settings_guarded(&state, |s| s.scale = 1.9).unwrap_err(),
            "import_in_progress"
        );
        assert_eq!(
            set_tracking_enabled_in(&state, true, 0).unwrap_err(),
            "import_in_progress"
        );
        // Internal dedupe/bookkeeping writes still persist.
        update_settings_guarded_internal(&state, |s| {
            s.reminder_last = Some("2026-12-23:fajr".into())
        })
        .unwrap();
        let settings = state.store.load_settings();
        assert_ne!(settings.scale, 1.9);
        assert!(!settings.tracking_enabled);
        assert_eq!(settings.reminder_last.as_deref(), Some("2026-12-23:fajr"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn alert_permission_only_on_transition_and_never_blocks_section() {
        // Round 5, item 4.
        // Already on, re-save (permission revoked in OS):
        // no request happened (granted=None), stays on, no error.
        assert_eq!(resolve_alert_notification(true, true, None), (true, None));
        // Off -> on granted.
        assert_eq!(
            resolve_alert_notification(false, true, Some(true)),
            (true, None)
        );
        // Off -> on denied: stays off, reason reported, and
        // the caller still saves the rest of the section.
        assert_eq!(
            resolve_alert_notification(false, true, Some(false)),
            (false, Some("permission_denied".to_string()))
        );
        // Turning off never requests.
        assert_eq!(resolve_alert_notification(true, false, None), (false, None));
        assert_eq!(
            resolve_alert_notification(false, false, None),
            (false, None)
        );
    }

    #[test]
    fn settings_transfer_slot_is_exclusive() {
        // Round 5, item 5: export/import share one slot.
        let mut slot: Option<&'static str> = None;
        assert!(claim_settings_transfer_in(&mut slot, "import").is_ok());
        assert_eq!(
            claim_settings_transfer_in(&mut slot, "import"),
            Err("import_in_progress".to_string())
        );
        assert_eq!(
            claim_settings_transfer_in(&mut slot, "export"),
            Err("import_in_progress".to_string())
        );
        slot = None;
        assert!(claim_settings_transfer_in(&mut slot, "export").is_ok());
        assert_eq!(
            claim_settings_transfer_in(&mut slot, "export"),
            Err("export_in_progress".to_string())
        );
        assert_eq!(
            claim_settings_transfer_in(&mut slot, "import"),
            Err("export_in_progress".to_string())
        );
    }

    #[test]
    fn permanent_fetch_errors_do_not_walk_retry_chain() {
        // Round 5, simple item.
        for code in ["not_found", "bad_request", "invalid_location"] {
            assert_eq!(
                fetch_retry_delay(&default_location(), Some(code), 0),
                None,
                "{code}"
            );
        }
        // bad_response: short chain only.
        assert!(fetch_retry_delay(&default_location(), Some("bad_response"), 0).is_some());
        assert!(fetch_retry_delay(&default_location(), Some("bad_response"), 1).is_some());
        assert_eq!(
            fetch_retry_delay(&default_location(), Some("bad_response"), 2),
            None
        );
        // Transient codes keep the bounded chain.
        for code in [
            "offline",
            "timeout",
            "dns_error",
            "tls_error",
            "network_error",
            "server_error",
        ] {
            assert!(
                fetch_retry_delay(&default_location(), Some(code), 0).is_some(),
                "{code}"
            );
            assert_eq!(
                fetch_retry_delay(&default_location(), Some(code), BG_PARTIAL_MAX_RETRIES),
                None,
                "{code} past bound"
            );
        }
        // Rate limited backs off longer than plain transient.
        assert!(
            fetch_retry_delay(&default_location(), Some("rate_limited"), 0).unwrap()
                > fetch_retry_delay(&default_location(), Some("offline"), 0).unwrap()
        );
        // Local IO failure (None) is transient.
        assert!(fetch_retry_delay(&default_location(), None, 0).is_some());
    }

    #[test]
    fn dangerous_shortcuts_round5_mirror() {
        // Round 5, simple item: the remaining OS/app combos,
        // refused on the parsed shortcut.
        for accel in [
            "Ctrl+Tab",
            "Ctrl+Shift+Tab",
            "Control+Tab",
            "Ctrl+Escape",
            "Ctrl+Esc",
            "Alt+Escape",
            "Alt+Esc",
            "Ctrl+Equal",
            "Ctrl+=",
            "Ctrl+Minus",
            "Ctrl+-",
            "Ctrl+Digit0",
            "Ctrl+0",
            "Ctrl+Alt+L",
            "Ctrl+Alt+T",
            "Ctrl+Alt+F1",
            "Ctrl+Alt+F4",
            "Ctrl+Alt+F12",
            // Round 6, simple item.
            "Ctrl+Alt+Tab",
            "Ctrl+NumpadAdd",
            "Ctrl+NumpadSubtract",
            "Ctrl+Numpad0",
            "Ctrl+Super+Escape",
        ] {
            assert!(validate_shortcut(accel).is_err(), "{accel} must be refused");
        }
        for accel in [
            "Ctrl+Alt+M",
            "Ctrl+Shift+M",
            "Alt+Shift+M",
            "Ctrl+Alt+Shift+M",
        ] {
            assert!(
                validate_shortcut(accel).unwrap().is_some(),
                "{accel} must pass"
            );
        }
        // Import neutralization disables them too.
        let mut imported = Settings {
            shortcut_toggle: "Ctrl+Tab".into(),
            shortcut_stop: "Ctrl+Alt+T".into(),
            ..Settings::default()
        };
        let notes = neutralize_imported_shortcuts(&mut imported, "en");
        assert_eq!(imported.shortcut_toggle, SHORTCUT_DISABLED);
        assert_eq!(imported.shortcut_stop, SHORTCUT_DISABLED);
        assert_eq!(notes.len(), 2);
    }

    #[test]
    fn update_version_prerelease_and_build_together() {
        // Round 5, simple item.
        assert!(valid_update_version("1.2.3-beta.1+build.5"));
        assert!(!valid_update_version("v1.2.3+build"));
        assert!(valid_update_version("1.2.3+build"));
        assert!(!valid_update_version("1.2.3-01"));
        assert!(valid_update_version("1.2.3-rc-1"));
        assert!(!valid_update_version("1.2.3-"));
        assert!(!valid_update_version("1.2.3+"));
        assert!(!valid_update_version("1.2.3-beta..1"));
        assert!(!valid_update_version("1.2.3+build+more"));
        assert!(!valid_update_version("1.2.3-beta+build; rm"));
    }

    #[test]
    fn autostart_stale_path_repaired_os_optout_respected() {
        // Round 5, item 9.
        let current = "/home/user/apps/meeqat";
        let stale = AutostartEntry::Present {
            cells: vec![AutostartCell {
                scope: AutostartScope::User,
                target: Some("/old/place/meeqat".into()),
                explicitly_disabled: false,
            }],
        };
        // Moved copy: repair even though registered before.
        assert_eq!(
            autostart_startup_action(true, true, &stale, current, false),
            AutostartStartupAction::Repair
        );
        // Same path: nothing to do.
        let fresh = AutostartEntry::Present {
            cells: vec![AutostartCell {
                scope: AutostartScope::User,
                target: Some(current.into()),
                explicitly_disabled: false,
            }],
        };
        assert_eq!(
            autostart_startup_action(true, true, &fresh, current, false),
            AutostartStartupAction::None
        );
        // Explicit OS opt-out wins over a stale path.
        let opted_out = AutostartEntry::Present {
            cells: vec![AutostartCell {
                scope: AutostartScope::User,
                target: Some("/old/place/meeqat".into()),
                explicitly_disabled: true,
            }],
        };
        assert_eq!(
            autostart_startup_action(true, true, &opted_out, current, false),
            AutostartStartupAction::RespectOsOptOut
        );
        assert_eq!(
            autostart_startup_action(true, false, &opted_out, current, false),
            AutostartStartupAction::RespectOsOptOut
        );
        // Deleted entry after registration: respected.
        assert_eq!(
            autostart_startup_action(true, true, &AutostartEntry::Missing, current, false),
            AutostartStartupAction::None
        );
        // First run: register.
        assert_eq!(
            autostart_startup_action(true, false, &AutostartEntry::Missing, current, false),
            AutostartStartupAction::Register
        );
        // Preference off: startup repair never registers.
        assert_eq!(
            autostart_startup_action(false, false, &stale, current, false),
            AutostartStartupAction::None
        );
        // Windows/macOS path comparison: case/separator-insensitive.
        assert!(!autostart_target_stale(
            r#""C:\Apps\Meeqat.exe""#,
            r"c:/apps/meeqat.exe",
            true
        ));
        assert!(autostart_target_stale(
            r"C:\Old\Meeqat.exe",
            r"C:\Apps\Meeqat.exe",
            true
        ));
    }

    #[test]
    fn autostart_entry_parsers() {
        // Round 5, item 9: entry formats per platform.
        let desktop =
            "[Desktop Entry]\nType=Application\nExec=\"/opt/My Apps/meeqat\" \nTerminal=false";
        assert_eq!(
            parse_desktop_exec(desktop).as_deref(),
            Some("/opt/My Apps/meeqat")
        );
        assert_eq!(
            parse_desktop_exec("[Desktop Entry]\nExec=/usr/bin/meeqat").as_deref(),
            Some("/usr/bin/meeqat")
        );
        // Round 11, simple item 4: only [Desktop Entry]
        // keys count (bare/other-section keys do not).
        assert!(desktop_entry_disabled("[Desktop Entry]\nHidden=true"));
        assert!(desktop_entry_disabled(
            "[Desktop Entry]\nX-GNOME-Autostart-enabled=false"
        ));
        assert!(!desktop_entry_disabled("[Desktop Entry]\nHidden=false"));
        assert!(!desktop_entry_disabled("Hidden=true"));

        let plist = "<dict><key>Label</key><string>Meeqat</string>                     <key>ProgramArguments</key><array>                     <string>/Applications/Meeqat.app/Contents/MacOS/meeqat</string>                     </array><key>RunAtLoad</key><true/></dict>";
        assert_eq!(
            parse_plist_program(plist).as_deref(),
            Some("/Applications/Meeqat.app/Contents/MacOS/meeqat")
        );
        assert!(!plist_entry_disabled(plist));
        assert!(plist_entry_disabled(
            "<key>Disabled</key>\n<true/><key>ProgramArguments</key>"
        ));

        let reg = "\r\nHKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    Meeqat    REG_SZ    \"C:\\Apps\\Meeqat.exe\"\r\n";
        let command = parse_reg_query_value(reg, "Meeqat").unwrap();
        assert_eq!(
            windows_command_target(&command).as_deref(),
            Some(r"C:\Apps\Meeqat.exe")
        );
        assert_eq!(
            windows_command_target(r"C:\Apps\Meeqat.exe --flag").as_deref(),
            Some(r"C:\Apps\Meeqat.exe")
        );
        // Round 18, medium: Unicode case conversion changes
        // byte lengths (İ grows, K shrinks), so searching a
        // lowercased copy and slicing the original panicked
        // at startup on unquoted paths like these.
        assert_eq!(
            windows_command_target(r"C:\Users\İbrahim\AppData\meeqat.exe --flag").as_deref(),
            Some(r"C:\Users\İbrahim\AppData\meeqat.exe")
        );
        assert_eq!(
            windows_command_target(r"C:\Users\Kevin\AppData\meeqat.EXE --flag").as_deref(),
            Some(r"C:\Users\Kevin\AppData\meeqat.EXE")
        );
        // StartupApproved: enabled = last 8 bytes zero.
        assert!(!startup_approved_disabled("020000000000000000000000"));
        assert!(startup_approved_disabled("03000000A1B2C3D4E5F60708"));
        // Round 18, medium (adjacent): a non-ASCII value must
        // not panic on a mid-character 2-byte slice.
        assert!(!startup_approved_disabled("0İ00000000000000000000"));
        assert!(!startup_approved_disabled("K000000000000000000000"));
    }

    #[test]
    fn import_fingerprint_ignores_system_bookkeeping() {
        // Round 5, simple item: scale debounce saves,
        // autostart registration bookkeeping, and a background
        // saved-location confirmation do not abort an import;
        // a sync to a different place still does.
        let base = Settings::default();
        let mut changed = base.clone();
        changed.scale = 1.7;
        changed.autostart_registered = true;
        assert_eq!(settings_fingerprint(&changed), settings_fingerprint(&base));

        let provisional =
            SavedLocation::from_coords(30.4668, 31.1848, "Africa/Cairo".into(), true).unwrap();
        let mut confirmed = provisional.clone();
        confirmed.name = "Benha, Egypt".into();
        confirmed.timezone_provisional = false;
        confirmed.country = Some("Egypt".into());
        let mut a = base.clone();
        a.saved_location = Some(provisional);
        let mut b = base.clone();
        b.saved_location = Some(confirmed);
        assert_eq!(settings_fingerprint(&a), settings_fingerprint(&b));
        // Different place: fingerprint differs.
        let elsewhere =
            SavedLocation::from_coords(24.7136, 46.6753, "Asia/Riyadh".into(), false).unwrap();
        b.saved_location = Some(elsewhere);
        assert_ne!(settings_fingerprint(&a), settings_fingerprint(&b));
        // Real user change still differs.
        let mut c = base.clone();
        c.offsets.fajr = 3;
        assert_ne!(settings_fingerprint(&c), settings_fingerprint(&base));
    }

    #[test]
    fn import_post_apply_never_overwrites_newer_user_change() {
        // Round 5, simple item.
        let imported = Settings {
            autostart: true,
            tray_visible: true,
            language: "en".into(),
            scale: 1.2,
            ..Settings::default()
        };
        // Nothing changed after apply: all steps run with the
        // imported values.
        let plan = import_post_apply_plan(&imported, &imported);
        assert!(plan.apply_autostart && plan.apply_tray && plan.register_shortcuts);
        assert!(import_post_step_still_valid(
            "resize", &imported, &imported, true, true
        ));
        // User toggled autostart off + resized + switched
        // language after the apply: those steps are skipped /
        // use the current values instead.
        let mut current = imported.clone();
        current.autostart = false;
        current.scale = 0.8;
        current.language = "ar".into();
        current.shortcut_toggle = "Ctrl+Alt+K".into();
        let plan = import_post_apply_plan(&current, &imported);
        assert!(!plan.apply_autostart);
        assert!(plan.apply_tray);
        assert!(!plan.register_shortcuts);
        // Round 6, item 3: per-step re-validation — the
        // resized scale skips resize, the language change
        // does not cancel the tray step, and a stale
        // generation / finished import skips everything.
        assert!(!import_post_step_still_valid(
            "resize", &current, &imported, true, true
        ));
        assert!(import_post_step_still_valid(
            "tray", &current, &imported, true, true
        ));
        assert!(!import_post_step_still_valid(
            "autostart",
            &current,
            &imported,
            true,
            true
        ));
        assert!(!import_post_step_still_valid(
            "tray", &imported, &imported, false, true
        ));
        assert!(!import_post_step_still_valid(
            "tray", &imported, &imported, true, false
        ));
        assert!(import_post_step_still_valid(
            "tray-labels",
            &current,
            &imported,
            true,
            true
        ));
    }

    #[test]
    fn settings_changed_broadcasts_to_all_windows_from_commands() {
        // Round 6, item 1: exactly ONE emit site for
        // settings-changed, and it is app.emit (all windows)
        // inside broadcast_settings_changed — never a
        // main-only emit the settings window cannot hear.
        let src = normalized_source(include_str!("lib.rs"));
        assert_eq!(src.matches("emit(\"settings-changed\"").count(), 1);
        assert!(!src.contains("main.emit(\"settings-changed\""));
        let segment = |name: &str| {
            // "fn {name}(" so set_tracking_prayer matches the
            // command, not the set_tracking_prayer_in core.
            let start = src
                .find(&format!("fn {name}("))
                .unwrap_or_else(|| panic!("{name}"));
            let mut end = (start + 30000).min(src.len());
            while !src.is_char_boundary(end) {
                end -= 1;
            }
            &src[start..end]
        };
        assert!(segment("broadcast_settings_changed").contains("app.emit"));
        // Influential Rust commands broadcast themselves, so
        // no path depends on the frontend notifying.
        for command in [
            "save_settings",
            "set_tracking_prayer",
            "set_tracking_enabled",
            "reset_tracking",
            "set_reminder_enabled",
            "set_alert_settings",
            "set_asr_school",
            "set_calc_method",
            "set_ui_settings",
            "set_feature_settings",
            "set_monitor",
            "sync_location",
            "apply_autostart_locked",
            "apply_tray_visible_locked",
            "notify_settings_changed",
        ] {
            assert!(
                segment(command).contains("broadcast_settings_changed"),
                "{command} must broadcast settings-changed"
            );
        }
        // Save commands refuse during an import (item 3).
        for command in [
            "save_settings",
            "set_autostart",
            "set_tray_visible",
            "set_tracking_prayer",
            "set_tracking_enabled",
            "reset_tracking",
            "set_ui_settings",
            "set_feature_settings",
            "set_alert_settings",
            "set_reminder_enabled",
            "set_monitor",
        ] {
            // Round 12: contract commands refuse via the
            // expected-count guard (which itself checks
            // ensure_not_importing inside cache_lock, below).
            let seg = segment(command);
            assert!(
                seg.contains("ensure_not_importing")
                    || seg.contains("update_settings_guarded_expected")
                    || seg.contains("apply_autostart_counted")
                    || seg.contains("apply_tray_visible_counted")
                    || seg.contains("set_tracking_prayer_in")
                    || seg.contains("set_tracking_enabled_in")
                    || seg.contains("reset_tracking_in"),
                "{command} must respect import_in_progress"
            );
        }
        // The expected-count guard itself refuses during an
        // import and on a moved counter (round 12).
        let guard_start = src
            .find("fn update_settings_guarded_expected_checked")
            .unwrap();
        let guard = &src[guard_start..(guard_start + 1200).min(src.len())];
        assert!(guard.contains("check_import_count"));
        assert!(guard.contains("ensure_not_importing"));
        // Partial import runs post-apply before returning
        // its error (item 3).
        let import = segment("import_settings");
        let post = import.find("run_import_post_apply").unwrap();
        let partial_return = import
            .find("import_partial_settings_applied_cache_save_failed")
            .unwrap();
        assert!(post < partial_return);
        // ShellState is generation-stamped from the snapshot
        // (item 2).
        assert!(segment("shell_state").contains("next_payload_generation"));
    }

    #[test]
    fn owner_slot_only_owner_releases() {
        // Round 6, items 4/9: notify worker + recreating
        // claims. A finishing worker cannot clear a
        // successor's claim; two owners cannot coexist.
        let slot = std::sync::atomic::AtomicU64::new(0);
        assert!(claim_owner_slot(&slot, 1));
        assert!(!claim_owner_slot(&slot, 2));
        assert!(!release_owner_slot(&slot, 2));
        assert_eq!(slot.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert!(release_owner_slot(&slot, 1));
        assert!(claim_owner_slot(&slot, 2));
        // Drop guard releases only its own token, even on
        // panic unwind.
        let slot2 = std::sync::atomic::AtomicU64::new(0);
        assert!(claim_owner_slot(&slot2, 5));
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = OwnerGuard {
                slot: &slot2,
                token: 5,
            };
            panic!("boom");
        }));
        assert!(outcome.is_err());
        assert_eq!(slot2.load(std::sync::atomic::Ordering::SeqCst), 0);
    }

    #[test]
    fn bg_gate_release_requires_ownership() {
        // Round 6, item 9: a dead waiter releasing its old
        // token must not free a newer claim's gate.
        let mut gate = std::collections::BTreeMap::new();
        let now = std::time::Instant::now();
        assert_eq!(claim_bg_fetch_in(&mut gate, "k", now, 1), Some(1));
        // Owner releases to a retry deadline; a newer claim
        // takes over after it.
        assert!(release_bg_fetch_in(
            &mut gate,
            "k",
            now,
            std::time::Duration::from_secs(60),
            1
        ));
        let later = now + std::time::Duration::from_secs(61);
        assert_eq!(claim_bg_fetch_in(&mut gate, "k", later, 2), Some(2));
        // The dead waiter's late release is refused and the
        // newer claim's deadline stands.
        assert!(!release_bg_fetch_in(
            &mut gate,
            "k",
            later,
            std::time::Duration::ZERO,
            1
        ));
        assert_eq!(claim_bg_fetch_in(&mut gate, "k", later, 3), None);
    }

    #[test]
    fn server_error_retry_respects_retry_after_hint() {
        // Round 6, item 10: 503's Retry-After raises the
        // delay like 429's, so the chain does not burn
        // inside the cooldown.
        let hint = std::time::Duration::from_secs(1800);
        assert_eq!(
            fetch_retry_delay_with_hint(Some("server_error"), 0, hint),
            Some(hint)
        );
        assert_eq!(
            fetch_retry_delay_with_hint(Some("rate_limited"), 0, hint),
            Some(hint)
        );
        // No hint: plain backoff for server_error.
        assert_eq!(
            fetch_retry_delay_with_hint(Some("server_error"), 0, std::time::Duration::ZERO),
            Some(partial_retry_delay(0))
        );
    }

    #[test]
    fn autostart_cells_repaired_per_scope() {
        // Round 6, item 7.
        let current = r"C:\Apps\Meeqat.exe";
        let cell = |scope, target: Option<&str>, disabled| AutostartCell {
            scope,
            target: target.map(str::to_string),
            explicitly_disabled: disabled,
        };
        let present = |cells| AutostartEntry::Present { cells };
        // Present but no readable target: repaired even
        // though registration succeeded before.
        assert_eq!(
            autostart_startup_action(
                true,
                true,
                &present(vec![cell(AutostartScope::User, None, false)]),
                current,
                true
            ),
            AutostartStartupAction::Repair
        );
        // Unknown entry: repaired, not trusted.
        assert_eq!(
            autostart_startup_action(true, true, &AutostartEntry::Unknown, current, true),
            AutostartStartupAction::Repair
        );
        // HKCU disabled + HKLM stale: the disabled cell does
        // not block repairing the other.
        assert_eq!(
            autostart_startup_action(
                true,
                true,
                &present(vec![
                    cell(AutostartScope::User, Some(current), true),
                    cell(AutostartScope::System, Some(r"C:\Old\Meeqat.exe"), false),
                ]),
                current,
                true
            ),
            AutostartStartupAction::Repair
        );
        // HKLM disabled + HKCU stale: repaired too.
        assert_eq!(
            autostart_startup_action(
                true,
                true,
                &present(vec![
                    cell(AutostartScope::User, Some(r"C:\Old\Meeqat.exe"), false),
                    cell(AutostartScope::System, Some(current), true),
                ]),
                current,
                true
            ),
            AutostartStartupAction::Repair
        );
        // Stale HKLM alone beside a current HKCU: no repair
        // loop every boot (logged instead).
        let stale_system = present(vec![
            cell(AutostartScope::User, Some(current), false),
            cell(AutostartScope::System, Some(r"C:\Old\Meeqat.exe"), false),
        ]);
        assert_eq!(
            autostart_startup_action(true, true, &stale_system, current, true),
            AutostartStartupAction::None
        );
        assert!(autostart_has_stale_system_cell(
            &stale_system,
            current,
            true
        ));
        // Stale HKLM with NO user cell: repaired once (the
        // rewrite creates the current user entry).
        assert_eq!(
            autostart_startup_action(
                true,
                true,
                &present(vec![cell(
                    AutostartScope::System,
                    Some(r"C:\Old\Meeqat.exe"),
                    false
                )]),
                current,
                true
            ),
            AutostartStartupAction::Repair
        );
        // All cells disabled: opt-out respected.
        assert_eq!(
            autostart_startup_action(
                true,
                true,
                &present(vec![
                    cell(AutostartScope::User, Some(r"C:\Old\Meeqat.exe"), true),
                    cell(AutostartScope::System, Some(r"C:\Old\Meeqat.exe"), true),
                ]),
                current,
                true
            ),
            AutostartStartupAction::RespectOsOptOut
        );
    }

    #[test]
    fn desktop_exec_two_layer_escaping_round_trips() {
        // Round 6, item 7: writer codewords (auto-launch):
        // backslash -> 4, " ` $ -> 2 + char, % -> %%.
        assert_eq!(
            parse_desktop_exec(
                r#"[Desktop Entry]
Exec="/opt/a\\\\b/meeqat""#
            )
            .as_deref(),
            Some(r"/opt/a\b/meeqat")
        );
        assert_eq!(
            parse_desktop_exec(
                r#"[Desktop Entry]
Exec="/opt/a\\\\\\"b/meeqat""#
            )
            .as_deref(),
            Some(r#"/opt/a\"b/meeqat"#)
        );
        assert_eq!(
            parse_desktop_exec(
                r#"[Desktop Entry]
Exec="/opt/100%%/meeqat""#
            )
            .as_deref(),
            Some("/opt/100%/meeqat")
        );
        assert_eq!(
            parse_desktop_exec(
                r#"[Desktop Entry]
Exec="/opt/\\$x/meeqat""#
            )
            .as_deref(),
            Some("/opt/$x/meeqat")
        );
        // Windows timezone names map conservatively.
        assert_eq!(
            windows_timezone_to_iana("Egypt Standard Time"),
            Some("Africa/Cairo")
        );
        // Round 30, simple item 6: the three lookalike Arab
        // zones pin to their CLDR/Microsoft primaries —
        // Arabic = Baghdad, Arab = Riyadh, Arabian = Dubai.
        assert_eq!(
            windows_timezone_to_iana("Arabic Standard Time"),
            Some("Asia/Baghdad")
        );
        assert_eq!(
            windows_timezone_to_iana("Arab Standard Time"),
            Some("Asia/Riyadh")
        );
        assert_eq!(
            windows_timezone_to_iana("Arabian Standard Time"),
            Some("Asia/Dubai")
        );
        assert_eq!(windows_timezone_to_iana("Customized Time Zone"), None);
    }

    #[test]
    fn settings_schema_validation_rejects_planted_object() {
        // Round 6, item 12.
        assert!(!settings_text_matches_schema(r#"{"x":1}"#));
        assert!(!settings_text_matches_schema(r#"{"language":"en"}"#));
        assert!(!settings_text_matches_schema("not json"));
        assert!(settings_text_matches_schema(
            &serde_json::to_string(&Settings::default()).unwrap()
        ));
        let mut wrong_type = serde_json::to_value(Settings::default()).unwrap();
        wrong_type["scale"] = serde_json::json!("big");
        assert!(!settings_text_matches_schema(&wrong_type.to_string()));
        let mut out_of_range = serde_json::to_value(Settings::default()).unwrap();
        out_of_range["asr_school"] = serde_json::json!(7);
        assert!(!settings_text_matches_schema(&out_of_range.to_string()));
    }

    #[test]
    fn notification_title_and_saved_country_correction() {
        // Round 6, simple items.
        assert_eq!(notification_title("ar"), "ميقات");
        assert_eq!(notification_title("en"), "Meeqat");
        assert_eq!(notification_title("fr"), "Meeqat");
        assert_eq!(notification_title("ur"), "میقات");
        // Saved country contradicting its timezone is
        // corrected like fetch_hint: Riyadh coords with a
        // wrong "egypt" country pick the Saudi method (4),
        // not Egypt (5).
        let mut saved =
            SavedLocation::from_coords(24.7136, 46.6753, "Asia/Riyadh".into(), false).unwrap();
        saved.country = Some("egypt".into());
        let payload = saved_location_payload(&saved, &Settings::default(), 3);
        assert_eq!(payload.method, 4);
    }

    #[test]
    fn dedupe_inflight_claim_is_exclusive() {
        // Round 6, simple item: one in-flight owner per key;
        // dropping the claim frees it for the persisted
        // marker check to govern.
        let dir = std::env::temp_dir().join(format!("meeqat-inflight-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        assert!(claim_dedupe_inflight(&state, "reminder:2026-12-23:fajr"));
        assert!(!claim_dedupe_inflight(&state, "reminder:2026-12-23:fajr"));
        {
            let _claim = DedupeClaim::new(&state, "reminder:2026-12-23:fajr".into());
        }
        assert!(claim_dedupe_inflight(&state, "reminder:2026-12-23:fajr"));
        // Round 7, item 12: a retained claim (marker persist
        // failed after the notification fired) stays claimed
        // after drop, so no retry repeats it this session.
        {
            let mut claim = DedupeClaim::new(&state, "reminder:2026-12-23:fajr".into());
            claim.retain();
        }
        assert!(!claim_dedupe_inflight(&state, "reminder:2026-12-23:fajr"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round12_expected_import_count_guard() {
        let dir = std::env::temp_dir().join(format!("meeqat-r12-count-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        // Save started before an import applied (count 0),
        // import lands (count 1): stale section refused.
        state
            .import_applied_count
            .store(1, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(
            update_settings_guarded_expected(&state, 0, |s| s.adhan_enabled = false).unwrap_err(),
            "superseded"
        );
        assert!(state.store.load_settings().adhan_enabled);
        // Probe refusal keeps its frontend code.
        assert_eq!(
            update_settings_guarded_expected_checked(&state, 0, "import_applied", |s| {
                s.scale = 2.0;
                Ok(())
            })
            .unwrap_err(),
            "import_applied"
        );
        // Save started after the import carries count 1: lands.
        update_settings_guarded_expected(&state, 1, |s| s.adhan_enabled = false).unwrap();
        assert!(!state.store.load_settings().adhan_enabled);
        // Tracking with a stale count is refused too.
        assert_eq!(
            set_tracking_enabled_in(&state, true, 0).unwrap_err(),
            "superseded"
        );
        set_tracking_enabled_in(&state, true, 1).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round12_desktop_exec_and_hidden_spec() {
        // Exec only from [Desktop Entry]; last duplicate wins.
        assert_eq!(
            parse_desktop_exec(
                "[Desktop Action x]\nExec=/bin/wrong\n[Desktop Entry]\nExec=/bin/right"
            ),
            Some("/bin/right".to_string())
        );
        assert_eq!(parse_desktop_exec("Exec=/bin/bare"), None);
        assert_eq!(
            parse_desktop_exec("[Desktop Entry]\nExec=/bin/first\nExec=/bin/last"),
            Some("/bin/last".to_string())
        );
        // Hidden spec-exact: case and literal value matter,
        // duplicates last-wins.
        assert!(!desktop_entry_disabled("[Desktop Entry]\nhidden=true"));
        assert!(!desktop_entry_disabled("[Desktop Entry]\nHidden=TRUE"));
        assert!(!desktop_entry_disabled(
            "[Desktop Entry]\nHidden=true\nHidden=false"
        ));
        assert!(desktop_entry_disabled(
            "[Desktop Entry]\nHidden=false\nHidden=true"
        ));
        assert!(!desktop_entry_disabled(
            "[Desktop Entry]\nX-GNOME-Autostart-enabled=FALSE"
        ));
    }

    #[cfg(unix)]
    #[test]
    fn round12_autostart_symlink_and_export_target() {
        let dir = std::env::temp_dir().join(format!("meeqat-r12-links-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // Dangling autostart symlink kept (dotfiles).
        let entry = dir.join("Meeqat.desktop");
        std::os::unix::fs::symlink(dir.join("dotfiles.desktop"), &entry).unwrap();
        clear_non_regular_autostart_entry(&entry).unwrap();
        assert!(std::fs::symlink_metadata(&entry)
            .unwrap()
            .file_type()
            .is_symlink());
        std::fs::remove_file(&entry).unwrap();
        // Symlink to FIFO: link unlinked, FIFO target kept.
        let fifo = dir.join("fifo");
        assert!(std::process::Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .unwrap()
            .success());
        std::os::unix::fs::symlink(&fifo, &entry).unwrap();
        clear_non_regular_autostart_entry(&entry).unwrap();
        assert!(!entry.exists() && fifo.exists());
        // Export onto a FIFO is refused, never replaced.
        assert_eq!(
            export_write_atomic(&fifo, b"{}").unwrap_err(),
            "export_target_not_regular_file"
        );
        assert!(fifo.exists());
        // Export through a symlink preserves it.
        let target = dir.join("backup.json");
        std::fs::write(&target, "old").unwrap();
        let link = dir.join("link.json");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        export_write_atomic(&link, b"new").unwrap();
        assert!(std::fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "new");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round12_export_backup_never_null_and_dedupe_scoped() {
        let backup = build_export_backup(&Settings::default(), None).unwrap();
        assert!(backup.is_object());
        assert!(backup.get("settings").is_some_and(|v| v.is_object()));
        // Dedupe keys differ by place/timezone, legacy matches.
        let benha = Settings {
            saved_location: SavedLocation::from_coords(
                30.4668,
                31.1848,
                "Africa/Cairo".into(),
                false,
            )
            .ok(),
            ..Settings::default()
        };
        let riyadh = Settings {
            saved_location: SavedLocation::from_coords(
                24.7136,
                46.6753,
                "Asia/Riyadh".into(),
                false,
            )
            .ok(),
            ..Settings::default()
        };
        let (key_a, legacy) = prayer_dedupe_keys(&benha, None, "2026-12-23", "fajr", false);
        let (key_b, _) = prayer_dedupe_keys(&riyadh, None, "2026-12-23", "fajr", false);
        assert_ne!(key_a, key_b);
        assert_eq!(legacy, "2026-12-23:fajr");
        assert!(dedupe_marker_matches(Some(&legacy), &key_a, &legacy));
        assert!(!dedupe_marker_matches(Some(&key_b), &key_a, &legacy));
        assert!(key_a.len() <= 64);
        // The scoped marker survives clean() via parse.
        let parsed = cache::parse_settings(&format!(r#"{{"adhan_last":"{key_a}"}}"#));
        assert_eq!(parsed.adhan_last.as_deref(), Some(key_a.as_str()));
    }

    #[test]
    fn round12_update_compare_notes_cap_and_error_bound() {
        use std::cmp::Ordering;
        assert_eq!(
            compare_update_versions("1.2.4", "1.2.3"),
            Some(Ordering::Greater)
        );
        assert_eq!(
            compare_update_versions("1.2.3", "1.2.4"),
            Some(Ordering::Less)
        );
        assert_eq!(
            compare_update_versions("1.2.3", "1.2.3+build"),
            Some(Ordering::Equal)
        );
        assert_eq!(
            compare_update_versions("1.2.3-beta.1", "1.2.3"),
            Some(Ordering::Less)
        );
        assert_eq!(compare_update_versions("junk", "1.2.3"), None);
        let capped = cap_update_notes(Some("x".repeat(20_000))).unwrap();
        assert!(capped.chars().count() <= MAX_UPDATE_NOTES_CHARS + 1);
        let bounded = bounded_error_text(&format!("a\nb\u{202e}{}", "x".repeat(500)));
        assert!(bounded.chars().count() <= 121);
        assert!(!bounded.contains('\n') && !bounded.contains('\u{202e}'));
        // Monitor fallback names in all languages.
        assert_eq!(monitor_display_names(&[None], "ur"), vec!["اسکرین 1"]);
        assert_eq!(monitor_display_names(&[None], "id"), vec!["Layar 1"]);
        assert_eq!(monitor_display_names(&[None], "tr"), vec!["Ekran 1"]);
        assert_eq!(monitor_display_names(&[None], "fr"), vec!["Écran 1"]);
    }

    #[test]
    fn round22_update_download_cap_settles_ready_and_length() {
        // Round 22, simple item 2: the final chunk can
        // cross the 512MiB cap and complete the download in
        // the same poll; that Ready(Ok(bytes)) must resolve
        // to the too-large error, not reach the installer.
        use std::task::Poll;
        let ready_ok: Poll<Result<Vec<u8>, String>> = Poll::Ready(Ok(vec![0u8; 8]));
        assert_eq!(
            settle_update_download_poll(true, ready_ok),
            Poll::Ready(Err("update_download_too_large".to_string()))
        );
        // Overflow also wins over a download error and over
        // Pending (the pre-existing Pending behaviour).
        let ready_err: Poll<Result<Vec<u8>, String>> = Poll::Ready(Err("boom".into()));
        assert_eq!(
            settle_update_download_poll(true, ready_err),
            Poll::Ready(Err("update_download_too_large".to_string()))
        );
        let pending: Poll<Result<Vec<u8>, String>> = Poll::Pending;
        assert_eq!(
            settle_update_download_poll(true, pending),
            Poll::Ready(Err("update_download_too_large".to_string()))
        );
        // Without overflow every poll outcome passes
        // through untouched.
        let ready_ok: Poll<Result<Vec<u8>, String>> = Poll::Ready(Ok(vec![0u8; 8]));
        assert_eq!(
            settle_update_download_poll(false, ready_ok),
            Poll::Ready(Ok(vec![0u8; 8]))
        );
        let ready_err: Poll<Result<Vec<u8>, String>> = Poll::Ready(Err("boom".into()));
        assert_eq!(
            settle_update_download_poll(false, ready_err),
            Poll::Ready(Err("boom".to_string()))
        );
        let pending: Poll<Result<Vec<u8>, String>> = Poll::Pending;
        assert_eq!(settle_update_download_poll(false, pending), Poll::Pending);
        // The post-await length check shares the same
        // boundary: at the cap passes, one byte past it
        // does not.
        assert!(!update_download_exceeds_cap(0));
        assert!(!update_download_exceeds_cap(MAX_UPDATE_DOWNLOAD_BYTES));
        assert!(update_download_exceeds_cap(MAX_UPDATE_DOWNLOAD_BYTES + 1));
    }

    #[test]
    fn round12_fetch_hint_coords_jitter_and_cache_failed_payload() {
        let dir = std::env::temp_dir().join(format!("meeqat-r12-hint-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        state
            .store
            .update_settings(|s| {
                s.saved_location =
                    SavedLocation::from_coords(24.7136, 46.6753, "Asia/Riyadh".into(), false).ok();
            })
            .unwrap();
        // A fresh fix ~1 km away still gets the hint (no
        // corrective second fetch).
        let nearby = Location::Coords {
            latitude: 24.72,
            longitude: 46.68,
        };
        let (_country, tz) = fetch_hint(&state, &nearby);
        assert_eq!(tz.as_deref(), Some("Asia/Riyadh"));
        // CacheFailed payload: saved choice landed, cache
        // write failed — fresh payload, not a failure.
        let fresh = test_cache(default_location());
        let generation = claim_generation_locked(&state);
        state
            .store
            .save_saved_location(SavedLocation::from_cache(&fresh))
            .unwrap();
        let payload = fresh_payload_snapshot(&state, generation, &fresh).unwrap();
        assert_eq!(payload.source, "live");
        assert!(!payload.days.is_empty());
        // A newer generation supersedes it.
        let _newer = claim_generation_locked(&state);
        assert!(fresh_payload_snapshot(&state, generation, &fresh).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round12_minimized_move_quit_and_recreate_contracts() {
        use tauri_plugin_window_state::StateFlags;
        // Quit save: POSITION excluded only while minimized /
        // sentinel; VISIBLE never persisted either way.
        let normal = quit_window_state_flags(false);
        assert!(normal.contains(StateFlags::POSITION));
        assert!(!normal.contains(StateFlags::VISIBLE));
        let minimized = quit_window_state_flags(true);
        assert!(!minimized.contains(StateFlags::POSITION));
        assert!(!minimized.contains(StateFlags::VISIBLE));
        assert!(minimized.contains(StateFlags::SIZE));
        // Monitor fallback names in all six UI languages.
        for (lang, expected) in [
            ("ar", "شاشة 1"),
            ("en", "Display 1"),
            ("ur", "اسکرین 1"),
            ("id", "Layar 1"),
            ("tr", "Ekran 1"),
            ("fr", "Écran 1"),
        ] {
            assert!(cache::LANGUAGES.contains(&lang), "{lang}");
            assert_eq!(monitor_display_names(&[None], lang), vec![expected]);
        }
        // Guards that need a live window to exercise: ordering
        // in source is the fix (same style as round 9).
        let src = normalized_source(include_str!("lib.rs"));
        let segment = |name: &str, len: usize| {
            let start = src
                .find(&format!("fn {name}("))
                .unwrap_or_else(|| panic!("{name}"));
            let mut end = (start + len).min(src.len());
            while !src.is_char_boundary(end) {
                end -= 1;
            }
            &src[start..end]
        };
        // move_to_monitor: monitor resolved (monitor_not_found)
        // before the minimized guard, unminimize attempted,
        // refusal before any set_position.
        let mv = segment("move_to_monitor", 6000);
        let not_found = mv.find("monitor_not_found").unwrap();
        let guard = mv.find("window_minimized_or_sentinel").unwrap();
        let unminimize = mv.find("window.unminimize()").unwrap();
        let refuse = mv.find("WIDGET_MINIMIZED.into()").unwrap();
        let set_position = mv.find("window\n        .set_position").unwrap();
        assert!(not_found < guard, "monitor resolved before guard");
        assert!(guard < unminimize && unminimize < refuse);
        assert!(refuse < set_position, "refusal before any move");
        // Cross-language pin match: every UI language's
        // fallback names are tried, not just the current one.
        assert!(mv.contains("cache::LANGUAGES.iter()"));
        // Import keeps the pin when the move is deferred.
        let import = segment("run_import_post_apply", 9000);
        assert!(import.contains("e == WIDGET_MINIMIZED"));
        assert!(
            import.find("e == WIDGET_MINIMIZED").unwrap() < import.find("clearing pin").unwrap(),
            "minimized deferral decided before pin clearing"
        );
        // Recreate re-reads settings AFTER the build and
        // applies the fresh scale/monitor, not the snapshot.
        let recreate = segment("recreate_main_window_inner", 6000);
        let build = recreate.find(".build()").unwrap();
        let fresh = recreate
            .find("let fresh = state.store.load_settings();")
            .unwrap();
        assert!(build < fresh, "settings re-read after build");
        assert!(recreate[fresh..].contains("fresh.scale"));
        assert!(recreate[fresh..].contains("fresh.monitor_name"));
        // Quit consults the shared guard before saving.
        let quit = segment("quit_app", 1200);
        assert!(
            quit.find("window_minimized_or_sentinel").unwrap()
                < quit.find("save_window_state").unwrap(),
            "quit guard before save"
        );
    }
    #[test]
    fn round13_shortcut_control_bidi_refused_explicitly() {
        // Round 13 confirmed: sanitizing control/bidi away
        // before parse let the accelerator validate, then
        // the stored original was silently cleared by
        // clean() — disabled with no shortcut_error.
        for accel in [
            "Ctrl+Alt+M\u{202e}",
            "Ctrl+\u{200e}Alt+M",
            "Ctrl+Alt+\u{0007}M",
            "Ctrl\t+Alt+M",
        ] {
            let err = validate_shortcut(accel).unwrap_err();
            assert!(err.contains("invalid_shortcut"), "{accel:?}: {err}");
            assert!(!err.contains('\u{202e}') && !err.contains('\u{200e}'));
        }
        // A NEW such shortcut is refused outright (the save
        // errors and shortcut_error is recorded by the
        // caller), never accepted-then-disabled.
        assert!(resolve_feature_shortcuts(
            "Ctrl+Alt+S",
            "Ctrl+Alt+K",
            "Ctrl+Alt+M\u{202e}",
            "Ctrl+Alt+K"
        )
        .is_err());
        // An unchanged stored one is kept + reported, like
        // any invalid stored value (round 3 item 14).
        let (toggle, _, error) = resolve_feature_shortcuts(
            "Ctrl+Alt+M\u{202e}",
            "Ctrl+Alt+K",
            "Ctrl+Alt+M\u{202e}",
            "Ctrl+Alt+K",
        )
        .unwrap();
        assert_eq!(toggle, "Ctrl+Alt+M\u{202e}");
        assert!(error.unwrap().contains("invalid_shortcut"));
        // Imported: neutralized to disabled WITH a note.
        let mut imported = Settings {
            shortcut_toggle: "Ctrl+Alt+M\u{202e}".into(),
            ..Settings::default()
        };
        let notes = neutralize_imported_shortcuts(&mut imported, "en");
        assert_eq!(imported.shortcut_toggle, SHORTCUT_DISABLED);
        assert!(!notes.is_empty());
        // The clean accelerator still validates.
        assert!(validate_shortcut("Ctrl+Alt+M").unwrap().is_some());
    }

    #[test]
    fn round13_retry_cooldown_is_per_location_at_scheduling() {
        // Round 13 confirmed: fetch_retry_delay used the
        // longest cooldown across ALL locations, so one
        // place's 429/503 delayed another place's retry.
        let cooled = Location::City {
            city: "Round13Cooled".into(),
            country: "Nowhere".into(),
        };
        let other = Location::City {
            city: "Round13Other".into(),
            country: "Nowhere".into(),
        };
        crate::aladhan::record_retry_after_for_test(&cooled, std::time::Duration::from_secs(3600));
        // The cooled place waits out its own cooldown...
        assert!(
            fetch_retry_delay(&cooled, Some("rate_limited"), 0).unwrap()
                > std::time::Duration::from_secs(3500)
        );
        assert!(
            fetch_retry_delay(&cooled, Some("server_error"), 0).unwrap()
                > std::time::Duration::from_secs(3500)
        );
        assert!(
            partial_fetch_retry_delay(&cooled, Some("rate_limited"), 0).unwrap()
                > std::time::Duration::from_secs(3500)
        );
        // ...the other place keeps its plain backoff.
        assert_eq!(
            fetch_retry_delay(&other, Some("rate_limited"), 0),
            Some(std::time::Duration::from_secs(120))
        );
        assert_eq!(
            fetch_retry_delay(&other, Some("server_error"), 0),
            Some(partial_retry_delay(0))
        );
        assert_eq!(
            partial_fetch_retry_delay(&other, Some("rate_limited"), 0),
            Some(std::time::Duration::from_secs(120))
        );
        // Wiring: scheduling reads the per-location hint;
        // the across-locations hint no longer exists.
        let lib = normalized_source(include_str!("lib.rs"));
        let aladhan = normalized_source(include_str!("aladhan.rs"));
        assert!(lib.contains("retry_after_hint_for(location)"));
        // (Not the bare name: a test fn name ends in it.)
        let global_hint = format!("::retry_after_hint{}", "()");
        let global_def = format!("fn retry_after_hint{}", "()");
        assert!(!lib.contains(&global_hint) && !aladhan.contains(&global_def));
    }

    #[test]
    fn round13_import_monitor_pin_clears_only_when_not_found() {
        // Round 13 confirmed: any post-apply monitor error
        // cleared the imported pin, including transient
        // ones. Only monitor_not_found may clear it.
        assert!(import_monitor_pin_should_clear(
            "monitor_not_found: Display 2"
        ));
        assert!(import_monitor_pin_should_clear("monitor_not_found"));
        for transient in [
            "widget_unavailable",
            "widget_minimized",
            "monitor_move_failed: os error",
            "monitor_not_found_extra: Display 2",
            "",
        ] {
            assert!(
                !import_monitor_pin_should_clear(transient),
                "{transient:?} must keep the pin"
            );
        }
        // Wiring: the predicate is consulted before the
        // pin-clearing write in the import post-apply step.
        let src = normalized_source(include_str!("lib.rs"));
        let start = src.find("fn run_import_post_apply(").unwrap();
        let segment = &src[start..(start + 9000).min(src.len())];
        assert!(
            segment.find("import_monitor_pin_should_clear(&e)").unwrap()
                < segment.find("clearing pin").unwrap()
        );
    }

    #[test]
    fn round13_update_version_compare_huge_core() {
        use std::cmp::Ordering;
        // Round 13 confirmed: a huge-but-valid core parsed
        // to u64 overflowed and compared as 0.0.0.
        let huge = "99999999999999999999.0.0";
        assert!(valid_update_version(huge));
        assert_eq!(
            compare_update_versions(huge, "1.0.0"),
            Some(Ordering::Greater)
        );
        assert_eq!(compare_update_versions("1.0.0", huge), Some(Ordering::Less));
        assert_eq!(compare_update_versions(huge, huge), Some(Ordering::Equal));
        assert_eq!(
            compare_update_versions("100000000000000000000.0.0", huge),
            Some(Ordering::Greater)
        );
        assert_eq!(
            compare_update_versions(huge, "99999999999999999998.0.0"),
            Some(Ordering::Greater)
        );
        // Huge prerelease numeric identifiers likewise.
        assert_eq!(
            compare_update_versions("1.0.0-99999999999999999999", "1.0.0-2"),
            Some(Ordering::Greater)
        );
        assert_eq!(
            compare_update_versions("1.0.0-99999999999999999999", "1.0.0"),
            Some(Ordering::Less)
        );
    }

    #[test]
    fn round13_dedupe_identity_stable_for_same_place() {
        // Round 13 suspected: casing / GPS jitter changed
        // the dedupe identity for the same place, re-firing
        // that day's reminder/adhan.
        let city = |city: &str, country: &str, tz: &str, lat: f64, long: f64| Settings {
            saved_location: Some(SavedLocation {
                name: "x".into(),
                location: Location::City {
                    city: city.into(),
                    country: country.into(),
                },
                latitude: Some(lat),
                longitude: Some(long),
                timezone: tz.into(),
                timezone_provisional: false,
                country: Some(country.into()),
            }),
            ..Settings::default()
        };
        let a = city("Benha", "Egypt", "Africa/Cairo", 30.46681, 31.18481);
        let b = city("benha", "EGYPT", " africa/cairo ", 30.46684, 31.18484);
        assert_eq!(
            prayer_dedupe_keys(&a, None, "2026-12-23", "fajr", false).0,
            prayer_dedupe_keys(&b, None, "2026-12-23", "fajr", false).0
        );
        // Coordinates identity: jitter + timezone casing.
        // Struct literal, not from_coords: identity must be
        // stable even for a casing validation would reject
        // at construction (cache/import-sourced values).
        let coords = |lat: f64, long: f64, tz: &str| Settings {
            saved_location: Some(SavedLocation {
                name: "x".into(),
                location: Location::Coords {
                    latitude: lat,
                    longitude: long,
                },
                latitude: Some(lat),
                longitude: Some(long),
                timezone: tz.into(),
                timezone_provisional: false,
                country: None,
            }),
            ..Settings::default()
        };
        assert_eq!(
            prayer_dedupe_keys(
                &coords(30.46681, 31.18481, "Africa/Cairo"),
                None,
                "2026-12-23",
                "fajr",
                false
            )
            .0,
            prayer_dedupe_keys(
                &coords(30.46684, 31.18484, "africa/cairo"),
                None,
                "2026-12-23",
                "fajr",
                false
            )
            .0
        );
        // Cache path is stable the same way.
        let mut cache_a = test_cache(default_location());
        let mut cache_b = test_cache(Location::City {
            city: "benha".into(),
            country: "egypt".into(),
        });
        cache_b.timezone = "africa/cairo".into();
        cache_a.latitude = Some(30.46681);
        cache_b.latitude = Some(30.46684);
        assert_eq!(
            prayer_dedupe_identity(&Settings::default(), Some(&cache_a)),
            prayer_dedupe_identity(&Settings::default(), Some(&cache_b))
        );
        // A genuine move / different timezone still
        // re-scopes (round 12 intent preserved).
        assert_ne!(
            prayer_dedupe_keys(&a, None, "2026-12-23", "fajr", false).0,
            prayer_dedupe_keys(
                &city("Riyadh", "Saudi Arabia", "Asia/Riyadh", 24.7136, 46.6753),
                None,
                "2026-12-23",
                "fajr",
                false
            )
            .0
        );
        assert_ne!(
            prayer_dedupe_keys(&a, None, "2026-12-23", "fajr", false).0,
            prayer_dedupe_keys(
                &city("Benha", "Egypt", "Asia/Riyadh", 30.46681, 31.18481),
                None,
                "2026-12-23",
                "fajr",
                false
            )
            .0
        );
    }

    #[test]
    fn round30_dedupe_empty_timezone_then_confirmed_same_place() {
        // Round 30, simple item 7: the same saved place
        // with an unknown (empty) provisional timezone and
        // then a confirmed one hashed to two dedupe
        // identities, so a sync landing inside the prayer
        // minute could claim a second adhan/reminder/
        // notification for the same prayer/day. The
        // confirmed claim now also accepts the empty-zone
        // alternate key for the identical saved place.
        let settings_with = |tz: &str, provisional: bool| Settings {
            saved_location: SavedLocation::from_coords(30.4668, 31.1848, tz.into(), provisional)
                .ok(),
            ..Settings::default()
        };
        let unknown = settings_with("", true);
        let confirmed = settings_with("Africa/Cairo", false);
        let (empty_key, legacy) = prayer_dedupe_keys(&unknown, None, "2026-12-23", "fajr", false);
        let (confirmed_key, _) = prayer_dedupe_keys(&confirmed, None, "2026-12-23", "fajr", false);
        assert_ne!(empty_key, confirmed_key);
        // The alternate of the confirmed identity is
        // exactly the empty-zone key; the empty identity
        // itself has no alternate, and neither does a
        // settings with no saved place.
        let alternate = prayer_dedupe_alternate_key(&confirmed, None, "2026-12-23", "fajr", false);
        assert_eq!(alternate.as_deref(), Some(empty_key.as_str()));
        assert_eq!(
            prayer_dedupe_alternate_key(&unknown, None, "2026-12-23", "fajr", false),
            None
        );
        assert_eq!(
            prayer_dedupe_alternate_key(&Settings::default(), None, "2026-12-23", "fajr", false),
            None
        );
        // Iftar keys carry the alternate in iftar shape.
        let (empty_iftar, _) = prayer_dedupe_keys(&unknown, None, "2026-12-23", "maghrib", true);
        assert_eq!(
            prayer_dedupe_alternate_key(&confirmed, None, "2026-12-23", "maghrib", true).as_deref(),
            Some(empty_iftar.as_str())
        );
        // Marker comparison: the empty-zone marker counts
        // for the confirmed identity; a different place's
        // marker still does not.
        assert!(dedupe_marker_matches_any(
            Some(&empty_key),
            &confirmed_key,
            &legacy,
            alternate.as_deref()
        ));
        let elsewhere = Settings {
            saved_location: SavedLocation::from_coords(
                24.7136,
                46.6753,
                "Asia/Riyadh".into(),
                false,
            )
            .ok(),
            ..Settings::default()
        };
        let (elsewhere_key, _) = prayer_dedupe_keys(&elsewhere, None, "2026-12-23", "fajr", false);
        assert!(!dedupe_marker_matches_any(
            Some(&elsewhere_key),
            &confirmed_key,
            &legacy,
            alternate.as_deref()
        ));

        // End to end through the adhan claim (reminder and
        // prayer notification share the same helpers):
        // claim under the empty zone, confirm the zone for
        // the identical place, the second claim is refused.
        let dir = std::env::temp_dir().join(format!("meeqat-r30-dedupe-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        state
            .store
            .save_saved_location(unknown.saved_location.clone())
            .unwrap();
        assert_eq!(
            claim_adhan_dedupe(&state, "fajr", "2026-12-23"),
            Ok("claimed".to_string())
        );
        assert_eq!(
            state.store.load_settings().adhan_last.as_deref(),
            Some(empty_key.as_str())
        );
        state
            .store
            .save_saved_location(confirmed.saved_location.clone())
            .unwrap();
        assert_eq!(
            claim_adhan_dedupe(&state, "fajr", "2026-12-23"),
            Ok("already".to_string()),
            "empty-zone claim must count after confirmation"
        );
        // A retained in-flight empty-zone claim (marker
        // persist failed) blocks the confirmed claim too.
        let (empty_isha, _) = prayer_dedupe_keys(&unknown, None, "2026-12-23", "isha", false);
        let (confirmed_isha, _) = prayer_dedupe_keys(&confirmed, None, "2026-12-23", "isha", false);
        let alternate_isha =
            prayer_dedupe_alternate_key(&confirmed, None, "2026-12-23", "isha", false);
        assert!(claim_dedupe_inflight(
            &state,
            &format!("adhan:{empty_isha}")
        ));
        assert!(!claim_dedupe_inflight_scoped(
            &state,
            "adhan",
            &confirmed_isha,
            alternate_isha.as_deref()
        ));
        // A genuine move still claims (round 12 intent):
        // different place, same prayer/day.
        state
            .store
            .save_saved_location(elsewhere.saved_location.clone())
            .unwrap();
        assert_eq!(
            claim_adhan_dedupe(&state, "fajr", "2026-12-23"),
            Ok("claimed".to_string()),
            "genuine move must still claim"
        );
        // A known-to-known timezone change for the same
        // place still re-scopes (round 12 intent): claim
        // dhuhr confirmed in Cairo, then the same coords
        // under a different KNOWN zone claim again — the
        // Cairo marker is neither the new key nor its
        // empty-zone alternate.
        state
            .store
            .save_saved_location(confirmed.saved_location.clone())
            .unwrap();
        assert_eq!(
            claim_adhan_dedupe(&state, "dhuhr", "2026-12-23"),
            Ok("claimed".to_string())
        );
        state
            .store
            .save_saved_location(settings_with("Asia/Riyadh", false).saved_location)
            .unwrap();
        assert_eq!(
            claim_adhan_dedupe(&state, "dhuhr", "2026-12-23"),
            Ok("claimed".to_string()),
            "known-to-known timezone change must still re-scope"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round13_fresh_payload_snapshot_checks_method() {
        // Round 13 suspected: fresh_payload_snapshot never
        // checked the method, unlike payload_snapshot.
        let dir = std::env::temp_dir().join(format!("meeqat-r13-fresh-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let state = test_state(dir.clone());
        let mut fresh = test_cache(default_location());
        let generation = claim_generation_locked(&state);
        state
            .store
            .save_saved_location(SavedLocation::from_cache(&fresh))
            .unwrap();
        // Matching method (Egypt auto = 5): stamped.
        assert!(fresh_payload_snapshot(&state, generation, &fresh).is_some());
        // The user picks another method after the fetch: a
        // complete cache fetched with the old method is no
        // longer current and must not be stamped.
        state
            .store
            .update_settings(|s| s.calc_method = Some(2))
            .unwrap();
        assert!(fresh_payload_snapshot(&state, generation, &fresh).is_none());
        // A PARTIAL cache stays exempt (labelled with its
        // own method, source downgraded), as in
        // payload_snapshot.
        fresh.partial_error = Some("offline".into());
        let payload = fresh_payload_snapshot(&state, generation, &fresh).unwrap();
        assert_eq!(payload.source, "partial");
        assert_eq!(payload.method, 5);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round13_bounded_errors_and_refuse_pin_log_line() {
        // Round 13 suspected: notification/updater/opener
        // errors still reached the frontend unbounded, and
        // refuse_pin_locked used panicking eprintln!
        // outside catch_unwind. Both need live OS/plugin
        // surfaces to exercise, so source wiring is the
        // regression check (round 8/9 style).
        let src = normalized_source(include_str!("lib.rs"));
        let segment = |name: &str, len: usize| {
            let start = src
                .find(&format!("fn {name}("))
                .unwrap_or_else(|| panic!("{name}"));
            let mut end = (start + len).min(src.len());
            while !src.is_char_boundary(end) {
                end -= 1;
            }
            &src[start..end]
        };
        for (name, len) in [
            ("send_reminder", 6000),
            ("send_prayer_notification", 5000),
            ("open_external", 700),
            ("notify_update_available", 3000),
            ("check_update", 2500),
            ("install_update", 9000),
        ] {
            let seg = segment(name, len);
            assert!(
                seg.contains("bounded_error_text(&e.to_string())"),
                "{name}: error must be bounded"
            );
            let unbounded = format!(".map_err(|e| e.to_string{}", "())");
            assert!(
                !seg.contains(&unbounded),
                "{name}: unbounded e.to_string() remains"
            );
        }
        let unbounded = format!(".map_err(|e| e.to_string{}", "())");
        assert!(
            !src.contains(&unbounded),
            "an unbounded e.to_string() error path remains in lib.rs"
        );
        let desktop = normalized_source(include_str!("desktop.rs"));
        let start = desktop.find("fn refuse_pin_locked(").unwrap();
        let seg = &desktop[start..(start + 1200).min(desktop.len())];
        assert!(seg.contains("log_line("), "refuse_pin_locked must log_line");
        assert!(
            !seg.contains("\n        eprintln!"),
            "refuse_pin_locked must not eprintln! outside catch_unwind"
        );
    }

    #[test]
    fn round14_waiter_chunks_pin_log_timezone_cache_and_backspace() {
        // Simple (confirmed): a superseded retry waiter slept
        // its whole delay (up to the one-hour Retry-After
        // bound), so live threads piled past the 32-entry cap.
        // Sleeps now chunk at <= 5 s and supersession is
        // checked between chunks.
        assert_eq!(BG_RETRY_SLEEP_CHUNK, std::time::Duration::from_secs(5));
        assert_eq!(
            bg_retry_sleep_chunk(std::time::Duration::from_secs(3600)),
            std::time::Duration::from_secs(5)
        );
        assert_eq!(
            bg_retry_sleep_chunk(std::time::Duration::from_secs(3)),
            std::time::Duration::from_secs(3)
        );
        assert_eq!(
            bg_retry_sleep_chunk(std::time::Duration::ZERO),
            std::time::Duration::ZERO
        );
        let fire = std::time::Instant::now();
        let mut pending = std::collections::BTreeMap::new();
        assert!(claim_bg_retry_wait_in(&mut pending, "a", 1, fire));
        assert!(!bg_retry_waiter_superseded_in(&pending, "a", 1));
        // A newer generation replaces the slot: the old waiter
        // is superseded and must exit at its next chunk.
        assert!(claim_bg_retry_wait_in(&mut pending, "a", 2, fire));
        assert!(bg_retry_waiter_superseded_in(&pending, "a", 1));
        assert!(!bg_retry_waiter_superseded_in(&pending, "a", 2));
        // A missing slot is superseded too, never a fire.
        assert!(bg_retry_waiter_superseded_in(&pending, "gone", 1));
        // Contention waits chunk the same way.
        assert_eq!(
            bg_retry_step(
                true,
                Some(std::time::Duration::from_secs(3600)),
                std::time::Duration::ZERO
            ),
            BgRetryStep::Wait(std::time::Duration::from_secs(5))
        );
        // Wiring: the waiter thread itself uses the chunked
        // sleep + currency check and never sleeps the raw
        // delay (source check, round 8/9 style: spawning a
        // real AppHandle waiter is not unit-testable).
        let src = normalized_source(include_str!("lib.rs"));
        let start = src.find("fn schedule_bg_retry_adopting(").unwrap();
        let end = src[start..].find("fn spawn_bg_refresh(").unwrap() + start;
        let waiter = &src[start..end];
        assert!(waiter.contains("bg_retry_sleep_chunk(remaining)"));
        assert!(waiter.contains("bg_retry_waiter_current(&state, &key, generation)"));
        assert!(
            !waiter.contains("sleep(delay)"),
            "waiter must not sleep the whole delay at once"
        );

        // Suspected: eprintln! in the two Windows pin paths
        // reachable from pin/reassert callers outside
        // catch_unwind must be the non-panicking log_line.
        let desktop = normalized_source(include_str!("desktop.rs"));
        for (name, next) in [
            ("fn wake_deferred_worker(", "fn queue_pin("),
            ("pub fn pin(", "fn pin_locked("),
        ] {
            let start = desktop.find(name).unwrap();
            let end = desktop[start..].find(next).unwrap() + start;
            let seg = &desktop[start..end];
            assert!(seg.contains("log_line("), "{name} must log_line");
            assert!(
                !seg.lines()
                    .any(|line| line.trim_start().starts_with("eprintln!(")),
                "{name} must not eprintln! outside catch_unwind"
            );
        }

        // Suspected: Windows timezone derivation via reg.exe
        // repeated on every load_state/waiter wake-up, once
        // under cache_lock. The derivation is cached (round
        // 14) and the saved-location payload is built outside
        // cache_lock. Round 15: only success is pinned; a
        // failure is remembered for the retry window, then
        // re-derived instead of staying None forever.
        let calls = std::cell::Cell::new(0);
        let t0 = std::time::Instant::now();
        let cache: Mutex<Option<(Option<String>, std::time::Instant)>> = Mutex::new(None);
        assert_eq!(
            cached_windows_timezone(&cache, t0, || {
                calls.set(calls.get() + 1);
                Some("Africa/Cairo".to_string())
            }),
            Some("Africa/Cairo".to_string())
        );
        assert_eq!(
            cached_windows_timezone(&cache, t0 + WINDOWS_TIMEZONE_RETRY_AFTER * 10, || {
                calls.set(calls.get() + 1);
                Some("Europe/Berlin".to_string())
            }),
            Some("Africa/Cairo".to_string()),
            "a successful derivation stays pinned"
        );
        assert_eq!(calls.get(), 1, "reg.exe derivation runs once on success");
        let none_cache: Mutex<Option<(Option<String>, std::time::Instant)>> = Mutex::new(None);
        assert_eq!(
            cached_windows_timezone(&none_cache, t0, || {
                calls.set(calls.get() + 1);
                None
            }),
            None
        );
        assert_eq!(
            cached_windows_timezone(&none_cache, t0 + WINDOWS_TIMEZONE_RETRY_AFTER / 2, || {
                calls.set(calls.get() + 1);
                Some("Africa/Cairo".to_string())
            }),
            None,
            "a failure is remembered inside the retry window, not re-queried per call"
        );
        assert_eq!(calls.get(), 2, "no re-derivation inside the retry window");
        assert_eq!(
            cached_windows_timezone(&none_cache, t0 + WINDOWS_TIMEZONE_RETRY_AFTER, || {
                calls.set(calls.get() + 1);
                Some("Africa/Cairo".to_string())
            }),
            Some("Africa/Cairo".to_string()),
            "after the retry window a failed derivation is retried, not pinned None"
        );
        assert_eq!(calls.get(), 3);
        let start = src.find("fn derive_device_timezone(").unwrap();
        let end = src[start..].find("fn provisional_timezone(").unwrap() + start;
        let derive = &src[start..end];
        assert!(derive.contains("Mutex<Option<(Option<String>, std::time::Instant)>>"));
        assert!(derive.contains("cached_windows_timezone("));
        assert!(derive.contains("&WINDOWS_TIMEZONE"));
        let start = src.find("fn saved_location_snapshot(").unwrap();
        let end = src[start..].find("fn confirm_saved_location(").unwrap() + start;
        let snapshot = &src[start..end];
        assert!(
            snapshot
                .contains("    };\n    Some(saved_location_payload(saved, &settings, generation))"),
            "payload must be built after cache_lock is released"
        );
        assert!(
            snapshot.find("next_payload_generation()").unwrap()
                < snapshot.find("saved_location_payload(saved").unwrap(),
            "stamp is minted inside cache_lock, before the payload build"
        );

        // Suspected: Ctrl+Alt+Backspace (X11 Zap) refused in
        // Rust and mirrored in settings.js, Shift variant
        // included like the rest of the Ctrl+Alt list.
        for accel in [
            "Ctrl+Alt+Backspace",
            "Control+Alt+Backspace",
            "Ctrl+Alt+Shift+Backspace",
        ] {
            assert!(validate_shortcut(accel).is_err(), "{accel} must be refused");
        }
        assert!(validate_shortcut("Alt+Backspace").unwrap().is_some());
        assert!(validate_shortcut("Ctrl+Alt+M").unwrap().is_some());
        let settings_js = normalized_source(include_str!("../../src/settings.js"));
        assert!(
            settings_js.contains("parsed.key === 'backspace'"),
            "settings.js must mirror the Ctrl+Alt+Backspace refusal"
        );
    }

    #[test]
    fn round15_waiter_gate_transfer_live_cap_and_update_monitor() {
        // Item 1: a superseded waiter's exit must not free
        // its successor's fetch gate. A (gen 1) holds gate
        // token 7 with deadline at its fire time; B (gen 2)
        // replaces it and inherits the token; A's exit moves
        // the deadline to B's fire time instead of freeing.
        let t0 = std::time::Instant::now();
        let secs = std::time::Duration::from_secs;
        let mut pending = std::collections::BTreeMap::new();
        let mut gate = std::collections::BTreeMap::new();
        assert!(claim_bg_retry_wait_in(&mut pending, "k", 1, t0 + secs(60)));
        pending.get_mut("k").unwrap().2 = Some(7);
        gate.insert(
            "k".to_string(),
            BgFetchClaim {
                deadline: t0 + secs(60),
                owner: 7,
            },
        );
        assert!(claim_bg_retry_wait_in(&mut pending, "k", 2, t0 + secs(600)));
        assert_eq!(
            pending.get("k"),
            Some(&(2, t0 + secs(600), Some(7))),
            "successor inherits the gate reservation token"
        );
        release_bg_retry_waiter_in(
            &mut pending,
            &mut gate,
            "k",
            1,
            Some(7),
            false,
            t0 + secs(5),
        );
        assert_eq!(
            gate["k"].deadline,
            t0 + secs(600),
            "superseded exit transfers the deadline to the successor's fire time"
        );
        assert!(pending.contains_key("k"), "successor slot untouched");
        // Chain A -> B -> C: B holds no local token (its gate
        // claim found the gate held); the slot's carried
        // token still transfers the deadline to C.
        assert!(claim_bg_retry_wait_in(&mut pending, "k", 3, t0 + secs(900)));
        release_bg_retry_waiter_in(&mut pending, &mut gate, "k", 2, None, false, t0 + secs(10));
        assert_eq!(gate["k"].deadline, t0 + secs(900));
        // No successor: the reservation is freed at once.
        release_bg_retry_waiter_in(
            &mut pending,
            &mut gate,
            "k",
            3,
            Some(7),
            false,
            t0 + secs(20),
        );
        assert_eq!(gate["k"].deadline, t0 + secs(20), "freed with no successor");
        assert!(pending.is_empty());
        // A waiter that fired leaves the gate to its fetch,
        // and a stale token never touches a newer claim.
        assert!(claim_bg_retry_wait_in(&mut pending, "k", 4, t0 + secs(60)));
        gate.insert(
            "k".to_string(),
            BgFetchClaim {
                deadline: t0 + secs(600),
                owner: 9,
            },
        );
        release_bg_retry_waiter_in(&mut pending, &mut gate, "k", 4, Some(7), true, t0);
        assert_eq!(
            gate["k"].deadline,
            t0 + secs(600),
            "fired waiter leaves the gate"
        );
        assert!(claim_bg_retry_wait_in(&mut pending, "k", 5, t0 + secs(60)));
        release_bg_retry_waiter_in(&mut pending, &mut gate, "k", 5, Some(7), false, t0);
        assert_eq!(
            gate["k"].deadline,
            t0 + secs(600),
            "stale token cannot free a newer fetch's gate"
        );

        // Item 4: the 32 cap bounds LIVE waiter threads via
        // the reservation counter, not just map identities.
        let counter = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let mut guards = Vec::new();
        for _ in 0..BG_RETRY_MAX_WAITERS {
            guards.push(BgRetryLiveGuard::try_reserve(&counter).expect("under cap"));
        }
        assert!(
            BgRetryLiveGuard::try_reserve(&counter).is_none(),
            "33rd live waiter refused"
        );
        assert_eq!(
            counter.load(std::sync::atomic::Ordering::SeqCst),
            BG_RETRY_MAX_WAITERS
        );
        // Dropping a guard (thread exit, panic unwind, or a
        // failed spawn dropping the closure) frees the slot.
        guards.pop();
        assert_eq!(
            counter.load(std::sync::atomic::Ordering::SeqCst),
            BG_RETRY_MAX_WAITERS - 1
        );
        assert!(BgRetryLiveGuard::try_reserve(&counter).is_some());

        // Wiring (source checks, round 8/9 style: real
        // AppHandle waiters/monitors are not unit-testable):
        // the live guard is reserved before the slot claim
        // and moved into the waiter closure; the update
        // monitor is spawn_blocking (no Builder::spawn
        // failure dropping update_op/pending) and restores
        // pending before error-ignoring logging.
        let src = normalized_source(include_str!("lib.rs"));
        let start = src.find("fn schedule_bg_retry_adopting(").unwrap();
        let end = src[start..].find("fn spawn_bg_refresh(").unwrap() + start;
        let waiter = &src[start..end];
        assert!(
            waiter.find("BgRetryLiveGuard::try_reserve").unwrap()
                < waiter.find("claim_bg_retry_wait_in").unwrap(),
            "live reservation precedes the slot claim"
        );
        assert!(waiter.contains("let _live_guard = live_guard;"));
        assert!(waiter.contains("release_bg_retry_waiter("));
        let start = src.find("async fn install_update(").unwrap();
        let end = src[start..].find("fn tracking_day_set(").unwrap() + start;
        let install = &src[start..end];
        let monitor = &install[install
            .find("Installer still running past the budget")
            .unwrap()..];
        assert!(monitor.contains("spawn_blocking(move ||"));
        assert!(
            !monitor.contains("Builder::new()"),
            "monitor must not use Builder::spawn (failure drops update_op/pending)"
        );
        assert!(
            !monitor
                .lines()
                .any(|line| line.trim_start().starts_with("eprintln!(")),
            "monitor logging must ignore write errors, not panic on broken stderr"
        );
        assert!(
            monitor
                .find("restore_pending(&monitor_app, backup)")
                .unwrap()
                < monitor.find("writeln!").unwrap(),
            "pending is restored before any logging"
        );
    }

    #[test]
    fn round16_stale_waiter_ctrl_super_tab_and_log_line() {
        // Medium (confirmed): a waiter of an OLDER generation
        // scheduling late stomped the newer generation's slot,
        // exited at once, and freed the gate — killing the
        // current identity's retry chain. Claim now refuses
        // older-over-newer, leaving slot, fire time and the
        // carried gate token with the newer generation.
        let t0 = std::time::Instant::now();
        let secs = std::time::Duration::from_secs;
        let mut pending = std::collections::BTreeMap::new();
        assert!(claim_bg_retry_wait_in(&mut pending, "k", 6, t0 + secs(600)));
        pending.get_mut("k").unwrap().2 = Some(66);
        assert!(
            !claim_bg_retry_wait_in(&mut pending, "k", 5, t0 + secs(60)),
            "older generation must not claim over a newer slot"
        );
        assert_eq!(
            pending.get("k"),
            Some(&(6, t0 + secs(600), Some(66))),
            "newer slot, fire time and token stay untouched"
        );
        assert!(
            !claim_bg_retry_wait_in(&mut pending, "k", 6, t0 + secs(60)),
            "identical generation is still covered by its waiter"
        );
        assert_eq!(pending.get("k"), Some(&(6, t0 + secs(600), Some(66))));
        // Newer-over-older replacement (rounds 14/15) still
        // works and still carries the gate token.
        assert!(claim_bg_retry_wait_in(&mut pending, "k", 7, t0 + secs(900)));
        assert_eq!(pending.get("k"), Some(&(7, t0 + secs(900), Some(66))));

        // Scheduling a non-current generation touches neither
        // the newer slot nor the newer gate claim, logs no
        // cap message, and frees its OWN adopted claim at
        // zero delay instead of reserving an orphan gate for
        // the full delay.
        let mut pending = std::collections::BTreeMap::new();
        assert!(claim_bg_retry_wait_in(&mut pending, "k", 6, t0 + secs(600)));
        pending.get_mut("k").unwrap().2 = Some(66);
        let mut gate = std::collections::BTreeMap::new();
        gate.insert(
            "k".to_string(),
            BgFetchClaim {
                deadline: t0 + secs(600),
                owner: 66,
            },
        );
        let log_cap = refuse_bg_retry_waiter_in(
            &pending,
            &mut gate,
            "k",
            5,
            6,
            secs(600),
            Some(("k".to_string(), 55)),
            t0,
        );
        assert!(!log_cap, "a stale generation is not a cap event");
        assert_eq!(pending.get("k"), Some(&(6, t0 + secs(600), Some(66))));
        assert_eq!(gate["k"].owner, 66);
        assert_eq!(
            gate["k"].deadline,
            t0 + secs(600),
            "newer gate claim untouched by stale scheduling"
        );
        // Same stale refusal when the adopted claim IS the
        // gate owner: freed at once (zero), never pushed out
        // by the stale retry's delay.
        gate.insert(
            "k".to_string(),
            BgFetchClaim {
                deadline: t0 + secs(600),
                owner: 55,
            },
        );
        assert!(!refuse_bg_retry_waiter_in(
            &pending,
            &mut gate,
            "k",
            5,
            6,
            secs(600),
            Some(("k".to_string(), 55)),
            t0,
        ));
        assert_eq!(gate["k"].deadline, t0, "adopted claim freed at zero");
        assert_eq!(pending.get("k"), Some(&(6, t0 + secs(600), Some(66))));
        // Current-generation refusals keep the round-9 cover:
        // an identical waiter pushes the adopted deadline to
        // its fire time; at the cap with no waiter it covers
        // the delay and logs.
        gate.insert(
            "k".to_string(),
            BgFetchClaim {
                deadline: t0 + secs(60),
                owner: 55,
            },
        );
        assert!(!refuse_bg_retry_waiter_in(
            &pending,
            &mut gate,
            "k",
            6,
            6,
            secs(60),
            Some(("k".to_string(), 55)),
            t0,
        ));
        assert_eq!(
            gate["k"].deadline,
            t0 + secs(600),
            "identical waiter covered"
        );
        let empty_pending = std::collections::BTreeMap::new();
        assert!(refuse_bg_retry_waiter_in(
            &empty_pending,
            &mut gate,
            "k",
            6,
            6,
            secs(120),
            Some(("k".to_string(), 55)),
            t0,
        ));
        assert_eq!(gate["k"].deadline, t0 + secs(120), "cap cover preserved");

        // Release successor detection is any DIFFERENT
        // generation, defensively (not only a newer one): an
        // exit whose slot somehow holds an older generation
        // still transfers the deadline to that slot's fire
        // time instead of freeing the gate at once.
        let mut pending = std::collections::BTreeMap::new();
        assert!(claim_bg_retry_wait_in(&mut pending, "k", 5, t0 + secs(900)));
        pending.get_mut("k").unwrap().2 = Some(7);
        let mut gate = std::collections::BTreeMap::new();
        gate.insert(
            "k".to_string(),
            BgFetchClaim {
                deadline: t0 + secs(60),
                owner: 7,
            },
        );
        release_bg_retry_waiter_in(&mut pending, &mut gate, "k", 6, Some(7), false, t0);
        assert_eq!(gate["k"].deadline, t0 + secs(900));
        assert!(
            pending.contains_key("k"),
            "different-generation slot untouched"
        );

        // Wiring: the currency gate sits in
        // schedule_bg_retry_adopting itself — the one funnel
        // for background-failure, IoError and
        // refetch_after_choice scheduling — before the live
        // reservation and the slot claim (source check,
        // round 8/9 style: a real AppHandle waiter is not
        // unit-testable).
        let src = normalized_source(include_str!("lib.rs"));
        let start = src.find("fn schedule_bg_retry_adopting(").unwrap();
        let end = src[start..].find("fn spawn_bg_refresh(").unwrap() + start;
        let schedule = &src[start..end];
        let currency = schedule
            .find("state.generation.load(std::sync::atomic::Ordering::SeqCst) != generation")
            .unwrap();
        assert!(
            currency < schedule.find("BgRetryLiveGuard::try_reserve").unwrap(),
            "stale generation refused before reserving a live thread"
        );
        assert!(
            currency < schedule.find("claim_bg_retry_wait_in").unwrap(),
            "stale generation refused before claiming the slot"
        );

        // Simple (confirmed): Ctrl+Super+Tab and its sisters
        // are dangerous in Rust exactly as in JS
        // (src/settings.js: ctrl+tab in every variant), so an
        // imported backup cannot register what the UI refuses.
        for accel in [
            "Ctrl+Super+Tab",
            "Ctrl+Alt+Super+Tab",
            "Ctrl+Shift+Super+Tab",
            "Ctrl+Alt+Shift+Super+Tab",
        ] {
            let err = validate_shortcut(accel).unwrap_err();
            assert!(err.contains("dangerous_shortcut"), "{accel}: {err}");
        }
        // Full modifier enumeration for Tab, mirroring JS:
        // every Ctrl variant dangerous; Alt+Super (+/- Shift)
        // is the only allowed combination.
        for bits in 0..16u8 {
            let (ctrl, alt, shift, sup) =
                (bits & 1 != 0, bits & 2 != 0, bits & 4 != 0, bits & 8 != 0);
            let mut parts: Vec<&str> = Vec::new();
            if ctrl {
                parts.push("Ctrl");
            }
            if alt {
                parts.push("Alt");
            }
            if shift {
                parts.push("Shift");
            }
            if sup {
                parts.push("Super");
            }
            parts.push("Tab");
            let accel = parts.join("+");
            let allowed = alt && sup && !ctrl;
            assert_eq!(
                validate_shortcut(&accel).is_ok(),
                allowed,
                "{accel} allowed={allowed} must mirror JS"
            );
        }
        let settings_js = normalized_source(include_str!("../../src/settings.js"));
        assert!(
            settings_js.contains("if (ctrl && parsed.key === 'tab') return 'dangerous';"),
            "settings.js ctrl+tab mirror line must stay"
        );

        // Suspected: eprintln! outside catch_unwind in
        // setup/recreate/notify and log_save_failure panicked
        // on broken stderr before the next step. Production
        // code now logs only through the error-ignoring
        // log_line! (desktop.rs pattern).
        let production = &src[..src.find("\nmod tests {").unwrap()];
        assert!(
            !production
                .lines()
                .any(|line| line.trim_start().starts_with("eprintln!(")),
            "no production eprintln! may remain in lib.rs"
        );
        assert!(production.contains("macro_rules! log_line"));
        assert!(production.contains("let _ = writeln!(std::io::stderr(),"));
        let segment = |from: &str, to: &str| {
            let start = src.find(from).unwrap_or_else(|| panic!("{from}"));
            let end = src[start..].find(to).unwrap_or_else(|| panic!("{to}")) + start;
            &src[start..end]
        };
        let save_failure = segment("fn log_save_failure(", "fn claim_settings_transfer_in(");
        assert!(save_failure.contains("log_line!("));
        let notify = segment("fn notify_settings_changed(", "fn stop_adhan(");
        assert!(notify.contains("log_line!("));
        assert!(
            notify.find("notify worker spawn failed").unwrap()
                < notify.find("broadcast_settings_changed(&app)").unwrap(),
            "spawn-failure log precedes the immediate emit and cannot block it"
        );
        let recreate = segment("fn recreate_main_window_inner(", "fn open_settings_window(");
        assert!(recreate.contains("log_line!("));
        assert!(
            recreate.find("widget recreate attempt").unwrap()
                < recreate.find("meeqat-recreate-retry").unwrap(),
            "recreate-failure log precedes scheduling the retry and cannot block it"
        );
        let setup = segment("pub fn run()", ".on_window_event(");
        assert!(setup.contains("log_line!("), "setup logs via log_line!");
    }
}
