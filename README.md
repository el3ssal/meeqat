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
  run (Windows + macOS). Turn it off any time from the right-click menu on
  the widget or the tray menu («التشغيل مع بدء النظام»); Meeqat will never
  turn it back on by itself, and turning it off in your OS settings is
  respected too. To verify on Windows: **Settings → Apps → Startup** or
  **Task Manager → Startup apps** — look for **Meeqat**, shown as enabled.
  On macOS it registers as a Launch Agent (System Settings → General →
  Login Items shows background items). Notes: if you move the portable
  Windows exe after registration, the startup entry still points at the
  old path until you toggle autostart off/on in Meeqat; running Meeqat
  once as administrator may create a machine-wide (HKLM) startup entry
  that a later non-elevated toggle-off cannot remove — Meeqat verifies
  after every toggle and shows the failure in the settings window
  instead of pretending it worked; uninstalling does not remove the
  startup entry/Launch Agent, so turn autostart off before uninstalling
  if you want it gone.
- **Settings in their own window** — click the pin on the widget (or
  «الإعدادات» in the right-click / tray menu) and a large settings window
  opens centered on screen (about 70% of the monitor, not maximized),
  with native minimize/maximize/close and sidebar sections: Location &
  times, Adhan & notifications, Appearance & language, Ramadan &
  tracking, Shortcuts & backup, About & updates. It is non-modal: the
  widget keeps running behind it, you can click elsewhere freely, and
  every change applies to the widget immediately. Rounded corners come
  from the OS window frame (Windows 11 and macOS round them; Windows 10
  and some Linux desktops may show square corners).
- **Tray icon** to show/hide or quit — and you can hide the tray icon
  entirely («إظهار أيقونة الشريط» in the right-click or tray menu). With the
  tray hidden you stay in control two ways: **right-click the widget**
  (show/hide, settings, autostart, tray icon, quit), or
  **launch Meeqat again** while it is running, which shows the widget
  without changing your tray preference. Single instance.
- **Location** — defaults to Benha, Egypt on first run. Change it from the
  pin button: use your current location, or search by city + country.
  No preset-city list.
- **Local astronomical calculation** — prayer times are computed on-device
  (solar-position equations in `src/calc.js`, all panel calculation
  methods, Asr school, high-latitude rules: angle-based / one-seventh /
  middle-of-night), so Meeqat works for any place and date with no
  internet at all. When online it also syncs with the Aladhan API as
  verification/refresh and caches coordinates + times locally.
- **Calculation methods worldwide** — auto-selected by your location's
  country (Egypt → Egyptian General Authority `method=5`, Saudi Arabia →
  Umm Al-Qura, North America → ISNA, Turkey → Diyanet, Indonesia →
  KEMENAG, and more; unlisted countries use Muslim World League), with a
  manual override in the panel. Asr calculation defaults to the standard
  (Egypt) school and can be switched to Hanafi; changing method or
  school refetches times (needs internet once) and never shows
  wrong-method times offline.
- **Six interface languages** — Arabic (default), English, Urdu,
  Indonesian, Turkish and French, including panel, menus and
  notifications; Urdu/Arabic are RTL.
- **Ramadan mode** — auto-detected from the Hijri month (or forced
  on/off in the panel): the header counts down to iftar (Maghrib) and
  suhoor end (Fajr), with an optional reminder 15 minutes before iftar.
- **Global shortcuts** — Ctrl+Alt+M show/hide, Ctrl+Alt+S stop adhan
  (editable in the panel; registration conflicts are shown there).
- **Settings backup** — export/import a versioned JSON file from the
  panel (includes prayer tracking). Local only.
- **Prayer tracking (optional, off by default)** — «صليت في وقتها؟»
  per-prayer checks for today, with today count, streak and 7/30-day
  percentages. Stored locally only, resettable, no account or cloud.
- **Multi-monitor** — pin the widget to a chosen monitor in the panel;
  the choice is remembered and restored, with primary fallback if that
  monitor is disconnected.
- **About + updates** — version, update check, releases, support and
  license in the panel. Updates are signed and install in place (same
  folder, never a second program); Meeqat only notifies — installing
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
  in the location panel; stop anytime from the notification, tray
  menu, right-click menu, panel button, clicking the widget, or Esc.
  An optional reminder 15 minutes before each prayer is separate and
  off by default. Recordings: see `assets/adhan-LICENSE.md`
  (regular CC0, Fajr CC BY 3.0, via Wikimedia Commons).
- **Daylight saving** — «التوقيت الصيفي: تلقائي / مفعّل / معطّل» in the
  panel. Auto follows the location timezone; forcing on/off shifts
  displayed times, countdown, reminder and adhan by an hour relative
  to auto, immediately and without refetching.

## Data & privacy

Prayer times are calculated locally on-device. When online, the Rust
core also syncs with the [Aladhan API](https://aladhan.com/prayer-times-api)
over HTTPS for verification/refresh; the frontend itself has no
network access beyond Tauri IPC to that core. Cache and settings live in the OS app-data directory.
No accounts, no telemetry. If you use "current location", your coordinates
are sent to the Aladhan API to fetch times and stored in the local cache.

Before the first successful sync (e.g. first launch with no internet),
Meeqat shows embedded Benha times dated 22 Dec 2026 as a last resort;
the first live sync replaces them. It never invents times for a location
it has not fetched — changing location while offline keeps showing the
previous location's times and says so in the location panel.

## Status

Early development. Windows/macOS builds are produced by GitHub Actions;
installers are currently unsigned (macOS ad-hoc signed, Apple Silicon), so
your OS may warn on first launch. The Windows installer downloads the
WebView2 runtime at install time if it is not already present. Autostart
registration, tray hide/show, and the right-click menu still need
verification on a real Windows/macOS machine with the first test build.
The program icon was supplied by the maintainer (Kaaba on an off-white
rounded tile, approved 22 Dec 2026).

## Build from source

Requires Node 24 and a stable Rust toolchain:

```sh
npm install
npm run check          # frontend syntax + unit tests
npm run tauri dev      # run locally
npm run tauri build    # produce installers for your OS
```

## Tech

Rust + Tauri 2 core (fetch/cache/tray/window behavior), vanilla
HTML/CSS/JS frontend (no framework, no bundler, no CDN). IBM Plex
Sans Arabic (300/400/500/700, subset woff2, SIL OFL 1.1 — see
`src/fonts/OFL.txt`) is embedded locally; no runtime font downloads.
Countdown logic lives in one pure JS module with Node tests; Rust unit
tests cover cache parsing/validation and the API client.

## License

MIT © Ahmed Elassal. If Meeqat is useful to you:
[ko-fi.com/el3ssal](https://ko-fi.com/el3ssal)
