'use strict';
// Self-test + UI test gates (Ahmed 23 Dec 2026): the WebView2
// Illegal-invocation settings-save defect passed every Linux test
// and only appeared on his PC, so CI must run the built binary's
// --self-test (headless core) and --ui-test (real Settings window,
// debounced save) on every platform, before artifact upload.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const norm = (s) => s.replace(/\r\n/g, '\n');

test('build.yml runs self-test + ui-test on all three platforms before upload', () => {
  const wf = norm(read('.github/workflows/build.yml'));
  for (const platform of ['windows-latest', 'macos-latest', 'ubuntu-latest']) {
    assert.ok(
      wf.includes(`Self-test + UI test (${platform === 'windows-latest' ? 'Windows' : platform === 'macos-latest' ? 'macOS' : 'Linux'})`),
      `step for ${platform}`);
  }
  assert.ok(wf.includes("'--self-test'") && wf.includes("'--ui-test'"),
    'windows step runs both modes');
  assert.ok(wf.includes('Start-Process') && wf.includes('-Wait'),
    'windows GUI-subsystem exe is waited on explicitly');
  assert.ok(wf.includes('xvfb-run -a src-tauri/target/release/meeqat --ui-test'),
    'linux ui-test under xvfb');
  const buildAt = wf.indexOf('Build app (unsigned; macOS ad-hoc)');
  const testAt = wf.indexOf('Self-test + UI test (Windows)');
  const uploadAt = wf.indexOf('Upload portable exe (Windows)');
  assert.ok(buildAt >= 0 && testAt > buildAt && uploadAt > testAt,
    'tests run after build, before artifact upload');
});

test('binary exposes --self-test and --ui-test modes', () => {
  const lib = norm(read('src-tauri/src/lib.rs'));
  assert.ok(lib.includes('a == "--self-test"'), 'self-test arg handled in run()');
  const selftest = norm(read('src-tauri/src/selftest.rs'));
  assert.ok(selftest.includes('a == "--ui-test"'), 'ui-test arg handled');
  assert.ok(selftest.includes('chk-adhan'), 'ui-test clicks the adhan checkbox');
  assert.ok(selftest.includes('adhan_enabled'), 'ui-test verifies the persisted value');
});
