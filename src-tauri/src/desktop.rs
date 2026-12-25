//! Windows desktop pinning for the widget window (WorkerW technique).
//!
//! Problem: `alwaysOnBottom` only sets z-order. The widget is still a
//! normal top-level window, so Show Desktop (Win+D, taskbar corner
//! button, three-finger swipe-down) minimizes/hides it like any app.
//!
//! Fix used by wallpaper/widget apps: ask Explorer to create the
//! `WorkerW` window that sits behind the desktop icons
//! (`SendMessageTimeout(Progman, 0x052C, ...)`), then `SetParent` the
//! widget into it. The widget then lives in the desktop layer itself:
//! above the wallpaper, below the icons, and Show Desktop leaves it
//! alone because it is part of the desktop, not a minimized app.
//!
//! Fallback: if no WorkerW can be found (Explorer not up yet, future
//! Windows changes the topology), the widget stays a top-level
//! always-on-bottom tool window — exactly the previous behaviour —
//! and a watchdog thread retries every 5 s.
//!
//! Explorer restart recovery (audit 3, round 2 item 8): destroying
//! WorkerW normally destroys its children, so the widget HWND dies
//! with it. There is exactly ONE watchdog: every `pin` call bumps a
//! generation counter that cancels/replaces the previous watchdog,
//! so repeated pins (setup, false-alarm re-pin, recreation) never
//! stack watchdogs racing on `on_dead`. Pin actions and watchdog
//! actions are serialized on one lock, and a superseded watchdog
//! exits without touching anything.
//!
//! A recycled HWND is never trusted on PID + class alone (the
//! settings window shares both): at pin time the widget is stamped
//! with a unique window property (`SetPropW`) and its fingerprint is
//! captured (class, PID, thread, and the discriminator style bits
//! that distinguish the frameless widget from the decorated
//! settings window). Title and ex-style are deliberately NOT part
//! of the identity (audit round 3, critical 1 + item 4): tao
//! rewrites the whole style/ex-style on any window-flag change
//! (show/hide, always-on-bottom), clearing `WS_CHILD` and
//! `WS_EX_TOOLWINDOW` that pinning added, so fingerprinting them
//! made a live widget read as dead after every hide/show; and
//! `GetWindowTextW` on a same-process window sends `WM_GETTEXT`
//! to the owning (main) thread, which deadlocks against
//! `PIN_LOCK`. Style drift is instead REPAIRED: the watchdog, the
//! pin path, and `reassert_widget_styles` (called by lib.rs after
//! every show/hide) re-apply tool-window + `WS_CHILD` (when the
//! parent is WorkerW) instead of declaring the widget dead. The
//! watchdog, `window_alive`, and `parent_origin` all verify that
//! identity, so a handle recycled
//! by the settings window — or any foreign window — reads as dead
//! and is never reparented, shown, or focused as the widget. If
//! `SetPropW` itself fails, the fingerprint alone is used (logged).
//! Before the first pin (no identity captured yet) `window_alive`
//! falls back to PID + class + not-settings-styled, still stronger
//! than `IsWindow` alone. The watchdog invokes the `on_dead`
//! callback supplied by lib.rs once per death (bounded
//! retries only if the callback itself panics, round 12),
//! which recreates the
//! "main" window with the original configuration on the main thread
//! and re-pins it (replacing the watchdog). lib.rs also prevents
//! Tauri's last-window exit on Windows so the process survives long
//! enough to recreate. Honest limit: this cannot be exercised off a
//! real Windows PC; if Tauri keeps the dead "main" label registered
//! and destroy() does not release it, lib.rs retries a bounded
//! number of times and then the fallback is tray Quit + relaunch.
//! A tray-hidden widget stays hidden across the recreation
//! (visibility is tracked in lib.rs).
//!
//! Watchdog resilience (round 12, suspected item): a failed
//! watchdog spawn no longer leaves the widget unguarded until
//! some unrelated future pin — the spawn is retried through
//! the bounded deferred queue with capped backoff for as long
//! as its generation stays current, and a panic inside the
//! watchdog loop is caught and the loop restarted in-thread
//! (generation-checked, capped backoff) instead of the guard
//! silently dying. A pin job that panics past its retry
//! likewise installs a watchdog over the registered identity
//! rather than dropping the pin with the old watchdog already
//! cancelled. Honest limit: if thread spawning itself keeps
//! failing (resource exhaustion) the guard only lands when a
//! spawn finally succeeds; the retry never gives up while
//! the generation is current, but it cannot conjure a thread
//! the OS refuses.
//!
//! Coordinates: as a child, `SetWindowPos` coordinates are relative
//! to WorkerW, whose origin is the virtual-screen top-left (not
//! necessarily 0,0 on multi-monitor). Pinning converts the current
//! screen rect, and `outer_position()` (GetWindowRect) stays
//! screen-correct. `parent_origin()` exposes the WorkerW origin so
//! lib.rs can compensate every later set_position (monitor pinning,
//! resize/DPI clamping) instead of landing offset by that origin.
//! - Input while pinned does NOT work (Ahmed's device test,
//!   23 Dec 2026): SHELLDLL_DefView (the icon layer) is a sibling
//!   ABOVE WorkerW covering the whole desktop, so it swallows
//!   every click/drag over the widget — pinned meant unclickable,
//!   undraggable, unresizable. Fix: an interaction thread polls
//!   the cursor (50 ms); while it is over the visible widget the
//!   widget is temporarily unpinned to a top-level always-on-
//   bottom tool window (same screen rect, no activation), which
//!   receives input normally and still sits below apps; once the
//!   cursor has been away 600 ms with no mouse button held it is
//!   re-pinned into the cached WorkerW. Trade-off: while hovered
//!   the widget renders above the desktop icons (it is top-level
//!   then), and a click in the first ~50 ms after the cursor
//!   enters can still land on the icon layer. Show Desktop while
//!   hovered is the one window where Win+D can minimize it; the
//!   watchdog restores it (item 8) and re-pinning follows.
//! - The settings window is a separate top-level window and is not
//!   touched by this module.
//!
//! Non-Windows: pinning is a no-op, `parent_origin` is None and
//! `window_alive` trusts Tauri's registry.

/// Pin the widget window into the Windows desktop layer.
/// Call after positioning (setup, and after recreation). Replaces
/// any previous watchdog — exactly one is ever active. `on_dead`
/// is invoked once if the window's HWND is destroyed underneath us
/// (Explorer restart) so lib.rs can recreate the widget.
/// Asynchronous on Windows (audit round 4, item 7): the WorkerW
/// search can wait ~2 s on a hung Explorer, so the whole pin is
/// deferred to the single bounded background worker — it never
/// freezes the calling (main) thread and the search never runs
/// under `PIN_LOCK`. A newer pin supersedes a still-pending one.
/// No-op elsewhere.
pub fn pin_widget_to_desktop(
    window: &tauri::WebviewWindow,
    on_dead: std::sync::Arc<dyn Fn() + Send + Sync>,
) {
    #[cfg(windows)]
    imp::pin(window, on_dead);
    #[cfg(not(windows))]
    let _ = (window, on_dead);
}

/// Screen-coordinate origin of the WorkerW parent when pinned, so
/// callers can convert screen coordinates to the parent-relative
/// coordinates set_position expects for a child window.
/// None when not pinned / not Windows.
pub fn parent_origin(window: &tauri::WebviewWindow) -> Option<(i32, i32)> {
    #[cfg(windows)]
    {
        imp::parent_origin(window)
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        None
    }
}

/// Re-apply the pin styles (tool-window ex-style, plus `WS_CHILD`
/// when parented into WorkerW) after a tao show/hide/always-on-
/// bottom call rewrote them away (audit round 3, critical 1).
/// Call AFTER the tao calls, never before. Identity-verified, so
/// a recycled/foreign handle is never touched. Never blocks the
/// caller on `PIN_LOCK`: if a pin/watchdog action is in progress
/// the repair is deferred to the single bounded background
/// worker (coalesced, ordered; the watchdog also repairs drift
/// every tick). Called from a non-main thread, an extra delayed
/// repair is scheduled (audit round 4, item 17): tao applies
/// show/hide synchronously on the event-loop thread but defers
/// via `PostMessageW` from other threads, so an immediate repair
/// could run before tao's rewrite and be overwritten by it; the
/// delayed pass lands after it. Honest limit: the delay is a
/// heuristic bound, not a synchronization with tao — a main
/// thread stalled longer than the delay can still apply tao's
/// rewrite afterwards, in which case the 5 s watchdog repair is
/// the backstop. No-op off Windows.
pub fn reassert_widget_styles(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    imp::reassert(window);
    #[cfg(not(windows))]
    let _ = window;
}

/// Repaint the desktop area a programmed move/resize just
/// vacated (monitor move, clamp, rescue), so no stale
/// widget residue stays on the wallpaper/icons. Screen
/// coordinates; the virtual-screen origin conversion is
/// inside. No-op off Windows.
pub fn invalidate_desktop_screen_rect(rect: (i32, i32, i32, i32)) {
    #[cfg(windows)]
    imp::invalidate_desktop_rect(rect);
    #[cfg(not(windows))]
    let _ = rect;
}

/// True when the underlying OS window still exists AND is still the
/// widget (identity-verified on Windows, so a recycled handle owned
/// by the settings window reads as dead). On Windows a
/// Tauri-registered window can be a dead handle after Explorer
/// restart; elsewhere registration implies existence.
pub fn window_alive(window: &tauri::WebviewWindow) -> bool {
    #[cfg(windows)]
    {
        imp::window_alive(window)
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        true
    }
}

/// Rescue a widget that sits entirely off every connected
/// monitor (round 6, simple item): `show_window` in lib.rs
/// re-showed the widget at its remembered position even when
/// that monitor was disconnected while it was hidden, so the
/// "shown" widget was nowhere. Contract for lib.rs: call
/// this in `show_window` after `unminimize()` and
/// before/after `show()`. The rescue itself also refuses to
/// act on a minimized window or a minimized-sentinel
/// position (round 7, suspected 8): it no longer relies on
/// the caller's `unminimize()` having taken effect, because
/// tao can defer that apply (or a minimized WorkerW child
/// may not restore), and reading the sentinel position as
/// "off every monitor" would move the widget to (40, 40)
/// and lose the user's real position. It is a no-op when
/// the widget overlaps any monitor at all — a partially
/// off-edge position the user dragged to is theirs and is
/// never "corrected". Only a zero-overlap window moves, to
/// a 40px inset on the primary monitor (or the first
/// monitor), clamped inside it, with the WorkerW parent
/// origin compensated on Windows exactly like lib.rs's
/// other set_position calls. Position only: resizing into
/// a smaller monitor stays lib.rs's
/// clamp_widget_into_monitor. No-op when monitor/position
/// info is unavailable. Returns true when it moved the
/// window. Cross-platform (Tauri monitor APIs), not
/// Windows-only: a disconnected display strands the widget
/// on macOS/Linux too.
pub fn ensure_window_on_screen(window: &tauri::WebviewWindow) -> bool {
    // A minimized window's reported position is not its real
    // position; never rescue (move) it based on that.
    if window_minimized_or_sentinel(window) {
        return false;
    }
    let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) else {
        return false;
    };
    let monitors = window.available_monitors().unwrap_or_default();
    if monitors.is_empty() {
        return false;
    }
    let primary = window.primary_monitor().ok().flatten();
    let primary_idx = primary.as_ref().and_then(|p| {
        monitors
            .iter()
            .position(|m| m.position() == p.position() && m.size() == p.size())
    });
    let rects: Vec<screen_logic::Rect> = monitors
        .iter()
        .map(|m| screen_logic::Rect {
            x: m.position().x,
            y: m.position().y,
            width: m.size().width as i32,
            height: m.size().height as i32,
        })
        .collect();
    let Some((x, y)) = screen_logic::rescue_position(
        (pos.x, pos.y),
        (size.width as i32, size.height as i32),
        &rects,
        primary_idx,
    ) else {
        return false;
    };
    let (ox, oy) = parent_origin(window).unwrap_or((0, 0));
    let moved = window
        .set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(
            x - ox,
            y - oy,
        )))
        .is_ok();
    if moved {
        invalidate_desktop_screen_rect((
            pos.x,
            pos.y,
            pos.x + size.width as i32,
            pos.y + size.height as i32,
        ));
    }
    moved
}

/// True when the window's reported position must not be
/// trusted for any move/clamp: it is minimized, or it
/// reports the minimized sentinel position (round 8,
/// medium item 4). ONE shared guard for
/// ensure_window_on_screen and lib.rs's
/// clamp_widget_into_monitor — the clamp previously had no
/// guard, so a deferred unminimize let it clamp the
/// sentinel (-32000, -32000) onto the primary monitor and
/// lose the user's real position. An unreadable position
/// is not sentinel here; callers already no-op on it.
pub fn window_minimized_or_sentinel(window: &tauri::WebviewWindow) -> bool {
    let minimized = matches!(window.is_minimized(), Ok(true));
    let pos = window.outer_position().ok().map(|pos| (pos.x, pos.y));
    screen_logic::position_untrusted(minimized, pos)
}

/// Pure screen-rescue geometry for `ensure_window_on_screen`,
/// unit-tested off any real display.
#[allow(dead_code)] // used by ensure_window_on_screen + tests
mod screen_logic {
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct Rect {
        pub x: i32,
        pub y: i32,
        pub width: i32,
        pub height: i32,
    }

    /// The position Windows reports for a minimized window
    /// (the classic -32000, -32000 sentinel; tao/Tauri pass
    /// it through as the outer position). No real monitor
    /// sits anywhere near there — the virtual screen is
    /// bounded well inside ±32767 — so both coordinates at
    /// or beyond -30000 can only be that sentinel, never a
    /// user position on a disconnected display. Pure, so
    /// the guard is unit-tested off Windows.
    pub fn is_minimized_sentinel_position(pos: (i32, i32)) -> bool {
        pos.0 <= -30_000 && pos.1 <= -30_000
    }

    /// The shared minimized/sentinel decision (round 8,
    /// medium item 4): a minimized window's position is
    /// untrusted whatever it reports, and so is the
    /// sentinel position even when is_minimized reads
    /// false (deferred tao apply / WorkerW child). A real
    /// position on a non-minimized window is trusted; an
    /// unreadable position (None) is left to the caller's
    /// own no-op.
    pub fn position_untrusted(minimized: bool, pos: Option<(i32, i32)>) -> bool {
        minimized || pos.is_some_and(is_minimized_sentinel_position)
    }

    /// Some(new position) only when the window rect overlaps
    /// NO monitor rect (zero-area intersection everywhere):
    /// land at a 40px inset on the primary (or first)
    /// monitor, clamped so even an oversized widget starts
    /// on-screen. None = leave the window exactly where it
    /// is (any overlap, however small, is a user position).
    pub fn rescue_position(
        pos: (i32, i32),
        size: (i32, i32),
        monitors: &[Rect],
        primary_idx: Option<usize>,
    ) -> Option<(i32, i32)> {
        if monitors.is_empty() || size.0 <= 0 || size.1 <= 0 {
            return None;
        }
        let overlaps = monitors.iter().any(|m| {
            let overlap_w = (pos.0 + size.0).min(m.x + m.width) - pos.0.max(m.x);
            let overlap_h = (pos.1 + size.1).min(m.y + m.height) - pos.1.max(m.y);
            overlap_w > 0 && overlap_h > 0
        });
        if overlaps {
            return None;
        }
        let target = primary_idx
            .and_then(|i| monitors.get(i))
            .unwrap_or(&monitors[0]);
        let x = (target.x + 40).clamp(target.x, target.x + (target.width - size.0).max(0));
        let y = (target.y + 40).clamp(target.y, target.y + (target.height - size.1).max(0));
        Some((x, y))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        const PRIMARY: Rect = Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        const SECOND: Rect = Rect {
            x: 1920,
            y: 0,
            width: 1920,
            height: 1080,
        };

        #[test]
        fn disconnected_monitor_position_is_rescued_to_primary() {
            // Widget was on the second monitor; it is gone.
            assert_eq!(
                rescue_position((2500, 300), (400, 200), &[PRIMARY], Some(0)),
                Some((40, 40))
            );
            // Negative-coordinate monitor disconnected.
            assert_eq!(
                rescue_position((-1800, 100), (400, 200), &[PRIMARY], Some(0)),
                Some((40, 40))
            );
            // Primary is the second rect: rescue lands there.
            assert_eq!(
                rescue_position((-1800, 100), (400, 200), &[PRIMARY, SECOND], Some(1)),
                Some((1960, 40))
            );
            // No primary known: first monitor.
            assert_eq!(
                rescue_position((9000, 9000), (400, 200), &[PRIMARY, SECOND], None),
                Some((40, 40))
            );
        }

        #[test]
        fn any_overlap_is_a_user_position_and_never_moved() {
            // Fully on-screen.
            assert_eq!(
                rescue_position((100, 100), (400, 200), &[PRIMARY], Some(0)),
                None
            );
            // Hanging off the right/bottom edges by choice.
            assert_eq!(
                rescue_position((1800, 1000), (400, 200), &[PRIMARY], Some(0)),
                None
            );
            // One pixel of overlap still counts.
            assert_eq!(
                rescue_position((1919, 100), (400, 200), &[PRIMARY], Some(0)),
                None
            );
            // Exactly abutting (zero overlap) is stranded.
            assert_eq!(
                rescue_position((1920, 100), (400, 200), &[PRIMARY], Some(0)),
                Some((40, 40))
            );
        }

        #[test]
        fn minimized_sentinel_position_is_recognized() {
            // The exact Windows minimized sentinel, and the
            // neighbourhood tao may report around it.
            assert!(is_minimized_sentinel_position((-32000, -32000)));
            assert!(is_minimized_sentinel_position((-32000, -30000)));
            // Real positions, including a disconnected
            // negative-coordinate monitor, are not sentinel.
            assert!(!is_minimized_sentinel_position((-1800, 100)));
            assert!(!is_minimized_sentinel_position((-32000, 100)));
            assert!(!is_minimized_sentinel_position((100, -32000)));
            assert!(!is_minimized_sentinel_position((40, 40)));
        }

        #[test]
        fn minimized_or_sentinel_position_is_untrusted() {
            // Round 8, medium item 4: the guard shared by
            // ensure_window_on_screen and the lib.rs clamp.
            // Minimized blocks whatever position is reported.
            assert!(position_untrusted(true, Some((100, 100))));
            assert!(position_untrusted(true, None));
            // Sentinel blocks even when not (yet) minimized.
            assert!(position_untrusted(false, Some((-32000, -32000))));
            // Real positions, incl. negative-monitor ones,
            // are trusted; unreadable is the caller's no-op.
            assert!(!position_untrusted(false, Some((-1800, 100))));
            assert!(!position_untrusted(false, Some((40, 40))));
            assert!(!position_untrusted(false, None));
        }

        #[test]
        fn oversized_widget_clamps_to_monitor_origin() {
            assert_eq!(
                rescue_position((5000, 5000), (3000, 2000), &[PRIMARY], Some(0)),
                Some((0, 0))
            );
            assert_eq!(rescue_position((0, 0), (0, 0), &[PRIMARY], Some(0)), None);
            assert_eq!(rescue_position((0, 0), (400, 200), &[], None), None);
        }
    }
}

