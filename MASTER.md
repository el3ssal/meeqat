# Meeqat — ميقات · Development Master Record

Prayer-times desktop widget (Windows, macOS & Linux), public repo
`el3ssal/meeqat`.
Name: **ميقات / Meeqat**, bundle id `com.el3ssal.meeqat`.

> Current-state note (23 Dec 2026, round-34 audit found no critical/important/medium or real-effect simple; its three rare detail families closed in a final small fix batch by Ahmed's explicit decision; uploaded to `batch-1` with workflows/dependabot/icon.icns via Ahmed's Chrome; CI Build #54 at head 3637fa2: ubuntu + macos checks green, windows check failed on clippy `unnecessary_cast` in the cfg(windows) desktop-pinning code — fixed and pushed as 5c94615; CI Build #55 at that head then failed the windows clippy step on two more: unused variable `parent` in `export_write_atomic` (`src-tauri/src/lib.rs`, read only by the `cfg(unix)` directory fsync) and dead `Queue::is_empty` (`src-tauri/src/desktop.rs`, `cfg(test)` twin nothing called, dead_code allowed off Windows only) — both fixed with no behaviour change, and clippy `--all-targets -D warnings` verified locally for the real `x86_64-pc-windows-msvc` and `aarch64-apple-darwin` targets (cross-check from Linux; only ring's C build used a stub compiler, all Rust checking real), so no sibling unused/dead-code remains on either platform; fix re-pushed to `batch-1` as 91f67b5; CI Build #56 at that head: windows clippy green, windows `cargo test` failed 4 of 230 — three source-scan tests assumed LF checkout (CRLF on the Windows runner broke `applied_choice,\n`, `window\n.set_position`, and the payload-after-lock pattern) and the XDG paths test used Unix-absolute paths that are not absolute in Windows semantics. Fixed: every `include_str!` source in the lib tests is CRLF-normalized before scanning (all 26 sites, verified by converting the scanned sources to CRLF locally and re-running the affected tests green), the XDG test derives platform-absolute bases from `temp_dir()`, four temp-dir tests gained the pre-clean their siblings have, and the autostart stale-target comparison is now case-insensitive on macOS too (APFS default; a case-only plist difference no longer rewrites every boot). No other deterministic Windows/macOS test sibling found in a full platform-sensitivity sweep of the four Rust files; fix pushed to `batch-1` as 32c4560; CI Build #57 at that head GREEN on all three platforms after one re-run (macOS runner capacity cancelled the first attempt; checks + builds windows/macos/ubuntu all succeeded, 4 artifacts). Ahmed's device test of #57 (23 Dec 2026): shape/countdown/settings look approved, first open fast, Win+D + three-finger swipe leave the widget in place — but three defects: (1) pinned widget unclickable/undraggable/unresizable (SHELLDLL_DefView icon layer above WorkerW swallows all input; the module doc's assumption that drag keeps working as a WS_CHILD was wrong), (2) every debounced settings save died with `Uncaught TypeError: Illegal invocation` and nothing saved (settings.js debounce extracted setTimeout/clearTimeout and called them as methods of a plain object — WebView2 throws, Node tolerates, so tests stayed green), (3) no way to hear a muezzin before choosing. Fixes: hover interaction thread in desktop.rs (50 ms cursor poll; unpin to top-level always-on-bottom tool window at the same rect while hovered, re-pin into the cached WorkerW after 600 ms away with no button held; watchdog leaves the interacting state alone and restores a Win+D minimize that lands while hovered; trade-off: widget renders above icons while hovered, first ~50 ms click can still hit the icon layer), debounce natives wrapped (invoke also bound to tauri.core defensively in both windows), adhan preview button in Settings (selected muezzin's regular recording at the slider volume, separate Audio element in the settings window, stops on toggle/muezzin/language change/stop-adhan/blur/close, six languages). Verified locally: npm check, cargo test, clippy linux + windows-msvc + apple-darwin targets, fmt — counts in the push report; Ahmed's retest is the verdict; then, same day, Ahmed ordered a
> self-test mode + automated UI tests in CI for Meeqat and every
> future project («وعايز دا بعد كدا في كل مشاريعنا»): `meeqat
> --self-test` (headless, isolated temp data, reference prayer
> calc + settings/cache/backup round-trips + embedded adhan/font
> integrity, structured lines, non-zero exit on failure) and
> `meeqat --ui-test` (real Settings window, DOM click on the adhan
> checkbox through the debounced save path, verifies
> `adhan_enabled=false` in the isolated settings.json, error
> banner mirrored to the window title for fail-fast; chosen over
> tauri-driver/WebDriver — no per-platform driver binary/supply
> chain, and the DOM click honestly does not cover native
> hit-testing/drag/resize). build.yml runs both on the built
> binary per platform before artifact upload (Windows via
> Start-Process -Wait for the GUI-subsystem exe, Linux under
> xvfb); the workflow edit itself needs Ahmed's Chrome (no
> Workflows permission on the connector). Local proof 23 Dec:
> --self-test 5/5, --ui-test PASS under Xvfb, and FAIL (exit 1)
> with the alert-save invoke deliberately broken; WebKitGTK
> tolerates extracted timers like Node, so the exact
> Illegal-invocation catch is the Windows CI run, not local).
> CI Build #63 at head 0b2f380 (workflow uploaded via Ahmed's
> Chrome): windows + ubuntu checks green, macOS `cargo test`
> failed to LINK — `symbol _EMBED_INFO_PLIST is already defined`
> because `generate_context!` expanded twice (app builder in
> lib.rs + self-test asset check in selftest.rs) and on macOS
> each expansion embeds Info.plist under that fixed symbol.
> Cross-clippy could not catch it: clippy does not link, and the
> local macOS target check uses stub C. Fixed: one shared
> `app_context()` in lib.rs is the only expansion; both paths
> call it; a source-scan regression test pins the expansion
> count to exactly one:
> the "Stack & decisions", "Honest limits" and "What remains"
> sections are kept current. Dated batch sections below them are
> historical records as of their dates — where they say "panel",
> that is the former in-widget location panel, removed 22 Dec 2026
> in favour of the separate settings window; test counts in dated
> sections are as-of those batches.

## Fix batch (23 Dec 2026 night, audit round + Ahmed device test)

- Placeholder Aladhan coords (8.8888888/7.7777777) treated as
  no-coordinates pair-level in every frontend path (normalize,
  backup parse/export/summary, widget + settings apply) and
  healed in Rust load/import: an old backup's poisoned saved
  city imports as identity-only with a named summary note
  instead of refusing the whole import; other corruption
  still refuses. A proven coords identity at that exact
  point stays legitimate.
- Ordinary city identity is durable without coordinates
  (`SavedLocation` lat/lng optional, identity-only city):
  sync/confirm persist city+timezone+country, so cache
  expiry/loss no longer reverts to Benha; times still come
  from cache/sync, Benha identity supplies its known coords.
- Windows frame/disappear root fixes: frame-repair gate
  (stamped token required, frame bits ignored) makes the
  frameless strip reachable in every state (pinned/hover/
  drag/focus change) — thin title bar stripped on the 50 ms
  interaction poll; hover thread no longer dies on frame
  drift; desktop-layer loss (Refresh) re-pins on the next
  poll with backoff instead of the 5 s watchdog; WorkerW
  search outside PIN_LOCK, existing WorkerW first (no spawn
  message on hover-leave); hover-unpinned z-order reasserted
  above the icon layer; RedrawWindow rect shifted by the
  virtual-screen origin; programmed moves invalidate the
  vacated rect.
- Visible failures: openSettings and stop-adhan failures
  now show localized messages (6 languages).
- AMOLED true-black theme + separate settings-window theme
  (`settings_theme`, pre-split records migrate: old theme
  becomes both), mirrored Rust/JS/backup/import summary,
  6 languages. Dropdown rows are no longer labels: clicking
  adjacent text does not open the select.
- build.yml prepared locally (check-passed marker retention
  1→14 days, `overwrite: true` on all 6 uploads; pinned
  upload-artifact v4.6.2 supports it) with CI gates updated
  in the same batch — workflow file itself still needs
  Ahmed's Chrome; CI gates expect the new shape, so CI is
  red on those gates until the workflow lands.
- Verified locally: cargo test 249/249, clippy -D warnings
  linux + windows-msvc + apple-darwin (stub C/rc only, Rust
  checking real), fmt clean, --self-test 5/5 under Xvfb,
  npm check (see push report for count). Windows behaviour
  itself is Ahmed's device retest verdict. Not chased:
  CI platform-core coverage, context menu under icons,
  LSUIElement, Wayland (reported remaining).

## Stack & decisions

- **Rust + Tauri 2** core, **vanilla HTML/CSS/JS** frontend (no framework,
  bundler, or CDN). **IBM Plex Sans Arabic embedded** (Ahmed's
  decision 22 Dec 2026, «ضمّن خط IBM Plex Sans Arabic في البرنامج»):
  weights 300/400/500/700 subset woff2 in `src/fonts/` (~234 KB
  total), downloaded from official google/fonts
  (`ofl/ibmplexsansarabic`), SIL OFL 1.1 license in `src/fonts/OFL.txt`,
  @font-face local files only, CSP `font-src 'self'`, no runtime
  network fetch. System Arabic fallback only if local files fail.
- **withGlobalTauri**: lightest option, zero frontend dependencies. Only
  devDependency is `@tauri-apps/cli`.
- **Countdown logic in ONE place: `src/logic.js`** (pure, DOM-free, Node
  tests); local astronomical calculation in `src/calc.js` (offline
  fallback). Rust owns fetch/cache/validation/window/tray. No
  duplicated algorithm.
