'use strict';
// Round-10 audit, CI/security batch (simple items 13 and 14;
// items 15/16 live in offline.test.js / round9-ci.test.js).
//
// Item 13 (tauri.conf.json surface): app.security keys were
// not pinned at all. The config was clean (csp only), but
// adding an inline `capabilities` grant, a wide
// `assetProtocol`, or `dangerousDisableAssetCspModification`
// would have passed every ACL/CSP gate while collapsing
// per-window least privilege silently. This gate pins
// Object.keys(app.security) to exactly ['csp'], plus the
// cheap equivalent surfaces around it: exact key sets for
// the top level, app, build (no devUrl / beforeBuildCommand
// smuggling a remote frontend or a build-time command),
// plugins (updater only), and each app.windows entry (no
// `url` loading a remote page, no `devtools`). Any new key
// anywhere in that surface fails here until reviewed.
//
// Item 14 (workflow surface): nothing enumerated the
// workflow files, and nothing forbade disabling jobs/steps.
// A third workflow would be seen by no scan; `if: false` on
// a verify/cleanup step or `continue-on-error: true` on the
// check job would pass green; and deleting `node --test`
// from the npm `check` script would disable the very tests
// that guard it. This gate therefore:
//   - enumerates .github/workflows exactly {build.yml,
//     codeql.yml} — a new/renamed/nested entry fails;
//   - collects every `if` / `continue-on-error` key from the
//     PARSED workflows (job level and step level, plus a
//     generic walk so a conditional key hiding anywhere
//     else — inside `with:`, a matrix entry, top level —
//     is reported, not skipped) and requires the multiset
//     to equal the exact allowlist below, entry for entry.
//     The only legitimate conditionals today are the
//     per-platform matrix guards, the tag-only version
//     check, the push-tag guard on sign/publish, and the
//     one documented non-blocking npm audit. Changing an
//     allowed value, moving it to another step, or adding
//     any other conditional fails until this list is
//     reviewed and updated in the same change;
//   - pins an independent `node --test "tests/*.test.js"`
//     step in the check job of build.yml (added round 10),
//     so the suite runs in CI even if the npm `check`
//     script loses its node --test half. This assertion
//     reads only the workflow — package.json is irrelevant
//     to it by construction.
//
// Parsing uses the same strict YAML-subset parser as
// round6-ci.test.js, copied verbatim below (test files do
// not export helpers; keep the two copies in sync). It
// fails closed on spellings outside the subset — a quoted
// 'if': key, `if : false`, anchors/aliases — so a
// conditional cannot hide behind YAML syntax this gate
// cannot read; shell `if` inside run: blocks and comments
// are values/text, never keys, and are not flagged.
//
// What this does NOT prove: the first real CI/tag run, or
// repo settings that live outside the files (branch
// protection, tag ruleset) — those need GitHub itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// ------------------------------------------------------------------
// Strict YAML-subset parser (verbatim copy from round6-ci.test.js;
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

  // Block scalar (|, |-, >, >-): raw lines indented deeper than the
  // owning key. Content is taken verbatim (comments and # included).
  function parseBlockScalar(style, keyIndent, lineNo) {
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
    let body = style.startsWith('>')
      ? lines.join(' ').replace(/ {2,}/g, ' ')
      : lines.join('\n');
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
const tauriConf = JSON.parse(read('src-tauri/tauri.conf.json'));

// ------------------------------------------------------------------
// Item 13: tauri.conf.json key surface is pinned exactly
// ------------------------------------------------------------------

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
      'app surface; review it in this gate first');
  }
}

