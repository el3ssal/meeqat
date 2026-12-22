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
//! and a watchdog thread retries every 30 s, which also re-pins
//! after an Explorer restart if the window survives it.
//!
//! Known risks / limits (must be verified on a real Windows PC):
//! - Explorer restart: destroying WorkerW normally destroys its
//!   children too, so the widget window may die with it (tray icon
//!   and process survive; quit + relaunch recovers). The watchdog
//!   only helps when the window survives unparented. Recreating the
//!   webview window would need hooks outside this module.
//! - Coordinates: as a child, `SetWindowPos` coordinates are relative
//!   to WorkerW, whose origin is the virtual-screen top-left (not
//!   necessarily 0,0 on multi-monitor). Pinning converts the current
//!   screen rect, and `outer_position()` (GetWindowRect) stays
//!   screen-correct, so window-state save/restore is fine. But any
//!   later Tauri `set_position` with screen coordinates (the
//!   monitor-pinning command) will be offset by the WorkerW origin
//!   when that origin is not 0,0.
//! - Dragging (`startDragging` -> WM_NCLBUTTONDOWN/HTCAPTION) and
//!   focus should keep working for a WS_CHILD window, but activation
//!   semantics change: the widget can no longer be minimized or
//!   raised above apps, and `set_focus` may be refused. Show/hide
//!   via tray keeps working (ShowWindow on a child).
//! - The settings window is a separate top-level window and is not
//!   touched by this module.
//!
//! Non-Windows: `pin_widget_to_desktop` is a no-op.