- **Ahmed decisions 22 Dec 2026 (adhan/notifications/DST, supersedes
  the earlier "no adhan" decision same day)**: «أذان كامل مضمّن في
  البرنامج + إشعارات». Full embedded adhan at each of the five
  prayers (never sunrise), DEFAULT ON, per-prayer toggles with Fajr
  separate («خل بالك ان اذان الفجر غير باقي الصلوات» — Fajr recording
  includes «الصلاة خير من النوم»), volume slider, never overlaps
  (one HTMLAudioElement; MP3 in `src/audio/`, CSP `media-src 'self'`,
  chosen over Rust rodio: WebView2/WKWebView play MP3 natively, zero
  new dependencies, trivial stop/volume). Timing `logic.js
  prayerDue` (only inside the prayer minute, never late) from cached
  times + location tz + DST shift; playback starts first and the
  persisted per-prayer/day dedupe is claimed via Rust
  `claim_adhan` only after `play()` succeeds (a rejected autoplay
  must not burn the dedupe; if the claim says another instance
  already claimed the prayer, playback stops immediately), with a
  session-local dedupe in the frontend as well.
  Recordings (license file `assets/adhan-LICENSE.md`): regular =
  "Beautiful adhan" by Adam-synagda, CC0 1.0, Wikimedia Commons
  (2:34, format-converted only); Fajr = "Eid al-Fitr Fajr azan at
  Malmö Mosque" by Islamic Center Malmö (Besim Azemi), CC BY 3.0 via
  Commons/YouTube CC (license confirmed at source 2020-02-12 by
  YouTubeReviewBot), audio extracted + MP3, untrimmed (4:08, mosque
  ambience retained — Ahmed's ear is the verdict). Build guard
  fails if any of the five adhan recordings is missing. At-prayer notification DEFAULT ON
  («حان وقت صلاة X — اضغط لإيقاف الأذان») with registered
  `stop-adhan` action button; body tap or button emits `stop-adhan`
  (plugin `on_action`, Rust-side, no capability permissions).
  OS limits (plugin docs): Windows reports clicks only while the
  toast is on screen, not from Action Center; no OS lets us pin the
  toast for the whole adhan. Always-available stop paths: tray menu
  «إيقاف الأذان», right-click menu (while playing), settings-window
  button,
  clicking the widget, Esc. 15-min reminder stays a separate
  opt-in, DEFAULT OFF. Asr school: default 0 standard/Egypt
  (`method=5&school=0`), 1 Hanafi selectable; a method/school
  change is saved and applied immediately by the local engine,
  online or offline (sync with Aladhan follows when online; never
  wrong-method cached times shown as current).
  **DST** («التوقيت الصيفي: تلقائي / مفعّل / معطّل», default auto):
  auto = location-tz rules via Intl (Aladhan times already in
  location tz); manual on forces the year's maximum UTC offset
  for that zone and off its minimum (`logic.js dstShiftMinutes` /
  `dstShiftForCivilDate`, range sampled across the whole year —
  not Jan/Jul, which missed Morocco's Ramadan drop to UTC+0, and
  not always a one-hour step: Lord Howe shifts 30 minutes; a
  no-DST zone shifts +1h when forced on, 0 when forced off),
  applied via `shiftDays` to display+countdown+reminder+adhan
  together, immediately, no refetch. Egypt Apr/Oct boundaries
  unit-tested.
  OS notification delivery/click + real playback unverified until
  Ahmed's PC test.
- **Data**: Aladhan API, calculation method automatic per country
  (Egyptian General Authority `method=5` for Egypt) with manual
  override in settings. Rust
  fetches current + next month (`calendarByCity`; coordinates use
  `/v1/calendar/{y}/{m}` with lat/long — the public API has no
  `calendarByCoordinates` path), fully validates each month (exact day
  count, dates inside the requested month, no duplicates, method id,
  single timezone, times strictly increasing once unwrapped onto
  one timeline — one post-midnight wrap allowed for high-latitude
  summer days), and caches atomically
  (unique tmp + fsync + rename) in the app data dir. HTTPS-only reqwest,
  redirects followed only within api.aladhan.com, 5s connect / 12s
  total timeout, 2 MB body cap.
- **Timezone**: prayer times are location-local; the cache stores the
  location's IANA timezone (`meta.timezone`) and the frontend computes
  "now" in that zone (`logic.js zonedNow`, tested), so searching a city
  in another timezone still counts down correctly.
- **Offline**: cache-first startup; background refresh + `times-updated`
  event when online; periodic refresh hourly and on location-date change
  so an always-on widget never dies when its cache window passes. A
  location change bumps a generation counter so a stale background
  refresh can never overwrite the new location. Coordinates
  (from "current location"; there are no manual coordinate fields —
  search + current location only, Ahmed's decision 23 Dec 2026)
  changed offline are saved and
  applied immediately by the local engine, survive restart, and
  sync with Aladhan when the internet returns (Ahmed's decision
  23 Dec 2026); before that first sync the timezone comes from
  the device and is corrected from Aladhan on sync if it differs.
  City-name search still needs internet: offline, previous times
  stay and the settings window says so («محتاج نت أول مرة للموقع
  ده»). Never invented times.
- **Embedded fallback** (last resort before first sync / plain-browser
  dev): Benha 22 Dec 2026 — Fajr 05:15, Sunrise 06:48, Dhuhr 11:54,
  Asr 14:41, Maghrib 16:59, Isha 18:23, tomorrow Fajr 05:16 — mapped onto
  today/tomorrow (drift ~1 min/day; replaced by first live sync).
- **Window/geometry**: frameless, transparent, `skipTaskbar`,
  `alwaysOnBottom` (config + runtime re-assert on show/focus loss),
  drag anywhere. One wide form only (compact form removed entirely
  22 Dec 2026, «الشكل الصغير مش عايزه امسحه من البرنامج خالص»;
  legacy `form:"compact"` in settings.json is ignored on load and
  dropped on save; startup size reconcile fixes a compact-era saved
  window). Scale-driven geometry: corner grip and Ctrl+wheel change
  scale, window size always follows 880×494 base × scale, startup
  reconciles size. Design = exact prototype spec extracted from the
  prototype artifact 22 Dec 2026 (base 560×314; app base 880×494 =
  ×1.5714, one spec px = 1.5714 CSS px at scale 1, `--u` in
  styles.css): gradient 168deg #1c2839→#17212f→#151e2b, radius 30,
  pill #33465e radius 999 h78, pill name 27px/700, «تبقى على الأذان»
  19px #c3ccd7, countdown 50px/300 with seconds 30px opacity .72,
  rows names 24px/500 times 24px/400 (spec px), sunrise #8b95a3,
  next #f26d5b, hairline rgba(255,255,255,.16), gear bottom-right
  in RTL (mirrored in LTR), resize grip at the opposite bottom
  corner (bottom-left RTL / bottom-right LTR), drag outward to grow. External visual analysis Ahmed sent agrees;
  exact spec wins where they differ. Startup clamps a restored
  position into the current monitor so the grown window never starts
  off-screen). Position/size via
  `tauri-plugin-window-state` (explicit `save_window_state` on tray quit);
  scale in `settings.json`; location in `cache.json` and the chosen
  location also in `settings.saved_location` (what lets offline
  coordinates survive a restart). Single
  instance; tray show/hide + quit; close hides to tray.
- **Autostart + tray visibility (Batch 1.1, Ahmed 22 Dec 2026)**:
  autostart ON by default from first run via official
  `tauri-plugin-autostart` (pinned `"2"` like the other plugins),
  used Rust-side only — the frontend calls our own commands
  (`get_shell_state`/`set_autostart`/`set_tray_visible`/`hide_widget`/
  `quit_widget`), so NO autostart capability permissions are granted
  (capabilities split per window since round 7; since round 8 each
  window also holds allow-<command> grants for exactly the custom
  commands its own JS invokes, enforced by an AppManifest ACL in
  build.rs — widget 16 commands, settings 23, neither can call the
  other's). Entry name
  `Meeqat`
  (Windows Settings → Apps → Startup / Task Manager → Startup apps;
  macOS LaunchAgent plist, the plugin builder default). Registration
  is attempted at startup only until it has succeeded once
  (`autostart_registered` in settings.json: first run / migration /
  retry after a recorded failure) — after that an OS-level opt-out
  (Windows Startup toggle, macOS Login Items) is never overridden;
  a stale entry pointing at a moved/old path is repaired on startup
  to the current executable (rounds 5–6),
  and an explicit in-app opt-out is enforced if a registration
  reappears. Every toggle verifies against the plugin's `is_enabled`
  query (autostart) or the `set_visible` result (tray; Tauri has no
  tray-visibility getter, so the last successful apply is recorded);
  failures persist as `autostart_error`/`tray_error` in settings.json
  and surface in the settings window + context-menu error line; a
  toggle that fails from the widget also shows as a sticky message
  on the widget face itself (rounds 10–11). Settings writes go through
  `Store::update_settings` (locked load-modify-write) so form/scale
  saves cannot clobber autostart/tray fields; old settings.json
  without the new fields migrates to autostart=true, tray=true, and
  parsing is per-field tolerant on both sides (Rust `parse_settings`
  extracts each field from `serde_json::Value`; mirrored
  `src/settings.js`; same test cases both sides incl. mixed-valid:
  explicit `autostart:false` survives a corrupt sibling field and is
  never silently re-enabled). Stale `autostart_error` clears once
  `is_enabled()` matches the preference again. Tray icon can be hidden entirely; regain
  control via (a) right-click context menu on the widget — frontend
  HTML menu, chosen over a native Tauri menu because form/location
  state lives in the frontend, Arabic RTL labels/checkmarks render
  identically on both OSes, and it is exercisable in the browser
  harness (native menu would need Rust→frontend events for
  form/location and could not be verified without the binary) — or
  (b) launching the app again: single-instance second launch now
  SHOWS the widget (previously toggled/hid it) and does not touch
  the saved tray preference. Tray menu carries the same autostart/
  tray checkmarked toggles, kept in sync from real state.
  Window-state persistence excludes `StateFlags::VISIBLE` (plugin
  builder + quit save) so hide → quit → relaunch/autostart can never
  restore an invisible window (tray-hidden lockout); macOS
  relaunch/Dock click is handled via `RunEvent::Reopen` (cfg-gated,
  variant is macOS-only) → show; `show_window` unminimizes + focuses
  so a show is never invisibly behind a maximized app (focus loss
  re-asserts always-on-bottom).
- **CSP**: `connect-src ipc: http://ipc.localhost` (Tauri IPC only — the
  frontend has no network of its own), `script-src/style-src 'self'`,
  `frame-src/worker-src/img-src 'none'` (rounds 7–8; the frontend
  carries no images).
  No `innerHTML` anywhere in `src/` (textContent only; SVG icons are
  built with DOM APIs). Dev URL params are
  gated to the plain-browser path and unreachable in the shipped app.
- **Icons**: final program icon supplied by Ahmed 22 Dec 2026
  (Kaaba, black/grey); he chose option B — his icon unchanged on an
  off-white rounded tile. Full set in `src-tauri/icons/` (icon.png
  512, 128x128@2x, 128x128, 32x32, icon.ico 16–256, icon.icns for
  macOS since round 7), sources in
  `assets/icon-source.png` + `assets/icon-master.png`; CI
  regenerates platform sets via `tauri icon`. **Cards decided
  22 Dec 2026**: official repo card = light design on plain white
  (`assets/social-card.png`, uploaded as Social Preview), navy
  widget card (`assets/social-card-widget.png`) for Ahmed's social
  media only.

## Batch 1 acceptance status

1. **Wide form renders matching the reference** ✅ screenshots in
   `verification/` (headless Chromium, dev fallback data, fixed 18:18,
   next=Isha, countdown `00:05:00`). RTL connected, HH:MM:SS, coral only
   on next prayer, sunrise grey, pill header, hairline columns.
   (Compact form removed 22 Dec 2026 — see Window/geometry.)
2. **Location panel = current + search only; no presets; no status
   sentence** ✅ `verification/panel.png`.
3. **Offline** ✅ simulated in `tests/offline.test.js` +
   `verification/panel-offline.png`. Real cache-file offline run needs
   the built app.
4. **Drag/resize + persistence** ⚠️ code present and
   reviewed; cannot be exercised without the Tauri binary.
5. **Rust** ⚠️ commands (`load_state`, `sync_location`, `save_settings`),
   atomic cache, validation, unit tests written. cargo exists in the
   authoring VM (`~/.cargo/bin`, not on PATH) but Linux GTK/WebKit
   system deps are missing, so check/test/clippy run in CI; fmt is
   verified clean locally.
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

## Batch 1.1 acceptance status (22 Dec 2026, same first test build)

1. **Autostart default ON + toggle** ⚠️ implemented (plugin, first-run
   registration, opt-out respected, failure recorded/surfaced);
   real Windows/macOS registration unverified until CI + Ahmed's PC.
   Verify: Settings → Apps → Startup / Task Manager → Startup apps
   shows **Meeqat** enabled.
2. **No taskbar, tray-only, tray hideable** ⚠️ `skipTaskbar` confirmed
   still in `tauri.conf.json`; tray hide/show + persistence
   implemented; native behavior unverified without the binary.
3. **Right-click widget menu** ✅ exercised in headless Chromium
   (screenshot `verification/context-menu.png` + CDP probe: opens on
   right-click, exact Arabic labels, checkmarks flip on toggle,
   menu stays open for toggles, location action works, panel
   status line reflects state, no status text on widget face).
   Tauri-command path behind the same UI is code-reviewed only.
4. **Second launch shows widget** ⚠️ code changed toggle→show;
   needs the real binary.
5. **Settings migration** ✅ Rust unit tests written (old file →
   true/true, explicit false respected, corrupt → defaults,
   update preserves untouched fields) + Node mirror tests;
   `npm run check` 21/21. Rust tests run in CI
   (VM lacks Linux GTK/WebKit deps for local cargo test).
6. **Screenshots re-rendered** ✅ wide/panel/panel-offline/context-menu
   at 880×494 against Ahmed's prototype screenshot; exact-spec CSS
   (see Window/geometry); no status sentence on the face, no preset
   locations, HH:MM:SS with smaller seconds. `verification/compact.png`
   deleted.
7. **Icon** ✅ Ahmed-supplied, off-white-tile variant approved
   22 Dec 2026 (see Stack). **Cards** ✅ official white + social widget card (see Stack).

## Honest limits / not verified

- Rust on Linux verified locally on this VM (cargo test/clippy/fmt
  clean, 233/233 Rust + 657/657 JS after the round-34 rare-family batch); `cfg(windows)`/`cfg(macos)` code is
  verified in CI only (no MSVC/Xcode here), and real Windows/macOS
  behaviour needs real devices.
- **Desktop pin (WorkerW) implemented, device-unverified**: on Windows
  the widget embeds in the desktop-icon layer (WorkerW, `desktop.rs`)
  with always-on-bottom + tool-window fallback if embedding fails.
  If Explorer restarts, the embedded widget is destroyed with
  WorkerW; automatic recreation of the main window is implemented
  (`recreate_main_window` + watchdog in `desktop.rs`) but is
  device-unverified — no real Windows machine has confirmed the
  widget actually resurrects, its position, or multi-monitor
  behaviour. Fallback if recreation fails: tray Quit + relaunch.
  On the fallback path,
  clicking/dragging may raise the window until focus loss re-asserts
  always-on-bottom. Known residual: the window-state plugin's
  `RunEvent::Exit` save includes POSITION, so a sentinel position
  with `is_minimized=false` followed by quit in the same instant
  could rewrite the sentinel — decision left to Ahmed (round 12).
- Geolocation in WebView2/WKWebView/WebKitGTK may prompt or fail; the
  settings window falls back to search. `src-tauri/Info.plist` with
  `NSLocationWhenInUseUsageDescription` added 23 Dec 2026 (Tauri 2
  merges an Info.plist sitting next to tauri.conf.json — verified in
  local tauri-utils/tauri-bundler 2.11.0 sources); real prompt
  behavior still device-unverified on Windows/Linux; on macOS the
  "current location" button is hidden with an honest message because
  wry does not support geolocation there (search still works).
  macOS `ActivationPolicy::Accessory` is implemented at startup
  (tray-only, no Dock icon) but device-unverified on a real Mac.
- **CI signing separation (round 4)**: the build job holds no
  secrets and no write token and produces unsigned bundles; the
  `sign` job (fresh runner, `contents: read`, key + password only
  in the signing step's environment) signs the downloaded artifacts
  and generates `latest.json`; the `publish` job holds the only
  `contents: write` token, never sees the key, checks out nothing,
  and creates/updates a draft release. Honest residual trust: the
  signer is the lockfile-pinned Tauri CLI binary and necessarily
  sees the key while signing (it is already trusted to build the
  app), and the SHA-pinned actions in the sign job run before the
  secret is introduced — a compromised action could tamper with the
  workspace. What is removed: cargo build scripts and npm install
  scripts never share a runner/environment with the key or the
  write token. Since round 5 a secret-free step verifies every
  produced signature against the committed pubkey before
  `latest.json` is generated, and the updater requires a signed
  version (`requireSignedVersion: true`, round 6). First tag run
  is unverified until it happens.
- No code signing (SmartScreen/Gatekeeper warnings expected), macOS
  builds are Apple Silicon only. Autostart registration appearing in
  Windows Startup/Task Manager, tray hide/show, tray-menu checkmarks,
  and second-launch-shows-widget are implemented but unverified until
  the real binary runs on Ahmed's PC. If the portable exe is moved
  after registration, the autostart entry points at the old path
  until Meeqat is launched once from its new location (it repairs
  the entry on startup) or autostart is toggled off/on. Windows Dynamic
  registration mode: one elevated run may create an HKLM entry a
  non-elevated disable cannot remove (verify-after-toggle surfaces
  the failure in the settings window). No uninstall cleanup of the Run
  entry/LaunchAgent — turn autostart off before uninstalling.

## What remains (updated 23 Dec 2026; supersedes the Batch 1.1 list)

1. **Ahmed's PC test is the verdict** (do not merge before it):
   desktop pin vs Show Desktop/Win+D, drag/resize feel, settings
   window, adhan playback + notification stop, geolocation prompt,
   autostart entry in Windows Startup/Task Manager + reboot test,
   tray hide/regain, right-click menu, offline after first sync,
   multi-monitor move, shortcut conflicts, Arabic font look,
   restart persistence, cross-timezone search. macOS/Linux real
   behavior likewise unverified.
2. **Updater activation**: Ahmed adds GitHub secrets
   `TAURI_SIGNING_PRIVATE_KEY` and
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (+ backs up the private key
   outside the repo), then a first signed release must be published
   (CI creates it as a draft; draft releases are invisible to the
   updater endpoint) before auto-update can work for anyone.
   Version is still 0.1.0 everywhere.
3. **Ahmed decisions pending**: coral next-prayer highlight after
   Isha (currently no row is coral then), About redistribution
   wording approval, listening to the adhan recordings before
   shipping (Fajr is one recording for all four muezzins — disclosed
   in README 23 Dec 2026).
4. **Seasonal local-calc validation owed**: Aladhan fixtures for
   Benha/Makkah/London/Jakarta across seasons (403 blocked retrieval
   22 Dec; only the Benha 22 Dec fixture exists).
5. After his approval + merge: required CI check on ruleset,
   visitor-view repo check, release/launch only on his approval.
   Workflow-file changes always go via Ahmed's signed-in Chrome
   (GitHub App lacks Workflows permission).
6. **Known deferred code items** (do not forget): mock-server seam
   for `fetch_month` (base-URL injection in aladhan.rs); promote
   `npm audit` to blocking after the first clean CI run; the
   window-state plugin's `RunEvent::Exit` save includes POSITION, so
   a sentinel position with `is_minimized=false` followed by quit in
   the same instant could rewrite the sentinel — closing it changes
   the plugin builder flags and the Cmd+Q position contract, left
   for Ahmed's decision (round 12). (The
   simultaneous-tracking-marks race was fixed at the root in round 7
   by the per-prayer merge contract — see the round-7 section.)

## Fix-first wave (22 Dec 2026, from FINAL-AUDIT.md, local only)

Fixed: H1 location-change race (cache_lock + generation check on every
save path; sync bumps generation under the lock; superseded syncs
return "superseded" and never overwrite), M2 core:default dropped
(only allow-start-dragging / allow-set-size / allow-listen remain;
names verified in tauri 2.13.1 registry cache), M3 streaming 2MB
response cap, M4 timezone validation (empty/garbage tz invalidates
cache and API responses), M5 scale+position clamped to monitor with
primary-monitor fallback, M6 save failures logged via eprintln
(file log deferred), M7 corrupt-settings guard (existing-but-corrupt
settings.json skips autostart auto-registration; a fully deleted
settings file after an in-app opt-out is NOT knowable and defaults
re-apply — documented limit), M8 resizable:false (grip/Ctrl+wheel
scale only), M9 debounced settings persist (save on grip mouseup),
M10 hairline fixed at spec 142, M12 stale times fully dashed.
CI guard: build.rs fails the build if src/fonts/*.woff2/OFL.txt are
missing or empty, so a text-only push can never silently ship
system-font fallback. Verified locally: npm check 21/21, cargo fmt
clean, wide screenshot re-rendered. Rust compile/clippy/test still
CI-gated (no GTK/WebKit dev libs in VM).

## Global features wave (22 Dec 2026, Ahmed-approved, local)
- Calculation methods: all Aladhan ids verified vs api.aladhan.com/v1/methods
  (5 Egypt default, 4 Umm Al-Qura, 3 MWL, 2 ISNA, 13 Diyanet, 20 KEMENAG,
  +17 more); auto by country (city search country, else timezone for
  geolocation with one refetch if implied method differs), manual override
  in panel; cache keyed by method+school; offline keeps consistent old
  pair + panel message. Egypt remains default for Egypt.
- UI language ar (default) / en: panel, menus (tray relabels live),
  notifications, widget labels; LTR layout in English.
- Manual offsets -30..+30 per prayer incl. sunrise, steppers + reset,
  applied to display/countdown/reminder/adhan.
- Hijri date bottom-centre small (Intl islamic calendar), ±1 day setting.
- Themes dark (prototype exact) / light; font_scale 0.85..1.3 independent
  of window scale.
- Linux CI: ubuntu matrix AppImage+deb (workflow file edited locally;
  split-push via Ahmed's Chrome required, App lacks Workflows permission).
- Muezzins: default + Makkah (CC BY 3.0, Seyfula Islam) + KLCC (CC0) +
  Asim Javed (CC0); no licensed Fajr alternative exists, Fajr keeps
  Malmö recording for all choices. See assets/adhan-LICENSE.md.
  Recordings not listened to; Ahmed should listen before shipping.

## Strength batch (22 Dec 2026, Ahmed-approved, local, no push)
- Local calc engine `src/calc.js` (from-scratch solar equations, all 23
  method params verified vs Aladhan /v1/methods, Asr school, high-lat
  angle/seventh/middle default angle, polar fallback documented).
  Frontend localDays() is PRIMARY when coords known (cache stores
  lat/lng from API meta / geolocation / Benha default 30.4668,31.1848);
  internet cache = verification/refresh + fallback. VALIDATION GAP:
  api.aladhan.com calendar returned HTTP 403 to fetch tools 22 Dec, so
  Benha/Makkah/London/Jakarta seasonal fixtures could NOT be retrieved
  and were not fabricated; only fixture is Benha 22 Dec 2026 method 5,
  reproduced exactly (max diff 0). tests/calc.test.js asserts ≤2 min
  for any fixture added later. Seasonal validation still owed (CI/PC
  with real network or Ahmed's browser).
- Ramadan mode auto (Hijri month 9 ±adjust) / on / off; header iftar/
  suhoor countdown; optional pre-Maghrib reminder (separate toggle,
  default off, reuses reminder dedupe; only Maghrib when main reminder off).
- Global shortcuts Ctrl+Alt+M toggle, Ctrl+Alt+S stop adhan; editable
  in panel, conflict persisted to shortcut_error + shown in panel.
- Settings backup export/import via Rust dialog (versioned envelope,
  validated, 200KB cap); includes tracking.
- Auto-update: tauri-plugin-updater + process, endpoint GitHub Releases
  latest.json, auto-check default ON notify-only, install on click,
  passive NSIS currentUser same productName/identifier = in-place.
  Updater keypair generated: public key in tauri.conf.json; the
  PRIVATE key lives outside the tree (its path is deliberately not
  recorded in this public repo).
  Ahmed must back it up + add GitHub secret TAURI_SIGNING_PRIVATE_KEY
  (workflow release job on v* tags signs + latest.json, draft release;
  workflow split-push via his Chrome). Losing key = no signed updates.
- Languages ar/en/ur/id/tr/fr full UI (Urdu RTL), i18n completeness
  test; METHODS/MUEZZINS labels nested (labels.id vs numeric id).
- About section: version, check/install update, releases/repo/Ko-fi
  (allowlisted opener), MIT, redistribution statement ar/en (+ur/id/
  tr/fr short) — wording flagged for Ahmed approval.
- Prayer tracking opt-in default OFF: per-prayer today checks in panel
  + subtle widget row (hidden when off, prototype intact), stats
  today/streak/7/30%, local only, reset, in backup. Calm wording.
- Multi-monitor: list_monitors/set_monitor, panel select, remembered,
  startup restore, fallback first/primary if disconnected.
- Verified: npm check 56/56, cargo fmt clean, screenshots
  panel-about/wide-ramadan/panel-ur/wide-tracking/panel-tracking.
  Rust compile/clippy, shortcuts, updater, dialog, monitor move:
  CI + Ahmed PC gated (no GTK in VM).

## Settings window redesign (22 Dec 2026, Ahmed's reference image)

- In-widget location panel REMOVED. Gear / right-click «الإعدادات» / tray
  «الإعدادات» open a SEPARATE settings window (`src/settings.html` +
  `settings.css` + `settings-app.js`): centered, ~70% x 72% of the
  widget's monitor (preferred minimum 760x560, never above 92% of
  the monitor — the minimum yields on tiny/high-DPI screens via a
  no-panic clamp, fix batch 23 Dec 2026), NOT maximized,
  native decorations (min/max/close), resizable, taskbar-visible,
  non-modal, single instance (re-click unminimizes + focuses),
  excluded from window-state persistence (always opens fresh centered).
- Sidebar sections (icons + labels, i18n all 6, RTL/LTR): الموقع
  والمواقيت / الأذان والإشعارات / المظهر واللغة / رمضان والتتبع /
  الاختصارات والنسخ الاحتياطي / حول والتحديث. Content cards, moderate
  18px radius. ALL former panel settings migrated; quick location
  search + current-location in Location section; autostart/tray
  toggles added under Appearance > Window & system; shell status line
  at sidebar bottom.
- Live apply: settings saves call Rust `notify_settings_changed` ->
  widget `settings-changed` listener re-reads shell + times.
  `stop_adhan` command broadcasts stop to widget playback.
- Window-event guard: close-to-tray + always-on-bottom re-assert now
  apply to `main` only; settings window closes for real.
- OS limits: rounded corners from native frame (Win11/macOS yes;
  Win10/Linux may be square); no custom titlebar. Geolocation in the
  settings webview same limits as before.
- Verified: npm check 56/56 (settings-app.js syntax-checked too),
  cargo fmt clean, screenshots verification/settings-{location,adhan,
  appearance,ramadan,shortcuts,about}.png (AR dark) +
  settings-en-light.png, wide.png re-rendered unchanged.
  Rust compile/clippy + real window behavior: CI + Ahmed PC gated.

## Fix batch 23 Dec 2026 (from AUDIT-2026-12-23-code.md + AUDIT-2026-12-23-completeness.md)

Status wording is deliberate: items below are **in progress / fixed in
this batch (local, unpushed)** and **not verified on Ahmed's device** —
his PC test remains the verdict, and nothing here claims otherwise.
Historical test counts in the dated batch sections above (15/15,
21/21, 56/56) are as-of those batches. Current counts are whatever
`npm run check` prints when run: JS was 56/56 before this batch, and
this batch adds `tests/version.test.js` (version-sync guard), so the
count grows — always quote the live `npm run check` output, not a
number copied from this file. Rust was 20 tests at audit time.

Docs/settings batch (this record's own files), fixed locally 23 Dec:

- README: pin → gear icon and panel → settings window everywhere;
  autostart documented for Linux too (XDG autostart entry, same
  plugin); six-languages claim now includes notifications (notification
  bodies localized in this same overall batch); explicit disclosure
  that the Fajr adhan is currently ONE recording shared by all four
  muezzin choices and the muezzin selector changes the regular adhan
  only; explicit limits — Explorer restart kills the pinned widget
  (recovery: tray Quit + relaunch), no OS code signing
  (SmartScreen/Gatekeeper warnings), auto-update inert until the
  first signed release is published.
- MASTER: title includes Linux; gear/grip geometry corrected;
  "not a true WorkerW embed" limit replaced by the real WorkerW +
  Explorer-restart limit; stale "What remains" replaced (above).
- `.gitignore`: signing-key patterns added (`*.key`, `*.pem`, `*.p12`,
  `*.pfx`, `*.keystore`, `*.jks`, `id_rsa*`, `*.ppk`) so a private key
  dropped in the tree can never be swept up by `git add .` (the
  updater private key still lives outside the tree).
- macOS geolocation: `src-tauri/Info.plist` added with
  `NSLocationWhenInUseUsageDescription` (EN/AR text). Tauri 2 merges
  an Info.plist placed next to tauri.conf.json into the bundle
  (verified in local tauri-utils 2.11.0 config docs + tauri-bundler
  2.11.0 merge code). Superseded in round 2: wry does not support
  geolocation on macOS, so the "current location" button is hidden
  there with an honest message; the plist stays so the prompt string
  is ready if support lands. Search works on macOS as elsewhere.
- Settings error banner: inline script/style removed from
  `settings.html` (CSP `script-src/style-src 'self'` blocked both —
  audit code item 28); banner is now plain HTML
  (`#settings-error.settings-error`, `hidden`) styled in
  `settings.css`, shown by JS removing `hidden` + setting text.
- Tracking row: `.tracking-row[hidden]{display:none}` so CSS flex no
  longer overrides `hidden` (audit code item 13, CSS half); same
  guard for the context-menu stop-adhan button.
- Resize grip cursor: bottom-left grip (RTL) now `nesw-resize`,
  bottom-right grip (LTR) `nwse-resize` (audit code item 27, CSS
  half). Agreed contract: grip sits at the outer bottom corner
  (inline-end: bottom-left in RTL, bottom-right in LTR) and dragging
  outward (away from centre, downward) grows the widget — the JS drag
  math must flip the horizontal sign by direction to match.
- Version-sync guard: `tests/version.test.js` fails if `version`
  differs between `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`
  and `package.json` (audit code item 8, guard half).
- `tauri.conf.json`: `bundle.macOS.minimumSystemVersion: "11.0"`
  (builds are Apple-Silicon-only, which requires macOS 11+; Tauri
  default was 10.13). Pubkey/endpoints/appearance untouched.
- `.github/workflows/build.yml` edited **locally only** (tag-vs-version
  check on tag builds + `cargo --locked`): the GitHub App has no
  Workflows permission, so this file still needs upload via Ahmed's
  signed-in Chrome before CI sees it; no test depends on it.

Parallel JS/Rust batches in the same 23 Dec fix wave (owned by
teammates, recorded here so the audit items are not lost; status =
in progress in this batch, device verification pending): code-audit
items 1–2 (dialog threading, settings-window clamp panic), 3–7
(Explorer-restart recovery, high-latitude days, Umm Al-Qura Ramadan
Isha +30, iftar reminder gate, auto-update check honoring the
off switch), 9–27 and the "simple" list (adhan timing/autoplay,
multi-monitor pin offset, settings load race, tracking midnight
refresh, DST edge zones, stale coordinates, sync failure handling,
corrupt-settings backup, offline method change, fetch throttling,
Linux tray failure, SetParent rollback, notification permission
honesty + localized bodies incl. stop button, shortcut
disable/conflict guards, import size/confirmation, DPI clamps,
visible success/error messages, grip drag direction, release
logging), and completeness items (notification localization for
ur/id/tr/fr, coral-after-Isha decision left to Ahmed). Audit items
that remain open by design until devices/releases exist: seasonal
calc fixtures, adhan listening, first signed release + secret,
macOS/Linux real-device behavior.

### Fix batch 23 Dec 2026 — coordinator review (local, unpushed)

All four parallel batches landed and were re-reviewed together;
cross-contract gaps found in review were fixed in the same wave:
settings error banner now actually shown by `src/settings-error.js`
(loaded first, CSP-safe), `send_reminder` receives explicit
`kind:"iftar"|"prayer"`, Rust gained `notify_update_available`
(6 languages) so the auto-check result reaches the user,
method/school changes save + apply offline via the local engine
(`source:"offline"`, never wrong-method cached days), partial
one-month caches report `source:"partial"`, and the stale-method
fallback payload now carries the wanted method.
Verification (this machine, literal): `npm run check` 76/76 pass;
`cargo test` 45 passed, 0 failed; `cargo clippy --all-targets --
-D warnings` clean; `cargo fmt --check` clean.
Still unverified until real devices/CI: cfg(windows) Explorer-restart
recreation compile + behavior (no MSVC here), macOS geolocation
prompt/Dock behavior, Linux tray/Wayland, adhan autoplay in tray.
`.github/workflows/build.yml` (tag-vs-version guard + `--locked`)
and the new binary-adjacent `src-tauri/Info.plist` need upload via
Ahmed's signed-in Chrome. No download link before re-audit + CI.

### Round-2 fix batch 23 Dec 2026 (complete locally, unpushed; round-3 audit pending)

From `AUDIT-2026-12-23-round2-code.md` +
`AUDIT-2026-12-23-round2-completeness.md`. Status is deliberately
**in progress**: parallel code batches are fixing the round-2 code
items (high-latitude angle-Maghrib/span, offline coordinates,
watchdog/HWND, generation reuse, import cap/summary, shortcut
validation, macOS Accessory/geolocation, partial-cache reschedule,
Linux tray menu, recreation races, adhan/update-notification
races); this record does not claim their results or test counts —
the coordinator updates the final counts after the batches land
and re-audit. No download link before a clean re-audit + green CI.

Ahmed's decision in this batch: current-location
coordinates changed offline are **saved and applied** by the local
engine, survive restart, and sync with Aladhan when the internet
returns; before the first sync the timezone comes from the device
and is corrected from Aladhan on sync. City-name search still
needs internet.

Docs/CI batch (this record's files), done locally 23 Dec:

- README/MASTER now match the code: Explorer-restart recreation
  implemented but device-unverified, Quit + relaunch as fallback;
  method/school changes saved + applied offline by the local
  engine; DST forcing moves to the zone's year max/min offset
  (Lord Howe 30 min, Morocco negative DST — no "by an hour"
  claim); backup includes location + widget size + tracking;
  shortcuts can be disabled (empty field) and dangerous/duplicate
  combinations are rejected; adhan summary lists all five
  recordings incl. Makkah CC BY 3.0, and
  `assets/adhan-LICENSE.md` opens with the correct count (five).
- MASTER top sections de-contradicted: dedupe is claimed after
  playback starts (not before), settings-window button (not
  "panel"), method/school offline-applied (not refetch-first),
  validation strictly increasing once unwrapped (one midnight
  wrap), settings-window preferred minimum 760x560 capped at 92%
  of the monitor; dated sections marked historical at the top.
  The updater private-key file path was removed from this public
  record (key stays outside the tree; path not recorded here).
- `package-lock.json` generated (`npm install
  --package-lock-only`, package.json unchanged; `@tauri-apps/cli`
  locked) so CI installs are reproducible.
- `.github/workflows/build.yml` edited **locally only** (upload
  via Ahmed's signed-in Chrome — GitHub App has no Workflows
  permission): `npm ci` instead of `npm install`; `-- --locked`
  passed through tauri-action args to cargo for platform builds
  and the release job; clippy + Rust tests now run on Windows
  and macOS as well as Linux (check job matrix; frontend tests,
  fmt and the tag guard stay Linux-only); tag runs get their own
  concurrency group with `cancel-in-progress: false`, so
  re-pushing a tag cannot cancel a release build. Actions stay
  SHA-pinned, permissions stay least-privilege, and the signing
  secret is referenced only in the tag-only release job. First
  CI run after upload is the verdict for the new Windows/macOS
  clippy/test legs (cfg code was never linted there before).
- `.github/dependabot.yml` added (github-actions, npm, cargo —
  weekly) and `.github/workflows/codeql.yml` added
  (javascript-typescript, rust, actions; build-mode none;
  SHA-pinned codeql-action). Both need upload via Ahmed's Chrome
  with the rest of `.github/`; CodeQL's first run is unverified
  until then.

- Coordinator contract review after the parallel batches: adhan
  dedupe save failure is now a distinct error (`dedupe_save_failed`)
  so a started adhan is never stopped by it; the Wayland warning
  from shell state is actually rendered in Settings; update-available
  notification dedupe is persisted per version across restarts
  (`update_notified_version`); dead `needNetMethod` strings removed.
  Offline coordinates per Ahmed's decision: saved in
  `settings.saved_location`, applied immediately by the local
  engine, kept across restarts, synced/corrected via Aladhan when
  the network returns; provisional timezone from the device until
  then. Final verification on this machine, literal:
  `npm run check` 87/87 pass; `cargo test --locked` 59/59 pass;
  `cargo clippy --locked --all-targets -- -D warnings` clean;
  `cargo fmt --check` clean. No download link until a full round-3
  audit comes back clean and CI is green.

### Round-3 fix batch 23 Dec 2026 (complete locally, unpushed; round-4 audit + CI pending)

From `AUDIT-2026-12-23-round3-code.md` +
`AUDIT-2026-12-23-round3-completeness.md`. All confirmed
fixable items fixed locally in parallel owned batches, then
coordinator-reviewed (contract gaps closed: Rust day validation
re-mirrored to the final JS backward-offset rules — 10,097-case
equivalence check, zero divergence; `ramadan_reminder_error`
and the new Rust error codes localized in the UI ×6 languages;
dangerous-shortcut list matched JS↔Rust; export/import abort
when the flushed save fails). Verified by the coordinator on
this machine: `npm run check` **117/117 pass**;
`cargo test --locked` **80/80 pass**;
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` code
did not compile here — first CI run on those legs is the judge.
No download link before a clean round-4 re-audit + green CI on
all three platforms.

Parallel code batches in this wave (owned by teammates, recorded
so the audit items are not lost): item 1 (Windows HWND identity
vs tao style rewrite destroying a live widget on hide/show) and
item 4 (GetWindowText/PIN_LOCK deadlock risk); item 2 (another
place's times shown as current in polar/offline — honest dashes
instead), item 9 (offsets crossing a neighbour/midnight voiding
the day), item 10 (tomorrow's Fajr dropped at polar-night
transition), item 11 (adhan queue/retry expiry after sleep),
item 13 (invalid timezone silently falling back to UTC+2);
item 3 (Rust day validation mirroring JS — Fairbanks span,
equal neighbours, second wrap), item 5 (double fetch on
background coordinate refresh; Asia/Muscat + Asia/Bahrain
missing), items 6–7 (generation races losing explicit choices,
saved-location save guarding, throttle-gate poisoning and
early-boot retry), item 8 (offline import applying the backup's
saved coordinates, coordinates in the confirmation summary,
malformed saved_location error, import lock), item 12 (settings
location stale after import; `location_kind` in the state
payload; localized current-location/Benha labels), item 14
(export flushing pending saves; stored invalid shortcut not
re-blocking its section), and the audit's "simple" list.

Docs/CI batch (this record's files), done locally 23 Dec:

- Completeness findings 1–3 verified in the current files (the
  coordinator's earlier fixes are really there, not repeated):
  README states the macOS current-location exception (button
  hidden, wry has no geolocation there — search instead), the
  MASTER honest-limits section says the same and that macOS
  `ActivationPolicy::Accessory` is implemented but
  device-unverified, and `src-tauri/Info.plist`'s comment says
  the location prompt string is dormant on macOS until wry
  supports geolocation. One residue fixed here: the round-2
  section above still implied manual coordinate entry
  — there are no manual coordinate fields (search +
  current location only, Ahmed's decision), and the wording now
  says so everywhere.
- README now matches this batch's intended behaviour, without
  claiming device verification: polar/high-latitude dates where
  a time cannot be calculated for the location show honest
  dashes instead of another place's times, and importing a
  backup while offline applies its saved coordinates locally
  (syncing when the internet returns), with the coordinates
  shown in the import confirmation summary.
- `.github/workflows/build.yml` + `codeql.yml` edited **locally
  only** (upload via Ahmed's signed-in Chrome — GitHub App has
  no Workflows permission; code-audit item 15): every
  `actions/checkout` now sets `persist-credentials: false`, so
  no job token sits in `.git/config` while dependency code runs
  — including the tag-only release job, whose `contents: write`
  token and signing secrets are unchanged and still confined to
  that job's publish step. The ordinary build job no longer
  receives `GITHUB_TOKEN` at all (it only builds and uploads
  artifacts). Every job has a `timeout-minutes` (check 30,
  build 45, release 45, CodeQL analyze 30). Release/signing
  logic itself is untouched.
- Dependency audit: an `npm audit --audit-level=high` step runs
  on the Linux check leg from the lockfile (sole npm dependency
  is the dev-only Tauri CLI), deliberately non-blocking
  (`continue-on-error`) until a first CI run shows it clean —
  the audit endpoint could not be verified from the authoring
  VM (registry proxy returned 403 on 23 Dec 2026), so a blocking
  gate could break the first CI run on a dev-tool advisory;
  promote it to blocking once CI shows it clean. No `cargo
  audit` gate: cargo-audit is not preinstalled on GitHub
  runners, and compiling/installing an extra tool inside CI
  would widen the supply chain it is meant to check (a pinned
  third-party action would also need extra token permissions).
  Dependabot stays as the Rust/npm/actions advisory channel
  (weekly, `.github/dependabot.yml`).

### Round-4 fix batch 23 Dec 2026 (complete locally, unpushed; round-5 audit + CI pending)

From `AUDIT-2026-12-23-round4-code.md` +
`AUDIT-2026-12-23-round4-completeness.md`. Parallel code batches own
the code items; this record does not claim their results or final
test counts — the coordinator fills the counts in after the batches
land and tests are run. Expected behaviour once the batch lands
(documented in README in this same wave): a settings change made
while an earlier save is still in flight is never overwritten by
that save's response (and the method select keeps showing the
chosen method); cached days carry their full identity — location,
timezone, method, Asr school and high-latitude rule — and an empty
fallback payload clears days instead of leaving another setting's
times on screen; dangerous shortcuts (e.g. Ctrl+Shift+Escape,
Ctrl+Alt+Delete, Ctrl+O) are rejected in Rust as well as JS, so an
imported backup cannot register them globally.

Docs/CI batch (this record's files), done locally 23 Dec:

- Completeness finding 1 (stale "verified in CI only" bullet in
  Honest limits) was already fixed by the coordinator before this
  batch; verified present, not re-done.
- Code-audit item 9 (updater signing key + write token in the
  environment of a step building dependency code) fixed
  structurally in `.github/workflows/build.yml`, edited **locally
  only** (upload via Ahmed's signed-in Chrome — GitHub App has no
  Workflows permission). The old single tag-only `release` job
  (tauri-action building with `GITHUB_TOKEN` `contents: write` +
  `TAURI_SIGNING_PRIVATE_KEY` in its environment) is gone:
  - `build` (unchanged matrix, `needs: check`): no secrets, no
    write token, `createUpdaterArtifacts:false`, unsigned bundles
    uploaded as artifacts. `tauri build` with
    `createUpdaterArtifacts:true` refuses to run without the
    private key, so the macOS updater archive (`.app.tar.gz`, .app
    at the tar root — the bundler's layout) is created unsigned in
    the build job; Windows/Linux updater artifacts are the NSIS
    exe / AppImage themselves. `npm ci --ignore-scripts` (lockfile
    has no install scripts).
  - `sign` (tag only, `needs: build`, fresh ubuntu runner,
    `permissions: contents: read`, timeout 15): checkout
    (`persist-credentials: false`, only for the lockfile),
    setup-node, `npm ci --ignore-scripts` (signer CLI only — no
    cargo, no dependency builds), downloads the three unsigned
    artifacts, collects exactly the five release assets (fails
    loudly on missing/duplicate/non-URL-safe names), signs exe +
    AppImage + `.app.tar.gz` with `tauri signer sign
    --app-version <version>` — key + password only in that step's
    environment — then generates `latest.json` (static-JSON format;
    windows-x86_64 / linux-x86_64 / darwin-aarch64; signature =
    .sig content) in the same job, so no parallel-job manifest
    race, and uploads the signed set as one artifact.
  - `publish` (tag only, `needs: sign`, the only
    `contents: write` job, timeout 15): no checkout, no key, no
    project/dependency code; downloads the signed artifact and
    creates a **draft** release with the preinstalled `gh` CLI
    (`GH_TOKEN` only in that step), or `--clobber`-updates it while
    it is still a draft; refuses to touch an already-published
    release. Ahmed reviews and publishes the draft himself.
  - Preserved: SHA pinning (new `actions/download-artifact`
    v4.3.0 pin), `persist-credentials: false` on every checkout,
    `npm ci`, cargo `--locked`, clippy+tests on three platforms,
    tag=version guard, draft release, `latest.json`, per-job
    timeouts, tag concurrency without cancelling releases.
  - Honest limit (also in Honest limits above and README): the
    signer binary itself (lockfile-pinned Tauri CLI) necessarily
    sees the key while signing, and SHA-pinned actions in the sign
    job run before the secret exists there. The split removes
    cargo build scripts / npm install scripts / the write token
    from the key's runner and environment; it does not make the
    signer itself trustless. Hand-rolling minisign signing was
    rejected for this batch: password handling and signature-format
    details would be unproven until the first release, while
    `tauri signer sign` is the official, format-exact path.
  - Verified locally: all three `.github` YAML files parse
    (PyYAML); every `run:` script passes `bash -n`; the
    collect-assets and latest.json scripts were simulated with
    fake artifacts (correct manifest; duplicate asset fails
    loudly). Not verified: a real tag run, `gh release` behaviour,
    macOS tar layout on a real runner, signer behaviour with
    Ahmed's actual key/password — first tag run + draft review is
    the verdict. Until Ahmed adds the two signing secrets, the
    sign step fails loudly and no release is created.
- `.github/workflows/codeql.yml` and `.github/dependabot.yml`
  reviewed, unchanged: CodeQL (build-mode none, no secrets,
  `persist-credentials: false`, least-privilege permissions,
  timeout) and Dependabot (actions/npm/cargo weekly, grouped,
  nothing auto-merges) already match the round-4 requirements.

### Round-4 coordinator review (23 Dec 2026)

All five parallel batches reviewed together; contract gaps closed
by the coordinator: `StatePayload` now carries `asr_school` +
`high_lat_rule` on every construction path (frontend day-identity
stamps from the payload, not the shell); the four new Rust import/
export error codes (`import_settings_changed`,
`import_partial_settings_applied_cache_save_failed`,
`import_settings_save_failed`, `settings_file_corrupt`) are mapped
to localized messages in all six languages; the JS↔Rust auto-method
tables were re-mirrored exactly (country names incl. official long
forms with identical normalization, timezone→country incl. legacy
aliases, North-America ISNA list — Central/South America and the
Caribbean fall through to MWL on both sides); two stale textual
assertions in `tests/round3-settings.test.js` updated to the
round-4 behaviour (covered behaviourally in
`tests/round4-settings.test.js`). Final verification on this
machine, literal: `npm run check` **143/143 pass**;
`cargo test --locked` **104/104 pass**;
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here (desktop.rs type-checked for Windows in a stub crate
by its batch; full crate needs MSVC). No download link before a
clean round-5 re-audit from scratch + green CI on all three
platforms. Files needing Ahmed's signed-in Chrome to upload:
`.github/workflows/build.yml` (rewritten sign/publish split),
`.github/workflows/codeql.yml`, `.github/dependabot.yml`.

## Round-5 fix batch (23 Dec 2026)

Implemented from `AUDIT-2026-12-23-round5-code.md` in four parallel
non-overlapping batches (JS UI, Rust core, Rust data/desktop,
CI/coverage), then coordinator-reviewed with contract gaps closed:
settings window listens to `settings-changed` (dirty-group guarded,
no tracking stomp); local scale guard + no default-scale save after
a failed first load; `StatePayload.generation` stamped in Rust at
creation and stale payloads rejected in JS; notification permission
requested only on the off→on transition with the refusal surfaced
beside the toggle (`prayer_notification_error`, all six languages);
busy guard + Rust transfer lock for export/import and in-flight sync
cannot stomp an imported location; updater timeouts (45s check,
10min install); auto-method mirrors completed (Yellowknife + US/Mexico
aliases = ISNA, Madeira/Azores = 22, Gaza/Egypt/Libya = 5, POSIX
North-American names = 2) and an unverifiable stored country no
longer survives beside an unmapped timezone; Win+D before the
deferred pin lands restores the minimized widget; stale autostart
target repaired at launch without overriding an OS-level disable;
shortcut registration serialized; Aladhan meta compared with the
requested location and Asr school verified when present; FIFO
planted over the data files cannot hang reads; Retry-After honoured
in the fetch layer and in retry scheduling; CI verifies every
produced signature against the committed pubkey before `latest.json`
(secret-free step; first real tag run is the remaining proof),
retention-days, SHA256SUMS, stale-draft cleanup, pinned Node
24.22.1 / Rust 1.100.1 (also `engines`/`rust-version`). Final
verification on this machine, literal: `npm run check` **176/176
pass**; `cargo test --locked` **123/123 pass**;
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here. No download link before a clean round-6 re-audit from
scratch + green CI on all three platforms. Files needing Ahmed's
signed-in Chrome to upload: `.github/workflows/build.yml`,
`.github/workflows/codeql.yml` (`.github/dependabot.yml` and the
tests travel by normal push).

## Round-6 fix batch (23 Dec 2026)

Implemented from `AUDIT-2026-12-23-round6-code.md` (completeness
round 6 was docs-only, fixed by the main coordinator) in five
parallel non-overlapping batches (widget JS, settings JS, Rust
core `lib.rs`/`build.rs`, Rust data/network/desktop, CI/config),
then coordinator-reviewed with contract gaps closed. Important:
`settings-changed` is now broadcast with `app.emit` to every
window from a single Rust send point, and Rust commands
themselves broadcast after tracking/autostart/tray/size and every
other effective save — the round-5 settings listener finally
receives it, with a source-structure test proving the broadcast
target (no `main.emit` for this event); settings merges external
tracking against a baseline so an external mark during a dirty
local edit is not stomped. `generation` is stamped inside
`cache_lock` with the state snapshot itself (not at send time),
`ShellState` carries the same counter, the widget drops stale
shell snapshots and never re-saves an externally received size,
and settings ignores stale sync/asr/method replies wholly before
any write. Partial import (cache save failed after settings
applied) runs the full post-apply plan (autostart/tray/shortcuts/
resize/monitor + broadcast) before returning its partial error;
every post-import step is re-validated before it runs and
concurrent save commands refuse with `import_in_progress`.
Notify worker, recreating-main and the background fetch gate all
carry owner tokens (no worker clears another's flag, no parallel
workers, panic-safe drop guards). The 15-minute reminder checks
every candidate in the (14:00, 15:00] window, so a second prayer
<15 minutes after the first (and iftar behind a nearer Asr) is
reminded. A city resolving to a known different country's
timezone is refused (`Alexandria, United States` resolving to
Egypt is not stored under a US identity; official/Arabic long
forms recognized; MWL↔MWL ambiguity and unknown country names
remain documented limits). Medium: autostart repair covers
target-less/Unknown entries and HKCU/HKLM cell mixing without
overriding an OS opt-out or repairing an HKLM-only stale entry
every boot; `update_op` has a drop guard, the install timeout
budget covers the installer (watcher thread owns guard/restore
on overrun, `update_install_timeout` shown as still-installing),
a failed re-check no longer clears a valid pending update, and
`requireSignedVersion: true` is set in `tauri.conf.json` (CI
signatures carry `--app-version` from the tag, the same string
`latest.json` announces; no earlier release exists). Retry-After
hints raise the retry delay for 503 as for 429 (and a 403 with a
valid Retry-After is treated as temporary rate-limiting, without
one it stays permanent); `Pacific/Honolulu` = ISNA and
`Federation of Malaysia`/`اتحاد ماليزيا` = 17 in both mirrors,
JS `countryForTimezone` completed for the 8 North-American zones
+ Honolulu and hardened against `'constructor'`. Failed
`load_state` retries with backoff and no longer shrinks the
widget to the default size. Export-after-corruption validation
uses a real Settings schema (`{"x":1}` refused) and a successful
settings save after startup corruption lifts the block. Small
items across UI/Rust/cache/CI as listed in the audit, incl.
dangerous shortcuts `Ctrl+Alt+Tab`, `Ctrl+NumpadAdd/Subtract/0`,
`Ctrl+Super+Escape` refused in both mirrors, cache
completeness/freshness/city-identity validity, quarantine
pruning without following symlinks, partial-merge window in
location time, `hijri_adjust` mirror agreed (exactly ±1 else 0
in JS settings, widget and Rust), script-load error banner,
controls disabled during backup operations, deeper recursive
offline scan, executed CI script tests (signature verify,
`latest.json`, draft cleanup, SHA256SUMS on simulated fixtures),
strict YAML-parse tests, and pins linked by test. Mock-server
fetch testing remains impossible without a base-URL seam in
`aladhan.rs` (documented; a test fails if a seam appears so a
real mock test replaces it). Residual documented race:
simultaneous tracking marks from both windows inside the
save-confirm/re-read window can still stomp in Rust
(`set_tracking` replaces a whole day; a per-prayer/conditional
merge contract is the root fix, not yet implemented). Final
verification on this machine, literal: `npm run check`
**219/219 pass**; `cargo test --locked` **143/143 pass**;
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here. No download link before a clean round-7 re-audit
from scratch + green CI on all three platforms. Files needing
Ahmed's signed-in Chrome to upload:
`.github/workflows/build.yml`, `.github/workflows/codeql.yml`
(`.github/dependabot.yml` travels with them; everything else is
plain-text push).

## Round-7 fix batch (23 Dec 2026, from AUDIT-2026-12-23-round7-*.md, local only)

Tracking race fixed at the root: the whole-day `set_tracking`
command is gone, replaced by `set_tracking_prayer {dateKey, prayer,
value}` (merges one prayer into the stored day inside
`cache_lock`, never touches `tracking_enabled`, refuses with
`tracking_disabled` when tracking was disabled from the other
window), `set_tracking_enabled {enabled}` and `reset_tracking {}`
as independent operations; 32 invoke commands = 32 Rust commands.
Two-window tests prove Fajr-from-widget + Dhuhr-from-settings
before any re-read both survive, and disable-during-mark never
re-enables. `payload_snapshot` refuses to stamp a superseded cache
with the newest generation (re-reads and identity-checks the
stored cache inside the lock, `None` = superseded, no broadcast);
`load_state` reads the location generation inside the snapshot
lock, as does `reschedule_bg_after_import_abort`. Settings rejects
an older-generation shell whole before any state/control write
(absent/equal accepted, save ack outside the rejection). Partial
import refreshes shell + location and notifies the widget; widget
tracking/autostart/tray changes during an import retry boundedly
on `import_in_progress` and fail visibly, never silently. Pin
identity is mandatory on every path (registered identity passed,
new windows captured/stamped before reparenting, identity
re-checked before style writes); `ensure_window_on_screen` skips
minimized/sentinel positions. macOS `icon.icns` generated locally
from the 512px source (no fake 1024 upscale), listed in
`bundle.icon`, and un-ignored in `.gitignore`. `npx --no-install`
everywhere in CI. Save-failure paths in `refetch_after_choice` /
`sync_location` schedule explicit retry (with generation rollback
where nothing applied); dedupe-marker write failure retries once
and then holds the in-flight claim for the session instead of
releasing it; the import-slot check moved inside
`update_settings_guarded` under `cache_lock` (system writes use an
explicit internal path). Capabilities split per window
(`widget.json`: drag/set-size/listen for main; `settings.json`:
listen only). CSP adds `frame-src 'none'; worker-src 'none'`.
CodeQL scheduled/manual and build dispatch runs are no longer
cancelled by concurrency. Publish re-checks `isDraft` before every
mutation (residual ms window documented in build.yml — GitHub has
no conditional mutation). Small items: known tomorrow Fajr counts
down/reminds on a polar/partial today (bounded to the coming
night so a broken day at noon still does not jump a full day);
held Enter/Space cannot confirm an import (minimum arm age +
key-repeat guard); adhan dropped while disabled releases its claim
for same-minute re-enable; widget tracking focus survives rebuild;
widget script-load error banner like Settings; dedupe maps prune
to yesterday+today; Guam/Saipan/Pago Pago auto method is ISNA by
coordinates and by city name in both mirrors; `shell_state` no
longer holds `cache_lock` during `is_enabled()` or clears a stale
autostart error inside the lock; partial Aladhan fetch with a
permanent error on one month still gets a bounded retry chain.
`set_asr_school`/`set_calc_method` already called
`mark_export_repaired` (audit item was stale there). Final
verification on this machine, literal: `npm run check`
**248/248 pass**; `cargo test --locked` **150/150 pass**;
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here. No download link before a clean round-8 re-audit
from scratch + green CI on all three platforms. Files needing
Ahmed's signed-in Chrome to upload:
`.github/workflows/build.yml`, `.github/workflows/codeql.yml`
(`.github/dependabot.yml` travels with them; everything else is
plain-text push, including the capabilities split — except the new
`icon.icns` binary, which must go up via Ahmed's Chrome or another
verified binary route so it is not corrupted).


## Round-8 fix batch (23 Dec 2026, local only, unpushed)

From `AUDIT-2026-12-23-round8-code.md` (+ frontend/rust/ci partials)
and the round-8 completeness report (its four docs items were fixed
by the main coordinator before this batch). Ahmed asleep, laptop
disconnected; no new decisions taken in his name. Fixed: widget
import-retry no longer carries a stale absolute value over a newer
change (per-field change guard cancels the retry); partial import
waits for both shell and location refreshes before enabling
controls, a failed `get_shell_state` stays visibly locked with
backoff retry and the partial message is written in the
post-import language; scale save never retries forever on
`import_in_progress` and never overwrites the imported scale;
a late geolocation callback checks backup/epoch and cannot
overwrite an imported location; `payload_snapshot` refuses to
stamp a superseded cache even when the newer choice has no
matching cache yet (caller generation checked inside
`cache_lock`). Medium: adhan disabled during a pending `play()`
returns on same-minute re-enable; autostart/tray/monitor/resize
side effects re-check the import slot inside their serialization
so they cannot land after post-apply; US-territory city search
(Guam, Northern Mariana Islands, American Samoa, Puerto Rico,
US Virgin Islands) works with Rust and JS mirrors in agreement
(ISNA 2, sovereign identity united states); the monitor clamp
shares the minimized/sentinel guard. Small, all of them:
shortcut dictionaries are null-prototype (`constructor`/
`__proto__` modifiers rejected), persistent error banner is
sticky, double autostart/tray clicks send opposite values,
suppression gates prune, focus/accessibility fixes and tracking
row follows font_scale, dead i18n keys removed (146 keys × 6,
parity kept), shell_state display race serialized, pin_hwnd
never restores onto a recycled handle and re-checks the WorkerW
class before SetParent, autostart/tray save failure is visible
and export-repair is marked only after success, retry-waiter
gate key recomputed at fire time, cache-merge pruning never
opens an internal gap, `parse_time_to_minutes` rejects `+`.
CI/security six: per-window custom-command ACL (AppManifest;
widget 16 commands, settings 23, contract-tested against actual
JS usage), `img-src 'none'`, collect rejects 0-byte assets and
publish re-verifies `sha256sum -c` plus exact asset set before
any `gh` call, test-gate gaps closed (bracket-notation secrets,
unquoted srcset/imagesrcset/ping, npm exec/pnpm dlx/yarn dlx/
bunx, wider capabilities×JS cross-check, recursive src syntax
check), SECURITY.md names the updater's GitHub connection,
rust-version comment corrected to MSRV floor and
`release-assets/` gitignored. Suspected manual dispatch on a
tag: sign/publish now require `event_name == 'push'` on a
`refs/tags/v*` ref, so a manual dispatch can only build unsigned
artifacts and never reaches the signing key or write token;
recovery is re-running the failed jobs of the tag-push run or
re-pushing the tag (documented in build.yml, no Ahmed decision
needed). Concurrency comment corrected to GitHub's real
pending-run semantics. Final verification on this machine,
literal: `npm run check` **283/283 pass**; `cargo test --locked`
**160/160 pass**; `cargo clippy --locked --all-targets --
-D warnings` clean; `cargo fmt --check` clean. `cfg(windows)`/
`cfg(macos)` did not compile here; ACL runtime behaviour and
pin_hwnd remain device/CI-verified only. No download link before
a clean round-9 re-audit from scratch + green CI on all three
platforms. Files needing Ahmed's signed-in Chrome to upload:
`.github/workflows/build.yml`, `.github/workflows/codeql.yml`
(`.github/dependabot.yml` travels with them), and the `icon.icns`
binary via Chrome or another verified binary route; everything
else is plain-text push.

## Round-9 fix batch (23 Dec 2026, local only, unpushed)

From `AUDIT-2026-12-23-round9-code.md` + its three partial reports
(completeness was clean). Important: an independent location-choice
counter (`location_choice_count`, bumped atomically inside the same
`cache_lock` section that applies a sync/offline choice or an import)
now gates the `sync_location` retry loop — a late retry for city A
can never re-claim a newer generation and stomp a newer choice B;
behaviour-tested A → B → late A, online and offline. Medium:
widget retry cancellation by the import's own shell is no longer
silent (`widgetChangeSuperseded` in the menu line, ×6);
`claim_adhan` returns a distinct verdict (`claimed`/`already`/
`disabled`) so an adhan re-enabled before the verdict arrives plays
inside its minute, while `already` never replays; the school/method
save-before-generation-claim gap is closed by cache-identity
verification in `payload_snapshot` (partial cache exempt from the
method check only, documented; the old test that pinned the wrong
behaviour now asserts refusal); `apply_import` uses
`update_settings_checked` and aborts on a changed fingerprint with
no write and no quarantine. Suspected startup clamp now shares the
minimized/sentinel guard before any `set_size`/`set_position`.
Small, all of them: geolocation drop on backup start is messaged,
backup focus restore never hijacks after navigation, volume/font
sliders are not stomped mid-drag, scale-save IO failure gives up
visibly after 8 attempts, widget tracking save failure has an error
line, stylesheet failure reaches the persistent banner (error
listener in `<head>` before the CSS link + post-load sheet check),
field-guard/in-flight maps prune, Wayland warning and the import
confirmation summary/buttons are in all six languages, tracking
mark at the 3660-day cap with imported future days is refused
explicitly (`tracking_record_full`, messaged ×6 in both windows)
instead of silently pruned, monitor names normalize identically for
display and storage, shortcut-registration error survives an aborted
import, fetch-gate ownership transfers to the retry waiter (no
duplicate fetch), the ACL contract test now parses
`generate_handler!` itself (plus an independent Node gate matching
handler = AppManifest = capabilities union, autogenerated
permissions checked and gitignored), import summary labels ×6,
fetch-gate key normalized. Suspected-device hardening done where
safe without a device: `reg.exe` queries time out (3s) and
unparseable/mojibake output reads as Unknown instead of a stale
target repaired every launch, `apply_widget_scale` is
minimized/sentinel-guarded, a dead registered settings window is
destroyed and rebuilt, and XDG_CONFIG_HOME autostart is read and
synced alongside the legacy path. CI gates: secret scans are
case-insensitive with mixed-case synthetics, sign clears
`release-assets/`/`dist/` before download/collect, `.gitignore`
covers `id_ed25519*`/`id_ecdsa*`, inline-handler scan catches
unquoted handlers. Five new i18n keys ×6 (151 keys, parity kept).
Final verification on this machine, literal: `npm run check`
**307/307 pass**; `cargo test --locked` **170/170 pass**;
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here; ACL runtime, WorkerW, window-state, XDG/reg behaviour
remain device/CI-verified only. No download link before a clean
round-10 re-audit from scratch + green CI on all three platforms.
Files needing Ahmed's signed-in Chrome to upload:
`.github/workflows/build.yml`, `.github/workflows/codeql.yml`
(`.github/dependabot.yml` travels with them), and the `icon.icns`
binary via Chrome or another verified binary route; everything
else is plain-text push.

## Round-10 fix batch (23 Dec 2026, local only, unpushed)

From AUDIT-2026-12-23-round10-code.md (6 medium + 16 small, no
critical/high; completeness clean). Three parallel file-ownership
batches (frontend JS, Rust lib.rs only, CI gates) + coordinator
review of contracts. Medium: widget failure messages are sticky
and visible on the widget face (`#widget-message`, hidden without
a failure; cleared by click, same-operation success, or a newer
failure — no timer, so never erased before being read, and
menu-open/refresh/broadcast/language change re-render instead of
wiping); settings location-choice counter is independent (only a
real location sync/import raises it, so Asr/method changes during
geolocation no longer drop the current-location fix with a false
cancellation message); a pre-import baseline shell no longer
cancels the import retry (baseline + optimistic record, and a
same-scale `save_settings` probe distinguishes a still-held import
slot from the applied import, which still wins — one documented
indistinguishable case cancels visibly with the sticky message,
never silently); retry counter check + generation claim are one
conditional claim inside `cache_lock`, and retry exhaustion
returns a distinct `retry_exhausted` code the frontend shows
(`syncRetryFailed` ×6, 152 keys) instead of silent `superseded`;
Linux XDG autostart copy removal is retried at every startup
while the preference is disabled (explicit OS opt-out
Hidden/X-GNOME-Autostart-enabled respected, failures recorded);
`apply_import` preserves volatile dedupe markers written during
the import. Small, all of them: late `play()` settlement cannot
stop a newer adhan (element-owner identity); settings section
messages follow language changes; context menu repositions when
it grows while open; `CmdOrCtrl` + explicit Ctrl/Super rejected
on both platforms; JS `parseBackup` mirrors Rust strictness
(array settings, shortcut >64); null longitude with a latitude
is a missing location, never Greenwich; unmarking a missing
tracking day inserts nothing; free-text `saved_location.name`
is never displayed (label derives from location identity);
monitor duplicate suffix has no double space; fetch hint
normalizes city identity; background confirm failure schedules
a real bounded retry; import-summary tracking line closes its
parenthesis ×6. CI gates closed: `app.security` keys forced to
exactly `['csp']` (plus exact key sets for top level/app/build/
plugins/windows), workflow files enumerated exactly
{build.yml, codeql.yml} with an exact `if`/`continue-on-error`
allowlist (15 `if` + 1 documented non-blocking npm audit) and an
independent `node --test` CI step in build.yml, inline-handler
scan catches quote/slash boundaries, `.gitignore` check sees
negation and trailing whitespace. Final verification on this
machine, literal: `npm run check` **332/332 pass**;
`cargo test --locked` **179/179 pass**;
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here; real-device behaviour (ACL runtime, WorkerW,
window-state, XDG session, Dock/geolocation/autoplay,
tray/Wayland, adhan in tray) and first CI/tag remain unverified.
No download link before a clean round-11 re-audit from scratch +
green CI on all three platforms. Files needing Ahmed's signed-in
Chrome to upload: `.github/workflows/build.yml` (edited again
this round: independent node --test step),
`.github/workflows/codeql.yml` (`.github/dependabot.yml` travels
with them), and the `icon.icns` binary via Chrome or another
verified binary route; everything else is plain-text push.

## Round-11 fix batch (23 Dec 2026, local only, unpushed)

From AUDIT-2026-12-23-round11-code.md (4 medium + smalls: 8
frontend, 6 Rust, 8 CI/contracts; no critical/high; completeness
clean). Four parallel file-ownership batches (widget JS, settings
JS + i18n, Rust, CI gates) + coordinator contract review. Medium:
sticky widget messages are a queue with precise sources (per
prayer, autostart/tray separate) so an unread failure is never
stomped or cleared by a sibling success, and the menu line shows
sticky + autostart/tray errors + update message together; a stale
import retry after a newer successful local click cancels silently
(no false superseded message) while a shell/import supersede stays
visible; a late `sync_location` result cannot stomp an imported
location in Settings (locationGen snapshot at sync start); autostart
entry reads are type/size-capped (64 KiB, regular files only) so a
planted FIFO or huge file cannot freeze startup. Small, all of
them: probe tri-state (IO failure is not a superseded lie) and the
coordinator contract fix — Rust exposes `import_applied_count` on
the shell payload, so a fast-cancelled import lets the pending
widget change land while an applied import still wins visibly;
settings section messages clear on a later same-section success;
export/import failure fallbacks are direction-honest
(`exportFailed`/`importFailed` ×6, 155 keys); Asr/method results
never clear an unread location message and import-dialog cancel no
longer invalidates location re-read/geolocation; raw Rust
`shortcut_error` is translated/sanitized and follows language;
generic widget toggle failure sticks; open menu re-clamps on
Ctrl+wheel shrink; face message is a real keyboard button and
activating it during the adhan stops the adhan first; JS
`parseBackup` shortcut cap is byte-measured like Rust. Rust smalls:
no `retry_exhausted` after the location actually applied; import
summary honestly says dedupe markers keep current values; unknown
`is_enabled` at startup is not treated as disabled; `Hidden` is
read from `[Desktop Entry]` only; relative/empty HOME is rejected
in autostart paths; fetch hint case-folds like the gate key. CI
gates closed: platform Tauri configs + nested capabilities/TOML
inventoried, workflow needs/run/triggers pinned (incl.
`needs: check`), test-file inventory pinned, bundle/updater
surface pinned, nested `.gitignore` + key patterns pinned, inline
script/style scanned, dependabot surface pinned. Independent
review then found 6 gaps, all fixed in-batch: autostart preflight
clears FIFO/symlink entries and refuses a relative HOME before the
plugin writes; the widget probe is conditional in Rust
(`expected_import_count` checked inside cache_lock with the write)
and the shell counter is read inside the snapshot lock; sync
errors after the choice applied are silent superseded, not false
failures; stale appliedOffline/ramadanReminderFailed messages
clear on the confirming success. Final
verification on this machine, literal: `npm run check` **384/384
pass**; `cargo test --locked` **186/186 pass**;
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here; real-device behaviour and first CI/tag remain
unverified. No download link before a clean round-12 re-audit from
scratch + green CI on all three platforms. Files needing Ahmed's
signed-in Chrome to upload: `.github/workflows/build.yml`,
`.github/workflows/codeql.yml` (`.github/dependabot.yml` travels
with them), and the `icon.icns` binary via Chrome or another
verified binary route; everything else is plain-text push.

## Round-12 fix batch (23 Dec 2026, local only, unpushed)

From AUDIT-2026-12-23-round12-code.md (2 important, 8 medium,
~43 small confirmed; Ahmed asleep, laptop off, no new decisions in
his name). Four parallel file-ownership batches (CI gates, frontend
JS, Rust core, desktop.rs), then coordinator contract fixes and
independent re-verification.

Important (CI gates): repo-root tool-steering surface inventoried
and pinned — no `.cargo/` anywhere (config.toml or extensionless
config), no rust-toolchain(.toml), no .npmrc or sibling
package-manager/version-manager files, no stray
package.json/Cargo.toml/Cargo.lock, no hidden path segments outside
.gitignore/.github; package.json surface pinned literally (scripts
exactly check/tauri/test, so no precheck/postcheck); Cargo.toml
pinned literally (no [patch], tauri features exactly
tray-icon+macos-private-api, [profile.release] only). Every
workflow step in build.yml/codeql.yml pinned literally including
`with:` inputs and `run:` commands for build/sign/publish/codeql
(no foreign checkout in sign, no silent `upload: never`).

Medium: probe hole closed from both faces — frontend keeps
`suspect` through `importing` and re-probes until free/applied
(applied import with the baseline value no longer stomped, no false
superseded when the import equals the intent), and
`expected_import_count` is now a required u64 in Rust for the scale
probe, tracking/autostart/tray, and alert/feature section saves,
compared atomically inside cache_lock at write time; both windows
always send the count captured at click/save start (refreshing
first if unknown, never writing blind), so a section save that
waited on the notification-permission prompt is refused superseded
if an import completed meanwhile. Partial polar local day no
longer beats a complete same-identity cache day (per-date merge,
local tomorrow Fajr kept). CI gates: test-disable equivalents
banned inside test files (skip/todo/only, #[ignore], assertion
floors), inline-HTML gate uses a browser-accurate comment stripper
(`<!-->`, `--!>` no longer hide markup), Tauri surface gate covers
tauri*.conf.json5 (banned), Info.plist content pinned, stray
entitlements/other plists banned.

Smalls: frontend sticky-message queues per section, debounced
saves remember every changed section, success clearing scoped to
the operation, renderMonitors order-guarded and not refetched per
shell, sync message cleared on import apply, context menu re-clamps
on external scale, shortcut_error parser widened and
autostart/tray errors translated ×6 with bidi isolation (160 i18n
keys ×6), export during pending sync/geolocation refused visibly,
geolocation epoch raised only on import confirm and restored on
every no-import path, face message stops a queued adhan, Ramadan
coral follows the countdown target, update install button stays
disabled after install timeout, offset limit disables its button,
explicit null in normalizeSettings decides. Rust: CacheFailed no
longer reports failure after the location applied, autostart
preflight preserves intentional symlinks, Exec/Hidden parsed per
spec from [Desktop Entry], HOME must be absolute in every autostart
query, export never writes null as success and refuses
FIFO/device/dir targets, atomic writes follow symlink chains
instead of breaking them, future-dated planted quarantines cannot
evict real ones, wrong-typed present values parse to the safe side
in Rust and the JS mirror ("autostart":"false" is false, wrong-typed
shortcut is disabled, wrong-typed volume is 0), update notification
only for a newer semver, prayer dedupe stamped with place+timezone
identity, errors bounded/sanitized, settings window opens via owner
claim + spawn_blocking (no lock held while building/sleeping),
monitor fallback names translated ur/id/tr/fr with six-language
matching, Aladhan cooldown per location, polar longitude tolerance
scales with 1/cos(lat), pre-epoch clock cannot block a valid cache,
coordinate hint tolerates GPS jitter, import/export FIFO swap uses
the capped non-blocking read, update notes capped at 8192 chars and
download aborted past 512MiB. Desktop: watchdog spawn failure
reschedules with capped backoff, panic inside the loop restarts it
in-thread, on_dead retries bounded, deferred worker restarts
unbounded with backoff, non-panicking log lines. Coordinator
contract fixes: move_to_monitor refuses/unminimizes instead of
moving from the minimized sentinel (import keeps its monitor pin on
that refusal), quit excludes POSITION from the saved window state
while minimized/sentinel, prevent_exit session-end limit documented
from locked tao source, test harnesses updated to the
expectedImportCount contract and the four stale expectations to the
new explicit behaviours. CI smalls: FUNDING.yml/CODEOWNERS/pubkey/
timeout-minutes/retention-days pinned, .gitignore key-name patterns
widened, backup-direction message gate in all six languages,
release-assets set modelled exactly, dependabot gate
order-insensitive, fixtures pinned by sha256+size.

Known residual, documented not fixed: the window-state plugin's own
RunEvent::Exit save includes POSITION, so a sentinel position with
is_minimized=false followed by quit in the same instant could
rewrite the sentinel after our excluding save; closing it means
changing the plugin builder flags and the Cmd+Q position contract —
left for Ahmed/coordinator decision. Aladhan city-identity
verification remains the known documented limit (no local
gazetteer). Autostart preflight/plugin TOCTOU narrowed and
documented (no fd-passing API).

Final verification on this machine, literal, by the coordinator:
`npm run check` **441/441 pass, 0 skipped**; `cargo test --locked`
**201/201 pass, 0 ignored**; `cargo clippy --locked --all-targets
-- -D warnings` clean; `cargo fmt --check` clean.
`cfg(windows)`/`cfg(macos)` did not compile here (no MSVC/Xcode);
real-device behaviour and first CI/tag remain unverified. No
download link before a clean round-13 re-audit from scratch + green
CI on all three platforms. Files needing Ahmed's signed-in Chrome
to upload: `.github/workflows/build.yml`,
`.github/workflows/codeql.yml` (`.github/dependabot.yml` travels
with them), and the `icon.icns` binary via Chrome or another
verified binary route; everything else is plain-text push. No
workflow file was changed in this round (gates are test-side), but
the locally edited workflows from earlier rounds still await his
Chrome.

## Round-13 fix batch (23 Dec 2026, local only, unpushed)

Four parallel file-ownership batches (widget/logic JS, settings
JS, Rust, CI gates) + coordinator review. Ahmed asleep, laptop
disconnected; no new decisions in his name. The window-state
residual stays an accepted documented limit awaiting his
decision (round-13 audit verdict: does not alone block a
download); not touched.

- **Important (CI gate)**: `package-lock.json` is now gated —
  every `resolved` must be exactly the canonical
  `registry.npmjs.org` tarball URL for that package/version,
  `integrity` must be a well-formed sha512 (value NOT pinned, so
  dependabot updates pass), package set/versions consistent with
  `package.json` (semver ranges checked, platform package version
  equals its parent, no unreachable/extra/missing packages, no
  install scripts). Mutation tests incl. an attacker `resolved`
  with matching integrity (fails) and a simulated dependabot bump
  (passes).
- **Widget/logic**: a partial polar day alone (no cache) no
  longer collapses to Fajr — every known event serves countdown,
  adhan, reminder and Ramadan (known iftar is never skipped for
  tomorrow's suhoor; Tromsø 2026-01-15 tested with the real
  calc), unknown events dash, nothing invented; cache merge is
  per-event. The 1s tick starts immediately, not after the first
  `load_state` settles (reminder/adhan stay gated on loaded
  state). Probe race: guard re-checked after the wait and after
  re-read; "satisfied" is never claimed when the re-read failed.
  Unknown import counter is captured at click/resize and never
  adopted after a refresh (widget + settings + scale paths; the
  next click writes with the known counter). Cache identity
  includes timezone/method/school/rule even at equal coordinates.
  A skipped DST hour lands on the transition instant. Widget a11y:
  `aria-pressed` on tracking/context toggles, focusable/
  keyboard-dismissible error banner, grip is a focusable slider
  with arrow-key resize. Streak loop bounded; an empty timezone
  alone no longer makes a place falsely "known".
- **Settings**: armed import summary is removed from the message
  queue wherever it sits; deferred geolocation past the backup
  wait cancels with an honest message instead of silently
  dropping; broadcast echo no longer forces `list_monitors` on
  every save; a manual update check during a pending install no
  longer clears the install lock (only an up-to-date verdict
  settles it); alias priority in `normalizeSettings` is
  highest-level-wins; offset buttons name the prayer in
  `aria-label`; backup waits at most 30s for pending saves then
  aborts visibly; `refreshShell` is single-flight.
- **Rust**: a shortcut containing control/bidi characters is
  refused explicitly (`invalid_shortcut`, `shortcut_error`
  recorded) instead of being accepted then silently disabled;
  per-location cooldown now reaches retry scheduling (the
  cross-location hint is deleted); import clears the monitor pin
  only on `monitor_not_found`, never on a transient error;
  update-version comparison handles huge numeric cores without
  u64 parsing. Suspects strengthened: non-panicking log in
  `refuse_pin_locked`, stable dedupe identity (case-folded,
  coordinates rounded to 3 decimals — a scoped marker from an
  older build may re-fire once on upgrade day),
  `fresh_payload_snapshot` checks method, all remaining
  user-facing error text bounded. Commands without
  `expected_import_count` (`set_ui_settings`/`set_asr_school`/
  `set_calc_method`/`set_monitor`): contract unchanged — no
  evidence a stale invoke can land after an applied import from
  the current JS contract; revisit if a path appears.
- **CI gates**: `src-tauri/permissions/**` inventoried (no
  permission redefinition outside `autogenerated/`, case variants
  caught); assertion floors regenerated for every test file
  including round12-ci/round12-js themselves, a file without a
  floor fails, tautological asserts are banned and uncounted;
  test-disable equivalents caught (`test['skip']`, aliases,
  `{['skip']: true}`, planted allowed-form in a comment, Rust
  `#[cfg( any() )]`, `#[cfg(feature = "never")]` on tests);
  HTML comment stripper understands attributes/RAWTEXT/RCDATA;
  CodeQL strategy + analyze permissions pinned; `tauri.conf.json`
  values pinned by test (identifier/productName/macOSPrivateApi/
  withGlobalTauri/window object); offline network scan sees
  spaced/bracketed `fetch`/`eval`; steering-file inventory is
  case-insensitive; `.gitignore` matcher understands character
  classes. No workflow file changed this round.
- Coordinator contract fixes: five stale expectations updated to
  the new explicit behaviours (partial-day rows, unknown-counter
  no-write) without weakening their intent; grip keyboard
  alternative added (settings batch flagged it as widget-owned).

Final verification on this machine, literal, by the coordinator:
`npm run check` **476/476 pass, 0 skipped**; `cargo test
--locked` **208/208 pass, 0 ignored**; `cargo clippy --locked
--all-targets -- -D warnings` clean; `cargo fmt --check` clean.
`cfg(windows)`/`cfg(macos)` did not compile here (no
MSVC/Xcode); real-device behaviour and first CI/tag remain
unverified. No download link before a clean round-14 re-audit
from scratch + green CI on all three platforms. Files needing
Ahmed's signed-in Chrome to upload (unchanged this round, still
awaiting his laptop): `.github/workflows/build.yml`,
`.github/workflows/codeql.yml` (`.github/dependabot.yml` travels
with them), and the `icon.icns` binary via Chrome or another
verified binary route; everything else is plain-text push.


## Round-14 fix batch (23 Dec 2026, local only, unpushed)

From AUDIT-2026-12-23-round14-code.md (completeness clean;
window-state limit untouched, Ahmed's pending decision).
Important: package-lock gate pins the exact package set
(@tauri-apps/cli + its 11 platform packages), CLI `bin`
exactly `{tauri: "tauri.js"}`, no `bin`/`dependencies`
elsewhere, optionalDependencies exactly the 11 platform
names at the CLI version, per-platform os/cpu/libc, CLI
version floor 2.13.1 — the evil-package signer-shadow
mutation fails; first `load_state` hang times out (10s),
flips `stateLoaded` like the failure path, and hourly
refresh / 6h update check / first shell+update start
independently of `ready`, so adhan/reminder never stay
gated. Medium: Ramadan tomorrow phases gated on today's
Maghrib known and a known suhoor counts down even when
`computeState` is null; `refreshState` returns the honest
`applyLoadResult` verdict; import probe serialises scale
saves so a resize during the probe writes last; afternoon
Fajr anchored relative to the next known event (JS +
Rust cache mirror), no fixed noon rule;
`src-tauri/permissions`/`capabilities` symlinks rejected
(lstat walkers + `git ls-files` mode 120000 in CI);
test-disable equivalents closed (`target_os="never"` and
any unknown cfg predicate, per-file `#[test]` floors,
JS `.skip/.todo/.only` any receiver, computed keys,
Reflect, mutated options, node:test alias root-closed).
Small/suspect: settings banner keyboard-dismissable with
focus hand-off, grip `aria-valuenow` synced in
`applyScale`, second location re-ask updates
known/label both ways, widget+settings `refreshShell`
in-flight merge with timeout, `hijri_adjust` in cache
identity, late-starting adhan silenced, retry waiter
threads chunk-sleep ≤5s and exit on replacement (cap
bounds live threads), Windows pin `eprintln!` →
`log_line`, Windows timezone reg derivation cached
(OnceLock) and payload built outside `cache_lock`,
`Ctrl+Alt+Backspace` rejected in Rust + JS mirror,
concurrency/job names pinned as parsed objects, assertion
floors at 90% with dead-code/tautology exclusion, tracked
build outputs rejected via `git ls-files`, HTML/offline
evasions (base/srcdoc/entities/computed fetch) caught,
npm-audit non-blocking expiry marker 2027-01-15 gated,
Cargo.lock gate (crates.io sources + checksums + direct
version floors), signer fixture step in check (throwaway
key, real locked CLI sign+verify; first CI is its verdict).

Final verification on this machine, literal, by the
coordinator: `npm run check` **509/509 pass, 0 skipped**;
`cargo test --locked` **210/210 pass, 0 ignored**;
`cargo clippy --locked --all-targets -- -D warnings`
clean; `cargo fmt --check` clean. `cfg(windows)`/
`cfg(macos)` did not compile here (no MSVC/Xcode);
real-device behaviour and first CI/tag remain unverified.
No download link before a clean round-15 re-audit from
scratch + green CI on all three platforms. Files needing
Ahmed's signed-in Chrome to upload (build.yml changed this
round — signer fixture + audit expiry marker; still
awaiting his laptop): `.github/workflows/build.yml`,
`.github/workflows/codeql.yml` (`.github/dependabot.yml`
travels with them), and the `icon.icns` binary via Chrome
or another verified binary route; everything else is
plain-text push.

## Round-15 fix batch (23 Dec 2026, from AUDIT-2026-12-23-round15-code.md, local only)

Ahmed asleep, laptop disconnected; no new decisions in his name.
Window-state limit untouched (his pending decision, does not block
download alone). Fixed, in four non-overlapping batches +
coordinator review: (important) `load_state` timeout no longer
fires adhan/reminder on Benha defaults or burns the real prayer's
dedupe — a separate `locationKnown` gate in `src/app.js` opens
only on an applied successful `load_state` or a real location
(label/coordinates, never a bare timezone) via shell/times-updated,
while the timeout still frees intervals/update-check/scale;
tomorrow's iftar gated on tomorrow's Fajr being known (mirror of
the suhoor gate); import-probe timeout no longer releases the
scale-save sequence before the Rust invoke actually settles;
settings location re-read abandonment (15 s, late replies ignored,
partial-import `Promise.all` bounded); CI-impossible `cfg(test)`
rejected against real CI environments with panic/pointer/endian
modelled; JS disable-equivalents closed (unicode/hex escapes
decoded before scanning, computed-key/`JSON.parse`/`fromCharCode`/
`defineProperty` skip forms, `assert.*` assignment and
`process.exit` banned in tests/); Cargo.lock floors for all 514
packages (481 names, count+slot checked, new/missing/downgraded
package fails) and strict lockfile shape (no `[patch]`, no stray
content); tracker gate case-insensitive; assertion floors exclude
dead code (constant branches, short-circuit right sides, code
after unconditional jumps, helpers reachable only from dead code);
offline evasions via escapes/computed keys caught in both scans;
widget error banner keyboard-dismiss calls `hide()` itself so a
language change cannot resurrect it; partial-day anchoring without
a daytime anchor uses the nearest known event (lone Maghrib/Fajr
examples from the audit); scale "satisfied" requires the scale to
have actually applied; hung widget update-check times out at 30 s
and ignores the late reply; replaced bg-retry waiter's exit hands
the fetch gate deadline to its successor instead of releasing it;
update-monitor handoff uses `spawn_blocking`, restores pending
before any write, writes ignoring errors; Windows timezone cache
remembers failure for 60 s only, success for process life; 32-waiter
cap is a live-thread counter. One existing round-14 widget test
expectation was corrected to the round-15 contract (no adhan after
timeout before a successful load) without dropping assertions.
Documented gate limits remain in the test sources (no dataflow
analysis; renamed-global offline access out of scan scope, CSP is
the runtime wall).

Final verification on this machine, literal, by the coordinator:
`npm run check` **523/523 pass, 0 skipped**;
`cargo test --locked` **211/211 pass, 0 ignored**;
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here (no MSVC/Xcode); real-device behaviour and first
CI/tag remain unverified. No download link before a clean
round-16 re-audit from scratch + green CI on all three platforms.
Files needing Ahmed's signed-in Chrome to upload (unchanged this
round — no workflow files touched; still awaiting his laptop):
`.github/workflows/build.yml`, `.github/workflows/codeql.yml`
(`.github/dependabot.yml` travels with them), and the `icon.icns`
binary via Chrome or another verified binary route; everything
else is plain-text push.

## Round-16 fix batch (23 Dec 2026, local only, unpushed)

From `AUDIT-2026-12-23-round16-code.md` (+ js/rust/ci partials;
completeness clean; window-state limit untouched — Ahmed's pending
decision). Four parallel non-overlapping batches + coordinator
review/contract-gap fixes.

Fixed: stale-generation bg-retry waiter can no longer overwrite a
newer generation's slot (`claim_bg_retry_wait_in` refuses
existing >= generation; non-current generation never schedules;
refusal releases its adopted gate token at zero delay with owner
check — no orphan gate reservation; successor detection is any
different generation); dangerous-shortcut mirror completed
(Ctrl+Super+Tab family dangerous in Rust as in JS, 16-modifier
enumeration test); all 30 production `eprintln!` in lib.rs became
error-ignoring `log_line!` writes (broken stderr cannot panic
setup/recreate/notify before the next step). Disable-gate family
closed by mutation tests: impossible cfg over renamed/wrapped
test modules judged by containment not name (incl. `not(test)`,
`not(debug_assertions)`, `panic="abort"`, `cfg_attr(…, cfg(…))`,
inner `#![cfg]`); identity escapes + line continuation decoded;
`get skip()/todo()` and method shorthand; fake `assert` (import
form pinned, any other assert declaration banned); indirect
assert neutralisation (transitive aliases, `(assert).ok`,
`[assert][0].ok`, require chains); `process.exit/kill/abort`
via alias/destructuring/require; `eval`/`Function` banned in
tests/ and `node:vm` pinned to the reviewed files/forms only;
computed-parenthesised/template keys, destructuring bindings,
Buffer.from/fromCharCode-alias decoders, `__defineGetter__`.
Documented limit unchanged (join/atob/decodeURIComponent/
parameter/Proxy/`timeout: 1` controls stay green). Offline scans:
identity escapes and comment-gap call forms (`import/*x*/(`,
`Worker /*x*/ (`, …) caught in both scans; eval/Function aliases
caught; new innerHTML sink gate over all of src/ (innerHTML/
outerHTML/insertAdjacentHTML/document.write/DOMParser incl.
bracket/escape/concat/template forms; comments and plain prose
labels spared). Widget: never-settling import probe no longer
defers size saves forever (bounded deferral, current size saved,
late successful probe write re-saved over); settings update-check
has the widget's 30 s JS timeout with late replies ignored;
known-location gate opens only on a valid coordinate pair or the
applied load_state path (label/half-coordinates/timezone alone no
longer open it). New `tests/round16-contracts.test.js` pins
invoke sets per window incl. shared scripts (widget 16/settings
23, exact call-site counts, = capabilities = generate_handler 32),
bans invoke aliases/`invoke(command2)`/unreviewed variable forms,
and pins Rust emit = JS listen event sets with counts.
Coordinator: registered the new test file in round11 inventory
(+ ASSERT_FLOORS/vm list in round12 by its batch) and made both
YAML subset parsers reject folded block scalars (`>`/`>-`/`>+`)
fail-closed (real folding differs from the subset parser; no
workflow uses it) with a synthetic test.

Final verification on this machine, literal, by the coordinator:
`npm run check` **534/534 pass, 0 skipped**;
`cargo test --locked` **212/212 pass, 0 ignored**;
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here (no MSVC/Xcode); real-device behaviour and first
CI/tag remain unverified. No download link before a clean
round-17 re-audit from scratch + green CI on all three platforms.
Files needing Ahmed's signed-in Chrome to upload (unchanged this
round — no workflow files touched; still awaiting his laptop):
`.github/workflows/build.yml`, `.github/workflows/codeql.yml`
(`.github/dependabot.yml` travels with them), and the `icon.icns`
binary via Chrome or another verified binary route; everything
else is plain-text push.

## Round-17 fix batch (23 Dec 2026, local only, unpushed)

From `AUDIT-2026-12-23-round17-code.md` (+ js/rust/ci partials;
completeness clean; window-state limit untouched — Ahmed's pending
decision). Three parallel non-overlapping batches + coordinator
review (inserted the probe reverse-settlement behaviour test into
round16-contracts, where the widget harness lives).

Fixed, all in test gates except the probe suspect: evaluator
equivalents closed (`.constructor`/`['constructor']`/destructured/
bound-key forms banned in tests/; template-key check generalised
from skip/todo/only to eval/Function/constructor/exit/kill/abort/
decoders/mock; reviewed vm contexts may not receive host-dangerous
identifiers — test/assert/process/require/module/exports/global/
Buffer/__dirname/__filename/vm, their aliases or containers —
while legitimate DOM sandboxes pass; require arguments read as
composed literals in every module pin, non-literal require banned);
assert/process neutralisation closed (literal containers tracked
to a fixed point — object/array/destructured/nested/spread/getter/
planted member/extraction — for both assert and process, composed
require, template keys for exit/kill/abort/exitCode, `.mock`
banned in tests/); template-key splitting is nesting/string/
comment/regex aware inside `${…}` (the `sk${'}'…}ip` form and its
nested/comment/regex siblings caught; same cut fixed in
literalBodies/stripJsNonCode); `#[cfg(…)] mod <name>;` where
`<name>.rs` is in RUST_TEST_FLOORS with >0 tests is now judged as
a test site (legit `cfg(windows)`/`cfg(test)`/zero-floor controls
pass). Contracts gate: template `${…}` scanned as code, unicode-
escape identifiers banned in loaded files, computed bracket access
on tauri/window/__TAURI__/globalThis flagged at any key and
contract-name keys flagged on any receiver, script tags read with
any extra attributes and unreadable script tags rejected;
Rust emit analysis allows whitespace around the dot, counts
emit_filter by first arg and emit_to by second, flags bare
emit-family words, and reads every `src-tauri/src/*.rs` (file list
pinned). Offline/innerHTML gates: bare aliases of fetch/Worker/
importScripts/atob/btoa caught (prose controls green), computed
names caught on any receiver incl. Worker/SharedWorker/atob and
bound keys, `.constructor` banned in src/, Reflect key methods
with sink keys caught, any sink placeholder inside brackets
caught regardless of surrounding expression, and setHTML/
createContextualFragment/parseHTMLUnsafe added to the sink list.
Probe suspect: a probe landing with a different size while an
issued resize save is still unsettled now records a flag; that
save's success re-saves the current size exactly once (reverse
settlement order covered by a behaviour test; pending-but-unissued
saves still need no flag, so no extra save in the normal order).
Documented limit unchanged (join/atob/decodeURIComponent/
parameter/Proxy/`timeout: 1`; deeper dataflow — Object.assign/
defineProperty container planting, ternary/method-returned
containers, vm host via factory closure, renamed Reflect/document
— noted for round 18, not counted new).

Final verification on this machine, literal, by the coordinator:
`npm run check` **539/539 pass, 0 skipped**;
`cargo test --locked` **212/212 pass, 0 ignored** (link needs the
runtime-library symlink dir on LIBRARY_PATH on this VM);
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here (no MSVC/Xcode); real-device behaviour and first
CI/tag remain unverified. No download link before a clean
round-18 re-audit from scratch + green CI on all three platforms.
Files needing Ahmed's signed-in Chrome to upload (unchanged this
round — no workflow files touched; still awaiting his laptop):
`.github/workflows/build.yml`, `.github/workflows/codeql.yml`
(`.github/dependabot.yml` travels with them), and the `icon.icns`
binary via Chrome or another verified binary route; everything
else is plain-text push.

## Round-18 fix batch (23 Dec 2026, local only, unpushed)

From AUDIT-2026-12-23-round18-code.md (completeness clean;
documented dataflow limits accepted, not fixed; window-state
limit still Ahmed's pending decision, untouched). One medium +
four test-gate minors, all fixed with regression/mutation tests:

- **Windows startup panic (medium)**: `windows_command_target`
  searched `.exe` in `command.to_lowercase()` then sliced the
  original at the transformed index; İ/K change byte lengths, so
  an unquoted Run value with such a path panicked inside setup on
  every launch. Now an ASCII case-insensitive search on the
  original bytes (`windows(4).eq_ignore_ascii_case(b".exe")`).
  Adjacent `startup_approved_disabled` hex slicing moved to
  `as_bytes().chunks(2)` so non-ASCII values cannot panic.
  Pure tests: İ and K unquoted paths, non-ASCII hex values.
- **scriptNames gate**: naive comment-strip regex replaced by the
  aware `stripHtmlComments` (abrupt closings `<!-->`, `<!--->`,
  `--!>`, `<!--` inside an attribute) with fail-closed `problems`;
  mutation tests for all four forms. The helper now exists in
  three test files (offline, round12-ci, round16-contracts) and
  must stay in sync.
- **innerHTML gate**: `Reflect['se'+'t'](el,'innerHTML',x)` and
  its template form are caught by joining bracket literal bodies
  for the method as already done for the sink key;
  `Object.defineProperty` stays uncaught (not a sink).
- **cfg-over-external-mod gate**: `#[path = "cache.rs"] mod c;`
  resolves by basename-without-`.rs` for the floor judgement and
  `mod r#cache;` is accepted as `cache`; two mutation tests plus
  legitimate controls (no-cfg `#[path]`, floor-0 target,
  `cfg(windows)`).
- **emit contract gate**: `rustSourceFiles` recurses every
  `*.rs` under `src-tauri/src/` (subdirectories at any depth);
  subdirectory mutation test. Current pinned file list unchanged.

Final verification on this machine, literal, by the coordinator:
`npm run check` **542/542 pass, 0 skipped**;
`cargo test --locked` **212/212 pass, 0 ignored**;
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here (no MSVC/Xcode); real-device behaviour and first
CI/tag remain unverified. No download link before a clean
round-19 re-audit from scratch + green CI on all three platforms.
Files needing Ahmed's signed-in Chrome to upload (unchanged this
round — no workflow files touched; still awaiting his laptop):
`.github/workflows/build.yml`, `.github/workflows/codeql.yml`
(`.github/dependabot.yml` travels with them), and the `icon.icns`
binary via Chrome or another verified binary route; everything
else is plain-text push.

## Round-19 fix batch (23 Dec 2026, local only, unpushed)

From AUDIT-2026-12-23-round19-code.md (completeness clean;
documented dataflow limits accepted, not fixed; window-state
limit still Ahmed's pending decision, untouched). No critical /
important / medium and no functional product error; three
confirmed minor families in test gates, all fixed with
mutation tests and green controls:

- **RCDATA in foreign content**: `stripHtmlComments` blanked
  `title/textarea/xmp/iframe/noembed/noframes` wherever they
  appeared, but inside SVG/MathML their children parse as
  elements and an SVG `<script href>` loads, so
  `<svg><title><script href="evil.js">` was hidden from every
  gate reading the stripped text. Now a foreign-content stack
  (`svg`/`math` roots; self-closing `<svg/>` opens nothing; a
  mismatched `</math>` inside `<svg>` pops nothing) gates the
  blanking: RCDATA and `<plaintext>` are blanked only outside
  foreign content, and inside it their children stay scanned.
  The helper's three copies (offline, round12-ci,
  round16-contracts) were re-synced byte-identical by the
  coordinator (the offline copy's first depth-counter form,
  which a mismatched end tag could drain, was replaced by the
  stack form, with mismatched-close mutations added there).
  HTML integration points (`foreignObject`, `desc`/`title`,
  MathML text points, `annotation-xml`) and breakout elements
  are not modelled: real HTML RCDATA nested there is scanned
  as markup and can only false-positive (fail closed), never
  hide a script. Legitimate svg icons with a `<title>` label
  pass.
- **Reflect sink spellings** (`tests/offline.test.js`): the
  innerHTML gate's Reflect pattern required `(` right after
  the method and a bracket key without inner parentheses, so
  `Reflect.set?.(…)`, `Reflect?.set?.(…)`, `(Reflect.set)(…)`,
  `(Reflect)['se'+'t'](…)`, `.call/.apply/.bind` chains, and
  method keys built by parenthesised/template/concat/trim/
  slice/String placeholders all passed while writing
  `innerHTML`. Replaced by a small suffix parser over every
  `Reflect` in placeholder code: grouping parentheses (a real
  argument list such as `foo(Reflect.set)(…)` stays the
  documented dataflow limit), `?.` before member and call,
  `.call/.apply/.bind` chains with `thisArg` skipped, apply's
  literal array read, bind presets accumulated, and any
  placeholder bodies inside the method brackets joining to a
  key method counting as that method. `Reflect.set(el,
  'textContent', x)` and safe-key neighbours stay green.
- **Optional-call / `.call` network+decoder names**
  (`tests/offline.test.js`): `(?:\?\.)?` before the call
  parenthesis generalised from `fetch`/`eval` to
  `Worker`/`importScripts`/`atob`/`btoa`/`Function`, and
  `.call/.apply/.bind` (dot, `?.`, and bracket forms) after
  the seven bare names is now caught; prose, labels, `typeof`
  and lookalikes (`myfetch.call`, `Math.max.apply`) stay green.

Final verification on this machine, literal, by the coordinator:
`npm run check` **547/547 pass, 0 skipped** (was 542; +5 tests);
`cargo test --locked` **212/212 pass, 0 ignored**;
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here (no MSVC/Xcode); real-device behaviour and first
CI/tag remain unverified. No download link before a clean
round-20 re-audit from scratch + green CI on all three platforms.
Files needing Ahmed's signed-in Chrome to upload (unchanged this
round — no workflow files touched; still awaiting his laptop):
`.github/workflows/build.yml`, `.github/workflows/codeql.yml`
(`.github/dependabot.yml` travels with them), and the `icon.icns`
binary via Chrome or another verified binary route; everything
else is plain-text push.

## Round-20 fix batch (23 Dec 2026, local only, unpushed)

From AUDIT-2026-12-23-round20-code.md (completeness clean;
documented dataflow limits and the window-state residual
untouched). Two important CI findings, two medium test-disable
families, eleven simple families — all fixed in five
non-overlapping batches, then coordinator-reviewed with the full
verification below. No push/commit, no download link before a
clean round-21 re-audit from scratch + green CI on all three
platforms.

- **npm-shrinkwrap.json signer swap (important, CI)**:
  `TOOLING_RULES` now bans `/(^|\/)npm-shrinkwrap\.json$/i`
  (root + case variants as synthetic gate cases), so the
  lockfile npm reads first can no longer replace the reviewed
  package-lock graph and put an evil `tauri` bin beside the
  signing key.
- **Python stdlib shadow in sign job (important, CI)**: the
  Generate latest.json step is `python3 -I -` (isolated mode,
  cwd off `sys.path`; literal pin in round12-ci updated in the
  same change), and root `*.py` is banned in `TOOLING_RULES`
  as a second defence (`tools/helper.py` in a subdir stays
  green — not on the step's path). Verified in /tmp: planted
  `json.py` no longer shadows stdlib under `-I`.
- **JS test-disable neighbours (medium)**: `process?.exit/kill/
  abort` (direct, alias, container, extraction, `exitCode`),
  `Object['assign']`/`Object?.assign`/`Object['defineProperty']`/
  `Object?.defineProperty` (+ `defineProperties`, bound-key form),
  and `require?.(` (banned outright; no legitimate use) all
  caught with mutations; `process?.env`, legitimate
  `Object.assign({},…)` and prose stay green.
- **Rust cfg neighbours + assert macro (medium)**: `path=…`
  inside `cfg_attr(…)` read recursively, Rust string escapes
  (`\u{…}`, `\x..`, …) decoded before the basename, applied
  `cfg_attr` unfolded recursively with accumulated effective
  conditions, `include!("<floored>.rs")` inside/under a cfg'd
  item judged as a test position (non-`.rs` and floor-0
  includes keep their documented verdict), and
  `macro_rules! assert/assert_eq/assert_ne` banned in scanned
  Rust (`log_line` passes). All literal report mutations
  caught; `cfg(windows) mod cache;` and friends stay green.
- **Script href / Reflect.get / compound call key / second
  Reflect chain / (k)/(m)/window-Reflect / command
  reassignment (simple, gates)**: `scriptNames` rejects any
  `href`/`xlink:href` on `<script>` (quoted/unquoted/valueless,
  any case, svg/title or not); offline reference scan reads
  unquoted values; `Reflect.get` (and descriptor forms,
  incl. `Object.getOwnPropertyDescriptor`) with a literal/
  compound network, decoder, or bridge key is caught in
  offline and contracts; `.call/.apply/.bind` by compound
  bracket key after a bare name is caught regardless of the
  preceding character; the Reflect sink parser follows a
  second call/apply/bind chain; `(k)`/`(m)` grouping and
  `window['Reflect']` starts are caught; and the `command`
  word/assignment counts in both main files are pinned so a
  reassignment before the variable invoke site fails.
  `textContent`, safe keys, legitimate svg icons and the
  shipped pages stay green. Renamed-Reflect/alias forms remain
  the documented dataflow limit.
- **F01–F09 shortcut parity (simple, product)**:
  `canonicalKey` normalises F01–F09 to f1–f9, so
  `normalizeShortcutText` sends `F1` (accepted by
  global-hotkey) and F1/F01 duplicates are detected. Side
  effect, intended: `Ctrl+Alt+F01` is now `dangerous` like
  `Ctrl+Alt+F1` (it previously escaped the TTY-switch rule);
  F0/F00/F25+ stay `unknownkey`.
- **Benha cache guard whitespace (simple, product)**: the
  guard compares `cache.location.normalized()`, so `" Benha "`
  / NBSP forms can no longer skip the ±0.5° coordinate check
  while `label()` shows «بنها، مصر». The lighter import-side
  twin was fixed too: envelope location normalised once at
  extraction (validation still on the raw form first) and
  `import_provisional_saved` compares normalised identities.
  Regression tests cover far/near coordinates and the
  provisional path.
- **run_command_timeout stdout drain (simple, product)**: a
  reader thread drains stdout during the `try_wait` poll,
  retaining at most 1 MiB (`RUN_COMMAND_STDOUT_CAP`) and
  discarding beyond, so a huge planted Run value can no
  longer freeze `reg.exe query` until the timeout. Timeout/
  kill/`None` semantics preserved (no reader join on timeout,
  so an inherited pipe cannot extend the hard deadline).
  Unix test prints 2 MiB and returns the capped 1 MiB before
  the deadline; the function itself has no cfg, so the same
  path runs on Windows (CI/device verdict as usual).
- **clippy/rustfmt root files + YAML `|+` (simple, CI)**:
  `/(^|\/)\.?clippy\.toml$/i` and the rustfmt twin banned with
  root/case synthetics; both YAML subset parsers (round11 +
  round12) reject `|+` fail-closed like the folded forms,
  while numerically equivalent scalars (014/30.0/05) stay
  accepted (no meaning difference).

Final verification on this machine, literal, by the coordinator:
`npm run check` **555/555 pass, 0 skipped** (was 547; +8 tests);
`cargo test --locked` **213/213 pass, 0 ignored** (was 212;
+1 Benha regression, the rest assertions in existing tests);
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here (no MSVC/Xcode); real-device behaviour and first
CI/tag remain unverified. No download link before a clean
round-21 re-audit from scratch + green CI on all three platforms.
Files needing Ahmed's signed-in Chrome to upload (build.yml
changed this round — `python3 -I`; still awaiting his laptop):
`.github/workflows/build.yml`, `.github/workflows/codeql.yml`
(`.github/dependabot.yml` travels with them), and the `icon.icns`
binary via Chrome or another verified binary route; everything
else is plain-text push.

## Round-21 fix batch (23 Dec 2026, local only, unpushed)

Audit: `AUDIT-2026-12-23-round21-code.md` (+ `-js/-gates/-rust/-ci`
partials; completeness clean after a one-line MASTER state fix).
No critical/important; one confirmed medium and six confirmed
simple families, all fixed in three non-overlapping batches
(round12 gate, offline gate, Rust), then coordinator-reviewed.
Documented dataflow limits and the window-state residual (Ahmed's
pending decision) untouched and not widened. No new decisions in
Ahmed's name (asleep, laptop disconnected).

- **JS disable, adjacent forms (medium, gate)**: unified
  neutralisation-head scan catches `Object.assign?.` /
  `Object?.assign?.`, grouping `(Object).assign` /
  `((Object)).assign` / `(Object.assign)(…)`, and
  `.call/.apply/.bind` chains with effective-argument resolution
  (assert/alias target, `require('node:assert…')`, container path,
  skip/todo key, non-literal defineProperty key;
  `defineProperties` twins included). Object alias/destructure
  tracked in the fixpoint (`const O=Object; O.assign(…)`,
  `const {assign}=Object`, `const {defineProperty:dp}=Object`).
  `containerUse`/`canonicalMemberPath` accept `?.` before every
  segment (`o?.p.exit`, `arr?.[0].exit`); bracket-global starts
  caught (`globalThis['process'].exit`, `global['process']`,
  compound `['pro'+'cess']`, alias/extraction from them).
  require banned in all spellings (`(require)(…)`, `(require)?.`,
  `require.call/apply/bind`, `module['require']`, alias
  `const r=require`, destructure `const {require:r}=module`).
  `(Reflect).set` and `globalThis['Reflect'].set` (incl. compound)
  caught; renamed Reflect stays the documented limit. Green
  controls: `process?.env`, legitimate `Object.assign({},…)`
  in all spellings, `dp(el,'value',…)`, platform reads, prose.
- **Tagged-template bare names (simple, gate)**: new
  `bareTaggedTemplateFlagged` on placeholder code (so a label
  template stays green) wired into `hasNetworkApi`
  (fetch/Worker/importScripts) and `hasDecoderApi`
  (eval/Function/atob/btoa): `` fetch`…` ``, `` fetch?.`u` ``,
  `` new Worker`u` ``, `` atob`a${'G'}k=` ``,
  `` Function`…`() `` and whitespace/comment/newline spellings
  are caught; label templates, prose, `obj`…``, lookalikes, svg
  icon templates and both shipped pages stay green.
- **Reflect third chain + descriptor sink (simple, gate)**:
  `callChainEffective` remodelled on the real receiver, so
  call/apply/bind chains unwind recursively with no two-layer
  cap (third/quadruple/sixth chains and `bind.bind.call` with
  pinned presets are judged; the shared unwind also covers the
  network/decoder gates). `htmlSinkProblems` descriptor loop now
  includes `Object.getOwnPropertyDescriptor` with literal/
  compound/bound sink keys (`'innerHTML'`, `'inner'+'HTML'`,
  `'outerHTML'`, bracket/compound/`?.` method spellings,
  `window.Object…`); `Object.defineProperty` and `textContent`
  forms stay green, as does the documented dataflow control
  (`const s = Reflect.set; s(…)` not caught).
- **macro_rules panic family (simple, gate)**:
  `panic|unreachable|todo|unimplemented` added to the
  macro_rules ban, with mutations (in `mod tests`, space before
  `!`, `#[macro_export]`); `log_line`, `panic_handler` and prose
  stay green.
- **Benha guard, Arabic identity (simple, product)**: cache
  guard and `aladhan::expected_coords` now treat «بنها» as
  "Benha" with `same_country(country, "Egypt")` (which resolves
  «مصر»), so an Arabic-identity cache with far coordinates
  (Aswan) is rejected instead of showing «بنها، مصر» with
  another place's times offline, and a «بنها/مصر» search gets
  the meta-coordinate check. Regressions: far Arabic cache
  rejected, near Arabic cache passes, `expected_coords` returns
  Benha for the Arabic identity (English unchanged, other city
  still `None`).
- **run_command_timeout hard deadline (simple, product)**: the
  reader thread now sends its result over an `mpsc` channel;
  the success path takes it via `try_recv`/`recv_timeout`
  bounded by the remaining deadline instead of a bare
  `reader.join()`, returning `None` on expiry without waiting
  (detached reader ends at EOF, late send fails silently).
  Timeout/kill/`None` semantics and the 1 MiB retention cap
  preserved. Unix regression: `sh -c "sleep 4 & exit 0"` with a
  500 ms timeout returns `None` in under 2 s.
- **Python-shadow package/bytecode (simple, CI)**:
  `/^[^/]+\.py[co]$/i` and `/^[^/]+\/__init__\.py$/i` added to
  `TOOLING_RULES` with synthetics (`json.pyc`, `JSON.PYC`,
  `json.pyo`, `json/__init__.py`, `datetime/__init__.py`,
  `encodings/__init__.py`, `tools/__init__.py`); subdirectory
  `tools/helper.py`/`tools/helper.pyc` stay green. `python3 -I -`
  remains the pinned first defence.
- **tsconfig/jsconfig/renovate (audit recommendation, CI)**:
  `/(^|\/)(tsconfig|jsconfig)(\.[^/]+)?\.jsonc?$/i` and
  `/^renovate\.jsonc?$/i` added to `TOOLING_RULES` with
  root/nested/case/suffix/`.jsonc` synthetics; note files stay
  green. No legitimate use in this repo (no TypeScript,
  Dependabot is the chosen updater).

Final verification on this machine, literal, by the coordinator:
`npm run check` **557/557 pass, 0 skipped** (was 555; +2 offline
tests, round12 mutations inside its existing tests);
`cargo test --locked` **216/216 pass, 0 ignored** (was 213;
+3 round-21 regressions); `cargo clippy --locked --all-targets
-- -D warnings` clean; `cargo fmt --check` clean.
`cfg(windows)`/`cfg(macos)` did not compile here (no
MSVC/Xcode); real-device behaviour and first CI/tag remain
unverified. No download link before a clean round-22 re-audit
from scratch + green CI on all three platforms. Files needing
Ahmed's signed-in Chrome to upload (unchanged this round, still
awaiting his laptop): `.github/workflows/build.yml`,
`.github/workflows/codeql.yml` (`.github/dependabot.yml`
travels with them), and the `icon.icns` binary via Chrome or
another verified binary route; everything else is plain-text
push.