function tauriConfProblems(conf) {
  const problems = [];
  if (!conf || typeof conf !== 'object' || Array.isArray(conf)) {
    return ['tauri.conf.json is not an object'];
  }
  exactKeys(conf, 'tauri.conf.json',
    ['$schema', 'app', 'build', 'bundle', 'identifier',
      'plugins', 'productName', 'version'], problems);
  exactKeys(conf.app, 'app',
    ['macOSPrivateApi', 'security', 'windows',
      'withGlobalTauri'], problems);
  // The round-10 item itself, in file order, not sorted: the
  // ONLY security key is csp. An inline `capabilities`
  // grant, an `assetProtocol` scope, or
  // `dangerousDisableAssetCspModification` landing here
  // would bypass the per-window ACL files and the CSP gate.
  const security = conf.app && conf.app.security;
  if (!security || typeof security !== 'object' ||
      Array.isArray(security)) {
    problems.push('app.security is missing or not an object');
  } else {
    if (JSON.stringify(Object.keys(security)) !==
        JSON.stringify(['csp'])) {
      problems.push('app.security keys must be exactly ' +
        "['csp'], found [" + Object.keys(security).join(', ') +
        '] — inline capabilities / assetProtocol / CSP-' +
        'injection switches must be reviewed in this gate');
    }
    if (typeof security.csp !== 'string' || security.csp === '') {
      problems.push('app.security.csp must be a non-empty string');
    }
  }
  // build: frontendDist only — no devUrl (remote frontend)
  // and no beforeBuildCommand/beforeDevCommand (arbitrary
  // command at build/dev time) can appear unreviewed.
  exactKeys(conf.build, 'build', ['frontendDist'], problems);
  if (conf.build && conf.build.frontendDist !== '../src') {
    problems.push("build.frontendDist must be exactly '../src', " +
      'found ' + JSON.stringify(conf.build.frontendDist));
  }
  // plugins: updater only — a shell/fs/http plugin config
  // cannot appear unreviewed.
  exactKeys(conf.plugins, 'plugins', ['updater'], problems);
  // The one configured window: exact key set, so `url`
  // (remote page in the widget webview) or `devtools`
  // cannot appear unreviewed. The settings window is built
  // in Rust and governed by its capability file.
  const windows = conf.app && conf.app.windows;
  if (!Array.isArray(windows) || windows.length !== 1) {
    problems.push('app.windows must contain exactly the one ' +
      'widget window');
  } else {
    exactKeys(windows[0], 'app.windows[0]',
      ['alwaysOnBottom', 'decorations', 'focus', 'height',
        'label', 'minHeight', 'minWidth', 'resizable',
        'shadow', 'skipTaskbar', 'title', 'transparent',
        'visibleOnAllWorkspaces', 'width'], problems);
    if (windows[0].label !== 'main') {
      problems.push("app.windows[0].label must be 'main', found " +
        JSON.stringify(windows[0].label));
    }
  }
  return problems;
}

test('tauri.conf.json: app.security keys are exactly [csp] (round 10)', () => {
  assert.deepEqual(Object.keys(tauriConf.app.security), ['csp'],
    'app.security must contain csp and nothing else');
  assert.deepEqual(tauriConfProblems(tauriConf), [],
    'tauri.conf.json key surface drifted from the reviewed set');
});

test('tauri.conf.json gate catches widened surface (synthetic)', () => {
  assert.deepEqual(tauriConfProblems(structuredClone(tauriConf)), [],
    'unmutated clone must pass');
  const mutations = [
    ['inline capabilities grant', (c) => {
      c.app.security.capabilities = ['main-capability'];
    }, 'app.security'],
    ['wide assetProtocol', (c) => {
      c.app.security.assetProtocol = { enable: true, scope: ['**'] };
    }, 'app.security'],
    ['CSP injection disabled', (c) => {
      c.app.security.dangerousDisableAssetCspModification = true;
    }, 'app.security'],
    ['csp removed', (c) => { delete c.app.security.csp; },
      'app.security'],
    ['csp null', (c) => { c.app.security.csp = null; },
      'app.security.csp'],
    ['devUrl remote frontend', (c) => {
      c.build.devUrl = 'https://example.invalid';
    }, 'build'],
    ['beforeBuildCommand', (c) => {
      c.build.beforeBuildCommand = 'echo hi';
    }, 'build'],
    ['frontendDist moved', (c) => {
      c.build.frontendDist = 'https://example.invalid';
    }, 'frontendDist'],
    ['extra plugin', (c) => { c.plugins.shell = {}; }, 'plugins'],
    ['window url', (c) => {
      c.app.windows[0].url = 'https://example.invalid';
    }, 'app.windows[0]'],
    ['window devtools', (c) => { c.app.windows[0].devtools = true; },
      'app.windows[0]'],
    ['second configured window', (c) => {
      c.app.windows.push({ label: 'extra' });
    }, 'app.windows'],
    ['app trayIcon', (c) => { c.app.trayIcon = {}; }, 'app keys'],
    ['unknown top-level key', (c) => { c.extra = {}; },
      'tauri.conf.json keys']
  ];
  for (const [label, mutate, needle] of mutations) {
    const conf = structuredClone(tauriConf);
    mutate(conf);
    const problems = tauriConfProblems(conf);
    assert.ok(problems.some((p) => p.includes(needle)),
      label + ' must fail the gate, got: ' + problems.join('; '));
  }
});

