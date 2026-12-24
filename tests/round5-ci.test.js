'use strict';
// Round-5 audit, CI/governance batch: static assertions over the
// workflow files, tauri.conf.json CSP/updater config, capabilities
// and dependabot.yml. File reads only — no network, no YAML parser
// dependency (the repo has none); workflow structure is checked by
// ordered text anchors, which is exactly what a reviewer diffing
// these files needs to be unable to regress silently.
//
// What this does NOT prove: that GitHub Actions runs these steps
// successfully. The workflow files are uploaded via Ahmed's Chrome
// (the GitHub App cannot push workflow files), and the first real
// tag run is the proof. The signature-verification script embedded
// in build.yml was exercised locally against simulated minisign
// signatures when this batch was written (valid passes, tampered
// artifact and wrong version fail), not against a real Tauri CLI
// signature — that, too, is first-tag-run proof.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const build = read('.github/workflows/build.yml');
const codeql = read('.github/workflows/codeql.yml');
const dependabot = read('.github/dependabot.yml');
const tauriConf = JSON.parse(read('src-tauri/tauri.conf.json'));
const widgetCaps = JSON.parse(read('src-tauri/capabilities/widget.json'));
const settingsCaps = JSON.parse(read('src-tauri/capabilities/settings.json'));

// Slice one named step out of a workflow (from its "- name:" line
// to the next step at the same indent, or EOF).
function stepBlock(workflow, name) {
  const start = workflow.indexOf('- name: ' + name);
  assert.ok(start >= 0, 'step not found: ' + name);
  const rest = workflow.slice(start + 1);
  const next = rest.search(/\n {6}- (?:name|uses):/);
  return next >= 0 ? workflow.slice(start, start + 1 + next) : workflow.slice(start);
}

test('item 11: signatures verified against tauri.conf.json pubkey before latest.json', () => {
  const signAt = build.indexOf('- name: Sign updater artifacts');
  const verifyAt = build.indexOf('- name: Verify updater signatures');
  const manifestAt = build.indexOf('- name: Generate latest.json');
  assert.ok(signAt >= 0 && verifyAt > signAt, 'verify step must follow the sign step');
  assert.ok(manifestAt > verifyAt, 'verify step must precede latest.json generation');

  const verify = stepBlock(build, 'Verify updater signatures against tauri.conf.json pubkey (no secrets)');
  // Public key only, from the shipped config; no secret material.
  assert.ok(!verify.includes('secrets.'), 'verify step must not reference secrets');
  assert.ok(!/TAURI_SIGNING_PRIVATE_KEY(?!_PASSWORD|\s+secret)/.test(
    verify.replace(/wrong\/rotated TAURI_SIGNING_PRIVATE_KEY secret/, '')),
    'verify step must not read the private key');
  assert.ok(verify.includes("fs.readFileSync('src-tauri/tauri.conf.json'"),
    'verify step must read the pubkey from tauri.conf.json');
  assert.ok(verify.includes('plugins.updater.pubkey') ||
    verify.includes('conf.plugins.updater'),
    'verify step must use plugins.updater.pubkey');
  // Real minisign verification, not existence checks: key-id match,
  // Ed25519 verify, BLAKE2b-512 prehash, trusted-comment binding,
  // loud non-zero failure, all three updater artifacts.
  for (const needle of [
    'crypto.verify', 'blake2b512', 'keyId', 'trusted comment',
    'process.exit(1)', 'Signature verification FAILED',
    '/\\.exe$/', '/\\.AppImage$/', '/\\.app\\.tar\\.gz$/',
    "'file:' + name", "'version:' + version"
  ]) {
    assert.ok(verify.includes(needle), 'verify step missing: ' + needle);
  }
  // The locked CLI has no signer-verify subcommand; the workflow
  // must keep documenting why verification is hand-rolled.
  assert.ok(build.includes('no\n      # `signer verify` subcommand') ||
    build.includes('`signer verify` subcommand'),
    'build.yml must document the missing signer verify subcommand');
});