## Round-22 fix batch (23 Dec 2026, local only, unpushed)

Audit: `AUDIT-2026-12-23-round22-code.md` (+ `-gates/-js/-rust/-ci`
fronts; completeness clean). No critical/important; one confirmed
medium + eight confirmed simple families, all fixed in three
non-overlapping batches (round12/round14 gates, offline/contracts
gates, Rust) then coordinator-reviewed. Documented dataflow limits,
the no-timeout-invoke suspect and the window-state residual were not
touched.

- **Medium — JS disable by receiver wrapping** (`round12-ci`): a
  unified wrap pattern (`((x))`, `[x][0]`, `(0,x)` and combinations)
  now covers the skip/todo/only scan, assert/process receivers,
  `containerUse`, alias binding (containers, destructuring, exit
  extraction, require/vm aliases), wrapped-require ban, Reflect scan
  and vm planting; `globalThis['Object']`/`global['Object']` is an
  Object head (literal/composed/aliased/destructured, target judged);
  call/apply/bind chains resolve link by link with effective
  arguments (second/third links included); interpolated-template
  global keys (`` globalThis[`pro${'cess'}`] `` and Reflect/Object
  twins) are folded. Mutation synthetics for every audit form plus
  neighbours; green controls (`((process)).platform`,
  `globalThis['Object'].assign({},…)`, `((opts)).timeout=1000`,
  `((sandbox)).x=1`, prose) stay green. End-to-end on a `/tmp` copy
  of the real `tests/logic.test.js`: six audit forms that passed
  green now fail the gate.