/// Pin the widget window into the Windows desktop layer.
/// Call once from setup, after initial positioning. No-op elsewhere.
pub fn pin_widget_to_desktop(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    imp::pin(window);
    #[cfg(not(windows))]
    let _ = window;
}

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, Ordering};
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, FindWindowExW, FindWindowW, GetClassNameW, GetParent, GetWindowLongPtrW,
        GetWindowRect, GetWindowThreadProcessId, IsWindow, SendMessageTimeoutW, SetParent,
        SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, GWL_STYLE, HWND_BOTTOM, SMTO_NORMAL,
        SWP_FRAMECHANGED, SWP_NOACTIVATE, WS_CHILD, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
        WS_EX_TOPMOST, WS_POPUP,
    };

    /// Undocumented Explorer message: spawn the WorkerW behind the icons.
    const WM_SPAWN_WORKERW: u32 = 0x052C;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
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

    fn find_workerw() -> Option<HWND> {
        let progman_class = wide("Progman");
        let progman = unsafe { FindWindowW(progman_class.as_ptr(), std::ptr::null()) };
        if progman.is_null() {
            return None; // Explorer not up (yet) — watchdog retries.
        }
        // Two known parameter variants; the second is reported to be
        // needed on some Windows 11 builds. Harmless if already spawned.
        for (wparam, lparam) in [(0usize, 0isize), (0xD, 1)] {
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
            // Classic: WorkerW sibling behind the DefView host.
            let mut search = WorkerSearch {
                workerw: std::ptr::null_mut(),
            };
            unsafe {
                EnumWindows(Some(enum_proc), &mut search as *mut WorkerSearch as LPARAM);
            }
            if !search.workerw.is_null() {
                return Some(search.workerw);
            }
            // Newer Win11 topology: WorkerW is a child of Progman.
            let workerw_class = wide("WorkerW");
            let child = unsafe {
                FindWindowExW(
                    progman,
                    std::ptr::null_mut(),
                    workerw_class.as_ptr(),
                    std::ptr::null(),
                )
            };
            if !child.is_null() {
                return Some(child);
            }
        }
        None
    }

    /// Tool-window ex-style: no taskbar button, no Alt-Tab entry.
    /// (skipTaskbar already asks for this; re-asserted so the
    /// fallback path is self-contained.)
    fn apply_toolwindow_style(hwnd: HWND) {
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let new_ex = (ex | WS_EX_TOOLWINDOW as isize)
                & !(WS_EX_APPWINDOW as isize)
                & !(WS_EX_TOPMOST as isize);
            if new_ex != ex {
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, new_ex);
            }
        }
    }

    /// Try to parent `hwnd` into WorkerW, preserving its exact screen
    /// position and visibility. Returns true when pinned.
    fn pin_hwnd(hwnd: HWND) -> bool {
        let Some(rect) = window_rect(hwnd) else {
            return false;
        };
        let Some(workerw) = find_workerw() else {
            // Fallback: stay top-level; setup already set
            // always-on-bottom, we only ensure the tool-window style.
            apply_toolwindow_style(hwnd);
            eprintln!("[meeqat] desktop pin: no WorkerW found, staying always-on-bottom");
            return false;
        };
        if unsafe { GetParent(hwnd) } == workerw {
            return true; // already pinned
        }
        let Some(parent_rect) = window_rect(workerw) else {
            apply_toolwindow_style(hwnd);
            return false;
        };
        unsafe {
            // A child window must carry WS_CHILD and not WS_POPUP.
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
            let new_style = (style & !(WS_POPUP as isize)) | WS_CHILD as isize;
            if new_style != style {
                SetWindowLongPtrW(hwnd, GWL_STYLE, new_style);
            }
            apply_toolwindow_style(hwnd);
            SetParent(hwnd, workerw);
            if GetParent(hwnd) != workerw {
                eprintln!("[meeqat] desktop pin: SetParent failed, staying always-on-bottom");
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

    static WATCHDOG_STARTED: AtomicBool = AtomicBool::new(false);

    /// Slow re-assert loop: covers autostart before Explorer is ready,
    /// wallpaper/Explorer changes that recreate WorkerW, and an
    /// Explorer restart the window survives. Exits if the window is
    /// gone or its handle was recycled by another window/process, so
    /// it can never reparent a foreign window. Never shows the
    /// widget: a tray-hidden widget stays hidden.
    fn spawn_watchdog(hwnd: HWND, expected_class: String) {
        if WATCHDOG_STARTED.swap(true, Ordering::SeqCst) {
            return;
        }
        let hwnd_addr = hwnd as usize;
        let own_pid = std::process::id();
        std::thread::spawn(move || {
            let mut first = true;
            loop {
                std::thread::sleep(std::time::Duration::from_secs(if first { 5 } else { 30 }));
                first = false;
                let hwnd = hwnd_addr as HWND;
                unsafe {
                    if IsWindow(hwnd) == 0 {
                        return; // window destroyed (e.g. Explorer restart)
                    }
                    let mut pid: u32 = 0;
                    GetWindowThreadProcessId(hwnd, &mut pid);
                    if pid != own_pid {
                        return; // handle recycled by another process
                    }
                }
                if !expected_class.is_empty() && class_name(hwnd) != expected_class {
                    return; // handle recycled within this process
                }
                let parent = unsafe { GetParent(hwnd) };
                if !parent.is_null() && class_name(parent) == "WorkerW" {
                    continue; // still pinned
                }
                pin_hwnd(hwnd);
            }
        });
    }

    pub fn pin(window: &tauri::WebviewWindow) {
        let hwnd = match window.hwnd() {
            // Tauri returns the `windows` crate HWND wrapping the raw
            // pointer; windows-sys HWND is the raw pointer itself.
            Ok(handle) => handle.0 as *mut c_void,
            Err(e) => {
                eprintln!("[meeqat] desktop pin: no HWND ({e}), staying always-on-bottom");
                return;
            }
        };
        if hwnd.is_null() {
            eprintln!("[meeqat] desktop pin: null HWND, staying always-on-bottom");
            return;
        }
        let expected_class = class_name(hwnd);
        pin_hwnd(hwnd);
        // Watchdog runs even after a successful pin (Explorer
        // restart) and after a failed one (Explorer not ready yet).
        spawn_watchdog(hwnd, expected_class);
    }
}
