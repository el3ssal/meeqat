'use strict';
// Version-sync guard: the app version is duplicated by hand in
// Cargo.toml, tauri.conf.json and package.json, and the lockfiles
// (package-lock.json, Cargo.lock) carry their own copies. If any
// drift, the signed updater can loop ("update available" forever)
// or never offer an update. Round-5 audit (test coverage): the
// lockfiles are checked too, not just the three manifests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

function cargoVersion() {
  const toml = fs.readFileSync(path.join(root, 'src-tauri', 'Cargo.toml'), 'utf8');
  const pkg = toml.match(/\[package\][\s\S]*?\nversion\s*=\s*"([^"]+)"/);
  assert.ok(pkg, 'Cargo.toml [package] version not found');
  return pkg[1];
}

function cargoLockVersion() {
  const lock = fs.readFileSync(path.join(root, 'src-tauri', 'Cargo.lock'), 'utf8');
  // Each [[package]] block: name then version. Exactly one meeqat.
  const blocks = lock.split(/\[\[package\]\]/).slice(1);
  const versions = [];
  for (const block of blocks) {
    const name = block.match(/^\s*name\s*=\s*"([^"]+)"/m);
    if (name && name[1] === 'meeqat') {
      const version = block.match(/^\s*version\s*=\s*"([^"]+)"/m);
      assert.ok(version, 'Cargo.lock meeqat package has no version');
      versions.push(version[1]);
    }
  }
  assert.equal(versions.length, 1,
    'Cargo.lock must contain exactly one meeqat package, found ' + versions.length);
  return versions[0];
}

test('version is identical in Cargo.toml, tauri.conf.json and package.json', () => {
  const cargo = cargoVersion();
  const tauri = JSON.parse(
    fs.readFileSync(path.join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')
  ).version;
  const npm = JSON.parse(
    fs.readFileSync(path.join(root, 'package.json'), 'utf8')
  ).version;
  assert.match(cargo, /^\d+\.\d+\.\d+$/, 'Cargo.toml version is not x.y.z: ' + cargo);
  assert.equal(tauri, cargo, 'tauri.conf.json version != Cargo.toml version');
  assert.equal(npm, cargo, 'package.json version != Cargo.toml version');
});

test('version is identical in package-lock.json and Cargo.lock', () => {
  const cargo = cargoVersion();
  const lock = JSON.parse(
    fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')
  );
  assert.equal(lock.version, cargo,
    'package-lock.json top-level version != Cargo.toml version');
  assert.ok(lock.packages && lock.packages[''],
    'package-lock.json has no root packages[""] entry');
  assert.equal(lock.packages[''].version, cargo,
    'package-lock.json packages[""].version != Cargo.toml version');
  assert.equal(lock.packages[''].name,
    JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name,
    'package-lock.json root name != package.json name');
  assert.equal(cargoLockVersion(), cargo,
    'Cargo.lock meeqat version != Cargo.toml version');
});