- **Contracts gate — third Reflect chain + spread**
  (`round16-contracts`): `resolveCallChain` rebuilt on the real
  receiver model from offline's `callChainEffective` instead of
  per-layer `args.slice(1)`; literal `...[...]` spread expands
  before judging. Third/fourth chains, `bind.bind.call`, descriptor
  third chain and spread forms caught (two end-to-end on real
  `app.js` text); the legitimate `textContent` chain stays green.
- **innerHTML gate — `(document).write` + `Document.prototype`**
  (`offline`): grouping parens/`?.` around `document` accepted in
  the write expression and bracket/bound-key checks; a target ending
  in `Document.prototype`/`window.Document.prototype` counts as a
  document target for write/writeln keys. `obj.write` stays green.
- **Unlisted sinks — `setHTMLUnsafe` + `srcdoc`** (`offline`): both
  names joined `HTML_SINKS`, so bracket/composed/bound/Reflect forms
  follow automatically; label/prose controls stay green.
- **Unlisted network/execution forms** (`offline`): dynamic import
  judged on placeholder code in JS files (`import (u)`,
  `import\n(u)` caught; comment prose and HTML text stay green);
  `WebTransport`, `fetchLater`, `unescape` join the name lists;
  shape checks on placeholder code for string/template timer first
  argument, `createElement`/`createElementNS` with literal
  `script|iframe|object|embed`, `window.open`,
  `location.assign|replace|href=`, `WebAssembly.instantiate*`.
  Function timers, `location.search` reads and
  `createElement('div'/'span'/'button')` stay green. CSP/ACL remain
  the real walls; this closes gate blindness only.
