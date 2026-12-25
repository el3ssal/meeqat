'use strict';
// Round-7 audit, desktop/CI/config batch. Static assertions over
// the owned config/workflow/desktop files plus EXECUTION of the
// embedded CI scripts (collect, publish) and the package.json
// syntax check against simulated fixtures in temp dirs.
//
// Coverage this file adds that earlier rounds lacked (round-7
// simple item, test gaps):
// - collect release assets rejects UNSAFE asset names (space,
//   leading dash, +, unicode, ;) — round 6 only proved
//   duplicate/missing rejection;
// - the secrets scan also catches toJSON(secrets) /
//   toJSON(github) / github.token, not only secrets.* refs;
// - the offline HTML scan also catches UNQUOTED protocol-
//   relative refs (src=//evil.example/x.js), which the quoted-
//   attribute regex in offline.test.js cannot see. CSP and the
//   Rust opener remain the runtime defence; this is the review
//   gate.
// - publish re-verifies isDraft before every mutation: a mock
//   gh flips draft -> published mid-step and no later mutation
//   may run (TOCTOU narrowing; the API has no conditional
//   mutation, so the residual millisecond window is documented
//   in build.yml, not claimed away here).
//
// What this does NOT prove: GitHub Actions semantics of the
// concurrency expressions, the macOS bundler picking up
// icon.icns into Contents/Resources, or Windows desktop
// behaviour — those need the first real CI run / Ahmed's PC.
// desktop.rs cfg(windows) code is asserted by ordered text
// anchors here; its pure logic is unit-tested in Rust itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const build = read('.github/workflows/build.yml');
const codeql = read('.github/workflows/codeql.yml');
const tauriConf = JSON.parse(read('src-tauri/tauri.conf.json'));
const packageJson = JSON.parse(read('package.json'));
const desktop = read('src-tauri/src/desktop.rs');

// Extract one step's `run: |` block script (10-space content
// indent in build.yml) so tests execute the real embedded
// script, not a copy of it.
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meeqat-round7-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ------------------------------------------------------------------
// Capabilities: least privilege per window (round-7 simple item)
// ------------------------------------------------------------------

test('capabilities split per window: exact core + command ACL per window', () => {
  const widget = JSON.parse(read('src-tauri/capabilities/widget.json'));
  const settings = JSON.parse(read('src-tauri/capabilities/settings.json'));
  assert.equal(widget.identifier, 'widget');
  assert.deepEqual(widget.windows, ['main']);
  // Round 8: exact core + per-window custom-command ACL grants.
  assert.deepEqual([...widget.permissions].sort(), [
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
    'allow-set-tray-visible',
    'core:event:allow-listen',
    'core:window:allow-set-size',
    'core:window:allow-start-dragging'
  ]);
  assert.equal(settings.identifier, 'settings');
  assert.deepEqual(settings.windows, ['settings']);
  assert.deepEqual([...settings.permissions].sort(), [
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
    'allow-sync-location',
    'core:event:allow-listen'
  ]);
  // The old shared capability is gone, and no capability file
  // grants a window permissions the other window alone uses.
  assert.ok(!fs.existsSync(path.join(root, 'src-tauri/capabilities/default.json')),
    'shared default.json capability must be replaced by the split');
  const capFiles = fs.readdirSync(path.join(root, 'src-tauri/capabilities'))
    .filter((f) => f.endsWith('.json')).sort();
  assert.deepEqual(capFiles, ['settings.json', 'widget.json']);
  for (const cap of [widget, settings]) {
    assert.ok(!cap.permissions.some((p) => p.includes('default')),
      cap.identifier + ': core:default must stay omitted');
  }
  // Cross-check against actual JS usage (read-only): only the
  // widget drags/resizes; both listen; settings does neither.
  const app = read('src/app.js');
  const settingsApp = read('src/settings-app.js');
  assert.ok(app.includes('startDragging()') && app.includes('.setSize('),
    'widget JS must still be the drag/set-size user');
  assert.ok(!settingsApp.includes('startDragging') && !settingsApp.includes('.setSize('),
    'settings JS gained a window API — revisit its capability');
  assert.ok(app.includes('event.listen(') && settingsApp.includes('event.listen('),
    'both frontends listen for events');
});