test('signing secret exists only in the sign step environment', () => {
  const sign = stepBlock(build, 'Sign updater artifacts');
  assert.ok(sign.includes('secrets.TAURI_SIGNING_PRIVATE_KEY'),
    'sign step must receive the key from secrets');
  const occurrences = build.match(/secrets\.TAURI_SIGNING_PRIVATE_KEY/g) || [];
  assert.equal(occurrences.length, 2,
    'key + password secrets referenced exactly once each, in the sign step');
  assert.equal((build.match(/contents: write/g) || []).length, 1,
    'exactly one job (publish) may hold contents: write');
});

test('every uploaded artifact has a retention limit', () => {
  const uploads = build.match(/uses: actions\/upload-artifact@/g) || [];
  const retentions = build.match(/retention-days: \d+/g) || [];
  assert.ok(uploads.length >= 5, 'expected at least 5 artifact uploads');
  assert.equal(retentions.length, uploads.length,
    'every upload-artifact step must set retention-days');
});

test('checksums generated after latest.json, provenance deferral documented', () => {
  const manifestAt = build.indexOf('- name: Generate latest.json');
  const sumsAt = build.indexOf('- name: Generate SHA256SUMS');
  const uploadAt = build.indexOf('- name: Upload signed release assets');
  assert.ok(sumsAt > manifestAt && uploadAt > sumsAt,
    'SHA256SUMS must be generated after latest.json and before upload');
  const sums = stepBlock(build, 'Generate SHA256SUMS');
  assert.ok(sums.includes('sha256sum') && sums.includes('sha256sum -c SHA256SUMS'),
    'checksums must be generated and self-checked');
  // No provenance attestation yet — the reason (new pinned action,
  // id-token/attestations write, wrong-job attestation) stays
  // written down instead of silently absent.
  assert.ok(build.includes('attest-build-provenance') &&
    build.includes('id-token:write'),
    'provenance deferral must stay documented in build.yml');
  assert.ok(!build.includes('uses: actions/attest'),
    'no attestation action may appear without the documented review');
});

test('draft-over-draft cleans stale assets and refreshes notes, published untouched', () => {
  const publish = stepBlock(build, 'Create or update draft release');
  assert.ok(publish.includes('isDraft') &&
    publish.includes('already published; refusing'),
    'published releases must be refused');
  assert.ok(publish.includes('gh release delete-asset'),
    'stale draft assets must be deleted');
  assert.ok(publish.includes('.assets[].name'),
    'existing draft assets must be listed before cleanup');
  assert.ok(publish.includes('gh release edit') && publish.includes('--notes "$notes"'),
    'existing draft notes must be refreshed');
  assert.ok(publish.includes('--draft') && publish.includes('--clobber'),
    'create stays draft, upload clobbers same-name assets');
  assert.ok(!/--draft=false|gh release edit[^\n]*--draft/.test(publish),
    'publish step must never un-draft a release');
});

test('node and rust toolchains pinned exactly, floating runners documented', () => {
  const nodePins = build.match(/node-version: '([^']+)'/g) || [];
  assert.ok(nodePins.length >= 3, 'all setup-node steps pinned');
  for (const pin of nodePins) {
    assert.match(pin, /node-version: '\d+\.\d+\.\d+'/, 'node pin not exact: ' + pin);
  }
  assert.ok(!/node-version: \d+\s*\n/.test(build), 'floating node-version remains');
  const rustPins = build.match(/toolchain: '([^']+)'/g) || [];
  assert.equal(rustPins.length, 2, 'check + build jobs pin the rust toolchain');
  for (const pin of rustPins) {
    assert.match(pin, /toolchain: '\d+\.\d+\.\d+'/, 'rust pin not exact: ' + pin);
  }
  assert.ok(build.includes('*-latest runner labels') &&
    build.includes('floating on'),
    'floating runner/apt choice must stay documented');
});

test('dependency audits: npm audit present, cargo audit absence documented', () => {
  assert.ok(build.includes('npm audit --audit-level=high'),
    'npm audit step must remain');
  // cargo-audit is not preinstalled on runners; installing it in CI
  // would widen the supply chain. That trade-off (Dependabot covers
  // Rust advisories meanwhile) must stay explicit, never implied
  // as a gate that ran.
  assert.ok(build.includes('No cargo audit gate') && build.includes('Dependabot'),
    'cargo audit absence must stay documented with its cover');
  assert.ok(!/run:.*cargo audit/.test(build),
    'no cargo audit command may be claimed without the tool present');
});