- **Benha guard — display-identical forms + no coordinates**
  (`cache.rs`/`aladhan.rs`): one shared `is_benha_identity(city,
  country)` strips ZWJ/ZWNJ and diacritics/tatweel (the
  `normalize_country` set) before comparing بنها/Benha, used by the
  cache guard, `expected_coords` and `label()` (all Benha forms now
  display canonically «بنها، مصر»); ZWJ/ZWNJ in the country name are
  stripped too. A Benha cache without a coordinate pair is rejected
  (no current path produces one); non-Benha coord-less caches stay
  accepted. Regression tests: the five display-identical forms with
  far (Aswan) coordinates rejected / Benha coordinates accepted,
  coord-less Benha rejected, `expected_coords` for ZWJ form.
  Homoglyphs from other scripts are out of class, unhandled.
- **Update download cap at completion** (`lib.rs`): `overflow` is
  now checked in the `Ready` arm too (pure
  `settle_update_download_poll`), and `bytes.len()` is checked
  against `MAX_UPDATE_DOWNLOAD_BYTES` after the await, before the
  installer, with `restore_pending` as in the error path. Unit test
  covers Ready/Pending with and without overflow and the exact cap
  boundary. Memory is already spent when a single poll crosses the
  cap; the guarantee restored is "never installs above 512MiB".
- **Python-shadow native/bytecode forms** (`round12-ci`):
  `/^[^/]+\.(so|pyd)$/i` and
  `/^[^/]+\/__init__(\.[^/]+)?\.(py[co]|so|pyd)$/i` added to
  `TOOLING_RULES` with synthetics (`json.so`, `json.abi3.so`,
  `json.cpython-312-x86_64-linux-gnu.so`, `json.pyd`,
  `json/__init__.pyc/.pyo/.so/.abi3.so`); subdirectory helpers stay
  green. `python3 -I -` remains the pinned first defence.
- **Case-only path collisions** (`round12-ci` + `round14-ci`):
  duplicate `path.toLowerCase()` is now a problem in
  `toolingProblems` (working tree) and `trackedProblems` (tracked
  index, the CI reference), with synthetics (`readme.md` beside
  `README.md`, `SRC/APP.JS` beside `src/app.js`). Current tree has
  no collision and stays green. Unicode NFC/NFD normalisation is
  not checked (no non-ASCII names today), documented in both gates.

Final verification on this machine, literal, by the coordinator:
`npm run check` **561/561 pass, 0 skipped** (was 557; +4
offline/contracts round-22 tests, round12/round14 mutations inside
their existing tests); `cargo test --locked` **219/219 pass,
0 ignored** (was 216; +3 round-22 regressions);
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here (no MSVC/Xcode); real-device behaviour and first
CI/tag remain unverified. No download link before a clean round-23
re-audit from scratch + green CI on all three platforms. Files
needing Ahmed's signed-in Chrome to upload (unchanged this round,
still awaiting his laptop): `.github/workflows/build.yml`,
`.github/workflows/codeql.yml` (`.github/dependabot.yml` travels
with them), and the `icon.icns` binary via Chrome or another
verified binary route; everything else is plain-text push.

## Round-23 fix batch (23 Dec 2026, local only, unpushed)

Audit: `AUDIT-2026-12-23-round23-code.md` (+ `-js/-gates/-rust/-ci`
fronts; completeness clean). No critical/important; one confirmed
medium + seven confirmed simple families, all fixed in five
non-overlapping batches (round12, offline, round16-contracts, Rust
cache, round14) then coordinator-reviewed. The three documented
limits (other-script homoglyphs, update cap inside one poll,
NFC/NFD path normalisation) were judged acceptable and not fixed as
such; the two zero-cost riders (NFC fold key, round14 twin update)
rode along. Documented dataflow limits, the no-timeout-invoke
suspect and the window-state residual were not touched.

- **Medium — JS disable by wrap combinations** (`round12-ci`): one
  `unwrapJsWraps` pass runs to fixpoint before the
  `jsDisableProblems` scans, blanking value-preserving wraps while
  preserving offsets: parens around atoms/member chains
  (`((assert.strict))`), comma `(0,x)`, logical/ternary with
  same-atom or same/dangerous-root branches (`(test||test)`), and
  literal-array element extraction at any index (`[test,][0]`,
  `[0,test][1]`, `[,test][1]`, `at(0|-1)/pop()/shift()/slice/flat/
  concat/toReversed`, literal spread, `Array.of/from`,
  `([test])[0]`) — so `[Object.assign][0](assert,…)`,
  `[require('node:process')][0].exit(0)` and neighbours reduce to
  the bare forms the existing scans read. The element actually
  selected is the one unwrapped (`[foo, assert][0].ok =` and
  `[assert, 'x'].pop().ok =` stay green); call/arrow/control parens
  and member brackets (`arr[0][1]`, `require?.(…)`) are not
  unwrapped. 44 bad mutations + 20 green controls (wrapped platform
  reads, wrapped `Object.assign({},…)`, timeout, sandbox, prose).
- **Contracts gate — receiver/target wrapping** (`round16-contracts`):
  one literal-expression parser `parseValueCandidates` unwraps
  `((x))`/`[x][0]`/`(0,x)` nested at any depth and interleaved with
  member accesses, plus direct literal kin (trailing comma,
  non-zero index, `[x].at/pop/shift/slice`, `{a:x}.a`, `||`/`?:`
  branches, plain assignment, `await`). The Reflect/Object gate now
  scans call sites and unwraps the callee, catching
  `(Reflect).get(tauri.event,'lis'+'ten')`, `(Reflect.get)(…)`,
  `[Reflect][0].get`, `(0,Reflect).get`, Object descriptor twins,
  wrapped bridge target with a non-bridge key
  (`Reflect.get([tauri.event][0],'once')`), `Reflect.apply` with a
  wrapped function or wrapped apply, wrapped keys and
  computed/wrapped suffixes, optional call/chain. The bracket gate
  unwraps its receiver the same way (`(tauri.event)['once']` and
  combinations, any key). Green controls: benign keys, `textContent`,
  wrapped legitimate reads, literal `['listen','once']` and computed
  object key `{['listen']:1}` (not member access), comment/string
  prose. Contracts stay literally green (widget 16/settings
  23/handler 32, emit = listen). Noted for a later round, outside
  this family: direct dot access `tauri.event.once`,
  `Object.defineProperty` on the bridge, spread/`Object.assign`
  copying of the bridge.
- **innerHTML/keyMethod wrapping + `setAttribute` sinks**
  (`offline`): a `wrappedSpan` helper unwraps
  `[x][0]`/`[x,][0]`/`[0,x][1]`/`(0,x)` nested (not member index
  `arr[document][0]`, not call arguments `foo(0,document)`), catching
  `[document][0].write`, `(Document.prototype).write`,
  `Document['prototype'].write` and composed forms, wrapped Reflect
  targets (`Reflect.get([document][0],'write')`),
  `[Reflect][0].set(el,'innerHTML',x)`, `(0,Reflect).set`, Object
  descriptor twins and keyMethod twins
  `[Reflect][0].get(window,'fetch'/'eval')`. `setAttribute` with
  `srcdoc`/`onclick`/`on…` joined the sinks (composed/bound/`.call`/
  NS forms). `obj.write`, `textContent`,
  `setAttribute('aria-label'/'role')` and the words as text stay
  green.
- **Adjacent navigation** (`offline`): bare `open(u)`,
  `globalThis.open`/`self.open`, `[window][0].open`,
  `(0,window).open`; `location=u` and
  `window/globalThis/document.location=u`; `[location][0].assign`,
  `(0,location).replace`, `[window][0].location.assign`,
  `[window.location][0].href=`; `Reflect.get(window,'op'+'en')`
  judged by Reflect target (generic `Reflect.get(obj,'open')` stays
  green). Shipped-code conflict resolved in code: bare
  `location = …` is shipped as a parameter reassignment
  (`syncLocation(location)` in settings-app.js), so bare assignment
  is banned except inside a function scope whose parameter is
  `location` (brace-matched on placeholder code); `window.location=`
  is banned outright. `location.search`/`location.href` reads stay
  green; appending `location = u;` to the real `app.js`/
  `settings-app.js` texts is caught, shipped texts green.
- **Unlisted loading elements** (`offline`): `LOADING_ELEMENTS`
  gained `link|img|audio|video|source|track|base|form|meta`;
  `createElement.call/.bind/.apply(document,'script'|'img')` and NS
  resolve through the call chain; `new Image()`, `new window.Image()`,
  `new Audio(u)`; `img.src=`/`script.src=`/`link.href=`/
  `[img][0].src=` on a loading-element receiver;
  `setAttribute('src'|'href',u)`. Shipped conflicts resolved in
  code: `createElement('a')` (dev export, `a.href =
  URL.createObjectURL(blob)`) and `createElement('input')` (import)
  are shipped, so they are not banned — documented residual:
  `a.href = u` stays green in the shipped shape while
  `setAttribute('href',u)` is banned. `new Audio()` with no argument
  and shipped `audio.src=` stay green, as do
  `createElement('div'/'span'/'button'/'p'/'label'/'option')`.
  Generic receivers (`obj.src=u`, `el.src=u`) stay green — shipped
  `audio.src=` forbids a blanket ban; `Image()`/`Audio(u)` without
  `new` are not banned (constructor throws in the browser).
- **Adjacent execution — timer + WebAssembly** (`offline`):
  `setTimeout(('x()'),0)`, literal spread `...['x()',0]`,
  `[setTimeout][0]('x()',0)`, `(0,setTimeout)`, `.call/.apply/.bind`
  chains (bind judged even without a later call, the preset fixes
  the chain), `new String('x()')`, `['x()']`; WebAssembly
  `compile/compileStreaming/Module/Instance` above `instantiate*`,
  `[WebAssembly][0].instantiate/compile`,
  `WebAssembly['Mod'+'ule']`, `Reflect.get(WebAssembly,'compile')`.
  Function timers in every chain form and `WebAssembly.validate`
  stay green.
- **Benha guard — invisible characters + alef/presentation folding**
  (`cache.rs` only; `aladhan.rs` benefits via the shared
  `expected_coords`): inside `is_benha_identity` alone (general
  `validate` untouched — ZWSP is legitimate in Thai names), one fold
  applied to city and country alike now strips, above the round-22
  set, ZWSP U+200B, invisible operators U+2061–U+2064, variation
  selectors U+FE00–U+FE0F, CGJ U+034F, soft hyphen U+00AD, U+180E
  and Quranic marks U+06D6–U+06DC/U+06DF–U+06E4/U+06E7–U+06E8/
  U+06EA–U+06ED; folds alef آ/أ/إ→ا on the city too (بنهآ/بنهأ/
  بنهإ count as Benha); and folds Arabic presentation forms of the
  Benha/Egypt letters in every positional shape to their base
  letters. Regression test with 27 forms (ZWSP trailing/internal/
  in-country/Latin/inside Egypt, 2061–2064, VS16/VS1, 034F, 00AD,
  180E, presentation بنها/مصر/آ, eight Quranic-range edges,
  بنهآ/بنهأ/بنهإ): each passes general `validate`, displays
  canonically «بنها، مصر», is rejected with Aswan coordinates and
  with no coordinates, and passes with Benha coordinates; coord-less
  Alexandria stays accepted; a Thai name with ZWSP is not rejected
  by `validate` and is not Benha. Remaining documented limits:
  other-script homoglyphs (accepted), بنهى (alef maksura) not
  folded — a separate decision per the Rust audit — and only
  Benha/Egypt presentation letters are folded, not all Arabic
  presentation forms.
- **Directory-level case collisions + NFC** (`round12-ci` +
  `round14-ci`): both `toolingProblems` (working tree) and
  `trackedProblems` (tracked index, the CI reference) now register
  every path prefix (ancestors + full path) under an
  `normalize('NFC').toLowerCase().normalize('NFC')` key (the NFC
  rider), so `SRC-TAURI/tests/evil.rs`, `SRC/evil.js`,
  `TESTS/evil.test.js` and a bare `SRC`/`TESTS` file colliding with
  the directory are caught in either order, and a café NFC/NFD pair
  (file or directory, case+NFC/NFD too) collides. Prefix
  registration alone cannot catch the singleton spellings
  `src-tauri/src/BIN/evil.rs` / `src-tauri/TESTS/evil.rs` (no
  bin/tests ancestor in the real tree, yet cargo discovers them on
  Windows/macOS), so both gates also require any segment folding to
  a reserved tooling directory name (`src`, `src-tauri`, `tests`,
  `benches`, `examples`, `bin`, `.github`, `workflows`) to carry
  the exact canonical spelling — the coordinator added this check
  to the round12 twin after review found it paired-only there.
  Shared ancestors spelled identically, single café spelling,
  `src2`/`tests2` and new files under canonical
  `src-tauri/tests|benches|examples|src/bin` stay green; the current
  tree has no collision and stays green. Sigma ς→σ folding was not
  added (NFC only was the rider), so a σ/ς pair remains a documented
  limit.
- **round14 twin updated to round-22 offline names** (riding
  recommendation): spaced dynamic import (prose guard stays green),
  `WebTransport`/`fetchLater`/`unescape`, string timer,
  `createElement`/`createElementNS` loading elements as offline had
  them (`script|iframe|object|embed`; shipped `a`/`input`/`label`/
  `option` green), `window.open`, `location.assign/replace/href=`,
  `WebAssembly.instantiate*`, and `setHTMLUnsafe`/`srcdoc` (inside
  the twin's scope; the rest of offline's HTML-sink family was never
  copied there and stays offline-only), with computed/bound/Reflect
  name lists matched to offline's plus `Object.getOwnPropertyDescriptor`
  and comment/template-composed gaps. Documented twin lag: round-23
  offline adjacencies (bare `open()`, `location=`, new
  `createElement` names, `new Image/Audio`, `img.src=`,
  `setAttribute('src'|'srcdoc'|…)`, timer via call/bind,
  `WebAssembly.compile/Module/Instance`) are not round-22 names and
  were not copied; the twin lags them until a later sync batch. The
  twin is regex without a placeholder scanner, so a comment/label
  spelling a literal call form fails there while offline keeps it
  green; the shipped tree carries neither.

Final verification on this machine, literal, by the coordinator:
`npm run check` **568/568 pass, 0 skipped** (was 561; +4 offline,
+1 contracts, +2 round14 round-23 tests, round12 mutations inside
its existing tests); `cargo test --locked` **220/220 pass,
0 ignored** (was 219; +1 round-23 Benha regression);
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here (no MSVC/Xcode); real-device behaviour and first
CI/tag remain unverified. No download link before a clean round-24
re-audit from scratch + green CI on all three platforms. Files
needing Ahmed's signed-in Chrome to upload (unchanged this round,
still awaiting his laptop): `.github/workflows/build.yml`,
`.github/workflows/codeql.yml` (`.github/dependabot.yml` travels
with them), and the `icon.icns` binary via Chrome or another
verified binary route; everything else is plain-text push.

## Round-24 fix batch (23 Dec 2026, local only, unpushed)

Audit: `AUDIT-2026-12-23-round24-code.md` (written by the coordinator
from the audit verdict before fixing; the CI partial report was never
written and the lockfile/workflow mutation batch in the CI front was
not completed executably — no new proof claimed for it) +
`-round24-{js,gates,rust,completeness}.md`. No critical/important;
one confirmed medium + seven confirmed small families, all fixed in
five non-overlapping batches, then coordinator-reviewed. Documented
limits (homoglyphs of other alphabets, بنهى un-folded, presentation
forms beyond Benha/Egypt, dataflow, invoke-without-timeout suspect,
window-state residual) were not touched.

- **Medium — JS disable via wrap siblings** (`round12-ci`): literal
  index/`at` evaluation (`[test][0.0]`/`['0']`/`.at('0')` and
  assert/process/Reflect kin), literal-decided logic/ternary
  (`(0||test)`, `(2?test:foo)`), `reverse()`/`splice()` and
  object-literal extraction, destructuring assignment
  (`[assert.ok]=[()=>{}]` and kin), and top-level `return;` after
  the requires are all caught. Honest green controls: `(0&&test)`,
  `(1||test)`, `(0??test)`, `toSpliced(0)[0]`, `['00']` select
  0/undefined and throw, so they stay green; the actually-selected
  element (`[foo,assert][0].ok=`) stays green.
- **Small 1 (product) — Asr/Method save failure reaches the flush**
  (`src/settings-app.js`): both catches rethrow after restoring the
  select and showing the failure, literally like every other tracked
  save, with a second rejection handler running the same
  pending/endSync cleanup before rethrowing, so export/import abort
  instead of completing with the old method/madhab. Abort happens
  when the failed save is in flight during the flush wait — the same
  contract as all tracked saves; a failure already settled before
  export is pressed does not abort, unchanged.
- **Small 2 (product) — half coordinate pair** (`absorbLocation`):
  `found` now requires a label or a complete latitude+longitude pair
  (explicit and alias/nested branches alike), so half a pair no
  longer declares the location known and displays the Benha default;
  completing the pair across two payloads still works.
- **Small 3 — offline unwrap as wide as its twins**: central
  `normalizeIdentityWraps` in `placeholderCode` plus wider
  `wrappedSpan`/`unwrapTargetExpr` catch `[window][+0]`/`['0']`/
  `.at(0)`/`.pop()`/`.slice(0)[0]`, `(window||window)`,
  `(0||window)`, `({a:window}).a` and kin on open/location/
  document.write/WebAssembly/Reflect.set, `open.call/bind/apply`,
  extracted `[document.createElement][0]('img')`, and
  `Reflect.get(window,'setTimeout')('x()',0)` judged by its timer
  argument. Documented: wraps whose dropped part is non-literal,
  alias-via-variable and callback/Set/Map extraction stay dataflow.
- **Small 4 — offline loading/execution adjacencies**: `srcset`,
  `setAttribute('srcset'|'poster'|'data'|'action'|'formaction'|
  'background'|'ping'|'xlink:href')`, `input.src`, `area.href`,
  `button/input.formAction`, `body.background`, `video.poster`,
  `object.data`, `form.action`, `new globalThis['Image']()`,
  `Reflect.construct(Image/Audio)`, `caches…add(u)`, timer via
  `{toString}`/`Symbol.toPrimitive`/`String.raw`, and
  `createAttribute('onclick')`+`setAttributeNode`/
  `attributes.onclick.value=` sinks are caught. Riding allowlist
  closed exactly: generic `.src=/.href=/.srcset=/.formAction=` is
  refused on any receiver except the shipped
  `a.href = URL.createObjectURL(blob)` and the local adhan-catalog
  `audio.src =` ternary; `a.href=u`/`audio.src=u`/`obj.src=u` flag
  (the round-23 green `obj.src = u` control moved to the banned list
  — the rider itself, documented in place). `new Audio()` with no
  argument and shipped `audio.src=` stay green.
- **Small 5 — contracts gate `once`/bridge defineProperty/copy**:
  word `once` pinned to zero in every loaded file (comments/string
  prose blanked, stays green), `'once'` in the literal-string ban
  and `BRIDGE_KEY_NAMES` for computed/template keys;
  `Object.defineProperty/defineProperties/assign` judged on a
  bridge target (`tauri.event` and kin, wrapped receiver/method,
  call/apply/bind chains, `Reflect.apply`); literal bridge copy
  `({...tauri.event}).once(…)` and in-place destructuring from a
  bridge chain or literal copy flagged. Alias via variable with a
  computed key elsewhere stays a documented dataflow green control.
  Contracts literally unchanged: widget 16 / settings 23 /
  handler 32, emit = listen.
- **Small 6 — path folding ſ/ı/ς/µ** (`round12-ci` + `round14-ci`):
  `ſ→s`, `ı→i`, `ς→σ`, `µ→μ` in the fold key, reserved-segment
  spelling and reserved-name rules of both gates, so `ſrc/evil.js`,
  `ſrc/app.js`, `ſrc-tauri/tests/evil.rs`, `capabilitieſ/`,
  `npm-ſhrinkwrap.json`, `ruſt-toolchain.toml`, `tſconfig.json`,
  `node_moduleſ/`, `diſt/`, `release-aſſets/` and σ/ς + µ/μ pairs
  are caught; `permissions` added beside `capabilities` in round12
  reserved segments and round14 reserved names extended
  (`capabilities`, `node_modules`, `dist`, `release-assets`,
  `npm-shrinkwrap.json`, `rust-toolchain.toml`, `tsconfig.json`).
- **Small 7 — Benha guard neighbours** (`cache.rs`,
  `is_benha_identity` only; general `validate` untouched): strips
  supplementary variation selectors U+E0100–E01EF, tag chars
  U+E0001–E007F, deprecated format U+206A–206F, annotation anchors
  U+FFF9–FFFB, Arabic combining marks (incl. U+06E5/U+06E6) and
  kin; folds alef forms U+0671–0673/U+0675 to ا and every
  Benha/Egypt-letter ligature (incl. U+FCD6→نه, U+FD0F→صر) to its
  letters. 36-image regression: displayed «بنها، مصر», rejected at
  Aswan coordinates and with none, accepted at Benha coordinates;
  old Alexandria without coordinates still accepted; Thai ZWSP name
  not rejected by `validate`; بنهى/بنهي stay un-folded (Ahmed's
  decision).
- **Riding — round14 twin mirrored to round-23 offline names**:
  navigation, loading elements/attributes, adjacent execution and
  wrapped innerHTML families now caught in the twin with
  green shipped controls; documented twin limits remain (regex
  without placeholder scanner, first-level html/js only, rest of
  the HTML-sink family offline-only, dataflow renames).

Final verification on this machine, literal, by the coordinator:
`npm run check` **577/577 pass, 0 skipped** (was 568; +3 offline,
+3 round13-settings, +1 contracts, +2 round14, round12 mutations
inside its existing tests); `cargo test --locked` **221/221 pass,
0 ignored** (was 220; +1 round-24 Benha regression);
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here (no MSVC/Xcode); real-device behaviour and first
CI/tag remain unverified. No download link before a clean round-25
re-audit from scratch + green CI on all three platforms. Files
needing Ahmed's signed-in Chrome to upload (unchanged this round,
still awaiting his laptop): `.github/workflows/build.yml`,
`.github/workflows/codeql.yml` (`.github/dependabot.yml` travels
with them), and the `icon.icns` binary via Chrome or another
verified binary route; everything else is plain-text push.

## Round-25 fix batch (23 Dec 2026, local only, unpushed)