/// Pure style/identity decisions, kept outside `cfg(windows)` so
/// they are unit-tested on Linux CI even though the Win32 calls
/// that apply them only compile on Windows. The constants mirror
/// the stable Win32 values (windows-sys uses the same numbers;
/// pinned by const asserts in `imp`).
#[cfg_attr(not(windows), allow(dead_code))]
mod style_logic {
    pub const WS_CHILD: u32 = 0x4000_0000;
    pub const WS_POPUP: u32 = 0x8000_0000;
    pub const WS_CAPTION: u32 = 0x00C0_0000;
    pub const WS_THICKFRAME: u32 = 0x0004_0000;
    pub const WS_SYSMENU: u32 = 0x0008_0000;
    pub const WS_MINIMIZEBOX: u32 = 0x0002_0000;
    pub const WS_MAXIMIZEBOX: u32 = 0x0001_0000;
    pub const WS_VISIBLE: u32 = 0x1000_0000;
    pub const WS_EX_TOPMOST: u32 = 0x0000_0008;
    pub const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
    pub const WS_EX_APPWINDOW: u32 = 0x0004_0000;
    pub const WS_EX_LAYERED: u32 = 0x0008_0000;

    /// Style bits that distinguish the frameless widget from the
    /// decorated settings window. `WS_CHILD`/`WS_POPUP`/
    /// `WS_VISIBLE` are excluded: pinning and tao's show/hide
    /// rewrite them, so they must never decide identity.
    pub const STYLE_IDENTITY_MASK: u32 =
        WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;

    pub fn identity_style_bits(style: u32) -> u32 {
        style & STYLE_IDENTITY_MASK
    }

    /// The decorated settings window carries caption + thick
    /// frame + system menu together; the frameless widget never
    /// does.
    pub fn looks_like_settings_style(style: u32) -> bool {
        style & (WS_CAPTION | WS_THICKFRAME | WS_SYSMENU)
            == (WS_CAPTION | WS_THICKFRAME | WS_SYSMENU)
    }

    /// Identity fingerprint (no title, no ex-style — see the
    /// module doc). `token` 0 means SetPropW failed at pin time
    /// and the fingerprint alone decides.
    #[derive(Clone, Debug, PartialEq, Eq)]
    pub struct Fingerprint {
        pub pid: u32,
        pub tid: u32,
        pub class: String,
        pub style_bits: u32,
        pub token: usize,
    }

    /// Does the observed window still match the captured widget?
    /// `observed_style` is the FULL current style; only the
    /// discriminator bits are compared, so tao clearing
    /// `WS_CHILD`/`WS_POPUP`/`WS_VISIBLE` on hide/show keeps the
    /// widget alive. `observed_token` is the current `GetPropW`
    /// value (ignored when the captured token is 0).
    pub fn fingerprint_matches(
        captured: &Fingerprint,
        observed_pid: u32,
        observed_tid: u32,
        observed_class: &str,
        observed_style: u32,
        observed_token: usize,
    ) -> bool {
        captured.pid == observed_pid
            && captured.tid == observed_tid
            && captured.class == observed_class
            && captured.style_bits == identity_style_bits(observed_style)
            && (captured.token == 0 || captured.token == observed_token)
    }

    /// Gate for REPAIRING frame-bit drift on the captured
    /// widget (tao restoring caption/thickframe on
    /// show/focus). Strict `fingerprint_matches` requires
    /// the frame bits to already equal the captured
    /// frameless state, so a framed widget failed identity
    /// everywhere and the repair that strips the frame was
    /// unreachable — the hover thread exited, reassert
    /// skipped, the widget stayed a framed black window.
    /// This gate ignores frame bits but is STRICTER than
    /// identity elsewhere: the captured token must be
    /// nonzero and match, so a recycled settings window
    /// (same pid/tid/class, token 0) can never be
    /// frame-stripped through it. After repair the strict
    /// fingerprint must pass again; callers verify that.
    pub fn fingerprint_matches_for_frame_repair(
        captured: &Fingerprint,
        observed_pid: u32,
        observed_tid: u32,
        observed_class: &str,
        observed_token: usize,
    ) -> bool {
        captured.token != 0
            && captured.token == observed_token
            && captured.pid == observed_pid
            && captured.tid == observed_tid
            && captured.class == observed_class
    }

    /// Screen rect -> desktop-window client rect for
    /// RedrawWindow: the desktop window spans the whole
    /// VIRTUAL screen, so its client origin is the
    /// virtual-screen origin (SM_XVIRTUALSCREEN /
    /// SM_YVIRTUALSCREEN), negative when a monitor sits
    /// left of / above the primary. Feeding raw screen
    /// coordinates invalidated a rect shifted by that
    /// origin — the vacated desktop area kept a stale
    /// trail on multi-monitor setups.
    pub fn desktop_client_rect(
        rect: (i32, i32, i32, i32),
        virtual_origin: (i32, i32),
    ) -> (i32, i32, i32, i32) {
        (
            rect.0 - virtual_origin.0,
            rect.1 - virtual_origin.1,
            rect.2 - virtual_origin.0,
            rect.3 - virtual_origin.1,
        )
    }

    /// Desired (style, ex-style) for the widget. Ex-style always
    /// re-asserts tool-window and clears app-window/topmost (tao
    /// rewrites ex-style from its own flags and drops
    /// `WS_EX_TOOLWINDOW`). When the parent is WorkerW the style
    /// must carry `WS_CHILD` and not `WS_POPUP` (tao drops
    /// `WS_CHILD` on hide/show); unpinned, the style is left
    /// alone — a top-level window must never gain `WS_CHILD`.
    /// Pure: the caller applies only the values that changed.
    /// Frame bits the frameless widget must never carry. tao
    /// can restore them when it rewrites styles on
    /// show/focus/unminimize of the pinned child, and the
    /// widget then appears as a framed black window titled
    /// "Meeqat" (Ahmed's device test, 23 Dec 2026). Every
    /// style repair strips them, pinned or unpinned.
    pub const FRAME_BITS: u32 =
        WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX;

    pub fn repaired_styles(style: u32, exstyle: u32, parent_is_workerw: bool) -> (u32, u32) {
        // WS_EX_LAYERED must STAY (and be asserted): on
        // Windows 11 24H2+ raised desktop, a WorkerW/Progman
        // child that is not layered renders solid black,
        // especially a WebView2/DirectComposition surface
        // behind the icons (Ahmed's device tests 23-24 Dec
        // 2026 + community reports). Layered with explicit
        // alpha=255 (assert_layered_alpha) is the rendering
        // contract; tao drift must never drop it.
        let exstyle =
            (exstyle | WS_EX_TOOLWINDOW | WS_EX_LAYERED) & !WS_EX_APPWINDOW & !WS_EX_TOPMOST;
        let style = style & !FRAME_BITS;
        let style = if parent_is_workerw {
            (style & !WS_POPUP) | WS_CHILD
        } else {
            style
        };
        (style, exstyle)
    }

    /// Desired (style, ex-style) while temporarily unpinned for
    /// interaction (hover): top-level popup, never WS_CHILD,
    /// tool-window ex-style kept.
    pub fn unpinned_styles(style: u32, exstyle: u32) -> (u32, u32) {
        let (style, exstyle) = repaired_styles(style, exstyle, false);
        ((style & !WS_CHILD) | WS_POPUP, exstyle)
    }