test('all actions SHA-pinned in both workflows', () => {
  for (const [name, wf] of [['build.yml', build], ['codeql.yml', codeql]]) {
    const uses = wf.match(/uses: [^\s]+/g) || [];
    assert.ok(uses.length > 0, name + ' has no actions (scan broken?)');
    for (const u of uses) {
      assert.match(u, /uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40}$/,
        name + ' action not SHA-pinned: ' + u);
    }
    assert.ok(wf.includes('persist-credentials: false'),
      name + ' checkout must not persist credentials');
  }
});

test('codeql covers js, rust and actions with minimal permissions', () => {
  for (const lang of ['javascript-typescript', 'rust', 'actions']) {
    assert.ok(codeql.includes('language: ' + lang), 'codeql missing ' + lang);
  }
  assert.ok(codeql.includes('security-events: write'),
    'codeql needs security-events write to upload results');
  assert.ok(!/contents: write/.test(codeql), 'codeql must not write contents');
});

test('dependabot covers actions, npm and cargo weekly with cooldown', () => {
  for (const eco of ['github-actions', 'npm', 'cargo']) {
    assert.ok(dependabot.includes('package-ecosystem: ' + eco),
      'dependabot missing ' + eco);
  }
  assert.equal((dependabot.match(/interval: weekly/g) || []).length, 3,
    'all ecosystems weekly');
  assert.equal((dependabot.match(/default-days: 5/g) || []).length, 3,
    'all ecosystems carry the 5-day cooldown');
});

test('CSP is strict: self-only scripts, no eval/inline, ipc-only connect', () => {
  const csp = tauriConf.app.security.csp;
  assert.equal(typeof csp, 'string', 'CSP must be a string');
  const directives = {};
  for (const part of csp.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length) directives[tokens[0]] = tokens.slice(1);
  }
  assert.deepEqual(directives['default-src'], ["'self'"]);
  assert.deepEqual(directives['script-src'], ["'self'"]);
  assert.deepEqual(directives['object-src'], ["'none'"]);
  assert.deepEqual(directives['base-uri'], ["'none'"]);
  assert.deepEqual(directives['form-action'], ["'none'"]);
  assert.ok(!csp.includes('unsafe-inline') && !csp.includes('unsafe-eval'),
    'CSP must not allow inline/eval');
  assert.ok(!/https:\/\//.test(csp), 'CSP must not allow https origins');
  for (const src of directives['connect-src'] || []) {
    assert.ok(src === 'ipc:' || src === 'http://ipc.localhost',
      'connect-src allows non-ipc origin: ' + src);
  }
});

test('capabilities stay minimal per window: exact core + command ACL per window', () => {
  // Round 8: exact core + per-window custom-command ACL grants.
  assert.deepEqual([...widgetCaps.permissions].sort(), [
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
  assert.deepEqual(widgetCaps.windows, ['main']);
  assert.deepEqual([...settingsCaps.permissions].sort(), [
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
  assert.deepEqual(settingsCaps.windows, ['settings']);
  for (const caps of [widgetCaps, settingsCaps]) {
    assert.ok(!caps.permissions.some((p) => p.includes('default')),
      'core:default must stay omitted');
  }
});

test('updater config: minisign pubkey box and https latest.json endpoint', () => {
  const updater = tauriConf.plugins.updater;
  const pkText = Buffer.from(updater.pubkey, 'base64').toString('utf8');
  const lines = pkText.trim().split(/\r?\n/);
  assert.equal(lines.length, 2, 'pubkey must decode to a 2-line minisign box');
  assert.ok(lines[0].startsWith('untrusted comment: minisign public key:'),
    'pubkey box header changed');
  const pkRaw = Buffer.from(lines[1].trim(), 'base64');
  assert.equal(pkRaw.length, 42, 'pubkey body must be Ed || key_id[8] || key[32]');
  assert.equal(pkRaw.subarray(0, 2).toString('ascii'), 'Ed');
  assert.deepEqual(updater.endpoints, [
    'https://github.com/el3ssal/meeqat/releases/latest/download/latest.json'
  ]);
  assert.equal(tauriConf.bundle.createUpdaterArtifacts, true,
    'updater artifacts must stay enabled in the shipped config');
});
