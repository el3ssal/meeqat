'use strict';
// Round 6 widget batch (audit 2026-12-23): reminder for the
// second prayer when the gap is <15 minutes (#5), ordered /
// generation-stamped shell path with no re-save of an external
// scale and widget-originated notify (#2 + #1 widget side),
// load_state startup retry without shrinking to the default
// size (#11), plus the small UI items that live in app.js /
// logic.js. Pure helpers are exercised directly; app.js wiring
// is asserted on the source (same approach as round4/round5).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../src/logic.js');

const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
const app = src('app.js');
const slice = (from, to) => app.slice(app.indexOf(from), app.indexOf(to));

// ---------- #5 reminder: second prayer inside the window ----------
test('5) reminderDue examines every candidate, not only the next prayer', () => {
  // Audit scenario: Dhuhr 12:00, Asr 12:10 (gap < 15 minutes).
  const days = { '2026-12-22': { fajr: '05:15', sunrise: '06:48',
    dhuhr: '12:00', asr: '12:10', maghrib: '16:59', isha: '18:23' } };
  // 11:45: Dhuhr is exactly 15:00 away -> its reminder minute.
  const first = L.reminderDue(days, new Date(2026, 11, 22, 11, 45, 30));
  assert.equal(first.prayer, 'dhuhr');
  assert.equal(first.dedupeKey, '2026-12-22:dhuhr');
  // 11:55: Asr is 15:00 away while Dhuhr (5:00 away) is still
  // the next prayer. The old next-prayer-only check returned
  // null here, and after Dhuhr Asr was only 9 minutes away, so
  // its reminder never fired at all.
  const second = L.reminderDue(days, new Date(2026, 11, 22, 11, 55, 30));
  assert.equal(second.prayer, 'asr');
  assert.equal(second.dedupeKey, '2026-12-22:asr');
  assert.equal(second.secondsLeft, 870);
  // Window edges stay exact for the second prayer too:
  // (14:00, 15:00] minutes, never late with a wrong claim.
  assert.equal(L.reminderDue(days, new Date(2026, 11, 22, 11, 54, 59)), null);
  assert.equal(L.reminderDue(days, new Date(2026, 11, 22, 11, 56, 0)), null);
  // Excluding the handled candidate returns the other one when
  // two prayers share the reminder minute (equal times).
  const tied = { '2026-12-22': { fajr: '05:15', sunrise: '06:48',
    dhuhr: '12:00', asr: '12:00', maghrib: '16:59', isha: '18:23' } };
  const at = new Date(2026, 11, 22, 11, 45, 30);
  const a = L.reminderDue(tied, at);
  const b = L.reminderDue(tied, at, { exclude: { [a.dedupeKey]: true } });
  assert.ok(a && b && a.dedupeKey !== b.dedupeKey);
  assert.deepEqual([a.prayer, b.prayer].sort(), ['asr', 'dhuhr']);
  assert.equal(L.reminderDue(tied, at,
    { exclude: [a.dedupeKey, b.dedupeKey] }), null);
});

test('5) iftar reminder survives a nearer prayer before Maghrib', () => {
  // Asr 16:50, Maghrib (iftar) 17:00: at 16:45 Maghrib is in
  // the reminder window while Asr is the next prayer.
  const days = { '2026-12-22': { fajr: '05:15', sunrise: '06:48',
    dhuhr: '11:54', asr: '16:50', maghrib: '17:00', isha: '18:23' } };
  const due = L.reminderDue(days, new Date(2026, 11, 22, 16, 45, 30));
  assert.equal(due.prayer, 'maghrib');
  assert.equal(due.dedupeKey, '2026-12-22:maghrib');
  // Wiring: checkReminder loops over candidates with exclude,
  // so a filtered/suppressed first candidate cannot mask it.
  const check = slice('function checkReminder', '// ---- Adhan playback');
  assert.ok(check.includes('opts.exclude = seen;'));
  assert.ok(check.includes('L.reminderDue(effectiveDays(), now(), opts)'));
  assert.ok(check.includes("due.prayer !== 'maghrib'"));
});