Audit: `AUDIT-2026-12-23-round25-code.md` +
`-round25-{js,gates,rust,ci,completeness}.md` (completeness clean;
the lockfile/workflow mutation batch left unexecuted in round 24 was
completed executably this round: 217 mutations). No
critical/important; two confirmed mediums and eight confirmed small
families, all fixed in six non-overlapping batches, then reviewed by
the coordinator (no contract gaps between batches; full check green).
Documented accepted limits (dataflow, homoglyphs/بنهى, invoke
without timeout, window-state residual — Ahmed's decision) untouched.

- **Medium 1 — JS disable, wrap siblings** (`round12-ci`):
  `sort`/`toSorted`/`copyWithin`/`entries().next().value[1]`
  extraction with true semantics (determinate sort order read
  exactly, ambiguous sort unwraps only the dangerous element that
  can reach the chosen index), literal-expression index evaluation
  (`[1-1]`, `[true?0:1]`, `[~-1]`, bitwise/comparison/logic/comma)
  and `typeof` on pinned bindings (`test`/`assert`/`process`/…)
  judged as literal. Correction to the audit list: `[!1?0:1]` is
  index 1 and throws, so it moved to throw-controls; `[!0?0:1]` is
  the mutation. Throwing spellings (`['+0']`, `toSpliced(0)[0]`)
  stay un-banned; chosen-element controls stay green.
- **Medium 2 — YAML line-break chars** (parser copies in
  `round6/10/11/12-ci`): any `\u0085\u2028\u2029\f\v` or `\r` not
  followed by `\n` in workflow/dependabot text is rejected closed
  before parsing, so a comment can no longer hide a live
  `continue-on-error`/`if: false` key from every workflow gate.
  Sound LF/CRLF (incl. mixed) stays green.
- **Small 1 — «بنها» as current location** (`src/settings-app.js`):
  an explicit state payload with `found=false` (half pair / cleared)
  now turns `locationKnown` off, so a known place followed by a
  cleared payload shows «الموقع غير معروف بعد», not «بنها، مصر»
  (plain shell without location keys untouched; `sentLocation`
  still reopens for a user-chosen place, restoring its city label);
  a full pair without label/kind — including a pair completed over
  two alias payloads — infers `locationKind='coords'` and displays
  «موقعي الحالي · lat, lng». Regression tests written first failed
  with «بنها، مصر» literally, then passed. Alias/nested explicit
  clears keep the previous name (partial-update semantics, not the
  default Benha) — documented, unchanged.
- **Small 2 — offline unwrap as wide as round12** (`offline`):
  `at()` with no argument, `concat`/spread/`Array.of`/`Array.from`/
  `new Array`/`flat`/`sort`/`toSorted`/`with`/`fill`/`copyWithin`/
  `values().next().value`, `Object.assign({},{a:window}).a` and
  `({...{a:window}}).a`, arithmetic/conditional index,
  `(!0&&window)`/`(!1||window)`, `Reflect.get([window],0)` and
  descriptor `.value` — all judged, with dropped-part inertness
  protection so non-identity controls stay green.
- **Small 3 — adjacent loading/navigation names** (`offline`):
  `form.requestSubmit()`, general `.background=` rejection
  (`style`/`dataset` receivers excepted), `FontFace` pinned to
  zero, `setAttribute('http-equiv',…)` (meta refresh), and `url(`
  rejected inside `cssText`/`backgroundImage` (and style kin) and
  `insertRule`. Shipped `cssText` without `url(` stays green.
- **Small 4 — contracts `emitTo` / `delete tauri.event`**
  (`round16-contracts`): word `emitTo` pinned to zero in loaded
  files and in `BRIDGE_KEY_NAMES`; `delete` on any bridge-chain
  member banned in wrapped/bracket forms (`delete map[key]`
  shipped control green).
- **Small 5 — path folding, remaining 19** (`round12-ci` +
  `round14-ci`): the full simple-case-folding set from the
  exhaustive scan (U+0345, U+03D0, U+03D1, U+03D5, U+03D6, U+03F0,
  U+03F1, U+03F5, U+1C80–U+1C88, U+1E9B, U+1FBE) added to both
  fold maps; every pair caught as file and directory, single
  non-ASCII spelling stays green. Closure is final by scan, not
  open-ended.
- **Small 6 — package-lock unread allowed fields** (`round13-ci`):
  `os`/`cpu`/`libc`/`devOptional` pinned absent on the CLI entry;
  `engines`/`license`/`funding` pinned to today's written values
  (CLI + platform entries, funding absence on platform entries);
  root `license` matches package.json incl. absence; root
  `engines` absent today stays green, any present-but-different
  value is caught (full literal match would need lock regeneration,
  not done); leading-zero versions rejected in `parseVersion`;
  duplicate JSON keys rejected by raw scan (escape-aware) in
  package-lock, package.json and tauri.conf. Legitimate dependabot
  bump stays green.
- **Small 7 — prototype writes on the bridge**
  (`round16-contracts`): `setPrototypeOf`/`freeze`/`seal`/
  `preventExtensions` banned on a bridge target via Object/Reflect
  in all wrapped/call-chain forms; `__proto__` assignment on a
  bridge receiver banned. Self-review also closed
  `tauri.window.getCurrentWindow()` returning unknown (now a known
  bridge chain; generic `foo.getCurrentWindow()` stays green).
- **Small 8 — Benha guard neighbours** (`cache.rs`,
  `is_benha_identity` only; general `validate` untouched): strips
  Egyptian hieroglyph format U+13430–U+1343F, Khmer U+17B4–U+17B5,
  presentation forms of the already-stripped diacritics
  (U+FE70–U+FE72, U+FE74, U+FE76–U+FE7F — U+FE73 visible and
  U+FE75 unassigned stay out), U+FC5E–U+FC62, U+FCF2–U+FCF4; folds
  low alef U+08AD to ا; dagger/subscript alef U+0670/U+0656 (with
  U+FC63 and the dagger part of U+FCD9/U+FC5C) now count as alef —
  folded to ا unless an alef form follows, when only the dagger is
  dropped — so `بن\u{fcd9}ا` stays guarded while `ب\u{0670}نها`
  (بانها) and `مصر\u{0670}` (مصرا) no longer read as Benha/Egypt.
  The round-24 test expectation for `مص\u{fc5c}` was updated
  accordingly with an explicit documented assertion (not silently
  weakened). 36-image regression: displayed «بنها، مصر», rejected
  at Aswan coordinates and with none, accepted at Benha
  coordinates; old Alexandria without coordinates still accepted;
  Thai ZWSP name not rejected by `validate`; بنهى/بنهي and
  Cyrillic homoglyph stay accepted limits.
- **Riding — Win32-invalid path segments** (`round12-ci` +
  `round14-ci`, suspected with git wall, cheap hardening): segment
  ending in dot/space, reserved device base
  (`con/prn/aux/nul/com1-9/lpt1-9` incl. ¹²³, any extension/case),
  or containing `< > : " | ? * \` or control chars is rejected in
  both gates; current tree green. 8.3 names and `CONIN$`/`CONOUT$`
  not covered — documented.
- **Riding — round14 twin mirrored to round-24 offline names**:
  `img.srcset=u`, `open.call`, `[window].at(0).open`,
  `caches…add`, `new globalThis['Image']()`,
  `setAttribute('poster',u)`, object-timer, `createAttribute`
  families now caught in the twin with green shipped controls;
  documented twin limits remain (regex without placeholder
  scanner, first-level html/js only, general `el.srcset=` /
  `attributes.onclick.value=` / renamed receiver still pass the
  twin while offline catches them — documented lag, no live
  bypass).

Final verification on this machine, literal, by the coordinator:
`npm run check` **592/592 pass, 0 skipped** (was 577; +4
round13-settings, +2 offline, +1 contracts, +1 round12, +7 across
round6/10/11/13/14); `cargo test --locked` **222/222 pass,
0 ignored** (was 221; +1 round-25 Benha regression);
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here (no MSVC/Xcode); real-device behaviour and first
CI/tag remain unverified. No download link before a clean round-26
re-audit from scratch + green CI on all three platforms. Files
needing Ahmed's signed-in Chrome to upload (unchanged this round,
still awaiting his laptop): `.github/workflows/build.yml`,
`.github/workflows/codeql.yml` (`.github/dependabot.yml` travels
with them), and the `icon.icns` binary via Chrome or another
verified binary route; everything else is plain-text push.

## Round-26 fix batch (23 Dec 2026, local only, unpushed)

Audit: `AUDIT-2026-12-23-round26-code.md` +
`-round26-{js,gates,rust,ci,completeness}.md` (completeness clean;
CI front completed with a second pass of 276 adjacent mutations).
No critical/important; one confirmed medium and seven confirmed
small families, all fixed in seven non-overlapping batches, then
reviewed by the coordinator, who closed two contract gaps between
batches (below). Documented accepted limits (dataflow,
homoglyphs/بنهى, invoke without timeout, window-state residual —
Ahmed's decision) untouched.

- **Medium — JS disable, literal-container construction /
  conversion index / undeclared `typeof`** (`round12-ci`):
  `Object.fromEntries([[0,test]])[0]`,
  `Object.assign` into a literal container in all four forms and
  `new Map([[0,test]]).get(0)` unwrap with true merge/selection
  semantics (later source wins, Map key type kept, every
  unselected entry must be inert); literal conversion indexes
  (`String(0)`, `Number('0')`, `parseInt('0')`, `` `${0}` ``,
  `(0).toString()`, `` String.raw`0` ``, `[0].join('')`,
  `'x0'.slice(1)`, `'0'.repeat(1)`, `.at(String(0))`) evaluate
  with real semantics on literal arguments only; `typeof` of a
  name declared nowhere in the file (whole-file declaration scan
  on blanked text, Node globals known) reads as the literal
  `'undefined'`. assert/process/Reflect siblings caught;
  `Object.values`/`Object.entries` stay the documented dataflow
  limit with green controls.
- **Small 1 — current-place display, the other face** (product,
  `settings-app.js` + `settings.js`): explicit `kind:'coords'`
  without a complete pair no longer swallows a real name —
  `displayLocationLabel` returns `currentPlace` from kind alone
  only with a complete pair, else falls through to the label
  («موقعي الحالي» as a label stays covered by its own check); a
  label with no visible content (whitespace-only, ZWSP/ZWNJ-only)
  now reads `null` in `normalizeSettings` (visible-content check
  after stripping whitespace, Unicode category C/M and blank
  fillers; legitimate internal ZWNJ/spaces/decomposed diacritics
  pass verbatim), so it falls to the derived label or «الموقع
  غير معروف بعد» and never arms `found`. Same check on the
  derived city/country parts. Regression tests written first and
  seen failing (`round26 small1a/small1b`).
- **Small 2 — offline unwrap narrower than round12**
  (`offline`): literal-container construction
  (`Object.fromEntries`/`Object.assign`/`new Map().get`/
  `new Set().values()…`), conversion-index evaluation,
  `entries().next().value.pop()`, known-truthy logical/ternary
  (`(window||foo)`, `(!window?foo:window)`) and undeclared
  `typeof` now judged on window/document/location/setTimeout/
  Reflect with the same semantics as round12 (logic mirrored
  inside the file, no import); non-literal unwrap stays the
  documented dataflow limit.
- **Small 3 — offline adjacent names** (`offline`): `url(`
  rejected in any `style.<property>` assignment (no property
  list; bracket/Reflect/Object.assign forms included),
  `httpEquiv` judged on any receiver, `top`/`parent` added as
  location receivers, `href.baseVal=` banned generally.
  Evidence-excluded forms stay green (`html.manifest`,
  `el.onclick` function, `document.domain`, `cite`,
  `document.fonts.load`, `window.print`, `history.pushState`).
- **Small 4 — contracts, bridge member replacement**
  (`round16-contracts`): assignment replacing a bridge member
  (`tauri.event = {}`, the direct sibling of round-25 `delete`)
  and any unreviewed member write (`tauri.extra = 1`,
  `tauri.event.extra = 1`) judged with the same unwrapping as
  delete — grouped/sequenced/logical/extracted/bracket/optional,
  compound/logical assignment, `++`/`--`, destructuring targets;
  window/globalThis qualify only through `__TAURI__` so the
  shipped `window.MeeqatSettingsError` export stays green.
  Coordinator review closed the two direct sisters the batch
  flagged: rebinding the bridge local itself (`tauri = {}`,
  `[tauri] = pair`, `tauri++`; the pinned `var tauri = …`
  declaration stays green) and for-of/in targets
  (`for (tauri.event of xs) {}`, no `=` spelling).
- **Small 5 — duplicate JSON keys in capabilities**
  (`round13-ci`): the raw duplicate-key scan now also covers
  `src-tauri/capabilities/{widget,settings}.json` (every JSON
  this file parses is now raw-scanned), catching evil-first
  `windows`/`permissions`/`identifier`/`$schema` and the escaped
  `"wind\u006fws"` spelling in both files. Riding suspected:
  `$schema` values pinned literally in both capabilities files
  (`../gen/schemas/desktop-schema.json`) and `tauri.conf.json`
  (`https://schema.tauri.app/config/2`); `description` left free
  (documented: prose no tool fetches, unlike `$schema`).
- **Small 6 — APFS full folding** (`round12-ci` + `round14-ci`):
  ß/ẞ→ss and ligatures FB00–FB06 (ﬀ/ﬁ/ﬂ/ﬃ/ﬄ/ﬅ/ﬆ) added to
  both path folds, catching collision pairs and singletons
  merging into reviewed names (`permißions/`, `ruﬆ-toolchain.toml`,
  `release-aßets/`, `Info.pliﬆ`, `aßets/`); round14's reserved
  set unified with round12's (`permissions` was the one gap;
  `assets`/`info.plist` and reviewed file names reserved with
  exact-spelling canonical forms staying green). Riding in both
  gates: 8.3 segments (`~\d+` before dot/end) rejected and
  `conin$|conout$|clock$` added to reserved devices
  (`com0`/`lpt0` stay green). Riding in round12: `uses:` version
  comment pinned beside each SHA (`# v999` drift and comment
  deletion caught; Dependabot updates SHA+comment together).
- **Small 7 — Benha guard neighbours** (`cache.rs`,
  `is_benha_identity` only; general `validate` untouched):
  U+089D (third superscript alef) now treated exactly like
  U+0670 (strip range split U+0898–U+089C/U+089E–U+089F, added
  to the dagger trigger/fold/`is_alef_form`) so `بنه\u{089d}`
  and `بنه\u{089d}ا` stay guarded while `ب\u{089d}نها` (بانها)
  and `مصر\u{089d}` (مصرا) no longer read as Benha/Egypt;
  small Arabic marks U+10EFD–U+10EFF stripped; alefs with
  attached marks U+0870–U+0882 folded to ا (whole range
  generated image-by-image in the regression test).
- **Riding — round14 twin mirrored to round-25 offline names**:
  `form.requestSubmit()`, general `.background=`, `FontFace`,
  `setAttribute('http-equiv',…)`, CSSOM `url(` forms and the
  round-25 unwrap family now caught in the twin with green
  shipped controls; documented twin limits remain (regex without
  placeholder scanner, first-level html/js only, rest of the
  sink family offline-only, dataflow renames).
- **Coordinator contract gap**: the offline batch's new
  known-global type map spelled bare `eval:`/`Function:` object
  keys, which round12's disable gate flags in test files; keys
  quoted (`'eval':`, `'Function':`) — full check green after.

Final verification on this machine, literal, by the coordinator:
`npm run check` **599/599 pass, 0 skipped** (was 592; +2
round13-settings, +2 offline, +1 contracts, +2 round14, round12
and round13 mutations inside their existing tests);
`cargo test --locked` **223/223 pass, 0 ignored** (was 222; +1
round-26 Benha regression);
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here (no MSVC/Xcode); real-device behaviour and first
CI/tag remain unverified. No download link before a clean round-27
re-audit from scratch + green CI on all three platforms. Files
needing Ahmed's signed-in Chrome to upload (unchanged this round,
still awaiting his laptop): `.github/workflows/build.yml`,
`.github/workflows/codeql.yml` (`.github/dependabot.yml` travels
with them), and the `icon.icns` binary via Chrome or another
verified binary route; everything else is plain-text push.

## Round-27 fix batch (23 Dec 2026, local only, unpushed)

Audit: `AUDIT-2026-12-23-round27-code.md` +
`-round27-{js,gates,rust,ci,completeness}.md` (completeness clean).
No critical/important; one confirmed medium and six confirmed
small families, plus cheap riding suspected items, all fixed in
six non-overlapping batches, then reviewed by the coordinator
(full check green with no contract gap between batches — the
YAML control-character rejection is set-identical in all four
parser copies, round6/10/11/12). Documented accepted limits
(dataflow/non-literal unwrap, round14 twin lag, homoglyphs/بنهى,
invoke without timeout, window-state residual — Ahmed's
decision) untouched.

- **Medium — JS disable, literal-iterator extraction / literal
  identity / opts from fromEntries** (`round12-ci`): spread /
  `Array.from` over a literal iterator (`[...new Set([test])][0]`,
  `[...[test].values()][0]`, Map `values()`/`entries()` incl.
  `.next().value[1]`), array spread into an object
  (`({ ...[test] })[0]`), literal identity (`test.valueOf()`,
  parameterless IIFE both spellings, tagged template,
  `new WeakRef(test).deref()`, literal generator yield),
  deterministic `in`/`instanceof` conditions, and
  `Object.fromEntries([['skip',true]])` in opts position (direct
  and bound) now unwrap in `unwrapJsWraps` on all three paths
  together — the assert/process paths no longer lag test.skip on
  Set/Map/WeakRef/generator/for-of forms; for-of binding over a
  literal array tracked. Set dedup / Map replacement semantics
  honoured (unselected entries must be inert); unknown conditions
  stay unknown, not false. Green controls and documented dataflow
  limits (`Object.values/entries/keys`, callback extraction,
  variable/parameter alias, Proxy) stay green.
- **Small 1 — location label, search gate / sentLocation /
  padded built-in** (product, `settings-app.js` + `settings.js`):
  `hasVisibleContent` exported from `settings.js` (the round-26
  definition itself, not a copy) and used in the city/country
  search gate (`enterCityCountry` when either side has no visible
  content — a ZWSP/ZWNJ search no longer sends `sync_location`)
  and in the `sentLocation` derivation (no derivation without
  visible content on both sides, so «\u200b\u200c، \u200b» is
  never re-produced as a known blank place; an invisible sent
  city also no longer re-arms `locationKnown` over a wiped
  result, and edge padding is stripped from the sent name).
  New `trimLabelEdges` (whitespace + category-C format chars +
  the same blank fillers; combining marks deliberately not
  trimmed) applied to the raw label and both derived parts in
  `normalizeSettings`, so « موقعي الحالي » / «موقعي الحالي\u200f»
  with a Paris pair display «My current location · 48.8566,
  2.3522» and « بنها، مصر » displays «Benha, Egypt» in an English
  UI; internal ZWNJ/diacritics/spaces verbatim, «  Paris,
  France  » now displays trimmed (documented in test), invisible
  label still reads `null`. Regression tests `round27
  small1a/small1b`, seen failing before the fix.
- **Small 2 — offline unwrap + `frames`** (`offline`): the
  medium's family mirrored in the offline normalizer (literal
  iterator spread/`Array.from`, array-into-object spread,
  `valueOf`/IIFE/generator/`WeakRef` identity, deterministic
  `in`/`instanceof`) judged on window/document/location/
  setTimeout/Reflect, logic mirrored inside the file (no import);
  `frames` added as a window-identity receiver
  (`frames.open(u)`, `frames.location=u`,
  `window/top/parent.frames.location=u`, `frames[0].location=u`
  caught; `frames.postMessage`, `const f=window.frames`,
  `obj.frames.location` green). Non-literal unwrap stays the
  documented dataflow limit; `async` identity not unwrapped
  (Promise).
- **Small 3 — offline CSS/loading adjacent names** (`offline`):
  CSS Typed OM (`attributeStyleMap.set('background-image',
  'url(…)')`, `CSS.url(u)`), constructable stylesheet
  (`replaceSync`/`replace` judged only on a `url(`/`@import`
  argument — `replaceSync('body{color:red}')` green — while
  `document.adoptedStyleSheets` assignment/push is pinned whole,
  like `caches`/`FontFace`), literal `@import`/`url(` anywhere in
  JS/HTML (even the bare string; prose in comments green; the two
  old round-25/26 green controls `const label='url(x)'` /
  `el.dataset.style='url(x)'` deliberately moved to banned with
  an explicit comment — a tightening, shipped `src` stays green,
  its only `url(` is local fonts in `.css`), and `imagesrcset`
  (`link.imageSrcset=u`, `setAttribute('imagesrcset',u)`; reads
  green). Evidence-excluded forms stay green
  (`Object.assign({},window).open(u)`, `{...window}.open(u)`,
  `opener.location=u`, `decodeURI`, `meta.content` alone,
  storage/geolocation names).
- **Small 4 — contracts, `var tauri` re-declaration + receiver
  unwrap** (`round16-contracts`): the one reviewed declaration
  `var tauri = window.__TAURI__ || null` is pinned in count and
  position (immediately before the `invoke` extraction in both
  windows); any second declaration with a value — even in the
  pinned shape — a different value, a declarator list, `let`/
  `const`, block/inner-function shadowing, pattern binding,
  `function/class tauri`, parameter/catch named `tauri`,
  `for (var/let/const tauri …)`, `import … tauri`, or any
  `__TAURI__` declaration is caught, so `var tauri = {};` inside
  the IIFE can no longer silently skip the three listen
  registrations. Bare `var tauri;` stays green (it does not clear
  the value in JS; pinned as a control). The medium's receiver
  family (`[...new Set([tauri])][0].event={}`,
  `({ ...[tauri] })[0]…`, `tauri.valueOf().event={}`,
  `(()=>tauri)().event={}`, `new WeakRef(tauri).deref().event={}`,
  Map values/entries forms) now unwraps in
  `parseValueCandidates` in every write position (assign, delete,
  `__proto__`, `++`/`--`, destructuring, for-of, `??=`); a span
  bug where `extractExprBefore` swallowed a block-closing `}`
  before a `[`/`(` statement was fixed and pinned. Contracts
  literal as before: widget 16 / settings 23 / handler 32 /
  emit = listen. Scope-blind like every gate in the file
  (documented); variable alias stays the dataflow limit.
- **Small 5 — APFS full folding, non-ASCII remainder**
  (`round12-ci` + `round14-ci`): the remaining 44 lowercase
  full-folding entries (U+0149, U+0587, U+1E9A,
  U+1F80–87/90–97/A0–A7, U+1FB2/1FB3/1FB4/1FB7,
  U+1FC2/1FC3/1FC4/1FC7, U+1FF2/1FF3/1FF4/1FF7, U+FB13–17,
  values verified by Python `casefold`) added to `FOLD_MAP` and
  `PATH_FOLDS` together; an exhaustive scan (gate key
  NFC→lower→map→NFC vs `casefold` over every Unicode point)
  leaves zero collision gaps. Pairs F1–F8 caught in both gates;
  singletons without collision stay green.
- **Small 6 — Benha guard, Unicode 16/17/18 marks** (`cache.rs`,
  `is_benha_identity` only; general `validate` untouched):
  U+0897 stripped, U+10EC9–U+10ECF stripped, U+10EFD–U+10EFF
  extended to U+10EF0–U+10EFF. U+10EFC is stripped, not given
  dagger treatment (documented: «بنها\u{10efc}» and
  «بنه\u{10efc}ا» guarded, «بنه\u{10efc}» alone is not Benha —
  visible difference, like بنه\u{0674}). Doc comment now states
  enumeration must use current Unicode data (17/18), not 15.0.0,
  whose Python `unicodedata` missed all of these. Regression
  test with 65 guarded images (ranges generated image-by-image,
  appended/internal/country/Latin forms): displayed «بنها، مصر»,
  rejected at Aswan coordinates and with no coordinates, accepted
  at Benha coordinates; accepted limits confirmed explicitly
  (بنهى/بنهي, Cyrillic homoglyph, visible new letters
  ب\u{088f}نها / ب\u{10ec6}ها / \u{10ed9}نها / بنها\u{10ed0},
  old Alexandria cache without coordinates, Thai ZWSP name
  passes `validate`).
- **Riding — round14 twin mirrored to round-26 offline names**:
  any `style.<property>` `url(` assignment, `meta.httpEquiv`,
  `top/parent.location`, `href.baseVal=`, literal-container
  construction (incl. the round-25 leftover
  `Object.assign({},{0:window})[0].open(u)`), conversion index,
  `entries().next().value.pop()`, `(window||foo)` family now
  caught in the twin with green shipped controls; documented twin
  limits remain (regex without placeholder scanner, first-level
  only, no expansion beyond the mirror).
- **Riding — YAML control characters** (all four parser copies,
  round6/10/11/12): fail-closed rejection before parsing of every
  C0 except tab/LF/CR-in-CRLF, DEL, every C1 (NEL U+0085 stays
  rejected, stricter than YAML 1.2), LS/PS and lone CR — PyYAML
  rejects these as «unacceptable character», so no live key was
  ever hidden; this is hardening on the same fail-closed
  philosophy. Tab in a comment/scalar and clean CRLF stay green.

Final verification on this machine, literal, by the coordinator:
`npm run check` **609/609 pass, 0 skipped** (was 599; +2
round13-settings, +3 offline, +1 contracts, +1 round14,
+1 each round6/10/11 YAML, round12 mutations inside its existing
tests);
`cargo test --locked` **224/224 pass, 0 ignored** (was 223; +1
round-27 Benha regression);
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here (no MSVC/Xcode); real-device behaviour and first
CI/tag remain unverified. No download link before a clean round-28
re-audit from scratch + green CI on all three platforms. Files
needing Ahmed's signed-in Chrome to upload (unchanged this round,
still awaiting his laptop): `.github/workflows/build.yml`,
`.github/workflows/codeql.yml` (`.github/dependabot.yml` travels
with them), and the `icon.icns` binary via Chrome or another
verified binary route; everything else is plain-text push.

## Round-28 fix batch (23 Dec 2026, local only, unpushed)

From `AUDIT-2026-12-23-round28-code.md` (one confirmed medium,
five confirmed small families, three cheap riding suspects;
completeness clean). Seven parallel batches with non-overlapping
file ownership, then coordinator review; one contract gap found
in review and closed (for-of literal receiver binding, below).
No push/commit, no download link before a clean round-29
re-audit from scratch + green CI on all three platforms.
Documented accepted limits (dataflow/non-literal wrapping,
round14 twin lag, homoglyphs/بنهى, invoke suspect,
window-state residual — Ahmed's pending decision) untouched.

- **Medium — JS disable by three literal spelling gaps**
  (`tests/round12-ci.test.js`): spread/`Array.from` over a
  literal `[Symbol.iterator]()` (incl. `Symbol['iterator']`,
  `globalThis.Symbol`, refused when `Symbol` is shadowed),
  iterator-helper `values().toArray()` (one `iteratorTailAfter`
  reader: `next().value`, `toArray()`+selection, `drop/take`
  with a non-negative literal bound, `[Symbol.iterator]()`
  identity; a plain array without `toArray` stays green because
  it throws), and literal method-shorthand identity
  `({m(){return test;}}).m()` plus its class form (instance/
  static, class expression, per-call-site value writing, with
  constructor/extends/computed-member/covering-field/
  reassignment/shadowing/prototype-mutation/use-before-decl
  guards refusing the unwrap) — all on the skip/assert/process
  paths together, mutations per form plus green controls
  (unselected element, entries pair alone, uncalled/async
  method, throwing `[test].toArray()`, dataflow limit as-is).
- **Small 1 (product) — label edges trim default-ignorables**
  (`src/settings.js` only): `\p{Default_Ignorable_Code_Point}`
  added to both edge classes of `trimLabelEdges`, closing the
  263-point gap (U+034F, U+17B4–U+17B5, U+180B–U+180D/U+180F,
  U+FE00–U+FE0F, U+E0100–U+E01EF; exhaustive scan on the
  shipped function: 263 gaps before, 0 after). The merged-label
  recognition, search gate and `sentLocation` derivation inherit
  it through the shared function, proven end-to-end:
  `'\ufe0fموقعي الحالي\ufe0f'` with a Paris pair in an English
  UI shows «My current location · 48.8566, 2.3522»,
  `'بنها، مصر\ufe0f'` shows «Benha, Egypt», VS-edged search is
  sent clean. Interior stays literal (Persian ZWNJ, interior VS,
  double space, diacritics, final tanween). Property-escape
  family already shipped (`\p{C}`/`\p{M}`); not live-tested on
  WKWebView/WebKitGTK/WebView2 here — CI/Ahmed's device decide.
- **Small 2 — offline same three gaps** (`tests/offline.test.js`):
  one shared iterator judgment (`containerInfo` iterator kind +
  `iteratorChainSuffix`/`iteratorHelperElements`) and one
  function-definition judgment (`parseMethodDefinition`,
  literal class) serve every position, judged on
  window/document/location/setTimeout/Reflect; throwing forms
  (`[window].toArray()`, `values().slice(0)`, negative `drop`)
  stay green, dropped/taken elements must be inert. Dataflow
  limit unchanged.
- **Small 3 — offline CSS/worklet loading names**:
  `image-set(` (incl. `-webkit-`, uppercase, concatenation)
  pinned in any JS literal and in shipped HTML/CSS (local font
  `url(` stays allowed and locally checked); `addModule` and
  `requestSubmit` pinned as member names on any receiver
  (dot/bracket/composed/bound/Reflect key), covering the four
  worklets and generic `el.`/`document.forms[0].` receivers;
  CSS escapes decoded before judging (`u\72l(`, `@\69mport`,
  `image\-set(`) in JS literal/HTML/CSS. One old green control
  (`obj.requestSubmit()`) moved to the caught list with a
  documented supersession comment — the round-28 decision itself.
  Evidence-excluded forms stay green controls.
- **Small 4 — contracts: method-parameter shadowing + literal
  receiver extraction** (`tests/round16-contracts.test.js`):
  one header reader (`parseMethodAt`) judges object/class method
  parameters (static/async/generator/private/computed/quoted/
  setter/constructor, pattern/rest/default/`__TAURI__`) as
  function/arrow parameters; literal receiver extraction in
  `parseValueCandidates` covers `[Symbol.iterator]()` (array/
  Set/Map/iterator, literal method/getter), iterator helpers
  `toArray`/`drop`/`take`, method shorthand/getter returning the
  bridge (object/class, generator yield, `this.<member>`,
  private `#m`, class field), named class/function declarations,
  literal class inheritance and `extends Set`, array-copy methods
  (`toReversed/reverse/toSorted/sort/toSpliced/with/fill/
  copyWithin/splice`, exact `slice`), Set
  union/intersection/difference/symmetricDifference by literal
  identity, `WeakMap` literal key, literal construction
  (`new (function(){return tauri;})()`, `new class…`,
  `Reflect.construct`) — at every member-write position.
  Riding suspect closed: multiline `import` scanned to the
  module specifier/`;`, so `import {\n tauri\n} from "x28";`
  is caught. **Coordinator gap closed after review**:
  `for (const x28 of [tauri]) x28.event={}` (named in the CI
  report as literal-in-place like the fixed spread) now caught —
  for-of/for-await binding over a literal iterable holding the
  bridge or a member (`[tauri]`, `[tauri.event]`,
  `[window.__TAURI__]`, `new Set([tauri])`, `.values()`, Map
  values, literal generator, literal `[Symbol.asyncIterator]`
  for for-await only), const/let/var/bare/destructuring targets,
  loop-body scope for let/const and to-end-of-text for var/bare,
  member writes in all gate positions; green controls include
  bridge-free loops, read-only bound var, name reuse after a
  const loop, for-in, and external-alias dataflow. Contracts
  stay literal: widget 16 / settings 23 / handler 32,
  emit = listen. Documented leftovers: rest-copy and
  member-target loop bindings, Reflect/Object/computed-read
  gates not expanded from the bound var, scope-blind shadowing.
- **Small 5 — Benha guard, `Lm`/`Sk` small marks** (`cache.rs`,
  `is_benha_identity` only; general `validate` untouched):
  U+0888, U+08C9, U+FBB2–U+FBC2, U+10EC5 stripped (20 chars);
  doc comment now requires enumeration with current Unicode
  (17/18) across `Lm`/`Sk` as well as `M*` — `M*`-only
  enumeration is why they were missed. Regression test
  generates all 80 images (20 marks × appended/internal/
  country/Latin): displayed «بنها، مصر», rejected at Aswan
  coordinates and with no coordinates, accepted at Benha
  coordinates; accepted limits confirmed explicitly
  (بنهى/بنهي, Cyrillic homoglyph, old Alexandria cache,
  Thai ZWSP name passes `validate`).
- **Riding — round14 twin mirrored to round-27/28 names**:
  frames window identity, `attributeStyleMap`/`CSS.url`/
  `CSSStyleValue.parse`, constructable stylesheet,
  literal `url(`/`@import`, `imagesrcset`, literal-iterator
  spread, `valueOf`/IIFE/`WeakRef`, plus round-28
  `[Symbol.iterator]()`/`values().toArray()`/method shorthand,
  `image-set(`, worklet `addModule`, generic `requestSubmit`,
  CSS escapes — caught in the twin with shipped green controls;
  documented twin limits remain (regex without placeholder
  scanner — stricter on comment-spelled forms, first-level
  html/js only, sink family partly offline-only, dataflow).
- **Riding — YAML U+FFFE/U+FFFF** (all four parser copies,
  round6/10/11/12): `\ufffe\uffff` added to the fail-closed
  rejection in every copy with a mutation per file; clean CRLF,
  project tab and U+FFFD stay green.

Final verification on this machine, literal, by the coordinator:
`npm run check` **618/618 pass, 0 skipped** (was 609; +2
round13-settings, +2 offline, +1 contracts, +1 round14,
+1 each round6/10/11 YAML, round12 mutations inside its existing
tests);
`cargo test --locked` **225/225 pass, 0 ignored** (was 224; +1
round-28 Benha regression);
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here (no MSVC/Xcode); real-device behaviour and first
CI/tag remain unverified. No download link before a clean round-29
re-audit from scratch + green CI on all three platforms. Files
needing Ahmed's signed-in Chrome to upload (unchanged this round,
still awaiting his laptop): `.github/workflows/build.yml`,
`.github/workflows/codeql.yml` (`.github/dependabot.yml` travels
with them), and the `icon.icns` binary via Chrome or another
verified binary route; everything else is plain-text push.

## Round-29 fix batch (23 Dec 2026, local only, unpushed)

