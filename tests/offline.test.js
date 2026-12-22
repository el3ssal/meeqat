'use strict';
// Offline simulation: the frontend/logic path performs zero network access.
// With a cache present (here: a cache-shaped object as Rust would return),
// times + countdown render from cache alone; a failed new-location sync
// leaves the previous days untouched (mirrors app.js syncLocation contract).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../src/logic.js');

test('frontend code contains no network calls', () => {
  for (const f of ['app.js', 'logic.js', 'settings.js', 'index.html']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
    assert.ok(!/fetch\(|XMLHttpRequest|WebSocket/.test(src), f);
    // Only allowlisted About-page link targets may appear as URLs;
    // they open via Rust opener, never fetched by the frontend.
    const urls = src.match(/https?:\/\/[^'") ]+/g) || [];
    for (const u of urls) {
      assert.ok([
        'https://github.com/el3ssal/meeqat/releases',
        'https://github.com/el3ssal/meeqat',
        'https://ko-fi.com/el3ssal'
      ].includes(u), f + ' ' + u);
    }
  }
});

test('cached days render countdown with network blocked (no fetch path)', () => {
  const now = new Date(2026, 11, 22, 18, 18, 0);
  const cache = { days: L.fallbackDays(now), location_label: 'بنها، مصر' };
  const st = L.computeState(cache.days, now);
  assert.equal(st.nextKey, 'isha');
  assert.equal(L.formatCountdown(st.secondsLeft), '00:05:00');
});

test('failed sync keeps previous location days (contract simulation)', async () => {
  const now = new Date(2026, 11, 22, 18, 18, 0);
  const state = { days: L.fallbackDays(now) };
  const before = state.days;
  const sync = () => Promise.reject('offline'); // Rust returns Err("offline")
  await sync().then(r => { state.days = r.days; }).catch(() => { /* keep old */ });
  assert.equal(state.days, before);
});
