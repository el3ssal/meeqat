'use strict';
// Round-11 audit, CI/contracts batch — the eight gate gaps
// (AUDIT-2026-12-23-round11-code.md, CI/contracts 1-8):
// future changes that would have passed every existing gate
// green and silent. Each gate below pins the reviewed
// surface exactly and carries synthetic mutations proving
// it catches the change it exists for. Nothing here edits
// the workflows/config; a legitimate change updates the
// pinned list in the same change, after review.
//
// 1. Platform Tauri configs (tauri.windows.conf.json &
//    kin, merged by tauri-utils), nested/TOML capability
//    files (collected via ./capabilities/**/*), and any
//    other TOML under src-tauri were outside every gate.
// 2. Workflow-disabling equivalents were unpinned: the
//    needs chain (deleting `needs: check` from build =
//    draft release despite red tests), the check job's
//    run commands, trigger filters, job/top-level keys,
//    and the check/build matrices.
// 3. No inventory of the test files themselves: renaming
//    a test file passed green with a smaller suite.
// 4. bundle + its sub-objects and plugins.updater's
//    sub-surface were unpinned (installerHooks /
//    externalBin / resources would pass silently).
// 5. Nested .gitignore files and the key patterns
//    (*.key/*.pem/.env*) were not required by any gate.
// 6. Inline <script>/<style>, style= and on*= in the
//    HTML were outside the scan (CSP blocks execution;
//    this is the review gate).
// 7. The two backup fallback messages (export + import)
//    must not mislead about direction: an export failure
//    must not say "invalid backup file", in any of the
//    six languages. The settings batch owns the texts;
//    this gate accepts either split keys or one neutral
//    key. (Landed same round: exportFailed/importFailed
//    split keys; backupFailed remains only for the
//    parse-backup invalid-file line, where it is true.)
// 8. dependabot surface beyond ecosystems/cadence was
//    unpinned (ignore: * would stop updates silently).
//
// Parsing uses the same strict YAML-subset parser as
// round6/round10-ci.test.js, copied verbatim below (test
// files do not export helpers; keep the copies in sync).
// It fails closed on spellings outside the subset.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// ------------------------------------------------------------------
// Strict YAML-subset parser (verbatim copy from round10-ci.test.js;
// keep in sync — see header)
// ------------------------------------------------------------------

function stripComment(content) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < content.length; i++) {
    const c = content[i];
    if (inSingle) {
      if (c === "'") {
        if (content[i + 1] === "'") i++;
        else inSingle = false;
      }
    } else if (inDouble) {
      if (c === '\\') i++;
      else if (c === '"') inDouble = false;
    } else if (c === "'") inSingle = true;
    else if (c === '"') inDouble = true;
    else if (c === '#' && (i === 0 || content[i - 1] === ' ')) {
      return content.slice(0, i).replace(/\s+$/, '');
    }
  }
  if (inSingle || inDouble) throw new Error('unterminated quote: ' + content);
  return content.replace(/\s+$/, '');
}

