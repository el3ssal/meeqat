# Security Policy

Meeqat is a local desktop widget. It makes HTTPS requests only to the
Aladhan prayer-times API (api.aladhan.com) and — for update checks and
downloading a signed update — to GitHub Releases
(github.com/el3ssal/meeqat/releases, the updater endpoint configured in
`src-tauri/tauri.conf.json`), both from the Rust core; the frontend
has no network access of its own (CSP allows only Tauri IPC to its Rust core: `connect-src ipc: http://ipc.localhost`). Cached prayer times and
settings are stored in the OS app-data directory. No accounts, no telemetry,
no personal data collection. Optional "current location" coordinates are
sent only to the Aladhan API to fetch prayer times and are stored locally
in the cache file.

To report a security issue, please open a GitHub issue (without sensitive
details) or contact the maintainer via GitHub (@el3ssal).
