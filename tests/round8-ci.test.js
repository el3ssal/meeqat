'use strict';
// Round-8 audit, CI/config batch (simple items 2-6 + the two
// suspected items: dispatch-on-tag signing, concurrency
// comment accuracy). Item 1 (per-window ACL for custom
// commands) is Rust-side and deliberately NOT covered here.
//
// What this file adds over rounds 5-7:
// - img-src 'none' (item 2): the frontend loads no images, so
//   the CSP allowance is gone and stays gone while that holds.
// - collect rejects a 0-byte asset and publish re-verifies
//   SHA256SUMS (exact set) before ANY gh call (item 3),
//   executed against fixtures with a mock gh.
// - Test-gate gaps closed (item 4): bracket-form secret refs
//   (secrets['X'] / github['token'] / dynamic index), unquoted
//   srcset/imagesrcset/ping in the offline scan, fetch-and-exec
//   alternatives to npx (npm exec / pnpm dlx / yarn dlx /
//   bunx / bun x), a wider capabilities<->JS cross-check
//   (any Tauri core API either window calls must map to a
//   capability it holds, and vice versa; unknown APIs fail
//   closed for review), and recursive src/**/*.js syntax
//   checking in package.json.
// - SECURITY.md names the updater's GitHub connection (item
//   5); build.yml's rust-version comment says minimum/MSRV,
//   not exact pin, and .gitignore covers release-assets/
//   (item 6).
// - sign/publish are push-only: a manual dispatch from a tag
//   ref runs check/build unsigned but never signs/publishes
//   (suspected item; recovery = re-run the tag-push run's
//   failed jobs or re-push the tag). The concurrency comment
//   now states GitHub's one-pending-run semantics precisely.
//
// What this does NOT prove: live GitHub Actions semantics
// (event_name on dispatch-from-tag, pending-run cancellation)
// or the first real tag run — those need GitHub itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const build = read('.github/workflows/build.yml');
const codeql = read('.github/workflows/codeql.yml');
const tauriConf = JSON.parse(read('src-tauri/tauri.conf.json'));
const packageJson = JSON.parse(read('package.json'));

// Extract one step's `run: |` block script (10-space content
// indent in build.yml) so tests execute the real embedded
// script, not a copy of it. (Same extractor as round 7.)
function stepScript(workflow, name) {
  const start = workflow.indexOf('- name: ' + name);
  assert.ok(start >= 0, 'step not found: ' + name);
  const rest = workflow.slice(start);
  const runAt = rest.indexOf('\n        run: |\n');
  assert.ok(runAt >= 0, 'no run block in step: ' + name);
  const lines = rest.slice(runAt + '\n        run: |\n'.length).split('\n');
  const out = [];
  for (const line of lines) {
    if (line.trim() === '') { out.push(''); continue; }
    if (!line.startsWith('          ')) break;
    out.push(line.slice(10));
  }
  return out.join('\n');
}

const hasBash = spawnSync('bash', ['-c', 'true']).status === 0;
function bashOrSkip(t) {
  if (hasBash) return true;
  if (process.env.CI) assert.fail('bash missing under CI — execution tests must not skip there');
  t.skip('bash not available on this machine; CI (ubuntu) runs these');
  return false;
}
function runBash(script, cwd, env) {
  const clean = { ...process.env };
  delete clean.TAURI_SIGNING_PRIVATE_KEY;
  delete clean.TAURI_SIGNING_PRIVATE_KEY_PASSWORD;
  delete clean.GH_TOKEN;
  return spawnSync('bash', ['-c', script], {
    cwd, env: { ...clean, ...env }, encoding: 'utf8', timeout: 60000
  });
}
function tmpFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meeqat-round8-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function walkFiles(dir, base) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? base + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...walkFiles(path.join(dir, e.name), rel));
    else out.push(rel);
  }
  return out.sort();
}

// ------------------------------------------------------------------
// Item 2: img-src 'none', and the frontend really has no images
// ------------------------------------------------------------------

