# Meeqat — ميقات

A calm prayer-times widget that lives on your desktop (Windows & macOS).
Frameless, deep navy, Arabic interface, one job: show today's prayer times
and a live `HH:MM:SS` countdown to the next prayer.

![Meeqat wide form](verification/wide.png)

![Meeqat compact form](verification/compact.png)

*Verification renders of the two forms (embedded fallback data).*

## Features

- **Two forms** — a wide form with all six times (Fajr, Sunrise, Dhuhr, Asr,
  Maghrib, Isha) and a compact square form focused on the next prayer.
  Switch with the small toggle on the widget.
- **Live countdown** to the next of the five prayers, ticking every second.
  Sunrise is shown but is never the countdown target; after Isha the
  countdown targets tomorrow's Fajr.
- **Sits on the desktop** — frameless, transparent corners, no taskbar icon,
  below other windows. Drag it anywhere, resize with the corner grip or
  Ctrl+mouse-wheel. Position, size, form, and location are remembered.
- **Tray icon** to show/hide or quit. Single instance.
- **Location** — defaults to Benha, Egypt on first run. Change it from the
  pin button: use your current location, or search by city + country.
  No preset-city list.
- **Offline-friendly** — when online, Meeqat downloads the current and next
  month of prayer times and caches them locally, so it keeps working fully
  offline for the upcoming days.
- **Calculation method** — Egyptian General Authority of Survey
  (Aladhan `method=5`).

## Data & privacy

Prayer times come from the [Aladhan API](https://aladhan.com/prayer-times-api)
over HTTPS, fetched only by the Rust core; the frontend itself has no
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
WebView2 runtime at install time if it is not already present.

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
HTML/CSS/JS frontend (no framework, no bundler, no CDN, no web fonts).
Countdown logic lives in one pure JS module with Node tests; Rust unit
tests cover cache parsing/validation and the API client.

## License

MIT © Ahmed Elassal. If Meeqat is useful to you:
[ko-fi.com/el3ssal](https://ko-fi.com/el3ssal)
