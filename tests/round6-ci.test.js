'use strict';
// Round-6 audit, CI/config batch. Three layers, no new dependency:
//
// 1. A strict YAML-subset parser (below) parses build.yml,
//    codeql.yml and dependabot.yml for real — indentation, duplicate
//    keys, tabs, anchors and unterminated quotes/flows are errors —
//    and the security structure (SHA pins, persist-credentials,
//    least-privilege permissions, secret separation) is asserted on
//    the PARSED structure, not on text anchors. The subset covers
//    exactly what these three files use; anything outside it fails
//    loudly instead of being silently misread, which is the point:
//    a workflow edit this parser cannot read needs a human review
//    of this test, not a silent pass.
//
// 2. The embedded CI scripts are EXECUTED against simulated
//    fixtures in a temp dir: signature verification with a throwaway
//    Ed25519 keypair minted here (no real secret anywhere),
//    latest.json generation, asset collection, SHA256SUMS, the
//    tag/version guard, the macOS archive step, the sign step's
//    missing-secret guard, and draft cleanup against a mock `gh`.
//    Valid cases must pass; tampered/wrong-version/stale cases must
//    fail. This still does not prove the first real tag run (real
//    Tauri CLI signatures, real gh) — only that the script logic
//    does what the workflow comments claim.
//
// 3. Pin linkage: package.json engines / Cargo.toml rust-version
//    must equal the exact Node/Rust pins in build.yml, and
//    requireSignedVersion must stay enabled while CI signs with
//    --app-version (round-6 medium 8, config half).
//
// Execution tests need bash (CI runs them on ubuntu). On a machine
// without bash they skip with a stated reason — except under CI,
// where a missing bash is a failure, never a silent skip.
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
// Strict YAML-subset parser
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

const buildText = read('.github/workflows/build.yml');
const codeqlText = read('.github/workflows/codeql.yml');
const dependabotText = read('.github/dependabot.yml');
const build = parseYaml(buildText, 'build.yml');
const codeql = parseYaml(codeqlText, 'codeql.yml');
const dependabot = parseYaml(dependabotText, 'dependabot.yml');
const tauriConf = JSON.parse(read('src-tauri/tauri.conf.json'));
const packageJson = JSON.parse(read('package.json'));

// Walk every string in a parsed structure with its path.
function walkStrings(node, trail, out) {
  if (typeof node === 'string') out.push([trail, node]);
  else if (Array.isArray(node)) node.forEach((v, i) => walkStrings(v, trail + '[' + i + ']', out));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) walkStrings(v, trail ? trail + '.' + k : k, out);
  }
  return out;
}