test("CSP img-src is 'none' and src/ loads no image anywhere", () => {
  const csp = tauriConf.app.security.csp;
  const img = csp.split(';').map((p) => p.trim())
    .find((p) => p.startsWith('img-src'));
  assert.equal(img, "img-src 'none'",
    'img-src must stay none while the frontend has no images');
  // The premise, checked recursively: no <img>, no Image()
  // constructor, no favicon/icon link in any shipped file.
  // (Icons are inline SVG, which img-src does not govern.)
  for (const rel of walkFiles(path.join(root, 'src'), '')) {
    if (!/\.(html?|js|css)$/.test(rel)) continue;
    const src = read('src/' + rel);
    assert.ok(!/<img\b/i.test(src), rel + ' gained an <img> — revisit img-src');
    assert.ok(!/\bnew\s+Image\s*\(/.test(src), rel + ' gained new Image() — revisit img-src');
    assert.ok(!/<link[^>]+rel\s*=\s*["']?(?:shortcut\s+)?icon\b/i.test(src),
      rel + ' gained a favicon link — revisit img-src');
  }
});

// ------------------------------------------------------------------
// Item 3 (exec): collect rejects empty assets
// ------------------------------------------------------------------

test('exec: collect rejects a 0-byte release asset, accepts the safe set', (t) => {
  if (!bashOrSkip(t)) return;
  const script = stepScript(build, 'Collect release assets');
  function distFixture(emptyRel) {
    const dir = tmpFixture(t);
    const files = {
      'dist/windows/Meeqat_0.1.0_x64-setup.exe': 'exe',
      'dist/linux/appimage/Meeqat_0.1.0_amd64.AppImage': 'appimage',
      'dist/linux/deb/Meeqat_0.1.0_amd64.deb': 'deb',
      'dist/macos/dmg/Meeqat_0.1.0_aarch64.dmg': 'dmg',
      'dist/macos/macos/Meeqat.app.tar.gz': 'tar'
    };
    for (const [rel, body] of Object.entries(files)) {
      fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), rel === emptyRel ? '' : body);
    }
    return dir;
  }
  assert.equal(runBash(script, distFixture(null), {}).status, 0,
    'non-empty safe set must collect');
  // A signature over an empty file verifies fine, so size is
  // the only gate — check it on a signed type (exe) and an
  // unsigned one (deb) alike.
  for (const emptyRel of [
    'dist/windows/Meeqat_0.1.0_x64-setup.exe',
    'dist/linux/deb/Meeqat_0.1.0_amd64.deb'
  ]) {
    const res = runBash(script, distFixture(emptyRel), {});
    assert.notEqual(res.status, 0, 'empty asset must be rejected: ' + emptyRel);
    assert.ok((res.stdout + res.stderr).includes('empty (0 bytes)'),
      'rejection must name the reason: ' + res.stdout + res.stderr);
  }
});

// ------------------------------------------------------------------
// Item 3 (exec): publish re-verifies SHA256SUMS before any gh call
// ------------------------------------------------------------------

