# Meeqat — ميقات · Development Master Record

Prayer-times desktop widget (Windows & macOS), public repo `el3ssal/meeqat`.
Name: **ميقات / Meeqat**, bundle id `com.el3ssal.meeqat`.

## Stack & decisions

- **Rust + Tauri 2** core, **vanilla HTML/CSS/JS** frontend (no framework,
  bundler, CDN, or web fonts; system Arabic font stack).
- **withGlobalTauri**: lightest option, zero frontend dependencies. Only
  devDependency is `@tauri-apps/cli`.
- **Countdown logic in ONE place: `src/logic.js`** (pure, DOM-free, Node
  tests). Rust owns fetch/cache/validation/window/tray. No duplicated
  algorithm.
- **Data**: Aladhan API, `method=5` (Egyptian General Authority). Rust
  fetches current + next month (`calendarByCity`; coordinates use
  `/v1/calendar/{y}/{m}` with lat/long — the public API has no
  `calendarByCoordinates` path), fully validates each month (exact day
  count, dates inside the requested month, no duplicates, method id,
  single timezone, strictly increasing times), and caches atomically
  (unique tmp + fsync + rename) in the app data dir. HTTPS-only reqwest,
  redirects disabled, 8s connect / 20s total timeout, 2 MB body cap.
- **Timezone**: prayer times are location-local; the cache stores the
  location's IANA timezone (`meta.timezone`) and the frontend computes
  "now" in that zone (`logic.js zonedNow`, tested), so searching a city
  in another timezone still counts down correctly.
- **Offline**: cache-first startup; background refresh + `times-updated`
  event when online; periodic refresh hourly and on location-date change
  so an always-on widget never dies when its cache window passes. A
  location change bumps a generation counter so a stale background
  refresh can never overwrite the new location. New location offline →
  in-panel «محتاج نت أول مرة للموقع ده», previous times stay. Never
  invented times.
- **Embedded fallback** (last resort before first sync / plain-browser
  dev): Benha 22 Dec 2026 — Fajr 05:15, Sunrise 06:48, Dhuhr 11:54,
  Asr 14:41, Maghrib 16:59, Isha 18:23, tomorrow Fajr 05:16 — mapped onto
  today/tomorrow (drift ~1 min/day; replaced by first live sync).
- **Window/geometry**: frameless, transparent, `skipTaskbar`,
  `alwaysOnBottom` (config + runtime re-assert on show/focus loss),
  drag anywhere. One scale-driven geometry model: corner grip and
  Ctrl+wheel change scale, window size always follows form base × scale,
  form toggle preserves scale, startup reconciles size. Position/size via
  `tauri-plugin-window-state` (explicit `save_window_state` on tray quit);
  form/scale in `settings.json`; location in `cache.json`. Single
  instance; tray show/hide + quit; close hides to tray. Autostart: not
  yet implemented.
- **CSP**: `connect-src ipc: http://ipc.localhost` (Tauri IPC only — the
  frontend has no network of its own), `script-src/style-src 'self'`.
  No `innerHTML` with API/user strings (textContent only; the single
  innerHTML use is constant hand-written SVG icons). Dev URL params are
  gated to the plain-browser path and unreachable in the shipped app.
- **Icons**: generated set in `src-tauri/icons/` (navy rounded square,
  coral crescent, white cloud); CI regenerates platform sets via
  `tauri icon`.

## Batch 1 acceptance status

1. **Both forms render matching the reference** ✅ screenshots in
   `verification/` (headless Chromium, dev fallback data, fixed 18:18,
   next=Isha, countdown `00:05:00`). RTL connected, HH:MM:SS, coral only
   on next prayer, sunrise grey, pill header, hairline columns,
   crescent+cloud compact icon.
2. **Location panel = current + search only; no presets; no status
   sentence** ✅ `verification/panel.png`.
3. **Offline** ✅ simulated in `tests/offline.test.js` +
   `verification/panel-offline.png`. Real cache-file offline run needs
   the built app.
4. **Drag/resize/form-switch + persistence** ⚠️ code present and
   reviewed; cannot be exercised without the Tauri binary.
5. **Rust** ⚠️ commands (`load_state`, `sync_location`, `save_settings`),
   atomic cache, validation, unit tests written. Not compiled in the
   authoring environment (no cargo); clippy/fmt/test first run in CI.
6. **CI** ✅ `.github/workflows/build.yml`, YAML-validated,
   `contents: read`, actions SHA-pinned (verified via `git ls-remote`
   against official repos, 22 Dec 2026). Linux check (Node tests, fmt,
   clippy -D warnings, cargo test) → Windows NSIS + portable exe,
   macOS app/DMG unsigned/ad-hoc (Apple Silicon).
7. **Independent review** ✅ done 22 Dec 2026; confirmed findings fixed
   (CSP IPC, periodic refresh, location timezone, refresh race,
   scale-driven geometry, quit-time window-state save, validation
   strictness, redirect/body-cap, unique tmp files, dev-param gating,
   capability trim, CI deps + fail-on-missing-bundles, public-repo
   hygiene). Frontend tests: 15/15 Node tests pass after fixes.
8. This file ✅.

## Honest limits / not verified

- Rust not yet compiled; first CI run may surface compile/clippy/
  capability fixes. No `Cargo.lock`/`package-lock.json` yet — commit
  both after first CI resolves them.
- **Always-on-bottom unverified** on real Windows/macOS: clicking or
  dragging may raise the window until focus loss re-asserts it. It is
  not a true desktop-icon-layer (WorkerW) embed.
- Geolocation in WebView2/WKWebView may prompt or fail; the panel falls
  back to search. macOS Dock icon may show (no Accessory policy yet).
- No autostart toggle, no code signing (SmartScreen/Gatekeeper warnings
  expected), macOS builds are Apple Silicon only.

## What remains

1. First push to `el3ssal/meeqat` + branch protection + daily monitor.
   Workflow files must be added via the maintainer's signed-in browser
   (the automation GitHub App lacks Workflows permission).
2. First CI run: fix compile/clippy/capability issues; obtain Windows
   installer + portable exe and macOS DMG artifacts; commit lockfiles.
3. Real-device test: always-on-bottom feel, drag/resize, tray,
   geolocation, Arabic font look, offline after first sync, restart
   persistence, cross-timezone search.
4. Then: autostart toggle, final icon if wanted, release + launch
   checklist.