// Round-9 simple item 2: GitHub expression context/property
// names are case-insensitive, so Secrets.X / Secrets['X'] /
// Secrets[expr] / Github.Token / toJSON(Secrets) are the same
// secret references as their lowercase forms. The parsed-
// structure scan below must see every spelling, not just
// 'secrets.' — otherwise a mixed-case reference in any job
// passes the secret-separation gate unseen.
function hasSecretRef(value) {
  return /\bsecrets\s*[.[]/i.test(value)
    || /\bgithub\s*(?:\.\s*token\b|\[\s*['"]token['"]\s*\])/i.test(value)
    || /\btoJSON\s*\(\s*(?:secrets|github)\b/i.test(value);
}

function allSteps(workflow) {
  const steps = [];
  for (const [jobName, job] of Object.entries(workflow.jobs)) {
    for (const step of job.steps) steps.push({ jobName, job, step });
  }
  return steps;
}

function stepRun(workflow, jobName, stepName) {
  const step = workflow.jobs[jobName].steps.find((s) => s.name === stepName);
  assert.ok(step, 'step not found: ' + jobName + ' / ' + stepName);
  assert.equal(typeof step.run, 'string', stepName + ' has no run script');
  return step.run;
}

// ------------------------------------------------------------------
// 1. YAML parse + parsed-structure security assertions
// ------------------------------------------------------------------

test('workflows and dependabot parse as YAML with the expected shape', () => {
  assert.equal(build.name, 'Build');
  assert.deepEqual(build.on.push.branches, ['main']);
  assert.deepEqual(build.on.push.tags, ['v*']);
  assert.ok('pull_request' in build.on && 'workflow_dispatch' in build.on);
  assert.ok(!('pull_request_target' in build.on),
    'pull_request_target would run untrusted code with secrets');
  assert.deepEqual(Object.keys(build.jobs), ['check', 'build', 'sign', 'publish']);
  assert.deepEqual(build.jobs.check.strategy.matrix.platform,
    ['ubuntu-latest', 'windows-latest', 'macos-latest']);
  // Round-8 suspected item: sign/publish are push-only, so a
  // manual dispatch from a tag ref can never sign or publish.
  assert.equal(build.jobs.sign.if,
    "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')");
  assert.equal(build.jobs.publish.if,
    "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')");
  assert.equal(build.jobs.publish.needs, 'sign');

  assert.equal(codeql.name, 'CodeQL');
  assert.equal(codeql.on.schedule[0].cron, '27 4 * * 1');
  assert.deepEqual(
    codeql.jobs.analyze.strategy.matrix.include.map((m) => m.language),
    ['javascript-typescript', 'rust', 'actions']);

  assert.equal(dependabot.version, 2);
  assert.deepEqual(dependabot.updates.map((u) => u['package-ecosystem']),
    ['github-actions', 'npm', 'cargo']);
  for (const u of dependabot.updates) {
    assert.equal(u.schedule.interval, 'weekly');
    assert.equal(u.cooldown['default-days'], 5);
    assert.equal(u['open-pull-requests-limit'], 5);
  }
});

test('YAML parser is strict: tabs, duplicate keys, bad indent, anchors, open quotes', () => {
  assert.throws(() => parseYaml('a:\n\tb: 1\n', 'x'), /tab indentation/);
  assert.throws(() => parseYaml('a: 1\na: 2\n', 'x'), /duplicate key/);
  assert.throws(() => parseYaml('a:\n  b: 1\n c: 2\n', 'x'), /inconsistent indentation/);
  assert.throws(() => parseYaml('a: &anchor 1\n', 'x'), /outside the supported subset/);
  assert.throws(() => parseYaml("a: 'open\n", 'x'), /unterminated quote/);
  assert.throws(() => parseYaml('a: [main\n', 'x'), /unterminated flow/);
  assert.throws(() => parseYaml('a: 1\n- stray\n', 'x'), /trailing content/);
  // And the subset it claims to support actually round-trips.
  assert.deepEqual(
    parseYaml('on:\n  push:\n    branches: [main, "release/*"]\nflag: true\nn: 5\n', 'x'),
    { on: { push: { branches: ['main', 'release/*'] } }, flag: true, n: 5 });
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

test('least privilege on the parsed structure: one write job, read everywhere else', () => {
  assert.deepEqual(build.permissions, { contents: 'read' });
  assert.deepEqual(codeql.permissions, { contents: 'read' });
  assert.deepEqual(build.jobs.sign.permissions, { contents: 'read' });
  assert.deepEqual(build.jobs.publish.permissions, { contents: 'write' });
  assert.ok(!build.jobs.check.permissions && !build.jobs.build.permissions,
    'check/build inherit the top-level read-only permissions');
  // Exactly one contents:write anywhere in either workflow.
  for (const [label, wf] of [['build', build], ['codeql', codeql]]) {
    const writes = walkStrings(wf, '', []).filter(([, v]) => v === 'write');
    assert.equal(writes.length, label === 'build' ? 1 : 1,
      label + ' write grants: ' + JSON.stringify(writes));
  }
  assert.equal(codeql.jobs.analyze.permissions['security-events'], 'write');
  assert.equal(codeql.jobs.analyze.permissions.contents, 'read');
});

test('every action SHA-pinned and every checkout drops credentials (parsed)', () => {
  for (const [label, wf] of [['build', build], ['codeql', codeql]]) {
    const steps = allSteps(wf);
    assert.ok(steps.length > 0, label + ' has no steps (parse broken?)');
    for (const { jobName, step } of steps) {
      if (!step.uses) continue;
      assert.match(step.uses, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/,
        label + '/' + jobName + ' action not SHA-pinned: ' + step.uses);
      if (step.uses.startsWith('actions/checkout@')) {
        assert.equal(step.with['persist-credentials'], false,
          label + '/' + jobName + ' checkout must not persist credentials');
      }
    }
  }
  // Publish never checks out the repo at all.
  assert.ok(!build.jobs.publish.steps.some((s) => s.uses && s.uses.startsWith('actions/checkout@')),
    'publish job must not check out code');
});

test('secret separation on the parsed structure: key only in the sign step', () => {
  const refs = walkStrings(build, '', [])
    .filter(([, v]) => hasSecretRef(v))
    .map(([trail, v]) => trail + ' = ' + v);
  assert.deepEqual(refs.sort(), [
    'jobs.publish.steps[1].env.GH_TOKEN = ${{ secrets.GITHUB_TOKEN }}',
    'jobs.sign.steps[8].env.TAURI_SIGNING_PRIVATE_KEY = ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}',
    'jobs.sign.steps[8].env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}'
  ].sort(), 'secrets may exist only in the sign step env (+ publish GH_TOKEN)');
  assert.deepEqual(walkStrings(codeql, '', []).filter(([, v]) => hasSecretRef(v)), [],
    'codeql must reference no secrets');
  // Round-9 simple item 2: the scan itself catches mixed-case
  // spellings (synthetic strings, not workflow content).
  for (const synthetic of [
    '${{ Secrets.SOME_NEW_SECRET }}',
    "${{ Secrets['SOME_NEW_SECRET'] }}",
    '${{ Secrets[matrix.name] }}',
    '${{ Github.Token }}',
    "${{ Github['Token'] }}",
    '${{ toJSON(Secrets) }}'
  ]) {
    assert.ok(hasSecretRef(synthetic),
      'mixed-case secret reference not seen: ' + synthetic);
  }
  assert.ok(!hasSecretRef('no secrets in this job'),
    'the plain word secrets is not a reference');
  assert.ok(!hasSecretRef('${{ github.ref }}'),
    'github.ref is not a secret reference');
  // The verify step (right after sign) carries no env at all.
  const verify = build.jobs.sign.steps.find((s) => s.name && s.name.startsWith('Verify updater'));
  assert.ok(verify && !verify.env, 'verify step must have no environment');
});

// ------------------------------------------------------------------
// 3. Pin linkage + requireSignedVersion (medium 8, config half)
// ------------------------------------------------------------------

test('engines/rust-version mirror the exact CI pins (Node 24.22.1, Rust 1.100.1)', () => {
  assert.equal(packageJson.engines.node, '24.22.1',
    'engines.node must be the exact pin, no range');
  const cargoToml = read('src-tauri/Cargo.toml');
  const rustVersion = cargoToml.match(/^rust-version = "([^"]+)"/m);
  assert.ok(rustVersion, 'Cargo.toml rust-version missing');
  assert.equal(rustVersion[1], '1.100.1');

  const nodePins = allSteps(build)
    .filter(({ step }) => step.uses && step.uses.startsWith('actions/setup-node@'))
    .map(({ step }) => step.with['node-version']);
  assert.ok(nodePins.length >= 3, 'expected setup-node in check/build/sign');
  for (const pin of nodePins) assert.equal(pin, packageJson.engines.node);

  const rustPins = allSteps(build)
    .filter(({ step }) => step.uses && step.uses.startsWith('dtolnay/rust-toolchain@'))
    .map(({ step }) => step.with.toolchain);
  assert.equal(rustPins.length, 2, 'check + build pin the toolchain');
  for (const pin of rustPins) assert.equal(pin, rustVersion[1]);

  // The round-6 completeness finding (stale header comment claiming
  // the pins live only in build.yml) stays fixed. Round-8 simple
  // item 6 corrected the wording further: engines.node mirrors the
  // Node pin exactly, but Cargo.toml rust-version is a minimum
  // (MSRV), not an exact pin — the old 'mirror these exact pins'
  // claim for both must not come back.
  assert.ok(buildText.includes('mirrors the Node pin exactly'));
  assert.ok(buildText.includes('minimum (MSRV)'));
  assert.ok(!buildText.includes('mirror these exact pins'));
  assert.ok(!buildText.includes('outside this batch'));
});

test('requireSignedVersion on, and CI signs the version it announces', () => {
  // Locked tauri-plugin-updater 2.14.1 reads version: from the
  // signature trusted comment and rejects a missing/mismatched one
  // when this is true. Safe for the first release: no earlier
  // release was ever signed without a version, and every CI
  // signature carries --app-version from the tag — the same string
  // latest.json announces. Execution proof is in the fixture tests
  // below (missing version and wrong version both fail verify).
  assert.equal(tauriConf.plugins.updater.requireSignedVersion, true);
  const sign = stepRun(build, 'sign', 'Sign updater artifacts');
  assert.ok(sign.includes('version="${GITHUB_REF_NAME#v}"'));
  assert.ok(sign.includes('tauri signer sign --app-version "$version"'));
  const manifest = stepRun(build, 'sign', 'Generate latest.json');
  assert.ok(manifest.includes('version = tag[1:] if tag.startswith("v") else tag'),
    'latest.json version must derive from the same tag');
});

test('fetch mock-server seam does not exist yet (documented, not faked)', () => {
  // fetch_month is Rust (src-tauri/src/aladhan.rs) behind a hardcoded
  // https HOST with a same-host redirect policy; there is no JS
  // fetch logic and no base-URL/env seam a local mock server could
  // target without changing app code (outside this batch's
  // ownership). This test pins that fact: if a seam is ever added,
  // it fails here and a real mock-server test must replace it.
  const aladhan = read('src-tauri/src/aladhan.rs');
  assert.ok(aladhan.includes('const HOST: &str = "https://api.aladhan.com";'));
  assert.ok(!aladhan.includes('env::var'),
    'a host env seam appeared — add the mock-server fetch test now');
});

// ------------------------------------------------------------------
// 2. Execute the embedded CI scripts on simulated fixtures
// ------------------------------------------------------------------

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
    cwd,
    env: { ...clean, ...env },
    encoding: 'utf8',
    timeout: 60000
  });
}

function tmpFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meeqat-round6-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Throwaway minisign-shaped signing, exactly the box format the CI
// verify step (and Tauri) uses. Keypair is minted per test run and
// never leaves the temp dir; no real secret is involved.
function mintSigner() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const rawKey = spki.subarray(spki.length - 32);
  const keyId = Buffer.from('0123456789abcdef', 'hex');
  const pubkeyBox =
    'untrusted comment: minisign public key: ' + keyId.toString('hex').toUpperCase() + '\n' +
    Buffer.concat([Buffer.from('Ed'), keyId, rawKey]).toString('base64') + '\n';
  return {
    privateKey,
    keyId,
    pubkeyB64: Buffer.from(pubkeyBox).toString('base64'),
    sign(fileBytes, name, version, opts = {}) {
      const key = opts.privateKey || privateKey;
      const kid = opts.keyId || keyId;
      const digest = crypto.createHash('blake2b512').update(fileBytes).digest();
      const signature = crypto.sign(null, digest, key);
      const trusted = 'timestamp:1700000000\tfile:' + name +
        (version ? '\tversion:' + version : '');
      const global = crypto.sign(null,
        Buffer.concat([signature, Buffer.from(trusted, 'utf8')]), key);
      const box =
        'untrusted comment: signature from minisign secret key\n' +
        Buffer.concat([Buffer.from('ED'), kid, signature]).toString('base64') + '\n' +
        'trusted comment: ' + trusted + '\n' +
        global.toString('base64') + '\n';
      return Buffer.from(box).toString('base64') + '\n';
    }
  };
}

const ARTIFACTS = [
  'Meeqat_0.1.0_x64-setup.exe',
  'Meeqat_0.1.0_amd64.AppImage',
  'Meeqat.app.tar.gz'
];

// Fixture repo root: tauri.conf.json with the throwaway pubkey +
// release-assets/ with the three signed updater artifacts.
function releaseFixture(t, mutate) {
  const dir = tmpFixture(t);
  const signer = mintSigner();
  fs.mkdirSync(path.join(dir, 'src-tauri'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'release-assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src-tauri', 'tauri.conf.json'), JSON.stringify({
    version: '0.1.0',
    plugins: { updater: { pubkey: signer.pubkeyB64 } }
  }));
  for (const name of ARTIFACTS) {
    const bytes = Buffer.from('fixture artifact bytes for ' + name + '\n');
    fs.writeFileSync(path.join(dir, 'release-assets', name), bytes);
    fs.writeFileSync(path.join(dir, 'release-assets', name + '.sig'),
      signer.sign(bytes, name, '0.1.0'));
  }
  if (mutate) mutate(dir, signer);
  return dir;
}

const VERIFY_STEP = 'Verify updater signatures against tauri.conf.json pubkey (no secrets)';

test('exec: signature verification passes on valid simulated signatures', (t) => {
  if (!bashOrSkip(t)) return;
  const dir = releaseFixture(t);
  const res = runBash(stepRun(build, 'sign', VERIFY_STEP), dir,
    { GITHUB_REF_NAME: 'v0.1.0' });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  for (const name of ARTIFACTS) {
    assert.ok(res.stdout.includes('Verified ' + name), 'missing verify line for ' + name);
  }
});

test('exec: signature verification fails on tamper, wrong/missing version, wrong key, extra sig', (t) => {
  if (!bashOrSkip(t)) return;
  const script = stepRun(build, 'sign', VERIFY_STEP);
  const cases = [
    ['tampered artifact', (dir) => {
      fs.appendFileSync(path.join(dir, 'release-assets', ARTIFACTS[0]), 'tamper');
    }],
    ['signed for another version', (dir, signer) => {
      const name = ARTIFACTS[1];
      const bytes = fs.readFileSync(path.join(dir, 'release-assets', name));
      fs.writeFileSync(path.join(dir, 'release-assets', name + '.sig'),
        signer.sign(bytes, name, '0.0.9'));
    }],
    ['no version in trusted comment (requireSignedVersion case)', (dir, signer) => {
      const name = ARTIFACTS[2];
      const bytes = fs.readFileSync(path.join(dir, 'release-assets', name));
      fs.writeFileSync(path.join(dir, 'release-assets', name + '.sig'),
        signer.sign(bytes, name, null));
    }],
    ['signed by a different key', (dir, signer) => {
      const other = mintSigner();
      const name = ARTIFACTS[0];
      const bytes = fs.readFileSync(path.join(dir, 'release-assets', name));
      fs.writeFileSync(path.join(dir, 'release-assets', name + '.sig'),
        signer.sign(bytes, name, '0.1.0',
          { privateKey: other.privateKey, keyId: other.keyId }));
    }],
    ['extra stray .sig file', (dir) => {
      fs.writeFileSync(path.join(dir, 'release-assets', 'stray.sig'), 'AAAA\n');
    }]
  ];
  for (const [label, mutate] of cases) {
    const dir = releaseFixture(t, mutate);
    const res = runBash(script, dir, { GITHUB_REF_NAME: 'v0.1.0' });
    assert.notEqual(res.status, 0, label + ' must fail verification');
    assert.ok((res.stdout + res.stderr).includes('Signature verification FAILED'),
      label + ' must fail loudly: ' + res.stdout + res.stderr);
  }
});

test('exec: latest.json generation binds version, urls and sig contents', (t) => {
  if (!bashOrSkip(t)) return;
  const dir = releaseFixture(t);
  const script = stepRun(build, 'sign', 'Generate latest.json');
  const env = { GITHUB_REF_NAME: 'v0.1.0', REPO: 'el3ssal/meeqat' };
  const res = runBash(script, dir, env);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(dir, 'release-assets', 'latest.json'), 'utf8'));
  assert.equal(manifest.version, '0.1.0');
  assert.match(manifest.pub_date, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  const byPlatform = {
    'windows-x86_64': ARTIFACTS[0],
    'linux-x86_64': ARTIFACTS[1],
    'darwin-aarch64': ARTIFACTS[2]
  };
  assert.deepEqual(Object.keys(manifest.platforms).sort(),
    Object.keys(byPlatform).sort());
  for (const [platform, name] of Object.entries(byPlatform)) {
    assert.equal(manifest.platforms[platform].url,
      'https://github.com/el3ssal/meeqat/releases/download/v0.1.0/' + name);
    assert.equal(manifest.platforms[platform].signature,
      fs.readFileSync(path.join(dir, 'release-assets', name + '.sig'), 'utf8').trim());
  }

  // Duplicate artifact and empty signature must both fail loudly.
  const dup = releaseFixture(t, (d) => {
    fs.writeFileSync(path.join(d, 'release-assets', 'Other_0.1.0.exe'), 'x');
    fs.writeFileSync(path.join(d, 'release-assets', 'Other_0.1.0.exe.sig'), 'AAAA');
  });
  assert.notEqual(runBash(script, dup, env).status, 0, 'duplicate exe must fail');
  const empty = releaseFixture(t, (d) => {
    fs.writeFileSync(path.join(d, 'release-assets', ARTIFACTS[0] + '.sig'), '\n');
  });
  assert.notEqual(runBash(script, empty, env).status, 0, 'empty sig must fail');
});

test('exec: collect release assets takes exactly the five, rejects dup/unsafe names', (t) => {
  if (!bashOrSkip(t)) return;
  const script = stepRun(build, 'sign', 'Collect release assets');
  function distFixture(t2, mutate) {
    const dir = tmpFixture(t2);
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
  const ok = distFixture(t);
  const res = runBash(script, ok, {});
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(fs.readdirSync(path.join(ok, 'release-assets')).sort(), [
    'Meeqat.app.tar.gz', 'Meeqat_0.1.0_aarch64.dmg',
    'Meeqat_0.1.0_amd64.AppImage', 'Meeqat_0.1.0_amd64.deb',
    'Meeqat_0.1.0_x64-setup.exe'
  ]);
  const dup = distFixture(t, (d) =>
    fs.writeFileSync(path.join(d, 'dist/windows/Second.exe'), 'x'));
  assert.notEqual(runBash(script, dup, {}).status, 0, 'duplicate exe must fail');
  const missing = distFixture(t, (d) =>
    fs.rmSync(path.join(d, 'dist/linux/deb/Meeqat_0.1.0_amd64.deb')));
  assert.notEqual(runBash(script, missing, {}).status, 0, 'missing deb must fail');
});

test('exec: SHA256SUMS covers every asset except itself and self-checks', (t) => {
  if (!bashOrSkip(t)) return;
  const dir = releaseFixture(t);
  fs.writeFileSync(path.join(dir, 'release-assets', 'latest.json'), '{}\n');
  const res = runBash(stepRun(build, 'sign', 'Generate SHA256SUMS'), dir, {});
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const sums = fs.readFileSync(path.join(dir, 'release-assets', 'SHA256SUMS'), 'utf8');
  const listed = sums.trim().split('\n').map((l) => l.split(/\s+/)[1]).sort();
  const expected = [...ARTIFACTS, ...ARTIFACTS.map((n) => n + '.sig'), 'latest.json'].sort();
  assert.deepEqual(listed, expected);
});

test('exec: sign step refuses to run without the secret (guard before signer)', (t) => {
  if (!bashOrSkip(t)) return;
  const dir = tmpFixture(t);
  const res = runBash(stepRun(build, 'sign', 'Sign updater artifacts'), dir,
    { GITHUB_REF_NAME: 'v0.1.0', TAURI_SIGNING_PRIVATE_KEY: '' });
  assert.notEqual(res.status, 0);
  assert.ok((res.stdout + res.stderr).includes('TAURI_SIGNING_PRIVATE_KEY secret is not set'));
});

test('exec: tag/version guard accepts the matching tag, rejects a mismatch', (t) => {
  if (!bashOrSkip(t)) return;
  const dir = releaseFixture(t);
  const script = stepRun(build, 'check', 'Tag matches app version (tag builds only)');
  assert.equal(runBash(script, dir, { GITHUB_REF_NAME: 'v0.1.0' }).status, 0);
  const bad = runBash(script, dir, { GITHUB_REF_NAME: 'v0.2.0' });
  assert.notEqual(bad.status, 0);
  assert.ok((bad.stdout + bad.stderr).includes('!= app version'));
});

test('exec: macOS archive step tars exactly one .app, rejects two', (t) => {
  if (!bashOrSkip(t)) return;
  const script = stepRun(build, 'build', 'Archive macOS app bundle (unsigned updater artifact)');
  function macFixture(t2, apps) {
    const dir = tmpFixture(t2);
    for (const app of apps) {
      const contents = path.join(dir,
        'src-tauri/target/release/bundle/macos', app, 'Contents');
      fs.mkdirSync(contents, { recursive: true });
      fs.writeFileSync(path.join(contents, 'Info.plist'), '<plist/>\n');
    }
    return dir;
  }
  const ok = macFixture(t, ['Meeqat.app']);
  const res = runBash(script, ok, {});
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const tarball = path.join(ok,
    'src-tauri/target/release/bundle/macos/Meeqat.app.tar.gz');
  assert.ok(fs.existsSync(tarball));
  const listing = spawnSync('tar', ['-tzf', tarball], { encoding: 'utf8' });
  assert.ok(listing.stdout.includes('Meeqat.app/Contents/Info.plist'),
    '.app must sit at the tar root: ' + listing.stdout);
  const two = macFixture(t, ['Meeqat.app', 'Other.app']);
  assert.notEqual(runBash(script, two, {}).status, 0, 'two .app bundles must fail');
});

// Mock gh: logs every invocation, answers `release view` from
// MOCK_STATE (draft|published|missing) and MOCK_ASSETS.
const MOCK_GH = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$GH_MOCK_LOG"
if [ "$1 $2" = "release view" ]; then
  if [ "$MOCK_STATE" = "missing" ]; then exit 1; fi
  case "$*" in
    *isDraft*) if [ "$MOCK_STATE" = "draft" ]; then echo true; else echo false; fi ;;
    *assets*) if [ -n "\${MOCK_ASSETS:-}" ]; then printf '%s\\n' $MOCK_ASSETS; fi ;;
  esac
  exit 0