From `AUDIT-2026-12-23-round29-code.md` (one confirmed medium,
six confirmed small families, cheap riding suspects; completeness
clean; Rust front clean — Benha guard closed by full
`Script=Arabic` + Unicode 18 + NFKD enumeration in the audit
itself). Six parallel batches with non-overlapping file ownership,
then coordinator review; no contract gap found in review (full
suite green first run). No push/commit, no download link before a
clean round-30 re-audit from scratch + green CI on all three
platforms. Documented accepted limits (dataflow/non-literal
wrapping, round14 twin lag, homoglyphs/بنهى, invoke suspect,
window-state residual — Ahmed's pending decision) untouched.
Note carried from the audit: adjacent path/duplicate-key and
workflows/CSP/ACL/updater mutations were not executed in round 29
after repeated system refusal (structural reading sound, no claim
beyond that); not retried in the same form in this batch.

- **Medium — JS disable by literal identity, direct siblings**
  (`tests/round12-ci.test.js`): one identity judgment inside
  `unwrapJsWraps` now covers class-field arrow/function
  (instance/static, field-over-method precedence as runtime),
  quoted-name class method (incl. static/async/get and quoted
  field), private method through a public wrapper (unified
  `this.#m()`/`this.m()`/`this.#t` resolution; object-literal
  `this` sibling too), literal class inheritance (superclass
  parsed whole first, members merged with runtime precedence;
  declared named super resolved with use-safety check), literal
  prototype identity (`Object.create`/`Object.setPrototypeOf`
  with target members overriding, and top-level
  `C.prototype.m=` / static `C.m=` read in statement order with
  refusal of any unmodelled mutation before use), `bind` on a
  literal method (one call reader: direct, `.bind(…).()`,
  `.call/.apply`), and awaited async identity (async identity
  refused un-awaited — Promise throws on `.skip` — and unwrapped
  awaited, incl. `await Array.fromAsync([test])`; conversion
  callback stays dataflow). 40 bad mutations (13 shapes ×
  skip/assert/process + object-`this`) and 30 green controls
  (foo twins, override precision, un-awaited async, throwing
  `[test].toArray()`, documented dataflow limits unchanged).
  Leftovers documented: conditional/computed/nested prototype
  assignment or assignment after use is refused unwrapping rather
  than guessed; non-literal/undeclared `extends` refuses the
  instance shape; `Object.create` descriptors argument refused;
  async generator not unwrapped as an awaited value.
- **Small 1 (product) — label edges, joiner/filler points**
  (`src/settings.js` only): the six combining
  joiner/subjoiner/conjoiner/filler points that are not
  default-ignorable (U+2D7F, U+1107F, U+11A47, U+11A99,
  U+11F42, U+16FE4) added explicitly to both edge classes of
  `trimLabelEdges`, inherited by built-in-label recognition,
  the search gate and `sentLocation` derivation through the
  shared function. Internal stays literal (`Par\u2d7fis`),
  final tanwin/tashkeel and visible marks stay as designed.
  Regression tests written first and seen failing (2 fail:
  padded built-in label stayed padded, padded Paris search
  reached Rust padded), then green: all six points both edges,
  derived padded, joiner-only label → `null`, English UI +
  Paris pair → «My current location · 48.8566, 2.3522»,
  padded «بنها، مصر» → «Benha, Egypt», padded search sent
  clean and named «Paris، France», joiner-only search refused
  `enterCityCountry`. Class closed by the audit's Unicode-name
  sweep; no open list remains in `\p{M}`.
- **Small 2 — offline identity family + `Iterator.from`**
  (`tests/offline.test.js`): unified literal-member identity
  judgment — private method/field/getter through public wrapper
  (instance/static, `this.m()`/`this.#m()`, object `this`),
  literal class inheritance (parenthesised or not, anonymous
  subclass, static, `super.m()`/`super.t`, correct override
  precedence), literal prototype (`Object.create` incl.
  descriptors form, `Object.setPrototypeOf`, `__proto__`
  literal, `Object.create((class{…}).prototype)`,
  `defineProperty`, `C.prototype.m=` arrow/bracket/static,
  `Object.assign(C.prototype,{…})`, function-constructor
  prototype and constructor `this.m=`), awaited async identity
  (`Array.fromAsync`, async method/arrow, `Promise.resolve`/
  `Promise.all`, spread of awaited), `Iterator.from([window])`
  in all shapes, and for-of/for-await over literal iterables
  incl. simple destructuring — judged on
  window/location/setTimeout/document/Reflect. Green controls:
  foo twins, foo overrides, un-awaited async, throwing shapes,
  empty/foo for-of, `Object.assign` not carrying prototype
  members, descriptor own-only, `Reflect.setPrototypeOf`
  boolean, documented dataflow (alias, `Object.values/entries`,
  named base class, variable-bound class, generic awaited call).
- **Small 3 — offline adjacent submit names**
  (`tests/offline.test.js`): `submit` pinned as a member name on
  any receiver (dot/bracket/compound/bound/optional/call-chain/
  Reflect-key, incl. `document.forms[0]`/`namedItem`/
  `querySelector('form')`/`getElementsByTagName('form')[0]`;
  prior green `obj.submit()` controls moved to caught with a
  documented round-29 decision comment, as `requestSubmit`
  before it); `document.forms[…]` (incl. `namedItem`/`item`/
  named form, bracket/compound/bound action key,
  `Object.assign` form) judged a certain form receiver for
  `action=`, with `querySelector('form')`/
  `getElementsByTagName('form')[0]` siblings; `.ping=` banned on
  any receiver (bracket/compound/bound/`Object.assign`).
  Green stays: object key/method definition/label named submit,
  reading `.action`, `querySelector('div').action=`,
  `obj.action=`, `el.dataset.ping=`, `cross-fade`/`image`
  string-only, `fonts.load` alone, deprecated attributes,
  generic `.data=/.action=/.poster=` on a plain object,
  `el.style.background`, shipped code. Note: generic
  `.background=` was already caught since round 25 and stayed
  caught (greening it would weaken a standing test);
  `el.style.background`/`el.dataset.background` are the green
  controls.
- **Small 4+5 — contracts: prototype/async/`Iterator.from`,
  array destructuring, adjacent literal extraction, expression-
  name shadowing** (`tests/round16-contracts.test.js`): literal
  prototype tracking in `parseValueCandidates`
  (`Object.create({m(){return tauri}}).m()`,
  `Object.setPrototypeOf`, `({__proto__:{m…}}).m()`,
  `C.prototype.m=` registry incl. `defineProperty`/`assign` on
  the prototype and `getPrototypeOf(new C())`); inherited
  member marked `inherited` — calling/reading through it
  extracts the bridge and is caught, while assigning the final
  member only shadows on the child and stays green
  (`Object.create(tauri).event={}` etc. as required). Async
  identity is a `promise` candidate unwrapped only by `await`
  (awaited `Array.fromAsync`/async method, `Promise.resolve`
  sibling; un-awaited green). `Iterator.from([tauri])` is a
  literal iterator (for-of, `next().value`, `toArray()`,
  spread). Array destructuring generalised from round-28 for-of
  binding to general name/path binding over literal candidates:
  `const [x]=[tauri]`, `[[x]]`, `[,x]=[foo,tauri]`, Set/
  Iterator.from sources, destructured defaults (`[x=tauri]=[]`,
  `{a:x=tauri}={}` — default not taken when a certain value
  exists), destructuring assignment, destructured default
  parameter (function/method/class/arrow), destructured catch
  (array and object forms, plus plain catch/default-parameter
  siblings); scope bounded to block/function body/catch body,
  name reuse after the block green. Adjacent literal extraction:
  functional `[Symbol.iterator]` property, `Reflect.get` on a
  literal, `Object.defineProperty(s)`/
  `getOwnPropertyDescriptor(s)`/`Reflect.getOwnPropertyDescriptor`
  on a literal (value and getter), `Object/Reflect.getPrototypeOf`
  on `__proto__`/`setPrototypeOf`/`Object.create`;
  `Object.create(null,{a:{value:tauri}}).a` stays green as the
  documented dataflow limit, exactly as required. Expression-name
  shadowing read in the shadow scan (`(function tauri(){})`,
  `(class tauri {})`, `const f=function tauri(){}`,
  `const C=class tauri {}`, async/generator/`__TAURI__` forms;
  a method named `tauri` stays a green property name). Riding
  leftovers closed: rest binding (`const [...x]=[tauri];
  x[0].event={}` and for-of form; `x[0]={}`/`x.event={}` on the
  copy stay green), member target in a loop
  (`for (o.x of [tauri]) o.x.event={}`), and `Object.assign` on
  the bound var (with defineProperty/freeze/setPrototypeOf
  siblings; `Reflect.set` stayed caught). ~73 synthetic
  mutations, ~46 green controls, 31 end-to-end insertions inside
  the IIFE before `init()` in the real `app.js`/
  `settings-app.js` caught in both windows. Contracts stay
  literal: widget 16 / settings 23 / handler 32, emit = listen.
- **Small 6 — Cargo.lock edge suspect, resolved executably**
  (`tests/round13-ci.test.js` only; `Cargo.lock` untouched):
  each shape tried on `/tmp` copies with
  `cargo metadata --locked --format-version 1` (cargo 1.100.1;
  unmutated control exit 0, lock byte-identical). Extra edge
  `adler2→serde` and deleted transitive edge `cssparser→itoa`
  both exit 101 (`cannot update the lock file ... because
  --locked was passed`) — a standing loud wall, since every CI
  cargo call carries `--locked` and without it cargo rewrites to
  the true graph instead of building the edited one. Silently
  accepted (exit 0, resolve graph identical): duplicated
  dependency line in the root, duplicated transitive line,
  name/qualifier duplicate (`"serde"` beside `"serde 1.0.230"`),
  extra header comment, empty multi-line `dependencies` list on
  a leaf. Those are closed by a new canonical-shape gate
  `cargoLockCanonicalProblems`: the two generated header lines
  literally first, zero comments anywhere else, `dependencies`
  only in non-empty multi-line form (inline/empty refused, no
  duplicate list in one package), zero duplicated dependency
  line in any package by literal and by name. No full edge table
  (1767 edges / 514 packages) added: the extra/deleted edge is
  already refused loudly by cargo, so a table would duplicate a
  standing wall at real dependabot friction; dependency order
  stays unpinned by design, and dependabot edge changes stay
  reviewed via round14 `ALL_FLOORS` + the lock diff itself.
  9 synthetic mutations all CAUGHT; green controls: real lock,
  simulated dependabot bump, root dependency reorder.
- **Riding — round14 twin mirrored to round-29 shapes**
  (`tests/round14-ci.test.js`): literal identity family
  (class-field arrow/function instance/static, quoted/computed
  class method, `bind`/`call`/`apply` on literal method, private
  method/field through public wrapper, literal inheritance,
  literal prototype incl. `C.prototype.m=`, awaited async
  identity and awaited `Array.fromAsync`, `Iterator.from`
  shapes incl. drop/take/bracket/globalThis/Set carrier) judged
  on window/document/location/setTimeout/frames; submit names
  (`submit` pinned on any receiver incl. bound key, forms/
  namedItem/querySelector/getElementsByTagName shapes,
  `document.forms[…].action=` and siblings, generic `.ping=`);
  and the gates report's twin pass-throughs `el.href=u` /
  `buttonEl.formAction=u` now caught generically, with the
  shipped `a.href = URL.createObjectURL(blob)` green by exact
  exception. Two prior green `obj.submit();` controls moved to
  caught with comments in both places. Note: generic
  `.background=` on a plain object stays caught in the twin as
  since round 26 (greening it would weaken a standing test);
  green controls are `el.style.background='red'` and
  `el.dataset.background=u`. Documented twin limits remain
  (regex without placeholder scanner — stricter on
  comment/string-spelled forms, first-level html/js only, sink
  family partly offline-only, dataflow; identity patterns
  require immediate use after the literal definition, immediate
  for-of statement, parenthesised await). offline stays the
  primary gate.

Final verification on this machine, literal, by the coordinator:
`npm run check` **626/626 pass, 0 skipped** (was 618; +2
round13-settings, +2 offline, +1 contracts, +2 round13-ci,
+1 round14, round12 mutations inside its existing tests);
`cargo test --locked` **225/225 pass, 0 ignored** (unchanged;
no Rust changed this round);
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here (no MSVC/Xcode); real-device behaviour and first
CI/tag remain unverified. No download link before a clean round-30
re-audit from scratch + green CI on all three platforms. Files
needing Ahmed's signed-in Chrome to upload (unchanged this round,
still awaiting his laptop): `.github/workflows/build.yml`,
`.github/workflows/codeql.yml` (`.github/dependabot.yml` travels
with them), and the `icon.icns` binary via Chrome or another
verified binary route; everything else is plain-text push.

## Round-30 fix batch (23 Dec 2026, local only, unpushed)

From `AUDIT-2026-12-23-round30-code.md` (one confirmed medium,
ten confirmed small families, cheap riding suspects; completeness
clean). Seven parallel batches with non-overlapping file ownership,
then coordinator review; one contract gap found and closed by the
coordinator (offline's new `assigned.only` member access was
flagged by the round-12 disable gate's `.only` pattern — renamed
to `allAssigned`). No push/commit, no download link before a
clean round-31 re-audit from scratch + green CI on all three
platforms. Documented accepted limits (dataflow/non-literal
wrapping, round14 twin lag, homoglyphs/بنهى, invoke suspect,
window-state residual — Ahmed's pending decision) untouched.
Note carried from the audit: workflows/CSP/ACL/updater and
adjacent path/duplicate-key mutations were not completed
executably in round 30 either (system refusal stopped the
workflows front; structural reading sound, no claim beyond that);
not retried in the same form in this batch.

- **Medium — JS disable by literal identity, direct siblings**
  (`tests/round12-ci.test.js`): one unified entries/descriptor/
  prototype reading with runtime precedence (own shadows
  prototype, constructor shadows field, `protoReplace` cancels
  what came before) now catches, on skip/assert/process paths
  together: static block assigning identity (`C.m=`/`this.m=`/
  `C.prototype.m=`, plus assign/define siblings inside the
  block), modelled constructor (no parameters: `this.m=`
  arrow, `Object.assign/defineProperty(this,…)`, and
  `return {m:()=>test}` as the whole instance; a constructor
  with parameters or an extra unmodelled statement is NOT
  modelled — it passes green as a documented dataflow limit,
  corrected in round 31 from this section's earlier "refused at
  use" phrasing, which overstated the gate), `super.m()` through a wrapper
  reading superclass prototype/static only (superclass own field
  not read through super — deliberate precision, green control),
  literal prototype (`__proto__` method with own winning in any
  order and computed `['__proto__']` staying own,
  `Object.create` descriptor with arrow/getter value,
  `defineProperty({},…)`, `defineProperty/defineProperties` on
  `C.prototype`, `Object.assign(C.prototype,…)` and static
  siblings on `C` itself), function-constructor
  (`C.prototype.m=function(){…}`, `this.m=()=>test`,
  `C.prototype={…}` reassignment; non-literal refused at use),
  instance prototype (`Object.setPrototypeOf(new (class{}),{…})`,
  `Object.create((class{…}).prototype)`,
  `Object.getPrototypeOf(new (class{…}))` — own field invisible
  through both prototype reads, green controls), awaited
  `Promise.all/race/any` on a literal (only at a real `await`
  with selection bound to the awaited value; un-awaited or
  `.skip` on the Promise itself stays green because it throws),
  and test options by class field (`new (class{ skip=true; })`
  and declared/inherited/`todo` siblings judged in options
  position only; `skip=false` and `static skip=true` green).
  81 mutations (23 shapes × 3 paths + 4 class-field options +
  5 process-neutralization + 3 static/Map.groupBy siblings) and
  65 green controls (23 `foo` twins + 42 explicit: skip=false,
  un-awaited async, documented dataflow limits — alias via
  variable/parameter, Proxy, `map/filter` callback extraction,
  `Object.values/entries/keys`, computed groupBy key,
  non-identity mapper, override precision choosing foo).
- **Riding suspects closed (round12)**: `process.exit`
  neutralization by `Object.defineProperty(process,'exit',…)`
  and `Object.assign(process,{exit:…})` (plus defineProperties,
  alias, container, `require('node:process')`) caught by path
  symmetry with assert, keyed on a literal exit key
  (`exit/kill/abort/exitCode`) on the exact process target
  (`Object.assign(process,{foo:1})` and
  `Object.assign(process.env,…)` green). `Object.groupBy`
  closed narrowly — mapper returning a fixed literal key
  (`x=>'a'`) with `.a[0]` selection, and `Map.groupBy(...).
  get('a')[0]` sibling; computed/element-dependent key stays
  documented callback limit. `Array.fromAsync` mapper closed
  only for literal identity `x=>x`; non-identity mapper and
  un-awaited stay documented green.
- **Small 1 (product) — Egyptian blank label edges**
  (`src/settings.js` only): U+13441 FULL BLANK and U+13442
  HALF BLANK (`Lo` spacing fillers, no glyph — direct siblings
  of the Hangul/braille fillers trimmed since round 26) added
  explicitly to all three classes together — `hasVisibleContent`
  and both `trimLabelEdges` edge classes (edges alone would make
  the blank-only label `''` instead of `null`). Merged-label
  recognition, search gate and `sentLocation` derivation inherit
  via the shared functions: blank-padded merged label in an
  English UI with a Paris pair shows «My current location ·
  48.8566, 2.3522», padded Benha/derived shows «Benha, Egypt»,
  blank alone reads `null` and is refused in search, backup
  round-trip trims the padding, interior stays literal
  (`Par\u{13441}is`). Regression tests `round30 small1a/small1b`
  written first and seen failing (`'𓑁موقعي الحالي𓑁'` vs
  `'موقعي الحالي'`, `'𓑁Paris𓑁'` vs `'Paris'`) before the fix.
  Excluded with evidence stay visible/untrimmed: the seven `Po`
  gap fillers, U+2420/U+2422, final tanwin, leading acute,
  virama. Suspects U+303F and U+1DA7F/U+1DA80 not added — no
  evidence their glyph is blank; documented, cheap to settle by
  a glyph check later.
- **Small 2 — offline literal identity siblings**
  (`tests/offline.test.js`): static block in its three forms
  (plus `this.prototype.m=`, bracket key, assign/define/
  Reflect.set siblings inside the block, anonymous form; JS
  precedence honoured — later static field shadows the block,
  block beats earlier static method), constructor returning a
  literal object (class/function/anonymous, value/arrow/
  `Object.create`; return beats prototype methods, `foo` return
  shadows a window method and stays green; non-literal/
  conditional return refused rather than guessed),
  `C.prototype={…}` reassignment for class and function and
  `C['prototype']=` (wipes prior props; later assignments add
  to the replacement — honesty note: a real class `prototype`
  is non-writable so that spelling does not execute, the gate
  judges spelling, the function form is the executable one),
  `Object.create(Object.prototype,{m:{value:()=>window}})`
  caught with arrow and function alike (root cause was
  `Object.prototype` itself not known as a literal prototype
  argument; `window.Object.prototype` and bracket forms too),
  `Object.setPrototypeOf(new (class{}),{…})` and
  `Object.getPrototypeOf(new (class{…}))` (+
  `Reflect.getPrototypeOf`, own-field shadow, field invisible
  through getPrototypeOf), `Reflect.apply` on a literal method
  (rewritten internally to the equivalent `.call` form;
  `Reflect.construct` sibling too), and double `bind` (plus
  bind+call/apply, accumulated preset args,
  `this.m.bind(this).bind(null)()`). Judged across receivers:
  window/location in network, setTimeout in decoder,
  document/Reflect in HTML sink. Green controls: `foo` twins
  per family, documented limits unchanged (named base class,
  `const [x]=[window]` alias). Riding `Object.groupBy` closed
  narrowly (literal sync callback returning a fixed primitive
  key over literal elements; element-reading callback, different
  key, non-literal elements stay green — general callback limit
  not opened).
- **Small 3 — offline deterministic submit**
  (`tests/offline.test.js`): `formEl.action=u`/`myForm.action=u`/
  `formElement.action=u` caught (plus `loginFormEl`/
  `myFormElement`, bracket, compound/bound key,
  `Object.assign(formEl,{action:u})`; the name must say form in
  camelCase — `obj.action`, `divEl.action`,
  `platform.action`/`myPlatform.action` green by design, action
  read and `dataset.action` and `==` green), and deterministic
  link click caught (`document.links[0].click()` plus
  item/namedItem/named access/`document['links']`,
  `querySelector('a').click()` plus `querySelectorAll`, `a[href]`
  selector, last compound in `div > a`, `area`,
  `getElementsByTagName('a')[0]` plus NS, bracket click,
  `.click.call/.bind()()`, grouped receiver).
  `querySelector('div').click()`, `a > span`, selector list
  `div,a`, generic `a.click()`, retrieved-but-uncalled click
  green. Excluded with evidence stay green and tested:
  `Object.defineProperty(el,'ping',{value:u})`,
  `document.forms[0].method='get'` alone, and by analogy
  `defineProperty(formEl,'action',…)`. Two new tests: 63
  mutation shapes + 14 appended to the real shipped
  `app.js`/`settings-app.js` texts, 38 green controls, shipped
  texts themselves green.
- **Small 4 — contracts literal identity replaces bridge member**
  (`tests/round16-contracts.test.js`): static block body scanned
  for literal member assignments (`C.m`/`this.m` static,
  `C.prototype.m` instance, whole `C.prototype={...}`),
  constructor `this.<member>` assignments define literal members,
  `super.<member>` inside a literal method/getter/field replaced
  in place by the literal superclass member chained through the
  superclass's own super context with nested-class bodies skipped,
  functional descriptor values (arrow/function/getter) in an
  `Object.create` descriptor map judged as the literal identity
  itself, and `.prototype` read on a literal class/function
  returns the literal prototype object with its registered
  members. Green controls stand: `foo.event={}`,
  `Object.create(tauri).event={}` (child shadow inert), `foo`
  twins of all five shapes.
- **Small 8 — contracts `emit_str*` family**
  (`tests/round16-contracts.test.js`): `emit_str`/`emit_str_to`/
  `emit_str_filter` joined `siteRe` and the orphan-word scan in
  `analyzeRustEmit` at the same event-argument positions
  (`emit_str_to` second argument). The audit's three synthetic
  forms now count like their siblings (times-updated 4,
  stop-adhan 5), an unheard event by any of them is caught, an
  orphan `app.emit_str` reference is caught; green controls:
  shipped emit replaced by the equivalent `emit_str`/
  `emit_str_to`/`emit_str_filter` spelling stays `problems: []`
  with counts literally `{settings-changed:1, times-updated:3,
  stop-adhan:4}`.
- **Small 9 — contracts `Promise.try` / `new Promise` executor**
  (`tests/round16-contracts.test.js`): `Promise.try(<literal
  function>)` is a promise candidate carrying the literal
  function's return, unwrapped by `await` only — all three
  forms (`()=>tauri`, `async()=>tauri`,
  `function(){return tauri;}`) caught awaited in both windows;
  `new Promise(r=>r(tauri))` carries the literal resolved value
  from the literal executor, unwrapped by `await` only.
  Un-awaited stays green, `foo` controls green, general callback
  limit (`Promise.then`/`map`/`find`) stays documented green
  with controls. Riding: Rust-side listening pinned to zero —
  `app.listen("x-event",|_|{})`, `app.once(...)`,
  `app.unlisten(1)` added to `lib.rs` are caught, with
  `listen_any`/`once_any` siblings from the same trait; pinned
  so the shipped `std::iter::once` (not a method call) and
  comment/string prose stay green. Contracts batch totals: 45
  caught mutations, 22 green controls, contracts literal in
  every end-to-end mutation (widget 16 / settings 23 /
  handler 32, emit = listen). Remaining documented: direct-value
  `Object.create` descriptor (`Object.create(null,{a:{value:
  tauri}}).a`) stays the documented descriptor-map limit;
  `Promise.try` with an extra argument and non-literal
  executor/resolve value stay dataflow limits; bare `super(...)`
  in a constructor is not substituted (not an audited shape).
- **Small 5 — Benha guard conjoiner/filler points (Rust)**
  (`src-tauri/src/cache.rs`): the six round-29 JS points
  (U+2D7F, U+1107F, U+11A47, U+11A99, U+11F42, U+16FE4) added
  explicitly to `is_stripped` inside `is_benha_identity` only,
  with the asymmetry documented in the function comment;
  `Location::validate` not widened at all. Regression test
  `round30_benha_cache_guard_conjoiner_filler_points`: 24 shapes
  (6 points × city suffix / interior / country suffix / Latin)
  all read Benha identity, pass `validate`, display
  «بنها، مصر», are refused with Aswan coordinates and with no
  coordinates, and pass with Benha coordinates; controls: plain
  Benha unchanged in all three cases, old Alexandria without
  coordinates accepted, بنهى/بنهي and Cyrillic homoglyph not
  Benha identity (far homoglyph cache passes as accepted limit),
  Thai name with ZWSP passes `validate` and is not Benha.
  Documented forced touch in `aladhan.rs`: `expected_coords` is
  private to that module, so a test-only
  `round30_expected_coords_conjoiner_filler_benha_forms` was
  added there (24 shapes return `Some((30.4668, 31.1848))`,
  بنهى/بنهي/homoglyph return `None`); zero production change in
  aladhan, reason documented inside the test.
- **Small 6 — Arabic Standard Time (Rust)**
  (`src-tauri/src/lib.rs`): `"Arabic Standard Time" =>
  "Asia/Baghdad"` per CLDR/Microsoft (was Asia/Riyadh), with an
  explanatory comment; `Arab Standard Time => Asia/Riyadh` and
  `Arabian Standard Time => Asia/Dubai` unchanged. Regression
  assertions for all three beside the existing Egypt/Customized
  assertions.
- **Small 7 — dedupe identity on empty→confirmed timezone
  (Rust)** (`src-tauri/src/lib.rs`): chosen fix is the report's
  alternate key — `prayer_dedupe_alternate_key` returns the same
  saved place's key computed with an emptied timezone (None when
  no saved place or timezone already empty),
  `dedupe_marker_matches_any` accepts it in the saved marker,
  and `claim_dedupe_inflight_scoped` refuses a claim whose
  alternate key is held in-flight (covers an empty-timezone claim
  whose marker save failed and stayed retained). Wired into all
  three consumers together: reminder (`send_reminder`, iftar
  form too), adhan (`claim_adhan_dedupe`), prayer notification
  (`send_prayer_notification`); the version-update claim (not a
  prayer) untouched. Round-12 intent preserved (known→known
  timezone change for the same place matches neither the new key
  nor the empty alternate, so it re-scopes); round-13 intent
  (same place one identity, provisional device timezone already
  stable) unchanged. Deliberate behavioural note: an
  empty-timezone marker counts for any confirmed timezone of the
  same place/prayer/day (the unknown may be it), so no re-fire
  after confirmation. Regression test
  `round30_dedupe_empty_timezone_then_confirmed_same_place`:
  empty/confirmed keys differ and the alternate equals the empty
  key literally (plain and iftar forms), end-to-end adhan claim
  under the empty key then Africa/Cairo confirmation for the
  same coordinates/prayer/day refused second (`already`),
  retained empty in-flight blocks the confirmed claim, a real
  move to Riyadh still claims, known Cairo→Riyadh change at the
  same coordinates still claims. Reminder/notification share the
  same helpers (wired in code; end-to-end test on adhan plus
  helper level).
- **Small 10 — npm audit expiry date pinned literally**
  (`tests/round14-ci.test.js`; `build.yml` untouched):
  `auditGateProblems` now refuses any
  `npm-audit-nonblocking-expires` marker other than `2027-01-15`
  literally, with a message naming the drifted date and asking
  for promotion to blocking or moving date and pin together in a
  deliberate review; the promotion path (removing
  `continue-on-error`) stays green. Synthetic mutations added:
  in-window drift `2027-01-31` (which passed both tests before),
  `2027-01-01`, `2027-02-01`, `2999-01-01` — all caught at
  `2026-12-23`, real date green.
- **Riding — round14 twin mirrored to round-30 shapes**
  (`tests/round14-ci.test.js`): literal identity family (static
  block three forms plus function/direct-value/anonymous-class
  siblings; constructor arrow `this.m=` and literal-object
  return arrow/method/value; `super.m()` through a wrapper on a
  literal base — method/arrow field/getter/direct field, with
  and without parens, anonymous subclass; `__proto__` method and
  siblings; `Object.create` descriptor arrow value plus
  function/direct/get and `defineProperty`/`defineProperties`
  on prototype, class and literal object; `Object.assign` on
  prototype/class; function-constructor `this.m=` and
  `C.prototype={` reassignment forms, `C.prototype.m=` already
  caught since round 29; `setPrototypeOf` on instance
  anonymous/named; `Object.create((class{…}).prototype)` and
  `Object.create(C.prototype)`; `getPrototypeOf(new C())`
  anonymous/named; awaited `Promise.all/race/any` on a literal
  incl. `[0]`/`.at(0)`/`.pop()` extraction, allSettled
  `[0].value` sibling, bracket/globalThis/Set spellings;
  `Reflect.apply` on a literal method spelled explicitly rather
  than resting on the twin's blanket `Reflect.` ban; double-plus
  `bind` on a literal method object/class instance/static, dot
  and bracket) judged on window/document/location/setTimeout/
  frames; deterministic submit 30 (`formEl`/`myForm`/
  `formElement.action=u` dot/bracket/compound/bound key;
  deterministic link click `document.links[0].click()` plus
  item/namedItem/named property, `querySelector('a').click()`
  plus querySelectorAll, `a[href]` selector, without
  `document.` too, `getElementsByTagName('a')[0].click()` plus
  NS, bracket/compound/`?.`/call-apply-bind on click). Green
  controls stand and are proven: `obj.action=u`, `el.action=u`,
  `querySelector('div'/'article').click()`, generic `a.click()`
  (shipped), `a.href = URL.createObjectURL(blob)`, action/click
  reads without assignment/call, `foo` twins per identity
  family, un-awaited Promise and unparenthesised await,
  dataflow limit (alias via variable, class bound to variable,
  use separated from literal definition, `Object.values`).
  100 synthetic mutations (82 identity + 18 submit) all caught,
  38 controls green, 3 appends to shipped `src/app.js` caught
  and both shipped app/settings texts green; pre-fix probe on
  `/tmp` confirmed every shape passed except `Reflect.apply` and
  `C.prototype.m=` already caught. Documented twin limits remain
  (regex without placeholder scanner — stricter on
  comment/string forms, blanket `Reflect.` ban stricter than
  offline; first-level html/js only; sink family partly
  offline-only; dataflow outside the scan; identity patterns
  require immediate use after the literal definition; form names
  beyond `formEl`/`myForm`/`formElement` unpinned here — offline
  decides any wider convention; generic `a.click()` documented
  limit stands). offline stays the primary gate.
- **Riding — Cargo.lock canonical formatting**
  (`tests/round13-ci.test.js` only; `Cargo.lock` untouched):
  silent formatting that passed the gate and that
  `cargo metadata --locked` accepts (exit 0) is now closed in
  the standing `cargoLockCanonicalProblems` gate with the shape
  cargo actually generates, verified first on the current lock
  (514 packages: header + `version = 4`, exactly one blank line
  before each `[[package]]`, no consecutive/internal blanks,
  ends with exactly one final newline, fields only in
  name/version/source/checksum/dependencies order — root meeqat
  without source/checksum — packages sorted by name then version
  semantically, windows-link 0.2.1 before 0.100.0 against
  lexicographic; current lock green as-is). Rules added: exactly
  one blank line before each `[[package]]` and no other blank
  line anywhere (extra between packages, inside dependencies,
  inside package fields, before the header) and no
  whitespace-only line; exactly one final newline (missing or
  trailing blank caught); field order as a subsequence (root
  without source/checksum and a git dependency without checksum
  stay legal; duplication caught by non-increasing index);
  package order by name ascending, same name by full semver
  comparison (numeric core + prerelease), not lexicographic.
  10 new synthetic mutations all caught (extra blank between
  packages, missing separator, blank inside dependencies, blank
  inside package fields, whitespace-only separator, trailing
  blank, missing final newline, checksum before source,
  adler2/aho-corasick swap, base64 version reorder), each
  verified to fire its intended message. Green controls: current
  lock `[]`, widened dependabot simulation (updater and reqwest
  version + checksum + root reference together, newest base64
  0.23.1→0.24.0 in place), root dependency reorder still green
  (dependency order inside a package unpinned by design), and the
  unmutated lock itself as the semver-order control. Deliberately
  not imposed, documented in the gate comment so a legal lock
  cannot break: unknown package field ignored in ordering (a
  future cargo field gets reviewed instead of breaking a
  dependabot bump), non-`[[package]]` section (e.g.
  `[[patch.unused]]` cargo may legally generate) ends package
  context without failing while blank rules still apply, same
  name+version from two sources has no pinned tie-break,
  unparseable semver version skips the order check
  (`cargo --locked` refuses it loudly), and `version = 4` value
  unpinned (a future legal lock version). No full edge table
  added — the extra/deleted edge is already refused loudly by
  `cargo --locked`.

Final verification on this machine, literal, by the coordinator:
`npm run check` **632/632 pass, 0 skipped** (was 626; +2
round13-settings, +2 offline, +1 contracts, +1 round14,
round12/round13-ci mutations inside their existing tests);
`cargo test --locked` **228/228 pass, 0 ignored** (was 225;
+1 cache Benha guard, +1 aladhan expected_coords, +1 lib
dedupe);
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did not
compile here (no MSVC/Xcode); real-device behaviour and first
CI/tag remain unverified. No download link before a clean round-31
re-audit from scratch + green CI on all three platforms. Files
needing Ahmed's signed-in Chrome to upload (unchanged this round,
still awaiting his laptop): `.github/workflows/build.yml`,
`.github/workflows/codeql.yml` (`.github/dependabot.yml` travels
with them), and the `icon.icns` binary via Chrome or another
verified binary route; everything else is plain-text push.