// ---------- #2 shell ordering + external scale ----------
test('2) shell snapshots are generation-stamped and sequence-ordered', () => {
  // The guard pair applyShell uses: generation authoritative
  // when present, local sequence otherwise (absent generation
  // from older Rust still orders by initiation).
  const seq = L.createSequenceGuard();
  const gen = L.createGenerationGuard();
  const accept = (generation, s) => {
    if (typeof generation === 'number') {
      if (!gen.accept(generation)) return false;
      if (s !== undefined) seq.accept(s);
      return true;
    }
    return s === undefined || seq.accept(s);
  };
  const older = seq.issue();
  const newer = seq.issue();
  assert.equal(accept(10, newer), true);
  // Older snapshot delivered last: dropped whole, even though
  // its local sequence was issued before the newer one.
  assert.equal(accept(9, older), false);
  assert.equal(accept(11, seq.issue()), true);
  assert.equal(accept(11, seq.issue()), true); // same creation
  // No generation: initiation order decides.
  const s1 = seq.issue();
  const s2 = seq.issue();
  assert.equal(accept(undefined, s2), true);
  assert.equal(accept(undefined, s1), false);
  // Wiring: every shell-producing invoke issues at initiation,
  // applyShell drops stale snapshots before touching state,
  // and the shell scale carries its generation.
  const apply = slice('function applyShell', 'function todayTracking');
  assert.ok(apply.includes('shellGenerationGuard.accept(payload.generation)'));
  assert.ok(apply.includes('shellSeqGuard.accept(seq)'));
  assert.ok(apply.indexOf('shellGenerationGuard.accept')
    < apply.indexOf('state.shell = {'));
  assert.ok(apply.includes('noteScaleGeneration(payload.generation)'));
  assert.equal(app.split('var seq = shellSeqGuard.issue();').length - 1, 3);
});

test('2) external scale is never re-saved and is generation-ordered', () => {
  const applyScale = slice('function applyScale', 'function resizeToScale');
  // Non-local (arrived from Rust / startup reconcile) returns
  // before any persist is scheduled: an older snapshot's size
  // can no longer be written back over an imported one.
  assert.ok(applyScale.includes('if (!local) return;'));
  assert.ok(applyScale.indexOf('if (!local) return;')
    < applyScale.indexOf('persistSettings(gen)'));
  const ext = slice('function noteScaleGeneration', 'function persistSettings');
  assert.ok(ext.includes('generation < lastScaleGeneration'));
  assert.ok(ext.includes('lastScaleGeneration = generation;'));
  // The state-payload path notes its generation too, so scale
  // ordering holds across both paths.
  assert.ok(app.includes('noteScaleGeneration(result.generation)'));
  assert.ok(app.includes('applyExternalScale(result.scale);'));
});

test('1) widget-originated changes notify settings-changed', () => {
  // Tracking mark, autostart/tray toggle and scale save all
  // notify after success, so an open Settings window re-reads
  // instead of stomping them (Rust must broadcast to both
  // windows; the command already exists for Settings).
  assert.ok(app.includes("invoke('notify_settings_changed')"));
  const tracking = slice('function saveTracking', 'function toggleTracking');
  assert.ok(tracking.includes('notifySettingsChanged();'));
  const toggle = slice('function toggleShell', 'function closeContextMenu');
  assert.ok(toggle.includes('notifySettingsChanged();'));
  const persist = slice('function persistSettings', '// ---- Shell state');
  assert.ok(persist.includes('notifySettingsChanged();'));
});

// ---------- #11 load_state retry, no silent shrink ----------
test('11) load retry backoff is short, growing and capped', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 99].map((i) => L.retryDelayMs(i)),
    [2000, 5000, 15000, 30000, 60000, 60000, 60000]);
  assert.equal(L.retryDelayMs(undefined), 2000);
  assert.equal(L.retryDelayMs(-3), 2000);
  // Wiring: startup failure and refresh failure both schedule
  // the retry chain; success resets it.
  assert.ok(app.includes('function scheduleLoadRetry()'));
  assert.ok(app.includes('L.retryDelayMs(loadRetryAttempts++)'));
  const init = slice('function init()', 'init();');
  assert.ok(init.includes('scheduleLoadRetry();'));
  assert.ok(init.includes('noteLoadSuccess();'));
  // The frame is not resized to the default scale before the
  // saved scale is known (first paint and after a failed load).
  assert.equal(app.split('if (!invoke || scaleGuard.canPersist()) resizeWindow();')
    .length - 1, 2);
});

// ---------- small: Ok(false) suppression gate ----------
test('small) suppression gate holds Ok(false) until shell reset', () => {
  const gate = L.createSuppressionGate();
  assert.equal(gate.isSuppressed('2026-12-22:asr', 1000), false);
  gate.suppress('2026-12-22:asr'); // Ok(false): until reset
  assert.equal(gate.isSuppressed('2026-12-22:asr', 1000), true);
  assert.equal(gate.isSuppressed('2026-12-22:asr', 10 ** 12), true);
  gate.reset(); // a shell snapshot arrived: enabling re-arms
  assert.equal(gate.isSuppressed('2026-12-22:asr', 1000), false);
  // Transient failure: bounded cooldown only.
  gate.suppress('k', 1000, 5000);
  assert.equal(gate.isSuppressed('k', 5999), true);
  assert.equal(gate.isSuppressed('k', 6000), false);
  // Wiring: both send paths gate on Ok(false)/failure and
  // applyShell resets both gates. The dedupe itself is still
  // stamped only on a non-false answer (round-5 behaviour).
  assert.ok(app.includes('reminderGate.suppress(due.dedupeKey);'));
  assert.ok(app.includes('prayerNotifyGate.suppress(due.dedupeKey);'));
  assert.ok(app.includes('reminderGate.isSuppressed(due.dedupeKey)'));
  assert.ok(app.includes('prayerNotifyGate.isSuppressed(due.dedupeKey)'));
  const apply = slice('function applyShell', 'function todayTracking');
  assert.ok(apply.includes('reminderGate.reset();'));
  assert.ok(apply.includes('prayerNotifyGate.reset();'));
});