fi
exit 0
`;

function publishFixture(t, state, existingAssets) {
  const dir = tmpFixture(t);
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'release-assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bin', 'gh'), MOCK_GH, { mode: 0o755 });
  for (const name of ['latest.json', 'Meeqat_0.1.0_x64-setup.exe']) {
    fs.writeFileSync(path.join(dir, 'release-assets', name), 'fixture\n');
  }
  // Round-8 simple item 3: publish re-verifies SHA256SUMS
  // before any mutation, so the fixture carries a valid one
  // (tamper cases live in round8-ci.test.js).
  const sums = ['latest.json', 'Meeqat_0.1.0_x64-setup.exe'].map((name) =>
    crypto.createHash('sha256').update('fixture\n').digest('hex') + '  ' + name).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'release-assets', 'SHA256SUMS'), sums);
  const log = path.join(dir, 'gh.log');
  const res = runBash(stepRun(build, 'publish', 'Create or update draft release'), dir, {
    PATH: path.join(dir, 'bin') + path.delimiter + process.env.PATH,
    GH_TOKEN: 'fixture-not-a-real-token',
    GH_MOCK_LOG: log,
    MOCK_STATE: state,
    MOCK_ASSETS: existingAssets,
    REPO: 'el3ssal/meeqat',
    GITHUB_REF_NAME: 'v0.1.0'
  });
  return { res, log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
}

test('exec: draft cleanup deletes only stale assets, clobbers, refreshes notes', (t) => {
  if (!bashOrSkip(t)) return;
  const { res, log } = publishFixture(t, 'draft',
    'latest.json stale-old-name.exe Meeqat_0.1.0_x64-setup.exe');
  assert.equal(res.status, 0, res.stdout + res.stderr + '\n' + log);
  assert.ok(log.includes('release delete-asset v0.1.0 stale-old-name.exe'),
    'stale asset must be deleted:\n' + log);
  assert.ok(!log.includes('delete-asset v0.1.0 latest.json'),
    'current asset must not be deleted:\n' + log);
  assert.ok(log.includes('release upload v0.1.0') && log.includes('--clobber'));
  assert.ok(log.includes('release edit v0.1.0') && log.includes('--notes'));
  assert.ok(!log.includes('release create'), 'existing draft must not be recreated');
});

test('exec: published release is refused untouched; missing release created as draft', (t) => {
  if (!bashOrSkip(t)) return;
  const published = publishFixture(t, 'published', 'latest.json');
  assert.notEqual(published.res.status, 0, 'published release must be refused');
  assert.ok((published.res.stdout + published.res.stderr)
    .includes('already published; refusing'));
  assert.ok(!/delete-asset|release upload|release edit|release create/
    .test(published.log), 'published release must not be touched:\n' + published.log);

  const missing = publishFixture(t, 'missing', '');
  assert.equal(missing.res.status, 0, missing.res.stdout + missing.res.stderr);
  assert.ok(missing.log.includes('release create v0.1.0') &&
    missing.log.includes('--draft'), 'new release must be a draft:\n' + missing.log);
  assert.ok(!missing.log.includes('delete-asset'));
});
