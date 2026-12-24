use std::io::Read as _;
use std::path::Path;

/// First `n` bytes of a file, or empty on any failure.
fn head_bytes(path: &Path, n: usize) -> Vec<u8> {
    let mut buf = vec![0u8; n];
    match std::fs::File::open(path).and_then(|mut f| f.read_exact(&mut buf)) {
        Ok(()) => buf,
        Err(_) => Vec::new(),
    }
}

fn file_len(path: &Path) -> u64 {
    std::fs::metadata(path)
        .ok()
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .unwrap_or(0)
}

fn main() {
    // CI guard (audit M1): the embedded IBM Plex Sans Arabic fonts are
    // binary files that travel separately from text pushes. If they are
    // missing the build must fail loudly instead of silently shipping
    // a system-font fallback that breaks the approved design.
    // Round 6, simple item: existence + size > 0 was not enough —
    // a truncated/placeholder upload passed. Each asset must now
    // carry its format signature and a plausible minimum size
    // (real fonts are ~56-60 KB, recordings ~1.8-3 MB; the
    // thresholds stay far below that so a legitimate re-encode
    // never trips them).
    let fonts_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/fonts");
    for name in [
        "IBMPlexSansArabic-Light.woff2",
        "IBMPlexSansArabic-Regular.woff2",
        "IBMPlexSansArabic-Medium.woff2",
        "IBMPlexSansArabic-Bold.woff2",
    ] {
        let path = fonts_dir.join(name);
        println!("cargo:rerun-if-changed={}", path.display());
        // WOFF2 signature is the ASCII magic "wOF2".
        let ok = file_len(&path) >= 1024 && head_bytes(&path, 4) == b"wOF2";
        assert!(
            ok,
            "missing or corrupt embedded font asset: {} - upload src/fonts/* before building",
            path.display()
        );
    }
    let ofl = fonts_dir.join("OFL.txt");
    println!("cargo:rerun-if-changed={}", ofl.display());
    let ofl_text = std::fs::read_to_string(&ofl).unwrap_or_default();
    assert!(
        ofl_text.contains("SIL Open Font License"),
        "missing or corrupt font license: {} - upload src/fonts/* before building",
        ofl.display()
    );
    // Same guard for the embedded adhan recordings (binary assets):
    // Fajr has its own recording («الصلاة خير من النوم»).
    let audio_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/audio");
    for name in [
        "adhan-regular.mp3",
        "adhan-fajr.mp3",
        "adhan-makkah.mp3",
        "adhan-klcc.mp3",
        "adhan-asim-javed.mp3",
    ] {
        let path = audio_dir.join(name);
        println!("cargo:rerun-if-changed={}", path.display());
        // MP3 signature: an ID3 tag, or a raw MPEG audio
        // frame sync (0xFF followed by 0xE0-masked bits set).
        let head = head_bytes(&path, 3);
        let is_mp3 = head.starts_with(b"ID3")
            || (head.len() == 3 && head[0] == 0xFF && head[1] & 0xE0 == 0xE0);
        let ok = file_len(&path) >= 10_000 && is_mp3;
        assert!(
            ok,
            "missing or corrupt embedded adhan asset: {} - upload src/audio/* before building",
            path.display()
        );
    }
    // Per-window command ACL (audit round 8, CI simple item 1):
    // listing every custom command in the AppManifest makes
    // Tauri generate an `allow-<command>` permission for each
    // and enforce it — a command is then callable ONLY from a
    // window whose capability grants it. capabilities/
    // widget.json (main) and capabilities/settings.json each
    // grant exactly the commands that window's frontend
    // invokes (src/app.js vs src/settings-app.js), so e.g.
    // the widget webview cannot call import_settings /
    // install_update / open_external and the settings webview
    // cannot call hide_widget / quit_widget. Chosen over
    // hand-rolled label checks inside commands: the ACL is
    // enforced by Tauri before any command code runs, the
    // permission names are validated at build time (a typo
    // fails the build instead of silently denying at
    // runtime), and the grant lists live beside the existing
    // per-window core permissions. A command added to
    // generate_handler! MUST be added here and granted in
    // exactly the capability file(s) whose frontend calls
    // it — the contract test in lib.rs
    // (command_acl_matches_frontend_usage_per_window) fails
    // otherwise. Keep this list in generate_handler! order.
    let attributes =
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "load_state",
            "sync_location",
            "save_settings",
            "get_shell_state",
            "set_autostart",
            "set_tray_visible",
            "set_reminder_enabled",
            "send_reminder",
            "set_alert_settings",
            "claim_adhan",
            "send_prayer_notification",
            "set_asr_school",
            "set_calc_method",
            "set_ui_settings",
            "set_feature_settings",
            "export_settings",
            "import_settings",
            "open_external",
            "check_update",
            "install_update",
            "notify_update_available",
            "set_tracking_prayer",
            "set_tracking_enabled",
            "reset_tracking",
            "list_monitors",
            "set_monitor",
            "hide_widget",
            "quit_widget",
            "open_settings",
            "resize_widget",
            "notify_settings_changed",
            "stop_adhan",
        ]));
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