// ------------------------------------------------------------------
// CSP: every directive pinned, incl. frame/worker 'none'
// ------------------------------------------------------------------

test('CSP exact directives: img/style/font/media/connect/frame/worker pinned', () => {
  const csp = tauriConf.app.security.csp;
  const directives = {};
  for (const part of csp.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length) {
      assert.ok(!(tokens[0] in directives), 'duplicate CSP directive ' + tokens[0]);
      directives[tokens[0]] = tokens.slice(1);
    }
  }
  assert.deepEqual(directives, {
    'default-src': ["'self'"],
    'script-src': ["'self'"],
    'style-src': ["'self'"],
    // Round-8 simple item 2: the frontend loads no images at
    // all (inline SVG only), so img-src is 'none', not the
    // old 'self' data: allowance.
    'img-src': ["'none'"],
    'connect-src': ['ipc:', 'http://ipc.localhost'],
    'font-src': ["'self'"],
    'media-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'none'"],
    // Round 7: no frames, no workers anywhere in the app —
    // say so explicitly instead of inheriting default-src.
    'frame-src': ["'none'"],
    'worker-src': ["'none'"]
  });
  // And the frontends really have no frame/worker to break.
  for (const f of ['src/app.js', 'src/settings-app.js', 'src/index.html', 'src/settings.html']) {
    const src = read(f);
    assert.ok(!/<(iframe|frame)\b/i.test(src), f + ' gained a frame element');
    assert.ok(!/\b(Worker|SharedWorker|serviceWorker)\b/.test(src),
      f + ' gained a worker — worker-src none would break it');
  }
});

// ------------------------------------------------------------------
// macOS icon (suspected 9): committed .icns, listed in bundle.icon
// ------------------------------------------------------------------

test('bundle.icon lists icon.icns and the committed icns is structurally valid', () => {
  assert.ok(tauriConf.bundle.icon.includes('icons/icon.icns'),
    'bundle.icon must list icons/icon.icns or the bundler may ship a default macOS icon');
  for (const icon of tauriConf.bundle.icon) {
    assert.ok(fs.existsSync(path.join(root, 'src-tauri', icon)),
      'bundle.icon entry missing on disk: ' + icon);
  }
  const icns = fs.readFileSync(path.join(root, 'src-tauri/icons/icon.icns'));
  assert.equal(icns.subarray(0, 4).toString('ascii'), 'icns');
  assert.equal(icns.readUInt32BE(4), icns.length, 'icns total length must match file size');
  // Every entry: known type, length in bounds, PNG payload whose
  // IHDR dimensions match the type's pixel size.
  const expected = {
    icp4: 16, icp5: 32, ic11: 32, icp6: 64, ic12: 64,
    ic07: 128, ic08: 256, ic13: 256, ic09: 512, ic14: 512
  };
  const seen = {};
  let offset = 8;
  while (offset < icns.length) {
    const type = icns.subarray(offset, offset + 4).toString('ascii');
    const len = icns.readUInt32BE(offset + 4);
    assert.ok(len >= 8 && offset + len <= icns.length, 'icns entry ' + type + ' out of bounds');
    assert.ok(type in expected, 'unexpected icns entry type ' + type);
    const png = icns.subarray(offset + 8, offset + len);
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      type + ' payload is not PNG');
    assert.equal(png.readUInt32BE(16), expected[type], type + ' PNG width');
    assert.equal(png.readUInt32BE(20), expected[type], type + ' PNG height');
    seen[type] = true;
    offset += len;
  }
  assert.equal(offset, icns.length, 'icns entries must tile the file exactly');
  assert.deepEqual(Object.keys(seen).sort(), Object.keys(expected).sort(),
    'icns must carry every expected size (16..512, incl. @2x types)');
});

// ------------------------------------------------------------------
// npx --no-install everywhere (medium 10)
// ------------------------------------------------------------------