// ------------------------------------------------------------------
// Item 14a: workflow files are exactly {build.yml, codeql.yml}
// ------------------------------------------------------------------

function workflowFileProblems(names) {
  const actual = [...names].sort();
  const expected = ['build.yml', 'codeql.yml'];
  if (JSON.stringify(actual) === JSON.stringify(expected)) return [];
  return ['.github/workflows must contain exactly [' +
    expected.join(', ') + '], found [' + actual.join(', ') +
    '] — a new/renamed/nested workflow is seen by no scan ' +
    'until it is reviewed into every CI gate'];
}

test('workflows directory is exactly build.yml + codeql.yml (round 10)', () => {
  // Every entry, files and directories alike: a nested
  // directory or a stray file is drift, not decoration.
  const names = fs.readdirSync(path.join(root, '.github', 'workflows'));
  assert.deepEqual(workflowFileProblems(names), [],
    'workflow enumeration drifted');
  // Synthetic: third workflow, rename, missing file, nesting.
  for (const bad of [
    ['build.yml', 'codeql.yml', 'release.yml'],
    ['build.yaml', 'codeql.yml'],
    ['build.yml'],
    ['build.yml', 'codeql.yml', 'nested'],
    []
  ]) {
    assert.ok(workflowFileProblems(bad).length > 0,
      'enumeration must fail for: ' + bad.join(','));
  }
  assert.deepEqual(
    workflowFileProblems(['codeql.yml', 'build.yml']), [],
    'order alone must not false-positive');
});

// ------------------------------------------------------------------
// Item 14b: if / continue-on-error only at allowlisted positions
// ------------------------------------------------------------------

const CONDITIONAL_KEYS = ['if', 'continue-on-error'];

// Canonical entries for every conditional key at job or step
// level, plus the paths of any conditional key found
// ANYWHERE else in the parsed structure (inside `with:`, a
// matrix entry, the top level…) — those are stray by
// definition: GitHub only honours job/step conditionals, so
// one elsewhere is either dead config hiding intent or a
// spelling this gate must review, never a silent pass.
function collectConditionals(file, workflow) {
  const entries = [];
  const accounted = new Set();
  const jobs = (workflow && typeof workflow === 'object' &&
    workflow.jobs && typeof workflow.jobs === 'object')
    ? workflow.jobs : {};
  for (const [jobName, job] of Object.entries(jobs)) {
    if (!job || typeof job !== 'object') continue;
    for (const key of CONDITIONAL_KEYS) {
      if (key in job) {
        accounted.add('jobs.' + jobName + '.' + key);
        entries.push(file + ' jobs.' + jobName + ' ' + key +
          ' = ' + JSON.stringify(job[key]));
      }
    }
    const steps = Array.isArray(job.steps) ? job.steps : [];
    steps.forEach((step, i) => {
      if (!step || typeof step !== 'object') return;
      const id = step.name ||
        (typeof step.uses === 'string'
          ? step.uses.split('@')[0] : 'step[' + i + ']');
      for (const key of CONDITIONAL_KEYS) {
        if (key in step) {
          accounted.add('jobs.' + jobName + '.steps[' + i +
            '].' + key);
          entries.push(file + ' jobs.' + jobName + ' step ' +
            JSON.stringify(id) + ' ' + key + ' = ' +
            JSON.stringify(step[key]));
        }
      }
    });
  }
  const stray = [];
  (function walk(node, trail) {
    if (Array.isArray(node)) {
      node.forEach((v, i) => walk(v, trail + '[' + i + ']'));
    } else if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        const here = trail ? trail + '.' + k : k;
        if (CONDITIONAL_KEYS.includes(k) && !accounted.has(here)) {
          stray.push(file + ' stray conditional key at ' + here +
            ' = ' + JSON.stringify(v));
        }
        walk(v, here);
      }
    }
  })(workflow, '');
  return { entries, stray };
}