// ---------- small: wheel / scale-save failure ----------
test('small) horizontal Ctrl+wheel does not shrink; failed save retries', () => {
  assert.ok(app.includes('if (!e.ctrlKey || !e.deltaY) return;'));
  const persist = slice('function persistSettings', '// ---- Shell state');
  // Failure keeps the pending guard (no clearScaleSavePending
  // in the catch) and schedules a backoff retry of the save.
  const invokeCatch = persist.slice(persist.indexOf(".catch(function (err)"));
  assert.ok(invokeCatch.includes('L.retryDelayMs(scaleSaveAttempts++)'));
  assert.ok(!invokeCatch.slice(0, invokeCatch.indexOf('} else {'))
    .includes('clearScaleSavePending'));
  assert.ok(persist.includes("console.warn('meeqat: scale save failed, retrying'"));
});

// ---------- small: queued adhan window + retry spacing ----------
test('small) queued adhan outlives retry + long recording, still bounded', () => {
  const t0 = 1000000000000;
  // Direct item: the plain 300s window, unchanged.
  assert.equal(L.adhanItemExpired(t0, t0 + 300 * 1000), false);
  assert.equal(L.adhanItemExpired(t0, t0 + 300 * 1000 + 1), true);
  // Queued item: first adhan retries to +120s then plays the
  // ~248s Fajr recording, so the queued prayer reaches the
  // front at ~+368s — inside the queue window, not expired.
  assert.equal(L.adhanItemExpired(t0, t0 + 368 * 1000,
    L.ADHAN_QUEUE_WINDOW_SEC), false);
  // But a device that slept past the queue window still
  // refuses: no adhan from hours ago on wake.
  assert.equal(L.adhanItemExpired(t0, t0 + 901 * 1000,
    L.ADHAN_QUEUE_WINDOW_SEC), true);
  assert.equal(L.ADHAN_QUEUE_WINDOW_SEC, 900);
  // Retry spacing from the last attempt lands on the historic
  // offsets for a direct item (15 / 45 / 120) and stays real
  // spacing for a queued item attempted minutes late.
  assert.deepEqual([0, 1, 2].map((i) => L.adhanRetryDelayMs(i)),
    [15000, 30000, 75000]);
  assert.equal(L.adhanRetryDelayMs(3), null);
  let at = 0;
  const offsets = [0, 1, 2].map((i) => (at += L.adhanRetryDelayMs(i) / 1000));
  assert.deepEqual(offsets, L.ADHAN_RETRY_OFFSETS_SEC);
  // Wiring: queueing stamps the longer window, terminal drops
  // are logged with their dedupe key, never silent.
  assert.ok(app.includes('item.windowSec = L.ADHAN_QUEUE_WINDOW_SEC;'));
  assert.ok(app.includes("dropAdhan(next, 'expired in queue')"));
  assert.ok(app.includes("dropAdhan(pending, 'retries exhausted')"));
  assert.ok(app.includes("console.warn('meeqat: adhan dropped'"));
});

// ---------- small: hijri clamp + tracking array defence ----------
test('small) widget hijri_adjust mirror agrees, refuses tracking array', () => {
  // Agreed mirror (coordinator, round 6): exactly ±1 stays,
  // anything else is 0 — settings.js normalizeSettings, Rust
  // cache.rs parse_settings/clean, and the widget all agree;
  // the widget takes normalizeSettings' value with no raw
  // clamp of its own.
  const apply = slice('function applyShell', 'function todayTracking');
  assert.ok(apply.includes('var hijriAdjust = n.hijri_adjust;'));
  assert.ok(!apply.includes('Math.max(-1, Math.min(1, payload.hijri_adjust))'));
  assert.ok(apply.includes('tracking: Array.isArray(n.tracking) ? {} : n.tracking'));
  // An explicit empty timezone in a shell payload resolves to
  // the device zone, exactly as the state-payload path does,
  // so the tracking day cannot differ between paths.
  assert.ok(apply.includes("payload.timezone === ''"));
});
