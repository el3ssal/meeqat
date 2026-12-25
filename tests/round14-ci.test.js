'use strict';
// Round-14 audit, CI gates batch
// (AUDIT-2026-12-23-round14-code.md, متوسط CI 7-8,
// بسائط CI, مشتبه CI): the gates that had no home file
// yet. The remaining round-14 CI items strengthen the
// gates that already own them, in place: the exact
// package-lock set/bin/floor in round13-ci.test.js,
// symlink-marking walkers in round11/12/13-ci.test.js,
// parsed concurrency + job names in round11-ci.test.js
// (exact block lines in round7-ci.test.js), JS/Rust
// disabling equivalents + assertion/Rust floors in
// round12-ci.test.js, HTML base/srcdoc/entity evasions
// in round7-ci.test.js.
//
// مشتبه CI. Cargo.lock had no gate: a lock-only
//    downgrade of any crate (tauri-plugin-updater,
//    rustls, reqwest) to an older in-range version with
//    a valid crates.io checksum passed green. Below:
//    every non-root package sources exactly from
//    crates.io with a canonical checksum, and direct
//    dependencies sit at/above reviewed version floors.
//    Round-15 متوسط CI 7: floors now cover EVERY locked
//    package (514), not only the direct set — a
//    transitive downgrade (rustls/wry/tauri-utils/ring/
//    webpki-roots) passed before — and the lock parser
//    is strict: any content outside [[package]] blocks
//    and the version line (a [patch] section, an extra
//    unreferenced package) fails, as does a package
//    unreachable from the root.
// بسيط CI. Tracked build output was invisible: the
//    walkers skip dist/ release-assets/ node_modules/
//    src-tauri/target/ src-tauri/gen/ without telling
//    tracked from untracked, so a committed artifact
//    (or a tracked symlink, mode 120000) hid there.
//    git ls-files in CI is the authority; locally (no
//    .git in the authoring tree) the synthetic mutations
//    still prove the predicate, and CI fails if .git
//    is absent there.
// بسيط CI. HTML/offline evasions in src: <base href>,
//    iframe srcdoc (entity-encoded), and computed
//    network access window['fet' + 'ch'] /
//    Reflect.get(window, 'fetch') passed the scans.
//    CSP is the runtime wall; this is the review gate.
// بسيط CI. npm audit non-blocking had a comment, not a
//    forcing gate: the expiry marker in build.yml is
//    enforced here — after the date, continue-on-error
//    on the audit step fails the suite until promoted.
// مشتبه CI. The real locked signer CLI now runs in the
//    check job (throwaway-key fixture in build.yml);
//    below, the fixture script itself is executed
//    against a mock CLI so its bash/verify logic is
//    proven locally, and a wrong-version signature
//    mutation proves it can fail.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// ------------------------------------------------------------------
// مشتبه CI: Cargo.lock sources, checksums, direct floors
// ------------------------------------------------------------------

const CRATES_IO_SOURCE =
  'registry+https://github.com/rust-lang/crates.io-index';

// Direct dependencies (Cargo.toml) at their round-14
// locked versions: the floor a lock-only downgrade may
// not cross without review. Dependabot bumps move up.
const DIRECT_FLOORS = {
  'tauri': '2.13.1',
  'tauri-build': '2.8.1',
  'tauri-plugin-autostart': '2.7.0',
  'tauri-plugin-dialog': '2.9.0',
  'tauri-plugin-global-shortcut': '2.4.1',
  'tauri-plugin-notification': '2.8.1',
  'tauri-plugin-opener': '2.7.3',
  'tauri-plugin-process': '2.4.0',
  'tauri-plugin-single-instance': '2.5.5',
  'tauri-plugin-updater': '2.14.1',
  'tauri-plugin-window-state': '2.5.1',
  'serde': '1.0.230',
  'serde_json': '1.0.157',
  'reqwest': '0.12.28',
  'windows-sys': '0.101.0'
};

// Round-15 متوسط CI 7: reviewed floors for every
// package in the lock at the round-15 review, one line
// per name with its locked versions sorted ascending
// (514 packages, 481 names; duplicates are real —
// windows-sys is locked five times). The locked count
// per name must equal the floor count and each locked
// version, sorted, must sit at/above its floor slot, so
// a downgrade of any instance, a new package with no
// floor, and a graph shrink all fail until this table
// is updated in the same reviewed change. A dependabot
// bump (version up, same count) passes; a bump that
// adds/removes a transitive package fails here first,
// which is the review the grouped lock diff needs.
const ALL_FLOORS = Object.fromEntries(`
adler2 2.0.1
aho-corasick 1.1.5
alloc-no-stdlib 3.0.0
alloc-stdlib 0.3.0
android_system_properties 0.1.7
anyhow 1.0.105
async-broadcast 0.7.2
async-channel 2.5.0
async-executor 1.14.1
async-io 2.7.0
async-lock 3.5.0
async-process 2.6.0
async-recursion 1.2.0
async-signal 0.2.15
async-task 4.8.0
async-trait 0.1.92
atk 0.19.0
atk-sys 0.19.0
atomic-waker 1.1.2
auto-launch 0.6.1
autocfg 1.5.2
base64 0.21.7 0.22.1 0.23.1
bit-set 0.11.1
bit-vec 0.10.2
bitflags 2.13.2
block-buffer 0.12.3
block2 0.6.2
blocking 1.7.0
brotli 9.1.6
brotli-decompressor 6.4.2
bumpalo 3.20.4
byteorder 1.5.1
bytes 1.12.2
cairo-rs 0.22.11
cairo-sys-rs 0.22.9
camino 1.2.6
cargo-platform 0.3.3
cargo_metadata 0.23.1
cargo_toml 1.0.1
cc 1.15.0
cesu8 1.1.0
cfb 0.14.0
cfg-expr 0.20.11
cfg-if 1.0.5
cfg_aliases 0.2.2
chacha20 0.10.2
combine 4.6.10
concurrent-queue 2.5.0
const-oid 0.10.3
constant_time_eq 0.6.2
cookie 0.18.4
core-foundation 0.10.1
core-foundation-sys 0.8.7
core-graphics 0.25.0
core-graphics-types 0.2.0
cpufeatures 0.3.2
crc32fast 1.5.6
crossbeam-channel 0.5.17
crossbeam-utils 0.8.23
crypto-common 0.2.2
cssparser 0.38.0
cssparser-macros 0.7.1
ctor 1.0.15
darling 0.24.1
darling_core 0.24.1
darling_macro 0.24.1
dbus 0.9.12
deranged 0.5.9
derive_more 2.1.1
derive_more-impl 2.1.1
digest 0.11.3
dirs 6.0.0 7.0.0
dirs-sys 0.5.0
dispatch2 0.3.1
displaydoc 0.2.7
dlopen2 0.8.2
dlopen2_derive 0.4.3
dom_query 0.30.1
dpi 0.1.2
dtoa 1.0.11
dtoa-short 0.3.5
dunce 1.0.5
dyn-clone 1.0.20
embed-resource 3.0.12
embed_plist 1.2.2
endi 1.1.1
enumflags2 0.7.12
enumflags2_derive 0.7.12
equivalent 1.0.3
erased-serde 0.4.12
errno 0.3.15
event-listener 5.4.2
event-listener-strategy 0.5.4
fastrand 2.5.0
fdeflate 0.3.7
field-offset 0.3.7
filetime 0.2.30
find-msvc-tools 0.1.18
flate2 1.1.11
fnv 1.0.7
foldhash 0.2.0
foreign-types 0.5.0
foreign-types-macros 0.2.4
foreign-types-shared 0.3.1
form_urlencoded 1.2.3
futures-channel 0.3.34
futures-core 0.3.34
futures-executor 0.3.34
futures-io 0.3.34
futures-lite 2.7.0
futures-macro 0.3.34
futures-sink 0.3.34
futures-task 0.3.34
futures-util 0.3.34
gdk 0.19.0
gdk-pixbuf 0.22.11
gdk-pixbuf-sys 0.22.9
gdk-sys 0.19.0
gdkwayland-sys 0.19.0
gdkx11 0.19.0
gdkx11-sys 0.19.0
gethostname 1.1.0
getrandom 0.2.17 0.3.4 0.4.4
gio 0.22.11
gio-sys 0.22.11
glib 0.22.11
glib-macros 0.22.11
glib-sys 0.22.11
glob 0.3.4
global-hotkey 0.8.0
gobject-sys 0.22.9
gtk 0.19.0
gtk-sys 0.19.0
gtk3-macros 0.19.0
h2 0.4.21
hashbrown 0.12.3 0.17.2
heck 0.5.0
hermit-abi 0.5.3
hex 0.4.3
html5ever 0.40.1
http 1.6.0
http-body 1.1.0
http-body-util 0.1.5
httparse 1.10.1
hybrid-array 0.4.16
hyper 1.13.1
hyper-rustls 0.27.11
hyper-util 0.1.22
ico 0.6.0
icu_collections 2.4.0
icu_locale_core 2.4.0
icu_normalizer 2.4.0
icu_normalizer_data 2.4.0
icu_properties 2.4.0
icu_properties_data 2.4.0
icu_provider 2.4.0
ident_case 1.0.1
idna 1.1.0
idna_adapter 1.2.2
indexmap 1.9.3 2.15.0
infer 0.22.0
ipnet 2.12.3
is-docker 0.2.0
is-wsl 0.4.0
itoa 1.0.19
javascriptcore-rs 2.1.0
javascriptcore-rs-sys 2.1.0
jni 0.21.1 0.22.5
jni-macros 0.22.5
jni-sys 0.3.1 0.4.1
jni-sys-macros 0.4.1
js-sys 0.3.107
json-patch 5.0.0
jsonptr 0.8.2
keyboard-types 0.7.0 0.8.3
libappindicator 0.10.0
libappindicator-sys 0.10.0
libc 0.2.192
libdbus-sys 0.2.7
libloading 0.9.1
libredox 0.1.25
link-section 0.19.5
linux-raw-sys 0.12.1
litemap 0.8.3
lock_api 0.4.14
log 0.4.35
lru-slab 0.1.3
mac-notification-sys 0.6.16
markup5ever 0.40.0
meeqat 0.1.0
memchr 2.8.4
memoffset 0.9.1
mime 0.3.18
minisign-verify 0.3.2
miniz_oxide 0.8.9 0.9.1
mio 1.2.6
muda 0.22.3
ndk 0.9.0
ndk-context 0.1.1
ndk-sys 0.6.0+11769913
new_debug_unreachable 1.0.6
nix 0.31.4
notify-rust 4.19.1
num-conv 0.2.2
num_enum 0.7.6
num_enum_derive 0.7.6
objc2 0.6.5
objc2-app-kit 0.3.2
objc2-cloud-kit 0.3.2
objc2-core-data 0.3.2
objc2-core-foundation 0.3.2
objc2-core-graphics 0.3.2
objc2-core-image 0.3.2
objc2-core-location 0.3.2
objc2-core-text 0.3.2
objc2-encode 4.1.0
objc2-exception-helper 0.1.1
objc2-foundation 0.3.2
objc2-io-surface 0.3.2
objc2-osa-kit 0.3.2
objc2-quartz-core 0.3.2
objc2-security 0.3.2
objc2-service-management 0.3.2
objc2-ui-kit 0.3.2
objc2-uniform-type-identifiers 0.3.2
objc2-user-notifications 0.3.2
objc2-web-kit 0.3.2
once_cell 1.21.4
open 5.4.5
openssl-probe 0.2.2
option-ext 0.2.0
ordered-stream 0.2.1
os_info 3.15.0
osakit 0.3.1
pango 0.22.9
pango-sys 0.22.11
parking 2.2.1
parking_lot 0.12.5
parking_lot_core 0.9.12
percent-encoding 2.3.2
phf 0.14.0
phf_codegen 0.14.0
phf_generator 0.14.0
phf_macros 0.14.0
phf_shared 0.14.0
pin-project-lite 0.2.19
piper 0.2.5
pkg-config 0.3.34
plist 1.11.0
png 0.18.1
polling 3.12.0
potential_utf 0.1.6
powerfmt 0.2.1
precomputed-hash 0.1.1
proc-macro-crate 3.5.0
proc-macro2 1.0.107
quick-xml 0.42.0
quinn 0.11.12
quinn-proto 0.11.19
quinn-udp 0.5.16
quote 1.0.47
r-efi 5.3.0 7.2.0
rand 0.10.5
rand_core 0.10.1
rand_pcg 0.10.3
raw-window-handle 0.6.2
redox_syscall 0.5.18
redox_users 0.5.3
regex 1.13.2
regex-automata 0.4.19
regex-syntax 0.8.12
reqwest 0.12.28 0.13.5
rfd 0.18.0
ring 0.17.14
rustc-hash 2.1.5
rustc_version 0.4.1
rustix 1.1.7
rustls 0.23.49
rustls-native-certs 0.8.5
rustls-pki-types 1.16.0
rustls-platform-verifier 0.7.1
rustls-platform-verifier-android 0.2.0
rustls-webpki 0.103.17
rustversion 1.0.23
ryu 1.0.23
same-file 1.0.6
schannel 0.1.31
schemars 0.8.22
schemars_derive 0.8.22
scopeguard 1.2.0
security-framework 3.7.0
security-framework-sys 2.17.0
selectors 0.41.0
semver 1.0.28
serde 1.0.230
serde-untagged 0.1.9
serde_core 1.0.230
serde_derive 1.0.230
serde_derive_internals 0.29.1
serde_json 1.0.157
serde_repr 0.1.21
serde_spanned 1.1.3
serde_urlencoded 0.7.1
serde_with 3.25.0
serde_with_macros 3.25.0
serialize-to-javascript 0.1.2
serialize-to-javascript-impl 0.1.2
servo_arc 0.5.0
sha2 0.11.3
shlex 2.0.1
signal-hook-registry 1.4.9
simd-adler32 0.3.10
simd_cesu8 1.2.1
simdutf8 0.1.5
siphasher 1.0.5
slab 0.4.12
smallvec 1.16.7
smappservice-rs 0.1.3
socket2 0.6.7
soup3 0.9.0
soup3-sys 0.9.0
stable_deref_trait 1.2.1
static_vcruntime 3.0.0
string_cache 0.11.0
string_cache_codegen 0.11.2
strsim 0.11.1
subtle 2.6.1
swift-rs 1.0.9
syn 2.0.119 3.0.10
sync_wrapper 1.0.3
synstructure 0.14.0
system-configuration 0.8.0
system-configuration-sys 0.6.0
system-deps 7.0.8 9.0.1
tao 0.38.0
tao-macros 0.1.4
tar 0.4.47
target-lexicon 0.13.5
tauri 2.13.1
tauri-build 2.8.1
tauri-codegen 2.8.1
tauri-macros 2.8.1
tauri-plugin 2.8.1
tauri-plugin-autostart 2.7.0
tauri-plugin-dialog 2.9.0
tauri-plugin-fs 2.8.0
tauri-plugin-global-shortcut 2.4.1
tauri-plugin-notification 2.8.1
tauri-plugin-opener 2.7.3
tauri-plugin-process 2.4.0
tauri-plugin-single-instance 2.5.5
tauri-plugin-updater 2.14.1
tauri-plugin-window-state 2.5.1
tauri-runtime 2.13.1
tauri-runtime-wry 2.14.0
tauri-utils 2.11.1
tauri-winres 0.3.7
tauri-winrt-notification 0.8.1
tempfile 3.27.0
tendril 0.5.1
thiserror 1.0.69 2.0.21
thiserror-impl 1.0.69 2.0.21
time 0.3.55
time-core 0.1.9
time-macros 0.2.32
tinystr 0.8.5
tinyvec 1.13.3
tokio 1.55.0
tokio-rustls 0.26.6
tokio-util 0.7.20
toml 1.2.3+spec-1.1.0
toml_datetime 1.1.3+spec-1.1.0
toml_edit 0.25.22+spec-1.1.0
toml_parser 1.1.7+spec-1.1.0
toml_writer 1.2.0+spec-1.1.0
tower 0.5.3
tower-http 0.6.11
tower-layer 0.3.3
tower-service 0.3.3
tracing 0.1.45
tracing-attributes 0.1.32
tracing-core 0.1.37
tray-icon 0.27.0
try-lock 0.2.5
typed-path 0.13.0
typeid 1.0.3
typenum 1.20.1
uds_windows 1.2.1
unicode-ident 1.0.27
unicode-segmentation 1.14.0
untrusted 0.9.0
url 2.5.9
urlpattern 0.6.0
utf8_iter 1.1.0
utf_types 1.0.0
uuid 1.29.3
version-compare 0.2.2
version_check 0.9.5
vswhom 0.1.0
vswhom-sys 0.1.3
walkdir 2.5.1
want 0.3.2
wasi 0.11.1+wasi-snapshot-preview1
wasip2 1.0.4+wasi-0.2.12
wasm-bindgen 0.2.130
wasm-bindgen-futures 0.4.80
wasm-bindgen-macro 0.2.130
wasm-bindgen-macro-support 0.2.130
wasm-bindgen-shared 0.2.130
wasm-streams 0.5.0
web-sys 0.3.107
web-time 1.1.0
web_atoms 0.3.0
webkit2gtk 3.1.0
webkit2gtk-sys 3.1.0
webpki-root-certs 1.0.12
webpki-roots 1.0.12
webview2-com 0.39.1
webview2-com-macros 0.8.1
webview2-com-sys 0.39.1
winapi 0.3.9
winapi-i686-pc-windows-gnu 0.4.0
winapi-util 0.1.11
winapi-x86_64-pc-windows-gnu 0.4.0
window-vibrancy 0.8.1
windows 0.62.2
windows-collections 0.3.2
windows-core 0.62.2
windows-future 0.3.2
windows-implement 0.60.2
windows-interface 0.59.3
windows-link 0.2.1 0.100.0 0.101.0
windows-numerics 0.3.1
windows-registry 0.6.1
windows-result 0.4.1
windows-strings 0.5.1
windows-sys 0.45.0 0.52.0 0.59.0 0.61.2 0.101.0
windows-targets 0.42.2 0.52.6
windows-threading 0.2.1
windows-version 0.1.7
windows_aarch64_gnullvm 0.42.2 0.52.6
windows_aarch64_msvc 0.42.2 0.52.6
windows_i686_gnu 0.42.2 0.52.6
windows_i686_gnullvm 0.52.6
windows_i686_msvc 0.42.2 0.52.6
windows_x86_64_gnu 0.42.2 0.52.6
windows_x86_64_gnullvm 0.42.2 0.52.6
windows_x86_64_msvc 0.42.2 0.52.6
winnow 1.0.5
winreg 0.56.0
wit-bindgen 0.57.1
writeable 0.6.4
wry 0.58.2
x11 2.21.0
x11-dl 2.21.0
x11rb 0.13.2
x11rb-protocol 0.13.2
xattr 1.7.0
xkeysym 0.2.1
yoke 0.8.4
yoke-derive 0.8.4
zbus 5.19.0 6.8.0
zbus_macros 5.19.0 6.8.0
zbus_names 4.3.5
zbus_utils 6.2.0
zcheapstr 1.4.0
zerofrom 0.1.8
zerofrom-derive 0.1.8
zeroize 1.9.2
zeroize_derive 1.5.0
zerotrie 0.2.5
zerovec 0.11.9
zerovec-derive 0.11.7
zip 9.10.1
zlib-rs 0.6.10
zmij 1.0.23
zocket 0.2.1
zruntime 0.2.5
zvariant 5.15.1
zvariant_derive 5.15.1
zvariant_utils 4.2.0
`.trim().split('\n').map((line) => {
  const [name, ...versions] = line.split(' ');
  return [name, versions];
}));

function parseCargoLock(text) {
  const problems = [];
  const packages = [];
  let current = null;
  let seenKeys = new Set();
  let state = 'top';
  let seenVersion = false;
  const finishPackage = () => {
    if (current) packages.push(current);
    current = null;
  };
  for (const line of text.split('\n')) {
    if (line === '') continue;
    if (state === 'deps') {
      if (line === ']') { state = 'package'; continue; }
      const dep = /^ "([^"]+)",?$/.exec(line);
      if (dep) { current.dependencies.push(dep[1]); continue; }
      problems.push('Cargo.lock has an unreviewed line ' +
        'inside a dependencies list: ' +
        JSON.stringify(line));
      continue;
    }
    if (line.startsWith('#')) {
      if (state === 'top' && !seenVersion &&
          packages.length === 0 && !current) {
        continue; // the two generated-by header comments
      }
      problems.push('Cargo.lock has an unreviewed ' +
        'comment outside the header: ' +
        JSON.stringify(line));
      continue;
    }
    if (line.startsWith('[') && line !== '[[package]]') {
      problems.push('Cargo.lock content outside ' +
        '[[package]]/version is unreviewed: ' +
        JSON.stringify(line) + ' — a [patch] or ' +
        '[metadata] section redirects the graph');
      continue;
    }
    if (line === '[[package]]') {
      finishPackage();
      current = {
        name: null, version: null, source: null,
        checksum: null, dependencies: []
      };
      seenKeys = new Set();
      state = 'package';
      continue;
    }
    if (state === 'top') {
      if (line === 'version = 4' && !seenVersion) {
        seenVersion = true;
        continue;
      }
      problems.push('Cargo.lock content outside ' +
        '[[package]]/version is unreviewed: ' +
        JSON.stringify(line) + ' — a [patch] or ' +
        '[metadata] section redirects the graph');
      continue;
    }
    const field = /^(name|version|source|checksum) = "([^"]*)"$/
      .exec(line);
    if (field) {
      if (seenKeys.has(field[1])) {
        problems.push('Cargo.lock package repeats key ' +
          field[1] + ': ' + JSON.stringify(line));
      }
      seenKeys.add(field[1]);
      current[field[1]] = field[2];
      continue;
    }
    if (line === 'dependencies = [') {
      if (seenKeys.has('dependencies')) {
        problems.push('Cargo.lock package repeats ' +
          'dependencies list');
      }
      seenKeys.add('dependencies');
      state = 'deps';
      continue;
    }
    problems.push('Cargo.lock has an unreviewed line ' +
      'inside [[package]]: ' + JSON.stringify(line));
  }
  if (state === 'deps') {
    problems.push('Cargo.lock dependencies list is ' +
      'unterminated');
  }
  finishPackage();
  if (!seenVersion) {
    problems.push('Cargo.lock version must be exactly 4');
  }
  return { packages, problems };
}

function cmpSemver(a, b) {
  const pa = a.split('-')[0].split('.').map(Number);
  const pb = b.split('-')[0].split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) {
      return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
    }
  }
  return 0;
}

function cargoLockProblems(text) {
  const { packages, problems } = parseCargoLock(text);
  if (packages.length < 100) {
    problems.push('Cargo.lock parses to only ' +
      packages.length + ' packages — parser or lock ' +
      'is broken');
    return problems;
  }
  const seen = new Set();
  const byName = new Map();
  for (const pkg of packages) {
    if (!pkg.name || !pkg.version ||
        !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
          .test(pkg.version)) {
      problems.push('Cargo.lock package with unparseable ' +
        'name/version: ' + JSON.stringify(pkg));
      continue;
    }
    const id = pkg.name + '@' + pkg.version;
    if (seen.has(id)) {
      problems.push('Cargo.lock duplicates ' + id);
    }
    seen.add(id);
    if (!byName.has(pkg.name)) byName.set(pkg.name, []);
    byName.get(pkg.name).push(pkg);
    if (pkg.name === 'meeqat') {
      if (pkg.source !== null || pkg.checksum !== null) {
        problems.push('Cargo.lock root package meeqat ' +
          'must carry no source/checksum, found source=' +
          JSON.stringify(pkg.source));
      }
      continue;
    }
    if (pkg.source !== CRATES_IO_SOURCE) {
      problems.push('Cargo.lock ' + id + ' source must be ' +
        'exactly ' + CRATES_IO_SOURCE + ', found ' +
        JSON.stringify(pkg.source) + ' — a git/path/' +
        'foreign-registry source is unreviewed code');
    }
    if (!pkg.checksum ||
        !/^[0-9a-f]{64}$/.test(pkg.checksum)) {
      problems.push('Cargo.lock ' + id + ' checksum must ' +
        'be a canonical sha256 hex value, found ' +
        JSON.stringify(pkg.checksum));
    }
  }
  const rootPkg = (byName.get('meeqat') || [])[0];
  if (!rootPkg) {
    problems.push('Cargo.lock has no meeqat root package');
    return problems;
  }
  // Every dependency reference resolves to a locked
  // package (name, or name + exact version).
  for (const pkg of packages) {
    for (const dep of pkg.dependencies) {
      const m = /^(\S+)(?: (\S+))?$/.exec(dep);
      const candidates = m ? (byName.get(m[1]) || []) : [];
      const ok = m && (m[2]
        ? candidates.some((c) => c.version === m[2])
        : candidates.length > 0);
      if (!ok) {
        problems.push('Cargo.lock ' + pkg.name + '@' +
          pkg.version + ' depends on unresolvable ' +
          JSON.stringify(dep));
      }
    }
  }
  // Direct floors, resolved through the root package's
  // own dependency list (reqwest/windows-sys exist at
  // several locked versions; the direct one is named).
  const direct = new Map();
  for (const dep of rootPkg.dependencies) {
    const m = /^(\S+)(?: (\S+))?$/.exec(dep);
    if (m) direct.set(m[1], m[2] || null);
  }
  for (const [name, floor] of Object.entries(DIRECT_FLOORS)) {
    if (!direct.has(name)) {
      problems.push('Cargo.lock meeqat no longer depends ' +
        'directly on ' + name + ' — Cargo.toml drifted ' +
        'from the reviewed direct set');
      continue;
    }
    const wanted = direct.get(name);
    const candidates = byName.get(name) || [];
    const entry = wanted
      ? candidates.find((c) => c.version === wanted)
      : candidates[0];
    if (!entry) {
      problems.push('Cargo.lock direct dependency ' + name +
        ' has no locked entry');
      continue;
    }
    if (entry.version.includes('-') ||
        cmpSemver(entry.version, floor) < 0) {
      problems.push('Cargo.lock direct dependency ' + name +
        '@' + entry.version + ' is below the reviewed ' +
        'floor ' + floor + ' — a lock-only downgrade ' +
        'must be reviewed');
    }
  }
  for (const name of direct.keys()) {
    if (!(name in DIRECT_FLOORS)) {
      problems.push('Cargo.lock meeqat gained direct ' +
        'dependency ' + name + ' with no reviewed floor');
    }
  }
  // Round-15 متوسط CI 7: every locked package has a
  // reviewed floor; a new package, a changed count for
  // a name, or any instance below its floor slot fails.
  for (const name of byName.keys()) {
    if (!(name in ALL_FLOORS)) {
      problems.push('Cargo.lock package ' + name + ' has ' +
        'no reviewed floor — a new locked package is ' +
        'unreviewed code until ALL_FLOORS covers it');
    }
  }
  const sortVersions = (versions) => [...versions].sort(
    (a, b) => cmpSemver(a, b) ||
      (a < b ? -1 : a > b ? 1 : 0));
  for (const [name, floors] of Object.entries(ALL_FLOORS)) {
    const locked = sortVersions(
      (byName.get(name) || []).map((pkg) => pkg.version));
    if (locked.length !== floors.length) {
      problems.push('Cargo.lock ' + name + ' is locked ' +
        locked.length + ' time(s), reviewed floor count ' +
        'is ' + floors.length + ' — the dependency graph ' +
        'changed; review it and update ALL_FLOORS');
      continue;
    }
    const sortedFloors = sortVersions(floors);
    for (let i = 0; i < locked.length; i++) {
      const prerelease = locked[i].includes('-') &&
        locked[i] !== sortedFloors[i];
      if (prerelease ||
          cmpSemver(locked[i], sortedFloors[i]) < 0) {
        problems.push('Cargo.lock ' + name + '@' +
          locked[i] + ' is below the reviewed floor ' +
          sortedFloors[i] + ' — a lock-only downgrade ' +
          'must be reviewed');
      }
    }
  }
  // Every package must be reachable from the root: an
  // extra unreferenced [[package]] is unreviewed code
  // even with a crates.io source and valid checksum.
  const reachable = new Set();
  const queue = [rootPkg];
  while (queue.length > 0) {
    const pkg = queue.pop();
    if (reachable.has(pkg)) continue;
    reachable.add(pkg);
    for (const dep of pkg.dependencies) {
      const m = /^(\S+)(?: (\S+))?$/.exec(dep);
      if (!m) continue;
      for (const candidate of byName.get(m[1]) || []) {
        if (!m[2] || candidate.version === m[2]) {
          queue.push(candidate);
        }
      }
    }
  }
  for (const pkg of packages) {
    if (!reachable.has(pkg)) {
      problems.push('Cargo.lock ' + pkg.name + '@' +
        pkg.version + ' is not reachable from meeqat — ' +
        'an unreferenced package in the lock is ' +
        'unreviewed');
    }
  }
  return problems;
}

test('Cargo.lock: crates.io only, checksums, all-package floors (مشتبه CI + round-15 CI 7)', () => {
  assert.deepEqual(cargoLockProblems(read('src-tauri/Cargo.lock')),
    [], 'Cargo.lock drifted from the reviewed graph');
});

test('Cargo.lock gate catches source swap and downgrades (synthetic)', () => {
  const lock = read('src-tauri/Cargo.lock');
  assert.deepEqual(cargoLockProblems(lock), [],
    'unmutated lock must pass');
  const mutations = [
    ['git source swap', (t) => t.replace(
      'name = "tauri-plugin-updater"',
      'name = "tauri-plugin-updater"').replace(
      new RegExp('(name = "tauri-plugin-updater"\\n' +
        'version = "[^"]+"\\nsource = )"[^"]+"'),
      '$1"git+https://example.invalid/updater"'),
      'source must be exactly'],
    ['checksum deleted', (t) => t.replace(
      new RegExp('(name = "reqwest"\\nversion = ' +
        '"0\\.12\\.28"\\nsource = "[^"]+"\\n)checksum = "[^"]+"\\n'),
      '$1'),
      'checksum must be'],
    ['checksum truncated', (t) => t.replace(
      /checksum = "[0-9a-f]{64}"/,
      'checksum = "abcd"'),
      'checksum must be'],
    ['updater downgraded', (t) => t
      .replace('name = "tauri-plugin-updater"\nversion = "2.14.1"',
        'name = "tauri-plugin-updater"\nversion = "2.0.0"'),
      'below the reviewed floor'],
    ['tauri downgraded', (t) => t
      .replace('name = "tauri"\nversion = "2.13.1"',
        'name = "tauri"\nversion = "2.0.0"'),
      'below the reviewed floor'],
    ['root gains a source', (t) => t.replace(
      'name = "meeqat"\nversion = "0.1.0"',
      'name = "meeqat"\nversion = "0.1.0"\n' +
      'source = "git+https://example.invalid/meeqat"'),
      'no source/checksum'],
    ['lock version changed', (t) => t.replace(
      'version = 4', 'version = 3'),
      'version must be exactly 4'],
    // Round-15 متوسط CI 7: transitive downgrades.
    ['rustls downgraded', (t) => t.replace(
      'name = "rustls"\nversion = "0.23.49"',
      'name = "rustls"\nversion = "0.23.0"'),
      'below the reviewed floor'],
    ['wry downgraded', (t) => t.replace(
      'name = "wry"\nversion = "0.58.2"',
      'name = "wry"\nversion = "0.57.0"'),
      'below the reviewed floor'],
    ['tauri-utils downgraded', (t) => t.replace(
      'name = "tauri-utils"\nversion = "2.11.1"',
      'name = "tauri-utils"\nversion = "2.11.0"'),
      'below the reviewed floor'],
    ['ring downgraded', (t) => t.replace(
      'name = "ring"\nversion = "0.17.14"',
      'name = "ring"\nversion = "0.17.13"'),
      'below the reviewed floor'],
    ['webpki-roots downgraded', (t) => t.replace(
      'name = "webpki-roots"\nversion = "1.0.12"',
      'name = "webpki-roots"\nversion = "1.0.11"'),
      'below the reviewed floor'],
    ['extra unreferenced package', (t) => t +
      '\n[[package]]\nname = "evil-crate"\n' +
      'version = "1.0.0"\n' +
      'source = "registry+https://github.com/' +
      'rust-lang/crates.io-index"\n' +
      'checksum = "' + 'a'.repeat(64) + '"\n',
      'no reviewed floor'],
    ['patch section appended', (t) => t +
      '\n[patch.crates-io]\n' +
      'rustls = { path = "vendor/rustls" }\n',
      'outside [[package]]'],
    ['package removed', (t) => t.replace(
      /\[\[package\]\]\nname = "adler2"[\s\S]*?(?=\n\[\[package\]\])/, ''),
      'reviewed floor count']
  ];
  for (const [label, mutate, needle] of mutations) {
    const problems = cargoLockProblems(mutate(lock));
    assert.ok(problems.some((p) => p.includes(needle)),
      label + ' must fail the gate, got: ' +
      problems.join('; '));
  }
  // A dependabot-style bump of a direct dependency
  // (version moves up, root reference follows) passes.
  const bumped = lock
    .replace('name = "tauri-plugin-updater"\nversion = "2.14.1"',
      'name = "tauri-plugin-updater"\nversion = "2.15.0"');
  assert.deepEqual(cargoLockProblems(bumped), [],
    'direct dependency bump must pass');
});

// ------------------------------------------------------------------
// بسيط CI: tracked build output + tracked symlinks
// ------------------------------------------------------------------

const TRACKED_FORBIDDEN = [
  'dist/', 'release-assets/', 'node_modules/',
  'src-tauri/target/', 'src-tauri/gen/',
  'src-tauri/permissions/autogenerated/'
];

function trackedProblems(entries) {
  const problems = [];
  // Round-22 بسيط CI-2: case-only path collisions in
  // the git index (the CI reference; toolingProblems
  // in round12 applies the same check to the working
  // tree). readme.md tracked beside README.md, or
  // SRC/APP.JS beside src/app.js, checks out as ONE
  // file on the case-insensitive Windows/macOS
  // runners — the index-order winner — so the signed
  // build can read a file no ubuntu gate read.
  // Round-23 بسيط 7 (CI): folding the full path only
  // let a DIRECTORY-level collision through —
  // SRC-TAURI/tests/evil.rs, SRC/evil.js and
  // TESTS/evil.test.js repeat no full path, yet merge
  // into the reviewed directory at checkout on
  // Windows/macOS, so cargo/frontendDist read code no
  // ubuntu gate read; a tracked file named SRC beside
  // the src/ directory collided the same way and was
  // invisible because directories were never
  // registered. Every path prefix (ancestors + full
  // path) is now registered under its folded key, and
  // the key is NFC-normalized (the round-23 riding
  // recommendation), so an NFC/NFD pair (café in both
  // spellings, file or directory) collides too —
  // APFS is normalization-insensitive by default.
  // Legitimate shared ancestors repeat the exact same
  // spelling and stay green; a prefix first seen as a
  // full path (a file) and later as an ancestor (a
  // directory), or the reverse, collides even at the
  // same spelling, as does a duplicated full path.
  // Prefix registration alone cannot catch the
  // singleton spellings the audit named —
  // src-tauri/src/BIN/evil.rs and
  // src-tauri/TESTS/evil.rs have no bin/tests ancestor
  // in the real tree to collide with, yet cargo's
  // case-insensitive lookup on Windows/macOS discovers
  // BIN/TESTS as src/bin and tests/ and executes code
  // no ubuntu gate compiled. A segment that folds to
  // a reserved tooling directory name (cargo
  // auto-discovery tests/benches/examples/bin, the
  // frontend/backend roots src/src-tauri, and
  // .github/workflows) must therefore carry the exact
  // canonical spelling; the exact spellings stay green
  // here (ubuntu gates read/compile them, as the audit
  // recorded for src-tauri/tests/evil.rs).
  // Round-24 بسيط 6: NFC + toLowerCase is not the
  // NTFS/APFS fold. ſ (U+017F) folds to s and ı
  // (U+0131) to i there, so ſrc/app.js merged into
  // the reviewed src/app.js at checkout and singleton
  // ſrc/evil.js, ſrc-tauri/tests/evil.rs,
  // capabilitieſ/evil.json, npm-ſhrinkwrap.json,
  // ruſt-toolchain.toml, tſconfig.json, node_moduleſ/,
  // diſt/ and release-aſſets/ were discovered by
  // tooling under their canonical names with no
  // collision for an ubuntu gate to see; the σ/ς pair
  // (both fold to σ) and the µ/μ pair (micro sign
  // folds to Greek mu) merged the same way. The fold
  // key therefore maps ſ→s, ı→i, ς→σ and µ→μ after
  // lowercasing, in the prefix-collision key, the
  // reserved-spelling check and the forbidden-output
  // check alike, and the reserved set carries the
  // singleton tooling names the audit named
  // (capabilities, node_modules, dist, release-assets
  // and the npm/rustup/TypeScript config filenames)
  // beside the round-23 directories. Exact canonical
  // spellings stay green in this gate; other gates
  // judge their content.
  // Round-25 بسيط 5: the fold map stopped at those
  // four, but simple case folding has 23 such letters
  // (a lowercase letter whose uppercase lowercases to
  // a different letter — NTFS's uppercase table and
  // APFS case folding merge the pair, toLowerCase
  // keeps them apart). The remaining 19 are mapped
  // here to their fold partner: U+0345/U+1FBE to
  // U+03B9, the Greek symbol letters U+03D0/U+03D1/
  // U+03D5/U+03D6/U+03F0/U+03F1/U+03F5 to
  // U+03B2/U+03B8/U+03C6/U+03C0/U+03BA/U+03C1/U+03B5,
  // the Cyrillic small letters U+1C80-U+1C88 to
  // U+0432/U+0434/U+043E/U+0441/U+0442/U+0442/U+044A/
  // U+0463/U+A64B, and U+1E9B to U+1E61. An exhaustive
  // Node scan found exactly these 23, so the map is
  // closed, not a sample. None folds to ASCII, so a
  // singleton spelling stays green; only the pair
  // collides, like sigma/final-sigma before it.
  // Round-26 بسيط 1 (CI): simple folding was still
  // not the whole APFS fold. A case-insensitive APFS
  // volume uses Unicode FULL case folding, where
  // ß/ẞ fold to ss and the ligatures ﬀ/ﬁ/ﬂ/ﬃ/ﬄ/ﬅ/ﬆ
  // (U+FB00–U+FB06) fold to ff/fi/fl/ffi/ffl/st/st —
  // exactly the letters whose full fold differs from
  // their lowercase and lands in ASCII. toLowerCase
  // kept them distinct, so straße/strasse and
  // ﬀ/ff pairs passed, and singletons merged into
  // reviewed names with no collision to see:
  // src-tauri/permißions/evil.json folds into the
  // permissions/ tauri-build collects,
  // ruﬆ-toolchain.toml into the rust-toolchain.toml
  // rustup opens by literal path, release-aßets/
  // and aßets/ into release-assets/ and assets/, and
  // src-tauri/Info.pliﬆ into Info.plist. The full
  // folds join the map below, and the reserved set
  // gains permissions (the one segment round12's
  // toolingProblems reserved that this twin missed,
  // so permıssions/evil.toml passed here) plus
  // assets and the reviewed file basenames whose
  // fold/case variant round12's basename checks
  // catch (package.json, package-lock.json,
  // tauri.conf.json, Cargo.toml, Cargo.lock,
  // CODEOWNERS, FUNDING.yml, build.rs, .gitignore,
  // Info.plist): a variant spelling of any of them
  // must not pass this twin while the primary gate
  // catches it. Exact canonical spellings stay
  // green here, as before — location and content
  // are the other gates' judgement; only the
  // variant spelling is refused. Canonical mixed
  // case (Info.plist, Cargo.toml, …) is spelled
  // out in RESERVED_CANONICAL, since the folded
  // key alone is lowercase.
  const PATH_FOLDS = {
    'ſ': 's', 'ı': 'i', 'ς': 'σ', 'µ': 'μ',
    '\u0345': '\u03B9', '\u03D0': '\u03B2',
    '\u03D1': '\u03B8', '\u03D5': '\u03C6',
    '\u03D6': '\u03C0', '\u03F0': '\u03BA',
    '\u03F1': '\u03C1', '\u03F5': '\u03B5',
    '\u1C80': '\u0432', '\u1C81': '\u0434',
    '\u1C82': '\u043E', '\u1C83': '\u0441',
    '\u1C84': '\u0442', '\u1C85': '\u0442',
    '\u1C86': '\u044A', '\u1C87': '\u0463',
    '\u1C88': '\uA64B', '\u1E9B': '\u1E61',
    '\u1FBE': '\u03B9',
    // Full case folding (round-26 بسيط 1): ß/ẞ and
    // the FB00–FB06 ligatures fold to ASCII pairs.
    '\u00DF': 'ss', '\u1E9E': 'ss',
    '\uFB00': 'ff', '\uFB01': 'fi', '\uFB02': 'fl',
    '\uFB03': 'ffi', '\uFB04': 'ffl',
    '\uFB05': 'st', '\uFB06': 'st',
    // Round-27 بسيط 5: full folding does not stop
    // at ASCII. A sweep of every Unicode code point
    // (casefold against NFC→lower→map→NFC) found
    // 71 more letters whose full fold differs from
    // the gate key: ŉ (U+0149), և (U+0587), ẚ
    // (U+1E9A), the Greek ypogegrammeni set
    // (U+1F80–1F87/1F90–1F97/1FA0–1FA7, U+1FB2/
    // 1FB3/1FB4/1FB7, U+1FC2/1FC3/1FC4/1FC7,
    // U+1FF2/1FF3/1FF4/1FF7; capitals lower-case
    // onto these first) and the Armenian ligatures
    // U+FB13–FB17 — ᾀ/ἀι, ᾳ/αι, ﬓ/մն pairs
    // merged on APFS while both path gates stayed
    // green. These 44 lowercase entries (values are
    // each letter's casefold) leave zero gaps in
    // the same sweep; a singleton colliding with
    // nothing stays clean. Keep in sync with
    // FOLD_MAP in round12-ci.test.js.
    '\u0149': '\u02BCn', '\u0587': '\u0565\u0582',
    '\u1E9A': 'a\u02BE',
    '\u1F80': '\u1F00\u03B9', '\u1F81': '\u1F01\u03B9',
    '\u1F82': '\u1F02\u03B9', '\u1F83': '\u1F03\u03B9',
    '\u1F84': '\u1F04\u03B9', '\u1F85': '\u1F05\u03B9',
    '\u1F86': '\u1F06\u03B9', '\u1F87': '\u1F07\u03B9',
    '\u1F90': '\u1F20\u03B9', '\u1F91': '\u1F21\u03B9',
    '\u1F92': '\u1F22\u03B9', '\u1F93': '\u1F23\u03B9',
    '\u1F94': '\u1F24\u03B9', '\u1F95': '\u1F25\u03B9',
    '\u1F96': '\u1F26\u03B9', '\u1F97': '\u1F27\u03B9',
    '\u1FA0': '\u1F60\u03B9', '\u1FA1': '\u1F61\u03B9',
    '\u1FA2': '\u1F62\u03B9', '\u1FA3': '\u1F63\u03B9',
    '\u1FA4': '\u1F64\u03B9', '\u1FA5': '\u1F65\u03B9',
    '\u1FA6': '\u1F66\u03B9', '\u1FA7': '\u1F67\u03B9',
    '\u1FB2': '\u1F70\u03B9', '\u1FB3': '\u03B1\u03B9',
    '\u1FB4': '\u03AC\u03B9',
    '\u1FB7': '\u03B1\u0342\u03B9',
    '\u1FC2': '\u1F74\u03B9', '\u1FC3': '\u03B7\u03B9',
    '\u1FC4': '\u03AE\u03B9',
    '\u1FC7': '\u03B7\u0342\u03B9',
    '\u1FF2': '\u1F7C\u03B9', '\u1FF3': '\u03C9\u03B9',
    '\u1FF4': '\u03CE\u03B9',
    '\u1FF7': '\u03C9\u0342\u03B9',
    '\uFB13': '\u0574\u0576', '\uFB14': '\u0574\u0565',
    '\uFB15': '\u0574\u056B', '\uFB16': '\u057E\u0576',
    '\uFB17': '\u0574\u056D'
  };
  const foldPathKey = (value) => value.normalize('NFC')
    .toLowerCase().normalize('NFC')
    .replace(/[ſıςµ\u0345\u03D0\u03D1\u03D5\u03D6\u03F0\u03F1\u03F5\u1C80-\u1C88\u1E9B\u1FBE\u00DF\u1E9E\uFB00-\uFB06\u0149\u0587\u1E9A\u1F80-\u1F87\u1F90-\u1F97\u1FA0-\u1FA7\u1FB2-\u1FB4\u1FB7\u1FC2-\u1FC4\u1FC7\u1FF2-\u1FF4\u1FF7\uFB13-\uFB17]/g,
      (ch) => PATH_FOLDS[ch])
    .normalize('NFC');
  const RESERVED_SEGMENTS = new Set([
    'src', 'src-tauri', 'tests', 'benches', 'examples',
    'bin', '.github', 'workflows', 'capabilities',
    'permissions', 'node_modules', 'dist',
    'release-assets', 'assets',
    'npm-shrinkwrap.json', 'rust-toolchain.toml',
    'tsconfig.json', 'package.json',
    'package-lock.json', 'tauri.conf.json',
    'cargo.toml', 'cargo.lock', 'codeowners',
    'funding.yml', 'build.rs', '.gitignore',
    'info.plist'
  ]);
  const RESERVED_CANONICAL = {
    'cargo.toml': 'Cargo.toml',
    'cargo.lock': 'Cargo.lock',
    'codeowners': 'CODEOWNERS',
    'funding.yml': 'FUNDING.yml',
    'info.plist': 'Info.plist'
  };
  const seenFolded = new Map();
  for (const { mode, path: p } of entries) {
    const segments = p.split('/');
    let prefix = '';
    for (let i = 0; i < segments.length; i++) {
      // Round-25 مشتبه Win32 (riding hardening; git's
      // core.protectNTFS already refuses these loudly
      // at Windows checkout, so no silent path was
      // shown — but the gate must not call them clean
      // either): a segment ending in a dot or space
      // (package.json., src./evil.js, src /evil.js) is
      // stripped by Win32 to the reviewed name, a
      // reserved device base (con/prn/aux/nul/com1-9/
      // lpt1-9, superscript digits ¹²³ included, with
      // any extension: nul.txt, src/con.js, COM¹.txt)
      // names a device, and < > : " | ? * \ or a
      // control character in a segment is illegal
      // there (src\evil.js is one Linux file, and
      // src/app.js:evil is an ADS spelling). Reject
      // the segment itself, whatever it collides with.
      // Round-26 riding hardening (documented bounds,
      // cheap to close in the same batch): an 8.3
      // short-name segment (SRC-TA~1/…, CAPABI~1,
      // PACKAG~1.JSO, TAURIC~1.JSO — ~<digits> before
      // a dot or the segment end) can merge into the
      // long name it abbreviates where 8.3 creation
      // is enabled, and CONIN$/CONOUT$/CLOCK$ are
      // DOS device names beside con/prn/aux/nul
      // (CONIN$, CONOUT$.txt, src/CONIN$, CLOCK$).
      // No legitimate tracked name carries either;
      // com0/lpt0 are not devices and stay green.
      const segment = segments[i];
      const deviceBase = segment.split('.')[0]
        .replace(/ +$/, '').toLowerCase()
        .replace(/[¹²³]/g, (ch) =>
          ({ '¹': '1', '²': '2', '³': '3' }[ch]));
      if (/[. ]$/.test(segment) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$|clock\$)$/
            .test(deviceBase) ||
          /~\d+(?:\.|$)/.test(segment) ||
          /[<>:"|?*\\\u0000-\u001F\u007F]/.test(segment)) {
        problems.push(p + ': tracked path segment ' +
          JSON.stringify(segment) + ' is not a valid ' +
          'Win32 segment (trailing dot/space, reserved ' +
          'device name, 8.3 short name, or ' +
          'illegal/control character) ' +
          '— Win32 strips or refuses it at checkout, ' +
          'so the Windows runner would not see the ' +
          'tree this gate read (round-25 مشتبه Win32, ' +
          'round-26 8.3/CONIN$ riders)');
      }
      const foldedSegment = foldPathKey(segments[i]);
      if (RESERVED_SEGMENTS.has(foldedSegment) &&
          segments[i] !== (RESERVED_CANONICAL[foldedSegment] ||
            foldedSegment)) {
        problems.push(p + ': tracked path segment ' +
          segments[i] + ' is a case/normalization/fold ' +
          'variant of the reserved tooling name ' +
          foldedSegment + ' — on the case-insensitive ' +
          'Windows/macOS runners cargo/tooling discovers ' +
          'it as ' + foldedSegment + ', so code no ' +
          'ubuntu gate read would execute ' +
          '(round-23 بسيط 7, round-24 بسيط 6)');
      }
      prefix = i === 0 ? segments[0]
        : prefix + '/' + segments[i];
      const isFull = i === segments.length - 1;
      const key = foldPathKey(prefix);
      const seen = seenFolded.get(key);
      if (seen === undefined) {
        seenFolded.set(key, { spelling: prefix, isFull });
      } else if (seen.spelling !== prefix ||
          seen.isFull || isFull) {
        problems.push(p + ': tracked path prefix ' +
          prefix + ' collides with ' + seen.spelling +
          ' when letter case, Unicode normalization and ' +
          'the ſ/ı/ς/µ and ß/ligature full folds are ' +
          'folded — on the ' +
          'case-insensitive Windows/macOS runners the ' +
          'pair merges at checkout, so the signed build ' +
          'would read a file no ubuntu gate read ' +
          '(round-22 بسيط CI-2, round-23 بسيط 7, ' +
          'round-24 بسيط 6)');
        // Keep the first spelling registered; later
        // entries still collide against it.
        if (!seen.isFull && isFull &&
            seen.spelling === prefix) {
          seen.isFull = true;
        }
      }
    }
    if (mode === '120000') {
      problems.push(p + ' is a tracked symlink (mode ' +
        '120000) — symlinks are forbidden in the tree');
    }
    // Round-15 بسيط CI: case-insensitive comparison —
    // Dist/, RELEASE-ASSETS/, src-tauri/Target/ are the
    // same output directories on a Windows runner, and
    // a case-sensitive prefix let them be tracked.
    // Round-24 بسيط 6: the same fold key, so diſt/,
    // node_moduleſ/ and release-aſſets/ are the same
    // forbidden output directories too.
    const foldedPath = foldPathKey(p);
    for (const prefix of TRACKED_FORBIDDEN) {
      if (foldedPath === prefix.slice(0, -1) ||
          foldedPath.startsWith(prefix)) {
        problems.push(p + ' is tracked build output ' +
          'under ' + prefix + ' — generated artifacts ' +
          'must never be committed (a planted binary ' +
          'there reaches the signed release unseen)');
      }
    }
  }
  return problems;
}

test('no tracked build output or symlinks (git ls-files, بسيط CI)', () => {
  if (!fs.existsSync(path.join(root, '.git'))) {
    // The authoring tree is not a git checkout; CI is.
    // There, absence of .git is itself a failure — the
    // gate must not pass vacuously where it matters.
    assert.ok(!process.env.CI,
      '.git missing under CI — tracked-file gate cannot run');
    return;
  }
  const res = spawnSync('git', ['ls-files', '-s', '-z'],
    { cwd: root, encoding: 'utf8' });
  assert.equal(res.status, 0,
    'git ls-files failed: ' + res.stderr);
  const entries = res.stdout.split('\0').filter(Boolean)
    .map((line) => {
      const m = /^(\d+) [0-9a-f]+ \d+\t([\s\S]*)$/.exec(line);
      assert.ok(m, 'unparseable git ls-files line: ' + line);
      return { mode: m[1], path: m[2] };
    });
  assert.ok(entries.length > 50,
    'suspiciously few tracked files: ' + entries.length);
  assert.deepEqual(trackedProblems(entries), [],
    'tracked build output/symlinks drifted');
});

test('tracked gate catches committed artifacts (synthetic)', () => {
  const clean = [
    { mode: '100644', path: 'README.md' },
    { mode: '100644', path: 'src/app.js' },
    { mode: '100644', path: 'src-tauri/src/lib.rs' },
    { mode: '100755', path: 'scripts/tool.sh' },
    { mode: '100644', path: 'src/distribution.js' },
    { mode: '100644', path: 'docs/targets.md' }
  ];
  assert.deepEqual(trackedProblems(clean), [],
    'clean tracked set must pass');
  for (const extra of [
    { mode: '100644', path: 'dist/windows/Meeqat.exe' },
    { mode: '100644', path: 'release-assets/latest.json' },
    { mode: '100644', path: 'node_modules/evil/index.js' },
    { mode: '100644', path: 'src-tauri/target/release/meeqat' },
    { mode: '100644', path: 'src-tauri/gen/schemas/x.json' },
    { mode: '100644',
      path: 'src-tauri/permissions/autogenerated/load_state.toml' },
    { mode: '120000', path: 'src-tauri/permissions' },
    { mode: '120000', path: 'src/app.js' },
    { mode: '120000', path: 'dist' },
    // Round-15 بسيط CI: case variants are the same
    // output directories on Windows.
    { mode: '100644', path: 'Dist/windows/Meeqat.exe' },
    { mode: '100644', path: 'RELEASE-ASSETS/latest.json' },
    { mode: '100644', path: 'src-tauri/Target/release/meeqat' },
    { mode: '100644', path: 'src-tauri/Gen/schemas/x.json' },
    { mode: '100644', path: 'Node_Modules/evil/index.js' },
    { mode: '100644',
      path: 'SRC-TAURI/PERMISSIONS/AUTOGENERATED/x.toml' },
    { mode: '100644', path: 'DIST' },
    // Round-22 بسيط CI-2: case-only collisions with
    // the clean set's README.md / src/app.js.
    { mode: '100644', path: 'readme.md' },
    { mode: '100644', path: 'Readme.md' },
    { mode: '100644', path: 'SRC/APP.JS' },
    { mode: '100644', path: 'src/App.js' },
    { mode: '100644', path: 'Src/app.js' }
  ]) {
    assert.ok(trackedProblems([...clean, extra]).length > 0,
      'tracked artifact must fail: ' + extra.path);
  }
});

test('tracked gate catches directory-level case and ' +
    'NFC/NFD collisions (round-23 بسيط 7, synthetic)', () => {
  const clean = [
    { mode: '100644', path: 'README.md' },
    { mode: '100644', path: 'src/app.js' },
    { mode: '100644', path: 'src/logic.js' },
    { mode: '100644', path: 'src-tauri/src/lib.rs' },
    { mode: '100644', path: 'tests/logic.test.js' }
  ];
  assert.deepEqual(trackedProblems(clean), [],
    'shared ancestors at one spelling must pass');
  // Directory-level case collisions: no full path
  // repeats, but the new file merges into the reviewed
  // directory at checkout on Windows/macOS.
  for (const extra of [
    'SRC-TAURI/tests/evil.rs',
    'SRC-TAURI/src/bin/evil.rs',
    'SRC/evil.js',
    'TESTS/evil.test.js',
    // Singleton reserved spellings: no bin/tests/
    // benches/examples ancestor exists in the clean
    // set (or the real tree) to collide with, yet
    // cargo discovers them on Windows/macOS.
    'src-tauri/src/BIN/evil.rs',
    'src-tauri/TESTS/evil.rs',
    'src-tauri/BENCHES/evil.rs',
    'src-tauri/EXAMPLES/evil.rs',
    '.github/WORKFLOWS/evil.yml',
    'Src-Tauri/src/evil.rs',
    // A tracked file colliding with an existing
    // directory, in either spelling or exact.
    'SRC',
    'TESTS',
    'src',
    'src-tauri/src'
  ]) {
    assert.ok(trackedProblems(
      [...clean, { mode: '100644', path: extra }]).length > 0,
      'directory-level collision must fail: ' + extra);
  }
  // Order does not matter: the colliding entry first
  // still collides with the reviewed tree after it.
  assert.ok(trackedProblems(
    [{ mode: '100644', path: 'SRC/evil.js' }, ...clean])
    .length > 0, 'collision first must fail');
  assert.ok(trackedProblems(
    [{ mode: '100644', path: 'SRC' }, ...clean])
    .length > 0, 'file/dir collision first must fail');
  // NFC/NFD pairs collide at file and directory level
  // (café: U+00E9 vs e + U+0301).
  const cafeNfc = 'src/caf\u00e9.js';
  const cafeNfd = 'src/cafe\u0301.js';
  assert.ok(trackedProblems([...clean,
    { mode: '100644', path: cafeNfc },
    { mode: '100644', path: cafeNfd }]).length > 0,
    'NFC/NFD file pair must fail');
  assert.ok(trackedProblems([...clean,
    { mode: '100644', path: 'caf\u00e9/a.js' },
    { mode: '100644', path: 'cafe\u0301/b.js' }]).length > 0,
    'NFC/NFD directory pair must fail');
  assert.ok(trackedProblems([...clean,
    { mode: '100644', path: 'CAF\u00c9.js' },
    { mode: '100644', path: cafeNfd.replace('src/', '') }])
    .length > 0, 'case+NFC/NFD pair must fail');
  // Green controls: one non-ASCII spelling alone,
  // distinct lookalike directories, and a plain new
  // file inside an existing directory at its exact
  // spelling (other gates judge its content; the
  // collision gate must not over-block it).
  for (const extra of [
    cafeNfc,
    'src2/evil.js',
    'tests2/evil.test.js',
    'src-tauri/tests/evil.rs',
    'src-tauri/benches/evil.rs',
    'src-tauri/examples/evil.rs',
    'src-tauri/src/bin/other.rs',
    'docs/examples.md',
    'src/testing/helper.js',
    'docs/caf\u00e9.md'
  ]) {
    assert.deepEqual(trackedProblems(
      [...clean, { mode: '100644', path: extra }]), [],
      'legitimate tracked path must pass: ' + extra);
  }
});

test('tracked gate catches ſ/ı/ς/µ path folds ' +
    '(round-24 بسيط 6, synthetic)', () => {
  const clean = [
    { mode: '100644', path: 'README.md' },
    { mode: '100644', path: 'src/app.js' },
    { mode: '100644', path: 'src/logic.js' },
    { mode: '100644', path: 'src-tauri/src/lib.rs' },
    { mode: '100644',
      path: 'src-tauri/capabilities/default.json' },
    { mode: '100644', path: 'tests/logic.test.js' }
  ];
  assert.deepEqual(trackedProblems(clean), [],
    'clean tracked set must pass');
  // Every spelling the round-24 audit named: ſ folds
  // to s and ı to i on NTFS/APFS, so each merges into
  // (or is discovered as) the canonical tooling name
  // at checkout on Windows/macOS.
  for (const extra of [
    'ſrc/evil.js',
    'ſrc/app.js',
    'teſts/evil.test.js',
    'ſrc-tauri/tests/evil.rs',
    'ſrc-tauri/capabilities/evil.json',
    'src-tauri/capabilitieſ/evil.json',
    'capabilitieſ/evil.json',
    'npm-ſhrinkwrap.json',
    'ruſt-toolchain.toml',
    'tſconfig.json',
    'node_moduleſ/evil/index.js',
    'node_moduleſ',
    'diſt/windows/Meeqat.exe',
    'diſt',
    'release-aſſets/latest.json',
    'release-aſſets',
    'src-tauri/src/bın/evil.rs',
    'ſrc-tauri/target/release/meeqat'
  ]) {
    assert.ok(trackedProblems(
      [...clean, { mode: '100644', path: extra }]).length > 0,
      'folded tooling spelling must fail: ' + extra);
    assert.ok(trackedProblems(
      [{ mode: '100644', path: extra }, ...clean]).length > 0,
      'folded tooling spelling first must fail: ' + extra);
  }
  // The σ/ς and µ/μ pairs: distinct under toLowerCase,
  // one name under the NTFS/APFS fold, at directory
  // and file level, in either order.
  for (const pair of [
    ['σ/evil.js', 'ς/evil.js'],
    ['ς/evil.js', 'σ/evil.js'],
    ['src/σ.js', 'src/ς.js'],
    ['µ/evil.js', 'μ/evil.js'],
    ['μ/evil.js', 'µ/evil.js'],
    ['src/µ.js', 'src/μ.js']
  ]) {
    assert.ok(trackedProblems([...clean,
      { mode: '100644', path: pair[0] },
      { mode: '100644', path: pair[1] }]).length > 0,
      'fold pair must fail: ' + pair.join(' + '));
  }
  // Green controls: one fold spelling alone with no
  // canonical counterpart and no reserved name, the
  // exact canonical tooling spellings (other gates
  // judge their content), and lookalike names that
  // fold to nothing reserved.
  for (const extra of [
    'σ/evil.js',
    'ς/evil.js',
    'µ/evil.js',
    'μ/evil.js',
    'docs/caf\u00e9.md',
    'src-tauri/capabilities/extra.json',
    'npm-shrinkwrap.json',
    'rust-toolchain.toml',
    'tsconfig.json',
    'docs/capabilities.md',
    'src/distribution.js',
    'src2/evil.js'
  ]) {
    assert.deepEqual(trackedProblems(
      [...clean, { mode: '100644', path: extra }]), [],
      'legitimate tracked path must pass: ' + extra);
  }
});

test('tracked gate catches the 19 remaining simple ' +
    'case folds (round-25 بسيط 5, synthetic)', () => {
  const clean = [
    { mode: '100644', path: 'README.md' },
    { mode: '100644', path: 'src/app.js' },
    { mode: '100644', path: 'tests/logic.test.js' }
  ];
  assert.deepEqual(trackedProblems(clean), [],
    'clean tracked set must pass');
  // Every remaining simple-fold letter with its fold
  // partner (uppercase-then-lowercase), at directory
  // and file level, in either order: distinct under
  // toLowerCase, one name under NTFS/APFS folding.
  const pairs = [
    ['\u0345', '\u03B9'], ['\u03D0', '\u03B2'],
    ['\u03D1', '\u03B8'], ['\u03D5', '\u03C6'],
    ['\u03D6', '\u03C0'], ['\u03F0', '\u03BA'],
    ['\u03F1', '\u03C1'], ['\u03F5', '\u03B5'],
    ['\u1C80', '\u0432'], ['\u1C81', '\u0434'],
    ['\u1C82', '\u043E'], ['\u1C83', '\u0441'],
    ['\u1C84', '\u0442'], ['\u1C85', '\u0442'],
    ['\u1C86', '\u044A'], ['\u1C87', '\u0463'],
    ['\u1C88', '\uA64B'], ['\u1E9B', '\u1E61'],
    ['\u1FBE', '\u03B9'],
    // The two iota spellings fold to each other too.
    ['\u0345', '\u1FBE'],
    // Both Cyrillic te spellings fold to one partner.
    ['\u1C84', '\u1C85']
  ];
  for (const [a, b] of pairs) {
    for (const [first, second] of [[a, b], [b, a]]) {
      assert.ok(trackedProblems([...clean,
        { mode: '100644', path: first + '/evil.js' },
        { mode: '100644', path: second + '/evil.js' }])
        .length > 0,
        'fold directory pair must fail: ' +
        JSON.stringify([first, second]));
      assert.ok(trackedProblems([...clean,
        { mode: '100644', path: 'src/' + first + '.js' },
        { mode: '100644', path: 'src/' + second + '.js' }])
        .length > 0,
        'fold file pair must fail: ' +
        JSON.stringify([first, second]));
    }
  }
  // The uppercase partner folds the same way
  // (ϰ beside Κ, ᲂ beside О).
  for (const pair of [['\u03F0', '\u039A'],
      ['\u1C82', '\u041E'], ['\u1E9B', '\u1E60']]) {
    assert.ok(trackedProblems([...clean,
      { mode: '100644', path: pair[0] + '/evil.js' },
      { mode: '100644', path: pair[1] + '/evil.js' }])
      .length > 0,
      'uppercase fold pair must fail: ' +
      JSON.stringify(pair));
  }
  // Green controls: each fold spelling alone (none
  // folds to ASCII or to a reserved tooling name),
  // its partner alone, and ordinary non-ASCII names.
  for (const [a, b] of pairs) {
    for (const extra of [a + '/evil.js', b + '/evil.js',
        'src/' + a + '.js', 'docs/' + b + '.md']) {
      assert.deepEqual(trackedProblems(
        [...clean, { mode: '100644', path: extra }]), [],
        'singleton fold spelling must pass: ' +
        JSON.stringify(extra));
    }
  }
  for (const extra of ['docs/café.md', 'src2/evil.js',
      'docs/naïve.txt']) {
    assert.deepEqual(trackedProblems(
      [...clean, { mode: '100644', path: extra }]), [],
      'legitimate tracked path must pass: ' + extra);
  }
});

test('tracked gate rejects Win32-invalid segments ' +
    '(round-25 مشتبه, synthetic)', () => {
  const clean = [
    { mode: '100644', path: 'README.md' },
    { mode: '100644', path: 'src/app.js' },
    { mode: '100644', path: 'src-tauri/src/lib.rs' },
    { mode: '100644', path: '.github/workflows/build.yml' }
  ];
  assert.deepEqual(trackedProblems(clean), [],
    'clean tracked set must pass');
  for (const extra of [
    // Trailing dot/space in a file or directory
    // segment: Win32 strips it to the reviewed name.
    'npm-shrinkwrap.json.', 'npm-shrinkwrap.json ',
    'json.py.', 'src./evil.js', 'src /evil.js',
    'package.json.', 'package.json ',
    'rust-toolchain.toml.', 'tsconfig.json.',
    'node_modules./evil/index.js', 'dist./Meeqat.exe',
    'release-assets./latest.json',
    'src-tauri/target./release/meeqat',
    'src-tauri/gen./schemas/x.json',
    'Cargo.lock.', 'package-lock.json.',
    'docs/readme.md.', 'docs/readme.md ',
    // Reserved device bases, any case, any extension,
    // superscript digits included.
    'con', 'CON', 'con.txt', 'nul.txt', 'src/con.js',
    'prn', 'aux.json', 'NUL', 'com1', 'com9.txt',
    'lpt1', 'LPT9.log', 'COM¹.txt', 'com²', 'lpt³.txt',
    'src/aux/evil.js', 'con .txt',
    // Illegal characters and control characters.
    'src\\evil.js', 'src/app.js:evil', 'docs/a<b.md',
    'docs/a>b.md', 'docs/a"b.md', 'docs/a|b.md',
    'docs/a?b.md', 'docs/a*b.md', 'docs/a\tb.md',
    'docs/a\u0001b.md', 'docs/a\u007Fb.md'
  ]) {
    assert.ok(trackedProblems(
      [...clean, { mode: '100644', path: extra }])
      .some((problem) => problem.includes('Win32')),
      'Win32-invalid segment must fail: ' +
      JSON.stringify(extra));
  }
  // Green controls: lookalike bases that are not
  // devices, dots/spaces inside a segment, and the
  // exact canonical tooling spellings.
  for (const extra of [
    'console.txt', 'conman.js', 'null.txt',
    'auxiliary.md', 'prn2.txt', 'com10.txt', 'com0.txt',
    'lpt0.txt', 'docs/my file.md', 'docs/a.b.c.md',
    'src/distribution.js', 'docs/targets.md',
    'npm-shrinkwrap.json', 'rust-toolchain.toml',
    'tsconfig.json', 'docs/café.md'
  ]) {
    assert.deepEqual(trackedProblems(
      [...clean, { mode: '100644', path: extra }]), [],
      'legitimate tracked path must pass: ' + extra);
  }
});

test('tracked gate catches APFS full folds, 8.3 short ' +
    'names and CONIN$ devices (round-26 بسيط 1 + ' +
    'riders, synthetic)', () => {
  const clean = [
    { mode: '100644', path: 'README.md' },
    { mode: '100644', path: 'src/app.js' },
    { mode: '100644', path: 'src-tauri/src/lib.rs' },
    { mode: '100644',
      path: 'src-tauri/capabilities/widget.json' },
    { mode: '100644', path: 'src-tauri/Info.plist' },
    { mode: '100644', path: 'assets/icon-source.png' },
    { mode: '100644', path: 'package.json' },
    { mode: '100644', path: 'src-tauri/Cargo.toml' },
    { mode: '100644', path: '.github/FUNDING.yml' },
    { mode: '100644', path: 'CODEOWNERS' }
  ];
  assert.deepEqual(trackedProblems(clean), [],
    'clean tracked set with canonical spellings ' +
    'must pass');
  // Collision pairs: ß/ẞ and the FB00–FB06 ligatures
  // full-fold to ASCII on APFS, at file and directory
  // level, in either order.
  for (const pair of [
    ['straße.txt', 'strasse.txt'],
    ['strasse.txt', 'straße.txt'],
    ['ﬀ.txt', 'ff.txt'],
    ['ﬁle.txt', 'file.txt'],
    ['ﬂ.txt', 'fl.txt'],
    ['ﬃ.txt', 'ffi.txt'],
    ['ﬄ.txt', 'ffl.txt'],
    ['ﬅ.txt', 'st.txt'],
    ['ﬆ.txt', 'st.txt'],
    ['ẞ.txt', 'ss.txt'],
    ['ß.txt', 'ss.txt'],
    ['straße/evil.js', 'strasse/evil.js'],
    ['src/ﬁle.js', 'src/file.js'],
    // Round-27 بسيط 5: the non-ASCII full folds
    // (F1–F8 of the round-27 CI audit) — Greek
    // ypogegrammeni, ŉ, և, the Armenian ligatures
    // and ẚ merge with their casefold spelling on
    // APFS, capital ᾈ included (it lower-cases onto
    // ᾀ first). Keep in sync with round12.
    ['\u1F80.txt', '\u1F00\u03B9.txt'],
    ['\u1FB3.txt', '\u03B1\u03B9.txt'],
    ['\u0149.txt', '\u02BCn.txt'],
    ['\u0587.txt', '\u0565\u0582.txt'],
    ['\uFB13.txt', '\u0574\u0576.txt'],
    ['\u1E9A.txt', 'a\u02BE.txt'],
    ['\u1FF3.txt', '\u03C9\u03B9.txt'],
    ['\u1F88.txt', '\u1F00\u03B9.txt'],
    ['\u1F80/evil.js', '\u1F00\u03B9/evil.js'],
    ['src/\uFB17.js', 'src/\u0574\u056D.js']
  ]) {
    assert.ok(trackedProblems([...clean,
      { mode: '100644', path: pair[0] },
      { mode: '100644', path: pair[1] }]).length > 0,
      'full-fold pair must fail: ' + pair.join(' + '));
  }
  // Merging singletons: no counterpart in the clean
  // set to collide with, yet APFS discovery reads
  // them under the reviewed name. permissions joins
  // the reserved set (permıssions passed this twin
  // while round12 caught it), and the reviewed
  // basenames' fold/case variants are refused the
  // same way.
  for (const extra of [
    'src-tauri/permißions/evil.json',
    'src-tauri/permiẞions/evil.json',
    'permıssions/evil.toml',
    'src-tauri/permıssions/evil.toml',
    'PERMISSIONS/evil.toml',
    'ruﬆ-toolchain.toml',
    'release-aßets/evil.exe',
    'release-aßets',
    'src-tauri/Info.pliﬆ',
    'src-tauri/info.plist',
    'src-tauri/INFO.PLIST',
    'aßets/evil.png',
    'aſsets/evil.png',
    'ASSETS/evil.png',
    '.github/workﬂows/evil.yml',
    'package.jſon',
    'PACKAGE.JSON',
    'package-lock.jſon',
    'src-tauri/tauri.conf.jſon',
    'src-tauri/taurı.conf.json',
    'CARGO.TOML',
    'src-tauri/cargo.toml',
    'src-tauri/CARGO.LOCK',
    'codeownerſ',
    '.github/fundıng.yml',
    '.github/Funding.yml',
    'src-tauri/buıld.rs',
    'src-tauri/build.rſ',
    '.gıtignore'
  ]) {
    assert.ok(trackedProblems(
      [...clean, { mode: '100644', path: extra }])
      .length > 0,
      'full-fold singleton must fail: ' + extra);
    assert.ok(trackedProblems(
      [{ mode: '100644', path: extra }, ...clean])
      .length > 0,
      'full-fold singleton first must fail: ' + extra);
  }
  // 8.3 short names and the CONIN$/CONOUT$/CLOCK$
  // devices (round-26 riders).
  for (const extra of [
    'SRC-TA~1/capabilities/evil.json',
    'src-tauri/CAPABI~1/evil.json',
    'PACKAG~1.JSO',
    'src-ta~1/evil.rs',
    'src-tauri/TAURIC~1.JSO',
    'docs/READM~1.MD',
    'CONIN$', 'CONOUT$.txt', 'src/CONIN$',
    'CLOCK$', 'conin$.txt', 'clock$.txt',
    'src/conout$', 'ConIn$'
  ]) {
    assert.ok(trackedProblems(
      [...clean, { mode: '100644', path: extra }])
      .some((problem) => problem.includes('Win32')),
      '8.3/device segment must fail: ' + extra);
  }
  // Green controls: a full-fold spelling alone with
  // no reviewed counterpart, exact canonical
  // spellings (other gates judge place/content),
  // lookalike ~ names that are not 8.3, and com0/lpt0
  // (not devices).
  for (const extra of [
    'docs/straße.md',
    'docs/ﬁle.md',
    'src/café.js',
    // ß folds to ss, so this is npm-sshrinkwrap.json,
    // not the shrinkwrap name (round-26 Z18, inert).
    'npm-ßhrinkwrap.json',
    'docs/assets.md',
    'src/distribution.js',
    'docs/my~file.md',
    'docs/file~1a.txt',
    'docs/a~b.txt',
    'com0.txt', 'lpt0.txt', 'com0', 'lpt0',
    'conin.txt', 'clock.txt', 'conout.txt',
    'docs/info.plist.md',
    'docs/package.json.md',
    // Round-27 بسيط 5 controls: a non-ASCII
    // full-fold spelling alone, colliding with
    // nothing and merging into no reviewed name,
    // stays clean.
    'docs/\u1F80-notes.md', 'docs/\u0587.md',
    'docs/\uFB13-notes.md', 'docs/\u0149.md'
  ]) {
    assert.deepEqual(trackedProblems(
      [...clean, { mode: '100644', path: extra }]), [],
      'legitimate tracked path must pass: ' + extra);
  }
  assert.ok(trackedProblems([...clean,
    { mode: '100644',
      path: 'src-tauri/permissions/autogenerated/x.toml' }])
    .length > 0,
    'autogenerated permissions output must fail');
});

// Working-tree symlink scan (lstat; never follows).
// .git/node_modules/target/gen interiors are tooling or
// build output, but those paths THEMSELVES as symlinks
// are flagged before any skip.
const SCAN_SKIP = new Set([
  '.git', 'node_modules', 'src-tauri/target', 'src-tauri/gen'
]);
function symlinkProblems(base) {
  const problems = [];
  const walk = (relDir) => {
    const abs = relDir === '.' ? base
      : path.join(base, relDir);
    for (const entry of fs.readdirSync(abs,
        { withFileTypes: true })) {
      const rel = relDir === '.' ? entry.name
        : relDir + '/' + entry.name;
      if (entry.isSymbolicLink()) {
        if (rel !== '.git' && rel !== 'node_modules') {
          problems.push(rel + ' is a symlink in the tree');
        }
        continue;
      }
      if (SCAN_SKIP.has(rel)) continue;
      if (entry.isDirectory()) walk(rel);
    }
  };
  walk('.');
  return problems;
}

test('working tree carries no symlinks (متوسط CI 7)', (t) => {
  assert.deepEqual(symlinkProblems(root), [],
    'symlink in the working tree');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meeqat-r14-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'src-tauri'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'planted'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'planted', 'evil.json'), '{}');
  try {
    fs.symlinkSync(path.join(dir, 'planted'),
      path.join(dir, 'src-tauri', 'permissions'), 'dir');
  } catch (err) {
    if (process.env.CI) throw err;
    assert.equal(process.platform, 'win32',
      'symlink creation failed unexpectedly: ' + err.message);
    return;
  }
  assert.ok(symlinkProblems(dir)
    .some((p) => p.includes('src-tauri/permissions')),
    'planted permissions symlink must fail');
});

// ------------------------------------------------------------------
// بسيط CI: HTML/offline evasions in src
// ------------------------------------------------------------------

function decodeEntities(text) {
  return text
    .replace(/&#x([0-9a-fA-F]+);?/g, (_, h) =>
      String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d) =>
      String.fromCodePoint(Number(d)))
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

// Computed/bound/Reflect key names: the offline
// scan's NETWORK_COMPUTED_NAMES + DECODER_COMPUTED_NAMES
// (tests/offline.test.js) as they stand, plus the
// round-22 HTML-sink additions setHTMLUnsafe/srcdoc —
// srcdoc was already judged in HTML above, and both
// names are in this twin's scope in their JS
// dot/bracket/compound/bound/Reflect spellings — and
// innerHTML, whose wrapped/Reflect/setAttribute forms
// round 23 closed in offline and this twin now
// mirrors (round-24 riding mirror). The rest of the
// offline HTML-sink family (outerHTML,
// insertAdjacentHTML, DOMParser, setHTML,
// createContextualFragment, parseHTMLUnsafe) was
// never mirrored here and stays offline-only;
// document.write/writeln is judged by the targeted
// receiver patterns below, not by this name set, so
// obj.write and a 'write' label stay green. This
// twin is the second defense for the network/decoder
// names and the round-22/23 forms.
const NETWORK_NAMES = new Set([
  'fetch', 'Worker', 'SharedWorker', 'importScripts',
  'XMLHttpRequest', 'WebSocket', 'EventSource',
  'sendBeacon', 'RTCPeerConnection', 'serviceWorker',
  'WebTransport', 'fetchLater',
  'atob', 'btoa', 'eval', 'Function', 'constructor',
  'fromCharCode', 'fromCodePoint', 'unescape',
  'setHTMLUnsafe', 'srcdoc', 'innerHTML',
  // Round-28 riding mirror: requestSubmit on any
  // receiver and worklet addModule are pinned by
  // name (no shipped use), so their computed/bound/
  // Reflect spellings join this set too.
  // Round-29 riding mirror: submit, requestSubmit's
  // sister, joins them the same way.
  'requestSubmit', 'addModule', 'submit'
]);

// Round-16 بسيط CI: this gate had computed-access
// patterns only, so call spellings passed it entirely
// — plainly, and in the comment-gap forms the audit
// named: import/*x*/('data:…'), Worker /*x*/ (…),
// Function /*x*/ (…), atob /*x*/ (…) (\s*\( does not
// know a comment). Mirror the offline scan's call
// patterns (tests/offline.test.js NETWORK_API /
// DECODER_API, GAP included, alias alternative
// included) so both scans judge the same spellings;
// keep the two copies in sync. import keeps its prose
// guard (import (round-7 …) passes, a comment in the
// gap is code and needs no quote).
// Round-23 riding recommendation (gates audit): the
// round-22 offline names never reached this twin —
// spaced dynamic import with a non-literal argument,
// WebTransport, fetchLater, a string first timer
// argument, createElement of a loading element,
// window.open, location.assign/replace/href=,
// unescape, WebAssembly.instantiate, and
// setHTMLUnsafe/srcdoc all passed it while offline
// caught them on the same files. They are mirrored
// below (call/member/bracket/compound/bound/Reflect/
// alias/call-member/tagged spellings as offline
// judges them; the form-shaped createElement/timer
// arguments in srcEvasionProblems).
// Round-24 riding mirror: the round-23 adjacent
// expansions then lagged the same way — bare/global
// open and wrapped window/location receivers,
// assigning location itself, the other loading
// elements (link/img/audio/video/source/track/base/
// form/meta) through createElement call/bind/apply/
// NS, new Image()/new Audio(u), loading-element
// src/href/data/poster/action assignment and
// setAttribute('src'|'href', u), the grouped/spread/
// wrapped/call/bind/apply string timer and
// WebAssembly compile/compileStreaming/Module/
// Instance, and the wrapped innerHTML family
// ([document][0].write, (Document.prototype).write,
// Document['prototype'].write, a wrapped Reflect
// target, [Reflect][0].set, the fetch/eval Reflect
// twins, setAttribute('srcdoc'|'onclick', …)) all
// passed this twin while offline caught them. They
// are mirrored below in their dot/bracket/compound/
// bound/Reflect spellings where this regex twin can
// spell them.
// Round-25 riding mirror: the twin then lagged the
// round-24 offline names the same way — img.srcset=u,
// open.call(null, u), [window].at(0).open(u),
// caches.open(…).add(u), new globalThis['Image'](),
// setAttribute('poster', u), setTimeout({toString:…},
// 0) and document.createAttribute('onclick') all
// passed it while offline caught them. They are
// mirrored below with their compound/bound/bracket
// sisters where this regex twin can spell them
// (srcset on img/source, the loading attribute names
// in setAttribute/createAttribute, bare/global
// caches, the .at(0) wrapper, bracket Image/Audio,
// an object/String.raw timer argument). Bounds, as
// documented for offline: a
// renamed window/location/WebAssembly/document or a
// key/argument computed elsewhere is dataflow outside
// this scan. What this twin cannot copy is offline's
// placeholder scanner: it reads raw (and
// escape-decoded) text, so a comment or label
// spelling an exact call form (// open(u),
// // document.createElement('img')) flags here where
// offline's placeholder scan stays green, and a
// benign dot-Reflect form (Reflect.get(el,
// 'textContent')) flags under the blanket Reflect
// refusal below where offline stays green — the
// shipped tree carries neither, and the shipped
// legitimate spellings (new Audio() with no argument,
// audio.src=, createElement('a'/'input'), a function
// timer argument, WebAssembly.validate, the
// syncLocation(location) parameter reassignment)
// stay green. Offline also scans src/ recursively
// while this twin reads the first level's html/js
// only; offline remains the primary gate.
// Round-26 riding mirror: the twin then lagged the
// round-25 offline names the same way —
// form.requestSubmit(), a generic x.background = u,
// FontFace, setAttribute('http-equiv', …), CSSOM
// url( loading (cssText/backgroundImage/
// setProperty and their style.background/
// insertRule/setAttribute('style', …) sisters), and
// the round-25 identity unwrapping (concat/spread/
// Array.of/Array.from/flat/sort/toSorted/with/fill/
// copyWithin/values().next().value, Object.assign
// and object-spread extraction, a constant
// arithmetic/ternary index, Reflect.get on a literal
// carrier, a descriptor .value) on the network/
// navigation/document/timer receivers all passed it
// while offline caught them. They are mirrored in
// srcEvasionProblems below with their compound/
// bound/bracket sisters where this regex twin can
// spell them, shipped shapes green (the cssText
// assignment without url(, setProperty('--scale',
// …), el.style.background = 'red', the adhan
// audio.src, the export a.href). The documented
// twin bounds stay bounds, not failures: no
// placeholder scanner (a comment spelling an exact
// call form flags here), first-level html/js only,
// the rest of the offline sink family offline-only,
// and a renamed/computed-elsewhere receiver is
// dataflow outside this scan.
// Round-28 riding mirror: the twin then lagged the
// round-27 and round-28 offline names the same way
// — frames as a window identity, attributeStyleMap
// and constructable-stylesheet loading
// (replaceSync/replace with a url(/@import argument,
// adoptedStyleSheets assignment), a url(/@import
// literal anywhere in JS/HTML, imagesrcset, the
// literal-iterator spread and valueOf/IIFE/WeakRef
// identity wrappers, and the round-28 sisters
// ([Symbol.iterator]() and values().toArray()
// extraction, method-shorthand identity, image-set(
// with no url(, worklet addModule, requestSubmit on
// a generic receiver, and a CSS-escaped url/@import
// name) all passed it while offline caught them on
// the same files. They are mirrored in
// srcEvasionProblems below with their compound/
// bound/bracket sisters where this regex twin can
// spell them, shipped shapes green (frames
// .postMessage, attributeStyleMap.set('color', …),
// replaceSync('body{color:red}'), reading
// adoptedStyleSheets/imageSrcset, a generic wrapped
// receiver). The round-25/26 label controls naming
// url(x) in a string and the generic
// obj.requestSubmit() control are superseded by
// these pins, exactly as offline superseded them.
// The documented twin bounds stay bounds, not
// failures: no placeholder scanner (a comment
// spelling url( or an exact call form flags here
// where offline stays green), first-level html/js
// only, the rest of the offline sink family
// offline-only, and a renamed/computed-elsewhere
// receiver (alias through a variable, Object.values,
// a callback extraction) is dataflow outside this
// scan — offline remains the primary gate.
// Round-29 riding mirror: the twin then lagged the
// round-29 literal-identity and form names the same
// way — class-field arrow/function identity, a
// quoted class method, bind on a literal method, a
// private method behind a public wrapper, literal
// class inheritance, a literal prototype
// (Object.create/setPrototypeOf/C.prototype.m=), an
// awaited async identity and Array.fromAsync, and
// Iterator.from([window]) passed it, as did the
// round-29 form names (submit on a generic/bracket/
// compound receiver and on document.forms[0]/
// namedItem/querySelector('form'),
// document.forms[0].action=, a generic .ping=) and
// the older offline names el.href=/buttonEl
// .formAction= — while offline caught the
// class-field/quoted/bind/href/formAction forms
// already and its round-29 batch rides the rest.
// They are mirrored in srcEvasionProblems below
// with their compound/bound/bracket sisters where
// this regex twin can spell them, shipped shapes
// green (a.href = URL.createObjectURL(blob), a
// generic .data=/.action=/.poster= on an ordinary
// object, cross-fade("…")/image("…") with a string,
// document.fonts.load alone, the lowercase expando
// link.imagesrcset = u). The generic
// obj.submit() controls of the round-26/28 mirrors
// are superseded by the submit pin, exactly as
// obj.requestSubmit() was in round 28. The
// documented twin bounds stay bounds, not
// failures: no placeholder scanner (a comment
// spelling an exact call form flags here where
// offline stays green — stricter on comment forms),
// first-level html/js only, the rest of the offline
// sink family offline-only in part, and a renamed/
// computed-elsewhere receiver (alias through a
// variable, Object.values, a callback extraction, a
// class bound through a variable) is dataflow
// outside this scan — offline remains the primary
// gate.
// Round-30 riding mirror: the twin then lagged the
// round-30 literal-identity and deterministic-
// dispatch names the same way — a static block
// assigning the identity (C.m=/this.m=/
// C.prototype.m=), a constructor assigning this.m=
// an arrow or returning a literal object, super.m()
// through a wrapper, a literal __proto__ method, an
// Object.create descriptor with an arrow value,
// defineProperty/assign on the prototype, a
// function-constructor (this.m=/C.prototype=
// reassignment), setPrototypeOf on an instance,
// Object.create((class{…}).prototype),
// getPrototypeOf(new C()), awaited
// Promise.all/race/any on a literal, Reflect.apply
// on a literal method (already refused blanketly
// below; spelled out in the mirror anyway) and bind
// twice — on window/document/location/setTimeout/
// frames alike — as did the deterministic dispatch
// (formEl/myForm/formElement.action=,
// document.links[0].click(),
// querySelector('a').click(),
// getElementsByTagName('a')[0].click()), while
// offline/round12/the contracts caught most of them
// already and their round-30 batches ride the rest.
// They are mirrored in srcEvasionProblems below with
// their compound/bound/bracket sisters where this
// regex twin can spell them, shipped shapes green
// (obj.action = u, querySelector('div').click(), a
// generic a.click(), a.href =
// URL.createObjectURL(blob)). The documented twin
// bounds stay bounds, not failures: no placeholder
// scanner (a comment or string spelling an exact
// form flags here where offline stays green —
// stricter on comment/string forms), first-level
// html/js only, part of the offline sink family
// offline-only, the identity patterns require the
// immediate use after the literal definition, and a
// renamed/computed-elsewhere receiver (alias through
// a variable, Object.values, a callback extraction,
// a class bound through a variable) is dataflow
// outside this scan — offline remains the primary
// gate.
// Round-31 riding mirror: the twin then lagged the
// round-31 sisters the original gates already catch
// (and the round-31 fixes ride) — static-block
// assign/define/bracket, constructor bracket and a
// returned getter, super getter/static/call and
// super['m'](), a get descriptor, defineProperties
// on a literal, assign on an instance, groupBy in
// its Object/Map forms, fromAsync identity mappers
// (x=>x, async x=>x, (x)=>(x)), a nested awaited
// Promise.all [[window]][0][0], a tagged-template
// literal identity ((s)=>window)`x` in every body,
// awaited Promise.try/new Promise, freeze/seal/
// preventExtensions identity, constructor assign/
// define on this, logical/destructuring assignment
// and if(true)/try inside static blocks and
// constructors, and a constructor returning an
// assign/create-descriptor/instance — on window/
// document/location/setTimeout/frames alike — as
// did the deterministic dispatch form2/formA/
// formEl2/loginForm.action= and click() on
// querySelector(':is(a)'/':where(a)'/':is(a,area)'/
// 'area'). They are mirrored in srcEvasionProblems
// below, shipped shapes green (obj.action = u,
// querySelector('div').click(), a generic
// a.click(), a.href = URL.createObjectURL(blob)).
// What still lags, documented not claimed: a
// constructor with parameters or an extra statement
// and any identity use separated from its literal
// definition (the unmodelled-body/dataflow bound),
// a groupBy key computed in the callback, an
// async tagged identity (a Promise, inert here),
// and form-ish names outside the pinned list
// (platform/format carry the substring, not the
// token). The documented twin bounds stay bounds:
// no placeholder scanner (stricter on comment/
// string forms), first-level html/js only, part of
// the offline sink family offline-only, and a
// renamed/computed-elsewhere receiver is dataflow
// outside this scan — offline remains primary.
// Round-32 riding mirror: the twin then lagged the
// deterministic submit click offline closed in
// round 31 (button/input[type=submit],
// input[type=image]) and the round-32 sisters — a
// default-type button (button:not([type]),
// button[type=""], button[type=foo],
// :where(button:not([type])); a bare button and
// button[type=button] stay green), private static
// through a public wrapper naming the class
// (C.#m()), super in a literal object, ((x)=>x)
// .apply/.bind, (window?.valueOf()) and its
// document/location/setTimeout sisters,
// Object.assign(window, {})/Object.create(window)/
// setPrototypeOf({}, window) spelled out (some
// flagged only incidentally through the member
// pattern), an awaited Promise['resolve'] and
// [].concat(window)[0] on every root, and a
// literal-receiver [window].map(x=>x)/
// flatMap(x=>[x])/find(()=>true)/filter(()=>true).
// The stripper family (template interpolation,
// division/regex confusion, a comment ending at
// U+2028/U+2029/\r) is judged as this regex twin
// can spell it: it has no stripper, so executed
// code inside ${…}, between division slashes or
// after a LineTerminator already flags in the raw
// scan, and the comment gap now ends at the full
// LineTerminator set. The documented twin bounds
// stay bounds: no placeholder scanner (a comment,
// string, template prose or regex spelling an
// exact form flags here where offline stays green
// — stricter, not a hole), first-level html/js
// only, part of the offline sink family
// offline-only, a computed selector or a selector
// shape outside the spelled compounds, and a
// renamed/computed-elsewhere receiver (alias
// through a variable, Object.values, a callback
// extraction) is dataflow outside this scan —
// offline remains the primary gate.
// Round-33 riding mirror: the round-32 mirror was
// spelling-sensitive (the same private-static /
// super-object / literal-getter forms without
// semicolons passed, as did a CSS-escaped selector
// value, a concatenated selector literal and
// :-webkit-any(a)), and the round-33 literal-
// identity channels passed it too — a tagged
// template returning its interpolation,
// Array.prototype.at/slice.call on a literal array,
// Function.prototype.call/apply.call on a literal
// identity, and a rest/default/pattern parameter
// identity invoked in place — on window/document/
// location/setTimeout/frames alike, while offline
// (and, for the channels, round12/the contracts in
// their own batches) caught them. They are mirrored
// in srcEvasionProblems below: the semicolon is
// optional in the round-32 identity patterns, a
// literal concatenation joins before the form scan
// so a compound selector spells one selector, the
// prefixed -any wrappers wrap like :is/:where, and
// every channel judges through the same unwrapped-
// receiver judgement. button/input[formaction]
// alone flags with the submit click, mirroring
// offline's round-33 judgement (the selector
// names a control carrying the submission URL;
// only type=button/reset beside it stays green,
// as offline judges). The documented twin bounds
// stay bounds: no placeholder scanner (stricter on
// comment/string forms), first-level html/js only,
// part of the offline sink family offline-only, a
// computed selector or a selector shape outside
// the spelled compounds, the identity patterns
// require the immediate use after the literal
// definition, and a renamed/computed-elsewhere
// receiver (alias through a variable,
// Object.values, a callback extraction, a class
// bound through a variable) is dataflow outside
// this scan — offline remains the primary gate.
const SRC_GAP =
  String.raw`(?:\s|/\*[\s\S]*?\*/|` +
  String.raw`//[^\n\r\u2028\u2029]*` +
  String.raw`(?:\r\n|[\n\r\u2028\u2029]|$))*`;
const SRC_ALIAS_PREFIX =
  String.raw`(?:===?|!==?|&&|\|\||\?\?|=>|\.\.\.|` +
  String.raw`[=(,\[:?+!~;{}]|` +
  String.raw`\b(?:return|case|yield|await)\s+)`;
// Round-24 riding mirror: the identity wrappers
// offline's wrappedSpan expands — [x][0], [x,][0],
// [0, x][1], (0, x) and grouping parens — around a
// literal name or member chain, so [window][0].open,
// [location][0].assign, [WebAssembly][0].compile and
// [document][0].write spell the same member access
// as the bare forms. The caller guards the character
// before the wrapper (no word/dot/quote), so
// obj[window][0].open and obj.open stay green.
const srcWrapped = (name) =>
  String.raw`(?:\[\s*(?:${name})\s*,?\s*\]\s*\[\s*0\s*\]|` +
  String.raw`\[\s*0\s*,\s*(?:${name})\s*\]\s*\[\s*1\s*\]|` +
  // Round-25 riding mirror: [window].at(0) (and
  // .at()/at(-1), the same element) unwraps like
  // [window][0]; [window].at(1) is undefined and
  // stays green.
  String.raw`\[\s*(?:${name})\s*,?\s*\]\s*\.\s*at\s*\(\s*(?:0|-1|['"\x60]0['"\x60])?\s*\)|` +
  String.raw`\[\s*0\s*,\s*(?:${name})\s*\]\s*\.\s*at\s*\(\s*(?:1|-1)\s*\)|` +
  String.raw`\(\s*0\s*,\s*(?:${name})\s*\)|` +
  String.raw`\(+\s*(?:${name})\s*\)+|(?:${name}))`;
const SRC_ASSIGN =
  String.raw`(?:\+=|-=|\*=|\/=|%=|\*\*=|&&=|\|\|=|\?\?=|=(?![=>]))`;
const SRC_NETWORK_API = new RegExp([
  String.raw`\bfetch${SRC_GAP}(?:\?\.)?${SRC_GAP}\(`,
  String.raw`\(\s*0\s*,${SRC_GAP}fetch\s*\)`,
  String.raw`(?:\.${SRC_GAP}(?:fetch|fetchLater)\b|` +
    String.raw`\[\s*['"\x60](?:fetch|fetchLater)['"\x60]\s*\])`,
  String.raw`\b(?:WebTransport|fetchLater)${SRC_GAP}` +
    String.raw`(?:\?\.)?${SRC_GAP}\(`,
  String.raw`\b(?:XMLHttpRequest|WebSocket|EventSource|` +
    String.raw`sendBeacon|RTCPeerConnection|SharedWorker|` +
    String.raw`serviceWorker)\b`,
  String.raw`\bimportScripts${SRC_GAP}(?:\?\.)?${SRC_GAP}\(`,
  String.raw`\bWorker${SRC_GAP}(?:\?\.)?${SRC_GAP}\(`,
  String.raw`\b(?:fetch|Worker|importScripts|` +
    String.raw`WebTransport|fetchLater)${SRC_GAP}` +
    String.raw`(?:(?:\?\.|\.)${SRC_GAP}(?:call|apply|bind)\b|` +
    String.raw`(?:\?\.)?${SRC_GAP}\[\s*['"\x60](?:call|apply|bind)['"\x60]\s*\])`,
  String.raw`(?:\.${SRC_GAP}(?:Worker|SharedWorker|` +
    String.raw`importScripts|WebTransport)\b|` +
    String.raw`\[\s*['"\x60](?:Worker|SharedWorker|` +
    String.raw`importScripts|WebTransport)['"\x60]\s*\])`,
  String.raw`${SRC_ALIAS_PREFIX}${SRC_GAP}\(?${SRC_GAP}` +
    String.raw`(?:fetch|Worker|importScripts|` +
    String.raw`WebTransport|fetchLater)\b`,
  String.raw`(?<![\w$'"\x60])(?:fetch|Worker|` +
    String.raw`importScripts|WebTransport|fetchLater)` +
    String.raw`${SRC_GAP}(?:\?\.)?${SRC_GAP}\x60`,
  // Spaced dynamic import, literal or not: import (u),
  // import\n(u). The prose guard survives because
  // import (round-7 …) / import (counter unchanged)
  // put no call punctuation after the first word, and
  // a label 'import (u)' is quote-guarded.
  String.raw`\bimport\(|` +
    String.raw`(?<![\w$'"])import\s+\(\s*` +
    String.raw`(?:['"\x60]|[A-Za-z_$][\w$]*\s*[,).(\[]|\()`,
  String.raw`\bimport\s*(?:/\*[\s\S]*?\*/\s*)+\(|` +
    String.raw`\bimport[ \t]*//[^\n\r\u2028\u2029]*` +
    String.raw`(?:\r\n|[\n\r\u2028\u2029])\s*\(`,
  // Navigation (round-22 window.open/location, round-23
  // bare/global open, wrapped receivers and assigning
  // location itself): open bare (prose-guarded like
  // import — the shipped comment "while open (a …)"
  // puts no call punctuation after the first word, and
  // a label 'open(u)' is quote-guarded), through
  // window/globalThis/self bare, grouped or wrapped
  // ([window][0].open, (0, window).open), and location
  // assign/replace/href=/assignment bare or through
  // window/document/globalThis/self, wrapped likewise
  // ([location][0].assign, [window][0].location.assign,
  // [window.location][0].href=). obj.open, reading
  // location.search/href and obj.location.assign stay
  // green; bare location= is judged in
  // srcEvasionProblems, where the shipped
  // syncLocation(location) parameter scope is known.
  // Bracket/compound/bound spellings are judged there
  // too.
  String.raw`(?<![\w$.'"])open(?:\?\.)?\s*\(\s*` +
    String.raw`(?:['"\x60]|\.\.\.|[A-Za-z_$][\w$]*` +
    String.raw`(?:\s*[,).(\[+*%?:<>&|^]|\s+-\s+[A-Za-z_$]|` +
    String.raw`\s+\/\s+[A-Za-z_$])|\()|` +
    String.raw`(?<![\w$.'"])open\s*(?:/\*[\s\S]*?\*/\s*)+\(|` +
    String.raw`(?<![\w$.'"])open[ \t]*` +
    String.raw`//[^\n\r\u2028\u2029]*` +
    String.raw`(?:\r\n|[\n\r\u2028\u2029])\s*\(|` +
    String.raw`(?<![\w$.'"\x60])open${SRC_GAP}(?:\?\.)?${SRC_GAP}\x60`,
  // Round-25 riding mirror: bare open through
  // .call/.apply/.bind (open.call(null, u)) — the
  // bare-call pattern above wants '(' right after
  // open. obj.open.call stays green (dot-guarded).
  String.raw`(?<![\w$.'"])open${SRC_GAP}` +
    String.raw`(?:(?:\?\.|\.)${SRC_GAP}(?:call|apply|bind)\b|` +
    String.raw`(?:\?\.)?${SRC_GAP}\[\s*['"\x60](?:call|apply|bind)['"\x60]\s*\])`,
  String.raw`(?:(?<![\w$.'"])` +
    srcWrapped(String.raw`window|globalThis|self`) +
    String.raw`|(?<=\b(?:globalThis|self|window)\.)` +
    String.raw`(?:window|globalThis|self))` +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}open\b`,
  String.raw`(?:(?<![\w$.'"])` +
    srcWrapped(String.raw`location`) +
    String.raw`|(?<=\b(?:window|document|globalThis|self)\.)location|` +
    String.raw`(?<![\w$.'"])` +
    srcWrapped(String.raw`(?:window|document|globalThis|self)` +
      String.raw`${SRC_GAP}(?:\?\.|\.)${SRC_GAP}location`) +
    String.raw`|(?<![\w$.'"])` +
    srcWrapped(String.raw`window|document|globalThis|self`) +
    String.raw`${SRC_GAP}(?:\?\.|\.)${SRC_GAP}location)` +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}(?:assign|replace)\b`,
  String.raw`(?:(?<![\w$.'"])` +
    srcWrapped(String.raw`location`) +
    String.raw`|(?<=\b(?:window|document|globalThis|self)\.)location|` +
    String.raw`(?<![\w$.'"])` +
    srcWrapped(String.raw`(?:window|document|globalThis|self)` +
      String.raw`${SRC_GAP}(?:\?\.|\.)${SRC_GAP}location`) +
    String.raw`|(?<![\w$.'"])` +
    srcWrapped(String.raw`window|document|globalThis|self`) +
    String.raw`${SRC_GAP}(?:\?\.|\.)${SRC_GAP}location)` +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}href\s*${SRC_ASSIGN}`,
  // Assigning location itself through a global
  // receiver: window.location = u (grouped/wrapped
  // receiver included). [window.location][0] = u
  // assigns a temporary array element and stays
  // green, as offline judges it.
  String.raw`(?:(?<![\w$.'"])` +
    srcWrapped(String.raw`window|document|globalThis|self`) +
    String.raw`|(?<=\b(?:globalThis|self|window)\.)` +
    String.raw`(?:window|document|globalThis|self))` +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}location\s*${SRC_ASSIGN}`,
  // Loading-element receivers (round-23): img.src=,
  // script.src=, link.href=, form.action= and their
  // wrapped spellings ([img][0].src=). The shipped
  // audio.src= and a.href= and a generic obj.src=
  // stay green, as does reading link.href.
  // Bracket/compound/bound attributes are judged in
  // srcEvasionProblems.
  String.raw`(?<![\w$'"])` +
    srcWrapped(String.raw`img|script|iframe|embed|source|track|video`) +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}src\s*${SRC_ASSIGN}`,
  String.raw`(?<![\w$'"])` +
    srcWrapped(String.raw`object`) +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}data\s*${SRC_ASSIGN}`,
  String.raw`(?<![\w$'"])` +
    srcWrapped(String.raw`video`) +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}poster\s*${SRC_ASSIGN}`,
  String.raw`(?<![\w$'"])` +
    srcWrapped(String.raw`link|base`) +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}href\s*${SRC_ASSIGN}`,
  String.raw`(?<![\w$'"])` +
    srcWrapped(String.raw`form`) +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}action\s*${SRC_ASSIGN}`,
  // Loading constructors (round-23): new Image() with
  // any argument or none, new Audio(u) with an
  // argument, bare, through a global receiver or
  // wrapped. The shipped new Audio() with no argument
  // and a generic new obj.Image() stay green.
  String.raw`(?<![\w$.'"])new${SRC_GAP}(?:` +
    srcWrapped(String.raw`Image`) +
    String.raw`|(?:` +
    srcWrapped(String.raw`window|globalThis|self`) +
    String.raw`|` +
    String.raw`(?<=\b(?:globalThis|self|window)\.)` +
    String.raw`(?:window|globalThis|self))` +
    String.raw`(?:${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}(?:window|globalThis|self))*` +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}Image)\b`,
  String.raw`(?<![\w$.'"])new${SRC_GAP}(?:` +
    srcWrapped(String.raw`Audio`) +
    String.raw`|(?:` +
    srcWrapped(String.raw`window|globalThis|self`) +
    String.raw`|` +
    String.raw`(?<=\b(?:globalThis|self|window)\.)` +
    String.raw`(?:window|globalThis|self))` +
    String.raw`(?:${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}(?:window|globalThis|self))*` +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}Audio)\b` +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*\(${SRC_GAP}(?=[^)\s])`
].join('|'));
const SRC_DECODER_API = new RegExp([
  String.raw`\batob${SRC_GAP}(?:\?\.)?${SRC_GAP}\(` +
    String.raw`|\bbtoa${SRC_GAP}(?:\?\.)?${SRC_GAP}\(` +
    String.raw`|\bunescape${SRC_GAP}(?:\?\.)?${SRC_GAP}\(`,
  String.raw`(?:\.${SRC_GAP}(?:atob|btoa|unescape)\b|` +
    String.raw`\[\s*['"\x60](?:atob|btoa|unescape)['"\x60]\s*\])`,
  String.raw`fromCharCode|fromCodePoint`,
  String.raw`\beval${SRC_GAP}(?:\?\.)?${SRC_GAP}\(`,
  String.raw`\(\s*0\s*,${SRC_GAP}eval\s*\)`,
  String.raw`(?:\.${SRC_GAP}eval\b|` +
    String.raw`\[\s*['"\x60]eval['"\x60]\s*\])`,
  String.raw`\bFunction${SRC_GAP}(?:\?\.)?${SRC_GAP}\(`,
  String.raw`\b(?:eval|Function|atob|btoa|unescape)${SRC_GAP}` +
    String.raw`(?:(?:\?\.|\.)${SRC_GAP}(?:call|apply|bind)\b|` +
    String.raw`(?:\?\.)?${SRC_GAP}\[\s*['"\x60](?:call|apply|bind)['"\x60]\s*\])`,
  String.raw`(?:\.${SRC_GAP}Function\b|` +
    String.raw`\[\s*['"\x60]Function['"\x60]\s*\])`,
  String.raw`(?:\.${SRC_GAP}constructor\b|` +
    String.raw`\[\s*['"\x60]constructor['"\x60]\s*\])`,
  String.raw`${SRC_ALIAS_PREFIX}${SRC_GAP}\(?${SRC_GAP}` +
    String.raw`(?:eval|Function|atob|btoa|unescape)\b`,
  String.raw`(?<![\w$'"\x60])(?:eval|Function|atob|btoa|` +
    String.raw`unescape)${SRC_GAP}(?:\?\.)?${SRC_GAP}\x60`,
  // WebAssembly execution members: round-22
  // instantiate/instantiateStreaming and round-23
  // compile/compileStreaming/Module/Instance, bare,
  // grouped, wrapped ([WebAssembly][0].compile) or
  // through a global receiver; validate stays green,
  // as does obj.WebAssembly.compile. Bracket/
  // compound/bound/Reflect spellings are judged in
  // srcEvasionProblems.
  String.raw`(?:(?<![\w$.'"])` +
    srcWrapped(String.raw`WebAssembly`) +
    String.raw`|(?<=\b(?:window|globalThis|self)\.)WebAssembly)` +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}(?:instantiateStreaming|instantiate|` +
    String.raw`compileStreaming|compile|Module|Instance)\b`
].join('|'));
// Sink additions in dot spelling: round-22
// setHTMLUnsafe/srcdoc and round-23 innerHTML plus
// document.write/writeln bare, grouped or wrapped
// ([document][0].write, (Document.prototype).write,
// (Document).prototype.write); bracket/compound/
// bound/Reflect spellings ride NETWORK_NAMES and the
// form scan in srcEvasionProblems. A plain label
// 'srcdoc'/'innerHTML' carries no dot and stays
// green, as does obj.write, as offline judges them.
const SRC_SINK_API = new RegExp([
  String.raw`\.${SRC_GAP}(?:setHTMLUnsafe|srcdoc|innerHTML)\b`,
  String.raw`(?<![\w$'"])` +
    srcWrapped(String.raw`document`) +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}(?:write|writeln)\b`,
  String.raw`(?<![\w$'"])` +
    srcWrapped(String.raw`Document${SRC_GAP}(?:\?\.|\.)` +
      String.raw`${SRC_GAP}prototype`) +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}(?:write|writeln)\b`,
  String.raw`(?<![\w$'"])` +
    srcWrapped(String.raw`Document`) +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}prototype` +
    String.raw`${SRC_GAP}(?:\)${SRC_GAP})*(?:\?\.|\.)` +
    String.raw`${SRC_GAP}(?:write|writeln)\b`
].join('|'));

function srcEvasionProblems(name, source) {
  const problems = [];
  if (name.endsWith('.html')) {
    if (/<\s*base\b/i.test(source)) {
      problems.push(name + ' contains <base> — it ' +
        're-roots every relative ref');
    }
    if (/(?<![-\w])srcdoc\s*=/i.test(source)) {
      problems.push(name + ' contains srcdoc — inline ' +
        'HTML surface');
    }
    if (/<\s*(?:iframe|frame|object|embed)\b/i.test(source)) {
      problems.push(name + ' contains a frame/object/' +
        'embed element');
    }
    const decoded = decodeEntities(source);
    if (/(?:src|href|action)\s*=\s*["']?\s*(?:https?:)?\/\//i
        .test(decoded)) {
      problems.push(name + ' loads an external resource ' +
        '(entity-decoded)');
    }
    if (/http-equiv\s*=\s*["']?\s*refresh/i.test(decoded)) {
      problems.push(name + ' contains a meta refresh');
    }
    // Round-28 riding mirror: no url(/@import (and no
    // image-set(, its round-28 sister) in shipped
    // HTML either — the shipped url( is in .css only,
    // for local fonts. A CSS-escaped spelling
    // (u\72l(, @\69mport) decodes to the same name in
    // the CSS parser, so escapes decode before the
    // test; an HTML comment naming either stays
    // green, as offline judges it.
    const uncommented = decoded
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\([\s\S])/g,
        (_, hex, ch) => hex !== undefined
          ? String.fromCodePoint(
              Math.min(parseInt(hex, 16), 0x10FFFF))
          : ch);
    if (/url\s*\(|@import\b|image-set\s*\(/i
        .test(uncommented)) {
      problems.push(name + ' contains a CSS loading ' +
        'literal (url(/@import/image-set()');
    }
  }
  if (name.endsWith('.js')) {
    // Computed member access spelling a network/eval
    // name by literal or concatenation, any receiver:
    // window['fet' + 'ch'], globalThis["fetch"], …
    // Round-15 بسيط CI: escapes decode before joining
    // (window['fet\\u0063h'] is window['fetch']), a
    // non-literal bracket key on a global receiver is
    // unreviewed (const k = 'fetch'; window[k]), and a
    // variable bound to a network name flags as a
    // bracket key on any receiver. Generic indexing
    // (days[d], pair[0]) stays clean.
    // Round-16 بسيط CI: identity escapes and line
    // continuations decode too — window['fet\ch'],
    // window['fetc\h'] and a backslash-newline inside
    // the key are window['fetch'] to the engine and
    // passed both scans. One-pass decoding of every
    // JS string escape (line continuation, \u{…},
    // \uNNNN, \xNN, legacy octal, named escapes as
    // real control characters so 'fet\bch' is not
    // fetch, any other \<char> as the char itself);
    // keep in sync with tests/offline.test.js.
    const decodeEscapes = (text) => text.replace(
      /\\(?:(\r\n|[\n\r\u2028\u2029])|u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([0-3][0-7]{2}|[0-7]{1,2})|([\s\S]))/g,
      (_, cont, uBrace, u4, x2, oct, ch) => {
        if (cont !== undefined) return '';
        if (uBrace !== undefined) {
          const cp = parseInt(uBrace, 16);
          return cp <= 0x10FFFF
            ? String.fromCodePoint(cp) : '\uFFFD';
        }
        if (u4 !== undefined) {
          return String.fromCharCode(parseInt(u4, 16));
        }
        if (x2 !== undefined) {
          return String.fromCharCode(parseInt(x2, 16));
        }
        if (oct !== undefined) {
          return String.fromCharCode(parseInt(oct, 8));
        }
        switch (ch) {
          case 'n': return '\n';
          case 'r': return '\r';
          case 't': return '\t';
          case 'b': return '\b';
          case 'f': return '\f';
          case 'v': return '\v';
          default: return ch;
        }
      });
    // Call spellings (round-16 comment gaps included),
    // raw and escape-decoded like the offline scan:
    // ev\u0061l(x) and window['fet\ch'](u) spell the
    // banned name only after decoding.
    // Literal bodies of an expression, template
    // interpolations resolved: `fetch${'Later'}` is
    // one body 'fetchLater', as offline judges it.
    const literalBodiesOf = (expr) => {
      const bodies = [];
      for (const m of expr.matchAll(
          /'([^']*)'|"([^"]*)"|`([^`]*)`/g)) {
        let body = m[1] ?? m[2] ?? m[3] ?? '';
        body = body.replace(/\$\{([^}]*)\}/g,
          (_, inner) => literalBodiesOf(inner).join(''));
        bodies.push(decodeEscapes(body));
      }
      return bodies;
    };
    const decodedSource = decodeEscapes(source);
    if (SRC_NETWORK_API.test(source) ||
        SRC_NETWORK_API.test(decodedSource)) {
      problems.push(name + ' uses a network API');
    }
    if (SRC_DECODER_API.test(source) ||
        SRC_DECODER_API.test(decodedSource)) {
      problems.push(name + ' uses a decoder/evaluator API');
    }
    if (SRC_SINK_API.test(source) ||
        SRC_SINK_API.test(decodedSource)) {
      problems.push(name + ' uses an HTML sink ' +
        '(innerHTML/document.write/setHTMLUnsafe/srcdoc)');
    }
    // Round-22 form-shaped spellings, judged as offline
    // judges them: bracket/compound/bound keys for
    // window.open, location navigation and
    // WebAssembly.instantiate; createElement/
    // createElementNS of a loading element; a
    // string/template/bound-literal first timer
    // argument. Round-24 riding mirror adds the
    // round-23 forms: bare/global/wrapped navigation
    // and location assignment, the other loading
    // elements (link|img|audio|video|source|track|
    // base|form|meta — 'div'/'span'/'button'/'a'/
    // 'input' stay green) through createElement
    // call/bind/apply/NS, loading-element attribute
    // assignment, setAttribute('src'|'href'|'srcdoc'|
    // 'on*', …), the grouped/spread/wrapped/call/bind/
    // apply string timer, WebAssembly compile/Module/
    // Instance bracket/Reflect spellings, and the
    // wrapped document/Reflect innerHTML forms. Raw
    // and escape-decoded text both run, like the regex
    // scans above.
    let formNetwork = false;
    let formDecoder = false;
    let formSink = false;
    const LOADING_ELEMENTS = new Set([
      'script', 'iframe', 'object', 'embed',
      'link', 'img', 'audio', 'video', 'source', 'track',
      'base', 'form', 'meta'
    ]);
    // Round-33 riding mirror: a literal concatenation
    // spells one literal ('button[type=' + 'submit]'
    // is the submit selector, 'a' + 'rea' the area
    // selector), so adjacent literal bodies join
    // before the form scan, raw and escape-decoded
    // alike. A concatenation through a variable
    // ('button[type=' + t + ']') does not join: a
    // placeholder stands where the computed part
    // was, so it stays the computed-selector bound
    // instead of spelling a quoted invalid value.
    const joinLiterals = (raw) => raw.replace(
      /(['"\x60])\s*\+\s*[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*\s*\+\s*(['"\x60])/g,
      '\u0001').replace(
      /(['"\x60])\s*\+\s*(['"\x60])/g, '');
    for (const text of [joinLiterals(source),
        joinLiterals(decodedSource)]) {
      const boundLiterals = new Map();
      for (const m of text.matchAll(
          /(?<![\w$.])([A-Za-z_$][\w$]*)\s*=(?![=>])\s*\(?\s*((?:(?:`(?:[^`\\]|\$\{[^}]*\})*`|'[^']*'|"[^"]*")\s*\+?\s*)+)/g)) {
        const joined = literalBodiesOf(m[2]).join('');
        if (!boundLiterals.has(m[1])) {
          boundLiterals.set(m[1], new Set());
        }
        boundLiterals.get(m[1]).add(joined);
      }
      const literalBodies = (expr) => {
        const bodies = [];
        for (const m of expr.matchAll(
            /'([^']*)'|"([^"]*)"|`([^`]*)`/g)) {
          let body = m[1] ?? m[2] ?? m[3] ?? '';
          body = body.replace(/\$\{([^}]*)\}/g,
            (_, inner) => literalBodies(inner).join(''));
          bodies.push(decodeEscapes(body));
        }
        return bodies;
      };
      const argCandidates = (arg) => {
        let expr = (arg || '').trim();
        while (expr.startsWith('(') &&
            expr.endsWith(')')) {
          expr = expr.slice(1, -1).trim();
        }
        if (/^[A-Za-z_$][\w$]*$/.test(expr)) {
          return [...(boundLiterals.get(expr) || [])];
        }
        const stringCall =
          /^(?:new\s+)?String\s*\(([\s\S]*)\)$/.exec(expr);
        if (stringCall) {
          return argCandidates(stringCall[1]);
        }
        if (/^['"`]/.test(expr)) {
          return [literalBodies(expr).join('')];
        }
        return [];
      };
      // Whitespace/comment gap starting at `at`, as
      // SRC_GAP spells it for the regex scans. A line
      // comment ends at the full LineTerminator set
      // (round 32): // x<U+2028>.click() executes the
      // member, so the gap must stop there too, not
      // only at \n.
      const lineCommentEnd = (at) => {
        let i = at + 2;
        while (i < text.length &&
            !'\n\r\u2028\u2029'.includes(text[i])) i++;
        return i;
      };
      const skipGapAt = (at) => {
        let i = at;
        for (;;) {
          while (i < text.length && /\s/.test(text[i])) i++;
          if (text.startsWith('/*', i)) {
            const close = text.indexOf('*/', i + 2);
            i = close === -1 ? text.length : close + 2;
            continue;
          }
          if (text.startsWith('//', i)) {
            i = lineCommentEnd(i);
            continue;
          }
          return i;
        }
      };
      // Split an argument/element list at top-level
      // commas; quotes and (), [] and {} nesting are
      // counted, not parsed (a regex literal carrying a
      // comma or bracket is the documented twin bound).
      const splitTopLevel = (inner) => {
        const parts = [];
        let depth = 0;
        let quote = null;
        let start = 0;
        for (let i = 0; i < inner.length; i++) {
          const c = inner[i];
          if (quote !== null) {
            if (c === '\\') i++;
            else if (c === quote) quote = null;
            continue;
          }
          if (c === "'" || c === '"' || c === '`') {
            quote = c;
          } else if (c === '(' || c === '[' || c === '{') {
            depth++;
          } else if (c === ')' || c === ']' || c === '}') {
            depth--;
          } else if (c === ',' && depth === 0) {
            parts.push(inner.slice(start, i));
            start = i + 1;
          }
        }
        parts.push(inner.slice(start));
        return parts;
      };
      // Arguments of the call whose '(' is at `openAt`,
      // with the index just past its matching ')'.
      const parseCallAt = (openAt) => {
        let depth = 0;
        let quote = null;
        for (let i = openAt + 1; i < text.length; i++) {
          const c = text[i];
          if (quote !== null) {
            if (c === '\\') i++;
            else if (c === quote) quote = null;
            continue;
          }
          if (c === "'" || c === '"' || c === '`') {
            quote = c;
          } else if (c === '(' || c === '[' || c === '{') {
            depth++;
          } else if (c === ')' && depth === 0) {
            return { args: splitTopLevel(
              text.slice(openAt + 1, i)), end: i + 1 };
          } else if (c === ')' || c === ']' || c === '}') {
            depth--;
          }
        }
        return { args: splitTopLevel(
          text.slice(openAt + 1)), end: text.length };
      };
      const matchingBracketAt = (openAt) => {
        let depth = 0;
        let quote = null;
        for (let i = openAt; i < text.length; i++) {
          const c = text[i];
          if (quote !== null) {
            if (c === '\\') i++;
            else if (c === quote) quote = null;
            continue;
          }
          if (c === "'" || c === '"' || c === '`') {
            quote = c;
          } else if (c === '[') {
            depth++;
          } else if (c === ']' && --depth === 0) {
            return i;
          }
        }
        return -1;
      };
      // A literal spread argument (setTimeout(...['x()',
      // 0]), Reflect.get(...[window, 'open'])) spells
      // the same argument list inline; expand it, nested
      // literal spreads too. A spread of a non-literal
      // (...args) is the dataflow bound and stays put.
      const expandSpreadArgs = (args) => {
        const out = [];
        for (const arg of args) {
          const trimmed = arg.trim();
          const spread = /^\.\.\.\s*/.exec(trimmed);
          if (spread) {
            let rest = trimmed.slice(spread[0].length)
              .trim();
            while (rest.startsWith('(') &&
                rest.endsWith(')')) {
              rest = rest.slice(1, -1).trim();
            }
            if (rest.startsWith('[') &&
                rest.endsWith(']')) {
              const inner = rest.slice(1, -1);
              if (inner.trim() !== '') {
                out.push(...expandSpreadArgs(
                  splitTopLevel(inner)));
              }
              continue;
            }
          }
          out.push(arg);
        }
        return out;
      };
      const bracketCandidates = (inner) => {
        let expr = inner.trim();
        while (expr.startsWith('(') &&
            expr.endsWith(')')) {
          expr = expr.slice(1, -1).trim();
        }
        if (/^[A-Za-z_$][\w$]*$/.test(expr)) {
          return [...(boundLiterals.get(expr) || [])];
        }
        return [literalBodies(expr).join('')];
      };
      // One member access at `at` (.name, ?.name or
      // [compound/bound key]); candidate names and the
      // index just past it, or null (?.( is a call).
      const memberCandidatesAt = (at) => {
        let i = skipGapAt(at);
        if (text.startsWith('?.', i)) {
          i = skipGapAt(i + 2);
          if (text[i] === '(') return null;
        } else if (text[i] === '.') {
          i = skipGapAt(i + 1);
        } else if (text[i] !== '[') {
          return null;
        }
        if (text[i] === '[') {
          const close = matchingBracketAt(i);
          if (close === -1) return null;
          const inner = text.slice(i + 1, close);
          return { candidates: /^\s*\d+\s*$/.test(inner)
              ? [inner.trim()]
              : bracketCandidates(inner),
            end: close + 1 };
        }
        const id = /^[A-Za-z_$][\w$]*/
          .exec(text.slice(i));
        if (!id) return null;
        return { candidates: [id[0]],
          end: i + id[0].length };
      };
      const assignmentAt = (at) => {
        let i = skipGapAt(at);
        while (text[i] === ')') i = skipGapAt(i + 1);
        return /^(?:\+=|-=|\*=|\/=|%=|\*\*=|&&=|\|\|=|\?\?=|=(?![=>]))/
          .test(text.slice(i));
      };
      // The effective argument list of the callable
      // whose name ends at `end`: a direct/tagged call,
      // a wrapped name ([setTimeout][0](…),
      // (0, setTimeout)(…)), and .call/.apply/.bind
      // chains in dot or compound/bound bracket
      // spelling (createElement.call(document, 'img'),
      // setTimeout.bind(null, 'x()', 0) with or without
      // the invoking ()). Bind presets already fix the
      // judged argument, so an uninvoked bind is judged
      // too, as offline judges it. Returns { args, end }
      // or { tagged, end }, or null when no call/bind
      // form follows.
      const effectiveArgsAfter = (end) => {
        let at = skipGapAt(end);
        const wrapSuffix =
          /^,?\s*\]\s*(?:\[\s*[01]\s*\]|\.\s*at\s*\(\s*(?:0|-1|1)?\s*\))/
            .exec(text.slice(at));
        if (wrapSuffix) at = skipGapAt(at + wrapSuffix[0].length);
        let preset = [];
        let sawBind = false;
        for (let n = 0; n < 8; n++) {
          at = skipGapAt(at);
          while (text[at] === ')') at = skipGapAt(at + 1);
          if (text.startsWith('?.', at)) {
            const after = skipGapAt(at + 2);
            if (text[after] === '(') at = after;
          }
          if (text[at] === '`') {
            const close = text.indexOf('`', at + 1);
            const tagged = close === -1 ? ''
              : literalBodies(text.slice(at, close + 1))
                .join('');
            return preset.length
              ? { args: preset, end: at }
              : { tagged, end: close === -1
                  ? text.length : close + 1 };
          }
          if (text[at] === '(') {
            const parsed = parseCallAt(at);
            return { args: expandSpreadArgs(
              preset.concat(parsed.args)), end: parsed.end };
          }
          const member = memberCandidatesAt(at);
          if (!member) break;
          const op = member.candidates.find((candidate) =>
            candidate === 'call' || candidate === 'apply' ||
            candidate === 'bind');
          if (!op) break;
          let callAt = skipGapAt(member.end);
          while (text[callAt] === ')') {
            callAt = skipGapAt(callAt + 1);
          }
          if (text.startsWith('?.', callAt)) {
            const after = skipGapAt(callAt + 2);
            if (text[after] === '(') callAt = after;
          }
          if (text[callAt] !== '(') break;
          const parsed = parseCallAt(callAt);
          const args = expandSpreadArgs(parsed.args);
          if (op === 'call') {
            return { args: preset.concat(args.slice(1)),
              end: parsed.end };
          }
          if (op === 'apply') {
            let array = (args[1] || '').trim();
            while (array.startsWith('(') &&
                array.endsWith(')')) {
              array = array.slice(1, -1).trim();
            }
            const elements = array.startsWith('[') &&
                array.endsWith(']')
              ? expandSpreadArgs(splitTopLevel(
                  array.slice(1, -1))
                  .filter((el) => el.trim() !== ''))
              : [];
            return { args: preset.concat(elements),
              end: parsed.end };
          }
          preset = preset.concat(args.slice(1));
          sawBind = true;
          at = parsed.end;
        }
        return sawBind ? { args: preset, end: at } : null;
      };
      // A Reflect target spelled wrapped ([document][0],
      // (0, document), ((window))) unwraps to the same
      // target text, as offline's unwrapTargetExpr does.
      const unwrapTargetText = (expr) => {
        let target = (expr || '').trim();
        for (let n = 0; n < 8; n++) {
          const arrayWrap =
            /^\[\s*([\s\S]*)\]\s*\[\s*0\s*\]$/.exec(target);
          const commaWrap =
            /^\(\s*0\s*,\s*([\s\S]*)\)$/.exec(target);
          if (arrayWrap) {
            target = arrayWrap[1].trim();
          } else if (commaWrap) {
            target = commaWrap[1].trim();
          } else if (target.startsWith('(') &&
              target.endsWith(')')) {
            target = target.slice(1, -1).trim();
          } else {
            break;
          }
        }
        return target;
      };
      // Bare location = u navigates, but the shipped
      // settings-app.js reassigns its
      // syncLocation(location) parameter — inside a
      // function whose parameter list binds `location`
      // the assignment is local and stays green;
      // anywhere else it is navigation. Spans are
      // brace-matched skipping comments and string/
      // template literals (a regex literal carrying a
      // brace or quote inside such a function is the
      // documented twin bound; offline's placeholder
      // scanner is exact here).
      const locationParamSpans = (() => {
        const spans = [];
        const headRe = new RegExp(
          '\\bfunction\\s*\\*?\\s*[A-Za-z_$][\\w$]*\\s*' +
          '\\(([^)]*)\\)\\s*\\{' +
          '|\\bfunction\\s*\\(([^)]*)\\)\\s*\\{' +
          '|\\(([^)]*)\\)\\s*=>\\s*\\{' +
          '|(?<![\\w$.])([A-Za-z_$][\\w$]*)\\s*=>\\s*\\{' +
          '|(?<![\\w$.])(?!if\\b|for\\b|while\\b|switch\\b|' +
          'with\\b)([A-Za-z_$][\\w$]*)\\s*\\(([^)]*)\\)\\s*\\{',
          'g');
        for (const m of text.matchAll(headRe)) {
          const params = m[1] || m[2] || m[3] || m[4] ||
            m[6] || '';
          if (!/\blocation\b/.test(params)) continue;
          let depth = 0;
          let quote = null;
          for (let i = m.index + m[0].length - 1;
              i < text.length; i++) {
            const c = text[i];
            if (quote !== null) {
              if (c === '\\') i++;
              else if (c === quote) quote = null;
              continue;
            }
            if (text.startsWith('//', i)) {
              i = lineCommentEnd(i);
              continue;
            }
            if (text.startsWith('/*', i)) {
              const close = text.indexOf('*/', i + 2);
              i = close === -1 ? text.length : close + 1;
              continue;
            }
            if (c === "'" || c === '"' || c === '`') {
              quote = c;
            } else if (c === '{') {
              depth++;
            } else if (c === '}' && --depth === 0) {
              spans.push([m.index, i + 1]);
              break;
            }
          }
        }
        return spans;
      })();
      const inLocationParamScope = (index) =>
        locationParamSpans.some(
          ([from, to]) => index >= from && index < to);
      const receiverOk = (index, roots) => {
        let j = index - 1;
        while (j >= 0 && /\s/.test(text[j])) j--;
        if (text[j] === "'" || text[j] === '"' ||
            text[j] === '`') {
          return false;
        }
        if (text[j] !== '.') return true;
        j--;
        if (text[j] === '?') j--;
        while (j >= 0 && /\s/.test(text[j])) j--;
        const end = j + 1;
        while (j >= 0 && /[\w$]/.test(text[j])) j--;
        return roots.includes(text.slice(j + 1, end));
      };
      const bracketInner =
        String.raw`\s*\(?\s*((?:['"\x60][^\]]*?['"\x60]\s*\+?\s*)+|[A-Za-z_$][\w$]*)\s*\)?\s*`;
      // Bracket/compound/bound keys on a navigation,
      // WebAssembly or document root, wrapped root
      // included: window['open'], globalThis['op' +
      // 'en'], [window][0]['open'], location['assign'],
      // window['location'] = u, WebAssembly['comp' +
      // 'ile'], document['write']. A generic receiver
      // (obj.window['open'], obj.location['assign'])
      // stays green.
      const WASM_MEMBERS = new Set([
        'instantiate', 'instantiateStreaming', 'compile',
        'compileStreaming', 'Module', 'Instance'
      ]);
      for (const m of text.matchAll(new RegExp(
          String.raw`\b(window|globalThis|self|location|` +
          String.raw`WebAssembly|document)` +
          SRC_GAP +
          String.raw`(?:,?\s*\]\s*(?:\[\s*[01]\s*\]|\.\s*at\s*\(\s*(?:0|-1|1)?\s*\))|\)+)?` +
          SRC_GAP + String.raw`(?:\?\.)?` + SRC_GAP +
          String.raw`\[` + bracketInner + String.raw`\]`,
          'g'))) {
        const roots = m[1] === 'location'
          ? ['window', 'document', 'globalThis', 'self']
          : ['window', 'globalThis', 'self'];
        if (!receiverOk(m.index, roots)) continue;
        const candidates = bracketCandidates(m[2]);
        const end = m.index + m[0].length;
        if ((m[1] === 'window' || m[1] === 'globalThis' ||
            m[1] === 'self') &&
            candidates.includes('open')) {
          formNetwork = true;
        }
        if ((m[1] === 'window' || m[1] === 'globalThis' ||
            m[1] === 'self' || m[1] === 'document') &&
            candidates.includes('location')) {
          if (assignmentAt(end)) formNetwork = true;
          const next = memberCandidatesAt(end);
          if (next && (next.candidates.some((c) =>
                c === 'assign' || c === 'replace') ||
              (next.candidates.includes('href') &&
               assignmentAt(next.end)))) {
            formNetwork = true;
          }
        }
        if (m[1] === 'location' &&
            candidates.some((c) =>
              c === 'assign' || c === 'replace')) {
          formNetwork = true;
        }
        if (m[1] === 'location' &&
            candidates.includes('href') &&
            assignmentAt(end)) {
          formNetwork = true;
        }
        if (m[1] === 'WebAssembly' &&
            candidates.some((c) => WASM_MEMBERS.has(c))) {
          formDecoder = true;
        }
        if (m[1] === 'document' &&
            candidates.some((c) =>
              c === 'write' || c === 'writeln')) {
          formSink = true;
        }
        // Round-25 riding mirror: bracket loading
        // constructors and Cache API on a global root —
        // new globalThis['Image']() (compound/bound key
        // included), new window['Audio'](u) with an
        // argument (no argument stays green, as
        // shipped), globalThis['caches'].open(…).
        if (m[1] === 'window' || m[1] === 'globalThis' ||
            m[1] === 'self') {
          if (candidates.includes('caches')) {
            formNetwork = true;
          }
          // Round-26 riding mirror:
          // globalThis['FontFace'] loads a font like
          // the bare name (judged below).
          if (candidates.includes('FontFace')) {
            formNetwork = true;
          }
          const constructed = /\bnew[\s(]*$/.test(
            text.slice(0, m.index)
              .replace(/\/\*[\s\S]*?\*\//g, ' ')
              .replace(/\/\/[^\n]*/g, ' '));
          if (constructed && candidates.includes('Image')) {
            formNetwork = true;
          }
          if (constructed && candidates.includes('Audio')) {
            const callAt = skipGapAt(end);
            if (text[callAt] === '(' &&
                parseCallAt(callAt).args
                  .some((arg) => arg.trim() !== '')) {
              formNetwork = true;
            }
          }
        }
      }
      // Round-25 riding mirror: bare/global caches —
      // caches.open('x').add(u) and its .then(c =>
      // c.add(u)) sister fetch through the Cache API,
      // and no shipped code touches it, so the bare or
      // window/globalThis/self receiver flags on the
      // name itself (as offline judges it). obj.caches,
      // an object key {caches: 1} and a label stay
      // green.
      for (const m of text.matchAll(/\bcaches\b/g)) {
        if (!receiverOk(m.index,
            ['window', 'globalThis', 'self'])) continue;
        let j = m.index - 1;
        while (j >= 0 && /\s/.test(text[j])) j--;
        const after = skipGapAt(m.index + m[0].length);
        if ((text[j] === '{' || text[j] === ',') &&
            text[after] === ':') {
          continue; // object key, not the Cache API
        }
        formNetwork = true;
      }
      // Round-25 riding mirror: [window].at(0).open(u)
      // in bracket-member spelling too
      // ([window].at(0)['op' + 'en'](u),
      // [location].at(0).assign(u),
      // [document].at(0).write(x)); the dot spellings
      // ride srcWrapped in SRC_NETWORK_API. Only an
      // index that resolves to the root element
      // (0/empty/-1 for a singleton, 1/-1 behind a
      // leading 0) counts — [window].at(1) is
      // undefined and [obj].at(0).open stays green.
      for (const m of text.matchAll(
          /\[\s*(0\s*,\s*)?(window|globalThis|self|location|document)\s*,?\s*\]/g)) {
        let j = m.index - 1;
        while (j >= 0 && /\s/.test(text[j])) j--;
        if (/[\w$.'"`]/.test(text[j] || '')) continue;
        const member = memberCandidatesAt(
          m.index + m[0].length);
        if (!member || !member.candidates.includes('at')) {
          continue;
        }
        const callAt = skipGapAt(member.end);
        if (text[callAt] !== '(') continue;
        const parsed = parseCallAt(callAt);
        const indexArg = (parsed.args[0] || '').trim()
          .replace(/^['"`]|['"`]$/g, '');
        const resolves = m[1]
          ? (indexArg === '1' || indexArg === '-1')
          : (indexArg === '' || indexArg === '0' ||
             indexArg === '-1' || indexArg === '+0');
        if (!resolves) continue;
        const next = memberCandidatesAt(parsed.end);
        if (!next) continue;
        if ((m[2] === 'window' || m[2] === 'globalThis' ||
             m[2] === 'self') &&
            next.candidates.includes('open')) {
          formNetwork = true;
        }
        if (m[2] === 'location' &&
            (next.candidates.some((c) =>
               c === 'assign' || c === 'replace') ||
             (next.candidates.includes('href') &&
              assignmentAt(next.end)))) {
          formNetwork = true;
        }
        if (m[2] === 'document' &&
            next.candidates.some((c) =>
              c === 'write' || c === 'writeln')) {
          formSink = true;
        }
      }
      // Bare-name compound call member:
      // fetchLater['ca' + 'll'](null, u), unescape[m]
      // with m bound to 'call', and (round-25 riding
      // mirror) open['ca' + 'll'](null, u).
      for (const m of text.matchAll(new RegExp(
          String.raw`\b(?:fetch|Worker|importScripts|` +
          String.raw`WebTransport|fetchLater|eval|Function|` +
          String.raw`atob|btoa|unescape|open)` + SRC_GAP +
          String.raw`(?:\?\.)?` + SRC_GAP + String.raw`\[` +
          bracketInner + String.raw`\]`, 'g'))) {
        let j = m.index - 1;
        while (j >= 0 && /\s/.test(text[j])) j--;
        if (text[j] === '.') continue;
        if (bracketCandidates(m[1]).some((c) =>
            c === 'call' || c === 'apply' ||
            c === 'bind')) {
          formNetwork = true;
        }
      }
      // Method starts in word or bracket/compound/bound
      // spelling: document.createElement,
      // document['create' + 'Element'], document[m]
      // with m bound to 'createElement'.
      const methodStarts = (names) => {
        const starts = [];
        for (const m of text.matchAll(new RegExp(
            '\\b(' + names.join('|') + ')\\b', 'g'))) {
          starts.push({ kind: m[1],
            end: m.index + m[0].length });
        }
        for (const m of text.matchAll(new RegExp(
            String.raw`\[` + bracketInner + String.raw`\]`,
            'g'))) {
          for (const candidate of bracketCandidates(m[1])) {
            if (names.includes(candidate)) {
              starts.push({ kind: candidate,
                end: m.index + m[0].length });
            }
          }
        }
        return starts;
      };
      // createElement of a loading element, direct,
      // bracket, call/bind/apply and NS spellings,
      // literal/compound/template/bound argument.
      // 'a'/'input'/'div' stay green.
      const elementCall = (kind, end) => {
        const form = effectiveArgsAfter(end);
        if (!form) return;
        if (form.tagged !== undefined) {
          if (LOADING_ELEMENTS.has(
              form.tagged.trim().toLowerCase())) {
            formNetwork = true;
          }
          return;
        }
        const arg = form.args[kind === 'createElementNS'
          ? 1 : 0];
        if (arg !== undefined &&
            argCandidates(arg).some((c) =>
              LOADING_ELEMENTS.has(
                c.trim().toLowerCase()))) {
          formNetwork = true;
        }
      };
      for (const start of methodStarts(
          ['createElementNS', 'createElement'])) {
        elementCall(start.kind, start.end);
      }
      // setAttribute('src'|'href', u) loads/navigates
      // and setAttribute('srcdoc'|'onclick'|…, …)
      // injects, on any receiver, in direct/bracket/
      // call/bind/apply/NS spellings with a compound/
      // bound attribute name; the shipped aria-*/role/
      // tabindex attributes stay green.
      // Round-25 riding mirror: the round-24 loading
      // attribute names (srcset/poster/data/action/
      // formaction/background/ping/xlink:href) join
      // src/href, and createAttribute/
      // createAttributeNS of a loading or sink name
      // (document.createAttribute('onclick') +
      // setAttributeNode) is judged at creation, before
      // the node is attached.
      // Round-26 riding mirror: the round-25 names —
      // setAttribute('http-equiv', 'refresh') navigates
      // (meta refresh on an existing element; a lone
      // content attribute stays green), and a url(
      // inside a CSSOM position (cssText/
      // backgroundImage assignment, setProperty/
      // insertRule argument, setAttribute('style', …))
      // loads like a stylesheet. The shipped cssText
      // assignment carries no url( and stays green, as
      // do backgroundImage = 'none', a gradient and
      // setProperty('--scale', …).
      const LOADING_ATTR_NAMES = new Set([
        'src', 'href', 'srcset', 'poster', 'data',
        'action', 'formaction', 'background', 'ping',
        'xlink:href', 'http-equiv',
        // Round-28 riding mirror: imagesrcset is
        // srcset's preload sister — setAttribute/
        // createAttribute('imagesrcset', u) loads like
        // img.srcset; reading link.imagesrcset and the
        // lowercase expando assignment stay green.
        'imagesrcset'
      ]);
      // Round-28 riding mirror: a CSS loading text is
      // a url(/@import/image-set( literal (image-set
      // loads with no url( at all), the same names
      // CSS-escaped (u\72l(, @\69mport — the CSS
      // parser decodes the escape), or a CSS.url(u)
      // Typed OM value with no literal at all. A
      // locally declared CSS variable is not the
      // Typed OM global and stays green, as offline
      // judges it.
      const declaredCss =
        /\b(?:const|let|var|function|class)\s+CSS\b/
          .test(text);
      const cssDecode = (body) => body.replace(
        /\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\([\s\S])/g,
        (_, hex, ch) => hex !== undefined
          ? String.fromCodePoint(
              Math.min(parseInt(hex, 16), 0x10FFFF))
          : ch);
      const cssLoadText = (body) =>
        /url\s*\(|@import\b|image-set\s*\(/i
          .test(cssDecode(body));
      const cssUrlInExpr = (expr) => {
        if (expr === undefined) return false;
        const bodies = literalBodies(expr);
        if (bodies.some((body) => cssLoadText(body)) ||
            cssLoadText(bodies.join(''))) {
          return true;
        }
        if (argCandidates(expr).some((candidate) =>
            cssLoadText(candidate))) {
          return true;
        }
        return !declaredCss &&
          /\bCSS\s*(?:\?\.\s*|\.\s*)url\s*\(|\bCSS\s*(?:\?\.)?\s*\[\s*['"`]url['"`]\s*\]\s*\(/
            .test(expr);
      };
      const attrCall = (kind, end) => {
        const form = effectiveArgsAfter(end);
        if (!form || form.tagged !== undefined) return;
        const arg = form.args[kind.endsWith('NS')
          ? 1 : 0];
        if (arg === undefined) return;
        for (const candidate of argCandidates(arg)) {
          const attr = candidate.trim().toLowerCase();
          if (LOADING_ATTR_NAMES.has(attr)) {
            formNetwork = true;
          }
          if (attr === 'srcdoc' || /^on[a-z]+$/.test(attr)) {
            formSink = true;
          }
          if (attr === 'style' &&
              (kind === 'setAttribute' ||
               kind === 'setAttributeNS') &&
              cssUrlInExpr(form.args[kind.endsWith('NS')
                ? 2 : 1])) {
            formNetwork = true;
          }
        }
      };
      for (const start of methodStarts(
          ['setAttributeNS', 'setAttribute',
           'createAttributeNS', 'createAttribute'])) {
        attrCall(start.kind, start.end);
      }
      // String first timer argument executes like eval,
      // grouped/spread/wrapped/call/bind/apply and
      // DOMString-conversion spellings included
      // (setTimeout(('x()'), 0), setTimeout(...['x()',
      // 0]), [setTimeout][0]('x()', 0),
      // setTimeout.call(null, 'x()', 0),
      // setTimeout(new String('x()'), 0),
      // setTimeout(['x()'], 0)); a function/identifier
      // argument stays green in every chain spelling.
      const stringTimerArg = (arg) => {
        let expr = (arg || '').trim();
        while (expr.startsWith('(') &&
            expr.endsWith(')')) {
          expr = expr.slice(1, -1).trim();
        }
        if (/^['"`]/.test(expr)) return true;
        // Round-25 riding mirror: an object first
        // argument is DOMString-converted and executed
        // (setTimeout({toString: () => 'x()'}, 0), the
        // valueOf/Symbol.toPrimitive sisters, a plain
        // object converting to "[object Object]"), and
        // String.raw`x()` is the string it spells.
        if (expr.startsWith('{')) return true;
        if (/^String\s*(?:\.\s*raw|\[\s*['"`]raw['"`]\s*\])\s*`/
            .test(expr)) {
          return true;
        }
        const stringCall =
          /^(?:new\s+)?String\s*\(([\s\S]*)\)$/.exec(expr);
        if (stringCall) {
          const inner = splitTopLevel(stringCall[1])[0];
          return inner !== undefined &&
            (literalBodies(inner).length > 0 ||
             argCandidates(inner).length > 0 ||
             stringTimerArg(inner));
        }
        if (expr.startsWith('[') && expr.endsWith(']')) {
          const inner = expr.slice(1, -1);
          const first = inner.trim() === '' ? ''
            : splitTopLevel(inner)[0];
          return first !== '' && stringTimerArg(first);
        }
        return /^[A-Za-z_$][\w$]*$/.test(expr) &&
          (boundLiterals.get(expr) || new Set()).size > 0;
      };
      const timerCall = (end) => {
        const form = effectiveArgsAfter(end);
        if (!form) return;
        if (form.tagged !== undefined ||
            (form.args.length &&
             stringTimerArg(form.args[0]))) {
          formDecoder = true;
        }
      };
      for (const start of methodStarts(
          ['setTimeout', 'setInterval'])) {
        timerCall(start.end);
      }
      // Loading-element attribute assignment in bracket/
      // compound/bound spelling (img['sr' + 'c'] = u,
      // img[k] = u, [img][0]['src'] = u); the dot
      // spellings ride SRC_NETWORK_API above. Reading
      // the attribute and the shipped audio.src=/a.href=
      // stay green.
      // Round-25 riding mirror: srcset on img/source
      // and the other round-24 element/attribute pairs
      // (input.src/formAction, area.href/ping,
      // button.formAction, body.background, a.ping).
      // A generic obj.src=/el.srcset= stays green in
      // this twin (offline's precise shipped-shape
      // allowlist is not mirrored; documented bound).
      const LOADING_ATTRS = {
        img: ['src', 'srcset'], script: ['src'],
        iframe: ['src'], embed: ['src'],
        object: ['data'], source: ['src', 'srcset'],
        track: ['src'], video: ['src', 'poster'],
        link: ['href'], base: ['href'], form: ['action'],
        input: ['src', 'formAction'],
        area: ['href', 'ping'], button: ['formAction'],
        body: ['background'], a: ['ping']
      };
      const afterReceiverWrap = (end) => {
        let at = skipGapAt(end);
        for (;;) {
          const wrapSuffix =
            /^,?\s*\]\s*(?:\[\s*[01]\s*\]|\.\s*at\s*\(\s*(?:0|-1|1)?\s*\))/
              .exec(text.slice(at));
          if (wrapSuffix) {
            at = skipGapAt(at + wrapSuffix[0].length);
            continue;
          }
          if (text[at] === ')') {
            at = skipGapAt(at + 1);
            continue;
          }
          return at;
        }
      };
      for (const m of text.matchAll(
          /\b(img|script|iframe|embed|object|source|track|video|link|base|form|input|area|button|body|a)\b/g)) {
        const member = memberCandidatesAt(
          afterReceiverWrap(m.index + m[0].length));
        if (member && member.candidates.some((c) =>
              LOADING_ATTRS[m[1]].includes(c)) &&
            assignmentAt(member.end)) {
          formNetwork = true;
        }
      }
      // document.write/writeln and
      // Document.prototype.write/writeln as a member
      // chain (dot/bracket/compound/bound, grouping
      // closers and wrappers between members):
      // [document][0].write, (Document.prototype).write,
      // Document['proto' + 'type']['write']. obj.write
      // and [obj][0].write stay green.
      for (const m of text.matchAll(/\bdocument\b/g)) {
        const member = memberCandidatesAt(
          afterReceiverWrap(m.index + m[0].length));
        if (member && member.candidates.some((c) =>
            c === 'write' || c === 'writeln')) {
          formSink = true;
        }
      }
      for (const m of text.matchAll(/\bDocument\b/g)) {
        const first = memberCandidatesAt(
          afterReceiverWrap(m.index + m[0].length));
        if (!first || !first.candidates.includes(
            'prototype')) {
          continue;
        }
        const second = memberCandidatesAt(
          afterReceiverWrap(first.end));
        if (second && second.candidates.some((c) =>
            c === 'write' || c === 'writeln')) {
          formSink = true;
        }
      }
      // Round-26 riding mirror: the round-25 offline
      // names. form.submit()/form.requestSubmit()
      // submit to the form action (a generic receiver
      // is pinned by name in the round-28/29 riding
      // mirrors below); a generic
      // .background = u loads on any receiver except
      // the CSSOM/data-* receivers (el.style.background
      // is judged by its url( below, el.dataset.
      // background is a data-* attribute); FontFace is
      // pinned zero bare/global like caches (an object
      // key, obj.FontFace and a label stay green);
      // CSSOM url( loading and el.attributes.<loading
      // name>.value = u as offline judges them.
      const receiverWordAt = (index) => {
        let j = index - 1;
        while (j >= 0 && /\s/.test(text[j])) j--;
        if (text[j] !== '.') return null;
        j--;
        if (text[j] === '?') j--;
        while (j >= 0 && /\s/.test(text[j])) j--;
        const end = j + 1;
        while (j >= 0 && /[\w$]/.test(text[j])) j--;
        return text.slice(j + 1, end);
      };
      for (const m of text.matchAll(/\bform\b/g)) {
        let j = m.index - 1;
        while (j >= 0 && /\s/.test(text[j])) j--;
        if (text[j] === "'" || text[j] === '"' ||
            text[j] === '`') {
          continue;
        }
        const member = memberCandidatesAt(
          afterReceiverWrap(m.index + m[0].length));
        if (member && member.candidates.some((c) =>
            c === 'submit' || c === 'requestSubmit')) {
          formNetwork = true;
        }
      }
      for (const m of text.matchAll(/\bbackground\b/g)) {
        const receiver = receiverWordAt(m.index);
        if (receiver === null || receiver === 'style' ||
            receiver === 'dataset') {
          continue;
        }
        if (assignmentAt(m.index + m[0].length)) {
          formNetwork = true;
        }
      }
      for (const m of text.matchAll(new RegExp(
          String.raw`\[` + bracketInner + String.raw`\]`,
          'g'))) {
        if (!bracketCandidates(m[1])
            .includes('background')) {
          continue;
        }
        let j = m.index - 1;
        while (j >= 0 && /\s/.test(text[j])) j--;
        const end = j + 1;
        while (j >= 0 && /[\w$]/.test(text[j])) j--;
        const receiver = text.slice(j + 1, end);
        if (receiver === 'style' ||
            receiver === 'dataset') {
          continue;
        }
        if (assignmentAt(m.index + m[0].length)) {
          formNetwork = true;
        }
      }
      for (const m of text.matchAll(/\bFontFace\b/g)) {
        if (!receiverOk(m.index,
            ['window', 'globalThis', 'self'])) continue;
        let j = m.index - 1;
        while (j >= 0 && /\s/.test(text[j])) j--;
        const after = skipGapAt(m.index + m[0].length);
        if ((text[j] === '{' || text[j] === ',') &&
            text[after] === ':') {
          continue; // object key, not the FontFace API
        }
        formNetwork = true;
      }
      const rhsAfterAssignment = (at) => {
        let i = skipGapAt(at);
        while (text[i] === ')') i = skipGapAt(i + 1);
        const op = /^(?:\+=|=(?![=>]))/
          .exec(text.slice(i));
        if (!op) return null;
        const rhsAt = skipGapAt(i + op[0].length);
        let depth = 0;
        let quote = null;
        let end = rhsAt;
        for (; end < text.length; end++) {
          const c = text[end];
          if (quote !== null) {
            if (c === '\\') end++;
            else if (c === quote) quote = null;
            continue;
          }
          if (c === "'" || c === '"' || c === '`') {
            quote = c;
          } else if (c === '(' || c === '[' ||
              c === '{') {
            depth++;
          } else if (c === ')' || c === ']' ||
              c === '}') {
            if (depth === 0) break;
            depth--;
          } else if (depth === 0 &&
              (c === ';' || c === ',')) {
            break;
          }
        }
        return text.slice(rhsAt, end);
      };
      for (const name of
          ['cssText', 'backgroundImage', 'background',
           'style']) {
        for (const m of text.matchAll(
            new RegExp('\\b' + name + '\\b', 'g'))) {
          const receiver = receiverWordAt(m.index);
          if (receiver === null ||
              receiver === 'dataset') {
            continue;
          }
          if (name === 'background' &&
              receiver !== 'style') {
            continue;
          }
          const rhs = rhsAfterAssignment(
            m.index + m[0].length);
          if (rhs !== null && cssUrlInExpr(rhs)) {
            formNetwork = true;
          }
        }
      }
      for (const m of text.matchAll(new RegExp(
          String.raw`\[` + bracketInner + String.raw`\]`,
          'g'))) {
        const names = bracketCandidates(m[1]).filter(
          (c) => ['cssText', 'backgroundImage',
            'background', 'style'].includes(c));
        if (!names.length) continue;
        let j = m.index - 1;
        while (j >= 0 && /\s/.test(text[j])) j--;
        const end = j + 1;
        while (j >= 0 && /[\w$]/.test(text[j])) j--;
        const receiver = text.slice(j + 1, end);
        if (receiver === 'dataset') continue;
        if (names.every((c) => c === 'background') &&
            receiver !== 'style') {
          continue;
        }
        const rhs = rhsAfterAssignment(
          m.index + m[0].length);
        if (rhs !== null && cssUrlInExpr(rhs)) {
          formNetwork = true;
        }
      }
      for (const start of methodStarts(
          ['setProperty', 'insertRule'])) {
        const form = effectiveArgsAfter(start.end);
        if (!form || form.tagged !== undefined) continue;
        const judged = start.kind === 'insertRule'
          ? form.args[0] : form.args[1];
        if (cssUrlInExpr(judged)) formNetwork = true;
      }
      for (const m of text.matchAll(/\battributes\b/g)) {
        const first = memberCandidatesAt(
          afterReceiverWrap(m.index + m[0].length));
        if (!first) continue;
        const loading = first.candidates.some((c) =>
          LOADING_ATTR_NAMES.has(c.toLowerCase()) ||
          c === 'srcdoc' || /^on[a-z]+$/i.test(c));
        if (!loading) continue;
        const second = memberCandidatesAt(first.end);
        if (second &&
            second.candidates.includes('value') &&
            assignmentAt(second.end)) {
          formNetwork = true;
        }
      }
      // Round-26 riding mirror: the round-25 identity
      // unwrapping on the network/navigation/document/
      // timer receivers — [window].concat()[0].open,
      // [...[location]][0].assign, Array.of(document)
      // [0].write, [setTimeout].flat()[0]('x()', 0),
      // Object.assign({}, {a: window}).a.open,
      // [window][1-1].open, Reflect.get([window], 0)
      // .open and a descriptor .value all evaluate to
      // the bare receiver. A generic wrapped receiver
      // ([obj].concat()[0].open), a non-identity
      // extraction ([window][1], [window].at(1),
      // [window][false?0:1], Reflect.get([window], 1))
      // and the shipped Object.assign shapes stay
      // green; a renamed/computed-elsewhere receiver
      // remains the documented dataflow bound.
      const constIndexValue = (expr) => {
        // Round-27 riding mirror: conversion index —
        // [window][String(0)], [window][`${0}`],
        // [window][Number('0')], parseInt('0'),
        // (0).toString(), String.raw`0`, [0].join(''),
        // 'x0'.slice(1), '0'.repeat(1) all spell the
        // index they convert to, as offline judges.
        const trimmedExpr = (expr || '').trim();
        const conversion =
          /^(String|Number|Boolean|parseInt|parseFloat)\s*\(([\s\S]*)\)$/
            .exec(trimmedExpr);
        if (conversion) {
          const inner = constIndexValue(
            splitTopLevel(conversion[2])[0]);
          if (!inner.ok) return inner;
          const value = conversion[1] === 'String'
            ? String(inner.value)
            : conversion[1] === 'Number'
              ? Number(inner.value)
              : conversion[1] === 'Boolean'
                ? Boolean(inner.value)
                : conversion[1] === 'parseInt'
                  ? parseInt(inner.value, 10)
                  : parseFloat(inner.value);
          return { ok: true, value };
        }
        const rawTemplate =
          /^String\s*\.\s*raw\s*`([^`]*)`$/
            .exec(trimmedExpr);
        if (rawTemplate) {
          return rawTemplate[1].includes('${')
            ? { ok: false }
            : { ok: true, value: rawTemplate[1] };
        }
        const toStringCall =
          /^\(?\s*([\s\S]*?)\s*\)?\s*\.\s*toString\s*\(\s*\)$/
            .exec(trimmedExpr);
        if (toStringCall &&
            !/[A-Za-z_$]/.test(toStringCall[1])) {
          const inner = constIndexValue(toStringCall[1]);
          return inner.ok
            ? { ok: true, value: String(inner.value) }
            : inner;
        }
        const joinCall =
          /^\[\s*([\s\S]*)\]\s*\.\s*join\s*\(([\s\S]*)\)$/
            .exec(trimmedExpr);
        if (joinCall) {
          const separator = constIndexValue(
            splitTopLevel(joinCall[2])[0] || "''");
          if (!separator.ok) return separator;
          const values = [];
          for (const element of
              splitTopLevel(joinCall[1])) {
            if (element.trim() === '') continue;
            const value = constIndexValue(element);
            if (!value.ok) return value;
            values.push(String(value.value));
          }
          return { ok: true,
            value: values.join(String(separator.value)) };
        }
        const stringMethod =
          /^(['"`])((?:(?!\1)[\s\S])*)\1\s*\.\s*(slice|repeat|substring|charAt)\s*\(([\s\S]*)\)$/
            .exec(trimmedExpr);
        if (stringMethod &&
            !stringMethod[2].includes('${')) {
          const args = splitTopLevel(stringMethod[4])
            .filter((arg) => arg.trim() !== '')
            .map((arg) => constIndexValue(arg));
          if (args.some((arg) => !arg.ok)) {
            return { ok: false };
          }
          const base = decodeEscapes(stringMethod[2]);
          const numbers = args.map((arg) =>
            Number(arg.value));
          const value = stringMethod[3] === 'slice'
            ? base.slice(...numbers)
            : stringMethod[3] === 'substring'
              ? base.substring(...numbers)
              : stringMethod[3] === 'charAt'
                ? base.charAt(...numbers)
                : base.repeat(...numbers);
          return { ok: true, value };
        }
        const tokens = [];
        let rest = (expr || '').trim();
        if (rest === '') return { ok: false };
        while (rest !== '') {
          const token =
            /^(?:\s*)(?:(\d+(?:\.\d+)?|\.\d+)|'([^']*)'|"([^"]*)"|`([^`]*)`|(true|false|null|undefined)\b|(===|!==|==|!=|<=|>=|<<|>>>|>>|\*\*|&&|\|\||[-+*\/%<>&|^!~?:()]))/
              .exec(rest);
          if (!token) return { ok: false };
          tokens.push(token);
          rest = rest.slice(token[0].length);
        }
        let at = 0;
        const peekOp = () => tokens[at] && tokens[at][6];
        const parsePrimary = () => {
          const token = tokens[at++];
          if (!token) return { ok: false };
          if (token[1] !== undefined) {
            return { ok: true, value: Number(token[1]) };
          }
          const literal = token[2] ?? token[3] ??
            token[4];
          if (literal !== undefined) {
            if (literal.includes('${')) {
              // `${0}` is the index it interpolates.
              let failed = false;
              const joined = literal.replace(
                /\$\{([^}]*)\}/g, (_, inner) => {
                  const value = constIndexValue(inner);
                  if (!value.ok) failed = true;
                  return value.ok
                    ? String(value.value) : '';
                });
              return failed ? { ok: false }
                : { ok: true, value: joined };
            }
            return { ok: true,
              value: decodeEscapes(literal) };
          }
          if (token[5] !== undefined) {
            return { ok: true, value: {
              true: true, false: false, null: null,
              undefined: undefined }[token[5]] };
          }
          if (token[6] === '(') {
            const inner = parseTernary();
            if (!inner.ok || peekOp() !== ')') {
              return { ok: false };
            }
            at++;
            return inner;
          }
          return { ok: false };
        };
        const parseUnary = () => {
          const op = peekOp();
          if (op === '!' || op === '~' || op === '+' ||
              op === '-') {
            at++;
            const inner = parseUnary();
            if (!inner.ok) return inner;
            const value = op === '!' ? !inner.value
              : op === '~' ? ~inner.value
              : op === '+' ? +inner.value
              : -inner.value;
            return { ok: true, value };
          }
          return parsePrimary();
        };
        const binaryLevel = (next, ops) => () => {
          let left = next();
          while (left.ok && ops.includes(peekOp())) {
            const op = tokens[at++][6];
            const right = next();
            if (!right.ok) return right;
            const a = left.value;
            const b = right.value;
            const value = {
              '*': a * b, '/': a / b, '%': a % b,
              '**': a ** b, '+': a + b, '-': a - b,
              '<<': a << b, '>>': a >> b,
              '>>>': a >>> b, '<': a < b, '>': a > b,
              '<=': a <= b, '>=': a >= b,
              '==': a == b, '!=': a != b,
              '===': a === b, '!==': a !== b,
              '&': a & b, '^': a ^ b, '|': a | b,
              '&&': a && b, '||': a || b
            }[op];
            left = { ok: true, value };
          }
          return left;
        };
        const parseTernary = () => {
          const cond = binaryLevel(
            binaryLevel(
              binaryLevel(
                binaryLevel(
                  binaryLevel(
                    binaryLevel(
                      binaryLevel(
                        binaryLevel(parseUnary,
                          ['*', '/', '%', '**']),
                        ['+', '-']),
                      ['<<', '>>', '>>>']),
                    ['<', '>', '<=', '>=']),
                  ['==', '!=', '===', '!==']),
                ['&']),
              ['^', '|']),
            ['&&', '||'])();
          if (!cond.ok || peekOp() !== '?') return cond;
          at++;
          const whenTrue = parseTernary();
          if (!whenTrue.ok || peekOp() !== ':') {
            return { ok: false };
          }
          at++;
          const whenFalse = parseTernary();
          if (!whenFalse.ok) return whenFalse;
          return { ok: true, value: cond.value
            ? whenTrue.value : whenFalse.value };
        };
        const result = parseTernary();
        return result.ok && at === tokens.length
          ? result : { ok: false };
      };
      // Round-28 riding mirror: a locally declared
      // top/parent/frames (declaration or parameter)
      // is not the window identity and stays green in
      // every wrapper spelling, as offline judges the
      // bare forms. Round-33: only a binding position
      // declares — a default value naming the global
      // ((x=frames)=>x)() is the global itself, not a
      // local parameter.
      const declaredIdentity = new Set();
      for (const m of text.matchAll(
          /\b(?:const|let|var|function|class)\s+(top|parent|frames)\b/g)) {
        declaredIdentity.add(m[1]);
      }
      for (const m of text.matchAll(
          /\bfunction\s*\*?\s*[A-Za-z_$]*\s*\(([^)]*)\)|\(([^)]*)\)\s*=>/g)) {
        for (const word of (m[1] || m[2] || '')
            .matchAll(
              /(?:^|[,{\[:]|\.\.\.)\s*(top|parent|frames)\b/g)) {
          declaredIdentity.add(word[1]);
        }
      }
      const judgeUnwrapped = (root, end) => {
        const bareRoot = root.replace(/\s+/g, '');
        if (declaredIdentity.has(bareRoot)) return;
        // Round-28 riding mirror: frames/top/parent
        // and any window-identity chain
        // (window.frames, frames.top) judge as the
        // window itself.
        const kind = /(?:^|\.)location$/.test(bareRoot)
          ? 'location'
          : ['setTimeout', 'setInterval', 'document',
             'WebAssembly'].includes(bareRoot)
            ? bareRoot : 'window';
        if (kind === 'setTimeout' ||
            kind === 'setInterval') {
          const form = effectiveArgsAfter(end);
          if (form && (form.tagged !== undefined ||
              (form.args.length &&
               stringTimerArg(form.args[0])))) {
            formDecoder = true;
          }
          return;
        }
        const member = memberCandidatesAt(
          afterReceiverWrap(end));
        if (!member) return;
        const names = member.candidates;
        if (kind === 'window') {
          if (names.some((c) => c === 'open' ||
              c === 'caches' || c === 'FontFace')) {
            formNetwork = true;
          }
          // Round-28 riding mirror: an identity member
          // (frames/top/parent/self/window) is the
          // window again, and CSS.url(u) through the
          // window builds a loading image value.
          if (names.some((c) => ['frames', 'top',
              'parent', 'self', 'window', 'globalThis']
              .includes(c))) {
            judgeUnwrapped('window', member.end);
          }
          if (names.includes('CSS') && !declaredCss) {
            const next = memberCandidatesAt(member.end);
            if (next && next.candidates.includes('url')) {
              formNetwork = true;
            }
          }
          if (names.includes('location')) {
            if (assignmentAt(member.end)) {
              formNetwork = true;
            }
            const next = memberCandidatesAt(member.end);
            if (next && (next.candidates.some((c) =>
                  c === 'assign' || c === 'replace') ||
                (next.candidates.includes('href') &&
                 assignmentAt(next.end)))) {
              formNetwork = true;
            }
          }
        } else if (kind === 'location') {
          if (names.some((c) =>
                c === 'assign' || c === 'replace') ||
              (names.includes('href') &&
               assignmentAt(member.end))) {
            formNetwork = true;
          }
        } else if (kind === 'document') {
          if (names.some((c) =>
              c === 'write' || c === 'writeln')) {
            formSink = true;
          }
          if (names.includes('location') &&
              assignmentAt(member.end)) {
            formNetwork = true;
          }
        } else if (kind === 'WebAssembly') {
          if (names.some((c) => WASM_MEMBERS.has(c))) {
            formDecoder = true;
          }
        }
      };
      const extractionEnd = (at, target, length) => {
        const i = skipGapAt(at);
        if (text[i] === '[') {
          const close = matchingBracketAt(i);
          if (close === -1) return -1;
          const value = constIndexValue(
            text.slice(i + 1, close));
          return value.ok &&
              (value.value === target ||
               value.value === String(target))
            ? close + 1 : -1;
        }
        const member = memberCandidatesAt(i);
        if (!member) return -1;
        const callAt = skipGapAt(member.end);
        if (text[callAt] !== '(') return -1;
        const parsed = parseCallAt(callAt);
        if (member.candidates.includes('at')) {
          const arg = (parsed.args[0] || '').trim();
          if (arg === '') {
            return target === 0 ? parsed.end : -1;
          }
          const value = constIndexValue(arg);
          return value.ok &&
              (value.value === target ||
               value.value === String(target) ||
               value.value === target - length ||
               value.value === String(target - length))
            ? parsed.end : -1;
        }
        if (member.candidates.includes('pop')) {
          return target === length - 1 ? parsed.end : -1;
        }
        if (member.candidates.includes('shift')) {
          return target === 0 ? parsed.end : -1;
        }
        return -1;
      };
      const prevCharOk = (index, wordToo) => {
        let j = index - 1;
        while (j >= 0 && /\s/.test(text[j])) j--;
        const prev = text[j] || '';
        return wordToo
          ? !/[\w$.'"`]/.test(prev)
          : !/[.'"`]/.test(prev);
      };
      // Round-28 riding mirror: frames/top/parent and
      // window-identity chains (window.frames,
      // frames.top) are window roots in every literal
      // carrier below.
      const ROOT = String.raw`(?:(?:window|document|globalThis|self|top|parent|frames)\s*(?:\?\.|\.)\s*location|(?:window|globalThis|self|top|parent|frames)(?:\s*(?:\?\.|\.)\s*(?:frames|top|parent|self|window|globalThis))*|location|document|WebAssembly|setTimeout|setInterval)`;
      const KEY = String.raw`([A-Za-z_$][\w$]*|['"\x60][A-Za-z_$][\w$]*['"\x60])`;
      const KEYNUM = String.raw`(0|[A-Za-z_$][\w$]*|['"\x60][A-Za-z_$][\w$]*['"\x60])`;
      const keyName = (raw) =>
        raw.replace(/^['"`]|['"`]$/g, '');
      // [ROOT].concat/flat/sort/toSorted/copyWithin
      // extraction, [ROOT].values().next().value and
      // [ROOT].at(constant), dot/bracket/compound
      // method spelling alike.
      for (const m of text.matchAll(new RegExp(
          String.raw`\[\s*(` + ROOT + String.raw`)\s*,?\s*\]`,
          'g'))) {
        if (!prevCharOk(m.index, true)) continue;
        const end = m.index + m[0].length;
        const member = memberCandidatesAt(end);
        if (!member) continue;
        const callAt = skipGapAt(member.end);
        if (text[callAt] !== '(') continue;
        const parsed = parseCallAt(callAt);
        if (member.candidates.some((c) =>
            ['concat', 'flat', 'sort', 'toSorted',
             'copyWithin'].includes(c))) {
          const extracted = extractionEnd(
            parsed.end, 0, 1);
          if (extracted !== -1) {
            judgeUnwrapped(m[1], extracted);
          }
        } else if (member.candidates.includes('at')) {
          const arg = (parsed.args[0] || '').trim();
          const value = arg === ''
            ? { ok: true, value: 0 }
            : constIndexValue(arg);
          if (value.ok && (value.value === 0 ||
              value.value === '0' ||
              value.value === -1 ||
              value.value === '-1')) {
            judgeUnwrapped(m[1], parsed.end);
          }
        } else if (member.candidates.includes('values') ||
            member.candidates.includes('entries')) {
          const next = memberCandidatesAt(parsed.end);
          if (!next ||
              !next.candidates.includes('next')) {
            continue;
          }
          const nextCallAt = skipGapAt(next.end);
          if (text[nextCallAt] !== '(') continue;
          const nextParsed = parseCallAt(nextCallAt);
          const value = memberCandidatesAt(nextParsed.end);
          if (!value ||
              !value.candidates.includes('value')) {
            continue;
          }
          if (member.candidates.includes('values')) {
            judgeUnwrapped(m[1], value.end);
          } else {
            // Round-27 riding mirror:
            // [window].entries().next().value.pop()
            // and .value[1] extract the pair's value.
            const extracted = extractionEnd(
              value.end, 1, 2);
            if (extracted !== -1) {
              judgeUnwrapped(m[1], extracted);
            }
          }
        }
      }
      // [[ROOT]].flat() extraction.
      for (const m of text.matchAll(new RegExp(
          String.raw`\[\[\s*(` + ROOT + String.raw`)\s*\]\]`,
          'g'))) {
        if (!prevCharOk(m.index, true)) continue;
        const member = memberCandidatesAt(
          m.index + m[0].length);
        if (!member ||
            !member.candidates.includes('flat')) {
          continue;
        }
        const callAt = skipGapAt(member.end);
        if (text[callAt] !== '(') continue;
        const extracted = extractionEnd(
          parseCallAt(callAt).end, 0, 1);
        if (extracted !== -1) {
          judgeUnwrapped(m[1], extracted);
        }
      }
      // [0].concat([ROOT])[1] and spread carriers.
      for (const m of text.matchAll(new RegExp(
          String.raw`\[\s*0\s*\]\s*(?:\?\.|\.)\s*concat\s*\(\s*\[\s*(` +
          ROOT + String.raw`)\s*\]\s*\)`, 'g'))) {
        if (!prevCharOk(m.index, true)) continue;
        const extracted = extractionEnd(
          m.index + m[0].length, 1, 2);
        if (extracted !== -1) {
          judgeUnwrapped(m[1], extracted);
        }
      }
      for (const [pattern, target, length] of [
          [String.raw`\[\s*\.\.\.\s*\[\s*(` + ROOT +
            String.raw`)\s*\]\s*\]`, 0, 1],
          [String.raw`\[\s*0\s*,\s*\.\.\.\s*\[\s*(` +
            ROOT + String.raw`)\s*\]\s*\]`, 1, 2]]) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, true)) continue;
          const extracted = extractionEnd(
            m.index + m[0].length, target, length);
          if (extracted !== -1) {
            judgeUnwrapped(m[1], extracted);
          }
        }
      }
      // Constant arithmetic/ternary index:
      // [ROOT][1-1], [0, ROOT][true?1:0].
      for (const [pattern, target] of [
          [String.raw`\[\s*(` + ROOT +
            String.raw`)\s*,?\s*\]\s*\[((?:[^\[\]]|\[[^\]]*\])+)\]`, 0],
          [String.raw`\[\s*0\s*,\s*(` + ROOT +
            String.raw`)\s*\]\s*\[((?:[^\[\]]|\[[^\]]*\])+)\]`, 1]]) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, true)) continue;
          const value = constIndexValue(m[2]);
          if (value.ok && (value.value === target ||
              value.value === String(target))) {
            judgeUnwrapped(m[1], m.index + m[0].length);
          }
        }
      }
      // [0, ROOT].at(1) / .pop().
      for (const m of text.matchAll(new RegExp(
          String.raw`\[\s*0\s*,\s*(` + ROOT +
          String.raw`)\s*\]`, 'g'))) {
        if (!prevCharOk(m.index, true)) continue;
        const member = memberCandidatesAt(
          m.index + m[0].length);
        if (!member) continue;
        const callAt = skipGapAt(member.end);
        if (text[callAt] !== '(') continue;
        const parsed = parseCallAt(callAt);
        if (member.candidates.includes('pop')) {
          judgeUnwrapped(m[1], parsed.end);
        } else if (member.candidates.includes('at')) {
          const value = constIndexValue(
            (parsed.args[0] || '').trim());
          if (value.ok && (value.value === 1 ||
              value.value === '1' ||
              value.value === -1)) {
            judgeUnwrapped(m[1], parsed.end);
          }
        }
      }
      // Array.of/Array.from/new Array carriers.
      for (const [pattern, target, length] of [
          [String.raw`\bArray\s*(?:\.\s*of|\[\s*['"\x60]of['"\x60]\s*\])\s*\(\s*(` +
            ROOT + String.raw`)\s*\)`, 0, 1],
          [String.raw`\bArray\s*(?:\.\s*of|\[\s*['"\x60]of['"\x60]\s*\])\s*\(\s*0\s*,\s*(` +
            ROOT + String.raw`)\s*\)`, 1, 2],
          [String.raw`\bArray\s*(?:\.\s*from|\[\s*['"\x60]from['"\x60]\s*\])\s*\(\s*\[\s*(` +
            ROOT + String.raw`)\s*\]\s*\)`, 0, 1],
          [String.raw`\bArray\s*(?:\.\s*from|\[\s*['"\x60]from['"\x60]\s*\])\s*\(\s*\[\s*0\s*,\s*(` +
            ROOT + String.raw`)\s*\]\s*\)`, 1, 2],
          [String.raw`\bnew\s+Array\s*\(\s*(` + ROOT +
            String.raw`)\s*\)`, 0, 1]]) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          const extracted = extractionEnd(
            m.index + m[0].length, target, length);
          if (extracted !== -1) {
            judgeUnwrapped(m[1], extracted);
          }
        }
      }
      // [anything].with(0, ROOT)[0] and
      // [anything].fill(ROOT)[0]: the extraction is
      // the root whatever the carrier held.
      for (const pattern of [
          String.raw`\[\s*[^\]]*\]\s*(?:\?\.|\.)\s*with\s*\(\s*(?:0|-1)\s*,\s*(` +
            ROOT + String.raw`)\s*\)`,
          String.raw`\[\s*[^\]]*\]\s*(?:\?\.|\.)\s*fill\s*\(\s*(` +
            ROOT + String.raw`)\s*(?:,[^()]*)?\)`]) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, true)) continue;
          const extracted = extractionEnd(
            m.index + m[0].length, 0, 1);
          if (extracted !== -1) {
            judgeUnwrapped(m[1], extracted);
          }
        }
      }
      // Object.assign/object-spread/plain-object
      // extraction: Object.assign({}, {a: ROOT}).a,
      // ({...{a: ROOT}}).a, ({a: ROOT}).a. A later
      // override source (Object.assign({}, {a: ROOT},
      // {a: 0}).a) does not match and stays green.
      for (const pattern of [
          String.raw`\bObject\s*(?:\.\s*assign|\[\s*['"\x60]assign['"\x60]\s*\])\s*\(\s*(?:\{\s*\}\s*,\s*)?\{\s*` +
            KEY + String.raw`\s*:\s*(` + ROOT +
            String.raw`)\s*\}\s*\)`,
          String.raw`\(\s*\{\s*\.\.\.\s*\{\s*` + KEY +
            String.raw`\s*:\s*(` + ROOT +
            String.raw`)\s*\}\s*\}\s*\)`,
          String.raw`\(\s*\{\s*` + KEY +
            String.raw`\s*:\s*(` + ROOT +
            String.raw`)\s*\}\s*\)`]) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          const member = memberCandidatesAt(
            m.index + m[0].length);
          if (member && member.candidates
              .includes(keyName(m[1]))) {
            judgeUnwrapped(m[2], member.end);
          }
        }
      }
      // Reflect.get on a literal carrier and a
      // descriptor .value on one:
      // Reflect.get([ROOT], 0), Reflect.get({a: ROOT},
      // 'a'), Object.getOwnPropertyDescriptor({a:
      // ROOT}, 'a').value (bracket/wrapped spellings
      // included; the dot Reflect form already flags
      // under the blanket refusal below).
      for (const m of text.matchAll(new RegExp(
          String.raw`(?:\bReflect|\[\s*Reflect\s*\]\s*\[\s*0\s*\]|\(\s*0\s*,\s*Reflect\s*\))\s*(?:\.\s*get|\[\s*['"\x60]get['"\x60]\s*\])\s*\(\s*(?:\[\s*(` +
          ROOT +
          String.raw`)\s*\]\s*,\s*(?:0|'0'|"0"|\x600\x60)|\{\s*` +
          KEY + String.raw`\s*:\s*(` + ROOT +
          String.raw`)\s*\}\s*,\s*['"\x60]([A-Za-z_$][\w$]*)['"\x60])\s*\)`,
          'g'))) {
        if (!prevCharOk(m.index, false)) continue;
        if (m[1] !== undefined) {
          judgeUnwrapped(m[1], m.index + m[0].length);
        } else if (keyName(m[2]) === m[4]) {
          judgeUnwrapped(m[3], m.index + m[0].length);
        }
      }
      for (const m of text.matchAll(new RegExp(
          String.raw`(?:\b(?:Object|Reflect)|\[\s*(?:Object|Reflect)\s*\]\s*\[\s*0\s*\])\s*(?:\.\s*getOwnPropertyDescriptor|\[\s*['"\x60]getOwnPropertyDescriptor['"\x60]\s*\])\s*\(\s*(?:\[\s*(` +
          ROOT +
          String.raw`)\s*\]\s*,\s*(?:0|'0'|"0"|\x600\x60)|\{\s*` +
          KEY + String.raw`\s*:\s*(` + ROOT +
          String.raw`)\s*\}\s*,\s*['"\x60]([A-Za-z_$][\w$]*)['"\x60])\s*\)`,
          'g'))) {
        if (!prevCharOk(m.index, false)) continue;
        const member = memberCandidatesAt(
          m.index + m[0].length);
        if (!member ||
            !member.candidates.includes('value')) {
          continue;
        }
        if (m[1] !== undefined) {
          judgeUnwrapped(m[1], member.end);
        } else if (keyName(m[2]) === m[4]) {
          judgeUnwrapped(m[3], member.end);
        }
      }
      // (!0 && ROOT) / (!1 || ROOT): the constant
      // logical forms offline unwraps.
      for (const pattern of [
          String.raw`\(\s*!\s*0\s*&&\s*(` + ROOT +
            String.raw`)\s*\)`,
          String.raw`\(\s*!\s*1\s*\|\|\s*(` + ROOT +
            String.raw`)\s*\)`]) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, true)) continue;
          judgeUnwrapped(m[1], m.index + m[0].length);
        }
      }
      // Reflect/Object key access in wrapped/compound/
      // bound spelling: [Reflect][0].set(el,
      // 'innerHTML', x), (0, Reflect).get(window,
      // 'fetch'), Reflect.get([document][0], 'write'),
      // Reflect.get(window, 'op' + 'en'),
      // [Object][0].getOwnPropertyDescriptor(
      // Element.prototype, 'innerHTML'). The target is
      // judged, not the key alone, for open/location/
      // write/WebAssembly keys, so a wrapped benign
      // form ([Reflect][0].get(obj, 'open'),
      // [Reflect][0].get(el, 'textContent')) stays
      // green; the dot spelling flags under the blanket
      // Reflect refusal below, stricter than offline.
      for (const [objectName, methods] of [
          ['Reflect', ['set', 'get', 'has',
            'deleteProperty', 'defineProperty',
            'getOwnPropertyDescriptor']],
          ['Object', ['getOwnPropertyDescriptor']]]) {
        const starts = [];
        for (const m of text.matchAll(
            new RegExp('\\b' + objectName + '\\b', 'g'))) {
          starts.push(m.index + m[0].length);
        }
        for (const m of text.matchAll(new RegExp(
            String.raw`\[` + bracketInner + String.raw`\]`,
            'g'))) {
          if (bracketCandidates(m[1])
              .includes(objectName)) {
            starts.push(m.index + m[0].length);
          }
        }
        for (const startEnd of starts) {
          const method = memberCandidatesAt(
            afterReceiverWrap(startEnd));
          if (!method || !method.candidates.some((c) =>
              methods.includes(c))) {
            continue;
          }
          const form = effectiveArgsAfter(method.end);
          if (!form || form.tagged !== undefined ||
              form.args.length < 2) {
            continue;
          }
          const target = unwrapTargetText(form.args[0]);
          const keys = argCandidates(form.args[1]);
          const onGlobal =
            /^(?:window|globalThis|self)$/.test(target);
          const onLocation = target === 'location' ||
            /^(?:window|document|globalThis|self)\s*(?:\?\.)?\s*(?:\.\s*location|\[\s*['"`]location['"`]\s*\])$/
              .test(target);
          const onDocument =
            /(?:^|\.)\s*document\s*$/.test(target) ||
            /(?:^|\.)\s*\(?\s*Document\s*\)?\s*(?:\?\.|\.)\s*prototype\s*$/
              .test(target) ||
            /\bDocument\s*(?:\)\s*)*(?:\?\.)?\s*\[\s*['"`]prototype['"`]\s*\]\s*$/
              .test(target);
          const onWasm = target === 'WebAssembly' ||
            /^(?:window|globalThis|self)\s*(?:\?\.|\.)\s*WebAssembly$/
              .test(target);
          for (const key of keys) {
            if (key === 'innerHTML' || key === 'srcdoc' ||
                key === 'setHTMLUnsafe') {
              formSink = true;
            } else if (NETWORK_NAMES.has(key)) {
              formNetwork = true;
            }
            if (onGlobal &&
                (key === 'open' || key === 'location')) {
              formNetwork = true;
            }
            if (onLocation && (key === 'assign' ||
                key === 'replace' || key === 'href')) {
              formNetwork = true;
            }
            if (onDocument && key === 'location') {
              formNetwork = true;
            }
            if (onDocument &&
                (key === 'write' || key === 'writeln')) {
              formSink = true;
            }
            if (onWasm && WASM_MEMBERS.has(key)) {
              formDecoder = true;
            }
            // Round-26 riding mirror: Reflect.set with
            // a loading/CSSOM key — Reflect.set(el,
            // 'background', u), Reflect.set(el,
            // 'http-equiv', …) and Reflect.set(el.style,
            // 'cssText', 'background:url(…)') load like
            // the direct assignments above.
            if (method.candidates.includes('set')) {
              if (LOADING_ATTR_NAMES.has(
                  key.toLowerCase())) {
                formNetwork = true;
              }
              if ((key === 'cssText' ||
                   key === 'backgroundImage' ||
                   key === 'background' ||
                   key === 'style') &&
                  cssUrlInExpr(form.args[2])) {
                formNetwork = true;
              }
              // Round-27 riding mirror: any style
              // property set to a url( loads
              // (Reflect.set(el.style,
              // 'listStyleImage', 'url(…)')), and the
              // httpEquiv/baseVal property names
              // navigate/load like their attributes.
              if (/(?:\.\s*style|\[\s*['"`]style['"`]\s*\])\s*$/
                    .test(target) &&
                  cssUrlInExpr(form.args[2])) {
                formNetwork = true;
              }
              if (key === 'httpEquiv') {
                formNetwork = true;
              }
              if (key === 'baseVal' &&
                  /(?:\.\s*href|\[\s*['"`]href['"`]\s*\])\s*$/
                    .test(target)) {
                formNetwork = true;
              }
            }
            // A retrieved loading/timer function invoked
            // in place: Reflect.get(document,
            // 'createElement')('img') and its
            // setAttribute/setTimeout sisters, judged by
            // the following call's argument.
            if (key === 'createElement' ||
                key === 'createElementNS' ||
                key === 'setAttribute' ||
                key === 'setAttributeNS' ||
                key === 'createAttribute' ||
                key === 'createAttributeNS' ||
                key === 'setTimeout' ||
                key === 'setInterval') {
              const next = effectiveArgsAfter(form.end);
              if (next && next.tagged === undefined) {
                const arg = next.args[
                  key.endsWith('NS') ? 1 : 0];
                if (arg !== undefined &&
                    (key === 'createElement' ||
                     key === 'createElementNS') &&
                    argCandidates(arg).some((c) =>
                      LOADING_ELEMENTS.has(
                        c.trim().toLowerCase()))) {
                  formNetwork = true;
                }
                if (arg !== undefined &&
                    (key === 'setAttribute' ||
                     key === 'setAttributeNS' ||
                     key === 'createAttribute' ||
                     key === 'createAttributeNS')) {
                  for (const candidate of
                      argCandidates(arg)) {
                    const attr =
                      candidate.trim().toLowerCase();
                    if (LOADING_ATTR_NAMES.has(attr)) {
                      formNetwork = true;
                    }
                    if (attr === 'srcdoc' ||
                        /^on[a-z]+$/.test(attr)) {
                      formSink = true;
                    }
                  }
                }
                if ((key === 'setTimeout' ||
                     key === 'setInterval') &&
                    next.args.length &&
                    stringTimerArg(next.args[0])) {
                  formDecoder = true;
                }
              }
            }
          }
        }
      }
      // Round-27 riding mirror: the round-26 offline
      // names. Any style.<property> assigned a url(
      // loads (listStyleImage/content/cursor/…; the
      // shipped display/left/top/position and
      // listStyleImage = 'none' stay green, as does
      // el.dataset.style), meta.httpEquiv navigates
      // (a lone meta.content and reading httpEquiv
      // stay green), top/parent.location navigates
      // (a declared local top and reading
      // top.location.href stay green), href.baseVal
      // loads (circle.r.baseVal and reading
      // href.baseVal stay green), a literal container
      // built around a root extracts it
      // (Object.fromEntries/Object.assign/Map.get/
      // Set.values, the round-25 numeric-key
      // Object.assign({}, {0: window})[0] included),
      // and (window || foo) is window. The twin
      // bounds stay: regex form scan, first level
      // only, no placeholder scanner.
      for (const m of text.matchAll(/\bstyle\b/g)) {
        if (receiverWordAt(m.index) === 'dataset') {
          continue;
        }
        const member = memberCandidatesAt(
          afterReceiverWrap(m.index + m[0].length));
        if (!member) continue;
        const rhs = rhsAfterAssignment(member.end);
        if (rhs !== null && cssUrlInExpr(rhs)) {
          formNetwork = true;
        }
      }
      for (const m of text.matchAll(new RegExp(
          String.raw`\[` + bracketInner + String.raw`\]`,
          'g'))) {
        if (!bracketCandidates(m[1]).includes('style')) {
          continue;
        }
        const member = memberCandidatesAt(
          m.index + m[0].length);
        if (!member) continue;
        const rhs = rhsAfterAssignment(member.end);
        if (rhs !== null && cssUrlInExpr(rhs)) {
          formNetwork = true;
        }
      }
      for (const m of text.matchAll(/\bhttpEquiv\b/g)) {
        if (receiverWordAt(m.index) === null) continue;
        if (assignmentAt(m.index + m[0].length)) {
          formNetwork = true;
        }
      }
      for (const m of text.matchAll(new RegExp(
          String.raw`\[` + bracketInner + String.raw`\]`,
          'g'))) {
        if (bracketCandidates(m[1])
              .includes('httpEquiv') &&
            assignmentAt(m.index + m[0].length)) {
          formNetwork = true;
        }
      }
      const declaredTopParent = new Set(
        [...text.matchAll(
          /\b(?:const|let|var|function)\s+(top|parent)\b/g)]
          .map((m) => m[1]));
      for (const m of text.matchAll(/\b(top|parent)\b/g)) {
        const receiver = receiverWordAt(m.index);
        const bare = receiver === null;
        if (bare && declaredTopParent.has(m[1])) {
          continue;
        }
        if (!bare && !['window', 'globalThis', 'self']
            .includes(receiver)) {
          continue;
        }
        let j = m.index - 1;
        while (j >= 0 && /\s/.test(text[j])) j--;
        if (text[j] === "'" || text[j] === '"' ||
            text[j] === '`') {
          continue;
        }
        const member = memberCandidatesAt(
          afterReceiverWrap(m.index + m[0].length));
        if (!member ||
            !member.candidates.includes('location')) {
          continue;
        }
        if (assignmentAt(member.end)) {
          formNetwork = true;
        }
        const next = memberCandidatesAt(member.end);
        if (next && (next.candidates.some((c) =>
              c === 'assign' || c === 'replace') ||
            (next.candidates.includes('href') &&
             assignmentAt(next.end)))) {
          formNetwork = true;
        }
      }
      for (const m of text.matchAll(/\bbaseVal\b/g)) {
        if (!/(?:\.\s*href|\[\s*['"`]href['"`]\s*\])\s*(?:\?\.)?\s*\.\s*$/
              .test(text.slice(0, m.index))) {
          continue;
        }
        if (assignmentAt(m.index + m[0].length)) {
          formNetwork = true;
        }
      }
      for (const m of text.matchAll(new RegExp(
          String.raw`\[` + bracketInner + String.raw`\]`,
          'g'))) {
        if (!bracketCandidates(m[1])
            .includes('baseVal')) {
          continue;
        }
        if (!/(?:\.\s*href|\[\s*['"`]href['"`]\s*\])\s*$/
              .test(text.slice(0, m.index))) {
          continue;
        }
        if (assignmentAt(m.index + m[0].length)) {
          formNetwork = true;
        }
      }
      // Object.assign(el.style, {prop: 'url(…)'}), and
      // its httpEquiv/baseVal sisters.
      for (const m of text.matchAll(
          /\bObject\s*(?:\.\s*assign|\[\s*['"`]assign['"`]\s*\])\s*\(/g)) {
        const parsed = parseCallAt(
          m.index + m[0].length - 1);
        const target = (parsed.args[0] || '').trim();
        const sourceArg = parsed.args[1] || '';
        if (/(?:\.\s*style|\[\s*['"`]style['"`]\s*\])\s*$/
              .test(target) &&
            cssUrlInExpr(sourceArg)) {
          formNetwork = true;
        }
        if (/\bhttpEquiv\s*:/.test(sourceArg) ||
            /['"`]httpEquiv['"`]\s*:/.test(sourceArg)) {
          formNetwork = true;
        }
        // Round-28 riding mirror: the adoptedStyleSheets
        // and imageSrcset assign sisters
        // (Object.assign(document,
        // {adoptedStyleSheets: [s]}),
        // Object.assign(link, {imageSrcset: u})).
        if (/\b(?:adoptedStyleSheets|imageSrcset)\s*:/
              .test(sourceArg) ||
            /['"`](?:adoptedStyleSheets|imageSrcset)['"`]\s*:/
              .test(sourceArg)) {
          formNetwork = true;
        }
        if (/(?:\.\s*href|\[\s*['"`]href['"`]\s*\])\s*$/
              .test(target) &&
            (/\bbaseVal\s*:/.test(sourceArg) ||
             /['"`]baseVal['"`]\s*:/.test(sourceArg))) {
          formNetwork = true;
        }
      }
      // Literal-container construction around a root.
      for (const m of text.matchAll(new RegExp(
          String.raw`\bObject\s*(?:\.\s*fromEntries|\[\s*['"\x60]fromEntries['"\x60]\s*\])\s*\(\s*\[\s*\[\s*` +
          KEYNUM + String.raw`\s*,\s*(` + ROOT +
          String.raw`)\s*\]\s*\]\s*\)`, 'g'))) {
        if (!prevCharOk(m.index, false)) continue;
        const member = memberCandidatesAt(
          m.index + m[0].length);
        if (member && member.candidates
            .includes(keyName(m[1]))) {
          judgeUnwrapped(m[2], member.end);
        }
      }
      for (const pattern of [
          String.raw`\bObject\s*(?:\.\s*assign|\[\s*['"\x60]assign['"\x60]\s*\])\s*\(\s*(?:\[\s*\]|\{\s*\})\s*,\s*\[\s*(` +
            ROOT + String.raw`)\s*\]\s*\)`,
          String.raw`\bObject\s*(?:\.\s*assign|\[\s*['"\x60]assign['"\x60]\s*\])\s*\(\s*\[\s*(` +
            ROOT + String.raw`)\s*\]\s*,\s*\[\s*\]\s*\)`,
          String.raw`\bObject\s*(?:\.\s*assign|\[\s*['"\x60]assign['"\x60]\s*\])\s*\(\s*(?:\{\s*\}|\[\s*\])\s*,\s*\{\s*0\s*:\s*(` +
            ROOT + String.raw`)\s*\}\s*\)`]) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          const extracted = extractionEnd(
            m.index + m[0].length, 0, 1);
          if (extracted !== -1) {
            judgeUnwrapped(m[1], extracted);
          }
        }
      }
      for (const m of text.matchAll(new RegExp(
          String.raw`\bnew\s+Map\s*\(\s*\[\s*\[\s*` +
          KEYNUM + String.raw`\s*,\s*(` + ROOT +
          String.raw`)\s*\]\s*\]\s*\)\s*(?:\?\.)?\s*\.\s*get\s*\(\s*` +
          KEYNUM + String.raw`\s*\)`, 'g'))) {
        if (!prevCharOk(m.index, false)) continue;
        if (keyName(m[1]) === keyName(m[3])) {
          judgeUnwrapped(m[2], m.index + m[0].length);
        }
      }
      for (const m of text.matchAll(new RegExp(
          String.raw`\bnew\s+Map\s*\(\s*\)\s*(?:\?\.)?\s*\.\s*set\s*\(\s*` +
          KEYNUM + String.raw`\s*,\s*(` + ROOT +
          String.raw`)\s*\)\s*(?:\?\.)?\s*\.\s*get\s*\(\s*` +
          KEYNUM + String.raw`\s*\)`, 'g'))) {
        if (!prevCharOk(m.index, false)) continue;
        if (keyName(m[1]) === keyName(m[3])) {
          judgeUnwrapped(m[2], m.index + m[0].length);
        }
      }
      for (const m of text.matchAll(new RegExp(
          String.raw`\bnew\s+Set\s*\(\s*\[\s*(` + ROOT +
          String.raw`)\s*\]\s*\)\s*(?:\?\.)?\s*\.\s*values\s*\(\s*\)\s*(?:\?\.)?\s*\.\s*next\s*\(\s*\)\s*(?:\?\.)?\s*\.\s*value\b`,
          'g'))) {
        if (!prevCharOk(m.index, false)) continue;
        judgeUnwrapped(m[1], m.index + m[0].length);
      }
      // (ROOT || foo) / (ROOT ?? foo) and the ternary
      // spellings whose taken branch is the root.
      for (const pattern of [
          String.raw`\(\s*(` + ROOT +
            String.raw`)\s*(?:\|\||\?\?)\s*[^()]*\)`,
          String.raw`\(\s*!\s*(` + ROOT +
            String.raw`)\s*\?\s*[^:()]*:\s*(` + ROOT +
            String.raw`)\s*\)`,
          String.raw`\(\s*(` + ROOT +
            String.raw`)\s*\?\s*(` + ROOT +
            String.raw`)\s*:[^()]*\)`]) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, true)) continue;
          if (m[2] !== undefined &&
              m[1].replace(/\s+/g, '') !==
                m[2].replace(/\s+/g, '')) {
            continue;
          }
          judgeUnwrapped(m[1], m.index + m[0].length);
        }
      }
      // Round-28 riding mirror: the round-27/28
      // offline names. A url(/@import/image-set(
      // literal anywhere in JS (joined concatenation
      // and template interpolation included, CSS
      // escapes decoded) is an unreviewed loading
      // surface by itself — no shipped JS names one
      // (the shipped url( is in .css only, and
      // URL.createObjectURL is a code identifier, not
      // a literal). This twin has no placeholder
      // scanner, so a comment spelling url( flags
      // here where offline stays green; that is the
      // documented twin bound, not a shipped shape.
      for (const m of text.matchAll(
          /(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`)(?:\s*\+\s*(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`))*/g)) {
        if (cssLoadText(literalBodies(m[0]).join(''))) {
          formNetwork = true;
        }
      }
      // frames is the window itself in the frameless
      // webview: the whole window-identity chain
      // (frames/top/parent/self/window members and a
      // numeric frame index) is walked to the
      // open/location member, compound/bound key
      // included, and a non-literal key on the chain
      // (frames[k]) is unreviewed. frames.postMessage,
      // const f = window.frames, a locally declared
      // frames/top/parent and obj.frames.open stay
      // green (no word ban); opener is not an identity
      // step, as offline judges it.
      for (const m of text.matchAll(
          /\b(window|globalThis|self|top|parent|frames)\b/g)) {
        const receiver = receiverWordAt(m.index);
        if (receiver === null &&
            declaredIdentity.has(m[1])) {
          continue;
        }
        if (receiver !== null && !['window',
            'globalThis', 'self', 'top', 'parent',
            'frames'].includes(receiver)) {
          continue;
        }
        let j = m.index - 1;
        while (j >= 0 && /\s/.test(text[j])) j--;
        if (text[j] === "'" || text[j] === '"' ||
            text[j] === '`') {
          continue;
        }
        // A root inside an array carrier ([window][1]
        // .open, [window].at(1).open) is judged by the
        // carrier extraction below, not by this walk —
        // a non-identity index stays green.
        if (text[skipGapAt(m.index + m[0].length)] ===
            ']') {
          continue;
        }
        let at = m.index + m[0].length;
        for (let step = 0; step < 8; step++) {
          const memberAt = afterReceiverWrap(at);
          const member = memberCandidatesAt(memberAt);
          if (!member) break;
          if (member.candidates.some((c) =>
              /^\d+$/.test(c))) {
            at = member.end;
            continue;
          }
          if (member.candidates.includes('open')) {
            formNetwork = true;
            break;
          }
          if (member.candidates.includes('location')) {
            if (assignmentAt(member.end)) {
              formNetwork = true;
            }
            const next = memberCandidatesAt(member.end);
            if (next && (next.candidates.some((c) =>
                  c === 'assign' || c === 'replace') ||
                (next.candidates.includes('href') &&
                 assignmentAt(next.end)))) {
              formNetwork = true;
            }
            break;
          }
          if (member.candidates.some((c) => ['frames',
              'top', 'parent', 'self', 'window',
              'globalThis'].includes(c))) {
            at = member.end;
            continue;
          }
          let bracketAt = skipGapAt(memberAt);
          if (text.startsWith('?.', bracketAt)) {
            bracketAt = skipGapAt(bracketAt + 2);
          }
          if (text[bracketAt] === '[' &&
              member.candidates.every((c) => c === '')) {
            formNetwork = true; // frames[k], unreviewed key
          }
          break;
        }
      }
      // CSS.url(u) on a bare/global CSS receiver only
      // ever builds a loading image value;
      // obj.CSS.url, CSS.supports and a locally
      // declared CSS stay green.
      if (!declaredCss) {
        for (const m of text.matchAll(/\bCSS\b/g)) {
          const receiver = receiverWordAt(m.index);
          if (receiver !== null && !['window',
              'globalThis', 'self', 'top', 'parent',
              'frames'].includes(receiver)) {
            continue;
          }
          const member = memberCandidatesAt(
            afterReceiverWrap(m.index + m[0].length));
          if (member &&
              member.candidates.includes('url')) {
            formNetwork = true;
          }
        }
      }
      // attributeStyleMap.set/append and
      // CSSStyleValue.parse/parseAll with a CSS
      // loading value, constructable-stylesheet
      // replaceSync/replace with a CSS loading text,
      // adoptedStyleSheets assignment/push (reading
      // stays green, new CSSStyleSheet() alone stays
      // green until adopted or given a loading text),
      // imageSrcset assignment, and the pinned names
      // requestSubmit (any receiver, round 28),
      // worklet addModule, and (round-29 riding
      // mirror) submit on any receiver — el.submit(),
      // el['submit'](), el['sub' + 'mit'](),
      // document.forms[0].submit(),
      // document.forms.namedItem('x').submit() and
      // document.querySelector('form').submit() all
      // submit to the form action, and no shipped
      // code names the member. Benign forms stay
      // green: attributeStyleMap.set('color', 'red'),
      // replaceSync('body{color:red}'), a benign
      // String.replace, reading imageSrcset, the
      // lowercase expando link.imagesrcset = u, a
      // label/object key/method definition naming
      // requestSubmit, addModule or submit, and a
      // bare submit() call (a local function of that
      // name is not a form submission; only the
      // member form is pinned).
      const receiverPresent = (start) =>
        text[start.end - 1] === ']' ||
        receiverWordAt(start.end - start.kind.length) !==
          null;
      for (const start of methodStarts(
          ['attributeStyleMap'])) {
        if (!receiverPresent(start)) continue;
        const member = memberCandidatesAt(
          afterReceiverWrap(start.end));
        if (!member || !member.candidates.some((c) =>
            c === 'set' || c === 'append')) {
          continue;
        }
        const form = effectiveArgsAfter(member.end);
        if (form && form.tagged === undefined &&
            cssUrlInExpr(form.args[1])) {
          formNetwork = true;
        }
      }
      for (const start of methodStarts(
          ['CSSStyleValue'])) {
        const member = memberCandidatesAt(
          afterReceiverWrap(start.end));
        if (!member || !member.candidates.some((c) =>
            c === 'parse' || c === 'parseAll')) {
          continue;
        }
        const form = effectiveArgsAfter(member.end);
        if (form && form.tagged === undefined &&
            cssUrlInExpr(form.args[1])) {
          formNetwork = true;
        }
      }
      for (const start of methodStarts(
          ['replaceSync', 'replace'])) {
        if (!receiverPresent(start)) continue;
        const form = effectiveArgsAfter(start.end);
        if (form && form.tagged === undefined &&
            cssUrlInExpr(form.args[0])) {
          formNetwork = true;
        }
      }
      for (const start of methodStarts(
          ['adoptedStyleSheets'])) {
        if (!receiverPresent(start)) continue;
        if (assignmentAt(start.end)) {
          formNetwork = true;
          continue;
        }
        const member = memberCandidatesAt(
          afterReceiverWrap(start.end));
        if (member && member.candidates.some((c) =>
            c === 'push' || c === 'unshift' ||
            c === 'splice')) {
          formNetwork = true;
        }
      }
      for (const start of methodStarts(
          ['imageSrcset'])) {
        if (receiverPresent(start) &&
            assignmentAt(start.end)) {
          formNetwork = true;
        }
      }
      for (const start of methodStarts(
          ['requestSubmit', 'addModule', 'submit'])) {
        if (receiverPresent(start)) {
          formNetwork = true;
          continue;
        }
        // Round-29 riding mirror: a bare submit()
        // call stays green (above); only the member
        // form is pinned.
        if (start.kind === 'submit') continue;
        // A bare call spelling (no receiver) is the
        // same name; a label/object key is not.
        const after = skipGapAt(start.end);
        let j = start.end - start.kind.length - 1;
        while (j >= 0 && /\s/.test(text[j])) j--;
        if (text[after] === '(' &&
            !['{', ',', "'", '"', '`'].includes(text[j])) {
          formNetwork = true;
        }
      }
      // Round-29 riding mirror: a generic .href=/
      // .formAction= assignment loads/navigates
      // whatever the receiver is called (el.href = u,
      // buttonEl.formAction = u — offline's generic
      // refusal, which this twin lagged), and a
      // generic .ping= assignment joins it
      // (el.ping = u, aEl.ping = u; only a.ping/
      // area.ping were judged here). Dot, bracket,
      // compound and bound-key spellings alike. The
      // shipped a.href = URL.createObjectURL(blob)
      // (settings export) stays green, as do reading
      // the property, an object key/label, a data-*
      // receiver (el.dataset.href = u), and a generic
      // .data=/.action=/.poster= on an ordinary
      // object (obj.data = u and its sisters stay
      // green, as offline judges them; a generic
      // .background= already flags above since the
      // round-26 mirror, with el.style.background /
      // el.dataset.background the green forms).
      const shippedHrefAssignment = (receiver, at) => {
        if (receiver !== 'a') return false;
        let i = skipGapAt(at);
        while (text[i] === ')') i = skipGapAt(i + 1);
        if (!/^=(?![=>])/.test(text.slice(i))) {
          return false;
        }
        const rhs = rhsAfterAssignment(at);
        return rhs !== null &&
          /^\s*URL\s*(?:\?\.)?\s*\.\s*createObjectURL\s*\(/
            .test(rhs);
      };
      for (const name of ['href', 'formAction', 'ping']) {
        for (const m of text.matchAll(
            new RegExp('\\b' + name + '\\b', 'g'))) {
          const receiver = receiverWordAt(m.index);
          if (receiver === null ||
              receiver === 'dataset') {
            continue;
          }
          const end = m.index + name.length;
          if (assignmentAt(end) &&
              !(name === 'href' &&
                shippedHrefAssignment(receiver, end))) {
            formNetwork = true;
          }
        }
        for (const m of text.matchAll(new RegExp(
            String.raw`\[` + bracketInner + String.raw`\]`,
            'g'))) {
          if (!bracketCandidates(m[1]).includes(name)) {
            continue;
          }
          let j = m.index - 1;
          while (j >= 0 && /\s/.test(text[j])) j--;
          const wordEnd = j + 1;
          while (j >= 0 && /[\w$]/.test(text[j])) j--;
          let receiver = text.slice(j + 1, wordEnd);
          if (receiver === '' &&
              (text[wordEnd - 1] === ']' ||
               text[wordEnd - 1] === ')')) {
            receiver = text[wordEnd - 1];
          }
          if (receiver === '' || receiver === 'dataset') {
            continue;
          }
          const end = m.index + m[0].length;
          if (assignmentAt(end) &&
              !(name === 'href' &&
                shippedHrefAssignment(receiver, end))) {
            formNetwork = true;
          }
        }
      }
      // Round-29 riding mirror: .action= on a
      // deterministic form receiver submits to that
      // action (document.forms[0].action = u,
      // document.forms.namedItem('x').action = u,
      // document.querySelector('form').action = u and
      // the getElementsByTagName/querySelectorAll
      // sisters), while a generic obj.action = u
      // stays green above. Dot, bracket, compound and
      // bound-key spellings of action alike; reading
      // the action stays green.
      for (const pattern of [
          String.raw`\bdocument\s*(?:\?\.)?\s*(?:\.\s*forms|\[\s*['"\x60]forms['"\x60]\s*\])\s*(?:\[[^\]]*\]|(?:\?\.)?\s*(?:\.\s*(?:namedItem|item)|\[\s*['"\x60](?:namedItem|item)['"\x60]\s*\])\s*\([^()]*\))`,
          String.raw`\bdocument\s*(?:\?\.)?\s*\.\s*forms\s*\.\s*(?!length\b|namedItem\b|item\b)[A-Za-z_$][\w$]*`,
          String.raw`\bdocument\s*(?:\?\.)?\s*\.\s*(?:querySelector\s*\(\s*['"\x60]form['"\x60]\s*\)|querySelectorAll\s*\(\s*['"\x60]form['"\x60]\s*\)\s*\[\s*\d+\s*\]|getElementsByTagName\s*\(\s*['"\x60]form['"\x60]\s*\)\s*\[\s*\d+\s*\])`]) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          const receiver = receiverWordAt(m.index);
          if (receiver !== null && !['window',
              'globalThis', 'self'].includes(receiver)) {
            continue;
          }
          const member = memberCandidatesAt(
            afterReceiverWrap(m.index + m[0].length));
          if (member &&
              member.candidates.includes('action') &&
              assignmentAt(member.end)) {
            formNetwork = true;
          }
        }
      }
      // Round-30 riding mirror: .action= on the
      // named form receivers the round-30 audit
      // proved deterministic (formEl/myForm/
      // formElement.action = u — the …El element
      // convention this gate already judges for
      // aEl.ping/buttonEl.formAction, while the bare
      // form.action= was judged above and a generic
      // obj.action = u / el.action = u stays green).
      // Dot, bracket, compound and bound-key
      // spellings of action alike; reading the action
      // and a data-* receiver stay green.
      // Round-31 riding mirror: the same naming
      // convention's sisters form2/formA/formEl2/
      // loginForm (and offline's form_1/my_form/
      // FORM/aForm/theForm/elForm/Form) join the
      // pinned list. The list stays explicit, so a
      // name merely containing the substring
      // (platform.action=, format.action=) and any
      // other form-ish name stay green — offline is
      // the primary gate for a wider convention.
      for (const m of text.matchAll(
          /\b(?:formElement|formEl2|formEl|form_1|form2|formA|myForm|my_form|loginForm|aForm|theForm|elForm|FORM|Form)\b/g)) {
        if (receiverWordAt(m.index) !== null) continue;
        let j = m.index - 1;
        while (j >= 0 && /\s/.test(text[j])) j--;
        if (text[j] === "'" || text[j] === '"' ||
            text[j] === '`') {
          continue;
        }
        const member = memberCandidatesAt(
          afterReceiverWrap(m.index + m[0].length));
        if (member &&
            member.candidates.includes('action') &&
            assignmentAt(member.end)) {
          formNetwork = true;
        }
      }
      // Round-30 riding mirror: click() on a
      // deterministic link receiver navigates to its
      // href (document.links[0].click(),
      // querySelector('a').click(),
      // getElementsByTagName('a')[0].click() and
      // their item/namedItem/querySelectorAll/NS and
      // bracket/compound-click sisters), as
      // document.forms[0] was judged in round 29.
      // A generic a.click() (the shipped export
      // click), querySelector('div').click() and
      // reading the click member stay green; the
      // generic receiver remains the documented
      // bound, only the deterministic type is judged.
      // Round-31 riding mirror: 'area' is the same
      // deterministic link type as 'a', and a
      // :is()/:where() selector whose every member
      // is a/area (':is(a)', ':where(a)',
      // ':is(a,area)') is deterministic too, while
      // a mixed list (':is(div,a)', 'a,div') stays
      // green — the type is not deterministic.
      // Round-33 riding mirror: :-webkit-any(a) and
      // its -moz-any sister wrap like :is/:where in
      // the engines that parse them (offline round
      // 32); a combinator branch (:-webkit-any(div a))
      // throws there and stays green, as offline
      // judges it.
      for (const pattern of [
          String.raw`\bdocument\s*(?:\?\.)?\s*(?:\.\s*links|\[\s*['"\x60]links['"\x60]\s*\])\s*(?:\[\s*\d+\s*\]|(?:\?\.)?\s*(?:\.\s*(?:namedItem|item)|\[\s*['"\x60](?:namedItem|item)['"\x60]\s*\])\s*\([^()]*\))`,
          String.raw`\bdocument\s*(?:\?\.)?\s*\.\s*links\s*\.\s*(?!length\b|namedItem\b|item\b)[A-Za-z_$][\w$]*`,
          String.raw`(?:\bdocument\s*(?:\?\.)?\s*\.\s*|(?<![\w$.]))(?:querySelector\s*\(\s*['"\x60](?:(?:a|area)(?:[.#:\[][^'"\x60]*)?|:(?:is|where|-(?:webkit|moz)-any)\(\s*(?:a|area)(?:\[[^\]]*\])?(?:\s*,\s*(?:a|area)(?:\[[^\]]*\])?)*\s*\)(?:[.#:\[][^'"\x60]*)?)['"\x60]\s*\)|querySelectorAll\s*\(\s*['"\x60](?:(?:a|area)(?:[.#:\[][^'"\x60]*)?|:(?:is|where|-(?:webkit|moz)-any)\(\s*(?:a|area)(?:\[[^\]]*\])?(?:\s*,\s*(?:a|area)(?:\[[^\]]*\])?)*\s*\)(?:[.#:\[][^'"\x60]*)?)['"\x60]\s*\)\s*\[\s*\d+\s*\]|getElementsByTagName\s*\(\s*['"\x60](?:a|area)['"\x60]\s*\)\s*\[\s*\d+\s*\]|getElementsByTagNameNS\s*\([^()]*,\s*['"\x60](?:a|area)['"\x60]\s*\)\s*\[\s*\d+\s*\])`]) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          const receiver = receiverWordAt(m.index);
          if (receiver !== null && !['window',
              'globalThis', 'self'].includes(receiver)) {
            continue;
          }
          const member = memberCandidatesAt(
            afterReceiverWrap(m.index + m[0].length));
          if (!member ||
              !member.candidates.includes('click')) {
            continue;
          }
          const after = skipGapAt(member.end);
          if (text[after] === '(') {
            formNetwork = true;
            continue;
          }
          const bound = memberCandidatesAt(after);
          if (bound && bound.candidates.some((c) =>
                c === 'call' || c === 'apply' ||
                c === 'bind') &&
              text[skipGapAt(bound.end)] === '(') {
            formNetwork = true;
          }
        }
      }
      // Round-32 riding mirror: click() on a
      // deterministic submit control submits its
      // form (the round-31 offline judgement this
      // twin lagged, plus the round-32 default-type
      // sisters): button/input[type=submit] and
      // input[type=image], and a button whose type
      // is absent, empty or invalid — button:not(
      // [type]), button[type=""], button[type=foo],
      // :where(button:not([type])) — is in the
      // submit state by HTML default. A bare button
      // (it may be type=button), button[type=button]
      // and button[type=reset], a bare/text/invalid
      // input (invalid input type defaults to text,
      // not submit), button[type] with no value, a
      // [type=submit] with no button/input tag, a
      // mixed selector list and a type named only
      // inside :not() stay green — the submit type
      // is not deterministic there. Tag, attribute
      // and value spellings are ASCII
      // case-insensitive, as offline judges them;
      // querySelectorAll indexing and the bound
      // click sisters ride the link-click logic.
      // Round-33 riding mirror: a CSS-escaped value
      // (button[type=sub\75mit] in the selector
      // string) is an invalid raw value and so the
      // submit state, a concatenated selector literal
      // joins before this scan (above), and the
      // prefixed -any wrappers wrap like :is/:where.
      // button/input[formaction] alone flags with
      // the submit click (offline's round-33
      // judgement, mirrored at COMPOUND32 below);
      // beside type=button/reset it stays green.
      const ciWord32 = (word) => [...word].map(
        (c) => '[' + c + c.toUpperCase() + ']').join('');
      const TYPE_VALUE32 = (value) =>
        String.raw`\[\s*` + ciWord32('type') +
        String.raw`\s*=\s*(?:\\?['"]` + value +
        String.raw`\\?['"]|` + value +
        String.raw`)\s*[isIS]?\s*\]`;
      const BUTTON_TYPE32 =
        String.raw`\[\s*` + ciWord32('type') +
        String.raw`\s*=\s*(?:\\?['"]` +
        ciWord32('submit') + String.raw`\\?['"]|` +
        ciWord32('submit') +
        String.raw`|\\?""|\\?''|\\?['"](?!(?:` +
        ciWord32('button') + '|' + ciWord32('reset') +
        '|' + ciWord32('submit') +
        String.raw`)\\?['"])[^'"\]]*\\?['"]|` +
        String.raw`(?!(?:` + ciWord32('button') +
        '|' + ciWord32('reset') + '|' +
        ciWord32('submit') +
        String.raw`)(?:\s|\]))(?:[-\w]|\\.)+)\s*[isIS]?\s*\]`;
      const INPUT_TYPE32 = TYPE_VALUE32(
        '(?:' + ciWord32('submit') + '|' +
        ciWord32('image') + ')');
      const SIMPLE32 =
        String.raw`(?:[.#][-\w]+|\[\s*(?!` +
        ciWord32('type') +
        String.raw`\s*=)[^\]]*\]|:(?!` +
        ciWord32('not') + String.raw`\s*\(|` +
        ciWord32('is') + String.raw`\s*\(|` +
        ciWord32('where') + String.raw`\s*\(|` +
        ciWord32('-webkit-any') + String.raw`\s*\(|` +
        ciWord32('-moz-any') +
        String.raw`\s*\()[a-zA-Z-]+(?:\([^()]*\))?)*`;
      const NOTYPE32 =
        String.raw`:` + ciWord32('not') +
        String.raw`\(\s*\[\s*` + ciWord32('type') +
        String.raw`\s*\]\s*\)`;
      const FORMACTION32 =
        String.raw`\[\s*` + ciWord32('formaction') +
        String.raw`(?:\s*=\s*(?:\\?['\"][^'\"]*\\?['\"]|` +
        String.raw`[^\]\s]+))?\s*[isIS]?\s*\]`;
      const COMPOUND32 =
        '(?:' + ciWord32('button') + SIMPLE32 +
        '(?:' + BUTTON_TYPE32 + '|' + NOTYPE32 + ')' +
        SIMPLE32 + '|' + ciWord32('input') + SIMPLE32 +
        INPUT_TYPE32 + SIMPLE32 + '|' +
        // Round-33 formaction mirror (coordinator):
        // offline judged button/input[formaction]
        // alone a submit click — the selector names
        // a control carrying the submission URL, and
        // every type state it can carry except
        // button/reset submits to it. SIMPLE32 cannot
        // consume a [type=...] part, so
        // button[formaction][type=button] and
        // input[formaction][type=text] stay green
        // exactly as offline judges them; a CSS-
        // escaped formaction spelling stays a twin
        // bound (offline unescapes it).
        '(?:' + ciWord32('button') + '|' +
        ciWord32('input') + ')' + SIMPLE32 +
        FORMACTION32 + SIMPLE32 + ')';
      const PREFIX32 =
        String.raw`(?:(?:(?:[a-zA-Z][-\w]*|\*)` +
        String.raw`(?:[.#][-\w]+|\[[^\]]*\])*` +
        String.raw`|[.#][-\w]+|\[[^\]]*\])` +
        String.raw`(?:\s*[>+~]\s*|\s+))*?`;
      const WRAPPER32 =
        String.raw`:(?:` + ciWord32('is') + '|' +
        ciWord32('where') + '|' +
        ciWord32('-webkit-any') + '|' +
        ciWord32('-moz-any') +
        String.raw`)\(\s*(?:` +
        '(?:' + PREFIX32 + ')?' + COMPOUND32 +
        String.raw`(?:\s*,\s*(?:` + PREFIX32 + ')?' +
        COMPOUND32 + String.raw`)*\s*\)` + SIMPLE32 +
        '|' +
        ciWord32('button') + String.raw`(?:\s*,\s*` +
        ciWord32('button') + String.raw`)*\s*\)` +
        SIMPLE32 + '(?:' + BUTTON_TYPE32 + '|' +
        NOTYPE32 + ')' + SIMPLE32 + '|' +
        ciWord32('input') + String.raw`(?:\s*,\s*` +
        ciWord32('input') + String.raw`)*\s*\)` +
        SIMPLE32 + INPUT_TYPE32 + SIMPLE32 + '|' +
        String.raw`(?:` + ciWord32('button') + '|' +
        ciWord32('input') + String.raw`)(?:\s*,\s*(?:` +
        ciWord32('button') + '|' + ciWord32('input') +
        String.raw`))+\s*\)` + SIMPLE32 +
        TYPE_VALUE32('(?:' + ciWord32('submit') +
          '|' + ciWord32('image') + ')') +
        SIMPLE32 + ')';
      const BRANCH32 =
        '(?:' + PREFIX32 + ')?(?:' + COMPOUND32 +
        '|' + WRAPPER32 + ')';
      const SELECTOR32 =
        BRANCH32 + String.raw`(?:\s*,\s*` + BRANCH32 +
        ')*';
      for (const m of text.matchAll(new RegExp(
          String.raw`(?:\bdocument\s*(?:\?\.)?\s*\.\s*|` +
          String.raw`(?<![\w$.]))(?:querySelector\s*` +
          String.raw`\(\s*['"\x60]` + SELECTOR32 +
          String.raw`['"\x60]\s*\)|querySelectorAll\s*` +
          String.raw`\(\s*['"\x60]` + SELECTOR32 +
          String.raw`['"\x60]\s*\)\s*\[\s*\d+\s*\])`,
          'g'))) {
        const receiver = receiverWordAt(m.index);
        if (receiver !== null && !['window',
            'globalThis', 'self'].includes(receiver)) {
          continue;
        }
        const member = memberCandidatesAt(
          afterReceiverWrap(m.index + m[0].length));
        if (!member ||
            !member.candidates.includes('click')) {
          continue;
        }
        const after = skipGapAt(member.end);
        if (text[after] === '(') {
          formNetwork = true;
          continue;
        }
        const bound = memberCandidatesAt(after);
        if (bound && bound.candidates.some((c) =>
              c === 'call' || c === 'apply' ||
              c === 'bind') &&
            text[skipGapAt(bound.end)] === '(') {
          formNetwork = true;
        }
      }
      // The literal-iterator spread, the
      // [Symbol.iterator]() and values().toArray()
      // extractions, and the valueOf/IIFE/WeakRef/
      // method-shorthand identity wrappers around a
      // root, on window/document/location/timer/
      // frames alike. A generic wrapped receiver
      // ([...new Set([obj])][0].open, (() => obj)(),
      // ({m(){return foo;}}).m()), an async identity,
      // an uncalled identity function and the
      // documented dataflow bound (alias through a
      // variable, Object.values, a callback
      // extraction) stay green.
      const MEMBER = (name) =>
        String.raw`(?:\?\.)?\s*(?:\.\s*${name}|\[\s*['"\x60]${name}['"\x60]\s*\])`;
      const FROM = String.raw`\bArray\s*(?:\.\s*from|\[\s*['"\x60]from['"\x60]\s*\])\s*\(`;
      const SET_OF = String.raw`new\s+Set\s*\(\s*\[\s*(` +
        ROOT + String.raw`)\s*\]\s*\)`;
      const MAP_OF = String.raw`new\s+Map\s*\(\s*\[\s*\[\s*0\s*,\s*(` +
        ROOT + String.raw`)\s*\]\s*\]\s*\)`;
      const MAP_KEY = String.raw`new\s+Map\s*\(\s*\[\s*\[\s*(` +
        ROOT + String.raw`)\s*,\s*0\s*\]\s*\]\s*\)`;
      const ITERATOR = String.raw`(?:\?\.)?\s*\[\s*Symbol\s*(?:\?\.)?\s*\.\s*iterator\s*\]\s*\(\s*\)`;
      const DROP_TAKE = String.raw`(?:` +
        MEMBER('drop') + String.raw`\s*\(\s*0\s*\)|` +
        MEMBER('take') + String.raw`\s*\(\s*[1-9]\d*\s*\))?`;
      const carriers = [
        String.raw`\[\s*\.\.\.\s*` + SET_OF +
          String.raw`\s*\]`,
        FROM + String.raw`\s*` + SET_OF +
          String.raw`\s*\)`,
        String.raw`\[\s*\.\.\.\s*\[\s*(` + ROOT +
          String.raw`)\s*\]` + MEMBER('values') +
          String.raw`\s*\(\s*\)\s*\]`,
        FROM + String.raw`\s*\[\s*(` + ROOT +
          String.raw`)\s*\]` + MEMBER('values') +
          String.raw`\s*\(\s*\)\s*\)`,
        String.raw`\[\s*\.\.\.\s*` + MAP_OF +
          MEMBER('values') + String.raw`\s*\(\s*\)\s*\]`,
        FROM + String.raw`\s*` + MAP_OF +
          MEMBER('values') + String.raw`\s*\(\s*\)\s*\)`,
        String.raw`\[\s*\.\.\.\s*` + SET_OF +
          MEMBER('values') + String.raw`\s*\(\s*\)\s*\]`,
        String.raw`\(\s*\{\s*\.\.\.\s*\[\s*(` + ROOT +
          String.raw`)\s*\]\s*\}\s*\)`,
        String.raw`\[\s*\.\.\.\s*new\s+Set\s*\(\s*\)` +
          MEMBER('add') + String.raw`\s*\(\s*(` + ROOT +
          String.raw`)\s*\)\s*\]`,
        FROM + String.raw`\s*\{\s*0\s*:\s*(` + ROOT +
          String.raw`)\s*,\s*length\s*:\s*1\s*\}\s*\)`,
        String.raw`\[\s*\.\.\.\s*\[\s*(` + ROOT +
          String.raw`)\s*\]` + MEMBER('concat') +
          String.raw`\s*\(\s*\)\s*\]`,
        String.raw`\bObject\s*(?:\.\s*fromEntries|\[\s*['"\x60]fromEntries['"\x60]\s*\])\s*\(\s*` +
          MAP_OF + String.raw`\s*\)`,
        String.raw`\[\s*\.\.\.\s*\[\s*(` + ROOT +
          String.raw`)\s*\]` + ITERATOR + String.raw`\s*\]`,
        FROM + String.raw`\s*\[\s*(` + ROOT +
          String.raw`)\s*\]` + ITERATOR +
          String.raw`\s*\)`,
        String.raw`\[\s*\.\.\.\s*` + SET_OF + ITERATOR +
          String.raw`\s*\]`,
        FROM + String.raw`\s*` + SET_OF + ITERATOR +
          String.raw`\s*\)`,
        String.raw`\[\s*(` + ROOT + String.raw`)\s*\]` +
          MEMBER('values') + String.raw`\s*\(\s*\)` +
          DROP_TAKE + MEMBER('toArray') +
          String.raw`\s*\(\s*\)`,
        SET_OF + MEMBER('values') +
          String.raw`\s*\(\s*\)` + DROP_TAKE +
          MEMBER('toArray') + String.raw`\s*\(\s*\)`,
        MAP_OF + MEMBER('values') +
          String.raw`\s*\(\s*\)` + DROP_TAKE +
          MEMBER('toArray') + String.raw`\s*\(\s*\)`,
        SET_OF + MEMBER('keys') +
          String.raw`\s*\(\s*\)` + DROP_TAKE +
          MEMBER('toArray') + String.raw`\s*\(\s*\)`,
        MAP_KEY + MEMBER('keys') +
          String.raw`\s*\(\s*\)` + DROP_TAKE +
          MEMBER('toArray') + String.raw`\s*\(\s*\)`,
        String.raw`\[\s*\.\.\.\s*\[\s*(` + ROOT +
          String.raw`)\s*\]` + MEMBER('values') +
          String.raw`\s*\(\s*\)` + DROP_TAKE +
          MEMBER('toArray') + String.raw`\s*\(\s*\)\s*\]`,
        FROM + String.raw`\s*\[\s*(` + ROOT +
          String.raw`)\s*\]` + MEMBER('values') +
          String.raw`\s*\(\s*\)` + DROP_TAKE +
          MEMBER('toArray') + String.raw`\s*\(\s*\)\s*\)`
      ];
      for (const pattern of carriers) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          const extracted = extractionEnd(
            m.index + m[0].length, 0, 1);
          if (extracted !== -1) {
            judgeUnwrapped(m[1], extracted);
          }
        }
      }
      const pairCarriers = [
        String.raw`\[\s*\.\.\.\s*\[\s*(` + ROOT +
          String.raw`)\s*\]` + MEMBER('entries') +
          String.raw`\s*\(\s*\)\s*\]`,
        String.raw`\[\s*(` + ROOT + String.raw`)\s*\]` +
          MEMBER('entries') + String.raw`\s*\(\s*\)` +
          DROP_TAKE + MEMBER('toArray') +
          String.raw`\s*\(\s*\)`,
        SET_OF + MEMBER('entries') +
          String.raw`\s*\(\s*\)` + DROP_TAKE +
          MEMBER('toArray') + String.raw`\s*\(\s*\)`,
        MAP_OF + MEMBER('entries') +
          String.raw`\s*\(\s*\)` + DROP_TAKE +
          MEMBER('toArray') + String.raw`\s*\(\s*\)`
      ];
      for (const pattern of pairCarriers) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          const pair = extractionEnd(
            m.index + m[0].length, 0, 1);
          if (pair === -1) continue;
          const extracted = extractionEnd(pair, 1, 2);
          if (extracted !== -1) {
            judgeUnwrapped(m[1], extracted);
          }
        }
      }
      // entries().next().value is the pair itself, so
      // the [1] extraction applies directly.
      for (const pattern of [
          MAP_OF + MEMBER('entries') +
            String.raw`\s*\(\s*\)` + MEMBER('next') +
            String.raw`\s*\(\s*\)` + MEMBER('value'),
          SET_OF + MEMBER('entries') +
            String.raw`\s*\(\s*\)` + MEMBER('next') +
            String.raw`\s*\(\s*\)` + MEMBER('value')]) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          const extracted = extractionEnd(
            m.index + m[0].length, 1, 2);
          if (extracted !== -1) {
            judgeUnwrapped(m[1], extracted);
          }
        }
      }
      const nextValueCarriers = [
        MAP_OF + MEMBER('values') +
          String.raw`\s*\(\s*\)` + DROP_TAKE +
          MEMBER('next') + String.raw`\s*\(\s*\)` +
          MEMBER('value'),
        MAP_KEY + MEMBER('keys') +
          String.raw`\s*\(\s*\)` + DROP_TAKE +
          MEMBER('next') + String.raw`\s*\(\s*\)` +
          MEMBER('value'),
        SET_OF + MEMBER('keys') +
          String.raw`\s*\(\s*\)` + DROP_TAKE +
          MEMBER('next') + String.raw`\s*\(\s*\)` +
          MEMBER('value'),
        String.raw`new\s+Set\s*\(\s*\)` + MEMBER('add') +
          String.raw`\s*\(\s*(` + ROOT + String.raw`)\s*\)` +
          MEMBER('values') + String.raw`\s*\(\s*\)` +
          MEMBER('next') + String.raw`\s*\(\s*\)` +
          MEMBER('value'),
        String.raw`\[\s*(` + ROOT + String.raw`)\s*\]` +
          ITERATOR + MEMBER('next') +
          String.raw`\s*\(\s*\)` + MEMBER('value'),
        SET_OF + ITERATOR + MEMBER('next') +
          String.raw`\s*\(\s*\)` + MEMBER('value'),
        String.raw`\[\s*(` + ROOT + String.raw`)\s*\]` +
          MEMBER('values') + String.raw`\s*\(\s*\)` +
          DROP_TAKE + MEMBER('next') +
          String.raw`\s*\(\s*\)` + MEMBER('value')
      ];
      for (const pattern of nextValueCarriers) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          judgeUnwrapped(m[1], m.index + m[0].length);
        }
      }
      const identityForms = [
        // [root, pattern] — group 1 is the root.
        String.raw`\b(` + ROOT + String.raw`)` +
          MEMBER('valueOf') + String.raw`\s*\(\s*\)`,
        String.raw`\[\s*(` + ROOT +
          String.raw`)\s*\]\s*\[\s*0\s*\]` +
          MEMBER('valueOf') + String.raw`\s*\(\s*\)`,
        String.raw`\(+\s*(` + ROOT + String.raw`)\s*\)+` +
          MEMBER('valueOf') + String.raw`\s*\(\s*\)`,
        String.raw`\bnew\s+(?:(?:window|globalThis|self)\s*(?:\?\.)?\s*\.\s*)?WeakRef\s*\(\s*(` +
          ROOT + String.raw`)\s*\)` + MEMBER('deref') +
          String.raw`\s*\(\s*\)`,
        String.raw`\(\s*\(\s*\)\s*=>\s*(` + ROOT +
          String.raw`)\s*\)\s*\(\s*\)`,
        String.raw`\(\s*\(\s*\)\s*=>\s*\{\s*return\s+(` +
          ROOT + String.raw`)\s*;\s*\}\s*\)\s*\(\s*\)`,
        String.raw`\(\s*function\s*\(\s*\)\s*\{\s*return\s+(` +
          ROOT + String.raw`)\s*;\s*\}\s*\)\s*\(\s*\)`,
        String.raw`!\s*function\s*\(\s*\)\s*\{\s*return\s+(` +
          ROOT + String.raw`)\s*;\s*\}\s*\(\s*\)`,
        String.raw`\(\s*\(\s*\)\s*=>\s*(` + ROOT +
          String.raw`)\s*\)` + MEMBER('call') +
          String.raw`\s*\(\s*null\s*\)`,
        String.raw`\(\s*\(\s*\)\s*=>\s*(` + ROOT +
          String.raw`)\s*\)` + MEMBER('bind') +
          String.raw`\s*\(\s*null\s*\)\s*\(\s*\)`,
        String.raw`\[\s*\(\s*\)\s*=>\s*(` + ROOT +
          String.raw`)\s*\]\s*\[\s*0\s*\]\s*\(\s*\)`,
        String.raw`\(\s*function\s*\*\s*\(\s*\)\s*\{\s*yield\s+(` +
          ROOT + String.raw`)\s*;\s*\}\s*\)\s*\(\s*\)` +
          MEMBER('next') + String.raw`\s*\(\s*\)` +
          MEMBER('value'),
        String.raw`\(\s*function\s*\*\s*\(\s*\)\s*\{\s*yield\s*\*\s*\[\s*(` +
          ROOT + String.raw`)\s*\]\s*;\s*\}\s*\)\s*\(\s*\)` +
          MEMBER('next') + String.raw`\s*\(\s*\)` +
          MEMBER('value')
      ];
      for (const pattern of identityForms) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          judgeUnwrapped(m[1], m.index + m[0].length);
        }
      }
      // Identity forms whose root is group 2 (a method
      // name or parameter captures group 1 first):
      // ((a) => a)(window), ({m: () => window}).m(),
      // ({m(){return window;}}).m() and its getter/
      // function sisters, window.valueOf.call(document).
      const identityForms2 = [
        String.raw`\(\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*=>\s*\1\s*\)\s*\(\s*(` +
          ROOT + String.raw`)\s*\)`,
        String.raw`\(\s*([A-Za-z_$][\w$]*)\s*=>\s*\1\s*\)\s*\(\s*(` +
          ROOT + String.raw`)\s*\)`,
        String.raw`\(\s*\{\s*([A-Za-z_$][\w$]*)\s*:\s*\(\s*\)\s*=>\s*(` +
          ROOT + String.raw`)\s*\}\s*\)\s*(?:\?\.)?\s*\.\s*\1\s*\(\s*\)`,
        String.raw`\(\s*\{\s*([A-Za-z_$][\w$]*)\s*:\s*function\s*\(\s*\)\s*\{\s*return\s+(` +
          ROOT + String.raw`)\s*;\s*\}\s*\}\s*\)\s*(?:\?\.)?\s*\.\s*\1\s*\(\s*\)`,
        String.raw`\(\s*\{\s*([A-Za-z_$][\w$]*)\s*\(\s*\)\s*\{\s*return\s+(` +
          ROOT + String.raw`)\s*;\s*\}\s*\}\s*\)\s*(?:\?\.)?\s*\.\s*\1\s*\(\s*\)`,
        String.raw`\(\s*\{\s*get\s+([A-Za-z_$][\w$]*)\s*\(\s*\)\s*\{\s*return\s+(` +
          ROOT + String.raw`)\s*;?\s*\}\s*\}\s*\)\s*(?:\?\.)?\s*\.\s*\1\b`,
        String.raw`new\s*\(\s*class\s*\{\s*([A-Za-z_$][\w$]*)\s*\(\s*\)\s*\{\s*return\s+(` +
          ROOT + String.raw`)\s*;\s*\}\s*\}\s*\)\s*\(\s*\)\s*(?:\?\.)?\s*\.\s*\1\s*\(\s*\)`,
        String.raw`\b(` + ROOT + String.raw`)` +
          MEMBER('valueOf') + MEMBER('call') +
          String.raw`\s*\(\s*(` + ROOT +
          String.raw`)\s*(?:,[^()]*)?\)`
      ];
      for (const pattern of identityForms2) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          judgeUnwrapped(m[2], m.index + m[0].length);
        }
      }
      // Class method shorthand, instance and static:
      // class C{ m(){return window;} } new C().m(),
      // class C{ static m(){return window;} } C.m().
      for (const m of text.matchAll(new RegExp(
          String.raw`\bclass\s+([A-Za-z_$][\w$]*)\s*\{\s*(?:static\s+)?([A-Za-z_$][\w$]*)\s*\(\s*\)\s*\{\s*return\s+(` +
          ROOT + String.raw`)\s*;\s*\}\s*\}\s*(?:new\s+\1\s*\(\s*\)|\1)\s*(?:\?\.)?\s*\.\s*\2\s*\(\s*\)`,
          'g'))) {
        if (!prevCharOk(m.index, false)) continue;
        judgeUnwrapped(m[3], m.index + m[0].length);
      }
      // Round-29 riding mirror: the literal-identity
      // sisters the twin lagged — class-field
      // arrow/function identity (instance and static,
      // named and anonymous class), a quoted/computed
      // class method, bind/call/apply on a literal
      // method, a private method/field behind a
      // public wrapper, literal class inheritance, a
      // literal prototype (Object.create/
      // setPrototypeOf/C.prototype.m=), an awaited
      // async identity and Array.fromAsync, and
      // Iterator.from([window]) in its next().value/
      // toArray()/spread/Array.from/for-of forms —
      // on window/document/location/timer/frames
      // alike, with the getter/generator/direct-field
      // sisters offline already judged. A generic
      // wrapped receiver (class C{ m=()=>foo; }
      // new C().m().ok(1), Iterator.from([foo])…), an
      // unawaited async identity (a Promise; the
      // await-without-parens spelling throws on the
      // member and stays green too), a non-identity
      // selection (Iterator.from([window]).drop(1)…)
      // and the documented dataflow bound (alias
      // through a variable, Object.values, a callback
      // extraction, a class bound through a variable)
      // stay green.
      const ID_NAME = String.raw`[A-Za-z_$][\w$]*`;
      const ID_ROOT = String.raw`(?<root>${ROOT})`;
      const identityForms29 = [];
      const FIELD_BODIES = [
        String.raw`\(\s*\)\s*=>\s*${ID_ROOT}`,
        String.raw`\(\s*\)\s*=>\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}`,
        String.raw`function\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}`
      ];
      for (const body of FIELD_BODIES) {
        identityForms29.push(
          // Class-field arrow/function, instance and
          // static, named and anonymous class.
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`(?<meth>${ID_NAME})\s*=\s*${body}` +
            String.raw`\s*;?\s*\}\s*new\s+\k<cls>\s*` +
            String.raw`\(\s*\)\s*(?:\?\.)?\s*\.\s*` +
            String.raw`\k<meth>\s*\(\s*\)`,
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`static\s+(?<meth>${ID_NAME})\s*=\s*` +
            String.raw`${body}\s*;?\s*\}\s*\k<cls>\s*` +
            String.raw`(?:\?\.)?\s*\.\s*\k<meth>\s*\(\s*\)`,
          String.raw`new\s*\(\s*class\s*\{\s*` +
            String.raw`(?<meth>${ID_NAME})\s*=\s*${body}` +
            String.raw`\s*;?\s*\}\s*\)\s*\(\s*\)\s*` +
            String.raw`(?:\?\.)?\s*\.\s*\k<meth>\s*\(\s*\)`,
          String.raw`\(\s*class\s*\{\s*static\s+` +
            String.raw`(?<meth>${ID_NAME})\s*=\s*${body}` +
            String.raw`\s*;?\s*\}\s*\)\s*(?:\?\.)?\s*` +
            String.raw`\.\s*\k<meth>\s*\(\s*\)`);
      }
      identityForms29.push(
        // Direct class field (instance/static/
        // anonymous) and a quoted field name.
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`(?<meth>${ID_NAME})\s*=\s*${ID_ROOT}` +
          String.raw`\s*;?\s*\}\s*new\s+\k<cls>\s*` +
          String.raw`\(\s*\)\s*(?:\?\.)?\s*\.\s*\k<meth>\b`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s+(?<meth>${ID_NAME})\s*=\s*` +
          String.raw`${ID_ROOT}\s*;?\s*\}\s*\k<cls>\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<meth>\b`,
        String.raw`new\s*\(\s*class\s*\{\s*` +
          String.raw`(?<meth>${ID_NAME})\s*=\s*${ID_ROOT}` +
          String.raw`\s*;?\s*\}\s*\)\s*\(\s*\)\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<meth>\b`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`['"\x60](?<meth>${ID_NAME})['"\x60]` +
          String.raw`\s*=\s*\(\s*\)\s*=>\s*${ID_ROOT}` +
          String.raw`\s*;?\s*\}\s*new\s+\k<cls>\s*` +
          String.raw`\(\s*\)\s*(?:\?\.)?\s*\.\s*` +
          String.raw`\k<meth>\s*\(\s*\)`,
        // Quoted/computed class method, instance and
        // static, anonymous class and object sisters.
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`['"\x60](?<meth>${ID_NAME})['"\x60]` +
          String.raw`\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}\s*\}\s*new\s+` +
          String.raw`\k<cls>\s*\(\s*\)\s*(?:\?\.)?\s*` +
          String.raw`\.\s*\k<meth>\s*\(\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s+['"\x60](?<meth>${ID_NAME})` +
          String.raw`['"\x60]\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}\s*\}\s*\k<cls>` +
          String.raw`\s*(?:\?\.)?\s*\.\s*\k<meth>\s*\(\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`\[\s*['"\x60](?<meth>${ID_NAME})` +
          String.raw`['"\x60]\s*\]\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+${ID_ROOT}\s*;\s*\}\s*\}\s*` +
          String.raw`new\s+\k<cls>\s*\(\s*\)\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<meth>\s*\(\s*\)`,
        String.raw`new\s*\(\s*class\s*\{\s*` +
          String.raw`['"\x60](?<meth>${ID_NAME})['"\x60]` +
          String.raw`\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}\s*\}\s*\)\s*` +
          String.raw`\(\s*\)\s*(?:\?\.)?\s*\.\s*` +
          String.raw`\k<meth>\s*\(\s*\)`,
        String.raw`\(\s*\{\s*['"\x60](?<meth>${ID_NAME})` +
          String.raw`['"\x60]\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}\s*\}\s*\)\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<meth>\s*\(\s*\)`,
        // Class getter (plain/quoted, instance/static)
        // and generator method (class/object) sisters.
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`get\s+(?<meth>${ID_NAME})\s*\(\s*\)` +
          String.raw`\s*\{\s*return\s+${ID_ROOT}\s*;\s*\}` +
          String.raw`\s*\}\s*new\s+\k<cls>\s*\(\s*\)\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<meth>\b`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s+get\s+(?<meth>${ID_NAME})` +
          String.raw`\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}\s*\}\s*\k<cls>` +
          String.raw`\s*(?:\?\.)?\s*\.\s*\k<meth>\b`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`\*\s*(?<meth>${ID_NAME})\s*\(\s*\)` +
          String.raw`\s*\{\s*yield\s+${ID_ROOT}\s*;\s*\}` +
          String.raw`\s*\}\s*new\s+\k<cls>\s*\(\s*\)\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<meth>\s*\(\s*\)` +
          MEMBER('next') + String.raw`\s*\(\s*\)` +
          MEMBER('value'),
        String.raw`\(\s*\{\s*\*\s*(?<meth>${ID_NAME})` +
          String.raw`\s*\(\s*\)\s*\{\s*yield\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}\s*\}\s*\)\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<meth>\s*\(\s*\)` +
          MEMBER('next') + String.raw`\s*\(\s*\)` +
          MEMBER('value'));
      // Bind/call/apply on a literal method: object
      // method/arrow/function property and class
      // method (instance/static) alike.
      const BIND_SUFFIXES = [
        String.raw`(?:\?\.)?\s*(?:\.\s*bind|` +
          String.raw`\[\s*['"\x60]bind['"\x60]\s*\])` +
          String.raw`\s*\([^()]*\)\s*\(\s*\)`,
        String.raw`(?:\?\.)?\s*(?:\.\s*(?:call|apply)|` +
          String.raw`\[\s*['"\x60](?:call|apply)` +
          String.raw`['"\x60]\s*\])\s*\([^()]*\)`
      ];
      for (const suffix of BIND_SUFFIXES) {
        identityForms29.push(
          String.raw`\(\s*\{\s*(?<meth>${ID_NAME})\s*` +
            String.raw`\(\s*\)\s*\{\s*return\s+` +
            String.raw`${ID_ROOT}\s*;\s*\}\s*\}\s*\)\s*` +
            String.raw`(?:\?\.)?\s*\.\s*\k<meth>${suffix}`,
          String.raw`\(\s*\{\s*(?<meth>${ID_NAME})\s*:\s*` +
            String.raw`\(\s*\)\s*=>\s*${ID_ROOT}\s*\}\s*\)` +
            String.raw`\s*(?:\?\.)?\s*\.\s*\k<meth>${suffix}`,
          String.raw`\(\s*\{\s*(?<meth>${ID_NAME})\s*:\s*` +
            String.raw`function\s*\(\s*\)\s*\{\s*return\s+` +
            String.raw`${ID_ROOT}\s*;\s*\}\s*\}\s*\)\s*` +
            String.raw`(?:\?\.)?\s*\.\s*\k<meth>${suffix}`,
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*` +
            String.raw`\{\s*return\s+${ID_ROOT}\s*;\s*\}` +
            String.raw`\s*\}\s*new\s+\k<cls>\s*\(\s*\)\s*` +
            String.raw`(?:\?\.)?\s*\.\s*\k<meth>${suffix}`,
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`static\s+(?<meth>${ID_NAME})\s*` +
            String.raw`\(\s*\)\s*\{\s*return\s+` +
            String.raw`${ID_ROOT}\s*;\s*\}\s*\}\s*\k<cls>` +
            String.raw`\s*(?:\?\.)?\s*\.\s*\k<meth>${suffix}`);
      }
      identityForms29.push(
        // Private method/field behind a public wrapper
        // (either member order, static sister).
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`#(?<priv>${ID_NAME})\s*\(\s*\)\s*` +
          String.raw`\{\s*return\s+${ID_ROOT}\s*;\s*\}\s*` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+this\s*\.\s*#\k<priv>\s*` +
          String.raw`\(\s*\)\s*;\s*\}\s*\}\s*new\s+` +
          String.raw`\k<cls>\s*\(\s*\)\s*(?:\?\.)?\s*` +
          String.raw`\.\s*\k<meth>\s*\(\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+this\s*\.\s*#(?<priv>` +
          String.raw`${ID_NAME})\s*\(\s*\)\s*;\s*\}\s*` +
          String.raw`#\k<priv>\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}\s*\}\s*new\s+` +
          String.raw`\k<cls>\s*\(\s*\)\s*(?:\?\.)?\s*` +
          String.raw`\.\s*\k<meth>\s*\(\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s+#(?<priv>${ID_NAME})\s*` +
          String.raw`\(\s*\)\s*\{\s*return\s+${ID_ROOT}` +
          String.raw`\s*;\s*\}\s*static\s+` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+this\s*\.\s*#\k<priv>\s*` +
          String.raw`\(\s*\)\s*;\s*\}\s*\}\s*\k<cls>\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<meth>\s*\(\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`#(?<priv>${ID_NAME})\s*=\s*` +
          String.raw`${ID_ROOT}\s*;?\s*` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+this\s*\.\s*#\k<priv>\s*` +
          String.raw`;\s*\}\s*\}\s*new\s+\k<cls>\s*` +
          String.raw`\(\s*\)\s*(?:\?\.)?\s*\.\s*` +
          String.raw`\k<meth>\s*\(\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`#(?<priv>${ID_NAME})\s*=\s*\(\s*\)` +
          String.raw`\s*=>\s*${ID_ROOT}\s*;?\s*` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+this\s*\.\s*#\k<priv>\s*` +
          String.raw`\(\s*\)\s*;\s*\}\s*\}\s*new\s+` +
          String.raw`\k<cls>\s*\(\s*\)\s*(?:\?\.)?\s*` +
          String.raw`\.\s*\k<meth>\s*\(\s*\)`,
        // Literal class inheritance: the base class is
        // written in place (parenthesised or not),
        // instance/static/field/quoted base member.
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s+extends` +
          String.raw`\s+\(?\s*class\s*\{\s*` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+${ID_ROOT}\s*;\s*\}\s*\}\s*` +
          String.raw`\)?\s*\{\s*\}\s*new\s+\k<cls>\s*` +
          String.raw`\(\s*\)\s*(?:\?\.)?\s*\.\s*` +
          String.raw`\k<meth>\s*\(\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s+extends` +
          String.raw`\s+\(?\s*class\s*\{\s*static\s+` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+${ID_ROOT}\s*;\s*\}\s*\}\s*` +
          String.raw`\)?\s*\{\s*\}\s*\k<cls>\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<meth>\s*\(\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s+extends` +
          String.raw`\s+\(?\s*class\s*\{\s*` +
          String.raw`(?<meth>${ID_NAME})\s*=\s*\(\s*\)\s*` +
          String.raw`=>\s*${ID_ROOT}\s*;?\s*\}\s*\)?\s*` +
          String.raw`\{\s*\}\s*new\s+\k<cls>\s*\(\s*\)\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<meth>\s*\(\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s+extends` +
          String.raw`\s+\(?\s*class\s*\{\s*` +
          String.raw`['"\x60](?<meth>${ID_NAME})['"\x60]` +
          String.raw`\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}\s*\}\s*\)?\s*` +
          String.raw`\{\s*\}\s*new\s+\k<cls>\s*\(\s*\)\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<meth>\s*\(\s*\)`);
      // Literal prototype: Object.create/
      // setPrototypeOf over a literal member object,
      // and C.prototype.m= with an immediate use.
      const PROTO_MEMBERS = [
        [String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*` +
          String.raw`\{\s*return\s+${ID_ROOT}\s*;\s*\}`,
         String.raw`\s*\(\s*\)`],
        [String.raw`['"\x60](?<meth>${ID_NAME})['"\x60]` +
          String.raw`\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}`,
         String.raw`\s*\(\s*\)`],
        [String.raw`(?<meth>${ID_NAME})\s*:\s*\(\s*\)` +
          String.raw`\s*=>\s*${ID_ROOT}`,
         String.raw`\s*\(\s*\)`],
        [String.raw`(?<meth>${ID_NAME})\s*:\s*function` +
          String.raw`\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}`,
         String.raw`\s*\(\s*\)`],
        [String.raw`get\s+(?<meth>${ID_NAME})\s*\(\s*\)` +
          String.raw`\s*\{\s*return\s+${ID_ROOT}\s*;\s*\}`,
         String.raw`\b`],
        [String.raw`(?<meth>${ID_NAME})\s*:\s*${ID_ROOT}`,
         String.raw`\b`]
      ];
      for (const [member, callSuffix] of PROTO_MEMBERS) {
        identityForms29.push(
          String.raw`\bObject\s*(?:\.\s*create|` +
            String.raw`\[\s*['"\x60]create['"\x60]\s*\])` +
            String.raw`\s*\(\s*\{\s*${member}\s*\}\s*\)` +
            String.raw`\s*(?:\?\.)?\s*\.\s*\k<meth>` +
            callSuffix,
          String.raw`\bObject\s*(?:\.\s*setPrototypeOf|` +
            String.raw`\[\s*['"\x60]setPrototypeOf` +
            String.raw`['"\x60]\s*\])\s*\(\s*` +
            String.raw`(?:\{\s*\}|\[\s*\])\s*,\s*\{\s*` +
            String.raw`${member}\s*\}\s*\)\s*` +
            String.raw`(?:\?\.)?\s*\.\s*\k<meth>` +
            callSuffix);
      }
      for (const body of FIELD_BODIES) {
        identityForms29.push(
          String.raw`\b(?<cls>${ID_NAME})\s*\.\s*prototype` +
            String.raw`\s*\.\s*(?<meth>${ID_NAME})\s*=\s*` +
            String.raw`${body}\s*;\s*new\s+\k<cls>\s*` +
            String.raw`\(\s*\)\s*(?:\?\.)?\s*\.\s*` +
            String.raw`\k<meth>\s*\(\s*\)`,
          String.raw`\b(?<cls>${ID_NAME})\s*\.\s*prototype` +
            String.raw`\s*\[\s*['"\x60](?<meth>${ID_NAME})` +
            String.raw`['"\x60]\s*\]\s*=\s*${body}\s*;\s*` +
            String.raw`new\s+\k<cls>\s*\(\s*\)\s*` +
            String.raw`(?:\?\.)?\s*\.\s*\k<meth>\s*\(\s*\)`);
      }
      identityForms29.push(
        String.raw`\b(?<cls>${ID_NAME})\s*\.\s*prototype` +
          String.raw`\s*\.\s*(?<meth>${ID_NAME})\s*=\s*` +
          String.raw`${ID_ROOT}\s*;\s*new\s+\k<cls>\s*` +
          String.raw`\(\s*\)\s*(?:\?\.)?\s*\.\s*\k<meth>\b`,
        // Awaited async identity: the await is
        // parenthesised, so the member after it is the
        // resolved root (object/class async method,
        // async arrow/function property, async field,
        // Promise.resolve sister).
        String.raw`\(\s*await\s+\(\s*\{\s*async\s+` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+${ID_ROOT}\s*;\s*\}\s*\}\s*\)` +
          String.raw`\s*(?:\?\.)?\s*\.\s*\k<meth>\s*` +
          String.raw`\(\s*\)\s*\)`,
        String.raw`\(\s*await\s+\(\s*\{\s*` +
          String.raw`(?<meth>${ID_NAME})\s*:\s*async\s*` +
          String.raw`\(\s*\)\s*=>\s*${ID_ROOT}\s*\}\s*\)` +
          String.raw`\s*(?:\?\.)?\s*\.\s*\k<meth>\s*` +
          String.raw`\(\s*\)\s*\)`,
        String.raw`\(\s*await\s+\(\s*async\s*\(\s*\)\s*` +
          String.raw`=>\s*${ID_ROOT}\s*\)\s*\(\s*\)\s*\)`,
        String.raw`\(\s*await\s+\(\s*async\s+function` +
          String.raw`\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}\s*\)\s*\(\s*\)\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`async\s+(?<meth>${ID_NAME})\s*\(\s*\)` +
          String.raw`\s*\{\s*return\s+${ID_ROOT}\s*;\s*\}` +
          String.raw`\s*\}\s*(?:\(\s*async\s*\(\s*\)\s*=>\s*` +
          String.raw`\{\s*)?\(\s*await\s+new\s+\k<cls>` +
          String.raw`\s*\(\s*\)\s*(?:\?\.)?\s*\.\s*` +
          String.raw`\k<meth>\s*\(\s*\)\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s+async\s+(?<meth>${ID_NAME})` +
          String.raw`\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}\s*\}\s*` +
          String.raw`(?:\(\s*async\s*\(\s*\)\s*=>\s*` +
          String.raw`\{\s*)?\(\s*await` +
          String.raw`\s+\k<cls>\s*(?:\?\.)?\s*\.\s*` +
          String.raw`\k<meth>\s*\(\s*\)\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`(?<meth>${ID_NAME})\s*=\s*async\s*` +
          String.raw`\(\s*\)\s*=>\s*${ID_ROOT}\s*;?\s*\}` +
          String.raw`\s*(?:\(\s*async\s*\(\s*\)\s*=>\s*` +
          String.raw`\{\s*)?\(\s*await\s+new\s+\k<cls>\s*` +
          String.raw`\(\s*\)\s*(?:\?\.)?\s*\.\s*` +
          String.raw`\k<meth>\s*\(\s*\)\s*\)`,
        String.raw`\(\s*await\s+Promise\s*(?:\.\s*resolve|` +
          String.raw`\[\s*['"\x60]resolve['"\x60]\s*\])` +
          String.raw`\s*\(\s*${ID_ROOT}\s*\)\s*\)`);
      for (const pattern of identityForms29) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          judgeUnwrapped(m.groups.root,
            m.index + m[0].length);
        }
      }
      // Iterator.from([root]) and awaited
      // Array.fromAsync([root]) carriers, extracted
      // like the literal-iterator carriers above.
      const ITER_FROM = (arg) =>
        String.raw`(?:\b(?:window|globalThis|self)\s*` +
        String.raw`(?:\?\.)?\s*\.\s*)?\bIterator\s*` +
        String.raw`(?:\.\s*from|` +
        String.raw`\[\s*['"\x60]from['"\x60]\s*\])` +
        String.raw`\s*\(\s*${arg}\s*\)`;
      for (const arg of [
          String.raw`\[\s*${ID_ROOT}\s*\]`,
          String.raw`new\s+Set\s*\(\s*\[\s*${ID_ROOT}` +
            String.raw`\s*\]\s*\)`]) {
        const iterFrom = ITER_FROM(arg);
        for (const m of text.matchAll(new RegExp(
            iterFrom + DROP_TAKE + MEMBER('next') +
            String.raw`\s*\(\s*\)` + MEMBER('value'),
            'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          judgeUnwrapped(m.groups.root,
            m.index + m[0].length);
        }
        for (const pattern of [
            iterFrom + DROP_TAKE + MEMBER('toArray') +
              String.raw`\s*\(\s*\)`,
            String.raw`\[\s*\.\.\.\s*${iterFrom}\s*\]`,
            FROM + String.raw`\s*${iterFrom}\s*\)`]) {
          for (const m of text.matchAll(
              new RegExp(pattern, 'g'))) {
            if (!prevCharOk(m.index, false)) continue;
            const extracted = extractionEnd(
              m.index + m[0].length, 0, 1);
            if (extracted !== -1) {
              judgeUnwrapped(m.groups.root, extracted);
            }
          }
        }
        for (const m of text.matchAll(new RegExp(
            String.raw`\bfor\s*\(\s*(?:const|let|var)\s+` +
            String.raw`(?<var>${ID_NAME})\s+of\s+` +
            String.raw`${iterFrom}\s*\)\s*\{?\s*\k<var>\b`,
            'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          judgeUnwrapped(m.groups.root,
            m.index + m[0].length);
        }
      }
      for (const arg of [
          String.raw`\[\s*${ID_ROOT}\s*\]`,
          String.raw`new\s+Set\s*\(\s*\[\s*${ID_ROOT}` +
            String.raw`\s*\]\s*\)`]) {
        for (const m of text.matchAll(new RegExp(
            String.raw`\(\s*await\s+Array\s*` +
            String.raw`(?:\.\s*fromAsync|` +
            String.raw`\[\s*['"\x60]fromAsync['"\x60]` +
            String.raw`\s*\])\s*\(\s*${arg}\s*\)\s*\)`,
            'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          const extracted = extractionEnd(
            m.index + m[0].length, 0, 1);
          if (extracted !== -1) {
            judgeUnwrapped(m.groups.root, extracted);
          }
        }
      }
      // Round-30 riding mirror: the literal-identity
      // sisters the twin lagged — a static block
      // assigning the identity (C.m=/this.m=/
      // C.prototype.m=, arrow/function/direct), a
      // constructor assigning this.m= an arrow or
      // returning a literal object, super.m() through
      // a wrapper over a literal base, a literal
      // __proto__ method, an Object.create descriptor
      // with an arrow value (and its defineProperty/
      // defineProperties sisters), defineProperty/
      // assign on the prototype, a
      // function-constructor (this.m= and the
      // C.prototype= reassignment; C.prototype.m=
      // was already judged in round 29),
      // setPrototypeOf on an instance,
      // Object.create((class{…}).prototype),
      // getPrototypeOf(new C()), awaited
      // Promise.all/race/any on a literal,
      // Reflect.apply on a literal method and bind
      // twice — on window/document/location/
      // setTimeout/frames alike. A generic wrapped
      // receiver (every foo counterpart), an
      // unawaited Promise.all/race/any (a Promise;
      // the member after an unparenthesised await
      // binds to the promise and stays green too), a
      // non-identity selection
      // (Promise.all([window, foo])[0] is not spelled
      // here) and the documented dataflow bound
      // (alias through a variable, Object.values, a
      // callback extraction, a class bound through a
      // variable, an identity use separated from its
      // literal definition) stay green: every pattern
      // requires the immediate use.
      const OBJ_MEMBER = (name) =>
        String.raw`\bObject\s*(?:\.\s*${name}|` +
        String.raw`\[\s*['"\x60]${name}['"\x60]\s*\])\s*\(`;
      const USE_METH =
        String.raw`\s*(?:\?\.)?\s*\.\s*\k<meth>`;
      const CALL_SUFFIX = String.raw`\s*\(\s*\)`;
      // Class members carrying the identity, with
      // whether the use calls them: method, quoted
      // method, field arrow/function, getter and
      // direct field.
      const CLASS_MEMBERS30 = [
        [String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*` +
          String.raw`\{\s*return\s+${ID_ROOT}\s*;\s*\}`,
         true],
        [String.raw`['"\x60](?<meth>${ID_NAME})['"\x60]` +
          String.raw`\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}`, true],
        [String.raw`(?<meth>${ID_NAME})\s*=\s*\(\s*\)` +
          String.raw`\s*=>\s*${ID_ROOT}\s*;?`, true],
        [String.raw`(?<meth>${ID_NAME})\s*=\s*function` +
          String.raw`\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}\s*;?`, true],
        [String.raw`get\s+(?<meth>${ID_NAME})\s*\(\s*\)` +
          String.raw`\s*\{\s*return\s+${ID_ROOT}\s*;\s*\}`,
         false],
        [String.raw`(?<meth>${ID_NAME})\s*=\s*${ID_ROOT}` +
          String.raw`\s*;?`, false]
      ];
      const identityForms30 = [];
      for (const body of FIELD_BODIES) {
        identityForms30.push(
          // Static block assigning the identity:
          // C.m=/this.m= used on the class,
          // C.prototype.m= used on an instance, and
          // the anonymous-class this.m= sister.
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`static\s*\{\s*\k<cls>\s*\.\s*` +
            String.raw`(?<meth>${ID_NAME})\s*=\s*${body}` +
            String.raw`\s*;?\s*\}\s*\}\s*\k<cls>${USE_METH}` +
            CALL_SUFFIX,
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`static\s*\{\s*this\s*\.\s*` +
            String.raw`(?<meth>${ID_NAME})\s*=\s*${body}` +
            String.raw`\s*;?\s*\}\s*\}\s*\k<cls>${USE_METH}` +
            CALL_SUFFIX,
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`static\s*\{\s*\k<cls>\s*\.\s*` +
            String.raw`prototype\s*\.\s*` +
            String.raw`(?<meth>${ID_NAME})\s*=\s*${body}` +
            String.raw`\s*;?\s*\}\s*\}\s*new\s+\k<cls>` +
            String.raw`\s*\(\s*\)${USE_METH}${CALL_SUFFIX}`,
          String.raw`\(\s*class\s*\{\s*static\s*\{\s*` +
            String.raw`this\s*\.\s*(?<meth>${ID_NAME})\s*` +
            String.raw`=\s*${body}\s*;?\s*\}\s*\}\s*\)` +
            String.raw`${USE_METH}${CALL_SUFFIX}`,
          // Constructor assigning this.m= an arrow/
          // function, named and anonymous class, and
          // the function-constructor sister.
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`constructor\s*\(\s*\)\s*\{\s*this` +
            String.raw`\s*\.\s*(?<meth>${ID_NAME})\s*=\s*` +
            String.raw`${body}\s*;?\s*\}\s*\}\s*new\s+` +
            String.raw`\k<cls>\s*\(\s*\)${USE_METH}` +
            CALL_SUFFIX,
          String.raw`new\s*\(\s*class\s*\{\s*constructor` +
            String.raw`\s*\(\s*\)\s*\{\s*this\s*\.\s*` +
            String.raw`(?<meth>${ID_NAME})\s*=\s*${body}` +
            String.raw`\s*;?\s*\}\s*\}\s*\)\s*\(\s*\)` +
            String.raw`${USE_METH}${CALL_SUFFIX}`,
          String.raw`\bfunction\s+(?<cls>${ID_NAME})\s*` +
            String.raw`\(\s*\)\s*\{\s*this\s*\.\s*` +
            String.raw`(?<meth>${ID_NAME})\s*=\s*${body}` +
            String.raw`\s*;?\s*\}\s*new\s+\k<cls>\s*` +
            String.raw`\(\s*\)${USE_METH}${CALL_SUFFIX}`,
          // Constructor returning a literal object
          // whose member is the identity function.
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`constructor\s*\(\s*\)\s*\{\s*return` +
            String.raw`\s*\{\s*(?<meth>${ID_NAME})\s*:\s*` +
            String.raw`${body}\s*\}\s*;?\s*\}\s*\}\s*new\s+` +
            String.raw`\k<cls>\s*\(\s*\)${USE_METH}` +
            CALL_SUFFIX,
          // Descriptor with an arrow/function value:
          // Object.create over a literal base, and
          // defineProperty on a literal object, on the
          // prototype and on the class itself, plus
          // defineProperties on the prototype.
          OBJ_MEMBER('create') +
            String.raw`\s*(?:Object\s*\.\s*prototype|` +
            String.raw`null|\{\s*\})\s*,\s*\{\s*` +
            String.raw`(?<meth>${ID_NAME})\s*:\s*\{\s*` +
            String.raw`value\s*:\s*${body}\s*\}\s*\}\s*\)` +
            String.raw`${USE_METH}${CALL_SUFFIX}`,
          OBJ_MEMBER('defineProperty') +
            String.raw`\s*\{\s*\}\s*,\s*['"\x60]` +
            String.raw`(?<meth>${ID_NAME})['"\x60]\s*,\s*` +
            String.raw`\{\s*value\s*:\s*${body}\s*\}\s*\)` +
            String.raw`${USE_METH}${CALL_SUFFIX}`,
          OBJ_MEMBER('defineProperty') +
            String.raw`\s*(?<cls>${ID_NAME})\s*\.\s*` +
            String.raw`prototype\s*,\s*['"\x60]` +
            String.raw`(?<meth>${ID_NAME})['"\x60]\s*,\s*` +
            String.raw`\{\s*value\s*:\s*${body}\s*\}\s*\)` +
            String.raw`\s*;?\s*new\s+\k<cls>\s*\(\s*\)` +
            String.raw`${USE_METH}${CALL_SUFFIX}`,
          OBJ_MEMBER('defineProperty') +
            String.raw`\s*(?<cls>${ID_NAME})\s*,\s*` +
            String.raw`['"\x60](?<meth>${ID_NAME})` +
            String.raw`['"\x60]\s*,\s*\{\s*value\s*:\s*` +
            String.raw`${body}\s*\}\s*\)\s*;?\s*\k<cls>` +
            String.raw`${USE_METH}${CALL_SUFFIX}`,
          OBJ_MEMBER('defineProperties') +
            String.raw`\s*(?<cls>${ID_NAME})\s*\.\s*` +
            String.raw`prototype\s*,\s*\{\s*` +
            String.raw`(?<meth>${ID_NAME})\s*:\s*\{\s*` +
            String.raw`value\s*:\s*${body}\s*\}\s*\}\s*\)` +
            String.raw`\s*;?\s*new\s+\k<cls>\s*\(\s*\)` +
            String.raw`${USE_METH}${CALL_SUFFIX}`);
      }
      identityForms30.push(
        // Static-block/constructor direct-value
        // sisters: the member is the root itself.
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s*\{\s*(?:\k<cls>|this)\s*\.\s*` +
          String.raw`(?<meth>${ID_NAME})\s*=\s*${ID_ROOT}` +
          String.raw`\s*;?\s*\}\s*\}\s*\k<cls>${USE_METH}\b`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s*\{\s*\k<cls>\s*\.\s*prototype` +
          String.raw`\s*\.\s*(?<meth>${ID_NAME})\s*=\s*` +
          String.raw`${ID_ROOT}\s*;?\s*\}\s*\}\s*new\s+` +
          String.raw`\k<cls>\s*\(\s*\)${USE_METH}\b`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`constructor\s*\(\s*\)\s*\{\s*this\s*` +
          String.raw`\.\s*(?<meth>${ID_NAME})\s*=\s*` +
          String.raw`${ID_ROOT}\s*;?\s*\}\s*\}\s*new\s+` +
          String.raw`\k<cls>\s*\(\s*\)${USE_METH}\b`,
        String.raw`\bfunction\s+(?<cls>${ID_NAME})\s*` +
          String.raw`\(\s*\)\s*\{\s*this\s*\.\s*` +
          String.raw`(?<meth>${ID_NAME})\s*=\s*${ID_ROOT}` +
          String.raw`\s*;?\s*\}\s*new\s+\k<cls>\s*` +
          String.raw`\(\s*\)${USE_METH}\b`,
        // Constructor returning a literal object whose
        // member is a method or the root itself.
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`constructor\s*\(\s*\)\s*\{\s*return` +
          String.raw`\s*\{\s*(?<meth>${ID_NAME})\s*\(\s*\)` +
          String.raw`\s*\{\s*return\s+${ID_ROOT}\s*;\s*\}` +
          String.raw`\s*\}\s*;?\s*\}\s*\}\s*new\s+\k<cls>` +
          String.raw`\s*\(\s*\)${USE_METH}${CALL_SUFFIX}`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`constructor\s*\(\s*\)\s*\{\s*return` +
          String.raw`\s*\{\s*(?<meth>${ID_NAME})\s*:\s*` +
          String.raw`${ID_ROOT}\s*\}\s*;?\s*\}\s*\}\s*new` +
          String.raw`\s+\k<cls>\s*\(\s*\)${USE_METH}\b`,
        // Descriptor direct-value and getter sisters.
        OBJ_MEMBER('create') +
          String.raw`\s*(?:Object\s*\.\s*prototype|null|` +
          String.raw`\{\s*\})\s*,\s*\{\s*` +
          String.raw`(?<meth>${ID_NAME})\s*:\s*\{\s*value` +
          String.raw`\s*:\s*${ID_ROOT}\s*\}\s*\}\s*\)` +
          String.raw`${USE_METH}\b`,
        OBJ_MEMBER('create') +
          String.raw`\s*(?:Object\s*\.\s*prototype|null|` +
          String.raw`\{\s*\})\s*,\s*\{\s*` +
          String.raw`(?<meth>${ID_NAME})\s*:\s*\{\s*get` +
          String.raw`\s*:\s*\(\s*\)\s*=>\s*${ID_ROOT}\s*\}` +
          String.raw`\s*\}\s*\)${USE_METH}\b`,
        OBJ_MEMBER('create') +
          String.raw`\s*(?:Object\s*\.\s*prototype|null|` +
          String.raw`\{\s*\})\s*,\s*\{\s*` +
          String.raw`(?<meth>${ID_NAME})\s*:\s*\{\s*get` +
          String.raw`\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}\s*\}\s*\}\s*\)` +
          String.raw`${USE_METH}\b`,
        OBJ_MEMBER('defineProperty') +
          String.raw`\s*(?<cls>${ID_NAME})\s*\.\s*prototype` +
          String.raw`\s*,\s*['"\x60](?<meth>${ID_NAME})` +
          String.raw`['"\x60]\s*,\s*\{\s*value\s*:\s*` +
          String.raw`${ID_ROOT}\s*\}\s*\)\s*;?\s*new\s+` +
          String.raw`\k<cls>\s*\(\s*\)${USE_METH}\b`);
      for (const [member, callSuffix] of PROTO_MEMBERS) {
        identityForms30.push(
          // Literal __proto__ carrying the member.
          String.raw`\(\s*\{\s*__proto__\s*:\s*\{\s*` +
            String.raw`${member}\s*\}\s*\}\s*\)` +
            String.raw`${USE_METH}${callSuffix}`,
          // assign on the prototype / on the class,
          // used immediately on an instance / class.
          OBJ_MEMBER('assign') +
            String.raw`\s*(?<cls>${ID_NAME})\s*\.\s*` +
            String.raw`prototype\s*,\s*\{\s*${member}` +
            String.raw`\s*\}\s*\)\s*;?\s*new\s+\k<cls>` +
            String.raw`\s*\(\s*\)${USE_METH}${callSuffix}`,
          OBJ_MEMBER('assign') +
            String.raw`\s*(?<cls>${ID_NAME})\s*,\s*\{\s*` +
            String.raw`${member}\s*\}\s*\)\s*;?\s*\k<cls>` +
            String.raw`${USE_METH}${callSuffix}`,
          // Function-constructor prototype
          // reassignment, used immediately.
          String.raw`\bfunction\s+(?<cls>${ID_NAME})\s*` +
            String.raw`\(\s*\)\s*\{\s*\}\s*\k<cls>\s*\.\s*` +
            String.raw`prototype\s*=\s*\{\s*${member}` +
            String.raw`\s*\}\s*;?\s*new\s+\k<cls>\s*` +
            String.raw`\(\s*\)${USE_METH}${callSuffix}`,
          // setPrototypeOf on an instance (anonymous
          // or named class), used immediately.
          OBJ_MEMBER('setPrototypeOf') +
            String.raw`\s*new\s*\(\s*class\s*\{\s*\}\s*\)` +
            String.raw`(?:\s*\(\s*\))?\s*,\s*\{\s*${member}` +
            String.raw`\s*\}\s*\)${USE_METH}${callSuffix}`,
          OBJ_MEMBER('setPrototypeOf') +
            String.raw`\s*new\s+${ID_NAME}\s*\(\s*\)\s*,` +
            String.raw`\s*\{\s*${member}\s*\}\s*\)` +
            String.raw`${USE_METH}${callSuffix}`);
      }
      for (const [member, isCall] of CLASS_MEMBERS30) {
        const useSuffix = isCall ? CALL_SUFFIX
          : String.raw`\b`;
        const superSuffix = isCall
          ? String.raw`\s*\(\s*\)\s*;` : String.raw`\s*;`;
        identityForms30.push(
          // super.m() through a wrapper over a literal
          // base (parenthesised or not), and the
          // anonymous-subclass sister.
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s+extends` +
            String.raw`\s+\(?\s*class\s*\{\s*${member}` +
            String.raw`\s*\}\s*\)?\s*\{\s*` +
            String.raw`(?<wrap>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
            String.raw`return\s+super\s*\.\s*\k<meth>` +
            String.raw`${superSuffix}\s*\}\s*\}\s*new\s+` +
            String.raw`\k<cls>\s*\(\s*\)\s*(?:\?\.)?\s*\.\s*` +
            String.raw`\k<wrap>${CALL_SUFFIX}`,
          String.raw`new\s*\(\s*class\s+extends\s+\(?\s*` +
            String.raw`class\s*\{\s*${member}\s*\}\s*\)?\s*` +
            String.raw`\{\s*(?<wrap>${ID_NAME})\s*\(\s*\)\s*` +
            String.raw`\{\s*return\s+super\s*\.\s*\k<meth>` +
            String.raw`${superSuffix}\s*\}\s*\}\s*\)\s*` +
            String.raw`\(\s*\)\s*(?:\?\.)?\s*\.\s*\k<wrap>` +
            CALL_SUFFIX,
          // Object.create over a literal class
          // prototype, and over a named class's.
          OBJ_MEMBER('create') +
            String.raw`\s*\(\s*class\s*\{\s*${member}` +
            String.raw`\s*\}\s*\)\s*\.\s*prototype\s*\)` +
            String.raw`${USE_METH}${useSuffix}`,
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`${member}\s*\}\s*` +
            OBJ_MEMBER('create') +
            String.raw`\s*\k<cls>\s*\.\s*prototype\s*\)` +
            String.raw`${USE_METH}${useSuffix}`,
          // getPrototypeOf on a fresh instance,
          // anonymous or named class.
          OBJ_MEMBER('getPrototypeOf') +
            String.raw`\s*new\s*\(\s*class\s*\{\s*${member}` +
            String.raw`\s*\}\s*\)(?:\s*\(\s*\))?\s*\)` +
            String.raw`${USE_METH}${useSuffix}`,
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`${member}\s*\}\s*` +
            OBJ_MEMBER('getPrototypeOf') +
            String.raw`\s*new\s+\k<cls>\s*\(\s*\)\s*\)` +
            String.raw`${USE_METH}${useSuffix}`);
      }
      // Reflect.apply on a literal method (the blanket
      // Reflect refusal below already flags every
      // Reflect. spelling; these spell the identity
      // form out so the mirror does not rest on the
      // blanket alone) and bind twice (or more) on a
      // literal method: object method/arrow/function
      // property and class method alike.
      const BIND_TWICE =
        String.raw`(?:\s*(?:\?\.)?\s*(?:\.\s*bind|` +
        String.raw`\[\s*['"\x60]bind['"\x60]\s*\])\s*` +
        String.raw`\([^()]*\)){2,}` +
        CALL_SUFFIX;
      const LITERAL_METHODS30 = [
        String.raw`\(\s*\{\s*(?<meth>${ID_NAME})\s*` +
          String.raw`\(\s*\)\s*\{\s*return\s+${ID_ROOT}` +
          String.raw`\s*;\s*\}\s*\}\s*\)\s*(?:\?\.)?\s*` +
          String.raw`\.\s*\k<meth>`,
        String.raw`\(\s*\{\s*(?<meth>${ID_NAME})\s*:\s*` +
          String.raw`\(\s*\)\s*=>\s*${ID_ROOT}\s*\}\s*\)` +
          String.raw`\s*(?:\?\.)?\s*\.\s*\k<meth>`,
        String.raw`\(\s*\{\s*(?<meth>${ID_NAME})\s*:\s*` +
          String.raw`function\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}\s*\}\s*\)\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<meth>`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+${ID_ROOT}\s*;\s*\}\s*\}\s*` +
          String.raw`new\s+\k<cls>\s*\(\s*\)\s*(?:\?\.)?` +
          String.raw`\s*\.\s*\k<meth>`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s+(?<meth>${ID_NAME})\s*\(\s*\)` +
          String.raw`\s*\{\s*return\s+${ID_ROOT}\s*;\s*\}` +
          String.raw`\s*\}\s*\k<cls>\s*(?:\?\.)?\s*\.\s*` +
          String.raw`\k<meth>`
      ];
      for (const literalMethod of LITERAL_METHODS30) {
        identityForms30.push(
          String.raw`\bReflect\s*(?:\.\s*apply|` +
            String.raw`\[\s*['"\x60]apply['"\x60]\s*\])` +
            String.raw`\s*\(\s*${literalMethod}\s*,\s*` +
            String.raw`(?:null|undefined|this)\s*,\s*` +
            String.raw`\[\s*\]\s*\)`,
          literalMethod + BIND_TWICE);
      }
      // Awaited Promise.race/any on a literal: the
      // parenthesised await resolves to the root, so
      // the member after it is the root's.
      identityForms30.push(
        String.raw`\(\s*await\s+(?:(?:window|globalThis|` +
          String.raw`self)\s*(?:\?\.)?\s*\.\s*)?Promise` +
          String.raw`\s*(?:\.\s*(?:race|any)|` +
          String.raw`\[\s*['"\x60](?:race|any)['"\x60]` +
          String.raw`\s*\])\s*\(\s*(?:\[\s*${ID_ROOT}` +
          String.raw`\s*\]|new\s+Set\s*\(\s*\[\s*` +
          String.raw`${ID_ROOT}\s*\]\s*\))\s*\)\s*\)`);
      for (const pattern of identityForms30) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          judgeUnwrapped(m.groups.root,
            m.index + m[0].length);
        }
      }
      // Awaited Promise.all on a literal carrier,
      // extracted like the Array.fromAsync carrier
      // above, and its allSettled sister through
      // [0].value.
      for (const arg of [
          String.raw`\[\s*${ID_ROOT}\s*\]`,
          String.raw`new\s+Set\s*\(\s*\[\s*${ID_ROOT}` +
            String.raw`\s*\]\s*\)`]) {
        for (const m of text.matchAll(new RegExp(
            String.raw`\(\s*await\s+(?:(?:window|` +
            String.raw`globalThis|self)\s*(?:\?\.)?\s*` +
            String.raw`\.\s*)?Promise\s*(?:\.\s*all|` +
            String.raw`\[\s*['"\x60]all['"\x60]\s*\])` +
            String.raw`\s*\(\s*${arg}\s*\)\s*\)`, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          const extracted = extractionEnd(
            m.index + m[0].length, 0, 1);
          if (extracted !== -1) {
            judgeUnwrapped(m.groups.root, extracted);
          }
        }
        for (const m of text.matchAll(new RegExp(
            String.raw`\(\s*await\s+Promise\s*` +
            String.raw`(?:\.\s*allSettled|` +
            String.raw`\[\s*['"\x60]allSettled['"\x60]` +
            String.raw`\s*\])\s*\(\s*${arg}\s*\)\s*\)` +
            String.raw`\s*\[\s*0\s*\]\s*(?:\?\.)?\s*\.\s*` +
            String.raw`value\b`, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          judgeUnwrapped(m.groups.root,
            m.index + m[0].length);
        }
      }
      // Round-31 riding mirror: the literal-identity
      // sisters the twin lagged while offline/round12/
      // the contracts caught them (and their round-31
      // fixes ride) — static-block assign/define/
      // bracket, constructor bracket and a returned
      // getter, super getter/static/call and
      // super['m'](), a get descriptor,
      // defineProperties on a literal, assign on an
      // instance, freeze/seal/preventExtensions
      // identity, constructor assign/define on this,
      // logical/destructuring assignment and
      // if(true)/try inside static blocks and
      // constructors, and a constructor returning an
      // assign/create-descriptor/instance — on
      // window/document/location/setTimeout/frames
      // alike, every pattern requiring the immediate
      // use. A generic wrapped receiver (every foo
      // counterpart), an unawaited Promise.try/new
      // Promise/fromAsync (a Promise) and the
      // documented dataflow bound (alias through a
      // variable, Object.values, a callback
      // extraction, a class bound through a variable,
      // a constructor with parameters or an extra
      // statement, a use separated from its literal
      // definition) stay green. Some direct forms
      // (Object.freeze(window).open, an awaited
      // Promise.try/new Promise) already flagged
      // through the window.open member pattern; they
      // are spelled out here so the mirror does not
      // rest on that incidental match, and their
      // carrier forms ([window][0], {m(){…}}.m())
      // are the actual lag.
      const identityForms31 = [];
      const DESC_INNER31 = [];
      for (const body of FIELD_BODIES) {
        DESC_INNER31.push(
          [String.raw`\{\s*value\s*:\s*${body}\s*\}`,
           CALL_SUFFIX]);
      }
      DESC_INNER31.push(
        [String.raw`\{\s*value\s*:\s*${ID_ROOT}\s*\}`,
         String.raw`\b`],
        [String.raw`\{\s*get\s*:\s*\(\s*\)\s*=>\s*` +
          String.raw`${ID_ROOT}\s*\}`, String.raw`\b`],
        [String.raw`\{\s*get\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;\s*\}\s*\}`,
         String.raw`\b`]);
      const SUPER_CALL31 = (baseBody) =>
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s+extends` +
        String.raw`\s+\(?\s*class\s*\{\s*constructor\s*` +
        String.raw`\(\s*\)\s*\{\s*${baseBody}\s*;?\s*\}\s*\}` +
        String.raw`\s*\)?\s*\{\s*constructor\s*\(\s*\)\s*` +
        String.raw`\{\s*super\s*\(\s*\)\s*;?\s*\}\s*\}\s*new` +
        String.raw`\s+\k<cls>\s*\(\s*\)`;
      for (const [member, callSuffix] of PROTO_MEMBERS) {
        identityForms31.push(
          // Static-block assign on the class/this and
          // on the prototype, anonymous sister.
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`static\s*\{\s*` +
            OBJ_MEMBER('assign') +
            String.raw`\s*(?:\k<cls>|this)\s*,\s*\{\s*` +
            String.raw`${member}\s*\}\s*\)\s*;?\s*\}\s*\}\s*` +
            String.raw`\k<cls>${USE_METH}${callSuffix}`,
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`static\s*\{\s*` +
            OBJ_MEMBER('assign') +
            String.raw`\s*\k<cls>\s*\.\s*prototype\s*,\s*` +
            String.raw`\{\s*${member}\s*\}\s*\)\s*;?\s*\}\s*\}` +
            String.raw`\s*new\s+\k<cls>\s*\(\s*\)` +
            String.raw`${USE_METH}${callSuffix}`,
          String.raw`\(\s*class\s*\{\s*static\s*\{\s*` +
            OBJ_MEMBER('assign') +
            String.raw`\s*this\s*,\s*\{\s*${member}\s*\}\s*\)` +
            String.raw`\s*;?\s*\}\s*\}\s*\)` +
            String.raw`${USE_METH}${callSuffix}`,
          // Constructor assign on this, named and
          // anonymous class.
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`constructor\s*\(\s*\)\s*\{\s*` +
            OBJ_MEMBER('assign') +
            String.raw`\s*this\s*,\s*\{\s*${member}\s*\}\s*\)` +
            String.raw`\s*;?\s*\}\s*\}\s*new\s+\k<cls>\s*` +
            String.raw`\(\s*\)${USE_METH}${callSuffix}`,
          String.raw`new\s*\(\s*class\s*\{\s*constructor` +
            String.raw`\s*\(\s*\)\s*\{\s*` +
            OBJ_MEMBER('assign') +
            String.raw`\s*this\s*,\s*\{\s*${member}\s*\}\s*\)` +
            String.raw`\s*;?\s*\}\s*\}\s*\)\s*\(\s*\)` +
            String.raw`${USE_METH}${callSuffix}`,
          // Assign on an instance or a literal carrier,
          // used immediately.
          OBJ_MEMBER('assign') +
            String.raw`\s*(?:new\s*\(\s*class\s*\{\s*\}\s*\)` +
            String.raw`(?:\s*\(\s*\))?|new\s+${ID_NAME}\s*` +
            String.raw`\(\s*\)|\{\s*\}|\[\s*\])\s*,\s*\{\s*` +
            String.raw`${member}\s*\}\s*\)` +
            String.raw`${USE_METH}${callSuffix}`,
          // Constructor returning an assign carrier.
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`constructor\s*\(\s*\)\s*\{\s*return\s+` +
            OBJ_MEMBER('assign') +
            String.raw`\s*(?:\{\s*\}|new\s*\(\s*class\s*` +
            String.raw`\{\s*\}\s*\)(?:\s*\(\s*\))?)\s*,\s*` +
            String.raw`\{\s*${member}\s*\}\s*\)\s*;?\s*\}\s*\}` +
            String.raw`\s*new\s+\k<cls>\s*\(\s*\)` +
            String.raw`${USE_METH}${callSuffix}`,
          // super() call: the base constructor returns
          // a literal/assign carrier or assigns this.
          SUPER_CALL31(
            String.raw`return\s*\{\s*${member}\s*\}`) +
            String.raw`${USE_METH}${callSuffix}`,
          SUPER_CALL31(
            OBJ_MEMBER('assign') +
            String.raw`\s*this\s*,\s*\{\s*${member}\s*\}\s*\)`) +
            String.raw`${USE_METH}${callSuffix}`,
          SUPER_CALL31(
            String.raw`return\s+` + OBJ_MEMBER('assign') +
            String.raw`\s*\{\s*\}\s*,\s*\{\s*${member}` +
            String.raw`\s*\}\s*\)`) +
            String.raw`${USE_METH}${callSuffix}`);
        // freeze/seal/preventExtensions over an object
        // or instance carrier carrying the member.
        for (const verb of ['freeze', 'seal',
            'preventExtensions']) {
          identityForms31.push(
            OBJ_MEMBER(verb) +
              String.raw`\s*\{\s*${member}\s*\}\s*\)` +
              String.raw`${USE_METH}${callSuffix}`,
            OBJ_MEMBER(verb) +
              String.raw`\s*new\s*\(\s*class\s*\{\s*` +
              String.raw`${member}\s*\}\s*\)(?:\s*\(\s*\))?` +
              String.raw`\s*\)${USE_METH}${callSuffix}`);
        }
      }
      for (const [desc, suffix] of DESC_INNER31) {
        identityForms31.push(
          // Static-block defineProperty/defineProperties
          // on the class/this and on the prototype.
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`static\s*\{\s*` +
            OBJ_MEMBER('defineProperty') +
            String.raw`\s*(?:\k<cls>|this)\s*,\s*['"\x60]` +
            String.raw`(?<meth>${ID_NAME})['"\x60]\s*,\s*` +
            String.raw`${desc}\s*\)\s*;?\s*\}\s*\}\s*\k<cls>` +
            String.raw`${USE_METH}${suffix}`,
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`static\s*\{\s*` +
            OBJ_MEMBER('defineProperty') +
            String.raw`\s*\k<cls>\s*\.\s*prototype\s*,\s*` +
            String.raw`['"\x60](?<meth>${ID_NAME})['"\x60]` +
            String.raw`\s*,\s*${desc}\s*\)\s*;?\s*\}\s*\}\s*` +
            String.raw`new\s+\k<cls>\s*\(\s*\)` +
            String.raw`${USE_METH}${suffix}`,
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`static\s*\{\s*` +
            OBJ_MEMBER('defineProperties') +
            String.raw`\s*(?:\k<cls>|this)\s*,\s*\{\s*` +
            String.raw`(?<meth>${ID_NAME})\s*:\s*${desc}` +
            String.raw`\s*\}\s*\)\s*;?\s*\}\s*\}\s*\k<cls>` +
            String.raw`${USE_METH}${suffix}`,
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`static\s*\{\s*` +
            OBJ_MEMBER('defineProperties') +
            String.raw`\s*\k<cls>\s*\.\s*prototype\s*,\s*` +
            String.raw`\{\s*(?<meth>${ID_NAME})\s*:\s*` +
            String.raw`${desc}\s*\}\s*\)\s*;?\s*\}\s*\}\s*` +
            String.raw`new\s+\k<cls>\s*\(\s*\)` +
            String.raw`${USE_METH}${suffix}`,
          // Constructor defineProperty/defineProperties
          // on this, named and anonymous class.
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`constructor\s*\(\s*\)\s*\{\s*` +
            OBJ_MEMBER('defineProperty') +
            String.raw`\s*this\s*,\s*['"\x60]` +
            String.raw`(?<meth>${ID_NAME})['"\x60]\s*,\s*` +
            String.raw`${desc}\s*\)\s*;?\s*\}\s*\}\s*new\s+` +
            String.raw`\k<cls>\s*\(\s*\)${USE_METH}${suffix}`,
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`constructor\s*\(\s*\)\s*\{\s*` +
            OBJ_MEMBER('defineProperties') +
            String.raw`\s*this\s*,\s*\{\s*` +
            String.raw`(?<meth>${ID_NAME})\s*:\s*${desc}` +
            String.raw`\s*\}\s*\)\s*;?\s*\}\s*\}\s*new\s+` +
            String.raw`\k<cls>\s*\(\s*\)${USE_METH}${suffix}`,
          String.raw`new\s*\(\s*class\s*\{\s*constructor` +
            String.raw`\s*\(\s*\)\s*\{\s*` +
            OBJ_MEMBER('defineProperty') +
            String.raw`\s*this\s*,\s*['"\x60]` +
            String.raw`(?<meth>${ID_NAME})['"\x60]\s*,\s*` +
            String.raw`${desc}\s*\)\s*;?\s*\}\s*\}\s*\)\s*` +
            String.raw`\(\s*\)${USE_METH}${suffix}`,
          // defineProperties/defineProperty on a literal
          // or instance carrier, and defineProperties
          // on the class/prototype with immediate use
          // (the get/direct sisters of round 30).
          OBJ_MEMBER('defineProperties') +
            String.raw`\s*(?:\{\s*\}|new\s*\(\s*class\s*` +
            String.raw`\{\s*\}\s*\)(?:\s*\(\s*\))?|\[\s*\])` +
            String.raw`\s*,\s*\{\s*(?<meth>${ID_NAME})\s*:\s*` +
            String.raw`${desc}\s*\}\s*\)${USE_METH}${suffix}`,
          OBJ_MEMBER('defineProperty') +
            String.raw`\s*(?:\{\s*\}|new\s*\(\s*class\s*` +
            String.raw`\{\s*\}\s*\)(?:\s*\(\s*\))?)\s*,\s*` +
            String.raw`['"\x60](?<meth>${ID_NAME})['"\x60]` +
            String.raw`\s*,\s*${desc}\s*\)` +
            String.raw`${USE_METH}${suffix}`,
          OBJ_MEMBER('defineProperties') +
            String.raw`\s*(?<cls>${ID_NAME})\s*,\s*\{\s*` +
            String.raw`(?<meth>${ID_NAME})\s*:\s*${desc}` +
            String.raw`\s*\}\s*\)\s*;?\s*\k<cls>` +
            String.raw`${USE_METH}${suffix}`,
          OBJ_MEMBER('defineProperties') +
            String.raw`\s*(?<cls>${ID_NAME})\s*\.\s*` +
            String.raw`prototype\s*,\s*\{\s*` +
            String.raw`(?<meth>${ID_NAME})\s*:\s*${desc}` +
            String.raw`\s*\}\s*\)\s*;?\s*new\s+\k<cls>\s*` +
            String.raw`\(\s*\)${USE_METH}${suffix}`,
          // Constructor returning a create-descriptor
          // carrier, and the super() base sister.
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`constructor\s*\(\s*\)\s*\{\s*return\s+` +
            OBJ_MEMBER('create') +
            String.raw`\s*(?:null|Object\s*\.\s*prototype|` +
            String.raw`\{\s*\})\s*,\s*\{\s*` +
            String.raw`(?<meth>${ID_NAME})\s*:\s*${desc}` +
            String.raw`\s*\}\s*\)\s*;?\s*\}\s*\}\s*new\s+` +
            String.raw`\k<cls>\s*\(\s*\)${USE_METH}${suffix}`,
          SUPER_CALL31(
            String.raw`return\s+` + OBJ_MEMBER('create') +
            String.raw`\s*(?:null|Object\s*\.\s*prototype|` +
            String.raw`\{\s*\})\s*,\s*\{\s*` +
            String.raw`(?<meth>${ID_NAME})\s*:\s*${desc}` +
            String.raw`\s*\}\s*\)`) +
            String.raw`${USE_METH}${suffix}`);
      }
      // Bracket assignment, logical assignment,
      // destructuring assignment and if(true)/try
      // around the assignment, inside a static block
      // or a constructor (the plain dot assignment is
      // round 30). &&= is not spelled: on an undefined
      // member it assigns nothing, so it is inert.
      const VALUES31 = [
        ...FIELD_BODIES.map((body) => [body, CALL_SUFFIX]),
        [ID_ROOT, String.raw`\b`]
      ];
      const CONTEXTS31 = [
        // [open, receiver, close, all statement forms]
        [String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s*\{\s*`,
         String.raw`(?:\k<cls>|this)`,
         String.raw`\s*;?\s*\}\s*\}\s*\k<cls>${USE_METH}`,
         true],
        [String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s*\{\s*`,
         String.raw`\k<cls>\s*\.\s*prototype`,
         String.raw`\s*;?\s*\}\s*\}\s*new\s+\k<cls>\s*` +
          String.raw`\(\s*\)${USE_METH}`,
         true],
        [String.raw`\(\s*class\s*\{\s*static\s*\{\s*`,
         String.raw`this`,
         String.raw`\s*;?\s*\}\s*\}\s*\)${USE_METH}`,
         false],
        [String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`constructor\s*\(\s*\)\s*\{\s*`,
         String.raw`this`,
         String.raw`\s*;?\s*\}\s*\}\s*new\s+\k<cls>\s*` +
          String.raw`\(\s*\)${USE_METH}`,
         true],
        [String.raw`new\s*\(\s*class\s*\{\s*constructor` +
          String.raw`\s*\(\s*\)\s*\{\s*`,
         String.raw`this`,
         String.raw`\s*;?\s*\}\s*\}\s*\)\s*\(\s*\)` +
          String.raw`${USE_METH}`,
         false]
      ];
      for (const [open, receiver, close, allForms]
          of CONTEXTS31) {
        const dotTarget = receiver +
          String.raw`\s*\.\s*(?<meth>${ID_NAME})`;
        const bracketTarget = receiver +
          String.raw`\s*\[\s*['"\x60](?<meth>${ID_NAME})` +
          String.raw`['"\x60]\s*\]`;
        for (const [value, suffix] of VALUES31) {
          identityForms31.push(
            open + bracketTarget +
              String.raw`\s*=\s*${value}` + close + suffix,
            open + dotTarget +
              String.raw`\s*(?:\?\?=|\|\|=)\s*${value}` +
              close + suffix);
          if (!allForms) continue;
          identityForms31.push(
            open + String.raw`\[\s*` + dotTarget +
              String.raw`\s*\]\s*=\s*\[\s*${value}\s*\]` +
              close + suffix,
            open + String.raw`\(\s*\{\s*(?<meth>` +
              String.raw`${ID_NAME})\s*:\s*` + receiver +
              String.raw`\s*\.\s*\k<meth>\s*\}\s*=\s*\{\s*` +
              String.raw`\k<meth>\s*:\s*${value}\s*\}\s*\)` +
              close + suffix,
            open + String.raw`if\s*\(\s*true\s*\)\s*\{?\s*` +
              dotTarget + String.raw`\s*=\s*${value}\s*;?` +
              String.raw`\s*\}?` + close + suffix,
            open + String.raw`try\s*\{\s*` + dotTarget +
              String.raw`\s*=\s*${value}\s*;?\s*\}\s*` +
              String.raw`(?:catch\s*(?:\([^()]*\))?\s*` +
              String.raw`\{\s*\}|finally\s*\{\s*\})` +
              close + suffix);
        }
      }
      // super() base constructor assigning this (plain
      // and bracket), the call sister above.
      for (const [value, suffix] of VALUES31) {
        identityForms31.push(
          SUPER_CALL31(
            String.raw`this\s*\.\s*(?<meth>${ID_NAME})\s*` +
            String.raw`=\s*${value}`) +
            String.raw`${USE_METH}` + suffix,
          SUPER_CALL31(
            String.raw`this\s*\[\s*['"\x60]` +
            String.raw`(?<meth>${ID_NAME})['"\x60]\s*\]\s*` +
            String.raw`=\s*${value}`) +
            String.raw`${USE_METH}` + suffix);
      }
      // super bracket, a wrapper getter over super, a
      // static super member (method/getter/field) and
      // a constructor returning an instance or a
      // getter object.
      for (const [member, isCall] of CLASS_MEMBERS30) {
        const useSuffix = isCall ? CALL_SUFFIX
          : String.raw`\b`;
        const superSuffix = isCall
          ? String.raw`\s*\(\s*\)\s*;` : String.raw`\s*;`;
        identityForms31.push(
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s+extends` +
            String.raw`\s+\(?\s*class\s*\{\s*${member}` +
            String.raw`\s*\}\s*\)?\s*\{\s*` +
            String.raw`(?<wrap>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
            String.raw`return\s+super\s*\[\s*['"\x60]` +
            String.raw`\k<meth>['"\x60]\s*\]` +
            String.raw`${superSuffix}\s*\}\s*\}\s*new\s+` +
            String.raw`\k<cls>\s*\(\s*\)\s*(?:\?\.)?\s*\.\s*` +
            String.raw`\k<wrap>${CALL_SUFFIX}`,
          String.raw`new\s*\(\s*class\s+extends\s+\(?\s*` +
            String.raw`class\s*\{\s*${member}\s*\}\s*\)?\s*` +
            String.raw`\{\s*(?<wrap>${ID_NAME})\s*\(\s*\)\s*` +
            String.raw`\{\s*return\s+super\s*\[\s*['"\x60]` +
            String.raw`\k<meth>['"\x60]\s*\]` +
            String.raw`${superSuffix}\s*\}\s*\}\s*\)\s*` +
            String.raw`\(\s*\)\s*(?:\?\.)?\s*\.\s*\k<wrap>` +
            CALL_SUFFIX,
          // Wrapper getter returning super.m()/super.t.
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s+extends` +
            String.raw`\s+\(?\s*class\s*\{\s*${member}` +
            String.raw`\s*\}\s*\)?\s*\{\s*get\s+` +
            String.raw`(?<wrap>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
            String.raw`return\s+super\s*\.\s*\k<meth>` +
            String.raw`${superSuffix}\s*\}\s*\}\s*new\s+` +
            String.raw`\k<cls>\s*\(\s*\)\s*(?:\?\.)?\s*\.\s*` +
            String.raw`\k<wrap>\b`,
          // Static super: a static base member reached
          // from a static wrapper method/getter.
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s+extends` +
            String.raw`\s+\(?\s*class\s*\{\s*static\s+` +
            String.raw`${member}\s*\}\s*\)?\s*\{\s*static\s+` +
            String.raw`(?<wrap>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
            String.raw`return\s+super\s*(?:\.\s*\k<meth>|` +
            String.raw`\[\s*['"\x60]\k<meth>['"\x60]\s*\])` +
            String.raw`${superSuffix}\s*\}\s*\}\s*\k<cls>` +
            String.raw`\s*(?:\?\.)?\s*\.\s*\k<wrap>` +
            CALL_SUFFIX,
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s+extends` +
            String.raw`\s+\(?\s*class\s*\{\s*static\s+` +
            String.raw`${member}\s*\}\s*\)?\s*\{\s*static\s+` +
            String.raw`get\s+(?<wrap>${ID_NAME})\s*\(\s*\)\s*` +
            String.raw`\{\s*return\s+super\s*\.\s*\k<meth>` +
            String.raw`${superSuffix}\s*\}\s*\}\s*\k<cls>` +
            String.raw`\s*(?:\?\.)?\s*\.\s*\k<wrap>\b`,
          // Constructor returning a fresh instance whose
          // member is the identity.
          String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
            String.raw`constructor\s*\(\s*\)\s*\{\s*return\s+` +
            String.raw`new\s*\(\s*class\s*\{\s*${member}` +
            String.raw`\s*\}\s*\)(?:\s*\(\s*\))?\s*;?\s*\}\s*\}` +
            String.raw`\s*new\s+\k<cls>\s*\(\s*\)` +
            String.raw`${USE_METH}${useSuffix}`);
      }
      identityForms31.push(
        // Constructor returning a getter object.
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`constructor\s*\(\s*\)\s*\{\s*return\s*` +
          String.raw`\{\s*get\s+(?<meth>${ID_NAME})\s*` +
          String.raw`\(\s*\)\s*\{\s*return\s+${ID_ROOT}\s*;` +
          String.raw`\s*\}\s*\}\s*;?\s*\}\s*\}\s*new\s+` +
          String.raw`\k<cls>\s*\(\s*\)${USE_METH}\b`,
        String.raw`new\s*\(\s*class\s*\{\s*constructor` +
          String.raw`\s*\(\s*\)\s*\{\s*return\s*\{\s*get\s+` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+${ID_ROOT}\s*;\s*\}\s*\}\s*;?` +
          String.raw`\s*\}\s*\}\s*\)\s*\(\s*\)` +
          String.raw`${USE_METH}\b`,
        // Tagged-template literal identity in every
        // body (empty, text, interpolation): the tag
        // returns the root whatever the template is.
        String.raw`\(\s*\(\s*(?:${ID_NAME}(?:\s*,\s*` +
          String.raw`\.\.\.${ID_NAME})?)?\s*\)\s*=>\s*` +
          String.raw`${ID_ROOT}\s*\)\s*\x60(?:[^\x60\\$]|` +
          String.raw`\$(?!\{)|\\.|\$\{[^}]*\})*\x60`,
        String.raw`\(\s*${ID_NAME}\s*=>\s*${ID_ROOT}\s*\)` +
          String.raw`\s*\x60(?:[^\x60\\$]|\$(?!\{)|\\.|` +
          String.raw`\$\{[^}]*\})*\x60`,
        String.raw`\(\s*\(\s*(?:${ID_NAME})?\s*\)\s*=>\s*` +
          String.raw`\{\s*return\s+${ID_ROOT}\s*;\s*\}\s*\)` +
          String.raw`\s*\x60(?:[^\x60\\$]|\$(?!\{)|\\.|` +
          String.raw`\$\{[^}]*\})*\x60`,
        String.raw`\(\s*function\s*\(\s*(?:${ID_NAME}` +
          String.raw`(?:\s*,\s*\.\.\.${ID_NAME})?)?\s*\)\s*` +
          String.raw`\{\s*return\s+${ID_ROOT}\s*;\s*\}\s*\)` +
          String.raw`\s*\x60(?:[^\x60\\$]|\$(?!\{)|\\.|` +
          String.raw`\$\{[^}]*\})*\x60`,
        // Awaited Promise.try identity (arrow, async
        // arrow, block and function bodies, and the
        // identity-mapper-with-root-argument sister).
        String.raw`\(\s*await\s+(?:(?:window|globalThis|` +
          String.raw`self)\s*(?:\?\.)?\s*\.\s*)?Promise` +
          String.raw`\s*(?:\.\s*try|\[\s*['"\x60]try` +
          String.raw`['"\x60]\s*\])\s*\(\s*(?:(?:async\s*)?` +
          String.raw`\(\s*\)\s*=>\s*${ID_ROOT}|` +
          String.raw`(?:async\s*)?\(\s*\)\s*=>\s*\{\s*` +
          String.raw`return\s+${ID_ROOT}\s*;\s*\}|` +
          String.raw`(?:async\s+)?function\s*\(\s*\)\s*` +
          String.raw`\{\s*return\s+${ID_ROOT}\s*;\s*\})` +
          String.raw`\s*\)\s*\)`,
        String.raw`\(\s*await\s+Promise\s*(?:\.\s*try|` +
          String.raw`\[\s*['"\x60]try['"\x60]\s*\])\s*` +
          String.raw`\(\s*\(?\s*(?<param>${ID_NAME})\s*\)?` +
          String.raw`\s*=>\s*\k<param>\s*,\s*${ID_ROOT}\s*` +
          String.raw`\)\s*\)`);
      // Awaited new Promise executor resolving the root
      // (arrow/function, block body, second parameter).
      for (const executor of [
          String.raw`\(?\s*(?<res>${ID_NAME})\s*\)?\s*=>\s*` +
            String.raw`\k<res>\s*\(\s*${ID_ROOT}\s*\)`,
          String.raw`\(\s*(?<res>${ID_NAME})\s*(?:,\s*` +
            String.raw`${ID_NAME})?\s*\)\s*=>\s*\{\s*` +
            String.raw`\k<res>\s*\(\s*${ID_ROOT}\s*\)\s*;` +
            String.raw`\s*\}`,
          String.raw`function\s*\(\s*(?<res>${ID_NAME})\s*` +
            String.raw`(?:,\s*${ID_NAME})?\s*\)\s*\{\s*` +
            String.raw`\k<res>\s*\(\s*${ID_ROOT}\s*\)\s*;` +
            String.raw`\s*\}`]) {
        identityForms31.push(
          String.raw`\(\s*await\s+new\s+(?:(?:window|` +
            String.raw`globalThis|self)\s*(?:\?\.)?\s*\.\s*)?` +
            String.raw`Promise\s*\(\s*${executor}\s*\)\s*\)`);
      }
      // freeze/seal/preventExtensions identity: the
      // root itself and a function carrier (the array
      // and object carriers ride the loops around).
      for (const verb of ['freeze', 'seal',
          'preventExtensions']) {
        identityForms31.push(
          OBJ_MEMBER(verb) +
            String.raw`\s*${ID_ROOT}\s*\)`,
          OBJ_MEMBER(verb) +
            String.raw`\s*\(\s*\)\s*=>\s*${ID_ROOT}\s*\)` +
            String.raw`\s*\(\s*\)`,
          OBJ_MEMBER(verb) +
            String.raw`\s*function\s*\(\s*\)\s*\{\s*` +
            String.raw`return\s+${ID_ROOT}\s*;\s*\}\s*\)` +
            String.raw`\s*\(\s*\)`);
        for (const m of text.matchAll(new RegExp(
            OBJ_MEMBER(verb) +
            String.raw`\s*\[\s*${ID_ROOT}\s*\]\s*\)`, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          const extracted = extractionEnd(
            m.index + m[0].length, 0, 1);
          if (extracted !== -1) {
            judgeUnwrapped(m.groups.root, extracted);
          }
        }
      }
      for (const pattern of identityForms31) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          judgeUnwrapped(m.groups.root,
            m.index + m[0].length);
        }
      }
      // groupBy in every form: Object.groupBy keyed
      // access and Map.groupBy get(), extracted like
      // the literal carriers. The callback key is a
      // literal and the access key must match it; a
      // computed key is the documented bound.
      const GROUPBY_CALLBACKS31 = [
        String.raw`\(?\s*${ID_NAME}\s*\)?\s*=>\s*['"\x60]` +
          String.raw`(?<key>${ID_NAME})['"\x60]`,
        String.raw`\(\s*\)\s*=>\s*['"\x60]` +
          String.raw`(?<key>${ID_NAME})['"\x60]`,
        String.raw`\(?\s*${ID_NAME}\s*\)?\s*=>\s*\{\s*` +
          String.raw`return\s+['"\x60](?<key>${ID_NAME})` +
          String.raw`['"\x60]\s*;\s*\}`,
        String.raw`function\s*\(\s*(?:${ID_NAME})?\s*\)` +
          String.raw`\s*\{\s*return\s+['"\x60]` +
          String.raw`(?<key>${ID_NAME})['"\x60]\s*;\s*\}`
      ];
      for (const arg of [
          String.raw`\[\s*${ID_ROOT}\s*\]`,
          String.raw`new\s+Set\s*\(\s*\[\s*${ID_ROOT}` +
            String.raw`\s*\]\s*\)`]) {
        for (const callback of GROUPBY_CALLBACKS31) {
          for (const m of text.matchAll(new RegExp(
              String.raw`\bObject\s*(?:\.\s*groupBy|` +
              String.raw`\[\s*['"\x60]groupBy['"\x60]\s*\])` +
              String.raw`\s*\(\s*${arg}\s*,\s*${callback}` +
              String.raw`\s*\)\s*(?:\?\.)?\s*(?:\.\s*` +
              String.raw`\k<key>|\[\s*['"\x60]\k<key>` +
              String.raw`['"\x60]\s*\])`, 'g'))) {
            if (!prevCharOk(m.index, false)) continue;
            const extracted = extractionEnd(
              m.index + m[0].length, 0, 1);
            if (extracted !== -1) {
              judgeUnwrapped(m.groups.root, extracted);
            }
          }
          for (const m of text.matchAll(new RegExp(
              String.raw`\bMap\s*(?:\.\s*groupBy|` +
              String.raw`\[\s*['"\x60]groupBy['"\x60]\s*\])` +
              String.raw`\s*\(\s*${arg}\s*,\s*${callback}` +
              String.raw`\s*\)` + MEMBER('get') +
              String.raw`\s*\(\s*['"\x60]\k<key>['"\x60]` +
              String.raw`\s*\)`, 'g'))) {
            if (!prevCharOk(m.index, false)) continue;
            const extracted = extractionEnd(
              m.index + m[0].length, 0, 1);
            if (extracted !== -1) {
              judgeUnwrapped(m.groups.root, extracted);
            }
          }
        }
      }
      // Array.fromAsync with an identity mapper in
      // every spelling (x=>x, async x=>x, (x)=>(x)
      // and their block/function sisters), awaited
      // and extracted like the no-mapper carrier.
      const FROMASYNC_MAPPERS31 = [
        String.raw`(?<param>${ID_NAME})\s*=>\s*\k<param>`,
        String.raw`async\s+(?<param>${ID_NAME})\s*=>\s*` +
          String.raw`\k<param>`,
        String.raw`\(\s*(?<param>${ID_NAME})\s*\)\s*=>\s*` +
          String.raw`\(\s*\k<param>\s*\)`,
        String.raw`\(\s*(?<param>${ID_NAME})\s*\)\s*=>\s*` +
          String.raw`\k<param>`,
        String.raw`async\s*\(\s*(?<param>${ID_NAME})\s*\)` +
          String.raw`\s*=>\s*\(\s*\k<param>\s*\)`,
        String.raw`\(?\s*(?<param>${ID_NAME})\s*\)?\s*=>` +
          String.raw`\s*\{\s*return\s+\k<param>\s*;\s*\}`,
        String.raw`async\s*\(?\s*(?<param>${ID_NAME})\s*` +
          String.raw`\)?\s*=>\s*\{\s*return\s+\k<param>` +
          String.raw`\s*;\s*\}`,
        String.raw`(?:async\s+)?function\s*\(\s*` +
          String.raw`(?<param>${ID_NAME})\s*\)\s*\{\s*` +
          String.raw`return\s+\k<param>\s*;\s*\}`
      ];
      for (const arg of [
          String.raw`\[\s*${ID_ROOT}\s*\]`,
          String.raw`new\s+Set\s*\(\s*\[\s*${ID_ROOT}` +
            String.raw`\s*\]\s*\)`]) {
        for (const mapper of FROMASYNC_MAPPERS31) {
          for (const m of text.matchAll(new RegExp(
              String.raw`\(\s*await\s+Array\s*` +
              String.raw`(?:\.\s*fromAsync|` +
              String.raw`\[\s*['"\x60]fromAsync['"\x60]` +
              String.raw`\s*\])\s*\(\s*${arg}\s*,\s*` +
              String.raw`${mapper}\s*\)\s*\)`, 'g'))) {
            if (!prevCharOk(m.index, false)) continue;
            const extracted = extractionEnd(
              m.index + m[0].length, 0, 1);
            if (extracted !== -1) {
              judgeUnwrapped(m.groups.root, extracted);
            }
          }
        }
      }
      // Nested awaited Promise.all [[root]][0][0]
      // (and the triple, race/any and allSettled
      // sisters), extracted level by level.
      for (const depth of [2, 3]) {
        const nested = String.raw`\[`.repeat(depth) +
          String.raw`\s*${ID_ROOT}\s*` +
          String.raw`\]`.repeat(depth);
        for (const m of text.matchAll(new RegExp(
            String.raw`\(\s*await\s+(?:(?:window|` +
            String.raw`globalThis|self)\s*(?:\?\.)?\s*` +
            String.raw`\.\s*)?Promise\s*(?:\.\s*all|` +
            String.raw`\[\s*['"\x60]all['"\x60]\s*\])\s*` +
            String.raw`\(\s*${nested}\s*\)\s*\)`, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          let end = m.index + m[0].length;
          for (let level = 0; level < depth && end !== -1;
              level++) {
            end = extractionEnd(end, 0, 1);
          }
          if (end !== -1) {
            judgeUnwrapped(m.groups.root, end);
          }
        }
      }
      for (const m of text.matchAll(new RegExp(
          String.raw`\(\s*await\s+Promise\s*(?:\.\s*` +
          String.raw`(?:race|any)|\[\s*['"\x60]` +
          String.raw`(?:race|any)['"\x60]\s*\])\s*\(\s*` +
          String.raw`\[\s*\[\s*${ID_ROOT}\s*\]\s*\]\s*\)` +
          String.raw`\s*\)`, 'g'))) {
        if (!prevCharOk(m.index, false)) continue;
        const extracted = extractionEnd(
          m.index + m[0].length, 0, 1);
        if (extracted !== -1) {
          judgeUnwrapped(m.groups.root, extracted);
        }
      }
      for (const m of text.matchAll(new RegExp(
          String.raw`\(\s*await\s+Promise\s*(?:\.\s*` +
          String.raw`allSettled|\[\s*['"\x60]allSettled` +
          String.raw`['"\x60]\s*\])\s*\(\s*\[\s*\[\s*` +
          String.raw`${ID_ROOT}\s*\]\s*\]\s*\)\s*\)\s*` +
          String.raw`\[\s*0\s*\]\s*(?:\?\.)?\s*\.\s*value\b`,
          'g'))) {
        if (!prevCharOk(m.index, false)) continue;
        const extracted = extractionEnd(
          m.index + m[0].length, 0, 1);
        if (extracted !== -1) {
          judgeUnwrapped(m.groups.root, extracted);
        }
      }
      // Round-32 riding mirror: the literal-identity
      // sisters the twin lagged — private static
      // through a public wrapper naming the class
      // (C.#m(), where this.#m() was round 29), super
      // in a literal object (({__proto__:{m(){return
      // window;}}, n(){return super.m();}}).n()),
      // ((x)=>x).apply/.bind (the .call sister
      // spelled out too), (window?.valueOf()) and
      // its document/location/setTimeout sisters,
      // Object.assign(window, {})/Object.create(
      // window)/setPrototypeOf({}, window) spelled
      // out on every root (some flagged only
      // incidentally through the member pattern, and
      // the document/location/timer forms not at
      // all), and a literal-receiver [window].map(
      // x=>x)/flatMap(x=>[x])/find(()=>true)/
      // filter(()=>true) plus [].concat(window)[0]
      // on every root. An awaited Promise['resolve']
      // was already spelled in round 29. A generic
      // wrapped receiver (every foo counterpart), an
      // async map mapper (its element is a Promise),
      // a non-identity mapper or a find/filter
      // predicate that is not a literal true, and
      // the documented dataflow bound (alias through
      // a variable, Object.values, a callback
      // extraction, a use separated from its literal
      // definition) stay green: every pattern
      // requires the immediate use. Round-33 riding
      // mirror: the semicolon after a return (and in
      // the literal getter above) is optional in
      // these patterns — ASI spells the same identity
      // without it, and the closing brace is still
      // required, so no shipped shape widens.
      const identityForms32 = [
        // Private static method/field/getter behind a
        // public wrapper naming the class, either
        // member order, wrapper method or getter.
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s+#(?<priv>${ID_NAME})\s*` +
          String.raw`\(\s*\)\s*\{\s*return\s+${ID_ROOT}` +
          String.raw`\s*;?\s*\}\s*static\s+` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+\k<cls>\s*\.\s*#\k<priv>` +
          String.raw`\s*\(\s*\)\s*;?\s*\}\s*\}\s*\k<cls>` +
          String.raw`\s*(?:\?\.)?\s*\.\s*\k<meth>\s*` +
          String.raw`\(\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s+(?<meth>${ID_NAME})\s*` +
          String.raw`\(\s*\)\s*\{\s*return\s+\k<cls>\s*` +
          String.raw`\.\s*#(?<priv>${ID_NAME})\s*\(\s*\)` +
          String.raw`\s*;?\s*\}\s*static\s+#\k<priv>\s*` +
          String.raw`\(\s*\)\s*\{\s*return\s+${ID_ROOT}` +
          String.raw`\s*;?\s*\}\s*\}\s*\k<cls>\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<meth>\s*\(\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s+#(?<priv>${ID_NAME})\s*=\s*` +
          String.raw`${ID_ROOT}\s*;?\s*static\s+` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+\k<cls>\s*\.\s*#\k<priv>` +
          String.raw`\s*;?\s*\}\s*\}\s*\k<cls>\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<meth>\s*\(\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s+(?<meth>${ID_NAME})\s*` +
          String.raw`\(\s*\)\s*\{\s*return\s+\k<cls>\s*` +
          String.raw`\.\s*#(?<priv>${ID_NAME})\s*;?\s*\}` +
          String.raw`\s*static\s+#\k<priv>\s*=\s*` +
          String.raw`${ID_ROOT}\s*;?\s*\}\s*\k<cls>\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<meth>\s*\(\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s+get\s+#(?<priv>${ID_NAME})` +
          String.raw`\s*\(\s*\)\s*\{\s*return\s+` +
          String.raw`${ID_ROOT}\s*;?\s*\}\s*static\s+` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+\k<cls>\s*\.\s*#\k<priv>` +
          String.raw`\s*;?\s*\}\s*\}\s*\k<cls>\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<meth>\s*\(\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s+#(?<priv>${ID_NAME})\s*=\s*` +
          String.raw`\(\s*\)\s*=>\s*${ID_ROOT}\s*;?\s*` +
          String.raw`static\s+(?<meth>${ID_NAME})\s*` +
          String.raw`\(\s*\)\s*\{\s*return\s+\k<cls>\s*` +
          String.raw`\.\s*#\k<priv>\s*\(\s*\)\s*;?\s*\}` +
          String.raw`\s*\}\s*\k<cls>\s*(?:\?\.)?\s*\.\s*` +
          String.raw`\k<meth>\s*\(\s*\)`,
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*\{\s*` +
          String.raw`static\s+#(?<priv>${ID_NAME})\s*` +
          String.raw`\(\s*\)\s*\{\s*return\s+${ID_ROOT}` +
          String.raw`\s*;?\s*\}\s*static\s+get\s+` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+\k<cls>\s*\.\s*#\k<priv>` +
          String.raw`\s*\(\s*\)\s*;?\s*\}\s*\}\s*\k<cls>` +
          String.raw`\s*(?:\?\.)?\s*\.\s*\k<meth>\b`,
        // super in a literal object: method, bracket,
        // getter and direct-value base members, and a
        // wrapper getter.
        String.raw`\(\s*\{\s*__proto__\s*:\s*\{\s*` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+${ID_ROOT}\s*;?\s*\}\s*\}` +
          String.raw`\s*,\s*(?<wrap>${ID_NAME})\s*\(\s*\)` +
          String.raw`\s*\{\s*return\s+super\s*\.\s*` +
          String.raw`\k<meth>\s*\(\s*\)\s*;?\s*\}\s*\}\s*\)` +
          String.raw`\s*(?:\?\.)?\s*\.\s*\k<wrap>\s*` +
          String.raw`\(\s*\)`,
        String.raw`\(\s*\{\s*__proto__\s*:\s*\{\s*` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+${ID_ROOT}\s*;?\s*\}\s*\}` +
          String.raw`\s*,\s*(?<wrap>${ID_NAME})\s*\(\s*\)` +
          String.raw`\s*\{\s*return\s+super\s*\[\s*` +
          String.raw`['"\x60]\k<meth>['"\x60]\s*\]\s*` +
          String.raw`\(\s*\)\s*;?\s*\}\s*\}\s*\)\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<wrap>\s*\(\s*\)`,
        String.raw`\(\s*\{\s*__proto__\s*:\s*\{\s*get\s+` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+${ID_ROOT}\s*;?\s*\}\s*\}` +
          String.raw`\s*,\s*(?<wrap>${ID_NAME})\s*\(\s*\)` +
          String.raw`\s*\{\s*return\s+super\s*\.\s*` +
          String.raw`\k<meth>\s*;?\s*\}\s*\}\s*\)\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<wrap>\s*\(\s*\)`,
        String.raw`\(\s*\{\s*__proto__\s*:\s*\{\s*` +
          String.raw`(?<meth>${ID_NAME})\s*:\s*${ID_ROOT}` +
          String.raw`\s*\}\s*,\s*(?<wrap>${ID_NAME})\s*` +
          String.raw`\(\s*\)\s*\{\s*return\s+super\s*\.\s*` +
          String.raw`\k<meth>\s*;?\s*\}\s*\}\s*\)\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<wrap>\s*\(\s*\)`,
        String.raw`\(\s*\{\s*__proto__\s*:\s*\{\s*` +
          String.raw`(?<meth>${ID_NAME})\s*:\s*\(\s*\)\s*` +
          String.raw`=>\s*${ID_ROOT}\s*\}\s*,\s*` +
          String.raw`(?<wrap>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+super\s*\.\s*\k<meth>\s*` +
          String.raw`\(\s*\)\s*;?\s*\}\s*\}\s*\)\s*` +
          String.raw`(?:\?\.)?\s*\.\s*\k<wrap>\s*\(\s*\)`,
        String.raw`\(\s*\{\s*__proto__\s*:\s*\{\s*` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*\)\s*\{\s*` +
          String.raw`return\s+${ID_ROOT}\s*;?\s*\}\s*\}` +
          String.raw`\s*,\s*get\s+(?<wrap>${ID_NAME})\s*` +
          String.raw`\(\s*\)\s*\{\s*return\s+super\s*\.\s*` +
          String.raw`\k<meth>\s*\(\s*\)\s*;?\s*\}\s*\}\s*\)` +
          String.raw`\s*(?:\?\.)?\s*\.\s*\k<wrap>\b`,
        // Identity function through apply/bind/call,
        // dot and bracket spelling.
        String.raw`\(\s*\(\s*(?<param>${ID_NAME})\s*\)\s*` +
          String.raw`=>\s*\k<param>\s*\)\s*(?:\?\.)?\s*` +
          String.raw`(?:\.\s*apply|\[\s*['"\x60]apply` +
          String.raw`['"\x60]\s*\])\s*\(\s*(?:null|` +
          String.raw`undefined|this)\s*,\s*\[\s*` +
          String.raw`${ID_ROOT}\s*\]\s*\)`,
        String.raw`\(\s*(?<param>${ID_NAME})\s*=>\s*` +
          String.raw`\k<param>\s*\)\s*(?:\?\.)?\s*` +
          String.raw`(?:\.\s*apply|\[\s*['"\x60]apply` +
          String.raw`['"\x60]\s*\])\s*\(\s*(?:null|` +
          String.raw`undefined|this)\s*,\s*\[\s*` +
          String.raw`${ID_ROOT}\s*\]\s*\)`,
        String.raw`\(\s*function\s*\(\s*` +
          String.raw`(?<param>${ID_NAME})\s*\)\s*\{\s*` +
          String.raw`return\s+\k<param>\s*;?\s*\}\s*\)\s*` +
          String.raw`(?:\?\.)?\s*(?:\.\s*apply|\[\s*` +
          String.raw`['"\x60]apply['"\x60]\s*\])\s*\(\s*` +
          String.raw`(?:null|undefined|this)\s*,\s*\[\s*` +
          String.raw`${ID_ROOT}\s*\]\s*\)`,
        String.raw`\(\s*\(\s*(?<param>${ID_NAME})\s*\)\s*` +
          String.raw`=>\s*\k<param>\s*\)\s*(?:\?\.)?\s*` +
          String.raw`(?:\.\s*bind|\[\s*['"\x60]bind` +
          String.raw`['"\x60]\s*\])\s*\(\s*(?:null|` +
          String.raw`undefined|this)\s*,\s*${ID_ROOT}\s*` +
          String.raw`\)\s*\(\s*\)`,
        String.raw`\(\s*\(\s*(?<param>${ID_NAME})\s*\)\s*` +
          String.raw`=>\s*\k<param>\s*\)\s*(?:\?\.)?\s*` +
          String.raw`(?:\.\s*call|\[\s*['"\x60]call` +
          String.raw`['"\x60]\s*\])\s*\(\s*(?:null|` +
          String.raw`undefined|this)\s*,\s*${ID_ROOT}\s*\)`,
        // Optional-chained valueOf on a root.
        String.raw`\b${ID_ROOT}\s*\?\.\s*(?:valueOf|` +
          String.raw`\[\s*['"\x60]valueOf['"\x60]\s*\])` +
          String.raw`\s*(?:\?\.)?\s*\(\s*\)`,
        // assign/create/setPrototypeOf carrying the
        // root itself, spelled out on every root.
        OBJ_MEMBER('assign') +
          String.raw`\s*${ID_ROOT}\s*(?:,\s*\{[^{}]*\})?` +
          String.raw`\s*\)`,
        OBJ_MEMBER('create') +
          String.raw`\s*${ID_ROOT}\s*(?:,\s*\{[^{}]*\})?` +
          String.raw`\s*\)`,
        OBJ_MEMBER('setPrototypeOf') +
          String.raw`\s*(?:\{\s*\}|\[\s*\])\s*,\s*` +
          String.raw`${ID_ROOT}\s*\)`
      ];
      for (const pattern of identityForms32) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          judgeUnwrapped(m.groups.root,
            m.index + m[0].length);
        }
      }
      // Literal-receiver map/flatMap/filter identity
      // and find/findLast with a literal-true
      // predicate, extracted like the literal
      // carriers; [].concat(root) likewise. The map
      // mapper is synchronous only — an async
      // mapper's element is a Promise and stays
      // green, as does a non-identity mapper.
      const RECEIVER32 =
        String.raw`(?:\[\s*${ID_ROOT}\s*,?\s*\]|` +
        String.raw`\bArray\s*(?:\.\s*of|\[\s*['"\x60]of` +
        String.raw`['"\x60]\s*\])\s*\(\s*${ID_ROOT}` +
        String.raw`\s*\))`;
      const MAP_MAPPERS32 = [
        String.raw`(?<param>${ID_NAME})\s*=>\s*` +
          String.raw`\k<param>`,
        String.raw`\(\s*(?<param>${ID_NAME})\s*\)\s*=>` +
          String.raw`\s*\(\s*\k<param>\s*\)`,
        String.raw`\(\s*(?<param>${ID_NAME})\s*\)\s*=>` +
          String.raw`\s*\k<param>`,
        String.raw`\(?\s*(?<param>${ID_NAME})\s*\)?\s*=>` +
          String.raw`\s*\{\s*return\s+\k<param>\s*;?\s*\}`,
        String.raw`function\s*\(\s*` +
          String.raw`(?<param>${ID_NAME})\s*\)\s*\{\s*` +
          String.raw`return\s+\k<param>\s*;?\s*\}`
      ];
      const FLAT_MAPPERS32 = [
        String.raw`(?<param>${ID_NAME})\s*=>\s*\[\s*` +
          String.raw`\k<param>\s*\]`,
        String.raw`\(\s*(?<param>${ID_NAME})\s*\)\s*=>` +
          String.raw`\s*\[\s*\k<param>\s*\]`,
        String.raw`\(?\s*(?<param>${ID_NAME})\s*\)?\s*=>` +
          String.raw`\s*\{\s*return\s+\[\s*\k<param>` +
          String.raw`\s*\]\s*;?\s*\}`,
        String.raw`function\s*\(\s*` +
          String.raw`(?<param>${ID_NAME})\s*\)\s*\{\s*` +
          String.raw`return\s+\[\s*\k<param>\s*\]\s*;?\s*\}`
      ];
      const TRUE_PREDICATE32 =
        String.raw`(?:\(\s*\)\s*=>\s*(?:true|1)|` +
        String.raw`\(?\s*${ID_NAME}\s*\)?\s*=>\s*` +
        String.raw`(?:true|1)|\(\s*\)\s*=>\s*\{\s*return` +
        String.raw`\s+(?:true|1)\s*;?\s*\}|function\s*` +
        String.raw`\(\s*(?:${ID_NAME})?\s*\)\s*\{\s*` +
        String.raw`return\s+(?:true|1)\s*;?\s*\})`;
      for (const [method, mappers] of [
          ['map', MAP_MAPPERS32],
          ['flatMap', FLAT_MAPPERS32]]) {
        for (const mapper of mappers) {
          for (const m of text.matchAll(new RegExp(
              RECEIVER32 + MEMBER(method) +
              String.raw`\s*\(\s*${mapper}\s*\)`, 'g'))) {
            if (!prevCharOk(m.index, false)) continue;
            const extracted = extractionEnd(
              m.index + m[0].length, 0, 1);
            if (extracted !== -1) {
              judgeUnwrapped(m.groups.root, extracted);
            }
          }
        }
      }
      for (const m of text.matchAll(new RegExp(
          RECEIVER32 + MEMBER('filter') +
          String.raw`\s*\(\s*${TRUE_PREDICATE32}\s*\)`,
          'g'))) {
        if (!prevCharOk(m.index, false)) continue;
        const extracted = extractionEnd(
          m.index + m[0].length, 0, 1);
        if (extracted !== -1) {
          judgeUnwrapped(m.groups.root, extracted);
        }
      }
      for (const method of ['find', 'findLast']) {
        for (const m of text.matchAll(new RegExp(
            RECEIVER32 + MEMBER(method) +
            String.raw`\s*\(\s*${TRUE_PREDICATE32}\s*\)`,
            'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          judgeUnwrapped(m.groups.root,
            m.index + m[0].length);
        }
      }
      for (const [pattern, target, length] of [
          [String.raw`\[\s*\]` + MEMBER('concat') +
            String.raw`\s*\(\s*(?:\[\s*${ID_ROOT}\s*\]|` +
            String.raw`${ID_ROOT})\s*\)`, 0, 1],
          [String.raw`\[\s*0\s*\]` + MEMBER('concat') +
            String.raw`\s*\(\s*${ID_ROOT}\s*\)`, 1, 2]]) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, true)) continue;
          const extracted = extractionEnd(
            m.index + m[0].length, target, length);
          if (extracted !== -1) {
            judgeUnwrapped(m.groups.root, extracted);
          }
        }
      }
      // Round-33 riding mirror: the literal-identity
      // channels the twin lagged — a tagged template
      // returning its interpolation
      // (((s,...v)=>v[0])`${window}`.open(u) and its
      // method/static/(s,v)=>v/v[1] sisters),
      // Array.prototype.at/slice.call on a literal
      // array, Function.prototype.call/apply.call on
      // a literal identity, and a rest/default/
      // pattern parameter identity invoked in place
      // (((...a)=>a[0])(window), ((x=window)=>x)(),
      // (({a})=>a)({a:window}),
      // (([x])=>x)([window])) — on window/document/
      // location/setTimeout/frames alike, judged
      // through judgeUnwrapped like every identity
      // form above. ([].concat(window)[0] was
      // spelled in round 32 and rides the same
      // judgement.) A generic wrapped receiver
      // (every foo counterpart), a tag returning its
      // strings or an interpolation that is not
      // there (((s,...v)=>v[1])`${window}` is
      // undefined), an at/slice index that does not
      // resolve to the root, a non-identity function
      // or parameter body, and the documented
      // dataflow bound (alias through a variable,
      // Object.values, a callback extraction, a use
      // separated from its literal definition) stay
      // green: every pattern requires the literal
      // definition and its immediate use together.
      const TAG_TEXT33 =
        String.raw`(?:(?!\$\{)[^\x60\\]|\\.)*`;
      const tagTemplate33 = (index) =>
        String.raw`\x60` + TAG_TEXT33 +
        String.raw`(?:\$\{[^}]*\}` + TAG_TEXT33 +
        String.raw`){` + index + String.raw`}` +
        String.raw`\$\{\s*\(?\s*${ID_ROOT}\s*\)?\s*\}` +
        String.raw`[^\x60]*\x60`;
      const indexBody33 = (name, index) =>
        String.raw`(?:\(\s*\k<${name}>\s*\[\s*` +
        index + String.raw`\s*\]\s*\)|\k<${name}>` +
        String.raw`\s*\[\s*` + index +
        String.raw`\s*\]|\k<${name}>\s*(?:\?\.)?\s*` +
        String.raw`\.\s*at\s*\(\s*` + index +
        String.raw`\s*\)|\{\s*return\s+\k<${name}>` +
        String.raw`\s*\[\s*` + index +
        String.raw`\s*\]\s*;?\s*\})`;
      const paramBody33 = (name) =>
        String.raw`(?:\(\s*\k<${name}>\s*\)|` +
        String.raw`\k<${name}>|\{\s*return\s+` +
        String.raw`\k<${name}>\s*;?\s*\})`;
      // Round-34 riding mirror: selecting the
      // interpolation inside the tag body by a
      // non-index form — v.pop()/v.shift(),
      // v.slice()[0]/v.concat()[0],
      // Array.prototype.at.call(v, 0), v[0] ?? foo,
      // true ? v[0] : foo, a destructured body,
      // Object(v[0]), v[0].valueOf() — passed this
      // twin on every form while offline judged
      // most and now judges all. The first-element
      // forms ride tagTemplate33(0) (the root is
      // the first interpolation); the last-element
      // forms (pop/at(-1)/reverse()[0]) require
      // the root to be the last interpolation, so
      // no interpolation follows it in the
      // template. A foo interpolation, a selection
      // that is not the root, and the documented
      // dataflow bound stay green, as above.
      const tagTemplateLast34 = (index) =>
        String.raw`\x60` + TAG_TEXT33 +
        String.raw`(?:\$\{[^}]*\}` + TAG_TEXT33 +
        String.raw`){` + index + String.raw`}` +
        String.raw`\$\{\s*\(?\s*${ID_ROOT}\s*\)?\s*\}` +
        TAG_TEXT33 + String.raw`\x60`;
      const extractFirst34 =
        String.raw`(?:\s*\[\s*0\s*\]|` +
        MEMBER('at') + String.raw`\s*\(\s*0\s*\)|` +
        MEMBER('shift') + String.raw`\s*\(\s*\))`;
      const selFirst34 = (name) =>
        String.raw`(?:\k<${name}>\s*\[\s*0\s*\]` +
        String.raw`|\k<${name}>` + MEMBER('shift') +
        String.raw`\s*\(\s*\)` +
        String.raw`|\k<${name}>` + MEMBER('slice') +
        String.raw`\s*\(\s*(?:0\s*)?\)` +
        extractFirst34 +
        String.raw`|\k<${name}>` + MEMBER('concat') +
        String.raw`\s*\(\s*(?:\[\s*\]\s*)?\)` +
        extractFirst34 +
        String.raw`|\bArray` + MEMBER('prototype') +
        MEMBER('at') + MEMBER('call') +
        String.raw`\s*\(\s*\k<${name}>\s*,\s*0\s*\)` +
        String.raw`|\k<${name}>\s*\[\s*0\s*\]` +
        String.raw`\s*(?:\?\?|\|\|)\s*${ID_NAME}` +
        String.raw`|true\s*\?\s*\k<${name}>` +
        String.raw`\s*\[\s*0\s*\]\s*:\s*${ID_NAME}` +
        String.raw`|false\s*\?\s*${ID_NAME}\s*:` +
        String.raw`\s*\k<${name}>\s*\[\s*0\s*\]` +
        String.raw`|\bObject\s*\(\s*\k<${name}>` +
        String.raw`\s*\[\s*0\s*\]\s*\)` +
        String.raw`|\k<${name}>\s*\[\s*0\s*\]` +
        MEMBER('valueOf') + String.raw`\s*\(\s*\)` +
        String.raw`|\[\s*\.\.\.\s*\k<${name}>` +
        String.raw`\s*\]\s*\[\s*0\s*\])`;
      const selLast34 = (name) =>
        String.raw`(?:\k<${name}>` + MEMBER('pop') +
        String.raw`\s*\(\s*\)` +
        String.raw`|\k<${name}>\s*(?:\?\.)?\s*` +
        String.raw`\.\s*at\s*\(\s*-1\s*\)` +
        String.raw`|\k<${name}>` + MEMBER('slice') +
        String.raw`\s*\(\s*(?:0\s*)?\)` +
        MEMBER('pop') + String.raw`\s*\(\s*\)` +
        String.raw`|\k<${name}>` +
        String.raw`(?:` + MEMBER('reverse') + '|' +
        MEMBER('toReversed') + String.raw`)` +
        String.raw`\s*\(\s*\)\s*\[\s*0\s*\]` +
        String.raw`|\bArray` + MEMBER('prototype') +
        String.raw`(?:` + MEMBER('pop') + '|' +
        MEMBER('at') + String.raw`)` + MEMBER('call') +
        String.raw`\s*\(\s*\k<${name}>` +
        String.raw`\s*(?:,\s*-1\s*)?\))`;
      const destructure34 = (name) =>
        String.raw`\{\s*(?:const|let|var)\s*` +
        String.raw`\[\s*(?<dx34>${ID_NAME})\s*\]` +
        String.raw`\s*=\s*\k<${name}>\s*;?\s*` +
        String.raw`return\s+\k<dx34>\s*;?\s*\}`;
      const arrowBody34 = (name, sel, destructure) =>
        String.raw`(?:` + sel +
        String.raw`|\(\s*` + sel + String.raw`\s*\)` +
        String.raw`|\{\s*return\s+` + sel +
        String.raw`\s*;?\s*\}` +
        (destructure
          ? String.raw`|` + destructure34(name) : '') +
        String.raw`)`;
      const returnBody34 = (name, sel, destructure) =>
        String.raw`(?:\{\s*return\s+` + sel +
        String.raw`\s*;?\s*\}` +
        (destructure
          ? String.raw`|` + destructure34(name) : '') +
        String.raw`)`;
      const identityForms33 = [];
      for (const [sel, destructure, template] of [
          [selFirst34('rest'), true,
            tagTemplate33(0)],
          [selLast34('rest'), false,
            tagTemplateLast34(0)],
          [selLast34('rest'), false,
            tagTemplateLast34(1)]]) {
        identityForms33.push(
          String.raw`\(\s*\(\s*${ID_NAME}\s*,\s*` +
            String.raw`\.\.\.(?<rest>${ID_NAME})\s*\)` +
            String.raw`\s*=>\s*` +
            arrowBody34('rest', sel, destructure) +
            String.raw`\s*\)` + template,
          String.raw`\(\s*function\s*(?:${ID_NAME}` +
            String.raw`\s*)?\(\s*${ID_NAME}\s*,\s*` +
            String.raw`\.\.\.(?<rest>${ID_NAME})\s*\)` +
            String.raw`\s*` +
            returnBody34('rest', sel, destructure) +
            String.raw`\s*\)` + template,
          String.raw`\(\s*\{\s*(?<meth>${ID_NAME})` +
            String.raw`\s*\(\s*${ID_NAME}\s*,\s*` +
            String.raw`\.\.\.(?<rest>${ID_NAME})\s*\)` +
            String.raw`\s*` +
            returnBody34('rest', sel, destructure) +
            String.raw`\s*\}\s*\)\s*` +
            String.raw`(?:\?\.)?\s*\.\s*\k<meth>` +
            template,
          String.raw`\(\s*\{\s*(?<meth>${ID_NAME})` +
            String.raw`\s*:\s*\(\s*${ID_NAME}\s*,\s*` +
            String.raw`\.\.\.(?<rest>${ID_NAME})\s*\)` +
            String.raw`\s*=>\s*` +
            arrowBody34('rest', sel, destructure) +
            String.raw`\s*\}\s*\)\s*(?:\?\.)?\s*\.\s*` +
            String.raw`\k<meth>` + template,
          String.raw`\bclass\s+(?<cls>${ID_NAME})` +
            String.raw`\s*\{\s*static\s+` +
            String.raw`(?<meth>${ID_NAME})\s*\(\s*` +
            String.raw`${ID_NAME}\s*,\s*` +
            String.raw`\.\.\.(?<rest>${ID_NAME})\s*\)` +
            String.raw`\s*` +
            returnBody34('rest', sel, destructure) +
            String.raw`\s*\}\s*` +
            String.raw`\k<cls>\s*(?:\?\.)?\s*\.\s*` +
            String.raw`\k<meth>` + template,
          String.raw`\bclass\s+(?<cls>${ID_NAME})` +
            String.raw`\s*\{\s*(?<meth>${ID_NAME})` +
            String.raw`\s*\(\s*${ID_NAME}\s*,\s*` +
            String.raw`\.\.\.(?<rest>${ID_NAME})\s*\)` +
            String.raw`\s*` +
            returnBody34('rest', sel, destructure) +
            String.raw`\s*\}\s*new\s+` +
            String.raw`\k<cls>\s*\(\s*\)\s*(?:\?\.)?` +
            String.raw`\s*\.\s*\k<meth>` + template);
      }
      identityForms33.push(
        // The plain-parameter and direct-rest
        // sisters of the same selection.
        String.raw`\(\s*\(\s*${ID_NAME}\s*,\s*` +
          String.raw`(?<val>${ID_NAME})\s*\)\s*=>\s*` +
          String.raw`(?:\k<val>\s*(?:\?\?|\|\|)` +
          String.raw`\s*${ID_NAME}|true\s*\?\s*` +
          String.raw`\k<val>\s*:\s*${ID_NAME}|` +
          String.raw`\bObject\s*\(\s*\k<val>\s*\)|` +
          String.raw`\k<val>` + MEMBER('valueOf') +
          String.raw`\s*\(\s*\))\s*\)` +
          tagTemplate33(0),
        String.raw`\(\s*\(\s*\.\.\.` +
          String.raw`(?<rest>${ID_NAME})\s*\)\s*=>\s*` +
          arrowBody34('rest', selFirst34('rest'),
            true) +
          String.raw`\s*\)\s*\(\s*${ID_ROOT}\s*` +
          String.raw`(?:,[^()]*)?\)`,
        String.raw`\(\s*\(\s*\.\.\.` +
          String.raw`(?<rest>${ID_NAME})\s*\)\s*=>\s*` +
          arrowBody34('rest', selLast34('rest'),
            false) +
          String.raw`\s*\)\s*\(\s*${ID_ROOT}\s*\)`,
        String.raw`\(\s*\(\s*(?<val>${ID_NAME})` +
          String.raw`\s*\)\s*=>\s*` +
          String.raw`(?:\k<val>\s*(?:\?\?|\|\|)` +
          String.raw`\s*${ID_NAME}|true\s*\?\s*` +
          String.raw`\k<val>\s*:\s*${ID_NAME}|` +
          String.raw`\bObject\s*\(\s*\k<val>\s*\))` +
          String.raw`\s*\)\s*\(\s*${ID_ROOT}\s*\)`);
      for (const index of [0, 1, 2]) {
        const template = tagTemplate33(index);
        identityForms33.push(
          // Tagged template returning its
          // interpolation: arrow, function, literal
          // method (shorthand and arrow property),
          // static and instance class method.
          String.raw`\(\s*\(\s*${ID_NAME}\s*,\s*` +
            String.raw`\.\.\.(?<rest>${ID_NAME})\s*\)` +
            String.raw`\s*=>\s*` +
            indexBody33('rest', index) +
            String.raw`\s*\)` + template,
          String.raw`\(\s*function\s*(?:${ID_NAME}` +
            String.raw`\s*)?\(\s*${ID_NAME}\s*,\s*` +
            String.raw`\.\.\.(?<rest>${ID_NAME})\s*\)` +
            String.raw`\s*\{\s*return\s+\k<rest>` +
            String.raw`\s*\[\s*` + index +
            String.raw`\s*\]\s*;?\s*\}\s*\)` + template,
          String.raw`\(\s*\{\s*(?<meth>${ID_NAME})` +
            String.raw`\s*\(\s*${ID_NAME}\s*,\s*` +
            String.raw`\.\.\.(?<rest>${ID_NAME})\s*\)` +
            String.raw`\s*\{\s*return\s+\k<rest>` +
            String.raw`\s*\[\s*` + index +
            String.raw`\s*\]\s*;?\s*\}\s*\}\s*\)\s*` +
            String.raw`(?:\?\.)?\s*\.\s*\k<meth>` +
            template,
          String.raw`\(\s*\{\s*(?<meth>${ID_NAME})` +
            String.raw`\s*:\s*\(\s*${ID_NAME}\s*,\s*` +
            String.raw`\.\.\.(?<rest>${ID_NAME})\s*\)` +
            String.raw`\s*=>\s*` +
            indexBody33('rest', index) +
            String.raw`\s*\}\s*\)\s*(?:\?\.)?\s*\.\s*` +
            String.raw`\k<meth>` + template,
          String.raw`\bclass\s+(?<cls>${ID_NAME})` +
            String.raw`\s*\{\s*static\s+` +
            String.raw`(?<meth>${ID_NAME})\s*\(\s*` +
            String.raw`${ID_NAME}\s*,\s*` +
            String.raw`\.\.\.(?<rest>${ID_NAME})\s*\)` +
            String.raw`\s*\{\s*return\s+\k<rest>` +
            String.raw`\s*\[\s*` + index +
            String.raw`\s*\]\s*;?\s*\}\s*\}\s*` +
            String.raw`\k<cls>\s*(?:\?\.)?\s*\.\s*` +
            String.raw`\k<meth>` + template,
          String.raw`\bclass\s+(?<cls>${ID_NAME})` +
            String.raw`\s*\{\s*(?<meth>${ID_NAME})` +
            String.raw`\s*\(\s*${ID_NAME}\s*,\s*` +
            String.raw`\.\.\.(?<rest>${ID_NAME})\s*\)` +
            String.raw`\s*\{\s*return\s+\k<rest>` +
            String.raw`\s*\[\s*` + index +
            String.raw`\s*\]\s*;?\s*\}\s*\}\s*new\s+` +
            String.raw`\k<cls>\s*\(\s*\)\s*(?:\?\.)?` +
            String.raw`\s*\.\s*\k<meth>` + template);
      }
      identityForms33.push(
        // The (s, v) => v sister: one value
        // parameter, arrow/function/method/static.
        String.raw`\(\s*\(\s*${ID_NAME}\s*,\s*` +
          String.raw`(?<val>${ID_NAME})\s*\)\s*=>\s*` +
          paramBody33('val') + String.raw`\s*\)` +
          tagTemplate33(0),
        String.raw`\(\s*function\s*(?:${ID_NAME}` +
          String.raw`\s*)?\(\s*${ID_NAME}\s*,\s*` +
          String.raw`(?<val>${ID_NAME})\s*\)\s*\{\s*` +
          String.raw`return\s+\k<val>\s*;?\s*\}\s*\)` +
          tagTemplate33(0),
        String.raw`\(\s*\{\s*(?<meth>${ID_NAME})` +
          String.raw`\s*\(\s*${ID_NAME}\s*,\s*` +
          String.raw`(?<val>${ID_NAME})\s*\)\s*\{\s*` +
          String.raw`return\s+\k<val>\s*;?\s*\}\s*\}` +
          String.raw`\s*\)\s*(?:\?\.)?\s*\.\s*` +
          String.raw`\k<meth>` + tagTemplate33(0),
        String.raw`\bclass\s+(?<cls>${ID_NAME})\s*` +
          String.raw`\{\s*static\s+` +
          String.raw`(?<meth>${ID_NAME})\s*\(\s*` +
          String.raw`${ID_NAME}\s*,\s*` +
          String.raw`(?<val>${ID_NAME})\s*\)\s*\{\s*` +
          String.raw`return\s+\k<val>\s*;?\s*\}\s*\}` +
          String.raw`\s*\k<cls>\s*(?:\?\.)?\s*\.\s*` +
          String.raw`\k<meth>` + tagTemplate33(0),
        // Rest parameter identity invoked in place,
        // direct (index 0 and 1) and through
        // call/apply/bind.
        String.raw`\(\s*\(\s*\.\.\.` +
          String.raw`(?<rest>${ID_NAME})\s*\)\s*=>\s*` +
          indexBody33('rest', 0) +
          String.raw`\s*\)\s*\(\s*${ID_ROOT}\s*` +
          String.raw`(?:,[^()]*)?\)`,
        String.raw`\(\s*\(\s*\.\.\.` +
          String.raw`(?<rest>${ID_NAME})\s*\)\s*=>\s*` +
          indexBody33('rest', 1) +
          String.raw`\s*\)\s*\(\s*[^(),]+\s*,\s*` +
          String.raw`${ID_ROOT}\s*\)`,
        String.raw`\(\s*function\s*(?:${ID_NAME}` +
          String.raw`\s*)?\(\s*\.\.\.` +
          String.raw`(?<rest>${ID_NAME})\s*\)\s*\{\s*` +
          String.raw`return\s+\k<rest>\s*\[\s*0\s*\]` +
          String.raw`\s*;?\s*\}\s*\)\s*\(\s*` +
          String.raw`${ID_ROOT}\s*\)`,
        String.raw`\(\s*\(\s*\.\.\.` +
          String.raw`(?<rest>${ID_NAME})\s*\)\s*=>\s*` +
          indexBody33('rest', 0) + String.raw`\s*\)` +
          MEMBER('call') +
          String.raw`\s*\(\s*(?:null|undefined|this)` +
          String.raw`\s*,\s*${ID_ROOT}\s*\)`,
        String.raw`\(\s*\(\s*\.\.\.` +
          String.raw`(?<rest>${ID_NAME})\s*\)\s*=>\s*` +
          indexBody33('rest', 0) + String.raw`\s*\)` +
          MEMBER('apply') +
          String.raw`\s*\(\s*(?:null|undefined|this)` +
          String.raw`\s*,\s*\[\s*${ID_ROOT}\s*\]\s*\)`,
        String.raw`\(\s*\(\s*\.\.\.` +
          String.raw`(?<rest>${ID_NAME})\s*\)\s*=>\s*` +
          indexBody33('rest', 0) + String.raw`\s*\)` +
          MEMBER('bind') +
          String.raw`\s*\(\s*(?:null|undefined|this)` +
          String.raw`\s*,\s*${ID_ROOT}\s*\)\s*\(\s*\)`,
        // Default parameter identity invoked in
        // place, first and second parameter, arrow
        // and function, and through call/apply/bind.
        String.raw`\(\s*\(\s*(?<param>${ID_NAME})` +
          String.raw`\s*=\s*${ID_ROOT}\s*\)\s*=>\s*` +
          paramBody33('param') +
          String.raw`\s*\)\s*\(\s*(?:undefined\s*)?\)`,
        String.raw`\(\s*\(\s*${ID_NAME}\s*,\s*` +
          String.raw`(?<param>${ID_NAME})\s*=\s*` +
          String.raw`${ID_ROOT}\s*\)\s*=>\s*` +
          paramBody33('param') +
          String.raw`\s*\)\s*\(\s*[^(),]*\)`,
        String.raw`\(\s*function\s*(?:${ID_NAME}` +
          String.raw`\s*)?\(\s*(?<param>${ID_NAME})` +
          String.raw`\s*=\s*${ID_ROOT}\s*\)\s*\{\s*` +
          String.raw`return\s+\k<param>\s*;?\s*\}` +
          String.raw`\s*\)\s*\(\s*\)`,
        String.raw`\(\s*\(\s*(?<param>${ID_NAME})` +
          String.raw`\s*=\s*${ID_ROOT}\s*\)\s*=>\s*` +
          paramBody33('param') + String.raw`\s*\)` +
          MEMBER('call') +
          String.raw`\s*\(\s*(?:null|undefined|this)` +
          String.raw`\s*\)`,
        String.raw`\(\s*\(\s*(?<param>${ID_NAME})` +
          String.raw`\s*=\s*${ID_ROOT}\s*\)\s*=>\s*` +
          paramBody33('param') + String.raw`\s*\)` +
          MEMBER('apply') +
          String.raw`\s*\(\s*(?:null|undefined|this)` +
          String.raw`\s*,\s*\[\s*\]\s*\)`,
        String.raw`\(\s*\(\s*(?<param>${ID_NAME})` +
          String.raw`\s*=\s*${ID_ROOT}\s*\)\s*=>\s*` +
          paramBody33('param') + String.raw`\s*\)` +
          MEMBER('bind') +
          String.raw`\s*\(\s*(?:null|undefined|this)` +
          String.raw`\s*\)\s*\(\s*\)`,
        // Object pattern identity invoked in place:
        // shorthand, renamed and defaulted.
        String.raw`\(\s*\(\s*\{\s*` +
          String.raw`(?<param>${ID_NAME})\s*\}\s*\)` +
          String.raw`\s*=>\s*` + paramBody33('param') +
          String.raw`\s*\)\s*\(\s*\{\s*\k<param>` +
          String.raw`\s*:\s*${ID_ROOT}\s*\}\s*\)`,
        String.raw`\(\s*\(\s*\{\s*` +
          String.raw`(?<key>${ID_NAME})\s*:\s*` +
          String.raw`(?<param>${ID_NAME})\s*\}\s*\)` +
          String.raw`\s*=>\s*` + paramBody33('param') +
          String.raw`\s*\)\s*\(\s*\{\s*\k<key>` +
          String.raw`\s*:\s*${ID_ROOT}\s*\}\s*\)`,
        String.raw`\(\s*\(\s*\{\s*` +
          String.raw`(?<param>${ID_NAME})\s*=\s*` +
          String.raw`${ID_ROOT}\s*\}\s*\)\s*=>\s*` +
          paramBody33('param') +
          String.raw`\s*\)\s*\(\s*\{\s*\}\s*\)`,
        // Array pattern identity invoked in place:
        // first (rest tail allowed), second and
        // defaulted.
        String.raw`\(\s*\(\s*\[\s*` +
          String.raw`(?<param>${ID_NAME})\s*` +
          String.raw`(?:,\s*\.\.\.${ID_NAME}\s*)?\]` +
          String.raw`\s*\)\s*=>\s*` +
          paramBody33('param') +
          String.raw`\s*\)\s*\(\s*\[\s*${ID_ROOT}` +
          String.raw`\s*(?:,[^\]]*)?\]\s*\)`,
        String.raw`\(\s*\(\s*\[\s*,\s*` +
          String.raw`(?<param>${ID_NAME})\s*\]\s*\)` +
          String.raw`\s*=>\s*` + paramBody33('param') +
          String.raw`\s*\)\s*\(\s*\[\s*[^,\]]+\s*,` +
          String.raw`\s*${ID_ROOT}\s*\]\s*\)`,
        String.raw`\(\s*\(\s*\[\s*` +
          String.raw`(?<param>${ID_NAME})\s*=\s*` +
          String.raw`${ID_ROOT}\s*\]\s*\)\s*=>\s*` +
          paramBody33('param') +
          String.raw`\s*\)\s*\(\s*\[\s*\]\s*\)`);
      for (const pattern of identityForms33) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          judgeUnwrapped(m.groups.root,
            m.index + m[0].length);
        }
      }
      // Array.prototype.at/slice.call (and the
      // apply sisters) on a literal array: the
      // prototype method borrowed in place, where
      // [window].at(0)/[window].slice()[0] were
      // already judged. Only an index/start that
      // resolves to the root element counts.
      const ARRAY_PROTO33 =
        String.raw`\bArray` + MEMBER('prototype');
      for (const [pattern, target, length] of [
          [ARRAY_PROTO33 + MEMBER('at') +
            MEMBER('call') +
            String.raw`\s*\(\s*\[\s*${ID_ROOT}\s*,?` +
            String.raw`\s*\]\s*(?:,\s*(?:0|-1))?` +
            String.raw`\s*\)`, -1, -1],
          [ARRAY_PROTO33 + MEMBER('at') +
            MEMBER('call') +
            String.raw`\s*\(\s*\[\s*0\s*,\s*` +
            String.raw`${ID_ROOT}\s*\]\s*,\s*` +
            String.raw`(?:1|-1)\s*\)`, -1, -1],
          [ARRAY_PROTO33 + MEMBER('at') +
            MEMBER('apply') +
            String.raw`\s*\(\s*\[\s*${ID_ROOT}\s*\]` +
            String.raw`\s*,\s*\[\s*(?:0|-1)?\s*\]` +
            String.raw`\s*\)`, -1, -1],
          [ARRAY_PROTO33 + MEMBER('slice') +
            MEMBER('call') +
            String.raw`\s*\(\s*\[\s*${ID_ROOT}\s*,?` +
            String.raw`\s*\]\s*(?:,\s*0)?\s*\)`, 0, 1],
          [ARRAY_PROTO33 + MEMBER('slice') +
            MEMBER('call') +
            String.raw`\s*\(\s*\[\s*0\s*,\s*` +
            String.raw`${ID_ROOT}\s*\]\s*\)`, 1, 2],
          [ARRAY_PROTO33 + MEMBER('slice') +
            MEMBER('call') +
            String.raw`\s*\(\s*\[\s*0\s*,\s*` +
            String.raw`${ID_ROOT}\s*\]\s*,\s*1\s*\)`,
            0, 1],
          [ARRAY_PROTO33 + MEMBER('slice') +
            MEMBER('apply') +
            String.raw`\s*\(\s*\[\s*${ID_ROOT}\s*\]` +
            String.raw`\s*,\s*\[\s*(?:0)?\s*\]\s*\)`,
            0, 1]]) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          if (target === -1) {
            judgeUnwrapped(m.groups.root,
              m.index + m[0].length);
          } else {
            const extracted = extractionEnd(
              m.index + m[0].length, target, length);
            if (extracted !== -1) {
              judgeUnwrapped(m.groups.root, extracted);
            }
          }
        }
      }
      // Function.prototype.call/apply.call (and the
      // call.apply/apply.apply sisters) on a literal
      // identity: the borrowed call invokes the
      // identity with the root in place.
      const IDENTITY_FN33 =
        String.raw`(?:\(\s*(?<param>${ID_NAME})\s*\)` +
        String.raw`\s*=>\s*(?:\(\s*\k<param>\s*\)|` +
        String.raw`\k<param>)|(?<param2>${ID_NAME})` +
        String.raw`\s*=>\s*\k<param2>|function\s*` +
        String.raw`(?:${ID_NAME}\s*)?\(\s*` +
        String.raw`(?<param3>${ID_NAME})\s*\)\s*\{\s*` +
        String.raw`return\s+\k<param3>\s*;?\s*\}|` +
        String.raw`\(\s*(?<param4>${ID_NAME})\s*\)` +
        String.raw`\s*=>\s*\{\s*return\s+\k<param4>` +
        String.raw`\s*;?\s*\})`;
      const FUNCTION_PROTO33 =
        String.raw`\bFunction` + MEMBER('prototype');
      const THIS_ARG33 =
        String.raw`(?:null|undefined|this)`;
      for (const pattern of [
          FUNCTION_PROTO33 + MEMBER('call') +
            MEMBER('call') +
            String.raw`\s*\(\s*\(?\s*` + IDENTITY_FN33 +
            String.raw`\s*\)?\s*,\s*` + THIS_ARG33 +
            String.raw`\s*,\s*${ID_ROOT}\s*\)`,
          FUNCTION_PROTO33 + MEMBER('apply') +
            MEMBER('call') +
            String.raw`\s*\(\s*\(?\s*` + IDENTITY_FN33 +
            String.raw`\s*\)?\s*,\s*` + THIS_ARG33 +
            String.raw`\s*,\s*\[\s*${ID_ROOT}\s*\]` +
            String.raw`\s*\)`,
          FUNCTION_PROTO33 + MEMBER('call') +
            MEMBER('apply') +
            String.raw`\s*\(\s*\(?\s*` + IDENTITY_FN33 +
            String.raw`\s*\)?\s*,\s*\[\s*` +
            THIS_ARG33 + String.raw`\s*,\s*` +
            String.raw`${ID_ROOT}\s*\]\s*\)`,
          FUNCTION_PROTO33 + MEMBER('apply') +
            MEMBER('apply') +
            String.raw`\s*\(\s*\(?\s*` + IDENTITY_FN33 +
            String.raw`\s*\)?\s*,\s*\[\s*` +
            THIS_ARG33 + String.raw`\s*,\s*\[\s*` +
            String.raw`${ID_ROOT}\s*\]\s*\]\s*\)`]) {
        for (const m of text.matchAll(
            new RegExp(pattern, 'g'))) {
          if (!prevCharOk(m.index, false)) continue;
          judgeUnwrapped(m.groups.root,
            m.index + m[0].length);
        }
      }
      // Bare location assignment navigates (location =
      // u, location += u, inside a plain function too);
      // a declaration, the shipped parameter
      // reassignment, a generic obj.location = u and a
      // label stay green.
      for (const m of text.matchAll(/\blocation\b/g)) {
        let j = m.index - 1;
        while (j >= 0 && /\s/.test(text[j])) j--;
        if (text[j] === '.' || text[j] === "'" ||
            text[j] === '"' || text[j] === '`') {
          continue;
        }
        if (/\b(?:var|let|const)\s+$/
            .test(text.slice(0, m.index))) {
          continue;
        }
        if (inLocationParamScope(m.index)) continue;
        if (assignmentAt(m.index + m[0].length)) {
          formNetwork = true;
        }
      }
    }
    if (formNetwork) {
      problems.push(name + ' uses a form-shaped network ' +
        'API (open/location/createElement/setAttribute)');
    }
    if (formDecoder) {
      problems.push(name + ' uses a form-shaped decoder/' +
        'evaluator API (string timer/WebAssembly)');
    }
    if (formSink) {
      problems.push(name + ' uses a form-shaped HTML ' +
        'sink (document.write/innerHTML/setAttribute)');
    }
    for (const m of source.matchAll(
        /\[\s*((?:['"`][^\]]*?['"`]\s*\+?\s*)+)\]/g)) {
      const joined = literalBodiesOf(m[1]).join('');
      if (NETWORK_NAMES.has(joined)) {
        problems.push(name + " computed access ['" +
          joined + "'] reaches a banned API");
      }
    }
    if (/\b(?:window|globalThis|self|navigator|document)\s*(?:\?\.)?\s*\[\s*(?![\d'"`+\]])[^\]]/.test(source) ||
        /\b(?:window|globalThis|self|navigator|document)\s*(?:\?\.)?\s*\[\s*`[^`]*\$\{/.test(source)) {
      problems.push(name + ' computed access on a ' +
        'global receiver with a non-literal key');
    }
    for (const m of source.matchAll(
        /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*((?:(?:`(?:[^`\\]|\$\{[^}]*\})*`|'[^']*'|"[^"]*")\s*\+?\s*)+)/g)) {
      if (NETWORK_NAMES.has(literalBodiesOf(m[2]).join('')) &&
          new RegExp('\\[\\s*' +
            m[1].replace(/\$/g, '\\$') + '\\s*\\]')
            .test(source)) {
        problems.push(name + ' variable bound to a ' +
          'banned name used as a bracket key');
      }
    }
    // Reflect indirection to the same names, and the
    // Object descriptor spelling of the same key
    // position (offline keyMethodFlagged).
    for (const m of source.matchAll(
        /\b(?:Reflect\s*\.\s*(?:get|apply)|Object\s*\.\s*getOwnPropertyDescriptor)\s*\(([^)]*)\)/g)) {
      const parts = literalBodiesOf(m[1]);
      if (parts.some((p) => NETWORK_NAMES.has(p)) ||
          NETWORK_NAMES.has(parts.join(''))) {
        problems.push(name + ' Reflect/Object access ' +
          'reaches a banned API');
      }
    }
    if (/\bReflect\s*\./.test(source)) {
      problems.push(name + ' uses Reflect — unreviewed ' +
        'indirection in the offline frontend');
    }
  }
  return problems;
}

test('src carries no HTML/offline evasions (بسيط CI)', () => {
  const problems = [];
  for (const entry of fs.readdirSync(path.join(root, 'src'),
      { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!/\.(?:html|js)$/.test(entry.name)) continue;
    problems.push(...srcEvasionProblems(
      'src/' + entry.name, read('src/' + entry.name)));
  }
  assert.deepEqual(problems, [], 'src evasion surface drifted');
});

test('evasion gate catches base/srcdoc/computed fetch (synthetic)', () => {
  for (const [name, bad] of [
    ['src/x.html', '<base href="https://evil.example/">'],
    ['src/x.html', '<iframe srcdoc="hi"></iframe>'],
    ['src/x.html',
      '<iframe srcdoc="&lt;script src=https://evil.example/x.js&gt;"></iframe>'],
    ['src/x.html',
      '<script src="&#104;ttps://evil.example/x.js"></script>'],
    ['src/x.html', '<meta http-equiv="refresh" content="0;url=https://evil.example/">'],
    ['src/x.js', "window['fet' + 'ch']('https://evil.example/');"],
    ['src/x.js', 'globalThis["fetch"]("https://evil.example/");'],
    ['src/x.js', "window[`fetch`]('https://evil.example/');"],
    ['src/x.js', "Reflect.get(window, 'fetch')('https://evil.example/');"],
    ['src/x.js', "const f = Reflect.get(window, 'fet' + 'ch');"],
    ['src/x.js', "navigator['send' + 'Beacon']('https://evil.example/');"],
    ['src/x.js', "window['ev' + 'al']('1');"],
    // Round-15 بسيط CI: escape/variable offline evasions.
    ['src/x.js', "window['fet\\u0063h']('https://evil.example/');"],
    ['src/x.js', "const k = 'fetch'; window[k]('https://evil.example/');"],
    ['src/x.js', "const k = 'fetch'; obj[k]('https://evil.example/');"],
    ['src/x.js', "globalThis[k]('https://evil.example/');"],
    // Round-16 بسيط CI: identity escapes / line
    // continuation in the key spell fetch/eval.
    ['src/x.js', "window['fet\\ch'](u);"],
    ['src/x.js', "window['fetc\\h'](u);"],
    ['src/x.js', "window['fet\\\nch'](u);"],
    ['src/x.js', "window['fet\\\r\nch'](u);"],
    ['src/x.js', "obj['fet\\ch'](u);"],
    ['src/x.js', "const k = 'fet\\ch'; obj[k](u);"],
    ['src/x.js', "window['ev\\al'](x);"],
    // Round-16 بسيط CI: comment between name and paren.
    ['src/x.js',
      "import/*x*/('data:text/javascript;base64,AA==');"],
    ['src/x.js', "import /*x*/ ('./x.js');"],
    ['src/x.js', 'new Worker /*x*/ (u);'],
    ['src/x.js', 'new Worker/*x*/(u);'],
    ['src/x.js', 'Function /*x*/ ("return 1")();'],
    ['src/x.js', 'atob /*x*/ (s);'],
    ['src/x.js', 'atob/*x*/(s);']
  ]) {
    assert.ok(srcEvasionProblems(name, bad).length > 0,
      'evasion must fail: ' + bad);
  }
  for (const [name, clean] of [
    ['src/x.html', '<script src="logic.js"></script>'],
    ['src/x.js', "const x = obj['settings'];"],
    ['src/x.js', 'window.addEventListener("load", init);'],
    ['src/x.js', 'const x = pair[0]; const y = days[d];'],
    // Round-16 legitimate controls: prose import,
    // lookalike names, typeof checks, plain labels,
    // an identity escape spelling no banned name.
    ['src/x.js',
      '// Settings import (round-7): counter unchanged'],
    ['src/x.js', 'evaluate(x); obj.evaluate();'],
    ['src/x.js', "const ok = typeof eval === 'function';"],
    ['src/x.js',
      "const ok = typeof Function !== 'undefined';"],
    ['src/x.js', "const label = 'eval';"],
    ['src/x.js',
      "const s = 'fet\\ch is prose in a plain string';"],
    ['src/x.js', "const s = 'l\\'adhan'; el.textContent = s;"]
  ]) {
    assert.deepEqual(srcEvasionProblems(name, clean), [],
      'clean source must pass: ' + clean);
  }
});

test('evasion twin catches round-22 offline names ' +
    '(synthetic)', () => {
  // The round-22 offline list as it stands in
  // tests/offline.test.js: spaced dynamic import,
  // WebTransport, fetchLater, createElement of a
  // loading element, window.open, location
  // navigation, a string first timer argument,
  // unescape, WebAssembly.instantiate, and the sink
  // additions setHTMLUnsafe/srcdoc. Every spelling
  // offline's round-22 test names must fail here too.
  for (const code of [
    'import (u);',
    'import\n(u);',
    'const m = await import (u);',
    'new WebTransport(u);',
    'fetchLater(u);',
    'navigator.fetchLater(u);',
    'fetchLater?.(u);',
    "navigator['fetchLater'](u);",
    "navigator['fetch' + 'Later'](u);",
    'const f = fetchLater;',
    'const W = WebTransport;',
    'window.WebTransport;',
    "Reflect.get(window, 'fetchLater')(u);",
    "Reflect.get(window, 'Web' + 'Transport');",
    'if (x) fetchLater.call(null, u);',
    "if (x) fetchLater['ca' + 'll'](null, u);",
    'if (x) fetchLater`u`;',
    "document.createElement('script');",
    "document.createElement('iframe');",
    "document.createElement('object');",
    "document.createElement('embed');",
    "document.createElement('SCRIPT');",
    'document.createElement(`script`);',
    "document.createElement('scr' + 'ipt');",
    "const k = 'script'; document.createElement(k);",
    "document['createElement']('script');",
    "document.createElementNS(ns, 'script');",
    '(document.createElement)(' + "'iframe');",
    'window.open(u);',
    'window?.open(u);',
    "window['open'](u);",
    "window['op' + 'en'](u);",
    '(window).open(u);',
    'globalThis.window.open(u);',
    'const o = window.open;',
    'location.assign(u);',
    'location.replace(u);',
    'location.href = u;',
    'location.href += u;',
    'window.location.assign(u);',
    'document.location.replace(u);',
    "location['assign'](u);",
    "location['hr' + 'ef'] = u;",
    '(location).assign(u);',
    "setTimeout('x()', 0);",
    'setInterval(`x()`, 0);',
    "window.setTimeout('x()', 0);",
    "setTimeout?.('x()', 0);",
    "setTimeout('x' + '()', 0);",
    "const s = 'x()'; setTimeout(s, 0);",
    "setTimeout(String('x()'), 0);",
    'setTimeout`x()`;',
    "unescape('%75');",
    'window.unescape(s);',
    "window['unescape'](s);",
    "window['un' + 'escape'](s);",
    'const u2 = unescape;',
    "Reflect.get(window, 'unescape')(s);",
    'if (x) unescape`s`;',
    'WebAssembly.instantiate(bytes);',
    'WebAssembly.instantiateStreaming(response);',
    'window.WebAssembly.instantiate(bytes);',
    "WebAssembly['instantiate'](bytes);",
    "WebAssembly['instan' + 'tiate'](bytes);",
    'el.setHTMLUnsafe(x);',
    'shadow.setHTMLUnsafe(x);',
    'el.setHTMLUnsafe?.(x);',
    "el['setHTMLUnsafe'](x);",
    "el['setHTML' + 'Unsafe'](x);",
    "const k = 'setHTMLUnsafe'; el[k](x);",
    "Reflect.get(el, 'setHTMLUnsafe')(x);",
    'iframe.srcdoc = x;',
    "iframe['srcdoc'] = x;",
    "iframe['src' + 'doc'] = x;",
    "const k = 'srcdoc'; iframe[k] = x;",
    "Reflect.set(iframe, 'srcdoc', x);",
    // Comment gaps and template-compound spellings of
    // the same forms, as offline's placeholder scan
    // judges them.
    'window /*x*/ .open(u);',
    "window[`op${'en'}`](u);",
    "navigator[`fetch${'Later'}`](u);",
    "const k = `fetch${'Later'}`; navigator[k](u);",
    "document.createElement /*x*/ ('script');",
    'document.createElement(`scr${\'ipt\'}`);',
    "const k = `scr${'ipt'}`; document.createElement(k);",
    "setTimeout /*x*/ ('x()', 0);",
    'WebAssembly /*x*/ .instantiate(bytes);',
    'el /*x*/ .setHTMLUnsafe(x);'
  ]) {
    assert.ok(srcEvasionProblems('src/x.js', code).length > 0,
      'round-22 evasion must fail: ' + JSON.stringify(code));
  }
  // Legitimate controls stay green, as offline judges
  // them: timers with a function, location reads,
  // safe createElement names (including the shipped
  // a/input/label/option), generic receivers, prose,
  // labels and typeof checks.
  for (const code of [
    'setTimeout(function () { tick(); }, 0);',
    'setInterval(refreshState, 3600000);',
    'setTimeout(() => tick(), 0);',
    'var timers = { set: setTimeout, clear: clearTimeout };',
    'const q = new URLSearchParams(location.search);',
    'const here = location.href;',
    'if (location.href === x) tick();',
    "if (location.kind === 'coords') tick();",
    // Round-23: bare location = u navigates; only the
    // shipped parameter reassignment stays green.
    'function syncLocation(location) { ' +
      'location = Object.assign({}, location, { a: 1 }); }',
    'obj.location.assign(u);',
    'obj.open(u);',
    'obj.window.open(u);',
    'if (window.closed) tick();',
    "document.createElement('div');",
    "document.createElement('span');",
    "document.createElement('button');",
    "document.createElement('p');",
    "document.createElement('a');",
    "document.createElement('input');",
    "document.createElement('label');",
    "document.createElement('option');",
    'a.href = URL.createObjectURL(blob);',
    '// import (round-7 #6) is prose\n' +
      '// WebTransport and fetchLater are banned names\n' +
      'el.textContent = x;',
    "const a = 'fetchLater'; const b = 'WebTransport';",
    "const c = 'window.open'; " +
      "const d = 'location.assign';",
    "const e = 'unescape'; " +
      "const f = 'WebAssembly.instantiate';",
    "const g = 'import (u)'; el.textContent = g;",
    "import x from './x.js';",
    "import './x.js';",
    'typeof fetchLater; typeof WebTransport; ' +
      'typeof unescape;',
    'fetchLaterCount(); WebTransportation();',
    "const label = 'srcdoc'; el.textContent = label;",
    "const label = 'setHTMLUnsafe'; " +
      'el.textContent = label;',
    '// setHTMLUnsafe and srcdoc are banned forms\n' +
      'el.textContent = x;',
    'el.textContent = x; shadow.textContent = x;',
    "Object.getOwnPropertyDescriptor(el, 'textContent');"
  ]) {
    assert.deepEqual(srcEvasionProblems('src/x.js', code), [],
      'legitimate spelling must pass: ' +
      JSON.stringify(code));
  }
});

test('evasion twin catches round-23 offline names ' +
    '(synthetic)', () => {
  // The round-23 offline list as it stands in
  // tests/offline.test.js (bare/global/wrapped
  // navigation, loading elements and constructors,
  // wrapped string timer and WebAssembly execution,
  // wrapped document/Reflect innerHTML), in its
  // compound/bound/Reflect spellings where this regex
  // twin can spell them. Every form must fail here
  // too; the shipped legitimate spellings below stay
  // green.
  for (const code of [
    // Navigation: bare/global/wrapped open.
    'open(u);',
    'open (u);',
    'open(u + v);',
    'open(u - v);',
    'open(u / v);',
    'open(...args);',
    'open?.(u);',
    'open`u`;',
    'globalThis.open(u);',
    'self.open(u);',
    "globalThis['op' + 'en'](u);",
    "const k = 'open'; self[k](u);",
    '[window][0].open(u);',
    '(0, window).open(u);',
    '[globalThis][0].open(u);',
    '[window,][0].open(u);',
    '[0, window][1].open(u);',
    '((window)).open(u);',
    "[window][0]['op' + 'en'](u);",
    // Navigation: assigning location itself and
    // wrapped location receivers.
    'location = u;',
    'location += u;',
    'location = Object.assign({}, location, { a: 1 });',
    'window.location = u;',
    'globalThis.location = u;',
    'self.location = u;',
    'document.location = u;',
    "window['loc' + 'ation'] = u;",
    "const k = 'location'; window[k] = u;",
    '[window][0].location = u;',
    '[location][0].assign(u);',
    '(0, location).replace(u);',
    '[window][0].location.assign(u);',
    '[window.location][0].href = u;',
    '[location][0].href = u;',
    "location['ass' + 'ign'](u);",
    "const k = 'assign'; location[k](u);",
    'function go() { location = u; }',
    // Navigation through Reflect, compound/bound key
    // and wrapped Reflect included.
    "Reflect.get(window, 'op' + 'en')(u);",
    "[Reflect][0].get(window, 'open')(u);",
    "(0, Reflect).get(window, 'op' + 'en')(u);",
    "Reflect.set(window, 'location', u);",
    "[Reflect][0].set(window, 'loc' + 'ation', u);",
    "Reflect.get(location, 'assign')(u);",
    "const k = 'open'; [Reflect][0].get(window, k)(u);",
    "const m = 'get'; Reflect[m](window, 'open')(u);",
    "[Reflect][0].get([window][0], 'open')(u);",
    "const m = 'set'; [Reflect][0][m](el, 'innerHTML', x);",
    "[Reflect][0].get(Document.prototype, 'write')(x);",
    // Loading elements beyond script/iframe/object/
    // embed, through createElement call/bind/apply/NS
    // and compound/bound method and argument.
    "document.createElement('link');",
    "document.createElement('img');",
    "document.createElement('audio');",
    "document.createElement('video');",
    "document.createElement('source');",
    "document.createElement('track');",
    "document.createElement('base');",
    "document.createElement('form');",
    "document.createElement('meta');",
    "document.createElementNS(ns, 'img');",
    "document.createElement.call(document, 'script');",
    "document.createElement.bind(document, 'script')();",
    "document.createElement.bind(document, 'script');",
    "document.createElement.apply(document, ['img']);",
    "document.createElementNS.call(document, ns, 'img');",
    "document.createElementNS.bind(document, ns, 'img')();",
    "document.createElementNS.apply(document, [ns, 'img']);",
    "document['create' + 'Element']('link');",
    "const m = 'createElement'; document[m]('img');",
    "const m = 'createElement'; " +
      "document[m].call(document, 'img');",
    "const k = 'img'; document.createElement(k);",
    "document.createElement('im' + 'g');",
    'document.createElement(`img`);',
    "document.createElement(...['img']);",
    // Loading constructors and loading-element
    // attribute assignment.
    'new Image();',
    'new Image(u);',
    'new window.Image();',
    'new globalThis.Image(u);',
    'new [window][0].Image();',
    'new Audio(u);',
    'new window.Audio(u);',
    'new globalThis.Audio(u);',
    'img.src = u;',
    'script.src = u;',
    'iframe.src = u;',
    'embed.src = u;',
    'source.src = u;',
    'track.src = u;',
    'video.src = u;',
    'video.poster = u;',
    'object.data = u;',
    'link.href = u;',
    'base.href = u;',
    'form.action = u;',
    '[img][0].src = u;',
    "img['sr' + 'c'] = u;",
    "const k = 'src'; img[k] = u;",
    '(link).href = u;',
    // setAttribute('src'|'href', u), compound/bound
    // name and call/bind/apply/NS spellings.
    "el.setAttribute('src', u);",
    "el.setAttribute('href', u);",
    "el.setAttribute('sr' + 'c', u);",
    "const k = 'href'; el.setAttribute(k, u);",
    "el['set' + 'Attribute']('src', u);",
    "const m = 'setAttribute'; el[m]('href', u);",
    "el.setAttribute.call(el, 'src', u);",
    "el.setAttribute.bind(el, 'src', u)();",
    "el.setAttribute.apply(el, ['href', u]);",
    "el.setAttributeNS(ns, 'src', u);",
    // Execution: grouped/spread/wrapped/call/bind/
    // apply string timer, DOMString conversions.
    "setTimeout(('x()'), 0);",
    "setInterval(('x()'), 0);",
    "setTimeout(...['x()', 0]);",
    "[setTimeout][0]('x()', 0);",
    "[setInterval][0]('x()', 0);",
    "(0, setTimeout)('x()', 0);",
    "setTimeout.call(null, 'x()', 0);",
    "setTimeout.bind(null, 'x()', 0)();",
    "setTimeout.bind(null, 'x()', 0);",
    "setTimeout.apply(null, ['x()', 0]);",
    "setTimeout(new String('x()'), 0);",
    "setTimeout(['x()'], 0);",
    "const s = 'x()'; setTimeout.call(null, s, 0);",
    "const s = 'x()'; setTimeout(...[s, 0]);",
    "window['set' + 'Timeout']('x()', 0);",
    // Execution: WebAssembly compile/Module/Instance,
    // wrapped/compound/bound/Reflect spellings.
    'new WebAssembly.Instance(' +
      'new WebAssembly.Module(bytes));',
    'WebAssembly.compile(bytes);',
    'WebAssembly.compileStreaming(response);',
    "WebAssembly['Mod' + 'ule'](bytes);",
    "const k = 'compile'; WebAssembly[k](bytes);",
    '[WebAssembly][0].instantiate(bytes);',
    '[WebAssembly][0].compile(bytes);',
    '(0, WebAssembly).compile(bytes);',
    'window.WebAssembly.compile(bytes);',
    "Reflect.get(WebAssembly, 'compile')(bytes);",
    "[Reflect][0].get(WebAssembly, 'comp' + 'ile')(bytes);",
    // innerHTML family by wrapping: document.write and
    // Document.prototype.write member chains.
    '[document][0].write(x);',
    "[document][0]['write'](x);",
    'document.write(x);',
    'document.writeln(x);',
    '(document).write(x);',
    "document['wr' + 'ite'](x);",
    "const k = 'write'; document[k](x);",
    '(Document.prototype).write.call(document, x);',
    '((Document.prototype)).write(x);',
    '(Document).prototype.write(x);',
    "Document['prototype'].write(x);",
    "Document['proto' + 'type']['write'](x);",
    '((Document)).prototype.write.call(document, x);',
    'Document.prototype.writeln(x);',
    "const p = 'prototype'; Document[p].write(x);",
    // innerHTML through Reflect/Object, wrapped target
    // and wrapped Reflect included, and the fetch/eval
    // Reflect twins.
    "Reflect.get([document][0], 'write')(x);",
    "Reflect.get((0, document), 'write')(x);",
    "[Reflect][0].get(document, 'wr' + 'ite')(x);",
    "[Reflect][0].set(el, 'innerHTML', x);",
    "(0, Reflect).set(el, 'inner' + 'HTML', x);",
    "const k = 'innerHTML'; [Reflect][0].set(el, k, x);",
    '[Object][0].getOwnPropertyDescriptor(' +
      "Element.prototype, 'innerHTML');",
    '(0, Object).getOwnPropertyDescriptor(' +
      "Element.prototype, 'innerHTML');",
    "[Reflect][0].get(window, 'fetch')(u);",
    "(0, Reflect).get(window, 'fetch')(u);",
    "[Reflect][0].get(window, 'eval')(x);",
    "(0, Reflect).get(window, 'eval')(x);",
    "const k = 'fetch'; [Reflect][0].get(window, k)(u);",
    "const k = 'eval'; [Reflect][0].get(window, k)(x);",
    "Reflect['ge' + 't'](window, 'fetch')(u);",
    'el.innerHTML = x;',
    "el['inner' + 'HTML'] = x;",
    "const k = 'innerHTML'; el[k] = x;",
    // setAttribute sink attributes, compound/bound
    // name and call/bind/apply/NS spellings.
    "el.setAttribute('srcdoc', x);",
    "el.setAttribute('onclick', 'x()');",
    "el.setAttribute('onerror', 'x()');",
    "el['set' + 'Attribute']('src' + 'doc', x);",
    "el.setAttribute.call(el, 'srcdoc', x);",
    "el.setAttribute.bind(el, 'onclick', 'x()')();",
    "el.setAttribute.apply(el, ['srcdoc', x]);",
    "el.setAttributeNS(ns, 'onclick', 'x()');",
    "const k = 'onclick'; el.setAttribute(k, 'x()');"
  ]) {
    assert.ok(srcEvasionProblems('src/x.js', code).length > 0,
      'round-23 evasion must fail: ' + JSON.stringify(code));
  }
  // Legitimate controls stay green, as offline judges
  // them and as shipped: new Audio() with no argument
  // and its local catalog src, the export blob href,
  // createElement('a'/'input') and the other safe
  // names, a function timer argument in every chain
  // spelling, WebAssembly.validate, location reads and
  // the parameter reassignment, generic receivers,
  // shipped setAttribute names, labels and prose.
  for (const code of [
    'adhanAudio = new Audio();',
    'new window.Audio();',
    'audio.src = muezzin.regular;',
    'a.href = URL.createObjectURL(blob);',
    "document.createElement('a');",
    "document.createElement('input');",
    "document.createElement('div');",
    "document.createElement('span');",
    "document.createElement('button');",
    "document.createElement('p');",
    "document.createElement('label');",
    "document.createElement('option');",
    "document.createElement.call(document, 'div');",
    "document.createElement.bind(document, 'div')();",
    "document.createElement.apply(document, ['div']);",
    'setTimeout(function () { tick(); }, 0);',
    'setTimeout(tick, 0);',
    'setTimeout.call(null, tick, 0);',
    'setTimeout.bind(null, tick, 0);',
    'setInterval(refreshState, 3600000);',
    'WebAssembly.validate(bytes);',
    'obj.WebAssembly.compile(bytes);',
    "const label = 'compile'; el.textContent = label;",
    'obj.open(u);',
    'obj.location.assign(u);',
    'const q = new URLSearchParams(location.search);',
    'const here = location.href;',
    'if (location.href === x) tick();',
    'function syncLocation(location) { ' +
      'location = Object.assign({}, location, {}); }',
    'const f = (location) => { ' +
      'location = Object.assign({}, location, {}); };',
    'var location = x;',
    "const label = 'open(u)'; el.textContent = label;",
    '// while open (a\n// position) is prose\n' +
      'el.textContent = x;',
    '// open (round-7 #6) is prose\nel.textContent = x;',
    '// stays open (non-modal) is prose\n' +
      'el.textContent = x;',
    'obj.write(x);',
    '[obj][0].write(x);',
    'el.textContent = x;',
    "el.setAttribute('aria-label', x);",
    "el.setAttribute('role', 'status');",
    "el.setAttributeNS(ns, 'aria-label', x);",
    "const label = 'srcdoc'; el.textContent = label;",
    "const label = 'onclick'; el.textContent = label;",
    "const label = 'img'; el.textContent = label;",
    'obj.src = u;',
    'const here = link.href;',
    'const here = form.action;',
    'const here = img.src;',
    "Object.getOwnPropertyDescriptor(el, 'textContent');",
    "[Reflect][0].get(el, 'textContent');",
    "[Reflect][0].get(obj, 'open');",
    "[Object][0].getOwnPropertyDescriptor(el, 'textContent');"
  ]) {
    assert.deepEqual(srcEvasionProblems('src/x.js', code), [],
      'legitimate spelling must pass: ' +
      JSON.stringify(code));
  }
  // Documented twin bound: no placeholder scanner, so
  // a comment spelling an exact call form flags here
  // where offline stays green. The shipped tree
  // carries no such comment.
  for (const code of [
    '// open(u)\nel.textContent = x;',
    "// document.createElement('img')\n" +
      'el.textContent = x;'
  ]) {
    assert.ok(srcEvasionProblems('src/x.js', code).length > 0,
      'comment call form flags in the twin (bound): ' +
      JSON.stringify(code));
  }
});

test('evasion twin catches round-24 offline names ' +
    '(round-25 riding mirror, synthetic)', () => {
  // The eight forms the round-25 gates audit named,
  // with their compound/bound/bracket sisters where
  // this regex twin can spell them.
  for (const code of [
    // img.srcset=u and sisters.
    'img.srcset = u;',
    'source.srcset = u;',
    "img['src' + 'set'] = u;",
    "const k = 'srcset'; img[k] = u;",
    '[img][0].srcset = u;',
    '[img].at(0).srcset = u;',
    'input.src = u;',
    'area.href = u;',
    'button.formAction = u;',
    'body.background = u;',
    // open.call(null, u) and sisters.
    'open.call(null, u);',
    'open.apply(null, [u]);',
    'open.bind(null, u)();',
    "open['ca' + 'll'](null, u);",
    // [window].at(0).open(u) and sisters.
    '[window].at(0).open(u);',
    '[window].at().open(u);',
    '[window].at(-1).open(u);',
    '[0, window].at(1).open(u);',
    "[window].at(0)['op' + 'en'](u);",
    '[globalThis].at(0).open(u);',
    '[location].at(0).assign(u);',
    '[document].at(0).write(x);',
    // caches.open(…).add(u) and sisters.
    "caches.open('x').then(c => c.add(u));",
    "caches.open('x').then(c => c.addAll([u]));",
    "window.caches.open('x');",
    "globalThis['caches'].open('x');",
    "globalThis['ca' + 'ches'].open('x');",
    // new globalThis['Image']() and sisters.
    "new globalThis['Image']();",
    "new window['Image']();",
    "new globalThis['Im' + 'age']();",
    "const k = 'Image'; new globalThis[k]();",
    "new globalThis['Audio'](u);",
    // setAttribute('poster', u) and sisters.
    "el.setAttribute('poster', u);",
    "el.setAttribute('srcset', u);",
    "el.setAttribute('data', u);",
    "el.setAttribute('action', u);",
    "el.setAttribute('formaction', u);",
    "el.setAttribute('background', u);",
    "el.setAttribute('ping', u);",
    "el.setAttribute('xlink:href', u);",
    "el.setAttribute('pos' + 'ter', u);",
    "el.setAttributeNS(ns, 'poster', u);",
    // setTimeout({toString:…}, 0) and sisters.
    "setTimeout({toString: () => 'x()'}, 0);",
    "setTimeout({valueOf: () => 'x()'}, 0);",
    'setTimeout({[Symbol.toPrimitive]: ' +
      "() => 'x()'}, 0);",
    'setInterval({toString() { return "x()"; }}, 0);',
    'setTimeout(String.raw`x()`, 0);',
    // document.createAttribute('onclick') and sisters.
    "document.createAttribute('onclick');",
    "document.createAttribute('onerror');",
    "document.createAttribute('srcdoc');",
    "document.createAttribute('src');",
    "document.createAttribute('poster');",
    "document['create' + 'Attribute']('onclick');",
    "document.createAttributeNS(ns, 'onclick');",
    "const k = 'onclick'; " +
      'document.createAttribute(k);',
    // Comment gaps and call chains on the same forms.
    'img /*x*/ .srcset = u;',
    'open /*x*/ .call(null, u);',
    "[window] /*x*/ .at(0).open(u);",
    "new /*x*/ globalThis['Image']();",
    "el['set' + 'Attribute']('poster', u);",
    "setTimeout.call(null, {toString: () => 'x()'}, 0);",
    "const m = 'createAttribute'; " +
      "document[m]('onclick');"
  ]) {
    assert.ok(srcEvasionProblems('src/x.js', code).length > 0,
      'round-24 evasion must fail: ' + JSON.stringify(code));
  }
  // Shipped legitimate spellings and near misses stay
  // green: the adhan catalog audio.src, the export
  // blob a.href, createElement('a'/'input'/'div'),
  // new Audio() with no argument (dot and bracket),
  // a function/identifier timer, location reads,
  // WebAssembly.validate, shipped setAttribute names,
  // generic receivers, and an .at index that does not
  // resolve to the root.
  for (const code of [
    'adhanAudio = new Audio();',
    "new globalThis['Audio']();",
    'audio.src = muezzin.regular;',
    'a.href = URL.createObjectURL(blob);',
    "document.createElement('a');",
    "document.createElement('input');",
    "document.createElement('div');",
    'setTimeout(function () { tick(); }, 0);',
    'setTimeout(tick, 0);',
    'setInterval(refreshState, 3600000);',
    'const q = new URLSearchParams(location.search);',
    'const here = location.href;',
    'WebAssembly.validate(bytes);',
    "el.setAttribute('aria-label', x);",
    "el.setAttribute('role', 'status');",
    "node.setAttribute('tabindex', '0');",
    "document.createAttribute('aria-label');",
    "document.createAttribute('title');",
    'obj.open(u);',
    'obj.open.call(null, u);',
    'obj.caches.open(x);',
    'const opts = {caches: 1};',
    "const label = 'caches'; el.textContent = label;",
    '[obj].at(0).open(u);',
    '[window].at(1).open(u);',
    'const here = img.srcset;',
    'const here = img.src;',
    'obj.src = u;',
    'el.textContent = x;'
  ]) {
    assert.deepEqual(srcEvasionProblems('src/x.js', code), [],
      'legitimate spelling must pass: ' +
      JSON.stringify(code));
  }
  // Documented twin bounds stay bounds: no placeholder
  // scanner (a comment spelling an exact call form
  // flags here where offline stays green), first
  // level html/js only (the shipped-tree test above),
  // and a renamed/computed-elsewhere receiver is
  // dataflow outside this scan — offline remains the
  // primary gate.
});

test('evasion twin catches round-25 offline names ' +
    '(round-26 riding mirror, synthetic)', () => {
  // The round-25 offline list as the round-26 gates
  // audit named it, with compound/bound/bracket
  // sisters where this regex twin can spell them.
  for (const code of [
    // form.requestSubmit() and sisters.
    'form.requestSubmit();',
    "form['requestSubmit']();",
    'form?.requestSubmit();',
    "form['request' + 'Submit']();",
    "const k = 'requestSubmit'; form[k]();",
    '[form][0].requestSubmit();',
    'form.submit();',
    // A generic .background = u, any receiver but
    // style/dataset.
    'x.background = u;',
    'table.background = u;',
    'el.background = u;',
    "el['background'] = u;",
    "el['back' + 'ground'] = u;",
    "const k = 'background'; el[k] = u;",
    'el.background += u;',
    // FontFace, bare/global/bracket/alias.
    "new FontFace('x', u).load();",
    "new FontFace('x', u);",
    'const F = FontFace;',
    "new window.FontFace('x', u);",
    "new globalThis['FontFace']('x', u);",
    "new globalThis['Font' + 'Face']('x', u);",
    // setAttribute('http-equiv', …) and sisters.
    "el.setAttribute('http-equiv', 'refresh');",
    "el.setAttribute('http-equiv', 'refresh');" +
      "el.setAttribute('content', '0;url=' + u);",
    "document.createAttribute('http-equiv');",
    "el.attributes['http-equiv'].value = 'refresh';",
    "el.attributes.href.value = u;",
    "el.setAttribute('http-' + 'equiv', 'refresh');",
    "const k = 'http-equiv'; el.setAttribute(k, 'refresh');",
    "el.setAttributeNS(ns, 'http-equiv', 'refresh');",
    // CSSOM url( loading: cssText/backgroundImage/
    // setProperty and their sisters.
    "el.style.cssText = 'background:url(' + u + ')';",
    "el.style.backgroundImage = 'url(' + u + ')';",
    "el.style.background = 'url(' + u + ')';",
    "el.style.setProperty('background-image', " +
      "'url(' + u + ')');",
    "document.styleSheets[0].insertRule(" +
      "'@import url(' + u + ')');",
    "sheet.insertRule('a{background:url(' + u + ')}');",
    "el.setAttribute('style', 'background:url(' + u + ')');",
    'el.style.cssText = `background:url(${u})`;',
    "const css = 'background:url(x)'; " +
      'el.style.cssText = css;',
    "Reflect.set(el.style, 'cssText', " +
      "'background:url(' + u + ')');",
    "[Reflect][0].set(el.style, 'cssText', " +
      "'background:url(' + u + ')');",
    "[Reflect][0].set(el, 'background', u);",
    "el.style['cssText'] = 'background:url(' + u + ')';",
    "el.style['background' + 'Image'] = 'url(' + u + ')';",
    "el.style.setProperty('background-image', " +
      "'url' + '(' + u + ')');",
    // Round-25 identity unwrapping on window.
    '[window].concat()[0].open(u);',
    '[window].concat([])[0].open(u);',
    '[0].concat([window])[1].open(u);',
    '[...[window]][0].open(u);',
    '[0, ...[window]][1].open(u);',
    'Array.of(window)[0].open(u);',
    'Array.of(0, window)[1].open(u);',
    'Array.from([window])[0].open(u);',
    'new Array(window)[0].open(u);',
    '[window].flat()[0].open(u);',
    '[[window]].flat()[0].open(u);',
    '[window].sort()[0].open(u);',
    '[window].toSorted()[0].open(u);',
    '[window].with(0, window)[0].open(u);',
    '[foo].with(0, window)[0].open(u);',
    '[foo].fill(window)[0].open(u);',
    '[window].copyWithin(0)[0].open(u);',
    '[window].values().next().value.open(u);',
    'Object.assign({}, {a: window}).a.open(u);',
    "Object.assign({}, {a: window})['a'].open(u);",
    '({...{a: window}}).a.open(u);',
    '({a: window}).a.open(u);',
    '[window][1-1].open(u);',
    '[window][0+0].open(u);',
    '[window][true?0:1].open(u);',
    '[window][!0?0:1].open(u);',
    '[window].at(1-1).open(u);',
    '(!0&&window).open(u);',
    '(!1||window).open(u);',
    'Reflect.get([window], 0).open(u);',
    "Reflect['get']([window], 0).open(u);",
    "[Reflect][0].get([window], 0).open(u);",
    "Reflect.get({a: window}, 'a').open(u);",
    "Object.getOwnPropertyDescriptor({a: window}, 'a')" +
      '.value.open(u);',
    'Object.getOwnPropertyDescriptor([window], 0)' +
      '.value.open(u);',
    "Reflect.getOwnPropertyDescriptor({a: window}, 'a')" +
      '.value.open(u);',
    "[window].concat()[0]['op' + 'en'](u);",
    '[window].concat()[0].location.assign(u);',
    '[window.location].concat()[0].assign(u);',
    // Unwrapping on location.
    '[location].concat()[0].assign(u);',
    '[...[location]][0].assign(u);',
    'Array.of(location)[0].assign(u);',
    'Array.from([location])[0].replace(u);',
    '[location].flat()[0].assign(u);',
    '[location].sort()[0].assign(u);',
    '[location].toSorted()[0].assign(u);',
    '[location].with(0, location)[0].assign(u);',
    '[foo].fill(location)[0].assign(u);',
    '[location].copyWithin(0)[0].assign(u);',
    '[location].values().next().value.assign(u);',
    'Object.assign({}, {a: location}).a.assign(u);',
    '({...{a: location}}).a.assign(u);',
    '[location][1-1].assign(u);',
    '[location][true?0:1].href = u;',
    '(!0&&location).assign(u);',
    '(!1||location).assign(u);',
    'Reflect.get([location], 0).assign(u);',
    "Object.getOwnPropertyDescriptor({a: location}, 'a')" +
      '.value.assign(u);',
    // Unwrapping on the timer (decoder) and document
    // (sink) receivers.
    "[setTimeout].concat()[0]('x()', 0);",
    "[...[setTimeout]][0]('x()', 0);",
    "Array.of(setTimeout)[0]('x()', 0);",
    "Array.from([setTimeout])[0]('x()', 0);",
    "[setTimeout].flat()[0]('x()', 0);",
    "[setTimeout].sort()[0]('x()', 0);",
    "[setTimeout].toSorted()[0]('x()', 0);",
    "[setTimeout].with(0, setTimeout)[0]('x()', 0);",
    "[foo].fill(setTimeout)[0]('x()', 0);",
    "[setTimeout].copyWithin(0)[0]('x()', 0);",
    "[setTimeout].values().next().value('x()', 0);",
    "Object.assign({}, {a: setTimeout}).a('x()', 0);",
    "({...{a: setTimeout}}).a('x()', 0);",
    "[setTimeout][1-1]('x()', 0);",
    "[setTimeout][true?0:1]('x()', 0);",
    "(!0&&setTimeout)('x()', 0);",
    "Reflect.get([setTimeout], 0)('x()', 0);",
    "Object.getOwnPropertyDescriptor({a: setTimeout}, 'a')" +
      ".value('x()', 0);",
    '[document].concat()[0].write(x);',
    '[...[document]][0].write(x);',
    'Array.of(document)[0].write(x);',
    '[document].flat()[0].write(x);',
    '[document].sort()[0].write(x);',
    '[document].toSorted()[0].write(x);',
    '[document].with(0, document)[0].write(x);',
    '[foo].fill(document)[0].write(x);',
    '[document].copyWithin(0)[0].write(x);',
    '[document].values().next().value.write(x);',
    'Object.assign({}, {a: document}).a.write(x);',
    '({...{a: document}}).a.write(x);',
    '[document][1-1].write(x);',
    '(!0&&document).write(x);',
    'Reflect.get([document], 0).write(x);',
    "Object.getOwnPropertyDescriptor({a: document}, 'a')" +
      '.value.write(x);',
    '[WebAssembly].concat()[0].compile(bytes);'
  ]) {
    assert.ok(srcEvasionProblems('src/x.js', code).length > 0,
      'round-25 evasion must fail: ' + JSON.stringify(code));
  }
  // Shipped legitimate spellings and near misses stay
  // green: the CSSOM/data-* background receivers, a
  // FontFace label/key/member, a lone content
  // attribute, CSSOM without url( (the shipped
  // cssText/setProperty shapes included), a generic
  // wrapped receiver in every new spelling, a
  // non-identity extraction, and the shipped
  // Object.assign shapes. (The generic
  // obj.requestSubmit() and label 'url(x)' controls
  // that stood here are superseded by the round-28
  // riding mirror's name/literal pins, as offline
  // superseded them; they are judged in that test.
  // The generic obj.submit() control that stood
  // here is likewise superseded by the round-29
  // riding mirror's submit pin; it is judged in
  // that test.)
  for (const code of [
    'el.style.background = x;',
    "el.style.background = 'red';",
    'el.dataset.background = x;',
    "const label = 'FontFace'; el.textContent = label;",
    'const opts = {FontFace: 1};',
    'obj.FontFace();',
    "el.setAttribute('aria-label', x);",
    "el.setAttribute('content', 'width=device-width');",
    "updateBadge.style.cssText = " +
      "'position:absolute;top:-2px;'" +
      " + 'width:9px;background:#e4572e;';",
    "el.style.cssText = 'color:red;';",
    "el.style.backgroundImage = 'none';",
    "el.style.backgroundImage = " +
      "'linear-gradient(red, blue)';",
    "sheet.insertRule('a{color:red}');",
    "el.style.setProperty('--scale', '1');",
    "document.documentElement.style.setProperty(" +
      "'--font-scale', String(state.shell.font_scale));",
    "el.setAttribute('style', 'color:red');",
    'a.href = URL.createObjectURL(blob);',
    'audio.src = muezzin.regular;',
    'adhanAudio = new Audio();',
    "document.createElement('div');",
    "document.createElement('a');",
    "document.createElement('input');",
    'const q = new URLSearchParams(location.search);',
    'const here = location.href;',
    'setTimeout(function () { tick(); }, 0);',
    'setTimeout(tick, 0);',
    'WebAssembly.validate(bytes);',
    'obj.open(u);',
    '[obj].concat()[0].open(u);',
    '[...[obj]][0].open(u);',
    'Array.of(obj)[0].open(u);',
    'Array.from([obj])[0].open(u);',
    '[obj].flat()[0].open(u);',
    '[obj].sort()[0].open(u);',
    '[obj].toSorted()[0].open(u);',
    '[foo].fill(obj)[0].open(u);',
    '[obj].copyWithin(0)[0].open(u);',
    '[obj].values().next().value.open(u);',
    'Object.assign({}, {a: obj}).a.open(u);',
    '({...{a: obj}}).a.open(u);',
    "Reflect['get']([obj], 0).open(u);",
    '[Reflect][0].get([obj], 0).open(u);',
    "Object.getOwnPropertyDescriptor({a: obj}, 'a')" +
      '.value.open(u);',
    '[window][1].open(u);',
    '[window].at(1).open(u);',
    '[window][1+1].open(u);',
    '[window][false?0:1].open(u);',
    // (!1&&window).open / (!0||window).open are
    // offline-green but flag here under the
    // pre-existing grouped-window pattern (the bare
    // window before ).open) — twin-stricter, like
    // the blanket Reflect refusal.
    '[foo].fill(0)[0].open(u);',
    '[window].fill(0)[0].open(u);',
    'Object.assign({}, {a: window}, {a: 0}).a.open(u);',
    "Reflect['get']([window], 1).open(u);",
    "Object.getOwnPropertyDescriptor({a: window}, 'b')" +
      '.value.open(u);',
    'Object.assign({}, state.shell);',
    'const copy = Object.assign({}, location);',
    'function syncLocation(location) { ' +
      'location = Object.assign({}, location, {}); }',
    'const mods = Object.keys(days).sort();',
    "const key = parsed.mods.concat(parsed.key).join('+');",
    'el.textContent = x;'
  ]) {
    assert.deepEqual(srcEvasionProblems('src/x.js', code), [],
      'legitimate spelling must pass: ' +
      JSON.stringify(code));
  }
  // Documented twin bounds stay bounds, not failures:
  // no placeholder scanner (a comment spelling an
  // exact call form flags here where offline stays
  // green), first-level html/js only (the shipped-tree
  // test above), the rest of the offline sink family
  // offline-only, and a renamed/computed-elsewhere
  // receiver is dataflow outside this scan — offline
  // remains the primary gate.
});

test('src evasion gate mirrors the round-26 names ' +
    '(round-27 riding mirror, synthetic)', () => {
  // The round-26 offline names as the round-27 audit
  // found them passing this twin: any style property
  // with a url(, meta.httpEquiv, top/parent
  // navigation, href.baseVal, literal-container
  // construction around window, conversion indices,
  // entries().next().value.pop(), (window || foo),
  // and the round-25 numeric-key Object.assign
  // leftover.
  for (const code of [
    "el.style.listStyleImage = 'url(' + u + ')';",
    "el.style.content = 'url(' + u + ')';",
    "el.style.cursor = 'url(' + u + '), auto';",
    "el.style.borderImageSource = 'url(' + u + ')';",
    "el.style.maskImage = 'url(' + u + ')';",
    "el.style.webkitMaskImage = 'url(' + u + ')';",
    "el.style.shapeOutside = 'url(' + u + ')';",
    "el.style.listStyle = 'url(' + u + ')';",
    "Reflect.set(el.style, 'listStyleImage', " +
      "'url(' + u + ')');",
    "el.style['listStyleImage'] = 'url(' + u + ')';",
    "el['style'].listStyleImage = 'url(' + u + ')';",
    "Object.assign(el.style, " +
      "{listStyleImage: 'url(' + u + ')'});",
    "meta.httpEquiv = 'refresh'; " +
      "meta.content = '0;url=' + u;",
    "meta['httpEquiv'] = 'refresh';",
    "Reflect.set(meta, 'httpEquiv', 'refresh');",
    "Object.assign(meta, {httpEquiv: 'refresh'});",
    'top.location = u;',
    'parent.location = u;',
    'top.location.assign(u);',
    'parent.location.href = u;',
    'window.top.location = u;',
    'svgImage.href.baseVal = u;',
    'useEl.href.baseVal = u;',
    "svgImage.href['baseVal'] = u;",
    "svgImage['href'].baseVal = u;",
    "Reflect.set(svgImage.href, 'baseVal', u);",
    'Object.assign(svgImage.href, {baseVal: u});',
    'Object.fromEntries([[0, window]])[0].open(u);',
    "Object.fromEntries([['a', window]]).a.open(u);",
    'Object.assign([], [window])[0].open(u);',
    'Object.assign({}, [window])[0].open(u);',
    'Object.assign([window], [])[0].open(u);',
    'Object.assign({}, {0: window})[0].open(u);',
    'Object.assign([], [window]).pop().open(u);',
    'Object.assign([window], []).at(0).open(u);',
    'new Map([[0, window]]).get(0).open(u);',
    'new Map().set(0, window).get(0).open(u);',
    'new Set([window]).values().next().value.open(u);',
    '[window][String(0)].open(u);',
    '[window][`${0}`].open(u);',
    "[window][Number('0')].open(u);",
    "[window][parseInt('0')].open(u);",
    '[window][(0).toString()].open(u);',
    '[window][String.raw`0`].open(u);',
    "[window][[0].join('')].open(u);",
    "[window]['x0'.slice(1)].open(u);",
    "[window]['0'.repeat(1)].open(u);",
    '[window].at(String(0)).open(u);',
    '[window].entries().next().value.pop().open(u);',
    '[window].entries().next().value[1].open(u);',
    '(window || foo).open(u);',
    '(!window ? foo : window).open(u);',
    '(window ? window : foo).open(u);',
    '(window ?? foo).open(u);',
    '(document && window).open(u);',
    '(location || foo).assign(u);',
    "(setTimeout || foo)('x()', 0);",
    '(document || foo).write(x);',
    "Object.fromEntries([[0, document]])[0].write(x);",
    'new Map([[0, location]]).get(0).assign(u);'
  ]) {
    assert.ok(srcEvasionProblems('src/x.js', code).length > 0,
      'round-26 name must fail in the twin: ' + code);
  }
  for (const code of [
    // Shipped/legitimate controls.
    "el.style.display = 'none';",
    "menu.style.left = x + 'px';",
    "menu.style.top = y + 'px';",
    "el.style.position = 'relative';",
    "el.style.cssText = 'color:red;';",
    "el.style.background = 'red';",
    "el.style.listStyleImage = 'none';",
    "el.style.cursor = 'pointer';",
    "meta.content = 'width=device-width';",
    'const r = meta.httpEquiv;',
    'circle.r.baseVal = 5;',
    'const v = svgImage.href.baseVal;',
    'const x = top.location.href;',
    'rect.top = 5;',
    'const top = {location: 1}; top.location = u;',
    'a.href = URL.createObjectURL(blob);',
    'audio.src = muezzin.regular;',
    "document.createElement('div');",
    // Generic wrapped receivers and non-identity
    // selections stay green.
    'Object.fromEntries([[0, obj]])[0].open(u);',
    'Object.assign([], [obj])[0].open(u);',
    'Object.assign({}, {0: obj})[0].open(u);',
    'new Map([[0, obj]]).get(0).open(u);',
    'new Set([obj]).values().next().value.open(u);',
    '(obj || foo).open(u);',
    // (foo || window).open is offline-green but
    // flags here under the pre-existing grouped-
    // window pattern — twin-stricter, as noted in
    // the round-26 controls above.
    '[window][String(1)].open(u);',
    "[window][Number('1')].open(u);",
    'new Map([[0, window]]).get(1).open(u);',
    'Object.fromEntries([[0, window]])[1].open(u);',
    'Object.values({a: window})[0].open(u);'
  ]) {
    assert.deepEqual(srcEvasionProblems('src/x.js', code), [],
      'legitimate spelling must pass: ' + code);
  }
  // Documented twin bounds remain bounds: regex form
  // scan with no placeholder scanner, first level
  // only, and nothing beyond the mirror — offline
  // remains the primary gate.
});

test('src evasion gate mirrors the round-27/28 names ' +
    '(round-28 riding mirror, synthetic)', () => {
  // The round-27 offline names as the round-28 audit
  // found them passing this twin — frames as a
  // window identity, attributeStyleMap, constructable
  // stylesheet (replaceSync/replace with a url(/
  // @import argument, adoptedStyleSheets assignment),
  // a url(/@import literal anywhere in JS,
  // imagesrcset, the literal-iterator spread and
  // valueOf/IIFE/WeakRef identity wrappers — and the
  // round-28 sisters: [Symbol.iterator]() and
  // values().toArray() extraction, method-shorthand
  // identity, image-set( with no url(, worklet
  // addModule, requestSubmit on a generic receiver,
  // and a CSS-escaped url/@import name.
  for (const code of [
    // frames window identity (round 27).
    'frames.open(u);',
    'frames.location = u;',
    'window.frames.location = u;',
    'top.frames.location = u;',
    'parent.frames.location = u;',
    'frames[0].location = u;',
    "frames['open'](u);",
    'frames[0].open(u);',
    'window.frames.open(u);',
    'frames.top.location = u;',
    'frames.parent.open(u);',
    'frames.location.assign(u);',
    "Reflect.get(frames, 'open')(u);",
    "Reflect.set(frames, 'location', u);",
    'frames[k](u);',
    "frames['loc' + 'ation'] = u;",
    "const k = 'open'; frames[k](u);",
    'top.open(u);',
    'parent.open(u);',
    'self.frames.open(u);',
    'globalThis.frames.location = u;',
    "window['frames'].open(u);",
    'frames?.open(u);',
    '[...new Set([frames])][0].open(u);',
    '(() => frames)().open(u);',
    'frames.valueOf().open(u);',
    '(frames || foo).open(u);',
    // attributeStyleMap / CSS.url / CSSStyleValue.
    "el.attributeStyleMap.set('background-image', " +
      "'url(' + u + ')');",
    "el.attributeStyleMap.set('background-image', " +
      'CSS.url(u));',
    "el.attributeStyleMap.append('background-image', " +
      'CSS.url(u));',
    "el['attributeStyleMap'].set('background-image', " +
      'CSS.url(u));',
    'CSS.url(u);',
    'window.CSS.url(u);',
    "CSSStyleValue.parse('background-image', " +
      'CSS.url(u));',
    // Constructable stylesheet.
    "const s = new CSSStyleSheet();" +
      "s.replaceSync('body{background:url(' + u + ')}');" +
      'document.adoptedStyleSheets = [s];',
    "sheet.replaceSync('@import ' + u + ';');",
    "sheet.replace('body{background:url(' + u + ')}');",
    'sheet.replaceSync(CSS.url(u));',
    'document.adoptedStyleSheets = [s];',
    'document.adoptedStyleSheets.push(s);',
    'document.adoptedStyleSheets.unshift(s);',
    "document['adoptedStyleSheets'] = [s];",
    "Reflect.set(document, 'adoptedStyleSheets', [s]);",
    'Object.assign(document, {adoptedStyleSheets: [s]});',
    // url(/@import literal anywhere in JS.
    "styleEl.textContent = '@import url(' + u + ');';",
    "styleEl.textContent = 'body{background:url(' + " +
      "u + ')}';",
    "const s = '@import url(' + u + ');';",
    "const s = 'ur' + 'l(' + u + ')';",
    "const s = `ur${'l('}${u})`;",
    "const s = 'url\\\\u0028' + u;",
    "const label = 'url(x)'; el.textContent = label;",
    "el.dataset.style = 'url(x)';",
    // imagesrcset.
    'link.imageSrcset = u;',
    "link['imageSrcset'] = u;",
    "link.setAttribute('imagesrcset', u);",
    "document.createAttribute('imagesrcset');",
    "Reflect.set(link, 'imageSrcset', u);",
    'Object.assign(link, {imageSrcset: u});',
    // Literal-iterator spread (round 27).
    '[...new Set([window])][0].open(u);',
    'Array.from(new Set([window]))[0].open(u);',
    'new Map([[0, window]]).entries().next()' +
      '.value[1].open(u);',
    'new Map([[0, window]]).values().next()' +
      '.value.open(u);',
    'new Map([[window, 0]]).keys().next()' +
      '.value.open(u);',
    '({ ...[window] })[0].open(u);',
    '[...[window].values()][0].open(u);',
    'Array.from([window].values())[0].open(u);',
    '[...new Map([[0, window]]).values()][0].open(u);',
    '[...[window].entries()][0][1].open(u);',
    '[...new Set([window]).values()][0].open(u);',
    'Array.from(new Map([[0, window]]).values())' +
      '[0].open(u);',
    'new Set([window]).keys().next().value.open(u);',
    'new Set().add(window).values().next()' +
      '.value.open(u);',
    '[...new Set().add(window)][0].open(u);',
    'Array.from({0: window, length: 1})[0].open(u);',
    'Object.fromEntries(new Map([[0, window]]))' +
      '[0].open(u);',
    '[...[window].concat()][0].open(u);',
    '[...new Set([location])][0].assign(u);',
    'Array.from(new Set([location]))[0].assign(u);',
    '({ ...[location] })[0].assign(u);',
    // valueOf/IIFE/WeakRef identity (round 27).
    'window.valueOf().open(u);',
    "window['valueOf']().open(u);",
    '(window).valueOf().open(u);',
    '[window][0].valueOf().open(u);',
    'location.valueOf().assign(u);',
    '(() => window)().open(u);',
    '(() => location)().assign(u);',
    '((a) => a)(window).open(u);',
    '(() => { return window; })().open(u);',
    '(function () { return window; })().open(u);',
    '!function () { return window; }().open(u);',
    '(() => window).call(null).open(u);',
    '(() => window).bind(null)().open(u);',
    '[() => window][0]().open(u);',
    '({f: () => window}).f().open(u);',
    '(function* () { yield window; })().next()' +
      '.value.open(u);',
    '(function* () { yield* [window]; })().next()' +
      '.value.open(u);',
    'new WeakRef(window).deref().open(u);',
    'new window.WeakRef(window).deref().open(u);',
    'new WeakRef(location).deref().assign(u);',
    // Decoder/sink sisters.
    "[...new Set([setTimeout])][0]('x()', 0);",
    "setTimeout.valueOf()('x()', 0);",
    "(() => setTimeout)()('x()', 0);",
    "new WeakRef(setTimeout).deref()('x()', 0);",
    '[...new Set([document])][0].write(x);',
    'document.valueOf().write(x);',
    '(() => document)().write(x);',
    'new WeakRef(document).deref().write(x);',
    'window.valueOf.call(document).write(x);',
    // [Symbol.iterator]() / values().toArray() /
    // method shorthand (round 28).
    '[...[window][Symbol.iterator]()][0].open(u);',
    'Array.from([window][Symbol.iterator]())[0].open(u);',
    '[...new Set([window])[Symbol.iterator]()][0]' +
      '.open(u);',
    '[window][Symbol.iterator]().next().value.open(u);',
    'new Set([window])[Symbol.iterator]().next()' +
      '.value.open(u);',
    '[window].values().toArray()[0].open(u);',
    'new Set([window]).values().toArray()[0].open(u);',
    'new Map([[0, window]]).values().toArray()[0]' +
      '.open(u);',
    '[window].entries().toArray()[0][1].open(u);',
    '[...[window].values().toArray()][0].open(u);',
    'Array.from([window].values().toArray())[0].open(u);',
    'new Set([window]).entries().toArray()[0][1]' +
      '.open(u);',
    '[window].values().drop(0).next().value.open(u);',
    '[window].values().take(1).toArray()[0].open(u);',
    '({m(){return window;}}).m().open(u);',
    'class C{ m(){return window;} } new C().m().open(u);',
    'class C{ static m(){return window;} } C.m().open(u);',
    '({m(){return document;}}).m().write(x);',
    "({m(){return setTimeout;}}).m()('x()', 0);",
    '({get t(){return window;}}).t.open(u);',
    '({m: () => window}).m().open(u);',
    '({m: function(){return window;}}).m().open(u);',
    '[...[document][Symbol.iterator]()][0].write(x);',
    '[document].values().toArray()[0].write(x);',
    // image-set( with no url( (round 28).
    "el.style.backgroundImage = 'image-set(\"' + u + " +
      "'\" 1x)';",
    "el.style.cssText = 'background-image:image-set(\"' " +
      "+ u + '\" 1x)';",
    "el.style.setProperty('background-image', " +
      "'image-set(\"' + u + '\" 1x)');",
    "el.attributeStyleMap.set('background-image', " +
      "'image-set(\"' + u + '\" 1x)');",
    "styleEl.textContent = '.a{background-image:" +
      "image-set(\"' + u + '\" 1x)}';",
    "el.style.backgroundImage = '-webkit-image-set(\"' " +
      "+ u + '\" 1x)';",
    "el.style.backgroundImage = 'IMAGE-SET(\"' + u + " +
      "'\" 1x)';",
    // Worklet addModule (round 28).
    'CSS.paintWorklet.addModule(u);',
    'CSS.animationWorklet.addModule(u);',
    'CSS.layoutWorklet.addModule(u);',
    'audioContext.audioWorklet.addModule(u);',
    "CSS.paintWorklet['addModule'](u);",
    // requestSubmit on a generic receiver (round 28).
    'el.requestSubmit();',
    'formEl.requestSubmit();',
    'document.forms[0].requestSubmit();',
    "document.forms.namedItem('x').requestSubmit();",
    "document.forms[0]['requestSubmit']();",
    'obj.requestSubmit();',
    // CSS-escaped url/@import name (round 28): the
    // JS string carries u\72l( / @\69mport to CSS.
    "el.style.background = 'u\\\\72l(' + u + ')';",
    "styleEl.textContent = '@\\\\69mport \"' + u + '\";';"
  ]) {
    assert.ok(srcEvasionProblems('src/x.js', code).length > 0,
      'round-27/28 name must fail in the twin: ' + code);
  }
  for (const [name, bad] of [
    ['src/x.html', '<style>@import "x.css";</style>'],
    ['src/x.html',
      '<div style="background:url(x)"></div>'],
    ['src/x.html',
      '<div style="background:image-set(\'x\' 1x)"></div>']
  ]) {
    assert.ok(srcEvasionProblems(name, bad).length > 0,
      'round-27/28 HTML name must fail: ' + bad);
  }
  for (const code of [
    // Shipped/legitimate controls.
    "frames.postMessage(x, '*');",
    'const f = window.frames;',
    'const n = frames.length;',
    "frames[0].postMessage(x, '*');",
    'const x = top.location.href;',
    'const frames = {open: function () {}};' +
      'frames.open(u);',
    'obj.frames.open(u);',
    'obj.frames.location = u;',
    'rect.top = 5;',
    "menu.style.top = y + 'px';",
    "el.attributeStyleMap.set('color', 'red');",
    "sheet.replaceSync('body{color:red}');",
    "sheet.replace('body{color:red}');",
    "str.replace('color', 'red');",
    "const t = 'color:red'; sheet.replaceSync(t);",
    "el.textContent = 'hello';",
    "const x = link.imagesrcset === '';",
    'const x = link.imageSrcset;',
    'link.imagesrcset = u;',
    'const s = new CSSStyleSheet();',
    'const sheets = document.adoptedStyleSheets;',
    "CSS.supports('color', 'red');",
    'const CSS = {url: function (u) { return u; }};' +
      'CSS.url(u);',
    'obj.CSS.url(u);',
    "el.style.background = 'red';",
    "el.style.cssText = 'color:red;';",
    "el.style.backgroundImage = 'none';",
    "el.style.backgroundImage = " +
      "'linear-gradient(red, blue)';",
    "el.textContent = 'image-set';",
    "const label = 'requestSubmit';",
    'const opts = {requestSubmit: 1, addModule: 2};',
    // (The generic obj.submit() control that stood
    // here is superseded by the round-29 riding
    // mirror's submit pin; it is judged there.)
    'a.href = URL.createObjectURL(blob);',
    'audio.src = muezzin.regular;',
    "document.createElement('div');",
    // Generic wrapped receivers and non-identity
    // forms stay green.
    '[...new Set([obj])][0].open(u);',
    'Array.from(new Set([obj]))[0].open(u);',
    '({ ...[obj] })[0].open(u);',
    'obj.valueOf().open(u);',
    '(() => obj)().open(u);',
    'new WeakRef(obj).deref().open(u);',
    '[...[foo][Symbol.iterator]()][0].ok(1);',
    '[foo].values().toArray()[0].ok(1);',
    '({m(){return foo;}}).m().ok(1);',
    'class C{ m(){return foo;} } new C().m().ok(1);',
    '(async () => window)().open(u);',
    'const f = () => window;',
    // The documented dataflow bound stays green:
    // alias through a variable, Object.values.
    'const w = window; [...new Set([w])][0].open(u);',
    'Object.values({a: window})[0].open(u);',
    'setTimeout(function () { tick(); }, 0);'
  ]) {
    assert.deepEqual(srcEvasionProblems('src/x.js', code), [],
      'legitimate spelling must pass: ' + code);
  }
  assert.deepEqual(srcEvasionProblems('src/x.html',
    '<!-- url(x) @import --><div></div>'), [],
    'HTML comment prose must pass');
  assert.deepEqual(srcEvasionProblems('src/x.html',
    '<script src="logic.js"></script>'), [],
    'shipped HTML shape must pass');
  // End-to-end on the shipped files: green alone,
  // flagged with a round-27/28 name appended.
  const shipped = read('src/app.js');
  assert.deepEqual(
    srcEvasionProblems('src/app.js', shipped), [],
    'shipped app.js false-positive');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\nframes.location = u;\n').length > 0,
    'appended frames.location not flagged');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + "\nel.style.backgroundImage = " +
    "'image-set(\"' + u + '\" 1x)';\n").length > 0,
    'appended image-set not flagged');
  const page = read('src/index.html');
  assert.deepEqual(
    srcEvasionProblems('src/index.html', page), [],
    'shipped index.html false-positive');
  assert.ok(srcEvasionProblems('src/index.html',
    page + '<style>@import "x.css";</style>').length > 0,
    'appended HTML @import not flagged');
  // Documented twin bounds remain bounds, not
  // failures: regex form scan with no placeholder
  // scanner (a comment spelling url( or an exact
  // call form flags here where offline stays green;
  // the blanket Reflect refusal is likewise stricter
  // than offline), first-level html/js only, the
  // rest of the offline sink family offline-only,
  // and a renamed/computed-elsewhere receiver (alias
  // through a variable, Object.values, a callback
  // extraction, a class expression bound to a
  // variable, a non-literal CSS text variable, the
  // deterministic-condition index spelling
  // [window]['0' in [window] ? 0 : 1]) is dataflow
  // outside this scan — what this twin cannot mirror
  // is documented here, not claimed. Offline remains
  // the primary gate.
});

test('src evasion gate mirrors the round-29 names ' +
    '(round-29 riding mirror, synthetic)', () => {
  // The round-29 literal-identity and form names as
  // the round-29 gates audit found them passing this
  // twin — class-field arrow/function identity, a
  // quoted class method, bind on a literal method, a
  // private method behind a public wrapper, literal
  // class inheritance, a literal prototype, an
  // awaited async identity and Array.fromAsync, and
  // Iterator.from([window]) — plus submit on a
  // generic/bracket/compound receiver and on a
  // deterministic form, document.forms[0].action=, a
  // generic .ping=, and the older offline names
  // el.href=/buttonEl.formAction= the twin lagged.
  for (const code of [
    // Class-field arrow/function identity.
    'class C{ m=()=>window; } new C().m().open(u);',
    'class C{ m=()=>{return window;}; } ' +
      'new C().m().open(u);',
    'class C{ m=function(){return window;}; } ' +
      'new C().m().open(u);',
    'class C{ static m=()=>window; } C.m().open(u);',
    'class C{ static m=function(){return window;}; } ' +
      'C.m().open(u);',
    'new (class{ m=()=>window; })().m().open(u);',
    '(class{ static m=()=>window; }).m().open(u);',
    'class C{ t=window; } new C().t.open(u);',
    'class C{ static t=window; } C.t.open(u);',
    "class C{ 'm'=()=>window; } new C().m().open(u);",
    'class C{ m=()=>document; } new C().m().write(x);',
    "class C{ static m=function(){return setTimeout;}; } " +
      "C.m()('x()', 0);",
    // Quoted/computed class method and sisters.
    "class C{ 'm'(){return window;} } new C().m().open(u);",
    'class C{ "m"(){return window;} } new C().m().open(u);',
    "class C{ static 'm'(){return window;} } C.m().open(u);",
    "class C{ ['m'](){return window;} } new C().m().open(u);",
    "new (class{ 'm'(){return window;} })().m().open(u);",
    "({'m'(){return window;}}).m().open(u);",
    "class C{ 'm'(){return location;} } " +
      'new C().m().assign(u);',
    'class C{ get t(){return window;} } new C().t.open(u);',
    'class C{ static get t(){return window;} } C.t.open(u);',
    'class C{ *m(){yield window;} } ' +
      'new C().m().next().value.open(u);',
    '({*m(){yield window;}}).m().next().value.open(u);',
    // Bind/call/apply on a literal method.
    '({m(){return window;}}).m.bind(null)().open(u);',
    "({m(){return window;}}).m['bind'](null)().open(u);",
    '({m:()=>window}).m.bind(null)().open(u);',
    '({m:function(){return window;}}).m.bind(null)()' +
      '.open(u);',
    'class C{ m(){return window;} } ' +
      'new C().m.bind(null)().open(u);',
    'class C{ static m(){return window;} } ' +
      'C.m.bind(null)().open(u);',
    '({m(){return window;}}).m.call(null).open(u);',
    '({m(){return document;}}).m.bind(null)().write(x);',
    // Private method/field behind a public wrapper.
    'class C{ #m(){return window;} ' +
      'n(){return this.#m();} } new C().n().open(u);',
    'class C{ n(){return this.#m();} ' +
      '#m(){return window;} } new C().n().open(u);',
    'class C{ static #m(){return window;} ' +
      'static n(){return this.#m();} } C.n().open(u);',
    'class C{ #t=window; n(){return this.#t;} } ' +
      'new C().n().open(u);',
    'class C{ #m=()=>window; n(){return this.#m();} } ' +
      'new C().n().open(u);',
    'class C{ #m(){return location;} ' +
      'n(){return this.#m();} } new C().n().assign(u);',
    // Literal class inheritance.
    'class C extends (class{ m(){return window;} }){} ' +
      'new C().m().open(u);',
    'class C extends class{ m(){return window;} }{} ' +
      'new C().m().open(u);',
    'class C extends (class{ static m(){return window;} })' +
      '{} C.m().open(u);',
    'class C extends (class{ m=()=>window; }){} ' +
      'new C().m().open(u);',
    "class C extends (class{ 'm'(){return window;} }){} " +
      'new C().m().open(u);',
    'class C extends (class{ m(){return document;} }){} ' +
      'new C().m().write(x);',
    // Literal prototype.
    'Object.create({m(){return window;}}).m().open(u);',
    'Object.create({m:()=>window}).m().open(u);',
    'Object.create({m:function(){return window;}})' +
      '.m().open(u);',
    "Object.create({'m'(){return window;}}).m().open(u);",
    'Object.create({get t(){return window;}}).t.open(u);',
    'Object.create({t:window}).t.open(u);',
    'Object.setPrototypeOf({},{m(){return window;}})' +
      '.m().open(u);',
    'Object.setPrototypeOf([],{m:()=>window}).m().open(u);',
    'Object.setPrototypeOf({},{t:window}).t.open(u);',
    'class C{} C.prototype.m=function(){return window;}; ' +
      'new C().m().open(u);',
    'class C{} C.prototype.m=()=>window; ' +
      'new C().m().open(u);',
    "class C{} C.prototype['m']=function(){return window;};" +
      ' new C().m().open(u);',
    'class C{} C.prototype.t=window; new C().t.open(u);',
    'Object.create({m(){return setTimeout;}})' +
      ".m()('x()', 0);",
    // Awaited async identity and Array.fromAsync.
    '(async()=>{ (await ({async m(){return window;}})' +
      '.m()).open(u); })();',
    '(async()=>{ (await ({m:async()=>window}).m())' +
      '.open(u); })();',
    '(async()=>{ (await (async()=>window)()).open(u); })();',
    'class C{ async m(){return window;} } ' +
      '(async()=>{ (await new C().m()).open(u); })();',
    'class C{ static async m(){return window;} } ' +
      '(async()=>{ (await C.m()).open(u); })();',
    'class C{ m=async()=>window; } ' +
      '(async()=>{ (await new C().m()).open(u); })();',
    '(async()=>{ (await Promise.resolve(window))' +
      '.open(u); })();',
    '(async()=>{ (await Array.fromAsync([window]))[0]' +
      '.open(u); })();',
    '(await Array.fromAsync([window])).at(0).open(u);',
    '(await Array.fromAsync([window])).pop().open(u);',
    '(await Array.fromAsync(new Set([window])))[0]' +
      '.open(u);',
    '(async()=>{ (await Array.fromAsync([document]))[0]' +
      '.write(x); })();',
    // Iterator.from([window]) in its forms.
    'Iterator.from([window]).next().value.open(u);',
    'Iterator.from([window]).toArray()[0].open(u);',
    'Iterator.from([window]).toArray().at(0).open(u);',
    '[...Iterator.from([window])][0].open(u);',
    'Array.from(Iterator.from([window]))[0].open(u);',
    'for (const x of Iterator.from([window])) x.open(u);',
    'for (const x of Iterator.from([window])) ' +
      '{ x.open(u); }',
    'Iterator.from([window]).drop(0).next().value.open(u);',
    'Iterator.from([window]).take(1).toArray()[0].open(u);',
    "Iterator['from']([window]).next().value.open(u);",
    'globalThis.Iterator.from([window]).next()' +
      '.value.open(u);',
    'Iterator.from(new Set([window])).next()' +
      '.value.open(u);',
    'Iterator.from([location]).next().value.assign(u);',
    'for (const x of Iterator.from([document])) x.write(x);',
    "Iterator.from([setTimeout]).next().value('x()', 0);",
    // submit on a generic/bracket/compound receiver
    // and on a deterministic form (the generic
    // obj.submit() controls of the round-26/28
    // mirrors move here, superseded by this pin).
    'el.submit();',
    'formEl.submit();',
    'obj.submit();',
    "el['submit']();",
    "el['sub'+'mit']();",
    "const k='submit'; el[k]();",
    'el?.submit();',
    'document.forms[0].submit();',
    "document.forms.namedItem('x').submit();",
    "document.querySelector('form').submit();",
    "document.getElementsByTagName('form')[0].submit();",
    "document.forms[0]['submit']();",
    // Deterministic-form action and generic ping.
    'document.forms[0].action=u;',
    "document.forms.namedItem('x').action=u;",
    "document.querySelector('form').action=u;",
    "document.getElementsByTagName('form')[0].action=u;",
    "document.forms[0]['action']=u;",
    "document.forms[0]['act'+'ion']=u;",
    'document.forms.myForm.action=u;',
    'el.ping=u;',
    'aEl.ping=u;',
    "el['ping']=u;",
    "el['pi'+'ng']=u;",
    'el.ping+=u;',
    // Generic href/formAction (offline already).
    'el.href=u;',
    'buttonEl.formAction=u;',
    "el['href']=u;",
    "el['hr'+'ef']=u;",
    "const k='href'; el[k]=u;",
    "buttonEl['formAction']=u;",
    'el.href+=u;',
    'a.href=u;'
  ]) {
    assert.ok(srcEvasionProblems('src/x.js', code).length > 0,
      'round-29 name must fail in the twin: ' + code);
  }
  for (const code of [
    // Shipped/legitimate controls.
    'a.href = URL.createObjectURL(blob);',
    "a['href'] = URL.createObjectURL(blob);",
    'audio.src = muezzin.regular;',
    "document.createElement('div');",
    "document.fonts.load('16px X');",
    "document.fonts.load('16px X', 'x');",
    "el.style.backgroundImage = " +
      "'cross-fade(\"x\" 50%, \"y\")';",
    "el.style.backgroundImage = 'image(\"x\")';",
    'link.imagesrcset = u;',
    'const x = link.imagesrcset;',
    // Generic properties on an ordinary object stay
    // green (a generic .background= already flags
    // since the round-26 mirror; its style/dataset
    // forms are the green ones).
    'obj.data = u;',
    'obj.action = u;',
    'el.action = u;',
    'obj.poster = u;',
    "el.style.background = 'red';",
    'el.dataset.background = u;',
    'el.dataset.href = u;',
    'el.dataset.ping = u;',
    'el.dataset.formAction = u;',
    'const h = el.href;',
    'const p = el.ping;',
    'const f = buttonEl.formAction;',
    'const a = document.forms[0].action;',
    "document.querySelector('div').action = u;",
    'const opts = {submit: 1, ping: 2, href: 3};',
    "const label = 'submit'; el.textContent = label;",
    'class C{ submit(){ tick(); } }',
    'const o = {submit(){ tick(); }};',
    'submit();',
    'function submit(){ tick(); } submit();',
    // Foo counterparts of every identity form.
    'class C{ m=()=>foo; } new C().m().open(u);',
    'class C{ static m=function(){return foo;}; } ' +
      'C.m().open(u);',
    "class C{ 'm'(){return foo;} } new C().m().open(u);",
    '({m(){return foo;}}).m.bind(null)().open(u);',
    'class C{ #m(){return foo;} n(){return this.#m();} } ' +
      'new C().n().open(u);',
    'class C extends (class{ m(){return foo;} }){} ' +
      'new C().m().open(u);',
    'Object.create({m(){return foo;}}).m().open(u);',
    'Object.setPrototypeOf({},{m(){return foo;}})' +
      '.m().open(u);',
    'class C{} C.prototype.m=function(){return foo;}; ' +
      'new C().m().open(u);',
    '(async()=>{ (await ({async m(){return foo;}}).m())' +
      '.open(u); })();',
    '(async()=>{ (await Array.fromAsync([foo]))[0]' +
      '.open(u); })();',
    'Iterator.from([foo]).next().value.open(u);',
    'Iterator.from([foo]).toArray()[0].open(u);',
    '[...Iterator.from([foo])][0].open(u);',
    'for (const x of Iterator.from([foo])) x.open(u);',
    // An unawaited async identity is a Promise, and
    // the await-without-parens spelling throws on
    // the member; both stay green.
    '({async m(){return window;}}).m().open(u);',
    'class C{ async m(){return window;} } ' +
      'new C().m().open(u);',
    '(async () => window)().open(u);',
    'async function f(){ await ' +
      '({async m(){return window;}}).m().open(u); }',
    'Array.fromAsync([window])[0].open(u);',
    // Non-identity selections stay green.
    'Iterator.from([window]).drop(1).next()' +
      '.value.open(u);',
    'Iterator.from([window]).take(0).toArray()[0]' +
      '.open(u);',
    // The documented dataflow bound stays green:
    // alias through a variable, a class bound
    // through a variable, Object.values.
    'const w = window; Iterator.from([w]).next()' +
      '.value.open(u);',
    'const C = class { m = () => window; }; ' +
      'new C().m().open(u);',
    'Object.values({a: window})[0].open(u);',
    'setTimeout(function () { tick(); }, 0);'
  ]) {
    assert.deepEqual(srcEvasionProblems('src/x.js', code), [],
      'legitimate spelling must pass: ' + code);
  }
  // End-to-end on the shipped files: green alone,
  // flagged with a round-29 name appended.
  const shipped = read('src/app.js');
  assert.deepEqual(
    srcEvasionProblems('src/app.js', shipped), [],
    'shipped app.js false-positive');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\nel.submit();\n').length > 0,
    'appended el.submit not flagged');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\nIterator.from([window]).next()' +
    '.value.open(u);\n').length > 0,
    'appended Iterator.from open not flagged');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\nclass C29{ m=()=>window; } ' +
    'new C29().m().open(u);\n').length > 0,
    'appended class-field open not flagged');
  const settings = read('src/settings-app.js');
  assert.deepEqual(
    srcEvasionProblems('src/settings-app.js', settings),
    [], 'shipped settings-app.js false-positive');
  // Documented twin bounds remain bounds, not
  // failures: regex form scan with no placeholder
  // scanner (a comment spelling an exact call form
  // flags here where offline stays green — stricter
  // on comment forms; the blanket Reflect refusal is
  // likewise stricter than offline), first-level
  // html/js only, the rest of the offline sink
  // family offline-only in part, and a renamed/
  // computed-elsewhere receiver (alias through a
  // variable, Object.values, a callback extraction,
  // a class bound through a variable, an identity
  // use separated from its literal definition) is
  // dataflow outside this scan — what this twin
  // cannot mirror is documented here, not claimed.
  // Offline remains the primary gate.
});

test('src evasion gate mirrors the round-30 names ' +
    '(round-30 riding mirror, synthetic)', () => {
  // The round-30 literal-identity and
  // deterministic-dispatch names as the round-30
  // gates audit found them passing this twin —
  // static block, constructor arrow/return,
  // super.m() through a wrapper, literal
  // __proto__, descriptor arrow value,
  // defineProperty/assign on the prototype,
  // function-constructor and C.prototype=,
  // setPrototypeOf on an instance,
  // Object.create((class{…}).prototype),
  // getPrototypeOf(new C()), awaited
  // Promise.all/race/any, Reflect.apply on a
  // literal method, bind twice — on
  // window/document/location/setTimeout/frames
  // alike — plus formEl/myForm/
  // formElement.action= and click() on a
  // deterministic link receiver.
  for (const code of [
    // Static block assigning the identity.
    'class C{ static { C.m=()=>window; } } C.m().open(u);',
    'class C{ static { this.m=()=>window; } } C.m().open(u);',
    'class C{ static { C.prototype.m=()=>window; } } new C().m().open(u);',
    'class C{ static { C.m=function(){return window;}; } } C.m().open(u);',
    'class C{ static { this.t=window; } } C.t.open(u);',
    'class C{ static { C.prototype.t=window; } } new C().t.open(u);',
    '(class{ static { this.m=()=>window; } }).m().open(u);',
    'class C{ static { C.m=()=>document; } } C.m().write(x);',
    'class C{ static { this.m=()=>location; } } C.m().assign(u);',
    'class C{ static { C.prototype.m=()=>setTimeout; } } new C().m()(\'x()\', 0);',
    'class C{ static { C.m=()=>frames; } } C.m().open(u);',
    // Constructor: this.m= arrow and returning a
    // literal object.
    'class C{ constructor(){ this.m=()=>window; } } new C().m().open(u);',
    'class C{ constructor(){ this.m=function(){return window;}; } } new C().m().open(u);',
    'class C{ constructor(){ this.t=window; } } new C().t.open(u);',
    'new (class{ constructor(){ this.m=()=>window; } })().m().open(u);',
    'class C{ constructor(){ return {m:()=>window}; } } new C().m().open(u);',
    'class C{ constructor(){ return {m(){return window;}}; } } new C().m().open(u);',
    'class C{ constructor(){ return {t:window}; } } new C().t.open(u);',
    'class C{ constructor(){ return {m:()=>document}; } } new C().m().write(x);',
    // super.m() through a wrapper over a literal
    // base.
    'class C extends (class{ m(){return window;} }){ n(){return super.m();} } new C().n().open(u);',
    'class C extends class{ m(){return window;} }{ n(){return super.m();} } new C().n().open(u);',
    'class C extends (class{ m=()=>window; }){ n(){return super.m();} } new C().n().open(u);',
    'class C extends (class{ get t(){return window;} }){ n(){return super.t;} } new C().n().open(u);',
    'class C extends (class{ t=window; }){ n(){return super.t;} } new C().n().open(u);',
    'new (class extends (class{ m(){return location;} }){ n(){return super.m();} })().n().assign(u);',
    // Literal __proto__ method.
    '({__proto__:{m(){return window;}}}).m().open(u);',
    '({__proto__:{m:()=>window}}).m().open(u);',
    '({__proto__:{get t(){return window;}}}).t.open(u);',
    '({__proto__:{t:window}}).t.open(u);',
    '({__proto__:{m(){return frames;}}}).m().open(u);',
    // Object.create descriptor with an arrow
    // value, and its defineProperty sisters.
    'Object.create(Object.prototype,{m:{value:()=>window}}).m().open(u);',
    'Object.create(null,{m:{value:function(){return window;}}}).m().open(u);',
    'Object.create(Object.prototype,{t:{value:window}}).t.open(u);',
    'Object.create(Object.prototype,{t:{get:()=>window}}).t.open(u);',
    'Object.create(Object.prototype,{t:{get(){return window;}}}).t.open(u);',
    'Object.defineProperty({},\'m\',{value:()=>window}).m().open(u);',
    'class C{} Object.defineProperty(C.prototype,\'m\',{value:()=>window}); new C().m().open(u);',
    'Object.defineProperties(C.prototype,{m:{value:()=>window}}); new C().m().open(u);',
    'Object.defineProperty(C,\'m\',{value:()=>window}); C.m().open(u);',
    'Object.defineProperty(C.prototype,\'t\',{value:window}); new C().t.open(u);',
    'Object.defineProperty(C.prototype,\'m\',{value:()=>document}); new C().m().write(x);',
    // defineProperty/assign on the prototype
    // (assign here; defineProperty above).
    'class C{} Object.assign(C.prototype,{m(){return window;}}); new C().m().open(u);',
    'Object.assign(C.prototype,{m:()=>window}); new C().m().open(u);',
    'Object.assign(C,{m(){return window;}}); C.m().open(u);',
    'Object.assign(C.prototype,{t:window}); new C().t.open(u);',
    // Function-constructor, including the
    // C.prototype= reassignment.
    'function C(){} C.prototype.m=function(){return window;}; new C().m().open(u);',
    'function C(){ this.m=()=>window; } new C().m().open(u);',
    'function C(){ this.t=window; } new C().t.open(u);',
    'function C(){} C.prototype={m(){return window;}}; new C().m().open(u);',
    'function C(){} C.prototype={m:()=>window}; new C().m().open(u);',
    'function C(){} C.prototype={t:window}; new C().t.open(u);',
    'function C(){} C.prototype={m(){return setTimeout;}}; new C().m()(\'x()\', 0);',
    // setPrototypeOf on an instance.
    'Object.setPrototypeOf(new (class{}),{m(){return window;}}).m().open(u);',
    'class C{} Object.setPrototypeOf(new C(),{m:()=>window}).m().open(u);',
    'Object.setPrototypeOf(new C(),{t:window}).t.open(u);',
    // Object.create((class{…}).prototype).
    'Object.create((class{ m(){return window;} }).prototype).m().open(u);',
    'Object.create((class{ m=()=>window; }).prototype).m().open(u);',
    'Object.create((class{ get t(){return window;} }).prototype).t.open(u);',
    'class C{ m(){return window;} } Object.create(C.prototype).m().open(u);',
    // getPrototypeOf(new C()).
    'Object.getPrototypeOf(new (class{ m(){return window;} })).m().open(u);',
    'class C{ m(){return window;} } Object.getPrototypeOf(new C()).m().open(u);',
    'Object.getPrototypeOf(new (class{ m=()=>location; })).m().assign(u);',
    // Awaited Promise.all/race/any on a literal
    // (allSettled sister included).
    '(async()=>{ (await Promise.all([window]))[0].open(u); })();',
    '(await Promise.all([window])).at(0).open(u);',
    '(await Promise.all([window])).pop().open(u);',
    '(async()=>{ (await Promise.race([window])).open(u); })();',
    '(async()=>{ (await Promise.any([window])).open(u); })();',
    '(async()=>{ (await Promise.race([document])).write(x); })();',
    '(async()=>{ (await Promise.any([location])).assign(u); })();',
    '(async()=>{ (await Promise.all([setTimeout]))[0](\'x()\', 0); })();',
    '(async()=>{ (await Promise.race([frames])).open(u); })();',
    '(async()=>{ (await Promise.allSettled([window]))[0].value.open(u); })();',
    '(async()=>{ (await Promise[\'race\']([window])).open(u); })();',
    // Reflect.apply on a literal method and bind
    // twice.
    'Reflect.apply(({m(){return window;}}).m,null,[]).open(u);',
    'Reflect.apply(({m:()=>window}).m,null,[]).open(u);',
    'class C{ m(){return window;} } Reflect.apply(new C().m,null,[]).open(u);',
    '({m(){return window;}}).m.bind(null).bind(null)().open(u);',
    '({m:()=>window}).m.bind(null).bind(null)().open(u);',
    '({m(){return window;}}).m[\'bind\'](null).bind(null)().open(u);',
    'class C{ m(){return window;} } new C().m.bind(null).bind(null)().open(u);',
    'class C{ static m(){return document;} } C.m.bind(null).bind(null)().write(x);',
    '({m(){return window;}}).m.bind(null).bind(null).bind(null)().open(u);',
    // Deterministic dispatch: named form
    // receivers and deterministic link click.
    'formEl.action=u;',
    'myForm.action=u;',
    'formElement.action=u;',
    'formEl[\'action\']=u;',
    'myForm.action+=u;',
    'const k=\'action\'; formElement[k]=u;',
    'document.links[0].click();',
    'document.links.item(0).click();',
    'document.links.namedItem(\'x\').click();',
    'document.links.myLink.click();',
    'document.querySelector(\'a\').click();',
    'querySelector(\'a\').click();',
    'document.querySelectorAll(\'a\')[0].click();',
    'document.getElementsByTagName(\'a\')[0].click();',
    'getElementsByTagName(\'a\')[0].click();',
    'document.querySelector(\'a[href]\').click();',
    'document.links[0][\'click\']();',
    'document.querySelector(\'a\')?.click();'
  ]) {
    assert.ok(srcEvasionProblems('src/x.js', code).length > 0,
      'round-30 name must fail in the twin: ' + code);
  }
  for (const code of [
    // Shipped/legitimate dispatch controls.
    'obj.action=u;',
    'el.action=u;',
    'document.querySelector(\'div\').click();',
    'querySelector(\'div\').click();',
    'document.querySelector(\'article\').click();',
    'a.click();',
    'input.click();',
    'a.href = URL.createObjectURL(blob); a.click();',
    'const x = formEl.action;',
    'formEl.dataset.action = u;',
    'const c = document.links[0].click;',
    'const c2 = document.querySelector(\'a\').click;',
    // Foo counterparts of every identity form.
    'class C{ static { C.m=()=>foo; } } C.m().open(u);',
    'class C{ static { this.m=()=>foo; } } C.m().open(u);',
    'class C{ constructor(){ this.m=()=>foo; } } new C().m().open(u);',
    'class C{ constructor(){ return {m:()=>foo}; } } new C().m().open(u);',
    'class C extends (class{ m(){return foo;} }){ n(){return super.m();} } new C().n().open(u);',
    '({__proto__:{m(){return foo;}}}).m().open(u);',
    'Object.create(Object.prototype,{m:{value:()=>foo}}).m().open(u);',
    'Object.defineProperty(C.prototype,\'m\',{value:()=>foo}); new C().m().open(u);',
    'Object.assign(C.prototype,{m(){return foo;}}); new C().m().open(u);',
    'function C(){ this.m=()=>foo; } new C().m().open(u);',
    'function C(){} C.prototype={m(){return foo;}}; new C().m().open(u);',
    'Object.setPrototypeOf(new (class{}),{m(){return foo;}}).m().open(u);',
    'Object.create((class{ m(){return foo;} }).prototype).m().open(u);',
    'Object.getPrototypeOf(new (class{ m(){return foo;} })).m().open(u);',
    '(async()=>{ (await Promise.all([foo]))[0].open(u); })();',
    '(async()=>{ (await Promise.race([foo])).open(u); })();',
    '(async()=>{ (await Promise.any([foo])).open(u); })();',
    '({m(){return foo;}}).m.bind(null).bind(null)().open(u);',
    // An unawaited Promise.all/race/any is a
    // Promise, and the member after an
    // unparenthesised await binds to the promise;
    // both stay green.
    'Promise.race([window]).open(u);',
    'async function f(){ await Promise.race([window]).open(u); }',
    'Promise.all([window])[0].open(u);',
    // The documented dataflow bound stays green:
    // alias through a variable, a class bound
    // through a variable, a use separated from its
    // literal definition, Object.values.
    'const w = window; class C{ static { C.m=()=>w; } } C.m().open(u);',
    'const C = class{ static { this.m=()=>window; } }; C.m().open(u);',
    'class C{ static { C.m=()=>window; } } const f = C.m; f().open(u);',
    'Object.values({a: window})[0].open(u);',
    'setTimeout(function () { tick(); }, 0);'
  ]) {
    assert.deepEqual(srcEvasionProblems('src/x.js', code), [],
      'legitimate spelling must pass: ' + code);
  }
  // End-to-end on the shipped files: green alone,
  // flagged with a round-30 name appended.
  const shipped = read('src/app.js');
  assert.deepEqual(
    srcEvasionProblems('src/app.js', shipped), [],
    'shipped app.js false-positive');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\nformEl.action=u;\n').length > 0,
    'appended formEl.action not flagged');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\ndocument.links[0].click();\n')
    .length > 0,
    'appended document.links click not flagged');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\nclass C30{ static { C30.m=()=>window; } } ' +
    'C30.m().open(u);\n').length > 0,
    'appended static-block open not flagged');
  const settings = read('src/settings-app.js');
  assert.deepEqual(
    srcEvasionProblems('src/settings-app.js', settings),
    [], 'shipped settings-app.js false-positive');
  // Documented twin bounds remain bounds, not
  // failures: regex form scan with no placeholder
  // scanner (a comment or string spelling an exact
  // form flags here where offline stays green —
  // stricter on comment/string forms; the blanket
  // Reflect refusal is likewise stricter than
  // offline), first-level html/js only, part of
  // the offline sink family offline-only, the
  // identity patterns require the immediate use
  // after the literal definition, other form-ish
  // receiver names beyond formEl/myForm/
  // formElement are not pinned here, and a
  // renamed/computed-elsewhere receiver (alias
  // through a variable, Object.values, a callback
  // extraction, a class bound through a variable)
  // is dataflow outside this scan — what this twin
  // cannot mirror is documented here, not claimed.
  // Offline remains the primary gate.
});

test('src evasion gate mirrors the round-31 names ' +
    '(round-31 riding mirror, synthetic)', () => {
  // The round-31 literal-identity and deterministic-
  // dispatch sisters as the round-31 gates audit
  // found them passing this twin while offline/
  // round12/the contracts caught them — static
  // assign/define/bracket, constructor bracket and
  // a returned getter, super getter/static/call and
  // super['m'](), a get descriptor, defineProperties
  // on a literal, assign on an instance, groupBy in
  // every form, fromAsync identity mappers, a nested
  // Promise.all, a tagged-template identity in every
  // body, awaited Promise.try/new Promise, freeze/
  // seal/preventExtensions identity, constructor
  // assign/define on this, logical/destructuring
  // assignment and if(true)/try inside static blocks
  // and constructors, a constructor returning an
  // assign/create-descriptor/instance — on window/
  // document/location/setTimeout/frames alike — plus
  // form2/formA/formEl2/loginForm.action= and click()
  // on ':is(a)'/':where(a)'/':is(a,area)'/'area'.
  for (const code of [
    // Static-block assign/define/bracket.
    'class C{ static { Object.assign(C,{m:()=>window}); } } C.m().open(u);',
    'class C{ static { Object.assign(this,{m:()=>window}); } } C.m().open(u);',
    'class C{ static { Object.assign(C.prototype,{m:()=>window}); } } new C().m().open(u);',
    '(class{ static { Object.assign(this,{m:()=>window}); } }).m().open(u);',
    'class C{ static { Object.defineProperty(C,\'m\',{value:()=>window}); } } C.m().open(u);',
    'class C{ static { Object.defineProperty(this,\'t\',{get:()=>window}); } } C.t.open(u);',
    'class C{ static { Object.defineProperties(C,{m:{value:()=>window}}); } } C.m().open(u);',
    'class C{ static { Object.defineProperties(C.prototype,{t:{get(){return window;}}}); } } new C().t.open(u);',
    'class C{ static { C[\'m\']=()=>window; } } C.m().open(u);',
    'class C{ static { this[\'m\']=()=>window; } } C.m().open(u);',
    'class C{ static { C.prototype[\'t\']=window; } } new C().t.open(u);',
    'class C{ static { Object.assign(C,{m:()=>document}); } } C.m().write(x);',
    'class C{ static { C[\'m\']=()=>location; } } C.m().assign(u);',
    'class C{ static { Object.defineProperty(C,\'m\',{value:()=>setTimeout}); } } C.m()(\'x()\', 0);',
    'class C{ static { Object.assign(C,{m:()=>frames}); } } C.m().open(u);',
    // Constructor bracket and a returned getter.
    'class C{ constructor(){ this[\'m\']=()=>window; } } new C().m().open(u);',
    'new (class{ constructor(){ this[\'t\']=window; } })().t.open(u);',
    'class C{ constructor(){ return {get t(){return window;}}; } } new C().t.open(u);',
    'class C{ constructor(){ return {get t(){return document;}}; } } new C().t.write(x);',
    'new (class{ constructor(){ return {get t(){return window;}}; } })().t.open(u);',
    'class C{ constructor(){ this[\'m\']=()=>location; } } new C().m().assign(u);',
    // super getter/static/call and super['m']().
    'class C extends (class{ get t(){return window;} }){ n(){return super.t;} } new C().n().open(u);',
    'class C extends (class{ m(){return window;} }){ get t(){return super.m();} } new C().t.open(u);',
    'class C extends (class{ static m(){return window;} }){ static n(){return super.m();} } C.n().open(u);',
    'class C extends (class{ static get t(){return window;} }){ static n(){return super.t;} } C.n().open(u);',
    'class C extends (class{ static m(){return window;} }){ static get t(){return super.m();} } C.t.open(u);',
    'class C extends (class{ m(){return window;} }){ n(){return super[\'m\']();} } new C().n().open(u);',
    'class C extends (class{ get t(){return window;} }){ n(){return super["t"];} } new C().n().open(u);',
    'new (class extends (class{ m(){return window;} }){ n(){return super[\'m\']();} })().n().open(u);',
    'class C extends (class{ constructor(){return {m:()=>window};} }){ constructor(){super();} } new C().m().open(u);',
    'class C extends (class{ constructor(){Object.assign(this,{m:()=>window});} }){ constructor(){super();} } new C().m().open(u);',
    'class C extends (class{ constructor(){this.m=()=>window;} }){ constructor(){super();} } new C().m().open(u);',
    'class C extends (class{ constructor(){return Object.assign({},{m:()=>window});} }){ constructor(){super();} } new C().m().open(u);',
    'class C extends (class{ static m(){return frames;} }){ static n(){return super.m();} } C.n().open(u);',
    // Get descriptor, defineProperties on a literal,
    // assign on an instance.
    'Object.defineProperty({},\'t\',{get:()=>window}).t.open(u);',
    'Object.defineProperty({},\'t\',{get(){return window;}}).t.open(u);',
    'Object.defineProperties({},{m:{value:()=>window}}).m().open(u);',
    'Object.defineProperties({},{t:{get:()=>window}}).t.open(u);',
    'Object.defineProperties({},{t:{value:window}}).t.open(u);',
    'Object.defineProperties(new (class{}),{m:{value:()=>window}}).m().open(u);',
    'Object.assign(new (class{}),{m:()=>window}).m().open(u);',
    'Object.assign(new C(),{m:()=>window}).m().open(u);',
    'Object.assign({},{m:()=>window}).m().open(u);',
    'Object.assign([],{m:()=>window}).m().open(u);',
    'Object.defineProperty(new (class{}),\'t\',{get:()=>window}).t.open(u);',
    'Object.defineProperties(C,{t:{get:()=>window}}); C.t.open(u);',
    'Object.defineProperty({},\'t\',{get:()=>document}).t.write(x);',
    // groupBy in every form.
    'Object.groupBy([window],x=>\'a\').a[0].open(u);',
    'Object.groupBy([window],x=>\'a\').a.at(0).open(u);',
    'Object.groupBy([window],x=>\'a\')[\'a\'][0].open(u);',
    'Object.groupBy([window],()=>\'a\').a[0].open(u);',
    'Object.groupBy([window],x=>{return \'a\';}).a[0].open(u);',
    'Object.groupBy([window],function(x){return \'a\';}).a[0].open(u);',
    'Map.groupBy([window],x=>\'a\').get(\'a\')[0].open(u);',
    'Map.groupBy([window],x=>\'a\').get(\'a\').at(0).open(u);',
    'Map.groupBy([window],x=>\'a\').get(\'a\').pop().open(u);',
    'Object.groupBy(new Set([window]),x=>\'a\').a[0].open(u);',
    'Object.groupBy([document],x=>\'a\').a[0].write(x);',
    'Map.groupBy([location],x=>\'a\').get(\'a\').at(0).assign(u);',
    'Object.groupBy([setTimeout],x=>\'a\').a[0](\'x()\', 0);',
    'Map.groupBy([frames],x=>\'a\').get(\'a\')[0].open(u);',
    // fromAsync identity mappers in every spelling.
    '(async()=>{ (await Array.fromAsync([window],x=>x))[0].open(u); })();',
    '(async()=>{ (await Array.fromAsync([window],async x=>x))[0].open(u); })();',
    '(async()=>{ (await Array.fromAsync([window],(x)=>(x)))[0].open(u); })();',
    '(async()=>{ (await Array.fromAsync([window],(x)=>x))[0].open(u); })();',
    '(async()=>{ (await Array.fromAsync([window],x=>{return x;}))[0].open(u); })();',
    '(async()=>{ (await Array.fromAsync([window],async x=>{return x;}))[0].open(u); })();',
    '(async()=>{ (await Array.fromAsync([window],function(x){return x;}))[0].open(u); })();',
    '(async()=>{ (await Array.fromAsync(new Set([window]),async x=>x))[0].open(u); })();',
    '(async()=>{ (await Array.fromAsync([document],async x=>x))[0].write(x); })();',
    '(async()=>{ (await Array.fromAsync([location],(x)=>(x)))[0].assign(u); })();',
    '(async()=>{ (await Array.fromAsync([setTimeout],x=>x))[0](\'x()\', 0); })();',
    // Nested awaited Promise.all and sisters.
    '(async()=>{ (await Promise.all([[window]]))[0][0].open(u); })();',
    '(async()=>{ (await Promise.all([[window]])).at(0).at(0).open(u); })();',
    '(async()=>{ (await Promise.all([[[window]]]))[0][0][0].open(u); })();',
    '(async()=>{ (await Promise.race([[window]]))[0].open(u); })();',
    '(async()=>{ (await Promise.allSettled([[window]]))[0].value[0].open(u); })();',
    '(async()=>{ (await Promise.all([[document]]))[0][0].write(x); })();',
    // Tagged-template literal identity, every body.
    '((s)=>window)`x`.open(u);',
    '((s)=>window)``.open(u);',
    '((s,...v)=>window)`x${1}y`.open(u);',
    '(()=>window)`x`.open(u);',
    '(function(s){return window;})`x`.open(u);',
    '((s)=>{return window;})`x`.open(u);',
    '((s)=>document)`x`.write(x);',
    '((s)=>location)`x`.assign(u);',
    '((s)=>setTimeout)`x`(\'x()\', 0);',
    '((s)=>frames)``.open(u);',
    // Awaited Promise.try / new Promise.
    '(async()=>{ (await Promise.try(()=>window)).open(u); })();',
    '(async()=>{ (await Promise.try(async ()=>window)).open(u); })();',
    '(async()=>{ (await Promise.try(()=>{return window;})).open(u); })();',
    '(async()=>{ (await Promise.try(function(){return window;})).open(u); })();',
    '(async()=>{ (await Promise.try(x=>x,window)).open(u); })();',
    '(async()=>{ (await new Promise(r=>r(window))).open(u); })();',
    '(async()=>{ (await new Promise((resolve,reject)=>{resolve(window);})).open(u); })();',
    '(async()=>{ (await new Promise(function(resolve){resolve(window);})).open(u); })();',
    '(async()=>{ (await Promise.try(()=>document)).write(x); })();',
    '(async()=>{ (await new Promise(r=>r(location))).assign(u); })();',
    '(async()=>{ (await Promise.try(()=>setTimeout))(\'x()\', 0); })();',
    // freeze/seal/preventExtensions identity.
    'Object.freeze(window).open(u);',
    'Object.seal([window])[0].open(u);',
    'Object.preventExtensions({m(){return window;}}).m().open(u);',
    'Object.freeze({t:window}).t.open(u);',
    'Object.seal(()=>window)().open(u);',
    'Object.preventExtensions(document).write(x);',
    'Object.freeze(location).assign(u);',
    'Object.seal(setTimeout)(\'x()\', 0);',
    'Object.freeze(new (class{ m(){return window;} })).m().open(u);',
    'Object.preventExtensions([frames])[0].open(u);',
    // Constructor assign/define on this.
    'class C{ constructor(){ Object.assign(this,{m:()=>window}); } } new C().m().open(u);',
    'class C{ constructor(){ Object.assign(this,{t:window}); } } new C().t.open(u);',
    'class C{ constructor(){ Object.defineProperty(this,\'m\',{value:()=>window}); } } new C().m().open(u);',
    'class C{ constructor(){ Object.defineProperty(this,\'t\',{get:()=>window}); } } new C().t.open(u);',
    'class C{ constructor(){ Object.defineProperties(this,{m:{value:()=>window}}); } } new C().m().open(u);',
    'new (class{ constructor(){ Object.defineProperty(this,\'m\',{value:()=>window}); } })().m().open(u);',
    'class C{ constructor(){ Object.assign(this,{m:()=>document}); } } new C().m().write(x);',
    'class C{ constructor(){ Object.defineProperty(this,\'m\',{value:()=>location}); } } new C().m().assign(u);',
    // Logical/destructuring assignment and if(true)/
    // try inside static blocks and constructors.
    'class C{ static { C.m??=()=>window; } } C.m().open(u);',
    'class C{ static { C.m||=()=>window; } } C.m().open(u);',
    'class C{ static { [C.m]=[()=>window]; } } C.m().open(u);',
    'class C{ static { ({m:C.m}={m:()=>window}); } } C.m().open(u);',
    'class C{ static { if(true)C.m=()=>window; } } C.m().open(u);',
    'class C{ static { if(true){C.m=()=>window;} } } C.m().open(u);',
    'class C{ static { try{C.m=()=>window;}catch{} } } C.m().open(u);',
    'class C{ static { try{C.m=()=>window;}finally{} } } C.m().open(u);',
    'class C{ static { this.m??=()=>window; } } C.m().open(u);',
    'class C{ static { C.prototype.m??=()=>window; } } new C().m().open(u);',
    'class C{ constructor(){ this.m??=()=>window; } } new C().m().open(u);',
    'class C{ constructor(){ [this.m]=[()=>window]; } } new C().m().open(u);',
    'class C{ constructor(){ ({m:this.m}={m:()=>window}); } } new C().m().open(u);',
    'class C{ constructor(){ if(true)this.m=()=>window; } } new C().m().open(u);',
    'class C{ constructor(){ try{this.m=()=>window;}catch{} } } new C().m().open(u);',
    '(class{ static { this.m??=()=>window; } }).m().open(u);',
    'new (class{ constructor(){ this.m??=()=>window; } })().m().open(u);',
    'class C{ static { C.m??=()=>document; } } C.m().write(x);',
    'class C{ constructor(){ try{this.m=()=>setTimeout;}catch{} } } new C().m()(\'x()\', 0);',
    // Constructor returning assign/create/instance.
    'class C{ constructor(){ return Object.assign({},{m:()=>window}); } } new C().m().open(u);',
    'class C{ constructor(){ return Object.assign(new (class{}),{m:()=>window}); } } new C().m().open(u);',
    'class C{ constructor(){ return Object.create(null,{m:{value:()=>window}}); } } new C().m().open(u);',
    'class C{ constructor(){ return Object.create(null,{t:{get:()=>window}}); } } new C().t.open(u);',
    'class C{ constructor(){ return new (class{m(){return window;}}); } } new C().m().open(u);',
    'class C{ constructor(){ return new (class{get t(){return window;}}); } } new C().t.open(u);',
    'class C{ constructor(){ return Object.assign({},{m:()=>document}); } } new C().m().write(x);',
    'class C{ constructor(){ return new (class{m(){return location;}}); } } new C().m().assign(u);',
    // Deterministic dispatch: named form receivers
    // and deterministic link click.
    'form2.action=u;',
    'formA.action=u;',
    'formEl2.action=u;',
    'loginForm.action=u;',
    'form_1.action=u;',
    'my_form.action=u;',
    'FORM.action=u;',
    'aForm.action=u;',
    'form2[\'action\']=u;',
    'loginForm.action+=u;',
    'document.querySelector(\':is(a)\').click();',
    'document.querySelector(\':where(a)\').click();',
    'document.querySelector(\':is(a,area)\').click();',
    'document.querySelector(\':where(area)\').click();',
    'document.querySelector(\'area\').click();',
    'document.querySelectorAll(\':is(a)\')[0].click();',
    'document.getElementsByTagName(\'area\')[0].click();',
    'querySelector(\':where(a,area)\').click();'
  ]) {
    assert.ok(srcEvasionProblems('src/x.js', code).length > 0,
      'round-31 name must fail in the twin: ' + code);
  }
  for (const code of [
    // Shipped/legitimate dispatch controls.
    'obj.action=u;',
    'el.action=u;',
    'platform.action=u;',
    'format.action=u;',
    'document.querySelector(\'div\').click();',
    'document.querySelector(\'article\').click();',
    'document.querySelector(\':is(div,a)\').click();',
    'document.querySelector(\':where(div)\').click();',
    'document.querySelector(\'a,div\').click();',
    'a.click();',
    'a.href = URL.createObjectURL(blob); a.click();',
    'const x = form2.action;',
    'form2.dataset.action = u;',
    // Foo counterparts of every identity family.
    'class C{ static { Object.assign(C,{m:()=>foo}); } } C.m().open(u);',
    'class C{ static { Object.defineProperty(C,\'m\',{value:()=>foo}); } } C.m().open(u);',
    'class C{ static { C[\'m\']=()=>foo; } } C.m().open(u);',
    'class C{ constructor(){ this[\'m\']=()=>foo; } } new C().m().open(u);',
    'class C{ constructor(){ return {get t(){return foo;}}; } } new C().t.open(u);',
    'class C extends (class{ static m(){return foo;} }){ static n(){return super.m();} } C.n().open(u);',
    'class C extends (class{ m(){return foo;} }){ n(){return super[\'m\']();} } new C().n().open(u);',
    'Object.defineProperty({},\'t\',{get:()=>foo}).t.open(u);',
    'Object.defineProperties({},{m:{value:()=>foo}}).m().open(u);',
    'Object.assign(new (class{}),{m:()=>foo}).m().open(u);',
    'Object.groupBy([foo],x=>\'a\').a[0].open(u);',
    'Map.groupBy([foo],x=>\'a\').get(\'a\').at(0).open(u);',
    '(async()=>{ (await Array.fromAsync([foo],async x=>x))[0].open(u); })();',
    '(async()=>{ (await Promise.all([[foo]]))[0][0].open(u); })();',
    '((s)=>foo)`x`.open(u);',
    '(async()=>{ (await Promise.try(()=>foo)).open(u); })();',
    '(async()=>{ (await new Promise(r=>r(foo))).open(u); })();',
    'Object.freeze(foo).open(u);',
    'Object.seal([foo])[0].open(u);',
    'class C{ constructor(){ Object.assign(this,{m:()=>foo}); } } new C().m().open(u);',
    'class C{ static { C.m??=()=>foo; } } C.m().open(u);',
    'class C{ constructor(){ [this.m]=[()=>foo]; } } new C().m().open(u);',
    'class C{ constructor(){ return Object.assign({},{m:()=>foo}); } } new C().m().open(u);',
    'class C{ constructor(){ return new (class{m(){return foo;}}); } } new C().m().open(u);',
    // Inert/unawaited spellings stay green: &&= on an
    // undefined member assigns nothing, an unawaited
    // fromAsync/Promise.all is a Promise, and an
    // async tagged identity resolves later. (An
    // unawaited Promise.try/new Promise spelling
    // .open flags incidentally through the
    // window).open member pattern — stricter than
    // offline, so it is not claimed green here.)
    'class C{ static { C.m&&=()=>window; } } C.m().open(u);',
    'Array.fromAsync([window],x=>x)[0].open(u);',
    'Promise.all([[window]])[0][0].open(u);',
    '(async (s)=>window)`x`.open(u);',
    // The documented dataflow bound stays green:
    // alias through a variable, a class bound through
    // a variable, a use separated from its literal
    // definition, Object.values, a constructor with
    // parameters or an extra statement, a groupBy key
    // computed in the callback, a non-identity
    // fromAsync mapper.
    'const w = window; class C{ static { Object.assign(C,{m:()=>w}); } } C.m().open(u);',
    'const C = class{ static { Object.assign(this,{m:()=>window}); } }; C.m().open(u);',
    'class C{ static { Object.assign(C,{m:()=>window}); } } const f = C.m; f().open(u);',
    'Object.values({a: window})[0].open(u);',
    'class C{ constructor(x){ this.m=()=>window; } } new C().m().open(u);',
    'class C{ constructor(){ foo(); this.m=()=>window; } } new C().m().open(u);',
    'Object.groupBy([window],x=>k).a[0].open(u);',
    '(async()=>{ (await Array.fromAsync([window],x=>foo))[0].open(u); })();',
    'setTimeout(function () { tick(); }, 0);'
  ]) {
    assert.deepEqual(srcEvasionProblems('src/x.js', code), [],
      'legitimate spelling must pass: ' + code);
  }
  // End-to-end on the shipped files: green alone,
  // flagged with a round-31 name appended.
  const shipped = read('src/app.js');
  assert.deepEqual(
    srcEvasionProblems('src/app.js', shipped), [],
    'shipped app.js false-positive');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\nform2.action=u;\n').length > 0,
    'appended form2.action not flagged');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\ndocument.querySelector(\':is(a)\')' +
    '.click();\n').length > 0,
    'appended :is(a) click not flagged');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\nclass C31{ static { ' +
    'Object.assign(C31,{m:()=>window}); } } ' +
    'C31.m().open(u);\n').length > 0,
    'appended static-assign open not flagged');
  const settings = read('src/settings-app.js');
  assert.deepEqual(
    srcEvasionProblems('src/settings-app.js', settings),
    [], 'shipped settings-app.js false-positive');
  assert.ok(srcEvasionProblems('src/settings-app.js',
    settings + '\nloginForm.action=u;\n').length > 0,
    'appended loginForm.action not flagged');
  // Documented twin bounds remain bounds, not
  // failures: regex form scan with no placeholder
  // scanner (a comment or string spelling an exact
  // form flags here where offline stays green —
  // stricter on comment/string forms; the blanket
  // Reflect refusal is likewise stricter than
  // offline), first-level html/js only, part of
  // the offline sink family offline-only, the
  // identity patterns require the immediate use
  // after the literal definition, a constructor
  // with parameters or an extra statement and a
  // computed groupBy key are the unmodelled-body/
  // dataflow bound, form-ish names outside the
  // pinned list (platform/format) are not pinned
  // here, and a renamed/computed-elsewhere receiver
  // (alias through a variable, Object.values, a
  // callback extraction, a class bound through a
  // variable) is dataflow outside this scan — what
  // this twin cannot mirror is documented here, not
  // claimed. Offline remains the primary gate.
});

test('src evasion gate mirrors the round-32 names ' +
    '(round-32 riding mirror, synthetic)', () => {
  // The round-32 sisters as the round-32 gates
  // audit found them passing this twin (plus the
  // round-31 submit click it lagged) — a
  // deterministic submit click and a default-type
  // button, private static through a public
  // wrapper naming the class, super in a literal
  // object, ((x)=>x).apply/.bind, (window
  // ?.valueOf()) on every root, assign/create/
  // setPrototypeOf carrying the root, an awaited
  // Promise['resolve'], [].concat(window)[0], a
  // literal-receiver map/flatMap/find/filter
  // identity, and the stripper family (template
  // interpolation, division/regex confusion, a
  // comment ending at U+2028/U+2029/\r) as this
  // regex twin spells it.
  for (const code of [
    // Deterministic submit click (round-31 lag).
    'document.querySelector(\'button[type=submit]\').click();',
    'document.querySelector(\'input[type=submit]\').click();',
    'document.querySelector(\'input[type=image]\').click();',
    'document.querySelector("button[type=\\"submit\\"]").click();',
    'document.querySelector(\'BUTTON[TYPE=SUBMIT]\').click();',
    'document.querySelector(\'button.primary[type=submit]\').click();',
    'document.querySelector(\'form button[type=submit]\').click();',
    'document.querySelector(\':is(button[type=submit])\').click();',
    'document.querySelector(\':is(button,input)[type=submit]\').click();',
    'document.querySelector(\':is(button,input)[type=image]\').click();',
    'document.querySelector(\'button[type=submit],input[type=image]\').click();',
    'document.querySelectorAll(\'button[type=submit]\')[0].click();',
    'querySelector(\'input[type=image]\').click();',
    'document.querySelector(\'button[type=submit]\')?.click();',
    'document.querySelector(\'button[type=submit]\').click.call(x);',
    // Default-type button: absent, empty or invalid
    // type is the submit state.
    'document.querySelector(\'button:not([type])\').click();',
    'document.querySelector(\'button[type=""]\').click();',
    'document.querySelector("button[type=\'\']").click();',
    'document.querySelector(\'button[type=foo]\').click();',
    'document.querySelector(\'button[type="foo bar"]\').click();',
    'document.querySelector(\':where(button:not([type]))\').click();',
    'document.querySelector(\':is(button:not([type]))\').click();',
    'document.querySelector(\':is(button)[type=foo]\').click();',
    'document.querySelectorAll(\'button:not([type])\')[0].click();',
    // Private static through a public wrapper
    // naming the class, on every root.
    'class C{static #m(){return window;} static n(){return C.#m();}} C.n().open(u);',
    'class C{static n(){return C.#m();} static #m(){return window;}} C.n().open(u);',
    'class C{static #m(){return document;} static n(){return C.#m();}} C.n().write(x);',
    'class C{static #m(){return location;} static n(){return C.#m();}} C.n().assign(u);',
    'class C{static #m(){return setTimeout;} static n(){return C.#m();}} C.n()(\'x()\',0);',
    'class C{static #t=window; static n(){return C.#t;}} C.n().open(u);',
    'class C{static get #t(){return window;} static n(){return C.#t;}} C.n().open(u);',
    'class C{static #m=()=>window; static n(){return C.#m();}} C.n().open(u);',
    'class C{static #m(){return window;} static get n(){return C.#m();}} C.n.open(u);',
    // super in a literal object.
    '({__proto__:{m(){return window;}}, n(){return super.m();}}).n().open(u);',
    '({__proto__:{m(){return document;}}, n(){return super.m();}}).n().write(x);',
    '({__proto__:{get t(){return window;}}, n(){return super.t;}}).n().open(u);',
    '({__proto__:{m(){return window;}}, n(){return super[\'m\']();}}).n().open(u);',
    '({__proto__:{t:window}, n(){return super.t;}}).n().open(u);',
    '({__proto__:{m:()=>window}, n(){return super.m();}}).n().open(u);',
    '({__proto__:{m(){return window;}}, get n(){return super.m();}}).n.open(u);',
    // Identity function through apply/bind/call.
    '((x) => x).apply(null, [window]).open(u);',
    '((x)=>x).apply(null,[document]).write(x);',
    '((x)=>x).apply(null,[location]).assign(u);',
    '((x)=>x).apply(null,[setTimeout])(\'x()\',0);',
    '(x=>x).apply(null,[window]).open(u);',
    '(function(x){return x;}).apply(null,[window]).open(u);',
    '((x)=>x)[\'apply\'](null,[window]).open(u);',
    '((x)=>x).bind(null,window)().open(u);',
    '((x)=>x).call(null,window).open(u);',
    // Optional-chained valueOf on every root.
    '(window?.valueOf()).open(u);',
    'window?.valueOf().open(u);',
    '(document?.valueOf()).write(x);',
    '(location?.valueOf()).assign(u);',
    '(setTimeout?.valueOf())(\'x()\',0);',
    // assign/create/setPrototypeOf carrying the
    // root itself, on every root.
    'Object.assign(window, {}).open(u);',
    'Object.assign(document, {}).write(x);',
    'Object.assign(location, {}).assign(u);',
    'Object.assign(setTimeout, {})(\'x()\',0);',
    'Object.assign(window,{a:1}).open(u);',
    'Object.create(window).open(u);',
    'Object.create(document).write(x);',
    'Object.create(location).assign(u);',
    'Object.create(setTimeout)(\'x()\',0);',
    'Object.create(window,{}).open(u);',
    'Object.setPrototypeOf({}, window).open(u);',
    'Object.setPrototypeOf({}, document).write(x);',
    'Object.setPrototypeOf({}, location).assign(u);',
    'Object.setPrototypeOf({}, setTimeout)(\'x()\',0);',
    // Awaited Promise bracket resolve and concat
    // extraction on every root.
    '(async()=>{ (await Promise[\'resolve\'](window)).open(u); })();',
    '(async()=>{ (await Promise["resolve"](document)).write(x); })();',
    '[].concat(window)[0].open(u);',
    '[].concat(document)[0].write(x);',
    '[].concat(location)[0].assign(u);',
    '[].concat(setTimeout)[0](\'x()\',0);',
    '[].concat([window])[0].open(u);',
    '[0].concat(document)[1].write(x);',
    // Literal-receiver map/flatMap/find/filter.
    '[window].map(x=>x)[0].open(u);',
    '[window].map((x)=>x)[0].open(u);',
    '[window].flatMap(x=>[x])[0].open(u);',
    '[document].map(x=>x)[0].write(x);',
    '[location].map(x=>x)[0].assign(u);',
    '[setTimeout].map(x=>x)[0](\'x()\',0);',
    '[window].find(()=>true).open(u);',
    '[window].findLast(()=>true).open(u);',
    '[window].find(x=>true).open(u);',
    '[document].find(()=>true).write(x);',
    '[window].filter(()=>true)[0].open(u);',
    'Array.of(window).map(x=>x)[0].open(u);',
    // Stripper family: executed code inside a
    // template interpolation (plain, tagged,
    // nested), between division slashes, and after
    // a comment-ending LineTerminator.
    '`x${window.open(u)}y`;',
    'String.raw`x${window.open(u)}y`;',
    '`x${`y${window.open(u)}z`}w`;',
    '`x${document.write(x)}y`;',
    '`x${document.querySelector(\'button[type=submit]\').click()}y`;',
    'const q = {} / window.open(u) / 2;',
    'x++ / window.open(u) / 2;',
    'x-- / window.open(u) / 2;',
    'const q = {} / document.querySelector(\'button[type=submit]\').click() / 2;',
    '// x\u2028window.open(u);',
    '// x\u2029window.open(u);',
    '// x\rwindow.open(u);',
    '//x\u2028document.querySelector(\'button[type=submit]\').click();',
    'document.querySelector(\'a\') //x\u2028.click();',
    'document.querySelector(\'a\') //x\r.click();',
    'window //x\u2028.open(u);',
    'form2 //x\u2028.action=u;',
    'fetch //x\u2028(u);',
    'import //x\u2028(u);',
    'open //x\u2028(u);'
  ]) {
    assert.ok(srcEvasionProblems('src/x.js', code).length > 0,
      'round-32 name must fail in the twin: ' + code);
  }
  for (const code of [
    // Shipped/legitimate dispatch controls: a bare
    // button may be type=button, reset does not
    // submit, an invalid/absent input type is text.
    'document.querySelector(\'button\').click();',
    'document.querySelector(\'button[type=button]\').click();',
    'document.querySelector(\'button[type=reset]\').click();',
    'document.querySelector(\'input\').click();',
    'document.querySelector(\'input[type=text]\').click();',
    'document.querySelector(\'input[type=foo]\').click();',
    'document.querySelector(\'input:not([type])\').click();',
    'document.querySelector(\'button[type]\').click();',
    'document.querySelector(\'[type=submit]\').click();',
    'document.querySelector(\'div[type=submit]\').click();',
    'document.querySelector(\'button[type=submit],div\').click();',
    'document.querySelector(\':is(div,button[type=submit])\').click();',
    'document.querySelector(\':not(button[type=submit])\').click();',
    'document.querySelector(\'div\').click();',
    'a.click();',
    'const x = document.querySelector(\'button[type=submit]\');',
    'const c = document.querySelector(\'button[type=submit]\').click;',
    // Foo counterparts of every identity family.
    'class C{static #m(){return foo;} static n(){return C.#m();}} C.n().open(u);',
    '({__proto__:{m(){return foo;}}, n(){return super.m();}}).n().open(u);',
    '((x) => x).apply(null, [foo]).open(u);',
    '((x)=>x).bind(null,foo)().open(u);',
    '(foo?.valueOf()).open(u);',
    'Object.assign(foo, {}).open(u);',
    'Object.create(foo).open(u);',
    'Object.setPrototypeOf({}, foo).open(u);',
    '(async()=>{ (await Promise[\'resolve\'](foo)).open(u); })();',
    '[].concat(foo)[0].open(u);',
    '[foo].map(x=>x)[0].open(u);',
    '[foo].flatMap(x=>[x])[0].open(u);',
    '[foo].find(()=>true).open(u);',
    '[foo].filter(()=>true)[0].open(u);',
    '`x${foo.open(u)}y`;',
    'const q = {} / foo.open(u) / 2;',
    // Inert/non-identity spellings stay green: an
    // async map element is a Promise, a mapper or
    // predicate that does not return the element.
    '[window].map(async x=>x)[0].open(u);',
    '[window].map(x=>foo)[0].open(u);',
    '[window].find(()=>false).open(u);',
    '[window].filter(()=>false)[0].open(u);',
    // Ordinary division and the documented
    // dataflow bound stay green.
    'const q = 8 / 2 / 2;',
    'const w = window; [w].map(x=>x)[0].open(u);',
    'const w = window; Object.assign(w, {}).open(u);',
    'Object.values({a: window})[0].open(u);',
    'setTimeout(function () { tick(); }, 0);'
  ]) {
    assert.deepEqual(srcEvasionProblems('src/x.js', code), [],
      'legitimate spelling must pass: ' + code);
  }
  // End-to-end on the shipped files: green alone,
  // flagged with a round-32 name appended.
  const shipped = read('src/app.js');
  assert.deepEqual(
    srcEvasionProblems('src/app.js', shipped), [],
    'shipped app.js false-positive');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\ndocument.querySelector(' +
    '\'button[type=submit]\').click();\n').length > 0,
    'appended submit click not flagged');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\ndocument.querySelector(' +
    '\'button:not([type])\').click();\n').length > 0,
    'appended default-type button click not flagged');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\nclass C32{static #m(){return window;} ' +
    'static n(){return C32.#m();}} C32.n().open(u);\n')
    .length > 0,
    'appended private-static open not flagged');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\n`x${window.open(u)}y`;\n').length > 0,
    'appended template-interpolation open not flagged');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\n[window].map(x=>x)[0].open(u);\n')
    .length > 0,
    'appended map-identity open not flagged');
  const settings = read('src/settings-app.js');
  assert.deepEqual(
    srcEvasionProblems('src/settings-app.js', settings),
    [], 'shipped settings-app.js false-positive');
  assert.ok(srcEvasionProblems('src/settings-app.js',
    settings + '\ndocument.querySelector(' +
    '\'input[type=image]\').click();\n').length > 0,
    'appended image-submit click not flagged');
  // Documented twin bounds remain bounds, not
  // failures: regex form scan with no placeholder
  // scanner, so a comment, string, template prose
  // or regex spelling an exact form flags here
  // where offline stays green (stricter, not a
  // hole — the shipped tree carries no such
  // spelling), first-level html/js only, part of
  // the offline sink family offline-only, a
  // computed selector or a selector shape outside
  // the spelled compounds, the identity patterns
  // require the immediate use after the literal
  // definition, and a renamed/computed-elsewhere
  // receiver (alias through a variable,
  // Object.values, a callback extraction, a class
  // bound through a variable) is dataflow outside
  // this scan — what this twin cannot mirror is
  // documented here, not claimed. Offline remains
  // the primary gate.
  for (const code of [
    '// window.open(u)\nconst a = 1;',
    'const s = `window.open(u)`;',
    'const s = \'x\\${window.open(u)}y\';',
    'const r = /window\\.open\\(/;'
  ]) {
    assert.ok(srcEvasionProblems('src/x.js', code).length > 0,
      'comment/string form flags in the twin (bound): ' +
      JSON.stringify(code));
  }
});

test('src evasion gate mirrors the round-33 names ' +
    '(round-33 riding mirror, synthetic)', () => {
  // The round-33 بسيط 4 spelling sensitivity plus
  // the round-33 literal-identity channels as the
  // round-33 gates audit found them passing this
  // twin while offline caught them — the round-32
  // private-static/super-object/literal-getter
  // forms without semicolons, a CSS-escaped
  // selector value, a concatenated selector
  // literal, :-webkit-any(a), a tagged template
  // returning its interpolation,
  // Array.prototype.at/slice.call on a literal
  // array, Function.prototype.call/apply.call on a
  // literal identity, [].concat(window)[0] (round
  // 32, re-pinned here), and a rest/default/pattern
  // parameter identity invoked in place — on
  // window/document/location/setTimeout/frames
  // alike. button/input[formaction] alone flags
  // below, mirroring offline's round-33 judgement;
  // beside type=button/reset it stays green.
  const receivers33 = [
    ['window', '.open(u);'],
    ['document', '.write(x);'],
    ['location', '.assign(u);'],
    ['setTimeout', "('x()',0);"],
    ['frames', '.open(u);']
  ];
  const channels33 = [
    '((s,...v)=>v[0])`${ROOT}`SUFFIX',
    '({m(s,...v){return v[0]}}).m`${ROOT}`SUFFIX',
    '((s,v)=>v)`${ROOT}`SUFFIX',
    '((s,...v)=>v[1])`${1}${ROOT}`SUFFIX',
    'class C{static m(s,...v){return v[0]}} ' +
      'C.m`${ROOT}`SUFFIX',
    'Array.prototype.at.call([ROOT],0)SUFFIX',
    'Array.prototype.slice.call([ROOT])[0]SUFFIX',
    'Function.prototype.call.call((x)=>x,null,ROOT)' +
      'SUFFIX',
    'Function.prototype.apply.call((x)=>x,null,' +
      '[ROOT])SUFFIX',
    '[].concat(ROOT)[0]SUFFIX',
    '((...a)=>a[0])(ROOT)SUFFIX',
    '((x=ROOT)=>x)()SUFFIX',
    '(({a})=>a)({a:ROOT})SUFFIX',
    '(([x])=>x)([ROOT])SUFFIX'
  ];
  let mutations33 = 0;
  for (const template of channels33) {
    for (const [root, suffix] of receivers33) {
      const code = template.replaceAll('ROOT', root)
        .replace('SUFFIX', suffix);
      mutations33++;
      assert.ok(srcEvasionProblems('src/x.js', code)
        .length > 0,
        'round-33 channel must fail in the twin: ' +
        code);
    }
  }
  for (const code of [
    // Round-32 forms without semicolons (the audit
    // spellings), on every receiver.
    'class C{static #m(){return window} static n(){return C.#m()}} C.n().open(u);',
    'class C{static #m(){return document} static n(){return C.#m()}} C.n().write(x);',
    'class C{static #m(){return location} static n(){return C.#m()}} C.n().assign(u);',
    'class C{static #m(){return setTimeout} static n(){return C.#m()}} C.n()(\'x()\',0);',
    'class C{static #m(){return frames} static n(){return C.#m()}} C.n().open(u);',
    '({__proto__:{m(){return window}},n(){return super.m()}}).n().open(u);',
    '({__proto__:{m(){return document}},n(){return super.m()}}).n().write(x);',
    '({__proto__:{get t(){return window}},n(){return super.t}}).n().open(u);',
    '({get x(){return window}}).x.open(u);',
    '({get x(){return document}}).x.write(x);',
    '({get x(){return location}}).x.assign(u);',
    '({get x(){return setTimeout}}).x(\'x()\',0);',
    '({get x(){return frames}}).x.open(u);',
    '[window].map(x=>{return x})[0].open(u);',
    '[window].find(()=>{return true}).open(u);',
    // Selector spellings: CSS-escaped value,
    // concatenated literal, prefixed -any wrapper,
    // and formaction beside a deterministic type.
    'document.querySelector(\'button[type=sub\\\\75mit]\').click();',
    'document.querySelector(\'button[type=\\\\73ubmit]\').click();',
    'document.querySelector(\'button[type="sub\\\\75mit"]\').click();',
    'document.querySelector(\'button[type=\'+\'submit]\').click();',
    'document.querySelector(\'button[type=submit\'+\']\').click();',
    'document.querySelector(\'but\'+\'ton[type=submit]\').click();',
    'document.querySelector(\'a\'+\'rea\').click();',
    'document.querySelector(\':-webkit-any(a)\').click();',
    'document.querySelector(\':-moz-any(a)\').click();',
    'document.querySelector(\':-webkit-any(a,area)\').click();',
    'document.querySelector(\':-webkit-any(button:not([type]))\').click();',
    'document.querySelector(\':-webkit-any(button[type=submit])\').click();',
    'document.querySelector(\':-moz-any(button[type=foo])\').click();',
    'document.querySelectorAll(\':-webkit-any(a)\')[0].click();',
    'document.querySelector(\'button:not([type])[formaction]\').click();',
    'document.querySelector(\'button[type=submit][formaction]\').click();',
    'document.querySelector(\'button[type=foo][formaction]\').click();',
    'document.querySelector(\'button[formaction]\').click();',
    'document.querySelector(\'input[formaction]\').click();',
    'document.querySelector(\'button[formaction="/x"]\').click();',
    // Tagged-template sisters.
    '((s,...v)=>{return v[0]})`${window}`.open(u);',
    '(function(s,...v){return v[0]})`${window}`.open(u);',
    '({m:(s,...v)=>v[0]}).m`${window}`.open(u);',
    'class C{m(s,...v){return v[0]}} new C().m`${window}`.open(u);',
    '((s,...v)=>v.at(0))`${window}`.open(u);',
    '((s,...v)=>v[2])`${1}${2}${window}`.open(u);',
    '((s,...v)=>v[0])`x${window}y`.open(u);',
    '((s,v)=>{return v})`${document}`.write(x);',
    // Array.prototype sisters.
    'Array.prototype.at.call([window],-1).open(u);',
    'Array.prototype.at.call([window]).open(u);',
    'Array.prototype.at.call([0,window],1).open(u);',
    'Array.prototype.at.apply([window],[0]).open(u);',
    'Array[\'prototype\'][\'at\'][\'call\']([window],0).open(u);',
    'Array.prototype.slice.call([window],0)[0].open(u);',
    'Array.prototype.slice.call([window]).at(0).open(u);',
    'Array.prototype.slice.call([window]).pop().open(u);',
    'Array.prototype.slice.call([0,window])[1].open(u);',
    'Array.prototype.slice.call([0,window],1)[0].open(u);',
    'Array.prototype.slice.apply([window],[])[0].open(u);',
    // Function.prototype sisters.
    'Function.prototype.call.apply((x)=>x,[null,window]).open(u);',
    'Function.prototype.apply.apply((x)=>x,[null,[window]]).open(u);',
    'Function.prototype.call.call(x=>x,null,window).open(u);',
    'Function.prototype.call.call(function(x){return x},null,window).open(u);',
    'Function.prototype.apply.call((x)=>{return x},null,[document]).write(x);',
    'Function[\'prototype\'][\'apply\'][\'call\']((x)=>x,null,[window]).open(u);',
    // Rest/default/pattern sisters.
    '((...a)=>a.at(0))(window).open(u);',
    '((...a)=>{return a[0]}) (window).open(u);',
    '(function(...a){return a[0]})(window).open(u);',
    '((...a)=>a[1])(0,window).open(u);',
    '((...a)=>a[0]).call(null,window).open(u);',
    '((...a)=>a[0]).apply(null,[window]).open(u);',
    '((...a)=>a[0]).bind(null,window)().open(u);',
    '((x=window)=>x)(undefined).open(u);',
    '((y,x=window)=>x)(0).open(u);',
    '(function(x=window){return x})().open(u);',
    '((x=window)=>x).call(null).open(u);',
    '((x=window)=>x).apply(null,[]).open(u);',
    '((x=window)=>x).bind(null)().open(u);',
    '(({a:b})=>b)({a:window}).open(u);',
    '(({a=window})=>a)({}).open(u);',
    '(({a})=>{return a})({a:document}).write(x);',
    '(([x,...r])=>x)([window]).open(u);',
    '(([,x])=>x)([0,window]).open(u);',
    '(([x=window])=>x)([]).open(u);'
  ]) {
    mutations33++;
    assert.ok(srcEvasionProblems('src/x.js', code)
      .length > 0,
      'round-33 name must fail in the twin: ' + code);
  }
  let controls33 = 0;
  for (const template of channels33) {
    const code = template.replaceAll('ROOT', 'foo')
      .replace('SUFFIX', '.open(u);');
    controls33++;
    assert.deepEqual(srcEvasionProblems('src/x.js',
      code), [],
      'foo counterpart must pass: ' + code);
  }
  for (const code of [
    // Shipped/legitimate dispatch controls: the
    // bare button and button[type=button] may not
    // submit, and formaction beside type=button/
    // reset (or a text input) is inert.
    'document.querySelector(\'button\').click();',
    'document.querySelector(\'button[type=button]\').click();',
    'document.querySelector(\'input[formaction][type=text]\').click();',
    'document.querySelector(\'button[type=button][formaction]\').click();',
    'document.querySelector(\'button[type=reset][formaction]\').click();',
    'document.querySelector(\'button[type=\'+\'button]\').click();',
    'document.querySelector(\'di\'+\'v\').click();',
    'document.querySelector(\':-webkit-any(div)\').click();',
    'document.querySelector(\':-webkit-any(div a)\').click();',
    'document.querySelector(\':-webkit-any(button[type=button])\').click();',
    'document.querySelector(\'[type=submit]\').click();',
    'document.querySelector(\'[href]\').click();',
    'document.querySelector(\'button[type=\' + t + \']\').click();',
    'a.click();',
    // Foo counterparts of the semicolon-less forms.
    'class C{static #m(){return foo} static n(){return C.#m()}} C.n().open(u);',
    '({__proto__:{m(){return foo}},n(){return super.m()}}).n().open(u);',
    '({get x(){return foo}}).x.open(u);',
    // Non-identity selections stay green.
    '((s,...v)=>v[1])`${window}`.open(u);',
    '((s,...v)=>s)`${window}`.open(u);',
    '((s,...v)=>v[0])`x`.open(u);',
    'Array.prototype.at.call([window],1).open(u);',
    'Array.prototype.slice.call([window],1)[0].open(u);',
    'Function.prototype.apply.call((x)=>foo,null,[window]).open(u);',
    '((...a)=>a[1]).apply(null,[window]).open(u);',
    '((x=foo)=>x)().open(u);',
    '(({a})=>a)({a:foo}).open(u);',
    '(([x])=>x)([foo]).open(u);',
    // A locally declared frames parameter is not
    // the window identity.
    '((frames)=>frames)(foo).open(u);',
    // The documented dataflow bound stays green:
    // alias through a variable, a use separated
    // from its literal definition, Object.values,
    // a callback extraction.
    'const w = window; ((...a)=>a[0])(w).open(u);',
    'const w = window; ((x=w)=>x)().open(u);',
    'const w = window; Array.prototype.at.call([w],0).open(u);',
    'const tag = (s,...v)=>v[0]; tag`${window}`.open(u);',
    'const f = (...a)=>a[0]; f.apply(null,[frames]).open(u);',
    'Object.values({a: window})[0].open(u);',
    '[window].map(x=>foo)[0].open(u);',
    'setTimeout(function () { tick(); }, 0);'
  ]) {
    controls33++;
    assert.deepEqual(srcEvasionProblems('src/x.js',
      code), [],
      'legitimate spelling must pass: ' + code);
  }
  assert.ok(mutations33 >= 140 && controls33 >= 50,
    'round-33 mutation/control count drifted: ' +
    mutations33 + '/' + controls33);
  // End-to-end on the shipped files: green alone,
  // flagged with a round-33 name appended.
  const shipped = read('src/app.js');
  assert.deepEqual(
    srcEvasionProblems('src/app.js', shipped), [],
    'shipped app.js false-positive');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\n((s,...v)=>v[0])`${window}`' +
    '.open(u);\n').length > 0,
    'appended tagged-template open not flagged');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\nArray.prototype.at.call([window],0)' +
    '.open(u);\n').length > 0,
    'appended Array.prototype.at open not flagged');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\ndocument.querySelector(' +
    '\'button[type=\'+\'submit]\').click();\n')
    .length > 0,
    'appended concatenated selector not flagged');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\ndocument.querySelector(' +
    '\':-webkit-any(a)\').click();\n').length > 0,
    'appended -webkit-any click not flagged');
  assert.ok(srcEvasionProblems('src/app.js',
    shipped + '\nclass C33{static #m(){return window} ' +
    'static n(){return C33.#m()}} C33.n().open(u);\n')
    .length > 0,
    'appended semicolon-less private static not ' +
    'flagged');
  const settings = read('src/settings-app.js');
  assert.deepEqual(
    srcEvasionProblems('src/settings-app.js', settings),
    [], 'shipped settings-app.js false-positive');
  assert.ok(srcEvasionProblems('src/settings-app.js',
    settings + '\n((...a)=>a[0])(window).open(u);\n')
    .length > 0,
    'appended rest-parameter open not flagged');
  assert.ok(srcEvasionProblems('src/settings-app.js',
    settings + '\n((x=window)=>x)().open(u);\n')
    .length > 0,
    'appended default-parameter open not flagged');
  // Documented twin bounds remain bounds, not
  // failures: regex form scan with no placeholder
  // scanner, so a comment spelling an exact form
  // flags here where offline stays
  // green (stricter, not a hole — the shipped tree
  // carries no such spelling), first-level html/js
  // only, part of the offline sink family
  // offline-only, a computed selector or a selector
  // shape outside the spelled compounds,
  // a CSS-escaped formaction spelling (offline
  // unescapes it), the identity patterns require
  // the immediate use after the literal definition,
  // and a renamed/computed-elsewhere receiver
  // (alias through a variable, Object.values, a
  // callback extraction, a class bound through a
  // variable) is dataflow outside this scan — what
  // this twin cannot mirror is documented here, not
  // claimed. Offline remains the primary gate.
  for (const code of [
    '// ((s,...v)=>v[0])`${window}`.open(u)\n' +
      'const a = 1;'
  ]) {
    assert.ok(srcEvasionProblems('src/x.js', code)
      .length > 0,
      'comment form flags in the twin ' +
      '(bound): ' + JSON.stringify(code));
  }
});


test('src evasion gate mirrors tag-body ' +
    'interpolation selection (round-34 riding ' +
    'mirror, synthetic)', () => {
  // Selecting the interpolation inside the tag
  // body by a non-index form passed this twin on
  // every form — v.pop()/v.shift(),
  // v.slice()[0]/v.concat()[0],
  // Array.prototype.at.call(v, 0), v[0] ?? foo,
  // true ? v[0] : foo, a destructured body,
  // Object(v[0]), v[0].valueOf() — while offline
  // judged most and now judges all. Mirrored
  // here on window/document/location/setTimeout/
  // frames alike, with method/static/function/
  // instance and direct-rest/plain sisters. A
  // foo interpolation, a selection that is not
  // the root, and the documented dataflow bound
  // stay green. Offline remains the primary
  // gate.
  const receivers34 = [
    ['window', '.open(u);'],
    ['document', '.write(x);'],
    ['location', '.assign(u);'],
    ['location', '.href = u;'],
    ['setTimeout', "('x()',0);"],
    ['frames', '.open(u);']
  ];
  const channels34 = [
    '((s,...v)=>v.pop())`${ROOT}`SUFFIX',
    '((s,...v)=>v.shift())`${ROOT}`SUFFIX',
    '((s,...v)=>v.slice()[0])`${ROOT}`SUFFIX',
    '((s,...v)=>v.concat()[0])`${ROOT}`SUFFIX',
    '((s,...v)=>Array.prototype.at.call(v,0))' +
      '`${ROOT}`SUFFIX',
    '((s,...v)=>v[0]??foo)`${ROOT}`SUFFIX',
    '((s,...v)=>true?v[0]:foo)`${ROOT}`SUFFIX',
    '((s,...v)=>{const [x]=v;return x})' +
      '`${ROOT}`SUFFIX',
    '((s,...v)=>Object(v[0]))`${ROOT}`SUFFIX',
    '((s,...v)=>v[0].valueOf())`${ROOT}`SUFFIX',
    '({m(s,...v){const [x]=v;return x}})' +
      '.m`${ROOT}`SUFFIX',
    'class C{static m(s,...v){return v.pop()}} ' +
      'C.m`${ROOT}`SUFFIX',
    '(function(s,...v){return v[0]??foo})' +
      '`${ROOT}`SUFFIX',
    '({m:(s,...v)=>Object(v[0])}).m' +
      '`${ROOT}`SUFFIX',
    'class C{m(s,...v){return true?v[0]:foo}} ' +
      'new C().m`${ROOT}`SUFFIX',
    '((s,...v)=>v.pop())`${1}${ROOT}`SUFFIX',
    '((s,...v)=>[...v][0])`${ROOT}`SUFFIX',
    '((...a)=>a.pop())(ROOT)SUFFIX',
    '((x)=>Object(x))(ROOT)SUFFIX'
  ];
  let mutations34 = 0;
  for (const template of channels34) {
    for (const [root, suffix] of receivers34) {
      const code = template.replaceAll('ROOT', root)
        .replace('SUFFIX', suffix);
      mutations34++;
      assert.ok(srcEvasionProblems('src/x.js', code)
        .length > 0,
        'round-34 channel must fail in the twin: ' +
          code);
    }
  }
  let controls34 = 0;
  for (const template of channels34) {
    const code = template.replaceAll('ROOT', 'foo')
      .replace('SUFFIX', '.open(u);');
    controls34++;
    assert.deepEqual(srcEvasionProblems('src/x.js',
      code), [],
      'round-34 foo counterpart must pass: ' + code);
  }
  for (const code of [
    '((s,...v)=>v[1])`${window}`.open(u);',
    '((s,...v)=>s)`${window}`.open(u);',
    '((s,...v)=>false?v[0]:foo)`${window}`' +
      '.open(u);',
    '((s,...v)=>v.pop())`${window}${1}`.open(u);',
    'const w = window; ' +
      '((s,...v)=>v.pop())`${w}`.open(u);',
    'const tag = (s,...v)=>v.pop(); ' +
      'tag`${window}`.open(u);',
    'Object.values({a: window})[0].open(u);',
    '[window].map(x=>foo)[0].open(u);',
    'setTimeout(function () { tick(); }, 0);'
  ]) {
    controls34++;
    assert.deepEqual(srcEvasionProblems('src/x.js',
      code), [],
      'round-34 legitimate spelling must pass: ' +
        code);
  }
  assert.ok(mutations34 >= 100 && controls34 >= 25,
    'round-34 mutation/control count drifted: ' +
      mutations34 + '/' + controls34);
  const shipped = read('src/app.js');
  assert.deepEqual(
    srcEvasionProblems('src/app.js', shipped), [],
    'shipped app.js false-positive');
  for (const form of [
    '((s,...v)=>v.pop())`${window}`.open(u);',
    '((s,...v)=>v[0]??foo)`${window}`.open(u);',
    '((s,...v)=>{const [x]=v;return x})' +
      '`${window}`.open(u);',
    '((s,...v)=>Object(v[0]))`${location}`' +
      '.href = u;'
  ]) {
    assert.ok(srcEvasionProblems('src/app.js',
      shipped + '\n' + form + '\n').length > 0,
      'appended round-34 spelling not flagged: ' +
        form);
  }
  assert.deepEqual(srcEvasionProblems('src/app.js',
    shipped + '\n((s,...v)=>v.pop())`${foo}`' +
    '.open(u);\n'), [],
    'appended round-34 foo control false-positive');
  const settings = read('src/settings-app.js');
  assert.deepEqual(
    srcEvasionProblems('src/settings-app.js',
      settings), [],
    'shipped settings-app.js false-positive');
  assert.ok(srcEvasionProblems('src/settings-app.js',
    settings + '\n((s,...v)=>true?v[0]:foo)' +
    '`${window}`.open(u);\n').length > 0,
    'appended round-34 ternary not flagged');
});

// ------------------------------------------------------------------
// بسيط CI: npm audit non-blocking expiry forcing gate
// ------------------------------------------------------------------

function auditGateProblems(workflowText, todayIso) {
  const problems = [];
  const stepAt = workflowText.indexOf(
    '- name: npm audit (non-blocking until first clean CI run)');
  if (stepAt === -1) {
    // Promoted/renamed step: blocking is the goal state;
    // the whole-step pin in round12-ci reviews the shape.
    if (!workflowText.includes('npm audit --audit-level=high')) {
      problems.push('npm audit step is missing entirely');
    }
    return problems;
  }
  const step = workflowText.slice(stepAt, stepAt + 400);
  if (!step.includes('run: npm audit --audit-level=high')) {
    problems.push('npm audit step no longer runs ' +
      'npm audit --audit-level=high');
    return problems;
  }
  if (!step.includes('continue-on-error: true')) {
    return problems; // promoted to blocking
  }
  const marker = /npm-audit-nonblocking-expires:\s*(\d{4}-\d{2}-\d{2})/
    .exec(workflowText);
  if (!marker) {
    problems.push('npm audit is non-blocking with no ' +
      'expiry marker — add the ' +
      'npm-audit-nonblocking-expires date or promote ' +
      'it to blocking');
    return problems;
  }
  // Round-30 بسيط 10: the expiry date is pinned
  // literally. The forcing check below only bounded
  // drift inside its window (moving the marker to
  // 2027-01-31 passed both audit tests), so a silent
  // move now fails here; re-reviewing the date means
  // editing this pin in the same change, deliberately.
  if (marker[1] !== '2027-01-15') {
    problems.push('npm audit non-blocking expiry ' +
      'marker drifted to ' + marker[1] + ' — the ' +
      'reviewed date is pinned literally at ' +
      '2027-01-15; promote the step to blocking, or ' +
      're-review and move the date and this pin ' +
      'together');
    return problems;
  }
  if (todayIso > marker[1]) {
    problems.push('npm audit non-blocking expired on ' +
      marker[1] + ' — promote it to blocking (remove ' +
      'continue-on-error) now that a clean CI run was ' +
      'due, or re-review and move the date deliberately');
  }
  return problems;
}

test('npm audit non-blocking state expires (بسيط CI)', () => {
  const today = new Date().toISOString().slice(0, 10);
  assert.deepEqual(
    auditGateProblems(read('.github/workflows/build.yml'), today),
    [], 'npm audit gate drifted');
});

test('audit expiry gate catches stale non-blocking (synthetic)', () => {
  const wf = read('.github/workflows/build.yml');
  assert.deepEqual(auditGateProblems(wf, '2026-12-23'), [],
    'before expiry must pass');
  assert.ok(auditGateProblems(wf, '2027-02-01').length > 0,
    'after expiry, still non-blocking must fail');
  const noMarker = wf.replace(
    /.*npm-audit-nonblocking-expires.*\n/, '');
  assert.ok(auditGateProblems(noMarker, '2026-12-23').length > 0,
    'non-blocking without a marker must fail');
  const promoted = wf.replace('continue-on-error: true\n', '');
  assert.deepEqual(auditGateProblems(promoted, '2027-02-01'), [],
    'promoted (blocking) audit must pass after expiry');
  const gone = wf.replace('npm audit --audit-level=high',
    'echo ok');
  assert.ok(auditGateProblems(gone, '2026-12-23').length > 0,
    'deleting the audit command must fail');
  // Round-30 بسيط 10: the marker date is pinned
  // literally at 2027-01-15 — a drift inside the old
  // forcing window (2027-01-31, which passed both
  // audit tests before this pin) and an earlier drift
  // both fail, while the real date stays green above.
  for (const drifted of ['2027-01-31', '2027-01-01',
      '2027-02-01', '2999-01-01']) {
    const moved = wf.replace(
      'npm-audit-nonblocking-expires: 2027-01-15',
      'npm-audit-nonblocking-expires: ' + drifted);
    assert.notEqual(moved, wf,
      'drift mutant must change the workflow text');
    assert.ok(auditGateProblems(moved, '2026-12-23')
      .length > 0,
      'expiry marker drifted to ' + drifted +
      ' must fail the literal pin');
  }
});

// ------------------------------------------------------------------
// مشتبه CI: signer fixture script, executed with a mock CLI
// ------------------------------------------------------------------

const hasBash = spawnSync('bash', ['-c', 'true']).status === 0;
function bashOrSkip(t) {
  if (hasBash) return true;
  if (process.env.CI) assert.fail('bash missing under CI — execution tests must not skip there');
  t.skip('bash not available on this machine; CI (ubuntu) runs these');
  return false;
}

function stepScript(workflow, name) {
  const start = workflow.indexOf('- name: ' + name);
  assert.ok(start >= 0, 'step not found: ' + name);
  const rest = workflow.slice(start);
  const runAt = rest.indexOf('\n        run: |\n');
  assert.ok(runAt >= 0, 'no run block in step: ' + name);
  const lines = rest.slice(runAt + '\n        run: |\n'.length)
    .split('\n');
  const out = [];
  for (const line of lines) {
    if (line.trim() === '') { out.push(''); continue; }
    if (!line.startsWith('          ')) break;
    out.push(line.slice(10));
  }
  return out.join('\n');
}

// Mock Tauri CLI signer: same box format the real CLI
// writes (minisign public-key box in .key.pub, base64
// signature box with trusted comment file:/version:),
// throwaway ed25519 key per run. The real CLI runs the
// same fixture script in the CI check job.
const MOCK_TAURI = `
const fs = require('fs');
const crypto = require('crypto');
const args = process.argv.slice(2);
if (args[0] !== '--no-install' || args[1] !== 'tauri' ||
    args[2] !== 'signer') {
  console.error('mock: unexpected args ' + args.join(' '));
  process.exit(2);
}
const cmd = args[3];
if (cmd === 'generate') {
  const at = args.indexOf('--write-keys');
  const keyPath = args[at + 1];
  const { publicKey, privateKey } =
    crypto.generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const rawKey = spki.subarray(spki.length - 32);
  const keyId = Buffer.from('0123456789abcdef', 'hex');
  const pubBox = 'untrusted comment: minisign public key: ' +
    keyId.toString('hex').toUpperCase() + '\\n' +
    Buffer.concat([Buffer.from('Ed'), keyId, rawKey])
      .toString('base64') + '\\n';
  fs.writeFileSync(keyPath, JSON.stringify({
    jwk: privateKey.export({ format: 'jwk' }),
    keyId: keyId.toString('hex')
  }));
  fs.writeFileSync(keyPath + '.pub',
    Buffer.from(pubBox).toString('base64') + '\\n');
} else if (cmd === 'sign') {
  const file = args[args.length - 1];
  const verAt = args.indexOf('--app-version');
  const version = process.env.MOCK_SIGN_VERSION ||
    args[verAt + 1];
  const stored = JSON.parse(fs.readFileSync(
    process.env.TAURI_SIGNING_PRIVATE_KEY_PATH, 'utf8'));
  const privateKey = crypto.createPrivateKey(
    { key: stored.jwk, format: 'jwk' });
  const keyId = Buffer.from(stored.keyId, 'hex');
  const bytes = fs.readFileSync(file);
  const digest = crypto.createHash('blake2b512')
    .update(bytes).digest();
  const signature = crypto.sign(null, digest, privateKey);
  const name = file.split('/').pop();
  const trusted = 'timestamp:1700000000\\tfile:' + name +
    '\\tversion:' + version;
  const global = crypto.sign(null,
    Buffer.concat([signature, Buffer.from(trusted, 'utf8')]),
    privateKey);
  const box = 'untrusted comment: signature from minisign secret key\\n' +
    Buffer.concat([Buffer.from('ED'), keyId, signature])
      .toString('base64') + '\\n' +
    'trusted comment: ' + trusted + '\\n' +
    global.toString('base64') + '\\n';
  fs.writeFileSync(file + '.sig',
    Buffer.from(box).toString('base64') + '\\n');
} else {
  console.error('mock: unknown signer command ' + cmd);
  process.exit(2);
}
`;

function runSignerFixture(t, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meeqat-r14-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  const mockJs = path.join(dir, 'mock-tauri.js');
  fs.writeFileSync(mockJs, MOCK_TAURI);
  fs.writeFileSync(path.join(dir, 'bin', 'npx'),
    '#!/usr/bin/env bash\nexec node "$MOCK_TAURI_JS" "$@"\n',
    { mode: 0o755 });
  const clean = { ...process.env };
  delete clean.TAURI_SIGNING_PRIVATE_KEY;
  delete clean.TAURI_SIGNING_PRIVATE_KEY_PASSWORD;
  delete clean.TAURI_SIGNING_PRIVATE_KEY_PATH;
  const script = stepScript(read('.github/workflows/build.yml'),
    'Signer fixture (throwaway key, sign + verify)');
  return spawnSync('bash', ['-c', script], {
    cwd: dir,
    env: {
      ...clean,
      ...env,
      PATH: path.join(dir, 'bin') + path.delimiter +
        process.env.PATH,
      MOCK_TAURI_JS: mockJs
    },
    encoding: 'utf8',
    timeout: 60000
  });
}

test('exec: signer fixture signs and verifies (mock CLI)', (t) => {
  if (!bashOrSkip(t)) return;
  const res = runSignerFixture(t, {});
  assert.equal(res.status, 0, res.stdout + res.stderr);
  for (const name of [
    'Meeqat_0.1.0_x64-setup.exe',
    'Meeqat_0.1.0_amd64.AppImage',
    'Meeqat.app.tar.gz'
  ]) {
    assert.ok(res.stdout.includes(
      'Signer fixture verified ' + name),
      'missing fixture verify line for ' + name);
  }
});

test('exec: signer fixture rejects wrong-version signatures', (t) => {
  if (!bashOrSkip(t)) return;
  const res = runSignerFixture(t,
    { MOCK_SIGN_VERSION: '9.9.9' });
  assert.notEqual(res.status, 0,
    'wrong-version fixture signatures must fail');
  assert.ok((res.stdout + res.stderr)
    .includes('Signer fixture FAILED'),
    'failure must name itself: ' + res.stdout + res.stderr);
});