test('every npx invocation is --no-install (lockfile CLI only, never registry)', () => {
  for (const [label, wf] of [['build.yml', build], ['codeql.yml', codeql]]) {
    for (const line of wf.split('\n')) {
      if (/\bnpx\b/.test(line) && !line.trim().startsWith('#')) {
        assert.ok(/\bnpx --no-install\b/.test(line),
          label + ' npx without --no-install: ' + line.trim());
      }
    }
  }
  assert.ok(build.includes('run: npx --no-install tauri icon src-tauri/icons/icon.png'),
    'icon generation must use the locked CLI');
});

// ------------------------------------------------------------------
// Concurrency: protected runs are never cancelled (simple item)
// ------------------------------------------------------------------

// Round-14 بسيط CI: the concurrency block as exact lines,
// not substrings — the expressions planted in comments
// with group: build + cancel-in-progress: true in the
// real block used to pass the includes() checks while a
// PR push could cancel a running tag release. The parsed
// object is pinned in round11-ci.test.js; here the raw
// block (comments excluded by construction: only the two
// indented key lines under `concurrency:` count).
function concurrencyLines(workflow) {
  const lines = workflow.split('\n');
  const at = lines.indexOf('concurrency:');
  if (at === -1) return null;
  const block = [];
  for (const line of lines.slice(at + 1)) {
    if (/^ {2}\S/.test(line)) block.push(line.trim());
    else if (line.trim() === '' || line.trim().startsWith('#')) {
      continue;
    } else break;
  }
  return block;
}

const EXPECTED_CONCURRENCY = {
  'build.yml': [
    "group: ${{ github.event_name == 'workflow_dispatch' && format('build-dispatch-{0}', github.run_id) || startsWith(github.ref, 'refs/tags/') && format('release-{0}', github.ref) || format('build-{0}', github.ref) }}",
    "cancel-in-progress: ${{ !startsWith(github.ref, 'refs/tags/') && github.event_name != 'workflow_dispatch' }}"
  ],
  'codeql.yml': [
    "group: ${{ (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') && format('codeql-protected-{0}-{1}', github.event_name, github.run_id) || format('codeql-{0}', github.ref) }}",
    "cancel-in-progress: ${{ github.event_name == 'pull_request' || github.event_name == 'push' }}"
  ]
};

test('concurrency protects tag, dispatch and scheduled/manual runs', () => {
  assert.deepEqual(concurrencyLines(build),
    EXPECTED_CONCURRENCY['build.yml'],
    'build concurrency block drifted — dispatch/tag runs ' +
    'must stay uncancellable');
  assert.deepEqual(concurrencyLines(codeql),
    EXPECTED_CONCURRENCY['codeql.yml'],
    'codeql concurrency block drifted — scheduled/manual ' +
    'runs must stay uncancellable');
  // No tab indentation anywhere (YAML would reject it; the
  // round-6 strict parser covers full structure in-suite).
  for (const [label, wf] of [['build.yml', build], ['codeql.yml', codeql]]) {
    assert.ok(!/^\t/m.test(wf), label + ' contains tab indentation');
  }
});

test('concurrency gate catches comment-planted expressions (synthetic)', () => {
  const planted = [
    'name: Build',
    '# group: ${{ github.event_name == \'workflow_dispatch\' && format(\'build-dispatch-{0}\', github.run_id) }}',
    '# cancel-in-progress: ${{ !startsWith(github.ref, \'refs/tags/\') && github.event_name != \'workflow_dispatch\' }}',
    'concurrency:',
    '  group: build',
    '  cancel-in-progress: true',
    'jobs:'
  ].join('\n');
  assert.notDeepEqual(concurrencyLines(planted),
    EXPECTED_CONCURRENCY['build.yml'],
    'comment-planted concurrency must not pass');
  assert.deepEqual(concurrencyLines(planted),
    ['group: build', 'cancel-in-progress: true']);
  assert.equal(concurrencyLines('name: X\njobs:\n'), null,
    'missing concurrency block must be visible');
});

// ------------------------------------------------------------------
// CodeQL least-privilege permissions (simple item)
// ------------------------------------------------------------------

