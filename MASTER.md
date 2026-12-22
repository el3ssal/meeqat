# Meeqat — ميقات · Development Master Record

Prayer-times desktop widget (Windows & macOS), public repo `el3ssal/meeqat`.
Name: **ميقات / Meeqat**, bundle id `com.el3ssal.meeqat`.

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
  tests). Rust owns fetch/cache/validation/window/tray. No duplicated
  algorithm.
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
  times + location tz + DST shift; Rust `claim_adhan` enforces
  toggles + persisted per-prayer/day dedupe before playback.
  Recordings (license file `assets/adhan-LICENSE.md`): regular =
  "Beautiful adhan" by Adam-synagda, CC0 1.0, Wikimedia Commons
  (2:34, format-converted only); Fajr = "Eid al-Fitr Fajr azan at
  Malmö Mosque" by Islamic Center Malmö (Besim Azemi), CC BY 3.0 via
  Commons/YouTube CC (license confirmed at source 2020-02-12 by
  YouTubeReviewBot), audio extracted + MP3, untrimmed (4:08, mosque
  ambience retained — Ahmed's ear is the verdict). Build guard
  fails if either MP3 is missing. At-prayer notification DEFAULT ON
  («حان وقت صلاة X — اضغط لإيقاف الأذان») with registered
  `stop-adhan` action button; body tap or button emits `stop-adhan`
  (plugin `on_action`, Rust-side, no capability permissions).
  OS limits (plugin docs): Windows reports clicks only while the
  toast is on screen, not from Action Center; no OS lets us pin the
  toast for the whole adhan. Always-available stop paths: tray menu
  «إيقاف الأذان», right-click menu (while playing), panel button,
  clicking the widget, Esc. 15-min reminder stays a separate
  opt-in, DEFAULT OFF. Asr school: default 0 standard/Egypt
  (`method=5&school=0`), 1 Hanafi selectable, refetch-first.
  **DST** («التوقيت الصيفي: تلقائي / مفعّل / معطّل», default auto):
  auto = location-tz rules via Intl (Aladhan times already in
  location tz); manual on/off = standard+1h / standard relative to
  auto for that date (`logic.js dstShiftMinutes`, standard = year's
  minimum Jan/Jul offset; no-DST zone: on=+1h, off=as-is), applied
  via `shiftDays` to display+countdown+reminder+adhan together,
  immediately, no refetch. Egypt Apr/Oct boundaries unit-tested.
  OS notification delivery/click + real playback unverified until
  Ahmed's PC test.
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
  next #f26d5b, hairline rgba(255,255,255,.16), pin bottom-right,
  grip bottom-left. External visual analysis Ahmed sent agrees;
  exact spec wins where they differ. Startup clamps a restored
  position into the current monitor so the grown window never starts
  off-screen). Position/size via
  `tauri-plugin-window-state` (explicit `save_window_state` on tray quit);
  scale in `settings.json`; location in `cache.json`. Single
  instance; tray show/hide + quit; close hides to tray.
- **Autostart + tray visibility (Batch 1.1, Ahmed 22 Dec 2026)**:
  autostart ON by default from first run via official
  `tauri-plugin-autostart` (pinned `"2"` like the other plugins),
  used Rust-side only — the frontend calls our own commands
  (`get_shell_state`/`set_autostart`/`set_tray_visible`/`hide_widget`/
  `quit_widget`), so NO autostart capability permissions are granted
  (capabilities unchanged, still minimal). Entry name `Meeqat`
  (Windows Settings → Apps → Startup / Task Manager → Startup apps;
  macOS LaunchAgent plist, the plugin builder default). Registration
  is attempted at startup only until it has succeeded once
  (`autostart_registered` in settings.json: first run / migration /
  retry after a recorded failure) — after that an OS-level opt-out
  (Windows Startup toggle, macOS Login Items) is never overridden,
  and an explicit in-app opt-out is enforced if a registration
  reappears. Every toggle verifies against the plugin's `is_enabled`
  query (autostart) or the `set_visible` result (tray; Tauri has no
  tray-visibility getter, so the last successful apply is recorded);
  failures persist as `autostart_error`/`tray_error` in settings.json
  and surface in the location panel + context-menu error line —
  never on the widget face. Settings writes go through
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
  frontend has no network of its own), `script-src/style-src 'self'`.
  No `innerHTML` with API/user strings (textContent only; the single
  innerHTML use is constant hand-written SVG icons). Dev URL params are
  gated to the plain-browser path and unreachable in the shipped app.
- **Icons**: final program icon supplied by Ahmed 22 Dec 2026
  (Kaaba, black/grey); he chose option B — his icon unchanged on an
  off-white rounded tile. Full set in `src-tauri/icons/` (icon.png
  512, 128x128@2x, 128x128, 32x32, icon.ico 16–256), sources in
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

- Rust compile/clippy/test verified in CI only (VM lacks Linux
  GTK/WebKit system deps; local cargo check/test/clippy block on
  `gdk-3.0` not found). `Cargo.lock` now generated locally.
- **Always-on-bottom unverified** on real Windows/macOS: clicking or
  dragging may raise the window until focus loss re-asserts it. It is
  not a true desktop-icon-layer (WorkerW) embed.
- Geolocation in WebView2/WKWebView may prompt or fail; the panel falls
  back to search. macOS Dock icon may show (no Accessory policy yet).
- No code signing (SmartScreen/Gatekeeper warnings expected), macOS
  builds are Apple Silicon only. Autostart registration appearing in
  Windows Startup/Task Manager, tray hide/show, tray-menu checkmarks,
  and second-launch-shows-widget are implemented but unverified until
  the real binary runs on Ahmed's PC. If the portable exe is moved
  after registration, the autostart entry still points at the old
  path until autostart is toggled off/on in Meeqat. Windows Dynamic
  registration mode: one elevated run may create an HKLM entry a
  non-elevated disable cannot remove (verify-after-toggle surfaces
  the failure in the panel). No uninstall cleanup of the Run
  entry/LaunchAgent — turn autostart off before uninstalling.

## What remains

1. Push Batch 1.1 to PR #1 branch `batch-1` (split workflow files via
   Ahmed's signed-in Chrome if changed — GitHub App lacks Workflows
   permission), monitor CI: first runs failed only on `cargo fmt`
   (fixed) then clippy `items-after-test-module` (test modules now at
   file ends in cache.rs/aladhan.rs; lib.rs has none). Obtain Windows
   installer + portable exe and macOS DMG artifacts.
2. Real-device test (his PC is the verdict; do not merge before):
   always-on-bottom feel, drag/resize, tray show/hide + menu
   checkmarks, autostart entry in Windows Startup/Task Manager +
   reboot test, right-click menu, second-launch regain-control with
   tray hidden, geolocation, Arabic font look, offline after first
   sync, restart persistence, cross-timezone search.
3. After his approval + merge: required CI check on ruleset,
   visitor-view repo check, release/launch only on his approval.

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
  Updater keypair generated: public key in tauri.conf.json; PRIVATE key
  OUTSIDE tree at ~/workspace/prayer-widget-updater-private.key (600).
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

- In-widget location panel REMOVED. Pin / right-click «الإعدادات» / tray
  «الإعدادات» open a SEPARATE settings window (`src/settings.html` +
  `settings.css` + `settings-app.js`): centered, ~70% x 72% of the
  widget's monitor (clamped 760..92% / 560..92%), NOT maximized,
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