function conditionalProblems(file, workflow, allowlist) {
  const { entries, stray } = collectConditionals(file, workflow);
  const problems = [...stray];
  const remaining = new Map();
  for (const e of allowlist) {
    remaining.set(e, (remaining.get(e) || 0) + 1);
  }
  for (const e of entries) {
    if ((remaining.get(e) || 0) > 0) {
      remaining.set(e, remaining.get(e) - 1);
    } else {
      problems.push('unallowlisted conditional: ' + e +
        ' — disabling a job/step needs review in this gate');
    }
  }
  for (const [e, n] of remaining) {
    for (let i = 0; i < n; i++) {
      problems.push('allowlisted conditional missing or ' +
        'changed: ' + e);
    }
  }
  return problems;
}

// The exact legitimate conditionals, counted from the real
// files (round 10). Per-platform matrix guards in check/
// build, the tag-only version check, the push-tag guard on
// sign/publish, and ONE continue-on-error: the documented
// non-blocking npm audit (promote it to blocking by
// deleting that entry here and in build.yml together).
// codeql.yml has none, and must stay that way.
const UBUNTU = '"matrix.platform == \'ubuntu-latest\'"';
const PUSH_TAG =
  '"github.event_name == \'push\' && ' +
  'startsWith(github.ref, \'refs/tags/v\')"';
const BUILD_CONDITIONALS = [
  'build.yml jobs.check step "actions/setup-node" if = ' + UBUNTU,
  'build.yml jobs.check step "Install signer CLI only (from lockfile, no scripts)" if = ' + UBUNTU,
  'build.yml jobs.check step "Signer fixture (throwaway key, sign + verify)" if = ' + UBUNTU,
  'build.yml jobs.check step "Frontend syntax + unit tests" if = ' +
    UBUNTU,
  'build.yml jobs.check step ' +
    '"Unit tests (node --test, independent step)" if = ' + UBUNTU,
  'build.yml jobs.check step ' +
    '"npm audit (non-blocking until first clean CI run)" if = ' +
    UBUNTU,
  'build.yml jobs.check step ' +
    '"npm audit (non-blocking until first clean CI run)" ' +
    'continue-on-error = true',
  'build.yml jobs.check step ' +
    '"Tag matches app version (tag builds only)" if = ' +
    '"matrix.platform == \'ubuntu-latest\' && ' +
    'startsWith(github.ref, \'refs/tags/v\')"',
  'build.yml jobs.check step ' +
    '"Install Tauri Linux deps (for cargo check/test)" if = ' +
    UBUNTU,
  'build.yml jobs.check step "cargo fmt --check" if = ' + UBUNTU,
  'build.yml jobs.build step ' +
    '"Install Tauri Linux deps (Linux build)" if = ' + UBUNTU,
  'build.yml jobs.build step "Self-test + UI test (Windows)" if = ' +
    '"matrix.platform == \'windows-latest\'"',
  'build.yml jobs.build step "Self-test + UI test (macOS)" if = ' +
    '"matrix.platform == \'macos-latest\'"',
  'build.yml jobs.build step "Self-test + UI test (Linux)" if = ' +
    UBUNTU,
  'build.yml jobs.build step "Upload portable exe (Windows)" if = ' +
    '"matrix.platform == \'windows-latest\'"',
  'build.yml jobs.build step "Upload Windows installer" if = ' +
    '"matrix.platform == \'windows-latest\'"',
  'build.yml jobs.build step "Upload Linux AppImage + deb" if = ' +
    UBUNTU,
  'build.yml jobs.build step ' +
    '"Archive macOS app bundle (unsigned updater artifact)" if = ' +
    '"matrix.platform == \'macos-latest\'"',
  'build.yml jobs.build step "Upload macOS DMG + app archive" if = ' +
    '"matrix.platform == \'macos-latest\'"',
  // Per-platform build gate (Ahmed, 23 Dec 2026): build
  // runs despite a sibling check leg failing/cancelling;
  // each leg's own marker download is the real gate.
  'build.yml jobs.build if = "${{ !cancelled() }}"',
  'build.yml jobs.sign if = ' + PUSH_TAG,
  'build.yml jobs.publish if = ' + PUSH_TAG
];