test('codeql permissions are exactly security-events write + contents read', () => {
  const jobAt = codeql.indexOf('  analyze:');
  assert.ok(jobAt >= 0, 'analyze job not found');
  const permAt = codeql.indexOf('    permissions:\n', jobAt);
  assert.ok(permAt >= 0, 'analyze permissions not found');
  const block = [];
  for (const line of codeql.slice(permAt).split('\n').slice(1)) {
    if (/^ {6}\S/.test(line)) block.push(line.trim());
    else if (line.trim() !== '' && !line.trim().startsWith('#')) break;
  }
  assert.deepEqual(block.sort(), ['contents: read', 'security-events: write']);
  // packages: read (private packs only) and actions: read
  // (private repos only) stay out, with the reason recorded.
  assert.ok(!/^ {6}packages:/m.test(codeql), 'packages permission crept back');
  assert.ok(!/^ {6}actions:/m.test(codeql), 'actions permission crept back');
  assert.ok(codeql.includes('re-add actions: read if the repo ever goes'),
    'the private-repo caveat must stay documented');
});

// ------------------------------------------------------------------
// package.json: automatic src/*.js syntax check (simple item)
// ------------------------------------------------------------------

test('package.json check enumerates src/*.js automatically, no hand-kept list', (t) => {
  const check = packageJson.scripts.check;
  assert.ok(!/node --check src\//.test(check),
    'hand-kept node --check list is back: ' + check);
  // Round-8 simple item 4: enumeration is recursive (walk over
  // src/**), so a future src/sub/x.js shipped by frontendDist
  // is syntax-checked too — the old top-level readdirSync('src')
  // filter missed it. Nested-fixture execution proof is in
  // round8-ci.test.js.
  assert.ok(check.includes("walk('src')") && check.includes('withFileTypes:true') &&
    check.includes("endsWith('.js')"),
    'check must enumerate src/**/*.js recursively at run time');
  assert.ok(check.includes("'--check'"), 'check must still syntax-check each file');
  assert.ok(check.endsWith('&& node --test "tests/*.test.js"'),
    'check must still run the test suite after syntax');
  // Windows safety by construction: npm runs this via cmd.exe
  // there — no $ expansion, no backticks, single quotes only
  // inside the double-quoted -e argument.
  const syntaxPart = check.split(' && node --test')[0];
  assert.ok(!syntaxPart.includes('$') && !syntaxPart.includes('`'),
    'syntax check must not rely on shell expansion');
  if (!bashOrSkip(t)) return;
  // Execute the real syntax part on fixtures: a NEW src file is
  // picked up without editing package.json, and a syntax error
  // in it fails the check.
  const dir = tmpFixture(t);
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'known.js'), "'use strict';\nconst a = 1;\n");
  assert.equal(runBash(syntaxPart, dir, {}).status, 0, 'clean src must pass');
  fs.writeFileSync(path.join(dir, 'src', 'brand-new.js'), 'const broken = ;\n');
  const bad = runBash(syntaxPart, dir, {});
  assert.notEqual(bad.status, 0, 'syntax error in a new src/*.js must fail the check');
  fs.rmSync(path.join(dir, 'src', 'brand-new.js'));
  fs.writeFileSync(path.join(dir, 'src', 'notes.txt'), 'const broken = ;\n');
  assert.equal(runBash(syntaxPart, dir, {}).status, 0, 'non-js files must not be checked');
});

// ------------------------------------------------------------------
// Collect: unsafe asset names rejected (test-gap closure)
// ------------------------------------------------------------------