    /// Rounded-region ellipse for the opaque Windows widget:
    /// CSS border-radius is 30u where u = 1.5714px at the
    /// 880px base width, so radius = width * 30*1.5714/880.
    /// CreateRoundRectRgn takes the ellipse WIDTH/HEIGHT
    /// (2*radius). Pure, unit-tested off Windows.
    /// Desktop topology selection (Win10 + Win11 both
    /// supported): classic WorkerW sibling behind the
    /// DefView host wins when present (Win10 / early Win11);
    /// otherwise the Progman-child WorkerW (Win11 24H2+
    /// raised desktop). Used by find_existing_workerw to
    /// pick between the two candidates; unit-tested.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum DesktopTopology {
        ClassicSibling,
        RaisedProgmanChild,
        None,
    }

    pub fn select_topology(
        classic_sibling_found: bool,
        progman_child_found: bool,
    ) -> DesktopTopology {
        if classic_sibling_found {
            DesktopTopology::ClassicSibling
        } else if progman_child_found {
            DesktopTopology::RaisedProgmanChild
        } else {
            DesktopTopology::None
        }
    }

    pub fn rounded_region_ellipse(width: i32, height: i32) -> (i32, i32) {
        let w = width.max(1) as f64;
        let diameter = (w * 2.0 * 30.0 * 1.5714 / 880.0).round() as i32;
        let d = diameter.clamp(2, height.max(2));
        (d, d)
    }

    /// Is (x, y) inside the rect expanded by `margin` on every
    /// side? Screen coordinates, right/bottom exclusive like
    /// RECT. Pure, unit-tested off Windows.
    pub fn point_in_rect(
        x: i32,
        y: i32,
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
        margin: i32,
    ) -> bool {
        x >= left.saturating_sub(margin)
            && x < right.saturating_add(margin)
            && y >= top.saturating_sub(margin)
            && y < bottom.saturating_add(margin)
    }

    /// Screen rect (left, top, right, bottom) the desktop must
    /// repaint because the widget vacated it: the previous rect
    /// when the widget moved or resized while unpinned, else
    /// None. A transparent top-level window dragged over the
    /// desktop leaves its old pixels behind as a black
    /// rectangle (Ahmed's device test, 23 Dec 2026): Explorer
    /// does not invalidate the area the formerly WorkerW-pinned
    /// child covered, so the interaction thread invalidates
    /// the vacated rect explicitly. Pure, unit-tested.
    pub fn vacated_rect(
        previous: Option<(i32, i32, i32, i32)>,
        current: (i32, i32, i32, i32),
    ) -> Option<(i32, i32, i32, i32)> {
        match previous {
            Some(prev) if prev != current => Some(prev),
            _ => None,
        }
    }

    /// Interaction-thread decision (hover unpin/re-pin).
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum InteractionAction {
        Hold,
        Unpin,
        Repin,
    }

    pub fn interaction_action(
        pinned: bool,
        interacting: bool,
        visible: bool,
        cursor_inside: bool,
        button_down: bool,
        away_ms: u64,
    ) -> InteractionAction {
        if !visible {
            // Tray-hidden: never unpin; an interaction state left
            // over from before the hide re-pins immediately.
            return if interacting {
                InteractionAction::Repin
            } else {
                InteractionAction::Hold
            };
        }
        if pinned && !interacting && cursor_inside {
            return InteractionAction::Unpin;
        }
        if interacting && !cursor_inside && !button_down && away_ms >= 600 {
            return InteractionAction::Repin;
        }
        InteractionAction::Hold
    }

    /// Desktop-layer loss (Refresh / Explorer rebuild):
    /// the widget was pinned and its WorkerW parent is
    /// gone, or a previous recovery pin failed. The
    /// interaction thread polls every 50 ms, so recovery
    /// starts immediately instead of waiting for the 5 s
    /// watchdog tick (the widget vanished for seconds
    /// after a desktop Refresh, Ahmed's device test).
    /// Retries back off so a genuinely absent WorkerW
    /// (fallback always-on-bottom) is not searched on
    /// every poll. Never while hover-interacting (the
    /// unpinned state is deliberate) or tray-hidden.
    pub fn desktop_layer_repin_due(
        visible: bool,
        interacting: bool,
        pinned: bool,
        was_pinned: bool,
        attempts: u32,
        ms_since_attempt: u64,
    ) -> bool {
        if !visible || interacting || pinned {
            return false;
        }
        if was_pinned && attempts == 0 {
            return true;
        }
        if attempts == 0 {
            return false;
        }
        let delay_ms = match attempts {
            1 => 500,
            2 => 1_000,
            3 => 2_000,
            4 => 4_000,
            _ => 5_000,
        };
        ms_since_attempt >= delay_ms
    }

    /// Should a minimized widget be restored (round 5, item 8)?
    /// Win+D during the deferred pin search minimizes the still
    /// top-level widget; pinning it in that state left it
    /// minimized inside WorkerW, invisible until a tray show.
    /// Restore only when it is actually iconic AND visibility
    /// is wanted: `desired_visible` is captured when the pin is
    /// queued (before the search), and the current WS_VISIBLE
    /// bit must still be set, so a tray-hide that landed during
    /// the search is never overridden.
    pub fn should_restore_minimized(is_iconic: bool, desired_visible: bool, style: u32) -> bool {
        is_iconic && desired_visible && style & WS_VISIBLE != 0
    }

    /// What a failed pin may do to the handle (round 8,
    /// simple item 6): restore the original styles/position
    /// ONLY while the handle is still identity-verified as
    /// the widget. If identity failed, the window that
    /// received the style writes is gone and the handle may
    /// have been recycled by the settings window — writing
    /// the widget's styles/position onto it is exactly the
    /// harm to avoid, so leave it entirely alone.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum PinFailureAction {
        Restore,
        LeaveAlone,
    }

    pub fn pin_failure_action(identity_ok: bool) -> PinFailureAction {
        if identity_ok {
            PinFailureAction::Restore
        } else {
            PinFailureAction::LeaveAlone
        }
    }

    /// Is this handle still the WorkerW the search found
    /// (round 8, simple item 6)? IsWindow alone trusts a
    /// recycled handle; the class must still be WorkerW at
    /// the moment of use, immediately before SetParent.
    pub fn workerw_acceptable(is_window: bool, class: &str) -> bool {
        is_window && class == "WorkerW"
    }

    /// Delay before the watchdog searches for WorkerW again
    /// after `consecutive_failures` unpinned attempts (round
    /// 7, simple item): the search sends Explorer a message
    /// with a timeout and enumerates top-level windows, so
    /// repeating it every 5 s forever — on a Windows build
    /// whose topology never yields a WorkerW — is permanent
    /// background churn for a pin that may never land. The
    /// first retries stay fast (autostart racing Explorer
    /// startup is the common case), then the search backs
    /// off to once a minute. The watchdog's 5 s identity
    /// tick itself is NOT backed off: death detection and
    /// style repair keep their cadence, only the search
    /// waits. Pure, unit-tested off Windows.
    pub fn unpinned_search_delay_secs(consecutive_failures: u32) -> u64 {
        match consecutive_failures {
            0 | 1 => 5,
            2 => 10,
            3 => 20,
            4 => 40,
            _ => 60,
        }
    }

    /// Delay before restarting a panicked watchdog (or
    /// deferred-worker) loop after `consecutive_panics`
    /// panics in a row (round 12, suspected item). The
    /// restart is unbounded — giving up would leave the
    /// widget unguarded for the rest of the session — but
    /// the backoff caps at once a minute, so a
    /// deterministically panicking tick costs one retry a
    /// minute, never a hot spin. Pure, unit-tested off
    /// Windows; the caller resets the count when the loop
    /// ran healthily for a while before panicking.
    pub fn restart_backoff_secs(consecutive_panics: u32) -> u64 {
        match consecutive_panics {
            0 | 1 => 1,
            2 => 2,
            3 => 5,
            4 => 10,
            5 => 20,
            6 => 40,
            _ => 60,
        }
    }

    /// Delay before re-attempting a watchdog spawn that
    /// already failed `failed_rounds` spawn rounds (each
    /// round is itself a few immediate attempts) (round
    /// 12, suspected item). Same capped shape as the
    /// unpinned search: fast first retries for a transient
    /// resource squeeze, then once a minute, never giving
    /// up while the watchdog generation stays current —
    /// the old shape logged "next pin retries" and left
    /// the widget unguarded if no pin ever came.
    pub fn watchdog_respawn_delay_secs(failed_rounds: u32) -> u64 {
        unpinned_search_delay_secs(failed_rounds)
    }

    /// Bounded retries for firing `on_dead` (round 12,
    /// suspected item): the callback is already
    /// catch_unwind-wrapped, but one panic used to mean
    /// the dead widget was never recreated and no guard
    /// remained. Retry a few times — unless a newer
    /// pin/watchdog has superseded this one meanwhile
    /// (its recreation is already under way, and firing
    /// again would only race it; lib.rs's claim guard is
    /// the backstop, not the plan).
    pub const ON_DEAD_MAX_ATTEMPTS: u32 = 3;

    pub fn on_dead_should_retry(attempts_done: u32, superseded: bool) -> bool {
        !superseded && attempts_done < ON_DEAD_MAX_ATTEMPTS
    }

    /// Bounded, ordered queue for deferred pin/reassert work
    /// (audit round 4, items 7 + 17 and the simple unbounded-
    /// deferred-threads item). Pure and generic over the pin
    /// payload so the coalescing/ordering rules are unit-tested
    /// on Linux; the Windows worker in `imp` is a thin executor.
    ///
    /// Rules:
    /// - At most ONE pending pin: a newer pin supersedes an
    ///   older pending one (its payload/on_dead is dropped;
    ///   the latest pin replaces the watchdog when it lands).
    /// - At most one immediate and one delayed reassert per
    ///   HWND; repeats coalesce. An immediate reassert queued
    ///   BEFORE a pending pin does not absorb one queued after
    ///   it (the post-pin repair must still run after the pin).
    /// - A delayed reassert's due time extends on repeat (it
    ///   must land after the LAST tao `PostMessageW` apply),
    ///   but never past a cap, so a stream of calls cannot
    ///   starve it forever.
    /// - At most ONE pending watchdog respawn (round 12): a
    ///   newer one supersedes an older pending one, it is
    ///   due only after its backoff, and the cap never
    ///   drops it (or the pin) — dropping it would leave
    ///   the widget unguarded, the exact failure it fixes.
    /// - Total jobs are capped; excess reasserts for other
    ///   handles drop the oldest reassert, never the pin
    ///   or the watchdog respawn.
    /// - Execution order is FIFO among DUE jobs; a not-yet-due
    ///   delayed reassert never blocks an immediate job behind
    ///   it, and still runs when its time comes.
    /// - `worker_running` is the single-worker guard: enqueue
    ///   reports whether the caller must spawn the worker, so
    ///   deferred work never stacks unbounded threads.
    pub mod deferred {
        use std::collections::VecDeque;

        pub const MAX_JOBS: usize = 8;
        /// Cap on how far repeat calls may push a delayed
        /// reassert out (ms from its first scheduling).
        pub const DELAYED_CAP_MS: u64 = 1_000;

        #[derive(Debug, PartialEq)]
        pub enum Job<P, W = ()> {
            Pin(P),
            /// Watchdog respawn after a failed spawn (round
            /// 12), due after its backoff. Boxed: the
            /// payload (identity + callback) is far larger
            /// than a reassert.
            Watchdog {
                payload: Box<W>,
                due_ms: u64,
            },
            Reassert {
                hwnd: usize,
                due_ms: u64,
                delayed: bool,
                cap_ms: u64,
            },
        }

        impl<P, W> Job<P, W> {
            fn due_ms(&self) -> u64 {
                match self {
                    Job::Pin(_) => 0,
                    Job::Watchdog { due_ms, .. } => *due_ms,
                    Job::Reassert { due_ms, .. } => *due_ms,
                }
            }
            fn is_pin(&self) -> bool {
                matches!(self, Job::Pin(_))
            }
            fn is_watchdog(&self) -> bool {
                matches!(self, Job::Watchdog { .. })
            }
            fn is_reassert(&self) -> bool {
                matches!(self, Job::Reassert { .. })
            }
        }

        #[derive(Debug)]
        pub struct Queue<P, W = ()> {
            jobs: VecDeque<Job<P, W>>,
            worker_running: bool,
        }

        impl<P, W> Default for Queue<P, W> {
            fn default() -> Self {
                Self::new()
            }
        }

        impl<P, W> Queue<P, W> {
            pub const fn new() -> Self {
                Self {
                    jobs: VecDeque::new(),
                    worker_running: false,
                }
            }
        }

        impl<P, W> Queue<P, W> {
            #[cfg(test)]
            pub fn len(&self) -> usize {
                self.jobs.len()
            }
            // No cfg(test) is_empty twin: nothing called it,
            // and style_logic only allows dead_code off
            // Windows, so clippy -D warnings failed the
            // Windows test target (Build #55).

            /// Mark the worker as running if it was not; returns
            /// true when the caller must spawn it.
            fn claim_worker(&mut self) -> bool {
                if self.worker_running {
                    false
                } else {
                    self.worker_running = true;
                    true
                }
            }

            /// The spawn attempt failed: allow the next enqueue
            /// to retry spawning. Jobs stay queued.
            pub fn worker_spawn_failed(&mut self) {
                self.worker_running = false;
            }

            /// The worker thread died (panic beyond the per-job
            /// guard, round 5 simple item): same re-arm as a
            /// spawn failure, so the next enqueue spawns a fresh
            /// worker instead of jobs queueing behind a dead one
            /// forever. Jobs stay queued. Since round 12 the
            /// worker entry restarts in-thread without bound,
            /// so production no longer calls this; it stays as
            /// the tested re-arm primitive if that ever changes.
            #[allow(dead_code)]
            pub fn worker_died(&mut self) {
                self.worker_running = false;
            }

            pub fn has_jobs(&self) -> bool {
                !self.jobs.is_empty()
            }

            pub fn has_pin(&self) -> bool {
                self.jobs.iter().any(|j| j.is_pin())
            }

            #[cfg(test)]
            pub fn has_watchdog(&self) -> bool {
                self.jobs.iter().any(|j| j.is_watchdog())
            }

            fn enforce_cap(&mut self) {
                while self.jobs.len() > MAX_JOBS {
                    // Drop the oldest reassert, never the pin
                    // or the watchdog respawn (round 12).
                    match self.jobs.iter().position(|j| j.is_reassert()) {
                        Some(idx) => {
                            self.jobs.remove(idx);
                        }
                        None => break,
                    }
                }
            }

            /// Enqueue a pin, superseding any pending pin.
            /// Returns true when the caller must spawn the worker.
            pub fn enqueue_pin(&mut self, payload: P) -> bool {
                self.jobs.retain(|j| !j.is_pin());
                self.jobs.push_back(Job::Pin(payload));
                self.enforce_cap();
                self.claim_worker()
            }

            /// Enqueue a watchdog respawn due at `due_ms`
            /// (caller's monotonic clock), superseding any
            /// pending one: only the latest generation's
            /// guard matters, and the executor re-checks
            /// the generation before spawning. Returns true
            /// when the caller must spawn the worker.
            pub fn enqueue_watchdog(&mut self, payload: W, due_ms: u64) -> bool {
                self.jobs.retain(|j| !j.is_watchdog());
                self.jobs.push_back(Job::Watchdog {
                    payload: Box::new(payload),
                    due_ms,
                });
                self.enforce_cap();
                self.claim_worker()
            }

            /// Enqueue/coalesce a reassert for `hwnd` due at
            /// `due_ms` (caller's monotonic clock). `delayed`
            /// marks the post-tao repair of item 17.
            /// Returns true when the caller must spawn the worker.
            pub fn enqueue_reassert(&mut self, hwnd: usize, due_ms: u64, delayed: bool) -> bool {
                // Position of the pending pin, if any: an
                // immediate reassert only coalesces with one on
                // the same side of the pin.
                let pin_idx = self.jobs.iter().position(|j| j.is_pin());
                for (idx, job) in self.jobs.iter_mut().enumerate() {
                    if let Job::Reassert {
                        hwnd: h,
                        due_ms: due,
                        delayed: d,
                        cap_ms,
                    } = job
                    {
                        if *h != hwnd || *d != delayed {
                            continue;
                        }
                        if delayed {
                            // Land after the last tao apply, but
                            // bounded by the cap from first queue.
                            *due = (*due).max(due_ms).min(*cap_ms);
                            return self.claim_worker();
                        }
                        let same_side = match pin_idx {
                            None => true,
                            Some(p) => idx > p,
                        };
                        if same_side {
                            return self.claim_worker();
                        }
                    }
                }
                self.jobs.push_back(Job::Reassert {
                    hwnd,
                    due_ms,
                    delayed,
                    cap_ms: due_ms.saturating_add(DELAYED_CAP_MS),
                });
                self.enforce_cap();
                self.claim_worker()
            }

            /// Take the first DUE job in FIFO order. A delayed
            /// job that is not due yet is skipped (not blocking)
            /// and stays queued.
            pub fn take_due(&mut self, now_ms: u64) -> Option<Job<P, W>> {
                let idx = self.jobs.iter().position(|j| j.due_ms() <= now_ms)?;
                self.jobs.remove(idx)
            }

            /// Earliest due time among queued jobs, for the
            /// worker's wait timeout. None when empty.
            pub fn next_due_ms(&self) -> Option<u64> {
                self.jobs.iter().map(|j| j.due_ms()).min()
            }

            /// Worker exit check, called under the queue lock
            /// when no job is due: if the queue is empty the
            /// worker marks itself stopped and returns true
            /// (exit); otherwise it must keep waiting.
            pub fn finish_if_empty(&mut self) -> bool {
                if self.jobs.is_empty() {
                    self.worker_running = false;
                    true
                } else {
                    false
                }
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn captured() -> Fingerprint {
            Fingerprint {
                pid: 42,
                tid: 7,
                class: "Tauri Window".into(),
                // Frameless widget pinned as a child.
                style_bits: identity_style_bits(WS_CHILD),
                token: 0x1234,
            }
        }

        #[test]
        fn tao_style_rewrite_does_not_kill_identity() {
            // tao hide/show: WS_CHILD cleared, WS_POPUP set,
            // ex-style (not an input here at all) rewritten.
            assert!(fingerprint_matches(
                &captured(),
                42,
                7,
                "Tauri Window",
                WS_POPUP,
                0x1234
            ));
            assert!(fingerprint_matches(
                &captured(),
                42,
                7,
                "Tauri Window",
                WS_CHILD | 0x1000_0000, // WS_VISIBLE
                0x1234
            ));
        }

        #[test]
        fn frame_drift_is_repairable_only_for_the_stamped_widget() {
            // tao restored the full frame: strict identity
            // fails (that is the discriminator), but the
            // repair gate passes for the stamped widget so
            // the strip is reachable, and after stripping
            // strict identity passes again.
            let framed = WS_CHILD | FRAME_BITS;
            assert!(!fingerprint_matches(
                &captured(),
                42,
                7,
                "Tauri Window",
                framed,
                0x1234
            ));
            assert!(fingerprint_matches_for_frame_repair(
                &captured(),
                42,
                7,
                "Tauri Window",
                0x1234
            ));
            let (repaired, _) = repaired_styles(framed, 0, true);
            assert_eq!(repaired & FRAME_BITS, 0);
            assert!(fingerprint_matches(
                &captured(),
                42,
                7,
                "Tauri Window",
                repaired,
                0x1234
            ));
            // Thin title bar only (caption alone) likewise.
            assert!(fingerprint_matches_for_frame_repair(
                &captured(),
                42,
                7,
                "Tauri Window",
                0x1234
            ));
            let (repaired, _) = unpinned_styles(WS_POPUP | WS_CAPTION, 0);
            assert_eq!(repaired & FRAME_BITS, 0);
            // Recycled settings window: same pid/tid/class,
            // no token — never frame-stripped.
            assert!(!fingerprint_matches_for_frame_repair(
                &captured(),
                42,
                7,
                "Tauri Window",
                0
            ));
            // Wrong token / pid / tid / class all refuse.
            for (pid, tid, class, token) in [
                (42, 7, "Tauri Window", 0x9999),
                (99, 7, "Tauri Window", 0x1234),
                (42, 8, "Tauri Window", 0x1234),
                (42, 7, "Other", 0x1234),
            ] {
                assert!(!fingerprint_matches_for_frame_repair(
                    &captured(),
                    pid,
                    tid,
                    class,
                    token
                ));
            }
            // Fingerprint-only identity (token 0 captured)
            // cannot use the repair gate either.
            let mut unstamped = captured();
            unstamped.token = 0;
            assert!(!fingerprint_matches_for_frame_repair(
                &unstamped,
                42,
                7,
                "Tauri Window",
                0
            ));
        }

        #[test]
        fn desktop_client_rect_shifts_by_virtual_origin() {
            // Second monitor left/above primary: virtual
            // origin negative, client rect shifts right/down.
            assert_eq!(
                desktop_client_rect((-100, 50, 300, 250), (-1920, -200)),
                (1820, 250, 2220, 450)
            );
            // Single monitor: unchanged.
            assert_eq!(
                desktop_client_rect((10, 20, 30, 40), (0, 0)),
                (10, 20, 30, 40)
            );
        }

        #[test]
        fn desktop_layer_loss_repins_immediately_then_backs_off() {
            // Was pinned, parent gone: immediate.
            assert!(desktop_layer_repin_due(true, false, false, true, 0, 0));
            // Never pinned (fallback): no poll-rate search.
            assert!(!desktop_layer_repin_due(
                true, false, false, false, 0, 999_999
            ));
            // Hover-interacting / hidden / pinned: never.
            assert!(!desktop_layer_repin_due(true, true, false, true, 0, 0));
            assert!(!desktop_layer_repin_due(false, false, false, true, 0, 0));
            assert!(!desktop_layer_repin_due(true, false, true, true, 0, 0));
            // Failed recovery retries with backoff.
            assert!(!desktop_layer_repin_due(true, false, false, true, 1, 499));
            assert!(desktop_layer_repin_due(true, false, false, true, 1, 500));
            assert!(!desktop_layer_repin_due(true, false, false, true, 3, 1_999));
            assert!(desktop_layer_repin_due(true, false, false, true, 3, 2_000));
            assert!(desktop_layer_repin_due(true, false, false, true, 9, 5_000));
        }

        #[test]
        fn recycled_settings_or_foreign_handle_fails_identity() {
            let settings_style = WS_CAPTION | WS_THICKFRAME | WS_SYSMENU;
            assert!(looks_like_settings_style(settings_style));
            assert!(!fingerprint_matches(
                &captured(),
                42,
                7,
                "Tauri Window",
                settings_style,
                0x1234
            ));
            // Same process/class/style but no property token.
            assert!(!fingerprint_matches(
                &captured(),
                42,
                7,
                "Tauri Window",
                WS_CHILD,
                0
            ));
            assert!(!fingerprint_matches(
                &captured(),
                99,
                7,
                "Tauri Window",
                WS_CHILD,
                0x1234
            ));
            assert!(!fingerprint_matches(
                &captured(),
                42,
                8,
                "Tauri Window",
                WS_CHILD,
                0x1234
            ));
            assert!(!fingerprint_matches(
                &captured(),
                42,
                7,
                "OtherClass",
                WS_CHILD,
                0x1234
            ));
        }

        #[test]
        fn hover_interaction_unpins_and_repins() {
            use InteractionAction::*;
            // Pinned + cursor over the visible widget: unpin.
            assert_eq!(interaction_action(true, false, true, true, false, 0), Unpin);
            // Pinned, cursor elsewhere: hold.
            assert_eq!(
                interaction_action(true, false, true, false, false, 9999),
                Hold
            );
            // Interacting, cursor still inside: hold.
            assert_eq!(interaction_action(false, true, true, true, false, 0), Hold);
            // Away but button held (drag/resize): never re-pin.
            assert_eq!(
                interaction_action(false, true, true, false, true, 9999),
                Hold
            );
            // Away briefly: hold; away 600 ms: re-pin.
            assert_eq!(
                interaction_action(false, true, true, false, false, 599),
                Hold
            );
            assert_eq!(
                interaction_action(false, true, true, false, false, 600),
                Repin
            );
            // Tray-hidden: never unpin; leftover interaction re-pins.
            assert_eq!(interaction_action(true, false, false, true, false, 0), Hold);
            assert_eq!(
                interaction_action(false, true, false, true, false, 0),
                Repin
            );
            // Unpinned fallback (no WorkerW): nothing to do.
            assert_eq!(interaction_action(false, false, true, true, false, 0), Hold);
        }

        #[test]
        fn vacated_rect_only_when_widget_moved() {
            // First observation: nothing vacated yet.
            assert_eq!(vacated_rect(None, (0, 0, 100, 50)), None);
            // Stationary hover: no repaint churn.
            assert_eq!(vacated_rect(Some((0, 0, 100, 50)), (0, 0, 100, 50)), None);
            // Dragged: the old rect must repaint (black trail).
            assert_eq!(
                vacated_rect(Some((0, 0, 100, 50)), (40, 30, 140, 80)),
                Some((0, 0, 100, 50))
            );
            // Resized in place: old rect still vacated in part.
            assert_eq!(
                vacated_rect(Some((0, 0, 100, 50)), (0, 0, 80, 40)),
                Some((0, 0, 100, 50))
            );
        }

        #[test]
        fn point_in_rect_and_unpinned_styles() {
            assert!(point_in_rect(10, 10, 0, 0, 100, 50, 0));
            assert!(!point_in_rect(100, 10, 0, 0, 100, 50, 0));
            assert!(point_in_rect(101, 10, 0, 0, 100, 50, 2));
            assert!(!point_in_rect(-3, 10, 0, 0, 100, 50, 2));
            assert!(point_in_rect(-2, -2, 0, 0, 100, 50, 2));
            let (style, exstyle) = unpinned_styles(WS_CHILD | WS_VISIBLE, WS_EX_APPWINDOW);
            assert_eq!(style & WS_CHILD, 0);
            assert_ne!(style & WS_POPUP, 0);
            assert_ne!(style & WS_VISIBLE, 0);
            assert_ne!(exstyle & WS_EX_TOOLWINDOW, 0);
            assert_eq!(exstyle & WS_EX_APPWINDOW, 0);
        }

        #[test]
        fn failed_pin_restores_only_a_verified_widget() {
            // Round 8, simple item 6: identity failure means
            // the handle may be recycled (settings window) —
            // never restore widget styles/position onto it.
            assert_eq!(pin_failure_action(true), PinFailureAction::Restore);
            assert_eq!(pin_failure_action(false), PinFailureAction::LeaveAlone);
            // WorkerW must still BE WorkerW at use time, not
            // merely a live (possibly recycled) handle.
            assert!(workerw_acceptable(true, "WorkerW"));
            assert!(!workerw_acceptable(true, "Tauri Window"));
            assert!(!workerw_acceptable(true, ""));
            assert!(!workerw_acceptable(false, "WorkerW"));
        }

        #[test]
        fn repair_restores_child_and_toolwindow_when_pinned() {
            // Exactly what tao leaves after hide/show of a pinned
            // widget: popup style, app-window ex-style, no
            // tool-window.
            let (style, exstyle) = repaired_styles(WS_POPUP, WS_EX_APPWINDOW, true);
            assert_eq!(style, WS_CHILD);
            assert_eq!(exstyle, WS_EX_TOOLWINDOW | WS_EX_LAYERED);
            // Already correct: unchanged (caller applies nothing).
            assert_eq!(
                repaired_styles(WS_CHILD, WS_EX_TOOLWINDOW | WS_EX_LAYERED, true),
                (WS_CHILD, WS_EX_TOOLWINDOW | WS_EX_LAYERED)
            );
            // Topmost cleared too.
            let (_, exstyle) = repaired_styles(WS_CHILD, WS_EX_TOOLWINDOW | WS_EX_TOPMOST, true);
            assert_eq!(exstyle, WS_EX_TOOLWINDOW | WS_EX_LAYERED);
        }

        #[test]
        fn layered_always_asserted_and_region_matches_css_radius() {
            // Win11 raised desktop: non-layered WorkerW child
            // renders solid black. Both repairs assert layered.
            let (_, ex) = repaired_styles(WS_POPUP, 0, true);
            assert_ne!(ex & WS_EX_LAYERED, 0);
            let (_, ex) = unpinned_styles(WS_CHILD, 0);
            assert_ne!(ex & WS_EX_LAYERED, 0);
            // CSS radius 30u, u=1.5714 at 880 base: ellipse
            // diameter = 2*30*1.5714 = 94.284 -> 94.
            assert_eq!(rounded_region_ellipse(880, 494), (94, 94));
            assert_eq!(rounded_region_ellipse(308, 173), (33, 33));
            assert_eq!(select_topology(true, true), DesktopTopology::ClassicSibling);
            assert_eq!(
                select_topology(true, false),
                DesktopTopology::ClassicSibling
            );
            assert_eq!(
                select_topology(false, true),
                DesktopTopology::RaisedProgmanChild
            );
            assert_eq!(select_topology(false, false), DesktopTopology::None);
        }

        #[test]
        fn repair_strips_frame_bits_never_framed_black_window() {
            // tao restoring decorations on the pinned child must
            // never leave a framed window: both repairs strip
            // every frame bit, pinned and unpinned alike.
            let framed = WS_POPUP | FRAME_BITS | WS_VISIBLE;
            let (style, _) = repaired_styles(framed, 0, true);
            assert_eq!(style & FRAME_BITS, 0);
            assert_ne!(style & WS_CHILD, 0);
            let (style, _) = unpinned_styles(framed | WS_CHILD, 0);
            assert_eq!(style & FRAME_BITS, 0);
            assert_eq!(style & WS_CHILD, 0);
            assert_ne!(style & WS_POPUP, 0);
            assert_ne!(style & WS_VISIBLE, 0);
        }

        #[test]
        fn repair_unpinned_never_adds_child() {
            let (style, exstyle) = repaired_styles(WS_POPUP, 0, false);
            assert_eq!(style, WS_POPUP);
            assert_eq!(exstyle, WS_EX_TOOLWINDOW | WS_EX_LAYERED);
        }

        #[test]
        fn deferred_queue_single_worker_and_latest_pin_wins() {
            use deferred::{Job, Queue};
            let mut q: Queue<&str> = Queue::default();
            // First enqueue claims the (single) worker; later
            // enqueues never ask for another thread.
            assert!(q.enqueue_pin("first"));
            assert!(!q.enqueue_pin("second"));
            assert!(!q.enqueue_reassert(7, 0, false));
            // The superseded pin is gone; order is pin, reassert.
            assert_eq!(q.len(), 2);
            assert_eq!(q.take_due(0), Some(Job::Pin("second")));
            assert!(matches!(q.take_due(0), Some(Job::Reassert { hwnd: 7, .. })));
            assert_eq!(q.take_due(0), None);
            // Worker exits only on empty, then next enqueue
            // claims a fresh worker.
            assert!(q.finish_if_empty());
            assert!(q.enqueue_reassert(7, 0, false));
            assert!(!q.finish_if_empty());
        }

        #[test]
        fn deferred_reassert_coalesces_but_not_across_pin() {
            use deferred::{Job, Queue};
            let mut q: Queue<&str> = Queue::default();
            q.enqueue_reassert(7, 0, false);
            q.enqueue_reassert(7, 0, false);
            assert_eq!(q.len(), 1);
            // A reassert after a pin must run after the pin: the
            // pre-pin one does not absorb it.
            q.enqueue_pin("pin");
            q.enqueue_reassert(7, 0, false);
            assert_eq!(q.len(), 3);
            assert!(matches!(q.take_due(0), Some(Job::Reassert { .. })));
            assert_eq!(q.take_due(0), Some(Job::Pin("pin")));
            assert!(matches!(q.take_due(0), Some(Job::Reassert { .. })));
            // Spawn failure re-arms the claim without losing jobs.
            let mut q: Queue<&str> = Queue::default();
            assert!(q.enqueue_pin("pin"));
            q.worker_spawn_failed();
            assert!(q.enqueue_reassert(7, 0, false));
            assert_eq!(q.len(), 2);
        }

        #[test]
        fn deferred_delayed_reassert_extends_but_is_capped_and_nonblocking() {
            use deferred::{Job, Queue, DELAYED_CAP_MS};
            let mut q: Queue<&str> = Queue::default();
            q.enqueue_reassert(7, 1_000, true);
            // Repeat (another tao apply) pushes the due time out
            // so the repair lands after the last apply...
            q.enqueue_reassert(7, 1_200, true);
            assert_eq!(q.len(), 1);
            assert_eq!(q.next_due_ms(), Some(1_200));
            // ...but never past the cap, however often repeated.
            q.enqueue_reassert(7, 99_000, true);
            assert_eq!(q.next_due_ms(), Some(1_000 + DELAYED_CAP_MS));
            // Not due yet: an immediate job behind it still runs.
            q.enqueue_pin("pin");
            assert_eq!(q.take_due(1_500), Some(Job::Pin("pin")));
            assert_eq!(q.take_due(1_500), None);
            assert!(matches!(
                q.take_due(1_000 + DELAYED_CAP_MS),
                Some(Job::Reassert {
                    hwnd: 7,
                    delayed: true,
                    ..
                })
            ));
        }

        #[test]
        fn restore_minimized_only_when_visibility_wanted() {
            // Win+D during the pin search: iconic, wanted
            // visible, WS_VISIBLE still set -> restore.
            assert!(should_restore_minimized(true, true, WS_VISIBLE | WS_CHILD));
            // Tray-hidden at queue time: never restored.
            assert!(!should_restore_minimized(true, false, WS_VISIBLE));
            // Tray-hide landed during the search (WS_VISIBLE
            // cleared): never overridden.
            assert!(!should_restore_minimized(true, true, WS_CHILD));
            // Not minimized: nothing to do.
            assert!(!should_restore_minimized(false, true, WS_VISIBLE));
        }

        #[test]
        fn unpinned_search_backs_off_to_a_minute() {
            // Fast first retries (Explorer still starting),
            // then a bounded once-a-minute search — never the
            // old find_workerw every 5 s forever.
            assert_eq!(unpinned_search_delay_secs(0), 5);
            assert_eq!(unpinned_search_delay_secs(1), 5);
            assert_eq!(unpinned_search_delay_secs(2), 10);
            assert_eq!(unpinned_search_delay_secs(3), 20);
            assert_eq!(unpinned_search_delay_secs(4), 40);
            assert_eq!(unpinned_search_delay_secs(5), 60);
            assert_eq!(unpinned_search_delay_secs(1_000), 60);
        }

        #[test]
        fn watchdog_restart_and_respawn_backoff_are_capped() {
            // Round 12, suspected item: panic restart and
            // spawn respawn never give up (giving up leaves
            // the widget unguarded) but back off to once a
            // minute, never a hot spin.
            assert_eq!(restart_backoff_secs(1), 1);
            assert_eq!(restart_backoff_secs(2), 2);
            assert_eq!(restart_backoff_secs(3), 5);
            assert_eq!(restart_backoff_secs(7), 60);
            assert_eq!(restart_backoff_secs(1_000), 60);
            let mut prev = 0;
            for n in 0..=20 {
                let delay = restart_backoff_secs(n);
                assert!(delay >= prev && delay <= 60);
                prev = delay;
            }
            assert_eq!(watchdog_respawn_delay_secs(1), 5);
            assert_eq!(watchdog_respawn_delay_secs(2), 10);
            assert_eq!(watchdog_respawn_delay_secs(5), 60);
            assert_eq!(watchdog_respawn_delay_secs(1_000), 60);
        }

        #[test]
        fn on_dead_retry_is_bounded_and_never_races_a_successor() {
            // Round 12: a panicking on_dead is retried, but
            // bounded, and never after a newer pin/watchdog
            // superseded this one.
            assert!(on_dead_should_retry(0, false));
            assert!(on_dead_should_retry(ON_DEAD_MAX_ATTEMPTS - 1, false));
            assert!(!on_dead_should_retry(ON_DEAD_MAX_ATTEMPTS, false));
            assert!(!on_dead_should_retry(0, true));
        }

        #[test]
        fn deferred_watchdog_respawn_latest_wins_and_waits_for_due() {
            use deferred::{Job, Queue};
            let mut q: Queue<&str, &str> = Queue::default();
            // First enqueue claims the single worker; a
            // newer respawn supersedes the pending one.
            assert!(q.enqueue_watchdog("gen-1", 5_000));
            assert!(!q.enqueue_watchdog("gen-2", 10_000));
            assert_eq!(q.len(), 1);
            assert!(q.has_watchdog());
            // Not due yet: not taken, and the worker must
            // not exit while it is pending (the guard is
            // still owed).
            assert_eq!(q.take_due(9_999), None);
            assert!(!q.finish_if_empty());
            assert_eq!(q.next_due_ms(), Some(10_000));
            // A due pin behind it is not blocked by the
            // not-yet-due respawn.
            q.enqueue_pin("pin");
            assert_eq!(q.take_due(9_999), Some(Job::Pin("pin")));
            // Due: the latest payload runs.
            match q.take_due(10_000) {
                Some(Job::Watchdog { payload, due_ms }) => {
                    assert_eq!(*payload, "gen-2");
                    assert_eq!(due_ms, 10_000);
                }
                other => panic!("expected watchdog job, got {other:?}"),
            }
            assert!(!q.has_watchdog());
            assert!(q.finish_if_empty());
        }

        #[test]
        fn deferred_cap_never_drops_pin_or_watchdog() {
            use deferred::{Job, Queue, MAX_JOBS};
            let mut q: Queue<&str, &str> = Queue::default();
            q.enqueue_pin("pin");
            q.enqueue_watchdog("guard", 60_000);
            for hwnd in 0..100usize {
                q.enqueue_reassert(hwnd, 0, false);
                q.enqueue_reassert(hwnd, 0, true);
            }
            assert!(q.len() <= MAX_JOBS);
            let mut saw_pin = false;
            let mut saw_watchdog = false;
            while let Some(job) = q.take_due(u64::MAX) {
                saw_pin |= matches!(job, Job::Pin("pin"));
                saw_watchdog |= matches!(job, Job::Watchdog { .. });
            }
            assert!(saw_pin);
            assert!(saw_watchdog);
        }

        #[test]
        fn deferred_worker_death_rearms_claim_and_keeps_jobs() {
            use deferred::{Job, Queue};
            let mut q: Queue<&str> = Queue::default();
            assert!(q.enqueue_pin("pin"));
            assert!(q.has_jobs());
            // Worker died with the pin still queued: the next
            // enqueue must claim a fresh worker, job intact.
            q.worker_died();
            assert!(q.enqueue_reassert(7, 0, false));
            assert_eq!(q.take_due(0), Some(Job::Pin("pin")));
            assert!(matches!(q.take_due(0), Some(Job::Reassert { hwnd: 7, .. })));
            assert!(!q.has_jobs());
        }

        #[test]
        fn deferred_queue_is_bounded_and_never_drops_pin() {
            use deferred::{Job, Queue, MAX_JOBS};
            let mut q: Queue<&str> = Queue::default();
            q.enqueue_pin("pin");
            for hwnd in 0..100usize {
                q.enqueue_reassert(hwnd, 0, false);
                q.enqueue_reassert(hwnd, 0, true);
            }
            assert!(q.len() <= MAX_JOBS);
            let mut saw_pin = false;
            while let Some(job) = q.take_due(u64::MAX) {
                saw_pin |= matches!(job, Job::Pin("pin"));
            }
            assert!(saw_pin);
        }
    }
}

#[cfg(windows)]
mod imp {
    use super::style_logic;
    use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
    use windows_sys::core::BOOL;
    use windows_sys::Win32::Foundation::{HANDLE, HWND, LPARAM, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, FindWindowExW, FindWindowW, GetClassNameW, GetParent, GetPropW,
        GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindow,
        SendMessageTimeoutW, SetParent, SetPropW, SetWindowLongPtrW, SetWindowPos, ShowWindow,
        GWL_EXSTYLE, GWL_STYLE, HWND_BOTTOM, SMTO_NORMAL, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SW_RESTORE, WS_CAPTION, WS_CHILD, WS_EX_APPWINDOW,
        WS_EX_LAYERED, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP,
        WS_SYSMENU, WS_THICKFRAME, WS_VISIBLE,
    };

    // The pure logic mirrors these Win32 values so it can be
    // tested off Windows; pin the mirror at compile time.
    const _: () = {
        assert!(style_logic::WS_CHILD == WS_CHILD);
        assert!(style_logic::WS_POPUP == WS_POPUP);
        assert!(style_logic::WS_CAPTION == WS_CAPTION);
        assert!(style_logic::WS_THICKFRAME == WS_THICKFRAME);
        assert!(style_logic::WS_SYSMENU == WS_SYSMENU);
        assert!(style_logic::WS_MINIMIZEBOX == WS_MINIMIZEBOX);
        assert!(style_logic::WS_MAXIMIZEBOX == WS_MAXIMIZEBOX);
        assert!(style_logic::WS_EX_TOPMOST == WS_EX_TOPMOST);
        assert!(style_logic::WS_EX_TOOLWINDOW == WS_EX_TOOLWINDOW);
        assert!(style_logic::WS_EX_APPWINDOW == WS_EX_APPWINDOW);
        assert!(style_logic::WS_EX_LAYERED == WS_EX_LAYERED);
        assert!(style_logic::WS_VISIBLE == WS_VISIBLE);
    };

    /// Undocumented Explorer message: spawn the WorkerW behind the icons.
    const WM_SPAWN_WORKERW: u32 = 0x052C;

    // Declared directly: windows-sys' Win32_System_Threading
    // feature is not enabled in Cargo.toml, and this one stable
    // kernel32 export does not justify changing it from here.
    extern "system" {
        fn GetCurrentThreadId() -> u32;
        // Declared directly for the same reason: GetCursorPos /
        // GetAsyncKeyState live in windows-sys features that are
        // not enabled, and two stable user32 exports do not
        // justify widening Cargo.toml.
        fn GetCursorPos(point: *mut CursorPoint) -> i32;
        fn GetAsyncKeyState(vkey: i32) -> i16;
        // RedrawWindow / GetDesktopWindow live in windows-sys
        // features that are not enabled (Graphics_Gdi); two
        // stable user32 exports, declared directly like above.
        fn GetDesktopWindow() -> HWND;
        fn RedrawWindow(hwnd: HWND, rect: *const RECT, region: usize, flags: u32) -> i32;
        fn GetSystemMetrics(index: i32) -> i32;
        // gdi32/user32 region exports, declared directly like
        // above (Graphics_Gdi feature not enabled).
        fn CreateRoundRectRgn(
            left: i32,
            top: i32,
            right: i32,
            bottom: i32,
            ellipse_width: i32,
            ellipse_height: i32,
        ) -> usize;
        fn SetWindowRgn(hwnd: HWND, region: usize, redraw: i32) -> i32;
        fn SetLayeredWindowAttributes(hwnd: HWND, color_key: u32, alpha: u8, flags: u32) -> i32;
    }
    // Virtual-screen origin metrics (stable Win32 values).
    const SM_XVIRTUALSCREEN: i32 = 76;
    const SM_YVIRTUALSCREEN: i32 = 77;

    // RedrawWindow flags (stable Win32 values).
    const RDW_INVALIDATE: u32 = 0x0001;
    const RDW_ERASE: u32 = 0x0004;
    const RDW_ALLCHILDREN: u32 = 0x0080;
    const RDW_UPDATENOW: u32 = 0x0100;

    /// Force the desktop (wallpaper + icons) to repaint a
    /// screen rect the widget just vacated. Without this, the
    /// transparent widget dragged while hover-unpinned leaves
    /// a black rectangle at its old position: Explorer never
    /// invalidates the area the WorkerW child used to cover
    /// (Ahmed's device test, 23 Dec 2026). RDW_ALLCHILDREN
    /// reaches Progman/WorkerW/DefView under the desktop
    /// window. RedrawWindow takes CLIENT coordinates of the
    /// desktop window, whose origin is the VIRTUAL-screen
    /// top-left — negative with a monitor left of / above
    /// the primary — so the screen rect is shifted by that
    /// origin (raw screen coords repainted the wrong area
    /// on multi-monitor setups).
    pub fn invalidate_desktop_rect(rect: (i32, i32, i32, i32)) {
        let origin = unsafe {
            (
                GetSystemMetrics(SM_XVIRTUALSCREEN),
                GetSystemMetrics(SM_YVIRTUALSCREEN),
            )
        };
        let client = style_logic::desktop_client_rect(rect, origin);
        let r = RECT {
            left: client.0,
            top: client.1,
            right: client.2,
            bottom: client.3,
        };
        unsafe {
            RedrawWindow(
                GetDesktopWindow(),
                &r,
                0,
                RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_UPDATENOW,
            );
        }
    }

    #[repr(C)]
    struct CursorPoint {
        x: i32,
        y: i32,
    }

    fn cursor_pos() -> Option<(i32, i32)> {
        let mut point = CursorPoint { x: 0, y: 0 };
        if unsafe { GetCursorPos(&mut point) } == 0 {
            None
        } else {
            Some((point.x, point.y))
        }
    }

    fn left_button_down() -> bool {
        // VK_LBUTTON = 0x01; high bit set while held.
        (unsafe { GetAsyncKeyState(0x01) }) < 0
    }

    /// True while the widget is temporarily unpinned for hover
    /// interaction. The watchdog must not re-pin (or read the
    /// unpinned state as a failed pin) while this is set; the
    /// interaction thread owns re-pinning.
    static INTERACTION_UNPINNED: AtomicBool = AtomicBool::new(false);

    fn current_thread_id() -> u32 {
        unsafe { GetCurrentThreadId() }
    }

    /// Window property stamped on the widget at pin time. A recycled
    /// HWND (settings window, foreign window) does not carry it, and
    /// the per-pin token value distinguishes the current widget from
    /// any earlier stamp. Removed automatically when the window is
    /// destroyed; the stored value is not a real handle and is never
    /// closed by the system.
    const WIDGET_PROP: &str = "MeeqatWidgetWindow.v1";

    /// Last verified WorkerW origin (hwnd, x, y), so
    /// `parent_origin` can answer without blocking the main
    /// thread on `PIN_LOCK` while a watchdog/pin action runs
    /// (audit round 3, item 4 + simple parent_origin item).
    static PARENT_ORIGIN_CACHE: std::sync::Mutex<Option<(usize, i32, i32)>> =
        std::sync::Mutex::new(None);

    /// Serializes pin() calls against watchdog actions, so a
    /// replacement pin and a watchdog tick can never interleave
    /// (e.g. both calling SetParent, or a stale watchdog firing
    /// on_dead for a window a fresh pin just replaced).
    ///
    /// INVARIANT (audit round 3, item 4): the main thread NEVER
    /// blocks on this lock. Raw watchdog/pin calls (SetParent,
    /// SetWindowPos) send messages to the widget's owning (main)
    /// thread and wait for it; if the main thread were parked on
    /// PIN_LOCK without pumping messages that is a permanent
    /// deadlock. Every main-thread entry point (`pin`,
    /// `window_alive`, `parent_origin`, `reassert`) therefore
    /// uses `try_lock` and defers or answers from cache when
    /// contended; only background threads ever wait on the lock.
    static PIN_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    /// Watchdog generation: every pin/replacement increments it;
    /// a watchdog whose generation is no longer current exits
    /// without acting. Exactly one watchdog is ever live.
    static WATCHDOG_GENERATION: AtomicU64 = AtomicU64::new(0);
    /// Source of unique per-pin property tokens.
    static TOKEN_COUNTER: AtomicUsize = AtomicUsize::new(0);
    /// Identity of the last pinned widget, kept even after its
    /// death so `window_alive` can reject a recycled handle until
    /// the recreated widget is pinned and replaces it.
    static WIDGET_IDENTITY: std::sync::Mutex<Option<WidgetIdentity>> = std::sync::Mutex::new(None);

    #[derive(Clone)]
    struct WidgetIdentity {
        hwnd: usize,
        fingerprint: style_logic::Fingerprint,
    }

    /// Payload of a deferred pin job.
    #[derive(Clone)]
    struct PinJob {
        window: tauri::WebviewWindow,
        on_dead: std::sync::Arc<dyn Fn() + Send + Sync>,
        /// Visibility wanted when the pin was queued (round 5,
        /// item 8): a Win+D minimize during the WorkerW search
        /// must be undone at pin time, a tray-hidden widget
        /// must stay hidden.
        desired_visible: bool,
        /// Panic retries already spent on this job (bounded).
        attempts: u8,
    }

    /// Payload of a deferred watchdog-respawn job (round
    /// 12): everything needed to re-attempt the spawn for
    /// one watchdog generation after a failure.
    #[derive(Clone)]
    struct WatchdogJob {
        identity: WidgetIdentity,
        generation: u64,
        on_dead: std::sync::Arc<dyn Fn() + Send + Sync>,
        first_delay: std::time::Duration,
        /// Failed spawn rounds so far (drives the backoff).
        attempts: u32,
    }

    /// The single bounded deferred-work queue (items 7 + 17):
    /// pins and reasserts that must not run on the calling
    /// thread or wait on PIN_LOCK. Exactly one worker thread
    /// drains it (spawned on demand, exits when empty);
    /// coalescing/ordering rules live in the pure
    /// `style_logic::deferred::Queue`, unit-tested on Linux.
    static DEFERRED: std::sync::Mutex<style_logic::deferred::Queue<PinJob, WatchdogJob>> =
        std::sync::Mutex::new(style_logic::deferred::Queue::new());
    static DEFERRED_READY: std::sync::Condvar = std::sync::Condvar::new();

    /// Monotonic ms clock for delayed reasserts.
    fn now_ms() -> u64 {
        static EPOCH: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
        EPOCH
            .get_or_init(std::time::Instant::now)
            .elapsed()
            .as_millis() as u64
    }

    /// Delay before the extra post-tao reassert (item 17).
    /// Long enough for a posted tao apply_diff to land on a
    /// normally-pumping main thread; the watchdog is the
    /// backstop beyond that (see the public wrapper doc).
    const DELAYED_REASSERT_MS: u64 = 250;

    fn lock<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
        mutex
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Non-panicking log line (round 12): eprintln! panics
    /// when stderr is broken, and in the few spots OUTSIDE
    /// a catch_unwind (watchdog/deferred entry restart
    /// paths, the on_dead firing path, and the pin/reassert
    /// entry paths on the caller's thread, round 14) that
    /// panic would kill the very guard being restarted or
    /// propagate to the caller. Everywhere
    /// else eprintln! stays: those panics are caught and
    /// the loop/job restarts.
    fn log_line(msg: &str) {
        use std::io::Write;
        let _ = writeln!(std::io::stderr(), "{msg}");
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// Wake the deferred worker, spawning it first if this
    /// enqueue claimed it. Spawn failure is retried a bounded
    /// number of times (round 5, simple item: one failed spawn
    /// used to leave jobs queued until some unrelated future
    /// enqueue happened to retry); if every attempt fails the
    /// claim is re-armed so the next enqueue retries, and jobs
    /// stay queued — never run inline on a caller that must
    /// not block.
    ///
    /// Returns true only when a live worker is confirmed to
    /// own the queue: either one was already running (the
    /// claim is only ever held by a live worker — it is
    /// re-armed under the queue lock before any exit), or
    /// the spawn just succeeded. `pin` cancels the old
    /// watchdog only on that confirmation (round 7, simple
    /// item): cancelling first and then failing to spawn
    /// left the widget with neither watchdog nor pin.
    fn wake_deferred_worker(spawn_needed: bool) -> bool {
        DEFERRED_READY.notify_all();
        if !spawn_needed {
            return true;
        }
        for attempt in 0..3 {
            match std::thread::Builder::new()
                .name("meeqat-desktop-deferred".into())
                .spawn(deferred_worker_entry)
            {
                Ok(_) => return true,
                Err(_) if attempt < 2 => {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                Err(_) => {}
            }
        }
        lock(&DEFERRED).worker_spawn_failed();
        // log_line, not eprintln! (round 14): pin/reassert
        // callers reach this on the main thread outside
        // catch_unwind, so a broken stderr must not panic
        // into them — least of all when thread spawning is
        // already failing.
        log_line("[meeqat] desktop pin: deferred worker spawn failed; will retry");
        false
    }

    /// Queue a pin; true when a live deferred worker is
    /// confirmed to run it (see `wake_deferred_worker`).
    fn queue_pin(job: PinJob) -> bool {
        let spawn_needed = lock(&DEFERRED).enqueue_pin(job);
        wake_deferred_worker(spawn_needed)
    }

    fn queue_reassert(hwnd: HWND, delayed: bool) {
        let due = if delayed {
            now_ms().saturating_add(DELAYED_REASSERT_MS)
        } else {
            0
        };
        let spawn_needed = lock(&DEFERRED).enqueue_reassert(hwnd as usize, due, delayed);
        // A reassert has no watchdog to protect: on spawn
        // failure it simply stays queued for the next enqueue
        // (the watchdog also repairs drift), so the
        // confirmation result is not needed here.
        let _ = wake_deferred_worker(spawn_needed);
    }

    /// Queue a watchdog respawn after a failed spawn round
    /// (round 12, suspected item): due after the capped
    /// backoff for the rounds already failed, superseding
    /// any pending respawn. The deferred worker executes
    /// it (generation re-checked there); if the worker
    /// itself cannot spawn right now the job stays queued
    /// and the next enqueue retries the worker, the same
    /// accepted pattern as pin jobs — but unlike the old
    /// "next pin retries" log, the retry is actually
    /// scheduled and needs no unrelated future pin. All
    /// respawn enqueues happen on the single deferred
    /// worker thread under PIN_LOCK (spawn_watchdog is
    /// only reached from pin/refusal paths there), so a
    /// stale respawn can never supersede a newer
    /// generation's pending one. The worker stays alive
    /// waiting while a respawn is pending: the guard is
    /// still owed.
    fn queue_watchdog_respawn(job: WatchdogJob) {
        let due = now_ms().saturating_add(
            style_logic::watchdog_respawn_delay_secs(job.attempts).saturating_mul(1_000),
        );
        let spawn_needed = lock(&DEFERRED).enqueue_watchdog(job, due);
        let _ = wake_deferred_worker(spawn_needed);
    }

    /// Deferred worker entry: a panic anywhere in the loop
    /// (round 5, simple item) must not kill deferred pinning
    /// for the rest of the session. While jobs remain the
    /// loop is restarted with capped backoff and NO restart
    /// bound (round 12): the old bound of 8 left queued
    /// pins — whose queueing already cancelled the old
    /// watchdog — stranded until some unrelated enqueue,
    /// i.e. the widget unguarded. One thread retrying at
    /// most once a minute is the bounded cost. The
    /// consecutive count resets when the loop ran
    /// healthily for a minute before panicking.
    fn deferred_worker_entry() {
        let mut consecutive_panics = 0u32;
        loop {
            let started = std::time::Instant::now();
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(deferred_worker));
            match result {
                Ok(()) => return,
                Err(_) => {
                    log_line("[meeqat] desktop pin: deferred worker panicked; restarting");
                    let mut queue = lock(&DEFERRED);
                    if !queue.has_jobs() {
                        queue.finish_if_empty();
                        return;
                    }
                    drop(queue);
                    consecutive_panics = if started.elapsed() >= std::time::Duration::from_secs(60)
                    {
                        1
                    } else {
                        consecutive_panics.saturating_add(1)
                    };
                    std::thread::sleep(std::time::Duration::from_secs(
                        style_logic::restart_backoff_secs(consecutive_panics),
                    ));
                }
            }
        }
    }

    /// The one deferred worker. Waits on the condvar until a
    /// job is due (delayed reasserts), executes jobs in queue
    /// order, and exits when the queue drains. Pin jobs search
    /// for WorkerW OUTSIDE `PIN_LOCK` (item 7) and only take
    /// the lock for the reparent itself. Each job runs under
    /// catch_unwind: one panicking job is retried once (pin;
    /// past that, a watchdog is installed over the registered
    /// identity so the widget is never left unguarded, round
    /// 12), re-queued with backoff (watchdog respawn), or
    /// dropped (reassert; the watchdog also repairs drift),
    /// never taking the worker — and every later pin — with it.
    fn deferred_worker() {
        loop {
            let job = {
                let mut queue = lock(&DEFERRED);
                loop {
                    if let Some(job) = queue.take_due(now_ms()) {
                        break job;
                    }
                    if queue.finish_if_empty() {
                        return;
                    }
                    let wait = queue
                        .next_due_ms()
                        .map(|due| due.saturating_sub(now_ms()))
                        .unwrap_or(0);
                    let (guard, _) = DEFERRED_READY
                        .wait_timeout(queue, std::time::Duration::from_millis(wait.max(1)))
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    queue = guard;
                }
            };
            match job {
                style_logic::deferred::Job::Pin(job) => {
                    let retry = job.clone();
                    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        // Skip the (possibly ~2 s) WorkerW search
                        // when the target is already known-dead or
                        // foreign; pin_locked re-verifies under the
                        // lock and refuses, so passing None then is
                        // safe. The search itself never runs under
                        // PIN_LOCK and never on the main thread.
                        let searchable = hwnd_of(&job.window).is_some_and(|hwnd| {
                            let registered = lock(&WIDGET_IDENTITY).clone();
                            let framed_but_ours = registered.as_ref().is_some_and(|identity| {
                                identity.hwnd == hwnd as usize
                                    && identity_matches_for_frame_repair(hwnd, identity)
                            });
                            (fallback_alive(hwnd) || framed_but_ours)
                                && registered.as_ref().is_none_or(|identity| {
                                    identity.hwnd != hwnd as usize
                                        || identity_matches(hwnd, identity)
                                        || identity_matches_for_frame_repair(hwnd, identity)
                                })
                        });
                        let workerw = if searchable { find_workerw() } else { None };
                        let _guard = lock(&PIN_LOCK);
                        pin_locked(
                            &job.window,
                            job.on_dead.clone(),
                            workerw,
                            job.desired_visible,
                        );
                    }));
                    if result.is_err() {
                        // log_line: a panic here would lose the
                        // pin with the old watchdog cancelled.
                        log_line("[meeqat] desktop pin: pin job panicked");
                        if retry.attempts < 1 {
                            let mut retry = retry;
                            retry.attempts += 1;
                            // Worker (this thread) is alive, so the
                            // claim stays ours; just requeue —
                            // unless a newer pin queued meanwhile,
                            // which the retry must not supersede
                            // (and which installs its own watchdog
                            // when it lands).
                            let mut queue = lock(&DEFERRED);
                            if !queue.has_pin() {
                                let _ = queue.enqueue_pin(retry);
                            }
                            drop(queue);
                            DEFERRED_READY.notify_all();
                        } else {
                            let newer_pin_queued = lock(&DEFERRED).has_pin();
                            if !newer_pin_queued {
                                // Retry exhausted and no newer pin
                                // queued (round 12): queueing this
                                // pin already cancelled the old
                                // watchdog, so dropping it here
                                // would leave the widget unguarded.
                                // Install a watchdog over the
                                // registered identity instead (the
                                // refusal path does exactly that),
                                // so a dead widget still recreates
                                // via on_dead. A pin queued after
                                // this check replaces that watchdog
                                // when it lands; its generation
                                // compare-exchange in pin() simply
                                // fails against the bump below.
                                let _guard = lock(&PIN_LOCK);
                                refuse_pin_locked(
                                    retry.on_dead.clone(),
                                    "pin job panicked past its retry",
                                );
                            }
                        }
                    }
                }
                style_logic::deferred::Job::Watchdog { payload, .. } => {
                    // Watchdog respawn (round 12): re-attempt
                    // the spawn for this generation. A
                    // superseded generation drops silently —
                    // the newer pin/watchdog owns the guard.
                    // Failure re-queues with the next backoff;
                    // even a panic here re-queues rather than
                    // abandoning the guard.
                    let job = *payload;
                    let retry = job.clone();
                    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        let _guard = lock(&PIN_LOCK);
                        if WATCHDOG_GENERATION.load(Ordering::SeqCst) != job.generation {
                            return;
                        }
                        if !attempt_watchdog_spawn(&job) {
                            let mut next = job.clone();
                            next.attempts = next.attempts.saturating_add(1);
                            queue_watchdog_respawn(next);
                        }
                    }));
                    if result.is_err() {
                        log_line("[meeqat] desktop pin: watchdog respawn panicked; re-queueing");
                        let mut next = retry;
                        next.attempts = next.attempts.saturating_add(1);
                        queue_watchdog_respawn(next);
                    }
                }
                style_logic::deferred::Job::Reassert { hwnd, .. } => {
                    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        let _guard = lock(&PIN_LOCK);
                        reassert_locked(hwnd as HWND);
                    }));
                    if result.is_err() {
                        log_line("[meeqat] desktop pin: reassert job panicked");
                    }
                }
            }
        }
    }

    fn class_name(hwnd: HWND) -> String {
        let mut buf = [0u16; 128];
        let len = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
        if len <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..len as usize])
    }

    fn window_rect(hwnd: HWND) -> Option<RECT> {
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if unsafe { GetWindowRect(hwnd, &mut rect) } == 0 {
            None
        } else {
            Some(rect)
        }
    }

    fn pid_tid(hwnd: HWND) -> (u32, u32) {
        let mut pid: u32 = 0;
        let tid = unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        (pid, tid)
    }

    fn full_style(hwnd: HWND) -> u32 {
        unsafe { GetWindowLongPtrW(hwnd, GWL_STYLE) as u32 }
    }

    /// Used to refuse pinning (or trusting) a settings window
    /// that recycled the widget's HWND.
    fn looks_like_settings(hwnd: HWND) -> bool {
        style_logic::looks_like_settings_style(full_style(hwnd))
    }

    /// Pre-identity check (before the first pin, or a freshly
    /// recreated window not yet pinned): a live window of this
    /// process, with a class, that is not styled like settings.
    /// Stronger than IsWindow alone; the full identity check below
    /// takes over once pinned.
    fn fallback_alive(hwnd: HWND) -> bool {
        if unsafe { IsWindow(hwnd) } == 0 {
            return false;
        }
        let (pid, tid) = pid_tid(hwnd);
        pid == std::process::id()
            && tid != 0
            && !class_name(hwnd).is_empty()
            && !looks_like_settings(hwnd)
    }

    fn capture_identity(hwnd: HWND, token: usize) -> Option<WidgetIdentity> {
        if !fallback_alive(hwnd) {
            return None;
        }
        let (pid, tid) = pid_tid(hwnd);
        Some(WidgetIdentity {
            hwnd: hwnd as usize,
            fingerprint: style_logic::Fingerprint {
                pid,
                tid,
                class: class_name(hwnd),
                // Desired frameless state, not whatever
                // partial frame tao had restored at capture
                // time: capturing drifted bits made strict
                // identity fail after the repair stripped
                // them, stranding the frame repair itself.
                style_bits: 0,
                token,
            },
        })
    }

    /// Full identity verification: same handle, still a window,
    /// same process/thread/class, same discriminator style bits,
    /// and still carrying this pin's property token. Title and
    /// ex-style are excluded on purpose (tao rewrites ex-style
    /// and clears WS_CHILD on hide/show; GetWindowTextW would
    /// message the main thread under PIN_LOCK). A recycled
    /// settings/foreign handle fails several of these.
    fn identity_matches(hwnd: HWND, identity: &WidgetIdentity) -> bool {
        if hwnd as usize != identity.hwnd || unsafe { IsWindow(hwnd) } == 0 {
            return false;
        }
        let (pid, tid) = pid_tid(hwnd);
        let token = if identity.fingerprint.token != 0 {
            let prop = wide(WIDGET_PROP);
            unsafe { GetPropW(hwnd, prop.as_ptr()) as usize }
        } else {
            0
        };
        style_logic::fingerprint_matches(
            &identity.fingerprint,
            pid,
            tid,
            &class_name(hwnd),
            full_style(hwnd),
            token,
        )
    }

    /// Frame-repair gate (see style_logic): same stamped
    /// widget, frame bits ignored. Token must match, so a
    /// recycled settings window never passes.
    fn identity_matches_for_frame_repair(hwnd: HWND, identity: &WidgetIdentity) -> bool {
        if hwnd as usize != identity.hwnd || unsafe { IsWindow(hwnd) } == 0 {
            return false;
        }
        let (pid, tid) = pid_tid(hwnd);
        let prop = wide(WIDGET_PROP);
        let token = unsafe { GetPropW(hwnd, prop.as_ptr()) as usize };
        style_logic::fingerprint_matches_for_frame_repair(
            &identity.fingerprint,
            pid,
            tid,
            &class_name(hwnd),
            token,
        )
    }

    /// Identity check that first REPAIRS frame-bit drift:
    /// strict identity, or (repair gate + strip frame +
    /// strict identity again). This makes the frameless
    /// repair reachable in every state — pinned, hover-
    /// unpinned, dragging, after focus/window changes —
    /// instead of the framed widget failing identity and
    /// every repair path skipping it (thin title bar that
    /// never went away, hover thread dying on drift).
    /// Caller holds PIN_LOCK.
    fn repair_frame_drift(hwnd: HWND, identity: &WidgetIdentity) -> bool {
        if identity_matches(hwnd, identity) {
            return true;
        }
        if !identity_matches_for_frame_repair(hwnd, identity) {
            return false;
        }
        reassert_styles(hwnd);
        identity_matches(hwnd, identity)
    }

    /// Is this handle still the widget? Full identity check when
    /// the registry knows this HWND; the pre-pin fallback otherwise
    /// (fresh recreation not yet pinned, or first launch).
    fn verify_widget(hwnd: HWND) -> bool {
        let registered = lock(&WIDGET_IDENTITY).clone();
        match registered {
            Some(identity) if identity.hwnd == hwnd as usize => identity_matches(hwnd, &identity),
            _ => fallback_alive(hwnd),
        }
    }

    /// Identity check WITHOUT the property token, for use while
    /// `PIN_LOCK` is contended (audit round 4, simple item).
    /// Mid-pin the token is re-stamped before the registry is
    /// updated, so a token check then would transiently read a
    /// live widget as dead; the old code instead answered
    /// "alive" unconditionally, which lies about a truly dead
    /// or recycled handle. The fingerprint alone (pid + tid +
    /// class + discriminator style bits) still rejects the
    /// settings window and foreign windows, and none of these
    /// queries messages the owning thread, so they are safe
    /// from the main thread while a pin action runs. The token
    /// is re-verified on the next uncontended call.
    fn verify_widget_contended(hwnd: HWND) -> bool {
        let registered = lock(&WIDGET_IDENTITY).clone();
        match registered {
            Some(identity) if identity.hwnd == hwnd as usize => {
                if unsafe { IsWindow(hwnd) } == 0 {
                    return false;
                }
                let (pid, tid) = pid_tid(hwnd);
                style_logic::fingerprint_matches(
                    &identity.fingerprint,
                    pid,
                    tid,
                    &class_name(hwnd),
                    full_style(hwnd),
                    // Token ignored by passing the captured one:
                    // fingerprint_matches only compares tokens
                    // when the captured token is non-zero, and
                    // equality here is the deliberate skip.
                    identity.fingerprint.token,
                )
            }
            _ => fallback_alive(hwnd),
        }
    }

    fn next_token() -> usize {
        let n = TOKEN_COUNTER.fetch_add(1, Ordering::SeqCst) + 1;
        // Odd multiplier: never 0 for any reachable n, and tokens
        // look nothing like small integers/handles.
        let token = n.wrapping_mul(2_654_435_761usize);
        if token == 0 {
            1
        } else {
            token
        }
    }

    struct WorkerSearch {
        workerw: HWND,
    }

    /// Classic topology (Win10 / early Win11): a top-level window
    /// hosting SHELLDLL_DefView (the icons), with the WorkerW as the
    /// next top-level sibling behind it.
    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let search = &mut *(lparam as *mut WorkerSearch);
        let def_view = wide("SHELLDLL_DefView");
        let workerw_class = wide("WorkerW");
        let icons = FindWindowExW(
            hwnd,
            std::ptr::null_mut(),
            def_view.as_ptr(),
            std::ptr::null(),
        );
        if !icons.is_null() {
            let workerw = FindWindowExW(
                std::ptr::null_mut(),
                hwnd,
                workerw_class.as_ptr(),
                std::ptr::null(),
            );
            if !workerw.is_null() {
                search.workerw = workerw;
                return 0; // stop enumerating
            }
        }
        1 // continue
    }

    /// Existing WorkerW only, NO spawn message: classic
    /// sibling behind the DefView host, or the newer
    /// Progman-child topology. Hover re-pins and other
    /// routine paths use this first — sending the spawn
    /// message on every hover-leave made Explorer rebuild
    /// the desktop layer needlessly (flicker/disappear).
    fn find_existing_workerw() -> Option<HWND> {
        let mut search = WorkerSearch {
            workerw: std::ptr::null_mut(),
        };
        unsafe {
            EnumWindows(Some(enum_proc), &mut search as *mut WorkerSearch as LPARAM);
        }
        let classic = search.workerw;
        let progman_class = wide("Progman");
        let progman = unsafe { FindWindowW(progman_class.as_ptr(), std::ptr::null()) };
        let child = if progman.is_null() {
            std::ptr::null_mut()
        } else {
            let workerw_class = wide("WorkerW");
            unsafe {
                FindWindowExW(
                    progman,
                    std::ptr::null_mut(),
                    workerw_class.as_ptr(),
                    std::ptr::null(),
                )
            }
        };
        match style_logic::select_topology(!classic.is_null(), !child.is_null()) {
            style_logic::DesktopTopology::ClassicSibling => Some(classic),
            style_logic::DesktopTopology::RaisedProgmanChild => Some(child),
            style_logic::DesktopTopology::None => None,
        }
    }

    fn find_workerw() -> Option<HWND> {
        if let Some(workerw) = find_existing_workerw() {
            return Some(workerw);
        }
        let progman_class = wide("Progman");
        let progman = unsafe { FindWindowW(progman_class.as_ptr(), std::ptr::null()) };
        if progman.is_null() {
            return None; // Explorer not up (yet) — watchdog retries.
        }
        // (0xD, 1) first: on Windows 11 24H2+ raised desktop
        // it is the variant that creates the correct WorkerW;
        // (0, 0) is the legacy fallback. Only sent when no
        // WorkerW exists yet (first pin / Explorer restart).
        for (wparam, lparam) in [(0xDusize, 1isize), (0, 0)] {
            let mut result: usize = 0;
            unsafe {
                SendMessageTimeoutW(
                    progman,
                    WM_SPAWN_WORKERW,
                    wparam,
                    lparam,
                    SMTO_NORMAL,
                    1000,
                    &mut result,
                );
            }
            if let Some(workerw) = find_existing_workerw() {
                return Some(workerw);
            }
        }
        None
    }

    struct HostSearch {
        host: HWND,
    }

    unsafe extern "system" fn enum_host_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let search = &mut *(lparam as *mut HostSearch);
        let def_view = wide("SHELLDLL_DefView");
        let icons = FindWindowExW(
            hwnd,
            std::ptr::null_mut(),
            def_view.as_ptr(),
            std::ptr::null(),
        );
        if !icons.is_null() {
            search.host = hwnd;
            return 0;
        }
        1
    }

    /// The top-level window hosting the desktop icons
    /// (SHELLDLL_DefView), searched fresh every call: a desktop
    /// Refresh rebuilds this layer, so a cached handle goes
    /// stale and the hover-unpinned widget ends up behind the
    /// new icon layer — invisible while hovered, back when the
    /// cursor leaves and it re-pins (Ahmed's device test,
    /// 23 Dec 2026: right-click desktop > Refresh, then hover).
    fn find_desktop_host() -> Option<HWND> {
        let mut search = HostSearch {
            host: std::ptr::null_mut(),
        };
        unsafe {
            EnumWindows(
                Some(enum_host_proc),
                &mut search as *mut HostSearch as LPARAM,
            );
        }
        if search.host.is_null() {
            None
        } else {
            Some(search.host)
        }
    }

    // GetWindow / HWND_NOTOPMOST: stable user32 surface,
    // declared directly like GetCursorPos above.
    extern "system" {
        fn GetWindow(hwnd: HWND, cmd: u32) -> HWND;
    }
    const GW_HWNDPREV: u32 = 3;
    const HWND_NOTOPMOST: HWND = -2isize as HWND;

    /// Where the hover-unpinned widget sits in the z-order:
    /// directly above the desktop icon layer, below whatever
    /// app window is above that. HWND_BOTTOM (the old code)
    /// puts it below Progman/WorkerW themselves — behind the
    /// wallpaper layer, so it vanishes while hovered. The
    /// insert-after handle is the window above the icon host;
    /// when the host is already the top non-topmost window, or
    /// no host is found, HWND_NOTOPMOST keeps it visible above
    /// the desktop for the hover only.
    fn unpinned_insert_after() -> HWND {
        if let Some(host) = find_desktop_host() {
            let above = unsafe { GetWindow(host, GW_HWNDPREV) };
            if !above.is_null() {
                return above;
            }
        }
        HWND_NOTOPMOST
    }

    fn parent_is_workerw(hwnd: HWND) -> bool {
        let parent = unsafe { GetParent(hwnd) };
        !parent.is_null() && class_name(parent) == "WorkerW"
    }

    /// Repair style drift instead of declaring the widget dead
    /// (audit round 3, critical 1): tao rewrites style/ex-style
    /// on hide/show/always-on-bottom, clearing the `WS_CHILD`
    /// and `WS_EX_TOOLWINDOW` pinning added. Re-assert tool-
    /// window ex-style always, and `WS_CHILD` (minus `WS_POPUP`)
    /// when the parent is WorkerW. Only changed values are
    /// written; ANY change — style or ex-style alone — gets
    /// SWP_FRAMECHANGED (round 7, simple item): MSDN
    /// (SetWindowLongPtr) warns that certain window data is
    /// cached and changes do not take effect until
    /// SetWindowPos is called, with SWP_FRAMECHANGED for
    /// frame styles; an ex-style-only repair (the common
    /// tao drift: WS_EX_TOOLWINDOW cleared, style intact)
    /// previously wrote the value with no SetWindowPos at
    /// all, so the cached frame/taskbar treatment could
    /// keep the old ex-style. Caller must have
    /// identity-verified `hwnd`.
    fn reassert_styles(hwnd: HWND) {
        unsafe {
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
            let exstyle = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let (new_style, new_exstyle) = if INTERACTION_UNPINNED.load(Ordering::SeqCst)
                && !parent_is_workerw(hwnd)
            {
                style_logic::unpinned_styles(style as u32, exstyle as u32)
            } else {
                style_logic::repaired_styles(style as u32, exstyle as u32, parent_is_workerw(hwnd))
            };
            let mut changed = false;
            if new_exstyle as i32 as isize != exstyle {
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, new_exstyle as i32 as isize);
                changed = true;
            }
            if new_style as i32 as isize != style {
                SetWindowLongPtrW(hwnd, GWL_STYLE, new_style as i32 as isize);
                changed = true;
            }
            if changed {
                SetWindowPos(
                    hwnd,
                    std::ptr::null_mut(),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
                );
            }
        }
        assert_layered_alpha(hwnd);
        apply_rounded_region(hwnd);
    }

    /// The Win11 raised-desktop rendering contract: layered
    /// child + explicit alpha=255. Without the attributes
    /// call the WebView2 surface renders solid black behind
    /// the icons / on hover transitions. Idempotent; called
    /// from every style repair (pin, unpin, watchdog tick).
    fn assert_layered_alpha(hwnd: HWND) {
        const LWA_ALPHA: u32 = 0x2;
        unsafe {
            SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA);
        }
    }

    /// Clip the opaque widget to its rounded CSS shape.
    /// Re-applied on every style repair (watchdog/interaction
    /// cadence), so resize/scale/DPI changes re-clip within a
    /// poll; SetWindowRgn takes ownership of the region.
    /// Skipped when the size is unchanged since the last
    /// apply, to avoid repaint churn every 50 ms.
    fn apply_rounded_region(hwnd: HWND) {
        static LAST: std::sync::Mutex<(isize, i32, i32)> = std::sync::Mutex::new((0, 0, 0));
        unsafe {
            let mut rect = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            if GetWindowRect(hwnd, &mut rect) == 0 {
                return;
            }
            let (w, h) = (rect.right - rect.left, rect.bottom - rect.top);
            if w <= 0 || h <= 0 {
                return;
            }
            {
                let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
                if *last == (hwnd as isize, w, h) {
                    return;
                }
                *last = (hwnd as isize, w, h);
            }
            let (ew, eh) = style_logic::rounded_region_ellipse(w, h);
            let region = CreateRoundRectRgn(0, 0, w + 1, h + 1, ew, eh);
            if region != 0 {
                SetWindowRgn(hwnd, region, 1);
            }
        }
    }

    /// Restore original styles + position after a failed/aborted
    /// re-parent, so the window is never left a top-level window
    /// carrying WS_CHILD with no parent (audit 21). Position is
    /// relative to the original parent (screen if there was none).
    fn restore_after_failed_pin(
        hwnd: HWND,
        orig_style: isize,
        orig_exstyle: isize,
        rect: RECT,
        orig_origin: (i32, i32),
    ) {
        unsafe {
            // Never restore a frame: orig_style may carry
            // tao-restored caption/thickframe bits, and the
            // widget is frameless in every state.
            let frameless = (orig_style as u32 & !style_logic::FRAME_BITS) as i32 as isize;
            SetWindowLongPtrW(hwnd, GWL_STYLE, frameless);
            SetWindowLongPtrW(
                hwnd,
                GWL_EXSTYLE,
                orig_exstyle | (style_logic::WS_EX_LAYERED as i32 as isize),
            );
            SetWindowPos(
                hwnd,
                HWND_BOTTOM,
                rect.left - orig_origin.0,
                rect.top - orig_origin.1,
                rect.right - rect.left,
                rect.bottom - rect.top,
                SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }

    /// Undo a Show-Desktop minimize (round 5, item 8) when
    /// visibility is wanted. Caller must have identity-verified
    /// `hwnd`. SW_RESTORE returns the window to its pre-minimize
    /// size/position; the caller's SetWindowPos (HWND_BOTTOM,
    /// SWP_NOACTIVATE) then reasserts the desktop layer.
    fn restore_minimized_if_wanted(hwnd: HWND, desired_visible: bool) {
        if style_logic::should_restore_minimized(
            unsafe { IsIconic(hwnd) } != 0,
            desired_visible,
            full_style(hwnd),
        ) {
            unsafe {
                ShowWindow(hwnd, SW_RESTORE);
            }
        }
    }

    /// Try to parent `hwnd` into WorkerW, preserving its exact screen
    /// position and visibility. Returns true when pinned. The
    /// identity is mandatory (round 7, medium 7): the main pin
    /// path used to pass `None`, which made every identity
    /// check in here a no-op, so a handle recycled between
    /// `pin_locked`'s check and SetParent was reparented and
    /// stamped before anything refused it. Callers now always
    /// supply the registered identity (when it matches this
    /// HWND) or a freshly captured+stamped one (new window),
    /// and it is re-verified before any style change and
    /// again immediately before SetParent, so a handle
    /// recycled during the WorkerW search is never
    /// reparented. `workerw` is searched by the caller
    /// OUTSIDE `PIN_LOCK` where possible (the search can wait ~2 s
    /// on Explorer; holding the lock through it only stalls other
    /// background actions — the main thread never waits on the
    /// lock, see the PIN_LOCK invariant).
    fn pin_hwnd(
        hwnd: HWND,
        identity: &WidgetIdentity,
        workerw: Option<HWND>,
        desired_visible: bool,
    ) -> bool {
        // Frame drift is repaired, not fatal, at every
        // identity gate in here (already-pinned included:
        // it used to report success with the frame intact).
        let identity_ok = |hwnd: HWND| repair_frame_drift(hwnd, identity);
        if !identity_ok(hwnd) {
            return false;
        }
        // Win+D before this deferred pin landed minimized the
        // top-level widget (round 5, item 8): restore BEFORE
        // reading the rect (a minimized rect is off-screen
        // garbage) and before reparenting, so it never sits
        // minimized inside WorkerW. A tray-hidden widget
        // (desired_visible false / WS_VISIBLE cleared) is
        // left exactly as it is.
        restore_minimized_if_wanted(hwnd, desired_visible);
        let Some(rect) = window_rect(hwnd) else {
            return false;
        };
        // Class-checked, not just IsWindow (round 8, simple
        // item 6): a WorkerW handle recycled since the
        // search must not receive the widget.
        let Some(workerw) = workerw.filter(|w| {
            style_logic::workerw_acceptable(unsafe { IsWindow(*w) } != 0, &class_name(*w))
        }) else {
            // Fallback: stay as-is; setup already set
            // always-on-bottom. Still repair drift (tool-window,
            // and WS_CHILD if an older WorkerW is still parent).
            if identity_ok(hwnd) {
                reassert_styles(hwnd);
            }
            eprintln!("[meeqat] desktop pin: no WorkerW found, staying always-on-bottom");
            return false;
        };
        if unsafe { GetParent(hwnd) } == workerw {
            // Already pinned is NOT enough (audit round 3,
            // critical 1): tao may have cleared WS_CHILD /
            // WS_EX_TOOLWINDOW on hide/show since the pin.
            // Repair the style before reporting success.
            if identity_ok(hwnd) {
                reassert_styles(hwnd);
            }
            return true;
        }
        let Some(parent_rect) = window_rect(workerw) else {
            if identity_ok(hwnd) {
                reassert_styles(hwnd);
            }
            return false;
        };
        unsafe {
            // Remember the original styles: if SetParent fails the
            // window must not be left a top-level window carrying
            // WS_CHILD with no parent (audit 21).
            let orig_style = GetWindowLongPtrW(hwnd, GWL_STYLE);
            let orig_exstyle = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            // If already a child of a previous WorkerW, a failed
            // re-parent leaves that parent in place, so the restore
            // position must be relative to it, not the screen.
            let orig_parent = GetParent(hwnd);
            let orig_origin = if orig_parent.is_null() {
                (0, 0)
            } else {
                window_rect(orig_parent)
                    .map(|r| (r.left, r.top))
                    .unwrap_or((0, 0))
            };
            // Identity again before writing any style: a
            // handle recycled since the checks above must not
            // even get its styles rewritten (the restore path
            // would then touch a foreign window too).
            if !identity_ok(hwnd) {
                eprintln!(
                    "[meeqat] desktop pin: window identity changed during pin; not reparenting"
                );
                return false;
            }
            // A child window must carry WS_CHILD and not WS_POPUP,
            // plus the tool-window ex-style.
            let (new_style, new_exstyle) =
                style_logic::repaired_styles(orig_style as u32, orig_exstyle as u32, true);
            if new_style as i32 as isize != orig_style {
                SetWindowLongPtrW(hwnd, GWL_STYLE, new_style as i32 as isize);
            }
            if new_exstyle as i32 as isize != orig_exstyle {
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, new_exstyle as i32 as isize);
            }
            // Last-moment identity check: the WorkerW search above
            // can take up to ~2 s, during which Explorer could have
            // died and this handle been recycled. The discriminator
            // style bits are unaffected by the changes just made.
            // Round 8, simple item 6: on identity failure do
            // NOT restore — the window that received the style
            // writes is gone and this handle may now be the
            // settings window; restoring would write the
            // widget's styles/position onto it.
            if !identity_ok(hwnd) {
                eprintln!(
                    "[meeqat] desktop pin: window identity changed during pin; not reparenting"
                );
                return false;
            }
            // WorkerW itself re-verified immediately before
            // SetParent (round 8, simple item 6): it may have
            // died and been recycled since the search/filter.
            // Identity still holds here, so restoring the
            // widget's own styles is safe.
            if !style_logic::workerw_acceptable(IsWindow(workerw) != 0, &class_name(workerw)) {
                if style_logic::pin_failure_action(identity_ok(hwnd))
                    == style_logic::PinFailureAction::Restore
                {
                    restore_after_failed_pin(hwnd, orig_style, orig_exstyle, rect, orig_origin);
                }
                eprintln!("[meeqat] desktop pin: WorkerW changed during pin; not reparenting");
                return false;
            }
            SetParent(hwnd, workerw);
            if GetParent(hwnd) != workerw {
                // Restore only while still the widget (round
                // 8, simple item 6): SetParent failing because
                // the handle died/recycled must not write the
                // widget's styles onto a foreign window.
                if style_logic::pin_failure_action(identity_ok(hwnd))
                    == style_logic::PinFailureAction::Restore
                {
                    restore_after_failed_pin(hwnd, orig_style, orig_exstyle, rect, orig_origin);
                }
                eprintln!("[meeqat] desktop pin: SetParent failed, staying always-on-bottom");
                return false;
            }
            // Identity once more before the position write: a
            // handle recycled during SetParent must not get
            // the widget's rect written onto it.
            if !identity_ok(hwnd) {
                eprintln!(
                    "[meeqat] desktop pin: window identity changed during pin; not repositioning"
                );
                return false;
            }
            // SetParent reinterprets the position as parent-relative,
            // so restore the original screen position explicitly.
            // No SWP_SHOWWINDOW: a tray-hidden widget stays hidden.
            SetWindowPos(
                hwnd,
                HWND_BOTTOM,
                rect.left - parent_rect.left,
                rect.top - parent_rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top,
                SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
        eprintln!(
            "[meeqat] desktop pin: pinned to WorkerW (origin {},{})",
            parent_rect.left, parent_rect.top
        );
        true
    }

    /// Temporarily unpin for hover interaction: back to a
    /// top-level always-on-bottom tool window at the exact same
    /// screen rect, without activation, so clicks/drag/resize
    /// reach the webview. Returns the WorkerW it came from (for
    /// the re-pin) on success. Caller holds PIN_LOCK and has
    /// identity-verified `hwnd`.
    fn unpin_for_interaction(hwnd: HWND, identity: &WidgetIdentity) -> Option<HWND> {
        if !repair_frame_drift(hwnd, identity) {
            return None;
        }
        let parent = unsafe { GetParent(hwnd) };
        if parent.is_null() || class_name(parent) != "WorkerW" {
            return None;
        }
        let rect = window_rect(hwnd)?;
        unsafe {
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
            let exstyle = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let (new_style, new_exstyle) =
                style_logic::unpinned_styles(style as u32, exstyle as u32);
            if new_style as i32 as isize != style {
                SetWindowLongPtrW(hwnd, GWL_STYLE, new_style as i32 as isize);
            }
            if new_exstyle as i32 as isize != exstyle {
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, new_exstyle as i32 as isize);
            }
            if !repair_frame_drift(hwnd, identity) {
                return None;
            }
            SetParent(hwnd, std::ptr::null_mut());
            if !GetParent(hwnd).is_null() {
                return None;
            }
            // Same screen rect (parent-relative coords no longer
            // apply), directly above the desktop icon layer, no
            // activation. NOT HWND_BOTTOM: that drops the widget
            // behind Progman/WorkerW and it disappears while
            // hovered (see unpinned_insert_after).
            SetWindowPos(
                hwnd,
                unpinned_insert_after(),
                rect.left,
                rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top,
                SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
        INTERACTION_UNPINNED.store(true, Ordering::SeqCst);
        Some(parent)
    }

    /// Hover interaction thread (one per watchdog generation):
    /// polls the cursor every 50 ms, unpins while it is over the
    /// visible widget, re-pins into the cached WorkerW after it
    /// has been away 600 ms with no button held (a drag/resize
    /// holds the button, so it can never re-pin mid-gesture).
    /// Exits when superseded or the identity dies (the watchdog
    /// owns recreation). A panic restarts it in-thread, bounded
    /// like the watchdog's, while the generation stays current.
    fn interaction_entry(identity: WidgetIdentity, generation: u64) {
        let mut consecutive_panics = 0u32;
        loop {
            let started = std::time::Instant::now();
            let identity_run = identity.clone();
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
                interaction_loop(identity_run, generation)
            }));
            match result {
                Ok(()) => return,
                Err(_) => {
                    if WATCHDOG_GENERATION.load(Ordering::SeqCst) != generation {
                        return;
                    }
                    consecutive_panics = if started.elapsed() >= std::time::Duration::from_secs(60)
                    {
                        1
                    } else {
                        consecutive_panics.saturating_add(1)
                    };
                    log_line("[meeqat] desktop pin: interaction thread panicked; restarting");
                    let delay = std::time::Duration::from_secs(style_logic::restart_backoff_secs(
                        consecutive_panics,
                    ));
                    if !sleep_cancellable(delay, generation) {
                        return;
                    }
                }
            }
        }
    }

    fn interaction_loop(identity: WidgetIdentity, generation: u64) {
        let mut cached_workerw: Option<HWND> = None;
        let mut away_since: Option<std::time::Instant> = None;
        // Last rect seen while hover-unpinned: a move/resize
        // vacates it, and the desktop must repaint it or a
        // black trail stays behind (see invalidate_desktop_rect).
        let mut last_rect: Option<(i32, i32, i32, i32)> = None;
        // Desktop-layer loss recovery (Refresh rebuilds
        // WorkerW): was_pinned remembers a real pin so its
        // loss re-pins on the next 50 ms poll instead of
        // the 5 s watchdog tick; attempts back off retries.
        let mut was_pinned = false;
        let mut layer_attempts: u32 = 0;
        let mut layer_attempt_at: Option<std::time::Instant> = None;
        loop {
            if WATCHDOG_GENERATION.load(Ordering::SeqCst) != generation {
                return;
            }
            enum Act {
                Hold,
                Repin,
            }
            let act = {
                let _guard = lock(&PIN_LOCK);
                if WATCHDOG_GENERATION.load(Ordering::SeqCst) != generation {
                    return;
                }
                let hwnd = identity.hwnd as HWND;
                // Frame drift (focus/window changes make tao
                // restore caption bits) is repaired here,
                // not fatal: the old strict check killed
                // this thread, leaving the widget framed
                // and/or stranded unpinned behind the icons
                // (hover-disappear after opening/closing an
                // app, Ahmed's device test).
                if !repair_frame_drift(hwnd, &identity) {
                    return; // watchdog recreates
                }
                let visible = full_style(hwnd) & style_logic::WS_VISIBLE != 0;
                let interacting = INTERACTION_UNPINNED.load(Ordering::SeqCst);
                let pinned = parent_is_workerw(hwnd);
                if pinned {
                    was_pinned = true;
                    layer_attempts = 0;
                    layer_attempt_at = None;
                }
                let cursor_inside = match (cursor_pos(), window_rect(hwnd)) {
                    (Some((x, y)), Some(rect)) => style_logic::point_in_rect(
                        x,
                        y,
                        rect.left,
                        rect.top,
                        rect.right,
                        rect.bottom,
                        2,
                    ),
                    _ => false,
                };
                if cursor_inside {
                    away_since = None;
                } else if away_since.is_none() {
                    away_since = Some(std::time::Instant::now());
                }
                let away_ms = away_since
                    .map(|at| at.elapsed().as_millis() as u64)
                    .unwrap_or(0);
                // While unpinned, repaint whatever rect a drag or
                // resize just vacated (black-trail fix). Runs
                // before the action match so the final position
                // is covered on the re-pin poll too.
                if interacting {
                    if let Some(rect) = window_rect(hwnd) {
                        let current = (rect.left, rect.top, rect.right, rect.bottom);
                        if let Some(vacated) = style_logic::vacated_rect(last_rect, current) {
                            invalidate_desktop_rect(vacated);
                        }
                        last_rect = Some(current);
                    }
                    // Keep the hover-unpinned widget directly
                    // above the desktop icon layer: focus /
                    // window changes (app opened and closed
                    // over it) can restack it behind Progman/
                    // WorkerW, where it vanishes on hover.
                    // Z-order only, no activation, not while
                    // a button is held (drag/resize owns it).
                    if visible && cursor_inside && !left_button_down() {
                        let insert_after = unpinned_insert_after();
                        if insert_after != hwnd {
                            unsafe {
                                SetWindowPos(
                                    hwnd,
                                    insert_after,
                                    0,
                                    0,
                                    0,
                                    0,
                                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
                                );
                            }
                        }
                        // A frame restored mid-hover is
                        // stripped on this same poll.
                        reassert_styles(hwnd);
                    }
                }
                match style_logic::interaction_action(
                    pinned,
                    interacting,
                    visible,
                    cursor_inside,
                    left_button_down(),
                    away_ms,
                ) {
                    style_logic::InteractionAction::Unpin => {
                        if let Some(workerw) = unpin_for_interaction(hwnd, &identity) {
                            cached_workerw = Some(workerw);
                            away_since = None;
                            last_rect =
                                window_rect(hwnd).map(|r| (r.left, r.top, r.right, r.bottom));
                        }
                        Act::Hold
                    }
                    style_logic::InteractionAction::Repin => Act::Repin,
                    style_logic::InteractionAction::Hold => {
                        let ms_since = layer_attempt_at
                            .map(|at| at.elapsed().as_millis() as u64)
                            .unwrap_or(0);
                        if style_logic::desktop_layer_repin_due(
                            visible,
                            interacting,
                            pinned,
                            was_pinned,
                            layer_attempts,
                            ms_since,
                        ) {
                            Act::Repin
                        } else {
                            Act::Hold
                        }
                    }
                }
            };
            if matches!(act, Act::Repin) {
                // WorkerW search OUTSIDE PIN_LOCK (it can
                // wait on Explorer; holding the lock through
                // it stalled every other desktop action and
                // froze the widget mid-hover). Existing
                // WorkerW first: no spawn message on routine
                // hover-leave. Cached handle is the fallback;
                // pin_hwnd class-checks either.
                let workerw = find_workerw().or(cached_workerw);
                let _guard = lock(&PIN_LOCK);
                if WATCHDOG_GENERATION.load(Ordering::SeqCst) != generation {
                    return;
                }
                let hwnd = identity.hwnd as HWND;
                if !repair_frame_drift(hwnd, &identity) {
                    return;
                }
                // Re-verify the state that asked for the
                // re-pin: cursor back inside / button held
                // means the user is interacting again and
                // the unpinned state must stay.
                let visible = full_style(hwnd) & style_logic::WS_VISIBLE != 0;
                let interacting = INTERACTION_UNPINNED.load(Ordering::SeqCst);
                let cursor_inside = match (cursor_pos(), window_rect(hwnd)) {
                    (Some((x, y)), Some(rect)) => style_logic::point_in_rect(
                        x,
                        y,
                        rect.left,
                        rect.top,
                        rect.right,
                        rect.bottom,
                        2,
                    ),
                    _ => false,
                };
                if interacting && visible && (cursor_inside || left_button_down()) {
                    away_since = None;
                } else {
                    INTERACTION_UNPINNED.store(false, Ordering::SeqCst);
                    away_since = None;
                    let pinned_now =
                        pin_hwnd(hwnd, &identity, workerw, visible) && parent_is_workerw(hwnd);
                    if pinned_now {
                        was_pinned = true;
                        layer_attempts = 0;
                        layer_attempt_at = None;
                        cached_workerw = None;
                    } else if was_pinned {
                        layer_attempts = layer_attempts.saturating_add(1);
                        layer_attempt_at = Some(std::time::Instant::now());
                    }
                    // The re-parent itself can leave black
                    // residue at the final rect; repaint it
                    // once the widget is back in WorkerW.
                    if let Some(rect) = last_rect.take() {
                        invalidate_desktop_rect(rect);
                    }
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }

    fn hwnd_of(window: &tauri::WebviewWindow) -> Option<HWND> {
        match window.hwnd() {
            // Tauri returns the `windows` crate HWND wrapping the raw
            // pointer; windows-sys HWND is the raw pointer itself.
            Ok(handle) if !handle.0.is_null() => Some(handle.0),
            _ => None,
        }
    }

    pub fn parent_origin(window: &tauri::WebviewWindow) -> Option<(i32, i32)> {
        let hwnd = hwnd_of(window)?;
        // Serialized with pin/watchdog actions when the lock is
        // free, but NEVER blocking the caller (often the main
        // thread) on PIN_LOCK. While contended, read the live
        // parent instead of answering from cache-or-None (audit
        // round 4, simple item): a cache miss used to return
        // None, lib.rs then skipped the origin compensation,
        // and the widget shifted by the WorkerW origin. These
        // queries do not message the owning thread.
        match PIN_LOCK.try_lock() {
            Ok(_guard) => parent_origin_locked(hwnd),
            Err(std::sync::TryLockError::WouldBlock) => parent_origin_contended(hwnd),
            Err(std::sync::TryLockError::Poisoned(poisoned)) => {
                let _guard = poisoned.into_inner();
                parent_origin_locked(hwnd)
            }
        }
    }

    /// Clear the cached parent origin only when it belongs
    /// to `hwnd` (round 7, simple item): the clears below
    /// used to wipe the cache unconditionally, so a stale
    /// handle's failed read could erase the fresh origin a
    /// recreated widget had just cached, and the next
    /// contended read answered None (skipping the origin
    /// compensation) for no reason.
    fn clear_origin_cache_if(hwnd: HWND) {
        let mut cache = lock(&PARENT_ORIGIN_CACHE);
        if matches!(*cache, Some((cached_hwnd, _, _)) if cached_hwnd == hwnd as usize) {
            *cache = None;
        }
    }

    /// Live parent-origin read while a pin/watchdog action
    /// holds PIN_LOCK. The parent can change mid-read (that is
    /// what the lock holder may be doing), so the read is
    /// bracketed: parent before and after must agree, and the
    /// widget identity must still hold, with a bounded retry.
    /// Only if every attempt races does it fall back to the
    /// last verified cache for this handle.
    fn parent_origin_contended(hwnd: HWND) -> Option<(i32, i32)> {
        for _ in 0..3 {
            if !verify_widget_contended(hwnd) {
                clear_origin_cache_if(hwnd);
                return None;
            }
            let parent = unsafe { GetParent(hwnd) };
            if parent.is_null() || class_name(parent) != "WorkerW" {
                // Genuinely unpinned right now (or mid-reparent
                // between parents): reporting None is honest
                // only if it is stable across a re-read.
                if unsafe { GetParent(hwnd) } == parent {
                    clear_origin_cache_if(hwnd);
                    return None;
                }
                continue;
            }
            let origin = window_rect(parent).map(|r| (r.left, r.top));
            if unsafe { GetParent(hwnd) } == parent && verify_widget_contended(hwnd) {
                if let Some((x, y)) = origin {
                    *lock(&PARENT_ORIGIN_CACHE) = Some((hwnd as usize, x, y));
                }
                return origin;
            }
        }
        match *lock(&PARENT_ORIGIN_CACHE) {
            Some((cached_hwnd, x, y)) if cached_hwnd == hwnd as usize => Some((x, y)),
            _ => None,
        }
    }

    /// Caller holds PIN_LOCK.
    fn parent_origin_locked(hwnd: HWND) -> Option<(i32, i32)> {
        // Never report an origin for a recycled/foreign handle.
        if !verify_widget(hwnd) {
            clear_origin_cache_if(hwnd);
            return None;
        }
        let parent = unsafe { GetParent(hwnd) };
        if parent.is_null() || class_name(parent) != "WorkerW" {
            clear_origin_cache_if(hwnd);
            return None;
        }
        let origin = window_rect(parent).map(|r| (r.left, r.top));
        match origin {
            Some((x, y)) => *lock(&PARENT_ORIGIN_CACHE) = Some((hwnd as usize, x, y)),
            // A failed rect read must not wipe another
            // handle's cached origin either.
            None => clear_origin_cache_if(hwnd),
        }
        origin
    }

    /// Repair style drift after tao show/hide (see the public
    /// wrapper). Identity-verified; deferred to the bounded
    /// worker when PIN_LOCK is contended so the main thread
    /// never blocks, and — from a non-main thread — followed
    /// by a delayed repair that lands after tao's deferred
    /// `PostMessageW` apply (item 17). The widget's owning
    /// thread IS the main/event-loop thread, so comparing
    /// thread ids is the main-thread test.
    pub fn reassert(window: &tauri::WebviewWindow) {
        let Some(hwnd) = hwnd_of(window) else {
            return;
        };
        let (_, owner_tid) = pid_tid(hwnd);
        let from_main = owner_tid != 0 && owner_tid == current_thread_id();
        match PIN_LOCK.try_lock() {
            Ok(_guard) => reassert_locked(hwnd),
            Err(std::sync::TryLockError::WouldBlock) => queue_reassert(hwnd, false),
            Err(std::sync::TryLockError::Poisoned(poisoned)) => {
                let _guard = poisoned.into_inner();
                reassert_locked(hwnd);
            }
        }
        if !from_main {
            // tao may not have applied its rewrite yet; repair
            // again after it lands. Coalesced and capped in
            // the queue, ordered after any pending pin.
            queue_reassert(hwnd, true);
        }
    }

    /// Caller holds PIN_LOCK.
    fn reassert_locked(hwnd: HWND) {
        // Repair before verify for the registered widget:
        // a framed widget fails strict identity, so the
        // old verify-then-repair never reached the strip.
        let registered = lock(&WIDGET_IDENTITY).clone();
        match registered {
            Some(identity) if identity.hwnd == hwnd as usize => {
                if repair_frame_drift(hwnd, &identity) {
                    reassert_styles(hwnd);
                }
            }
            _ => {
                if verify_widget(hwnd) {
                    reassert_styles(hwnd);
                }
            }
        }
    }

    pub fn window_alive(window: &tauri::WebviewWindow) -> bool {
        let Some(hwnd) = hwnd_of(window) else {
            return false;
        };
        // If a pin/watchdog action is in progress, do not block
        // the caller (tray show/toggle), but do not lie either
        // (audit round 4, simple item: contended used to answer
        // "alive" unconditionally). The token-agnostic
        // fingerprint check neither transiently reports dead
        // mid-restamp nor calls a dead/recycled handle alive.
        match PIN_LOCK.try_lock() {
            Ok(_guard) => verify_widget(hwnd),
            Err(std::sync::TryLockError::WouldBlock) => verify_widget_contended(hwnd),
            Err(std::sync::TryLockError::Poisoned(poisoned)) => {
                let _guard = poisoned.into_inner();
                verify_widget(hwnd)
            }
        }
    }

    /// Sleep in short chunks, returning false as soon as this
    /// watchdog's generation is superseded (replaced/cancelled).
    fn sleep_cancellable(duration: std::time::Duration, generation: u64) -> bool {
        let mut remaining = duration;
        loop {
            if WATCHDOG_GENERATION.load(Ordering::SeqCst) != generation {
                return false;
            }
            if remaining.is_zero() {
                return true;
            }
            let chunk = remaining.min(std::time::Duration::from_millis(100));
            std::thread::sleep(chunk);
            remaining -= chunk;
        }
    }

    /// The single watchdog: covers autostart before Explorer is
    /// ready, wallpaper/Explorer changes that recreate WorkerW, and
    /// an Explorer restart. While the identity-verified window
    /// lives pinned it repairs style drift (tao hide/show clears
    /// WS_CHILD/WS_EX_TOOLWINDOW — drift is fixed, never read as
    /// death, audit round 3 critical 1); while it lives unpinned
    /// it retries the pin, searching for WorkerW OUTSIDE PIN_LOCK
    /// so the lock is held only for the quick identity/parent
    /// checks and the reparent itself. When the identity no
    /// longer matches (destroyed, or the handle was recycled by
    /// the settings/foreign window) it invokes `on_dead` once
    /// per death (bounded retries only if the callback itself
    /// panics, round 12) and exits — lib.rs recreates the
    /// widget and its pin
    /// replaces this watchdog. A superseded watchdog (newer pin)
    /// exits silently without acting. Never shows the widget: a
    /// tray-hidden widget stays hidden.
    fn spawn_watchdog(
        identity: WidgetIdentity,
        generation: u64,
        on_dead: std::sync::Arc<dyn Fn() + Send + Sync>,
        first_delay: std::time::Duration,
    ) {
        // Caller holds PIN_LOCK on a background thread; the
        // main thread never waits on it. On spawn failure
        // the respawn is SCHEDULED on the deferred queue
        // (round 12, suspected item) instead of the old
        // "next pin retries" log that left the widget
        // unguarded if no pin ever came. Enqueueing under
        // PIN_LOCK is safe: the deferred worker only ever
        // waits on PIN_LOCK from its own thread, and the
        // wake's bounded spawn retries match the sleeps
        // this path already did under the lock.
        let job = WatchdogJob {
            identity,
            generation,
            on_dead,
            first_delay,
            attempts: 0,
        };
        if !attempt_watchdog_spawn(&job) {
            let mut next = job;
            next.attempts = 1;
            queue_watchdog_respawn(next);
            log_line("[meeqat] desktop pin: watchdog spawn failed; respawn scheduled");
        }
    }

    /// One spawn round: Builder + a few immediate retries
    /// instead of thread::spawn (which panics on OS spawn
    /// failure, round 5 simple item). True when the
    /// watchdog thread is running.
    fn attempt_watchdog_spawn(job: &WatchdogJob) -> bool {
        for attempt in 0..3 {
            let identity = job.identity.clone();
            let generation = job.generation;
            let on_dead = job.on_dead.clone();
            let first_delay = job.first_delay;
            match std::thread::Builder::new()
                .name("meeqat-desktop-watchdog".into())
                .spawn(move || watchdog_entry(identity, generation, on_dead, first_delay))
            {
                Ok(_) => {
                    // Hover interaction thread for the same
                    // generation. Spawn failure is logged, not
                    // fatal: the widget stays pinned (unclickable
                    // until the next pin) rather than unguarded.
                    let identity = job.identity.clone();
                    if std::thread::Builder::new()
                        .name("meeqat-desktop-interaction".into())
                        .spawn(move || interaction_entry(identity, generation))
                        .is_err()
                    {
                        log_line(
                            "[meeqat] desktop pin: interaction thread spawn failed;                              widget stays pinned until next pin",
                        );
                    }
                    return true;
                }
                Err(_) if attempt < 2 => {
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
                Err(_) => {}
            }
        }
        false
    }

    /// Watchdog thread entry (round 12, suspected item): a
    /// panic anywhere in the loop used to kill the guard
    /// silently for the rest of the session. The loop is
    /// restarted in-thread with capped backoff, unbounded,
    /// for as long as this generation stays current; a
    /// superseded generation (newer pin, or the loop's own
    /// self-cancel before firing on_dead) never restarts,
    /// so on_dead cannot double-fire from a resurrection.
    /// AssertUnwindSafe is sound here: shared state is
    /// atomics plus mutexes whose lock() helper recovers
    /// poison (a panic under PIN_LOCK drops the guard
    /// during unwind and the next lock() takes the inner
    /// value), and identity/on_dead are immutable captures
    /// re-cloned per restart. The consecutive count resets
    /// when the loop ran healthily for a minute.
    fn watchdog_entry(
        identity: WidgetIdentity,
        generation: u64,
        on_dead: std::sync::Arc<dyn Fn() + Send + Sync>,
        first_delay: std::time::Duration,
    ) {
        let mut consecutive_panics = 0u32;
        let mut first_delay = first_delay;
        loop {
            let started = std::time::Instant::now();
            let identity_run = identity.clone();
            let on_dead_run = on_dead.clone();
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
                watchdog_loop(identity_run, generation, on_dead_run, first_delay)
            }));
            match result {
                // Normal exit: superseded, or dead and
                // on_dead fired. Never restart.
                Ok(()) => return,
                Err(_) => {
                    if WATCHDOG_GENERATION.load(Ordering::SeqCst) != generation {
                        return;
                    }
                    consecutive_panics = if started.elapsed() >= std::time::Duration::from_secs(60)
                    {
                        1
                    } else {
                        consecutive_panics.saturating_add(1)
                    };
                    log_line("[meeqat] desktop pin: watchdog panicked; restarting");
                    let delay = std::time::Duration::from_secs(style_logic::restart_backoff_secs(
                        consecutive_panics,
                    ));
                    if !sleep_cancellable(delay, generation) {
                        return;
                    }
                    first_delay = std::time::Duration::ZERO;
                }
            }
        }
    }

    /// Fire on_dead with bounded retries (round 12): one
    /// panic in the callback used to mean the dead widget
    /// was never recreated and no guard remained (the
    /// generation is already self-cancelled by then).
    /// Retries stop if the generation moved past this
    /// watchdog's self-cancel value — a newer pin/watchdog
    /// has taken over and its recreation is under way.
    fn fire_on_dead(on_dead: &std::sync::Arc<dyn Fn() + Send + Sync>, generation: u64) {
        let mut attempts_done = 0u32;
        loop {
            attempts_done += 1;
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| on_dead()));
            if result.is_ok() {
                return;
            }
            log_line(&format!(
                "[meeqat] desktop pin: on_dead panicked (attempt {attempts_done})"
            ));
            let superseded =
                WATCHDOG_GENERATION.load(Ordering::SeqCst) != generation.wrapping_add(1);
            if !style_logic::on_dead_should_retry(attempts_done, superseded) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_secs(1));
        }
    }

    fn watchdog_loop(
        identity: WidgetIdentity,
        generation: u64,
        on_dead: std::sync::Arc<dyn Fn() + Send + Sync>,
        first_delay: std::time::Duration,
    ) {
        if !sleep_cancellable(first_delay, generation) {
            return;
        }
        // Unpinned-search backoff (round 7, simple item):
        // consecutive failed pin attempts push the next
        // WorkerW search out (5 s → 60 s cap, see
        // style_logic::unpinned_search_delay_secs) instead
        // of searching every tick forever. The 5 s tick
        // itself stays: identity/death checks and style
        // repair run on every tick, only find_workerw waits.
        let mut unpinned_failures: u32 = 0;
        let mut next_search_at: Option<std::time::Instant> = None;
        loop {
            enum Tick {
                Dead,
                Sleep,
                Pin,
            }
            let tick = {
                let _guard = lock(&PIN_LOCK);
                if WATCHDOG_GENERATION.load(Ordering::SeqCst) != generation {
                    return; // replaced while waiting for the lock
                }
                let hwnd = identity.hwnd as HWND;
                if !repair_frame_drift(hwnd, &identity) {
                    // Self-cancel before releasing the lock so
                    // no other watchdog action can also fire;
                    // the registry keeps the identity so
                    // window_alive rejects a recycled handle
                    // until the recreation is pinned.
                    WATCHDOG_GENERATION.fetch_add(1, Ordering::SeqCst);
                    Tick::Dead
                } else if INTERACTION_UNPINNED.load(Ordering::SeqCst) {
                    // Temporarily unpinned for hover interaction:
                    // not a failed pin. Restore a Win+D minimize
                    // that landed while hovered, repair styles,
                    // and leave re-pinning to the interaction
                    // thread.
                    restore_minimized_if_wanted(
                        hwnd,
                        full_style(hwnd) & style_logic::WS_VISIBLE != 0,
                    );
                    unpinned_failures = 0;
                    next_search_at = None;
                    reassert_styles(hwnd);
                    if repair_frame_drift(hwnd, &identity) {
                        Tick::Sleep
                    } else {
                        WATCHDOG_GENERATION.fetch_add(1, Ordering::SeqCst);
                        Tick::Dead
                    }
                } else if parent_is_workerw(hwnd) {
                    // Pinned: undo a minimize that somehow
                    // landed on the pinned child (item 8),
                    // then repair any tao style drift. The
                    // current WS_VISIBLE bit is the desired
                    // visibility here, so a tray-hidden
                    // widget is never restored.
                    restore_minimized_if_wanted(
                        hwnd,
                        full_style(hwnd) & style_logic::WS_VISIBLE != 0,
                    );
                    // Pinned again: the search backoff resets,
                    // so a later unpin retries fast first.
                    unpinned_failures = 0;
                    next_search_at = None;
                    reassert_styles(hwnd);
                    if repair_frame_drift(hwnd, &identity) {
                        Tick::Sleep
                    } else {
                        WATCHDOG_GENERATION.fetch_add(1, Ordering::SeqCst);
                        Tick::Dead
                    }
                } else if next_search_at.is_some_and(|at| std::time::Instant::now() < at) {
                    // Unpinned but backing off: keep the 5 s
                    // identity/style tick, skip only the
                    // WorkerW search until it is due.
                    reassert_styles(hwnd);
                    if repair_frame_drift(hwnd, &identity) {
                        Tick::Sleep
                    } else {
                        WATCHDOG_GENERATION.fetch_add(1, Ordering::SeqCst);
                        Tick::Dead
                    }
                } else {
                    Tick::Pin
                }
            };
            match tick {
                Tick::Dead => {
                    // log_line, not eprintln!: the generation
                    // is already self-cancelled here, so a
                    // panic before fire_on_dead would strand
                    // the recreation with no guard (round 12).
                    log_line(
                        "[meeqat] desktop pin: widget window died (Explorer restart?); recreating",
                    );
                    fire_on_dead(&on_dead, generation);
                    return;
                }
                Tick::Sleep => {}
                Tick::Pin => {
                    // Search outside the lock (can wait ~2 s
                    // on Explorer), then re-verify generation
                    // + identity under the lock before acting.
                    let workerw = find_workerw();
                    let dead = {
                        let _guard = lock(&PIN_LOCK);
                        if WATCHDOG_GENERATION.load(Ordering::SeqCst) != generation {
                            return;
                        }
                        let hwnd = identity.hwnd as HWND;
                        if !repair_frame_drift(hwnd, &identity) {
                            WATCHDOG_GENERATION.fetch_add(1, Ordering::SeqCst);
                            true
                        } else {
                            let pinned = pin_hwnd(
                                hwnd,
                                &identity,
                                workerw,
                                full_style(hwnd) & style_logic::WS_VISIBLE != 0,
                            ) && parent_is_workerw(hwnd);
                            if pinned {
                                unpinned_failures = 0;
                                next_search_at = None;
                            } else {
                                unpinned_failures = unpinned_failures.saturating_add(1);
                                next_search_at = Some(
                                    std::time::Instant::now()
                                        + std::time::Duration::from_secs(
                                            style_logic::unpinned_search_delay_secs(
                                                unpinned_failures,
                                            ),
                                        ),
                                );
                            }
                            // Re-verify after the pin attempt:
                            // Explorer may have died during it.
                            if repair_frame_drift(hwnd, &identity) {
                                false
                            } else {
                                WATCHDOG_GENERATION.fetch_add(1, Ordering::SeqCst);
                                true
                            }
                        }
                    };
                    if dead {
                        log_line(
                            "[meeqat] desktop pin: widget window died (Explorer restart?); recreating",
                        );
                        fire_on_dead(&on_dead, generation);
                        return;
                    }
                }
            }
            if !sleep_cancellable(std::time::Duration::from_secs(5), generation) {
                return;
            }
        }
    }

    /// Replace the watchdog with one guarding `identity`. Caller
    /// must hold PIN_LOCK. Bumping the generation cancels the
    /// previous watchdog wherever it is (sleeping or lock-waiting).
    fn replace_watchdog_locked(
        identity: WidgetIdentity,
        on_dead: std::sync::Arc<dyn Fn() + Send + Sync>,
        first_delay: std::time::Duration,
    ) {
        let generation = WATCHDOG_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
        spawn_watchdog(identity, generation, on_dead, first_delay);
    }

    /// A pin target that must not be touched (no HWND, dead,
    /// foreign, settings-styled, or identity-mismatched recycled
    /// handle). Caller must hold PIN_LOCK. If a widget identity is
    /// registered, the watchdog is replaced with one guarding it
    /// with an immediate first check, so a truly dead widget still
    /// gets recreated via `on_dead` instead of being silently
    /// abandoned; with no identity registered, any watchdog is
    /// cancelled.
    fn refuse_pin_locked(on_dead: std::sync::Arc<dyn Fn() + Send + Sync>, reason: &str) {
        // log_line, not eprintln! (round 13): this is also
        // reached OUTSIDE catch_unwind (the deferred
        // worker's past-retry refusal), where an eprintln!
        // panic on broken stderr would kill the worker
        // before the replacement watchdog below is
        // installed — the exact unguarded state this
        // function exists to prevent.
        log_line(&format!("[meeqat] desktop pin: refusing to pin ({reason})"));
        let registered = lock(&WIDGET_IDENTITY).clone();
        match registered {
            Some(identity) => replace_watchdog_locked(identity, on_dead, std::time::Duration::ZERO),
            None => {
                WATCHDOG_GENERATION.fetch_add(1, Ordering::SeqCst);
            }
        }
    }

    pub fn pin(window: &tauri::WebviewWindow, on_dead: std::sync::Arc<dyn Fn() + Send + Sync>) {
        // ALWAYS defer to the bounded background worker (audit
        // round 4, item 7): the WorkerW search can wait ~2 s
        // on a hung Explorer, and the old inline path ran it
        // on the calling (main) thread UNDER PIN_LOCK, freezing
        // the UI at every launch/revival. The worker searches
        // outside the lock, then takes it only for the
        // reparent; the pin replaces the watchdog when it
        // lands. A newer pin supersedes a pending one in the
        // queue instead of stacking threads.
        //
        // Cancel the current watchdog as soon as the pin is
        // queued AND a live deferred worker is confirmed to
        // run it (round 7, simple item): while the pin is in
        // flight the old watchdog guards the previous
        // (possibly dead) identity and could fire a second
        // on_dead for a recreation already under way, so it
        // must not outlive the enqueue — but cancelling it
        // before the worker spawn was confirmed meant a
        // failed spawn left the widget with neither watchdog
        // nor pin until some unrelated enqueue. The cancel
        // is a compare-exchange on the generation seen
        // before queueing: if the pin already landed and
        // installed its replacement watchdog (generation
        // moved), this must not cancel the NEW watchdog.
        // If the spawn failed, the old watchdog keeps
        // guarding and the queued pin runs on the next
        // enqueue's retry. The landing pin (or its refusal
        // path) installs the replacement watchdog.
        let generation_before = WATCHDOG_GENERATION.load(Ordering::SeqCst);
        let worker_confirmed = queue_pin(PinJob {
            window: window.clone(),
            on_dead,
            // Captured NOW, before the search: if Win+D
            // minimizes the widget while the pin is in flight,
            // the pin restores it (item 8); if it was already
            // tray-hidden, it stays hidden.
            desired_visible: window.is_visible().unwrap_or(true),
            attempts: 0,
        });
        if worker_confirmed {
            let _ = WATCHDOG_GENERATION.compare_exchange(
                generation_before,
                generation_before.wrapping_add(1),
                Ordering::SeqCst,
                Ordering::SeqCst,
            );
        } else {
            // log_line, not eprintln! (round 14): pin runs on
            // the caller's (main) thread outside catch_unwind.
            log_line("[meeqat] desktop pin: worker spawn unconfirmed; keeping current watchdog");
        }
    }

    /// Caller holds PIN_LOCK. `workerw` was searched by the
    /// deferred worker OUTSIDE the lock (item 7); it is
    /// re-validated in pin_hwnd, and identity is re-verified
    /// here before anything is touched, so a handle recycled
    /// during the search is refused, never reparented.
    fn pin_locked(
        window: &tauri::WebviewWindow,
        on_dead: std::sync::Arc<dyn Fn() + Send + Sync>,
        workerw: Option<HWND>,
        desired_visible: bool,
    ) {
        // A fresh pin supersedes any hover interaction state.
        INTERACTION_UNPINNED.store(false, Ordering::SeqCst);
        let Some(hwnd) = hwnd_of(window) else {
            refuse_pin_locked(on_dead, "no HWND");
            return;
        };
        // Never reparent a dead/foreign/settings-styled handle, and
        // never re-pin a handle whose registered identity no longer
        // matches (recycled after Explorer death). Style/ex-style
        // drift from tao hide/show does NOT fail this check.
        // A framed registered widget is ours to repair,
        // not a settings window to refuse: fallback_alive
        // rejects settings-styled handles, so the repair
        // gate (stamped token) is the alternative pass.
        let framed_but_ours = lock(&WIDGET_IDENTITY).clone().is_some_and(|identity| {
            identity.hwnd == hwnd as usize && identity_matches_for_frame_repair(hwnd, &identity)
        });
        if !fallback_alive(hwnd) && !framed_but_ours {
            refuse_pin_locked(on_dead, "window dead, foreign, or settings-styled");
            return;
        }
        // Identity for THIS pin, prepared BEFORE any
        // reparenting (round 7, medium 7). The old code
        // passed None to pin_hwnd — disabling its
        // last-moment identity check on exactly this main
        // path — and captured/stamped only after SetParent,
        // so a handle recycled in between (settings window)
        // was migrated into WorkerW and stamped before
        // capture_identity could refuse it; no later fix
        // undoes a migration. Now:
        // - registered identity for this HWND: pass it
        //   through, so pin_hwnd verifies it immediately
        //   before SetParent (upgrading a fingerprint-only
        //   identity with a fresh stamp first, if possible);
        // - new/recreated window: capture + stamp first,
        //   then pin_hwnd verifies that identity the same
        //   way — a recycled handle carries neither the
        //   stamp nor the fingerprint and is refused
        //   before SetParent, never migrated.
        let registered = lock(&WIDGET_IDENTITY).clone();
        let mut needs_stamp = false;
        let mut identity = match registered {
            Some(identity) if identity.hwnd == hwnd as usize => {
                if !repair_frame_drift(hwnd, &identity) {
                    refuse_pin_locked(on_dead, "registered identity no longer matches handle");
                    return;
                }
                identity
            }
            _ => {
                let token = next_token();
                let Some(identity) = capture_identity(hwnd, token) else {
                    refuse_pin_locked(on_dead, "window died before pin");
                    return;
                };
                // Captured with a token that is not on the
                // window yet: stamp it below, before any
                // migration.
                needs_stamp = true;
                identity
            }
        };
        if needs_stamp || identity.fingerprint.token == 0 {
            // Fresh capture, or a registered fingerprint-only
            // identity (an earlier SetPropW failed): stamp
            // now, before migration. Failure stays
            // fingerprint-only — still far stronger than
            // PID + class. Logged, not fatal.
            if identity.fingerprint.token == 0 {
                identity.fingerprint.token = next_token();
            }
            let token = identity.fingerprint.token;
            let prop = wide(WIDGET_PROP);
            if unsafe { SetPropW(hwnd, prop.as_ptr(), token as HANDLE) } == 0 {
                eprintln!("[meeqat] desktop pin: SetPropW failed; identity is fingerprint-only");
                identity.fingerprint.token = 0;
            }
        }
        // Register before pinning: contended readers verify
        // against the stamped identity during the pin, and
        // if the window dies mid-pin the refusal path's
        // watchdog guards THIS identity and recreates via
        // on_dead instead of abandoning a dead widget.
        *lock(&WIDGET_IDENTITY) = Some(identity.clone());
        pin_hwnd(hwnd, &identity, workerw, desired_visible);
        if !repair_frame_drift(hwnd, &identity) {
            refuse_pin_locked(on_dead, "window died during pin");
            return;
        }
        // Repair any remaining drift (the SetParent-failure
        // path restores the original styles). Identity was
        // just re-verified, so this never touches a
        // recycled/foreign handle.
        reassert_styles(hwnd);
        // Refresh the cached origin for the new identity.
        parent_origin_locked(hwnd);
        // Watchdog runs even after a successful pin (Explorer
        // restart) and after a failed one (Explorer not ready yet),
        // replacing any previous watchdog.
        replace_watchdog_locked(identity, on_dead, std::time::Duration::from_secs(5));
    }
}
