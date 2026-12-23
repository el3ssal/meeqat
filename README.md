# Meeqat — ميقات

A calm prayer-times widget that lives on your desktop (Windows, macOS & Linux).
Frameless, deep navy, interface in Arabic, English, Urdu, Indonesian,
Turkish and French, one job: show today's prayer times
and a live `HH:MM:SS` countdown to the next prayer.

![Meeqat](verification/wide.png)

*Verification render (embedded fallback data).*

## Features

- **One wide form** — all six times (Fajr, Sunrise, Dhuhr, Asr, Maghrib,
  Isha) in two columns, with the next prayer and countdown in the header
  pill. (A compact form existed in early development and was removed
  entirely on 22 Dec 2026 at the maintainer's decision.)
- **Live countdown** to the next of the five prayers, ticking every second.
  Sunrise is shown but is never the countdown target; after Isha the
  countdown targets tomorrow's Fajr.
- **Sits on the desktop** — frameless, transparent corners, no taskbar icon,
  below other windows. Drag it anywhere, resize with the corner grip or
  Ctrl+mouse-wheel. Position, size, and location are remembered.
- **Starts with your computer** — autostart is ON by default from the first
  run (Windows, macOS and Linux). Turn it off any time from the right-click menu on
  the widget or the tray menu («التشغيل مع بدء النظام»); Meeqat will never
  turn it back on by itself, and turning it off in your OS settings is
  respected too. To verify on Windows: **Settings → Apps → Startup** or
  **Task Manager → Startup apps** — look for **Meeqat**, shown as enabled.
  On macOS it registers as a Launch Agent (System Settings → General →
  Login Items shows background items). On Linux it registers an XDG
  autostart entry (`~/.config/autostart/`). Notes: if you move the portable
  Windows exe after registration, the startup entry points at the old
  path until you launch Meeqat once from its new location (it repairs
  the entry on startup) or toggle autostart off/on; running Meeqat
  once as administrator may create a machine-wide (HKLM) startup entry
  that a later non-elevated toggle-off cannot remove — Meeqat verifies
  after every toggle and shows the failure in the settings window
  instead of pretending it worked; uninstalling does not remove the
  startup entry/Launch Agent/autostart file, so turn autostart off
  before uninstalling
  if you want it gone.
- **Settings in their own window** — click the gear icon on the widget (or
  «الإعدادات» in the right-click / tray menu) and a large settings window
  opens centered on screen (about 70% of the monitor, not maximized),
  with native minimize/maximize/close and sidebar sections: Location &
  times, Adhan & notifications, Appearance & language, Ramadan &
  tracking, Shortcuts & backup, About & updates. It is non-modal: the
  widget keeps running behind it, you can click elsewhere freely, and
  every change applies to the widget immediately. Changes are never
  silently overwritten by a save that was already in flight: if you
  change another setting while a previous change is still saving,
  the newer change wins and is what gets stored. Rounded corners come
  from the OS window frame (Windows 11 and macOS round them; Windows 10
  and some Linux desktops may show square corners).
- **Tray icon** to show/hide or quit — and you can hide the tray icon
  entirely («إظهار أيقونة الشريط» in the right-click or tray menu). With the
  tray hidden you stay in control two ways: **right-click the widget**
  (show/hide, settings, autostart, tray icon, quit), or
  **launch Meeqat again** while it is running, which shows the widget
  without changing your tray preference. Single instance.
- **Location** — defaults to Benha, Egypt on first run. Change it from the
  gear icon (settings window): use your current location (Windows
  and Linux; on macOS the button is hidden because the webview does
  not support geolocation there — search instead), or search
  by city + country.
  No preset-city list. Current-location coordinates work offline
  too: they are saved, applied at once by the local calculation,
  survive a restart, and sync with Aladhan when the internet
  returns. Searching by city name still needs internet once (to
  resolve the name). Before the first sync for new coordinates,
  the timezone is taken from your device and is corrected from
  Aladhan on sync if it differs.
- **Local astronomical calculation** — prayer times are computed on-device
  (solar-position equations in `src/calc.js`, all supported calculation
  methods, Asr school, high-latitude rules: angle-based / one-seventh /
  middle-of-night), so Meeqat works for any place and date with no
  internet at all. When online it also syncs with the Aladhan API as
  verification/refresh and caches coordinates + times locally.
- **Calculation methods worldwide** — auto-selected by your location's
  country (Egypt → Egyptian General Authority `method=5`, Saudi Arabia →
  Umm Al-Qura, North America → ISNA, Turkey → Diyanet, Indonesia →
  KEMENAG, and more; unlisted countries use Muslim World League), with a
  manual override in the settings window. Asr calculation defaults to the standard
  (Egypt) school and can be switched to Hanafi; changing method or
  school is saved and applied immediately by the local
  calculation, online or offline (when online it also syncs with
  Aladhan), and never shows wrong-method times. Cached days are
  tied to the full identity they were calculated for — location,
  timezone, method, Asr school and high-latitude rule — so switching
  school or rule offline never leaves the previous setting's times
  on screen as if they were current.
- **Six interface languages** — Arabic (default), English, Urdu,
  Indonesian, Turkish and French, including the settings window, menus and
  notifications; Urdu/Arabic are RTL.
- **Ramadan mode** — auto-detected from the Hijri month (or forced
  on/off in the settings window): the header counts down to iftar (Maghrib) and
  suhoor end (Fajr), with an optional reminder 15 minutes before iftar.
- **Global shortcuts** — Ctrl+Alt+M show/hide, Ctrl+Alt+S stop adhan
  (editable in the settings window; leave a field empty to disable
  that shortcut entirely. Dangerous/system-reserved combinations
  (for example Ctrl+Shift+Escape or Ctrl+Alt+Delete) and using the
  same combination twice are rejected — in the settings window and
  again in the Rust core, so a dangerous combination arriving via
  an imported backup is refused too, never registered globally.
  Registration conflicts are shown there).
- **Settings backup** — export/import a versioned JSON file from the
  settings window, including your location, widget size and prayer
  tracking; import shows a summary (including the saved location's
  coordinates) and asks for confirmation before applying. Importing
  works offline too: saved coordinates in the backup are applied at
  once by the local calculation and sync with Aladhan when the
  internet returns. Local only.
- **Prayer tracking (optional, off by default)** — «صليت في وقتها؟»
  per-prayer checks for today, with today count, streak and 7/30-day
  percentages. Marking from the widget and the settings window at the
  same time merges per prayer, so neither mark is lost. Stored
  locally only, resettable, no account or cloud.
- **Multi-monitor** — choose which monitor the widget sits on in the
  settings window; the choice is remembered and restored, with primary fallback if that
  monitor is disconnected.
- **About + updates** — version, update check, releases, support and
  license in the settings window. Updates are signed and install in
  place (same folder, never a second program); Meeqat only notifies — installing
  always takes your click.
- **Redistribution welcome** — Meeqat is free and open source (MIT).
  Anyone may publish it on stores/platforms (e.g. Microsoft Store);
  the maintainer has no store accounts. Keep author + license.
- **Manual minute offsets** per prayer (-30..+30) to match your local
  mosque, applied to display, countdown, reminder and adhan.
- **Hijri date** shown quietly under the times, with a ±1 day
  adjustment for local moon sighting.
- **Themes + font size** — dark (the original look) or a calm light
  variant, and an independent font-size setting.
- **Linux build** — AppImage and .deb produced by CI alongside the
  Windows and macOS builds.
- **Adhan + notifications** — a full embedded adhan plays at each
  prayer time (Fajr has its own recording, with «الصلاة خير من النوم»),
  with a notification whose click / «إيقاف الأذان» button stops it.
  Per-prayer toggles (Fajr separate), volume, and master on/off live
  in the settings window; stop anytime from the notification, tray
  menu, right-click menu, settings-window button, clicking the
  widget, or Esc.
  An optional reminder 15 minutes before each prayer is separate and
  off by default. Four muezzin choices change the regular adhan;
  the Fajr adhan is currently one single recording shared by all
  four choices (no licensed per-muezzin Fajr alternative yet), so
  choosing a muezzin changes the regular adhan only.
  Recordings: see `assets/adhan-LICENSE.md` (five recordings:
  regular, KLCC and Asim Javed CC0; Fajr (Malmö) and Makkah
  CC BY 3.0; via Wikimedia Commons and archive.org).
- **Daylight saving** — «التوقيت الصيفي: تلقائي / مفعّل / معطّل» in the
  settings window. Auto follows the location timezone; forcing
  on/off moves displayed times, countdown, reminder and adhan to
  that timezone's daylight (maximum) / standard (minimum) offset
  for the year — not always by an hour (Lord Howe shifts
  30 minutes; Morocco's Ramadan negative DST is handled the same
  way) — immediately and without refetching.

## Data & privacy

Prayer times are calculated locally on-device. When online, the Rust
core also syncs with the [Aladhan API](https://aladhan.com/prayer-times-api)
over HTTPS for verification/refresh; the frontend itself has no
network access beyond Tauri IPC to that core. Cache and settings live in the OS app-data directory.
No accounts, no telemetry. If you use "current location", your coordinates
are sent to the Aladhan API to fetch times and stored in the local cache.

Before the first successful sync (e.g. first launch with no internet
and no saved location), Meeqat shows embedded Benha times dated
22 Dec 2026 as a last resort; the first live sync replaces them.
Those fallback times never trigger the adhan or reminders — both
wait until your real location is known.
Current-location coordinates changed while offline are saved and
applied immediately by the local calculation, stay after a restart,
and sync with Aladhan when the internet returns; before that first
sync their timezone comes from your device and is corrected from
Aladhan if it differs. Searching by city name still needs internet:
offline, the previous location's times keep showing and the
settings window says so.
At polar day/night (and other high-latitude dates where a time
cannot be calculated for your location), Meeqat shows dashes for
the unavailable times instead of inventing times or showing another
place's times as if they were yours; the times that can be
calculated that day still show and count down normally.

## Status

Early development. Windows, macOS and Linux builds are produced by
GitHub Actions. The Windows installer downloads the WebView2 runtime
at install time if it is not already present. Autostart registration,
tray hide/show, and the right-click menu still need verification on
real Windows/macOS/Linux machines with the first test build. The
program icon was supplied by the maintainer (Kaaba on an off-white
rounded tile, approved 22 Dec 2026).

Known limits, stated plainly:

- **No OS code signing yet** — installers are unsigned (macOS is
  ad-hoc signed, Apple Silicon only; Linux packages unsigned), so
  Windows SmartScreen and macOS Gatekeeper will warn on first launch.
  The auto-updater's own signature is separate and does not remove
  those OS warnings.
- **Auto-update needs the first signed release** — until a signed
  release is published on GitHub Releases, update checks have nothing
  to install; the updater only becomes useful from that first signed
  release onward. In CI the signing key is kept away from the build:
  the build job produces unsigned bundles with no secrets, a separate
  job on a fresh runner signs them (it builds no dependency code),
  and a third job holding the only write token publishes the draft
  release. The signer program itself necessarily sees the key while
  signing — that residual trust is documented in `MASTER.md`.
- **Windows Explorer restart** — the widget is pinned into the
  desktop layer; if Explorer restarts (Windows update, theme change,
  crash), the pinned widget can disappear while the tray icon stays.
  Automatic recreation of the widget after an Explorer restart is
  implemented but not yet verified on a real Windows machine; if it
  does not come back, Quit Meeqat from the tray menu and launch it
  again.

## Build from source

Requires Node 24 and a stable Rust toolchain:

```sh
npm ci
npm run check          # frontend syntax + unit tests
npm run tauri dev      # run locally
npm run tauri build    # produce installers for your OS
```

The built binary can verify itself on your machine, without
touching your real settings:

```sh
meeqat --self-test   # headless: prayer calc vs known values,
                     # settings/cache/backup round-trips in a
                     # temp dir, embedded adhan/font integrity
meeqat --ui-test     # opens Settings, toggles the adhan checkbox
                     # through the real save path, verifies the
                     # write on disk (isolated data dir)
```

Both print one line per check and exit non-zero on any failure.
CI runs both on Windows, macOS and Linux after every build,
before any artifact is uploaded.

## Tech

Rust + Tauri 2 core (fetch/cache/tray/window behavior), vanilla
HTML/CSS/JS frontend (no framework, no bundler, no CDN). IBM Plex
Sans Arabic (300/400/500/700, subset woff2, SIL OFL 1.1 — see
`src/fonts/OFL.txt`) is embedded locally; no runtime font downloads.
Countdown logic lives in one pure JS module (`src/logic.js`, local
astronomical calculation in `src/calc.js`) with Node tests; Rust unit
tests cover cache parsing/validation, the API client, and the
desktop/window logic.

## License

MIT © Ahmed Elassal. If Meeqat is useful to you:
[ko-fi.com/el3ssal](https://ko-fi.com/el3ssal)