test('workflows: if/continue-on-error only at allowlisted spots', () => {
  assert.deepEqual(
    conditionalProblems('build.yml', buildWf, BUILD_CONDITIONALS),
    [], 'build.yml conditionals drifted from the exact allowlist');
  assert.deepEqual(
    conditionalProblems('codeql.yml', codeqlWf, []),
    [], 'codeql.yml must have no if/continue-on-error at all');
});

test('conditional gate catches disabling spellings (synthetic)', () => {
  const parse = (text) => parseYaml(text, 'synthetic.yml');
  const problemsFor = (text, allowlist) =>
    conditionalProblems('synthetic.yml', parse(text), allowlist || []);
  // if: false on a verify step — the exact round-10 hole.
  assert.ok(problemsFor(
    'jobs:\n  check:\n    steps:\n' +
    '      - name: Verify signatures\n        if: false\n' +
    '        run: echo verify\n')
    .some((p) => p.includes('"Verify signatures" if = false')),
    'if: false on a step must fail');
  // continue-on-error at job level and on a cleanup step.
  assert.ok(problemsFor(
    'jobs:\n  check:\n    continue-on-error: true\n' +
    '    steps:\n      - run: echo hi\n')
    .some((p) => p.includes('jobs.check continue-on-error = true')),
    'job-level continue-on-error must fail');
  assert.ok(problemsFor(
    'jobs:\n  sign:\n    steps:\n' +
    '      - name: Clear release-assets\n' +
    '        continue-on-error: true\n        run: rm -rf x\n')
    .some((p) => p.includes('continue-on-error = true')),
    'step continue-on-error must fail');
  // Expression spellings of the same disabling.
  assert.ok(problemsFor(
    'jobs:\n  check:\n    steps:\n      - name: Tests\n' +
    '        if: ${{ false }}\n        run: echo hi\n')
    .some((p) => p.includes('unallowlisted conditional')),
    'if: ${{ false }} must fail');
  // Flow-mapping step: parsed as a step object, still caught.
  assert.ok(problemsFor(
    'jobs:\n  check:\n    steps:\n' +
    '      - {name: Verify, if: false}\n')
    .some((p) => p.includes('"Verify" if = false')),
    'flow-mapping if must fail');
  // An allowed conditional whose VALUE changed (sign guard
  // weakened to always-run) is both unexpected and missing.
  const weakened = problemsFor(
    'jobs:\n  sign:\n    if: true\n    steps:\n' +
    '      - run: echo sign\n',
    ['synthetic.yml jobs.sign if = ' + PUSH_TAG]);
  assert.ok(weakened.some((p) => p.includes('unallowlisted')) &&
    weakened.some((p) => p.includes('missing or changed')),
    'weakened sign guard must fail both ways: ' + weakened.join('; '));
  // A conditional key hiding outside job/step level is stray.
  assert.ok(problemsFor(
    'jobs:\n  check:\n    steps:\n' +
    '      - uses: actions/checkout@abc\n        with:\n' +
    '          if: something\n')
    .some((p) => p.includes('stray conditional key')),
    'if inside with: must fail as stray');
  assert.ok(problemsFor(
    'name: X\nif: false\njobs:\n  check:\n    steps:\n' +
    '      - run: echo hi\n')
    .some((p) => p.includes('stray conditional key')),
    'top-level if must fail as stray');
  // Spellings outside the parser subset fail CLOSED (throw),
  // never pass unread: quoted key, space before the colon.
  assert.throws(() => parse(
    "jobs:\n  check:\n    steps:\n      - name: Verify\n" +
    "        'if': false\n        run: echo hi\n"),
    'quoted if key must fail closed');
  assert.throws(() => parse(
    'jobs:\n  check:\n    steps:\n      - name: Verify\n' +
    '        if : false\n        run: echo hi\n'),
    'if : false must fail closed');
  // Not conditionals: shell if inside a run block, and a
  // comment mentioning if: — neither is a YAML key.
  assert.deepEqual(problemsFor(
    'jobs:\n  check:\n    steps:\n' +
    '      # if: false in a comment is prose\n' +
    '      - name: Shell\n        run: |\n' +
    '          if [ -f x ]; then echo "if: false"; fi\n'), [],
    'shell if / comment must not false-positive');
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

// ------------------------------------------------------------------
// Item 14c: node --test is an independent CI step in build.yml
// ------------------------------------------------------------------

const NODE_TEST_RUN = 'node --test "tests/*.test.js"';
const NODE_TEST_STEP = 'Unit tests (node --test, independent step)';

function nodeTestStepProblems(workflow) {
  const problems = [];
  const check = workflow && workflow.jobs && workflow.jobs.check;
  const steps = check && Array.isArray(check.steps) ? check.steps : [];
  if (steps.length === 0) {
    return ['build.yml jobs.check has no steps'];
  }
  const matches = steps.filter((s) => s && s.run === NODE_TEST_RUN);
  if (matches.length !== 1) {
    problems.push('build.yml check job must contain exactly one ' +
      'independent step running ' + NODE_TEST_RUN + ', found ' +
      matches.length + ' — deleting node --test from the npm ' +
      'check script must not disable the suite in CI');
    return problems;
  }
  const step = matches[0];
  if (step.name !== NODE_TEST_STEP) {
    problems.push('node --test step must be named ' +
      JSON.stringify(NODE_TEST_STEP) + ', found ' +
      JSON.stringify(step.name));
  }
  if (step.if !== "matrix.platform == 'ubuntu-latest'") {
    problems.push('node --test step if must be exactly the ' +
      'ubuntu matrix guard, found ' + JSON.stringify(step.if));
  }
  if ('continue-on-error' in step) {
    problems.push('node --test step must not carry ' +
      'continue-on-error');
  }
  const at = steps.indexOf(step);
  const setupAt = steps.findIndex((s) => s &&
    typeof s.uses === 'string' &&
    s.uses.startsWith('actions/setup-node@'));
  if (setupAt < 0 || setupAt > at) {
    problems.push('node --test step must run after the ' +
      'setup-node step in the check job');
  }
  return problems;
}

test('build.yml runs node --test as an independent step (round 10)', () => {
  // Reads only the workflow: even if package.json's check
  // script lost its node --test half tomorrow, this step —
  // and this gate — still run the suite in CI.
  assert.deepEqual(nodeTestStepProblems(buildWf), [],
    'independent node --test step drifted');
});

test('node --test step gate catches removal/weakening (synthetic)', () => {
  assert.deepEqual(
    nodeTestStepProblems(structuredClone(buildWf)), [],
    'unmutated clone must pass');
  const mutations = [
    ['step removed', (wf) => {
      wf.jobs.check.steps = wf.jobs.check.steps
        .filter((s) => s.run !== NODE_TEST_RUN);
    }],
    ['command narrowed to one file', (wf) => {
      wf.jobs.check.steps.find((s) => s.run === NODE_TEST_RUN)
        .run = 'node --test tests/offline.test.js';
    }],
    ['step disabled with if: false', (wf) => {
      wf.jobs.check.steps.find((s) => s.run === NODE_TEST_RUN)
        .if = false;
    }],
    ['step made non-blocking', (wf) => {
      wf.jobs.check.steps.find((s) => s.run === NODE_TEST_RUN)
        ['continue-on-error'] = true;
    }],
    ['step duplicated', (wf) => {
      const s = wf.jobs.check.steps
        .find((x) => x.run === NODE_TEST_RUN);
      wf.jobs.check.steps.push(structuredClone(s));
    }],
    ['step moved before setup-node', (wf) => {
      const steps = wf.jobs.check.steps;
      const at = steps.findIndex((s) => s.run === NODE_TEST_RUN);
      const [s] = steps.splice(at, 1);
      steps.unshift(s);
    }]
  ];
  for (const [label, mutate] of mutations) {
    const wf = structuredClone(buildWf);
    mutate(wf);
    assert.ok(nodeTestStepProblems(wf).length > 0,
      label + ' must fail the gate');
  }
});