test('exec: collect rejects unsafe release asset names, accepts the safe set', (t) => {
  if (!bashOrSkip(t)) return;
  const script = stepScript(build, 'Collect release assets');
  function distFixture(mutate) {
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
      fs.writeFileSync(path.join(dir, rel), body);
    }
    if (mutate) mutate(dir);
    return dir;
  }
  const ok = distFixture(null);
  assert.equal(runBash(script, ok, {}).status, 0, 'safe asset set must collect');
  // Each unsafe name replaces the Windows installer: GitHub
  // would rewrite these in the release asset name and silently
  // break latest.json URLs, so collect must refuse them all.
  for (const badName of [
    'Meeqat 0.1.0 setup.exe',   // spaces
    '-Meeqat-setup.exe',        // leading dash (option-like)
    'Meeqat+setup.exe',         // plus
    'Meeqat-ميقات.exe',          // unicode
    'Meeqat;setup.exe',         // shell metacharacter
    '.hidden.exe'               // leading dot
  ]) {
    const dir = distFixture((d) => {
      fs.rmSync(path.join(d, 'dist/windows/Meeqat_0.1.0_x64-setup.exe'));
      fs.writeFileSync(path.join(d, 'dist/windows', badName), 'exe');
    });
    const res = runBash(script, dir, {});
    assert.notEqual(res.status, 0, 'unsafe name must be rejected: ' + badName);
    // A leading-dot name is not even matched by the collect
    // glob, so it fails as "exactly one ... found: <glob>"
    // instead of reaching the URL-safe check — either way it
    // is refused, never collected.
    assert.ok((res.stdout + res.stderr).includes('not URL-safe') ||
      (res.stdout + res.stderr).includes('Expected exactly one'),
      'rejection must name the reason for ' + badName + ': ' + res.stdout + res.stderr);
  }
});

// ------------------------------------------------------------------
// Secrets scan: toJSON(secrets) / github.token (test-gap closure)
// ------------------------------------------------------------------