function parseYaml(text, label) {
  let pos = 0; // index into raw lines

  function fail(msg, lineNo) {
    throw new Error(label + ':' + (lineNo || pos + 1) + ' ' + msg);
  }

  // Round-25 متوسط 2: YAML counts NEL (U+0085), LS
  // (U+2028), PS (U+2029) and a lone CR as line breaks
  // that end a comment, but the split below knows only
  // LF/CRLF and stripComment swallows the rest of its
  // "line" — so a comment carrying one of those breaks
  // hid a live key (continue-on-error: true, if: false)
  // from every gate reading this parse, while a
  // spec-conforming YAML parser saw the key. FF/VT
  // passed the gates the same way (PyYAML rejects them,
  // but this subset must not wave through what it does
  // not reproduce). Reject all of them, and any CR not
  // followed by LF, anywhere in the text before
  // parsing — the same fail-closed rule as folded
  // block scalars. Plain LF and CRLF stay green.
  // Round-27 rider: the same rule covers every other
  // control character. YAML 1.2 printable is #x9, #xA,
  // #xD, #x20-#x7E, #x85, #xA0-#xD7FF, #xE000-#xFFFD,
  // #x10000-#x10FFFF, and PyYAML rejects U+0001,
  // U+001C, DEL U+007F and U+009F in a comment as
  // "unacceptable character" — yet they passed this
  // parser silently, so a document GitHub refuses
  // whole read as clean here. Reject before parsing
  // all C0 except tab/LF/CR-before-LF, all C1
  // (U+0080-U+009F, NEL included — stricter than the
  // spec, per round 25) and DEL U+007F, anywhere.
  // Tab inside a comment/scalar and CRLF stay green.
  // Round-28 rider: the two noncharacters U+FFFE and
  // U+FFFF sit just past printable #xE000-#xFFFD and
  // PyYAML rejects each in a comment as "unacceptable
  // character #xfffe: special characters are not
  // allowed" — yet they passed this parser silently,
  // so a document the real parser refuses whole read
  // as clean here. Reject them before parsing too,
  // anywhere. Sound CRLF and tab in a comment/scalar
  // stay green.
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text) ||
      /[\u007F-\u009F\u2028\u2029\ufffe\uffff]/.test(text) ||
      /\r(?!\n)/.test(text)) {
    fail('non-LF/CRLF line-break or control character ' +
      '(NEL/LS/PS/FF/VT, lone CR, other C0/C1/DEL or ' +
      'noncharacter U+FFFE/U+FFFF) ' +
      'is outside the supported subset — it can end a ' +
      'YAML comment and hide a live key from this parser', 1);
  }
  const raw = text.split(/\r?\n/);

  // Next logical (non-blank, non-comment) line without consuming it.
  function peek() {
    for (let i = pos; i < raw.length; i++) {
      const line = raw[i];
      if (/^\s*$/.test(line)) continue;
      const indentMatch = line.match(/^[ ]*/)[0];
      if (line[indentMatch.length] === '\t') fail('tab indentation is not allowed', i + 1);
      const content = stripComment(line.slice(indentMatch.length));
      if (content === '') continue;
      return { indent: indentMatch.length, content, lineNo: i + 1, index: i };
    }
    return null;
  }

  function consume(entry) {
    pos = entry.index + 1;
  }

  const KEY_RE = /^([A-Za-z0-9_.-]+):(?:[ ]+(.*))?$/;
  function splitKey(content) {
    const m = content.match(KEY_RE);
    if (!m) return null;
    return { key: m[1], value: m[2] === undefined ? '' : m[2] };
  }

  function parseScalar(s, lineNo) {
    s = s.trim();
    if (s === '') fail('empty scalar', lineNo);
    if (/^[*&!%@`]/.test(s)) fail('anchors/aliases/tags are outside the supported subset: ' + s, lineNo);
    if (s.startsWith('[')) {
      if (!s.endsWith(']')) fail('unterminated flow sequence: ' + s, lineNo);
      const inner = s.slice(1, -1).trim();
      if (inner === '') return [];
      return splitFlow(inner, lineNo).map((part) => parseScalar(part, lineNo));
    }
    if (s.startsWith('{')) {
      if (!s.endsWith('}')) fail('unterminated flow mapping: ' + s, lineNo);
      const inner = s.slice(1, -1).trim();
      const obj = {};
      if (inner === '') return obj;
      for (const part of splitFlow(inner, lineNo)) {
        const kv = splitKey(part.trim());
        if (!kv || kv.value === '') fail('bad flow mapping entry: ' + part, lineNo);
        if (kv.key in obj) fail('duplicate key: ' + kv.key, lineNo);
        obj[kv.key] = parseScalar(kv.value, lineNo);
      }
      return obj;
    }
    if (s.startsWith("'")) {
      if (s.length < 2 || !s.endsWith("'")) fail('unterminated single-quoted scalar: ' + s, lineNo);
      return s.slice(1, -1).replace(/''/g, "'");
    }
    if (s.startsWith('"')) {
      try {
        return JSON.parse(s);
      } catch {
        fail('bad double-quoted scalar: ' + s, lineNo);
      }
    }
    if (s === 'true') return true;
    if (s === 'false') return false;
    if (s === 'null' || s === '~') return null;
    if (/^-?\d+$/.test(s)) return Number(s);
    if (/^-?\d+\.\d+$/.test(s)) return Number(s);
    return s;
  }

  function splitFlow(inner, lineNo) {
    const parts = [];
    let depth = 0;
    let inSingle = false;
    let inDouble = false;
    let start = 0;
    for (let i = 0; i < inner.length; i++) {
      const c = inner[i];
      if (inSingle) { if (c === "'") inSingle = false; }
      else if (inDouble) { if (c === '\\') i++; else if (c === '"') inDouble = false; }
      else if (c === "'") inSingle = true;
      else if (c === '"') inDouble = true;
      else if (c === '[' || c === '{') depth++;
      else if (c === ']' || c === '}') depth--;
      else if (c === ',' && depth === 0) {
        parts.push(inner.slice(start, i));
        start = i + 1;
      }
    }
    if (inSingle || inDouble || depth !== 0) fail('unbalanced flow value: ' + inner, lineNo);
    parts.push(inner.slice(start));
    return parts;
  }

  // Block scalar (|, |- only): raw lines indented deeper than the
  // owning key. Content is taken verbatim (comments and # included).
  // Folded scalars (>, >-, >+) are rejected fail-closed (round 16):
  // real YAML folding turns blank lines into newlines and keeps
  // deeper-indented lines unfolded, which this subset parser does
  // not reproduce — a folded run: could read as the pinned text
  // here while GitHub executes different lines. No workflow uses
  // folding; a legitimate need implements true folding first.
  // Round-20 بسيط: keep-trailing |+ is rejected the same way —
  // real YAML keeps every trailing blank line while this parser
  // read |+ as | (one newline), so an upload path: could reach
  // upload-artifact with text the pin never saw. Equivalent
  // numeric spellings (014, 30.0, 05) carry no meaning
  // difference at GitHub/Dependabot and stay accepted.
  function parseBlockScalar(style, keyIndent, lineNo) {
    if (style.startsWith('>')) {
      fail('folded block scalars are outside the supported subset: ' + style, lineNo);
    }
    if (style === '|+') {
      fail('keep-trailing block scalars (|+) are outside the supported subset: ' + style, lineNo);
    }
    let blockIndent = null;
    const lines = [];
    while (pos < raw.length) {
      const line = raw[pos];
      if (/^\s*$/.test(line)) {
        // Blank line: belongs to the block only if a deeper line follows.
        let j = pos + 1;
        while (j < raw.length && /^\s*$/.test(raw[j])) j++;
        if (j >= raw.length) { pos = j; break; }
        const nextIndent = raw[j].match(/^[ ]*/)[0].length;
        if (blockIndent === null || nextIndent < blockIndent) break;
        lines.push('');
        pos++;
        continue;
      }
      const indent = line.match(/^[ ]*/)[0].length;
      if (blockIndent === null) {
        if (indent <= keyIndent) fail('block scalar content must be indented deeper than its key', lineNo);
        blockIndent = indent;
      }
      if (indent < blockIndent) break;
      lines.push(line.slice(blockIndent));
      pos++;
    }
    if (blockIndent === null) fail('empty block scalar', lineNo);
    let body = lines.join('\n');
    if (!style.endsWith('-')) body += '\n';
    return body;
  }

  function parseNode(minIndent) {
    const entry = peek();
    if (!entry || entry.indent < minIndent) return null;
    if (entry.content === '-' || entry.content.startsWith('- ')) {
      return parseSeq(entry.indent);
    }
    if (splitKey(entry.content)) return parseMap(entry.indent, null);
    consume(entry);
    return parseScalar(entry.content, entry.lineNo);
  }

  // firstEntry: {content, lineNo} already consumed from a "- key: v"
  // sequence item; the map's virtual indent is seqIndent + 2.
  function parseMap(indent, firstEntry) {
    const obj = {};
    let pending = firstEntry;
    for (;;) {
      let entry;
      if (pending) {
        entry = { indent, content: pending.content, lineNo: pending.lineNo };
        pending = null;
      } else {
        const next = peek();
        if (!next || next.indent < indent) break;
        if (next.indent > indent) {
          fail('inconsistent indentation (expected ' + indent + ' spaces)', next.lineNo);
        }
        if (next.content === '-' || next.content.startsWith('- ')) break;
        entry = next;
        consume(entry);
      }
      const kv = splitKey(entry.content);
      if (!kv) fail('expected "key: value", got: ' + entry.content, entry.lineNo);
      if (kv.key in obj) fail('duplicate key: ' + kv.key, entry.lineNo);
      if (kv.value === '') {
        const next = peek();
        if (next && next.indent > indent) {
          obj[kv.key] = parseNode(indent + 1);
        } else if (next && next.indent === indent &&
                   (next.content === '-' || next.content.startsWith('- '))) {
          obj[kv.key] = parseSeq(indent);
        } else {
          obj[kv.key] = null;
        }
      } else if (/^[|>][+-]?$/.test(kv.value)) {
        obj[kv.key] = parseBlockScalar(kv.value, indent, entry.lineNo);
      } else {
        obj[kv.key] = parseScalar(kv.value, entry.lineNo);
      }
    }
    return obj;
  }

  function parseSeq(indent) {
    const items = [];
    for (;;) {
      const entry = peek();
      if (!entry || entry.indent !== indent) {
        if (entry && entry.indent > indent) {
          fail('inconsistent indentation in sequence', entry.lineNo);
        }
        break;
      }
      if (!(entry.content === '-' || entry.content.startsWith('- '))) break;
      consume(entry);
      const rest = entry.content === '-' ? '' : entry.content.slice(2);
      if (rest === '') {
        items.push(parseNode(indent + 1));
      } else if (splitKey(rest)) {
        items.push(parseMap(indent + 2, { content: rest, lineNo: entry.lineNo }));
      } else if (rest === '-' || rest.startsWith('- ')) {
        fail('nested inline sequences are outside the supported subset', entry.lineNo);
      } else {
        items.push(parseScalar(rest, entry.lineNo));
      }
    }
    return items;
  }

  const result = parseNode(0);
  const leftover = peek();
  if (leftover) fail('trailing content after document: ' + leftover.content, leftover.lineNo);
  return result;
}

const buildWf = parseYaml(read('.github/workflows/build.yml'), 'build.yml');
const codeqlWf = parseYaml(read('.github/workflows/codeql.yml'), 'codeql.yml');
const dependabot = parseYaml(read('.github/dependabot.yml'), 'dependabot.yml');
const tauriConf = JSON.parse(read('src-tauri/tauri.conf.json'));

// Recursive relative file list (posix separators), skipping
// the named top-level-relative directories. Directories
// themselves are reported with a trailing '/' so a nested
// directory where only files are reviewed is visible.
// Round-14 متوسط CI 7: Dirent types come from lstat, so a
// symlink is marked as itself and never followed —
// src-tauri/permissions as a symlink to a planted tree
// used to read as one plain file entry (no trailing
// slash) and slip every prefix check, while tauri-build
// followed it. Only .git/node_modules may be symlinks;
// a symlinked skip path (target/gen/autogenerated) is
// flagged, not skipped.
const SYMLINK_OK = new Set(['.git', 'node_modules']);
function walkRel(relDir, skipSet, base) {
  const out = [];
  const baseDir = base || root;
  const abs = path.join(baseDir, relDir);
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = relDir === '.' ? entry.name : relDir + '/' + entry.name;
    if (entry.isSymbolicLink()) {
      if (!SYMLINK_OK.has(rel)) out.push(rel + ' [symlink]');
      continue;
    }
    if (skipSet && skipSet.has(rel)) continue;
    if (entry.isDirectory()) {
      out.push(rel + '/');
      out.push(...walkRel(rel, skipSet, baseDir));
    } else {
      out.push(rel);
    }
  }
  return out.sort();
}

function exactListProblems(label, actual, expected) {
  const a = [...actual].sort();
  const e = [...expected].sort();
  if (JSON.stringify(a) === JSON.stringify(e)) return [];
  return [label + ' must be exactly [' + e.join(', ') +
    '], found [' + a.join(', ') + '] — review the change ' +
    'in this gate before it lands'];
}

function exactKeys(obj, label, expectedSorted, problems) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    problems.push(label + ' is missing or not an object');
    return;
  }
  const actual = Object.keys(obj).sort();
  if (JSON.stringify(actual) !== JSON.stringify(expectedSorted)) {
    problems.push(label + ' keys must be exactly [' +
      expectedSorted.join(', ') + '], found [' +
      actual.join(', ') + '] — a new key here widens the ' +
      'surface; review it in this gate first');
  }
}

// ------------------------------------------------------------------
// Item 1: platform Tauri configs, nested/TOML capabilities, TOML
// ------------------------------------------------------------------

// tauri-utils merges tauri.<platform>.conf.json (and the
// .toml spellings) over tauri.conf.json per platform, and
// tauri-build collects capabilities via ./capabilities/**/*
// (JSON and TOML, nested included) — confirmed from the
// local tauri-utils source in the round-11 audit. Every
// earlier gate read only tauri.conf.json and the two flat
// capability JSON files, so a platform config widening
// CSP/ACL/bundle, or a nested capability granting a window
// more permissions, passed green. Pin the inventories:
// any new file of these kinds fails until reviewed here.
// src-tauri/gen (generated schemas) and target/ are build
// output; permissions/autogenerated is gitignored build
// output (round 9) — a hand-written permissions/*.toml
// outside autogenerated/ IS ACL surface and must fail.
const SRC_TAURI_SKIP = new Set([
  'src-tauri/target', 'src-tauri/gen',
  'src-tauri/permissions/autogenerated'
]);

function tauriSurfaceProblems(files) {
  const problems = [];
  // Round-14 متوسط CI 7: any symlink in the tree, and
  // the ACL directories present as bare file entries
  // (the old walker's view of a symlinked directory).
  for (const file of files) {
    const lower = file.toLowerCase();
    if (file.endsWith(' [symlink]') ||
        lower === 'src-tauri/permissions' ||
        lower === 'src-tauri/capabilities') {
      problems.push(file + ' is a symlink (or a file ' +
        'where a reviewed directory belongs) — ' +
        'tauri-build follows permissions/capabilities ' +
        'links into unreviewed ACL surface');
    }
  }
  const confLike = files.filter((f) =>
    /(^|\/)(tauri(\.[^/]+)?\.(conf\.)?(json|toml)|Tauri\.toml)$/i
      .test(f));
  problems.push(...exactListProblems(
    'Tauri config files under src-tauri', confLike,
    ['src-tauri/tauri.conf.json']));
  const toml = files.filter((f) => /\.toml$/i.test(f));
  problems.push(...exactListProblems(
    'TOML files under src-tauri (outside target/gen/' +
    'autogenerated)', toml, ['src-tauri/Cargo.toml']));
  const caps = files.filter((f) =>
    f.toLowerCase().startsWith('src-tauri/capabilities/'));
  problems.push(...exactListProblems(
    'capabilities tree (tauri-build collects ' +
    './capabilities/**/*)', caps, [
      'src-tauri/capabilities/settings.json',
      'src-tauri/capabilities/widget.json'
    ]));
  // Round-13 متوسط CI 5: permissions/** in BOTH dialects.
  // The TOML inventory above caught a hand-written
  // permissions/*.toml, but tauri-build collects
  // ./permissions/**/* as json+toml and inserts by
  // identifier overwriting earlier definitions — a
  // permissions/evil.json redefining allow-load-state
  // widened the widget ACL green. Outside the gitignored
  // autogenerated/ output (skipped by the walker; a
  // case-variant Autogenerated/ is NOT skipped and lands
  // here) the tree must be empty. Directory case variants
  // count: on a case-insensitive runner Permissions/ is
  // the same tree.
  const perms = files.filter((f) =>
    f.toLowerCase().startsWith('src-tauri/permissions/'));
  problems.push(...exactListProblems(
    'permissions tree outside autogenerated ' +
    '(tauri-build collects ./permissions/**/*, json+toml)',
    perms, []));
  // Any other JSON at the src-tauri top level is config
  // surface no gate reads (e.g. a second config dialect).
  const topJson = files.filter((f) =>
    /^src-tauri\/[^/]+\.json$/i.test(f));
  problems.push(...exactListProblems(
    'top-level JSON under src-tauri', topJson,
    ['src-tauri/tauri.conf.json']));
  return problems;
}

test('no platform Tauri config / nested capability / stray TOML (round 11)', () => {
  const files = walkRel('src-tauri', SRC_TAURI_SKIP)
    .filter((f) => !f.endsWith('/'));
  assert.deepEqual(tauriSurfaceProblems(files), [],
    'src-tauri config surface drifted from the reviewed set');
});

test('capability files: exact key surface per window (round 11)', () => {
  // A `platforms` restriction, a `remote` URL grant, or a
  // widened `windows` list inside an existing capability
  // file is the same silent widening as a new file.
  for (const [file, identifier, windows] of [
    ['src-tauri/capabilities/settings.json', 'settings', ['settings']],
    ['src-tauri/capabilities/widget.json', 'widget', ['main']]
  ]) {
    const cap = JSON.parse(read(file));
    const problems = [];
    exactKeys(cap, file,
      ['$schema', 'description', 'identifier', 'permissions',
        'windows'], problems);
    assert.deepEqual(problems, [], file + ' key surface drifted');
    assert.equal(cap.identifier, identifier, file + ' identifier');
    assert.deepEqual(cap.windows, windows,
      file + ' must apply to exactly its own window');
  }
});

test('Tauri surface gate catches new config kinds (synthetic)', () => {
  const clean = [
    'src-tauri/tauri.conf.json', 'src-tauri/Cargo.toml',
    'src-tauri/capabilities/settings.json',
    'src-tauri/capabilities/widget.json',
    'src-tauri/src/lib.rs', 'src-tauri/icons/icon.png'
  ];
  assert.deepEqual(tauriSurfaceProblems(clean), [],
    'unmutated inventory must pass');
  for (const extra of [
    'src-tauri/tauri.windows.conf.json',
    'src-tauri/tauri.macos.conf.json',
    'src-tauri/tauri.linux.conf.toml',
    'src-tauri/Tauri.toml',
    'src-tauri/capabilities/extra.json',
    'src-tauri/capabilities/nested/deep.json',
    'src-tauri/capabilities/widget.toml',
    'src-tauri/permissions/allow-everything.toml',
    // Round-13 متوسط CI 5: the JSON dialect and case
    // variants of the ACL trees.
    'src-tauri/permissions/evil.json',
    'src-tauri/permissions/nested/deep.json',
    'src-tauri/permissions/allow-load-state.json',
    'src-tauri/Permissions/evil.json',
    'src-tauri/permissions/Autogenerated/evil.json',
    'src-tauri/Capabilities/widget.json',
    'src-tauri/evil.TOML',
    'src-tauri/.cargo/config.toml',
    'src-tauri/tauri.conf.json.bak.json',
    // Round-14 متوسط CI 7: symlinked ACL trees.
    'src-tauri/permissions [symlink]',
    'src-tauri/capabilities [symlink]',
    'src-tauri/permissions',
    'src-tauri/capabilities',
    'src-tauri/src/lib.rs [symlink]'
  ]) {
    assert.ok(tauriSurfaceProblems([...clean, extra]).length > 0,
      'new config file must fail: ' + extra);
  }
  for (const missing of clean.slice(0, 4)) {
    assert.ok(
      tauriSurfaceProblems(clean.filter((f) => f !== missing))
        .length > 0,
      'removing a reviewed config file must fail: ' + missing);
  }
});

test('walker marks symlinks via lstat, never follows (round 14)', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meeqat-r11-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'src-tauri', 'capabilities'),
    { recursive: true });
  fs.mkdirSync(path.join(dir, 'planted'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'planted', 'evil.json'), '{}');
  fs.writeFileSync(path.join(dir, 'src-tauri', 'tauri.conf.json'),
    '{}');
  fs.writeFileSync(path.join(dir, 'src-tauri', 'Cargo.toml'), '');
  fs.writeFileSync(path.join(dir,
    'src-tauri', 'capabilities', 'widget.json'), '{}');
  fs.writeFileSync(path.join(dir,
    'src-tauri', 'capabilities', 'settings.json'), '{}');
  try {
    fs.symlinkSync(path.join(dir, 'planted'),
      path.join(dir, 'src-tauri', 'permissions'), 'dir');
  } catch (err) {
    if (process.env.CI) throw err;
    assert.equal(process.platform, 'win32',
      'symlink creation failed unexpectedly: ' + err.message);
    return;
  }
  const files = walkRel('src-tauri', SRC_TAURI_SKIP, dir)
    .filter((f) => !f.endsWith('/'));
  assert.ok(files.includes('src-tauri/permissions [symlink]'),
    'symlinked permissions must be marked, got: ' + files);
  assert.ok(!files.some((f) =>
    f.startsWith('src-tauri/permissions/')),
    'walker must not descend into the linked tree: ' + files);
  assert.ok(tauriSurfaceProblems(files).length > 0,
    'symlinked permissions tree must fail the surface gate');
});

// ------------------------------------------------------------------
// Item 2: workflow-disabling equivalents are pinned
// ------------------------------------------------------------------

// Round 10 pinned if/continue-on-error and the workflow
// file list. Still unpinned equivalents: deleting
// `needs: check` from build (draft release despite red
// tests), reordering/skipping sign, editing a check step's
// run command into a no-op, adding trigger path/branch
// filters that quietly stop CI on the changes that matter,
// dropping a platform from a matrix (cfg(windows) code
// untested), or a top-level/job-level key such as
// `defaults:` / reusable-workflow `uses:` replacing steps.
function workflowShapeProblems(build, codeql) {
  const problems = [];
  const shape = (label, wf, jobs, triggers) => {
    exactKeys(wf, label,
      ['concurrency', 'jobs', 'name', 'on', 'permissions'],
      problems);
    if (JSON.stringify(wf && wf.on) !== JSON.stringify(triggers)) {
      problems.push(label + ' triggers must be exactly ' +
        JSON.stringify(triggers) + ', found ' +
        JSON.stringify(wf && wf.on) + ' — a paths/branches/' +
        'types filter can silently stop CI where it matters');
    }
    const actualJobs = wf && wf.jobs && typeof wf.jobs === 'object'
      ? Object.keys(wf.jobs).sort() : [];
    if (JSON.stringify(actualJobs) !==
        JSON.stringify(Object.keys(jobs).sort())) {
      problems.push(label + ' jobs must be exactly [' +
        Object.keys(jobs).sort().join(', ') + '], found [' +
        actualJobs.join(', ') + ']');
      return;
    }
    for (const [jobName, spec] of Object.entries(jobs)) {
      const job = wf.jobs[jobName];
      exactKeys(job, label + ' jobs.' + jobName,
        [...spec.keys].sort(), problems);
      const needs = job.needs === undefined ? null
        : Array.isArray(job.needs) ? job.needs : [job.needs];
      const wantNeeds = spec.needs === null ? null : [spec.needs];
      if (JSON.stringify(needs) !== JSON.stringify(wantNeeds)) {
        problems.push(label + ' jobs.' + jobName + ' needs must ' +
          'be exactly ' + JSON.stringify(spec.needs) + ', found ' +
          JSON.stringify(job.needs) + ' — the needs chain is ' +
          'what keeps a red check from reaching a draft');
      }
      if (job['runs-on'] !== spec.runsOn) {
        problems.push(label + ' jobs.' + jobName + ' runs-on ' +
          'must be ' + JSON.stringify(spec.runsOn) + ', found ' +
          JSON.stringify(job['runs-on']));
      }
    }
  };
  shape('build.yml', build, {
    check: {
      keys: ['name', 'runs-on', 'steps', 'strategy',
        'timeout-minutes'],
      needs: null, runsOn: '${{ matrix.platform }}'
    },
    build: {
      keys: ['if', 'name', 'needs', 'runs-on', 'steps',
        'strategy', 'timeout-minutes'],
      needs: 'check', runsOn: '${{ matrix.platform }}'
    },
    sign: {
      keys: ['if', 'name', 'needs', 'permissions', 'runs-on',
        'steps', 'timeout-minutes'],
      needs: 'build', runsOn: 'ubuntu-latest'
    },
    publish: {
      keys: ['if', 'name', 'needs', 'permissions', 'runs-on',
        'steps', 'timeout-minutes'],
      needs: 'sign', runsOn: 'ubuntu-latest'
    }
  }, {
    push: { branches: ['main'], tags: ['v*'] },
    pull_request: null,
    workflow_dispatch: null
  });
  shape('codeql.yml', codeql, {
    analyze: {
      keys: ['name', 'permissions', 'runs-on', 'steps',
        'strategy', 'timeout-minutes'],
      needs: null, runsOn: 'ubuntu-latest'
    }
  }, {
    push: { branches: ['main'] },
    pull_request: { branches: ['main'] },
    schedule: [{ cron: '27 4 * * 1' }],
    workflow_dispatch: null
  });
  // Round-14 بسيط CI: concurrency as parsed objects, not
  // substrings (round7-ci) — moving the expressions into
  // comments and setting group: build +
  // cancel-in-progress: true used to pass while a PR push
  // could cancel a running tag release. Workflow and job
  // display names are pinned too (required-check names
  // hang off them; a rename silently un-requires a check).
  // Per-platform build gate (Ahmed, 23 Dec 2026): build
  // runs despite a failed/cancelled sibling check leg, and
  // each leg requires its own platform's pass marker, so a
  // macOS capacity cancellation cannot skip Windows/Linux
  // builds, while a red own-platform check still stops its
  // build (and, via sign needing the whole build matrix, an
  // incomplete release).
  if (!build || !build.jobs || !build.jobs.build ||
      build.jobs.build.if !== '${{ !cancelled() }}') {
    problems.push('build.yml jobs.build if must be exactly ' +
      '"${{ !cancelled() }}" (per-platform gate), found ' +
      JSON.stringify(build && build.jobs && build.jobs.build &&
        build.jobs.build.if));
  }
  const markerUp = build && build.jobs && build.jobs.check &&
    Array.isArray(build.jobs.check.steps) &&
    build.jobs.check.steps[build.jobs.check.steps.length - 1];
  if (!markerUp || markerUp.name !== 'Upload check pass marker' ||
      !markerUp.with ||
      markerUp.with.name !==
        'check-passed-${{ matrix.platform }}' ||
      markerUp.with['retention-days'] !== 14 ||
      markerUp.with.overwrite !== true) {
    problems.push('check job must end by uploading the ' +
      'per-platform check-passed marker (retention 14, ' +
      'overwrite true: a re-run must not die on the ' +
      'immutable artifact, and the marker must outlive ' +
      'a delayed build leg)');
  }
  const markerDown = build && build.jobs && build.jobs.build &&
    Array.isArray(build.jobs.build.steps) &&
    build.jobs.build.steps[0];
  if (!markerDown ||
      markerDown.name !==
        'Download check pass marker (own platform gate)' ||
      !markerDown.with ||
      markerDown.with.name !==
        'check-passed-${{ matrix.platform }}' ||
      markerDown['continue-on-error'] !== undefined) {
    problems.push('build job must start by downloading its ' +
      'own platform check-passed marker without ' +
      'continue-on-error');
  }
  const wantConcurrency = {
    'build.yml': {
      group: "${{ github.event_name == 'workflow_dispatch' && format('build-dispatch-{0}', github.run_id) || startsWith(github.ref, 'refs/tags/') && format('release-{0}', github.ref) || format('build-{0}', github.ref) }}",
      'cancel-in-progress': "${{ !startsWith(github.ref, 'refs/tags/') && github.event_name != 'workflow_dispatch' }}"
    },
    'codeql.yml': {
      group: "${{ (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch') && format('codeql-protected-{0}-{1}', github.event_name, github.run_id) || format('codeql-{0}', github.ref) }}",
      'cancel-in-progress': "${{ github.event_name == 'pull_request' || github.event_name == 'push' }}"
    }
  };
  for (const [label, wf] of [['build.yml', build],
      ['codeql.yml', codeql]]) {
    if (JSON.stringify(wf && wf.concurrency) !==
        JSON.stringify(wantConcurrency[label])) {
      problems.push(label + ' concurrency must be exactly ' +
        JSON.stringify(wantConcurrency[label]) + ', found ' +
        JSON.stringify(wf && wf.concurrency) + ' — a ' +
        'flattened group/cancel lets push/PR runs cancel ' +
        'tag, dispatch or scheduled runs');
    }
  }
  if (!build || build.name !== 'Build') {
    problems.push('build.yml name must be exactly "Build", ' +
      'found ' + JSON.stringify(build && build.name));
  }
  if (!codeql || codeql.name !== 'CodeQL') {
    problems.push('codeql.yml name must be exactly ' +
      '"CodeQL", found ' +
      JSON.stringify(codeql && codeql.name));
  }
  const wantJobNames = {
    'build.yml': {
      check: 'Checks (${{ matrix.platform }})',
      build: 'Build (${{ matrix.platform }})',
      sign: 'Sign updater artifacts',
      publish: 'Publish draft release'
    },
    'codeql.yml': {
      analyze: 'Analyze (${{ matrix.language }})'
    }
  };
  for (const [label, wf] of [['build.yml', build],
      ['codeql.yml', codeql]]) {
    for (const [jobName, want] of
        Object.entries(wantJobNames[label])) {
      const job = wf && wf.jobs && wf.jobs[jobName];
      if (!job || job.name !== want) {
        problems.push(label + ' jobs.' + jobName +
          ' name must be exactly ' + JSON.stringify(want) +
          ', found ' + JSON.stringify(job && job.name) +
          ' — check names are required-check surface');
      }
    }
  }
  // Matrices: dropping a platform drops its cfg() compile,
  // clippy and tests (check) or its bundle (build).
  const checkMatrix = build && build.jobs && build.jobs.check &&
    build.jobs.check.strategy;
  if (JSON.stringify(checkMatrix) !== JSON.stringify({
    'fail-fast': false,
    matrix: {
      platform: ['ubuntu-latest', 'windows-latest', 'macos-latest']
    }
  })) {
    problems.push('build.yml check strategy/matrix must stay ' +
      'fail-fast:false over ubuntu+windows+macos, found ' +
      JSON.stringify(checkMatrix));
  }
  // Step keys: a custom `shell:` (e.g. `shell: 'echo {0}'`)
  // no-ops a run step without touching its command, and an
  // `env:` on a check step can steer the tools it runs
  // (RUSTFLAGS, NODE_OPTIONS). Allowlist step keys in every
  // job; check/analyze steps carry no env at all today.
  const STEP_KEYS = new Set(['name', 'uses', 'if', 'with',
    'run', 'env', 'working-directory', 'continue-on-error']);
  for (const [label, wf] of [['build.yml', build],
      ['codeql.yml', codeql]]) {
    const jobs = wf && wf.jobs && typeof wf.jobs === 'object'
      ? wf.jobs : {};
    for (const [jobName, job] of Object.entries(jobs)) {
      const steps = job && Array.isArray(job.steps) ? job.steps : [];
      steps.forEach((step, i) => {
        if (!step || typeof step !== 'object') return;
        for (const key of Object.keys(step)) {
          if (!STEP_KEYS.has(key)) {
            problems.push(label + ' jobs.' + jobName +
              ' steps[' + i + '] has unreviewed key ' +
              JSON.stringify(key) + ' (shell:/id: can no-op ' +
              'or steer a step silently)');
          }
        }
        if ((jobName === 'check' || jobName === 'analyze') &&
            'env' in step) {
          problems.push(label + ' jobs.' + jobName + ' steps[' +
            i + '] carries env — check steps run with a ' +
            'clean environment');
        }
      });
    }
  }
  const buildMatrix = build && build.jobs && build.jobs.build &&
    build.jobs.build.strategy;
  const wantBuildMatrix = {
    'fail-fast': false,
    matrix: {
      include: [
        { platform: 'windows-latest',
          args: "--bundles nsis --config '{\"bundle\":" +
            "{\"createUpdaterArtifacts\":false}}' -- --locked" },
        { platform: 'macos-latest',
          args: "--bundles app,dmg --config '{\"bundle\":" +
            "{\"createUpdaterArtifacts\":false}}' -- --locked" },
        { platform: 'ubuntu-latest',
          args: "--bundles appimage,deb --config '{\"bundle\":" +
            "{\"createUpdaterArtifacts\":false}}' -- --locked" }
      ]
    }
  };
  if (JSON.stringify(buildMatrix) !==
      JSON.stringify(wantBuildMatrix)) {
    problems.push('build.yml build strategy/matrix (platforms ' +
      '+ bundle args) drifted: ' + JSON.stringify(buildMatrix));
  }
  // Round-13 بسائط CI: the CodeQL analyze strategy and
  // permissions were the unpinned remainder — build-mode
  // manual/autobuild, fail-fast cancelling the other
  // languages' scans, a dropped language, or an extra
  // read permission (packages/actions kin) all passed.
  // Pin both exactly, top-level permissions included.
  const codeqlStrategy = codeql && codeql.jobs &&
    codeql.jobs.analyze && codeql.jobs.analyze.strategy;
  const wantCodeqlStrategy = {
    'fail-fast': false,
    matrix: {
      include: [
        { language: 'javascript-typescript', 'build-mode': 'none' },
        { language: 'rust', 'build-mode': 'none' },
        { language: 'actions', 'build-mode': 'none' }
      ]
    }
  };
  if (JSON.stringify(codeqlStrategy) !==
      JSON.stringify(wantCodeqlStrategy)) {
    problems.push('codeql.yml analyze strategy/matrix must ' +
      'stay fail-fast:false over javascript-typescript+' +
      'rust+actions at build-mode none, found ' +
      JSON.stringify(codeqlStrategy));
  }
  const analyzePerms = codeql && codeql.jobs &&
    codeql.jobs.analyze && codeql.jobs.analyze.permissions;
  if (JSON.stringify(analyzePerms) !== JSON.stringify({
    'security-events': 'write', contents: 'read'
  })) {
    problems.push('codeql.yml analyze permissions must be ' +
      'exactly security-events:write + contents:read, ' +
      'found ' + JSON.stringify(analyzePerms) +
      ' — an extra grant is unreviewed token surface');
  }
  if (JSON.stringify(codeql && codeql.permissions) !==
      JSON.stringify({ contents: 'read' })) {
    problems.push('codeql.yml top-level permissions must ' +
      'be exactly contents:read, found ' +
      JSON.stringify(codeql && codeql.permissions));
  }
  return problems;
}

// The check job's run commands, in order, exact. A step
// edited to `echo ok`, a narrowed test glob, or clippy
// without -D warnings is a disabling equivalent that
// if/continue-on-error pinning (round 10) cannot see.
const CHECK_RUNS = [
  'npm run check',
  'node --test "tests/*.test.js"',
  'npm audit --audit-level=high',
  'version="$(node -p "require(\'./src-tauri/tauri.conf.json\')' +
    '.version")"\n' +
    'if [ "v$version" != "$GITHUB_REF_NAME" ]; then\n' +
    '  echo "Tag $GITHUB_REF_NAME != app version v$version ' +
    '(tauri.conf.json)"\n' +
    '  exit 1\n' +
    'fi\n',
  'npm ci --no-audit --no-fund --ignore-scripts',
  "set -euo pipefail\ntmp=\"$(mktemp -d)\"\ntrap 'rm -rf \"$tmp\"' EXIT\nnpx --no-install tauri signer generate --ci --password fixture-password --write-keys \"$tmp/fixture.key\" >/dev/null\ntest -s \"$tmp/fixture.key\"\ntest -s \"$tmp/fixture.key.pub\"\nfor name in Meeqat_0.1.0_x64-setup.exe Meeqat_0.1.0_amd64.AppImage Meeqat.app.tar.gz; do\n  printf 'fixture artifact %s\\n' \"$name\" > \"$tmp/$name\"\n  TAURI_SIGNING_PRIVATE_KEY_PATH=\"$tmp/fixture.key\" TAURI_SIGNING_PRIVATE_KEY_PASSWORD=fixture-password npx --no-install tauri signer sign --app-version 0.1.0 \"$tmp/$name\"\n  test -s \"$tmp/$name.sig\"\ndone\nFIXTURE_DIR=\"$tmp\" node - <<'NODE'\n'use strict';\nconst fs = require('fs');\nconst path = require('path');\nconst crypto = require('crypto');\nconst dir = process.env.FIXTURE_DIR;\nfunction fail(msg) {\n  console.error('Signer fixture FAILED: ' + msg);\n  process.exit(1);\n}\nconst pkText = fs.readFileSync(\n  path.join(dir, 'fixture.key.pub'), 'utf8').trim();\nconst pkLines = Buffer.from(pkText, 'base64')\n  .toString('utf8').trim().split(/\\r?\\n/);\nif (pkLines.length !== 2 ||\n    !pkLines[0].startsWith('untrusted comment:')) {\n  fail('fixture pubkey is not a minisign public-key box');\n}\nconst pkRaw = Buffer.from(pkLines[1].trim(), 'base64');\nif (pkRaw.length !== 42 ||\n    pkRaw.subarray(0, 2).toString('ascii') !== 'Ed') {\n  fail('fixture pubkey body is not Ed || key_id[8] || key[32]');\n}\nconst keyId = pkRaw.subarray(2, 10);\nconst publicKey = crypto.createPublicKey({\n  key: Buffer.concat([\n    Buffer.from('302a300506032b6570032100', 'hex'),\n    pkRaw.subarray(10)]),\n  format: 'der',\n  type: 'spki'\n});\nfor (const name of [\n  'Meeqat_0.1.0_x64-setup.exe',\n  'Meeqat_0.1.0_amd64.AppImage',\n  'Meeqat.app.tar.gz'\n]) {\n  const sigText = Buffer.from(fs.readFileSync(\n    path.join(dir, name + '.sig'), 'utf8').trim(),\n    'base64').toString('utf8');\n  const lines = sigText.trim().split(/\\r?\\n/);\n  if (lines.length !== 4 ||\n      !lines[0].startsWith('untrusted comment:') ||\n      !lines[2].startsWith('trusted comment: ')) {\n    fail(name + '.sig is not a 4-line minisign box');\n  }\n  const sigRaw = Buffer.from(lines[1].trim(), 'base64');\n  if (sigRaw.length !== 74) {\n    fail(name + '.sig body is not alg[2] || key_id[8] || signature[64]');\n  }\n  const alg = sigRaw.subarray(0, 2).toString('ascii');\n  if (alg !== 'ED' && alg !== 'Ed') {\n    fail(name + '.sig unknown algorithm tag ' + alg);\n  }\n  if (!sigRaw.subarray(2, 10).equals(keyId)) {\n    fail(name + '.sig key id does not match fixture pubkey');\n  }\n  const signature = sigRaw.subarray(10);\n  const trusted = lines[2].slice('trusted comment: '.length);\n  const fields = trusted.split('\\t');\n  if (!fields.includes('file:' + name)) {\n    fail(name + '.sig trusted comment does not name this file: ' + trusted);\n  }\n  if (!fields.includes('version:0.1.0')) {\n    fail(name + '.sig trusted comment is not bound to version 0.1.0: ' + trusted);\n  }\n  const fileBytes = fs.readFileSync(path.join(dir, name));\n  const message = alg === 'ED'\n    ? crypto.createHash('blake2b512')\n        .update(fileBytes).digest()\n    : fileBytes;\n  if (!crypto.verify(null, message, publicKey, signature)) {\n    fail(name + ' signature does not verify');\n  }\n  const globalSig = Buffer.from(lines[3].trim(), 'base64');\n  if (globalSig.length !== 64 || !crypto.verify(\n      null,\n      Buffer.concat([signature, Buffer.from(trusted, 'utf8')]),\n      publicKey, globalSig)) {\n    fail(name + '.sig global signature does not verify');\n  }\n  console.log('Signer fixture verified ' + name);\n}\nNODE\n",
  'sudo apt-get update\n' +
    'sudo apt-get install -y libwebkit2gtk-4.1-dev ' +
    'libayatana-appindicator3-dev libxdo-dev librsvg2-dev ' +
    'patchelf\n',
  'cargo fmt --check',
  'cargo clippy --locked --all-targets -- -D warnings',
  'cargo test --locked'
];

function checkRunProblems(workflow) {
  const steps = workflow && workflow.jobs && workflow.jobs.check &&
    Array.isArray(workflow.jobs.check.steps)
    ? workflow.jobs.check.steps : [];
  const runs = steps.filter((s) => s && 'run' in s)
    .map((s) => s.run);
  if (JSON.stringify(runs) === JSON.stringify(CHECK_RUNS)) return [];
  return ['build.yml check job run commands must be exactly, ' +
    'in order: ' + JSON.stringify(CHECK_RUNS) + ', found: ' +
    JSON.stringify(runs) + ' — editing a check command into ' +
    'a no-op disables the gate it runs'];
}

test('workflows: needs chain, triggers, job keys, matrices pinned (round 11)', () => {
  assert.deepEqual(workflowShapeProblems(buildWf, codeqlWf), [],
    'workflow shape drifted from the reviewed structure');
  // .github itself: a new file there (another dependabot-
  // style config, a second funding/codeowners surface) is
  // seen by no gate until reviewed.
  assert.deepEqual(
    exactListProblems('.github entries',
      fs.readdirSync(path.join(root, '.github')),
      ['FUNDING.yml', 'dependabot.yml', 'workflows']),
    [], '.github inventory drifted');
});

test('workflows: check job run commands exact and ordered (round 11)', () => {
  assert.deepEqual(checkRunProblems(buildWf), [],
    'check run commands drifted');
});

test('workflow shape gate catches disabling equivalents (synthetic)', () => {
  assert.deepEqual(
    workflowShapeProblems(structuredClone(buildWf),
      structuredClone(codeqlWf)), [],
    'unmutated clones must pass');
  const mutations = [
    ['build loses needs: check', (b) => { delete b.jobs.build.needs; },
      'jobs.build needs'],
    ['build if removed (sibling cancel skips all builds)',
      (b) => { delete b.jobs.build.if; }, 'jobs.build if'],
    ['build marker download made optional', (b) => {
      b.jobs.build.steps[0]['continue-on-error'] = true;
    }, 'check-passed marker'],
    ['check marker upload removed', (b) => {
      b.jobs.check.steps.pop();
    }, 'check-passed marker'],
    ['check marker retention back to 1 day', (b) => {
      const steps = b.jobs.check.steps;
      steps[steps.length - 1].with['retention-days'] = 1;
    }, 'check-passed marker'],
    ['check marker overwrite removed', (b) => {
      const steps = b.jobs.check.steps;
      delete steps[steps.length - 1].with.overwrite;
    }, 'check-passed marker'],
    ['publish skips sign', (b) => { b.jobs.publish.needs = 'build'; },
      'jobs.publish needs'],
    ['sign needs check not build', (b) => { b.jobs.sign.needs = 'check'; },
      'jobs.sign needs'],
    ['needs as empty list', (b) => { b.jobs.build.needs = []; },
      'jobs.build needs'],
    ['extra job', (b) => { b.jobs.extra = { steps: [] }; }, 'jobs must'],
    ['job removed', (b) => { delete b.jobs.check; }, 'jobs must'],
    ['paths filter on push', (b) => {
      b.on.push.paths = ['src/**'];
    }, 'triggers'],
    ['branches-ignore', (b) => {
      b.on.push['branches-ignore'] = ['main'];
    }, 'triggers'],
    ['tag trigger dropped', (b) => { delete b.on.push.tags; },
      'triggers'],
    ['pull_request types narrowed', (b) => {
      b.on.pull_request = { types: ['opened'] };
    }, 'triggers'],
    ['defaults shell override', (b) => {
      b.defaults = { run: { shell: 'true {0}' } };
    }, 'build.yml keys'],
    ['reusable-workflow uses on check', (b) => {
      b.jobs.check.uses = './.github/workflows/other.yml';
    }, 'jobs.check keys'],
    ['environment gate on publish', (b) => {
      b.jobs.publish.environment = 'release';
    }, 'jobs.publish keys'],
    ['windows dropped from check matrix', (b) => {
      b.jobs.check.strategy.matrix.platform =
        ['ubuntu-latest', 'macos-latest'];
    }, 'check strategy'],
    ['fail-fast flipped', (b) => {
      b.jobs.check.strategy['fail-fast'] = true;
    }, 'check strategy'],
    ['build bundle args widened', (b) => {
      b.jobs.build.strategy.matrix.include[0].args =
        '--bundles nsis,msi';
    }, 'build strategy'],
    ['sign runs-on moved', (b) => {
      b.jobs.sign['runs-on'] = 'windows-latest';
    }, 'runs-on'],
    ['custom shell no-ops a check step', (b) => {
      b.jobs.check.steps.find((s) => s.run === 'cargo test --locked')
        .shell = 'echo {0}';
    }, 'unreviewed key'],
    ['env steers a check step', (b) => {
      b.jobs.check.steps.find((s) => s.run === 'npm run check')
        .env = { NODE_OPTIONS: '--max-old-space-size=1' };
    }, 'carries env'],
    // Round-14 بسيط CI: parsed concurrency + names.
    ['concurrency flattened to build/true', (b) => {
      b.concurrency = { group: 'build',
        'cancel-in-progress': true };
    }, 'concurrency must be exactly'],
    ['concurrency cancel always', (b) => {
      b.concurrency['cancel-in-progress'] = true;
    }, 'concurrency must be exactly'],
    ['concurrency group flattened', (b) => {
      b.concurrency.group = 'build-${{ github.ref }}';
    }, 'concurrency must be exactly'],
    ['concurrency key added', (b) => {
      b.concurrency.queue = 'max';
    }, 'concurrency must be exactly'],
    ['workflow renamed', (b) => { b.name = 'CI'; },
      'name must be exactly'],
    ['check job renamed', (b) => {
      b.jobs.check.name = 'Tests';
    }, 'jobs.check name'],
    ['sign job renamed', (b) => {
      b.jobs.sign.name = 'Sign';
    }, 'jobs.sign name']
  ];
  for (const [label, mutate, needle] of mutations) {
    const b = structuredClone(buildWf);
    mutate(b);
    const problems = workflowShapeProblems(b, codeqlWf);
    assert.ok(problems.some((p) => p.includes(needle)),
      label + ' must fail the gate, got: ' + problems.join('; '));
  }
  // codeql equivalents: cron removed, PR trigger dropped.
  for (const mutate of [
    (c) => { delete c.on.schedule; },
    (c) => { c.on.schedule[0].cron = '0 0 1 1 *'; },
    (c) => { delete c.on.pull_request; }
  ]) {
    const c = structuredClone(codeqlWf);
    mutate(c);
    assert.ok(workflowShapeProblems(buildWf, c)
      .some((p) => p.includes('codeql.yml triggers')),
      'codeql trigger change must fail');
  }
  // Round-13 بسائط CI: CodeQL strategy/permissions drift.
  const codeqlMutations = [
    ['build-mode manual', (c) => {
      c.jobs.analyze.strategy.matrix.include[1]['build-mode'] =
        'manual';
    }, 'analyze strategy'],
    ['fail-fast flipped', (c) => {
      c.jobs.analyze.strategy['fail-fast'] = true;
    }, 'analyze strategy'],
    ['language dropped', (c) => {
      c.jobs.analyze.strategy.matrix.include =
        c.jobs.analyze.strategy.matrix.include
          .filter((m) => m.language !== 'rust');
    }, 'analyze strategy'],
    ['extra matrix key', (c) => {
      c.jobs.analyze.strategy.matrix.include[0].os =
        'windows-latest';
    }, 'analyze strategy'],
    ['packages read added', (c) => {
      c.jobs.analyze.permissions.packages = 'read';
    }, 'analyze permissions'],
    ['actions read added', (c) => {
      c.jobs.analyze.permissions.actions = 'read';
    }, 'analyze permissions'],
    ['security-events downgraded', (c) => {
      c.jobs.analyze.permissions['security-events'] = 'read';
    }, 'analyze permissions'],
    ['contents write at top level', (c) => {
      c.permissions.contents = 'write';
    }, 'top-level permissions'],
    ['codeql concurrency flattened', (c) => {
      c.concurrency = { group: 'codeql',
        'cancel-in-progress': true };
    }, 'concurrency must be exactly'],
    ['codeql workflow renamed', (c) => { c.name = 'Scan'; },
      'name must be exactly'],
    ['analyze job renamed', (c) => {
      c.jobs.analyze.name = 'Analyze';
    }, 'jobs.analyze name']
  ];
  for (const [label, mutate, needle] of codeqlMutations) {
    const c = structuredClone(codeqlWf);
    mutate(c);
    const problems = workflowShapeProblems(buildWf, c);
    assert.ok(problems.some((p) => p.includes(needle)),
      label + ' must fail the gate, got: ' +
      problems.join('; '));
  }
});

test('check run gate catches no-op edits (synthetic)', () => {
  assert.deepEqual(checkRunProblems(structuredClone(buildWf)), [],
    'unmutated clone must pass');
  const stepWith = (wf, run) =>
    wf.jobs.check.steps.find((s) => s.run === run);
  const mutations = [
    ['npm run check -> echo', (wf) => {
      stepWith(wf, 'npm run check').run = 'echo ok';
    }],
    ['clippy warnings allowed', (wf) => {
      stepWith(wf,
        'cargo clippy --locked --all-targets -- -D warnings')
        .run = 'cargo clippy --locked --all-targets';
    }],
    ['cargo test step removed', (wf) => {
      wf.jobs.check.steps = wf.jobs.check.steps
        .filter((s) => s.run !== 'cargo test --locked');
    }],
    ['fmt check softened', (wf) => {
      stepWith(wf, 'cargo fmt --check').run =
        'cargo fmt --check || true';
    }],
    ['extra run step inserted', (wf) => {
      wf.jobs.check.steps.push({ name: 'x', run: 'echo hi' });
    }],
    ['steps reordered', (wf) => {
      const steps = wf.jobs.check.steps;
      const a = steps.findIndex((s) => s.run === 'npm run check');
      const b = steps.findIndex((s) => s.run === 'cargo test --locked');
      [steps[a], steps[b]] = [steps[b], steps[a]];
    }]
  ];
  for (const [label, mutate] of mutations) {
    const wf = structuredClone(buildWf);
    mutate(wf);
    assert.ok(checkRunProblems(wf).length > 0,
      label + ' must fail the gate');
  }
});

// ------------------------------------------------------------------
// Item 3: inventory of the test files themselves
// ------------------------------------------------------------------

// `node --test "tests/*.test.js"` runs whatever matches;
// renaming round10-ci.test.js to .bak (or into a subdir,
// which the glob does not reach) shrank the suite green.
// Pin the exact tests/ inventory — adding a test file is
// welcome, but it lands with its name added here, so a
// disappearance can never hide inside an addition.
const TEST_INVENTORY = [
  'calc.test.js',
  'features.test.js',
  'fixtures-aladhan.json',
  'global.test.js',
  'i18n.test.js',
  'logic.test.js',
  'offline.test.js',
  'placeholder-city.test.js',
  'regression-2026-12-23-round2.test.js',
  'regression-2026-12-23-round3.test.js',
  'regression-2026-12-23.test.js',
  'round10-ci.test.js',
  'round10-js.test.js',
  'round11-ci.test.js',
  'round11-settings.test.js',
  'round11-widget.test.js',
  'round12-ci.test.js',
  'round12-js.test.js',
  'round13-ci.test.js',
  'round13-settings.test.js',
  'round13-widget.test.js',
  'round14-ci.test.js',
  'round14-widget.test.js',
  'round16-contracts.test.js',
  'round3-settings.test.js',
  'round4-settings.test.js',
  'round4-widget.test.js',
  'round5-ci.test.js',
  'round5-js.test.js',
  'round6-ci.test.js',
  'round6-settings.test.js',
  'round6-widget.test.js',
  'round7-ci.test.js',
  'round7-js.test.js',
  'round8-ci.test.js',
  'round8-js.test.js',
  'round9-ci.test.js',
  'round9-js.test.js',
  'selftest-ci.test.js',
  'settings.test.js',
  'themes.test.js',
  'version.test.js'
];

function testInventoryProblems(entries) {
  return exactListProblems('tests/ inventory', entries,
    TEST_INVENTORY);
}

test('tests/ inventory exact: no renamed/deleted/nested test (round 11)', () => {
  // Entries, not just files: a subdirectory is drift (the
  // glob would not run tests inside it).
  const entries = fs.readdirSync(path.join(root, 'tests'));
  assert.deepEqual(testInventoryProblems(entries), [],
    'test inventory drifted — a renamed/deleted test file ' +
    'shrinks the suite silently; a new one must be listed ' +
    'in TEST_INVENTORY in the same change');
  for (const name of TEST_INVENTORY) {
    if (!name.endsWith('.test.js')) continue;
    const body = read('tests/' + name);
    assert.ok(body.trim().length > 0 && /\btest\s*\(/.test(body),
      'tests/' + name + ' is empty or declares no test() — ' +
      'an emptied test file is a deleted one');
  }
});

test('test inventory gate catches rename/delete/add (synthetic)', () => {
  assert.deepEqual(testInventoryProblems([...TEST_INVENTORY]), [],
    'unmutated inventory must pass');
  assert.deepEqual(
    testInventoryProblems([...TEST_INVENTORY].reverse()), [],
    'order alone must not false-positive');
  for (const bad of [
    TEST_INVENTORY.filter((n) => n !== 'round10-ci.test.js'),
    TEST_INVENTORY.map((n) => n === 'round10-ci.test.js'
      ? 'round10-ci.test.js.bak' : n),
    [...TEST_INVENTORY, 'extra.test.js'],
    [...TEST_INVENTORY, 'nested'],
    []
  ]) {
    assert.ok(testInventoryProblems(bad).length > 0,
      'inventory must fail for: ' + bad.join(','));
  }
});

// ------------------------------------------------------------------
// Item 4: bundle + plugins.updater sub-surface pinned
// ------------------------------------------------------------------

// Round 10 pinned the top-level/app/build/plugins key
// sets, but bundle's interior and updater's interior were
// open: bundle.windows.nsis.installerHooks (arbitrary
// NSIS script at install time), externalBin/resources
// (extra binaries/files shipped), fileAssociations,
// macOS entitlements, linux deb scripts, or an extra
// updater endpoint / dialog / installMode would all pass.
function bundleUpdaterProblems(conf) {
  const problems = [];
  const bundle = conf && conf.bundle;
  exactKeys(bundle, 'bundle',
    ['active', 'createUpdaterArtifacts', 'icon', 'macOS',
      'targets', 'windows'], problems);
  if (bundle) {
    if (bundle.active !== true) {
      problems.push('bundle.active must be true');
    }
    if (bundle.targets !== 'all') {
      problems.push("bundle.targets must be 'all', found " +
        JSON.stringify(bundle.targets));
    }
    if (bundle.createUpdaterArtifacts !== true) {
      problems.push('bundle.createUpdaterArtifacts must be ' +
        'true (CI overrides it false only for the unsigned ' +
        'build job)');
    }
    const wantIcon = [
      'icons/32x32.png', 'icons/128x128.png',
      'icons/128x128@2x.png', 'icons/icon.icns',
      'icons/icon.ico', 'icons/icon.png'
    ];
    if (JSON.stringify(bundle.icon) !== JSON.stringify(wantIcon)) {
      problems.push('bundle.icon must be exactly ' +
        JSON.stringify(wantIcon) + ', found ' +
        JSON.stringify(bundle.icon));
    }
    exactKeys(bundle.macOS, 'bundle.macOS',
      ['minimumSystemVersion', 'signingIdentity'], problems);
    if (bundle.macOS) {
      if (bundle.macOS.minimumSystemVersion !== '11.0') {
        problems.push('bundle.macOS.minimumSystemVersion ' +
          "must be '11.0'");
      }
      if (bundle.macOS.signingIdentity !== '-') {
        problems.push("bundle.macOS.signingIdentity must be " +
          "'-' (ad-hoc; no Apple identity yet)");
      }
    }
    exactKeys(bundle.windows, 'bundle.windows', ['nsis'],
      problems);
    const nsis = bundle.windows && bundle.windows.nsis;
    exactKeys(nsis, 'bundle.windows.nsis', ['installMode'],
      problems);
    if (nsis && nsis.installMode !== 'currentUser') {
      problems.push("bundle.windows.nsis.installMode must be " +
        "'currentUser', found " + JSON.stringify(nsis.installMode));
    }
  }
  const updater = conf && conf.plugins && conf.plugins.updater;
  exactKeys(updater, 'plugins.updater',
    ['endpoints', 'pubkey', 'requireSignedVersion', 'windows'],
    problems);
  if (updater) {
    const wantEndpoints = ['https://github.com/el3ssal/meeqat/' +
      'releases/latest/download/latest.json'];
    if (JSON.stringify(updater.endpoints) !==
        JSON.stringify(wantEndpoints)) {
      problems.push('plugins.updater.endpoints must be exactly ' +
        JSON.stringify(wantEndpoints) + ', found ' +
        JSON.stringify(updater.endpoints));
    }
    if (updater.requireSignedVersion !== true) {
      problems.push('plugins.updater.requireSignedVersion ' +
        'must be true');
    }
    if (typeof updater.pubkey !== 'string' ||
        updater.pubkey === '') {
      problems.push('plugins.updater.pubkey must be a ' +
        'non-empty string');
    }
    exactKeys(updater.windows, 'plugins.updater.windows',
      ['installMode'], problems);
    if (updater.windows &&
        updater.windows.installMode !== 'passive') {
      problems.push("plugins.updater.windows.installMode must " +
        "be 'passive'");
    }
  }
  return problems;
}

test('bundle + updater sub-surface pinned exactly (round 11)', () => {
  assert.deepEqual(bundleUpdaterProblems(tauriConf), [],
    'bundle/updater surface drifted from the reviewed set');
});

test('bundle/updater gate catches silent widening (synthetic)', () => {
  assert.deepEqual(
    bundleUpdaterProblems(structuredClone(tauriConf)), [],
    'unmutated clone must pass');
  const mutations = [
    ['nsis installerHooks', (c) => {
      c.bundle.windows.nsis.installerHooks = 'hooks.nsh';
    }, 'bundle.windows.nsis'],
    ['externalBin', (c) => {
      c.bundle.externalBin = ['bin/helper'];
    }, 'bundle keys'],
    ['resources', (c) => {
      c.bundle.resources = ['assets/*'];
    }, 'bundle keys'],
    ['fileAssociations', (c) => {
      c.bundle.fileAssociations = [{ ext: ['meeqat'] }];
    }, 'bundle keys'],
    ['linux deb scripts', (c) => {
      c.bundle.linux = { deb: { postInstallScript: 'x.sh' } };
    }, 'bundle keys'],
    ['macOS entitlements', (c) => {
      c.bundle.macOS.entitlements = 'entitlements.plist';
    }, 'bundle.macOS'],
    ['signingIdentity changed', (c) => {
      c.bundle.macOS.signingIdentity = 'Developer ID';
    }, 'signingIdentity'],
    ['nsis installMode perMachine', (c) => {
      c.bundle.windows.nsis.installMode = 'perMachine';
    }, 'installMode'],
    ['createUpdaterArtifacts off', (c) => {
      c.bundle.createUpdaterArtifacts = false;
    }, 'createUpdaterArtifacts'],
    ['icon dropped', (c) => { c.bundle.icon.pop(); }, 'bundle.icon'],
    ['updater second endpoint', (c) => {
      c.plugins.updater.endpoints.push('https://example.invalid/x.json');
    }, 'endpoints'],
    ['updater dialog on', (c) => {
      c.plugins.updater.dialog = true;
    }, 'plugins.updater keys'],
    ['requireSignedVersion off', (c) => {
      c.plugins.updater.requireSignedVersion = false;
    }, 'requireSignedVersion'],
    ['updater installMode quiet', (c) => {
      c.plugins.updater.windows.installMode = 'quiet';
    }, 'installMode']
  ];
  for (const [label, mutate, needle] of mutations) {
    const conf = structuredClone(tauriConf);
    mutate(conf);
    const problems = bundleUpdaterProblems(conf);
    assert.ok(problems.some((p) => p.includes(needle)),
      label + ' must fail the gate, got: ' + problems.join('; '));
  }
});

// ------------------------------------------------------------------
// Item 5: nested .gitignore + key patterns required
// ------------------------------------------------------------------

// Round 9 pinned id_* + autogenerated/ in the ROOT
// .gitignore (exact lines, no negations). Still open: a
// nested .gitignore (git honours them per-directory; one
// with `!*.key` under src-tauri/ un-ignores keys there)
// and the key/env patterns themselves (*.key/*.pem/.env*
// could be deleted from the root file green).
const GITIGNORE_REQUIRED = [
  '*.key', '*.pem', '*.p12', '*.pfx', '*.keystore', '*.jks',
  '*.ppk', '.env*', 'id_rsa*', 'id_ed25519*', 'id_ecdsa*',
  'node_modules/', 'dist/', 'release-assets/', '*.log',
  'src-tauri/target/', 'src-tauri/gen/',
  'src-tauri/permissions/autogenerated/'
];

function gitignoreSurfaceProblems(nestedPaths, rootText) {
  const problems = [];
  problems.push(...exactListProblems(
    '.gitignore files in the tree', nestedPaths, ['.gitignore']));
  const lines = rootText.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  for (const pattern of GITIGNORE_REQUIRED) {
    if (!lines.includes(pattern)) {
      problems.push('.gitignore must cover ' + pattern +
        ' as an exact line (round-11 item 5)');
    }
  }
  lines.forEach((line, i) => {
    if (/^\s*!/.test(line)) {
      problems.push('.gitignore:' + (i + 1) + ' negation line ' +
        JSON.stringify(line) + ' can un-ignore a protected ' +
        'pattern above it');
    }
  });
  return problems;
}

test('only the root .gitignore, key patterns required (round 11)', () => {
  const skip = new Set([
    '.git', 'node_modules', 'src-tauri/target', 'src-tauri/gen',
    'release-assets', 'dist'
  ]);
  const nested = walkRel('.', skip)
    .filter((f) => !f.endsWith('/') &&
      (f === '.gitignore' || f.endsWith('/.gitignore')));
  assert.deepEqual(
    gitignoreSurfaceProblems(nested, read('.gitignore')), [],
    '.gitignore surface drifted');
});

test('gitignore gate catches nested file / dropped key pattern (synthetic)', () => {
  const clean = GITIGNORE_REQUIRED.join('\n') + '\n';
  assert.deepEqual(gitignoreSurfaceProblems(['.gitignore'], clean),
    [], 'synthetic clean surface must pass');
  for (const nested of [
    ['.gitignore', 'src-tauri/.gitignore'],
    ['.gitignore', 'src/.gitignore'],
    []
  ]) {
    assert.ok(gitignoreSurfaceProblems(nested, clean).length > 0,
      'nested/missing .gitignore must fail: ' + nested.join(','));
  }
  for (const pattern of ['*.key', '*.pem', '.env*']) {
    const dropped = clean.replace(pattern + '\n', '');
    assert.ok(gitignoreSurfaceProblems(['.gitignore'], dropped)
      .some((p) => p.includes(pattern)),
      'dropping ' + pattern + ' must fail');
  }
  assert.ok(gitignoreSurfaceProblems(['.gitignore'],
    clean + '!*.key\n').some((p) => p.includes('negation')),
    'negation re-including keys must fail');
  // Trailing space means the exact pattern is not there.
  assert.ok(gitignoreSurfaceProblems(['.gitignore'],
    clean.replace('*.pem\n', '*.pem \n'))
    .some((p) => p.includes('*.pem')),
    'pattern with trailing space must not count as coverage');
});

// ------------------------------------------------------------------
// Item 6: inline script/style, style=, on*= in the HTML
// ------------------------------------------------------------------

// CSP (script-src/style-src 'self') blocks inline code
// from executing, so this is a review gate, not an exploit
// gate: inline code in the HTML is invisible to the JS
// scans (no innerHTML/eval/fetch, offline refs) and to
// `node --check`, and would silently start working the
// day the CSP is ever loosened. Every <script> must be an
// external local file with an empty body; no <style>, no
// style=, no on*= handler, no javascript: URL.
function inlineHtmlProblems(file, html) {
  const problems = [];
  const text = html.replace(/<!--[\s\S]*?-->/g, '');
  for (const m of text.matchAll(
      /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = m[1];
    const body = m[2];
    const src = attrs.match(
      /(?<![-\w])src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!src) {
      problems.push(file + ': <script> without src (inline ' +
        'script) is outside every JS scan');
    } else {
      const ref = src[1] ?? src[2] ?? src[3];
      if (/^(https?:)?\/\//i.test(ref) || /^(data|javascript):/i
          .test(ref)) {
        problems.push(file + ': script src is not a local ' +
          'file: ' + ref);
      }
    }
    if (body.trim() !== '') {
      problems.push(file + ': <script> has an inline body: ' +
        JSON.stringify(body.trim().slice(0, 60)));
    }
  }
  // A <script> open tag the pair regex could not close is
  // still a script element to the browser.
  const opens = (text.match(/<script\b/gi) || []).length;
  const closes = (text.match(/<\/script\s*>/gi) || []).length;
  if (opens !== closes) {
    problems.push(file + ': unbalanced <script> tags (' +
      opens + ' open, ' + closes + ' close)');
  }
  if (/<style\b/i.test(text)) {
    problems.push(file + ': inline <style> element — styles ' +
      'belong in the reviewed .css files');
  }
  for (const m of text.matchAll(
      /(?<![-\w])(style|on[a-z]+)\s*=/gi)) {
    problems.push(file + ': inline ' + m[1].toLowerCase() +
      '= attribute is outside the JS/CSS scans');
  }
  if (/(?<![-\w])(?:href|src|action|formaction)\s*=\s*["']?\s*javascript:/i
      .test(text)) {
    problems.push(file + ': javascript: URL');
  }
  return problems;
}

test('HTML: no inline script/style, style= or on*= (round 11)', () => {
  const htmlFiles = walkRel('src', null)
    .filter((f) => f.endsWith('.html'));
  assert.deepEqual(
    exactListProblems('HTML files under src/', htmlFiles,
      ['src/index.html', 'src/settings.html']), [],
    'a new HTML file is a new window surface; review it here');
  for (const file of htmlFiles) {
    assert.deepEqual(inlineHtmlProblems(file, read(file)), [],
      file + ' carries inline code/style');
  }
});

test('inline HTML gate catches each spelling (synthetic)', () => {
  const clean = '<script src="app.js"></script>' +
    '<link rel="stylesheet" href="styles.css">' +
    '<p class="x">hi</p>';
  assert.deepEqual(inlineHtmlProblems('x.html', clean), [],
    'external script + class must pass');
  assert.deepEqual(inlineHtmlProblems('x.html',
    '<!-- <script>alert(1)</script> -->' + clean), [],
    'commented-out script must not false-positive');
  for (const bad of [
    '<script>alert(1)</script>',
    '<script src="app.js">alert(1)</script>',
    '<SCRIPT SRC=app.js>evil()</SCRIPT>',
    '<script src="https://example.invalid/x.js"></script>',
    '<script src="//example.invalid/x.js"></script>',
    '<style>.x{color:red}</style>',
    '<p style="color:red">hi</p>',
    "<p STYLE = 'color:red'>hi</p>",
    '<p style=color:red>hi</p>',
    '<button onclick="evil()">x</button>',
    '<body onload=evil()>',
    '<a href="javascript:evil()">x</a>',
    '<script src="app.js">'
  ]) {
    assert.ok(inlineHtmlProblems('x.html', bad).length > 0,
      'inline spelling must fail: ' + bad);
  }
});

// ------------------------------------------------------------------
// Item 7: backup fallback messages must not mislead direction
// ------------------------------------------------------------------

// Round-11 frontend simple 3 / CI simple 7: the export
// failure fallback and the import failure fallback were
// the same key, backupFailed = "Invalid backup file" in
// all six languages — so a failed EXPORT told the user
// their backup file was invalid. The settings batch owns
// the fix (split keys or one neutral text); this gate
// pins the property, not the wording: whatever fallback
// key each direction uses, its text in every language
// must not claim the other direction or an invalid file
// on export. (Import may say "invalid": there, it is
// true.) Fails until the settings fix lands — that is
// the point of the gate; see the batch report.
const INVALID_WORDING = {
  ar: /غير صالح/, en: /invalid/i, ur: /غلط/,
  id: /tidak valid/i, tr: /geçersiz/i, fr: /invalide/i
};
const IMPORT_WORDING = { ar: /استيراد/, en: /import/i };
const EXPORT_WORDING = { ar: /تصدير/, en: /export/i };

function fallbackDirectionProblems(exportKey, importKey, strings) {
  const problems = [];
  for (const [label, key] of [
    ['export', exportKey], ['import', importKey]
  ]) {
    if (!key) {
      problems.push(label + ' fallback key not found in ' +
        'settings-app.js (extraction broke or handler moved)');
      continue;
    }
    for (const [lang, table] of Object.entries(strings)) {
      if (typeof table[key] !== 'string' || table[key] === '') {
        problems.push(label + ' fallback key ' + key +
          ' missing/empty in ' + lang);
      }
    }
  }
  if (problems.length > 0) return problems;
  for (const [lang, table] of Object.entries(strings)) {
    const exportText = table[exportKey];
    const importText = table[importKey];
    if (INVALID_WORDING[lang] &&
        INVALID_WORDING[lang].test(exportText)) {
      problems.push(lang + ' export fallback ' +
        JSON.stringify(exportText) + ' calls the backup ' +
        'file invalid — an export failure is not an ' +
        'invalid-file failure (round-11 item 7)');
    }
    if (IMPORT_WORDING[lang] &&
        IMPORT_WORDING[lang].test(exportText)) {
      problems.push(lang + ' export fallback mentions ' +
        'import: ' + JSON.stringify(exportText));
    }
    if (EXPORT_WORDING[lang] &&
        EXPORT_WORDING[lang].test(importText)) {
      problems.push(lang + ' import fallback mentions ' +
        'export: ' + JSON.stringify(importText));
    }
  }
  return problems;
}

// The fallback key each direction passes to
// rustErrorMessage, extracted from the handler that
// follows its invoke — not a hand-kept copy, so renaming
// the key in the settings batch is followed automatically.
function fallbackKeyAfter(source, invokeName) {
  const at = source.indexOf("invoke('" + invokeName + "')");
  if (at < 0) return null;
  const m = source.slice(at)
    .match(/rustErrorMessage\(err,\s*'([A-Za-z]+)'\)/);
  return m ? m[1] : null;
}

test('backup fallbacks do not mislead about direction (round 11)', () => {
  const settingsApp = read('src/settings-app.js');
  const { STRINGS } = require('../src/i18n.js');
  const exportKey = fallbackKeyAfter(settingsApp, 'export_settings');
  const importKey = fallbackKeyAfter(settingsApp, 'import_settings');
  assert.deepEqual(
    fallbackDirectionProblems(exportKey, importKey, STRINGS), [],
    'export/import fallback messages mislead about direction');
});

test('fallback direction gate catches misleading texts (synthetic)', () => {
  const neutral = {
    ar: { backupFailed: 'عملية النسخ الاحتياطي ما كملتش' },
    en: { backupFailed: 'The backup operation did not complete' }
  };
  assert.deepEqual(
    fallbackDirectionProblems('backupFailed', 'backupFailed',
      neutral), [],
    'one neutral key for both directions must pass');
  const split = {
    ar: {
      exportFailed: 'مش قادر أصدّر الإعدادات',
      importFailed: 'ملف النسخة الاحتياطية غير صالح'
    },
    en: {
      exportFailed: 'Could not export the settings',
      importFailed: 'Invalid backup file'
    }
  };
  assert.deepEqual(
    fallbackDirectionProblems('exportFailed', 'importFailed',
      split), [],
    'split keys (invalid wording on import only) must pass');
  // The round-11 defect itself.
  const misleading = {
    ar: { backupFailed: 'ملف النسخة الاحتياطية غير صالح' },
    en: { backupFailed: 'Invalid backup file' }
  };
  assert.ok(
    fallbackDirectionProblems('backupFailed', 'backupFailed',
      misleading).length >= 2,
    'shared invalid-file fallback must fail in ar and en');
  // Crossed directions.
  const crossed = {
    en: {
      exportFailed: 'Import failed',
      importFailed: 'Export failed'
    }
  };
  assert.ok(
    fallbackDirectionProblems('exportFailed', 'importFailed',
      crossed).length >= 2,
    'crossed export/import wording must fail');
  // Missing key / broken extraction fails closed.
  assert.ok(fallbackDirectionProblems(null, 'x', neutral)
    .length > 0, 'missing export key must fail');
  assert.ok(fallbackDirectionProblems('nope', 'backupFailed',
    neutral).length > 0, 'unknown key must fail');
});

// ------------------------------------------------------------------
// Item 8: dependabot surface pinned beyond ecosystems/cadence
// ------------------------------------------------------------------

// Round 5 pinned the three ecosystems + weekly cadence.
// The rest was open: `ignore: [{dependency-name: "*"}]`
// stops all updates silently, open-pull-requests-limit: 0
// does the same, dropping cooldown re-admits same-day
// compromised releases, and allow/target-branch/labels/
// insecure-external-code-execution change what Dependabot
// may do unreviewed. Pin the whole structure exactly
// (ecosystems/cadence re-pinned as part of it).
const DEPENDABOT_EXPECTED = {
  version: 2,
  updates: [
    {
      'package-ecosystem': 'github-actions',
      directory: '/',
      schedule: { interval: 'weekly' },
      'open-pull-requests-limit': 5,
      cooldown: { 'default-days': 5 }
    },
    {
      'package-ecosystem': 'npm',
      directory: '/',
      schedule: { interval: 'weekly' },
      'open-pull-requests-limit': 5,
      cooldown: { 'default-days': 5 },
      groups: {
        'minor-and-patch': {
          patterns: ['*'],
          'update-types': ['minor', 'patch']
        }
      }
    },
    {
      'package-ecosystem': 'cargo',
      directory: '/src-tauri',
      schedule: { interval: 'weekly' },
      'open-pull-requests-limit': 5,
      cooldown: { 'default-days': 5 },
      groups: {
        'minor-and-patch': {
          patterns: ['*'],
          'update-types': ['minor', 'patch']
        }
      }
    }
  ]
};

function dependabotProblems(dep) {
  if (JSON.stringify(dep) ===
      JSON.stringify(DEPENDABOT_EXPECTED)) return [];
  return ['dependabot.yml must be exactly ' +
    JSON.stringify(DEPENDABOT_EXPECTED) + ', found ' +
    JSON.stringify(dep) + ' — ignore/limit/cooldown/group ' +
    'changes can stop or widen updates silently; review ' +
    'them in this gate'];
}

test('dependabot surface pinned exactly (round 11)', () => {
  assert.deepEqual(dependabotProblems(dependabot), [],
    'dependabot.yml drifted from the reviewed structure');
});

test('dependabot gate catches silent update-stoppers (synthetic)', () => {
  assert.deepEqual(
    dependabotProblems(structuredClone(dependabot)), [],
    'unmutated clone must pass');
  const mutations = [
    ['ignore everything', (d) => {
      d.updates[0].ignore = [{ 'dependency-name': '*' }];
    }],
    ['ignore one action', (d) => {
      d.updates[0].ignore =
        [{ 'dependency-name': 'actions/checkout' }];
    }],
    ['PR limit zero', (d) => {
      d.updates[1]['open-pull-requests-limit'] = 0;
    }],
    ['cooldown dropped', (d) => { delete d.updates[2].cooldown; }],
    ['cooldown zero', (d) => {
      d.updates[0].cooldown['default-days'] = 0;
    }],
    ['directory moved', (d) => { d.updates[2].directory = '/'; }],
    ['ecosystem entry dropped', (d) => { d.updates.pop(); }],
    ['extra ecosystem', (d) => {
      d.updates.push(structuredClone(d.updates[0]));
    }],
    ['group widened to major', (d) => {
      d.updates[1].groups['minor-and-patch']['update-types']
        .push('major');
    }],
    ['allow list added', (d) => {
      d.updates[0].allow = [{ 'dependency-type': 'direct' }];
    }],
    ['insecure external code execution', (d) => {
      d.updates[0]['insecure-external-code-execution'] = 'allow';
    }],
    ['schedule day pinned away', (d) => {
      d.updates[0].schedule = { interval: 'monthly' };
    }]
  ];
  for (const [label, mutate] of mutations) {
    const dep = structuredClone(dependabot);
    mutate(dep);
    assert.ok(dependabotProblems(dep).length > 0,
      label + ' must fail the gate');
  }
});

test('round16: YAML subset parser rejects folded block scalars, keeps literal', () => {
  // Round-20 بسيط: |+ joins the folded spellings — real
  // YAML keeps the trailing blank lines this parser
  // would have dropped reading it as |.
  for (const style of ['>', '>-', '>+', '|+']) {
    assert.throws(
      () => parseYaml('run: ' + style + '\n  echo a\n\n  echo b\n\n\n', 'synthetic'),
      /block scalars/,
      style + ' must fail closed');
  }
  assert.equal(
    parseYaml('run: |\n  echo a\n\n  echo b\n', 'synthetic').run,
    'echo a\n\necho b\n');
  assert.equal(
    parseYaml('run: |-\n  echo a\n  echo b\n', 'synthetic').run,
    'echo a\necho b');
  // Equivalent numeric spellings mean the same number at
  // GitHub/Dependabot, so they are not rejected.
  assert.deepEqual(
    parseYaml('retention-days: 014\ntimeout-minutes: 30.0\n' +
      'default-days: 05\n', 'synthetic'),
    { 'retention-days': 14, 'timeout-minutes': 30,
      'default-days': 5 });
});

test('round25: YAML parser rejects non-LF/CRLF line breaks hiding a key', () => {
  // Round-25 متوسط 2: NEL/LS/PS/lone CR end a YAML
  // comment for a spec parser, so the key after the
  // break is live there and invisible to a split on
  // /\r?\n/ + stripComment. FF/VT rode the same hole.
  // Every spelling must throw before parsing, wherever
  // it sits — comment, scalar or block scalar.
  for (const [label, br] of [
    ['NEL U+0085', '\u0085'], ['LS U+2028', '\u2028'],
    ['PS U+2029', '\u2029'], ['FF', '\f'], ['VT', '\v'],
    ['lone CR', '\r']
  ]) {
    assert.throws(() => parseYaml(
      'jobs:\n  check:\n    steps:\n' +
      '      - name: Verify\n' +
      '        # comment' + br +
      '        continue-on-error: true\n' +
      '        run: echo verify\n', 'synthetic.yml'),
      /non-LF\/CRLF line-break/,
      label + ' in a comment hiding a step key must fail');
    assert.throws(() => parseYaml(
      'jobs:\n  check:\n    # comment' + br +
      '    if: false\n    steps:\n      - run: echo hi\n',
      'synthetic.yml'),
      /non-LF\/CRLF line-break/,
      label + ' in a comment hiding a job key must fail');
    assert.throws(() => parseYaml(
      'version: 2\n# comment' + br + 'evil: true\n',
      'dependabot.yml'),
      /non-LF\/CRLF line-break/,
      label + ' in dependabot text must fail');
    assert.throws(() => parseYaml(
      'name: a' + br + 'b\n', 'synthetic.yml'),
      /non-LF\/CRLF line-break/,
      label + ' inside a scalar must fail closed');
  }
  // A CR that is not half of CRLF anywhere: trailing,
  // doubled before LF, or as the whole file's endings.
  for (const bad of ['a: 1\r', 'a: 1\r\r\nb: 2\n',
      'a: 1\rb: 2\r']) {
    assert.throws(() => parseYaml(bad, 'synthetic.yml'),
      /non-LF\/CRLF line-break/,
      'lone CR must fail: ' + JSON.stringify(bad));
  }
  // Green controls: plain LF, full CRLF (comment and
  // key lines alike), and mixed LF/CRLF all parse to
  // the same structure; a comment merely mentioning
  // the disabling key stays prose.
  const lf = 'jobs:\n  check:\n    steps:\n' +
    '      - name: Verify\n' +
    '        # continue-on-error: true is prose here\n' +
    '        run: echo verify\n';
  const parsed = parseYaml(lf, 'synthetic.yml');
  assert.deepEqual(
    parseYaml(lf.replace(/\n/g, '\r\n'), 'synthetic.yml'),
    parsed, 'CRLF workflow must parse identically');
  assert.deepEqual(
    parseYaml(lf.replace('steps:\n', 'steps:\r\n'),
      'synthetic.yml'),
    parsed, 'mixed LF/CRLF must parse identically');
  assert.equal(
    parsed.jobs.check.steps[0]['continue-on-error'],
    undefined, 'comment key must stay prose');
});

test('round27: YAML parser rejects C0/C1/DEL control characters', () => {
  // Round-27 rider: U+0001, U+001C, DEL U+007F and
  // U+009F inside a comment passed this parser
  // silently while PyYAML rejects each as
  // "unacceptable character", so a document GitHub
  // refuses whole read as clean here. The pre-parse
  // rejection now covers all C0 except tab/LF/
  // CR-before-LF, all C1 (NEL included, stricter than
  // YAML 1.2 printable #x85) and DEL, anywhere. The
  // range edges ride along so a narrowed class
  // cannot pass unnoticed.
  for (const [label, ch] of [
    ['U+0001', '\u0001'], ['U+001C', '\u001C'],
    ['DEL U+007F', '\u007F'], ['U+009F', '\u009F'],
    ['NUL U+0000', '\u0000'], ['U+0008', '\u0008'],
    ['U+000E', '\u000E'], ['U+001F', '\u001F'],
    ['U+0080', '\u0080']
  ]) {
    assert.throws(() => parseYaml(
      'jobs:\n  check:\n    steps:\n' +
      '      - name: Verify\n' +
      '        # comment' + ch + 'text\n' +
      '        run: echo verify\n', 'synthetic.yml'),
      /non-LF\/CRLF line-break or control character/,
      label + ' in a comment must fail closed');
    assert.throws(() => parseYaml(
      'name: a' + ch + 'b\n', 'synthetic.yml'),
      /non-LF\/CRLF line-break or control character/,
      label + ' inside a scalar must fail closed');
  }
  // Green controls: ordinary text (Arabic included),
  // tab where YAML allows it (inside a comment and a
  // scalar — never indentation, which stays rejected
  // above), and sound CRLF parsing identically to LF.
  assert.deepEqual(parseYaml(
    '# تعليق عادي\twith tab\nname: a\tb\nflag: true\n',
    'synthetic.yml'),
    { name: 'a\tb', flag: true },
    'tab in comment/scalar and Arabic text must parse');
  const crlf = 'jobs:\r\n  check:\r\n    # comment\r\n' +
    '    steps:\r\n      - run: echo hi\r\n';
  assert.deepEqual(parseYaml(crlf, 'synthetic.yml'),
    parseYaml(crlf.replace(/\r\n/g, '\n'), 'synthetic.yml'),
    'sound CRLF must parse identically to LF');
});

test('round28: YAML parser rejects U+FFFE/U+FFFF noncharacters', () => {
  // Round-28 rider: U+FFFE and U+FFFF are noncharacters
  // just past YAML 1.2 printable #xE000-#xFFFD; PyYAML
  // rejects each in a comment as "unacceptable
  // character #xfffe: special characters are not
  // allowed", yet they passed this parser silently.
  // The pre-parse rejection now covers both, anywhere.
  for (const [label, ch] of [
    ['U+FFFE', '\ufffe'], ['U+FFFF', '\uffff']
  ]) {
    assert.throws(() => parseYaml(
      'jobs:\n  check:\n    steps:\n' +
      '      - name: Verify\n' +
      '        # comment' + ch + 'text\n' +
      '        run: echo verify\n', 'synthetic.yml'),
      /non-LF\/CRLF line-break or control character/,
      label + ' in a comment must fail closed');
    assert.throws(() => parseYaml(
      'name: a' + ch + 'b\n', 'synthetic.yml'),
      /non-LF\/CRLF line-break or control character/,
      label + ' inside a scalar must fail closed');
  }
  // Green controls: sound CRLF parses identically to
  // LF, tab where YAML allows it (inside a comment and
  // a scalar) stays green, and U+FFFD — the printable
  // edge just below the noncharacters — is not
  // over-rejected.
  const crlf = 'jobs:\r\n  check:\r\n    # comment\r\n' +
    '    steps:\r\n      - run: echo hi\r\n';
  assert.deepEqual(parseYaml(crlf, 'synthetic.yml'),
    parseYaml(crlf.replace(/\r\n/g, '\n'), 'synthetic.yml'),
    'sound CRLF must parse identically to LF');
  assert.deepEqual(parseYaml(
    '# comment\twith tab and \ufffd\nname: a\tb\nflag: true\n',
    'synthetic.yml'),
    { name: 'a\tb', flag: true },
    'tab in comment/scalar and U+FFFD must parse');
});