## Round-31 fix batch (23 Dec 2026, local only, unpushed)

From `AUDIT-2026-12-23-round31-code.md` (one confirmed medium,
four confirmed small families, cheap riding suspects; completeness
clean; the mutations deferred since rounds 29/30 were all executed
in the audit itself and all caught). Five parallel batches with
non-overlapping file ownership, then coordinator review; one
contract gap found and closed by the coordinator (the contracts
batch's new groupBy reader used `Object.defineProperty` with a
non-literal key, which the round-12 disable gate flags in test
files — rewritten as null-prototype props + plain assignment,
own `__proto__` key preserved). No push/commit, no download link
before a clean round-32 re-audit from scratch + green CI on all
three platforms. Documented accepted limits (dataflow/non-literal
wrapping, round14 twin lag, homoglyphs/بنهى, invoke suspect,
window-state residual — Ahmed's pending decision) untouched.

- **Medium — JS disable, direct literal siblings of round 30**
  (`tests/round12-ci.test.js`): one shared assignment/identity
  reader now catches on skip/assert/process together: logical
  assignment `??=`/`||=` (resolved against the current member,
  so over a truthy prior it correctly does not apply; `&&=`
  only over an existing method), destructuring assignment
  (array/object/nested/default/holes/Set), certain control flow
  inside static block and constructor (`if(true)`, `try/catch/
  finally`, nested block, `while(true)`+break, `do…while(false)`,
  `for(;;)`, `switch(true)`, ternary, `true && (assign)`,
  comma), constructor returning a built container
  (`Object.assign({},{…})`, `Object.create(null,{…})`,
  `new (class{…})`, defineProperty/defineProperties,
  `Object.create({…})`, setPrototypeOf, freeze, `new D()` of a
  declared class, fromEntries, spread, getPrototypeOf, return
  inside `if/try`), `super['m']()`/`` super[`m`] ``/static and
  `this['m']()` bracket forms, tagged-template literal identity
  (empty/non-empty/interpolated bodies, function/method/bind
  forms, awaited async tag), awaited `Promise.try` (function/
  async/bracket/globalThis/argument forms), and
  `Array.fromAsync` with async identity mapper (`async x=>x`,
  `async function`, `async (x)=>(x)`, block body, plain
  `(x)=>(x)`, Set carrier; async groupBy key stays green as it
  must). Top-level siblings and a pre-existing spelling gap
  (`class C{} C.m=()=>process; C.m().exit(0)`) closed too.
  110 forms × 3 paths = 330 mutations, 110 automatic `foo`
  twins + 20 explicit green controls (skip=false, un-awaited
  async, constructor-with-parameter/extra-statement staying the
  documented unmodelled limit, logical-assignment precision,
  dataflow limits). Remaining documented: unknown-condition
  override refuses unwrapping and stays green (dataflow), and a
  pre-existing wider stripper gap — `` `x${test.skip('a')}y` ``
  passes because `stripJsNonCode` blanks the whole template
  including interpolation; documented in the `unwrapJsWraps`
  comment, not silently widened into a stripper rewrite.
- **Small 1 — offline literal identity** (`tests/offline.test.js`):
  `Object.freeze/seal/preventExtensions` as identity returning
  its argument, awaited `Promise.try`/`new Promise` executor,
  constructor `Object.assign/defineProperty/defineProperties/
  Reflect.set(this,…)`, `Object.assign(new (class{}),{…}).m()`,
  static/ctor logical/destructuring/`if(true)`/`try`/bare-block/
  `if(false)…else` certain statements with logical resolution
  against the prior literal value, `Map.groupBy` constant-key
  (key keeps its literal type), and fromAsync `(x)=>(x)` /
  `async x=>x` — judged on window/location/setTimeout/document/
  Reflect. 41 mutations + 19 green controls + 8 shipped-text
  appends; shipped app/settings green.
- **Small 2 — offline deterministic receiver, adjacent**
  (`tests/offline.test.js`): form-name convention widened
  (`form2/formA/formEl2/form_1/my_form/FORM` and siblings;
  `obj.action=` and form-inside-a-word names stay green),
  certain-tag selector judgement through `:is/:where`
  (`:is(a)`, `:where(a)`, `:is(a,area)`, `'a,area'`,
  `div > :is(a)`, `:is(form)` for `.action=`; `'a,div'` and
  `:is(div,a)` stay green — type not certain), and the riding
  suspect judged by symmetry and fixed: deterministic submit
  button click (`button/input[type=submit]`, `input[type=image]`)
  caught, documented in code; bare `button`/`input` and
  `button[type=button]` green. 26 mutations + 17 controls +
  6 shipped appends.
- **Small 3 — bridge contracts** (`tests/round16-contracts.test.js`):
  static-block and constructor scans now treat
  `Object.assign`/`Object.defineProperty`/`Object.defineProperties`/
  `Reflect.set`/`Reflect.defineProperty`/`setPrototypeOf` on the
  target itself (`C31`/`this`/prototype forms, wrapped spellings,
  multiple/spread sources, method/getter shorthand, inside
  `if`/`try`) as the literal member assignment; logical `??=`/
  `||=` (`&&=` only over an existing member) and destructuring
  assignment siblings; prototype registry outside the body,
  literal function-constructor body, `Object.assign(class C31 {},
  {…}).m31()`, and numeric-element call `[() => tauri][0]()`
  read by the same scans; fromAsync identity mappers
  (`async x=>x`, `(x)=>(x)`, block, function) plus
  `Array.from([tauri], x=>x)` caught awaited, non-identity
  mapper stays the documented callback limit; groupBy closed
  narrowly (constant literal key only, element-read key stays
  documented callback-extraction limit). 37 synthetic caught
  forms + 16 green controls + 12 end-to-end mutations inside the
  IIFE before `init()` in both real window texts, contracts
  literal in every mutation (widget 16, settings 23, handler 32,
  emit = listen). Outside a literal body
  (`class C31 {} Object.assign(C31,…)`) stays the documented
  dataflow limit, green and pinned.
- **Small 4 — Egyptian blanks in the Benha guard (Rust)**
  (`src-tauri/src/cache.rs`, tests in `cache.rs`/`aladhan.rs`):
  U+13441/U+13442 added explicitly to `is_stripped` inside
  `is_benha_identity` only, after the U+13430..=U+1343F range,
  with the asymmetry documented (JS learned to trim them in
  round 30, unmirrored here — the same asymmetry that produced
  round 30's small from round 29's JS fix); `Location::validate`
  not widened at all. Regression: 10 forms (probe's 8 +
  internal «بنه𓑁ا»/«بنه𓑂ا») are Benha identity, pass
  `validate`, display «بنها، مصر», refused at Aswan coords and
  with no coords, accepted at Benha coords; `expected_coords`
  companion returns `Some((30.4668, 31.1848))` for all 10,
  `None` for بنهى/بنهي/Cyrillic. Hangul/braille fillers stay
  the documented accepted limit, not stripped.
- **Riding — round14 twin mirrored to round-31 shapes**
  (`tests/round14-ci.test.js`): static/constructor
  assign/define/bracket/logical/destructuring/`if`/`try`,
  super getter/static/bracket, descriptor `get`,
  defineProperties/assign on literal/instance, groupBy and
  fromAsync in all mapper forms, nested `Promise.all`,
  tagged template all bodies, awaited `Promise.try`/`new
  Promise`, freeze/seal/preventExtensions identity, and the
  deterministic submit family (`form2/formA/formEl2/loginForm`
  and offline siblings, `:is(a)`/`:where(a)`/`:is(a,area)`/
  `area` click) — 162 mutations + 50 green controls in one new
  synthetic test, shipped texts green alone and caught with
  round-31 appends. `&&=` deliberately not mirrored (inert on
  an undefined member, green control). Twin limits documented
  as before (regex without placeholder scanner, first-level
  html/js only, sink family partly offline-only, dataflow,
  immediate-use-after-literal-definition).
- **Riding — Cargo.lock field spacing** (`tests/round13-ci.test.js`;
  `Cargo.lock` untouched): canonical field line pinned literally
  as cargo generates it — known fields exactly `field = "value"`
  / `dependencies = [`, dependency lines exactly ` "name",`,
  closing exactly `]`, root header exactly `version = 4` and
  present — so `name="adler2"`, extra/double spaces, tab
  separators, single quotes, trailing spaces, field indent,
  padded duplicate dependency line, `] `, `version=4`/
  `version = 4 `/silent bump to 5 are all refused. 26 new
  mutations; green controls: current lock, dependabot bump
  simulation, root dependency reorder (unpinned by design),
  unknown `future-field` documented abstention, legal
  `[[patch.unused]]` section.
- **Riding — MASTER wording**: round-30 section's "unmodelled
  body or parameters refused at use" corrected in place above —
  an unmodelled constructor passes green as a documented
  dataflow limit (offline catches it; round12 does not).

Final verification on this machine, literal, by the coordinator:
`npm run check` **636/636 pass, 0 skipped** (was 632; +2 offline,
+1 contracts, +1 round14, round12/round13-ci mutations inside
their existing tests); `cargo test --locked` **230/230 pass,
0 ignored** (was 228; +1 cache Benha guard, +1 aladhan
expected_coords); `cargo clippy --locked --all-targets --
-D warnings` clean; `cargo fmt --check` clean.
`cfg(windows)`/`cfg(macos)` did not compile here (no
MSVC/Xcode); real-device behaviour and first CI/tag remain
unverified. No download link before a clean round-32 re-audit
from scratch + green CI on all three platforms. Files needing
Ahmed's signed-in Chrome to upload (unchanged this round, still
awaiting his laptop): `.github/workflows/build.yml`,
`.github/workflows/codeql.yml` (`.github/dependabot.yml`
travels with them), and the `icon.icns` binary via Chrome or
another verified binary route; everything else is plain-text
push.

## Round-32 fix batch (23 Dec 2026, local only, unpushed)

From `AUDIT-2026-12-23-round32-code.md` + partials `-js/-gates/
-rust` (two confirmed mediums, four confirmed small families in
the unified report plus the gates partial's adjacent simples;
completeness clean). Seven parallel batches with non-overlapping
file ownership, then coordinator review. No push/commit, no
download link before a clean round-33 re-audit from scratch +
green CI on all three platforms. Documented accepted limits
(dataflow/non-literal wrapping, round14 twin lag, homoglyphs/
بنهى, invoke-without-timeout suspect, window-state residual —
Ahmed's pending decision) untouched; no new decisions in his
name. Workflow/CSP/ACL/updater/path sibling mutations were not
executed in round 32 (system refusal stopped the CI front;
structural reading sound, no stronger claim) and were not
retried in the same formulation in this batch.

- **Medium 1 — stripper template interpolation**
  (`tests/round12-ci.test.js`): `stripJsNonCode` keeps `${…}`
  interpolation as code (tagged/nested; skip/todo/assert/
  process/eval inside caught, `\${` stays prose), division vs
  regex by previous-token/brace-kind tracking (`{} / … / 2`,
  `x++`/`x--` read as division; block/function-declaration
  braces allow regex; ambiguous unclosed `/` fail-closed), and
  line comments end at the full LineTerminator set
  (`\n`/`\r`/U+2028/U+2029). 44 stripper mutations, green
  prose controls kept.
- **Medium 2 — literal-identity siblings** (same file):
  private static via public wrapper `C.#m()`, `super` in a
  `__proto__` object literal, `((x)=>x).apply(null,[test])`
  parameter identity, `(test?.valueOf())` — on skip/assert/
  process paths. 121 identity mutations; 23 end-to-end
  mutations on the real `tests/logic.test.js` all caught,
  clean text `[]`; 70 green controls.
- **Small 1 — settings.js mirror** (`src/settings.js` +
  `tests/round13-settings.test.js`, tests written first and
  seen failing): backup `__proto__` never becomes the
  settings prototype (null-prototype own-only copies; envelope
  location merge included; summary matches Rust; no global
  pollution), `tracking` sanitized like Rust
  `parse_tracking`+`clean` (real `YYYY-MM-DD` keys 2000..=2100,
  non-object days dropped before the 3660-day cap, strict
  `=== true` marks), `monitor_name` mirrors
  `clean_monitor_name` (space collapse, 128-char cap, unsafe
  display chars → `null`). 3 new tests.
- **Small 2 — contracts bridge** (`tests/round16-contracts.
  test.js`): `scanJs` line-terminator + division/regex fixed
  like medium 1; `[tauri].map(x=>x)`/async-awaited/`flatMap`/
  `find(()=>true)`/`findLast` and nested
  `Promise.all/race([Array.fromAsync…])` judged; object-
  literal `super` and identity `.apply` judged. 16 named
  end-to-end mutations inside IIFE before `init()` in both
  real window texts caught, contracts literally
  16/23/32 with emit = listen; 46 unit mutations, 39 green
  controls (non-pure/non-literal callback, `.then`,
  `Object.values` stay documented limits).
- **Small 3 — Cargo.lock TOML siblings**
  (`tests/round13-ci.test.js`; `Cargo.lock` untouched):
  quoted/escaped keys, value escapes, `[[ package ]]`/
  `[["package"]]` headers (disguised header still opens the
  package context), extra root key — all refused; current
  lock, dependabot bump, root reorder, unknown-field
  abstention and legal `[[patch.unused]]` stay green.
  39 new mutations (83 total).
- **Small 4 — Benha saved_location guard**
  (`src-tauri/src/cache.rs`): `SavedLocation::validate`
  requires Benha-identity city records to carry coordinates
  within ±0.5° of (30.4668, 31.1848), mirroring the cache
  guard — covers new/normalized/import/load; other cities and
  free `Coords` identity unchanged. `Co`/`Cn` documented as a
  limit (undefined rendering, no stripping without evidence).
  1 new regression test.
- **Gates simples — offline** (`tests/offline.test.js`):
  adjacent literal identity (private static wrapper,
  `Object.assign(window,{})`, `Object.create(window)` /
  `setPrototypeOf({},window)` inherited open, bracket
  `Promise['resolve']`, `[].concat(window)[0]`, comment
  LineTerminators) and default-state submit button
  (`button:not([type])`, `button[type=""]`, `button[type=foo]`,
  `:where(...)`; bare/`type=button` green;
  `:-webkit-any`/`:-moz-any` judged, `[type=submit]`/`[href]`
  alone and `document.anchors` documented green). 2 new
  tests, shipped texts green.
- **Riding — round14 twin mirrored to round-32 shapes**
  (`tests/round14-ci.test.js`): deterministic + default-type
  submit click (incl. round-31 lag), literal identity
  (private static, object super, apply, `?.valueOf`,
  assign/create/setPrototypeOf, bracket Promise, concat),
  template-interpolation/division/comment-terminator code
  (incl. a real twin gap fixed: comment gaps ended at `\n`
  only), map/flatMap/find identity. 109 mutations + 42 green
  controls in one new test; twin limits documented as before.
- **Coordinator-found contract gaps, closed**: (1) the
  settings batch's new tracking fixture used an unquoted
  `constructor:` key, which the round-12 disable gate flags
  in test files — quoted. (2) Full-suite verification exposed
  a flaky pre-existing race: `adhan_dedupe_claim_is_atomic`
  intermittently saw two winners — a claim's marker load could
  straddle the winner's persist (load before rename, inflight
  check after the winner's claim dropped). All four dedupe
  claim blocks (reminder, adhan, prayer notification, update
  notify) now also hold `cache_lock` (persist takes it alone;
  lock order dedupe -> cache) across load + inflight insert
  in `src-tauri/src/lib.rs`; atomic test then 20/20.

Final verification on this machine, literal, by the coordinator:
`npm run check` **643/643 pass, 0 skipped** (was 636; +3
settings, +2 offline, +1 contracts, +1 round14, round12/
round13-ci mutations inside their existing tests);
`cargo test --locked` **231/231 pass, 0 ignored** (was 230;
+1 cache saved-location guard; one earlier full run failed
the flaky atomic-claim test above, fixed and re-verified);
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did
not compile here (no MSVC/Xcode); real-device behaviour and
first CI/tag remain unverified. No download link before a
clean round-33 re-audit from scratch + green CI on all three
platforms. Files needing Ahmed's signed-in Chrome to upload
(unchanged this round, still awaiting his laptop):
`.github/workflows/build.yml`, `.github/workflows/codeql.yml`
(`.github/dependabot.yml` travels with them), and the
`icon.icns` binary via Chrome or another verified binary
route; everything else is plain-text push.

## Round-33 fix batch (23 Dec 2026, local only, unpushed)

From `AUDIT-2026-12-23-round33-code.md` + partials
`-js/-gates/-rust/-ci` (one confirmed medium, six confirmed
small families, one riding suspect; completeness clean).
Six parallel batches with non-overlapping file ownership,
then coordinator review. No push/commit, no download link
before a clean round-34 re-audit from scratch + green CI on
all three platforms. Documented accepted limits
(dataflow/non-literal wrapping, round14 twin lag,
homoglyphs/بنهى and Co/Cn, invoke-without-timeout suspect,
window-state residual — Ahmed's pending decision) untouched;
no new decisions in his name. The workflow/CSP/ACL/updater
mutations deferred in round 32 were executed in the round-33
audit itself (light formulation) and all caught.

- **Medium — literal identity, two new channels**
  (`tests/round12-ci.test.js`): tagged template returning its
  interpolation (`((s,...v)=>v[0])\`${test}\`.skip(...)` and
  method/static/`(s,v)=>v`/`v[1]`/todo/assert/process
  sisters) and `Array.prototype.at/slice.call` on a literal
  array, both judged on skip/todo/assert/process paths.
  352 form mutations (40 tag + 48 prototype, x4 paths), 88
  foo counterparts + 24 green controls (dataflow limits
  `Object.values`, `[test].map(x=>x)`,
  `Array.prototype.map/filter/find.call` stay green);
  end-to-end on the real `tests/logic.test.js` clean `[]`,
  15 audit-form mutations caught.
- **Small 1 — rest of the settings.js mirror**
  (`src/settings.js` + `tests/round13-settings.test.js`,
  tests written first, 5 seen failing): unsafe text
  (shortcut with control/bidi emptied, dedupe keys dropped
  over 64 bytes/unsafe/whitespace, error texts stripped and
  capped at 300 chars, whitespace-only -> null); envelope/
  saved location precedence and validity (present-but-
  invalid envelope rejects the whole backup like Rust
  `invalid_backup_location`, envelope beats `saved_location`,
  `settings.location`/label/coords/timezone ignored, incomplete
  or Benha-far saved record dropped whole); integer types
  (`Number.isInteger` + raw-lexeme scan so JSON `5.0` drops
  like serde `as_i64/as_u64`, `version:1.0` refused, lone
  surrogate refused). 6 new tests. Documented mirror
  remainder (dev path only; Rust is the shipped wall):
  `validTimezone` is Intl+shape, not Rust's exact IANA list
  (case/alias forms pass); Benha identity covers core forms,
  not Rust's full display folding; the confirmed-zone
  country mismatch (small 5) is not mirrored in JS; a bad
  `saved_location` drops (parse_saved_location reference)
  rather than erroring like the strict import path.
- **Small 2 — offline channels + formaction**
  (`tests/offline.test.js`): tag-returning-interpolation,
  `Array.prototype.*.call` and `Function.prototype.*.call`
  literal identity judged on window/location/setTimeout/
  document/Reflect. Riding suspect judged FIXED by path
  symmetry: `button[formaction]`/`input[formaction]` alone
  flag as submit clicks (the selector names a control
  carrying the submission URL; `type=button/reset` and text
  input beside it stay green, `[formaction]` alone green).
  58 mutations, 26 green controls, shipped texts green
  alone and caught with 4 appended forms each.
- **Small 3 + 6 — contracts bridge**
  (`tests/round16-contracts.test.js`): the same channels
  plus `[].concat(tauri)[0]` and rest/default/pattern
  parameter identity invoked in place
  (`((...a)=>a[0])(tauri)`, `((x=tauri)=>x)()`,
  `(({a})=>a)({a:tauri})`, `(([x])=>x)([tauri])`, call/
  apply/bind/Reflect forms) judged in both windows.
  18 named end-to-end mutations in both real window texts +
  69 unit mutations, 30 green controls (`Object.create/
  setPrototypeOf` child writes stay green by right);
  contracts literally 16/23/32, emit = listen.
- **Small 4 — round14 twin spelling + mirror**
  (`tests/round14-ci.test.js`): semicolon optional in the
  round-32 identity patterns (private static, object super,
  literal getter flag semicolon-less), CSS-escaped and
  string-concatenated selectors and `:-webkit-any(a)`
  judged, round-33 channels mirrored (tag, Array/Function
  prototype, concat, rest/default/pattern) on the twin
  receivers. 146 mutations + 50 green controls in one new
  test; twin limits documented as before.
- **Small 5 — confirmed-zone country mismatch**
  (`src-tauri/src/cache.rs` + `lib.rs`): a city record whose
  confirmed (non-provisional) timezone's known country
  contradicts the identity country (Benha + Asia/Riyadh) is
  now refused in `SavedLocation::validate` itself — the same
  door as the round-32 Benha guard — covering strict import
  validation (explicit `invalid_backup_saved_location`),
  load, save and cache; `normalized` shares the predicate,
  and `import_provisional_saved` refuses to launder a
  confirmed contradictory record by flipping it provisional.
  Provisional device guesses and unverifiable combinations
  stay accepted. 2 new regression tests.
- **Coordinator-found contract gaps, closed**: (1)
  `tests/round11-settings.test.js` still expected a present
  array envelope location to be ignored; it now expects the
  round-33 explicit rejection. (2) The settings batch's
  `validTimezone` used `new Intl.DateTimeFormat`, which
  throws on a non-constructor Intl shim and dropped every
  zone in the round-6 harness (tracking day fell back to the
  device zone); it now calls `Intl.DateTimeFormat(...)`
  without `new`, valid for real Intl too. (3) The twin's
  formaction comment claimed offline judged
  `button[formaction]` green, but offline fixed it this
  round; mirrored in the twin (`button/input[formaction]`
  alone flag, `type=button/reset` and text-input forms
  green; a CSS-escaped formaction spelling stays a
  documented twin bound) and the comments corrected.

Final verification on this machine, literal, by the
coordinator: `npm run check` **652/652 pass, 0 skipped**
(was 643; +6 settings, +1 offline, +1 contracts, +1
round14, round12 mutations inside its existing test);
`cargo test --locked` **233/233 pass, 0 ignored** (was 231;
+1 cache, +1 lib confirmed-zone guard);
`cargo clippy --locked --all-targets -- -D warnings` clean;
`cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did
not compile here (no MSVC/Xcode); real-device behaviour and
first CI/tag remain unverified. No download link before a
clean round-34 re-audit from scratch + green CI on all three
platforms. Files needing Ahmed's signed-in Chrome to upload
(unchanged this round, still awaiting his laptop):
`.github/workflows/build.yml`, `.github/workflows/codeql.yml`
(`.github/dependabot.yml` travels with them), and the
`icon.icns` binary via Chrome or another verified binary
route; everything else is plain-text push.

## Round-34 rare-family fix batch (23 Dec 2026, local only, unpushed)

Round-34 audit verdict: no critical/important/medium and no simple
with real product effect; three confirmed rare/detail families
remained. Ahmed explicitly chose closing them in one small batch
over documenting them as accepted limits, then upload + build. No
further audit round was ordered; the loop stopping rule (23 Dec)
governs from here.

- **Tag-body interpolation selection** (`tests/round12-ci.test.js`,
  `tests/offline.test.js`, `tests/round14-ci.test.js`): the tag
  reader now matches the direct-rest reader's width — `v.pop()`,
  `v.shift()`, `v.slice()[0]`, `v.concat()[0]`,
  `Array.prototype.at.call(v,0)`, `v[0]??foo`, `true?v[0]:foo`,
  destructure-body, `Object(v[0])`, `v[0].valueOf()` all flag on
  skip/todo/assert/process (round12), on window.open/fetch/
  location.href (offline), and mirrored on the round14 twin's
  receivers. Direct siblings closed and documented in comments
  (`||`, `false?:`, compositions, `[...v][0]` spread-reference
  fix, plain-param and direct-rest forms). 120+61+114 mutations,
  41+23+28 green controls, appends on the real
  logic/app/settings-app texts.
- **Bridge contracts** (`tests/round16-contracts.test.js`):
  `arguments` in a literally-invoked non-arrow function is bound
  to the same literal argument list as plain/rest/default/pattern
  params (array-like representation, so `arguments.at/pop` and
  missing-index forms stay green by right; nested non-arrow scopes
  keep their own `arguments`, nested arrows capture). Body locals
  derived in place from a bound source (destructure/plain/for-of)
  are read, closing the tag destructure-body form
  `((s,...v)=>{const [x]=v;return x})`${tauri}`` and
  `const [x]=arguments` in both windows; the plain alias limit
  (`const t=tauri; t.event={}`) stays green by design. The
  ambient-arrow tag form stays green by right (arrow has no own
  `arguments`; the window IIFEs take no arguments) — documented
  in code and test. 16 named end-to-end forms in both windows
  with contracts literally 16/23/32 and emit=listen, 74 unit
  mutations, 36 green controls. Remaining documented bound:
  setter invoked by member assignment still passes (pre-existing,
  outside the two families, not pinned green).
- **settings.js mirror** (`src/settings.js`,
  `tests/round13-settings.test.js`): JSON nesting now mirrors
  serde_json's real limit exactly (127 containers accepted, the
  128th rejected; string-aware linear scan before JSON.parse,
  same rejection for direct-object input, no uncaught throw at
  any depth). Trimming in the Rust-mirrored positions (saved
  timezone, normalizeShortcut, long-shortcut gate, plus
  parseShortcut, backupSummary shortcuts, error/dedupe blank
  checks, canonicalShortcut invalid shape) uses the Rust
  White_Space set via `rustTrim` — strips U+0085, not U+FEFF —
  reversing every literal FEFF/NEL case to the Rust reference.
  Intended `js_trim` positions (display name, city/country
  identity, collapseSpaces, dedupe `\s`, label edges) untouched
  and pinned by green controls. Tests written first and seen
  failing (2/2), then green; a maximal legitimate backup
  (3660 tracking days) still imports whole.

Final verification on this machine, literal, by the coordinator:
`npm run check` **657/657 pass, 0 skipped** (was 652; +2 settings,
+1 offline, +1 contracts, +1 round14, round12 mutations inside
its existing test); `cargo test --locked` **233/233 pass,
0 ignored**; `cargo clippy --locked --all-targets -- -D warnings`
clean; `cargo fmt --check` clean. `cfg(windows)`/`cfg(macos)` did
not compile here (no MSVC/Xcode); real-device behaviour and first
CI/tag remain unverified. Next step is Ahmed's: upload (text files
via push-files; `.github/workflows/build.yml`,
`.github/workflows/codeql.yml`, `.github/dependabot.yml` and the
`icon.icns` binary via his signed-in Chrome), green CI on all
three platforms, then the download link and his device test.

## CI per-platform build gate (23 Dec 2026, Ahmed's decision)

macOS runner capacity cancellations (Build #64, twice) skipped the
whole build matrix although Windows/Linux checks were green. Ahmed:
macOS need not block the build when no macOS runner is available.
`build.yml` restructured: each check leg uploads a
`check-passed-<platform>` marker artifact as its last step; the
build job runs with `if: !cancelled()` despite a failed/cancelled
sibling check leg, and each build leg first downloads its OWN
platform's marker — absent marker (own check red or capacity-
cancelled) fails only that leg. macOS still checks and builds
whenever a runner is acquired. Release safety unchanged: `sign`
needs the whole build matrix, so on a tag a missing platform
fails its build leg and sign/publish never run — no incomplete
release. Gates updated in the same batch (round10 conditional
allowlist, round11 shape + marker pins + mutations, round12 exact
step inventory). The workflow file itself still needs upload via
Ahmed's signed-in Chrome (no Workflows permission on the GitHub
App); gate tests + this note are pushed via push-files.

## Device-test defects batch (23 Dec 2026 evening)

Ahmed: program excellent; defects were (1) black rectangle left
behind while dragging, (2) second launch from Start flickering the
widget, (3) a framed black "Meeqat" window, (4) widget disappearing
while hovered after desktop right-click > Refresh, (5) city change
not changing displayed times. Root causes + fixes:
- Hover-unpin used HWND_BOTTOM, dropping the widget behind
  Progman/WorkerW (invisible while hovered, back on re-pin). Now
  inserted directly above the freshly-searched desktop icon host;
  re-pin re-searches WorkerW fresh (Refresh rebuilds the layer).
- Style repair now strips all frame bits (caption/thickframe/
  sysmenu/min/max) pinned and unpinned — never a framed window.
- show_window on an already-visible, non-minimized widget returns
  after style re-assert only; the unminimize/show/set_focus
  sequence fought style repair and flickered on second launch.
- Interaction thread invalidates the vacated screen rect on the
  desktop during drag/resize and after re-pin (black trail).
- Aladhan city endpoints return placeholder meta coordinates
  8.8888888/7.7777777 for every city (live-verified Benha/
  Alexandria/Cairo, 23 Dec 2026); trusting them poisoned the
  primary local engine. Placeholder is now absent everywhere:
  parse, saved-location validation (poisoned records drop), and
  cache load healing (days kept, coordinates cleared; Benha
  restores its known position). Screenshot times 05:16/06:49/
  11:54/14:41/17:00/18:23 are exactly Benha 23 Dec Egyptian
  method per Aladhan; Alexandria same day is 05:22/06:56/11:59/
  14:45/17:03/18:27, now pinned in --self-test.