const ALLOWED_SECRET_REFS = new Set([
  'TAURI_SIGNING_PRIVATE_KEY',
  'TAURI_SIGNING_PRIVATE_KEY_PASSWORD',
  'GITHUB_TOKEN'
]);
function secretViolations(text) {
  const violations = [];
  if (/toJSON\s*\(\s*secrets\b/.test(text)) violations.push('toJSON(secrets)');
  if (/toJSON\s*\(\s*github\b/.test(text)) violations.push('toJSON(github)');
  if (/\bgithub\.token\b/.test(text)) violations.push('github.token');
  for (const m of text.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)) {
    if (!ALLOWED_SECRET_REFS.has(m[1])) violations.push('secrets.' + m[1]);
  }
  return violations;
}

test('secrets scan catches toJSON(secrets)/github.token, workflows are clean', () => {
  for (const [label, wf] of [['build.yml', build], ['codeql.yml', codeql]]) {
    assert.deepEqual(secretViolations(wf), [], label + ' secret violations');
  }
  // The detector itself, on synthetic exfiltration shapes the
  // old secrets.*-only scan would have missed.
  assert.deepEqual(secretViolations('env: ${{ toJSON(secrets) }}'), ['toJSON(secrets)']);
  assert.deepEqual(secretViolations('run: echo ${{ toJSON(github) }}'), ['toJSON(github)']);
  assert.deepEqual(secretViolations('GH_TOKEN: ${{ github.token }}'), ['github.token']);
  assert.deepEqual(secretViolations('X: ${{ secrets.SOME_NEW_SECRET }}'),
    ['secrets.SOME_NEW_SECRET']);
  assert.deepEqual(secretViolations('X: ${{ secrets.GITHUB_TOKEN }}'), []);
});

// ------------------------------------------------------------------
// Offline: unquoted protocol-relative refs (test-gap closure)
// ------------------------------------------------------------------

const RESOURCE_ATTRS =
  'src|href|action|poster|data|cite|background|formaction|srcdoc';
// Round-14 بسيط CI: entity-encoded refs are decoded the
// way the browser decodes attribute values before the
// external check — src="&#104;ttps://evil.example/x.js"
// and srcdoc="&lt;script src=https://evil…&gt;" used to
// read as local text. <base href> re-roots every
// relative ref, so its presence is flagged separately.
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
function resourceRefs(html) {
  const refs = [];
  const re = new RegExp(
    '(?<![-\\w])(?:' + RESOURCE_ATTRS + ')\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))',
    'gi');
  for (const m of html.matchAll(re)) {
    const raw = m[1] !== undefined ? m[1]
      : m[2] !== undefined ? m[2] : m[3];
    refs.push(decodeEntities(raw));
  }
  return refs;
}
function isExternalRef(ref) {
  const decoded = decodeEntities(ref).trim();
  return /^(https?:)?\/\//i.test(decoded) ||
    /^(data|javascript|mailto):/i.test(decoded) ||
    /(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(decoded);
}
function htmlEvasionProblems(html) {
  const problems = [];
  if (/<\s*base\b/i.test(html)) {
    problems.push('<base> re-roots relative refs');
  }
  if (/(?<![-\w])srcdoc\s*=/i.test(html)) {
    problems.push('srcdoc carries inline HTML');
  }
  for (const ref of resourceRefs(html)) {
    if (isExternalRef(ref)) {
      problems.push('external ref: ' + ref);
    }
  }
  return problems;
}

test('offline scan catches unquoted src=//evil refs; real HTML stays local', () => {
  // Synthetic shapes the quoted-only regex in offline.test.js
  // cannot see — every one must be flagged external.
  for (const html of [
    '<script src=//evil.example/x.js></script>',
    '<img src=//evil.example/x.png>',
    '<a href=//evil.example/>x</a>',
    '<SCRIPT SRC = //evil.example/x.js></SCRIPT>',
    "<script src='//evil.example/x.js'></script>",
    '<script src=https://evil.example/x.js></script>',
    '<form action=//evil.example/collect></form>'
  ]) {
    const refs = resourceRefs(html);
    assert.equal(refs.length, 1, 'ref not extracted from: ' + html);
    assert.ok(isExternalRef(refs[0]), 'external ref not flagged: ' + html);
  }
  // Local refs, quoted or not, are not external.
  for (const html of ['<script src="logic.js"></script>', '<script src=logic.js></script>']) {
    assert.deepEqual(resourceRefs(html), ['logic.js']);
    assert.ok(!isExternalRef('logic.js'));
    assert.deepEqual(htmlEvasionProblems(html), []);
  }
  // Round-14 بسيط CI evasions.
  for (const html of [
    '<base href="https://evil.example/">',
    '<base href=//evil.example/>',
    '<iframe srcdoc="<script src=https://evil.example/x.js></script>"></iframe>',
    '<iframe srcdoc="&lt;script src=https://evil.example/x.js&gt;&lt;/script&gt;"></iframe>',
    '<script src="&#104;ttps://evil.example/x.js"></script>',
    '<script src="&#x68;ttps://evil.example/x.js"></script>',
    '<a href="java&#115;cript:alert(1)">x</a>',
    '<img src=" //evil.example/x.png">'
  ]) {
    assert.ok(htmlEvasionProblems(html).length > 0,
      'HTML evasion must fail: ' + html);
  }
  // The real frontend HTML: every resource ref (any quoting)
  // is local and exists on disk.
  for (const f of ['src/index.html', 'src/settings.html']) {
    assert.deepEqual(
      htmlEvasionProblems(read(f).replace(/<!--[\s\S]*?-->/g, '')),
      [], f + ' carries an HTML evasion surface');
    const refs = resourceRefs(read(f).replace(/<!--[\s\S]*?-->/g, ''));
    assert.ok(refs.length > 0, f + ' has no refs (scan broken?)');
    for (const ref of refs) {
      assert.ok(!isExternalRef(ref), f + ' loads external resource ' + ref);
      if (ref.startsWith('#')) continue;
      assert.ok(fs.existsSync(path.join(root, 'src', ref)),
        f + ' references missing local file ' + ref);
    }
  }
});

// ------------------------------------------------------------------
// Publish TOCTOU: draft re-verified before every mutation
// ------------------------------------------------------------------

// Mock gh: `release view` answers isDraft true for the first
// MOCK_DRAFT_CHECKS checks, then false (Ahmed published the
// draft mid-step). Assets list one current + one stale asset.
const MOCK_GH_FLIP = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$GH_MOCK_LOG"
if [ "$1 $2" = "release view" ]; then
  case "$*" in
    *isDraft*)
      count=0
      if [ -f "$GH_MOCK_COUNT" ]; then count="$(cat "$GH_MOCK_COUNT")"; fi
      count=$((count + 1))
      printf '%s' "$count" > "$GH_MOCK_COUNT"
      if [ "$count" -le "$MOCK_DRAFT_CHECKS" ]; then echo true; else echo false; fi
      ;;
    *assets*) printf '%s\\n' latest.json stale-old-name.exe ;;
  esac
  exit 0