const MOCK_GH_LOG_ONLY = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$GH_MOCK_LOG"
if [ "$1 $2" = "release view" ]; then exit 1; fi
exit 0
`;

function publishShaFixture(t, mutate) {
  const dir = tmpFixture(t);
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'release-assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bin', 'gh'), MOCK_GH_LOG_ONLY, { mode: 0o755 });
  const assets = { 'latest.json': '{}\n', 'Meeqat_0.1.0_x64-setup.exe': 'exe-bytes\n' };
  for (const [name, body] of Object.entries(assets)) {
    fs.writeFileSync(path.join(dir, 'release-assets', name), body);
  }
  const sums = Object.entries(assets).map(([name, body]) =>
    crypto.createHash('sha256').update(body).digest('hex') + '  ' + name).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'release-assets', 'SHA256SUMS'), sums);
  if (mutate) mutate(dir);
  const log = path.join(dir, 'gh.log');
  const res = runBash(stepScript(build, 'Create or update draft release'), dir, {
    PATH: path.join(dir, 'bin') + path.delimiter + process.env.PATH,
    GH_TOKEN: 'fixture-not-a-real-token',
    GH_MOCK_LOG: log,
    REPO: 'el3ssal/meeqat',
    GITHUB_REF_NAME: 'v0.1.0'
  });
  return { res, log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
}

test('exec: publish verifies SHA256SUMS before any gh mutation', (t) => {
  if (!bashOrSkip(t)) return;
  // Valid set: verification passes and the draft is created.
  const ok = publishShaFixture(t, null);
  assert.equal(ok.res.status, 0, ok.res.stdout + ok.res.stderr + '\n' + ok.log);
  assert.ok(ok.log.includes('release create v0.1.0'), ok.log);

  // Every corruption shape must fail with ZERO gh calls —
  // verification precedes even the read-only release view.
  const cases = {
    'tampered asset': (d) => fs.appendFileSync(
      path.join(d, 'release-assets', 'Meeqat_0.1.0_x64-setup.exe'), 'tamper'),
    'missing SHA256SUMS': (d) => fs.rmSync(
      path.join(d, 'release-assets', 'SHA256SUMS')),
    'empty SHA256SUMS': (d) => fs.writeFileSync(
      path.join(d, 'release-assets', 'SHA256SUMS'), ''),
    'unlisted extra asset': (d) => fs.writeFileSync(
      path.join(d, 'release-assets', 'stray.exe'), 'stray'),
    'listed asset deleted': (d) => fs.rmSync(
      path.join(d, 'release-assets', 'latest.json'))
  };
  for (const [label, mutate] of Object.entries(cases)) {
    const { res, log } = publishShaFixture(t, mutate);
    assert.notEqual(res.status, 0, label + ' must fail publish');
    assert.equal(log, '', label + ': no gh call may run before verification passes:\n' + log);
  }
});

// ------------------------------------------------------------------
// Item 4a: secrets scan sees bracket/dynamic forms.
// Round-9 simple item 2: GitHub expression context/property
// names are case-insensitive, so Secrets.X, Github.Token and
// toJSON(Secrets) are the same references as their lowercase
// forms — every pattern below carries the i flag, and the
// allowlist comparison uppercases the secret name (the context
// lookup ignores case, so secrets.github_token is the allowed
// GITHUB_TOKEN, not a new secret).
// ------------------------------------------------------------------

const ALLOWED_SECRET_REFS = new Set([
  'TAURI_SIGNING_PRIVATE_KEY',
  'TAURI_SIGNING_PRIVATE_KEY_PASSWORD',
  'GITHUB_TOKEN'
]);
function secretViolations(text) {
  const violations = [];
  if (/toJSON\s*\(\s*secrets\b/i.test(text)) violations.push('toJSON(secrets)');
  if (/toJSON\s*\(\s*github\b/i.test(text)) violations.push('toJSON(github)');
  if (/\bgithub\s*\.\s*token\b/i.test(text)) violations.push('github.token');
  if (/\bgithub\s*\[\s*['"]token['"]\s*\]/i.test(text)) violations.push("github['token']");
  for (const m of text.matchAll(/\bsecrets\s*\.\s*([A-Za-z0-9_]+)/gi)) {
    if (!ALLOWED_SECRET_REFS.has(m[1].toUpperCase())) {
      violations.push('secrets.' + m[1]);
    }
  }
  for (const m of text.matchAll(/\bsecrets\s*\[\s*['"]([A-Za-z0-9_]+)['"]\s*\]/gi)) {
    if (!ALLOWED_SECRET_REFS.has(m[1].toUpperCase())) {
      violations.push("secrets['" + m[1] + "']");
    }
  }
  // A dynamic index cannot be allowlisted statically — any
  // secrets[expr] that is not a quoted literal name is a
  // violation until a human reviews it.
  for (const m of text.matchAll(/\bsecrets\s*\[([^\]]*)\]/gi)) {
    if (!/^\s*['"][A-Za-z0-9_]+['"]\s*$/.test(m[1])) {
      violations.push('secrets[' + m[1].trim() + '] (dynamic)');
    }
  }
  return violations;
}

test("secrets scan catches secrets['X']/github['token']/dynamic index/mixed case", () => {
  for (const [label, wf] of [['build.yml', build], ['codeql.yml', codeql]]) {
    assert.deepEqual(secretViolations(wf), [], label + ' secret violations');
  }
  assert.deepEqual(secretViolations("X: ${{ secrets['SOME_NEW_SECRET'] }}"),
    ["secrets['SOME_NEW_SECRET']"]);
  assert.deepEqual(secretViolations('X: ${{ secrets["SOME_NEW_SECRET"] }}'),
    ["secrets['SOME_NEW_SECRET']"]);
  assert.deepEqual(secretViolations("GH_TOKEN: ${{ github['token'] }}"),
    ["github['token']"]);
  assert.deepEqual(secretViolations('X: ${{ secrets[matrix.name] }}'),
    ['secrets[matrix.name] (dynamic)']);
  assert.deepEqual(secretViolations('X: ${{ secrets . SOME_NEW_SECRET }}'),
    ['secrets.SOME_NEW_SECRET']);
  // Allowed names stay allowed in bracket form too.
  assert.deepEqual(secretViolations("X: ${{ secrets['GITHUB_TOKEN'] }}"), []);
  assert.deepEqual(secretViolations("X: ${{ github['ref'] }}"), []);
  // Round-9 simple item 2: mixed-case context/property names
  // are the same references to GitHub's expression engine, so
  // they must be caught exactly like the lowercase forms.
  assert.deepEqual(secretViolations('X: ${{ Secrets.SOME_NEW_SECRET }}'),
    ['secrets.SOME_NEW_SECRET']);
  assert.deepEqual(secretViolations('X: ${{ SECRETS.SOME_NEW_SECRET }}'),
    ['secrets.SOME_NEW_SECRET']);
  assert.deepEqual(secretViolations("X: ${{ Secrets['SOME_NEW_SECRET'] }}"),
    ["secrets['SOME_NEW_SECRET']"]);
  assert.deepEqual(secretViolations('X: ${{ Secrets[matrix.name] }}'),
    ['secrets[matrix.name] (dynamic)']);
  assert.deepEqual(secretViolations('X: ${{ Github.Token }}'),
    ['github.token']);
  assert.deepEqual(secretViolations("X: ${{ Github['Token'] }}"),
    ["github['token']"]);
  assert.deepEqual(secretViolations('X: ${{ toJSON(Secrets) }}'),
    ['toJSON(secrets)']);
  assert.deepEqual(secretViolations('X: ${{ TOJSON(GITHUB) }}'),
    ['toJSON(github)']);
  // ...and an allowed name stays allowed in any case, since
  // the context lookup itself ignores case.
  assert.deepEqual(secretViolations('X: ${{ Secrets.GITHUB_TOKEN }}'), []);
  assert.deepEqual(secretViolations('X: ${{ secrets.github_token }}'), []);
  assert.deepEqual(secretViolations("X: ${{ Github['Ref'] }}"), []);
});

// ------------------------------------------------------------------
// Item 4b: offline scan sees srcset/imagesrcset/ping, any quoting
// ------------------------------------------------------------------

const RESOURCE_ATTRS =
  'imagesrcset|srcset|ping|src|href|action|poster|data|cite|background|formaction';
function resourceRefs(html) {
  // Returns [{attr, candidates}] — srcset/imagesrcset carry a
  // comma list of "url descriptor" candidates, ping a
  // space-separated URL list; everything else a single URL.
  const refs = [];
  const re = new RegExp(
    '(?<![-\\w])(' + RESOURCE_ATTRS + ')\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))',
    'gi');
  for (const m of html.matchAll(re)) {
    const attr = m[1].toLowerCase();
    const value = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4];
    let candidates;
    if (attr === 'srcset' || attr === 'imagesrcset') {
      candidates = value.split(',').map((c) => c.trim().split(/\s+/)[0]).filter(Boolean);
    } else if (attr === 'ping') {
      candidates = value.split(/\s+/).filter(Boolean);
    } else {
      candidates = [value];
    }
    refs.push({ attr, candidates });
  }
  return refs;
}
function isExternalRef(ref) {
  return /^(https?:)?\/\//i.test(ref) || /^(data|javascript|mailto):/i.test(ref);
}

test('offline scan catches unquoted srcset/imagesrcset/ping; real HTML local', () => {
  for (const html of [
    '<img srcset=//evil.example/x.png>',
    '<img srcset="//evil.example/x.png 1x, local.png 2x">',
    '<link rel=preload as=image imagesrcset=//evil.example/x.png>',
    '<a href="index.html" ping=//evil.example/track>x</a>',
    '<a href="index.html" ping="https://evil.example/a https://evil.example/b">x</a>',
    "<img SRCSET = '//evil.example/x.png'>"
  ]) {
    const refs = resourceRefs(html);
    const external = refs.flatMap((r) => r.candidates).filter(isExternalRef);
    assert.ok(external.length >= 1, 'external candidate not flagged: ' + html);
  }
  // Local srcset/ping candidates are not external.
  const local = resourceRefs('<img srcset="a.png 1x, b.png 2x">');
  assert.deepEqual(local, [{ attr: 'srcset', candidates: ['a.png', 'b.png'] }]);
  assert.ok(!local[0].candidates.some(isExternalRef));
  // The real frontend HTML: every candidate of every resource
  // attribute (any quoting) is local and exists on disk.
  for (const f of ['src/index.html', 'src/settings.html']) {
    const refs = resourceRefs(read(f).replace(/<!--[\s\S]*?-->/g, ''));
    assert.ok(refs.length > 0, f + ' has no refs (scan broken?)');
    for (const { attr, candidates } of refs) {
      for (const ref of candidates) {
        assert.ok(!isExternalRef(ref), f + ' ' + attr + ' loads external ' + ref);
        if (ref.startsWith('#')) continue;
        assert.ok(fs.existsSync(path.join(root, 'src', ref)),
          f + ' ' + attr + ' references missing local file ' + ref);
      }
    }
  }
});

// ------------------------------------------------------------------
// Item 4c: fetch-and-exec alternatives to npx
// ------------------------------------------------------------------

function fetchExecViolations(text) {
  const patterns = [
    [/\bnpx\b(?!\s+--no-install\b)/, 'npx without --no-install'],
    [/\bnpm\s+(?:exec|x)\b/, 'npm exec'],
    [/\bpnpm\s+dlx\b/, 'pnpm dlx'],
    [/\byarn\s+dlx\b/, 'yarn dlx'],
    [/\bbunx\b/, 'bunx'],
    [/\bbun\s+x\b/, 'bun x']
  ];
  const violations = [];
  for (const line of text.split('\n')) {
    if (line.trim().startsWith('#')) continue;
    for (const [re, label] of patterns) {
      if (re.test(line)) violations.push(label + ': ' + line.trim());
    }
  }
  return violations;
}

test('no fetch-and-exec package runner in either workflow', () => {
  for (const [label, wf] of [['build.yml', build], ['codeql.yml', codeql]]) {
    assert.deepEqual(fetchExecViolations(wf), [], label + ' fetch-exec violations');
  }
  // The detector itself, on the shapes round 7 could not see.
  for (const line of [
    'run: npm exec tauri icon x.png',
    'run: npm x tauri',
    'run: pnpm dlx tauri',
    'run: yarn dlx tauri',
    'run: bunx tauri',
    'run: bun x tauri',
    'run: npx tauri'
  ]) {
    assert.equal(fetchExecViolations(line).length, 1, 'not flagged: ' + line);
  }
  assert.deepEqual(fetchExecViolations('run: npx --no-install tauri icon x.png'), []);
  assert.deepEqual(fetchExecViolations('run: npm ci --ignore-scripts'), []);
});

// ------------------------------------------------------------------
// Item 4d: capabilities <-> JS usage, wider API surface
// ------------------------------------------------------------------

// Tauri v2 window methods -> core:window:allow-<kebab>.
// A chained/aliased window call whose method is NOT in this
// map fails the test as unknown: map it here and grant (or
// refuse) the capability in the same reviewed change.
const WINDOW_METHODS = [
  'startDragging', 'setSize', 'close', 'destroy', 'hide', 'show',
  'minimize', 'maximize', 'unmaximize', 'toggleMaximize', 'setFocus',
  'setTitle', 'setPosition', 'setFullscreen', 'setResizable',
  'setAlwaysOnTop', 'setAlwaysOnBottom', 'setDecorations',
  'setSkipTaskbar', 'setShadow', 'center', 'requestUserAttention',
  'setIcon', 'setCursorIcon', 'setCursorPosition', 'setCursorGrab',
  'setCursorVisible', 'setIgnoreCursorEvents', 'setMinSize',
  'setMaxSize', 'setSizeConstraints', 'setEffects', 'setTheme',
  'setBackgroundColor', 'setVisibleOnAllWorkspaces',
  'setContentProtected', 'setFocusable', 'setBadgeCount',
  'setBadgeLabel', 'setProgressBar', 'setOverlayIcon',
  'innerSize', 'outerSize', 'innerPosition', 'outerPosition',
  'isFullscreen', 'isMinimized', 'isMaximized', 'isFocused',
  'isDecorated', 'isResizable', 'isVisible', 'isAlwaysOnTop',
  'scaleFactor', 'theme', 'title'
];
const kebab = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

// Direct tauri.<ns>.<member> uses mapped to a permission, or
// null for uses needing none (custom-command invoke — its
// per-window ACL is round-8 item 1, Rust-side — value types,
// and the window handle itself, whose methods are checked
// separately). Anything unmapped is unknown and fails closed.
const TAURI_MEMBER_PERMISSIONS = {
  'core.invoke': null,
  'event.listen': 'core:event:allow-listen',
  'event.once': 'core:event:allow-listen',
  'event.emit': 'core:event:allow-emit',
  'event.emitTo': 'core:event:allow-emit-to',
  'window.getCurrentWindow': null,
  'window.getAllWindows': 'core:window:allow-get-all-windows',
  'window.LogicalSize': null,
  'window.PhysicalSize': null,
  'window.LogicalPosition': null,
  'window.PhysicalPosition': null
};

function requiredPermissions(js) {
  const required = new Set();
  const unknown = [];
  // Guard idioms (tauri.event && tauri.event.listen,
  // tauri && tauri.window) are not namespace captures; strip
  // them before the bare-access scan.
  const stripped = js
    .replace(/\btauri\.[A-Za-z]+\s*(?:&&|\?)/g, ' ')
    .replace(/&&\s*tauri\.[A-Za-z]+\b(?=\s*(?:\)|&&|\?))/g, ' ');
  for (const m of stripped.matchAll(/\btauri\.([A-Za-z]+)\.([A-Za-z]+)/g)) {
    const key = m[1] + '.' + m[2];
    if (!(key in TAURI_MEMBER_PERMISSIONS)) unknown.push('tauri.' + key);
    else if (TAURI_MEMBER_PERMISSIONS[key]) required.add(TAURI_MEMBER_PERMISSIONS[key]);
  }
  // Bare namespace access (destructuring, aliasing) would
  // evade the member scan above.
  for (const m of stripped.matchAll(/\btauri\.([A-Za-z]+)\b(?!\s*\.)/g)) {
    unknown.push('tauri.' + m[1] + ' (bare namespace)');
  }
  // Window-handle method calls, chained or via a variable
  // assigned from getCurrentWindow()/getCurrentWebview*().
  const handles = new Set();
  for (const m of js.matchAll(
    /\b(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:[A-Za-z_$][\w$]*\.)*getCurrent(?:Window|WebviewWindow|Webview)\s*\(/g)) {
    handles.add(m[1]);
  }
  const methodCall = (method) => {
    if (WINDOW_METHODS.includes(method)) {
      required.add('core:window:allow-' + kebab(method));
    } else {
      unknown.push('window.' + method + ' (unmapped)');
    }
  };
  for (const m of js.matchAll(
    /getCurrent(?:Window|WebviewWindow|Webview)\s*\(\s*\)\s*\.\s*([A-Za-z]+)\s*\(/g)) {
    methodCall(m[1]);
  }
  for (const handle of handles) {
    const re = new RegExp('\\b' + handle + '\\s*\\.\\s*([A-Za-z]+)\\s*\\(', 'g');
    for (const m of js.matchAll(re)) methodCall(m[1]);
  }
  return { required: [...required].sort(), unknown };
}

function windowScripts(htmlRel) {
  const html = read(htmlRel).replace(/<!--[\s\S]*?-->/g, '');
  return [...html.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => 'src/' + m[1]);
}

test('capabilities exactly match the Tauri APIs each window calls', () => {
  const windows = [
    ['widget', 'src/index.html', 'src-tauri/capabilities/widget.json'],
    ['settings', 'src/settings.html', 'src-tauri/capabilities/settings.json']
  ];
  for (const [label, html, capRel] of windows) {
    const js = windowScripts(html).map((f) => read(f)).join('\n');
    const { required, unknown } = requiredPermissions(js);
    assert.deepEqual(unknown, [],
      label + ' uses unmapped Tauri APIs — map + review capability: ' + unknown.join(', '));
    const granted = [...JSON.parse(read(capRel)).permissions].sort();
    // Core permissions: exactly what the JS scan derives.
    // Custom-command ACL grants (round 8 AppManifest): exact
    // per-window lists; the Rust contract test separately
    // proves these equal the commands each window invokes.
    const expectedCustom = label === 'widget' ? [
      'allow-check-update',
      'allow-claim-adhan',
      'allow-get-shell-state',
      'allow-hide-widget',
      'allow-load-state',
      'allow-notify-settings-changed',
      'allow-notify-update-available',
      'allow-open-settings',
      'allow-quit-widget',
      'allow-resize-widget',
      'allow-save-settings',
      'allow-send-prayer-notification',
      'allow-send-reminder',
      'allow-set-autostart',
      'allow-set-tracking-prayer',
      'allow-set-tray-visible'
  ] : [
      'allow-check-update',
      'allow-export-settings',
      'allow-get-shell-state',
      'allow-import-settings',
      'allow-install-update',
      'allow-list-monitors',
      'allow-load-state',
      'allow-notify-settings-changed',
      'allow-open-external',
      'allow-reset-tracking',
      'allow-set-alert-settings',
      'allow-set-asr-school',
      'allow-set-autostart',
      'allow-set-calc-method',
      'allow-set-feature-settings',
      'allow-set-monitor',
      'allow-set-reminder-enabled',
      'allow-set-tracking-enabled',
      'allow-set-tracking-prayer',
      'allow-set-tray-visible',
      'allow-set-ui-settings',
      'allow-stop-adhan',
      'allow-sync-location'
  ];
    assert.deepEqual(granted.filter((p) => p.startsWith('core:')), required,
      label + ' core capability must grant exactly what its JS calls');
    assert.deepEqual(granted.filter((p) => !p.startsWith('core:')), expectedCustom,
      label + ' command ACL must grant exactly its own commands');
  }
  // The detector itself: the audit's example (settings gaining
  // a window close) and other shapes round 7 could not see.
  assert.deepEqual(
    requiredPermissions('tauri.window.getCurrentWindow().close();').required,
    ['core:window:allow-close']);
  assert.deepEqual(
    requiredPermissions('var w = tauri.window.getCurrentWindow(); w.hide();').required,
    ['core:window:allow-hide']);
  assert.deepEqual(
    requiredPermissions("tauri.event.emit('x', {});").required,
    ['core:event:allow-emit']);
  assert.ok(requiredPermissions('tauri.path.appDataDir();').unknown.length > 0,
    'unmapped namespace member must fail closed');
  assert.ok(requiredPermissions('const { getCurrentWindow } = tauri.window;')
    .unknown.length > 0, 'bare namespace destructuring must fail closed');
  assert.ok(requiredPermissions('tauri.window.getCurrentWindow().frobnicate();')
    .unknown.length > 0, 'unmapped window method must fail closed');
});

// ------------------------------------------------------------------
// Item 4e (exec): recursive src/**/*.js syntax check
// ------------------------------------------------------------------

test('exec: package.json check syntax-checks nested src files', (t) => {
  const check = packageJson.scripts.check;
  assert.ok(check.includes("walk('src')") && check.includes('withFileTypes:true'),
    'check must walk src/ recursively: ' + check);
  if (!bashOrSkip(t)) return;
  const syntaxPart = check.split(' && node --test')[0];
  const dir = tmpFixture(t);
  fs.mkdirSync(path.join(dir, 'src', 'sub', 'deep'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'top.js'), "'use strict';\nconst a = 1;\n");
  fs.writeFileSync(path.join(dir, 'src', 'sub', 'nested.js'), 'const b = 2;\n');
  assert.equal(runBash(syntaxPart, dir, {}).status, 0, 'clean nested src must pass');
  fs.writeFileSync(path.join(dir, 'src', 'sub', 'deep', 'broken.js'), 'const c = ;\n');
  assert.notEqual(runBash(syntaxPart, dir, {}).status, 0,
    'syntax error in src/sub/deep/*.js must fail the check');
  fs.rmSync(path.join(dir, 'src', 'sub', 'deep', 'broken.js'));
  fs.writeFileSync(path.join(dir, 'src', 'sub', 'notes.txt'), 'const c = ;\n');
  assert.equal(runBash(syntaxPart, dir, {}).status, 0,
    'nested non-js files must not be checked');
});

// ------------------------------------------------------------------
// Items 5-6 + suspected: docs, gitignore, push-only, concurrency
// ------------------------------------------------------------------

test('SECURITY.md names the updater GitHub connection', () => {
  const security = read('SECURITY.md');
  assert.ok(security.includes('api.aladhan.com'), 'Aladhan endpoint must stay named');
  assert.ok(security.includes('github.com/el3ssal/meeqat/releases'),
    'updater GitHub endpoint must be named (round-8 item 5)');
  // And it matches the endpoint actually configured.
  const endpoint = tauriConf.plugins.updater.endpoints[0];
  assert.ok(endpoint.startsWith('https://github.com/el3ssal/meeqat/releases/'),
    'configured updater endpoint drifted from SECURITY.md: ' + endpoint);
});

test('.gitignore covers release-assets/', () => {
  const lines = read('.gitignore').split('\n').map((l) => l.trim());
  assert.ok(lines.includes('release-assets/'),
    'release-assets/ must be ignored (round-8 item 6)');
});

test('sign/publish are push-only; dispatch still builds unsigned', () => {
  const pushOnly = "if: github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')";
  assert.equal((build.match(new RegExp(pushOnly.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length, 2,
    'exactly sign and publish must carry the push-only condition');
  assert.ok(build.includes('workflow_dispatch:'),
    'manual dispatch stays available for check/build');
  assert.ok(build.includes('re-run the failed'),
    'the recovery path must stay documented in the workflow');
});

test('concurrency comment states one-pending-run semantics precisely', () => {
  assert.ok(!build.includes('never cancelled by a re-push — it queues in its own group'),
    'the over-broad round-7 concurrency claim must not come back');
  assert.ok(build.includes('at most ONE pending run'),
    'pending-run cancellation semantics must stay documented');
  // Dispatch is matched before the tag group, so a dispatch
  // from a tag ref cannot queue into the release group.
  const groupLine = build.split('\n').find((l) => l.includes('build-dispatch-'));
  assert.ok(groupLine.indexOf('workflow_dispatch') <
    groupLine.indexOf("startsWith(github.ref, 'refs/tags/')"),
    'dispatch group must be checked before the release group: ' + groupLine);
});

test('rust-version comment says minimum (MSRV), not exact pin', () => {
  assert.ok(build.includes('minimum (MSRV)'),
    'MSRV semantics must stay documented (round-8 item 6)');
  assert.ok(!build.includes('mirror these exact pins'),
    'the exact-pin claim for rust-version must not come back');
});
