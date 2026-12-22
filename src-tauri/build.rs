use std::path::Path;

fn main() {
    // CI guard (audit M1): the embedded IBM Plex Sans Arabic fonts are
    // binary files that travel separately from text pushes. If they are
    // missing the build must fail loudly instead of silently shipping
    // a system-font fallback that breaks the approved design.
    let fonts_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/fonts");
    for name in [
        "IBMPlexSansArabic-Light.woff2",
        "IBMPlexSansArabic-Regular.woff2",
        "IBMPlexSansArabic-Medium.woff2",
        "IBMPlexSansArabic-Bold.woff2",
        "OFL.txt",
    ] {
        let path = fonts_dir.join(name);
        println!("cargo:rerun-if-changed={}", path.display());
        let ok = std::fs::metadata(&path).is_ok_and(|m| m.is_file() && m.len() > 0);
        assert!(
            ok,
            "missing embedded font asset: {} - upload src/fonts/* before building",
            path.display()
        );
    }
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
        let ok = std::fs::metadata(&path).is_ok_and(|m| m.is_file() && m.len() > 0);
        assert!(
            ok,
            "missing embedded adhan asset: {} - upload src/audio/* before building",
            path.display()
        );
    }
    tauri_build::build();
}