fi
exit 0
`;

function publishFixture(t, draftChecks) {
  const dir = tmpFixture(t);
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'release-assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bin', 'gh'), MOCK_GH_FLIP, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'release-assets', 'latest.json'), '{}\n');
  // Round-8 simple item 3: publish re-verifies SHA256SUMS
  // before any mutation, so the fixture carries a valid one
  // (tamper cases live in round8-ci.test.js).
  fs.writeFileSync(path.join(dir, 'release-assets', 'SHA256SUMS'),
    crypto.createHash('sha256').update('{}\n').digest('hex') + '  latest.json\n');
  const log = path.join(dir, 'gh.log');
  const res = runBash(stepScript(build, 'Create or update draft release'), dir, {
    PATH: path.join(dir, 'bin') + path.delimiter + process.env.PATH,
    GH_TOKEN: 'fixture-not-a-real-token',
    GH_MOCK_LOG: log,
    GH_MOCK_COUNT: path.join(dir, 'count'),
    MOCK_DRAFT_CHECKS: String(draftChecks),
    REPO: 'el3ssal/meeqat',
    GITHUB_REF_NAME: 'v0.1.0'
  });
  return { res, log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
}

test('exec: publish re-checks isDraft before delete/upload/edit (TOCTOU)', (t) => {
  if (!bashOrSkip(t)) return;
  // Stays draft throughout: full cleanup runs, and isDraft was
  // re-verified before each of delete, upload and edit
  // (initial check + 3 mutation checks = at least 4 views).
  const draft = publishFixture(t, 99);
  assert.equal(draft.res.status, 0, draft.res.stdout + draft.res.stderr + '\n' + draft.log);
  assert.ok(draft.log.includes('release delete-asset v0.1.0 stale-old-name.exe'));
  assert.ok(draft.log.includes('release upload v0.1.0'));
  assert.ok(draft.log.includes('release edit v0.1.0'));
  const draftChecks = (draft.log.match(/isDraft/g) || []).length;
  assert.ok(draftChecks >= 4,
    'expected isDraft re-check before every mutation, saw ' + draftChecks + ':\n' + draft.log);

  // Published from the start: refused, nothing touched.
  const published = publishFixture(t, 0);
  assert.notEqual(published.res.status, 0);
  assert.ok(!/delete-asset|release upload|release edit|release create/.test(published.log),
    'published release must not be touched:\n' + published.log);

  // Flips to published after the initial check, before the
  // stale-asset delete: the delete (and everything after)
  // must be refused.
  const flipBeforeDelete = publishFixture(t, 1);
  assert.notEqual(flipBeforeDelete.res.status, 0,
    'mid-step publication must abort the step');
  assert.ok((flipBeforeDelete.res.stdout + flipBeforeDelete.res.stderr)
    .includes('already published; refusing'));
  assert.ok(!/delete-asset|release upload|release edit/.test(flipBeforeDelete.log),
    'no mutation may run after publication is observed:\n' + flipBeforeDelete.log);

  // Flips after the delete check, before upload: the delete
  // ran while still draft, upload/edit must be refused.
  const flipBeforeUpload = publishFixture(t, 2);
  assert.notEqual(flipBeforeUpload.res.status, 0);
  assert.ok(flipBeforeUpload.log.includes('release delete-asset'),
    'delete while draft should have run:\n' + flipBeforeUpload.log);
  assert.ok(!/release upload|release edit/.test(flipBeforeUpload.log),
    'upload/edit must be refused after publication:\n' + flipBeforeUpload.log);
});

// ------------------------------------------------------------------
// desktop.rs anchors (cfg(windows) — ordered text, pure logic
// unit-tested in Rust; real behaviour needs Ahmed's PC)
// ------------------------------------------------------------------

test('desktop: pin identity mandatory, stamped before migration (medium 7)', () => {
  assert.ok(desktop.includes('identity: &WidgetIdentity,'),
    'pin_hwnd must take a mandatory identity, not Option');
  assert.ok(!desktop.includes('pin_hwnd(hwnd, None'),
    'main pin path must not pass None identity');
  assert.ok(!desktop.includes('identity.is_none_or'),
    'identity check must not be a no-op for None');
  const pinLocked = desktop.slice(desktop.indexOf('fn pin_locked('));
  const stampAt = pinLocked.indexOf('SetPropW(hwnd, prop.as_ptr(), token as HANDLE)');
  const migrateAt = pinLocked.indexOf('pin_hwnd(hwnd, &identity, workerw, desired_visible)');
  assert.ok(stampAt >= 0 && migrateAt > stampAt,
    'new window must be captured+stamped BEFORE pin_hwnd migrates it');
  assert.ok(pinLocked.includes('needs_stamp = true'),
    'fresh capture must be marked for stamping before migration');
  assert.ok(pinLocked.includes('identity.hwnd == hwnd as usize'),
    'registered identity must be passed through when it matches the HWND');
  // Identity re-verified inside pin_hwnd before SetParent.
  const pinHwnd = desktop.slice(desktop.indexOf('fn pin_hwnd('),
    desktop.indexOf('fn hwnd_of('));
  assert.ok(pinHwnd.indexOf('if !identity_ok(hwnd)') <
    pinHwnd.indexOf('SetParent(hwnd, workerw)'),
    'identity must be checked before SetParent');
  assert.ok((pinHwnd.match(/identity_ok\(hwnd\)/g) || []).length >= 3,
    'identity checks before style writes and before SetParent must stay');
});

test('desktop: ensure_window_on_screen skips minimized/sentinel (suspected 8)', () => {
  const fn = desktop.slice(desktop.indexOf('pub fn ensure_window_on_screen'),
    desktop.indexOf('mod screen_logic'));
  // Round 8: the guard is the shared helper (also used by the
  // clamp); it must run before any rescue move, and the helper
  // itself checks minimized + sentinel.
  assert.ok(fn.includes('window_minimized_or_sentinel(window)'),
    'rescue must skip minimized/sentinel via the shared guard');
  assert.ok(fn.indexOf('window_minimized_or_sentinel') < fn.indexOf('rescue_position'),
    'minimized guard must run before any rescue move');
  assert.ok(desktop.includes('window.is_minimized()') &&
    desktop.includes('is_minimized_sentinel_position'),
    'shared guard must check minimized and sentinel position');
});

test('desktop: reassert FRAMECHANGED, origin cache, watchdog cancel/backoff', () => {
  // reassert_styles: FRAMECHANGED on ANY change incl. ex-style.
  const reassert = desktop.slice(desktop.indexOf('fn reassert_styles('),
    desktop.indexOf('fn restore_after_failed_pin('));
  assert.ok(reassert.includes('let mut changed = false;') &&
    reassert.includes('if changed {') &&
    reassert.includes('SWP_FRAMECHANGED'),
    'ex-style-only repair must still get SWP_FRAMECHANGED');
  // Origin cache cleared only for its own HWND.
  assert.ok((desktop.match(/clear_origin_cache_if\(hwnd\)/g) || []).length >= 4,
    'all origin-cache clears must be HWND-conditional');
  assert.ok(!desktop.includes('*lock(&PARENT_ORIGIN_CACHE) = None;'),
    'unconditional origin-cache clear is back');
  // pin(): watchdog cancelled only after worker confirmation,
  // via compare-exchange so a landed pin's new watchdog is safe.
  const pin = desktop.slice(desktop.indexOf('pub fn pin('),
    desktop.indexOf('fn pin_locked('));
  assert.ok(pin.indexOf('queue_pin(PinJob') <
    pin.indexOf('compare_exchange'),
    'watchdog cancel must come after queueing/spawn confirmation');
  assert.ok(pin.includes('if worker_confirmed {'),
    'watchdog must survive an unconfirmed worker spawn');
  assert.ok(!pin.includes('WATCHDOG_GENERATION.fetch_add'),
    'pin() must not unconditionally cancel the watchdog');
  // Watchdog unpinned search backoff.
  assert.ok(desktop.includes('fn unpinned_search_delay_secs'),
    'backoff delay function missing');
  assert.ok(desktop.includes('next_search_at'),
    'watchdog must schedule the next WorkerW search with backoff');
  assert.ok(desktop.includes('unpinned_failures = unpinned_failures.saturating_add(1)'),
    'consecutive unpinned failures must drive the backoff');
});
